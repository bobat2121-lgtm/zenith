// Phone alerts (web push): the four categories, their defaults, the freshness rule and the notification text.
// Pure: no statement, no network, and no sender (push.js and webpush.js are imported only by index.js). The portal's
// settings page (portal-alerts.js) and the cron and grade-submit stage (push.js) both read it.
//
// The categories follow the portal's own lists, asked of the feed itself (portal-feed.js feedQuery, restricted with the
// feeds' onlyIds option), so nothing here re-implements a For You or Latest rule:
//   <pipeline>_latest   an item alerts when it first shows as a card on that tab's Latest (pending included), one alert
//                       per story (dup-fold.js Latest), never while it sits behind the wide-net row, held or skipped;
//   <pipeline>_foryou   an item alerts when a grade first puts it in that tab's For You (60+, with the owner's labels as
//                       the feed applies them).
// Freshness (decided here, documented in README "Phone alerts"): an item alerts only when it was first seen within
// PUSH_FRESH_HOURS of now and, when it has a published date, within PUSH_MAX_LAG_HOURS of that date (first-poll backfills
// and late finds never alert). These are delivery.js LEAD_FRESH_HOURS and LEAD_MAX_LAG_HOURS (a test keeps them equal).
// An undated item alerts on Latest only within PUSH_UNDATED_LATEST_MINUTES of first sight; on For You as delivery.js
// (undated allowed within PUSH_FRESH_HOURS).
import { linkText, shortName, FOR_YOU_MIN } from "./portal-feed.js";
import { decoded } from "./portal-html.js";

// The categories, their defaults and a device's choices live in push-routes.js (the brief's import closure already holds
// it, and the routes need them); re-exported here for push.js and the tests.
import { CATEGORIES, CATEGORY_KEYS, SHOW_SCORE, PREF_KEYS, PUSH_DEFAULTS, categoryOf, prefsOf, prefsBooleans } from "./push-routes.js";
export { CATEGORIES, CATEGORY_KEYS, SHOW_SCORE, PREF_KEYS, PUSH_DEFAULTS, categoryOf, prefsOf, prefsBooleans };

export const PUSH_FRESH_HOURS = 72;
export const PUSH_MAX_LAG_HOURS = 72;
export const PUSH_UNDATED_LATEST_MINUTES = 60;
// Runaway guards only: none binds in normal flow, and anything they hold is counted in GET /v1/ops.
export const PUSH_DEVICE_DAILY_GUARD = 2000;    // sends a device per UTC day; over it, held (never sent) and counted
export const PUSH_SENDS_PER_RUN = 100;          // send attempts a run; the rest wait for the next run (deferred, never dropped)
// A grade-submit run works after its response (ctx.waitUntil): it starts no new send after this long or this many sends,
// and leaves the rest to the next run (deferred, never dropped).
export const PUSH_GRADED_BUDGET_MS = 15_000;
export const PUSH_GRADED_SENDS = 25;
// An arrival stage (index.js ARRIVALS) runs inside a tick, before the stages after it (the minute tick's aux ingest,
// fresh read and grader fire; the full tick's Lead delivery): the same kind of limits, shorter, so a slow push service
// never holds the tick up. The sweep that ends the same tick sends the rest (deferred, never dropped).
export const PUSH_ARRIVALS_BUDGET_MS = 10_000;
export const PUSH_ARRIVALS_SENDS = 25;
// An alert not finished this long after it was decided (push off meanwhile, or no run) is never sent: it ends 'sent' when
// a device already got it, else 'stale'. Retries take about 21 minutes (RETRY_MINUTES), so this never binds otherwise.
export const PUSH_SEND_MAX_MINUTES = 120;
export const PUSH_IDS_PER_CALL = 100;           // candidate ids a feed call per category; the rest wait for the next run
export const PUSH_WATCH_MINUTES = 30;           // a candidate whose feed read keeps failing is retried this long
export const PUSH_RESUME_MINUTES = 180;         // a gap longer than this (push off, or no run) starts again from now
export const RETRY_MINUTES = [1, 5, 15];
export const MAX_ATTEMPTS = 3;
export const PAYLOAD_MAX_BYTES = 512;
const NAME_CLIP = 40;
const BODY_CLIP = 140;
const HOUR = 3_600_000;
const MIN = 60_000;
export { FOR_YOU_MIN };

