// Changing a request (ask-change.js askChange). Everything here is made up.
//   CH-1  add_to: each field, twice, on a collected article, and what is refused
//   CH-2  add_to on a graded article: one new grade, the old card meanwhile and when grading fails; not while it is being graded
//   CH-3  add_to with a PDF: read, not readable, and stopped half-way
//   CH-4  another company, both ways and back
//   CH-5  edit: only what the form holds, and once
//   CH-6  the analyst's grade and the search: 20 then 80, and what a live search keeps
//   CH-7  cancel: the filed grade, the rules, the search, and the same article sent again
//   CH-8  not the same article
//   CH-14 not the same article, matched by nearly its address: the other article's headline does not come along
//   CH-16 not the same article: the text, the PDF and the link that were sent go along, and the first article is as it was
//   CH-17 a headline, a text and a link that came while it stood on the other list go along when the company changes back
//   CH-18 not the same article, and the grading after it fails for good: the article has its grade back
//   CH-15 the same text again counts while the article stands on its headline alone
//   CH-9  find more
//   CH-10 the grade taken back
//   CH-11 rules follow the two grades
//   CH-12 what the route refuses
//   CH-13 graded again as about a covered company: an added article moves, a collected one is done
import test from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, tick, change, file, NOW, HOUR } from "./helpers/ask.js";
import { simplePdf } from "./helpers/pdf.js";

const { settleAsk } = await import("../worker/src/ask.js");
const { gradeInForce, ruleDirection } = await import("../worker/src/ask-article.js");

const LINK = "https://paper.example.com/made-up-port", TITLE = "A made-up port orders forty synthetic cranes", OTHER_TITLE = "A synthetic harbour buys made-up tugboats";
const WORDS = "The made-up port said it ordered forty synthetic cranes for delivery next year. ";
const HTML = page({ og: TITLE, body: `<p>${WORDS.repeat(8)}</p>` });
const TEXT = `${TITLE}\n${"Pasted words about the made-up order go on here. ".repeat(10)}`.trim();
const LINES = [TITLE, ...Array.from({ length: 14 }, (_, i) => `The made-up port gave synthetic figure number ${i + 1} for its order of cranes.`)];
let form = 0;
const miss = (w, body, o = {}) => send(w.env, { kind: "miss", send_id: `form-${++form}`, ...body }, { net: web({ [LINK]: HTML }), ...o });
const req = (w, id) => w.rows("SELECT * FROM ask_requests WHERE id = ?", id)[0];
const events = (w, id) => w.rows("SELECT event FROM ask_events WHERE request_id = ? ORDER BY id", id).map((e) => e.event);
const row = (w, a) => w.rows(`SELECT * FROM ${a.pipeline === "aux" ? "aux_items" : "items"} WHERE id = ?`, a.item_id)[0];
const search = (w, id) => w.rows("SELECT state FROM ask_extend WHERE request_id = ?", id)[0]?.state;
const setSearch = (w, id, state) => w.env.DB.db.prepare("UPDATE ask_extend SET state = ? WHERE request_id = ?").run(state, id);
const removals = (w) => w.rows("SELECT pipeline, feedback_id FROM label_removals ORDER BY feedback_id");
// The grade as it is filed: a label row, and its number on the request.
function fileGrade(w, id) {
  const r = req(w, id), cov = r.pipeline === "coverage";
  const label = Number(w.env.DB.db.prepare(cov ? "INSERT INTO feedback (item_id, label, ticker, created_at, owner_score, universe_id) VALUES (?, 'high', 'TST', ?, ?, 'u1')"
    : "INSERT INTO aux_feedback (item_id, label, created_at, owner_score, universe_id) VALUES (?, 'high', ?, ?, 'u1')").run(r.item_id, new Date(NOW).toISOString(), r.want_score).lastInsertRowid);
  w.env.DB.db.prepare("UPDATE ask_requests SET filed_at = ?, label_id = ? WHERE id = ?").run(new Date(NOW).toISOString(), label, id);
  return label;
}
const rule = (w, id, direction, state = "draft") => Number(w.env.DB.db.prepare("INSERT INTO kept_rules (request_id, topic, direction, text, state, drafted_at) VALUES (?, 'cranes', ?, 'A made-up rule', ?, ?)").run(id, direction, state, new Date(NOW).toISOString()).lastInsertRowid);
const ruleState = (w, id) => w.rows("SELECT state FROM kept_rules WHERE id = ?", id)[0].state;
const matched = async (o = {}) => { // an article Zenith has, matched by its headline
  const w = world({ ASK_EXTEND: "on" }), id = w.cov("https://wire.example.com/a", TITLE);
  w.grade("coverage", id, 72);
  return { w, id, a: await miss(w, { input: `${TITLE} ${LINK}`, want_score: 85, why: "Ports", keep_finding: "1", ...o }) };
};

