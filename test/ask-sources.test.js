// What an analyst sees of the sources their requests found, and what they can change (worker/src/ask-source-change.js, ask-follow.js,
// ask-done.js, portal-ask.js): the Source and Words lines, My sources, the question after 14 days, undo, narrow, take everything,
// stop, follow again, the suggested rule and the one phone alert. Made-up copy, sites and words.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { MIN, HOUR, DAY, NOW, SECOND, HOST, TITLE, iso, pickWorld } from "./helpers/pick.js";
import { subscribe } from "./helpers/feed.js";

hookJsonImports();
const { askPage } = await import("../worker/src/ask.js");
const { askView } = await import("../worker/src/portal-ask.js");
const { finishedAlerts } = await import("../worker/src/ask-done.js");
const { loadAdded, missesWords } = await import("../worker/src/source-lists.js");
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const LISTED = Object.keys(AUX.sources).find((k) => !k.startsWith("edgar_") && !AUX.sources[k].sec && !COVERED.sources[k]);
const WORDS = ["robot crane", "without a driver"], WHO = { actor: "app", via: "access", request_id: null };

const view = async (w, id, now = NOW, form = null) => String((await askView({ auth: { ok: true }, url: new URL(`https://zenith.test/p/ask${id ? `?r=${id}` : ""}`), env: w.env, now, who: WHO, form, tickers: ["TST"],
  ask: { page: (o) => askPage(w.env, o) } })).body);
const lines = (html) => Object.fromEntries([...html.matchAll(/<span class="k">(\w+)<\/span><div class="w">(.*?)<\/div>(?=<\/li>)/gs)].map((m) => [m[1], m[2].replace(/<details.*?<\/details>/gs, "").replace(/<div class="btns">.*$/s, "").replace(/<[^>]+>/g, "").trim()]));
const pills = (html) => [...html.matchAll(/class="pill">([^<]+)</g)].map((m) => m[1]);
const key = (w) => w.sources()[0].source_key;
// A stored article of a source, on Auxiliary.
let nm = 50_000;
const article = (w, source, title, { reason = null, score = null, at = NOW + HOUR } = {}) => {
  const id = w.aux(`${HOST}/a${++nm}`, title, { nm, key: source, state: reason ? "skipped" : "pending", reason, seen: iso(at) });
  if (score !== null) w.grade("aux", id, score);
  return id;
};

test("the lines: said ten minutes after Send, then the source, its words and the buttons", async () => {
  const w = pickWorld(), id = await w.follow();
  const early = await view(w, id, NOW + 9 * MIN), late = await view(w, id, NOW + 11 * MIN);
  assert.match(lines(early).Source, /^Looking now, normally by/);
  assert.ok(pills(early).includes("Undo this request") && !pills(early).includes("Cancel this request") && !early.includes("My sources"));
  const l = lines(late);
  assert.equal(l.Source, "Following daily.example.com since today. It covers this topic. It is read every hour. Nothing new yet. What it published since you pressed Send is included.");
  assert.equal(l.Words, "Now looking for: robot crane, without a driver. It posts about 8 articles a day.");
  for (const b of ["Stop following", "Change the words", "Take everything from this site", "Undo this request"]) assert.ok(pills(late).includes(b), b);
  assert.ok(!late.includes(key(w)), "the source's key is on no page");
  assert.match(late, /<input type="checkbox" name="word" value="robot crane" checked><span>robot crane<\/span><small>In at least 3 of the last 40 articles there<\/small>/);
  assert.match(late, /value="harbour orders"><span>harbour orders<\/span><small>In none of the last 40 articles there/);
  // The same whatever the switch says now.
  for (const mode of ["soon", "off"]) { w.env.ASK_EXTEND = mode; assert.deepEqual(lines(await view(w, id, NOW + 11 * MIN)), l); }
  assert.match(await view(w, null, NOW + 11 * MIN), /My sources.*daily\.example\.com.*Looking for: robot crane, without a driver\. 0 articles since today\./s);
});

