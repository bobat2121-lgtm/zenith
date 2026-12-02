// Earnings summaries: the transcript finder in the cron stage (worker/src/earnings-tick.js sub-stages probe,
// poll and terms; worker/src/earnings-poll.js; the robots cache and host caps of worker/src/earnings-net.js).
// Synthetic rows and pages only (watch TST, company "Testco", test/fixtures/earnings/); every fetch is a stub
// and nothing goes to the network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { insertRow, rows, roundTrips, addItem, filing, edgarIndexHtml, releaseHtml } from "./helpers/earnings-fixtures.js";
import { nextPollAt, planPoll, urlTag } from "../worker/src/earnings-poll.js";
import { fetchCapped, hostOpen, takeSlots, HOSTS, HOUR_RESERVE_SQL } from "../worker/src/earnings-net.js";
import { PAGE_UA } from "../worker/src/excerpt.js";

hookJsonImports();
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { earningsAdmin } = await import("../worker/src/earnings-admin.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const INDEX_HTML = fixture("tst-index.html");
const PAGE_HTML = fixture("tst-transcript.html");
const TERMS_HTML = fixture("sa-terms.html");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REL = "2026-11-10T21:05:00.000Z";   // 16:05 ET
const CALL = "2026-11-10T21:30:00.000Z";  // 16:30 ET
const T0 = Date.parse(CALL) + 31 * MIN;   // one minute after the first poll is due
const SA = "https://stockanalysis.com";
const ROBOTS = `${SA}/robots.txt`;
const INDEX = `${SA}/stocks/tst/transcripts/`;
const PAGE = `${SA}/stocks/tst/transcripts/1003-q3-2026/`;
const TERMS = `${SA}/terms-of-use/`;
const ROBOTS_OK = "User-agent: *\nDisallow: /e/\nDisallow: /p/\n";
const SA_ROUTES = { [ROBOTS]: { body: ROBOTS_OK }, [INDEX]: { body: INDEX_HTML }, [PAGE]: { body: PAGE_HTML }, [TERMS]: { body: TERMS_HTML } };

// detect mode, cursors set, terms not due, TST's source already probed (status ok) unless `over` says otherwise.
function newEnv({ watch = {}, termsNext = iso(T0 + 3 * DAY), ...extra } = {}) {
  const env = { DB: zenithDb(), EARNINGS: "detect", CONTACT_EMAIL: "ops@example.com", ...extra };
  insertRow(env.DB, "earnings_state", { key: "cursor_cov", value: "0" });
  insertRow(env.DB, "earnings_state", { key: "cursor_aux", value: "0" });
  if (termsNext) insertRow(env.DB, "earnings_state", { key: "terms_next_at", value: termsNext });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch({ transcript_status: "ok", ...watch }));
  return env;
}
function released(env, over = {}) {
  return insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, release_at: REL, release_src: "sec", call_at: CALL, call_at_source: "release",
    poll_next_at: iso(Date.parse(CALL) + 30 * MIN), ...over }));
}
function stub(routes = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), ua: init.headers?.["user-agent"], redirect: init.redirect });
    const r = typeof routes === "function" ? routes(String(url)) : routes[String(url)];
    if (!r) return new Response("not found", { status: 404 });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": "text/html; charset=utf-8", ...(r.headers || {}) } });
  };
  fn.calls = calls;
  fn.urls = () => calls.map((c) => c.url);
  return fn;
}
const tick = (env, fetchImpl, now = T0) => earningsTick(env, { now, fetchImpl });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const event = (env, id) => q(env, "SELECT * FROM earnings_events WHERE id = ?", id)[0];
const host = (env) => q(env, "SELECT * FROM earnings_hosts WHERE host = 'stockanalysis.com'")[0];
const watchRow = (env, id = env.tst) => q(env, "SELECT * FROM earnings_watch WHERE id = ?", id)[0];
const state = (env, key) => q(env, "SELECT value FROM earnings_state WHERE key = ?", key)[0]?.value;
const fresh = (env, over = {}) => insertRow(env.DB, "earnings_hosts", rows.host({ robots_status: "ok", robots_text: ROBOTS_OK, robots_at: iso(T0 - HOUR),
  hour_key: null, hour_count: 0, ...over }));

