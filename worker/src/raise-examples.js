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
//   claim: attachRaises (index.js, the coverage and aux claim cases, before the ledger stamps the claim): the few
//          raises in force that match each claimed item (same company, same source), capped per item and per claim,
//          the rest counted, so for every served item: listed of its company + more + held = on record. A raise
//          on a golden test item or on a twin of one is held: counted, never shown. "Golden test item" is a row of
//          golden_items or of the item copies of an armed test (replay_items, migration 0056): the golden set can be
//          edited while a test runs, so the hold also covers the copy that test grades.
//   tile : raise_shown "Raises shown to the grader add up to raises on record" (raiseShownCheck).
//   replay: raiseReplay(env, out, arm): the same block on the items of a grounding replay arm that lists "raises",
//          as of the arm's as_of; the arm alone decides (no switch is read). Golden refs and their twins are held.
// Switches (Worker secrets), trimmed and lower-cased: RAISE_EXAMPLES unset, off or anything unknown = off (no D1 call
// here except the admin route and a replay arm that lists raises); record or on = capture each tick and the tiles
// count; on = also the block in the coverage claim. RAISE_EXAMPLES_AUX=on (with record or on) = the block in the aux
// claim. With the block not served nothing here changes a byte any grader route answers.
import { json, nowIso, LABEL_REASONS } from "./lib.js";
import { RAISE_RANK, RAISE_LABELS, isDirectionRow } from "./raise.js";
import { residualOf } from "./tune-math.js";
// Label removal (LABEL_REMOVE, on unless "off"; label-live.js): a removed label is never captured, leaves raise_kept and
// leaves every claim made after the removal (as of the claim's time, so a claim made before it replays unchanged).
import { andLive, andLiveAsOf, inForceIds, labelRemoveOn } from "./label-live.js";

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
// The aux claim block: RAISE_EXAMPLES record or on, and RAISE_EXAMPLES_AUX=on.
export const raiseAuxOn = (env) => raiseMode(env) !== "off" && auxSwitch(env) === "on";
// Whether a live claim of this pipeline carries the block.
export const raisesServed = (env, pipeline) => (pipeline === "aux" ? raiseAuxOn(env) : pipeline === "coverage" && raiseMode(env) === "on");

const scoreOf = (x) => (x === null || x === undefined || x === "" || typeof x === "boolean" ? NaN : Number(x));
// How far the label moved its card: max(0, the tuning residual, the label's rank minus the score the analyst saw);
// 0 for a label that is not a raise or a card without a score. Grading direction (2026-12-02): a Too low stored with an
// owner 1-100 grade (raise.js isDirectionRow) moved its card by the grade's own distance, max(0, grade - score), as the
// lift counts an owner grade; every other row (a label alone, or High / Medium with a grade) as before.
// The rank stored with such a row is still RAISE_RANK.too_low (70: the table's CHECK allows 70 or 90 only), not the
// grade, and its residual column holds the real distance. When served (RAISE_EXAMPLES=on, or a replay arm), a row with
// the owner's number is served at that number (servedRank), so "a 45 over Claude's 33" reads rank 45, not 70.
export function raiseResidual(label, score, ownerScore = null) {
  const s = scoreOf(score);
  if (!RAISE_LABELS.includes(label) || !Number.isFinite(s)) return 0;
  if (label === "too_low" && isDirectionRow(label, ownerScore)) return Math.max(0, Number(ownerScore) - s);
  return Math.max(0, residualOf({ label, score: s }) ?? 0, RAISE_RANK[label] - s);
}

// Clip by code points, so a surrogate pair is never split.
export const clipPoints = (s, n) => Array.from(String(s)).slice(0, n).join("");
const clipOrNull = (s, n) => (s === null || s === undefined ? null : clipPoints(s, n));

const warned = new Set();
function warnOnce(tag, e, words = "unavailable") {
  if (warned.has(tag)) return;
  warned.add(tag);
  console.warn(`raise examples: ${tag} ${words}`, e?.name || "Error");
}
// Tests only: forget which tags warned.
export function resetRaiseWarnings() { warned.clear(); }

// The raise rule in SQL, for the labels high, medium and too_low on a grade the analyst saw. A Too low stored with an
// owner grade moved its card only when the grade is above that score (raiseResidual).
const RAISE_MOVED = `f.grade_id IS NOT NULL AND g.score IS NOT NULL
   AND ((f.label = 'too_low' AND (f.owner_score IS NULL OR f.owner_score > g.score)) OR (f.label = 'high' AND g.score < ${RAISE_RANK.high}) OR (f.label = 'medium' AND g.score < ${RAISE_RANK.medium}))`;

