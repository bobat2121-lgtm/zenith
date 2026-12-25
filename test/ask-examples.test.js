// What the two label routes add from the Add news tab: examples and rules (ask-examples.js). Everything here is made up.
//   EX-1  off or file, or on with nothing to show: the same bytes; off or file: the same statements
//   EX-2  an example's fields: the range and not the number, the number where the lessons carry it, and never a text
//   EX-3  30 articles: the 20 newest, each once and on its own route, and none that is listed as a lesson
//   EX-4  what is left out: cancelled, waiting for a grade, old requests, a grade the card has overtaken, grades switched off
//   EX-5  a copy stands under its first article; two requests about one article stand once
//   EX-6  rules: only the kept ones, on both routes, and which run read them
//   EX-7  a failure leaves the plain answer
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, change, fileTick, route, NOW, HOUR, DAY } from "./helpers/ask.js";
import { spyDb } from "./helpers/portal.js";

const { settleAsk } = await import("../worker/src/ask.js");
const { printedLessons } = await import("../worker/src/ask-examples.js");

const LATER = NOW + 10 * 60_000, COV = "/v1/labels", AUX = "/v1/aux/labels", SECRET = "forty synthetic cranes";
const on = (o = {}) => world({ OWNER_GRADES: "on", LABEL_REMOVE: "on", ...o });
let n = 0;
async function sent(w, { mine = 85, zenith = 80, ticker = "TST", why = "Ports", now = NOW, link, ...form } = {}) {
  const k = ++n, at = link ?? `https://paper.example.com/example-${k}`;
  const net = web({ [at]: page({ og: `A made-up port makes synthetic order number ${k}`, body: `<p>${`The made-up port ordered ${SECRET} for next year. `.repeat(8)}</p>` }) });
  const a = await send(w.env, { kind: "miss", send_id: `ex-${k}`, input: at, why, want_score: mine ?? "", ...(ticker ? { ticker } : {}), ...form }, { net, now });
  if (zenith !== null) { w.grade(a.item.pipeline, a.item.item_id, zenith); await settleAsk(w.env, now); }
  return { id: a.request.id, item: a.item, link: at };
}
const label = (w, score = 45) => { const id = w.cov("https://wire.example.com/card", "A card with a made-up label"); w.grade("coverage", id, score);
  w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, grade_id, created_at) VALUES (?1, 'TST', 'high', (SELECT grade_id FROM items WHERE id = ?1), ?2)").run(id, new Date(NOW).toISOString());
  const x = w.aux("https://wire.example.com/aux-card", "An auxiliary card with a made-up label"); w.grade("aux", x, score);
  w.env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, created_at) VALUES (?1, 'high', (SELECT grade_id FROM aux_items WHERE id = ?1), ?2)").run(x, new Date(NOW).toISOString()); return id; };
const keep = (w, id, text, state = "on", direction = "raise") => w.env.DB.db.prepare("INSERT INTO kept_rules (request_id, topic, direction, text, state, drafted_at) VALUES (?, 'ports', ?, ?, ?, ?)").run(id, direction, text, state, new Date(NOW).toISOString());
const read = (w, path, o = {}) => route(w.env, path, { now: LATER, ...o });

test("EX-1: byte for byte the same", async () => {
  for (const OWNER_NUMBER of [undefined, "reach", "on"]) for (const path of [COV, AUX, `${AUX}?limit=1`, `${COV}?run_id=syn-run`]) {
    const plain = on({ OWNER_NUMBER, ASK: "off", ASK_EXAMPLES: "off" });
    label(plain);
    const was = await read(plain, path);
    assert.equal(was.status, 200);
    // On, and the tab was never used.
    const idle = { env: { ...plain.env, ASK: "on", ASK_EXAMPLES: "on" } };
    assert.equal((await read(idle, path)).text, was.text, `${path} idle`);
    // Off, and the tab was used: articles, and a rule that is on.
    for (const off of [{ ASK_EXAMPLES: "off" }, { ASK_EXAMPLES: undefined }, { ASK_EXAMPLES: "yes" }, { ASK_EXAMPLES: "file" }, { ASK: "off" }]) {
      const w = on({ OWNER_NUMBER });
      label(w);
      const s = await sent(w);
      await sent(w, { ticker: null });
      keep(w, s.id, "A made-up rule");
      const spy = spyDb(w.env.DB), before = spyDb(plain.env.DB);
      assert.equal((await route({ ...w.env, ...off, DB: spy }, path, { now: LATER })).text, was.text, `${path} ${JSON.stringify(off)}`);
      await route({ ...plain.env, DB: before }, path, { now: LATER });
      assert.deepEqual(spy.seen, before.seen);
      assert.equal(w.rows("SELECT COUNT(*) AS n FROM rule_reads")[0].n, 0);
    }
  }
});

