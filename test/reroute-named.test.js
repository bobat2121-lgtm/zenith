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

test("RR-3: a skipped aux row is revived with the grade carried; a claimed row is left; an owner-moved row is never promoted; window mode moves only rows naming nobody", async () => {
  const env = await gradedEnv({ ROUTE_NAMED: "on" });
  const sub = byTitle(env, "items", /substation/);
  const named = byTitle(env, "items", /Synthondo/);
  const now = iso(0);
  // The substation row's aux copy already exists, skipped (as a rival row Coverage kept).
  env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, skip_reason)
    VALUES (?, 'ssen_news', 'ssen_news', 'SSEN newsroom', 'public', ?, ?, ?, ?, 'skipped', 'on_coverage')`).run(sub.nm_rowid, sub.url, sub.title, sub.nm_first_seen, now);
  const auxId = byTitle(env, "aux_items", /substation/).id;
  const dry = await reroute(env, { item_ids: [sub.id] });
  assert.deepEqual([dry.body.items[0].aux, dry.body.items[0].carried], [`revive:${auxId}`, 72]);
  // Window mode: the named row is reported and left.
  const res = await reroute(env, { since: iso(DAY).slice(0, 10), dry_run: false });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const act = Object.fromEntries(res.body.items.map((x) => [x.item_id, x.action]));
  assert.deepEqual([act[sub.id], act[named.id]], ["move", "skip:named"]);
  const aux = byTitle(env, "aux_items", /substation/);
  assert.deepEqual([aux.id, aux.state, aux.skip_reason, aux.coverage_subject], [auxId, "pending", null, 1]);
  assert.equal(one(env, "SELECT score FROM aux_grades WHERE id = ?", aux.grade_id).score, 72);
  assert.equal(byTitle(env, "items", /substation/).named_via, null, "window mode: not owner:moved");
  assert.equal(byTitle(env, "items", /Synthondo/).state, "graded");
  // A row claimed with a live lease is left.
  const env2 = await gradedEnv({ ROUTE_NAMED: "on" });
  const sub2 = byTitle(env2, "items", /substation/);
  env2.DB.db.prepare("UPDATE items SET state = 'claimed', claim_id = 'c', claimed_until = ? WHERE id = ?").run(iso(-HOUR), sub2.id);
  const r2 = await reroute(env2, { item_ids: [sub2.id], dry_run: false });
  assert.deepEqual([r2.body.items[0].action, r2.body.parked], ["skip:claimed", 0]);
  assert.equal(byTitle(env2, "items", /substation/).state, "claimed");
  // An owner-moved row: an aux grade naming its company does not promote it back.
  env2.DB.db.prepare("UPDATE items SET state = 'graded', claim_id = NULL, claimed_until = NULL WHERE id = ?").run(sub2.id);
  await reroute(env2, { item_ids: [sub2.id], dry_run: false });
  const aux2 = byTitle(env2, "aux_items", /substation/);
  env2.DB.db.prepare("UPDATE aux_items SET ingested_at = ? WHERE id = ?").run(iso(HOUR), aux2.id);
  const claim = await claimAux(env2);
  const sent = await request(worker, env2, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a",
    grades: [auxGrade(aux2.id, { score: 80, flags: ["reason:material", "names:ONDS"] })] } });
  assert.deepEqual([sent.body.accepted, sent.body.promoted, sent.body.names_no_stub], [1, [], 1]);
  assert.equal(byTitle(env2, "items", /substation/).state, "skipped");
});

test("RR-4: the ledger checks accept a carried grade: a move turns no check worse except triage (the parked row waits for its triage score)", async () => {
  const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
  const { MUTED_SQL } = await import("../worker/src/tuning.js");
  const C = await import("../worker/src/ledger-checks.js");
  const appFeed = (env, path) => (qs) => worker.fetch(new Request(`https://zenith.test${path}?${qs}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  const statuses = async (move) => {
    const env = await gradedEnv({ ROUTE_NAMED: "on" });
    if (move) assert.equal((await reroute(env, { item_ids: [byTitle(env, "items", /substation/).id], dry_run: false })).body.carried, 1);
    const r = await C.runChecks(env, { now: Date.now() + DAY, dry: true,
      deps: { tickers: COVERED.tickers, muted: MUTED_SQL, feeds: { coverage: appFeed(env, "/v1/feed"), aux: appFeed(env, "/v1/aux/feed") } } });
    return Object.fromEntries(r.rows.map((x) => [x.check_id, x.status]));
  };
  const before = await statuses(false), after = await statuses(true);
  for (const id of Object.keys(before)) if (id !== "triage") assert.equal(after[id], before[id], id);
  for (const id of ["seal", "partition", "stamps", "versions", "valve_coverage", "valve_aux", "named_valve"]) assert.equal(after[id], "ok", id);
});

