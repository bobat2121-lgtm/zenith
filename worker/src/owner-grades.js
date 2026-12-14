// Owner grades on a 1-100 scale, upward only. OFF unless the secret OWNER_GRADES is exactly "on";
// unset, empty or any other value: the label routes, the feeds, Today and the lift run today's
// statements, and a body's owner_score is ignored as any unknown field is.
// With it on:
//   - POST /v1/feedback and /v1/aux/feedback accept owner_score (an integer 1-100). The label
//     stored beside it is labelFor(owner_score) (score-bands.js), so every label reader keeps
//     working; a label sent with it must be that label. Grading direction (2026-12-02): when the
//     grade and Claude's current score share that label (low, medium or high, never noise) but lie 10+ points apart, the label stored
//     is too_high or too_low instead (storedOwnerLabel; the route reads the score itself). The
//     answer gains `label` (the one stored) and `lift`: how this grade moved the card's source or
//     company toward the gentle lift (lift.js), one read.
//   - A grade of 30 or more places its card at the larger of its own placement and the grade
//     (raise.js raiseRank, portal-raise.js placeToday); a grade below never lowers a card.
//     1-29 is a Noise label, today's hide (always: a noise-bucket grade never tells a direction, owner 2026-12-02).
//   - A grade above the score the owner saw counts as a raise for the lift (lift.js).
// Routes: GET /v1/scale (the scale, the fixed note, the label map and the lift parameters; no
// read, the same answer with the switch off) and GET /v1/tune/state (the lift in force and the
// weekly owner-vs-Claude gap; 409 with no read while the switch is off). Both app and admin.
// Label removal (LABEL_REMOVE, on unless "off"; label-live.js): the reads below skip a removed label row (a grade
// given by mistake and removed leaves the lift and the gap); off, the earlier reads.
// Imports lib.js, score-bands.js, lift.js and label-live.js only (nothing here sends or writes).
import { json, nowIso, universeOf, DIRECTION_POINTS } from "./lib.js";
import { labelFor, isOwnerScore, OWNER_LABEL_MAP, SLIDER_NOTE, sliderZones } from "./score-bands.js";
import { liftOn, liftSql, buildLift, scopeStats, liftLabelsSql, LIFT_MAX_SCOPES, LIFT_PARAMS, TUNE, round1 } from "./lift.js";
import { andLive, labelRemoveOn } from "./label-live.js";

// One mapping only: score-bands.js's, re-exported unchanged.
export { labelFor, isOwnerScore, OWNER_LABEL_MAP } from "./score-bands.js";
export { DIRECTION_POINTS };

export const ownerGradesOn = (env) => env?.OWNER_GRADES === "on";
export const OWNER_GRADES_OFF = "owner grades are off";
const DAY = 86_400_000;
export const GAP_WEEKS = 12;

// D1 refuses a statement over 100,000 bytes. On the feeds the owner arm carries the card's lifted
// score (keep) in every copy of the placement score, so near the lift's own bounds (LIFT_MAX_SCOPES
// scopes, keys of up to 120 characters) the statement could pass that limit and fall to the plain
// pass, which drops every raise. Over this budget the feeds build it again without keep: the owner's
// grade, the raise rule and every lift stay: the For You floor carries a graded card's lifted score
// through ownerFloorSql (the lift written once), so no card leaves a view on that path.
export const OWNER_SQL_BUDGET = 90_000;
const utf8 = new TextEncoder();
export const overOwnerBudget = (...texts) => texts.reduce((n, t) => n + (t ? utf8.encode(t).length : 0), 0) > OWNER_SQL_BUDGET;

