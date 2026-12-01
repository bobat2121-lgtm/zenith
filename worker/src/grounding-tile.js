// The daily tile "Every figure is quoted (shadow)" (figures_quoted, run by ledger-checks.js). It reads the grade
// checks of one UTC day (grade-checks.js writes them after each submit) and the day's grounding envelopes, and
// reports per pipeline. A report only: no grade, card, feed or grader byte depends on it; never red.
//   off     GRADE_CHECKS unset, "off" or unknown: ok, value 0, detail { mode: "off" }, no statement.
//   shadow  per pipeline (coverage, aux):
//           - recording health only while the pipeline's checks are young: until 14 days after its first
//             grade_checks row (its auto-check start), the part is exactly { checked, unchecked, mode, shadow_days }
//             and its flag counts stay out of the value and of the detail;
//           - after that, the full counts: graded, checked, sent (grades that carried facts), with_figures (scored
//             40 or more with a figure), unquoted (a figure not held by a fact or a text the grader was shown),
//             quoted_unseen (a figure held only by text the grader was not shown, counted apart), auto_all,
//             entity_absent, trap_only, rules_unknown; and, only 14 days after the pipeline's fact shadow start
//             (meta grounding_shadow_since_<pipeline>), the fact counts facts_ok, facts_bad, facts_grader and the
//             CLI's hold counts holds { submits, sent, held, released, noted } from ground_submits.
//           value / expect: while any pipeline is recording only, its checked / graded grades (no flag); else
//           unquoted / with_figures over both pipelines.
//           Status: warn when a pipeline graded and none was checked (not_recording), when a grade of the day has
//           no check row (unchecked), or when the shown holds released more than 10% of 20 or more sent; else ok.
//           The flag counts never move the status.
//           A pipeline with no check row ever and no grade of the day is idle: it reports { checked: 0, unchecked: 0,
//           mode, shadow_days: null } and holds no other pipeline's counts back.
//   time    the tile answers within FIGURES_TIMEOUT_MS: a read that never answers gives error { skipped: "time" }, so
//           the daily tick goes on to its 'ran' row and the stages after it.
//   start   a real (not dry) run writes meta grounding_shadow_since_<pipeline> once (insert, ignore on conflict) on
//           the first day a live (shadow) check row of that pipeline carried facts: the time of the first such row.
// Imports nothing.

export const SHADOW_MS = 14 * 86_400_000;
export const FIGURES_TIMEOUT_MS = 8_000;
export const HOLDS_WARN_SENT = 20;
export const HOLDS_WARN_SHARE = 0.1;
export const PIPELINES = Object.freeze(["coverage", "aux"]);
export const SHADOW_KEYS = Object.freeze({ coverage: "grounding_shadow_since_coverage", aux: "grounding_shadow_since_aux" });

// The tile's mode from the GRADE_CHECKS switch (trimmed, lower-cased): "shadow", else "off".
export const tileMode = (env) => (String(env?.GRADE_CHECKS ?? "").trim().toLowerCase() === "shadow" ? "shadow" : "off");

