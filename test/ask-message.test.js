// Add news as one message (ask-send.js readMessage and askForm): the article's link and the reason in one box. Everything is made up.
//   MS-1  which address is the article, and what is left as the reason
//   MS-2  what is stored: the message as it was sent, the reason without the address, and an event that says it was a message
//   MS-3  no word of the message is a headline or a text of the article, whatever step comes later, and the grader is given none
//   MS-4  a grade in the words is not read by the server
//   MS-5  what stands under the plus: a text, a headline, a PDF, each with and without an address in the message
//   MS-6  refusals: no article, the reason's own limit, an address that is not public; nothing is stored
//   MS-7  the same form twice is one request; a form of an older page works as before
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, change, tick, file, NOW } from "./helpers/ask.js";
import { TOKENS, request } from "./helpers/worker-env.js";
import { simplePdf } from "./helpers/pdf.js";

const { default: worker } = await import("../worker/src/index.js");
const { readMessage } = await import("../worker/src/ask-send.js");

const LINK = "https://paper.example.com/made-up-port", TITLE = "A made-up port orders forty synthetic cranes";
const WORDS = "The made-up port said it ordered forty synthetic cranes for delivery next year. ";
const HTML = page({ og: TITLE, body: `<p>${WORDS.repeat(8)}</p>` });
const TEXT = `${TITLE}\n${WORDS.repeat(6)}`.trim();
const WHY = "PRIVATEWHY a first port customer";
const rows = (w) => w.rows("SELECT input, url, title, why, want_score, read_state, text_origin FROM ask_requests ORDER BY id");
const note = (w, id = 1) => w.rows("SELECT detail_json FROM ask_events WHERE request_id = ? AND event = 'message'", id).map((e) => JSON.parse(e.detail_json));
const added = (w) => w.rows("SELECT url, title, excerpt FROM items WHERE source_key = 'ask_added' UNION ALL SELECT url, title, excerpt FROM aux_items WHERE source_key = 'ask_added'");
let n = 0;
const miss = (w, body, o = {}) => send(w.env, { kind: "miss", send_id: `m${++n}`, ...body }, { net: web({ [LINK]: HTML }), ...o });

test("MS-1: the address and the reason", () => {
  const A = "https://example.com/story/1", B = "https://example.org/other-2";
  for (const [message, link, reason] of [
    [A, A, ""],
    [`${A}\nIt matters.`, A, "It matters."],
    [`It matters. ${A}`, A, "It matters."],
    [`It matters: ${A}`, A, "It matters"],
    [`First order ${A} and it is large`, A, "First order and it is large"],
    [`First order (${A}) by a port`, A, "First order by a port"],
    [`First order <${A}>, by a port`, A, "First order, by a port"],
    [`One line.\n\n${A}\n\nAnother line.`, A, "One line.\nAnother line."],
    [`- ${A}\r\n- a first`, A, "- a first"],
    [`${A} - a first.`, A, "a first."],
    [`See ${A}. I would rate this 87.`, A, "See. I would rate this 87."],
    [`${A} is better than ${B}`, A, `is better than ${B}`],
    [`${A}\n${A}`, A, A],
    [`example.com/story-1 before ${B}`, "https://example.com/story-1", `before ${B}`],
    ["Read example.com/story now", "https://example.com/story", "Read now"],
    ["www.example.com/a", "https://www.example.com/a", ""],
    // Two names with a stroke are no address, and a website's front page is the article only when there is no other.
    [`Example.com/Testco deal ${A}`, A, "Example.com/Testco deal"],
    ["Example.com/Testco deal matters", null, "Example.com/Testco deal matters"],
    // One without http may end in a stroke or in one name, when more of a path or www says that it is one.
    ["www.example.com/news/port-orders/ A first order.", "https://www.example.com/news/port-orders/", "A first order."],
    [`www.example.com/news/port-orders/ A first, unlike ${B}`, "https://www.example.com/news/port-orders/", `A first, unlike ${B}`],
    ["example.com/news/Testco matters", "https://example.com/news/Testco", "matters"],
    ["www.example.com/Testco matters", "https://www.example.com/Testco", "matters"],
    // Two sentences without the space between them are none.
    [`Forty robots.And/or cranes ${A}`, A, "Forty robots.And/or cranes"],
    [`Forty robots.and/or cranes ${A}`, A, "Forty robots.and/or cranes"],
    [`Theirs vs.it/that ${A}`, A, "Theirs vs.it/that"],
    [`example.com/story or ${B}/x`, `${B}/x`, "example.com/story or"],
    [`See https://example.com/wiki/Crane_(machine), a first`, "https://example.com/wiki/Crane_(machine)", "See, a first"],
    [`From https://example.com, see ${B}`, B, "From https://example.com, see"],
    ["From https://example.com", "https://example.com", "From"],
    ["No address, 24/7 and and/or", null, "No address, 24/7 and and/or"],
    ["https:// and no more", null, "https:// and no more"],
    ["", null, ""], [undefined, null, ""],
  ]) assert.deepEqual([readMessage(message).link, readMessage(message).reason], [link, reason], JSON.stringify(message));
  assert.equal(readMessage(` a\r\nb ${A} `).text, `a\nb ${A}`);
  const t = Date.now();
  for (const s of ["a".repeat(3e5), "a.".repeat(1.5e5), "https://".repeat(4e4), "(".repeat(3e5), `${"- ".repeat(1e5)}${A}`, " ".repeat(3e5) + A]) readMessage(s);
  assert.ok(Date.now() - t < 5000, "a long paste is read in time");
});