// The For You floor's score when a feed is built without keep: the value the keep statement's floor gives,
// with the lift written once, so a graded card's lift is not left out. score: the For You score SQL; placed:
// raise.js raiseRank's score built without keep (never below score when score is not NULL); a card graded
// placeMin+ counts as unlabelled for the lift, every other card as the floor's liftSql counts it.
//   g.score NULL     -> placed (no lift, as liftSql)
//   else             -> score + MAX(placed - score, lift) = MAX(placed, score + lift)
// So an unlabelled card is score + lift, a card graded placeMin+ is MAX(raise rule, lifted score, grade) (the
// keep rule), and any other labelled card is placed (its lift is 0). keep never reaches 90, so the pins built
// without it are the same.
export function ownerFloorSql(lift, { pipeline, score, placed, label, ownerScore, placeMin, source, company }) {
  const add = liftSql(lift, { pipeline, score: "0", label: `(CASE WHEN ${ownerScore} >= ${placeMin} THEN NULL ELSE ${label} END)`, source, company });
  return `(CASE WHEN g.score IS NULL THEN ${placed} ELSE ${score} + MAX(${placed} - ${score}, ${add}) END)`;
}

// The body carries an owner grade (null, undefined and "" do not).
export const hasOwnerScore = (body) => {
  const v = body?.owner_score;
  return v !== undefined && v !== null && v !== "";
};

// parseOwnerScore(body) -> { ok: true, owner_score, label } | { ok: false, error }. An integer
// 1-100 (a number, or digits as text) is accepted; the label is optional, and one that is not
// the grade's own label is refused.
export function parseOwnerScore(body) {
  const v = body?.owner_score;
  const o = typeof v === "number" ? v : typeof v === "string" && /^\s*\d{1,3}\s*$/.test(v) ? Number(v) : NaN;
  if (!isOwnerScore(o)) return { ok: false, error: "owner_score must be an integer from 1 to 100" };
  const label = labelFor(o);
  const given = body?.label;
  if (given !== undefined && given !== null && given !== "") {
    const l = String(given).toLowerCase().slice(0, 20);
    if (l !== label) return { ok: false, error: `label ${l} does not match owner_score ${o}, which is ${label}: send the grade alone or with its own label` };
  }
  return { ok: true, owner_score: o, label };
}

// Grading direction (owner, 2026-12-02). An owner grade whose label is the label of Claude's score (labelFor of
// both), but at least DIRECTION_POINTS (lib.js) away from that score, tells the grader the score was too high (owner
// below Claude) or too low (owner above Claude): the label stored with it is too_high / too_low instead of the shared
// label. Anywhere else the stored label is labelFor(owner) as before; a grade of 1-29 always stays noise.
// claudeShown: Claude's score as the Grade panel shows and compares it (portal-html.js gradePanel): rounded, at most
// 100; null below 1 or when not a number (the panel says "Claude has not graded it" then, and no direction is told).
export function claudeShown(score) {
  const s = typeof score === "number" ? score : typeof score === "string" && score.trim() !== "" ? Number(score) : NaN;
  return Number.isFinite(s) && s >= 1 ? Math.min(100, Math.round(s)) : null;
}
// directionLabel(owner, claudeScore) -> "too_high" | "too_low" | null (null: store labelFor(owner) as before).
export function directionLabel(owner, claudeScore) {
  const c = claudeShown(claudeScore);
  if (!isOwnerScore(owner) || c === null || labelFor(owner) !== labelFor(c)) return null;
  // A grade in the noise bucket keeps "noise", so it still hides the card as the owner meant (owner decision 12-02).
  if (labelFor(owner) === "noise") return null;
  const d = owner - c;
  if (Math.abs(d) < DIRECTION_POINTS) return null;
  return d < 0 ? "too_high" : "too_low";
}

// The label stored with a parsed owner grade: directionLabel against Claude's current score (read by the route
// itself, never taken from the body), else the grade's own label, as parseOwnerScore gave it.
export const storedOwnerLabel = (own, claudeScore) => directionLabel(own.owner_score, claudeScore) ?? own.label;

