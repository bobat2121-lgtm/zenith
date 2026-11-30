// The daily tile "Grader notes kept in full" (why_kept, ledger-checks.js). A coverage grade stores the first 400
// characters of the grader's why; with FULL_WHY on the submit recording (ledger.js) keeps the whole note in
// grade_full_whys. Flag only: one read, no write, no log.
//   at_cap : coverage grades whose stored why is 400 characters or more (the tile's value)
//   kept   : rows of grade_full_whys
//   lost   : of those grades, the ones whose submit stamp says the grader sent more than 400 characters
//            (grade_stamps.raw_why_chars, set only by the submit recording), stamped over 15 minutes ago (the
//            deferred write has had its time), with no kept row. raw_why_chars counts characters before the
//            squash, so a whitespace-heavy note can count here although nothing was cut.
// ok when lost is 0, else warn. A missing table throws: the checks' own frame writes the error row.
// Imports lib.js only.
import { nowIso } from "./lib.js";

const STORED = 400;
const SETTLE_MS = 15 * 60_000;
// ?1 universe, ?2 now minus 15 minutes. One pass over grades; the stamp and the kept row by their unique keys.
export const WHY_KEPT_SQL = `SELECT COUNT(*) AS at_cap,
       TOTAL(s.raw_why_chars > ${STORED} AND s.at < ?2 AND f.id IS NULL) AS lost,
       (SELECT COUNT(*) FROM grade_full_whys WHERE universe_id = ?1) AS kept
  FROM grades g
  LEFT JOIN grade_stamps s ON s.pipeline = 'coverage' AND s.grade_id = g.id
  LEFT JOIN grade_full_whys f ON f.pipeline = 'coverage' AND f.grade_id = g.id
 WHERE g.universe_id = ?1 AND length(g.why) >= ${STORED}`;

const count = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// c: the checks' context ({ db, now, universe }). Returns { status, value, expect, detail }.
export async function whyKeptCheck(c) {
  const r = await c.db.prepare(WHY_KEPT_SQL).bind(c.universe, nowIso(c.now - SETTLE_MS)).first();
  const detail = { at_cap: count(r?.at_cap), kept: count(r?.kept), lost: count(r?.lost) };
  return { status: detail.lost > 0 ? "warn" : "ok", value: detail.at_cap, expect: null, detail };
}
