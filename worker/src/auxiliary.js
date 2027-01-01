// Auxiliary names: material news about every company or program news-monitor
// follows outside the covered universe (worker/src/aux-sources.json, routed by
// aux-route.js). A pipeline beside the coverage one, with its own tables
// (aux_items, aux_grades, aux_feedback: migrations 0008, 0009), cursor, claim and
// grade API, and feed. Nothing here reads or writes items, grades, feedback or
// runs, so no coverage count, alert, brief or grade can change.
//   cron  : ingestAux after the coverage ingest and enrich (and POST /v1/admin/aux-ingest),
//           with the one-time coverage-subject catch-up (migration 0009)
//   grader: POST /v1/aux/claim, POST /v1/aux/grades, GET /v1/aux/recent, GET /v1/aux/labels
//   app   : GET /v1/aux/feed, POST /v1/aux/feedback, the aux block of GET /v1/stats
//
// Grades measure materiality to that outside company or program (the aux
// rubric), not to a covered ticker. Read-through to covered tickers is a side
// note (reads_through) and never a score.
import COVERED from "./covered.json";
import { AUX_RUBRIC_VERSION, MATCH, CORE } from "./rubric.generated.js";
import { parseFloors } from "./floors.js";
import { AV_FLOOR, avRefusal, avFloorOf, avFloorDue } from "./av-report.js";
import { auxRoute } from "./aux-route.js";
import { loadForIngest, BATCH, MAX_BATCHES, newsRows, newsRowsByIds, feedFields, getMeta, setMeta, initialCursor, storedArchiveCounts, seedMap, isSeedRow, gateContext, parkGroupStatement,
  coverageOwner, storedOwner, decideOnce, NOT_NAMED, markMirror } from "./ingest.js";
import { HEADLINE_ONLY, markNoOpen } from "./no-open.js";
import { routeNamedOn, namedTickers, nameText } from "./own-names.js";
import { isOfficialRecord, tagLastSql, tagLastProbe, wideNetListSql } from "./records.js";
import { LEFT_AT, claimLastKeys, isAdded, missesWords, onList } from "./source-lists.js"; // the sources a private copy added by itself
import { budgetSettings, fastPathCounter } from "./budget.js";
// INTAKE_STALE_LINE, INTAKE_DEFAULTS: the 21-day late line and the no-ceiling budget values (intake-gates.js).
import { gateEnv, staleLineOn } from "./intake-gates.js";
import { WARGOV_HOLD_MINUTES } from "./wargov.js";
import { textClass, visibleBudgets, classBudgets, auxTextShown, LEGACY_BUDGET } from "./text-class.js";
import { AUX_TEXT_HOLD_MINUTES } from "./aux-text.js";
import { auxTextHoldSql as textHoldSql, auxStubHoldSql as stubHoldSql, STUB_READ_HOLD_MINUTES } from "./claimable.js";
import { pickText, EXCERPT_CHARS, LEAD_CHARS } from "./excerpt.js";
import { storyPlanner, storyDedupOn, hasFeedText, storyOfSql, storyOfArgs, swapStatement } from "./story.js";
import { json, nowIso, bandFor, chunk, isHttpUrl, archiveGroupKey, archiveSeedGroups, arrivalGate, sightingAgeDays, LATE_SIGHTING_DAYS, lateKeepsFloor,
  olderEventDate, normalizeHeadline, normalizeRelations, labelReason, ownerRank, ownerPick, rivalDroppedSql, rivalOnCoverageSql, auxBandShownSql, LABELS, LEASE_MINUTES, MAX_ATTEMPTS, TO_LABEL_DAYS, TO_LABEL_ORDER,
  HELD_SQL, capUndated, ORDER_FLOOR, audit, universeOf, onlyIdsJson, notTakenBack } from "./lib.js";
import { mutedSources, MUTED_SQL, DEMOTED_SQL, DEMOTE_POINTS } from "./tuning.js";
import { auxEntitySighting, upsertAfterGrades, relationSightings } from "./expansion.js";
// DUP_FOLD: duplicates under their original in the aux feed (dup-fold.js; on unless "off").
import { dupGuardSql, guardRowsSql, readRows, mergeGuardRows, auxOrderKeys, auxOrderSql, auxAfterSql, auxPlaceMissing, loadFolds, foldOf, DUP_HIDE_SQL, latestAsked, latestCardSql, latestRowsSql, latestWithSql, loadLatestFolds, latestKeepSql } from "./dup-fold.js";
import { dupFoldOn, wideCollapseOn } from "./view-switches.js";
import { addLines } from "./current-lines.js"; // CARD_LINES
// Latest's wide-net collapse (wide-collapse.js): the portal's Latest asks wide=split or wide=low.
import { wideAsked, wideLowSql, wideGradeLowSql, wideCountSql, wideCountOf, WIDE_COUNT_HOURS } from "./wide-collapse.js";
// Raise-first tuning: a raise (High, Medium, Too low) moves its own card in For You (raise.js).
import { raiseOn, raiseRank, raiseMark, raiseWarnOnce, OWNER_PLACE_MIN } from "./raise.js";
// Raise-first tuning, the gentle lift of similar cards (lift.js): RAISE_LIFT=on only.
import { liftOn, loadLift, liftSql, cardLift } from "./lift.js";
import { attachCut, cutOn } from "./cut-line.js"; // CLAIM_CUT: the cut object on claimed items (numbers only)
// Owner grades 1-100, upward only (owner-grades.js): OWNER_GRADES=on only.
// Label removal (LABEL_REMOVE, on unless "off"; label-live.js): the readers skip a removed label.
import { andLive, inForceIds, labelRemoveOn } from "./label-live.js";
import { settleAsk } from "./ask.js"; // ASK
import { withExamples } from "./ask-examples.js"; // ASK_EXAMPLES
import { ownerGradesOn, hasOwnerScore, parseOwnerScore, storedOwnerLabel, ownerLiftOf, overOwnerBudget, ownerFloorSql } from "./owner-grades.js";
import { lessonsBlock, numberGap, isNumberLesson } from "./owner-number.js"; // OWNER_NUMBER: the owner's number on the auxiliary lessons
import { servedOf, lockRaw, checkLocked, flagLock, againRow, emptyLabels, MISSING_NUMBER } from "./past-grades.js"; // PAST_GRADES: the lock and the second grading

export const AUX_BACKFILL_DAYS = 14;
export const AUX_MAX_CLAIM = 40;
const AUX_DEFAULT_CLAIM = 30;
export const AUX_REASONS = ["material", "minor", "noise", "stale", "duplicate", "covered_name", "off_topic", "promotional", "insufficient_evidence"];
export const DIRECTIONS = ["+", "-", "±"];
// The core floors an auxiliary grade may flag, each with its auxiliary.md section 3 heading and when to drop the flag
// (for the rejection text). The minimum is read from core.md section 6, so both pages enforce one number.
// AUX_FLOORS is { id: minimum }; an id missing from core is left out.
const AUX_FLOOR_TEXT = {
  unmanned_award: ["Unmanned-system awards", "the award is not for an unmanned, uncrewed or autonomous system or its counter"],
  new_challenge: ["New defense challenges", "the item is not the opening of a challenge, prize competition or solicitation by a defense innovation or prize office, or had already closed when first seen, and is not a U.S. gauntlet for unmanned or autonomous systems opening for entries or starting"],
  [AV_FLOOR]: ["State vehicle authorization reports", "the item is not a state's own report or list, or a change to it, of the companies that may run driverless vehicles"],
  [ORDER_FLOOR]: ["Autonomous warfare orders", "the item is not an official order, memo or directive of the President or the Department of War for Project Agincourt or the Autonomous Warfare Command, the White House's or the Department's own release on it, or the first credible report of it"],
};
export const AUX_FLOOR_IDS = Object.keys(AUX_FLOOR_TEXT);
const CORE_FLOORS = parseFloors(CORE);
export const AUX_FLOORS = Object.freeze(Object.fromEntries(AUX_FLOOR_IDS.filter((id) => CORE_FLOORS[id]).map((id) => [id, CORE_FLOORS[id].floor])));
// Reasons and flags a floor never rescues (auxiliary.md section 3): the floor is not checked on them, except a floor
// that a late_first_sighting keeps (lib.js lateKeepsFloor).
const AUX_NO_FLOOR_REASONS = ["stale", "off_topic"];
const AUX_NO_FLOOR_FLAGS = ["late_first_sighting"];
const PIN_LEAD_HOURS = 36;
const STATS_ENTITY_DAYS = 30;

// --- Ingest -----------------------------------------------------------------
// Copies news-monitor rows whose source routes to an auxiliary name, by its own
// rowid cursor (meta aux_nm_cursor; the first run backfills 14 days). Windowing,
// skip reasons and archive parking are the coverage ingest's (ingest.js); the
// excerpt is the feed's own text when it carries the release itself (sized by
// the row's text class, text-class.js: 2,500 unless TEXT_BUDGETS=class).
// Phase 2: record and issuer pages are read once in shadow by aux-text.js into
// the page_* columns, never into excerpt; the grader sees that text only with
// AUX_TEXT_SHOW=1 (auxClaim).
//
// One pipeline per item (Phase 0 gates (d), ingest.js coverageOwner): a row
// Coverage owns (a covered source's, or a counterparty row routed to a ticker
// and kept by the key-account gate) is never stored here, so no item is
// graded twice. Auxiliary stores plain auxiliary sources, counterparty rows
// with no routable ticker, and rival rows the key-account gate drops. A
// one-time cleanup at deploy (meta aux_owner_cleanup) parks the waiting aux
// copies of coverage-owned rows stored before this rule as 'on_coverage'.
//
// Coverage-subject sources (aux-route.js) joined after aux_nm_cursor had
// passed their rows, so a one-time catch-up (meta aux_cs_cursor) scans the
// rows from the 14-day backfill start up to aux_nm_cursor for those sources
// only, bounded per run like the main scan, and then stops ('done'). Under the
// one-pipeline rule it stores only the rows Coverage does not own. A zenith-db
// whose first auxiliary run routes them already never needs it.
//
// Rival sources (Z11): a rival's item that the coverage key-account gate drops
// (rival_no_key_account: its title names neither an affected company nor one
// of its key accounts) is graded here as outside-company news, entity the
// rival, with coverage_subject and the covered tickers the source affects, so
// reads_through can still tie it to a covered name. One the gate keeps is
// graded on Coverage and never stored here: nothing is on both pages. A
// one-time catch-up (meta aux_rv_cursor) applies this to the rival rows of
// the last 14 days up to aux_nm_cursor: a dropped row is stored (or, already
// stored and not yet graded, marked coverage_subject), and a kept one still
// waiting here is parked as 'on_coverage'.
//
// Muted sources (Z7, tuning.js): their new rows are stored skipped, as
// 'muted_source', so the grader never spends on them.
export const AUX_CS_DONE = "done";
export const OWN_WORDS = "own_words";
const COUNTERPARTY = COVERED.counterparty || {};

// Whether a row is left out by the words asked for: it misses them, and it names no covered company. The names are tested
// here too, because a source that only the build's Auxiliary list knows never passes the Coverage test.
// row: { source_key, title, body }.
export const leftByWords = (row) => missesWords(row) && !namedTickers(nameText(row), COVERED.tickers).length;

// ASK: the requests whose grade has landed are closed at the end of every ingest, a failed news read included (settleAsk
// never throws, and reads nothing with the switch off).
export async function ingestAux(env) {
  try { return await ingestNews(env); } finally { await settleAsk(env); }
}

