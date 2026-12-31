// What a private copy's ticks do for the sources it added by itself: the way back after a version that did not know them,
// the comparison with the feed, left-out rows after a change of words, and undated rows. Made-up sources only.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { dropTemp } from "./helpers/copies.js";
import { AGENCY, BUILD, DAY, HOUR, MIN, PRESS, addSource, ago, asOlderVersion, metaOf, pagesTried, placeOf, post, runningCopy, unknownOf } from "./helpers/added.js";
import { TOKENS, hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { feedEnv } from "./helpers/feed.js";
import { signIn } from "./helpers/isolation.js";
import { registry } from "./stubs/pool.js";

after(dropTemp);
let built;
before(async () => { built = await BUILD(); });
const start = (o) => runningCopy(built, o);
const setMeta = (c, key, value) => c.dbs.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(key, String(value));
const twice = (c) => c.dbs.DB.rows("SELECT i.title FROM items i JOIN aux_items a ON a.nm_rowid = i.nm_rowid WHERE i.state != 'skipped' AND a.state != 'skipped' AND NOT (a.state = 'graded' AND a.grade_id IN (SELECT id FROM aux_grades WHERE band = 'covered'))");

test("back to an older version and forward again: no row is lost, none keeps a made-up name, each is in one list", async () => {
  const c = await start();
  addSource(c); addSource(c, AGENCY);
  post(c, PRESS.source_key, "Testco before the way back");
  await c.tick();
  const left = [metaOf(c, "nm_cursor"), metaOf(c, "aux_nm_cursor")];
  const titles = { named: "Testco while the old version ran", stranger: "Nobody Corp while the old version ran", graded: "Nobody Corp graded by the old version", hidden: "Samplex graded by the old version", notice: "Notice of a rule in between" };
  await asOlderVersion(c, async () => {
    for (const t of [titles.graded, titles.hidden]) post(c, PRESS.source_key, t);
    await c.tick();
    assert.equal(placeOf(c, titles.graded).coverage, null);
    assert.equal(placeOf(c, titles.graded).aux.status, "unknown");
    pagesTried(c);
    const claim = await c.call("/v1/aux/claim", "GRADER", { run_id: "old-run", model: "made-up", limit: 50 });
    const base = { read_source: true, confidence: 0.8, reads_through: [], why: "A made-up reason.", headline: "A made-up headline", tag: "News" };
    const r = await c.call("/v1/aux/grades", "GRADER", { claim_id: claim.claim_id, run_id: "old-run", model: "made-up", grades: claim.items.map((i) => (i.title === titles.hidden
      ? { ...base, item_id: i.item_id, entity: "Samplex", score: null, band: "covered", covered_ticker: "TSX", flags: ["reason:covered_name"] }
      : { ...base, item_id: i.item_id, entity: "Nobody Corp", score: 75, band: "digest", flags: ["reason:material"] })) });
    assert.deepEqual(r.rejected, []);
    for (const t of [titles.named, titles.stranger]) post(c, PRESS.source_key, t);
    post(c, AGENCY.source_key, titles.notice, { url: "https://transport.example.gov/n/3" });
    await c.tick();
  });
  setMeta(c, "added_left_nm", left[0]); setMeta(c, "added_left_aux_nm", left[1]);
  post(c, PRESS.source_key, "Nobody Corp after the way forward");
  for (let i = 0; i < 4; i++) await c.tick();
  assert.deepEqual([metaOf(c, "added_left_nm"), metaOf(c, "added_left_aux_nm")], [null, null]);
  assert.equal(placeOf(c, titles.named).coverage.state, "pending");
  assert.equal(placeOf(c, titles.named).aux.reason, "on_coverage");
  assert.deepEqual(placeOf(c, titles.stranger), { coverage: { ticker: "TST", role: "media", state: "skipped", reason: "not_named" }, aux: { entity: PRESS.entity, name: PRESS.name, status: "media", state: "pending", reason: null } });
  assert.deepEqual(placeOf(c, titles.graded), { coverage: null, aux: { entity: PRESS.entity, name: PRESS.name, status: "media", state: "graded", reason: null } });
  assert.equal(placeOf(c, titles.hidden).coverage.state, "pending", "it was hidden on Auxiliary");
  assert.equal(placeOf(c, titles.notice).aux.entity, AGENCY.entity);
  assert.equal(c.dbs.DB.rows("SELECT COUNT(*) AS n FROM aux_items WHERE status = 'unknown'")[0].n, 0);
  assert.deepEqual(twice(c), []);
  assert.equal(c.dbs.DB.rows("SELECT COUNT(*) AS n FROM items WHERE source_key = ?", PRESS.source_key)[0].n, 5);
  assert.equal(placeOf(c, "Nobody Corp after the way forward").aux.state, "pending");
});

test("the same while a grader holds one of the rows: the pass waits until the claim is over", async () => {
  const c = await start();
  addSource(c);
  await c.tick();
  const left = [metaOf(c, "nm_cursor"), metaOf(c, "aux_nm_cursor")];
  await asOlderVersion(c, async () => { post(c, PRESS.source_key, "Testco held by a grader"); await c.tick(); });
  const claim = await c.call("/v1/aux/claim", "GRADER", { run_id: "r", model: "made-up", limit: 5 });
  assert.equal(claim.items.length, 1);
  setMeta(c, "added_left_nm", left[0]); setMeta(c, "added_left_aux_nm", left[1]);
  await c.tick();
  assert.equal(metaOf(c, "added_left_nm"), left[0]);
  assert.equal(placeOf(c, "Testco held by a grader").coverage, null);
  c.dbs.DB.exec(`UPDATE aux_items SET claimed_until = '${ago(MIN)}' WHERE state = 'claimed'`);
  for (let i = 0; i < 3; i++) await c.tick();
  assert.deepEqual([placeOf(c, "Testco held by a grader").coverage.state, placeOf(c, "Testco held by a grader").aux.reason], ["pending", "on_coverage"]);
  assert.equal(metaOf(c, "added_left_aux_nm"), null);
});

// A feed whose change writes down what it was asked.
const asked = () => { const calls = []; return { calls, change: async ({ source_key, do: what }) => { calls.push([source_key, what]); return { result: "changed", before: {} }; } }; };

test("each full tick compares with the feed: paused there is started, gone there is marked stopped, stopped here is removed there", async () => {
  const feed = asked(), c = await start({ binding: { change: feed.change } });
  addSource(c, { ...PRESS, source_key: "src_synpaused" }, { sub: { status: "paused" } });
  addSource(c, { ...PRESS, source_key: "src_syngone" }, { follow: false });
  addSource(c, { ...PRESS, source_key: "src_synnew" }, { follow: false, live_at: new Date().toISOString() });
  addSource(c, { ...PRESS, source_key: "src_synstopped" }, { state: "stopped", sub: { status: "trial" } });
  addSource(c, { ...PRESS, source_key: "src_synwaiting" }, { state: "paused" });
  addSource(c, { ...PRESS, source_key: "src_synfine" });
  await c.tick();
  assert.deepEqual(feed.calls.sort(), [["src_synpaused", "resume"], ["src_synstopped", "remove"]]);
  const state = Object.fromEntries(c.dbs.DB.rows("SELECT source_key, state FROM added_sources").map((r) => [r.source_key, r.state]));
  assert.deepEqual(state, { src_synpaused: "live", src_syngone: "stopped", src_synnew: "live", src_synstopped: "stopped", src_synwaiting: "paused", src_synfine: "live" });
  assert.equal(unknownOf(c), "0");
  // Not on a minute tick.
  feed.calls.length = 0;
  await c.tick("* * * * *", Math.floor(Date.now() / (5 * MIN)) * 5 * MIN + (Number(c.env.TICK_OFFSET_MIN) + 1) * MIN);
  assert.deepEqual(feed.calls, []);
});

test("the same through the real feed: a paused source is started there, a stopped one leaves its list", async () => {
  const c = await start(), there = () => Object.fromEntries(c.feed.DB.rows("SELECT source_key, status FROM subscriptions WHERE origin = 'ask'").map((r) => [r.source_key, r.status]));
  addSource(c, PRESS, { sub: { status: "paused" } });
  addSource(c, AGENCY, { state: "stopped" });
  await c.tick();
  assert.notEqual(there()[PRESS.source_key], "paused");
  assert.equal(there()[AGENCY.source_key], "removed");
});

test("with the search on, a sent article's list page goes through the real feed to the pool's reader, and nothing is followed", async () => {
  const items = [{ title: "Nobody Corp buys a crane", url: "https://daily.example.com/markets/crane", date: null, text: null }];
  const pool = registry(null, { read: (s) => ({ ok: true, items, addresses: items.map((i) => i.url), reader: { adapter: s.adapter, endpoint: s.endpoint, config: s.config } }) });
  const c = await start({ env: { ASK_EXTEND: "on" }, feed: feedEnv({ copies: [], registry: pool }) }), cookie = await signIn(c), follows = c.feed.DB.rows("SELECT COUNT(*) AS n FROM subscriptions")[0].n;
  const sent = await c.fetch("/p/api/ask", { cookie, form: { kind: "miss", input: "Nobody Corp buys a crane today\nhttps://daily.example.com/markets/2026/06/crane/", keep_finding: "1" } });
  assert.equal(sent.status, 303);
  await c.tick();
  assert.deepEqual(pool.reads.map((s) => [s.adapter, s.endpoint, s.lane]), [["html", "https://daily.example.com/markets/", "aux_public"]]);
  assert.deepEqual(c.dbs.DB.rows("SELECT result, addresses_json FROM ask_tested").map((r) => ({ ...r })), [{ result: "ok", addresses_json: JSON.stringify([items[0].url]) }]);
  assert.equal(c.dbs.DB.rows("SELECT state FROM ask_extend")[0].state, "ready");
  assert.deepEqual([pool.calls, c.feed.DB.rows("SELECT COUNT(*) AS n FROM subscriptions")[0].n, c.dbs.DB.rows("SELECT * FROM added_sources")], [[], follows, []]);
});

test("a feed that fails, waits or has no such call changes nothing, and the tick goes on", async () => {
  for (const change of [undefined, async () => { throw new Error("made up"); }, async () => ({ copy: "a00", hold: true }), async () => null]) {
    const c = await start({ binding: change ? { change } : {} });
    addSource(c, PRESS, { sub: { status: "paused" } });
    await c.tick();
    assert.equal(c.dbs.DB.rows("SELECT state FROM added_sources")[0].state, "live");
    assert.ok(c.heard.lines.some((l) => l.startsWith("aux text")));
  }
});

test("a change of words brings the left-out rows of 21 days back, and no others", async () => {
  const c = await start(), { requeueWords } = await c.imp("added-upkeep.js");
  addSource(c, PRESS, { holders: { 7: ["radar order"] } });
  post(c, PRESS.source_key, "Nobody Corp opens a ferry line");
  post(c, PRESS.source_key, "Nobody Corp in brief", { body: "In the text only: a ferry." });
  post(c, PRESS.source_key, "Nobody Corp hires a cook");
  post(c, PRESS.source_key, "An old ferry line");
  await c.tick();
  c.dbs.DB.exec(`UPDATE aux_items SET nm_first_seen = '${ago(22 * DAY)}' WHERE title = 'An old ferry line'`);
  c.dbs.DB.exec(`INSERT INTO ask_words (source_key, word, request_id) VALUES ('${PRESS.source_key}', 'ferry', 7)`);
  assert.equal(await requeueWords(c.env, PRESS.source_key), 2);
  const reason = (t) => placeOf(c, t).aux.reason;
  assert.deepEqual(["Nobody Corp opens a ferry line", "Nobody Corp in brief", "Nobody Corp hires a cook", "An old ferry line"].map(reason), [null, null, "own_words", "own_words"]);
  // Everything from now on: the holder has no word left.
  c.dbs.DB.exec("UPDATE ask_words SET removed_at = 'x'");
  assert.equal(await requeueWords(c.env, PRESS.source_key), 1);
  assert.equal(await requeueWords(c.env, PRESS.source_key), 0);
});

// A source whose first poll is under way, with its test-read: the addresses that stood there when the request was sent.
const PAGE = "https://weekly.example.net/news/";
function listPage(c, { known, holders = { 7: [] }, firstPoll = ago(3 * DAY) }) {
  addSource(c, PRESS, { holders, firstPoll, live_at: ago(20 * MIN), tested_request: 7, tested_n: 1 });
  c.dbs.DB.db.prepare("INSERT INTO ask_tested (request_id, n, source_json, result, addresses_json) VALUES (7, 1, '{}', 'ok', ?)").run(JSON.stringify(known.map((n) => `${PAGE}${n}`)));
}
const undated = (c, n, title, at) => post(c, PRESS.source_key, title, { url: `${PAGE}${n}`, published: null, first_seen: at });

test("the first poll of a page without dates: an address that was not there at Send is queued, the others stay parked", async () => {
  const c = await start(), at = ago(10 * MIN);
  listPage(c, { known: [1, 2, 3, 4, 5], holders: { 7: ["ferry", "radar"] }, firstPoll: at });
  for (let i = 1; i <= 5; i++) undated(c, i, `Nobody Corp ferry story number ${i}`, at);
  undated(c, 6, "Nobody Corp buys a new ferry", at);
  undated(c, 7, "Nobody Corp hires a new cook", at);
  undated(c, 8, "Testco opens a depot by the harbor", at);
  await c.tick();
  assert.deepEqual([placeOf(c, "Nobody Corp buys a new ferry").aux.state, placeOf(c, "Nobody Corp hires a new cook").aux.reason, placeOf(c, "Testco opens a depot by the harbor").coverage.state], ["pending", "own_words", "pending"]);
  for (let i = 1; i <= 5; i++) assert.equal(placeOf(c, `Nobody Corp ferry story number ${i}`).aux.reason, "archive_seed");
  assert.equal(c.dbs.DB.rows("SELECT first_n FROM added_sources")[0].first_n, 8);
  // The next poll does not park them again.
  await c.tick();
  assert.equal(placeOf(c, "Nobody Corp buys a new ferry").aux.state, "pending");
});

test("the first poll of a page with very long addresses: what stood there at Send is known by its hash", async () => {
  const c = await start(), at = ago(10 * MIN), { shortAddress } = await c.imp("story.js"), far = (n) => `a${n}?${"y".repeat(1500)}`;
  listPage(c, { known: [], firstPoll: at });
  c.dbs.DB.db.prepare("UPDATE ask_tested SET addresses_json = ?").run(JSON.stringify(await Promise.all([1, 2, 3, 4, 5].map((n) => shortAddress(`${PAGE}${far(n)}`)))));
  for (let i = 1; i <= 6; i++) undated(c, far(i), `Nobody Corp ferry story number ${i}`, at);
  await c.tick();
  assert.deepEqual([1, 5, 6].map((i) => placeOf(c, `Nobody Corp ferry story number ${i}`).aux.state), ["skipped", "skipped", "pending"]);
});

test("a page where only some items have dates: the first poll counts every address the test-read held", async () => {
  const c = await start(), at = ago(3 * HOUR);
  listPage(c, { known: Array.from({ length: 40 }, (_, i) => i + 1), firstPoll: at });
  c.feed.DB.exec(`UPDATE subscriptions SET start_at = '${ago(DAY)}' WHERE source_key = '${PRESS.source_key}'`);
  for (let i = 1; i <= 34; i++) post(c, PRESS.source_key, `Nobody Corp dated story number ${i}`, { url: `${PAGE}${i}`, published: ago(30 * DAY), first_seen: at });
  for (let i = 35; i <= 40; i++) undated(c, i, `Nobody Corp undated story number ${i}`, at);
  await c.tick();
  assert.equal(c.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items WHERE source_key = ?", PRESS.source_key)[0].n, 6, "the feed leaves out what is older than the request");
  assert.equal(c.dbs.DB.rows("SELECT first_n FROM added_sources")[0].first_n, 40);
  for (let i = 51; i <= 58; i++) undated(c, i, `Nobody Corp fresh story number ${i}`, ago(20 * MIN));
  await c.tick();
  assert.deepEqual(c.dbs.DB.rows("SELECT state, COUNT(*) AS n FROM aux_items WHERE title LIKE '%fresh%' GROUP BY state").map((r) => [r.state, r.n]), [["pending", 8]]);
});

test("a later poll without dates: up to as many new headlines as the first poll held are queued; the same headlines, or more, stay parked", async () => {
  const c = await start();
  listPage(c, { known: [1, 2, 3, 4, 5, 6, 7, 8] });
  await c.tick();
  assert.equal(c.dbs.DB.rows("SELECT first_n FROM added_sources")[0].first_n, 8, "the test-read's, when the copy has no row of the first poll");
  const poll = async (numbers, title, at) => { for (const n of numbers) undated(c, n, title(n), at); await c.tick(); return numbers.map((n) => c.dbs.DB.rows("SELECT state FROM aux_items WHERE url = ?", `${PAGE}${n}`)[0].state); };
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i), all = (n, s) => Array(n).fill(s);
  assert.deepEqual(await poll(range(11, 16), (n) => `Nobody Corp news item number ${n}`, ago(50 * MIN)), all(6, "pending"));
  // Every address changed under the same headlines.
  assert.deepEqual(await poll(range(111, 116), (n) => `Nobody Corp news item number ${n - 100}`, ago(40 * MIN)), all(6, "skipped"));
  assert.deepEqual(await poll(range(21, 29), (n) => `Nobody Corp archive piece number ${n}`, ago(30 * MIN)), all(9, "skipped"));
  assert.equal((await c.call("/v1/left-out?kind=aux", "APP")).counts.undated_burst, 15);
  assert.deepEqual(await poll(range(31, 38), (n) => `Nobody Corp fresh story number ${n}`, ago(20 * MIN)), all(8, "pending"));
});

test("the main Zenith: none of it runs a statement", async () => {
  hookJsonImports();
  const { compareWithFeed, undatedBack, requeueWords } = await import("../worker/src/added-upkeep.js");
  const env = { ...TOKENS, get DB() { return assert.fail("a statement"); }, get NEWS() { return assert.fail("a statement"); } };
  assert.deepEqual([await compareWithFeed(env), await undatedBack(env), await requeueWords(env, "src_x")], [null, null, 0]);
});
