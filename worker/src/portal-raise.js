// Raise-first tuning (grade ledger, lane C) on portal Today (/p/today): a raised card
// moves to the section of its placed band (High: Leads; Medium, Too low: Digest) with
// the badge "raised by you"; its score and band text stay the grader's. A raised Reject
// shows without ?rejects=1, and a card raised inside the range but first seen before it
// is added to its placed section. Raised cards do not use the card cap. Nothing is
// hidden or lowered: every card the page showed before is still shown, in the same
// order within its section.
// Reads: one statement (T4, raisedSql), bound like T1 (?1 range start, ?2 range end),
// with the same columns as T1 so portal-html.js itemCard renders its rows.
// GL-C3, the near-miss strip ("Just below your line", just above Elsewhere): unlabelled
// cards graded 40-69, first seen in the 14 days before the range (near-miss.js shelfSql),
// newest first, up to SHELF_CAP compact cards with one Raise button (a Medium label through
// /p/api/feedback and the shell's existing submit handler). One more statement, none on a
// 14-day range or with NEAR_MISS=off; a failure draws no strip. It adds a section and
// changes nothing else on the page.
// GL-C5, RAISE_LIFT=on only (lift.js; the caller passes the lift, else null and nothing here
// changes): an unlabelled card the lift takes into a higher band moves to that section, out of
// the card cap like a raised card; every lifted card carries "lifted by your tuning +N". The
// strip keeps every card and only adds that badge.
// Owner grades (OWNER_GRADES=on, the caller passes owner: true; RAISE_OWN_CARD not off): a card whose latest label
// carries an owner grade of 30 or more is placed at max(its score plus the lift it would have unlabelled, its label's
// rank, the grade), in that score's section (never lower than its own), with "raised by you" when its section changed.
// No import reaches tuning.js, index.js or auxiliary.js (the portal import rule, S18).
import { RAISE_RANK, OWNER_PLACE_MIN, placedBand, raiseWarnOnce } from "./raise.js";
import { HELD_SQL, universeSql } from "./lib.js";
import { html, safeHref, safeReturn, tickerHref } from "./portal-html.js";
import { fmtAge } from "./et.js";
import { nearMissOn, shelfSql, shelfFrom, NEAR_MAX } from "./near-miss.js";
import { cardLift, liftedBand } from "./lift.js";

// At most this many cards raised in the range but first seen before it; T4 reads one more,
// so a full answer says "more raised cards may exist".
export const RAISED_EXTRA_CAP = 50;

// T4: cards whose latest label (on the shown grade's ticker) is a raise made in the range.
// owner (OWNER_GRADES=on only): that label row's owner grade too.
// shown: the SQL id of the grade each item shows (portal-today.js cardsSql; a segment view's own grade).
export function raisedSql(tickers, muted, { owner = false, shown = "i.grade_id" } = {}) {
  const mute = typeof muted === "string" && muted ? `AND i.source_key NOT IN ${muted}` : "";
  return `SELECT /* gl-c */ i.id, i.ticker, i.title, i.url, i.source_key, i.role, i.state, i.nm_first_seen, i.published,
       g.ticker AS grade_ticker, g.score,
       CASE WHEN g.band = 'lead' AND i.published IS NULL THEN 'digest' ELSE g.band END AS band,
       g.why, g.note_hook, g.event_type, g.read_source, f.label AS label, f.created_at AS raised_at${owner ? ", f.owner_score AS owner_score" : ""}
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = ${shown}
 WHERE f.created_at >= ?1 AND f.created_at < ?2 AND f.label IN ('high','medium','too_low')
   AND f.ticker = COALESCE(g.ticker, i.ticker)
   AND f.id = (SELECT MAX(x.id) FROM feedback x WHERE x.item_id = f.item_id AND x.ticker = f.ticker)
   AND i.state != 'skipped' AND NOT ${HELD_SQL("i.")}
   AND (g.band IS NULL OR g.band != 'duplicate')
   AND COALESCE(g.ticker, i.ticker) IN ${universeSql(tickers)}
   ${mute}
 ORDER BY f.id DESC LIMIT ${RAISED_EXTRA_CAP + 1}`;
}

const rankOf = (label) => (typeof label === "string" && Object.hasOwn(RAISE_RANK, label) ? RAISE_RANK[label] : null);
// Placement score: max(score, rank) for a raise label (an ungraded card: the rank), else the score.
const placeScore = (r) => {
  const rank = rankOf(r.label);
  const s = r.score === null || r.score === undefined ? null : Number(r.score);
  return rank === null ? s : Math.max(s ?? rank, rank);
};
// a sorts before b: higher placement score, then higher id.
const ahead = (a, b, key = placeScore) => {
  const ka = key(a) ?? -Infinity, kb = key(b) ?? -Infinity;
  return ka !== kb ? ka > kb : Number(a.id) > Number(b.id);
};
// Inserts the moved cards into a section without reordering its own cards.
function merge(list, add, key = placeScore) {
  const out = [];
  let j = 0;
  for (const r of list) {
    while (j < add.length && ahead(add[j], r, key)) out.push(add[j++]);
    out.push(r);
  }
  while (j < add.length) out.push(add[j++]);
  return out;
}
function bySection(cards, rowBand) {
  const sections = {};
  for (const r of cards) (sections[rowBand(r)] ||= []).push(r);
  return sections;
}

