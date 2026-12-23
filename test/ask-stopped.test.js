// A source the analyst stopped with Stop following never starts again by itself (worker/src/ask-apply.js stoppedByReader): not for a
// request sent before the stop or after it, not in place of a silent source, not as a second place. Only a tap starts it, and the page
// of a request that follows nothing because of it says so and has that button. Made-up copy, sites and words.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { MIN, HOUR, DAY, NOW, SECOND, HOST, FEED, LIST, iso, pickWorld, posts } from "./helpers/pick.js";
import { subscribe } from "./helpers/feed.js";

hookJsonImports();
const { OWN_PICK_MS, STOP_KEY } = await import("../worker/src/ask-apply.js");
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

test("the next place is taken when the first one is a stopped source; with none left that can be followed, the page still names the stopped one", async () => {
  const w = siteWorld({ only: false }), one = await w.follow(), two = await w.ready({ input: SECOND });
  await w.change(one, "stop_source");
  await answered(w, two, pick(1, FERRY), NOW + MIN);
  await w.apply(NOW + 2 * MIN);
  assert.deepEqual([picks(w, two), state(w), state(w, MARKETS)], [[[1, "failed", "muted"], [2, "live", undefined]], "stopped", "live"]);
  const v = siteWorld({ only: false, add: (s) => (s.adapter === "rss" ? { key: DAILY, result: "added" } : { result: "refused", reason: "unreadable" }) }), first = await v.follow(), other = await v.ready({ input: SECOND });
  await v.change(first, "stop_source");
  await answered(v, other, pick(1, FERRY), NOW + MIN);
  for (let i = 2; i < 6; i++) await v.apply(NOW + i * MIN);
  assert.deepEqual([v.search(other).state, v.plan(other).nothing, state(v)], ["nothing", "muted", "stopped"]);
  assert.match(words(await view(v, other, NOW + HOUR)), STOPPED);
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