async function ingestNews(env) {
  markMirror(env);
  const lists = await loadForIngest(env); // a copy's added sources, read fresh; a failure leaves this ingest out and its cursor where it is
  const db = env.DB;
  const news = env.NEWS;
  const stored = await getMeta(db, "aux_nm_cursor");
  let cursor = Number(stored);
  if (stored === null || !Number.isFinite(cursor)) {
    cursor = await initialCursor(news, AUX_BACKFILL_DAYS);
    await db.batch([setMeta(db, "aux_nm_cursor", cursor), setMeta(db, "aux_cs_cursor", AUX_CS_DONE), setMeta(db, "aux_rv_cursor", AUX_CS_DONE)]);
  }
  const muted = await mutedSources(db);
  // Phase 1: the per-source fast-path cap, counted across both tables (budget.js).
  // INTAKE_DEFAULTS: an unset GATE_FAST_CAP reads as the no-ceiling value. INTAKE_STALE_LINE: the late line, for the real gate call only.
  const fastCap = budgetSettings(gateEnv(env)).fast_cap, lateLine = staleLineOn(env);
  // Phase 2: exact-key story dedup (story.js); STORY_DEDUP=off writes keys and holds nothing.
  const dedupOn = storyDedupOn(env);
  // Phase 2: the feed excerpt's budget by text class (2,500 unless TEXT_BUDGETS=class).
  const budgets = visibleBudgets(env);
  // Phase 0 gates (d): once, before the scan, the waiting aux copies of rows Coverage owns leave the queue.
  const ownerCleanup = await auxOwnerCleanup(db);
  // ROUTE_NAMED decide-once mode (the switch on, or meta route_named_since): the main scan stops at Coverage's cursor
  // and takes each row's owner from its stored Coverage row (ingest.js storedOwner). Off with no meta key: today's scan.
  const on = routeNamedOn(env);
  const decide = await decideOnce(env);
  const stop = decide ? Number(await getMeta(db, "nm_cursor")) : null;
  const stops = [decide && Number.isFinite(stop) ? stop : null, lists?.top ?? null].filter((n) => n !== null);
  const named = { decide, on, stop: stops.length ? Math.min(...stops) : null };
  const main = await scanAux(db, news, { cursorKey: "aux_nm_cursor", cursor, muted, fastCap, dedupOn, budgets, lateLine, ...named });
  const subjects = await catchUp(db, news, main.cursor, "aux_cs_cursor", { muted, fastCap, dedupOn, budgets, lateLine, only: (route) => route.coverage_subject === true,
    decide, on });
  const rivals = await catchUp(db, news, main.cursor, "aux_rv_cursor", { muted, fastCap, dedupOn, budgets, lateLine, rivalCatchUp: true, decide, on });
  // ROUTE_NAMED valve guard, switch on or off: a recent not_named stub at or below the aux cursor with no aux row is stored now.
  const again = lists && lists.left.aux !== null && lists.left.coverage === null
    ? await addedAgain(db, news, lists.left.aux, main.cursor, { muted, fastCap, dedupOn, budgets, lateLine, decide, on }) : null;
  const guard = await namedOrphans(db, news, { cursor: main.cursor, muted, fastCap, dedupOn, budgets, lateLine });
  return { ...main, owner_cleanup: ownerCleanup, coverage_subject_catch_up: subjects, rival_catch_up: rivals, ...(guard ? { named_orphans: guard } : {}), ...(again ? { added_again: again } : {}) };
}

// The Auxiliary half of the same step in ingest.js, after the Coverage half is done: the version in between filed the
// added sources' rows under a name made from the key. From where it began (meta LEFT_AT.aux) to the cursor, each row is
// stored if it is missing, gets the right name and place if it is there, and leaves the queue when Coverage has it.
async function addedAgain(db, news, from, end, opts) {
  const r = await scanAux(db, news, { cursorKey: LEFT_AT.aux, cursor: from, end, again: true, ...opts });
  if (r.done || from >= end) await db.prepare("DELETE FROM meta WHERE key = ?1").bind(LEFT_AT.aux).run();
  return { matched: r.matched, inserted: r.inserted, done: Boolean(r.done || from >= end) };
}
const RENAME_SQL = `UPDATE aux_items SET entity_key = ?2, entity_name = ?3, status = ?4, coverage_subject = ?5, affects = ?6
  WHERE nm_rowid = ?1 AND (entity_key != ?2 OR entity_name != ?3 OR status != ?4)`;

// ROUTE_NAMED valve guard (every ingestAux, the switch on or off): up to
// NAMED_ORPHAN_LIMIT Coverage stubs skipped not_named, first seen in the last
// NAMED_ORPHAN_DAYS days, at or below the aux cursor, with no aux row (rows the
// aux scan passed before Coverage stored them as stubs: the flip moment). Their
// news-monitor rows are read again (SELECT only) and stored through the scan's
// own store step (storeAuxRows: the arrival gate with Coverage's record rule,
// the muted set, story keys under the aux entity_key, the fast-path counter,
// INSERT OR IGNORE). null when there is none (nothing written).
export const NAMED_ORPHAN_LIMIT = 200;
export const NAMED_ORPHAN_DAYS = 3;
export async function namedOrphans(db, news, { cursor, muted = new Set(), fastCap = 0, dedupOn = true, budgets = LEGACY_BUDGET, lateLine = false, now = nowIso() }) {
  const since = nowIso(Date.parse(now) - NAMED_ORPHAN_DAYS * 86_400_000);
  const stubs = (await db.prepare(
    `SELECT c.nm_rowid, c.state, c.skip_reason FROM items c
      WHERE c.state = 'skipped' AND c.skip_reason = 'not_named' AND c.nm_first_seen >= ?1 AND c.nm_rowid <= ?2
        AND NOT EXISTS (SELECT 1 FROM aux_items a WHERE a.nm_rowid = c.nm_rowid)
      ORDER BY c.nm_rowid LIMIT ${NAMED_ORPHAN_LIMIT}`,
  ).bind(since, cursor).all()).results || [];
  if (!stubs.length) return null;
  const covOf = new Map(stubs.map((x) => [x.nm_rowid, x]));
  const routed = [];
  for (const r of await newsRowsByIds(news, stubs.map((x) => x.nm_rowid))) {
    let route = auxRoute(r.source_key);
    if (!route) continue;
    const own = storedOwner(r, covOf.get(r.nm_rowid) || null);
    if (own.owns) continue;
    if (own.affects) route = { ...route, coverage_subject: true, affects: own.affects };
    if (own.dropped === NOT_NAMED) route = { ...route, gate_pipeline: "coverage" };
    routed.push({ r, route });
  }
  const tally = newAuxTally();
  if (routed.length) {
    const store = await storeAuxRows(db, news, routed, { cursor, hi: cursor, now, muted, fastCap, dedupOn, budgets, lateLine, merge: true });
    if (store.stmts.length) store.count(await db.batch(store.stmts), tally);
  }
  return { found: stubs.length, routed: routed.length, inserted: tally.inserted, skipped_on_arrival: tally.skipped };
}

// One-time deploy cleanup (meta aux_owner_cleanup = 'done'): parks every
// waiting aux row (pending, or claimed with an expired lease) whose
// news-monitor row Coverage owns (coverageOwner), as 'on_coverage'. Never the
// aux copy of a rival row the key-account gate drops, whatever its Coverage
// stub's label. Bounded per run, paged by id: until done the meta value is the
// last id scanned, so rows Coverage does not own (which stay waiting) never
// hide later ones; done once a page finds fewer than the bound.
export const AUX_OWNER_CLEANUP_BATCH = 1000;
export async function auxOwnerCleanup(db, now = nowIso()) {
  const stored = await getMeta(db, "aux_owner_cleanup");
  if (stored === AUX_CS_DONE) return null;
  const after = Number(stored) > 0 ? Number(stored) : 0;
  const rows = (await db.prepare(
    `SELECT id, nm_rowid, source_key, title FROM aux_items
      WHERE id > ? AND (state = 'pending' OR (state = 'claimed' AND claimed_until < ?)) ORDER BY id LIMIT ?`,
  ).bind(after, now, AUX_OWNER_CLEANUP_BATCH).all()).results || [];
  const ids = rows.filter((r) => coverageOwner(r).owns).map((r) => r.id);
  let parked = 0;
  for (const part of chunk(ids)) {
    const r = await db.prepare(
      `UPDATE aux_items SET state = 'skipped', skip_reason = 'on_coverage', claim_id = NULL, claimed_until = NULL
        WHERE id IN (${part.map(() => "?").join(",")}) AND (state = 'pending' OR (state = 'claimed' AND claimed_until < ?))`,
    ).bind(...part, now).run();
    parked += r.meta?.changes || 0;
  }
  const done = rows.length < AUX_OWNER_CLEANUP_BATCH;
  await setMeta(db, "aux_owner_cleanup", done ? AUX_CS_DONE : String(rows[rows.length - 1].id)).run();
  return { scanned: rows.length, parked, done };
}

// A one-time catch-up (meta cursorKey) up to the main cursor (end). Returns
// null once done, else what this run scanned.
async function catchUp(db, news, end, cursorKey, opts) {
  const stored = await getMeta(db, cursorKey);
  if (stored === AUX_CS_DONE) return null;
  let cursor = Number(stored);
  if (stored === null || !Number.isFinite(cursor)) cursor = await initialCursor(news, AUX_BACKFILL_DAYS);
  const r = cursor >= end ? { cursor, scanned: 0, matched: 0, inserted: 0, skipped_on_arrival: 0, done: true }
    : await scanAux(db, news, { cursorKey, cursor, end, ...opts });
  if (r.done) await setMeta(db, cursorKey, AUX_CS_DONE).run();
  return { ...r, done: Boolean(r.done) };
}

// For a rival source's row: whether the coverage key-account gate keeps it
// (ingest.js coverageOwner, the coverage ingest's own routing), and the
// covered tickers the source affects. null for any other source.
export function rivalGate(r) {
  const cp = COUNTERPARTY[r.source_key];
  if (cp?.role !== "rival") return null;
  return { onCoverage: coverageOwner(r).owns, affects: [...(cp.affects || [])] };
}

// Scans news-monitor rows after `cursor` (up to `end` when given) in BATCH-row
// windows, MAX_BATCHES a run, storing every row whose route passes `only`, and
// keeps the cursor in meta cursorKey with each window. done: the scan reached
// `end`. rivalCatchUp: rival rows only, as the aux_rv_cursor catch-up above.
// ROUTE_NAMED decide-once mode (decide: the switch on, or meta route_named_since
// set): the main scan stops at `stop` (meta nm_cursor, so Auxiliary never scans
// a row Coverage has not stored; its cursor key stays aux_nm_cursor and it is
// no catch-up), and each window reads the stored Coverage rows once, so a row's
// owner is its stored verdict (ingest.js storedOwner). on: the switch itself
// (the name gate, for a row Coverage never stored).
async function scanAux(db, news, { cursorKey, cursor, end = null, stop = null, only = () => true, muted = new Set(), rivalCatchUp = false, fastCap = 0, dedupOn = true,
  budgets = LEGACY_BUDGET, lateLine = false, decide = false, on = false, again = false }) {
  const bounded = end !== null;
  const limit = bounded ? end : stop;
  const tally = newAuxTally();
  let scanned = 0, matched = 0, done = false;
  for (let b = 0; b < MAX_BATCHES; b++) {
    if (!bounded && stop !== null && cursor >= stop) break;
    // Find the window end first so the cursor can advance past unmatched rows.
    const win = await news.prepare(`SELECT MAX(rowid) AS hi, COUNT(*) AS n FROM (SELECT rowid FROM items WHERE rowid > ?${limit !== null ? " AND rowid <= ?" : ""} ORDER BY rowid LIMIT ?)`)
      .bind(...(limit !== null ? [cursor, limit, BATCH] : [cursor, BATCH])).first();
    if (!win || win.hi == null) { done = bounded; break; }
    const routed = [], onCoverage = [], renamed = [];
    const scannedRows = await newsRows(news, cursor, win.hi);
    // ROUTE_NAMED decide-once: the stored Coverage rows of this window, read once.
    const covOf = decide ? await storedCoverage(db, cursor, win.hi) : null;
    for (const r of scannedRows) {
      let route = auxRoute(r.source_key);
      if (!route) continue;
      if (rivalCatchUp && COUNTERPARTY[r.source_key]?.role !== "rival") continue;
      if (again && !isAdded(r.source_key)) continue;
      // One pipeline per item (ingest.js coverageOwner): a row Coverage owns is never stored here.
      const own = covOf ? storedOwner(r, covOf.get(r.nm_rowid) || null, { on }) : coverageOwner(r);
      if (own.owns) {
        if (rivalCatchUp || again) onCoverage.push(r);
        if (again) renamed.push({ r, route });
        continue;
      }
      // A dropped rival row, or a row tagged only for covered tickers without a sheet (ingest.js unsheetedTag): its affects narrow.
      if (own.affects) route = { ...route, coverage_subject: true, affects: own.affects };
      // ROUTE_NAMED: a not_named row keeps Coverage's arrival rules (record_late, auxiliary.md section 5).
      if (own.dropped === NOT_NAMED) route = { ...route, gate_pipeline: "coverage" };
      if (again) renamed.push({ r, route });
      if (only(route)) routed.push({ r, route });
    }
    matched += routed.length;
    const now = nowIso();
    const store = await storeAuxRows(db, news, routed, { cursor, hi: win.hi, now, muted, fastCap, dedupOn, budgets, lateLine, bounded, rivalCatchUp, onCoverage,
      merge: decide });
    const stmts = store.stmts;
    for (const { r, route } of renamed) {
      const affects = route.coverage_subject === true ? route.affects || [] : [];
      stmts.push(db.prepare(RENAME_SQL).bind(r.nm_rowid, route.entity_key, route.entity_name, route.status, route.coverage_subject === true ? 1 : 0, affects.join(",") || null));
    }
    stmts.push(setMeta(db, cursorKey, win.hi));
    stmts.push(setMeta(db, "aux_last_ingest_at", now));
    const res = await db.batch(stmts);
    store.count(res, tally);
    scanned += win.n;
    cursor = win.hi;
    if (win.n < BATCH || (limit !== null && cursor >= limit)) { done = bounded; break; }
  }
  const out = { cursor, scanned, matched, inserted: tally.inserted, skipped_on_arrival: tally.skipped, archive_parked_after_insert: tally.parkedEarlier,
    feed_excerpts: tally.fromFeed, held: tally.held, story_held: tally.storyHeld, story_swapped: tally.storySwapped };
  if (rivalCatchUp) out.parked_on_coverage = tally.moved;
  return bounded ? { ...out, done } : out;
}

