// The owner's own 1-100 number on the grader's lessons (grading direction step 2), behind one Worker switch.
// OWNER_NUMBER (Worker secret), trimmed and lower-cased:
//   unset, off or anything unknown = off: GET /v1/labels and /v1/aux/labels answer exactly as before (same
//          statements, same bytes) and nothing here touches D1.
//   alternate = on in even UTC hours, off in odd ones, so the number's effect can be measured (two weeks, then on or
//          off for good). Both arms carry the reach rule below; only the "number" arm carries the numbers.
//   on     = every read carries the numbers.
//   reach  = the reach rule alone, kept without the numbers: every read is the "range" arm (for when the trial ends with
//          the number off but the reach rule should stay).
// The reach rule is in force only while the switch is not off. Apply migration 0049 before setting the switch, or the
// first reads of the trial have no arm logged (the tile then counts their grades under "none").
// With the switch not off, both label routes add `lessons: { arm, reach }` to their answer:
//   arm   "number": each row carries owner_score (null on a label alone). A row with a number is a lesson when Claude's
//         current score is 10 or more points from it; its gap is the number minus the current score, never a range edge.
//         "range": the rows are today's (label ranges); only the reach rule is new.
//   reach FOR_YOU_MIN (60): a lowering lesson (the analyst below Claude) may bring a similar item that scores at or
//         above this line on its own merits down to it, never below it, and leaves an item already under it as it is;
//         an item reporting the same event as the labelled one is not limited (the owner's reach rule). The CLI prints
//         the rule; the Worker never moves a score for it.
//   A numbered row is a lesson only when it is at least DIRECTION_POINTS (10) from the current score: a closer number
//         is agreement, as the honest monitor counts it.
// Each grader read with the switch not off is logged in lesson_arms (one row per UTC hour and pipeline: mode, arm,
// reads), after the response and fail-open, so the honest monitor can split new grades by the arm of their run.
// Imports lib.js only (nothing here reads a label or changes a grade).
import { nowIso, DIRECTION_POINTS } from "./lib.js";

export const FOR_YOU_LINE = 60; // portal-feed.js FOR_YOU_MIN (test/owner-number.test.js asserts they agree)
export const OWNER_NUMBER_MODES = Object.freeze(["off", "alternate", "on", "reach"]);

export function ownerNumberMode(env) {
  const v = String(env?.OWNER_NUMBER ?? "").trim().toLowerCase();
  return v === "alternate" || v === "on" || v === "reach" ? v : "off";
}

// The arm a read at `now` gets: null with the switch off; else { mode, arm: "number" | "range", hour, at }. `at` is the
// one time of the read: the arm log and the ledger's read row both use it, so the read and its arm share an hour.
export function lessonArm(env, now = Date.now()) {
  const mode = ownerNumberMode(env);
  if (mode === "off") return null;
  const d = new Date(Number(now));
  const even = d.getUTCHours() % 2 === 0;
  const arm = mode === "on" || (mode === "alternate" && even) ? "number" : "range";
  return { mode, arm, hour: d.toISOString().slice(0, 13), at: d.toISOString() };
}

// A numbered row is a lesson only at DIRECTION_POINTS or more from the current score.
export const isNumberLesson = (gap) => typeof gap === "number" && Math.abs(gap) >= DIRECTION_POINTS;

// The block both label routes add (switch not off).
export const lessonsBlock = (arm) => ({ arm: arm.arm, reach: FOR_YOU_LINE });

// One row per UTC hour and pipeline: ?1 universe, ?2 hour, ?3 pipeline, ?4 mode, ?5 arm, ?6 numbered lessons in this
// read, ?7 now.
export const ARM_SQL = `INSERT INTO lesson_arms (universe_id, hour, pipeline, mode, arm, reads, numbered, first_at, last_at)
VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?7)
ON CONFLICT (universe_id, hour, pipeline) DO UPDATE SET reads = reads + 1, numbered = excluded.numbered, last_at = excluded.last_at`;

let warned = false;
// After the response: one statement, grader reads only. Never throws; a missing table (migration not applied yet)
// warns once per isolate.
export function logArm(env, ctx, { pipeline, arm, numbered, who, universe = "u1" }) {
  try {
    if (!arm || who?.actor !== "grader" || !ctx || typeof ctx.waitUntil !== "function") return false;
    ctx.waitUntil((async () => {
      try { await env.DB.prepare(ARM_SQL).bind(universe, arm.hour, pipeline, arm.mode, arm.arm, Number(numbered) || 0, arm.at || nowIso()).run(); }
      catch (e) { if (!warned) { warned = true; console.warn("owner number: arm log unavailable", String(e?.message ?? e).slice(0, 120)); } }
    })());
    return true;
  } catch { return false; }
}

// How many rows of a label route's answer carry a number (read from a clone; 0 on any failure).
export async function numberedOf(res) {
  try {
    const b = await res.clone().json();
    return (Array.isArray(b?.labels) ? b.labels : []).filter((r) => r?.owner_score != null).length;
  } catch { return 0; }
}

// A numbered row's lesson gap: the number minus Claude's current score (0 when equal; null with no current score).
export function numberGap(ownerScore, currentScore) {
  const o = Number(ownerScore), s = currentScore == null ? NaN : Number(currentScore);
  if (ownerScore == null || !Number.isFinite(o) || !Number.isFinite(s)) return null;
  return Math.round(o - s);
}
