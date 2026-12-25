// Grade ledger (migration 0030): the daily reconciliation and the valve count. ledger.js records each
// claim, grade and read; ledger-backfill.js fills the history; this file checks the record once a UTC day.
//   cron : isLedgerTick / ledgerTick. Three five-minute windows a day (00:50, 01:50 and 02:50 UTC). The
//          first window that finds yesterday (UTC) not done runs every check of CHECKS in order, writes one
//          ledger_checks row per check as it ends, then the 'ran' row. A later window costs one
//          primary-key read. Outside the windows nothing is read and nothing is logged.
//   read : GET /v1/ledger (app and admin tokens): the tiles of the newest checked day, the valve, the run
//          facts and 14 days of history. Counts and fixed labels only; the stored detail goes to the admin
//          token with ?detail=1.
//   admin: POST /v1/admin/ledger (ledger-admin.js): reconcile (every check for one day, dry unless
//          dry_run is false) and report (one row for the backup or reachable tile).
// Checks only flag. A red row is a finding to show the owner; nothing here hides, caps, rejects or
// lowers anything. The two repairs (missing superseded or retracted events, missing stamps as 'late' or
// 'none') only insert ledger rows, and only for grades older than 15 minutes, so a grade's own deferred
// write always wins. Each check runs in its own try/catch: one that throws is written as 'error'.
// The valve count calls the feed handlers themselves (deps.feeds from index.js) and compares them with
// an independent count by cause, so a new hide inside the feed's own WHERE turns the tile red.
// Kill switch (Worker secret): LEDGER_CHECKS=off returns before any database call.
import { SEAL_TRIGGERS, EVIDENCE_SEAL_TRIGGERS, universeFor } from "./ledger.js";
import { intakeCheck, traceOn } from "./intake-trace.js"; // INTAKE_TRACE: the intake tile
import { moreReadsCheck, moreViewOn } from "./more-route.js"; // MORE_VIEW: the more_reads tile
import { triageCheck } from "./triage.js"; // TRIAGE: the triage tile
import { figuresQuotedCheck, tileMode } from "./grounding-tile.js"; // GRADE_CHECKS: the figures_quoted tile
import { LEDGER_CURRENT_SQL } from "./ledger-backfill.js";
import { textKeptCheck, textCutsCheck } from "./text-checks.js"; // document store (DOC_STORE), cut record (CUT_MANIFEST): text tiles
import { pastGradesCheck, pastGradesOn } from "./past-grades.js"; // PAST_GRADES: raise_shown checks the past grades given instead
import { raiseKeptCheck, raiseShownCheck, raiseMode } from "./raise-examples.js"; // RAISE_EXAMPLES: the raise_kept and raise_shown tiles
import { json, nowIso, universeSql, HELD_SQL, rivalDroppedSql, rivalOnCoverageSql } from "./lib.js";
import { whyKeptCheck } from "./why-kept.js"; // FULL_WHY: the why_kept tile
import { claudeVsYouCheck, testCapacityCheck } from "./owner-tiles.js"; // the claude_vs_you and test_capacity tiles (read-only)
import { labelRemoveOn } from "./label-live.js"; // LABEL_REMOVE: the claude_vs_you tile skips a removed label

// The checks, in the order they run (partition reads what events and retractions wrote).
export const CHECKS = Object.freeze(["seal", "evidence_seal", "counts", "conservation", "events", "retractions", "partition", "stamps",
  "versions", "journal", "runs", "valve_coverage", "valve_aux", "text_kept", "intake", "triage", "text_cuts", "why_kept", "raise_kept", "raise_shown",
  "more_reads", "figures_quoted", "claude_vs_you", "test_capacity", "named_valve"]);
// Rows written by POST /v1/admin/ledger {action: "report"} (the backup tool, the reachability check).
export const REPORTED = Object.freeze(["backup", "reachable"]);
// RECALL_CHECK: rows the weekly recall check writes (recall-standing.js), dated by the Monday of the week it checked.
// Shown like REPORTED, stale when the newest is over 9 days old; not in REPORTED, so the report action cannot write them.
export const WEEKLY = Object.freeze(["recall_edgar", "recall_sample"]);
const WEEKLY_STALE_MS = 9 * 86_400_000;
// A weekly id missing from the 14-day read: one read of both ids over the last 60 days (a primary-key range, so
// GET /v1/ledger never walks the whole table); a weekly tile shows, stale, until its newest row is 60 days old.
export const WEEKLY_READ_DAYS = 60;
export const WEEKLY_NEWEST_SQL = `SELECT day, check_id, status, value, expect, detail_json, ran_at FROM ledger_checks
 WHERE universe_id = ?1 AND day >= ?2 AND check_id IN (${WEEKLY.map((id) => `'${id}'`).join(", ")}) ORDER BY day DESC LIMIT 200`;
const PAST_LABEL = "Past grades shown to the grader are on record, second gradings done in a day"; // raise_shown on a day with PAST_GRADES on
const LABEL = Object.freeze({
  seal: "Grades and labels are sealed",
  evidence_seal: "Evidence tables sealed (applied after 3 clean days)",
  counts: "Row counts never fall",
  conservation: "Every item is graded, skipped with a reason, or waiting",
  events: "Every replaced grade has its event",
  retractions: "Cross-ticker grades no longer shown are recorded",
  partition: "Every grade is current, replaced, or in an open run",
  stamps: "Every new grade is tied to what it was given",
  versions: "Rubric versions the grader asserted match the server",
  journal: "No item lost to repeated rejects",
  runs: "Grading runs recorded",
  valve_coverage: "Coverage For You shows every card it should",
  valve_aux: "Auxiliary For You shows every card it should",
  intake: "Every collected row is stored or counted as unrouted",
  more_reads: "What the grader read with more", // MORE_VIEW
  triage: "Every skipped row has a triage score",
  recall_edgar: "Covered names' SEC filings were collected",
  recall_sample: "Weekly sample of skipped rows by source class",
  raise_kept: "Every raise is kept as a standing example", // RAISE_EXAMPLES
  raise_shown: "Raises shown to the grader add up to raises on record", // RAISE_EXAMPLES
  ran: "The daily check ran",
  text_kept: "Every fetched text is kept",
  text_cuts: "Graded items whose excerpt left out a figure or a filing item",
  figures_quoted: "Every figure is quoted (shadow)", // GRADE_CHECKS
  backup: "The local copy is whole",
  why_kept: "Grader notes kept in full", // FULL_WHY
  reachable: "Every grade can be reached",
  claude_vs_you: "Claude vs you", // the honest monitor (owner-tiles.js)
  test_capacity: "Test capacity: test grades, idle and drained runs", // owner-tiles.js
  named_valve: "Every row moved off Coverage is on Auxiliary", // ROUTE_NAMED
});

