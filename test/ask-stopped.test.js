// A source the analyst stopped with Stop following never starts again by itself (worker/src/ask-apply.js stoppedByReader): not for a
// request sent before the stop or after it, not in place of a silent source, not as a second place. Only a tap starts it, and the page
// of a request that follows nothing because of it says so and has that button. Made-up copy, sites and words.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { MIN, HOUR, DAY, NOW, SECOND, HOST, FEED, LIST, iso, page, pickWorld, posts } from "./helpers/pick.js";
import { subscribe } from "./helpers/feed.js";

hookJsonImports();
const { OWN_PICK_MS } = await import("../worker/src/ask-apply.js");
const { websiteOf } = await import("../worker/src/ask-website.js");
const { STOP_KEY } = await import("../worker/src/source-lists.js");
const { compareWithFeed, undatedBack } = await import("../worker/src/added-upkeep.js");
const { askPage } = await import("../worker/src/ask.js");
const { askView } = await import("../worker/src/portal-ask.js");
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const LISTED = Object.keys(AUX.sources).find((k) => !k.startsWith("edgar_") && !AUX.sources[k].sec && !COVERED.sources[k]);
const WORDS = ["robot crane", "without a driver"], FERRY = ["river ferry", "tide"], WHO = { actor: "app", via: "access", request_id: null };
const T = NOW + OWN_PICK_MS, DAILY = "src_syndaily", MARKETS = "src_synmarkets";
const KEYS = { [FEED]: DAILY, [LIST]: MARKETS };
const view = async (w, id, now = NOW) => String((await askView({ auth: { ok: true }, url: new URL(`https://zenith.test/p/ask${id ? `?r=${id}` : ""}`), env: w.env, now, who: WHO, form: null, tickers: ["TST"], ask: { page: (o) => askPage(w.env, o) } })).body);
const words = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const pills = (html) => [...html.matchAll(/class="pill">([^<]+)</g)].map((m) => m[1]);
const pick = (n, list) => ({ picks: [{ place: n, words: list }], reason: "covers_topic" });
const picks = (w, id) => w.plan(id).picks.map((p) => [p.n, p.state, p.why]);
const state = (w, key = DAILY) => w.sources().find((s) => s.source_key === key)?.state;
const sub = (w, key = DAILY) => w.subs().find((s) => s.source_key === key)?.status;
const marks = (w, prefix) => w.rows("SELECT key FROM meta WHERE key LIKE ?", `${prefix}%`).length;
// only: the site can be read at its feed alone, so a search has one place.
const siteWorld = ({ only = true, ...o } = {}) => pickWorld({ read: (s) => (!only || s.adapter === "rss" ? { ok: true, items: posts() } : { ok: false, reason: "probe_failed" }), add: (s) => ({ key: KEYS[s.endpoint] ?? "src_synother", result: "added" }), ...o });
const answered = async (w, id, body, now) => { await w.take(`run-${id}-${now}`, now); const a = await w.answer(id, body, { run_id: `run-${id}-${now}`, now }); assert.equal(a.status, 200, JSON.stringify(a)); await w.apply(now); };
const STOPPED = /daily\.example\.com has similar news, but you stopped following it, so this request does not follow it\. It starts again only when you tap Follow again\. We look for another place every week\./;

