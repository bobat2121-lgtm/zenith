// Owner raises kept as standing examples. Every raise label (High, Medium or Too low on a card with a scored grade,
// that moved the card: residual above 0, the lift's own rule) becomes one sealed row of raise_examples, keyed by its
// label row, with its scope (company, source, the event type of the grade the analyst saw) and a frozen copy of the
// card's headline and title. No label or grade row is ever changed; whether a raise is still in force (the latest
// label of its card) is computed when read, from the sealed label rows.
//   cron : raiseExamplesTick, the last stage of the tick (index.js scheduled()). Silent: never console.log; a
//          failure warns once per tag per isolate with a fixed tag and the error's name only (a parse error
//          quotes its input, so no message is ever logged).
//   admin: GET /v1/admin/raise-examples?kind=coverage|aux[&subject=][&source=]: counts only, read-only, in every
//          mode.
//   tile : raise_kept "Every raise is kept as a standing example" (ledger-checks.js runs raiseKeptCheck).
// Switch (Worker secret) RAISE_EXAMPLES, trimmed and lower-cased: unset, off or anything unknown = off (no D1 call
// here except the admin route); record or on = capture each tick and the tile counts. Nothing here changes a byte
// any grader route answers.
import { json, nowIso } from "./lib.js";
import { RAISE_RANK, RAISE_LABELS } from "./raise.js";
import { residualOf } from "./tune-math.js";

// The one universe until a universe reader exists (the lift's).
export const RAISE_UNIVERSE = "u1";
export const CAPTURE_LIMIT = 200;      // label rows read per pipeline a tick
export const CAPTURE_TIMER_MS = 4000;  // the whole capture, both pipelines
export const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/; // the lift's key rule
export const EVENT_RE = /^[a-z0-9_:-]{1,40}$/i;
export const TITLE_KEEP = 300;
export const HEADLINE_KEEP = 160;
export const NAME_KEEP = 80;
export const EVENT_KEEP = 60;
export const V = 1;
export const IN_FORCE_LIMIT = 5000;    // in-force label rows read per pipeline by the admin route and the tile
export const SUBJECTS_MAX = 200;
export const GOLDEN_LIMIT = 500;
export const KEPT_YOUNG_MS = 15 * 60_000; // the tile leaves out labels younger than this (capture runs every 5 minutes)
const PIPELINES = Object.freeze(["coverage", "aux"]);

export function raiseMode(env) {
  const v = String(env?.RAISE_EXAMPLES ?? "").trim().toLowerCase();
  return v === "record" || v === "on" ? v : "off";
}
const auxSwitch = (env) => (String(env?.RAISE_EXAMPLES_AUX ?? "").trim().toLowerCase() === "on" ? "on" : "off");

const scoreOf = (x) => (x === null || x === undefined || x === "" || typeof x === "boolean" ? NaN : Number(x));
// How far the label moved its card: max(0, the tuning residual, the label's rank minus the score the analyst saw);
// 0 for a label that is not a raise or a card without a score.
export function raiseResidual(label, score) {
  const s = scoreOf(score);
  if (!RAISE_LABELS.includes(label) || !Number.isFinite(s)) return 0;
  return Math.max(0, residualOf({ label, score: s }) ?? 0, RAISE_RANK[label] - s);
}

// Clip by code points, so a surrogate pair is never split.
export const clipPoints = (s, n) => Array.from(String(s)).slice(0, n).join("");
const clipOrNull = (s, n) => (s === null || s === undefined ? null : clipPoints(s, n));

const warned = new Set();
function warnOnce(tag, e) {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`raise examples: ${tag} unavailable`, e?.name || "Error");
}
// Tests only: forget which tags warned.
export function resetRaiseWarnings() { warned.clear(); }

