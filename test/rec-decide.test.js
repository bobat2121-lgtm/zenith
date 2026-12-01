// Phase 4 recommendations: the decide route (worker/src/rec-decide.js), POST /v1/recs/decide.
// R19 roles, the registry call and its origin, a registry failure, Approve selected, every cell of the
// action x candidate table, wrong_entity as wrong_name, audit rows (ids and statuses only), another
// universe's approve; W-RE3-1 no change to an approved or compiled candidate, W-RE3-2 reject on an
// approved recommendation is 409, W-RE3-3 rival only when picked, W-RE3-6 no registry gives 409 and
// no write, W-RE3-7 a Legistar approve is one op "add"; W-RE3-8 (the /v1 half) 409 with RECS off;
// R10 the universe binds, R11 the import walk. There is no undo.
// Synthetic rows only (test/helpers/rec-fixtures.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as F from "./helpers/rec-fixtures.js";

const { NOW, DAY, ago, recEnv, candidate, recs, recorded, WHO } = F;
const D = await import("../worker/src/rec-decide.js");
const { AUDIT_ACTIONS } = await import("../worker/src/lib.js");
const { default: worker } = await import("../worker/src/index.js");
const { TOKENS } = await import("./helpers/worker-env.js");

const REGISTRY_TOKEN = "registry-test-token";
let seq = 0;
// One recommendations row as the recommender writes it.
function rec(env, over = {}) {
  const n = ++seq;
  const r = { universe_id: "u1", kind: "entity", target_key: `synthco cell ${n}`, subject: "TST", name: `Synthco Cell ${n} Widgets`, top_trigger: "grader_counterparty",
    triggers: [{ trigger: "grader_counterparty", weight: 60, record: false, at: ago(DAY), ref: `coverage:${n}` }], strength: 59,
    proposal: { entity: { name: `Synthco Cell ${n} Widgets` }, edge: { kind: "partner", direction: "from_subject" }, feeds: [] },
    evidence: [{ ref: `coverage:${n}`, kind: "coverage", item_id: n, url: `https://news.example.com/c/${n}`, host: "news.example.com", title: "Synthetic story", at: ago(DAY),
      trigger: "grader_counterparty" }], seen: [`coverage:${n}`], hosts: ["news.example.com"], candidate_id: null, candidate_status: null, candidate_decided_at: null,
    status: "open", snooze_until: null, decisions: [], applied: null, history: 0, probe_state: "none", probe_next_at: null, created_at: ago(DAY), last_seen_at: ago(DAY),
    ...over };
  const cols = Object.keys(r);
  const v = (k) => (["triggers", "proposal", "evidence", "seen", "hosts", "decisions"].includes(k) || (k === "applied" && r[k] != null) ? JSON.stringify(r[k]) : r[k]);
  return Number(env.DB.db.prepare(`INSERT INTO recommendations (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map(v)).lastInsertRowid);
}
const one = (env, id) => recs(env, "u1").find((r) => r.id === id);
const cand = (env, id) => env.DB.rows("SELECT * FROM expansion_candidates WHERE id = ?", id)[0];
const audits = (env) => env.DB.rows("SELECT action, target_kind, target_id, before_json, after_json FROM audit_log WHERE action LIKE 'rec_%' ORDER BY id");
const plain = (rows) => rows.map((r) => ({ ...r }));
const registryRows = (env) => ({
  entities: plain(env.DB.rows("SELECT key, kind, name, origin FROM entities WHERE origin LIKE 'approve:%' ORDER BY key")),
  ids: plain(env.DB.rows("SELECT kind, entity_key, value, origin FROM entity_ids WHERE origin LIKE 'approve:%' ORDER BY kind, entity_key, value")),
  edges: plain(env.DB.rows("SELECT universe_id, from_key, kind, to_key, origin FROM entity_edges WHERE origin LIKE 'approve:%' ORDER BY from_key, kind, to_key")),
  overrides: plain(env.DB.rows("SELECT target_kind, target_key, field, value, origin FROM registry_overrides WHERE origin LIKE 'approve:%' ORDER BY target_key")),
});
const decide = async (env, body, deps) => {
  const r = await D.recDecide(env, body, WHO, deps);
  return { status: r.status, body: await r.json() };
};
// A registryEdit stand-in that records its calls and answers ok (or the given answer).
function editSpy(answer = null) {
  const calls = [];
  const f = async (env, op, who, opts) => { calls.push({ op, origin: opts?.origin }); return answer ?? { ok: true, version: "reg-stub", applied: [] }; };
  f.calls = calls;
  return f;
}
async function call(env, method, path, body, role = "app") {
  const token = { admin: TOKENS.ADMIN_TOKEN, app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN, registry: REGISTRY_TOKEN }[role];
  const init = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env);
  return { status: r.status, body: await r.json() };
}
async function readyEnv(over = {}) {
  const env = recEnv(over);
  await F.syncRegistry(env);
  return env;
}

// --- Roles and the switch -----------------------------------------------------------------------------------
test("R19: grader and registry tokens get 403 on every recommendation route with 0 D1 calls; app and admin decide; seed and probe are admin only", async () => {
  const routes = [["GET", "/v1/recs"], ["POST", "/v1/recs/decide"], ["POST", "/v1/admin/recs/sec-seed"], ["POST", "/v1/admin/recs/probe"]];
  for (const role of ["grader", "registry"]) {
    for (const [m, p] of routes) {
      const env = recEnv({ REGISTRY_TOKEN });
      env.DB = recorded(env.DB);
      const r = await call(env, m, p, m === "POST" ? { action: "approve", id: 1 } : undefined, role);
      assert.equal(r.status, 403, `${role} ${m} ${p}`);
      assert.equal(env.DB.counted.prepare + env.DB.counted.batch, 0, `${role} ${m} ${p}: no D1 call`);
    }
  }
  const env = recEnv({ REGISTRY_TOKEN });
  for (const role of ["app", "admin"]) assert.equal((await call(env, "POST", "/v1/recs/decide", { action: "approve", id: 999 }, role)).status, 404, role);
  for (const p of ["/v1/admin/recs/sec-seed", "/v1/admin/recs/probe"]) assert.equal((await call(env, "POST", p, {}, "app")).status, 403, `${p} app`);
});

test("W-RE3-8: POST /v1/recs/decide with RECS unset or off answers 409 'recommendations are off' with 0 D1 calls; with RECS=on it reaches recDecide", async () => {
  for (const v of [undefined, "off", "ON", "yes"]) {
    const env = recEnv({ RECS: v });
    env.DB = recorded(env.DB);
    const r = await call(env, "POST", "/v1/recs/decide", { action: "approve", id: 1 });
    assert.equal(r.status, 409, String(v));
    assert.deepEqual(r.body, { error: "recommendations are off" });
    assert.equal(env.DB.counted.prepare + env.DB.counted.batch, 0, `${v}: no D1 call`);
    const direct = await D.recDecide(env, { action: "approve", id: 1 }, WHO);
    assert.equal(direct.status, 409, "the handler's own first statement");
    assert.equal(env.DB.counted.prepare + env.DB.counted.batch, 0);
  }
  const env = recEnv();
  const r = await call(env, "POST", "/v1/recs/decide", { action: "nope", id: 1 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /^action must be one of approve, apply, reject, snooze, reopen, set_website$/);
});

test("validation: unknown action (undo included), reason, edge kind, entity key, ids or website is refused with 400 before any query", async () => {
  const env = recEnv();
  env.DB = recorded(env.DB);
  const bodies = [null, [], { action: "undo", id: 1 }, { action: "approve" }, { action: "approve", id: 0 }, { action: "approve", id: 1.5 },
    { action: "reject", id: 1 }, { action: "reject", id: 1, reason: "nope" }, { action: "approve", id: 1, reason: "not_relevant" },
    { action: "approve", id: 1, edge_kind: "owns" }, { action: "snooze", id: 1, edge_kind: "watch" }, { action: "approve", id: 1, entity_key: "bad key!" },
    { action: "approve", ids: [] }, { action: "approve", ids: Array.from({ length: 21 }, (_, i) => i + 1) }, { action: "reject", ids: [1, 2], reason: "not_relevant" },
    { action: "approve", id: 1, ids: [2] }, { action: "approve", id: 1, note: 5 }, { action: "set_website", id: 1 },
    ...["http://example.com/", "https://example.com/path", "https://example.com:8443/", "https://127.0.0.1/", "https://localhost/", "https://x.workers.dev/",
      "https://example.com/?q=1", "javascript:alert(1)", "https://user:pw@example.com/"].map((website) => ({ action: "set_website", id: 1, website })),
    { action: "approve", id: 1, website: "https://example.com/" }];
  for (const b of bodies) {
    const r = await decide(env, b);
    assert.equal(r.status, 400, JSON.stringify(b));
  }
  assert.equal(env.DB.counted.prepare + env.DB.counted.batch, 0, "no query for a bad body");
  assert.equal(D.websiteOf("https://Example.COM"), "https://example.com/");
  assert.ok(!D.REC_ACTIONS.includes("undo"), "no undo");
});

// --- Approve -----------------------------------------------------------------------------------------------------
test("R19: approve calls the registry once with origin approve:u1:rec:<id>, then the guarded update; the rows are additive", async () => {
  const env = await readyEnv();
  const id = rec(env, { name: "Synthco Approve Widgets", target_key: "synthco approve widgets", proposal: { entity: { name: "Synthco Approve Widgets" },
    edge: { kind: "partner", direction: "from_subject" }, ids: [{ kind: "cik", value: "1", from: "sec_cik", match: "exact" }, { kind: "cik", value: "2", match: "possible" }],
    feeds: [7] } });
  const spy = editSpy();
  let r = await decide(env, { action: "approve", id }, { registryEdit: spy });
  assert.equal(r.status, 200);
  assert.equal(spy.calls.length, 1);
  assert.equal(spy.calls[0].origin, `approve:u1:rec:${id}`);
  assert.deepEqual(spy.calls[0].op, { op: "add",
    entities: [{ key: "synthco_approve_widgets", kind: "company", name: "Synthco Approve Widgets" }],
    ids: [{ entity_key: "synthco_approve_widgets", kind: "display_name", value: "Synthco Approve Widgets" }, { entity_key: "synthco_approve_widgets", kind: "cik", value: "1" }],
    edges: [{ from_key: "TST", kind: "partner", to_key: "synthco_approve_widgets" }], parents: [] });
  const row = one(env, id);
  assert.equal(row.status, "approved");
  assert.deepEqual(row.applied.skipped, [{ kind: "cik", value: "2", why: "possible" }], "a possible id is never attached");
  assert.deepEqual(row.applied.feeds, [7], "ok feeds are listed for phase 6");
  assert.equal(row.decisions.at(-1).action, "approve");
  assert.equal(row.decisions.at(-1).edge_kind, "partner");

  // The real registry: the rows carry the approve origin; an approved row cannot be approved again.
  const id2 = rec(env, { name: "Synthco Real Widgets", target_key: "synthco real widgets", proposal: { entity: { name: "Synthco Real Widgets" },
    edge: { kind: "customer" }, parent: "TST", feeds: [] } });
  r = await decide(env, { action: "approve", id: id2, note: "  synthetic   note " });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const reg = registryRows(env);
  assert.deepEqual(reg.entities, [{ key: "synthco_real_widgets", kind: "company", name: "Synthco Real Widgets", origin: `approve:u1:rec:${id2}` }]);
  assert.deepEqual(reg.edges, [{ universe_id: "u1", from_key: "TST", kind: "customer", to_key: "synthco_real_widgets", origin: `approve:u1:rec:${id2}` }]);
  assert.deepEqual(reg.overrides.map((o) => [o.target_kind, o.target_key, o.field, o.value]), [["entity", "synthco_real_widgets", "parent_key", "TST"]]);
  assert.ok(reg.ids.some((x) => x.kind === "display_name" && x.entity_key === "synthco_real_widgets"));
  const after = one(env, id2);
  assert.equal(after.applied.origin, `approve:u1:rec:${id2}`);
  assert.ok(after.applied.rows.length >= 3, "the applied list names the rows written");
  assert.equal(after.decisions.at(-1).note, "synthetic note");
  assert.equal((await decide(env, { action: "approve", id: id2 })).status, 409, "already approved");
  assert.equal((await decide(env, { action: "apply", id: id2 })).status, 409, "already applied");
  assert.deepEqual(registryRows(env), reg, "nothing more written");
  const a = audits(env).filter((x) => x.action === "rec_approve");
  assert.deepEqual(a.map((x) => x.target_id), [String(id), String(id2)], "one audit row per approval");
  for (const x of a) {
    assert.deepEqual(JSON.parse(x.before_json), { status: "open" });
    assert.deepEqual(Object.keys(JSON.parse(x.after_json)).sort(), ["rows", "status"], "ids and statuses only");
  }
});

test("R19: a registry failure leaves the row open and writes nothing; a retry succeeds without duplicate rows", async () => {
  const env = await readyEnv();
  const id = rec(env, { name: "Synthco Retry Widgets", target_key: "synthco retry widgets", proposal: { entity: { name: "Synthco Retry Widgets" }, edge: { kind: "supplier" } } });
  const failing = editSpy({ ok: false, status: 500, error: "synthetic failure" });
  let r = await decide(env, { action: "approve", id }, { registryEdit: failing });
  assert.equal(r.status, 500);
  assert.match(r.body.error, /synthetic failure/);
  assert.equal(one(env, id).status, "open");
  assert.deepEqual(one(env, id).decisions, []);
  assert.equal(audits(env).length, 0);
  r = await decide(env, { action: "approve", id });
  assert.equal(r.status, 200);
  const once = registryRows(env);
  assert.equal(once.entities.length, 1);
  // The same rows again (a second recommendation for the same name and link): the registry adds nothing.
  const id2 = rec(env, { name: "Synthco Retry Widgets", target_key: "synthco retry widgets", subject: "TS2", proposal: { entity: { name: "Synthco Retry Widgets" },
    edge: { kind: "supplier" } } });
  r = await decide(env, { action: "approve", id: id2 });
  assert.equal(r.status, 200);
  const twice = registryRows(env);
  assert.equal(twice.entities.length, 1, "no duplicate entity");
  assert.equal(twice.ids.length, once.ids.length, "no duplicate id");
  assert.equal(twice.edges.length, 2, "only the new edge from TS2");
});

test("R19: Approve selected sends every row to the registry in one op 'add'", async () => {
  const env = await readyEnv();
  const ids = [1, 2, 3].map((n) => rec(env, { name: `Synthco Batch ${["One", "Two", "Three"][n - 1]} Widgets`, target_key: `synthco batch ${n}`,
    proposal: { entity: { name: `Synthco Batch ${["One", "Two", "Three"][n - 1]} Widgets` }, edge: { kind: "watch" } } }));
  const spy = editSpy();
  const r = await decide(env, { action: "approve", ids }, { registryEdit: spy });
  assert.equal(r.status, 200);
  assert.equal(spy.calls.length, 1, "one registry call");
  assert.equal(spy.calls[0].op.entities.length, 3);
  assert.equal(spy.calls[0].origin, `approve:u1:rec:${Math.min(...ids)}`);
  assert.deepEqual(r.body.decided.map((x) => x.id), ids);
  for (const id of ids) assert.equal(one(env, id).status, "approved");
  assert.equal(audits(env).filter((a) => a.action === "rec_approve").length, 3, "one audit row each");
});

test("W-RE3-6: approve with no registry loaded answers 409 'registry not ready' and writes nothing", async () => {
  const env = recEnv();
  const id = rec(env);
  const before = one(env, id);
  const spy = editSpy();
  const r = await decide(env, { action: "approve", id }, { registryEdit: spy });
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { error: "registry not ready" });
  assert.equal(spy.calls.length, 0);
  assert.deepEqual(one(env, id), before, "the row still lists, unchanged");
  assert.equal(audits(env).length, 0);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM entities")[0].n, 0);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM registry_overrides")[0].n, 0);
});

test("W-RE3-3: approve-derived edges are never rival unless the owner picks rival", async () => {
  for (const kind of ["watch", "relationship", "customer", "supplier", "partner", "program"]) {
    assert.equal(D.defaultEdgeKind({ edge: { kind } }), kind, kind);
  }
  for (const kind of ["rival", "peer", "channel_partner", undefined, "owns"]) assert.equal(D.defaultEdgeKind({ edge: { kind } }), "relationship", String(kind));
  assert.equal(D.defaultEdgeKind({}), "relationship");
  const env = await readyEnv();
  const a = rec(env, { name: "Synthco Rival One", target_key: "synthco rival one", proposal: { entity: { name: "Synthco Rival One" }, edge: { kind: "rival" }, rival_hint: true } });
  const b = rec(env, { name: "Synthco Rival Two", target_key: "synthco rival two", proposal: { entity: { name: "Synthco Rival Two" }, edge: { kind: "relationship" }, rival_hint: true } });
  assert.equal((await decide(env, { action: "approve", id: a })).status, 200);
  assert.equal((await decide(env, { action: "approve", id: b, edge_kind: "rival" })).status, 200);
  const edges = registryRows(env).edges.map((e) => [e.to_key, e.kind]);
  assert.deepEqual(edges, [["synthco_rival_one", "relationship"], ["synthco_rival_two", "rival"]]);
});

test("W-RE3-7: a Legistar approve is exactly one op 'add': the agency, its legistar_client id and a watch edge; only with an ok probe", async () => {
  const env = await readyEnv();
  const id = rec(env, { kind: "legistar", target_key: "legistar:exampleville", name: "Exampleville", top_trigger: "wide_net_place",
    proposal: { slugs: ["exampleville", "cityofexampleville", "examplevillecounty"], feeds: [] } });
  const spy = editSpy();
  let r = await decide(env, { action: "approve", id }, { registryEdit: spy });
  assert.equal(r.status, 409, "no ok probe yet");
  assert.equal(spy.calls.length, 0);
  env.DB.db.prepare(`INSERT INTO feed_probes (target_key, kind, url, origin, status, http, tries, detail, checked_at)
    VALUES ('legistar:exampleville', 'legistar_client', 'https://webapi.legistar.com/v1/exampleville/bodies?$top=1', 'auto', 'ok', 200, 1, '{"slug":"exampleville"}', ?)`).run(ago(DAY));
  r = await decide(env, { action: "approve", id }, { registryEdit: spy });
  assert.equal(r.status, 200);
  assert.equal(spy.calls.length, 1);
  assert.deepEqual(spy.calls[0].op, { op: "add", entities: [{ key: "legistar_exampleville", kind: "agency", name: "Exampleville (Legistar)" }],
    ids: [{ entity_key: "legistar_exampleville", kind: "legistar_client", scope: "any", value: "exampleville" }],
    edges: [{ from_key: "TST", kind: "watch", to_key: "legistar_exampleville" }], parents: [] });
  assert.equal(one(env, id).applied.task, undefined, "no task text");
  // Through the real registry: the rows land.
  const id2 = rec(env, { kind: "legistar", target_key: "legistar:exampleton", name: "Exampleton", proposal: { slugs: ["exampleton"], feeds: [] } });
  env.DB.db.prepare(`INSERT INTO feed_probes (target_key, kind, url, origin, status, http, tries, detail, checked_at)
    VALUES ('legistar:exampleton', 'legistar_client', 'https://webapi.legistar.com/v1/exampleton/bodies?$top=1', 'auto', 'ok', 200, 1, '{"slug":"exampleton"}', ?)`).run(ago(DAY));
  r = await decide(env, { action: "approve", id: id2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const reg = registryRows(env);
  assert.deepEqual(reg.entities.map((e) => [e.key, e.kind]), [["legistar_exampleton", "agency"]]);
  assert.deepEqual(reg.ids.map((x) => [x.kind, x.entity_key, x.value]), [["legistar_client", "legistar_exampleton", "exampleton"]]);
  assert.deepEqual(reg.edges.map((e) => [e.from_key, e.kind, e.to_key]), [["TST", "watch", "legistar_exampleton"]]);
});

test("R19: approve never attaches to a known trap; an ambiguous name needs one of its keys; a rename adds the old name and the new legal name to the subject", () => {
  const base = { id: 9, kind: "edge", subject: "TST", name: "Synthco Trap", proposal: { entity: { name: "Synthco Trap", entity_key: "TSTX" }, not_entity: ["TSTX"] } };
  assert.equal(D.buildOps(base).code, 409);
  const amb = { id: 9, kind: "edge", subject: "TST", name: "Synthco Amb", proposal: { entity: { name: "Synthco Amb" }, ambiguous: ["TS2", "TSTX"], edge: { kind: "watch" } } };
  assert.equal(D.buildOps(amb).code, 400);
  assert.equal(D.buildOps(amb, { entityKey: "TSTY" }).code, 400);
  assert.deepEqual(D.buildOps(amb, { entityKey: "TS2" }).ops.edges, [{ from_key: "TST", kind: "watch", to_key: "TS2" }]);
  const alias = { id: 9, kind: "alias", subject: "TST", name: "Old Synthco Corp", proposal: { renamed_to: "New Synthco Inc.",
    ids: [{ kind: "alias", value: "Old Synthco Corp", qualifier: { from: "former_name", to: "2026-01-02" } }, { kind: "legal_name", value: "New Synthco Inc." }] } };
  const o = D.buildOps(alias);
  assert.deepEqual(o.ops, { entities: [], edges: [], parents: [], ids: [
    { entity_key: "TST", kind: "alias", value: "Old Synthco Corp", qualifier: { from: "former_name", to: "2026-01-02" } },
    { entity_key: "TST", kind: "legal_name", value: "New Synthco Inc." }] }, "names are added beside the old ones; nothing is retired");
});

test("R19: another universe's approve writes only its edge and returns the shared rows in applied.proposed", () => {
  const known = { id: 4, kind: "edge", subject: "TST", name: "Synthco Known", proposal: { entity: { name: "Synthco Known", entity_key: "TS2" }, edge: { kind: "customer" },
    ids: [{ kind: "cik", value: "1", match: "exact" }] } };
  const u2 = D.buildOps(known, { universe: "u2" });
  assert.deepEqual(u2.ops, { entities: [], ids: [], edges: [{ from_key: "TST", kind: "customer", to_key: "TS2" }], parents: [] });
  assert.deepEqual(u2.proposed.ids, [{ entity_key: "TS2", kind: "cik", value: "1" }]);
  const fresh = { id: 5, kind: "entity", subject: "TST", name: "Synthco Fresh Widgets", proposal: { entity: { name: "Synthco Fresh Widgets" }, edge: { kind: "watch" } } };
  const f2 = D.buildOps(fresh, { universe: "u2" });
  assert.deepEqual(f2.ops, { entities: [], ids: [], edges: [], parents: [] }, "no edge to an entity that does not exist yet");
  assert.equal(f2.proposed.entities.length, 1);
  assert.equal(D.buildOps(fresh, { universe: "u1" }).proposed, null);
});

// --- The candidate table ---------------------------------------------------------------------------------------
// Rec action -> the status its recommendation starts in, and the candidate action each candidate status gets.
const CELLS = {
  approve: { from: "open", pending: "approve", approved: null, rejected: "approve", known: null, compiled: null },
  apply: { from: "approved", pending: null, approved: null, rejected: null, known: null, compiled: null },
  reject: { from: "open", pending: "reject", approved: null, rejected: null, known: null, compiled: null },
  snooze: { from: "open", pending: null, approved: null, rejected: null, known: null, compiled: null },
  reopen: { from: "rejected", pending: null, approved: null, rejected: null, known: null, compiled: null },
  set_website: { from: "open", pending: null, approved: null, rejected: null, known: null, compiled: null },
};
const NEXT = { approve: "approved", reject: "rejected" };
test("R19: every cell of the action x candidate status table; W-RE3-1 an approved or compiled candidate never changes", async () => {
  const env = await readyEnv();
  let n = 0;
  for (const [action, cells] of Object.entries(CELLS)) {
    for (const st of ["pending", "approved", "rejected", "known", "compiled"]) {
      n++;
      const name = `Synthco Matrix ${String.fromCharCode(64 + Math.ceil(n / 26))}${String.fromCharCode(64 + ((n - 1) % 26) + 1)} Widgets`;
      const key = name.toLowerCase().replace(/ widgets$/, " widgets");
      const cid = candidate(env, { dedupe_key: key, name, status: st, decisions: st === "pending" ? [] : [{ at: ago(2 * DAY), by: "app", action: st === "known" ? "known" : st }] });
      const id = rec(env, { name, target_key: key, status: cells.from, candidate_id: cid, candidate_status: st, proposal: { entity: { name }, edge: { kind: "partner" } } });
      const before = cand(env, cid);
      const body = { action, id, ...(action === "reject" ? { reason: "wrong_entity" } : {}), ...(action === "set_website" ? { website: "https://synthco.example.com/" } : {}) };
      const r = await decide(env, body);
      assert.equal(r.status, 200, `${action} x ${st}: ${JSON.stringify(r.body)}`);
      const after = cand(env, cid);
      if (cells[st]) {
        assert.equal(after.status, NEXT[cells[st]], `${action} x ${st}`);
        const last = JSON.parse(after.decisions).at(-1);
        assert.equal(last.action, cells[st]);
        if (cells[st] === "reject") assert.equal(last.reason, "wrong_name", "wrong_entity is wrong_name on the candidate");
        assert.equal(r.body.candidate.action, cells[st]);
      } else {
        assert.deepEqual(after, before, `${action} x ${st}: the candidate is unchanged`);
      }
    }
  }
  for (const st of ["approved", "compiled"]) {
    const cid = candidate(env, { dedupe_key: `synthco held ${st}`, name: `Synthco Held ${st}`, status: st });
    const before = cand(env, cid);
    for (const [action, extra] of [["approve", {}], ["reject", { reason: "not_relevant" }]]) {
      const id = rec(env, { name: `Synthco Held ${st} ${action}`, target_key: `synthco held ${st} ${action}`, candidate_id: cid, candidate_status: st,
        proposal: { entity: { name: `Synthco Held ${st} ${action}` }, edge: { kind: "watch" } } });
      assert.equal((await decide(env, { action, id, ...extra })).status, 200);
      assert.deepEqual(cand(env, cid), before, `W-RE3-1: ${action} on a ${st} candidate writes no candidate change`);
    }
  }
});

test("W-RE3-2: reject on an approved recommendation answers 409 and writes nothing; reject on known or rejected too", async () => {
  const env = recEnv();
  for (const status of ["approved", "known", "rejected"]) {
    const id = rec(env, { status });
    const before = one(env, id);
    const r = await decide(env, { action: "reject", id, reason: "not_relevant" });
    assert.equal(r.status, 409, status);
    assert.match(r.body.error, /reject applies to open or snoozed only/);
    assert.deepEqual(one(env, id), before);
  }
  assert.equal(audits(env).length, 0);
});

test("snooze, reopen and set_website: their statements, audit actions and fields; another universe's id answers 404 like an unknown id", async () => {
  const env = recEnv();
  const id = rec(env);
  let r = await D.recDecide(env, { action: "snooze", id }, WHO, { now: NOW });
  assert.equal(r.status, 200);
  assert.equal(one(env, id).status, "snoozed");
  assert.equal(one(env, id).snooze_until, new Date(NOW + 30 * DAY).toISOString());
  r = await D.recDecide(env, { action: "reopen", id }, WHO);
  assert.equal(r.status, 200);
  assert.equal(one(env, id).status, "open");
  assert.equal(one(env, id).snooze_until, null);
  r = await D.recDecide(env, { action: "reject", id, reason: "too_small" }, WHO);
  assert.equal(one(env, id).decisions.at(-1).hosts_n, 1, "the reopen rule's host baseline");
  r = await D.recDecide(env, { action: "set_website", id, website: "https://synthco.example.com" }, WHO, { now: NOW });
  assert.equal(r.status, 200);
  const row = one(env, id);
  assert.equal(row.status, "rejected", "the status is kept");
  assert.equal(row.proposal.website, "https://synthco.example.com/");
  assert.equal(row.proposal.website_by, "owner");
  assert.equal(row.probe_state, "todo");
  assert.equal(row.probe_next_at, new Date(NOW).toISOString());
  assert.deepEqual(audits(env).map((a) => a.action), ["rec_snooze", "rec_reopen", "rec_reject", "rec_website"]);
  for (const a of audits(env)) {
    assert.equal(a.target_kind, "recommendation");
    assert.equal(a.target_id, String(id));
    assert.deepEqual(Object.keys(JSON.parse(a.before_json)), ["status"]);
  }
  for (const a of ["rec_approve", "rec_apply", "rec_reject", "rec_snooze", "rec_reopen", "rec_website", "rec_seed"]) assert.ok(AUDIT_ACTIONS.includes(a), a);
  assert.ok(!AUDIT_ACTIONS.includes("rec_undo"), "no undo action");
  env.DB.db.prepare("INSERT INTO universes (id, label, created_at) VALUES ('u2', 'second', ?)").run(ago(DAY));
  const other = rec(env, { universe_id: "u2", target_key: "synthco other" });
  const x = await D.recDecide(env, { action: "snooze", id: other }, WHO);
  assert.equal(x.status, 404);
  assert.deepEqual(await x.json(), { error: `unknown recommendation ${other}` });
  const y = await D.recDecide(env, { action: "snooze", id: 999999 }, WHO);
  assert.deepEqual(await y.json(), { error: "unknown recommendation 999999" });
});

test("apply: a Tuning-page approval mirrored as approved with no registry rows gets them; its candidate is untouched", async () => {
  const env = await readyEnv();
  const cid = candidate(env, { dedupe_key: "synthco applied widgets", name: "Synthco Applied Widgets", status: "approved" });
  const id = rec(env, { name: "Synthco Applied Widgets", target_key: "synthco applied widgets", status: "approved", candidate_id: cid, candidate_status: "approved",
    proposal: { entity: { name: "Synthco Applied Widgets" }, edge: { kind: "program" } } });
  const before = cand(env, cid);
  const r = await decide(env, { action: "apply", id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(one(env, id).status, "approved");
  assert.ok(one(env, id).applied.rows.length >= 2);
  assert.deepEqual(cand(env, cid), before);
  assert.deepEqual(audits(env).map((a) => a.action), ["rec_apply"]);
  assert.equal(registryRows(env).edges[0].kind, "program");
});

test("apply: two applies of one row at once write the registry rows once; the second answers 409 and the first one's applied record is kept", async () => {
  const env = await readyEnv();
  const id = rec(env, { name: "Synthco Twice Widgets", target_key: "synthco twice widgets", status: "approved",
    proposal: { entity: { name: "Synthco Twice Widgets" }, edge: { kind: "partner" } } });
  const got = await Promise.all([decide(env, { action: "apply", id }), decide(env, { action: "apply", id })]);
  assert.deepEqual(got.map((r) => r.status).sort(), [200, 409], JSON.stringify(got.map((r) => r.body)));
  assert.match(got.find((r) => r.status === 409).body.error, /changed while deciding/);
  const row = one(env, id);
  assert.equal(row.status, "approved");
  assert.ok(row.applied.rows.length >= 2, "the rows written are still recorded");
  assert.deepEqual(audits(env).map((a) => a.action), ["rec_apply"], "one audit row");
  assert.match(D.decideSql("apply"), / AND applied IS NULL$/);
  for (const a of ["approve", "reject", "snooze", "reopen"]) assert.equal(D.decideSql(a), D.SQL.decide(D.FROM[a]), `${a}: the spec's statement`);
});

test("a candidate step that fails after the recommendation update still answers 200 and writes the audit row (reject and approve)", async () => {
  const env = await readyEnv();
  const inner = env.DB;
  const failing = new Proxy(inner, { get(t, k) {
    if (k === "prepare") return (sql) => { if (/^UPDATE expansion_candidates/.test(sql)) throw new Error("D1_ERROR: synthetic"); return t.prepare(sql); };
    const v = t[k];
    return typeof v === "function" ? v.bind(t) : v;
  } });
  const e = { ...env, DB: failing };
  const c1 = candidate(env, { dedupe_key: "synthco failing one", name: "Synthco Failing One" });
  const a = rec(env, { name: "Synthco Failing One", target_key: "synthco failing one", candidate_id: c1, candidate_status: "pending" });
  const r1 = await decide(e, { action: "reject", id: a, reason: "not_relevant" });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.deepEqual(r1.body.candidate, { id: c1, skipped: "candidate step failed" });
  assert.equal(one(env, a).status, "rejected");
  assert.equal(cand(env, c1).status, "pending", "the candidate is unchanged");
  const c2 = candidate(env, { dedupe_key: "synthco failing two", name: "Synthco Failing Two" });
  const b = rec(env, { name: "Synthco Failing Two", target_key: "synthco failing two", candidate_id: c2, candidate_status: "pending",
    proposal: { entity: { name: "Synthco Failing Two" }, edge: { kind: "partner" } } });
  const r2 = await decide(e, { action: "approve", id: b });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.candidate.skipped, "candidate step failed");
  assert.equal(one(env, b).status, "approved");
  const rows = audits(env);
  assert.deepEqual(rows.map((x) => x.action), ["rec_reject", "rec_approve"]);
  assert.equal(JSON.parse(rows[0].after_json).candidate.skipped, true);
});