test("CH-1: add a headline, a link, a text", async () => {
  const w = world(), net = web({ [LINK]: 403 });
  const a = await miss(w, { input: LINK, why: "Ports", want_score: 80 }, { net }), id = a.request.id;
  assert.equal(a.request.read_state, "needs_text");
  for (const [body, status, error] of [[{}, 400, /add the text, the link, the PDF or the headline/], [{ title: "Two words" }, 400, /whole headline/], [{ link: "not an address" }, 400, /not a web address/], [{ link: "https://10.0.0.1/a" }, 400, /not a public/],
    [{ text: TEXT, pdf: file(simplePdf([LINES])) }, 400, /not both/], [{ text: "x".repeat(200_001) }, 400, /over 200,000/], [{ ticker: "NOPE" }, 400, /covered list/], [{ pdf: { size: 11 * 1024 * 1024, name: "a.pdf" } }, 413, /11 MB\. The limit is 10 MB/]]) {
    const no = await change(w.env, id, "add_to", body, { net });
    assert.equal(no.status, status);
    assert.match(no.error, error);
  }
  assert.deepEqual(events(w, id), ["asked", "read_text"]); // the look-up's answer is kept also when nothing could be read
  const b = await change(w.env, id, "add_to", { text: TEXT, ticker: "TST" }, { net });
  assert.deepEqual([b.request.read_state, b.outcome, b.item.pipeline, row(w, b.item).ticker, row(w, b.item).excerpt_status], ["ok", "added", "coverage", "TST", "ok"]);
  assert.deepEqual([req(w, id).why, req(w, id).want_score, req(w, id).input], ["Ports", 80, LINK], "what was typed stays");
  const n = events(w, id).length;
  assert.equal((await change(w.env, id, "add_to", { text: TEXT, ticker: "TST" }, { net })).status, 200);
  assert.equal(events(w, id).length, n, "a second tap changes nothing");

  // A text sent alone gets its website's name, then its link.
  const v = world(), t = await miss(v, { input: TEXT });
  assert.equal(row(v, t.item).entity_name, "Other company");
  await change(v.env, t.request.id, "add_to", { link: "paper.example.com" });
  assert.deepEqual([row(v, t.item).entity_name, row(v, t.item).url, row(v, t.item).state], ["paper.example.com", `zenith://request/${t.request.id}`, "pending"]);
  await change(v.env, t.request.id, "add_to", { link: LINK });
  assert.deepEqual([row(v, t.item).url, req(v, t.request.id).read_state], [LINK, "ok"]);
  const again = await miss(v, { input: LINK });
  assert.equal(again.item.item_id, t.item.item_id, "and is found by it");

  // Collected by Zenith: its own headline, link and company stay.
  const c = world(), cid = c.cov(LINK, TITLE), d = await miss(c, { input: LINK });
  assert.equal(d.item.item_id, cid);
  for (const body of [{ title: "Another made-up headline here" }, { link: "https://other.example.com/x" }, { ticker: "TSU" }]) assert.equal((await change(c.env, d.request.id, "add_to", body)).status, 409);
  await change(c.env, d.request.id, "add_to", { text: TEXT });
  assert.match(row(c, d.item).excerpt, /Pasted words/);
});

test("CH-2: a text on a graded article", async () => {
  const w = world(), a = await miss(w, { input: LINK }, { net: web({ [LINK]: page({ og: TITLE, body: "<p>Subscribe to read.</p>" }) }) }), id = a.request.id;
  assert.equal(req(w, id).text_origin, "headline");
  w.grade("aux", a.item.item_id, 44);
  await settleAsk(w.env, NOW);
  const b = await change(w.env, id, "add_to", { text: TEXT });
  assert.deepEqual([b.item.state, b.item.score, b.request.state, events(w, id).filter((e) => e === "grade_again").length], ["pending", 44, "queued", 1]);
  // It fails for good: the card and its grade are back.
  w.env.DB.db.prepare("UPDATE aux_items SET state = 'skipped', skip_reason = 'grading_failed', attempts = 4").run();
  await settleAsk(w.env, NOW);
  assert.deepEqual([row(w, a.item).state, row(w, a.item).skip_reason], ["graded", null]);
  // Being graded: it waits, and the tick brings the text there afterwards.
  const v = world(), c = await miss(v, { input: LINK });
  v.env.DB.db.prepare("UPDATE aux_items SET state = 'claimed', claim_id = 'syn', claimed_until = ?").run(new Date(NOW + 20 * 60_000).toISOString());
  const held = await change(v.env, c.request.id, "add_to", { text: TEXT });
  assert.deepEqual([held.status, held.request.read_state, row(v, c.item).state], [200, "reading", "claimed"]);
  assert.deepEqual(await tick(v.env, { now: NOW + 5 * 60_000 }), { read: 0, found: 0 });
  v.grade("aux", c.item.item_id, 50);
  assert.equal((await tick(v.env, { now: NOW + 6 * 60_000 })).read, 1);
  assert.deepEqual([row(v, c.item).state, /Pasted words/.test(row(v, c.item).excerpt), req(v, c.request.id).read_state], ["pending", true, "ok"]);
});

