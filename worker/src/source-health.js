// The state of the news sources, as the collectors keep it: which source is read, which one fails, since when and why. Reads
// only, never a write, through the NEWS binding:
//   the main Zenith   source_state (the main collector, one row a source it ever had; a row counts while the source is in this
//                     build's lists or was tried in the last RETIRED_H hours, any other row belongs to a source that was taken
//                     out), with the address it asks for from source_diagnostics, and universe_managed_config, _health and
//                     universe_collector_status (the second collector).
//   a private copy    mirror_sources and source_state of its own mirror, which its feed fills: the sources it follows, no other.
// A fault: the last good read is FAULT_H hours old and the newest try failed (or the source is not tried any more, or it needs
// a key). A source that is read once a day and is well has no fault between two reads. A collector that stands still, is far
// behind or cannot be read is a state of its own (lanes): nothing is known of the sources it did not try.
// A source that comes by e-mail (source-places.json mailed, a private copy's only) is polled by nobody, so nothing here can say how it
// is: it is counted (mailed) and never judged.
// Read by the list of sources that are out (outage-list.js).
import COVERED from "./covered.json";
import AUX_SOURCES from "./aux-sources.json";
import SITE_SOURCES from "./site-sources.json";
import PLACES from "./source-places.json";
import { nowIso } from "./lib.js";
import { copyIdOf } from "./copy-id.js";
import { sourceLabel } from "./portal-html.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const FAULT_H = 24;
export const RETIRED_H = 48;
export const OVERDUE_H = 3;          // past its due time by this long, a source is not tried any more
export const STOPPED_MIN = 120;      // a collector that tried nothing for this long stands still

