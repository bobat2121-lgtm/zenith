// Grader fast lane (switch GRADER_FIRE off | dry | on; off when unset or unknown). When PRIORITY rows become
// claimable, the grader routine is started through its API trigger (POST GRADER_FIRE_URL with GRADER_FIRE_TOKEN,
// the request format of earnings-fire.js) instead of waiting for its hourly schedule. The routine's normal
// procedure (grader/GRADER.md) claims what is waiting; the text sent is a fixed line that asks for nothing else.
//   Priority: a pending, claimable coverage row of a covered name's own channel (covered.json sources), an SEC
//     filing (edgar_* or an sec.gov page) or an official record (records.js; wide-net keys never), or a row of a
//     named funding-program source (covered.json counterparty coverage_program; program-news.js), and a pending
//     auxiliary row of a record or SEC source, plus any source key or auxiliary entity on the owner's list
//     (grader-priority.json, empty by default). Held rows (lib.js HELD_SQL) and bill rows inside their
//     autonomy-lines hold are not claimable and do not count.
//   Trigger (slot): the first priority arrival (COALESCE(released_at, ingested_at)) after the newest attempt and
//     within ARRIVAL_WINDOW_MS. Rows that arrived before an attempt are that attempt's; if its run left them, the
//     hourly schedule takes them (one exception under minute ticks: a late read, below).
//   Debounce: a slot fires on the first tick at least the debounce after its first arrival, so arrivals close
//     together share one run. MINUTE_TICK on or lite (minute-tick.js): DEBOUNCE_MS, less TICK_SLACK_MS for the
//     spread of cron start times (the next minute tick). MINUTE_TICK off: FIVE_MIN_DEBOUNCE_MS (the next 5-minute
//     tick), the timing before minute ticks existed.
//   Readiness (MINUTE_TICK on or lite only): a row counts only once the claim could hand it out with its text.
//     Coverage: read (excerpt_status set), its first read tried, or READ_WAIT_MS since it arrived. Auxiliary: the
//     aux claim's own rules (claimable.js auxClaimableSql): a war.gov digest without its text inside
//     WARGOV_HOLD_MINUTES, out of attempts (MAX_ATTEMPTS; the claim gives those up), and the text hold
//     (AUX_TEXT_SHOW) and stub hold (ROUTE_NAMED) while their switches are on. A row that arrived before the newest
//     attempt but inside ARRIVAL_WINDOW_MS, and was read after the attempt, triggers at its read time (coverage
//     excerpt_at; aux page_at only while AUX_TEXT_SHOW is on, the only time the page read changes what the claim
//     hands out), so a late read still opens a slot; an older row never does (a backlog read is the hourly run's).
//     The runs read looks back RUN_LOOKBACK_MS (idx_runs_started, never the whole table). MINUTE_TICK off: the
//     state read is the statement it was before minute ticks existed.
//   Skips (recorded once per slot and reason; a later tick may still fire the slot): in_flight (a lock taken in
//     the last PENDING_MS, or a fire sent in the last IN_FLIGHT_MS with no grader activity since), recent_run
//     (a grader run claimed or submitted in the last RECENT_RUN_MS, MINUTE_TICK off FIVE_MIN_RECENT_RUN_MS:
//     runs.last_seen_at), run_open (MINUTE_TICK on or lite only: a coverage or aux claim taken in the last
//     RUN_OPEN_MS is still out, so a run is still grading it; RECENT_RUN_MS alone would let a second session start
//     beside a run that grades one batch for longer than that), hour_cap / day_cap (requests in the trailing hour /
//     24 hours at the cap: with MINUTE_TICK on or lite PER_HOUR 12 and PER_DAY 60, off FIVE_MIN_PER_HOUR 3 and
//     FIVE_MIN_PER_DAY 30, or the secrets GRADER_FIRE_PER_HOUR / GRADER_FIRE_PER_DAY, whole numbers up to
//     PER_HOUR_MAX / PER_DAY_MAX; the routine API allows 30 fires an hour per routine). Fires stay one at a time.
//   Lock: grader_fires.slot (migration 0050); INSERT ... ON CONFLICT turns only a skipped slot into the attempt,
//     so two isolates never fire twice for one slot, and the INSERT takes no lock while another slot's attempt
//     (pending, sent or dry) is newer than PENDING_MS, so two ticks that read different slots never both fire.
//   Outcomes: sent | auth | rate_limited | error, dry (GRADER_FIRE=dry: recorded and counted, nothing sent),
//     no_secret | bad_url (no request). The token goes in the Authorization header only: never logged, never stored.
//   Off: no statement, no request and no log line on any cron stage, and GET /v1/ops gains no key.
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import OWNER from "./grader-priority.json";
import { HELD_SQL, routeNamedOn, LEASE_MINUTES, MAX_ATTEMPTS } from "./lib.js";
import { BILL_HOLD_SQL, HOLD_MINUTES } from "./bill-lines.js";
import { isWideNetSource, recordCounterpartyKeys, coverageProgramKeys } from "./records.js";
import { onList } from "./source-lists.js";
import { lockedUntil } from "./ask-lock.js";
import { postFire, FIRE_URL_RE } from "./earnings-fire.js";
import { minuteMode } from "./minute-tick.js";
import { auxTextHoldSql, auxStubHoldSql, STUB_READ_HOLD_MINUTES } from "./claimable.js";
import { AUX_TEXT_HOLD_MINUTES } from "./aux-text.js";
import { auxTextShown } from "./text-class.js";
import { WARGOV_HOLD_MINUTES } from "./wargov.js";

