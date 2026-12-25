// The copies' shared reader of the call transcripts' website (feed/src/transcripts.js, looks.js): one request serves every
// copy, the looks are fixed times, and nothing a copy sends about its event is kept. A made-up site and a made-up clock;
// nothing here reaches a network.
import test from "node:test";
import assert from "node:assert/strict";
import { looksOf } from "../feed/src/looks.js";
import { etToUtc } from "../worker/src/et.js";
import { TOKENS, binding, feedEnv, iso, quiet } from "./helpers/feed.js";
import { HOUR, MIN, SITE, callHtml, deskOf, listHtml, openFeed, past, pathOf, requestsOf, setDesk, virtualTime } from "./helpers/feed-site.js";

const SEC = 1000, DAY = 24 * HOUR;
const CALL = etToUtc("2026-11-10", 16, 30), LOOK = CALL + 90 * MIN;
const TST = { id: 1003, date: "2026-11-10" }, OLD = { id: 990, name: "q2-2026", label: "Earnings Call: Q2 2026", date: "2026-08-11" };
const LIST = `${SITE}/stocks/tst/transcripts/`, PAGE = SITE + pathOf("tst", TST), ROBOTS = `${SITE}/robots.txt`;
const ASK = { source: "stockanalysis:tst", period: "FY2026Q3", release_date: "2026-11-10", call_start: iso(CALL), assumed: false, priority: "coverage" };

// A made-up site, copies and a clock. pages: { address: html | status | { status, to, retry, html } | () => any of these }.
// robots: false leaves robots.txt unread.
function world(pages, { now = LOOK, copies = ["a00", "a99"], robots = true, desk } = {}) {
  const time = virtualTime(now), env = openFeed(now, { copies, ...desk }), asked = [];
  const site = { [ROBOTS]: "User-agent: *\nDisallow: /pro/", ...pages };
  const fetchImpl = async (url) => {
    asked.push(url);
    const p = typeof site[url] === "function" ? site[url]() : site[url];
    await time.sleep(SEC);
    const r = p == null ? { status: 404 } : typeof p === "number" ? { status: p } : typeof p === "string" ? { html: p } : p;
    return new Response(r.html ?? null, { status: r.status ?? 200, headers: { ...(r.to ? { location: r.to } : {}), ...(r.retry != null ? { "retry-after": String(r.retry) } : {}) } });
  };
  if (robots) env.DB.db.prepare("INSERT INTO transcript_pages (url, kind, read_at, good_at, status, body) VALUES (?1, 'robots', ?2, ?2, 'ok', ?3)").run(ROBOTS, iso(now - 1), site[ROBOTS]);
  const w = { env, time, asked, site, clock: time.clock,
    call: (copy, method, args) => time.run(() => binding(env, copy, { ...time, fetchImpl })[method]({ token: TOKENS[copy], ...args })),
    ask: (copy = "a00", over = {}) => w.call(copy, "transcript", { ...ASK, ...over }),
    // The clock moves on, and the main Zenith goes on checking in.
    at: (ms) => { time.set(ms); setDesk(env, { here_at: iso(ms) }); return w; },
    // Runs every 5 minutes until the answer is not "wait".
    runs: async (...a) => { for (;;) { const got = await w.ask(...a); if (got.answer !== "wait") return got; w.at(time.clock() + 5 * MIN); } } };
  return w;
}
const both = { [LIST]: listHtml("tst", [TST, OLD]), [PAGE]: callHtml(TST) };

test("the looks: 13 for a known start, 8 more on the next business morning for a guessed one after 12:30", () => {
  const hours = (list, from) => list.map((t) => (t - from) / HOUR);
  assert.deepEqual(hours(looksOf(CALL), CALL), [1.5, 2, 2.5, 3, 3.5, 4, 6, 8, 10, 12, 24, 36, 48]);
  assert.deepEqual(looksOf(CALL + 17 * MIN), looksOf(CALL), "rounded down to the half hour");
  const guessed = looksOf(etToUtc("2026-11-10", 16, 35), true);
  assert.equal(guessed.length, 21);
  assert.deepEqual(guessed.filter((t) => !looksOf(CALL).includes(t)), [570, 600, 630, 660, 690, 720, 750, 780].map((m) => etToUtc("2026-11-11", 0, m)));
  assert.equal(looksOf(etToUtc("2026-11-10", 12, 30), true).length, 13, "not after 12:30");
  const friday = looksOf(etToUtc("2026-11-13", 16, 30), true);
  assert.deepEqual([friday.length, friday.at(-1)], [21, etToUtc("2026-11-16", 13, 0)], "the next business day is a Monday");
  assert.deepEqual(friday, friday.toSorted((a, b) => a - b));
});

