// Evaluation redesign step 4 (synthetic fixtures only): automatic checks (compare.js, migration 0057).
// CP-1 every switch off: no statement; before 0057: fail-open. CP-2 a newly seen version gets a check with the scope of
// the parts that changed within one tick (dry plans it; on arms two tests on the same items). CP-3 a shared-rule
// version scopes every item and opens the 72-hour watch. CP-4 a red result always has two grades on both versions
// behind it (confirm arms) and writes one alert. CP-5 versions landing back to back are tested together and split on
// red. CP-6 the same-against-itself run is clean, reports its spread, false-red rate and the tail difference, and sets
// per-item noise. CP-7 judgeCheck's rules. CP-8 the timing rule holds a check arm from a tail run until the noise run
// allows it; hand-armed tests are untouched. CP-9 the daily sentinel. CP-10 the watches. CP-11 the admin routes.
// CP-12 a branch copy upload gets a check against the live version; a newer copy of one branch supersedes it.
// CP-13 a check is stepped only once its arms are recorded: an arm that throws fails it and aborts the arms made.
// CP-14 after a rollback the next version's base is the version rolled back to. CP-15 the 72-hour watch opens with
// the checks off or dry and when the check fails. CP-16 R1 is red once the new version left a card ungraded twice.
// Tickers are picked from the bundled covered list at run time; titles, sources and URLs are synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, FakeD1, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const C = await import("../worker/src/compare.js");
const RP = await import("../worker/src/replay.js");
const { versionOfParts } = await import("../worker/src/rubric-text.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN[0];
const T2 = PLAIN[1];
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
// The test ceilings are raised as the integrator raises them for automatic checks (step 3 keeps today's 20 a day).
const newEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, COMPARE_CHECKS: "on", REPLAY_DAILY: "1000", REPLAY_WEEKLY: "5000", ...extra });
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const n = (env, sql, ...a) => env.DB.rows(sql, ...a)[0].n;
const DAYMS = 86_400_000;

let gid = 0;
function addGolden(env, over = {}) {
  const k = ++gid;
  const g = { code: `CP${k}`, class: "anchor", basis: "rule", ticker: T, expect: { [T]: [40, 60] }, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, ?, ?, ?, 'syn_src', NULL, NULL, ?, ?, '2026-01-05T00:00:00Z',
      '2026-01-05T01:00:00Z', 'published_plus_1h', 'Synthetic excerpt text.', 'ok', NULL, ?, NULL, NULL, 1, ?)`)
    .run(g.code, g.class, g.basis, g.ticker, `Synthetic golden item ${k}`, `https://example.com/g/${k}`, JSON.stringify(g.expect), iso()).lastInsertRowid);
}

