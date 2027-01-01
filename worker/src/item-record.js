// Grade ledger (GL-B2): the item record, one permanent page per news row.
//   GET /v1/item?kind=coverage|aux&id=<integer> (app, admin) and the portal's /p/item (portal-item.js).
// Every grade ever stored for the item (current, superseded and retracted; every ticker; the same
// news row in the other pipeline as `twin`), every label, and the state, skip, story-copy,
// duplicate and audit facts that exist today. Nothing records a state change yet, so
// history.recorded says "current state only". Read-only: SELECT statements only, no write.
// Rules:
//   - The status of a grade comes from grade-current.js (the one definition of "current").
//   - Every read binds the caller's universe (grade-current.js ledgerUniverse): another universe's
//     item is 404 with the unknown-item text, and none of its grades, labels, story copies,
//     duplicates or audit lines is ever listed.
//   - Text is quoted, never served whole: the first 420 characters of the stored excerpt and its
//     length; the aux page text only by status and length. Columns are listed by name.
//   - No silent cap: each list carries a truncated or *_more flag when its read hit the cap.
//   - hidden_by lists why the item is hidden from For You and Today, computed from fields the
//     reads already return (no extra statement), in the feeds' own rules.
//   - Story copies, duplicates, audit lines and input stamps each read inside their own
//     try/catch: a failure empties that part and never fails the record.
//   - Input stamps (STAMP_SQL, lane A's grade_stamps, claim_inputs and ledger_texts): each grade
//     carries `input`, what it was made from: the trust level, a short hash, when the input was
//     recorded, and a quote of at most 600 characters of the text. A grade graded before records
//     began whose stored text was fetched after it ("changed_after") gets no quote. A grade with no
//     stamp row keeps input null. Any error of the stamp read gives stamps "unavailable" and input
//     null on every grade; the rest of the record is unchanged.
//   - Full grader notes (FULL_WHY, WHY_FULL_SQL): each grade carries why_full, the grader's whole why when its
//     stored why keeps only the first 400 characters ({ chars, stored_chars, text }), else null; fullwhys is "ok",
//     or "unavailable" when the read throws (then every why_full is null and the rest is unchanged).
// Imports lib.js, grade-current.js, dup-fold.js and view-switches.js only (the portal import rule, S18, allows all four).
import { json, HELD_SQL, TAKEN_BACK, GATE_DROP_REASONS, routeNamedOn } from "./lib.js";
import { coverageStatusSql, auxStatusSql, ledgerUniverse } from "./grade-current.js";
// DUP_FOLD: the feeds' duplicate guard (dup-fold.js imports lib.js only; view-switches.js nothing). The item page
// (portal-item.js) takes the switch and the guard words from here.
import { dupGuardSql, DUP_CHECK_TEXT } from "./dup-fold.js";
import { dupFoldOn, fullWhyOn } from "./view-switches.js";
import { labelRemoveOn } from "./label-live.js"; // LABEL_REMOVE: a removed label is marked removed in the history
export { dupFoldOn, DUP_CHECK_TEXT };
export { fullWhyOn }; // FULL_WHY: the item page takes the switch from here
export { routeNamedOn }; // ROUTE_NAMED: the item page takes the switch from here
export { labelRemoveOn }; // LABEL_REMOVE: the item page takes the switch from here

export const RECORD_CAPS = { grades: 200, labels: 200, copies: 20, dups: 20, audit: 25, quote: 600, snippet: 420 };
// R8: the input-stamp reader's statement per pipeline, one SELECT over a json_each list of grade ids
// (at most 200, so at most 200 rows: one stamp per grade). level: served (tied at submit to the
// stamp of its claim or of an earlier claim of the same run), served_late (tied by the daily
// check), the backfill's tier for a grade graded before records began (probable_title,
// probable_unchanged, probable_feed, changed_after), none (a stamp row with no input). No row: no
// stamp. The title is always inline in meta_json (only long texts are moved out), so it is text.
const stampSql = (pipeline) => `SELECT s.grade_id, COALESCE(c.payload_sha, c.text_sha) AS input_hash, c.at AS stamped_at,
       CASE s.tie WHEN 'claim' THEN 'served' WHEN 'run' THEN 'served' WHEN 'late' THEN 'served_late'
                  WHEN 'probable' THEN c.tier ELSE 'none' END AS level,
       c.excerpt_status, c.text_chars AS chars, substr(t.body, 1, ${RECORD_CAPS.quote}) AS quote, json_extract(c.meta_json, '$.title') AS title
  FROM grade_stamps s LEFT JOIN claim_inputs c ON c.id = s.input_id LEFT JOIN ledger_texts t ON t.sha = c.text_sha
 WHERE s.pipeline = '${pipeline}' AND s.grade_id IN (SELECT value FROM json_each(?1)) LIMIT ${RECORD_CAPS.grades + 1}`;
export const STAMP_SQL = { coverage: stampSql("coverage"), aux: stampSql("aux") };
// The levels whose stored text may be quoted. changed_after: the text was fetched after the grade,
// so it is not what the grader saw and is never quoted; probable_title and none have no text.
export const QUOTED_LEVELS = ["served", "served_late", "probable_unchanged", "probable_feed"];
export const ITEM_KINDS = ["coverage", "aux"];
export const BAD_QUERY = "kind must be coverage or aux, id an integer";
export const RECORDED_TEXT = "current state only";
const ID_RE = /^\d{1,12}$/;
const NO_MUTE = "(SELECT NULL WHERE 0)";
const C = RECORD_CAPS;

