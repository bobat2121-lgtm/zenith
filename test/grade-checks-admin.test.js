// The admin backfill of auto checks over past grades: POST /v1/admin/grade-checks.
// CA-B1: the grader routes answer the same bytes whatever the backfill did. The digests in
// test/fixtures/grade-checks-admin-grader-bytes.json were recorded on this branch's base commit, before the
// backfill route existed (GRADE_CHECKS_ADMIN_BYTES_RECORD=1 rewrites the file, on the base commit only); every
// later commit re-runs the test unchanged. Each scenario runs three times, with GRADE_CHECKS unset, "off" and
// "shadow"; between the grader calls the admin token asks for a real backfill and a dry one of each pipeline
// (their own answers are not recorded), and every run must give the recorded digests. Each digest is the
// status plus the SHA-256 of the response's content-type, cache-control and body text. Synthetic rows only
// (example.com, syn_* sources and run ids). Before hashing, two covered tickers picked from the bundled
// covered.json at run time are written TST / TS2, the whole covered list "COVERED" and the bundle's rubric
// versions r-VERSION / a-VERSION. Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every
// request passes a ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/grade-checks-admin-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-12T15:10:00.000Z");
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
  const it = { ticker: T, title: `Synthetic backfill item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, 'syn_src_ca', ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(700 + n, it.ticker, `https://example.com/syn/ca/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const g = { score: 72, why: "Synthetic past why with $2.5 million", at: ago(2 * DAY), ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, graded_at) VALUES (?, ?, 'syn_run_ca_past', 'r-syn', 'syn-model', ?, ?, ?, '["reason:material"]', 0.75, 1, ?)`)
    .run(itemId, T, g.score, band, g.why, g.at).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic backfill aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_ca_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(900 + n, `https://example.com/syn/ca-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason with orders of $1.4 million", read_source: true,
  confidence: 0.8, flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason, up 12%", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null,
  covered_ticker: null, ...over });

// The admin backfill of both pipelines, real then dry; its answers are not part of the record.
async function backfill(env) {
  for (const pipeline of ["coverage", "aux"]) {
    await send(env, "POST", "/v1/admin/grade-checks", { action: "backfill", pipeline, from_id: 0, limit: 200, dry_run: false }, "admin");
    await send(env, "POST", "/v1/admin/grade-checks", { action: "backfill", pipeline, from_id: 0, limit: 50 }, "admin");
  }
}

async function readRoutes(env, out, tag) {
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/recent", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")} (${tag})`] = await send(env, "GET", p);
  }
}