// The raise rule in SQL, for the labels high, medium and too_low on a grade the analyst saw.
const RAISE_MOVED = `f.grade_id IS NOT NULL AND g.score IS NOT NULL
   AND (f.label = 'too_low' OR (f.label = 'high' AND g.score < ${RAISE_RANK.high}) OR (f.label = 'medium' AND g.score < ${RAISE_RANK.medium}))`;

export const RAISE_SQL = Object.freeze({
  // The newest captured label id of one pipeline (covering unique index).
  cursor: "SELECT COALESCE(MAX(feedback_id), 0) AS n FROM raise_examples WHERE pipeline = ?1",
  // Raise labels after the cursor that moved their card: label rows by primary-key range, item and grade by primary
  // key. The score test is raiseResidual > 0 for these three labels (High below 90, Medium below 70, Too low on any
  // score), so every row read is one the stage writes and a label that moved nothing never holds the cursor back;
  // exampleValues stays the authority.
  candidates: {
    coverage: `SELECT f.id AS feedback_id, f.universe_id, f.item_id, COALESCE(f.ticker, i.ticker) AS subject, NULL AS subject_name, i.source_key,
       f.label, f.grade_id, f.created_at, g.score, g.band, g.event_type, i.title, i.headline
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
 WHERE f.id > ?1 AND f.label IN ('high','medium','too_low') AND ${RAISE_MOVED}
 ORDER BY f.id LIMIT ${CAPTURE_LIMIT}`,
    aux: `SELECT f.id AS feedback_id, f.universe_id, f.item_id, i.entity_key AS subject, COALESCE(g.entity, i.entity_name) AS subject_name, i.source_key,
       f.label, f.grade_id, f.created_at, g.score, g.band, g.event_type, i.title, i.headline
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
 WHERE f.id > ?1 AND f.label IN ('high','medium','too_low') AND ${RAISE_MOVED}
 ORDER BY f.id LIMIT ${CAPTURE_LIMIT}`,
  },
  // One per kept row, each its own batch call (19 parameters).
  insert: `INSERT INTO raise_examples (universe_id, pipeline, feedback_id, item_id, subject, subject_name, source_key, event_type, label, rank,
  seen_grade_id, seen_score, seen_band, residual, headline, title, labelled_at, at, v)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
ON CONFLICT (pipeline, feedback_id) DO NOTHING`,
  // The raise labels in force of one universe (?1): the latest label of each card (coverage: item and ticker;
  // aux: item), with the score of the grade the analyst saw and whether it was captured. ?2: null, or a time; a label
  // made at or after it is left out (the tile leaves out labels the capture stage may not have reached yet).
  inForce: {
    coverage: `SELECT f.id AS feedback_id, f.item_id, COALESCE(f.ticker, i.ticker) AS subject, i.source_key, f.label, f.grade_id, g.score,
       CASE WHEN x.id IS NULL THEN 0 ELSE 1 END AS kept
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
  LEFT JOIN raise_examples x ON x.pipeline = 'coverage' AND x.feedback_id = f.id
 WHERE f.id IN (SELECT MAX(id) FROM feedback GROUP BY item_id, ticker) AND f.universe_id = ?1 AND f.label IN ('high','medium','too_low')
   AND (?2 IS NULL OR f.created_at < ?2)
 ORDER BY f.id LIMIT ${IN_FORCE_LIMIT}`,
    aux: `SELECT f.id AS feedback_id, f.item_id, i.entity_key AS subject, i.source_key, f.label, f.grade_id, g.score,
       CASE WHEN x.id IS NULL THEN 0 ELSE 1 END AS kept
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
  LEFT JOIN raise_examples x ON x.pipeline = 'aux' AND x.feedback_id = f.id
 WHERE f.id IN (SELECT MAX(id) FROM aux_feedback GROUP BY item_id) AND f.universe_id = ?1 AND f.label IN ('high','medium','too_low')
   AND (?2 IS NULL OR f.created_at < ?2)
 ORDER BY f.id LIMIT ${IN_FORCE_LIMIT}`,
  },
  // Golden test items that are stored cards (no LIKE: D1's pattern limit).
  golden: `SELECT ref FROM golden_items WHERE universe_id = ?1 AND substr(ref, 1, 5) = 'item:' LIMIT ${GOLDEN_LIMIT}`,
});

