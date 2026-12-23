// The analyst's own word comes first (worker/src/ask-pick.js decided, ask-apply.js, ask-source-change.js): once they have narrowed a
// source, taken all of it, stopped it or kept it, no grading session changes it any more; Undo takes back all that a request
// brought; and what a change of words lets in comes back also when the first try failed. Made-up copy, sites and words.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { MIN, HOUR, DAY, NOW, SECOND, HOST, FEED, LIST, NEWSROOM, TITLE, iso, pickWorld, posts } from "./helpers/pick.js";
import { subscribe } from "./helpers/feed.js";

hookJsonImports();
const { OWN_PICK_MS } = await import("../worker/src/ask-apply.js");
const { OFFERS_MAX } = await import("../worker/src/ask-pick.js");
const { undatedBack } = await import("../worker/src/added-upkeep.js");
const { finishedAlerts } = await import("../worker/src/ask-done.js");
const { askPage } = await import("../worker/src/ask.js");
const { askView } = await import("../worker/src/portal-ask.js");
const { loadAdded, missesWords } = await import("../worker/src/source-lists.js");
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const LISTED = Object.keys(AUX.sources).find((k) => !k.startsWith("edgar_") && !AUX.sources[k].sec && !COVERED.sources[k]);
const WORDS = ["robot crane", "without a driver"], WHO = { actor: "app", via: "access", request_id: null };
const MORE = { picks: [{ place: 1, words: ["tide table", "a driver"] }, { place: 2, words: WORDS }], reason: "covers_topic" };
const DAILY = { [FEED]: "src_syndaily", [LIST]: "src_synmarkets" };
const view = async (w, id, now = NOW) => String((await askView({ auth: { ok: true }, url: new URL(`https://zenith.test/p/ask${id ? `?r=${id}` : ""}`), env: w.env, now, who: WHO, form: null, tickers: ["TST"], ask: { page: (o) => askPage(w.env, o) } })).body);
const words = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const key = (w) => w.sources()[0].source_key;
let nm = 70_000;
const leftOut = (w, source, title) => w.aux(`${HOST}/b${++nm}`, title, { nm, key: source, state: "skipped", reason: "own_words", seen: iso(NOW) });
const stateOf = (w, item) => w.rows("SELECT state FROM aux_items WHERE id = ?", item)[0].state;
const misses = async (w, source, title = "Something else") => { await loadAdded(w.env); return missesWords({ source_key: source, title, body: "" }); };

// A source the code started by itself, six hours after Send.
const T = NOW + OWN_PICK_MS;
async function started() {
  const w = pickWorld({ add: (s) => ({ key: DAILY[s.endpoint] ?? "src_synother", result: "added" }) }), id = await w.ready();
  await w.apply(T);
  assert.deepEqual([w.search(id).state, w.plan(id).auto, w.sources().length], ["live", 1, 1]);
  return { w, id };
}
const BUTTONS = [["narrow", { word: ["harbour"] }], ["take_everything", {}], ["stop_source", {}], ["keep_source", {}]];
const stands = (w, id) => ({ words: w.words(id), sources: w.sources(), subs: w.subs().map((s) => [s.source_key, s.status]), holders: w.holders() });

test("a source the code started: after each of the four buttons it is offered to no session", async () => {
  for (const [what, body] of BUTTONS) {
    const { w, id } = await started();
    assert.equal((await w.change(id, what, body, T + MIN)).status, 200, what);
    assert.deepEqual((await w.take("run-1", T + 2 * MIN)).requests, [], what);
    assert.doesNotMatch(words(await view(w, id, T + HOUR)), /Words may be added/, what);
  }
});

test("a button between the hand-out and the answer: the answer is refused, and nothing of the source changes", async () => {
  for (const [what, body] of BUTTONS) {
    const { w, id } = await started();
    assert.equal((await w.take("run-1", T + MIN)).requests.length, 1);
    await w.change(id, what, body, T + 2 * MIN);
    const was = stands(w, id), a = await w.answer(id, MORE, { now: T + 3 * MIN });
    assert.equal(a.status, 409, what);
    for (let i = 4; i < 7; i++) await w.apply(T + i * MIN);
    assert.deepEqual(stands(w, id), was, what);
  }
});

