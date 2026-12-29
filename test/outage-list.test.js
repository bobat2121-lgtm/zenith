// The list of news sources that are out (source-health.js, outage-list.js, portal-outages.js, scripts/outage-list.mjs): what
// counts as out, the words, one line a website, never "nothing is out" over a state that was not read, one saved list a day at
// 17:00 New York time in both halves of the year, a copy's own sources only, and the joined list. Made-up rows only.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hookJsonImports, zenithDb, newsDb, FakeD1, TOKENS, request } from "./helpers/worker-env.js";
import { DIAG_SQL, MANAGED_CONFIG_SQL, MANAGED_HEALTH_SQL, addManagedConfig } from "./helpers/news-ops.js";
import { mirrorDb } from "./helpers/feed.js";
import { spyDb, sessionEnv, sessionCookie, pfetch } from "./helpers/portal.js";
import { FAKE_TOKENS, copyFolder, dropTemp, editJson, tempDir } from "./helpers/copies.js";

hookJsonImports();
after(dropTemp);
const H = await import("../worker/src/source-health.js");
const L = await import("../worker/src/outage-list.js");
const { placeOf } = await import("../worker/src/domain.js");
const S = await import("../scripts/outage-list.mjs");
const worker = (await import("../worker/src/index.js")).default;
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FIVE = Date.parse("2026-01-06T22:00:00.000Z"); // 17:00 Eastern, standard time
const FINE = /No source is out/;
const iso = (ms) => new Date(ms).toISOString();
const KEYS = Object.keys(COVERED.sources);
const quiet = async (fn) => { const { warn, log, error } = console; console.warn = console.log = console.error = () => {}; try { return await fn(); } finally { Object.assign(console, { warn, log, error }); } };

// The main Zenith's collectors: `main` source_state rows (url: the address the collector asked for), `managed` { key: { url, ...row } } of the second one.
const well = (now) => ({ last_ok: iso(now - 5 * MIN), last_attempt: iso(now - 5 * MIN), next_poll_at: iso(now + 5 * MIN), fail_count: 0, last_error: null });
const fails = (now, since, error = "html 403", n = 9) => ({ last_ok: since === null ? null : iso(since), last_attempt: iso(now - 3 * MIN), next_poll_at: iso(now + 5 * MIN), fail_count: n, last_error: error });
const COLS = ["last_ok", "last_attempt", "next_poll_at", "fail_count", "last_error"];
const put = (db, table, key, r) => db.db.prepare(`INSERT INTO ${table} (key, ${COLS.join(", ")}) VALUES (?, ?, ?, ?, ?, ?)`).run(key, ...COLS.map((c) => r[c]));
function news(now, main = {}, managed = {}, { tick = now - MIN } = {}) {
  const db = newsDb();
  db.exec("CREATE TABLE source_state (key TEXT PRIMARY KEY, last_polled TEXT, last_ok TEXT, fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, last_attempt TEXT, next_poll_at TEXT)");
  db.exec(DIAG_SQL); db.exec(MANAGED_CONFIG_SQL); db.exec(MANAGED_HEALTH_SQL);
  db.exec("CREATE TABLE universe_collector_status (id INTEGER PRIMARY KEY CHECK(id=1), last_tick TEXT)");
  for (const [key, r] of Object.entries({ [KEYS[0]]: well(now), ...main })) {
    put(db, "source_state", key, r);
    if (r.url) db.db.prepare("INSERT INTO source_diagnostics (key, polled_at, ok, request_url) VALUES (?, ?, 0, ?)").run(key, iso(now), r.url);
  }
  const second = { managed_well: { url: "https://well.example.com/news", ...well(now) }, ...managed };
  addManagedConfig(db, 1, Object.entries(second).map(([key, r]) => ({ key, name: r.name ?? key, endpoint: r.url })));
  for (const [key, r] of Object.entries(second)) put(db, "universe_managed_health", key, r);
  db.db.prepare("INSERT INTO universe_collector_status (id, last_tick) VALUES (1, ?)").run(iso(tick));
  return db;
}
const env = (NEWS, extra = {}) => ({ DB: zenithDb(), NEWS, ...TOKENS, ...extra });
const listed = async (NEWS, now) => quiet(() => L.outagesNow({ NEWS }, now));

test("an address as a person reads it", () => {
  for (const [url, want] of [["https://www.example.com/newsroom/", "example.com/newsroom"], ["https://example.com", "example.com"], ["data.example.com", "data.example.com"], ["https://example.com/feed.xml", "example.com"],
    ["https://example.com/search?key=abc", "example.com"], ["https://user:pw@example.com/news", "example.com/news"], [`https://example.com/${"a".repeat(60)}`, "example.com"], ["https://s3.amazonaws.com/x", null], ["ftp://example.com/x", null], ["", null], [null, null], ["not an address", null]])
    assert.equal(placeOf(url), want, String(url));
});