// ?1 day start, ?2 next day start, ?3 universe. Plans: grade_checks_at range; idx_grades_graded_at range; the grade
// check by its unique (pipeline, grade_id, v) index; aux grades by primary key above ?4.
export const FIGURES_TILE_SQL = Object.freeze({
  day: `SELECT pipeline, COUNT(*) AS checked, SUM(sent_facts) AS sent,
       SUM(CASE WHEN score >= 40 AND figures > 0 THEN 1 ELSE 0 END) AS with_figures,
       SUM(CASE WHEN score >= 40 AND figures > figures_seen THEN 1 ELSE 0 END) AS unquoted,
       SUM(CASE WHEN score >= 40 AND figures_ok > figures_seen THEN 1 ELSE 0 END) AS quoted_unseen,
       SUM(CASE WHEN score >= 40 AND figures > 0 AND figures_auto >= figures THEN 1 ELSE 0 END) AS auto_all,
       SUM(facts_ok) AS facts_ok, SUM(facts_bad) AS facts_bad, SUM(facts_grader) AS facts_grader,
       SUM(entity = 'absent') AS entity_absent, SUM(entity = 'trap_only') AS trap_only, SUM(rules_unknown > 0) AS rules_unknown,
       MIN(CASE WHEN sent_facts = 1 THEN at END) AS first_sent
  FROM grade_checks WHERE at >= ?1 AND at < ?2 AND +universe_id = ?3 AND +mode = 'shadow' GROUP BY pipeline`,
  coverage: `SELECT COUNT(*) AS graded,
       SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM grade_checks k WHERE k.pipeline = 'coverage' AND k.grade_id = g.id) THEN 1 ELSE 0 END) AS unchecked
  FROM grades g WHERE g.graded_at >= ?1 AND g.graded_at < ?2 AND +g.universe_id = ?3`,
  // aux_grades has no graded_at index: its day starts above the newest aux grade checked before the day (?4).
  auxFloor: "SELECT COALESCE(MAX(grade_id), 0) AS n FROM grade_checks WHERE pipeline = 'aux' AND at < ?1",
  aux: `SELECT COUNT(*) AS graded,
       SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM grade_checks k WHERE k.pipeline = 'aux' AND k.grade_id = g.id) THEN 1 ELSE 0 END) AS unchecked
  FROM aux_grades g WHERE g.id > ?4 AND +g.graded_at >= ?1 AND +g.graded_at < ?2 AND +g.universe_id = ?3`,
  // ?1 pipeline, ?2 universe: whether the pipeline has any check row, by its unique index (one row read when it has).
  any: "SELECT 1 AS n FROM grade_checks WHERE pipeline = ?1 AND +universe_id = ?2 LIMIT 1",
  // ?1 pipeline, ?2 universe: the pipeline's auto-check start (its first check row, any mode), by the at index; run
  // only after `any` found a row, so the walk stops at that pipeline's first row.
  start: "SELECT at FROM grade_checks WHERE +pipeline = ?1 AND +universe_id = ?2 ORDER BY at LIMIT 1",
  holds: `SELECT pipeline, COUNT(*) AS submits, TOTAL(sent) AS sent, TOTAL(held) AS held, TOTAL(released) AS released, TOTAL(noted) AS noted
  FROM ground_submits WHERE at >= ?1 AND at < ?2 AND +universe_id = ?3 AND +pipeline IN ('coverage','aux') GROUP BY pipeline`,
  since: `SELECT key, value FROM meta WHERE key IN ('${SHADOW_KEYS.coverage}', '${SHADOW_KEYS.aux}')`,
  sinceOnce: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING",
});

const DAY_MS = 86_400_000;
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const isoMs = (v) => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
const daysSince = (ms, now) => (ms == null ? null : Math.max(0, Math.floor((now - ms) / DAY_MS)));
const rowsOf = async (st) => (await st.all())?.results || [];

// c: the checks' context ({ db, now, day, dry, universe, figures: tileMode(env) }). Returns { status, value, expect, detail };
// a read that throws rejects (runChecks writes it as error), a read that never answers gives error { skipped: "time" }.
export async function figuresQuotedCheck(c, { timeoutMs = FIGURES_TIMEOUT_MS } = {}) {
  if (c?.figures !== "shadow") return { status: "ok", value: 0, expect: 0, detail: { mode: "off" } };
  const LATE = Symbol("late");
  let timer;
  const work = shadowTile(c);
  work.catch(() => {}); // a failure after the timer has nobody to tell
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(LATE), timeoutMs); });
  try {
    const r = await Promise.race([work, late]);
    return r === LATE ? { status: "error", value: null, expect: null, detail: { skipped: "time" } } : r;
  } finally {
    clearTimeout(timer);
  }
}

