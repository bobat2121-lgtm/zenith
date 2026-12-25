// The desk both transcript readers share, from the main Zenith's side (worker/src/reader-desk.js, earnings-net.js hostFetch, the end
// of the earnings stage, host_resume). The desk is a stand-in; pages, companies and times are made up and nothing goes to the network.
//   RD-1  no desk, a desk that answers ok, one that is down: the same requests at the same times, the same stored texts
//   RD-2  a slow desk costs 300 ms once a run: a release keeps its remarks
//   RD-3  one slot a request, robots.txt and each redirect too; an unused one goes back; done says how each ended
//   RD-4  wait and paused: nothing sent, nothing written, asked once a run; soon: again in 2 seconds in the same run
//   RD-5  only wait for 60 minutes: goes on alone, a pasted link too, until the next ok; a pause starts the clock again
//   RD-9  a reader that stopped asking no longer counts as waiting
//   RD-10 the desk's own pause, once heard, holds to its end also when the desk no longer answers
//   RD-6  the check-in and the kept row; RD-7 a waiting link holds up no other site; RD-8 host_resume and the hosts view
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { insertRow, rows, addItem, filing, edgarIndexHtml, releaseHtml, remarksHtml } from "./helpers/earnings-fixtures.js";
import { virtualTick, advance } from "./helpers/earnings-clock.js";

hookJsonImports();
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { earningsAdmin, earningsAdminRoute } = await import("../worker/src/earnings-admin.js");
const { hostGet, hostOpen, HOSTS } = await import("../worker/src/earnings-net.js");
const { DESK_MS, parseDesk } = await import("../worker/src/reader-desk.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REL = "2026-11-10T21:05:00.000Z", CALL = "2026-11-10T21:30:00.000Z";
const T0 = Date.parse(CALL) + 31 * MIN;
const HOST = "stockanalysis.com", SA = `https://${HOST}`;
const ROBOTS = `${SA}/robots.txt`, INDEX = `${SA}/stocks/tst/transcripts/`, PAGE = `${INDEX}1003-q3-2026/`;
const ROUTES = { [ROBOTS]: { body: "User-agent: *\nDisallow: /e/\n" }, [INDEX]: { body: fixture("tst-index.html") }, [PAGE]: { body: fixture("tst-transcript.html") } };

function newEnv(extra = {}) {
  const env = { DB: zenithDb(), EARNINGS: "detect", CONTACT_EMAIL: "ops@example.com", ...extra };
  for (const [key, value] of [["cursor_cov", "0"], ["cursor_aux", "0"], ["terms_next_at", iso(T0 + 30 * DAY)]]) insertRow(env.DB, "earnings_state", { key, value });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch({ transcript_status: "ok" }));
  return env;
}
const released = (env, over = {}) => insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, release_at: REL, release_src: "sec", call_at: CALL,
  call_at_source: "release", poll_next_at: iso(Date.parse(CALL) + 30 * MIN), ...over }));
const fresh = (env, over = {}) => insertRow(env.DB, "earnings_hosts", rows.host({ robots_status: "ok", robots_text: ROUTES[ROBOTS].body, robots_at: iso(T0 - MIN), hour_key: null,
  hour_count: 0, ...over }));
const paste = (env, event_id, url, at = T0) => insertRow(env.DB, "earnings_actions", rows.action({ event_id, action: "paste_url", via: "app", at: iso(at), url, kind: "transcript", value: null }));
function stub(routes = ROUTES) {
  const f = async (url) => {
    f.calls.push([Date.now(), String(url)]);
    const r = routes[String(url)];
    return new Response(r?.body ?? "not found", { status: r ? r.status ?? 200 : 404, headers: { "content-type": "text/html; charset=utf-8", ...(r?.headers || {}) } });
  };
  f.calls = [];
  f.urls = () => f.calls.map((c) => c[1]);
  return f;
}
// A stand-in for the desk: each method's answer is a value or a function; log holds every call.
const NONE = { paused_until: null, reason: null, pause_ended_at: null };
function desk(answers = {}) {
  const say = { slot: "ok", done: true, here: NONE, resume: true, ...answers }, log = [];
  const method = (name) => async (...args) => { log.push([name, ...args]); return typeof say[name] === "function" ? say[name](...args) : say[name]; };
  return { say, log, of: (name) => log.filter((l) => l[0] === name).map((l) => l.slice(1)), slot: method("slot"), done: method("done"), here: method("here"), resume: method("resume") };
}
const tick = (env, f, now = T0, opts = {}) => virtualTick(earningsTick, env, { now, fetchImpl: f, ...opts });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const kept = (env) => { const v = q(env, "SELECT value FROM earnings_state WHERE key = 'desk'")[0]?.value; return v ? JSON.parse(v) : null; };
const event = (env, id) => q(env, "SELECT * FROM earnings_events WHERE id = ?", id)[0];
const host = (env) => q(env, "SELECT * FROM earnings_hosts WHERE host = ?", HOST)[0];
const texts = (env) => q(env, "SELECT event_id, kind, url, sha256, fetched_at FROM earnings_texts ORDER BY id");
const boom = () => { throw new Error("feed_error"); };