// { kind, id } from a URLSearchParams, or null when kind or id is malformed (no statement runs).
export function parseItemQuery(params) {
  const kind = params?.get?.("kind");
  const id = params?.get?.("id");
  if (!ITEM_KINDS.includes(kind) || typeof id !== "string" || !ID_RE.test(id)) return null;
  return { kind, id: Number(id) };
}

// --- Statements ------------------------------------------------------------------------------------
const mutedIn = (muted) => (typeof muted === "string" && muted ? muted : NO_MUTE);

// R1: the coverage item.
const itemSql = (muted) => `SELECT i.id, i.nm_rowid, i.ticker, i.source_key, i.role, i.affects, i.category, i.title, i.url, i.published,
       i.nm_first_seen, i.ingested_at, i.state, i.skip_reason, i.attempts, i.admit, i.released_at, i.story_of, i.grade_id, i.headline,
       i.headline_tag, i.headline_at, i.excerpt_status, i.excerpt_source, i.excerpt_at, i.excerpt_cap, length(i.excerpt) AS excerpt_chars,
       substr(i.excerpt, 1, ${C.snippet}) AS snippet, ${HELD_SQL("i.")} AS held, (i.source_key IN ${mutedIn(muted)}) AS muted_source
  FROM items i WHERE i.id = ?1 AND i.universe_id = ?2`;
// R1a: the aux item.
const auxItemSql = (muted) => `SELECT i.id, i.nm_rowid, i.source_key, i.entity_key, i.entity_name, i.status, i.url, i.title, i.published,
       i.category, i.nm_first_seen, i.ingested_at, i.state, i.skip_reason, i.attempts, i.admit, i.released_at, i.story_of, i.coverage_subject,
       i.affects, i.grade_id, i.headline, i.headline_tag, i.headline_at, i.excerpt_status, length(i.excerpt) AS excerpt_chars,
       substr(i.excerpt, 1, ${C.snippet}) AS snippet, i.page_status, i.page_at, length(i.page_excerpt) AS page_chars,
       ${HELD_SQL("i.")} AS held, (i.source_key IN ${mutedIn(muted)}) AS muted_source
  FROM aux_items i WHERE i.id = ?1 AND i.universe_id = ?2`;
// R2: every coverage grade of an item, with its status.
export const GRADES_SQL = `SELECT g.id AS grade_id, g.ticker, g.run_id, g.rubric_version, g.model, g.score, g.band, g.rung, g.event_type,
       g.status_label, g.magnitude_usd, g.magnitude_pct, g.thesis_drivers, g.why, g.note_hook, g.confidence, g.read_source, g.flags,
       g.dup_of, g.graded_at, ${coverageStatusSql("g", "i")} AS status
  FROM grades g CROSS JOIN items i ON i.id = g.item_id
 WHERE g.item_id = ?1 AND g.universe_id = ?2 ORDER BY g.id DESC LIMIT ${C.grades + 1}`;
// R2a: every aux grade of an item, with its status.
export const AUX_GRADES_SQL = `SELECT g.id AS grade_id, g.run_id, g.entity, g.covered_ticker, g.score, g.band, g.event_type, g.why,
       g.reads_through, g.flags, g.confidence, g.read_source, g.dup_of, g.rubric_version, g.model, g.graded_at, ${auxStatusSql("g", "a")} AS status
  FROM aux_grades g CROSS JOIN aux_items a ON a.id = g.item_id
 WHERE g.item_id = ?1 AND g.universe_id = ?2 ORDER BY g.id DESC LIMIT ${C.grades + 1}`;
// R3 / R3a: every label of an item; LABEL_REMOVE on (the default): with each row's removal time (the history keeps a
// removed label, marked removed). The _OFF forms are the reads before label removal.
export const LABELS_SQL = `SELECT f.id AS feedback_id, f.label, f.reason, f.note, f.grade_id, f.ticker, f.created_at, lr.removed_at
  FROM feedback f LEFT JOIN label_removals lr ON lr.pipeline = 'coverage' AND lr.feedback_id = f.id WHERE f.item_id = ?1 AND f.universe_id = ?2 ORDER BY f.id DESC LIMIT ${C.labels + 1}`;
export const AUX_LABELS_SQL = `SELECT f.id AS feedback_id, f.label, f.reason, f.note, f.grade_id, f.created_at, lr.removed_at
  FROM aux_feedback f LEFT JOIN label_removals lr ON lr.pipeline = 'aux' AND lr.feedback_id = f.id WHERE f.item_id = ?1 AND f.universe_id = ?2 ORDER BY f.id DESC LIMIT ${C.labels + 1}`;
export const LABELS_SQL_OFF = `SELECT f.id AS feedback_id, f.label, f.reason, f.note, f.grade_id, f.ticker, f.created_at
  FROM feedback f WHERE f.item_id = ?1 AND f.universe_id = ?2 ORDER BY f.id DESC LIMIT ${C.labels + 1}`;
export const AUX_LABELS_SQL_OFF = `SELECT f.id AS feedback_id, f.label, f.reason, f.note, f.grade_id, f.created_at
  FROM aux_feedback f WHERE f.item_id = ?1 AND f.universe_id = ?2 ORDER BY f.id DESC LIMIT ${C.labels + 1}`;
// R4: the story copies of this item (rows whose story_of is this item).
export const COPIES_SQL = `SELECT c.id AS item_id, c.state, c.skip_reason, c.nm_first_seen AS first_seen
  FROM items c WHERE c.story_of = ?1 AND c.universe_id = ?2 ORDER BY c.id LIMIT ${C.copies + 1}`;
export const AUX_COPIES_SQL = `SELECT c.id AS item_id, c.state, c.skip_reason, c.nm_first_seen AS first_seen
  FROM aux_items c WHERE c.story_of = ?1 AND c.universe_id = ?2 ORDER BY c.id LIMIT ${C.copies + 1}`;