test("EX-2: what an example holds", async () => {
  const w = on(), s = await sent(w, { grade_why: " A large\n made-up  order " });
  const { examples, lessons, rules, text } = await read(w, COV);
  assert.deepEqual(examples, [{ item_id: s.item.item_id, title: `A made-up port makes synthetic order number ${n}`, source_key: "ask_added", range: "60-89", current_score: 80, current_band: "digest", why: "Ports", grade_why: "A large made-up order" }]);
  assert.deepEqual([lessons, rules], [{ arm: "range", reach: 60 }, undefined], "the line stands above them with OWNER_NUMBER off too");
  assert.doesNotMatch(text, new RegExp(SECRET));
  assert.doesNotMatch(text, /85/, "never the number");
  assert.equal((await read(w, AUX)).examples, undefined, "on its own route only");
  // The number trial: only the hour whose lessons carry the number.
  for (const [OWNER_NUMBER, now, number] of [["reach", LATER, false], ["on", LATER, true], ["alternate", LATER, true], ["alternate", LATER + HOUR, false]]) {
    const r = await route({ ...w.env, OWNER_NUMBER }, COV, { now });
    assert.deepEqual([r.lessons.arm, r.examples[0].owner_score, r.examples[0].range], number ? ["number", 85, undefined] : ["range", undefined, "60-89"]);
  }
  // Reasons alone, and a pasted text.
  const v = on();
  await sent(v, { mine: null, why: "Only a reason" });
  await send(v.env, { kind: "miss", send_id: "pasted", input: `A pasted made-up headline of some length\n${`Pasted words about ${SECRET}. `.repeat(20)}`, ticker: "TST", why: "Pasted", want_score: 70 });
  v.grade("coverage", v.rows("SELECT MAX(id) AS id FROM items")[0].id, 75);
  const both = await read(v, COV);
  assert.deepEqual(both.examples.map((e) => [e.why, e.range]), [["Pasted", "60-89"], ["Only a reason", undefined]]);
  assert.doesNotMatch(both.text, new RegExp(SECRET));
});

test("EX-3: the 20 newest", async () => {
  const w = on(), all = [], aux = [];
  for (let i = 0; i < 30; i++) all.push(await sent(w, { now: NOW + i * 1000 }));
  for (let i = 0; i < 3; i++) aux.push(await sent(w, { ticker: null, now: NOW + i * 1000 }));
  const lesson = await sent(w, { zenith: 45, now: NOW + 60_000 });
  const ids = (l) => l.map((x) => x.item.item_id);
  assert.equal((await read(w, COV)).examples[0].item_id, lesson.item.item_id, "not filed yet: an example");
  await fileTick(w.env, { now: LATER });
  await fileTick(w.env, { now: LATER + 1000 });
  const c = await read(w, COV), a = await read(w, AUX);
  assert.deepEqual(c.examples.map((e) => e.item_id), ids(all).reverse().slice(0, 20));
  assert.deepEqual(a.examples.map((e) => e.item_id), ids(aux).reverse());
  assert.deepEqual(printedLessons(c.labels, false), [lesson.item.item_id], "listed as a lesson, so it is no example");
  // The printout holds 40 lessons: the 41st is an example.
  const many = Array.from({ length: 41 }, (_, i) => ({ item_id: i, label: "high", current_score: i }));
  assert.deepEqual([printedLessons(many, false).length, printedLessons(many, false).includes(40)], [40, false]);
});

