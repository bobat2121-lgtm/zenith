// Grader fast lane (switch GRADER_FIRE off | dry | on; off when unset or unknown). When PRIORITY rows become
// claimable, the grader routine is started through its API trigger (POST GRADER_FIRE_URL with GRADER_FIRE_TOKEN,
// the request format of earnings-fire.js) instead of waiting for its hourly schedule. The routine's normal
// procedure (grader/GRADER.md) claims what is waiting; the text sent is a fixed line that asks for nothing else.
//   Priority: a pending, claimable coverage row of a covered name's own channel (covered.json sources), an SEC
//     filing (edgar_* or an sec.gov page) or an official record (records.js; wide-net keys never), and a pending
//     auxiliary row of a record or SEC source, plus any source key or auxiliary entity on the owner's list
//     (grader-priority.json, empty by default). Held rows (lib.js HELD_SQL) and bill rows inside their
//     autonomy-lines hold are not claimable and do not count.
//   Trigger (slot): the first priority arrival (COALESCE(released_at, ingested_at)) after the newest attempt and
//     within ARRIVAL_WINDOW_MS. Rows that arrived before an attempt are that attempt's; if its run left them, the
//     hourly schedule takes them.
//   Debounce: a slot fires on the first tick at least DEBOUNCE_MS after its first arrival (the next 5-minute
//     tick), so arrivals close together share one run.
//   Skips (recorded once per slot and reason; a later tick may still fire the slot): in_flight (a lock taken in
//     the last PENDING_MS, or a fire sent in the last IN_FLIGHT_MS with no grader activity since), recent_run
//     (a grader run claimed or submitted in the last RECENT_RUN_MS: runs.last_seen_at), hour_cap / day_cap
//     (requests in the trailing hour / 24 hours at the cap: PER_HOUR 3 and PER_DAY 30, or the secrets
//     GRADER_FIRE_PER_HOUR / GRADER_FIRE_PER_DAY, whole numbers up to PER_HOUR_MAX / PER_DAY_MAX).
//   Lock: grader_fires.slot (migration 0050); INSERT ... ON CONFLICT turns only a skipped slot into the attempt,
//     so two isolates never fire twice for one slot.
//   Outcomes: sent | auth | rate_limited | error, dry (GRADER_FIRE=dry: recorded and counted, nothing sent),
//     no_secret | bad_url (no request). The token goes in the Authorization header only: never logged, never stored.
//   Off: no statement, no request and no log line on any cron stage, and GET /v1/ops gains no key.
import COVERED from "./covered.json";
import AUX from "./aux-sources.json";
import OWNER from "./grader-priority.json";
import { HELD_SQL } from "./lib.js";
import { BILL_HOLD_SQL, HOLD_MINUTES } from "./bill-lines.js";
import { isWideNetSource, recordCounterpartyKeys } from "./records.js";
import { postFire, FIRE_URL_RE } from "./earnings-fire.js";

const MIN = 60_000, HOUR = 60 * MIN;
export const DEBOUNCE_MS = 4 * MIN;
export const RECENT_RUN_MS = 10 * MIN;
export const IN_FLIGHT_MS = 15 * MIN;
export const PENDING_MS = 2 * MIN;
export const ARRIVAL_WINDOW_MS = 2 * HOUR;
export const PER_HOUR = 3;
export const PER_DAY = 30;
export const PER_HOUR_MAX = 12;
export const PER_DAY_MAX = 100;
// The text the routine receives: fixed, no item data, nothing the grader has to act on.
export const FIRE_TEXT = "Early run: priority items are waiting in zenith-core. Follow grader/GRADER.md as usual.";

export const SKIPS = ["in_flight", "recent_run", "hour_cap", "day_cap"];
// Outcomes that used a request slot (the caps count them).
export const REQUESTS = ["pending", "sent", "auth", "rate_limited", "error", "dry"];
// Outcomes of an attempt (the newest one is the trigger's base).
export const ATTEMPTS = [...REQUESTS, "no_secret", "bad_url"];
const list = (xs) => xs.map((x) => `'${String(x).replaceAll("'", "''")}'`).join(", ");

const norm = (v) => String(v ?? "").trim().toLowerCase();
export function fireMode(env) {
  const v = norm(env?.GRADER_FIRE);
  return v === "on" || v === "dry" ? v : "off";
}

