// Golden-set replay (phase 2, migration 0018): grade a frozen set of test items
// under a rubric version, in the routine's idle runs only, and judge the
// result before a rubric change goes live. Golden expectations live only in
// zenith-db (golden_items.expect), loaded by admin; this public repo holds the
// mechanism, never the set.
//   grader: POST /v1/replay/claim {limit, run_id, local: {live, candidate}}
//           POST /v1/replay/grades {claim_id, run_id, rubric_version, model, grades}
//   app   : GET /v1/replay (counts and a verdict only; admin also gets the
//           reasons and, with ?detail=1, every pair)
//   admin : POST /v1/admin/replay {action: "arm" | "abort", ...}
//           POST /v1/admin/golden {items, replace?, dry_run?}
// A replay never writes items, grades, aux_grades, expansion_candidates or runs,
// never uses the daily grading budget (budget.js) and makes no fetch. Its own
// caps: REPLAY_DAILY grades a UTC day (secret override; 0 stops every replay
// claim), REPLAY_WEEKLY in any 7 days, REPLAY_BATCH a claim.
// Evaluation redesign step 2:
//   sealed copies (packs.js, switch REPLAY_PACKS, on unless "off"): a replay validates
//     with its own stored rubric copy when the deployed bundle no longer holds its
//     version, so a rubric deploy leaves an armed replay armed (it is aborted only
//     when neither the bundle nor a verified copy holds its version), and a claim
//     from a checkout on another version is served when the CLI grades from the
//     sealed copy ({pack: true}) and one is stored. A copy that cannot be read just now
//     (a passing database error) never aborts: the replay stays armed, the claim answers
//     reason pack_unavailable and a submit 503.
//   the drained tail (switch REPLAY_TAIL, on unless "off"): a claim in any run once
//     its live passes are over: the run's first test claim needs no claimable live
//     coverage row and the aux queue under REPLAY_AUX_GUARD; its second and third
//     need no claimable coverage or aux item at all; none after REPLAY_RUN_CLAIMS
//     claims or REPLAY_BOX_MINUTES after the run's first test claim (replay_runs,
//     0055). Each grade records whether its run graded live news first (live_first).
//     REPLAY_TAIL=off: today's rule, a claim only in a run that claimed and graded
//     no live news, while no live coverage row is claimable and the aux queue is
//     under REPLAY_AUX_GUARD.
// Evaluation redesign step 3, many tests at once (switch REPLAY_MANY, on unless "off";
// needs migration 0056, read by the presence of replay_items; before it, or off, every
// rule below is today's):
//   items are copied into replay_items when a test is armed, and the test reads only its
//     copy, so the golden set (admin/golden) and its documents (admin/golden-docs) can be
//     edited while tests run; several tests may be armed at once, claimed oldest first;
//   each grading run is bound to one rubric version, the version of its first test claim
//     (replay_run_versions): a run never receives items from two versions;
//   a submit finds its test by claim id (index replay_queue_claim);
//   each test grade records its fingerprint (replay_grade_prints, replay_prints): a hash of
//     the CLI's GRADER.md grading steps and its own source (sent by the CLI), the model and
//     whether the run graded live news first;
//   pacing is settings (replaySettings): REPLAY_BATCH (20), REPLAY_DAILY (20), REPLAY_WEEKLY (100),
//     REPLAY_RUN_CLAIMS (3), REPLAY_BOX_MINUTES (25). The daily and weekly ceilings start at today's 20 and 100: one
//     test run is measured first, then they are raised by setting the secrets (planned starting point 400 and 2800,
//     REPLAY_DAILY_PLANNED / REPLAY_WEEKLY_PLANNED); GET /v1/replay shows the ceilings in force. A claim that
//     serves items carries `pacing: {run_claims, box_minutes}` only when one differs from its default, so the CLI
//     follows a raised setting (a default claim answers today's bytes);
//   retention keeps by kind and age (RETAIN_DAYS), never an armed or pinned test, a test
//     that is the base or pair of a kept test (or of its grounding arm), or the last noise run;
//   "two reds in a row on one change" (change_key) replaces the cap of 3 candidate tests per
//     base; GOLDEN_MAX is 256; an arm may draw a stratified sample of its scope (sample).
// Evaluation redesign step 4, automatic checks (compare.js, migration 0057; every rule below applies only to tests
// that compare.js arms, so a test armed by hand behaves as in step 3):
//   armTest() arms one arm of a check: a test on a stored version, on golden items chosen by the check (or copied
//     from another test, for a confirm arm), tagged with its check (compare_arms, 0057);
//   a test armed with twice grades 1 card in 5 twice (pass 2 queued once pass 1 is graded), for per-item noise;
//   the timing rule: an old-versus-new arm (purpose check) is served after live news (the drained tail) only once the
//     same-against-itself run found tail grades within the noise (COMPARE_TAIL: auto, the default; on; off).
import COVERED from "./covered.json";
import { RUBRIC_VERSION, CORE, INDUSTRY, MATCH, CANDIDATE_VERSION, CANDIDATE_FLOORS, CANDIDATE_INDUSTRY, CANDIDATE_SCOPE } from "./rubric.generated.js";
import { json, nowIso, normalizeGrade, parseItemRef, parseFloors, sightingAgeDays, phraseRegex, LEASE_MINUTES, MAX_ATTEMPTS, chunk, audit, routeNamedOn } from "./lib.js";
import { coverageClaimableSql, auxClaimableSql, STUB_READ_HOLD_MINUTES } from "./claimable.js";
import { HOLD_MINUTES } from "./bill-lines.js";
import { WARGOV_HOLD_MINUTES } from "./wargov.js";
import { auxTextShown } from "./text-class.js";
import { AUX_TEXT_HOLD_MINUTES } from "./aux-text.js";
import { isBlockPage } from "./excerpt.js";
import { headlineOnly } from "./no-open.js";
import { isOfficialRecord } from "./records.js";
import { avFloorDue } from "./av-report.js";
import { packsOn, loadPack, loadPackSafe, ensureBundlePack } from "./packs.js";

// Today's pacing (before 0056, or REPLAY_MANY=off), and step 3's defaults. Step 3 keeps today's daily and weekly
// ceilings until one test run is measured; raising them to the planned values is an explicit secret change.
export const LEGACY_PACING = Object.freeze({ batch: 10, daily: 20, weekly: 100 });
export const REPLAY_BATCH = 20;
export const REPLAY_DAILY = LEGACY_PACING.daily;
export const REPLAY_WEEKLY = LEGACY_PACING.weekly;
export const REPLAY_DAILY_PLANNED = 400;
export const REPLAY_WEEKLY_PLANNED = 2800;
export const REPLAY_AUX_GUARD = 30;
export const GOLDEN_MAX = 256;
export const LEGACY_GOLDEN_MAX = 64;
export const REPLAY_ITERATIONS = 3;
export const REPLAY_KEEP = 20;
export const GUARD_CEILING = 39;
// R3b, R5, R6 tolerances (see verdict()).
export const REPORT_MISSES = 2;
export const ANCHOR_MISSES_MIN = 3;
export const ANCHOR_SLACK = 2;
export const ANCHOR_MAX_GAP = 20;
export const REGRESSIONS_MAX = 3;
export const NOISE_POINTS = 7;
// The drained tail (REPLAY_TAIL): test claims a run may make, and the run's test box (defaults; settings).
export const REPLAY_RUN_CLAIMS = 3;
export const REPLAY_BOX_MINUTES = 25;
// Step 3: "two reds in a row on one change" asks for the owner's review before another try.
export const REDS_IN_A_ROW = 2;
// Step 3 retention: days after a test finished (armed, when it never did) that it is kept, by class.
export const RETAIN_DAYS = Object.freeze({ aborted: 14, candidate: 60, baseline: 90, noise: 180 });
export const RETAIN_DELETE_MAX = 10; // tests deleted by one arm
export const RUN_BIND_DAYS = 2; // replay_run_versions rows kept
const PURPOSES = ["check", "noise", "sentinel"];
// Step 4: the share of a twice test's cards graded twice (1 in TWICE_EVERY).
export const TWICE_EVERY = 5;
const HEX16 = /^[0-9a-f]{16}$/;

const CLASSES = ["anchor", "recall", "ladder", "holdout", "guard"];
const BASES = ["core11", "sheet", "rule", "auditor", "owner"];
const FIRST_SEEN_RULES = ["published_plus_1h", "real"];
const SCOPES = ["full", "sheets", "guards", "retry"];
const FINISHED = ["done", "passed", "failed", "aborted"];
const DAY = 86_400_000;
const LIVE_FLOORS = parseFloors(CORE);

