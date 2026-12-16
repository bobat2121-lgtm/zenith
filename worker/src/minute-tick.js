// Minute pickup (switch MINUTE_TICK off | lite | on; off when unset or unknown). The cron runs every minute
// ("* * * * *"); a run on a UTC minute that is a multiple of 5 is the FULL tick (every stage, exactly as the old
// "*/5 * * * *" tick: same stages, order, windows and per-tick budgets), any other minute is a MINUTE tick:
//   off : nothing (no statement, no request, no log line), so the extra minutes cost nothing and change nothing.
//   lite: coverage ingest, aux ingest and the grader fire check. A coverage row that arrives without feed text
//         fires only once read (the next full tick's enrich) or READ_WAIT_MS old (grader-fire.js), so about 4-5
//         minutes; rows with feed text fire about a minute after they arrive.
//   on  : lite plus the fresh read (excerpt.js enrichFresh), after both ingests: the page or filing of each row
//         this minute tick just stored, at most FRESH_PER_TICK + FRESH_SEC_PER_TICK, so the fast grader never
//         claims it without its text and fires about a minute after the arrival. The setting that meets the target.
// Any other non-report cron string (the old "*/5 * * * *") is always a full tick.
// Leases (meta keys LEASE_KEYS, ISO end times like the SEC lease): while MINUTE_TICK is on or lite, every ingest
// (minute tick, full tick, POST /v1/admin/ingest and /v1/admin/aux-ingest) runs under its pipeline's lease, so two
// ingests never scan one cursor at once (the cursor could move back and park or swap statements run twice). A held
// lease skips that ingest ({ skipped: "lease" }); a lease is renewed every LEASE_RENEW_MS while its run lasts and
// lapses LEASE_MS after its holder stopped renewing (an evicted isolate). Off: no lease statement anywhere.
// Hooks (arrivals, graded): wake-up calls only. They get the tick's start time and the pipeline's result (counts,
// no row ids), and may be missed (an evicted isolate, a skipped lease, an admin ingest, a held row released later),
// so a hook must keep its own durable cursor per pipeline and its own unique sent record, and send each alert once
// whichever tick calls it. arrivals: after each ingest (minute and full ticks) and the held-row release (full
// ticks), before the fresh read, so arrival alerts never wait on page reads. graded: last on every minute and full
// tick, and after each accepted grade submit (POST /v1/grades, /v1/aux/grades, in waitUntil), the moment an item
// can qualify for For You. A hook never throws into the tick. Null hooks: no statement and no log line.
// Multi-analyst: each tenant Worker has its own switch, leases and hooks; nothing here reads the coverage list.
import { nowIso } from "./lib.js";

export const MINUTE_CRON = "* * * * *";
export const LEASE_MS = 3 * 60_000;
export const LEASE_RENEW_MS = 60_000;
export const LEASE_KEYS = { coverage: "tick_lease:ingest", aux: "tick_lease:aux" };
const norm = (v) => String(v ?? "").trim().toLowerCase();
const normCron = (c) => String(c || "").trim().toLowerCase().replace(/\s+/g, " ");

export function minuteMode(env) {
  const v = norm(env?.MINUTE_TICK);
  return v === "on" || v === "lite" ? v : "off";
}

// TICK_OFFSET_MIN: which minute of each five runs the full tick, 0 (unset, or any other value) to 4. Private copies of
// Zenith use 1 to 4, so their full ticks fall on other minutes than the main one's. Every timed stage tests a
// five-minute window, so each window still holds exactly one full tick.
export function tickOffset(env) {
  const v = String(env?.TICK_OFFSET_MIN ?? "").trim();
  return /^[0-4]$/.test(v) ? Number(v) : 0;
}

// "full" | "minute" for a non-report cron event (the caller handles report crons first).
export function tickKind({ cron, scheduledTime } = {}, env = null) {
  if (normCron(cron) !== MINUTE_CRON) return "full";
  const t = Number(scheduledTime);
  if (!Number.isFinite(t)) return "minute"; // cannot tell: the light path, never the full work every minute
  return Math.floor(t / 60_000) % 5 === tickOffset(env) ? "full" : "minute";
}

// ?1 key ?2 until ?3 now: taken only when free or lapsed.
export const LEASE_TAKE_SQL = "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value <= ?3";
// ?1 key ?2 the holder's until ?3 the new until: only the holder's own lease.
export const LEASE_RENEW_SQL = "UPDATE meta SET value = ?3 WHERE key = ?1 AND value = ?2";
// ?1 key ?2 the holder's until: never a lease another run took after this one lapsed.
export const LEASE_RELEASE_SQL = "DELETE FROM meta WHERE key = ?1 AND value = ?2";

// The lease's end time (its value) when taken, else null.
export async function takeLease(db, key, now = Date.now()) {
  const until = nowIso(now + LEASE_MS);
  const r = await db.prepare(LEASE_TAKE_SQL).bind(key, until, nowIso(now)).run();
  return Number(r?.meta?.changes) === 1 ? until : null;
}

