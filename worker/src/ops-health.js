// Operations: what zenith-ops (ops/, a separate Worker with no public address) may read of this Zenith, and the proof that
// its crons run. All of it is off while the secret OPS_TOKEN is unset: no statement, no write, no changed byte.
//
//   opsHealth   counts and times in one fixed shape, over the private entrypoint (ops-entry.js). Every statement reads
//               fixed columns, never a title, an address, a text, a reason, a note or an error, and names no source. The one
//               exception is the reader's own row of earnings_state: its words are compared here and never leave.
//   opsBeat     one meta row for each cron expression (ops_beat:tick, :am, :pm, :week), written at the top of every
//               cron run, at most once a minute, and ops_beat:since once, the time the first was written. A quiet tick
//               leaves no other trace, so without it nobody can tell a quiet hour from a dead cron.
//   OPS_SEEN    on the main Zenith each answer is stamped in meta (its only write), so that the watchdog (ops-alert.js)
//               notices when zenith-ops itself stops asking.
import COVERED from "./covered.json";
import PLACES from "./source-places.json";
import { MAX_ATTEMPTS, nowIso, routeNamedOn, tokenMatches, universeSql } from "./lib.js";
import { auxClaimableSql, coverageClaimableSql, STUB_READ_HOLD_MINUTES } from "./claimable.js";
import { HOLD_MINUTES } from "./bill-lines.js";
import { WARGOV_HOLD_MINUTES } from "./wargov.js";
import { AUX_TEXT_HOLD_MINUTES } from "./aux-text.js";
import { auxTextShown } from "./text-class.js";
import { opsOn } from "./push-routes.js";
import { earningsOn, summarizeOn } from "./earnings-mode.js";
import { BACKSTOP_DAYS, DUE_SQL } from "./earnings-api.js";
import { FULL_SOURCE_SQL } from "./earnings-store.js";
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
// The earnings part, null while EARNINGS is off (it then sends no statement either).
//   stuck   why transcripts are not being read, as a number (ops-alert.js has the words). A main Zenith reports 1 its own
//           pause because the site's terms changed, 2 another pause of its own, 3 the shared reader's pause, 4 that the
//           shared count of requests only ever says to wait. A copy reports what that one cannot see: a transcript is due
//           and the only answers were 5 that the main Zenith does not check in, 6 that the reader is stopped by hand.
//           1 and 4 hold at once, the others after STUCK_MIN. Of several the lowest number.
//   cards   how many cards have waited longer than CARD_LATE_MIN with their text ready, and since when the oldest has.
export const STUCK_MIN = 6 * 60;
export const REPORT_FRESH_MIN = 15;       // a copy notes such an answer at each ask, so an older one is no longer so
export const CARD_LATE_MIN = 12 * 60;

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
// Waiting: what the claim could hand out now (claimable.js, the claims' own rules), or has handed out and not got back, or
// will give up: a row out of attempts is ungraded, and waits until a claim has really taken it off the list. A row that is held back on purpose (a bill's lines, a digest's or a page's text still being read, the arrival gate) is not.
// ?1 now, ?2 the hold of a bill or a war.gov digest, (auxiliary) ?3 the attempts at which a claim gives up, ?4 and ?5 the
// text and the stub hold; a hold whose switch is off is bound to NEVER, which no row is newer than.
const COVERAGE_WAITING = `state IN ('pending','claimed') AND ((${coverageClaimableSql("?1", "?2")}) OR (state = 'claimed' AND claimed_until >= ?1))`;
const AUX_WAITING = `i.state IN ('pending','claimed') AND ((${auxClaimableSql({ nowP: "?1", wargovP: "?2", attemptsP: "?3", show: true, holdP: "?4", named: true, stubP: "?5" })})
  OR (i.state = 'claimed' AND i.claimed_until >= ?1) OR i.attempts >= ?3)`;