test("two copies, one page: one request for each address, the same answer, and the page as the parsers read it", async () => {
  const w = world(both);
  const [one, two] = await Promise.all([w.ask("a00"), w.ask("a99", { priority: "aux" })]);
  assert.deepEqual(w.asked, [LIST, PAGE]);
  assert.deepEqual(one, two);
  assert.deepEqual([one.answer, one.url, one.title, one.h1, one.date, one.truncated], ["ready", PAGE, "Testco Corp. (TST) Q3 2026 Earnings Call Transcript", "Earnings Call: Q3 2026", "2026-11-10", 0]);
  assert.match(one.text, /^Operator: Made-up sentence 0\.0 about the widgets of 1003\./);
  assert.equal(one.full_chars, one.text.length);
  const [list, page] = requestsOf(w.env);
  assert.ok(Date.parse(page.at) - Date.parse(list.ended_at) >= 10 * SEC, "10 seconds apart");
  assert.deepEqual([list.list, page.list], [1, 0]);
  assert.deepEqual(await w.at(LOOK + DAY).ask("a99"), one);
  assert.equal(w.asked.length, 2, "a day later it is still there");
});

test("nothing of the asker is stored or logged: no copy, period, date, call time or priority", async () => {
  const w = world(both, { robots: false, now: CALL + 9 * HOUR });
  const args = { period: "R2026-11-09", release_date: "2026-11-09", call_start: iso(CALL + 7 * MIN + 123), assumed: true, priority: "aux" };
  const { lines } = await quiet(async () => {
    assert.equal((await w.ask("a99", args)).answer, "wait");
    assert.equal((await w.at(w.clock() + 5 * MIN).ask("a99", args)).answer, "ready");
    assert.equal((await w.call("a99", "slot", { priority: "aux" })).answer, "ok");
    await w.call("a99", "done", { status: "http_404" });
  });
  assert.deepEqual(lines, []);
  const kept = JSON.stringify(["transcript_pages", "desk_requests", "desk"].map((t) => w.env.DB.rows(`SELECT * FROM ${t}`)));
  for (const v of ["a99", TOKENS.a99, "R2026", "2026-11-09", args.call_start.slice(0, 16), "assumed", "priority"]) assert.ok(!kept.includes(v), v);
  assert.deepEqual(new Set(requestsOf(w.env).map((r) => r.kind)), new Set(["aux", "paste"]));
});

test("a call that is never listed: 13 looks and no more, 21 for a guessed start; the last one says so", async () => {
  for (const [assumed, start, looks] of [[false, CALL, 13], [true, etToUtc("2026-11-10", 16, 35), 21]]) {
    const w = world({ [LIST]: listHtml("tst", [OLD]) });
    // A copy that asks in every run, whatever it was told.
    const said = new Set();
    let last = null;
    for (let at = CALL; at <= CALL + 50 * HOUR; at += 5 * MIN) {
      const a = await w.at(at).ask("a00", { assumed, call_start: iso(start) });
      assert.equal(a.answer, "not_yet");
      if (a.last) last ??= at; else { assert.ok(Date.parse(a.next_at) > at); said.add(a.next_at); }
    }
    const lists = w.asked.filter((u) => u === LIST).length;
    assert.equal(lists, looks);
    assert.deepEqual([...said], looksOf(start, assumed).map(iso), "each look was announced");
    assert.equal(last, looksOf(start, assumed).at(-1));
  }
  // Asked for the first time after the last look: one read, then the same.
  const late = world({ [LIST]: listHtml("tst", [OLD]) }, { now: CALL + 9 * DAY });
  for (let i = 0; i < 3; i++) assert.deepEqual(await late.ask(), { answer: "not_yet", next_at: null, last: true, found: false });
  assert.deepEqual(late.asked, [LIST]);
});