const raiseSql = (B) => Object.freeze({
  // The newest captured label id of one pipeline (covering unique index).
  cursor: "SELECT COALESCE(MAX(feedback_id), 0) AS n FROM raise_examples WHERE pipeline = ?1",
  // Raise labels after the cursor that moved their card: label rows by primary-key range, item and grade by primary
  // key. The score test is raiseResidual > 0 for these three labels (High below 90, Medium below 70, Too low on any
  // score, or with an owner grade above the score), so every row read is one the stage writes and a label that moved nothing never holds the cursor back;
  // exampleValues stays the authority.
  candidates: (live) => Object.freeze({
    coverage: `SELECT f.id AS feedback_id, f.universe_id, f.item_id, COALESCE(f.ticker, i.ticker) AS subject, NULL AS subject_name, i.source_key,
       f.label, f.owner_score, f.grade_id, f.created_at, g.score, g.band, g.event_type, i.title, i.headline
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
 WHERE f.id > ?1 AND f.label IN ('high','medium','too_low')${andLive(live, "f", "coverage")} AND ${RAISE_MOVED}
 ORDER BY f.id LIMIT ${CAPTURE_LIMIT}`,
    aux: `SELECT f.id AS feedback_id, f.universe_id, f.item_id, i.entity_key AS subject, COALESCE(g.entity, i.entity_name) AS subject_name, i.source_key,
       f.label, f.owner_score, f.grade_id, f.created_at, g.score, g.band, g.event_type, i.title, i.headline
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
 WHERE f.id > ?1 AND f.label IN ('high','medium','too_low')${andLive(live, "f", "aux")} AND ${RAISE_MOVED}
 ORDER BY f.id LIMIT ${CAPTURE_LIMIT}`,
  }),
  // One per kept row, each its own batch call (19 parameters).
  insert: `INSERT INTO raise_examples (universe_id, pipeline, feedback_id, item_id, subject, subject_name, source_key, event_type, label, rank,
  seen_grade_id, seen_score, seen_band, residual, headline, title, labelled_at, at, v)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
ON CONFLICT (pipeline, feedback_id) DO NOTHING`,
  // The raise labels in force of one universe (?1): the latest label of each card (coverage: item and ticker;
  // aux: item), with the score of the grade the analyst saw and whether it was captured. ?2: null, or a time; a label
  // made at or after it is left out (the tile leaves out labels the capture stage may not have reached yet).
  inForce: (live) => Object.freeze({
    coverage: `SELECT f.id AS feedback_id, f.item_id, COALESCE(f.ticker, i.ticker) AS subject, i.source_key, f.label, f.owner_score, f.grade_id, g.score,
       CASE WHEN x.id IS NULL THEN 0 ELSE 1 END AS kept
  FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
  LEFT JOIN raise_examples x ON x.pipeline = 'coverage' AND x.feedback_id = f.id
 WHERE f.id IN (${inForceIds(live, "coverage")}) AND f.universe_id = ?1 AND f.label IN ('high','medium','too_low')
   AND (?2 IS NULL OR f.created_at < ?2)
 ORDER BY f.id LIMIT ${IN_FORCE_LIMIT}`,
    aux: `SELECT f.id AS feedback_id, f.item_id, i.entity_key AS subject, i.source_key, f.label, f.owner_score, f.grade_id, g.score,
       CASE WHEN x.id IS NULL THEN 0 ELSE 1 END AS kept
  FROM aux_feedback f JOIN aux_items i ON i.id = f.item_id LEFT JOIN aux_grades g ON g.id = f.grade_id
  LEFT JOIN raise_examples x ON x.pipeline = 'aux' AND x.feedback_id = f.id
 WHERE f.id IN (${inForceIds(live, "aux")}) AND f.universe_id = ?1 AND f.label IN ('high','medium','too_low')
   AND (?2 IS NULL OR f.created_at < ?2)
 ORDER BY f.id LIMIT ${IN_FORCE_LIMIT}`,
  }),
  // Golden test items that are stored cards (no LIKE: D1's pattern limit).
  golden: `SELECT ref FROM golden_items WHERE universe_id = ?1 AND substr(ref, 1, 5) = 'item:' LIMIT ${GOLDEN_LIMIT}`,
});
// The live forms (LABEL_REMOVE on, the default) and the LABEL_REMOVE=off forms (the text before label removal).
const raiseSqlOf = (live) => { const B = raiseSql(); return Object.freeze({ ...B, candidates: B.candidates(live), inForce: B.inForce(live) }); };
export const RAISE_SQL = raiseSqlOf(true);
export const RAISE_SQL_OFF = raiseSqlOf(false);

// The insert's 19 values for one candidate row, or null when the row is not a raise (no grade, no score, or a
// label that moved nothing).
export function exampleValues(r, pipeline, at) {
  if (r?.grade_id === null || r?.grade_id === undefined) return null;
  const residual = raiseResidual(r.label, r.score, r.owner_score);
  if (!(residual > 0)) return null;
  return [r.universe_id ?? RAISE_UNIVERSE, pipeline, r.feedback_id, r.item_id, r.subject, clipOrNull(r.subject_name, NAME_KEEP), r.source_key,
    clipOrNull(r.event_type, EVENT_KEEP), r.label, RAISE_RANK[r.label], r.grade_id, scoreOf(r.score), r.band ?? "", residual,
    clipOrNull(r.headline, HEADLINE_KEEP), clipPoints(r.title ?? "", TITLE_KEEP), r.created_at, at, V];
}