test("EX-4: what is left out", async () => {
  const w = on(), s = await sent(w), ids = async (o) => ((await read(w, COV, o)).examples ?? []).map((e) => [e.item_id, e.range ?? null, e.why]);
  assert.deepEqual(await ids(), [[s.item.item_id, "60-89", "Ports"]]);
  // Graded again: Zenith's grade stays its own until it is in.
  for (const state of ["pending", "claimed"]) { w.env.DB.db.prepare("UPDATE items SET state = ?").run(state); assert.deepEqual(await ids(), [], state); }
  w.env.DB.exec("UPDATE items SET state = 'graded'");
  assert.deepEqual(await ids({ now: NOW + 31 * DAY }), []);
  // Grades switched off: the page says "Not used yet".
  assert.equal((await route({ ...w.env, OWNER_GRADES: "off" }, COV, { now: LATER })).examples, undefined);
  // Graded on its card since: the tab's number is out, and the reason about the article stays.
  w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, created_at) VALUES (?1, 'TST', 'medium', 75, (SELECT grade_id FROM items WHERE id = ?1), ?2)").run(s.item.item_id, new Date(NOW + 1000).toISOString());
  assert.deepEqual(await ids(), [[s.item.item_id, null, "Ports"]]);
  await change(w.env, s.id, "cancel", {}, { now: LATER });
  assert.deepEqual(await ids(), []);
  // A grade taken back takes its reason with it.
  const f = await sent(w, { grade_why: "Large" });
  await change(w.env, f.id, "remove_grade", {}, { now: LATER });
  assert.deepEqual((await read(w, COV)).examples.map((e) => [e.item_id, e.range, e.why, e.grade_why]), [[f.item.item_id, undefined, "Ports", null]]);
  assert.equal((await sent(w, { mine: null, why: "" })).item.pipeline, "coverage");
  assert.equal((await read(w, COV)).examples.length, 1, "no grade and no reason: nothing to show");
});

test("EX-5: one article once", async () => {
  const w = on(), first = await sent(w, { mine: null, zenith: 70, why: "The first reason" }), copy = await sent(w, { mine: 75, zenith: null, why: "The copy's reason" });
  w.grade("coverage", copy.item.item_id, null, { dup_of: first.item.item_id });
  await settleAsk(w.env, NOW);
  const ex = async () => (await read(w, COV)).examples.map((e) => [e.item_id, e.current_score, e.why]);
  assert.deepEqual(await ex(), [[first.item.item_id, 70, "The copy's reason"]]);
  await send(w.env, { kind: "miss", send_id: "later", input: first.link, why: "A later reason, no grade" }, { now: NOW + 1000 });
  assert.deepEqual(await ex(), [[first.item.item_id, 70, "The copy's reason"]], "the newest grade speaks");
});

test("EX-6: rules", async () => {
  const w = on(), s = await sent(w);
  for (const state of ["draft", "off", "withdrawn"]) keep(w, s.id, `A made-up ${state} rule`, state, state === "off" ? "lower" : "raise");
  assert.equal((await read(w, COV, {})).rules, undefined);
  await read(w, `${COV}?run_id=run-0`);
  assert.deepEqual(w.rows("SELECT * FROM rule_reads"), []);
  w.env.DB.exec("DELETE FROM kept_rules WHERE state = 'draft'");
  keep(w, s.id, "Orders of ports count for more", "on");
  for (const path of [COV, AUX]) {
    const r = await read(w, `${path}?run_id=run-1`);
    assert.deepEqual([r.rules.map((k) => k.text), r.lessons], [["Orders of ports count for more"], { arm: "range", reach: 60 }]);
    assert.doesNotMatch(r.text, /withdrawn|made-up off/);
  }
  const [one, ...more] = w.rows("SELECT * FROM rule_reads");
  assert.deepEqual([one.run_id, one.at, /^[0-9a-f]{64}$/.test(one.rules_sha), more], ["run-1", new Date(LATER).toISOString(), true, []]);
  // Without a run, or not a grader's read, nothing is recorded.
  await read(w, COV);
  await read(w, `${COV}?run_id=run-2`, { role: "ADMIN" });
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM rule_reads")[0].n, 1);
  w.env.DB.exec("UPDATE kept_rules SET text = 'Another made-up wording' WHERE state = 'on'");
  await read(w, `${COV}?run_id=run-3`);
  assert.notEqual(w.rows("SELECT rules_sha FROM rule_reads WHERE run_id = 'run-3'")[0].rules_sha, one.rules_sha);
});

test("EX-7: a failure leaves the plain answer", async () => {
  const w = on(), plain = await route({ ...w.env, ASK_EXAMPLES: "off" }, COV, { now: LATER });
  await sent(w);
  w.env.DB.exec("DROP TABLE kept_rules");
  const quiet = mock.method(console, "warn", () => {});
  try {
    const was = await route({ ...w.env, ASK_EXAMPLES: "off" }, COV, { now: LATER }), r = await read(w, COV);
    assert.deepEqual([r.status, r.text, plain.status], [200, was.text, 200]);
    for (const c of quiet.mock.calls) assert.doesNotMatch(c.arguments.join(" "), /Ports|crane|port/);
  } finally { quiet.mock.restore(); }
});
