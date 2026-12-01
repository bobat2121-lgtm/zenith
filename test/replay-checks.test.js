// Replay checks (replayChecks() in worker/src/grade-checks.js): the same checks on the grades of a golden replay
// that runs as a grounding arm, one replay_checks row per accepted grade, with every text from the injected
// loader. Synthetic rows only (TST and TS2 with the synthetic sheets of test/helpers/syn-quotes.js, syn_* ids,
// example.com).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { SYN_SOURCES, FIGURE_SENTENCES } from "./helpers/syn-quotes.js";

hookJsonImports();
const GC = await import("../worker/src/grade-checks.js");
const { replayChecks, REPLAY_CHECK_SQL, REPLAY_STORED_SQL } = GC;

const sha = (s) => createHash("sha256").update(s).digest("hex");
const at = (h) => new Date(Date.UTC(2026, 5, 9, h)).toISOString();
const newEnv = (over = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...over });
const ARM = { armed_at: at(1), as_of: at(1), docs_max_id: 7, components: ["facts", "rules", "check"], hold: true, control: false };
const CONTROL = { armed_at: at(1), as_of: at(1), docs_max_id: 7, components: [], hold: false, control: true };
const REPLAY = "syn_replay_rp";
const CLAIM = "syn-claim-rp";

function storedGrade(env, goldenId, over = {}) {
  const g = { replay: REPLAY, ticker: "TST", pass: 1, score: 72, band: "digest", rung: null, why: "Synthetic replay why", flags: '["reason:material"]', graded: at(10), ...over };
  env.DB.db.prepare(`INSERT INTO replay_grades (replay_id, golden_id, ticker, pass, run_id, model, score, band, rung, event_type, flags, why, confidence, read_source, graded_at)
    VALUES (?, ?, ?, ?, 'syn_run_rp', 'syn-model', ?, ?, ?, NULL, ?, ?, 0.8, 1, ?)`)
    .run(g.replay, goldenId, g.ticker, g.pass, g.score, g.band, g.rung, g.flags, g.why, g.graded);
}
const text = (kind, body, seen) => ({ trust: "golden", kind, sha: sha(body), body, segments: [[0, body.length]], seen });
// A stub loader: the texts for each key, a record of each call.
function stub(byKey) {
  const calls = [];
  const fn = async (db, args) => { calls.push(args); return new Map(Object.entries(byKey)); };
  return { fn, calls };
}
const answer = (results) => new Response(JSON.stringify({ accepted: results.length, rejected: [], results, not_yet_graded: [], status: "armed" }), { status: 200 });
const body = (grades, over = {}) => ({ claim_id: CLAIM, run_id: "syn_run_rp", rubric_version: "r-syn", model: "syn-model", grades, ...over });
const result = (itemId, ticker = "TST", over = {}) => ({ item_id: itemId, ticker, score: 72, band: "digest", ...over });
const rows = (env) => env.DB.rows("SELECT * FROM replay_checks ORDER BY id");
const detailOf = (r) => JSON.parse(r.detail_json);
const verdicts = (r) => detailOf(r).facts.filter((f) => f.origin === "grader").map((f) => f.verdict);
const check = (env, args, opts = {}) => replayChecks(env, { replay_id: REPLAY, universe: "u1", arm: ARM, ...args }, { sources: SYN_SOURCES, ...opts });
function spyEnv(env) {
  const seen = [];
  return { seen, env: { ...env, DB: { prepare: (sql) => { seen.push(sql); return env.DB.prepare(sql); }, batch: (s) => env.DB.batch(s) } } };
}

const EXCERPT = "Testco crews won orders worth $1.4 million from the depot network this spring.";
const DOC = "An opening part of the stored golden page about crews and depots.\nA second order worth $2.6 million for the northern plant was signed later.";
// A synthetic sentence with a party (the Example Agency) and a figure ($1.4 million).
const FIGURE_SENTENCE = FIGURE_SENTENCES[0];
const FACT = { kind: "usd", value: 1400000, quote: "crews won orders worth $1.4 million", src: "excerpt" };