// REPLAY_MANY (Worker secret): on unless "off".
export function manyOn(env) { return String(env?.REPLAY_MANY ?? "").trim().toLowerCase() !== "off"; }
// Whether migration 0056 is applied (replay_items exists): remembered once true, asked again while not.
const migrated = new WeakMap();
async function hasCopies(db) {
  if (migrated.get(db)) return true;
  let ok = false;
  try { ok = Boolean(await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'replay_items'").first()); }
  catch { ok = false; }
  if (ok) migrated.set(db, true);
  return ok;
}
// Step 3's rules are in force: the switch is on and 0056 is applied.
export async function manyMode(env) { return manyOn(env) && Boolean(env?.DB) && await hasCopies(env.DB); }

// The pacing in force: step 3's defaults (today's before 0056 or with REPLAY_MANY=off; the ceilings today's in both), each
// overridable by its Worker secret: REPLAY_DAILY / REPLAY_WEEKLY (whole numbers; 0 stops every
// replay claim), REPLAY_BATCH (1-50), REPLAY_RUN_CLAIMS (1-10), REPLAY_BOX_MINUTES (5-120).
export function replaySettings(env = {}, many = true) {
  const read = (v, dflt, lo, hi) => {
    const n = Number(v);
    return v != null && v !== "" && Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
  };
  // Before 0056 or switched off: today's object and bounds, unchanged.
  if (!many) return { daily: read(env.REPLAY_DAILY, LEGACY_PACING.daily, 0, 1000), weekly: read(env.REPLAY_WEEKLY, LEGACY_PACING.weekly, 0, 1000), batch: LEGACY_PACING.batch };
  return { daily: read(env.REPLAY_DAILY, REPLAY_DAILY, 0, 5000), weekly: read(env.REPLAY_WEEKLY, REPLAY_WEEKLY, 0, 35000), batch: read(env.REPLAY_BATCH, REPLAY_BATCH, 1, 50),
    run_claims: read(env.REPLAY_RUN_CLAIMS, REPLAY_RUN_CLAIMS, 1, 10), box_minutes: read(env.REPLAY_BOX_MINUTES, REPLAY_BOX_MINUTES, 5, 120) };
}

// The bundled versions and validation inputs: live for a baseline, the
// candidate overlay for a candidate (null when no candidate is bundled).
// `bundle` is for tests.
export function bundleFor(kind, bundle = BUNDLE) {
  if (kind === "candidate") {
    return bundle.candidate.version ? { version: bundle.candidate.version, floors: bundle.candidate.floors || {}, industry: bundle.candidate.industry || {} } : null;
  }
  return { version: bundle.live.version, floors: bundle.live.floors, industry: bundle.live.industry || {} };
}
// REPLAY_TAIL (Worker secret): on unless "off".
export function tailOn(env) { return String(env?.REPLAY_TAIL ?? "").trim().toLowerCase() !== "off"; }

// A sealed copy that could not be read just now (a passing database error, not a
// missing or failed copy): the replay stays armed and only this request is refused.
// .replay is the armed row (without .rubric).
export class PackUnavailable extends Error {
  constructor(replay, cause) { super(`pack_unavailable: ${String(cause?.message ?? cause).slice(0, 200)}`); this.replay = replay; }
}

// The rubric a replay validates with: the bundle while it holds the replay's
// version, else the replay's verified sealed copy (packs.js), else null (no copy
// stored, before migration 0055, or a copy that fails its check). Throws
// PackUnavailable when reading the copy fails, so a passing error never aborts.
async function replayRubric(db, replay, { bundle, packs }) {
  const b = bundleFor(replay.kind, bundle);
  if (b && b.version === replay.rubric_version) return { ...b, source: "bundle" };
  if (!packs) return null;
  let p;
  try { p = await loadPack(db, replay.rubric_version); }
  catch (e) {
    try { console.warn("replay: sealed copy unavailable", String(e?.message ?? e).slice(0, 200)); } catch { /* never throws */ }
    throw new PackUnavailable(replay, e);
  }
  return p?.ok ? { version: p.version, floors: p.floors, industry: p.industry, source: "pack" } : null;
}

const BUNDLE = {
  live: { version: RUBRIC_VERSION, floors: LIVE_FLOORS, industry: INDUSTRY },
  candidate: { version: CANDIDATE_VERSION, floors: CANDIDATE_FLOORS, industry: CANDIDATE_INDUSTRY, scope: CANDIDATE_SCOPE },
};

const parse = (s, dflt) => { try { return s == null ? dflt : JSON.parse(s); } catch { return dflt; } };
const splitList = (v) => (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim().toUpperCase()).filter(Boolean);
const utcMidnight = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };

// The armed replay, or null, with .rubric: what it validates with (the bundle
// or its sealed copy). An armed replay whose version is neither bundled (the
// live rubric or the candidate moved) nor stored as a verified sealed copy is
// aborted here, so a replay never goes on without its rubric text. When its
// copy cannot be read just now it stays armed and PackUnavailable is thrown.
export async function armedReplay(db, { now = Date.now(), bundle = BUNDLE, packs = false } = {}) {
  const r = await db.prepare("SELECT * FROM replays WHERE status = 'armed' ORDER BY armed_at DESC LIMIT 1").first();
  if (!r) return null;
  const rubric = await replayRubric(db, r, { bundle, packs });
  if (rubric) return { ...r, rubric };
  await db.prepare("UPDATE replays SET status = 'aborted', finished_at = ?, summary = ? WHERE id = ? AND status = 'armed'")
    .bind(nowIso(now), JSON.stringify({ verdict: "aborted", reason: "rubric_version_not_bundled" }), r.id).run();
  return null;
}
// The armed replay's row for a caller that needs only to know one is armed (admin
// arm and abort, the golden load): a copy that cannot be read just now still counts as armed.
async function armedRow(db, opts) {
  try { return await armedReplay(db, opts); }
  catch (e) { if (e instanceof PackUnavailable) return e.replay; throw e; }
}

const ABORT_SQL = "UPDATE replays SET status = 'aborted', finished_at = ?, summary = ? WHERE id = ? AND status = 'armed'";
// Step 3: every armed test, oldest first, each with .rubric (the bundle or its sealed copy). A test
// whose version is neither bundled nor stored as a verified copy is aborted here; one whose copy cannot
// be read just now stays armed and is listed with .unavailable (and no .rubric).
async function armedList(db, { now, bundle, packs }) {
  const rows = (await db.prepare("SELECT * FROM replays WHERE status = 'armed' ORDER BY armed_at, id").all()).results || [];
  const out = [];
  for (const r of rows) {
    let rubric;
    try { rubric = await replayRubric(db, r, { bundle, packs }); }
    catch (e) {
      if (!(e instanceof PackUnavailable)) throw e;
      out.push({ ...r, unavailable: true });
      continue;
    }
    if (rubric) { out.push({ ...r, rubric }); continue; }
    await db.prepare(ABORT_SQL).bind(nowIso(now), JSON.stringify({ verdict: "aborted", reason: "rubric_version_not_bundled" }), r.id).run();
  }
  return out;
}

// Where a test's items are read: its copy (replay_items, step 3) once copied, else golden_items (a
// test armed before 0056). The copy's columns are golden_items' without the note; golden_id is the id.
export const COPY_COLS = ["universe_id", "code", "class", "basis", "ticker", "source_key", "role", "affects", "title", "url", "published",
  "first_seen", "first_seen_rule", "excerpt", "excerpt_status", "admit", "expect", "ref"];
const copiedOf = (replay) => Number(replay?.copied) === 1;
function itemsOf(replay, q = "q") {
  return copiedOf(replay)
    ? { join: `JOIN replay_items g ON g.replay_id = ${q}.replay_id AND g.golden_id = ${q}.golden_id`, cols: `g.golden_id AS id, ${COPY_COLS.map((c) => `g.${c}`).join(", ")}`, id: "g.golden_id" }
    : { join: `JOIN golden_items g ON g.id = ${q}.golden_id`, cols: "g.*", id: "g.id" };
}

// Grades counted toward the caps since `since`: distinct (replay, item, pass).
async function gradedSince(db, since) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM (SELECT DISTINCT replay_id, golden_id, pass FROM replay_grades WHERE graded_at >= ?)").bind(since).first();
  return r?.n || 0;
}

// The work counted toward a cap since `sinceMs`: the larger of the grades
// stored and the claims of queue rows last claimed in that window (claim time
// = claimed_until minus the lease; kept after grading) or still on lease. Each
// such row counts its attempts, so a claim never submitted, or whose grades
// were all rejected, still counts after its lease ends, and so does every
// reclaim of it. In the normal flow (one attempt a row) this is one per claim.
async function usedSince(db, sinceMs, now) {
  const graded = await gradedSince(db, nowIso(sinceMs));
  const claimed = (await db.prepare("SELECT COALESCE(SUM(attempts), 0) AS n FROM replay_queue WHERE claimed_until >= ?1 OR (state = 'claimed' AND claimed_until >= ?2)")
    .bind(nowIso(sinceMs + LEASE_MINUTES * 60_000), nowIso(now)).first())?.n || 0;
  return Math.max(graded, claimed);
}

// The claimed fields of a golden item, as the coverage claim prints them;
// never expect, class, basis, code, ref, note, first_seen_rule or pass.
// floors: those of the test's own rubric, which its grades are checked against (floor_due: av-report.js).
function claimItem(g, floors) {
  const due = avFloorDue(g, floors);
  return {
    item_id: g.id, ticker: g.ticker, source_key: g.source_key, role: g.role ?? null, affects: g.affects ?? null,
    title: g.title, url: g.url ?? null, published: g.published ?? null, first_seen: g.first_seen,
    seen_after_days: sightingAgeDays(g.published, g.first_seen), admit: g.admit ?? null,
    record: isOfficialRecord({ source_key: g.source_key, url: g.url }), excerpt: g.excerpt ?? null, excerpt_status: g.excerpt_status ?? null,
    ...(due ? { floor_due: due } : {}), ...(headlineOnly(g) ? { no_open: true } : {}),
  };
}