// ROUTE_NAMED: the stored Coverage rows of rowids (from, to], by nm_rowid (one read).
async function storedCoverage(db, from, to) {
  const rows = (await db.prepare("SELECT nm_rowid, state, skip_reason FROM items WHERE nm_rowid > ?1 AND nm_rowid <= ?2").bind(from, to).all()).results || [];
  return new Map(rows.map((x) => [x.nm_rowid, x]));
}

const newAuxTally = () => ({ inserted: 0, skipped: 0, parkedEarlier: 0, fromFeed: 0, moved: 0, held: 0, storyHeld: 0, storySwapped: 0 });

// The store step of one scan window (and of the valve guard, ingestAux): the
// archive parking, the on_coverage parking of the rival catch-up, the arrival
// gate (a row routed with gate_pipeline "coverage" keeps Coverage's record
// rule), the muted set, the fast-path cap, story dedup under the aux
// entity_key, and the INSERT. Returns the statements (the caller adds its meta
// writes and runs one batch) and count(res, tally), which adds the batch's
// counts to tally. merge (ROUTE_NAMED decide-once): a coverage-subject row held
// as story_dup behind a canonical that is not one and not graded makes that
// canonical a coverage subject with the copy's affects.
async function storeAuxRows(db, news, routed, { cursor, hi, now, muted, fastCap, dedupOn, budgets, lateLine, bounded = false, rivalCatchUp = false, onCoverage = [],
  merge = false }) {
  const rows = routed.map((x) => x.r);
  const stmts = [];
  // Day-one archive rows (a seed or backfill of undated or old pages) are
  // parked, not queued; earlier rows of the same poll are parked too.
  const park = archiveSeedGroups(rows, await storedArchiveCounts(db, rows, cursor, "aux_items"));
  // Phase 0 gates: seed membership (news-monitor MIN(first_seen), SELECT only).
  const first = await seedMap(news, rows);
  const groupRow = new Map(rows.map((r) => [archiveGroupKey(r.source_key, r.first_seen), r]));
  for (const key of park) {
    const g = groupRow.get(key);
    stmts.push(parkGroupStatement(db, "aux_items", { sourceKey: g.source_key, firstSeen: g.first_seen, cursor, seed: isSeedRow(g, first) }));
  }
  const updates = stmts.length;
  // Rival rows the coverage gate keeps, stored here before Z11: graded on Coverage.
  for (const r of onCoverage) {
    stmts.push(db.prepare(
      `UPDATE aux_items SET state = 'skipped', skip_reason = 'on_coverage', claim_id = NULL, claimed_until = NULL
        WHERE nm_rowid = ? AND (state = 'pending' OR (state = 'claimed' AND claimed_until < ?))`,
    ).bind(r.nm_rowid, now));
  }
  const movedTo = stmts.length;
  // Phase 1: the per-source fast-path cap (budget.js fastPathCounter). A
  // catch-up (bounded) rescans rows the main scan may have stored already;
  // the DB count holds those, so only rows not yet stored add to it.
  const fast = await fastPathCounter(db, rows, fastCap);
  // Phase 2: story dedup also needs the stored rows, so a rescanned row is never evaluated against itself.
  const stored = bounded && (fastCap > 0 || dedupOn) && rows.length ? new Set(((await db.prepare(
    "SELECT nm_rowid FROM aux_items WHERE nm_rowid > ? AND nm_rowid <= ?",
  ).bind(cursor, hi).all()).results || []).map((x) => x.nm_rowid)) : null;
  // Only http(s) links are ever shown in the feed. Precedence: bad_url, the
  // arrival gate, a muted source, then (phase 2) story_dup. The gate's skip
  // reason never depends on the fast-path cap.
  const skipOf = (r, gate) => (!isHttpUrl(r.url) ? "bad_url" : gate.reason || (muted.has(r.source_key) ? "muted_source" : leftByWords(r) ? OWN_WORDS : null));
  const pipeOf = (route) => route.gate_pipeline || "aux";
  // Phase 2: exact-key story dedup (story.js), scoped by entity, with the
  // URL key. Rows skipped on arrival, and rows a catch-up finds already
  // stored, get no keys and are never held. Only the excerpt is stored here
  // (no fallback), so only it counts as the row's text.
  const entries = routed.map(({ r, route }) => {
    const feed = feedFields(r, { role: null }, now, { budget: budgets[textClass(r)] });
    return { r, route, feed, scope: route.entity_key, has_text: hasFeedText({ status: feed.status, excerpt: feed.status ? feed.excerpt : null }),
      live: !stored?.has(r.nm_rowid) && !skipOf(r, arrivalGate(r, gateContext(r, pipeOf(route), first, park))) };
  });
  const story = await storyPlanner(db, "aux", entries, { on: dedupOn });
  const holds = [], swaps = [], mergeSet = new Set();
  const c = { skipped: 0, held: 0, fromFeed: 0 };
  for (const e of entries) {
    const { r, route, feed } = e;
    // The arrival gate (lib.js arrivalGate) with the Auxiliary rules: no
    // record exception past 21 days (auxiliary.md section 5), except for a
    // ROUTE_NAMED not_named row, which keeps Coverage's (gate_pipeline).
    // INTAKE_STALE_LINE: not for a muted source, whose late row keeps stale_on_arrival (so Left out's Grade it still takes it).
    const gate = arrivalGate(r, gateContext(r, pipeOf(route), first, park, { capped: fast.capped(r), lateLine: lateLine && !muted.has(r.source_key) }));
    let reason = skipOf(r, gate);
    const d = story.decide(e, reason ? null : gate.admit);
    if (!reason && d.action === "hold") reason = "story_dup";
    const admit = reason ? null : gate.admit;
    if (reason) c.skipped++;
    if (admit) c.held++;
    if (!reason && !admit && !stored?.has(r.nm_rowid)) fast.add(r);
    if (feed.status && feed.excerpt) c.fromFeed++;
    const subject = route.coverage_subject === true;
    if (d.action === "hold") holds.push(stmts.length);
    // The rival catch-up also marks a stored row it would have routed this way (never its story columns).
    stmts.push(db.prepare(
      `INSERT${rivalCatchUp ? "" : " OR IGNORE"} INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
         ingested_at, state, skip_reason, excerpt, excerpt_status, coverage_subject, affects, admit, story_key, url_key, story_of)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${storyOfSql("aux_items")})${rivalCatchUp
        ? " ON CONFLICT (nm_rowid) DO UPDATE SET coverage_subject = 1, affects = excluded.affects WHERE aux_items.state != 'graded'" : ""}`,
    ).bind(r.nm_rowid, r.source_key, route.entity_key, route.entity_name, route.status, r.url || "", r.title || "(untitled)", r.published ?? null,
      r.category ?? null, r.first_seen, now, reason ? "skipped" : "pending", reason || null, feed.status ? feed.excerpt : null, feed.status,
      subject ? 1 : 0, subject && route.affects?.length ? route.affects.join(",") : null, admit, d.keys.story_key, d.keys.url_key, ...storyOfArgs(d)));
    if (d.action === "swap") {
      swaps.push(stmts.length);
      stmts.push(swapStatement(db, "aux_items", r.nm_rowid, d.canonical.nm_rowid));
    }
    // ROUTE_NAMED (decide-once): the story is graded on its canonical, so the canonical carries the subject.
    if (merge && subject && d.action === "hold" && route.affects?.length) {
      mergeSet.add(stmts.length);
      stmts.push(db.prepare(
        `UPDATE aux_items SET coverage_subject = 1, affects = ?2
          WHERE nm_rowid = ?1 AND coverage_subject = 0 AND grade_id IS NULL AND state != 'graded'`,
      ).bind(d.canonical.nm_rowid, route.affects.join(",")));
    }
  }
  const n = stmts.length;
  const count = (res, tally) => {
    const changes = (from, to) => res.slice(from, to).reduce((k, x) => k + (x.meta?.changes || 0), 0);
    const swapSet = new Set(swaps);
    tally.inserted += res.slice(movedTo, n).reduce((k, x, j) => k + (swapSet.has(movedTo + j) || mergeSet.has(movedTo + j) ? 0 : x.meta?.changes || 0), 0);
    tally.storyHeld += holds.reduce((k, j) => k + (res[j]?.meta?.changes || 0), 0);
    tally.storySwapped += swaps.reduce((k, j) => k + (res[j]?.meta?.changes || 0), 0);
    tally.parkedEarlier += changes(0, updates);
    tally.moved += changes(updates, movedTo);
    tally.skipped += c.skipped;
    tally.held += c.held;
    tally.fromFeed += c.fromFeed;
    return tally;
  };
  return { stmts, count };
}

// --- Claim ------------------------------------------------------------------
const CLAIM_COLS = `i.id AS item_id, i.source_key, i.entity_key, i.entity_name, i.status, i.title, i.url, i.published,
  i.nm_first_seen AS first_seen, i.excerpt, i.excerpt_status, i.coverage_subject, i.affects, i.admit`;

// Claim order (Z1): items first seen more than AUX_OLD_HOURS ago come first,
// oldest first, so a backlog drains instead of aging out; then newest first.
// ?1 is the AUX_OLD_HOURS cutoff.
export const AUX_OLD_HOURS = 72;
const CLAIM_ORDER = "(i.nm_first_seen >= ?1), CASE WHEN i.nm_first_seen < ?1 THEN i.nm_first_seen END, i.nm_first_seen DESC, i.id DESC";
// ROUTE_NAMED (switch on): fresh coverage-subject rows (news moved off Coverage) go before the >72h backlog, so
// news does not wait.
const CLAIM_ORDER_NAMED = `(i.coverage_subject = 1 AND i.nm_first_seen >= ?1) DESC, ${CLAIM_ORDER}`;
// ROUTE_NAMED (switch on): a coverage-subject row without text whose Coverage stub is not_named and not read yet
// waits up to STUB_READ_HOLD_MINUTES after it was stored, for enrich to read the stub's page (excerpt.js).
// p: the bound parameter holding the cutoff.
// STUB_READ_HOLD_MINUTES and stubHoldSql live in claimable.js (the replay claim's live_aux check uses them too).
export { STUB_READ_HOLD_MINUTES };
// ROUTE_NAMED (switch on): the claimed rows' Coverage copies, one read: the claim prints ROLE, whether a Coverage
// copy is shown, and the Coverage grade a moved row carried. moved: the Coverage copy is parked not_named and the aux
// row's current grade is the carried one (flag carried:<id>), the only case submitAuxGrades floors; a graded Coverage
// copy that was never moved (a shown twin) is not a prior grade.
export const AUX_CLAIM_COVERAGE_SQL = `SELECT a.id AS item_id, c.state, c.skip_reason, c.role, c.named_via, g.ticker AS prior_ticker, g.score AS prior_score,
       (c.state = 'skipped' AND c.skip_reason = 'not_named' AND COALESCE(ag.flags, '') LIKE '%"carried:%') AS moved
  FROM aux_items a JOIN items c ON c.nm_rowid = a.nm_rowid LEFT JOIN grades g ON g.id = c.grade_id LEFT JOIN aux_grades ag ON ag.id = a.grade_id
 WHERE a.claim_id = ?1`;
const AUX_AGAIN_COVERAGE_SQL = AUX_CLAIM_COVERAGE_SQL.replace("a.claim_id = ?1", "a.id IN (SELECT value FROM json_each(?1))");
// Phase 5 (wide net): claimable rows of wide-net sources (records.js
// isWideNetSource, keyed on the catalog flags) come after every other claimable
// row, in the claim and in the answer. Only when the probe finds one: a queue
// with none claims with today's exact text. null: no wide-net key in the
// catalog, no probe. The news sites a private copy added by itself
// (source-lists.js) come last in the same way.
// The wide-net keys as an SQL list (the probe; the feed's duplicate guard, dup-fold.js target_wide); null for none.
const WIDE_LIST = wideNetListSql();

// Phase 2, only with AUX_TEXT_SHOW=1 (and the reader on): a row with no feed
// text and no page read yet waits up to AUX_TEXT_HOLD_MINUTES after it became
// claimable (released, else ingested) for the shadow reader (aux-text.js).
// p: the bound parameter holding the cutoff.
// textHoldSql lives in claimable.js (auxTextHoldSql).

