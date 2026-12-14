// The honest monitor: Claude against the owner, read from the owner's own label rows. Read-only; nothing here
// reaches the grader (no grader route reads this module, and GET /v1/calibration keeps its earlier answer for the
// grader role).
//   rows   : the owner's latest label per card and ticker (coverage: item and the label's ticker; aux: item), with the
//            score the owner saw and Claude's current score for that card and ticker.
//   verdict: a row with the owner's 1-100 number is judged by that number against the current score: agree within
//            DIRECTION_POINTS (10), else Claude too high or too low. A label alone is judged by the owner's own label
//            lines (OWNER_LABEL_MAP: high 90-100, medium 70-89, low 30-69, noise 0-29), not the grader's older ranges;
//            a too high / too low label alone against the score the owner saw (still above it = still too high).
//   stats  : count, mean signed gap (owner minus Claude now), mean absolute gap and the share under 10 points apart
//            (within_10 counts |gap| < 10, the agreement rule), over
//            the numbered rows; agreement over every judged row.
// Used by: GET /v1/calibration for the app and admin (buildHonestCalibration, passed to brief.js), the claude_vs_you
// tile (ledger-checks.js) and GET /v1/tune/state's gap_by (owner-grades.js).
// Label removal (LABEL_REMOVE, on unless "off"; label-live.js): a removed label row is skipped, so a card's row is its
// newest live label (or none); off (live false), the earlier reads.
import { DIRECTION_POINTS, nowIso } from "./lib.js";
import { andLive, inForceIds, liveSql } from "./label-live.js";
import { OWNER_LABEL_MAP, labelFor, zoneOf } from "./score-bands.js";

export const WITHIN = DIRECTION_POINTS;
// The owner's label lines, from OWNER_LABEL_MAP (top first): [lo, hi] per label.
export const OWNER_LINES = Object.freeze(Object.fromEntries(OWNER_LABEL_MAP.map(([min, label], i) =>
  [label, [label === "noise" ? 0 : min, i === 0 ? 100 : OWNER_LABEL_MAP[i - 1][0] - 1]])));

// The current grade of a coverage label's card and ticker (the labels route's own rule).
const CURRENT_COV = `LEFT JOIN grades cg ON cg.id = CASE WHEN f.ticker IS NULL OR f.ticker = i.ticker THEN i.grade_id
                                           ELSE (SELECT MAX(x.id) FROM grades x WHERE x.item_id = i.id AND x.ticker = f.ticker) END`;

// ?1: the oldest label time read ('' = every label). One row per card and ticker: the latest label wins.
const monitorSql = (live) => Object.freeze({
  coverage: `SELECT f.id AS feedback_id, f.item_id, COALESCE(f.ticker, i.ticker) AS subject, COALESCE(f.ticker, i.ticker) AS ticker, i.source_key,
       f.label, f.reason, f.owner_score, f.created_at, f.grade_id, g.score AS seen_score, g.band AS seen_band,
       cg.id AS current_grade_id, cg.score AS current_score, cg.band AS current_band, i.title
  FROM feedback f JOIN items i ON i.id = f.item_id
  LEFT JOIN grades g ON g.id = f.grade_id
  ${CURRENT_COV}
 WHERE f.id IN (SELECT MAX(f2.id) FROM feedback f2 JOIN items i2 ON i2.id = f2.item_id${live ? ` WHERE ${liveSql("f2", "coverage")}` : ""} GROUP BY f2.item_id, COALESCE(f2.ticker, i2.ticker))
   AND f.created_at >= ?1
 ORDER BY f.id`,
  aux: `SELECT f.id AS feedback_id, f.item_id, i.entity_key AS subject, COALESCE(cg.entity, g.entity, i.entity_name) AS entity, i.source_key,
       f.label, f.reason, f.owner_score, f.created_at, f.grade_id, g.score AS seen_score, g.band AS seen_band,
       cg.id AS current_grade_id, cg.score AS current_score, cg.band AS current_band, i.title
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id
  LEFT JOIN aux_grades g ON g.id = f.grade_id
  LEFT JOIN aux_grades cg ON cg.id = i.grade_id
 WHERE f.id IN (${inForceIds(live, "aux")})
   AND f.created_at >= ?1
 ORDER BY f.id`,
});
export const MONITOR_SQL = monitorSql(true);
export const MONITOR_SQL_OFF = monitorSql(false); // LABEL_REMOVE=off

