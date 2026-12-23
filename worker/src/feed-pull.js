// Feed pull (switch FEED_PULL, off unless exactly "on"): a copy of Zenith fills its own news database, bound as NEWS,
// from its private feed (binding FEED), just before ingest reads it. This is the only Zenith code that writes through
// NEWS, and on the main Worker NEWS is another system's database, so it runs only behind all of these:
//   1. the switch, and a copy id (guard.copyId): without both, no statement, no request and no log line;
//   2. the copy guard (guard.copyGuard) answers ok;
//   3. the first read through NEWS finds a copy_identity row that says mirror and this copy's id. A database without
//      that table, or sealed for another copy, is never written.
// guard ({ copyId, copyGuard }) is copy-guard.js's unless a test gives its own; null turns the pull off.
// Both ticks run it first (index.js scheduled), so ingest reads what it just stored.
//
// One run: at most PAGES_MAX pages, CALL_MS a call and RUN_MS in all, then ingest goes ahead whatever happened; the
// next minute continues. Each page is one batch (its rows, the changed source and health rows, the positions), so a
// crash leaves either all of a page or none of it. A position goes back by a rewind only (below), and pool_id is
// unique in the mirror, so asking again for rows already stored adds nothing. An answer that comes after its time is
// dropped, never written. A failure leaves feed_last_ok_at alone and writes feed_last_error ("<time> <word>", one
// fixed word), so silence shows. feedPull never throws.
//
// Hold: while a changed feed is being checked it answers { copy, hold: true }. Nothing of the news moves, and only
// feed_hold_since is kept, the time of the first such answer, until the next whole page clears it. For HOLD_MS from then
// feed_last_ok_at is stamped as usual, because the feed is there and nothing is lost: what the pool collects meanwhile
// comes with the first page after. A hold that lasts longer was left on by mistake: it is recorded as the error "hold"
// and no longer stamped, so it becomes the ordinary alarm of a feed that went silent. While feed_hold_since stands,
// ops-health.js counts no source as late: the mirror's health is as old as the hold.
//
// A source the feed lists and this build's catalog does not is a mistake in the order of steps: Coverage passes its rows
// for good. The pull goes on as usual and keeps the count of such sources in mirror_meta (sources_unknown), as a flag.
// The sources the copy added by itself are read first (source-lists.js); when that read fails nothing is pulled this
// minute. A paused source is not counted: it delivers nothing, so nothing is lost, and a source the copy asked for itself
// waits paused until its entry is written.
//
// Rewind: once the feed gives a source without its words (feed/src/change.js, take_everything), what those words left
// out lies behind the source's position. A row in meta (askRewind) sends the position back to 0, here under the lease,
// and the next pages bring the source again from the day it was followed; what is stored already is skipped. The row is
// deleted after the position is written, so a run that stops in between does it again.
//
// Once the identity row is read, the binding is marked as a mirror (ingest.js useMirror), so the ingest after it takes
// each source's true first poll from mirror_sources.
//
// Restore without its pair: an ingest cursor above the mirror's highest id means the mirror was put back alone, and
// new rows would get numbers ingest has already passed. That run numbers its rows from one above the higher cursor and
// records pair_gap. The cost is a possible repeat, never a lost row.
import { nowIso } from "./lib.js";
import { inCatalog, useMirror } from "./ingest.js";
import { underLease } from "./minute-tick.js";
import { copyId, copyGuard } from "./copy-guard.js";
import { loadAdded } from "./source-lists.js";

export const FEED_LEASE = "tick_lease:feed";
export const PAGES_MAX = 10;
export const PAGE_LIMIT = 200;
export const CALL_MS = 10_000;
export const RUN_MS = 20_000;
export const HOLD_MS = 60 * 60_000;
export const POSITIONS_MS = 15 * 60_000; // positions are written at least this often on quiet runs
const REWIND = "feed_rewind:"; // and the source's key: a row of the copy's own meta

