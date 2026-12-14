// Raise-first tuning (grade ledger, lane C, GL-C5): the gentle lift of similar cards.
// OFF unless the secret RAISE_LIFT is exactly "on" (the owner's call, after reading
// GET /v1/admin/lift-preview). Unset, empty or any other value: no view reads a label for
// it and every view prepares the GL-C1 / GL-C3 text exactly.
//
// After 3 agreeing raises (High, Medium, Too low) on one source or one company, the owner's
// other, unlabelled cards of that source or company rank a few points higher. Part F's
// maths (tune-math.js), upward half only:
//   - Only raise labels count: a Low, Noise or Too high row, and a raise that moved nothing
//     (residual 0), is dropped before anything else, so it never changes any card. The
//     latest raise per card counts (coverage: item and ticker; auxiliary: item), at most
//     MAX_AGE_DAYS old, on a card that had a scored grade.
//   - A raise's residual is max(0, Part F's residual, its rank minus the score the owner
//     saw): the distance GL-C1 moved the card (to 70, or 90 for High).
//   - Scopes: the source (cap 6) and the company (coverage: the label's ticker; auxiliary:
//     entity_key; cap 4). scopeOffset unchanged: half-life 30 days, nothing until 3
//     agreeing raises, a ramp over 3 more. A scope's lift is max(0, its offset).
//   - A card with no owner label and a score under 90 gains min(8, source + company), and
//     never reaches 90. A labelled card is never lifted (its own label decides).
// Upward only: no view loses a card, no score, band or label is written, and the near-miss
// shelf and the Today strip keep every card (a lifted card there gets a badge only).
// Owner grades 1-100 (OWNER_GRADES exactly "on", checked inline here; owner-grades.js imports
// this module): the label reads add f.owner_score (LIFT_LABELS_OWNER_SQL), and a row carrying an
// owner grade o counts as a raise when o is above the score the owner saw, s, with residual
// min(o - s, 20), whatever its label; o <= s is never a raise. Off: today's reads and results.
// Label removal (LABEL_REMOVE, on unless "off"; label-live.js): the label reads and the preview's unlabelled test skip a
// removed label row, so the newest live row per card is the one in force. Off: the earlier reads.
// Imports tune-math.js, raise.js, lib.js and label-live.js only (the portal import rule, S18).
import { TUNE, residualOf, gradesInForce, scopeOffset, round1 } from "./tune-math.js";
import { RAISE_RANK, raiseWarnOnce } from "./raise.js";
import { json, nowIso, HELD_SQL, auxBandShownSql } from "./lib.js";
import { andLive, labelRemoveOn } from "./label-live.js";

// The one universe the label reads use until lib.js universeOf exists (phase 4).
export const LIFT_UNIVERSE = "u1";
const UNIVERSE_OK = /^u[0-9]{1,6}$/.test(LIFT_UNIVERSE);
// A scope key is inlined into SQL only when it matches this (tuning.js prefLock's rule).
export const LIFT_KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
export const LIFT_MAX_SCOPES = 200;      // per pipeline, largest lift first
export const LIFT_LABEL_LIMIT = 2000;    // newest label rows read per pipeline
export const LIFT_CACHE_MS = 60_000;     // the views' reads are cached per isolate
export const PREVIEW_CARD_CAP = 50;
const WINDOW_LIMIT = 2000;
const DAY = 86_400_000;
// The scopeOffset kind of each scope: the company uses Part F's entity cap.
const KIND = Object.freeze({ source: "source", company: "entity" });
const CARD_CAP10 = TUNE.CARD_CAP * 10;

export const liftOn = (env) => env?.RAISE_LIFT === "on";
// The lift's parameters, as GET /v1/admin/lift-preview and GET /v1/tune/state show them.
export const LIFT_PARAMS = Object.freeze({ k: TUNE.K, cap_source: TUNE.CAP.source, cap_company: TUNE.CAP[KIND.company], card_cap: TUNE.CARD_CAP,
  half_life_days: TUNE.H, max_age_days: TUNE.MAX_AGE_DAYS });