test("a button between the answer and the tick: neither its words nor its second place come", async () => {
  for (const [what, body] of BUTTONS) {
    const { w, id } = await started();
    await w.take("run-1", T + MIN);
    assert.equal((await w.answer(id, MORE, { now: T + 2 * MIN })).status, 200);
    await w.change(id, what, body, T + 3 * MIN);
    const was = stands(w, id);
    for (let i = 4; i < 7; i++) await w.apply(T + i * MIN);
    assert.deepEqual(stands(w, id), was, what);
    assert.deepEqual([w.search(id).state, w.search(id).next_at, w.plan(id).picks.map((p) => [p.n, p.state, p.why, p.more])], ["live", null, [[1, "live", undefined, undefined], [2, "failed", "stopped", undefined]]], what);
  }
});

test("Stop while the second place is being switched on: it is not, and it is given up again", async () => {
  const { w, id } = await started(), propose = w.env.FEED.propose;
  await w.take("run-1", T + MIN);
  await w.answer(id, MORE, { now: T + 2 * MIN });
  w.env.FEED.propose = async (a) => { const r = await propose(a); await w.change(id, "stop_source", {}, T + 3 * MIN); return r; };
  await w.apply(T + 3 * MIN);
  await w.apply(T + 4 * MIN);
  assert.deepEqual([w.sources().map((s) => s.state), w.subs().filter((s) => s.status !== "removed")], [["stopped", "stopped"], []]);
});

test("without a button the words are added and the second place starts, as asked", async () => {
  const { w, id } = await started();
  await w.take("run-1", T + MIN);
  await w.answer(id, MORE, { now: T + 2 * MIN });
  await w.apply(T + 3 * MIN);
  assert.deepEqual([w.sources().map((s) => s.state), w.words(id).includes("tide table")], [["live", "live"], true]);
});

test("a source stopped from another request is not offered through this one", async () => {
  const { w, id } = await started();
  w.env.DB.exec("UPDATE added_sources SET state = 'stopped'");
  assert.deepEqual((await w.take("run-1", T + MIN)).requests, []);
  assert.equal(JSON.parse(w.search(id).done_json ?? "{}").answered, undefined);
});

test("a hand-out that no session answers is made three times, then no more", async () => {
  const { w, id } = await started(), got = [];
  assert.match(words(await view(w, id, T + 11 * MIN)), /Words may be added at the next grading run/);
  for (let i = 0; i < 5; i++) got.push((await w.take(`run-${i}`, T + (i + 1) * HOUR)).requests.length);
  assert.deepEqual(got, [1, 1, 1, 0, 0]);
  assert.equal(OFFERS_MAX, 3);
  assert.doesNotMatch(words(await view(w, id, T + 6 * HOUR)), /Words may be added/);
});

test("after three refused answers the page promises no more words, and the request is handed out no more", async () => {
  const { w, id } = await started();
  await w.take("run-1", T + MIN);
  for (let i = 0; i < 3; i++) {
    assert.match(words(await view(w, id, T + 11 * MIN)), /Words may be added at the next grading run/, `after ${i}`);
    assert.equal((await w.answer(id, { picks: [{ place: 99, words: WORDS }], reason: "covers_topic" }, { now: T + 2 * MIN })).status, 422);
  }
  assert.deepEqual((await w.take("run-2", T + HOUR)).requests, []);
  assert.match(words(await view(w, id, T + HOUR)), /Started automatically|Following daily\.example\.com/);
  assert.doesNotMatch(words(await view(w, id, T + HOUR)), /Words may be added/);
});

// --- Narrow, and taking it back ------------------------------------------------------------------------------------------------
test("a source of the first list without words, narrowed and undone: it leaves nothing out any more", async () => {
  for (const back of ["undo", "take_everything"]) {
    const w = pickWorld({ add: () => ({ key: LISTED, result: "exists" }) });
    subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
    const id = await w.follow();
    assert.equal(await misses(w, LISTED), false, "the list follows all of it");
    await w.change(id, "narrow", { word: ["crane"] });
    assert.deepEqual([w.words(0), await misses(w, LISTED)], [["crane"], true]);
    // Narrowed again: the list has the new word, not both.
    await w.change(id, "narrow", { word: ["harbour"] });
    assert.deepEqual([w.words(0), w.words(id)], [["harbour"], ["harbour"]]);
    const item = leftOut(w, LISTED, "A ferry line opens");
    assert.equal((await w.change(id, back)).status, 200);
    assert.deepEqual([w.words(0), w.words(id), await misses(w, LISTED), stateOf(w, item)], [[], [], false, "pending"], back);
  }
});

