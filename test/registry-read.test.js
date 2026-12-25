// Phase 4 registry core: the reader (worker/src/registry.js) and its routes. W-RA2-1 one universe
// helper, W-RA2-2 bindRegistry and loadRegistry, W-RA2-3 registry data reaches no view, R-A3 the
// copy, R-V3 an admin edge shows with no rebuild, R-V4 universe isolation, W-RA2-10 the tag
// cursors of GET /v1/registry. Synthetic rows only (test/fixtures/registry/, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import * as B from "../scripts/registry-bundle.mjs";

hookJsonImports();
const R = await import("../worker/src/registry.js");
const A = await import("../worker/src/registry-admin.js");
const { default: worker } = await import("../worker/src/index.js");
const { universeOf } = await import("../worker/src/lib.js");
const { universeFor } = await import("../worker/src/ledger.js");
const { ledgerUniverse } = await import("../worker/src/grade-current.js");
const { LIFT_UNIVERSE } = await import("../worker/src/lift.js");
const { RAISE_UNIVERSE } = await import("../worker/src/raise-examples.js");

const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const SRC = new URL("../worker/src/", import.meta.url);
const pub = B.readPublic(join(FIX, "public"));
const nm = await B.readNm(join(FIX, "nm"));
const BUNDLE = (await B.buildBundle({ pub, nm })).bundle;
const WHO = { actor: "admin", via: "token", request_id: null };
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
async function synced(env = newEnv()) {
  const r = await A.registryAdmin(env, { op: "sync", bundle: BUNDLE, force: true }, WHO);
  assert.equal(r.status, 200);
  return env;
}
// A DB wrapper counting prepare and batch calls.
function counted(d) {
  const c = { prepare: 0, batch: 0 };
  return { c, db: d.db, rows: (...a) => d.rows(...a), prepare(sql) { c.prepare++; return d.prepare(sql); }, batch(s) { c.batch++; return d.batch(s); } };
}
const call = async (env, path, { role = "app", headers = {} } = {}) => {
  const token = { admin: TOKENS.ADMIN_TOKEN, app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN, registry: env.REGISTRY_TOKEN }[role];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } }), env);
  return { status: r.status, headers: r.headers, text: await r.text() };
};

// First in this file: nothing has been bound in this process yet.
test("W-RA2-2: with no bind, loadRegistry(null) is null with 0 calls", async () => {
  assert.equal(await R.loadRegistry(null), null);
  assert.equal(await R.loadRegistry(undefined), null);
});

test("W-RA2-1: universeOf, universeFor, ledgerUniverse, LIFT_UNIVERSE and RAISE_UNIVERSE agree", () => {
  for (const who of [undefined, null, WHO, { actor: "app" }, { actor: "access:0123456789abcdef", via: "access" }]) {
    assert.equal(universeOf(who), "u1");
    assert.equal(universeOf(who), universeFor(who));
    assert.equal(universeOf(who), ledgerUniverse(who));
  }
  assert.equal(universeOf(WHO), LIFT_UNIVERSE);
  assert.equal(universeOf(WHO), RAISE_UNIVERSE);
});

test("W-RA2-2: bindRegistry is pure: 0 calls, never throws, returns undefined", async () => {
  const env = newEnv();
  env.DB = counted(env.DB);
  assert.equal(R.bindRegistry(env), undefined);
  assert.deepEqual(env.DB.c, { prepare: 0, batch: 0 });
  for (const e of [{}, { DB: undefined }, { DB: "x" }, null, undefined, { get DB() { throw new Error("synthetic getter"); } }]) {
    assert.doesNotThrow(() => R.bindRegistry(e));
  }
  assert.equal(await R.loadRegistry({ get DB() { throw new Error("synthetic getter"); } }), null);
  assert.equal(await R.loadRegistry({}), null, "an env with no DB does not fall back");
  assert.equal(await R.loadRegistry(env, { universe: "everyone" }), null);
  assert.deepEqual(env.DB.c, { prepare: 0, batch: 0 });
});

