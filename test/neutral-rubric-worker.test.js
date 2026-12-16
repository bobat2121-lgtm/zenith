// A Worker built from the made-up copy (tickers TST, TS, TS.B, T2T), and the same Worker without a
// rubric: one version from the build, the Worker's rule manifest and the stored-copy code; tickers
// with a dot or a digit through claim, grade, feed and the sheet route; and the 409 that refuses
// every rubric, claim, grade and headline route before anything is written.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import { TICKERS, copyRoot, drop, build, bundle } from "./helpers/neutral-rubric.js";
import { loadRubric, versionOfParts } from "../scripts/rubric-hash.mjs";

hookJsonImports();
const roots = [];
after(() => roots.forEach(drop));
function makeCopy(rubricArgs) {
  const root = copyRoot({ worker: true });
  roots.push(root);
  for (const [script, args] of [["build-rubric.mjs", rubricArgs], ["build-calendar.mjs", []], ["build-relations.mjs", []]]) {
    const r = build(root, script, args, { from: root });
    assert.equal(r.status, 0, `${script}: ${r.out}`);
  }
  return root;
}
const load = (root, f) => import(pathToFileURL(join(root, "worker", "src", f)).href);
const env = () => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS });
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
let seq = 0;
function item(e, ticker, source) {
  const n = ++seq;
  return Number(e.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, attempts)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'pending', 0)`).run(n, source, ticker, `https://example.com/syn/${n}`, `Synthetic item ${n}`, ago(3), ago(2), ago(2)).lastInsertRowid);
}
function auxItem(e) {
  const n = ++seq;
  return Number(e.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state, attempts, coverage_subject)
    VALUES (?, 'syn_aux', 'example_gliders', 'Example Gliders', 'private', ?, ?, ?, ?, ?, 'pending', 0, 0)`).run(n, `https://example.com/syn/aux/${n}`, `Synthetic aux ${n}`, ago(3), ago(2), ago(2)).lastInsertRowid);
}
const grade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });

const filled = makeCopy(["--strict-sheets"]);
const { default: worker } = await load(filled, "index.js");
const R = await load(filled, "rubric.generated.js");

test("one version from the build, the Worker's manifest and the stored-copy code, with TS beside TS.B", async () => {
  const { ruleManifest } = await load(filled, "ledger.js");
  const T = await load(filled, "rubric-text.js");
  const m = await ruleManifest();
  assert.equal(m.coverage.version, R.RUBRIC_VERSION);
  assert.deepEqual(m.coverage.scopes.map((s) => s.scope), ["core", ...TICKERS.map((t) => `sheet:${t}`), "peers", "match"]);
  // Rebuilt from what the manifest holds, in its order, and from the bundle in the stored-copy order.
  const body = Object.fromEntries(m.coverage.scopes.map((s) => [s.scope, s.body]));
  const sheets = Object.fromEntries(m.coverage.scopes.filter((s) => s.scope.startsWith("sheet:")).map((s) => [s.scope.slice(6), s.body]));
  const parts = { core: body.core, companies: sheets, peers: body.peers, matchText: body.match };
  assert.equal(await T.versionOfParts(parts), R.RUBRIC_VERSION);
  assert.equal(await T.versionOfParts({ ...parts, companies: Object.fromEntries(T.sortedSheets(R.COMPANIES)) }), R.RUBRIC_VERSION);
  assert.equal(versionOfParts(parts), R.RUBRIC_VERSION, "the grader's checkout hashes the same");
  assert.deepEqual(Object.keys(loadRubric(filled).companies), [...TICKERS].sort(), "sorted by ticker, not by file name");
  assert.deepEqual(["TS.md", "TS.B.md"].sort(), ["TS.B.md", "TS.md"], "file names sort the other way round");
});

