// Phase 4 registry core: POST /v1/admin/registry and registryEdit (worker/src/registry-admin.js).
// R-A1 sync, R-A2 auth (with REGISTRY_TOKEN), R-A4 add validation, W-RA2-4 (a seed upsert never
// changes an admin or approve row; a sync never retires one), W-RA2-5 (add on a live key).
// Synthetic rows only (test/fixtures/registry/, TST / TS2 / TSTX, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { sessionEnv, pfetch, stripNonce, ORIGIN, APP as PORTAL_APP } from "./helpers/portal.js";
import * as B from "../scripts/registry-bundle.mjs";
import { buildRelations, relationsVersion } from "../scripts/build-relations.mjs";

hookJsonImports();
const { default: worker, ALLOW } = await import("../worker/src/index.js");
const A = await import("../worker/src/registry-admin.js");
const { loadRegistry } = await import("../worker/src/registry.js");
const { loadRelations } = await import("../worker/src/relations.js");

const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const pub = B.readPublic(join(FIX, "public"));
const nm = await B.readNm(join(FIX, "nm"));
const build = async (over = {}) => (await B.buildBundle({ pub, nm, ...over })).bundle;
const BUNDLE = await build();
// The fixture's files-backed relations (phase 3's loadRelations over the fixture files), for the sync's parity check.
const relDeps = (rivals = pub.rivals) => ({
  relations: buildRelations({ peers: pub.peers, keyAccounts: pub.keyAccounts, rivals, tickers: pub.covered.tickers }).relations,
  version: relationsVersion({ peersText: pub.texts["rubric/peers.json"], keyAccountsText: pub.texts["rubric/key-accounts.json"],
    rivalsText: pub.texts["registry/rivals.json"], tickers: pub.covered.tickers }),
  covered: pub.covered, aux: pub.aux,
});
const DEPS = { relations: loadRelations(relDeps()) };
const WHO = { actor: "admin", via: "token", request_id: null };

// A D1 wrapper: records every prepared statement and every batch's statements.
function spyDb(d) {
  const seen = [], batches = [];
  return {
    seen, batches, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s),
    prepare(sql) { seen.push(sql); const s = d.prepare(sql); s.__sql = sql; return wrapStmt(s, sql); },
    batch(stmts) { batches.push(stmts.map((s) => s.__sql)); return d.batch(stmts.map((s) => s.__inner)); },
  };
}
function wrapStmt(s, sql) {
  return { __sql: sql, __inner: s, bind(...a) { const b = s.bind(...a); return { __sql: sql, __inner: b, all: () => b.all(), first: (c) => b.first(c), run: () => b.run() }; },
    all: () => s.all(), first: (c) => s.first(c), run: () => s.run() };
}
const WRITE = /^\s*(INSERT|UPDATE|DELETE)\b/i;
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
const admin = async (env, body, deps = DEPS) => { const r = await A.registryAdmin(env, body, WHO, deps); return { status: r.status, body: await r.json() }; };
const tables = (env) => Object.fromEntries(["entities", "universe_entities", "entity_ids", "entity_edges", "registry_overrides", "registry_snapshots", "meta"]
  .map((t) => [t, JSON.stringify(env.DB.rows(`SELECT * FROM ${t} ORDER BY 1, 2`))]));
const reversion = async (b) => ({ ...b, version: await A.bundleVersion(b) });

