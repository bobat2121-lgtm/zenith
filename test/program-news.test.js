// Program news (worker/src/program-news.js): a coverage_program source's rows on Coverage. The arrival gate on a
// new program feed's first poll (lib.js arrivalGate ctx.program), the shown grade after a submit (programRepointSql:
// the row's best current grade becomes its primary, so For You, the portal and phone alerts rank it by that grade),
// and the "#T" grades it rests on. Synthetic titles and example.com URLs on the catalog's coverage_program keys;
// made-up keys (pn_test) where the catalog is passed in.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: worker, feedHandlers } = await import("../worker/src/index.js");
const { ingest, gateContext } = await import("../worker/src/ingest.js");
const { arrivalGate, PROGRAM_SEED_FRESH_DAYS } = await import("../worker/src/lib.js");
const { programAffects, programRepointSql } = await import("../worker/src/program-news.js");
const { setOwnNamesForTest } = await import("../worker/src/own-names.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;

const NAMES = { near_default: 60, context_sets: {}, names: { ONDS: [{ phrase: "Synthondo Systems", case: "i" }] }, traps: {} };
before(() => setOwnNamesForTest(NAMES));
after(() => setOwnNamesForTest(null));

const HOUR = 3_600_000, DAY = 86_400_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const PROGRAM = Object.keys(COVERED.counterparty).filter((k) => COVERED.counterparty[k].coverage_program === true).sort();
const KEY = PROGRAM.find((k) => COVERED.counterparty[k].affects.includes("AXON") && COVERED.counterparty[k].affects.includes("RCAT"));
const TAG = "[RCAT/PUSA/UMAC/DPRO/ONDS/AXON]";

function setup(extra = {}) {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return { DB: zenithDb(), NEWS: news, ...TOKENS, ...extra };
}
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((x) => ({ ...x }));
const one = (env, sql, ...a) => rows(env, sql, ...a)[0];
const claimCov = async (env, body = { limit: 10, run_id: "run-p" }) => (await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body })).body;
const covGrade = (item_id, over = {}) => ({ item_id, score: 50, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"], ...over });
const submit = async (env, claim, grades, run_id = "run-p") =>
  (await request(worker, env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.claim_id, run_id, grades } })).body;
const feed = async (env, qs = "") => (await request(worker, env, "GET", `/v1/feed${qs}`, { role: "app" })).body.items;

test("PN-1: the catalog marks the program keys; nothing else carries the flag", () => {
  assert.ok(KEY, "a coverage_program key affecting RCAT and AXON");
  for (const k of PROGRAM) {
    assert.equal(COVERED.counterparty[k].role, "program", k);
    assert.equal(COVERED.counterparty[k].tag_affects, undefined, `${k}: not wide-net`);
  }
});

test("PN-2 (gate): a coverage_program first-poll row up to 3 days old takes the fast path; older or undated ones stay seed_fresh; other sources are unchanged", () => {
  assert.equal(PROGRAM_SEED_FRESH_DAYS, 3);
  const seen = Date.parse("2026-12-10T12:00:00.000Z");
  const at = (days) => ({ published: new Date(seen - days * DAY).toISOString(), first_seen: new Date(seen).toISOString() });
  const ctx = { pipeline: "coverage", seed: true, program: true };
  assert.deepEqual(arrivalGate(at(0.1), ctx), { reason: null, admit: null });
  assert.deepEqual(arrivalGate(at(3), ctx), { reason: null, admit: null });
  assert.deepEqual(arrivalGate(at(3.5), ctx), { reason: null, admit: "seed_fresh" });
  assert.deepEqual(arrivalGate(at(10), ctx), { reason: null, admit: "seed_fresh" });
  assert.deepEqual(arrivalGate({ published: null, first_seen: at(0).first_seen }, ctx), { reason: null, admit: "seed_fresh" }, "undated");
  assert.deepEqual(arrivalGate(at(0.1), { ...ctx, program: false }), { reason: null, admit: "seed_fresh" }, "any other new source");
  assert.deepEqual(arrivalGate(at(0.1), { ...ctx, seed: false }), { reason: null, admit: null }, "after the first poll");
  // gateContext reads the flag from the catalog.
  const first = new Map(), park = new Set();
  assert.equal(gateContext({ source_key: KEY, url: "https://example.com/p", first_seen: at(0).first_seen }, "coverage", first, park).program, true);
  assert.equal(gateContext({ source_key: "ssen_news", url: "https://example.com/s", first_seen: at(0).first_seen }, "coverage", first, park).program, false);
});