test("CH-3: a PDF for a request", async () => {
  const w = world(), a = await miss(w, { input: LINK }, { net: web({ [LINK]: 403 }) }), id = a.request.id;
  const no = await change(w.env, id, "add_to", { pdf: file(simplePdf([["One line only"]])) });
  assert.deepEqual([no.status, no.request.read_state, w.rows("SELECT * FROM ask_texts")], [200, "needs_text", []]);
  const yes = await change(w.env, id, "add_to", { pdf: file(simplePdf([LINES])) });
  assert.deepEqual([yes.outcome, row(w, yes.item).title, row(w, yes.item).url, req(w, id).text_origin], ["added", TITLE, LINK, "pdf"]);
  // A PDF that cannot be read leaves the text that was there.
  const before = w.rows("SELECT text, sha256 FROM ask_texts")[0];
  const bad = await change(w.env, id, "add_to", { pdf: file(new TextEncoder().encode("no such file")) });
  assert.deepEqual([bad.request.read_state, w.rows("SELECT text, sha256 FROM ask_texts")[0]], ["ok", before]);
  // The Worker ends while it reads: the text stays as well, and the page asks again.
  const { markPdf } = await import("../worker/src/ask-send.js");
  await markPdf(w.env.DB, id).run();
  w.env.DB.db.prepare("UPDATE ask_requests SET read_state = 'reading' WHERE id = ?").run(id);
  await tick(w.env, { now: NOW + 5 * 60_000 });
  assert.deepEqual([req(w, id).read_state, w.rows("SELECT text, sha256 FROM ask_texts")[0]], ["ok", before]);
});

test("CH-4: another company", async () => {
  const w = world(), a = await miss(w, { input: LINK }), id = a.request.id;
  const on = await change(w.env, id, "add_to", { ticker: "TST" });
  assert.deepEqual([on.item.pipeline, row(w, on.item).ticker, row(w, on.item).state, row(w, on.item).affects], ["coverage", "TST", "pending", "TST"]);
  assert.equal(row(w, a.item).state, "skipped");
  const other = await change(w.env, id, "add_to", { ticker: "TSU" });
  assert.deepEqual([other.item.item_id, row(w, other.item).ticker], [on.item.item_id, "TSU"]);
  const back = await change(w.env, id, "add_to", { ticker: "other" });
  assert.deepEqual([back.item.pipeline, back.item.item_id, row(w, back.item).state, row(w, on.item).state], ["aux", a.item.item_id, "pending", "skipped"]);
  const again = await change(w.env, id, "add_to", { ticker: "TST" });
  assert.deepEqual([again.item.pipeline, again.item.item_id, row(w, again.item).ticker, row(w, again.item).state], ["coverage", on.item.item_id, "TST", "pending"]);
  const n = events(w, id).length;
  await change(w.env, id, "add_to", { ticker: "TST" });
  assert.equal(events(w, id).length, n);
  w.env.DB.db.prepare("UPDATE items SET state = 'claimed', claim_id = 'syn', claimed_until = ?").run(new Date(NOW + HOUR).toISOString());
  const busy = await change(w.env, id, "add_to", { ticker: "TSU" });
  assert.equal(busy.status, 409);
  assert.match(busy.error, /Claude is grading this article now/);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM items")[0].n, 1);
});

test("CH-5: edit", async () => {
  const w = world(), a = await miss(w, { input: LINK, why: "Ports", want_score: 80, grade_why: "A new buyer" }), id = a.request.id;
  const say = () => { const r = req(w, id); return [r.why, r.want_score, r.grade_why]; };
  await change(w.env, id, "edit", { want_score: "75" });
  assert.deepEqual(say(), ["Ports", 75, "A new buyer"]);
  await change(w.env, id, "edit", { why: "", grade_why: "Another reason" });
  assert.deepEqual(say(), [null, 75, "Another reason"]);
  await change(w.env, id, "edit", { why: "", grade_why: "Another reason", want_score: 75 });
  assert.equal(events(w, id).filter((e) => e === "edited").length, 2, "the same again changes nothing");
  for (const body of [{ want_score: 0 }, { why: "x".repeat(481) }, { grade_why: "x".repeat(481) }]) assert.equal((await change(w.env, id, "edit", body)).status, 400);
  // After it was filed: that row is taken back, and the new grade waits to be filed.
  const label = fileGrade(w, id);
  await change(w.env, id, "edit", { want_score: 90 });
  assert.deepEqual([removals(w), req(w, id).label_id, req(w, id).filed_at], [[{ pipeline: "aux", feedback_id: label }], null, null]);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM aux_feedback")[0].n, 1, "the label row itself stays");
});

