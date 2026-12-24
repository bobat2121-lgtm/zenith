// "Send" (ask-send.js askForm and askTick): one form, saved first and read afterwards. Everything here is made up.
//   SN-1  what was sent: a link, a headline, a text, and which link in a text counts
//   SN-2  a link, a text with and without a link, a very long address: what is stored, and what the grader is given
//   SN-3  a PDF: its text, a file name for a headline, and each reason it cannot be read
//   SN-4  a link to a PDF: read whole and opened once; one that is too large is refused in words
//   SN-5  a page that cannot be read, a sign-in page, a paid page, a post: what the request asks for, or the headline alone
//   SN-6  the company: named in the title or the opening, the first of several, else the publisher
//   SN-7  one form is one request; the same article from two forms is one article, and the newest grade is the one that counts
//   SN-8  Zenith has it already: the reasons and the grade are kept, nothing is added
//   SN-9  a read that stopped: the tick finishes a link and a text, asks for the text of a PDF, and gives up after three tries
//   SN-10 collected and in neither list: found by the tick, or added once both ingests have passed it
//   SN-11 the grader's "about a covered company": the article moves to its Coverage page by itself, once
//   SN-12 ASK_TEXT off: no sent text reaches the grader
//   SN-13 ASK off: 404, and the tick makes no statement
//   SN-15 ASK_TEXT off: a sent text's first line, or a PDF's name, is never the headline, whatever step comes later
//   SN-16 a text for an article read by its headline only is brought to it, once, also when the article is found later
//   SN-17 a page Zenith can read is read, whatever text was sent beside its link: with ASK_TEXT off, and a text too short to be the article
//   SN-18 a grade or a reason changed while the page is being read stays, also when the tick reads it
//   SN-19 a PDF that cannot be read beside a link: the link is read, and only when that fails too the request asks
//   SN-14 ASK_EXTEND: the wish is kept with soon, and a search is opened with on, one an article
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, tick, change, file, NOW, HOUR, DAY, ago } from "./helpers/ask.js";
import { TOKENS, request } from "./helpers/worker-env.js";
import { simplePdf } from "./helpers/pdf.js";
import { spyDb } from "./helpers/portal.js";

const { default: worker } = await import("../worker/src/index.js");
const S = await import("../worker/src/ask-send.js");
const { settleAsk } = await import("../worker/src/ask.js");
const { setOwnNamesForTest } = await import("../worker/src/own-names.js");

const MIN = 60_000;
const LINK = "https://paper.example.com/made-up-port", TITLE = "A made-up port orders forty synthetic cranes";
const WORDS = "The made-up port said it ordered forty synthetic cranes for delivery next year. ";
const OTHER = "A synthetic harbour buys made-up tugboats";
const HTML = page({ og: TITLE, published: "2026-03-18T09:30:00Z", body: `<p>${WORDS.repeat(8)}</p>` });
const TEXT = `${TITLE}\n${WORDS.repeat(6)}\n${"A spokesman gave made-up figures for the order. ".repeat(4)}`.trim();
const PDF_LINES = [TITLE, ...Array.from({ length: 14 }, (_, i) => `The made-up port gave synthetic figure number ${i + 1} for its order of cranes.`)];
const PDF = () => simplePdf([PDF_LINES]);
let form = 0;
const miss = (w, body, o = {}) => send(w.env, { kind: "miss", send_id: `form-${++form}`, ...body }, { net: web({ [LINK]: HTML }), ...o });
const req = (w, id) => w.rows("SELECT * FROM ask_requests WHERE id = ?", id)[0];
const text = (w, id) => w.rows("SELECT text, sha256, cut FROM ask_texts WHERE request_id = ?", id)[0] ?? null;
const events = (w, id) => w.rows("SELECT event FROM ask_events WHERE request_id = ? ORDER BY id", id).map((e) => e.event);
const last = (w, id, event) => JSON.parse(w.rows("SELECT detail_json FROM ask_events WHERE request_id = ? AND event = ? ORDER BY id DESC LIMIT 1", id, event)[0]?.detail_json ?? "null");
const added = (w) => w.rows("SELECT 'coverage' AS p, id, nm_rowid, url, title, excerpt, excerpt_status, state, ticker FROM items WHERE source_key = 'ask_added' UNION ALL SELECT 'aux', id, nm_rowid, url, title, excerpt, excerpt_status, state, entity_name FROM aux_items WHERE source_key = 'ask_added'");
const quiet = async (fn) => { const m = mock.method(console, "error", () => {}); try { return await fn(m); } finally { m.mock.restore(); } };
const own = async (names, fn) => { setOwnNamesForTest({ context_sets: {}, names, traps: {} }); try { return await fn(); } finally { setOwnNamesForTest(null); } };

test("SN-1: what was sent", () => {
  const U = "https://example.com/story/1", body = "A made-up sentence of the story. ".repeat(12).trim();
  for (const [input, want] of [
    [U, { link: U, headline: "", text: "" }],
    ["www.example.com/story/1", { link: "https://www.example.com/story/1", headline: "", text: "" }],
    [`${U}?q=${"a".repeat(600)}`, { link: `${U}?q=${"a".repeat(600)}`, headline: "", text: "" }],
    [`A made-up headline here ${U}`, { link: U, headline: "A made-up headline here", text: "" }],
    [`A made-up headline here\n${U}?q=${"a".repeat(400)}`, { link: `${U}?q=${"a".repeat(400)}`, headline: "A made-up headline here", text: "" }],
    [`A made-up headline here\n${body}\nSee https://ads.example.com/x for more.`, { link: null, headline: "", text: `A made-up headline here\n${body}\nSee https://ads.example.com/x for more.` }],
    [`${U}\nA made-up headline here\n${body}\nhttps://ads.example.com/x in a line\nEnd.`, { link: U, headline: "", text: `A made-up headline here\n${body}\nhttps://ads.example.com/x in a line\nEnd.` }],
    [`A made-up headline here\n${body}\n${U}`, { link: U, headline: "", text: `A made-up headline here\n${body}` }],
    ["One\nTwo\nThree", { link: null, headline: "", text: "One\nTwo\nThree" }],
  ]) assert.deepEqual(S.readSent(input), want, input.slice(0, 60));
  assert.deepEqual(S.readLink("example.com"), { site: "https://example.com" });
  assert.deepEqual(S.readLink("example.com/a"), { link: "https://example.com/a" });
  for (const v of ["the port paper", "https://10.0.0.1/a", "https://localhost/a", "ftp://example.com/a", `https://example.com/${"a".repeat(2000)}`]) assert.ok(S.readLink(v).error, v);
  assert.ok(S.isTeaser('<script>{"isAccessibleForFree": "False"}</script>', "x".repeat(5000)));
  assert.ok(S.isTeaser("", `${WORDS.repeat(4)} Subscribe to keep reading.`));
  assert.ok(!S.isTeaser('{"isAccessibleForFree": true}', WORDS.repeat(4)));
  assert.ok(!S.isTeaser("", `${WORDS.repeat(40)} Subscribe to our letter.`));
});

