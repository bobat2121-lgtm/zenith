// The desk: counts every request that goes to the call transcripts' website, whoever sends it. The site sees one visitor:
// the main Zenith's own reader and the copies' shared one (transcripts.js). Two separate counts could add up to a block.
//
// The main Zenith asks through ReaderDesk (entry.js), which no copy can hold:
//   slot()                one request may go: "ok", "soon" (ask again in 2 seconds), "wait" or "paused"
//   done(status, ms)      how it ended. "not_sent" gives the slot back; without a slot it counts one request, now
//   here(report)          the check-in at the end of each run: its own pause, the requests the desk did not confirm, and
//                         since when it heard only "wait". It gets the desk's own pause back
//   resume()              ends the desk's own pause
// It is never refused while the copies read nothing: only their request in the last hour, or a block that they saw, holds it.
//
// The copies are served only while the main Zenith checks in, because without it its requests would not be counted.
//
// Every slot is one conditional INSERT: the statement that counts the requests is the one that adds the next, so calls
// that run at the same time can never pass a limit together. The words say why there is no slot; they come from the same
// expression, in the same transaction.
import { SA_POLICY } from "../../worker/src/transcript-pages.js";
import { LEVEL_RAISE_PER_DAY, backoffNow, blockPause, isBlock } from "../../worker/src/block-steps.js";
import { guarded } from "./auth.js";

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
export const PER_HOUR = SA_POLICY.perHour;   // 15 in any 60 minutes, all requests together
export const LEAVE_FREE = 3;                 // of them, what a copy's request must leave
export const AUX_MAX = 5;                    // the copies get half of the level (7 of 15), auxiliary names at most this
export const PASTES_MAX = 2;                 // pasted links of all copies together
export const LIST_GAP_MS = 4 * MIN;          // between two lists read for the copies
export const MARK_MS = 6 * MIN;              // how long a coverage look that got no slot holds back auxiliary ones
export const SPACE_MS = 10 * SEC;            // from the end of any request to the start of a copy's
export const OWNER_SPACE_MS = 3 * SEC;       // from the end of a copy's to the start of the main Zenith's
export const LAPSE_MS = 10 * SEC;            // a request without its end holds nobody up any longer; it stays counted
const LATE_DONE_MS = MIN;                    // an end that comes later belongs to no open request
export const HERE_MS = 15 * MIN;             // without a check-in for this long the copies are not served
export const AFTER_GAP_MS = HOUR;            // and after it, or after the main Zenith went on alone, not for this long
export const OWNER_WAITS_MS = 30 * MIN;      // the main Zenith heard only "wait" for this long: the copies stop first
const ALONE_MS = HOUR;                       // and from here on it goes on by itself
const LATE_SLOT_MS = 2 * SEC;                // how long after a caller asked for a slot the desk may still have counted it
const KEEP_REQUESTS_MS = 2 * HOUR;
export const KEEP_PAGES_MS = 3 * 24 * HOUR;

const iso = (ms) => new Date(ms).toISOString();
const isoOf = (v) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? iso(t) : null; };

// A request belongs to the last hour until 60 minutes after its end, since the site saw it somewhere between the two.
const IN_HOUR = "COALESCE(r.ended_at, r.at) >= ?2";
const COUNT = (which) => `(SELECT COUNT(*) FROM desk_requests r WHERE ${IN_HOUR}${which ? ` AND ${which}` : ""})`;
const ANALYSTS = "r.kind <> 'owner'";
// backoffNow's level, in SQL: a day without a block gives two back.
export const LEVEL = `MIN(${PER_HOUR}, COALESCE(d.level + ${LEVEL_RAISE_PER_DAY} * ((CAST(strftime('%s', ?1) AS INTEGER) - CAST(strftime('%s', d.level_at) AS INTEGER)) / 86400), ${PER_HOUR}))`;

// ?1 now ?2 an hour ago ?3 LAPSE_MS ago ?4 OWNER_SPACE_MS ago
const OWNER_WORD = `CASE
    WHEN d.own_paused_until > ?1 THEN 'paused'
    WHEN ${COUNT()} >= ${PER_HOUR} AND ${COUNT(ANALYSTS)} > 0 THEN 'wait'
    WHEN d.level_by = 'analysts' AND ${LEVEL} < ${PER_HOUR} AND ${COUNT()} >= ${LEVEL} THEN 'wait'
    WHEN EXISTS (SELECT 1 FROM desk_requests r WHERE ${ANALYSTS} AND ((r.ended_at IS NULL AND r.at > ?3) OR r.ended_at > ?4)) THEN 'soon'
    ELSE 'ok' END`;