async function capturePipeline(db, pipeline, at, live = true) {
  const n = { read: 0, kept: 0, written: 0, refused: 0 };
  const cursor = Number((await db.prepare(RAISE_SQL.cursor).bind(pipeline).first())?.n) || 0;
  const rows = (await db.prepare((live ? RAISE_SQL : RAISE_SQL_OFF).candidates[pipeline]).bind(cursor).all())?.results || [];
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
      try { out[p] = await capturePipeline(env.DB, p, at, labelRemoveOn(env)); } catch (e) { out[p] = { error: true }; warnOnce("capture", e); }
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
async function inForce(db, pipeline, universe, before = null, live = true) {
  const rows = (await db.prepare((live ? RAISE_SQL : RAISE_SQL_OFF).inForce[pipeline]).bind(universe, before).all())?.results || [];
  const raises = rows.filter((r) => r.grade_id !== null && r.grade_id !== undefined && raiseResidual(r.label, r.score, r.owner_score) > 0)
    .map((r) => ({ feedback_id: Number(r.feedback_id), item_id: Number(r.item_id), subject: r.subject, source_key: r.source_key, kept: Number(r.kept) === 1 }));
  return { raises, cut: rows.length >= IN_FORCE_LIMIT };
}

// --- The raises in the claim -----------------------------------------------------------------------
export const PER_ITEM = 3;
export const PER_CLAIM = Object.freeze({ coverage: 6, aux: 4 });
export const POOL_LIMIT = 500;          // pool rows a claim; at the limit the block says cut (counts are lower bounds)
export const ATTACH_TIMER_MS = 1000;
export const GOLDEN_CACHE_MS = 60_000;  // golden refs and their twins, per D1 binding
export const TEXT_CHARS = 140;
export const NOTE_CHARS = 400;
export const NAME_CHARS = 60;
export const CLAIM_KEYS_MAX = 60;       // subjects and sources a pool statement asks for; subjects listed in the block
export const TWIN_DAYS_MS = 3 * 86_400_000;
export const BLOCK_BYTES = Object.freeze({ coverage: 12_000, aux: 8_000 });
export const EXAMPLE_BYTES = 2_000;     // one served example, as JSON
// A captured row's `at` is its tick's scheduled time, and the row is written later in that tick, so a claim made in
// between may not have seen it. The raise_shown tile accepts a record either way for rows captured this close before
// the claim (KEPT_YOUNG_MS's bound on a tick).
export const SHOWN_LAG_MS = KEPT_YOUNG_MS;
// Every character a served text may not hold (C0, C1, bidi and zero-width marks, line and paragraph separators)
// becomes a space; then whitespace squashes and every bar becomes a broken bar, so no text can hold "||".
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g;
const DIGITS_RE = /^[0-9]{1,12}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// live (LABEL_REMOVE on): a later label removed by the claim time (?2) does not supersede the example, and an example
// whose own label was removed by then leaves the block.
const poolSql = (pipeline, live = true) => {
  const labels = pipeline === "aux" ? "aux_feedback" : "feedback";
  const later = (pipeline === "aux"
    ? "SELECT 1 FROM aux_feedback n WHERE n.item_id = x.item_id AND n.id > x.feedback_id AND n.created_at <= ?2"
    : "SELECT 1 FROM feedback n WHERE n.item_id = x.item_id AND n.ticker = x.subject AND n.id > x.feedback_id AND n.created_at <= ?2")
    + andLiveAsOf(live, "n", pipeline, "?2");
  return `WITH pick AS (
  SELECT id FROM raise_examples WHERE pipeline = '${pipeline}' AND universe_id = ?1 AND subject IN (SELECT value FROM json_each(?3))
  UNION
  SELECT id FROM raise_examples WHERE pipeline = '${pipeline}' AND universe_id = ?1 AND source_key IN (SELECT value FROM json_each(?4)))
SELECT x.id, x.feedback_id, x.item_id, x.subject, x.subject_name, x.source_key, x.event_type, x.label, x.rank, x.seen_score, x.seen_band,
       x.residual, x.headline, x.title, x.labelled_at, f.note, f.reason, f.owner_score
  FROM pick p CROSS JOIN raise_examples x ON x.id = p.id JOIN ${labels} f ON f.id = x.feedback_id
 WHERE x.at <= ?2${andLiveAsOf(live, "f", pipeline, "?2")}
   AND NOT EXISTS (${later})
 ORDER BY x.id DESC LIMIT ${POOL_LIMIT}`;
};

export const CLAIM_SQL = Object.freeze({
  // The raises in force as of ?2 whose company (?3) or source (?4) is in the claim (?1 universe).
  pool: Object.freeze({ coverage: poolSql("coverage"), aux: poolSql("aux") }),
  // LABEL_REMOVE=off: the pool before label removal.
  poolOff: Object.freeze({ coverage: poolSql("coverage", false), aux: poolSql("aux", false) }),
  // Golden refs that are stored cards (RAISE_SQL.golden); then their twins, each by the JSON array ?1 of the refs' ids.
  golden: RAISE_SQL.golden,
  // Story twins: the same story_key, story_of either way.
  storyTwins: `SELECT id FROM items
 WHERE (story_key IN (SELECT story_key FROM items WHERE id IN (SELECT value FROM json_each(?1)) AND story_key IS NOT NULL) AND story_key IS NOT NULL)
    OR (story_of IN (SELECT value FROM json_each(?1)) AND story_of IS NOT NULL)
    OR id IN (SELECT story_of FROM items WHERE id IN (SELECT value FROM json_each(?1)) AND story_of IS NOT NULL)
 LIMIT ${GOLDEN_LIMIT}`,
  // Items graded as duplicates of a ref (dup_of is text: coverage ids as strings).
  dupTwins: `SELECT item_id FROM grades WHERE dup_of IN (SELECT CAST(value AS TEXT) FROM json_each(?1)) AND dup_of IS NOT NULL LIMIT ${GOLDEN_LIMIT}`,
  // The items a ref was itself graded a duplicate of.
  refDups: `SELECT DISTINCT dup_of FROM grades WHERE item_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?1)) AND dup_of IS NOT NULL LIMIT ${GOLDEN_LIMIT}`,
  // The item copies of the armed tests (replay_items, migration 0056; ?1 universe): each copy is held as its golden
  // row is (a ref that is a stored card, else a no-ref item), so editing golden_items mid-test never unholds an item
  // a running test grades. Every copy counts: a copy is made only of an item the test grades.
  copies: `SELECT DISTINCT ref, ticker, source_key, first_seen FROM replay_items WHERE universe_id = ?1 AND replay_id IN (SELECT id FROM replays WHERE status = 'armed') LIMIT ${GOLDEN_LIMIT}`,
  // Active golden items that are not stored cards (?1 universe).
  noRef: `SELECT ticker, source_key, first_seen FROM golden_items WHERE universe_id = ?1 AND active = 1 AND (ref IS NULL OR substr(ref, 1, 5) != 'item:') LIMIT ${GOLDEN_LIMIT}`,
  // First sightings of the pool rows' items that share a company and source with a no-ref golden item.
  firstSeen: `SELECT id, nm_first_seen FROM items WHERE id IN (SELECT value FROM json_each(?1)) LIMIT ${GOLDEN_LIMIT}`,
});

// A served text: forbidden characters to spaces, whitespace squashed, trimmed, bars as broken bars, clipped by code
// points. null when nothing is left.
export function cleanText(v, n) {
  if (v === null || v === undefined) return null;
  const s = clipPoints(String(v).replace(STRIP_RE, " ").replace(/\s+/g, " ").trim().replaceAll("|", "\u00a6"), n).trim();
  return s || null;
}

const rowsOf = async (stmt) => (await stmt.all())?.results || [];
// A golden or twin read that returns its whole LIMIT warns once with a fixed tag ("golden refs at limit") and goes on.
const atLimit = (rows) => { if (rows.length >= GOLDEN_LIMIT) warnOnce("golden refs", { name: "Limit" }, "at limit"); return rows; };

// The item copies of the armed tests (CLAIM_SQL.copies): [] before migration 0056 (no replay_items table); any other
// failure throws.
const isCardRef = (ref) => typeof ref === "string" && ref.slice(0, 5) === "item:";
async function armedCopies(db, universe) {
  try { return atLimit(await rowsOf(db.prepare(CLAIM_SQL.copies).bind(universe))); }
  catch (e) { if (/no such table: replay_items/i.test(String(e?.message ?? ""))) return []; throw e; }
}

// The golden hold of a universe: { items: Set of held item ids (refs, story twins, duplicate twins), noRef: [{ ticker,
// source_key, at }] }. Every item: ref counts, active or not. The armed tests' item copies count as golden rows (a
// copy's card ref as a ref, a copy with none as a no-ref item), so a golden edit mid-test never unholds a test item.
// Cached per D1 binding for GOLDEN_CACHE_MS. Throws when a read fails (the caller decides).
const goldenCache = new WeakMap();
async function goldenHold(db, universe, now) {
  const hit = goldenCache.get(db);
  if (hit && hit.universe === universe && now >= hit.at && now - hit.at < GOLDEN_CACHE_MS) return hit.value;
  const copies = await armedCopies(db, universe);
  const refs = new Set();
  for (const r of [...atLimit(await rowsOf(db.prepare(CLAIM_SQL.golden).bind(universe))), ...copies.filter((c) => isCardRef(c.ref))]) {
    const digits = typeof r.ref === "string" ? r.ref.slice(5) : "";
    if (DIGITS_RE.test(digits)) refs.add(Number(digits));
  }
  const items = new Set(refs);
  if (refs.size) {
    const ids = JSON.stringify([...refs]);
    for (const r of atLimit(await rowsOf(db.prepare(CLAIM_SQL.storyTwins).bind(ids)))) items.add(Number(r.id));
    for (const r of atLimit(await rowsOf(db.prepare(CLAIM_SQL.dupTwins).bind(ids)))) items.add(Number(r.item_id));
    for (const r of atLimit(await rowsOf(db.prepare(CLAIM_SQL.refDups).bind(ids)))) {
      const v = typeof r.dup_of === "string" ? r.dup_of : typeof r.dup_of === "number" ? String(r.dup_of) : "";
      if (DIGITS_RE.test(v)) items.add(Number(v));
    }
  }
  const noRef = [...atLimit(await rowsOf(db.prepare(CLAIM_SQL.noRef).bind(universe))), ...copies.filter((c) => !isCardRef(c.ref))]
    .map((r) => ({ ticker: r.ticker, source_key: r.source_key, at: Date.parse(r.first_seen) })).filter((g) => Number.isFinite(g.at));
  const value = { items, noRef };
  goldenCache.set(db, { at: now, universe, value });
  return value;
}

// Ids of the rows (coverage) held as no-ref golden twins: the same company and source as an active golden item that
// is not a stored card, first seen within TWIN_DAYS_MS of it. One read, only when some row shares a company and
// source with such an item; a failed read holds nothing more (the claim answers as usual).
async function noRefTwins(db, rows, noRef) {
  const held = new Set();
  const near = rows.filter((x) => noRef.some((g) => g.ticker === x.subject && g.source_key === x.source_key));
  if (!near.length) return held;
  let seen;
  try {
    const ids = [...new Set(near.map((x) => Number(x.item_id)))];
    seen = new Map((await rowsOf(db.prepare(CLAIM_SQL.firstSeen).bind(JSON.stringify(ids)))).map((r) => [Number(r.id), Date.parse(r.nm_first_seen)]));
  } catch (e) {
    warnOnce("twins", e);
    return held;
  }
  for (const x of near) {
    const t = seen.get(Number(x.item_id));
    if (Number.isFinite(t) && noRef.some((g) => g.ticker === x.subject && g.source_key === x.source_key && Math.abs(t - g.at) <= TWIN_DAYS_MS)) held.add(x.id);
  }
  return held;
}

// The golden hold of some coverage rows ({ id, item_id, subject, source_key }): a function row -> held. null when a
// golden read failed.
async function heldOf(db, rows, universe, now) {
  try {
    const g = await goldenHold(db, universe, now);
    const twins = await noRefTwins(db, rows, g.noRef);
    return (x) => g.items.has(Number(x.item_id)) || twins.has(x.id);
  } catch (e) {
    warnOnce("golden", e);
    return null;
  }
}

const subjectOf = (it, pipeline) => (pipeline === "aux" ? it?.entity_key : it?.ticker);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const evOf = (x) => (typeof x.event_type === "string" && EVENT_RE.test(x.event_type) ? x.event_type.toLowerCase() : null);

// Within an item's PER_ITEM, distinct event types go first; a row with no event type never holds another back.
// Returns the rows taken, in the order of `sorted`.
function spread(sorted, n) {
  const want = new Set(), events = new Set();
  for (const x of sorted) {
    if (want.size >= n) break;
    const ev = evOf(x);
    if (ev === null || !events.has(ev)) { want.add(x); if (ev !== null) events.add(ev); }
  }
  for (const x of sorted) { if (want.size >= n) break; want.add(x); }
  return sorted.filter((x) => want.has(x));
}

// The pick (pure, deterministic). items: the claim's items in claim order; pool: the raises in force; golden: Set of
// held item ids (coverage only); twins: Set of held row ids (coverage only); claimIds: the claim's item ids (no item
// ever sees its own raise or one on another item of the claim). A row whose company or source is not a key is held.
// -> { chosen: [rows], records: [per item { ids, more, held } or null], subjects: Map subject -> { on_record, held }
// in claim order }, with, for every item, ids of its company + more + held = on_record of its company.
export function pickRaises(items, pool, { pipeline, golden = new Set(), twins = new Set(), claimIds = new Set() } = {}) {
  const held = (x) => (pipeline === "coverage" && (golden.has(Number(x.item_id)) || twins.has(x.id)))
    || typeof x.subject !== "string" || !KEY_RE.test(x.subject) || typeof x.source_key !== "string" || !KEY_RE.test(x.source_key);
  const usable = pool.filter((x) => !held(x));
  const order = (a, b) => a.tier - b.tier || b.x.residual - a.x.residual || cmp(b.x.labelled_at, a.x.labelled_at) || b.x.id - a.x.id;
  const wants = items.map((it) => {
    const subject = subjectOf(it, pipeline), source = it?.source_key;
    const cands = [];
    for (const x of usable) {
      if (claimIds.has(Number(x.item_id))) continue;
      const s = x.subject === subject, o = x.source_key === source;
      if (s || o) cands.push({ x, tier: s && o ? 1 : s ? 2 : 3 });
    }
    cands.sort(order);
    const tierOf = new Map(cands.map((c) => [c.x, c.tier]));
    return spread(cands.map((c) => c.x), PER_ITEM).map((x) => ({ x, tier: tierOf.get(x) }));
  });
  const wanted = new Map();
  for (const w of wants) for (const { x, tier } of w) {
    const e = wanted.get(x) || { x, best: tier, n: 0 };
    e.best = Math.min(e.best, tier);
    e.n += 1;
    wanted.set(x, e);
  }
  const chosen = new Set([...wanted.values()].sort((a, b) => a.best - b.best || b.n - a.n || b.x.residual - a.x.residual || b.x.id - a.x.id)
    .slice(0, PER_CLAIM[pipeline]).map((e) => e.x));
  const subjects = new Map();
  for (const it of items) {
    const s = subjectOf(it, pipeline);
    if (subjects.has(s)) continue;
    const mine = pool.filter((x) => x.subject === s);
    subjects.set(s, { on_record: mine.length, held: mine.filter(held).length });
  }
  const records = items.map((it, k) => {
    const s = subjectOf(it, pipeline);
    const { on_record, held: h } = subjects.get(s);
    const ids = wants[k].filter(({ x }) => chosen.has(x)).map(({ x }) => x);
    if (on_record === 0 && ids.length === 0) return null;
    const same = ids.filter((x) => x.subject === s).length;
    return { ids: ids.map((x) => x.id), more: on_record - h - same, held: h };
  });
  return { chosen: [...chosen], records, subjects };
}

// The rank an example is served with. The stored rank is 70 or 90 (the column CHECK) and the table refuses updates, so a
// raise stored with the owner's 1-100 number (a Too low by direction, or a High or Medium from the slider) is served at
// that number, read from its label row (for a direction row it equals the score seen plus the stored residual); a
// label alone keeps its stored rank.
export function servedRank(x) {
  const o = x?.owner_score;
  return Number.isInteger(o) && o >= 1 && o <= 100 ? o : x.rank;
}

// One served example, at most EXAMPLE_BYTES of JSON: a shorter note first, then a shorter text.
function exampleOf(x, pipeline) {
  const day = typeof x.labelled_at === "string" ? x.labelled_at.slice(0, 10) : "";
  const e = { id: x.id, feedback_id: x.feedback_id, item_id: x.item_id, subject: x.subject,
    subject_name: pipeline === "aux" ? cleanText(x.subject_name, NAME_CHARS) : null, source_key: x.source_key,
    event_type: typeof x.event_type === "string" && EVENT_RE.test(x.event_type) ? x.event_type : null, label: x.label, rank: servedRank(x),
    seen_score: x.seen_score, seen_band: x.seen_band, labelled_on: DAY_RE.test(day) ? day : null,
    text: cleanText(x.headline, TEXT_CHARS) ?? cleanText(x.title, TEXT_CHARS) ?? "", note: cleanText(x.note, NOTE_CHARS),
    reason: LABEL_REASONS.includes(x.reason) ? x.reason : null };
  for (const n of [200, 100, 50, 0]) {
    if (bytesOf(e) <= EXAMPLE_BYTES) return e;
    e.note = n && e.note !== null ? cleanText(e.note, n) : null;
  }
  for (const n of [70, 35]) {
    if (bytesOf(e) <= EXAMPLE_BYTES) return e;
    e.text = clipPoints(e.text, n).trim();
  }
  return e;
}

export const bytesOf = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
// Keeps the block within its byte cap (today's data never reaches it): shorter notes first, then shorter texts, then
// the last subjects (their counts stay on each item).
function fitBlock(block, cap) {
  for (const n of [200, 100, 50, 0]) {
    if (bytesOf(block) <= cap) return block;
    for (const e of block.examples) e.note = n && e.note !== null ? cleanText(e.note, n) : null;
  }
  for (const n of [70, 35]) {
    if (bytesOf(block) <= cap) return block;
    for (const e of block.examples) e.text = clipPoints(e.text, n).trim();
  }
  while (bytesOf(block) > cap && block.subjects.length) block.subjects.pop();
  return block;
}

const firstDistinct = (values, n) => [...new Set(values.filter((v) => typeof v === "string" && v !== ""))].slice(0, n);

// The plan for one claim: { block, records } (records aligned with items; null = no per-item key). Reads only; throws
// on a failed pool or golden read. asOf: the ISO time the raises are in force at.
export async function raisePlan(db, pipeline, items, { asOf, now = Date.now(), claimIds = new Set(), universe = RAISE_UNIVERSE, live = true } = {}) {
  const subjects = firstDistinct(items.map((it) => subjectOf(it, pipeline)), CLAIM_KEYS_MAX);
  const sources = firstDistinct(items.map((it) => it?.source_key), CLAIM_KEYS_MAX);
  const pool = (await rowsOf(db.prepare((live ? CLAIM_SQL.pool : CLAIM_SQL.poolOff)[pipeline]).bind(universe, asOf, JSON.stringify(subjects), JSON.stringify(sources))))
    .map((x) => ({ ...x, id: Number(x.id), item_id: Number(x.item_id), residual: Number(x.residual) }));
  let golden = new Set(), twins = new Set();
  if (pipeline === "coverage" && pool.length) {
    const g = await goldenHold(db, universe, now);
    golden = g.items;
    twins = await noRefTwins(db, pool, g.noRef);
  }
  const pick = pickRaises(items, pool, { pipeline, golden, twins, claimIds });
  const examples = pick.chosen.map((x) => exampleOf(x, pipeline))
    .sort((a, b) => cmp(a.subject, b.subject) || b.rank - a.rank || b.id - a.id);
  const listed = (s) => examples.filter((e) => e.subject === s).length;
  const subjectRows = [...pick.subjects].filter(([, v]) => v.on_record > 0).slice(0, CLAIM_KEYS_MAX)
    .map(([subject, v]) => ({ subject, on_record: v.on_record, listed: listed(subject), held: v.held }));
  const block = fitBlock({ v: 1, examples, subjects: subjectRows, cut: pool.length >= POOL_LIMIT }, BLOCK_BYTES[pipeline]);
  return { block, records: pick.records };
}

// The claim decoration. Returns `out`: untouched, with no statement, unless the switch serves this pipeline and the
// claim has items; else, inside one race against the timer, the plan is read and built, and only when it wins are
// the keys added, all at once: owner_raises on each item that has raises on record or listed, and owner_raises last
// on the claim. A timeout or any failure leaves `out` exactly as with the switch off. Never throws; not counted in
// max_chars, and it runs after the lease, so no item is held back or dropped.
export async function attachRaises(env, pipeline, out, { now = Date.now(), timerMs = ATTACH_TIMER_MS } = {}) {
  try {
    if (!raisesServed(env, pipeline) || !Array.isArray(out?.items) || !out.items.length) return out;
    const items = out.items;
    const claimIds = new Set(items.map((it) => Number(it?.item_id)).filter(Number.isFinite));
    const work = raisePlan(env.DB, pipeline, items, { asOf: nowIso(now), now, claimIds, live: labelRemoveOn(env) });
    work.catch(() => {});
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timerMs); });
    let plan;
    try { plan = await Promise.race([work, late]); } finally { clearTimeout(timer); }
    if (!plan) { warnOnce("claim timer", { name: "Timeout" }); return out; }
    items.forEach((it, k) => { if (plan.records[k]) it.owner_raises = plan.records[k]; });
    out.owner_raises = plan.block;
  } catch (e) {
    warnOnce("claim", e);
  }
  return out;
}