// Runs fn under the lease: { skipped: "lease" } without calling fn when another run holds it. The lease is renewed
// every renewMs while fn runs and given back after it (a failed renewal or release only warns).
export async function underLease(db, key, fn, { now = Date.now(), renewMs = LEASE_RENEW_MS } = {}) {
  let until = await takeLease(db, key, now);
  if (!until) return { skipped: "lease" };
  let renewing = null;
  const timer = setInterval(() => {
    if (renewing) return;
    const next = nowIso(Date.now() + LEASE_MS);
    renewing = db.prepare(LEASE_RENEW_SQL).bind(key, until, next).run()
      .then((r) => { if (Number(r?.meta?.changes) === 1) until = next; })
      .catch((e) => console.warn("lease renew failed", e?.name || "Error"))
      .finally(() => { renewing = null; });
  }, renewMs);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    if (renewing) await renewing;
    try { await db.prepare(LEASE_RELEASE_SQL).bind(key, until).run(); } catch (e) { console.warn("lease release failed", e?.name || "Error"); }
  }
}

// GET /v1/ops minute_tick, independent of GRADER_FIRE: the switch, the two ingest leases (end time while a run
// holds one, else null) and each pipeline's last ingest time (any minute once minute ticks run), one primary-key
// read of meta. Off: null (no statement, and /v1/ops gains no key, as with every other switch). Fail-open.
export const OPS_META_KEYS = ["last_ingest_at", "aux_last_ingest_at"];
export async function minuteTickOps(env) {
  const mode = minuteMode(env);
  if (mode === "off") return null;
  try {
    const keys = [LEASE_KEYS.coverage, LEASE_KEYS.aux, ...OPS_META_KEYS];
    const rows = (await env.DB.prepare("SELECT key, value FROM meta WHERE key IN (?1, ?2, ?3, ?4)").bind(...keys).all()).results || [];
    const of = (k) => rows.find((r) => r.key === k)?.value ?? null;
    return { mode, leases: { coverage: of(LEASE_KEYS.coverage), aux: of(LEASE_KEYS.aux) },
      last_ingest_at: { coverage: of("last_ingest_at"), aux: of("aux_last_ingest_at") } };
  } catch {
    return { mode, error: "unavailable" };
  }
}

// A hook call that never throws into the tick; a null hook does nothing.
export async function callHook(hook, env, payload) {
  if (typeof hook !== "function") return;
  try { await hook(env, payload); } catch (e) { console.warn("tick hook failed", e?.name || "Error"); }
}

const counts = (r) => (r == null ? null : r.skipped ? { skipped: r.skipped }
  : { scanned: Number(r.scanned) || 0, inserted: Number(r.inserted) || 0 });

// The minute tick. deps (injected by index.js): { ingest, ingestAux, enrichFresh, graderFireTick, arrivals?, graded? }.
// -> { ran: false } while off (no statement); else { ran: true, mode, ingest, aux, read?, fire? }. Each stage has its
// own try/catch, so one failure never stops the next. One "minute" log line (counts only) when something happened.
export async function minuteTick(env, { tickStart = Date.now(), deps } = {}) {
  const mode = minuteMode(env);
  if (mode === "off") return { ran: false };
  const db = env.DB;
  let cov = null, aux = null, read = null, fire = null;
  try { cov = await underLease(db, LEASE_KEYS.coverage, () => deps.ingest(env)); }
  catch (e) { console.error("minute ingest failed", e?.stack || e); }
  await callHook(deps.arrivals, env, { pipeline: "coverage", result: cov, now: tickStart });
  try { aux = await underLease(db, LEASE_KEYS.aux, () => deps.ingestAux(env)); }
  catch (e) { console.error("minute aux ingest failed", e?.stack || e); }
  await callHook(deps.arrivals, env, { pipeline: "aux", result: aux, now: tickStart });
  if (mode === "on" && Number(cov?.inserted) > 0) {
    try { read = await deps.enrichFresh(env, { since: nowIso(tickStart) }); }
    catch (e) { console.error("minute fresh read failed", e?.stack || e); }
  }
  try { fire = await deps.graderFireTick(env); }
  catch (e) { console.error("minute grader fire failed", e?.stack || e); }
  await callHook(deps.graded, env, { now: tickStart });
  const out = { ran: true, mode, ingest: counts(cov), aux: counts(aux), ...(read ? { read } : {}), ...(fire?.ran && fire.changed ? { fire } : {}) };
  const busy = Number(cov?.inserted) > 0 || Number(aux?.inserted) > 0 || Number(read?.tried) > 0 || (fire?.ran && fire.changed)
    || cov?.skipped || aux?.skipped;
  if (busy) console.log("minute", JSON.stringify(out));
  return out;
}