test("W-RA2-2: two envs never share a registry; one universe reads its own edges part; the cache holds for maxAgeMs", async () => {
  const a = await synced(), b = await synced();
  await A.registryAdmin(b, { op: "add", entities: [{ key: "tstonly", kind: "company", name: "Tstonly Robotics" }] }, WHO);
  a.DB = counted(a.DB);
  b.DB = counted(b.DB);
  const ra = await R.loadRegistry(a), rb = await R.loadRegistry(b);
  assert.ok(ra && rb && ra !== rb);
  assert.equal(a.DB.c.prepare, 2);
  assert.equal(b.DB.c.prepare, 2);
  assert.equal(ra.entity("tstonly"), null);
  assert.equal(rb.entity("tstonly").name, "Tstonly Robotics");
  assert.equal(await R.loadRegistry(a), ra, "within maxAgeMs: cached");
  assert.equal(a.DB.c.prepare, 2);
  // The same version after maxAgeMs: one meta read, same object.
  assert.equal(await R.loadRegistry(a, { maxAgeMs: 0 }), ra);
  assert.equal(a.DB.c.prepare, 3);
  // A bound DB serves a null env.
  R.bindRegistry(b);
  const viaBind = await R.loadRegistry(null, { maxAgeMs: 0 });
  assert.equal(viaBind.entity("tstonly").name, "Tstonly Robotics");
  // The parts read: shared plus edges:<universe> only.
  const seen = [];
  const spy = { DB: { prepare(sql) { const s = a.DB.prepare(sql); return { bind: (...x) => { seen.push(x); return s.bind(...x); }, first: (c) => s.first(c), all: () => s.all() }; } } };
  await R.loadRegistry(spy, { universe: "u2" });
  assert.deepEqual(seen, [[ra.version, "edges:u2"]]);
});

test("W-RA2-2: fail-open: a failing DB is null, logged once", async () => {
  // A fresh module instance (its own once-per-isolate flag), so earlier tests cannot have used the one warning.
  const fresh = await import("../worker/src/registry.js?fail-open");
  const warns = [];
  const orig = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  try {
    const bad = { DB: { prepare() { throw new Error("synthetic D1 failure"); } } };
    assert.equal(await fresh.loadRegistry(bad), null);
    assert.equal(await fresh.loadRegistry({ DB: { prepare() { throw new Error("again"); } } }), null);
  } finally { console.warn = orig; }
  assert.deepEqual(warns, ["registry unavailable Error"]);
});