test("the address file in this public repo is empty: only a private copy's own build fills it", () => {
  const text = readFileSync(new URL("../worker/src/source-places.json", import.meta.url), "utf8"), file = JSON.parse(text);
  assert.deepEqual([Object.keys(file).sort(), file.places], [["generated_from", "places"], {}]);
  assert.doesNotMatch(text, /https?:|www\./);
  // A copy's filled one: its address stands in the line, and a source it lacks keeps its name.
  const row = (key) => [key, { lane: "feed", state: "fault", name: `Test ${key}`, fail_count: 9, error: "html 403", last_ok: iso(FIVE - 2 * DAY) }];
  assert.deepEqual(L.listOf({ lanes: { feed: "ok" }, seen: new Map([row("src_a"), row("src_b")]) }, FIVE, { places: { src_a: "a.example.com/news" } }).out.map((o) => o.place), ["Test src_b", "a.example.com/news"]);
});

test("the main Zenith takes a source's address from the collector, without its query; one without an address shows its name", async () => {
  const [, A, B, C, D] = KEYS, out = (days, url) => ({ ...fails(FIVE, FIVE - days * DAY), url });
  const NEWS = news(FIVE, { [A]: out(2, "https://www.example.com/newsroom?key=abc&q=words"), [B]: out(3, "https://b.example.com/news/"), [C]: out(4), [D]: out(5, "not an address") });
  const l = await listed(NEWS, FIVE), said = (at) => ` - site refuses our reader (403) - out since ${at}, 5pm.`;
  assert.deepEqual(l.out.map((o) => o.line), [`example.com${said("Jan 4")}`, `b.example.com/news${said("Jan 3")}`, `${H.mainName(C)}${said("Jan 2")}`, `${H.mainName(D)}${said("Jan 1")}`]);
  assert.doesNotMatch(JSON.stringify(l), /key=|abc|words|\?/);
  // The addresses cannot be read: every source is still there, by its name.
  NEWS.exec("DROP TABLE source_diagnostics");
  const bare = await listed(NEWS, FIVE);
  assert.deepEqual([bare.complete, bare.checked, bare.out.flatMap((o) => o.keys)], [true, l.checked, [A, B, C, D]]);
  assert.deepEqual(bare.out.map((o) => o.place), [A, B, C, D].map(H.mainName));
});

test("the owner's line: address, reason with its code, and since when in New York", async () => {
  const l = await listed(news(FIVE, {}, {
    m_a: { url: "https://www.example.com/newsroom", ...fails(FIVE, Date.parse("2025-12-26T08:10:00Z"), "Source returned HTTP 403.") },
    m_b: { url: "https://b.example.com/news", ...fails(FIVE, FIVE - 3 * DAY, "Page exceeds the 1 MB source limit; use its RSS feed.") },
    m_c: { url: "https://c.example.com/news", ...fails(FIVE, FIVE - 4 * DAY, "No usable releases found. This page needs another feed URL.") },
    m_d: { url: "https://d.example.com/feed", ...fails(FIVE, FIVE - 5 * DAY, "rss 404") },
    m_e: { url: "https://e.example.com", ...fails(FIVE, Date.parse("2026-01-06T15:00:00Z"), "timeout") }, // 10:00 the same day
  }), FIVE);
  assert.deepEqual(l.out.map((o) => o.line), ["e.example.com - site not answering - out since 10am.",
    "b.example.com/news - page too large for our reader - out since Jan 3, 5pm.",
    "c.example.com/news - page answers but our reader finds nothing - out since Jan 2, 5pm.",
    "d.example.com/feed - page moved or gone (404) - out since Jan 1, 5pm.",
    "example.com/newsroom - site refuses our reader (403) - out since Dec 26, 3:10am."]);
  assert.equal(L.linesOf(l).at(-1).startsWith("5 of 7 sources out."), true);
  assert.equal(L.sinceText(Date.parse("2025-01-02T17:04:00Z"), FIVE), "Jan 2 2025, 12:04pm", "a year ago: with the year");
  assert.doesNotMatch(JSON.stringify(l), /another feed URL|1 MB/, "no error text leaves");
});