// The insert's 19 values for one candidate row, or null when the row is not a raise (no grade, no score, or a
// label that moved nothing).
export function exampleValues(r, pipeline, at) {
  if (r?.grade_id === null || r?.grade_id === undefined) return null;
  const residual = raiseResidual(r.label, r.score);
  if (!(residual > 0)) return null;
  return [r.universe_id ?? RAISE_UNIVERSE, pipeline, r.feedback_id, r.item_id, r.subject, clipOrNull(r.subject_name, NAME_KEEP), r.source_key,
    clipOrNull(r.event_type, EVENT_KEEP), r.label, RAISE_RANK[r.label], r.grade_id, scoreOf(r.score), r.band ?? "", residual,
    clipOrNull(r.headline, HEADLINE_KEEP), clipPoints(r.title ?? "", TITLE_KEEP), r.created_at, at, V];
}

async function capturePipeline(db, pipeline, at) {
  const n = { read: 0, kept: 0, written: 0, refused: 0 };
  const cursor = Number((await db.prepare(RAISE_SQL.cursor).bind(pipeline).first())?.n) || 0;
  const rows = (await db.prepare(RAISE_SQL.candidates[pipeline]).bind(cursor).all())?.results || [];
  n.read = rows.length;
  for (const r of rows) {
    const values = exampleValues(r, pipeline, at);
    if (!values) continue;
    n.kept += 1;
    try {
      const [res] = await db.batch([db.prepare(RAISE_SQL.insert).bind(...values)]);
      n.written += Number(res?.meta?.changes) || 0;
    } catch (e) {
      // A refused row the cursor later passes is never retried; the raise_kept tile shows it as missing.
      n.refused += 1;
      warnOnce("insert", e);
    }
  }
  return n;
}

// The cron stage. off: { off: true } with no D1 call. Else both pipelines inside one race against the timer:
// { coverage: { read, kept, written, refused }, aux: { ... } }, a pipeline that failed as { error: true }, or
// { timeout: true }. Never throws, never logs but one warn per tag.
export async function raiseExamplesTick(env, { now = Date.now(), timerMs = CAPTURE_TIMER_MS } = {}) {
  if (raiseMode(env) === "off") return { off: true };
  const at = nowIso(Number(now) || Date.now());
  const work = (async () => {
    const out = {};
    for (const p of PIPELINES) {
      try { out[p] = await capturePipeline(env.DB, p, at); } catch (e) { out[p] = { error: true }; warnOnce("capture", e); }
    }
    return out;
  })();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ timeout: true }), timerMs); });
  try {
    const r = await Promise.race([work, late]);
    if (r.timeout) warnOnce("timer", { name: "Timeout" });
    return r;
  } catch (e) {
    warnOnce("capture", e);
    return { error: true };
  } finally { clearTimeout(timer); }
}

// The raise labels in force of one pipeline: [{ feedback_id, item_id, subject, source_key, kept }] (residual above 0
// on a scored grade), and cut when the read hit its limit. before: null, or an ISO time labels must be older than.
async function inForce(db, pipeline, universe, before = null) {
  const rows = (await db.prepare(RAISE_SQL.inForce[pipeline]).bind(universe, before).all())?.results || [];
  const raises = rows.filter((r) => r.grade_id !== null && r.grade_id !== undefined && raiseResidual(r.label, r.score) > 0)
    .map((r) => ({ feedback_id: Number(r.feedback_id), item_id: Number(r.item_id), subject: r.subject, source_key: r.source_key, kept: Number(r.kept) === 1 }));
  return { raises, cut: rows.length >= IN_FORCE_LIMIT };
}