// --- schedule ---------------------------------------------------------------------------------------
test("EP-1: nextPollAt: the call + 30 min, then every 5 min to 6 h, every 30 min to 48 h, then none", () => {
  const call = Date.parse(CALL);
  const e = { call_at: CALL };
  assert.equal(nextPollAt(e, call - HOUR), iso(call + 30 * MIN), "before the start");
  assert.equal(nextPollAt(e, call + 29 * MIN), iso(call + 30 * MIN));
  assert.equal(nextPollAt(e, call + 30 * MIN), iso(call + 35 * MIN), "fast window");
  assert.equal(nextPollAt(e, call + 6 * HOUR - 1), iso(call + 6 * HOUR - 1 + 5 * MIN));
  assert.equal(nextPollAt(e, call + 6 * HOUR), iso(call + 6 * HOUR + 30 * MIN), "slow window");
  assert.equal(nextPollAt(e, call + 48 * HOUR - 1), iso(call + 48 * HOUR - 1 + 30 * MIN));
  assert.equal(nextPollAt(e, call + 48 * HOUR), null, "after 48 h");
  assert.equal(nextPollAt({ call_at: null }, call), null);
  assert.deepEqual(planPoll({ call_at: CALL }, { transcript_source: "stockanalysis:tst" }, T0), { kind: "index", url: INDEX });
  assert.deepEqual(planPoll({ call_at: CALL, transcript_candidate_url: PAGE }, { transcript_source: "stockanalysis:tst" }, T0), { kind: "page", url: PAGE });
  assert.deepEqual(planPoll({ call_at: CALL }, { transcript_source: "stockanalysis:tst" }, Date.parse(CALL) + 49 * HOUR), { kind: "missing" });
  assert.deepEqual(planPoll({ call_at: CALL }, { transcript_source: null }, T0), { kind: "skip", status: "no_source" });
});

test("ET-10: an idle tick with a probed source and terms not due still takes 6 round trips (hosts and terms cost nothing)", async () => {
  const env = newEnv();
  released(env, { poll_next_at: iso(T0 + HOUR) });
  const DB = roundTrips(env.DB);
  const f = stub(SA_ROUTES);
  const r = await tick({ ...env, DB }, f);
  assert.equal(DB.counter.count, 6, DB.counter.log.join("\n"));
  assert.equal(f.calls.length, 0);
  assert.equal(r.changed, false);
  assert.deepEqual(r.terms, { due: false, changed: false });
});

// --- polling ----------------------------------------------------------------------------------------
test("EP-2 / EP-6: one request per event per tick: the index, then the page; the transcript is stored once and ends polling", async () => {
  const env = newEnv();
  const id = released(env);
  const f = stub(SA_ROUTES);
  const r1 = await tick(env, f);
  assert.deepEqual(f.urls(), [ROBOTS, INDEX], "robots.txt once, then one request for the event");
  assert.equal(r1.poll.requests, 1);
  assert.equal(r1.changed, true);
  let e = event(env, id);
  assert.equal(e.state, "released");
  assert.equal(e.transcript_candidate_url, PAGE);
  assert.equal(e.poll_next_at, iso(T0), "the page is fetched on the next tick");
  assert.equal(e.poll_count, 1);
  assert.equal(e.poll_last_status, "entry_found");
  assert.ok(f.calls.every((c) => c.ua === PAGE_UA && c.redirect === "manual"));

  const t1 = T0 + 5 * MIN;
  await tick(env, f, t1);
  assert.deepEqual(f.urls().slice(2), [PAGE], "one request: the page");
  e = event(env, id);
  assert.equal(e.state, "transcript_found");
  assert.equal(e.transcript_seen_at, iso(t1));
  assert.equal(e.poll_next_at, null);
  assert.equal(e.poll_count, 2);
  assert.equal(e.poll_last_status, "found");
  const texts = q(env, "SELECT * FROM earnings_texts");
  assert.equal(texts.length, 1);
  const t = texts[0];
  assert.deepEqual([t.event_id, t.kind, t.trust, t.source, t.url, t.title, t.entity_ok, t.truncated], [id, "transcript", "third_party", "stockanalysis", PAGE,
    "Stock Analysis (data source: Quartr)", 1, 0]);
  assert.ok(t.body.startsWith("Operator: Good afternoon and welcome to the Testco third quarter 2026 earnings call."));
  assert.equal(t.chars, t.body.length);
  assert.equal(t.bytes, Buffer.byteLength(t.body));
  assert.equal(t.pipeline, null);

  // No more polls once found.
  await tick(env, f, t1 + 5 * MIN);
  assert.equal(f.calls.length, 3);
  // A second find of the same text (the event set back to released): no second row, the first seen time kept.
  env.DB.db.prepare("UPDATE earnings_events SET state = 'released', poll_next_at = ? WHERE id = ?").run(iso(t1 + 9 * MIN), id);
  await tick(env, f, t1 + 10 * MIN);
  assert.equal(f.calls.length, 4);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_texts")[0].n, 1, "same sha, stored once");
  assert.equal(event(env, id).transcript_seen_at, iso(t1));
  assert.equal(event(env, id).state, "transcript_found");
});