test("out: 24 hours without a good read, or three failed tries and two hours the same day; one missed read or no news is not", async () => {
  const at = async (r) => (await listed(news(FIVE, {}, { x: { url: "https://x.example.com", ...r } }), FIVE));
  assert.equal((await at(fails(FIVE, FIVE - 25 * HOUR, "html 500", 1))).out.length, 1);
  assert.equal((await at(fails(FIVE, FIVE - 2 * HOUR, "html 500", 3))).out.length, 1);
  for (const r of [fails(FIVE, FIVE - 119 * MIN, "html 500", 9), fails(FIVE, FIVE - 20 * HOUR, "html 500", 2)]) {
    const l = await at(r);
    assert.deepEqual([l.out.length, l.watched], [0, 1]);
    assert.match(L.linesOf(l)[0], /^No source is out\. 3 sources checked\. 1 source failed or missed the last read/, "and it is said");
  }
  // Read once a day, well, nothing new since long ago.
  const daily = await at({ last_ok: iso(FIVE - 23 * HOUR), last_attempt: iso(FIVE - 23 * HOUR), next_poll_at: iso(FIVE + HOUR), fail_count: 0, last_error: null });
  assert.deepEqual([daily.out.length, daily.watched], [0, 0]);
  // Never read once and failing: out, and the time is not made up.
  const never = await listed(news(FIVE, { [KEYS[1]]: fails(FIVE, null, "timeout", 4) }), FIVE);
  assert.match(never.out[0].line, /site not answering - out since it was added\.$/);
  assert.deepEqual([never.out[0].since, never.out[0].keys], [null, [KEYS[1]]]);
  // A source that was taken out of the lists is not one of ours any more.
  assert.equal((await listed(news(FIVE, { gone_long_ago: { ...fails(FIVE, FIVE - 30 * DAY), last_attempt: iso(FIVE - 9 * DAY) } }), FIVE)).out.length, 0);
});

test("a source that was never read once is out when it needs a key, or when nobody tried it for a day", async () => {
  const never = { ...well(FIVE), last_ok: null }, old = iso(FIVE - 20 * DAY);
  const main = async (r) => listed(news(FIVE, { [KEYS[1]]: r }), FIVE), second = async (r) => listed(news(FIVE, {}, { x: { url: "https://x.example.com/news", ...r } }), FIVE);
  for (const [r, re] of [[{ ...never, last_error: "disabled: needs TEST_KEY" }, / - needs a key - out since it was added\.$/],
    [{ ...never, last_attempt: old, next_poll_at: old, fail_count: 2, last_error: "html 403" }, / - site refuses our reader \(403\) - out since it was added\.$/],
    [{ ...never, last_attempt: old, next_poll_at: old }, / - we stopped reading it - out since it was added\.$/],
    [{ ...never, last_attempt: old, next_poll_at: null }, / - we stopped reading it - out since it was added\.$/]])
    for (const l of [await main(r), await second(r)]) {
      assert.equal(l.out.length, 1, JSON.stringify(r));
      assert.match(l.out[0].line, re);
      assert.equal(l.out[0].since, null, "no time is made up");
      assert.doesNotMatch(L.linesOf(l).join("\n"), FINE);
    }
  // Its first tries, today: said in the closing line, not out yet.
  const l = await main({ ...never, last_attempt: iso(FIVE - 10 * MIN), fail_count: 2, last_error: "timeout" });
  assert.deepEqual([l.out.length, l.watched], [0, 1]);
  // Since when: the earlier of what the caller kept and what the row proves.
  const row = { ...never, last_attempt: iso(FIVE - 2 * DAY), next_poll_at: iso(FIVE - DAY), fail_count: 1, last_error: "timeout" };
  for (const [first, want] of [[{}, 2], [{ [KEYS[1]]: iso(FIVE - 5 * DAY) }, 5], [{ [KEYS[1]]: iso(FIVE - DAY) }, 2]])
    assert.equal((await quiet(() => H.readHealth({ NEWS: news(FIVE, { [KEYS[1]]: row }) }, FIVE, first))).first[KEYS[1]], iso(FIVE - want * DAY));
});

test("one line for the sources of one website with one reason; the newest break in it is said", async () => {
  const at = (days, path, error) => ({ url: `https://shared.example.com/${path}`, name: `Town ${path}`, ...fails(FIVE, FIVE - days * DAY, error) });
  const l = await listed(news(FIVE, {}, { a: at(9, "a"), b: at(9, "b"), c: at(2, "c"), d: at(3, "d", "rss 404"), e: { url: "https://shared.example.com/?town=e", name: "Town E", ...fails(FIVE, FIVE - 5 * DAY, "timeout") } }), FIVE);
  assert.deepEqual(l.out.map((o) => o.line), ["shared.example.com (3 sources) - site refuses our reader (403) - out since Dec 28, 5pm, the latest since Jan 4, 5pm.",
    "shared.example.com/d - page moved or gone (404) - out since Jan 3, 5pm.", "shared.example.com (Town E) - site not answering - out since Jan 1, 5pm."]);
  assert.deepEqual([l.out[0].sources, l.out[0].keys, l.out[0].names], [3, ["a", "b", "c"], ["Town a", "Town b", "Town c"]]);
});