// The wide-net probe (phase 5): the claim's own predicate, the war.gov hold and,
// with AUX_TEXT_SHOW=1, the text hold included, with the claim's cutoffs (?1 now,
// ?2 the war.gov cutoff, ?3 the text-hold cutoff), so it finds a row only when the
// claim could take one. It seeks aux_items_source (source_key, state) with a
// redundant state IN, so it never reads every stored wide-net row (INDEXED BY, as
// index.js's probe; without the index it fails and the claim keeps today's text).
const tagProbeSql = (show, keys) => `SELECT 1 AS x FROM aux_items i INDEXED BY aux_items_source WHERE i.source_key IN ${wideNetListSql(keys)} AND i.state IN ('pending','claimed')
                      AND (i.state='pending' OR (i.state='claimed' AND i.claimed_until < ?1))
                      AND NOT ${HELD_SQL("i.")}
                      AND NOT (i.source_key = 'wargov_contracts' AND i.excerpt_status IS NULL AND i.nm_first_seen > ?2)${show ? `
                      AND NOT ${textHoldSql("i.", "?3")}` : ""} LIMIT 1`;
const claimLast = onList(() => {
  const keys = claimLastKeys(), last = tagLastSql("i.source_key", keys);
  return { last, probe: last && tagProbeSql(false, keys), probeShow: last && tagProbeSql(true, keys) };
});

// ROUTE_NAMED: the moved rows whose regrade failed MAX_ATTEMPTS times keep their carried grade (auxClaim).
export const CARRIED_GIVE_UP_SQL = `UPDATE aux_items SET state = 'graded', claim_id = NULL, claimed_until = NULL
 WHERE state IN ('pending','claimed') AND attempts >= ?1 AND (claimed_until IS NULL OR claimed_until < ?2) AND grade_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM aux_grades g WHERE g.id = aux_items.grade_id AND g.flags LIKE '%"carried:%')`;

// Same lease rules as the coverage claim: a 45-minute lease, attempts + 1, and
// items that failed grading MAX_ATTEMPTS times leave the queue.
// With AUX_TEXT_SHOW unset (the default) the claim's SQL and payload are the
// feed text only, as before phase 2's shadow reader.
export async function auxClaim(env, body) {
  const limit = Math.max(1, Math.min(AUX_MAX_CLAIM, Math.trunc(Number(body?.limit)) || AUX_DEFAULT_CLAIM));
  const runId = String(body?.run_id || crypto.randomUUID()).slice(0, 80);
  const now = nowIso();
  const until = nowIso(Date.now() + LEASE_MINUTES * 60_000);
  const claimId = crypto.randomUUID();
  // ROUTE_NAMED: a row moved off Coverage (reroute-named.js) waits for its regrade with the carried Coverage grade
  // already shown; when its regrade fails MAX_ATTEMPTS times it goes back to graded with that grade, never to
  // grading_failed (its Coverage copy is parked: it would show on neither tab). Runs with the switch off too, so a
  // rollback never hides a moved row.
  await env.DB.prepare(CARRIED_GIVE_UP_SQL).bind(MAX_ATTEMPTS, now).run();
  await env.DB.prepare("UPDATE aux_items SET state='skipped', skip_reason='grading_failed' WHERE state IN ('pending','claimed') AND attempts >= ? AND (claimed_until IS NULL OR claimed_until < ?)")
    .bind(MAX_ATTEMPTS, now).run();
  // One statement, so concurrent claims can never share items or reopen a
  // graded one: the outer WHERE re-checks state. The state test is
  // parenthesised: a held row (Phase 0 gates, budget.js) is never claimed,
  // pending or with an expired lease. A war.gov digest without its text waits
  // WARGOV_HOLD_MINUTES after first sighting for the bulletin (excerpt.js enrichAuxWargov).
  const old = nowIso(Date.now() - AUX_OLD_HOURS * 3_600_000);
  const show = auxTextShown(env);
  const holdFrom = nowIso(Date.now() - AUX_TEXT_HOLD_MINUTES * 60_000);
  const wargovFrom = nowIso(Date.now() - WARGOV_HOLD_MINUTES * 60_000);
  // Phase 5 (wide net): wide-net rows last, only when the claim could take one.
  const { last, probe, probeShow } = claimLast();
  const probed = await tagLastProbe(env.DB, show ? probeShow : probe, [now, wargovFrom, ...(show ? [holdFrom] : [])]);
  // ROUTE_NAMED (switch on): fresh coverage subjects first, and the stub-read hold. Off: today's text.
  const named = routeNamedOn(env);
  const claimOrder = named ? CLAIM_ORDER_NAMED : CLAIM_ORDER;
  const order = probed ? `${last}, ${claimOrder}` : claimOrder;
  const stubFrom = nowIso(Date.now() - STUB_READ_HOLD_MINUTES * 60_000);
  await env.DB.prepare(
    `UPDATE aux_items SET state='claimed', claim_id=?2, claimed_until=?3, attempts=attempts+1
      WHERE id IN (SELECT i.id FROM aux_items i WHERE (i.state='pending' OR (i.state='claimed' AND i.claimed_until < ?4))
                      AND NOT ${HELD_SQL("i.")}
                      AND NOT (i.source_key = 'wargov_contracts' AND i.excerpt_status IS NULL AND i.nm_first_seen > ?6)${show ? `
                      AND NOT ${textHoldSql("i.", "?7")}` : ""}${named ? `
                      AND NOT ${stubHoldSql(show ? "?8" : "?7")}` : ""}
                    ORDER BY ${order} LIMIT ?5)
        AND (state='pending' OR (state='claimed' AND claimed_until < ?4))`,
  ).bind(old, claimId, until, now, limit, wargovFrom, ...(show ? [holdFrom] : []), ...(named ? [stubFrom] : [])).run();
  let items = (await env.DB.prepare(`SELECT ${CLAIM_COLS}${show ? ", i.page_excerpt" : ""}, i.page_status FROM aux_items i WHERE i.claim_id = ?2 ORDER BY ${order}`)
    .bind(old, claimId).all()).results || [];
  // AUX_TEXT_SHOW=1: a row without feed text shows its page text (cut to 2,500
  // while TEXT_BUDGETS is legacy); the page_* keys never reach the payload. Without the switch only page_status is read.
  showPageText(env, items);
  // Phase 2 (claim text budget): with max_chars, keep items in CLAIM_ORDER (the
  // SELECT's order) while their excerpts (+200 a frame) fit, always at least one;
  // the rest go back to the queue with the attempt refunded. No added read.
  const rawMax = Math.trunc(Number(body?.max_chars));
  const maxChars = Number.isFinite(rawMax) && rawMax > 0 ? Math.max(5_000, Math.min(200_000, rawMax)) : 0;
  let trimmed = 0;
  if (maxChars && items.length > 1) {
    let used = 0, kept = 0;
    for (const it of items) {
      const cost = String(it.excerpt ?? "").length + 200;
      if (kept && used + cost > maxChars) break;
      kept += 1;
      used += cost;
    }
    const left = items.slice(kept).map((it) => it.item_id);
    for (const part of chunk(left)) {
      await env.DB.prepare(
        `UPDATE aux_items SET state='pending', claim_id=NULL, claimed_until=NULL, attempts=MAX(attempts-1,0)
          WHERE claim_id = ?1 AND id IN (${part.map((_, k) => `?${k + 2}`).join(",")})`,
      ).bind(claimId, ...part).run();
    }
    trimmed = left.length;
    items = items.slice(0, kept);
  }
  await dressAux(env, items, now, claimId);
  const pending = show
    ? await env.DB.prepare(`SELECT COUNT(*) AS n FROM aux_items WHERE state IN ('pending','claimed') AND NOT ${HELD_SQL()} AND NOT ${textHoldSql("", "?1")}`).bind(holdFrom).first()
    : await env.DB.prepare(`SELECT COUNT(*) AS n FROM aux_items WHERE state IN ('pending','claimed') AND NOT ${HELD_SQL()}`).first();
  return { claim_id: claimId, run_id: runId, lease_minutes: LEASE_MINUTES, rubric_version: AUX_RUBRIC_VERSION, items,
    remaining: Math.max(0, (pending?.n || 0) - items.length), trimmed };
}

function showPageText(env, items) {
  for (const it of items) {
    if (it.excerpt == null && it.page_excerpt) {
      it.excerpt = classBudgets(env) ? it.page_excerpt : pickText(it.page_excerpt, EXCERPT_CHARS, LEAD_CHARS);
      it.excerpt_status = it.page_status;
    }
    if (it.page_status === HEADLINE_ONLY) it.excerpt_status = HEADLINE_ONLY; // the page led to one that is never opened, whether or not page text is shown
    delete it.page_excerpt;
    delete it.page_status;
  }
}