test("CH-6: the grade starts and stops the search", async () => {
  const w = world({ ASK_EXTEND: "on" }), a = await miss(w, { input: LINK, want_score: 20, keep_finding: "1" }), id = a.request.id;
  await tick(w.env);
  assert.equal(search(w, id), "low");
  await change(w.env, id, "edit", { want_score: 80 });
  assert.equal(search(w, id), "finding");
  setSearch(w, id, "leased");
  await change(w.env, id, "edit", { want_score: 20 });
  assert.equal(search(w, id), "low");
  await change(w.env, id, "edit", { want_score: "" });
  assert.equal(search(w, id), "finding", "no grade is no noise");
  setSearch(w, id, "live");
  await change(w.env, id, "edit", { want_score: 20 });
  assert.equal(search(w, id), "live", "what is live stays");
  // The newest request speaks for the article: 20, then 85, is one row, and it starts.
  const v = world({ ASK_EXTEND: "on" }), one = await miss(v, { input: LINK, want_score: 20, keep_finding: "1" });
  await tick(v.env);
  const two = await miss(v, { input: LINK, want_score: 85, keep_finding: "1" }, { now: NOW + HOUR });
  await tick(v.env, { now: NOW + HOUR });
  assert.deepEqual([v.rows("SELECT request_id, state FROM ask_extend"), await gradeInForce(v.env.DB, one.item)], [[{ request_id: one.request.id, state: "finding" }], 85]);
  await change(v.env, two.request.id, "remove_grade");
  assert.equal(await gradeInForce(v.env.DB, one.item), null, "the older 20 does not come back");
});

test("CH-7: cancel", async () => {
  const w = world({ ASK_EXTEND: "on" }), a = await miss(w, { input: LINK, want_score: 85, keep_finding: "1" }), id = a.request.id;
  await tick(w.env);
  setSearch(w, id, "leased");
  const label = fileGrade(w, id), draft = rule(w, id, "raise"), kept = rule(w, id, "raise", "on");
  const c = await change(w.env, id, "cancel");
  assert.equal(c.status, 200);
  assert.deepEqual([Boolean(req(w, id).cancelled_at), search(w, id), ruleState(w, draft), ruleState(w, kept), removals(w)], [true, "undone", "withdrawn", "off", [{ pipeline: "aux", feedback_id: label }]]);
  assert.equal(await gradeInForce(w.env.DB, a.item), null);
  assert.equal(row(w, a.item).state, "pending", "the article stays an ordinary card");
  const n = events(w, id).length;
  assert.equal((await change(w.env, id, "cancel")).status, 200);
  assert.equal(events(w, id).length, n);
  for (const what of ["edit", "add_to", "find_more", "remove_grade", "not_same"]) assert.equal((await change(w.env, id, what, { why: "x", text: TEXT })).status, 409, what);
  // The same article again: another request, and a new search.
  const b = await miss(w, { input: LINK, keep_finding: "1" }, { now: NOW + HOUR });
  await tick(w.env, { now: NOW + HOUR });
  assert.deepEqual([b.item.item_id, search(w, b.request.id), search(w, id)], [a.item.item_id, "finding", "undone"]);
  setSearch(w, b.request.id, "live");
  const no = await change(w.env, b.request.id, "cancel");
  assert.deepEqual([no.status, req(w, b.request.id).cancelled_at], [409, null]);
  // Before it was read at all.
  const v = world(), d = await miss(v, { input: LINK }, { net: web({ [LINK]: 403 }) });
  assert.equal((await change(v.env, d.request.id, "cancel")).status, 200);
});

