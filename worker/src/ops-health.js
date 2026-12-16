// Operations: what zenith-ops (ops/, a separate Worker with no public address) may read of this Zenith, and the proof that
// its crons run. All of it is off while the secret OPS_TOKEN is unset: no statement, no write, no changed byte.
//
//   opsHealth   counts and times in one fixed shape, over the private entrypoint (ops-entry.js). Every statement reads
//               fixed columns, never a title, an address, a text, a reason, a note or an error, and names no source.
//   opsBeat     one meta row for each cron expression (ops_beat:tick, :am, :pm, :week), written at the top of every
//               cron run, at most once a minute, and ops_beat:since once, the time the first was written. A quiet tick
//               leaves no other trace, so without it nobody can tell a quiet hour from a dead cron.
//   OPS_SEEN    on the main Zenith each answer is stamped in meta (its only write), so that the watchdog (ops-alert.js)
//               notices when zenith-ops itself stops asking.
import COVERED from "./covered.json";
import { HELD_SQL, nowIso, tokenMatches, universeSql } from "./lib.js";
import { opsOn } from "./push-routes.js";
import { copyGuard, copyId } from "./copy-guard.js";

export { opsOn };
export const OPS_CLIENT = "zenith-ops";
export const OPS_SEEN = "ops_seen_at";
const MIN = 60_000;

// How long a followed source on a covered lane may go without a good poll, in a copy. A covered_sec row polls hourly by
// itself (a shared trigger wakes it sooner), so it has two hours and a quarter.
export const LATE_MIN = Object.freeze({ covered_release: 30, covered_wire: 30, covered_sec: 135 });
// On the main Zenith a covered source is late this long after its next poll was due, or when it has failed for this long.
export const OWNER_OVERDUE_MIN = 15;
export const OWNER_FAILING_MIN = 120;

// --- The crons ----------------------------------------------------------------------------------------------------
const BEATS = Object.freeze({ "* * * * *": "tick", "0 11,12 * * *": "am", "30 21,22 * * *": "pm", "0 12,13 * * mon": "week" });
export const BEAT_NAMES = Object.freeze(Object.values(BEATS));
export const beatOf = (cron) => BEATS[String(cron ?? "").trim().toLowerCase().replace(/\s+/g, " ")] ?? null;
const BEAT_SQL = `INSERT INTO meta (key, value) VALUES (?1, ?2)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE substr(meta.value, 1, 16) <> substr(excluded.value, 1, 16)`;
const SINCE_SQL = "INSERT INTO meta (key, value) VALUES ('ops_beat:since', ?1) ON CONFLICT (key) DO NOTHING";

// index.js scheduled's first line after bindRegistry, before a switched-off minute tick returns. Never throws.
export function opsBeat(env, event, ctx, now = Date.now()) {
  if (!opsOn(env)) return;
  const name = beatOf(event?.cron);
  if (!name) return;
  const at = nowIso(now);
  const write = async () => { await env.DB.batch([env.DB.prepare(SINCE_SQL).bind(at), env.DB.prepare(BEAT_SQL).bind(`ops_beat:${name}`, at)]); };
  ctx.waitUntil(write().catch((e) => console.warn("ops beat failed", e?.name || "Error")));
}

// --- Who may ask ---------------------------------------------------------------------------------------------------
// The caller is named by its service binding's props and proves itself with the token. props.copy must be this copy's id,
// and absent on the main Zenith. Then the copy guard, as PortalEntry asks it: a call over a binding does not pass
// guardWorker. -> { copy } (null on the main Zenith), or null for anyone else, with no reason.
export async function opsCaller(env, props, token, guard = copyGuard) {
  if (!opsOn(env)) return null;
  const copy = copyId(env);
  if (props?.client !== OPS_CLIENT || (props.copy ?? null) !== copy) return null;
  if (typeof token !== "string" || !tokenMatches(token, env.OPS_TOKEN)) return null;
  const g = await guard(env);
  return g?.ok === true ? { copy } : null;
}