test("RP-1: one row per accepted replay grade, read by the primary key, from the latest pass of its golden id and ticker", async () => {
  const env = newEnv();
  storedGrade(env, 11);
  storedGrade(env, 11, { ticker: "TSQ", score: 30, band: "reject", why: "Synthetic second ticker", flags: '["reason:out_of_scope"]' });
  storedGrade(env, 12, { score: 50, band: "borderline" });
  storedGrade(env, 12, { pass: 2, score: 64, band: "borderline" });
  const { fn } = stub({ "11|TST|1": { status: "ok", texts: [text("excerpt", EXCERPT, 1)] } });
  const out = await check(env, { body: body([{ item_id: 11, score: 72 }, { item_id: "11#TSQ", score: 30 }, { item_id: 12, score: 64 }]),
    res: answer([result(11), result("11#TSQ", "TSQ", { score: 30, band: "reject" }), result(12, "TST", { score: 64 })]), loadTexts: fn });
  assert.equal(out.written, 3);
  const got = rows(env).map((r) => [r.replay_id, r.golden_id, r.ticker, r.pass, r.v, r.score]);
  assert.deepEqual(got, [[REPLAY, 11, "TST", 1, 1, 72], [REPLAY, 11, "TSQ", 1, 1, 30], [REPLAY, 12, "TST", 2, 1, 64]]);
  assert.equal(detailOf(rows(env)[0]).rubric, "live", "checked against the bundled live rubric");
  // The same grades again: no new row.
  await check(env, { body: body([{ item_id: 11, score: 72 }]), res: answer([result(11)]), loadTexts: fn });
  assert.equal(rows(env).length, 3);
  const plan = env.DB.rows(`EXPLAIN QUERY PLAN ${REPLAY_STORED_SQL}`, REPLAY, 11, "TST").map((r) => r.detail).join(" | ");
  assert.match(plan, /SEARCH replay_grades USING INDEX sqlite_autoindex_replay_grades_1 \(replay_id=\? AND golden_id=\? AND ticker=\?\)/);
  assert.doesNotMatch(plan, /SCAN/);
});

test("RP-2: golden texts only: no items or golden_items row is read, and an item that shares the golden id never verifies a quote", async () => {
  const base = newEnv();
  const { seen, env } = spyEnv(base);
  // A live item whose id equals the golden id and whose text holds the quote.
  base.DB.db.prepare(`INSERT INTO items (id, nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, skip_reason,
      attempts, role, affects, excerpt, excerpt_status) VALUES (21, 9021, 'syn_src_rp', 'TST', 'https://example.com/syn/rp/21', 'Synthetic live title', ?, NULL, ?, 1, ?,
      'pending', NULL, 0, NULL, NULL, ?, 'ok')`).run(at(1), at(1), at(1), EXCERPT);
  base.DB.db.prepare(`INSERT INTO golden_items (id, code, class, basis, ticker, source_key, title, first_seen, first_seen_rule, excerpt, excerpt_status, expect, added_at)
    VALUES (21, 'SYNRP21', 'anchor', 'rule', 'TST', 'syn_src_rp_gold', 'Synthetic golden title', ?, 'real', ?, 'ok', '{}', ?)`).run(at(1), EXCERPT, at(1));
  storedGrade(base, 21);
  const { fn } = stub({ "21|TST|1": { status: "none", texts: [] } });
  await check(env, { body: body([{ item_id: 21, score: 72, facts: [FACT] }]), res: answer([result(21)]), loadTexts: fn });
  const [r] = rows(base);
  assert.deepEqual(verdicts(r), ["no_text"], "no text from the loader: the quote is never verified");
  assert.deepEqual([r.facts_ok, r.facts_seen, r.entity], [0, 0, "no_text"]);
  assert.ok(seen.length > 0);
  for (const sql of seen) {
    assert.ok(sql === REPLAY_STORED_SQL || sql === REPLAY_CHECK_SQL, "only the stored-row read and the INSERT");
    assert.doesNotMatch(sql, /\b(golden_)?items\b/);
  }
});