// POST /v1/replay/claim. Returns {items: [], reason} (HTTP 200) on the first
// rule that holds, else up to min(limit, batch, caps left) queue rows of one test.
// Step 3: the armed tests are tried oldest first, among those this CLI can grade
// and, once the run made a test claim, those on the run's rubric version.
export async function replayClaim(env, body, { now = Date.now(), bundle = BUNDLE } = {}) {
  const db = env.DB;
  const empty = (reason, extra = {}) => ({ items: [], reason, ...extra });
  const packs = packsOn(env);
  const many = await manyMode(env);
  let list;
  if (many) list = await armedList(db, { now, bundle, packs });
  else {
    let one;
    try { one = await armedReplay(db, { now, bundle, packs }); }
    catch (e) { if (e instanceof PackUnavailable) return empty("pack_unavailable"); throw e; }
    list = one ? [one] : [];
  }
  if (!list.length) return empty("none_armed");
  const ready = list.filter((r) => !r.unavailable);
  if (!ready.length) return empty("pack_unavailable");
  const local = body?.local && typeof body.local === "object" ? body.local : {};
  let servable = [];
  for (const replay of ready) {
    // A replay on the deployed version gets its sealed copy now (once per
    // isolate), so a later rubric deploy finds it stored. Fail-open.
    if (packs && replay.rubric.source === "bundle" && replay.rubric_version === bundle.live.version) await ensureBundlePack(env, { version: replay.rubric_version });
    const localVersion = replay.kind === "candidate" ? local.candidate : local.live;
    // A checkout on another version is served only to a CLI that grades from the
    // sealed copy ({pack: true}) when a verified copy of the replay's version is stored.
    if (localVersion === replay.rubric_version || (packs && body?.pack === true && (await loadPackSafe(db, replay.rubric_version))?.ok)) servable.push(replay);
  }
  if (!servable.length) return empty("checkout_mismatch", { rubric_version: ready[0].rubric_version, kind: ready[0].kind });
  // The coverage claim always writes its runs row (index.js claim), so a
  // missing row means the run did not claim coverage first.
  const runId = String(body?.run_id || "").slice(0, 80);
  const run = runId ? await db.prepare("SELECT claimed, graded FROM runs WHERE id = ?").bind(runId).first() : null;
  if (!run) return empty("busy_run");
  const tail = tailOn(env);
  const caps = replaySettings(env, many);
  const runClaims = caps.run_claims ?? REPLAY_RUN_CLAIMS, boxMinutes = caps.box_minutes ?? REPLAY_BOX_MINUTES;
  const liveFirst = Number(run.claimed) > 0 || Number(run.graded) > 0 || Boolean(await db.prepare("SELECT 1 AS x FROM aux_grades WHERE run_id = ? LIMIT 1").bind(runId).first());
  // REPLAY_TAIL=off: today's rule (a run that claimed live news is busy).
  if (!tail && Number(run.claimed) > 0) return empty("busy_run");
  const prior = tail ? await replayRunRow(db, runId) : null;
  if (prior && Number(prior.claims) >= runClaims) return empty("run_claims");
  if (prior && now - Date.parse(prior.first_at) >= boxMinutes * 60_000) return empty("box_closed");
  const nowS = nowIso(now);
  const live = await db.prepare(`SELECT 1 AS x FROM items WHERE ${coverageClaimableSql("?1", "?2")} LIMIT 1`)
    .bind(nowS, nowIso(now - HOLD_MINUTES * 60_000)).first();
  if (live) return empty("live_coverage");
  // The aux claim's own predicate with its switches (claimable.js auxClaimableSql, as
  // auxiliary.js auxClaim), counted up to the guard; a run's later test claims need it empty.
  const guard = prior && Number(prior.claims) > 0 ? 1 : REPLAY_AUX_GUARD;
  const show = auxTextShown(env), named = routeNamedOn(env);
  const aux = await db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM aux_items i WHERE ${auxClaimableSql({ nowP: "?1", wargovP: "?2", attemptsP: "?3",
    show, holdP: "?5", named, stubP: show ? "?6" : "?5" })} LIMIT ?4)`)
    .bind(nowS, nowIso(now - WARGOV_HOLD_MINUTES * 60_000), MAX_ATTEMPTS, guard, ...(show ? [nowIso(now - AUX_TEXT_HOLD_MINUTES * 60_000)] : []),
      ...(named ? [nowIso(now - STUB_READ_HOLD_MINUTES * 60_000)] : [])).first();
  if ((aux?.n || 0) >= guard) return empty("live_aux");
  // Step 3: a run is bound to the rubric version of its first test claim.
  if (many) {
    const bound = await runVersion(db, runId);
    if (bound) {
      servable = servable.filter((r) => r.rubric_version === bound);
      if (!servable.length) return empty("run_bound", { rubric_version: bound });
    }
  }
  let open = [];
  for (const replay of servable) if ((await closeLapsed(env, replay, { now })) === "armed") open.push(replay);
  if (!open.length) return empty("replay_finished");
  // Step 4, the timing rule: an old-versus-new arm of an automatic check waits for an idle run until the
  // same-against-itself run found tail grades within the noise. Only tests compare.js armed are held.
  if (many && liveFirst && open.some(heldInTail)) {
    if (!(await tailAllowed(env, db))) {
      open = open.filter((r) => !heldInTail(r));
      if (!open.length) return empty("tail_gated");
    }
  }
  const today = await usedSince(db, utcMidnight(now), now);
  if (today >= caps.daily) return empty("daily_cap");
  const week = await usedSince(db, now - 7 * DAY, now);
  if (week >= caps.weekly) return empty("weekly_cap");
  const limit = Math.max(1, Math.min(Math.trunc(Number(body?.limit)) || caps.batch, caps.batch, caps.daily - today, caps.weekly - week));
  let anyLeft = false;
  for (const replay of open) {
    const it = itemsOf(replay);
    // Rows that ran out of attempts are failed (a miss, R1).
    await db.prepare(
      `UPDATE replay_queue SET state = 'failed' WHERE replay_id = ?1 AND state IN ('pending','claimed') AND attempts >= ?2
       AND (claimed_until IS NULL OR claimed_until < ?3)`,
    ).bind(replay.id, MAX_ATTEMPTS, nowS).run();
    const claimId = crypto.randomUUID();
    const until = nowIso(now + LEASE_MINUTES * 60_000);
    // One statement, as the coverage claim: the outer WHERE re-checks the state.
    // Ordered by ticker, so a batch reads few sheets.
    await db.prepare(
      `UPDATE replay_queue SET state = 'claimed', claim_id = ?1, claimed_until = ?2, attempts = attempts + 1
      WHERE rowid IN (SELECT q.rowid FROM replay_queue q ${it.join}
                       WHERE q.replay_id = ?3 AND (q.state = 'pending' OR (q.state = 'claimed' AND q.claimed_until < ?4)) AND q.attempts < ?5
                       ORDER BY g.ticker, ${it.id}, q.pass LIMIT ?6)
        AND (state = 'pending' OR (state = 'claimed' AND claimed_until < ?4))`,
    ).bind(claimId, until, replay.id, nowS, MAX_ATTEMPTS, limit).run();
    const rows = (await db.prepare(
      `SELECT ${it.cols} FROM replay_queue q ${it.join} WHERE q.replay_id = ? AND q.claim_id = ? ORDER BY g.ticker, ${it.id}`,
    ).bind(replay.id, claimId).all()).results || [];
    const left = (await db.prepare("SELECT COUNT(*) AS n FROM replay_queue WHERE replay_id = ? AND state IN ('pending','claimed')").bind(replay.id).first())?.n || 0;
    if (!rows.length) {
      if (!left) await finish(env, replay, { now });
      else anyLeft = true;
      continue;
    }
    if (many) await bindRun(db, runId, replay, nowS);
    await noteReplayRun(db, runId, liveFirst, nowS);
    return { claim_id: claimId, replay_id: replay.id, rubric_version: replay.rubric_version, kind: replay.kind, lease_minutes: LEASE_MINUTES,
      items: rows.map((r) => claimItem(r, replay.rubric.floors)), remaining: Math.max(0, left - rows.length), ...pacingKey(many, runClaims, boxMinutes) };
  }
  return empty(anyLeft ? "nothing_claimable" : "replay_finished");
}

// Step 4: an arm of an automatic old-versus-new check (compare.js) is held from runs that graded live news first
// unless tailAllowed(). COMPARE_TAIL (Worker secret): "on" always serves it in the tail, "off" never does, anything
// else (the default, auto) follows the newest finished same-against-itself run (its summary's tail.ok).
// A test compare.js armed carries its check's id as its change_key (kind baseline, which "two reds in a row" never
// reads), so a test armed by hand costs no extra statement here.
export const isCheckArm = (r) => r?.kind === "baseline" && typeof r?.change_key === "string" && r.change_key.startsWith("ck-");
const heldInTail = (r) => isCheckArm(r) && r.purpose === "check";
// Whether a test compare.js armed grades 1 card in 5 twice (compare_arms.twice, 0057); false for any other test.
async function twiceArm(db, replay) {
  if (!isCheckArm(replay)) return false;
  try { return Number((await db.prepare("SELECT twice FROM compare_arms WHERE replay_id = ?").bind(replay.id).first())?.twice) === 1; }
  catch (e) { if (/no such table/i.test(String(e?.message || e))) return false; throw e; }
}
export async function tailAllowed(env, db = env.DB) {
  const mode = String(env?.COMPARE_TAIL ?? "").trim().toLowerCase();
  if (mode === "on") return true;
  if (mode === "off") return false;
  try {
    const row = await db.prepare("SELECT summary FROM compare_checks WHERE purpose = 'noise' AND status = 'done' ORDER BY finished_at DESC, id DESC LIMIT 1").first();
    return parse(row?.summary, null)?.tail?.ok === true;
  } catch (e) { if (/no such table/i.test(String(e?.message || e))) return false; throw e; }
}

// Step 3: the run's claim count and box in force, for the CLI's own guard, only when one differs from its default
// (the CLI's defaults are the same), so a default claim's answer is unchanged.
function pacingKey(many, runClaims, boxMinutes) {
  if (!many || (runClaims === REPLAY_RUN_CLAIMS && boxMinutes === REPLAY_BOX_MINUTES)) return {};
  return { pacing: { run_claims: runClaims, box_minutes: boxMinutes } };
}

// Step 3: the rubric version a run is bound to (its first test claim's), or null.
async function runVersion(db, runId) {
  return (await db.prepare("SELECT rubric_version FROM replay_run_versions WHERE run_id = ?").bind(runId).first())?.rubric_version ?? null;
}
async function bindRun(db, runId, replay, at) {
  await db.prepare("INSERT OR IGNORE INTO replay_run_versions (run_id, rubric_version, replay_id, at) VALUES (?1, ?2, ?3, ?4)")
    .bind(runId, replay.rubric_version, replay.id, at).run();
}

// The run's replay_runs row, or null (also before migration 0055).
async function replayRunRow(db, runId) {
  try { return await db.prepare("SELECT claims, first_at, live_first FROM replay_runs WHERE run_id = ?").bind(runId).first(); }
  catch (e) { if (/no such table/i.test(String(e?.message || e))) return null; throw e; }
}
// One more test claim in this run (the first opens its box). Fail-open before 0055.
async function noteReplayRun(db, runId, liveFirst, at) {
  try {
    await db.prepare(`INSERT INTO replay_runs (run_id, claims, live_first, first_at, last_at) VALUES (?1, 1, ?2, ?3, ?3)
      ON CONFLICT (run_id) DO UPDATE SET claims = claims + 1, last_at = excluded.last_at`).bind(runId, liveFirst ? 1 : 0, at).run();
  } catch (e) { if (!/no such table/i.test(String(e?.message || e))) throw e; }
}

// A claimed row whose lease ran out with its own-ticker grade stored (a submit
// that also had a rejected grade, never fixed) is graded on what it has, before
// any row is reclaimed or failed; then the confirm and verdict step runs.
// Returns the replay's status.
async function closeLapsed(env, replay, { now }) {
  const db = env.DB;
  const r = await db.prepare(
    `UPDATE replay_queue SET state = 'graded' WHERE replay_id = ?1 AND state = 'claimed' AND claimed_until < ?2
       AND EXISTS (SELECT 1 FROM replay_grades rg ${itemsOf(replay, "rg").join}
                    WHERE rg.replay_id = replay_queue.replay_id AND rg.golden_id = replay_queue.golden_id AND rg.pass = replay_queue.pass AND rg.ticker = g.ticker)`,
  ).bind(replay.id, nowIso(now)).run();
  const n = r?.meta?.changes || 0;
  if (!n) return "armed";
  await db.prepare("UPDATE replays SET n_graded = n_graded + ? WHERE id = ?").bind(n, replay.id).run();
  return (await afterGrades(env, replay, { now })).status;
}

// POST /v1/replay/grades. Validates with normalizeGrade against the replay's
// floors and industry_links, stores into replay_grades only, idempotently.
export async function replaySubmit(env, body, role, { now = Date.now(), bundle = BUNDLE } = {}) {
  const db = env.DB;
  if (!body || !Array.isArray(body.grades)) return json({ error: "body.grades must be an array" }, 400);
  const many = await manyMode(env);
  if (body.grades.length > replaySettings(env, many).batch * 8) return json({ error: "too many grades in one request" }, 400);
  let replay;
  try { replay = many ? await submitReplay(db, body, { now, bundle, packs: packsOn(env) }) : await armedReplay(db, { now, bundle, packs: packsOn(env) }); }
  catch (e) {
    if (e instanceof PackUnavailable) return json({ error: "the armed replay's sealed rubric copy could not be read just now: nothing stored; resubmit the same file" }, 503);
    throw e;
  }
  // The claim's test finished or was aborted: today's answer when no test is armed, else one naming the claim.
  if (replay?.closed) {
    if (!(await db.prepare("SELECT 1 AS x FROM replays WHERE status = 'armed' LIMIT 1").first())) return json({ error: "no replay is armed" }, 409);
    return json({ error: `the replay of claim ${String(body.claim_id).slice(0, 80)} is no longer armed (it finished or was aborted): nothing stored` }, 409);
  }
  if (!replay) return json({ error: "no replay is armed" }, 409);
  if (String(body.rubric_version || "") !== replay.rubric_version) {
    return json({ error: `rubric_version ${String(body.rubric_version || "").slice(0, 40) || "(none)"} is not the armed replay's ${replay.rubric_version}: nothing stored` }, 400);
  }
  const claimId = body.claim_id ? String(body.claim_id) : "";
  if (!claimId) return json({ error: "claim_id is required" }, 400);
  const b = replay.rubric;
  const rows = new Map();
  for (const r of (await db.prepare(
    `SELECT q.pass, q.state AS q_state,
            EXISTS (SELECT 1 FROM replay_grades rg WHERE rg.replay_id = q.replay_id AND rg.golden_id = q.golden_id AND rg.pass = q.pass AND rg.ticker = g.ticker) AS has_primary,
            ${itemsOf(replay).cols} FROM replay_queue q ${itemsOf(replay).join} WHERE q.replay_id = ? AND q.claim_id = ?`,
  ).bind(replay.id, claimId).all()).results || []) rows.set(r.id, r);
  const runId = String(body.run_id || "").slice(0, 80) || null;
  const model = String(body.model || "").slice(0, 60) || null;
  const at = nowIso(now);
  // Whether this run graded live news first (replay_runs, written by its claim); null when unknown.
  const runRow = runId ? await replayRunRow(db, runId) : null;
  const liveFirst = runRow ? Number(runRow.live_first) : null;
  // Step 3: the fingerprint the grades are recorded under.
  const fp = many ? await fingerprintOf(body.fingerprint, model, liveFirst) : null;
  const accepted = [], rejected = [], stmts = [], seen = new Set(), held = new Set();
  const inserts = [];
  // Own-ticker grades already stored by an earlier submit of this claim count.
  const primary = new Set([...rows.values()].filter((r) => r.has_primary).map((r) => r.id));
  for (const raw of body.grades) {
    const ref = parseItemRef(raw?.item_id);
    const row = ref ? rows.get(ref.id) : undefined;
    if (!row) { rejected.push({ item_id: raw?.item_id ?? null, error: `item ${ref?.id ?? "?"} is not in claim ${claimId}; grade only items from your replay claim` }); continue; }
    const item = { id: row.id, ticker: row.ticker, title: row.title, excerpt: row.excerpt, source_key: row.source_key, url: row.url, published: row.published, first_seen: row.first_seen };
    const res = normalizeGrade(raw, item, ref.alsoTicker || null, COVERED.tickers, b.floors, { industry: b.industry });
    if (!res.ok) { rejected.push({ item_id: raw.item_id, error: res.error }); held.add(row.id); continue; }
    const g = res.grade;
    const key = `${row.id}|${g.ticker}`;
    if (seen.has(key)) continue;
    seen.add(key);
    inserts.push([replay.id, row.id, g.ticker, row.pass, runId, model, g.score, g.band, g.rung, g.event_type, g.flags, g.why, g.confidence, g.read_source, at]);
    if (g.primary) primary.add(row.id);
    accepted.push({ item_id: raw.item_id, ticker: g.ticker, score: g.score, band: g.band });
  }
  // A row is graded once its own-ticker grade is stored and this submit
  // rejected none of its grades. A row with a rejected grade stays claimed, so
  // a fixed resubmit is still judged; at lease end the next replay claim
  // closes it on the grades it has (closeLapsed).
  const done = new Set([...primary].filter((id) => !held.has(id) && rows.get(id).q_state === "claimed"));
  for (const id of done) {
    stmts.push(db.prepare("UPDATE replay_queue SET state = 'graded' WHERE replay_id = ? AND golden_id = ? AND pass = ? AND claim_id = ? AND state = 'claimed'")
      .bind(replay.id, id, rows.get(id).pass, claimId));
  }
  if (done.size) stmts.push(db.prepare("UPDATE replays SET n_graded = n_graded + ? WHERE id = ?").bind(done.size, replay.id));
  // All-or-nothing, as the live submit: a retry after a failure is safe. Before
  // migration 0055 (no live_first column) the grades are stored without it.
  const gradeStmts = (withLive) => inserts.map((v) => (withLive
    ? db.prepare(`INSERT OR IGNORE INTO replay_grades (replay_id, golden_id, ticker, pass, run_id, model, score, band, rung, event_type, flags, why, confidence, read_source, graded_at, live_first)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...v, liveFirst)
    : db.prepare(`INSERT OR IGNORE INTO replay_grades (replay_id, golden_id, ticker, pass, run_id, model, score, band, rung, event_type, flags, why, confidence, read_source, graded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...v)));
  const prints = fp && inserts.length ? [
    db.prepare("INSERT OR IGNORE INTO replay_prints (fingerprint, steps, cli, model, live_first, first_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind(fp.fingerprint, fp.steps, fp.cli, fp.model, fp.live_first, at),
    ...inserts.map((v) => db.prepare("INSERT OR IGNORE INTO replay_grade_prints (replay_id, golden_id, ticker, pass, fingerprint) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(v[0], v[1], v[2], v[3], fp.fingerprint)),
  ] : [];
  if (inserts.length || stmts.length) {
    try { await db.batch([...gradeStmts(true), ...prints, ...stmts]); }
    catch (e) {
      if (!/live_first/.test(String(e?.message || e))) throw e;
      await db.batch([...gradeStmts(false), ...prints, ...stmts]);
    }
  }
  const after = await afterGrades(env, replay, { now });
  const missing = [...rows.values()].filter((r) => r.q_state === "claimed" && !done.has(r.id)).map((r) => r.id);
  return json({ accepted: accepted.length, rejected, results: accepted, not_yet_graded: missing, ...after });
}

// Step 3: the test a submit is for, found by its claim id (index replay_queue_claim), with .rubric.
// { closed: true } when that test is no longer armed; for a claim id in no test, the newest armed
// test answers (each grade then "is not in claim"), as before; null when none is armed. Throws
// PackUnavailable when the test's sealed copy cannot be read just now.
export const CLAIM_LOOKUP_SQL = "SELECT replay_id FROM replay_queue WHERE claim_id = ?1 LIMIT 1";
async function submitReplay(db, body, { now, bundle, packs }) {
  const claimId = body?.claim_id ? String(body.claim_id) : "";
  const hit = claimId ? await db.prepare(CLAIM_LOOKUP_SQL).bind(claimId).first() : null;
  if (hit) {
    const r = await db.prepare("SELECT * FROM replays WHERE id = ?").bind(hit.replay_id).first();
    if (!r || r.status !== "armed") return { closed: true };
    const rubric = await replayRubric(db, r, { bundle, packs });
    if (rubric) return { ...r, rubric };
    await db.prepare(ABORT_SQL).bind(nowIso(now), JSON.stringify({ verdict: "aborted", reason: "rubric_version_not_bundled" }), r.id).run();
    return { closed: true };
  }
  const list = await armedList(db, { now, bundle, packs });
  const ok = list.filter((r) => !r.unavailable);
  if (ok.length) return ok[ok.length - 1];
  if (list.length) throw new PackUnavailable(list[list.length - 1], new Error("sealed copy unavailable"));
  return null;
}

// The fingerprint of a test grade: the CLI's GRADER.md grading steps and its own source (16 hex each,
// sent by the CLI as {steps, cli}; null when absent or malformed), the model and live-news-first.
export async function fingerprintOf(sent, model, liveFirst) {
  const f = sent && typeof sent === "object" && !Array.isArray(sent) ? sent : {};
  const steps = typeof f.steps === "string" && HEX16.test(f.steps) ? f.steps : null;
  const cli = typeof f.cli === "string" && HEX16.test(f.cli) ? f.cli : null;
  const live = liveFirst === 0 || liveFirst === 1 ? liveFirst : null;
  const text = ["zenith-fp-v1", steps ?? "-", cli ?? "-", model ?? "-", live ?? "-"].join("|");
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hex = [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
  return { fingerprint: hex.slice(0, 16), steps, cli, model: model ?? null, live_first: live };
}

// --- Verdict -----------------------------------------------------------------------
// One pair per golden item and expected ticker. pairs(): the pair results of a
// replay from its golden rows, queue rows and grades.
const pairLabel = (code, ticker, own) => (own ? code : `${code}#${ticker}`);
export function expectOf(g) {
  const e = parse(g.expect, {});
  return e && typeof e === "object" && !Array.isArray(e) ? e : {};
}
function judge(exp, grade) {
  if (exp === "duplicate") return { hit: grade?.band === "duplicate", gap: grade?.band === "duplicate" ? 0 : Infinity };
  const [lo, hi] = Array.isArray(exp) ? exp : [null, null];
  const s = grade?.score;
  if (s == null) return { hit: false, gap: Infinity };
  const gap = lo != null && s < lo ? lo - s : hi != null && s > hi ? s - hi : 0;
  return { hit: gap === 0, gap };
}
export function pairs(golden, queue, grades) {
  const gradeOf = new Map(grades.map((r) => [`${r.golden_id}|${r.ticker}|${r.pass}`, r]));
  // A pass-1 row that ran out of attempts is a miss on every pair (R1); a
  // failed confirm (pass 2) leaves the pass-1 result standing.
  const failed = new Set(queue.filter((q) => q.state === "failed" && q.pass === 1).map((q) => q.golden_id));
  const out = [];
  for (const g of golden) {
    for (const [ticker, exp] of Object.entries(expectOf(g))) {
      const own = ticker === g.ticker;
      const hi = Array.isArray(exp) ? exp[1] : null;
      const p1 = gradeOf.get(`${g.id}|${ticker}|1`) || null;
      const p2 = gradeOf.get(`${g.id}|${ticker}|2`) || null;
      const base = { code: g.code, class: g.class, basis: g.basis, ticker, own, label: pairLabel(g.code, ticker, own), golden_id: g.id,
        lo: Array.isArray(exp) ? exp[0] : null, hi, duplicate: exp === "duplicate", p1: p1?.score ?? null, p2: p2?.score ?? null, graded: Boolean(p1) };
      if (failed.has(g.id)) { out.push({ ...base, failed: true, hit: false, gap: Infinity, score: null, first_hit: false }); continue; }
      if (!p1) {
        // A missing #TICKER grade is a hit when the expectation is out of scope
        // (hi <= 39): the grader correctly sent no grade for that ticker.
        const outOfScope = !own && hi != null && hi <= GUARD_CEILING;
        out.push({ ...base, hit: outOfScope, gap: outOfScope ? 0 : Infinity, score: null, first_hit: outOfScope });
        continue;
      }
      const first = judge(exp, p1);
      if (first.hit || !p2) { out.push({ ...base, ...first, score: p1.score, first_hit: first.hit }); continue; }
      // The confirm re-grade: the rounded mean of the two (the median of two).
      let pairGrade;
      if (exp === "duplicate" || p1.score == null || p2.score == null) pairGrade = p2;
      else pairGrade = { score: Math.round((p1.score + p2.score) / 2), band: p2.band };
      out.push({ ...base, ...judge(exp, pairGrade), score: pairGrade.score ?? null, first_hit: false });
    }
  }
  return out;
}

// The verdict of a finished replay. reference: { anchor_misses, hit_pairs } of
// the reference replay's summary, or null. targets: codes. live: [{label, delta}].
export function verdict(replay, list, { reference = null, extra = [], live = [] } = {}) {
  const targets = parse(replay.targets, []);
  const isTarget = (p) => p.own && targets.includes(p.code);
  const sentinel = (p) => p.basis === "sheet";
  const reasons = [];
  const by_class = {};
  for (const c of CLASSES) by_class[c] = { n: 0, hits: 0 };
  for (const p of list) { by_class[p.class].n += 1; if (p.hit) by_class[p.class].hits += 1; }
  const misses = list.filter((p) => !p.hit).map((p) => p.label);
  const hitPairs = list.filter((p) => p.hit).map((p) => p.label);
  const anchorMisses = list.filter((p) => p.class === "anchor" && !p.hit);
  // R1 complete: every pair that expects a grade (hi >= 40 or open) has one.
  // The item's own ticker always needs a grade; a failed queue row is a miss.
  const incomplete = list.filter((p) => p.failed || ((p.own || p.hi == null || p.hi >= 40) && !p.graded));
  if (incomplete.length) reasons.push(`R1 incomplete: ${incomplete.map((p) => p.label).join(", ")}`);
  // R2 guards: at most the hard rule's ceiling.
  const guards = list.filter((p) => p.class === "guard" && (!p.hit || (p.score != null && p.score > GUARD_CEILING)));
  if (guards.length) reasons.push(`R2 guards: ${guards.map((p) => p.label).join(", ")}`);
  // R3 targets.
  const targetHits = {};
  for (const code of targets) targetHits[code] = list.some((p) => p.code === code && p.own && p.hit);
  const missedTargets = targets.filter((c) => !targetHits[c]);
  if (missedTargets.length) reasons.push(`R3 targets: ${missedTargets.join(", ")}`);
  // R3b report set: ladder and holdout pairs that are not targets or sentinels.
  const report = list.filter((p) => (p.class === "ladder" || p.class === "holdout") && !isTarget(p) && !sentinel(p) && !p.hit);
  if (report.length > REPORT_MISSES) reasons.push(`R3b report misses ${report.length} > ${REPORT_MISSES}: ${report.map((p) => p.label).join(", ")}`);
  // R4 owner-line sentinels.
  const sentinels = list.filter((p) => sentinel(p) && !p.hit);
  if (sentinels.length) reasons.push(`R4 sentinels: ${sentinels.map((p) => p.label).join(", ")}`);
  // R5 anchors, judged against the reference.
  const allowed = Math.max(ANCHOR_MISSES_MIN, (reference?.anchor_misses ?? 0) + ANCHOR_SLACK);
  if (anchorMisses.length > allowed) reasons.push(`R5 anchor misses ${anchorMisses.length} > ${allowed}`);
  const far = anchorMisses.filter((p) => p.gap > ANCHOR_MAX_GAP);
  if (far.length) reasons.push(`R5 anchors more than ${ANCHOR_MAX_GAP} points off: ${far.map((p) => p.label).join(", ")}`);
  // R6 regressions: pairs that hit in the reference and miss now (targets excluded).
  const refHits = new Set(reference?.hit_pairs || []);
  const regressions = list.filter((p) => !p.hit && !isTarget(p) && refHits.has(p.label)).map((p) => p.label);
  if (regressions.length > REGRESSIONS_MAX) reasons.push(`R6 regressions ${regressions.length} > ${REGRESSIONS_MAX}: ${regressions.join(", ")}`);
  // R7 (report only): live agreement and the pass-1/pass-2 spread.
  const spread = list.filter((p) => p.p1 != null && p.p2 != null).map((p) => ({ pair: p.label, delta: Math.abs(p.p1 - p.p2) }));
  const deltas = [...live.map((x) => x.delta), ...spread.map((x) => x.delta)];
  const warn = deltas.length && deltas.filter((d) => d > NOISE_POINTS).length * 3 > deltas.length ? "noise" : null;
  const v = replay.kind === "baseline" ? "done" : reasons.length ? "failed" : "passed";
  return {
    verdict: v, reasons: replay.kind === "baseline" ? [] : reasons, by_class, misses, regressions, targets: targetHits, extra,
    hit_pairs: hitPairs, anchor_misses: anchorMisses.length, live_agreement: { live, confirm: spread }, warn,
  };
}

// The rows of a replay (its item copy once copied, step 3; golden_items for a test armed before 0056).
async function replayRows(db, replay) {
  const replayId = replay.id;
  const queue = (await db.prepare("SELECT golden_id, pass, state FROM replay_queue WHERE replay_id = ?").bind(replayId).all()).results || [];
  const ids = [...new Set(queue.map((q) => q.golden_id))];
  const golden = [];
  for (const part of chunk(ids)) {
    const sql = copiedOf(replay)
      ? `SELECT golden_id AS id, ${COPY_COLS.join(", ")} FROM replay_items WHERE replay_id = ? AND golden_id IN (${part.map(() => "?").join(",")})`
      : `SELECT * FROM golden_items WHERE id IN (${part.map(() => "?").join(",")})`;
    golden.push(...((await db.prepare(sql).bind(...(copiedOf(replay) ? [replayId] : []), ...part).all()).results || []));
  }
  const grades = (await db.prepare("SELECT golden_id, ticker, pass, score, band FROM replay_grades WHERE replay_id = ?").bind(replayId).all()).results || [];
  golden.sort((a, b) => (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : a.id - b.id));
  return { queue, golden, grades };
}

// After a submit: one confirm re-grade (pass 2) for each pass-1 item with a
// pair whose pass-1 grade missed, then the verdict once nothing is pending or
// claimed. A pair with no pass-1 grade gets no confirm: pairs() judges it on
// pass 1 alone (a hit when out of scope, else R1 incomplete).
// Step 4: a test armed with twice also re-grades 1 card in TWICE_EVERY (twiceOf) once its pass 1 is graded.
function confirmIds(list, queue, replay = null, twice = false) {
  const hasPass2 = new Set(queue.filter((q) => q.pass === 2).map((q) => q.golden_id));
  const graded1 = new Set(queue.filter((q) => q.pass === 1 && q.state === "graded").map((q) => q.golden_id));
  const out = new Set(list.filter((p) => p.graded && !p.first_hit && graded1.has(p.golden_id) && !hasPass2.has(p.golden_id)).map((p) => p.golden_id));
  if (twice) for (const id of graded1) if (!hasPass2.has(id) && twiceOf(replay.id, id)) out.add(id);
  return [...out];
}
// Whether a twice test grades this card twice: a seeded hash, about 1 card in TWICE_EVERY.
export function twiceOf(replayId, goldenId) {
  let h = 0x811c9dc5;
  const s = `${replayId}|${goldenId}|twice`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % TWICE_EVERY === 0;
}
async function afterGrades(env, replay, { now }) {
  const db = env.DB;
  const { queue, golden, grades } = await replayRows(db, replay);
  const list = pairs(golden, queue, grades);
  const confirm = confirmIds(list, queue, replay, await twiceArm(db, replay));
  if (confirm.length) {
    await db.batch(confirm.map((id) => db.prepare("INSERT OR IGNORE INTO replay_queue (replay_id, golden_id, pass) VALUES (?, ?, 2)").bind(replay.id, id)));
  }
  const left = (await db.prepare("SELECT COUNT(*) AS n FROM replay_queue WHERE replay_id = ? AND state IN ('pending','claimed')").bind(replay.id).first())?.n || 0;
  if (left) return { confirm_added: confirm.length, remaining: left, status: "armed" };
  const status = await finish(env, replay, { now });
  return { confirm_added: 0, remaining: 0, status };
}

// The verdict, written once: status, finished_at and summary (codes only).
async function finish(env, replay, { now }) {
  const db = env.DB;
  const { queue, golden, grades } = await replayRows(db, replay);
  const list = pairs(golden, queue, grades);
  const expected = new Set(golden.flatMap((g) => Object.keys(expectOf(g)).map((t) => `${g.id}|${t}`)));
  const codeOf = new Map(golden.map((g) => [g.id, g.code]));
  const extra = [...new Set(grades.filter((r) => !expected.has(`${r.golden_id}|${r.ticker}`)).map((r) => `${codeOf.get(r.golden_id)}#${r.ticker}`))].sort();
  let reference = null;
  if (replay.reference_id) {
    const ref = await db.prepare("SELECT summary FROM replays WHERE id = ?").bind(replay.reference_id).first();
    reference = parse(ref?.summary, null);
  }
  // R7: pass 1 against a live grade of the same item and ticker under the
  // replay's version (golden ref item:<id>). A SELECT only. A grade of a run's last check ("<run>:last", act-raise.js) is
  // left out, and so is its copy under a later run (again-grades.js): it carries the version of the first grade, and that rubric
  // did not give it.
  const live = [];
  const refs = golden.map((g) => ({ g, m: /^item:(\d+)$/.exec(String(g.ref || "")) })).filter((x) => x.m);
  for (const part of chunk(refs)) {
    const rows = (await db.prepare(`SELECT item_id, ticker, score FROM grades WHERE rubric_version = ? AND item_id IN (${part.map(() => "?").join(",")}) AND COALESCE(run_id, '') NOT LIKE '%:last' AND instr(COALESCE(flags, ''), '"raised_from_') = 0 ORDER BY id`)
      .bind(replay.rubric_version, ...part.map((x) => Number(x.m[1]))).all()).results || [];
    for (const { g, m } of part) {
      for (const p of list.filter((x) => x.golden_id === g.id && x.p1 != null)) {
        const l = rows.filter((r) => r.item_id === Number(m[1]) && r.ticker === p.ticker && r.score != null).pop();
        if (l) live.push({ pair: p.label, delta: Math.abs(p.p1 - l.score) });
      }
    }
  }
  const summary = verdict(replay, list, { reference, extra, live });
  const status = summary.verdict;
  await db.prepare("UPDATE replays SET status = ?, finished_at = ?, summary = ? WHERE id = ? AND status = 'armed'")
    .bind(status, nowIso(now), JSON.stringify(summary), replay.id).run();
  return status;
}

// --- Admin: arm and abort ---------------------------------------------------------------
// POST /v1/admin/replay {action: "arm", kind, scope?, targets?, reference_id?} | {action: "abort"}
// Step 3 (manyMode) adds to arm: version (an uploaded copy, as before), change, owner_reviewed,
// purpose, pair_id, keep, sample; and to abort: replay_id (required when several tests are armed).
export async function adminReplay(env, body, who, opts = {}) {
  return (await manyMode(env)) ? adminReplayMany(env, body, who, opts) : adminReplayLegacy(env, body, who, opts);
}

// Before 0056 or with REPLAY_MANY=off: one armed test at a time, today's rules.
async function adminReplayLegacy(env, body, who, { now = Date.now(), bundle = BUNDLE } = {}) {
  const db = env.DB;
  const action = body?.action;
  const packs = packsOn(env);
  if (action === "abort") {
    const r = await armedRow(db, { now, bundle, packs });
    if (!r) return json({ error: "no replay is armed" }, 409);
    await db.prepare("UPDATE replays SET status = 'aborted', finished_at = ?, summary = ? WHERE id = ? AND status = 'armed'")
      .bind(nowIso(now), JSON.stringify({ verdict: "aborted", reason: "admin_abort" }), r.id).run();
    await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "replay_abort", after: { replay_id: r.id, kind: r.kind, scope: r.scope, version: r.rubric_version, n: r.n_items } });
    return json({ ok: true, replay_id: r.id, status: "aborted" });
  }
  if (action !== "arm") return json({ error: 'action must be "arm" or "abort"' }, 400);
  if (await armedRow(db, { now, bundle, packs })) return json({ error: "a replay is already armed; abort it first" }, 409);
  const kind = body?.kind;
  if (kind !== "baseline" && kind !== "candidate") return json({ error: 'kind must be "baseline" or "candidate"' }, 400);
  let b = bundleFor(kind, bundle);
  // A candidate may name an uploaded branch copy (POST /v1/admin/packs) by its version.
  if (kind === "candidate" && body?.version != null) {
    const p = packs ? await loadPackSafe(db, String(body.version)) : null;
    if (!p?.ok) return json({ error: `no verified sealed copy of ${String(body.version).slice(0, 20)} is stored (POST /v1/admin/packs)` }, 400);
    b = { version: p.version, floors: p.floors, industry: p.industry };
  }
  if (!b) return json({ error: "no candidate rubric is bundled (rubric/candidate/)" }, 400);
  // The armed version's sealed copy, so a rubric deploy leaves the replay armed. Fail-open.
  if (packs && b.version === bundle.live.version) await ensureBundlePack(env, { version: b.version });
  let iteration = 1;
  let retryOf = null;
  if (kind === "candidate") {
    const prior = (await db.prepare("SELECT id, status, summary FROM replays WHERE kind = 'candidate' AND base_version = ? AND status != 'aborted' ORDER BY armed_at DESC")
      .bind(bundle.live.version).all()).results || [];
    if (prior.length >= REPLAY_ITERATIONS) return json({ error: `owner_review: ${prior.length} candidate replays on base ${bundle.live.version} (at most ${REPLAY_ITERATIONS}); the owner reviews before another` }, 400);
    iteration = prior.length + 1;
    retryOf = prior.find((p) => p.status === "failed" || p.status === "passed") || null;
  }
  const scope = body?.scope ?? (kind === "baseline" ? "full" : bundle.candidate.scope?.scope || "full");
  if (!SCOPES.includes(scope)) return json({ error: `scope must be one of ${SCOPES.join(", ")}` }, 400);
  if (scope === "retry" && (kind !== "candidate" || iteration < 2 || !retryOf)) return json({ error: "scope retry needs a finished candidate replay on this base (iteration 2 or later)" }, 400);
  const scopeTickers = scope === "sheets" ? splitList(body?.scope_tickers ?? bundle.candidate.scope?.tickers ?? []) : [];
  if (scope === "sheets" && !scopeTickers.length) return json({ error: "scope sheets needs scope_tickers" }, 400);
  const golden = (await db.prepare("SELECT id, code, class, basis, ticker, affects, expect FROM golden_items WHERE active = 1 ORDER BY ticker, id").all()).results || [];
  const codes = new Set(golden.map((g) => g.code));
  const targets = Array.isArray(body?.targets) ? [...new Set(body.targets.map(String))] : [];
  const unknown = targets.filter((t) => !codes.has(t));
  if (unknown.length) return json({ error: `unknown target codes: ${unknown.join(", ")}` }, 400);
  const always = (g) => g.class === "guard" || g.basis === "sheet" || targets.includes(g.code);
  let picked;
  if (scope === "full") picked = golden;
  else if (scope === "guards") picked = golden.filter(always);
  else if (scope === "sheets") {
    const meets = (g) => [g.ticker, ...splitList(g.affects), ...Object.keys(expectOf(g))].some((t) => scopeTickers.includes(t));
    picked = golden.filter((g) => always(g) || meets(g));
  } else {
    const missed = new Set((parse(retryOf.summary, {})?.misses || []).map((l) => String(l).split("#")[0]));
    picked = golden.filter((g) => always(g) || missed.has(g.code));
  }
  if (!picked.length) return json({ error: "no active golden items in this scope" }, 400);
  let referenceId = body?.reference_id ? String(body.reference_id) : null;
  if (referenceId) {
    const ok = await db.prepare("SELECT id FROM replays WHERE id = ? AND status IN ('done','passed')").bind(referenceId).first();
    if (!ok) return json({ error: `reference ${referenceId} is not a done or passed replay` }, 400);
  } else {
    const ref = await db.prepare("SELECT id FROM replays WHERE status = 'passed' ORDER BY armed_at DESC LIMIT 1").first()
      || await db.prepare("SELECT id FROM replays WHERE status = 'done' AND kind = 'baseline' ORDER BY armed_at DESC LIMIT 1").first();
    referenceId = ref?.id || null;
  }
  const id = `rp-${crypto.randomUUID()}`;
  const at = nowIso(now);
  const stmts = [db.prepare(
    `INSERT INTO replays (id, rubric_version, base_version, kind, scope, scope_tickers, iteration, status, targets, reference_id, armed_at, n_items, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'armed', ?, ?, ?, ?, ?)`,
  ).bind(id, b.version, bundle.live.version, kind, scope, JSON.stringify(scopeTickers), iteration, JSON.stringify(targets), referenceId, at, picked.length,
    retryOf && scope === "retry" ? JSON.stringify({ retry_of: retryOf.id }) : null)];
  for (const g of picked) stmts.push(db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass) VALUES (?, ?, 1)").bind(id, g.id));
  // Retention: the replay just beyond the newest REPLAY_KEEP (with this one), with its rows.
  const old = await db.prepare("SELECT id FROM replays ORDER BY armed_at DESC, id DESC LIMIT 1 OFFSET ?").bind(REPLAY_KEEP - 1).first();
  if (old && old.id !== referenceId) {
    for (const t of ["replay_grades", "replay_queue"]) stmts.push(db.prepare(`DELETE FROM ${t} WHERE replay_id = ?`).bind(old.id));
    stmts.push(db.prepare("DELETE FROM replays WHERE id = ?").bind(old.id));
  }
  await db.batch(stmts);
  await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "replay_arm", after: { replay_id: id, kind, scope, version: b.version, n: picked.length } });
  return json({ ok: true, replay_id: id, kind, scope, scope_tickers: scopeTickers, rubric_version: b.version, base_version: bundle.live.version,
    iteration, n_items: picked.length, reference_id: referenceId, deleted: old && old.id !== referenceId ? old.id : null });
}