// Item ids of golden test items stored as cards; null when the read failed.
async function goldenItems(db, universe) {
  try {
    const rows = (await db.prepare(RAISE_SQL.golden).bind(universe).all())?.results || [];
    const ids = new Set();
    for (const r of rows) {
      const ref = typeof r.ref === "string" ? r.ref : "";
      const digits = ref.slice(5);
      if (digits.length >= 1 && digits.length <= 12 && [...digits].every((ch) => ch >= "0" && ch <= "9")) ids.add(Number(digits));
    }
    return ids;
  } catch (e) {
    warnOnce("golden", e);
    return null;
  }
}

export const RAISE_BAD_QUERY = "kind must be coverage or aux; subject and source, when given, must be keys ([A-Za-z0-9_.:-], 1-120)";

// GET /v1/admin/raise-examples (admin only). Counts only; no text, no write.
export async function raiseExamplesRoute(env, url) {
  const kind = url.searchParams.get("kind");
  const subject = url.searchParams.get("subject");
  const source = url.searchParams.get("source");
  if (!PIPELINES.includes(kind) || (subject !== null && !KEY_RE.test(subject)) || (source !== null && !KEY_RE.test(source))) {
    return json({ error: RAISE_BAD_QUERY }, 400);
  }
  try {
    const { raises: all, cut } = await inForce(env.DB, kind, RAISE_UNIVERSE);
    const raises = all.filter((r) => (subject === null || r.subject === subject) && (source === null || r.source_key === source));
    const golden = kind === "coverage" ? await goldenItems(env.DB, RAISE_UNIVERSE) : new Set();
    const held = (r) => r.kept && golden !== null && golden.has(r.item_id);
    const bySubject = new Map();
    for (const r of raises) {
      const key = String(r.subject);
      const s = bySubject.get(key) || { subject: key, in_force: 0, kept: 0, held_test: 0 };
      s.in_force += 1;
      if (r.kept) s.kept += 1;
      if (held(r)) s.held_test += 1;
      bySubject.set(key, s);
    }
    const subjects = [...bySubject.values()]
      .sort((a, b) => b.kept - a.kept || b.in_force - a.in_force || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0))
      .slice(0, SUBJECTS_MAX).map(({ subject: s, kept, held_test }) => ({ subject: s, kept, held_test }));
    const kept = raises.filter((r) => r.kept).length;
    return json({ switch: { examples: raiseMode(env), aux: auxSwitch(env) }, kind, as_of: nowIso(), in_feedback: raises.length, kept,
      missing: raises.length - kept, held_test: golden === null ? null : raises.filter(held).length, subjects, preview: null, cut });
  } catch (e) {
    warnOnce("route", e);
    return json({ error: "raise examples unavailable" }, 500);
  }
}

// The raise_kept tile. c: ledger-checks.js's run context; c.raises is raiseMode(env). expect = raises in force (both
// pipelines) labelled at least KEPT_YOUNG_MS before c.now (the 00:50Z check runs before that tick's capture), value =
// how many of them have a row. ok when equal, warn when fewer; never red. Off: ok, 0, 0.
export async function raiseKeptCheck(c) {
  if (c?.raises !== "record" && c?.raises !== "on") return { status: "ok", value: 0, expect: 0, detail: { switch: "off" } };
  const detail = { switch: c.raises };
  let expect = 0, value = 0;
  const now = typeof c.now === "number" && Number.isFinite(c.now) ? c.now : Date.now();
  const before = nowIso(now - KEPT_YOUNG_MS);
  for (const p of PIPELINES) {
    const { raises, cut } = await inForce(c.db, p, c.universe ?? RAISE_UNIVERSE, before);
    const kept = raises.filter((r) => r.kept).length;
    detail[p] = { expect: raises.length, kept, missing: raises.length - kept, ...(cut ? { cut: 1 } : {}) };
    expect += raises.length;
    value += kept;
  }
  return { status: value >= expect ? "ok" : "warn", value, expect, detail };
}
