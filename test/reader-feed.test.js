// Call transcripts in a private copy (worker/src/reader-feed.js; earnings-tick.js with the binding FEED), and what else the earnings
// stage does differently there: late releases, its own time, the lease for sec.gov. The shared reader is a stand-in; companies,
// pages and copy ids are made up and nothing goes to the network.
//   RF-1  each answer: what the event, its company and the alarm's row become
//   RF-2  the copy's own checks of a page: the short name with the title, a wrong ticker, another call
//   RF-3  missing only on the last look or when the site has no such company: not after 60 hours of wait, nor a failed read
//   RF-4  who is asked for first, the random wait, the time a question may take; no request, probe or terms check of its own
//   RF-5  a release first seen days late   RF-6  a pasted link of the site   RF-7  sec.gov   RF-8  the time of the stage
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { insertRow, rows, addItem, filing, edgarIndexHtml, releaseHtml, remarksHtml } from "./helpers/earnings-fixtures.js";
import { virtualTick, advance } from "./helpers/earnings-clock.js";
import { pageHeader, parseTranscriptPage } from "../worker/src/transcript-pages.js";
import { bindSecGap } from "../worker/src/sec-pace.js";
import { NO_OPEN } from "../worker/src/no-open.generated.js";

hookJsonImports();
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { earningsAction } = await import("../worker/src/earnings-actions.js");
const { firstLookAt, feedNextAt, releasedAt } = await import("../worker/src/reader-feed.js");
const { takeSecLease } = await import("../worker/src/excerpt.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REL = "2026-11-10T21:05:00.000Z", CALL = "2026-11-10T21:30:00.000Z", LOOK = "2026-11-10T23:00:00.000Z";
const T0 = Date.parse(LOOK) + MIN;
const SITE = "https://stockanalysis.com", INDEX = `${SITE}/stocks/tst/transcripts/`, PAGE = `${INDEX}1003-q3-2026/`;
const HTML = fixture("tst-transcript.html"), head = pageHeader(HTML), said = parseTranscriptPage(HTML, { ticker: "TST", label: head.h1, date: head.date }).text;
const READY = { answer: "ready", url: PAGE, title: head.title, h1: head.h1, date: head.date, text: said, full_chars: said.length, truncated: 0 };
const ROBOTS = { status: "ok", text: "User-agent: *\nDisallow: /e/\n" };

function newEnv(extra = {}, watch = {}) {
  const env = { DB: zenithDb(), COPY_ID: "a00", FEED_TOKEN: "syn-feed-token", EARNINGS: "detect", EARNINGS_MS: "50000", CONTACT_EMAIL: "ops@example.com", ...extra };
  for (const key of ["cursor_cov", "cursor_aux"]) insertRow(env.DB, "earnings_state", { key, value: "0" });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch(watch));
  return env;
}
// A stand-in for the shared reader: each method's answer is a value or a function; log holds every call.
function feed(answers = {}) {
  const say = { transcript: { answer: "wait" }, slot: { answer: "ok", robots: ROBOTS }, done: { ok: true }, ...answers }, log = [];
  const method = (name) => async ({ token, ...args }) => { assert.equal(token, "syn-feed-token"); log.push([name, args, Date.now()]); return typeof say[name] === "function" ? say[name](args) : say[name]; };
  return { say, log, of: (name) => log.filter((l) => l[0] === name).map((l) => l[1]), transcript: method("transcript"), slot: method("slot"), done: method("done") };
}
function stub(routes = {}) {
  const f = async (url) => {
    f.urls.push(String(url));
    const r = routes[String(url)];
    return new Response(r?.body ?? "not found", { status: r ? r.status ?? 200 : 404, headers: { "content-type": "text/html; charset=utf-8", ...(r?.headers || {}) } });
  };
  f.urls = [];
  return f;
}
const released = (env, over = {}) => insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, release_at: REL, release_src: "sec", call_at: CALL, call_at_source: "release", poll_next_at: LOOK, ...over }));
const tick = (env, now = T0, { f = stub(), ...opts } = {}) => virtualTick(earningsTick, env, { now, fetchImpl: f, random: () => 0, ...opts });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const event = (env, id) => q(env, "SELECT * FROM earnings_events WHERE id = ?", id)[0];
const state = (env, key) => { const v = q(env, "SELECT value FROM earnings_state WHERE key = ?", key)[0]?.value; return v ? JSON.parse(v) : null; };
const watch = (env, id = env.tst) => q(env, "SELECT transcript_status s, transcript_checked_at at FROM earnings_watch WHERE id = ?", id)[0];
const boom = () => { throw new Error("feed_error"); };

