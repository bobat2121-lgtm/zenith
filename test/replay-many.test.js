// Evaluation redesign step 3 (synthetic fixtures only): many tests at once (replay.js REPLAY_MANY, migration 0054).
// MN-1 two tests armed at once both finish; MN-2 editing the golden set mid-test does not change that test's
// verdict; MN-3 no run receives items from two rubric versions; MN-4 retention never deletes a test a kept test
// points to; MN-5 two reds in a row on one change; MN-6 a submit finds its test by claim id; MN-7 fingerprints;
// MN-8 pacing settings; MN-9 the golden set (GOLDEN_MAX, frozen only by a test armed before copies, documents);
// MN-10 the stratified sample; MN-11 before 0054 and with REPLAY_MANY=off every rule is today's; MN-12 abort
// names its test; MN-13 the grounding reads take the test's item copy.
// Tickers are picked from the bundled covered list at run time; titles, sources and URLs are synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, FakeD1, TOKENS, request } from "./helpers/worker-env.js";
import { loadWorker } from "./helpers/worker.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const RP = await import("../worker/src/replay.js");
const MR = await import("../worker/src/more-route.js");
const TT = await import("../worker/src/trust-texts.js");
const GR = await import("../worker/src/ground-replay.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const newEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, ...extra });
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const DAYMS = 86_400_000;

// A worker with a synthetic candidate bundled (rubric/candidate/ as build-rubric.mjs would emit it).
const CAND = "r-0000000c0ffe";
const cworker = await loadWorker({ patch: (f, code) => (f === "rubric.generated.js" ? code
  .replace("export const CANDIDATE_VERSION = null;", `export const CANDIDATE_VERSION = ${JSON.stringify(CAND)};`)
  .replace("export const CANDIDATE_FLOORS = null;", "export const CANDIDATE_FLOORS = {};")
  .replace("export const CANDIDATE_INDUSTRY = null;", "export const CANDIDATE_INDUSTRY = {};")
  .replace("export const CANDIDATE_SCOPE = null;", 'export const CANDIDATE_SCOPE = {"scope":"full","tickers":[]};') : code) });

let gid = 0;
function addGolden(env, over = {}) {
  const n = ++gid;
  const g = { code: `MN${n}`, class: "anchor", basis: "rule", ticker: T, title: `Synthetic golden item ${n}`, excerpt: "Synthetic excerpt text.", expect: { [T]: [40, 60] }, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, ?, ?, ?, 'syn_src', NULL, NULL, ?, ?, '2026-01-05T00:00:00Z',
      '2026-01-05T01:00:00Z', 'published_plus_1h', ?, 'ok', NULL, ?, NULL, 'a synthetic note', 1, ?)`)
    .run(g.code, g.class, g.basis, g.ticker, g.title, `https://example.com/g/${n}`, g.excerpt, JSON.stringify(g.expect), iso()).lastInsertRowid);
}
const run = (env, id) => env.DB.db.prepare("INSERT OR REPLACE INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES (?, ?, ?, 0, 0)").run(id, iso(), iso());
const arm = (env, body = {}, w = worker) => request(w, env, "POST", "/v1/admin/replay", { body: { action: "arm", kind: "baseline", ...body } });
const claim = async (env, runId, body = {}, w = worker) => (await request(w, env, "POST", "/v1/replay/claim", { role: "grader",
  body: { limit: 20, run_id: runId, local: { live: R.RUBRIC_VERSION, candidate: CAND }, ...body } })).body;
const gr = (item_id, score, flags = ["reason:material"]) => ({ item_id, score, why: "w", read_source: true, confidence: 0.7, flags });
const submit = (env, c, grades, runId, over = {}, w = worker) => request(w, env, "POST", "/v1/replay/grades", { role: "grader",
  body: { claim_id: c.claim_id, run_id: runId, rubric_version: c.rubric_version, model: "syn-model", grades, ...over } });
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const n = (env, sql, ...a) => env.DB.rows(sql, ...a)[0].n;
const GOOD = (over = {}) => ({ code: "MN-G1", class: "anchor", basis: "rule", ticker: T, source_key: "syn_src", title: "Synthetic Co wins a synthetic order",
  first_seen: "2026-01-05T01:00:00Z", published: "2026-01-05T00:00:00Z", first_seen_rule: "published_plus_1h", excerpt: "Synthetic text.", expect: { [T]: [40, 60] }, ...over });
const golden = (env, body) => request(worker, env, "POST", "/v1/admin/golden", { body });
// A database built from every migration file except those matching `skip`.
function dbWithout(skip) {
  const d = new FakeD1();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !skip.test(f)).sort()) d.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  return d;
}

