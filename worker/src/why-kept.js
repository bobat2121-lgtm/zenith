// The daily tile "Grader notes kept in full" (why_kept, ledger-checks.js). A coverage grade stores the first 400
// characters of the grader's why; with FULL_WHY on the submit recording (ledger.js) keeps the whole note in
// grade_full_whys. Flag only: one read, no write, no log.
//   at_cap : coverage grades whose stored why is 400 characters or more, or that have a kept row (the tile's value),
//            so kept never exceeds it. Limit: SQLite's length() counts code points and stops at U+0000, so a stored
//            why of 400 UTF-16 units that holds an astral character or a U+0000 and has no kept row is not counted
//            here, nor lost, whatever the reason no row was kept (the write failed, FULL_WHY was off, or the note
//            could not be named); such a grade is still counted unsure (below). raw_why_chars is not used here: it
//            counts before the squash, so a whitespace-heavy note stored whole under the cap would count as lost.
//   kept   : rows of grade_full_whys
//   lost   : of those grades, the ones whose submit stamp says the grader sent more than 400 characters
//            (grade_stamps.raw_why_chars, set only by the submit recording), stamped over 15 minutes ago (the
//            deferred write has had its time), with no kept row. raw_why_chars counts characters before the
//            squash, so a whitespace-heavy note can count here although nothing was cut.
//   unsure : of those grades, the ones whose submit stamp could not name the raw grade (its item_id sent twice in
//            one file: raw_why_chars NULL on a stamp written at submit, via grader or admin), stamped over 15
//            minutes ago, with no kept row: the recording could not tell which note was stored, so it kept none.
//            Backfilled and check-written stamps never count, and only stamps from the first sign that
//            grade_full_whys exists (its first row, or the first why_kept tile that read it) on; with neither,
//            none counts yet. A note of exactly 400 characters sent twice counts too, although nothing was cut.
//            Unsure alone also reads a stored why of 400 bytes or more (length(CAST(why AS BLOB))), so a cut why that
//            holds an astral character or a U+0000 counts; a double-sent note under 400 characters that holds
//            non-ASCII characters can count too (a warning, never a lost note).
// ok when lost and unsure are 0, else warn (never red). A missing table throws: the checks' own frame writes the
// error row.
// Imports lib.js only.
import { nowIso } from "./lib.js";

const STORED = 400;
const SETTLE_MS = 15 * 60_000;
// The first sign that grade_full_whys exists: its first row (by id), or the first why_kept tile (by day) that read it.
// ?1 universe. NULL when neither exists. A later re-run of that day rewrites its time: then fewer count, never more.
const SINCE = `(SELECT MIN(t) FROM (SELECT at AS t FROM grade_full_whys WHERE id = (SELECT MIN(id) FROM grade_full_whys)
  UNION ALL SELECT * FROM (SELECT ran_at FROM ledger_checks WHERE universe_id = ?1 AND check_id = 'why_kept' AND status IN ('ok','warn')
    ORDER BY day LIMIT 1)))`;
// ?1 universe, ?2 now minus 15 minutes. One pass over grades (a kept row's grade by the list of kept grade ids, read
// once); the stamp and the kept row by their unique keys, only for grades of 400 bytes or more or with a kept row.
// at_cap and lost keep the 400-character test; a why of 400 characters or more is 400 bytes or more.
const AT_CAP = `length(g.why) >= ${STORED}`;
export const WHY_KEPT_SQL = `SELECT TOTAL(${AT_CAP} OR f.id IS NOT NULL) AS at_cap,
       TOTAL(${AT_CAP} AND s.raw_why_chars > ${STORED} AND s.at < ?2 AND f.id IS NULL) AS lost,
       TOTAL(s.via IN ('grader','admin') AND s.raw_why_chars IS NULL AND s.at < ?2 AND f.id IS NULL AND s.at >= ${SINCE}) AS unsure,
       (SELECT COUNT(*) FROM grade_full_whys WHERE universe_id = ?1) AS kept
  FROM grades g
  LEFT JOIN grade_stamps s ON s.pipeline = 'coverage' AND s.grade_id = g.id
  LEFT JOIN grade_full_whys f ON f.pipeline = 'coverage' AND f.grade_id = g.id
 WHERE g.universe_id = ?1 AND (length(CAST(g.why AS BLOB)) >= ${STORED} OR g.id IN (SELECT grade_id FROM grade_full_whys WHERE pipeline = 'coverage'))`;

const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// c: the checks' context ({ db, now, universe }). Returns { status, value, expect, detail }.
export async function whyKeptCheck(c) {
  const r = await c.db.prepare(WHY_KEPT_SQL).bind(c.universe, nowIso(c.now - SETTLE_MS)).first();
  const detail = { at_cap: count(r?.at_cap), kept: count(r?.kept), lost: count(r?.lost), unsure: count(r?.unsure) };
  return { status: detail.lost > 0 || detail.unsure > 0 ? "warn" : "ok", value: detail.at_cap, expect: null, detail };
}