// For owner-grades.js, which reads the lift through this module only.
export { TUNE, round1 };

// L1, L2: the label rows of the last MAX_AGE_DAYS (?1), with the score of the grade the owner saw. owner: with
// f.owner_score; live (LABEL_REMOVE on, the default): a removed label row is left out before the LIMIT, so
// gradesInForce takes the newest live row per card.
const liftLabels = (owner, live) => Object.freeze({
  coverage: `SELECT /* gl-c */ f.id, f.item_id, f.ticker, f.label,${owner ? " f.owner_score," : ""} f.created_at, f.grade_id, g.score, i.source_key
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
 WHERE f.created_at >= ?1 AND f.universe_id = '${LIFT_UNIVERSE}'${andLive(live, "f", "coverage")} ORDER BY f.id DESC LIMIT ${LIFT_LABEL_LIMIT}`,
  aux: `SELECT /* gl-c */ f.id, f.item_id, f.label,${owner ? " f.owner_score," : ""} f.created_at, f.grade_id, g.score, i.source_key, i.entity_key
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
 WHERE f.created_at >= ?1 AND f.universe_id = '${LIFT_UNIVERSE}'${andLive(live, "f", "aux")} ORDER BY f.id DESC LIMIT ${LIFT_LABEL_LIMIT}`,
});
export const LIFT_LABELS_SQL = liftLabels(false, true);
// The same reads with the owner's 1-100 grade (OWNER_GRADES=on only; it needs migration 0027).
export const LIFT_LABELS_OWNER_SQL = liftLabels(true, true);
// Their LABEL_REMOVE=off forms: the text before label removal (no read of label_removals).
export const LIFT_LABELS_OFF_SQL = liftLabels(false, false);
export const LIFT_LABELS_OWNER_OFF_SQL = liftLabels(true, false);
// liftLabelsSql({ owner, live }) -> the label reads of that mode.
export const liftLabelsSql = ({ owner = false, live = true } = {}) =>
  (owner ? (live ? LIFT_LABELS_OWNER_SQL : LIFT_LABELS_OWNER_OFF_SQL) : (live ? LIFT_LABELS_SQL : LIFT_LABELS_OFF_SQL));
// OWNER_GRADES exactly "on" (owner-grades.js ownerGradesOn, written inline to keep this module's imports).
const ownerMode = (env) => env?.OWNER_GRADES === "on";

const num = (x) => (x === null || x === undefined || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : null);
const rankOf = (label) => (typeof label === "string" && Object.hasOwn(RAISE_RANK, label) ? RAISE_RANK[label] : null);
const pipeOf = (p) => (p === "aux" ? "aux" : "coverage");

// The raise rows of one pipeline, each with its residual r > 0. Everything else is dropped here.
// A row carrying an owner grade (the owner-grade reads only) is a raise when the grade is above
// the score the owner saw, with r = min(o - s, TUNE.R), whatever its label.
function raiseRows(rows, pipeline) {
  const out = [];
  for (const row of rows || []) {
    const o = num(row?.owner_score);
    const rank = o === null ? rankOf(row?.label) : null;
    const s = num(row?.score);
    if ((o === null && rank === null) || row.grade_id === null || row.grade_id === undefined || s === null) continue;
    const r = o !== null ? (o > s ? Math.min(o - s, TUNE.R) : 0) : Math.max(0, residualOf({ label: row.label, score: s }) ?? 0, rank - s);
    if (!(r > 0)) continue;
    out.push({ id: Number(row.id), universe_id: LIFT_UNIVERSE, pipeline, item_id: row.item_id, ticker: pipeline === "aux" ? null : row.ticker ?? null,
      label: row.label, created_at: row.created_at, grade_id: row.grade_id, score: s, source_key: row.source_key ?? null,
      entity_key: pipeline === "aux" ? row.entity_key ?? null : null, lift_r: r });
  }
  return out;
}