// R5 / R5a: grades that name this item as the copy they duplicate (coverage dup_of is text).
export const DUPS_SQL = `SELECT g.id AS grade_id, g.item_id, g.ticker, g.graded_at
  FROM grades g WHERE g.dup_of = ?1 AND g.universe_id = ?2 ORDER BY g.id DESC LIMIT ${C.dups + 1}`;
export const AUX_DUPS_SQL = `SELECT g.id AS grade_id, g.item_id, g.graded_at
  FROM aux_grades g WHERE g.dup_of = ?1 AND g.universe_id = ?2 ORDER BY g.id DESC LIMIT ${C.dups + 1}`;
// R5b (DUP_FOLD): one read, two arms. "check": the guard word of each duplicate grade of this item (?1 item, ?2
// universe), the feeds' own guard (dup-fold.js dupGuardSql): set when the duplicate shows as its own card. "dup":
// whether each grade of R5's list is its item's current grade (?3, a JSON list of grade ids).
// wide (phase 5): the wide-net keys as an SQL list (records.js wideNetListSql, passed in as the feeds pass it), for
// the guard's target_wide; absent, the text is as before.
export function dupCheckSql(kind, { tickers = [], muted, wide } = {}) {
  const aux = kind === "aux";
  const guard = dupGuardSql({ pipeline: aux ? "aux" : "coverage", g: "g", d: "d", tickers, muted: mutedIn(muted), wide });
  const t = aux ? "aux_grades g CROSS JOIN aux_items d" : "grades g CROSS JOIN items d";
  return `SELECT * FROM (SELECT 'check' AS part, g.id AS grade_id, NULLIF(${guard}, '') AS dup_check, NULL AS current
  FROM ${t} ON d.id = g.item_id WHERE g.item_id = ?1 AND g.universe_id = ?2 AND +g.band = 'duplicate' LIMIT ${C.grades + 1})
UNION ALL
SELECT * FROM (SELECT 'dup' AS part, g.id AS grade_id, NULL AS dup_check, (d.grade_id IS g.id) AS current
  FROM ${t} ON d.id = g.item_id WHERE g.id IN (SELECT value FROM json_each(?3)) AND g.universe_id = ?2 LIMIT ${C.dups + 1})`;
}
// R9 (FULL_WHY): the grader's full why of each listed coverage grade that has one (?1 pipeline, ?2 a JSON list of at
// most 200 grade ids), on the unique (pipeline, grade_id) index. Aux grades never have one (a longer aux why is refused).
export const WHY_FULL_SQL = `SELECT grade_id, raw_chars, stored_chars, body FROM grade_full_whys
 WHERE pipeline = ?1 AND grade_id IN (SELECT value FROM json_each(?2)) LIMIT ${C.grades + 1}`;
// R6a: audit lines whose target is the item itself ("Grade it"; aux labels).
export const AUDIT_SQL = `SELECT id, at, actor, via, action FROM audit_log
 WHERE target_kind = ?1 AND target_id = ?2 AND universe_id = ?3 ORDER BY id DESC LIMIT ${C.audit + 1}`;
// R6b: coverage label audit lines, stored as "<id>:<TICKER>" (";" is the character after ":").
export const AUDIT_LABEL_SQL = `SELECT id, at, actor, via, action FROM audit_log
 WHERE target_kind = ?1 AND target_id >= ?2 AND target_id < ?3 AND universe_id = ?4 ORDER BY id DESC LIMIT ${C.audit + 1}`;
// R7: the same news row in the other pipeline (nm_rowid is unique in both tables). Its title is
// what the twin's input stamps are compared with (title_differs).
export const AUX_TWIN_SQL = "SELECT a.id, a.state, a.skip_reason, a.title FROM aux_items a WHERE a.nm_rowid = ?1 AND a.universe_id = ?2";
export const COVERAGE_TWIN_SQL = "SELECT c.id, c.ticker, c.state, c.skip_reason, c.role, c.named_via, c.title FROM items c WHERE c.nm_rowid = ?1 AND c.universe_id = ?2";
// Check results (CHECKS_PAGE): the shadow checks of this item's grades in its own pipeline, newest first, found by
// grade_checks_item (pipeline, item_id, grade_id), named so the planner never walks the whole pipeline in grade order. Off (unset, "off" or any value but "on"): no statement, no `checks` key.
// On: each kind of result shows only 14 days after its own shadow start, per pipeline (the grade's own): the auto lines
// (figures found by value, entity, rule ids) after the pipeline's first check row; the fact verdicts and quotes after
// meta grounding_shadow_since_<pipeline>. Both starts are read once per 10 minutes an isolate.
export const checksPageOn = (env) => String(env?.CHECKS_PAGE ?? "").trim().toLowerCase() === "on";
export const CHECKS_MAX = 10;
export const CHECKS_SHADOW_MS = 14 * 86_400_000;
export const CHECKS_MEMO_MS = 10 * 60_000;
export const CHECKS_SINCE_KEYS = Object.freeze({ coverage: "grounding_shadow_since_coverage", aux: "grounding_shadow_since_aux" });
export const CHECKS_SQL = `SELECT k.grade_id, k.pipeline, k.v, k.mode, k.at, k.score, k.raw, k.sent_facts, k.served_text, k.figures, k.figures_ok, k.figures_auto,
       k.facts, k.facts_ok, k.facts_bad, k.facts_grader, k.entity, k.rules, k.rules_unknown, k.flags_json, k.detail_json
  FROM grade_checks k INDEXED BY grade_checks_item WHERE k.pipeline = ?1 AND k.item_id = ?2 AND k.universe_id = ?3 ORDER BY k.grade_id DESC, k.v DESC LIMIT ${CHECKS_MAX + 1}`;