const MIN = 60_000, HOUR = 60 * MIN;
// MINUTE_TICK on or lite.
export const DEBOUNCE_MS = 1 * MIN;
export const TICK_SLACK_MS = 20_000;
export const RECENT_RUN_MS = 5 * MIN;
export const READ_WAIT_MS = 4 * MIN;
export const RUN_LOOKBACK_MS = 6 * HOUR;
export const RUN_OPEN_MS = 10 * MIN;
export const PER_HOUR = 12;
export const PER_DAY = 60;
// MINUTE_TICK off: the timing before minute ticks existed.
export const FIVE_MIN_DEBOUNCE_MS = 4 * MIN;
export const FIVE_MIN_RECENT_RUN_MS = 10 * MIN;
export const IN_FLIGHT_MS = 15 * MIN;
export const PENDING_MS = 2 * MIN;
export const FIVE_MIN_PER_HOUR = 3;
export const FIVE_MIN_PER_DAY = 30;
export const ARRIVAL_WINDOW_MS = 2 * HOUR;
export const PER_HOUR_MAX = 12;
export const PER_DAY_MAX = 100;
// The text the routine receives: fixed, no item data, nothing the grader has to act on.
export const FIRE_TEXT = "Early run: priority items are waiting in zenith-core. Follow grader/GRADER.md as usual.";

export const SKIPS = ["in_flight", "recent_run", "run_open", "hour_cap", "day_cap"];
// Outcomes that used a request slot (the caps count them).
export const REQUESTS = ["pending", "sent", "auth", "rate_limited", "error", "dry"];
// Outcomes of an attempt (the newest one is the trigger's base).
export const ATTEMPTS = [...REQUESTS, "no_secret", "bad_url"];
const list = (xs) => xs.map((x) => `'${String(x).replaceAll("'", "''")}'`).join(", ");

const norm = (v) => String(v ?? "").trim().toLowerCase();
// The timing decide() uses: minute (MINUTE_TICK on or lite) or five (off).
export const MINUTE_TIMING = Object.freeze({ cadence: "minute", debounce: DEBOUNCE_MS, slack: TICK_SLACK_MS, recent: RECENT_RUN_MS, open: true });
export const FIVE_MIN_TIMING = Object.freeze({ cadence: "five_minute", debounce: FIVE_MIN_DEBOUNCE_MS, slack: 0, recent: FIVE_MIN_RECENT_RUN_MS, open: false });
export const fireTiming = (env) => (minuteMode(env) === "off" ? FIVE_MIN_TIMING : MINUTE_TIMING);
export function fireMode(env) {
  const v = norm(env?.GRADER_FIRE);
  return v === "on" || v === "dry" ? v : "off";
}

