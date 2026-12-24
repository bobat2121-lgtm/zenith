// Earnings summaries: the transcript finder in the cron stage (worker/src/earnings-tick.js sub-stages probe,
// poll and terms; worker/src/earnings-poll.js; the robots cache, host lease, caps, pacing and backoff of
// worker/src/earnings-net.js). Synthetic rows and pages only (watch TST, company "Testco", test/fixtures/earnings/);
// every fetch is a stub and nothing goes to the network. Ticks run on a virtual clock (test/helpers/earnings-clock.js):
// the 3 s wait between two requests moves it forward instead of sleeping.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { insertRow, rows, roundTrips, addItem, filing, edgarIndexHtml, releaseHtml } from "./helpers/earnings-fixtures.js";
import { virtualTick, virtualSleep, onVirtualClock, advance } from "./helpers/earnings-clock.js";
import { nextPollAt, planPoll, urlTag } from "../worker/src/earnings-poll.js";
import { fetchCapped, hostOpen, takeSlots, HOSTS, retryAfterMs, blockPause, backoffNow, BLOCK_STEPS_MS } from "../worker/src/earnings-net.js";
import { PAGE_UA } from "../worker/src/excerpt.js";

hookJsonImports();
const { earningsTick, EARNINGS_MS } = await import("../worker/src/earnings-tick.js");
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
// A tick on the virtual clock started at `now` (opts.sleep replaces its wait, opts.deadlineMs its time).
const tick = (env, fetchImpl, now = T0, opts = {}) => virtualTick(earningsTick, env, { now, fetchImpl, ...opts });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const event = (env, id) => q(env, "SELECT * FROM earnings_events WHERE id = ?", id)[0];
const host = (env) => q(env, "SELECT * FROM earnings_hosts WHERE host = 'stockanalysis.com'")[0];
const watchRow = (env, id = env.tst) => q(env, "SELECT * FROM earnings_watch WHERE id = ?", id)[0];
const state = (env, key) => q(env, "SELECT value FROM earnings_state WHERE key = ?", key)[0]?.value;
const fresh = (env, over = {}) => insertRow(env.DB, "earnings_hosts", rows.host({ robots_status: "ok", robots_text: ROBOTS_OK, robots_at: iso(T0 - HOUR),
  hour_key: null, hour_count: 0, ...over }));
const backoff = (env) => { const v = state(env, "backoff:stockanalysis.com"); return v == null ? null : JSON.parse(v); };
const LEASE = "lease:stockanalysis.com";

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

test("ET-10: an idle tick with a probed source and terms not due still takes 7 round trips (hosts and terms cost nothing)", async () => {
  const env = newEnv();
  released(env, { poll_next_at: iso(T0 + HOUR) });
  const DB = roundTrips(env.DB);
  const f = stub(SA_ROUTES);
  const r = await tick({ ...env, DB }, f);
  assert.equal(DB.counter.count, 7, DB.counter.log.join("\n"));
  assert.equal(f.calls.length, 0);
  assert.equal(r.changed, false);
  assert.deepEqual(r.terms, { due: false, changed: false });
});

// --- polling ----------------------------------------------------------------------------------------
test("EP-2 / EP-6: robots.txt is the first tick's one request; then the index and, 3 s later on the page slot, the page it names; the transcript is stored once and ends polling", async () => {
  const env = newEnv();
  const id = released(env);
  const before = event(env, id);
  const f = stub(SA_ROUTES);
  const r0 = await tick(env, f);
  assert.deepEqual(f.urls(), [ROBOTS], "robots.txt is the tick's one request");
  assert.deepEqual([r0.poll.requests, r0.poll.waiting, r0.poll.refused], [0, 1, "tick_cap"]);
  assert.deepEqual(event(env, id), before, "still due, not written");

  const t1 = T0 + 5 * MIN;
  const r1 = await tick(env, f, t1);
  assert.deepEqual(f.urls().slice(1), [INDEX, PAGE], "the index, then the page its entry names");
  assert.deepEqual([r1.poll.requests, r1.poll.entries, r1.poll.found], [2, 1, 1]);
  assert.equal(r1.changed, true);
  assert.ok(f.calls.every((c) => c.ua === PAGE_UA && c.redirect === "manual"));
  let e = event(env, id);
  assert.equal(e.state, "transcript_found");
  assert.equal(e.transcript_seen_at, iso(t1));
  assert.equal(e.transcript_candidate_url, PAGE);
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
  fresh(env);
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
    // The index now names another page for the call: taken, and fetched 3 s later (not ready yet: kept).
    const NEW = `${SA}/stocks/tst/transcripts/1004-q3-2026/`;
    const notReady = PAGE_HTML.replace(/<section aria-label="Full transcript">[\s\S]*<\/section>/, '<section aria-label="Full transcript"></section>');
    const g = stub({ ...SA_ROUTES, [INDEX]: { body: INDEX_HTML.replaceAll("1003-q3-2026", "1004-q3-2026") }, [NEW]: { body: notReady } });
    now = Date.parse(event(env, id).poll_next_at) + 1000;
    await tick(env, g, now);
    assert.deepEqual(g.urls(), [INDEX, NEW], status);
    e = event(env, id);
    assert.deepEqual([e.poll_last_status, e.transcript_candidate_url, e.poll_next_at], ["not_ready", NEW, nextPollAt(e, now)], status);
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
  // A day later the next request reads robots.txt again first (the tick's one request); the poll follows next tick.
  released(env, { period_key: "R2026-11-11", release_at: iso(T0 + DAY - HOUR), call_at: iso(T0 + DAY - HOUR), poll_next_at: iso(T0 + DAY) });
  await tick(env, f, T0 + DAY + MIN);
  assert.deepEqual(f.urls().slice(3), [ROBOTS]);
  assert.equal(host(env).robots_at, iso(T0 + DAY + MIN));
  await tick(env, f, T0 + DAY + 6 * MIN);
  assert.deepEqual(f.urls().slice(4), [INDEX]);
  // A 404 robots.txt allows everything (stored empty).
  const env2 = newEnv();
  released(env2);
  const g = stub({ ...SA_ROUTES, [ROBOTS]: { status: 404 } });
  await tick(env2, g);
  await tick(env2, g, T0 + 5 * MIN);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX, PAGE]);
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
  // After the day, the robots refresh allows the path again: the probe re-checks the source on the next tick (no poll is
  // due while the watch is disallowed) and polling resumes on the tick after.
  const later = T0 + DAY + 10 * MIN;
  env.DB.db.prepare("UPDATE earnings_events SET poll_next_at = ? WHERE id = ?").run(iso(later - MIN), id);
  const g = stub(SA_ROUTES);
  await tick(env, g, later);
  assert.deepEqual(g.urls(), [ROBOTS], "the robots refresh");
  await tick(env, g, later + 5 * MIN);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX], "the probe's index read");
  assert.equal(watchRow(env).transcript_status, "ok");
  await tick(env, g, later + 10 * MIN);
  assert.deepEqual(g.urls().slice(2), [INDEX, PAGE], "the event's index read and its page");
  assert.equal(event(env, id).transcript_candidate_url, PAGE);
  // An index entry naming a page on a path robots.txt disallows: no request to it, in that tick or the next.
  const env2 = newEnv();
  fresh(env2, { robots_text: "User-agent: *\nDisallow: /stocks/tst/transcripts/1003" });
  const id2 = released(env2);
  const g2 = stub(SA_ROUTES);
  await tick(env2, g2);
  assert.deepEqual(g2.urls(), [INDEX]);
  assert.deepEqual([event(env2, id2).poll_last_status, event(env2, id2).transcript_candidate_url], ["entry_found", PAGE]);
  await tick(env2, g2, T0 + 5 * MIN);
  assert.deepEqual(g2.urls(), [INDEX]);
  assert.deepEqual([event(env2, id2).poll_last_status, watchRow(env2).transcript_status], ["robots_disallowed", "disallowed"]);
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
  // After the hour robots.txt is read again, as the one request of the first tick after the pause; the readable answer
  // ends the probation and the next tick polls.
  const g = stub(SA_ROUTES);
  const r = await tick(env, g, T0 + HOUR + MIN);
  assert.deepEqual(g.urls(), [ROBOTS]);
  assert.deepEqual([r.poll.requests, r.poll.refused], [0, "tick_cap"]);
  assert.deepEqual([host(env).robots_status, host(env).pause_reason], ["ok", null]);
  await tick(env, g, T0 + HOUR + 6 * MIN);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX, PAGE]);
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
  fresh(env);
  const f1 = filing(61);
  addItem(env.DB, { source_key: "edgar_tst", title: "Testco Corp.: 8-K [Items 2.02, 9.01] filed 2026-11-10", url: f1.filingUrl, nm_first_seen: REL, ingested_at: REL });
  const f = stub({ ...SA_ROUTES, [f1.indexUrl]: { body: edgarIndexHtml(f1, [{ type: "8-K", description: "Current report", file: "tst-8k.htm" },
    { type: "EX-99.1", description: "Press release", file: "ex991.htm" }]) }, [`${f1.folder}ex991.htm`]: { body: releaseHtml() } });
  // On the real clock (the SEC pacing waits on it); the 3 s wait before the page is not slept.
  const r = await earningsTick(env, { now: T0, fetchImpl: f, sleep: async () => {} });
  assert.equal(r.release.attached, 1);
  assert.deepEqual(f.urls(), [f1.indexUrl, `${f1.folder}ex991.htm`, INDEX, PAGE]);
  for (const c of f.calls) {
    if (c.url.startsWith(SA)) assert.equal(c.ua, PAGE_UA, c.url);
    else assert.equal(c.ua, "zenith-core ops@example.com", c.url);
  }
  assert.ok(f.calls.filter((c) => c.url.startsWith(SA)).every((c) => !c.ua.includes("@")), "no contact details to the transcript host");
});