// A synthetic rubric copy, uploaded as a branch copy (POST /v1/admin/packs). Returns its version.
const SYN_CORE = (extra = "") => `# Synthetic core\n\n## 6. Event floors\n\n| Event | Rule | Floor |\n|---|---|---|\n| \`syn_award\` | a synthetic award | 72 |\n\n## 7. Next\n\nText.${extra}\n`;
const sheet = (t, extra = "") => `---\nbase_usd: 100000000\ntiny_usd: 100000\nthesis_drivers: [a]\nopen_items: []\nterms: [Synthco]\n---\n# ${t}\n\nA synthetic sheet.${extra}\n`;
async function pack(env, { core = "", sheets = {}, match = null, label = null } = {}) {
  const companies = Object.fromEntries([T, T2].map((t) => [t, sheet(t, sheets[t] || "")]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  const parts = { core: SYN_CORE(core), companies, peers: "# Synthetic peers\n", matchText: JSON.stringify(match || { [T]: { terms: ["Synthco"] }, [T2]: { terms: ["Othco"] } }) };
  const version = await versionOfParts(parts);
  const r = await request(worker, env, "POST", "/v1/admin/packs", { body: { version, core: parts.core, sheets: companies, peers: parts.peers, match: parts.matchText, ...(label ? { label } : {}) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return version;
}
const tick = (env, live, now = Date.now()) => C.compareTick(env, { live, now });
const checks = (env) => rows(env, "SELECT * FROM compare_checks ORDER BY created_at, id");

// Grades every armed test to the end: one run per claim (a run is bound to one version). score(version, code, pass, ticker)
// -> a number. Returns the number of claims served.
async function gradeAll(env, score, { liveFirst = false, max = null } = {}) {
  const codeOf = new Map(rows(env, "SELECT id, code FROM golden_items").map((r) => [r.id, r.code]));
  let served = 0;
  for (let i = 0; i < (max ?? 40); i++) {
    const runId = `syn_run_${++gid}`;
    env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES (?, ?, ?, ?, 0)").run(runId, iso(), iso(), liveFirst ? 1 : 0);
    const c = (await request(worker, env, "POST", "/v1/replay/claim", { role: "grader", body: { limit: 20, run_id: runId, local: { live: R.RUBRIC_VERSION }, pack: true } })).body;
    if (!c.items?.length) return { served, reason: c.reason };
    served += 1;
    const passOf = new Map(rows(env, "SELECT golden_id, pass FROM replay_queue WHERE claim_id = ?", c.claim_id).map((r) => [r.golden_id, r.pass]));
    const grades = c.items.map((it) => ({ item_id: it.item_id, score: score(c.rubric_version, codeOf.get(it.item_id), passOf.get(it.item_id), it.ticker), why: "w", read_source: true, confidence: 0.7, flags: ["reason:material"] }));
    const s = await request(worker, env, "POST", "/v1/replay/grades", { role: "grader", body: { claim_id: c.claim_id, run_id: runId, rubric_version: c.rubric_version, model: "syn-model", grades,
      fingerprint: { steps: "0123456789abcdef", cli: "fedcba9876543210" } } });
    assert.equal(s.status, 200, JSON.stringify(s.body));
  }
  if (max != null) return { served, reason: "max" };
  throw new Error("gradeAll did not finish");
}

// A database built from every migration file except those matching `skip`.
function dbWithout(skip) {
  const d = new FakeD1();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !skip.test(f)).sort()) d.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  return d;
}

test("CP-1: with every switch off the cron step makes no statement; before 0057 it is fail-open and the admin route answers 409", async () => {
  const env = { DB: zenithDb(), ...TOKENS };
  const seen = [];
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  assert.deepEqual(await C.compareTick(env), { ran: false, skipped: "off" });
  assert.equal(seen.length, 0, "no statement while off");
  const old = { DB: dbWithout(/_compare_checks\.sql$/), ...TOKENS, COMPARE_CHECKS: "on", COMPARE_SENTINEL: "on", COMPARE_WATCH: "on" };
  assert.deepEqual(await C.compareTick(old), { ran: false, skipped: "unmigrated" });
  const r = await request(worker, old, "POST", "/v1/admin/compare", { body: { action: "noise" } });
  assert.equal(r.status, 409);
  assert.equal((await request(worker, old, "GET", "/v1/compare")).body.migrated, false);
  assert.deepEqual(C.compareMode({ COMPARE_CHECKS: "DRY " }), "dry");
  assert.deepEqual(C.compareMode({ COMPARE_CHECKS: "yes" }), "off");
});

test("CP-2: a newly seen version gets a check with the scope of the parts that changed, within one tick; dry plans it, on arms two tests on the same items", async () => {
  for (const mode of ["dry", "on"]) {
    const env = newEnv({ COMPARE_CHECKS: mode });
    const a = addGolden(env), b = addGolden(env, { ticker: T2, expect: { [T2]: [40, 60] } }), g = addGolden(env, { class: "guard", ticker: T2, expect: { [T2]: [0, 39] } });
    const v0 = await pack(env);
    const first = await tick(env, v0);
    assert.equal(first.discover.adopted, 2, "the first tick adopts the live version (and the stored copy of it)");
    assert.equal(checks(env).length, 0);
    const v1 = await pack(env, { sheets: { [T]: "\n\nA synthetic added line." } });
    const r = await tick(env, v1);
    assert.equal(r.discover.made.length, 1, JSON.stringify(r));
    const [c] = checks(env);
    assert.deepEqual([c.purpose, c.source, c.base_version, c.new_version, c.scope, c.status], ["check", "live", v0, v1, "sheets", mode === "dry" ? "dry" : "armed"]);
    const sc = JSON.parse(c.scope_json);
    assert.deepEqual([sc.parts, sc.tickers, sc.shared, sc.n_items], [[`sheet:${T}`], [T], false, 2], "the sheet's items and the guard, not the other name's anchor");
    assert.deepEqual(rows(env, "SELECT version, source FROM compare_seen ORDER BY seen_at, version").map((x) => x.source).sort(), ["live", "live", "upload", "upload"].sort());
    if (mode === "dry") { assert.equal(n(env, "SELECT COUNT(*) AS n FROM replays"), 0, "dry arms nothing"); continue; }
    const arms = rows(env, `SELECT r.id, r.rubric_version, r.purpose, a.compare_id, a.twice, r.kind, r.armed_at, r.pair_id FROM replays r
      JOIN compare_arms a ON a.replay_id = r.id ORDER BY r.armed_at, r.id`);
    assert.equal(arms.length, 2);
    assert.deepEqual(arms.map((x) => [x.purpose, x.compare_id, x.twice, x.kind]), [["check", c.id, 1, "baseline"], ["check", c.id, 1, "baseline"]]);
    assert.deepEqual(new Set(arms.map((x) => x.rubric_version)), new Set([v0, v1]));
    assert.equal(arms[0].rubric_version, c.first_arm === "base" ? v0 : v1, "the arm picked to go first is armed first");
    assert.equal(arms[1].pair_id, arms[0].id);
    const items = (id) => rows(env, "SELECT golden_id FROM replay_items WHERE replay_id = ? ORDER BY golden_id", id).map((x) => x.golden_id);
    assert.deepEqual(items(arms[0].id), [a, g].sort((x, y) => x - y));
    assert.deepEqual(items(arms[1].id), items(arms[0].id), "both arms on the same items");
    assert.ok(!items(arms[0].id).includes(b));
    assert.equal((await tick(env, v1)).discover.made.length, 0, "seen once");
  }
});

test("CP-3: a shared-rule version scopes every item and opens the 72-hour watch; a MATCH change reaches only its ticker", async () => {
  const env = newEnv({ COMPARE_WATCH: "on" });
  addGolden(env); addGolden(env, { ticker: T2, expect: { [T2]: [40, 60] } });
  const v0 = await pack(env);
  await tick(env, v0);
  const v1 = await pack(env, { core: "\n\nA synthetic shared rule." });
  await tick(env, v1);
  const [c] = checks(env);
  assert.deepEqual([c.scope, JSON.parse(c.scope_json).shared, JSON.parse(c.scope_json).n_items], ["full", true, 2]);
  assert.deepEqual(rows(env, "SELECT kind, change, hours, check_id, status FROM compare_watches"), [{ kind: "rubric", change: v1, hours: 72, check_id: c.id, status: "open" }]);
  const env2 = newEnv({ COMPARE_CHECKS: "dry" });
  const w0 = await pack(env2);
  await tick(env2, w0);
  const w1 = await pack(env2, { match: { [T]: { terms: ["Synthco"] }, [T2]: { terms: ["Othco", "Othco Group"] } } });
  await tick(env2, w1);
  const d = JSON.parse(checks(env2)[0].scope_json);
  assert.deepEqual([d.parts, d.tickers], [["match"], [T2]]);
  assert.deepEqual(C.scopeOfParts(new Map([["core", "a"]]), new Map([["core", "a"]])).scope, "guards");
});

test("CP-4: a red result always has two grades on both versions behind it, and writes one alert", async () => {
  const env = newEnv();
  addGolden(env, { code: "CP-FY", expect: { [T]: [50, 90] } });
  addGolden(env, { code: "CP-OK", expect: { [T]: [40, 60] } });
  const v0 = await pack(env);
  await tick(env, v0);
  const v1 = await pack(env, { sheets: { [T]: "\n\nA synthetic edited line." } });
  await tick(env, v1);
  // The new version buries CP-FY below the For You line; CP-OK holds.
  const score = (v, code) => (code === "CP-FY" ? (v === v1 ? 40 : 70) : 50);
  await gradeAll(env, score);
  // Which version has a single grade of CP-FY after its arm (1 card in 5 is graded twice, at random)?
  let [c] = checks(env);
  const before = (await C.loadCards(env.DB, c)).find((x) => x.label === "CP-FY");
  const s1 = await tick(env, v1);
  [c] = checks(env);
  if (before.base.length < 2 || before.new.length < 2) {
    assert.equal(s1.advance[0].status, "confirming", JSON.stringify(s1));
    assert.equal(Boolean(c.confirm_base_id), before.base.length < 2, "a confirm arm for the base exactly when it has one grade");
    assert.equal(Boolean(c.confirm_new_id), before.new.length < 2, "a confirm arm for the new version exactly when it has one grade");
    await gradeAll(env, score);
    await tick(env, v1);
    [c] = checks(env);
  }
  assert.equal(c.verdict, "red", JSON.stringify(c));
  const sum = JSON.parse(c.summary);
  assert.ok(sum.red.some((r) => /^For You line \(60\): CP-FY$/.test(r)), JSON.stringify(sum.red));
  assert.ok(!sum.red.join(" ").includes("CP-OK"));
  const cards = await C.loadCards(env.DB, c);
  const fy = cards.find((x) => x.label === "CP-FY");
  assert.ok(fy.base.length >= 2 && fy.new.length >= 2, "two grades on both versions");
  const al = rows(env, "SELECT kind, ref, detail_json FROM compare_alerts");
  assert.equal(al.length, 1);
  assert.deepEqual([al[0].kind, al[0].ref, JSON.parse(al[0].detail_json).version], ["check", c.id, v1]);
  assert.doesNotMatch(al[0].detail_json, /Synthetic golden item/, "codes, never titles");
  await tick(env, v1);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM compare_alerts")[0].n, 1, "one alert");
  assert.ok(n(env, "SELECT COUNT(*) AS n FROM item_noise") >= 1, "noise rebuilt from the repeats");
});

test("CP-5: versions landing back to back are tested together, and split on red", async () => {
  const env = newEnv();
  addGolden(env, { code: "CP-B1", expect: { [T]: [50, 90] } });
  const v0 = await pack(env);
  await tick(env, v0);
  const v1 = await pack(env, { sheets: { [T]: "\n\nFirst synthetic edit." } });
  await tick(env, v1);
  const v2 = await pack(env, { sheets: { [T]: "\n\nSecond synthetic edit." } });
  await tick(env, v2);
  const all = checks(env);
  assert.equal(all.length, 2);
  const [old, both] = all;
  assert.equal(old.status, "superseded");
  assert.deepEqual([both.base_version, both.new_version, JSON.parse(both.versions)], [v0, v2, [v1, v2]]);
  assert.equal(n(env, "SELECT COUNT(*) AS n FROM replays r JOIN compare_arms a ON a.replay_id = r.id WHERE a.compare_id = ? AND r.status = 'aborted'", old.id), 2, "the folded check's arms are aborted");
  const score = (v) => (v === v0 ? 70 : 40);
  // Its arms, then (when a version has one grade of the card) its confirm arms.
  for (let i = 0; i < 3 && rows(env, "SELECT status FROM compare_checks WHERE id = ?", both.id)[0].status !== "split"; i++) { await gradeAll(env, score); await tick(env, v2); }
  const done = rows(env, "SELECT status, verdict FROM compare_checks WHERE id = ?", both.id)[0];
  assert.deepEqual([done.status, done.verdict], ["split", "red"]);
  const splits = rows(env, "SELECT base_version, new_version, source, split_of, status FROM compare_checks WHERE split_of IS NOT NULL ORDER BY created_at");
  assert.deepEqual(splits.map((s) => [s.base_version, s.new_version, s.source, s.split_of, s.status]), [[v0, v1, "split", both.id, "armed"], [v1, v2, "split", both.id, "armed"]]);
  // A check that has graded a card is not folded: the next version gets its own check.
  const env2 = newEnv();
  addGolden(env2);
  const w0 = await pack(env2); await tick(env2, w0);
  const w1 = await pack(env2, { sheets: { [T]: "\n\nEdit one." } }); await tick(env2, w1);
  await gradeAll(env2, () => 50, { max: 1 });
  const w2 = await pack(env2, { sheets: { [T]: "\n\nEdit two." } }); await tick(env2, w2);
  assert.deepEqual(checks(env2).map((c) => [c.base_version, c.new_version, c.status]), [[w0, w1, "armed"], [w1, w2, "armed"]]);
});

test("CP-6: the same-against-itself run comes out clean and reports its spread, false-red rate and the tail difference; it sets per-item noise", async () => {
  const env = newEnv({ COMPARE_CHECKS: "dry" });
  for (let i = 0; i < 6; i++) addGolden(env, { code: `CP-N${i}`, expect: { [T]: [40, 70] } });
  addGolden(env, { code: "CP-NG", class: "guard", expect: { [T]: [0, 39] } });
  const r = await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "noise" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c0 = checks(env)[0];
  assert.deepEqual([c0.purpose, c0.base_version, c0.new_version, JSON.parse(c0.scope_json).n_items], ["noise", R.RUBRIC_VERSION, R.RUBRIC_VERSION, 7]);
  // Small, item-dependent wobble; half the claims in tail runs, half idle.
  let k = 0;
  const score = (v, code, pass) => { k += 1; return (code === "CP-NG" ? 20 : 55) + ((k + (pass || 1)) % 3); };
  await gradeAll(env, score, { max: 1 });
  await gradeAll(env, score, { liveFirst: true });
  for (let i = 0; i < 3; i++) { await tick(env, R.RUBRIC_VERSION); await gradeAll(env, score); }
  const [c] = checks(env);
  assert.equal(c.status, "done", JSON.stringify(c));
  const s = JSON.parse(c.summary);
  assert.equal(c.verdict === "red", false, JSON.stringify(s));
  assert.deepEqual(s.red, []);
  assert.equal(s.accepted, true);
  assert.equal(typeof s.false_red, "number");
  assert.ok(s.false_red < C.FALSE_RED_MAX);
  assert.ok(s.spread.pairs >= 7 && s.spread.max <= 3, JSON.stringify(s.spread));
  assert.ok(s.tail.pairs >= 1, JSON.stringify(s.tail));
  const noise = rows(env, "SELECT code, n, noise FROM item_noise ORDER BY code");
  assert.equal(noise.length, 7);
  assert.ok(noise.every((x) => x.n >= 1 && x.noise === 7), "small spreads stay at the 7-point floor");
  assert.equal(C.noiseFigure(4, 30), 15, "twice the mean difference above the floor");
  const g = (await request(worker, env, "GET", "/v1/compare")).body;
  assert.equal(g.noise.items, 7);
});

test("CP-7: judgeCheck: red only on confirmed cards; R2, R3, R5, R6 and the For You and pin lines; mixed fingerprints are worth a look", () => {
  const v = (score, key = "k") => ({ score, band: "digest", at: "2026-01-05T00:00:00Z", key, live: 0 });
  const card = (label, base, nw, over = {}) => ({ label, code: label, golden_id: 1, class: "anchor", basis: "rule", ticker: T, own: true, lo: 40, hi: 70, duplicate: false,
    base: base.map((s) => v(s)), new: nw.map((s) => v(s)), failed: { base: 0, new: 0 }, ...over });
  const j = (cards, o) => C.judgeCheck(cards, o);
  assert.equal(j([card("A", [65], [30])]).verdict, "look", "one grade each side: triggered but not confirmed, never red");
  assert.deepEqual(j([card("A", [65, 65], [30, 30])]).red, ["For You line (60): A"]);
  assert.deepEqual(j([card("A", [95, 95], [80, 80], { hi: 100 })]).red, ["pin line (90): A"]);
  assert.deepEqual(j([card("A", [65, 65], [58, 59])]).red, [], "within the 7-point noise");
  assert.deepEqual(j([card("A", [65, 65], [50, 50])], { noiseOf: () => 20 }).red, [], "within the card's own noise");
  assert.deepEqual(j([card("G", [20, 20], [45, 50], { class: "guard", lo: 0, hi: 39 })]).red, ["R2 guards above 39: G"]);
  assert.deepEqual(j([card("G", [45, 45], [45, 50], { class: "guard", lo: 0, hi: 39 })]).red, [], "above 39 under both: worth a look");
  assert.deepEqual(j([card("T1", [20, 20], [30, 30], { lo: 50, hi: 70 })], { targets: ["T1"] }).red, ["R3 targets: T1"]);
  const anchors = ["a", "b", "c", "d"].map((x) => card(x, [50, 50], [20, 20]));
  assert.ok(j(anchors).red.some((r) => /^R5 anchor misses 4 > 3$/.test(r)));
  assert.ok(j(anchors).red.some((r) => /^R6 regressions 4 > 3/.test(r)));
  assert.ok(j([card("far", [50, 50], [10, 10])]).red.some((r) => /^R5 anchors more than 20 points off: far$/.test(r)));
  const mixed = card("M", [65, 65], [30, 30]);
  mixed.new = mixed.new.map((x) => ({ ...x, key: "other" }));
  const m = j([mixed]);
  assert.deepEqual([m.verdict, m.red], ["look", []]);
  assert.match(m.look.join(" "), /mixed instructions: M/);
  assert.equal(j([card("A", [50, 50], [52, 51])]).verdict, "clean");
  const needs = C.confirmNeeds([card("A", [65], [30]), card("B", [50], [50]), mixed]);
  assert.deepEqual([needs.triggered, needs.base.length, needs.new.length], [2, 1, 1], "the miss and the mixed card trigger; the steady card does not");
});

test("CP-8: the timing rule holds a check arm from a tail run until the noise run allows it; tests armed by hand are untouched", async () => {
  const env = newEnv();
  addGolden(env);
  const v0 = await pack(env);
  await tick(env, v0);
  const v1 = await pack(env, { sheets: { [T]: "\n\nA synthetic edit." } });
  await tick(env, v1);
  const tail = await gradeAll(env, () => 50, { liveFirst: true });
  assert.deepEqual(tail, { served: 0, reason: "tail_gated" });
  assert.equal(await RP.tailAllowed({ ...env, COMPARE_TAIL: "on" }), true);
  const on = await gradeAll({ ...env, COMPARE_TAIL: "on" }, () => 50, { liveFirst: true, max: 1 });
  assert.equal(on.served, 1);
  // An idle run is always served.
  const idle = await gradeAll(env, () => 50);
  assert.ok(idle.served >= 1);
  // A noise run whose tail difference is within the noise opens the tail.
  env.DB.db.prepare(`INSERT INTO compare_checks (id, universe_id, purpose, source, base_version, new_version, scope, status, summary, created_at, finished_at)
    VALUES ('ck-syn-noise', 'u1', 'noise', 'admin', ?1, ?1, 'full', 'done', ?2, ?3, ?3)`).run(R.RUBRIC_VERSION, JSON.stringify({ tail: { ok: true } }), iso());
  assert.equal(await RP.tailAllowed(env), true);
  assert.equal(await RP.tailAllowed({ ...env, COMPARE_TAIL: "off" }), false);
  // A test armed by hand is served in a tail run as in step 3.
  const env2 = newEnv();
  addGolden(env2);
  assert.equal((await request(worker, env2, "POST", "/v1/admin/replay", { body: { action: "arm", kind: "baseline" } })).status, 200);
  assert.equal((await gradeAll(env2, () => 50, { liveFirst: true })).served, 1);
});

test("CP-9: the daily sentinel grades the same fixed items once a day and alerts only on a step beyond the noise, naming the models", async () => {
  const env = newEnv({ COMPARE_CHECKS: "off", COMPARE_SENTINEL: "on" });
  for (let i = 0; i < 12; i++) addGolden(env, { code: `CP-S${String(i).padStart(2, "0")}`, expect: { [T]: [0, 100] } });
  const day1 = Date.parse("2026-01-10T06:02:00Z");
  assert.equal((await C.compareTick(env, { now: Date.parse("2026-01-10T07:02:00Z") })).sentinel, undefined, "outside its window");
  const s1 = await C.compareTick(env, { now: day1 });
  assert.equal(s1.sentinel.status, "armed", JSON.stringify(s1));
  assert.deepEqual((await C.compareTick(env, { now: day1 + 60_000 })).sentinel, { skipped: "done today" });
  await gradeAll(env, () => 50);
  await C.compareTick(env, { now: day1 + 120_000 });
  const first = checks(env)[0];
  assert.deepEqual([first.purpose, first.status, first.verdict, JSON.parse(first.summary).note], ["sentinel", "done", "clean", "first sentinel: nothing to compare with"]);
  const codes = JSON.parse(first.scope_json).codes;
  assert.equal(codes.length, 12);
  const s2 = await C.compareTick(env, { now: day1 + DAYMS });
  assert.equal(s2.sentinel.status, "armed");
  await gradeAll(env, () => 80);
  await C.compareTick(env, { now: day1 + DAYMS + 60_000 });
  const second = checks(env)[1];
  assert.equal(second.verdict, "red", second.summary);
  assert.deepEqual(JSON.parse(second.scope_json).codes, codes, "the same fixed items");
  const al = rows(env, "SELECT kind, detail_json FROM compare_alerts");
  assert.equal(al.length, 1);
  const d = JSON.parse(al[0].detail_json);
  assert.deepEqual([al[0].kind, d.old_model, d.new_model, d.steps], ["sentinel", "syn-model", "syn-model", 12]);
});

test("CP-10: a watch alerts when a company's For You entries fall more than 2 standard deviations below its 14-day mean, by 3 or more, 2 days running", async () => {
  const daily = {};
  const t0 = Date.parse("2026-02-01T00:00:00Z");
  for (let i = 0; i < 16; i++) daily[new Date(t0 + i * DAYMS).toISOString().slice(0, 10)] = 6 + (i % 2);
  assert.equal(C.lowDay(daily, "2026-02-16").low, false);
  daily["2026-02-16"] = 1;
  assert.equal(C.lowDay(daily, "2026-02-16").low, true);
  daily["2026-02-16"] = 5;
  assert.equal(C.lowDay(daily, "2026-02-16").low, false, "a drop under 3 cards never alerts");
  const env = newEnv({ COMPARE_CHECKS: "off", COMPARE_WATCH: "on" });
  const start = Date.parse("2026-03-15T12:00:00Z");
  const w = await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "watch", change: "SYN_SWITCH=on" } });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  env.DB.db.prepare("UPDATE compare_watches SET started_at = ?, ends_at = ?").run(new Date(start).toISOString(), new Date(start + 48 * 3_600_000).toISOString());
  // 14 days of 8 For You items a day for one company, then 1 a day for two days.
  let id = 0;
  const grade = (day, score) => {
    id += 1;
    env.DB.db.prepare("INSERT INTO items (id, nm_rowid, ticker, source_key, title, url, nm_first_seen, ingested_at, state) VALUES (?1, ?1, ?2, 'syn_src', 'Synthetic item', ?3, ?4, ?4, 'graded')")
      .run(id, T, `https://example.com/i/${id}`, `${day}T01:00:00Z`);
    env.DB.db.prepare("INSERT INTO grades (item_id, ticker, run_id, rubric_version, score, band, why, graded_at) VALUES (?, ?, 'syn', 'r-syn', ?, 'digest', 'w', ?)").run(id, T, score, `${day}T02:00:00Z`);
  };
  for (let i = 1; i <= 16; i++) {
    const day = new Date(start - (16 - i) * DAYMS).toISOString().slice(0, 10);
    const k = i >= 16 ? 1 : 8 + (i % 2);
    for (let j = 0; j < k; j++) grade(day, 70);
  }
  for (let j = 0; j < 1; j++) grade(new Date(start + DAYMS).toISOString().slice(0, 10), 70);
  const r1 = await C.compareTick(env, { now: Date.parse("2026-03-16T05:31:00Z") });
  assert.equal(r1.watch.watches[0].alerts, 0, "one low day is not enough");
  const r2 = await C.compareTick(env, { now: Date.parse("2026-03-17T05:31:00Z") });
  assert.equal(r2.watch.watches[0].alerts, 1, JSON.stringify(r2));
  const al = rows(env, "SELECT kind, ticker, day, detail_json FROM compare_alerts");
  assert.deepEqual([al[0].kind, al[0].ticker, al[0].day, JSON.parse(al[0].detail_json).metric], ["watch", T, "2026-03-16", "for_you"]);
  await C.compareTick(env, { now: Date.parse("2026-03-19T05:31:00Z") });
  assert.equal(rows(env, "SELECT status FROM compare_watches")[0].status, "closed");
});