function capOf(raw, dflt, max) {
  const s = String(raw ?? "").trim();
  if (!/^\d{1,4}$/.test(s)) return dflt;
  return Math.min(max, Number(s));
}
// The defaults follow MINUTE_TICK (12 / 60 with minute ticks, 3 / 30 off), so MINUTE_TICK off is the whole rollback.
export function fireCaps(env) {
  const minute = minuteMode(env) !== "off";
  return { per_hour: capOf(env?.GRADER_FIRE_PER_HOUR, minute ? PER_HOUR : FIVE_MIN_PER_HOUR, PER_HOUR_MAX),
    per_day: capOf(env?.GRADER_FIRE_PER_DAY, minute ? PER_DAY : FIVE_MIN_PER_DAY, PER_DAY_MAX) };
}

// null when a fire may be sent, else the outcome recorded without a request.
export function fireSecrets(env) {
  const url = String(env?.GRADER_FIRE_URL ?? "").trim(), token = String(env?.GRADER_FIRE_TOKEN ?? "").trim();
  if (!url || !token) return { outcome: "no_secret" };
  if (!FIRE_URL_RE.test(url)) return { outcome: "bad_url" };
  return { url, token };
}

// The owner's list: plain keys only (letters, digits, _ . : -), deduplicated, in file order.
const KEY_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
export function ownerList(cfg = OWNER) {
  const keys = (xs) => [...new Set((Array.isArray(xs) ? xs : []).filter((k) => typeof k === "string" && KEY_RE.test(k)))];
  return { sources: keys(cfg?.sources), entities: keys(cfg?.entities) };
}

// The priority source keys of each pipeline, sorted (owner keys included, wide-net keys only when the owner lists them).
// Coverage also takes the coverage_program keys: their rows own Coverage like a covered name's own channel.
export function priorityKeys({ covered = COVERED, aux = AUX, owner = ownerList() } = {}) {
  const notWide = (k) => !isWideNetSource(k, covered, aux);
  const coverage = new Set([...Object.keys(covered?.sources || {}).filter(notWide), ...recordCounterpartyKeys(covered),
    ...coverageProgramKeys(covered).filter(notWide), ...owner.sources]);
  const auxKeys = new Set([...Object.keys(aux?.sources || {}).filter((k) => aux.sources[k]?.record === true || aux.sources[k]?.sec === true).filter(notWide),
    ...owner.sources]);
  return { coverage: [...coverage].sort(), aux: [...auxKeys].sort(), entities: [...owner.entities].sort() };
}