test("Narrow for two requests: Undo of the one that narrowed gives the other all of it back; words of its own stay", async () => {
  const both = async () => {
    const w = pickWorld(), one = await w.follow(), two = await w.follow({ input: SECOND }, { picks: [{ place: 1, words: ["river ferry", "tide"] }] });
    await w.change(two, "take_everything");
    await w.change(one, "narrow", { word: ["crane"] });
    assert.deepEqual([w.words(one), w.words(two)], [["crane"], ["crane"]]);
    return { w, one, two };
  };
  const a = await both(), item = leftOut(a.w, key(a.w), "A ferry line opens");
  await a.w.change(a.one, "undo");
  assert.deepEqual([a.w.words(a.two), a.w.sources()[0].state, stateOf(a.w, item)], [[], "live", "pending"]);
  const b = await both();
  await b.w.change(b.two, "narrow", { word: ["ferry"] });
  await b.w.change(b.one, "undo");
  assert.deepEqual(b.w.words(b.two), ["ferry"], "chosen for this one");
});

test("what a change of words lets in comes back on a later tick when the first try failed", async () => {
  for (const [what, body] of [["take_everything", {}], ["narrow", { word: ["ferry"] }]]) {
    const w = pickWorld(), id = await w.follow(), item = leftOut(w, key(w), "Another ferry"), news = w.env.NEWS;
    w.env.NEWS = { prepare() { throw new Error("made up"); }, batch() { throw new Error("made up"); } };
    assert.equal((await w.change(id, what, body)).status, 200);
    assert.equal(stateOf(w, item), "skipped");
    const marks = () => w.rows("SELECT key FROM meta WHERE key LIKE 'requeue_due%'").length;
    assert.equal(marks(), 1);
    await undatedBack(w.env, { now: NOW + MIN });
    assert.equal(marks(), 1, "still not");
    w.env.NEWS = news;
    w.env.ASK_EXTEND = "off"; // the source is followed under every value
    await undatedBack(w.env, { now: NOW + 2 * MIN });
    assert.deepEqual([stateOf(w, item), marks()], ["pending", 0], what);
  }
});

// --- Undo, the rule and the other requests about the article -------------------------------------------------------------------------
test("Undo from a second request about the article: the rule goes, whether the two grades agree or not", async () => {
  for (const second of ["85", "20"]) {
    const w = pickWorld(), one = await w.follow({}, { rule: "robot cranes at ports" });
    await w.change(one, "keep_rule");
    const two = await w.ask({ want_score: second, why: "Again" });
    assert.notEqual(two, one);
    assert.equal((await w.change(two, "undo")).status, 200);
    assert.deepEqual([w.rows("SELECT state FROM kept_rules"), w.search(one).state, w.holders()], [[{ state: "off" }], "undone", []], second);
    // With 20 it went when that grade was sent.
    assert.match(words(await view(w, one, NOW + HOUR)), second === "85" ? /The rule “.*” is switched off, because its request was taken back\./ : /no longer differ that way\./);
  }
});

test("Undo or Cancel of the newer grade: a rule that the grade left in force does not bear out goes", async () => {
  for (const what of ["undo", "cancel"]) {
    const w = pickWorld(), one = await w[what === "undo" ? "follow" : "ready"]({ want_score: "45" }), two = await w.ask({ want_score: "85", why: "Again" }), three = await w.ask({ want_score: "", why: "And again" });
    // Of a request that is neither the search's nor the one taken back.
    w.env.DB.exec(`INSERT INTO kept_rules (request_id, topic, direction, text, state, drafted_at, kept_at) VALUES (${three}, 'robot cranes', 'raise', 'Grade robot cranes higher', 'on', '${iso(NOW)}', '${iso(NOW)}')`);
    assert.equal((await w.change(two, what)).status, 200);
    assert.deepEqual([w.rows("SELECT state FROM kept_rules"), w.search(one).state], [[{ state: "off" }], "undone"], what);
  }
});

test("Forget my grade: a suggested rule says that, not that the grades agree", async () => {
  const w = pickWorld(), id = await w.follow({}, { rule: "robot cranes at ports" });
  await w.change(id, "remove_grade");
  assert.match(words(await view(w, id, NOW + HOUR)), /is withdrawn, because you took your grade back\./);
});