test("RP-3: called with no arm it prepares no statement and writes nothing; a refused answer writes nothing", async () => {
  const base = newEnv();
  storedGrade(base, 31);
  const { seen, env } = spyEnv(base);
  const { fn, calls } = stub({});
  for (const arm of [null, undefined, "facts", []]) {
    const out = await replayChecks(env, { replay_id: REPLAY, universe: "u1", arm, body: body([{ item_id: 31, score: 72 }]), res: answer([result(31)]), loadTexts: fn });
    assert.equal(out.written, 0);
  }
  await replayChecks(env, { replay_id: REPLAY, universe: "u1", arm: ARM, body: body([{ item_id: 31, score: 72 }]),
    res: new Response(JSON.stringify({ error: "no replay is armed" }), { status: 409 }), loadTexts: fn });
  assert.deepEqual([seen.length, calls.length, rows(base).length], [0, 0, 0]);
  // A control arm records its row (with nothing asked).
  await replayChecks(env, { replay_id: REPLAY, universe: "u1", arm: CONTROL, body: body([{ item_id: 31, score: 72 }]), res: answer([result(31)]), loadTexts: fn });
  assert.equal(rows(base).length, 1);
  assert.deepEqual(detailOf(rows(base)[0]).ask, { facts: 0, rules: 0, check: null });
});

test("RP-4: the passed replay id is written with no replay armed; 26 parameters; mag_set from the matched raw; the seen columns", async () => {
  const env = newEnv();
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM replays")[0].n, 0, "no replay at all");
  storedGrade(env, 41, { why: "Orders worth $1.4 million and $2.6 million" });
  storedGrade(env, 42, { why: "Synthetic why, nothing to count" });
  const { fn } = stub({
    "41|TST|1": { status: "ok", texts: [text("title", "Synthetic golden title for Testco", 1), text("excerpt", EXCERPT, 1), text("doc", DOC, 0)] },
    "42|TST|1": { status: "ok", texts: [text("excerpt", EXCERPT, 1)] },
  });
  const grades = [
    { item_id: 41, score: 72, magnitude_pct: 12, facts: [
      FACT,
      { kind: "usd", value: 2600000, quote: "second order worth $2.6 million for the northern plant", src: "more" },
      { kind: "usd", value: 9900000, quote: "orders worth $9.9 million never written", src: "excerpt" },
      { kind: "pct", value: 12, quote: "sales up 12% in the field", src: "page" },
    ] },
    // The same golden id twice for one result: the raw is ambiguous.
    { item_id: 42, score: 72, magnitude_usd: 1400000 },
    { item_id: 42, score: 70, magnitude_usd: 1400000 },
  ];
  await check(env, { body: body(grades), res: answer([result(41), result(42)]), loadTexts: fn });
  const [a, b] = rows(env);
  assert.equal(a.replay_id, REPLAY);
  assert.equal(a.universe_id, "u1");
  assert.deepEqual(verdicts(a), ["verified", "verified_unseen", "not_found", "not_found"]);
  assert.deepEqual([a.facts, a.facts_ok, a.facts_bad, a.facts_offpage, a.facts_seen, a.facts_none], [4, 2, 2, 3, 1, 1]);
  assert.deepEqual([a.figures, a.figures_ok, a.figures_seen, a.mag_set, a.sent_facts], [3, 2, 1, 1, 1]);
  assert.equal(detailOf(a).facts.find((f) => f.origin === "grader").trust, "golden");
  assert.deepEqual([b.mag_set, b.sent_facts], [0, 0], "an ambiguous raw gives mag_set 0");
  const max = (sql) => Math.max(...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  assert.equal(max(REPLAY_CHECK_SQL), 26);
  assert.equal(max(REPLAY_STORED_SQL), 3);
  for (const sql of [REPLAY_CHECK_SQL, REPLAY_STORED_SQL]) assert.doesNotMatch(sql, /\b(LIKE|GLOB)\b/i);
});

test("RP-5: the loader is called once with the replay grades' keys; ok, over_budget and a missing key; the row's universe is the one passed", async () => {
  const base = newEnv();
  const { seen, env } = spyEnv(base);
  storedGrade(base, 51, { why: "Orders worth $1.4 million", graded: at(10) });
  storedGrade(base, 52, { why: "Orders worth $1.4 million", graded: at(11) });
  storedGrade(base, 53, { why: "Orders worth $1.4 million", graded: at(12), pass: 2 });
  const { fn, calls } = stub({ "51|TST|1": { status: "ok", texts: [text("excerpt", EXCERPT, 1)] }, "52|TST|1": { status: "over_budget", texts: [] } });
  await replayChecks(env, { replay_id: REPLAY, universe: "u-syn", arm: ARM, loadTexts: fn,
    body: body([{ item_id: 51, score: 72, facts: [FACT] }, { item_id: 52, score: 72, facts: [FACT] }, { item_id: 53, score: 72, facts: [FACT] }]),
    res: answer([result(51), result(52), result(53)]) }, { sources: SYN_SOURCES });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { replay_id: REPLAY, universe: "u-syn", docs_max_id: 7, maxChars: 1500000, grades: [
    { key: "51|TST|1", golden_id: 51, graded_at: at(10), claim_id: CLAIM },
    { key: "52|TST|1", golden_id: 52, graded_at: at(11), claim_id: CLAIM },
    { key: "53|TST|2", golden_id: 53, graded_at: at(12), claim_id: CLAIM },
  ] });
  for (const g of calls[0].grades) assert.deepEqual(Object.keys(g), ["key", "golden_id", "graded_at", "claim_id"]);
  const [a, b, c] = rows(base);
  assert.deepEqual(verdicts(a), ["verified"]);
  assert.ok(!verdicts(b).includes("verified") && !verdicts(c).includes("verified"));
  assert.deepEqual([detailOf(a).status, detailOf(b).status, detailOf(c).status], ["ok", "over_budget", "none"]);
  assert.deepEqual(rows(base).map((r) => r.universe_id), ["u-syn", "u-syn", "u-syn"]);
  assert.ok(!seen.some((sql) => /\bgolden_items\b/.test(sql)), "no golden_items statement");
});

