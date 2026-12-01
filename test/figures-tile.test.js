// The daily tile "Every figure is quoted (shadow)" (figures_quoted, grounding-tile.js, run by ledger-checks.js).
// FQ-0: the grader routes answer the same bytes whatever the daily checks did. The digests in
// test/fixtures/figures-tile-grader-bytes.json were recorded on this branch's base commit, before the tile existed
// (FIGURES_TILE_BYTES_RECORD=1 rewrites the file, on the base commit only); every later commit re-runs the test
// unchanged. Each scenario runs three times, with GRADE_CHECKS unset, "off" and "shadow"; between the grader calls
// the admin token runs the daily checks for the day, real and dry (their own answers are not recorded), and every
// run must give the recorded digests. Each digest is the status plus the SHA-256 of the response's content-type,
// cache-control and body text. Synthetic rows only (example.com, syn_* sources and run ids). Before hashing, two
// covered tickers picked from the bundled covered.json at run time are written TST / TS2, the whole covered list
// "COVERED" and the bundle's rubric versions r-VERSION / a-VERSION. Fixed clock (mock.timers, Date only) and a fixed
// crypto.randomUUID. Every request passes a ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/figures-tile-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-18T15:10:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

function normalize(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, title: `Synthetic tile item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, 'syn_src_fq', ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(800 + n, it.ticker, `https://example.com/syn/fq/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic tile aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_fq_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(950 + n, `https://example.com/syn/fq-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason with orders of $1.4 million", read_source: true,
  confidence: 0.8, flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason, up 12%", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null,
  covered_ticker: null, ...over });
const envelope = (over = {}) => ({ v: 1, attempt: 1, sent: 1, held: 0, released: 0, noted: 1, guide: "0123456789ab",
  refs: { held: [], released: [] }, ...over });

// The daily checks for today, real then dry, then for yesterday (dry); their answers are not part of the record.
async function dailyChecks(env) {
  const today = new Date(NOW).toISOString().slice(0, 10);
  for (const body of [{ action: "reconcile", day: today, dry_run: false }, { action: "reconcile", day: today }, { action: "reconcile" }]) {
    const r = await send(env, "POST", "/v1/admin/ledger", body, "admin");
    assert.equal(r.status, 200, r.text);
  }
}

