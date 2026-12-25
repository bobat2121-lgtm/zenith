// Earnings summaries: the routine fire (switch EARNINGS=summarize; earnings-tick.js sub-stage "fire").
// When an event has its release text (stage first_take) or a full-source text (stage full, fullSourceText in
// earnings-store.js), the summary routine is started through its API trigger with only the event id and the
// stage: POST EARNINGS_FIRE_URL with EARNINGS_FIRE_TOKEN. The routine claims the event's texts itself.
//   Dedupe: earnings_fires rows group by (event, stage, gen); the INSERT ... ON CONFLICT DO NOTHING lock lets
//   one isolate only send attempt 1. A re-fire (attempt 2, reason refire) goes once, 10 minutes after
//   attempt 1 when no claim came for that stage and the stage is still due; never a third automatic fire
//   (the routine's hourly schedule claims anything left).
//   Resends (EARNINGS_RETRY_MIN, a private copy's setting; unset: none, and no statement of theirs runs): a copy's routine
//   has two backup runs a day, not one an hour, so a stage whose starts were refused, or whose run died after its claim,
//   would wait up to 16 hours. While such a stage has no card, no live lease and a backstop try left (earnings-api.js
//   BACKSTOP_TRIES in 24 hours), its attempt 2 is sent again in the same row, EARNINGS_RETRY_MIN after its last start; the
//   longest unsent stage first, one a tick and 3 in the trailing hour for the whole Zenith whatever they were answered,
//   so ten copies' resends cannot crowd out the account's first starts.
//   Caps: 4 fires a tick, 25 in the trailing hour (under the routine's 30 an hour); over a cap nothing is
//   written and the fire waits for a later tick.
//   Two passes a tick (earnings-tick.js): "fire" before any Stock Analysis request sends attempt 1 of every due
//   stage; a re-fire waits for "fire_late" after those requests, so a transcript found in between takes its place
//   (the stage it would re-fire is then no longer due). "fire_late" runs only when the tick owes a fire (owesFire:
//   a deferred re-fire, or a transcript the poll stored); until it runs, a further Stock Analysis request goes only
//   with time left for it (ctx.reserveMs).
//   Missing secrets (no_secret) or a URL of the wrong shape (bad_url): recorded once per event, stage and gen,
//   no request. The token is sent in the Authorization header only: never logged, never stored.
//   gen (computed on read) = 1 + the event's owner regenerate actions + its accepted pastes (paste_result
//   'stored'): every owner action opens a new generation, so its fire is never taken for an earlier one.
//   An owner regenerate newer than the event's newest summary makes the stage the claim route would give due
//   again (earnings-api.js dueStage, the same rule): full with full-source text, else first_take with a release
//   text. Reason of attempt 1: the newest owner action after the newest summary (owner_regenerate, or owner_url
//   for an accepted paste on the full stage), else release (first_take) / transcript (full).
// Events: released in the last 14 days (the window the routine's own backstop claims), of an enabled watch.
import { FULL_SOURCE_SQL } from "./earnings-store.js";
import { BACKSTOP_TRIES, BACKSTOP_TRIES_MS, CLAIM_TEXTS_MAX, SERVED_SQL, spentSql } from "./earnings-api.js";
import { earningsRetryMin } from "./earnings-settings.js";

export const FIRE_BETA = "experimental-cc-routine-2026-04-01";
export const FIRE_API_VERSION = "2023-06-01";
export const FIRE_URL_RE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]{8,64}\/fire$/;
export const FIRE_TIMEOUT_MS = 8000;
export const FIRES_PER_TICK = 4;
export const FIRES_PER_HOUR = 25;
export const REFIRE_AFTER_MS = 10 * 60_000;
export const FIRE_WINDOW_MS = 14 * 86_400_000;
export const SESSION_ID_MAX = 80;
export const RESENDS_PER_HOUR = 3;
// An attempt 1 that never reached the routine for want of a usable secret is not re-fired.
const NO_REFIRE = ["no_secret", "bad_url"];
const NO_REFIRE_SQL = NO_REFIRE.map((o) => `'${o}'`).join(",");