test("what it brought, and what the words left out, with its titles as text", async () => {
  const w = pickWorld(), id = await w.follow();
  article(w, key(w), "A made-up crane", { score: 72 });
  article(w, key(w), "A <b>ferry</b>", { reason: "own_words" });
  article(w, key(w), "Another ferry", { reason: "own_words" });
  const html = await view(w, id, NOW + 2 * HOUR);
  assert.match(lines(html).Source, /It brought 1 article so far\./);
  assert.match(html, /<u>2 articles left out by the words<\/u>.*Another ferry<br>A &lt;b&gt;ferry&lt;\/b&gt;/s);
});

test("narrow: the ticked words and a typed one, every one of them; none is refused; other holders without words get the same", async () => {
  const w = pickWorld(), id = await w.follow(), two = await w.ready({ input: SECOND });
  assert.deepEqual((await w.change(id, "narrow", { word: ["crane", "robot", "", "Tide  table"] })).status, 200);
  assert.deepEqual(w.words(id), ["Tide table", "crane", "robot"]);
  assert.match(lines(await view(w, id, NOW + HOUR)).Words, /^Now looking for: .*Tide table/);
  const n = w.events(id).length;
  assert.equal((await w.change(id, "narrow", { word: ["robot", "Tide table", "crane"] })).status, 200);
  assert.equal(w.events(id).length, n, "the same words again change nothing");
  for (const word of [undefined, [], ["", " "], ["."]]) assert.deepEqual([(await w.change(id, "narrow", { word })).error, w.words(id).length], ["tick at least one word, or take everything from this site", 3]);
  assert.equal((await w.change(id, "narrow", { word: ["x".repeat(61)] })).status, 400);
  // A second request takes the source whole; the first one narrows it for both.
  await w.take("run-b");
  await w.answer(two, { picks: [{ place: 1, words: ["river ferry", "tide"] }], reason: "covers_topic" }, { run_id: "run-b" });
  await w.apply();
  assert.equal((await w.change(two, "take_everything")).status, 200);
  assert.match(lines(await view(w, id, NOW + HOUR)).Words, /^You already get everything from this site/);
  await loadAdded(w.env);
  assert.equal(missesWords({ source_key: key(w), title: "Something else", body: "" }), false);
  await w.change(id, "narrow", { word: ["crane"] });
  assert.deepEqual([w.words(id), w.words(two)], [["crane"], ["crane"]]);
  await loadAdded(w.env);
  assert.equal(missesWords({ source_key: key(w), title: "Something else", body: "" }), true);
});

test("take everything: the words go, and what they left out comes back", async () => {
  const w = pickWorld(), id = await w.follow(), item = article(w, key(w), "Another ferry", { reason: "own_words", at: NOW });
  await w.change(id, "take_everything");
  assert.deepEqual([w.words(id), w.rows("SELECT state, skip_reason FROM aux_items WHERE id = ?", item)[0]], [[], { state: "pending", skip_reason: null }]);
  assert.match(lines(await view(w, id, NOW + HOUR)).Words, /^Everything from this site\./);
  const n = w.events(id).length;
  await w.change(id, "take_everything");
  assert.equal(w.events(id).length, n);
});

test("stop and follow again: the feed is told, the request and its grade stay", async () => {
  const w = pickWorld(), id = await w.follow();
  for (let i = 0; i < 2; i++) assert.equal((await w.change(id, "stop_source")).status, 200);
  assert.deepEqual([w.sources()[0].state, w.subs()[0].status, w.search(id).state, w.words(id), w.holders().length], ["stopped", "removed", "live", WORDS, 1]);
  assert.equal(w.events(id).filter((e) => e === "source_off").length, 1);
  const html = await view(w, id, NOW + HOUR);
  assert.match(lines(html).Source, /^Not following daily\.example\.com any more/);
  assert.ok(pills(html).includes("Follow again") && !pills(html).includes("Stop following"));
  await w.apply(NOW + HOUR);
  assert.equal(w.sources()[0].state, "stopped", "no tick starts it again");
  const real = w.env.FEED.change;
  w.env.FEED.change = async () => null;
  assert.deepEqual([(await w.change(id, "resume_source")).status, w.sources()[0].state], [503, "stopped"]);
  w.env.FEED.change = real;
  assert.deepEqual([(await w.change(id, "resume_source")).status, w.sources()[0].state, w.subs()[0].status === "removed"], [200, "live", false]);
  assert.equal(w.rows("SELECT cancelled_at FROM ask_requests")[0].cancelled_at, null);
  // A place that is not the request's own, and a request without a source.
  assert.equal((await w.change(id, "stop_source", { place: "2" })).status, 409);
  assert.equal((await w.change(await w.ready({ input: SECOND }), "stop_source")).status, 409);
});