function capOf(raw, dflt, max) {
  const s = String(raw ?? "").trim();
  if (!/^\d{1,4}$/.test(s)) return dflt;
  return Math.min(max, Number(s));
}
export function fireCaps(env) {
  return { per_hour: capOf(env?.GRADER_FIRE_PER_HOUR, PER_HOUR, PER_HOUR_MAX), per_day: capOf(env?.GRADER_FIRE_PER_DAY, PER_DAY, PER_DAY_MAX) };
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
export function priorityKeys({ covered = COVERED, aux = AUX, owner = ownerList() } = {}) {
  const notWide = (k) => !isWideNetSource(k, covered, aux);
  const coverage = new Set([...Object.keys(covered?.sources || {}).filter(notWide), ...recordCounterpartyKeys(covered), ...owner.sources]);
  const auxKeys = new Set([...Object.keys(aux?.sources || {}).filter((k) => aux.sources[k]?.record === true || aux.sources[k]?.sec === true).filter(notWide),
    ...owner.sources]);
  return { coverage: [...coverage].sort(), aux: [...auxKeys].sort(), entities: [...owner.entities].sort() };
}

const ARRIVAL = "COALESCE(released_at, ingested_at)";
const SEC_SQL = "(substr(source_key, 1, 6) = 'edgar_' OR url LIKE 'https://www.sec.gov/%' OR url LIKE 'https://sec.gov/%')";
// The state read, one statement. ?1 window start ?2 bill-hold cutoff ?3 an hour ago ?4 a day ago
export function stateSql(keys = priorityKeys()) {
  const cov = [keys.coverage.length ? `source_key IN (${list(keys.coverage)})` : null, SEC_SQL].filter(Boolean).join(" OR ");
  const aux = [keys.aux.length ? `source_key IN (${list(keys.aux)})` : null, keys.entities.length ? `entity_key IN (${list(keys.entities)})` : null, SEC_SQL]
    .filter(Boolean).join(" OR ");
  return `WITH b AS (SELECT MAX(?1, COALESCE(MAX(at), '')) AS since FROM grader_fires WHERE outcome IN (${list(ATTEMPTS)})),
  arr AS (SELECT MIN(t) AS first_at, COUNT(*) AS n FROM (
    SELECT ${ARRIVAL} AS t FROM items WHERE state = 'pending' AND NOT ${HELD_SQL()} AND ${BILL_HOLD_SQL("?2")}
      AND (${cov}) AND ${ARRIVAL} > (SELECT since FROM b)
    UNION ALL
    SELECT ${ARRIVAL} AS t FROM aux_items WHERE state = 'pending' AND NOT ${HELD_SQL()}
      AND (${aux}) AND ${ARRIVAL} > (SELECT since FROM b)))
SELECT arr.first_at, arr.n,
  (SELECT MAX(last_seen_at) FROM runs) AS run_at,
  (SELECT at FROM grader_fires WHERE outcome IN (${list(ATTEMPTS)}) ORDER BY at DESC LIMIT 1) AS last_at,
  (SELECT outcome FROM grader_fires WHERE outcome IN (${list(ATTEMPTS)}) ORDER BY at DESC LIMIT 1) AS last_outcome,
  (SELECT COUNT(*) FROM grader_fires WHERE outcome IN (${list(REQUESTS)}) AND at >= ?3) AS hour_n,
  (SELECT COUNT(*) FROM grader_fires WHERE outcome IN (${list(REQUESTS)}) AND at >= ?4) AS day_n,
  (SELECT outcome FROM grader_fires WHERE slot = arr.first_at) AS slot_outcome
FROM arr`;
}
let STATE_SQL = null;
const defaultStateSql = () => (STATE_SQL ??= stateSql());

// ?1 slot ?2 at ?3 n
export const LOCK_SQL = `INSERT INTO grader_fires (slot, at, outcome, n) VALUES (?1, ?2, 'pending', ?3)
  ON CONFLICT (slot) DO UPDATE SET at = excluded.at, outcome = 'pending', n = excluded.n, http_status = NULL, session_id = NULL
  WHERE grader_fires.outcome IN (${list(SKIPS)})`;
// ?1 slot ?2 at ?3 outcome ?4 n
export const SKIP_SQL = `INSERT INTO grader_fires (slot, at, outcome, n) VALUES (?1, ?2, ?3, ?4)
  ON CONFLICT (slot) DO UPDATE SET at = excluded.at, outcome = excluded.outcome, n = excluded.n
  WHERE grader_fires.outcome IN (${list(SKIPS)})`;
// ?1 slot ?2 outcome ?3 http_status ?4 session_id
export const DONE_SQL = "UPDATE grader_fires SET outcome = ?2, http_status = ?3, session_id = ?4 WHERE slot = ?1 AND outcome = 'pending'";

// What a tick does with the state row (pure): { action: "none" | "wait" | "skip" | "fire", why? }.
export function decide(st, now, caps = { per_hour: PER_HOUR, per_day: PER_DAY }) {
  if (!st?.first_at || !(Number(st.n) > 0)) return { action: "none" };
  const iso = (ms) => new Date(ms).toISOString();
  if (String(st.first_at) > iso(now - DEBOUNCE_MS)) return { action: "wait", why: "debounce" };
  const last = st.last_at == null ? null : String(st.last_at);
  const run = st.run_at == null ? null : String(st.run_at);
  if (last && st.last_outcome === "pending" && last > iso(now - PENDING_MS)) return { action: "skip", why: "in_flight" };
  if (last && (st.last_outcome === "sent" || st.last_outcome === "dry") && last > iso(now - IN_FLIGHT_MS) && (run == null || run < last)) {
    return { action: "skip", why: "in_flight" };
  }
  if (run && run >= iso(now - RECENT_RUN_MS)) return { action: "skip", why: "recent_run" };
  if ((Number(st.hour_n) || 0) >= caps.per_hour) return { action: "skip", why: "hour_cap" };
  if ((Number(st.day_n) || 0) >= caps.per_day) return { action: "skip", why: "day_cap" };
  return { action: "fire" };
}

// The cron stage. -> { ran: false } while off (no statement); else { ran, mode, action, why?, n?, outcome?, changed }.
export async function graderFireTick(env, { now = Date.now(), fetchImpl = fetch, timeoutMs, sql } = {}) {
  const mode = fireMode(env);
  if (mode === "off") return { ran: false };
  const db = env.DB;
  const iso = (ms) => new Date(ms).toISOString();
  const st = await db.prepare(sql ?? defaultStateSql())
    .bind(iso(now - ARRIVAL_WINDOW_MS), iso(now - HOLD_MINUTES * MIN), iso(now - HOUR), iso(now - 24 * HOUR)).first();
  const d = decide(st, now, fireCaps(env));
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
  const lock = await db.prepare(LOCK_SQL).bind(slot, iso(now), n).run();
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
  const base = { mode, ...caps, secrets: sec.outcome === "no_secret" ? "missing" : sec.outcome === "bad_url" ? "bad_url" : "set",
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
