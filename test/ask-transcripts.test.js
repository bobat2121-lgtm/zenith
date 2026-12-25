// A link to the website of the call transcripts, sent to Add news in the main Zenith (worker/src/ask.js openPage, earnings-net.js
// sitePage): it goes through the earnings reader's own door. Made-up pages, times and a stand-in for the desk.
//   AT-1  a pause in force: no request, and the article is still added with the text that was sent
//   AT-2  a 429 on it pauses the earnings reader; AT-3 its requests stand 3 seconds apart, after the reader's last one, and are counted
//   AT-4  the desk is asked for each request and told how it ended   AT-5 a busy site never loses what was sent
import test from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, tick, ago, DAY, HOUR, NOW } from "./helpers/ask.js";
import { insertRow, rows as fill } from "./helpers/earnings-fixtures.js";

const { SITE_PAGE_MS, sitePage } = await import("../worker/src/earnings-net.js");
const SITE = "https://stockanalysis.com", CALL = `${SITE}/stocks/tst/transcripts/1-q3-2026/`, ROBOTS = `${SITE}/robots.txt`;
const TITLE = "Testco third quarter call on made-up robots", TEXT = "Testco Robotics said on its call that a port ordered forty made-up robots. ".repeat(12);
const HTML = page({ title: TITLE, published: ago(DAY), body: `<p>${TEXT}</p>` });
const real = (ms = 0) => new Date(Date.now() + ms).toISOString();
const host = (rows) => rows("SELECT * FROM earnings_hosts WHERE host = 'stockanalysis.com'")[0];
const set = (env, over = {}) => insertRow(env.DB, "earnings_hosts", fill.host({ robots_status: "ok", robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: real(), hour_key: null, hour_count: 0, last_fetch_at: null, ...over }));
const stored = (rows) => rows("SELECT title, excerpt FROM items UNION ALL SELECT title, excerpt FROM aux_items");
const desk = (over = {}) => {
  const log = [], m = (name, answer) => async (...a) => { log.push([name, ...a]); const v = over[name] ?? answer; return typeof v === "function" ? v() : v; };
  return { log, slot: m("slot", "ok"), done: m("done", true), here: m("here", {}), resume: m("resume", true) };
};

test("AT-1, AT-5: paused, held by the reader's own run, the hour used, forbidden or told to wait: no request; what was sent is added all the same", async () => {
  const until = real(4 * HOUR);
  for (const [name, extra, over, lease] of [
    ["paused", {}, { paused_until: until, pause_reason: "http_429 step 3" }],
    ["the hour is used", {}, { hour_key: new Date(NOW).toISOString().slice(0, 13), hour_count: 15 }],
    ["forbidden", {}, { robots_text: "User-agent: *\nDisallow: /stocks/\n" }],
    ["another run asks it now", {}, {}, true],
    ["the desk says wait", { READER_DESK: desk({ slot: "wait" }) }, {}],
    ["the desk is paused", { READER_DESK: desk({ slot: "paused" }) }, {}],
  ]) {
    for (const input of [`${TITLE}\n${TEXT}\n${CALL}`, CALL]) {
      const { env, rows } = world(extra), net = web({ [CALL]: HTML });
      set(env, over);
      if (lease) insertRow(env.DB, "earnings_state", { key: "lease:stockanalysis.com", value: `${real()} other` });
      const a = await send(env, { kind: "miss", input }, { net });
      await tick(env, { net });
      assert.deepEqual(net.calls, [], name);
      assert.equal(a.status, 200, name);
      if (input === CALL) assert.ok(JSON.stringify(rows("SELECT * FROM ask_requests")).includes(CALL), `${name}: the link is kept`);
      else assert.ok(stored(rows).some((r) => r.excerpt?.includes("forty made-up robots")), `${name}: the text is graded`);
      assert.deepEqual([host(rows).paused_until, host(rows).pause_reason], [over.paused_until ?? null, over.pause_reason ?? null], name);
    }
  }
});