export const LEDGER_FULLCOUNT_MAX = 500_000; // a full-table count stops above this many rows (MAX(id))
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const BUDGET_MS = 20_000; // a check not started by then is written 'error' with {"skipped":"time"}
const YOUNG_MS = 15 * MIN; // a younger grade's own deferred stamp and event may still be on their way
const OPEN_MS = 2 * HOUR; // an item graded this recently may be in an open run
const LOOKBACK_DAYS = 3; // the "new grades" checks read about this many days
const LOST_DAYS = 7;
const STALE_MS = 26 * HOUR;
const BACKUP_STALE_MS = 9 * DAY;
const HISTORY_DAYS = 14;
const VALVE = Object.freeze({ floor: 70, windowDays: 14, pages: 6, limit: 200 }); // the app's default floor; For You
const ERROR_MAX = 200;
const DETAIL_MAX = 2_000;
const IDS_MAX = 20;
const COUNT_TABLES = ["grades", "aux_grades", "feedback", "aux_feedback", "items", "aux_items"];
const PIPES = { coverage: { grades: "grades", items: "items" }, aux: { grades: "aux_grades", items: "aux_items" } };
const RANK = { ok: 1, warn: 2, stale: 2, error: 3, red: 4 };
const STATUSES = ["ok", "warn", "red", "error"];

// --- Switch, tick, days -----------------------------------------------------------------------
const isOff = (v) => String(v ?? "").trim().toLowerCase() === "off";
export const checksOn = (env) => !isOff(env?.LEDGER_CHECKS);

// 00:50-00:54, 01:50-01:54 and 02:50-02:54 UTC. Nothing else in the day touches D1 or logs.
export const isLedgerTick = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) && d.getUTCHours() <= 2 && d.getUTCMinutes() >= 50 && d.getUTCMinutes() < 55; };

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (day) => `${day}T00:00:00.000Z`;
const addDays = (day, n) => dayOf(Date.parse(dayStart(day)) + n * DAY);
const isDay = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(dayStart(d))) && dayOf(Date.parse(dayStart(d))) === d;

// --- SQL --------------------------------------------------------------------------------------
const names = (list) => list.filter((n) => /^[a-z_]+$/.test(n)).map((n) => `'${n}'`).join(", ");
const CURRENT = LEDGER_CURRENT_SQL; // aliases g (the grade) and i (its item)
const EVENT_COLS = "INSERT INTO grade_events (universe_id, pipeline, kind, item_id, ticker, grade_id, by_grade_id, run_id, source, at)";
const STAMP_COLS = "INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, asserted_version, model, at)";

const stateSql = (t) => `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS max_id, TOTAL(state = 'graded') AS graded, TOTAL(state = 'skipped') AS skipped,
       TOTAL(state IN ('pending','claimed')) AS waiting, TOTAL(state = 'graded' AND grade_id IS NULL) AS graded_no_grade,
       TOTAL(state = 'skipped' AND skip_reason IS NULL) AS skipped_no_reason, TOTAL(grade_id IS NOT NULL) AS with_grade FROM ${t}`;
// graded_at in the form YYYY-MM-DDTHH:MM:SS.mmmZ (24 characters). Three short patterns, not one:
// D1 refuses a LIKE or GLOB pattern over 50 bytes ("pattern too complex"), which the local SQLite does not.
export const GRADED_AT_FORM = Object.freeze({
  length: 24,
  date: "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*",
  time: "[0-9][0-9]:[0-9][0-9]:[0-9][0-9].*",
  millis: "[0-9][0-9][0-9]Z",
});
const formSql = (t) => `SELECT COUNT(*) AS n FROM ${t} WHERE NOT (length(graded_at) = ${GRADED_AT_FORM.length}
   AND graded_at GLOB '${GRADED_AT_FORM.date}' AND substr(graded_at, 12) GLOB '${GRADED_AT_FORM.time}'
   AND substr(graded_at, 21) GLOB '${GRADED_AT_FORM.millis}')`;

// Own-ticker superseded events. ?1 lo, ?2 now minus 15 minutes (count); ?1 lo, ?2 now, ?3 now minus 15 minutes (repair).
const EVENTS = {
  coverage: {
    missing: `SELECT COUNT(*) AS n FROM grades n JOIN items i ON i.id = n.item_id AND i.ticker = n.ticker
 WHERE n.id > ?1 AND +n.graded_at < ?2
   AND EXISTS (SELECT 1 FROM grades p WHERE p.item_id = n.item_id AND p.ticker = n.ticker AND p.id < n.id)
   AND NOT EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = 'coverage' AND e.by_grade_id = n.id AND e.kind = 'superseded')`,
    repair: `${EVENT_COLS}
SELECT n.universe_id, 'coverage', 'superseded', n.item_id, n.ticker, p.id, n.id, n.run_id, 'reconcile', ?2
  FROM grades n JOIN items i ON i.id = n.item_id AND i.ticker = n.ticker
  JOIN grades p ON p.id = (SELECT MAX(x.id) FROM grades x WHERE x.item_id = n.item_id AND x.ticker = n.ticker AND x.id < n.id)
 WHERE n.id > ?1 AND +n.graded_at < ?3
ON CONFLICT DO NOTHING`,
  },
  aux: {
    missing: `SELECT COUNT(*) AS n FROM aux_grades n JOIN aux_items i ON i.id = n.item_id
 WHERE n.id > ?1 AND +n.graded_at < ?2
   AND EXISTS (SELECT 1 FROM aux_grades p WHERE p.item_id = n.item_id AND p.id < n.id)
   AND NOT EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = 'aux' AND e.by_grade_id = n.id AND e.kind = 'superseded')`,
    repair: `${EVENT_COLS}
SELECT n.universe_id, 'aux', 'superseded', n.item_id, NULL, p.id, n.id, n.run_id, 'reconcile', ?2
  FROM aux_grades n JOIN aux_items i ON i.id = n.item_id
  JOIN aux_grades p ON p.id = (SELECT MAX(x.id) FROM aux_grades x WHERE x.item_id = n.item_id AND x.id < n.id)
 WHERE n.id > ?1 AND +n.graded_at < ?3
ON CONFLICT DO NOTHING`,
  },
};

// Cross-ticker grades (coverage only) that are not current by the feed's rule: superseded when a newer
// grade of the same item and ticker exists, else retracted. Driven by the items that got any grade since
// lo; an item with a grade in the last 2 hours waits for the next day. ?1 lo, ?2 now minus 2 hours.
// NOT INDEXED: the planner would otherwise read the whole (item_id, id) index for the DISTINCT, not the id range.
const RETRACT_FROM = `FROM (SELECT DISTINCT item_id FROM grades NOT INDEXED WHERE id > ?1) t
  JOIN items i ON i.id = t.item_id
  JOIN grades g ON g.item_id = i.id AND g.ticker != i.ticker
  LEFT JOIN grades nx ON nx.id = (SELECT MIN(y.id) FROM grades y WHERE y.item_id = g.item_id AND y.ticker = g.ticker AND y.id > g.id)
 WHERE NOT ${CURRENT}
   AND NOT EXISTS (SELECT 1 FROM grades o WHERE o.item_id = g.item_id AND o.graded_at >= ?2)
   AND NOT EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = 'coverage' AND e.grade_id = g.id)`;
const RETRACT_KIND = "CASE WHEN nx.id IS NOT NULL THEN 'superseded' ELSE 'retracted' END";
const RETRACTIONS = {
  count: `SELECT ${RETRACT_KIND} AS kind, COUNT(*) AS n
  ${RETRACT_FROM}
 GROUP BY 1`,
  // ?3 now
  repair: `${EVENT_COLS}
SELECT g.universe_id, 'coverage', ${RETRACT_KIND},
       g.item_id, g.ticker, g.id, COALESCE(nx.id, i.grade_id),
       (SELECT run_id FROM grades WHERE id = COALESCE(nx.id, i.grade_id)), 'reconcile', ?3
  ${RETRACT_FROM}
ON CONFLICT DO NOTHING`,
};