test("RF-1: each answer: the event, the company's source and the alarm's row", async () => {
  const next = iso(T0 + 5 * MIN);
  for (const [name, answer, want] of [
    ["not yet", { answer: "not_yet", next_at: iso(T0 + 29 * MIN), last: false }, ["released", iso(T0 + 29 * MIN), "no_entry", "unchecked"]],
    ["listed, page not ready", { answer: "not_yet", next_at: iso(T0 + 29 * MIN), last: false, found: true }, ["released", iso(T0 + 29 * MIN), "not_ready", "unchecked"]],
    ["the last look", { answer: "not_yet", next_at: null, last: true }, ["transcript_missing", null, "no_entry", "unchecked"]],
    ["wait", { answer: "wait" }, ["released", next, "wait", "unchecked"]],
    ["wait, listed", { answer: "wait", found: true }, ["released", next, "entry_found", "unchecked"]],
    ["on hold", { copy: "a00", hold: true }, ["released", next, "wait", "unchecked"]],
    ["paused", { answer: "paused" }, ["released", next, "paused", "unchecked"]],
    ["no owner", { answer: "no_owner" }, ["released", next, "no_owner", "unchecked"], "no_owner"],
    ["stopped", { answer: "stopped" }, ["released", next, "stopped", "unchecked"], "stopped"],
    ["no page", { answer: "no_page" }, ["transcript_missing", null, "no_page", "not_found"]],
    ["disallowed", { answer: "disallowed" }, ["released", next, "robots_disallowed", "disallowed"]],
    ["refused", null, ["released", LOOK, null, "unchecked"]],
    ["a fault", boom, ["released", LOOK, null, "unchecked"]],
    ["something else", { answer: "later" }, ["released", LOOK, null, "unchecked"]],
  ]) {
    const FEED = feed({ transcript: answer }), env = newEnv({ FEED }), id = released(env);
    await tick(env);
    const e = event(env, id);
    assert.deepEqual([e.state, e.poll_next_at, e.poll_last_status, watch(env).s], want, name);
    assert.deepEqual(state(env, "reader"), typeof want[4] === "string" || ["no_owner", "stopped"].includes(e.poll_last_status) ? { why: e.poll_last_status, since: iso(T0), at: iso(T0) } : null, name);
    assert.deepEqual(FEED.of("transcript"), [{ source: "stockanalysis:tst", period: "FY2026Q3", release_date: "2026-11-10", call_start: CALL, assumed: false, priority: "coverage" }], name);
  }
  // ready: the text is stored once, with the lengths the reader names.
  const FEED = feed({ transcript: { ...READY, full_chars: 999_999, truncated: 1 } }), env = newEnv({ FEED }), id = released(env, { call_at_source: "assumed" });
  await tick(env);
  assert.deepEqual(q(env, "SELECT event_id, kind, trust, source, url, title, body, full_chars, truncated, entity_ok FROM earnings_texts"), [{ event_id: id, kind: "transcript", trust: "third_party", source: "stockanalysis",
    url: PAGE, title: "Stock Analysis (data source: Quartr)", body: said, full_chars: 999_999, truncated: 1, entity_ok: 1 }]);
  assert.deepEqual([event(env, id).state, event(env, id).poll_next_at, FEED.of("transcript")[0].assumed], ["transcript_found", null, true]);
  await tick(env, T0 + 5 * MIN);
  assert.equal(FEED.log.length, 1);

  // The alarm's row: since the first such answer in a row; no answer leaves it, any other ends it.
  const F = feed({ transcript: { answer: "no_owner" } }), v = newEnv({ FEED: F });
  released(v);
  await tick(v);
  F.say.transcript = { answer: "stopped" };
  await tick(v, T0 + 5 * MIN);
  assert.deepEqual(state(v, "reader"), { why: "stopped", since: iso(T0), at: iso(T0 + 5 * MIN) });
  F.say.transcript = boom;
  await tick(v, T0 + 10 * MIN);
  assert.equal(state(v, "reader").at, iso(T0 + 5 * MIN));
  F.say.transcript = { answer: "wait" };
  await tick(v, T0 + 15 * MIN);
  assert.equal(state(v, "reader"), null);

  // A source robots.txt forbids is asked for again a day later, each time.
  F.say.transcript = { answer: "disallowed" };
  await tick(v, T0 + HOUR);
  const n = F.log.length;
  await tick(v, T0 + 20 * HOUR);
  assert.equal(F.log.length, n);
  await tick(v, T0 + 25 * HOUR + MIN);
  assert.deepEqual([F.log.length, watch(v)], [n + 1, { s: "disallowed", at: iso(T0 + 25 * HOUR + MIN) }]);
  await tick(v, T0 + 26 * HOUR);
  assert.equal(F.log.length, n + 1);
});

