// Duplicates under their original (switch DUP_FOLD, view-switches.js; on unless "off"). Read time
// only: nothing is written, and nothing a view shows today stops showing.
//   - Fold: a card that other rows were graded as duplicates of carries `dups` (how many, the newest
//     DUPS_SHOWN, whether there are more). A duplicate counts when its own row would show if it were
//     not a duplicate: the item's current grade, not skipped, not held, not from a muted source, and
//     (coverage) a covered name. One read per page (foldSql, loadFolds, foldOf).
//   - Guard: a duplicate whose original cannot carry it shows as its own card, flagged with one word
//     (dupGuardSql): bad_ref (no usable item id), missing (no such item), self, target_reject,
//     target_duplicate, target_hidden (the original is skipped, held, from a muted source or no
//     longer covered), target_wide (phase 5: the original is a wide-net copy and the duplicate is
//     not; the caller passes the wide-net keys). An ungraded original is valid: it shows as waiting. The feeds read these rows
//     in a second statement (guardRowsSql) merged outside their LIMIT (mergeGuardRows); the item
//     record and portal Today read the same guard text.
// Every read here is fail-open: on any error the caller gets null and shows what it showed before.
// Imports lib.js only (the portal import rule, S18).
import { HELD_SQL, isHttpUrl, universeSql } from "./lib.js";

export const DUPS_SHOWN = 5;
export const FOLD_CAP = 1000;
export const GUARD_ROWS_CAP = 200;
// The feeds' own hide of the duplicate band (index.js feed, auxiliary.js auxFeed).
export const DUP_HIDE_SQL = "(g.band IS NULL OR g.band != 'duplicate')";
const NO_MUTE = "(SELECT NULL WHERE 0)";
const mutedIn = (muted) => (typeof muted === "string" && muted ? muted : NO_MUTE);
const inUniverse = (universe) => (typeof universe === "string" && universe ? universe : NO_MUTE);

// Each guard word as a view says it.
export const DUP_CHECK_TEXT = {
  bad_ref: "its original is not a usable item id",
  missing: "its original is not stored",
  self: "it names itself as its original",
  target_reject: "its original is graded Reject",
  target_duplicate: "its original is itself a duplicate",
  target_hidden: "its original is not shown (skipped, held, muted or no longer covered)",
  target_wide: "its original is a wide-net copy",
};

const warned = new Set();
function warnOnce(tag, e) {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`duplicates: ${tag} unavailable`, String(e?.message || e).slice(0, 200));
}

// The guard (read time, flag only), an SQL expression: NULL for a grade that is not a duplicate, ''
// for a duplicate whose original can carry it, else the word. g: the duplicate's grade alias; d: its
// item's alias. universe: the covered tickers as SQL (lib.js universeSql), or tickers, a list; coverage only; muted: the
// muted-source subquery (tuning.js MUTED_SQL, passed in). wide (phase 5): the wide-net source keys as an SQL list
// (records.js wideNetListSql, passed in), or null/absent: then the text is today's. A duplicate of a wide-net copy
// that is not itself a wide-net row is target_wide: another source's row (a company's own release graded after a
// third-party copy) never folds under a wide-net card. Coverage dup_of is text: anything but
// digits with no leading zero is bad_ref, so a reference that cannot match an item id never hides. Only a
// duplicate as the grade writers store it (score NULL: the grades CHECK and the aux submit both require it)
// is judged; any other row keeps the hide it has today.
export function dupGuardSql({ pipeline = "coverage", g = "g", d = "d", universe, tickers, muted, wide } = {}) {
  const aux = pipeline === "aux";
  if (universe === undefined && Array.isArray(tickers)) universe = universeSql(tickers);
  const badRef = aux ? `${g}.dup_of IS NULL`
    : `${g}.dup_of IS NULL OR ${g}.dup_of = '' OR ${g}.dup_of GLOB '*[^0-9]*' OR ${g}.dup_of GLOB '0*'`;
  const hidden = [`t.state = 'skipped'`, HELD_SQL("t."), ...(aux ? [] : [`COALESCE(tg.ticker, t.ticker) NOT IN ${inUniverse(universe)}`]),
    `t.source_key IN ${mutedIn(muted)}`].join(" OR ");
  return `(CASE WHEN ${g}.band IS NOT 'duplicate' OR ${g}.score IS NOT NULL THEN NULL
     WHEN ${badRef} THEN 'bad_ref'
     ELSE COALESCE((SELECT CASE WHEN t.id = ${d}.id THEN 'self'
            WHEN tg.band = 'reject' THEN 'target_reject' WHEN tg.band = 'duplicate' THEN 'target_duplicate'
            WHEN ${hidden} THEN 'target_hidden'${typeof wide === "string" && wide ? `
            WHEN t.source_key IN ${wide} AND ${d}.source_key NOT IN ${wide} THEN 'target_wide'` : ""}
            ELSE '' END
          FROM ${aux ? "aux_items" : "items"} t LEFT JOIN ${aux ? "aux_grades" : "grades"} tg ON tg.id = t.grade_id
         WHERE t.id = ${aux ? `${g}.dup_of` : `CAST(${g}.dup_of AS INTEGER)`}), 'missing') END)`;
}