// The events with a stage due (attempt 1) or a re-fire due (attempt 2), full before first_take, oldest
// release first; hour_fires = fires sent or pending in the trailing hour.
// ?1 released since (now - 14 days) ?2 an hour ago ?3 re-fire cutoff (now - 10 min)
const fireCols = (stage, p) => `
    (SELECT f.at FROM earnings_fires f WHERE f.event_id = y.event_id AND f.stage = '${stage}' AND f.gen = y.gen AND f.attempt = 1) AS ${p}1_at,
    (SELECT f.outcome FROM earnings_fires f WHERE f.event_id = y.event_id AND f.stage = '${stage}' AND f.gen = y.gen AND f.attempt = 1) AS ${p}1_outcome,
    EXISTS (SELECT 1 FROM earnings_fires f WHERE f.event_id = y.event_id AND f.stage = '${stage}' AND f.gen = y.gen AND f.attempt = 2) AS ${p}2,
    (SELECT MAX(c.at) FROM earnings_claims c WHERE c.event_id = y.event_id AND c.stage = '${stage}') AS ${p}_claim_at`;
const refireDue = (p) => `(z.${p}1_at IS NULL OR (z.${p}2 = 0 AND z.${p}1_at <= ?3 AND z.${p}1_outcome NOT IN (${NO_REFIRE_SQL})
      AND (z.${p}_claim_at IS NULL OR z.${p}_claim_at < z.${p}1_at)))`;
// regen_due: an owner regenerate newer than the newest summary (the claim route's REGEN rule).
const EVENTS_SQL = (since, more = "") => `
  SELECT y.*,
    EXISTS (SELECT 1 FROM earnings_summaries s, json_each(s.text_ids_json) j WHERE s.event_id = y.event_id AND s.stage = 'full'
      AND j.value = y.full_text_id) AS full_covered${more}
  FROM (
    SELECT x.*, 1 + x.regen_n + x.paste_n AS gen, (x.last_summary_at IS NOT NULL) AS has_summary,
      (x.regen_at IS NOT NULL AND (x.last_summary_at IS NULL OR x.regen_at > x.last_summary_at)) AS regen_due
    FROM (
      SELECT e.id AS event_id, e.release_at,
        EXISTS (SELECT 1 FROM earnings_texts r WHERE r.event_id = e.id AND r.kind = 'release') AS has_release,
        (SELECT MAX(t.id) FROM earnings_texts t WHERE t.event_id = e.id AND ${FULL_SOURCE_SQL}) AS full_text_id,
        (SELECT MAX(s.submitted_at) FROM earnings_summaries s WHERE s.event_id = e.id) AS last_summary_at,
        (SELECT COUNT(*) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'regenerate') AS regen_n,
        (SELECT MAX(a.at) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'regenerate') AS regen_at,
        (SELECT COUNT(*) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'paste_result' AND a.value = 'stored') AS paste_n,
        (SELECT MAX(a.at) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'paste_result' AND a.value = 'stored') AS paste_at
      FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id
      WHERE e.release_at IS NOT NULL AND e.release_at >= ${since} AND w.enabled = 1
    ) x
  ) y
`;
export const DUE_FIRES_SQL = `SELECT z.*, (SELECT COUNT(*) FROM earnings_fires WHERE at >= ?2 AND outcome IN ('sent','pending')) AS hour_fires FROM (${
  EVENTS_SQL("?1", `,${fireCols("first_take", "ft")},${fireCols("full", "fu")}`)}) z
WHERE (z.full_text_id IS NOT NULL AND (z.full_covered = 0 OR z.regen_due = 1) AND ${refireDue("fu")})
   OR (z.full_text_id IS NULL AND z.has_release = 1 AND (z.has_summary = 0 OR z.regen_due = 1) AND ${refireDue("ft")})
ORDER BY (z.full_text_id IS NULL), z.release_at, z.event_id LIMIT 20`;

// ?1 event ?2 stage ?3 gen ?4 attempt ?5 reason ?6 at
export const FIRE_LOCK_SQL = `INSERT INTO earnings_fires (event_id, stage, gen, attempt, reason, at, outcome) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending')
  ON CONFLICT (event_id, stage, gen, attempt) DO NOTHING`;
// ?1 event ?2 stage ?3 gen ?4 attempt ?5 outcome ?6 http_status ?7 session_id
export const FIRE_DONE_SQL = `UPDATE earnings_fires SET outcome = ?5, http_status = ?6, session_id = ?7
  WHERE event_id = ?1 AND stage = ?2 AND gen = ?3 AND attempt = ?4 AND outcome = 'pending'`;