test("RF-2: the copy checks the page itself: the short name counts with the title, another ticker or call does not", async () => {
  const run = async (over, w = {}) => {
    const FEED = feed({ transcript: { ...READY, ...over } }), env = newEnv({ FEED }, { aliases_json: "[]", ...w }), id = released(env);
    await tick(env);
    const again = event(env, id);
    await tick(env, T0 + 20 * HOUR);
    return { s: again.state, why: again.poll_last_status?.split("#")[0], next: again.poll_next_at, asked: FEED.log.length };
  };
  const short = "Operator: Welcome. ".repeat(20) + "Pat Example: Testco sold more widgets than ever. ".repeat(200);
  assert.equal((await run({ text: short })).s, "transcript_found", "only the short name is said; the title carries the ticker");
  const day = iso(T0 + DAY);
  assert.deepEqual(await run({ title: head.title.replace("(TST)", "(TS9)") }), { s: "released", why: "header_mismatch", next: day, asked: 1 }, "a wrong ticker; asked again a day later");
  assert.equal((await run({ h1: "Earnings Call: Q2 2026" })).why, "header_mismatch");
  assert.equal((await run({ date: "2026-12-24" })).why, "header_mismatch");
  assert.equal((await run({ text: "Operator: Otherco sold more. ".repeat(300), title: "Otherco (TST) Q3 2026" })).why, "entity");
  // A home listing abroad: its exchange and ticker stand in the title.
  assert.equal((await run({ title: "Testco Corp. (TSX:TST) Q3 2026" }, { ticker: null, transcript_source: "stockanalysis:tsx/TST" })).s, "transcript_found");
});

test("RF-3: missing only on the last look or a real no_page; a busy reader never makes a call missing", async () => {
  const FEED = feed(), env = newEnv({ FEED }), id = released(env);
  for (let h = 0; h <= 60; h += 4) await tick(env, T0 + h * HOUR);
  assert.equal(event(env, id).state, "released", "60 hours of wait");
  FEED.say.transcript = boom;
  await tick(env, T0 + 64 * HOUR);
  assert.equal(event(env, id).state, "released", "a call over 48 hours old whose read failed still waits");
  FEED.say.transcript = READY;
  await tick(env, T0 + 65 * HOUR);
  assert.equal(event(env, id).state, "transcript_found");
  const late = released(env, { period_key: "FY2026Q2" });
  FEED.say.transcript = { answer: "paused" };
  await tick(env, Date.parse(CALL) + 14 * DAY - HOUR);
  assert.equal(event(env, late).state, "released");
  await tick(env, Date.parse(CALL) + 14 * DAY + HOUR);
  assert.equal(event(env, late).state, "transcript_missing", "its turn ends after 14 days");
  // Two events of a company the site does not have: asked once, both missing.
  const F = feed({ transcript: { answer: "no_page" } }), v = newEnv({ FEED: F }), two = [released(v), released(v, { period_key: "FY2026Q2" })];
  await tick(v);
  assert.deepEqual([F.log.length, ...two.map((x) => event(v, x).state)], [1, "transcript_missing", "transcript_missing"]);
  // Nobody asks for a company without a source: missing after 48 hours, as in the main Zenith.
  const n = newEnv({ FEED: feed() }, { transcript_source: null }), none = released(n, { poll_next_at: null });
  await tick(n, Date.parse(CALL) + 47 * HOUR);
  assert.equal(event(n, none).state, "released");
  await tick(n, Date.parse(CALL) + 49 * HOUR);
  assert.equal(event(n, none).state, "transcript_missing");
});

