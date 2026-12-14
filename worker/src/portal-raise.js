// Raise-first tuning (grade ledger, lane C) on portal Today (/p/today): a raised card
// moves to the section of its placed band (High: Leads; Medium, Too low: Digest) with
// the badge "raised by you"; its score and band text stay the grader's. A raised Reject
// shows without ?rejects=1, and a card raised inside the range but first seen before it
// is added to its placed section. Raised cards do not use the card cap. Nothing is
// hidden or lowered: every card the page showed before is still shown, in the same
// order within its section.
// Reads: one statement (T4, raisedSql), bound like T1 (?1 range start, ?2 range end),
// with the same columns as T1 so portal-html.js itemCard renders its rows.
// The near-miss strip (GL-C3) is gone from Today (owner, 2026-12-02): its cards stay on Latest and the Company
// page, and GET /v1/near-miss (near-miss.js) still serves the app.
// GL-C5, RAISE_LIFT=on only (lift.js; the caller passes the lift, else null and nothing here
// changes): an unlabelled card the lift takes into a higher band moves to that section, out of
// the card cap like a raised card; every lifted card carries "lifted by your tuning +N".
// Owner grades (OWNER_GRADES=on, the caller passes owner: true; RAISE_OWN_CARD not off): a card whose latest label
// carries an owner grade of 30 or more is placed at max(its score plus the lift it would have unlabelled, its label's
// rank, the grade), in that score's section (never lower than its own), with "raised by you" when its section changed.
// No import reaches tuning.js, index.js or auxiliary.js (the portal import rule, S18).
import { OWNER_PLACE_MIN, RAISE_RANK, placedBand, labelRank } from "./raise.js";
import { HELD_SQL, universeSql } from "./lib.js";
import { cardLift, liftedBand } from "./lift.js";
import { andLive } from "./label-live.js"; // LABEL_REMOVE: a removed raise leaves "raised by you"

// At most this many cards raised in the range but first seen before it; T4 reads one more,
// so a full answer says "more raised cards may exist".
export const RAISED_EXTRA_CAP = 50;

// T4: cards whose latest label (on the shown grade's ticker) is a raise made in the range.
// owner (OWNER_GRADES=on only): that label row's owner grade too, and a Too high graded 70+ (grading direction: it
// replaced a High or a Medium, which T4 read, so it is read as they were; labelRank ranks it 90 or 70).
// shown: the SQL id of the grade each item shows (portal-today.js cardsSql; a segment view's own grade).
// live (LABEL_REMOVE on, the default): the label in force skips a removed label row.
export function raisedSql(tickers, muted, { owner = false, shown = "i.grade_id", live = true } = {}) {
  const mute = typeof muted === "string" && muted ? `AND i.source_key NOT IN ${muted}` : "";
  return `SELECT /* gl-c */ i.id, i.ticker, i.title, i.url, i.source_key, i.role, i.state, i.nm_first_seen, i.published,
       g.ticker AS grade_ticker, g.score,
       CASE WHEN g.band = 'lead' AND i.published IS NULL THEN 'digest' ELSE g.band END AS band,
       g.why, g.note_hook, g.event_type, g.read_source, f.label AS label, f.created_at AS raised_at${owner ? ", f.owner_score AS owner_score" : ""}
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = ${shown}
 WHERE f.created_at >= ?1 AND f.created_at < ?2 AND ${owner ? `(f.label IN ('high','medium','too_low') OR (f.label = 'too_high' AND f.owner_score >= ${RAISE_RANK.medium}))` : "f.label IN ('high','medium','too_low')"}
   AND f.ticker = COALESCE(g.ticker, i.ticker)
   AND f.id = (SELECT MAX(x.id) FROM feedback x WHERE x.item_id = f.item_id AND x.ticker = f.ticker${andLive(live, "x", "coverage")})
   AND i.state != 'skipped' AND NOT ${HELD_SQL("i.")}
   AND (g.band IS NULL OR g.band != 'duplicate')
   AND COALESCE(g.ticker, i.ticker) IN ${universeSql(tickers)}
   ${mute}
 ORDER BY f.id DESC LIMIT ${RAISED_EXTRA_CAP + 1}`;
}

// A row's rank (raise.js labelRank: a Too high / Too low carrying an owner grade ranks as the label it replaced).
const rankOf = (r) => labelRank(r.label, r.owner_score);
// Placement score: max(score, rank) for a raise label (an ungraded card: the rank), else the score.
const placeScore = (r) => {
  const rank = rankOf(r);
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
    return p === null ? placedBand(rowBand(r), r.label, r.owner_score) : liftedBand(placedBand(rowBand(r), r.label, r.owner_score), p);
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
  const terms = [o, rankOf(r) ?? -Infinity];
  if (s !== null) terms.push(s + cardLift({ pipeline: "coverage", label: null, score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker }, lift));
  return Math.max(...terms);
}