test("two copies with other call times: each hears its own next look, and neither holds the other back", async () => {
  const w = world({ [LIST]: listHtml("tst", [OLD]) });
  const wrong = { call_start: iso(CALL - 48 * HOUR) };
  assert.deepEqual(await w.ask("a99", wrong), { answer: "not_yet", next_at: null, last: true, found: false }, "its last look is over");
  assert.deepEqual(await w.ask("a00"), { answer: "not_yet", next_at: iso(LOOK + 30 * MIN), last: false, found: false });
  assert.equal(w.asked.length, 1, "the one read serves both");
  w.site[LIST] = listHtml("tst", [TST, OLD]);
  w.site[PAGE] = callHtml(TST);
  assert.equal((await w.at(LOOK + 30 * MIN).ask("a00")).answer, "ready");
  assert.equal((await w.ask("a99", wrong)).answer, "ready");
});

test("a guessed start of 16:35 and a call the next morning: found at the first look after it is listed", async () => {
  const next = { id: 1004, date: "2026-11-11" }, start = { assumed: true, call_start: iso(etToUtc("2026-11-10", 16, 35)) };
  const w = world({ [LIST]: listHtml("tst", [OLD]), [SITE + pathOf("tst", next)]: callHtml(next) });
  for (let at = LOOK; at < etToUtc("2026-11-11", 10, 10); at += 30 * MIN) assert.equal((await w.at(at).ask("a00", start)).answer, "not_yet");
  w.site[LIST] = listHtml("tst", [next, OLD]);
  assert.deepEqual((await w.at(etToUtc("2026-11-11", 10, 10)).ask("a00", start)).next_at, iso(etToUtc("2026-11-11", 10, 30)));
  assert.equal((await w.at(etToUtc("2026-11-11", 10, 30)).ask("a00", start)).date, "2026-11-11");
});

test("two results events of one company within 5 days are both read", async () => {
  const early = { id: 1001, name: "q2-2026", label: "Earnings Call: Q2 2026", date: "2026-11-06" };
  const w = world({ [LIST]: listHtml("tst", [early]), [SITE + pathOf("tst", early)]: callHtml(early) }, { now: etToUtc("2026-11-06", 18, 0) });
  const first = { period: "FY2026Q2", release_date: "2026-11-06", call_start: iso(etToUtc("2026-11-06", 16, 30)) };
  assert.equal((await w.ask("a00", first)).h1, "Earnings Call: Q2 2026");
  w.site[LIST] = listHtml("tst", [TST, early]);
  w.site[PAGE] = callHtml(TST);
  assert.equal((await w.at(LOOK).runs("a00")).h1, "Earnings Call: Q3 2026");
  assert.equal((await w.ask("a99", first)).h1, "Earnings Call: Q2 2026");
  assert.equal(w.asked.filter((u) => u !== ROBOTS).length, 5, "the first page is kept for 3 days, and this was the fourth");
});

test("a company listed abroad is read under its home listing", async () => {
  const slug = "tsx/TST", w = world({ [`${SITE}/quote/tsx/TST/transcripts/`]: listHtml(slug, [TST]), [SITE + pathOf(slug, TST)]: callHtml(TST) });
  assert.equal((await w.ask("a00", { source: "stockanalysis:tsx/TST" })).url, `${SITE}/quote/tsx/TST/transcripts/1003-q3-2026/`);
});