// The stories of a second grading (again-grades.js), each as a claim prints it, but never with an earlier grade.
export async function auxAgainItems(env, ids, now = nowIso()) {
  const show = auxTextShown(env);
  const items = (await env.DB.prepare(`SELECT ${CLAIM_COLS}${show ? ", i.page_excerpt" : ""}, i.page_status FROM aux_items i WHERE i.id IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify(ids)).all()).results || [];
  showPageText(env, items);
  await dressAux(env, items, now, null);
  for (const it of items) delete it.prior_grade;
  return items;
}

// What every claimed item carries beside its row. claimId null: the items are not of a claim, so they are named.
async function dressAux(env, items, now, claimId) {
  const named = routeNamedOn(env);
  // Timeliness is measured from first sighting, never from grading time.
  for (const it of items) {
    it.seen_after_days = sightingAgeDays(it.published, it.first_seen);
    // From a feed built for these covered companies (aux-route.js).
    it.coverage_subject = it.coverage_subject === 1;
    it.affects = it.affects ? String(it.affects).split(",").filter(Boolean) : [];
    // Phase 0 gates: whether it is an official record (admit says why the gate let it in).
    it.record = isOfficialRecord(it);
    const due = avFloorDue(it, AUX_FLOORS); // a state vehicle authorization report: the floor its source is held to
    if (due) it.floor_due = due;
  }
  // ROUTE_NAMED (switch on): each coverage-subject item says whether a Coverage copy is shown (coverage_copy), its
  // ROLE, the Coverage grade a moved row carried (prior_grade), and, with no Coverage copy, the covered companies the
  // whole text names (body_names: a candidate for names:<T>, never a promotion by itself). Off: no field, no read.
  if (named && items.length) {
    const cov = new Map(((await (claimId ? env.DB.prepare(AUX_CLAIM_COVERAGE_SQL).bind(claimId)
      : env.DB.prepare(AUX_AGAIN_COVERAGE_SQL).bind(JSON.stringify(items.map((it) => it.item_id)))).all()).results || []).map((r) => [r.item_id, r]));
    const sheeted = Object.keys(MATCH);
    for (const it of items) {
      const c = cov.get(it.item_id);
      if (c?.moved && c.prior_score != null) it.prior_grade = { ticker: c.prior_ticker, score: c.prior_score };
      if (!it.coverage_subject) continue;
      if (c?.role) it.role = c.role;
      it.coverage_copy = c && c.state !== "skipped" ? "shown" : "none";
      if (it.coverage_copy === "none") it.body_names = namedTickers(nameText({ title: it.title, body: it.excerpt }, { lead: Infinity }), sheeted);
    }
  }
  if (cutOn(env, "aux")) await attachCut(env, "aux", items, { now }); // CLAIM_CUT: what the excerpt left out
  markNoOpen(items);
}

// --- Grades -----------------------------------------------------------------
const squash = (v) => String(v).replace(/\s+/g, " ").trim();
// An auxiliary item id: an integer, or a string of digits.
export function auxItemId(v) {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) return Number(v) || null;
  return null;
}
const given = (v) => v !== null && v !== undefined && v !== "";

// Validates one auxiliary grade (the aux rubric's output contract). Returns
// { ok: true, grade, relations, warnings } or { ok: false, error }, the error
// saying how to fix it; warnings say why each dropped relation was dropped.
//   covered:   the covered ticker list (covered_ticker, reads_through)
//   dupExists: (id) => whether id is an auxiliary item (dup_of)
//   named:     ROUTE_NAMED on: names:<T> flags (at most 3, covered tickers, never on a duplicate) are checked, and
//              late_first_sighting needs item (published, nm_first_seen) more than 21 days apart (as core.md 4.5).
//   item:      the aux item (published, nm_first_seen), for that check; its id and source_key for the floor a source is held to.
//   floors:    { id: minimum } of the floor:<id> flags checked (AUX_FLOORS): a scored grade flagging one scores at
//              least its minimum, unless its reason or a flag says the floor does not apply. Unknown ids are ignored.
export const MAX_NAMES_FLAGS = 3;
export function normalizeAuxGrade(raw, { covered = COVERED.tickers, dupExists = () => true, named = false, item = null, floors = AUX_FLOORS } = {}) {
  const bad = (error) => ({ ok: false, error });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("grade must be an object");
  const itemId = auxItemId(raw.item_id);
  if (itemId == null) return bad("item_id must be the auxiliary item_id the claim printed (an integer)");
  const entity = typeof raw.entity === "string" ? squash(raw.entity) : "";
  if (!entity || entity.length > 80) return bad(`entity must name the company or program, 1-80 characters (got ${entity.length})`);

  if (!Array.isArray(raw.flags)) return bad(`flags must be an array with exactly one reason: flag; allowed: ${AUX_REASONS.join(", ")}`);
  const flags = [...new Set(raw.flags.filter((f) => typeof f === "string").map(squash).filter(Boolean).map((f) => f.slice(0, 80)))].slice(0, 16);
  const reasons = flags.filter((f) => f.startsWith("reason:"));
  if (reasons.length !== 1) return bad(`exactly one reason: flag is required (got ${reasons.length}); allowed: ${AUX_REASONS.join(", ")}`);
  const reason = reasons[0].slice(7);
  if (!AUX_REASONS.includes(reason)) return bad(`unknown reason:${reason}; allowed: ${AUX_REASONS.join(", ")}`);

  const band = given(raw.band) ? String(raw.band).trim().toLowerCase() : "";
  let score = null, dupOf = null, coveredTicker = null, finalBand;
  if (reason === "duplicate" || band === "duplicate") {
    if (reason !== "duplicate") return bad(`band "duplicate" needs reason:duplicate (got reason:${reason})`);
    if (band !== "duplicate") return bad(`reason:duplicate needs band "duplicate" (got ${band ? `"${band}"` : "none"})`);
    if (given(raw.score)) return bad("a duplicate must have score null");
    dupOf = auxItemId(raw.dup_of);
    if (dupOf == null) return bad("a duplicate needs dup_of: the auxiliary item_id of the copy already graded (from aux-recent or this claim)");
    if (dupOf === itemId) return bad("dup_of must be another item, never the item itself");
    if (!dupExists(dupOf)) return bad(`dup_of ${dupOf} is not an auxiliary item; use an item_id from aux-recent or this claim (never a coverage item id)`);
    finalBand = "duplicate";
  } else if (reason === "covered_name" || band === "covered") {
    if (reason !== "covered_name") return bad(`band "covered" needs reason:covered_name (got reason:${reason})`);
    if (band !== "covered") return bad(`reason:covered_name needs band "covered" (got ${band ? `"${band}"` : "none"})`);
    if (given(raw.score)) return bad("a covered_name grade must have score null");
    coveredTicker = given(raw.covered_ticker) ? String(raw.covered_ticker).trim().toUpperCase() : "";
    if (!covered.includes(coveredTicker)) return bad(`reason:covered_name needs covered_ticker, one of the covered tickers (${covered.join(", ")}); got ${coveredTicker || "none"}`);
    finalBand = "covered";
  } else {
    // Number(null) is 0: a missing score must never become a silent 0 grade.
    const s = typeof raw.score === "number" || (typeof raw.score === "string" && raw.score.trim()) ? Number(raw.score) : NaN;
    if (!Number.isInteger(s) || s < 0 || s > 100) return bad("score must be an integer 0-100 (null only with band duplicate or covered)");
    score = s;
    finalBand = bandFor(score);
    if (band !== finalBand) return bad(`band must be "${finalBand}" for score ${score} (lead 90-100, digest 70-89, borderline 40-69, reject 0-39); got ${band ? `"${band}"` : "none"}`);
  }
  if (named) {
    const names = flags.filter((f) => f.startsWith("names:"));
    if (names.length > MAX_NAMES_FLAGS) return bad(`at most ${MAX_NAMES_FLAGS} names:<T> flags (got ${names.length})`);
    for (const f of names) {
      const t = f.slice(6).trim().toUpperCase();
      if (!covered.includes(t)) return bad(`${f}: names:<T> needs a covered ticker (${covered.join(", ")})`);
    }
    if (names.length && finalBand === "duplicate") return bad("names:<T> is never on a duplicate: grade the original");
    const age = sightingAgeDays(item?.published, item?.nm_first_seen);
    if (flags.includes("late_first_sighting") && age != null && age <= LATE_SIGHTING_DAYS && !flags.includes("event_predates_publication")) {
      return bad(`late_first_sighting does not apply: item ${itemId} was first seen ${age} day(s) after its published date; timeliness runs from first sighting (auxiliary.md section 5). Only if the event itself predates this record by more than 21 days, keep the flag, add event_predates_publication and give the event date in why.`);
    }
  }
  // A state vehicle authorization report (av-report.js) is held to its floor by its source, flagged or not, and never hidden.
  const avRefused = avRefusal(item, floors, { score, mark: score == null ? reason : null, rule: 'auxiliary.md section 3, "State vehicle authorization reports"' });
  if (avRefused) return bad(avRefused);
  if (avFloorOf(item, floors) != null && !flags.includes(`floor:${AV_FLOOR}`)) flags.push(`floor:${AV_FLOOR}`); // so `aux-recent floor:<id>` lists it
  if (score != null && !AUX_NO_FLOOR_REASONS.includes(reason)) {
    const exempt = flags.some((f) => AUX_NO_FLOOR_FLAGS.includes(f));
    for (const f of flags) {
      if (!f.startsWith("floor:") || !Object.hasOwn(floors, f.slice(6)) || (exempt && !lateKeepsFloor(f.slice(6), flags))) continue;
      const min = floors[f.slice(6)];
      const [heading, dropIf] = AUX_FLOOR_TEXT[f.slice(6)] || [];
      if (score < min) return bad(`score ${score} is below ${f} (${min}, auxiliary.md section 3${heading ? `, "${heading}"` : ""}; core.md section 6). Score at least the floor, or drop the flag if ${dropIf || "the floor does not apply"}.`);
    }
  }
  if (reason !== "duplicate" && given(raw.dup_of)) return bad("dup_of is only for reason:duplicate; set it to null");
  if (reason !== "covered_name" && given(raw.covered_ticker)) return bad("covered_ticker is only for reason:covered_name; set it to null");

  const rt = raw.reads_through ?? [];
  if (!Array.isArray(rt)) return bad('reads_through must be an array (may be empty) of { "ticker": "<covered ticker>", "direction": "+" | "-" | "±" }');
  const readsThrough = [];
  for (const x of rt) {
    if (!x || typeof x !== "object") return bad('each reads_through entry must be { "ticker": "<covered ticker>", "direction": "+" | "-" | "±" }');
    const t = given(x.ticker) ? String(x.ticker).trim().toUpperCase() : "";
    if (!covered.includes(t)) return bad(`reads_through ticker ${t || "(none)"} is not a covered ticker`);
    // peers.md prints minus as U+2212; the contract writes an ASCII hyphen.
    const d = given(x.direction) ? String(x.direction).trim().replace(/−/g, "-") : "";
    if (!DIRECTIONS.includes(d)) return bad(`reads_through direction for ${t} must be "+", "-" or "±" (got ${d || "none"})`);
    if (readsThrough.some((y) => y.ticker === t)) return bad(`reads_through lists ${t} twice`);
    readsThrough.push({ ticker: t, direction: d });
  }

  let confidence = null;
  if (given(raw.confidence)) {
    confidence = typeof raw.confidence === "number" || typeof raw.confidence === "string" ? Number(raw.confidence) : NaN;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return bad("confidence must be a number from 0 to 1");
  }
  if (raw.read_source != null && typeof raw.read_source !== "boolean") return bad("read_source must be true or false");
  if (given(raw.why) && typeof raw.why !== "string") return bad("why must be a string");
  const why = given(raw.why) ? squash(raw.why) : "";
  if (!why) return bad("why is required");
  if (why.length > 400) return bad(`why must be at most 400 characters (got ${why.length})`);
  if (given(raw.event_type) && typeof raw.event_type !== "string") return bad("event_type must be a string");
  const eventType = given(raw.event_type) ? squash(raw.event_type) : "";
  if (eventType.length > 40) return bad(`event_type must be at most 40 characters (got ${eventType.length})`);
  // Optional headline and tag (aux.md section 8); a bad one rejects this grade only.
  const head = normalizeHeadline(raw);
  if (!head.ok) return head;
  // Optional relations (plans/round5-expansion-approve-queue.md, A2): bad
  // entries are dropped with a warning, never a rejection.
  const rel = normalizeRelations(raw.relations, { itemId, subject: entity });

  return {
    ok: true,
    relations: rel.relations,
    warnings: rel.warnings,
    grade: {
      item_id: itemId, entity, score, band: finalBand, reason, event_type: eventType || null, why,
      reads_through: JSON.stringify(readsThrough), flags: JSON.stringify(flags), confidence,
      read_source: raw.read_source ? 1 : 0, dup_of: dupOf, covered_ticker: coveredTicker,
      headline: head.headline, headline_tag: head.tag,
    },
  };
}

// The item columns the checks below need (submitAuxGrades and the second grading).
const AUX_CHECK_SQL = `SELECT i.id, i.source_key, i.state, i.claim_id, i.url, i.title, i.published, i.nm_first_seen, i.nm_rowid, i.grade_id AS cur_grade_id, cg.score AS cur_score, cg.band AS cur_band, cg.flags AS cur_flags
         FROM aux_items i LEFT JOIN aux_grades cg ON cg.id = i.grade_id WHERE i.id IN`;
// One second grade (again-grades.js) through the same checks, floors and caps, without the lock.
export async function auxAgainCheck(env, raws) {
  const ids = [...new Set(raws.flatMap((g) => [auxItemId(g?.item_id), auxItemId(g?.dup_of)]).filter((x) => x != null))];
  const items = new Map(((await env.DB.prepare(`${AUX_CHECK_SQL} (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids)).all()).results || []).map((r) => [r.id, r]));
  const named = routeNamedOn(env);
  return (raw) => {
    const item = items.get(auxItemId(raw?.item_id));
    const res = normalizeAuxGrade(raw, { covered: COVERED.tickers, dupExists: (id) => items.has(id), named, item });
    if (res.ok && item) auxStoredScore(res.grade, item);
    return res;
  };
}
// The floor and the cap after the checks, on the grade itself. Returns whether the item's current grade carries its Coverage grade.
function auxStoredScore(g, item) {
  // ROUTE_NAMED: raise-only on a moved row. An item whose current grade carries its Coverage grade (flag carried:<id>)
  // keeps that score and band when the regrade scores it lower, flagged floor:carried; entity, why and reads_through
  // are the regrade's. A duplicate or covered regrade (no score) is left as graded.
  const curFlags = (() => { try { return JSON.parse(item.cur_flags || "[]"); } catch { return []; } })();
  const carriedCur = curFlags.some((f) => String(f).startsWith("carried:")) && item.cur_score != null;
  if (carriedCur && g.score != null && g.score < item.cur_score) {
    Object.assign(g, { score: item.cur_score, band: item.cur_band, flags: JSON.stringify([...new Set([...JSON.parse(g.flags), "floor:carried"])]) });
  }
  // Phase 0 gates (e): an undated item is never a Lead. The grader's band is
  // accepted as written and stored capped (89, digest) with the flag.
  if (g.score != null) {
    const flags = JSON.parse(g.flags);
    const capped = capUndated(g.score, item.published, flags);
    if (capped !== g.score) Object.assign(g, { score: capped, band: bandFor(capped), flags: JSON.stringify([...new Set(flags)]) });
  }
  return carriedCur;
}
export const AUX_GRADE_COLS = `item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags, confidence, read_source,
         dup_of, rubric_version, model, graded_at`;
export const auxGradeValues = (id, runId, g, version, model, now) => [id, runId, g.entity, g.covered_ticker, g.score, g.band, g.event_type, g.why, g.reads_through, g.flags,
  g.confidence, g.read_source, g.dup_of, version, model, now];