test("R-A1: the dry run writes 0 rows; the apply writes; a re-run writes 0", async () => {
  const env = newEnv();
  env.DB = spyDb(env.DB);
  const dry = await admin(env, { op: "dry_run", bundle: BUNDLE });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.dry_run, true);
  assert.equal(dry.body.would_insert.entities, BUNDLE.entities.length);
  assert.equal(dry.body.parity, "ok");
  assert.deepEqual(env.DB.seen.filter((s) => WRITE.test(s)), []);
  assert.deepEqual(env.DB.batches, []);
  const r = await admin(env, { op: "sync", bundle: BUNDLE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.version, /^reg-[0-9a-f]{12}$/);
  assert.equal(env.DB.rows("SELECT COUNT(*) n FROM entities")[0].n, BUNDLE.entities.length);
  assert.equal(env.DB.rows("SELECT value FROM meta WHERE key = 'registry_version'")[0].value, r.body.version);
  // meta moves in the last batch only.
  const last = env.DB.batches.at(-1);
  assert.ok(last.every((s) => /INTO meta/.test(s)) && last.length === 3);
  assert.ok(env.DB.batches.slice(0, -1).every((b) => b.every((s) => !/INTO meta/.test(s))));
  // A re-run: no registry or meta row changes; the action is still audited.
  const before = tables(env);
  const audits = env.DB.rows("SELECT COUNT(*) n FROM audit_log")[0].n;
  const n = env.DB.batches.length;
  const again = await admin(env, { op: "sync", bundle: BUNDLE });
  assert.equal(again.status, 200);
  assert.equal(again.body.wrote, false);
  assert.equal(again.body.version, r.body.version);
  assert.deepEqual(tables(env), before);
  assert.equal(env.DB.batches.length, n, "no batch on a re-run");
  assert.equal(env.DB.rows("SELECT COUNT(*) n FROM audit_log")[0].n, audits + 1);
  // No snapshot part over 1 MB; the parts of one version are its shared, edges and copy parts.
  const parts = env.DB.rows("SELECT part, length(body) n FROM registry_snapshots WHERE version = ?", r.body.version);
  assert.deepEqual(parts.map((p) => p.part).sort(), ["copy", "edges:u1", "shared#0"]);
  assert.ok(parts.every((p) => p.n < 1_000_000));
});

test("R-A1: a missing seed row is retired, never deleted; validation failures are 400; parity fail refuses without force", async () => {
  const env = newEnv();
  assert.equal((await admin(env, { op: "sync", bundle: BUNDLE })).status, 200);
  const drop = "tstwing";
  const smaller = await reversion({ ...BUNDLE, entities: BUNDLE.entities.filter((e) => e.key !== drop), ids: BUNDLE.ids.filter((r) => r.entity_key !== drop),
    members: BUNDLE.members.filter((m) => m.entity_key !== drop), edges: BUNDLE.edges.filter((e) => e.from_key !== drop && e.to_key !== drop) });
  const dry = await admin(env, { op: "dry_run", bundle: smaller });
  assert.equal(dry.body.would_retire.entities, 1);
  const r = await admin(env, { op: "sync", bundle: smaller });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = env.DB.rows("SELECT retired_at FROM entities WHERE key = ?", drop)[0];
  assert.ok(row && row.retired_at, "the row stays, retired");
  assert.equal(env.DB.rows("SELECT COUNT(*) n FROM entity_ids WHERE entity_key = ? AND retired_at IS NULL", drop)[0].n, 0);
  const reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.equal(reg.entity(drop), null);
  // The same bundle again un-retires it (upsert).
  assert.equal((await admin(env, { op: "sync", bundle: BUNDLE })).status, 200);
  assert.equal(env.DB.rows("SELECT retired_at FROM entities WHERE key = ?", drop)[0].retired_at, null);
  // Validation.
  for (const bad of [{ ...BUNDLE, version: "reg-000000000000" }, await reversion({ ...BUNDLE, entities: [...BUNDLE.entities, { ...BUNDLE.entities[0], key: "tstz", kind: "tst_bad_kind" }] }),
    await reversion({ ...BUNDLE, edges: [...BUNDLE.edges, { ...BUNDLE.edges[0], to_key: "nobody" }] }),
    await reversion({ ...BUNDLE, edges: [...BUNDLE.edges, { ...BUNDLE.edges[0], universe_id: undefined, to_key: "tstwing" }] }),
    await reversion({ ...BUNDLE, seed: { ...BUNDLE.seed, scopes: ["seed:everyone"] } })]) {
    const res = await admin(env, { op: "sync", bundle: bad });
    assert.equal(res.status, 400, JSON.stringify(res.body).slice(0, 200));
  }
  assert.equal((await admin(env, { op: "sync" })).status, 400);
  assert.equal((await admin(env, { op: "explode", bundle: BUNDLE })).status, 400);
  // Parity: relations that differ refuse the apply unless force.
  const otherDeps = { relations: loadRelations(relDeps({ ...pub.rivals, TST: [{ key: "tstwing" }] })) };
  const fresh = newEnv();
  const refused = await admin(fresh, { op: "sync", bundle: BUNDLE }, otherDeps);
  assert.equal(refused.status, 409);
  assert.equal(fresh.DB.rows("SELECT COUNT(*) n FROM entities")[0].n, 0);
  const forced = await admin(fresh, { op: "sync", bundle: BUNDLE, force: true }, otherDeps);
  assert.equal(forced.status, 200);
  assert.equal(forced.body.parity, "fail");
});