const DAY = 86_400_000;
const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round1 = (x) => Math.round(x * 10) / 10;

// The owner's zone of a row: the label of the number, else the label itself (a direction label alone has none).
export const ownerZone = (r) => (num(r.owner_score) != null ? labelFor(num(r.owner_score)) : OWNER_LINES[r.label] ? r.label : null);
// Claude's zone (the band of the current score), or null.
export function claudeZone(score, pipeline = "coverage") {
  const s = num(score);
  if (s == null) return null;
  try { return zoneOf(s, pipeline)?.band ?? null; } catch { return null; }
}

// { verdict: agree | too_high | too_low | null, gap (numbered rows: owner minus current), distance (how far outside) }.
export function judge(r) {
  const s = num(r.current_score);
  const o = num(r.owner_score);
  if (s == null) return { verdict: null, gap: null, distance: null };
  if (o != null) {
    const gap = Math.round(o - s);
    if (Math.abs(gap) < WITHIN) return { verdict: "agree", gap, distance: 0 };
    return { verdict: gap < 0 ? "too_high" : "too_low", gap, distance: Math.abs(gap) };
  }
  const range = OWNER_LINES[r.label];
  if (range) {
    if (s > range[1]) return { verdict: "too_high", gap: null, distance: s - range[1] };
    if (s < range[0]) return { verdict: "too_low", gap: null, distance: range[0] - s };
    return { verdict: "agree", gap: null, distance: 0 };
  }
  const seen = num(r.seen_score);
  if (seen == null) return { verdict: null, gap: null, distance: null };
  if (r.label === "too_high") return s >= seen ? { verdict: "too_high", gap: null, distance: s - seen + 1 } : { verdict: "agree", gap: null, distance: 0 };
  if (r.label === "too_low") return s <= seen ? { verdict: "too_low", gap: null, distance: seen - s + 1 } : { verdict: "agree", gap: null, distance: 0 };
  return { verdict: null, gap: null, distance: null };
}

// The gap numbers over the numbered rows of a list (judged rows): n, mean signed, mean absolute, under 10 points apart.
export function gapStats(rows) {
  const gaps = rows.map((r) => r.gap).filter((g) => typeof g === "number");
  const n = gaps.length;
  if (!n) return { n: 0, mean_signed: null, mean_abs: null, within_10: 0, within_10_pct: null };
  const within = gaps.filter((g) => Math.abs(g) < WITHIN).length;
  return { n, mean_signed: round1(gaps.reduce((a, b) => a + b, 0) / n), mean_abs: round1(gaps.reduce((a, b) => a + Math.abs(b), 0) / n),
    within_10: within, within_10_pct: Math.round((100 * within) / n) };
}

// The calibration summary of a list of judged rows (the shape brief.js's calibration always had, plus the gaps).
export function summarize(rows) {
  const s = { n: rows.length, agree: 0, too_high: 0, too_low: 0, unscored: 0, labels: {} };
  for (const r of rows) {
    s.labels[r.label] = (s.labels[r.label] || 0) + 1;
    if (r.verdict) s[r.verdict]++; else s.unscored++;
  }
  s.scored = s.agree + s.too_high + s.too_low;
  s.agreement = s.scored ? Math.round((100 * s.agree) / s.scored) : null;
  s.numbered = gapStats(rows);
  return s;
}

function groupBy(rows, keyOf, fn = summarize) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r) || "ungraded"; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return Object.fromEntries([...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, fn(v)]));
}

// Judged rows: each row with verdict, gap, distance, the owner's zone and Claude's zone.
export function judged(rows, pipeline) {
  return rows.map((r) => ({ ...r, ...judge(r), owner_zone: ownerZone(r), claude_zone: claudeZone(r.current_score, pipeline) }));
}