// Every grade classed once: current; else carries an event; else on an item graded in the last 2 hours;
// else unclassified. ?1 now minus 2 hours.
const partitionSql = (pipeline, cur, grades, items) => `SELECT COUNT(*) AS n, TOTAL(cur) AS current, TOTAL(NOT cur AND ev) AS with_event,
       TOTAL(NOT cur AND NOT ev AND opn) AS open, TOTAL(NOT cur AND NOT ev AND NOT opn) AS unclassified, TOTAL(cur AND ev) AS current_with_event
  FROM (SELECT ${cur} AS cur,
               EXISTS (SELECT 1 FROM grade_events e WHERE e.pipeline = '${pipeline}' AND e.grade_id = g.id) AS ev,
               EXISTS (SELECT 1 FROM ${grades} o WHERE o.item_id = g.item_id AND o.graded_at >= ?1) AS opn
          FROM ${grades} g JOIN ${items} i ON i.id = g.item_id)`;
const PARTITION = {
  coverage: partitionSql("coverage", CURRENT, "grades", "items"),
  aux: partitionSql("aux", "((g.id = i.grade_id) IS 1)", "aux_grades", "aux_items"),
};

// Stamps: count the missing (?1 lo, ?2 now minus 15 minutes), preview what the repair would write (same),
// repair (?1 lo, ?2 now, ?3 now minus 15 minutes), then the stamps since lo (?1 lo).
const stampsSql = (pipeline, grades, ticker) => {
  const input = `LEFT JOIN claim_inputs c ON c.id = (SELECT MAX(x.id) FROM claim_inputs x
        WHERE x.pipeline = '${pipeline}' AND x.kind = 'claim' AND x.item_id = g.item_id AND x.at <= g.graded_at)`;
  const unstamped = `NOT EXISTS (SELECT 1 FROM grade_stamps s WHERE s.pipeline = '${pipeline}' AND s.grade_id = g.id)`;
  return {
    missing: `SELECT COUNT(*) AS n FROM ${grades} g WHERE g.id > ?1 AND +g.graded_at < ?2
   AND ${unstamped}`,
    preview: `SELECT COUNT(*) AS n, TOTAL(c.id IS NOT NULL) AS late, TOTAL(c.id IS NULL) AS none, TOTAL(c.id IS NULL AND g.run_id IS NOT NULL) AS untied
  FROM ${grades} g ${input}
 WHERE g.id > ?1 AND +g.graded_at < ?2 AND ${unstamped}`,
    repair: `${STAMP_COLS}
SELECT '${pipeline}', g.id, g.universe_id, g.item_id, ${ticker}, c.id, CASE WHEN c.id IS NULL THEN 'none' ELSE 'late' END, 'reconcile',
       g.run_id, g.rubric_version, g.model, ?2
  FROM ${grades} g ${input}
 WHERE g.id > ?1 AND +g.graded_at < ?3
ON CONFLICT (pipeline, grade_id) DO NOTHING`,
    stats: `SELECT TOTAL(tie = 'none' AND (via = 'grader' OR (via = 'reconcile' AND run_id IS NOT NULL))) AS untied, TOTAL(tie = 'late') AS late,
       TOTAL(version_match = 0) AS mismatch, TOTAL(asserted_version IS NULL AND via = 'grader') AS unasserted, COUNT(*) AS n
  FROM grade_stamps WHERE pipeline = '${pipeline}' AND grade_id > ?1`,
  };
};
const STAMPS = { coverage: stampsSql("coverage", "grades", "g.ticker"), aux: stampsSql("aux", "aux_grades", "NULL") };

// Journal. ?1 day start, ?2 day end (rejects); ?1 now minus 7 days (lost).
const lostFrom = (pipeline, items) => `FROM grade_submissions s INDEXED BY grade_submissions_at JOIN ${items} i ON i.id = s.item_id
 WHERE s.at >= ?1 AND s.pipeline = '${pipeline}' AND i.state = 'skipped' AND i.skip_reason = 'grading_failed'`;
const JOURNAL = {
  rejects: "SELECT COUNT(*) AS n FROM grade_submissions WHERE at >= ?1 AND at < ?2",
  coverage: { lost: `SELECT COUNT(DISTINCT s.item_id) AS n ${lostFrom("coverage", "items")}`, ids: `SELECT DISTINCT s.item_id AS id ${lostFrom("coverage", "items")} LIMIT ${IDS_MAX}` },
  aux: { lost: `SELECT COUNT(DISTINCT s.item_id) AS n ${lostFrom("aux", "aux_items")}`, ids: `SELECT DISTINCT s.item_id AS id ${lostFrom("aux", "aux_items")} LIMIT ${IDS_MAX}` },
};

// Runs and reads of the day. ?1 day start, ?2 day end, ?3 pipeline.
const RUNS = {
  facts: `SELECT COUNT(*) AS runs, TOTAL(claims) AS claims, TOTAL(items) AS items, TOTAL(chars_items) AS chars_items, TOTAL(chars_text) AS chars_text,
       TOTAL(accepted) AS accepted, TOTAL(rejected) AS rejected FROM run_facts WHERE first_at >= ?1 AND first_at < ?2 AND pipeline = ?3`,
  reads: "SELECT route, COUNT(*) AS n, TOTAL(chars) AS chars FROM grader_reads WHERE at >= ?1 AND at < ?2 GROUP BY route",
};

// The valve's independent base: the current grades at the floor or above, first seen in the window, by what
// the feed is meant to do with each, cause by cause in the feed's own order. ?1 window start, ?2 floor.
export function valveBaseSql(pipeline, { tickers, muted }) {
  const held = HELD_SQL("i.");
  if (pipeline === "coverage") {
    return `SELECT COUNT(*) AS graded_70, TOTAL(c = 'outside') AS outside_universe, TOTAL(c = 'muted') AS muted,
       TOTAL(c = 'skipped') AS skipped_with_grade, TOTAL(c = 'held') AS held, TOTAL(c = 'duplicate') AS duplicate, TOTAL(c = 'shown') AS shown_expected,
       (SELECT COUNT(*) FROM items d JOIN grades dg ON dg.id = d.grade_id WHERE d.nm_first_seen >= ?1 AND dg.band = 'duplicate') AS duplicate_any
  FROM (SELECT CASE WHEN COALESCE(g.ticker, i.ticker) NOT IN ${universeSql(tickers)} THEN 'outside'
                    WHEN i.source_key IN ${muted} THEN 'muted'
                    WHEN i.state = 'skipped' THEN 'skipped'
                    WHEN ${held} THEN 'held'
                    WHEN g.band = 'duplicate' THEN 'duplicate'
                    ELSE 'shown' END AS c
          FROM items i JOIN grades g ON g.id = i.grade_id
         WHERE i.nm_first_seen >= ?1 AND g.score >= ?2)`;
  }
  return `SELECT COUNT(*) AS graded_70, 0 AS outside_universe, TOTAL(c = 'muted') AS muted, TOTAL(c = 'skipped') AS skipped_with_grade,
       TOTAL(c = 'held') AS held, TOTAL(c = 'duplicate') AS duplicate, TOTAL(c = 'covered') AS covered, TOTAL(c = 'rival_twin') AS rival_twin,
       TOTAL(c = 'shown') AS shown_expected,
       (SELECT COUNT(*) FROM aux_items d JOIN aux_grades dg ON dg.id = d.grade_id WHERE d.nm_first_seen >= ?1 AND dg.band = 'duplicate') AS duplicate_any
  FROM (SELECT CASE WHEN i.source_key IN ${muted} THEN 'muted'
                    WHEN i.state = 'skipped' THEN 'skipped'
                    WHEN ${held} THEN 'held'
                    WHEN g.band = 'duplicate' THEN 'duplicate'
                    WHEN g.band = 'covered' AND NOT ${rivalDroppedSql("i")} THEN 'covered'
                    WHEN ${rivalOnCoverageSql("i")} THEN 'rival_twin'
                    ELSE 'shown' END AS c
          FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
         WHERE i.nm_first_seen >= ?1 AND g.score >= ?2)`;
}
// Cards at the floor or above that only a mute hides (hidden from both feed reads). ?1 window start, ?2 floor.
export function valveMutedSql(pipeline, { tickers, muted }) {
  const held = HELD_SQL("i.");
  if (pipeline === "coverage") {
    return `SELECT COUNT(*) AS n FROM items i JOIN grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND g.score >= ?2 AND i.source_key IN ${muted} AND COALESCE(g.ticker, i.ticker) IN ${universeSql(tickers)}
   AND g.band != 'duplicate' AND i.state != 'skipped' AND NOT ${held}`;
  }
  return `SELECT COUNT(*) AS n FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
 WHERE i.nm_first_seen >= ?1 AND g.score >= ?2 AND i.source_key IN ${muted}
   AND g.band NOT IN ('duplicate','covered') AND i.state != 'skipped' AND NOT ${held}`;
}