test("CP-11: the admin routes: roles, a check by hand between two stored versions, abort, and the read route", async () => {
  const env = newEnv({ COMPARE_CHECKS: "off" });
  addGolden(env);
  const v0 = await pack(env), v1 = await pack(env, { sheets: { [T]: "\n\nAn edit." } });
  for (const role of ["grader", "app"]) {
    assert.equal((await request(worker, env, "POST", "/v1/admin/compare", { role, body: { action: "noise" } })).status, 403);
    assert.equal((await request(worker, env, "GET", "/v1/compare", { role })).status, 403);
  }
  assert.equal((await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "nope" } })).status, 400);
  assert.match((await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "check", base: v0, version: "r-000000000000" } })).body.error, /no verified sealed copy/);
  const c = await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "check", base: v0, version: v1, targets: ["CP-X"], label: "syn label" } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.deepEqual([c.body.status, c.body.scope], ["armed", "sheets"]);
  const g = (await request(worker, env, "GET", "/v1/compare")).body;
  assert.deepEqual([g.switches.checks, g.checks.length, g.checks[0].source, g.checks[0].label, g.tail_allowed], ["off", 1, "admin", "syn label", false]);
  const ab = await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "abort", id: c.body.id } });
  assert.equal(ab.status, 200);
  assert.equal(n(env, "SELECT COUNT(*) AS n FROM replays WHERE status = 'armed'"), 0);
  assert.equal((await request(worker, env, "POST", "/v1/admin/compare", { body: { action: "abort", id: c.body.id } })).status, 409);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM audit_log WHERE target_id LIKE 'compare_%'")[0].n, 2);
});