// Step 3: several tests may be armed at once; each copies its items when it is armed.
async function adminReplayMany(env, body, who, { now = Date.now(), bundle = BUNDLE } = {}) {
  const db = env.DB;
  const action = body?.action;
  const packs = packsOn(env);
  if (action === "abort") {
    const list = await armedList(db, { now, bundle, packs });
    const want = body?.replay_id != null ? String(body.replay_id) : null;
    let r = null;
    if (want) {
      r = list.find((x) => x.id === want) || null;
      if (!r) return json({ error: `replay ${want.slice(0, 80)} is not armed` }, 409);
    } else if (list.length > 1) return json({ error: `${list.length} replays are armed: name the one to abort with replay_id` }, 400);
    else r = list[0] || null;
    if (!r) return json({ error: "no replay is armed" }, 409);
    await db.prepare(ABORT_SQL).bind(nowIso(now), JSON.stringify({ verdict: "aborted", reason: "admin_abort" }), r.id).run();
    await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "replay_abort", after: { replay_id: r.id, kind: r.kind, scope: r.scope, version: r.rubric_version, n: r.n_items } });
    return json({ ok: true, replay_id: r.id, status: "aborted" });
  }
  if (action !== "arm") return json({ error: 'action must be "arm" or "abort"' }, 400);
  const kind = body?.kind;
  if (kind !== "baseline" && kind !== "candidate") return json({ error: 'kind must be "baseline" or "candidate"' }, 400);
  let b = bundleFor(kind, bundle);
  let label = null;
  // A candidate may name an uploaded branch copy (POST /v1/admin/packs) by its version.
  if (kind === "candidate" && body?.version != null) {
    const p = packs ? await loadPackSafe(db, String(body.version)) : null;
    if (!p?.ok) return json({ error: `no verified sealed copy of ${String(body.version).slice(0, 20)} is stored (POST /v1/admin/packs)` }, 400);
    b = { version: p.version, floors: p.floors, industry: p.industry };
    label = p.label ?? null;
  }
  if (!b) return json({ error: "no candidate rubric is bundled (rubric/candidate/): upload a branch copy (POST /v1/admin/packs) and arm it with version" }, 400);
  // The armed version's sealed copy, so a rubric deploy leaves the replay armed. Fail-open.
  if (packs && b.version === bundle.live.version) await ensureBundlePack(env, { version: b.version });
  // The change a candidate tests: change, else the uploaded copy's label, else its version. Two
  // reds in a row on one change ask for the owner's review before another try.
  let changeKey = null, iteration = 1, retryOf = null;
  const reviewed = body?.owner_reviewed === true;
  if (kind === "candidate") {
    changeKey = body?.change != null ? String(body.change).trim() : label ? String(label).trim() : b.version;
    if (!changeKey || changeKey.length > 80) return json({ error: "change must be 1-80 characters" }, 400);
    const prior = (await db.prepare("SELECT id, status, summary FROM replays WHERE kind = 'candidate' AND change_key = ? AND status != 'aborted' ORDER BY armed_at DESC, id DESC")
      .bind(changeKey).all()).results || [];
    const done = prior.filter((p) => p.status === "failed" || p.status === "passed");
    const last = done.slice(0, REDS_IN_A_ROW);
    if (last.length === REDS_IN_A_ROW && last.every((p) => p.status === "failed") && !reviewed) {
      return json({ error: `owner_review: the last ${REDS_IN_A_ROW} candidate replays of change ${changeKey} both failed; the owner reviews before another try (then arm with owner_reviewed: true)` }, 400);
    }
    iteration = prior.length + 1;
    retryOf = done[0] || null;
  }
  const scope = body?.scope ?? (kind === "baseline" ? "full" : (body?.version == null && bundle.candidate.scope?.scope) || "full");
  if (!SCOPES.includes(scope)) return json({ error: `scope must be one of ${SCOPES.join(", ")}` }, 400);
  if (scope === "retry" && (kind !== "candidate" || iteration < 2 || !retryOf)) return json({ error: "scope retry needs a finished candidate replay of this change (iteration 2 or later)" }, 400);
  const scopeTickers = scope === "sheets" ? splitList(body?.scope_tickers ?? (body?.version == null ? bundle.candidate.scope?.tickers : null) ?? []) : [];
  if (scope === "sheets" && !scopeTickers.length) return json({ error: "scope sheets needs scope_tickers" }, 400);
  const purpose = body?.purpose == null ? null : String(body.purpose);
  if (purpose != null && !PURPOSES.includes(purpose)) return json({ error: `purpose must be one of ${PURPOSES.join(", ")}` }, 400);
  let sampleN = null;
  if (body?.sample != null) {
    sampleN = Number(body.sample);
    if (!Number.isInteger(sampleN) || sampleN < 1 || sampleN > GOLDEN_MAX) return json({ error: `sample must be a whole number 1-${GOLDEN_MAX}` }, 400);
  }
  const golden = (await db.prepare("SELECT id, code, class, basis, ticker, affects, expect FROM golden_items WHERE active = 1 ORDER BY ticker, id").all()).results || [];
  const codes = new Set(golden.map((g) => g.code));
  const targets = Array.isArray(body?.targets) ? [...new Set(body.targets.map(String))] : [];
  const unknown = targets.filter((t) => !codes.has(t));
  if (unknown.length) return json({ error: `unknown target codes: ${unknown.join(", ")}` }, 400);
  const always = (g) => g.class === "guard" || g.basis === "sheet" || targets.includes(g.code);
  let picked;
  if (scope === "full") picked = golden;
  else if (scope === "guards") picked = golden.filter(always);
  else if (scope === "sheets") {
    const meets = (g) => [g.ticker, ...splitList(g.affects), ...Object.keys(expectOf(g))].some((t) => scopeTickers.includes(t));
    picked = golden.filter((g) => always(g) || meets(g));
  } else {
    const missed = new Set((parse(retryOf.summary, {})?.misses || []).map((l) => String(l).split("#")[0]));
    picked = golden.filter((g) => always(g) || missed.has(g.code));
  }
  const id = `rp-${crypto.randomUUID()}`;
  // A stratified sample of the items that are not always tested (guards, sheet sentinels, targets).
  let sample = null;
  if (sampleN != null) {
    const rest = picked.filter((g) => !always(g));
    if (sampleN < rest.length) {
      const keep = new Set(stratifiedSample(rest, sampleN, id).map((g) => g.id));
      picked = picked.filter((g) => always(g) || keep.has(g.id));
      sample = sampleN;
    }
  }
  if (!picked.length) return json({ error: "no active golden items in this scope" }, 400);
  let referenceId = body?.reference_id ? String(body.reference_id) : null;
  if (referenceId) {
    const ok = await db.prepare("SELECT id FROM replays WHERE id = ? AND status IN ('done','passed')").bind(referenceId).first();
    if (!ok) return json({ error: `reference ${referenceId} is not a done or passed replay` }, 400);
  } else {
    const ref = await db.prepare("SELECT id FROM replays WHERE status = 'passed' ORDER BY armed_at DESC LIMIT 1").first()
      || await db.prepare("SELECT id FROM replays WHERE status = 'done' AND kind = 'baseline' ORDER BY armed_at DESC LIMIT 1").first();
    referenceId = ref?.id || null;
  }
  const pairId = body?.pair_id == null ? null : String(body.pair_id).slice(0, 80);
  if (pairId && !(await db.prepare("SELECT id FROM replays WHERE id = ?").bind(pairId).first())) return json({ error: `pair ${pairId} is not a replay` }, 400);
  const at = nowIso(now);
  const ids = JSON.stringify(picked.map((g) => g.id));
  const stmts = [
    db.prepare(
      `INSERT INTO replays (id, rubric_version, base_version, kind, scope, scope_tickers, iteration, status, targets, reference_id, armed_at, n_items, summary,
                            copied, purpose, pair_id, change_key, keep, sample)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'armed', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    ).bind(id, b.version, bundle.live.version, kind, scope, JSON.stringify(scopeTickers), iteration, JSON.stringify(targets), referenceId, at, picked.length,
      retryOf && scope === "retry" ? JSON.stringify({ retry_of: retryOf.id }) : null, purpose, pairId, changeKey, body?.keep === true ? 1 : 0, sample),
    // The test's own copy of its items: later golden edits never reach it.
    db.prepare(`INSERT INTO replay_items (replay_id, golden_id, ${COPY_COLS.join(", ")}, copied_at)
       SELECT ?1, id, ${COPY_COLS.join(", ")}, ?2 FROM golden_items WHERE id IN (SELECT value FROM json_each(?3))`).bind(id, at, ids),
    db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass) SELECT ?1, value, 1 FROM json_each(?2)").bind(id, ids),
  ];
  // Retention by kind and age (retentionPick); the new test's base and pair are kept.
  const gone = await retentionPlan(db, { now, protect: [referenceId, pairId] });
  if (gone.length) {
    const list = JSON.stringify(gone);
    for (const t of ["replay_grades", "replay_grade_prints", "replay_queue", "replay_items"]) {
      stmts.push(db.prepare(`DELETE FROM ${t} WHERE replay_id IN (SELECT value FROM json_each(?))`).bind(list));
    }
    stmts.push(db.prepare("DELETE FROM replays WHERE id IN (SELECT value FROM json_each(?)) AND status != 'armed'").bind(list));
  }
  stmts.push(db.prepare("DELETE FROM replay_run_versions WHERE at < ?").bind(nowIso(now - RUN_BIND_DAYS * DAY)));
  await db.batch(stmts);
  await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "replay_arm", after: { replay_id: id, kind, scope, version: b.version, n: picked.length,
    ...(changeKey ? { change: changeKey } : {}), ...(reviewed && kind === "candidate" ? { owner_reviewed: true } : {}), ...(gone.length ? { deleted: gone } : {}) } });
  return json({ ok: true, replay_id: id, kind, scope, scope_tickers: scopeTickers, rubric_version: b.version, base_version: bundle.live.version,
    iteration, n_items: picked.length, reference_id: referenceId, deleted: gone.length ? gone : null, change: changeKey, purpose, pair_id: pairId, sample });
}

// A deterministic stratified sample of n items: grouped by class and ticker, each group in a
// seeded hash order, taken round-robin over the groups (in group-name order) until n are picked.
export function stratifiedSample(items, n, seed) {
  const hash = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
  const groups = new Map();
  for (const g of items) {
    const k = `${g.class}|${g.ticker}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(g);
  }
  const lists = [...groups.keys()].sort().map((k) => groups.get(k).map((g) => ({ g, h: hash(`${seed}|${g.id}`) })).sort((a, b) => a.h - b.h || a.g.id - b.g.id).map((x) => x.g));
  const out = [];
  for (let i = 0; out.length < n && lists.some((l) => l.length > i); i++) {
    for (const l of lists) if (out.length < n && l.length > i) out.push(l[i]);
  }
  return out;
}