const SQL = {
  upsert: `INSERT INTO ledger_checks (universe_id, day, check_id, status, value, expect, detail_json, ran_at, ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT (universe_id, day, check_id) DO UPDATE SET status = excluded.status, value = excluded.value, expect = excluded.expect,
  detail_json = excluded.detail_json, ran_at = excluded.ran_at, ms = excluded.ms`,
  done: "SELECT 1 AS ok FROM ledger_checks WHERE universe_id = ?1 AND day = ?2 AND check_id = 'ran'",
  tiles: "SELECT day, check_id, status, value, expect, detail_json, ran_at FROM ledger_checks WHERE universe_id = ?1 AND day >= ?2 ORDER BY day DESC, check_id LIMIT 400",
  // The newest row of one id with no day bound: 'ran' or 'backup' when the 14-day read holds none.
  newest: "SELECT day, check_id, status, value, expect, detail_json, ran_at FROM ledger_checks WHERE universe_id = ?1 AND check_id = ?2 ORDER BY day DESC LIMIT 1",
  prevCounts: "SELECT day, detail_json FROM ledger_checks WHERE universe_id = ?1 AND check_id = 'counts' AND day < ?2 ORDER BY day DESC LIMIT 1",
  lookbackCounts: "SELECT day, detail_json FROM ledger_checks WHERE universe_id = ?1 AND check_id = 'counts' AND day <= ?2 ORDER BY day DESC LIMIT 1",
  metaGet: "SELECT value FROM meta WHERE key = ?1",
  metaOnce: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING",
  backfilled: "SELECT key, value FROM meta WHERE key IN ('ledger_events_backfilled:coverage', 'ledger_events_backfilled:aux')",
  seal: `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (${names(SEAL_TRIGGERS)})`,
  evidenceSeal: `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (${names(EVIDENCE_SEAL_TRIGGERS)})`,
  maxIds: `SELECT ${COUNT_TABLES.map((t) => `(SELECT COALESCE(MAX(id), 0) FROM ${t}) AS ${t}`).join(", ")}`,
  count: Object.fromEntries(COUNT_TABLES.map((t) => [t, `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS max_id FROM ${t}`])),
  state: { coverage: stateSql("items"), aux: stateSql("aux_items") },
  // ?1 now minus 14 days
  pointer: {
    coverage: `SELECT COUNT(*) AS n FROM items i WHERE i.grade_id IS NOT NULL AND i.nm_first_seen >= ?1
   AND i.grade_id IS NOT (SELECT MAX(g.id) FROM grades g WHERE g.item_id = i.id AND g.ticker = i.ticker)`,
    aux: `SELECT COUNT(*) AS n FROM aux_items i WHERE i.grade_id IS NOT NULL AND i.nm_first_seen >= ?1
   AND i.grade_id IS NOT (SELECT MAX(g.id) FROM aux_grades g WHERE g.item_id = i.id)`,
  },
  form: { coverage: formSql("grades"), aux: formSql("aux_grades") },
};
// Exported for the plan and statement tests.
export const CHECK_SQL = { ...SQL, EVENTS, RETRACTIONS, PARTITION, STAMPS, JOURNAL, RUNS };

// --- Helpers ----------------------------------------------------------------------------------
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const intOrNull = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };
const worst = (list) => list.reduce((w, s) => ((RANK[s] || 0) > (RANK[w] || 0) ? s : w), "ok");
const first = (db, sql, ...a) => db.prepare(sql).bind(...a).first();
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const changes = (r) => (Number.isFinite(r?.meta?.changes) ? r.meta.changes : 0);
const tooBig = (ids, tables) => tables.some((t) => num(ids?.[t]) > LEDGER_FULLCOUNT_MAX);
const sizeWarn = (extra = {}) => ({ status: "warn", value: null, expect: null, detail: { skipped: "size", ...extra } });
const at = (ms) => nowIso(ms);

// Numbers and nested objects of numbers only (the answer to the app token).
function countsOnly(v, depth = 0) {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (!v || typeof v !== "object" || Array.isArray(v) || depth > 3) return undefined;
  const out = {};
  for (const [k, x] of Object.entries(v)) { const c = countsOnly(x, depth + 1); if (c !== undefined) out[k] = c; }
  return out;
}

const warned = new Set();
function warnOnce(stage, e) {
  try {
    if (warned.has(stage)) return;
    warned.add(stage);
    console.warn(`ledger: ${stage} unavailable`, String(e?.message ?? e).slice(0, ERROR_MAX));
  } catch { /* never throws */ }
}

// The bounds of the "new grades" checks, once per run. epoch: the first tick's ids (the backfill's cut-over when
// stored, else MAX(id) then), kept in meta ledger_epoch. lo: the larger of the epoch id and the max_id of the
// counts row of the newest day at least 3 days back, per pipeline.
function bounds(c) {
  if (!c.bounds) {
    c.bounds = (async () => {
      let epoch = parse((await first(c.db, SQL.metaGet, "ledger_epoch"))?.value);
      if (!epoch || typeof epoch !== "object") {
        const fresh = { at: at(c.now) };
        for (const [pipe, p] of Object.entries(PIPES)) {
          const cut = (await first(c.db, SQL.metaGet, `ledger_cutover:${pipe}`))?.value;
          fresh[p.grades] = cut != null && /^\d+$/.test(String(cut)) ? Number(cut) : num((await first(c.db, `SELECT COALESCE(MAX(id), 0) AS n FROM ${p.grades}`))?.n);
        }
        if (!c.dry) {
          await c.db.prepare(SQL.metaOnce).bind("ledger_epoch", JSON.stringify(fresh)).run();
          epoch = parse((await first(c.db, SQL.metaGet, "ledger_epoch"))?.value) || fresh;
        } else epoch = fresh;
      }
      const back = parse((await first(c.db, SQL.lookbackCounts, c.universe, addDays(c.day, -LOOKBACK_DAYS)))?.detail_json);
      const lo = {};
      for (const [pipe, p] of Object.entries(PIPES)) lo[pipe] = Math.max(num(epoch[p.grades]), num(back?.tables?.[p.grades]?.max_id));
      return { epoch, lo };
    })();
  }
  return c.bounds;
}