test("CP-12: a branch copy gets a check against the live version; a newer copy of the same branch supersedes an ungraded one", async () => {
  const env = newEnv();
  addGolden(env);
  await tick(env, R.RUBRIC_VERSION);
  assert.equal(rows(env, "SELECT source FROM compare_seen")[0].source, "live", "the deployed bundle's copy is adopted");
  const b1 = await pack(env, { label: "syn-branch" });
  await tick(env, R.RUBRIC_VERSION);
  const b2 = await pack(env, { label: "syn-branch", sheets: { [T]: "\n\nMore." } });
  await tick(env, R.RUBRIC_VERSION);
  const all = checks(env);
  assert.deepEqual(all.map((c) => [c.source, c.base_version, c.new_version, c.status]), [["upload", R.RUBRIC_VERSION, b1, "superseded"], ["upload", R.RUBRIC_VERSION, b2, "armed"]]);
  assert.equal(all[1].scope, "full", "a branch copy with another core text scopes every item");
});

test("CP-13: a check is stepped only once its arms are recorded; an arm that throws fails it and aborts every arm made", async () => {
  for (const throwAt of [1, 2]) {
    const env = newEnv();
    addGolden(env);
    const v0 = await pack(env);
    await tick(env, v0);
    const v1 = await pack(env, { sheets: { [T]: "\n\nA synthetic edit." } });
    const batch = env.DB.batch.bind(env.DB);
    let calls = 0;
    env.DB.batch = async (stmts) => { calls += 1; if (calls === throwAt) throw new Error("synthetic D1 error"); return batch(stmts); };
    const r = await tick(env, v1);
    env.DB.batch = batch;
    assert.equal(r.discover.made[0].status, "aborted", JSON.stringify(r));
    const [c] = checks(env);
    assert.deepEqual([c.status, c.verdict], ["aborted", null]);
    assert.match(JSON.parse(c.summary).error, /arming failed: synthetic D1 error/);
    assert.equal(n(env, "SELECT COUNT(*) AS n FROM replays WHERE status = 'armed'"), 0, `no arm left armed (throw on arm ${throwAt})`);
    assert.equal(n(env, "SELECT COUNT(*) AS n FROM replays"), throwAt - 1);
    await tick(env, v1);
    assert.equal(checks(env).length, 1, "seen once: no second check");
    assert.equal(checks(env)[0].status, "aborted", "never finished as clean");
  }
  // A row still arming is left alone, then failed once stale; an armed row whose arm ids are missing is aborted, and
  // the arms tagged with it are aborted too.
  const env = newEnv({ COMPARE_CHECKS: "dry" });
  const now = Date.now();
  const ins = (id, status, at) => env.DB.db.prepare(`INSERT INTO compare_checks (id, universe_id, purpose, source, base_version, new_version, scope, status, created_at)
    VALUES (?1, 'u1', 'check', 'admin', 'r-000000000001', 'r-000000000002', 'sheets', ?2, ?3)`).run(id, status, new Date(at).toISOString());
  ins("ck-syn-arming", "arming", now - 60_000);
  ins("ck-syn-stale", "arming", now - C.ARMING_STALE_MS - 60_000);
  ins("ck-syn-noids", "armed", now - 60_000);
  addGolden(env);
  const orphan = await RP.armTest(env, { version: R.RUBRIC_VERSION, ids: rows(env, "SELECT id FROM golden_items").map((x) => x.id), compareId: "ck-syn-noids", now });
  assert.ok(orphan.ok, JSON.stringify(orphan));
  const r = await tick(env, R.RUBRIC_VERSION, now);
  assert.deepEqual(r.advance.map((x) => [x.id, x.status]).sort(), [["ck-syn-noids", "aborted"], ["ck-syn-stale", "aborted"]]);
  const st = Object.fromEntries(rows(env, "SELECT id, status, verdict FROM compare_checks").map((x) => [x.id, [x.status, x.verdict]]));
  assert.deepEqual(st, { "ck-syn-arming": ["arming", null], "ck-syn-stale": ["aborted", null], "ck-syn-noids": ["aborted", null] });
  assert.equal(rows(env, "SELECT status FROM replays WHERE id = ?", orphan.replay_id)[0].status, "aborted", "the arm tagged with the check is aborted");
});