// After an owner grade is stored: one read of the owner-grade label rows (the new row included),
// then the card's source and company scope before and after it. The scope reported is the one
// with the larger lift after (then more agreeing raises, then the source). null when the read
// fails or the new row is not in it: the grade stays saved (fail-open).
export async function ownerLiftOf(env, pipeline, feedbackId, { now = Date.now() } = {}) {
  try {
    const p = pipeline === "aux" ? "aux" : "coverage";
    const res = await env.DB.prepare(liftLabelsSql({ owner: true, live: labelRemoveOn(env) })[p]).bind(nowIso(now - TUNE.MAX_AGE_DAYS * DAY)).all();
    const rows = res?.results || [];
    const id = Number(feedbackId);
    const own = rows.find((r) => Number(r.id) === id);
    if (!own) return null;
    const keys = { source: own.source_key, company: p === "aux" ? own.entity_key : own.ticker };
    const after = scopeStats(rows, p, keys, { now });
    const before = scopeStats(rows.filter((r) => Number(r.id) !== id), p, keys, { now });
    const a = after.source, b = after.company;
    const kind = b.lift > a.lift || (b.lift === a.lift && b.n_agree > a.n_agree) ? "company" : "source";
    return { scope: { kind, key: after[kind].key }, n_agree: after[kind].n_agree, of: TUNE.K, before: before[kind].lift, after: after[kind].lift, in_force: liftOn(env) };
  } catch {
    return null;
  }
}

// GET /v1/scale: the slider's zones from the bundled rubric, the fixed note, the label map and
// the lift's parameters. No read; the same answer with the switch on or off. 503 when the bundled
// rubric's band table did not parse (score-bands.js reads it fail-soft, so the Worker still loads).
export function scaleRoute() {
  let zones;
  try { zones = { coverage: sliderZones("coverage"), aux: sliderZones("aux") }; } catch { return json({ error: "score scale unavailable" }, 503); }
  return json({ ...zones, note: SLIDER_NOTE, label_map: OWNER_LABEL_MAP, lift: LIFT_PARAMS });
}

// G1, G2: the weekly owner-vs-Claude gap, newest week first; week = the Monday (UTC) starting it.
// ?1 the window start (GAP_WEEKS weeks back), ?2 the caller's universe (lib.js universeOf).
const gapSql = (live) => Object.freeze({
  coverage: `SELECT date(f.created_at, '-6 days', 'weekday 1') AS week, COUNT(*) AS n,
       AVG(f.owner_score - g.score) AS mean_signed, AVG(ABS(f.owner_score - g.score)) AS mean_abs
  FROM feedback f JOIN grades g ON g.id = f.grade_id
 WHERE f.created_at >= ?1 AND f.universe_id = ?2 AND f.owner_score IS NOT NULL AND g.score IS NOT NULL${andLive(live, "f", "coverage")}
 GROUP BY week ORDER BY week DESC LIMIT ${GAP_WEEKS}`,
  aux: `SELECT date(f.created_at, '-6 days', 'weekday 1') AS week, COUNT(*) AS n,
       AVG(f.owner_score - g.score) AS mean_signed, AVG(ABS(f.owner_score - g.score)) AS mean_abs
  FROM aux_feedback f JOIN aux_grades g ON g.id = f.grade_id
 WHERE f.created_at >= ?1 AND f.universe_id = ?2 AND f.owner_score IS NOT NULL AND g.score IS NOT NULL${andLive(live, "f", "aux")}
 GROUP BY week ORDER BY week DESC LIMIT ${GAP_WEEKS}`,
});
export const GAP_SQL = gapSql(true);
export const GAP_SQL_OFF = gapSql(false); // LABEL_REMOVE=off