function addTo(map, key, g) {
  if (key === null || key === undefined || key === "") return;
  const k = String(key);
  if (!map.has(k)) map.set(k, []);
  map.get(k).push(g);
}

// The scopes of one pipeline: [{ pipeline, scope_kind, scope_key, lift, n_labels, n_agree }].
function pipelineScopes(rows, pipeline, now) {
  // gradesInForce takes the latest row per card and the age limit; it recomputes r with
  // Part F's residual, so the raise residual is put back after it.
  const inForce = gradesInForce(raiseRows(rows, pipeline), { now }).map((g) => ({ ...g, r: g.lift_r }));
  const source = new Map(), company = new Map(), latestOfItem = new Map();
  for (const g of inForce) {
    const k = String(g.item_id);
    const prev = latestOfItem.get(k);
    if (!prev || g.id > prev.id) latestOfItem.set(k, g); // an item labelled under two tickers counts once for its source
    addTo(company, pipeline === "aux" ? g.entity_key : g.ticker, g);
  }
  for (const g of latestOfItem.values()) addTo(source, g.source_key, g);
  const scopes = [];
  for (const [scope_kind, map] of [["source", source], ["company", company]]) {
    for (const [scope_key, grades] of map) {
      const o = scopeOffset(grades.map((g) => ({ r: g.r, age: g.age })), { kind: KIND[scope_kind] });
      scopes.push({ pipeline, scope_kind, scope_key, lift: Math.max(0, o.from_grades), n_labels: o.n_grades, n_agree: o.n_agree });
    }
  }
  return { inForce: inForce.length, scopes };
}

// buildLift({ coverage: L1 rows, aux: L2 rows }, { now }) -> the lift in force.
//   { as_of, labels_in_force: { coverage, aux } (raise labels the lift counts), scopes (every
//   scope with a lift above 0, largest first, each with applied: false when its key was
//   skipped or it was past LIFT_MAX_SCOPES), skipped_keys, truncated,
//   coverage / aux: { source, company }: Map key -> lift in tenths of a point (applied scopes) }
export function buildLift(rows = {}, { now = Date.now() } = {}) {
  const out = { as_of: nowIso(now), labels_in_force: {}, scopes: [], skipped_keys: 0, truncated: 0 };
  for (const pipeline of ["coverage", "aux"]) {
    const { inForce, scopes } = pipelineScopes(rows[pipeline], pipeline, now);
    out.labels_in_force[pipeline] = inForce;
    const lifted = scopes.filter((s) => s.lift > 0)
      .sort((a, b) => b.lift - a.lift || (a.scope_kind === b.scope_kind ? 0 : a.scope_kind === "source" ? -1 : 1) || (a.scope_key < b.scope_key ? -1 : a.scope_key > b.scope_key ? 1 : 0));
    const maps = { source: new Map(), company: new Map() };
    let n = 0;
    for (const s of lifted) {
      s.applied = false;
      if (!LIFT_KEY_RE.test(s.scope_key)) out.skipped_keys++;
      else if (n >= LIFT_MAX_SCOPES) out.truncated++;
      else { n++; s.applied = true; maps[s.scope_kind].set(s.scope_key, Math.round(s.lift * 10)); }
    }
    out[pipeline] = maps;
    out.scopes.push(...lifted);
  }
  out.scopes.sort((a, b) => b.lift - a.lift);
  return out;
}