test("a request sent before the stop, picked by the code or by a session, does not start the source; the page says why, and the tap starts it for both", async () => {
  for (const by of ["zenith", "grader"]) {
    const w = siteWorld(), one = await w.follow(), two = await w.ready({ input: SECOND });
    assert.equal((await w.change(one, "stop_source", {}, NOW + MIN)).status, 200);
    if (by === "zenith") await w.apply(T + MIN); else await answered(w, two, pick(1, FERRY), NOW + 4 * MIN);
    const now = T + HOUR;
    for (let i = 0; i < 3; i++) { await w.apply(now + i * MIN); await compareWithFeed(w.env, { now: now + i * MIN }); }
    assert.deepEqual([state(w), sub(w), w.search(two).state, picks(w, two), w.holders().map((h) => h.request_id), w.words(two)], ["stopped", "removed", "nothing", [[1, "failed", "muted"]], [one], []], by);
    let html = await view(w, two, now);
    assert.match(words(html), STOPPED, by);
    assert.ok(pills(html).includes("Follow again") && !html.includes(DAILY));
    assert.match(words(await view(w, one, now)), /Not following daily\.example\.com any more/);

    for (let i = 0; i < 2; i++) assert.equal((await w.change(two, "resume_source", { place: "1" }, now)).status, 200);
    assert.equal(w.events(two).filter((e) => e === "source_again").length, 1, "a second tap changes nothing");
    assert.match(words(await view(w, two, now)), /Starting to follow daily\.example\.com, normally within a few minutes\./);
    await w.apply(now + 5 * MIN);
    assert.deepEqual([state(w), sub(w) === "removed", w.search(two).state, w.holders().map((h) => h.request_id), marks(w, STOP_KEY)], ["live", false, "live", [one, two], 0], by);
    for (const id of [one, two]) assert.match(words(await view(w, id, now + HOUR)), /Following daily\.example\.com since/);
  }
});

test("a request sent after the stop, also after an undo or a new search, does not start it either", async () => {
  for (const undone of [false, true]) {
    const w = siteWorld(), one = await w.follow();
    await w.change(one, "stop_source");
    if (undone) await w.change(one, "undo");
    const two = await w.ready({ input: SECOND }, 72, NOW + HOUR);
    await answered(w, two, pick(1, FERRY), NOW + HOUR);
    assert.deepEqual([state(w), sub(w), w.search(two).state, picks(w, two)], ["stopped", "removed", "nothing", [[1, "failed", "muted"]]]);
    // The weekly look does not take it up, and the button works when no other request holds the source.
    const week = Date.parse(w.search(two).next_at) + MIN;
    await w.find(week, 4);
    await w.apply(week + OWN_PICK_MS + HOUR);
    assert.deepEqual([w.search(two).state, state(w)], ["nothing", "stopped"]);
    assert.equal((await w.change(two, "resume_source", {}, week)).status, 200);
    await w.apply(week + MIN);
    assert.deepEqual([state(w), sub(w) === "removed", w.search(two).state], ["live", false, "live"]);
  }
});

test("a source that Undo alone let go may come back for a later request, as before", async () => {
  const w = siteWorld(), one = await w.follow();
  await w.change(one, "undo");
  const two = await w.ready({ input: SECOND });
  await answered(w, two, pick(1, FERRY), NOW + HOUR);
  assert.deepEqual([state(w), w.search(two).state], ["live", "live"]);
});

// A copy of an article of the site, on another website: its search finds the site's two places first, then the two of the other one.
const COPIED = "https://weekly.example.net/ports/2026/03/river-ferry/";
const FERRY_PAGE = (more = "", title = "Made-up river ferry gets a tide table of its own") => page({ title, body: `<link rel="alternate" type="application/rss+xml" href="/feed/">${more}<p>${"The river ferry waits for the tide. ".repeat(12)}</p>` });
const ELSEWHERE = { "https://weekly.example.net/robots.txt": "User-agent: *", [COPIED]: FERRY_PAGE(`<link rel="canonical" href="${SECOND}">`), "https://weekly.example.net/feed/": "<rss></rss>", "https://weekly.example.net/ports/": page({ title: "Ports" }) };
const hexKey = (s) => ({ key: KEYS[s.endpoint] ?? `src_${Buffer.from(s.endpoint).toString("hex").slice(-12)}`, result: "added" });
const endpoints = (w, id) => w.rows("SELECT n, json_extract(source_json, '$.source.endpoint') AS e FROM ask_tested WHERE request_id = ? ORDER BY n", id).map((r) => r.e);