// The replay decoration, for a grounding arm whose components list "raises" (the caller reads the arm and passes
// it). The arm alone decides: no raise switch is read, so a switch changed while the arm is armed changes nothing.
// Returns `out`: untouched, with no statement, unless the arm lists raises, its as_of is a time and the claim has
// items. The raises are those in force at arm.as_of (every arm of a series shares the first arm's as_of, so each sees
// one fixed set: a raise kept or a label made after it changes nothing). Replay items carry golden ids, never card
// ids, so no item id is excluded (a golden id equal to a card id never hides that card's raise); every golden ref and
// every twin of a golden item is held, as in the live claim. Same caps, race and keys as attachRaises; a timeout or
// any failure leaves `out` exactly as it was. Never throws.
export async function raiseReplay(env, out, arm, { now = Date.now(), timerMs = ATTACH_TIMER_MS } = {}) {
  try {
    if (!arm || typeof arm !== "object" || !Array.isArray(arm.components) || !arm.components.includes("raises")) return out;
    if (!Array.isArray(out?.items) || !out.items.length) return out;
    const asOfMs = typeof arm.as_of === "string" ? Date.parse(arm.as_of) : NaN;
    if (!Number.isFinite(asOfMs)) return out;
    const items = out.items;
    const work = raisePlan(env.DB, "coverage", items, { asOf: nowIso(asOfMs), now, claimIds: new Set(), live: labelRemoveOn(env) });
    work.catch(() => {});
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timerMs); });
    let plan;
    try { plan = await Promise.race([work, late]); } finally { clearTimeout(timer); }
    if (!plan) { warnOnce("replay timer", { name: "Timeout" }); return out; }
    items.forEach((it, k) => { if (plan.records[k]) it.owner_raises = plan.records[k]; });
    out.owner_raises = plan.block;
  } catch (e) {
    warnOnce("replay", e);
  }
  return out;
}