// A resent attempt 2 carries its stage's own reason where a first re-fire says 'refire': that is how the resends of the
// hour are counted.
const RESENT_SQL = "attempt = 2 AND reason <> 'refire'";
// The one stage to send again, or no row: the stage each event is due (as DUE_FIRES_SQL), started before in this gen.
// Attempt 1 alone counts only when a run claimed the stage after it; with no claim the re-fire above comes first.
// ?1 now ?2 released since (now - 14 days) ?3 the start of the tries window ?4 last start at or before (now - EARNINGS_RETRY_MIN)
// ?5 an hour ago
export const RESEND_DUE_SQL = `SELECT x.event_id, x.stage, x.gen, x.last_at,
  (SELECT COUNT(*) FROM earnings_fires WHERE at >= ?5 AND outcome IN ('sent','pending')) AS hour_fires FROM (
  SELECT y.*, (SELECT MAX(f.at) FROM earnings_fires f WHERE f.event_id = y.event_id AND f.stage = y.stage AND f.gen = y.gen) AS last_at,
    EXISTS (SELECT 1 FROM earnings_fires f WHERE f.event_id = y.event_id AND f.stage = y.stage AND f.gen = y.gen AND f.attempt = 2) AS has_2,
    EXISTS (SELECT 1 FROM earnings_fires f JOIN earnings_claims c ON c.event_id = f.event_id AND c.stage = f.stage AND c.at >= f.at
      WHERE f.event_id = y.event_id AND f.stage = y.stage AND f.gen = y.gen AND f.attempt = 1 AND f.outcome NOT IN (${NO_REFIRE_SQL})) AS claimed_1,
    EXISTS (SELECT 1 FROM earnings_claims c WHERE c.event_id = y.event_id AND c.stage = y.stage AND c.lease_until > ?1
      AND NOT EXISTS (SELECT 1 FROM earnings_summaries s WHERE s.claim_id = c.claim_id)) AS leased,
    CASE y.stage WHEN 'full' THEN ${spentSql("full")} ELSE ${spentSql("first_take")} END AS spent
  FROM (
    SELECT z.event_id AS id, z.*, CASE WHEN z.full_text_id IS NOT NULL THEN 'full' ELSE 'first_take' END AS stage,
      MIN(${CLAIM_TEXTS_MAX}, (SELECT COUNT(*) FROM earnings_texts t WHERE t.event_id = z.event_id AND ${SERVED_SQL})) AS served_n
    FROM (${EVENTS_SQL("?2")}) z
    WHERE (z.full_text_id IS NOT NULL AND (z.full_covered = 0 OR z.regen_due = 1))
      OR (z.full_text_id IS NULL AND z.has_release = 1 AND (z.has_summary = 0 OR z.regen_due = 1))
  ) y
) x
WHERE (x.has_2 = 1 OR x.claimed_1 = 1) AND x.last_at <= ?4 AND x.leased = 0 AND x.spent < ${BACKSTOP_TRIES}
  AND (SELECT COUNT(*) FROM earnings_fires WHERE at >= ?5 AND ${RESENT_SQL}) < ${RESENDS_PER_HOUR}
ORDER BY x.last_at, x.event_id LIMIT 1`;
// The lock of a resend: attempt 2's row starts over (or is made, after a claimed attempt 1), only while its last start is
// still as old as it was read and the hour has room, so two runs at once send one. ?4 as above, ?5 an hour ago
// ?1 event ?2 stage ?3 gen ?6 the reason ?7 at
export const RESEND_LOCK_SQL = `INSERT INTO earnings_fires (event_id, stage, gen, attempt, reason, at, outcome)
  SELECT ?1, ?2, ?3, 2, ?6, ?7, 'pending' WHERE (SELECT COUNT(*) FROM earnings_fires WHERE at >= ?5 AND ${RESENT_SQL}) < ${RESENDS_PER_HOUR}
  ON CONFLICT (event_id, stage, gen, attempt) DO UPDATE SET reason = excluded.reason, at = excluded.at, outcome = 'pending', http_status = NULL,
    session_id = NULL WHERE earnings_fires.at <= ?4`;

