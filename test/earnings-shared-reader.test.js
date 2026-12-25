// The main Zenith and two private copies read one call transcripts' website together: the real earnings stage of each
// (earnings-tick.js), the real desk and shared reader between them (feed/src), and a made-up website that answers all three. Time is
// made up and moves only when everybody waits, so runs that fall in one minute do cross. Companies and pages are invented.
//   SR-1  a busy evening: everybody gets every call; 15 requests in any 60 minutes, 10 seconds apart; a page is read once for both copies
//   SR-2  the same with a desk that does not answer 1 call in 10: each request it missed is in the count after the next check-in, once
//   SR-3  a block that either reader sees stops both; a terms pause and a block at the same time end one by one
//   SR-4  the main Zenith waited once and has nothing left to ask: the copies are not kept waiting for it
//   SR-5  the main Zenith stops: the copies hear so, read nothing, and one alarm says it   SR-6 pasted links
//   SR-7  a desk that only says wait: the main Zenith reads by itself after an hour and the alarm says so, both until the first ok
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, newsDb, zenithDb } from "./helpers/worker-env.js";
import { copyDbs } from "./helpers/copy-dbs.js";
import { insertRow, rows, sha256 } from "./helpers/earnings-fixtures.js";
import { TOKENS, binding, feedEnv, iso, quiet } from "./helpers/feed.js";
import { HOUR, MIN, SITE, callHtml, listHtml, most, past, pathOf, requestsOf, setDesk, virtualTime } from "./helpers/feed-site.js";
import { numbers } from "./helpers/feed-days.js";
import * as desk from "../feed/src/desk.js";

hookJsonImports();
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { earningsAdmin } = await import("../worker/src/earnings-admin.js");
const { sitePage } = await import("../worker/src/earnings-net.js");
const { opsHealth } = await import("../worker/src/ops-health.js");
const { makeGuard } = await import("../worker/src/copy-guard.js");
const { goodAnswer, judgeReader } = await import("../ops/src/rules.js");

const SEC = 1000, DAY = "2026-11-10", OPEN = Date.parse("2026-11-10T18:00:00.000Z"); // 13:00 in New York
const TERMS = { until: "9999-12-31T00:00:00Z", reason: "terms_changed" }, OPS = "syn-ops-token".padEnd(43, "0");
// The database of the news monitor, as far as the health answer reads it.
const news = () => { const db = newsDb(); db.exec("CREATE TABLE source_state (key TEXT PRIMARY KEY, last_polled TEXT, last_ok TEXT, last_attempt TEXT, next_poll_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT)"); return db; };
const COPIES = ["a00", "a99"], q = (z, sql, ...a) => z.env.DB.rows(sql, ...a).map((r) => ({ ...r }));