// ?1 pipeline: the pipeline's auto-check start (its first check row, the earliest `at`), walked on grade_checks_at, only once
// grade_checks_item finds one row of the pipeline: a pipeline with no check row yet answers no row without walking the others.
export const CHECKS_START_SQL = "SELECT (SELECT at FROM grade_checks WHERE +pipeline = ?1 ORDER BY at LIMIT 1) AS at WHERE EXISTS (SELECT 1 FROM grade_checks INDEXED BY grade_checks_item WHERE pipeline = ?1)";
// ?1 the pipeline's meta key: its fact shadow start.
export const CHECKS_SINCE_SQL = "SELECT value FROM meta WHERE key = ?1";
// Document store (DOC_STORE): the item's stored documents, newest first, metadata only (never the text); found by
// doc_texts' unique (pipeline, item_id, sha) index.
export const DOCS_MAX = 5;
export const DOCS_SQL = `SELECT d.id AS doc_id, d.source_kind, d.status, d.fetched_at, d.full_chars, d.chars, d.bytes, d.truncated,
       substr(d.sha, 1, 12) AS sha12, substr(d.excerpt_sha, 1, 12) AS excerpt12
  FROM doc_texts d WHERE d.pipeline = ?1 AND d.item_id = ?2 AND d.universe_id = ?3 ORDER BY d.id DESC LIMIT ${DOCS_MAX + 1}`;
// Cut record (CUT_MANIFEST): what each stored excerpt of the item left out, newest first, counts and short headings only;
// found by doc_cuts_item (pipeline, item_id, id).
export const CUTS_MAX = 5;
export const CUTS_SQL = `SELECT k.id AS cut_id, k.doc_id, k.at, k.source_kind, k.budget, k.chars_in, k.chars_out, k.anchored, k.tail_chars, k.tail_sections,
       k.sent_total, k.sent_kept, k.sent_long, k.figs_doc, k.figs_out, k.items_doc, k.items_out, k.cut_any, k.rebuilt,
       substr(k.excerpt_sha, 1, 12) AS excerpt12, k.detail_json
  FROM doc_cuts k WHERE k.pipeline = ?1 AND k.item_id = ?2 AND k.universe_id = ?3 ORDER BY k.id DESC LIMIT ${CUTS_MAX + 1}`;
// What the grader read with the more route (MORE_VIEW): the item's more_reads rows, newest first, numbers and fixed words
// only (never text); found by more_reads_item (pipeline, item_id, id). Read only when MORE_VIEW is on.
export const READS_MAX = 20;
export const READS_SQL = `SELECT at, substr(claim_id, 1, 12) AS claim12, mode, outcome, reason, doc_id, win, chars
  FROM more_reads WHERE pipeline = ?1 AND item_id = ?2 AND universe_id = ?3 ORDER BY id DESC LIMIT ${READS_MAX + 1}`;
// MORE_VIEW (Worker secret, trimmed, any case): "on" shows the item's more reads; unset or any other value is off.
export const moreViewOn = (env) => String(env?.MORE_VIEW ?? "").trim().toLowerCase() === "on";

// --- Shaping ---------------------------------------------------------------------------------------
function list(v) {
  if (typeof v !== "string" || !v) return [];
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
}
const rowsOf = (res) => res?.results || [];
const capped = (rows, cap) => ({ rows: rows.slice(0, cap), more: rows.length > cap });

const coverageGrade = (g, item) => ({
  grade_id: g.grade_id, pipeline: "coverage", ticker: g.ticker, primary: g.ticker === item.ticker, status: g.status,
  score: g.score, band: g.band, rung: g.rung, event_type: g.event_type, status_label: g.status_label,
  magnitude_usd: g.magnitude_usd, magnitude_pct: g.magnitude_pct, thesis_drivers: list(g.thesis_drivers), why: g.why, note_hook: g.note_hook,
  confidence: g.confidence, read_source: g.read_source, flags: list(g.flags), dup_of: g.dup_of,
  graded_at: g.graded_at, rubric_version: g.rubric_version, model: g.model, run_id: g.run_id, input: null,
});
const auxGrade = (g) => ({
  grade_id: g.grade_id, pipeline: "aux", entity: g.entity, covered_ticker: g.covered_ticker, status: g.status,
  score: g.score, band: g.band, event_type: g.event_type, why: g.why, reads_through: list(g.reads_through),
  confidence: g.confidence, read_source: g.read_source, flags: list(g.flags), dup_of: g.dup_of,
  graded_at: g.graded_at, rubric_version: g.rubric_version, model: g.model, run_id: g.run_id, input: null,
});
// removed_at only on a removed label (LABEL_REMOVE), so every other label is as before.
const coverageLabel = (f) => ({ feedback_id: f.feedback_id, pipeline: "coverage", label: f.label, reason: f.reason, note: f.note,
  grade_id: f.grade_id, ticker: f.ticker, created_at: f.created_at, ...(f.removed_at ? { removed_at: f.removed_at } : {}) });
const auxLabel = (f) => ({ feedback_id: f.feedback_id, pipeline: "aux", label: f.label, reason: f.reason, note: f.note,
  grade_id: f.grade_id, created_at: f.created_at, ...(f.removed_at ? { removed_at: f.removed_at } : {}) });

// A part of the record that must never fail the page: its rows, or [] on any error.
async function optional(fn) {
  try {
    return await fn();
  } catch {
    return [];
  }
}