test("a stopped source holds back its whole website: the code, a session and a list page alike go on to the next website, or follow nothing", async () => {
  for (const by of ["zenith", "grader", "second"]) {
    const w = siteWorld({ only: false }), one = await w.follow(), two = await w.ready({ input: SECOND });
    assert.equal(w.rows("SELECT 1 FROM ask_tested WHERE request_id = ? AND result = 'ok'", two).length, 2);
    await w.change(one, "stop_source", {}, NOW + MIN);
    if (by === "zenith") await w.apply(T + MIN); else await answered(w, two, pick(by === "second" ? 2 : 1, FERRY), NOW + 2 * MIN);
    for (let i = 0; i < 4; i++) await w.apply(T + HOUR + i * MIN);
    assert.deepEqual([w.search(two).state, w.plan(two).nothing, picks(w, two), w.sources().map((s) => [s.source_key, s.state]), w.subs().map((s) => s.status)],
      ["nothing", "muted", (by === "second" ? [2, 1] : [1, 2]).map((n) => [n, "failed", "muted"]), [[DAILY, "stopped"]], ["removed", "removed"]], by);
    assert.equal(w.plan(two).picks[0].of, DAILY);
    assert.match(words(await view(w, two, T + 2 * HOUR)), STOPPED, by);
    assert.match(words(await view(w, one, T + 2 * HOUR)), /Not following daily\.example\.com any more/);
    // The tap counts for the place that was chosen, also when that is not the stopped source itself.
    assert.equal((await w.change(two, "resume_source", {}, T + 2 * HOUR)).status, 200);
    await w.apply(T + 2 * HOUR + MIN);
    assert.deepEqual([w.search(two).state, state(w, by === "second" ? MARKETS : DAILY)], ["live", "live"], by);
  }
  const w = siteWorld({ only: false, add: hexKey, site: ELSEWHERE }), one = await w.follow(), two = await w.ready({ input: COPIED });
  assert.deepEqual(endpoints(w, two).map((e) => new URL(e).hostname), ["daily.example.com", "daily.example.com", "weekly.example.net", "weekly.example.net"]);
  await w.change(one, "stop_source");
  await answered(w, two, pick(1, FERRY), NOW + MIN);
  for (let i = 2; i < 4; i++) await w.apply(NOW + i * MIN);
  assert.deepEqual([picks(w, two), w.search(two).state, state(w), state(w, MARKETS)], [[[1, "failed", "muted"], [2, "failed", "muted"], [3, "live", undefined]], "live", "stopped", undefined]);
});

test("another source on the website that is still followed leaves the website open, but never the stopped source itself", async () => {
  const third = `${HOST}/markets/2026/03/night-ferry/`, w = siteWorld({ only: false, site: { [third]: FERRY_PAGE("", "Made-up night ferry keeps to the tide") } });
  const one = await w.follow(), two = await w.follow({ input: SECOND }, pick(2, FERRY)), three = await w.ready({ input: third });
  await w.change(one, "stop_source", {}, NOW + MIN);
  await answered(w, three, pick(1, FERRY), NOW + 2 * MIN);
  await w.apply(NOW + 3 * MIN);
  assert.deepEqual([picks(w, three), state(w), state(w, MARKETS), w.holders().map((h) => [h.source_key, h.request_id])], [[[1, "failed", "muted"], [2, "live", undefined]], "stopped", "live", [[DAILY, one], [MARKETS, two], [MARKETS, three]]]);
});

test("a stop on the website while the feed switches another place there on: that one goes again", async () => {
  const w = siteWorld({ only: false }), one = await w.follow(), two = await w.ready({ input: SECOND }), real = w.env.FEED.change;
  let tapped = false;
  w.env.FEED.change = async (a) => { if (!tapped && a.do === "resume") { tapped = true; await w.change(one, "stop_source", {}, NOW + MIN); } return real(a); };
  await answered(w, two, pick(2, FERRY), NOW + MIN);
  await w.apply(NOW + 2 * MIN);
  assert.deepEqual([tapped, state(w), state(w, MARKETS), sub(w, MARKETS), picks(w, two), w.holders().map((h) => h.request_id)], [true, "stopped", "stopped", "removed", [[2, "failed", "muted"], [1, "failed", "muted"]], [one]]);
});