test("SN-2: a link and a text: what is stored and what the grader is given", async () => {
  const w = world(TOKENS);
  const net = web({ [LINK]: HTML });
  const a = await miss(w, { input: LINK, why: "Ports buy more cranes", want_score: "80", grade_why: "A new buyer" }, { net });
  assert.deepEqual([a.status, a.request.kind, a.request.state, a.request.read_state, a.outcome], [200, "miss", "queued", "ok", "added"]);
  assert.equal(net.calls.length, 1, "the page is opened once");
  const r = req(w, a.request.id);
  assert.deepEqual([r.input, r.title, r.text_origin, r.why, r.want_score, r.grade_why, r.keep_finding, r.read_tries], [LINK, TITLE, "page", "Ports buy more cranes", 80, "A new buyer", 0, 1]);
  assert.ok(r.words_read > 90 && r.words_read < 130, String(r.words_read));
  assert.equal(text(w, r.id), null, "only a sent text is kept here");
  assert.deepEqual(events(w, r.id), ["asked", "added"]);

  // A text with three links inside, and no link of its own.
  const inside = `${TEXT}\nRead https://ads.example.com/1 and https://ads.example.com/2\nor https://ads.example.com/3 today`;
  const w2 = world(TOKENS), t = await miss(w2, { input: inside });
  const [row] = added(w2), r2 = req(w2, t.request.id);
  assert.deepEqual([row.url, row.title, row.excerpt_status, r2.url, r2.input, r2.text_origin], [`zenith://request/${r2.id}`, TITLE, "ok", null, TITLE, "pasted"]);
  assert.match(row.excerpt, /forty synthetic cranes/);
  assert.match(r2.url_key, /^t:[0-9a-f]{16}$/);
  assert.equal(text(w2, r2.id).text, inside);
  const claim = await request(worker, w2.env, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 5 } });
  assert.deepEqual(claim.body.items.map((i) => [i.title, /forty synthetic cranes/.test(i.excerpt)]), [[TITLE, true]]);

  // With the website's name, and with a link alone on its last line.
  const w3 = world(), s = await miss(w3, { input: TEXT, link: "paper.example.com" });
  assert.deepEqual([added(w3)[0].ticker, added(w3)[0].url, req(w3, s.request.id).url], ["paper.example.com", `zenith://request/${s.request.id}`, "https://paper.example.com"]);
  const w4 = world(), l = await miss(w4, { input: `${TEXT}\n${LINK}` }, { net: web({ [LINK]: 403 }) });
  assert.deepEqual([added(w4)[0].url, added(w4)[0].excerpt_status, req(w4, l.request.id).text_origin], [LINK, "ok", "pasted"]);
  // A text over 60,000 characters is kept up to there, and says so.
  const w5 = world(), long = `${TITLE}\n${WORDS.repeat(1000)}`, b = await miss(w5, { input: long });
  assert.deepEqual([text(w5, b.request.id).text.length, text(w5, b.request.id).cut], [60_000, 1]);
  // Refused before anything is stored.
  const w6 = world();
  for (const [body, status, error] of [[{}, 400, /paste a link/], [{ input: "Two words" }, 400, /three words or more/], [{ input: "https://10.0.0.1/a" }, 400, /not a public web address/], [{ input: LINK, why: "x".repeat(481) }, 400, /the reason is over 480/],
    [{ input: LINK, grade_why: "x".repeat(481) }, 400, /reason for the grade is over 480/], [{ input: TEXT, pdf: file(PDF()) }, 400, /not both/], [{ input: LINK, want_score: "101" }, 400, /1 to 100/], [{ input: "x".repeat(200_001) }, 400, /over 200,000/]]) {
    const no = await miss(w6, body);
    assert.equal(no.status, status);
    assert.match(no.error, error);
  }
  assert.equal(w6.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, 0);
  // No reason and no grade is fine.
  assert.deepEqual([r2.why, r2.want_score, r2.grade_why], [null, null, null]);
});

test("SN-3: a PDF", async () => {
  const w = world(), a = await miss(w, { pdf: file(PDF(), "order.pdf"), why: "Ports" });
  const r = req(w, a.request.id), [row] = added(w);
  assert.deepEqual([a.request.read_state, row.title, row.excerpt_status, r.text_origin, r.input], ["ok", TITLE, "ok", "pdf", "order.pdf"]);
  assert.match(r.url_key, /^f:[0-9a-f]{16}$/);
  assert.match(text(w, r.id).text, /synthetic figure number 14/);
  assert.match(text(w, r.id).sha256, /^[0-9a-f]{64}$/);
  // A PDF beside its link keeps the link.
  const w2 = world();
  await miss(w2, { input: LINK, pdf: file(PDF()) }, { net: web({ [LINK]: 402 }) });
  assert.deepEqual([added(w2)[0].url, added(w2)[0].excerpt_status], [LINK, "ok"]);
  // Not read: the request stays open and says why; no page calls it a picture.
  const locked = simplePdf([PDF_LINES], { trailerExtra: "/Encrypt 90 0 R", extraObjects: [{ num: 90, dict: "<< /Filter /Standard /V 1 /R 2 /O (x) /U (y) /P -4 >>" }] });
  for (const [bytes, why] of [[locked, "pdf_locked"], [simplePdf([["One line only"]]), "pdf_no_text"], [new TextEncoder().encode("not a file of that kind"), "pdf_not"]]) {
    const v = world(), p = await miss(v, { pdf: file(bytes), why: "Kept", want_score: 70 });
    assert.deepEqual([p.status, p.request.read_state, last(v, p.request.id, "read_text").why], [200, "needs_text", why]);
    assert.deepEqual([req(v, p.request.id).why, req(v, p.request.id).want_score, text(v, p.request.id), added(v)], ["Kept", 70, null, []], why);
    const { askView } = await import("../worker/src/portal-ask.js"), { askPage } = await import("../worker/src/ask.js");
    const shown = await askView({ env: v.env, auth: { ok: true }, now: NOW, url: new URL(`https://zenith.example.com/p/ask?r=${p.request.id}`), tickers: [], ask: { page: (o) => askPage(v.env, o) } });
    assert.match(String(shown.body), { pdf_locked: /This PDF is locked\./, pdf_no_text: /could not read the text in this PDF\./, pdf_not: /This file is not a PDF\./ }[why]);
    assert.doesNotMatch(String(shown.body), /picture/i);
  }
  // Two at once are read one after the other, and both are stored.
  const w3 = world(), other = simplePdf([["Another made-up title about boats", ...PDF_LINES.slice(1)]]);
  const two = await Promise.all([miss(w3, { pdf: file(PDF()) }), miss(w3, { pdf: file(other) })]);
  assert.deepEqual(two.map((x) => x.request.read_state), ["ok", "ok"]);
  assert.equal(added(w3).length, 2);
});