test("RD-1: unbound, answering ok, or down: the same requests at the same times and the same texts", async () => {
  const day = async (READER_DESK) => {
    const env = newEnv(READER_DESK ? { READER_DESK } : {}), f = stub();
    released(env);
    const link = `${INDEX}1003-q3-2026-long/`, p = paste(env, released(env, { period_key: "FY2026Q2", poll_next_at: null }), link);
    for (let i = 0; i < 6; i++) await tick(env, f, T0 + i * 5 * MIN);
    return { calls: f.calls, texts: texts(env), hour: host(env).hour_count, last: host(env).last_fetch_at, paste: q(env, "SELECT value FROM earnings_actions WHERE ref_id = ?", p), row: kept(env) };
  };
  const plain = await day(null), ok = desk(), up = await day(ok);
  assert.ok(plain.calls.length >= 4 && plain.texts.length === 1, "robots.txt, the pasted link, the list and the page");
  assert.equal(plain.row, null, "without the desk and without a pause no row is kept");
  assert.deepEqual(up, plain, "a desk that says ok changes nothing");
  assert.equal(ok.of("slot").length, plain.calls.length);
  assert.deepEqual(ok.of("done").map(([s, ms]) => [s, ms]), plain.calls.map(([, u]) => [ROUTES[u] ? "ok" : "http_404", null]));
  const down = desk({ slot: boom, done: boom, here: boom }), alone = await day(down);
  assert.deepEqual({ ...alone, row: null }, plain, "a desk that is down changes nothing");
  assert.equal(down.of("here").length + down.of("slot").length, 6, "after one failure it is not asked again in that run");
  assert.deepEqual(alone.row.unconfirmed, plain.calls.map(([at]) => iso(at)), "each request it missed is kept");
  // A copy never uses the binding, whoever put it there.
  const never = desk({ slot: "paused" }), env = newEnv({ READER_DESK: never, COPY_ID: "a00" });
  released(env);
  await tick(env, stub());
  assert.deepEqual(never.log, []);
});