test("not in place of a silent source on another website either", async () => {
  const w = siteWorld({ only: false, add: hexKey, site: ELSEWHERE }), one = await w.follow(), two = await w.follow({ input: COPIED }, pick(3, FERRY)), at = NOW + 4 * DAY, silent = w.plan(two).picks[0].key;
  await w.change(one, "stop_source", {}, at);
  const mirror = (now) => { w.env.NEWS.exec("DELETE FROM source_state; DELETE FROM mirror_meta"); w.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?)").run(iso(now)); w.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES (?, ?)").run(silent, iso(NOW)); };
  mirror(at);
  await w.apply(at);
  await w.find(at, 6);
  for (let i = 7; i < 12; i++) { mirror(at + i * MIN); await w.apply(at + i * MIN); }
  assert.deepEqual([picks(w, two).slice(0, 4), state(w), state(w, MARKETS)], [[[3, "replaced", undefined], [1, "failed", "muted"], [2, "failed", "muted"], [4, "live", undefined]], "stopped", undefined]);
});

test("a muted source of the copy's own list holds back its website: known by the place that led to it, or by where its articles stand", async () => {
  const listed = (s) => (s.adapter === "rss" ? { key: LISTED, result: "exists" } : { key: MARKETS, result: "added" });
  const other = Object.keys(AUX.sources).find((k) => k !== LISTED && !k.startsWith("edgar_") && !AUX.sources[k].sec && !COVERED.sources[k]);
  const run = async (n, prepare = () => {}) => {
    const w = siteWorld({ only: false, add: listed }), two = await w.ready({ input: SECOND });
    subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
    w.env.DB.exec(`INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('${LISTED}', 'mute', 't')`);
    const row = w.env.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen) VALUES (?, ?, ?, 'Syn', ?)");
    let id = 70_000;
    prepare((key, host, count) => { for (let i = 0; i < count; i++) row.run(++id, key, `https://${host}/syn-${key}-${i}`, iso(NOW)); });
    await answered(w, two, pick(n, FERRY), NOW + MIN);
    for (let i = 2; i < 5; i++) await w.apply(NOW + i * MIN);
    return [w.search(two).state, picks(w, two)[0][1], w.plan(two).picks[0].of ?? null];
  };
  assert.deepEqual(await run(1), ["nothing", "failed", LISTED], "the feed names it");
  assert.deepEqual(await run(2, (put) => put(LISTED, "daily.example.com", 5)), ["nothing", "failed", LISTED], "its articles stand there");
  assert.deepEqual(await run(2, (put) => { put(LISTED, "daily.example.com", 5); put(other, "daily.example.com", 4); }), ["live", "live", null], "another one of the list is followed there");
  assert.deepEqual(await run(2, (put) => { put(LISTED, "daily.example.com", 5); put(LISTED, "weekly.example.net", 5); }), ["live", "live", null], "a source that carries many websites is on none");
});