test("a state that was not read, or a collector that stands still or is far behind, is said and never reads as fine", async () => {
  const say = async (NEWS, now = FIVE) => { const l = await listed(NEWS, now); assert.equal(l.complete, false); const t = L.linesOf(l).join("\n"); assert.doesNotMatch(t, FINE); return { l, t }; };
  // No binding, no tables, one collector unreadable.
  for (const NEWS of [undefined, new FakeD1()]) {
    const { l, t } = await say(NEWS);
    assert.deepEqual([l.unreadable, l.checked], [true, 0]);
    assert.equal(t, "The state of the news collector could not be read, so its sources are missing here.\nThe state of the second collector could not be read, so its sources are missing here.");
  }
  const half = news(FIVE); half.exec("DROP TABLE universe_managed_health");
  assert.match((await say(half)).t, /^The state of the second collector could not be read.*\nNo other source is known to be out, but this list is not complete\./);
  const empty = news(FIVE); empty.exec("DELETE FROM source_state");
  assert.match((await say(empty)).t, /^The state of the news collector could not be read/);
  // Stands still: what it knew before still counts.
  const still = news(FIVE, { [KEYS[0]]: { ...well(FIVE - 5 * HOUR) }, [KEYS[1]]: { ...fails(FIVE - 5 * HOUR, FIVE - 3 * DAY) } });
  const s = await say(still);
  assert.match(s.t, /^The news collector has tried nothing since 11:57am\. What broke after that is missing here\.\n/);
  assert.equal(s.l.out.length, 1);
  // One that already waited for more than a day when the collector stopped is named; one that was due just before is not.
  const waits = (now, hours) => ({ ...well(now), last_ok: iso(now - hours * HOUR), last_attempt: iso(now - hours * HOUR), next_poll_at: iso(now - (hours - 1) * HOUR) });
  const w = await say(news(FIVE, { [KEYS[0]]: well(FIVE - 40 * HOUR), [KEYS[1]]: waits(FIVE - 40 * HOUR, 9 * 24), [KEYS[2]]: waits(FIVE - 40 * HOUR, 2) }));
  assert.deepEqual(w.l.out.map((o) => [o.keys, o.reason]), [[[KEYS[1]], "we stopped reading it"]]);
  // Far behind: many sources wait past their time, one is tried. More than NAMED for over a day: counted. Fewer: named as well.
  const late = (n, hours = 30) => news(FIVE, { ...Object.fromEntries(KEYS.slice(0, n).map((k) => [k, waits(FIVE, hours)])), [KEYS[20]]: well(FIVE) });
  const b = await say(late(L.NAMED + 1));
  assert.match(b.t, /^The news collector is far behind: 11 sources waited too long for a read, so nothing new is known of them\. 11 sources had already gone more than a day without a good read\.\n/);
  assert.equal(b.l.out.length, 0);
  const few = await say(late(L.NAMED));
  assert.match(few.t, /^The news collector is far behind: 10 sources waited too long for a read, so nothing new is known of them\.\n/);
  assert.equal(few.l.out.reduce((n, o) => n + o.sources, 0), 10);
  assert.equal((await say(late(8, 6))).l.out.length, 0, "late, but not for a day");
});

test("saved once a day from 17:00 New York time, in winter and in summer, with no statement before", async () => {
  for (const [five, day] of [[FIVE, "2026-01-06"], [Date.parse("2026-07-07T21:00:00.000Z"), "2026-07-07"], [Date.parse("2026-03-08T21:00:00.000Z"), "2026-03-08"], [Date.parse("2026-11-01T22:00:00.000Z"), "2026-11-01"]]) {
    const e = env(news(five, {}, { x: { url: "https://x.example.com", ...fails(five, five - 2 * DAY) } })), real = e.DB, spy = spyDb(real);
    e.DB = spy;
    assert.equal(await L.outageListTick(e, five - 1), null);
    assert.equal(spy.seen.length, 0, `${day}: nothing before 17:00`);
    assert.deepEqual(await L.outageListTick(e, five + 20_000), { day, sources: 1, complete: true });
    assert.equal(await L.outageListTick(e, five + 5 * MIN), null, "once");
    assert.equal(await L.outageListTick(e, five + 6 * HOUR), null, "once");
    assert.deepEqual(real.rows("SELECT key FROM meta WHERE key LIKE 'outage_list:%'").map((r) => r.key), [`outage_list:${day}`]);
  }
});

test("a list whose state could not be read is saved as such, and replaced as soon as it can be; an old one goes", async () => {
  const good = news(FIVE), e = env(new FakeD1());
  e.DB.exec("INSERT INTO meta (key, value) VALUES ('outage_list:2025-12-01', '{}'), ('outage_list:2025-12-20', '{}'), ('outage_lisz', 'x')");
  const read = () => JSON.parse(e.DB.rows("SELECT value FROM meta WHERE key = 'outage_list:2026-01-06'")[0].value);
  await quiet(async () => {
    assert.equal((await L.outageListTick(e, FIVE)).complete, false);
    assert.equal(read().unreadable, true);
    e.NEWS = good;
    assert.equal((await L.outageListTick(e, FIVE + 10 * MIN)).complete, true);
    assert.deepEqual([read().unreadable, read().as_of], [false, iso(FIVE + 10 * MIN)]);
    e.NEWS = new FakeD1();
    assert.equal(await L.outageListTick(e, FIVE + 15 * MIN), null, "a list that was read stays");
  });
  assert.deepEqual(e.DB.rows("SELECT key FROM meta WHERE key LIKE 'outage_lis%' ORDER BY key").map((r) => r.key), ["outage_list:2025-12-20", "outage_list:2026-01-06", "outage_lisz"]);
  // The evening's first tick comes late: still this day's list, with its own time.
  const l = env(news(FIVE + 3 * HOUR));
  assert.equal((await L.outageListTick(l, FIVE + 3 * HOUR)).day, "2026-01-06");
  // A database that fails stops nothing.
  assert.equal(await quiet(() => L.outageListTick({ DB: { prepare() { throw new Error("x"); } }, NEWS: good }, FIVE)), null);
});