// A duplicate row a view would show if it were not a duplicate: its item's current grade, not
// skipped, not held, not from a muted source, and (coverage) a covered name.
export function shownDupSql({ pipeline = "coverage", g = "g", d = "d", universe, muted } = {}) {
  return [`${d}.grade_id = ${g}.id`, `${d}.state != 'skipped'`, `NOT ${HELD_SQL(`${d}.`)}`, `${d}.source_key NOT IN ${mutedIn(muted)}`,
    ...(pipeline === "aux" ? [] : [`COALESCE(${g}.ticker, ${d}.ticker) IN ${inUniverse(universe)}`])].join(" AND ");
}

// The fold read: every shown duplicate of the page's cards, ?1 = JSON array of the cards' item ids
// (coverage as strings: dup_of is text). Coverage plans on idx_grades_dup_of (`+g.band` keeps the
// band index out); aux reads aux_grades first (CROSS JOIN), then each item by its primary key.
export function foldSql({ pipeline = "coverage", universe, muted, wide } = {}) {
  const aux = pipeline === "aux";
  const guard = dupGuardSql({ pipeline, g: "g", d: "d", universe, muted, wide });
  return `SELECT g.dup_of AS of_id, d.id AS item_id, g.id AS grade_id, ${aux ? "COALESCE(g.entity, d.entity_name) AS entity" : "COALESCE(g.ticker, d.ticker) AS ticker"},
       d.source_key, d.title, d.url, d.nm_first_seen AS first_seen, NULLIF(${guard}, '') AS alone
  FROM ${aux ? "aux_grades g CROSS JOIN aux_items d" : "grades g JOIN items d"} ON d.id = g.item_id
 WHERE g.dup_of IN (SELECT value FROM json_each(?1)) AND +g.band = 'duplicate' AND ${shownDupSql({ pipeline, g: "g", d: "d", universe, muted })}
 ORDER BY g.dup_of, g.id DESC LIMIT ${FOLD_CAP + 1}`;
}

// Fold rows grouped by the original's id: { byId: Map(String(id) -> rows, newest first), cut } where
// cut says the read hit FOLD_CAP. A duplicate that names itself shows on its own (self), never under itself.
export function groupFolds(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map();
  for (const r of list.slice(0, FOLD_CAP)) {
    const k = String(r.of_id);
    if (k === String(r.item_id)) continue;
    if (!byId.has(k)) byId.set(k, []);
    byId.get(k).push(r);
  }
  return { byId, cut: list.length > FOLD_CAP };
}

// loadFolds(db, pipeline, ids, { universe, muted }) -> groupFolds of the page's cards, or null on any
// error (no fold keys). No statement for an empty page.
export async function loadFolds(db, pipeline, ids, { universe, muted, wide } = {}) {
  try {
    const list = [...new Set((ids || []).map(Number).filter(Number.isInteger))];
    if (!list.length) return { byId: new Map(), cut: false };
    const res = await db.prepare(foldSql({ pipeline, universe, muted, wide })).bind(JSON.stringify(pipeline === "aux" ? list : list.map(String))).all();
    return groupFolds(res?.results);
  } catch (e) {
    warnOnce(`${pipeline} fold`, e);
    return null;
  }
}

