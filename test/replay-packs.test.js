// Evaluation redesign step 2 (synthetic fixtures only): sealed rubric copies (packs.js, migrations 0054 and
// 0055) and the drained-tail rule (replay.js REPLAY_TAIL). PK-1 the Worker's hash reproduces the bundle's
// version and a second, uploaded version; PK-2 a rubric deploy leaves an armed test armed and claimable;
// PK-3 a tampered copy is refused; PK-4 the upload route and a candidate armed on an uploaded copy; PK-5 the
// seal; PK-6 the drained tail; PK-7 fail-open before 0055; PK-8 the switches off give today's behaviour.
// Tickers are picked from the bundled covered list at run time; titles, sources and URLs are synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { hookJsonImports, zenithDb, FakeD1, TOKENS, request } from "./helpers/worker-env.js";
import { loadWorker } from "./helpers/worker.js";
import { versionOfParts as nodeVersionOfParts, loadRubric, versionOf } from "../scripts/rubric-hash.mjs";
import { packBody } from "../scripts/rubric-pack.mjs";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { versionOfParts, sortedSheets } = await import("../worker/src/rubric-text.js");
const { industryOf } = await import("../worker/src/industry-links.js");
const { parseFloors } = await import("../worker/src/lib.js");
const P = await import("../worker/src/packs.js");
const { EVIDENCE_SEAL_TRIGGERS } = await import("../worker/src/ledger.js");
const { REPLAY_RUN_CLAIMS, REPLAY_BOX_MINUTES } = await import("../worker/src/replay.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const T = COVERED.tickers.find((t) => /^[A-Z]{3,5}$/.test(t) && R.COMPANIES[t]);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const newEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, ...extra });
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const MIN = 60_000;
const sha = (s) => createHash("sha256").update(s).digest("hex");

let gid = 0, rowid = 0;
function addGolden(env, over = {}) {
  const n = ++gid;
  const g = { code: `PK${n}`, class: "anchor", basis: "rule", ticker: T, title: `Synthetic golden item ${n}`, expect: { [T]: [40, 60] }, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, ?, ?, ?, 'syn_src', NULL, NULL, ?, ?, '2026-01-05T00:00:00Z',
      '2026-01-05T01:00:00Z', 'published_plus_1h', 'Synthetic excerpt text.', 'ok', NULL, ?, NULL, NULL, 1, ?)`)
    .run(g.code, g.class, g.basis, g.ticker, g.title, `https://example.com/g/${n}`, JSON.stringify(g.expect), iso()).lastInsertRowid);
}
const run = (env, id, { claimed = 0, graded = 0 } = {}) =>
  env.DB.db.prepare("INSERT OR REPLACE INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES (?, ?, ?, ?, ?)").run(id, iso(), iso(), claimed, graded);
function addLive(env) {
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_live_src', ?, ?, 'Synthetic live item', ?, 0, ?, 'pending')`).run(++rowid, T, `https://example.com/live/${rowid}`, iso(), iso()).lastInsertRowid);
}
function addAux(env) {
  env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts, coverage_subject)
    VALUES (?, 'syn_aux_src', 'synthco', 'Synthco', 'private', ?, 'Synthetic aux item', ?, ?, 'pending', 0, 0)`).run(++rowid, `https://example.com/a/${rowid}`, iso(), iso());
}
const arm = (env, body = {}, w = worker) => request(w, env, "POST", "/v1/admin/replay", { body: { action: "arm", kind: "baseline", ...body } });
const claim = async (env, body = {}, w = worker, extraEnv = {}) => (await request(w, { ...env, ...extraEnv }, "POST", "/v1/replay/claim", { role: "grader",
  body: { limit: 10, run_id: "syn_run_tail", local: { live: R.RUBRIC_VERSION }, ...body } })).body;
const gr = (item_id, score, flags = ["reason:material"]) => ({ item_id, score, why: "w", read_source: true, confidence: 0.7, flags });
const submit = (env, c, grades, w = worker, runId = "syn_run_tail") => request(w, env, "POST", "/v1/replay/grades", { role: "grader",
  body: { claim_id: c.claim_id, run_id: runId, rubric_version: c.rubric_version, model: "syn-model", grades } });