// scopeStats(rows, pipeline, { source, company }, { now }) -> { source: { key, lift, n_agree }, company: { ... } }:
// one card's two scopes over label rows (L1 or L2, or their owner-grade forms), every scope counted
// (a lift of 0 included), lift in points to one decimal; { key, lift: 0, n_agree: 0 } with no raise
// in force. Pure: it reads nothing.
export function scopeStats(rows, pipeline, keys = {}, { now = Date.now() } = {}) {
  const { scopes } = pipelineScopes(rows, pipeOf(pipeline), now);
  const one = (kind) => {
    const v = keys?.[kind];
    const key = v === null || v === undefined || v === "" ? null : String(v);
    const s = key === null ? null : scopes.find((x) => x.scope_kind === kind && x.scope_key === key);
    return { key, lift: s ? round1(s.lift) : 0, n_agree: s ? s.n_agree : 0 };
  };
  return { source: one("source"), company: one("company") };
}

// The SQL CASE of one scope kind, in tenths: CASE <expr> WHEN 'key' THEN 18 ... ELSE 0 END.
function caseSql(expr, map) {
  const arms = [];
  for (const [k, v] of map || []) if (LIFT_KEY_RE.test(k) && Number.isInteger(v) && v > 0) arms.push(`WHEN '${k}' THEN ${v}`);
  return arms.length ? `CASE ${expr} ${arms.join(" ")} ELSE 0 END` : "";
}

// liftSql(lift, { pipeline, score, label, source, company }) -> the For You score SQL with the
// lift added: score + min(8, source + company, 89 - g.score) for an unlabelled card scored
// under 90, else + 0. Every number is an integer count of tenths, so SQL and cardLift add the
// same doubles. No bind is added. With no scope in force it returns `score` unchanged.
export function liftSql(lift, { pipeline = "coverage", score, label, source, company }) {
  const p = lift?.[pipeOf(pipeline)];
  const src = caseSql(source, p?.source), co = caseSql(company, p?.company);
  if (!src && !co) return score;
  const sum = [src, co].filter(Boolean).join(" + ");
  return `(${score} + CASE WHEN ${label} IS NOT NULL OR g.score IS NULL THEN 0 ELSE MAX(0, MIN(${CARD_CAP10}, ${sum}, CASE WHEN g.score >= ${TUNE.LEAD} THEN 0 ELSE (${TUNE.LEAD - 1} - g.score) * 10 END)) / 10.0 END)`;
}

// cardLift({ pipeline, label, score, source_key, ticker | entity_key }, lift) -> the points a card
// gains (one decimal, >= 0): the rule liftSql writes in SQL. ticker: the shown grade's ticker.
export function cardLift(card, lift) {
  const p = lift?.[pipeOf(card?.pipeline)];
  if (!p || (card.label !== null && card.label !== undefined)) return 0;
  const s = num(card.score);
  if (s === null || s >= TUNE.LEAD) return 0;
  // The same arms caseSql writes: a safe key with a positive whole number of tenths.
  const arm = (map, v) => {
    const k = v === null || v === undefined ? "" : String(v);
    const x = LIFT_KEY_RE.test(k) ? map?.get(k) : 0;
    return Number.isInteger(x) && x > 0 ? x : 0;
  };
  const src = arm(p.source, card.source_key);
  const co = arm(p.company, pipeOf(card.pipeline) === "aux" ? card.entity_key : card.ticker);
  if (!src && !co) return 0;
  const a10 = Math.max(0, Math.min(CARD_CAP10, src + co, (TUNE.LEAD - 1 - s) * 10));
  return a10 / 10;
}

// The Today section of a lifted card: the band of its placed score, never lower than its own.
const ORDER = ["reject", "borderline", "digest", "lead"];
export function liftedBand(band, placed) {
  const i = ORDER.indexOf(band);
  if (i < 0 || !Number.isFinite(placed)) return band;
  const j = placed >= 90 ? 3 : placed >= 70 ? 2 : placed >= 40 ? 1 : 0;
  return ORDER[Math.max(i, j)];
}