test("R-A1: an admin retire of a seed term, an admin guard and an approve parent_key survive a later sync", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const term = BUNDLE.ids.find((r) => r.entity_key === "TST" && r.kind === "term" && r.value === "TstScope");
  const row = { target_kind: "id", kind: term.kind, scope: term.scope, norm: term.norm, entity_key: term.entity_key, lens: term.lens };
  assert.equal((await admin(env, { op: "retire", rows: [row] })).status, 200);
  const tstco = BUNDLE.ids.find((r) => r.entity_key === "TST" && r.kind === "term" && r.value === "Tstco");
  assert.equal((await admin(env, { op: "guard", rows: [{ kind: "term", scope: "any", norm: tstco.norm, entity_key: "TST", lens: "u1" }], value: true })).status, 200);
  const approve = await A.registryEdit(env, { op: "add", parents: [{ key: "tstpartner", parent_key: "tstbig" }] }, WHO, { origin: "approve:u1:rec:7" });
  assert.equal(approve.ok, true);
  const synced = await admin(env, { op: "sync", bundle: BUNDLE });
  assert.equal(synced.status, 200);
  assert.equal(env.DB.rows("SELECT COUNT(*) n FROM registry_overrides WHERE retired_at IS NULL")[0].n, 3, "a sync never writes overrides");
  const reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(!reg.ids.some((r) => r.entity_key === "TST" && r.value === "TstScope"), "still retired");
  assert.equal(reg.ids.find((r) => r.entity_key === "TST" && r.value === "Tstco" && r.kind === "term").qualifier.guard, true);
  assert.equal(reg.entity("tstpartner").parent_key, "tstbig");
  assert.equal(env.DB.rows("SELECT origin FROM registry_overrides WHERE field = 'parent_key'")[0].origin, "approve:u1:rec:7");
});

test("R-A1: a u2-scoped bundle leaves every seed:u1 row unretired", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const u2 = await build({ universe: "u2" });
  const only = await reversion({ ...u2, seed: { ...u2.seed, scopes: ["seed:u2"] }, entities: [],
    ids: u2.ids.filter((r) => r.lens === "u2"), members: u2.members, edges: u2.edges });
  const r = await admin(env, { op: "sync", bundle: only });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.equal(r.body.parity, "skipped");
  for (const t of ["entities", "universe_entities", "entity_ids", "entity_edges"]) {
    assert.equal(env.DB.rows(`SELECT COUNT(*) n FROM ${t} WHERE retired_at IS NOT NULL`)[0].n, 0, t);
  }
  assert.ok(env.DB.rows("SELECT COUNT(*) n FROM entity_edges WHERE universe_id = 'u2'")[0].n > 0);
  // Opinion rows of the two universes are apart.
  const u1 = await loadRegistry(env, { universe: "u1", maxAgeMs: 0 });
  assert.ok(u1.edgeRows.every((e) => e.universe_id === "u1"));
});

