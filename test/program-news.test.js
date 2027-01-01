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
const { programAffects, programRepointSql, programRecentSql, programRecentTickers } = await import("../worker/src/program-news.js");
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
  // The per-source daily fast-path cap never holds a program row (as a covered own-lane or SEC row); other sources still capped.
  assert.deepEqual(arrivalGate(at(0.1), { ...ctx, seed: false, capped: true }), { reason: null, admit: null }, "program: never source_cap");
  assert.deepEqual(arrivalGate(at(0.1), { ...ctx, seed: false, capped: true, program: false }), { reason: null, admit: "source_cap" }, "any other source");
  // gateContext reads the flag from the catalog.
  const first = new Map(), park = new Set();
  assert.equal(gateContext({ source_key: KEY, url: "https://example.com/p", first_seen: at(0).first_seen }, "coverage", first, park).program, true);
  assert.equal(gateContext({ source_key: "ssen_news", url: "https://example.com/s", first_seen: at(0).first_seen }, "coverage", first, park).program, false);
});

test("PN-3 (ingest): a new program feed's first poll: today's item is pending, claimable and on the feed once graded; a 6-day-old one is held seed_fresh", async () => {
  const env = setup({ ROUTE_NAMED: "on" }), seen = iso(HOUR); // one poll has one first_seen, to the millisecond
  insertNews(env.NEWS, [
    { source_key: KEY, seed: true, title: `${TAG} Department announces eight drone program pathways`, published: iso(2 * HOUR), first_seen: seen },
    { source_key: KEY, seed: true, title: "[RCAT/PUSA/UMAC/DPRO/ONDS] Department reviews an older drone program", published: iso(6 * DAY + HOUR), first_seen: seen },
    { source_key: "ssen_news", seed: true, title: "SSEN picks Synthondo Systems drones", published: iso(2 * HOUR), first_seen: seen },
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

test("PN-5 (shown grade): a higher primary stays; a tie keeps the primary; a duplicate primary is never moved (the copy stays folded); other sources are never moved", async () => {
  const cases = [
    { grades: (id) => [covGrade(id, { score: 84, band: "digest" }), covGrade(`${id}#AXON`, { score: 70, band: "digest" })], want: ["RCAT", 84] },
    { grades: (id) => [covGrade(id, { score: 75, band: "digest" }), covGrade(`${id}#AXON`, { score: 75, band: "digest" })], want: ["RCAT", 75] },
    { grades: (id) => [covGrade(id, { score: null, band: "duplicate", flags: ["reason:duplicate", "dup_of:1"] }), covGrade(`${id}#PUSA`, { score: 40 })], want: ["RCAT", null] },
    { grades: (id) => [covGrade(id, { score: 60, band: "watch" }), covGrade(`${id}#PUSA`, { score: null, band: "duplicate", flags: ["reason:duplicate", "dup_of:1"] })], want: ["RCAT", 60] },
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
  assert.match(sql, /\(SELECT pd\.band FROM grades pd WHERE pd\.id = items\.grade_id\) IS NOT 'duplicate'/, "a duplicate primary is never moved");
  assert.deepEqual([...new Set(sql.match(/\?\d+/g))], ["?1"]);
  assert.ok(!/REPLACE/i.test(sql));
  // The recent-list clause: null with no program key (the caller keeps today's statement); keys are filtered to plain ones.
  assert.equal(programRecentSql([]), null);
  assert.equal(programRecentSql(["bad'key"]), null);
  const r = programRecentSql(["pn_test", "x'); DROP"]);
  assert.match(r, /i\.source_key IN \('pn_test'\) AND i\.ticker <> \?1/);
  assert.ok(!/DROP/.test(r));
  assert.deepEqual([...new Set(r.match(/\?\d+/g))].sort(), ["?1", "?2", "?3"], "today's three binds, in today's order");
  assert.deepEqual([...programRecentTickers(covered)].sort(), ["TST", "TSU"], "only coverage_program affects");
  assert.deepEqual([...programRecentTickers({})], []);
});

test("PN-10 (recent): a moved program row is still listed for its routed ticker, with that ticker's grade, so a later copy can be marked duplicate; other rows are listed as before", async () => {
  const env = setup({ ROUTE_NAMED: "on" });
  insertNews(env.NEWS, [{ source_key: KEY, title: `${TAG} Department announces eight drone program pathways`, first_seen: iso(2 * HOUR) }]);
  await ingest(env);
  let claim = await claimCov(env);
  const id = claim.items[0].item_id;
  const res = await submit(env, claim, [covGrade(id, { ticker: "RCAT", score: 62 }), covGrade(`${id}#AXON`, { score: 86, band: "digest" }), covGrade(`${id}#PUSA`, { score: 80, band: "digest" })]);
  assert.equal(res.accepted, 3);
  assert.equal(one(env, "SELECT ticker FROM items WHERE id = ?", id).ticker, "AXON", "moved");
  const recent = async (t) => (await request(worker, env, "GET", `/v1/recent?ticker=${t}&days=14`, { role: "grader" })).body.items;
  const at = (list) => list.filter((x) => x.item_id === id).map((x) => x.score);
  assert.deepEqual(at(await recent("RCAT")), [62], "the routed ticker still finds it, with its own grade");
  assert.deepEqual(at(await recent("AXON")), [86]);
  assert.deepEqual(at(await recent("PUSA")), [80]);
  assert.deepEqual(at(await recent("UMAC")), [], "no grade for UMAC: not listed");
  // A later copy routed to RCAT, graded duplicate of the original for RCAT with a non-duplicate #AXON: it stays RCAT, folded.
  insertNews(env.NEWS, [{ source_key: KEY, title: `${TAG} Pentagon details new drone program lines`, url: "https://example.com/copy", first_seen: iso(HOUR) }]);
  await ingest(env);
  claim = await claimCov(env, { limit: 10, run_id: "run-q" });
  const copy = claim.items[0].item_id;
  assert.equal(claim.items[0].ticker, "RCAT");
  const res2 = await submit(env, claim, [covGrade(copy, { ticker: "RCAT", score: null, band: "duplicate", flags: ["reason:duplicate", `dup_of:${id}`] }),
    covGrade(`${copy}#AXON`, { score: 70, band: "digest" })], "run-q");
  assert.equal(res2.accepted, 2, JSON.stringify(res2));
  assert.deepEqual({ ...one(env, "SELECT i.ticker, g.band FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", copy) }, { ticker: "RCAT", band: "duplicate" });
  assert.ok(!(await feed(env)).some((c) => c.item_id === copy), "the copy is not its own For You card");
  // A row of any other source is listed under its own ticker only, as before (switch off, so its #T is accepted).
  const env2 = setup();
  insertNews(env2.NEWS, [{ source_key: "ssen_news", title: "SSEN picks Synthondo Systems drones", first_seen: iso(HOUR) }]);
  await ingest(env2);
  const c2 = await claimCov(env2);
  const id2 = c2.items[0].item_id;
  assert.equal((await submit(env2, c2, [covGrade(id2, { score: 50 }), covGrade(`${id2}#AGLT`, { score: 88, band: "digest" })])).accepted, 2);
  const recent2 = async (t) => (await request(worker, env2, "GET", `/v1/recent?ticker=${t}`, { role: "grader" })).body.items.map((x) => x.item_id);
  assert.deepEqual(await recent2("ONDS"), [id2]);
  assert.deepEqual(await recent2("AGLT"), []);
});

// GET /v1/recent read cost. Today's statement on main (index.js recent), pinned: a ticker no coverage_program source
// affects must read exactly it, so its plan stays the early-stopping idx_items_ticker search.
const MOVED_OFF = "(i.state = 'skipped' AND i.skip_reason IN ('rival_no_key_account', 'not_named'))";
const RECENT_COLS = `i.id AS item_id, i.source_key, i.title, i.published, i.nm_first_seen AS first_seen,
            g.score, g.band, g.event_type, g.dup_of, substr(g.why, 1, 160) AS why`;
const MAIN_RECENT = `SELECT ${RECENT_COLS}
       FROM items i JOIN grades g ON g.id = i.grade_id
      WHERE i.ticker = ? AND i.nm_first_seen >= ? AND NOT ${MOVED_OFF} ORDER BY i.nm_first_seen DESC LIMIT ?`;
// The one-statement form over both (an OR of the ticker and the program keys, sorted after): the rows the UNION ALL
// must return, in the same order. Used only as the reference for PN-12.
const ONE_STATEMENT = (keys) => `SELECT ${RECENT_COLS}
       FROM items i JOIN grades g ON g.id = CASE WHEN i.ticker = ?1 THEN i.grade_id ELSE (SELECT MAX(gt.id) FROM grades gt WHERE gt.item_id = i.id AND gt.ticker = ?1
        AND gt.run_id IS (SELECT gp.run_id FROM grades gp WHERE gp.id = i.grade_id)) END
      WHERE (i.ticker = ?1 OR i.source_key IN (${keys.map((k) => `'${k}'`).join(", ")})) AND i.nm_first_seen >= ?2 AND NOT ${MOVED_OFF} ORDER BY i.nm_first_seen DESC LIMIT ?3`;
function planTree(db, sql) {
  const depth = new Map([[0, -1]]);
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => {
    const d = (depth.get(r.parent) ?? -1) + 1;
    depth.set(r.id, d);
    return `${"  ".repeat(d)}${r.detail}`;
  });
}
async function recentStatements(env, ticker) {
  const seen = [];
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  try {
    const res = await request(worker, env, "GET", `/v1/recent?ticker=${ticker}`, { role: "grader" });
    assert.equal(res.status, 200);
  } finally { env.DB.prepare = prepare; }
  return seen.filter((s) => /AS first_seen/.test(s) && /substr\(g\.why, 1, 160\)/.test(s));
}

test("PN-11 (recent plan): a ticker no program source affects reads main's statement byte for byte (idx_items_ticker, early stop); a program ticker reads a merged UNION ALL whose program arm is a date-range search", async () => {
  const progTickers = programRecentTickers(COVERED);
  assert.ok(progTickers.has("AXON") && progTickers.has("RCAT"));
  const ordinary = COVERED.tickers.find((t) => !progTickers.has(t));
  assert.ok(ordinary, "a covered ticker outside every coverage_program affects");
  const env = setup();
  const plain = await recentStatements(env, ordinary);
  assert.equal(plain.length, 1);
  assert.equal(plain[0], MAIN_RECENT, "main's statement, byte for byte");
  assert.deepEqual(planTree(env.DB.db, plain[0]), [
    "SEARCH i USING INDEX idx_items_ticker (ticker=? AND nm_first_seen>?)",
    "SEARCH g USING INTEGER PRIMARY KEY (rowid=?)",
  ], "main's plan: no sort, stops at the LIMIT");
  const prog = await recentStatements(env, "AXON");
  assert.equal(prog.length, 1);
  assert.equal(prog[0], programRecentSql(PROGRAM));
  const plan = planTree(env.DB.db, prog[0]);
  assert.deepEqual(plan, [
    "MERGE (UNION ALL)",
    "  LEFT",
    "    SEARCH i USING INDEX idx_items_ticker (ticker=? AND nm_first_seen>?)",
    "    SEARCH g USING INTEGER PRIMARY KEY (rowid=?)",
    "  RIGHT",
    "    SEARCH i USING INDEX idx_items_seen (nm_first_seen>?)",
    "    SEARCH g USING INTEGER PRIMARY KEY (rowid=?)",
    "    CORRELATED SCALAR SUBQUERY 3",
    "      SEARCH gt USING INDEX idx_grades_ticker (ticker=? AND item_id=?)",
    "      CORRELATED SCALAR SUBQUERY 2",
    "        SEARCH gp USING INTEGER PRIMARY KEY (rowid=?)",
  ], "two ordered arms merged with no sort; the program arm is bounded by the date window");
  assert.ok(!plan.some((l) => /TEMP B-TREE|idx_items_source|MULTI-INDEX|^\s*SCAN i\b/.test(l)));
  // Every ticker of the committed catalog's program sources reads this statement with this plan.
  for (const t of progTickers) {
    const st = await recentStatements(env, t);
    assert.deepEqual(st, prog, t);
    assert.deepEqual(planTree(env.DB.db, st[0].replaceAll("?1", `'${t}'`)), plan, `${t}: the same plan with the ticker written in`);
  }
  // The one-statement form this replaces: a multi-index OR read of every program row ever stored, then a sort.
  const old = planTree(env.DB.db, ONE_STATEMENT(PROGRAM)).join("\n");
  assert.match(old, /MULTI-INDEX OR/);
  assert.match(old, /USE TEMP B-TREE FOR ORDER BY/);
});

test("PN-12 (recent rows): for every ticker, days and limit, the UNION ALL returns the one-statement form's rows in its order (no row twice)", () => {
  const env = setup();
  const db = env.DB.db;
  const now = Date.parse("2026-01-20T12:00:00Z");
  const at = (ms) => new Date(ms).toISOString();
  const tickers = ["AXON", "RCAT", "PUSA", COVERED.tickers.find((t) => !programRecentTickers(COVERED).has(t))];
  const sources = [...PROGRAM.slice(0, 2), "syn_other_a", "syn_other_b"];
  const insI = db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, skip_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`);
  const insG = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, dup_of, graded_at, event_type)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'Synthetic why.', 1, 0.8, '["reason:material"]', NULL, ?, 'order')`);
  const point = db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?");
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 1; k <= 240; k++) {
    const src = sources[k % sources.length];
    const own = tickers[Math.floor(rnd() * tickers.length)];
    const seen = now - k * 97 * 60_000;                      // distinct times, about 16 days back
    const skipped = k % 23 === 0;
    const id = Number(insI.run(k, src, own, `https://example.com/pn12/${k}`, `Synthetic ${k}`, at(seen), at(seen), at(seen),
      skipped ? "skipped" : "pending", skipped ? "not_named" : null).lastInsertRowid);
    if (k % 11 === 0) continue;                               // ungraded
    const run = `syn_run_${k}`;
    const g1 = Number(insG.run(id, own, run, Math.floor(rnd() * 100), "digest", at(seen + 60_000)).lastInsertRowid);
    for (const t of tickers) if (t !== own && rnd() < 0.4) insG.run(id, t, rnd() < 0.8 ? run : `syn_other_${k}`, Math.floor(rnd() * 100), "digest", at(seen + 120_000));
    if (rnd() < 0.15) insG.run(id, tickers[0], `syn_later_${k}`, 40, "digest", at(seen + 180_000));
    if (!skipped) point.run(g1, id);
  }
  // A moved row: its primary and ticker point at a "#T" grade of the same pass (programRepointSql's effect).
  db.exec(`UPDATE items SET ticker = (SELECT g.ticker FROM grades g WHERE g.item_id = items.id AND g.ticker <> items.ticker ORDER BY g.id LIMIT 1),
    grade_id = (SELECT g.id FROM grades g WHERE g.item_id = items.id AND g.ticker <> items.ticker ORDER BY g.id LIMIT 1)
    WHERE id % 5 = 0 AND grade_id IS NOT NULL AND EXISTS (SELECT 1 FROM grades g WHERE g.item_id = items.id AND g.ticker <> items.ticker)`);
  const union = db.prepare(programRecentSql(PROGRAM)), ref = db.prepare(ONE_STATEMENT(PROGRAM));
  const tickerOf = new Map(db.prepare("SELECT id, ticker FROM items").all().map((r) => [r.id, r.ticker]));
  let compared = 0, programArm = 0;
  for (const t of tickers) for (const days of [1, 5, 14]) for (const limit of [1, 3, 10, 80, 200]) {
    const since = at(now - days * DAY);
    const a = union.all(t, since, limit).map((r) => ({ ...r })), b = ref.all(t, since, limit).map((r) => ({ ...r }));
    assert.deepEqual(a, b, `${t} days=${days} limit=${limit}`);
    assert.equal(new Set(a.map((r) => r.item_id)).size, a.length, "no row twice");
    compared += a.length;
    programArm += a.filter((r) => PROGRAM.includes(r.source_key) && tickerOf.get(r.item_id) !== t).length;
  }
  assert.ok(compared > 500 && programArm > 50, `the cases list rows (${compared}, ${programArm} from the program arm)`);
});

// The rubric line (owner-marked "Driver lines (owner:2026-12-15)"): one block, "DoW drone program pathways", on the five
// drone sheets beside their 2026-11-24 Driver lines, and on AXON with its own shared rules.
const { readFileSync } = await import("node:fs");
const { parseOwnerMarks, checkOwnerMarks } = await import("../scripts/owner-marks.mjs");
const { readThroughSections } = await import("../grader/aux-lines.mjs");
const SHEETS = ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS", "AXON"];
const HEAD = "## Driver lines (owner:2026-12-15)";
const FIELDS = ["id", "category", "what counts", "actors", "band", "overrides", "sources", "worked example"];
const sheet = (t) => readFileSync(new URL(`../rubric/companies/${t}.md`, import.meta.url), "utf8");
const front = (md) => (/^---\n([\s\S]*?)\n---/.exec(md) || /```ya?ml\n([\s\S]*?)\n```/.exec(md))[1];
const section = (md, head) => {
  const at = md.indexOf(`\n${head}\n`);
  if (at < 0) return "";
  const rest = md.slice(at + head.length + 2);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
};
// GRADER.md's Driver lines command: from the first "## Driver lines" heading to the next other "## " heading.
const awk = (md) => {
  const out = [];
  let p = false;
  for (const line of md.split("\n")) {
    if (/^## Driver lines/.test(line)) { p = true; out.push(line); continue; }
    if (p && /^## /.test(line)) break;
    if (p) out.push(line);
  }
  return out.join("\n");
};

test("PN-7 (rubric): each sheet has the 2026-12-15 Driver lines block with the 8 fields, its id, its owner mark and the approved bands", () => {
  for (const t of SHEETS) {
    const md = sheet(t), fm = front(md), sec = section(md, HEAD);
    assert.ok(sec, `${t}: ${HEAD}`);
    const blocks = sec.split(/^### /m).slice(1);
    assert.deepEqual(blocks.map((b) => b.split("\n")[0].trim()), ["DoW drone program pathways"], t);
    const b = blocks[0];
    assert.deepEqual([...b.matchAll(/^- \*\*([a-z ]+):\*\*/gm)].map((m) => m[1]), FIELDS, `${t}: fields in order`);
    assert.match(b, /^- \*\*id:\*\* `dow_program_pathways` \(thesis driver added with these lines\)\./m);
    assert.ok(/thesis_drivers:[^\n]*dow_program_pathways|^\s+- dow_program_pathways/m.test(fm), `${t}: id in thesis_drivers`);
    const { marks, errors } = parseOwnerMarks(fm);
    assert.deepEqual(errors, []);
    const mark = marks.find((m) => m.line === "Driver lines" && m.mark === "owner:2026-12-15");
    assert.ok(mark && /DoW drone program pathways/.test(mark.overrides) && /core 4\.1 reported deduction and prospective cap for the credible-report band only/.test(mark.overrides), t);
    assert.deepEqual(checkOwnerMarks(md, fm), [], `${t}: owner marks match the headings`);
    const band = /^- \*\*band:\*\* (.*)$/m.exec(b)[1];
    assert.match(band, /with a dollar figure: Digest 80-89 \(85\+ when that line's own figure is \$1B or more\)/);
    assert.match(band, /program-structure change \(a new command, a new pathway\) with no product-line fit stated: 75-79/);
    assert.match(band, /Credible report of pending action \(named outlet and named agency\): 72\./);
    assert.match(band, new RegExp(`A line ${t} does not sell, in an item with no line it does sell: \`out_of_scope\`, no \`#${t}\``));
    assert.doesNotMatch(band, /\b9\d\b/, "never above 89");
    assert.match(b, /Drone Dominance product lines and pathways \(short-range strike, mid-range strike, long-range strike, low-cost ISR, drone boats, underwater drones, ground drones, counter-unmanned systems\), Project Agincourt, the Autonomous Warfare Command \(AUTOWARCOM\) and Defense Autonomous Warfare Group \(DAWG\), Replicator, and counter-UAS program funding/);
    assert.match(b, /results, selections, phase lists and orders naming rivals only \(peer wins\), peer financings, and program awards to a named vendor/);
    assert.match(b, /the war\.gov release is canonical over trade-press copies of the same announcement; later copies are `duplicate`/);
    assert.match(b, /^- \*\*worked example:\*\* 2026-12-15, Breaking Defense: "Hegseth announces 8 Drone Dominance pathways and product lines" \([^)]*counter-unmanned systems \$4\.9B\)\. [^\n]*about 8[5-9] seen within 3 days/m);
    for (const k of ["pn_breakingdefense", "pn_defensescoop", "pn_defensenews_unmanned", "pn_wargov_news", "pn_wargov_releases"]) assert.ok(b.includes(`\`${k}\``), `${t}: ${k}`);
    // The grader reads it: the GRADER.md command (Driver lines) and the aux grader's owner-marked sections.
    assert.ok(awk(md).includes("### DoW drone program pathways"), `${t}: the Driver lines command prints the block`);
    assert.ok(readThroughSections(md).includes(HEAD), `${t}: aux-lines prints it`);
  }
});

test("PN-8 (rubric): the product-line fit per sheet; AXON has its own shared rules and only the counter-unmanned line; the 2026-11-24 sections are unchanged in shape", () => {
  const fit = (t) => /Product-line fit for [A-Z]+: ([^.]*)\./.exec(section(sheet(t), HEAD))[1];
  assert.match(fit("RCAT"), /short-range strike and FPV[^;]*low-cost ISR[^;]*drone boats/);
  assert.match(fit("PUSA"), /short-range strike and FPV[^;]*counter-unmanned systems/);
  assert.match(fit("UMAC"), /components/);
  assert.match(fit("DPRO"), /short-range strike and FPV[^;]*low-cost ISR/);
  assert.match(fit("ONDS"), /counter-unmanned systems[^;]*low-cost ISR[^;]*ground drones[^;]*strike/);
  assert.match(fit("AXON"), /^counter-unmanned systems only, through Dedrone/);
  for (const t of ["RCAT", "UMAC", "DPRO"]) assert.match(section(sheet(t), HEAD), new RegExp(`A line ${t} does not sell \\([^)]*counter-unmanned systems`), t);
  // The lines each sheet does not sell match its fit: every Drone Dominance line not in the fit.
  const notSold = (t) => /A line [A-Z]+ does not sell \(([^)]*)\)/.exec(section(sheet(t), HEAD))[1].split(", ");
  assert.deepEqual(notSold("RCAT"), ["mid-range strike", "long-range strike", "underwater drones", "ground drones", "counter-unmanned systems"]);
  assert.deepEqual(notSold("PUSA"), ["mid-range strike", "long-range strike", "low-cost ISR", "drone boats", "underwater drones", "ground drones"]);
  assert.deepEqual(notSold("DPRO"), ["mid-range strike", "long-range strike", "counter-unmanned systems", "drone boats", "underwater drones", "ground drones"]);
  for (const t of SHEETS) {
    // The structure band is for items naming no product line; a line the company does not sell stays out of scope.
    assert.match(section(sheet(t), HEAD), new RegExp(`The 75-79 structure band is for items that name no specific product line \\(a new command or group, a program-wide restructuring\\); a new pathway or line ${t} does not sell stays \`out_of_scope\`, with no \`#${t}\``), t);
  }
  for (const t of ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS"]) {
    // Beside the 2026-11-24 Defense budget block: bills and the budget request stay there; the higher band wins.
    assert.match(section(sheet(t), HEAD), /Congressional bills and acts and the President's budget request stay under "Defense budget" above[^\n]*When both blocks cover an item, use the higher band\./, t);
  }
  assert.doesNotMatch(section(sheet("AXON"), HEAD), /sector budgets" line above/, "no lift of a line the block never covers");
  const axon = section(sheet("AXON"), HEAD);
  assert.match(axon, /^Shared rules for this block:$/m);
  assert.match(axon, /\*\*Published text:\*\* facts only \(core 9\)\. Never write Axon, AXON, Dedrone, Dedrone Defense, DedroneTracker\.AI or DedroneDefender unless the item names them\./);
  assert.match(axon, /never takes an item scored in a Digest band of this line \(70-89\) below 70/);
  assert.match(axon, /flag no `floor:` id/);
  for (const t of ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS"]) {
    const md = sheet(t);
    // Beside the 2026-11-24 section: the next "## " heading after it is this one.
    assert.equal(md.indexOf(`\n${HEAD}\n`), md.indexOf("\n## Driver lines (owner:2026-11-24)\n") + "\n## Driver lines (owner:2026-11-24)\n".length + section(md, "## Driver lines (owner:2026-11-24)").length - 1, `${t}: directly after`);
    assert.match(section(md, HEAD), /The shared rules of "Driver lines \(owner:2026-11-24\)" above apply to this block as written/);
    assert.equal(section(md, "## Driver lines (owner:2026-11-24)").split(/^### /m).length - 1, 4, `${t}: four 2026-11-24 blocks`);
  }
});

test("PN-9 (rubric): the built bundle carries the block for each sheet", async () => {
  const { COMPANIES } = await import("../worker/src/rubric.generated.js");
  for (const t of SHEETS) {
    assert.ok(COMPANIES[t].includes(HEAD), t);
    assert.ok(COMPANIES[t].includes("### DoW drone program pathways"), t);
  }
});
