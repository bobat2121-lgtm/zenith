// The analyst's grade on a sent article, filed as a correction (ask-file.js fileGrades). Everything here is made up.
//   FI-1  once: which label, which note, and nothing on a second tick
//   FI-2  a tick that ended half-way, before and after the label was stored
//   FI-3  the switches: nothing filed, no statement, and filed once they are on
//   FI-4  the label routes list what the Learned line says they list
//   FI-5  a copy, a copy of a copy, a copy whose first article is gone
//   FI-6  kept as an example: headline only, old, no grade
//   FI-7  two requests about one article, also when one of them is on a copy
//   FI-8  edited, cancelled, taken back, another company, not the same article: after filing and while it is filed
//   FI-9  the article's card: the newer of the two counts
//   FI-10 graded a second time that failed, and an answered request
//   FI-11 the ticks call it
//   FI-12 a tick with nothing to file makes the same few reads however many copies and overtaken grades there are; one tick files 20
//   FI-13 a grade taken back after a tick that ended between the label and its number
//   FI-14 a text sent with the first form for an article read by its headline only: graded again, and then the grade is filed
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, change, fileTick, route, NOW, HOUR, DAY, ago } from "./helpers/ask.js";
import { spyDb } from "./helpers/portal.js";
import { TOKENS } from "./helpers/worker-env.js";

const { settleAsk, askPage } = await import("../worker/src/ask.js");
const { noteOf } = await import("../worker/src/ask-file.js");
const { default: worker } = await import("../worker/src/index.js");

const MIN = 60_000, LATER = NOW + 10 * MIN;
const words = "The made-up port said it ordered forty synthetic cranes for delivery next year. ".repeat(8);
let n = 0;
// Sends an article that Zenith reads and grades. { w, id, item, a }.
async function sent(w, { mine = 85, zenith = 72, form = {}, ticker = "TST", html = {}, status, now = NOW } = {}) {
  const k = ++n, link = `https://paper.example.com/made-up-${k}`;
  const net = web({ [link]: status ?? page({ og: `A made-up port orders synthetic crane number ${k}`, body: `<p>${words}</p>`, ...html }) });
  const a = await send(w.env, { kind: "miss", send_id: `form-${k}`, input: status ? `A made-up port orders synthetic crane number ${k} ${link}` : link, why: "Ports", grade_why: "A large made-up order", want_score: mine ?? "", ...(ticker ? { ticker } : {}), ...form }, { net, now });
  if (zenith !== null) { w.grade(a.item.pipeline, a.item.item_id, zenith); await settleAsk(w.env, now); }
  return { id: a.request.id, item: a.item, link, a };
}
const on = (o = {}) => world({ OWNER_GRADES: "on", LABEL_REMOVE: "on", ...o });
const req = (w, id) => w.rows("SELECT * FROM ask_requests WHERE id = ?", id)[0];
const labels = (w, p = "coverage") => w.rows(`SELECT id, item_id, label, owner_score, note FROM ${p === "aux" ? "aux_feedback" : "feedback"} ORDER BY id`);
const gone = (w) => w.rows("SELECT pipeline, feedback_id FROM label_removals ORDER BY pipeline, feedback_id").map((r) => `${r.pipeline} ${r.feedback_id}`);
const events = (w, id) => w.rows("SELECT event FROM ask_events WHERE request_id = ? ORDER BY id", id).map((e) => e.event);
const learned = async (w, id, now = LATER) => (await askPage(w.env, { id, actor: "app", now })).current?.learned?.code;
const listed = async (w, path = "/v1/labels") => (await route(w.env, path, { now: LATER })).labels.filter((l) => l.current_score != null);