test("RR-5: a covered_name regrade of a moved row keeps its null score (the carried floor applies only to a lower score)", async () => {
  const env = await gradedEnv({ ROUTE_NAMED: "on" });
  const sub = byTitle(env, "items", /substation/);
  await reroute(env, { item_ids: [sub.id], dry_run: false });
  const aux = byTitle(env, "aux_items", /substation/);
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ? WHERE id = ?").run(iso(HOUR), aux.id);
  const claim = await claimAux(env);
  const res = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a",
    grades: [auxGrade(aux.id, { entity: "Synthondo Systems", score: null, band: "covered", event_type: "covered", flags: ["reason:covered_name"], covered_ticker: "ONDS" })] } });
  assert.equal(res.body.accepted, 1, JSON.stringify(res.body));
  const cur = one(env, "SELECT g.score, g.band, g.flags FROM aux_items a JOIN aux_grades g ON g.id = a.grade_id WHERE a.id = ?", aux.id);
  assert.deepEqual([cur.score, cur.band, JSON.parse(cur.flags).includes("floor:carried")], [null, "covered", false]);
  assert.deepEqual(res.body.promoted, [], "an owner-moved row is not promoted back");
  assert.ok((await feedIds(env, "/v1/aux/feed?order=newest")).includes(aux.id), "its Coverage copy is parked: the covered aux card shows");
});

test("RR-6: a window-mode moved row regraded covered_name goes back to Coverage floored at the carried score", async () => {
  const env = await gradedEnv({ ROUTE_NAMED: "on" });
  const sub = byTitle(env, "items", /substation/);
  const res = await reroute(env, { since: iso(DAY).slice(0, 10), dry_run: false });
  assert.equal(res.body.parked, 1, JSON.stringify(res.body));
  assert.equal(byTitle(env, "items", /substation/).named_via, null, "window mode: promotable");
  const aux = byTitle(env, "aux_items", /substation/);
  const carriedId = aux.grade_id;
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ? WHERE id = ?").run(iso(HOUR), aux.id);
  const claim = await claimAux(env);
  const sent = await request(worker, env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-a",
    grades: [auxGrade(aux.id, { entity: "Synthondo Systems", score: null, band: "covered", event_type: "covered", flags: ["reason:covered_name"], covered_ticker: "ONDS" })] } });
  assert.deepEqual(sent.body.promoted, [{ item_id: aux.id, ticker: "ONDS" }], JSON.stringify(sent.body));
  const back = byTitle(env, "items", /substation/);
  assert.deepEqual([back.state, back.ticker, back.named_via], ["pending", "ONDS", `aux:${carriedId}`], "the floor is the carried grade");
  const cov = await claimCov(env);
  const item = cov.items.find((i) => i.item_id === sub.id);
  assert.deepEqual(item.prior_aux_grade, { entity: one(env, "SELECT entity FROM aux_grades WHERE id = ?", carriedId).entity, score: 72 });
  const graded = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: cov.claim_id, run_id: "run-c2", grades: [covGrade(sub.id, { score: 50 })] } });
  assert.equal(graded.body.accepted, 1, JSON.stringify(graded.body));
  const cg = one(env, "SELECT g.score, g.flags FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", sub.id);
  assert.equal(cg.score, 72, "raise-first: the carried score is kept");
  assert.ok(JSON.parse(cg.flags).includes("floor:aux_prior"));
});

