// Program news: named drone and counter-drone funding-program feeds (covered.json counterparty coverage_program,
// records.js isCoverageProgram). A row of such a source is news for every covered name in its affects, even when it
// names none of them, so zenith-core treats it this way, keyed on the catalog flag and never on a source key:
//   - routing: exempt from the ROUTE_NAMED name gate (ingest.js nameExempt "program"), so Coverage owns the row;
//   - grades: a "<id>#T" grade is accepted for any T in the row's stored affects, even with ROUTE_NAMED on
//     (lib.js normalizeGrade programAffects; index.js submitGrades);
//   - shown grade: after a submit, the row's primary grade is its best current grade across its own and "#T" grades
//     (programRepointSql below), so a high "#T" grade is never hidden behind a low primary;
//   - fast grader: an arrival starts a run like a covered own-lane row (grader-fire.js priorityKeys);
//   - arrival gate: a first-poll row at most PROGRAM_SEED_FRESH_DAYS old takes the fast path, not the seed_fresh
//     hold (lib.js arrivalGate, ctx.program).
// With no coverage_program key in the catalog, nothing here runs.
import { isCoverageProgram } from "./records.js";

// The covered tickers a "#T" grade may name on a coverage_program row: the row's stored affects (comma text, as
// ingest stores route.affects), else the catalog's; null for any other row (the usual "#T" check applies).
export function programAffects(item, covered) {
  if (!item || !isCoverageProgram(item.source_key, covered)) return null;
  const stored = String(item.affects ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return stored.length ? stored : [...(covered?.counterparty?.[item.source_key]?.affects || [])];
}

// The shown grade (a program item is news for each name it affects). For You (/v1/feed, the
// portal's Today, phone alerts) ranks and shows an item by its primary grade (items.grade_id), so on a coverage_program
// row the primary must be its best grade, or a high "#AXON" grade would sit behind a low primary. After a submit that
// stores any grade of such a row, one UPDATE in the same batch points the row at its best current grade and moves its
// ticker to that grade's ticker. Every read already follows grade_id and ticker, so no view statement changes and no
// other row is touched. Current is grade-current.js's rule, written for the row being updated: the primary, or a grade
// for another ticker from the primary's grading pass; and only a grade that is the newest for its ticker, so the pointer
// stays the newest grade of the row's ticker (the ledger's pointer check). Non-duplicates first, then the score, the
// primary on a tie. The old primary stays a current grade for its ticker (same pass), shown under that ticker's filter
// and in the card's "also" list. inUniverse: the covered tickers as "IN (...)" text (lib.js universeSql).
// The batch binds one value, the item id (?1).
const best = (inUniverse) => `(SELECT pg.id FROM grades pg WHERE pg.item_id = items.id AND pg.ticker IN ${inUniverse}
      AND pg.id = (SELECT MAX(pm.id) FROM grades pm WHERE pm.item_id = pg.item_id AND pm.ticker = pg.ticker)
      AND (pg.id = items.grade_id OR pg.run_id IS (SELECT pr.run_id FROM grades pr WHERE pr.id = items.grade_id))
    ORDER BY (pg.band IS 'duplicate'), pg.score DESC, (pg.id = items.grade_id) DESC, pg.id DESC LIMIT 1)`;
export const programRepointSql = (inUniverse) => `UPDATE items SET grade_id = ${best(inUniverse)},
    ticker = (SELECT pt.ticker FROM grades pt WHERE pt.id = ${best(inUniverse)})
  WHERE id = ?1 AND grade_id IS NOT NULL AND ${best(inUniverse)} IS NOT NULL AND ${best(inUniverse)} IS NOT grade_id`;
export const programRepointStatement = (db, itemId, inUniverse) => db.prepare(programRepointSql(inUniverse)).bind(itemId);