// --- Why ------------------------------------------------------------------------------------------------------------
const NEEDS_KEY = /^disabled:/i;
// An answer's code: after "HTTP" whatever follows, else where the collector's texts put one ("rss 403", "syn 503 at record 10").
const CODE = /\bHTTP ([1-5]\d\d)\b|(?:^|[\s(])([1-5]\d\d)(?=$|:| \(| at record | for |[),.;])/g;

// The kind of a failed read, from the collector's own error text.
export function kindOf(error) {
  const t = String(error ?? "");
  if (NEEDS_KEY.test(t)) return "key";
  const code = [...t.matchAll(CODE)].map((m) => Number(m[1] ?? m[2])).find((n) => n >= 400);
  if (code === 404 || code === 410) return "gone";
  if ([401, 403, 407, 429, 451].includes(code)) return "refused";
  if (code === 408 || code >= 500) return "down";
  if (/\b0 items\b/i.test(t)) return "reader"; // it answered, and we found nothing in it
  if (/access denied|forbidden|captcha|challenge|blocked|too many requests|disallow/i.test(t)) return "refused";
  if (/time(d )?-?out|aborted|network|fetch failed|connection|unreachable|\bdns\b|socket|no answer|internal error/i.test(t)) return "down";
  return "reader";
}

// --- Names ----------------------------------------------------------------------------------------------------------
const NAME_MAX = 56;
const clip = (s, n = NAME_MAX) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const short = (s) => String(s).split(" (", 1)[0].trim() || String(s);
const spaced = (key) => String(key).replace(/_/g, " ").trim();
const sharedAux = (() => {
  const n = new Map();
  for (const s of Object.values(AUX_SOURCES.sources)) n.set(short(s.name), (n.get(short(s.name)) || 0) + 1);
  return n;
})();
export function mainName(key) {
  if (Object.hasOwn(COVERED.sources, key)) return clip(`${COVERED.sources[key]} ${sourceLabel(key).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`);
  const a = Object.hasOwn(AUX_SOURCES.sources, key) ? AUX_SOURCES.sources[key] : null;
  // One name for many sources (a register asked once per company): whose it is.
  if (a) return `${clip(short(a.name))}${sharedAux.get(short(a.name)) > 1 ? ` (${a.affects?.length === 1 ? a.affects[0] : spaced(key)})` : ""}`;
  const site = SITE_SOURCES.sites?.[key] ?? SITE_SOURCES.probes?.[key];
  return clip(site ? `${short(site.label)}${SITE_SOURCES.sites?.[key] ? " site map" : ""}` : spaced(key));
}
const managedName = (name, key) => clip(short(String(name || spaced(key)).split(" — ", 1)[0]));
const listed = (key) => Object.hasOwn(COVERED.sources, key) || Object.hasOwn(AUX_SOURCES.sources, key)
  || Object.hasOwn(SITE_SOURCES.sites ?? {}, key) || Object.hasOwn(SITE_SOURCES.probes ?? {}, key);

// --- The collectors' health -----------------------------------------------------------------------------------------
const ERR = "substr(h.last_error, 1, 300) AS last_error, h.last_ok, h.last_attempt, h.next_poll_at, h.fail_count";
export const HEALTH_SQL = Object.freeze({
  main: `SELECT h.key, d.request_url AS endpoint, ${ERR} FROM source_state h LEFT JOIN source_diagnostics d ON d.key = h.key LIMIT 5000`,
  mainBare: `SELECT h.key, ${ERR} FROM source_state h LIMIT 5000`, // when the addresses cannot be read: names stand in, and no source is lost
  managed: `SELECT json_extract(j.value, '$.key') AS key, json_extract(j.value, '$.name') AS name, COALESCE(json_extract(j.value, '$.endpoint'), json_extract(j.value, '$.url')) AS endpoint,
      json_extract(j.value, '$.active_since') AS known, ${ERR}
    FROM json_each((SELECT sources_json FROM universe_managed_config ORDER BY revision_seq DESC LIMIT 1)) j
    LEFT JOIN universe_managed_health h ON h.key = json_extract(j.value, '$.key') LIMIT 5000`,
  managedTick: "SELECT last_tick AS t FROM universe_collector_status ORDER BY id DESC LIMIT 1",
  // A private copy. asleep: paused or removed, so it is not read on purpose.
  feed: `SELECT m.source_key AS key, m.subscribed_at AS known, m.status, m.status NOT IN ('active','trial') AS asleep, ${ERR}
    FROM mirror_sources m LEFT JOIN source_state h ON h.key = m.source_key LIMIT 5000`,
  feedTick: "SELECT key, value FROM mirror_meta WHERE key IN ('feed_last_ok_at', 'feed_hold_since')",
});
const LATE_OF = 5;
export const LANES = Object.freeze({ main: "The news collector", managed: "The second collector", feed: "The news feed" });
export const msOf = (v) => { const n = Date.parse(v ?? ""); return Number.isFinite(n) ? n : null; };
const newest = (rows) => rows.reduce((m, r) => (String(r.last_attempt ?? "") > m ? String(r.last_attempt) : m), "") || null;

async function readLane(lane, read) {
  try {
    const r = await read();
    if (!r.empty && (!r.rows.length || !msOf(r.tick))) throw new Error("no rows");
    return r;
  } catch (e) {
    console.warn("source health unreadable", lane, e?.name || "Error");
    return null;
  }
}

// The earliest moment a row proves that its source was already there: its last try, or a due time that has passed.
const traceOf = (row, now) => Math.min(now, ...[row.last_attempt, row.next_poll_at].map(msOf).filter((v) => v !== null));

// One row -> { state: ok | between | fault | new, kind (a fault's), idle }. between: neither a fault nor well (failing, or
// not tried in time, for less than a day).
function judge(row, known, now) {
  const at = (v, h) => v !== null && now - v > h * HOUR;
  const ok = msOf(row.last_ok), since = ok ?? msOf(known) ?? traceOf(row, now);
  const failing = Number(row.fail_count) > 0;
  const idle = !failing && at(msOf(row.next_poll_at) ?? msOf(row.last_attempt) ?? msOf(known), OVERDUE_H);
  const key = !failing && NEEDS_KEY.test(row.last_error ?? "");
  if (!failing && !idle && !key) return { state: ok === null ? "new" : "ok" };
  if (now - since < FAULT_H * HOUR) return { state: "between", idle: idle && !key };
  return { state: "fault", kind: idle && !key ? "idle" : kindOf(row.last_error), idle: idle && !key };
}

function readers(nm, copy) {
  const rowsOf = async (sql) => (await nm.prepare(sql).all()).results || [];
  if (!copy) return {
    main: async () => { const rows = await rowsOf(HEALTH_SQL.main).catch(() => rowsOf(HEALTH_SQL.mainBare)); return { rows, tick: newest(rows) }; },
    managed: async () => { const [rows, tick] = await Promise.all([rowsOf(HEALTH_SQL.managed), rowsOf(HEALTH_SQL.managedTick)]); return { rows, tick: tick[0]?.t ?? newest(rows) }; },
  };
  return { feed: async () => {
    const [rows, meta] = await Promise.all([rowsOf(HEALTH_SQL.feed), rowsOf(HEALTH_SQL.feedTick)]);
    const at = new Map(meta.map((r) => [r.key, r.value]));
    // A copy whose lists are still empty follows nothing: no fault. Its lists filled and nothing followed is one.
    const empty = !rows.length && !Object.keys(COVERED.sources).length && !Object.keys(AUX_SOURCES.sources).length;
    return { rows, empty, tick: at.get("feed_last_ok_at") ?? null, held: msOf(at.get("feed_hold_since")) === null ? null : at.get("feed_hold_since") };
  } };
}

const MAILED = new Set(PLACES.mailed ?? []);

// -> { lanes: { <collector>: ok | empty | stopped | held | late | unreadable }, seen: Map key -> { state, kind, name, lane, ... },
//   first, notStarted: [key] (listed, and no collector has tried it), paused: how many a copy has paused,
//   mailed: how many come by e-mail }.
// seen also holds one entry a collector, "~<collector>" with lane "~".
// first: since when a source of the main collector that never had a good read is known ({ key: time }), for a caller that keeps it. Its
// row may prove an earlier time (traceOf), so one that nobody tries any more is a fault without that help too.
export async function readHealth(env, now, first = {}) {
  const read = readers(env.NEWS, copyIdOf(env));
  const got = Object.fromEntries(await Promise.all(Object.entries(read).map(async ([lane, fn]) => [lane, await readLane(lane, fn)])));
  const seen = new Map(), asleep = new Set(), lanes = {}, kept = {}, notStarted = [];
  let paused = 0, mailed = 0;
  for (const [lane, g] of Object.entries(got)) {
    const stopped = g && !g.empty && now - msOf(g.tick) > STOPPED_MIN * MIN;
    lanes[lane] = !g ? "unreadable" : g.empty ? "empty" : stopped ? "stopped" : g.held ? "held" : "ok";
    for (const r of g?.rows ?? []) {
      if (lane === "main" && !listed(r.key) && !(now - (msOf(r.last_attempt) ?? 0) < RETIRED_H * HOUR)) continue;
      if (r.asleep) { asleep.add(r.key); if (r.status !== "removed") paused++; continue; }
      if (MAILED.has(r.key)) { asleep.add(r.key); mailed++; continue; }
      if (lane === "managed" && r.fail_count == null) notStarted.push(r.key); // no health row yet
      const known = lane !== "main" ? r.known : r.last_ok == null ? (kept[r.key] = nowIso(Math.min(msOf(first[r.key]) ?? now, traceOf(r, now)))) : null;
      seen.set(r.key, { ...judge(r, known, now), lane, name: lane === "managed" ? managedName(r.name, r.key) : mainName(r.key), known, endpoint: r.endpoint ?? null,
        last_ok: r.last_ok ?? null, last_attempt: r.last_attempt ?? null, next_poll_at: r.next_poll_at ?? null, fail_count: Number(r.fail_count) || 0, error: r.last_error ?? null });
    }
    const mine = [...seen.values()].filter((x) => x.lane === lane);
    if (lanes[lane] === "ok" && mine.length >= LATE_OF && mine.filter((x) => x.kind === "idle").length * LATE_OF > mine.length) lanes[lane] = "late";
    seen.set(`~${lane}`, { state: ["ok", "empty"].includes(lanes[lane]) ? "ok" : "fault", kind: lanes[lane], lane: "~", name: LANES[lane], last_ok: lanes[lane] === "stopped" ? g.tick : lanes[lane] === "held" ? g.held : null });
  }
  if (got.main || got.feed) for (const k of [...Object.keys(COVERED.sources), ...Object.keys(AUX_SOURCES.sources)]) if (!seen.has(k) && !asleep.has(k)) notStarted.push(k);
  // Two sources of one name: the key says which, or the collector does.
  const names = new Map();
  for (const x of seen.values()) if (x.state === "fault") names.set(x.name, (names.get(x.name) || 0) + 1);
  for (const [key, x] of seen) if (names.get(x.name) > 1) x.name = x.lane === "managed" ? `${x.name} (second collector)` : `${x.name} (${spaced(key)})`;
  return { lanes, seen, first: got.main ? kept : first, notStarted, paused, mailed }; // an unread collector says nothing about since when
}