// --- raise_shown ------------------------------------------------------------------------------------------
const DAY_MS = 86_400_000;
const CHUNK_BYTES = 60_000;
export const SHOWN_SQL = Object.freeze({
  // The day's served items (?1 day start, ?2 next day, ?3 universe); run_facts names each run's pipeline once.
  served: `SELECT c.id, c.pipeline, c.item_id, c.subject, c.at, json_extract(c.meta_json, '$.owner_raises') AS r
  FROM run_facts f CROSS JOIN claim_inputs c ON c.run_id = f.run_id AND c.pipeline = f.pipeline AND c.kind = 'claim'
 WHERE f.first_at >= ?1 AND f.first_at < ?2 AND +f.universe_id = ?3`,
  // The kept raises of those companies (subject index).
  bySubject: "SELECT id, feedback_id, item_id, subject, at FROM raise_examples WHERE pipeline = ?1 AND universe_id = ?2 AND subject IN (SELECT value FROM json_each(?3))",
  // Listed raises of another company (primary key; the unary + keeps the planner off the pipeline index).
  byId: "SELECT id, feedback_id, item_id, subject, at FROM raise_examples WHERE +pipeline = ?1 AND id IN (SELECT value FROM json_each(?2))",
  // The label rows of the raised items, to tell what was in force when.
  // LABEL_REMOVE on: with each row's removal time (unaliased, so the plan keeps naming the label table).
  later: Object.freeze({
    coverage: "SELECT feedback.id, feedback.item_id, feedback.ticker, feedback.created_at, lr.removed_at FROM feedback LEFT JOIN label_removals lr ON lr.pipeline = 'coverage' AND lr.feedback_id = feedback.id WHERE feedback.item_id IN (SELECT value FROM json_each(?1))",
    aux: "SELECT aux_feedback.id, aux_feedback.item_id, NULL AS ticker, aux_feedback.created_at, lr.removed_at FROM aux_feedback LEFT JOIN label_removals lr ON lr.pipeline = 'aux' AND lr.feedback_id = aux_feedback.id WHERE aux_feedback.item_id IN (SELECT value FROM json_each(?1))",
  }),
  // LABEL_REMOVE=off: the reads before label removal.
  laterOff: Object.freeze({
    coverage: "SELECT id, item_id, ticker, created_at FROM feedback WHERE item_id IN (SELECT value FROM json_each(?1))",
    aux: "SELECT id, item_id, NULL AS ticker, created_at FROM aux_feedback WHERE item_id IN (SELECT value FROM json_each(?1))",
  }),
});