const ARRIVAL = "COALESCE(released_at, ingested_at)";
const SEC_SQL = "(substr(source_key, 1, 6) = 'edgar_' OR url LIKE 'https://www.sec.gov/%' OR url LIKE 'https://sec.gov/%')";
// The state read, one statement. ?1 window start ?2 bill-hold cutoff ?3 an hour ago ?4 a day ago.
// minute (MINUTE_TICK on or lite) adds the readiness rule, the bounded runs read and the open-claim read: ?5
// READ_WAIT_MS ago, ?6 RUN_LOOKBACK_MS ago, ?7 the war.gov hold cutoff, ?8 the lease end of a claim taken
// RUN_OPEN_MS ago, then the text hold cutoff (show) and the stub hold cutoff (named), numbered in that order
// (stateArgs binds the same list). Without minute: the statement as it was before.
export function stateSql(keys = priorityKeys(), { minute = false, show = false, named = false } = {}) {
  const cov = [keys.coverage.length ? `source_key IN (${list(keys.coverage)})` : null, SEC_SQL].filter(Boolean).join(" OR ");
  const aux = [keys.aux.length ? `source_key IN (${list(keys.aux)})` : null, keys.entities.length ? `entity_key IN (${list(keys.entities)})` : null, SEC_SQL]
    .filter(Boolean).join(" OR ");
  const base = `WITH b AS (SELECT MAX(?1, COALESCE(MAX(at), '')) AS since FROM grader_fires WHERE outcome IN (${list(ATTEMPTS)})),`;
  const tail = (runAt, open = "") => `SELECT arr.first_at, arr.n,
  ${runAt} AS run_at,${open}
  (SELECT at FROM grader_fires WHERE outcome IN (${list(ATTEMPTS)}) ORDER BY at DESC LIMIT 1) AS last_at,
  (SELECT outcome FROM grader_fires WHERE outcome IN (${list(ATTEMPTS)}) ORDER BY at DESC LIMIT 1) AS last_outcome,
  (SELECT COUNT(*) FROM grader_fires WHERE outcome IN (${list(REQUESTS)}) AND at >= ?3) AS hour_n,
  (SELECT COUNT(*) FROM grader_fires WHERE outcome IN (${list(REQUESTS)}) AND at >= ?4) AS day_n,
  (SELECT outcome FROM grader_fires WHERE slot = arr.first_at) AS slot_outcome
FROM arr`;
  if (!minute) {
    return `${base}
  arr AS (SELECT MIN(t) AS first_at, COUNT(*) AS n FROM (
    SELECT ${ARRIVAL} AS t FROM items WHERE state = 'pending' AND NOT ${HELD_SQL()} AND ${BILL_HOLD_SQL("?2")}
      AND (${cov}) AND ${ARRIVAL} > (SELECT since FROM b)
    UNION ALL
    SELECT ${ARRIVAL} AS t FROM aux_items WHERE state = 'pending' AND NOT ${HELD_SQL()}
      AND (${aux}) AND ${ARRIVAL} > (SELECT since FROM b)))
${tail("(SELECT MAX(last_seen_at) FROM runs)")}`;
  }
  let n = 8;
  const holdP = show ? `?${++n}` : null, stubP = named ? `?${++n}` : null;
  const since = "(SELECT since FROM b)";
  // A row that arrived after the newest attempt triggers at its arrival; one that arrived before it, inside the
  // arrival window (?1), and was read after it triggers at its read time. Older rows never trigger. No read
  // column (aux with AUX_TEXT_SHOW off): the arrival only.
  const trigger = (read) => (read
    ? `CASE WHEN ${ARRIVAL} > ${since} THEN ${ARRIVAL} WHEN ${ARRIVAL} > ?1 THEN COALESCE(${read}, '') ELSE '' END`
    : ARRIVAL);
  // A claim taken in the last RUN_OPEN_MS still out (its lease ends after ?8): a run is grading it.
  const open = `
  (SELECT EXISTS (SELECT 1 FROM items WHERE state = 'claimed' AND claimed_until > ?8)
       OR EXISTS (SELECT 1 FROM aux_items WHERE state = 'claimed' AND claimed_until > ?8)) AS run_open,`;
  return `${base}
  arr AS (SELECT MIN(t) AS first_at, COUNT(*) AS n FROM (
    SELECT t FROM (SELECT ${trigger("excerpt_at")} AS t FROM items WHERE state = 'pending' AND NOT ${HELD_SQL()} AND ${BILL_HOLD_SQL("?2")}
      AND (${cov}) AND (excerpt_status IS NOT NULL OR excerpt_tries > 0 OR ${ARRIVAL} <= ?5)) WHERE t > ${since}
    UNION ALL
    SELECT t FROM (SELECT ${trigger(show ? "i.page_at" : null)} AS t FROM aux_items i WHERE i.state = 'pending' AND NOT ${HELD_SQL("i.")}
      AND (${aux}) AND NOT (i.source_key = 'wargov_contracts' AND i.excerpt_status IS NULL AND i.nm_first_seen > ?7)
      AND i.attempts < ${Number(MAX_ATTEMPTS)}${show ? `
      AND NOT ${auxTextHoldSql("i.", holdP)}` : ""}${named ? `
      AND NOT ${auxStubHoldSql(stubP)}` : ""}) WHERE t > ${since}))
${tail("(SELECT MAX(last_seen_at) FROM runs WHERE started_at >= ?6)", open)}`;
}
// The binds of stateSql for the same options.
export function stateArgs(now, { minute = false, show = false, named = false } = {}) {
  const iso = (ms) => new Date(ms).toISOString();
  const args = [iso(now - ARRIVAL_WINDOW_MS), iso(now - HOLD_MINUTES * MIN), iso(now - HOUR), iso(now - 24 * HOUR)];
  if (!minute) return args;
  args.push(iso(now - READ_WAIT_MS), iso(now - RUN_LOOKBACK_MS), iso(now - WARGOV_HOLD_MINUTES * MIN), iso(now - RUN_OPEN_MS + LEASE_MINUTES * MIN));
  if (show) args.push(iso(now - AUX_TEXT_HOLD_MINUTES * MIN));
  if (named) args.push(iso(now - STUB_READ_HOLD_MINUTES * MIN));
  return args;
}
// The state options of an env: the readiness rule only with minute ticks, the aux holds only with their switches.
export function stateOpts(env) {
  const minute = minuteMode(env) !== "off";
  return { minute, show: minute && auxTextShown(env), named: minute && routeNamedOn(env) };
}
const stateTexts = onList(() => new Map());
const defaultStateSql = (o) => {
  const k = `${o.minute}|${o.show}|${o.named}`;
  const texts = stateTexts();
  if (!texts.has(k)) texts.set(k, stateSql(priorityKeys(), o));
  return texts.get(k);
};