// loadLift(env, { now }) -> the lift in force, or null. Two statements (L1, L2; their owner-grade
// forms with OWNER_GRADES=on), cached per D1 binding and per mode for LIFT_CACHE_MS, so a switch
// flip never serves the other mode's lift; any failure warns once and answers null (the view is
// built without a lift).
const cache = new WeakMap();
export async function loadLift(env, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db || typeof db !== "object" || !UNIVERSE_OK) return null;
  const live = labelRemoveOn(env);
  const mode = `${ownerMode(env) ? "on" : "off"}${live ? "" : "+removals-off"}`;
  const hit = cache.get(db)?.[mode];
  if (hit && now >= hit.at && now - hit.at < LIFT_CACHE_MS) return hit.lift;
  try {
    const since = nowIso(now - TUNE.MAX_AGE_DAYS * DAY);
    const sql = liftLabelsSql({ owner: ownerMode(env), live });
    const cov = await db.prepare(sql.coverage).bind(since).all();
    const aux = await db.prepare(sql.aux).bind(since).all();
    const lift = buildLift({ coverage: cov?.results || [], aux: aux?.results || [] }, { now });
    cache.set(db, { ...cache.get(db), [mode]: { at: now, lift } });
    return lift;
  } catch (e) {
    raiseWarnOnce("lift", e);
    return null;
  }
}

// --- GET /v1/admin/lift-preview (admin; read-only; works with the switch off) ---------------------
// The cards of the last `days` days (default 14, 1-30) a lift would move: unlabelled, scored
// under 90, of a lifted source or company, and only cards For You can show (the feed's hides:
// skipped, held, muted source; on aux the band and rival-twin hides). The mute and demote
// fragments (tuning.js MUTED_SQL, DEMOTED_SQL) are passed in, the near-miss.js pattern; a
// demoted source's card is counted at its For You score. Read only when some scope has a lift.
// The unary + on the IN columns keeps the planner on the first-seen index inside the window.
const muteSql = (muted) => (typeof muted === "string" && muted ? `AND i.source_key NOT IN ${muted}` : "");
const demotedCol = (demoted) => (typeof demoted === "string" && demoted ? `(i.source_key IN ${demoted})` : "0");
export function previewWindowSql(pipeline, { muted, demoted, live = true } = {}) {
  return pipeOf(pipeline) === "aux"
    ? `SELECT /* gl-c */ i.id AS item_id, i.entity_key, i.source_key, g.score, ${demotedCol(demoted)} AS demoted
  FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND i.state != 'skipped' AND g.score IS NOT NULL AND g.score < ${TUNE.LEAD}
   AND (+i.source_key IN (SELECT value FROM json_each(?2)) OR +i.entity_key IN (SELECT value FROM json_each(?3)))
   AND NOT ${HELD_SQL("i.")}
   AND ${auxBandShownSql("i", "g.band")}
   ${muteSql(muted)}
   AND NOT EXISTS (SELECT 1 FROM aux_feedback f WHERE f.item_id = i.id${andLive(live, "f", "aux")})
 ORDER BY i.nm_first_seen DESC LIMIT ${WINDOW_LIMIT}`
    : `SELECT /* gl-c */ i.id AS item_id, i.ticker, i.source_key, g.score, ${demotedCol(demoted)} AS demoted
  FROM items i JOIN grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND i.state != 'skipped' AND g.score IS NOT NULL AND g.score < ${TUNE.LEAD}
   AND (i.source_key IN (SELECT value FROM json_each(?2)) OR +i.ticker IN (SELECT value FROM json_each(?3)))
   AND NOT ${HELD_SQL("i.")}
   ${muteSql(muted)}
   AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id AND f.ticker = g.ticker${andLive(live, "f", "coverage")})
 ORDER BY i.nm_first_seen DESC LIMIT ${WINDOW_LIMIT}`;
}

function clampInt(raw, def, lo, hi) {
  if (raw === null || raw === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.trunc(n))) : def;
}