// One website, one feed, three Zeniths. calls: [{ slug, who: { owner|a00|a99: "coverage"|"aux" }, start, listed }].
// fails: the share of the main Zenith's calls to the desk that get no answer; half of those arrived.
async function world(calls, fn, { fails = 0, seed = 1 } = {}) {
  const rnd = numbers(seed), time = virtualTime(OPEN), { clock, sleep, run } = time, RealDate = globalThis.Date;
  const log = [], answers = [], blocks = [], feed = feedEnv();
  setDesk(feed, { stopped: 0 });
  for (const [i, c] of calls.entries()) Object.assign(c, { id: 1001 + i, date: DAY });
  const fetchAs = (who) => async (url) => {
    const r = { who, url: String(url), start: clock(), end: null, status: 200 };
    log.push(r);
    await sleep(Math.round(rnd.between(200, 2500)));
    r.end = clock();
    if (blocks.length && (!blocks[0].who || blocks[0].who === who)) { const b = blocks.shift(); r.status = b.status; return new Response("", { status: b.status, headers: b.headers ?? {} }); }
    if (r.url === `${SITE}/robots.txt`) return new Response("User-agent: *\nDisallow: /pro/", { headers: { "content-type": "text/plain" } });
    const html = (s) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8" } });
    const c = calls.find((x) => r.url.startsWith(`${SITE}/stocks/${x.slug}/transcripts/`));
    if (c && r.url === `${SITE}/stocks/${c.slug}/transcripts/`) return html(listHtml(c.slug, r.start >= c.listed ? [c] : []));
    if (c && r.url === SITE + pathOf(c.slug, c) && r.start >= c.listed) return html(callHtml(c, { title: `${c.slug.toUpperCase()} Example Corp. (${c.slug.toUpperCase()}) Q3 2026 Earnings Call Transcript` }));
    r.status = 404;
    return new Response("", { status: 404 });
  };
  const missed = [], heard = []; // calls to the desk that got no answer; the times of the check-ins that got one
  const reach = (name, f) => async (...a) => {
    if (rnd() < fails) { missed.push(name); if (rnd() < 0.5) await f(...structuredClone(a)); throw new Error("no answer"); }
    if (name === "here") heard.push(clock());
    return structuredClone(await f(...structuredClone(a)));
  };
  const READER_DESK = Object.fromEntries(Object.entries({ slot: () => desk.slot(feed, { now: clock() }), done: (s, ms) => desk.done(feed, s, ms, { now: clock() }),
    here: (r) => desk.here(feed, r, { now: clock() }), resume: () => desk.resume(feed, { now: clock() }) }).map(([k, f]) => [k, reach(k, f)]));
  const zenith = (id, i) => {
    const env = id === "owner" ? { DB: zenithDb(), NEWS: news(), READER_DESK, OPS_TOKEN: OPS } : { ...copyDbs(id), COPY_ID: id, FEED_TOKEN: TOKENS[id], EARNINGS_MS: "50000", OPS_TOKEN: OPS };
    if (id !== "owner") {
      const b = binding(feed, id, { clock, sleep, fetchImpl: fetchAs(id) });
      env.FEED = { ...b, transcript: async (args) => { const a = await b.transcript(args); answers.push({ copy: id, at: clock(), ...a }); return a; } };
    }
    Object.assign(env, { EARNINGS: "detect", CONTACT_EMAIL: "ops@example.com" });
    for (const [key, value] of [["cursor_cov", "0"], ["cursor_aux", "0"], ["terms_next_at", iso(OPEN + 30 * 24 * HOUR)]]) insertRow(env.DB, "earnings_state", { key, value });
    for (const c of calls.filter((x) => x.who[id])) {
      const T = c.slug.toUpperCase(), coverage = c.who[id] === "coverage", names = { pipeline: c.who[id], subject: coverage ? T : `${c.slug}_example` };
      const watch_id = insertRow(env.DB, "earnings_watch", rows.watch({ ...names, display_name: `${T} Example Corp.`, ticker: T, cik: String(c.id).padStart(10, "0"), source_keys_json: `["${c.slug}"]`,
        aliases_json: `["${T} Example"]`, ir_hosts_json: "[]", transcript_source: `stockanalysis:${c.slug}`, transcript_status: "ok" }));
      insertRow(env.DB, "earnings_events", rows.event({ watch_id, ...names, release_at: iso(c.start - 25 * MIN), release_src: "sec", call_at: iso(c.start), call_at_source: "release",
        poll_next_at: iso(c.start + (id === "owner" ? 30 : 90) * MIN) }));
    }
    const z = { id, env, on: true, fetch: fetchAs(id) };
    z.tick = () => earningsTick(env, { now: clock(), fetchImpl: z.fetch, sleep, random: rnd });
    z.every = (from, to) => run(async () => { for (let at = from + i * MIN; at < to; at += 5 * MIN) { if (clock() < at) await sleep(at - clock()); if (z.on) await z.tick(); } });
    z.health = () => opsHealth(env, { client: "zenith-ops", ...(id === "owner" ? {} : { copy: id }) }, { token: OPS }, { now: clock(), ...(id === "owner" ? {} : { guard: makeGuard(id).copyGuard }) });
    z.texts = () => q(z, "SELECT e.subject, t.kind, t.url, t.sha256, t.body FROM earnings_texts t JOIN earnings_events e ON e.id = t.event_id ORDER BY t.url");
    z.kept = () => JSON.parse(q(z, "SELECT value FROM earnings_state WHERE key = 'desk'")[0]?.value ?? "null");
    return z;
  };
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock()); } static now() { return clock(); } };
  try {
    // Two of the three fall in one minute.
    const z = { owner: zenith("owner", 0), a00: zenith("a00", 0), a99: zenith("a99", 1) }, all = Object.values(z);
    const go = (to) => { const from = Math.ceil(clock() / (5 * MIN)) * 5 * MIN; return Promise.all(all.map((x) => x.every(from, to))); };
    const { out, lines } = await quiet(() => fn({ ...z, all, go, feed, log, answers, blocks, missed, heard, clock, run, sleep }));
    assert.deepEqual(lines, [], "nothing is logged, and nothing failed");
    return out;
  } finally { globalThis.Date = RealDate; }
}
const byCopies = (log) => log.filter((r) => COPIES.includes(r.who));
// What the site saw, oldest first. While the desk answers: 15 in any 60 minutes with a copy's request in them, and the space between
// two. heard (check-ins): a copy reads only when at most 11 went before it in that hour, all but those the desk could not know of yet.
function check(log, heard = null) {
  const all = log.toSorted((a, b) => a.start - b.start), theirs = byCopies(all).map((r) => r.start);
  if (!heard) assert.ok(most(all.map((r) => r.start), HOUR, theirs) <= 15, "15 in any 60 minutes with a copy's request");
  else for (const t of theirs) {
    const known = heard.filter((h) => h <= t).at(-1);
    assert.ok(all.filter((r) => r.start < t && r.start > t - HOUR && (COPIES.includes(r.who) || r.start < known)).length <= 11);
  }
  assert.ok(most(theirs, HOUR) <= 7);
  if (!heard) for (let i = 1; i < all.length; i++) {
    const gap = all[i].start - all[i - 1].end;
    assert.ok(gap >= (COPIES.includes(all[i].who) ? 10 * SEC : 3 * SEC), `${all[i].who} ${gap} ms after ${all[i - 1].who}`);
  }
  return all;
}
const evening = () => {
  const at = (h, m) => Date.parse(`${DAY}T${String(h).padStart(2, "0")}:${m}:00.000Z`), one = (slug, start, who, after = 100) => ({ slug, start, who, listed: start + after * MIN });
  return [
    ...Array.from({ length: 20 }, (_, i) => one(`ow${"abcdefghijklmnopqrst"[i]}`, at(21, "30"), { owner: i % 3 ? "coverage" : "aux" }, 85 + i * 6)),
    one("both", at(21, "30"), { a00: "coverage", a99: "aux" }), one("all", at(21, "30"), { owner: "coverage", a00: "coverage", a99: "coverage" }),
    ...COPIES.flatMap((c, k) => Array.from({ length: 5 }, (_, i) => one(`c${"xy"[k]}${"abcde"[i]}`, at(i ? 21 : 13, "30"), { [c]: i === 2 ? "aux" : "coverage" }))),
  ];
};
const wants = (calls, id) => calls.filter((c) => c.who[id]).map((c) => SITE + pathOf(c.slug, c)).sort();

