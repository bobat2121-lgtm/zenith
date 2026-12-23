// The pause while a grading session picks a source (setting ASK_LOCK, ask-mode.js lockOn; off by default). Each hand-out of
// POST /v1/ask/take sets one time in meta. Until then the Worker answers every POST of the grader role with 409, except the three
// ask routes, and starts no grading session. Only time ends it: a session names its own run, so nothing it says can.
// Off: no statement.
import { json, nowIso } from "./lib.js";
import { lockOn } from "./ask-mode.js";

export const LOCK_KEY = "ask_lock_until";
export const LOCK_MS = 10 * 60_000;
export const ASK_ROUTES = Object.freeze(["POST /v1/ask/take", "POST /v1/ask/try", "POST /v1/ask/answer"]);

export const lockStmt = (db, now) => db.prepare("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = MAX(value, excluded.value)").bind(LOCK_KEY, nowIso(now + LOCK_MS));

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