// Why attempt 1 of a stage goes (pure): the newest owner action after the newest summary, else the stage's own reason.
export function fireReason(row, stage) {
  const last = row.last_summary_at ?? null;
  const after = (at) => at != null && (last == null || String(at) > String(last));
  const regen = Number(row.regen_due) ? String(row.regen_at ?? "") : null;
  const paste = stage === "full" && after(row.paste_at) ? String(row.paste_at) : null;
  if (paste != null && (regen == null || paste > regen)) return "owner_url";
  if (regen != null) return "owner_regenerate";
  return stage === "full" ? "transcript" : "release";
}

// The fire a due row asks for (pure; the same rule as DUE_FIRES_SQL): { stage, gen, attempt, reason } | null.
export function fireFor(row, now) {
  const cutoff = new Date(Number(now) - REFIRE_AFTER_MS).toISOString();
  const gen = Number(row.gen) || 1;
  const pick = (stage, p) => {
    const at1 = row[`${p}1_at`];
    if (at1 == null) return { stage, gen, attempt: 1, reason: fireReason(row, stage) };
    if (Number(row[`${p}2`]) || at1 > cutoff || NO_REFIRE.includes(row[`${p}1_outcome`])) return null;
    const claim = row[`${p}_claim_at`];
    if (claim != null && claim >= at1) return null;
    return { stage, gen, attempt: 2, reason: "refire" };
  };
  const regen = Boolean(Number(row.regen_due));
  if (row.full_text_id != null) return Number(row.full_covered) && !regen ? null : pick("full", "fu");
  if (Number(row.has_release) && (!Number(row.has_summary) || regen)) return pick("first_take", "ft");
  return null;
}

// The secrets as they stand: null when a fire may be sent, else the outcome recorded without a request.
export function fireSecrets(env) {
  const url = String(env?.EARNINGS_FIRE_URL ?? "").trim(), token = String(env?.EARNINGS_FIRE_TOKEN ?? "").trim();
  if (!url || !token) return { outcome: "no_secret" };
  if (!FIRE_URL_RE.test(url)) return { outcome: "bad_url" };
  return { url, token };
}

// One POST to the routine's fire URL. -> { outcome: sent|auth|rate_limited|error, http_status, session_id }
// Never throws; abandons the request at timeoutMs even when the fetch ignores the abort.
export function sendFire(secrets, eventId, stage, opts = {}) {
  return postFire(secrets, `event=${Number(eventId)} stage=${stage}`, opts);
}

// The POST itself, with any routine's URL and token (the grader fast lane, grader-fire.js, sends its own fixed text).
export async function postFire({ url, token }, text, { fetchImpl = fetch, timeoutMs = FIRE_TIMEOUT_MS } = {}) {
  const ac = new AbortController();
  let timer;
  const timedOut = new Promise((res) => { timer = setTimeout(() => { try { ac.abort(); } catch { /* ignore */ } res({ outcome: "error", http_status: null, session_id: null }); }, timeoutMs); });
  const work = (async () => {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "anthropic-beta": FIRE_BETA, "anthropic-version": FIRE_API_VERSION, "Content-Type": "application/json" },
      body: JSON.stringify({ text: String(text) }),
      redirect: "manual",
      signal: ac.signal,
    });
    const status = Number(res?.status) || 0;
    const http = status > 0 ? status : null;
    if (status >= 200 && status < 300) {
      let sid = null;
      try {
        const body = JSON.parse(String(await res.text()).slice(0, 8192));
        if (typeof body?.claude_code_session_id === "string" && body.claude_code_session_id) sid = body.claude_code_session_id.slice(0, SESSION_ID_MAX);
      } catch { sid = null; }
      return { outcome: "sent", http_status: http, session_id: sid };
    }
    try { await res?.body?.cancel?.(); } catch { /* ignore */ }
    if (status === 401 || status === 403) return { outcome: "auth", http_status: http, session_id: null };
    if (status === 429) return { outcome: "rate_limited", http_status: http, session_id: null };
    return { outcome: "error", http_status: http, session_id: null };    // other status, a redirect (manual), opaque
  })().catch(() => ({ outcome: "error", http_status: null, session_id: null }));
  work.catch(() => {});
  try { return await Promise.race([work, timedOut]); } finally { clearTimeout(timer); }
}