// freshFor(mode, card, now) -> whether a card may alert now (see the header).
export function freshFor(mode, row, now) {
  const seen = Date.parse(row?.first_seen || "");
  if (!Number.isFinite(seen) || seen < now - PUSH_FRESH_HOURS * HOUR) return false;
  const pub = Date.parse(row?.published || "");
  if (Number.isFinite(pub)) return seen - pub <= PUSH_MAX_LAG_HOURS * HOUR;
  return mode === "foryou" ? true : seen >= now - PUSH_UNDATED_LATEST_MINUTES * MIN;
}

const clip = (s, n) => {
  const v = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
  return v.length > n ? `${v.slice(0, n - 1).trimEnd()}…` : v;
};
const BAND_WORD = { lead: "Lead", digest: "Digest", borderline: "Borderline", reject: "Reject" };

// The name an alert shows: the ticker the card is shown for (coverage) or the aux name without its peer-note tags.
export function alertName(pipeline, card) {
  const n = pipeline === "aux" ? shortName(card || {}) : String(card?.grade_ticker || card?.ticker || "");
  return clip(n, NAME_CLIP) || (pipeline === "aux" ? "Auxiliary" : "Coverage");
}

// alertPayload(categoryKey, card, { score }) -> { v: 2, title, body, url, tag, renotify } at most 512 bytes of JSON.
// Latest: "<name> · New". For You: "<name> · For You · <Band>" (the band word; the card's band already reads an
// undated Lead as Digest), or with score: true "<name> · <score> <Band>". Body: the holding card's text, else the
// grader's headline and tag, else the title. Tapping opens the item's page; the tag (c<id> or a<id>) lets a later For You
// alert replace the same item's Latest notification.
export function alertPayload(categoryKey, card, { score = false } = {}) {
  const cat = categoryOf(categoryKey);
  if (!cat || !card) return null;
  const id = Number(card.item_id);
  const aux = cat.pipeline === "aux";
  const name = alertName(cat.pipeline, card);
  const band = BAND_WORD[card.band] || "";
  const sc = Number.isFinite(Number(card.score)) && card.score !== null ? Math.round(Number(card.score)) : null;
  const title = cat.mode === "latest" ? `${name} · New`
    : score && sc !== null ? `${name} · ${sc}${band ? ` ${band}` : ""}` : `${name} · For You${band ? ` · ${band}` : ""}`;
  let body = clip(card.holding_title || decoded(linkText(card)) || "", BODY_CLIP);
  const make = () => ({ v: 2, title, body, url: `/p/item?kind=${aux ? "aux" : "coverage"}&id=${id}`, tag: `${aux ? "a" : "c"}${id}`, renotify: true });
  while (new TextEncoder().encode(JSON.stringify(make())).length > PAYLOAD_MAX_BYTES && body) body = clip(body, Math.floor(body.length * 0.8));
  return make();
}
// The raw topic of an item's alert ("c12", "a12"); the Topic header carries it encoded (webpush.js pushTopic).
export const topicOf = (categoryKey, itemId) => `${categoryOf(categoryKey)?.pipeline === "aux" ? "a" : "c"}${Number(itemId)}`;

// The other items of a card's story: the copies folded under it (dups) and, for a duplicate shown alone, its original.
export function storyIds(card) {
  const out = new Set();
  for (const x of Array.isArray(card?.dups?.items) ? card.dups.items : []) {
    const n = Number(x?.item_id);
    if (Number.isSafeInteger(n) && n > 0) out.add(n);
  }
  if (card?.stored_band === "duplicate") {
    const n = Number(card.dup_of);
    if (Number.isSafeInteger(n) && n > 0) out.add(n);
  }
  out.delete(Number(card?.item_id));
  return [...out];
}