// liftPreview(env, url, { tickers, muted, demoted, demotePoints }) -> the preview. The 70 line is
// crossed at the For You score, (score - demote points) + lift, as the feed's floor.
// would_leave_for_you_70 counts the cards the lift as of one day earlier (the same labels, those
// made since left out) placed at 70 or more and today's lift does not: the fade, shown before
// the switch is turned on.
export async function liftPreview(env, url, deps = {}) {
  const days = clampInt(url.searchParams.get("days"), 14, 1, 30);
  const now = Date.now();
  const db = env.DB;
  // One day more than the lift reads, so the view of one day earlier has every label it had.
  const since = nowIso(now - (TUNE.MAX_AGE_DAYS + 1) * DAY);
  const rows = {};
  // With OWNER_GRADES=on the owner-grade reads, so the preview measures the lift the views use.
  const live = labelRemoveOn(env);
  const sql = liftLabelsSql({ owner: ownerMode(env), live });
  for (const p of ["coverage", "aux"]) rows[p] = UNIVERSE_OK ? (await db.prepare(sql[p]).bind(since).all()).results || [] : [];
  const lift = buildLift(rows, { now });
  const dayAgo = now - DAY;
  const older = (list) => list.filter((r) => Date.parse(r.created_at) <= dayAgo);
  const before = buildLift({ coverage: older(rows.coverage), aux: older(rows.aux) }, { now: dayAgo });
  const universe = Array.isArray(deps.tickers) ? new Set(deps.tickers) : null;
  const demotePoints = Number.isFinite(deps.demotePoints) && deps.demotePoints > 0 ? deps.demotePoints : 0;
  const zero = () => ({ coverage: 0, aux: 0 });
  const out = {
    switch: liftOn(env) ? "on" : "off", as_of: nowIso(now), window_days: days,
    params: LIFT_PARAMS,
    labels_in_force: lift.labels_in_force,
    scopes: lift.scopes.slice(0, LIFT_MAX_SCOPES),
    cards_checked: zero(), would_move: zero(), would_enter_for_you_70: zero(), would_leave_for_you_70: zero(),
    max_move: 0, moved_down: 0, skipped_keys: lift.skipped_keys, truncated: lift.truncated, cards: [],
  };
  const cards = [];
  for (const p of ["coverage", "aux"]) {
    const keys = (kind) => [...new Set([...lift[p][kind].keys(), ...before[p][kind].keys()])];
    const sources = keys("source"), companies = keys("company");
    if (!sources.length && !companies.length) continue;
    const res = await db.prepare(previewWindowSql(p, { ...deps, live })).bind(nowIso(now - days * DAY), JSON.stringify(sources), JSON.stringify(companies)).all();
    for (const r of res.results || []) {
      if (p === "coverage" && universe && !universe.has(r.ticker)) continue;
      const card = { pipeline: p, label: null, score: r.score, source_key: r.source_key, ticker: r.ticker, entity_key: r.entity_key };
      const lifted = cardLift(card, lift), was = cardLift(card, before);
      const s = Number(r.score);
      // The For You score before the lift: a demoted source's card counts its demote points lower.
      const demoted = Number(r.demoted) === 1;
      const fy = s - (demoted ? demotePoints : 0);
      const crosses = fy < 70 && fy + lifted >= 70;
      out.cards_checked[p]++;
      if (lifted < 0) out.moved_down++;
      if (lifted > 0) out.would_move[p]++;
      if (crosses) out.would_enter_for_you_70[p]++;
      if (fy + was >= 70 && fy + lifted < 70) out.would_leave_for_you_70[p]++;
      if (lifted > out.max_move) out.max_move = lifted;
      if (lifted > 0) {
        cards.push({ pipeline: p, item_id: r.item_id, ...(p === "aux" ? { entity_key: r.entity_key } : { ticker: r.ticker }), source_key: r.source_key,
          score: s, lifted, placed: round1(s + lifted), crosses_70: crosses, demoted });
      }
    }
  }
  cards.sort((a, b) => b.lifted - a.lifted || b.item_id - a.item_id);
  out.cards = cards.slice(0, PREVIEW_CARD_CAP);
  return json(out);
}