test("AT-2: a 429 on such a link pauses the earnings reader for as long as it says, and three answers that fail count as its own", async () => {
  const { env, rows } = world(), now = Date.now();
  set(env);
  await send(env, { kind: "miss", input: CALL }, { net: { fetchImpl: async () => new Response("", { status: 429, headers: { "retry-after": "7200" } }) } });
  const h = host(rows);
  assert.equal(h.pause_reason, "http_429 step 1");
  assert.ok(Math.abs(Date.parse(h.paused_until) - now - 2 * HOUR) < 60_000);
  assert.equal(JSON.parse(rows("SELECT value FROM earnings_state WHERE key = 'backoff:stockanalysis.com'")[0].value).level, 7, "and halves its hour, as its own would");
  const net = web({ [CALL]: HTML });
  await send(env, { kind: "miss", input: CALL }, { net, now: NOW + HOUR });
  assert.deepEqual(net.calls, [], "nothing until the pause ends");
  const v = world(), down = { fetchImpl: async () => new Response("", { status: 502 }) };
  set(v.env);
  for (let i = 0; i < 3; i++) await sitePage(v.env, CALL, { ...down, sleep: async () => {} });
  assert.equal(host(v.rows).pause_reason, "errors");
});

test("AT-3: one at a time, 3 seconds after the last request of either; each redirect counts; www and a trailing dot are the site", async () => {
  const { env, rows } = world(), at = [], waits = [];
  const B = `${SITE}/stocks/tst/transcripts/1-b/`, map = { [ROBOTS]: 404, [CALL]: { to: "https://www.stockanalysis.com/stocks/tst/transcripts/1-b/" }, [B]: HTML }, net = web(map);
  set(env, { robots_at: null, last_fetch_at: real(-1000) });
  const got = await sitePage(env, CALL.replace(".com/", ".com./"), { fetchImpl: (u) => { at.push(u); return net.fetchImpl(u); }, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual([got.ok, got.url, at], [true, B, [ROBOTS, CALL, B]]);
  assert.ok(waits[0] > 1500 && waits[0] <= 2000 && waits.slice(1).every((ms) => ms > 2500 && ms <= 3000), String(waits));
  assert.equal(host(rows).hour_count, 3);
  assert.equal(rows("SELECT COUNT(*) AS n FROM earnings_state WHERE key LIKE 'lease:%'")[0].n, 0, "the lease is given back");
  // Off the site, to another name under it, in a circle, a PDF, a server that hangs up: unread, never thrown.
  for (const to of ["https://other.example.com/a", "https://api.stockanalysis.com/x", CALL]) {
    const w = world(), n = web({ [CALL]: { to } });
    set(w.env);
    assert.deepEqual([(await sitePage(w.env, CALL, { fetchImpl: n.fetchImpl, sleep: async () => {} })).ok, n.calls.length], [false, to === CALL ? 4 : 1], to);
  }
  const w = world();
  set(w.env);
  assert.equal((await sitePage(w.env, CALL, { fetchImpl: async () => new Response("%PDF-1.7 x") })).ok, false);
  assert.equal((await sitePage({ DB: null }, CALL)).ok, false);
  assert.ok(SITE_PAGE_MS < 15_000, "a run of the reader takes the site over after 15 seconds");
});

test("AT-4: the desk is asked for a slot for each request and hears how it ended; one it misses is kept for the next check-in", async () => {
  const READER_DESK = desk(), { env } = world({ READER_DESK }), net = web({ [CALL]: { to: `${SITE}/stocks/tst/transcripts/1-b/` }, [`${SITE}/stocks/tst/transcripts/1-b/`]: 404 });
  set(env);
  await send(env, { kind: "miss", input: CALL }, { net });
  assert.deepEqual(READER_DESK.log.slice(0, 4), [["slot"], ["done", "redirect", null], ["slot"], ["done", "http_404", null]]);
  assert.ok(!READER_DESK.log.some((l) => l[0] === "here"), "only a tick checks in");
  const v = world({ READER_DESK: desk({ slot: () => { throw new Error("feed_error"); } }) });
  set(v.env);
  const got = await sitePage(v.env, CALL, { fetchImpl: web({ [CALL]: HTML }).fetchImpl });
  assert.equal(got.ok, true, "a desk that is down stops nothing");
  assert.equal(JSON.parse(v.rows("SELECT value FROM earnings_state WHERE key = 'desk'")[0].value).unconfirmed.length, 1);
  // But for the pause that it told of before.
  v.env.DB.db.prepare("UPDATE earnings_state SET value = ? WHERE key = 'desk'").run(JSON.stringify({ desk: { since: real(-HOUR), until: real(HOUR), reason: "http_429 step 1" } }));
  v.env.DB.db.prepare("UPDATE earnings_hosts SET last_fetch_at = NULL").run();
  const still = web({ [CALL]: HTML });
  assert.deepEqual([(await sitePage(v.env, CALL, { fetchImpl: still.fetchImpl })).ok, still.calls.length], [false, 0]);
});
