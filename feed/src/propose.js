// propose: a copy asks for one more source.
//
// Answers: { result: "available", source_key }, { result: "refused", reason, words } or { result: "wait", words }, which
// means "nothing was decided, ask again under the same number" and is never stored.
//
// The answer says nothing about anyone else: "available" reads the same whether or not the pool had the source, and any
// reason of the pool that is not in SAID reads as needs_review (the stored row keeps the pool's own word). The pool gets
// seven fields of the source and never the copy's id, words or reasons.
//
// source_key is the pool's key, the one the source's rows carry. It can be that of another source that reads the same
// thing, so a copy never works it out itself. It is stored with the answer: a copy that stopped before it wrote the key
// down asks again under the same number and gets it.
//
// source.adapter "edgar" is a company's SEC filings, by config.cik and without an address. paused: the subscription
// starts paused, so the copy can write the source down before the first row comes (change.js resumes it). start_at: the
// oldest article date the copy gets, the moment its reader asked; without it, now. subscribed_at is never later than
// that: what the pool collected between the request and this answer is news of the source too (pull.js, rule 2).
//
// A request_id stands for one place. Asked again for the same place (the same key, whatever its name or lane) it gets
// its stored answer and changes nothing; for another place it is refused and nothing changes: a copy put back from a
// backup gives its numbers out again.
//
// Nothing limits how many sources a copy may ask for: the pool spaces a busy website's polls out by itself.
// While the feed takes test copies only, any other copy gets { copy, hold: true }; nothing is stored, so it can ask again.
//
// Nothing here tells the pool to stop a source. One whose followers have all left stays in the pool: another copy may be
// taking it up at that very moment, and a stop would cost that copy news.
import { whoAsks, guarded, holdFor } from "./auth.js";
import { LANES, isLane } from "../../scripts/copy/lanes.mjs";
import { sourceKeyOf, endpointOf, cikOf } from "./source-key.js";

export const POOL_CALL_MS = 45_000;
const SOURCE_CHARS = 20_000;
const ADAPTERS = new Set(["rss", "wp_json", "html", "edgar"]);
// The reasons a copy is told, each with its words for the analyst. Every other reason is needs_review.
export const SAID = Object.freeze({
  bad_url: "This is not a web address that can be read.",
  unsupported: "This kind of source cannot be followed.",
  closed_site: "This website does not let us read it.",
  needs_review: "This place cannot be followed.",
  unreadable: "This place cannot be read yet.",
  not_followed: "You do not follow this source.",
  wait: "We could not read this source just now. It will be tried again.",
});

export const SQL = {
  stored: "SELECT source_json, result, reason, source_key FROM proposals WHERE copy_id = ?1 AND request_id = ?2",
  subscribed: "SELECT status FROM subscriptions WHERE copy_id = ?1 AND source_key = ?2",
  // ?1 copy ?2 key ?3 lane ?4 start ?5 since ?6 terms ?7 charge ?8 whole since ?9 status. A removed source comes back as a
  // new one; any other subscription is left exactly as it is.
  subscribe: `INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status, whole_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'ask', ?9, ?8)
  ON CONFLICT (copy_id, source_key) DO UPDATE SET lane = excluded.lane, start_at = excluded.start_at, subscribed_at = excluded.subscribed_at,
    terms_json = excluded.terms_json, polls_per_hour = excluded.polls_per_hour, origin = excluded.origin, status = excluded.status,
    whole_at = excluded.whole_at, terms_before = NULL
   WHERE subscriptions.status = 'removed'`,
  // ?1 copy ?2 request ?3 source ?4 now ?5 key: what the statement before it really did.
  settle: `INSERT OR IGNORE INTO proposals (copy_id, request_id, source_json, result, reason, created_at, source_key)
  SELECT ?1, ?2, ?3, CASE WHEN s.n > 0 THEN 'available' ELSE 'refused' END, CASE WHEN s.n > 0 THEN NULL ELSE 'needs_review' END, ?4,
         CASE WHEN s.n > 0 THEN ?5 END
    FROM (SELECT COUNT(*) AS n FROM subscriptions WHERE copy_id = ?1 AND source_key = ?5 AND status != 'removed') s`,
  store: "INSERT OR IGNORE INTO proposals (copy_id, request_id, source_json, result, reason, created_at, source_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
};