test("poll outcomes: no entry yet, a page not ready (kept), a page of another call (cleared), a page naming another company (cleared)", async () => {
  const env = newEnv();
  const id = released(env, { period_key: "FY2026Q4", period_label: null });
  const f = stub(SA_ROUTES);
  await tick(env, f);
  let e = event(env, id);
  assert.deepEqual([e.poll_last_status, e.transcript_candidate_url, e.poll_next_at], ["no_entry", null, iso(T0 + 5 * MIN)]);

  const cases = [
    ["not_ready", PAGE_HTML.replace(/<section aria-label="Full transcript">[\s\S]*<\/section>/, '<section aria-label="Full transcript"></section>'), PAGE],
    ["header_mismatch", PAGE_HTML.replace("Nov 10, 2026", "Aug 11, 2026"), null],
    ["entity", PAGE_HTML.replace(/Testco/g, "Otherco").replace("(TST)", "(TST) "), null],
  ];
  for (const [status, html, kept] of cases) {
    const env2 = newEnv();
    const id2 = released(env2, { transcript_candidate_url: PAGE });
    fresh(env2);
    const g = stub({ ...SA_ROUTES, [PAGE]: { body: html } });
    await tick(env2, g);
    assert.deepEqual(g.urls(), [PAGE], status);
    e = event(env2, id2);
    const tagged = kept ? status : `${status}#${urlTag(PAGE)}`;   // a rejected page is remembered by its URL tag
    assert.deepEqual([e.state, e.poll_last_status, e.transcript_candidate_url, e.poll_count], ["released", tagged, kept, 1], status);
    assert.equal(q(env2, "SELECT COUNT(*) n FROM earnings_texts")[0].n, 0, status);
  }
});

test("poll: a rejected page is not fetched again when the index lists the same URL; a new URL for the call is taken", async () => {
  for (const [status, html] of [["header_mismatch", PAGE_HTML.replace("Nov 10, 2026", "Aug 11, 2026")],
    ["entity", PAGE_HTML.replace(/Testco/g, "Otherco").replace("(TST)", "(TST) ")]]) {
    const env = newEnv();
    const id = released(env, { transcript_candidate_url: PAGE });
    fresh(env);
    const f = stub({ ...SA_ROUTES, [PAGE]: { body: html } });
    let now = T0;
    await tick(env, f, now);                                   // the page: rejected, cleared, tagged
    let e = event(env, id);
    assert.deepEqual([e.poll_last_status, e.transcript_candidate_url], [`${status}#${urlTag(PAGE)}`, null], status);
    for (let k = 0; k < 4; k++) {                              // the index still lists the same URL: no candidate, no page request
      now = Date.parse(event(env, id).poll_next_at) + 1000;
      const r = await tick(env, f, now);
      e = event(env, id);
      assert.deepEqual([e.poll_last_status, e.transcript_candidate_url, e.poll_next_at], [`entry_rejected#${urlTag(PAGE)}`, null, nextPollAt(e, now)], status);
      assert.equal(r.poll.statuses.entry_rejected, 1, status);
    }
    assert.deepEqual(f.urls(), [PAGE, INDEX, INDEX, INDEX, INDEX], status);
    const NEW = `${SA}/stocks/tst/transcripts/1004-q3-2026/`;  // the index now names another page for the call: taken
    const g = stub({ ...SA_ROUTES, [INDEX]: { body: INDEX_HTML.replaceAll("1003-q3-2026", "1004-q3-2026") } });
    now = Date.parse(event(env, id).poll_next_at) + 1000;
    await tick(env, g, now);
    e = event(env, id);
    assert.deepEqual([e.poll_last_status, e.transcript_candidate_url, e.poll_next_at], ["entry_found", NEW, iso(now)], status);
  }
});

