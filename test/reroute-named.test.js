// ROUTE_NAMED: moving existing Coverage rows to Auxiliary (POST /v1/admin/requeue {mode: "reroute_named"},
// reroute-named.js): dry run by default, 409 live with the switch off, the grade and label carried, the row out of the
// Coverage reads (lib.js movedOffSql) and on Auxiliary, the aux regrade floored at the carried score. Synthetic titles
// and own names on the catalog's real source keys; example.com URLs.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { pickToLabel } = await import("../worker/src/brief.js");
const { setOwnNamesForTest } = await import("../worker/src/own-names.js");

const NAMES = {
  near_default: 60,
  context_sets: {},
  names: {
    ONDS: [{ phrase: "Synthondo Systems", case: "i" }],
    AGLT: [{ phrase: "Synthagile Bots", case: "i" }],
  },
  traps: {},
};
before(() => setOwnNamesForTest(NAMES));
after(() => setOwnNamesForTest(null));

const HOUR = 3_600_000, DAY = 86_400_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

function setup(extra = {}) {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return { DB: zenithDb(), NEWS: news, ...TOKENS, ...extra };
}
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((x) => ({ ...x }));
const one = (env, sql, ...a) => rows(env, sql, ...a)[0];
const byTitle = (env, table, re) => rows(env, `SELECT * FROM ${table}`).find((x) => re.test(x.title));
const claimAux = async (env, body = { limit: 10, run_id: "run-a" }) => (await request(worker, env, "POST", "/v1/aux/claim", { role: "grader", body })).body;
const claimCov = async (env, body = { limit: 10, run_id: "run-c" }) => (await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body })).body;
const auxGrade = (item_id, over = {}) => ({ item_id, entity: "SSEN", score: 75, band: "digest", event_type: "contract", why: "SSEN picked a drone inspector.",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
const covGrade = (item_id, over = {}) => ({ item_id, score: 50, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"], ...over });
const feedIds = async (env, path) => (await request(worker, env, "GET", path, { role: "app" })).body.items.map((i) => i.item_id);

// --- existing rows: the move --------------------------------------------------------------------------------
async function gradedEnv(extra = {}) {
  const env = setup(extra);
  insertNews(env.NEWS, [
    { source_key: "ssen_news", title: "SSEN connects a new substation", first_seen: iso(3 * HOUR) },
    { source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(2 * HOUR) },
  ]);
  await ingest({ DB: env.DB, NEWS: env.NEWS, ...TOKENS }); // stored as today (switch off): both on Coverage
  const claim = await claimCov(env);
  const grades = claim.items.map((i) => covGrade(i.item_id, { score: 72 }));
  const res = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-c", grades } });
  assert.equal(res.body.accepted, 2, JSON.stringify(res.body));
  const sub = byTitle(env, "items", /substation/);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, grade_id, ticker, created_at) VALUES (?, 'high', ?, ?, ?)").run(sub.id, sub.grade_id, sub.ticker, iso(HOUR));
  return env;
}
const reroute = (env, body) => request(worker, env, "POST", "/v1/admin/requeue", { body: { mode: "reroute_named", ...body } });

test("RR-1: dry run by default (switch off too), nothing written; a live run with the switch off is 409", async () => {
  const env = await gradedEnv();
  const sub = byTitle(env, "items", /substation/);
  const before = JSON.stringify(rows(env, "SELECT * FROM items")) + JSON.stringify(rows(env, "SELECT * FROM aux_items"));
  const dry = await reroute(env, { since: iso(DAY).slice(0, 10) });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.dry_run, true);
  const byId = Object.fromEntries(dry.body.items.map((x) => [x.item_id, x]));
  assert.deepEqual([byId[sub.id].verdict, byId[sub.id].action, byId[sub.id].aux, byId[sub.id].carried, byId[sub.id].labels], ["not_named", "move", "insert", 72, 1]);
  const named = byTitle(env, "items", /Synthondo/);
  assert.deepEqual([byId[named.id].verdict, byId[named.id].action], ["names:ONDS", "skip:named"]);
  assert.equal(JSON.stringify(rows(env, "SELECT * FROM items")) + JSON.stringify(rows(env, "SELECT * FROM aux_items")), before);
  assert.equal((await reroute(env, { since: iso(DAY).slice(0, 10), dry_run: false })).status, 409);
  assert.equal((await reroute(env, {})).status, 400);
});

test("RR-2: live, switch on: the row is parked, its aux row is pending with the grade carried and the label; it leaves Coverage reads and shows on Auxiliary; a lower aux regrade keeps the carried score", async () => {
  const env = await gradedEnv({ ROUTE_NAMED: "on" });
  const sub = byTitle(env, "items", /substation/);
  assert.ok((await feedIds(env, "/v1/feed?order=newest")).includes(sub.id));
  const res = await reroute(env, { item_ids: [sub.id], dry_run: false });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.parked, res.body.aux_rows, res.body.carried, res.body.labels], [1, 1, 1, 1]);
  const parked = byTitle(env, "items", /substation/);
  assert.deepEqual([parked.state, parked.skip_reason, parked.named_via, parked.grade_id], ["skipped", "not_named", "owner:moved", sub.grade_id]);
  const aux = byTitle(env, "aux_items", /substation/);
  assert.deepEqual([aux.state, aux.coverage_subject, aux.affects], ["pending", 1, "ONDS"]);
  const carried = one(env, "SELECT * FROM aux_grades WHERE id = ?", aux.grade_id);
  assert.equal(carried.score, 72);
  assert.ok(JSON.parse(carried.flags).includes(`carried:${sub.grade_id}`));
  assert.equal(one(env, "SELECT grade_id FROM aux_feedback WHERE item_id = ?", aux.id).grade_id, aux.grade_id);
  assert.ok(rows(env, "SELECT * FROM audit_log WHERE action = 'requeue'").some((r) => /reroute_named/.test(r.after_json)));
  // Coverage reads leave it out; Auxiliary shows it with the carried score.
  assert.ok(!(await feedIds(env, "/v1/feed?order=newest")).includes(sub.id));
  const recent = (await request(worker, env, "GET", "/v1/recent?ticker=ONDS", { role: "grader" })).body.items.map((i) => i.item_id);
  assert.ok(!recent.includes(sub.id) && recent.length === 1);
  assert.ok(!(await pickToLabel(env.DB, Date.now())).some((r) => r.item_id === sub.id));
  assert.ok((await feedIds(env, "/v1/aux/feed?order=newest")).includes(aux.id));
  // The parent-naming regrade may only raise (past the stub-read hold: the parked row has no text to read here).
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ? WHERE id = ?").run(iso(HOUR), aux.id);
  const claim = await claimAux(env);
  const it = claim.items.find((i) => i.item_id === aux.id);
  assert.deepEqual([it.coverage_copy, it.prior_grade], ["none", { ticker: "ONDS", score: 72 }]);
  const re = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a",
    grades: [auxGrade(aux.id, { score: 60, band: "borderline" })] } });
  assert.equal(re.body.accepted, 1, JSON.stringify(re.body));
  const cur = one(env, "SELECT g.score, g.band, g.flags FROM aux_items a JOIN aux_grades g ON g.id = a.grade_id WHERE a.id = ?", aux.id);
  assert.equal(cur.score, 72);
  assert.ok(JSON.parse(cur.flags).includes("floor:carried"));
  // The owner-moved row is never promoted back.
  const again = await reroute(env, { item_ids: [sub.id], dry_run: false });
  assert.equal(again.body.items[0].action, "skip:parked");
});