test("FI-1: filed once, as the card's own route stores it", async () => {
  const w = on(), c = await sent(w), x = await sent(w, { ticker: null, form: { why: "", grade_why: "" } });
  assert.equal(await learned(w, c.id), "filing");
  assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 2 });
  assert.deepEqual(labels(w), [{ id: 1, item_id: c.item.item_id, label: "too_low", owner_score: 85, note: "Why: Ports Grade: A large made-up order" }]);
  assert.deepEqual([x.item.pipeline, labels(w, "aux").length, labels(w, "aux")[0].note, labels(w, "aux")[0].owner_score], ["aux", 1, null, 85]);
  assert.deepEqual([req(w, c.id).label_id, req(w, x.id).label_id, req(w, c.id).filed_at], [1, 1, new Date(LATER).toISOString()]);
  assert.deepEqual(events(w, c.id).filter((e) => e === "filed"), ["filed"]);
  for (const e of w.rows("SELECT detail_json FROM ask_events WHERE event = 'filed'")) assert.doesNotMatch(e.detail_json, /Ports|crane/);
  assert.deepEqual(await fileTick(w.env, { now: LATER + HOUR }), { filed: 0 });
  assert.equal(labels(w).length + labels(w, "aux").length, 2);
  // Both reasons at their longest fit, and the number is not in the note.
  assert.equal(noteOf({ why: "a".repeat(480), grade_why: "b".repeat(480) }).length, 973);
  // Not graded yet: not filed, however long it takes.
  const v = on(), wait = await sent(v, { zenith: null });
  assert.deepEqual([await fileTick(v.env, { now: LATER }), await learned(v, wait.id)], [{ filed: 0 }, "wait"]);
});

test("FI-2: a tick that ended half-way", async () => {
  // Before the label: filed_at alone. Tried again after five minutes, and once.
  const w = on(), a = await sent(w);
  const quiet = mock.method(console, "error", () => {});
  assert.deepEqual(await fileTick(w.env, { now: LATER, feedback: async () => { throw new Error("cut"); } }), { filed: 0 });
  quiet.mock.restore();
  assert.deepEqual([req(w, a.id).filed_at !== null, req(w, a.id).label_id, labels(w).length], [true, null, 0]);
  assert.deepEqual(await fileTick(w.env, { now: LATER + 2 * MIN }), { filed: 0 });
  assert.deepEqual(await fileTick(w.env, { now: LATER + 5 * MIN }), { filed: 1 });
  assert.equal(labels(w).length, 1);
  // After the label, before its number was stored: that label is found, none is added.
  const v = on(), b = await sent(v);
  await fileTick(v.env, { now: LATER });
  v.env.DB.exec("UPDATE ask_requests SET label_id = NULL");
  assert.deepEqual(await fileTick(v.env, { now: LATER + 5 * MIN }), { filed: 1 });
  assert.deepEqual([labels(v).length, req(v, b.id).label_id, gone(v)], [1, 1, []]);
});

test("FI-3: switches", async () => {
  for (const off of [{ ASK_EXAMPLES: "off" }, { ASK_EXAMPLES: undefined }, { OWNER_GRADES: "off" }, { ASK: "off" }]) {
    const w = on(), a = await sent(w), db = spyDb(w.env.DB);
    assert.equal(await fileTick({ ...w.env, DB: db, ...off }, { now: LATER }), null);
    assert.deepEqual([db.seen, labels(w).length, req(w, a.id).filed_at], [[], 0, null]);
    assert.deepEqual(await fileTick(w.env, { now: LATER + DAY }), { filed: 1 }, "saved meanwhile, and filed when it is on");
    assert.deepEqual(await fileTick(w.env, { now: LATER + 2 * DAY }), { filed: 0 });
  }
  // file: the same as on, and what is stored is the same.
  const [f, o] = ["file", "on"].map((ASK_EXAMPLES) => on({ ASK_EXAMPLES })), rows = [];
  for (const w of [f, o]) { await sent(w, { form: { send_id: "same" } }); assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 }); rows.push(labels(w).map((x) => [x.label, x.owner_score, x.note])); }
  assert.deepEqual(rows[0], rows[1]);
  // The search for more news has no part in it.
  for (const ASK_EXTEND of ["off", "soon", "on"]) {
    const w = on({ ASK_EXTEND });
    await sent(w);
    assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
  }
});