test("a digits-only ticker hashes alike in the build and the Worker, although an object lists it first", async () => {
  const T = await load(filled, "rubric-text.js");
  const companies = { TST: "# TST", 700: "# 700", "TS.B": "# TS.B" };
  const sorted = Object.fromEntries(T.sortedSheets(companies));
  const parts = { core: "# Core", companies: sorted, peers: "", matchText: "{}" };
  assert.equal(await T.versionOfParts(parts), versionOfParts(parts));
  assert.match(T.versionText(parts), /#700\n# 700\n#TS\.B\n# TS\.B\n#TST\n/);
});

test("a ticker with a dot or a digit is claimed, graded, shown and served its sheet", async () => {
  const e = env();
  const ids = { "TS.B": item(e, "TS.B", "syn_tsb"), T2T: item(e, "T2T", "syn_t2t"), TST: item(e, "TST", "syn_tst") };
  const claim = await request(worker, e, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 10, run_id: "syn_run" } });
  assert.equal(claim.status, 200);
  assert.deepEqual(claim.body.items.map((i) => i.ticker).sort(), ["T2T", "TS.B", "TST"]);
  const r = await request(worker, e, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.body.claim_id, run_id: "syn_run", model: "syn-model",
    grades: Object.entries(ids).map(([t, id]) => grade(id, { ticker: t })) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(e.DB.rows("SELECT ticker, rubric_version FROM grades ORDER BY ticker").map((g) => [g.ticker, g.rubric_version]),
    ["T2T", "TS.B", "TST"].map((t) => [t, R.RUBRIC_VERSION]));
  const feed = await request(worker, e, "GET", "/v1/feed?days=7", { role: "app" });
  assert.equal(feed.status, 200);
  for (const t of ["TS.B", "T2T"]) assert.ok(JSON.stringify(feed.body).includes(`"ticker":"${t}"`), `${t} in the feed`);
  for (const t of TICKERS) {
    const s = await request(worker, e, "GET", `/v1/rubric/${t}`, { role: "grader" });
    assert.deepEqual([s.status, s.body.ticker, s.body.sheet], [200, t, R.COMPANIES[t]]);
  }
});

test("a second grade for another covered ticker is stored when that ticker holds a dot or a digit", async () => {
  const e = env();
  const id = item(e, "TST", "syn_tst");
  const claim = await request(worker, e, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 10, run_id: "syn_run" } });
  const r = await request(worker, e, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.body.claim_id, run_id: "syn_run", model: "syn-model",
    grades: [grade(id, { ticker: "TST" }), ...["T2T", "TS.B"].map((t) => grade(`${id}#${t}`, { ticker: t, flags: ["reason:material", `also:${t}`] }))] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(e.DB.rows("SELECT item_id, ticker FROM grades ORDER BY ticker").map((g) => [g.item_id, g.ticker]), [[id, "T2T"], [id, "TS.B"], [id, "TST"]]);
});

const SEVEN = [["GET", "/v1/rubric"], ["GET", "/v1/rubric/TST"], ["GET", "/v1/rubric/aux"], ["GET", "/v1/rubric/peers"], ["POST", "/v1/queue/claim"],
  ["POST", "/v1/grades"], ["POST", "/v1/aux/claim"], ["POST", "/v1/aux/grades"], ["POST", "/v1/headlines/claim"], ["POST", "/v1/headlines"]];