const armed = (env) => env.DB.rows("SELECT id, status, rubric_version, summary FROM replays ORDER BY armed_at DESC LIMIT 1")[0];

// A worker whose bundle is a later rubric (a deploy of a rubric change): another version and core text.
const MOVED = "r-0000000de910";
const movedWorker = () => loadWorker({ patch: (f, code) => (f === "rubric.generated.js"
  ? code.replace(`export const RUBRIC_VERSION = ${JSON.stringify(R.RUBRIC_VERSION)};`, `export const RUBRIC_VERSION = ${JSON.stringify(MOVED)};`)
    .replace("export const CORE = \"", "export const CORE = \"A synthetic rule added after the test was armed.\\n")
  : code) });

// A synthetic rubric checkout: core.md with a floors table, one sheet with industry_links, peers, key accounts.
const SYN_CORE = "# Synthetic core\n\n## 6. Event floors\n\n| Event | Rule | Floor |\n|---|---|---|\n| `syn_award` | a synthetic award | 72 |\n\n## 7. Next\n\nText.\n";
const synSheet = (extra = "") => `---\nbase_usd: 100000000\ntiny_usd: 100000\nthesis_drivers: [a]\nopen_items: []\nterms: [Synthco]\nindustry_links:\n  - {id: syn_rule, kind: regulator, area: "synthetic area", actors: "Synthetic Agency", core: true}\n---\n# ${T}\n\nA synthetic sheet.${extra}\n`;
function synRoot(extra = "") {
  const root = mkdtempSync(join(tmpdir(), "zenith-pack-"));
  mkdirSync(join(root, "rubric", "companies"), { recursive: true });
  mkdirSync(join(root, "worker", "src"), { recursive: true });
  writeFileSync(join(root, "rubric", "core.md"), SYN_CORE);
  writeFileSync(join(root, "rubric", "peers.md"), "# Synthetic peers\n");
  writeFileSync(join(root, "rubric", "companies", `${T}.md`), synSheet(extra));
  writeFileSync(join(root, "rubric", "key-accounts.json"), JSON.stringify({ company_names: { [T]: ["Synthco Holdings"] } }));
  writeFileSync(join(root, "worker", "src", "covered.json"), JSON.stringify({ tickers: [T] }));
  return root;
}
const upload = (env, body, role = "admin", w = worker) => request(w, env, "POST", "/v1/admin/packs", { role, body });