test("RF-4: coverage, then a listed call, then the oldest; a random wait before the first; no request of its own", async () => {
  const FEED = feed(), env = newEnv({ FEED }), f = stub();
  const aux = insertRow(env.DB, "earnings_watch", rows.watch({ pipeline: "aux", subject: "syn_aux", display_name: "Synthco Aux", ticker: "SYA", transcript_source: "stockanalysis:sya" }));
  const at = (h) => iso(Date.parse(CALL) - h * HOUR);
  released(env, { watch_id: aux, pipeline: "aux", period_key: "A-old", call_at: at(9) });
  released(env, { watch_id: aux, pipeline: "aux", period_key: "A-listed", call_at: at(1), poll_last_status: "entry_found" });
  released(env, { period_key: "C-new", call_at: at(1) });
  released(env, { period_key: "C-old", call_at: at(5) });
  released(env, { period_key: "C-listed", call_at: at(0), poll_last_status: "not_ready" });
  await tick(env, T0, { f, random: () => 0.5 });
  assert.deepEqual(FEED.of("transcript").map((a) => [a.period, a.priority]), [["C-listed", "coverage"], ["C-old", "coverage"], ["C-new", "coverage"], ["A-listed", "aux"], ["A-old", "aux"]]);
  assert.ok(FEED.log.every((l) => l[2] === T0 + 10_000), "one wait of 0 to 20 seconds a run, before the first question");
  assert.deepEqual([f.urls, q(env, "SELECT host FROM earnings_hosts"), state(env, "terms_next_at"), watch(env).s], [[], [], null, "unchecked"], "no robots.txt, probe or terms check");
  // Nothing due: nothing asked, no wait.
  const idle = newEnv({ FEED: feed() });
  let slept = 0;
  await tick(idle, T0, { sleep: async () => { slept++; }, random: () => 1 });
  assert.deepEqual([idle.FEED.log.length, slept], [0, 0]);
  // A question is not started with under 12 seconds left, and one that is not answered ends at 28 seconds.
  const slow = feed({ transcript: () => { advance(39_000); return { answer: "wait" }; } }), s = newEnv({ FEED: slow });
  const ids = [released(s), released(s, { period_key: "FY2026Q2" })];
  await tick(s);
  assert.deepEqual([slow.log.length, event(s, ids[1]).poll_next_at], [1, LOOK]);
});

test("RF-4: a question ends with the run at the latest", async () => {
  const FEED = feed({ transcript: () => new Promise(() => {}) }), env = newEnv({ FEED, EARNINGS_MS: "13000" }), id = released(env), from = Date.now();
  const r = await earningsTick(env, { now: T0, fetchImpl: stub(), random: () => 0 });
  assert.ok(Date.now() - from < 14_000 && !r.timeout);
  assert.equal(event(env, id).poll_next_at, LOOK);
});