test("MS-2: what is stored", async () => {
  const w = world(), M = `${WHY}, see ${LINK}\r\nI would rate this 87.`;
  const a = await miss(w, { message: M, input: "", want_score: "87" });
  assert.deepEqual(rows(w), [{ input: M.replace("\r", ""), url: LINK, title: TITLE, why: `${WHY}, see\nI would rate this 87.`, want_score: 87, read_state: "ok", text_origin: "page" }]);
  assert.deepEqual([note(w), a.outcome, added(w)[0].title], [[{}], "added", TITLE]);
  assert.doesNotMatch(JSON.stringify(w.rows("SELECT detail_json FROM ask_events")), /PRIVATEWHY/, "a sealed event never holds the words");
});

test("MS-3: the message is no headline and no text", async () => {
  // Three words and more, as a headline has; the page cannot be read.
  const shut = { net: web({ [LINK]: 403 }) }, w = world(), a = await miss(w, { message: `${WHY} ${LINK}` }, shut);
  assert.deepEqual([a.request.read_state, added(w)], ["needs_text", []]);
  await change(w.env, 1, "add_to", { pdf: file(simplePdf([["1 2 3", ...Array(14).fill("4 5 6 7 8 9 of a made-up table with synthetic figures in it")]]), "x.pdf") }, shut);
  assert.doesNotMatch(JSON.stringify(added(w)), /PRIVATEWHY/);
  // A read that stopped is finished by the tick, with the same rule.
  const v = world(), down = { ...v.env, NEWS: { prepare() { throw new Error("made-up"); }, batch() { throw new Error("made-up"); } } }, quiet = mock.method(console, "error", () => {});
  try { await miss({ env: down }, { message: `${WHY} ${LINK}` }); } finally { quiet.mock.restore(); }
  assert.equal(rows(v)[0].read_state, "reading");
  await tick(v.env, { ...shut, now: NOW + 10 * 60_000 });
  assert.deepEqual([added(v), rows(v)[0].read_state], [[], "needs_text"]);
  // What the grader is handed: the article, and nothing of the message, the grade included.
  const g = world(TOKENS); await miss(g, { message: `${WHY} ${LINK} I would rate this 87.`, want_score: "87", ticker: "TST" });
  g.env.DB.exec("UPDATE items SET ticker = 'RCAT', affects = 'RCAT'");
  const claim = JSON.stringify((await request(worker, g.env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 5, run_id: "syn-run" } })).body);
  assert.match(claim, /made-up port orders forty/);
  assert.doesNotMatch(claim, /PRIVATEWHY|rate this|want_score|\b87\b/);
  // The older "Add it" on a request that was a message: its words are no headline either.
  const o = world(); o.cov("https://wire.example.com/x", TITLE);
  await miss(o, { message: `${WHY} ${LINK}` });
  assert.equal(rows(o)[0].title, null);
  await send(o.env, { kind: "miss", request_id: 1 }, { net: web({ [LINK]: 403 }) });
  assert.doesNotMatch(JSON.stringify([added(o), rows(o).map((r) => r.title)]), /PRIVATEWHY/);
});

