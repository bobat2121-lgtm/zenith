// Grade checks (worker/src/grade-checks.js and its store): the shadow checker after each grade submit, the
// grounding envelope record, and the lints that keep the checker a record only. Synthetic rows only
// (example.com, syn_* ids; the checker's own tests use TST and TS2 with the synthetic sheets of
// test/helpers/syn-quotes.js; the route tests pick a bundled covered ticker at run time and never print it).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { SYN_SOURCES } from "./helpers/syn-quotes.js";
import { sessionCookie, UA, APP as PORTAL_APP } from "./helpers/portal.js";

hookJsonImports();
const GC = await import("../worker/src/grade-checks.js");
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { gradeChecks, checkSubmit, recordEnvelope, CHECK_SQL, ENVELOPE_SQL, GRADER_TEXT_SQL } = GC;

const MIGRATION = new URL("../worker/migrations/0042_grade_checks.sql", import.meta.url);
const H64 = "a".repeat(64);

function checkRow(over = {}) {
  return { universe_id: "u1", pipeline: "coverage", grade_id: 1, item_id: 1, v: 1, mode: "shadow", at: "2026-06-10T00:00:00.000Z", raw: "matched",
    sent_facts: 0, served_text: 1, entity: "named", flags_json: "[]", detail_json: "{}", ...over };
}
function insert(db, table, row) {
  const keys = Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k]));
}