export const refused = (reason) => ({ result: "refused", reason, words: SAID[reason] });
export const saidOf = (reason) => (Object.hasOwn(SAID, reason ?? "") ? reason : "needs_review");
export const WAIT = Object.freeze({ result: "wait", words: SAID.wait });
const REVIEW = refused("needs_review");
const answer = (row) => (row.result === "available" ? { result: "available", source_key: row.source_key } : refused(saidOf(row.reason)));
const text = (v) => (typeof v === "string" ? v.trim() : "");

// The website of the call transcripts, which the earnings reader alone reads, a few pages an hour.
export const TRANSCRIPT_HOST = "stockanalysis.com";
const ofTranscripts = (address) => { const host = new URL(address).hostname; return host === TRANSCRIPT_HOST || host.endsWith(`.${TRANSCRIPT_HOST}`); };

// What is wrong with a proposed source before anyone is asked about it: a reason, or null.
export function fault(src) {
  if (!src || typeof src !== "object" || !ADAPTERS.has(src.adapter) || !isLane(src.lane)) return "unsupported";
  if (src.config != null && (typeof src.config !== "object" || Array.isArray(src.config))) return "unsupported";
  if (!text(src.name) || !text(src.entity)) return "unsupported";
  if (src.adapter === "edgar") return cikOf(src.config?.cik) ? null : "unsupported";
  const at = endpointOf(src.endpoint);
  return !at ? "bad_url" : ofTranscripts(at) ? "closed_site" : null;
}

// The seven fields the pool gets of a source without a fault.
export const forPool = (src) => ({ adapter: src.adapter, endpoint: src.adapter === "edgar" ? "" : endpointOf(src.endpoint), config: src.config ?? {},
  name: text(src.name), entity: text(src.entity), ticker: text(src.ticker) || null, lane: src.lane });

// What a source reads, for any value a request may hold: its key, also for one with a fault.
const placeOf = (src) => sourceKeyOf({ adapter: src?.adapter, endpoint: endpointOf(src?.endpoint) ?? src?.endpoint, config: src?.config });

// The pool's answer to one call, or null when the call failed or took too long.
export async function askPool(name, call, ms) {
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    return (await Promise.race([call(), late])) ?? null;
  } catch (e) {
    console.error(`feed ${name}: pool call failed`, e?.name || "Error");
    return null;
  } finally { clearTimeout(timer); }
}

export function propose(env, props, args, { now = Date.now(), poolMs = POOL_CALL_MS } = {}) {
  return guarded("propose", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    const db = env.DB, request = args?.request_id, src = args?.source;
    if (!Number.isSafeInteger(request) || request < 1) return REVIEW;
    const place = await placeOf(src);
    const stored = async () => {
      const row = await db.prepare(SQL.stored).bind(copy, request).first();
      return row && ((await placeOf(JSON.parse(row.source_json))) === place ? answer(row) : REVIEW);
    };
    const before = await stored();
    if (before) return before;

    const sourceJson = JSON.stringify(src ?? null);
    if (sourceJson.length > SOURCE_CHARS) return REVIEW;
    const at = new Date(now).toISOString();
    const store = async (result, reason, key) => {
      await db.prepare(SQL.store).bind(copy, request, sourceJson, result, reason, at, key).run();
      return stored();
    };
    const wrong = fault(src);
    if (wrong) return store("refused", wrong, null);
    const s = await db.prepare(SQL.subscribed).bind(copy, place).first();
    if (s && s.status !== "removed") return store("available", null, place);

    // No answer, "wait" (it comes without a result) and a read that failed just now: the next try can end otherwise.
    const pool = await askPool("propose", () => env.POOL_REGISTRY.upsertSource(forPool(src)), poolMs);
    if (typeof pool?.result !== "string" || pool.reason === "probe_failed") return WAIT;
    if (pool.result !== "added" && pool.result !== "exists") return store("refused", text(pool.reason) || "needs_review", null);
    if (typeof pool.key !== "string" || !pool.key) return WAIT;

    const terms = Array.isArray(src.terms) ? src.terms.map(text).filter(Boolean) : [];
    const from = Date.parse(args.start_at ?? ""), start = Number.isFinite(from) ? from : now;
    await db.batch([
      db.prepare(SQL.subscribe).bind(copy, pool.key, src.lane, new Date(start).toISOString(), new Date(Math.min(start, now)).toISOString(),
        terms.length ? JSON.stringify(terms) : null, LANES[src.lane].charge, !terms.length && pool.key.startsWith("src_") ? at : null, args.paused === true ? "paused" : "trial"),
      db.prepare(SQL.settle).bind(copy, request, sourceJson, at, pool.key),
    ]);
    return stored();
  });
}