test("a page that is listed and not ready, or gone, is read again at the next look", async () => {
  const w = world({ ...both, [PAGE]: callHtml(TST, { ready: false }) });
  const soon = { answer: "not_yet", next_at: iso(LOOK + 30 * MIN), last: false, found: true };
  assert.deepEqual(await w.ask(), soon);
  assert.deepEqual(await w.at(LOOK + 20 * MIN).ask("a99"), soon);
  assert.deepEqual(w.asked, [LIST, PAGE]);
  w.site[PAGE] = 404;
  assert.equal((await w.at(LOOK + 30 * MIN).ask()).found, true);
  assert.deepEqual(w.asked.splice(0), [LIST, PAGE, PAGE, LIST]);
  // Gone: the list may name another address by now.
  const moved = { ...TST, id: 1007 };
  Object.assign(w.site, { [LIST]: listHtml("tst", [moved]), [SITE + pathOf("tst", moved)]: callHtml(moved) });
  assert.equal((await w.at(LOOK + HOUR).ask()).url, SITE + pathOf("tst", moved));
  assert.deepEqual(w.asked, [LIST, SITE + pathOf("tst", moved)]);
});

test("a read that fails is no look: the address is asked again from the next half hour on, and it pauses nobody", async () => {
  const w = world({ ...both, [LIST]: 500 }, { now: CALL + 47 * HOUR });
  assert.deepEqual(await w.ask(), { answer: "wait" });
  assert.deepEqual(await w.at(CALL + 47 * HOUR + 25 * MIN).ask("a99"), { answer: "wait" });
  assert.equal(w.asked.length, 1);
  assert.deepEqual([deskOf(w.env).own_paused_until, deskOf(w.env).coverage_mark_at], [null, null]);
  w.site[LIST] = both[LIST];
  assert.equal((await w.at(CALL + 47.5 * HOUR).ask()).answer, "ready");
});

test("an address that goes on failing after the last look is asked again every 12 hours, and it is never said to be the last look", async () => {
  for (const [bad, pages] of [[LIST, { ...both, [LIST]: 500 }], [PAGE, { ...both, [PAGE]: 500 }], [PAGE, { ...both, [PAGE]: { status: 302, to: "https://example.com/x" } }]]) {
    const w = world(pages, { now: CALL + 35 * HOUR }), times = [];
    for (let t = CALL + 35 * HOUR, n = 0; t <= CALL + 14 * DAY; t += 10 * MIN) {
      const a = await w.at(t).ask();
      assert.equal(a.answer, "wait");
      const now = w.asked.filter((u) => u === bad).length;
      if (now > n) times.push((t - CALL) / HOUR);
      n = now;
    }
    const after = times.filter((h) => h >= 48);
    assert.equal(after[0], 48, "the last look itself is not put off by a try just before it");
    assert.ok(after.every((h, i) => !i || h - after[i - 1] >= 12), String(after));
    assert.ok(after.length > 20 && after.length <= 25, String(after.length));
    Object.assign(w.site, both);
    assert.equal((await w.at(CALL + 14 * DAY + 12 * HOUR).runs()).answer, "ready");
  }
});

test("no such list: said for 24 hours without asking again", async () => {
  const w = world({});
  assert.deepEqual(await w.ask(), { answer: "no_page" });
  assert.deepEqual(await w.at(LOOK + DAY - 1).ask("a99"), { answer: "no_page" });
  assert.equal(w.asked.length, 1);
  Object.assign(w.site, both);
  assert.equal((await w.at(LOOK + DAY + MIN).ask()).answer, "wait", "robots.txt is a day old too");
  assert.equal((await w.at(LOOK + DAY + 2 * MIN).ask()).answer, "ready");
});

test("robots.txt: read first, once a day, as a counted request; what it forbids is not asked", async () => {
  const w = world(both, { robots: false });
  // Three requests with 10 seconds between them do not fit into one call; the next finds the list there.
  assert.deepEqual(await w.ask(), { answer: "wait", found: true });
  assert.deepEqual(w.asked, [ROBOTS, LIST]);
  assert.equal((await w.at(LOOK + 5 * MIN).ask()).answer, "ready");
  assert.deepEqual(requestsOf(w.env).map((r) => r.kind), ["coverage", "coverage", "coverage"]);

  const no = world({ ...both, [ROBOTS]: "User-agent: *\nDisallow: /stocks/tst/transcripts/1003" });
  assert.deepEqual(await no.ask(), { answer: "disallowed" });
  assert.deepEqual(no.asked, [LIST]);

  const none = world({ ...both, [ROBOTS]: 404 }, { robots: false });
  await none.ask();
  assert.equal((await none.at(LOOK + 5 * MIN).ask()).answer, "ready", "no robots.txt forbids nothing");

  const broken = world({ ...both, [ROBOTS]: 500 }, { robots: false });
  for (const m of [0, 5, 25, 30]) assert.deepEqual(await broken.at(LOOK + m * MIN).ask(), { answer: "wait" });
  assert.deepEqual(broken.asked, [ROBOTS, ROBOTS], "again at the next half hour, and no page before it could be read");
});