test("RF-5: a release first seen days late keeps its own date; one older than 14 days makes no event; the main Zenith as before", async () => {
  const seen = Date.parse("2026-11-10T21:05:00.000Z");
  const run = async (published, first = REL, extra = { FEED: feed() }) => {
    const env = newEnv(extra), id = addItem(env.DB, { source_key: "tst_releases", title: "Testco Reports Third Quarter Fiscal 2026 Results", url: "https://testco.example.com/q3", published, nm_first_seen: first, ingested_at: first });
    await tick(env, Date.parse(first) + 5 * MIN, { f: stub({ "https://testco.example.com/q3": { body: releaseHtml({ call: "" }) } }) });
    const e = q(env, "SELECT release_at, call_at, call_at_source, poll_next_at, state FROM earnings_events")[0];
    assert.ok(id);
    return e ? [e.release_at, e.call_at, e.call_at_source, e.poll_next_at, e.state] : null;
  };
  const now = iso(seen + 10 * MIN);   // due at once, asked in that run, told to wait
  assert.deepEqual(await run(iso(seen - 4 * DAY)), [iso(seen - 4 * DAY), iso(seen - 4 * DAY + 30 * MIN), "assumed", now, "released"], "4 days late, with a time");
  assert.deepEqual(await run("2026-11-04T00:00:00.000Z"), ["2026-11-04T17:00:00.000Z", "2026-11-04T17:30:00.000Z", "assumed", now, "released"], "6 days late, a date alone: noon in New York");
  assert.equal(await run(iso(seen - 45 * DAY)), null);
  assert.deepEqual((await run(iso(seen - 20 * HOUR))).slice(0, 2), [REL, iso(seen + 30 * MIN)], "within a day: when it was first seen");
  assert.equal((await run(null))[0], REL);
  assert.deepEqual((await run(iso(seen - 4 * DAY), REL, { COPY_ID: undefined })).slice(0, 4), [REL, iso(seen + 30 * MIN), "assumed", iso(seen + HOUR)]);
  // The first look: the start down to the half hour, plus 90 minutes.
  assert.equal(firstLookAt("2026-11-10T21:47:00.000Z"), "2026-11-10T23:00:00.000Z");
  assert.equal((await run(iso(seen - HOUR)))[3], "2026-11-10T23:00:00.000Z");
  assert.equal(feedNextAt(CALL, Date.parse(CALL) + 15 * DAY), null);
  assert.equal(releasedAt("2026-07-01", iso(Date.parse("2026-07-03T12:00:00Z")), Date.parse("2026-07-03T12:05:00Z")), "2026-07-01T16:00:00.000Z", "noon in summer time");
  // The analyst sets a call time: the same schedule.
  const env = newEnv({ FEED: feed() }), id = released(env);
  const r = await (await earningsAction(env, { action: "set_call_time", event_id: id, call_at: "2026-11-11T13:40:00Z" }, { actor: "app", via: "token" }, { now: T0 })).json();
  assert.equal(r.poll_next_at, "2026-11-11T15:00:00.000Z");
});

