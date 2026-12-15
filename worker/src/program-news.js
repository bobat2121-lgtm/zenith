// Program news: named drone and counter-drone funding-program feeds (covered.json counterparty coverage_program,
// records.js isCoverageProgram). A row of such a source is news for every covered name in its affects, even when it
// names none of them, so zenith-core treats it this way, keyed on the catalog flag and never on a source key:
//   - routing: exempt from the ROUTE_NAMED name gate (ingest.js nameExempt "program"), so Coverage owns the row;
//   - grades: a "<id>#T" grade is accepted for any T in the row's stored affects, even with ROUTE_NAMED on
//     (lib.js normalizeGrade programAffects; index.js submitGrades);
//   - shown grade: after a submit, the row's primary grade is its best current grade across its own and "#T" grades
//     (programRepointSql below), so a high "#T" grade is never hidden behind a low primary;
//   - the grader's recent list (GET /v1/recent, index.js): a coverage_program row is listed for every ticker it has a
//     current grade for (programRecentSql below), so a moved row is still found for its routed ticker and a later copy
//     can be marked `duplicate` of it;
//   - fast grader: an arrival starts a run like a covered own-lane row (grader-fire.js priorityKeys);
//   - arrival gate: a first-poll row at most PROGRAM_SEED_FRESH_DAYS old takes the fast path, not the seed_fresh
//     hold (lib.js arrivalGate, ctx.program), and no row is held source_cap behind the per-source daily fast-path
//     count (covered own-lane and SEC rows are exempt the same way).
// With no coverage_program key in the catalog, nothing here runs.
import { isCoverageProgram } from "./records.js";
import { movedOffSql } from "./lib.js";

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
// A row whose primary is a `duplicate` is never moved: the grader folded it under an earlier copy for its routed
// ticker, and moving it to a "#T" grade's ticker would list it (and alert on it) as its own card.
// Known effects of the move (by design; ticker-scoped reads follow items.ticker): on Latest (fold=latest) a copy that
// is a duplicate under its routed ticker, whose original moved to another ticker, shows as its own card with the
// "duplicate of a card under another name" badge (dup-fold.js target_scope), never on For You; and an owner label is
// matched on the shown ticker, so a label left on a card before a later regrade moved its primary stays on the old
// ticker's grade (shown under that ticker's filter) and no longer places the moved card.
// The batch binds one value, the item id (?1).
const best = (inUniverse) => `(SELECT pg.id FROM grades pg WHERE pg.item_id = items.id AND pg.ticker IN ${inUniverse}
      AND pg.id = (SELECT MAX(pm.id) FROM grades pm WHERE pm.item_id = pg.item_id AND pm.ticker = pg.ticker)
      AND (pg.id = items.grade_id OR pg.run_id IS (SELECT pr.run_id FROM grades pr WHERE pr.id = items.grade_id))
    ORDER BY (pg.band IS 'duplicate'), pg.score DESC, (pg.id = items.grade_id) DESC, pg.id DESC LIMIT 1)`;
export const programRepointSql = (inUniverse) => `UPDATE items SET grade_id = ${best(inUniverse)},
    ticker = (SELECT pt.ticker FROM grades pt WHERE pt.id = ${best(inUniverse)})
  WHERE id = ?1 AND grade_id IS NOT NULL AND (SELECT pd.band FROM grades pd WHERE pd.id = items.grade_id) IS NOT 'duplicate'
    AND ${best(inUniverse)} IS NOT NULL AND ${best(inUniverse)} IS NOT grade_id`;
export const programRepointStatement = (db, itemId, inUniverse) => db.prepare(programRepointSql(inUniverse)).bind(itemId);

// GET /v1/recent (index.js recent): the grader reads `recent <T>` before it writes dup_of. A coverage_program row may
// have moved to another ticker (programRepointSql), so it is also listed under each ticker it has a current grade for
// (grade-current.js's rule, as index.js SHOWN_GRADE: a grade from the primary's grading pass), with that ticker's grade.
// Every other row is listed exactly as before: its own ticker, its primary grade.
// Read cost: only a ticker in some coverage_program source's affects (programRecentTickers) can have such a row (ingest
// routes a program row among its source's affects), so every other ticker keeps today's statement, byte for byte, and
// its early-stopping idx_items_ticker plan. For a ticker in that set the statement is a UNION ALL of two arms, each in
// nm_first_seen DESC order, merged by SQLite with no sort and stopped at the LIMIT:
//   - today's ticker arm (idx_items_ticker, the row's primary grade): every row whose ticker is T;
//   - a program arm for the rows of a coverage_program source whose ticker is not T (so no row is in both arms), read
//     through idx_items_seen (nm_first_seen DESC, id DESC) as a range on the date window, never through
//     idx_items_source (source_key, state), which has no date and would read every program row ever stored.
// Same rows, same order (nm_first_seen DESC) and the same LIMIT as one statement over both. keys: the catalog's
// coverage_program keys (records.js coverageProgramKeys); with none, null (the caller keeps today's statement).
// Binds: ?1 the ticker, ?2 the window start, ?3 the limit (today's three values, in today's order).
const RECENT_COLS = `i.id AS item_id, i.source_key, i.title, i.published, i.nm_first_seen AS first_seen,
            g.score, g.band, g.event_type, g.dup_of, substr(g.why, 1, 160) AS why`;
export function programRecentSql(keys) {
  const ok = (keys || []).filter((k) => typeof k === "string" && /^[a-z0-9_]+$/.test(k));
  if (!ok.length) return null;
  return `SELECT ${RECENT_COLS}
       FROM items i JOIN grades g ON g.id = i.grade_id
      WHERE i.ticker = ?1 AND i.nm_first_seen >= ?2 AND NOT ${movedOffSql("i")}
    UNION ALL
    SELECT ${RECENT_COLS}
       FROM items i INDEXED BY idx_items_seen JOIN grades g ON g.id = (SELECT MAX(gt.id) FROM grades gt WHERE gt.item_id = i.id AND gt.ticker = ?1
        AND gt.run_id IS (SELECT gp.run_id FROM grades gp WHERE gp.id = i.grade_id))
      WHERE i.nm_first_seen >= ?2 AND i.source_key IN (${ok.map((k) => `'${k}'`).join(", ")}) AND i.ticker <> ?1 AND NOT ${movedOffSql("i")}
    ORDER BY first_seen DESC LIMIT ?3`;
}
// The tickers programRecentSql serves: the union of the catalog's coverage_program affects. Any other ticker reads
// today's statement.
export function programRecentTickers(covered) {
  const out = new Set();
  for (const cp of Object.values(covered?.counterparty || {})) {
    if (cp?.coverage_program === true) for (const t of cp.affects || []) out.add(t);
  }
  return out;
}