const META_SET = "INSERT INTO mirror_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
const ROW_COLS = "pool_id, source_key, url, title, published, category, first_seen, body";
export const FEED_SQL = Object.freeze({
  identity: "SELECT copy_id, kind FROM copy_identity WHERE one = 1",
  sources: "SELECT source_key, position, lane, status, start_at, subscribed_at, first_poll_at FROM mirror_sources",
  health: "SELECT key, last_polled, last_ok, last_attempt, next_poll_at, fail_count, last_error FROM source_state",
  highest: "SELECT COALESCE(MAX(id), 0) AS id FROM items",
  kept: "SELECT key, value FROM mirror_meta WHERE key IN ('positions_at', 'sources_unknown', 'feed_hold_since')",
  // The ingest cursors and the asked rewinds (";" is the character after ":").
  own: `SELECT key, value FROM meta WHERE key IN ('nm_cursor', 'aux_nm_cursor') OR (key >= '${REWIND}' AND key < 'feed_rewind;')`,
  rewind: "UPDATE mirror_sources SET position = 0 WHERE source_key IN (SELECT value FROM json_each(?1))",
  rewindDone: "DELETE FROM meta WHERE key IN (SELECT value FROM json_each(?1))",
  askRewind: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  row: `INSERT OR IGNORE INTO items (${ROW_COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  // ?9 the higher ingest cursor (pair_gap).
  rowAbove: `INSERT OR IGNORE INTO items (id, ${ROW_COLS}) VALUES (MAX(?9, (SELECT COALESCE(MAX(id), 0) FROM items)) + 1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  // A first poll once known is kept when a later answer has none.
  source: `INSERT INTO mirror_sources (source_key, position, lane, status, start_at, subscribed_at, first_poll_at)
  SELECT json_extract(value, '$.source_key'), 0, json_extract(value, '$.lane'), json_extract(value, '$.status'), json_extract(value, '$.start_at'),
         json_extract(value, '$.subscribed_at'), json_extract(value, '$.first_poll_at') FROM json_each(?1) WHERE true
  ON CONFLICT(source_key) DO UPDATE SET lane = excluded.lane, status = excluded.status, start_at = excluded.start_at,
         subscribed_at = excluded.subscribed_at, first_poll_at = COALESCE(excluded.first_poll_at, mirror_sources.first_poll_at)`,
  state: `INSERT INTO source_state (key, last_polled, last_ok, last_attempt, next_poll_at, fail_count, last_error)
  SELECT json_extract(value, '$.source_key'), json_extract(value, '$.last_polled'), json_extract(value, '$.last_ok'), json_extract(value, '$.last_attempt'),
         json_extract(value, '$.next_poll_at'), json_extract(value, '$.fail_count'), json_extract(value, '$.last_error') FROM json_each(?1) WHERE true
  ON CONFLICT(key) DO UPDATE SET last_polled = excluded.last_polled, last_ok = excluded.last_ok, last_attempt = excluded.last_attempt,
         next_poll_at = excluded.next_poll_at, fail_count = excluded.fail_count, last_error = excluded.last_error`,
  // A source no longer listed: its rows, position and first poll stay; its health goes, so it reads as not followed.
  removed: "UPDATE mirror_sources SET status = 'removed' WHERE source_key IN (SELECT value FROM json_each(?1))",
  stateGone: "DELETE FROM source_state WHERE key IN (SELECT value FROM json_each(?1))",
  positions: `UPDATE mirror_sources SET position = j.value FROM json_each(?1) j
  WHERE mirror_sources.source_key = j.key AND j.value > mirror_sources.position`,
  meta: META_SET,
  holdOver: "DELETE FROM mirror_meta WHERE key = 'feed_hold_since'",
});

const on = (v) => String(v ?? "").trim().toLowerCase() === "on";
const OFF = Object.freeze({ ran: false, pages: 0, rows: 0 });
const rowsOf = (r) => r?.results || [];

const LATE = Symbol("late");
async function inTime(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(LATE), ms); })]);
  } finally { clearTimeout(timer); }
}