test("every redirect has a slot of its own and never starts over; one that leaves the site is not followed", async () => {
  const B = `${SITE}/stocks/tst/transcripts/b/`, C = `${SITE}/stocks/tst/transcripts/c/`;
  const w = world({ ...both, [LIST]: { status: 301, to: "/stocks/tst/transcripts/b/" }, [B]: { status: 302, to: C }, [C]: both[LIST] });
  assert.deepEqual(await w.ask(), { answer: "wait" });
  assert.deepEqual(w.asked, [LIST, B]);
  assert.equal((await w.at(LOOK + 5 * MIN).ask()).answer, "ready");
  assert.deepEqual(w.asked, [LIST, B, C, PAGE]);
  assert.equal(requestsOf(w.env).length, 4);

  for (const to of ["https://example.com/x", "https://www.stockanalysis.com/x", "http://stockanalysis.com/x", "https://stockanalysis.com:8443/x"]) {
    const off = world({ ...both, [LIST]: { status: 302, to } });
    assert.deepEqual(await off.ask(), { answer: "wait" }, to);
    assert.deepEqual(off.asked, [LIST], to);
  }
  const barred = world({ ...both, [LIST]: { status: 302, to: "/pro/x" } });
  assert.deepEqual(await barred.ask(), { answer: "disallowed" });
  let n = 0;
  const loop = world({ [LIST]: { status: 302, to: `${LIST}?1` }, ...Object.fromEntries([1, 2, 3, 4].map((i) => [`${LIST}?${i}`, () => { n++; return { status: 302, to: `${LIST}?${i + 1}` }; }])) });
  for (const m of [0, 5, 10, 15, 20]) await loop.at(LOOK + m * MIN).ask();
  assert.equal(n, 3, "three redirects in all");
});

test("a 429 pauses both readers, also one on robots.txt, and the copy hears paused", async () => {
  for (const [pages, robots, asks] of [[{ ...both, [LIST]: { status: 429, retry: 3600 } }, true, LIST], [{ ...both, [ROBOTS]: { status: 429, retry: 3600 } }, false, ROBOTS], [{ ...both, [PAGE]: 403 }, true, PAGE]]) {
    const w = world(pages, { robots });
    assert.equal((await w.ask()).answer, "paused");
    assert.equal(w.asked.at(-1), asks);
    assert.equal(deskOf(w.env).level_by, "analysts");
    const n = w.asked.length;
    assert.equal((await w.at(LOOK + 5 * MIN).ask("a99")).answer, "paused");
    assert.equal(w.asked.length, n);
  }
});

test("a page that is out for two copies at the same time is waited for, not asked twice", async () => {
  const w = world(both, { copies: ["a00", "a99", "a77"] });
  const all = await Promise.all(["a00", "a99", "a77", "a00", "a99"].map((c) => w.ask(c)));
  assert.ok(all.every((a) => a.answer === "ready"));
  assert.deepEqual(w.asked, [LIST, PAGE]);
});

test("coverage first: a coverage look that got no slot goes before ten auxiliary names of another copy", async () => {
  const slugs = Array.from({ length: 10 }, (_, i) => `ts${i}`), others = Object.fromEntries(slugs.map((s) => [`${SITE}/stocks/${s}/transcripts/`, listHtml(s, [OLD])]));
  // An empty hour, where the space between two lists refuses it; and a full one: 8 of the main Zenith's requests, 4 auxiliary ones.
  for (const [mains, aux, first] of [[[], [], 1], [[50, 45, 40, 35, 30, 25, 20, 15], [57, 56, 55, 54], 0]]) {
    const w = world({ ...both, ...others });
    past(w.env, LOOK, "owner", mains);
    past(w.env, LOOK, "aux", aux);
    const ten = async (m) => { const n = w.asked.length; for (const s of slugs) await w.at(LOOK + m * MIN).ask("a00", { source: `stockanalysis:${s}`, priority: "aux" }); return w.asked.length - n; };
    assert.equal(await ten(0), first);
    assert.equal((await w.at(LOOK + MIN).ask("a99")).answer, "wait");
    assert.equal(await ten(5), 0, "a slot is free, and kept for coverage");
    assert.equal((await w.at(LOOK + 6 * MIN).ask("a99")).answer, "ready");
    assert.equal(await ten(11), 1, "the mark is over 6 minutes old");
  }
});