async function shadowTile(c) {
  const db = c.db;
  const now = Number.isFinite(c.now) ? c.now : Date.now();
  const lo = `${c.day}T00:00:00.000Z`;
  const hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const S = FIGURES_TILE_SQL;

  const day = Object.fromEntries((await rowsOf(db.prepare(S.day).bind(lo, hi, c.universe))).map((r) => [r.pipeline, r]));
  const holds = Object.fromEntries((await rowsOf(db.prepare(S.holds).bind(lo, hi, c.universe))).map((r) => [r.pipeline, r]));
  const since = Object.fromEntries((await rowsOf(db.prepare(S.since))).map((r) => [r.key, r.value]));
  const auxFloor = n((await db.prepare(S.auxFloor).bind(lo).first())?.n);
  const graded = {
    coverage: (await db.prepare(S.coverage).bind(lo, hi, c.universe).first()) || {},
    aux: (await db.prepare(S.aux).bind(lo, hi, c.universe, auxFloor).first()) || {},
  };

  const detail = { mode: "shadow", unchecked: 0, not_recording: 0 };
  const recording = { value: 0, expect: 0, any: false };
  let unquoted = 0, withFigures = 0, holdsWarn = 0;
  for (const p of PIPELINES) {
    const r = day[p] || {};
    const checked = n(r.checked), unchecked = n(graded[p].unchecked), gradedN = n(graded[p].graded);
    const hasRows = (await db.prepare(S.any).bind(p, c.universe).first()) != null;
    const start = hasRows ? isoMs((await db.prepare(S.start).bind(p, c.universe).first())?.at) : null;
    let factsSince = isoMs(since[SHADOW_KEYS[p]]) == null ? null : since[SHADOW_KEYS[p]];
    // The fact shadow starts on the first day a live check row carried facts.
    if (factsSince == null && n(r.sent) > 0 && isoMs(r.first_sent) != null && !c.dry) {
      try {
        await db.prepare(S.sinceOnce).bind(SHADOW_KEYS[p], r.first_sent).run();
        factsSince = r.first_sent;
      } catch { detail.shadow_since_unsaved = 1; }
    }
    detail.unchecked += unchecked;
    if (gradedN > 0 && checked === 0) detail.not_recording += 1;
    const shadowDays = daysSince(start, now);
    if (start == null || now - start < SHADOW_MS) {
      // Recording health only: no flag count reaches the value or the detail.
      detail[p] = { checked, unchecked, mode: "shadow", shadow_days: shadowDays };
      if (start == null && gradedN === 0) continue; // idle: no check row ever and nothing graded
      recording.any = true;
      recording.value += checked;
      recording.expect += gradedN;
      continue;
    }
    const part = { graded: gradedN, checked, unchecked, mode: "shadow", shadow_days: shadowDays, sent: n(r.sent), with_figures: n(r.with_figures),
      unquoted: n(r.unquoted), quoted_unseen: n(r.quoted_unseen), auto_all: n(r.auto_all), entity_absent: n(r.entity_absent),
      trap_only: n(r.trap_only), rules_unknown: n(r.rules_unknown), shadow_since: factsSince, facts_days: daysSince(isoMs(factsSince), now) };
    const factsMs = isoMs(factsSince);
    if (factsMs != null && now - factsMs >= SHADOW_MS) {
      const h = holds[p] || {};
      Object.assign(part, { facts_ok: n(r.facts_ok), facts_bad: n(r.facts_bad), facts_grader: n(r.facts_grader),
        holds: { submits: n(h.submits), sent: n(h.sent), held: n(h.held), released: n(h.released), noted: n(h.noted) } });
      if (part.holds.sent >= HOLDS_WARN_SENT && part.holds.released > HOLDS_WARN_SHARE * part.holds.sent) holdsWarn += 1;
    }
    detail[p] = part;
    unquoted += part.unquoted;
    withFigures += part.with_figures;
  }
  if (holdsWarn) detail.holds_released_high = holdsWarn;
  const status = detail.not_recording > 0 || detail.unchecked > 0 || holdsWarn > 0 ? "warn" : "ok";
  return recording.any
    ? { status, value: recording.value, expect: recording.expect, detail }
    : { status, value: unquoted, expect: withFigures, detail };
}
