// The desk for the transcript site (stockanalysis.com), the main Zenith's side (binding READER_DESK, a private entrypoint of the
// Worker that also reads that site for the private copies). The site sees one visitor, so both readers' requests go through one
// count: earnings-net.js hostFetch asks for a slot before each request, a redirect's too, and says how it ended.
//   slot()            ok | soon (another request is out: again in 2 seconds) | wait (the hour is used) | paused
//   done(status, ms)  how the request ended; "not_sent" gives the slot back
//   here(report)      the last step of a tick: this reader's own pause and the requests the desk missed; it answers its own pause
//   resume()          ends the desk's own pause (POST /v1/admin/earnings host_resume with desk: true)
// The desk may never cost this Zenith a transcript. An error, a strange answer or none in DESK_MS counts as no answer: the desk is
// left alone for the rest of the run, the reader goes on within its own limits, and the time of each request the desk did not
// confirm is kept for the next check-in. A desk that said nothing but wait for ALONE_MS, with no pause in that time, is taken for
// broken: the reader goes on alone, still says how each request ended, and follows the desk again from its next ok. A pause is
// always obeyed: one the last check-in told of also while the desk gives no answer, until its end.
// What is kept: earnings_state "desk" { waiting_since, alone_since, pause_ended_at, own, desk, unconfirmed, waited_at }, written only when
// it changes. waited_at is the last wait of those since waiting_since: a reader that stops asking (its transcript came another way,
// or the one ask was a link of Add news) waits no longer, and the copies' reading must not stand still for it. own (this reader's own pause, as earnings_hosts has it) is kept without the binding too: the alarm reads it.
// Without the binding, and in a private copy, no request is asked for and none is made differently.
import { copyId } from "./copy-guard.js";
import { STATE_GET_SQL, STATE_PUT_SQL } from "./earnings-store.js";
import { SA_HOST } from "./transcript-pages.js";

export const DESK_MS = 300;
export const SOON_MS = 2_000;
export const ALONE_MS = 3_600_000;
export const DESK_KEY = "desk";
const HOUR = 3_600_000;
const ASKS_MS = 900_000;                              // three runs: a reader that waits asks in each
const SLOTS = ["ok", "soon", "wait", "paused"];
const MISSED_MAX = 60;

export const hasDesk = (env) => Boolean(env.READER_DESK) && !copyId(env);
const iso = (ms) => new Date(ms).toISOString();
const clock = (ctx) => Math.max(Number(ctx?.now) || 0, Date.now());
const time = (v) => { const t = Date.parse(typeof v === "string" ? v : ""); return Number.isFinite(t) ? t : null; };
const timeOr = (v) => (time(v) === null ? null : v);
const pauseOf = (p) => (p && typeof p === "object" && time(p.until) !== null
  ? { since: timeOr(p.since) ?? p.until, until: p.until, reason: p.reason == null ? null : String(p.reason).slice(0, 100) } : null);

// The kept row, whatever stands in it.
export function parseDesk(value) {
  let v = null;
  try { v = JSON.parse(value ?? "null"); } catch { v = null; }
  v = v && typeof v === "object" ? v : {};
  return { waiting_since: timeOr(v.waiting_since), alone_since: timeOr(v.alone_since), pause_ended_at: timeOr(v.pause_ended_at),
    own: pauseOf(v.own), desk: pauseOf(v.desk), unconfirmed: Array.isArray(v.unconfirmed) ? v.unconfirmed.filter((t) => time(t) !== null) : [],
    waited_at: timeOr(v.waited_at) };
}
// The pause while it runs, as { until, reason }, else null.
export const inForce = (p, now) => (p && time(p.until) > now ? { until: p.until, reason: p.reason } : null);

// This run's view: rec (the kept row), asked (rec's waiting fields are this run's own), dead (no answer: not asked again), missed.
function viewOf(ctx) {
  ctx.desk ||= { rec: parseDesk(ctx.state?.[DESK_KEY]), asked: false, dead: false, missed: [] };
  return ctx.desk;
}
async function call(view, fn) {
  if (view.dead) return undefined;
  let timer;
  const none = new Promise((resolve) => { timer = setTimeout(resolve, DESK_MS); });
  try { return await Promise.race([(async () => fn())().catch(() => undefined), none]); } finally { clearTimeout(timer); }
}

// Only wait for ALONE_MS, and by the last check-in no pause of the desk now or since then?
function saysOnlyWait(rec, now) {
  if (inForce(rec.desk, now)) return false;
  return now - Math.max(time(rec.waiting_since) ?? now, time(rec.pause_ended_at) ?? 0, time(rec.desk?.until) ?? 0) >= ALONE_MS;
}

// Before one request. need: the milliseconds that request may take. -> { busy: true }: no request to the site in this run; else a
// pass for deskDone: { counted } | { alone: time } | { missed: time }.
export async function deskSlot(env, ctx, { need, sleep }) {
  const view = viewOf(ctx), rec = view.rec;
  for (;;) {
    const now = clock(ctx);
    const said = await call(view, () => env.READER_DESK.slot());
    if (!SLOTS.includes(said)) { view.dead = true; return inForce(rec.desk, now) ? { busy: true } : { missed: iso(now) }; }
    view.asked = true;
    if (said === "ok" || said === "paused") {
      rec.waiting_since = rec.alone_since = rec.waited_at = null;
      return said === "ok" ? { counted: true } : { busy: true };
    }
    if (said === "soon" && ctx.left() > SOON_MS + need) { await sleep(SOON_MS); continue; }
    rec.waiting_since ||= iso(now);
    rec.waited_at = iso(now);
    if (!saysOnlyWait(rec, now)) return { busy: true };
    rec.alone_since ||= iso(now);
    return { alone: iso(now) };
  }
}