const SOURCE_FIELDS = ["lane", "status", "start_at", "subscribed_at"];
const HEALTH_FIELDS = ["last_polled", "last_ok", "last_attempt", "next_poll_at", "fail_count", "last_error"];
const STATUSES = new Set(["trial", "active", "paused"]);
const str = (v) => typeof v === "string" && v !== "";
const orNull = (v) => v == null || typeof v === "string";
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// Whether an answer is this copy's, whole, and only about sources it lists. Anything else is written nowhere.
export function goodAnswer(a, copy) {
  if (!isMap(a) || a.copy !== copy || typeof a.more !== "boolean" || !isMap(a.positions)) return false;
  if (![a.sources, a.rows, a.health].every(Array.isArray) || a.rows.length > PAGE_LIMIT) return false;
  const listed = new Set(a.sources.map((s) => s?.source_key));
  return listed.size === a.sources.length
    && a.sources.every((s) => str(s?.source_key) && SOURCE_FIELDS.every((k) => str(s[k])) && STATUSES.has(s.status) && orNull(s.first_poll_at))
    && a.rows.every((r) => listed.has(r?.source_key) && count(r.pool_id) && r.pool_id > 0 && str(r.url) && str(r.first_seen)
      && [r.title, r.published, r.category, r.body].every(orNull))
    && a.health.every((h) => listed.has(h?.source_key) && orNull(h.last_error))
    && Object.entries(a.positions).every(([k, v]) => listed.has(k) && count(v));
}

// The feed's word for "wait": exactly this copy's id and the word.
export const isHold = (a, copy) => isMap(a) && a.copy === copy && a.hold === true && Object.keys(a).length === 2;

// What one page changes, against what the mirror holds (known: sources and health by key, kept up to date here).
function pageWrites(db, a, known, { now, floor, saveAt }) {
  const stmts = a.rows.slice().sort((x, y) => x.pool_id - y.pool_id).map((r) => {
    const args = [r.pool_id, r.source_key, r.url, r.title ?? null, r.published ?? null, r.category ?? null, r.first_seen, r.body ?? null];
    return floor === null ? db.prepare(FEED_SQL.row).bind(...args) : db.prepare(FEED_SQL.rowAbove).bind(...args, floor);
  });
  const changed = a.sources.filter((s) => {
    const had = known.sources.get(s.source_key);
    return !had || SOURCE_FIELDS.some((k) => had[k] !== s[k]) || (s.first_poll_at != null && had.first_poll_at !== s.first_poll_at);
  });
  if (changed.length) stmts.push(db.prepare(FEED_SQL.source).bind(JSON.stringify(changed)));

  // Every listed source has a health row, with nulls when the pool has none yet: no row at all would read as fine.
  const given = new Map(a.health.map((h) => [h.source_key, h]));
  const health = a.sources.map(({ source_key: key }) => {
    const h = given.get(key);
    return { source_key: key, ...Object.fromEntries(HEALTH_FIELDS.map((k) => [k, k === "fail_count" ? Number(h?.[k]) || 0 : h?.[k] ?? null])) };
  }).filter((h) => { const had = known.health.get(h.source_key); return !had || HEALTH_FIELDS.some((k) => (had[k] ?? null) !== h[k]); });
  if (health.length) stmts.push(db.prepare(FEED_SQL.state).bind(JSON.stringify(health)));

  const listed = new Set(a.sources.map((s) => s.source_key));
  const left = [...known.sources.values()].filter((s) => s.status !== "removed" && !listed.has(s.source_key)).map((s) => s.source_key);
  if (left.length) stmts.push(db.prepare(FEED_SQL.removed).bind(JSON.stringify(left)));
  const stale = [...known.health.keys()].filter((k) => !listed.has(k));
  if (stale.length) stmts.push(db.prepare(FEED_SQL.stateGone).bind(JSON.stringify(stale)));

  // Positions left unwritten on a quiet page cost one more look at rows already passed.
  const save = a.rows.length > 0 || a.more || saveAt;
  if (save) stmts.push(db.prepare(FEED_SQL.positions).bind(JSON.stringify(a.positions)), db.prepare(FEED_SQL.meta).bind("positions_at", nowIso(now)));
  const unknown = String(a.sources.filter((s) => s.status !== "paused" && !inCatalog(s.source_key)).length), flag = unknown !== known.unknown;
  if (flag) stmts.push(db.prepare(FEED_SQL.meta).bind("sources_unknown", unknown));
  if (floor !== null) stmts.push(db.prepare(FEED_SQL.meta).bind("feed_last_error", `${nowIso(now)} pair_gap`));
  if (known.holdSince) stmts.push(db.prepare(FEED_SQL.holdOver));
  stmts.push(db.prepare(FEED_SQL.meta).bind("feed_last_ok_at", nowIso(now)));

  const apply = () => {
    for (const s of a.sources) {
      const had = known.sources.get(s.source_key);
      known.sources.set(s.source_key, { ...s, first_poll_at: s.first_poll_at ?? had?.first_poll_at ?? null,
        position: Math.max(had?.position ?? 0, a.positions[s.source_key] ?? 0) });
    }
    for (const k of left) known.sources.get(k).status = "removed";
    for (const h of health) known.health.set(h.source_key, h);
    for (const k of stale) known.health.delete(k);
    if (save) known.positionsAt = now;
    known.holdSince = null;
    if (flag) {
      known.unknown = unknown;
      if (unknown !== "0") console.error("feed pull", JSON.stringify({ sources_unknown: Number(unknown) }));
    }
  };
  return { stmts, apply };
}