test("RP-7: the ask is the arm's, never the live switches; golden texts stand for the Worker's own in the entity and relation checks", async () => {
  const OFF = { FACTS_ASK: "off", RULES_ASK: "off", GROUND_CHECK: "off" };
  const ON = { FACTS_ASK: "on", RULES_ASK: "on", GROUND_CHECK: "on", GROUND_HOLD: "on" };
  const flagsOf = (r) => JSON.parse(r.flags_json);
  // A treated arm with every live switch off: the arm's components set the ask and raise its flags.
  const env = newEnv(OFF);
  storedGrade(env, 71, { why: "Orders worth $1.4 million" });
  storedGrade(env, 72, { why: "Synthetic why, nothing to count" });
  const { fn } = stub({
    "71|TST|1": { status: "ok", texts: [text("title", "Synthetic golden title for Testco Robotics", 1), text("excerpt", FIGURE_SENTENCE, 1)] },
    "72|TST|1": { status: "ok", texts: [text("excerpt", "Crews won orders from the depot network this spring.", 1)] },
  });
  const grades = [
    { item_id: 71, score: 72, why: "Orders worth $1.4 million", relations: [{ name: "Example Agency" }, { name: "Nowhere Partners" }] },
    { item_id: 72, score: 72, why: "Synthetic why, nothing to count" },
  ];
  await check(env, { body: body(grades), res: answer([result(71), result(72)]), loadTexts: fn });
  const [a, b] = rows(env);
  assert.deepEqual(detailOf(a).ask, { facts: 1, rules: 1, check: "hold" });
  assert.ok(flagsOf(a).includes("facts_missing"), "a figure and no facts on a facts arm");
  assert.ok(flagsOf(a).includes("rules_missing"), "a scored grade with no cited rule on a rules arm");
  // Entity: the golden title names the synthetic company; a golden excerpt without it is absent.
  assert.equal(a.entity, "named");
  assert.deepEqual(detailOf(a).entity, { verdict: "named", where: "shown" });
  assert.equal(b.entity, "absent");
  assert.ok(flagsOf(b).includes("entity_absent"));
  // Relation parties are searched in the golden texts.
  const parties = detailOf(a).facts.filter((f) => f.origin === "relation").map((f) => [f.value, f.verdict]);
  assert.deepEqual(parties, [["Example Agency", "verified"], ["Nowhere Partners", "not_found"]]);

  // A note arm (hold false) and a control arm with every live switch on.
  for (const [arm, ask] of [
    [{ ...ARM, components: ["check"], hold: false }, { facts: 0, rules: 0, check: "note" }],
    [CONTROL, { facts: 0, rules: 0, check: null }],
  ]) {
    const e = newEnv(ON);
    storedGrade(e, 73, { why: "Orders worth $1.4 million" });
    await replayChecks(e, { replay_id: REPLAY, universe: "u1", arm, body: body([{ item_id: 73, score: 72, why: "Orders worth $1.4 million" }]),
      res: answer([result(73)]), loadTexts: stub({ "73|TST|1": { status: "ok", texts: [text("excerpt", FIGURE_SENTENCE, 1)] } }).fn }, { sources: SYN_SOURCES });
    const [r] = rows(e);
    assert.deepEqual(detailOf(r).ask, ask);
    assert.ok(!flagsOf(r).includes("facts_missing") && !flagsOf(r).includes("rules_missing"), "no facts or rules asked by this arm");
  }
});

