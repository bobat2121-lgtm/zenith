// The daily checks of the text stages; ledger-checks.js runs each in its CHECKS order (one CHECKS id, one
// LABEL line and one RUNNERS entry there). Read-only, counts only.
//   text_kept  "Every fetched text is kept": the day's coverage reads with text (items whose excerpt_at is in
//              the UTC day with status ok or pdf) against the documents kept for them (distinct coverage items
//              in doc_texts fetched in the day, feed bodies apart). ok when kept >= reads, so a day with no
//              read is ok; warn when fewer were kept (a dropped or evicted queue, a failed write, or
//              DOC_STORE=off). Never red.
const DAY_MS = 86_400_000;

// ?1 the day's start, ?2 the next day's start. kept: the "+" keeps the plan on doc_texts_at (the fetched_at
// range) rather than the unique index, which would read every coverage document ever kept. reads: on the day
// the store starts, only the reads from its first kept coverage read on (the reads before it had no store);
// a store that has kept no coverage read counts the whole day, so it still warns.
export const TEXT_CHECK_SQL = Object.freeze({
  reads: `SELECT COUNT(*) AS n FROM items WHERE excerpt_at >= MAX(?1, COALESCE((SELECT fetched_at FROM doc_texts WHERE +pipeline = 'coverage'
    AND source_kind != 'feed' ORDER BY fetched_at LIMIT 1), ?1)) AND excerpt_at < ?2 AND excerpt_status IN ('ok','pdf')`,
  kept: "SELECT COUNT(DISTINCT item_id) AS n FROM doc_texts WHERE +pipeline = 'coverage' AND source_kind != 'feed' AND fetched_at >= ?1 AND fetched_at < ?2",
});

// c: ledger-checks.js's run context ({ db, day: "YYYY-MM-DD", ... }).
export async function textKeptCheck(c) {
  const lo = `${c.day}T00:00:00.000Z`;
  const hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const reads = Number((await c.db.prepare(TEXT_CHECK_SQL.reads).bind(lo, hi).first())?.n) || 0;
  const kept = Number((await c.db.prepare(TEXT_CHECK_SQL.kept).bind(lo, hi).first())?.n) || 0;
  return { status: kept >= reads ? "ok" : "warn", value: kept, expect: reads, detail: { reads, kept, missing: Math.max(0, reads - kept) } };
}