test("poll: no time left to read robots.txt: no request, no write, the events stay due", async () => {
  const env = newEnv();
  const id = released(env);
  const before = event(env, id);
  const f = stub(SA_ROUTES);
  const r = await earningsTick(env, { now: T0, fetchImpl: f, deadlineMs: 5000 });
  assert.equal(f.calls.length, 0);
  assert.equal(r.poll.waiting, 1);
  assert.deepEqual(r.poll.statuses, {});
  const e = event(env, id);
  assert.deepEqual([e.poll_next_at, e.poll_last_status, e.poll_count, e.updated_at], [before.poll_next_at, before.poll_last_status, before.poll_count, before.updated_at]);
});

test("EP-5: 48 h after the call the event is transcript_missing with no request", async () => {
  const env = newEnv();
  const id = released(env, { poll_next_at: iso(Date.parse(CALL) + 47 * HOUR) });
  const f = stub(SA_ROUTES);
  const r = await tick(env, f, Date.parse(CALL) + 48 * HOUR + MIN);
  assert.equal(f.calls.length, 0);
  assert.equal(r.poll.missing, 1);
  const e = event(env, id);
  assert.deepEqual([e.state, e.poll_next_at, e.poll_last_status], ["transcript_missing", null, "missing"]);
});

// --- robots -----------------------------------------------------------------------------------------
test("ER-1: robots.txt is read once per host per 24 h", async () => {
  const env = newEnv();
  released(env);
  const f = stub(SA_ROUTES);
  await tick(env, f);
  await tick(env, f, T0 + 5 * MIN);
  assert.deepEqual(f.urls(), [ROBOTS, INDEX, PAGE]);
  const h = host(env);
  assert.deepEqual([h.robots_status, h.robots_text, h.robots_at], ["ok", ROBOTS_OK, iso(T0)]);
  // A day later the next request reads robots.txt again first.
  released(env, { period_key: "R2026-11-11", release_at: iso(T0 + DAY - HOUR), call_at: iso(T0 + DAY - HOUR), poll_next_at: iso(T0 + DAY) });
  await tick(env, f, T0 + DAY + MIN);
  assert.deepEqual(f.urls().slice(3), [ROBOTS, INDEX]);
  assert.equal(host(env).robots_at, iso(T0 + DAY + MIN));
  // A 404 robots.txt allows everything (stored empty).
  const env2 = newEnv();
  released(env2);
  const g = stub({ ...SA_ROUTES, [ROBOTS]: { status: 404 } });
  await tick(env2, g);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX]);
  assert.deepEqual([host(env2).robots_status, host(env2).robots_text], ["http_404", ""]);
});

test("ER-2: a Disallow on the transcript path: no transcript request, the watch is disallowed until a robots refresh allows it", async () => {
  const env = newEnv();
  const id = released(env);
  const f = stub({ ...SA_ROUTES, [ROBOTS]: { body: "User-agent: *\nDisallow: /stocks/\n" } });
  await tick(env, f);
  assert.deepEqual(f.urls(), [ROBOTS]);
  assert.equal(watchRow(env).transcript_status, "disallowed");
  const e = event(env, id);
  assert.deepEqual([e.poll_last_status, e.poll_next_at, e.poll_count], ["robots_disallowed", iso(T0 + 5 * MIN), 0]);
  // No further polls for the watch.
  await tick(env, f, T0 + 10 * MIN);
  assert.equal(f.calls.length, 1);
  // After the day, the robots refresh allows the path again: the probe re-checks the source and polling resumes.
  const later = T0 + DAY + 10 * MIN;
  env.DB.db.prepare("UPDATE earnings_events SET poll_next_at = ? WHERE id = ?").run(iso(later - MIN), id);
  const g = stub(SA_ROUTES);
  await tick(env, g, later);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX, INDEX], "robots refresh, the probe's index read, the event's index read");
  assert.equal(watchRow(env).transcript_status, "ok");
  assert.equal(event(env, id).transcript_candidate_url, PAGE);
  // The agent group of zenith-core is the one obeyed.
  const env3 = newEnv();
  released(env3);
  const h = stub({ ...SA_ROUTES, [ROBOTS]: { body: "User-agent: zenith-core\nDisallow: /stocks/\n\nUser-agent: *\nAllow: /\n" } });
  await tick(env3, h);
  assert.deepEqual(h.urls(), [ROBOTS]);
  assert.equal(watchRow(env3).transcript_status, "disallowed");
});