test("W-RA2-3: registry data reaches no view, gate or route module, the Recommendations page's gate apart", () => {
  const banned = /item_entities|entity_edges|entity_ids|universe_entities|registry_/;
  const files = readdirSync(SRC).filter((f) => /^(portal.*|views.*|brief.*|raise.*)\.js$/.test(f)
    || ["auxiliary.js", "company.js", "search.js", "near-miss.js", "lift.js", "item-record.js", "ingest.js", "records.js", "relations.js", "aux-route.js"].includes(f));
  for (const f of ["portal.js", "views.js", "brief.js", "raise.js", "auxiliary.js", "lift.js", "ingest.js", "relations.js"]) assert.ok(files.includes(f), f);
  // One stated exception: the gate of the Recommendations page (RECS_GATE) asks which names are already followed. Two statements,
  // read by that page alone, which only say in which of its groups a name stands; no other statement or line of it names them.
  const RECS = "portal-recs.js", recs = readFileSync(new URL(RECS, SRC), "utf8");
  assert.ok(files.includes(RECS));
  assert.deepEqual([...recs.matchAll(new RegExp(banned.source, "g"))].map((m) => m[0]).sort(), ["entity_edges", "entity_ids", "entity_ids"]);
  assert.match(recs, /\n  ids: `SELECT entity_key, kind, scope, value FROM entity_ids WHERE retired_at IS NULL AND lens IN \('shared', \?1\)/);
  assert.match(recs, /\n  edges: "SELECT from_key, to_key FROM entity_edges WHERE universe_id = \?1 AND retired_at IS NULL",/);
  for (const f of files.filter((x) => x !== RECS)) assert.doesNotMatch(readFileSync(new URL(f, SRC), "utf8"), banned, f);
  const index = readFileSync(new URL("index.js", SRC), "utf8");
  const start = index.indexOf("\nasync function feed(env, url");
  const end = index.indexOf("\nasync function ", start + 10);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(index.slice(start, end), banned, "index.js feed()");
  const lib = readFileSync(new URL("lib.js", SRC), "utf8");
  for (const fn of ["export function routeCounterparty", "export const rivalOnCoverageSql", "export const auxBandShownSql"]) {
    const at = lib.indexOf(fn);
    assert.ok(at >= 0, fn);
    const next = lib.indexOf("\nexport ", at + 5);
    assert.doesNotMatch(lib.slice(at, next < 0 ? undefined : next), banned, fn);
  }
  // registry.js reads only lib.js and entity-names.js: no fetch, no news-monitor-db.
  const reg = readFileSync(new URL("registry.js", SRC), "utf8");
  assert.deepEqual([...reg.matchAll(/^import .* from "(\.\/[^"]+)";$/gm)].map((m) => m[1]), ["./lib.js", "./entity-names.js"]);
  assert.doesNotMatch(reg, /\bfetch\(|\benv\.NEWS\b/);
  for (const f of ["registry.js", "registry-admin.js", "entity-names.js"]) {
    assert.doesNotMatch(readFileSync(new URL(f, SRC), "utf8"), /from "\.\/(delivery|discord|budget|ingest|tuning|expansion|sec-parties)\.js"/, f);
  }
});

test("lookups: resolveName, resolveId, trapsOf, resolveRegisterName, coveredTicker", async () => {
  const env = await synced();
  const reg = await R.loadRegistry(env, { maxAgeMs: 0 });
  assert.deepEqual(R.resolveName(reg, "Tstco Innovation Inc"), { key: "TST", kind: "legal_name" });
  assert.deepEqual(R.resolveName(reg, "Tstbig Robotics"), { key: "tstbig", kind: "display_name" });
  assert.equal(R.resolveName(reg, "Tstmart").ambiguous, true, "one token alone never resolves");
  assert.deepEqual(R.resolveName(reg, "Tstmart", { context: ["tstmart"] }), { key: "tstmart", kind: "display_name" });
  assert.equal(R.resolveName(reg, "Tstco Flight Sciences"), null, "a negative alias resolves to nothing");
  assert.equal(R.resolveName(reg, "Tsb news").key, "tstbig", "same_as is followed");
  assert.deepEqual(R.resolveRegisterName(reg, "lda", "TSTCO"), { key: "TST", kind: "register_name" });
  assert.equal(R.resolveRegisterName(reg, "txdmv", "Tstbot Auto TX Inc.").key, "tstbot", "a collision trap gives its other entity");
  assert.equal(R.resolveRegisterName(reg, "lda", "Tstco Health"), null, "an lda trap");
  assert.deepEqual(R.trapsOf(reg, "TSTCO HEALTH").map((t) => [t.scope, t.near]), [["lda", "TST"]]);
  assert.equal(R.resolveId(reg, "cik", "1010101"), "TST");
  assert.equal(R.resolveId(reg, "uei", "testuei00001"), "TST");
  assert.equal(R.resolveId(reg, "lda_id", "90002"), "TST");
  assert.equal(R.resolveId(reg, "usdot", "9000002"), "tstatlas");
  assert.equal(R.resolveId(reg, "nonsense", "1"), null);
  assert.equal(reg.coveredTicker("Tstco"), "TST");
  assert.equal(reg.coveredTicker("Tstrategy"), "TSTY");
  assert.equal(reg.coveredTicker("Tst Auto"), null, "a sheet term is not a covered name");
});

test("R-A3: the copy carries register entities, traps, machine-safe names and universe-tagged affects; nothing else", async () => {
  const env = await synced(newEnv({ REGISTRY_TOKEN: "registry-test-token" }));
  const r = await call(env, "/v1/registry/copy", { role: "registry" });
  assert.equal(r.status, 200);
  const version = env.DB.rows("SELECT value FROM meta WHERE key = 'registry_version'")[0].value;
  assert.equal(r.headers.get("etag"), `"${version}"`);
  const copy = JSON.parse(r.text);
  assert.equal(copy.format, 2);
  assert.equal(copy.version, version);
  assert.equal(copy.nm_sha, BUNDLE.seed.nm_sha);
  // Register entities equal the inputs (order-normalized).
  const want = nm.REGISTER_ENTITIES;
  for (const [k, e] of Object.entries(want)) {
    const got = copy.register_entities[k];
    assert.ok(got, k);
    for (const reg of ["lda", "txdmv"]) {
      if (!e[reg]) continue;
      assert.deepEqual(got[reg].names.map((n) => n.name).sort(), e[reg].names.map((n) => n.name).sort(), `${k} ${reg}`);
      assert.deepEqual((got[reg].ids || []).slice().sort(), (e[reg].ids || []).slice().sort(), `${k} ${reg} ids`);
    }
    assert.deepEqual(got.affects, [...e.affects].sort(), k);
    if (e.ids_by_kind) for (const [kind, vals] of Object.entries(e.ids_by_kind)) assert.deepEqual(got.ids_by_kind[kind].slice().sort(), vals.slice().sort());
    assert.equal(got.origin, "seed");
  }
  assert.equal(copy.register_entities.TST.lda.names.find((n) => n.name === "TSTCO").min_effective, "2026-07-01");
  assert.deepEqual(copy.register_traps.map((t) => t.full).sort(), nm.REGISTER_TRAPS.map((t) => t.full).sort());
  assert.equal(copy.register_traps.find((t) => t.register === "txdmv").also_entity, "tstbot");
  // No status, why, terms, trap notes or evidence anywhere.
  for (const s of ['"status"', "synthetic why", "trap_note", '"evidence"', "Tstrike", "TstScope", "Tstco Partners", '"basis"']) assert.ok(!r.text.includes(s), s);
  assert.ok(!copy.entities.tst_rel && !copy.entities.fpds, "feeds are left out");
  assert.ok(copy.entities.TST.names.some((n) => n.value === "Tstco Innovation, Inc."));
  assert.ok(copy.entities.TST.names.every((n) => n.kind !== "term"));
  assert.ok(Object.values(copy.affects).flat().every((a) => a.u === "u1" && a.ticker && a.kind));
  assert.ok(copy.affects.tstatlas.some((a) => a.kind === "watch" && a.ticker === "TST"));
  // If-None-Match with the live version: 304 after one statement.
  const c = counted(env.DB);
  env.DB = c;
  const nc = await call(env, "/v1/registry/copy", { role: "registry", headers: { "if-none-match": `"${version}"` } });
  assert.equal(nc.status, 304);
  assert.equal(c.c.prepare, 1);
  // Admin may read it; before any sync it is 404.
  assert.equal((await call(env, "/v1/registry/copy", { role: "admin" })).status, 200);
  assert.equal((await call(newEnv({ REGISTRY_TOKEN: "registry-test-token" }), "/v1/registry/copy", { role: "registry" })).status, 404);
});

test("R-V3: an admin rival edge shows at once, with no rebuild of the bundle", async () => {
  const env = await synced();
  const before = await R.loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(!before.edges("TST").some((e) => e.kind === "rival" && e.to_key === "tstwing"));
  const r = await A.registryAdmin(env, { op: "add", edges: [{ from_key: "TST", kind: "rival", to_key: "tstwing" }] }, WHO);
  assert.equal(r.status, 200);
  const after = await R.loadRegistry(env, { maxAgeMs: 0 });
  assert.notEqual(after.version, before.version);
  assert.ok(after.edges("TST").some((e) => e.kind === "rival" && e.to_key === "tstwing" && e.origin === "admin"));
  assert.ok(after.edgesTo("tstwing").some((e) => e.from_key === "TST"));
});

test("R-V4: universe isolation: a u1 registry holds no u2 row; /v1/entity returns no u2 item or grade", async () => {
  const env = await synced();
  const u2 = (await B.buildBundle({ pub, nm, universe: "u2" })).bundle;
  const only = { ...u2, seed: { ...u2.seed, scopes: ["seed:u2"] }, entities: [], ids: u2.ids.filter((r) => r.lens === "u2") };
  only.version = await A.bundleVersion(only);
  assert.equal((await A.registryAdmin(env, { op: "sync", bundle: only }, WHO)).status, 200);
  env.DB.db.prepare("INSERT INTO entity_edges (universe_id, from_key, kind, to_key, origin, created_at, updated_at) VALUES ('u2', 'TST', 'rival', 'tstwing', 'admin', 'x', 'x')").run();
  await A.registryAdmin(env, { op: "add", ids: [{ kind: "display_name", value: "Tstwing Two Systems", entity_key: "tstwing" }] }, WHO);
  const r1 = await R.loadRegistry(env, { universe: "u1", maxAgeMs: 0 });
  const r2 = await R.loadRegistry(env, { universe: "u2", maxAgeMs: 0 });
  assert.ok(r1.edgeRows.length && r1.edgeRows.every((e) => e.universe_id === "u1"));
  assert.ok(r1.ids.every((r) => r.lens !== "u2"));
  assert.ok(r2.edgeRows.some((e) => e.to_key === "tstwing") && r2.edgeRows.every((e) => e.universe_id === "u2"));
  assert.ok(!r1.edges("TST").some((e) => e.to_key === "tstwing"));
  // Items: one u1 and one u2 coverage row tagged with TST; a u2 grade on the u1 item is not joined.
  const now = new Date().toISOString();
  const ins = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, universe_id)
    VALUES (?, 'syn_a', 'TST', ?, ?, ?, 1, ?, 'pending', ?)`);
  const i1 = Number(ins.run(1, "https://example.com/c/1", "synthetic u1 title", now, now, "u1").lastInsertRowid);
  const i2 = Number(ins.run(2, "https://example.com/c/2", "synthetic u2 title", now, now, "u2").lastInsertRowid);
  const g = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at, universe_id)
    VALUES (?, 'TST', 'run-x', 'r-test', 'm', 91, 'lead', 'synthetic why', '[]', 0.8, 1, ?, 'u2')`).run(i1, now).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(g, i1);
  const tag = env.DB.db.prepare("INSERT INTO item_entities (pipeline, item_id, entity_key, role, method, matched, tagger, tagged_at) VALUES ('coverage', ?, 'TST', ?, 'name', 'legal_name:tstco innovation', 't', ?)");
  tag.run(i1, "subject", now);
  tag.run(i2, "mention", now);
  const r = await call(env, "/v1/entity?key=TST&days=3");
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.deepEqual(body.items.map((x) => [x.item_id, x.role, x.score]), [[i1, "subject", null]]);
  assert.equal(body.entity.key, "TST");
  assert.equal(body.items[0].title, "synthetic u1 title");
});

test("GET /v1/entity: key and days are checked; the universe never comes from the query", async () => {
  const env = newEnv();
  for (const q of ["key=bad%20key", "key=", "key=TST&days=0", "key=TST&days=31", "key=TST&days=x", `key=${"k".repeat(65)}`]) {
    assert.equal((await call(env, `/v1/entity?${q}`)).status, 400, q);
  }
  const r = await call(env, "/v1/entity?key=TST&universe=u2");
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text), { key: "TST", universe: "u1", days: 7, version: null, entity: null, items: [] });
});

test("W-RA2-10: GET /v1/registry: version null and every cursor null on a fresh database; seeded cursors and lag are reported", async () => {
  const env = newEnv();
  const fresh = JSON.parse((await call(env, "/v1/registry")).text);
  assert.equal(fresh.version, null);
  assert.deepEqual(fresh.tag_cursors, { cov: null, aux: null, grade: null, grade_cov: null, retag: null });
  assert.deepEqual(fresh.tag_lag, { cov: null, aux: null });
  env.DB = zenithDb(); // the reader caches a missing version for a minute per DB object
  await synced(env);
  const now = new Date().toISOString();
  for (let i = 1; i <= 5; i++) {
    env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
      VALUES (?, 'syn_a', 'TST', ?, 'synthetic', ?, 1, ?, 'pending')`).run(100 + i, `https://example.com/w/${i}`, now, now);
  }
  const maxCov = env.DB.rows("SELECT MAX(id) m FROM items")[0].m;
  const put = env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  put.run("entity_tag_cov", String(maxCov - 2));
  put.run("entity_tag_aux", "0");
  put.run("entity_tag_grade", "7");
  put.run("entity_tag_grade_cov", "3");
  put.run("entity_tag_retag", JSON.stringify({ version: "reg-000000000000", coverage: 1, aux: 1 }));
  const body = JSON.parse((await call(env, "/v1/registry")).text);
  assert.match(body.version, /^reg-[0-9a-f]{12}$/);
  assert.deepEqual(body.tag_cursors, { cov: maxCov - 2, aux: 0, grade: 7, grade_cov: 3, retag: { version: "reg-000000000000", coverage: 1, aux: 1 } });
  assert.deepEqual(body.tag_lag, { cov: 2, aux: 0 });
  assert.equal(body.universe, "u1");
  assert.equal(body.counts.universe_entities.covered, 4);
  assert.equal(body.parity.status, "fail", "the fixture bundle differs from this repo's relations (forced)");
  assert.equal(body.seed.nm_sha, BUNDLE.seed.nm_sha);
  assert.ok(body.synced_at);
  assert.ok(!("entity_tag_counts" in body));
});