// Stores grades for claimed items. A grade is kept once per (item, run): a
// resubmitted file reports it as already accepted. The grader may grade only
// items its claim holds; admin may grade any item without a claim.
export async function submitAuxGrades(env, body, role) {
  if (!body || !Array.isArray(body.grades)) return json({ error: "body.grades must be an array" }, 400);
  if (body.grades.length > AUX_MAX_CLAIM * 2) return json({ error: "too many grades in one request" }, 400);
  const claimId = body.claim_id ? String(body.claim_id) : null;
  if (!claimId && role !== "admin") return json({ error: "claim_id is required" }, 400);
  const runId = String(body.run_id || "").trim().slice(0, 80);
  if (!runId) return json({ error: "run_id is required (the claim's run_id)" }, 400);
  // The graded items and every dup_of they name.
  const ids = [...new Set(body.grades.flatMap((g) => [auxItemId(g?.item_id), auxItemId(g?.dup_of)]).filter((x) => x != null))];
  const items = new Map();
  const already = new Set();
  for (const part of chunk(ids)) {
    const ph = part.map(() => "?").join(",");
    for (const r of (await env.DB.prepare(
      `${AUX_CHECK_SQL} (${ph})`,
    ).bind(...part).all()).results || []) items.set(r.id, r);
    for (const r of (await env.DB.prepare(`SELECT item_id FROM aux_grades WHERE run_id = ? AND item_id IN (${ph})`).bind(runId, ...part).all()).results || []) {
      already.add(r.item_id);
    }
  }
  const now = nowIso();
  const rubricVersion = String(body.rubric_version || AUX_RUBRIC_VERSION || "").slice(0, 40) || null;
  const model = String(body.model || "").slice(0, 60) || null;
  const accepted = [], rejected = [], skipped = [];
  const stmts = [];
  const sightings = [], warnings = [];
  // ROUTE_NAMED (switch on): a grade naming a covered company promotes its Coverage stub (promoteStatement).
  const named = routeNamedOn(env);
  const promotions = [];
  const served = await servedOf(env, "aux", body); // PAST_GRADES: null, and no statement, unless this claim carried past grades
  for (const raw of body.grades) {
    const lock = served && lockRaw(raw, served, auxItemId(raw?.item_id));
    const res = checkLocked(lock, raw, (r) => normalizeAuxGrade(r, { covered: COVERED.tickers, dupExists: (id) => items.has(id), named, item: items.get(auxItemId(r?.item_id)) }));
    if (!res.ok) { rejected.push({ item_id: raw?.item_id ?? null, error: res.error }); continue; }
    const g = res.grade;
    const item = items.get(g.item_id);
    if (!item) { rejected.push({ item_id: raw.item_id, error: `unknown item_id ${g.item_id}: not an auxiliary item` }); continue; }
    const carriedCur = auxStoredScore(g, item);
    flagLock(lock, g);
    // Idempotent: a resubmitted file never stores the same grade twice.
    if (already.has(item.id)) { skipped.push({ item_id: raw.item_id, note: "already accepted in this run" }); continue; }
    if (role !== "admin" && !(claimId && item.claim_id === claimId)) {
      rejected.push({ item_id: raw.item_id, error: `item ${item.id} is not in claim ${claimId} (state ${item.state}); grade only items from your claim` });
      continue;
    }
    already.add(item.id);
    stmts.push(env.DB.prepare(
      `INSERT INTO aux_grades (${AUX_GRADE_COLS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (item_id, run_id) DO NOTHING`,
    ).bind(...auxGradeValues(item.id, runId, g, rubricVersion, model, now)));
    stmts.push(env.DB.prepare(
      "UPDATE aux_items SET state='graded', grade_id=(SELECT id FROM aux_grades WHERE item_id=?1 AND run_id=?2), claim_id=NULL, claimed_until=NULL WHERE id=?1",
    ).bind(item.id, runId));
    // The headline lives on the item; a grade without one keeps the item's.
    // Writing one ends any headline-pass lease, so that pass cannot overwrite it.
    if (g.headline) {
      stmts.push(env.DB.prepare(
        "UPDATE aux_items SET headline=?, headline_tag=?, headline_at=?, headline_claim_id=NULL, headline_claimed_until=NULL WHERE id=?",
      ).bind(g.headline, g.headline_tag, now, item.id));
    }
    accepted.push({ item_id: raw.item_id, entity: g.entity, score: g.score, band: g.band });
    if (lock) {
      if (lock.missing) warnings.push({ item_id: raw.item_id, warning: MISSING_NUMBER });
      const again = againRow(env, "aux", lock, { itemId: item.id, runId, claimId, stored: g.score, now });
      if (again) stmts.push(again);
    }
    if (named) {
      const promote = g.covered_ticker ? [g.covered_ticker]
        : JSON.parse(g.flags).filter((f) => f.startsWith("names:")).map((f) => f.slice(6).trim().toUpperCase());
      const t = [...new Set(promote)].find((x) => MATCH[x]);
      if (t) {
        promotions.push({ item_id: raw.item_id, ticker: t, at: stmts.length });
        // A scoreless (covered_name) regrade of a moved row: the promoted copy is floored at the carried grade it replaced.
        const viaGradeId = carriedCur && g.score == null ? item.cur_grade_id : null;
        stmts.push(promoteStatement(env.DB, { nmRowid: item.nm_rowid, ticker: t, named: [...new Set(promote)].join(","), itemId: item.id, runId, viaGradeId }));
      }
    }
    // Aux entity rule (plans/round5-expansion-approve-queue.md, C2): a financing or acquisition grade at 70+.
    const sighting = auxEntitySighting(g, item);
    if (sighting) sightings.push(sighting);
    // Relations (A2-A3): dropped entries are warnings; kept ones become
    // candidates, subject the grade's entity, tickers its reads_through.
    for (const w of res.warnings || []) warnings.push({ item_id: raw.item_id, warning: w });
    const rtTickers = JSON.parse(g.reads_through).map((x) => x.ticker);
    sightings.push(...relationSightings(res.relations, { kind: "aux", subject: g.entity, tickers: rtTickers,
      item: { id: item.id, url: item.url, title: item.title, at: item.nm_first_seen } }));
  }
  // All-or-nothing: a failure part-way through commits nothing, so a retry is safe.
  const res = stmts.length ? await env.DB.batch(stmts) : [];
  // A second batch, after the grades commit: a failure (a zenith-db before
  // migration 0012 included) is a warning and never touches the grades.
  warnings.push(...await upsertAfterGrades(env.DB, sightings, { now }));
  const out = { accepted: accepted.length, already_accepted: skipped.length, already: skipped.map((s) => s.item_id), rejected, results: accepted, warnings };
  if (named) {
    const done = promotions.filter((p) => (res[p.at]?.meta?.changes || 0) > 0);
    out.promoted = done.map((p) => ({ item_id: p.item_id, ticker: p.ticker }));
    out.names_no_stub = promotions.length - done.length;
  }
  return json(out);
}

// ROUTE_NAMED: the promotion of an aux grade naming covered ticker T (reason:covered_name with covered_ticker, or a
// names:<T> flag). The Coverage stub of the graded row goes back to pending under T: named = the named tickers,
// named_via 'aux:<the floor aux grade id>', grade_id kept only when T is its old ticker (another ticker's grade never
// points here). The floor aux grade is the new aux grade, or (?6, viaGradeId) the carried grade a scoreless regrade of
// a moved row replaced, so the Coverage regrade is still floored at the carried score. Only a graded row with no
// Coverage row at all (a canonical from a plain aux channel) falls back to the first not_named stub among its held
// story copies. Never an owner-moved row or a row already promoted (named_via IS NULL), never a row that is not a gate
// stub, and never a story copy of a row that has its own Coverage row: a resubmit, a regrade or a second flag is a no-op.
export const PROMOTE_SQL = `UPDATE items SET state = 'pending', skip_reason = NULL, ticker = ?2, named = ?3,
       grade_id = CASE WHEN ticker = ?2 THEN grade_id ELSE NULL END,
       named_via = 'aux:' || CAST(COALESCE(?6, (SELECT id FROM aux_grades WHERE item_id = ?4 AND run_id = ?5)) AS INTEGER),
       claim_id = NULL, claimed_until = NULL, attempts = 0, admit = NULL, released_at = NULL
 WHERE nm_rowid = COALESCE(
         (SELECT c.nm_rowid FROM items c WHERE c.nm_rowid = ?1 AND c.state = 'skipped' AND c.skip_reason IN ('not_named', 'rival_no_key_account') AND c.named_via IS NULL),
         (SELECT c.nm_rowid FROM aux_items d JOIN items c ON c.nm_rowid = d.nm_rowid
           WHERE d.story_of = ?4 AND c.state = 'skipped' AND c.skip_reason = 'not_named' AND c.named_via IS NULL
             AND NOT EXISTS (SELECT 1 FROM items o WHERE o.nm_rowid = ?1) ORDER BY d.nm_rowid LIMIT 1))
   AND state = 'skipped' AND skip_reason IN ('not_named', 'rival_no_key_account') AND named_via IS NULL`;
export const promoteStatement = (db, { nmRowid, ticker, named, itemId, runId, viaGradeId = null }) =>
  db.prepare(PROMOTE_SQL).bind(nmRowid, ticker, named, itemId, runId, viaGradeId);

// --- Entity filter (feed and recent) ----------------------------------------
// A name matches, case-insensitively, the shown entity (the grade's, else the
// routed name), the routed name with or without its tag ("Anduril" finds
// "Anduril (private)", so a name's waiting items come with its graded ones),
// or the entity key, also as a name is written ("Shield AI" -> shieldai,
// "Fort Robotics" -> fort_robotics). Rows are aux_items i LEFT JOIN aux_grades g.
function entityFilter(entity) {
  const lower = entity.toLowerCase();
  return {
    sql: `(lower(COALESCE(g.entity, i.entity_name)) = lower(?) OR lower(i.entity_name) = lower(?)
      OR substr(lower(i.entity_name), 1, length(?) + 2) = lower(?) || ' ('
      OR lower(i.entity_key) IN (lower(?), ?, ?))`,
    binds: [entity, entity, entity, entity, entity, lower.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""), lower.replace(/[^a-z0-9]/g, "")],
  };
}

// --- Grader reads -----------------------------------------------------------
// Recent auxiliary items (graded or waiting) with their current grades, for
// the duplicate rule across runs. Without entity (or "-"), every entity.
// floor=<id>: only the items whose current grade carries that floor (never a duplicate), under any entity, so one event
// that several sources bring is found whatever entity each copy was graded under.
export async function auxRecent(env, url) {
  const q = url.searchParams;
  const raw = squash(q.get("entity") || "");
  const entity = raw === "-" ? "" : raw.slice(0, 80);
  const days = Math.max(1, Math.min(60, Number(q.get("days")) || 14));
  const limit = Math.max(1, Math.min(200, Number(q.get("limit")) || 80));
  const since = nowIso(Date.now() - days * 86_400_000);
  const match = entity ? entityFilter(entity) : { sql: "1", binds: [] };
  const floor = q.get("floor");
  if (floor != null) {
    if (!Object.hasOwn(AUX_FLOORS, floor)) return json({ error: `floor must be one of ${Object.keys(AUX_FLOORS).join(", ")}` }, 400);
    match.sql += " AND g.band != 'duplicate' AND instr(g.flags, ?) > 0";
    match.binds.push(`"floor:${floor}"`);
  }
  const rows = (await env.DB.prepare(
    `SELECT i.id AS item_id, COALESCE(g.entity, i.entity_name) AS entity, i.entity_key, i.status, i.source_key, i.title, i.url, i.published,
            i.nm_first_seen AS first_seen, i.state, g.score, g.band, g.event_type, g.dup_of, substr(g.why, 1, 160) AS why
       FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id
      WHERE i.state != 'skipped' AND i.nm_first_seen >= ? AND ${match.sql}
      ORDER BY i.nm_first_seen DESC, i.id DESC LIMIT ?`,
  ).bind(since, ...match.binds, limit).all()).results || [];
  return json({ entity: entity || null, days, items: rows });
}

// Analyst labels are ranges on the 0-100 scale (the same as the coverage
// labels the grader reads); too_high / too_low are below / above the score
// the analyst saw.
export const LABEL_RANGE = { high: [80, 100], medium: [60, 89], low: [30, 69], noise: [0, 29] };
export function labelRange(label, shownScore) {
  if (LABEL_RANGE[label]) return LABEL_RANGE[label];
  if (shownScore == null) return null;
  if (label === "too_high") return [0, Math.max(0, shownScore - 1)];
  if (label === "too_low") return [Math.min(100, shownScore + 1), 100];
  return null;
}