test("MN-1: two tests armed at once both finish, each on its own rubric version", async () => {
  const env = newEnv();
  const ids = [addGolden(env), addGolden(env)];
  const a = (await arm(env, {}, cworker)).body;
  const b = (await arm(env, { kind: "candidate" }, cworker)).body;
  assert.equal(a.ok && b.ok, true, JSON.stringify([a, b]));
  assert.deepEqual(rows(env, "SELECT id, rubric_version, copied FROM replays WHERE status = 'armed' ORDER BY armed_at, id"),
    [{ id: a.replay_id, rubric_version: R.RUBRIC_VERSION, copied: 1 }, { id: b.replay_id, rubric_version: CAND, copied: 1 }]);
  assert.equal(n(env, "SELECT COUNT(*) AS n FROM replay_items"), 4, "each test copied both items");
  run(env, "syn_run_a");
  const ca = await claim(env, "syn_run_a", {}, cworker);
  assert.deepEqual([ca.replay_id, ca.rubric_version, ca.items.length], [a.replay_id, R.RUBRIC_VERSION, 2], "the older test first");
  assert.equal((await submit(env, ca, ids.map((id) => gr(id, 50)), "syn_run_a", {}, cworker)).body.status, "done");
  assert.equal((await claim(env, "syn_run_a", {}, cworker)).reason, "run_bound", "the run is bound to the first test's version");
  run(env, "syn_run_b");
  const cb = await claim(env, "syn_run_b", {}, cworker);
  assert.deepEqual([cb.replay_id, cb.rubric_version, cb.items.length], [b.replay_id, CAND, 2]);
  assert.equal((await submit(env, cb, ids.map((id) => gr(id, 55)), "syn_run_b", {}, cworker)).body.status, "passed");
  assert.deepEqual(rows(env, "SELECT status, n_graded FROM replays ORDER BY armed_at, id"), [{ status: "done", n_graded: 2 }, { status: "passed", n_graded: 2 }]);
  assert.deepEqual(rows(env, "SELECT run_id, rubric_version FROM replay_run_versions ORDER BY run_id"),
    [{ run_id: "syn_run_a", rubric_version: R.RUBRIC_VERSION }, { run_id: "syn_run_b", rubric_version: CAND }]);
});

test("MN-2: editing the golden set mid-test changes neither what the test serves nor its verdict", async () => {
  const play = async (edit) => {
    const env = newEnv();
    const ok = await golden(env, { items: [GOOD(), GOOD({ code: "MN-G2", class: "guard", expect: { [T]: [0, 39] } })] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await arm(env)).status, 200);
    if (edit) {
      const e = await golden(env, { items: [GOOD({ title: "Synthetic Co loses a synthetic order", excerpt: "Edited text.", expect: { [T]: [0, 10] }, class: "guard" })], replace: true });
      assert.equal(e.status, 200, `not frozen while a copied test runs: ${JSON.stringify(e.body)}`);
      assert.deepEqual(rows(env, "SELECT code, active, title FROM golden_items ORDER BY code"),
        [{ code: "MN-G1", active: 1, title: "Synthetic Co loses a synthetic order" }, { code: "MN-G2", active: 0, title: "Synthetic Co wins a synthetic order" }]);
    }
    run(env, "syn_run_e");
    const c = await claim(env, "syn_run_e");
    const byCode = new Map(rows(env, "SELECT id, code FROM golden_items").map((r) => [r.code, r.id]));
    const r = (await submit(env, c, [gr(byCode.get("MN-G1"), 50), gr(byCode.get("MN-G2"), 20)], "syn_run_e")).body;
    const s = JSON.parse(rows(env, "SELECT summary FROM replays")[0].summary);
    return { items: c.items.map((i) => [i.title, i.excerpt]), status: r.status, summary: { verdict: s.verdict, misses: s.misses, by_class: s.by_class, hit_pairs: s.hit_pairs } };
  };
  const control = await play(false);
  const edited = await play(true);
  assert.deepEqual(edited, control, "the served items and the verdict come from the copy taken at arm");
  assert.deepEqual(control.items, [["Synthetic Co wins a synthetic order", "Synthetic text."], ["Synthetic Co wins a synthetic order", "Synthetic text."]]);
  assert.deepEqual(control.summary.misses, []);
});