// One pipeline's honest calibration, in the shape the app's Tuning page reads (this_week, all_time, misses).
// by: "ticker" (coverage) or "entity" (aux).
export function honestCalibration(rows, { weekFrom, labelledThisWeek, by, pipeline }) {
  const all = judged(rows, pipeline);
  const week = all.filter((r) => r.created_at >= weekFrom);
  const key = `by_${by}`;
  const misses = week.filter((r) => r.verdict === "too_high" || r.verdict === "too_low").sort((a, b) => b.distance - a.distance).slice(0, 5);
  const part = (list) => ({ ...summarize(list), by_band: groupBy(list, (r) => r.current_band), [key]: groupBy(list, (r) => r[by]),
    by_zone: groupBy(list, (r) => r.owner_zone) });
  return {
    labelled_this_week: labelledThisWeek,
    judged_by: "owner",
    within: WITHIN,
    this_week: part(week),
    all_time: part(all),
    misses: misses.map((r) => ({ item_id: r.item_id, [by]: r[by], label: r.label, reason: r.reason ?? null, score: num(r.current_score), band: r.current_band ?? null,
      title: r.title, verdict: r.verdict, owner_score: num(r.owner_score), gap: r.gap })),
  };
}

// The rows of one pipeline (labels at or after `since`, '' for all).
export async function monitorRows(db, pipeline, since = "", live = true) {
  return (await db.prepare((live === false ? MONITOR_SQL_OFF : MONITOR_SQL)[pipeline]).bind(since).all())?.results || [];
}

// The "Claude vs you" numbers of one pipeline: every numbered row (gaps against the current score), by company and by
// the owner's zone, plus agreement over every judged row (labels alone included).
export function vsYou(rows, pipeline) {
  const all = judged(rows, pipeline);
  const numbered = all.filter((r) => typeof r.gap === "number");
  const company = pipeline === "aux" ? (r) => r.entity || r.subject : (r) => r.subject;
  return {
    ...gapStats(numbered),
    judged: all.filter((r) => r.verdict).length,
    agree: all.filter((r) => r.verdict === "agree").length,
    by_company: groupBy(numbered, company, gapStats),
    by_zone: groupBy(numbered, (r) => r.owner_zone, gapStats),
  };
}

// The honest calibration: the owner's number where there is one, the owner's own label lines
// (high 90+, medium 70-89) where there is not, Claude's current score (not the score the owner saw), and one row per
// card and ticker. The app and admin read it at GET /v1/calibration (the Monday report keeps the earlier one); the grader role
// keeps brief.js buildCalibration's answer, byte for byte (grader routes change only behind a switch).
// live: LABEL_REMOVE on (the default; brief.js calibrationRoute passes it): removed labels are skipped.
export async function buildHonestCalibration(db, { now = Date.now(), live = true } = {}) {
  const weekFrom = nowIso(now - 7 * DAY);
  const rows = await monitorRows(db, "coverage", "", live);
  const auxRows = await monitorRows(db, "aux", "", live);
  const labelled = await db.prepare(live === false ? "SELECT COUNT(DISTINCT item_id) AS n FROM feedback WHERE created_at >= ?"
    : `SELECT COUNT(DISTINCT f.item_id) AS n FROM feedback f WHERE f.created_at >= ?${andLive(true, "f", "coverage")}`).bind(weekFrom).first();
  const auxLabelled = await db.prepare(live === false ? "SELECT COUNT(DISTINCT item_id) AS n FROM aux_feedback WHERE created_at >= ?"
    : `SELECT COUNT(DISTINCT f.item_id) AS n FROM aux_feedback f WHERE f.created_at >= ?${andLive(true, "f", "aux")}`).bind(weekFrom).first();
  const reasons = {};
  for (const r of [...rows, ...auxRows]) if (r.reason) reasons[r.reason] = (reasons[r.reason] || 0) + 1;
  return {
    generated_at: nowIso(now), week_from: weekFrom,
    ...honestCalibration(rows, { weekFrom, labelledThisWeek: labelled?.n || 0, by: "ticker", pipeline: "coverage" }),
    aux: honestCalibration(auxRows, { weekFrom, labelledThisWeek: auxLabelled?.n || 0, by: "entity", pipeline: "aux" }),
    reasons,
  };
}