test("SN-4: a link to a PDF", async () => {
  const U = "https://files.example.com/deck.pdf";
  const answers = (bytes) => { const calls = []; return { calls, fetchImpl: async (u) => { calls.push(u); return new Response(bytes, { headers: { "content-type": "application/pdf" } }); } }; };
  // Its fonts stand at the end, behind 3 MB of something else.
  const fat = simplePdf([PDF_LINES]), filler = simplePdf([PDF_LINES], { extraObjects: [{ num: 80, dict: "<< >>", stream: "x".repeat(3 * 1024 * 1024) }] });
  assert.ok(filler.length > 3 * 1024 * 1024 && fat.length < 10_000);
  const w = world(), net = answers(filler), a = await miss(w, { input: U }, { net });
  assert.deepEqual([a.request.read_state, added(w)[0].title, added(w)[0].url, added(w)[0].excerpt_status, req(w, a.request.id).text_origin, net.calls.length], ["ok", TITLE, U, "ok", "pdf", 1]);
  const big = new Uint8Array(11 * 1024 * 1024); big.set(PDF());
  const w2 = world(), b = await miss(w2, { input: U }, { net: answers(big) });
  assert.deepEqual([b.request.read_state, last(w2, b.request.id, "read_text").why, added(w2)], ["needs_text", "pdf_large", []]);
});

test("SN-5: a page that cannot be read", async () => {
  // 403: the request asks. A headline then adds it, graded on the headline alone; a text later is read and graded again.
  for (const status of [401, 402, 403]) {
    const w = world(), net = web({ [LINK]: status }), a = await miss(w, { input: LINK }, { net });
    assert.deepEqual([a.status, a.request.read_state, a.outcome, last(w, a.request.id, "read_text"), added(w)], [200, "needs_text", null, { state: "needs_text", why: "no_access" }, []], String(status));
    const b = await change(w.env, a.request.id, "add_to", { title: TITLE }, { net });
    assert.deepEqual([b.request.read_state, b.outcome, req(w, a.request.id).text_origin], ["ok", "added", "headline"]);
    w.grade("aux", b.item.item_id, 44);
    const c = await change(w.env, a.request.id, "add_to", { text: TEXT }, { net });
    assert.deepEqual([c.item.state, c.item.score, req(w, a.request.id).text_origin, req(w, a.request.id).kind], ["pending", 44, "pasted", "miss"], "it keeps its grade meanwhile");
    assert.match(added(w)[0].excerpt, /forty synthetic cranes/);
    w.grade("aux", b.item.item_id, 81);
    assert.equal((await settleAsk(w.env, NOW)).done, 1);
    assert.equal(added(w).length, 1);
  }
  // A sign-in page that answers 200.
  const wall = page({ title: "Sign in to your account to continue", body: `<p>${"Enter your made-up address to go on. ".repeat(12)}</p>` });
  const w = world(), a = await miss(w, { input: LINK }, { net: web({ [LINK]: wall }) });
  assert.deepEqual([a.request.read_state, last(w, a.request.id, "read_text").why], ["needs_text", "no_access"]);
  // A paid story: its headline is graded, its first lines are not taken for the article.
  for (const body of [`<script type="application/ld+json">{"isAccessibleForFree":false}</script><p>${WORDS.repeat(8)}</p>`, `<p>${WORDS.repeat(4)}</p><p>Subscribe to read the rest.</p>`, "<p>Too short.</p>"]) {
    const v = world(), p = await miss(v, { input: LINK }, { net: web({ [LINK]: page({ og: TITLE, body }) }) });
    assert.deepEqual([p.request.read_state, added(v)[0].title, added(v)[0].excerpt, req(v, p.request.id).text_origin], ["ok", TITLE, null, "headline"], body.slice(0, 40));
  }
  // A post: the link behind it, on the same request. The post itself is not opened.
  for (const host of ["x.com", "twitter.com", "mobile.twitter.com"]) {
    const v = world(), net = web({ [LINK]: HTML }), p = await miss(v, { input: `https://${host}/someone/status/12345` }, { net });
    assert.deepEqual([p.request.read_state, last(v, p.request.id, "read_text").why, net.calls], ["needs_text", "x_post", []], host);
    const q = await change(v.env, p.request.id, "add_to", { link: LINK }, { net });
    assert.deepEqual([q.request.id, q.outcome, added(v)[0].url, added(v)[0].title], [p.request.id, "added", LINK, TITLE]);
  }
  // An article over 21 days old is added with its own date.
  const old = world();
  await miss(old, { input: LINK }, { net: web({ [LINK]: page({ og: TITLE, published: new Date(NOW - 60 * DAY).toISOString(), body: `<p>${WORDS.repeat(8)}</p>` }) }) });
  assert.equal(old.rows("SELECT published FROM aux_items")[0].published, new Date(NOW - 60 * DAY).toISOString());
});