test("without a rubric every rubric, claim, grade and headline route answers 409 and writes nothing", async () => {
  const root = makeCopy(["--empty"]);
  const { default: bare } = await load(root, "index.js");
  assert.equal(bundle(root).RUBRIC_VERSION, "none");
  const e = env();
  const id = item(e, "TST", "syn_tst"), aux = auxItem(e);
  const tables = e.DB.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const snapshot = () => JSON.stringify(tables.map((t) => [t, e.DB.rows(`SELECT * FROM "${t}"`)]));
  const before = snapshot();
  let statements = 0;
  const prepare = e.DB.prepare.bind(e.DB);
  e.DB.prepare = (sql) => { statements++; return prepare(sql); };
  for (const role of ["grader", "admin"]) {
    for (const [method, path] of SEVEN) {
      const body = method === "GET" ? undefined : { limit: 5, run_id: "syn_run", claim_id: "syn_claim", grades: [grade(path.includes("aux") ? aux : id)], headlines: [] };
      const r = await request(bare, e, method, path, { role, body });
      assert.deepEqual([r.status, r.body], [409, { error: "no_rubric" }], `${role} ${method} ${path}`);
    }
  }
  assert.equal(statements, 0, "refused before any statement");
  assert.equal(snapshot(), before, "no item, run or ledger row changed");
  // Who may ask still comes first: a wrong role 403, no token 401.
  for (const [method, path] of SEVEN) {
    const anon = await bare.fetch(new Request(`https://zenith.test${path}`, { method, body: method === "GET" ? undefined : "{}" }), e);
    assert.equal(anon.status, 401, path);
    assert.equal((await request(bare, e, method, path, { role: "app", body: method === "GET" ? undefined : {} })).status, 403, path);
  }
  // The rest of the Worker still answers.
  assert.equal((await request(bare, e, "GET", "/v1/feed", { role: "app" })).status, 200);
  assert.equal((await request(bare, e, "GET", "/v1/recent?ticker=TST", { role: "grader" })).status, 200);
});

test("the refusal reads both spellings of no version, and an empty core", async () => {
  const { hasRubric, noRubric } = await load(filled, "rubric-ready.js");
  assert.equal(noRubric(), null);
  assert.ok(hasRubric({ version: "r-000000000000", core: "x" }));
  for (const o of [{ version: "none", core: "x" }, { version: "r-none", core: "x" }, { version: "r-000000000000", core: "" }]) assert.equal(hasRubric(o), false);
});

test("a stored copy of the rubric keeps the sheets of tickers with a dot or a digit, from the bundle and from an upload", async () => {
  const e = env();
  const P = await load(filled, "packs.js");
  e.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, title, url, published, first_seen, first_seen_rule, excerpt, excerpt_status, expect, active, added_at)
    VALUES ('SYN1', 'anchor', 'rule', 'TS.B', 'syn_tsb', 'Synthetic golden', 'https://example.com/syn/gold', ?, ?, 'published_plus_1h', 'Synthetic', 'ok', '{"TS.B":[40,60]}', 1, ?)`)
    .run(ago(90), ago(89), ago(1));
  e.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_idle', ?, ?, 0)").run(ago(0.1), ago(0.1));
  const armed = await request(worker, e, "POST", "/v1/admin/replay", { body: { action: "arm", kind: "baseline" } });
  assert.equal(armed.status, 200, JSON.stringify(armed.body));
  const pack = await P.loadPack(e.DB, R.RUBRIC_VERSION);
  assert.equal(pack?.ok, true, pack?.reason);
  assert.deepEqual(pack.companies, R.COMPANIES);
  // The same parts uploaded to a Worker that holds none: the keys pass and the parts hash to the version.
  const other = env();
  const body = { version: R.RUBRIC_VERSION, core: R.CORE, sheets: R.COMPANIES, peers: R.PEERS, match: JSON.stringify(R.MATCH), label: "syn copy", dry_run: true };
  const up = await request(worker, other, "POST", "/v1/admin/packs", { body });
  assert.deepEqual([up.status, up.body.version, up.body.sheets], [200, R.RUBRIC_VERSION, TICKERS.length], JSON.stringify(up.body));
  for (const bad of ["t-1", "TS-B", ".TS", "ABCDEFGHIJK"]) {
    assert.match((await request(worker, other, "POST", "/v1/admin/packs", { body: { ...body, sheets: { ...R.COMPANIES, [bad]: "x" } } })).body.error, /is not a ticker/, bad);
  }
});