test("MN-3: a run never receives items from two rubric versions, even with items left on another test", async () => {
  const env = newEnv({ REPLAY_BATCH: "1" });
  for (let i = 0; i < 3; i++) addGolden(env);
  await arm(env, {}, cworker);
  await arm(env, { kind: "candidate" }, cworker);
  run(env, "syn_run_one");
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const c = await claim(env, "syn_run_one", {}, cworker);
    if (c.items?.length) seen.push(c.rubric_version);
    else seen.push(c.reason);
  }
  assert.deepEqual(seen, [R.RUBRIC_VERSION, R.RUBRIC_VERSION, R.RUBRIC_VERSION], "three claims of one each, all on the first version");
  assert.equal((await claim(env, "syn_run_one", {}, cworker)).reason, "run_claims", "the run's three claims are used");
  // A fresh run whose first claim finds the older test fully leased takes the newer one, and stays on it.
  run(env, "syn_run_two");
  const c2 = await claim(env, "syn_run_two", {}, cworker);
  assert.equal(c2.rubric_version, CAND);
  assert.equal(rows(env, "SELECT rubric_version FROM replay_run_versions WHERE run_id = 'syn_run_two'")[0].rubric_version, CAND);
  // A run bound to a version with only leased rows left gets nothing, never the other version's rows.
  run(env, "syn_run_three");
  env.DB.db.prepare("INSERT INTO replay_run_versions (run_id, rubric_version, replay_id, at) VALUES ('syn_run_three', ?, 'x', ?)").run(R.RUBRIC_VERSION, iso());
  assert.equal((await claim(env, "syn_run_three", {}, cworker)).reason, "nothing_claimable");
});