// --- The checks -------------------------------------------------------------------------------
async function sealCheck(c) {
  const n = num((await first(c.db, SQL.seal))?.n);
  return { status: n < SEAL_TRIGGERS.length ? "red" : "ok", value: n, expect: SEAL_TRIGGERS.length };
}
async function evidenceSealCheck(c) {
  const n = num((await first(c.db, SQL.evidenceSeal))?.n);
  return { status: n < EVIDENCE_SEAL_TRIGGERS.length ? "warn" : "ok", value: n, expect: EVIDENCE_SEAL_TRIGGERS.length };
}

async function countsCheck(c) {
  const ids = await first(c.db, SQL.maxIds);
  const tables = {};
  if (tooBig(ids, COUNT_TABLES)) {
    for (const t of COUNT_TABLES) tables[t] = { max_id: num(ids?.[t]) };
    return sizeWarn({ tables });
  }
  for (const t of COUNT_TABLES) { const r = await first(c.db, SQL.count[t]); tables[t] = { n: num(r?.n), max_id: num(r?.max_id) }; }
  const prev = parse((await first(c.db, SQL.prevCounts, c.universe, c.day))?.detail_json);
  let fell = 0;
  for (const t of COUNT_TABLES) {
    const p = prev?.tables?.[t];
    if (!p) continue;
    if ((p.n != null && tables[t].n < num(p.n)) || (p.max_id != null && tables[t].max_id < num(p.max_id))) fell += 1;
  }
  return { status: fell > 0 ? "red" : "ok", value: fell, expect: 0, detail: { tables, first: prev ? 0 : 1 } };
}

async function conservationCheck(c) {
  const ids = await first(c.db, SQL.maxIds);
  if (tooBig(ids, ["items", "aux_items", "grades", "aux_grades"])) return sizeWarn();
  const since = at(c.now - VALVE.windowDays * DAY);
  const detail = {};
  let broken = 0, form = 0;
  for (const pipe of Object.keys(PIPES)) {
    const s = await first(c.db, SQL.state[pipe]);
    const other = num(s?.n) - num(s?.graded) - num(s?.skipped) - num(s?.waiting);
    const pointer = num((await first(c.db, SQL.pointer[pipe], since))?.n);
    const f = num((await first(c.db, SQL.form[pipe]))?.n);
    const bad = other + num(s?.graded_no_grade) + num(s?.skipped_no_reason) + pointer;
    broken += bad; form += f;
    detail[pipe] = { n: num(s?.n), graded: num(s?.graded), skipped: num(s?.skipped), waiting: num(s?.waiting), other_state: other,
      graded_no_grade: num(s?.graded_no_grade), skipped_no_reason: num(s?.skipped_no_reason), with_grade: num(s?.with_grade),
      pointer_not_newest: pointer, graded_at_form: f, broken: bad };
  }
  detail.graded_at_form = form;
  return { status: broken > 0 ? "red" : form > 0 ? "warn" : "ok", value: broken, expect: 0, detail };
}

async function eventsCheck(c) {
  const { lo } = await bounds(c);
  const young = at(c.now - YOUNG_MS);
  const detail = { dry: c.dry ? 1 : 0 };
  let still = 0, repaired = 0;
  for (const pipe of Object.keys(PIPES)) {
    const missing = num((await first(c.db, EVENTS[pipe].missing, lo[pipe], young))?.n);
    let wrote = 0, after = 0;
    if (!c.dry && missing > 0) {
      wrote = changes(await c.db.prepare(EVENTS[pipe].repair).bind(lo[pipe], at(c.now), young).run());
      after = num((await first(c.db, EVENTS[pipe].missing, lo[pipe], young))?.n);
    }
    detail[pipe] = { missing, repaired: wrote, still_missing: after, ...(c.dry ? { would_repair: missing } : {}) };
    still += after; repaired += c.dry ? missing : wrote;
  }
  return { status: still > 0 ? "red" : repaired > 0 ? "warn" : "ok", value: still, expect: 0, detail };
}

async function retractionsCheck(c) {
  const { lo } = await bounds(c);
  const open = at(c.now - OPEN_MS);
  const due = { superseded: 0, retracted: 0 };
  for (const r of await all(c.db, RETRACTIONS.count, lo.coverage, open)) if (r.kind in due) due[r.kind] = num(r.n);
  const n = due.superseded + due.retracted;
  let wrote = 0;
  if (!c.dry && n > 0) wrote = changes(await c.db.prepare(RETRACTIONS.repair).bind(lo.coverage, open, at(c.now)).run());
  return { status: "ok", value: c.dry ? n : wrote, expect: null, detail: { ...due, written: wrote, dry: c.dry ? 1 : 0 } };
}

async function partitionCheck(c) {
  const ids = await first(c.db, SQL.maxIds);
  if (tooBig(ids, ["grades", "aux_grades"])) return sizeWarn();
  const open = at(c.now - OPEN_MS);
  const done = new Set((await all(c.db, SQL.backfilled)).map((r) => String(r.key).split(":")[1]));
  const detail = {};
  const statuses = [];
  let unclassified = 0;
  for (const pipe of Object.keys(PIPES)) {
    const r = await first(c.db, PARTITION[pipe], open);
    const d = { n: num(r?.n), current: num(r?.current), with_event: num(r?.with_event), open: num(r?.open), unclassified: num(r?.unclassified),
      current_with_event: num(r?.current_with_event), events_backfilled: done.has(pipe) ? 1 : 0 };
    detail[pipe] = d;
    unclassified += d.unclassified;
    statuses.push(d.unclassified > 0 ? (done.has(pipe) ? "red" : "warn") : "ok", d.current_with_event > 0 ? "warn" : "ok");
  }
  return { status: worst(statuses), value: unclassified, expect: 0, detail };
}

async function stampsCheck(c) {
  const { lo } = await bounds(c);
  const young = at(c.now - YOUNG_MS);
  const detail = { dry: c.dry ? 1 : 0 };
  let value = 0, late = 0;
  for (const pipe of Object.keys(PIPES)) {
    const S = STAMPS[pipe];
    const missing = num((await first(c.db, S.missing, lo[pipe], young))?.n);
    let repaired = 0, still = missing, preview = null;
    if (c.dry) preview = missing > 0 ? await first(c.db, S.preview, lo[pipe], young) : null;
    else if (missing > 0) {
      repaired = changes(await c.db.prepare(S.repair).bind(lo[pipe], at(c.now), young).run());
      still = num((await first(c.db, S.missing, lo[pipe], young))?.n);
    } else still = 0;
    const st = await first(c.db, S.stats, lo[pipe]);
    const d = { missing, repaired, still_missing: c.dry ? 0 : still, untied: num(st?.untied), late: num(st?.late), n: num(st?.n) };
    if (c.dry) Object.assign(d, { would_late: num(preview?.late), would_none: num(preview?.none), would_untied: num(preview?.untied) });
    detail[pipe] = d;
    value += d.untied + d.still_missing + (c.dry ? d.would_untied : 0);
    late += d.late + (c.dry ? d.would_late : 0);
  }
  return { status: value > 0 ? "red" : late > 0 ? "warn" : "ok", value, expect: 0, detail };
}