test("SN-6: the company is never asked", async () => {
  await own({ TST: [{ phrase: "Testco", case: "exact" }], TSU: [{ phrase: "Synent", case: "exact" }] }, async () => {
    for (const [title, opening, want] of [["Synent and Testco sign a made-up deal", WORDS, ["coverage", "TSU"]], [TITLE, `The buyer is Testco. ${WORDS}`, ["coverage", "TST"]], [TITLE, `${WORDS.repeat(20)} Testco came last.`, ["aux", "The Made-up Paper"]]]) {
      const w = world(), html = page({ og: title, body: `<p>${opening} ${WORDS.repeat(6)}</p>` }).replace("<title>", '<meta property="og:site_name" content="The Made-up Paper"><title>');
      await miss(w, { input: LINK }, { net: web({ [LINK]: html }) });
      assert.deepEqual([added(w)[0].p, added(w)[0].ticker], want, title);
    }
    const w = world();
    await miss(w, { input: LINK }, { net: web({ [LINK]: page({ og: TITLE, body: `<p>${WORDS.repeat(8)}</p>` }) }) });
    assert.equal(added(w)[0].ticker, "paper.example.com", "the site when it does not name itself");
  });
});

test("SN-7: one form is one request, and one article is one article", async () => {
  const w = world(), net = web({ [LINK]: HTML }), body = { kind: "miss", send_id: "one", input: LINK, want_score: 60 };
  // Either of the two may be the one that is stored first; the other answers while that one is still being read.
  const [a, b] = (await Promise.all([send(w.env, { ...body }, { net }), send(w.env, { ...body }, { net })])).sort((x, y) => (y.item ? 1 : 0) - (x.item ? 1 : 0));
  const c = await send(w.env, { ...body }, { net, now: NOW + 3000 });
  assert.deepEqual([b.request.id, c.request.id], [a.request.id, a.request.id]);
  assert.deepEqual([w.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, events(w, a.request.id), net.calls.length, added(w).length], [1, ["asked", "added"], 1, 1]);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM audit_log")[0].n, 1);
  // The same form with something changed is another request, about the same article.
  const d = await send(w.env, { ...body, want_score: 85 }, { net, now: NOW + 5000 });
  assert.notEqual(d.request.id, a.request.id);
  assert.deepEqual([d.item.item_id, added(w).length], [a.item.item_id, 1]);
  const e = await send(w.env, { ...body, input: "https://paper.example.com/another-one" }, { net: web({ "https://paper.example.com/another-one": page({ og: "Another made-up headline about boats" }) }) });
  assert.notEqual(e.item.item_id, a.item.item_id);
  // A text and a PDF, each from two fresh forms.
  for (const make of [() => ({ input: TEXT }), () => ({ pdf: file(PDF()) })]) {
    const v = world(), one = await miss(v, { ...make(), want_score: 60 }), two = await miss(v, { ...make(), want_score: 85 }, { now: NOW + HOUR });
    assert.notEqual(one.request.id, two.request.id);
    assert.deepEqual([added(v).length, two.item.item_id, two.outcome], [1, one.item.item_id, "waiting"]);
    const { gradeInForce } = await import("../worker/src/ask-article.js");
    assert.equal(await gradeInForce(v.env.DB, one.item), 85);
  }
  // Two forms with one text at the same moment.
  const z = world();
  const both = await Promise.all([miss(z, { input: TEXT }), miss(z, { input: TEXT })]);
  assert.ok(both.every((x) => x.request.read_state === "ok"));
});

test("SN-8: Zenith has it already", async () => {
  const w = world(), id = w.cov("https://wire.example.com/a", TITLE); w.grade("coverage", id, 72);
  const a = await miss(w, { input: `${TITLE} https://other.example.com/copy`, why: "Kept", grade_why: "Kept too", want_score: 85 });
  const r = req(w, a.request.id);
  assert.deepEqual([a.outcome, a.item.item_id, r.kind, r.state, r.why, r.grade_why, r.want_score, last(w, r.id, "asked").by], ["graded", id, "find", "answered", "Kept", "Kept too", 85, "title"]);
  assert.deepEqual(added(w), [], "a headline Zenith has is no second copy until the button is tapped");
  // Left out: it is added, as before.
  w.aux("https://wire.example.com/left", "A made-up story that was left out", { state: "skipped", reason: "stale_on_arrival" });
  const b = await miss(w, { input: "https://wire.example.com/left" }, { net: web({ "https://wire.example.com/left": page({ og: "A made-up story that was left out" }) }) });
  assert.deepEqual([b.outcome, added(w).length], ["added", 1]);
});

test("SN-9: a read that stopped", async () => {
  // The Worker ends after the save: nothing but the saved row is there.
  const stop = async (w, body) => {
    const { DB } = w.env;
    let saved = false;
    const env = { ...w.env, DB: { prepare: (s) => { if (saved && /FROM ask_requests r LEFT JOIN items/.test(s)) throw new Error("stopped"); return DB.prepare(s); }, batch: async (l) => { const r = await DB.batch(l); saved = true; return r; } } };
    await quiet(() => assert.rejects(send(env, { kind: "miss", send_id: `form-${++form}`, ...body })));
    return w.rows("SELECT id FROM ask_requests ORDER BY id DESC LIMIT 1")[0].id;
  };
  for (const [body, origin] of [[{ input: LINK, want_score: 66 }, "page"], [{ input: TEXT, want_score: 66 }, "pasted"]]) {
    const w = world(), id = await stop(w, body), net = web({ [LINK]: HTML });
    assert.deepEqual([req(w, id).read_state, req(w, id).read_tries, req(w, id).want_score, events(w, id)], ["reading", 1, 66, []]);
    assert.deepEqual(await tick(w.env, { net, now: NOW + MIN }), { read: 0, found: 0 }, "not before two minutes");
    assert.deepEqual(await tick(w.env, { net, now: NOW + 3 * MIN }), { read: 1, found: 0 });
    assert.deepEqual([req(w, id).read_state, req(w, id).read_tries, req(w, id).text_origin, req(w, id).want_score, events(w, id)], ["ok", 2, origin, 66, ["asked", "added"]]);
    assert.deepEqual(await tick(w.env, { net, now: NOW + 6 * MIN }), { read: 0, found: 0 });
  }
  const w = world(), id = await stop(w, { pdf: file(PDF()), why: "Kept" });
  await tick(w.env, { now: NOW + 3 * MIN });
  assert.deepEqual([req(w, id).read_state, last(w, id, "read_text").why, req(w, id).why, text(w, id)], ["needs_text", "pdf_stopped", "Kept", null]);
  // A look-up that fails three times ends at the two boxes.
  const v = world(), broken = { ...v.env, NEWS: { prepare() { throw new Error("down"); }, batch() { throw new Error("down"); } } };
  await quiet(async () => {
    const a = await send(broken, { kind: "miss", input: LINK });
    assert.deepEqual([a.status, a.request.read_state], [200, "reading"]);
    for (const [n, want] of [[1, "reading"], [2, "reading"], [3, "needs_text"]]) {
      await tick(broken, { now: NOW + n * 3 * MIN });
      assert.equal(req(v, a.request.id).read_state, want, String(n));
    }
    assert.equal(last(v, a.request.id, "read_text").why, "could_not_read");
  });
  // A cancelled one is left alone.
  const c = world(), cid = await stop(c, { input: LINK });
  assert.equal((await change(c.env, cid, "cancel")).status, 200);
  assert.deepEqual(await tick(c.env, { now: NOW + 5 * MIN }), { read: 0, found: 0 });
});