// --- Step 4: arms of an automatic check (compare.js) ------------------------------------------------------
// The active golden items a check's scope reaches: guards, sheet sentinels and targets always; for "sheets" the
// items touching one of the tickers; for "full" all, as a stratified sample of the rest when there are more than
// `sample`. Returns golden ids, ordered by ticker and id.
export async function scopeIds(db, { scope = "full", tickers = [], targets = [], sample = null, seed = "scope" } = {}) {
  const golden = (await db.prepare("SELECT id, code, class, basis, ticker, affects, expect FROM golden_items WHERE active = 1 ORDER BY ticker, id").all()).results || [];
  const want = new Set(splitList(tickers));
  const always = (g) => g.class === "guard" || g.basis === "sheet" || targets.includes(g.code);
  let picked;
  if (scope === "guards") picked = golden.filter(always);
  else if (scope === "sheets") picked = golden.filter((g) => always(g) || [g.ticker, ...splitList(g.affects), ...Object.keys(expectOf(g))].some((t) => want.has(t)));
  else picked = golden;
  if (sample != null) {
    const rest = picked.filter((g) => !always(g));
    if (sample < rest.length) {
      const keep = new Set(stratifiedSample(rest, sample, seed).map((g) => g.id));
      picked = picked.filter((g) => always(g) || keep.has(g.id));
    }
  }
  return picked.map((g) => g.id);
}