test("PK-1: the Worker's hash (crypto.subtle) reproduces the bundled RUBRIC_VERSION and the bundle's floors and industry_links; the stored copy reads back verified", async () => {
  const parts = { core: R.CORE, companies: Object.fromEntries(sortedSheets(R.COMPANIES)), peers: R.PEERS, matchText: JSON.stringify(R.MATCH) };
  assert.equal(await versionOfParts(parts), R.RUBRIC_VERSION);
  assert.equal(nodeVersionOfParts(parts), R.RUBRIC_VERSION, "node:crypto over the same string");
  assert.deepEqual(industryOf(R.COMPANIES).map, R.INDUSTRY);
  const env = newEnv();
  addGolden(env);
  assert.equal((await arm(env)).status, 200);
  const row = env.DB.rows("SELECT * FROM rubric_packs")[0];
  assert.deepEqual([row.universe_id, row.version, row.source], ["u1", R.RUBRIC_VERSION, "bundle"]);
  assert.equal(row.parts, 1 + Object.keys(R.COMPANIES).length + (R.PEERS ? 1 : 0) + 1);
  assert.equal(row.floors_json, JSON.stringify(parseFloors(R.CORE)));
  const p = await P.loadPack(env.DB, R.RUBRIC_VERSION);
  assert.equal(p.ok, true, p.reason);
  assert.deepEqual([p.core, p.peers, p.matchText], [R.CORE, R.PEERS, JSON.stringify(R.MATCH)]);
  assert.deepEqual(p.companies, Object.fromEntries(sortedSheets(R.COMPANIES)));
  // A second version: a synthetic branch copy, hashed by Node (rubric-hash.mjs) and by the Worker alike.
  const root = synRoot();
  try {
    const body = packBody(root, { label: "syn branch" });
    assert.equal(body.version, versionOf(loadRubric(root)));
    const up = await upload(env, body);
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const q = await P.loadPack(env.DB, body.version);
    assert.equal(q.ok, true, q.reason);
    assert.equal(await versionOfParts(q), body.version);
    assert.deepEqual(q.industry, { [T]: { syn_rule: { core: true } } });
    assert.deepEqual(q.floors, { syn_award: { floor: 72, fixed: false, undisclosed: null } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("PK-2: a deploy of a rubric change leaves an armed test armed and claimable from its sealed copy, and validates with the copy's floors", async () => {
  const env = newEnv();
  const ids = [addGolden(env), addGolden(env)];
  run(env, "syn_run_tail");
  assert.equal((await arm(env)).status, 200);
  const moved = await movedWorker();
  // The CLI's checkout is on the new version too. Without {pack: true} it cannot grade a stored copy.
  assert.equal((await claim(env, { local: { live: MOVED } }, moved)).reason, "checkout_mismatch");
  assert.equal(armed(env).status, "armed", "the deploy did not abort the test");
  const c = await claim(env, { local: { live: MOVED }, pack: true }, moved);
  assert.equal(c.items?.length, 2, JSON.stringify(c));
  assert.equal(c.rubric_version, R.RUBRIC_VERSION, "the test's own version, not the bundle's");
  // The pack route serves the copy; its parts hash (Node) to the test's version.
  const pk = await request(moved, env, "GET", `/v1/replay/pack?version=${R.RUBRIC_VERSION}`, { role: "grader" });
  assert.equal(pk.status, 200);
  const parts = { core: "", companies: {}, peers: "", matchText: "" };
  for (const x of pk.body.parts) {
    assert.equal(sha(x.body), x.sha, x.scope);
    if (x.scope === "core") parts.core = x.body; else if (x.scope === "peers") parts.peers = x.body;
    else if (x.scope === "match") parts.matchText = x.body; else parts.companies[x.scope.slice(6)] = x.body;
  }
  parts.companies = Object.fromEntries(sortedSheets(parts.companies));
  assert.equal(nodeVersionOfParts(parts), R.RUBRIC_VERSION);
  assert.equal(parts.core, R.CORE, "the copy is the armed text, not the deployed one");
  const s = await submit(env, c, [gr(ids[0], 50), gr(ids[1], 55)], moved);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.accepted, 2);
  assert.equal(armed(env).status, "done", "the baseline finished on the deployed worker");
  assert.equal((await request(moved, env, "GET", "/v1/replay/pack?version=r-000000000000", { role: "grader" })).status, 404);
  assert.equal((await request(moved, env, "GET", "/v1/replay/pack?version=nope", { role: "grader" })).status, 400);
  assert.equal((await request(moved, env, "GET", `/v1/replay/pack?version=${R.RUBRIC_VERSION}`, { role: "app" })).status, 403);
});

test("PK-3: a tampered copy is refused: the pack route answers 409 and the armed test, no longer bundled, is aborted", async () => {
  for (const [what, tamper] of [
    ["a core text edited in place", (db) => db.db.exec(`DROP TRIGGER ledger_texts_no_update; UPDATE ledger_texts SET body = body || 'x' WHERE sha = (SELECT sha FROM rule_manifests WHERE scope = 'core' AND version = '${R.RUBRIC_VERSION}')`)],
    ["a part repointed to another text", (db) => db.db.exec(`DROP TRIGGER rule_manifests_no_update; UPDATE rule_manifests SET sha = (SELECT sha FROM rule_manifests WHERE scope = 'peers' AND version = '${R.RUBRIC_VERSION}'), chars = (SELECT chars FROM rule_manifests WHERE scope = 'peers' AND version = '${R.RUBRIC_VERSION}') WHERE scope = 'core'`)],
    ["a part removed", (db) => db.db.exec(`DROP TRIGGER rule_manifests_no_delete; DELETE FROM rule_manifests WHERE scope = 'match'`)],
    ["the floors rewritten", (db) => db.db.exec(`DROP TRIGGER rubric_packs_no_update; UPDATE rubric_packs SET floors_json = '{}'`)],
  ]) {
    const env = newEnv();
    addGolden(env);
    run(env, "syn_run_tail");
    assert.equal((await arm(env)).status, 200);
    tamper(env.DB);
    const moved = await movedWorker(); // a fresh isolate: nothing verified in memory
    const pk = await request(moved, env, "GET", `/v1/replay/pack?version=${R.RUBRIC_VERSION}`, { role: "grader" });
    assert.equal(pk.status, 409, `${what}: ${JSON.stringify(pk.body)}`);
    assert.match(pk.body.error, /failed its check/);
    assert.equal((await claim(env, { local: { live: MOVED }, pack: true }, moved)).reason, "none_armed", what);
    const a = armed(env);
    assert.deepEqual([a.status, JSON.parse(a.summary).reason], ["aborted", "rubric_version_not_bundled"], what);
  }
});

test("PK-4: POST /v1/admin/packs stores a branch copy once its parts hash to its version; a candidate armed on it validates with its industry_links", async () => {
  const env = newEnv();
  const root = synRoot();
  try {
    const body = packBody(root, { label: "syn branch <b>" });
    const dry = await upload(env, { ...body, dry_run: true });
    assert.deepEqual([dry.status, dry.body.dry_run, dry.body.version, dry.body.sheets, dry.body.industry_tickers], [200, true, body.version, 1, 1]);
    assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM rubric_packs")[0].n, 0, "a dry run stores nothing");
    assert.match((await upload(env, { ...body, version: "r-000000000000" })).body.error, /the parts hash to r-[0-9a-f]{12}, not r-000000000000: nothing stored/);
    assert.match((await upload(env, { ...body, sheets: { "t-1": "x" } })).body.error, /is not a ticker/);
    assert.match((await upload(env, { ...body, match: "{" })).body.error, /match must be JSON/);
    assert.match((await upload(env, { ...body, core: "" })).body.error, /core must not be empty/);
    assert.equal((await upload(env, body, "grader")).status, 403);
    assert.equal((await upload(env, body, "app")).status, 403);
    const up = await upload(env, body);
    assert.deepEqual([up.status, up.body.ok, up.body.existing, up.body.label], [200, true, false, "syn branch b"]);
    assert.equal((await upload(env, body)).body.existing, true, "a repeat is a no-op");
    const audit = env.DB.rows("SELECT target_id, after_json FROM audit_log WHERE target_id = 'pack_upload'");
    assert.equal(audit.length, 1);
    assert.doesNotMatch(audit[0].after_json, /Synthetic core/, "the audit row holds no rubric text");
    const list = await request(worker, env, "GET", "/v1/admin/packs");
    assert.equal(list.status, 200);
    assert.deepEqual([list.body.sealed, list.body.migrated, list.body.on, list.body.packs.length, list.body.packs[0].source], [true, true, true, 1, "upload"]);
    assert.equal((await request(worker, env, "GET", "/v1/admin/packs", { role: "grader" })).status, 403);
    // A candidate armed on the uploaded copy: claimed with {pack: true}, graded against the copy's industry_links.
    const id = addGolden(env);
    run(env, "syn_run_tail");
    assert.match((await arm(env, { kind: "candidate", version: "r-000000000000" })).body.error, /no verified sealed copy/);
    const a = await arm(env, { kind: "candidate", version: body.version });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.rubric_version, body.version);
    assert.equal((await claim(env, { local: { live: R.RUBRIC_VERSION, candidate: null } })).reason, "checkout_mismatch");
    const c = await claim(env, { local: { live: R.RUBRIC_VERSION, candidate: null }, pack: true });
    assert.equal(c.items?.length, 1, JSON.stringify(c));
    const tooHigh = await submit(env, c, [gr(id, 80, ["reason:material", "industry:syn_rule"])]);
    assert.match(tooHigh.body.rejected[0].error, /industry ladder ceiling: industry:syn_rule .* at most 74/, "the copy's industry_links, not the bundle's");
    const ok = await submit(env, c, [gr(id, 70, ["reason:material", "industry:syn_rule"])]);
    assert.equal(ok.body.accepted, 1, JSON.stringify(ok.body));
    // The copy's floors too: syn_award is floored at 72 in the copy only.
    assert.ok(!("syn_award" in parseFloors(R.CORE)));
  } finally { rmSync(root, { recursive: true, force: true }); }
  // {store: "bundle"} stores the deployed bundle on demand.
  const env2 = newEnv();
  const b = await upload(env2, { store: "bundle" });
  assert.deepEqual([b.status, b.body.version, b.body.source], [200, R.RUBRIC_VERSION, "bundle"]);
});

test("PK-5: the seal: the 12 evidence triggers the ledger expects and the four pack triggers exist; stored copies cannot change", async () => {
  const env = newEnv();
  const names = new Set(env.DB.rows("SELECT name FROM sqlite_master WHERE type = 'trigger'").map((r) => r.name));
  for (const n of [...EVIDENCE_SEAL_TRIGGERS, ...P.PACK_SEAL_TRIGGERS]) assert.ok(names.has(n), n);
  assert.equal(EVIDENCE_SEAL_TRIGGERS.length, 12);
  addGolden(env);
  await arm(env);
  assert.throws(() => env.DB.db.exec("UPDATE rubric_packs SET label = 'x'"), /rubric_packs is append-only/);
  assert.throws(() => env.DB.db.exec("DELETE FROM rubric_packs"), /rubric_packs is append-only/);
  assert.throws(() => env.DB.db.exec("UPDATE rule_manifests SET chars = 0"), /rule_manifests is append-only/);
  assert.throws(() => env.DB.db.exec("DELETE FROM ledger_texts"), /ledger_texts is append-only/);
  // The packs module writes no UPDATE, DELETE or REPLACE.
  const src = readFileSync(new URL("../worker/src/packs.js", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(src, /\b(UPDATE\s+\w+\s+SET|DELETE\s+FROM|REPLACE\s+INTO|DO\s+UPDATE)\b/i);
});

test("PK-6: the drained tail: test claims after a run's live passes, live news first, at most 3 claims and 25 minutes a run, live_first on each grade", async () => {
  const env = newEnv();
  const ids = Array.from({ length: 40 }, () => addGolden(env));
  assert.equal((await arm(env)).status, 200);
  assert.equal((await claim(env)).reason, "busy_run", "no runs row: the coverage claim did not run first");
  run(env, "syn_run_tail", { claimed: 6, graded: 6 });
  // The first claim: a run that graded live news may claim once nothing live is claimable; 29 aux rows are under the guard.
  const live = addLive(env);
  assert.equal((await claim(env)).reason, "live_coverage");
  env.DB.db.prepare("UPDATE items SET state = 'graded' WHERE id = ?").run(live);
  for (let i = 0; i < 29; i++) addAux(env);
  const c1 = await claim(env, { limit: 5 });
  assert.equal(c1.items?.length, 5, JSON.stringify(c1));
  const rr = env.DB.rows("SELECT claims, live_first FROM replay_runs WHERE run_id = 'syn_run_tail'")[0];
  assert.deepEqual([rr.claims, rr.live_first], [1, 1]);
  // A second claim needs no claimable live item at all: one aux row stops it.
  assert.equal((await claim(env, { limit: 5 })).reason, "live_aux");
  env.DB.db.exec("UPDATE aux_items SET state = 'graded'");
  // A live item that arrives during the test pass is refused to the test and claimed by the coverage claim at once.
  const late = addLive(env);
  assert.equal((await claim(env, { limit: 5 })).reason, "live_coverage");
  const cov = await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 5, run_id: "syn_run_tail" } });
  assert.deepEqual(cov.body.items.map((i) => i.item_id), [late], "the live item is claimed in the same run");
  env.DB.db.prepare("UPDATE items SET state = 'graded' WHERE id = ?").run(late);
  const c2 = await claim(env, { limit: 5 });
  const c3 = await claim(env, { limit: 5 });
  assert.deepEqual([c2.items?.length, c3.items?.length], [5, 5]);
  assert.equal(REPLAY_RUN_CLAIMS, 3);
  assert.equal((await claim(env, { limit: 5 })).reason, "run_claims", "a fourth claim in one run is refused");
  // Each grade records that its run graded live news first.
  const s = await submit(env, c1, c1.items.map((i) => gr(i.item_id, 50)));
  assert.equal(s.body.accepted, 5);
  assert.deepEqual([...new Set(env.DB.rows("SELECT live_first FROM replay_grades").map((r) => r.live_first))], [1]);
  // An idle run's grades record 0; its box closes 25 minutes after its first claim.
  run(env, "syn_run_idle");
  const ci = await claim(env, { limit: 2, run_id: "syn_run_idle" });
  assert.equal(ci.items?.length, 2, JSON.stringify(ci));
  await submit(env, ci, ci.items.map((i) => gr(i.item_id, 50)), worker, "syn_run_idle");
  assert.deepEqual(env.DB.rows("SELECT DISTINCT live_first FROM replay_grades WHERE run_id = 'syn_run_idle'").map((r) => r.live_first), [0]);
  env.DB.db.prepare("UPDATE replay_runs SET first_at = ? WHERE run_id = 'syn_run_idle'").run(iso(REPLAY_BOX_MINUTES * MIN));
  assert.equal((await claim(env, { limit: 2, run_id: "syn_run_idle" })).reason, "box_closed");
  // An aux grade in the run counts as live news first.
  run(env, "syn_run_aux");
  env.DB.db.prepare("INSERT INTO aux_items (id, nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state) VALUES (9001, 9001, 'syn_aux_src', 'synthco', 'Synthco', 'private', 'https://example.com/a/9001', 'Synthetic', ?, ?, 'graded')").run(iso(), iso());
  env.DB.db.prepare("INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, graded_at) VALUES (9001, 'syn_run_aux', 'Synthco', 20, 'reject', 'w', ?)").run(iso());
  assert.equal((await claim(env, { limit: 1, run_id: "syn_run_aux" })).items?.length, 1);
  assert.equal(env.DB.rows("SELECT live_first FROM replay_runs WHERE run_id = 'syn_run_aux'")[0].live_first, 1);
  assert.ok(ids.length);
});

test("PK-7: before migration 0055 every route keeps today's behaviour: no copy, a deploy aborts the test, grades stored without live_first", async () => {
  const d1 = new FakeD1();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !f.endsWith("_rubric_packs.sql")).sort()) d1.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  const env = { DB: d1, ...TOKENS };
  const id = addGolden(env);
  run(env, "syn_run_tail");
  assert.equal((await arm(env)).status, 200);
  const c = await claim(env);
  assert.equal(c.items?.length, 1, JSON.stringify(c));
  assert.equal((await submit(env, c, [gr(id, 50)])).body.accepted, 1);
  assert.equal((await request(worker, env, "GET", "/v1/admin/packs")).body.migrated, false);
  assert.equal((await request(worker, env, "GET", `/v1/replay/pack?version=${R.RUBRIC_VERSION}`, { role: "grader" })).status, 404);
  const env2 = { DB: (() => { const d = new FakeD1(); for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !f.endsWith("_rubric_packs.sql")).sort()) d.exec(readFileSync(new URL(f, MIGRATIONS), "utf8")); return d; })(), ...TOKENS };
  addGolden(env2);
  run(env2, "syn_run_tail");
  assert.equal((await arm(env2)).status, 200);
  const moved = await movedWorker();
  assert.equal((await claim(env2, { local: { live: MOVED }, pack: true }, moved)).reason, "none_armed");
  assert.equal(armed(env2).status, "aborted");
});

