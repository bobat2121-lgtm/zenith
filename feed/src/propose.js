// propose: a copy asks for one more source.
//
// The answer says nothing about anyone else: "available" reads the same whether or not the pool had the source, the
// full polling cost is always charged, and the pool's load and probe reasons all read as needs_review (the stored row
// keeps the pool's own word). The pool gets seven fields of the source and never the copy's id, words or reasons.
//
// Budget: the polls an hour of the copy's 'ask' subscriptions that are not removed may not pass BUDGET. It is checked
// before the pool is called and again inside the insert, so two requests at once cannot both take the last of it.
// The same request_id gets its stored answer and no second charge. When the pool call itself fails nothing is stored,
// so the same request can be tried again.
//
// Nothing here tells the pool to stop a source. One whose followers have all left, or that lost the budget check
// inside the insert, stays in the pool: another copy may be taking it up at that very moment, and a stop would cost
// that copy news.
import { whoAsks, guarded } from "./auth.js";
import { LANES, isLane } from "../../scripts/copy/lanes.mjs";
import { sourceKeyOf, endpointOf } from "./source-key.js";

export const BUDGET = 150;
export const POOL_CALL_MS = 45_000;
const SOURCE_CHARS = 20_000;
const ADAPTERS = new Set(["rss", "wp_json", "html"]);
const SAID = new Set(["bad_url", "unsupported", "budget"]); // every other reason is needs_review to the copy

export const SQL = {
  stored: "SELECT result, reason FROM proposals WHERE copy_id = ?1 AND request_id = ?2",
  subscribed: "SELECT status FROM subscriptions WHERE copy_id = ?1 AND source_key = ?2",
  spent: "SELECT COALESCE(SUM(polls_per_hour), 0) AS n FROM subscriptions WHERE copy_id = ?1 AND origin = 'ask' AND status != 'removed'",
  // ?1 copy ?2 key ?3 lane ?4 now ?5 terms ?6 charge ?7 budget. A removed source comes back as a new trial; any other
  // subscription is left exactly as it is.
  subscribe: `INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status)
  SELECT ?1, ?2, ?3, ?4, ?4, ?5, ?6, 'ask', 'trial'
   WHERE (SELECT COALESCE(SUM(polls_per_hour), 0) FROM subscriptions WHERE copy_id = ?1 AND origin = 'ask' AND status != 'removed') + ?6 <= ?7
  ON CONFLICT (copy_id, source_key) DO UPDATE SET lane = excluded.lane, start_at = excluded.start_at, subscribed_at = excluded.subscribed_at,
    terms_json = excluded.terms_json, polls_per_hour = excluded.polls_per_hour, origin = excluded.origin, status = excluded.status
   WHERE subscriptions.status = 'removed'`,
  // ?1 copy ?2 request ?3 source ?4 now ?5 key: what the statement before it really did.
  settle: `INSERT OR IGNORE INTO proposals (copy_id, request_id, source_json, result, reason, created_at)
  SELECT ?1, ?2, ?3, CASE WHEN s.n > 0 THEN 'available' ELSE 'refused' END, CASE WHEN s.n > 0 THEN NULL ELSE 'budget' END, ?4
    FROM (SELECT COUNT(*) AS n FROM subscriptions WHERE copy_id = ?1 AND source_key = ?5 AND status != 'removed') s`,
  store: `INSERT OR IGNORE INTO proposals (copy_id, request_id, source_json, result, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
};

const answer = (row) => (row.result === "available" ? { result: "available" }
  : { result: "refused", reason: SAID.has(row.reason) ? row.reason : "needs_review" });
const REVIEW = { result: "refused", reason: "needs_review" };
const text = (v) => (typeof v === "string" ? v.trim() : "");

// What is wrong with a proposed source before anyone is asked about it: a reason, or null.
function fault(src) {
  if (!src || typeof src !== "object" || !ADAPTERS.has(src.adapter) || !isLane(src.lane)) return "unsupported";
  if (src.config != null && (typeof src.config !== "object" || Array.isArray(src.config))) return "unsupported";
  if (!text(src.name) || !text(src.entity)) return "unsupported";
  return endpointOf(src.endpoint) ? null : "bad_url";
}

// The pool's answer, or null when the call failed or took too long.
async function askPool(env, source, ms) {
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    const r = await Promise.race([env.POOL_REGISTRY.upsertSource(source), late]);
    return r && typeof r.result === "string" ? r : null;
  } catch (e) {
    console.error("feed propose: pool call failed", e?.name || "Error");
    return null;
  } finally { clearTimeout(timer); }
}

export function propose(env, props, args, { now = Date.now(), poolMs = POOL_CALL_MS } = {}) {
  return guarded("propose", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const db = env.DB, request = args?.request_id, src = args?.source;
    if (!Number.isSafeInteger(request) || request < 1) return REVIEW;
    const stored = () => db.prepare(SQL.stored).bind(copy, request).first();
    const before = await stored();
    if (before) return answer(before);

    const sourceJson = JSON.stringify(src ?? null);
    if (sourceJson.length > SOURCE_CHARS) return REVIEW;
    const at = new Date(now).toISOString();
    const store = async (result, reason) => {
      await db.prepare(SQL.store).bind(copy, request, sourceJson, result, reason, at).run();
      return answer(await stored());
    };
    const wrong = fault(src);
    if (wrong) return store("refused", wrong);

    const endpoint = endpointOf(src.endpoint), config = src.config ?? {};
    const key = await sourceKeyOf({ adapter: src.adapter, endpoint, config });
    const follows = async (k) => { const s = await db.prepare(SQL.subscribed).bind(copy, k).first(); return Boolean(s) && s.status !== "removed"; };
    if (await follows(key)) return store("available", null);
    const charge = LANES[src.lane].charge;
    if (Number((await db.prepare(SQL.spent).bind(copy).first())?.n) + charge > BUDGET) return store("refused", "budget");

    const pool = await askPool(env, { adapter: src.adapter, endpoint, config, name: text(src.name), entity: text(src.entity),
      ticker: text(src.ticker) || null, lane: src.lane }, poolMs);
    if (!pool) return REVIEW;
    if (pool.result !== "added" && pool.result !== "exists") return store("refused", text(pool.reason) || "needs_review");
    if (typeof pool.key !== "string" || !pool.key) return REVIEW;

    // The pool's key is the one its rows carry.
    const terms = Array.isArray(src.terms) ? src.terms.map(text).filter(Boolean) : [];
    await db.batch([
      db.prepare(SQL.subscribe).bind(copy, pool.key, src.lane, at, terms.length ? JSON.stringify(terms) : null, charge, BUDGET),
      db.prepare(SQL.settle).bind(copy, request, sourceJson, at, pool.key),
    ]);
    return answer(await stored());
  });
}