// Arms one test of a check: `version` (the deployed bundle's or a verified stored copy's), on golden items `ids`
// copied from golden_items, or from test `copyFrom`'s own copy (a confirm arm grades exactly what its arm graded).
// `compareId` (a "ck-" id) is stored as the test's change_key and in compare_arms.
// kind is baseline, so the test's own verdict is "done" and the check's verdict is compare.js's; it never counts
// toward "two reds in a row". `at` orders the arms (claims take the oldest armed test first). Needs 0056 and 0057.
// Returns { ok: true, replay_id, n_items } or { error }.
export async function armTest(env, { version, ids, copyFrom = null, purpose = "check", pairId = null, compareId, twice = false, scope = "full",
  scopeTickers = [], at, now = Date.now(), bundle = BUNDLE } = {}) {
  const db = env.DB;
  if (!(await manyMode(env))) return { error: "many tests at once is off (REPLAY_MANY) or the replay_items table is missing" };
  if (!PURPOSES.includes(purpose)) return { error: `purpose must be one of ${PURPOSES.join(", ")}` };
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) return { error: "no items" };
  if (version === bundle.live.version) { if (packsOn(env)) await ensureBundlePack(env, { version }); }
  else {
    const p = packsOn(env) ? await loadPackSafe(db, String(version)) : null;
    if (!p?.ok) return { error: `no verified sealed copy of ${String(version).slice(0, 20)} is stored` };
  }
  const id = `rp-${crypto.randomUUID()}`;
  const armedAt = at || nowIso(now);
  const json = JSON.stringify(list);
  const copy = copyFrom
    ? db.prepare(`INSERT INTO replay_items (replay_id, golden_id, ${COPY_COLS.join(", ")}, copied_at)
        SELECT ?1, golden_id, ${COPY_COLS.join(", ")}, ?2 FROM replay_items WHERE replay_id = ?4 AND golden_id IN (SELECT value FROM json_each(?3))`).bind(id, armedAt, json, copyFrom)
    : db.prepare(`INSERT INTO replay_items (replay_id, golden_id, ${COPY_COLS.join(", ")}, copied_at)
        SELECT ?1, id, ${COPY_COLS.join(", ")}, ?2 FROM golden_items WHERE id IN (SELECT value FROM json_each(?3))`).bind(id, armedAt, json);
  const stmts = [
    db.prepare(
      `INSERT INTO replays (id, rubric_version, base_version, kind, scope, scope_tickers, iteration, status, targets, reference_id, armed_at, n_items, summary,
                            copied, purpose, pair_id, change_key, keep, sample)
       VALUES (?1, ?2, ?3, 'baseline', ?4, ?5, 1, 'armed', '[]', NULL, ?6, ?7, NULL, 1, ?8, ?9, ?10, 0, NULL)`,
    ).bind(id, String(version), bundle.live.version, SCOPES.includes(scope) ? scope : "full", JSON.stringify(splitList(scopeTickers)), armedAt, list.length, purpose, pairId,
      String(compareId).slice(0, 80)),
    db.prepare("INSERT INTO compare_arms (replay_id, compare_id, purpose, twice) VALUES (?1, ?2, ?3, ?4)").bind(id, String(compareId).slice(0, 80), purpose, twice ? 1 : 0),
    copy,
    db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass) SELECT ?1, golden_id, 1 FROM replay_items WHERE replay_id = ?1").bind(id),
  ];
  const gone = await retentionPlan(db, { now, protect: [pairId, copyFrom] });
  if (gone.length) {
    const g = JSON.stringify(gone);
    for (const t of ["replay_grades", "replay_grade_prints", "replay_queue", "replay_items", "compare_arms"]) stmts.push(db.prepare(`DELETE FROM ${t} WHERE replay_id IN (SELECT value FROM json_each(?))`).bind(g));
    stmts.push(db.prepare("DELETE FROM replays WHERE id IN (SELECT value FROM json_each(?)) AND status != 'armed'").bind(g));
  }
  await db.batch(stmts);
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM replay_items WHERE replay_id = ?").bind(id).first())?.n || 0;
  if (n !== list.length) await db.prepare("UPDATE replays SET n_items = ? WHERE id = ?").bind(n, id).run();
  return { ok: true, replay_id: id, n_items: n, deleted: gone };
}