test("RR-7: a moved row whose regrade fails MAX_ATTEMPTS times keeps its carried grade on Auxiliary, never grading_failed", async () => {
  const { MAX_ATTEMPTS } = await import("../worker/src/lib.js");
  const env = await gradedEnv({ ROUTE_NAMED: "on" });
  const sub = byTitle(env, "items", /substation/);
  await reroute(env, { item_ids: [sub.id], dry_run: false });
  const aux = byTitle(env, "aux_items", /substation/);
  env.DB.db.prepare("UPDATE aux_items SET ingested_at = ?, state = 'claimed', claim_id = 'gone', claimed_until = ?, attempts = ? WHERE id = ?")
    .run(iso(HOUR), iso(HOUR), MAX_ATTEMPTS, aux.id);
  await claimAux(env);
  const after = byTitle(env, "aux_items", /substation/);
  assert.deepEqual([after.state, after.skip_reason, after.grade_id, after.claim_id], ["graded", null, aux.grade_id, null]);
  assert.ok((await feedIds(env, "/v1/aux/feed?order=newest")).includes(aux.id), "the carried card still shows");
  // A row with no carried grade still leaves the queue as before.
  env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts)
    VALUES (9999, 'syn_plain', 'syn_plain', 'Synthco', 'public', 'https://example.com/plain', 'Synthco plain', ?, ?, 'pending', ?)`).run(iso(HOUR), iso(HOUR), MAX_ATTEMPTS);
  await claimAux(env);
  assert.deepEqual([byTitle(env, "aux_items", /Synthco plain/).state, byTitle(env, "aux_items", /Synthco plain/).skip_reason], ["skipped", "grading_failed"]);
});

test("RR-8: window mode pages with next_cursor past rows it leaves; sources filter before the limit", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  insertNews(env.NEWS, [
    { source_key: "ssen_news", title: "SSEN connects a new substation", first_seen: iso(5 * HOUR) },
    { source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones again", first_seen: iso(4 * HOUR) },
    { source_key: "ssen_news", title: "SSEN extends Synthondo Systems inspections", first_seen: iso(3 * HOUR) },
    { source_key: "ssen_news", title: "SSEN and Synthondo Systems add a route", first_seen: iso(2 * HOUR) },
  ]);
  await ingest({ DB: env.DB, NEWS: env.NEWS, ...TOKENS }); // stored as today (switch off)
  const claim = await claimCov(env);
  const res = await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id: "run-c",
    grades: claim.items.map((i) => covGrade(i.item_id, { score: 72 })) } });
  assert.equal(res.body.accepted, 4, JSON.stringify(res.body));
  const since = iso(DAY).slice(0, 10);
  const sub = byTitle(env, "items", /substation/);
  // The three newest name their company: a call of 2 is all left rows, and says where to go on.
  const first = await reroute(env, { since, limit: 2, dry_run: false });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual([first.body.totals.move, first.body.totals.skipped], [0, 2]);
  assert.ok(first.body.next_cursor, "the select filled the limit");
  const again = await reroute(env, { since, limit: 2, dry_run: false });
  assert.equal(again.body.totals.move, 0, "without the cursor the same rows come back");
  const second = await reroute(env, { since, limit: 2, cursor: first.body.next_cursor, dry_run: false });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.deepEqual(second.body.items.map((x) => [x.item_id, x.action]).find((x) => x[0] === sub.id), [sub.id, "move"]);
  assert.equal(byTitle(env, "items", /substation/).skip_reason, "not_named");
  const third = await reroute(env, { since, limit: 2, cursor: second.body.next_cursor ?? first.body.next_cursor });
  assert.equal(third.body.next_cursor ?? null, null);
  // sources: filtered in the select.
  assert.equal((await reroute(env, { since, sources: ["zzz_*"] })).body.totals.considered, 0);
  assert.equal((await reroute(env, { since, sources: ["ssen_*"] })).body.totals.considered, 3);
  assert.equal((await reroute(env, { since, cursor: "bad" })).status, 400);
  assert.equal((await reroute(env, { item_ids: [sub.id], cursor: first.body.next_cursor })).status, 400, "a cursor needs since");
});
