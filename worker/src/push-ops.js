// Phone alerts (web push) on GET /v1/ops: counts only, read-only, fail-open. Only while push is on (push-routes.js
// pushOn): off, no statement and no key, so /v1/ops keeps its bytes. Never an endpoint, a key, an item or a title.
//   push: { ready, last_run_at, devices, choices_on: { <category>: devices with it on },
//           alerts_24h: { <category>: { <status>: n } }, waiting: alerts pending or partial (retry or deferred),
//           sends_24h: { ok, failed, guard_held, in_flight }, tests_24h: { <status>: n } }
// ready: whether the sending keys are complete (push.js pushReady, handed in by index.js; null when not asked).
// A read that fails (for example before migration 0058) gives { ready, error } and never fails the ops route.
import { pushOn, CATEGORIES, PUSH_DEFAULTS } from "./push-routes.js";

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

export const PUSH_OPS_SQL = Object.freeze({
  devices: "SELECT COUNT(*) AS n FROM push_subs WHERE universe_id = 'u1' AND revoked_at IS NULL",
  // A device without a row for a category has that category's default (push_prefs rows are written on subscribe).
  choiceOn: `SELECT COUNT(*) AS n FROM push_subs s WHERE s.universe_id = 'u1' AND s.revoked_at IS NULL
    AND COALESCE((SELECT p.enabled FROM push_prefs p WHERE p.sub_id = s.id AND p.category = ?1), ?2) = 1`,
  alerts: "SELECT category, status, COUNT(*) AS n FROM push_alerts WHERE +universe_id = 'u1' AND created_at >= ? GROUP BY category, status",
  waiting: "SELECT COUNT(*) AS n FROM push_alerts WHERE status IN ('pending', 'partial') AND next_at IS NOT NULL",
  sends: "SELECT status, held, COUNT(*) AS n FROM push_alert_sends WHERE at >= ? GROUP BY status, held",
  // push_tests holds at most 3 rows a person a day, so this scan stays small.
  tests: "SELECT status, COUNT(*) AS n FROM push_tests WHERE universe_id = 'u1' AND created_at >= ? GROUP BY status",
  lastRun: "SELECT value FROM meta WHERE key = 'push_seen_at'",
});

export async function pushOps(env, { now = Date.now(), ready = null } = {}) {
  if (!pushOn(env)) return null;
  let isReady = null;
  try { isReady = typeof ready === "function" ? (await ready()) === true : null; } catch { isReady = false; }
  try {
    const db = env.DB;
    const since = iso(now - DAY);
    const all = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
    const one = async (sql, ...b) => (b.length ? db.prepare(sql).bind(...b) : db.prepare(sql)).first();
    const choices_on = {};
    for (const c of CATEGORIES) choices_on[c.key] = (await one(PUSH_OPS_SQL.choiceOn, c.key, PUSH_DEFAULTS[c.key]))?.n || 0;
    const alerts_24h = Object.fromEntries(CATEGORIES.map((c) => [c.key, {}]));
    for (const r of await all(PUSH_OPS_SQL.alerts, since)) if (alerts_24h[r.category]) alerts_24h[r.category][r.status] = r.n;
    const sends_24h = { ok: 0, failed: 0, guard_held: 0, in_flight: 0 };
    for (const r of await all(PUSH_OPS_SQL.sends, since)) {
      const s = r.status === null ? null : Number(r.status);
      if (r.held) sends_24h.guard_held += r.n;
      else if (s === null) sends_24h.in_flight += r.n;
      else if (s >= 200 && s < 300) sends_24h.ok += r.n;
      else sends_24h.failed += r.n;
    }
    const tests_24h = {};
    for (const r of await all(PUSH_OPS_SQL.tests, since)) tests_24h[r.status] = r.n;
    return {
      ready: isReady,
      last_run_at: (await one(PUSH_OPS_SQL.lastRun))?.value || null,
      devices: (await one(PUSH_OPS_SQL.devices))?.n || 0,
      choices_on,
      alerts_24h,
      waiting: (await one(PUSH_OPS_SQL.waiting))?.n || 0,
      sends_24h,
      tests_24h,
    };
  } catch {
    console.error("push ops failed");
    return { ready: isReady, error: "push counts unavailable" };
  }
}