test("one website is one host, with or without www; where many companies share a host it is one address", () => {
  const same = (a, b) => websiteOf(a) === websiteOf(b);
  for (const [a, b] of [["https://example.com/feed/", "https://www.example.com/markets/"], ["https://daily.example.com/feed/", "https://daily.example.com/?p=1"], ["https://zzta.mediaroom.com/feed/", "https://zzta.mediaroom.com/markets/"],
    ["https://www.prnewswire.com/news/zzta/", "https://prnewswire.com/news/zzta"]]) assert.ok(same(a, b), `${a} ${b}`);
  for (const host of ["q4web.com", "mediaroom.com", "investorroom.com", "house.gov", "senate.gov", "gc.ca", "gov.uk", "example.com"]) assert.ok(!same(`https://zzta.${host}/news/`, `https://zztb.${host}/news/`), host);
  for (const at of ["www.prnewswire.com/news", "www.globenewswire.com/organization", "news.cision.com", "finance.yahoo.com/quote", "seekingalpha.com/symbol", "www.stocktitan.net/news", "www.benzinga.com/quote", "www.canada.ca/en", "medium.com"]) assert.ok(!same(`https://${at}/zzta/`, `https://${at}/zztb/`), at);
  assert.ok(!same("https://www.youtube.com/feeds/videos.xml?channel_id=zzta", "https://www.youtube.com/feeds/videos.xml?channel_id=zztb"));
  assert.ok(!same("https://prtimes.jp/companyrdf.php?company_id=1", "https://prtimes.jp/companyrdf.php?company_id=2"));
  for (const host of ["openpr.com", "thenewswire.com", "prlog.org", "newsdirect.com", "dvidshub.net", "stockhouse.com", "asx.com.au"]) assert.ok(!same(`https://${host}/zzta/`, `https://${host}/zztb/`), host);
  assert.ok(!same("https://finance.yahoo.com/quote/ATOM/", "https://finance.yahoo.com/quote/NEWS/"), "a ticker that is an ordinary word");
  assert.equal(websiteOf(""), null);
});

test("a stop on one company's place leaves the other companies on a shared host free, and still holds for that place", async () => {
  for (const at of [(co) => `https://${co}.mediaroom.com/markets/`, (co) => `https://${co}.house.gov/markets/`, (co) => `https://www.prnewswire.com/news/${co}/`, (co) => `https://news.cision.com/${co}/`, (co) => `https://finance.yahoo.com/quote/${co}/`]) {
    const site = {}, link = (co, name) => `${at(co)}2026/03/${name}/`;
    for (const co of ["zzta", "zztb"]) {
      site[`${new URL(at(co)).origin}/robots.txt`] = "User-agent: *";
      site[at(co)] = page({ title: "Newsroom" });
      for (const name of ["harbour-crane", "river-ferry"]) site[link(co, name)] = page({ title: `Made-up ${name.replace("-", " ")} of ${co} waits for the tide`, body: `<p>${"The river ferry waits for the tide. A robot crane works without a driver. ".repeat(8)}</p>` });
    }
    const w = pickWorld({ site, add: (s) => ({ key: `src_${s.endpoint.replace(/[^a-z]/g, "")}`, result: "added" }) }), n = (id, co) => 1 + endpoints(w, id).indexOf(at(co));
    const follow = async (co, name, now) => { const id = await w.ready({ input: link(co, name) }, 72, now); assert.ok(n(id, co), at(co)); await answered(w, id, pick(n(id, co), FERRY), now); return id; };
    const one = await follow("zzta", "harbour-crane", NOW);
    assert.equal(w.search(one).state, "live", at("zzta"));
    await w.change(one, "stop_source", {}, NOW + MIN);
    const other = await follow("zztb", "harbour-crane", NOW + HOUR), again = await follow("zzta", "river-ferry", NOW + 2 * HOUR), key = w.plan(one).picks[0].key;
    assert.deepEqual([w.search(other).state, w.plan(again).picks[0].why, w.plan(again).picks[0].of, state(w, key)], ["live", "muted", key, "stopped"], at("zzta"));
  }
});

