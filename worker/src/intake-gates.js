// Intake gates: three switches (Worker secrets; unset = the default; values
// are trimmed and lower-cased; an unknown value reads as the default).
//   INTAKE_STALE_LINE  on (default) | off. On, a dated row first seen 14 to 21
//                      days after it was published, outside an archive burst
//                      group, takes the fast path instead of being skipped
//                      stale_on_arrival: the rubric's own freshness line is 21
//                      days (lib.js arrivalGate, ctx.lateLine). Off: today's
//                      14-day gate. Only the real gate call of each ingest
//                      passes it, never the story dedup's live test, so such a
//                      row gets no story keys and never holds a fresher copy;
//                      nor for a muted source (its late row keeps
//                      stale_on_arrival). A group is a burst once
//                      ARCHIVE_SEED_MIN of its candidates are in one window or
//                      already stored, so a group split across ingest windows
//                      can have its first ARCHIVE_SEED_MIN - 1 rows admitted;
//                      they stay admitted (the park statement never parks a
//                      dated row inside 21 days), the later rows stay stale.
//   INTAKE_DEFAULTS    on (default) | off. On, a GATE_* secret that is unset
//                      or blank reads as the no-ceiling value (NO_CEILING); a
//                      set secret always wins. Off: budget.js's own defaults.
//   COVERAGE_DRAIN     off (default) | on. On, when a claimable coverage row
//                      was first seen more than COVERAGE_DRAIN_HOURS (1-72,
//                      default 6) ago, the coverage claim takes those rows
//                      first, oldest first (as the aux claim does past 72
//                      hours). Off: no probe, and the claim's SQL is unchanged.
// Nothing here rejects, hides or caps a row: the gate change only admits more.
import { nowIso } from "./lib.js";
import { coverageClaimableSql } from "./claimable.js";
import { HOLD_MINUTES } from "./bill-lines.js";

const value = (v) => String(v ?? "").trim().toLowerCase();

export const staleLineOn = (env) => value(env?.INTAKE_STALE_LINE) !== "off";

// The no-ceiling budget values (budget.js budgetSettings reads these keys).
export const NO_CEILING = Object.freeze({
  GATE_BUDGET_TOTAL: "1000000",
  GATE_BUDGET_PER_SOURCE: "1000000",
  GATE_QUEUE_GUARD: "120",
  GATE_FAST_CAP: "0",
});

// env with each unset or blank GATE_* key filled from NO_CEILING (a copy:
// { ...env, ...missing }); env itself when none is missing or INTAKE_DEFAULTS
// is off.
export function gateEnv(env) {
  const base = env ?? {};
  if (value(base.INTAKE_DEFAULTS) === "off") return base;
  const missing = {};
  for (const [k, v] of Object.entries(NO_CEILING)) if (base[k] == null || String(base[k]).trim() === "") missing[k] = v;
  return Object.keys(missing).length ? { ...base, ...missing } : base;
}

export const DRAIN_HOURS = 6;
export function drainHours(env) {
  const raw = String(env?.COVERAGE_DRAIN_HOURS ?? "").trim();
  const h = Number(raw);
  return raw !== "" && Number.isInteger(h) && h >= 1 && h <= 72 ? h : DRAIN_HOURS;
}

// The probe: is any claimable coverage row first seen before the cutoff?
export const DRAIN_PROBE_SQL = `SELECT 1 AS x FROM items WHERE ${coverageClaimableSql("?1", "?2")} AND nm_first_seen < ?3 LIMIT 1`;

let warned = false;
// { backlog, cutoff } for one coverage claim at `now` (ISO string or ms).
// COVERAGE_DRAIN not on: { backlog: false, cutoff: null } and no D1 call. An
// error reads as no backlog (today's order); it warns once per isolate.
export async function coverageDrain(env, db, now) {
  if (value(env?.COVERAGE_DRAIN) !== "on") return { backlog: false, cutoff: null };
  const parsed = typeof now === "number" ? now : Date.parse(now ?? "");
  const ms = Number.isFinite(parsed) ? parsed : Date.now();
  const cutoff = nowIso(ms - drainHours(env) * 3_600_000);
  try {
    const row = await db.prepare(DRAIN_PROBE_SQL).bind(nowIso(ms), nowIso(ms - HOLD_MINUTES * 60_000), cutoff).first();
    return { backlog: Boolean(row), cutoff };
  } catch (e) {
    if (!warned) { warned = true; console.warn("coverage drain: probe unavailable", String(e?.message || e).slice(0, 200)); }
    return { backlog: false, cutoff };
  }
}

// The claim's ORDER BY with a backlog: rows first seen before ?6 (the cutoff)
// first, oldest first, then the usual order.
export const DRAIN_ORDER = "(nm_first_seen >= ?6), CASE WHEN nm_first_seen < ?6 THEN nm_first_seen END, (excerpt_status IS NULL), nm_first_seen DESC, id DESC";

// The same order over loaded claim items ({ item_id, first_seen, excerpt_status }),
// for the max_chars trim.
export function drainCompare(cutoff) {
  const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  return (a, b) => {
    const fa = a.first_seen ?? "", fb = b.first_seen ?? "";
    const oa = fa < cutoff, ob = fb < cutoff;
    if (oa !== ob) return oa ? -1 : 1;
    if (oa && fa !== fb) return fa < fb ? -1 : 1;
    return (a.excerpt_status == null) - (b.excerpt_status == null) || desc(fa, fb) || Number(b.item_id) - Number(a.item_id);
  };
}