test("CH-8: not the same article", async () => {
  const { w, id: old, a } = await matched(), id = a.request.id;
  assert.deepEqual([a.item.item_id, req(w, id).kind], [old, "find"]);
  await tick(w.env);
  const label = fileGrade(w, id), draft = rule(w, id, "raise");
  const net = web({ [LINK]: page({ og: OTHER_TITLE, body: `<p>${WORDS.repeat(8)}</p>` }) });
  const b = await change(w.env, id, "not_same", {}, { net });
  assert.deepEqual([b.status, b.outcome, b.request.id], [200, "added", id]);
  assert.notDeepEqual(b.item, a.item);
  assert.deepEqual([row(w, b.item).url, removals(w), ruleState(w, draft), search(w, id), row(w, { pipeline: "coverage", item_id: old }).state], [LINK, [{ pipeline: "coverage", feedback_id: label }], "withdrawn", "finding", "graded"]);
  assert.deepEqual([await gradeInForce(w.env.DB, { pipeline: "coverage", item_id: old }), await gradeInForce(w.env.DB, b.item)], [null, 85]);
  const n = events(w, id).length;
  assert.equal((await change(w.env, id, "not_same", {}, { net })).status, 200);
  assert.equal(events(w, id).length, n);
  // Matched by its own address there is nothing to correct; a live search of its own goes with it (test/ask-sources.test.js).
  const v = world(); v.cov(LINK, TITLE);
  const c = await miss(v, { input: LINK });
  assert.equal((await change(v.env, c.request.id, "not_same")).status, 409);
  const m = await matched();
  await tick(m.w.env);
  setSearch(m.w, m.a.request.id, "live");
  assert.deepEqual([(await change(m.w.env, m.a.request.id, "not_same")).status, search(m.w, m.a.request.id)], [200, "finding"]);
});

test("CH-9: find more", async () => {
  const off = world({ ASK_EXTEND: "off" }), a = await miss(off, { input: LINK });
  assert.equal((await change(off.env, a.request.id, "find_more")).status, 409);
  const soon = world({ ASK_EXTEND: "soon" }), b = await miss(soon, { input: LINK });
  for (let i = 0; i < 2; i++) assert.equal((await change(soon.env, b.request.id, "find_more")).status, 200);
  assert.deepEqual([req(soon, b.request.id).keep_finding, search(soon, b.request.id)], [1, undefined]);
  const on = { ...soon.env, ASK_EXTEND: "on" };
  await tick(on);
  assert.equal(search(soon, b.request.id), "finding");
  const w = world({ ASK_EXTEND: "on" }), c = await miss(w, { input: LINK, want_score: 20 });
  await change(w.env, c.request.id, "find_more");
  assert.equal(search(w, c.request.id), "finding", "asked for, whatever the grade");
  await change(w.env, c.request.id, "find_more");
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_extend")[0].n, 1);
});

test("CH-10: the grade taken back", async () => {
  const w = world({ ASK_EXTEND: "on" }), a = await miss(w, { input: LINK, want_score: 60, keep_finding: "1" }), b = await miss(w, { input: LINK, want_score: 85, grade_why: "More" }, { now: NOW + HOUR });
  await tick(w.env);
  const labels = [fileGrade(w, a.request.id), fileGrade(w, b.request.id)], draft = rule(w, a.request.id, "raise"), kept = rule(w, a.request.id, "raise", "on");
  await change(w.env, b.request.id, "remove_grade");
  assert.deepEqual([removals(w).map((r) => r.feedback_id), [a, b].map((x) => req(w, x.request.id).want_score), req(w, b.request.id).grade_why, ruleState(w, draft), ruleState(w, kept), search(w, a.request.id)], [labels, [null, null], null, "withdrawn", "on", "finding"]);
  const n = events(w, b.request.id).length;
  await change(w.env, b.request.id, "remove_grade");
  assert.equal(events(w, b.request.id).length, n);
});

test("CH-11: rules follow the two grades", async () => {
  for (const [mine, zeniths, want] of [[85, 75, "raise"], [97, 72, "raise"], [80, 75, null], [75, 75, null], [70, 75, null], [65, 75, "lower"], [50, 75, "lower"], [50, null, null], [null, 75, null], [0, 75, "lower"]]) assert.equal(ruleDirection(mine, zeniths), want, `${mine} ${zeniths}`);
  // 85, a draft and a kept rule, then 40 on an article Zenith grades 72.
  const { w, a } = await matched(), id = a.request.id, draft = rule(w, id, "raise"), kept = rule(w, id, "raise", "on");
  await change(w.env, id, "edit", { want_score: 74 });
  assert.deepEqual([ruleState(w, draft), ruleState(w, kept)], ["withdrawn", "on"], "the grades agree: nothing to suggest, and what is on stays");
  await change(w.env, id, "edit", { want_score: 40 });
  assert.equal(ruleState(w, kept), "off");
  assert.deepEqual(events(w, id).filter((e) => e.startsWith("rule")), ["rule_withdrawn", "rule_off"]);
  // Zenith's own grade moves next to the analyst's after a pasted text.
  const v = world(), b = await miss(v, { input: LINK, want_score: 85 }, { net: web({ [LINK]: page({ og: TITLE }) }) });
  v.grade("aux", b.item.item_id, 50);
  await settleAsk(v.env, NOW);
  const d = rule(v, b.request.id, "raise");
  await change(v.env, b.request.id, "add_to", { text: TEXT });
  await settleAsk(v.env, NOW);
  assert.equal(ruleState(v, d), "draft");
  v.grade("aux", b.item.item_id, 80);
  await settleAsk(v.env, NOW);
  assert.equal(ruleState(v, d), "withdrawn");
});