test("FI-4: 85 against 62, 78, 72 and 85: only 72 is a lesson, and the page says the same", async () => {
  for (const [ticker, path] of [["TST", "/v1/labels"], [null, "/v1/aux/labels"]]) for (const OWNER_NUMBER of [undefined, "reach", "on"]) {
    const w = on({ OWNER_NUMBER }), all = [];
    for (const zenith of [62, 78, 72, 85]) all.push([zenith, await sent(w, { zenith, ticker })]);
    assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 4 });
    const { lessonGap } = await import("../worker/src/ask-learned.js");
    const lessons = (await listed(w, path)).filter((l) => lessonGap(l, OWNER_NUMBER === "on")).map((l) => l.item_id);
    for (const [zenith, s] of all) {
      const is = lessons.includes(s.item.item_id);
      if (OWNER_NUMBER !== "on") assert.equal(is, zenith === 72, `${ticker} ${zenith}`);
      assert.equal(await learned(w, s.id), is ? "used" : "range", `${ticker} ${OWNER_NUMBER} ${zenith}`);
    }
  }
});

test("FI-4b: with PAST_GRADES on a filed grade counts by its number and with no end date; off, for 30 days", async () => {
  for (const PAST_GRADES of [undefined, "on"]) {
    const w = on({ PAST_GRADES }), far = await sent(w, { zenith: 62 });
    assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
    assert.deepEqual([await learned(w, far.id), await learned(w, far.id, LATER + 40 * DAY)], PAST_GRADES ? ["used", "used"] : ["range", "over"]);
  }
});

test("FI-4c: with PAST_GRADES on the page measures from the score the analyst saw, as the claims do", async () => {
  for (const [saw, mine, now, code, score] of [[57, 70, 66, "used", 57], [64, 60, 90, "range", 64]]) {
    const w = on({ PAST_GRADES: "on" }), s = await sent(w, { mine, zenith: saw });
    assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
    w.grade("coverage", s.item.item_id, now);
    const l = (await askPage(w.env, { id: s.id, actor: "app", now: LATER })).current.learned;
    assert.deepEqual([l.code, l.score], [code, score], `${saw} ${mine} ${now}`);
  }
});

test("FI-5: a copy counts on its first article", async () => {
  const w = on(), first = await sent(w, { mine: null, form: { why: "", grade_why: "" }, zenith: 50 }), copy = await sent(w, { zenith: null }), twice = await sent(w, { mine: 90, zenith: null });
  w.grade("coverage", copy.item.item_id, null, { dup_of: first.item.item_id });
  await settleAsk(w.env, NOW);
  assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
  assert.deepEqual(labels(w).map((l) => [l.item_id, l.owner_score]), [[first.item.item_id, 85]]);
  assert.equal(await learned(w, copy.id), "used");
  // A copy of the copy: the same article, and its newer grade takes over.
  w.grade("coverage", twice.item.item_id, null, { dup_of: copy.item.item_id });
  await settleAsk(w.env, NOW);
  assert.deepEqual(await fileTick(w.env, { now: LATER + MIN }), { filed: 1 });
  assert.deepEqual([labels(w).map((l) => [l.item_id, l.owner_score]), gone(w)], [[[first.item.item_id, 85], [first.item.item_id, 90]], ["coverage 1"]]);
  assert.deepEqual([await learned(w, copy.id), await learned(w, twice.id)], ["newer", "used"]);
  // The first article is nowhere: nothing to compare with, and no error.
  const v = on(), lost = await sent(v, { zenith: null });
  v.grade("coverage", lost.item.item_id, null, { dup_of: 9999 });
  await settleAsk(v.env, NOW);
  assert.deepEqual([await fileTick(v.env, { now: LATER }), await learned(v, lost.id)], [{ filed: 0 }, "no_score"]);
});