test("GET /v1/outages: now and the saved lists, for the app and the administrator; a missing day is named", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FIVE + 30 * MIN });
  const e = env(news(FIVE, {}, { x: { url: "https://x.example.com/news", ...fails(FIVE, FIVE - 2 * DAY) } }));
  const none = (await request(worker, e, "GET", "/v1/outages", { role: "app" })).body;
  assert.deepEqual([none.saved, none.missing], [[], "2026-01-06"]);
  await L.outageListTick(e, FIVE);
  const r = await request(worker, e, "GET", "/v1/outages", { role: "app" });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.now.lines[0], r.body.saved[0].day, r.body.saved[0].lines[0], r.body.missing], ["x.example.com/news - site refuses our reader (403) - out since Jan 4, 5pm.", "2026-01-06", r.body.now.lines[0], null]);
  assert.equal((await request(worker, e, "GET", "/v1/outages", { role: "grader" })).status, 403);
  t.mock.timers.setTime(FIVE + DAY + 30 * MIN);
  assert.equal((await quiet(() => request(worker, e, "GET", "/v1/outages", { role: "admin" }))).body.missing, "2026-01-07");
});

test("the cron's full tick saves the list", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FIVE });
  const real = globalThis.fetch; globalThis.fetch = async () => new Response("", { status: 503 });
  const e = env(news(FIVE)), waits = [];
  try {
    await quiet(async () => { await worker.scheduled({ cron: "* * * * *", scheduledTime: FIVE }, e, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); });
  } finally { globalThis.fetch = real; }
  assert.equal(e.DB.rows("SELECT key FROM meta WHERE key LIKE 'outage_list:%'").length, 1);
});

test("pages: a part under Phone alerts and /p/outages with the saved lists; a site's text stays text", async () => {
  const now = Date.now(), PUSH = { PUSH_ENABLED: "1", VAPID_PUBLIC_KEY: "B".padEnd(87, "A") };
  const NEWS = news(now, {}, { x: { url: "https://x.example.com/news", ...fails(now, now - 2 * DAY) }, y: { name: "<b>Y</b>", url: "https://s3.amazonaws.com/y", ...fails(now, now - 3 * DAY) } });
  for (const LOOK of ["on", "off"]) {
    const e = sessionEnv({ NEWS, LOOK, ...PUSH }), cookie = await sessionCookie(e, now);
    const p = await pfetch(worker, e, "/p/outages", { cookie });
    assert.equal(p.status, 200);
    assert.match(p.text, /<li>x\.example\.com\/news - site refuses our reader \(403\) - out since [^<]+\.<\/li>/);
    assert.match(p.text, /&lt;b&gt;Y&lt;\/b&gt; - site refuses/);
    assert.match(p.text, /None yet\./);
    e.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('outage_list:2020-01-06', ?)").run(JSON.stringify(await listed(NEWS, now)));
    const kept = (await pfetch(worker, e, "/p/outages", { cookie })).text;
    assert.match(kept, /<p role="alert">No list was saved on [A-Z][a-z]{2} \d+ [A-Z][a-z]{2}\.<\/p><details open><summary>Mon 6 Jan, read at /);
    const alerts = (await pfetch(worker, e, "/p/alerts", { cookie })).text;
    assert.match(alerts, /<h2>News sources that are out<\/h2>[\s\S]*x\.example\.com\/news - [\s\S]*href="\/p\/outages"/);
    assert.equal((await pfetch(worker, e, "/p/outages")).status, 303, "signed in only");
  }
  // Not readable: said on the page, no error page.
  const dark = sessionEnv({ ...PUSH });
  const d = await quiet(async () => pfetch(worker, dark, "/p/alerts", { cookie: await sessionCookie(dark, now) }));
  assert.equal(d.status, 200);
  assert.match(d.text, /could not be read/);
  assert.doesNotMatch(d.text, FINE);
});

test("OUTAGE_LIST off: no statement, no page, no part, and the route says so", async () => {
  const now = Date.now(), NEWS = spyDb(news(now)), e = sessionEnv({ NEWS, OUTAGE_LIST: " OFF ", PUSH_ENABLED: "1", VAPID_PUBLIC_KEY: "B".padEnd(87, "A") }), cookie = await sessionCookie(e, now);
  assert.equal((await pfetch(worker, e, "/p/outages", { cookie })).status, 404);
  assert.doesNotMatch((await pfetch(worker, e, "/p/alerts", { cookie })).text, /that are out/);
  assert.equal((await request(worker, { ...e, ...TOKENS }, "GET", "/v1/outages")).status, 409);
  assert.equal(await L.outageListTick({ OUTAGE_LIST: "off", get DB() { throw new Error("read"); } }, FIVE), null);
  assert.equal(NEWS.seen.length, 0);
});

