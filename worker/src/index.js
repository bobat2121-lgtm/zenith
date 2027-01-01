// zenith-core — graded research feed for the covered universe, plus auxiliary
// names (every other company or program news-monitor follows; auxiliary.js).
//   cron  : the full tick (every 5 minutes, at :x0 and :x5 UTC): ingest covered-lane items from news-monitor-db,
//           fetch excerpts, then ingest auxiliary items, war.gov digest text (wargov.js), the held-row release
//           (budget.js), the one-time expansion backfill, the stored weekday brief (brief-store.js), the SEC party
//           pass (sec-parties.js) and the later stages below. With the every-minute cron, the other minutes run the
//           minute tick (minute-tick.js; switch MINUTE_TICK off | lite | on, off when unset): ingest, the fresh read
//           (on), aux ingest and the grader fire check; off: nothing
//   grader: POST /v1/queue/claim, POST /v1/grades, GET /v1/rubric[/TICKER|/peers|/aux], GET /v1/labels, GET /v1/recent,
//           POST /v1/aux/claim, POST /v1/aux/grades, GET /v1/aux/recent, GET /v1/aux/labels,
//           POST /v1/headlines/claim, POST /v1/headlines (headline-only pass; headlines.js),
//           POST /v1/lines/claim, POST /v1/lines (the line under a headline; CARD_LINES; card-lines.js)
//           POST /v1/again/claim, POST /v1/again/grades (the second grading without past grades; again-grades.js)
//           POST /v1/last/claim, POST /v1/last/answers (the last check of a run; act-raise.js)
//   app   : GET /v1/feed, POST /v1/feedback, GET /v1/stats, GET /v1/aux/feed, POST /v1/aux/feedback,
//           GET /v1/site-changes, GET /v1/source-health (news-monitor ops signals; source-signals.js)
//   app   : GET /v1/ops, GET|POST /v1/source-prefs, GET /v1/source-yield, GET /v1/left-out, POST /v1/left-out/grade
//           (grader health and source tuning; tuning.js)
//   app   : GET /v1/expansion/candidates, POST /v1/expansion/decide, POST /v1/expansion/compiled
//           (the source-expansion approve queue; expansion.js)
//   app   : GET /v1/brief, GET /v1/calendar (the brief as data and the calendar; brief.js, calendar.js),
//           GET /v1/news-ops (news-monitor alerts and the managed lane; source-signals.js),
//           GET /v1/recall (the recall scoreboard, counts only; recall.js)
//   app   : GET /v1/company?ticker= (one covered name's Company page as data; company.js)
//   app   : GET /v1/registry (the phase 4 registry: version, counts, parity, tag cursors; registry.js)
//   app   : GET /v1/entity?key=&days= (items tagged with one entity, plain-text titles; registry.js)
//   registry: GET /v1/registry/copy (the read-only copy news-monitor pulls; REGISTRY_TOKEN or admin; registry.js)
//   admin : POST /v1/admin/registry (registry sync, dry run and edits; registry-admin.js)
//   app   : GET /v1/recs (app, admin: the recommendations list; RECS=on, else 409; recommend.js)
//   admin : POST /v1/admin/recs/sec-seed (admin: queue SEC accessions; RECS=on, else 409; rec-sec-seed.js)
//   admin : POST /v1/admin/recs/probe (admin: probe one feed; RECS=on, else 409; rec-probes.js)
//   app   : POST /v1/recs/decide (app, admin: approve, apply, snooze, reopen, set_website, reject on open/snoozed; additive registry writes only; RECS=on, else 409; rec-decide.js)
//   app   : GET /v1/scale (the 1-100 grade scale; no read), GET /v1/tune/state (owner grades and the lift; OWNER_GRADES=on, else 409; owner-grades.js)
//   admin : POST /v1/admin/ingest, /v1/admin/enrich, /v1/admin/requeue, /v1/admin/aux-ingest (and grade without a claim),
//           POST /v1/admin/bill-lines (one pass of the bill autonomy lines; bill-lines.js),
//           POST /v1/admin/recall (loads the recall events; recall.js),
//           POST /v1/admin/requeue {mode: "rescue"} (skipped rows back as held rows; budget.js; not before 2026-11-29, dry_run first),
//           POST /v1/admin/requeue {mode: "story_release"} (story_dup copies back as held rows; budget.js; dry_run first),
//           POST /v1/admin/requeue {mode: "reroute_named"} (Coverage rows naming no covered company move to Auxiliary with their
//           grade carried; reroute-named.js; dry_run by default, live only with ROUTE_NAMED=on),
//           POST /v1/admin/story-backfill (story keys for the last 14 days' live rows; story.js; run once after the deploy)
//   budget: rows the arrival gate holds are released by the cron under a daily grading budget,
//           20 a UTC day, 5 per source, queue guard 60 (budget.js)
//   dedup : exact-key story copies are stored skipped 'story_dup' at ingest (story.js; secret STORY_DEDUP=off
//           holds nothing); once a UTC day the 00:00 tick promotes orphaned copies (budget.js storyOrphans)
//   replay: the golden-set replay (replay.js; phase 2): grader POST /v1/replay/claim, POST /v1/replay/grades
//           (after a run's live passes, REPLAY_TAIL; own caps REPLAY_DAILY 20 and REPLAY_WEEKLY 100 until one run
//           is measured, then raised by secret (planned 400 and 2800), batch REPLAY_BATCH 20;
//           several tests at once, each with its own item copy, REPLAY_MANY and migration 0056; never a live grade);
//           app GET /v1/replay (counts and a verdict); admin POST /v1/admin/replay {action: arm|abort},
//           POST /v1/admin/golden (the golden set; expectations live only in zenith-db)
//   packs : sealed rubric copies (packs.js; migrations 0054, 0055; REPLAY_PACKS, on unless "off"): grader
//           GET /v1/replay/pack?version= (one verified copy for the CLI); admin GET /v1/admin/packs (the list),
//           POST /v1/admin/packs (store a branch copy, or {store: "bundle"} the deployed bundle)
//   compare: automatic old-versus-new checks, per-item noise, the daily sentinel, the 48/72-hour watches (compare.js;
//           migration 0057; COMPARE_CHECKS off|dry|on, COMPARE_SENTINEL, COMPARE_WATCH, all off by default): admin
//           GET /v1/compare, POST /v1/admin/compare {action: noise|check|watch|abort}; the cron step after the answer key
//   portal: /p/* (the phone and desktop portal behind its own sign-in gate) and /s/* (its public
//           manifest and icons; no data); portal.js. /p never reaches the bearer-token roles below
//   ledger: fail-open records of every claim, grade and grader read (ledger.js; migration 0030);
//           no response changes
//   earnings: GET|POST /v1/admin/earnings (admin: the earnings watch list and stage controls; earnings-admin.js), the
//           last cron stage (earnings-tick.js) and earnings entries on GET /v1/calendar for the app and admin roles
//           (earnings-calendar.js; never for the grader); switch EARNINGS off | detect | summarize, off when unset
//   earnings: POST /v1/earnings/claim, POST /v1/earnings/summary (the earnings routine's token EARNINGS_TOKEN, or admin:
//           an event's texts under a lease, and a verified summary; summarize only, else 409), GET /v1/earnings (app,
//           admin: events and their cards, never a text body; view=tile; 409 while off) (earnings-api.js)
//   earnings: POST /v1/earnings/action (app, admin: paste a URL, mark a summary wrong, regenerate, set the call time;
//           409 while off) (earnings-actions.js)
//   grader fast lane: the last cron stage starts the grader routine early when priority rows wait (grader-fire.js;
//           switch GRADER_FIRE off | dry | on, off when unset; secrets GRADER_FIRE_URL, GRADER_FIRE_TOKEN); while on,
//           GET /v1/ops carries grader_fire. With MINUTE_TICK on or lite it also runs on every minute tick, a slot
//           fires about a minute after its arrival, and only rows the claim can hand out with their text count
import COVERED from "./covered.json";
import { RUBRIC_VERSION, CORE, COMPANIES, PEERS, AUX_RUBRIC, AUX_RUBRIC_VERSION, INDUSTRY } from "./rubric.generated.js";
import { ingest } from "./ingest.js";
import { ingestAux, auxClaim, submitAuxGrades, auxRecent, auxLabels, auxFeed, auxFeedback, auxStats, auxAgainItems, auxAgainCheck } from "./auxiliary.js";
import { enrich, enrichFresh, refreshSecExcerpts } from "./excerpt.js";
import { avFloorDue, avMissingGrades } from "./av-report.js"; // the floor a state vehicle authorization report is held to
import { json, roleFor, nowIso, universeSql, normalizeGrade, parseItemRef, chunk, parseFloors, sightingAgeDays, olderEventDate, labelReason, ownerRank, ownerPick, TO_LABEL_DAYS, TO_LABEL_ORDER, LABELS, MAX_CLAIM, LEASE_MINUTES, MAX_ATTEMPTS, HELD_SQL, onlyIdsJson } from "./lib.js";
// Phase 1: the audit log (migration 0017): who did what, for every human or token action that changes state.
import { audit, whoFor, universeOf, routeNamedOn, movedOffSql, notTakenBack, bandFor } from "./lib.js";
import { namedTickers, nameText } from "./own-names.js"; // ROUTE_NAMED: the #T check
import { rerouteNamed } from "./reroute-named.js"; // ROUTE_NAMED: POST /v1/admin/requeue {mode: "reroute_named"}
// Phase 0 gates: the daily grading budget (held rows) and the admin rescue.
import { releaseHeld, rescueSkipped } from "./budget.js";
// Phase 2: exact-key story dedup (story.js): the key backfill, orphaned copies and the copies' rollback.
import { freeCopies, storyOrphans, storyRelease, isStoryOrphanTick } from "./budget.js";
import { storyBackfill } from "./story.js";
import { isOfficialRecord, tagLastSql, tagLastProbe, wideNetListSql, recordCounterpartyKeys, coverageProgramKeys } from "./records.js";
import { enrichAuxWargov } from "./wargov.js";
import { enrichAuxText } from "./aux-text.js";
import { markNoOpen } from "./no-open.js"; // pages a private copy never opens; the main Zenith has none
import { deliveryTick } from "./delivery.js";
import { isReportCron, runReportSlots, briefRoute, calendarRoute, calibrationRoute } from "./brief.js";
import { mobile } from "./mobile.js";
import { siteChanges, sourceHealth } from "./source-signals.js";
import { outageListTick, outagesRoute } from "./outage-list.js"; // OUTAGE_LIST: the news sources that are out, and the list saved once a day
import { headlineClaim, submitHeadlines } from "./headlines.js";
import { claimLines, submitLines, linesCounts } from "./card-lines.js";
import { lastClaim, lastAnswers } from "./act-raise.js";
import { expansionCandidates, expansionDecide, expansionCompiled, expansionBackfill, upsertAfterGrades, relationSightings } from "./expansion.js";
import { secParties } from "./sec-parties.js";
import { billLinesPass, HOLD_MINUTES, blockText, parseStored } from "./bill-lines.js";
// Phase 2: the coverage claimable predicate (claimable.js), shared with the golden-set replay.
import { coverageClaimableSql } from "./claimable.js";
// INTAKE_DEFAULTS, COVERAGE_DRAIN: the no-ceiling budget values and the oldest-first claim drain (intake-gates.js).
import { gateEnv, coverageDrain, drainCompare, DRAIN_ORDER } from "./intake-gates.js";
// TRIAGE: the ranked Left out (left-out-rank.js) and the intake cron stages (intake-stages.js).
import { leftOutRanked } from "./left-out-rank.js";
import { intakeStages } from "./intake-stages.js";
// Grade ledger (migration 0030; ledger.js): what a claim served and what a submit stored, written after the response.
import { ledgerClaim, ledgerSubmit, ledgerSubmitFailed, ledgerRead } from "./ledger.js";
import { ledgerAdmin } from "./ledger-admin.js";
import { isLedgerTick, ledgerTick, ledgerRoute } from "./ledger-checks.js";
import { ops, getSourcePrefs, postSourcePrefs, sourceYield, leftOut, leftOutGrade, MUTED_SQL, DEMOTED_SQL, DEMOTE_POINTS } from "./tuning.js";
// Zenith show (phase 0)
import { newsOps } from "./source-signals.js";
import { recallRoute, recallLoad } from "./recall.js";
// Grade ledger lane C: a raise (High, Medium, Too low) moves its own card in For You (raise.js).
import { raiseOn, raiseRank, raiseMark, raiseWarnOnce, OWNER_PLACE_MIN } from "./raise.js";
import { nearMissRoute } from "./near-miss.js"; // Grade ledger GL-C3: the near-miss shelf
import { liftOn, loadLift, liftSql, cardLift, liftPreview } from "./lift.js"; // Grade ledger GL-C5: the gentle lift (RAISE_LIFT=on only)
// DUP_FOLD: duplicates under their original in the feeds (dup-fold.js; on unless "off").
import { dupGuardSql, guardRowsSql, readRows, mergeGuardRows, loadFolds, foldOf, DUP_HIDE_SQL, latestAsked, latestCardSql, latestRowsSql, latestWithSql, loadLatestFolds, latestKeepSql } from "./dup-fold.js";
import { dupFoldOn, segmentFilterOn, wideCollapseOn } from "./view-switches.js";
import { addLines, addBriefLines } from "./current-lines.js"; // CARD_LINES: the line under a card's headline
// Latest's wide-net collapse (wide-collapse.js): the portal's Latest asks wide=split or wide=low.
import { wideAsked, wideLowSql, wideGradeLowSql, wideCountSql, wideCountOf, WIDE_COUNT_HOURS } from "./wide-collapse.js";
// The segment filter (segments.js): GET /v1/feed?segment=physical_ai|ai_apps narrows the feed to that segment.
import { parseSegment, segmentTickers, segmentShownGradeSql, ALL as SEGMENT_ALL } from "./segments.js";
// Program news (program-news.js): "#T" grades for a coverage_program row's affects, and its best grade as its primary.
import { programAffects, programRepointStatement, programRecentSql, programRecentTickers } from "./program-news.js";
// Phase 2: the golden-set replay harness (migration 0018).
import { replayClaim, replaySubmit, replayRoute, adminReplay, goldenLoad } from "./replay.js";
import { RUBRIC_ROUTES, noRubric } from "./rubric-ready.js"; // a bundle without a rubric refuses to grade
import { packRoute, packsList, packsUpload } from "./packs.js"; // Evaluation redesign step 2: sealed rubric copies
// Phase 2: the read-time rarity class (rarity.js); nothing is stored.
import { rareRoute } from "./rarity.js";
// Phase 3 Part E: the stored weekday brief (migration 0022, brief_days).
import { briefStoreTick } from "./brief-store.js";
// Phone alerts (web push, migrations 0024 and 0058), shipped off: the stage returns "off" with no D1 call.
import { pushTick, pushReady } from "./push.js";
import { opsBeat } from "./ops-health.js";
import { opsWatchdog } from "./ops-alert.js";
import { PUSH_GRADED_BUDGET_MS, PUSH_GRADED_SENDS, PUSH_ARRIVALS_BUDGET_MS, PUSH_ARRIVALS_SENDS } from "./push-rules.js";
import { pushOn } from "./push-routes.js";
// Phase 3: the portal (portal.js): /p/* behind its own gate, /s/* public install files.
import { portal } from "./portal.js";
import { copyId } from "./copy-guard.js"; // which private copy this Worker is; null: the main Zenith
import { claimLastKeys, isClaimLast, loadAddedForPage, onList } from "./source-lists.js"; // the sources a private copy added by itself
import { compareWithFeed, undatedBack } from "./added-upkeep.js";
import { idleState, setupState } from "./copy-setup.js";
import { graderSilentOn, graderSilentTick, silentNotice } from "./grader-silent.js";
import { feedPull } from "./feed-pull.js"; // FEED_PULL, a private copy only: its news arrives just before ingest reads it; on the main Worker nothing
import { publicPortalAnswer } from "./portal-gate.js"; // PORTAL_PUBLIC: the portal on this Worker's own address (on | redirect | off)
import { linkText } from "./portal-feed.js"; // the app's link text, for holding_title
import { holdingTitle } from "./holdings.js"; // the display-time holding label
import { searchRoute } from "./search.js";
// A covered peer's read-through on /v1/feed (relations.js readThrough).
import { loadRelations } from "./relations.js";
// Phase 3 Part B: the Company page's data (company.js; reads news-monitor-db, SELECT only).
import { companyRoute } from "./company.js";
import { withBanner } from "./ground-switch.js"; // Grounding switches: the claim banner, only when a part is in force
import { groundReplayClaim, groundReplayAfter, replayGroundRoute } from "./ground-replay.js"; // GROUND_REPLAY: the grounding arm of a replay claim and submit, and its admin report
// Grade ledger (GL-B2): the item record, every grade and label of one news row (item-record.js; SELECT only).
import { itemRoute } from "./item-record.js";
import { raiseExamplesTick, raiseExamplesRoute, attachRaises } from "./raise-examples.js"; // RAISE_EXAMPLES: owner raises kept as standing examples
// Grade ledger (GL-B3): the archive, every grade with no time window (archive.js; SELECT only).
import { archiveRoute } from "./archive.js";
import { gradeChecks, gradeChecksAdmin } from "./grade-checks.js"; // Grade checks: the shadow checker after each grade submit (GRADE_CHECKS) and the admin backfill
// Document store (DOC_STORE): the admin metadata route and the text stages at the end of the cron tick.
import { docRoute } from "./doc-store.js";
import { textStages } from "./text-stages.js";
import { trustRoute } from "./trust-texts.js"; // Trust texts: one grade's texts for the quote checker; the admin route shows metadata only
import { attachCut, cutOn } from "./cut-line.js"; // CLAIM_CUT: the cut object on claimed items (numbers only)
import { moreRoute } from "./more-route.js"; // MORE_READS: windows of a claimed item's stored document, recorded before sent
import { goldenDocsRoute } from "./golden-docs.js"; // Golden documents: stored documents of golden items for a grounding replay (admin capture)
import { bindRegistry, registryRoute, entityRoute, registryCopyRoute } from "./registry.js"; // Phase 4 registry (registry.js), read-only routes
import { registryAdmin } from "./registry-admin.js"; // Phase 4 registry writes (admin)
import { entityTagTick } from "./tagger.js"; // Phase 4 entity tags (dark: ENTITY_TAGS=on)
import { recommendTick, recsRoute } from "./recommend.js"; // Phase 4 recommendations (dark: RECS=on)
import { recSecSeedRoute } from "./rec-sec-seed.js"; // Phase 4 SEC seed (admin; dark: RECS=on)
import { recProbeRoute } from "./rec-probes.js"; // Phase 4 feed probes (admin; dark: RECS=on)
import { recsOff } from "./rec-meta.js"; // Phase 4 recommendations switch (409 when RECS is not on)
import { recDecide, recsOn } from "./rec-decide.js"; // Phase 4 recommendation decisions and the portal panel switch (dark: RECS=on)
import { earningsTick } from "./earnings-tick.js"; // EARNINGS: the earnings cron stage (dark unless EARNINGS is detect or summarize)
import { earningsAdmin, earningsAdminRoute } from "./earnings-admin.js"; // EARNINGS: the admin watch list and stage controls
import { earningsCalendar } from "./earnings-calendar.js"; // EARNINGS: expected and released earnings events on GET /v1/calendar (app and admin roles)
import { earningsOn } from "./earnings-mode.js";
import { earningsClaim, earningsSummary, earningsRoute } from "./earnings-api.js"; // EARNINGS: the routine's claim and summary routes, the read route
import { earningsActionRoute, earningsAction } from "./earnings-actions.js"; // EARNINGS: the owner's actions on an event (also the portal's)
import { pushMoved } from "./push-moved.js"; // PORTAL_PUBLIC: end the old address's Lead alert subscriptions after the move (admin)
import { portalCodeRoute } from "./portal-codes.js"; // One-time sign-in codes of an analyst's copy (admin)
import { logoAdmin } from "./logo-admin.js"; // Eclipse: approve a portal logo (admin); the portal reads them (portal-logo.js)
import { compareTick, compareRoute, compareAdmin } from "./compare.js"; // Evaluation step 4: automatic checks, noise, sentinel, watches (off unless COMPARE_CHECKS / COMPARE_SENTINEL / COMPARE_WATCH)
import { answerKeyTick, isAnswerKeyTick } from "./answer-key.js"; // the owner's answer key, record only (never read by a grader route)
import { buildHonestCalibration } from "./owner-monitor.js"; // the honest calibration for the app and admin (GET /v1/calibration)
import { lessonArm, lessonsBlock, logArm, numberedOf } from "./owner-number.js"; // OWNER_NUMBER: the owner's number on the grader's lessons (off: today's label routes)
import { graderFireTick } from "./grader-fire.js"; // GRADER_FIRE: the grader fast lane, last cron stage (off unless GRADER_FIRE is on or dry)
import { minuteMode, tickKind, minuteTick, underLease, callHook, LEASE_KEYS } from "./minute-tick.js"; // MINUTE_TICK: the every-minute pickup
import { labelRemoveOn, andLive, inForceIds } from "./label-live.js"; // LABEL_REMOVE (on unless "off"): readers skip a removed label
import { askPage, askRoute } from "./ask.js"; // ASK: the Ask tab's page (/p/ask) and GET /v1/ask
import { askForm, askTick } from "./ask-send.js"; // ASK: POST /p/api/ask, and the tick that finishes a read
import { askChange } from "./ask-change.js"; // ASK: POST /p/api/ask/change
import { findTick } from "./ask-extend.js"; // ASK_EXTEND: the search for places with news like a sent article
import { askAnswer, askTake, askTry } from "./ask-pick.js"; // ASK_EXTEND: the grading session picks where to find more
import { pickTick } from "./ask-apply.js"; // ASK_EXTEND: what was picked is switched on
import { lockRefusal } from "./ask-lock.js"; // ASK_LOCK: no grading call while a session picks (off by default)
import { fileGrades } from "./ask-file.js"; // ASK_EXAMPLES: the analyst's grade on a sent article, filed as a correction
import { withExamples } from "./ask-examples.js"; // ASK_EXAMPLES: examples and rules in the label routes
import { pastGradesOn, attachPastGrades, servedOf, lockRaw, checkLocked, flagLock, againRow, emptyLabels, MISSING_NUMBER } from "./past-grades.js"; // PAST_GRADES: learning from all past grades
import { againClaim, againSubmit } from "./again-grades.js"; // PAST_GRADES: the second grading without them
import { auxDropped } from "./aux-route.js";
import { removeLabel } from "./label-remove.js"; // LABEL_REMOVE: POST /v1/feedback/remove, /v1/aux/feedback/remove
import { ownerGradesOn, hasOwnerScore, parseOwnerScore, storedOwnerLabel, ownerLiftOf, scaleRoute, tuneStateRoute, overOwnerBudget, ownerFloorSql } from "./owner-grades.js"; // Owner grades 1-100, upward only (dark: OWNER_GRADES=on)

