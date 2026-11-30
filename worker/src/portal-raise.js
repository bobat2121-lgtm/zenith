// Raise-first tuning (grade ledger, lane C) on portal Today (/p/today): a raised card
// moves to the section of its placed band (High: Leads; Medium, Too low: Digest) with
// the badge "raised by you"; its score and band text stay the grader's. A raised Reject
// shows without ?rejects=1, and a card raised inside the range but first seen before it
// is added to its placed section. Raised cards do not use the card cap. Nothing is
// hidden or lowered: every card the page showed before is still shown, in the same
// order within its section.
// Reads: one statement (T4, raisedSql), bound like T1 (?1 range start, ?2 range end),
// with the same columns as T1 so portal-html.js itemCard renders its rows.
// Imports raise.js and lib.js only (the portal import rule, S18).
import { RAISE_RANK, placedBand } from "./raise.js";
import { HELD_SQL, universeSql } from "./lib.js";

// At most this many cards raised in the range but first seen before it; T4 reads one more,
// so a full answer says "more raised cards may exist".
export const RAISED_EXTRA_CAP = 50;

// T4: cards whose latest label (on the shown grade's ticker) is a raise made in the range.
export function raisedSql(tickers, muted) {
  const mute = typeof muted === "string" && muted ? `AND i.source_key NOT IN ${muted}` : "";
  return `SELECT /* gl-c */ i.id, i.ticker, i.title, i.url, i.source_key, i.role, i.state, i.nm_first_seen, i.published,
       g.ticker AS grade_ticker, g.score,
       CASE WHEN g.band = 'lead' AND i.published IS NULL THEN 'digest' ELSE g.band END AS band,
       g.why, g.note_hook, g.event_type, g.read_source, f.label AS label, f.created_at AS raised_at
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = i.grade_id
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
const ahead = (a, b) => {
  const ka = placeScore(a) ?? -Infinity, kb = placeScore(b) ?? -Infinity;
  return ka !== kb ? ka > kb : Number(a.id) > Number(b.id);
};
// Inserts the moved cards into a section without reordering its own cards.
function merge(list, add) {
  const out = [];
  let j = 0;
  for (const r of list) {
    while (j < add.length && ahead(add[j], r)) out.push(add[j++]);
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

// placeToday(rows, raisedRows, { on, rowBand, splitRows, limit }) -> { split, sections, moved, more_raised, extraOf }
//   rows: T1's rows; raisedRows: T4's rows (empty when T4 failed: the range's own cards,
//   which carry their labels, are still regrouped). split: portal-today.js splitRows of
//   the cards that did not move (the reject count and list, the cap), with hitLimit from
//   T1's own length. sections: band -> cards in order. moved: how many cards moved.
//   on false: exactly today's result.
export function placeToday(rows, raisedRows, { on, rowBand, splitRows, limit }) {
  if (!on) {
    const split = splitRows(rows);
    return { split, sections: bySection(split.cards, rowBand), moved: 0, more_raised: false, extraOf: () => ({}) };
  }
  const seen = new Set(rows.map((r) => r.id));
  const extra = [];
  for (const r of raisedRows || []) {
    if (extra.length >= RAISED_EXTRA_CAP) break;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    extra.push(r);
  }
  const moved = [...rows, ...extra].filter((r) => placedBand(rowBand(r), r.label) !== rowBand(r));
  const movedIds = new Set(moved.map((r) => r.id));
  const split = splitRows(rows.filter((r) => !movedIds.has(r.id)));
  split.hitLimit = rows.length >= limit;
  const sections = bySection(split.cards, rowBand);
  const add = {};
  for (const r of moved) (add[placedBand(rowBand(r), r.label)] ||= []).push(r);
  for (const [band, list] of Object.entries(add)) {
    list.sort((a, b) => (ahead(a, b) ? -1 : ahead(b, a) ? 1 : 0));
    sections[band] = merge(sections[band] || [], list);
  }
  const badge = { badges: ["raised by you"] };
  return {
    split, sections, moved: moved.length, more_raised: (raisedRows || []).length > RAISED_EXTRA_CAP,
    extraOf: (r) => (movedIds.has(r.id) ? badge : {}),
  };
}