test("RF-6: a pasted link: call pages only, a place for the page and each redirect, robots.txt each time, never the same address twice", async () => {
  const who = { actor: "app", via: "token" };
  const put = async (env, id, url) => { const r = await earningsAction(env, { action: "paste_url", event_id: id, url }, who, { now: T0 }); return [r.status, await r.json()]; };
  const answers = (env) => q(env, "SELECT value, url FROM earnings_actions WHERE action = 'paste_result' ORDER BY id");
  const start = async (say, routes, url = PAGE, w = {}, over = {}) => {
    const FEED = feed(say), env = newEnv({ FEED }, w), id = released(env, { poll_next_at: null, ...over }), f = stub(routes), [status] = await put(env, id, url);
    if (status === 200) await tick(env, T0, { f });
    return { FEED, env, id, f, status };
  };
  // The two forms of a call's page, the last slash added; nothing else of the site.
  let r = await start({}, { [PAGE]: { body: HTML } }, `https://www.stockanalysis.com/stocks/tst/transcripts/1003-q3-2026?ref=x`);
  assert.deepEqual([r.f.urls, answers(r.env), event(r.env, r.id).state], [[PAGE], [{ value: "stored", url: PAGE }], "transcript_found"]);
  assert.deepEqual(r.FEED.log.map(([n, a]) => [n, a]), [["slot", { priority: "coverage" }], ["done", { status: "ok", retryAfterMs: null }]], "nothing of the link is told");
  const abroad = `${SITE}/quote/tsx/TST/transcripts/7-q3-2026/`;
  assert.deepEqual((await start({}, {}, abroad)).f.urls, [abroad]);
  for (const bad of ["/pro/anything", "/stocks/tst/", "/stocks/tst/transcripts/", "/stocks/tst/transcripts/1003-q3-2026/x/", "/quote/tsx/TST/financials/"]) assert.equal((await start({}, {}, SITE + bad)).status, 400, bad);
  // Redirects: checked, a place each; one to anywhere else is refused with no request.
  const to = (location) => ({ status: 302, headers: { location } }), B = `${INDEX}1003-q3-2026-b/`, C = `${INDEX}1003-q3-2026-c/`;
  r = await start({}, { [PAGE]: to(B), [B]: to(C), [C]: { body: HTML } });
  assert.deepEqual([r.f.urls, r.FEED.of("slot").length, answers(r.env)[0].value, state(r.env, "paste_at:1")], [[PAGE, B, C], 3, "stored", null]);
  for (const away of ["/pro/anything", "https://other.example.com/x/", PAGE]) {
    r = await start({}, { [PAGE]: to(away) });
    assert.deepEqual([r.f.urls, answers(r.env)[0].value], [[PAGE], "refused"], away);
  }
  // One to an article of a source whose pages are never opened: no request, and its place is given back.
  NO_OPEN.sources.push("src_closed000000");
  try {
    const FEED = feed(), env = newEnv({ FEED }), id = released(env, { poll_next_at: null }), f = stub({ [PAGE]: to(`${B}?utm_source=mail`), [B]: { body: HTML } });
    addItem(env.DB, { source_key: "src_closed000000", url: B, title: "Testco call", nm_first_seen: REL, ingested_at: REL });
    await put(env, id, PAGE);
    await tick(env, T0, { f });
    assert.deepEqual([f.urls, answers(env)[0].value, FEED.of("done").map((d) => d.status)], [[PAGE], "headline_only", ["redirect", "not_sent"]]);
  } finally { NO_OPEN.sources.length = 0; }
  r = await start({ slot: { answer: "ok", robots: { status: "ok", text: "User-agent: *\nDisallow: /stocks/tst/\n" } } }, {});
  assert.deepEqual([r.f.urls, answers(r.env)[0].value, r.FEED.of("done")], [[], "robots_disallowed", [{ status: "not_sent", retryAfterMs: null }]]);

  // No place for the redirect: it goes on later from there, in as many runs as it takes.
  let n = 0;
  r = await start({ slot: () => (n++ % 2 ? { answer: "wait" } : { answer: "ok", robots: ROBOTS }) }, { [PAGE]: to(B), [B]: to(C), [C]: { body: HTML } });
  assert.deepEqual([r.f.urls, state(r.env, "paste_at:1"), answers(r.env)], [[PAGE], { url: B, hops: 1, asked: [PAGE] }, []]);
  await tick(r.env, T0 + 5 * MIN, { f: r.f });
  await tick(r.env, T0 + 10 * MIN, { f: r.f });
  assert.deepEqual([r.f.urls, answers(r.env)[0].value, state(r.env, "paste_at:1")], [[PAGE, B, C], "stored", null]);
  // A circle is seen also when a wait stands in it.
  n = 0;
  r = await start({ slot: () => (n++ % 2 ? { answer: "wait" } : { answer: "ok", robots: ROBOTS }) }, { [PAGE]: to(B), [B]: to(C), [C]: to(B) });
  await tick(r.env, T0 + 5 * MIN, { f: r.f });
  await tick(r.env, T0 + 10 * MIN, { f: r.f });
  assert.deepEqual([r.f.urls, answers(r.env)[0].value], [[PAGE, B, C], "refused"]);
  // Three redirects in all.
  const D = `${INDEX}1003-d/`, E = `${INDEX}1003-e/`;
  r = await start({}, { [PAGE]: to(B), [B]: to(C), [C]: to(D), [D]: to(E) });
  assert.deepEqual([r.f.urls, answers(r.env)[0].value], [[PAGE, B, C, D], "refused"]);

  // A 403 is the link's own answer and pauses nothing here; a 429 is told with its time.
  r = await start({}, { [PAGE]: { status: 403 } });
  assert.deepEqual([answers(r.env)[0].value, r.FEED.of("done"), q(r.env, "SELECT host FROM earnings_hosts"), state(r.env, "backoff:stockanalysis.com")], ["http_403", [{ status: "http_403", retryAfterMs: null }], [], null]);
  r = await start({}, { [PAGE]: { status: 429, headers: { "retry-after": "60" } } });
  assert.deepEqual([answers(r.env)[0].value, r.FEED.of("done")[0]], ["http_429", { status: "http_429", retryAfterMs: 60_000 }]);

  // No place at all, whatever the reason: it stays pending, and links to other sites go on.
  for (const slot of [{ answer: "wait" }, { answer: "paused" }, { answer: "no_owner" }, { answer: "stopped" }, null, boom, { copy: "a00", hold: true }]) {
    const FEED = feed({ slot }), env = newEnv({ FEED }), id = released(env, { poll_next_at: null }), other = "https://calls.example.com/tst";
    for (const u of [PAGE, B, C, other]) await put(env, id, u);
    const f = stub({ [other]: { body: `<main><p>${"Testco discussed its made-up widget orders for the third quarter of fiscal 2026. ".repeat(60)}</p></main>` } });
    await tick(env, T0, { f });
    assert.deepEqual([f.urls, answers(env)], [["https://calls.example.com/robots.txt", other], [{ value: "stored", url: other }]]);
    assert.equal(FEED.of("slot").length, 1, "one link of the site a run");
    assert.equal(state(env, "reader"), null);
  }
  // A copy with release-only cards reads no transcripts, so such a link is refused and not kept waiting.
  r = await start({}, { [PAGE]: { body: HTML } }, PAGE, { transcript_source: null });
  assert.deepEqual([r.f.urls, r.FEED.log, answers(r.env)[0].value], [[], [], "refused"]);
});