// JSON arrays of the values, each at most CHUNK_BYTES.
function jsonChunks(values) {
  const out = [];
  let part = [];
  for (const v of values) {
    if (part.length && JSON.stringify([...part, v]).length > CHUNK_BYTES) { out.push(JSON.stringify(part)); part = []; }
    part.push(v);
  }
  if (part.length) out.push(JSON.stringify(part));
  return out;
}
async function readChunks(db, sql, values, ...lead) {
  const rows = [];
  for (const part of jsonChunks(values)) rows.push(...await rowsOf(db.prepare(sql).bind(...lead, part)));
  return rows;
}
const parseRecord = (text) => {
  if (typeof text !== "string") return null;
  try { const r = JSON.parse(text); return r && typeof r === "object" && !Array.isArray(r) ? r : null; } catch { return null; }
};
const countOk = (n) => Number.isSafeInteger(n) && n >= 0;

// The raise_shown tile. c: ledger-checks.js's run context (c.raises is raiseMode(env)). Off: ok, 0, 0. Else, for each
// item served that day: its record must add up (listed of its company + more + held = its company's raises in force
// when it was served) and list only raises in force then. value = items whose record fails, expect = items with a
// record; detail { served, listed, unserved, unserved_aux }: unserved = coverage items whose company had raises on
// record but no record (the block not served, or the decoration failed), unserved_aux the same for aux items. A row
// captured less than SHOWN_LAG_MS before a claim may or may not have been written when it was served: the record
// adds up when it counts any number of those rows, and they never make an item unserved. ok when value is 0, with
// the switch on unserved is 0, and, on a day an aux item was served a record, unserved_aux is 0; else warn. Never red.
export async function raiseShownCheck(c) {
  if (c?.raises !== "record" && c?.raises !== "on") return { status: "ok", value: 0, expect: 0, detail: { switch: "off" } };
  const universe = c.universe ?? RAISE_UNIVERSE;
  const lo = `${c.day}T00:00:00.000Z`;
  const hi = new Date(Date.parse(lo) + DAY_MS).toISOString();
  const served = await rowsOf(c.db.prepare(SHOWN_SQL.served).bind(lo, hi, universe));
  const detail = { switch: c.raises, served: 0, listed: 0, unserved: 0, unserved_aux: 0 };
  let value = 0, auxServed = false;
  for (const pipeline of PIPELINES) {
    const mine = served.filter((s) => s.pipeline === pipeline);
    if (!mine.length) continue;
    const recs = mine.map((s) => parseRecord(s.r));
    const subjects = [...new Set(mine.map((s) => s.subject).filter((s) => typeof s === "string" && s))];
    const rows = new Map((await readChunks(c.db, SHOWN_SQL.bySubject, subjects, pipeline, universe)).map((x) => [Number(x.id), x]));
    const other = [...new Set(recs.flatMap((r) => (Array.isArray(r?.ids) ? r.ids : [])).filter((id) => Number.isSafeInteger(id) && !rows.has(id)))];
    for (const x of await readChunks(c.db, SHOWN_SQL.byId, other, pipeline)) rows.set(Number(x.id), x);
    const labels = new Map();
    for (const l of await readChunks(c.db, (c.labelLive === false ? SHOWN_SQL.laterOff : SHOWN_SQL.later)[pipeline], [...new Set([...rows.values()].map((x) => Number(x.item_id)))])) {
      const k = Number(l.item_id);
      if (!labels.has(k)) labels.set(k, []);
      labels.get(k).push(l);
    }
    // A label removed by `at` (removed_at only on the live read) counts as never given, as the pool reads it.
    const gone = (l, at) => typeof l.removed_at === "string" && l.removed_at <= at;
    const inForce = (x, at) => typeof x.at === "string" && x.at <= at && !(labels.get(Number(x.item_id)) || []).some((l) =>
      (Number(l.id) === Number(x.feedback_id) && gone(l, at))
      || (Number(l.id) > Number(x.feedback_id) && l.created_at <= at && !gone(l, at) && (pipeline === "aux" || l.ticker === x.subject)));
    mine.forEach((s, k) => {
      const t = Date.parse(s.at);
      const settled = Number.isFinite(t) ? nowIso(t - SHOWN_LAG_MS) : s.at;
      const due = [...rows.values()].filter((x) => x.subject === s.subject && inForce(x, s.at));
      const onRecord = due.filter((x) => x.at <= settled).length;
      const fresh = due.length - onRecord;
      const r = recs[k];
      if (!r) {
        if (onRecord > 0) detail[pipeline === "aux" ? "unserved_aux" : "unserved"] += 1;
        return;
      }
      detail.served += 1;
      if (pipeline === "aux") auxServed = true;
      const ids = Array.isArray(r.ids) ? r.ids : [];
      detail.listed += ids.length;
      const total = countOk(r.more) && countOk(r.held) ? ids.filter((id) => rows.get(id)?.subject === s.subject).length + r.more + r.held : -1;
      const ok = ids.every((id) => rows.has(id) && inForce(rows.get(id), s.at)) && total >= onRecord && total <= onRecord + fresh;
      if (!ok) value += 1;
    });
  }
  const status = value === 0 && (c.raises !== "on" || detail.unserved === 0) && (!auxServed || detail.unserved_aux === 0) ? "ok" : "warn";
  return { status, value, expect: detail.served, detail };
}