test("R-A1: the sync audit row holds counts and versions, none of the bundle's why strings or names", async () => {
  const env = newEnv();
  const r = await admin(env, { op: "sync", bundle: BUNDLE });
  const rows = env.DB.rows("SELECT action, target_kind, target_id, after_json FROM audit_log");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].action, rows[0].target_kind, rows[0].target_id], ["registry_sync", "registry", r.body.version]);
  const after = rows[0].after_json;
  for (const s of ["synthetic why", "Tstco", "Tstbig", "Tstatlas", "TESTUEI"]) assert.ok(!after.includes(s), s);
  assert.ok(JSON.parse(after).tables.entities.company > 0);
});

test("R-A1/R-A4: the two audit calls are literal", () => {
  const code = readFileSync(new URL("../worker/src/registry-admin.js", import.meta.url), "utf8");
  assert.ok(code.includes('await audit(env.DB, who, { action: "registry_sync", target_kind: "registry", target_id: version, after: counts })'));
  assert.ok(code.includes('await audit(env.DB, who, { action: "registry_edit", target_kind: "registry", target_id: version, after: { op, origin, n: applied.length } })'));
});

test("R-A2: with REGISTRY_TOKEN, every ALLOW key but the copy route is 403 with 0 database calls; app and grader tokens cannot copy", async () => {
  const calls = [];
  const db = { prepare(sql) { calls.push(sql); throw new Error("no database access expected"); }, batch() { calls.push("batch"); throw new Error("no batch expected"); } };
  const env = { DB: db, NEWS: db, ...TOKENS, REGISTRY_TOKEN: "registry-test-token" };
  for (const k of ["GET /v1/registry", "GET /v1/entity", "GET /v1/registry/copy", "POST /v1/admin/registry"]) assert.ok(ALLOW[k], k);
  assert.deepEqual(ALLOW["GET /v1/registry/copy"], ["registry", "admin"]);
  for (const key of Object.keys(ALLOW)) {
    if (key === "GET /v1/registry/copy") continue;
    const [method, path] = key.split(" ");
    const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method, headers: { authorization: "Bearer registry-test-token" } }), env);
    assert.equal(r.status, 403, key);
  }
  for (const tok of [TOKENS.APP_TOKEN, TOKENS.GRADER_TOKEN]) {
    const r = await worker.fetch(new Request("https://zenith.test/v1/registry/copy", { headers: { authorization: `Bearer ${tok}` } }), env);
    assert.equal(r.status, 403);
  }
  assert.deepEqual(calls, []);
  // /m and /m/feedback answer the registry token as they answer no token.
  const menv = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, REGISTRY_TOKEN: "registry-test-token" };
  for (const p of ["/m", "/m/feedback"]) {
    const none = await worker.fetch(new Request(`https://zenith.test${p}`, { method: p === "/m" ? "GET" : "POST" }), menv);
    const reg = await worker.fetch(new Request(`https://zenith.test${p}`, { method: p === "/m" ? "GET" : "POST", headers: { authorization: "Bearer registry-test-token" } }), menv);
    assert.equal(reg.status, none.status, p);
    assert.equal(await reg.text(), await none.text(), p);
  }
  // POST /p/login with the registry token sets no cookie and answers as a wrong token does
  // (the app token, in the same env, does sign in: the route is live here).
  const penv = sessionEnv({ REGISTRY_TOKEN: "registry-test-token" });
  const login = (token) => pfetch(worker, penv, "/p/login", { method: "POST", origin: ORIGIN, form: { token } });
  const app = await login(PORTAL_APP);
  assert.equal(app.status, 303);
  assert.ok(app.headers.get("set-cookie"));
  const regLogin = await login("registry-test-token");
  const wrongLogin = await login(`${PORTAL_APP}x`);
  assert.equal(regLogin.headers.get("set-cookie"), null);
  assert.equal(regLogin.status, 403);
  assert.equal(regLogin.status, wrongLogin.status);
  assert.equal(stripNonce(regLogin.text, regLogin.headers), stripNonce(wrongLogin.text, wrongLogin.headers));
  // The four tokens of the test env are distinct (compared by hash; no value printed).
  const h = (s) => createHash("sha256").update(s).digest("hex");
  assert.equal(new Set([TOKENS.ADMIN_TOKEN, TOKENS.APP_TOKEN, TOKENS.GRADER_TOKEN, menv.REGISTRY_TOKEN].map(h)).size, 4);
});