for (const [name, fails] of [["SR-1: a busy evening of all three", 0], ["SR-2: the same, and the desk does not answer 1 call in 10", 0.1]]) {
  test(`${name}: every call is found, and the site sees no more than it should`, async () => {
    const calls = evening();
    await world(calls, async (w) => {
      await w.go(OPEN + 14 * HOUR);
      for (const z of w.all) assert.deepEqual(z.texts().map((t) => t.url), wants(calls, z.id), z.id);
      check(w.log, fails ? w.heard : null);
      if (!fails) assert.equal(most(w.log.map((r) => r.start).toSorted((a, b) => a - b), HOUR, byCopies(w.log).map((r) => r.start)), 15, "the limit is reached");
      assert.ok(byCopies(w.log).length > 20 && w.log.length - byCopies(w.log).length > 20, "both read");
      assert.ok(Math.min(...byCopies(w.log).map((r) => r.start)) >= OPEN + HOUR, "the copies' reading begins an hour after the first check-in");
      assert.equal(w.missed.length > 5, fails > 0);
      // One request, two copies, the same bytes; the main Zenith reads for itself.
      for (const slug of ["both", "all"]) {
        const c = calls.find((x) => x.slug === slug), url = SITE + pathOf(slug, c), got = COPIES.map((id) => w[id].texts().find((t) => t.url === url));
        assert.equal(byCopies(w.log).filter((r) => r.url === url && r.status === 200).length, 1, slug);
        assert.deepEqual(got.map((t) => t.sha256), [sha256(got[0].body), got[0].sha256]);
        assert.ok(got[0].body.includes(`about the widgets of ${c.id}.`));
      }
      // Nothing of a copy stands in the feed: who asked, for which event, in which list.
      const held = ["transcript_pages", "desk_requests", "desk"].map((t) => JSON.stringify(w.feed.DB.rows(`SELECT * FROM ${t}`))).join("\n");
      for (const word of [...COPIES, ...Object.values(TOKENS), "FY2026Q3", "_example"]) assert.ok(!held.includes(word), word);
      for (const z of w.all) assert.ok(goodAnswer(await z.health(), z.id === "owner" ? null : z.id));
    }, { fails, seed: 5 });
  });
}