test("CP-14: after a rollback the next version's base is the version rolled back to, not the rolled-back one", async () => {
  const env = newEnv();
  addGolden(env);
  const v0 = await pack(env);
  await tick(env, v0);
  const v1 = await pack(env, { sheets: { [T]: "\n\nA synthetic edit." } });
  await tick(env, v1);
  await gradeAll(env, () => 50, { max: 1 }); // v1's check has graded a card: it is not folded
  await tick(env, v0); // rolled back
  const v2 = await pack(env, { sheets: { [T]: "\n\nA synthetic edit.\n\nAnd another." } });
  await tick(env, v2);
  const all = checks(env);
  assert.deepEqual(all.map((c) => [c.base_version, c.new_version]), [[v0, v1], [v0, v2]], "v2 is measured against v0, live just before it");
  assert.deepEqual(rows(env, "SELECT version FROM compare_live"), [{ version: v2 }]);
  // A version that went live while the checks were off is adopted, not compared with itself.
  const off = { ...env, COMPARE_CHECKS: "off", COMPARE_WATCH: "on" };
  const v3 = await pack(env, { sheets: { [T]: "\n\nA third edit." } });
  await C.compareTick(off, { live: v3 });
  await tick(env, v3);
  assert.equal(checks(env).length, 2, "no check of v3 against itself");
});

