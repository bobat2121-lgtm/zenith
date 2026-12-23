// What becomes of a pick (worker/src/ask-apply.js): the feed is asked, the source, its holder and its words are written down, and
// only then is it switched on. The feed is the real one, on a pool in memory (helpers/pick.js).
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { MIN, HOUR, DAY, NOW, SECOND, iso, pickWorld, posts } from "./helpers/pick.js";
import { subscribe } from "./helpers/feed.js";

hookJsonImports();
const { chooseNext, wordsNow, OWN_PICK_MS } = await import("../worker/src/ask-apply.js");
const { isAdded, loadAdded } = await import("../worker/src/source-lists.js");
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const LISTED = Object.keys(AUX.sources).find((k) => k.startsWith("src_") && !COVERED.sources[k] && !COVERED.counterparty[k]) ?? Object.keys(AUX.sources).find((k) => !k.startsWith("edgar_") && !COVERED.sources[k]);
const WORDS = ["robot crane", "without a driver"], PICK = { picks: [{ place: 1, words: WORDS }], reason: "covers_topic" };

test("a pick: proposed paused, written down, then switched on; the page may say so ten minutes after the search began", async () => {
  const w = pickWorld(), id = await w.follow();
  const [s] = w.sources();
  assert.deepEqual([s.state, s.name, s.lane, s.tested_request, s.tested_n], ["live", "daily.example.com", "aux_public", id, 1]);
  assert.deepEqual([w.holders(), w.words(id)], [[{ source_key: s.source_key, request_id: id }], WORDS]);
  assert.deepEqual([w.search(id).state, w.search(id).next_at, w.search(id).say_after], ["live", null, iso(NOW + 10 * MIN)]);
  assert.deepEqual(w.calls.filter(([k]) => k !== "test"), [["propose", id * 100 + 1], ["change", "resume"]]);
  const [sub] = w.subs();
  assert.deepEqual([sub.source_key, sub.origin, sub.lane, sub.start_at, sub.terms_json, sub.status === "paused"], [s.source_key, "ask", "aux_public", iso(NOW), null, false]);
  await loadAdded(w.env);
  assert.ok(isAdded(s.source_key));
  assert.deepEqual(w.events(id).slice(-3), ["picked", "source_on", "words_on"]);
  // What only served the choice is gone; the chosen place keeps its addresses for the source's first day.
  assert.deepEqual(w.rows("SELECT n, items_json IS NULL AS posts, addresses_json IS NULL AS addresses FROM ask_tested ORDER BY n"), [{ n: 1, posts: 1, addresses: 0 }, { n: 2, posts: 1, addresses: 1 }]);
  const before = w.calls.length;
  await w.apply(NOW + MIN);
  assert.equal(w.calls.length, before, "nothing is left to do");
});

test("a tick that ended after the feed's answer: the next one gets the same key and goes on", async () => {
  const w = pickWorld(), id = await w.ready(), feed = { ...w.env.FEED };
  await w.take();
  await w.answer(id, PICK);
  w.env.FEED.change = async () => null; // no answer
  await w.apply();
  assert.deepEqual([w.sources()[0].state, w.search(id).state, w.plan(id).picks[0].state, w.search(id).next_at], ["paused", "applying", "todo", iso(NOW + MIN)]);
  assert.equal(w.subs()[0].status, "paused");
  w.env.FEED.change = feed.change;
  await w.apply(NOW + 30_000);
  assert.equal(w.sources()[0].state, "paused", "not before its time");
  await w.apply(NOW + MIN);
  assert.deepEqual([w.sources().map((s) => s.state), w.search(id).state, w.subs().length], [["live"], "live", 1]);
});