test("CH-12: what the route refuses", async () => {
  const w = world(), a = await miss(w, { input: LINK });
  for (const [id, what, status] of [[999, "cancel", 404], ["1e1", "cancel", 404], [undefined, "cancel", 404], [a.request.id, "nope", 400], [a.request.id, "constructor", 400], [a.request.id, undefined, 400]]) assert.equal((await change(w.env, id, what)).status, status, `${id} ${what}`);
  const list = await send(w.env, { kind: "list", input: "A made-up company" });
  assert.equal((await change(w.env, list.request.id, "cancel")).status, 409);
  w.env.DB.db.prepare("UPDATE ask_requests SET universe_id = 'u2' WHERE id = ?").run(a.request.id);
  assert.equal((await change(w.env, a.request.id, "cancel")).status, 404, "another analyst's");
});

test("CH-13: graded again as about a covered company", async () => {
  // An added article moves; one that Zenith collected is only done.
  const w = world(), a = await miss(w, { input: LINK });
  w.grade("aux", a.item.item_id, 44);
  await settleAsk(w.env, NOW);
  await change(w.env, a.request.id, "add_to", { text: TEXT });
  w.grade("aux", a.item.item_id, 44, { as: "covered", covered: "TST" });
  assert.equal((await settleAsk(w.env, NOW)).moved, 1);
  assert.deepEqual(w.rows("SELECT ticker, state FROM items"), [{ ticker: "TST", state: "pending" }]);
  const v = world(), id = v.aux(LINK, TITLE);
  v.grade("aux", id, 44);
  const b = await miss(v, { input: LINK });
  await change(v.env, b.request.id, "add_to", { text: TEXT });
  v.grade("aux", id, 44, { as: "covered", covered: "TST" });
  const out = await settleAsk(v.env, NOW);
  assert.deepEqual([out.moved, out.done, v.rows("SELECT id FROM items")], [0, 1, []]);
});

test("CH-14: not the same article, and its page cannot be read", async () => {
  const U = "https://paper.example.com/story?id=7", MINE = `${U}&part=9`, net = web({ [MINE]: 403 });
  for (const waiting of [false, true]) {
    const w = world(), nm = w.news(U, OTHER_TITLE); w.cursors(waiting ? nm - 1 : nm);
    const store = () => { const id = w.cov(U, OTHER_TITLE, { nm }); w.grade("coverage", id, 60); return id; };
    let id = waiting ? null : store();
    const a = await miss(w, { input: MINE, want_score: 90 }, { net });
    if (waiting) { id = store(); assert.equal((await tick(w.env, { net })).found, 1); }
    assert.deepEqual([req(w, a.request.id).item_id, req(w, a.request.id).title], [id, null], "it keeps no headline of the other one");
    const b = await change(w.env, a.request.id, "not_same", {}, { net });
    assert.deepEqual([b.request.read_state, b.item, w.rows("SELECT id FROM aux_items"), w.rows("SELECT id FROM items")], ["needs_text", undefined, [], [{ id }]]);
    const c = await change(w.env, a.request.id, "add_to", { title: TITLE }, { net });
    assert.deepEqual([c.outcome, row(w, c.item).title, row(w, c.item).url], ["added", TITLE, MINE]);
  }
  // A headline that was typed stays.
  const w = world(), id = w.cov(U, OTHER_TITLE); w.grade("coverage", id, 60);
  const a = await miss(w, { input: `${TITLE} ${MINE}` }, { net }), b = await change(w.env, a.request.id, "not_same", {}, { net });
  assert.deepEqual([a.item.item_id, b.outcome, row(w, b.item).title], [id, "added", TITLE]);
});

