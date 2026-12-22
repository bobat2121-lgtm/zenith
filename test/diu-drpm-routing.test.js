// The DIU open-solicitations and DRPM RAS sources in the catalog. DIU's page is read by two keys that share its list:
// diu_solicitations_unmanned (challenges about unmanned or autonomous systems) is a coverage_program source, so its
// items reach Coverage with no covered company named; diu_solicitations (every other challenge) and drpm_ras_dvids are
// not, so their unnamed items are graded on the Auxiliary page under the office and only an item that names a covered
// company is Coverage's. The same opening often arrives through several of these sources and the pn_ feeds under
// different tickers or entities: the floor look-back finds it, so it is graded as new once a page. Titles, project
// numbers and URLs are made up.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";
import { cliHarness } from "./helpers/grader-cli.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { default: COVERED } = await import("../worker/src/covered.json");
const { default: AUX } = await import("../worker/src/aux-sources.json");
const { ingest, coverageOwner } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");

const PROGRAM_KEY = "diu_solicitations_unmanned";
const KEYS = ["diu_solicitations", "drpm_ras_dvids"];
const AFFECTS = ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS", "AXON", "PDYN"];
const SWARM = "DIU open solicitation (Prize Challenge): Synthetic Swarm Trial, closes 2099-01-31";
const OPENING = "DIU open solicitation (Prize Challenge): Synthetic Battery Trial, closes 2099-01-31";
const RELEASE = "Synthetic portfolio office opens a prize challenge for uncrewed boats";
const HOUR = 3_600_000;
const at = (h) => new Date(Date.now() - h * HOUR).toISOString();
const newEnv = () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ROUTE_NAMED: "on", ...TOKENS };
  env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return env;
};
const get = async (env, path) => {
  const r = await request(worker, env, "GET", path, { role: "grader" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test("the catalog carries the sources as program channels for the drone and autonomy names; only the unmanned half of DIU's page is coverage_program", () => {
  assert.deepEqual(COVERED.counterparty[PROGRAM_KEY], { role: "program", affects: AFFECTS, coverage_program: true });
  assert.equal(AUX.sources[PROGRAM_KEY].coverage_program, true);
  for (const k of KEYS) {
    assert.deepEqual(COVERED.counterparty[k], { role: "program", affects: AFFECTS }, k);
    assert.equal(AUX.sources[k].status, "program", k);
    assert.equal(AUX.sources[k].coverage_program, undefined, k);
  }
  for (const k of ["diu_solicitations", PROGRAM_KEY]) {
    assert.equal(AUX.sources[k].entity, AUX.sources.diu.entity, `${k}: one DIU entity, so aux-recent finds every DIU source`);
    assert.equal(AUX.sources[k].record, true, k);
  }
});

test("ingest, ROUTE_NAMED on: an unnamed unmanned challenge is Coverage's; any other unnamed one is an Auxiliary row under the office; one naming a covered company is Coverage's", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: "diu_solicitations", title: OPENING, url: "https://example.com/c/1", first_seen: at(1), published: at(1), body: "First seen on the open list today." },
    { source_key: "drpm_ras_dvids", title: RELEASE, url: "https://example.com/c/2", first_seen: at(1), published: at(3), body: "The office opened a prize challenge." },
    { source_key: "drpm_ras_dvids", title: "Red Cat joins a synthetic uncrewed boat trial", url: "https://example.com/c/3", first_seen: at(1), published: at(3), body: "Red Cat joined." },
    { source_key: PROGRAM_KEY, title: SWARM, url: "https://example.com/c/4", first_seen: at(1), published: at(1), body: "First seen on the open list today." },
  ]);
  await ingest(env);
  await ingestAux(env);
  const aux = env.DB.rows("SELECT source_key, entity_name, status, affects, state FROM aux_items WHERE url LIKE 'https://example.com/c/%' ORDER BY url").map((x) => ({ ...x }));
  assert.deepEqual(aux.map((x) => [x.source_key, x.status, x.affects, x.state]), KEYS.map((k) => [k, "program", AFFECTS.join(","), "pending"]));
  assert.equal(aux[0].entity_name, "DIU");
  const cov = env.DB.rows("SELECT source_key, ticker, affects, state FROM items WHERE url LIKE 'https://example.com/c/%' AND state != 'skipped' ORDER BY url").map((x) => ({ ...x }));
  assert.deepEqual(cov.map((x) => [x.source_key, x.ticker, x.state]), [["drpm_ras_dvids", "RCAT", "pending"], [PROGRAM_KEY, "RCAT", "pending"]]);
  assert.equal(cov[1].affects, AFFECTS.join(","));
  assert.deepEqual(coverageOwner({ source_key: "diu_solicitations", title: "DIU opens a synthetic trial with Red Cat", url: "https://example.com/c/5" }, { on: true }), { owns: true });
});

