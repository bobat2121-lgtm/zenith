// What a site's block does: how long nothing is asked, and how many requests an hour go after it. Pure, imports nothing; the
// caller keeps the record. The rules in words: earnings-net.js, "Blocks".
export const BLOCK_STEPS_MS = [30 * 60_000, 3_600_000, 2 * 3_600_000, 4 * 3_600_000, 8 * 3_600_000, 24 * 3_600_000];
export const RETRY_AFTER_MIN_MS = 60_000;
export const RETRY_AFTER_MAX_MS = 24 * 3_600_000;
export const STEP_KEEP_MS = 24 * 3_600_000;
export const LEVEL_RAISE_PER_DAY = 2;
const DAY_MS = 24 * 3_600_000;
const isoAt = (ms) => new Date(ms).toISOString();

// The backoff step a pause reason records (0: none): read only for a host with no backoff record yet (a reason
// "http_429" with no step, as older code wrote it, is step 1).
export function blockStep(reason) {
  const m = /^http_(?:403|429|503)(?: step (\d{1,3}))?$/.exec(String(reason ?? ""));
  return m ? Number(m[1] || 1) : 0;
}
// An answer that tells the host's client to stay away: 403, 429, or a 503 with Retry-After.
export const isBlock = (res) => res?.status === "http_403" || res?.status === "http_429" || (res?.status === "http_503" && res?.retryAfterMs != null);

// A stored backoff record -> { step, level, at } | null.
export function parseBackoff(value) {
  let v;
  try { v = JSON.parse(String(value ?? "")); } catch { return null; }
  if (!v || !Number.isInteger(v.step) || v.step < 0 || !Number.isInteger(v.level) || v.level < 1 || !Number.isFinite(Date.parse(v.at))) return null;
  return { step: v.step, level: v.level, at: String(v.at) };
}
// Step and level as they stand at `now`: { step, level }. No record: step from an older pause reason, the full level.
export function backoffNow(row, policy, now) {
  const base = Number(policy?.perHour) || 1;
  const rec = row?.backoff;
  if (!rec) return { step: blockStep(row?.pause_reason), level: base };
  const age = Math.max(0, now - Date.parse(rec.at));
  return { step: age < STEP_KEEP_MS ? rec.step : 0, level: Math.min(base, rec.level + LEVEL_RAISE_PER_DAY * Math.floor(age / DAY_MS)) };
}
// What a block does (pure): -> { ms, reason, backoff }: the next step's pause (or the answer's Retry-After, kept within
// 1 minute to 24 h), and the record to store: that step, half the level (not under policy.minPerHour), `at` the block.
export function blockPause(cur, res, policy, at) {
  const step = Math.min((Number(cur?.step) || 0) + 1, 999);
  const ms = res?.retryAfterMs != null ? Math.min(Math.max(Number(res.retryAfterMs) || 0, RETRY_AFTER_MIN_MS), RETRY_AFTER_MAX_MS)
    : BLOCK_STEPS_MS[Math.min(step, BLOCK_STEPS_MS.length) - 1];
  const level = Math.max(Number(policy?.minPerHour) || 1, Math.floor((Number(cur?.level) || Number(policy?.perHour) || 1) / 2));
  return { ms, reason: `${res.status} step ${step}`, backoff: { step, level, at: isoAt(at) } };
}