test("two stopped sources on one website: one tap starts the place that was chosen, and the other stays stopped", async () => {
  for (const order of [[1, 2], [2, 1]]) {
    const w = siteWorld({ only: false }), one = await w.follow({}, { picks: [{ place: 1, words: WORDS }, { place: 2, words: WORDS }] }), two = await w.ready({ input: SECOND });
    assert.deepEqual([state(w), state(w, MARKETS)], ["live", "live"]);
    for (const place of order) assert.equal((await w.change(one, "stop_source", { place: String(place) }, NOW + place * MIN)).status, 200);
    await answered(w, two, pick(2, FERRY), NOW + 5 * MIN);
    await w.apply(NOW + 6 * MIN);
    assert.deepEqual([picks(w, two), w.plan(two).picks[0].of, w.search(two).state], [[[2, "failed", "muted"], [1, "failed", "muted"]], MARKETS, "nothing"]);
    const html = await view(w, two, NOW + HOUR);
    assert.equal(pills(html).filter((p) => p === "Follow again").length, 1, "the two read the same, so the page names the chosen one");
    assert.equal((await w.change(two, "resume_source", { place: "2" }, NOW + HOUR)).status, 200);
    for (let i = 1; i < 4; i++) await w.apply(NOW + HOUR + i * MIN);
    assert.deepEqual([w.search(two).state, state(w, MARKETS), state(w), marks(w, STOP_KEY)], ["live", "live", "stopped", 1]);
  }
});

test("Follow again on another place of the website keeps the stop of the source that was stopped: a later request does not start it", async () => {
  const third = `${HOST}/markets/2026/03/night-ferry/`, w = siteWorld({ only: false, site: { [third]: FERRY_PAGE("", "Made-up night ferry keeps to the tide") } });
  const one = await w.follow(), two = await w.ready({ input: SECOND });
  await w.change(one, "stop_source", {}, NOW + MIN);
  await answered(w, two, pick(2, FERRY), NOW + 2 * MIN);
  await w.apply(NOW + 3 * MIN);
  assert.deepEqual([w.plan(two).picks[0].key, w.plan(two).picks[0].of], [MARKETS, DAILY]);
  assert.equal((await w.change(two, "resume_source", { place: "2" }, NOW + 4 * MIN)).status, 200);
  await w.apply(NOW + 5 * MIN);
  assert.deepEqual([state(w, MARKETS), state(w), marks(w, `${STOP_KEY}${DAILY}`)], ["live", "stopped", 1]);
  const three = await w.ready({ input: third }, 72, NOW + HOUR);
  await answered(w, three, pick(1, FERRY), NOW + HOUR);
  await w.apply(NOW + HOUR + MIN);
  assert.deepEqual([picks(w, three), state(w), sub(w)], [[[1, "failed", "muted"], [2, "live", undefined]], "stopped", "removed"]);
  assert.match(words(await view(w, one, NOW + 2 * HOUR)), /Not following daily\.example\.com any more/);
});

test("a listed source that the copy follows is never refused for a stop on its website, and three articles of it keep the website open", async () => {
  // own: the place that is picked leads to the listed source itself; else to a new source beside it, and its articles tell where it stands.
  // One or two say nothing: a quiet news search with a single article from there would open a website that the analyst has stopped.
  for (const [count, own] of [[0, true], [1, true], [5, true], [1, false], [2, false], [3, false], [5, false]]) {
    const w = siteWorld({ only: false, add: (s) => (own && s.endpoint === LIST ? { key: LISTED, result: "exists" } : { key: KEYS[s.endpoint], result: "added" }) });
    subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
    for (let i = 0; i < count; i++) w.env.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen) VALUES (?, ?, ?, 'Syn', ?)").run(80_000 + i, LISTED, `${HOST}/syn-${i}`, iso(NOW));
    const one = await w.follow(), two = await w.ready({ input: SECOND });
    await w.change(one, "stop_source", {}, NOW + MIN);
    await answered(w, two, pick(2, FERRY), NOW + 2 * MIN);
    for (let i = 3; i < 6; i++) await w.apply(NOW + i * MIN);
    const open = own || count >= 3;
    assert.deepEqual([picks(w, two), w.search(two).state, state(w)], [open ? [[2, "live", undefined]] : [[2, "failed", "muted"], [1, "failed", "muted"]], open ? "live" : "nothing", "stopped"], `${count} articles, own ${own}`);
  }
  // Without a session's pick: the code goes on from the stopped place to the one that is followed.
  const w = siteWorld({ only: false, add: (s) => (s.endpoint === LIST ? { key: LISTED, result: "exists" } : { key: DAILY, result: "added" }) });
  subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  const one = await w.follow(), two = await w.ready({ input: SECOND });
  await w.change(one, "stop_source", {}, NOW + MIN);
  for (let i = 0; i < 3; i++) await w.apply(T + i * MIN);
  assert.deepEqual([picks(w, two), state(w)], [[[1, "failed", "muted"], [2, "live", undefined]], "stopped"]);
});

