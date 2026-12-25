// Raise-first tuning (grade ledger, lane C, GL-C3): the near-miss shelf, "Just below
// your line". Unlabelled cards graded 40-69 and first seen in the last 14 days, newest
// first, capped, each offered with one Raise (a Medium label through the existing label
// routes; GL-C1 then ranks the card at 70 in For You). It adds cards to look at and
// hides nothing: the shelf is read-only and writes nothing.
//   GET /v1/near-miss (app, admin; index.js): ?kind=coverage|aux, max_score (40-69,
//     default 69), days (1-14, default 14), limit (1-50, default 12), tickers (coverage
//     only: a comma list of up to 30 tickers). Answer: { kind, days, min_score, max_score,
//     items, more }; more is true when a row beyond limit exists (the statement reads limit + 1).
//   The portal's own shelf and Today strip were removed (owner, 2026-12-02); the route still serves the app.
// Primary grades only, scored by the grader (a demoted source's 70-84 card and a
// cross-ticker grade at 40-69 are not on the shelf). The feed's hides apply: skipped,
// held, muted source, outside the universe; on aux also the duplicate, covered and
// rival-twin bands. The mute fragment and the universe are passed in (the views.js
// pattern), so this module imports lib.js, lift.js, label-live.js and current-lines.js only and portal modules may import it.
// Label removal (LABEL_REMOVE, on unless "off"; label-live.js): a card whose labels were all removed is unlabelled again.
// Phase 5 (wide net): rows of the wide-net drains (records.js isWideNetSource; their keys arrive as
// deps.wide, an SQL list, as the mute fragment does) are left out of both shelves, so third-party
// articles graded borderline never fill the newest-first limit. Absent, the text is as before.
// Kill switch: NEAR_MISS=off (secret): the route answers an empty list with no D1 call.
// GL-C5, RAISE_LIFT=on only: each item gains `lifted` (lift.js; 0 when none), a badge field.
// The statement, the cards and their order are the same: the lift never removes a shelf card.
import { json, nowIso, universeSql, HELD_SQL, auxBandShownSql, olderEventDate } from "./lib.js";
import { liftOn, loadLift, cardLift } from "./lift.js";
import { addLines } from "./current-lines.js";
import { andLive, labelRemoveOn } from "./label-live.js";

export const NEAR_MIN = 40;           // the borderline line (lib.js BANDS)
export const NEAR_MAX = 69;           // just under the digest line
export const NEAR_DAYS = 14;
export const NEAR_LIMIT = 12;
export const NEAR_MAX_LIMIT = 50;
export const NEAR_MAX_TICKERS = 30;
const DAY = 86_400_000;
const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;

// Only "off" turns it off (the RAISE_OWN_CARD pattern).
export const nearMissOn = (env) => String(env?.NEAR_MISS ?? "").trim().toLowerCase() !== "off";

const muteSql = (muted) => (typeof muted === "string" && muted ? `AND i.source_key NOT IN ${muted}` : "");
const wideSql = (wide) => (typeof wide === "string" && wide ? ` AND i.source_key NOT IN ${wide}` : "");

// N1 (coverage). ?1 window start, ?2 window end (exclusive), ?3 max score, ?4 limit + 1,
// ?5 (filter only) a JSON list of tickers. The unary + on i.ticker keeps the planner on
// idx_items_seen (newest first, early stop at the limit) instead of idx_items_ticker.
export function nearMissSql(tickers, muted, { filter = false, wide, live = false } = {}) {
  return `SELECT /* gl-c */ i.id AS item_id, i.ticker, i.source_key, i.role, i.title, i.url, i.published, i.nm_first_seen AS first_seen,
       i.headline, i.headline_tag, g.id AS grade_id, g.ticker AS grade_ticker, g.score, g.band, g.event_type,
       g.why, g.note_hook, g.confidence, g.read_source
  FROM items i JOIN grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND i.nm_first_seen < ?2 AND i.state != 'skipped'
   AND g.score BETWEEN ${NEAR_MIN} AND ?3
   AND NOT ${HELD_SQL("i.")}
   AND +i.ticker IN ${universeSql(tickers)}
   ${muteSql(muted)}${wideSql(wide)}
   AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id AND f.ticker = g.ticker${andLive(live, "f", "coverage")})
   ${filter ? "AND +i.ticker IN (SELECT value FROM json_each(?5))" : ""}
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ?4`;
}