async function scenario(env) {
  const out = {};
  // Past grades with no stamp, and pending items for two coverage claims and one aux claim.
  const past = [coverageItem(env, { seen: ago(3 * DAY), excerpt: "Synthetic past excerpt: crews won orders worth $2.5 million this year." }),
    coverageItem(env, { seen: ago(3 * DAY) })];
  past.forEach((id, k) => coverageGrade(env, id, { score: 60 + 10 * k }));
  coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
  coverageItem(env, { seen: ago(150 * MIN) });
  coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt for a later card, rising 12% on the year." });
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt: Synthwing sales rose 12% on the year." }), auxItem(env, { seen: ago(2 * HOUR) })];
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, 'medium', ?, NULL, 'Synthetic label note', ?)")
    .run(past[0], T, ago(DAY));

  await readRoutes(env, out, "before");
  const c1 = await send(env, "POST", "/v1/queue/claim", { limit: 2, run_id: "syn_run_ca", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim (first)"] = c1;
  const { claim_id: cid1, items: got1 } = JSON.parse(c1.text);
  assert.equal(got1.length, 2, "the first claim serves two items");
  out["POST /v1/grades (first)"] = await send(env, "POST", "/v1/grades", { claim_id: cid1, run_id: "syn_run_ca", model: "syn-model", grades: [
    coverageFileGrade(got1[0].item_id, { headline: "Synthetic headline for the first card", tag: "News", magnitude_usd: 1400000,
      facts: [{ kind: "usd", value: 1400000, quote: "depot crews won orders worth $1.4 million", src: "excerpt" }], rules: ["core:4.2.1"] }),
    coverageFileGrade(got1[1].item_id, { score: 44, why: "Synthetic reason, nothing to count" })] });
  const ac = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_ca_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = ac;
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(ac.text).claim_id, run_id: "syn_run_ca_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] });

  await backfill(env);
  await readRoutes(env, out, "after");
  const c2 = await send(env, "POST", "/v1/queue/claim", { limit: 2, run_id: "syn_run_ca", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim (second)"] = c2;
  const { claim_id: cid2, items: got2 } = JSON.parse(c2.text);
  assert.equal(got2.length, 1, "the second claim serves the last item");
  const file2 = { claim_id: cid2, run_id: "syn_run_ca", model: "syn-model", grades: [coverageFileGrade(got2[0].item_id, { why: "Synthetic reason, up 12%" })] };
  out["POST /v1/grades (second)"] = await send(env, "POST", "/v1/grades", file2);
  await backfill(env);
  out["POST /v1/grades (second, resubmitted)"] = await send(env, "POST", "/v1/grades", file2);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_ca", grades: [coverageFileGrade(got2[0].item_id)] });
  return out;
}

async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_ca_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt with orders worth $2.2 million', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNCA1", T, "Synthetic golden one", "https://example.com/syn/ca-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_ca_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  await backfill(env);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_ca_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_ca_idle",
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

test("CA-B1: every grader route answers the bytes recorded on the base commit, around admin backfills, with GRADE_CHECKS unset, off and shadow", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const unset = await digests("unset");
  if (process.env.GRADE_CHECKS_ADMIN_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "CA-B1 (test/grade-checks-admin.test.js): status and SHA-256 of each grader route's answer around admin backfills, synthetic rows, recorded on the base commit", digests: unset }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const [mode, got] of [["unset", unset], ["off", await digests("off")], ["shadow", await digests("shadow")]]) {
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes (${mode})`);
    for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} (${mode})`);
  }
});

// --- The backfill route --------------------------------------------------------------------------
const GC = await import("../worker/src/grade-checks.js");
const admin = (env, body, role = "admin") => send(env, "POST", "/v1/admin/grade-checks", body, role);
const runs = (env) => env.DB.rows("SELECT action, target_kind, target_id, after_json FROM audit_log WHERE action = 'admin_run' AND target_id = 'grade-checks'");
const checks = (env) => env.DB.rows("SELECT * FROM grade_checks ORDER BY pipeline, grade_id");

