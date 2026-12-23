// The pause while a grading session picks a source (setting ASK_LOCK, ask-mode.js lockOn; off by default). Each hand-out of
// POST /v1/ask/take sets one time in meta. Until then the Worker answers every POST of the grader role with 409, except the three
// ask routes, and starts no grading session. Only time ends it: a session names its own run, so nothing it says can.
// It is never longer than LOCK_IN_ALL_MS from the first hand-out on, whatever the runs are called, and grading then has the rest of the
// hour (LOCK_EVERY_MS): a hand-out that the pause could not cover in full is not made (lockFor).
// Off: no statement.
import { json, nowIso } from "./lib.js";
import { lockOn } from "./ask-mode.js";

export const LOCK_KEY = "ask_lock_until";
const LOCK_FIRST_KEY = "ask_lock_first";
export const LOCK_MS = 10 * 60_000, LOCK_IN_ALL_MS = 3 * LOCK_MS, LOCK_EVERY_MS = 6 * LOCK_MS;
export const ASK_ROUTES = Object.freeze(["POST /v1/ask/take", "POST /v1/ask/try", "POST /v1/ask/answer"]);

// The statements that pause for one hand-out, for its batch; [] with the setting off; null: no hand-out now.
export async function lockFor(env, now) {
  if (!lockOn(env)) return [];
  const db = env.DB, was = Date.parse((await db.prepare("SELECT value FROM meta WHERE key = ?1").bind(LOCK_FIRST_KEY).first())?.value ?? "");
  const goesOn = was <= now && now < was + LOCK_EVERY_MS;
  if (goesOn && now + LOCK_MS > was + LOCK_IN_ALL_MS) return null;
  const put = (key, at, how) => db.prepare(`INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ${how}`).bind(key, nowIso(at));
  return [put(LOCK_KEY, now + LOCK_MS, "MAX(value, excluded.value)"), ...(goesOn ? [] : [put(LOCK_FIRST_KEY, now, "excluded.value")])];
}

// Until when, or null.
export async function lockedUntil(env, now = Date.now()) {
  if (!lockOn(env)) return null;
  const until = (await env.DB.prepare("SELECT value FROM meta WHERE key = ?1").bind(LOCK_KEY).first())?.value;
  return until && until > nowIso(now) ? until : null;
}

// The refusal of one call, or null.
export async function lockRefusal(env, role, routeKey, now = Date.now()) {
  if (!lockOn(env) || role !== "grader" || !routeKey.startsWith("POST ") || ASK_ROUTES.includes(routeKey)) return null;
  const until = await lockedUntil(env, now);
  return until ? json({ error: "locked", locked_until: until }, 409) : null;
}