async function versionsCheck(c) {
  const { lo } = await bounds(c);
  const detail = {};
  let value = 0;
  for (const pipe of Object.keys(PIPES)) {
    const st = await first(c.db, STAMPS[pipe].stats, lo[pipe]);
    detail[pipe] = { mismatch: num(st?.mismatch), unasserted: num(st?.unasserted), n: num(st?.n) };
    value += detail[pipe].mismatch + detail[pipe].unasserted;
  }
  return { status: value > 0 ? "warn" : "ok", value, expect: 0, detail };
}

async function journalCheck(c) {
  const from = dayStart(c.day), to = dayStart(addDays(c.day, 1));
  const since = at(c.now - LOST_DAYS * DAY);
  const detail = { rejects_day: num((await first(c.db, JOURNAL.rejects, from, to))?.n), lost: {}, items: {} };
  let lost = 0;
  for (const pipe of Object.keys(PIPES)) {
    const n = num((await first(c.db, JOURNAL[pipe].lost, since))?.n);
    detail.lost[pipe] = n;
    detail.items[pipe] = n > 0 ? (await all(c.db, JOURNAL[pipe].ids, since)).map((r) => num(r.id)) : [];
    lost += n;
  }
  return { status: lost > 0 ? "red" : "ok", value: lost, expect: 0, detail };
}

async function runsCheck(c) {
  const from = dayStart(c.day), to = dayStart(addDays(c.day, 1));
  const detail = { reads: {} };
  let accepted = 0, chars = 0;
  for (const pipe of Object.keys(PIPES)) {
    const r = await first(c.db, RUNS.facts, from, to, pipe);
    detail[pipe] = { runs: num(r?.runs), claims: num(r?.claims), items: num(r?.items), chars_items: num(r?.chars_items), chars_text: num(r?.chars_text),
      accepted: num(r?.accepted), rejected: num(r?.rejected) };
    accepted += detail[pipe].accepted;
    chars += detail[pipe].chars_items;
  }
  for (const r of await all(c.db, RUNS.reads, from, to)) {
    detail.reads[String(r.route)] = { n: num(r.n), chars: num(r.chars) };
    chars += num(r.chars);
  }
  detail.chars_per_grade = accepted > 0 ? Math.round(chars / accepted) : null;
  return { status: "ok", value: accepted, expect: null, detail };
}

// One feed read: pages of the handler's own answer, newest first, until a page holds no card first seen in
// the window, the feed has no next page, or VALVE.pages pages were read.
async function readFeed(feedFn, qs, since) {
  const rows = new Map();
  let before = null, pages = 0, truncated = false;
  for (;;) {
    const res = await feedFn(before == null ? qs : `${qs}&before_id=${before}`);
    if (res && typeof res.status === "number" && res.status !== 200) throw new Error(`feed answered ${res.status}`);
    const body = res && typeof res.json === "function" ? await res.json() : res;
    pages += 1;
    let inWindow = 0;
    for (const r of Array.isArray(body?.items) ? body.items : []) {
      if (r?.first_seen == null || String(r.first_seen) < since) continue;
      inWindow += 1;
      if (!rows.has(r.item_id)) rows.set(r.item_id, r);
    }
    before = body?.next_before_id ?? null;
    if (!inWindow || before == null) break;
    if (pages >= VALVE.pages) { truncated = true; break; }
  }
  return { rows, pages, truncated };
}

async function valveBase(c, pipe, since) {
  const r = await first(c.db, valveBaseSql(pipe, c.deps), since, VALVE.floor);
  const base = { graded_70: num(r?.graded_70), shown_expected: num(r?.shown_expected), duplicate: num(r?.duplicate), held: num(r?.held),
    skipped_with_grade: num(r?.skipped_with_grade), outside_universe: num(r?.outside_universe), muted: num(r?.muted), duplicate_any: num(r?.duplicate_any) };
  if (pipe === "aux") Object.assign(base, { covered: num(r?.covered), rival_twin: num(r?.rival_twin) });
  return base;
}
const causesSum = (b) => b.outside_universe + b.muted + b.skipped_with_grade + b.held + b.duplicate + (b.covered || 0) + (b.rival_twin || 0) + b.shown_expected;

async function valveCheck(c, pipe) {
  const feedFn = c.deps?.feeds?.[pipe];
  if (typeof feedFn !== "function") throw new Error(`no ${pipe} feed`);
  if (!Array.isArray(c.deps?.tickers) || typeof c.deps?.muted !== "string") throw new Error("no tickers or muted list");
  const since = at(c.now - VALVE.windowDays * DAY), since1 = at(c.now - DAY);
  const tunedQs = `min_score=${VALVE.floor}&pin_lead_hours=0&limit=${VALVE.limit}`;
  const untunedQs = `min_score=${VALVE.floor}&order=newest&limit=${VALVE.limit}`;
  const read = async () => {
    const tuned = await readFeed(feedFn, tunedQs, since);
    const untuned = await readFeed(feedFn, untunedQs, since);
    return { tuned, untuned, base: await valveBase(c, pipe, since) };
  };
  const hiddenOther = (s) => [...s.untuned.rows.values()].some((r) => !s.tuned.rows.has(r.item_id) && r.label !== "noise" && Number(r.demoted) !== 1);
  // A grade can land between the three reads: when the scores-only set differs from the base, or a card is
  // missing from For You for another reason, read all three once more and judge the second reading.
  let s = await read(), reread = 0;
  if (!s.tuned.truncated && !s.untuned.truncated && (s.untuned.rows.size !== s.base.shown_expected || hiddenOther(s))) {
    reread = 1;
    s = await read();
  }
  const { tuned, untuned, base } = s;
  const truncated = tuned.truncated || untuned.truncated;
  const muted = num((await first(c.db, valveMutedSql(pipe, c.deps), since, VALVE.floor))?.n);

  const added = [...tuned.rows.values()].filter((r) => !untuned.rows.has(r.item_id));
  const removed = [...untuned.rows.values()].filter((r) => !tuned.rows.has(r.item_id));
  const raisedBy = (r) => Number(r.raised_in) === 1 || Number(r.owner_pick) === 1;
  const liftedBy = (r) => !raisedBy(r) && Number(r.lifted) > 0 && !r.label;
  const v = {
    floor: VALVE.floor, window_days: VALVE.windowDays, untuned: untuned.rows.size, shown: tuned.rows.size, added: added.length,
    added_raised: added.filter(raisedBy).length, added_lifted: added.filter(liftedBy).length,
    added_other: added.filter((r) => !raisedBy(r) && !liftedBy(r)).length,
    removed_noise: removed.filter((r) => r.label === "noise").length,
    removed_demote: removed.filter((r) => r.label !== "noise" && Number(r.demoted) === 1).length,
    removed_other: removed.filter((r) => r.label !== "noise" && Number(r.demoted) !== 1).length,
    muted_hidden: muted, base,
    day: { untuned: [...untuned.rows.values()].filter((r) => String(r.first_seen) >= since1).length,
      shown: [...tuned.rows.values()].filter((r) => String(r.first_seen) >= since1).length,
      added: added.filter((r) => String(r.first_seen) >= since1).length },
    pages: { tuned: tuned.pages, untuned: untuned.pages }, reread,
  };
  const sums = causesSum(base) === base.graded_70;
  const red = !sums || (!truncated && (v.removed_other > 0 || untuned.rows.size !== base.shown_expected));
  if (truncated) v.skipped = "size";
  if (!sums) v.causes_differ = 1;
  if (!truncated && untuned.rows.size !== base.shown_expected) v.base_differs = 1;
  return { status: red ? "red" : truncated || v.added_other > 0 ? "warn" : "ok", value: v.removed_other, expect: 0, detail: v };
}