// --- A private copy ---------------------------------------------------------------------------------------------------
function mirror(now, sources, { okAt = now - MIN, hold = null } = {}) {
  const db = mirrorDb("a00");
  for (const [key, { status = "active", since = now - 9 * DAY, ...r }] of Object.entries(sources)) {
    db.db.prepare("INSERT INTO mirror_sources (source_key, position, lane, status, start_at, subscribed_at) VALUES (?, 0, 'covered_release', ?, ?, ?)").run(key, status, iso(since), iso(since));
    put(db, "source_state", key, r);
  }
  const meta = db.db.prepare("INSERT INTO mirror_meta (key, value) VALUES (?, ?)");
  if (okAt !== null) meta.run("feed_last_ok_at", iso(okAt));
  if (hold !== null) meta.run("feed_hold_since", iso(hold));
  return db;
}
const NOTHING = { last_ok: null, last_attempt: null, next_poll_at: null, fail_count: 0, last_error: null };
const copyEnv = (NEWS) => ({ DB: zenithDb(), NEWS, COPY_ID: "a00" });
const inCopy = (NEWS, now = FIVE, e = copyEnv(NEWS)) => quiet(() => L.outagesNow(e, now));

test("a copy lists what its own mirror holds: by address, a paused source never, one that is not read yet by when it was added", async () => {
  const e = copyEnv(mirror(FIVE, { src_a: fails(FIVE, FIVE - 2 * DAY), src_b: well(FIVE), src_p: { status: "paused", ...fails(FIVE, FIVE - 9 * DAY) }, src_r: { status: "removed", ...NOTHING }, src_n: { since: FIVE - 2 * DAY, ...NOTHING } }));
  e.DB.exec("INSERT INTO added_sources (source_key, name, host, adapter, lane, entity, status_label, added_at) VALUES ('src_a', 'Test Outlet', 'www.example.com', 'rss', 'aux_public', 'test_outlet', 'media', '2026-01-01')");
  const l = await inCopy(e.NEWS, FIVE, e);
  assert.deepEqual(l.out.map((o) => o.line), ["example.com - site refuses our reader (403) - out since Jan 4, 5pm.", "src n - not read yet - out since it was added, Jan 4, 5pm."]);
  assert.deepEqual([l.checked, l.complete], [3, true]);
  assert.doesNotMatch(JSON.stringify(l), /src_p|src_r/);
});

test("a small copy names the sources that wait for a read, and says when all of them are paused", async () => {
  const waits = { ...well(FIVE), last_ok: iso(FIVE - 10 * DAY), last_attempt: iso(FIVE - 10 * DAY), next_poll_at: iso(FIVE - 10 * DAY + HOUR) };
  const l = await inCopy(mirror(FIVE, { ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`src_${n}`, well(FIVE)])), src_x: waits, src_y: waits }));
  assert.deepEqual(L.linesOf(l).slice(0, 3), ["The news feed is far behind: 2 sources waited too long for a read, so nothing new is known of them.",
    "src x - we stopped reading it - out since Dec 27, 5pm.", "src y - we stopped reading it - out since Dec 27, 5pm."]);
  assert.match(L.linesOf(l)[3], /^2 of 8 sources out\./);
  const say = async (sources) => L.linesOf(await inCopy(mirror(FIVE, sources)))[0];
  assert.match(await say({ src_a: { status: "paused", ...well(FIVE) }, src_b: { status: "paused", ...NOTHING }, src_r: { status: "removed", ...NOTHING } }), /^All 2 sources are paused, so there is nothing to check\./);
  assert.match(await say({ src_a: { status: "paused", ...well(FIVE) } }), /^The only source is paused, so there is nothing to check\./);
  assert.match(await say({ src_r: { status: "removed", ...NOTHING } }), /^No source is followed yet/);
});

test("a copy whose feed is silent, on hold or never answered says so", async () => {
  const say = async (db) => L.linesOf(await inCopy(db)).join("\n");
  assert.match(await say(mirror(FIVE, { src_b: well(FIVE) }, { okAt: FIVE - 5 * HOUR })), /^The news feed has not answered since 12pm\. What broke after that is missing here\.\nNo other source is known/);
  assert.match(await say(mirror(FIVE, { src_b: well(FIVE) }, { hold: FIVE - 30 * MIN })), /^The news feed has been on hold since 4:30pm\./);
  assert.match(await say(mirror(FIVE, { src_b: well(FIVE) }, { okAt: null })), /^The state of the news feed could not be read/);
  // This test build lists sources and the feed gave none: not the same as a copy that follows nothing.
  assert.match(await say(mirror(FIVE, {})), /^The state of the news feed could not be read/);
  const blank = L.listOf({ lanes: { feed: "empty" }, seen: new Map([["~feed", { lane: "~", state: "ok", last_ok: null }]]) }, FIVE);
  assert.deepEqual(L.linesOf(blank), ["No source is followed yet, so there is nothing to check."]);
});