test("PN-3 (ingest): a new program feed's first poll: today's item is pending, claimable and on the feed once graded; a 6-day-old one is held seed_fresh", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  insertNews(env.NEWS, [
    { source_key: KEY, seed: true, title: `${TAG} Department announces eight drone program pathways`, published: iso(2 * HOUR), first_seen: iso(HOUR) },
    { source_key: KEY, seed: true, title: "[RCAT/PUSA/UMAC/DPRO/ONDS] Department reviews an older drone program", published: iso(6 * DAY + HOUR), first_seen: iso(HOUR) },
    { source_key: "ssen_news", seed: true, title: "SSEN picks Synthondo Systems drones", published: iso(2 * HOUR), first_seen: iso(HOUR) },
  ]);
  await ingest(env);
  const by = (re) => rows(env, "SELECT * FROM items").find((x) => re.test(x.title));
  const fresh = by(/eight drone/), older = by(/older drone/), control = by(/SSEN/);
  assert.deepEqual([fresh.state, fresh.skip_reason, fresh.admit, fresh.ticker, fresh.role], ["pending", null, null, "RCAT", "program"]);
  assert.equal(fresh.affects, "RCAT,PUSA,UMAC,DPRO,ONDS,AXON", "the tag's tickers");
  assert.equal(fresh.named, null, "exempt from the name gate: no NAMED line");
  assert.deepEqual([older.state, older.admit, older.released_at], ["pending", "seed_fresh", null], "held for the budget, never lost");
  assert.equal(older.affects, "RCAT,PUSA,UMAC,DPRO,ONDS", "no AXON without the counter group's tag");
  assert.equal(control.admit, "seed_fresh", "another new source's first poll is held as before");
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM aux_items").n, 0, "Coverage owns them: no auxiliary copy");
  const claim = await claimCov(env);
  assert.deepEqual(claim.items.map((i) => i.item_id), [fresh.id], "only the fresh program row is claimable");
  assert.equal((await submit(env, claim, [covGrade(fresh.id, { score: 86, band: "digest" })])).accepted, 1);
  assert.deepEqual((await feed(env)).map((i) => i.item_id), [fresh.id]);
});

test("PN-4 (shown grade): a high #AXON grade becomes the primary; For You, the ticker filters and phone-alert reads follow; a retried file is idempotent", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  insertNews(env.NEWS, [{ source_key: KEY, title: `${TAG} Department announces eight drone program pathways`, first_seen: iso(HOUR) }]);
  await ingest(env);
  const claim = await claimCov(env);
  const id = claim.items[0].item_id;
  assert.equal(claim.items[0].ticker, "RCAT");
  const grades = [covGrade(id, { ticker: "RCAT", score: 62 }), covGrade(`${id}#AXON`, { score: 86, band: "digest" }), covGrade(`${id}#PUSA`, { score: 80, band: "digest" })];
  const res = await submit(env, claim, grades);
  assert.deepEqual([res.accepted, res.rejected.length], [3, 0], JSON.stringify(res));
  const item = one(env, "SELECT i.ticker, g.ticker AS gt, g.score FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id);
  assert.deepEqual(item, { ticker: "AXON", gt: "AXON", score: 86 });
  const card = (await feed(env))[0];
  assert.deepEqual([card.item_id, card.grade_ticker, card.score, card.band], [id, "AXON", 86, "digest"]);
  assert.deepEqual(card.also.split(",").sort(), ["PUSA:80", "RCAT:62"]);
  assert.equal((await feed(env, "?ticker=RCAT"))[0].score, 62, "RCAT's own grade under its filter");
  assert.equal((await feed(env, "?ticker=PUSA"))[0].score, 80);
  assert.equal((await feed(env, "?min_score=85"))[0]?.item_id, id, "ranked by the best grade");
  // Phone alerts (push.js) read the For You feed with onlyIds: the same card and grade.
  const push = await (await feedHandlers(env).coverage("limit=200", { onlyIds: [id] })).json();
  assert.deepEqual([push.items[0].item_id, push.items[0].score, push.items[0].grade_ticker], [id, 86, "AXON"]);
  // The same file again (a retry): nothing new is stored, nothing is rejected.
  const again = await submit(env, claim, grades);
  assert.deepEqual([again.accepted, again.already_accepted, again.rejected.length], [0, 3, 0], JSON.stringify(again));
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM grades").n, 3);
  // The grade ledger's pointer rule holds: grade_id is the newest grade of the row's ticker.
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM items i WHERE i.grade_id IS NOT (SELECT MAX(g.id) FROM grades g WHERE g.item_id = i.id AND g.ticker = i.ticker)").n, 0);
});

