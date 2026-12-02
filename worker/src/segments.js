// Coverage segments: Physical AI and AI Apps, for the segment filter on the portal's Today and
// Companies views, GET /v1/feed?segment= and the app. A view setting only: no grade, score, band,
// route or rubric reads it. The mapping is segments.json (hand-kept, outside rubric/): the tickers it
// lists under ai_apps are AI Apps; every other covered ticker is Physical AI. A segment narrows the
// covered universe for that view and nothing else: no item is dropped, and All is today's view.
// The switch is SEGMENT_FILTER (view-switches.js segmentFilterOn): on unless "off"; off ignores
// ?segment= and draws no chips, so every page is byte for byte what it was before the filter.
// Pure: one JSON import and grade-current.js's SQL builders, no statement.
import SEGMENT_MAP from "./segments.json";
import { coverageCurrentSql } from "./grade-current.js";

export const ALL = "all";
export const PHYSICAL_AI = "physical_ai";
export const AI_APPS = "ai_apps";
// [key, label], in chip order. All first: the default.
export const SEGMENTS = [[ALL, "All"], [PHYSICAL_AI, "Physical AI"], [AI_APPS, "AI Apps"]];
export const SEGMENT_LABEL = Object.fromEntries(SEGMENTS);

const AI_APPS_SET = new Set((Array.isArray(SEGMENT_MAP?.[AI_APPS]) ? SEGMENT_MAP[AI_APPS] : [])
  .filter((t) => typeof t === "string").map((t) => t.toUpperCase()));

// The AI Apps tickers in the mapping (sorted), covered or not yet.
export const AI_APPS_TICKERS = [...AI_APPS_SET].sort();

// A ticker's segment: ai_apps when the mapping lists it, else physical_ai.
export function segmentOf(ticker) {
  return AI_APPS_SET.has(String(ticker ?? "").toUpperCase()) ? AI_APPS : PHYSICAL_AI;
}

// A query value as a segment key: physical_ai or ai_apps (trimmed, any case); anything else is all.
export function parseSegment(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return s === PHYSICAL_AI || s === AI_APPS ? s : ALL;
}

// The covered tickers of one segment, in their given order; all returns the list itself (the same array).
export function segmentTickers(tickers, segment) {
  if (segment !== PHYSICAL_AI && segment !== AI_APPS) return tickers;
  return (tickers || []).filter((t) => segmentOf(t) === segment);
}

// The id of the grade item i shows in a segment's view, as SQL (inSeg: "IN (...)" text of the segment's
// tickers, lib.js universeSql). The item's primary grade when its ticker (the primary grade's, else the
// item's own) is in the segment; otherwise the segment's highest current grade for another ticker (the
// feed's rule, grade-current.js), non-duplicates first. So an item graded for names in both segments shows
// in both, each with that segment's grade; an item with no grade in the segment gets NULL, and the view's
// `COALESCE(g.ticker, i.ticker) IN <segment>` keeps it out. All views keep `i.grade_id` (not this).
export function segmentShownGradeSql(inSeg, i = "i") {
  if (!/^[a-z][a-z0-9_]{0,11}$/.test(String(i))) throw new TypeError(`segments: bad alias ${i}`);
  return `(CASE WHEN COALESCE((SELECT sgp.ticker FROM grades sgp WHERE sgp.id = ${i}.grade_id), ${i}.ticker) IN ${inSeg} THEN ${i}.grade_id
    ELSE (SELECT sgx.id FROM grades sgx WHERE sgx.item_id = ${i}.id AND sgx.ticker IN ${inSeg} AND ${coverageCurrentSql("sgx", i)}
          ORDER BY (sgx.band IS 'duplicate'), sgx.score DESC, sgx.id DESC LIMIT 1) END)`;
}
