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
// Latest (fold=latest, the portal's Latest tabs only): one card per story, its copies folded under it (latestParts,
// latestCardSql, latestRowsSql, latestFoldSql below). Every other request keeps today's text.
// Imports lib.js only (the portal import rule, S18).
import { HELD_SQL, isHttpUrl, universeSql, rivalDroppedSql, rivalOnCoverageSql } from "./lib.js";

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
  // Latest (fold=latest) only.
  target_scope: "its original is another name's card",
  target_earlier: "its story's card was first seen more than two days before it",
  kept: "it is the best source of its story: its copies fold under it",
  owner: "you labelled or graded it, so it is not folded",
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

// The `dups` key of one card, or null when nothing folds under it. latest (fold=latest): up to DUPS_SHOWN_LATEST
// lines, each with the row's role (coverage) or status (aux) and whether it is a wide-net row, so the portal names its
// source in plain words.
export function foldOf(folds, itemId, pipeline = "coverage", { latest = false } = {}) {
  const list = folds?.byId?.get(String(itemId));
  if (!list?.length) return null;
  const aux = pipeline === "aux";
  const shown = latest ? DUPS_SHOWN_LATEST : DUPS_SHOWN;
  return {
    n: list.length,
    items: list.slice(0, shown).map((r) => ({ item_id: r.item_id, grade_id: r.grade_id, ...(aux ? { entity: r.entity } : { ticker: r.ticker }),
      source_key: r.source_key, title: r.title, url: typeof r.url === "string" && isHttpUrl(r.url) ? r.url : null, first_seen: r.first_seen,
      alone: r.alone ?? null, ...(latest ? { ...(aux ? { status: r.status ?? null } : { role: r.role ?? null }), wide: Number(r.wide) === 1 } : {}) })),
    more: list.length > shown,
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
    ORDER BY pinned DESC, ${aux ? auxOrderSql("i") : "i.id DESC"} LIMIT ${GUARD_ROWS_CAP + 1}`;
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

// Where an aux row sits in the list, newest first: its nm_rowid (news-monitor's arrival order), or for an article added
// by hand, whose nm_rowid is negative, the highest one stored when it was added (order_rowid). Two rows can share a
// place, so every order on it breaks the tie by id, the later stored first. The text matches the aux_items_order index.
// While the database has no such column yet (migration 0061 not applied), nm_rowid alone, which is the same order.
let noColumnUntil = 0;
const NO_COLUMN_MS = 60_000; // then the column is tried again
export const auxPlaceSql = (t) => (Date.now() < noColumnUntil ? `${t}.nm_rowid` : `COALESCE(${t}.order_rowid, ${t}.nm_rowid)`);
// Whether statement sql failed only because that column is missing. True: statements built from now on do without it.
export function auxPlaceMissing(sql, e) {
  if (!sql.includes("order_rowid") || !/no such column: (?:\w+\.)?order_rowid\b/i.test(String(e?.message ?? e))) return false;
  noColumnUntil = Date.now() + NO_COLUMN_MS;
  return true;
}
export const auxOrderSql = (t) => `${auxPlaceSql(t)} DESC, ${t}.id DESC`;
// The rows after row b (three binds, each b's id). Not a row value: that form reads the whole index.
export const auxAfterSql = (t) => {
  const at = `(SELECT ${auxPlaceSql("b")} FROM aux_items b WHERE b.id = ?)`;
  return `(${auxPlaceSql(t)} <= ${at} AND (${auxPlaceSql(t)} < ${at} OR ${t}.id < ?))`;
};

// The aux feed's order key (auxPlaceSql) of the given items: a Map, or null on any error.
export async function auxOrderKeys(db, ids) {
  const rows = await readRows(db, `SELECT a.id, ${auxPlaceSql("a")} AS place FROM aux_items a WHERE a.id IN (SELECT value FROM json_each(?1))`,
    [JSON.stringify([...new Set(ids)])], "aux order");
  return rows ? new Map(rows.map((r) => [Number(r.id), Number(r.place)])) : null;
}

// Guard rows into a feed page in the feed's order (pinned first, then key, then item id, newest first): { items, cut }.
// A full page keeps only the guard rows that sort above its last row (the next page holds the rest); a
// short page keeps them all. A guard row whose item is already a base row (graded between the two
// reads) is dropped: the base row stays. extra: the guard read in its order, up to GUARD_ROWS_CAP + 1
// rows; the first GUARD_ROWS_CAP are used, and cut says the row past them would have been kept (more
// duplicates shown on their own belong on this page than it carries). The base rows keep their order and count.
export function mergeGuardRows(base, extra, { full, key }) {
  const above = (a, b) => (a.pinned !== b.pinned ? a.pinned > b.pinned : key(a) !== key(b) ? key(a) > key(b) : Number(a.item_id) > Number(b.item_id));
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

// --- Latest: one card per story (fold=latest) -----------------------------------------------------------------------
// The portal's Latest tabs (portal-feed.js) ask GET /v1/feed and /v1/aux/feed for fold=latest. It is honoured only on the
// plain Latest query (latestAsked: order=newest with limit, before_id and fold, nothing else) while DUP_FOLD is on; every
// other request, the app's included, keeps today's text and rows. Read time only: nothing is written.
// Copies of one story, exact signals only (never a similarity match, never across names):
//   S1  the grader's chain: a duplicate grade (band duplicate, score NULL, the item's current grade) names its original
//       in dup_of, followed up to three hops to the first row that is not a duplicate, its root. A bad reference, a
//       missing item, a loop or a longer chain stops the walk: the row keeps today's guard card.
//   S2  the collector's exact story key: two rows that are not duplicates, same story_key, same name (coverage the
//       ticker; aux the entity_key and the grade's entity, so wide-net rows, which share their source's entity_key, never
//       pair across the entities the grader gave them), first seen within LATEST_WINDOW_DAYS of each other, and for a
//       title key (t:) the same raw title (case and surrounding space aside: the key's normalised title drops letters
//       outside a-z).
// A story shows as one card, its head, chosen by source tier first (tier: a covered company's own lane, SEC or an
// official record, a counterparty's included (records.js isRecordSource) 0; other third party 1; wide net 2):
//   IK   a root with a direct duplicate from a better tier is headed by the best such duplicate (tier, first seen, id):
//        the company's own release the grader marked as a copy of an earlier wide-net copy heads its story;
//   S2K  else a row whose best S2 copy is better (tier, then the one higher on Latest: the kept card never sits below a
//        copy of the same tier), unbeaten itself and not taken by IK: that copy;
//   else the root itself (the grader's original).
// A duplicate folds under its root's head when the root is a card of Latest (not skipped, held, muted or out of the
// view; a Reject root is listed on Latest) with the same name (coverage the grade's ticker, aux the grade's entity), and
// the head was first seen at most LATEST_WINDOW_DAYS before it. Copies of an older story (target_earlier, whatever
// today's guard says) do not fold under that old card, which may sit past what the portal pages through: they show as
// one card near the top, named as a copy of an earlier card, the others folded under it (rep: of those first seen within
// LATEST_WINDOW_DAYS of the newest, the best tier, then the one higher on Latest). Every head is a card of Latest, so
// whatever folds is listed under a card, on whichever page that card sits. A row the owner acted on (any feedback or
// aux_feedback row: a label, a grade, High, a raise) never folds: it stays its own card, and its head lists it "also
// shown on its own".
export const DUPS_SHOWN_LATEST = 50;
export const LATEST_WINDOW_DAYS = 2;
const LATEST_KEYS = new Set(["order", "limit", "before_id", "fold"]);
// Whether a feed request asks for the Latest fold and is the plain Latest query (q: URLSearchParams). The portal's Latest
// also sends wide=split or wide=low (wide-collapse.js), which keeps it the plain Latest query; any other wide= does not.
const latestKey = (q, k) => LATEST_KEYS.has(k) || (k === "wide" && q.getAll("wide").length === 1 && ["split", "low"].includes(q.get("wide")));
export const latestAsked = (q) => q.get("fold") === "latest" && q.get("order") === "newest" && [...q.keys()].every((k) => latestKey(q, k));

// Terms joined by AND as a balanced tree: D1 refuses an expression tree deeper than 100 (SQLITE_MAX_EXPR_DEPTH), and a
// plain chain of N terms is N deep.
export const allOf = (terms) => (terms.length === 1 ? terms[0]
  : `(${allOf(terms.slice(0, terms.length >> 1))} AND ${allOf(terms.slice(terms.length >> 1))})`);

// The SQL pieces of the Latest fold, for one pipeline. Aliases: t/tg an item and its current grade; the pieces use
// t1-t3, o, og, o2, og2, ka, ka2, y, yg, z, zg, e1-e3, e1g-e3g, m, mg, mc and fo inside (decisions also r, rg, h, s, x,
// xg and the CTEs d1, d2, d2e, d3), and the statement-level CTEs adup (aux) and rk (coverage, with records), so callers
// pass other names. Every statement stays well under D1's expression depth (100; test/helpers/d1-limits.js enforces
// it): AND lists are balanced trees, and the decision is read in materialized CTEs, each the FROM of a statement of its
// own (the depth of nested subqueries adds up; a CTE's does not add to the statement that reads it).
// records (coverage): the covered lane's counterparty record keys, a list (records.js recordCounterpartyKeys), written
// once per statement as the CTE rk. A statement that uses latestCardSql starts with latestWithSql.
export function latestParts({ pipeline = "coverage", universe, muted, wide, records } = {}) {
  const aux = pipeline === "aux";
  const T = aux ? "aux_items" : "items", G = aux ? "aux_grades" : "grades";
  // Latest's order after pinned (the feeds' ORDER BY): orderOf the list, placeOf its terms for a row value (aux breaks a
  // shared place by id).
  const orderOf = (t) => (aux ? auxOrderSql(t) : `${t}.id DESC`);
  const placeOf = (t) => (aux ? `${auxPlaceSql(t)}, ${t}.id` : `${t}.id`);
  const W = typeof wide === "string" && wide ? wide : null;
  const R = !aux && Array.isArray(records) ? records.filter((k) => typeof k === "string" && k) : [];
  // Statement-level CTEs. adup (aux): every current duplicate grade (band duplicate, score NULL) as its original's id and
  // its item's, read once per statement (aux_grades has no dup_of index: a lookup per row would read the whole table).
  // rk (coverage): the counterparty record keys, written once rather than in every tier.
  const ctes = [...(aux ? [`adup AS MATERIALIZED (SELECT ag.dup_of AS rid, ai.id AS iid FROM aux_grades ag CROSS JOIN aux_items ai ON ai.id = ag.item_id
    WHERE ag.band = 'duplicate' AND ag.score IS NULL AND ag.dup_of IS NOT NULL AND ai.grade_id = ag.id)`] : []),
    ...(R.length ? [`rk(k) AS (VALUES ${R.map((k) => `('${k.replaceAll("'", "''")}')`).join(", ")})`] : [])];
  // A card of the plain Latest view, the duplicate hide aside (the feeds' own WHERE for that query).
  const shown = (t, tg) => allOf([`${t}.state != 'skipped'`, `NOT ${HELD_SQL(`${t}.`)}`, `${t}.source_key NOT IN ${mutedIn(muted)}`,
    ...(aux ? [`(${tg}.band IS NULL OR ${tg}.band != 'covered' OR ${rivalDroppedSql(t)})`, `NOT ${rivalOnCoverageSql(t)}`, `(${t}.coverage_subject = 0 OR ${t}.grade_id IS NOT NULL)`]
      : [`COALESCE(${tg}.ticker, ${t}.ticker) IN ${inUniverse(universe)}`])]);
  const scope = (t, tg) => (aux ? `COALESCE(${tg}.entity, ${t}.entity_name)` : `COALESCE(${tg}.ticker, ${t}.ticker)`);
  // Source tier. Coverage: a row with no role is the covered company's own lane (its newsroom, wire, SEC, records); a
  // counterparty's official record (rk) ranks with it, above a third party's article.
  const tier = (t) => {
    const w = W ? `WHEN ${t}.source_key IN ${W} THEN 2 ` : "";
    if (aux) return W ? `(CASE ${w}ELSE 0 END)` : "0";
    return `(CASE ${w}WHEN ${t}.role IS NULL OR ${t}.source_key GLOB 'edgar_*'${R.length ? ` OR ${t}.source_key IN rk` : ""} OR ${t}.url GLOB 'http*://sec.gov/*' OR ${t}.url GLOB 'http*://*.sec.gov/*' THEN 0 ELSE 1 END)`;
  };
  const owned = (t) => `EXISTS (SELECT 1 FROM ${aux ? "aux_feedback" : "feedback"} fo WHERE fo.item_id = ${t}.id)`;
  const validRef = (gg) => (aux ? `${gg}.dup_of IS NOT NULL` : `${gg}.dup_of GLOB '[1-9]*' AND ${gg}.dup_of NOT GLOB '*[^0-9]*'`);
  const ref = (gg) => (aux ? `${gg}.dup_of` : `CAST(${gg}.dup_of AS INTEGER)`);
  const asRef = (expr) => (aux ? expr : `CAST(${expr} AS TEXT)`);
  // S2: a before b: tier, then the one higher on Latest (a row value; any NULL reads as not before). Among rows of one
  // tier the kept card is never below its copy, so no page edge can hold the copy while its card is past it.
  const better = (a, b) => `((${tier(a)}, ${placeOf(b)}) < (${tier(b)}, ${placeOf(a)}))`;
  // IK: the best direct duplicate of root r from a better tier, first seen at most LATEST_WINDOW_DAYS before r, or NULL
  // (only a root below tier 0 can have one). Aux reads the duplicates from adup.
  const ik = (r, rg, s = "") => {
    if (aux && !W) return "NULL";
    const o = `o${s}`, og = `og${s}`, k = `ka${s}`;
    const terms = [shown(o, og), `${scope(o, og)} = ${scope(r, rg)}`, `${tier(o)} < ${tier(r)}`,
      `julianday(${o}.nm_first_seen) >= julianday(${r}.nm_first_seen) - ${LATEST_WINDOW_DAYS}`];
    const from = aux ? `adup ${k} CROSS JOIN ${T} ${o} ON ${o}.id = ${k}.iid LEFT JOIN ${G} ${og} ON ${og}.id = ${o}.grade_id
        WHERE ${allOf([`${k}.rid = ${r}.id`, ...terms])}`
      : `${G} ${og} CROSS JOIN ${T} ${o} ON ${o}.id = ${og}.item_id
        WHERE ${allOf([`${og}.dup_of = ${asRef(`${r}.id`)}`, `+${og}.band = 'duplicate'`, `${og}.score IS NULL`, `${o}.grade_id = ${og}.id`, ...terms])}`;
    return `(CASE WHEN ${tier(r)} > 0 THEN (SELECT ${o}.id FROM ${from}
        ORDER BY ${tier(o)}, ${o}.nm_first_seen, ${o}.id LIMIT 1) END)`;
  };
  // y is an S2 copy of x: both cards of Latest that are not duplicates. Read on the story_key index (aux: `+` keeps the
  // entity indexes out; a wide net's entity holds many rows; the grade's entity is compared as well).
  const cand = (x, xg, y, yg) => [`${y}.story_key = ${x}.story_key`, `${y}.id != ${x}.id`,
    ...(aux ? [`+${y}.entity_key = ${x}.entity_key`] : []), `${scope(y, yg)} = ${scope(x, xg)}`,
    `ABS(julianday(${y}.nm_first_seen) - julianday(${x}.nm_first_seen)) <= ${LATEST_WINDOW_DAYS}`,
    `(${x}.story_key NOT GLOB 't:*' OR lower(trim(${y}.title)) = lower(trim(${x}.title)))`,
    `${yg}.band IS NOT 'duplicate'`, shown(y, yg)];
  // S2K: x's best S2 copy when it is better than x, has no better copy of its own and is not taken by IK; else NULL.
  const s2k = (x, xg) => `(CASE WHEN ${x}.story_key IS NOT NULL THEN (SELECT CASE WHEN ${allOf([better("y", x),
        `NOT EXISTS (SELECT 1 FROM ${T} z LEFT JOIN ${G} zg ON zg.id = z.grade_id WHERE ${allOf([...cand("y", "yg", "z", "zg"), better("z", "y")])})`,
        `${ik("y", "yg", "2")} IS NULL`])} THEN y.id END
      FROM ${T} y LEFT JOIN ${G} yg ON yg.id = y.grade_id WHERE ${allOf(cand(x, xg, "y", "yg"))}
      ORDER BY ${tier("y")}, ${orderOf("y")} LIMIT 1) END)`;
  // The rows one to three current duplicate links (band duplicate, score NULL, the item's current grade) below root r:
  // the root walk read downwards, so a row listed here has r as its root. Coverage on idx_grades_dup_of, aux on adup.
  const below = (r) => {
    const from = [], where = [], out = [];
    let p = `${r}.id`;
    for (const n of [1, 2, 3]) {
      const e = `e${n}`;
      if (aux) {
        from.push(`adup ${e}`);
        where.push(`${e}.rid = ${p}`);
        p = `${e}.iid`;
      } else {
        from.push(`${G} ${e}g CROSS JOIN ${T} ${e} ON ${e}.id = ${e}g.item_id`);
        where.push(`${e}g.dup_of = ${asRef(p)}`, `+${e}g.band = 'duplicate'`, `${e}g.score IS NULL`, `${e}.grade_id = ${e}g.id`);
        p = `${e}.id`;
      }
      out.push(`SELECT ${p} AS mid FROM ${from.join(" CROSS JOIN ")} WHERE ${allOf(where)}`);
    }
    return out.join(" UNION ALL ");
  };
  // rep: the one card of the copies of root r that are each target_earlier under head h (below r, cards of Latest with r's
  // name, first seen more than LATEST_WINDOW_DAYS after h): of those first seen within LATEST_WINDOW_DAYS of the newest of
  // them, the best tier, then the one higher on Latest. Read from the tables, never from the page, so every copy and
  // every page names the same card; the others fold under it.
  const rep = (r, rg, h) => `(SELECT m.id FROM (${below(r)}) mc CROSS JOIN ${T} m ON m.id = mc.mid LEFT JOIN ${G} mg ON mg.id = m.grade_id
      WHERE ${allOf([shown("m", "mg"), `${scope("m", "mg")} = ${scope(r, rg)}`,
        `NOT COALESCE(julianday(${h}.nm_first_seen) >= julianday(m.nm_first_seen) - ${LATEST_WINDOW_DAYS}, 0)`])}
      ORDER BY julianday(m.nm_first_seen) >= julianday(MAX(m.nm_first_seen) OVER ()) - ${LATEST_WINDOW_DAYS} DESC, ${tier("m")}, ${orderOf("m")} LIMIT 1)`;
  // The root of duplicate x: its dup_of followed through duplicate grades, at most three hops; NULL when the walk stops.
  const root = (x, xg) => {
    const lvl = (k, gg, seen) => {
      const t = `t${k}`, tg = `t${k}g`;
      const next = k < 3 ? `WHEN ${tg}.score IS NULL THEN ${lvl(k + 1, tg, [...seen, `${t}.id`])} ` : "";
      return `(SELECT CASE WHEN ${t}.id IN (${seen.join(", ")}) THEN NULL WHEN ${tg}.band IS NOT 'duplicate' THEN ${t}.id ${next}END
        FROM ${T} ${t} LEFT JOIN ${G} ${tg} ON ${tg}.id = ${t}.grade_id WHERE ${validRef(gg)} AND ${t}.id = ${ref(gg)})`;
    };
    return lvl(1, xg, [`${x}.id`]);
  };
  // The decision for each duplicate row whose item id a CTE `src(iid)` lists, as four materialized CTEs, each one
  // a statement's FROM of its own (D1's expression depth counts across nested subqueries, never across these):
  //   d1  today's word (tw) and the root (rid) of each row whose current grade is a duplicate, score NULL;
  //   d2  whether the root is a card of Latest, whether it has the row's name, and the story's head (hid: IK, S2K or
  //       the root);
  //   d2e k: the head's item id (an integer) when the row folds under it, else the word it shows with as its own card
  //       (text): kept (it heads its story), target_scope (its root is another name's card), target_earlier (the head
  //       was first seen more than LATEST_WINDOW_DAYS before it, whatever today's guard says), else today's word (the
  //       walk stopped, or the root is not on Latest; target_hidden when today's guard has none);
  //   d3  as d2e, but a target_earlier row other than its copies' card (rep) folds under that card: k its item id.
  // The word read and the fold read both use these, so a row left out of the list is the row listed under its head.
  const decisions = (src) => `d1 AS MATERIALIZED (SELECT x.id AS iid, ${dupGuardSql({ pipeline, g: "xg", d: "x", universe, muted, wide })} AS tw,
      ${root("x", "xg")} AS rid
    FROM ${src} s CROSS JOIN ${T} x ON x.id = s.iid LEFT JOIN ${G} xg ON xg.id = x.grade_id WHERE xg.band = 'duplicate' AND xg.score IS NULL),
d2 AS MATERIALIZED (SELECT d1.iid, d1.tw, d1.rid, ${shown("r", "rg")} AS rshown, ${scope("r", "rg")} = ${scope("x", "xg")} AS same,
      COALESCE(${ik("r", "rg")}, ${s2k("r", "rg")}, r.id) AS hid
    FROM d1 CROSS JOIN ${T} x ON x.id = d1.iid LEFT JOIN ${G} xg ON xg.id = x.grade_id LEFT JOIN ${T} r ON r.id = d1.rid LEFT JOIN ${G} rg ON rg.id = r.grade_id),
d2e AS MATERIALIZED (SELECT d2.iid, d2.rid, d2.hid, CASE WHEN d2.rid IS NULL OR COALESCE(d2.rshown, 0) = 0 THEN COALESCE(NULLIF(d2.tw, ''), 'target_hidden')
      WHEN COALESCE(d2.same, 0) = 0 THEN 'target_scope'
      WHEN d2.hid = d2.iid THEN 'kept'
      WHEN julianday(h.nm_first_seen) >= julianday(x.nm_first_seen) - ${LATEST_WINDOW_DAYS} THEN d2.hid
      ELSE 'target_earlier' END AS k
    FROM d2 CROSS JOIN ${T} x ON x.id = d2.iid LEFT JOIN ${T} h ON h.id = d2.hid),
d3 AS MATERIALIZED (SELECT d2e.iid, CASE WHEN d2e.k IS NOT 'target_earlier' THEN d2e.k
      ELSE COALESCE(NULLIF(${rep("r", "rg", "h")}, d2e.iid), 'target_earlier') END AS k
    FROM d2e LEFT JOIN ${T} r ON r.id = d2e.rid LEFT JOIN ${G} rg ON rg.id = r.grade_id LEFT JOIN ${T} h ON h.id = d2e.hid)`;
  return { aux, T, G, W, ctes, shown, scope, tier, owned, validRef, ref, asRef, ik, s2k, cand, below, root, decisions };
}

// Latest's wide-net collapse (wide-collapse.js): whether card x has a row that would fold under it and must stay on
// Latest, so x stays too: an S2 copy of x (the cand terms) that lowOf(y, yg) (an SQL test of the group by source and grade)
// does not hold for, or a card of Latest with x's name one to three duplicate hops below x (the root walk read downwards)
// from a source outside the wide net (a duplicate has no score, so only its source counts). Wider than the fold itself
// (such a copy may head elsewhere), so it only ever keeps a card on Latest. The copies on the story_key index, the hops
// on idx_grades_dup_of (aux: adup, so the statement starts with latestWithSql). Without the wide net: never ("0").
export function latestKeepSql({ x = "i", xg = "g", lowOf, ...o } = {}) {
  const L = latestParts(o);
  const { T, G, W } = L;
  if (!W || typeof lowOf !== "function") return "0";
  const copy = `EXISTS (SELECT 1 FROM ${T} wy LEFT JOIN ${G} wyg ON wyg.id = wy.grade_id
        WHERE ${allOf([...L.cand(x, xg, "wy", "wyg"), `NOT ${lowOf("wy", "wyg")}`])})`;
  const down = `EXISTS (SELECT 1 FROM (${L.below(x)}) wb CROSS JOIN ${T} wm ON wm.id = wb.mid LEFT JOIN ${G} wmg ON wmg.id = wm.grade_id
        WHERE ${allOf([L.shown("wm", "wmg"), `${L.scope("wm", "wmg")} = ${L.scope(x, xg)}`, `wm.source_key NOT IN ${W}`])})`;
  return `(${copy} OR ${down})`;
}

// The WITH clause a statement that uses latestCardSql starts with ("" when it needs none): adup (aux, with the wide
// net) and rk (coverage, with records).
export function latestWithSql(o = {}) {
  const L = latestParts(o);
  const need = L.aux && !L.W ? [] : L.ctes;
  return need.length ? `WITH ${need.join(",\n")}\n` : "";
}

// A row that is not a duplicate stays a card of Latest unless it folds (IK or S2K); a row the owner acted on always stays.
// x, xg: the feed's item and grade aliases. The feeds add it to their base WHERE, and start the statement with
// latestWithSql.
export function latestCardSql({ x = "i", xg = "g", ...o } = {}) {
  const L = latestParts(o);
  return `(${L.owned(x)} OR (${L.ik(x, xg)} IS NULL AND ${L.s2k(x, xg)} IS NULL))`;
}

// The duplicates a feed shows on their own on Latest (guardRowsSql's twin): the feed's select list, its label join and
// every other condition of its WHERE (paging included), for the duplicates that do not fold under their story's card.
// dup_check: decisions' word, or owner for a row that would fold but the owner acted on (it stays a card as well).
// Coverage reads the duplicates on idx_grades_band_graded (band=?), as the guard read does.
export function latestRowsSql({ pipeline = "coverage", select, joins = "", where = [], universe, muted, wide, records } = {}) {
  const L = latestParts({ pipeline, universe, muted, wide, records });
  const { T, G, aux } = L;
  return `WITH src(iid) AS (SELECT i.id FROM ${aux ? "aux_grades g CROSS JOIN aux_items i" : "grades g INDEXED BY idx_grades_band_graded CROSS JOIN items i"} ON i.id = g.item_id
    WHERE ${["g.band = 'duplicate'", "g.score IS NULL", "i.grade_id = g.id", ...where].join(" AND ")}),
${[...L.ctes, L.decisions("src")].join(",\n")}
SELECT ${select}, (CASE WHEN typeof(d3.k) != 'integer' THEN d3.k WHEN ${L.owned("i")} THEN 'owner' ELSE '' END) AS dup_check
  FROM d3 CROSS JOIN ${T} i ON i.id = d3.iid LEFT JOIN ${G} g ON g.id = i.grade_id
  ${joins}
 WHERE typeof(d3.k) != 'integer' OR ${L.owned("i")}
 ORDER BY pinned DESC, ${aux ? auxOrderSql("i") : "i.id DESC"} LIMIT ${GUARD_ROWS_CAP + 1}`;
}

// The Latest fold read: every row of Latest whose head is one of the page's cards, ?1 = JSON array of the cards' item
// ids (numbers). The rows to look at are the page's cards, the roots of its duplicate cards (the root walk's, so a copies
// card finds every copy of its story) and their dup_of targets and S2 copies, and everything up to three duplicate hops
// below those (coverage on idx_grades_dup_of, aux on adup, the copies on the story_key index). A row that is not a
// duplicate has its head by IK or S2K (the very text the feeds' WHERE uses), a duplicate by decisions (the very text the
// word read uses), so a row left out of the list is listed under its head.
// alone: 'owner' for a row the owner acted on (it is also its own card). wide: 1 for a wide-net row.
export function latestFoldSql(o = {}) {
  const L = latestParts(o);
  const { T, G, aux, W } = L;
  const down = (from) => (aux ? `SELECT id FROM ${from} UNION SELECT dg.iid FROM ${from} f CROSS JOIN adup dg ON dg.rid = f.id`
    : `SELECT id FROM ${from} UNION SELECT dg.item_id FROM ${G} dg WHERE dg.dup_of IN (SELECT ${L.asRef("id")} FROM ${from})`);
  return `WITH p(id) AS (SELECT value FROM json_each(?1)),
${L.ctes.map((c) => `${c},\n`).join("")}s0(id) AS (SELECT id FROM p
  UNION SELECT ${L.ref("cg")} FROM ${T} c JOIN ${G} cg ON cg.id = c.grade_id WHERE c.id IN (SELECT id FROM p) AND cg.band = 'duplicate' AND ${L.validRef("cg")}
  UNION SELECT ${L.root("c", "cg")} FROM ${T} c JOIN ${G} cg ON cg.id = c.grade_id WHERE c.id IN (SELECT id FROM p) AND cg.band = 'duplicate' AND cg.score IS NULL
  UNION SELECT y.id FROM ${T} c JOIN ${T} y ON y.story_key = c.story_key WHERE c.id IN (SELECT id FROM p) AND c.story_key IS NOT NULL),
s1(id) AS (${down("s0")}), s2(id) AS (${down("s1")}), s3(id) AS (${down("s2")}), src(iid) AS (SELECT id FROM s3),
${L.decisions("src")},
b AS MATERIALIZED (SELECT x.id AS iid, COALESCE(${L.ik("x", "xg")}, ${L.s2k("x", "xg")}) AS k
    FROM s3 CROSS JOIN ${T} x ON x.id = s3.id LEFT JOIN ${G} xg ON xg.id = x.grade_id WHERE xg.band IS NOT 'duplicate' AND ${L.shown("x", "xg")}),
heads(iid, k) AS (SELECT iid, k FROM b WHERE k IS NOT NULL UNION ALL SELECT iid, k FROM d3 WHERE typeof(k) = 'integer')
SELECT heads.k AS of_id, x.id AS item_id, xg.id AS grade_id,
    ${aux ? "COALESCE(xg.entity, x.entity_name) AS entity, x.status" : "COALESCE(xg.ticker, x.ticker) AS ticker, x.role"},
    x.source_key, x.title, x.url, x.nm_first_seen AS first_seen, CASE WHEN ${L.owned("x")} THEN 'owner' END AS alone,
    ${W ? `(x.source_key IN ${W})` : "0"} AS wide
  FROM heads CROSS JOIN ${T} x ON x.id = heads.iid LEFT JOIN ${G} xg ON xg.id = x.grade_id
 WHERE heads.k IN (SELECT id FROM p) AND ${L.shown("x", "xg")}
 ORDER BY of_id, item_id DESC LIMIT ${FOLD_CAP + 1}`;
}

// loadLatestFolds(db, pipeline, ids, { universe, muted, wide, records }) -> groupFolds of the page's cards, or null on any
// error (the feeds then answer without the Latest fold). No statement for an empty page.
export async function loadLatestFolds(db, pipeline, ids, { universe, muted, wide, records } = {}) {
  try {
    const list = [...new Set((ids || []).map(Number).filter(Number.isInteger))];
    if (!list.length) return { byId: new Map(), cut: false };
    const res = await db.prepare(latestFoldSql({ pipeline, universe, muted, wide, records })).bind(JSON.stringify(list)).all();
    return groupFolds(res?.results);
  } catch (e) {
    warnOnce(`${pipeline} latest fold`, e);
    return null;
  }
}