// The grades and labels of one item of a pipeline (R2 + R3, or R2a + R3a).
async function gradesAndLabels(db, kind, id, universe, item, live = true) {
  const aux = kind === "aux";
  const [g, f] = await Promise.all([
    db.prepare(aux ? AUX_GRADES_SQL : GRADES_SQL).bind(id, universe).all(),
    db.prepare(live ? (aux ? AUX_LABELS_SQL : LABELS_SQL) : (aux ? AUX_LABELS_SQL_OFF : LABELS_SQL_OFF)).bind(id, universe).all(),
  ]);
  const grades = capped(rowsOf(g), C.grades);
  const labels = capped(rowsOf(f), C.labels);
  return {
    grades: grades.rows.map((r) => (aux ? auxGrade(r) : coverageGrade(r, item))),
    labels: labels.rows.map(aux ? auxLabel : coverageLabel),
    truncated: { grades: grades.more, labels: labels.more },
  };
}

// R7 and the twin's grades and labels. For an aux item the twin is the coverage row, whose state
// and role also decide the aux "covered" hide (lib.js rivalDroppedSql / rivalOnCoverageSql).
async function readTwin(db, kind, nmRowid, universe, live = true) {
  if (nmRowid === null || nmRowid === undefined) return null;
  const twinKind = kind === "aux" ? "coverage" : "aux";
  const row = await db.prepare(twinKind === "aux" ? AUX_TWIN_SQL : COVERAGE_TWIN_SQL).bind(nmRowid, universe).first();
  if (!row) return null;
  const gl = await gradesAndLabels(db, twinKind, row.id, universe, { ticker: row.ticker ?? null }, live);
  return { kind: twinKind, item_id: row.id, state: row.state, skip_reason: row.skip_reason, role: row.role ?? null, named_via: row.named_via ?? null,
    title: row.title ?? null, ...gl };
}

// Audit lines: R6a (target "<id>"), and for coverage R6b (labels, "<id>:<TICKER>"); newest first.
async function readAudit(db, kind, id, universe) {
  const reads = [optional(async () => rowsOf(await db.prepare(AUDIT_SQL).bind(kind === "aux" ? "aux_item" : "coverage_item", String(id), universe).all()))];
  if (kind === "coverage") {
    reads.push(optional(async () => rowsOf(await db.prepare(AUDIT_LABEL_SQL).bind("coverage_item", `${id}:`, `${id};`, universe).all())));
  }
  const parts = (await Promise.all(reads)).map((rows) => capped(rows, C.audit));
  const rows = parts.flatMap((p) => p.rows).sort((a, b) => Number(b.id) - Number(a.id));
  return { audit: rows.map(({ at, actor, via, action }) => ({ at, actor, via, action })), more: parts.some((p) => p.more) };
}

// R5b (DUP_FOLD): { checks: Map(grade id -> word), current: Map(grade id -> 0/1) }, or null on any error (then
// every dup_check and current is null and hidden_by keeps "duplicate").
async function readDupChecks(db, kind, id, universe, dupRows, { tickers, muted, wide }) {
  try {
    const res = await db.prepare(dupCheckSql(kind, { tickers, muted, wide })).bind(id, universe, JSON.stringify(dupRows.map((d) => Number(d.grade_id)))).all();
    const checks = new Map(), current = new Map();
    for (const r of rowsOf(res)) {
      if (r.part === "check" && r.dup_check) checks.set(Number(r.grade_id), r.dup_check);
      if (r.part === "dup") current.set(Number(r.grade_id), Number(r.current) ? 1 : 0);
    }
    return { checks, current };
  } catch {
    return null;
  }
}

// R9 (FULL_WHY): sets why_full on every grade of the lists ({ chars, stored_chars, text }, or null) with one read of
// the coverage grades' ids (none: no read). "ok", or "unavailable" when the read throws: then every why_full is null.
async function readFullWhys(db, lists) {
  const all = lists.flat();
  for (const g of all) g.why_full = null;
  const ids = all.filter((g) => g.pipeline === "coverage").map((g) => Number(g.grade_id));
  if (!ids.length) return "ok";
  try {
    const byId = new Map(rowsOf(await db.prepare(WHY_FULL_SQL).bind("coverage", JSON.stringify(ids)).all()).map((r) => [Number(r.grade_id), r]));
    for (const g of all) {
      const r = g.pipeline === "coverage" ? byId.get(Number(g.grade_id)) : undefined;
      if (r) g.why_full = { chars: Number(r.raw_chars) || 0, stored_chars: Number(r.stored_chars) || 0, text: String(r.body ?? "") };
    }
    return "ok";
  } catch {
    for (const g of all) g.why_full = null;
    return "unavailable";
  }
}

// One grade's `input` from its stamp row. hash: the first 12 characters. quote: only for a level
// whose text may be quoted, else null. title_differs: the title recorded with the input is not the
// item's title now.
function inputOf(s, titleNow) {
  const level = typeof s.level === "string" && s.level ? s.level : "none";
  const quote = QUOTED_LEVELS.includes(level) && typeof s.quote === "string" && s.quote !== "" ? s.quote : null;
  return {
    level, hash: typeof s.input_hash === "string" ? s.input_hash.slice(0, 12) : null, stamped_at: s.stamped_at ?? null,
    excerpt_status: s.excerpt_status ?? null, chars: Number(s.chars) || 0, quote,
    title_differs: typeof s.title === "string" && s.title !== (titleNow ?? null),
  };
}