test("FI-6: kept as an example", async () => {
  const w = on(), head = await sent(w, { status: 403, zenith: 60 });
  const old = await sent(w, { html: { published: ago(30 * DAY) } });
  const none = await sent(w, { zenith: null });
  w.env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'too_old' WHERE id = ?").run(none.item.item_id);
  await settleAsk(w.env, NOW);
  assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 0 });
  assert.deepEqual([await learned(w, head.id), await learned(w, old.id), await learned(w, none.id)], ["headline", "old", "no_score"]);
  // With its text, and graded again, it is a correction.
  await change(w.env, head.id, "add_to", { text: `A pasted line.\n${words}` });
  w.grade("coverage", head.item.item_id, 72);
  await settleAsk(w.env, LATER);
  assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
});

test("FI-7: two requests about one article", async () => {
  const w = on(), a = await sent(w), b = await send(w.env, { kind: "miss", send_id: "again", input: a.link, want_score: 40 }, { now: NOW + MIN });
  assert.equal(b.item.item_id, a.item.item_id);
  await settleAsk(w.env, NOW + MIN);
  assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
  assert.deepEqual(labels(w).map((l) => l.owner_score), [40], "one correction, the newest");
  // The newer one is cancelled: the older one counts again. Then its grade is taken back, and nothing comes back.
  await change(w.env, b.request.id, "cancel", {}, { now: LATER });
  assert.deepEqual(gone(w), ["coverage 1"]);
  assert.deepEqual(await fileTick(w.env, { now: LATER + MIN }), { filed: 1 });
  assert.equal(labels(w).at(-1).owner_score, 85);
  // A copy with a grade of its own: forgetting one forgets both.
  const c = await sent(w, { mine: 95, zenith: null });
  w.grade("coverage", c.item.item_id, null, { dup_of: a.item.item_id });
  await settleAsk(w.env, LATER);
  assert.deepEqual(await fileTick(w.env, { now: LATER + 2 * MIN }), { filed: 1 });
  assert.deepEqual([labels(w).at(-1).owner_score, gone(w).length], [95, 2]);
  await change(w.env, c.id, "remove_grade", {}, { now: LATER + 3 * MIN });
  assert.deepEqual([req(w, a.id).want_score, req(w, c.id).want_score, gone(w).length], [null, null, 3]);
  assert.deepEqual(await fileTick(w.env, { now: LATER + DAY }), { filed: 0 });
  assert.deepEqual(await listed(w), []);
});