test("MS-4: the server takes the grade from its field alone", async () => {
  const w = world();
  await miss(w, { message: `${LINK} I would rate this 87. Grade: 87, 87/100.` });
  await miss(w, { message: `${LINK} I would rate this 87`, want_score: "40" });
  assert.deepEqual(rows(w).map((r) => r.want_score), [null, 40]);
});

test("MS-5: under the plus", async () => {
  // A text: the article's own, with the message as the reason. The address in the message is the article's.
  for (const [message, url, why] of [[WHY, null, WHY], [`${WHY} ${LINK}`, LINK, WHY], ["", null, null]]) {
    const w = world(); await miss(w, { message, input: TEXT });
    const [r] = rows(w);
    assert.deepEqual([r.url, r.why, r.text_origin, added(w)[0].title], [url, why, "pasted", TITLE], message);
    assert.deepEqual([r.input, note(w)], message ? [message, [{ text: true }]] : [TITLE, []]);
    assert.match(added(w)[0].excerpt, /forty synthetic cranes for delivery/);
  }
  // A headline: the request's title, beside an address or alone.
  for (const message of [WHY, `${WHY} ${LINK}`]) {
    const w = world(); await miss(w, { message, input: "A typed made-up headline" }, { net: web({ [LINK]: 402 }) });
    assert.deepEqual([rows(w)[0].title, added(w).map((x) => x.title), note(w)], ["A typed made-up headline", ["A typed made-up headline"], [{ beside: 24 }]], message);
    assert.equal(rows(w)[0].input, `${message}\nA typed made-up headline`);
  }
  // A page that can be read says its headline itself: a pasted first paragraph never replaces it.
  const para = "The made-up port said on Tuesday that it will take the first ten cranes in the spring.", p = world();
  await miss(p, { message: `${WHY} ${LINK}`, input: para });
  assert.deepEqual([rows(p)[0].title, added(p)[0].title, rows(p)[0].why], [TITLE, TITLE, WHY]);
  // Also when a short link leads on to it: the page is dated, as an article is. One that is not dated is no article (a removed story's list).
  const SHORT = "https://go.example.org/s/9";
  for (const [published, title] of [["2026-03-17T10:00:00Z", TITLE], ["", para]]) {
    const w = world(); await miss(w, { message: `${WHY} ${SHORT}`, input: para }, { net: web({ [SHORT]: { to: LINK }, [LINK]: page({ og: TITLE, published, body: `<p>${WORDS.repeat(8)}</p>` }) }) });
    assert.deepEqual([added(w)[0].title, rows(w)[0].text_origin], [title, title === TITLE ? "page" : "headline"], published);
  }
  // Nothing there is lost: a second link, a word or two, the link of a text. No event holds any of it.
  const OTHER = "https://other.example.org/older-story";
  for (const [input, kept, more] of [[OTHER, OTHER, {}], ["Crane deal", "Crane deal", {}], [`${TEXT}\n${OTHER}`, OTHER, { text: true }]]) {
    const w = world(); await miss(w, { message: `${WHY} ${LINK}`, input });
    assert.deepEqual([rows(w)[0].url, rows(w)[0].input, note(w), added(w)[0].title], [LINK, `${WHY} ${LINK}\n${kept}`, [{ beside: kept.length, ...more }], TITLE], input);
    assert.doesNotMatch(JSON.stringify(w.rows("SELECT detail_json FROM ask_events")), /Crane deal|older-story/);
  }
  // A link there still counts when the message has none.
  const l = world(); await miss(l, { message: WHY, input: LINK });
  assert.deepEqual([rows(l)[0].url, added(l)[0].title], [LINK, TITLE]);
  // A PDF: its name is a headline of last resort, as before; the message never is.
  const pdf = (name) => file(simplePdf([["1 2 3", ...Array(14).fill("4 5 6 7 8 9")]]), name);
  for (const message of [WHY, `${WHY} ${LINK}`]) {
    const w = world(); await miss(w, { message, pdf: pdf("A made-up order of cranes.pdf") }, { net: web({ [LINK]: 402 }) });
    assert.deepEqual([rows(w)[0].input, rows(w)[0].why, note(w)], [message, WHY, [{ file: "A made-up order of cranes.pdf" }]]);
    assert.doesNotMatch(JSON.stringify([added(w), rows(w)[0].title]), /PRIVATEWHY/);
  }
  assert.equal((await miss(world(), { message: WHY, input: TEXT, pdf: pdf("a.pdf") })).status, 400);
});