test("CH-15: the same text again", async () => {
  // Kept while sent texts were not read, and sent again once they are.
  const w = world({ ASK_TEXT: "off" }), id = w.cov(LINK, TITLE); w.grade("coverage", id, 60);
  const a = await miss(w, { input: `${TEXT}\n${LINK}` }), n = () => events(w, a.request.id).length, before = n();
  await change(w.env, a.request.id, "add_to", { text: TEXT });
  assert.deepEqual([n(), row(w, a.item).excerpt], [before, null], "off: nothing to do with it");
  const on = { ...w.env, ASK_TEXT: "on" };
  const b = await change(on, a.request.id, "add_to", { text: TEXT });
  assert.deepEqual([b.item.state, /Pasted words/.test(row(w, a.item).excerpt), req(w, a.request.id).text_origin], ["pending", true, "pasted"]);
  const after = n();
  await change(on, a.request.id, "add_to", { text: TEXT });
  assert.equal(n(), after, "and once");
});

test("CH-16: not the same article, and what was sent goes along", async () => {
  const WIRE = "https://wire.example.com/a", net = web({ [LINK]: 403, [WIRE]: 403 }), claim = (w, until) => w.env.DB.db.prepare("UPDATE items SET state = 'claimed', claim_id = 'syn', claimed_until = ?").run(new Date(until).toISOString());
  const first = (w, id) => { const { state, grade_id, excerpt, excerpt_status, excerpt_at, headline, headline_tag, url, title } = row(w, { pipeline: "coverage", item_id: id }); return { state, grade_id, excerpt, excerpt_status, excerpt_at, headline, headline_tag, url, title }; };
  // Another article with the same headline, of which Zenith has the headline or a teaser. The text or the PDF went on to it.
  const start = async (body = { input: `${TEXT}\n${LINK}` }, { grade = 60, teaser = null } = {}) => {
    const w = world(), id = w.cov(WIRE, TITLE);
    w.env.DB.db.prepare("UPDATE items SET headline = 'Port orders cranes', headline_tag = 'ORDER', excerpt = ?1, excerpt_status = ?2").run(teaser, teaser && "feed_summary");
    if (grade !== null) w.grade("coverage", id, grade);
    const was = first(w, id), a = await miss(w, { ...body, want_score: 90 }, { net });
    assert.deepEqual([a.item.item_id, a.item.state, /made-up/.test(first(w, id).excerpt) && first(w, id).excerpt !== teaser], [id, "pending", true]);
    return { w, id, was, r: a.request.id, no: () => change(w.env, a.request.id, "not_same", {}, { net }) };
  };
  for (const [body, o] of [[undefined, {}], [undefined, { teaser: "A short made-up teaser." }], [undefined, { grade: null }], [{ input: LINK, title: TITLE, pdf: file(simplePdf([LINES])) }, {}]]) {
    const { w, id, was, r, no } = await start(body, o), b = await no();
    assert.deepEqual([b.status, b.outcome, first(w, id)], [200, "added", was], "the first article is as it was, with its grade and no new grading");
    assert.notEqual(b.item.item_id, b.item.pipeline === "coverage" ? id : null);
    assert.match(row(w, b.item).excerpt, body ? /synthetic figure number/ : /Pasted words/);
    assert.deepEqual([row(w, b.item).url, row(w, b.item).state, req(w, r).brought_json], [LINK, "pending", null]);
    assert.equal((await no()).status, 200);
    assert.deepEqual(first(w, id), was);
  }
  // Graded with the wrong text meanwhile: without it, it is graded again. The newest grade stays its grade until then.
  const g = await start(), wrong = g.w.grade("coverage", g.id, 88);
  await settleAsk(g.w.env, NOW);
  assert.equal((await g.no()).status, 200);
  assert.deepEqual(first(g.w, g.id), { ...g.was, state: "pending", grade_id: wrong });
  // While Claude grades it nothing changes; afterwards it works.
  const c = await start(); claim(c.w, NOW + 20 * 60_000);
  const held = first(c.w, c.id), no = await c.no();
  assert.deepEqual([no.status, first(c.w, c.id), req(c.w, c.r).item_id], [409, held, c.id]);
  claim(c.w, NOW - 60_000);
  assert.deepEqual([(await c.no()).status, first(c.w, c.id)], [200, c.was]);
  // Someone else's newer text stands there: it stays.
  const n = await start(), other = await miss(n.w, { input: `${TITLE} ${WIRE}` }, { net });
  await change(n.w.env, other.request.id, "add_to", { text: TEXT.replaceAll("Pasted", "Newer") });
  assert.equal((await n.no()).status, 200);
  assert.match(first(n.w, n.id).excerpt, /Newer words/);
  // Another request waits for a new grade of the first article: that still comes.
  const q = await start(); q.w.env.DB.db.prepare("INSERT INTO ask_requests (kind, input, state, pipeline, item_id, created_at, updated_at) VALUES ('grade', 'x', 'queued', 'coverage', ?, 'a', 'a')").run(q.id);
  await q.no();
  assert.deepEqual(first(q.w, q.id), { ...q.was, state: "pending" });
  // Two texts sent one after the other: what stood there before the first is what comes back.
  const t = await start(); await change(t.w.env, t.r, "add_to", { text: TEXT.replaceAll("Pasted", "Better") });
  await t.no();
  assert.deepEqual(first(t.w, t.id), t.was);
  // The first article was sent by its headline alone, so the link went there too. Both go to the new one.
  const v = world(), one = await miss(v, { input: TITLE }), old = row(v, one.item), two = await miss(v, { input: `${TEXT}\n${LINK}` }, { net });
  assert.deepEqual([two.item.item_id, row(v, two.item).url], [one.item.item_id, LINK]);
  const b = await change(v.env, two.request.id, "not_same", {}, { net });
  assert.deepEqual([b.outcome, row(v, one.item), row(v, b.item).url, /Pasted words/.test(row(v, b.item).excerpt)], ["added", old, LINK, true]);
});