// Exported for the /v1 auth walk (test/v1-auth-walk.test.js); no behaviour change.
export const ALLOW = {
  "POST /v1/queue/claim": ["grader", "admin"],
  "POST /v1/grades": ["grader", "admin"],
  "GET /v1/labels": ["grader", "admin"],
  "GET /v1/recent": ["grader", "admin"],
  "GET /v1/rubric": ["grader", "admin"],
  "GET /v1/feed": ["app", "admin"],
  "POST /v1/feedback": ["app", "admin"],
  "POST /v1/feedback/remove": ["app", "admin"], // LABEL_REMOVE (label-remove.js)
  "GET /v1/stats": ["grader", "app", "admin"],
  "GET /v1/brief": ["app", "admin"],
  "GET /v1/calendar": ["grader", "app", "admin"],
  "GET /v1/calibration": ["grader", "app", "admin"],
  "GET /v1/company": ["app", "admin"],
  "GET /v1/registry": ["app", "admin"],
  "GET /v1/entity": ["app", "admin"],
  "GET /v1/registry/copy": ["registry", "admin"],
  "POST /v1/admin/registry": ["admin"],
  "POST /v1/admin/ingest": ["admin"],
  "POST /v1/admin/enrich": ["admin"],
  "POST /v1/admin/requeue": ["admin"],
  "POST /v1/admin/bill-lines": ["admin"],
  // Phase 2: story keys for the live rows of the last 14 days (story.js).
  "POST /v1/admin/story-backfill": ["admin"],
  // Auxiliary names (GET /v1/rubric/aux is under GET /v1/rubric).
  "POST /v1/aux/claim": ["grader", "admin"],
  "POST /v1/aux/grades": ["grader", "admin"],
  "GET /v1/aux/recent": ["grader", "admin"],
  "GET /v1/aux/labels": ["grader", "admin"],
  "GET /v1/aux/feed": ["app", "admin"],
  "POST /v1/aux/feedback": ["app", "admin"],
  "POST /v1/aux/feedback/remove": ["app", "admin"], // LABEL_REMOVE (label-remove.js)
  "POST /v1/admin/aux-ingest": ["admin"],
  // Coverage-page signals read from news-monitor-db (SELECT only).
  "GET /v1/site-changes": ["app", "admin"],
  "GET /v1/source-health": ["app", "admin"],
  "GET /v1/outages": ["app", "admin"],              // OUTAGE_LIST: the sources that are out now, and the lists saved at 17:00 New York time; 409 while off (outage-list.js)
  // Headline-only pass for graded items without a headline (headlines.js).
  "POST /v1/headlines/claim": ["grader", "admin"],
  "POST /v1/headlines": ["grader", "admin"],
  // The line under a card's headline (card-lines.js): CARD_LINES off | write | on; off reads and writes nothing.
  "POST /v1/lines/claim": ["grader", "admin"],
  "POST /v1/lines": ["grader", "admin"],
  "GET /v1/admin/lines": ["admin"], // counts only
  // PAST_GRADES: grades given at 40-59 with past grades in play, graded once more without them (again-grades.js).
  "POST /v1/again/claim": ["grader", "admin"],
  "POST /v1/again/grades": ["grader", "admin"],
  // The last check of a run (act-raise.js; ACT_RAISE).
  "POST /v1/last/claim": ["grader", "admin"],
  "POST /v1/last/answers": ["grader", "admin"],
  // Grader health and source tuning for the app's Tuning page (tuning.js).
  "GET /v1/ops": ["app", "admin"],
  "GET /v1/source-prefs": ["app", "admin"],
  "POST /v1/source-prefs": ["app", "admin"],
  "GET /v1/source-yield": ["app", "admin"],
  "GET /v1/left-out": ["app", "admin"],
  "POST /v1/left-out/grade": ["app", "admin"],
  "GET /v1/near-miss": ["app", "admin"], // Grade ledger GL-C3: unlabelled cards just below the line (near-miss.js)
  "GET /v1/admin/lift-preview": ["admin"], // Grade ledger GL-C5: what the lift would move (lift.js), read-only
  "GET /v1/scale": ["app", "admin"],
  "GET /v1/tune/state": ["app", "admin"],
  // Source-expansion approve queue for the Tuning page (expansion.js).
  "GET /v1/expansion/candidates": ["app", "admin"],
  "POST /v1/expansion/decide": ["app", "admin"],
  "POST /v1/expansion/compiled": ["app", "admin"],
  "GET /v1/recs": ["app", "admin"],
  "POST /v1/admin/recs/sec-seed": ["admin"],
  "POST /v1/admin/recs/probe": ["admin"],
  "POST /v1/recs/decide": ["app", "admin"],
  // Zenith show (phase 0): the Coverage page's ops strip (news-monitor-db, SELECT only).
  "GET /v1/news-ops": ["app", "admin"],
  // Zenith show (phase 0): the recall scoreboard (recall.js); the event list is loaded by admin only.
  "GET /v1/recall": ["app", "admin"],
  "POST /v1/admin/recall": ["admin"],
  // Grade ledger: backfills and the daily checks (ledger-admin.js).
  "POST /v1/admin/ledger": ["admin"],
  "GET /v1/ledger": ["app", "admin"],
  // Phase 2: the golden-set replay (replay.js). The grader claims and grades frozen
  // test items after a run's live passes (REPLAY_TAIL); the app sees counts and a verdict only.
  "POST /v1/replay/claim": ["grader", "admin"],
  "POST /v1/replay/grades": ["grader", "admin"],
  "GET /v1/replay": ["app", "admin"],
  "POST /v1/admin/replay": ["admin"],
  "POST /v1/admin/golden": ["admin"],
  "GET /v1/replay/pack": ["grader", "admin"], // sealed rubric copies (packs.js): one verified copy for the CLI
  "GET /v1/admin/packs": ["admin"],
  "GET /v1/compare": ["admin"], // automatic checks (compare.js): checks, noise, watches, alerts; codes and counts only
  "POST /v1/admin/compare": ["admin"], // automatic checks: {action: noise | check | watch | abort}
  "POST /v1/admin/packs": ["admin"],
  "GET /v1/admin/replay-ground": ["admin"], // GROUND_REPLAY: one replay's grounding arm and counts, never a text (ground-replay.js)
  // Phase 2: rare finds (register and original rows at or above a score floor; rarity.js).
  "GET /v1/rare": ["app", "admin"],
  "GET /v1/search": ["admin"],
  // Grade ledger (GL-B2): the item record (item-record.js), read-only.
  "GET /v1/item": ["app", "admin"],
  "GET /v1/admin/raise-examples": ["admin"], // RAISE_EXAMPLES: raises in force and kept, counts only (raise-examples.js)
  // Grade ledger (GL-B3): the archive (archive.js), read-only.
  "GET /v1/archive": ["app", "admin"],
  "POST /v1/admin/grade-checks": ["admin"], // Grade checks: auto checks over past grades, dry unless dry_run is false; 409 while GRADE_CHECKS is off (grade-checks.js)
  "GET /v1/admin/doc": ["admin"], // Document store (DOC_STORE): a stored document's metadata, never its text (doc-store.js)
  "GET /v1/admin/trust": ["admin"], // Trust texts: one grade's text classes, counts and short hashes, never a text (trust-texts.js)
  "POST /v1/more": ["grader", "admin"], // the more route (MORE_READS): windows of a claimed item's stored document
  "POST /v1/admin/golden-docs": ["admin"], // Golden documents: capture for a grounding replay; 409 while a replay armed before item copies (0056) runs (golden-docs.js)
  "GET /v1/admin/earnings": ["admin"],              // EARNINGS: watch list, hosts, candidates, events (earnings-admin.js; works with EARNINGS off)
  "POST /v1/admin/earnings": ["admin"],             // EARNINGS: watch seed/upsert, host resume, rescan, probe, tick (earnings-admin.js)
  "POST /v1/earnings/claim": ["earnings", "admin"], // EARNINGS: an event's texts under a 30-minute lease (earnings-api.js; the only route that returns a text)
  "POST /v1/earnings/summary": ["earnings", "admin"], // EARNINGS: a summary, re-verified; one append-only version (earnings-api.js)
  "GET /v1/earnings": ["app", "admin"],             // EARNINGS: events and their cards, text metadata only, and the tile (earnings-api.js)
  "POST /v1/earnings/action": ["app", "admin"],     // EARNINGS: paste_url, mark_wrong, regenerate, set_call_time (earnings-actions.js)
  "POST /v1/admin/push-moved": ["admin"],          // PORTAL_PUBLIC: revoke old-address push subscriptions (push-moved.js; 409 while PORTAL_PUBLIC is on)
  "POST /v1/admin/portal-code": ["admin"],         // One-time sign-in codes of an analyst's copy; 404 on any other Worker (portal-codes.js)
  "POST /v1/admin/logo": ["admin"],                 // Eclipse: approve one portal logo (logo-admin.js; table logos, migration 0047)
  "GET /v1/ask": ["app", "admin"],                  // ASK: the Ask tab's requests changed since a time, with their events; 404 while off (ask.js)
  "POST /v1/ask/take": ["grader"],                  // ASK: requests for the grading session to pick a place for, under a lease; empty unless ASK_EXTEND is on (ask-pick.js)
  "POST /v1/ask/try": ["grader"],                   // ASK: one numbered link of the sent page, read as a place
  "POST /v1/ask/answer": ["grader"],                // ASK: the pick, checked by code
};

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

// core.md section 6, read from the bundled rubric: the floors normalizeGrade enforces.
const FLOORS = parseFloors(CORE);

const ITEM_COLS = `i.id AS item_id, i.ticker, i.source_key, i.title, i.url, i.published, i.category,
  i.nm_first_seen AS first_seen, i.nm_notified, i.state, i.skip_reason, i.attempts, i.role, i.affects`;