test("MS-6: refusals", async () => {
  const w = world(), t = Date.now(), NO = "add the article's link, or paste its text under +";
  for (const [body, error] of [
    [{ message: WHY }, NO], [{ message: "", input: "" }, NO], [{ message: "https://example.com" }, NO],
    [{ message: `${LINK} ${"r".repeat(481)}` }, "the reason is over 480 characters"],
    [{ message: `${WHY} https://localhost/x` }, "that link is not a public web address"],
    [{ message: `${WHY} https://${"a".repeat(10)}.example.com/${"b".repeat(2000)}` }, "this address is over 2,000 characters"],
    [{ message: { a: 1 } }, "the message must be text"],
    [{ message: `${LINK}${")".repeat(1e5)}x` }, "the reason is over 480 characters"], [{ message: `${"-".repeat(1e5)}x ${LINK}` }, "the reason is over 480 characters"],
  ]) { const a = await miss(w, body); assert.deepEqual([a.status, a.error], [400, error]); }
  assert.deepEqual([rows(w), w.rows("SELECT * FROM ask_events")], [[], []]);
  assert.ok(Date.now() - t < 5000, "one that is far too long is refused before it is read");
  // The address does not count: a long one with a full reason is taken.
  const long = `${LINK}?q=${"a".repeat(1500)}`, a = await miss(w, { message: `${long} ${"r".repeat(480)}` }, { net: web({ [long]: HTML }) });
  assert.deepEqual([a.status, rows(w)[0].why.length], [200, 480]);
});

test("MS-7: once, and older pages", async () => {
  const w = world(), body = { send_id: "same", message: `${WHY} ${LINK}` };
  for (let i = 0; i < 2; i++) await miss(w, { ...body });
  assert.deepEqual([rows(w).length, note(w).length], [1, 1]);
  await miss(w, { ...body, message: `${WHY}! ${LINK}` });
  assert.equal(rows(w).length, 2, "another message is another request");
  // The fields of a page that was open before: no message event, and input is what it was.
  const o = world(); await miss(o, { input: `A typed made-up headline ${LINK}`, why: "Ports", grade_why: "New", want_score: "70" });
  assert.deepEqual([rows(o)[0].input, rows(o)[0].why, note(o), added(o)[0].title], [`A typed made-up headline ${LINK}`, "Ports", [], TITLE]);
  const e = await miss(o, { input: "" });
  assert.equal(e.error, "paste a link or the article's text, or attach its PDF");
  // Both on one form (no page sends that): neither is lost.
  const b = world(); await miss(b, { message: `${WHY} ${LINK}`, why: "Ports" });
  assert.equal(rows(b)[0].why, `${WHY}\nPorts`);
});