test("R-A2: roleFor gives registry only for REGISTRY_TOKEN; an unset secret matches nothing", async () => {
  const { roleFor, tokenMatches } = await import("../worker/src/lib.js");
  const req = (t) => new Request("https://zenith.test/v1/registry/copy", { headers: { authorization: `Bearer ${t}` } });
  assert.equal(roleFor(req("registry-test-token"), { ...TOKENS, REGISTRY_TOKEN: "registry-test-token" }), "registry");
  assert.equal(roleFor(req("registry-test-token"), { ...TOKENS }), null);
  assert.equal(roleFor(req(""), { ...TOKENS, REGISTRY_TOKEN: "" }), null);
  assert.equal(tokenMatches("x", undefined), false);
  assert.equal(tokenMatches("", ""), false);
});

test("R-A4: add validation: one-word name without a guard, a stopword, another entity's name, another universe, a person-name hash", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const cases = [
    { ids: [{ kind: "legal_name", value: "Tstnova", entity_key: "tstwing" }] },
    { ids: [{ kind: "alias", value: "Group", entity_key: "tstwing", qualifier: { text_safe: true } }] },
    { ids: [{ kind: "alias", value: "Tstbig Robotics", entity_key: "tstwing" }] },
    { edges: [{ from_key: "TST", kind: "rival", to_key: "tstwing", universe_id: "u2" }] },
    { edges: [{ from_key: "TST", kind: "nemesis", to_key: "tstwing" }] },
    { edges: [{ from_key: "TST", kind: "rival", to_key: "nobody" }] },
    { entities: [{ key: "tstperson", kind: "company", name: "Tstperson Synthname" }] },
    { ids: [{ kind: "alias", value: "Tstperson Synthname", entity_key: "tstwing" }] },
    { entities: [{ key: "bad key!", kind: "company", name: "Tstbad Robotics" }] },
  ];
  const before = tables(env);
  for (const c of cases) {
    const r = await admin(env, { op: "add", ...c });
    assert.equal(r.status, 400, JSON.stringify(c));
  }
  assert.deepEqual(tables(env), before, "a refused add writes nothing");
  // Allowed: a guarded one-word name, a text_safe one of 5+ characters, same_as on a shared name.
  const ok = await admin(env, { op: "add", ids: [{ kind: "alias", value: "Tstnova", entity_key: "tstwing", qualifier: { guard: true } },
    { kind: "alias", value: "Tstwingly", entity_key: "tstwing", qualifier: { text_safe: true } },
    { kind: "alias", value: "Tstbig Robotics", entity_key: "tstwing", qualifier: { same_as: "tstbig" } }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.applied.length, 3);
  assert.equal(env.DB.rows("SELECT action, after_json FROM audit_log WHERE action = 'registry_edit'")[0].after_json, JSON.stringify({ op: "add", origin: "admin", n: 3 }));
  // An edge written by add carries the caller's universe.
  const e = await admin(env, { op: "add", edges: [{ from_key: "TST", kind: "rival", to_key: "tstwing" }] });
  assert.equal(e.status, 200);
  assert.equal(env.DB.rows("SELECT universe_id, origin FROM entity_edges WHERE to_key = 'tstwing' AND kind = 'rival'")[0].universe_id, "u1");
});

test("W-RA2-4: a seed upsert never changes an admin or approve row, and a sync never retires one", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const add = await admin(env, { op: "add", entities: [{ key: "tstnew", kind: "company", name: "Tstnew Robotics" }],
    ids: [{ kind: "display_name", value: "Tstnew Robotics", entity_key: "tstnew" }], edges: [{ from_key: "TST", kind: "customer", to_key: "tstnew" }] });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  const appr = await A.registryEdit(env, { op: "add", entities: [{ key: "tstappr", kind: "program", name: "Tstappr Program" }] }, WHO, { origin: "approve:u1:rec:12" });
  assert.equal(appr.ok, true);
  const rowsOf = () => env.DB.rows("SELECT key, kind, name, origin, retired_at FROM entities WHERE key IN ('tstnew', 'tstappr') ORDER BY key");
  const before = rowsOf();
  // A bundle that claims the same keys with other facts.
  const claim = await reversion({ ...BUNDLE, entities: [...BUNDLE.entities,
    { key: "tstnew", kind: "program", name: "Tstnew Seeded", status: "unknown", ticker: null, parent_key: null, same_as: null, origin: "seed:shared:aux" },
    { key: "tstappr", kind: "company", name: "Tstappr Seeded", status: "unknown", ticker: null, parent_key: null, same_as: null, origin: "seed:shared:aux" }] });
  assert.equal((await admin(env, { op: "sync", bundle: claim })).status, 200);
  assert.deepEqual(rowsOf(), before);
  assert.equal((await admin(env, { op: "sync", bundle: BUNDLE })).status, 200, "a bundle without them");
  assert.deepEqual(rowsOf(), before);
  assert.equal(env.DB.rows("SELECT retired_at FROM entity_edges WHERE to_key = 'tstnew'")[0].retired_at, null);
  const reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.equal(reg.entity("tstnew").name, "Tstnew Robotics");
});

