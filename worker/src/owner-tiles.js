// Two daily tiles of the ledger checks (ledger-checks.js runs them; read-only, nothing here reaches the grader).
//   claude_vs_you "Claude vs you": the owner's latest grade per card and ticker against Claude's current score
//                 (owner-monitor.js): count, mean signed gap, mean absolute gap and the share under 10 points apart,
//                 by company and by the owner's zone, plus agreement over labels alone. With OWNER_NUMBER not off, the
//                 numbered cards are also split by the arm of the run that made Claude's current grade (grade_stamps
//                 labels_read_id -> grader_reads.at -> lesson_arms): "number", "range", "mixed" (the run's label reads
//                 fell in both arms, an hour turned between them) or "none" (no arm logged). by_arm.diff compares
//                 the two arms: the mean absolute gap of "number" minus "range", a 90% bootstrap range over cards, and
//                 the verdict "too few to tell" while either arm has under ARM_MIN cards or the range holds 0.
//                 Always ok: it reports, it never judges. value: numbered cards; expect: null.
//   test_capacity "Test capacity": for the checked UTC day and the day before, the test grades stored (replay_grades),
//                 the grading runs, the idle runs (every claim of the run returned nothing) and the drained runs (the
//                 run graded live items and both its coverage and auxiliary claims came back empty at least once).
//                 Today a test claim is taken only in an idle run, so the value counts idle runs alone; drained runs
//                 are shown in the detail as the capacity once tail grading ships (CAPACITY_COUNTS_DRAINED then
//                 turns them into the value). value: test-capable runs of the day; expect 2. The alarm: the grader ran
//                 on both days and had under 2 test-capable runs on each, or a replay is armed and no test grade was
//                 stored on either day. It is warn (with detail alarm 1), not red: red stays for the record checks (a
//                 broken ledger), and this tile reports pace. Days with no run at all are the runs tile's to show.
import { monitorRows, vsYou, judged, gapStats } from "./owner-monitor.js";

const DAY = 86_400_000;
export const CAPACITY_MIN = 2;
// false until the drained-tail rule is deployed (a drained run cannot take a test claim before it).
export const CAPACITY_COUNTS_DRAINED = false;
export const ARM_MIN = 5;

export const TILE_SQL = Object.freeze({
  // ?1 pipeline, ?2 JSON array of grade ids: the arm of the labels read each grade's run made before it.
  arms: `SELECT s.grade_id, s.run_id, la.arm FROM grade_stamps s
  JOIN grader_reads r ON r.id = s.labels_read_id
  JOIN lesson_arms la ON la.universe_id = s.universe_id AND la.hour = substr(r.at, 1, 13) AND la.pipeline = s.pipeline
 WHERE s.pipeline = ?1 AND s.grade_id IN (SELECT value FROM json_each(?2))`,
  // ?1 JSON array of run ids: the runs whose label reads (either pipeline) fell in more than one arm.
  mixedRuns: `SELECT s.run_id FROM grade_stamps s
  JOIN grader_reads r ON r.id = s.labels_read_id
  JOIN lesson_arms la ON la.universe_id = s.universe_id AND la.hour = substr(r.at, 1, 13) AND la.pipeline = s.pipeline
 WHERE s.run_id IN (SELECT value FROM json_each(?1))
 GROUP BY s.run_id HAVING COUNT(DISTINCT la.arm) > 1`,
  // A replay waiting for test grades.
  armed: "SELECT COUNT(*) AS n FROM replays WHERE status = 'armed'",
  // ?1 from, ?2 to: test grades per UTC day.
  testGrades: "SELECT substr(graded_at, 1, 10) AS day, COUNT(*) AS n FROM replay_grades WHERE graded_at >= ?1 AND graded_at < ?2 GROUP BY day",
  // ?1 from, ?2 to, ?3 universe: one row per run first seen in the window (the last check of a run, "<run>:last", is no run).
  runs: `SELECT run_id, MIN(first_at) AS first_at, TOTAL(items) AS items,
       TOTAL(pipeline = 'coverage' AND empty_claims > 0) AS coverage_empty, TOTAL(pipeline = 'aux' AND empty_claims > 0) AS aux_empty
  FROM run_facts WHERE universe_id = ?3 AND first_at >= ?1 AND first_at < ?2 AND run_id NOT LIKE '%:last' GROUP BY run_id`,
});

const dayStart = (day) => `${day}T00:00:00.000Z`;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// grade id -> arm ("number" | "range" | "mixed"); a grade with no logged arm is absent.
async function armsOf(db, pipeline, gradeIds) {
  if (!gradeIds.length) return new Map();
  const rows = (await db.prepare(TILE_SQL.arms).bind(pipeline, JSON.stringify(gradeIds)).all())?.results || [];
  const runs = [...new Set(rows.map((r) => r.run_id).filter((x) => typeof x === "string" && x))];
  const mixed = new Set(runs.length ? ((await db.prepare(TILE_SQL.mixedRuns).bind(JSON.stringify(runs)).all())?.results || []).map((r) => r.run_id) : []);
  return new Map(rows.map((r) => [Number(r.grade_id), mixed.has(r.run_id) ? "mixed" : String(r.arm)]));
}

