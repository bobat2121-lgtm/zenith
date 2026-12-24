// The search a tick makes for a sent article (ask-extend.js): from the request to its places, one run at a time, a run that
// dies, and a request that cannot get stuck. Every website is made up.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { HOUR, NOW, change, page, send, tick, web, world } from "./helpers/ask.js";
import { quiet } from "./helpers/feed.js";

const { findTick, FIND_LEASE, RUNS } = await import("../worker/src/ask-extend.js");
const { LEASE_MS, LEASE_RENEW_MS } = await import("../worker/src/minute-tick.js");
const { WEEK_MS } = await import("../worker/src/ask-find.js");

const LINK = "https://daily.example.com/markets/2026/03/harbour-crane/", TITLE = "Made-up harbour orders a robot crane from Synthetic Works";
const FEED = "https://daily.example.com/feed/", LIST = "https://daily.example.com/markets/", iso = (ms) => new Date(ms).toISOString();
const SITE = { "https://daily.example.com/robots.txt": "User-agent: *", [LINK]: page({ title: TITLE, body: `<link rel="alternate" type="application/rss+xml" href="/feed/"><p>${"The harbour paid for a made-up crane. ".repeat(12)}</p>` }), [FEED]: "<rss></rss>", [LIST]: page({ title: "Markets" }) };
const posts = (n = 3) => Array.from({ length: n }, (_, i) => ({ title: `Post ${i}`, url: `https://daily.example.com/p${i}`, date: iso(NOW - (i + 1) * HOUR), text: "crane" }));
// A Zenith with the search on and a feed that answers from a function of (source, how often it was asked).
function on(answer = () => ({ result: "ok", items: posts() }), extra = {}) {
  const asked = [], w = world({ ASK_EXTEND: "on", FEED_TOKEN: "syn", ...extra });
  w.env.FEED = { test: async ({ source }) => { asked.push(source.endpoint); return answer(source, asked.length); } };
  return { ...w, asked };
}
const ask = async (w, form = { input: LINK }, net = web(SITE)) => { const r = await send(w.env, { kind: "miss", keep_finding: "1", why: "I follow cranes", ...form }, { net }); await tick(w.env, { net }); return r.request.id; };
const run = (w, now = NOW, o = {}) => findTick(w.env, { now: () => now, clock: () => now, fetchImpl: web(SITE).fetchImpl, ...o });
const row = (w, id) => w.rows("SELECT state, tries, lease_run, next_at FROM ask_extend WHERE request_id = ?", id)[0];
const places = (w) => w.rows("SELECT n, source_json, result FROM ask_tested ORDER BY n").map((r) => [r.n, JSON.parse(r.source_json).source.endpoint, r.result]);
const leases = (w) => w.rows("SELECT value FROM meta WHERE key = ?", FIND_LEASE).map((r) => r.value);

test("a sent article's places are found and read, one of a website a tick, and then nothing looks any more", async () => {
  const w = on(), id = await ask(w);
  assert.deepEqual(row(w, id), { state: "finding", tries: 0, lease_run: null, next_at: null });
  assert.deepEqual(await run(w), { looked: 1 });
  assert.deepEqual([row(w, id).state, row(w, id).tries, row(w, id).lease_run, places(w)], ["finding", 0, null, [[1, FEED, "ok"], [2, LIST, "wait"]]]);
  await run(w, NOW + 60_000);
  assert.deepEqual([row(w, id), places(w).map((p) => p[2]), leases(w)], [{ state: "ready", tries: 0, lease_run: null, next_at: null }, ["ok", "ok"], []]);
  assert.deepEqual([await run(w, NOW + 2 * WEEK_MS), w.asked], [{ looked: 0 }, [FEED, LIST]]);
  // The words come from the whole article and the reasons, and stay in the copy.
  assert.match(w.rows("SELECT words_json FROM ask_tested")[0].words_json, /crane/i);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM items WHERE state != 'pending'")[0].n + w.rows("SELECT COUNT(*) AS n FROM aux_items WHERE state != 'pending'")[0].n, 0, "the article waits for its grade as before");
});