test("a source of the copy's own list is muted here, never removed in the feed; undo leaves it and its old words", async () => {
  const w = pickWorld({ add: () => ({ key: LISTED, result: "exists" }) });
  subscribe(w.feed, "a00", LISTED, { terms: ["wind farm"], start_at: iso(NOW - 9 * DAY), subscribed_at: iso(NOW - 9 * DAY) });
  const id = await w.follow();
  await w.change(id, "stop_source");
  assert.deepEqual([w.rows("SELECT source_key, action FROM source_prefs"), w.subs()[0].status], [[{ source_key: LISTED, action: "mute" }], "active"]);
  await w.change(id, "resume_source");
  assert.deepEqual(w.rows("SELECT * FROM source_prefs"), []);
  assert.equal((await w.change(id, "undo")).status, 200);
  assert.deepEqual([w.holders(), w.words(0), w.words(id), w.subs()[0].status], [[{ source_key: LISTED, request_id: 0 }], ["wind farm"], [], "active"]);
});

test("undo: the source, the words, the rule and the filed grade are taken back in one step; the card stays; a second tap changes nothing", async () => {
  const w = pickWorld(), id = await w.follow({}, { rule: "robot cranes at ports" });
  await w.change(id, "keep_rule");
  const card = w.rows("SELECT * FROM aux_items");
  assert.equal((await w.change(id, "undo")).status, 200);
  assert.deepEqual([w.search(id).state, w.sources()[0].state, w.holders(), w.words(id), w.subs()[0].status, w.rows("SELECT state FROM kept_rules")[0].state], ["undone", "stopped", [], [], "removed", "off"]);
  assert.ok(w.rows("SELECT cancelled_at FROM ask_requests WHERE id = ?", id)[0].cancelled_at);
  assert.deepEqual([w.rows("SELECT * FROM aux_items"), w.rows("SELECT 1 FROM ask_tested WHERE items_json IS NOT NULL")], [card, []]);
  const n = w.events(id).length;
  assert.deepEqual([(await w.change(id, "undo")).status, w.events(id).length], [200, n]);
  assert.match(await view(w, id, NOW + HOUR), /is undone\..*Cards already graded stay\./);
  await w.find(NOW + HOUR);
  await w.apply(NOW + HOUR);
  assert.deepEqual([w.search(id).state, w.sources()[0].state], ["undone", "stopped"]);
  // Before anything is on it is Cancel.
  const v = pickWorld(), other = await v.ready();
  assert.equal((await v.change(other, "undo")).status, 409);
});

test("undo while the feed cannot be reached is an undo all the same; two requests on one source, one undone: the other keeps it", async () => {
  const w = pickWorld(), id = await w.follow();
  w.env.FEED.change = async () => { throw new Error("down"); };
  assert.equal((await w.change(id, "undo")).status, 200);
  assert.deepEqual([w.search(id).state, w.sources()[0].state], ["undone", "stopped"]);
  const v = pickWorld(), one = await v.follow(), two = await v.follow({ input: SECOND }, { picks: [{ place: 1, words: ["river ferry", "tide"] }] });
  assert.equal(v.sources().length, 1);
  await v.change(one, "undo");
  assert.deepEqual([v.sources()[0].state, v.holders().map((h) => h.request_id), v.words(two)], ["live", [two], ["river ferry", "tide"]]);
  await v.change(two, "undo");
  assert.deepEqual([v.sources()[0].state, v.subs()[0].status], ["stopped", "removed"]);
});

test("find more after an undo: a new search, new numbers, and the same source can come back", async () => {
  const w = pickWorld(), id = await w.follow();
  await w.change(id, "undo");
  const again = await w.ask();
  assert.notEqual(again, id);
  await w.find(NOW, 4);
  await w.take("run-n");
  const a = await w.answer(again, { picks: [{ place: 1, words: WORDS }], reason: "covers_topic" }, { run_id: "run-n" });
  assert.equal(a.status, 200);
  await w.apply();
  assert.deepEqual([w.search(again).state, w.sources().map((s) => s.state), w.holders().map((h) => h.request_id), w.subs().map((s) => s.status === "removed")], ["live", ["live"], [again], [false]]);
});