test("CH-17: corrected on the other list, and the company changed back", async () => {
  const NEW = "A made-up port orders fifty synthetic cranes instead", LINK2 = "https://paper.example.com/made-up-port-two", net = web({ [LINK]: 403, [LINK2]: 403 });
  const w = world(), a = await miss(w, { input: TITLE, ticker: "TST" }, { net }), id = a.request.id, set = (t) => w.env.DB.db.prepare(`UPDATE ${t} SET headline = 'Port orders cranes', headline_tag = 'ORDER'`).run();
  set("items");
  const aux = await change(w.env, id, "add_to", { ticker: "other" }, { net });
  await change(w.env, id, "add_to", { title: NEW, text: TEXT, link: LINK }, { net });
  const now = row(w, aux.item), back = await change(w.env, id, "add_to", { ticker: "TST" }, { net }), cov = row(w, back.item);
  assert.deepEqual([back.item.item_id, cov.state, cov.title, cov.url, cov.excerpt, cov.excerpt_status, cov.headline, cov.headline_tag], [a.item.item_id, "pending", NEW, LINK, now.excerpt, "ok", null, null]);
  assert.match(cov.excerpt, /Pasted words/);
  assert.equal(cov.excerpt_at, new Date(NOW).toISOString());
  // Nothing corrected: the shown headline stays. And the other way round.
  set("items"); set("aux_items");
  await change(w.env, id, "add_to", { ticker: "other" }, { net });
  await change(w.env, id, "add_to", { ticker: "TST" }, { net });
  assert.deepEqual([row(w, back.item).headline, row(w, back.item).state], ["Port orders cranes", "pending"]);
  const v = world(), b = await miss(v, { input: TITLE, ticker: "TST" }, { net }), to = (ticker) => change(v.env, b.request.id, "add_to", { ticker }, { net });
  await to("other"); await to("TST");
  v.env.DB.db.prepare("UPDATE aux_items SET headline = 'Port orders cranes', headline_tag = 'ORDER'").run();
  await change(v.env, b.request.id, "add_to", { title: NEW, link: LINK2 }, { net });
  const x = row(v, (await to("other")).item);
  assert.deepEqual([x.title, x.url, x.headline, x.headline_tag, x.state], [NEW, LINK2, null, null, "pending"]);
});

test("CH-18: not the same article, and its new grading fails", async () => {
  for (const [state, reason] of [["pending", null], ["skipped", "grading_failed"]]) for (const pipeline of ["coverage", "aux"]) {
    const w = world(), id = w[pipeline === "aux" ? "aux" : "cov"]("https://wire.example.com/a", TITLE), T = pipeline === "aux" ? "aux_items" : "items", net = web({ [LINK]: 403 });
    w.grade(pipeline, id, 72);
    const a = await miss(w, { input: `${TEXT}\n${LINK}` }, { net }), wrong = w.grade(pipeline, id, 30), at = () => row(w, { pipeline, item_id: id });
    assert.equal(a.item.item_id, id);
    await settleAsk(w.env, NOW);
    assert.equal((await change(w.env, a.request.id, "not_same", {}, { net })).status, 200);
    await settleAsk(w.env, NOW + HOUR);
    assert.equal(at().state, "pending", "it still has its tries");
    w.env.DB.db.prepare(`UPDATE ${T} SET state = ?, skip_reason = ?, attempts = 4 WHERE id = ?`).run(state, reason, id);
    // The new article's own request is closed, so nothing is open.
    w.env.DB.db.prepare("UPDATE ask_requests SET state = 'done'").run();
    await settleAsk(w.env, NOW + 2 * HOUR);
    assert.deepEqual([at().state, at().skip_reason, at().grade_id], ["graded", null, wrong]);
  }
});