test("a feed that holds is asked again by itself; no place at all is looked for again in a week, and at once when a link is added", async () => {
  const held = on((_, n) => (n === 1 ? { copy: "a00", hold: true } : { result: "ok", items: posts() })), id = await ask(held);
  await run(held);
  assert.deepEqual([row(held, id).state, held.asked], ["waiting", [FEED]]);
  await run(held, NOW + 60_000);
  assert.deepEqual([row(held, id).state, row(held, id).next_at, held.asked], ["waiting", iso(NOW + 600_000), [FEED, LIST]]);
  await run(held, NOW + 600_000);
  assert.deepEqual([row(held, id).state, held.asked], ["ready", [FEED, LIST, FEED]]);

  const none = on(), alone = await ask(none, { input: `${TITLE}\n${"A pasted text about a crane that names no website. ".repeat(12)}\nIts last line.` });
  await run(none);
  assert.deepEqual([row(none, alone).state, row(none, alone).next_at, places(none)], ["nothing", iso(NOW + WEEK_MS), []]);
  assert.deepEqual(await run(none, NOW + WEEK_MS - 1), { looked: 0 });
  assert.equal((await change(none.env, alone, "add_to", { link: LINK }, { net: web(SITE), now: NOW + HOUR })).status, 200);
  await run(none, NOW + HOUR);
  assert.deepEqual([row(none, alone).state, places(none).length], ["finding", 2]);
});

test("a run that takes minutes keeps its lease, so no other run begins beside it", async () => {
  const w = on(), id = await ask(w), at = web(SITE);
  mock.timers.enable({ apis: ["Date", "setInterval"], now: NOW });
  try {
    let open, began;
    const gate = new Promise((r) => { open = r; }), reached = new Promise((r) => { began = r; });
    const slow = findTick(w.env, { fetchImpl: async (url) => { began(); await gate; return at.fetchImpl(url); } });
    await reached;
    for (let ms = 0; ms < 4 * LEASE_MS; ms += LEASE_RENEW_MS) {
      mock.timers.tick(LEASE_RENEW_MS);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      assert.ok(leases(w)[0] > iso(Date.now()), "the lease reaches past now");
      assert.deepEqual(await findTick(w.env, { fetchImpl: async () => assert.fail("a second run") }), { skipped: "lease" });
    }
    open();
    assert.deepEqual(await slow, { looked: 1 });
    assert.deepEqual([row(w, id).tries, places(w).length, at.calls.filter((u) => u === LINK).length, leases(w)], [0, 2, 1, []]);
  } finally { mock.timers.reset(); }
});

// A run that died: it had begun, its lease has lapsed, and nothing ended it.
const died = (w, id, tries = 1) => {
  w.env.DB.db.prepare("UPDATE ask_extend SET tries = ?, lease_run = 'gone' WHERE request_id = ?").run(tries, id);
  w.env.DB.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(FIND_LEASE, iso(NOW + LEASE_MS));
};
test("a run that dies is taken up by exactly one other, where it stood", async () => {
  const w = on(), id = await ask(w);
  await run(w); // it had found its places and read the first
  died(w, id);
  assert.deepEqual(await run(w, NOW + LEASE_MS - 1), { skipped: "lease" });
  const both = await Promise.all([run(w, NOW + LEASE_MS), run(w, NOW + LEASE_MS)]);
  assert.deepEqual(both.map((r) => r.looked ?? r.skipped).sort(), [1, "lease"]);
  assert.deepEqual([row(w, id).state, row(w, id).tries, places(w).map((p) => [p[0], p[2]]), w.asked], ["ready", 0, [[1, "ok"], [2, "ok"]], [FEED, LIST]]);
});

test("a request that ends its run every time is not run a third time: it goes on with what was read, or waits a week", async () => {
  assert.equal(RUNS, 2);
  const w = on(), id = await ask(w), fail = { fetchImpl: async () => assert.fail("a third run") };
  died(w, id, 2);
  assert.deepEqual(await run(w, NOW + LEASE_MS, fail), { looked: 1 });
  assert.deepEqual([row(w, id), w.asked], [{ state: "nothing", tries: 0, lease_run: null, next_at: iso(NOW + LEASE_MS + WEEK_MS) }, []]);
  const half = on(), one = await ask(half);
  await run(half);
  died(half, one, 2);
  await run(half, NOW + LEASE_MS, fail);
  assert.deepEqual([row(half, one).state, row(half, one).next_at], ["ready", null]);
});

test("a row the database refuses does not hold the request for ever, and no other request waits for it", async () => {
  const w = on(), id = await ask(w), real = w.env.DB;
  const env = { ...w.env, DB: { prepare: (sql) => { if (/^UPDATE ask_tested/.test(sql)) throw new Error("string or blob too big"); return real.prepare(sql); }, batch: (l) => real.batch(l) } };
  const other = await ask(w, { input: `Another made-up headline here\n${"A second pasted text about ferries. ".repeat(12)}\nIts end.` });
  await quiet(async () => {
    assert.deepEqual(await run({ env }), { looked: 2 });
    assert.deepEqual([row(w, id).state, row(w, id).tries, row(w, id).next_at, row(w, other).state], ["finding", 1, iso(NOW + 600_000), "nothing"]);
    assert.deepEqual(await run({ env }, NOW + 60_000), { looked: 0 });
    await run({ env }, NOW + 600_000);
    await run({ env }, NOW + 1_200_000);
  });
  assert.deepEqual([row(w, id).state, row(w, id).tries, row(w, id).lease_run], ["nothing", 0, null]);
});