test("ER-3: an unreadable robots.txt (500) pauses the host for an hour; nothing else is requested", async () => {
  const env = newEnv();
  const id = released(env);
  const f = stub({ ...SA_ROUTES, [ROBOTS]: { status: 500 } });
  await tick(env, f);
  assert.deepEqual(f.urls(), [ROBOTS]);
  const h = host(env);
  assert.deepEqual([h.robots_status, h.paused_until, h.pause_reason, h.robots_at], ["http_500", iso(T0 + HOUR), "robots_unreadable", null]);
  assert.deepEqual([event(env, id).poll_last_status, event(env, id).poll_next_at], ["robots_unreadable", iso(T0 + 5 * MIN)]);
  await tick(env, f, T0 + 30 * MIN);
  assert.equal(f.calls.length, 1, "paused: no request");
  assert.equal(event(env, id).poll_last_status, "host_paused");
  // After the hour robots.txt is read again.
  const g = stub(SA_ROUTES);
  await tick(env, g, T0 + HOUR + MIN);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX]);
});

test("ER-4: a denylisted host is refused before any statement or request; fetchCapped refuses it for automatic callers", async () => {
  const seen = [];
  const db = { prepare: (s) => { seen.push(s); throw new Error("no statement"); }, batch: () => { seen.push("batch"); throw new Error("no batch"); } };
  const f = stub(() => ({ body: "x" }));
  const ctx = { now: T0, at: iso(T0), left: () => 12_000, fetchImpl: f, budget: {}, hosts: new Map() };
  for (const h of ["fool.com", "www.fool.com", "transcripts.seekingalpha.com", "www.roic.ai", "uk.investing.com"]) {
    assert.deepEqual(await hostOpen({ DB: db }, ctx, h, HOSTS["stockanalysis.com"]), { refused: "denylisted" }, h);
  }
  assert.deepEqual(seen, []);
  const r = await fetchCapped("https://a.fool.com/earnings/call-transcripts/tst", { fetchImpl: f });
  assert.deepEqual([r.status, r.reason], ["refused", "denylisted"]);
  // A redirect into a denylisted host is refused at that hop.
  const hop = stub({ [PAGE]: { status: 302, headers: { location: "https://www.fool.com/x" } } });
  const h = await fetchCapped(PAGE, { fetchImpl: hop });
  assert.deepEqual([h.status, h.reason], ["refused", "denylisted"]);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(hop.urls(), [PAGE]);
  // A transcript source can only name Stock Analysis: anything else is no source and no request.
  assert.deepEqual(planPoll({ call_at: CALL }, { transcript_source: "fool:tst" }, T0), { kind: "skip", status: "no_source" });
});

test("ER-5: a redirect off the host is refused without requesting the target", async () => {
  const env = newEnv();
  const id = released(env);
  fresh(env);
  const f = stub({ ...SA_ROUTES, [INDEX]: { status: 302, headers: { location: "https://mirror.example.net/stocks/tst/transcripts/" } } });
  await tick(env, f);
  assert.deepEqual(f.urls(), [INDEX]);
  assert.equal(event(env, id).poll_last_status, "refused_host_not_allowed");
  const g = stub({ ...SA_ROUTES, [INDEX]: { status: 301, headers: { location: "https://www.stockanalysis.com/stocks/tst/transcripts/" } } });
  const env2 = newEnv();
  released(env2);
  fresh(env2);
  await tick(env2, g);
  assert.deepEqual(g.urls(), [INDEX], "not even a subdomain");
});

