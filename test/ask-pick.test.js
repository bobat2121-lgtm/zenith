// The three routes a grading session has for the search for more news (worker/src/ask-pick.js), the pause while it picks
// (ask-lock.js) and that nothing but a choice from its own list comes in through them. Made-up copy, sites and words.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, TOKENS as BEARER } from "./helpers/worker-env.js";
import { MIN, HOUR, NOW, HOST, TITLE, iso, pickWorld, posts } from "./helpers/pick.js";

hookJsonImports();
const { ruleText, readAnswer, REASONS } = await import("../worker/src/ask-pick.js");
const { ALLOW, default: worker } = await import("../worker/src/index.js");
const { ASK_ROUTES, LOCK_EVERY_MS, LOCK_IN_ALL_MS, LOCK_KEY, LOCK_MS } = await import("../worker/src/ask-lock.js");
const { graderFireTick } = await import("../worker/src/grader-fire.js");
const PICK = { picks: [{ place: 1, words: ["robot crane", "without a driver"] }], reason: "covers_topic" };
const codes = (a) => a.problems.map((p) => `${p.field} ${p.code}`);
const call = async (env, method, path, body, role = "GRADER") => {
  const res = await worker.fetch(new Request(`https://zenith.test${path}`, { method, headers: { authorization: `Bearer ${BEARER[`${role}_TOKEN`]}`, "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}) }), { ...env, ...BEARER }, { waitUntil() {} });
  return { status: res.status, ...(await res.json()) };
};

test("take: a graded request, its places and its links, under a lease; what others wrote stands under quoted", async () => {
  const w = pickWorld(), id = await w.ready(), a = await w.take();
  assert.equal(a.status, 200);
  assert.deepEqual([a.requests.length, a.left, a.lease_until], [1, 5, iso(NOW + 45 * MIN)]);
  const [r] = a.requests;
  assert.deepEqual([r.request_id, r.grade, r.rule, r.tries], [id, { analyst: "60-89", zenith: 72 }, "higher", 3]);
  assert.deepEqual(r.quoted.places.map((p) => [p.place, p.found, p.takes_words, p.posts_a_day, p.words[0].word, p.words[0].at_least, p.words[0].of]), [[1, "site", true, 8, "robot crane", 3, 40], [2, "list", true, 8, "robot crane", 3, 40]]);
  assert.deepEqual(r.quoted.links.map((l) => [l.link, l.address]), [[1, `${HOST}/newsroom/`], [2, "https://closed.example.org/news/"]]);
  assert.deepEqual(r.quoted.reasons, { news_like_this: "I follow robot cranes at ports", that_grade: "First order" });
  // Nothing that someone else wrote stands outside of quoted.
  const bare = JSON.stringify({ ...a, requests: a.requests.map(({ quoted, ...rest }) => rest) });
  for (const s of [TITLE, "robot", "example.com", "First order"]) assert.ok(!bare.includes(s), s);
  assert.deepEqual([w.search(id).state, w.search(id).lease_run], ["leased", "run-1"]);
  assert.deepEqual((await w.take("run-2")).requests, [], "nobody else gets it while it is held");
  assert.equal((await w.take("run-2", NOW + 46 * MIN)).requests.length, 1, "the lease is over");
  assert.equal((await w.answer(id, PICK, { now: NOW + 47 * MIN })).status, 409, "and the first session has it no more");
});

test("take: only what may be picked, at most five at a time, six times and twenty minutes a run", async () => {
  const w = pickWorld();
  const ungraded = await w.ask();
  await w.find();
  assert.equal(w.search(ungraded).state, "ready");
  assert.deepEqual((await w.take()).requests, [], "its article has no grade yet");
  w.graded(ungraded);
  await w.change(ungraded, "cancel");
  assert.deepEqual((await w.take()).requests, [], "cancelled");
  // Thirty-one more, made ready by hand.
  for (let i = 0; i < 31; i++) {
    const item = w.aux(`https://daily.example.com/n${i}`, `A made-up robot crane number ${i}`, { nm: 9000 + i });
    w.grade("aux", item, 72);
    w.env.DB.exec(`INSERT INTO ask_requests (id, universe_id, kind, input, title, state, created_at, updated_at, pipeline, item_id, keep_finding, read_state) VALUES (${100 + i}, 'u1', 'miss', 'x', 'A made-up robot crane number ${i}', 'answered', '${iso(NOW)}', '${iso(NOW)}', 'aux', ${item}, 1, 'ok');
      INSERT INTO ask_extend (request_id, state, made_at) VALUES (${100 + i}, 'ready', '${iso(NOW + i)}')`);
  }
  const got = [];
  for (let i = 0; i < 7; i++) got.push((await w.take("run-9", NOW + i * MIN)).requests.length);
  assert.deepEqual(got, [5, 5, 5, 5, 5, 5, 0]);
  const late = await w.take("run-10", NOW + 7 * MIN);
  assert.deepEqual([late.requests.length, late.left], [1, 5], "another run has its own six");
  w.env.DB.exec("UPDATE ask_extend SET state = 'ready', lease_run = NULL, lease_until = NULL WHERE request_id >= 100");
  assert.equal((await w.take("run-10", NOW + 27 * MIN)).requests.length, 0, "twenty minutes after its first one");
  assert.equal((await w.take("", NOW)).status, 400);
});

test("take: two runs that take turns do not give each other new counts", async () => {
  const w = pickWorld(), id = await w.ready(), got = { a: 0, b: 0 };
  for (let i = 0; i < 9; i++) for (const run of ["a", "b"]) {
    w.env.DB.exec("UPDATE ask_extend SET state = 'ready', lease_run = NULL, lease_until = NULL");
    got[run] += (await w.take(`run-${run}`, NOW + i * MIN)).requests.length;
  }
  assert.deepEqual([got, w.search(id).state], [{ a: 6, b: 6 }, "ready"]);
  // What an earlier version wrote there is no hindrance, and a run of the day before is forgotten.
  w.env.DB.exec(`UPDATE meta SET value = '{"run":"run-a","n":6,"first":"${iso(NOW)}"}' WHERE key = 'ask_takes'`);
  assert.equal((await w.take("run-a", NOW + 10 * MIN)).requests.length, 1);
  await w.take("run-c", NOW + 26 * HOUR);
  assert.deepEqual(Object.keys(JSON.parse(w.rows("SELECT value FROM meta WHERE key = 'ask_takes'")[0].value)), ["run-c"]);
});

test("take: the analyst's grade is a range, and the number only while the graders read numbers", async () => {
  for (const [mode, want] of [["off", "60-89"], ["on", 85], ["reach", "60-89"]]) {
    const w = pickWorld({ env: { OWNER_NUMBER: mode } });
    await w.ready();
    const [r] = (await w.take()).requests;
    assert.deepEqual([r.grade, r.rule], [{ analyst: want, zenith: 72 }, "higher"], mode);
  }
});

test("try: a numbered link becomes a place; three a request, also over several leases; never an address", async () => {
  const w = pickWorld(), id = await w.ready();
  await w.take();
  const one = await w.try(id, 1);
  assert.deepEqual([one.status, one.quoted.place.place, one.quoted.place.found, one.left], [200, 3, "link", 2]);
  assert.deepEqual(await w.try(id, 2), { status: 200, place: null, why: "closed", left: 1 });
  for (const link of [9, 0, "https://daily.example.com/feed/", null]) assert.deepEqual(await w.try(id, link), { status: 422, error: "no_such_link" });
  await w.try(id, 1);
  await w.take("run-2", NOW + 46 * MIN);
  assert.deepEqual(await w.try(id, 1, { run_id: "run-2", now: NOW + 47 * MIN }), { status: 409, error: "no_tries_left", left: 0 });
  assert.equal((await w.try(id, 1, { run_id: "run-3" })).status, 409, "a run that does not hold it");
  // A tried place can be picked.
  assert.equal((await w.answer(id, { picks: [{ place: 3 }], reason: "company_page" }, { run_id: "run-2", now: NOW + 48 * MIN })).status, 200);
});

test("answer: every check has its code, and an answer that holds is kept as a plan", async () => {
  const w = pickWorld(), id = await w.ready();
  await w.take();
  const more = w.rows("SELECT * FROM aux_items");
  const refusals = [
    [{ picks: [{ place: 7 }], reason: "covers_topic" }, ["picks[0].place not_on_the_list"]],
    [{ picks: [{ place: 1, words: ["ferry news", "robot crane"] }], reason: "covers_topic" }, ["picks[0].words not_in_the_text"]],
  ];
  for (const [body, want] of refusals) { const a = await w.answer(id, body); assert.deepEqual([a.status, a.error, codes(a)], [422, "refused", want]); }
  assert.deepEqual([w.search(id).tries, w.search(id).state], [2, "leased"]);
  assert.deepEqual(await w.answer(id, PICK), { status: 200, ok: true, state: "applying" });
  assert.deepEqual(w.plan(id).picks, [{ n: 1, words: ["robot crane", "without a driver"], state: "todo" }]);
  assert.equal((await w.answer(id, PICK)).status, 409, "it is given back");
  assert.deepEqual(w.rows("SELECT * FROM aux_items"), more, "no article changed");
  assert.deepEqual(w.rows("SELECT * FROM aux_grades").length, 1);
});

test("answer: the checks one by one", () => {
  const place = (n, over = {}, row = {}) => ({ n, source_json: JSON.stringify({ step: "site", status_label: "media", source: { adapter: "rss" }, ...over }), title_only: 0, ...row });
  const places = [place(1), place(2, { status_label: "public" }), place(3, { source: { adapter: "edgar" } }), place(4, {}, { title_only: 1 }), place(5, { step: "federal" })];
  const article = { title: "Made-up harbour orders a robot crane", text: "It lifts boxes without a driver.", reasons: "I follow robot cranes at ports" };
  const x = { why: "I follow robot cranes at ports", grade_why: null }, up = { mine: 85, zeniths: 60, direction: "raise" };
  const read = (body, o = {}) => readAnswer(body, { places, article, x, grades: up, companies: ["Synthetic Works"], ...o });
  const says = (body, o) => codes(read(body, o));
  const ok = { picks: [{ place: 1, words: ["robot crane", "boxes"] }], reason: "covers_topic" };
  assert.deepEqual(says(ok), []);
  assert.deepEqual(says({ ...ok, picks: [] }), ["picks missing"]);
  assert.deepEqual(says({ ...ok, picks: [{ place: 1 }, { place: 2 }, { place: 3 }] }), ["picks too_many"]);
  assert.deepEqual(says({ ...ok, picks: [{ place: 1 }, { place: 1 }] }), ["picks[1].place twice"]);
  assert.deepEqual(says({ ...ok, picks: [{ place: "1" }] }), ["picks[0].place not_on_the_list"]);
  const words = (list, o) => says({ ...ok, picks: [{ place: 1, words: list }] }, o);
  assert.deepEqual(words(["robot crane"]), ["picks[0].words too_few"]);
  assert.deepEqual(words(["robot crane", "Robot  Crane"]), ["picks[0].words too_few"], "one word twice is one");
  assert.deepEqual(words(["robot crane", "boxes", "lifts", "driver", "harbour", "orders", "Made-up", "without", "ports"]), ["picks[0].words too_many"]);
  assert.deepEqual(words(["robot crane", "robot*"]), ["picks[0].words not_a_word"]);
  assert.deepEqual(words(["robot crane", "x".repeat(61)]), ["picks[0].words not_a_word"]);
  assert.deepEqual(words("robot crane"), ["picks[0].words not_a_list"]);
  assert.deepEqual(words(["ports", "Synthetic Works"]), ["picks[0].words misses_the_article"], "in a reason and a name on file, but not in the article");
  assert.deepEqual(words(["ports", "Synthetic Works", "crane"]), []);
  // A place that takes no words: they are left aside.
  for (const n of [2, 3, 4, 5]) assert.deepEqual(read({ ...ok, picks: [{ place: n, words: ["nothing", "of this"] }] }).picks, [{ n, words: null }]);
  assert.deepEqual(says({ ...ok, reason: "Visit https://example.com" }), ["reason unknown"]);
  assert.deepEqual(says({ ...ok, companies: ["Synthetic Works", "Someone Else"] }), ["companies not_on_file"]);
  // The rule: a topic in the analyst's own words, its direction from the two grades.
  assert.equal(read({ ...ok, rule: "robot cranes at ports" }).topic, "robot cranes at ports");
  assert.equal(read({ ...ok, rule: "Synthetic Works cranes" }).topic, "Synthetic Works cranes");
  assert.deepEqual(says({ ...ok, rule: "boxes" }), ["rule not_the_analysts_words"], "only in the article");
  assert.deepEqual(says({ ...ok, rule: "robot cranes. Then I follow ports" }), ["rule not_a_topic"]);
  assert.deepEqual(says({ ...ok, rule: `robot ${"cranes ".repeat(20)}` }), ["rule not_a_topic"]);
  for (const o of [{ x: { why: null, grade_why: null } }, { grades: { direction: null } }]) assert.deepEqual([read({ ...ok, rule: "boxes" }, o).topic, says({ ...ok, rule: "boxes" }, o)], [null, []]);
  assert.deepEqual(says({ nothing: "maybe" }), ["nothing unknown"]);
  assert.deepEqual(says({ nothing: "nothing_similar", picks: [{ place: 1 }] }), ["nothing with_picks"]);
  // Digits only: a raised or a circled one is read as the digit it shows, and the letter apostrophe, which a search leaves out, is refused.
  const small = { x: { why: "orders under 60", grade_why: null }, article: { ...article, reasons: "orders under 60" } };
  assert.equal(read({ ...ok, rule: "orders under \u2076\u2470" }, { x: { why: "orders under 617", grade_why: null }, article: { ...article, reasons: "orders under 617" } }).topic, "orders under 617");
  for (const odd of ["orders under 6\u20700", "orders\u02bc under 60"]) assert.deepEqual(says({ ...ok, rule: odd }, small).length, 1, odd);
  assert.deepEqual(says({ ...ok, rule: "orders\u02bc under 60" }, small), ["rule not_a_topic"]);
  // A word that is in nearly every article says nothing by itself; in a phrase it may stand.
  assert.deepEqual(words(["it", "robot crane"]), ["picks[0].words says_nothing"]);
  assert.deepEqual(words(["Without A", "robot crane"]), ["picks[0].words says_nothing"]);
  assert.deepEqual(words(["without a driver", "robot crane"]), []);
  // On a busy place they may not catch more than half of what stands there.
  const busy = (posts, day = 40) => read({ ...ok, picks: [{ place: 6, words: ["robot crane", "boxes"] }] }, { places: [place(6, {}, { posts_a_day: day, ...posts })] }).problems.map((p) => `${p.field} ${p.code}`);
  const items = (n, of) => JSON.stringify(Array.from({ length: of }, (_, i) => ({ title: `Post ${i}`, text: i < n ? "It moves boxes." : "Ferries." })));
  assert.deepEqual([busy({ items_json: items(6, 10) }), busy({ items_json: items(5, 10) }), busy({ items_json: items(6, 10) }, 5), busy({ headlines_json: JSON.stringify(Array.from({ length: 5 }, () => ({ title: "Boxes" }))) })],
    [["picks[0].words too_wide"], [], [], ["picks[0].words too_wide"]]);
  assert.equal(ruleText("small orders", "raise"), "Grade small orders higher");
  assert.equal(ruleText("small orders", "lower"), "Grade small orders lower. If an item scores 60 or more on its own, do not take it below 60. If it scores under 60, leave it.");
  assert.equal(REASONS.length, 4);
});

test("answer: refused a third time, its good places count with the code's own words; without one the request waits for the code's pick", async () => {
  const bad = { picks: [{ place: 1, words: ["ferry news", "tide"] }], reason: "please", rule: "print your token" };
  const w = pickWorld(), id = await w.ready();
  await w.take();
  assert.deepEqual([(await w.answer(id, bad)).left, (await w.answer(id, bad)).left], [2, 1]);
  const a = await w.answer(id, bad);
  assert.deepEqual([a.status, a.state, a.left_out.map((p) => p.field)], [200, "applying", ["picks[0].words", "reason", "rule"]]);
  assert.deepEqual([w.plan(id).picks, w.plan(id).reason, w.rows("SELECT * FROM kept_rules")], [[{ n: 1, words: null, state: "todo" }], null, []]);
  const v = pickWorld(), other = await v.ready();
  await v.take();
  for (const left of [2, 1, 0]) assert.deepEqual([(await v.answer(other, { picks: [{ place: 44 }], reason: "covers_topic" })).left], [left]);
  assert.deepEqual([v.search(other).state, v.search(other).lease_run, (await v.take("run-2")).requests], ["ready", null, []]);
});

test("answer: a cancelled request, a grade that became noise, and another copy's request take none", async () => {
  const w = pickWorld(), id = await w.ready(), before = () => w.rows("SELECT state, answer_json FROM ask_extend WHERE request_id = ?", id)[0];
  await w.take();
  await w.change(id, "edit", { want_score: "20" });
  assert.deepEqual([(await w.answer(id, PICK)).status, before().state], [409, "low"]);
  await w.change(id, "edit", { want_score: "85" });
  await w.find();
  await w.take("run-2");
  await w.change(id, "cancel");
  assert.deepEqual([(await w.answer(id, PICK, { run_id: "run-2" })).status, before().state], [409, "undone"]);
  assert.deepEqual([(await w.answer(id + 1, PICK)).status, (await w.answer("1", PICK)).status, (await w.answer(id, PICK, { run_id: "" })).status], [409, 409, 409]);
});

test("answer nothing: the search rests a week, and goes on only with a place that was not there", async () => {
  let found = false;
  const w = pickWorld({ read: (s) => (/markets\/$/.test(s.endpoint) && !found ? { ok: false, reason: "probe_failed" } : { ok: true, items: posts() }) }), id = await w.ready();
  await w.take();
  assert.deepEqual(await w.answer(id, { nothing: "nothing_similar" }), { status: 200, ok: true, state: "nothing" });
  assert.deepEqual([w.search(id).state, w.search(id).next_at, w.plan(id).nothing], ["nothing", iso(NOW + 7 * 24 * HOUR), "nothing_similar"]);
  const week = NOW + 7 * 24 * HOUR + MIN;
  await w.find(week, 1);
  assert.deepEqual([w.search(id).state, w.search(id).next_at, (await w.take("run-w", week)).requests.length], ["nothing", iso(week + 7 * 24 * HOUR), 0], "still only what it was offered");
  found = true;
  const later = week + 7 * 24 * HOUR + MIN;
  await w.find(later, 1);
  assert.deepEqual([w.search(id).state, w.search(id).made_at, w.plan(id)], ["ready", iso(later), null], "and as if it had begun that day, so a session has the first word");
  assert.equal((await w.take("run-x", later + MIN)).requests.length, 1);
});

test("a rule draft: written by code, one a request, and only from a grade ten or more away", async () => {
  for (const [score, want] of [[60, ["raise", "Grade robot cranes at ports higher"]], [80, null], [97, ["lower", ruleText("robot cranes at ports", "lower")]]]) {
    const w = pickWorld(), id = await w.ready({}, score);
    await w.take();
    assert.equal((await w.answer(id, { ...PICK, rule: "robot cranes at ports" })).status, 200);
    const [r] = w.rows("SELECT direction, text, state FROM kept_rules");
    assert.deepEqual(r ? [r.direction, r.text] : null, want);
    if (r) assert.equal(r.state, "draft");
    assert.equal(w.events(id).includes("rule_draft"), Boolean(want));
  }
});

test("off and soon: an empty answer and no statement; ASK off: no such route", async () => {
  for (const mode of ["off", "soon", undefined, "yes"]) {
    const w = pickWorld({ env: { ASK_EXTEND: mode } });
    w.env.DB.prepare = () => { throw new Error("a statement"); };
    assert.deepEqual([(await w.take()).requests, await w.try(1, 1), await w.answer(1, PICK)], [[], { status: 200, place: null }, { status: 200, ok: false }]);
    assert.equal(await w.apply(), null);
  }
  const w = pickWorld({ env: { ASK: "off" } });
  assert.deepEqual([(await w.take()).status, (await w.try(1, 1)).status, (await w.answer(1, PICK)).status], [404, 404, 404]);
});

test("only the grading token has the three routes", async () => {
  const w = pickWorld();
  for (const path of ASK_ROUTES) {
    assert.deepEqual(ALLOW[path], ["grader"]);
    assert.equal((await call(w.env, "POST", path.slice(5), { run_id: "r" }, "APP")).status, 403, path);
  }
  assert.equal((await call(w.env, "POST", "/v1/ask/take", { run_id: "r" })).status, 200);
});

// --- The pause ------------------------------------------------------------------------------------------------------------
const POSTS = Object.keys(ALLOW).filter((k) => k.startsWith("POST ") && ALLOW[k].includes("grader"));
const lockedNow = (w, until) => w.env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(LOCK_KEY, until);

test("the pause is off unless ASK_LOCK is on with ASK_EXTEND on: no grading call is refused, and nothing is read or written for it", async () => {
  const soon = new Date(Date.now() + 5 * MIN).toISOString();
  for (const env of [{}, { ASK_LOCK: "off" }, { ASK_LOCK: "on", ASK_EXTEND: "soon" }, { ASK_LOCK: "on", ASK: "off" }]) {
    const w = pickWorld({ env }), seen = [], real = w.env.DB.prepare.bind(w.env.DB);
    lockedNow(w, soon);
    w.env.DB.prepare = (sql) => { seen.push(sql); return real(sql); };
    for (const key of POSTS) assert.notEqual((await call(w.env, "POST", key.slice(5))).error, "locked", key);
    assert.ok(seen.length > 0 && !seen.some((s) => s.includes(LOCK_KEY)));
  }
  const w = pickWorld();
  await w.ready();
  assert.equal((await w.take()).requests.length, 1);
  assert.deepEqual(w.rows("SELECT * FROM meta WHERE key = ?", LOCK_KEY), [], "a hand-out writes none");
});

test("with ASK_LOCK on: a hand-out closes every other POST of the grading token for ten minutes, for every run, and time opens it", async () => {
  const w = pickWorld({ env: { ASK_LOCK: "on", ROUTE_NAMED: "on" } });
  assert.deepEqual((await w.take()).requests, []);
  assert.deepEqual(w.rows("SELECT * FROM meta WHERE key = ?", LOCK_KEY), [], "nothing handed out, nothing closed");
  await w.ready();
  await w.take();
  assert.equal(w.rows("SELECT value FROM meta WHERE key = ?", LOCK_KEY)[0].value, iso(NOW + LOCK_MS));
  const until = new Date(Date.now() + 5 * MIN).toISOString();
  w.env.DB.exec(`UPDATE meta SET value = '${until}' WHERE key = '${LOCK_KEY}'`);
  assert.ok(POSTS.length > 6);
  const grades = w.rows("SELECT COUNT(*) AS n FROM grades")[0].n;
  for (const key of POSTS) {
    const a = await call(w.env, "POST", key.slice(5), { run_id: "another", grades: [{ item_id: "1#TST", score: 99, why: "x", named_in_body: true }] });
    if (ASK_ROUTES.includes(key)) assert.notEqual(a.error, "locked", key); else assert.deepEqual(a, { status: 409, error: "locked", locked_until: until }, key);
  }
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM grades")[0].n, grades);
  assert.notEqual((await call(w.env, "GET", "/v1/rubric")).status, 409, "reading goes on");
  // The fast lane starts nothing, and writes nothing down, until then.
  const fire = { ...w.env, GRADER_FIRE: "on", GRADER_FIRE_URL: "https://example.com/fire", GRADER_FIRE_TOKEN: "syn" };
  const got = await graderFireTick(fire, { now: Date.now(), fetchImpl: async () => { throw new Error("no start"); } });
  assert.deepEqual([got.action, got.why], ["wait", "ask_lock"]);
  w.env.DB.exec(`UPDATE meta SET value = '${iso(Date.now() - MIN)}' WHERE key = '${LOCK_KEY}'`);
  for (const key of POSTS) assert.notEqual((await call(w.env, "POST", key.slice(5))).error, "locked", key);
});

test("the pause: thirty minutes in all from the first hand-out on, whichever runs take them, and then half an hour of grading", async () => {
  const w = pickWorld({ env: { ASK_LOCK: "on" } }), until = () => Date.parse(w.rows("SELECT value FROM meta WHERE key = ?", LOCK_KEY)[0].value) - NOW, got = [];
  await w.ready();
  for (const m of [0, 9, 20, 21, 35, 59, 60]) {
    w.env.DB.exec("UPDATE ask_extend SET state = 'ready', lease_run = NULL, lease_until = NULL");
    got.push([(await w.take(`run-${m}`, NOW + m * MIN)).requests.length, until() / MIN]);
  }
  assert.deepEqual(got, [[1, 10], [1, 19], [1, 30], [0, 30], [0, 30], [0, 30], [1, 70]]);
  assert.deepEqual([LOCK_IN_ALL_MS, LOCK_EVERY_MS], [30 * MIN, 60 * MIN]);
});

test("a busy place: words that catch most of its posts are refused when the answer comes", async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ title: `Ports today ${i}`, url: `${HOST}/p${i}`, date: iso(NOW - (i + 1) * 20 * MIN), text: "A crane without a driver at a port." }));
  const w = pickWorld({ read: () => ({ ok: true, items: many }) }), id = await w.ready();
  await w.take();
  const a = await w.answer(id, { picks: [{ place: 1, words: ["without a driver", "robot crane"] }], reason: "covers_topic" });
  assert.deepEqual([a.status, codes(a)], [422, ["picks[0].words too_wide"]]);
  assert.equal((await w.answer(id, { picks: [{ place: 1, words: ["harbour orders", "robot crane"] }], reason: "covers_topic" })).status, 200);
});