const covGrade = (item_id, over = {}) => ({ item_id, score: 70, why: "DIU opened a synthetic swarm challenge.", read_source: true, confidence: 0.8,
  rung: "permission", event_type: "pre_award", status: "pre_award", flags: ["reason:material", "floor:new_challenge"], ...over });
const submitCov = async (env, grades) => {
  const r = await request(worker, env, "POST", "/v1/grades", { role: "admin", body: { grades } });
  assert.equal(r.body.accepted, grades.length, JSON.stringify(r.body));
};

test("Coverage: one opening through DIU's page and a program feed under another ticker: the floor look-back finds the graded one, the copy is its duplicate and one card shows", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: PROGRAM_KEY, title: SWARM, url: "https://example.com/d/1", first_seen: at(3), published: at(3), body: "Synthetic Swarm Trial, project SYN00001." },
    { source_key: "pn_defensescoop", title: "[PDYN] Innovation office launches Synthetic Swarm Trial", url: "https://example.com/d/2", first_seen: at(1), published: at(2), body: "The office opened the Synthetic Swarm Trial." },
  ]);
  await ingest(env);
  const id = Object.fromEntries(env.DB.rows("SELECT id, ticker, source_key FROM items WHERE state = 'pending'").map((x) => [x.source_key, x]));
  assert.deepEqual([id[PROGRAM_KEY].ticker, id.pn_defensescoop.ticker], ["RCAT", "PDYN"], "two sources, two tickers");
  const [first, copy] = [id[PROGRAM_KEY].id, id.pn_defensescoop.id];
  assert.deepEqual((await get(env, "/v1/recent?floor=new_challenge&days=60")).items, [], "nothing graded yet");
  await submitCov(env, [covGrade(first)]);
  assert.deepEqual((await get(env, "/v1/recent?ticker=PDYN&days=60")).items, [], "the copy's own ticker does not show the opening");
  const found = await get(env, "/v1/recent?floor=new_challenge&days=60");
  assert.deepEqual([found.floor, found.days, found.items.map((i) => [i.item_id, i.ticker, i.source_key, i.score])], ["new_challenge", 60, [[first, "RCAT", PROGRAM_KEY, 70]]]);
  await submitCov(env, [covGrade(copy, { score: null, band: "duplicate", flags: ["reason:duplicate", `dup_of:${first}`, "floor:new_challenge"], dup_of: String(first) })]);
  assert.deepEqual((await get(env, "/v1/recent?floor=new_challenge&days=60")).items.map((i) => i.item_id), [first], "a duplicate is never listed as an opening");
  const feed = await request(worker, env, "GET", "/v1/feed?min_score=60", { role: "app" });
  assert.deepEqual(feed.body.items.map((i) => i.item_id), [first]);
});

test("Coverage: a prize-challenge result naming only outside winners has no Auxiliary copy; its own grade takes 65 and the look-back finds it for the copy under another ticker", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: "pn_wargov_releases", title: "Synthetic office names Example Aero, Sample Robotics and Test Autonomy winners of its orchestrator prize challenge", url: "https://example.com/w/1", first_seen: at(3), published: at(4), body: "The three firms won the synthetic prize challenge for drone-orchestration software." },
    { source_key: "pn_defensescoop", title: "[PDYN] Three firms win the synthetic orchestrator prize challenge", url: "https://example.com/w/2", first_seen: at(1), published: at(2), body: "Example Aero, Sample Robotics and Test Autonomy won." },
  ]);
  await ingest(env);
  await ingestAux(env);
  const rows = Object.fromEntries(env.DB.rows("SELECT id, ticker, source_key FROM items WHERE state = 'pending'").map((x) => [x.source_key, x]));
  const [first, copy] = [rows.pn_wargov_releases, rows.pn_defensescoop];
  assert.notEqual(first.ticker, copy.ticker);
  assert.equal(env.DB.rows("SELECT id FROM aux_items WHERE url LIKE 'https://example.com/w/%' AND state = 'pending'").length, 0, "Coverage holds the only copy");
  const win = { score: 65, why: "Synthetic office named Example Aero, Sample Robotics and Test Autonomy winners; no amount stated.", rung: "money", event_type: "award", status: "awarded",
    flags: ["reason:material", "floor:unmanned_award", "multi_award"] };
  const low = await request(worker, env, "POST", "/v1/grades", { role: "admin", body: { grades: [covGrade(first.id, { ...win, score: 12, flags: ["reason:out_of_scope", "floor:unmanned_award"] })] } });
  assert.match(JSON.stringify(low.body.rejected), /below floor:unmanned_award \(65/);
  await submitCov(env, [covGrade(first.id, win)]);
  assert.deepEqual((await get(env, "/v1/recent?floor=unmanned_award&days=60")).items.map((i) => [i.item_id, i.ticker, i.score]), [[first.id, first.ticker, 65]]);
});