test("CP-15: the 72-hour watch opens on a core change with the checks off or dry, and when the check fails", async () => {
  for (const mode of ["off", "dry", "on"]) {
    const env = newEnv({ COMPARE_CHECKS: mode, COMPARE_WATCH: "on" });
    addGolden(env);
    const v0 = await pack(env);
    await tick(env, v0);
    const v1 = await pack(env, { core: "\n\nA synthetic shared rule." });
    const batch = env.DB.batch.bind(env.DB);
    if (mode === "on") env.DB.batch = async () => { throw new Error("synthetic D1 error"); };
    await tick(env, v1);
    env.DB.batch = batch;
    const w = rows(env, "SELECT kind, change, hours, check_id, status FROM compare_watches");
    assert.deepEqual(w.map((x) => [x.kind, x.change, x.hours, x.status]), [["rubric", v1, 72, "open"]], mode);
    assert.equal(Boolean(w[0].check_id), mode !== "off", "linked to its check when one was made");
    await tick(env, v1);
    assert.equal(n(env, "SELECT COUNT(*) AS n FROM compare_watches"), 1, "once");
    // A sheet-only change opens none.
    const v2 = await pack(env, { core: "\n\nA synthetic shared rule.", sheets: { [T]: "\n\nAn edit." } });
    await tick(env, v2);
    assert.equal(n(env, "SELECT COUNT(*) AS n FROM compare_watches"), 1, `${mode}: a sheet change opens no watch`);
  }
});