test("SN-10: collected, and in neither list yet", async () => {
  const U = "https://wire.example.com/just-in", net = web({ [U]: page({ og: TITLE }) });
  const w = world(), nm = w.news(U, TITLE); w.cursors(nm - 1);
  const a = await miss(w, { input: U, want_score: 70 }, { net });
  assert.deepEqual([a.outcome, a.item, a.request.read_state], ["waiting", undefined, "ok"]);
  assert.deepEqual(await tick(w.env, { net }), { read: 0, found: 0 });
  const id = w.cov(U, TITLE, { nm });
  assert.deepEqual(await tick(w.env, { net }), { read: 0, found: 1 });
  assert.deepEqual([req(w, a.request.id).pipeline, req(w, a.request.id).item_id, last(w, a.request.id, "found")], ["coverage", id, { pipeline: "coverage", item_id: id }]);
  assert.deepEqual([(await tick(w.env, { net })).found, added(w)], [0, []]);
  // Passed over by both, and left out by one: added, once.
  for (const left of [false, true]) {
    const v = world(), n = v.news(U, TITLE); v.cursors(n - 1);
    const b = await miss(v, { input: U, want_score: 70 }, { net });
    if (left) v.aux(U, TITLE, { nm: n, state: "skipped", reason: "stale_on_arrival" });
    v.cursors(n);
    await tick(v.env, { net });
    await tick(v.env, { net });
    assert.deepEqual([added(v).length, req(v, b.request.id).kind, req(v, b.request.id).state, req(v, b.request.id).want_score], [1, "miss", "queued", 70], String(left));
  }
});

test("SN-11: about a covered company: it moves by itself, once", async () => {
  const w = world(), a = await miss(w, { input: LINK, want_score: 85 }), b = await miss(w, { input: LINK, want_score: 90 }, { now: NOW + HOUR });
  w.grade("aux", a.item.item_id, 20, { as: "covered", covered: "TST" });
  const out = await settleAsk(w.env, NOW + 2 * HOUR);
  assert.deepEqual([out.moved, out.stuck], [1, 0]);
  const cov = w.rows("SELECT id, ticker, affects, role, state, url, title, excerpt_status, nm_rowid FROM items");
  assert.deepEqual(cov, [{ id: cov[0].id, ticker: "TST", affects: "TST", role: "media", state: "pending", url: LINK, title: TITLE, excerpt_status: "ok", nm_rowid: -a.request.id }]);
  for (const id of [a.request.id, b.request.id]) assert.deepEqual([req(w, id).pipeline, req(w, id).item_id, req(w, id).ticker, events(w, id).at(-1)], ["coverage", cov[0].id, "TST", "moved"]);
  assert.deepEqual([req(w, a.request.id).state, req(w, b.request.id).state], ["queued", "answered"]);
  w.grade("coverage", cov[0].id, 83);
  assert.equal((await settleAsk(w.env, NOW + 3 * HOUR)).done, 1);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM items")[0].n, 1);
  // Without a company there is nowhere to move it.
  const v = world(), c = await miss(v, { input: LINK });
  v.grade("aux", c.item.item_id, 20, { as: "covered" });
  assert.equal((await settleAsk(v.env, NOW)).stuck, 1);
});

test("SN-12: with ASK_TEXT off no sent text reaches the grader", async () => {
  for (const body of [{ input: TEXT }, { pdf: file(PDF()) }]) {
    const w = world({ ASK_TEXT: "off" }), a = await miss(w, body);
    assert.deepEqual([a.request.read_state, last(w, a.request.id, "read_text").why, added(w)], ["needs_text", "text_kept", []], "not even its first line");
    assert.match(text(w, a.request.id).text, /made-up port/);
    const b = await change(w.env, a.request.id, "add_to", { title: "A headline the analyst typed" });
    assert.deepEqual([b.outcome, added(w)[0].title, added(w)[0].excerpt, req(w, a.request.id).text_origin], ["added", "A headline the analyst typed", null, "headline"]);
  }
  // A text on an article that has a grade: kept, and the grade stands.
  const w = world({ ASK_TEXT: undefined }), id = w.cov(LINK, TITLE); w.grade("coverage", id, 61);
  const a = await miss(w, { input: LINK }), b = await change(w.env, a.request.id, "add_to", { text: TEXT });
  assert.deepEqual([b.status, b.item.state, b.item.score, w.rows("SELECT excerpt FROM items")[0].excerpt, text(w, a.request.id).text], [200, "graded", 61, null, TEXT]);
  // A page Zenith reads itself is read as always.
  const v = world({ ASK_TEXT: "off" });
  await miss(v, { input: LINK });
  assert.equal(added(v)[0].excerpt_status, "ok");
});

test("SN-13: ASK off", async () => {
  const w = world(), spy = spyDb(w.env.DB), env = { ...w.env, DB: spy, ASK: "off" };
  assert.equal((await send(env, { kind: "miss", input: LINK })).status, 404);
  assert.equal((await change(env, 1, "cancel")).status, 404);
  assert.equal(await tick(env), null);
  assert.deepEqual(spy.seen, []);
  // On, with nothing due: one batch of two reads.
  const on = { ...env, ASK: "on" };
  assert.deepEqual(await tick(on), { read: 0, found: 0 });
  assert.deepEqual(spy.seen.filter((s) => s !== "batch").length, 2);
  // A tick that fails says so and throws nothing.
  await quiet(async (m) => { assert.equal(await tick({ ASK: "on", DB: { prepare() { throw new Error("SECRETWORDS"); } } }), null); assert.doesNotMatch(JSON.stringify(m.mock.calls.map((c) => c.arguments)), /SECRETWORDS/); });
});