// Periods the index does not list (each read ends "no_entry"), so every event stays a plain index poll.
const quiet = (env, n, over = {}) => Array.from({ length: n }, (_, i) => released(env, { period_key: `FY${2027 + Math.floor(i / 4)}Q${(i % 4) + 1}`,
  period_label: null, ...over }));
// An event whose index entry was found last tick: its page is due first, on the host's page slot.
const pageDue = (env, over = {}) => released(env, { transcript_candidate_url: PAGE, poll_last_status: "entry_found", poll_next_at: iso(T0 - MIN), ...over });
// A recording sleep and fetch: one log of "fetch <url> @<ms into the tick>" and "sleep <ms>" in the order they happen (the
// sleep moves the virtual clock); max: requests in flight at once.
function recorder(routes, t0 = T0) {
  const log = [];
  let open = 0, max = 0;
  const base = stub(routes);
  const fetchImpl = async (url, init) => {
    open++; max = Math.max(max, open); log.push(`fetch ${url} @${Date.now() - t0}`);
    try { return await base(url, init); } finally { open--; }
  };
  fetchImpl.urls = base.urls;
  return { fetchImpl, sleep: async (ms) => { log.push(`sleep ${ms}`); advance(ms); }, log, max: () => max };
}

// --- caps and pauses --------------------------------------------------------------------------------
test("EP-3: one request a tick (shared by every sub-stage), 15 an hour (reserved before fetching); the rest stay due", async () => {
  const policy = HOSTS["stockanalysis.com"];
  assert.deepEqual([policy.perTick, policy.pagePerTick, policy.perHour, policy.minPerHour, policy.spacingMs, policy.leaseMs, policy.concurrency],
    [1, 1, 15, 4, 3000, 15_000, undefined]);
  const env = newEnv();
  fresh(env);
  insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", ticker: "TS2", display_name: "Testco Two Inc.", transcript_source: "stockanalysis:ts2", transcript_status: "unchecked" }));
  insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS3", ticker: "TS3", display_name: "Testco Three Inc.", transcript_source: "stockanalysis:ts3", transcript_status: "unchecked" }));
  const ids = quiet(env, 9);
  const before = ids.map((id) => event(env, id));
  const f = stub(SA_ROUTES);
  const r = await tick(env, f);
  assert.equal(r.poll.due, 8, "eight events read a tick");
  assert.deepEqual([r.poll.requests, r.poll.waiting, r.poll.refused], [1, 7, "tick_cap"]);
  assert.deepEqual([r.probe.requests, r.probe.refused], [0, "poll_due"], "no probe while a poll is due");
  assert.equal(f.calls.length, 1);
  assert.equal(host(env).hour_count, 1);
  assert.equal(r.poll.statuses.tick_cap, undefined, "an event left without a request is not written");
  for (const k of [1, 8]) assert.deepEqual(event(env, ids[k]), before[k], `event ${k} untouched: still due`);
  assert.deepEqual([event(env, ids[0]).poll_last_status, event(env, ids[0]).poll_next_at], ["no_entry", iso(T0 + 5 * MIN)]);
  // Each open event gets its turn: the next tick takes the oldest left, not the one just polled.
  const r1 = await tick(env, f, T0 + 5 * MIN);
  assert.equal(r1.poll.requests, 1);
  assert.deepEqual(ids.map((id) => event(env, id).poll_count), [1, 1, 0, 0, 0, 0, 0, 0, 0]);

  // Hourly cap: 14 used this hour; 8 due -> one request (15), then none this hour, and no further reserve tried.
  const env2 = newEnv();
  fresh(env2, { hour_key: iso(T0).slice(0, 13), hour_count: 14 });
  quiet(env2, 8);
  const g = stub(SA_ROUTES);
  const r2 = await tick(env2, g);
  assert.deepEqual([g.calls.length, r2.poll.requests, host(env2).hour_count], [1, 1, 15]);
  const r2b = await tick(env2, g, T0 + 5 * MIN);
  assert.deepEqual([g.calls.length, r2b.poll.requests, r2b.poll.refused, host(env2).hour_count], [1, 0, "hour_cap", 15], "the hour is full");
  // The count rolls with the hour.
  const r3 = await tick(env2, g, T0 + HOUR);
  assert.equal(r3.poll.requests, 1);
  assert.deepEqual([host(env2).hour_key, host(env2).hour_count], [iso(T0 + HOUR).slice(0, 13), 1]);
});