test("Undo says so when the source stays, for another request or for the list", async () => {
  const w = pickWorld(), one = await w.follow(), two = await w.follow({ input: SECOND }, { picks: [{ place: 1, words: ["river ferry", "tide"] }] });
  await w.change(one, "undo");
  assert.match(words(await view(w, one, NOW + HOUR)), /Its words, grade and rule are taken back\. The source stays, because another request follows it\./);
  await w.change(two, "undo");
  assert.match(words(await view(w, two, NOW + HOUR)), /Its source, words, grade and rule are taken back\. Cards/);
  const v = pickWorld({ add: () => ({ key: LISTED, result: "exists" }) });
  subscribe(v.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  const id = await v.follow();
  await v.change(id, "undo");
  assert.match(words(await view(v, id, NOW + HOUR)), /The source stays, because it is on your own list\./);
});

// --- Which places --------------------------------------------------------------------------------------------------------------------
test("two picks that lead to one source: the second adds its words and is the same source; whole stays whole", async () => {
  const one = (o) => pickWorld({ add: () => ({ key: "src_synone", result: "added" }), ...o }), both = { picks: [{ place: 1, words: WORDS }, { place: 2, words: ["tide table", "a driver"] }], reason: "covers_topic" };
  const w = one(), id = await w.ready();
  await w.take();
  assert.equal((await w.answer(id, both)).status, 200);
  await w.apply();
  assert.deepEqual([w.plan(id).picks.map((p) => p.state), w.words(id), w.sources().map((s) => s.state), w.search(id).state, w.search(id).next_at], [["live", "same"], ["a driver", "robot crane", "tide table", "without a driver"], ["live"], "live", null]);
  assert.equal((words(await view(w, id, NOW + HOUR)).match(/Following daily\.example\.com/g) ?? []).length, 1);
  // The first of them is a page that is followed whole.
  const v = one(), other = await v.ready();
  await v.take();
  await v.answer(other, both);
  v.env.DB.exec(`UPDATE ask_extend SET answer_json = json_set(answer_json, '$.picks[0].whole', 1)`);
  await v.apply();
  assert.deepEqual([v.plan(other).picks.map((p) => p.state), v.words(other)], [["live", "same"], []]);
});

test("a source of the list that the analyst has muted is not picked: the next place, and with none the page and the phone say why", async () => {
  const w = pickWorld({ add: (s) => (s.adapter === "rss" ? { key: LISTED, result: "exists" } : { key: "src_synlist", result: "added" }) });
  subscribe(w.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  w.env.DB.exec(`INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('${LISTED}', 'mute', '${iso(NOW)}')`);
  const id = await w.follow();
  await w.apply(NOW + MIN);
  assert.deepEqual([w.plan(id).picks.map((p) => [p.n, p.state, p.why]), w.holders().map((h) => h.source_key)], [[[1, "failed", "muted"], [2, "live", undefined]], ["src_synlist"]]);
  const v = pickWorld({ read: (s) => (s.adapter === "rss" ? { ok: true, items: posts() } : { ok: false, reason: "probe_failed" }), add: () => ({ key: LISTED, result: "exists" }) });
  subscribe(v.feed, "a00", LISTED, { start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  v.env.DB.exec(`INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('${LISTED}', 'mute', '${iso(NOW)}');
    INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, created_at) VALUES ('u1', 'app', 'https://push.example.com/x', 'syn', 'syn', '${iso(NOW)}')`);
  const none = await v.follow();
  assert.deepEqual([v.search(none).state, v.plan(none).nothing, v.holders()], ["nothing", "muted", []]);
  assert.match(words(await view(v, none, NOW + HOUR)), /has similar news, but you stopped following it, so this request does not follow it\. It starts again only when you tap Follow again\. We look for another place every week\./);
  await finishedAlerts(v.env, NOW + HOUR, async () => true);
  assert.match(JSON.parse(v.rows("SELECT payload FROM push_alerts")[0].payload).body, /one you stopped following\. Zenith tries again every week\.$/);
});

test("the phone says the same as the page when places could not be read or followed", async () => {
  for (const [answer, page, phone] of [[{ nothing: "needs_reader" }, /cannot be read yet/, /cannot be read yet/], [{ picks: [{ place: 1, words: WORDS }], reason: "covers_topic" }, /cannot be followed yet/, /cannot be followed yet/], [{ nothing: "nothing_similar" }, /No place with similar news was found/, /no place with similar news was found/]]) {
    const w = pickWorld(), id = await w.ready();
    w.env.DB.exec(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, created_at) VALUES ('u1', 'app', 'https://push.example.com/x', 'syn', 'syn', '${iso(NOW)}')`);
    w.env.FEED.propose = async () => ({ result: "refused", reason: "unreadable", words: "x" });
    await w.take();
    assert.equal((await w.answer(id, answer)).status, 200);
    for (let i = 0; i < 4; i++) await w.apply(NOW + i * MIN);
    assert.match(words(await view(w, id, NOW + HOUR)), page);
    await finishedAlerts(w.env, NOW + HOUR, async () => true);
    assert.match(JSON.parse(w.rows("SELECT payload FROM push_alerts")[0].payload).body, phone);
  }
});

test("a place given up after a long wait is tried again by the weekly look; one that was refused is not", async () => {
  for (const [said, back] of [[{ result: "wait", words: "x" }, true], [{ result: "refused", reason: "unreadable", words: "x" }, false]]) {
    const w = pickWorld({ read: (s) => (s.adapter === "rss" ? { ok: true, items: posts() } : { ok: false, reason: "probe_failed" }) }), id = await w.ready(), real = w.env.FEED.propose;
    w.env.FEED.propose = async () => said;
    await w.take();
    await w.answer(id, { picks: [{ place: 1, words: WORDS }], reason: "covers_topic" });
    for (let t = NOW; t < NOW + 8 * HOUR; t += 10 * MIN) await w.apply(t);
    assert.deepEqual([w.search(id).state, w.plan(id).nothing, w.plan(id).seen], ["nothing", "cannot_follow", back ? [] : [1]]);
    w.env.FEED.propose = real;
    const week = Date.parse(w.search(id).next_at) + MIN;
    await w.find(week, 4);
    assert.equal(w.search(id).state, back ? "ready" : "nothing");
    if (!back) continue;
    // What it brings counts from then, and the page says from when.
    await w.apply(week + OWN_PICK_MS + HOUR);
    assert.equal(w.search(id).state, "live");
    assert.match(words(await view(w, id, week + OWN_PICK_MS + 2 * HOUR)), /What it published since (?!you pressed Send)\w+ .*is included\./);
    assert.equal(w.subs()[0].start_at, w.search(id).made_at);
  }
});

test("the six hours of a waiting place begin again after the feed was out of reach", async () => {
  const w = pickWorld(), id = await w.ready(), real = w.env.FEED.propose;
  await w.take();
  await w.answer(id, { picks: [{ place: 1, words: WORDS }], reason: "covers_topic" });
  const run = async (from, to, propose) => { w.env.FEED.propose = propose; for (let t = from; t < to; t += 10 * MIN) await w.apply(t); };
  await run(NOW, NOW + HOUR, async () => ({ result: "wait", words: "x" }));
  await run(NOW + HOUR, NOW + 8 * HOUR, async () => { throw new Error("down"); });
  await run(NOW + 8 * HOUR, NOW + 10 * HOUR, async () => ({ result: "wait", words: "x" }));
  assert.deepEqual(w.plan(id).picks.map((p) => [p.n, p.state]), [[1, "todo"]]);
  await run(NOW + 10 * HOUR, NOW + 12 * HOUR, real);
  assert.equal(w.search(id).state, "live");
});

// --- A place without dates ----------------------------------------------------------------------------------------------------------
// n addresses, the first of them number from.
const page = (from, n = 10) => Array.from({ length: n }, (_, i) => ({ title: `A robot crane, part ${from + i}`, url: `${HOST}/n${from + i}`, date: null, text: "A crane without a driver." }));

test("an undated place that a session adds to a started source is compared with its own first list, which stayed", async () => {
  let from = 0;
  const w = pickWorld({ read: (s) => ({ ok: true, items: s.adapter === "rss" ? posts() : page(from) }), add: (s) => ({ key: DAILY[s.endpoint] ?? "src_synother", result: "added" }) }), id = await w.ready();
  await w.apply(T);
  await w.apply(T + MIN);
  assert.equal(w.search(id).state, "live");
  assert.ok(w.rows("SELECT addresses_json FROM ask_tested WHERE n = 2")[0].addresses_json);
  from = 1;
  await w.take("run-1", T + MIN);
  const a = await w.answer(id, { picks: [{ place: 1, words: ["tide table", "a driver"] }, { place: 2, words: WORDS }], reason: "covers_topic" }, { now: T + 2 * MIN });
  assert.equal(a.status, 200, JSON.stringify(a));
  await w.apply(T + 3 * MIN);
  assert.deepEqual(w.plan(id).picks.map((p) => [p.n, p.state]), [[1, "live"], [2, "live"]]);
});

test("a silent source whose only other place has no dates and other articles by now: read twice, then it takes over; one that changes on every read does not", async () => {
  for (const [moves, end, stored] of [[false, [[1, "replaced"], [2, "live"]], true], [true, [[1, "live"], [2, "failed"]], true], [false, [[1, "replaced"], [2, "live"]], false]]) {
    let from = 0, reads = 0;
    const w = pickWorld({ read: (s) => (s.adapter === "rss" ? { ok: true, items: posts() } : { ok: true, items: page(moves ? from + 100 * reads++ : from) }), add: (s) => ({ key: DAILY[s.endpoint] ?? "src_synother", result: "added" }) }), id = await w.follow();
    const mirror = (at) => { w.env.NEWS.exec("DELETE FROM source_state; DELETE FROM mirror_meta"); w.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?)").run(iso(at)); w.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES ('src_syndaily', ?)").run(iso(NOW)); };
    const at = NOW + 4 * DAY;
    mirror(at);
    await w.apply(at);
    await w.find(at, 4);
    if (!stored) w.env.DB.exec("UPDATE ask_tested SET addresses_json = NULL WHERE n = 2"); // as an earlier version left it
    from = 50;
    for (let i = 5; i < 30; i++) { mirror(at + i * MIN); await w.apply(at + i * MIN); }
    assert.deepEqual(w.plan(id).picks.map((p) => [p.n, p.state]), end, `moves ${moves}, stored ${stored}`);
  }
});

test("Stop while another way in is looked for: the looking ends, and nothing starts", async () => {
  const w = pickWorld({ add: (s) => ({ key: DAILY[s.endpoint] ?? "src_synother", result: "added" }) }), id = await w.follow(), at = NOW + 4 * DAY;
  const silent = (state) => w.env.DB.exec(`UPDATE ask_extend SET done_json = '{"silent":{"n":1,"at":"${iso(at)}","state":"${state}"}}'`), is = () => JSON.parse(w.search(id).done_json).silent;
  silent("looking");
  await w.change(id, "stop_source", {}, at);
  assert.equal(is(), undefined);
  // Stopped from another request, or while the places were read.
  silent("looking");
  await w.find(at + MIN, 3);
  await w.apply(at + 5 * MIN);
  assert.deepEqual([is(), w.plan(id).picks.length, w.sources().map((s) => s.state)], [undefined, 1, ["stopped"]]);
  // Found already, and stopped before the tick.
  w.env.DB.exec(`UPDATE ask_extend SET next_at = '${iso(at)}', answer_json = json_insert(answer_json, '$.picks[#]', json('{"n":2,"words":null,"state":"todo","instead":1}'))`);
  silent("found");
  await w.apply(at + 6 * MIN);
  await w.apply(at + 7 * MIN);
  assert.deepEqual([is(), w.sources().map((s) => s.state), w.subs().filter((s) => s.status !== "removed")], [undefined, ["stopped"], []]);
});

test("Follow again waits while the copy goes back to an older version", async () => {
  const w = pickWorld(), id = await w.follow();
  await w.change(id, "stop_source");
  w.env.DB.exec(`INSERT INTO meta (key, value) VALUES ('added_hold_until', '${iso(NOW + HOUR)}')`);
  const calls = w.calls.length, no = await w.change(id, "resume_source");
  assert.deepEqual([no.status, /Try again in a few minutes/.test(no.error), w.sources()[0].state, w.calls.length], [503, true, "stopped", calls]);
  assert.equal((await w.change(id, "resume_source", {}, NOW + 2 * HOUR)).status, 200);
});

test("the hold is written while a place is being started: it is not switched on until the hold is over", async () => {
  const w = pickWorld(), id = await w.ready(), propose = w.env.FEED.propose;
  await w.take();
  await w.answer(id, { picks: [{ place: 1, words: WORDS }], reason: "covers_topic" });
  w.env.FEED.propose = async (a) => { w.env.DB.exec(`INSERT INTO meta (key, value) VALUES ('added_hold_until', '${iso(NOW + HOUR)}') ON CONFLICT DO NOTHING`); return propose(a); };
  await w.apply();
  assert.deepEqual([w.sources().map((s) => s.state), w.subs().map((s) => s.status), w.calls.some(([, d]) => d === "resume")], [["paused"], ["paused"], false]);
  await w.apply(NOW + HOUR + MIN);
  assert.equal(w.search(id).state, "live");
});