// ?1 slot ?2 at ?3 n ?4 PENDING_MS ago (no lock while another attempt is newer: two ticks never both fire)
export const LOCK_SQL = `INSERT INTO grader_fires (slot, at, outcome, n) SELECT ?1, ?2, 'pending', ?3
  WHERE NOT EXISTS (SELECT 1 FROM grader_fires WHERE outcome IN ('pending', 'sent', 'dry') AND at > ?4 AND slot != ?1)
  ON CONFLICT (slot) DO UPDATE SET at = excluded.at, outcome = 'pending', n = excluded.n, http_status = NULL, session_id = NULL
  WHERE grader_fires.outcome IN (${list(SKIPS)})`;
// ?1 slot ?2 at ?3 outcome ?4 n
export const SKIP_SQL = `INSERT INTO grader_fires (slot, at, outcome, n) VALUES (?1, ?2, ?3, ?4)
  ON CONFLICT (slot) DO UPDATE SET at = excluded.at, outcome = excluded.outcome, n = excluded.n
  WHERE grader_fires.outcome IN (${list(SKIPS)})`;
// ?1 slot ?2 outcome ?3 http_status ?4 session_id
export const DONE_SQL = "UPDATE grader_fires SET outcome = ?2, http_status = ?3, session_id = ?4 WHERE slot = ?1 AND outcome = 'pending'";

// What a tick does with the state row (pure): { action: "none" | "wait" | "skip" | "fire", why? }.
// timing: FIVE_MIN_TIMING (MINUTE_TICK off, the default) or MINUTE_TIMING.
export function decide(st, now, caps = { per_hour: PER_HOUR, per_day: PER_DAY }, timing = FIVE_MIN_TIMING) {
  if (!st?.first_at || !(Number(st.n) > 0)) return { action: "none" };
  const iso = (ms) => new Date(ms).toISOString();
  if (String(st.first_at) > iso(now - timing.debounce + timing.slack)) return { action: "wait", why: "debounce" };
  const last = st.last_at == null ? null : String(st.last_at);
  const run = st.run_at == null ? null : String(st.run_at);
  if (last && st.last_outcome === "pending" && last > iso(now - PENDING_MS)) return { action: "skip", why: "in_flight" };
  if (last && (st.last_outcome === "sent" || st.last_outcome === "dry") && last > iso(now - IN_FLIGHT_MS) && (run == null || run < last)) {
    return { action: "skip", why: "in_flight" };
  }
  if (run && run >= iso(now - timing.recent)) return { action: "skip", why: "recent_run" };
  if (timing.open && Number(st.run_open) > 0) return { action: "skip", why: "run_open" };
  if ((Number(st.hour_n) || 0) >= caps.per_hour) return { action: "skip", why: "hour_cap" };
  if ((Number(st.day_n) || 0) >= caps.per_day) return { action: "skip", why: "day_cap" };
  return { action: "fire" };
}