// ROUTE_NAMED valve (report-only): Coverage stubs skipped not_named, first seen in the last 14 days, whose row is on
// neither tab: no aux row an hour after the stub was stored, or an aux row skipped for a reason other than the ones
// the row would have had on Coverage too. Counted by the aux row's skip reason ('no_aux_row' when none). Warn, never red.
export const NAMED_VALVE_DAYS = 14;
export const NAMED_VALVE_OK_REASONS = Object.freeze(["muted_source", "bad_url", "story_dup", "archive_seed", "undated_burst", "own_words"]);
export const NAMED_VALVE_SQL = `SELECT COALESCE(a.skip_reason, CASE WHEN a.id IS NULL THEN 'no_aux_row' ELSE 'skipped' END) AS k, COUNT(*) AS n
  FROM items c LEFT JOIN aux_items a ON a.nm_rowid = c.nm_rowid
 WHERE c.state = 'skipped' AND c.skip_reason = 'not_named' AND c.nm_first_seen >= ?1
   AND ((a.id IS NULL AND c.ingested_at <= ?2)
        OR (a.state = 'skipped' AND COALESCE(a.skip_reason, '') NOT IN (${NAMED_VALVE_OK_REASONS.map((r) => `'${r}'`).join(", ")})))
 GROUP BY 1 ORDER BY 1`;
async function namedValveCheck(c) {
  const rows = (await c.db.prepare(NAMED_VALVE_SQL).bind(at(c.now - NAMED_VALVE_DAYS * DAY), at(c.now - HOUR)).all()).results || [];
  const byReason = Object.fromEntries(rows.map((r) => [r.k, Number(r.n) || 0]));
  const total = Object.values(byReason).reduce((a, b) => a + b, 0);
  return { status: total > 0 ? "warn" : "ok", value: total, expect: 0, detail: { by_reason: byReason } };
}

const RUNNERS = {
  text_kept: textKeptCheck, // document store (DOC_STORE)
  text_cuts: textCutsCheck, // cut record (CUT_MANIFEST)
  figures_quoted: figuresQuotedCheck, // GRADE_CHECKS (grounding-tile.js)
  seal: sealCheck, evidence_seal: evidenceSealCheck, counts: countsCheck, conservation: conservationCheck, events: eventsCheck,
  retractions: retractionsCheck, partition: partitionCheck, stamps: stampsCheck, versions: versionsCheck, journal: journalCheck, runs: runsCheck,
  why_kept: whyKeptCheck, // FULL_WHY (why-kept.js)
  valve_coverage: (c) => valveCheck(c, "coverage"), valve_aux: (c) => valveCheck(c, "aux"),
  intake: intakeCheck,
  more_reads: moreReadsCheck, // MORE_VIEW (more-route.js)
  triage: triageCheck,
  raise_kept: raiseKeptCheck, // RAISE_EXAMPLES (raise-examples.js)
  raise_shown: (c) => (c.pastGrades ? pastGradesCheck(c) : raiseShownCheck(c)), // PAST_GRADES (past-grades.js), else RAISE_EXAMPLES (raise-examples.js)
  claude_vs_you: claudeVsYouCheck, // owner-tiles.js
  test_capacity: testCapacityCheck, // owner-tiles.js
  named_valve: namedValveCheck, // ROUTE_NAMED
};

async function writeRow(c, row) {
  try {
    await c.db.prepare(SQL.upsert).bind(c.universe, c.day, row.check_id, row.status, row.value, row.expect,
      row.detail == null ? null : JSON.stringify(row.detail), row.ran_at, row.ms).run();
  } catch (e) {
    c.writeFailed += 1;
    warnOnce("checks write", e);
  }
}

// Every check of CHECKS for one UTC day, then the 'ran' row. dry: compute and write nothing (no repair either).
// deps: { tickers, muted, feeds: { coverage, aux } } from index.js (the valve count).
export async function runChecks(env, { now = Date.now(), day, dry = true, deps = {} } = {}) {
  const c = { db: env.DB, news: env.NEWS, trace: traceOn(env), raises: raiseMode(env), now: Number(now), day: day ?? dayOf(Number(now) - DAY), dry: dry !== false, deps, universe: universeFor(),
    writeFailed: 0 };
  c.figures = tileMode(env); // GRADE_CHECKS: the figures_quoted tile reads its mode here
  c.labelLive = labelRemoveOn(env); // LABEL_REMOVE: the claude_vs_you, raise_kept and raise_shown tiles skip a removed label
  const start = Date.now();
  const rows = [];
  c.pastGrades = pastGradesOn(env);
  c.moreView = moreViewOn(env); // MORE_VIEW: the more_reads tile reads only when on
  for (const id of CHECKS) {
    const t0 = Date.now();
    let r;
    if (t0 - start > BUDGET_MS) r = { status: "error", value: null, expect: null, detail: { skipped: "time" } };
    else {
      try { r = await RUNNERS[id](c); }
      catch (e) { r = { status: "error", value: null, expect: null, detail: { error: String(e?.message ?? e).slice(0, ERROR_MAX) } }; }
    }
    const row = { day: c.day, check_id: id, status: STATUSES.includes(r?.status) ? r.status : "error", value: intOrNull(r?.value), expect: intOrNull(r?.expect),
      detail: r?.detail ?? null, ran_at: at(c.now), ms: Date.now() - t0 };
    rows.push(row);
    if (!c.dry) await writeRow(c, row);
  }
  const good = rows.filter((r) => r.status === "ok" || r.status === "warn").length;
  const ran = { day: c.day, check_id: "ran", status: "ok", value: good, expect: CHECKS.length, detail: { checks: CHECKS.length, ok_or_warn: good },
    ran_at: at(c.now), ms: Date.now() - start };
  rows.push(ran);
  if (!c.dry) await writeRow(c, ran);
  return { day: c.day, rows, status: worst(rows.map((r) => r.status)), ms: Date.now() - start, write_failed: c.writeFailed };
}

// The cron stage. Returns { ran: false, skipped } or { ran: true, day, status, checks, ms }; index.js logs
// "ledger" only when it ran.
export async function ledgerTick(env, { now, ...deps } = {}) {
  if (!checksOn(env)) return { ran: false, skipped: "off" };
  const t = Number(now);
  if (!Number.isFinite(t)) throw new Error("ledger: scheduledTime required");
  const day = dayOf(t - DAY);
  if (await first(env.DB, SQL.done, universeFor(), day)) return { ran: false, skipped: "done" };
  const r = await runChecks(env, { now: t, day, dry: false, deps });
  return { ran: true, day, status: r.status, checks: Object.fromEntries(r.rows.map((x) => [x.check_id, x.status])), ms: r.ms };
}

