// Latest's wide-net collapse (owner, 2026-12-04; switch WIDE_COLLAPSE, view-switches.js, on unless "off"). Read time
// only: nothing is written, graded, hidden from Search or the item page, or deleted.
// The portal's Latest tabs (portal-feed.js) ask GET /v1/feed and /v1/aux/feed for one of two answers:
//   wide=split  the Latest list without the low wide-net rows (row by row in the base statement, so pages stay full and the
//               cursor is unchanged), plus wide_count: how many of them were first seen in the last WIDE_COUNT_HOURS
//               (low: graded under WIDE_LOW_BELOW, awaiting: not graded yet). The count is one more statement, read only on
//               the first page (no before_id), fail-open (no wide_count key when it fails).
//   wide=low    only those rows, newest first, with the same cards, copies and paging as Latest.
// A low wide-net row: a wide-net source (records.js isWideNetSource, the feeds' WIDE_LIST) whose current grade has a
// score under WIDE_LOW_BELOW or the band reject, or that has no grade yet, and that the owner never acted on (any feedback
// or aux_feedback row on the item: a label, a grade, High, a raise, a note). A duplicate grade (score NULL) is never low:
// a copy stays folded under its story's card, or its own card, as Latest shows it today. A wide-net row folded as a copy
// under another card (dup-fold.js Latest) stays under that card. On the Latest fold, a low card with a copy under it that
// is not itself low (a wide-net copy graded 40+, a regular source's copy; dup-fold.js latestKeepSql) stays on Latest, so
// that copy does too.
// Honoured only on the portal's plain Latest query (wideAsked: order=newest and fold=latest, with limit, before_id and
// wide, nothing else; whether DUP_FOLD honours the fold or not);
// every other request (the app's, For You, Search, the item page, Today, Company, the brief, the grader's) never sends
// wide=, so its statements and answer are today's. Pure: no import, no statement.
export const WIDE_LOW_BELOW = 40;
export const WIDE_COUNT_HOURS = 24;
export const WIDE_MODES = ["split", "low"];
const KEYS = new Set(["order", "limit", "before_id", "fold", "wide"]);

// "split", "low" or null (q: URLSearchParams).
export function wideAsked(q) {
  const w = q.getAll("wide");
  if (w.length !== 1 || !WIDE_MODES.includes(w[0]) || q.get("order") !== "newest" || q.get("fold") !== "latest") return null;
  return [...q.keys()].every((k) => KEYS.has(k)) ? w[0] : null;
}

// The group's test by source and grade alone, over item alias i and its current grade g: a wide-net source (wide: the
// wide-net keys as an SQL list, records.js wideNetListSql) whose current grade has a score under WIDE_LOW_BELOW or the band
// reject, or that has no grade yet. Never NULL: a duplicate's NULL score reads as not low.
export function wideGradeLowSql({ wide, i = "i", g = "g" } = {}) {
  return `(${i}.source_key IN ${wide} AND (${g}.id IS NULL OR (${g}.score < ${WIDE_LOW_BELOW}) IS 1 OR ${g}.band IS 'reject'))`;
}

// The low wide-net test as an SQL expression over item alias i and its current grade g: wideGradeLowSql, and the owner
// never acted on the row (read on idx_feedback_item / aux_feedback_item), and, on the Latest fold, keep does not hold:
// keep (dup-fold.js latestKeepSql, or null) is true when a row folded under the card is not itself in the group (a
// wide-net copy graded 40+, a regular source's copy), so the card stays on Latest with that copy under it. Never NULL, so
// NOT of it keeps every other row: source_key is NOT NULL in both tables.
export function wideLowSql({ pipeline = "coverage", wide, i = "i", g = "g", keep = null } = {}) {
  const fb = pipeline === "aux" ? "aux_feedback" : "feedback";
  return `(${wideGradeLowSql({ wide, i, g })}
      AND NOT EXISTS (SELECT 1 FROM ${fb} fw WHERE fw.item_id = ${i}.id)${keep ? `
      AND NOT ${keep}` : ""})`;
}

// The first page's count: the low rows of the wide=low view first seen since ?LAST (the caller binds it last). with: the
// statement's WITH clause ("" for none); from: the feed's FROM with its grade join; where: the wide=low view's WHERE terms
// without paging (the feed's own, the Latest card test included). The window reads the first-seen index.
export function wideCountSql({ with: w = "", from, where }) {
  return `${w}SELECT COUNT(*) AS n, COALESCE(SUM(g.id IS NULL), 0) AS awaiting
    FROM ${from}
    WHERE ${[...where, "i.nm_first_seen >= ?"].join(" AND ")}`;
}

// The count row as the answer's wide_count, or null.
export function wideCountOf(rows) {
  const r = Array.isArray(rows) ? rows[0] : null;
  if (!r) return null;
  const n = Number(r.n), awaiting = Number(r.awaiting);
  if (!Number.isInteger(n) || !Number.isInteger(awaiting) || awaiting > n || awaiting < 0) return null;
  return { low: n - awaiting, awaiting, hours: WIDE_COUNT_HOURS };
}