// A small seeded generator, so the bootstrap range of a day's tile is the same on every read.
function seeded(seed = 1) {
  let t = seed >>> 0;
  return () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}
const meanAbs = (gaps) => gaps.reduce((a, b) => a + Math.abs(b), 0) / gaps.length;
const r1 = (x) => Math.round(x * 10) / 10;
export const BOOT_N = 2000;
// The number arm against the range arm: mean |gap| of number minus range (negative: the number brings Claude closer),
// with a 90% bootstrap range over cards.
export function armDiff(numberGaps, rangeGaps) {
  const a = numberGaps.filter((g) => typeof g === "number"), b = rangeGaps.filter((g) => typeof g === "number");
  const out = { n_number: a.length, n_range: b.length, diff: null, range: null, verdict: "too few to tell" };
  if (!a.length || !b.length) return out;
  out.diff = r1(meanAbs(a) - meanAbs(b));
  if (a.length < ARM_MIN || b.length < ARM_MIN) return out;
  const rnd = seeded(1);
  const pick = (xs) => { const s = new Array(xs.length); for (let i = 0; i < xs.length; i++) s[i] = xs[Math.floor(rnd() * xs.length)]; return s; };
  const d = [];
  for (let k = 0; k < BOOT_N; k++) d.push(meanAbs(pick(a)) - meanAbs(pick(b)));
  d.sort((x, y) => x - y);
  out.range = [r1(d[Math.floor(0.05 * (BOOT_N - 1))]), r1(d[Math.ceil(0.95 * (BOOT_N - 1))])];
  if (out.range[0] > 0) out.verdict = "range closer";
  else if (out.range[1] < 0) out.verdict = "number closer";
  return out;
}

export async function claudeVsYouCheck(c) {
  const detail = {};
  let numbered = 0;
  for (const pipeline of ["coverage", "aux"]) {
    const rows = await monitorRows(c.db, pipeline, "", c.labelLive !== false); // LABEL_REMOVE: removed labels skipped
    const v = vsYou(rows, pipeline);
    numbered += v.n;
    // The arm split: only when the arm log exists (migration applied); a missing table leaves it out.
    const nums = judged(rows, pipeline).filter((r) => typeof r.gap === "number" && r.current_grade_id != null);
    try {
      const arms = await armsOf(c.db, pipeline, nums.map((r) => Number(r.current_grade_id)));
      const by = { number: [], range: [], mixed: [], none: [] };
      for (const r of nums) (by[arms.get(Number(r.current_grade_id))] || by.none).push(r);
      v.by_arm = { number: gapStats(by.number), range: gapStats(by.range), mixed: gapStats(by.mixed), none: gapStats(by.none),
        diff: armDiff(by.number.map((r) => r.gap), by.range.map((r) => r.gap)) };
    } catch { v.by_arm = null; }
    detail[pipeline] = v;
  }
  return { status: "ok", value: numbered, expect: null, detail };
}

export async function testCapacityCheck(c) {
  const prev = dayOf(Date.parse(dayStart(c.day)) - DAY);
  const from = dayStart(prev), to = new Date(Date.parse(dayStart(c.day)) + DAY).toISOString();
  const days = {};
  for (const d of [prev, c.day]) days[d] = { test_grades: 0, runs: 0, idle: 0, drained: 0 };
  for (const r of (await c.db.prepare(TILE_SQL.testGrades).bind(from, to).all())?.results || []) if (days[r.day]) days[r.day].test_grades = n0(r.n);
  for (const r of (await c.db.prepare(TILE_SQL.runs).bind(from, to, c.universe).all())?.results || []) {
    const d = days[String(r.first_at).slice(0, 10)];
    if (!d) continue;
    d.runs += 1;
    if (n0(r.items) === 0) d.idle += 1;
    else if (n0(r.coverage_empty) > 0 && n0(r.aux_empty) > 0) d.drained += 1;
  }
  const free = (d) => d.idle + (CAPACITY_COUNTS_DRAINED ? d.drained : 0);
  const today = days[c.day], before = days[prev];
  let armed = 0;
  try { armed = n0((await c.db.prepare(TILE_SQL.armed).first())?.n); } catch { armed = 0; }
  const ran = today.runs > 0 && before.runs > 0;
  const thin = ran && free(today) < CAPACITY_MIN && free(before) < CAPACITY_MIN;
  const starved = ran && armed > 0 && today.test_grades === 0 && before.test_grades === 0;
  const alarm = thin || starved;
  return { status: alarm ? "warn" : "ok", value: free(today), expect: CAPACITY_MIN,
    detail: { alarm: alarm ? 1 : 0, counts: CAPACITY_COUNTS_DRAINED ? "idle and drained runs" : "idle runs (drained: capacity once tail grading ships)",
      armed, starved: starved ? 1 : 0, day: today, day_before: before } };
}