// After it. status: a fetchCapped status, or "not_sent".
export async function deskDone(env, ctx, pass, status, retryAfterMs = null) {
  const view = viewOf(ctx), sent = status !== "not_sent";
  if (pass.missed) { if (sent) view.missed.push(pass.missed); return; }
  if (pass.alone && !sent) return;                    // no slot to give back
  if (await call(view, () => env.READER_DESK.done(status, retryAfterMs)) === true) return;
  view.dead = true;
  if (pass.alone) view.missed.push(pass.alone);       // no slot was counted for it either
}

const OWN_SQL = "SELECT paused_until, pause_reason FROM earnings_hosts WHERE host = ?1";
// A pause as it is kept: since is the first check-in that saw it, and stays while the pause runs on.
const seen = (old, now, at) => (now ? { since: old && time(old.until) > at ? old.since : iso(at), until: now.until, reason: now.reason } : null);

// The write of a row that changed, else null.
function change(env, raw, rec) {
  const value = JSON.stringify(rec);
  return value === (raw ?? JSON.stringify(parseDesk(null))) ? null : env.DB.prepare(STATE_PUT_SQL).bind(DESK_KEY, value);
}
const keep = (env, raw, rec) => change(env, raw, rec)?.run();
// Without the desk: the statement that keeps this reader's own pause, for the tick's last batch, or null when nothing changed.
export function deskOwn(env, ctx) {
  if (copyId(env) || hasDesk(env) || !ctx.state) return null;
  const now = clock(ctx), raw = ctx.state[DESK_KEY], row = ctx.hosts?.get(SA_HOST), rec = parseDesk(raw);
  const [until, ...reason] = String(ctx.state.sa_pause ?? "").split(" ");
  rec.own = seen(rec.own, inForce(row ? { until: row.paused_until, reason: row.pause_reason ?? null } : { until, reason: reason.join(" ") || null }, now), now);
  return change(env, raw, rec);
}
// What this run learned, on top of the row as it stands now: Add news may have written it in between.
function merged(raw, view, now) {
  const rec = parseDesk(raw);
  if (view.asked) Object.assign(rec, { waiting_since: view.rec.waiting_since, alone_since: view.rec.alone_since, waited_at: view.rec.waited_at });
  if (rec.waiting_since && !rec.alone_since && now - (time(rec.waited_at) ?? 0) > ASKS_MS) rec.waiting_since = rec.waited_at = null;
  rec.unconfirmed = [...new Set([...rec.unconfirmed, ...view.missed])].filter((t) => time(t) > now - HOUR).sort().slice(-MISSED_MAX);
  return rec;
}

// The last step of a tick, after the host's lease went back, so a silent desk takes no time from anything else.
export async function deskCheckIn(env, ctx) {
  if (!hasDesk(env)) return;
  const view = viewOf(ctx), now = clock(ctx);
  const [host, state] = await env.DB.batch([env.DB.prepare(OWN_SQL).bind(SA_HOST), env.DB.prepare(STATE_GET_SQL).bind(DESK_KEY)]);
  const row = host?.results?.[0], raw = state?.results?.[0]?.value, rec = merged(raw, view, now);
  rec.own = seen(rec.own, inForce(row ? { until: row.paused_until, reason: row.pause_reason ?? null } : null, now), now);
  const told = await call(view, () => env.READER_DESK.here({ paused_until: rec.own?.until ?? null, reason: rec.own?.reason ?? null,
    unconfirmed: rec.unconfirmed, waiting_since: rec.waiting_since }));
  const heard = Boolean(told) && typeof told === "object" && "paused_until" in told;
  if (heard) rec.unconfirmed = [];
  const over = rec.desk && !(heard && inForce({ until: told.paused_until }, now)) && (heard || time(rec.desk.until) <= now);
  if (over) rec.pause_ended_at = time(rec.desk.until) <= now ? rec.desk.until : iso(now);
  if (heard) {
    rec.desk = seen(rec.desk, inForce(pauseOf({ until: told.paused_until, reason: told.reason }), now), now);
    if (timeOr(told.pause_ended_at)) rec.pause_ended_at = told.pause_ended_at;
  } else if (over) rec.desk = null;
  await keep(env, raw, rec);
}

// The same for a request outside a tick (Add news): only what the next tick has to pass on.
export async function deskKeep(env, ctx) {
  if (!hasDesk(env) || !ctx.desk) return;
  const raw = (await env.DB.prepare(STATE_GET_SQL).bind(DESK_KEY).first())?.value;
  await keep(env, raw, merged(raw, ctx.desk, clock(ctx)));
}

// Ends the desk's own pause. -> true, or false when the desk did not answer.
export async function deskResume(env, now = Date.now()) {
  if (!hasDesk(env) || await call({ dead: false }, () => env.READER_DESK.resume()) !== true) return false;
  const raw = (await env.DB.prepare(STATE_GET_SQL).bind(DESK_KEY).first())?.value, rec = parseDesk(raw);
  if (rec.desk) Object.assign(rec, { desk: null, pause_ended_at: iso(now) });
  await keep(env, raw, rec);
  return true;
}
// Both pauses of the site as they stand: { own, desk }, each { until, reason } or null.
export async function sitePauses(env, now = Date.now()) {
  const [host, state] = await env.DB.batch([env.DB.prepare(OWN_SQL).bind(SA_HOST), env.DB.prepare(STATE_GET_SQL).bind(DESK_KEY)]);
  const row = host?.results?.[0];
  return { own: inForce(row ? { until: row.paused_until, reason: row.pause_reason ?? null } : null, now), desk: inForce(parseDesk(state?.results?.[0]?.value).desk, now) };
}