test("PN-5 (shown grade): a higher primary stays; a tie keeps the primary; a duplicate never outranks a scored grade; other sources are never moved", async () => {
  const cases = [
    { grades: (id) => [covGrade(id, { score: 84, band: "digest" }), covGrade(`${id}#AXON`, { score: 70, band: "digest" })], want: ["RCAT", 84] },
    { grades: (id) => [covGrade(id, { score: 75, band: "digest" }), covGrade(`${id}#AXON`, { score: 75, band: "digest" })], want: ["RCAT", 75] },
    { grades: (id) => [covGrade(id, { score: null, band: "duplicate", flags: ["reason:duplicate", "dup_of:1"] }), covGrade(`${id}#PUSA`, { score: 40 })], want: ["PUSA", 40] },
  ];
  for (const c of cases) {
    const env = setup({ ROUTE_NAMED: "on" });
    insertNews(env.NEWS, [{ source_key: KEY, title: `${TAG} Department opens a drone competition`, first_seen: iso(HOUR) }]);
    await ingest(env);
    const claim = await claimCov(env);
    const id = claim.items[0].item_id;
    assert.equal((await submit(env, claim, c.grades(id))).accepted, 2);
    const it = one(env, "SELECT i.ticker, g.score FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id);
    assert.deepEqual([it.ticker, it.score], c.want);
  }
  // A non-program row with a higher #T grade keeps its primary (switch off, so the #T is accepted).
  const env = setup();
  insertNews(env.NEWS, [{ source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(HOUR) }]);
  await ingest(env);
  const claim = await claimCov(env);
  const id = claim.items[0].item_id;
  assert.equal((await submit(env, claim, [covGrade(id, { score: 50 }), covGrade(`${id}#AGLT`, { score: 88, band: "digest" })])).accepted, 2);
  assert.deepEqual({ ...one(env, "SELECT i.ticker, g.score FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id) }, { ticker: "ONDS", score: 50 });
});

test("PN-6 (pure): programAffects reads the stored affects of a coverage_program row only; the repoint statement binds the item id alone", () => {
  const covered = { counterparty: { pn_test: { role: "program", affects: ["TST", "TSU"], coverage_program: true }, syn_prog: { role: "program", affects: ["TST"] } } };
  assert.deepEqual(programAffects({ source_key: "pn_test", affects: "TSU" }, covered), ["TSU"]);
  assert.deepEqual(programAffects({ source_key: "pn_test", affects: null }, covered), ["TST", "TSU"], "no stored affects: the catalog's");
  assert.equal(programAffects({ source_key: "syn_prog", affects: "TST" }, covered), null);
  assert.equal(programAffects(undefined, covered), null);
  const sql = programRepointSql("('TST', 'TSU')");
  assert.match(sql, /^UPDATE items SET grade_id = /);
  assert.deepEqual([...new Set(sql.match(/\?\d+/g))], ["?1"]);
  assert.ok(!/REPLACE/i.test(sql));
});