// The tick owes a fire pass after its Stock Analysis requests (fire_late); later requests leave it its time.
export function owesFire(ctx) {
  ctx.fireLate = true;
  if (ctx.mode === "summarize") ctx.reserveMs = FIRE_TIMEOUT_MS + 500;
}

// The stage to send again as a plan of fireStage's, or null: always null without EARNINGS_RETRY_MIN, with no statement.
async function resendDue(env, now) {
  const min = earningsRetryMin(env);
  if (!min) return null;
  const iso = (ms) => new Date(ms).toISOString();
  const before = iso(now - min * 60_000), hourAgo = iso(now - 3_600_000);
  const row = await env.DB.prepare(RESEND_DUE_SQL).bind(iso(now), iso(now - FIRE_WINDOW_MS), iso(now - BACKSTOP_TRIES_MS), before, hourAgo).first();
  return row && { row, fire: { stage: row.stage, gen: Number(row.gen), attempt: 2, reason: row.stage === "full" ? "transcript" : "release", before, hourAgo } };
}

// The "fire" sub-stage (late: the "fire_late" pass). ctx: { now, at, left, fetchImpl, dry, firesTaken }.
export async function fireStage(env, ctx, { late = false } = {}) {
  const db = env.DB;
  const now = Number(ctx.now);
  const iso = (ms) => new Date(ms).toISOString();
  const due = (await db.prepare(DUE_FIRES_SQL).bind(iso(now - FIRE_WINDOW_MS), iso(now - 3_600_000), iso(now - REFIRE_AFTER_MS)).all()).results || [];
  const all = due.map((row) => ({ row, fire: fireFor(row, now) })).filter((p) => p.fire);
  const again = await resendDue(env, now);
  if (again) all.push(again);      // last: a first start or a re-fire never waits for one
  const out = { due: all.length, fired: 0, outcomes: {}, waiting: 0, changed: false };
  if (!all.length || ctx.dry) return out;
  // The first pass leaves re-fires and resends to the late one.
  const plans = late ? all : all.filter((p) => p.fire.attempt === 1);
  if (plans.length < all.length) { out.deferred = all.length - plans.length; owesFire(ctx); }
  if (!plans.length) return out;
  const hourRoom = FIRES_PER_HOUR - (Number(all[0].row.hour_fires) || 0);
  const room = Math.max(0, Math.min(FIRES_PER_TICK - (Number(ctx.firesTaken) || 0), hourRoom));
  const take = plans.slice(0, room);
  out.waiting = plans.length - take.length;
  if (!take.length) { out.capped = hourRoom > 0 ? "tick_cap" : "hour_cap"; return out; }
  const secrets = fireSecrets(env);
  if (!secrets.outcome && !(ctx.left() > FIRE_TIMEOUT_MS + 500)) { out.waiting = plans.length; return out; }
  const key = (p) => [p.row.event_id, p.fire.stage, p.fire.gen, p.fire.attempt];
  const locks = await db.batch(take.map((p) => (p === again
    ? db.prepare(RESEND_LOCK_SQL).bind(p.row.event_id, p.fire.stage, p.fire.gen, p.fire.before, p.fire.hourAgo, p.fire.reason, ctx.at)
    : db.prepare(FIRE_LOCK_SQL).bind(...key(p), p.fire.reason, ctx.at))));
  const mine = take.filter((_, i) => Number(locks[i]?.meta?.changes) === 1);
  if (!mine.length) return out;
  ctx.firesTaken = (Number(ctx.firesTaken) || 0) + mine.length;
  out.changed = true;
  const results = secrets.outcome
    ? mine.map(() => ({ outcome: secrets.outcome, http_status: null, session_id: null }))
    : await Promise.all(mine.map((p) => sendFire(secrets, p.row.event_id, p.fire.stage, { fetchImpl: ctx.fetchImpl })));
  await db.batch(mine.map((p, i) => db.prepare(FIRE_DONE_SQL).bind(...key(p), results[i].outcome, results[i].http_status, results[i].session_id)));
  for (const r of results) out.outcomes[r.outcome] = (out.outcomes[r.outcome] || 0) + 1;
  out.fired = secrets.outcome ? 0 : mine.length;
  return out;
}