test("the question: after 14 days, or thirty graded articles of which none reached 40; Keep, Narrow and Stop answer it once", async () => {
  const w = pickWorld(), id = await w.follow();
  assert.ok(!(await view(w, null, NOW + 13 * DAY)).includes("useful?"));
  const html = await view(w, null, NOW + 14 * DAY);
  assert.match(html, /Is daily\.example\.com useful\?.*It brought nothing since .*Without an answer it stays\./s);
  assert.ok(html.indexOf("useful?") < html.indexOf('name="message"'), "at the top");
  await w.change(id, "keep_source", { place: "1" });
  assert.ok(!(await view(w, null, NOW + 20 * DAY)).includes("useful?"));
  const v = pickWorld();
  await v.follow();
  for (let i = 0; i < 29; i++) article(v, key(v), `Weak ${i}`, { score: 20 });
  assert.ok(!(await view(v, null, NOW + DAY)).includes("useful?"));
  article(v, key(v), "Weak 30", { score: 39 });
  assert.match(await view(v, null, NOW + DAY), /It brought 30 articles since .* Zenith graded none of them 40 or more\./);
  article(v, key(v), "Good", { score: 40 });
  assert.ok(!(await view(v, null, NOW + DAY)).includes("useful?"));
});

test("a source that does not answer is said in words, with what Zenith does about it", async () => {
  const w = pickWorld(), id = await w.follow(), now = NOW + 2 * DAY;
  w.env.NEWS.db.prepare("INSERT INTO mirror_meta (key, value) VALUES ('feed_last_ok_at', ?)").run(iso(now));
  w.env.NEWS.db.prepare("INSERT INTO source_state (key, last_ok) VALUES (?, ?)").run(key(w), iso(NOW));
  assert.match(lines(await view(w, id, now)).Source, /It has not answered since .* We keep trying\.$/);
  w.env.DB.exec(`UPDATE ask_extend SET done_json = '{"silent":{"n":1,"at":"${iso(now)}","state":"none"}}'`);
  assert.match(lines(await view(w, id, now)).Source, /We found no other way in\.$/);
  w.env.NEWS.exec(`UPDATE mirror_meta SET value = '${iso(NOW)}'`);
  assert.doesNotMatch(lines(await view(w, id, now)).Source, /not answered/, "an old mirror knows nothing");
});

test("a rule: suggested, kept by a tap, compared again then, and gone when the grades move", async () => {
  const w = pickWorld(), id = await w.follow({}, { rule: "robot cranes at ports" });
  let html = await view(w, id, NOW + HOUR);
  assert.match(html, /Suggested rule: “Grade robot cranes at ports higher\.” It starts only when you tap Keep\./);
  assert.ok(pills(html).includes("Keep") && pills(html).includes("No thanks"));
  for (let i = 0; i < 2; i++) assert.equal((await w.change(id, "keep_rule")).status, 200);
  assert.equal(w.events(id).filter((e) => e === "rule_on").length, 1);
  assert.ok(pills(await view(w, id, NOW + HOUR)).includes("Forget this rule"));
  await w.change(id, "edit", { want_score: "20" });
  assert.deepEqual([w.rows("SELECT state FROM kept_rules")[0].state, w.search(id).state], ["off", "live"]);
  assert.match(await view(w, id, NOW + HOUR), /is switched off, because your grade and Zenith’s no longer differ that way/);
  assert.equal((await w.change(id, "keep_rule")).status, 409);
  // Turned down by the analyst: nothing more is said of it.
  const v = pickWorld(), other = await v.follow({}, { rule: "robot cranes at ports" });
  await v.change(other, "rule_off");
  html = await view(v, other, NOW + HOUR);
  assert.ok(v.rows("SELECT state FROM kept_rules")[0].state === "withdrawn" && !html.includes("Suggested rule") && !html.includes("no longer differ"));
  // Zenith's own grade moved, and nothing has compared the two since: the Keep tap does.
  const u = pickWorld(), third = await u.follow({}, { rule: "robot cranes at ports" });
  u.graded(third, 84);
  const no = await u.change(third, "keep_rule");
  assert.deepEqual([no.status, u.rows("SELECT state FROM kept_rules")[0].state], [409, "withdrawn"]);
  assert.match(no.error, /withdrawn/);
});