// Asks for one source again from the day it was followed. A statement, for the batch that writes the copy's own words
// for it: the rows it brings are then tested with them. db: the copy's main database.
export const askRewind = (db, sourceKey) => db.prepare(FEED_SQL.askRewind).bind(REWIND + sourceKey, nowIso());

// From the copy's main database: floor, the higher ingest cursor when it is above the mirror's highest id, else null;
// rewinds, the meta keys of the asked rewinds. A read that fails is no answer.
async function ownState(db, highest) {
  try {
    const rows = rowsOf(await db.prepare(FEED_SQL.own).all()), asked = (r) => r.key.startsWith(REWIND);
    const top = Math.max(0, ...rows.filter((r) => !asked(r)).map((r) => Number(r.value)).filter(Number.isFinite));
    return { floor: top > highest ? top : null, rewinds: rows.filter(asked).map((r) => r.key) };
  } catch { return { floor: null, rewinds: [] }; }
}

async function run(env, copy, { callMs, runMs }) {
  const db = env.NEWS, start = Date.now();
  const out = { ran: true, pages: 0, rows: 0 };
  let known, highest;
  try {
    const [identity, sources, health, top, kept] = await db.batch(["identity", "sources", "health", "highest", "kept"].map((k) => db.prepare(FEED_SQL[k])));
    const id = rowsOf(identity);
    if (id.length !== 1 || id[0].copy_id !== copy || id[0].kind !== "mirror") return { ...out, ran: false, reason: "mirror_db" };
    useMirror(db);
    const at = new Map(rowsOf(kept).map((r) => [r.key, r.value]));
    known = { sources: new Map(rowsOf(sources).map((r) => [r.source_key, { ...r }])), health: new Map(rowsOf(health).map(({ key, ...h }) => [key, h])),
      positionsAt: Date.parse(at.get("positions_at") ?? ""), unknown: at.get("sources_unknown"), holdSince: at.get("feed_hold_since") ?? null };
    highest = Number(rowsOf(top)[0]?.id) || 0;
  } catch { return { ...out, ran: false, reason: "mirror_db" }; }

  const failed = async (word) => {
    try { await db.prepare(FEED_SQL.meta).bind("feed_last_error", `${nowIso()} ${word}`).run(); } catch { /* the stale feed_last_ok_at shows it */ }
    return { ...out, reason: word };
  };
  // Nothing is stored but the hold's own start and, for its first hour, the stamp that the feed answered.
  const held = async (now) => {
    const since = Date.parse(known.holdSince ?? "");
    if (now - since > HOLD_MS) return failed("hold");
    const stamp = db.prepare(FEED_SQL.meta).bind("feed_last_ok_at", nowIso(now));
    try { await db.batch(Number.isFinite(since) ? [stamp] : [db.prepare(FEED_SQL.meta).bind("feed_hold_since", nowIso(now)), stamp]); }
    catch { return failed("write_failed"); }
    return { ...out, reason: "hold" };
  };
  // The copy's own added sources, so that each row and count below knows them.
  try { await loadAdded(env); } catch { return failed("added_sources"); }
  if (!env.FEED) return failed("no_feed");
  if (!str(env.FEED_TOKEN)) return failed("no_token");
  const { floor, rewinds } = await ownState(env.DB, highest);
  if (floor !== null) { out.reason = "pair_gap"; console.error("feed pull", JSON.stringify({ pair_gap: true })); }
  if (rewinds.length) {
    const keys = rewinds.map((k) => k.slice(REWIND.length));
    try {
      await db.prepare(FEED_SQL.rewind).bind(JSON.stringify(keys)).run();
      for (const k of keys) if (known.sources.has(k)) known.sources.get(k).position = 0;
      await env.DB.prepare(FEED_SQL.rewindDone).bind(JSON.stringify(rewinds)).run();
    } catch { return failed("write_failed"); }
  }

  while (out.pages < PAGES_MAX) {
    const left = runMs - (Date.now() - start);
    if (left <= 0) break;
    const positions = Object.fromEntries([...known.sources.values()].map((s) => [s.source_key, s.position]));
    let answer;
    try { answer = await inTime(env.FEED.pull({ token: env.FEED_TOKEN, positions, limit: PAGE_LIMIT }), Math.min(callMs, left)); }
    catch { return failed("feed_error"); }
    if (answer === LATE) return failed("timeout");
    if (answer === null) return failed("refused");
    const now = Date.now();
    if (isHold(answer, copy)) return held(now);
    if (!goodAnswer(answer, copy)) return failed("bad_answer");
    const { stmts, apply } = pageWrites(db, answer, known, { now, floor, saveAt: !(now - known.positionsAt < POSITIONS_MS) });
    try {
      const res = await db.batch(stmts);
      out.rows += res.slice(0, answer.rows.length).reduce((n, r) => n + (Number(r?.meta?.changes) > 0 ? 1 : 0), 0);
    } catch { return failed("write_failed"); }
    apply();
    out.pages++;
    if (!answer.more) break;
  }
  return out;
}