// --- The joined list ----------------------------------------------------------------------------------------------------
function harness(over = {}) {
  const out = [];
  return { out, io: { log: (l) => out.push(l), now: () => FIVE + 30 * MIN, fetch: () => { throw new Error("no request expected"); }, ...over } };
}
const config = (zeniths) => { const dir = tempDir("zenith-outages-"), file = join(dir, "config.json"); writeFileSync(file, `\uFEFF${JSON.stringify({ zeniths })}`); return { dir, file }; };
const answer = (over = {}) => ({ now: { lines: ["x.example.com - page moved or gone (404) - out since 3am.", "1 of 2 sources out."] }, saved: [{ day: "2026-01-06", as_of: iso(FIVE), lines: ["saved line"] }], missing: null, ...over });

test("the joined list: a heading each from the private config, in its order, and a Zenith that cannot be read is said", async () => {
  const { dir, file } = config([]);
  writeFileSync(join(dir, "tokens.json"), JSON.stringify({ APP_TOKEN: FAKE_TOKENS.APP_TOKEN }));
  const folder = copyFolder("a00", { parent: dir, edit: (d) => editJson(join(d, "copy.json"), (j) => { j.worker = "zn-0a0b0c0d0e0f"; j.origin = "https://zn-0a0b0c0d0e0f.example.workers.dev"; }) });
  writeFileSync(join(folder, "secrets.local.json"), JSON.stringify(FAKE_TOKENS));
  writeFileSync(file, JSON.stringify({ zeniths: [{ heading: "Tester One", url: "https://one.example.com", token_file: join(dir, "tokens.json") }, { heading: "Tester Two", folder }, { heading: "Tester Three", url: "https://three.example.com/", token_file: join(dir, "none.json") }] }));
  const calls = [];
  const fetch = (named) => async (url, init) => {
    calls.push([url, init.headers.authorization ?? null, init.redirect]);
    if (url.endsWith("/health")) return new Response("{}", { status: 200, headers: named ? { "x-zenith-copy": "zn-0a0b0c0d0e0f" } : {} });
    return Response.json(answer(url.includes("zn-") ? { missing: "2026-01-06", saved: [] } : {}));
  };
  let h = harness({ fetch: fetch(true) });
  assert.equal(await S.main([`--config=${file}`], h.io), 1, "one could not be read");
  assert.equal(h.out[0], ["Tester One:", ...answer().now.lines, "", "Tester Two:", ...answer().now.lines, "", "Tester Three:", "This list could not be read: its token file cannot be read. Its sources may be out."].join("\n"));
  assert.ok(calls.every((c) => c[2] === "manual"));
  assert.equal(calls.find((c) => c[0].endsWith("/health"))[1], null, "no token before the copy has answered as itself");
  h = harness({ fetch: fetch(true) });
  await S.main([`--config=${file}`, "--saved"], h.io);
  assert.match(h.out[0], /^Tester One:\nSaved 5pm New York time:\nsaved line\n\nTester Two:\nNo list was saved on Tue 6 Jan\.\nIt has saved no list yet\.\n/);
  // Another Worker answers at the copy's address: no token goes there.
  calls.length = 0; h = harness({ fetch: fetch(false) });
  await S.main([`--config=${file}`], h.io);
  assert.match(h.out[0], /Tester Two:\nThis list could not be read: it does not answer as itself \(200\), so no token was sent\./);
  assert.ok(!calls.some((c) => c[0].includes("zn-") && c[1]));
  for (const [status, re] of [[404, /does not have the list yet/], [409, /switched off/], [500, /it answered 500/], [200, /its answer is not a list/]]) {
    h = harness({ fetch: async (url) => (url.endsWith("/health") ? fetch(true)(url, { headers: {} }) : new Response("{}", { status })) });
    assert.equal(await S.main([`--config=${file}`], h.io), 1);
    assert.match(h.out[0], re);
    assert.ok(!h.out[0].includes(FAKE_TOKENS.APP_TOKEN) && !h.out[0].includes(dir));
  }
});