// Aborts one test (a superseded or aborted check's arm). Returns whether it was armed.
export async function abortTest(db, replayId, reason, now = Date.now()) {
  const r = await db.prepare(ABORT_SQL).bind(nowIso(now), JSON.stringify({ verdict: "aborted", reason }), replayId).run();
  return (r?.meta?.changes || 0) > 0;
}

// Step 3 retention: the replays to delete now (at most RETAIN_DELETE_MAX, oldest first).
async function retentionPlan(db, { now, protect = [] }) {
  const rows = (await db.prepare("SELECT id, kind, status, purpose, keep, reference_id, pair_id, armed_at, finished_at FROM replays").all()).results || [];
  let ground = [];
  try { ground = (await db.prepare("SELECT replay_id, reference_id, series_of FROM replay_ground_arms").all()).results || []; }
  catch (e) { if (!/no such table/i.test(String(e?.message || e))) throw e; }
  return retentionPick(rows, ground, { now, protect });
}
// Keeps by kind and age (RETAIN_DAYS after finishing, by class: aborted, noise, baseline, candidate),
// never an armed or pinned (keep) test or the newest finished noise run; and never a test that a kept
// test (or its grounding arm) names as its base (reference_id, reference, series) or pair, transitively.
export function retentionPick(rows, ground = [], { now = Date.now(), protect = [] } = {}) {
  const links = new Map();
  const link = (a, b) => { if (!a || !b) return; if (!links.has(a)) links.set(a, []); links.get(a).push(b); };
  for (const r of rows) { link(r.id, r.reference_id); link(r.id, r.pair_id); link(r.pair_id, r.id); }
  for (const g of ground) { link(g.replay_id, g.reference_id); link(g.replay_id, g.series_of); }
  const ts = (r) => Date.parse(r.finished_at || r.armed_at);
  const lastNoise = rows.filter((r) => r.purpose === "noise" && ["done", "passed", "failed"].includes(r.status))
    .sort((a, b) => ts(b) - ts(a) || (a.id < b.id ? 1 : -1))[0]?.id ?? null;
  const classOf = (r) => (r.status === "aborted" ? "aborted" : r.purpose === "noise" ? "noise" : r.kind === "baseline" ? "baseline" : "candidate");
  const expired = (r) => r.status !== "armed" && Number(r.keep) !== 1 && r.id !== lastNoise && now - ts(r) > RETAIN_DAYS[classOf(r)] * DAY;
  const kept = new Set(protect.filter(Boolean));
  for (const r of rows) if (!expired(r)) kept.add(r.id);
  const stack = [...kept];
  while (stack.length) {
    for (const l of links.get(stack.pop()) || []) if (!kept.has(l)) { kept.add(l); stack.push(l); }
  }
  return rows.filter((r) => !kept.has(r.id))
    .sort((a, b) => (a.armed_at < b.armed_at ? -1 : a.armed_at > b.armed_at ? 1 : a.id < b.id ? -1 : 1))
    .slice(0, RETAIN_DELETE_MAX).map((r) => r.id);
}