test("FI-8: changed after filing, and while it is filed", async () => {
  const filed = async (o) => { const w = on(), a = await sent(w, o); await fileTick(w.env, { now: LATER }); return { w, a }; };
  { // edited: the old number goes, the new one is filed
    const { w, a } = await filed();
    await change(w.env, a.id, "edit", { want_score: 40 }, { now: LATER + MIN });
    assert.deepEqual([gone(w), req(w, a.id).label_id], [["coverage 1"], null]);
    await fileTick(w.env, { now: LATER + 2 * MIN });
    assert.deepEqual([labels(w).map((l) => l.owner_score), (await listed(w)).map((l) => l.feedback_id)], [[85, 40], [2]]);
  }
  for (const [what, body] of [["cancel", {}], ["remove_grade", {}]]) {
    const { w, a } = await filed();
    assert.equal((await change(w.env, a.id, what, body, { now: LATER + MIN })).status, 200);
    assert.deepEqual([gone(w), await fileTick(w.env, { now: LATER + DAY }), await listed(w)], [["coverage 1"], { filed: 0 }, []], what);
  }
  // Another company, each way round: the label on the row it leaves is the one taken back.
  for (const [from, to] of [["TST", "TSU"], ["TST", "OTHER"], [null, "TST"]]) {
    const { w, a } = await filed({ ticker: from }), was = a.item.pipeline;
    const r = await change(w.env, a.id, "add_to", { ticker: to }, { now: LATER + MIN });
    assert.equal(r.status, 200, `${from} ${to}: ${r.error}`);
    assert.deepEqual([gone(w), req(w, a.id).label_id, req(w, a.id).filed_at], [[`${was} 1`], null, null], `${from} ${to}`);
    w.grade(r.item.pipeline, r.item.item_id, 72);
    await settleAsk(w.env, LATER + MIN);
    assert.deepEqual(await fileTick(w.env, { now: LATER + 2 * MIN }), { filed: 1 });
    assert.equal(labels(w, r.item.pipeline).at(-1).item_id, r.item.item_id);
  }
  // Changed between the label and its number.
  for (const [what, body, left] of [["cancel", {}, 0], ["edit", { want_score: 40 }, 1]]) {
    const w = on(), a = await sent(w);
    const { feedback } = await handlers(w);
    const slow = async (b) => { const res = await feedback(b); await change(w.env, a.id, what, body, { now: LATER }); return res; };
    assert.deepEqual(await fileTick(w.env, { now: LATER, feedback: slow }), { filed: 0 });
    assert.deepEqual([gone(w), req(w, a.id).label_id], [["coverage 1"], null], what);
    assert.deepEqual(await fileTick(w.env, { now: LATER + MIN }), { filed: left });
  }
  // Not this article: matched by its headline, and then sent as its own.
  const w = on(), id = w.cov("https://wire.example.com/a", "A made-up port orders forty synthetic cranes");
  w.grade("coverage", id, 72);
  w.env.DB.exec("UPDATE items SET excerpt = 'Made-up words', excerpt_status = 'ok'");
  const m = await send(w.env, { kind: "miss", send_id: "same", input: "A made-up port orders forty synthetic cranes https://paper.example.com/other", want_score: 85, why: "Ports" }, { net: web({}) });
  assert.equal(m.item.item_id, id);
  await fileTick(w.env, { now: LATER });
  assert.equal(labels(w).length, 1);
  assert.equal((await change(w.env, m.request.id, "not_same", {}, { now: LATER + MIN })).status, 200);
  assert.deepEqual([gone(w), req(w, m.request.id).label_id], [["coverage 1"], null]);
});
const handlers = async (w) => ({ feedback: (body) => worker.fetch(new Request("https://zenith.test/v1/feedback", { method: "POST", headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { ...w.env, ...TOKENS }) });

test("FI-9: the card and the tab: the newer grade counts", async () => {
  const card = (w, item, score, at) => w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, created_at) VALUES (?1, 'TST', 'low', ?2, (SELECT grade_id FROM items WHERE id = ?1), ?3)").run(item, score, new Date(at).toISOString());
  // Graded on its card after it was sent and before it was filed.
  const w = on(), a = await sent(w);
  card(w, a.item.item_id, 30, NOW + MIN);
  assert.deepEqual([await fileTick(w.env, { now: LATER }), await learned(w, a.id), labels(w).length], [{ filed: 0 }, "card", 1]);
  // Then edited on the tab: that is the newer one.
  await change(w.env, a.id, "edit", { want_score: 90 }, { now: NOW + 2 * MIN });
  assert.deepEqual([await fileTick(w.env, { now: LATER }), await learned(w, a.id)], [{ filed: 1 }, "used"]);
  // An older one on the card gives way, and a newer one after filing wins.
  const v = on(), id = v.cov("https://paper.example.com/known", "A made-up port sells its synthetic tugboats");
  v.grade("coverage", id, 72);
  v.env.DB.exec("UPDATE items SET excerpt = 'Made-up words', excerpt_status = 'ok'");
  card(v, id, 30, NOW - MIN);
  const b = await send(v.env, { kind: "miss", send_id: "k", input: "https://paper.example.com/known", want_score: 85 });
  assert.deepEqual([b.item.item_id, await fileTick(v.env, { now: LATER })], [id, { filed: 1 }]);
  assert.equal(await learned(v, b.request.id), "used");
  card(v, id, 20, LATER + MIN);
  assert.deepEqual([await learned(v, b.request.id, LATER + HOUR), await fileTick(v.env, { now: LATER + HOUR })], ["card", { filed: 0 }]);
});

test("FI-10: which requests are filed", async () => {
  const w = on(), a = await sent(w);
  w.env.DB.exec("UPDATE ask_requests SET state = 'stuck'");
  assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 });
  const v = on(), id = v.cov("https://paper.example.com/known", "A made-up port sells its synthetic tugboats");
  v.grade("coverage", id, 72);
  v.env.DB.exec("UPDATE items SET excerpt = 'Made-up words', excerpt_status = 'ok'");
  const b = await send(v.env, { kind: "miss", send_id: "k2", input: "https://paper.example.com/known", want_score: 85 });
  assert.equal(b.request.state, "answered");
  assert.deepEqual(await fileTick(v.env, { now: LATER }), { filed: 1 });
  assert.equal(req(w, a.id).label_id, 1);
});