test("PK-8: REPLAY_TAIL=off and REPLAY_PACKS=off give today's behaviour", async () => {
  const env = newEnv();
  addGolden(env);
  run(env, "syn_run_tail", { claimed: 3 });
  assert.equal((await arm(env)).status, 200);
  assert.equal((await claim(env, {}, worker, { REPLAY_TAIL: "off" })).reason, "busy_run", "off: a run that claimed live news is busy");
  run(env, "syn_run_tail");
  assert.equal((await claim(env, {}, worker, { REPLAY_TAIL: "off" })).items?.length, 1, "off: an idle run claims");
  // REPLAY_PACKS=off: no copy is stored at arm, and a deploy aborts the armed test as before.
  const env2 = newEnv({ REPLAY_PACKS: "off" });
  addGolden(env2);
  run(env2, "syn_run_tail");
  assert.equal((await arm(env2)).status, 200);
  assert.equal(env2.DB.rows("SELECT COUNT(*) AS n FROM rubric_packs")[0].n, 0);
  assert.equal((await request(worker, env2, "GET", `/v1/replay/pack?version=${R.RUBRIC_VERSION}`, { role: "grader" })).status, 404);
  assert.equal((await upload(env2, { store: "bundle" })).status, 409);
  const moved = await movedWorker();
  assert.equal((await claim(env2, { local: { live: MOVED }, pack: true }, moved, { REPLAY_PACKS: "off" })).reason, "none_armed");
  assert.equal(armed(env2).status, "aborted");
});