// N2 (auxiliary): the same shape on aux_items, with the feed's band hides (lib.js auxBandShownSql).
export function auxNearMissSql(muted, wide, live = false) {
  return `SELECT /* gl-c */ i.id AS item_id, COALESCE(g.entity, i.entity_name) AS entity, i.entity_key, i.status, i.source_key, i.title, i.url,
       i.published, i.nm_first_seen AS first_seen, i.headline, i.headline_tag, g.id AS grade_id, g.score, g.band, g.event_type,
       g.why, g.reads_through, g.confidence, g.read_source
  FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND i.nm_first_seen < ?2 AND i.state != 'skipped'
   AND g.score BETWEEN ${NEAR_MIN} AND ?3
   AND NOT ${HELD_SQL("i.")}
   AND ${auxBandShownSql("i", "g.band")}
   ${muteSql(muted)}${wideSql(wide)}
   AND NOT EXISTS (SELECT 1 FROM aux_feedback f WHERE f.item_id = i.id${andLive(live, "f", "aux")})
 ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ?4`;
}


const parseList = (s) => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
// An integer parameter: the default when absent or not a number, else clamped.
function clampInt(raw, def, lo, hi) {
  if (raw === null || raw === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.trunc(n))) : def;
}

// parseNearMiss(searchParams) -> { kind, max_score, days, limit, tickers } or { error }
export function parseNearMiss(q) {
  const kind = q.get("kind") || "coverage";
  if (kind !== "coverage" && kind !== "aux") return { error: "kind must be coverage or aux" };
  const raw = (q.get("tickers") || "").trim();
  let tickers = null;
  if (raw) {
    if (kind !== "coverage") return { error: "tickers is for kind=coverage only" };
    tickers = [...new Set(raw.split(",").map((t) => t.trim().toUpperCase()))];
    if (tickers.length > NEAR_MAX_TICKERS) return { error: `at most ${NEAR_MAX_TICKERS} tickers` };
    if (!tickers.every((t) => TICKER_RE.test(t))) return { error: "tickers must be a comma list of tickers" };
  }
  return {
    kind,
    max_score: clampInt(q.get("max_score"), NEAR_MAX, NEAR_MIN, NEAR_MAX),
    days: clampInt(q.get("days"), NEAR_DAYS, 1, NEAR_DAYS),
    limit: clampInt(q.get("limit"), NEAR_LIMIT, 1, NEAR_MAX_LIMIT),
    tickers,
  };
}

// GET /v1/near-miss. deps: { tickers (the covered universe), muted (tuning.js MUTED_SQL) }.
export async function nearMissRoute(env, url, deps = {}) {
  const p = parseNearMiss(url.searchParams);
  if (p.error) return json({ error: p.error }, 400);
  const head = { kind: p.kind, days: p.days, min_score: NEAR_MIN, max_score: p.max_score };
  if (!nearMissOn(env)) return json({ ...head, items: [], more: false, off: true });
  const now = Date.now();
  const binds = [nowIso(now - p.days * DAY), nowIso(now), p.max_score, p.limit + 1];
  const live = labelRemoveOn(env);
  const sql = p.kind === "aux" ? auxNearMissSql(deps.muted, deps.wide, live) : nearMissSql(deps.tickers, deps.muted, { filter: !!p.tickers, wide: deps.wide, live });
  if (p.tickers) binds.push(JSON.stringify(p.tickers));
  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  const items = rows.slice(0, p.limit);
  const lift = liftOn(env) ? await loadLift(env, { now }) : null;
  for (const r of items) {
    if (p.kind === "aux") r.reads_through = parseList(r.reads_through);
    r.event_date = olderEventDate(r.published, r.first_seen);
    if (liftOn(env)) r.lifted = lift ? cardLift({ pipeline: p.kind, score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker, entity_key: r.entity_key }, lift) : 0;
  }
  await addLines(env, items, p.kind);
  return json({ ...head, items, more: rows.length > p.limit });
}