test("RP-6: when the write batch fails the rows are still written one by one", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const env = newEnv();
    storedGrade(env, 62, { why: "Orders worth $1.4 million" });
    const real = env.DB;
    let calls = 0;
    const flaky = { prepare: (sql) => real.prepare(sql), batch: async (stmts) => { if (++calls >= 2) throw new Error("syn batch down"); return real.batch(stmts); } };
    const out = await check({ ...env, DB: flaky }, { body: body([{ item_id: 62, score: 72, facts: [FACT] }]), res: answer([result(62)]),
      loadTexts: async () => { throw new Error("syn loader down"); } });
    assert.equal(out.written, 1);
    assert.equal(rows(env).length, 1, "the one-by-one fallback wrote the row");
    assert.ok(calls >= 2, "the write batch was tried and failed");
    for (const call of warn.mock.calls) assert.ok(call.arguments.every((x) => typeof x === "string"), "a fixed tag and an error name only");
  } finally { warn.mock.restore(); }
});

test("RP-6: fail-open: a loader that throws, a store that fails and an unreadable answer never throw", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const env = newEnv();
    storedGrade(env, 61, { why: "Orders worth $1.4 million" });
    const out = await check(env, { body: body([{ item_id: 61, score: 72, facts: [FACT] }]), res: answer([result(61)]),
      loadTexts: async () => { throw new Error("syn loader down"); } });
    assert.equal(out.written, 1);
    const [r] = rows(env);
    assert.deepEqual([detailOf(r).status, verdicts(r)[0]], ["unavailable", "no_text"]);
    const broken = { ...env, DB: { prepare: () => { throw new Error("syn store down"); }, batch: async () => { throw new Error("syn store down"); } } };
    assert.deepEqual(await check(broken, { body: body([{ item_id: 61 }]), res: answer([result(61)]), loadTexts: stub({}).fn }), { written: 0, grades: [] });
    assert.deepEqual(await check(env, { body: body([{ item_id: 61 }]), res: new Response("not json", { status: 200 }), loadTexts: stub({}).fn }), { written: 0, grades: [] });
    for (const call of warn.mock.calls) assert.ok(call.arguments.every((x) => typeof x === "string"), "a fixed tag and an error name only");
  } finally { warn.mock.restore(); }
});