// Phase 5 (wide net): claimable rows of wide-net sources (records.js
// isWideNetSource, keyed on the catalog flags) are claimed after every other
// claimable row. The probe runs first, with the claim's own predicate and
// cutoffs; only when it finds such a row does the claim's ORDER BY gain the
// leading key, so a queue with none claims with today's exact text. The probe
// seeks idx_items_source (source_key, state) with a redundant state IN, so it
// never reads every stored wide-net row (INDEXED BY: the claim's OR would
// otherwise send the planner to the state indexes; without the index the probe
// fails, reads as no row, and the claim keeps today's text). null: no wide-net
// key in the catalog, no probe.
// The news sites a private copy added by itself (source-lists.js) are claimed last too.
const claimLast = onList(() => {
  const keys = claimLastKeys(), last = tagLastSql("source_key", keys);
  return { last, probe: last && `SELECT 1 AS x FROM items INDEXED BY idx_items_source WHERE source_key IN ${wideNetListSql(keys)} AND state IN ('pending','claimed')
                      AND ${coverageClaimableSql("?1", "?2")} LIMIT 1` };
});
// The wide-net keys as an SQL list (the probe; the duplicate guard of the feeds, the item record and portal Today,
// dup-fold.js target_wide; the near-miss shelf and Next up leave them out); null for none.
const WIDE_LIST = wideNetListSql();
// The counterparty record keys: on Latest's one card per story a record ranks with the company's own lane (dup-fold.js tier).
const recordKeys = onList(() => recordCounterpartyKeys());

async function claim(env, body) {
  const limit = Math.max(1, Math.min(MAX_CLAIM, Number(body?.limit) || 30));
  const runId = String(body?.run_id || crypto.randomUUID()).slice(0, 80);
  const now = nowIso();
  const until = nowIso(Date.now() + LEASE_MINUTES * 60_000);
  const claimId = crypto.randomUUID();
  // Items that failed grading repeatedly stop cycling through the queue.
  await env.DB.prepare("UPDATE items SET state='skipped', skip_reason='grading_failed' WHERE state IN ('pending','claimed') AND attempts >= ? AND (claimed_until IS NULL OR claimed_until < ?)")
    .bind(MAX_ATTEMPTS, now).run();
  // One statement, so concurrent claims can never share items or reopen a
  // graded one: the outer WHERE re-checks state. Items whose excerpt attempt
  // has finished come first, then newest first. A bill item waits while its
  // autonomy lines are being read, at most HOLD_MINUTES after ingest (bill-lines.js).
  // Phase 0 gates: a held row (admitted, not yet released by budget.js) is never claimed.
  // Phase 2: the predicate lives in claimable.js (string-identical), shared with the replay's live check.
  // COVERAGE_DRAIN=on only: with a backlog (rows first seen before the cutoff) those come first, oldest first; else the same text.
  const drain = await coverageDrain(env, env.DB, now);
  const holdCutoff = nowIso(Date.now() - HOLD_MINUTES * 60_000);
  // Phase 5 (wide net): wide-net rows last, only when one is claimable.
  const { last, probe } = claimLast();
  const tagLast = await tagLastProbe(env.DB, probe, [now, holdCutoff]);
  await env.DB.prepare(
    `UPDATE items SET state='claimed', claim_id=?1, claimed_until=?2, attempts=attempts+1
      WHERE id IN (SELECT id FROM items WHERE ${coverageClaimableSql("?3", "?5")}
                    ORDER BY ${tagLast ? `${last}, ` : ""}${drain.backlog ? DRAIN_ORDER : "(excerpt_status IS NULL), nm_first_seen DESC, id DESC"} LIMIT ?4)
        AND (state='pending' OR (state='claimed' AND claimed_until < ?3))`,
  ).bind(claimId, until, now, limit, holdCutoff, ...(drain.backlog ? [drain.cutoff] : [])).run();
  // ROUTE_NAMED (switch on): the covered tickers the item names (NAMED line) and how; off, today's text.
  const named = routeNamedOn(env);
  let items = (await env.DB.prepare(
    `SELECT ${ITEM_COLS}, i.excerpt, i.excerpt_status, i.bill_lines, i.admit${named ? ", i.named, i.named_via" : ""} FROM items i WHERE i.claim_id = ? ORDER BY i.nm_first_seen DESC`,
  ).bind(claimId).all()).results || [];
  // Phase 2 (claim text budget): with max_chars, keep items in the claim's own
  // order while their excerpts (+200 a frame) fit, always at least one; the rest
  // go back to the queue with the attempt refunded. Works on the rows already
  // loaded, so it adds no read. No max_chars: no trim (an older CLI).
  const rawMax = Math.trunc(Number(body?.max_chars));
  const maxChars = Number.isFinite(rawMax) && rawMax > 0 ? Math.max(5_000, Math.min(200_000, rawMax)) : 0;
  let trimmed = 0;
  if (maxChars && items.length > 1) {
    const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
    const base = drain.backlog ? drainCompare(drain.cutoff) : (a, b) => (a.excerpt_status == null) - (b.excerpt_status == null)
      || desc(a.first_seen ?? "", b.first_seen ?? "") || Number(b.item_id) - Number(a.item_id);
    // Phase 5 (wide net): the claim's own order, wide-net rows last when the probe found one.
    const order = [...items].sort(tagLast ? (a, b) => isClaimLast(a.source_key) - isClaimLast(b.source_key) || base(a, b) : base);
    const keep = new Set();
    let used = 0;
    for (const it of order) {
      const cost = String(it.excerpt ?? "").length + 200;
      if (keep.size && used + cost > maxChars) break;
      keep.add(it.item_id);
      used += cost;
    }
    const left = items.filter((it) => !keep.has(it.item_id)).map((it) => it.item_id);
    for (const part of chunk(left)) {
      await env.DB.prepare(
        `UPDATE items SET state='pending', claim_id=NULL, claimed_until=NULL, attempts=MAX(attempts-1,0)
          WHERE claim_id = ?1 AND id IN (${part.map((_, k) => `?${k + 2}`).join(",")})`,
      ).bind(claimId, ...part).run();
    }
    trimmed = left.length;
    items = items.filter((it) => keep.has(it.item_id));
  }
  await dressItems(env, items, now);
  await env.DB.prepare(RUN_CLAIM_SQL).bind(runId, now, now, items.length, String(body?.rubric_version || ""), String(body?.model || "")).run();
  // Phase 0 gates: held rows are not waiting.
  const pending = await env.DB.prepare(`SELECT COUNT(*) AS n FROM items WHERE state IN ('pending','claimed') AND NOT ${HELD_SQL()}`).first();
  return { claim_id: claimId, run_id: runId, lease_minutes: LEASE_MINUTES, rubric_version: RUBRIC_VERSION, items, remaining: Math.max(0, (pending?.n || 0) - items.length), trimmed };
}

const RUN_CLAIM_SQL = `INSERT INTO runs (id, started_at, last_seen_at, claimed, rubric_version, model) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen_at=excluded.last_seen_at, claimed=runs.claimed+excluded.claimed`;

// What every claimed item carries beside its row (also for a second grading, coverageAgainItems).
async function dressItems(env, items, now) {
  for (const it of items) {
    // Timeliness is measured from first sighting, never from grading time.
    it.seen_after_days = sightingAgeDays(it.published, it.first_seen);
    // Phase 0 gates: admit says why the gate let a row in; record whether it is an official record.
    it.record = isOfficialRecord(it);
    const due = avFloorDue(it, FLOORS); // a state vehicle authorization report: the floor its source is held to (av-report.js)
    if (due) it.floor_due = due;
    // The grader sees the compact AUTONOMY LINES block, never the stored JSON.
    const bl = parseStored(it.bill_lines);
    delete it.bill_lines;
    if (bl) {
      it.autonomy_lines = blockText(bl);
      // A retry still under way reads "still reading", never "retry (http_503)"; for a passed bill's XML that
      // govinfo does not have yet, it says so: the excerpt may already quote the bill's text.
      if (bl.status !== "ok") it.autonomy_lines_status = bl.status === "failed" ? `failed${bl.error ? ` (${bl.error})` : ""}` : bl.error === "not_bill_xml" ? "the lines file (the bill's XML) is not up yet, so its lines are not read" : "still reading";
    }
  }
  // ROUTE_NAMED (switch on): named only when the gate tested the row; a copy an aux grade promoted also carries that
  // aux grade (prior_aux_grade: entity, score), so the grader sees it and the server floors the regrade (submitGrades).
  if (routeNamedOn(env)) await namedFields(env, items);
  if (cutOn(env, "coverage")) await attachCut(env, "coverage", items, { now }); // CLAIM_CUT: what the excerpt left out
  markNoOpen(items);
}

// The stories of a second grading (again-grades.js), each as a claim prints it, but never with an earlier grade.
async function coverageAgainItems(env, ids, now = nowIso()) {
  const items = (await env.DB.prepare(
    `SELECT ${ITEM_COLS}, i.excerpt, i.excerpt_status, i.bill_lines, i.admit${routeNamedOn(env) ? ", i.named, i.named_via" : ""} FROM items i WHERE i.id IN (SELECT value FROM json_each(?1))`,
  ).bind(JSON.stringify(ids)).all()).results || [];
  await dressItems(env, items, now);
  for (const it of items) delete it.prior_aux_grade;
  return items;
}