test("SN-14: the wish for more like it", async () => {
  const states = (w) => w.rows("SELECT request_id, state FROM ask_extend ORDER BY request_id");
  const w = world({ ASK_EXTEND: "off" });
  assert.equal(req(w, (await miss(w, { input: LINK, keep_finding: "1" })).request.id).keep_finding, 0);
  const v = world({ ASK_EXTEND: "soon" }), a = await miss(v, { input: LINK, keep_finding: "1", want_score: 80 });
  const b = await miss(v, { input: LINK, keep_finding: "on" }, { now: NOW + HOUR }), c = await miss(v, { input: TEXT.replace(TITLE, "Another made-up headline about a harbour"), keep_finding: "1", want_score: 20 });
  assert.deepEqual([req(v, a.request.id).keep_finding, req(v, b.request.id).keep_finding], [1, 1]);
  await tick(v.env);
  assert.deepEqual(states(v), []);
  // On: every saved wish is taken, one search an article, none for noise.
  const on = { ...v.env, ASK_EXTEND: "on" };
  assert.equal((await tick(on)).searches, 2);
  assert.equal((await tick(on)).searches, 0);
  assert.deepEqual(states(v), [{ request_id: b.request.id, state: "finding" }, { request_id: c.request.id, state: "low" }]);
});

test("SN-15: with ASK_TEXT off a sent text is never the headline", async () => {
  const SECRET = `SECRETLINE first private sentence of the paid text\n${"SECRETBODY goes on for a while in made-up words. ".repeat(10).trim()}`, clean = (w) => {
    assert.doesNotMatch(JSON.stringify([w.rows("SELECT * FROM items"), w.rows("SELECT * FROM aux_items")]), /SECRET/);
    assert.doesNotMatch(JSON.stringify(w.rows("SELECT title FROM ask_requests")), /SECRET/);
  };
  const off = { ASK_TEXT: "off", ASK_EXAMPLES: "off" }, U = "https://wire.example.com/just-in", net = web({ [U]: 403 });
  // Collected, in neither list, and then passed over by both: added under the headline it was collected with.
  const w = world(off), nm = w.news(U, TITLE); w.cursors(nm - 1);
  const a = await miss(w, { input: `${SECRET}\n${U}`, want_score: 70 }, { net });
  assert.deepEqual([a.outcome, req(w, a.request.id).title], ["waiting", TITLE]);
  w.cursors(nm);
  await tick(w.env, { net });
  assert.deepEqual([added(w).map((x) => [x.title, x.excerpt, x.state]), text(w, a.request.id).text], [[[TITLE, null, "pending"]], SECRET]);
  clean(w);
  // Added by its headline; a second Send with a text, and then another text on that request.
  const v = world(off), one = await miss(v, { input: `${TITLE} ${LINK}` }, { net: web({ [LINK]: 403 }) });
  v.grade("aux", one.item.item_id, 50);
  await settleAsk(v.env, NOW);
  const two = await miss(v, { input: `${SECRET}\n${LINK}` }, { net: web({ [LINK]: 403 }), now: NOW + HOUR });
  assert.equal(two.item.item_id, one.item.item_id);
  assert.equal((await change(v.env, two.request.id, "add_to", { text: `${SECRET} More.` })).status, 200);
  assert.deepEqual(added(v).map((x) => [x.title, x.excerpt, x.state]), [[TITLE, null, "graded"]]);
  clean(v);
  // A PDF that could not be read, and then its link: the file's name is not the headline either.
  const u = world(off), p = await miss(u, { pdf: file(new TextEncoder().encode("no such file"), "SECRETFILE about a paid story.pdf") });
  const q = await change(u.env, p.request.id, "add_to", { link: LINK }, { net: web({ [LINK]: 403 }) });
  assert.deepEqual([q.request.read_state, added(u)], ["needs_text", []]);
  await change(u.env, p.request.id, "add_to", { title: TITLE }, { net: web({ [LINK]: 403 }) });
  assert.deepEqual(added(u).map((x) => x.title), [TITLE]);
  clean(u);
});

test("SN-16: a text for an article that was read by its headline only", async () => {
  // Collected and graded; with its text it is graded again, once.
  for (const body of [{ input: `${TEXT}\n${LINK}` }, { input: LINK, pdf: file(PDF()) }]) {
    const w = world(), id = w.cov(LINK, TITLE); w.grade("coverage", id, 60);
    const a = await miss(w, { ...body, want_score: 90 }), r = () => req(w, a.request.id);
    assert.deepEqual([a.item.item_id, a.item.state, a.item.score, a.request.read_state, r().state], [id, "pending", 60, "ok", "queued"]);
    assert.match(w.rows("SELECT excerpt FROM items")[0].excerpt, /made-up port/);
    assert.deepEqual(events(w, a.request.id), ["asked", "grade_again"]);
    w.grade("coverage", id, 75);
    await settleAsk(w.env, NOW);
    const b = await miss(w, { ...body, want_score: 91 }, { now: NOW + HOUR });
    assert.deepEqual([b.item.state, r().state, added(w)], ["graded", "done", []], "it has its text now");
  }
  // Added by its headline by an earlier request.
  const v = world(), one = await miss(v, { input: `${TITLE} ${LINK}` }, { net: web({ [LINK]: 403 }) });
  v.grade("aux", one.item.item_id, 50);
  await settleAsk(v.env, NOW);
  const two = await miss(v, { input: `${TEXT}\n${LINK}` }, { net: web({ [LINK]: 403 }), now: NOW + HOUR });
  assert.deepEqual([two.item.item_id, added(v).length, added(v)[0].state, added(v)[0].excerpt_status, added(v)[0].title], [one.item.item_id, 1, "pending", "ok", TITLE]);
  // In neither list when it was sent: its text follows when the tick finds it.
  const U = "https://wire.example.com/just-in", net = web({ [U]: 403 }), u = world(), nm = u.news(U, TITLE); u.cursors(nm - 1);
  const c = await miss(u, { input: `${TEXT}\n${U}`, want_score: 70 }, { net });
  assert.equal(c.outcome, "waiting");
  const id = u.cov(U, TITLE, { nm });
  assert.equal((await tick(u.env, { net })).found, 1);
  assert.deepEqual([req(u, c.request.id).item_id, req(u, c.request.id).read_state, /made-up port/.test(u.rows("SELECT excerpt FROM items")[0].excerpt)], [id, "ok", true]);
  assert.deepEqual(await tick(u.env, { net }), { read: 0, found: 0 });
  // While Claude grades it the text waits, and the tick brings it afterwards.
  const t = world(), tid = t.cov(LINK, TITLE);
  t.env.DB.db.prepare("UPDATE items SET state = 'claimed', claim_id = 'syn', claimed_until = ?").run(new Date(NOW + 20 * MIN).toISOString());
  const d = await miss(t, { input: `${TEXT}\n${LINK}` });
  assert.deepEqual([d.request.read_state, t.rows("SELECT excerpt FROM items")[0].excerpt], ["reading", null]);
  t.grade("coverage", tid, 50);
  assert.equal((await tick(t.env, { now: NOW + 5 * MIN })).read, 1);
  assert.deepEqual([t.rows("SELECT state, excerpt IS NOT NULL AS has FROM items"), req(t, d.request.id).read_state], [[{ state: "pending", has: 1 }], "ok"]);
  // Nearly the same address and another headline: that text is not put on it.
  const n = world(), nid = n.cov("https://paper.example.com/story?id=7", OTHER); n.grade("coverage", nid, 60);
  const e = await miss(n, { input: `${TEXT}\nhttps://paper.example.com/story?id=7&part=9` }, { net: web({}) });
  assert.deepEqual([e.item.item_id, e.item.state, last(n, e.request.id, "asked").by, n.rows("SELECT excerpt FROM items")[0].excerpt], [nid, "graded", "near", null]);
});