// ?1 to ?3 as above (SPACE_MS is LAPSE_MS) ?4 HERE_MS ago ?5 OWNER_WAITS_MS ago ?6 LIST_GAP_MS ago ?7 MARK_MS ago ?8 kind ?9 a list
// ?10 for an auxiliary name ?11 a pasted link itself. While a copy's request is out, that is the answer whatever the limits
// say: it may be bringing the very page that this one is for.
const ANALYSTS_WORD = `CASE
    WHEN d.stopped = 1 THEN 'stopped'
    WHEN d.here_at IS NULL OR d.here_at < ?4 THEN 'no_owner'
    WHEN d.own_paused_until > ?1 OR d.owner_paused_until > ?1 THEN 'paused'
    WHEN d.serve_from > ?1 OR d.waiting_since <= ?5 THEN 'wait'
    WHEN EXISTS (SELECT 1 FROM desk_requests r WHERE ${ANALYSTS} AND r.ended_at IS NULL AND r.at > ?3) THEN 'space'
    WHEN ?11 = 1 AND d.look_first = 1 THEN 'look'
    WHEN ${COUNT()} >= ${LEVEL} - ${LEAVE_FREE} OR ${COUNT(ANALYSTS)} >= ${LEVEL} / 2 THEN 'wait'
    WHEN ?8 = 'aux' AND ${COUNT("r.kind = 'aux'")} >= ${AUX_MAX} THEN 'wait'
    WHEN ?8 = 'paste' AND ${COUNT("r.kind = 'paste'")} >= ${PASTES_MAX} THEN 'wait'
    WHEN ?10 = 1 AND d.coverage_mark_at > ?7 THEN 'wait'
    WHEN ?9 = 1 AND EXISTS (SELECT 1 FROM desk_requests r WHERE ${ANALYSTS} AND r.list = 1 AND r.at > ?6) THEN 'wait'
    WHEN EXISTS (SELECT 1 FROM desk_requests r WHERE (r.ended_at IS NULL AND r.at > ?3) OR r.ended_at > ?3) THEN 'space'
    ELSE 'ok' END`;
// The newest open request of a kind. ?1 kind ?2 LATE_DONE_MS ago
const OPEN = "(SELECT id FROM desk_requests WHERE kind = ?1 AND ended_at IS NULL AND at >= ?2 ORDER BY at DESC, id DESC LIMIT 1)";