test("ER-6: the user agent is PAGE_UA for stockanalysis.com and the SEC agent for sec.gov (release and first poll in one tick)", async () => {
  const env = newEnv({ watch: { source_keys_json: JSON.stringify(["tst", "edgar_tst"]) } });
  const f1 = filing(61);
  addItem(env.DB, { source_key: "edgar_tst", title: "Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: f1.filingUrl, nm_first_seen: REL, ingested_at: REL });
  const f = stub({ ...SA_ROUTES, [f1.indexUrl]: { body: edgarIndexHtml(f1, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" },
    { type: "EX-99.1", description: "Press release", file: "ex991.htm" }]) }, [`${f1.folder}ex991.htm`]: { body: releaseHtml() } });
  const r = await tick(env, f);
  assert.equal(r.release.attached, 1);
  assert.deepEqual(f.urls(), [f1.indexUrl, `${f1.folder}ex991.htm`, ROBOTS, INDEX]);
  for (const c of f.calls) {
    if (c.url.startsWith(SA)) assert.equal(c.ua, PAGE_UA, c.url);
    else assert.equal(c.ua, "zenith-core ops@example.com", c.url);
  }
  assert.ok(f.calls.filter((c) => c.url.startsWith(SA)).every((c) => !c.ua.includes("@")), "no contact details to the transcript host");
});

// --- caps and pauses --------------------------------------------------------------------------------
test("EP-3: at most 8 requests a tick (shared by probe and poll), at most 150 an hour (reserved before fetching)", async () => {
  const env = newEnv();
  fresh(env);
  insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", ticker: "TS2", display_name: "Testco Two Inc.", transcript_source: "stockanalysis:ts2" }));
  insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS3", ticker: "TS3", display_name: "Testco Three Inc.", transcript_source: "stockanalysis:ts3" }));
  const ids = Array.from({ length: 9 }, (_, i) => released(env, { period_key: `R2026-11-${String(10 + i).padStart(2, "0")}` }));
  const f = stub(SA_ROUTES);
  const r = await tick(env, f);
  assert.equal(r.probe.requests, 2, "two probes");
  assert.equal(r.poll.due, 8, "eight events a tick");
  assert.equal(r.poll.requests, 6, "the rest of the tick's 8");
  assert.equal(f.calls.length, 8);
  assert.equal(r.poll.statuses.tick_cap, 2);
  assert.equal(host(env).hour_count, 8);
  assert.equal(event(env, ids[8]).poll_count, 0, "the ninth waits for a later tick");

  // Hourly cap: 146 used this hour; 8 due -> the first wave of 4 is reserved (150), the second gets nothing.
  const env2 = newEnv();
  fresh(env2, { hour_key: iso(T0).slice(0, 13), hour_count: 146 });
  for (let i = 0; i < 8; i++) released(env2, { period_key: `R2026-11-${String(10 + i).padStart(2, "0")}` });
  const g = stub(SA_ROUTES);
  const r2 = await tick(env2, g);
  assert.equal(g.calls.length, 4);
  assert.equal(r2.poll.statuses.hour_cap, 4);
  assert.equal(host(env2).hour_count, 150);
  // The count rolls with the hour.
  const r3 = await tick(env2, g, T0 + HOUR);
  assert.ok(r3.poll.requests >= 4);
  assert.equal(host(env2).hour_key, iso(T0 + HOUR).slice(0, 13));
  assert.equal(host(env2).hour_count, r3.poll.requests);
});

test("EP-3: two isolates reserving 4 slots each at 146 this hour: one gets 4, the other none, never above 150", async () => {
  const env = newEnv();
  fresh(env, { hour_key: iso(T0).slice(0, 13), hour_count: 146 });
  const sql = [];
  const DB = { prepare: (s) => { sql.push(s); return env.DB.prepare(s); }, batch: (s) => env.DB.batch(s) };
  const policy = HOSTS["stockanalysis.com"];
  const ctx = () => ({ now: T0, at: iso(T0), left: () => 12_000, budget: { "stockanalysis.com": 8 } });
  const [a, b] = await Promise.all([takeSlots({ DB }, ctx(), "stockanalysis.com", policy, 4), takeSlots({ DB }, ctx(), "stockanalysis.com", policy, 4)]);
  assert.deepEqual([a.granted, b.granted].sort(), [0, 4]);
  assert.equal([a, b].find((x) => !x.granted).reason, "hour_cap");
  assert.equal(host(env).hour_count, 150);
  assert.ok(sql.every((s) => s === HOUR_RESERVE_SQL), "one conditional UPDATE per try, no read-modify-write");
  assert.equal(sql.length, 3, "4, then 4, then the loser's single retry with 1");
  const c = await takeSlots({ DB }, ctx(), "stockanalysis.com", policy, 1);
  assert.equal(c.granted, 0);
  assert.equal(host(env).hour_count, 150);
});

test("EP-4: 403 or 429 pauses the host 6 h and the rest are skipped; three 5xx/timeouts in a row pause it 1 h", async () => {
  for (const code of [403, 429]) {
    const env = newEnv();
    fresh(env);
    const ids = Array.from({ length: 6 }, (_, i) => released(env, { period_key: `R2026-11-${String(10 + i).padStart(2, "0")}` }));
    const f = stub({ ...SA_ROUTES, [INDEX]: { status: code } });
    const r = await tick(env, f);
    assert.equal(f.calls.length, 4, "the first wave was already under way");
    assert.equal(r.poll.statuses.host_paused, 2);
    const h = host(env);
    assert.deepEqual([h.paused_until, h.pause_reason], [iso(T0 + 6 * HOUR), `http_${code}`]);
    assert.deepEqual(ids.map((id) => event(env, id).poll_last_status), [...Array(4).fill(`http_${code}`), "host_paused", "host_paused"]);
    assert.ok(ids.every((id) => event(env, id).poll_next_at === iso(T0 + 5 * MIN)));
    await tick(env, f, T0 + 5 * MIN);
    assert.equal(f.calls.length, 4, "paused: no request");
  }
  // Error streak across ticks: one event, 500 each tick.
  const env = newEnv();
  fresh(env);
  const id = released(env);
  const f = stub({ ...SA_ROUTES, [INDEX]: { status: 503 } });
  let now = T0;
  for (const n of ["1", "2"]) { await tick(env, f, now); assert.equal(state(env, "sa_fail_streak"), n); now += 5 * MIN; }
  assert.equal(host(env).paused_until, null);
  await tick(env, f, now);
  assert.deepEqual([host(env).paused_until, host(env).pause_reason], [iso(now + HOUR), "errors"]);
  assert.equal(state(env, "sa_fail_streak"), "0");
  assert.equal(event(env, id).poll_last_status, "http_503");
  await tick(env, f, now + 5 * MIN);
  assert.equal(f.calls.length, 3);
  // A good answer resets the streak.
  const env2 = newEnv();
  fresh(env2);
  released(env2);
  let calls = 0;
  const flaky = stub(() => (++calls === 2 ? { body: INDEX_HTML.replace(/Earnings Call: Q3 2026/g, "Earnings Call: Q9") } : { status: 500 }));
  for (let k = 0; k < 4; k++) await tick(env2, flaky, T0 + k * 5 * MIN);
  assert.equal(host(env2).paused_until, null, "500, 200, 500, 500: never three in a row");
  assert.equal(state(env2, "sa_fail_streak"), "2");
});

// --- probe ------------------------------------------------------------------------------------------
test("probe: an unchecked source is checked with one index request (ok, not_found, error, disallowed); errors are retried a day later", async () => {
  const cases = [["ok", { body: INDEX_HTML }], ["not_found", { status: 404 }], ["error", { status: 500 }]];
  for (const [status, answer] of cases) {
    const env = newEnv({ watch: { transcript_status: "unchecked" } });
    fresh(env);
    const f = stub({ [INDEX]: answer });
    const r = await tick(env, f);
    assert.deepEqual(f.urls(), [INDEX], status);
    assert.equal(r.probe[status], 1);
    assert.deepEqual([watchRow(env).transcript_status, watchRow(env).transcript_checked_at], [status, iso(T0)]);
    await tick(env, f, T0 + 5 * MIN);
    assert.equal(f.calls.length, 1, `${status}: not probed again within the day`);
    await tick(env, f, T0 + DAY + MIN);
    assert.equal(f.urls().filter((u) => u === INDEX).length, status === "error" ? 2 : 1, `${status}: a day later`);
  }
  const env = newEnv({ watch: { transcript_status: "unchecked" } });
  fresh(env, { robots_text: "User-agent: *\nDisallow: /stocks/" });
  const f = stub(SA_ROUTES);
  await tick(env, f);
  assert.equal(f.calls.length, 0);
  assert.equal(watchRow(env).transcript_status, "disallowed");
  // not_found is never re-probed by the stage; the admin watch_probe action resets it.
  const env2 = newEnv({ watch: { transcript_status: "not_found", transcript_checked_at: iso(T0 - 9 * DAY) } });
  const g = stub(SA_ROUTES);
  await tick(env2, g);
  assert.equal(g.calls.length, 0);
  const res = await earningsAdmin(env2, { action: "watch_probe" });
  assert.deepEqual(await res.json(), { reset: 1 });
  await tick(env2, g, T0 + MIN);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX]);
  assert.equal(watchRow(env2).transcript_status, "ok");
});