test("a Tuning-page approve that lands after the candidate read is not undone by a rec reject: the step refuses as changed meanwhile", async () => {
  const env = await readyEnv();
  const inner = env.DB;
  let cid = null;
  // The candidate read sees pending; the approve lands right after it, before the candidate step decides.
  const racy = new Proxy(inner, { get(t, k) {
    if (k === "prepare") return (sql) => {
      const st = t.prepare(sql);
      if (sql !== D.SQL.candidate) return st;
      return { bind: (...a) => { const b = st.bind(...a); return { first: async () => {
        const row = await b.first();
        inner.db.prepare("UPDATE expansion_candidates SET status = 'approved', decisions = json_insert(decisions, '$[#]', json(?)) WHERE id = ?")
          .run(JSON.stringify({ at: ago(0), by: "app", action: "approve" }), cid);
        return row;
      } }; } };
    };
    const v = t[k];
    return typeof v === "function" ? v.bind(t) : v;
  } });
  cid = candidate(env, { dedupe_key: "synthco racing widgets", name: "Synthco Racing Widgets" });
  const id = rec(env, { name: "Synthco Racing Widgets", target_key: "synthco racing widgets", candidate_id: cid, candidate_status: "pending" });
  const r = await decide({ ...env, DB: racy }, { action: "reject", id, reason: "not_relevant" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(one(env, id).status, "rejected", "the recommendation decision stands");
  assert.equal(cand(env, cid).status, "approved", "the approval is kept");
  assert.deepEqual(JSON.parse(cand(env, cid).decisions).map((d) => d.action), ["approve"]);
  assert.equal(r.body.candidate.was, "pending");
  assert.match(r.body.candidate.skipped, /changed meanwhile/);
});

test("the decide row read is a primary-key lookup per id, not a range over the universe", () => {
  const env = recEnv();
  for (let i = 0; i < 300; i++) rec(env, { target_key: `synthco plan ${i}` });
  const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${D.SQL.rows}`).all("u1", "[1, 2]").map((r) => r.detail).join(" | ");
  assert.match(plan, /SEARCH recommendations USING INTEGER PRIMARY KEY \(rowid=\?\)/, plan);
  assert.doesNotMatch(plan, /rec_open/, plan);
});

// --- Source checks ---------------------------------------------------------------------------------------------
test("R10: every recommendations SELECT and UPDATE in rec-decide.js binds universe_id; none comes from a body or a query", () => {
  const own = [D.SQL.rows, D.SQL.decide(["open"]), D.SQL.decide(D.FROM.set_website), D.SQL.website];
  for (const s of own) {
    assert.match(s, /\b(?:FROM|UPDATE) recommendations\b/);
    assert.match(s, /universe_id = \?/, s.slice(0, 80));
  }
  const code = readFileSync(new URL("../worker/src/rec-decide.js", import.meta.url), "utf8");
  assert.equal((code.match(/\b(?:FROM|UPDATE) recommendations\b/g) || []).length, 3, "every statement is in SQL");
  assert.doesNotMatch(code, /body\.universe_id|searchParams\.get\("universe/);
});

test("R11: rec-decide.js reaches no Discord, delivery, budget, ingest, expansion, SEC party or tuning module", () => {
  const SRC = new URL("../worker/src/", import.meta.url);
  const seen = new Set();
  const go = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const m of readFileSync(new URL(f, SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)) go(m[1]);
  };
  go("rec-decide.js");
  assert.ok(seen.has("registry-admin.js") && seen.has("expansion-decide.js"));
  for (const f of ["delivery.js", "discord.js", "budget.js", "ingest.js", "expansion.js", "sec-parties.js", "tuning.js"]) assert.ok(!seen.has(f), f);
  const direct = [...readFileSync(new URL("rec-decide.js", SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(direct)], ["expansion-decide.js", "lib.js", "rec-meta.js", "registry-admin.js"]);
  assert.doesNotMatch(readFileSync(new URL("portal.js", SRC), "utf8"), /from\s+"\.\/rec-decide\.js"/, "portal.js never imports rec-decide.js");
});