export const SQL = {
  ownerWord: `SELECT ${OWNER_WORD} AS word FROM desk d WHERE d.id = 1`,
  // The main Zenith got a slot, so it waits no longer. ?5 ALONE_MS ago ?6 AFTER_GAP_MS from now
  ownerServed: `UPDATE desk AS d SET serve_from = CASE WHEN d.waiting_since <= ?5 THEN ?6 ELSE d.serve_from END, waiting_since = NULL
   WHERE d.id = 1 AND d.waiting_since IS NOT NULL AND ${OWNER_WORD} = 'ok'`,
  ownerSlot: `INSERT INTO desk_requests (at, kind) SELECT ?1, 'owner' FROM desk d WHERE d.id = 1 AND ${OWNER_WORD} = 'ok'`,
  analystsWord: `SELECT ${ANALYSTS_WORD} AS word, (SELECT MAX(COALESCE(ended_at, at)) FROM desk_requests) AS last,
    EXISTS (SELECT 1 FROM desk_requests WHERE ended_at IS NULL AND at > ?3) AS out FROM desk d WHERE d.id = 1`,
  analystsSlot: `INSERT INTO desk_requests (at, kind, list) SELECT ?1, ?8, ?9 FROM desk d WHERE d.id = 1 AND ${ANALYSTS_WORD} = 'ok'`,
  end: "UPDATE desk_requests SET ended_at = ?2 WHERE id = ?1 AND ended_at IS NULL",
  // An end without an open request is a request nobody announced. ?3 now
  countEnd: `INSERT INTO desk_requests (at, ended_at, kind) SELECT ?3, ?3, ?1 WHERE ${OPEN} IS NULL`,
  endOpen: `UPDATE desk_requests SET ended_at = ?3 WHERE id = ${OPEN}`,
  giveBack: `DELETE FROM desk_requests WHERE id = ${OPEN}`,
  lookWent: "UPDATE desk SET look_first = 0 WHERE id = 1 AND look_first = 1",
  mark: "UPDATE desk SET coverage_mark_at = ?1 WHERE id = 1",
  level: "SELECT step, level, level_at, level_by FROM desk WHERE id = 1",
  // One block after the other: a second one at the same time starts again from what the first wrote.
  // ?1 step ?2 level ?3 at ?4 by ?5 until ?6 reason ?7 to ?9 the record it was made from
  block: (whose) => `UPDATE desk SET step = ?1, level = ?2, level_at = ?3, level_by = ?4, look_first = 1,
    ${whose}_pause_reason = CASE WHEN ${whose}_paused_until > ?5 THEN ${whose}_pause_reason ELSE ?6 END,
    ${whose}_paused_until = CASE WHEN ${whose}_paused_until > ?5 THEN ${whose}_paused_until ELSE ?5 END
   WHERE id = 1 AND step IS ?7 AND level IS ?8 AND level_at IS ?9`,
  // ?1 [{ at, to }]: requests the desk did not confirm, each once. The desk has one already when it was told of the same time
  // before, or when it counted the request after all and only its answer was lost: a row that never got its end, or that an end
  // alone made. Such a row belongs to the last of these times before it. A request with a slot and an end is another one, however
  // near: the requests of a redirect follow each other within a second.
  unconfirmed: `INSERT INTO desk_requests (at, ended_at, kind) SELECT json_extract(u.value, '$.at'), json_extract(u.value, '$.at'), 'owner' FROM json_each(?1) u
   WHERE NOT EXISTS (SELECT 1 FROM desk_requests r WHERE r.kind = 'owner' AND (r.ended_at IS NULL OR r.ended_at = r.at)
     AND r.at BETWEEN json_extract(u.value, '$.at') AND json_extract(u.value, '$.to')
     AND NOT EXISTS (SELECT 1 FROM json_each(?1) v WHERE json_extract(v.value, '$.at') > json_extract(u.value, '$.at') AND json_extract(v.value, '$.at') <= r.at))`,
  // ?1 now ?2 pause ?3 reason ?4 waiting since ?5 HERE_MS ago ?6 ALONE_MS ago ?7 AFTER_GAP_MS from now
  here: `UPDATE desk SET here_at = ?1, owner_paused_until = ?2, owner_pause_reason = ?3, waiting_since = ?4,
    look_first = CASE WHEN ?2 > ?1 THEN 1 ELSE look_first END,
    serve_from = CASE WHEN here_at IS NULL OR here_at < ?5 OR (waiting_since <= ?6 AND (?4 IS NULL OR ?4 > waiting_since)) THEN ?7 ELSE serve_from END
   WHERE id = 1`,
  oldRequests: "DELETE FROM desk_requests WHERE at < ?1",
  oldPages: "DELETE FROM transcript_pages WHERE test = 0 AND read_at < ?1",
  own: "SELECT own_paused_until, own_pause_reason FROM desk WHERE id = 1",
  resume: "UPDATE desk SET own_paused_until = ?1 WHERE id = 1 AND own_paused_until > ?1",
};

// A block pauses this site for both readers and halves what may go in an hour. A level that a block of the copies' reader
// lowered holds for the main Zenith too, and goes on doing so when the main Zenith sees the next block.
async function block(env, who, res, now) {
  for (let i = 0; i < 20; i++) {
    const d = await env.DB.prepare(SQL.level).first();
    const was = backoffNow({ backoff: d.level_at ? { step: d.step, level: d.level, at: d.level_at } : null }, SA_POLICY, now);
    const p = blockPause(was, res, SA_POLICY, now);
    const by = who === "owner" && !(d.level_by === "analysts" && was.level < PER_HOUR) ? "owner" : "analysts";
    const r = await env.DB.prepare(SQL.block(who === "owner" ? "owner" : "own"))
      .bind(p.backoff.step, p.backoff.level, p.backoff.at, by, iso(now + p.ms), p.reason, d.step, d.level, d.level_at).run();
    if (r.meta.changes) return;
  }
  throw new Error("block not stored");
}
const resOf = (status, retryAfterMs) => ({ status: String(status), retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : null });

// The end of a request known by its kind alone: the newest open one of that kind.
async function endOf(env, kind, res, blocks, now) {
  const since = iso(now - LATE_DONE_MS);
  if (res.status === "not_sent") { await env.DB.prepare(SQL.giveBack).bind(kind, since).run(); return; }
  if (blocks) await block(env, kind === "owner" ? "owner" : "analysts", res, now);
  await env.DB.batch([SQL.countEnd, SQL.endOpen].map((q) => env.DB.prepare(q).bind(kind, since, iso(now))));
}