// Auxiliary items whose current grade falls outside the analyst's latest
// label (labels from the last `days` days), largest gap first.
// OWNER_NUMBER (owner-number.js): arm null (switch off) is today's statement and answer, byte for byte. In the
// "number" arm a row with the owner's number is placed by that number (gap = number minus the current score, range
// null; a lesson only at 10 points or more) and carries owner_score; every arm not off adds `lessons` to the answer.
// ASK_EXAMPLES (ask-examples.js): on, and with something to show, the answer adds `examples` and `rules`.
export async function auxLabels(env, url, arm = null, who = null) {
  const q = url.searchParams;
  const limit = Math.max(1, Math.min(200, Number(q.get("limit")) || 30));
  const days = Math.max(1, Math.min(365, Number(q.get("days")) || 30));
  const since = nowIso(Date.now() - days * 86_400_000);
  const numbered = arm?.arm === "number";
  const rows = (await env.DB.prepare(
    `SELECT f.id AS feedback_id, f.label, f.reason, f.note, f.created_at, i.id AS item_id, COALESCE(cg.entity, g.entity, i.entity_name) AS entity,${numbered ? " f.owner_score," : ""}
            i.entity_key, i.status, i.source_key, i.title, i.url,
            g.score AS graded_score, g.band AS graded_band, g.why AS graded_why,
            cg.score AS current_score, cg.band AS current_band, cg.why AS current_why
       FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id
       LEFT JOIN aux_grades g ON g.id = f.grade_id
       LEFT JOIN aux_grades cg ON cg.id = i.grade_id
      WHERE f.id IN (${inForceIds(labelRemoveOn(env), "aux")}) AND f.created_at >= ?
      ORDER BY f.id DESC LIMIT 1000`,
  ).bind(since).all()).results || [];
  const out = [];
  for (const l of rows) {
    if (numbered && l.owner_score != null) {
      const gap = numberGap(l.owner_score, l.current_score);
      if (isNumberLesson(gap)) out.push({ ...l, range: null, gap }); // under 10 points: agreement, no lesson
      continue;
    }
    const range = labelRange(l.label, l.graded_score);
    const s = l.current_score;
    if (!range || s == null) continue;
    const gap = s < range[0] ? range[0] - s : s > range[1] ? range[1] - s : 0;
    if (gap) out.push({ ...l, range: `${range[0]}-${range[1]}`, gap });
  }
  out.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap) || b.feedback_id - a.feedback_id);
  const shown = out.slice(0, limit), body = { days, total: out.length, labels: shown };
  return json(emptyLabels(env, url, await withExamples(env, "aux", arm ? { ...body, lessons: lessonsBlock(arm) } : body, { arm, rows: shown, runId: q.get("run_id"), who })));
}

// --- App --------------------------------------------------------------------
const parseList = (s) => { try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };

// The auxiliary feed. Params mirror /v1/feed: min_score, order=newest,
// pin_lead_hours (Leads first seen in that window come first), entity (the
// shown name or the entity key: entityFilter), unlabeled=1, state, limit, before_id (pass
// next_before_id back unchanged). Skipped items and the duplicate and covered
// bands are hidden unless asked for (include_skipped, include_duplicates,
// include_covered, or a state). A coverage-subject item (migration 0009) is
// hidden until it is graded, with the covered band: it is often only about a
// covered company. Newest first is news-monitor's arrival order (dup-fold.js auxOrderSql), so
// rows the one-time coverage-subject catch-up stores late sit by their age;
// before_id stays an item id.
//
// Rival twins (news-monitor rows a rival source delivered, stored in both
// pipelines): an aux copy graded 'covered' still shows when its coverage copy
// was dropped by the key-account gate (rival_no_key_account), else it would be
// on neither page; an aux copy whose coverage copy is shown (not skipped:
// stored before Z11 for a row the gate keeps) is hidden, so it is never on both.
// include_covered=1 shows both kinds.
// (lib.js rivalDroppedSql / rivalOnCoverageSql, shared with the headline pass and auxStats.)
export const RIVAL_DROPPED = rivalDroppedSql("i");
export const RIVAL_ON_COVERAGE = rivalOnCoverageSql("i");
export async function auxFeed(env, url, opts = {}) {
  const q = url.searchParams;
  const limit = Math.max(1, Math.min(200, Number(q.get("limit")) || 50));
  const toLabel = q.get("sort") === "to_label";
  const where = [], binds = [];
  const pinParam = Number(q.get("pin_lead_hours") ?? PIN_LEAD_HOURS);
  const pinHours = q.get("order") === "newest" || toLabel ? 0 : Math.max(0, Math.min(24 * 30, Number.isFinite(pinParam) ? pinParam : PIN_LEAD_HOURS));
  const pinSince = nowIso(Date.now() - pinHours * 3_600_000);
  // For You (the default order): a demoted source's cards count DEMOTE_POINTS
  // lower for pinning and min_score, as in /v1/feed.
  const forYou = q.get("order") !== "newest" && !toLabel;
  const SCORE = forYou ? `(g.score - CASE WHEN i.source_key IN ${DEMOTED_SQL} THEN ${DEMOTE_POINTS} ELSE 0 END)` : "g.score";
  // The gentle lift, RAISE_LIFT=on only (lift.js): in For You an unlabelled card of a source or entity the owner
  // raised 3+ times ranks up to 8 points higher, never to 90. tuning=off and the fail-open pass build the text without it.
  const lift = forYou && !opts.plain && q.get("tuning") !== "off" && liftOn(env) ? await loadLift(env) : null;
  // The owner's latest label (lf, joined below) overrides For You placement (Z13, lib.js ownerRank).
  // Raise-first tuning: Medium and Too low rank the card at max(score, 70) (raise.js); tuning=off,
  // RAISE_OWN_CARD=off or the fail-open pass (opts.plain) build today's text exactly.
  const tuned = !opts.plain && q.get("tuning") !== "off" && raiseOn(env);
  // DUP_FOLD (dup-fold.js): duplicates fold under their original; one whose original cannot carry it shows on its
  // own, flagged. Off, or the fail-open passes (noFold, plain), build today's text and rows exactly.
  const fold = !opts.plain && !opts.noFold && dupFoldOn(env);
  // fold=latest (dup-fold.js Latest; the portal's Latest tab), as /v1/feed: one card per story, its copies under it. Only on
  // the plain Latest query with the fold on; noLatest (a failed Latest read) answers as without it.
  const latest = fold && !opts.noLatest && latestAsked(q);
  const latestOpts = { pipeline: "aux", muted: MUTED_SQL, wide: WIDE_LIST };
  // Owner grades, OWNER_GRADES=on only, as /v1/feed: rows carry the latest label's owner_score, and on the raise path a
  // grade of 30+ places its card at the largest of the raise rule, its lifted Claude score as if unlabelled (keep) and
  // the grade. Off, or the fail-open pass (opts.plain), build today's text exactly.
  const ownerOn = !opts.plain && ownerGradesOn(env);
  const keep = ownerOn && tuned && lift && !opts.noKeep ? liftSql(lift, { pipeline: "aux", score: SCORE, label: "NULL", source: "i.source_key", company: "i.entity_key" }) : null;
  // Grading direction: with owner grades on, a Too high / Too low graded 90+ keeps High's privileges (lib.js ownerRank).
  const base = ownerRank(SCORE, "lf.label", ownerOn ? "lf.owner_score" : null);
  const owner = tuned ? raiseRank(base, SCORE, "lf.label", ownerOn ? "lf.owner_score" : null, keep) : base;
  // CASE, not a bare comparison: an ungraded item (g.band NULL) is 0, not NULL.
  // Phase 0 gates (e): an undated card never pins as a fresh Lead, unless the owner marked it High.
  const PINNED = pinHours > 0
    ? `(CASE WHEN (g.band = 'lead' OR ${owner.high}) AND NOT ${owner.noise} AND ${owner.score} >= 90 AND i.nm_first_seen >= ?
         AND (i.published IS NOT NULL OR ${owner.high}) THEN 1 ELSE 0 END)` : "0";
  const pinBinds = pinHours > 0 ? [pinSince] : [];
  const entity = squash(q.get("entity") || "").slice(0, 80);
  if (entity) { const m = entityFilter(entity); where.push(m.sql); binds.push(...m.binds); }
  // A muted source's cards are hidden (source prefs, tuning.js).
  where.push(`i.source_key NOT IN ${MUTED_SQL}`);
  // Phone alerts (push.js): opts.onlyIds restricts the answer to those items, as /v1/feed. Absent: today's statement.
  const only = onlyIdsJson(opts.onlyIds);
  if (only) { where.push("i.id IN (SELECT value FROM json_each(?))"); binds.push(only); }
  // Paging, as /v1/feed: a negative cursor means the last page ended inside the
  // pinned Leads (the rest of them come next, then the newest-first list); a
  // positive one continues the newest-first list after every pinned Lead.
  const before = Number(q.get("before_id"));
  const BEFORE = auxAfterSql("i");
  if (Number.isInteger(before) && before !== 0 && !toLabel) {
    if (pinHours > 0 && before < 0) { where.push(`(${PINNED} = 0 OR ${BEFORE})`); binds.push(pinSince, -before, -before, -before); }
    else if (pinHours > 0) { where.push(BEFORE, `${PINNED} = 0`); binds.push(before, before, before, pinSince); }
    else { const b = Math.abs(before); where.push(BEFORE); binds.push(b, b, b); }
  }
  const withDups = q.get("include_duplicates") === "1";
  if (!withDups) where.push(DUP_HIDE_SQL);
  if (q.get("include_covered") !== "1") {
    // ROUTE_NAMED (switch on): a gate-dropped coverage-subject row shows ungraded, like a pending Coverage row.
    where.push(`(g.band IS NULL OR g.band != 'covered' OR ${RIVAL_DROPPED})`,
      routeNamedOn(env) ? `(i.coverage_subject = 0 OR i.grade_id IS NOT NULL OR ${RIVAL_DROPPED})` : "(i.coverage_subject = 0 OR i.grade_id IS NOT NULL)",
      `NOT ${RIVAL_ON_COVERAGE}`);
  }
  const minScore = Number(q.get("min_score"));
  const floor = q.get("min_score") !== null && q.get("min_score") !== "" && Number.isFinite(minScore) ? minScore : null;
  if (floor !== null) {
    // For You: the owner's High is in whatever the score or state; Noise is out whatever the score.
    // The lift is added where it can change a card, the floor (it stops at 89, so no pin moves).
    const fy = tuned ? owner.score : SCORE;
    // Owner grades over the budget (noKeep): ownerFloorSql gives the keep statement's floor with the lift written once,
    // so a graded card keeps its lifted score here.
    const placedFy = !lift ? fy : opts.noKeep && ownerOn && tuned
      ? ownerFloorSql(lift, { pipeline: "aux", source: "i.source_key", company: "i.entity_key", score: SCORE, placed: fy, label: "lf.label", ownerScore: "lf.owner_score", placeMin: OWNER_PLACE_MIN })
      : liftSql(lift, { pipeline: "aux", score: fy, label: "lf.label", source: "i.source_key", company: "i.entity_key" });
    where.push(forYou ? `(${owner.high} OR (${placedFy} >= ? AND NOT ${owner.noise}))` : `${SCORE} >= ?`);
    binds.push(floor);
  }
  const state = q.get("state");
  if (state) { where.push("i.state = ?"); binds.push(state); }
  if (q.get("include_skipped") !== "1" && !state) where.push("i.state != 'skipped'");
  else where.push(notTakenBack("i"));
  // Held rows (waiting for the daily grading budget, budget.js) only with include_held=1.
  if (q.get("include_held") !== "1") where.push(`NOT ${HELD_SQL("i.")}`);
  // The card's labels; LABEL_REMOVE: a removed label is skipped (label-live.js), every pass included.
  const removeOn = labelRemoveOn(env);
  const AUX_LABEL_OF = `f.item_id = i.id${andLive(removeOn, "f", "aux")}`;
  if (q.get("unlabeled") === "1" || toLabel) where.push(`NOT EXISTS (SELECT 1 FROM aux_feedback f WHERE ${AUX_LABEL_OF})`);
  // sort=to_label (Z10, lib.js TO_LABEL_ORDER): graded, unlabeled, recent; no paging.
  if (toLabel) {
    where.push("i.state = 'graded'", "g.score IS NOT NULL", "i.nm_first_seen >= ?");
    binds.push(nowIso(Date.now() - TO_LABEL_DAYS * 86_400_000));
  }
  // Wide-net collapse (wide-collapse.js; the portal's Latest only), as /v1/feed: split leaves the low wide-net rows out of
  // the list, low lists only them; row by row, so pages stay full and the cursor works. Every pass keeps it (no bind).
  const wideMode = WIDE_LIST && wideCollapseOn(env) ? wideAsked(q) : null;
  // On the Latest fold, a low card with a copy under it that is not low itself stays (dup-fold.js latestKeepSql).
  const wideKeep = wideMode && latest ? latestKeepSql({ ...latestOpts, x: "i", xg: "g", lowOf: (y, yg) => wideGradeLowSql({ wide: WIDE_LIST, i: y, g: yg }) }) : null;
  const wideLow = wideMode ? wideLowSql({ pipeline: "aux", wide: WIDE_LIST, keep: wideKeep }) : null;
  const notWideLow = wideLow && `NOT ${wideLow}`;
  if (wideMode) where.push(wideMode === "low" ? wideLow : notWideLow);
  // fold=latest: a row that folds under a better copy of its story leaves the list (row by row, so pages stay full).
  const latestCard = latest ? latestCardSql({ ...latestOpts, x: "i", xg: "g" }) : null;
  const baseWhere = latestCard ? [...where, latestCard] : where;
  // wide=split, first page: one more statement, the low rows of the last WIDE_COUNT_HOURS as wide=low lists them (fail-open;
  // the window reads aux_items_seen).
  const wideOut = async () => {
    if (!wideMode) return {};
    if (wideMode === "low" || (Number.isInteger(before) && before !== 0) || only) return { wide: wideMode };
    const sql = wideCountSql({ with: latestCard ? latestWithSql(latestOpts) : "", from: "aux_items i INDEXED BY aux_items_seen LEFT JOIN aux_grades g ON g.id = i.grade_id",
      where: baseWhere.map((w) => (w === notWideLow ? wideLow : w)) });
    const count = wideCountOf(await readRows(env.DB, sql, [...binds, nowIso(Date.now() - WIDE_COUNT_HOURS * 3_600_000)], "aux feed wide count"));
    return { wide: wideMode, ...(count ? { wide_count: count } : {}) };
  };
  const cols = `i.id AS item_id, COALESCE(g.entity, i.entity_name) AS entity, i.entity_key, i.status, i.source_key, i.title, i.url, i.published,
      i.nm_first_seen AS first_seen, i.state, i.skip_reason, i.headline, i.headline_tag, substr(i.excerpt, 1, 420) AS snippet,
      g.id AS grade_id, g.score, CASE WHEN g.band = 'lead' AND i.published IS NULL THEN 'digest' ELSE g.band END AS band, g.band AS stored_band, g.event_type, g.why, g.reads_through, g.confidence, g.read_source, g.flags, g.covered_ticker, g.dup_of,
      g.graded_at, ${PINNED} AS pinned, (i.source_key IN ${DEMOTED_SQL}) AS demoted,
      lf.label AS label, lf.note AS label_note, lf.reason AS my_reason${ownerOn ? ", lf.owner_score AS owner_score" : ""}`;
  const labelJoin = `LEFT JOIN aux_feedback lf ON lf.id = (SELECT MAX(f.id) FROM aux_feedback f WHERE ${AUX_LABEL_OF})`;
  // DUP_FOLD: the guard word of a duplicate (dup-fold.js); in the base select only with include_duplicates=1.
  const guard = fold ? dupGuardSql({ pipeline: "aux", g: "g", d: "i", muted: MUTED_SQL, wide: WIDE_LIST }) : "";
  // fold=latest: the statement starts with the CTEs latestCardSql reads (dup-fold.js latestWithSql).
  const sql = `${latestCard ? latestWithSql(latestOpts) : ""}SELECT ${cols}${fold && withDups ? `, NULLIF(${guard}, '') AS dup_check` : ""}
    FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id
    ${labelJoin}
    ${baseWhere.length ? "WHERE " + baseWhere.join(" AND ") : ""}
    ORDER BY ${toLabel ? TO_LABEL_ORDER : "pinned DESC"}, ${auxOrderSql("i")} LIMIT ?`;
  // Owner grades: a statement (or its guard-rows twin) that could pass D1's size limit is built again without keep
  // (owner-grades.js OWNER_SQL_BUDGET), not left to the plain pass.
  if (keep && overOwnerBudget(sql, guard, guard)) { raiseWarnOnce("aux feed size", new Error("owner keep left out: statement over budget")); return auxFeed(env, url, { ...opts, noKeep: true }); }
  // Fail-open: if the tuned statement throws, answer with today's text (raise_on false); with DUP_FOLD on, first
  // without the fold (raised and lifted cards kept), then today's text. A database without order_rowid yet (dup-fold.js
  // auxPlaceMissing): the same request again without that column.
  let res;
  try { res = await env.DB.prepare(sql).bind(...pinBinds, ...binds, limit).all(); } catch (e) { if (auxPlaceMissing(sql, e)) return auxFeed(env, url, opts); if (!tuned && !lift && !fold && !ownerOn) throw e; raiseWarnOnce("aux feed", e); return auxFeed(env, url, latest ? { ...opts, noLatest: true } : fold ? { ...opts, noFold: true }
    : opts.onlyIds !== undefined ? { plain: true, onlyIds: opts.onlyIds } : { plain: true }); }
  const rows = res.results || [];
  // DUP_FOLD: the duplicates shown on their own, a second fail-open statement outside LIMIT (none for sort=to_label),
  // with the base's filters and paging; their place in the base order needs each row's place (auxOrderKeys, one more read).
  // fold=latest: the duplicates that do not fold under their story's card (dup-fold.js latestRowsSql), same binds.
  // wide=low: no read (a duplicate is never a low wide-net row; its cards stay on Latest). wide=split: the test leaves the
  // read (true of every duplicate; its keep term reads CTEs this statement names after its own).
  let alone = wideMode === "low" ? [] : fold && !withDups && !toLabel ? await readRows(env.DB, latest
    ? latestRowsSql({ ...latestOpts, select: cols, joins: labelJoin, where: where.filter((w) => w !== DUP_HIDE_SQL && w !== notWideLow) })
    : guardRowsSql({ pipeline: "aux", select: cols, shown: "i.grade_id = g.id",
      joins: labelJoin, where: where.filter((w) => w !== DUP_HIDE_SQL), guard }),
  [...pinBinds, ...binds], "aux feed guard rows") : null;
  const order = alone?.length ? await auxOrderKeys(env.DB, [...rows, ...alone].map((r) => r.item_id)) : null;
  // fold=latest: without those rows in place the list would miss a story's card; answer as without the Latest fold.
  if (latest && (!alone || (alone.length && !order))) return auxFeed(env, url, { ...opts, noLatest: true });
  if (!order) alone = null;
  const liftField = liftOn(env);
  for (const r of alone ? [...rows, ...alone] : rows) {
    r.reads_through = parseList(r.reads_through);
    r.flags = parseList(r.flags);
    r.pinned = r.pinned ? 1 : 0;
    r.demoted = r.demoted ? 1 : 0;
    r.my_label = r.label;
    // In For You only because of the owner's High (Z13): the app's "Your pick".
    r.owner_pick = forYou ? ownerPick(r, floor, DEMOTE_POINTS) : 0;
    Object.assign(r, raiseMark(r, { forYou, floor, demotePoints: DEMOTE_POINTS, tuned, ownerScores: ownerOn }));
    // With RAISE_LIFT=on every row says what the lift added (0 when none); unset, no key.
    if (liftField) r.lifted = lift ? cardLift({ pipeline: "aux", label: r.label, score: r.score, source_key: r.source_key, entity_key: r.entity_key }, lift) : 0;
    // The event date, when it is older than news-monitor's first sighting.
    r.event_date = olderEventDate(r.published, r.first_seen);
    // DUP_FOLD: dup_check only where a duplicate has a word.
    if (fold && r.dup_check == null) delete r.dup_check;
  }
  let next = null;
  if (rows.length === limit && !toLabel) {
    const last = rows[rows.length - 1];
    next = last.pinned ? -last.item_id : last.item_id;
  }
  const rm = removeOn ? { label_remove: "on" } : {};
  const lined = (list) => (only ? list : addLines(env, list, "aux")); // CARD_LINES, as /v1/feed
  if (!fold) return json({ items: await lined(rows), next_before_id: next, raise_on: tuned, ...rm, ...await wideOut() });
  // DUP_FOLD: guard rows in the base order (not counted in limit; the cursor is the base rows'), then the fold.
  // dups_alone_cut: the guard-rows read hit its cap with more of them due on this page.
  const merged = alone ? mergeGuardRows(rows, alone, { full: rows.length === limit, key: (r) => order.get(Number(r.item_id)) ?? 0 }) : { items: rows, cut: false };
  const items = merged.items;
  const folds = latest ? await loadLatestFolds(env.DB, "aux", items.map((r) => r.item_id), latestOpts)
    : await loadFolds(env.DB, "aux", items.map((r) => r.item_id), { muted: MUTED_SQL, wide: WIDE_LIST });
  // fold=latest: the rows that left the list are only under their card; without this read, answer as without the Latest fold.
  if (latest && !folds) return auxFeed(env, url, { ...opts, noLatest: true });
  for (const r of items) {
    const dups = foldOf(folds, r.item_id, "aux", { latest });
    if (dups) r.dups = dups;
  }
  return json({ items: await lined(items), next_before_id: next, raise_on: tuned, ...rm, ...(folds?.cut ? { dups_cut: true } : {}), ...(merged.cut ? { dups_alone_cut: true } : {}),
    ...(latest ? { fold: "latest" } : {}), ...await wideOut() });
}