test("a request cancelled while a run is under way stays cancelled", async () => {
  const w = on(), id = await ask(w);
  await run(w, NOW, { fetchImpl: async (url) => { await change(w.env, id, "cancel"); return web(SITE).fetchImpl(url); } });
  assert.equal(row(w, id).state, "undone");
  assert.deepEqual(await run(w, NOW + WEEK_MS), { looked: 0 });
});

test("a cancelled request keeps no posts: those that were read go, and a read under way stores none", async () => {
  const kept = (w) => w.rows("SELECT request_id, n, result, items_json IS NOT NULL AS posts FROM ask_tested ORDER BY request_id, n").map((r) => [r.request_id, r.n, r.result, r.posts]);
  const w = on(), id = await ask(w);
  await run(w); await run(w, NOW + 60_000);
  // Another article's search, which stays as it is.
  const link = "https://other.example.org/markets/radar/", net = web({ "https://other.example.org/robots.txt": "User-agent: *", [link]: page({ title: "A made-up radar for ferries", body: `<p>${"The ferry line paid for a made-up radar. ".repeat(12)}</p>` }) });
  const other = await ask(w, { input: link }, net);
  await run(w, NOW + 120_000, { fetchImpl: net.fetchImpl });
  assert.deepEqual(kept(w), [[id, 1, "ok", 1], [id, 2, "ok", 1], [other, 1, "ok", 1]]);
  assert.equal((await change(w.env, id, "cancel")).status, 200);
  assert.deepEqual(kept(w), [[id, 1, "ok", 0], [id, 2, "ok", 0], [other, 1, "ok", 1]]);

  let late = null;
  const v = on(async () => { await change(v.env, late, "cancel"); return { result: "ok", items: posts() }; });
  late = await ask(v);
  await run(v);
  assert.deepEqual([row(v, late).state, kept(v)[0]], ["undone", [late, 1, "ok", 0]]);

  // With the switch on and the table missing the request is cancelled all the same.
  const bare = on(), first = await ask(bare);
  bare.env.DB.exec("DROP TABLE ask_tested");
  await quiet(async () => assert.equal((await change(bare.env, first, "cancel")).status, 200));
  assert.equal(row(bare, first).state, "undone");
  // With the switch off the table is not named, so a database without it can still cancel.
  const off = on(), one = await ask(off);
  off.env.DB.exec("DROP TABLE ask_tested");
  assert.equal((await change({ ...off.env, ASK_EXTEND: "off" }, one, "cancel")).status, 200);
});

test("a search that another request's cancel ended starts afresh when it is asked for again, with new numbers", async () => {
  const w = on(), id = await ask(w), other = await ask(w); // two requests about one article share the first one's search
  await run(w); await run(w, NOW + 60_000);
  assert.deepEqual([row(w, id).state, row(w, other), places(w).map((p) => p[0])], ["ready", undefined, [1, 2]]);
  assert.equal((await change(w.env, other, "cancel")).status, 200);
  assert.equal(row(w, id).state, "undone");
  assert.equal((await change(w.env, id, "find_more", {}, { now: NOW + HOUR })).status, 200);
  assert.deepEqual([row(w, id), places(w)], [{ state: "finding", tries: 0, lease_run: null, next_at: null }, []]);
  await run(w, NOW + HOUR);
  assert.deepEqual([row(w, id).state, places(w).map((p) => [p[0], p[2]])], ["finding", [[3, "ok"], [4, "wait"]]]);
  // A second tap changes nothing.
  assert.equal((await change(w.env, id, "find_more", {}, { now: NOW + 2 * HOUR })).status, 200);
  assert.equal(places(w).length, 2);
});

test("off and soon: no statement, no page and no question to the feed, whatever stands in the table", async () => {
  const w = on(), id = await ask(w), closed = () => assert.fail("a statement");
  for (const ASK_EXTEND of [undefined, "", "off", "soon", "true"]) {
    assert.equal(await findTick({ ...w.env, ASK_EXTEND, DB: { prepare: closed, batch: closed } }, { fetchImpl: closed }), null);
  }
  assert.equal(await findTick({ ...w.env, ASK: "off", DB: { prepare: closed, batch: closed } }), null);
  assert.deepEqual([row(w, id).state, w.asked], ["finding", []]);
  await quiet(async () => assert.equal(await findTick({ ...w.env, DB: { prepare() { throw new Error("made up"); } } }), null, "a database that fails throws nothing into the tick"));
});