// Three past coverage grades with no stamp (two with a figure in their why, one item's excerpt holding the
// figure) and one aux grade.
function pastRows(env) {
  seq = 0;
  const a = coverageItem(env, { seen: ago(3 * DAY), state: "graded", excerpt: "Synthetic past excerpt: crews won orders worth $2.5 million this year." });
  const b = coverageItem(env, { seen: ago(3 * DAY), state: "graded" });
  const c = coverageItem(env, { seen: ago(3 * DAY), state: "graded", excerpt: "Synthetic past excerpt with no figure at all." });
  const ids = [coverageGrade(env, a), coverageGrade(env, b, { why: "Synthetic why, up 12%" }), coverageGrade(env, c, { why: "Synthetic why with no figure", score: 30 })];
  const x = auxItem(env, { state: "graded", excerpt: "Synthetic aux excerpt: Synthwing sales rose 12% on the year." });
  env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, rubric_version, model, entity, covered_ticker, score, band, event_type, why, reads_through,
      flags, confidence, read_source, graded_at) VALUES (?, 'syn_run_ca_aux_past', 'a-syn', 'syn-model', 'Synthwing', NULL, 74, 'digest', 'contract',
      'Synthetic aux why, up 12%', '[]', '["reason:material"]', 0.8, 1, ?)`).run(x, ago(2 * DAY));
  return { ids, aux: Number(env.DB.rows("SELECT MAX(id) AS id FROM aux_grades")[0].id) };
}

test("CA-1: a dry run (the default) checks the past grades in id order, answers counts and writes no row and no audit", async () => {
  const env = freshEnv("shadow");
  const { ids } = pastRows(env);
  const r = await admin(env, { action: "backfill", pipeline: "coverage", from_id: 0 });
  assert.equal(r.status, 200, r.text);
  const body = JSON.parse(r.text);
  assert.deepEqual(Object.keys(body), ["action", "dry_run", "pipeline", "scanned", "written", "last_id", "verdicts"]);
  assert.equal(body.action, "backfill");
  assert.equal(body.dry_run, true);
  assert.equal(body.pipeline, "coverage");
  assert.equal(body.scanned, 3);
  assert.equal(body.written, 0);
  assert.equal(body.last_id, ids[2]);
  assert.equal(body.verdicts.figures, 2, "one figure in each of two whys");
  assert.equal(body.verdicts.figures_auto, 1, "the $2.5 million is in its item's excerpt");
  assert.equal(body.verdicts.not_checked, 0);
  assert.equal(Object.values(body.verdicts.entity).reduce((a, n) => a + n, 0), 3);
  for (const v of Object.values(body.verdicts.entity)) assert.equal(typeof v, "number");
  assert.equal(checks(env).length, 0);
  assert.equal(runs(env).length, 0);
  // dry_run true said outright, and a page of one from an id.
  const one = JSON.parse((await admin(env, { action: "backfill", pipeline: "coverage", from_id: ids[0], limit: 1, dry_run: true })).text);
  assert.deepEqual([one.scanned, one.written, one.last_id], [1, 0, ids[1]]);
  const none = JSON.parse((await admin(env, { action: "backfill", pipeline: "coverage", from_id: ids[2] })).text);
  assert.deepEqual([none.scanned, none.written, none.last_id], [0, 0, ids[2]]);
  assert.equal(checks(env).length, 0);
  assert.equal(runs(env).length, 0);
});

test("CA-2: a real run writes one backfill row a grade and exactly one audit row with numeric fields only; a rerun writes nothing new", async () => {
  const env = freshEnv("shadow");
  env.FACTS_ASK = "on"; env.RULES_ASK = "on";
  const { ids, aux } = pastRows(env);
  const r = await admin(env, { action: "backfill", pipeline: "coverage", from_id: 0, limit: 200, dry_run: false });
  assert.equal(r.status, 200, r.text);
  const body = JSON.parse(r.text);
  assert.deepEqual([body.dry_run, body.scanned, body.written, body.last_id], [false, 3, 3, ids[2]]);
  const rows = checks(env);
  assert.deepEqual(rows.map((x) => x.grade_id), ids);
  for (const row of rows) {
    assert.equal(row.mode, "backfill");
    assert.equal(row.raw, "none");
    assert.equal(row.sent_facts, 0);
    assert.equal(row.facts, 0);
    assert.equal(row.v, GC.CHECK_V);
    assert.equal(row.universe_id, "u1");
    const flags = JSON.parse(row.flags_json);
    assert.ok(!flags.includes("facts_missing") && !flags.includes("rules_missing"), "past grades were never asked for facts or rule ids");
    assert.ok(JSON.parse(row.detail_json).rules.every((x) => x.origin !== "cited"));
  }
  assert.equal(rows[0].figures, 1);
  assert.equal(rows[0].figures_auto, 1);
  const audit = runs(env);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].target_kind, "job");
  const after = JSON.parse(audit[0].after_json);
  assert.deepEqual(after, { scanned: 3, written: 3, last_id: ids[2] });
  // A rerun over the same ids writes nothing (its own audit row says so).
  const again = JSON.parse((await admin(env, { action: "backfill", pipeline: "coverage", from_id: 0, dry_run: false })).text);
  assert.deepEqual([again.scanned, again.written], [3, 0]);
  assert.equal(checks(env).length, 3);
  assert.equal(runs(env).length, 2);
  // The aux pipeline.
  const ax = JSON.parse((await admin(env, { action: "backfill", pipeline: "aux", from_id: 0, dry_run: false })).text);
  assert.deepEqual([ax.pipeline, ax.scanned, ax.written, ax.last_id], ["aux", 1, 1, aux]);
  const arow = env.DB.rows("SELECT * FROM grade_checks WHERE pipeline = 'aux'")[0];
  assert.deepEqual([arow.grade_id, arow.mode, arow.raw, arow.mag_set, arow.figures_auto], [aux, "backfill", "none", 0, 1]);
  assert.equal(runs(env).length, 3);
});

test("CA-2: a grade stored through a claim is checked against its served stamp, with the stamp's tier in detail.texts", async () => {
  const env = freshEnv("unset");
  seq = 0;
  coverageItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
  const c = JSON.parse((await send(env, "POST", "/v1/queue/claim", { limit: 1, run_id: "syn_run_ca", model: "syn-model", rubric_version: "r-syn-given" })).text);
  const res = await send(env, "POST", "/v1/grades", { claim_id: c.claim_id, run_id: "syn_run_ca", model: "syn-model",
    grades: [coverageFileGrade(c.items[0].item_id, { facts: [{ kind: "usd", value: 1400000, quote: "depot crews won orders worth $1.4 million", src: "excerpt" }] })] });
  assert.equal(res.status, 200, res.text);
  assert.equal(checks(env).length, 0, "no shadow row with the switch unset");
  // The item's excerpt changes after the grade: the served text is still the one checked.
  env.DB.db.prepare("UPDATE items SET excerpt = ? WHERE id = ?").run("Synthetic later excerpt with nothing.", c.items[0].item_id);
  env.GRADE_CHECKS = "shadow";
  // Just stored, the grade may still have a shadow check pending: the call stops before it.
  const early = JSON.parse((await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false })).text);
  assert.deepEqual([early.scanned, early.written, early.last_id], [0, 0, 0]);
  // Once past the settle window it is checked.
  mock.timers.enable({ apis: ["Date"], now: Date.now() + GC.BACKFILL_SETTLE_MS + MIN });
  let r;
  try { r = JSON.parse((await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false })).text); } finally { mock.timers.reset(); }
  assert.deepEqual([r.scanned, r.written], [1, 1]);
  const row = checks(env)[0];
  assert.deepEqual([row.raw, row.sent_facts, row.facts, row.served_text, row.figures, row.figures_auto, row.figures_seen], ["none", 0, 0, 1, 1, 1, 1]);
  const detail = JSON.parse(row.detail_json);
  const served = detail.texts.filter((t) => t.found_in === "excerpt");
  assert.equal(served.length, 1);
  assert.deepEqual([served[0].tier, served[0].seen], ["served", 1]);
  assert.ok(detail.texts.some((t) => t.found_in === "excerpt_now" && t.seen === 0 && !("tier" in t)), "the changed current excerpt, unseen");
  assert.ok(detail.facts.every((f) => f.origin !== "grader"), "grader facts are not read back");
});

test("CA-2: a call past its text or time budget stops before the next grade, so the next call goes on from last_id", async () => {
  const env = freshEnv("shadow");
  const { ids } = pastRows(env);
  // Past the time budget: the first grade of the call is counted with no row, and the call stops after it.
  const late = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", dry_run: false }, { budgetMs: -1 });
  assert.equal(late.status, 200);
  assert.deepEqual([late.body.scanned, late.body.written, late.body.last_id, late.body.verdicts.not_checked], [1, 0, ids[0], 1]);
  // The loader's text budget: the second grade comes back over_budget, so the call stops at the first.
  const stub = async (db, { grades }) => new Map(grades.map((g, k) => [g.grade_id, { grade_id: g.grade_id, status: k === 0 ? "none" : "over_budget", texts: [] }]));
  const capped = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", dry_run: false }, { loadTexts: stub });
  assert.deepEqual([capped.body.scanned, capped.body.written, capped.body.last_id], [1, 1, ids[0]]);
  // The loader is asked by grade id only (no claim or run id); a grade it cannot answer gets no row, and the
  // call stops before the next one.
  const asked = [];
  const spy = async (db, a) => { asked.push(a); return new Map(); };
  const rest = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", from_id: ids[0], dry_run: false }, { loadTexts: spy });
  assert.deepEqual(asked.map((a) => [a.pipeline, a.universe, a.grades.map((g) => [g.grade_id, g.claim_id, g.run_id])]),
    [["coverage", "u1", [[ids[1], null, null], [ids[2], null, null]]]]);
  assert.deepEqual([rest.body.scanned, rest.body.written, rest.body.last_id, rest.body.verdicts.not_checked, rest.body.verdicts.texts.unavailable],
    [1, 0, ids[1], 1, 1]);
  assert.equal(checks(env).length, 1);
  assert.equal(runs(env).length, 0, "the module never audits; the route does");
});

test("CA-3: 409 while GRADE_CHECKS is off, 400 on a bad body; neither prepares a statement or writes an audit row", async () => {
  for (const mode of ["unset", "off"]) {
    const env = freshEnv(mode);
    pastRows(env);
    let prepared = 0;
    const real = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => { prepared++; return real(sql); };
    let r;
    try { r = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", dry_run: false }); } finally { env.DB.prepare = real; }
    assert.deepEqual(r, { status: 409, body: { error: "GRADE_CHECKS is off" } });
    assert.equal(prepared, 0);
    const viaRoute = await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false });
    assert.equal(viaRoute.status, 409);
    assert.deepEqual(JSON.parse(viaRoute.text), { error: "GRADE_CHECKS is off" });
    assert.equal(checks(env).length, 0);
    assert.equal(runs(env).length, 0);
  }
  const env = freshEnv("shadow");
  pastRows(env);
  const bad = [null, {}, { action: "fill", pipeline: "coverage" }, { action: "backfill", pipeline: "replay" },
    { action: "backfill", pipeline: "coverage", from_id: -1 }, { action: "backfill", pipeline: "coverage", from_id: "3" },
    { action: "backfill", pipeline: "coverage", limit: 0 }, { action: "backfill", pipeline: "coverage", limit: 201 },
    { action: "backfill", pipeline: "coverage", limit: 2.5 }, { action: "backfill", pipeline: "coverage", dry_run: "false" },
    { action: "backfill", pipeline: "coverage", dry_run: 0 }];
  for (const body of bad) {
    const r = await admin(env, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.deepEqual(JSON.parse(r.text), { error: GC.BACKFILL_BAD });
  }
  assert.equal(checks(env).length, 0);
  assert.equal(runs(env).length, 0);
  assert.equal(GC.BACKFILL_SQL, GC.CHECK_SQL.replace("'shadow'", "'backfill'"));
  assert.equal((GC.BACKFILL_SQL.match(/\?\d+/g) || []).length, 31);
});

test("CA-4: the route answers 401 with no token, 403 to the app and grader tokens, 200 to admin", async () => {
  const env = freshEnv("shadow");
  pastRows(env);
  const r = await worker.fetch(new Request("https://zenith.test/v1/admin/grade-checks", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "backfill", pipeline: "coverage" }) }), env, { waitUntil() {} });
  assert.equal(r.status, 401);
  for (const role of ["app", "grader"]) {
    const x = await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false }, role);
    assert.equal(x.status, 403, role);
  }
  assert.equal(checks(env).length, 0);
  assert.equal(runs(env).length, 0);
  assert.equal((await admin(env, { action: "backfill", pipeline: "coverage" })).status, 200);
  const { ALLOW } = await import("../worker/src/index.js");
  assert.deepEqual(ALLOW["POST /v1/admin/grade-checks"], ["admin"]);
});

test("CA-5: a failing read or write in the backfill answers 503 or 200 through the route, never an uncaught error", async () => {
  const fail = (env, match) => {
    const real = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => {
      if (!sql.includes(match)) return real(sql);
      const boom = () => { throw new Error("synthetic read failure"); };
      return { bind: () => ({ all: boom, first: boom, run: boom }), all: boom, first: boom, run: boom };
    };
  };
  const warns = mock.method(console, "warn", () => {});
  try {
    // The past-grades read fails: 503, no row, no audit.
    let env = freshEnv("shadow");
    pastRows(env);
    fail(env, "FROM grades WHERE id > ?1");
    let r = await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false });
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(JSON.parse(r.text), { error: "grade checks unavailable" });
    assert.equal(runs(env).length, 0);
    // The items read fails: the grades are still checked against their texts.
    env = freshEnv("shadow");
    const { ids } = pastRows(env);
    fail(env, "headline_at FROM items");
    r = await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([JSON.parse(r.text).scanned, JSON.parse(r.text).last_id], [3, ids[2]]);
    // Every batch and every single insert fails: 200 with written 0, and the real run is still audited.
    env = freshEnv("shadow");
    pastRows(env);
    env.DB.batch = async () => { throw new Error("synthetic batch failure"); };
    fail(env, "INSERT INTO grade_checks");
    r = await admin(env, { action: "backfill", pipeline: "coverage", dry_run: false });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([JSON.parse(r.text).scanned, JSON.parse(r.text).written], [3, 0]);
    assert.equal(checks(env).length, 0);
    assert.equal(runs(env).length, 1);
  } finally { warns.mock.restore(); }
});

test("CA-6: past the time budget a backfill grade's entity is not searched, and the grade gets no row (it would stay error for good)", async () => {
  const env = freshEnv("shadow");
  const { aux } = pastRows(env);
  const real = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => (sql.includes("FROM aux_items") ? { bind: () => ({ all: async () => { throw new Error("synthetic"); } }) } : real(sql));
  const none = async (db, { grades }) => new Map(grades.map((g) => [g.grade_id, { grade_id: g.grade_id, status: "none", texts: [] }]));
  const warns = mock.method(console, "warn", () => {});
  let r;
  try { r = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "aux", dry_run: false }, { loadTexts: none, budgetMs: -1 }); }
  finally { warns.mock.restore(); env.DB.prepare = real; }
  // The first grade of the call: counted with no row, and the call moves on.
  assert.deepEqual([r.body.scanned, r.body.written, r.body.last_id, r.body.verdicts.not_checked, r.body.verdicts.left_late], [1, 0, aux, 1, 0]);
  assert.equal(env.DB.rows("SELECT * FROM grade_checks WHERE pipeline = 'aux'").length, 0);
  assert.deepEqual(r.body.verdicts.entity, {});
});

test("CA-7: a grade whose texts are unavailable stops the call before it unless it is the first, so paging from last_id skips nothing", async () => {
  const env = freshEnv("shadow");
  const { ids } = pastRows(env);
  // The loader answers the first grade and fails the rest.
  const firstOnly = async (db, { grades }) => new Map(grades.map((g, k) => [g.grade_id, { grade_id: g.grade_id, status: k === 0 ? "none" : "unavailable", texts: [] }]));
  const a = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", dry_run: false }, { loadTexts: firstOnly });
  assert.deepEqual([a.body.scanned, a.body.written, a.body.last_id, a.body.verdicts.not_checked], [1, 1, ids[0], 0]);
  // The loader itself throws: the first grade of the call is counted with no row, and the call stops after it.
  const warns = mock.method(console, "warn", () => {});
  let b;
  try { b = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", from_id: ids[0], dry_run: false }, { loadTexts: async () => { throw new Error("synthetic"); } }); }
  finally { warns.mock.restore(); }
  assert.deepEqual([b.body.scanned, b.body.written, b.body.last_id, b.body.verdicts.not_checked, b.body.verdicts.texts.unavailable], [1, 0, ids[1], 1, 1]);
  // The next call goes on from last_id and checks the rest.
  const c = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", from_id: b.body.last_id, dry_run: false });
  assert.deepEqual([c.body.scanned, c.body.written, c.body.last_id], [1, 1, ids[2]]);
});

test("CA-8: a backfill run while a grade's shadow check is still pending stops before that grade, so the shadow row is kept", async () => {
  const env = freshEnv("shadow");
  const { ids } = pastRows(env);
  seq = 10;
  coverageItem(env, { seen: new Date(Date.now() - 2 * HOUR).toISOString(), excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
  const c = JSON.parse((await send(env, "POST", "/v1/queue/claim", { limit: 1, run_id: "syn_run_ca_live", model: "syn-model", rubric_version: "r-syn-given" })).text);
  assert.equal(c.items.length, 1);
  // The submit answers; its shadow check is held in waitUntil, and its write waits a little.
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = async (stmts) => {
    if (stmts.some((x) => x.sql === GC.CHECK_SQL)) await new Promise((ok) => setTimeout(ok, 50));
    return batch(stmts);
  };
  const pending = [];
  const res = await worker.fetch(new Request("https://zenith.test/v1/grades", { method: "POST",
    headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ claim_id: c.claim_id, run_id: "syn_run_ca_live", model: "syn-model", grades: [coverageFileGrade(c.items[0].item_id, {
      facts: [{ kind: "usd", value: 1400000, quote: "depot crews won orders worth $1.4 million", src: "excerpt" }] })] }) }), env, { waitUntil: (p) => { pending.push(p); } });
  assert.equal(res.status, 200, await res.text());
  const fresh = Number(env.DB.rows("SELECT MAX(id) AS id FROM grades")[0].id);
  const r = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", dry_run: false, limit: 200 });
  await Promise.all(pending);
  env.DB.batch = batch;
  assert.deepEqual([r.body.scanned, r.body.written, r.body.last_id], [3, 3, ids[2]], "the call stops before the fresh grade");
  const row = env.DB.rows("SELECT * FROM grade_checks WHERE grade_id = ?", fresh)[0];
  assert.deepEqual([row.mode, row.raw, row.sent_facts, row.facts, row.facts_ok], ["shadow", "matched", 1, 1, 1]);
  // A first grade still inside the window is not written either: the call answers scanned 0 and keeps last_id.
  const again = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", from_id: ids[2], dry_run: false });
  assert.deepEqual([again.body.scanned, again.body.written, again.body.last_id], [0, 0, ids[2]]);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM grade_checks WHERE grade_id = ?", fresh)[0].n, 1);
});

test("CA-9: a grade whose checks run past the time budget gets no row and is left for the next call, which checks it", async () => {
  const env = freshEnv("shadow");
  const { ids } = pastRows(env);
  // FACTS_ASK is read once a grade, inside its checks: on the second grade the clock jumps past the call's budget.
  let reads = 0;
  Object.defineProperty(env, "FACTS_ASK", { configurable: true, enumerable: true, get() {
    if (++reads === 2) mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * MIN });
    return undefined;
  } });
  let a;
  try { a = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", dry_run: false }, { budgetMs: MIN }); }
  finally { mock.timers.reset(); }
  assert.equal(reads, 2, "the call stops at the second grade");
  assert.deepEqual([a.body.scanned, a.body.written, a.body.last_id, a.body.verdicts.not_checked, a.body.verdicts.left_late], [1, 1, ids[0], 0, 1]);
  assert.deepEqual(checks(env).map((x) => x.grade_id), [ids[0]], "no row for the grade cut by the budget");
  // The next call goes on from last_id and checks it, entity searched.
  const b = await GC.gradeChecksAdmin(env, { action: "backfill", pipeline: "coverage", from_id: a.body.last_id, dry_run: false });
  assert.deepEqual([b.body.scanned, b.body.written, b.body.last_id, b.body.verdicts.left_late], [2, 2, ids[2], 0]);
  const rows = checks(env);
  assert.deepEqual(rows.map((x) => x.grade_id), ids);
  for (const row of rows) {
    assert.notEqual(row.entity, "error");
    assert.equal(JSON.parse(row.detail_json).skipped, undefined);
  }
});