// Records a label against the item's current grade. "Too high" / "too low"
// compare against a score, so they need one.
// who: lib.js whoFor, for the audit row (phase 1).
export async function auxFeedback(env, body, who) {
  const itemId = Number(body?.item_id);
  let label = String(body?.label || "").toLowerCase();
  if (!Number.isInteger(itemId)) return json({ error: "item_id required" }, 400);
  // Owner grades (OWNER_GRADES=on, a body carrying owner_score): the label is the grade's own (owner-grades.js).
  // Off, or a label-only body: owner_score is never read, and everything below is today's.
  const own = ownerGradesOn(env) && hasOwnerScore(body) ? parseOwnerScore(body) : null;
  if (own && !own.ok) return json({ error: own.error }, 400);
  if (own) label = own.label;
  if (!LABELS.includes(label)) return json({ error: `label must be one of ${LABELS.join(", ")}` }, 400);
  const why = labelReason(body);
  if (!why.ok) return json({ error: why.error }, 400);
  const item = await env.DB.prepare("SELECT i.id, i.grade_id, g.score FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id WHERE i.id = ?")
    .bind(itemId).first();
  if (!item) return json({ error: "unknown item" }, 404);
  if ((label === "too_high" || label === "too_low") && item.score == null) {
    return json({ error: `${label} needs a scored grade to compare against` }, 400);
  }
  // Grading direction (owner grades only; owner-grades.js directionLabel): against the item's current grade, read above.
  if (own) label = storedOwnerLabel(own, item.score);
  const note = body?.note ? String(body.note).slice(0, 1000) : null;
  // LABEL_REMOVE: the label in force (a removed label is not the one superseded).
  const prev = await env.DB.prepare(labelRemoveOn(env)
    ? `SELECT f.id, f.label, f.reason FROM aux_feedback f WHERE f.item_id = ?${andLive(true, "f", "aux")} ORDER BY f.id DESC LIMIT 1`
    : "SELECT id, label, reason FROM aux_feedback WHERE item_id = ? ORDER BY id DESC LIMIT 1").bind(itemId).first();
  const now = Date.now();
  const res = own
    ? await env.DB.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, note, reason, created_at, owner_score, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(itemId, item.grade_id ?? null, label, note, why.reason, nowIso(now), own.owner_score, universeOf(who)).run()
    : await env.DB.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, note, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(itemId, item.grade_id ?? null, label, note, why.reason, nowIso()).run();
  await audit(env.DB, who, {
    action: "label", target_kind: "aux_item", target_id: String(itemId),
    before: prev ? { feedback_id: prev.id, label: prev.label, reason: prev.reason } : null,
    after: { feedback_id: res.meta.last_row_id, label, reason: why.reason, grade_id: item.grade_id ?? null, has_note: note != null, ...(own ? { owner_score: own.owner_score } : {}) },
  });
  const out = { ok: true, feedback_id: res.meta.last_row_id, grade_id: item.grade_id ?? null, reason: why.reason };
  // Owner grades: the label stored, then one read after the grade is saved, the lift it moved (null when that read fails).
  if (own) out.label = label;
  if (own) out.lift = await ownerLiftOf(env, "aux", res.meta.last_row_id, { now });
  return json(out);
}

// The aux block of GET /v1/stats. entities: the names graded in the last 30
// days whose cards the feed shows (outside the duplicate and covered bands, a
// gate-dropped rival's covered card included, a rival twin on Coverage not: the app's Names filter),
// counted case-insensitively under the latest grade's spelling.
export async function auxStats(env) {
  const db = env.DB;
  // Phase 0 gates: held rows are counted as state 'held', never as pending (as index.js stats).
  const byState = (await db.prepare(`SELECT CASE WHEN state = 'pending' AND ${HELD_SQL()} THEN 'held' ELSE state END AS state, COUNT(*) AS n
    FROM aux_items GROUP BY 1`).all()).results || [];
  const byBand = (await db.prepare("SELECT g.band, COUNT(*) AS n FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id GROUP BY g.band").all()).results || [];
  const entities = (await db.prepare(
    `WITH names AS (
       SELECT lower(g.entity) AS k, MAX(g.id) AS last_id, COUNT(*) AS n
         FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id
        WHERE g.graded_at >= ? AND ${auxBandShownSql("i", "g.band")}
        GROUP BY lower(g.entity))
     SELECT x.entity AS name, names.n FROM names JOIN aux_grades x ON x.id = names.last_id
      ORDER BY names.n DESC, names.k LIMIT 200`,
  ).bind(nowIso(Date.now() - STATS_ENTITY_DAYS * 86_400_000)).all()).results || [];
  return { rubric_version: AUX_RUBRIC_VERSION, by_state: byState, by_band: byBand, entities, last_ingest_at: await getMeta(db, "aux_last_ingest_at") };
}