test("W-RA2-5: add on a same-kind live key is idempotent and adds its new ids; a different kind is 409", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const before = env.DB.rows("SELECT * FROM entities WHERE key = 'tstwing'");
  const r = await admin(env, { op: "add", entities: [{ key: "tstwing", kind: "company", name: "Tstwing Other Name" }],
    ids: [{ kind: "display_name", value: "Tstwing Aerial", entity_key: "tstwing" }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.applied.map((x) => x.target_kind), ["id"]);
  assert.deepEqual(env.DB.rows("SELECT * FROM entities WHERE key = 'tstwing'"), before);
  const again = await admin(env, { op: "add", entities: [{ key: "tstwing", kind: "company", name: "Tstwing Other Name" }],
    ids: [{ kind: "display_name", value: "Tstwing Aerial", entity_key: "tstwing" }] });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.applied, []);
  const diff = await admin(env, { op: "add", entities: [{ key: "tstwing", kind: "program", name: "Tstwing Program" }] });
  assert.equal(diff.status, 409);
  // A legistar_<slug> approve landing on a seeded council of the same kind.
  const council = await A.registryEdit(env, { op: "add", entities: [{ key: "legistar_tstcity", kind: "agency", name: "Tstcity Council" }],
    ids: [{ kind: "legistar_client", value: "tstcity2", entity_key: "legistar_tstcity" }] }, WHO, { origin: "approve:u1:rec:3" });
  assert.equal(council.ok, true);
  assert.equal(council.applied.length, 1);
});

test("guard, text_safe and retire take the list form and delete nothing", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const counts = () => ["entities", "entity_ids", "entity_edges", "universe_entities"].map((t) => env.DB.rows(`SELECT COUNT(*) n FROM ${t}`)[0].n);
  const before = counts();
  const t = BUNDLE.ids.find((r) => r.entity_key === "TSTX" && r.kind === "term");
  const row = { kind: t.kind, scope: t.scope, norm: t.norm, entity_key: t.entity_key, lens: t.lens };
  assert.equal((await admin(env, { op: "text_safe", rows: [row], value: true })).status, 200);
  assert.equal((await admin(env, { op: "text_safe", rows: [row] })).status, 400, "value is required");
  assert.equal((await admin(env, { op: "retire", rows: [{ target_kind: "edge", universe_id: "u1", from_key: "TST", kind: "rival", to_key: "tstbig" }] })).status, 200);
  assert.equal((await admin(env, { op: "retire", rows: [{ target_kind: "edge", universe_id: "u2", from_key: "TST", kind: "rival", to_key: "tstbig" }] })).status, 400);
  assert.equal((await admin(env, { op: "retire", rows: [{ target_kind: "entity", key: "tstwing" }] })).status, 200);
  assert.deepEqual(counts(), before);
  const reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.equal(reg.ids.find((r) => r.entity_key === "TSTX" && r.kind === "term").qualifier.text_safe, true);
  assert.ok(!reg.edges("TST").some((e) => e.kind === "rival" && e.to_key === "tstbig"));
  assert.equal(reg.entity("tstwing"), null);
  assert.equal(env.DB.rows("SELECT COUNT(*) n FROM audit_log WHERE action = 'registry_edit'")[0].n, 3);
  assert.equal((await admin(env, { op: "add", dry_run: true })).status, 400);
});

