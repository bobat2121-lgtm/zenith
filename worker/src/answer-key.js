// The owner's answer key, record only (migration 0049). Once a UTC night it stores one version: a row per owner card
// (coverage: item and ticker; aux: item), built from the owner's latest label (owner-monitor.js MONITOR_SQL):
//   range   the owner's number plus or minus BAND (the larger of 10 points and about twice the owner's own repeat
//           spread, once that is measured; 10 until then), else the owner's own label lines (high 90-100, medium
//           70-89, low 30-69, noise 0-29), else for a too high / too low label alone, below / above the score seen.
//   weight  1, or 0.5 for a label made before OLD_BEFORE (before the 1-100 slider) or older than HALF_AFTER_DAYS.
//   input   the claim input the grader was given for the grade the owner saw (grade_stamps.input_id; the text is in
//           claim_inputs and ledger_texts), NULL when none is traced.
//   tags    source key, the owner's zone and Claude's zone (of the score the owner saw).
// Nothing reads it yet and no grader route ever will: the checks of a later step compare versions with it.
//   cron : answerKeyTick, 04:20-04:24 UTC (after the ledger windows). Outside it, no D1 call. A night already built
//          (meta answer_key:<version>) costs one primary-key read. Kill switch: ANSWER_KEY=off. Fail-open and quiet:
//          a missing table (migration not applied) warns once per isolate.
import { nowIso } from "./lib.js";
import { MONITOR_SQL, MONITOR_SQL_OFF, OWNER_LINES, ownerZone, claudeZone } from "./owner-monitor.js";
import { labelRemoveOn } from "./label-live.js"; // LABEL_REMOVE: a removed label is not the owner's answer

export const BAND = 10;
export const OLD_BEFORE = "2026-12-02";
export const HALF_AFTER_DAYS = 180;
const DAY = 86_400_000;
const UNIVERSE = "u1";

export const answerKeyOn = (env) => String(env?.ANSWER_KEY ?? "").trim().toLowerCase() !== "off";
export const isAnswerKeyTick = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) && d.getUTCHours() === 4 && d.getUTCMinutes() >= 20 && d.getUTCMinutes() < 25; };

export const KEY_SQL = Object.freeze({
  done: "SELECT value FROM meta WHERE key = ?1",
  mark: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING",
  // ?1 pipeline, ?2 JSON array of grade ids: each grade's traced input.
  inputs: `SELECT s.grade_id, s.input_id, ci.text_sha FROM grade_stamps s LEFT JOIN claim_inputs ci ON ci.id = s.input_id
 WHERE s.pipeline = ?1 AND s.grade_id IN (SELECT value FROM json_each(?2))`,
  insert: `INSERT INTO answer_key (universe_id, version, pipeline, item_id, subject, feedback_id, label, owner_score, lo, hi, band, weight,
  seen_grade_id, seen_score, input_id, text_sha, source_key, owner_zone, claude_zone, labelled_at, at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
ON CONFLICT DO NOTHING`,
});

const int = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

// The expected range of one row: { lo, hi, band } or null (nothing to expect).
export function expectedRange(r) {
  const o = int(r.owner_score);
  if (o != null) return { lo: Math.max(0, o - BAND), hi: Math.min(100, o + BAND), band: BAND };
  const lines = OWNER_LINES[r.label];
  if (lines) return { lo: lines[0], hi: lines[1], band: null };
  const seen = int(r.seen_score);
  if (seen == null) return null;
  if (r.label === "too_high") return seen > 0 ? { lo: 0, hi: seen - 1, band: null } : null;
  if (r.label === "too_low") return seen < 100 ? { lo: seen + 1, hi: 100, band: null } : null;
  return null;
}

export function weightOf(labelledAt, now) {
  const t = String(labelledAt ?? "");
  if (t.slice(0, 10) < OLD_BEFORE) return 0.5;
  const ms = Date.parse(t);
  return Number.isFinite(ms) && now - ms > HALF_AFTER_DAYS * DAY ? 0.5 : 1;
}

// The rows of one version (pure): [{ values for KEY_SQL.insert }], given the monitor rows and the traced inputs.
export function keyRows(pipeline, rows, inputs, { version, now }) {
  const out = [];
  for (const r of rows) {
    const range = expectedRange(r);
    const subject = String(r.subject ?? "");
    if (!range || !subject) continue;
    const seenId = int(r.grade_id);
    const traced = seenId == null ? null : inputs.get(seenId) ?? null;
    out.push([UNIVERSE, version, pipeline, int(r.item_id), subject.slice(0, 120), int(r.feedback_id), String(r.label), int(r.owner_score),
      range.lo, range.hi, range.band, weightOf(r.created_at, now), seenId, int(r.seen_score), traced?.input_id ?? null, traced?.text_sha ?? null,
      r.source_key ?? null, ownerZone(r), claudeZone(r.seen_score, pipeline), String(r.created_at), nowIso(now)]);
  }
  return out;
}

let warned = false;
const warnOnce = (e) => { if (!warned) { warned = true; console.warn("answer key unavailable", String(e?.message ?? e).slice(0, 120)); } };

// Builds the version of the UTC day of `now` (YYYY-MM-DD). Returns { ran: false, skipped } or { ran: true, version,
// rows: { coverage, aux }, traced: { coverage, aux } }.
export async function buildAnswerKey(env, { now = Date.now() } = {}) {
  const db = env.DB;
  const version = new Date(now).toISOString().slice(0, 10);
  const mark = `answer_key:${version}`;
  if (await db.prepare(KEY_SQL.done).bind(mark).first()) return { ran: false, skipped: "done" };
  const counts = { coverage: 0, aux: 0 }, traced = { coverage: 0, aux: 0 };
  for (const pipeline of ["coverage", "aux"]) {
    const rows = (await db.prepare((labelRemoveOn(env) ? MONITOR_SQL : MONITOR_SQL_OFF)[pipeline]).bind("").all())?.results || [];
    const ids = [...new Set(rows.map((r) => int(r.grade_id)).filter((x) => x != null))];
    const inputs = new Map();
    if (ids.length) {
      for (const x of (await db.prepare(KEY_SQL.inputs).bind(pipeline, JSON.stringify(ids)).all())?.results || []) {
        if (x.input_id != null) inputs.set(Number(x.grade_id), { input_id: Number(x.input_id), text_sha: x.text_sha ?? null });
      }
    }
    const values = keyRows(pipeline, rows, inputs, { version, now });
    for (let i = 0; i < values.length; i += 50) await db.batch(values.slice(i, i + 50).map((v) => db.prepare(KEY_SQL.insert).bind(...v)));
    counts[pipeline] = values.length;
    traced[pipeline] = values.filter((v) => v[14] != null).length;
  }
  await db.prepare(KEY_SQL.mark).bind(mark, JSON.stringify({ rows: counts, traced, at: nowIso(now) })).run();
  return { ran: true, version, rows: counts, traced };
}

// The cron stage: no D1 call outside the window or with the kill switch; never throws.
export async function answerKeyTick(env, { now } = {}) {
  try {
    if (!answerKeyOn(env)) return { ran: false, skipped: "off" };
    if (!isAnswerKeyTick(now)) return { ran: false, skipped: "window" };
    return await buildAnswerKey(env, { now: Number(now) });
  } catch (e) { warnOnce(e); return { ran: false, skipped: "error" }; }
}