test("SR-2: every request the desk missed is in its count after a check-in it heard, and none twice", async () => {
  await world(evening(), async (w) => {
    for (let h = 4; h < 7; h++) { // while everybody reads
      await w.go(OPEN + h * HOUR);
      const failed = w.missed.length;
      do { await w.run(() => w.sleep(5 * MIN)); await w.run(() => w.owner.tick()); } while (w.owner.kept()?.unconfirmed.length || w.missed.length === failed && w.missed.length < 3);
      const from = w.clock() - 90 * MIN, seen = w.log.filter((r) => r.who === "owner" && r.start > from), counted = requestsOf(w.feed).filter((r) => r.kind === "owner" && Date.parse(r.at) > from);
      assert.ok(seen.length > 0);
      for (const r of seen) assert.equal(counted.filter((c) => Math.abs(Date.parse(c.at) - r.start) <= 3 * SEC).length, 1, `${r.url} at ${iso(r.start)}`);
    }
  }, { fails: 0.1, seed: 8 });
});

test("SR-3: a 429 to either reader stops both, and a terms pause and a block end one by one", async () => {
  for (const who of ["owner", "a00"]) {
    const start = OPEN + 3 * HOUR, one = (slug, w) => ({ slug, start, who: w, listed: start + 95 * MIN });
    await world([one("owa", { owner: "coverage" }), one("owb", { owner: "coverage" }), one("cxa", { a00: "coverage" }), one("cxb", { a00: "coverage" }), one("cya", { a99: "coverage" })], async (w) => {
      w.blocks.push({ who, status: 429, headers: { "retry-after": "7200" } });
      await w.go(start + 2.5 * HOUR);
      const hit = w.log.find((r) => r.status === 429), after = w.log.filter((r) => r.start > hit.end && r.start < hit.end + 2 * HOUR);
      assert.deepEqual(after, [], "no request of anybody for as long as it said");
      assert.equal(w.owner.kept()[who === "owner" ? "own" : "desk"].reason.startsWith("http_429"), true);
      if (who === "owner") return;
      // While that block runs, the main Zenith's own pause for new terms begins.
      const host = "stockanalysis.com", resume = async (body) => (await earningsAdmin(w.owner.env, { action: "host_resume", host, ...body })).json();
      w.owner.env.DB.db.prepare("UPDATE earnings_hosts SET paused_until = ?, pause_reason = ? WHERE host = ?").run(TERMS.until, TERMS.reason, host);
      if (!q(w.owner, "SELECT 1 FROM earnings_hosts").length) insertRow(w.owner.env.DB, "earnings_hosts", rows.host({ paused_until: TERMS.until, pause_reason: TERMS.reason, hour_key: null, hour_count: 0 }));
      const n = w.log.length;
      await w.go(w.clock() + 20 * MIN);
      const word = () => w.answers.at(-1).answer;
      assert.deepEqual([w.log.length, word(), w.owner.kept().own.reason], [n, "paused", "terms_changed"]);
      const first = await resume({});
      assert.deepEqual([first.pauses.own, first.pauses.desk.reason.startsWith("http_429")], [null, true], "only the terms pause");
      await w.go(w.clock() + 10 * MIN);
      assert.deepEqual([w.log.length, word()], [n, "paused"], "the block still holds for all");
      assert.deepEqual((await resume({ desk: true })).pauses, { own: null, desk: null });
      await w.go(w.clock() + 4 * HOUR);
      assert.deepEqual(w.all.map((z) => z.texts().length), [2, 2, 1], "and then everybody gets the rest");
      check(w.log);
    });
  }
});

test("SR-4: a full hour makes the main Zenith wait once, for a link sent to Add news: the copies do not wait for its next request", async () => {
  const start = OPEN + 3 * HOUR;
  await world([{ slug: "cxa", start, who: { a00: "coverage" }, listed: start + 95 * MIN }], async (w) => {
    await w.go(start);
    past(w.feed, w.clock(), "owner", Array.from({ length: 14 }, (_, i) => 5 + i)); past(w.feed, w.clock(), "aux", 4);
    const got = await w.run(() => sitePage(w.owner.env, `${SITE}/stocks/tst/transcripts/1-q3-2026/`, { now: w.clock(), fetchImpl: w.owner.fetch, sleep: w.sleep }));
    assert.notEqual(got?.status, "ok");
    assert.deepEqual([w.log, Boolean(w.owner.kept().waiting_since)], [[], true]);
    await w.go(start + 3 * HOUR);
    assert.equal(w.a00.texts().length, 1);
    assert.equal(w.owner.kept().waiting_since, null);
  });
});