// placeToday(rows, raisedRows, { on, rowBand, splitRows, limit, lift }) -> { split, sections, moved, lifted, more_raised, extraOf }
//   rows: T1's rows; raisedRows: T4's rows (empty when T4 failed: the range's own cards,
//   which carry their labels, are still regrouped). split: portal-today.js splitRows of
//   the cards that did not move (the reject count and list, the cap), with hitLimit from
//   T1's own length. sections: band -> cards in order. moved: how many cards a raise moved.
//   lift (GL-C5, lift.js loadLift; null unless RAISE_LIFT=on): an unlabelled card of the
//   range whose lifted score reaches a higher band moves there (lifted: how many did).
//   on false and no lift: exactly today's result.
//   owner (OWNER_GRADES=on): with on, a card graded 30+ by the owner is placed by ownerPlaced (never lower).
export function placeToday(rows, raisedRows, { on, rowBand, splitRows, limit, lift = null, owner = false }) {
  if (!on && !lift) {
    const split = splitRows(rows);
    return { split, sections: bySection(split.cards, rowBand), moved: 0, lifted: 0, more_raised: false, extraOf: () => ({}) };
  }
  const seen = new Set(rows.map((r) => r.id));
  const extra = [];
  for (const r of on ? raisedRows || [] : []) {
    if (extra.length >= RAISED_EXTRA_CAP) break;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    extra.push(r);
  }
  // Owner grades: the placed score of a card graded 30+ (null for every other card, and with owner or on false).
  const ownerOf = owner && on ? (r) => ownerPlaced(r, lift) : () => null;
  const raisedTo = (r) => {
    if (!on) return rowBand(r);
    const p = ownerOf(r);
    return p === null ? placedBand(rowBand(r), r.label) : liftedBand(placedBand(rowBand(r), r.label), p);
  };
  const moved = [...rows, ...extra].filter((r) => raisedTo(r) !== rowBand(r));
  const raisedIds = new Set(moved.map((r) => r.id));
  // GL-C5: the lift of each unlabelled card of the range (a labelled card is never lifted).
  const lifts = new Map();
  if (lift) {
    for (const r of rows) {
      const a = cardLift({ pipeline: "coverage", label: r.label, score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker }, lift);
      if (a > 0) lifts.set(r.id, a);
    }
  }
  const liftedTo = (r) => (lifts.has(r.id) ? liftedBand(rowBand(r), Number(r.score) + lifts.get(r.id)) : rowBand(r));
  const liftMoved = rows.filter((r) => !raisedIds.has(r.id) && liftedTo(r) !== rowBand(r));
  const all = liftMoved.length ? [...moved, ...liftMoved] : moved;
  const movedIds = new Set(all.map((r) => r.id));
  const split = splitRows(rows.filter((r) => !movedIds.has(r.id)));
  split.hitLimit = rows.length >= limit;
  const sections = bySection(split.cards, rowBand);
  const target = (r) => (raisedIds.has(r.id) ? raisedTo(r) : liftedTo(r));
  // A card the lift moved sorts by its lifted score, a card an owner grade placed by that placed score; every other card by placeScore.
  const key = (r) => (lifts.has(r.id) && movedIds.has(r.id) ? Number(r.score) + lifts.get(r.id) : ownerOf(r) ?? placeScore(r));
  const add = {};
  for (const r of all) (add[target(r)] ||= []).push(r);
  for (const [band, list] of Object.entries(add)) {
    list.sort((a, b) => (ahead(a, b, key) ? -1 : ahead(b, a, key) ? 1 : 0));
    sections[band] = merge(sections[band] || [], list, key);
  }
  const badge = { badges: ["raised by you"] };
  return {
    split, sections, moved: moved.length, lifted: liftMoved.length, more_raised: on && (raisedRows || []).length > RAISED_EXTRA_CAP,
    extraOf: (r) => (raisedIds.has(r.id) ? badge : lifts.has(r.id) ? { badges: [liftBadge(lifts.get(r.id))] } : {}),
  };
}
const liftBadge = (n) => `lifted by your tuning +${n}`;