test("query plans: the reader's statements search by key or index; the tags of an entity use item_entities_entity", () => {
  const db = zenithDb();
  const plan = (sql, ...args) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(" | ");
  assert.match(plan(R.SQL.version), /SEARCH meta USING INDEX/);
  assert.match(plan(R.SQL.parts, "reg-x", "edges:u1"), /SEARCH registry_snapshots USING PRIMARY KEY \(version=\?\)/);
  assert.match(plan(R.SQL.copy, "reg-x"), /SEARCH registry_snapshots USING PRIMARY KEY \(version=\? AND part=\?\)/);
  assert.match(plan(R.SQL.firstCov, "2026-01-01"), /SEARCH items USING COVERING INDEX idx_items_seen/);
  assert.match(plan(R.SQL.firstAux, "2026-01-01"), /SEARCH aux_items USING COVERING INDEX aux_items_seen/);
  const tags = plan(R.SQL.tags, "TST", "subject", 1, "coverage");
  assert.match(tags, /SEARCH item_entities USING INDEX item_entities_entity \(entity_key=\? AND role=\? AND item_id>\?\)/);
  assert.doesNotMatch(tags, /TEMP B-TREE/);
  for (const k of ["rowsCov", "rowsAux"]) assert.match(plan(R.SQL[k], "[1]", "u1", "2026-01-01"), /SEARCH i USING INTEGER PRIMARY KEY/);
});