test("add brings back a retired row: after an admin retire, and after a sync retired the seed row (approve included)", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  const hasEdge = (reg, to) => reg.edges("TST").some((e) => e.kind === "rival" && e.to_key === to);
  // 1. An admin add, its retire (list form), the same add again.
  const body = { op: "add", edges: [{ from_key: "TST", kind: "rival", to_key: "tstwing" }],
    ids: [{ kind: "display_name", value: "Tstwing Aerial", entity_key: "tstwing" }] };
  const first = await admin(env, body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.applied.length, 2);
  assert.equal((await admin(env, { op: "retire", rows: first.body.applied })).status, 200);
  let reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(!hasEdge(reg, "tstwing"));
  assert.ok(!reg.ids.some((r) => r.entity_key === "tstwing" && r.value === "Tstwing Aerial"));
  const again = await admin(env, body);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.deepEqual(again.body.applied, first.body.applied, "the re-add applies the same rows");
  reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(hasEdge(reg, "tstwing"), "the edge is back");
  assert.ok(reg.ids.some((r) => r.entity_key === "tstwing" && r.value === "Tstwing Aerial"), "the name is back");
  // A third add of live rows applies nothing (idempotent).
  assert.deepEqual((await admin(env, body)).body.applied, []);
  // An admin-retired entity comes back with a same-kind add; another kind is still 409.
  assert.equal((await admin(env, { op: "retire", rows: [{ target_kind: "entity", key: "tstwing" }] })).status, 200);
  assert.equal((await admin(env, { op: "add", entities: [{ key: "tstwing", kind: "program", name: "Tstwing Program" }] })).status, 409);
  const back = await admin(env, { op: "add", entities: [{ key: "tstwing", kind: "company", name: "Tstwing Robotics" }] });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.deepEqual(back.body.applied, [{ target_kind: "entity", key: "tstwing" }]);
  reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(reg.entity("tstwing"), "the entity is back");
  // 2. A sync retires the seed edge TST rival tstbig and the seed entity tstwing; an approve brings each back.
  const without = await reversion({ ...BUNDLE, edges: BUNDLE.edges.filter((e) => !(e.from_key === "TST" && e.kind === "rival" && e.to_key === "tstbig")),
    entities: BUNDLE.entities.filter((e) => e.key !== "tstwing"), ids: BUNDLE.ids.filter((r) => r.entity_key !== "tstwing"),
    members: BUNDLE.members.filter((m) => m.entity_key !== "tstwing") });
  assert.equal((await admin(env, { op: "sync", bundle: without, force: true })).status, 200);
  assert.ok(env.DB.rows("SELECT retired_at FROM entity_edges WHERE from_key = 'TST' AND kind = 'rival' AND to_key = 'tstbig'")[0].retired_at);
  assert.ok(env.DB.rows("SELECT retired_at FROM entities WHERE key = 'tstwing'")[0].retired_at);
  reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(!hasEdge(reg, "tstbig") && reg.entity("tstwing") === null);
  const appr = await A.registryEdit(env, { op: "add", edges: [{ from_key: "TST", kind: "rival", to_key: "tstbig" }] }, WHO, { origin: "approve:u1:rec:9" });
  assert.equal(appr.ok, true, JSON.stringify(appr));
  assert.equal(appr.applied.length, 1);
  const ent = await A.registryEdit(env, { op: "add", entities: [{ key: "tstwing", kind: "company", name: "Tstwing Robotics" }] }, WHO, { origin: "approve:u1:rec:10" });
  assert.equal(ent.ok, true, JSON.stringify(ent));
  assert.deepEqual(ent.applied, [{ target_kind: "entity", key: "tstwing" }]);
  reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(hasEdge(reg, "tstbig"), "the approved edge shows with no rebuild");
  assert.equal(reg.entity("tstwing").name, "Tstwing Robotics");
  const edgeRow = env.DB.rows("SELECT origin, retired_at FROM entity_edges WHERE from_key = 'TST' AND kind = 'rival' AND to_key = 'tstbig'")[0];
  assert.deepEqual({ ...edgeRow }, { origin: "approve:u1:rec:9", retired_at: null });
  // The restored rows are approve rows now: a later sync of either bundle keeps them.
  assert.equal((await admin(env, { op: "sync", bundle: without, force: true })).status, 200);
  reg = await loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(hasEdge(reg, "tstbig") && reg.entity("tstwing"));
  // Another kind is still 409, and writes nothing.
  const before = tables(env);
  const other = await A.registryEdit(env, { op: "add", entities: [{ key: "tstwing", kind: "program", name: "Tstwing Program" }] }, WHO, { origin: "admin" });
  assert.equal(other.status, 409);
  assert.deepEqual(tables(env), before);
});