// R8: input stamps, set as `input` on the grades of each part ({ kind, grades, title }: the item's
// own grades, and the twin's when it has any, so every grade the page lists gets its stamp). One
// statement per part. "ok", or "unavailable" when any read throws: then no grade gets an input.
async function readStamps(db, parts) {
  try {
    const found = await Promise.all(parts.map(async ({ kind, grades }) =>
      rowsOf(await db.prepare(STAMP_SQL[kind]).bind(JSON.stringify(grades.map((g) => g.grade_id))).all())));
    const sets = parts.map(({ grades, title }, k) => {
      const byId = new Map(found[k].map((s) => [Number(s.grade_id), s]));
      return grades.map((g) => [g, byId.has(Number(g.grade_id)) ? inputOf(byId.get(Number(g.grade_id)), title) : null]);
    });
    for (const [g, input] of sets.flat()) g.input = input;
    return "ok";
  } catch {
    return "unavailable";
  }
}

// Document store: { status: "ok", rows (at most DOCS_MAX, metadata only), more }, or "unavailable" with no rows when
// the read throws; the rest of the record is unchanged either way.
async function readDocs(db, kind, id, universe) {
  try {
    const part = capped(rowsOf(await db.prepare(DOCS_SQL).bind(kind, id, universe).all()), DOCS_MAX);
    return { status: "ok", rows: part.rows.map((d) => ({ doc_id: d.doc_id, source_kind: d.source_kind, status: d.status, fetched_at: d.fetched_at,
      full_chars: d.full_chars, chars: d.chars, bytes: d.bytes, truncated: d.truncated, sha12: d.sha12, excerpt12: d.excerpt12 ?? null })), more: part.more };
  } catch {
    return { status: "unavailable", rows: [], more: false };
  }
}

// Check results (CHECKS_PAGE). The two shadow starts of a pipeline, { start, since } in ms or null, kept 10 minutes an
// isolate (for the same database binding); a failed read is not kept.
const checksMemo = new Map();
const isoMs = (v) => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
async function checksStarts(db, pipeline, now) {
  const m = checksMemo.get(pipeline);
  if (m && m.db === db && now >= m.t && now - m.t < CHECKS_MEMO_MS) return m;
  const [s, f] = await Promise.all([db.prepare(CHECKS_START_SQL).bind(pipeline).first(),
    db.prepare(CHECKS_SINCE_SQL).bind(CHECKS_SINCE_KEYS[pipeline]).first()]);
  const out = { db, t: now, start: isoMs(s?.at), since: isoMs(f?.value) };
  checksMemo.set(pipeline, out);
  return out;
}
const word = (v, max) => (typeof v === "string" && v ? [...v].slice(0, max).join("") : null);
const count = (v) => Math.max(0, Math.trunc(Number(v) || 0));
// The grader's facts and the relation parties of one check (detail_json facts), as the page lists them: kind, value,
// verdict, where found and the quote (at most 200 characters). Auto facts are the "found by value" count.
function factChecks(d) {
  const facts = Array.isArray(d.facts) ? d.facts : [];
  return facts.filter((f) => f && typeof f === "object" && (f.origin === "grader" || f.origin === "relation")).slice(0, 30).map((f) => ({
    origin: f.origin, kind: word(f.kind, 20), value: typeof f.value === "number" && Number.isFinite(f.value) ? f.value : word(f.value, 80),
    cur: word(f.cur, 3), verdict: word(f.verdict, 24), found_in: word(f.found_in, 20), seen: f.seen === 1 || f.seen === 0 ? f.seen : null,
    quote: word(f.quote, 200) }));
}
// One check row. The auto lines always; the fact verdicts, quotes and flags only once the fact shadow is over.
function checkRow(r, facts) {
  const d = cutDetail(r.detail_json);
  const ids = Array.isArray(d.rules) ? d.rules.filter((x) => x && typeof x === "object" && typeof x.id === "string") : null;
  const row = { grade_id: r.grade_id, pipeline: r.pipeline, v: r.v, mode: r.mode, at: r.at, score: r.score ?? null, served_text: count(r.served_text),
    figures: count(r.figures), figures_auto: count(r.figures_auto), entity: word(r.entity, 20), rules: count(r.rules),
    rules_cited: ids ? ids.filter((x) => x.origin === "cited").length : null, rules_unknown: count(r.rules_unknown) };
  if (!facts) return row;
  return { ...row, raw: word(r.raw, 12), sent_facts: count(r.sent_facts), figures_ok: count(r.figures_ok), facts: count(r.facts),
    facts_ok: count(r.facts_ok), facts_bad: count(r.facts_bad), facts_grader: count(r.facts_grader),
    flags: list(r.flags_json).filter((x) => typeof x === "string").map((x) => word(x, 40)), fact_checks: factChecks(d) };
}
// { status: "shadow", shown_from } while the pipeline's auto checks are younger than 14 days (shown_from null before the
// first check row); else { status: "ok", facts_shown, facts_from, rows (at most CHECKS_MAX), more }; "unavailable" with no
// rows when a read throws. The rest of the record is unchanged either way.
async function readChecks(db, kind, id, universe) {
  try {
    const now = Date.now();
    const g = await checksStarts(db, kind, now);
    if (g.start === null || now - g.start < CHECKS_SHADOW_MS) {
      return { status: "shadow", shown_from: g.start === null ? null : new Date(g.start + CHECKS_SHADOW_MS).toISOString() };
    }
    const facts = g.since !== null && now - g.since >= CHECKS_SHADOW_MS;
    const part = capped(rowsOf(await db.prepare(CHECKS_SQL).bind(kind, id, universe).all()), CHECKS_MAX);
    return { status: "ok", facts_shown: facts ? 1 : 0,
      facts_from: facts || g.since === null ? null : new Date(g.since + CHECKS_SHADOW_MS).toISOString(),
      rows: part.rows.map((r) => checkRow(r, facts)), more: part.more };
  } catch {
    return { status: "unavailable", rows: [], more: false };
  }
}