// A database whose statements matching `re` fail with a passing D1 error while state.on is true.
function flakyDb(d1, re) {
  const state = { on: true };
  const fail = async () => { throw new Error("D1_ERROR: Network connection lost"); };
  const db = new Proxy(d1, { get(t, k) {
    if (k === "prepare") return (sql) => { if (state.on && re.test(sql)) { const st = { bind: () => st, first: fail, all: fail, run: fail, raw: fail }; return st; } return t.prepare(sql); };
    const v = t[k];
    return typeof v === "function" ? v.bind(t) : v;
  } });
  return { db, state };
}

test("PK-9: a passing database error while reading the sealed copy leaves the armed test armed: claim, submit, arm and golden load refuse this request only", async () => {
  const env = newEnv();
  const ids = [addGolden(env), addGolden(env)];
  run(env, "syn_run_tail");
  assert.equal((await arm(env)).status, 200);
  const { db, state } = flakyDb(env.DB, /SELECT sha, body FROM ledger_texts/);
  const fenv = { ...env, DB: db };
  const moved = await movedWorker(); // a fresh isolate: nothing verified in memory
  assert.equal((await claim(fenv, { local: { live: MOVED }, pack: true }, moved)).reason, "pack_unavailable");
  assert.equal(armed(env).status, "armed", "a passing error never aborts the test");
  const s = await submit(fenv, { claim_id: "syn-claim", rubric_version: R.RUBRIC_VERSION }, [gr(ids[0], 50)], moved);
  assert.equal(s.status, 503, JSON.stringify(s.body));
  assert.match(s.body.error, /could not be read just now: nothing stored/);
  // REPLAY_MANY=off (today's rules): the unreadable test still counts as armed for arm and the golden load.
  const offEnv = { ...fenv, REPLAY_MANY: "off" };
  assert.equal((await arm(offEnv, {}, moved)).status, 409, "arm: a replay is still armed");
  const gl = await request(moved, offEnv, "POST", "/v1/admin/golden", { body: { items: [{ code: "PK-x" }] } });
  assert.equal(gl.status, 409, "the golden set stays frozen");
  assert.match(gl.body.error, /a replay is armed/);
  // Step 3: the test reads its own item copy, so the golden set is not frozen, and the outage refuses nothing else.
  const gl3 = await request(moved, fenv, "POST", "/v1/admin/golden", { body: { items: [{ code: "PK-x" }] } });
  assert.equal(gl3.status, 400, "validated, not frozen");
  assert.equal(armed(env).status, "armed");
  // The database recovers: the same isolate claims from the copy and grades.
  state.on = false;
  const c = await claim(fenv, { local: { live: MOVED }, pack: true }, moved);
  assert.equal(c.items?.length, 2, JSON.stringify(c));
  assert.equal((await submit(fenv, c, [gr(ids[0], 50), gr(ids[1], 55)], moved)).body.accepted, 2);
  // An admin abort during an outage still aborts, with its own reason.
  const env2 = newEnv();
  addGolden(env2);
  run(env2, "syn_run_tail");
  assert.equal((await arm(env2)).status, 200);
  const f2 = flakyDb(env2.DB, /SELECT sha, body FROM ledger_texts/);
  const moved2 = await movedWorker();
  assert.equal((await request(moved2, { ...env2, DB: f2.db }, "POST", "/v1/admin/replay", { body: { action: "abort" } })).status, 200);
  const a = armed(env2);
  assert.deepEqual([a.status, JSON.parse(a.summary).reason], ["aborted", "admin_abort"]);
});