test("the feed says wait: after a minute, every ten minutes for an hour, hourly, and after six hours the next place; a refusal at once", async () => {
  let busy = true;
  const w = pickWorld({ add: (s) => (busy && s.adapter === "rss" ? { result: "wait" } : { key: `src_${s.adapter}`, result: "added" }) }), id = await w.ready();
  w.env.FEED.propose = ((real) => async (a) => (busy && a.source.adapter === "rss" ? (w.calls.push(["propose", a.request_id]), { result: "wait", words: "x" }) : real(a)))(w.env.FEED.propose);
  await w.take();
  await w.answer(id, PICK);
  const at = [];
  for (let t = NOW; t < NOW + 8 * HOUR; t += MIN) { const n = w.calls.length; await w.apply(t); if (w.calls.slice(n).some(([k, v]) => k === "propose" && v === id * 100 + 1)) at.push((t - NOW) / MIN); }
  assert.deepEqual(at, [0, 1, 11, 21, 31, 41, 51, 61, 121, 181, 241, 301, 361]);
  assert.deepEqual([w.plan(id).picks.map((p) => [p.n, p.state]), w.sources()[0].source_key], [[[1, "failed"], [2, "live"]], "src_html"]);
  assert.ok(w.events(id).includes("refused"));
  // Refused: the next place in the same minute or the one after.
  const v = pickWorld({ add: (s) => (s.adapter === "rss" ? { result: "refused", reason: "robots" } : { key: "src_html", result: "added" }) }), other = await v.ready();
  v.env.FEED.propose = ((real) => async (a) => (a.source.adapter === "rss" ? { result: "refused", reason: "unreadable", words: "x" } : real(a)))(v.env.FEED.propose);
  await v.take();
  await v.answer(other, PICK);
  await v.apply();
  await v.apply(NOW + MIN);
  assert.deepEqual([v.plan(other).picks.map((p) => [p.n, p.state]), v.search(other).state], [[[1, "failed"], [2, "live"]], "live"]);
});

test("a feed that cannot be reached is not the place's fault: it is asked for as long as it takes", async () => {
  const w = pickWorld(), id = await w.ready(), real = w.env.FEED.propose;
  await w.take();
  await w.answer(id, PICK);
  w.env.FEED.propose = async () => { throw new Error("down"); };
  for (let t = NOW; t < NOW + 10 * HOUR; t += 10 * MIN) await w.apply(t);
  assert.deepEqual([w.plan(id).picks.map((p) => p.state), w.search(id).state], [["todo"], "applying"]);
  w.env.FEED.propose = real;
  await w.apply(NOW + 12 * HOUR);
  assert.equal(w.search(id).state, "live");
});

test("no place can be followed: nothing found, and again in a week", async () => {
  const w = pickWorld(), id = await w.ready();
  w.env.FEED.propose = async () => ({ result: "refused", reason: "unreadable", words: "x" });
  await w.take();
  await w.answer(id, PICK);
  for (let i = 0; i < 4; i++) await w.apply(NOW + i * MIN);
  assert.deepEqual([w.search(id).state, w.plan(id).nothing, w.sources(), w.search(id).next_at], ["nothing", "cannot_follow", [], iso(NOW + 2 * MIN + 7 * DAY)].map((v, i) => (i === 3 ? w.search(id).next_at : v)));
  assert.ok(Date.parse(w.search(id).next_at) >= NOW + 7 * DAY);
});

test("six hours without an answer: the code picks, with its own words, and a session may still add some", async () => {
  const w = pickWorld(), id = await w.ready();
  await w.take("run-0", NOW + 5 * HOUR + 30 * MIN);
  await w.apply(NOW + OWN_PICK_MS);
  assert.equal(w.search(id).state, "leased", "a session has it");
  const at = NOW + OWN_PICK_MS + 30 * MIN;
  await w.apply(at);
  assert.deepEqual([w.search(id).state, w.plan(id).auto, w.words(id)], ["live", 1, ["crane", "robot", "robot crane"]]);
  assert.deepEqual(w.rows("SELECT actor FROM ask_events WHERE event = 'picked'"), [{ actor: "zenith" }]);
  // Offered once more, for its words. They only add.
  const [r] = (await w.take("run-1", at + MIN)).requests;
  assert.deepEqual([r.request_id, r.started_already, r.quoted.links], [id, true, []]);
  assert.equal((await w.answer(id, { picks: [{ place: 1, words: ["without a driver", "tide table"] }], reason: "covers_topic" }, { now: at + 2 * MIN })).state, "live");
  await w.apply(at + 3 * MIN);
  assert.deepEqual([w.words(id), w.sources().map((s) => s.state), w.search(id).state], [["crane", "robot", "robot crane", "tide table", "without a driver"], ["live"], "live"]);
  assert.deepEqual((await w.take("run-2", at + HOUR)).requests, []);
});