test("SN-17: a page Zenith can read is read, whatever was sent beside its link", async () => {
  const off = { ASK_TEXT: "off", ASK_EXAMPLES: "off" }, PAGE = `${WORDS.repeat(5)}${"Only its own page says this. ".repeat(4)}`, net = () => web({ [LINK]: page({ og: TITLE, body: `<p>${PAGE}</p>` }) });
  const clean = (w) => assert.doesNotMatch(JSON.stringify([w.rows("SELECT * FROM items"), w.rows("SELECT * FROM aux_items")]), /spokesman/, "no word of the sent text");
  // Texts off: with the text, or a PDF, beside the link the grader gets what the link alone gives.
  const w0 = world(off); await miss(w0, { input: LINK }, { net: net() });
  const alone = added(w0)[0].excerpt;
  assert.match(alone, /Only its own page says this/);
  for (const [body, o] of [[{ input: `${TEXT}\n${LINK}` }, off], [{ input: LINK, pdf: file(PDF()) }, off], [{ input: `${TITLE}\nA short made-up deck line about it\n18 March 2026\n${LINK}` }, { ASK_TEXT: "on" }]]) {
    const w = world(o), a = await miss(w, body, { net: net() }), r = req(w, a.request.id);
    assert.deepEqual([added(w).map((x) => [x.title, x.excerpt, x.excerpt_status]), r.text_origin, r.words_read], [[[TITLE, alone, "ok"]], "page", req(w0, 1).words_read]);
    clean(w);
  }
  // A text that is the article comes before its page.
  const own = world(); await miss(own, { input: `${TEXT}\n${LINK}` }, { net: net() });
  assert.match(added(own)[0].excerpt, /spokesman/);
  // The link comes later, for an article that stands on a typed headline.
  const w = world(off), a = await miss(w, { input: TEXT }), id = a.request.id;
  await change(w.env, id, "add_to", { title: TITLE });
  assert.equal(added(w)[0].excerpt, null);
  const later = net();
  await change(w.env, id, "add_to", { link: LINK }, { net: later });
  assert.deepEqual([later.calls, added(w)[0].url, added(w)[0].excerpt, req(w, id).text_origin, req(w, id).words_read], [[LINK], LINK, alone, "page", req(w0, 1).words_read]);
  clean(w);
  // One more text afterwards takes nothing away, and is not counted as read.
  await change(w.env, id, "add_to", { text: `${TEXT} More of it.` }, { net: later });
  assert.deepEqual([later.calls.length, added(w)[0].excerpt, req(w, id).text_origin, req(w, id).words_read], [1, alone, "page", req(w0, 1).words_read]);
  // Texts on: a short text on an article without its page does not keep the page from being read either.
  const v = world(), s = await miss(v, { input: TITLE });
  await change(v.env, s.request.id, "add_to", { text: "A short made-up line.", link: LINK }, { net: net() });
  assert.deepEqual([added(v)[0].excerpt, req(v, s.request.id).text_origin], [alone, "page"]);
});

test("SN-18: changed while the page is being read", async () => {
  const mine = (w, id) => { const r = req(w, id); return [r.read_state, r.kind, r.want_score, r.why, r.grade_why]; }, EDIT = { want_score: "85", why: "Ports matter", grade_why: "A new buyer" };
  // The page answers only after the analyst's edit is stored.
  const during = (w, fn) => ({ fetchImpl: async () => { await fn(w.rows("SELECT MAX(id) AS id FROM ask_requests")[0].id); return new Response(HTML, { headers: { "content-type": "text/html" } }); } });
  const w = world(), a = await miss(w, { input: LINK }, { net: during(w, async (id) => assert.equal((await change(w.env, id, "edit", EDIT)).status, 200)) });
  assert.deepEqual(mine(w, a.request.id), ["ok", "miss", 85, "Ports matter", "A new buyer"]);
  // The same when the tick reads it, and a grade that was there is not brought back.
  const v = world(), down = { ...v.env, NEWS: { prepare() { throw new Error("down"); }, batch() { throw new Error("down"); } } };
  const b = await quiet(() => send(down, { kind: "miss", input: LINK, want_score: "20", why: "First" }));
  assert.equal(b.request.read_state, "reading");
  await tick(v.env, { net: during(v, (id) => change(v.env, id, "edit", { ...EDIT, want_score: "" })), now: NOW + 3 * MIN });
  assert.deepEqual(mine(v, b.request.id), ["ok", "miss", null, "Ports matter", "A new buyer"]);
  // The page shows that Zenith has the article: the grade as it is now decides about its search.
  const u = world({ ASK_EXTEND: "on" }), id = u.cov("https://wire.example.com/a", TITLE); u.grade("coverage", id, 60);
  const one = await miss(u, { input: "https://wire.example.com/a", keep_finding: "1" });
  await tick(u.env);
  assert.equal(u.rows("SELECT state FROM ask_extend")[0].state, "finding");
  const two = await miss(u, { input: LINK }, { net: during(u, (x) => change(u.env, x, "edit", { want_score: "10" })), now: NOW + HOUR });
  assert.deepEqual([one.item.item_id, two.item.item_id, req(u, two.request.id).want_score, u.rows("SELECT state FROM ask_extend")[0].state], [id, id, 10, "low"]);
});