test("KC-T1: the tables refuse UPDATE and DELETE; CHECKs refuse long JSON, long bodies and another class; the file is idempotent", () => {
  const db = zenithDb();
  insert(db, "grade_checks", checkRow());
  insert(db, "grader_texts", { universe_id: "u1", pipeline: "coverage", grade_id: 1, item_id: 1, class: "grader", url: "https://example.com/syn",
    sha: H64, chars: 30, body: "A synthetic passage of thirty.", at: "2026-06-10T00:00:00.000Z" });
  insert(db, "replay_checks", { universe_id: "u1", replay_id: "syn_replay", golden_id: 1, ticker: "TST", pass: 1, v: 1, at: "2026-06-10T00:00:00.000Z",
    sent_facts: 0, entity: "named", flags_json: "[]", detail_json: "{}" });
  insert(db, "ground_submits", { universe_id: "u1", pipeline: "replay", at: "2026-06-10T00:00:00.000Z", attempt: 1, replay_id: "syn_replay" });
  for (const t of ["grade_checks", "grader_texts", "replay_checks", "ground_submits"]) {
    assert.throws(() => db.db.prepare(`UPDATE ${t} SET universe_id = 'u2'`).run(), /append-only/, `${t} update`);
    assert.throws(() => db.db.prepare(`DELETE FROM ${t}`).run(), /append-only/, `${t} delete`);
  }
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 2, detail_json: JSON.stringify({ x: "y".repeat(12_000) }) })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 3, flags_json: JSON.stringify(["z".repeat(1_000)]) })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 4, facts: 17 })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 5, mag_set: 2 })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 6, entity: "maybe" })), /CHECK/);
  assert.throws(() => insert(db, "grade_checks", checkRow({ grade_id: 1 })), /UNIQUE/);
  const gt = (over) => ({ universe_id: "u1", pipeline: "coverage", grade_id: 9, item_id: 1, class: "grader", url: null, sha: H64, chars: 20,
    body: "x".repeat(20), at: "2026-06-10T00:00:00.000Z", ...over });
  assert.throws(() => insert(db, "grader_texts", gt({ body: "x".repeat(1_501), chars: 1_500 })), /CHECK/);
  assert.throws(() => insert(db, "grader_texts", gt({ class: "worker" })), /CHECK/);
  assert.throws(() => insert(db, "grader_texts", gt({ url: `https://example.com/${"p".repeat(300)}` })), /CHECK/);
  const gs = (over) => ({ universe_id: "u1", pipeline: "coverage", at: "2026-06-10T00:00:00.000Z", attempt: 1, ...over });
  assert.throws(() => insert(db, "ground_submits", gs({ attempt: 100 })), /CHECK/);
  assert.throws(() => insert(db, "ground_submits", gs({ guide: "abc" })), /CHECK/);
  assert.throws(() => insert(db, "ground_submits", gs({ pipeline: "headlines" })), /CHECK/);
  assert.throws(() => insert(db, "ground_submits", gs({ refs_json: JSON.stringify({ held: ["r".repeat(2_000)] }) })), /CHECK/);
  const before = db.rows("SELECT type, name, sql FROM sqlite_master ORDER BY name");
  db.exec(readFileSync(MIGRATION, "utf8"));
  assert.deepEqual(db.rows("SELECT type, name, sql FROM sqlite_master ORDER BY name"), before, "applying the file again changes nothing");
  const names = ["grade_checks", "grader_texts", "replay_checks", "ground_submits", "grade_checks_at", "grade_checks_item", "replay_checks_replay",
    "ground_submits_at", "grade_checks_no_update", "grade_checks_no_delete", "grader_texts_no_update", "grader_texts_no_delete",
    "replay_checks_no_update", "replay_checks_no_delete", "ground_submits_no_update", "ground_submits_no_delete"];
  assert.equal(db.rows(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN (${names.map(() => "?").join(", ")})`, ...names)[0].n, 16);
});

// --- Synthetic rows for the checker -----------------------------------------------------------------
const sha = (s) => createHash("sha256").update(s).digest("hex");
const at = (h) => new Date(Date.UTC(2026, 5, 9, h)).toISOString();
const newEnv = (over = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, GRADE_CHECKS: "shadow", ...over });
let n = 0;
function item(env, over = {}) {
  const k = ++n;
  const it = { title: `Synthetic check title ${k}`, url: `https://example.com/syn/kc/${k}`, excerpt: null, excerpt_status: null, ticker: "TST", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, headline, headline_at) VALUES (?, 'syn_src_kc', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL, ?, ?, ?, ?)`)
    .run(5000 + k, it.ticker, it.url, it.title, at(1), at(1), at(1), it.excerpt, it.excerpt_status, it.headline ?? null, it.headline_at ?? null).lastInsertRowid);
}
function auxItem(env, over = {}) {
  const k = ++n;
  const it = { title: `Synthetic aux check title ${k}`, excerpt: null, page: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status, page_excerpt) VALUES (?, 'syn_src_kca', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?,
      'pending', 0, 0, ?, ?, ?)`).run(6000 + k, `https://example.com/syn/kca/${k}`, it.title, at(1), at(1), at(1), it.excerpt, it.excerpt ? "ok" : null, it.page).lastInsertRowid);
}
function grade(env, itemId, over = {}) {
  const g = { ticker: "TST", run: "syn_run_kc", score: 75, band: "digest", why: "Synthetic grader why", note_hook: null, mag_usd: null, mag_pct: null,
    flags: '["reason:material"]', graded: at(10), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, magnitude_usd, magnitude_pct,
      flags, confidence, read_source, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, ?, ?, ?, ?, ?, 0.8, 1, ?)`)
    .run(itemId, g.ticker, g.run, g.score, g.band, g.why, g.note_hook, g.mag_usd, g.mag_pct, g.flags, g.graded).lastInsertRowid);
}
function auxGrade(env, itemId, over = {}) {
  const g = { run: "syn_aux_kc", entity: "Synthwing", why: "Synthetic aux why", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, NULL, 70, 'digest', ?, '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.run, g.entity, g.why, at(10)).lastInsertRowid);
}
function ledgerText(env, body) {
  env.DB.db.prepare("INSERT OR IGNORE INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'input', ?, ?, ?)").run(sha(body), body.length, body, at(1));
  return sha(body);
}
function stamp(env, { pipeline = "coverage", itemId, claimId = "syn-claim-kc", runId = "syn_run_kc", title, excerpt = null, autonomy = null }) {
  const meta = { item_id: itemId, title, url: "https://example.com/syn/s", excerpt_status: "ok" };
  let textSha = null;
  if (excerpt != null) { textSha = ledgerText(env, excerpt); meta.excerpt = { $text: textSha }; }
  if (autonomy != null) meta.autonomy_lines = { $text: ledgerText(env, autonomy) };
  return Number(env.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, claim_id, run_id, at, payload_sha, payload_chars, meta_json,
      text_sha, text_chars, excerpt_status) VALUES ('u1', ?, 'claim', 'served', ?, ?, ?, ?, ?, 10, ?, ?, ?, 'ok')`)
    .run(pipeline, itemId, claimId, runId, at(5), sha(`payload ${claimId} ${itemId}`), JSON.stringify(meta), textSha, excerpt?.length ?? 0).lastInsertRowid);
}
function doc(env, { pipeline = "coverage", itemId, body, fetched = at(3) }) {
  return Number(env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated,
      excerpt_sha, parts_json, body) VALUES ('u1', ?, ?, 'page', 'ok', ?, ?, ?, ?, ?, 0, NULL, '{}', ?)`)
    .run(pipeline, itemId, fetched, sha(body), body.length, body.length, Buffer.byteLength(body), body).lastInsertRowid);
}
const rows = (env, table = "grade_checks") => env.DB.rows(`SELECT * FROM ${table} ORDER BY id`);
const detailOf = (r) => JSON.parse(r.detail_json);
const verdicts = (r) => detailOf(r).facts.filter((f) => f.origin === "grader").map((f) => f.verdict);
const res = (results) => JSON.stringify({ accepted: results.length, already_accepted: 0, already: [], rejected: [], results, warnings: [] });
const req = (grades, over = {}) => ({ claim_id: "syn-claim-kc", run_id: "syn_run_kc", model: "syn-model", grades, ...over });
const run = (env, pipeline, body, results, opts = {}) => checkSubmit(env, pipeline, body, res(results), { sources: SYN_SOURCES, ...opts });
const quiet = () => mock.method(console, "warn", () => {});
const covResult = (id, over = {}) => ({ item_id: id, ticker: "TST", score: 75, band: "digest", ...over });

const SERVED = "Testco crews won orders worth $1.4 million from the depot network this spring.";
const DOC = "An unrelated opening part of the stored page about crews and depots.\nA second order worth $2.6 million for the northern plant was signed later.";
const FACT = { kind: "usd", value: 1400000, quote: "crews won orders worth $1.4 million", src: "excerpt" };

// --- Rows -----------------------------------------------------------------------------------------
test("KC-1..6: one row per accepted grade, from the latest grade, with served, document, current and grader texts", async () => {
  const env = newEnv();
  const a = item(env, { title: "Synthetic served title", excerpt: SERVED });
  const ga = grade(env, a, { why: "Orders of $1.4 million" });
  const ga2 = grade(env, a, { ticker: "TSQ", why: "Read through, worth $1.4 million" });
  stamp(env, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
  doc(env, { itemId: a, body: DOC });
  // An admin submit (no run id): the latest grade of the item and ticker is the one checked.
  const b = item(env, { excerpt: "Synthetic excerpt of the second card." });
  grade(env, b, { run: null, score: 50, band: "borderline" });
  const gb = grade(env, b, { run: null, score: 60, band: "borderline" });
  const ax = auxItem(env, { excerpt: "Synthwing sales rose 12% on the year at the depot." });
  const gx = auxGrade(env, ax);
  stamp(env, { pipeline: "aux", itemId: ax, claimId: "syn-claim-kca", runId: "syn_aux_kc", title: "Synthetic aux served", excerpt: "Synthwing sales rose 12% on the year at the depot." });
  const raw = [
    { item_id: a, score: 75, why: "Orders of $1.4 million", headline: "Synthetic headline holding orders worth $5.5 million",
      facts: [
        FACT,
        { kind: "usd", value: 2600000, quote: "second order worth $2.6 million for the northern plant", src: "more" },
        { kind: "usd", value: 7700000, quote: "the board saw orders worth $7.7 million", src: "page" },
        { kind: "usd", value: 5500000, quote: "headline holding orders worth $5.5 million", src: "title" },
      ],
      sources: [{ url: "https://example.com/syn/page", text: "A page passage: the board saw orders worth $7.7 million in the spring." }] },
    { item_id: `${a}#TSQ`, score: 70, why: "Read through, worth $1.4 million" },
  ];
  await run(env, "coverage", req(raw), [covResult(a), covResult(`${a}#TSQ`, { ticker: "TSQ", score: 70 })]);
  await run(env, "coverage", req([{ item_id: b, score: 60 }], { run_id: undefined, claim_id: undefined }), [covResult(b, { score: 60, band: "borderline" })]);
  await run(env, "aux", req([{ item_id: ax, entity: "Synthwing", score: 70, band: "digest" }], { claim_id: "syn-claim-kca", run_id: "syn_aux_kc" }),
    [{ item_id: ax, entity: "Synthwing", score: 70, band: "digest" }]);
  const rs = rows(env);
  assert.deepEqual(rs.map((r) => [r.pipeline, r.grade_id, r.subject]), [["coverage", ga, "TST"], ["coverage", ga2, "TSQ"], ["coverage", gb, "TST"], ["aux", gx, "Synthwing"]]);
  const r0 = rs[0];
  assert.deepEqual([r0.raw, r0.sent_facts, r0.served_text, r0.mode, r0.v, r0.universe_id, r0.run_id], ["matched", 1, 1, "shadow", 1, "u1", "syn_run_kc"]);
  const kinds = detailOf(r0).texts.map((t) => `${t.trust}:${t.found_in}:${t.seen}`);
  for (const k of ["worker:title:1", "worker:excerpt:1", "worker:doc:0", "rule:sheet:1", "grader:grader:0"]) assert.ok(kinds.includes(k), k);
  // verified (served), verified_unseen (document), grader_only (the grader's passage), not_found (only in the headline).
  assert.deepEqual(verdicts(r0), ["verified", "verified_unseen", "grader_only", "not_found"]);
  assert.ok(JSON.parse(r0.flags_json).includes("quote_grader_only:1"));
  const gt = rows(env, "grader_texts");
  assert.equal(gt.length, 1);
  assert.deepEqual([gt[0].grade_id, gt[0].class, gt[0].url, gt[0].chars], [ga, "grader", "https://example.com/syn/page", raw[0].sources[0].text.length]);
  assert.equal(rs[2].served_text, 0, "no stamp: current texts only, never served");
  assert.ok(detailOf(rs[2]).texts.filter((t) => t.trust === "worker").every((t) => t.seen === 0));
  assert.equal(rs[3].served_text, 1);
});