// --- The answer: GET /v1/ledger and the reconcile action --------------------------------------
// rows: { day, check_id, status, value, expect, detail (object) | detail_json, ran_at }, newest day first.
// older: the newest 'ran' and 'backup' rows from before the 14-day read, when it holds none of that id.
function view(rows, { now, detail = false, stale: staleAllowed = true, older = [] }) {
  const detailOf = (r) => (r.detail !== undefined ? r.detail : parse(r.detail_json));
  const ran = rows.find((r) => r.check_id === "ran");
  const lastRan = ran ?? older.find((r) => r.check_id === "ran");
  // The tiles' day: the newest day with a 'ran' row; with none in the read (a tick that stopped part way),
  // the newest day with a check row.
  const day = ran ? ran.day : rows.find((r) => CHECKS.includes(r.check_id))?.day ?? lastRan?.day ?? null;
  const labelOf = (r) => (r.check_id === "raise_shown" && detailOf(r)?.past_grades ? PAST_LABEL : LABEL[r.check_id]);
  const tile = (r, status = r.status) => ({ id: r.check_id, label: labelOf(r), status, value: intOrNull(r.value), expect: intOrNull(r.expect),
    ...(detail ? { detail: detailOf(r) } : {}) });
  const tiles = [];
  if (day) for (const id of CHECKS) { const r = rows.find((x) => x.day === day && x.check_id === id); if (r) tiles.push(tile(r)); }
  for (const id of REPORTED) {
    const r = rows.find((x) => x.check_id === id) ?? older.find((x) => x.check_id === id);
    if (!r) continue;
    const old = id === "backup" && now - Date.parse(r.ran_at) > BACKUP_STALE_MS;
    tiles.push(tile(r, old ? "stale" : r.status));
  }
  // RECALL_CHECK: the weekly tiles, after the reported ones.
  for (const id of WEEKLY) {
    const r = rows.find((x) => x.check_id === id) ?? older.find((x) => x.check_id === id);
    if (r) tiles.push(tile(r, now - Date.parse(r.ran_at) > WEEKLY_STALE_MS ? "stale" : r.status));
  }
  // "none" only when no row exists. Stale (plan check 7): the newest 'ran' row is over 26 hours old, or rows
  // exist and none of the last 14 days is a 'ran' row (a missing row is an alarm too).
  const any = rows.length > 0 || older.length > 0;
  const stale = staleAllowed && any && (!ran || now - Date.parse(ran.ran_at) > STALE_MS);
  // The roll-up: red > error > warn > ok. A stale backup tile counts as warn: the status "stale" is the 'ran' rule alone.
  const status = !any ? "none" : stale ? "stale" : worst(tiles.map((t) => (t.status === "stale" ? "warn" : t.status)));
  const of = (id) => { const r = day && rows.find((x) => x.day === day && x.check_id === id); return r ? detailOf(r) : null; };
  const runs = of("runs");
  const history = [];
  for (const r of rows) {
    if (r.check_id === "ran") continue;
    const h = history.find((x) => x.day === r.day);
    if (h) h.status = worst([h.status, r.status]); else history.push({ day: r.day, status: r.status });
  }
  return {
    day, ran_at: lastRan ? lastRan.ran_at : null, stale, status, tiles,
    valve: { coverage: countsOnly(of("valve_coverage")) || {}, aux: countsOnly(of("valve_aux")) || {} },
    runs: { coverage: countsOnly(runs?.coverage) || {}, aux: countsOnly(runs?.aux) || {}, reads: countsOnly(runs?.reads) || {},
      chars_per_grade: Number.isFinite(runs?.chars_per_grade) ? runs.chars_per_grade : null },
    history: history.map((h) => ({ day: h.day, status: h.status === "stale" ? "warn" : h.status })),
  };
}

const EMPTY = () => ({ day: null, ran_at: null, stale: false, status: "none", tiles: [], valve: { coverage: {}, aux: {} },
  runs: { coverage: {}, aux: {}, reads: {}, chars_per_grade: null }, history: [] });

// GET /v1/ledger (roles app and admin). who: lib.js whoFor; the stored detail only for admin with ?detail=1.
export async function ledgerRoute(env, url, who) {
  const now = Date.now();
  const detail = who?.actor === "admin" && url.searchParams.get("detail") === "1";
  const universe = universeFor(who);
  let rows;
  const older = [];
  try {
    rows = await all(env.DB, SQL.tiles, universe, dayOf(now - HISTORY_DAYS * DAY));
    // No 'ran' or 'backup' row in the 14 days: one primary-key read for the newest before them, so a long silence
    // reads stale (not "none") and the backup tile keeps its stale mark.
    for (const id of ["ran", "backup"]) {
      if (rows.some((r) => r.check_id === id)) continue;
      const r = await first(env.DB, SQL.newest, universe, id);
      if (r) older.push(r);
    }
    // RECALL_CHECK: a weekly tile past the 14 days still shows, stale (one read bounded to WEEKLY_READ_DAYS).
    const absent = WEEKLY.filter((id) => !rows.some((r) => r.check_id === id));
    if (absent.length) {
      const weekly = await all(env.DB, WEEKLY_NEWEST_SQL, universe, dayOf(now - WEEKLY_READ_DAYS * DAY));
      for (const id of absent) { const r = weekly.find((x) => x.check_id === id); if (r) older.push(r); }
    }
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return json(EMPTY());
    throw e;
  }
  return json(view(rows, { now, detail, older }));
}

// POST /v1/admin/ledger {action: "reconcile", day?: "YYYY-MM-DD" (default yesterday UTC), dry_run}. Dry unless
// dry_run is false; a real run rewrites that day's rows. Answers the GET /v1/ledger object for that day, with
// each tile's detail, plus dry_run.
export async function reconcile(env, body, deps = {}) {
  const now = Date.now();
  const day = body?.day == null ? dayOf(now - DAY) : body.day;
  if (!isDay(day)) return { error: "day must be YYYY-MM-DD" };
  const dry = body?.dry_run !== false;
  const r = await runChecks(env, { now, day, dry, deps });
  return { ...view(r.rows, { now, detail: true, stale: false }), dry_run: dry, write_failed: r.write_failed };
}

// POST /v1/admin/ledger {action: "report", check_id: "backup" | "reachable", day, status, value, expect, detail?}.
// One row, counts only (detail: numbers or objects of numbers, at most 2,000 bytes). Always writes.
export async function reportCheck(env, body) {
  const id = body?.check_id;
  if (!REPORTED.includes(id)) return { error: `check_id must be one of ${REPORTED.join(", ")}` };
  if (!isDay(body?.day)) return { error: "day must be YYYY-MM-DD" };
  if (!STATUSES.includes(body?.status)) return { error: `status must be one of ${STATUSES.join(", ")}` };
  const intOk = (v) => v == null || Number.isSafeInteger(v);
  if (!intOk(body?.value) || !intOk(body?.expect)) return { error: "value and expect must be integers or null" };
  let detailJson = null;
  if (body?.detail != null) {
    const d = countsOnly(body.detail);
    if (!d || JSON.stringify(d) !== JSON.stringify(body.detail)) return { error: "detail must hold counts only" };
    detailJson = JSON.stringify(d);
    if (new TextEncoder().encode(detailJson).length > DETAIL_MAX) return { error: `detail is over ${DETAIL_MAX} bytes` };
  }
  const value = body.value ?? null, expect = body.expect ?? null;
  await env.DB.prepare(SQL.upsert).bind(universeFor(), body.day, id, body.status, value, expect, detailJson, at(Date.now()), null).run();
  return { ok: true, dry_run: false, value, expect };
}