// The `dups` key of one card, or null when nothing folds under it.
export function foldOf(folds, itemId, pipeline = "coverage") {
  const list = folds?.byId?.get(String(itemId));
  if (!list?.length) return null;
  const aux = pipeline === "aux";
  return {
    n: list.length,
    items: list.slice(0, DUPS_SHOWN).map((r) => ({ item_id: r.item_id, grade_id: r.grade_id, ...(aux ? { entity: r.entity } : { ticker: r.ticker }),
      source_key: r.source_key, title: r.title, url: typeof r.url === "string" && isHttpUrl(r.url) ? r.url : null, first_seen: r.first_seen,
      alone: r.alone ?? null })),
    more: list.length > DUPS_SHOWN,
  };
}

// The duplicates a feed shows on their own: the feed's own select list, its grade join written as a
// condition (shown), its label join, and every other condition of its WHERE (paging included), for
// duplicate grades whose guard is not ''. Coverage plans on idx_grades_band_graded (band=?), then
// each item by its primary key; aux reads aux_grades first (no band index on it yet). One row past
// GUARD_ROWS_CAP is read, so the merge can tell when the cap cut the page.
export function guardRowsSql({ pipeline = "coverage", select, shown, joins = "", where = [], guard }) {
  const aux = pipeline === "aux";
  return `SELECT ${select}, NULLIF(${guard}, '') AS dup_check
    FROM ${aux ? "aux_grades g CROSS JOIN aux_items i" : "grades g INDEXED BY idx_grades_band_graded CROSS JOIN items i"} ON i.id = g.item_id
    ${joins}
    WHERE ${["g.band = 'duplicate'", shown, ...where, `NULLIF(${guard}, '') IS NOT NULL`].join(" AND ")}
    ORDER BY pinned DESC, ${aux ? "i.nm_rowid" : "i.id"} DESC LIMIT ${GUARD_ROWS_CAP + 1}`;
}

// Runs one statement; its rows, or null on any error.
export async function readRows(db, sql, binds, tag) {
  try {
    const res = await db.prepare(sql).bind(...binds).all();
    return res?.results || [];
  } catch (e) {
    warnOnce(tag, e);
    return null;
  }
}

// The aux feed's order key (nm_rowid) of the given items: a Map, or null on any error.
export async function auxOrderKeys(db, ids) {
  const rows = await readRows(db, "SELECT id, nm_rowid FROM aux_items WHERE id IN (SELECT value FROM json_each(?1))",
    [JSON.stringify([...new Set(ids)])], "aux order");
  return rows ? new Map(rows.map((r) => [Number(r.id), Number(r.nm_rowid)])) : null;
}

// Guard rows into a feed page in the feed's order (pinned first, then key, newest first): { items, cut }.
// A full page keeps only the guard rows that sort above its last row (the next page holds the rest); a
// short page keeps them all. A guard row whose item is already a base row (graded between the two
// reads) is dropped: the base row stays. extra: the guard read in its order, up to GUARD_ROWS_CAP + 1
// rows; the first GUARD_ROWS_CAP are used, and cut says the row past them would have been kept (more
// duplicates shown on their own belong on this page than it carries). The base rows keep their order and count.
export function mergeGuardRows(base, extra, { full, key }) {
  const above = (a, b) => (a.pinned !== b.pinned ? a.pinned > b.pinned : key(a) > key(b));
  const last = base[base.length - 1];
  const fits = (r) => !full || !last || above(r, last);
  const cut = extra.length > GUARD_ROWS_CAP && fits(extra[GUARD_ROWS_CAP]);
  const ids = new Set(base.map((r) => r.item_id));
  const keep = extra.slice(0, GUARD_ROWS_CAP).filter((r) => fits(r) && !ids.has(r.item_id));
  if (!keep.length) return { items: base, cut };
  const out = [];
  let j = 0;
  for (const r of base) {
    while (j < keep.length && above(keep[j], r)) out.push(keep[j++]);
    out.push(r);
  }
  while (j < keep.length) out.push(keep[j++]);
  return { items: out, cut };
}