test("SN-19: a PDF that cannot be read, beside a link", async () => {
  const bad = (name) => file(new TextEncoder().encode("no such file"), name), { askPage } = await import("../worker/src/ask.js"), pdf = async (w, id) => (await askPage(w.env, { id, now: NOW })).current.pdf;
  for (const o of [{}, { ASK_TEXT: "off" }]) {
    // The link is read, and the file's name is no headline.
    const w = world(o), net = web({ [LINK]: HTML }), a = await miss(w, { input: LINK, pdf: bad("SECRETFILE about a paid story.pdf"), want_score: 70 }, { net }), id = a.request.id;
    assert.deepEqual([a.request.read_state, a.outcome, added(w).map((x) => [x.title, x.url, x.excerpt_status]), req(w, id).text_origin, req(w, id).want_score, text(w, id), net.calls.length], ["ok", "added", [[TITLE, LINK, "ok"]], "page", 70, null, 1]);
    assert.equal(await pdf(w, id), "pdf_not");
    // Neither can be read: it asks, and the same link is tried again.
    const v = world(o), b = await miss(v, { input: LINK, pdf: bad("SECRETFILE about a paid story.pdf") }, { net: web({ [LINK]: 403 }) });
    assert.deepEqual([b.request.read_state, last(v, b.request.id, "read_text").why, added(v), await pdf(v, b.request.id)], ["needs_text", "no_access", [], "pdf_not"]);
    const again = web({ [LINK]: HTML }), c = await change(v.env, b.request.id, "add_to", { link: LINK }, { net: again });
    assert.deepEqual([c.request.read_state, c.outcome, again.calls, added(v)[0].title, await pdf(v, b.request.id)], ["ok", "added", [LINK], TITLE, null]);
    const n = events(v, b.request.id).length;
    await change(v.env, b.request.id, "add_to", { link: LINK }, { net: again });
    assert.deepEqual([events(v, b.request.id).length, again.calls.length], [n, 1], "once it was read, the same link changes nothing");
    // A headline typed beside the link counts when the page cannot be read.
    const h = world(o); await miss(h, { input: `${TITLE} ${LINK}`, pdf: bad("b.pdf") }, { net: web({ [LINK]: 403 }) });
    assert.deepEqual(added(h).map((x) => [x.title, x.url, x.excerpt]), [[TITLE, LINK, null]]);
    // The Worker ended while it read the PDF: the tick goes on with the link.
    const t = world(o), d = await miss(t, { input: LINK, pdf: bad("c.pdf") }, { net: web({ [LINK]: 403 }) });
    await S.markPdf(t.env.DB, d.request.id).run();
    t.env.DB.db.prepare("UPDATE ask_requests SET read_state = 'reading'").run();
    await tick(t.env, { net: web({ [LINK]: HTML }), now: NOW + 5 * MIN });
    assert.deepEqual([req(t, d.request.id).read_state, added(t).map((x) => [x.title, x.excerpt_status]), await pdf(t, d.request.id)], ["ok", [[TITLE, "ok"]], "pdf_stopped"]);
    // An article in a list gets its link, although the PDF sent with it cannot be read.
    const l = world(o), e = await miss(l, { input: TITLE });
    await change(l.env, e.request.id, "add_to", { link: LINK, pdf: bad("d.pdf") }, { net: web({ [LINK]: HTML }) });
    assert.deepEqual([added(l).map((x) => [x.url, x.excerpt_status]), req(l, e.request.id).read_state], [[[LINK, "ok"]], "ok"]);
  }
});

test("SN: a copy never reads the website of the call transcripts for a sent link, directly or by a redirect, and grades what is pasted; the main Zenith reads the page", async () => {
  const call = "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", www = call.replace("//", "//www."), short = "https://short.example.com/abc", dotted = "https://short.example.com/dot", dot = call.replace(".com/", ".com./");
  const text = "Testco Robotics said on its call that a port ordered forty made-up robots. ".repeat(12);
  for (const COPY_ID of ["a00", undefined]) for (const link of [call, www, short, dotted]) {
    const { env, rows } = world({ COPY_ID, ASK_TEXT: "on" }), body = page({ title: "Testco third quarter call on made-up robots", published: ago(DAY), body: `<p>${text}</p>` });
    const net = web({ [call]: body, [short]: { to: call }, [dotted]: { to: dot }, "https://stockanalysis.com/robots.txt": 404 });
    await send(env, { kind: "miss", input: link }, { net });
    await tick(env, { net });
    const asked = net.calls.filter((u) => u.includes("stockanalysis.com")), graded = () => rows("SELECT excerpt FROM items UNION ALL SELECT excerpt FROM aux_items").some((r) => r.excerpt?.includes("forty made-up robots"));
    assert.deepEqual(asked, COPY_ID ? [] : ["https://stockanalysis.com/robots.txt", call], `${COPY_ID} ${link}`);
    if (!COPY_ID) { assert.ok(graded(), link); continue; }
    await send(env, { kind: "miss", input: `Testco third quarter call on made-up robots\n${text}\n${link}` }, { net });
    await tick(env, { net });
    assert.equal(net.calls.filter((u) => u.includes("stockanalysis.com")).length, 0);
    assert.ok(graded(), `the pasted text is what is graded: ${link}`);
  }
});

test("SN: a short link that leads to the call transcripts' website joins the article a copy already has", async () => {
  const call = "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", short = "https://short.example.com/abc", { env, rows } = world({ COPY_ID: "a00", ASK_TEXT: "on" }), net = web({ [short]: { to: call } });
  const text = `Testco third quarter call on made-up robots\n${"Testco Robotics said on its call that a port ordered forty made-up robots. ".repeat(12)}`;
  const one = await send(env, { kind: "miss", input: `${text}\n${call}` }, { net }), two = await send(env, { kind: "miss", input: short }, { net, now: NOW + HOUR });
  assert.equal(two.item?.item_id, one.item.item_id);
  assert.deepEqual([net.calls, rows("SELECT (SELECT COUNT(*) FROM items) + (SELECT COUNT(*) FROM aux_items) AS n")[0].n], [[short], 1]);
});