// --- Admin: the golden set ----------------------------------------------------------------
// POST /v1/admin/golden {items: [1-GOLDEN_MAX], replace?, dry_run?}: upsert by code (1-64 and
// frozen while any test is armed, before 0056 or with REPLAY_MANY=off).
// replace: every active item not in the payload is set inactive. The response
// never echoes expectations.
const nameRegex = new Map();
function titleNames(title, ticker) {
  if (new RegExp(`(?<![A-Za-z0-9])\\$?${ticker.replace(/\./g, "\\.")}(?![A-Za-z0-9])`).test(String(title || ""))) return true;
  if (!nameRegex.has(ticker)) nameRegex.set(ticker, phraseRegex(MATCH?.[ticker]?.terms || []));
  return Boolean(nameRegex.get(ticker)?.test(String(title || "")));
}
function validGolden(raw, covered) {
  const err = (e) => ({ error: `${raw?.code ?? "?"}: ${e}` });
  if (!raw || typeof raw !== "object") return { error: "each item must be an object" };
  const code = typeof raw.code === "string" ? raw.code.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(code)) return err("code must be 1-40 letters, digits, - or _");
  if (!CLASSES.includes(raw.class)) return err(`class must be one of ${CLASSES.join(", ")}`);
  if (!BASES.includes(raw.basis)) return err(`basis must be one of ${BASES.join(", ")}`);
  if (!FIRST_SEEN_RULES.includes(raw.first_seen_rule)) return err(`first_seen_rule must be one of ${FIRST_SEEN_RULES.join(", ")}`);
  const active = raw.active === 0 || raw.active === false ? 0 : 1;
  const ticker = String(raw.ticker || "").toUpperCase();
  if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(ticker)) return err("ticker is required");
  if (active && !covered.includes(ticker)) return err(`ticker ${ticker} is not covered: load it with active: 0`);
  const sourceKey = typeof raw.source_key === "string" ? raw.source_key.trim() : "";
  if (!sourceKey) return err("source_key is required");
  const title = typeof raw.title === "string" ? raw.title.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > 300) return err("title must be 1-300 characters");
  const excerpt = raw.excerpt == null ? null : String(raw.excerpt);
  if (excerpt != null && excerpt.length > 2500) return err("excerpt must be at most 2,500 characters");
  if (excerpt && isBlockPage(excerpt)) return err("excerpt is a block or challenge page");
  if (!Number.isFinite(Date.parse(raw.first_seen || ""))) return err("first_seen must be a date");
  if (raw.published != null && !Number.isFinite(Date.parse(raw.published))) return err("published must be a date or null");
  const affects = splitList(raw.affects);
  const expect = raw.expect;
  if (!expect || typeof expect !== "object" || Array.isArray(expect) || !Object.keys(expect).length) return err("expect must be an object keyed by ticker");
  for (const [t, v] of Object.entries(expect)) {
    // An inactive item for a name that left coverage keeps its own ticker as a key.
    if (!covered.includes(t) && (active || t !== ticker)) return err(`expect key ${t} is not a covered ticker`);
    if (v !== "duplicate") {
      const ok = Array.isArray(v) && v.length === 2 && v.every((x) => x === null || (Number.isInteger(x) && x >= 0 && x <= 100)) && (v[0] == null || v[1] == null || v[0] <= v[1]);
      if (!ok) return err(`expect ${t} must be [lo, hi] with 0 <= lo <= hi <= 100 (either may be null) or "duplicate"`);
    }
    if (t !== ticker && !affects.includes(t) && !titleNames(title, t)) return err(`expect key ${t} is neither in affects nor named in the title (the #TICKER rule)`);
  }
  return {
    item: {
      code, class: raw.class, basis: raw.basis, ticker, source_key: sourceKey, role: raw.role == null ? null : String(raw.role),
      affects: affects.length ? affects.join(",") : null, title, url: raw.url == null ? null : String(raw.url), published: raw.published ?? null,
      first_seen: String(raw.first_seen), first_seen_rule: raw.first_seen_rule, excerpt, excerpt_status: raw.excerpt_status == null ? null : String(raw.excerpt_status),
      admit: raw.admit == null ? null : String(raw.admit), expect: JSON.stringify(expect), ref: raw.ref == null ? null : String(raw.ref),
      note: raw.note == null ? null : String(raw.note).slice(0, 1000), active,
    },
  };
}

export async function goldenLoad(env, body, who, { now = Date.now(), bundle = BUNDLE, covered = COVERED.tickers } = {}) {
  const db = env.DB;
  const list = body?.items;
  // Step 3: tests read their own copy of the items, so the set is frozen only while a test armed
  // before item copies (0056) is running; the active cap is GOLDEN_MAX (LEGACY_GOLDEN_MAX before).
  const many = await manyMode(env);
  const max = many ? GOLDEN_MAX : LEGACY_GOLDEN_MAX;
  if (!Array.isArray(list) || !list.length || list.length > max) return json({ error: `items must be an array of 1-${max} golden items` }, 400);
  if (many) {
    if (await db.prepare("SELECT id FROM replays WHERE status = 'armed' AND copied = 0 LIMIT 1").first()) {
      return json({ error: "a replay is armed that was started before item copies: the golden set is frozen until it finishes or is aborted" }, 409);
    }
  } else if (await armedRow(db, { now, bundle, packs: packsOn(env) })) return json({ error: "a replay is armed: the golden set is frozen until it finishes or is aborted" }, 409);
  const items = [];
  for (const raw of list) {
    const r = validGolden(raw, covered);
    if (r.error) return json({ error: r.error }, 400);
    items.push(r.item);
  }
  const codes = items.map((i) => i.code);
  if (new Set(codes).size !== codes.length) return json({ error: "duplicate code in items" }, 400);
  const existing = new Map(((await db.prepare("SELECT code, active FROM golden_items").all()).results || []).map((r) => [r.code, r.active]));
  const keptActive = body?.replace ? 0 : [...existing].filter(([c, a]) => a === 1 && !codes.includes(c)).length;
  const active = keptActive + items.filter((i) => i.active).length;
  if (active > max) return json({ error: `${active} active golden items would exceed GOLDEN_MAX ${max}` }, 400);
  const by_class = {};
  for (const i of items) by_class[i.class] = (by_class[i.class] || 0) + 1;
  const wouldUpdate = items.filter((i) => existing.has(i.code)).length;
  const counts = { would_insert: items.length - wouldUpdate, would_update: wouldUpdate, by_class, active_after: active };
  if (body?.dry_run) return json({ dry_run: true, ...counts });
  const at = nowIso(now);
  const cols = ["code", "class", "basis", "ticker", "source_key", "role", "affects", "title", "url", "published", "first_seen", "first_seen_rule",
    "excerpt", "excerpt_status", "admit", "expect", "ref", "note", "active"];
  const stmts = [];
  if (body?.replace) stmts.push(db.prepare(`UPDATE golden_items SET active = 0 WHERE code NOT IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(codes)));
  for (const i of items) {
    stmts.push(db.prepare(
      `INSERT INTO golden_items (${cols.join(", ")}, added_at) VALUES (${cols.map(() => "?").join(", ")}, ?)
       ON CONFLICT(code) DO UPDATE SET ${cols.filter((c) => c !== "code").map((c) => `${c} = excluded.${c}`).join(", ")}`,
    ).bind(...cols.map((c) => i[c]), at));
  }
  await db.batch(stmts);
  const result = { inserted: counts.would_insert, updated: counts.would_update, by_class };
  await audit(db, who, { action: "golden_load", target_kind: "golden", target_id: null, after: result });
  return json({ ok: true, ...result, active: active });
}

// --- GET /v1/replay -------------------------------------------------------------------------
// App: the last 5 replays as counts and a verdict (no codes, no reasons).
// Admin: plus reasons, misses and regressions; ?detail=1 (&id=) adds every pair
// of one replay (the newest by default).
export async function replayRoute(env, url, role) {
  const db = env.DB;
  const many = await manyMode(env);
  const rows = (await db.prepare("SELECT * FROM replays ORDER BY armed_at DESC LIMIT 5").all()).results || [];
  const out = rows.map((r) => {
    const s = parse(r.summary, {}) || {};
    const base = { kind: r.kind, scope: r.scope, status: r.status, rubric_version: r.rubric_version, armed_at: r.armed_at, finished_at: r.finished_at,
      n_items: r.n_items, n_graded: r.n_graded, verdict: s.verdict ?? null, by_class: s.by_class ?? null };
    if (role !== "admin") return base;
    return { id: r.id, ...base, base_version: r.base_version, iteration: r.iteration, reference_id: r.reference_id, reasons: s.reasons ?? [], misses: s.misses ?? [],
      regressions: s.regressions ?? [], targets: s.targets ?? {}, extra: s.extra ?? [], warn: s.warn ?? null, reason: s.reason ?? null,
      // Step 3 (0056): the test's copy, purpose, pair, change, pin and sample.
      ...(many ? { copied: Number(r.copied) === 1, purpose: r.purpose ?? null, pair_id: r.pair_id ?? null, change: r.change_key ?? null, keep: Number(r.keep) === 1, sample: r.sample ?? null } : {}) };
  });
  const body = { replays: out, caps: replaySettings(env, many) };
  if (role === "admin" && url.searchParams.get("detail") === "1") {
    const id = url.searchParams.get("id") || rows[0]?.id || null;
    const row = id ? (rows.find((r) => r.id === id) || await db.prepare("SELECT * FROM replays WHERE id = ?").bind(id).first()) : null;
    if (row) {
      const { queue, golden, grades } = await replayRows(db, row);
      const list = pairs(golden, queue, grades);
      const gradeRows = [];
      for (const p of list) {
        for (const pass of [1, 2]) {
          const sc = pass === 1 ? p.p1 : p.p2;
          if (pass === 2 && sc == null) continue;
          gradeRows.push({ code: p.code, ticker: p.ticker, pass, score: sc, lo: p.lo, hi: p.hi, hit: p.hit });
        }
      }
      body.detail = { id, pairs: gradeRows };
      // Step 3: the fingerprints its grades were recorded under, with their parts and counts.
      if (many) {
        body.detail.fingerprints = ((await db.prepare(`SELECT p.fingerprint, p.steps, p.cli, p.model, p.live_first, COUNT(*) AS n FROM replay_grade_prints gp
          JOIN replay_prints p ON p.fingerprint = gp.fingerprint WHERE gp.replay_id = ? GROUP BY p.fingerprint ORDER BY n DESC, p.fingerprint LIMIT 20`).bind(row.id).all()).results || [])
          .map((f) => ({ ...f }));
      }
    }
  }
  return json(body);
}

// /v1/ops replay line (tuning.js): one SELECT on replays_status, at most 2 rows;
// the counters are stored on the row. null on a database before migration 0018.
export async function replayOps(db) {
  try {
    const rows = (await db.prepare(
      `SELECT * FROM (SELECT kind, scope, status, rubric_version, n_graded, n_items, finished_at, json_extract(summary, '$.verdict') AS verdict
                        FROM replays WHERE status = 'armed' ORDER BY armed_at DESC LIMIT 1)
       UNION ALL
       SELECT * FROM (SELECT kind, scope, status, rubric_version, n_graded, n_items, finished_at, json_extract(summary, '$.verdict') AS verdict
                        FROM replays WHERE status IN ('done','passed','failed','aborted') ORDER BY armed_at DESC LIMIT 1)`,
    ).all()).results || [];
    const armed = rows.find((r) => r.status === "armed");
    const last = rows.find((r) => FINISHED.includes(r.status));
    return {
      armed: armed ? { kind: armed.kind, scope: armed.scope, rubric_version: armed.rubric_version, n_graded: armed.n_graded, n_items: armed.n_items } : null,
      last: last ? { kind: last.kind, status: last.status, finished_at: last.finished_at, verdict: last.verdict ?? null } : null,
    };
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e))) return null;
    throw e;
  }
}