test("snapshot pruning keeps the newest five versions", async () => {
  const env = newEnv();
  await admin(env, { op: "sync", bundle: BUNDLE });
  for (let i = 0; i < 7; i++) {
    const r = await admin(env, { op: "add", ids: [{ kind: "display_name", value: `Tstwing Unit ${i} Systems`, entity_key: "tstwing" }] });
    assert.equal(r.status, 200);
  }
  assert.equal(env.DB.rows("SELECT COUNT(DISTINCT version) n FROM registry_snapshots")[0].n, 5);
  const v = env.DB.rows("SELECT value FROM meta WHERE key = 'registry_version'")[0].value;
  assert.ok(env.DB.rows("SELECT 1 FROM registry_snapshots WHERE version = ?", v).length >= 3);
});

test("the sync takes runtime aux keys: unknown status, no display name, ticker and underscore merges, no managed hex key", async () => {
  const env = newEnv();
  const ins = env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts, coverage_subject)
    VALUES (?, 'syn_rt', ?, ?, 'unknown', ?, 'synthetic title', '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z', 'pending', 0, 0)`);
  let n = 0;
  for (const [k, name] of [["tsp", "Tsp"], ["tst_big", "Tst Big"], ["tstfresh", "Tstfresh"], ["managed_" + "a".repeat(32), "Other company"], ["media_tstpaper", "Industry media"]]) {
    ins.run(++n, k, name, `https://example.com/rt/${n}`);
  }
  const r = await admin(env, { op: "sync", bundle: BUNDLE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.runtime_keys, 4);
  const e = (k) => { const row = env.DB.rows("SELECT kind, status, same_as, origin FROM entities WHERE key = ?", k)[0]; return row ? { ...row } : undefined; };
  assert.deepEqual(e("tsp"), { kind: "company", status: "unknown", same_as: "tstpeer", origin: "seed:shared:runtime" });
  assert.equal(e("tst_big").same_as, "tstbig");
  assert.equal(e("tstfresh").same_as, null);
  assert.equal(e("media_tstpaper").kind, "media");
  assert.equal(e("managed_" + "a".repeat(32)), undefined);
  assert.equal(env.DB.rows("SELECT COUNT(*) n FROM entity_ids WHERE entity_key IN ('tsp', 'tst_big', 'tstfresh', 'media_tstpaper')")[0].n, 0);
});