// --- The main Zenith's four calls ---------------------------------------------------------------------------------
export const slot = (env, { now = Date.now() } = {}) => guarded("desk slot", async () => {
  const at = [iso(now), iso(now - HOUR), iso(now - LAPSE_MS), iso(now - OWNER_SPACE_MS)];
  const [word] = await env.DB.batch([env.DB.prepare(SQL.ownerWord).bind(...at),
    env.DB.prepare(SQL.ownerServed).bind(...at, iso(now - ALONE_MS), iso(now + AFTER_GAP_MS)), env.DB.prepare(SQL.ownerSlot).bind(...at)]);
  return word.results[0].word;
});

export const done = (env, status, retryAfterMs = null, { now = Date.now() } = {}) => guarded("desk done", async () => {
  const res = resOf(status, retryAfterMs);
  await endOf(env, "owner", res, isBlock(res), now);
  return true;
});

export const here = (env, report, { now = Date.now() } = {}) => guarded("desk here", async () => {
  const until = isoOf(report?.paused_until), db = env.DB;
  const missed = (Array.isArray(report?.unconfirmed) ? report.unconfirmed : []).map(isoOf)
    .filter((at) => at && at <= iso(now) && at > iso(now - KEEP_REQUESTS_MS))
    .map((at) => ({ at, to: iso(Date.parse(at) + LATE_SLOT_MS) }));
  // In one transaction, so the check-in that lets the copies go on never stands without the requests it brought.
  const res = await db.batch([
    db.prepare(SQL.unconfirmed).bind(JSON.stringify(missed)),
    db.prepare(SQL.here).bind(iso(now), until, until && report.reason != null ? String(report.reason).slice(0, 60) : null, isoOf(report?.waiting_since),
      iso(now - HERE_MS), iso(now - ALONE_MS), iso(now + AFTER_GAP_MS)),
    db.prepare(SQL.oldRequests).bind(iso(now - KEEP_REQUESTS_MS)),
    db.prepare(SQL.oldPages).bind(iso(now - KEEP_PAGES_MS)),
    db.prepare(SQL.own),
  ]);
  const own = res[4].results[0], on = own.own_paused_until > iso(now);
  return { paused_until: on ? own.own_paused_until : null, reason: on ? own.own_pause_reason : null, pause_ended_at: on ? null : own.own_paused_until };
});

export const resume = (env, { now = Date.now() } = {}) => guarded("desk resume", async () => {
  await env.DB.prepare(SQL.resume).bind(iso(now)).run();
  return true;
});

// --- The shared reader's side (transcripts.js) ----------------------------------------------------------------------
// Asks one slot. kind: coverage, aux or paste. aux: for an auxiliary name. link: a pasted link itself, not robots.txt.
// -> { id } or { word }: stopped, no_owner, paused, wait, look (a look must go before a pasted link), or space with
// { until, out }: when the last request is far enough back, and whether it is still out.
export async function reserve(env, { kind, list = false, aux = kind === "aux", link = false }, now) {
  const at = [iso(now), iso(now - HOUR), iso(now - SPACE_MS), iso(now - HERE_MS), iso(now - OWNER_WAITS_MS), iso(now - LIST_GAP_MS), iso(now - MARK_MS),
    kind, Number(list), Number(aux), Number(link)];
  const [said, put] = await env.DB.batch([env.DB.prepare(SQL.analystsWord).bind(...at), env.DB.prepare(SQL.analystsSlot).bind(...at)]);
  const { word, last, out } = said.results[0];
  if (word === "ok") return { id: put.meta.last_row_id };
  return word === "space" ? { word, until: Date.parse(last) + SPACE_MS, out: Boolean(out) } : { word };
}
// The end of a request that reserve() gave. An answer that is no block ends the time after a pause in which pasted links wait.
export async function finish(env, id, res, now) {
  const blocked = isBlock(res);
  if (blocked) await block(env, "analysts", res, now);
  await env.DB.batch([env.DB.prepare(SQL.end).bind(id, iso(now)), ...(blocked ? [] : [env.DB.prepare(SQL.lookWent)])]);
}
// The end of a pasted link that a copy read itself. A 403 is the answer to that link alone: it pauses nobody. If the site
// really blocks, the next look hears it.
export function linkDone(env, status, retryAfterMs, now) {
  const res = resOf(status, retryAfterMs);
  return endOf(env, "paste", res, isBlock(res) && res.status !== "http_403", now);
}
export const markCoverage = (env, now) => env.DB.prepare(SQL.mark).bind(iso(now)).run();