test("PK-10: the live_aux check counts only rows the aux claim could take: the text and stub holds with their switches, and rows out of attempts", async () => {
  const env = newEnv();
  Array.from({ length: 10 }, () => addGolden(env));
  run(env, "syn_run_tail", { claimed: 2, graded: 2 });
  assert.equal((await arm(env)).status, 200);
  assert.equal((await claim(env, { limit: 2 })).items?.length, 2, "the run's first test claim");
  const auxClaim = (extra) => request(worker, { ...env, ...extra }, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 5, run_id: "syn_run_tail" } });
  // AUX_TEXT_SHOW=1: a fresh row with no feed text and no page read waits for the reader; the aux claim
  // does not hand it out, so the test claim is not refused for it. Switch off: it is claimable and refuses.
  const SHOW = { AUX_TEXT_SHOW: "1" };
  addAux(env);
  assert.equal((await claim(env, { limit: 2 }, worker, SHOW)).items?.length, 2, "text-held row: the second test claim goes ahead");
  assert.equal((await claim(env, { limit: 2 })).reason, "live_aux", "switch off: the row is claimable");
  assert.deepEqual((await auxClaim(SHOW)).body.items, [], "the aux claim agrees: nothing to hand out");
  env.DB.db.exec("UPDATE aux_items SET state = 'graded'");
  // ROUTE_NAMED=on: a coverage-subject row with no excerpt whose Coverage stub is not read yet waits too.
  const NAMED = { ROUTE_NAMED: "on" };
  const nm = ++rowid;
  env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, skip_reason)
    VALUES (?, 'syn_live_src', ?, ?, 'Synthetic stub', ?, 0, ?, 'skipped', 'not_named')`).run(nm, T, `https://example.com/stub/${nm}`, iso(), iso());
  env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, excerpt, excerpt_status, nm_first_seen, ingested_at, state, attempts, coverage_subject)
    VALUES (?, 'syn_aux_src', 'synthco', 'Synthco', 'private', ?, 'Synthetic subject', NULL, 'http_403', ?, ?, 'pending', 0, 1)`).run(nm, `https://example.com/a/${nm}`, iso(), iso());
  assert.equal((await claim(env, { limit: 2 }, worker, NAMED)).items?.length, 2, "stub-held row: the third test claim goes ahead");
  assert.deepEqual((await auxClaim(NAMED)).body.items, [], "the aux claim agrees");
  env.DB.db.exec("UPDATE aux_items SET state = 'graded'");
  // A row out of attempts is skipped by the next aux claim, never handed out: an idle run is not refused for it.
  run(env, "syn_run_idle");
  for (let i = 0; i < 30; i++) addAux(env);
  assert.equal((await claim(env, { limit: 1, run_id: "syn_run_idle" })).reason, "live_aux", "30 claimable rows reach the guard");
  env.DB.db.exec("UPDATE aux_items SET attempts = 4 WHERE state = 'pending'");
  assert.equal((await claim(env, { limit: 1, run_id: "syn_run_idle" })).items?.length, 1);
});