test("poll: an index 404 marks the source not_found and the event keeps its 48 h clock", async () => {
  const env = newEnv();
  fresh(env);
  const id = released(env);
  const f = stub({ [INDEX]: { status: 404 } });
  await tick(env, f);
  assert.equal(watchRow(env).transcript_status, "not_found");
  const e = event(env, id);
  assert.deepEqual([e.state, e.poll_last_status, e.poll_next_at], ["released", "http_404", iso(T0 + 5 * MIN)]);
  await tick(env, f, T0 + 10 * MIN);
  assert.equal(f.calls.length, 1, "no more polls of a missing source");
});

// --- terms ------------------------------------------------------------------------------------------
test("EP-7: the terms page is hashed weekly; a change pauses the host until host_resume", async () => {
  const env = newEnv({ termsNext: null });
  const f = stub(SA_ROUTES);
  const r = await tick(env, f);
  assert.deepEqual(f.urls(), [ROBOTS, TERMS]);
  assert.equal(r.terms.status, "first");
  let h = host(env);
  assert.match(h.terms_sha, /^[0-9a-f]{64}$/);
  assert.deepEqual([h.terms_at, h.paused_until, h.terms_changed_at], [iso(T0), null, null]);
  assert.equal(state(env, "terms_next_at"), iso(T0 + 7 * DAY));
  const sha = h.terms_sha;
  // Within the week: not fetched again.
  await tick(env, f, T0 + DAY);
  assert.equal(f.calls.length, 2);
  // A week on, a change outside <main> only: the same hash.
  const g = stub({ ...SA_ROUTES, [TERMS]: { body: TERMS_HTML.replace("build 1", "build 2") } });
  const r2 = await tick(env, g, T0 + 7 * DAY + MIN);
  assert.equal(r2.terms.status, "same");
  assert.equal(host(env).terms_sha, sha);
  assert.equal(host(env).paused_until, null);
  // Another week, the terms text changed: paused until an admin resumes.
  const at = T0 + 14 * DAY + 2 * MIN;
  const changed = stub({ ...SA_ROUTES, [TERMS]: { body: TERMS_HTML.replace("only for tests.", "only for tests, and now differ.") } });
  const r3 = await tick(env, changed, at);
  assert.equal(r3.terms.status, "terms_changed");
  h = host(env);
  assert.notEqual(h.terms_sha, sha);
  assert.deepEqual([h.paused_until, h.pause_reason, h.terms_changed_at], ["9999-12-31T00:00:00Z", "terms_changed", iso(at)]);
  // Paused: no poll request.
  const id = released(env, { release_at: iso(at - HOUR), call_at: iso(at - 40 * MIN), poll_next_at: iso(at - MIN) });
  const p = stub(SA_ROUTES);
  await tick(env, p, at + MIN);
  assert.equal(p.calls.length, 0);
  assert.equal(event(env, id).poll_last_status, "host_paused");
  const res = await earningsAdmin(env, { action: "host_resume", host: "stockanalysis.com" });
  assert.equal(res.status, 200);
  assert.deepEqual([host(env).paused_until, host(env).pause_reason], [null, null]);
  await tick(env, p, at + 10 * MIN);
  assert.ok(p.urls().includes(INDEX), "polling resumes");
});