test("MN-4: retention keeps by kind and age and never deletes a test a kept test points to", async () => {
  const day = (d) => new Date(Date.now() - d * DAYMS).toISOString();
  const R0 = (id, over = {}) => ({ id, kind: "candidate", status: "failed", purpose: null, keep: 0, reference_id: null, pair_id: null, armed_at: day(400), finished_at: day(400), ...over });
  const list = [
    R0("old-aborted", { status: "aborted", finished_at: day(20) }),
    R0("fresh-aborted", { status: "aborted", finished_at: day(5) }),
    R0("old-base", { kind: "baseline", status: "done" }),
    R0("old-chain", { kind: "baseline", status: "done" }),
    R0("old-pair", {}),
    R0("recent", { armed_at: day(3), finished_at: day(2), reference_id: "old-base", pair_id: "old-pair" }),
    R0("mid-base", { kind: "baseline", status: "done", finished_at: day(80), reference_id: "old-chain" }),
    R0("old-noise-a", { purpose: "noise", status: "done", finished_at: day(300) }),
    R0("old-noise-b", { purpose: "noise", status: "done", finished_at: day(250) }),
    R0("pinned", { keep: 1 }),
    R0("armed-old", { status: "armed", finished_at: null }),
    R0("old-cand", {}),
    R0("ground-ref", {}),
    R0("ground-arm", { armed_at: day(1), finished_at: day(1) }),
  ];
  const gone = RP.retentionPick(list, [{ replay_id: "ground-arm", reference_id: "ground-ref", series_of: null }], { now: Date.now() });
  assert.deepEqual(gone.sort(), ["old-aborted", "old-cand", "old-noise-a"].sort(),
    "kept: fresh, the base, pair and chain of kept tests, the last noise run, pinned, armed and a grounding arm's reference");
  assert.deepEqual(RP.retentionPick(list, [], { now: Date.now(), protect: ["old-cand"] }).includes("old-cand"), false, "the new test's base is protected");
  assert.equal(RP.retentionPick(Array.from({ length: 30 }, (_, i) => R0(`c${i}`)), [], {}).length, RP.RETAIN_DELETE_MAX, "a bounded number per arm");
  // Through the arm route: rows of the deleted tests go, the kept ones stay.
  const env = newEnv();
  const g = addGolden(env);
  const ins = env.DB.db.prepare(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, finished_at, n_items, reference_id, pair_id, copied)
    VALUES (?, 'r-x', 'r-x', ?, 'full', ?, ?, ?, 1, ?, ?, 1)`);
  ins.run("rp-old-aborted", "baseline", "aborted", day(30), day(30), null, null);
  ins.run("rp-old-base", "baseline", "done", day(200), day(200), null, null);
  ins.run("rp-recent", "candidate", "failed", day(2), day(2), "rp-old-base", null);
  for (const id of ["rp-old-aborted", "rp-old-base", "rp-recent"]) {
    env.DB.db.prepare("INSERT INTO replay_queue (replay_id, golden_id) VALUES (?, ?)").run(id, g);
    env.DB.db.prepare("INSERT INTO replay_grades (replay_id, golden_id, ticker, band, graded_at) VALUES (?, ?, ?, 'reject', ?)").run(id, g, T, day(2));
    env.DB.db.prepare(`INSERT INTO replay_items (replay_id, golden_id, universe_id, code, class, basis, ticker, source_key, title, first_seen, first_seen_rule, expect, copied_at)
      VALUES (?, ?, 'u1', 'c', 'anchor', 'rule', ?, 's', 't', 'f', 'real', '{}', ?)`).run(id, g, T, day(2));
    env.DB.db.prepare("INSERT INTO replay_grade_prints (replay_id, golden_id, ticker, pass, fingerprint) VALUES (?, ?, ?, 1, '0123456789abcdef')").run(id, g, T);
  }
  const r = (await arm(env)).body;
  assert.deepEqual(r.deleted, ["rp-old-aborted"]);
  assert.equal(r.reference_id, "rp-old-base", "the newest done baseline is the auto reference (and is kept as one)");
  for (const t of ["replays", "replay_queue", "replay_grades", "replay_items", "replay_grade_prints"]) {
    const col = t === "replays" ? "id" : "replay_id";
    assert.equal(n(env, `SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = 'rp-old-aborted'`), 0, t);
    assert.equal(n(env, `SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = 'rp-old-base'`), 1, `${t}: the base of a kept test stays`);
  }
});

test("MN-5: two reds in a row on one change ask for the owner's review; owner_reviewed allows one more try", async () => {
  const env = newEnv();
  addGolden(env);
  const fail = (id) => env.DB.db.prepare("UPDATE replays SET status = 'failed', finished_at = ? WHERE id = ?").run(iso(), id);
  const first = (await arm(env, { kind: "candidate", change: "syn-change" }, cworker)).body;
  assert.deepEqual([first.iteration, first.change], [1, "syn-change"]);
  fail(first.replay_id);
  const second = (await arm(env, { kind: "candidate", change: "syn-change" }, cworker)).body;
  assert.equal(second.iteration, 2);
  fail(second.replay_id);
  const third = await arm(env, { kind: "candidate", change: "syn-change" }, cworker);
  assert.equal(third.status, 400);
  assert.match(third.body.error, /^owner_review: the last 2 candidate replays of change syn-change both failed/);
  const other = (await arm(env, { kind: "candidate", change: "syn-other" }, cworker)).body;
  assert.equal(other.iteration, 1, "another change is not held");
  const reviewed = (await arm(env, { kind: "candidate", change: "syn-change", owner_reviewed: true }, cworker)).body;
  assert.equal(reviewed.iteration, 3);
  const audit = JSON.parse(rows(env, "SELECT after_json FROM audit_log WHERE target_id = 'replay_arm' ORDER BY id DESC LIMIT 1")[0].after_json);
  assert.equal(audit.owner_reviewed, true);
  // A pass between reds resets the run of reds; the default change is the candidate's version.
  env.DB.db.prepare("UPDATE replays SET status = 'passed' WHERE id = ?").run(reviewed.replay_id);
  assert.equal((await arm(env, { kind: "candidate", change: "syn-change" }, cworker)).status, 200);
  assert.equal((await arm(env, { kind: "candidate" }, cworker)).body.change, CAND);
});

test("MN-6: a submit finds its test by claim id; a claim of a finished test answers 409 while another test runs", async () => {
  const env = newEnv();
  const id = addGolden(env);
  await arm(env, {}, cworker);
  await arm(env, { kind: "candidate" }, cworker);
  run(env, "syn_run_a");
  run(env, "syn_run_b");
  const ca = await claim(env, "syn_run_a", {}, cworker);
  const cb = await claim(env, "syn_run_b", {}, cworker);
  assert.notEqual(ca.replay_id, cb.replay_id);
  const wrong = await submit(env, ca, [gr(id, 50)], "syn_run_a", { rubric_version: cb.rubric_version }, cworker);
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /is not the armed replay's/);
  assert.equal((await submit(env, ca, [gr(id, 50)], "syn_run_a", {}, cworker)).body.status, "done", "the older test, while the newer one is armed");
  const late = await submit(env, ca, [gr(id, 50)], "syn_run_a", {}, cworker);
  assert.equal(late.status, 409);
  assert.match(late.body.error, /the replay of claim .* is no longer armed/);
  assert.equal((await submit(env, cb, [gr(id, 50)], "syn_run_b", {}, cworker)).body.accepted, 1);
  const none = await submit(env, ca, [gr(id, 50)], "syn_run_a", {}, cworker);
  assert.deepEqual([none.status, none.body.error], [409, "no replay is armed"], "today's answer once none is armed");
});

test("MN-7: each test grade records its fingerprint: GRADER.md steps, CLI, model and live-news-first", async () => {
  const env = newEnv();
  const ids = [addGolden(env), addGolden(env)];
  await arm(env);
  run(env, "syn_run_fp");
  const c = await claim(env, "syn_run_fp", { limit: 1 });
  const sent = { steps: "0123456789abcdef", cli: "fedcba9876543210" };
  assert.equal((await submit(env, c, [gr(c.items[0].item_id, 50)], "syn_run_fp", { fingerprint: sent })).body.accepted, 1);
  const want = await RP.fingerprintOf(sent, "syn-model", 0);
  assert.match(want.fingerprint, /^[0-9a-f]{16}$/);
  assert.deepEqual(rows(env, "SELECT golden_id, fingerprint FROM replay_grade_prints"), [{ golden_id: c.items[0].item_id, fingerprint: want.fingerprint }]);
  assert.deepEqual(rows(env, "SELECT steps, cli, model, live_first FROM replay_prints"), [{ steps: sent.steps, cli: sent.cli, model: "syn-model", live_first: 0 }]);
  // An older CLI (no parts) or malformed parts: recorded with null parts, under another fingerprint.
  const c2 = await claim(env, "syn_run_fp", { limit: 1 });
  assert.equal((await submit(env, c2, [gr(c2.items[0].item_id, 50)], "syn_run_fp", { fingerprint: { steps: "NOT-HEX", cli: 7 } })).body.accepted, 1);
  const other = await RP.fingerprintOf({}, "syn-model", 0);
  assert.notEqual(other.fingerprint, want.fingerprint);
  assert.deepEqual(rows(env, "SELECT fingerprint, steps, cli FROM replay_prints ORDER BY first_at, fingerprint").map((r) => r.fingerprint).sort(), [want.fingerprint, other.fingerprint].sort());
  assert.ok(ids.length);
  // The admin detail lists each fingerprint with its parts and grade count.
  const detail = (await request(worker, env, "GET", "/v1/replay?detail=1", { role: "admin" })).body.detail;
  assert.deepEqual(detail.fingerprints.map((f) => [f.fingerprint, f.n]).sort(), [[want.fingerprint, 1], [other.fingerprint, 1]].sort());
  // Each part moves the fingerprint.
  const base = (await RP.fingerprintOf(sent, "m", 1)).fingerprint;
  for (const v of [await RP.fingerprintOf({ ...sent, steps: "1123456789abcdef" }, "m", 1), await RP.fingerprintOf({ ...sent, cli: "0edcba9876543210" }, "m", 1),
    await RP.fingerprintOf(sent, "m2", 1), await RP.fingerprintOf(sent, "m", 0)]) assert.notEqual(v.fingerprint, base);
});

test("MN-8: pacing is settings: batch 20, today's 20 a day and 100 a week until one run is measured, 3 claims and 25 minutes a run, each overridable", async () => {
  const env = newEnv();
  for (let i = 0; i < 25; i++) addGolden(env);
  const DEFAULTS = { daily: 20, weekly: 100, batch: 20, run_claims: 3, box_minutes: 25 };
  assert.deepEqual((await request(worker, env, "GET", "/v1/replay", { role: "app" })).body.caps, DEFAULTS, "the ceilings stay today's until raised by secret");
  assert.deepEqual([RP.REPLAY_DAILY, RP.REPLAY_WEEKLY, RP.REPLAY_DAILY_PLANNED, RP.REPLAY_WEEKLY_PLANNED], [20, 100, 400, 2800]);
  await arm(env);
  run(env, "syn_run_p");
  const c = await claim(env, "syn_run_p", { limit: 50 });
  assert.equal(c.items.length, 20, "a claim of at most 20");
  assert.equal(c.remaining, 5);
  assert.equal("pacing" in c, false, "every setting at its default: no pacing key (today's bytes)");
  run(env, "syn_run_p2");
  assert.equal((await claim(env, "syn_run_p2")).reason, "daily_cap", "one measured batch of 20, then today's daily ceiling");
  // Raising the ceilings to the planned values is an explicit secret change.
  const raised = newEnv({ REPLAY_DAILY: String(RP.REPLAY_DAILY_PLANNED), REPLAY_WEEKLY: String(RP.REPLAY_WEEKLY_PLANNED) });
  for (let i = 0; i < 45; i++) addGolden(raised);
  await arm(raised);
  for (const id of ["syn_run_r1", "syn_run_r2"]) {
    run(raised, id);
    const r = await claim(raised, id);
    assert.equal(r.items.length, 20, `${id}: a full batch under the raised ceiling`);
    assert.equal("pacing" in r, false, "run claims and box at their defaults: no pacing key");
  }
  const env2 = newEnv({ REPLAY_BATCH: "4", REPLAY_RUN_CLAIMS: "1", REPLAY_DAILY: "900", REPLAY_WEEKLY: "5000", REPLAY_BOX_MINUTES: "40" });
  for (let i = 0; i < 6; i++) addGolden(env2);
  assert.deepEqual((await request(worker, env2, "GET", "/v1/replay", { role: "app" })).body.caps, { daily: 900, weekly: 5000, batch: 4, run_claims: 1, box_minutes: 40 });
  await arm(env2);
  run(env2, "syn_run_q");
  const q = await claim(env2, "syn_run_q");
  assert.equal(q.items.length, 4);
  assert.deepEqual(q.pacing, { run_claims: 1, box_minutes: 40 }, "a raised or lowered run setting is sent, so the CLI's guard follows it");
  assert.deepEqual(Object.keys(q).slice(-2), ["remaining", "pacing"], "pacing last");
  assert.equal((await claim(env2, "syn_run_q")).reason, "run_claims", "REPLAY_RUN_CLAIMS=1");
  const env3 = newEnv({ REPLAY_RUN_CLAIMS: "6" });
  addGolden(env3);
  await arm(env3);
  run(env3, "syn_run_s");
  assert.deepEqual((await claim(env3, "syn_run_s")).pacing, { run_claims: 6, box_minutes: 25 });
  // Before 0054 or with REPLAY_MANY=off: never a pacing key.
  const off = newEnv({ REPLAY_MANY: "off", REPLAY_RUN_CLAIMS: "6" });
  addGolden(off);
  await arm(off);
  run(off, "syn_run_o");
  const o = await claim(off, "syn_run_o");
  assert.equal(o.items.length, 1);
  assert.equal("pacing" in o, false, "REPLAY_MANY=off: today's answer");
  const bad = newEnv({ REPLAY_BATCH: "500", REPLAY_DAILY: "-1" });
  assert.deepEqual((await request(worker, bad, "GET", "/v1/replay", { role: "app" })).body.caps, DEFAULTS, "out of range: the default");
});

test("MN-9: the golden set holds up to 256 active items and is frozen only by a test armed before item copies; documents likewise", async () => {
  const env = newEnv();
  const many = Array.from({ length: 100 }, (_, i) => GOOD({ code: `MN-B${i}` }));
  assert.equal((await golden(env, { items: many })).status, 200, "100 in one request");
  const more = Array.from({ length: 157 }, (_, i) => GOOD({ code: `MN-C${i}` }));
  const over = await golden(env, { items: more });
  assert.equal(over.status, 400);
  assert.match(over.body.error, /257 active golden items would exceed GOLDEN_MAX 256/);
  assert.equal((await golden(env, { items: more.slice(0, 156) })).status, 200);
  assert.equal((await arm(env)).body.n_items, 256);
  assert.equal(n(env, "SELECT COUNT(*) AS n FROM replay_items"), 256);
  assert.equal((await golden(env, { items: [GOOD({ code: "MN-B0", title: "Synthetic Co edits a synthetic order" })] })).status, 200, "edits run while a copied test is armed");
  const docs = (e) => request(worker, e, "POST", "/v1/admin/golden-docs", { body: { codes: ["MN-NONE"], dry_run: true } });
  assert.notEqual((await docs(env)).status, 409, "document capture is not frozen by a copied test");
  // A test armed before item copies (copied = 0) reads golden_items: the set and its documents stay frozen.
  env.DB.db.exec("UPDATE replays SET copied = 0; DELETE FROM replay_items");
  const frozen = await golden(env, { items: [GOOD({ code: "MN-B1" })] });
  assert.equal(frozen.status, 409);
  assert.match(frozen.body.error, /started before item copies/);
  assert.equal((await docs(env)).status, 409);
  assert.equal((await docs({ ...env, REPLAY_MANY: "off" })).status, 409);
  run(env, "syn_run_old");
  const c = await claim(env, "syn_run_old");
  assert.equal(c.items.length, 20, "the uncopied test still claims from golden_items");
  assert.equal(c.items.find((i) => i.title.includes("edits")) ? 1 : 0, 1, "and so serves the edited row");
});

test("MN-10: an arm may draw a stratified sample; guards, sheet sentinels and targets always stay", async () => {
  const env = newEnv();
  for (let i = 0; i < 2; i++) addGolden(env, { class: "guard", expect: { [T]: [0, 39] } });
  for (const cls of ["anchor", "recall", "ladder"]) for (let i = 0; i < 4; i++) addGolden(env, { class: cls });
  const r = (await arm(env, { sample: 3 })).body;
  assert.deepEqual([r.n_items, r.sample], [5, 3]);
  const picked = rows(env, "SELECT class FROM replay_items WHERE replay_id = ? ORDER BY class", r.replay_id).map((x) => x.class);
  assert.deepEqual(picked, ["anchor", "guard", "guard", "ladder", "recall"], "one from each class group, round-robin");
  assert.equal(rows(env, "SELECT sample FROM replays WHERE id = ?", r.replay_id)[0].sample, 3);
  assert.equal((await arm(env, { sample: 50 })).body.sample, null, "a sample larger than the scope takes every item");
  assert.match((await arm(env, { sample: 0 })).body.error, /sample must be a whole number 1-256/);
  const items = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, class: "anchor", ticker: i < 6 ? "AAA" : "BBB" }));
  const s1 = RP.stratifiedSample(items, 4, "seed-1").map((x) => x.id);
  assert.deepEqual(s1, RP.stratifiedSample(items, 4, "seed-1").map((x) => x.id), "deterministic for one seed");
  assert.equal(s1.filter((id) => id > 6).length, 2, "groups take turns");
});

test("MN-11: before migration 0054, and with REPLAY_MANY=off, every rule is today's", async () => {
  for (const env of [{ DB: dbWithout(/_replay_many\.sql$/), ...TOKENS }, newEnv({ REPLAY_MANY: "off" })]) {
    for (let i = 0; i < 12; i++) addGolden(env);
    assert.deepEqual((await request(worker, env, "GET", "/v1/replay", { role: "app" })).body.caps, { daily: 20, weekly: 100, batch: 10 });
    assert.equal((await arm(env)).status, 200);
    assert.equal((await arm(env)).status, 409, "one armed test at a time");
    assert.equal((await golden(env, { items: [GOOD()] })).status, 409, "the golden set is frozen while armed");
    run(env, "syn_run_legacy");
    const c = await claim(env, "syn_run_legacy");
    assert.equal(c.items.length, 10, "at most 10 a claim");
    assert.equal((await submit(env, c, [gr(c.items[0].item_id, 50)], "syn_run_legacy", { fingerprint: { steps: "0123456789abcdef", cli: "0123456789abcdef" } })).body.accepted, 1);
  }
  const pre = { DB: dbWithout(/_replay_many\.sql$/), ...TOKENS };
  assert.equal(pre.DB.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'replay_items'")[0].n, 0);
  const off = newEnv({ REPLAY_MANY: "off" });
  addGolden(off);
  await arm(off);
  assert.equal(n(off, "SELECT COUNT(*) AS n FROM replay_items"), 0, "off: no copy");
  assert.equal(rows(off, "SELECT copied FROM replays")[0].copied, 0);
});

test("MN-12: with several tests armed, abort names its test", async () => {
  const env = newEnv();
  addGolden(env);
  const a = (await arm(env)).body;
  const b = (await arm(env)).body;
  const abort = (body) => request(worker, env, "POST", "/v1/admin/replay", { body: { action: "abort", ...body } });
  const both = await abort({});
  assert.equal(both.status, 400);
  assert.match(both.body.error, /2 replays are armed: name the one to abort with replay_id/);
  assert.equal((await abort({ replay_id: "rp-none" })).status, 409);
  assert.deepEqual((await abort({ replay_id: a.replay_id })).body, { ok: true, replay_id: a.replay_id, status: "aborted" });
  assert.deepEqual(rows(env, "SELECT id, status FROM replays ORDER BY armed_at, id"), [{ id: a.replay_id, status: "aborted" }, { id: b.replay_id, status: "armed" }]);
  assert.equal((await abort({})).body.replay_id, b.replay_id, "one armed: abort needs no id");
});

test("MN-13: the more route's lease, the replay trust texts and the grounding report read the test's item copy", async () => {
  const env = newEnv();
  const id = addGolden(env, { excerpt: "Excerpt at arm." });
  const a = (await arm(env)).body;
  run(env, "syn_run_g");
  const c = await claim(env, "syn_run_g");
  env.DB.db.prepare("UPDATE golden_items SET excerpt = 'Edited excerpt.', title = 'Edited title' WHERE id = ?").run(id);
  const lease = env.DB.rows(MR.REPLAY_LEASE_SQL, c.claim_id, id)[0];
  assert.deepEqual([lease.replay_id, lease.excerpt, lease.universe_id], [a.replay_id, "Excerpt at arm.", "u1"]);
  const texts = env.DB.rows(TT.REPLAY_GOLDEN_SQL, JSON.stringify([id]), "u1", a.replay_id).map((r) => ({ ...r }));
  assert.deepEqual(texts.map((r) => [r.id, r.excerpt]), [[id, "Excerpt at arm."]]);
  assert.deepEqual(env.DB.rows(TT.REPLAY_GOLDEN_SQL, JSON.stringify([id]), "u1", "rp-other").map((r) => r.excerpt), ["Edited excerpt."], "no copy: golden_items");
  assert.deepEqual(env.DB.rows(GR.REPORT_SQL.golden, JSON.stringify([id]), a.replay_id).map((r) => r.excerpt), ["Excerpt at arm."]);
  // Before 0054 the reads fall back to golden_items.
  const pre = dbWithout(/_replay_many\.sql$/);
  assert.throws(() => pre.rows(MR.REPLAY_LEASE_SQL, "x", 1), /no such table: replay_items/);
  assert.doesNotThrow(() => pre.rows(MR.REPLAY_LEASE_SQL_PRE, "x", 1));
  assert.doesNotThrow(() => pre.rows(TT.REPLAY_GOLDEN_SQL_PRE, "[1]", "u1"));
  assert.doesNotThrow(() => pre.rows(GR.REPORT_SQL.golden_pre, "[1]"));
});