test("cancelled or undone between the pick and the feed's answer: nothing is switched on", async () => {
  const w = pickWorld(), id = await w.ready(), real = w.env.FEED.propose;
  await w.take();
  await w.answer(id, PICK);
  w.env.FEED.propose = async (a) => { const r = await real(a); await w.change(id, "cancel"); return r; };
  await w.apply();
  assert.deepEqual([w.sources(), w.holders(), w.words(id), w.search(id).state, w.subs().filter((s) => s.status !== "removed")], [[], [], [], "undone", []]);
  // And between the source's row and the switch.
  const v = pickWorld(), other = await v.ready(), change = v.env.FEED.change;
  await v.take();
  await v.answer(other, PICK);
  v.env.FEED.change = async (a) => { if (a.do === "resume") await v.change(other, "cancel"); return change(a); };
  await v.apply();
  await v.apply(NOW + MIN);
  assert.deepEqual([v.sources().map((s) => s.state), v.holders(), v.words(other), v.subs().map((s) => s.status)], [["stopped"], [], [], ["removed"]]);
});

test("a source of the copy's own list: what it was followed with stays, as request 0's; the request adds its words", async () => {
  for (const terms of [null, ["wind farm"]]) {
    const w = pickWorld({ add: () => ({ key: LISTED, result: "exists" }) });
    subscribe(w.feed, "a00", LISTED, { terms, start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
    const id = await w.ready();
    await w.take();
    await w.answer(id, PICK);
    await w.apply();
    assert.equal(w.search(id).state, "live");
    assert.deepEqual([w.sources(), w.holders()], [[], [{ source_key: LISTED, request_id: 0 }, { source_key: LISTED, request_id: id }]]);
    assert.deepEqual([w.words(0), w.words(id)], [terms ?? [], WORDS]);
    assert.deepEqual([w.subs()[0].origin, w.subs()[0].terms_json], ["onboarding", null], "the feed sends all of it; the words apply here");
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM source_holders WHERE released_at IS NOT NULL")[0].n, 0);
  }
});

test("two requests on one source: one hold and one set of words each", async () => {
  const w = pickWorld(), one = await w.follow();
  const two = await w.ready({ input: SECOND });
  await w.take("run-two");
  await w.answer(two, { picks: [{ place: 1, words: ["tide table", "river ferry"] }], reason: "covers_topic" }, { run_id: "run-two" });
  await w.apply();
  assert.deepEqual([w.sources().length, w.holders().map((h) => h.request_id), w.words(one), w.words(two)], [1, [one, two], WORDS, ["river ferry", "tide table"]]);
});

test("a place without dates is read once more; one whose addresses change on every read is not taken", async () => {
  let turn = 0;
  const w = pickWorld({ read: (s) => ({ ok: true, items: posts(8, { dated: false }).map((p) => (s.adapter === "rss" ? { ...p, url: `${p.url}?v=${turn}` } : p)) }) }), id = await w.ready();
  turn = 1;
  await w.take();
  await w.answer(id, PICK);
  await w.apply();
  await w.apply(NOW + MIN);
  assert.deepEqual(w.plan(id).picks.map((p) => [p.n, p.state, p.why]), [[1, "failed", "changes"], [2, "live", undefined]]);
});

test("while the copy goes back to an older version nothing new is switched on", async () => {
  const w = pickWorld(), id = await w.ready();
  await w.take();
  await w.answer(id, PICK);
  w.env.DB.exec(`INSERT INTO meta (key, value) VALUES ('added_hold_until', '${iso(NOW + HOUR)}')`);
  await w.apply();
  assert.deepEqual([w.search(id).state, w.sources()], ["applying", []]);
  await w.apply(NOW + HOUR + MIN);
  assert.equal(w.search(id).state, "live");
});

// --- A source that stops answering ------------------------------------------------------------------------------------------
const mirror = (w, now, reads) => {
  w.env.NEWS.exec("DELETE FROM source_state; DELETE FROM mirror_meta");
  w.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?)").run(iso(now));
  for (const [key, at] of Object.entries(reads)) w.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES (?, ?)").run(key, at === null ? null : iso(at));
};

test("three days without a good read: another tested place takes over and keeps the words, and the silent one goes", async () => {
  const w = pickWorld(), id = await w.follow(), [{ source_key: old }] = w.sources();
  const day2 = NOW + 2 * DAY, day3 = NOW + 3 * DAY + HOUR;
  mirror(w, day2, { [old]: NOW });
  await w.apply(day2);
  assert.equal(JSON.parse(w.search(id).done_json).silent, undefined);
  mirror(w, day3 - 2 * HOUR, { [old]: NOW });
  await w.apply(day3); // the mirror itself is old: nothing is known
  assert.equal(JSON.parse(w.search(id).done_json).silent, undefined);
  const at = day3 + 61 * MIN;
  mirror(w, at, { [old]: NOW });
  await w.apply(at);
  assert.equal(JSON.parse(w.search(id).done_json).silent.state, "looking");
  await w.find(at, 4);
  assert.equal(JSON.parse(w.search(id).done_json).silent.state, "found");
  await w.apply(at + 5 * MIN);
  assert.deepEqual(w.plan(id).picks.map((p) => [p.n, p.state]), [[1, "replaced"], [2, "live"]]);
  assert.deepEqual([w.words(id), w.sources().map((s) => s.state).sort(), w.holders().length], [WORDS, ["live", "stopped"], 1]);
  assert.deepEqual(w.subs().map((s) => s.status === "removed").sort(), [false, true]);
});

test("no other way in: it is said, the old source stays, and it is looked at again in a week", async () => {
  const w = pickWorld({ read: (s) => (s.adapter === "rss" ? { ok: true, items: posts() } : { ok: false, reason: "probe_failed" }) }), id = await w.follow(), [{ source_key: old }] = w.sources();
  let at = NOW + 4 * DAY;
  const silent = () => JSON.parse(w.search(id).done_json).silent;
  mirror(w, at, { [old]: NOW });
  await w.apply(at);
  await w.find(at, 4);
  assert.deepEqual([silent().state, w.sources()[0].state], ["none", "live"]);
  at += 2 * HOUR; mirror(w, at, { [old]: NOW }); await w.apply(at);
  assert.equal(silent().state, "none");
  at += 8 * DAY; mirror(w, at, { [old]: NOW }); await w.apply(at);
  assert.equal(silent().state, "looking");
  at += 2 * HOUR; mirror(w, at, { [old]: at }); await w.apply(at);
  assert.equal(silent(), undefined, "it answers again");
});

test("the words a place gets: Claude's, else the best counted ones, else all of a quiet place", () => {
  const place = (over = {}, row = {}) => ({ n: 1, result: "ok", posts_a_day: 5, title_only: 0, has_article: 0, words_json: "[]", headlines_json: JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ title: `Robot cranes ${i}` }))),
    source_json: JSON.stringify({ step: "site", status_label: "media", source: { adapter: "rss" }, ...over }), ...row });
  const counted = (...l) => ({ words_json: JSON.stringify(l.map(([word, posts]) => ({ word, posts }))) });
  assert.deepEqual(wordsNow(place({}, counted(["a one", 2])), ["mine", "too"]), ["mine", "too"]);
  assert.deepEqual(wordsNow(place({}, counted(["zero", 0], ["one", 1], ["two", 2], ["many", 9]))), ["one", "two"]);
  assert.deepEqual(wordsNow(place({}, counted(["zero", 0], ["one", 1]))), ["one", "zero"]);
  assert.deepEqual(wordsNow(place({}, counted(["many", 9]))), ["many"], "never the whole of it when a word catches the article");
  assert.equal(wordsNow(place()), null, "quiet, and no word: all of it");
  assert.deepEqual(wordsNow(place({}, { posts_a_day: 80 }), null, { title: "Robot cranes at work", text: "" }).includes("Robot"), true);
  for (const p of [place({ status_label: "public" }), place({ step: "federal" }), place({ source: { adapter: "edgar" } })]) assert.equal(wordsNow(p, ["x", "y"]), null);
  assert.equal(wordsNow(place({}, { title_only: 1, ...counted(["one", 1]) })), null);
  // The next place: one that holds the article, then one that has news like it.
  const rows = [place({}, { n: 1, ...counted(["w", 0]) }), place({}, { n: 2, ...counted(["w", 2]) }), place({}, { n: 3, has_article: 1 }), place({}, { n: 4, result: "failed" })];
  assert.deepEqual([chooseNext(rows)?.n, chooseNext(rows, [3])?.n, chooseNext(rows, [3, 2])], [3, 2, null]);
});

test("without the tables nothing throws, and other steps of the tick go on", async () => {
  const w = pickWorld();
  w.env.DB = zenithDb();
  w.env.DB.exec("DROP TABLE source_holders; DROP TABLE ask_tested");
  assert.deepEqual(await w.apply(), { applied: 0 });
});