test("SR-5: the main Zenith stops: no copy reads, no call is given up, and after six hours one alarm says why", async () => {
  const start = OPEN + 3 * HOUR, call = (slug, who) => ({ slug, start, who, listed: start + 95 * MIN });
  await world([call("cxa", { a00: "coverage" }), call("cya", { a99: "aux" })], async (w) => {
    await w.go(start);
    w.owner.on = false;
    await w.go(start + 7 * HOUR);
    assert.deepEqual([w.log, new Set(w.answers.map((a) => a.answer))], [[], new Set(["no_owner"])]);
    await w.go(start + 8 * HOUR + 10 * MIN);
    const asked = [];
    for (const id of ["owner", ...COPIES]) { const copy = id === "owner" ? null : id, a = await w[id].health(); assert.ok(goodAnswer(a, copy)); asked.push({ copy, a }); }
    assert.deepEqual(asked.map((x) => x.a.earnings.stuck?.cause ?? null), [null, 5, 5]);
    assert.ok(judgeReader(asked, w.clock()), "one alarm for all");
    // Back again: an hour after its first check-in the copies read, and both calls are found.
    w.owner.on = true;
    const back = w.clock();
    await w.go(back + 3 * HOUR);
    assert.ok(w.log[0].start >= back + HOUR);
    assert.deepEqual(COPIES.map((id) => w[id].texts().length), [1, 1]);
    assert.deepEqual((await w.a00.health()).earnings.stuck, null);
  });
});

test("SR-6: a pasted link: the copy reads it itself in a place of its own, and the feed learns no address", async () => {
  const start = OPEN + 3 * HOUR, calls = [{ slug: "cxa", start, who: { a00: "coverage" }, listed: start + 30 * MIN }];
  await world(calls, async (w) => {
    await w.go(start + 35 * MIN);
    const url = SITE + pathOf("cxa", calls[0]);
    insertRow(w.a00.env.DB, "earnings_actions", rows.action({ event_id: 1, action: "paste_url", via: "app", at: iso(w.clock()), url, kind: "transcript", value: null }));
    await w.go(start + HOUR);
    assert.deepEqual(q(w.a00, "SELECT value FROM earnings_actions WHERE action = 'paste_result'"), [{ value: "stored" }]);
    assert.deepEqual(w.log.map((r) => [r.who, r.url]), [["a00", `${SITE}/robots.txt`], ["a00", url]]);
    check(w.log);
    assert.deepEqual(requestsOf(w.feed).map((r) => [r.kind, Boolean(r.ended_at)]), [["paste", true], ["paste", true]]);
    assert.ok(!JSON.stringify(w.feed.DB.rows("SELECT * FROM transcript_pages")).includes("cxa"));
    assert.equal(w.a00.texts()[0].body.includes(`about the widgets of ${calls[0].id}.`), true);
  });
});

test("SR-7: a desk that says only wait to the main Zenith: silent for an hour, then it reads by itself and the alarm says so, until the first ok", async () => {
  const start = OPEN + 3 * HOUR, call = (slug, at) => ({ slug, start: at, who: { owner: "coverage" }, listed: at + 20 * MIN });
  await world([call("owa", start), call("owb", start + 4 * HOUR)], async (w) => {
    const slot = w.owner.env.READER_DESK.slot, stuck = async () => (await w.owner.health()).earnings.stuck, alarm = async () => judgeReader([{ copy: null, a: await w.owner.health() }], w.clock());
    let silent = true;
    w.owner.env.READER_DESK.slot = async () => (silent ? "wait" : slot());
    await w.go(start + 85 * MIN); // its first question comes half an hour after the call
    assert.deepEqual([w.log, w.owner.texts(), await stuck(), Boolean(w.owner.kept().waiting_since)], [[], [], null, true]);
    assert.ok(!await alarm());
    await w.go(start + 2.5 * HOUR);
    assert.equal(w.owner.texts().length, 1, "read without the desk");
    assert.ok(Math.min(...w.log.map((r) => r.start)) >= start + 90 * MIN);
    assert.deepEqual([(await stuck())?.cause, Boolean(await alarm())], [4, true]);
    silent = false;
    await w.go(start + 6 * HOUR); // the next call: the desk lets it read
    assert.equal(w.owner.texts().length, 2);
    assert.deepEqual([w.owner.kept().waiting_since, w.owner.kept().alone_since, await stuck(), Boolean(await alarm())], [null, null, null, false]);
  });
});