// ownerPlaced(row, lift) -> the placed score of a card whose latest label carries an owner grade of
// OWNER_PLACE_MIN or more: max(score + the lift it would have unlabelled, its label's rank, the grade),
// the score term dropped when the card has no score; null for every other card.
export function ownerPlaced(r, lift) {
  const o = r?.owner_score === null || r?.owner_score === undefined ? null : Number(r.owner_score);
  if (o === null || !Number.isFinite(o) || o < OWNER_PLACE_MIN) return null;
  const s = r.score === null || r.score === undefined ? null : Number(r.score);
  const terms = [o, rankOf(r.label) ?? -Infinity];
  if (s !== null) terms.push(s + cardLift({ pipeline: "coverage", label: null, score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker }, lift));
  return Math.max(...terms);
}

// --- GL-C3: the near-miss strip ---------------------------------------------------------------
export const SHELF_CAP = 12;

// shelfRows(db, env, { tickers, muted, now, from }) -> null, or a promise of up to
// SHELF_CAP + 1 rows (null when the statement fails). null without a D1 call when
// NEAR_MISS=off or when the range starts at or before the strip's window (14 days back).
// The statement is prepared in a microtask, so it comes after the statements prepared
// before it in the same Promise.all.
export function shelfRows(db, env, { tickers, muted, now, from }) {
  const start = shelfFrom(now);
  if (!nearMissOn(env) || typeof from !== "string" || !(start < from)) return null;
  return Promise.resolve()
    .then(() => db.prepare(shelfSql(tickers, muted)).bind(start, from, NEAR_MAX, SHELF_CAP + 1).all())
    .then((r) => r?.results || [])
    .catch((e) => { raiseWarnOnce("shelf", e); return null; });
}

// One compact card: the grader's ticker, score, band and event, the title, why, source
// and age, and one Raise button (label medium on the shown grade's ticker).
export function shelfCard(row, { now = Date.now(), returnTo = "/p/today", lifted = 0 } = {}) {
  const n = Number(row.item_id ?? row.id);
  const itemId = Number.isInteger(n) ? n : "";
  const t = row.grade_ticker || row.ticker || "";
  const tHref = tickerHref(t);
  const href = safeHref(row.url);
  const title = row.title || row.headline || "(untitled)";
  const seen = Date.parse(row.first_seen || row.nm_first_seen || "");
  const meta = [row.source_key || "", Number.isFinite(seen) ? `${fmtAge(now - seen)} ago` : ""].filter((x) => typeof x === "string" && x !== "");
  return html`<article class="card near" id="n${itemId}">
<div class="top">${tHref ? html`<a class="tk" href="${tHref}">${t}</a>` : html`<span class="tk">${t}</span>`}${
  row.score === null || row.score === undefined ? "" : html`<span class="score">${row.score}</span>`}${
  row.band ? html`<span class="band">${row.band}</span>` : ""}${row.event_type ? html`<span class="ev">${row.event_type}</span>` : ""}${
  lifted > 0 ? html`<span class="badge">${liftBadge(lifted)}</span>` : ""}</div>
<h3>${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}</h3>
${row.why ? html`<p class="why">${row.why}</p>` : ""}
<p class="meta">${meta.join(" · ")}</p>
<form class="lbl" method="post" action="/p/api/feedback" data-endpoint="/p/api/feedback" data-item="${itemId}" data-ticker="${t}">
<button type="submit" class="nodefault" disabled hidden tabindex="-1" aria-hidden="true"></button>
<input type="hidden" name="item_id" value="${itemId}"><input type="hidden" name="ticker" value="${t}">
<input type="hidden" name="return" value="${safeReturn(returnTo)}"><input type="hidden" name="note" value="">
<div class="btns"><button type="submit" name="label" value="medium">Raise</button></div>
<p class="status" aria-live="polite"></p>
</form></article>`;
}

// shelfStrip(rows, { now, returnTo, more: { href, text }, lift }) -> markup, or "" with no rows.
// It starts with a newline and sits on the template line before <h2>Elsewhere</h2>, so
// removing it leaves the page as it was. A row beyond SHELF_CAP prints the "more" line.
// lift (GL-C5, null unless RAISE_LIFT=on): the same cards, a lifted one with its badge.
export function shelfStrip(rows, { now = Date.now(), returnTo = "/p/today", more = null, lift = null } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return "";
  const lifted = (r) => (lift ? cardLift({ pipeline: "coverage", score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker }, lift) : 0);
  const cards = list.slice(0, SHELF_CAP).map((r) => shelfCard(r, { now, returnTo, lifted: lifted(r) }));
  const moreLine = list.length > SHELF_CAP && more && typeof more.href === "string"
    ? html`
<p class="meta">More below your line: <a href="${more.href}">${more.text}</a></p>` : "";
  return html`
<h2>Just below your line</h2>
<p class="meta">Graded 40-69 in the last 14 days, not labelled, older than this range. Newest first.</p>
${cards}${moreLine}`;
}