test("the joined list says which sources a line stands for, and exits 1 when a list is not there in full", async () => {
  const { dir, file } = config([]);
  writeFileSync(join(dir, "tokens.json"), JSON.stringify({ APP_TOKEN: FAKE_TOKENS.APP_TOKEN }));
  writeFileSync(file, JSON.stringify({ zeniths: [{ heading: "Tester", url: "https://one.example.com", token_file: join(dir, "tokens.json") }] }));
  const run = async (body, ...flags) => { const h = harness({ fetch: async () => Response.json(body) }); return [await S.main([`--config=${file}`, ...flags], h.io), h.out[0]]; };
  const lines = ["example.com (2 sources) - site refuses our reader (403) - out since 3am.", "a.example.com - needs a key - out since 3am.", "3 of 9 sources out."];
  const list = { unreadable: false, lines, out: [{ line: lines[0], sources: 2, names: ["Town\nOne", "Town Two"] }, { line: lines[1], sources: 1, names: ["A"] }] };
  const text = [lines[0], "  (Town One, Town Two)", ...lines.slice(1)].join("\n");
  const saved = [{ day: "2026-01-06", as_of: iso(FIVE), ...list }];
  assert.deepEqual(await run(answer({ now: list })), [0, `Tester:\n${text}`]);
  assert.deepEqual(await run(answer({ saved }), "--saved"), [0, `Tester:\nSaved 5pm New York time:\n${text}`]);
  assert.equal((await run(answer({ now: { ...list, unreadable: true } })))[0], 1);
  assert.equal((await run(answer({ now: { ...list, unreadable: true }, saved }), "--saved"))[0], 0, "the saved list is there in full");
  assert.equal((await run(answer({ saved: [{ ...saved[0], unreadable: true }] }), "--saved"))[0], 1);
  assert.equal((await run(answer({ saved, missing: "2026-01-07" }), "--saved"))[0], 1);
  assert.equal((await run(answer({ saved: [], missing: "2026-01-07" }), "--saved"))[0], 1);
});

test("the joined list reads a database only after every other Zenith has answered, and prints in the config's order", async () => {
  const { dir, file } = config([]);
  writeFileSync(join(dir, "tokens.json"), JSON.stringify({ APP_TOKEN: FAKE_TOKENS.APP_TOKEN }));
  const url = (n) => ({ heading: `Tester ${n}`, url: `https://${n}.example.com`, token_file: join(dir, "tokens.json") });
  writeFileSync(file, JSON.stringify({ zeniths: [url("one"), { heading: "Main", database: true }, url("two")] }));
  const db = news(FIVE), order = [];
  const h = harness({
    fetch: async (u) => { await new Promise((r) => setTimeout(r, 20)); order.push(new URL(u).hostname); return Response.json(answer()); },
    run: (args) => { order.push("database"); return { status: 0, stdout: JSON.stringify([{ results: db.rows(args.at(-1)) }]), stderr: "" }; },
  });
  assert.equal(await S.main([`--config=${file}`], h.io), 0);
  assert.deepEqual([order.slice(0, 2).sort(), order.slice(2)], [["one.example.com", "two.example.com"], ["database", "database", "database"]]);
  assert.deepEqual(h.out[0].match(/^(?:Tester \w+|Main):$/gm), ["Tester one:", "Main:", "Tester two:"]);
});

test("the joined list reads the main Zenith's database when its Worker has no route yet", async () => {
  const { file } = config([{ heading: "Tester", database: true }]);
  const db = news(FIVE, {}, { x: { url: "https://x.example.com/news", ...fails(FIVE, FIVE - 2 * DAY) } }), seen = [];
  const run = (args) => { seen.push(args); return { status: 0, stdout: JSON.stringify([{ results: db.rows(args.at(-1)) }]), stderr: "" }; };
  let h = harness({ run });
  assert.equal(await S.main([`--config=${file}`], h.io), 0);
  assert.match(h.out[0], /^Tester:\nx\.example\.com\/news - site refuses our reader \(403\) - out since Jan 4, 5pm\.\n1 of 3 sources out\./);
  assert.equal(seen.length, 3);
  for (const a of seen) assert.ok(a.includes("--remote") && /^SELECT /.test(a.at(-1)) && !/[\n;]/.test(a.at(-1)));
  h = harness({ run: () => ({ status: 1, stdout: "", stderr: "no" }) });
  assert.equal(await quiet(() => S.main([`--config=${file}`], h.io)), 1);
  assert.match(h.out[0], /^Tester:\nThe state of the news collector could not be read/);
  assert.doesNotMatch(h.out[0], FINE);
  h = harness({ run });
  assert.equal(await S.main([`--config=${file}`, "--saved"], h.io), 1);
  assert.match(h.out[0], /no saved list/);
});

test("the joined list refuses a config inside a repo, without a heading, or with a plain address", async () => {
  const inside = join(tempDir("zenith-outages-"), "repo"); mkdirSync(join(inside, ".git"), { recursive: true });
  writeFileSync(join(inside, "c.json"), JSON.stringify({ zeniths: [{ heading: "T", database: true }] }));
  assert.throws(() => S.readConfig(join(inside, "c.json")), /inside a git work tree/);
  for (const [z, re] of [[{ database: true }, /no heading/], [{ heading: "T" }, /exactly one/], [{ heading: "T", url: "http://one.example.com", token_file: "x" }, /https address/], [{ heading: "T", url: "https://one.example.com/v1", token_file: "x" }, /https address/], [{ heading: "T", url: "https://one.example.com" }, /no token_file/]])
    assert.throws(() => S.readConfig(config([z]).file), re);
  assert.throws(() => S.readConfig(undefined), /--config/);
});