test("a copy on hold, a wrong token and a malformed question: no request, no slot, no mark", async () => {
  const w = world(both, { copies: ["a00", "a99", "a77"] });
  w.env.TEST_COPIES_ONLY = "on";
  for (const [method, args] of [["transcript", ASK], ["slot", { priority: "coverage" }], ["done", { status: "ok" }]]) {
    assert.deepEqual(await w.call("a77", method, args), { copy: "a77", hold: true });
    assert.equal(await w.call("a00", method, { ...args, token: TOKENS.a99 }), null);
  }
  const { lines } = await quiet(async () => {
    for (const over of [{ source: "stockanalysis:../x" }, { source: "example:tst" }, { call_start: "soon" }, { release_date: null }, { priority: "first" }, { period: 7 }]) await assert.rejects(w.ask("a00", over), /^Error: feed_error$/);
    await assert.rejects(w.call("a00", "slot", {}), /^Error: feed_error$/);
  });
  assert.doesNotMatch(lines.join("\n"), /a00|tst/);
  assert.deepEqual([w.asked, requestsOf(w.env), deskOf(w.env).coverage_mark_at], [[], [], null]);
  assert.equal((await w.ask("a00")).answer, "ready", "the test copies go on");
});

test("stopped by hand from the start: nothing goes out, robots.txt and pasted links included, and kept pages still answer", async () => {
  const env = feedEnv();
  assert.deepEqual([deskOf(env).stopped, deskOf(env).here_at], [1, null]);
  const w = world(both, { robots: false, desk: { stopped: 1 } });
  assert.deepEqual(await w.ask(), { answer: "stopped" });
  assert.deepEqual(await w.call("a00", "slot", { priority: "coverage" }), { answer: "stopped" });
  assert.deepEqual([w.asked, requestsOf(w.env), deskOf(w.env).coverage_mark_at], [[], [], null]);
  const kept = world(both);
  await kept.ask();
  setDesk(kept.env, { stopped: 1 });
  assert.equal((await kept.ask("a99")).answer, "ready");
  for (const [desk, answer] of [[{ here_at: iso(LOOK - 16 * MIN) }, "no_owner"], [{ owner_paused_until: iso(LOOK + 1) }, "paused"], [{ serve_from: iso(LOOK + 1) }, "wait"]]) {
    const x = world(both, { desk });
    assert.deepEqual([(await x.ask()).answer, x.asked.length], [answer, 0]);
  }
});

test("a made-up page counts as just read, goes to the test copies only, and stands beside the real one", async () => {
  const w = world(both, { copies: ["a00", "a99", "a77"] });
  const put = w.env.DB.db.prepare("INSERT INTO transcript_pages (url, test, kind, read_at, good_at, status, final_url, calls_json, title, h1, call_date, body, full_chars, truncated) VALUES (?1, 1, ?2, ?3, ?3, 'ok', ?1, ?4, 't', 'Earnings Call: Q3 2026', '2026-11-10', 'made-up text', 12, 0)");
  put.run(LIST, "list", iso(LOOK - 90 * DAY), JSON.stringify([{ url: PAGE, id: "1003", label: "Earnings Call: Q3 2026", date: "2026-11-10" }]));
  put.run(PAGE, "call", iso(LOOK - 90 * DAY), null);
  for (const c of ["a00", "a99"]) assert.equal((await w.ask(c)).text, "made-up text");
  assert.deepEqual((await w.ask("a00", { period: "FY2026Q2" })), { answer: "not_yet", next_at: iso(LOOK + 30 * MIN), last: false, found: false });
  assert.deepEqual(w.asked, []);
  assert.match((await w.ask("a77")).text, /^Operator: Made-up sentence/, "another copy gets the real page");
  assert.deepEqual(w.asked, [LIST, PAGE]);
  // A made-up list without its call page: nothing real is read in its place.
  w.env.DB.exec("DELETE FROM transcript_pages WHERE kind = 'call'");
  assert.equal((await w.ask("a00")).answer, "not_yet");
  assert.equal(w.asked.length, 2);
});