test("a rule while the grader is shown none (ASK_EXAMPLES file or off): it does not say that the rule starts", async () => {
  for (const ASK_EXAMPLES of ["file", "off"]) {
    const w = pickWorld(), id = await w.follow({}, { rule: "robot cranes at ports" });
    w.env.ASK_EXAMPLES = ASK_EXAMPLES;
    const learned = async () => lines(await view(w, id, NOW + HOUR)).Learned;
    assert.match(await learned(), / Suggested rule: “Grade robot cranes at ports higher\.” Keep saves it, but Zenith’s grader does not use rules yet\.$/);
    assert.equal((await w.change(id, "keep_rule")).status, 200);
    assert.match(await learned(), / Your rule: “Grade robot cranes at ports higher”\. It is saved, but Zenith’s grader does not use rules yet\.$/);
    // Shown again: the kept rule is in force.
    w.env.ASK_EXAMPLES = "on";
    assert.match(await learned(), / Your rule: “Grade robot cranes at ports higher”$/);
  }
});

test("not the same article: the source found for the wrong one goes, and the search starts again", async () => {
  const w = pickWorld(), old = w.aux(`${HOST}/other/`, TITLE, { nm: 41_000 });
  w.grade("aux", old, 60);
  const id = await w.follow({ input: `${TITLE}\n${HOST}/markets/2026/03/harbour-crane/` }, { picks: [{ place: 1, words: ["robot crane", "Synthetic Works"] }] });
  if (JSON.parse(w.rows("SELECT detail_json FROM ask_events WHERE event = 'asked' AND request_id = ?", id)[0].detail_json).by !== "title") return assert.fail("the test needs a match by headline");
  assert.equal((await w.change(id, "not_same")).status, 200);
  assert.deepEqual([w.sources()[0].state, w.holders(), w.words(id), w.search(id).state, w.plan(id)], ["stopped", [], [], "finding", null]);
});

test("the phone alert: once a request, ten minutes after Send or when nothing was found, to a device with any alert on", async () => {
  const w = pickWorld(), id = await w.follow(), ready = async () => true, alerts = () => w.rows("SELECT category, item_id, payload FROM push_alerts");
  await finishedAlerts(w.env, NOW + 11 * MIN, ready);
  assert.deepEqual(alerts(), [], "no device");
  w.env.DB.exec(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, created_at) VALUES ('u1', 'app', 'https://push.example.com/x', 'syn', 'syn', '${iso(NOW)}')`);
  await finishedAlerts(w.env, NOW + 9 * MIN, ready);
  assert.deepEqual(alerts(), [], "not said yet");
  await finishedAlerts(w.env, NOW + 11 * MIN, async () => false);
  assert.deepEqual(alerts(), [], "alerts are off");
  for (let i = 0; i < 2; i++) await finishedAlerts(w.env, NOW + (11 + i) * MIN, ready);
  assert.equal(alerts().length, 1);
  const p = JSON.parse(alerts()[0].payload);
  assert.deepEqual([alerts()[0].category, alerts()[0].item_id, p.url, p.title], ["ask_done", id, `/p/ask?r=${id}`, "Zenith found a source for you"]);
  for (const s of ["example.com", "crane", TITLE]) assert.ok(!alerts()[0].payload.includes(s), s);
  // Nothing found is said the same way; an end of long ago is not.
  const v = pickWorld(), none = await v.ready();
  v.env.DB.exec(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, created_at) VALUES ('u1', 'app', 'https://push.example.com/x', 'syn', 'syn', '${iso(NOW)}')`);
  await v.take();
  await v.answer(none, { nothing: "needs_reader" });
  await finishedAlerts(v.env, NOW + 3 * HOUR, ready);
  assert.deepEqual(v.rows("SELECT 1 FROM push_alerts"), []);
  await finishedAlerts(v.env, NOW + HOUR, ready);
  assert.equal(JSON.parse(v.rows("SELECT payload FROM push_alerts")[0].payload).title, "No similar source yet");
  assert.equal(lines(await view(v, none, NOW + HOUR)).Source, "The places with similar news cannot be read yet. We try again every week.");
});