test("not in place of a silent source: the stopped one stays stopped, and the page says that it was the only other way in", async () => {
  const w = siteWorld({ only: false }), one = await w.follow({}, pick(2, WORDS)), two = await w.follow({ input: SECOND }, pick(1, FERRY)), at = NOW + 4 * DAY;
  assert.deepEqual([state(w), state(w, MARKETS)], ["live", "live"]);
  await w.change(one, "stop_source", {}, at);
  const mirror = (now) => { w.env.NEWS.exec("DELETE FROM source_state; DELETE FROM mirror_meta"); w.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?)").run(iso(now)); w.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES (?, ?)").run(DAILY, iso(NOW)); };
  mirror(at);
  await w.apply(at);
  await w.find(at, 4);
  for (let i = 5; i < 9; i++) { mirror(at + i * MIN); await w.apply(at + i * MIN); }
  assert.deepEqual([picks(w, two), state(w, MARKETS), sub(w, MARKETS), state(w)], [[[1, "live", undefined], [2, "failed", "muted"]], "stopped", "removed", "live"]);
  mirror(at + HOUR);
  assert.match(words(await view(w, two, at + HOUR)), /It has not answered since .* The only other way in is one you stopped following\./);
});

test("not as the second place that a session adds", async () => {
  const w = siteWorld({ only: false }), one = await w.follow({}, pick(2, WORDS)), two = await w.ready({ input: SECOND });
  await w.apply(T);
  assert.deepEqual([w.plan(two).auto, state(w)], [1, "live"]);
  await w.take("run-x", T + MIN);
  assert.equal((await w.answer(two, { picks: [{ place: 1, words: FERRY }, { place: 2, words: FERRY }], reason: "covers_topic" }, { run_id: "run-x", now: T + 2 * MIN })).status, 200);
  await w.change(one, "stop_source", {}, T + 3 * MIN);
  await w.apply(T + 4 * MIN);
  assert.deepEqual([picks(w, two), state(w, MARKETS), sub(w, MARKETS), w.search(two).state], [[[1, "live", undefined], [2, "failed", "muted"]], "stopped", "removed", "live"]);
});

test("Stop while the feed switches the source on for another request: it is stopped again there, and the other request does not hold it", async () => {
  for (const at of ["propose", "change"]) {
    const w = siteWorld(), one = await w.follow(), two = await w.ready({ input: SECOND }), real = w.env.FEED[at];
    let tapped = false;
    w.env.FEED[at] = async (a) => { if (!tapped && (at === "propose" || a.do === "resume")) { tapped = true; await w.change(one, "stop_source", {}, NOW + MIN); } return real(a); };
    await answered(w, two, pick(1, FERRY), NOW + MIN);
    await w.apply(NOW + 2 * MIN);
    assert.deepEqual([tapped, state(w), sub(w), picks(w, two), w.holders().map((h) => h.request_id)], [true, "stopped", "removed", [[1, "failed", "muted"]], [one]], at);
  }
});