test("a pasted link: a slot brings robots.txt, and neither the link nor its page comes to the feed", async () => {
  const w = world(both), slot = (copy = "a00", priority = "coverage") => w.call(copy, "slot", { priority });
  assert.deepEqual(await slot(), { answer: "ok", robots: { status: "ok", text: w.site[ROBOTS] } });
  assert.deepEqual(await w.call("a00", "done", { status: "http_403", retryAfterMs: null }), { ok: true });
  assert.equal(deskOf(w.env).own_paused_until, null);
  // The redirect's own slot, for which the feed waits out the 10 seconds itself.
  const before = w.clock();
  assert.equal((await slot()).answer, "ok");
  assert.equal(w.clock() - before, 10 * SEC);
  await w.call("a00", "done", { status: "ok" });
  for (let i = 0; i < 3; i++) assert.deepEqual(await w.at(LOOK + (i + 1) * 5 * MIN).call("a99", "slot", { priority: "coverage" }), { answer: "wait" });
  assert.equal(deskOf(w.env).coverage_mark_at, null, "a paste leaves no mark");
  assert.equal((await w.ask("a99", { priority: "aux" })).answer, "ready", "and holds no auxiliary look back");
  assert.deepEqual(w.asked, [LIST, PAGE], "the feed asked nothing for the links");
  const wait = world(both, { desk: { coverage_mark_at: iso(LOOK) } });
  assert.equal((await wait.call("a00", "slot", { priority: "aux" })).answer, "wait");
  assert.equal((await wait.call("a00", "slot", { priority: "coverage" })).answer, "ok");
});

test("a pasted link without a fresh robots.txt, or after a pause: robots.txt is that request, and the link waits", async () => {
  const w = world(both, { robots: false }), slot = () => w.call("a00", "slot", { priority: "coverage" });
  assert.deepEqual(await slot(), { answer: "wait" });
  assert.deepEqual([w.asked, requestsOf(w.env).map((r) => r.kind)], [[ROBOTS], ["paste"]]);
  assert.equal((await w.at(LOOK + 5 * MIN).call("a00", "slot", { priority: "coverage" })).answer, "ok");
  await w.call("a00", "done", { status: "http_429", retryAfterMs: 20 * MIN });
  assert.deepEqual(await slot(), { answer: "paused" });
  w.at(LOOK + 70 * MIN);
  assert.deepEqual(await slot(), { answer: "wait" });
  assert.deepEqual(w.asked, [ROBOTS, ROBOTS]);
  assert.equal((await w.at(LOOK + 75 * MIN).call("a00", "slot", { priority: "coverage" })).answer, "ok");
  // A block on that robots.txt is the site's word to everybody, not to the link.
  const shut = world({ ...both, [ROBOTS]: 403 }, { robots: false });
  assert.deepEqual(await shut.call("a00", "slot", { priority: "coverage" }), { answer: "paused" });
  assert.notEqual(deskOf(shut.env).own_paused_until, null);
});

test("a caller that has gone: the work is handed on, so that the page is stored", async () => {
  const { transcript } = await import("../feed/src/transcripts.js");
  const w = world(both), kept = [];
  const a = await w.time.run(() => transcript(w.env, { copy: "a00" }, { ...ASK, token: TOKENS.a00 }, { clock: w.clock, sleep: w.time.sleep, later: (p) => kept.push(p),
    fetchImpl: async (u) => new Response(both[u]) }));
  assert.equal(a.answer, "ready");
  assert.equal(kept.length, 1);
  assert.equal((await kept[0]).answer, "ready");
});