// -> { ran, pages, rows, reason? }. limits: { callMs, runMs } (tests).
export async function feedPull(env, guard = { copyId, copyGuard }, { callMs = CALL_MS, runMs = RUN_MS } = {}) {
  if (!guard || !on(env?.FEED_PULL)) return { ...OFF };
  let out;
  try {
    const copy = guard.copyId(env);
    if (!copy) return { ...OFF };
    const g = await guard.copyGuard(env);
    if (g?.ok !== true) out = { ...OFF, reason: "guard" };
    else if (!env.NEWS || !env.DB) out = { ...OFF, reason: "no_database" };
    else {
      out = await underLease(env.DB, FEED_LEASE, () => run(env, copy, { callMs, runMs }));
      if (out.skipped) out = { ...OFF, reason: "lease" };
    }
  } catch (e) {
    console.error("feed pull failed", e?.name || "Error");
    return { ...OFF, reason: "error" };
  }
  if (out.rows || out.reason) console.log("feed pull", JSON.stringify(out));
  return out;
}

// GET /v1/ops feed: when the feed last answered, its last error ("<time> <word>"), how many followed sources this build
// does not list, whether a whole page was ever stored (positions_at is written with the first; a hold stamps an answer
// and stores none), and since when the feed says to wait (null when it does not). A copy whose last answer is more than a
// few minutes old, that follows an unlisted source or that never stored a page is losing or missing news
// (scripts/copy/smoke.mjs fails on each). On the main Worker null: no statement, no key.
// Fail-open.
const OPS_SQL = "SELECT key, value FROM mirror_meta WHERE key IN ('feed_last_ok_at', 'feed_last_error', 'sources_unknown', 'positions_at', 'feed_hold_since')";
export async function feedOps(env) {
  if (!copyId(env)) return null;
  try {
    const at = new Map(rowsOf(await env.NEWS.prepare(OPS_SQL).all()).map((r) => [r.key, r.value]));
    return { feed_last_ok_at: at.get("feed_last_ok_at") ?? null, feed_last_error: at.get("feed_last_error") ?? null, sources_unknown: Number(at.get("sources_unknown") ?? 0),
      feed_pulled: at.has("positions_at"), feed_hold_since: at.get("feed_hold_since") ?? null };
  } catch { return { error: "unavailable" }; }
}