test("RD-2: a slow desk costs its 300 ms once a run; a release still gets its remarks, and the page comes in that run or the next", async () => {
  const silent = () => { advance(DESK_MS); return new Promise(() => {}); };
  const slow = desk({ slot: silent, done: silent, here: silent }), env = newEnv({ READER_DESK: slow }), f = stub();
  fresh(env);
  const id = released(env);
  let runs = 0;
  while (runs < 2 && event(env, id).state !== "transcript_found") await tick(env, f, T0 + runs++ * 5 * MIN);
  assert.equal(event(env, id).state, "transcript_found");
  assert.equal(slow.log.length, runs, "one call a run");
  // Real time: the release and its remarks are read before anything asks the desk, and the check-in comes last.
  const hang = desk({ slot: () => new Promise(() => {}), here: () => new Promise(() => {}) }), e = newEnv({ READER_DESK: hang }), now = Date.parse(REL) + 10 * MIN, s = filing(7);
  fresh(e, { robots_at: iso(now) });
  e.DB.db.prepare("UPDATE earnings_watch SET source_keys_json = '[\"edgar_tst\"]'").run();
  addItem(e.DB, { source_key: "edgar_tst", title: "Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: s.filingUrl, nm_first_seen: REL, ingested_at: REL });
  const page = stub({ [s.indexUrl]: { body: edgarIndexHtml(s, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" }, { type: "EX-99.1", description: "Press release", file: "ex991.htm" },
    { type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" }]) }, [`${s.folder}ex991.htm`]: { body: releaseHtml() }, [`${s.folder}ex992.htm`]: { body: remarksHtml() } });
  const from = Date.now(), r = await earningsTick(e, { now, fetchImpl: page });
  assert.ok(!r.timeout && Date.now() - from < 3000);
  assert.deepEqual(q(e, "SELECT kind FROM earnings_texts ORDER BY id").map((t) => t.kind), ["release", "remarks"]);
  assert.deepEqual(hang.log.map((l) => l[0]), ["here"], "nothing was asked of the site, so only the check-in");
});

test("RD-3: one slot a request, each redirect too; a slot that is not used goes back; the hour's own count and limits stand", async () => {
  const link = `${SA}/a/`, hops = { [link]: { status: 302, headers: { location: "/b/" } }, [`${SA}/b/`]: { status: 301, headers: { location: `${SA}/c/` } }, [`${SA}/c/`]: { body: "here" } };
  const open = async (d, routes, url = link, opts = {}, over = {}) => {
    const env = newEnv({ READER_DESK: d }), f = stub(routes), from = Date.now(), ctx = { now: from, at: iso(from), left: () => 12_000 - (Date.now() - from), fetchImpl: f, hosts: new Map(), budget: { [HOST]: 1 }, sleep: async () => {} };
    fresh(env, { robots_at: iso(from), last_fetch_at: null, ...over });
    await hostOpen(env, ctx, HOST, HOSTS[HOST]);
    return { env, f, ctx, got: await hostGet(env, ctx, HOST, HOSTS[HOST], url, opts) };
  };
  let d = desk(), r = await open(d, hops);
  assert.deepEqual([r.got.res.status, r.got.res.finalUrl, r.f.urls()], ["ok", `${SA}/c/`, [link, `${SA}/b/`, `${SA}/c/`]]);
  assert.deepEqual(d.log, [["slot"], ["done", "redirect", null], ["slot"], ["done", "redirect", null], ["slot"], ["done", "ok", null]]);
  assert.equal(host(r.env).hour_count, 1, "the reader's own count is as before");
  // Off the host, to an address the caller refuses, in a circle: the answers a request that follows gives, no slot for what is not sent.
  for (const [to, opts, want, slots] of [["https://other.example.com/", {}, "host_not_allowed", 1], ["/e/x", { allowUrl: (u) => u.pathname !== "/e/x" }, "url_not_allowed", 1], ["/a/", {}, "too_many_redirects", 4]]) {
    d = desk(); r = await open(d, { [link]: { status: 302, headers: { location: to } } }, link, opts);
    const same = await open(null, { [link]: { status: 302, headers: { location: to } } }, link, opts);
    assert.deepEqual([r.got.res.status, r.got.res.reason, d.of("slot").length, d.of("done").length], ["refused", want, slots, slots]);
    assert.deepEqual([r.got, r.f.urls()], [same.got, same.f.urls()]);
  }
  // The hour is full here: the desk's slot goes back.
  const hour = iso(Date.now()).slice(0, 13);
  d = desk(); r = await open(d, hops, link, {}, { hour_key: hour, hour_count: 15 });
  assert.deepEqual([r.got, r.f.urls(), d.log], [{ refused: "hour_cap" }, [], [["slot"], ["done", "not_sent", null]]]);
  // A redirect that gets no slot: no request to it, and the host is left alone for the rest of the run.
  let n = 0;
  d = desk({ slot: () => (n++ ? "wait" : "ok") }); r = await open(d, hops);
  assert.deepEqual([r.got, r.f.urls(), d.of("slot").length], [{ refused: "busy" }, [link], 2]);
  assert.deepEqual(await hostGet(r.env, r.ctx, HOST, HOSTS[HOST], link), { refused: "tick_cap" });
  // A block is told with its Retry-After, on robots.txt too.
  d = desk(); await open(d, { [link]: { status: 429, headers: { "retry-after": "600" } } });
  assert.deepEqual(d.of("done"), [["http_429", 600_000]]);
  d = desk();
  const env = newEnv({ READER_DESK: d });
  released(env);
  await tick(env, stub({ [ROBOTS]: { status: 429 } }));
  assert.deepEqual(d.of("done"), [["http_429", null]]);
  assert.equal(d.of("here")[0][0].reason, "http_429 step 1");
});

test("RD-4: wait and paused: no request, nothing written, asked once a run; soon is asked again in the same run", async () => {
  for (const said of ["wait", "paused"]) {
    const d = desk({ slot: said }), env = newEnv({ READER_DESK: d }), f = stub();
    fresh(env);
    const id = released(env), other = released(env, { period_key: "FY2026Q2" }), was = [event(env, id), event(env, other)];
    const p = paste(env, id, PAGE);
    await tick(env, f);
    assert.deepEqual(f.urls(), [], said);
    assert.equal(d.of("slot").length, 1, "two events and a link are due, the desk is asked once");
    assert.deepEqual([event(env, id), event(env, other)], was, "the work stays due as it was");
    assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_actions WHERE ref_id = ?", p)[0].n, 0, "a link waits and is not refused for good");
    assert.equal(host(env).paused_until, null, "the desk's pause is never written as this reader's own");
    d.say.slot = "ok";
    await tick(env, f, T0 + 5 * MIN);
    assert.equal(q(env, "SELECT value FROM earnings_actions WHERE ref_id = ?", p)[0].value, "stored");
  }
  let n = 0;
  const d = desk({ slot: () => (n++ < 2 ? "soon" : "ok") }), env = newEnv({ READER_DESK: d }), f = stub();
  fresh(env);
  released(env);
  await tick(env, f);
  assert.deepEqual(f.calls[0], [T0 + 4000, INDEX], "two seconds each, then in the same run");
  // soon for the whole run is a wait.
  const s = desk({ slot: "soon" }), e = newEnv({ READER_DESK: s }), g = stub();
  fresh(e);
  released(e);
  await tick(e, g);
  assert.ok(s.of("slot").length > 1 && !g.calls.length);
  assert.ok(kept(e).waiting_since);
});

test("RD-5: a desk that says only wait: silent for 60 minutes, then alone within the reader's own limits until the next ok", async () => {
  const d = desk({ slot: "wait" }), env = newEnv({ READER_DESK: d }), f = stub();
  fresh(env, { robots_at: iso(T0 + 30 * MIN) });
  const id = released(env);
  const p = paste(env, released(env, { period_key: "FY2026Q2", poll_next_at: null }), `${INDEX}1-q2-2026/`);
  for (let t = 0; t < 60; t += 5) await tick(env, f, T0 + t * MIN);
  assert.deepEqual(f.urls(), []);
  assert.deepEqual([kept(env).waiting_since, kept(env).alone_since], [iso(T0), null]);
  assert.equal(d.of("here").at(-1)[0].waiting_since, iso(T0));
  await tick(env, f, T0 + 60 * MIN);
  assert.deepEqual(f.urls(), [`${INDEX}1-q2-2026/`], "the pasted link goes first, as always; one request a run");
  assert.equal(kept(env).alone_since, iso(T0 + 60 * MIN));
  await tick(env, f, T0 + 65 * MIN);
  await tick(env, f, T0 + 70 * MIN);
  assert.equal(event(env, id).state, "transcript_found");
  assert.equal(q(env, "SELECT value FROM earnings_actions WHERE ref_id = ?", p)[0].value, "http_404");
  assert.equal(d.of("done").length, f.calls.length, "each request is still told");
  assert.ok(f.calls.every(([at], i) => !i || at - f.calls[i - 1][0] >= 3000));
  // One it cannot be told about is kept for the check-in.
  d.say.done = boom;
  released(env, { period_key: "FY2026Q1" });
  await tick(env, f, T0 + 75 * MIN);
  assert.equal(kept(env).unconfirmed.length, 1);
  d.say.done = true;
  await tick(env, f, T0 + 80 * MIN);
  assert.equal(d.of("here").at(-1)[0].unconfirmed.length, 1);
  assert.deepEqual(kept(env).unconfirmed, []);
  d.say.slot = "ok";
  await tick(env, f, T0 + 85 * MIN);
  assert.deepEqual([kept(env).waiting_since, kept(env).alone_since], [null, null], "the first ok ends both");

  // A pause in that time starts the clock again after it; paused itself is obeyed for ever.
  const at = (m) => T0 + m * MIN;
  const e = desk({ slot: "wait" }), v = newEnv({ READER_DESK: e }), g = stub();
  fresh(v, { robots_at: iso(at(60)) });
  released(v);
  await tick(v, g, at(0));
  e.say.here = { paused_until: iso(at(32)), reason: "http_429 step 1", pause_ended_at: null };
  await tick(v, g, at(5));
  e.say.here = { ...NONE, pause_ended_at: iso(at(32)) };
  for (let m = 35; m < 92; m += 5) await tick(v, g, at(m));
  assert.deepEqual(g.urls(), [], "60 minutes after the first wait, but not after the pause");
  await tick(v, g, at(95));
  assert.equal(g.urls().length, 2);
  e.say.slot = "paused";
  released(v, { period_key: "FY2026Q2", poll_next_at: iso(at(96)) });
  for (let m = 100; m < 400; m += 20) await tick(v, g, at(m));
  assert.equal(g.urls().length, 2);
  assert.deepEqual([kept(v).waiting_since, kept(v).alone_since], [null, null]);
});

test("RD-9: one wait and then no ask: after 15 minutes the desk hears of no wait, and a wait much later does not count from the first", async () => {
  const d = desk({ slot: "wait" }), env = newEnv({ READER_DESK: d }), f = stub(), told = () => d.of("here").at(-1)[0].waiting_since;
  fresh(env);
  const id = released(env);
  await tick(env, f);
  env.DB.db.prepare("UPDATE earnings_events SET state = 'transcript_found', poll_next_at = NULL WHERE id = ?").run(id); // it came another way
  for (const m of [5, 10, 15]) { await tick(env, f, T0 + m * MIN); assert.equal(told(), iso(T0), "a run that did not get to ask changes nothing"); }
  await tick(env, f, T0 + 20 * MIN);
  assert.deepEqual([told(), kept(env)?.waiting_since], [null, null]);
  released(env, { period_key: "FY2026Q2", poll_next_at: iso(T0 + 3 * HOUR) });
  await tick(env, f, T0 + 3 * HOUR);
  assert.deepEqual([f.urls(), told()], [[], iso(T0 + 3 * HOUR)], "it waits, and does not go on alone");
});

test("RD-10: a pause the desk told of is obeyed to its end, also when the desk then gives no answer; after it the reader goes on alone", async () => {
  const until = iso(T0 + 4 * HOUR), d = desk({ slot: "paused", here: { paused_until: until, reason: "http_429 step 1", pause_ended_at: null } }), env = newEnv({ READER_DESK: d }), f = stub();
  fresh(env, { robots_at: iso(T0 + 3 * HOUR) });
  const id = released(env), was = event(env, id), p = paste(env, id, PAGE);
  await tick(env, f);
  for (const slot of [boom, () => { advance(DESK_MS); return new Promise(() => {}); }, "nonsense"]) {
    Object.assign(d.say, { slot, here: boom });
    await tick(env, f, T0 + 10 * MIN);
    assert.deepEqual([f.urls(), event(env, id), kept(env).unconfirmed], [[], was, []]);
  }
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_actions WHERE ref_id = ?", p)[0].n, 0, "the link waits");
  await tick(env, f, T0 + 4 * HOUR + MIN);
  assert.ok(f.calls.length > 0);
  assert.equal(kept(env).unconfirmed.length, f.calls.length);
});

test("RD-6: the check-in: this reader's own pause or none, the kept row, and since when each pause runs", async () => {
  const d = desk(), env = newEnv({ READER_DESK: d }), f = stub();
  fresh(env);
  await tick(env, f);
  assert.deepEqual(d.log, [["here", { paused_until: null, reason: null, unconfirmed: [], waiting_since: null }]], "every run, also with nothing due");
  assert.equal(kept(env), null, "nothing to keep, nothing written");
  env.DB.db.prepare("UPDATE earnings_hosts SET paused_until = '9999-12-31T00:00:00Z', pause_reason = 'terms_changed'").run();
  d.say.here = { paused_until: iso(T0 + 3 * HOUR), reason: "http_429 step 2", pause_ended_at: null };
  await tick(env, f, T0 + 5 * MIN);
  await tick(env, f, T0 + 10 * MIN);
  assert.deepEqual(d.of("here").at(-1)[0], { paused_until: "9999-12-31T00:00:00Z", reason: "terms_changed", unconfirmed: [], waiting_since: null });
  assert.deepEqual(kept(env), { waiting_since: null, alone_since: null, pause_ended_at: null, own: { since: iso(T0 + 5 * MIN), until: "9999-12-31T00:00:00Z", reason: "terms_changed" },
    desk: { since: iso(T0 + 5 * MIN), until: iso(T0 + 3 * HOUR), reason: "http_429 step 2" }, unconfirmed: [], waited_at: null });
  assert.equal(host(env).pause_reason, "terms_changed");
  env.DB.db.prepare("UPDATE earnings_hosts SET paused_until = NULL, pause_reason = NULL").run();
  d.say.here = boom;
  await tick(env, f, T0 + 3 * HOUR + MIN);
  assert.deepEqual([kept(env).own, kept(env).desk, kept(env).pause_ended_at], [null, null, iso(T0 + 3 * HOUR)], "a pause ends by itself when the desk is silent");
  // A dry tick says nothing.
  const n = d.log.length;
  await tick(env, f, T0 + 4 * HOUR, { dry: true });
  assert.equal(d.log.length, n);
  // Without the desk only the own pause is kept, and it ends there too.
  const e = newEnv();
  fresh(e, { paused_until: iso(T0 + HOUR), pause_reason: "http_403 step 1" });
  for (const t of [0, 5, 10]) await tick(e, f, T0 + t * MIN);
  assert.deepEqual(kept(e), { waiting_since: null, alone_since: null, pause_ended_at: null, own: { since: iso(T0), until: iso(T0 + HOUR), reason: "http_403 step 1" }, desk: null, unconfirmed: [], waited_at: null });
  await tick(e, f, T0 + 65 * MIN);
  assert.equal(kept(e).own, null);
  assert.deepEqual(parseDesk("not json").unconfirmed, []);
});

test("RD-7: links that wait for the site never hold up a link to another site", async () => {
  const other = "https://calls.example.com/tst", said = "Testco discussed its made-up widget orders for the third quarter of fiscal 2026. ".repeat(60);
  const env = newEnv({ READER_DESK: desk({ slot: "paused" }) }), f = stub({ ...ROUTES, [other]: { body: `<main><p>${said}</p></main>` } });
  fresh(env);
  const id = released(env, { poll_next_at: null });
  for (const u of [`${INDEX}1-a/`, `${INDEX}2-b/`, `${INDEX}3-c/`]) paste(env, id, u);
  const p = paste(env, id, other);
  await tick(env, f);
  assert.deepEqual(f.urls(), ["https://calls.example.com/robots.txt", other]);
  assert.deepEqual(q(env, "SELECT ref_id, value FROM earnings_actions WHERE action = 'paste_result'"), [{ ref_id: p, value: "stored" }]);
});

test("RD-8: host_resume ends the pause that is named and shows both; the hosts view shows the desk's", async () => {
  const until = iso(Date.now() + 4 * HOUR), d = desk(), env = newEnv({ READER_DESK: d });
  const keep = () => env.DB.db.prepare("INSERT INTO earnings_state (key, value) VALUES ('desk', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ ...parseDesk(null), desk: { since: iso(Date.now() - HOUR), until, reason: "http_403 step 3" } }));
  fresh(env, { paused_until: "9999-12-31T00:00:00Z", pause_reason: "terms_changed" });
  keep();
  const post = async (body) => { const r = await earningsAdmin(env, { action: "host_resume", host: HOST, ...body }); return [r.status, await r.json()]; };
  const block = { until, reason: "http_403 step 3" }, terms = { until: "9999-12-31T00:00:00Z", reason: "terms_changed" };
  const view = async () => (await (await earningsAdminRoute(env, new URL("https://zenith.test/v1/admin/earnings?view=hosts"))).json())[0];
  assert.deepEqual((await view()).desk, block);
  assert.deepEqual(await post({ desk: true }), [200, { ok: true, pauses: { own: terms, desk: null } }]);
  assert.equal(d.of("resume").length, 1);
  assert.equal(host(env).pause_reason, "terms_changed", "the terms pause stands");
  keep();
  assert.deepEqual(await post({}), [200, { ok: true, pauses: { own: null, desk: block } }]);
  assert.equal(d.of("resume").length, 1, "the desk's block is not ended with it");
  d.say.resume = boom;
  assert.deepEqual(await post({ desk: true }), [502, { error: "the desk did not answer" }]);
  assert.deepEqual((await view()).desk, block);
  delete env.READER_DESK;
  assert.ok(!("desk" in await view()));
  assert.equal((await post({ desk: true }))[0], 502);
});