// The week's gap by company and by the owner's zone (the label of the owner's grade): the newest GAP_BY_DAYS days.
// It measures the correction when the owner graded (the owner's number minus the grade the owner saw), one row per
// grade; the claude_vs_you tile and the calibration measure Claude's current score against the owner's latest grade.
// ?1 the window start, ?2 the caller's universe. One row per owner grade, as GAP_SQL counts them.
export const GAP_BY_DAYS = 7;
export const GAP_BY_MEASURES = "gap when you graded: your number minus the grade you saw (correction size)";
const gapBySql = (live) => Object.freeze({
  coverage: `SELECT COALESCE(f.ticker, i.ticker) AS company, f.owner_score AS owner, g.score AS score
  FROM feedback f JOIN items i ON i.id = f.item_id JOIN grades g ON g.id = f.grade_id
 WHERE f.created_at >= ?1 AND f.universe_id = ?2 AND f.owner_score IS NOT NULL AND g.score IS NOT NULL${andLive(live, "f", "coverage")}`,
  aux: `SELECT COALESCE(g.entity, i.entity_name) AS company, f.owner_score AS owner, g.score AS score
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id JOIN aux_grades g ON g.id = f.grade_id
 WHERE f.created_at >= ?1 AND f.universe_id = ?2 AND f.owner_score IS NOT NULL AND g.score IS NOT NULL${andLive(live, "f", "aux")}`,
});
export const GAP_BY_SQL = gapBySql(true);
export const GAP_BY_SQL_OFF = gapBySql(false); // LABEL_REMOVE=off
// [{ key, n, mean_signed, mean_abs, within_10 }], most rows first, then by key. within_10: |owner - Claude| under
// DIRECTION_POINTS (under 10 points apart).
function gapGroups(rows, keyOf) {
  const m = new Map();
  for (const r of rows) {
    const k = String(keyOf(r) ?? "-");
    const d = Number(r.owner) - Number(r.score);
    if (!Number.isFinite(d)) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(d);
  }
  return [...m.entries()].map(([key, ds]) => ({ key, n: ds.length, mean_signed: round1(ds.reduce((a, b) => a + b, 0) / ds.length),
    mean_abs: round1(ds.reduce((a, b) => a + Math.abs(b), 0) / ds.length), within_10: ds.filter((d) => Math.abs(d) < DIRECTION_POINTS).length }))
    .sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
const gapByOf = (res) => {
  const rows = res?.results || [];
  return { by_company: gapGroups(rows, (r) => r.company), by_zone: gapGroups(rows, (r) => labelFor(Number(r.owner))) };
};

const gapRows = (res) => (res?.results || []).map((r) => ({ week: r.week, n: Number(r.n), mean_signed: round1(Number(r.mean_signed)), mean_abs: round1(Number(r.mean_abs)) }));

// GET /v1/tune/state: six reads, no write. The lift as the views would compute it now (not
// through loadLift's cache), the weekly gap of the caller's universe and the last 7 days' gap by
// company and by the owner's zone (gap_by). A query's universe is never read.
export async function tuneStateRoute(env, url, who, { now = Date.now() } = {}) {
  if (!ownerGradesOn(env)) return json({ error: OWNER_GRADES_OFF }, 409);
  const db = env.DB;
  const since = nowIso(now - TUNE.MAX_AGE_DAYS * DAY);
  const live = labelRemoveOn(env);
  const LIFT = liftLabelsSql({ owner: true, live });
  const GAP = live ? GAP_SQL : GAP_SQL_OFF, GAP_BY = live ? GAP_BY_SQL : GAP_BY_SQL_OFF;
  const cov = await db.prepare(LIFT.coverage).bind(since).all();
  const aux = await db.prepare(LIFT.aux).bind(since).all();
  const lift = buildLift({ coverage: cov?.results || [], aux: aux?.results || [] }, { now });
  const universe = universeOf(who);
  const from = nowIso(now - GAP_WEEKS * 7 * DAY);
  const g1 = await db.prepare(GAP.coverage).bind(from, universe).all();
  const g2 = await db.prepare(GAP.aux).bind(from, universe).all();
  const weekFrom = nowIso(now - GAP_BY_DAYS * DAY);
  const b1 = await db.prepare(GAP_BY.coverage).bind(weekFrom, universe).all();
  const b2 = await db.prepare(GAP_BY.aux).bind(weekFrom, universe).all();
  return json({
    switch: "on",
    lift_switch: liftOn(env) ? "on" : "off",
    as_of: lift.as_of,
    params: LIFT_PARAMS,
    labels_in_force: lift.labels_in_force,
    scopes: lift.scopes.slice(0, LIFT_MAX_SCOPES),
    gap: { coverage: gapRows(g1), aux: gapRows(g2) },
    gap_by: { days: GAP_BY_DAYS, measures: GAP_BY_MEASURES, coverage: gapByOf(b1), aux: gapByOf(b2) },
  });
}