// --- Health --------------------------------------------------------------------------------------------------------
const WAITING = `state IN ('pending','claimed') AND NOT ${HELD_SQL()}`;
// The waiting clock runs from when an item entered the queue (GET /v1/ops oldest_coverage_waiting_at), never from when it
// was first seen: a new copy takes in two weeks of history at once.
const QUEUED = "MIN(COALESCE(released_at, ingested_at)) AS t, COUNT(*) AS n";
export const HEALTH_SQL = Object.freeze({
  coverage: `SELECT ${QUEUED} FROM items WHERE ${WAITING} AND ticker IN ${universeSql(COVERED.tickers)}`,
  aux: `SELECT ${QUEUED} FROM aux_items WHERE ${WAITING}`,
  graded: "SELECT graded_at AS t FROM grades ORDER BY id DESC LIMIT 1",
  auxGraded: "SELECT graded_at AS t FROM aux_grades ORDER BY id DESC LIMIT 1",
  run: "SELECT MAX(last_seen_at) AS t FROM (SELECT last_seen_at FROM runs ORDER BY started_at DESC LIMIT 20)",
  beats: `SELECT key, value FROM meta WHERE key IN ('ops_beat:since', ${BEAT_NAMES.map((b) => `'ops_beat:${b}'`).join(", ")})`,
  // ?1 the limit of covered_sec, ?2 that of the two other covered lanes. A source never polled counts from when the copy
  // began to follow it; a paused one is not late.
  copySources: `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(s.last_ok, m.subscribed_at) < CASE m.lane WHEN 'covered_sec' THEN ?1 ELSE ?2 END), 0) AS late
    FROM mirror_sources m LEFT JOIN source_state s ON s.key = m.source_key
   WHERE m.status IN ('active','trial') AND m.lane IN ('covered_release','covered_wire','covered_sec')`,
  feed: "SELECT key, value FROM mirror_meta WHERE key IN ('feed_last_ok_at', 'sources_unknown')",
  // Every source past ?1, or failing with no good poll since ?2; the covered ones are picked below.
  ownerSources: "SELECT key FROM source_state WHERE next_poll_at < ?1 OR (fail_count > 0 AND (last_ok IS NULL OR last_ok < ?2))",
  stamp: `INSERT INTO meta (key, value) VALUES ('${OPS_SEEN}', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
});

const rowsOf = (r) => r?.results || [];
const first = (r) => rowsOf(r)[0] ?? {};
// A time leaves as an ISO time or not at all, so no other text of a column can.
const TIME_RE = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/;
const timeOf = (v) => { const ms = TIME_RE.test(v ?? "") ? Date.parse(v) : NaN; return Number.isFinite(ms) ? nowIso(ms) : null; };
const latest = (...t) => t.filter(Boolean).sort().at(-1) ?? null;
const oldest = (...t) => t.filter(Boolean).sort()[0] ?? null;

// health({ token }) -> { v, copy, grading: { waiting, oldest_at, graded_at, run_at }, sources: { followed, late },
//   feed: { ok_at, unknown } (null on the main Zenith), crons: { since, tick, am, pm, week } }, or null.
export async function opsHealth(env, props, args, { now = Date.now(), guard = copyGuard } = {}) {
  try {
    const who = await opsCaller(env, props, args?.token, guard);
    if (!who) return null;
    const db = env.DB, nm = env.NEWS, S = HEALTH_SQL, copy = who.copy;
    const reads = [S.coverage, S.aux, S.graded, S.auxGraded, S.run, S.beats].map((q) => db.prepare(q));
    const [cov, aux, graded, auxGraded, run, beats] = await db.batch(copy ? reads : [...reads, db.prepare(S.stamp).bind(nowIso(now))]);
    const at = (min) => nowIso(now - min * MIN);
    let sources, feed = null;
    if (copy) {
      const [s, f] = await nm.batch([nm.prepare(S.copySources).bind(at(LATE_MIN.covered_sec), at(LATE_MIN.covered_release)), nm.prepare(S.feed)]);
      const kept = new Map(rowsOf(f).map((r) => [r.key, r.value]));
      sources = { followed: Number(first(s).n) || 0, late: Number(first(s).late) || 0 };
      feed = { ok_at: timeOf(kept.get("feed_last_ok_at")), unknown: Number(kept.get("sources_unknown")) || 0 };
    } else {
      const late = rowsOf(await nm.prepare(S.ownerSources).bind(at(OWNER_OVERDUE_MIN), at(OWNER_FAILING_MIN)).all()).filter((r) => Object.hasOwn(COVERED.sources, r.key));
      sources = { followed: Object.keys(COVERED.sources).length, late: late.length };
    }
    const beat = new Map(rowsOf(beats).map((r) => [r.key.slice("ops_beat:".length), r.value]));
    return {
      v: 1, copy,
      grading: { waiting: (Number(first(cov).n) || 0) + (Number(first(aux).n) || 0), oldest_at: timeOf(oldest(first(cov).t, first(aux).t)),
        graded_at: timeOf(latest(first(graded).t, first(auxGraded).t)), run_at: timeOf(first(run).t) },
      sources, feed,
      crons: Object.fromEntries(["since", ...BEAT_NAMES].map((k) => [k, timeOf(beat.get(k))])),
    };
  } catch (e) {
    console.error("ops health failed", e?.name || "Error");
    return null;
  }
}