// ROUTE_NAMED: the claim's named fields (see claim). Items keep `named` (when not NULL) and `named_by: "aux"` with
// `prior_aux_grade` for a promoted copy; named_via never reaches the payload.
const auxGradeIdOf = (namedVia) => {
  const m = /^aux:(\d+)$/.exec(String(namedVia ?? ""));
  return m ? Number(m[1]) : null;
};
async function namedFields(env, items) {
  const auxIds = [...new Set(items.map((it) => auxGradeIdOf(it.named_via)).filter((x) => x != null))];
  const prior = new Map();
  for (const part of chunk(auxIds)) {
    for (const g of (await env.DB.prepare(`SELECT id, entity, score FROM aux_grades WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).all()).results || []) prior.set(g.id, g);
  }
  for (const it of items) {
    const aux = auxGradeIdOf(it.named_via);
    if (it.named == null) delete it.named;
    if (aux != null) {
      it.named_by = "aux";
      const g = prior.get(aux);
      // Only a scored aux grade is a floor (submitGrades); a scoreless covered_name grade prints none.
      if (g && g.score != null) it.prior_aux_grade = { entity: g.entity, score: g.score };
    }
    delete it.named_via;
  }
}

// The item columns, and the aux grades of promoted copies, that the checks below need (submitGrades and the second grading).
const CHECK_SQL = `SELECT i.id, i.ticker, i.state, i.claim_id, i.title, i.excerpt, i.source_key, i.url, i.published, i.nm_first_seen AS first_seen, g.run_id AS primary_run,
              i.role, i.named, i.named_via, i.affects
         FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id IN`;
// ROUTE_NAMED: a promoted copy's aux grade (named_via 'aux:<id>'), read once: its regrade is floored at that score
// (raise-first), switch on or off, so the move never lowers a grade.
async function auxPriorOf(env, items) {
  const auxPrior = new Map();
  const auxIds = [...new Set([...items.values()].map((it) => auxGradeIdOf(it.named_via)).filter((x) => x != null))];
  for (const part of chunk(auxIds)) {
    for (const r of (await env.DB.prepare(`SELECT id, score, band FROM aux_grades WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).all()).results || []) {
      auxPrior.set(r.id, r);
    }
  }
  return auxPrior;
}
function checkGrade(raw, item, ref, named, progAffects) {
  // ROUTE_NAMED (switch on): "<id>#T" only for a ticker the item names: its named column, its title or lead, or a
  // named_in_body flag (the grader read T's full name in the body as a party).
  const alsoNamed = named && item ? (t, flags) => flags.includes("named_in_body") || String(item.named ?? "").split(",").includes(t)
    || namedTickers(nameText({ title: item.title, body: item.excerpt }), [t]).length > 0 : null;
  // Phase 2: the bundled industry_links (INDUSTRY, {} until the ladder is promoted): any
  // industry:<id> flag the ticker's sheet does not declare is rejected (core.md section 9A).
  return normalizeGrade(raw, item, ref?.alsoTicker || null, COVERED.tickers, FLOORS, { industry: INDUSTRY, alsoNamed, programAffects: progAffects });
}
// ROUTE_NAMED: raise-first. A promoted copy's own-ticker grade scored below the aux grade that promoted it keeps
// the aux score and band, flagged floor:aux_prior.
function floorAtPrior(g, item, auxPrior) {
  const prior = g.primary ? auxPrior.get(auxGradeIdOf(item.named_via)) : null;
  if (prior && prior.score != null && prior.band !== "duplicate" && g.score != null && g.band !== "duplicate" && g.score < prior.score) {
    Object.assign(g, { score: prior.score, band: bandFor(prior.score), flags: JSON.stringify([...new Set([...JSON.parse(g.flags), "floor:aux_prior"])]) });
  }
}
// One second grade (again-grades.js) through the same checks, floors and caps, without the lock.
async function coverageAgainCheck(env, raws) {
  const ids = [...new Set(raws.map((g) => parseItemRef(g?.item_id)?.id).filter(Number.isInteger))];
  const items = new Map(((await env.DB.prepare(`${CHECK_SQL} (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids)).all()).results || []).map((r) => [r.id, r]));
  const auxPrior = await auxPriorOf(env, items), named = routeNamedOn(env);
  return (raw) => {
    const ref = parseItemRef(raw?.item_id), item = ref ? items.get(ref.id) : undefined;
    const res = checkGrade(raw, item, ref, named, programAffects(item, COVERED));
    if (res.ok) floorAtPrior(res.grade, item, auxPrior);
    return res;
  };
}
const GRADE_COLS = `item_id, ticker, run_id, rubric_version, model, score, band, rung, event_type, status_label, magnitude_usd, magnitude_pct,
         thesis_drivers, why, note_hook, confidence, read_source, flags, dup_of, graded_at`;
// What the second grading needs from this file (again-grades.js).
const AGAIN_DEPS = {
  tickers: COVERED.tickers, runClaimSql: RUN_CLAIM_SQL, coverageItems: coverageAgainItems, auxItems: auxAgainItems, coverageCheck: coverageAgainCheck, auxCheck: auxAgainCheck,
  gradeCols: GRADE_COLS, isProgram: (item) => Boolean(programAffects(item, COVERED)), repoint: (db, id) => programRepointStatement(db, id, IN_UNIVERSE),
};

async function submitGrades(env, body, role) {
  if (!body || !Array.isArray(body.grades)) return json({ error: "body.grades must be an array" }, 400);
  if (body.grades.length > MAX_CLAIM * 2) return json({ error: "too many grades in one request" }, 400);
  const claimId = body.claim_id ? String(body.claim_id) : null;
  if (!claimId && role !== "admin") return json({ error: "claim_id is required" }, 400);
  const runId = String(body.run_id || "").slice(0, 80) || null;
  const ids = [...new Set(body.grades.map((g) => parseItemRef(g?.item_id)?.id).filter(Number.isInteger))];
  const items = new Map();
  const already = new Set();
  for (const part of chunk(ids)) {
    const ph = part.map(() => "?").join(",");
    for (const r of (await env.DB.prepare(
      `${CHECK_SQL} (${ph})`,
    ).bind(...part).all()).results || []) items.set(r.id, r);
    if (runId) {
      for (const r of (await env.DB.prepare(`SELECT item_id, ticker FROM grades WHERE run_id = ? AND item_id IN (${ph})`).bind(runId, ...part).all()).results || []) {
        already.add(`${r.item_id}|${r.ticker}`);
      }
    }
  }
  const now = nowIso();
  const rubricVersion = String(body.rubric_version || RUBRIC_VERSION).slice(0, 40);
  const model = String(body.model || "").slice(0, 60) || null;
  const accepted = [], rejected = [], skipped = [];
  const stmts = [];
  const warnings = [], sightings = [];
  const auxPrior = await auxPriorOf(env, items);
  const named = routeNamedOn(env);
  const served = await servedOf(env, "coverage", body); // PAST_GRADES: null, and no statement, unless this claim carried past grades
  const programItems = new Set(); // Program news: coverage_program rows that got a grade in this request
  for (const raw of body.grades) {
    const ref = parseItemRef(raw?.item_id);
    const item = ref ? items.get(ref.id) : undefined;
    // Program news: on a coverage_program row, "<id>#T" for any T in its affects, named or not (program-news.js).
    const progAffects = programAffects(item, COVERED);
    // Program news: once a row's primary moved to another ticker (programRepointSql), a resubmitted bare "<id>" grade
    // for its old ticker is the grade this run already stored for that ticker: skipped, so a retried file stays idempotent.
    const givenTicker = raw?.ticker == null ? "" : String(raw.ticker).toUpperCase();
    if (progAffects && !ref?.alsoTicker && givenTicker && givenTicker !== item.ticker && already.has(`${item.id}|${givenTicker}`)) {
      skipped.push({ item_id: raw.item_id, note: "already accepted in this run" });
      continue;
    }
    const lock = served && lockRaw(raw, served, ref?.id);
    const res = checkLocked(lock, raw, (r) => checkGrade(r, item, ref, named, progAffects));
    if (!res.ok) { rejected.push({ item_id: raw?.item_id ?? null, error: res.error }); continue; }
    const g = res.grade;
    floorAtPrior(g, item, auxPrior);
    flagLock(lock, g);
    const key = `${item.id}|${g.ticker}`;
    // Idempotent: a resubmitted file never stores the same grade twice.
    if (already.has(key)) { skipped.push({ item_id: raw.item_id, note: "already accepted in this run" }); continue; }
    // Only grade what this claim holds (or what this run already graded).
    const inClaim = claimId && item.claim_id === claimId;
    const sameRun = runId && item.state === "graded" && item.primary_run === runId;
    if (role !== "admin" && !inClaim && !sameRun) {
      rejected.push({ item_id: raw.item_id, error: `item ${item.id} is not in claim ${claimId} (state ${item.state}); grade only items from your claim` });
      continue;
    }
    already.add(key);
    stmts.push(env.DB.prepare(
      `INSERT INTO grades (${GRADE_COLS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(item.id, g.ticker, runId, rubricVersion, model, g.score, g.band, g.rung, g.event_type, g.status_label, g.magnitude_usd, g.magnitude_pct,
      g.thesis_drivers, g.why, g.note_hook, g.confidence, g.read_source, g.flags, g.dup_of, now));
    // Only the item's own-ticker grade becomes its primary grade; "#TICKER"
    // grades are stored alongside and surface under that ticker's filter.
    if (g.primary) {
      stmts.push(env.DB.prepare(
        "UPDATE items SET state='graded', grade_id=(SELECT MAX(id) FROM grades WHERE item_id=?1 AND ticker=?2), claim_id=NULL, claimed_until=NULL WHERE id=?1",
      ).bind(item.id, item.ticker));
    }
    // The headline lives on the item. A "#TICKER" grade's headline is kept
    // only when the item has none (the own-ticker grade describes the item).
    // Writing one ends any headline-pass lease, so that pass cannot overwrite it.
    if (g.headline) {
      stmts.push(env.DB.prepare(
        `UPDATE items SET headline=?, headline_tag=?, headline_at=?, headline_claim_id=NULL, headline_claimed_until=NULL
         WHERE id=?${g.primary ? "" : " AND headline IS NULL"}`,
      ).bind(g.headline, g.headline_tag, now, item.id));
    }
    accepted.push({ item_id: raw.item_id, ticker: g.ticker, score: g.score, band: g.band });
    if (lock) {
      if (lock.missing) warnings.push({ item_id: raw.item_id, warning: MISSING_NUMBER });
      const again = againRow(env, "coverage", lock, { itemId: item.id, ticker: g.ticker, runId, claimId, stored: g.score, now });
      if (again) stmts.push(again);
    }
    if (progAffects) programItems.add(item.id);
    // Relations (plans/round5-expansion-approve-queue.md, A2-A3): dropped
    // entries are warnings; kept ones become expansion candidates below.
    for (const w of res.warnings || []) warnings.push({ item_id: raw.item_id, warning: w });
    sightings.push(...relationSightings(res.relations, { kind: "coverage", subject: g.ticker, tickers: [g.ticker],
      item: { id: item.id, url: item.url, title: item.title, at: item.first_seen } }));
  }
  // Program news: each coverage_program row graded here takes its best current grade as its primary, after every
  // grade and pointer statement above (program-news.js programRepointSql).
  for (const id of programItems) stmts.push(programRepointStatement(env.DB, id, IN_UNIVERSE));
  if (runId) {
    stmts.push(env.DB.prepare("UPDATE runs SET last_seen_at=?, graded=graded+?, rejected=rejected+? WHERE id=?")
      .bind(now, accepted.length, rejected.length, runId));
  }
  // All-or-nothing: a failure part-way through commits nothing, so a retry is safe.
  if (stmts.length) await env.DB.batch(stmts);
  // A second batch, after the grades commit (A3): a failure (a zenith-db before
  // migration 0012 included) is a warning and never touches the grades.
  warnings.push(...await upsertAfterGrades(env.DB, sightings, { now }));
  // A state report that names a covered company without its grade: that company's page would miss it (av-report.js).
  const graded = (id, t) => already.has(`${id}|${t}`);
  warnings.push(...await avMissingGrades(env.DB, FLOORS, [...items.values()].filter((i) => graded(i.id, i.ticker)), graded));
  return json({ accepted: accepted.length, already_accepted: skipped.length, already: skipped.map((s) => s.item_id), rejected, results: accepted, warnings });
}

// The grade an item shows under a ticker: the primary grade for the item's own
// ticker, else the latest grade for that ticker from the same grading pass as
// the primary grade (so retracted cross-ticker grades drop out).
const SHOWN_GRADE = `(SELECT MAX(gt.id) FROM grades gt WHERE gt.item_id = i.id AND gt.ticker = ?
         AND (gt.ticker = i.ticker OR gt.run_id IS (SELECT run_id FROM grades WHERE id = i.grade_id)))`;

// Lead items (and owner-High cards, Z13) first seen in the last PIN_LEAD_HOURS (36, owner 2026-12-07) come first, then newest.
const PIN_LEAD_HOURS = 36;
// The feed shows today's universe only: a ticker dropped from covered.json
// leaves the app with its old items (owner, 2026-11-23).
const IN_UNIVERSE = universeSql(COVERED.tickers);

// The fail-open pass's options: today's text ({ plain: true }), keeping a phone-alert restriction (onlyIds) when there is one.
const plainOpts = (opts) => (opts && opts.onlyIds !== undefined ? { plain: true, onlyIds: opts.onlyIds } : { plain: true });

async function feed(env, url, opts = {}) {
  const q = url.searchParams;
  const limit = Math.max(1, Math.min(200, Number(q.get("limit")) || 50));
  const toLabel = q.get("sort") === "to_label";
  const where = [], binds = [];
  const ticker = (q.get("ticker") || "").toUpperCase();
  // segment=physical_ai or ai_apps (SEGMENT_FILTER on unless "off"): the shown grade's ticker must be in that segment.
  // With no ticker, the grade shown is the segment's own (segments.js segmentShownGradeSql), so an item graded for
  // names in both segments is a card in both. Absent or any other value: the statement and the answer are exactly
  // today's (no segment key).
  const segment = segmentFilterOn(env) ? parseSegment(q.get("segment")) : SEGMENT_ALL;
  const shownUniverse = segment === SEGMENT_ALL ? IN_UNIVERSE : universeSql(segmentTickers(COVERED.tickers, segment));
  const shownId = ticker ? SHOWN_GRADE : segment === SEGMENT_ALL ? "i.grade_id" : segmentShownGradeSql(shownUniverse);
  const gradeJoin = `LEFT JOIN grades g ON g.id = ${shownId}`;
  const joinBinds = ticker ? [ticker] : [];
  // Labels belong to the grade shown: the item under the ticker it is shown for.
  // LABEL_REMOVE (label-live.js): a removed label row is skipped, so the card shows its earlier live label or none.
  const removeOn = labelRemoveOn(env);
  const LABEL_OF = `f.item_id = i.id AND f.ticker = COALESCE(g.ticker, i.ticker)${andLive(removeOn, "f", "coverage")}`;
  // order=newest (or pin_lead_hours=0) turns Lead pinning off.
  const pinParam = Number(q.get("pin_lead_hours") ?? PIN_LEAD_HOURS);
  const pinHours = q.get("order") === "newest" || toLabel ? 0 : Math.max(0, Math.min(24 * 30, Number.isFinite(pinParam) ? pinParam : PIN_LEAD_HOURS));
  const pinSince = nowIso(Date.now() - pinHours * 3_600_000);
  // For You (the default order): a demoted source's cards count DEMOTE_POINTS
  // lower for pinning and min_score. Latest (order=newest) and stored scores,
  // bands and alerts are unchanged.
  const forYou = q.get("order") !== "newest" && !toLabel;
  const SCORE = forYou ? `(g.score - CASE WHEN i.source_key IN ${DEMOTED_SQL} THEN ${DEMOTE_POINTS} ELSE 0 END)` : "g.score";
  // Grade ledger GL-C5, RAISE_LIFT=on only (lift.js): in For You an unlabelled card of a source or company the owner
  // raised 3+ times ranks up to 8 points higher, never to 90. tuning=off and the fail-open pass build the text without it.
  const lift = forYou && !opts.plain && q.get("tuning") !== "off" && liftOn(env) ? await loadLift(env) : null;
  // The owner's latest label (lf, joined below) overrides For You placement (Z13, lib.js ownerRank).
  // Grade ledger lane C: Medium and Too low rank the card at max(score, 70) (raise.js); tuning=off,
  // RAISE_OWN_CARD=off or the fail-open pass (opts.plain) build today's text exactly.
  const tuned = !opts.plain && q.get("tuning") !== "off" && raiseOn(env);
  // DUP_FOLD (dup-fold.js): duplicates fold under their original; one whose original cannot carry it shows on its
  // own, flagged. Off, or the fail-open passes (noFold, plain), build today's text and rows exactly.
  const fold = !opts.plain && !opts.noFold && dupFoldOn(env);
  // fold=latest (dup-fold.js Latest; the portal's Latest tab): one card per story, its copies under it. Only on the plain
  // Latest query with the fold on; noLatest (a failed Latest read) answers as without it.
  const latest = fold && !opts.noLatest && latestAsked(q);
  const latestOpts = { pipeline: "coverage", universe: IN_UNIVERSE, muted: MUTED_SQL, wide: WIDE_LIST, records: recordKeys() };
  // Owner grades (owner-grades.js), OWNER_GRADES=on only: rows carry the latest label's owner_score, and on the raise
  // path a grade of 30+ places its card at the largest of the raise rule, its lifted Claude score as if unlabelled
  // (keep) and the grade. Off, or the fail-open pass (opts.plain), build today's text exactly.
  const ownerOn = !opts.plain && ownerGradesOn(env);
  const keep = ownerOn && tuned && lift && !opts.noKeep ? liftSql(lift, { pipeline: "coverage", score: SCORE, label: "NULL", source: "i.source_key", company: "COALESCE(g.ticker, i.ticker)" }) : null;
  // Grading direction: with owner grades on, a Too high / Too low graded 90+ keeps High's privileges (lib.js ownerRank).
  const base = ownerRank(SCORE, "lf.label", ownerOn ? "lf.owner_score" : null);
  const owner = tuned ? raiseRank(base, SCORE, "lf.label", ownerOn ? "lf.owner_score" : null, keep) : base;
  // CASE, not a bare comparison: an ungraded item (g.band NULL) is 0, not NULL.
  // Phase 0 gates (e): an undated card never pins as a fresh Lead, unless the owner marked it High.
  const PINNED = pinHours > 0
    ? `(CASE WHEN (g.band = 'lead' OR ${owner.high}) AND NOT ${owner.noise} AND ${owner.score} >= 90 AND i.nm_first_seen >= ?
         AND (i.published IS NOT NULL OR ${owner.high}) THEN 1 ELSE 0 END)` : "0";
  const pinBinds = pinHours > 0 ? [pinSince] : [];
  if (ticker) { where.push("(i.ticker = ? OR g.id IS NOT NULL)"); binds.push(ticker); }
  where.push(`COALESCE(g.ticker, i.ticker) IN ${shownUniverse}`);
  // A muted source's cards are hidden (source prefs, tuning.js).
  where.push(`i.source_key NOT IN ${MUTED_SQL}`);
  // Phone alerts (push.js): opts.onlyIds restricts the answer to those items, one more term and its bind (an option, never a
  // query key). Absent, the statement and its binds are today's, byte for byte.
  const only = onlyIdsJson(opts.onlyIds);
  if (only) { where.push("i.id IN (SELECT value FROM json_each(?))"); binds.push(only); }
  // Paging: pass next_before_id back unchanged. A negative cursor means the
  // last page ended inside the pinned Leads: the rest of them (below that id)
  // come next, then the whole newest-first list. A positive one continues the
  // newest-first list after every pinned Lead was shown.
  const before = Number(q.get("before_id"));
  if (Number.isInteger(before) && before !== 0 && !toLabel) {
    if (pinHours > 0 && before < 0) { where.push(`(${PINNED} = 0 OR i.id < ?)`); binds.push(pinSince, -before); }
    else if (pinHours > 0) { where.push("i.id < ?", `${PINNED} = 0`); binds.push(before, pinSince); }
    else { where.push("i.id < ?"); binds.push(Math.abs(before)); }
  }
  const withDups = q.get("include_duplicates") === "1";
  if (!withDups) where.push(DUP_HIDE_SQL);
  const minScore = Number(q.get("min_score"));
  const floor = q.get("min_score") !== null && Number.isFinite(minScore) ? minScore : null;
  if (floor !== null) {
    // For You: the owner's High is in whatever the score or state; Noise is out whatever the score.
    // GL-C5: the lift is added where it can change a card, the floor (it stops at 89, so no pin moves).
    const fy = tuned ? owner.score : SCORE;
    // Owner grades over the budget (noKeep): ownerFloorSql gives the keep statement's floor with the lift written once,
    // so a graded card keeps its lifted score here.
    const placedFy = !lift ? fy : opts.noKeep && ownerOn && tuned
      ? ownerFloorSql(lift, { pipeline: "coverage", source: "i.source_key", company: "COALESCE(g.ticker, i.ticker)", score: SCORE, placed: fy, label: "lf.label", ownerScore: "lf.owner_score", placeMin: OWNER_PLACE_MIN })
      : liftSql(lift, { pipeline: "coverage", score: fy, label: "lf.label", source: "i.source_key", company: "COALESCE(g.ticker, i.ticker)" });
    where.push(forYou ? `(${owner.high} OR (${placedFy} >= ? AND NOT ${owner.noise}))` : `${SCORE} >= ?`);
    binds.push(floor);
  }
  const state = q.get("state");
  if (state) { where.push("i.state = ?"); binds.push(state); }
  if (q.get("include_skipped") !== "1" && !state) where.push("i.state != 'skipped'");
  else where.push(notTakenBack("i"));
  // Phase 0 gates: held rows (waiting for the daily grading budget) only with include_held=1.
  if (q.get("include_held") !== "1") where.push(`NOT ${HELD_SQL("i.")}`);
  if (q.get("unlabeled") === "1" || toLabel) where.push(`NOT EXISTS (SELECT 1 FROM feedback f WHERE ${LABEL_OF})`);
  if (toLabel) {
    where.push("i.state = 'graded'", "g.score IS NOT NULL", "i.nm_first_seen >= ?");
    binds.push(nowIso(Date.now() - TO_LABEL_DAYS * 86_400_000));
  }
  // Wide-net collapse (wide-collapse.js; the portal's Latest only): split leaves the low wide-net rows out of the list,
  // low lists only them; row by row, so pages stay full and the cursor works. Every pass keeps it (it adds no bind).
  const wideMode = WIDE_LIST && wideCollapseOn(env) ? wideAsked(q) : null;
  // On the Latest fold, a low card with a copy under it that is not low itself stays (dup-fold.js latestKeepSql).
  const wideKeep = wideMode && latest ? latestKeepSql({ ...latestOpts, x: "i", xg: "g", lowOf: (y, yg) => wideGradeLowSql({ wide: WIDE_LIST, i: y, g: yg }) }) : null;
  const wideLow = wideMode ? wideLowSql({ pipeline: "coverage", wide: WIDE_LIST, keep: wideKeep }) : null;
  const notWideLow = wideLow && `NOT ${wideLow}`;
  if (wideMode) where.push(wideMode === "low" ? wideLow : notWideLow);
  // fold=latest: a row that folds under a better copy of its story leaves the list (row by row, so pages stay full).
  const latestCard = latest ? latestCardSql({ ...latestOpts, x: "i", xg: "g" }) : null;
  const baseWhere = latestCard ? [...where, latestCard] : where;
  // wide=split, first page: one more statement, the low rows of the last WIDE_COUNT_HOURS as wide=low lists them (fail-open).
  const wideOut = async () => {
    if (!wideMode) return {};
    if (wideMode === "low" || (Number.isInteger(before) && before !== 0) || only) return { wide: wideMode };
    const sql = wideCountSql({ with: latestCard ? latestWithSql(latestOpts) : "", from: `items i INDEXED BY idx_items_seen ${gradeJoin}`,
      where: baseWhere.map((w) => (w === notWideLow ? wideLow : w)) });
    const count = wideCountOf(await readRows(env.DB, sql, [...joinBinds, ...binds, nowIso(Date.now() - WIDE_COUNT_HOURS * 3_600_000)], "feed wide count"));
    return { wide: wideMode, ...(count ? { wide_count: count } : {}) };
  };
  const cols = `${ITEM_COLS}, i.headline, i.headline_tag, substr(i.excerpt, 1, 420) AS snippet, g.id AS grade_id, g.ticker AS grade_ticker, g.score,
      CASE WHEN g.band = 'lead' AND i.published IS NULL THEN 'digest' ELSE g.band END AS band, g.band AS stored_band, g.rung,
      g.event_type, g.status_label, g.magnitude_usd, g.magnitude_pct, g.thesis_drivers, g.why, g.note_hook, g.confidence, g.read_source,
      g.flags, g.graded_at, g.rubric_version, g.model, g.dup_of, ${PINNED} AS pinned, (i.source_key IN ${DEMOTED_SQL}) AS demoted,
      (SELECT group_concat(gx.ticker || ':' || COALESCE(gx.score, 'dup'), ',') FROM grades gx
        WHERE gx.item_id = i.id AND g.id IS NOT NULL AND gx.ticker != g.ticker AND gx.run_id IS g.run_id
          AND gx.ticker IN ${IN_UNIVERSE}) AS also,
      lf.label AS label, lf.note AS label_note, lf.reason AS my_reason,${ownerOn ? " lf.owner_score AS owner_score," : ""} i.bill_lines`;
  const labelJoin = `LEFT JOIN feedback lf ON lf.id = (SELECT MAX(f.id) FROM feedback f WHERE ${LABEL_OF})`;
  // DUP_FOLD: the guard word of a duplicate (dup-fold.js); in the base select only with include_duplicates=1.
  const guard = fold ? dupGuardSql({ pipeline: "coverage", g: "g", d: "i", universe: IN_UNIVERSE, muted: MUTED_SQL, wide: WIDE_LIST }) : "";
  // fold=latest: the statement starts with the CTEs latestCardSql reads (dup-fold.js latestWithSql).
  const sql = `${latestCard ? latestWithSql(latestOpts) : ""}SELECT ${cols}${fold && withDups ? `, NULLIF(${guard}, '') AS dup_check` : ""}
    FROM items i ${gradeJoin}
    ${labelJoin}
    ${baseWhere.length ? "WHERE " + baseWhere.join(" AND ") : ""}
    ORDER BY ${toLabel ? `${TO_LABEL_ORDER}, i.id DESC` : "pinned DESC, i.id DESC"} LIMIT ?`;
  // Owner grades: a statement (or its guard-rows twin) that could pass D1's size limit is built again without keep
  // (owner-grades.js OWNER_SQL_BUDGET), not left to the plain pass.
  if (keep && overOwnerBudget(sql, guard, guard)) { raiseWarnOnce("feed size", new Error("owner keep left out: statement over budget")); return feed(env, url, { ...opts, noKeep: true }); }
  // Fail-open: if the tuned statement throws, answer with today's text (raise_on false); with DUP_FOLD on, first
  // without the fold (raised and lifted cards kept), then today's text.
  let res;
  try { res = await env.DB.prepare(sql).bind(...pinBinds, ...joinBinds, ...binds, limit).all(); } catch (e) { if (!tuned && !lift && !fold && !ownerOn) throw e; raiseWarnOnce("feed", e); return feed(env, url, latest ? { ...opts, noLatest: true } : fold ? { ...opts, noFold: true } : plainOpts(opts)); }
  const rows = res.results || [];
  // DUP_FOLD: the duplicates shown on their own, a second fail-open statement outside LIMIT (none for sort=to_label:
  // a duplicate has no score). The base's filters and paging; the grade the base shows, written as a condition.
  // fold=latest: the duplicates that do not fold under their story's card (dup-fold.js latestRowsSql), same binds.
  // wide=low: no read (a duplicate is never a low wide-net row; its cards stay on Latest). wide=split: the test leaves the
  // read (true of every duplicate; its keep term reads CTEs this statement names after its own).
  const alone = wideMode === "low" ? [] : fold && !withDups && !toLabel ? await readRows(env.DB, latest
    ? latestRowsSql({ ...latestOpts, select: cols, joins: labelJoin, where: where.filter((w) => w !== DUP_HIDE_SQL && w !== notWideLow) })
    : guardRowsSql({ pipeline: "coverage", select: cols,
      shown: ticker ? `g.id = ${SHOWN_GRADE}` : segment === SEGMENT_ALL ? "i.grade_id = g.id" : `g.id = ${shownId}`, joins: labelJoin, where: where.filter((w) => w !== DUP_HIDE_SQL), guard }),
  [...pinBinds, ...joinBinds, ...binds], "feed guard rows") : null;
  // fold=latest: without that read the list would miss a story's card; answer as without the Latest fold.
  if (latest && !alone) return feed(env, url, { ...opts, noLatest: true });
  const liftField = liftOn(env);
  // A covered peer's own row (relations.js readThrough) says which covered names it reads through to,
  // as its auxiliary rows did on /v1/aux/feed before the company was covered (the app draws the chips).
  // Other rows carry no reads_through key.
  const rel = await loadRelations();
  for (const r of alone?.length ? [...rows, ...alone] : rows) {
    const through = rel.readThrough?.(r);
    if (through) r.reads_through = through.reads;
    r.thesis_drivers = r.thesis_drivers ? JSON.parse(r.thesis_drivers) : [];
    r.flags = r.flags ? JSON.parse(r.flags) : [];
    r.pinned = r.pinned ? 1 : 0;
    r.demoted = r.demoted ? 1 : 0;
    r.my_label = r.label;
    // In For You only because of the owner's High (Z13): the app's "Your pick".
    r.owner_pick = forYou ? ownerPick(r, floor, DEMOTE_POINTS) : 0;
    Object.assign(r, raiseMark(r, { forYou, floor, demotePoints: DEMOTE_POINTS, tuned, ownerScores: ownerOn }));
    // GL-C5: with RAISE_LIFT=on every row says what the lift added (0 when none); unset, no key.
    if (liftField) r.lifted = lift ? cardLift({ pipeline: "coverage", label: r.label, score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker }, lift) : 0;
    // The event date, when it is older than news-monitor's first sighting.
    r.event_date = olderEventDate(r.published, r.first_seen);
    // A bill item's autonomy lines (bill-lines.js): groups, rows and totals, or
    // its read status; null for every other item.
    r.bill_lines = parseStored(r.bill_lines);
    // DUP_FOLD: dup_check only where a duplicate has a word.
    if (fold && r.dup_check == null) delete r.dup_check;
    // A covered fund's holding card (holdings.js): holding, the short name from the holding key or the stored
    // original title, and holding_title, the app's link text with the label in front. Other rows carry neither key.
    const held = holdingTitle(r, linkText(r));
    if (held.holding) { r.holding = held.holding; r.holding_title = held.text; }
  }
  let next = null;
  if (rows.length === limit && !toLabel) {
    const last = rows[rows.length - 1];
    next = last.pinned ? -last.item_id : last.item_id;
  }
  const seg = segment === SEGMENT_ALL ? {} : { segment };
  const rm = removeOn ? { label_remove: "on" } : {};
  const lined = (list) => (only ? list : addLines(env, list, "coverage")); // CARD_LINES: phone alerts need no line
  if (!fold) return json({ items: await lined(rows), next_before_id: next, raise_on: tuned, ...rm, ...seg, ...await wideOut() });
  // DUP_FOLD: guard rows in the base order (not counted in limit; the cursor is the base rows'), then the fold.
  // dups_alone_cut: the guard-rows read hit its cap with more of them due on this page.
  const merged = alone?.length ? mergeGuardRows(rows, alone, { full: rows.length === limit, key: (r) => r.item_id }) : { items: rows, cut: false };
  const items = merged.items;
  const folds = latest ? await loadLatestFolds(env.DB, "coverage", items.map((r) => r.item_id), latestOpts)
    : await loadFolds(env.DB, "coverage", items.map((r) => r.item_id), { universe: IN_UNIVERSE, muted: MUTED_SQL, wide: WIDE_LIST });
  // fold=latest: the rows that left the list are only under their card; without this read, answer as without the Latest fold.
  if (latest && !folds) return feed(env, url, { ...opts, noLatest: true });
  for (const r of items) {
    const dups = foldOf(folds, r.item_id, "coverage", { latest });
    if (dups) r.dups = dups;
  }
  return json({ items: await lined(items), next_before_id: next, raise_on: tuned, ...rm, ...(folds?.cut ? { dups_cut: true } : {}), ...(merged.cut ? { dups_alone_cut: true } : {}), ...seg,
    ...(latest ? { fold: "latest" } : {}), ...await wideOut() });
}

// Records a label against the grade being shown: grade_id, or ticker (that
// ticker's grade of the item, as the feed shows it), else the primary grade.
// who: lib.js whoFor / whoForMobile, for the audit row.
async function feedback(env, body, who) {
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
  const item = await env.DB.prepare("SELECT id, ticker, grade_id FROM items WHERE id = ?").bind(itemId).first();
  if (!item) return json({ error: "unknown item" }, 404);
  const ticker = body?.ticker ? String(body.ticker).toUpperCase() : null;
  let grade = null;
  if (body?.grade_id != null && body.grade_id !== "") {
    const gradeId = Number(body.grade_id);
    if (!Number.isInteger(gradeId)) return json({ error: "grade_id must be an integer" }, 400);
    grade = await env.DB.prepare("SELECT id, ticker, score FROM grades WHERE id = ? AND item_id = ?").bind(gradeId, itemId).first();
    if (!grade) return json({ error: `grade ${gradeId} is not a grade of item ${itemId}` }, 404);
    if (ticker && grade.ticker !== ticker) return json({ error: `grade ${gradeId} is for ${grade.ticker}, not ${ticker}` }, 400);
  } else if (ticker && ticker !== item.ticker) {
    grade = await env.DB.prepare(`SELECT g.id, g.ticker, g.score FROM items i JOIN grades g ON g.id = ${SHOWN_GRADE} WHERE i.id = ?`)
      .bind(ticker, itemId).first();
    if (!grade) return json({ error: `item ${itemId} has no ${ticker} grade` }, 404);
  } else if (item.grade_id != null) {
    grade = await env.DB.prepare("SELECT id, ticker, score FROM grades WHERE id = ?").bind(item.grade_id).first();
  }
  // "Too high" / "too low" compare against a score, so they need one.
  if ((label === "too_high" || label === "too_low") && grade?.score == null) {
    return json({ error: `${label} needs a scored grade to compare against` }, 400);
  }
  const labelTicker = grade?.ticker ?? item.ticker;
  // Grading direction (owner grades only; owner-grades.js directionLabel): Claude's current score for this item and
  // ticker, read here, never taken from the body. Without grade_id the grade found above is the current one (the
  // primary grade, or the one the feed shows under the ticker). With grade_id (the app always sends it) a direction is
  // told only when that grade is the current one: the row is stored against the sent grade, and a direction against
  // another score would read the wrong way beside it in /v1/labels (graded_score) and tune-math. A stale grade_id
  // stores labelFor(grade) as before; the cross-ticker check is one more read, the primary one none.
  if (own) {
    let current = grade;
    if (body?.grade_id != null && body.grade_id !== "") {
      const shown = labelTicker !== item.ticker
        ? await env.DB.prepare(`SELECT g.id, g.score FROM items i JOIN grades g ON g.id = ${SHOWN_GRADE} WHERE i.id = ?`).bind(labelTicker, itemId).first()
        : item.grade_id == null ? null : { id: item.grade_id };
      current = shown?.id != null && Number(shown.id) === Number(grade.id) ? grade : null;
    }
    label = storedOwnerLabel(own, current?.score);
  }
  const note = body?.note ? String(body.note).slice(0, 1000) : null;
  // The audit's before: the latest earlier label of this item under this ticker (a correction supersedes it).
  // LABEL_REMOVE: the label in force (a removed label is not the one superseded).
  const prev = await env.DB.prepare(labelRemoveOn(env)
    ? `SELECT f.id, f.label, f.reason FROM feedback f WHERE f.item_id = ? AND f.ticker = ?${andLive(true, "f", "coverage")} ORDER BY f.id DESC LIMIT 1`
    : "SELECT id, label, reason FROM feedback WHERE item_id = ? AND ticker = ? ORDER BY id DESC LIMIT 1")
    .bind(itemId, labelTicker).first();
  const now = Date.now();
  // Both inserts name the universe (lib.js universeOf, u1 today), as the column default would give it.
  const res = own
    ? await env.DB.prepare("INSERT INTO feedback (item_id, label, note, grade_id, ticker, reason, created_at, owner_score, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(itemId, label, note, grade?.id ?? null, labelTicker, why.reason, nowIso(now), own.owner_score, universeOf(who)).run()
    : await env.DB.prepare("INSERT INTO feedback (item_id, label, note, grade_id, ticker, reason, created_at, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(itemId, label, note, grade?.id ?? null, labelTicker, why.reason, nowIso(), universeOf(who)).run();
  await audit(env.DB, who, {
    action: "label", target_kind: "coverage_item", target_id: `${itemId}:${labelTicker}`,
    before: prev ? { feedback_id: prev.id, label: prev.label, reason: prev.reason } : null,
    after: { feedback_id: res.meta.last_row_id, label, reason: why.reason, grade_id: grade?.id ?? null, has_note: note != null, ...(own ? { owner_score: own.owner_score } : {}) },
  });
  const out = { ok: true, feedback_id: res.meta.last_row_id, grade_id: grade?.id ?? null, ticker: labelTicker, reason: why.reason };
  // Owner grades: the label stored, then one read after the grade is saved, the lift it moved (null when that read fails).
  if (own) out.label = label;
  if (own) out.lift = await ownerLiftOf(env, "coverage", res.meta.last_row_id, { now });
  return json(out);
}

// Latest label per item and ticker (a corrected label supersedes the earlier
// one), with the grade shown when labelled and that ticker's current grade.
// OWNER_NUMBER (owner-number.js): arm null (switch off) runs today's statement and answers today's bytes; otherwise
// the answer adds `lessons` and, in the "number" arm, each row's owner_score.
// ASK_EXAMPLES (ask-examples.js): on, and with something to show, the answer adds `examples` and `rules`.
async function labels(env, url, arm = null, who = null) {
  const since = url.searchParams.get("since") || "1970-01-01";
  const limit = Math.max(1, Math.min(500, Number(url.searchParams.get("limit")) || 200));
  const rows = (await env.DB.prepare(
    `SELECT f.id AS feedback_id, f.label, f.reason, f.note, f.created_at, i.id AS item_id, COALESCE(f.ticker, i.ticker) AS ticker,${arm?.arm === "number" ? " f.owner_score," : ""}
            i.ticker AS item_ticker, i.title, i.url, i.source_key,
            g.score AS graded_score, g.band AS graded_band, g.why AS graded_why,
            cg.score AS current_score, cg.band AS current_band
       FROM feedback f JOIN items i ON i.id = f.item_id
       LEFT JOIN grades g ON g.id = f.grade_id
       LEFT JOIN grades cg ON cg.id = CASE WHEN f.ticker IS NULL OR f.ticker = i.ticker THEN i.grade_id
                                           ELSE (SELECT MAX(x.id) FROM grades x WHERE x.item_id = i.id AND x.ticker = f.ticker) END
      WHERE f.id IN (${inForceIds(labelRemoveOn(env), "coverage")}) AND f.created_at >= ?
      ORDER BY f.id DESC LIMIT ?`,
  ).bind(since, limit).all()).results || [];
  return json(emptyLabels(env, url, await withExamples(env, "coverage", arm ? { labels: rows, lessons: lessonsBlock(arm) } : { labels: rows },
    { arm, rows, runId: url.searchParams.get("run_id"), who })));
}

// PAST_GRADES: a past grade on a company that is no longer covered.
const notCovered = (r) => !COVERED.tickers.includes(r.who);

const PROGRAM_RECENT = programRecentSql(coverageProgramKeys(COVERED));
const PROGRAM_RECENT_TICKERS = programRecentTickers(COVERED);
// Recently graded items for one ticker, so the grader can apply the
// duplicate / already-covered rules across runs.
// floor=<id> (a core.md section 6 floor): every item whose current grade carries that floor, under any ticker, newest
// first, so one event that several sources bring under different tickers is found before a second copy is graded as new.
// Read through grades.graded_at (an item is graded after it is first seen), so only the window's grades are read.
// Current is grade-current.js's rule: the primary, or another ticker's grade from the primary's grading pass, and the
// newest for its ticker. A duplicate is never listed.
const FLOOR_RECENT_SQL = `SELECT i.id AS item_id, g.ticker, i.source_key, i.title, i.published, i.nm_first_seen AS first_seen,
            g.score, g.band, g.event_type, g.dup_of, substr(g.why, 1, 160) AS why
       FROM grades g INDEXED BY idx_grades_graded_at JOIN items i ON i.id = g.item_id
      WHERE g.graded_at >= ?1 AND instr(g.flags, ?2) > 0 AND g.band != 'duplicate' AND i.nm_first_seen >= ?1
        AND g.id = (SELECT MAX(m.id) FROM grades m WHERE m.item_id = g.item_id AND m.ticker = g.ticker)
        AND (g.id = i.grade_id OR g.run_id IS (SELECT p.run_id FROM grades p WHERE p.id = i.grade_id))
        AND NOT ${movedOffSql("i")}
      ORDER BY i.nm_first_seen DESC, g.id DESC LIMIT ?3`;

async function recent(env, url) {
  const floor = url.searchParams.get("floor");
  if (floor != null) {
    if (!Object.hasOwn(FLOORS, floor)) return json({ error: "floor must be a floor id of core.md section 6" }, 400);
    const span = Math.max(1, Math.min(60, Number(url.searchParams.get("days")) || 14));
    const max = Math.max(1, Math.min(200, Number(url.searchParams.get("limit")) || 200));
    const found = (await env.DB.prepare(FLOOR_RECENT_SQL).bind(nowIso(Date.now() - span * 86_400_000), `"floor:${floor}"`, max).all()).results || [];
    return json({ floor, days: span, items: found });
  }
  const ticker = (url.searchParams.get("ticker") || "").toUpperCase();
  if (!COVERED.tickers.includes(ticker)) return json({ error: "ticker must be a covered ticker" }, 400);
  const days = Math.max(1, Math.min(60, Number(url.searchParams.get("days")) || 14));
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit")) || 80));
  const since = nowIso(Date.now() - days * 86_400_000);
  // Program news: for a ticker in a coverage_program source's affects, a coverage_program row is also listed under each
  // ticker it has a current grade for (program-news.js programRecentSql); every other ticker reads today's statement.
  const prog = PROGRAM_RECENT && PROGRAM_RECENT_TICKERS.has(ticker) ? PROGRAM_RECENT : null;
  const rows = (await env.DB.prepare(prog ||
    `SELECT i.id AS item_id, i.source_key, i.title, i.published, i.nm_first_seen AS first_seen,
            g.score, g.band, g.event_type, g.dup_of, substr(g.why, 1, 160) AS why
       FROM items i JOIN grades g ON g.id = i.grade_id
      WHERE i.ticker = ? AND i.nm_first_seen >= ? AND NOT ${movedOffSql("i")} ORDER BY i.nm_first_seen DESC LIMIT ?`,
  ).bind(ticker, since, limit).all()).results || [];
  return json({ ticker, days, items: rows });
}

async function stats(env) {
  // Counts cover today's universe only: a ticker dropped from covered.json
  // (SSTI, REKR) keeps its rows but leaves the totals.
  // Phase 0 gates: held rows are counted as state 'held', never as pending.
  const byState = (await env.DB.prepare(`SELECT CASE WHEN state = 'pending' AND ${HELD_SQL()} THEN 'held' ELSE state END AS state, COUNT(*) AS n
    FROM items WHERE ticker IN ${IN_UNIVERSE} GROUP BY 1`).all()).results || [];
  const byBand = (await env.DB.prepare(`SELECT g.band, COUNT(*) AS n FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.ticker IN ${IN_UNIVERSE} GROUP BY g.band`).all()).results || [];
  const lastRun = await env.DB.prepare("SELECT * FROM runs ORDER BY last_seen_at DESC LIMIT 1").first();
  const oldestPending = await env.DB.prepare(`SELECT MIN(nm_first_seen) AS t FROM items WHERE state IN ('pending','claimed') AND NOT ${HELD_SQL()} AND ticker IN ${IN_UNIVERSE}`).first();
  const labelCount = await env.DB.prepare(
    `SELECT COUNT(DISTINCT f.item_id) AS n FROM feedback f JOIN items i ON i.id = f.item_id WHERE COALESCE(f.ticker, i.ticker) IN ${IN_UNIVERSE}${andLive(labelRemoveOn(env), "f", "coverage")}`,
  ).first();
  const lastIngest = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_ingest_at'").first();
  // The auxiliary block never takes the coverage stats down with it.
  let aux = null;
  try { aux = await auxStats(env); } catch (e) { console.error("aux stats failed", e?.stack || e); }
  return json({ rubric_version: RUBRIC_VERSION, tickers: COVERED.tickers, by_state: byState, by_band: byBand, last_run: lastRun,
    oldest_pending_first_seen: oldestPending?.t || null, labels: labelCount?.n || 0, last_ingest_at: lastIngest?.value || null,
    sec_excerpts: Boolean(env.CONTACT_EMAIL), aux });
}

function rubric(url) {
  const ticker = url.pathname.split("/")[3]?.toUpperCase();
  // The auxiliary-names rubric, with its own version (RUBRIC_VERSION does not cover it).
  if (ticker === "AUX") {
    return AUX_RUBRIC ? json({ rubric_version: AUX_RUBRIC_VERSION, aux: AUX_RUBRIC }) : json({ error: "aux rubric not built" }, 503);
  }
  if (!CORE) return json({ error: "rubric not built" }, 503);
  if (ticker === "PEERS") {
    return PEERS ? json({ rubric_version: RUBRIC_VERSION, peers: PEERS }) : json({ error: "no peer notes" }, 404);
  }
  if (ticker) {
    const sheet = COMPANIES[ticker];
    return sheet ? json({ rubric_version: RUBRIC_VERSION, ticker, sheet }) : json({ error: `no sheet for ${ticker}` }, 404);
  }
  return json({ rubric_version: RUBRIC_VERSION, core: CORE, tickers: Object.keys(COMPANIES).sort(), has_peers: Boolean(PEERS) });
}

// Admin requeue (POST /v1/admin/requeue), one of:
//   { item_ids: [..] }  those items go back to pending.
//   { mode: "late_flags", graded_on: "2026-11-19" | graded_from, graded_to, dry_run }
//     Primary grades in that window flagged late_first_sighting or reason:stale
//     whose item news-monitor first saw within 21 days of its published date:
//     the grading clock, not the sighting, made them late (core.md 4.5).
//     late_first_sighting also requeues undated items; archive bursts are kept.
//   { mode: "sec_excerpts", limit, since, include_duplicates, retry_failed, dry_run }
//     Clears and refetches sec.gov excerpts (graded items included), then
//     requeues the items it read. Needs CONTACT_EMAIL; call until remaining is
//     0 (items in retry backoff are counted as waiting).
//   Both modes touch covered tickers only (dropped names such as REKR and
//   SSTI keep their history).
const LATE_FLAG_BACKFILL_DAY = "2026-11-19";

async function requeueIds(env, ids) {
  let requeued = 0;
  for (const part of chunk(ids)) {
    const ph = part.map(() => "?").join(",");
    const r = await env.DB.prepare(`UPDATE items SET state='pending', claim_id=NULL, claimed_until=NULL, attempts=0 WHERE id IN (${ph})`).bind(...part).run();
    requeued += r.meta.changes;
  }
  return requeued;
}

// The audit is written here, not in requeue(): the response's items stop at 200.
async function requeueLateFlags(env, body, who) {
  const day = String(body?.graded_on || LATE_FLAG_BACKFILL_DAY).slice(0, 10);
  const dayEnd = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
  const from = body?.graded_from ? String(body.graded_from) : day;
  const to = body?.graded_to ? String(body.graded_to) : Number.isFinite(dayEnd) ? nowIso(dayEnd) : "";
  if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to))) return json({ error: "graded_on (YYYY-MM-DD), graded_from and graded_to must be dates" }, 400);
  const rows = (await env.DB.prepare(
    `SELECT i.id AS item_id, i.ticker, i.title, i.published, i.nm_first_seen AS first_seen, g.score, g.band, g.flags, g.graded_at
       FROM items i JOIN grades g ON g.id = i.grade_id
      WHERE i.state = 'graded' AND g.graded_at >= ? AND g.graded_at < ?
        AND (g.flags LIKE '%"late_first_sighting"%' OR g.flags LIKE '%"reason:stale"%')
        AND g.flags NOT LIKE '%"archive_burst"%'
        AND i.ticker IN (SELECT value FROM json_each(?))
      ORDER BY i.id LIMIT 1000`,
  ).bind(from, to, JSON.stringify(COVERED.tickers)).all()).results || [];
  const picked = rows.filter((r) => {
    const age = sightingAgeDays(r.published, r.first_seen);
    if (age == null) return r.flags.includes('"late_first_sighting"');
    return age <= 21;
  }).map((r) => ({ item_id: r.item_id, ticker: r.ticker, score: r.score, band: r.band, seen_after_days: sightingAgeDays(r.published, r.first_seen),
    flags: JSON.parse(r.flags).filter((f) => f === "late_first_sighting" || f === "reason:stale"), title: r.title }));
  const requeued = body?.dry_run ? 0 : await requeueIds(env, picked.map((r) => r.item_id));
  if (!body?.dry_run && requeued > 0) {
    await audit(env.DB, who, { action: "requeue", target_kind: "items", target_id: "late_flags",
      after: { mode: "late_flags", graded_from: from, graded_to: to, matched: picked.length, requeued, ids: picked.map((r) => r.item_id) } });
  }
  return json({ mode: "late_flags", graded_from: from, graded_to: to, matched: picked.length, considered: rows.length, requeued, dry_run: Boolean(body?.dry_run), items: picked.slice(0, 200) });
}

// Audited (phase 1) only when it is not a dry run and changed at least one row.
async function requeue(env, body, who) {
  if (body?.mode === "late_flags") return requeueLateFlags(env, body, who);
  // ROUTE_NAMED: existing Coverage rows moved to Auxiliary with their grade carried (reroute-named.js; dry_run by default).
  if (body?.mode === "reroute_named") return rerouteNamed(env, body, who);
  if (body?.mode === "sec_excerpts") {
    const r = await refreshSecExcerpts(env, body, COVERED.tickers);
    if (!r.error && !r.dry_run && ((r.processed || 0) > 0 || (r.cleared || 0) > 0)) {
      await audit(env.DB, who, { action: "requeue", target_kind: "items", target_id: "sec_excerpts",
        after: { mode: "sec_excerpts", cleared: r.cleared, processed: r.processed, requeued: r.requeued, ids: (r.items || []).filter((i) => i.requeued).map((i) => i.item_id) } });
    }
    return json(r, r.error ? 409 : 200);
  }
  // Phase 0 gates: turns skipped rows into held rows for the daily budget (budget.js). Not before 2026-11-29; dry_run first.
  // rescueSkipped writes its own audit row (its ids span both tables).
  if (body?.mode === "rescue") {
    const r = await rescueSkipped(gateEnv(env), body, { who }); // INTAKE_DEFAULTS: the budget it reports
    return json(r, r.error ? 400 : 200);
  }
  // Phase 2: story_dup copies back as held rows (budget.js storyRelease), the dedup rollback; writes its own audit row.
  if (body?.mode === "story_release") {
    const r = await storyRelease(gateEnv(env), body, { who }); // INTAKE_DEFAULTS: the budget it reports
    return json(r, r.error ? 400 : 200);
  }
  if (body?.mode) return json({ error: "mode must be late_flags, sec_excerpts, rescue or story_release (or pass item_ids)" }, 400);
  const ids = (body?.item_ids || []).map(Number).filter(Number.isInteger).slice(0, 500);
  if (!ids.length) return json({ error: "item_ids required" }, 400);
  const requeued = await requeueIds(env, ids);
  if (requeued > 0) await audit(env.DB, who, { action: "requeue", target_kind: "items", target_id: "item_ids", after: { mode: "item_ids", requeued, ids } });
  return json({ requeued });
}

// MINUTE_TICK on or lite: an ingest runs under its pipeline's lease (minute-tick.js), so it never overlaps another
// ingest of the same cursor; a held lease gives { skipped: "lease" }. Off: fn alone, no lease statement.
const leased = (env, key, fn) => (minuteMode(env) === "off" ? fn() : underLease(env.DB, key, fn));

// What ask-file.js files a grade with: the label routes' own handlers.
const fileDeps = (env) => ({ feedback: (b, w) => feedback(env, b, w), auxFeedback: (b, w) => auxFeedback(env, b, w) });

// Phone alerts (push.js) plug in here, through the minute tick's hooks: wake-up calls only (minute-tick.js header);
// push.js keeps its own cursors, leases and unique alert and claim rows, so a missed or extra call never loses or
// repeats an alert. Push off (push-routes.js pushOn, env only): each hook returns at once, with no statement, no
// fetch and no log line, and a grade submit calls no waitUntil.
//   ARRIVALS, after each ingest of a full or minute tick that inserted rows: that pipeline's Latest stage (scope
//     coverage or aux), one push stage per such ingest. It runs inline, before the tick's later stages, so it starts no
//     new send after PUSH_ARRIVALS_BUDGET_MS or PUSH_ARRIVALS_SENDS sends; the sweep that ends the same tick sends the
//     rest. An ingest that inserted nothing (or was skipped for its lease) and the held-row release (full ticks) have
//     no stage of their own: the same sweep scans arrivals and releases, so nothing waits past the tick.
//   GRADED with a pipeline, after an accepted grade submit (in waitUntil, after the response): that pipeline's For
//     You stage (scope coverage-graded or aux-graded), the only alert path of a grade submit. It starts no new send
//     after PUSH_GRADED_BUDGET_MS or PUSH_GRADED_SENDS sends, so it ends well inside the time a response's waitUntil
//     is kept; the next tick sends the rest.
//   GRADED without a pipeline, last on every full and minute tick: the sweep (scope all): grades a submit run did not
//     finish or never had (no ctx), releases, retries, tests, alerts too old to send and expired watch rows.
// With MINUTE_TICK off only full ticks run: coverage after the ingest, aux after the aux ingest, then the sweep.
const ARRIVALS = async (env, { pipeline, result } = {}) => {
  if (!pushOn(env)) return;
  const scope = pipeline === "coverage" ? "coverage" : pipeline === "aux" ? "aux" : null;
  if (scope && Number(result?.inserted) > 0) await pushStage(env, scope, { budgetMs: PUSH_ARRIVALS_BUDGET_MS, sendCap: PUSH_ARRIVALS_SENDS });
};
const GRADED = async (env, { pipeline } = {}) => {
  if (!pushOn(env)) return;
  if (pipeline === "coverage" || pipeline === "aux") await pushStage(env, `${pipeline}-graded`, { budgetMs: PUSH_GRADED_BUDGET_MS, sendCap: PUSH_GRADED_SENDS });
  else await pushStage(env, "all");
};
const MINUTE_DEPS = { ingest, ingestAux, enrichFresh, graderFireTick, arrivals: ARRIVALS, graded: GRADED };
const wakeGraded = (env, ctx, pipeline) => { if (GRADED && pushOn(env)) ctx?.waitUntil?.(callHook(GRADED, env, { pipeline, now: Date.now() })); };

// Phase 1 audit: an admin-started run (ingest, enrich, aux-ingest, bill-lines),
// with the result's top-level numeric fields. Returns the result unchanged.
async function auditRun(env, who, job, result) {
  const after = {};
  for (const [k, v] of Object.entries(result && typeof result === "object" ? result : {})) if (typeof v === "number" && Number.isFinite(v)) after[k] = v;
  await audit(env.DB, who, { action: "admin_run", target_kind: "job", target_id: job, after });
  return result;
}

// Phase 1 audit: grades stored with the admin token (no claim needed). The
// response is read through a clone and returned unchanged; it carries no
// grade ids, and item_id stays the raw ref ("123" or "123#TICKER").
async function auditGradeOverride(env, who, kind, res) {
  try {
    const b = await res.clone().json();
    if ((b?.accepted || 0) > 0) {
      await audit(env.DB, who, { action: "grade_override", target_kind: kind, target_id: null,
        // Coverage results carry ticker, aux results entity (an undefined key is not stored).
        after: { accepted: b.accepted, results: (b.results || []).map(({ item_id, ticker, entity, score, band }) => ({ item_id, ticker, entity, score, band })) } });
    }
  } catch (e) {
    console.error("audit failed", "grade_override", kind, null);
  }
  return res;
}

// Grade ledger: what the daily checks need from this file (the valve count calls the feeds themselves).
// Phone alerts: each feed takes an optional second argument, the feed's internal options ({ onlyIds }, push.js).
const ledgerDeps = (env) => ({
  tickers: COVERED.tickers, muted: MUTED_SQL,
  feeds: { coverage: (qs, o) => feed(env, new URL(`https://zenith.internal/v1/feed?${qs}`), o),
           aux: (qs, o) => auxFeed(env, new URL(`https://zenith.internal/v1/aux/feed?${qs}`), o) },
});
// The feed handlers as the portal and the phone alerts call them (also read by tests).
export const feedHandlers = (env) => ledgerDeps(env).feeds;
// Phone alerts (push.js): what the stage needs from this file.
const pushDeps = (env) => ({ feeds: feedHandlers(env) });
// One push stage (pushTick), never throwing, with a log line (counts only) only when it did something: the cursors
// started, or a count is not zero (an idle stage logs nothing, like the minute tick). Every stage runs on the
// wall time when it starts (Date.now(), never the cron's scheduledTime: a stage late in a tick must not stamp leases
// and claims minutes in the past). limits: an arrival or grade-submit run's budgetMs and sendCap (ARRIVALS, GRADED).
const pushBusy = (r) => r.status === "started" || Object.values(r).some((v) =>
  (typeof v === "number" && v !== 0) || (v && typeof v === "object" && Object.values(v).some((n) => typeof n === "number" && n !== 0)));
async function pushStage(env, scope, limits = {}) {
  try {
    const r = await pushTick(env, pushDeps(env), { now: Date.now(), scope, ...limits });
    if (r.status !== "off" && pushBusy(r)) console.log("push", scope, JSON.stringify(r));
  } catch (e) {
    console.error("push failed", scope, e?.name || "Error");
  }
}
// A queued test goes out in the same request, after the response, through ctx.waitUntil; never with push off, and
// never without a ctx (the next tick's sweep is the fallback).
function pushSoon(env, ctx, scope) {
  if (!pushOn(env) || !ctx || typeof ctx.waitUntil !== "function") return;
  ctx.waitUntil(pushStage(env, scope));
}

// Phase 3: the portal. Handlers that live here or in auxiliary.js and tuning.js arrive through deps.
// gate: null for a request on this Worker's own address; the checked principal when the request came through the
// sign-in gate (gate-entry.js PortalEntry.handlePortal, checks in portal-gate.js).
export async function portalRequest(request, env, ctx, gate = null) {
  bindRegistry(env);
  await loadAddedForPage(env);
  const url = new URL(request.url);
  // What a copy still waits for, and whether its grader ever ran (copy-setup.js); null on the main Zenith, with no read.
  const setup = await setupState(env, COVERED.tickers), idle = await idleState(env, setup);
  return portal(request, env, url, { feedback: (b, w) => feedback(env, b, w), auxFeedback: (b, w) => auxFeedback(env, b, w),
    tickers: COVERED.tickers, muted: MUTED_SQL, wide: WIDE_LIST, ctx, recDecide: (b, w) => recDecide(env, b, w), recsOn: recsOn(env), ownerOn: ownerGradesOn(env),
    // LABEL_REMOVE: the portal's Remove label control and its POST /p/api/label-remove (label-remove.js).
    removeLabel: (k, b, w) => removeLabel(env, k, b, w), removeOn: labelRemoveOn(env),
    // The Coverage and Auxiliary tabs read the very handlers GET /v1/feed and /v1/aux/feed answer with (the app's data).
    feeds: ledgerDeps(env).feeds,
    // EARNINGS: /p/earnings reads the GET /v1/earnings handler (never a text body); its owner forms post to the action
    // handler with the portal sign-in (earnings_actions.via records portal).
    earnings: { get: (qs) => earningsRoute(env, new URL(`https://zenith.internal/v1/earnings?${qs}`)), action: (b, w) => earningsAction(env, b, w) },
    // ASK: the Ask page's reads, POST /p/api/ask and /p/api/ask/change (the portal may not reach NEWS or fetch a page itself).
    ask: { page: (o) => askPage(env, o), submit: (b, w) => askForm(env, b, w, { tickers: COVERED.tickers }), change: (b, w) => askChange(env, b, w, { tickers: COVERED.tickers }) },
    // Phone alerts: a queued test goes out in the same request (pushSoon: never with push off or without a ctx).
    pushKick: () => pushSoon(env, ctx, "tests"), pushReady: () => pushReady(env),
    copy: copyId(env), // an analyst's copy: one-time codes and no pairing; null on the main Zenith, where nothing changes
    setup, idle,
    // GRADER_SILENT: the line that grading has stopped, on every page while it lasts.
    ...(graderSilentOn(env) ? { silent: (now) => silentNotice(env, now) } : {}),
    ...(gate ? { gate } : {}) });
}

export default {
  async fetch(request, env, ctx) {
    bindRegistry(env);
    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ ok: true, service: "zenith-core", rubric_version: RUBRIC_VERSION });
    if (url.pathname === "/p" || url.pathname.startsWith("/p/") || url.pathname.startsWith("/s/")) {
      return publicPortalAnswer(request, url, env) || portalRequest(request, env, ctx);
    }
    if (url.pathname === "/m" || url.pathname.startsWith("/m/")) {
      return mobile(request, env, url, { feedback: (body, w) => feedback(env, body, w), tickers: COVERED.tickers, addLines });
    }
    const routeKey = `${request.method} ${url.pathname.startsWith("/v1/rubric") ? "/v1/rubric" : url.pathname}`;
    const allowed = ALLOW[routeKey];
    if (!allowed) return json({ error: "not found" }, 404);
    const role = roleFor(request, env);
    if (!role) return json({ error: "unauthorized" }, 401);
    if (!allowed.includes(role)) return json({ error: "forbidden" }, 403);
    const locked = await lockRefusal(env, role, routeKey); // ASK_LOCK: 409 locked while a session picks; off: no statement
    if (locked) return locked;
    const refused = RUBRIC_ROUTES.has(routeKey) ? noRubric() : null; // 409 no_rubric, before any statement or claim
    if (refused) return refused;
    await loadAddedForPage(env); // a private copy's added sources, at most a minute old; the main Zenith: nothing
    // Phase 1: who acts, for the audit log (lib.js audit).
    const who = whoFor(role, request);
    switch (routeKey) {
      case "POST /v1/queue/claim": {
        const body = await readJson(request);
        const out = await claim(env, body);
        if (pastGradesOn(env) && body?.past_grades === 1) await attachPastGrades(env, "coverage", out, { dropped: notCovered }); // PAST_GRADES=on: the past grades that fit; never throws
        else await attachRaises(env, "coverage", out); // RAISE_EXAMPLES=on: the owner's standing raises for the claimed items; never throws
        ledgerClaim(env, ctx, "coverage", body, out, who); // Grade ledger: after the response, never throws
        return json(withBanner(env, "coverage", out)); // grounding banner: only when a part is in force
      }
      case "POST /v1/grades": {
        const body = await readJson(request);
        let res;
        try { res = await submitGrades(env, body, role); } catch (e) { ledgerSubmitFailed(env, ctx, "coverage", body, e, who); throw e; }
        ledgerSubmit(env, ctx, "coverage", body, res, who); // Grade ledger: reads a clone, never throws
        gradeChecks(env, ctx, "coverage", body, res, who); // GRADE_CHECKS: after the response, reads a clone, never throws
        if (res?.ok !== false) wakeGraded(env, ctx, "coverage"); // phone alerts: For You right after the grade (GRADED); off: nothing
        return role === "admin" ? auditGradeOverride(env, who, "coverage_grades", res) : res;
      }
      // The second grading of grades given with past grades in play (again-grades.js). Works with the switch off too: what is due is finished.
      case "POST /v1/again/claim": {
        const body = await readJson(request);
        const out = await againClaim(env, body, AGAIN_DEPS);
        for (const [pipeline, part] of out.claims || []) ledgerClaim(env, ctx, pipeline, body, part, who); // Grade ledger: one per page, never throws
        return json(out.body, out.status || 200);
      }
      case "POST /v1/again/grades": {
        const out = await againSubmit(env, await readJson(request), AGAIN_DEPS);
        for (const [pipeline, sent, answer] of out.parts || []) {
          const res = json(answer);
          ledgerSubmit(env, ctx, pipeline, sent, res, who); // Grade ledger: reads a clone, never throws
          gradeChecks(env, ctx, pipeline, sent, res, who); // GRADE_CHECKS: after the response, never throws
          if (answer.accepted > 0) wakeGraded(env, ctx, pipeline); // phone alerts: one row a category and item, so none goes out twice
          if (role === "admin") await auditGradeOverride(env, who, pipeline === "aux" ? "aux_grades" : "coverage_grades", res);
        }
        return json(out.body, out.status || 200);
      }
      case "GET /v1/labels": { // OWNER_NUMBER: off = today's route (no arm, no log)
        const arm = lessonArm(env);
        const res = await labels(env, url, arm, who);
        if (arm) logArm(env, ctx, { pipeline: "coverage", arm, numbered: await numberedOf(res), who });
        return ledgerRead(env, ctx, "labels", url, res, who, arm?.at); // the read row and the arm log share one time
      }
      case "GET /v1/recent": return ledgerRead(env, ctx, "recent", url, await recent(env, url), who);
      case "GET /v1/rubric": return ledgerRead(env, ctx, "rubric", url, rubric(url), who);
      case "GET /v1/feed": return feed(env, url);
      case "POST /v1/feedback": return feedback(env, await readJson(request), who);
      case "POST /v1/feedback/remove": return removeLabel(env, "coverage", await readJson(request), who);
      case "GET /v1/stats": return stats(env);
      case "GET /v1/brief": return briefRoute(env, COVERED, url, addBriefLines);
      case "GET /v1/calendar": {
        const res = await calendarRoute(env, COVERED, url);
        if (role === "grader" || !earningsOn(env) || res.status !== 200) return res; // EARNINGS: grader bytes identical; off: not entered
        return earningsCalendar(env, res, url, COVERED); // earnings-calendar.js: adds earnings entries, fail-open (the plain route's bytes on any error)
      }
      case "GET /v1/calibration": return calibrationRoute(env, role, buildHonestCalibration); // the grader role: the earlier answer, byte for byte
      case "GET /v1/company": return companyRoute(env, url);
      case "GET /v1/registry": return registryRoute(env, url, who);
      case "GET /v1/entity": return entityRoute(env, url, who);
      case "GET /v1/registry/copy": return registryCopyRoute(env, url, request);
      case "POST /v1/admin/registry": return registryAdmin(env, await readJson(request), who);
      case "POST /v1/admin/ingest": return json(await auditRun(env, who, "ingest", await leased(env, LEASE_KEYS.coverage, () => ingest(env))));
      case "POST /v1/admin/enrich": return json(await auditRun(env, who, "enrich", await enrich(env)));
      case "POST /v1/admin/requeue": return requeue(env, await readJson(request), who);
      case "POST /v1/admin/bill-lines": return json(await auditRun(env, who, "bill-lines", await billLinesPass(env)));
      case "POST /v1/admin/story-backfill": {
        const r = await storyBackfill(env, await readJson(request));
        return r.error ? json(r, 400) : json(await auditRun(env, who, "story-backfill", r));
      }
      case "POST /v1/aux/claim": {
        const body = await readJson(request);
        const out = await auxClaim(env, body);
        if (pastGradesOn(env) && body?.past_grades === 1) await attachPastGrades(env, "aux", out, { dropped: auxDropped() }); // PAST_GRADES=on: the same for the aux claim; never throws
        else await attachRaises(env, "aux", out); // RAISE_EXAMPLES_AUX=on (with RAISE_EXAMPLES record or on): the same for the aux claim; never throws
        ledgerClaim(env, ctx, "aux", body, out, who); // Grade ledger: after the response, never throws
        return json(withBanner(env, "aux", out)); // grounding banner: only when a part is in force
      }
      case "POST /v1/aux/grades": {
        const body = await readJson(request);
        let res;
        try { res = await submitAuxGrades(env, body, role); } catch (e) { ledgerSubmitFailed(env, ctx, "aux", body, e, who); throw e; }
        ledgerSubmit(env, ctx, "aux", body, res, who); // Grade ledger: reads a clone, never throws
        gradeChecks(env, ctx, "aux", body, res, who); // GRADE_CHECKS: after the response, reads a clone, never throws
        if (res?.ok !== false) wakeGraded(env, ctx, "aux"); // phone alerts: For You right after the grade (GRADED); off: nothing
        return role === "admin" ? auditGradeOverride(env, who, "aux_grades", res) : res;
      }
      case "GET /v1/aux/recent": return ledgerRead(env, ctx, "aux_recent", url, await auxRecent(env, url), who);
      case "GET /v1/aux/labels": { // OWNER_NUMBER: off = today's route (no arm, no log)
        const arm = lessonArm(env);
        const res = await auxLabels(env, url, arm, who);
        if (arm) logArm(env, ctx, { pipeline: "aux", arm, numbered: await numberedOf(res), who });
        return ledgerRead(env, ctx, "aux_labels", url, res, who, arm?.at); // the read row and the arm log share one time
      }
      case "GET /v1/aux/feed": return auxFeed(env, url);
      case "POST /v1/aux/feedback": return auxFeedback(env, await readJson(request), who);
      case "POST /v1/aux/feedback/remove": return removeLabel(env, "aux", await readJson(request), who);
      case "POST /v1/admin/aux-ingest": return json(await auditRun(env, who, "aux-ingest", await leased(env, LEASE_KEYS.aux, () => ingestAux(env))));
      case "GET /v1/site-changes": return siteChanges(env, url);
      case "GET /v1/source-health": return sourceHealth(env);
      case "GET /v1/outages": return outagesRoute(env); // OUTAGE_LIST (read-only)
      case "POST /v1/headlines/claim": return json(await headlineClaim(env, await readJson(request)));
      case "POST /v1/headlines": return submitHeadlines(env, await readJson(request), role);
      case "POST /v1/lines/claim": return json(await claimLines(env, await readJson(request)));
      case "POST /v1/lines": return submitLines(env, await readJson(request));
      case "GET /v1/admin/lines": return json(await linesCounts(env));
      case "POST /v1/last/claim": { // ACT_RAISE: off = nothing to check, before any statement
        const body = await readJson(request);
        const { body: out, claims, status = 200 } = await lastClaim(env, body, { inUniverse: IN_UNIVERSE });
        for (const [pipeline, served] of claims) ledgerClaim(env, ctx, pipeline, { model: body?.model }, served, who); // Grade ledger: after the response, never throws
        return json(out, status);
      }
      case "POST /v1/last/answers": {
        const { body: out, parts, status = 200 } = await lastAnswers(env, await readJson(request), { covered: COVERED, inUniverse: IN_UNIVERSE });
        for (const [pipeline, sent, answer] of parts) {
          ledgerSubmit(env, ctx, pipeline, sent, json(answer), who); // Grade ledger: never throws
          wakeGraded(env, ctx, pipeline); // phone alerts, as after any grade
        }
        return json(out, status);
      }
      case "GET /v1/ops": return ops(env, { pushReady: () => pushReady(env) }); // phone alerts: the push block only while on
      case "GET /v1/source-prefs": return getSourcePrefs(env);
      case "POST /v1/source-prefs": return postSourcePrefs(env, await readJson(request), who);
      case "GET /v1/source-yield": return sourceYield(env, url);
      case "GET /v1/left-out": return url.searchParams.get("sort") === "triage" ? leftOutRanked(env, url) : leftOut(env, url); // TRIAGE: sort=triage ranks
      case "POST /v1/left-out/grade": return leftOutGrade(env, await readJson(request), who);
      case "GET /v1/near-miss": return nearMissRoute(env, url, { tickers: COVERED.tickers, muted: MUTED_SQL, wide: WIDE_LIST });
      case "GET /v1/admin/lift-preview": return liftPreview(env, url, { tickers: COVERED.tickers, muted: MUTED_SQL, demoted: DEMOTED_SQL, demotePoints: DEMOTE_POINTS });
      case "GET /v1/scale": return scaleRoute();
      case "GET /v1/tune/state": return tuneStateRoute(env, url, who);
      case "GET /v1/expansion/candidates": return expansionCandidates(env, url);
      case "POST /v1/expansion/decide": return expansionDecide(env, await readJson(request), role, who);
      case "POST /v1/expansion/compiled": return expansionCompiled(env, await readJson(request), role, who);
      case "GET /v1/recs": return recsRoute(env, url, who);
      case "POST /v1/admin/recs/sec-seed": return recsOff(env) ?? recSecSeedRoute(env, await readJson(request), who);
      case "POST /v1/admin/recs/probe": return recsOff(env) ?? recProbeRoute(env, await readJson(request), who);
      case "POST /v1/recs/decide": return recsOff(env) ?? recDecide(env, await readJson(request), who);
      // Zenith show (phase 0)
      case "GET /v1/news-ops": return newsOps(env);
      case "GET /v1/recall": return recallRoute(env, url, role);
      case "POST /v1/admin/recall": return recallLoad(env, await readJson(request), who);
      // Grade ledger: the admin backfills and daily checks (ledger-admin.js). Dry unless dry_run is false; a real run is audited, counts only,
      // also one that failed part way (its 400 answer carries dry_run false and the counts of what landed).
      case "POST /v1/admin/ledger": {
        const r = await ledgerAdmin(env, await readJson(request), ledgerDeps(env));
        const out = r.dry_run === false ? await auditRun(env, who, `ledger-${r.action}`, r) : r;
        return json(out, r.error ? 400 : 200);
      }
      case "GET /v1/ledger": return ledgerRoute(env, url, who);
      // Phase 2: the golden-set replay (replay.js).
      case "POST /v1/replay/claim": return json(await groundReplayClaim(env, await replayClaim(env, await readJson(request)), ctx)); // GROUND_REPLAY: grounding arms only
      case "POST /v1/replay/grades": { const body = await readJson(request); const res = await replaySubmit(env, body, role); groundReplayAfter(env, ctx, body, res); return res; } // GROUND_REPLAY: after the response, never throws
      case "GET /v1/replay": return replayRoute(env, url, role);
      case "POST /v1/admin/replay": return adminReplay(env, await readJson(request), who);
      case "POST /v1/admin/golden": return goldenLoad(env, await readJson(request), who);
      case "GET /v1/replay/pack": return packRoute(env, url); // sealed rubric copies (packs.js)
      case "GET /v1/admin/packs": return packsList(env);
      case "GET /v1/compare": return compareRoute(env, url); // automatic checks (compare.js), read-only
      case "POST /v1/admin/compare": return compareAdmin(env, await readJson(request), who); // arms tests only (replay.js armTest)
      case "POST /v1/admin/packs": return packsUpload(env, await readJson(request), who);
      case "GET /v1/admin/replay-ground": return replayGroundRoute(env, url); // GROUND_REPLAY report (read-only)
      case "GET /v1/rare": return rareRoute(env, url, { muted: MUTED_SQL, universe: IN_UNIVERSE });
      case "GET /v1/search": return searchRoute(env, url, { tickers: COVERED.tickers, muted: MUTED_SQL });
      case "GET /v1/item": return itemRoute(env, url, { tickers: COVERED.tickers, muted: MUTED_SQL, wide: WIDE_LIST, who });
      case "GET /v1/admin/raise-examples": return raiseExamplesRoute(env, url); // RAISE_EXAMPLES (read-only)
      case "GET /v1/archive": return archiveRoute(env, url, { tickers: COVERED.tickers, muted: MUTED_SQL, who });
      case "POST /v1/admin/grade-checks": { const r = await gradeChecksAdmin(env, await readJson(request)); return json(r.status === 200 && r.body.dry_run === false ? await auditRun(env, who, "grade-checks", r.body) : r.body, r.status); } // a real run is audited, counts only
      case "GET /v1/admin/doc": return docRoute(env, url, { who }); // Document store (DOC_STORE)
      case "GET /v1/admin/trust": return trustRoute(env, url, { who }); // Trust texts (read-only)
      case "POST /v1/more": return moreRoute(env, await readJson(request), { who, role, ctx }); // MORE_READS (more-route.js)
      case "POST /v1/admin/golden-docs": return goldenDocsRoute(env, await readJson(request), who); // Golden documents (golden-docs.js)
      case "GET /v1/admin/earnings": return earningsAdminRoute(env, url); // EARNINGS: read-only views, never a text body (earnings-admin.js)
      case "POST /v1/admin/earnings": return earningsAdmin(env, await readJson(request), { covered: COVERED, companies: COMPANIES }); // EARNINGS: writes earnings_* only (earnings-admin.js)
      case "POST /v1/earnings/claim": return earningsClaim(env, request, { who, companies: COMPANIES }); // EARNINGS: 409 unless summarize; reads its own capped body
      case "POST /v1/earnings/summary": return earningsSummary(env, request); // EARNINGS: 409 unless summarize; body over 256 KB is 413
      case "GET /v1/earnings": return earningsRoute(env, url); // EARNINGS: 409 while off; never a text body
      case "POST /v1/earnings/action": return earningsActionRoute(env, request, who); // EARNINGS: 409 while off (no statement); reads its own capped body
      case "POST /v1/admin/push-moved": return pushMoved(env, await readJson(request), who); // PORTAL_PUBLIC: push_subs revoke columns only (push-moved.js)
      case "POST /v1/admin/portal-code": return portalCodeRoute(request, env, who, { copy: copyId(env) }); // One-time sign-in codes: portal_codes only (portal-codes.js)
      case "POST /v1/admin/logo": return logoAdmin(env, await readJson(request), who); // Eclipse: writes the logos table only (logo-admin.js)
      case "GET /v1/ask": return askRoute(env, url, who); // ASK (read-only)
      case "POST /v1/ask/take": return askTake(env, await readJson(request));
      case "POST /v1/ask/try": return askTry(env, await readJson(request));
      case "POST /v1/ask/answer": return askAnswer(env, await readJson(request));
    }
    return json({ error: "not found" }, 404);
  },
  async scheduled(event, env, ctx) {
    bindRegistry(env);
    opsBeat(env, event, ctx); // OPS_TOKEN unset: nothing (ops-health.js)
    // MINUTE_TICK: the every-minute cron's other minutes run the minute tick (minute-tick.js); off: nothing at all.
    if (!isReportCron(event.cron) && tickKind(event, env) === "minute") {
      if (minuteMode(env) === "off") return;
      ctx.waitUntil(feedPull(env).then(() => minuteTick(env, { tickStart: Date.now(), deps: MINUTE_DEPS })).then(() => undatedBack(env)).catch((e) => console.error("minute failed", e?.stack || e))
        .then(() => askTick(env, { tickers: COVERED.tickers })).then(() => fileGrades(env, fileDeps(env))).then(() => pickTick(env, { pushReady: () => pushReady(env) })).then(() => findTick(env)));
      return;
    }
    ctx.waitUntil((async () => {
      // Brief and calibration crons (both EST and EDT candidates; brief.js keeps the right one).
      if (isReportCron(event.cron)) {
        await loadAddedForPage(env);
        try { console.log("reports", JSON.stringify(await runReportSlots(env, COVERED, event.scheduledTime))); } catch (e) { console.error("reports failed", e?.stack || e); }
        return;
      }
      // The full tick. MINUTE_TICK on or lite: both ingests under their leases (a held lease logs { skipped: "lease" }).
      await feedPull(env); // a private copy's news, first (feed-pull.js; it never throws)
      const tickStart = Date.now();
      let cov = null, aux = null, released = null;
      try { cov = await leased(env, LEASE_KEYS.coverage, () => ingest(env)); console.log("ingest", JSON.stringify(cov)); } catch (e) { console.error("ingest failed", e?.stack || e); }
      await callHook(ARRIVALS, env, { pipeline: "coverage", result: cov, now: tickStart });
      // Delivery before enrich: a slow excerpt or PDF read must never cost a tick's Lead pushes.
      try { console.log("delivery", JSON.stringify(await deliveryTick(env, COVERED))); } catch (e) { console.error("delivery failed", e?.stack || e); }
      try { console.log("enrich", JSON.stringify(await enrich(env))); } catch (e) { console.error("enrich failed", e?.stack || e); }
      // Bill autonomy lines: one bill a tick, read after the excerpts (bill-lines.js).
      try { console.log("bill lines", JSON.stringify(await billLinesPass(env))); } catch (e) { console.error("bill lines failed", e?.stack || e); }
      // Auxiliary names last, on their own: coverage is always served first.
      try { aux = await leased(env, LEASE_KEYS.aux, () => ingestAux(env)); console.log("aux ingest", JSON.stringify(aux)); } catch (e) { console.error("aux ingest failed", e?.stack || e); }
      await callHook(ARRIVALS, env, { pipeline: "aux", result: aux, now: tickStart });
      await askTick(env, { tickers: COVERED.tickers }); // ASK: reads that stopped, and sent articles that no list held yet (ask-send.js; off: no statement)
      await fileGrades(env, fileDeps(env)); // ASK_EXAMPLES: the analyst's grades on articles Zenith has graded (ask-file.js; off: no statement)
      await compareWithFeed(env); // a private copy's added sources (added-upkeep.js; neither throws); the main Zenith: no statement
      await undatedBack(env);
      // Phase 0 gates: war.gov digests get their text from the bulletin feed (wargov.js).
      try { console.log("wargov excerpts", JSON.stringify(await enrichAuxWargov(env))); } catch (e) { console.error("wargov excerpts failed", e?.stack || e); }
      // Phase 2: orphaned story copies, once a UTC day on the 00:00-00:04 tick (budget.js storyOrphans).
      if (isStoryOrphanTick(event.scheduledTime)) {
        try { console.log("story orphans", JSON.stringify(await storyOrphans(env, { now: event.scheduledTime }))); } catch (e) { console.error("story orphans failed", e?.stack || e); }
      }
      // The open copies of a story whose first copy is never opened (budget.js; a private copy only).
      try { const freed = await freeCopies(env, { now: event.scheduledTime }); if (freed) console.log("closed story copies", JSON.stringify(freed)); } catch (e) { console.error("closed story copies failed", e?.stack || e); }
      // Phase 0 gates: release held rows under the daily grading budget (budget.js).
      // INTAKE_DEFAULTS: an unset GATE_* secret reads as the no-ceiling value (intake-gates.js).
      try { released = await releaseHeld(gateEnv(env)); console.log("gate budget", JSON.stringify(released)); } catch (e) { console.error("gate budget failed", e?.stack || e); }
      await callHook(ARRIVALS, env, { pipeline: "release", result: released, now: tickStart });
      // Phase 2 Part A: shadow read of aux record and issuer pages (aux-text.js); AUX_TEXT_PER_TICK=0 stops it.
      try { console.log("aux text", JSON.stringify(await enrichAuxText(env))); } catch (e) { console.error("aux text failed", e?.stack || e); }
      // One-time aux-entity backfill into the expansion queue (D4); a no-op once done.
      try { console.log("expansion backfill", JSON.stringify(await expansionBackfill(env))); } catch (e) { console.error("expansion backfill failed", e?.stack || e); }
      // Phase 3 Part E: the 07:00 ET brief, stored once a weekday (brief-store.js); no D1 call outside Mon-Fri 07:00-09:59 ET.
      try { console.log("brief store", JSON.stringify(await briefStoreTick(env, COVERED, { now: event.scheduledTime }))); } catch (e) { console.error("brief store failed", e?.stack || e); }
      // SEC party extraction into the expansion queue (Part B), last: it takes the
      // SEC lease after the excerpt pass has finished, and stops on 403/429.
      try { console.log("sec parties", JSON.stringify(await secParties(env))); } catch (e) { console.error("sec parties failed", e?.stack || e); }
      // Phase 4 entity tags (tagger.js): silent, bounded, fail-open; off unless ENTITY_TAGS=on.
      try { const r = await entityTagTick(env, { now: event.scheduledTime }); if (r.ran) console.log("entity tags", JSON.stringify(r)); }
      catch (e) { console.warn("entity tags unavailable", String(e?.message || e).slice(0, 200)); }
      // Phase 4 recommendations (recommend.js): silent, bounded (probes <= 12 s), fail-open; off unless RECS=on.
      try { const r = await recommendTick(env, { now: event.scheduledTime }); if (r.ran) console.log("recommend", JSON.stringify(r)); }
      catch (e) { console.warn("recommend unavailable", String(e?.message || e).slice(0, 200)); }
      // TRIAGE: the intake stages (intake-stages.js): silent, fail-open.
      try { await intakeStages(env, { now: event.scheduledTime }); } catch (e) { console.warn("intake stages unavailable", String(e?.message || e).slice(0, 200)); }
      // Grade ledger: the daily reconciliation, in three short windows from 00:50 UTC (ledger-checks.js).
      // Outside them: no D1 call and no log line.
      if (isLedgerTick(event.scheduledTime)) {
        try { const r = await ledgerTick(env, { now: event.scheduledTime, ...ledgerDeps(env) }); if (r.ran) console.log("ledger", JSON.stringify(r)); }
        catch (e) { console.warn("ledger: tick unavailable", String(e?.message || e).slice(0, 200)); }
      }
      // Document store (DOC_STORE): the text stages, last in the tick and silent (text-stages.js).
      try { await textStages(env, { now: event.scheduledTime }); } catch (e) { console.warn("text stages unavailable", String(e?.message || e).slice(0, 200)); }
      // RAISE_EXAMPLES: keep each owner raise as a standing example; silent, fail-open (raise-examples.js).
      try { await raiseExamplesTick(env, { now: event.scheduledTime }); } catch (e) { console.warn("raise examples unavailable", e?.name || "Error"); }
      // The owner's answer key, record only: one version a night, 04:20-04:24 UTC; outside it no D1 call and no log (answer-key.js).
      if (isAnswerKeyTick(event.scheduledTime)) {
        try { const r = await answerKeyTick(env, { now: event.scheduledTime }); if (r.ran) console.log("answer key", JSON.stringify(r)); }
        catch (e) { console.warn("answer key unavailable", String(e?.message || e).slice(0, 200)); }
      }
      // Evaluation step 4: automatic checks, the daily sentinel and the watches (compare.js); every switch off (the default): no statement and no log.
      try { const r = await compareTick(env, { now: event.scheduledTime }); if (r.ran && r.changed) console.log("compare", JSON.stringify(r)); }
      catch (e) { console.warn("compare unavailable", String(e?.message || e).slice(0, 200)); }
      // EARNINGS: earnings release detection, transcript polling and routine fires (earnings-tick.js): silent, bounded, fail-open; off unless EARNINGS is detect or summarize.
      try { const r = await earningsTick(env, { now: event.scheduledTime }); if (r.ran && r.changed) console.log("earnings", JSON.stringify(r)); }
      catch (e) { console.warn("earnings unavailable", String(e?.message || e).slice(0, 200)); }
      // OUTAGE_LIST: once a day from 17:00 New York time, the news sources that are out (outage-list.js; never throws). Before 17:00: no statement.
      await outageListTick(env);
      // GRADER_FIRE: start the grader routine early for priority rows (grader-fire.js); off (the default): no statement and no log.
      try { const r = await graderFireTick(env); if (r.ran && r.changed) console.log("grader fire", JSON.stringify(r)); }
      catch (e) { console.warn("grader fire unavailable", String(e?.message || e).slice(0, 200)); }
      await graderSilentTick(env, { push: { ready: pushReady, tick: pushTick } }); // GRADER_SILENT: grading has stopped, or is back (grader-silent.js; it never throws); off: no statement
      await opsWatchdog(env); // the alarm checker has gone silent (ops-alert.js); OPS_TOKEN unset, or a private copy: nothing
      // Phone alerts: the sweep, last on every tick as on minute ticks (GRADED above; push off: nothing).
      await callHook(GRADED, env, { now: tickStart });
      await pickTick(env, { pushReady: () => pushReady(env) }); // ASK_EXTEND: the places that were picked (ask-apply.js; not on: no statement)
      await findTick(env); // ASK_EXTEND: after everything else, because it can take minutes (ask-extend.js; not on: no statement)
    })());
  },
};