const NEVER = "9999-12-31T23:59:59.999Z";
// The waiting clock runs from when an item entered the queue (GET /v1/ops oldest_coverage_waiting_at), never from when it
// was first seen: a new copy takes in two weeks of history at once. An item that came out of a hold, or back for a new
// grade, is older than its wait: the checker also keeps since when it has seen that list wait (ops/src/rules.js seenWaiting).
const QUEUED = "MIN(COALESCE(released_at, ingested_at)) AS t, COUNT(*) AS n";
export const HEALTH_SQL = Object.freeze({
  coverage: `SELECT ${QUEUED} FROM items WHERE ${COVERAGE_WAITING} AND ticker IN ${universeSql(COVERED.tickers)}`,
  aux: `SELECT ${QUEUED} FROM aux_items i WHERE ${AUX_WAITING}`,
  graded: "SELECT graded_at AS t FROM grades ORDER BY id DESC LIMIT 1",
  auxGraded: "SELECT graded_at AS t FROM aux_grades ORDER BY id DESC LIMIT 1",
  // The same without the grades that an admin call carries over (reroute-named.js CARRY_SQL): those are no sign of the grader.
  auxGiven: "SELECT graded_at AS t FROM aux_grades WHERE run_id NOT LIKE 'reroute:%' ORDER BY id DESC LIMIT 1",
  run: "SELECT MAX(last_seen_at) AS t FROM (SELECT last_seen_at FROM runs ORDER BY started_at DESC LIMIT 20)",
  beats: `SELECT key, value FROM meta WHERE key IN ('ops_beat:since', ${BEAT_NAMES.map((b) => `'ops_beat:${b}'`).join(", ")})`,
  // ?1 the limit of covered_sec, ?2 that of the two other covered lanes. A source never polled counts from when the copy
  // began to follow it; a paused one is not late. ?3 the sources that come by e-mail: nobody polls them, so they are not counted.
  copySources: `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(s.last_ok, m.subscribed_at) < CASE m.lane WHEN 'covered_sec' THEN ?1 ELSE ?2 END), 0) AS late
    FROM mirror_sources m LEFT JOIN source_state s ON s.key = m.source_key
   WHERE m.status IN ('active','trial') AND m.lane IN ('covered_release','covered_wire','covered_sec')
     AND m.source_key NOT IN (SELECT value FROM json_each(?3))`,
  feed: "SELECT key, value FROM mirror_meta WHERE key IN ('feed_last_ok_at', 'sources_unknown', 'feed_hold_since')",
  // Every source past ?1, or failing with no good poll since ?2; the covered ones are picked below.
  ownerSources: "SELECT key FROM source_state WHERE next_poll_at < ?1 OR (fail_count > 0 AND (last_ok IS NULL OR last_ok < ?2))",
  // ?1 the row the transcript reader keeps about itself: "desk" on the main Zenith, "reader" in a copy.
  reader: "SELECT value FROM earnings_state WHERE key = ?1",
  // The cards the claim could hand out (earnings-api.js DUE_SQL and its window, ?1), ready since before ?2. Ready since: no
  // card yet, the first text; a call text no full card has used, that text; else the owner's "write again". release_text_at
  // is when the release was stored: the text's own time can be days older.
  cards: `SELECT COUNT(*) AS n, MIN(r.t) AS t FROM (
      SELECT CASE WHEN z.last_summary_at IS NULL THEN MIN(COALESCE(z.release_text_at, z.unused_at), COALESCE(z.unused_at, z.release_text_at))
          WHEN z.full_text_id IS NOT NULL AND z.full_covered = 0 THEN z.unused_at ELSE z.regen_at END AS t
        FROM (SELECT y.*, EXISTS (SELECT 1 FROM earnings_summaries s, json_each(s.text_ids_json) j WHERE s.event_id = y.id AND s.stage = 'full' AND j.value = y.full_text_id) AS full_covered
          FROM (SELECT e.id, e.release_text_at,
              EXISTS (SELECT 1 FROM earnings_texts r WHERE r.event_id = e.id AND r.kind = 'release') AS has_release,
              (SELECT MAX(t.id) FROM earnings_texts t WHERE t.event_id = e.id AND ${FULL_SOURCE_SQL}) AS full_text_id,
              (SELECT MIN(t.fetched_at) FROM earnings_texts t WHERE t.event_id = e.id AND ${FULL_SOURCE_SQL} AND NOT EXISTS
                (SELECT 1 FROM earnings_summaries s, json_each(s.text_ids_json) j WHERE s.event_id = e.id AND s.stage = 'full' AND j.value = t.id)) AS unused_at,
              (SELECT MAX(s.submitted_at) FROM earnings_summaries s WHERE s.event_id = e.id) AS last_summary_at,
              (SELECT MAX(a.at) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'regenerate') AS regen_at
            FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id
            WHERE e.release_at >= ?1 AND w.enabled = 1) y) z
       WHERE ${DUE_SQL}) r WHERE r.t < ?2`,
  stamp: `INSERT INTO meta (key, value) VALUES ('${OPS_SEEN}', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
});

const rowsOf = (r) => r?.results || [];
const first = (r) => rowsOf(r)[0] ?? {};
// A time leaves as an ISO time or not at all, so no other text of a column can.
const TIME_RE = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/;
const timeOf = (v) => { const ms = TIME_RE.test(v ?? "") ? Date.parse(v) : NaN; return Number.isFinite(ms) ? nowIso(ms) : null; };
const listOf = (waiting, graded) => ({ waiting: Number(first(waiting).n) || 0, oldest_at: timeOf(first(waiting).t), graded_at: timeOf(first(graded).t) });

// The reads of the "grading" part, and that part from their results: also what grader-silent.js looks at (carried: false).
export const gradingReads = (env, now, { carried = true } = {}) => [
  env.DB.prepare(HEALTH_SQL.coverage).bind(nowIso(now), nowIso(now - HOLD_MINUTES * MIN)),
  env.DB.prepare(HEALTH_SQL.aux).bind(nowIso(now), nowIso(now - WARGOV_HOLD_MINUTES * MIN), MAX_ATTEMPTS, auxTextShown(env) ? nowIso(now - AUX_TEXT_HOLD_MINUTES * MIN) : NEVER,
    routeNamedOn(env) ? nowIso(now - STUB_READ_HOLD_MINUTES * MIN) : NEVER),
  ...[HEALTH_SQL.graded, carried ? HEALTH_SQL.auxGraded : HEALTH_SQL.auxGiven, HEALTH_SQL.run].map((q) => env.DB.prepare(q))];
export const gradingOf = ([cov, aux, graded, auxGraded, run]) => ({ coverage: listOf(cov, graded), aux: listOf(aux, auxGraded), run_at: timeOf(first(run).t) });

// The reader's row as { cause, since }, or null when nothing is stuck. A row that cannot be read says nothing.
function stuckOf(copy, value, now) {
  let r = null;
  try { r = JSON.parse(value ?? "null"); } catch { /* says nothing */ }
  const ms = (v) => Date.parse(timeOf(v) ?? "");                       // NaN compares false
  const long = (v) => now - ms(v) > STUCK_MIN * MIN, ahead = (p) => ms(p?.until) > now;
  const is = (cause, since) => ({ cause, since: timeOf(since) });
  if (copy) {
    const cause = r?.why === "no_owner" ? 5 : r?.why === "stopped" ? 6 : null;
    return cause && long(r.since) && now - ms(r.at) < REPORT_FRESH_MIN * MIN ? is(cause, r.since) : null;
  }
  const own = r?.own, desk = r?.desk;
  if (ahead(own) && own.reason === "terms_changed") return is(1, own.since);
  if (ahead(own) && long(own.since)) return is(2, own.since);
  if (ahead(desk) && long(desk.since)) return is(3, desk.since);
  return timeOf(r?.alone_since) ? is(4, r.waiting_since ?? r.alone_since) : null;
}

// health({ token }) -> { v, copy, grading: { coverage, aux: { waiting, oldest_at, graded_at }, run_at }, sources: { followed, late },
//   feed: { ok_at, unknown } (null on the main Zenith), crons: { since, tick, am, pm, week },
//   earnings: { stuck: { cause, since } | null, cards: { late, oldest_at } } (null while EARNINGS is off) }, or null.
export async function opsHealth(env, props, args, { now = Date.now(), guard = copyGuard } = {}) {
  try {
    const who = await opsCaller(env, props, args?.token, guard);
    if (!who) return null;
    const db = env.DB, nm = env.NEWS, S = HEALTH_SQL, copy = who.copy;
    const at = (min) => nowIso(now - min * MIN);
    const reads = [...gradingReads(env, now), db.prepare(S.beats)];
    const on = earningsOn(env), writes = summarizeOn(env); // detect reads transcripts and writes no card
    if (on) reads.push(db.prepare(S.reader).bind(copy ? "reader" : "desk"));
    if (writes) reads.push(db.prepare(S.cards).bind(at(BACKSTOP_DAYS * 24 * 60), at(CARD_LATE_MIN)));
    const [cov, aux, graded, auxGraded, run, beats, reader, cards] = await db.batch(copy ? reads : [...reads, db.prepare(S.stamp).bind(nowIso(now))]);
    let sources, feed = null;
    if (copy) {
      const [s, f] = await nm.batch([nm.prepare(S.copySources).bind(at(LATE_MIN.covered_sec), at(LATE_MIN.covered_release), JSON.stringify(PLACES.mailed ?? [])), nm.prepare(S.feed)]);
      const kept = new Map(rowsOf(f).map((r) => [r.key, r.value]));
      // While the feed says to wait the mirror's poll times stand still, so none is late. A hold that is left on stops
      // the feed's own time after an hour (feed-pull.js), and that is the alarm then.
      sources = { followed: Number(first(s).n) || 0, late: kept.has("feed_hold_since") ? 0 : Number(first(s).late) || 0 };
      feed = { ok_at: timeOf(kept.get("feed_last_ok_at")), unknown: Number(kept.get("sources_unknown")) || 0 };
    } else {
      const late = rowsOf(await nm.prepare(S.ownerSources).bind(at(OWNER_OVERDUE_MIN), at(OWNER_FAILING_MIN)).all()).filter((r) => Object.hasOwn(COVERED.sources, r.key));
      sources = { followed: Object.keys(COVERED.sources).length, late: late.length };
    }
    const beat = new Map(rowsOf(beats).map((r) => [r.key.slice("ops_beat:".length), r.value]));
    return {
      v: 1, copy,
      grading: gradingOf([cov, aux, graded, auxGraded, run]),
      sources, feed,
      crons: Object.fromEntries(["since", ...BEAT_NAMES].map((k) => [k, timeOf(beat.get(k))])),
      earnings: on ? { stuck: stuckOf(copy, first(reader).value, now),
        cards: writes ? { late: Number(first(cards).n) || 0, oldest_at: timeOf(first(cards).t) } : { late: 0, oldest_at: null } } : null,
    };
  } catch (e) {
    console.error("ops health failed", e?.name || "Error");
    return null;
  }
}