async function readRoutes(env, out, tag) {
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/recent", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")} (${tag})`] = await send(env, "GET", p);
  }
}

async function scenario(env) {
  const out = {};
  coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
  coverageItem(env, { seen: ago(150 * MIN) });
  coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt for a later card, rising 12% on the year." });
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt: Synthwing sales rose 12% on the year." }), auxItem(env, { seen: ago(2 * HOUR) })];

  await readRoutes(env, out, "before");
  const c1 = await send(env, "POST", "/v1/queue/claim", { limit: 2, run_id: "syn_run_fq", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim (first)"] = c1;
  const { claim_id: cid1, items: got1 } = JSON.parse(c1.text);
  assert.equal(got1.length, 2, "the first claim serves two items");
  out["POST /v1/grades (first)"] = await send(env, "POST", "/v1/grades", { claim_id: cid1, run_id: "syn_run_fq", model: "syn-model", grades: [
    coverageFileGrade(got1[0].item_id, { headline: "Synthetic headline for the first card", tag: "News", magnitude_usd: 1400000,
      facts: [{ kind: "usd", value: 1400000, quote: "depot crews won orders worth $1.4 million", src: "excerpt" }], rules: ["core:4.2.1"] }),
    coverageFileGrade(got1[1].item_id, { score: 44, why: "Synthetic reason, nothing to count" })], grounding: envelope({ sent: 2 }) });
  const ac = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_fq_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = ac;
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(ac.text).claim_id, run_id: "syn_run_fq_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] });

  await dailyChecks(env);
  await readRoutes(env, out, "after");
  const c2 = await send(env, "POST", "/v1/queue/claim", { limit: 2, run_id: "syn_run_fq", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim (second)"] = c2;
  const { claim_id: cid2, items: got2 } = JSON.parse(c2.text);
  assert.equal(got2.length, 1, "the second claim serves the last item");
  const file2 = { claim_id: cid2, run_id: "syn_run_fq", model: "syn-model", grades: [coverageFileGrade(got2[0].item_id, { why: "Synthetic reason, up 12%" })],
    grounding: envelope({ attempt: 2, held: 1, released: 1, refs: { held: [], released: [String(got2[0].item_id)] } }) };
  out["POST /v1/grades (second)"] = await send(env, "POST", "/v1/grades", file2);
  await dailyChecks(env);
  out["POST /v1/grades (second, resubmitted)"] = await send(env, "POST", "/v1/grades", file2);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_fq", grades: [coverageFileGrade(got2[0].item_id)] });
  await readRoutes(env, out, "end");
  return out;
}

async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_fq_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt with orders worth $2.2 million', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNFQ1", T, "Synthetic golden one", "https://example.com/syn/fq-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_fq_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  await dailyChecks(env);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_fq_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_fq_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [{ item_id: g1, score: 52, why: "Synthetic, worth $2.2 million", read_source: true,
      confidence: 0.7, flags: ["reason:material"] }] });
  return out;
}

const SWITCH = { unset: {}, off: { GRADE_CHECKS: "off" }, shadow: { GRADE_CHECKS: "shadow" } };
const freshEnv = (mode) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...SWITCH[mode] });
async function digests(mode) {
  seq = 0;
  return fixedClock(async () => {
    const all = {};
    for (const run of [scenario, replayRoutes]) Object.assign(all, await run(freshEnv(mode)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
}

test("FQ-0: every grader route answers the bytes recorded on the base commit, around the daily checks, with GRADE_CHECKS unset, off and shadow", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const unset = await digests("unset");
  if (process.env.FIGURES_TILE_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "FQ-0 (test/figures-tile.test.js): status and SHA-256 of each grader route's answer around the daily checks, synthetic rows, recorded on the base commit", digests: unset }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const [mode, got] of [["unset", unset], ["off", await digests("off")], ["shadow", await digests("shadow")]]) {
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes (${mode})`);
    for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} (${mode})`);
  }
});

// --- FQ-1..FQ-8: the tile ----------------------------------------------------------------------------
// Rows written straight into the test database: synthetic items and grades, check rows with chosen counts.
const LC = await import("../worker/src/ledger-checks.js");
const GT = await import("../worker/src/grounding-tile.js");
const TICK = Date.parse("2026-07-20T00:52:00.000Z");
const DAY_CHECKED = "2026-07-19";
const NEXT_DAY = "2026-07-20";
const inDay = (h = 10) => `${DAY_CHECKED}T${String(h).padStart(2, "0")}:00:00.000Z`;
const daysBack = (d) => new Date(TICK - d * DAY).toISOString();
const q = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));

function coverageGradeAt(env, at, over = {}) {
  const item = coverageItem(env, { seen: at });
  const g = { score: 72, universe: "u1", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, graded_at, universe_id) VALUES (?, ?, 'syn_run_fq_tile', 'r-syn', 'syn-model', ?, 'digest', 'Synthetic why', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(item, T, g.score, at, g.universe).lastInsertRowid);
}
function auxGradeAt(env, at, over = {}) {
  const item = auxItem(env, { seen: at });
  const g = { score: 72, universe: "u1", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, flags, confidence, read_source, graded_at, universe_id)
      VALUES (?, ?, 'Synthwing', ?, 'digest', 'Synthetic aux why', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(item, `syn_run_fq_aux_${item}`, g.score, at, g.universe).lastInsertRowid);
}
// One grade_checks row for a grade; the counts default to a scored grade with no figure.
function checkRow(env, pipeline, gradeId, at, over = {}) {
  const r = { universe: "u1", mode: "shadow", score: 72, sent_facts: 0, figures: 0, figures_ok: 0, figures_auto: 0, figures_seen: 0, facts: 0, facts_ok: 0,
    facts_bad: 0, facts_grader: 0, entity: "named", rules_unknown: 0, ...over };
  const table = pipeline === "coverage" ? "grades" : "aux_grades";
  const item = q(env, `SELECT item_id FROM ${table} WHERE id = ?`, gradeId)[0].item_id;
  env.DB.db.prepare(`INSERT INTO grade_checks (universe_id, pipeline, grade_id, item_id, v, mode, at, score, raw, sent_facts, served_text, figures, figures_ok,
      figures_auto, figures_seen, facts, facts_ok, facts_bad, facts_grader, entity, rules_unknown, flags_json, detail_json)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, 'matched', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '{"v":1}')`)
    .run(r.universe, pipeline, gradeId, item, r.mode, at, r.score, r.sent_facts, r.figures, r.figures_ok, r.figures_auto, r.figures_seen, r.facts,
      r.facts_ok, r.facts_bad, r.facts_grader, r.entity, r.rules_unknown);
}
// A pipeline's checks started d days back: one checked grade then.
function checksSince(env, pipeline, d) {
  const at = daysBack(d);
  const id = pipeline === "coverage" ? coverageGradeAt(env, at) : auxGradeAt(env, at);
  checkRow(env, pipeline, id, at);
}
const factsSince = (env, pipeline, d) => env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(GT.SHADOW_KEYS[pipeline], daysBack(d));
function submitRow(env, pipeline, at, c) {
  env.DB.db.prepare(`INSERT INTO ground_submits (universe_id, pipeline, run_id, claim_id, at, attempt, sent, held, released, noted)
      VALUES ('u1', ?, 'syn_run_fq', 'syn-claim', ?, 1, ?, ?, ?, ?)`).run(pipeline, at, c.sent, c.held, c.released, c.noted);
}
const tileEnv = (extra = { GRADE_CHECKS: "shadow" }) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
// The tile alone, through the checks' own frame (runChecks builds the context), for the day before TICK.
async function tile(env, { dry = false, now = TICK, day = DAY_CHECKED } = {}) {
  const r = await LC.runChecks(env, { now, day, dry });
  return r.rows.find((x) => x.check_id === "figures_quoted");
}
// A D1 that records every statement it prepares (and may throw on one).
function counting(db, fail = () => false) {
  const seen = [];
  const proxy = new Proxy(db, { get(t, k) {
    const v = t[k];
    if (k !== "prepare") return typeof v === "function" ? v.bind(t) : v;
    return (sql) => { seen.push(sql); if (fail(sql)) throw new Error("synthetic failure"); return t.prepare(sql); };
  } });
  return { seen, db: proxy };
}
const FLAG_KEYS = ["unquoted", "quoted_unseen", "facts_bad", "facts_ok", "entity_absent", "trap_only", "rules_unknown", "holds"];
const keysDeep = (o, out = []) => { if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { out.push(k); keysDeep(v, out); } return out; };
const metaRows = (env) => q(env, "SELECT key, value FROM meta WHERE key IN (?, ?) ORDER BY key", GT.SHADOW_KEYS.aux, GT.SHADOW_KEYS.coverage);

test("FQ-1: with GRADE_CHECKS unset, off or unknown the tile is ok, value 0, detail mode off, and it prepares no statement; it runs right after why_kept with its label", async () => {
  assert.equal(LC.CHECKS[LC.CHECKS.indexOf("why_kept") + 1], "figures_quoted");
  for (const v of [undefined, "off", " OFF ", "on", "record", "Shadowy"]) {
    const env = tileEnv(v === undefined ? {} : { GRADE_CHECKS: v });
    const id = coverageGradeAt(env, inDay());
    checkRow(env, "coverage", id, inDay(), { figures: 2, figures_seen: 0 });
    assert.equal(GT.tileMode(env), "off", String(v));
    const { seen, db } = counting(env.DB);
    const r = await GT.figuresQuotedCheck({ db, now: TICK, day: DAY_CHECKED, dry: false, universe: "u1", figures: GT.tileMode(env) });
    assert.deepEqual(r, { status: "ok", value: 0, expect: 0, detail: { mode: "off" } }, String(v));
    assert.equal(seen.length, 0, "no statement");
    const row = await tile(env);
    assert.deepEqual([row.status, row.value, row.expect, row.detail], ["ok", 0, 0, { mode: "off" }]);
  }
  assert.equal(GT.tileMode({ GRADE_CHECKS: " Shadow " }), "shadow");
  // The label reaches GET /v1/ledger (which reads the last 14 days by the real clock).
  const env = tileEnv({});
  await LC.runChecks(env, { dry: false });
  const view = await send(env, "GET", "/v1/ledger", undefined, "app");
  assert.deepEqual(JSON.parse(view.text).tiles.find((t) => t.id === "figures_quoted"),
    { id: "figures_quoted", label: "Every figure is quoted (shadow)", status: "ok", value: 0, expect: 0 });
});

test("FQ-2: after the shadow period, value and expect come from the day's live check rows: unquoted / with_figures over both pipelines; holds from the day's envelopes", async () => {
  const env = tileEnv();
  for (const p of ["coverage", "aux"]) { checksSince(env, p, 20); factsSince(env, p, 20); }
  const cov = (over) => { const id = coverageGradeAt(env, inDay()); checkRow(env, "coverage", id, inDay(), over); };
  cov({ figures: 2, figures_ok: 2, figures_seen: 2, figures_auto: 2, sent_facts: 1, facts: 2, facts_ok: 2, facts_grader: 2 }); // quoted
  cov({ figures: 1, figures_seen: 0, entity: "absent", rules_unknown: 1, sent_facts: 1, facts: 1, facts_bad: 1, facts_grader: 1 }); // unquoted
  cov({ score: 30, figures: 3 }); // below 40: not counted
  cov({}); // no figure
  const aux = auxGradeAt(env, inDay());
  checkRow(env, "aux", aux, inDay(), { figures: 1, figures_seen: 0, entity: "trap_only" });
  // Not in the day, another universe, or a backfill row: never counted.
  checkRow(env, "coverage", coverageGradeAt(env, daysBack(3)), daysBack(3), { figures: 4 });
  checkRow(env, "coverage", coverageGradeAt(env, inDay(), { universe: "u2" }), inDay(), { universe: "u2", figures: 4 });
  checkRow(env, "coverage", coverageGradeAt(env, inDay(11)), inDay(11), { mode: "backfill", figures: 4 });
  submitRow(env, "coverage", inDay(12), { sent: 3, held: 1, released: 0, noted: 2 });
  submitRow(env, "replay", inDay(12), { sent: 9, held: 9, released: 9, noted: 9 });
  const row = await tile(env);
  assert.deepEqual([row.status, row.value, row.expect], ["ok", 2, 3]);
  const d = row.detail;
  assert.deepEqual([d.mode, d.unchecked, d.not_recording], ["shadow", 0, 0]);
  assert.deepEqual(d.coverage, { graded: 5, checked: 4, unchecked: 0, mode: "shadow", shadow_days: 20, sent: 2, with_figures: 2, unquoted: 1, quoted_unseen: 0,
    auto_all: 1, entity_absent: 1, trap_only: 0, rules_unknown: 1, shadow_since: daysBack(20), facts_days: 20, facts_ok: 2, facts_bad: 1, facts_grader: 3,
    holds: { submits: 1, sent: 3, held: 1, released: 0, noted: 2 } });
  assert.deepEqual([d.aux.checked, d.aux.with_figures, d.aux.unquoted, d.aux.trap_only, d.aux.holds], [1, 1, 1, 1, { submits: 0, sent: 0, held: 0, released: 0, noted: 0 }]);
  // The shown holds warn when more than 10% of 20 or more sent were released (a finding, never red); exactly 10% is ok.
  submitRow(env, "coverage", inDay(13), { sent: 17, held: 3, released: 2, noted: 0 });
  const edge = await tile(env);
  assert.deepEqual([edge.status, edge.detail.coverage.holds.sent, edge.detail.coverage.holds.released, edge.detail.holds_released_high],
    ["ok", 20, 2, undefined], "2 of 20 released is not more than 10%");
  submitRow(env, "coverage", inDay(14), { sent: 0, held: 0, released: 1, noted: 0 });
  const w = await tile(env);
  assert.deepEqual([w.status, w.detail.coverage.holds.released, w.detail.holds_released_high], ["warn", 3, 1]);
});

test("FQ-3: grades on the day and no check row of that pipeline warns not_recording; nothing graded is ok", async () => {
  const empty = await tile(tileEnv());
  assert.deepEqual([empty.status, empty.value, empty.expect, empty.detail.not_recording, empty.detail.unchecked], ["ok", 0, 0, 0, 0]);
  const env = tileEnv();
  coverageGradeAt(env, inDay());
  coverageGradeAt(env, inDay(14));
  const row = await tile(env);
  assert.deepEqual([row.status, row.value, row.expect, row.detail.not_recording, row.detail.unchecked], ["warn", 0, 2, 1, 2]);
  assert.deepEqual(row.detail.coverage, { checked: 0, unchecked: 2, mode: "shadow", shadow_days: null });
});

test("FQ-4: unchecked counts the day's grades of both pipelines with no check row; an aux grade checked before the day bounds the aux read", async () => {
  const env = tileEnv();
  const oldAux = auxGradeAt(env, daysBack(4));
  checkRow(env, "aux", oldAux, daysBack(4));
  auxGradeAt(env, daysBack(3)); // never checked, but not of the day
  const c1 = coverageGradeAt(env, inDay());
  checkRow(env, "coverage", c1, inDay());
  coverageGradeAt(env, inDay(15));
  auxGradeAt(env, inDay(16));
  const a2 = auxGradeAt(env, inDay(17));
  checkRow(env, "aux", a2, inDay(17));
  coverageGradeAt(env, `${NEXT_DAY}T00:10:00.000Z`); // the next day
  const row = await tile(env);
  assert.deepEqual([row.status, row.detail.unchecked, row.detail.coverage.unchecked, row.detail.aux.unchecked], ["warn", 2, 1, 1]);
  assert.deepEqual([row.value, row.expect], [2, 4], "recording only: checked / graded of the day");
  assert.equal(q(env, GT.FIGURES_TILE_SQL.auxFloor, `${DAY_CHECKED}T00:00:00.000Z`)[0].n, oldAux);
});

test("FQ-5: plans: the day's checks and the start by the at index, coverage grades by idx_grades_graded_at, aux grades by primary key, holds by ground_submits_at; no scan of grades", () => {
  const db = zenithDb();
  const plan = (sql, k) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: k }, () => null)).map((r) => r.detail);
  const S = GT.FIGURES_TILE_SQL;
  const has = (lines, re, what) => assert.ok(lines.some((l) => re.test(l)), `${what}\n${lines.join("\n")}`);
  has(plan(S.day, 3), /grade_checks USING INDEX grade_checks_at/, "day");
  const cov = plan(S.coverage, 3);
  has(cov, /^SEARCH g USING INDEX idx_grades_graded_at/, "coverage");
  has(cov, /^SEARCH k USING (COVERING )?INDEX sqlite_autoindex_grade_checks_1/, "coverage check row");
  assert.ok(cov.every((l) => !/^SCAN /.test(l)), cov.join("\n"));
  const aux = plan(S.aux, 4);
  has(aux, /^SEARCH g USING INTEGER PRIMARY KEY/, "aux");
  assert.ok(aux.every((l) => !/^SCAN /.test(l)), aux.join("\n"));
  has(plan(S.start, 2), /grade_checks USING INDEX grade_checks_at/, "start");
  // The start's walk by the at index runs only once the pipeline is known to have a check row: that probe is a search.
  const any = plan(S.any, 2);
  has(any, /^SEARCH grade_checks USING (COVERING )?INDEX (sqlite_autoindex_grade_checks_1|grade_checks_item) \(pipeline=\?\)/, "any");
  assert.ok(any.every((l) => !/^SCAN /.test(l)), any.join("\n"));
  has(plan(S.holds, 3), /ground_submits USING INDEX ground_submits_at/, "holds");
  for (const sql of Object.values(S)) assert.ok(!/\b(LIKE|GLOB)\b/.test(sql), "no LIKE or GLOB");
});

test("FQ-6: ok on a clean system and never error when another check throws; the fact shadow start is written once, by the first real run that sees live facts, never by a dry run", async () => {
  // A clean system through the real routes: unset ok, value 0; shadow ok, every grade checked.
  for (const [extra, want] of [[{}, ["ok", 0]], [{ GRADE_CHECKS: "shadow" }, ["ok", 1]]]) {
    const env = tileEnv(extra);
    await fixedClock(async () => {
      const id = coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
      const c = JSON.parse((await send(env, "POST", "/v1/queue/claim", { limit: 5, run_id: "syn_run_fq_clean", model: "syn-model" })).text);
      const s = await send(env, "POST", "/v1/grades", { claim_id: c.claim_id, run_id: "syn_run_fq_clean", model: "syn-model", rubric_version: R.RUBRIC_VERSION,
        grades: [coverageFileGrade(id)] });
      assert.equal(JSON.parse(s.text).accepted, 1, s.text);
      const row = await tile(env, { now: NOW + 3 * HOUR, day: new Date(NOW).toISOString().slice(0, 10) });
      assert.deepEqual([row.status, row.value], want, JSON.stringify(row.detail));
    });
  }
  { // another check throws: the tile still answers, warn at most
    const env = tileEnv();
    coverageGradeAt(env, inDay());
    const { db } = counting(env.DB, (sql) => sql.includes("type = 'trigger' AND name IN ('grades_no_update'"));
    const r = await LC.runChecks({ ...env, DB: db }, { now: TICK, day: DAY_CHECKED, dry: false });
    assert.equal(r.rows.find((x) => x.check_id === "seal").status, "error");
    assert.equal(r.rows.find((x) => x.check_id === "figures_quoted").status, "warn");
  }
  { // the shadow start
    const env = tileEnv();
    checkRow(env, "coverage", coverageGradeAt(env, inDay(9)), inDay(9)); // auto checks alone start nothing
    await tile(env);
    assert.deepEqual(metaRows(env), []);
    checkRow(env, "coverage", coverageGradeAt(env, inDay(11)), inDay(11), { sent_facts: 1, mode: "backfill" }); // not live
    await tile(env);
    assert.deepEqual(metaRows(env), []);
    checkRow(env, "coverage", coverageGradeAt(env, inDay(12)), inDay(12), { sent_facts: 1 });
    checkRow(env, "coverage", coverageGradeAt(env, inDay(10)), inDay(10), { sent_facts: 1 });
    await tile(env, { dry: true });
    assert.deepEqual(metaRows(env), [], "a dry run writes nothing");
    await tile(env);
    assert.deepEqual(metaRows(env), [{ key: GT.SHADOW_KEYS.coverage, value: inDay(10) }], "the first live row that carried facts");
    const at = `${NEXT_DAY}T09:00:00.000Z`;
    checkRow(env, "coverage", coverageGradeAt(env, at), at, { sent_facts: 1 });
    checkRow(env, "aux", auxGradeAt(env, at), at, { sent_facts: 1 });
    await tile(env, { now: TICK + DAY, day: NEXT_DAY });
    assert.deepEqual(metaRows(env), [{ key: GT.SHADOW_KEYS.aux, value: at }, { key: GT.SHADOW_KEYS.coverage, value: inDay(10) }],
      "written once a pipeline");
  }
  { // a failed start write is reported and the tile still answers
    const env = tileEnv();
    checkRow(env, "coverage", coverageGradeAt(env, inDay()), inDay(), { sent_facts: 1 });
    const { db } = counting(env.DB, (sql) => sql === GT.FIGURES_TILE_SQL.sinceOnce);
    const r = await LC.runChecks({ ...env, DB: db }, { now: TICK, day: DAY_CHECKED, dry: false });
    const row = r.rows.find((x) => x.check_id === "figures_quoted");
    assert.deepEqual([row.status, row.detail.shadow_since_unsaved], ["ok", 1]);
    assert.deepEqual(metaRows(env), []);
  }
  { // a tile read that never answers: the tile gives up on its own timer, so the tick goes on
    const env = tileEnv();
    checkRow(env, "coverage", coverageGradeAt(env, inDay()), inDay());
    const stalled = new Proxy(env.DB, { get(t, k) {
      const v = t[k];
      if (k !== "prepare") return typeof v === "function" ? v.bind(t) : v;
      return (sql) => (sql === GT.FIGURES_TILE_SQL.holds ? { bind: () => ({ all: () => new Promise(() => {}), first: () => new Promise(() => {}) }) } : t.prepare(sql));
    } });
    assert.ok(Number.isFinite(GT.FIGURES_TIMEOUT_MS) && GT.FIGURES_TIMEOUT_MS > 0 && GT.FIGURES_TIMEOUT_MS <= 10_000);
    const ctx = { db: stalled, now: TICK, day: DAY_CHECKED, dry: false, universe: "u1", figures: "shadow" };
    const late = await Promise.race([GT.figuresQuotedCheck(ctx, { timeoutMs: 30 }), new Promise((r) => setTimeout(() => r("hung"), 2_000).unref())]);
    assert.deepEqual(late, { status: "error", value: null, expect: null, detail: { skipped: "time" } });
    // A read that throws is still the runner's error, not a timeout.
    const { db } = counting(env.DB, (sql) => sql === GT.FIGURES_TILE_SQL.holds);
    await assert.rejects(GT.figuresQuotedCheck({ ...ctx, db }, { timeoutMs: 1_000 }), /synthetic failure/);
  }
});

test("FQ-7: after the shadow period, a figure held only by a fact quoted from text the grader was not shown counts in unquoted and in quoted_unseen, not as quoted", async () => {
  const env = tileEnv();
  checksSince(env, "coverage", 30);
  factsSince(env, "coverage", 30);
  checksSince(env, "aux", 30);
  // figures 1, figures_ok 1 (a verified_unseen fact), figures_seen 0.
  checkRow(env, "coverage", coverageGradeAt(env, inDay()), inDay(), { score: 75, figures: 1, figures_ok: 1, figures_seen: 0, sent_facts: 1, facts: 1, facts_ok: 1,
    facts_grader: 1 });
  const row = await tile(env);
  assert.deepEqual([row.value, row.expect, row.detail.coverage.unquoted, row.detail.coverage.quoted_unseen], [1, 1, 1, 1]);
  // The same figure held by a seen quote is quoted.
  const env2 = tileEnv();
  checksSince(env2, "coverage", 30);
  checksSince(env2, "aux", 30);
  checkRow(env2, "coverage", coverageGradeAt(env2, inDay()), inDay(), { score: 75, figures: 1, figures_ok: 1, figures_seen: 1 });
  const seen = await tile(env2);
  assert.deepEqual([seen.value, seen.expect, seen.detail.coverage.unquoted, seen.detail.coverage.quoted_unseen], [0, 1, 0, 0]);
});

test("FQ-8: coverage checks recording for 15 days and aux for 3: the aux part is recording health only, the value counts no flag, the coverage part has the full shape; in a pipeline's first 14 days the flags never move the status", async () => {
  const env = tileEnv();
  checksSince(env, "coverage", 15);
  factsSince(env, "coverage", 15);
  checksSince(env, "aux", 3);
  factsSince(env, "aux", 3);
  for (let k = 0; k < 3; k += 1) {
    checkRow(env, "coverage", coverageGradeAt(env, inDay(8 + k)), inDay(8 + k), { figures: 2, figures_seen: 0, entity: "absent", rules_unknown: 1, sent_facts: 1,
      facts: 2, facts_bad: 2, facts_grader: 2 });
    checkRow(env, "aux", auxGradeAt(env, inDay(8 + k)), inDay(8 + k), { figures: 3, figures_ok: 3, figures_seen: 0, entity: "trap_only", rules_unknown: 2,
      sent_facts: 1, facts: 3, facts_ok: 1, facts_bad: 2, facts_grader: 3 });
  }
  checkRow(env, "aux", auxGradeAt(env, inDay(12)), inDay(12), { figures: 1 });
  submitRow(env, "aux", inDay(13), { sent: 40, held: 20, released: 20, noted: 5 });
  const row = await tile(env);
  assert.equal(row.status, "ok", JSON.stringify(row.detail));
  assert.deepEqual([row.value, row.expect], [4, 4], "aux checked / aux graded");
  assert.deepEqual(row.detail.aux, { checked: 4, unchecked: 0, mode: "shadow", shadow_days: 3 });
  for (const k of FLAG_KEYS) assert.ok(!keysDeep(row.detail.aux).includes(k), k);
  assert.deepEqual(Object.keys(row.detail).sort(), ["aux", "coverage", "mode", "not_recording", "unchecked"]);
  const c = row.detail.coverage;
  assert.deepEqual([c.shadow_days, c.unquoted, c.with_figures, c.entity_absent, c.rules_unknown, c.facts_bad, c.facts_days, c.holds.sent],
    [15, 3, 3, 3, 3, 6, 15, 0]);
  // Both pipelines in their first 14 days: the value is every checked grade, and no flag anywhere.
  const young = tileEnv();
  checksSince(young, "coverage", 3);
  checksSince(young, "aux", 2);
  checkRow(young, "coverage", coverageGradeAt(young, inDay()), inDay(), { figures: 5, figures_seen: 0, entity: "absent", facts_bad: 4 });
  const y = await tile(young);
  assert.deepEqual([y.status, y.value, y.expect], ["ok", 1, 1]);
  for (const k of FLAG_KEYS) assert.ok(!keysDeep(y.detail).includes(k), k);
  // Auto checks past 14 days but the fact shadow 3 days old: the auto flags show, the fact counts and holds do not.
  const half = tileEnv();
  checksSince(half, "coverage", 15);
  factsSince(half, "coverage", 3);
  checksSince(half, "aux", 15);
  checkRow(half, "coverage", coverageGradeAt(half, inDay()), inDay(), { figures: 2, figures_seen: 0, sent_facts: 1, facts: 1, facts_bad: 1, facts_grader: 1 });
  submitRow(half, "coverage", inDay(13), { sent: 40, held: 20, released: 20, noted: 5 });
  const h = await tile(half);
  assert.deepEqual([h.status, h.value, h.expect, h.detail.coverage.unquoted], ["ok", 1, 1, 1]);
  for (const k of ["facts_ok", "facts_bad", "facts_grader", "holds"]) assert.ok(!(k in h.detail.coverage), k);
  // Coverage past its 14 days and aux idle (no check row ever, nothing graded): aux holds nothing back, the value is
  // coverage's unquoted / with_figures; aux's start is never walked.
  const idle = tileEnv();
  checksSince(idle, "coverage", 30);
  for (let k = 0; k < 3; k += 1) checkRow(idle, "coverage", coverageGradeAt(idle, inDay(8 + k)), inDay(8 + k), { figures: 2, figures_seen: 0 });
  const { seen, db } = counting(idle.DB);
  const i = await GT.figuresQuotedCheck({ db, now: TICK, day: DAY_CHECKED, dry: false, universe: "u1", figures: "shadow" });
  assert.deepEqual([i.status, i.value, i.expect, i.detail.coverage.unquoted, i.detail.coverage.with_figures], ["ok", 3, 3, 3, 3]);
  assert.deepEqual(i.detail.aux, { checked: 0, unchecked: 0, mode: "shadow", shadow_days: null });
  assert.equal(seen.filter((s) => s === GT.FIGURES_TILE_SQL.start).length, 1, "the start walk for coverage only");
  // An idle pipeline that graded with no check row is still recording health (0 of its graded), and warns.
  auxGradeAt(idle, inDay(12));
  const j = await tile(idle);
  assert.deepEqual([j.status, j.value, j.expect, j.detail.not_recording], ["warn", 0, 1, 1]);
});