test("RF-7: sec.gov in a copy: the lease for one release at a time, never beside the minute's filings; the pause is not the request's time", async (t) => {
  t.after(() => bindSecGap({}));
  bindSecGap({ SEC_GAP_MS: "150" });
  const env = newEnv({ FEED: feed() }, { source_keys_json: '["edgar_tst"]' }), now = Date.parse(REL) + 10 * MIN, routes = {}, seen = [];
  for (const n of [1, 2]) {
    const s = filing(n);
    addItem(env.DB, { source_key: "edgar_tst", title: "Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: s.filingUrl, published: REL, nm_first_seen: REL, ingested_at: REL });
    routes[s.indexUrl] = { body: edgarIndexHtml(s, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" }, { type: "EX-99.1", description: "Press release", file: "ex991.htm" },
      { type: "EX-99.2", description: "Prepared remarks", file: "ex992.htm" }]) };
    routes[`${s.folder}ex991.htm`] = { body: releaseHtml() };
    routes[`${s.folder}ex992.htm`] = { body: remarksHtml() };
  }
  const inner = stub(routes), lease = () => q(env, "SELECT value FROM meta WHERE key = 'sec_refresh_until'")[0]?.value ?? null;
  // The minute run asks for the lease every 20 ms, as the readers of filings ask for theirs, and notes when it had it.
  let theirs = false, over = false, turns = 0;
  const f = async (url) => { assert.ok(!theirs, "never both at once"); seen.push(lease()); return inner(url); };
  const minute = (async () => {
    while (!over) {
      if (await takeSecLease(env.DB, iso(Date.now()))) {
        theirs = true; turns++;
        await new Promise((r) => setTimeout(r, 60));
        theirs = false;
        env.DB.db.prepare("DELETE FROM meta WHERE key = 'sec_refresh_until'").run();
        await new Promise((r) => setTimeout(r, 200));
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  })();
  const r = await earningsTick(env, { now, fetchImpl: f, random: () => 0 });
  over = true;
  await minute;
  assert.equal(r.release.attached, 2, JSON.stringify(r.release));
  assert.equal(seen.length, 6);
  assert.ok(seen.every(Boolean), "each request is made under the lease");
  assert.equal(new Set(seen).size, 2, "one lease a release");
  assert.ok(turns >= 2, "the minute run gets its turn between two releases");
  assert.equal(lease(), null, "given back");
});

test("RF-7: the pause before a request to sec.gov does not count toward that request's time, in any Zenith", async (t) => {
  const { fetchCapped } = await import("../worker/src/fetch-capped.js");
  t.after(() => bindSecGap({}));
  bindSecGap({ SEC_GAP_MS: "400" });
  const url = "https://www.sec.gov/Archives/edgar/data/1/x.htm", slow = async () => { await new Promise((r) => setTimeout(r, 150)); return new Response("ok"); };
  const both = await Promise.all([1, 2, 3].map(() => fetchCapped(url, { ua: "syn", timeoutMs: 300, fetchImpl: slow })));
  assert.deepEqual(both.map((x) => x.status), ["ok", "ok", "ok"], "the third waited 800 ms and still had its 300");
  assert.equal((await fetchCapped(url, { ua: "syn", timeoutMs: 100, fetchImpl: slow })).status, "error_timeout");
});

test("RF-8: the stage runs as long as the copy says; the lease of a site outlasts it", async () => {
  const until = async (EARNINGS_MS) => {
    const env = newEnv({ EARNINGS_MS, COPY_ID: undefined }), f = stub();
    insertRow(env.DB, "earnings_state", { key: "lease:stockanalysis.com", value: `${iso(T0 - 20_000)} other` });
    released(env);
    await tick(env, T0, { f });
    return f.urls.length;
  };
  assert.deepEqual([await until(undefined), await until("50000")], [1, 0], "a lease 20 seconds old: over after 15, not after 53");
});
