// The daily checks of the text stages; ledger-checks.js runs each in its CHECKS order (one CHECKS id, one
// LABEL line and one RUNNERS entry there). Read-only, counts only.
//   text_kept  "Every fetched text is kept": the day's coverage reads with text (items whose excerpt_at is in
//              the UTC day with status ok or pdf) against the documents kept for them (distinct coverage items
//              in doc_texts fetched in the day, feed bodies apart). ok when kept >= reads, so a day with no
//              read is ok; warn when fewer were kept (a dropped or evicted queue, a failed write, or
//              DOC_STORE=off). Never red.
//   text_cuts  "Graded items whose excerpt left out a figure or a filing item": the coverage grades stored in
//              the UTC day, each through its stamp to the input it was served (claim_inputs) and that
//              excerpt's newest cut record (doc_cuts, by the excerpt's hash). value: grades whose excerpt
//              left out a figure or a filing item; expect: grades with a cut record. warn when at least
//              CUTS_WARN_TEXT grades were served text and none has a cut record (CUT_MANIFEST=off, or the
//              records stopped); ok otherwise, so a day with no grade is ok. Never red.
const DAY_MS = 86_400_000;

// ?1 the day's start, ?2 the next day's start. kept: the "+" keeps the plan on doc_texts_at (the fetched_at
// range) rather than the unique index, which would read every coverage document ever kept. reads: on the day
// the store starts, only the reads from its first kept coverage read on (the reads before it had no store);
// a store that has kept no coverage read counts the whole day, so it still warns.
export const TEXT_CHECK_SQL = Object.freeze({
  reads: `SELECT COUNT(*) AS n FROM items WHERE excerpt_at >= MAX(?1, COALESCE((SELECT fetched_at FROM doc_texts WHERE +pipeline = 'coverage'
    AND source_kind != 'feed' ORDER BY fetched_at LIMIT 1), ?1)) AND excerpt_at < ?2 AND excerpt_status IN ('ok','pdf')`,
  kept: "SELECT COUNT(DISTINCT item_id) AS n FROM doc_texts WHERE +pipeline = 'coverage' AND source_kind != 'feed' AND fetched_at >= ?1 AND fetched_at < ?2",
  // ?3 the universe. CROSS JOIN keeps the plan on the day's grades (idx_grades_graded_at), then the stamp by its
  // unique index, the input and the cut record by primary key, the newest cut by doc_cuts_excerpt.
  cuts: `SELECT COUNT(*) AS graded, SUM(CASE WHEN c.text_chars > 0 THEN 1 ELSE 0 END) AS with_text,
       SUM(CASE WHEN k.id IS NOT NULL THEN 1 ELSE 0 END) AS with_manifest, SUM(COALESCE(k.figs_out > 0, 0)) AS cut_figure,
       SUM(COALESCE(k.items_out > 0, 0)) AS cut_item, SUM(COALESCE(k.cut_any, 0)) AS cut_any
  FROM grades g CROSS JOIN grade_stamps s ON s.pipeline = 'coverage' AND s.grade_id = g.id
  LEFT JOIN claim_inputs c ON c.id = s.input_id
  LEFT JOIN doc_cuts k ON k.id = (SELECT MAX(x.id) FROM doc_cuts x WHERE x.excerpt_sha = c.text_sha AND x.pipeline = 'coverage')
 WHERE g.graded_at >= ?1 AND g.graded_at < ?2 AND g.universe_id = ?3`,
});
export const CUTS_WARN_TEXT = 5;

// c: ledger-checks.js's run context ({ db, day: "YYYY-MM-DD", ... }).
export async function textKeptCheck(c) {
  const lo = `${c.day}T00:00:00.000Z`;
  const hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const reads = Number((await c.db.prepare(TEXT_CHECK_SQL.reads).bind(lo, hi).first())?.n) || 0;
  const kept = Number((await c.db.prepare(TEXT_CHECK_SQL.kept).bind(lo, hi).first())?.n) || 0;
  return { status: kept >= reads ? "ok" : "warn", value: kept, expect: reads, detail: { reads, kept, missing: Math.max(0, reads - kept) } };
}

// c: as above, with c.universe (the run's universe).
export async function textCutsCheck(c) {
  const lo = `${c.day}T00:00:00.000Z`;
  const hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const r = (await c.db.prepare(TEXT_CHECK_SQL.cuts).bind(lo, hi, c.universe).first()) || {};
  const n = (k) => Number(r[k]) || 0;
  const detail = { graded: n("graded"), with_text: n("with_text"), with_manifest: n("with_manifest"), cut_figure: n("cut_figure"), cut_item: n("cut_item"),
    cut_any: n("cut_any") };
  detail.share_pct = detail.with_manifest ? Math.round((100 * detail.cut_any) / detail.with_manifest) : 0;
  const status = detail.with_text >= CUTS_WARN_TEXT && detail.with_manifest === 0 ? "warn" : "ok";
  return { status, value: detail.cut_any, expect: detail.with_manifest, detail };
}