test("Coverage look-back: a regrade that drops the floor leaves the list, a #T grade of the same pass counts, days and unknown floors are checked", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: PROGRAM_KEY, title: SWARM, url: "https://example.com/e/1", first_seen: at(3), published: at(3), body: "x" },
    { source_key: PROGRAM_KEY, title: `${SWARM} two`, url: "https://example.com/e/2", first_seen: at(24 * 5), published: at(24 * 5), body: "x" },
  ]);
  await ingest(env);
  const ids = env.DB.rows("SELECT id FROM items ORDER BY nm_first_seen DESC").map((x) => x.id);
  await submitCov(env, ids.map((i) => covGrade(i)));
  await submitCov(env, [covGrade(`${ids[0]}#ONDS`, { ticker: "ONDS", score: 78, flags: ["reason:material"] })]);
  const list = async (days) => (await get(env, `/v1/recent?floor=new_challenge&days=${days}`)).items.map((i) => i.item_id);
  assert.deepEqual(await list(60), ids, "listed when the shown grade is another ticker's");
  assert.deepEqual(await list(2), [ids[0]]);
  env.DB.db.prepare("INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, graded_at) SELECT id, ticker, 'syn-2', 'r', 'm', 30, 'reject', 'x', 1, 0.5, '[\"reason:material\"]', ? FROM items WHERE id = ?").run(at(0), ids[1]);
  env.DB.db.prepare("UPDATE items SET grade_id = (SELECT MAX(id) FROM grades WHERE item_id = items.id) WHERE id = ?").run(ids[1]);
  assert.deepEqual(await list(60), [ids[0]]);
  for (const path of ["/v1/recent?floor=syn_none", "/v1/aux/recent?floor=syn_none"]) {
    assert.equal((await request(worker, env, "GET", path, { role: "grader" })).status, 400, `${path}: never an empty list that reads as no copy`);
  }
});

test("Auxiliary: one opening through DIU's page and the DVIDS feed: found under any entity, the copy is its duplicate", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: "drpm_ras_dvids", title: RELEASE, url: "https://example.com/f/1", first_seen: at(3), published: at(3), body: "x" },
    { source_key: "diu_solicitations", title: "DIU open solicitation: the synthetic portfolio office's boat challenge", url: "https://example.com/f/2", first_seen: at(1), published: at(1), body: "x" },
  ]);
  await ingest(env);
  await ingestAux(env);
  const id = Object.fromEntries(env.DB.rows("SELECT id, source_key FROM aux_items WHERE state = 'pending'").map((x) => [x.source_key, x.id]));
  const [first, copy] = [id.drpm_ras_dvids, id.diu_solicitations];
  const submit = async (over) => {
    const r = await request(worker, env, "POST", "/v1/aux/grades", { role: "admin", body: { run_id: "syn-run", grades: [{ item_id: first, entity: "DRPM RAS", score: 70, band: "digest",
      event_type: "program", why: "The office opened a synthetic boat challenge.", reads_through: [], flags: ["reason:material", "floor:new_challenge"], confidence: 0.8, read_source: true, ...over }] } });
    assert.equal(r.body.accepted, 1, JSON.stringify(r.body));
  };
  const list = async (q) => (await get(env, `/v1/aux/recent?${q}&days=60`)).items.map((i) => i.item_id);
  await submit({});
  assert.deepEqual(await list("entity=DIU"), [copy], "the office look-back alone shows only the ungraded copy");
  assert.deepEqual(await list("floor=new_challenge"), [first]);
  assert.deepEqual(await list("entity=DIU&floor=new_challenge"), []);
  await submit({ item_id: copy, entity: "DIU", score: null, band: "duplicate", dup_of: first, flags: ["reason:duplicate", "floor:new_challenge"] });
  assert.deepEqual(await list("floor=new_challenge"), [first]);
});

test("grader CLI: recent and aux-recent take floor:<id>", async () => {
  const cli = await cliHarness();
  try {
    const row = { item_id: 5, first_seen: "2026-01-05T01:00:00Z", source_key: "syn_feed", title: "Synthetic swarm challenge opens", band: "digest", score: 70 };
    const cases = [["recent", "/v1/recent", { ...row, ticker: "TST" }, /^1 item\(s\), any ticker, graded with floor:new_challenge in the last 60 days:\n- item_id=5 2026-01-05 digest 70 \[TST syn_feed\] Synthetic swarm challenge opens\n$/],
      ["aux-recent", "/v1/aux/recent", { ...row, entity: "DIU" }, /^1 auxiliary item\(s\), any entity, graded with floor:new_challenge in the last 60 days:\n- item_id=5 2026-01-05 digest 70 \[DIU syn_feed\] Synthetic/]];
    for (const [cmd, path, item, want] of cases) {
      const out = await cli.runCli([cmd, "floor:new_challenge", "60"], { checkout: cli.checkout(), routes: { [`GET ${path}`]: { status: 200, json: { days: 60, items: [item] } } } });
      assert.match(out.stdout, want);
      assert.deepEqual(out.requests.map((r) => [r.path, r.query]), [[path, "days=60&floor=new_challenge&limit=200"]]);
    }
  } finally { await cli.close(); }
});