export const RAISE_BAD_QUERY = "kind must be coverage or aux; subject and source, when given, must be keys ([A-Za-z0-9_.:-], 1-120)";

// The block and per-item record a one-item claim of (subject, source) would get now, whatever the switches; null when
// it cannot be read.
async function previewOf(db, kind, subject, source, live = true) {
  try {
    const item = kind === "aux" ? { item_id: null, entity_key: subject, source_key: source } : { item_id: null, ticker: subject, source_key: source };
    const now = Date.now();
    const plan = await raisePlan(db, kind, [item], { asOf: nowIso(now), now, live });
    return { owner_raises: plan.block, item: plan.records[0] };
  } catch (e) {
    warnOnce("preview", e);
    return null;
  }
}

// GET /v1/admin/raise-examples (admin only). Counts; with both subject and source, also the preview of the block a
// one-item claim of them would get (raise texts and notes, as a claim serves them). No write.
export async function raiseExamplesRoute(env, url) {
  const kind = url.searchParams.get("kind");
  const subject = url.searchParams.get("subject");
  const source = url.searchParams.get("source");
  if (!PIPELINES.includes(kind) || (subject !== null && !KEY_RE.test(subject)) || (source !== null && !KEY_RE.test(source))) {
    return json({ error: RAISE_BAD_QUERY }, 400);
  }
  try {
    const live = labelRemoveOn(env);
    const { raises: all, cut } = await inForce(env.DB, kind, RAISE_UNIVERSE, null, live);
    const raises = all.filter((r) => (subject === null || r.subject === subject) && (source === null || r.source_key === source));
    // Held as golden test items: the refs, their story and duplicate twins and the no-ref twins (coverage only).
    const golden = kind === "coverage"
      ? await heldOf(env.DB, raises.filter((r) => r.kept).map((r) => ({ ...r, id: `f${r.feedback_id}` })), RAISE_UNIVERSE, Date.now())
      : () => false;
    const held = (r) => r.kept && golden !== null && golden({ ...r, id: `f${r.feedback_id}` });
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
      missing: raises.length - kept, held_test: golden === null ? null : raises.filter(held).length, subjects,
      preview: subject !== null && source !== null ? await previewOf(env.DB, kind, subject, source, live) : null, cut });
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
    const { raises, cut } = await inForce(c.db, p, c.universe ?? RAISE_UNIVERSE, before, c.labelLive !== false);
    const kept = raises.filter((r) => r.kept).length;
    detail[p] = { expect: raises.length, kept, missing: raises.length - kept, ...(cut ? { cut: 1 } : {}) };
    expect += raises.length;
    value += kept;
  }
  return { status: value >= expect ? "ok" : "warn", value, expect, detail };
}