test("KC-7..9: an ambiguous raw still gets auto checks; already-accepted grades and a resubmit write nothing new", async () => {
  const env = newEnv();
  const a = item(env, { excerpt: SERVED });
  grade(env, a, { why: "Orders worth $1.4 million" });
  stamp(env, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
  const body = req([{ item_id: a, score: 75, facts: [FACT] }, { item_id: a, score: 40 }]);
  await run(env, "coverage", body, [covResult(a)]);
  const [r] = rows(env);
  assert.equal(r.raw, "ambiguous");
  assert.equal(r.facts, 0, "grader facts are not checked without a raw");
  assert.deepEqual([r.figures, r.figures_auto, r.figures_seen], [1, 1, 1], "the auto check still runs");
  await run(env, "coverage", body, [covResult(a)]);
  assert.equal(rows(env).length, 1, "a resubmit writes nothing new");
  await checkSubmit(env, "coverage", body, JSON.stringify({ accepted: 0, already_accepted: 1, already: [a], rejected: [], results: [], warnings: [] }), { sources: SYN_SOURCES });
  assert.equal(rows(env).length, 1, "already accepted: no row");
});

test("KC-10..12: served text missing gives served_text 0 and no_text; autonomy quotes are computed_text; a sheet base line verifies only as a calc input", async () => {
  const env = newEnv();
  const a = item(env, { title: "Synthetic current title only" });
  grade(env, a);
  await run(env, "coverage", req([{ item_id: a, score: 75, facts: [FACT] }]), [covResult(a)]);
  const [r] = rows(env);
  assert.equal(r.served_text, 0);
  assert.deepEqual(verdicts(r), ["no_text"]);
  assert.ok(JSON.parse(r.flags_json).includes("no_source_text"));

  const b = item(env, { excerpt: SERVED });
  grade(env, b);
  const auto = "AUTONOMY LINES\nGroup total across the depot programs: $3.3 million this year";
  stamp(env, { itemId: b, title: "Synthetic served title", excerpt: SERVED, autonomy: auto });
  await run(env, "coverage", req([{ item_id: b, score: 75, facts: [
    { kind: "usd", value: 3300000, quote: "total across the depot programs: $3.3 million", src: "autonomy" },
    FACT,
    { kind: "usd", value: 50600000, quote: "base_usd: 50_600_000", src: "sheet" },
    { kind: "pct", value: 2.77, src: "calc", calc: "ratio_pct", from: [1, 2] },
    { kind: "usd", value: 50600000, quote: "base_usd: 50_600_000", src: "sheet" },
  ] }]), [covResult(b)]);
  const r2 = rows(env)[1];
  assert.deepEqual(verdicts(r2), ["computed_text", "verified", "verified_base", "derived", "rule_text"]);
  assert.equal(r2.facts_ok, 4, "rule_text is never counted as quoted");
  assert.equal(r2.facts_seen, 4);
});

test("KC-13: a 60,000-digit document is folded and searched in under 200 ms and the row is still written", async () => {
  const setup = () => {
    const env = newEnv();
    const a = item(env, { excerpt: SERVED });
    grade(env, a, { why: "Orders of $1.4 million" });
    stamp(env, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
    doc(env, { itemId: a, body: "7".repeat(60_000) });
    return { env, a };
  };
  const body = (a) => req([{ item_id: a, score: 75, facts: [{ kind: "count", value: 777, quote: "units 777 shipped to depots", src: "more" }, FACT] }]);
  const warm = setup();
  await run(warm.env, "coverage", body(warm.a), [covResult(warm.a)]);
  const { env, a } = setup();
  const t0 = performance.now();
  await run(env, "coverage", body(a), [covResult(a)]);
  const ms = performance.now() - t0;
  assert.ok(ms < 200, `${ms.toFixed(1)} ms`);
  assert.deepEqual(verdicts(rows(env)[0]), ["not_found", "verified"]);
});

test("KC-14, KC-15: verified_unseen counts as quoted but not as seen; the seen columns and mag_set; the INSERT binds 31 parameters", async () => {
  const env = newEnv();
  const a = item(env, { excerpt: SERVED });
  grade(env, a, { why: "Orders worth $1.4 million and $2.6 million", mag_usd: 1400000 });
  stamp(env, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
  doc(env, { itemId: a, body: DOC });
  await run(env, "coverage", req([{ item_id: a, score: 75, facts: [
    FACT,
    { kind: "usd", value: 2600000, quote: "second order worth $2.6 million for the northern plant", src: "more" },
    { kind: "usd", value: 9900000, quote: "orders worth $9.9 million never written", src: "excerpt" },
    { kind: "pct", value: 12, quote: "sales up 12% in the field", src: "page" },
  ] }]), [covResult(a)]);
  const [r] = rows(env);
  assert.deepEqual(verdicts(r), ["verified", "verified_unseen", "not_found", "not_found"]);
  assert.deepEqual([r.facts, r.facts_ok, r.facts_bad, r.facts_offpage, r.facts_seen, r.facts_none], [4, 2, 2, 3, 1, 1]);
  assert.deepEqual([r.figures, r.figures_ok, r.figures_seen, r.mag_set], [3, 3, 2, 1]);
  const ax = auxItem(env, { excerpt: "Synthwing sales rose 12% on the year." });
  auxGrade(env, ax, { why: "Sales up 12%" });
  await run(env, "aux", req([{ item_id: ax, entity: "Synthwing", score: 70 }], { run_id: "syn_aux_kc" }), [{ item_id: ax, entity: "Synthwing", score: 70, band: "digest" }]);
  assert.equal(rows(env)[1].mag_set, 0);
  const max = (sql) => Math.max(...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  assert.equal(max(CHECK_SQL), 31);
  assert.equal(max(GRADER_TEXT_SQL), 9);
  assert.equal(max(ENVELOPE_SQL), 13);
  for (const sql of [CHECK_SQL, GRADER_TEXT_SQL, ENVELOPE_SQL, GC.gradesSql("coverage", 90), GC.gradesSql("aux", 90), GC.itemsSql("coverage", 90), GC.itemsSql("aux", 90)]) {
    assert.ok(!/\b(LIKE|GLOB)\b/i.test(sql));
    assert.ok(max(sql) <= 100, "at most 100 bound parameters");
  }
});

test("KC-16: the envelope row is clipped and clamped; the INSERT binds 13 parameters", async () => {
  const env = newEnv();
  const refs = (c) => Array.from({ length: 60 }, (_, k) => `${c}${String(k).padStart(2, "0")}${"r".repeat(37)}`);
  await recordEnvelope(env, "coverage", { run_id: "syn_run_kc", claim_id: "syn-claim-kc", grounding: { v: 1, attempt: 0, sent: 50, held: -3, released: 20000, noted: 1.5,
    guide: "NOT-A-GUIDE!", refs: { held: refs("h"), released: refs("x") } } }, { universe: "u1" });
  await recordEnvelope(env, "coverage", { grounding: { attempt: 150, guide: "0123456789ab", refs: { held: [], released: [] } } }, { universe: "u1" });
  const [a, b] = rows(env, "ground_submits");
  assert.ok(a.refs_json.length <= 2000);
  const parsed = JSON.parse(a.refs_json);
  assert.ok(parsed.held.length <= 50 && parsed.released.length <= 50);
  assert.ok([...parsed.held, ...parsed.released].every((r) => r.length === 40));
  assert.ok(parsed.held.length + parsed.released.length < 100, "refs dropped until the JSON fits");
  assert.ok(Math.abs(parsed.held.length - parsed.released.length) <= 1, "dropped from the longer list");
  assert.deepEqual([a.attempt, a.sent, a.held, a.released, a.noted, a.guide, a.replay_id, a.pipeline], [1, 50, 0, 10000, 0, null, null, "coverage"]);
  assert.deepEqual([b.attempt, b.guide, b.refs_json, b.run_id, b.claim_id], [99, "0123456789ab", null, null, null]);
  assert.equal(GC.refsJson({ held: [], released: ["z".repeat(41)] }), JSON.stringify({ held: [], released: ["z".repeat(40)] }), "a 41-char ref keeps its first 40");
  const big = { held: Array.from({ length: 50 }, () => "h".repeat(40)), released: Array.from({ length: 50 }, () => "r".repeat(40)) };
  assert.ok(GC.refsJson(big).length <= 2000);
  assert.equal(GC.envelopeParams("coverage", { grounding: {} }, { universe: "u1" }).length, 13);
});

test("KC-17: the envelope is recorded with GRADE_CHECKS off; replay envelopes carry the replay id; a 4xx writes none", async () => {
  const env = newEnv({ GRADE_CHECKS: undefined });
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  gradeChecks(env, ctx, "coverage", req([], { grounding: { v: 1, attempt: 2, sent: 1, held: 0, released: 0, noted: 0, refs: { held: [], released: [] } } }),
    new Response(res([]), { status: 200 }), { actor: "grader" });
  await Promise.all(pending);
  assert.equal(rows(env, "ground_submits").length, 1);
  assert.equal(rows(env, "ground_submits")[0].universe_id, "u1");
  assert.equal(rows(env).length, 0);
  gradeChecks(env, ctx, "coverage", req([], { grounding: { v: 1 } }), new Response("{}", { status: 400 }), { actor: "grader" });
  await Promise.all(pending);
  assert.equal(rows(env, "ground_submits").length, 1, "a 4xx writes none");
  await recordEnvelope(env, "replay", { claim_id: "syn-replay-claim", grounding: { v: 1, attempt: 1 } }, { universe: "u1", replay_id: "syn_replay_1" });
  const r = rows(env, "ground_submits")[1];
  assert.deepEqual([r.pipeline, r.replay_id, r.claim_id], ["replay", "syn_replay_1", "syn-replay-claim"]);
  // A coverage submit through the route with GRADE_CHECKS unset: one envelope row, no check row.
  const renv = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  const T = COVERED.tickers.find((t) => /^[A-Z]{3,5}$/.test(t) && R.COMPANIES[t]);
  const ago = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const it = Number(renv.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
    attempts, excerpt, excerpt_status) VALUES (1, 'syn_src_kc', ?, 'https://example.com/syn/kc/r', 'Synthetic route title', ?, NULL, ?, 1, ?, 'pending', 0, NULL, NULL)`)
    .run(T, ago(60), ago(50), ago(50)).lastInsertRowid);
  const call = async (path, body) => {
    const p = [];
    const r2 = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`,
      "content-type": "application/json" }, body: JSON.stringify(body) }), renv, { waitUntil: (x) => p.push(x) });
    const text = await r2.text();
    await Promise.all(p);
    return { status: r2.status, json: JSON.parse(text) };
  };
  const c = await call("/v1/queue/claim", { limit: 5, run_id: "syn_run_kc_route", model: "syn-model" });
  assert.equal(c.status, 200);
  const s = await call("/v1/grades", { claim_id: c.json.claim_id, run_id: "syn_run_kc_route", model: "syn-model",
    grades: [{ item_id: it, score: 72, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"] }],
    grounding: { v: 1, attempt: 1, sent: 1, held: 0, released: 0, noted: 0, guide: "abcdefabcdef", refs: { held: [], released: [] } } });
  assert.equal(s.status, 200);
  assert.equal(s.json.accepted, 1);
  assert.deepEqual(renv.DB.rows("SELECT pipeline, guide, run_id FROM ground_submits").map((x) => ({ ...x })), [{ pipeline: "coverage", guide: "abcdefabcdef", run_id: "syn_run_kc_route" }]);
  assert.equal(renv.DB.rows("SELECT COUNT(*) AS n FROM grade_checks")[0].n, 0);
});

test("KC-18: facts counts grader facts only; relation names go to detail_json only", async () => {
  const env = newEnv();
  const a = item(env, { excerpt: SERVED });
  grade(env, a);
  stamp(env, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
  const facts = Array.from({ length: 8 }, () => FACT);
  const relations = Array.from({ length: 20 }, (_, k) => ({ type: "customer", name: `Synthetic Partner Number ${k} Holdings`, evidence: a }));
  await run(env, "coverage", req([{ item_id: a, score: 75, facts, relations }]), [covResult(a)]);
  const [r] = rows(env);
  assert.equal(r.facts, 8);
  assert.ok(r.detail_json.length <= 12000);
  const d = detailOf(r);
  assert.equal(d.facts.filter((f) => f.origin === "relation").length, 20);
  assert.equal(d.facts.filter((f) => f.origin === "grader").length, 8);
});

test("KC-18: a relation party found only in text the grader was not shown is verified_unseen; in served text verified", async () => {
  const env = newEnv();
  const named = "Synthetic Partner Holdings agreed a supply deal with the depot network.";
  const a = item(env, { excerpt: named }); // no served stamp: the current excerpt only, unseen
  grade(env, a);
  const b = item(env, { excerpt: named });
  grade(env, b);
  stamp(env, { itemId: b, title: "Synthetic served title", excerpt: named });
  const relations = [{ type: "customer", name: "Synthetic Partner Holdings", evidence: 1 }, { type: "customer", name: "Synthetic Absent Partner", evidence: 1 },
    { type: "customer", name: `Synthetic Partner Holdings ${"x".repeat(80)}`, evidence: 1 }];
  await run(env, "coverage", req([{ item_id: a, score: 75, relations }, { item_id: b, score: 75, relations }]), [covResult(a), covResult(b)]);
  const [ra, rb] = rows(env);
  const rel = (r) => detailOf(r).facts.filter((f) => f.origin === "relation").map((f) => f.verdict);
  assert.equal(ra.served_text, 0);
  assert.deepEqual(rel(ra), ["verified_unseen", "not_found", "not_found"]);
  assert.equal(rb.served_text, 1);
  assert.deepEqual(rel(rb), ["verified", "not_found", "not_found"]);
});

test("KC-13: twenty relation names on items with two 60,000-char documents cost about what no relations cost (each text folded once a submit)", async () => {
  const page = "Synthetic long stored page text about Synthetic Partner Number 3 Holdings. ".repeat(900).slice(0, 60_000);
  const setup = () => {
    const env = newEnv();
    const ids = [];
    for (let k = 0; k < 4; k++) {
      const id = item(env, { excerpt: SERVED });
      grade(env, id);
      stamp(env, { itemId: id, title: "Synthetic served title", excerpt: SERVED });
      doc(env, { itemId: id, body: page });
      doc(env, { itemId: id, body: page.slice(1) });
      ids.push(id);
    }
    return { env, ids };
  };
  const relations = Array.from({ length: 20 }, (_, k) => ({ type: "customer", name: `Synthetic Partner Number ${k} Holdings`, evidence: 1 }));
  const time = async (rel) => {
    const { env, ids } = setup();
    const t0 = performance.now();
    await run(env, "coverage", req(ids.map((id) => ({ item_id: id, score: 75, facts: [FACT], ...(rel ? { relations: rel } : {}) }))), ids.map((id) => covResult(id)));
    return { ms: performance.now() - t0, r: rows(env)[0] };
  };
  await time(null); // warm
  const none = await time(null);
  const twenty = await time(relations);
  assert.ok(twenty.ms < 3 * none.ms + 200, `${none.ms.toFixed(0)} ms vs ${twenty.ms.toFixed(0)} ms`);
  const rel = detailOf(twenty.r).facts.filter((f) => f.origin === "relation");
  assert.equal(rel.length, 20);
  assert.deepEqual(rel.filter((f) => f.verdict !== "not_found").map((f) => [f.value, f.verdict]), [["Synthetic Partner Number 3 Holdings", "verified_unseen"]]);
});

test("KC-L2: a failing stage warns once in each run, not once an isolate", async () => {
  const w = quiet();
  try {
    const env = newEnv();
    await checkSubmit(env, "coverage", req([{ item_id: 1, score: 75 }]), "not json", { sources: SYN_SOURCES });
    await checkSubmit(env, "coverage", req([{ item_id: 1, score: 75 }]), "not json", { sources: SYN_SOURCES });
    const calls = w.mock.calls.map((c) => c.arguments.join(" "));
    assert.deepEqual(calls, ["grade checks unavailable response SyntaxError", "grade checks unavailable response SyntaxError"]);
  } finally { w.mock.restore(); }
});

test("KC-19: the current excerpt, title and aux page text join as excerpt_now, unseen, only when they differ", async () => {
  const env = newEnv();
  const a = item(env, { title: "Synthetic served title", excerpt: "Testco now says the depot program shipped 30 more crates to the eastern plant." });
  grade(env, a);
  stamp(env, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
  const b = item(env, { title: "Synthetic served title two", excerpt: SERVED });
  grade(env, b);
  stamp(env, { itemId: b, title: "Synthetic served title two", excerpt: SERVED });
  const c = item(env, { title: "Synthetic unstamped title", excerpt: "Synthetic unstamped excerpt text." });
  grade(env, c);
  const quote = { kind: "count", value: 30, quote: "shipped 30 more crates to the eastern plant", src: "excerpt" };
  await run(env, "coverage", req([{ item_id: a, score: 75, facts: [quote] }, { item_id: b, score: 75 }, { item_id: c, score: 75 }]), [a, b, c].map((id) => covResult(id)));
  const [ra, rb, rc] = rows(env);
  const nowTexts = (r) => detailOf(r).texts.filter((t) => t.found_in === "excerpt_now");
  assert.deepEqual(nowTexts(ra).map((t) => [t.trust, t.seen]), [["worker", 0]]);
  assert.deepEqual(verdicts(ra), ["verified_unseen"]);
  assert.equal(nowTexts(rb).length, 0);
  const shas = detailOf(rc).texts.map((t) => t.sha12);
  assert.equal(new Set(shas).size, shas.length, "no text twice");
  assert.ok(shas.length >= 2);
  const ax = auxItem(env, { title: "Synthetic aux served", excerpt: "Synthetic aux excerpt.", page: "Synthetic aux page text with more detail about Synthwing." });
  auxGrade(env, ax);
  stamp(env, { pipeline: "aux", itemId: ax, claimId: "syn-claim-kc", runId: "syn_aux_kc", title: "Synthetic aux served", excerpt: "Synthetic aux excerpt." });
  await run(env, "aux", req([{ item_id: ax, entity: "Synthwing", score: 70 }], { run_id: "syn_aux_kc" }), [{ item_id: ax, entity: "Synthwing", score: 70, band: "digest" }]);
  assert.equal(nowTexts(rows(env)[3]).length, 1, "the page text");
});

// --- Off and fail-open ------------------------------------------------------------------------------
function spyEnv(env) {
  const seen = [];
  return { seen, env: { ...env, DB: { prepare: (sql) => { seen.push(sql); return env.DB.prepare(sql); }, batch: (s) => env.DB.batch(s) } } };
}
function spyRes(text = res([])) {
  const r = new Response(text, { status: 200 });
  let clones = 0;
  const orig = r.clone.bind(r);
  r.clone = () => { clones++; return orig(); };
  return { r, clones: () => clones };
}

test("KC-0: off, a submit without an envelope prepares nothing, clones nothing and defers nothing; with one, only the envelope INSERT", async () => {
  for (const mode of [undefined, "off", "OFF ", "unknown"]) {
    const { seen, env } = spyEnv(newEnv({ GRADE_CHECKS: mode }));
    const { r, clones } = spyRes();
    let deferred = 0;
    gradeChecks(env, { waitUntil: () => { deferred++; } }, "coverage", req([{ item_id: 1, score: 70 }]), r, { actor: "grader" });
    assert.deepEqual([seen.length, clones(), deferred], [0, 0, 0], String(mode));
    const pending = [];
    const second = spyRes();
    gradeChecks(env, { waitUntil: (p) => pending.push(p) }, "coverage", req([], { grounding: { v: 1 } }), second.r, { actor: "grader" });
    await Promise.all(pending);
    assert.deepEqual([seen, second.clones()], [[ENVELOPE_SQL], 0], String(mode));
  }
  const { seen, env } = spyEnv(newEnv());
  gradeChecks(env, undefined, "coverage", req([], { grounding: { v: 1 } }), spyRes().r, {});
  assert.equal(seen.length, 0, "no ctx: nothing at all");
});

test("KC-F1: a hanging envelope insert is released at 5,000 ms; the response is unchanged and the check rows still follow", async () => {
  const base = newEnv();
  const a = item(base, { excerpt: SERVED });
  grade(base, a);
  stamp(base, { itemId: a, title: "Synthetic served title", excerpt: SERVED });
  const env = { ...base, DB: { prepare: (sql) => (sql === ENVELOPE_SQL ? { bind: () => ({ run: () => new Promise(() => {}) }) } : base.DB.prepare(sql)),
    batch: (s) => base.DB.batch(s) } };
  const text = res([covResult(a)]);
  const r = new Response(text, { status: 200 });
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = [];
    gradeChecks(env, { waitUntil: (p) => pending.push(p) }, "coverage", req([{ item_id: a, score: 75 }], { grounding: { v: 1 } }), r, { actor: "grader" });
    assert.equal(pending.length, 2);
    let released = false;
    pending[0].then(() => { released = true; });
    await pending[1];
    await new Promise((ok) => setImmediate(ok));
    assert.equal(released, false);
    mock.timers.tick(5_000);
    await pending[0];
    assert.equal(released, true);
  } finally { mock.timers.reset(); }
  assert.equal(await r.text(), text, "the response body is unchanged");
  assert.equal(rows(base).length, 1, "the check row follows");
  assert.equal(rows(base, "ground_submits").length, 0);
});

test("KC-F2..F5: missing tables, a throwing insert, a hanging database, a failing fold and a 1,500,000-char submit never throw and never verify", async () => {
  const w = quiet();
  try {
    // Tables missing.
    const e1 = newEnv();
    for (const t of ["grade_checks", "grader_texts", "replay_checks", "ground_submits"]) e1.DB.exec(`DROP TABLE ${t}`);
    const a1 = item(e1, { excerpt: SERVED });
    grade(e1, a1);
    await run(e1, "coverage", req([{ item_id: a1, score: 75, facts: [FACT] }]), [covResult(a1)]);
    await recordEnvelope(e1, "coverage", { grounding: { v: 1 } }, { universe: "u1" });
    // An insert that throws.
    const e2 = newEnv();
    const a2 = item(e2, { excerpt: SERVED });
    grade(e2, a2);
    const throwing = { ...e2, DB: { prepare: (sql) => (sql === CHECK_SQL ? { bind: () => ({ run: async () => { throw new Error("syn"); } }) } : e2.DB.prepare(sql)),
      batch: async () => { throw new Error("syn"); } } };
    await run(throwing, "coverage", req([{ item_id: a2, score: 75 }]), [covResult(a2)]);
    // A hanging database is released by the 20 s timer.
    const hanging = { ...e2, DB: { prepare: () => ({ bind: () => ({ all: () => new Promise(() => {}), run: () => new Promise(() => {}), first: () => new Promise(() => {}) }) }) } };
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const pending = [];
      gradeChecks(hanging, { waitUntil: (p) => pending.push(p) }, "coverage", req([{ item_id: a2, score: 75 }]), new Response(res([covResult(a2)]), { status: 200 }), {});
      let done = false;
      pending[0].then(() => { done = true; });
      for (let k = 0; k < 5; k++) await new Promise((ok) => setImmediate(ok));
      assert.equal(done, false);
      mock.timers.tick(20_000);
      await pending[0];
    } finally { mock.timers.reset(); }
    // A fold that throws, and a spent budget: "error", never "verified".
    const e3 = newEnv();
    const a3 = item(e3, { excerpt: SERVED });
    grade(e3, a3);
    const bad = { trust: "worker", kind: "excerpt", sha: sha(SERVED), body: SERVED, segments: [[0, SERVED.length]], seen: 1 };
    Object.defineProperty(bad, "folded", { get: () => undefined, set: () => { throw new Error("syn"); } });
    const loadTexts = async (_db, { grades }) => new Map(grades.map((g) => [g.grade_id, { status: "ok", texts: [bad] }]));
    await run(e3, "coverage", req([{ item_id: a3, score: 75, facts: [FACT] }]), [covResult(a3)], { loadTexts });
    const a4 = item(e3, { excerpt: SERVED });
    grade(e3, a4);
    stamp(e3, { itemId: a4, title: "Synthetic served title", excerpt: SERVED });
    await run(e3, "coverage", req([{ item_id: a4, score: 75, facts: [FACT] }]), [covResult(a4)], { budgetMs: -1 });
    const [r3, r4] = rows(e3);
    assert.deepEqual(verdicts(r3), ["error"]);
    assert.deepEqual(verdicts(r4), ["error"]);
    assert.equal(detailOf(r4).skipped.cap, 1);
    assert.equal(r4.entity, "error");
    // A malformed source passage is not stored, is counted as a bad shape, and the other grades of the batch keep their rows.
    const e5 = newEnv();
    const b5 = [item(e5, { excerpt: SERVED }), item(e5, { excerpt: SERVED })];
    for (const id of b5) grade(e5, id);
    await run(e5, "coverage", req([{ item_id: b5[0], score: 75, sources: [{ url: `https://example.com/${"p".repeat(300)}`, text: "x".repeat(1_600) }] },
      { item_id: b5[1], score: 75, sources: [{ url: "https://example.com/syn/ok", text: "A synthetic passage of enough length." }] }]), b5.map((id) => covResult(id)));
    assert.equal(rows(e5).length, 2);
    assert.ok(JSON.parse(rows(e5)[0].flags_json).includes("bad_shape:1"));
    assert.deepEqual(rows(e5, "grader_texts").map((r) => r.item_id), [b5[1]]);
    // Over 1,500,000 chars of text in one submit: the grades past the budget get no documents and still get rows.
    const e4 = newEnv();
    const ids = [];
    const page = "Synthetic long stored page text. ".repeat(1_900).slice(0, 60_000);
    for (let k = 0; k < 14; k++) {
      const id = item(e4, { excerpt: SERVED });
      grade(e4, id);
      stamp(e4, { itemId: id, title: "Synthetic served title", excerpt: SERVED });
      doc(e4, { itemId: id, body: page });
      doc(e4, { itemId: id, body: page.slice(1) });
      ids.push(id);
    }
    await run(e4, "coverage", req(ids.map((id) => ({ item_id: id, score: 75, facts: [FACT] }))), ids.map((id) => covResult(id)));
    const r5 = rows(e4);
    assert.equal(r5.length, 14);
    const past = r5.filter((r) => detailOf(r).skipped?.docs === 1);
    assert.ok(past.length >= 1, "documents skipped past the budget");
    for (const r of past) assert.ok(detailOf(r).texts.every((t) => t.found_in !== "doc"), "no document past the budget");
    // The served title and excerpt are still searched past the budget.
    for (const r of r5) {
      assert.deepEqual([r.served_text, r.facts_seen, verdicts(r)], [1, 1, ["verified"]], `grade ${r.grade_id}`);
      assert.ok(!JSON.parse(r.flags_json).includes("no_source_text"));
    }
  } finally { w.mock.restore(); }
});

// --- Valve ------------------------------------------------------------------------------------------
test("KC-V1: with shadow and check rows present, the feeds, Today, near-miss, archive, item and brief routes answer the same bytes as with off", async () => {
  const T = COVERED.tickers.find((t) => /^[A-Z]{3,5}$/.test(t) && R.COMPANIES[t]);
  const NOW = Date.parse("2026-06-10T15:10:00.000Z");
  const ago = (m) => new Date(NOW - m * 60_000).toISOString();
  // An app token long enough to turn the portal's session mode on, so Today renders.
  const bearer = { grader: TOKENS.GRADER_TOKEN, app: PORTAL_APP, admin: TOKENS.ADMIN_TOKEN };
  async function scenario(mode) {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, APP_TOKEN: PORTAL_APP, ...(mode ? { GRADE_CHECKS: mode } : {}) };
    const call = async (method, path, body, role = "grader") => {
      const p = [];
      const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method, headers: { authorization: `Bearer ${bearer[role]}`,
        "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil: (x) => p.push(x) });
      const text = await r.text();
      await Promise.all(p);
      return { status: r.status, text };
    };
    const ids = [];
    for (let k = 0; k < 3; k++) {
      ids.push(Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
        state, attempts, excerpt, excerpt_status) VALUES (?, 'syn_src_kcv', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0, ?, 'ok')`)
        .run(100 + k, T, `https://example.com/syn/kcv/${k}`, `Synthetic valve title ${k}`, ago(240), ago(200 - k), ago(200 - k),
          `Synthetic valve excerpt ${k}: crews won orders worth $1.4 million.`).lastInsertRowid));
    }
    const c = await call("POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_kcv", model: "syn-model" });
    const cid = JSON.parse(c.text).claim_id;
    await call("POST", "/v1/grades", { claim_id: cid, run_id: "syn_run_kcv", model: "syn-model", grades: ids.map((id, k) => ({ item_id: id, score: [92, 74, 38][k],
      why: "Synthetic reason with orders worth $1.4 million", read_source: true, confidence: 0.8, flags: ["reason:material"],
      facts: [FACT, { kind: "usd", value: 9, quote: "nothing like this", src: "excerpt" }] })) });
    const out = {};
    for (const p of ["/v1/feed", "/v1/feed?days=7", "/v1/aux/feed", "/v1/near-miss", "/v1/archive", `/v1/item?kind=coverage&id=${ids[0]}`, `/v1/item?kind=coverage&id=${ids[2]}`,
      "/v1/brief", "/v1/stats"]) out[p] = await call("GET", p, undefined, "app");
    // The portal's Today page, under a session.
    const cookie = await sessionCookie(env, NOW);
    const today = await worker.fetch(new Request("https://zenith.example.com/p/today", { headers: { cookie, "user-agent": UA.desktop } }), env, { waitUntil: () => {} });
    // The page's style nonce is random per response; everything else must match.
    out["/p/today"] = { status: today.status, text: (await today.text()).replace(/nonce="[^"]*"/g, 'nonce=""') };
    return { out, checks: env.DB.rows("SELECT COUNT(*) AS n FROM grade_checks")[0].n };
  }
  let n2 = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n2).padStart(12, "0")}`);
  try {
    const off = await scenario("off");
    n2 = 0;
    const shadow = await scenario("shadow");
    assert.equal(off.checks, 0);
    assert.equal(shadow.checks, 3, "check rows are present");
    assert.equal(off.out["/p/today"].status, 200);
    assert.ok(off.out["/p/today"].text.includes("Synthetic valve title 0"), "Today shows the graded cards");
    for (const [p, r] of Object.entries(off.out)) {
      assert.equal(shadow.out[p].status, r.status, p);
      assert.equal(shadow.out[p].text, r.text, p);
    }
  } finally { uuid.mock.restore(); mock.timers.reset(); }
});

// --- Plans and lints --------------------------------------------------------------------------------
test("KC-P1: the checker's reads plan on indexes, never a scan of grades or items", async () => {
  const db = zenithDb();
  const plan = (sql, k) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: k }, () => null)).map((r) => r.detail);
  for (const p of ["coverage", "aux"]) {
    for (const [sql, k] of [[GC.gradesSql(p, 3), 4], [GC.itemsSql(p, 3), 3]]) {
      const lines = plan(sql, k);
      assert.ok(lines.every((l) => !/^SCAN /.test(l)), `${p}\n${lines.join("\n")}`);
    }
  }
  assert.ok(plan(GC.gradesSql("coverage", 3), 4).some((l) => /idx_grades_item|idx_grades_once/.test(l)));
  assert.ok(plan(GC.gradesSql("aux", 3), 4).some((l) => /aux_grades_item|sqlite_autoindex_aux_grades_1/.test(l)));
  // The document read past the text budget reads no body and plans as the loader's own read.
  const { DOCS_SQL } = await import("../worker/src/trust-texts.js");
  assert.notEqual(GC.DOCS_NO_BODY_SQL, DOCS_SQL);
  assert.ok(GC.DOCS_NO_BODY_SQL.includes(", NULL AS body FROM") && !GC.DOCS_NO_BODY_SQL.includes(", body FROM"));
  assert.deepEqual(plan(GC.DOCS_NO_BODY_SQL, 3), plan(DOCS_SQL, 3));
});

const SRC = new URL("../worker/src/", import.meta.url);
test("KC-L1: only the allowed modules name the four tables, and nothing in worker/src updates, deletes or replaces their rows", () => {
  const allowed = new Set(["grade-checks.js", "grounding-tile.js", "item-record.js", "ground-replay.js", "ground-judge.js"]);
  const tables = /\b(grade_checks|grader_texts|replay_checks|ground_submits)\b/;
  for (const f of readdirSync(SRC).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(new URL(f, SRC), "utf8");
    if (!allowed.has(f)) assert.ok(!tables.test(src), f);
    assert.ok(!/\b(UPDATE|DELETE\s+FROM|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE\s+INTO)\s+(grade_checks|grader_texts|replay_checks|ground_submits)\b/i.test(src), f);
    if (f === "item-record.js") assert.ok(!tables.test(src.replace(/const CHECKS_SQL = `[^`]*`;/, "").replace(/const CHECKS_START_SQL = "[^"]*";/, "")), "item-record.js names them only in CHECKS_SQL and CHECKS_START_SQL");
  }
  assert.ok(!tables.test(readFileSync(new URL("replay.js", SRC), "utf8")), "replay.js names none of them");
});

test("KC-L2: no console call in grade-checks.js passes e.message or the error itself", () => {
  const src = readFileSync(new URL("grade-checks.js", SRC), "utf8");
  const calls = [...src.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
  assert.ok(calls.length >= 1);
  for (const args of calls) {
    assert.ok(!/\.message\b/.test(args), args);
    assert.ok(!args.split(",").some((a) => /^\s*(e|e2|err|error)\s*\)?\s*$/.test(a)), args);
  }
  assert.ok(!/console\.(log|error)\b/.test(src), "warn only");
});