test("a muted source that was added is not picked, not looked at as silent, and Follow again takes the mute away", async () => {
  const w = siteWorld(), one = await w.follow(), two = await w.ready({ input: SECOND });
  w.env.DB.exec(`INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('${DAILY}', 'mute', '${iso(NOW)}')`);
  await answered(w, two, pick(1, FERRY), NOW + MIN);
  assert.deepEqual([picks(w, two), state(w), sub(w) === "removed"], [[[1, "failed", "muted"]], "live", false]);
  assert.match(words(await view(w, one, NOW + HOUR)), /Not following daily\.example\.com any more/);
  const at = NOW + 4 * DAY;
  w.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?)").run(iso(at));
  w.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES (?, ?)").run(DAILY, iso(NOW));
  await w.apply(at);
  assert.equal(JSON.parse(w.search(one).done_json ?? "{}").silent, undefined);
  assert.equal((await w.change(one, "resume_source", {}, at)).status, 200);
  assert.deepEqual(w.rows("SELECT * FROM source_prefs"), []);
  // The other request says that it does not follow it, and has a button of its own.
  const html = await view(w, two, at);
  assert.match(words(html), /You had stopped following it when this request found it, so this request does not follow it\./);
  assert.ok(pills(html).includes("Follow it for this request"));
  assert.equal((await w.change(two, "resume_source", {}, at)).status, 200);
  await w.apply(at + MIN);
  assert.equal(w.search(two).state, "live");
});

test("a source of the list that was muted: the button of a request that follows nothing takes the mute away", async () => {
  const w = siteWorld({ add: () => ({ key: LISTED, result: "exists" }) });
  subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  w.env.DB.exec(`INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('${LISTED}', 'mute', '${iso(NOW)}')`);
  const id = await w.follow();
  assert.equal(w.search(id).state, "nothing");
  assert.equal((await w.change(id, "resume_source", { place: "7" })).status, 409);
  w.env.DB.exec(`INSERT INTO meta (key, value) VALUES ('added_hold_until', '${iso(NOW + HOUR)}')`);
  assert.equal((await w.change(id, "resume_source")).status, 503, "the copy goes back to an older version");
  w.env.DB.exec("DELETE FROM meta WHERE key = 'added_hold_until'");
  assert.equal((await w.change(id, "resume_source")).status, 200);
  await w.apply(NOW + MIN);
  assert.deepEqual([w.rows("SELECT * FROM source_prefs"), w.search(id).state, w.subs()[0].status], [[], "live", "active"]);
});

test("a stopped source brings no left-out article back until it is followed again", async () => {
  const w = siteWorld(), id = await w.follow(), item = w.aux(`${HOST}/left`, "A ferry line opens", { nm: 90_001, key: DAILY, state: "skipped", reason: "own_words", seen: iso(NOW) });
  const is = () => w.rows("SELECT state FROM aux_items WHERE id = ?", item)[0].state;
  await w.change(id, "stop_source");
  assert.equal((await w.change(id, "take_everything")).status, 200); // from an older page
  for (let i = 1; i < 3; i++) await undatedBack(w.env, { now: NOW + i * MIN });
  assert.deepEqual([is(), marks(w, "requeue_due:")], ["skipped", 1]);
  await w.change(id, "resume_source", {}, NOW + HOUR);
  assert.deepEqual([is(), marks(w, "requeue_due:")], ["pending", 0]);
});

test("a stopped source that a publish put on the list and muted: Follow again counts for the next publish too", async () => {
  const w = siteWorld({ add: () => ({ key: LISTED, result: "exists" }) });
  subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  const id = await w.follow();
  w.env.DB.exec(`INSERT INTO added_sources (source_key, name, adapter, lane, entity, status_label, state, added_at) VALUES ('${LISTED}', 'Syn', 'rss', 'aux_public', 'syn', 'media', 'stopped', 't');
    INSERT INTO meta (key, value) VALUES ('${STOP_KEY}${LISTED}', 't'); INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('${LISTED}', 'mute', 't')`);
  assert.equal((await w.change(id, "resume_source")).status, 200);
  // scripts/copy/added.mjs muteListed mutes what is stopped here.
  assert.deepEqual([state(w, LISTED), w.rows("SELECT * FROM source_prefs"), marks(w, STOP_KEY)], ["live", [], 0]);
});