test("EP-4: 403 or 429 pauses the host (first backoff step) and the rest are skipped; three 5xx/timeouts in a row pause it 1 h", async () => {
  for (const code of [403, 429]) {
    const env = newEnv();
    fresh(env);
    const ids = Array.from({ length: 6 }, (_, i) => released(env, { period_key: `R2026-11-${String(10 + i).padStart(2, "0")}` }));
    const f = stub({ ...SA_ROUTES, [INDEX]: { status: code } });
    const r = await tick(env, f);
    assert.equal(f.calls.length, 1, "one at a time: nothing after the block");
    assert.equal(r.poll.statuses.host_paused, 5);
    const h = host(env);
    assert.deepEqual([h.paused_until, h.pause_reason], [iso(T0 + 30 * MIN), `http_${code} step 1`]);
    assert.deepEqual(backoff(env), { step: 1, level: 7, at: iso(T0) }, "the hourly level halves");
    assert.deepEqual(ids.map((id) => event(env, id).poll_last_status), [`http_${code}`, ...Array(5).fill("host_paused")]);
    assert.ok(ids.every((id) => event(env, id).poll_next_at === iso(T0 + 5 * MIN)));
    await tick(env, f, T0 + 5 * MIN);
    assert.equal(f.calls.length, 1, "paused: no request");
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
  assert.equal(backoff(env), null, "errors are not a block: the level stays");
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

// --- pacing, lease, backoff, priorities -------------------------------------------------------------
test("pacing: a found entry's page on the page slot, then one index read 3 s later; robots.txt counts as the tick's request; no time, no request", async () => {
  const env = newEnv();
  fresh(env);
  quiet(env, 4, { poll_next_at: iso(T0 - 20 * MIN) });
  pageDue(env, { period_key: "FY2026Q3" });
  const notReady = PAGE_HTML.replace(/<section aria-label="Full transcript">[\s\S]*<\/section>/, '<section aria-label="Full transcript"></section>');
  const p = recorder({ ...SA_ROUTES, [PAGE]: { body: notReady } });
  const r = await tick(env, p.fetchImpl, T0, { sleep: p.sleep });
  assert.deepEqual(p.log, [`fetch ${PAGE} @0`, "sleep 3000", `fetch ${INDEX} @3000`]);
  assert.equal(p.max(), 1, "never two at once");
  assert.deepEqual([r.poll.due, r.poll.requests, r.poll.waiting, r.poll.refused], [5, 2, 3, "tick_cap"]);
  // A stale robots.txt is read first and spends the tick's one request (the page slot is for a transcript page only).
  const env2 = newEnv();
  quiet(env2, 5);
  const p2 = recorder(SA_ROUTES);
  const r2 = await tick(env2, p2.fetchImpl, T0, { sleep: p2.sleep });
  assert.deepEqual(p2.log, [`fetch ${ROBOTS} @0`]);
  assert.deepEqual([r2.poll.requests, r2.poll.refused], [0, "tick_cap"]);
  // No time left for the wait and the timeout: no second request (the event stays due).
  const env3 = newEnv();
  fresh(env3);
  quiet(env3, 1, { poll_next_at: iso(T0 - 20 * MIN) });
  pageDue(env3, { period_key: "FY2026Q3" });
  const p3 = recorder({ ...SA_ROUTES, [PAGE]: { body: notReady } });
  const r3 = await tick(env3, p3.fetchImpl, T0, { sleep: p3.sleep, deadlineMs: HOSTS["stockanalysis.com"].timeoutMs + 2500 });
  assert.deepEqual(p3.log, [`fetch ${PAGE} @0`]);
  assert.deepEqual([r3.poll.requests, r3.poll.refused], [1, "deadline"]);
});

test("pacing with the default timer (mocked clock): the second request starts 3 s after the first, inside the 12 s stage", async () => {
  const env = newEnv();
  fresh(env);
  quiet(env, 4, { poll_next_at: iso(T0 - 20 * MIN) });
  pageDue(env, { period_key: "FY2026Q3" });
  const at = [];
  const base = stub(SA_ROUTES);
  const f = async (url, init) => { at.push(Date.now()); return base(url, init); };
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
  try {
    let done = false;
    const p = earningsTick(env, { now: T0, fetchImpl: f }).finally(() => { done = true; });
    for (let i = 0; i < 400 && !done; i++) { await new Promise((res) => setImmediate(res)); mock.timers.tick(100); }
    const r = await p;
    assert.equal(r.timeout, undefined);
    assert.equal(r.poll.requests, 2);
    assert.equal(at.length, 2);
    assert.ok(at[1] - at[0] >= 3000, `gap ${at[1] - at[0]} ms`);
    assert.ok(at[1] - T0 < EARNINGS_MS - HOSTS["stockanalysis.com"].timeoutMs, "the second starts with time for its timeout");
  } finally { mock.timers.reset(); }
});

test("one tick at a time: two ticks at once on one database; only the lease holder asks the host, 3 s apart; after a pause one request in all", async () => {
  for (const [label, over, want] of [["normal", {}, 2], ["probation after a pause", { paused_until: iso(T0 - MIN), pause_reason: "http_429 step 1" }, 1]]) {
    const env = newEnv();
    fresh(env, over);
    quiet(env, 6, { poll_next_at: iso(T0 - 20 * MIN) });
    pageDue(env, { period_key: "FY2026Q3" });
    const at = [];
    const base = stub(SA_ROUTES);
    const f = (who) => async (url, init) => { at.push([who, Date.now() - T0]); return base(url, init); };
    const run = (who) => earningsTick(env, { now: T0, fetchImpl: f(who), sleep: virtualSleep });
    const [a, b] = await onVirtualClock(T0, () => Promise.all([run("A"), run("B")]));
    assert.equal(at.length, want, `${label}: ${JSON.stringify(at)}`);
    assert.equal(new Set(at.map(([who]) => who)).size, 1, `${label}: one tick asked the host`);
    for (let k = 1; k < at.length; k++) assert.ok(at[k][1] - at[k - 1][1] >= 3000, `${label}: ${JSON.stringify(at)}`);
    assert.deepEqual([a.poll.refused, b.poll.refused].filter((x) => x === "busy"), ["busy"], label);
    assert.equal(host(env).hour_count, want, label);
    assert.equal(state(env, LEASE), undefined, `${label}: the lease is given back`);
  }
});

test("the lease: one another tick took less than 15 s ago keeps this tick off the host, writing nothing for its events; an older one is taken", async () => {
  const env = newEnv();
  fresh(env);
  const ids = quiet(env, 2);
  insertRow(env.DB, "earnings_state", { key: LEASE, value: `${iso(T0 - 5000)} other` });
  const before = ids.map((id) => event(env, id));
  const f = stub(SA_ROUTES);
  const r = await tick(env, f);
  assert.deepEqual([f.calls.length, r.poll.requests, r.poll.waiting, r.poll.refused], [0, 0, 2, "busy"]);
  assert.deepEqual(r.poll.statuses, {});
  assert.deepEqual(ids.map((id) => event(env, id)), before, "still due, not written");
  assert.equal(state(env, LEASE), `${iso(T0 - 5000)} other`, "the holder's lease is left alone");
  env.DB.db.prepare("UPDATE earnings_state SET value = ? WHERE key = ?").run(`${iso(T0 - 16_000)} other`, LEASE);
  const r2 = await tick(env, f);
  assert.deepEqual([f.calls.length, r2.poll.requests], [1, 1]);
  assert.equal(state(env, LEASE), undefined, "taken, then given back at the end of the tick");
});

test("the gap holds across ticks and isolates: 3 s after the host's last request ended, and never while another request runs", async () => {
  const at = [];
  const base = stub(SA_ROUTES);
  const f = async (url, init) => { at.push(Date.now() - T0); return base(url, init); };
  // Another tick's last request ended 1 s ago: this tick's first goes 2 s in.
  const env = newEnv();
  fresh(env, { last_fetch_at: iso(T0 - 1000) });
  quiet(env, 1);
  await tick(env, f);
  assert.deepEqual(at, [2000]);
  assert.equal(host(env).last_fetch_at, iso(T0 + 2000), "its end, on the wall clock");
  // A request of another isolate is running (its latest end 2 s from now): this one goes 3 s after that.
  const env2 = newEnv();
  fresh(env2, { last_fetch_at: iso(T0 + 2000) });
  quiet(env2, 1);
  at.length = 0;
  await tick(env2, f);
  assert.deepEqual(at, [5000]);
  // The reservation refuses while another request runs: two isolates reserving at once get one slot between them.
  const env3 = newEnv();
  fresh(env3);
  const policy = HOSTS["stockanalysis.com"];
  const ctx = () => ({ now: T0, at: iso(T0), left: () => 12_000, budget: { "stockanalysis.com": 1 } });
  const [a, b] = await onVirtualClock(T0, () => Promise.all([takeSlots(env3, ctx(), "stockanalysis.com", policy), takeSlots(env3, ctx(), "stockanalysis.com", policy)]));
  assert.deepEqual([a.granted, b.granted].sort(), [0, 1]);
  assert.equal([a, b].find((x) => !x.granted).reason, "busy");
  assert.deepEqual([host(env3).hour_count, host(env3).last_fetch_at], [1, iso(T0 + policy.timeoutMs)], "marked running until its timeout");
  // With the hour full the loser is told hour_cap, and the count never passes the level.
  const env4 = newEnv();
  fresh(env4, { hour_key: iso(T0).slice(0, 13), hour_count: policy.perHour - 1 });
  const [c, d] = await onVirtualClock(T0, () => Promise.all([takeSlots(env4, ctx(), "stockanalysis.com", policy), takeSlots(env4, ctx(), "stockanalysis.com", policy)]));
  assert.deepEqual([c.granted, d.granted].sort(), [0, 1]);
  assert.equal(host(env4).hour_count, policy.perHour);
});

test("probe: ten watches to probe make one probe request a tick; a due poll goes first and the probe stands aside", async () => {
  const env = newEnv({ watch: { transcript_status: "unchecked" } });
  fresh(env);
  for (let i = 2; i <= 10; i++) {
    insertRow(env.DB, "earnings_watch", rows.watch({ subject: `TS${i}`, ticker: `TS${i}`, display_name: `Testco ${i} Inc.`, transcript_source: `stockanalysis:ts${i}`,
      transcript_status: "unchecked" }));
  }
  const unchecked = () => q(env, "SELECT COUNT(*) n FROM earnings_watch WHERE transcript_status = 'unchecked'")[0].n;
  const f = stub(() => ({ body: INDEX_HTML }));
  const r = await tick(env, f);
  assert.deepEqual([f.calls.length, r.probe.due, r.probe.requests, r.probe.ok], [1, 1, 1, 1]);
  assert.equal(unchecked(), 9);
  await tick(env, f, T0 + 5 * MIN);
  assert.deepEqual([f.calls.length, unchecked()], [2, 8], "the next one on the next tick");
  // A released event due a poll: its requests go (the index, then the page it names), the probe makes none.
  const id = released(env);
  const r2 = await tick(env, f, T0 + 10 * MIN);
  assert.deepEqual(f.urls().slice(2), [INDEX, PAGE]);
  assert.deepEqual([r2.poll.requests, r2.probe.requests, r2.probe.refused, unchecked()], [2, 0, "poll_due", 8]);
  // No poll due: the probe goes again.
  env.DB.db.prepare("UPDATE earnings_events SET poll_next_at = ? WHERE id = ?").run(iso(T0 + HOUR), id);
  const r3 = await tick(env, f, T0 + 15 * MIN);
  assert.deepEqual([f.calls.length, r3.probe.requests, unchecked()], [5, 1, 7]);
});

test("probe: a 429 gives no verdict (the watch stays unchecked) and pauses the host; it is probed after the pause", async () => {
  const env = newEnv({ watch: { transcript_status: "unchecked" } });
  fresh(env);
  let code = 429;
  const f = stub((u) => (u === INDEX ? (code === 429 ? { status: 429 } : { body: INDEX_HTML }) : null));
  const r = await tick(env, f);
  assert.deepEqual([f.calls.length, r.probe.requests, r.probe.error, r.probe.refused], [1, 1, 0, "http_429"]);
  assert.deepEqual([watchRow(env).transcript_status, watchRow(env).transcript_checked_at], ["unchecked", null]);
  assert.deepEqual([host(env).paused_until, host(env).pause_reason], [iso(T0 + 30 * MIN), "http_429 step 1"]);
  code = 200;
  await tick(env, f, T0 + 31 * MIN);
  assert.equal(f.calls.length, 2);
  assert.deepEqual([watchRow(env).transcript_status, host(env).pause_reason], ["ok", null]);
});

test("priority: a page whose index entry was just found goes before older due events", async () => {
  const env = newEnv();
  fresh(env);
  quiet(env, 3, { poll_next_at: iso(T0 - 20 * MIN) });
  const id = pageDue(env);
  const f = stub(SA_ROUTES);
  const r = await tick(env, f);
  assert.deepEqual(f.urls(), [PAGE, INDEX]);
  assert.equal(r.poll.found, 1);
  assert.equal(event(env, id).state, "transcript_found");
});

test("priority: polls within 6 h of their call go before the 30-minute backstop polls of older calls", async () => {
  const env = newEnv();
  fresh(env);
  const old = released(env, { period_key: "FY2027Q1", period_label: null, release_at: iso(T0 - 10 * HOUR - 20 * MIN), call_at: iso(T0 - 10 * HOUR),
    poll_next_at: iso(T0 - 25 * MIN) });
  const fast = released(env, { period_key: "FY2027Q2", period_label: null, release_at: iso(T0 - HOUR - 20 * MIN), call_at: iso(T0 - HOUR),
    poll_next_at: iso(T0 - 2 * MIN) });
  const f = stub(SA_ROUTES);
  await tick(env, f);
  assert.deepEqual([event(env, fast).poll_count, event(env, old).poll_count], [1, 0], "the fast-window event first, though due later");
  // A tick with no fast-window event due: the backstop poll goes.
  await tick(env, f, T0 + MIN);
  assert.deepEqual([event(env, fast).poll_count, event(env, old).poll_count], [1, 1]);
  assert.equal(event(env, old).poll_next_at, iso(T0 + MIN + 30 * MIN));
});

test("Retry-After: a 429 with Retry-After: 1800 pauses the host 30 minutes; a 503 with one pauses it too; kept within 1 min to 24 h", async () => {
  for (const [code, ra, ms] of [[429, "1800", 30 * MIN], [503, "600", 10 * MIN], [429, "0", MIN], [429, "999999", DAY]]) {
    const env = newEnv();
    fresh(env);
    quiet(env, 3);
    const f = stub({ ...SA_ROUTES, [INDEX]: { status: code, headers: { "retry-after": ra } } });
    const r = await tick(env, f);
    const label = `${code} Retry-After ${ra}`;
    assert.equal(f.calls.length, 1, label);
    assert.deepEqual([host(env).paused_until, host(env).pause_reason], [iso(T0 + ms), `http_${code} step 1`], label);
    assert.equal(r.poll.statuses.host_paused, 2, label);
    assert.equal(state(env, "sa_fail_streak"), undefined, `${label}: a block, not an error`);
  }
  // A 503 without Retry-After is an error (the streak), not a block.
  const env = newEnv();
  fresh(env);
  quiet(env, 1);
  await tick(env, stub({ ...SA_ROUTES, [INDEX]: { status: 503 } }));
  assert.deepEqual([host(env).paused_until, state(env, "sa_fail_streak")], [null, "1"]);
  // The header: seconds or an HTTP date; anything else is ignored.
  assert.equal(retryAfterMs("120"), 120_000);
  assert.equal(retryAfterMs("Wed, 21 Oct 2026 07:28:00 GMT", Date.parse("2026-10-21T07:00:00Z")), 28 * MIN);
  assert.equal(retryAfterMs("Wed, 21 Oct 2026 07:28:00 GMT", Date.parse("2026-10-22T07:00:00Z")), 0);
  for (const v of [null, "", "soon", "-5", "1.5", "2026-10-21"]) assert.equal(retryAfterMs(v), null, String(v));
  const g = stub({ [INDEX]: { status: 429, headers: { "retry-after": "60" } }, [PAGE]: { status: 403, headers: { "retry-after": "60" } } });
  assert.deepEqual(await fetchCapped(INDEX, { fetchImpl: g }), { status: "http_429", retryAfterMs: 60_000 });
  assert.deepEqual(await fetchCapped(PAGE, { fetchImpl: g }), { status: "http_403" }, "only 429 and 503 carry it");
});

test("a pause counts from the wall clock when the stage runs after its scheduled time: a Retry-After is never cut short", async () => {
  const env = newEnv();
  fresh(env);
  quiet(env, 1);
  const f = stub({ ...SA_ROUTES, [INDEX]: { status: 429, headers: { "retry-after": "1800" } } });
  await onVirtualClock(T0 + 2 * MIN, () => earningsTick(env, { now: T0, fetchImpl: f, sleep: virtualSleep }));
  assert.equal(host(env).paused_until, iso(T0 + 2 * MIN + 30 * MIN));
  assert.equal(backoff(env).at, iso(T0 + 2 * MIN));
});

test("backoff: each block pauses longer (30 min, 1 h, 2 h) and halves the hourly level (7, then 4 at least); one request after each pause", async () => {
  const env = newEnv();
  fresh(env);
  quiet(env, 5);
  let code = 429;
  const f = stub((u) => (u === INDEX ? (code === 200 ? { body: INDEX_HTML } : { status: code }) : SA_ROUTES[u]));
  let now = T0;
  await tick(env, f, now);
  assert.equal(f.calls.length, 1);
  assert.deepEqual([host(env).paused_until, host(env).pause_reason, backoff(env)], [iso(now + 30 * MIN), "http_429 step 1", { step: 1, level: 7, at: iso(now) }]);
  for (const [step, ms, level] of [[2, HOUR, 4], [3, 2 * HOUR, 4]]) {
    now = Date.parse(host(env).paused_until) + MIN;
    const n = f.calls.length;
    await tick(env, f, now);
    assert.equal(f.calls.length, n + 1, `step ${step}: one request after the pause`);
    assert.deepEqual([host(env).paused_until, host(env).pause_reason, backoff(env)], [iso(now + ms), `http_429 step ${step}`, { step, level, at: iso(now) }]);
  }
  // An answer ends the probation, not the steps: a block within 24 h of the last one goes on to step 4 (4 h).
  code = 200;
  now = Date.parse(host(env).paused_until) + MIN;
  await tick(env, f, now);
  assert.deepEqual([host(env).pause_reason, backoff(env).step], [null, 3]);
  code = 429;
  await tick(env, f, now + 5 * MIN);
  assert.deepEqual([host(env).paused_until, host(env).pause_reason, backoff(env).step], [iso(now + 5 * MIN + 4 * HOUR), "http_429 step 4", 4]);
  // The level caps the hour: at 4, four requests this hour and then none.
  const env2 = newEnv();
  fresh(env2, { hour_key: iso(T0).slice(0, 13), hour_count: 4 });
  insertRow(env2.DB, "earnings_state", { key: "backoff:stockanalysis.com", value: JSON.stringify({ step: 2, level: 4, at: iso(T0 - 3 * HOUR) }) });
  quiet(env2, 1);
  const g = stub(SA_ROUTES);
  const r = await tick(env2, g);
  assert.deepEqual([g.calls.length, r.poll.refused], [0, "hour_cap"]);
  // The rules (pure): the steps, the level halved down to 4, a Retry-After within 1 min to 24 h.
  const policy = HOSTS["stockanalysis.com"];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((s) => blockPause({ step: s, level: 15 }, { status: "http_429" }, policy, T0).ms), [...BLOCK_STEPS_MS, DAY]);
  assert.deepEqual(blockPause({ step: 0, level: 15 }, { status: "http_429" }, policy, T0), { ms: 30 * MIN, reason: "http_429 step 1", backoff: { step: 1, level: 7, at: iso(T0) } });
  assert.deepEqual(blockPause({ step: 1, level: 7 }, { status: "http_403" }, policy, T0).backoff, { step: 2, level: 4, at: iso(T0) });
  assert.deepEqual(blockPause({ step: 4, level: 4 }, { status: "http_429", retryAfterMs: 1_800_000 }, policy, T0), { ms: 30 * MIN, reason: "http_429 step 5",
    backoff: { step: 5, level: 4, at: iso(T0) } });
});

test("backoff: the step lasts 24 h after the last block and the level climbs back 2 a day to 15; an error pause in between changes neither", async () => {
  const policy = HOSTS["stockanalysis.com"];
  const rec = { step: 3, level: 4, at: iso(T0) };
  const at = (ms) => backoffNow({ backoff: rec }, policy, T0 + ms);
  assert.deepEqual([at(23 * HOUR), at(25 * HOUR), at(5 * DAY + HOUR), at(9 * DAY)], [{ step: 3, level: 4 }, { step: 0, level: 6 }, { step: 0, level: 14 },
    { step: 0, level: 15 }]);
  // No record yet: a stored reason with no step (older code) is step 1; any other reason is none.
  assert.deepEqual(backoffNow({ pause_reason: "http_429" }, policy, T0), { step: 1, level: 15 });
  assert.deepEqual(backoffNow({ pause_reason: "errors" }, policy, T0), { step: 0, level: 15 });
  // A block, then three 5xx in a row (an "errors" pause), then a block: step 2, not step 1 again.
  const env = newEnv();
  fresh(env);
  quiet(env, 1);
  let code = 429;
  const f = stub((u) => (u === INDEX ? { status: code } : SA_ROUTES[u]));
  await tick(env, f);
  assert.deepEqual(backoff(env), { step: 1, level: 7, at: iso(T0) });
  code = 500;
  let now = T0 + 31 * MIN;
  for (let k = 0; k < 3; k++) { await tick(env, f, now); now += 5 * MIN; }
  assert.equal(host(env).pause_reason, "errors");
  assert.deepEqual(backoff(env), { step: 1, level: 7, at: iso(T0) }, "the error pause leaves the record alone");
  code = 429;
  now = Date.parse(host(env).paused_until) + MIN;
  await tick(env, f, now);
  assert.deepEqual([host(env).paused_until, host(env).pause_reason, backoff(env)], [iso(now + HOUR), "http_429 step 2", { step: 2, level: 4, at: iso(now) }]);
});

test("resume: after any pause exactly one request goes out on the first tick (a stored reason with no step too)", async () => {
  for (const reason of ["http_429", "errors", "robots_unreadable"]) {
    const env = newEnv();
    fresh(env, { paused_until: iso(T0 - MIN), pause_reason: reason });
    quiet(env, 5);
    pageDue(env, { period_key: "FY2026Q3", poll_next_at: iso(T0 - 30 * MIN) });
    const notReady = PAGE_HTML.replace(/<section aria-label="Full transcript">[\s\S]*<\/section>/, '<section aria-label="Full transcript"></section>');
    const f = stub({ ...SA_ROUTES, [PAGE]: { body: notReady } });
    const r = await tick(env, f);
    assert.deepEqual([f.calls.length, r.poll.requests, r.poll.refused], [1, 1, "tick_cap"], `${reason}: not even the page slot`);
    assert.equal(host(env).pause_reason, null, `${reason}: the answer ends the probation`);
    // A block an older version kept only in pause_reason keeps its step for a day.
    assert.deepEqual(backoff(env), reason === "http_429" ? { step: 1, level: 15, at: iso(T0) } : null, reason);
    await tick(env, f, T0 + 5 * MIN);
    assert.equal(f.calls.length, 2, `${reason}: then one a tick`);
  }
  // An error answer keeps the probation: one request a tick until an answer comes back.
  const env = newEnv();
  fresh(env, { paused_until: iso(T0 - MIN), pause_reason: "errors" });
  quiet(env, 5);
  let calls = 0;
  const f = stub(() => (++calls === 1 ? { status: 500 } : { body: INDEX_HTML }));
  await tick(env, f);
  assert.deepEqual([calls, host(env).pause_reason], [1, "errors"]);
  await tick(env, f, T0 + 5 * MIN);
  assert.deepEqual([calls, host(env).pause_reason], [2, null]);
  await tick(env, f, T0 + 10 * MIN);
  assert.equal(calls, 3);
});

test("robots.txt answered 429: unreadable, paused at least the robots hour, with the block's step (a longer Retry-After wins)", async () => {
  for (const [headers, ms] of [[{}, HOUR], [{ "retry-after": "7200" }, 2 * HOUR], [{ "retry-after": "60" }, HOUR]]) {
    const env = newEnv();
    quiet(env, 1);
    const f = stub({ ...SA_ROUTES, [ROBOTS]: { status: 429, headers } });
    await tick(env, f);
    assert.deepEqual(f.urls(), [ROBOTS]);
    const h = host(env);
    assert.deepEqual([h.robots_status, h.paused_until, h.pause_reason], ["http_429", iso(T0 + ms), "http_429 step 1"], JSON.stringify(headers));
    assert.deepEqual(backoff(env), { step: 1, level: 7, at: iso(T0) });
  }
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
    await tick(env, f, T0 + DAY + MIN);                   // the day's robots.txt (when a probe is due)
    await tick(env, f, T0 + DAY + 6 * MIN);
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
  await tick(env2, g, T0 + 6 * MIN);
  assert.deepEqual(g.urls(), [ROBOTS, INDEX], "robots.txt, then the probe on the next tick");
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
  const r0 = await tick(env, f);
  assert.deepEqual(f.urls(), [ROBOTS], "robots.txt is the tick's one request");
  assert.equal(r0.terms.status, "tick_cap");
  assert.equal(state(env, "terms_next_at"), undefined, "still due: the next tick reads it");
  const t1 = T0 + 5 * MIN;
  const r = await tick(env, f, t1);
  assert.deepEqual(f.urls(), [ROBOTS, TERMS]);
  assert.equal(r.terms.status, "first");
  let h = host(env);
  assert.match(h.terms_sha, /^[0-9a-f]{64}$/);
  assert.deepEqual([h.terms_at, h.paused_until, h.terms_changed_at], [iso(t1), null, null]);
  assert.equal(state(env, "terms_next_at"), iso(t1 + 7 * DAY));
  const sha = h.terms_sha;
  // Within the week: not fetched again.
  await tick(env, f, T0 + DAY);
  assert.equal(f.calls.length, 2);
  // Later reads with a fresh robots.txt (each tick makes one request).
  const robotsFresh = (at) => env.DB.db.prepare("UPDATE earnings_hosts SET robots_at = ?").run(iso(at - HOUR));
  // A week on, a change outside <main> only: the same hash.
  const g = stub({ ...SA_ROUTES, [TERMS]: { body: TERMS_HTML.replace("build 1", "build 2") } });
  robotsFresh(T0 + 7 * DAY + 6 * MIN);
  const r2 = await tick(env, g, T0 + 7 * DAY + 6 * MIN);
  assert.equal(r2.terms.status, "same");
  assert.equal(host(env).terms_sha, sha);
  assert.equal(host(env).paused_until, null);
  // Another week, the terms text changed: paused until an admin resumes.
  const at = T0 + 14 * DAY + 7 * MIN;
  const changed = stub({ ...SA_ROUTES, [TERMS]: { body: TERMS_HTML.replace("only for tests.", "only for tests, and now differ.") } });
  robotsFresh(at);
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

test("EP-7: the text of the terms page is kept in pieces, and the one before it when it changes", async () => {
  const env = newEnv({ termsNext: null }), kept = () => q(env, "SELECT key, value FROM earnings_state WHERE key LIKE 'terms_text:%' ORDER BY key");
  const text = (which) => kept().filter((r) => r.key.startsWith(`terms_text:${which}:`)).sort((a, b) => a.key.split(":")[2] - b.key.split(":")[2]).map((r) => r.value).join("");
  const long = (word) => TERMS_HTML.replace("only for tests.", `only for tests. ${word} \u{1F916}`.repeat(1500));
  const read = async (body, week) => {
    const at = T0 + week * 7 * DAY + week * MIN, f = stub({ ...SA_ROUTES, [TERMS]: { body } });
    if (host(env)) env.DB.db.prepare("UPDATE earnings_hosts SET robots_at = ?, paused_until = NULL, pause_reason = NULL").run(iso(at)); else fresh(env);
    await tick(env, f, at);
    assert.deepEqual(f.urls(), [TERMS]);
  };
  await read(long("first"), 0);
  const first = text("new");
  assert.ok(first.includes("first") && first.length > 30_000 && kept().length > 8);
  assert.ok(kept().every((r) => r.value.length <= 4000 && !/[\ud800-\udbff]$/.test(r.value)), "no piece over 4000 characters or ending in half a character");
  assert.equal(text("old"), "");
  // The same page: nothing is written anew. A Zenith that knew only the hash gets the text at its next weekly read.
  await read(long("first"), 1);
  assert.deepEqual([text("new"), text("old")], [first, ""]);
  env.DB.db.prepare("DELETE FROM earnings_state WHERE key LIKE 'terms_text:%'").run();
  await read(long("first"), 2);
  assert.deepEqual([text("new"), text("old")], [first, ""]);
  // Changed: both stand side by side; changed again and shorter: only the last two, no piece of an older one.
  await read(long("second"), 3);
  const second = text("new");
  assert.ok(second.includes("second") && text("old") === first);
  await read(TERMS_HTML, 4);
  assert.deepEqual([text("old"), kept().filter((r) => r.key.startsWith("terms_text:new:")).length], [second, 1]);
});

// --- isolation --------------------------------------------------------------------------------------
test("EP-8: a stored transcript never reaches doc_texts; the stage writes only earnings tables; dry ticks fetch nothing", async () => {
  const env = newEnv({ termsNext: null });
  released(env);
  const tables = q(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'earnings_%'").map((r) => r.name);
  const snap = () => Object.fromEntries(tables.map((t) => [t, JSON.stringify(q(env, `SELECT * FROM "${t}"`))]));
  const before = snap();
  const f = stub(SA_ROUTES);
  await tick(env, f);                     // robots.txt: the tick's one request
  await tick(env, f, T0 + 5 * MIN);       // the weekly terms read
  await tick(env, f, T0 + 10 * MIN);      // the index, then the page
  assert.deepEqual(f.urls(), [ROBOTS, TERMS, INDEX, PAGE]);
  assert.equal(state(env, LEASE), undefined, "the lease is given back");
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

// --- coverage before auxiliary names ----------------------------------------------------------------
// A synthetic aux watch (syn_aux, source slug "syn") beside coverage TST; its index and page are stubs like TST's.
const AUX_INDEX = `${SA}/stocks/syn/transcripts/`;
const AUX_PAGE = `${SA}/stocks/syn/transcripts/1003-q3-2026/`;
const AUX_ROUTES = { ...SA_ROUTES, [AUX_INDEX]: { body: "<html><body><main></main></body></html>" }, [AUX_PAGE]: { body: "<html><body><main></main></body></html>" } };
const auxWatch = (env, over = {}) => insertRow(env.DB, "earnings_watch", rows.watch({ pipeline: "aux", subject: "syn_aux", display_name: "Synthco Aux", ticker: null,
  cik: null, source_keys_json: '["syn_aux"]', aliases_json: '["Synthco"]', ir_hosts_json: "[]", transcript_source: "stockanalysis:syn", transcript_status: "ok", ...over }));
const auxEvent = (env, aux, over = {}) => insertRow(env.DB, "earnings_events", rows.event({ watch_id: aux, pipeline: "aux", subject: "syn_aux", release_at: REL,
  release_src: "ir", call_at: CALL, call_at_source: "release", poll_next_at: iso(Date.parse(CALL) + 30 * MIN), ...over }));
// A coverage event 10 h after its call: due its 30-minute backstop poll (the lowest poll level).
const slowCov = (env, over = {}) => released(env, { period_key: "FY2027Q1", period_label: null, release_at: iso(T0 - 10 * HOUR - 20 * MIN),
  call_at: iso(T0 - 10 * HOUR), poll_next_at: iso(T0 - 25 * MIN), ...over });

test("aux priority: the due read orders coverage before aux in each level (page found, call under 6 h, oldest due)", async () => {
  const { DUE_EVENTS_SQL } = await import("../worker/src/earnings-store.js");
  const env = newEnv();
  const aux = auxWatch(env);
  const ids = {
    auxSlow: auxEvent(env, aux, { period_key: "FY2027Q1", release_at: iso(T0 - 10 * HOUR - 20 * MIN), call_at: iso(T0 - 10 * HOUR), poll_next_at: iso(T0 - 40 * MIN) }),
    auxFast: auxEvent(env, aux, { period_key: "FY2027Q2", poll_next_at: iso(T0 - 9 * MIN) }),
    auxPage: auxEvent(env, aux, { period_key: "FY2026Q3", transcript_candidate_url: AUX_PAGE, poll_last_status: "entry_found", poll_next_at: iso(T0 - 9 * MIN) }),
    covSlow: slowCov(env),
    covFast: released(env, { period_key: "FY2027Q2", period_label: null, poll_next_at: iso(T0 - MIN) }),
    covPage: pageDue(env),
  };
  const got = q(env, DUE_EVENTS_SQL, iso(T0), iso(T0 - 6 * HOUR)).map((r) => r.id);
  assert.deepEqual(got, [ids.covPage, ids.auxPage, ids.covFast, ids.auxFast, ids.covSlow, ids.auxSlow]);
  // Eight a pipeline: nine aux events in the fast window do not crowd out a coverage backstop poll.
  const env2 = newEnv();
  const aux2 = auxWatch(env2);
  for (let i = 0; i < 9; i++) auxEvent(env2, aux2, { period_key: `FY${2027 + Math.floor(i / 4)}Q${(i % 4) + 1}`, poll_next_at: iso(T0 - 9 * MIN) });
  const cov = slowCov(env2, { period_key: "FY2030Q1" });
  const got2 = q(env2, DUE_EVENTS_SQL, iso(T0), iso(T0 - 6 * HOUR));
  assert.deepEqual([got2.length, got2.at(-1).id, got2.filter((r) => r.pipeline === "aux").length], [9, cov, 8]);
});

test("aux priority: a due coverage backstop poll takes the tick's slot before aux pages and fast-window aux polls; an aux page gets the spare page slot", async () => {
  const env = newEnv();
  fresh(env);
  const aux = auxWatch(env);
  const auxPage = auxEvent(env, aux, { period_key: "FY2026Q3", transcript_candidate_url: AUX_PAGE, poll_last_status: "entry_found", poll_next_at: iso(T0 - 9 * MIN) });
  const auxFast = [1, 2].map((i) => auxEvent(env, aux, { period_key: `FY2027Q${i}`, poll_next_at: iso(T0 - 9 * MIN) }));
  const cov = slowCov(env, { period_key: "FY2028Q1" });
  const before = auxFast.map((id) => event(env, id));
  const f = stub(AUX_ROUTES);
  const r = await tick(env, f);
  assert.deepEqual(f.urls(), [INDEX, AUX_PAGE], "coverage on the tick's slot first, then the aux page on the page slot");
  assert.deepEqual([r.poll.requests, r.poll.waiting, r.poll.refused], [2, 2, "tick_cap"]);
  assert.deepEqual([event(env, cov).poll_count, event(env, auxPage).poll_count], [1, 1]);
  assert.deepEqual(auxFast.map((id) => event(env, id)), before, "aux index polls: no slot, not written, still due");
  // Nine aux events due (more than one read takes) and the coverage event: coverage is read and polled.
  const env2 = newEnv();
  fresh(env2);
  const aux2 = auxWatch(env2);
  const many = Array.from({ length: 9 }, (_, i) => auxEvent(env2, aux2, { period_key: `FY${2027 + Math.floor(i / 4)}Q${(i % 4) + 1}`, poll_next_at: iso(T0 - 9 * MIN) }));
  const cov2 = slowCov(env2, { period_key: "FY2030Q1" });
  const g = stub(AUX_ROUTES);
  const r2 = await tick(env2, g);
  assert.deepEqual(g.urls(), [INDEX]);
  assert.deepEqual([r2.poll.due, event(env2, cov2).poll_count], [9, 1]);
  assert.ok(many.every((id) => event(env2, id).poll_count === 0));
});

test("aux priority: an aux page never takes the page slot a coverage index read's page needs; with no coverage due, aux polls take the tick's slot", async () => {
  const env = newEnv();
  fresh(env);
  const aux = auxWatch(env);
  const auxPage = auxEvent(env, aux, { period_key: "FY2026Q3", transcript_candidate_url: AUX_PAGE, poll_last_status: "entry_found", poll_next_at: iso(T0 - 9 * MIN) });
  const id = released(env);   // coverage TST: its index lists the call, its page follows on the page slot
  const before = event(env, auxPage);
  const f = stub(AUX_ROUTES);
  const r = await tick(env, f);
  assert.deepEqual(f.urls(), [INDEX, PAGE]);
  assert.deepEqual([r.poll.found, event(env, id).state], [1, "transcript_found"]);
  assert.deepEqual(event(env, auxPage), before, "the aux page waits (not written) and goes next tick");
  const r1 = await tick(env, f, T0 + 5 * MIN);
  assert.deepEqual(f.urls().slice(2), [AUX_PAGE]);
  assert.equal(r1.poll.requests, 1);
  // Only aux events due: an aux index poll takes the tick's slot as before.
  const env2 = newEnv();
  fresh(env2);
  const aux2 = auxWatch(env2);
  const a = auxEvent(env2, aux2, { period_key: "FY2027Q1", poll_next_at: iso(T0 - 9 * MIN) });
  const g = stub(AUX_ROUTES);
  await tick(env2, g);
  assert.deepEqual(g.urls(), [AUX_INDEX]);
  assert.equal(event(env2, a).poll_count, 1);
});

test("aux priority: probes stay last; a coverage watch is probed before an aux watch with a lower id", async () => {
  const env = newEnv();
  fresh(env);
  const aux = auxWatch(env, { transcript_status: "unchecked" });
  const ts2 = insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS2", ticker: "TS2", display_name: "Testco Two Inc.", transcript_source: "stockanalysis:ts2",
    transcript_status: "unchecked" }));
  assert.ok(aux < ts2);
  const f = stub(() => ({ body: INDEX_HTML }));
  const r = await tick(env, f);
  assert.deepEqual([f.urls(), r.probe.requests], [[`${SA}/stocks/ts2/transcripts/`], 1]);
  assert.deepEqual([watchRow(env, ts2).transcript_status, watchRow(env, aux).transcript_status], ["ok", "unchecked"]);
  await tick(env, f, T0 + 5 * MIN);
  assert.deepEqual(f.urls().slice(1), [AUX_INDEX]);
  // An aux event due a poll: the probe of the remaining watch stands aside as before.
  insertRow(env.DB, "earnings_watch", rows.watch({ subject: "TS3", ticker: "TS3", display_name: "Testco Three Inc.", transcript_source: "stockanalysis:ts3",
    transcript_status: "unchecked" }));
  auxEvent(env, aux, { period_key: "FY2027Q1", poll_next_at: iso(T0 + 9 * MIN) });
  const r2 = await tick(env, f, T0 + 10 * MIN);
  assert.deepEqual([f.urls().slice(2), r2.probe.requests, r2.probe.refused], [[AUX_INDEX], 0, "poll_due"]);
});

test("aux priority: an aux request leaves the hour one request for each tick still to come; a coverage poll is never refused for it", async () => {
  // T0 is 22:01 UTC: 11 ticks still to come this hour, so at level 15 an aux request may bring the hour's count to 4 at most.
  assert.equal(new Date(T0).getUTCMinutes(), 1);
  const env = newEnv();
  fresh(env, { hour_key: iso(T0).slice(0, 13), hour_count: 4 });
  const aux = auxWatch(env);
  const a = auxEvent(env, aux, { period_key: "FY2027Q1", poll_next_at: iso(T0 - 9 * MIN) });
  const before = event(env, a);
  const f = stub(AUX_ROUTES);
  const r = await tick(env, f);
  assert.deepEqual([f.calls.length, r.poll.requests, r.poll.waiting, r.poll.refused], [0, 0, 1, "hour_reserve"]);
  assert.deepEqual(event(env, a), before, "not written: still due");
  assert.equal(host(env).hour_count, 4);
  // A coverage event due as well: it is polled (the count goes to 5); the aux event still waits.
  const c = slowCov(env, { period_key: "FY2028Q1" });
  const r1 = await tick(env, f, T0 + 5 * MIN);
  assert.deepEqual([f.urls(), r1.poll.requests, r1.poll.refused, event(env, c).poll_count, event(env, a).poll_count], [[INDEX], 1, "tick_cap", 1, 0]);
  assert.equal(host(env).hour_count, 5);
  // Later in the hour (22:46: 2 ticks to come) the aux poll goes: 13 allowed.
  env.DB.db.prepare("UPDATE earnings_events SET poll_next_at = ? WHERE id = ?").run(iso(T0 + 2 * HOUR), c);
  await tick(env, f, T0 + 45 * MIN);
  assert.deepEqual([f.urls().slice(1), event(env, a).poll_count, host(env).hour_count], [[AUX_INDEX], 1, 6]);
  // The reservation itself: at level 15 with 12 used, a coverage request is granted where an aux one with reserve 3 is not.
  const policy = HOSTS["stockanalysis.com"];
  const env2 = newEnv();
  fresh(env2, { hour_key: iso(T0).slice(0, 13), hour_count: 12 });
  const ctx = () => ({ now: T0, at: iso(T0), left: () => 12_000, budget: { "stockanalysis.com": 1 } });
  const cx = ctx();
  const auxTry = await onVirtualClock(T0, () => takeSlots(env2, cx, "stockanalysis.com", policy, { reserve: 3 }));
  assert.deepEqual([auxTry.granted, auxTry.reason, cx.hourFull], [0, "hour_reserve", undefined], "not hour_cap: coverage may still ask");
  const covTry = await onVirtualClock(T0, () => takeSlots(env2, cx, "stockanalysis.com", policy));
  assert.equal(covTry.granted, 1);
  assert.equal(host(env2).hour_count, 13);
});