// Cut record: { status: "ok", rows (at most CUTS_MAX: the counts, the filing items left out, the tail headings, rebuilt,
// the excerpt's short hash), more }, or "unavailable" with no rows when the read throws; the rest of the record is
// unchanged either way.
function cutDetail(s) {
  try {
    const d = JSON.parse(s);
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
async function readCuts(db, kind, id, universe) {
  try {
    const part = capped(rowsOf(await db.prepare(CUTS_SQL).bind(kind, id, universe).all()), CUTS_MAX);
    return { status: "ok", rows: part.rows.map((k) => {
      const d = cutDetail(k.detail_json);
      return { cut_id: k.cut_id, doc_id: k.doc_id, at: k.at, source_kind: k.source_kind, budget: k.budget, chars_in: k.chars_in, chars_out: k.chars_out,
        anchored: k.anchored ?? null, tail_chars: k.tail_chars, tail_sections: k.tail_sections, sent_total: k.sent_total, sent_kept: k.sent_kept,
        sent_long: k.sent_long, figs_doc: k.figs_doc, figs_out: k.figs_out, items_doc: k.items_doc, items_out: k.items_out,
        items_out_list: strings(d.items?.out), headings: strings(d.tail?.headings), cut_any: k.cut_any, rebuilt: k.rebuilt, excerpt12: k.excerpt12 };
    }), more: part.more };
  } catch {
    return { status: "unavailable", rows: [], more: false };
  }
}

// MORE_VIEW: { status: "ok", rows (at most READS_MAX: when, the claim's first 12 characters, map or window, served or
// refused and why, the document id, the window number, the characters served), more }, or "unavailable" with no rows when
// the read throws; the rest of the record is unchanged either way. Never text.
const intOrNull = (v) => (v === null || v === undefined || !Number.isSafeInteger(Number(v)) ? null : Number(v));
async function readReads(db, kind, id, universe) {
  try {
    const part = capped(rowsOf(await db.prepare(READS_SQL).bind(kind, id, universe).all()), READS_MAX);
    return { status: "ok", rows: part.rows.map((r) => ({ at: r.at ?? null, claim12: r.claim12 ?? null, mode: r.mode, outcome: r.outcome, reason: r.reason ?? null,
      doc_id: intOrNull(r.doc_id), window: intOrNull(r.win), chars: intOrNull(r.chars) ?? 0 })), more: part.more };
  } catch {
    return { status: "unavailable", rows: [], more: false };
  }
}

// Why the item is hidden from For You and Today, in this order, each a fixed word. Mirrors the
// feeds' WHERE clauses (index.js feed, auxiliary.js auxFeed, portal-today.js cardsSql).
// DUP_FOLD: a duplicate with a guard word (dup_check) shows as its own card, so it is not hidden as a duplicate.
// The twin rules mirror lib.js rivalDroppedSql / rivalOnCoverageSql exactly (a promoted copy: named_via 'aux:<id>').
// routeNamed (ROUTE_NAMED on): a gate-dropped coverage-subject row shows ungraded, as auxiliary.js auxFeed lists it.
export function hiddenBy(kind, item, current, twin, { routeNamed = false } = {}) {
  const out = [];
  if (current?.band === "duplicate" && !current.dup_check) out.push("duplicate");
  if (item.state === "skipped") out.push("skipped");
  if (Number(item.held) === 1) out.push("held");
  if (Number(item.muted_source) === 1) out.push("muted_source");
  if (kind === "aux") {
    const cov = twin?.kind === "coverage";
    const promoted = cov && String(twin.named_via ?? "").startsWith("aux:");
    const rivalDropped = cov && ((twin.state === "skipped" && GATE_DROP_REASONS.includes(twin.skip_reason)) || (promoted && twin.state !== "graded"));
    const rivalOnCoverage = cov && twin.state !== "skipped" && ((twin.role === "rival" && !promoted) || (promoted && twin.state === "graded"));
    const waitingSubject = Number(item.coverage_subject) === 1 && (item.grade_id === null || item.grade_id === undefined) && !(routeNamed && rivalDropped);
    if ((current?.band === "covered" && !rivalDropped) || waitingSubject || rivalOnCoverage) out.push("covered");
  } else if (item.in_universe === false) {
    out.push("not_covered");
  }
  return out;
}

function itemPart(kind, r, tickers) {
  const text = { status: r.excerpt_status, source: kind === "aux" ? null : r.excerpt_source, fetched_at: kind === "aux" ? null : r.excerpt_at,
    cap: kind === "aux" ? null : r.excerpt_cap, chars: Number(r.excerpt_chars) || 0, snippet: r.snippet ?? null };
  const common = { source_key: r.source_key, affects: r.affects, category: r.category, title: r.title, url: r.url, published: r.published,
    first_seen: r.nm_first_seen, ingested_at: r.ingested_at, headline: r.headline, headline_tag: r.headline_tag, headline_at: r.headline_at, text };
  if (kind === "aux") {
    return { entity_key: r.entity_key, entity_name: r.entity_name, status: r.status, coverage_subject: r.coverage_subject, in_universe: null,
      ...common, page: { status: r.page_status, fetched_at: r.page_at, chars: Number(r.page_chars) || 0 } };
  }
  return { ticker: r.ticker, in_universe: (tickers || []).includes(r.ticker), role: r.role, ...common };
}

// loadItemRecord(db, { kind, id, tickers, muted, wide, universe }) -> the record, or null for an unknown
// item (one of another universe, or one that was taken back, lib.js TAKEN_BACK). R1 first; the rest in parallel. Throws only when R1, R2, R3 or
// the twin's reads throw (itemRoute answers 500).
export async function loadItemRecord(db, { kind, id, tickers = [], muted, wide, universe = "u1", fold = false, fullWhy = false, reads = false, checks: checksOn = false,
  routeNamed = false, labelLive = true } = {}) {
  if (!ITEM_KINDS.includes(kind) || !Number.isInteger(id)) return null;
  const aux = kind === "aux";
  const r = await db.prepare(aux ? auxItemSql(muted) : itemSql(muted)).bind(id, universe).first();
  if (!r || r.skip_reason === TAKEN_BACK) return null;
  const item = itemPart(kind, r, tickers);
  const [own, twin, copies, dups, audit] = await Promise.all([
    gradesAndLabels(db, kind, id, universe, { ticker: r.ticker }, labelLive),
    readTwin(db, kind, r.nm_rowid, universe, labelLive),
    optional(async () => rowsOf(await db.prepare(aux ? AUX_COPIES_SQL : COPIES_SQL).bind(id, universe).all())),
    optional(async () => rowsOf(await db.prepare(aux ? AUX_DUPS_SQL : DUPS_SQL).bind(aux ? id : String(id), universe).all())),
    readAudit(db, kind, id, universe),
  ]);
  const stamps = await readStamps(db, [{ kind, grades: own.grades, title: r.title },
    ...(twin?.grades.length ? [{ kind: twin.kind, grades: twin.grades, title: twin.title }] : [])]);
  const documents = await readDocs(db, kind, id, universe); // document store (DOC_STORE)
  const checks = checksOn ? await readChecks(db, kind, id, universe) : null; // CHECKS_PAGE: check results, after the shadow
  const cuts = await readCuts(db, kind, id, universe); // cut record (CUT_MANIFEST)
  const moreReads = reads ? await readReads(db, kind, id, universe) : null; // MORE_VIEW: what the grader read with more
  const current = own.grades.find((g) => g.grade_id === r.grade_id) || null;
  const copiesPart = capped(copies, C.copies);
  const dupsPart = capped(dups, C.dups);
  // DUP_FOLD: the guard word on each grade, current on each graded duplicate (one read, fail-open).
  const dupRead = fold ? await readDupChecks(db, kind, id, universe, dupsPart.rows, { tickers, muted, wide }) : null;
  if (fold) for (const g of own.grades) g.dup_check = dupRead?.checks.get(Number(g.grade_id)) ?? null;
  const withCurrent = (d, row) => (fold ? { ...row, current: dupRead?.current.get(Number(d.grade_id)) ?? null } : row);
  // FULL_WHY: the grader's full why on each grade, the item's and its twin's (one read, fail-open).
  const fullwhys = fullWhy ? await readFullWhys(db, [own.grades, twin?.grades || []]) : null;
  return {
    kind, item_id: r.id, universe_id: universe, item,
    now: { state: r.state, skip_reason: r.skip_reason, attempts: r.attempts, held: Number(r.held) ? 1 : 0, admit: r.admit,
      released_at: r.released_at, muted_source: Number(r.muted_source) ? 1 : 0, current_grade_id: r.grade_id ?? null },
    grades: own.grades,
    labels: own.labels,
    ...(fullwhys === null ? {} : { fullwhys }), // FULL_WHY
    history: {
      story_of: r.story_of ?? null,
      story_copies: copiesPart.rows.map((c) => ({ item_id: c.item_id, state: c.state, skip_reason: c.skip_reason, first_seen: c.first_seen })),
      story_copies_more: copiesPart.more,
      graded_duplicates: dupsPart.rows.map((d) => withCurrent(d, aux ? { item_id: d.item_id, grade_id: d.grade_id, graded_at: d.graded_at }
        : { item_id: d.item_id, grade_id: d.grade_id, ticker: d.ticker, graded_at: d.graded_at })),
      graded_duplicates_more: dupsPart.more,
      audit: audit.audit,
      audit_more: audit.more,
      recorded: RECORDED_TEXT,
    },
    hidden_by: hiddenBy(kind, { ...r, in_universe: item.in_universe }, current, twin, { routeNamed }),
    twin: twin ? { kind: twin.kind, item_id: twin.item_id, state: twin.state, skip_reason: twin.skip_reason, grades: twin.grades,
      labels: twin.labels, truncated: twin.truncated } : null,
    truncated: own.truncated,
    stamps,
    documents,
    ...(checks === null ? {} : { checks }), // CHECKS_PAGE
    cuts,
    ...(moreReads === null ? {} : { reads: moreReads }), // MORE_VIEW
  };
}

// GET /v1/item?kind=coverage|aux&id=<n>. deps: { tickers, muted, who } (index.js passes the bundled
// covered tickers, tuning.js MUTED_SQL and the caller). 400 with no statement for a bad query.
export async function itemRoute(env, url, { tickers = [], muted, wide, who } = {}) {
  const q = parseItemQuery(url.searchParams);
  if (!q) return json({ error: BAD_QUERY }, 400);
  try {
    // DUP_FOLD: the guard word and current, on unless "off".
    const record = await loadItemRecord(env.DB, { kind: q.kind, id: q.id, tickers, muted, wide, universe: ledgerUniverse(who), fold: dupFoldOn(env), routeNamed: routeNamedOn(env),
      fullWhy: fullWhyOn(env), reads: moreViewOn(env), checks: checksPageOn(env), labelLive: labelRemoveOn(env) }); // FULL_WHY, MORE_VIEW, CHECKS_PAGE, LABEL_REMOVE
    if (!record) return json({ error: "unknown item" }, 404);
    return json(record);
  } catch (e) {
    console.error("item record failed", e?.name);
    return json({ error: "item record unavailable" }, 500);
  }
}