test("CP-16: R1 is red once the new version left a card ungraded in its arm and its confirm arm; once only, worth a look", () => {
  const v = (score) => ({ score, band: "digest", at: "2026-01-05T00:00:00Z", key: "k", live: 0 });
  const card = (base, nw, tried, over = {}) => ({ label: "A", code: "A", golden_id: 1, class: "anchor", basis: "rule", ticker: T, own: true, lo: 40, hi: 70, duplicate: false,
    base: base.map(v), new: nw.map(v), failed: { base: 0, new: nw.length ? 0 : tried.new }, tried, ...over });
  const once = C.judgeCheck([card([50], [], { base: 1, new: 1 })]);
  assert.deepEqual([once.verdict, once.red], ["look", []]);
  assert.match(once.look.join(" "), /R1 incomplete under the new version, not re-tried: A/);
  const twice = C.judgeCheck([card([50, 50], [], { base: 2, new: 2 })]);
  assert.deepEqual([twice.verdict, twice.red], ["red", ["R1 incomplete under the new version: A"]]);
  assert.equal(C.judgeCheck([card([50], [], { base: 1, new: 2 }, { own: false, ticker: T2, hi: 30, lo: 0 })]).verdict, "clean", "an out-of-scope pair needs no grade");
  // A card with no grade on one side triggers a confirm of that side.
  const need = C.confirmNeeds([card([50, 50], [], { base: 1, new: 1 }), card([], [50, 50], { base: 1, new: 1 })]);
  assert.deepEqual([need.triggered, need.base.length, need.new.length], [2, 1, 1]);
  // The bootstrap swaps the tries with the arms: the side ungraded twice is red only when it is drawn as the new side.
  const rate = C.falseRedRate([card([], [50, 50], { base: 2, new: 1 })], { noiseOf: () => 7, iterations: 40 });
  assert.ok(rate > 0 && rate < 1, String(rate));
});