test("terms: not watched while no enabled watch uses a transcript source; a failed fetch is retried in an hour", async () => {
  const env = newEnv({ termsNext: null, watch: { transcript_source: null } });
  const f = stub(SA_ROUTES);
  const r = await tick(env, f);
  assert.equal(f.calls.length, 0);
  assert.equal(r.terms.due, false);
  const env2 = newEnv({ termsNext: null });
  fresh(env2);
  const g = stub({ [TERMS]: { status: 500 } });
  const r2 = await tick(env2, g);
  assert.equal(r2.terms.status, "http_500");
  assert.equal(state(env2, "terms_next_at"), iso(T0 + HOUR));
  assert.equal(host(env2).terms_sha, null);
});

// --- isolation --------------------------------------------------------------------------------------
test("EP-8: a stored transcript never reaches doc_texts; the stage writes only earnings tables; dry ticks fetch nothing", async () => {
  const env = newEnv({ termsNext: null });
  released(env);
  const tables = q(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'earnings_%'").map((r) => r.name);
  const snap = () => Object.fromEntries(tables.map((t) => [t, JSON.stringify(q(env, `SELECT * FROM "${t}"`))]));
  const before = snap();
  const f = stub(SA_ROUTES);
  await tick(env, f);
  await tick(env, f, T0 + 5 * MIN);
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_texts WHERE kind = 'transcript'")[0].n, 1);
  assert.equal(q(env, "SELECT COUNT(*) n FROM doc_texts")[0].n, 0);
  assert.deepEqual(snap(), before, "nothing outside earnings_* changed");
  const env2 = newEnv({ termsNext: null, watch: { transcript_status: "unchecked" } });
  released(env2);
  const g = stub(SA_ROUTES);
  const r = await earningsTick(env2, { now: T0, fetchImpl: g, dry: true });
  assert.equal(g.calls.length, 0);
  assert.equal(r.probe.due, 1);
  assert.equal(r.poll.due, 1);
  assert.equal(r.terms.due, true);
  assert.equal(q(env2, "SELECT COUNT(*) n FROM earnings_hosts")[0].n, 0);
});