// The cron stage. -> { ran: false } while off (no statement); else { ran, mode, action, why?, n?, outcome?, changed }.
export async function graderFireTick(env, { now = Date.now(), fetchImpl = fetch, timeoutMs, sql } = {}) {
  const mode = fireMode(env);
  if (mode === "off") return { ran: false };
  // ASK_LOCK (off by default): while a session picks a source nothing is started and nothing recorded; the next tick looks again.
  if (await lockedUntil(env, now)) return { ran: true, mode, action: "wait", why: "ask_lock", changed: false };
  const db = env.DB;
  const iso = (ms) => new Date(ms).toISOString();
  const opts = stateOpts(env);
  const st = await db.prepare(sql ?? defaultStateSql(opts)).bind(...stateArgs(now, opts)).first();
  const d = decide(st, now, fireCaps(env), fireTiming(env));
  const out = { ran: true, mode, action: d.action, ...(d.why ? { why: d.why } : {}), changed: false };
  if (d.action === "none" || d.action === "wait") return out;
  const slot = String(st.first_at), n = Number(st.n) || 0;
  out.n = n;
  if (d.action === "skip") {
    if (st.slot_outcome === d.why) return out;
    const r = await db.prepare(SKIP_SQL).bind(slot, iso(now), d.why, n).run();
    out.changed = Number(r?.meta?.changes) === 1;
    return out;
  }
  const lock = await db.prepare(LOCK_SQL).bind(slot, iso(now), n, iso(now - PENDING_MS)).run();
  if (Number(lock?.meta?.changes) !== 1) { out.action = "skip"; out.why = "locked"; return out; }
  out.changed = true;
  const secrets = mode === "dry" ? { outcome: "dry" } : fireSecrets(env);
  const res = secrets.outcome
    ? { outcome: secrets.outcome, http_status: null, session_id: null }
    : await postFire(secrets, FIRE_TEXT, { fetchImpl, ...(timeoutMs ? { timeoutMs } : {}) });
  await db.prepare(DONE_SQL).bind(slot, res.outcome, res.http_status, res.session_id).run();
  out.outcome = res.outcome;
  if (res.http_status != null) out.http_status = res.http_status;
  return out;
}

// GET /v1/ops: null while off (no statement, no key); else the switch, caps, whether the secrets are usable (never
// their values) and the recent rows. Fail-open: { mode, error } when the table cannot be read.
export async function graderFireOps(env, { now = Date.now() } = {}) {
  const mode = fireMode(env);
  if (mode === "off") return null;
  const caps = fireCaps(env);
  const sec = fireSecrets(env);
  const keys = ownerList();
  const base = { mode, ...caps, cadence: fireTiming(env).cadence, secrets: sec.outcome === "no_secret" ? "missing" : sec.outcome === "bad_url" ? "bad_url" : "set",
    owner_list: { sources: keys.sources.length, entities: keys.entities.length } };
  try {
    const iso = (ms) => new Date(ms).toISOString();
    const c = await env.DB.prepare(`SELECT COALESCE(SUM(outcome IN (${list(REQUESTS)}) AND at >= ?1), 0) AS hour_n,
        COALESCE(SUM(outcome IN (${list(REQUESTS)}) AND at >= ?2), 0) AS day_n, COALESCE(SUM(outcome = 'sent' AND at >= ?2), 0) AS sent_24h
      FROM grader_fires WHERE at >= ?2`).bind(iso(now - HOUR), iso(now - 24 * HOUR)).first();
    const recent = (await env.DB.prepare("SELECT slot, at, outcome, n, http_status FROM grader_fires ORDER BY at DESC LIMIT 12").all()).results || [];
    return { ...base, hour_n: Number(c?.hour_n) || 0, day_n: Number(c?.day_n) || 0, sent_24h: Number(c?.sent_24h) || 0,
      recent: recent.map((r) => ({ slot: r.slot, at: r.at, outcome: r.outcome, n: r.n, http_status: r.http_status ?? null })) };
  } catch {
    return { ...base, error: "unavailable" };
  }
}
