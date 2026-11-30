// Grade ledger (GL-B1): the one definition of "current grade", as SQL fragment builders.
// Pure strings: no import, no Worker global, no database call.
// Coverage: a grade is current when it is the item's pointer, or it is a grade for another
// ticker and the newest such grade from the primary grade's grading pass (run). This is the
// rule of the feed (index.js SHOWN_GRADE), the brief (brief.js CURRENT_GRADE) and the push
// copy; test/grade-current.test.js keeps them equal.
// Every predicate is 0 or 1, never NULL, so NOT <predicate> is safe.
const ALIAS = /^[a-z][a-z0-9_]{0,11}$/;
const al = (a) => { if (!ALIAS.test(String(a))) throw new TypeError(`grade-current: bad alias ${a}`); return a; };

// The run of the item's primary grade. i = alias of the items row.
export const primaryRunSql = (i = "i") => `(SELECT gcp.run_id FROM grades gcp WHERE gcp.id = ${al(i)}.grade_id)`;

// g = alias of a grades row, i = alias of ITS item (i.id = g.item_id).
export const coverageCurrentSql = (g = "g", i = "i") => `((${al(g)}.id = ${al(i)}.grade_id OR (${g}.ticker != ${i}.ticker AND ${g}.id = (SELECT MAX(gcx.id) FROM grades gcx
    WHERE gcx.item_id = ${g}.item_id AND gcx.ticker = ${g}.ticker AND gcx.run_id IS ${primaryRunSql(i)}))) IS 1)`;

// 'current' | 'superseded' (a newer grade exists for the same item and ticker) |
// 'retracted' (the newest for its ticker, but not carried by the item's latest grading pass).
export const coverageStatusSql = (g = "g", i = "i") => `CASE WHEN ${coverageCurrentSql(g, i)} THEN 'current'
    WHEN EXISTS (SELECT 1 FROM grades gcn WHERE gcn.item_id = ${g}.item_id AND gcn.ticker = ${g}.ticker AND gcn.id > ${g}.id) THEN 'superseded'
    ELSE 'retracted' END`;

// The id of the grade item i shows under ticker expression t (a bound parameter such as "?1", or a column).
export const coverageShownIdSql = (i = "i", t = "?") => `(CASE WHEN ${t} = ${al(i)}.ticker THEN ${i}.grade_id ELSE (SELECT MAX(gcs.id) FROM grades gcs
    WHERE gcs.item_id = ${i}.id AND gcs.ticker = ${t} AND gcs.run_id IS ${primaryRunSql(i)}) END)`;

// Auxiliary: one grade per item and run; current is the pointer.
export const auxCurrentSql = (g = "g", a = "a") => `((${al(g)}.id = ${al(a)}.grade_id) IS 1)`;
export const auxStatusSql = (g = "g", a = "a") => `CASE WHEN ${auxCurrentSql(g, a)} THEN 'current' ELSE 'superseded' END`;

// The universe a caller reads. The body phase 4 gives lib.js universeOf(who): 'u1' for every
// caller until a second analyst exists; never read from a body or a query. When lib.js
// gains universeOf, the new readers import that instead and this export is removed.
export const ledgerUniverse = (who) => "u1";