test("FI-11: the every-minute tick and the full tick file it", async () => {
  for (const [cron, at, extra] of [["* * * * *", LATER + MIN, { MINUTE_TICK: "on" }], ["*/5 * * * *", LATER, {}]]) {
    const w = on(extra), a = await sent(w), waits = [];
    const quiet = ["log", "warn", "error"].map((m) => mock.method(console, m, () => {})), real = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("no network"); };
    mock.timers.enable({ apis: ["Date"], now: at });
    try {
      await worker.scheduled({ cron, scheduledTime: at }, { ...w.env, ...TOKENS }, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    } finally { mock.timers.reset(); globalThis.fetch = real; for (const q of quiet) q.mock.restore(); }
    assert.equal(req(w, a.id).label_id, 1, cron);
    assert.deepEqual(w.rows("SELECT actor, via, action FROM audit_log WHERE action = 'label'"), [{ actor: "zenith", via: "ask", action: "label" }]);
  }
});

// w.env with a count of what D1 counts: each statement run, a batch as one.
function counted(w) {
  const { DB } = w.env, c = { n: 0 };
  const wrap = (s) => new Proxy(s, { get: (t, k) => (k === "bind" ? (...a) => wrap(t.bind(...a)) : ["run", "all", "first"].includes(k) ? (...a) => { c.n++; return t[k](...a); } : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  return { c, env: { ...w.env, DB: { ...DB, db: DB.db, exec: (s) => DB.exec(s), prepare: (s) => wrap(DB.prepare(s)), batch: (l) => { c.n++; return DB.batch(l); } } } };
}
test("FI-12: the reads of a tick", async () => {
  const idle = [], pages = [], routes = [];
  for (const k of [3, 40]) {
    const w = on(), first = await sent(w, { mine: 50, zenith: 50 }), card = w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, created_at) VALUES (?1, 'TST', 'low', 30, (SELECT grade_id FROM items WHERE id = ?1), ?2)");
    let id;
    for (let i = 0; i < k; i++) { // copies of one article, each with a grade, and articles whose card was graded since
      const c = await sent(w, { zenith: null }); id = c.id;
      w.grade("coverage", c.item.item_id, null, { dup_of: first.item.item_id });
      card.run((await sent(w)).item.item_id, new Date(NOW + MIN).toISOString());
    }
    await settleAsk(w.env, NOW);
    assert.deepEqual(await fileTick(w.env, { now: LATER }), { filed: 1 }, "the newest of all of them");
    const { c, env } = counted(w);
    assert.deepEqual(await fileTick(env, { now: LATER + HOUR }), { filed: 0 });
    idle.push(c.n); c.n = 0;
    await askPage(env, { id, now: LATER });
    pages.push(c.n); c.n = 0;
    await route(env, "/v1/labels", { now: LATER });
    routes.push(c.n);
  }
  assert.ok(idle[0] <= 8, String(idle));
  for (const x of [idle, pages]) assert.equal(x[0], x[1], String(x));
  assert.ok(Math.max(...routes) <= 8, String(routes));
  // Many at once: 20 a tick, well inside what one run may ask of the database.
  const w = on();
  for (let i = 0; i < 25; i++) await sent(w);
  const { c, env } = counted(w);
  assert.deepEqual(await fileTick(env, { now: LATER }), { filed: 20 });
  assert.ok(c.n < 400, String(c.n));
  assert.deepEqual([await fileTick(env, { now: LATER + MIN }), await fileTick(env, { now: LATER + 2 * MIN })], [{ filed: 5 }, { filed: 0 }]);
  // Begun, no label was stored, and the card was graded meanwhile: it is let go, not looked at for ever.
  const v = on(), a = await sent(v), quiet = mock.method(console, "error", () => {});
  await fileTick(v.env, { now: LATER, feedback: async () => { throw new Error("cut"); } });
  quiet.mock.restore();
  v.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, created_at) VALUES (?, 'TST', 'low', 30, ?)").run(a.item.item_id, new Date(LATER + MIN).toISOString());
  assert.deepEqual([await fileTick(v.env, { now: LATER + HOUR }), req(v, a.id).filed_at, await learned(v, a.id)], [{ filed: 0 }, null, "card"]);
});

test("FI-13: taken back after a tick that ended before the label's number was stored", async () => {
  for (const ticker of ["TST", null]) for (const reasons of [{}, { why: "", grade_why: "" }]) for (const [what, body] of [["remove_grade", {}], ["cancel", {}], ["edit", { want_score: 40 }]]) {
    const w = on(), a = await sent(w, { ticker, mine: 95, zenith: 60, form: reasons }), other = await sent(w, { ticker, mine: 95, zenith: 60, form: reasons });
    await fileTick(w.env, { now: LATER });
    w.env.DB.db.prepare("UPDATE ask_requests SET label_id = NULL WHERE id = ?").run(a.id);
    assert.equal((await change(w.env, a.id, what, body, { now: LATER + MIN })).status, 200);
    const p = a.item.pipeline;
    assert.deepEqual(gone(w), [`${p} 1`], `${what} ${p}`);
    assert.equal(req(w, other.id).label_id, 2, "another request's label stays");
    assert.deepEqual(await fileTick(w.env, { now: LATER + HOUR }), { filed: what === "edit" ? 1 : 0 });
    assert.deepEqual((await listed(w, p === "aux" ? "/v1/aux/labels" : "/v1/labels")).map((l) => l.item_id).includes(a.item.item_id), what === "edit");
  }
  // On a copy the label is on the first article. A grade given on a card, with another number, is never taken.
  const w = on(), first = await sent(w, { mine: null, form: { why: "", grade_why: "" }, zenith: 50 }), copy = await sent(w, { zenith: null });
  w.grade("coverage", copy.item.item_id, null, { dup_of: first.item.item_id });
  await settleAsk(w.env, NOW);
  await fileTick(w.env, { now: LATER });
  w.env.DB.exec("UPDATE ask_requests SET label_id = NULL");
  w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, created_at) VALUES (?, 'TST', 'low', 30, ?)").run(first.item.item_id, new Date(LATER + MIN).toISOString());
  await change(w.env, copy.id, "remove_grade", {}, { now: LATER + 2 * MIN });
  assert.deepEqual(gone(w), ["coverage 1"]);
});

test("FI-14: the text sent with the form counts", async () => {
  const w = on(), link = "https://wire.example.com/headline-only", title = "A made-up port orders sixty synthetic cranes", id = w.cov(link, title);
  w.grade("coverage", id, 60);
  const a = await send(w.env, { kind: "miss", send_id: "with-text", input: `${title}\n${words}\n${link}`, want_score: 90 }, { net: web({}) });
  assert.deepEqual([a.item.item_id, a.item.state, await fileTick(w.env, { now: LATER })], [id, "pending", { filed: 0 }]);
  w.grade("coverage", id, 70);
  await settleAsk(w.env, LATER);
  assert.deepEqual([await fileTick(w.env, { now: LATER }), labels(w).map((l) => [l.item_id, l.owner_score]), await learned(w, a.request.id)], [{ filed: 1 }, [[id, 90]], "used"]);
});
