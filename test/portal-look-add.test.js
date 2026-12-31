// The newer look's Add news page, Phone alerts foot and More (worker/src/portal-look-add.js, portal-ask.js lookView). Made-up data only
// (helpers/look-site.js, example.com).
//   LA-1  the page: what needs the reader, the talk, the box, the earlier messages, each once
//   LA-2  a switch that is off leaves no control, and "Find more like this" is ticked only while it is on
//   LA-3  a refusal stands where it was typed, with everything typed
//   LA-4  the opened request: the article as a link above the words, the answer, no way out of the page that the box already is
//   LA-5  the first visit: one example and no empty list
//   LA-6  the browser's part: the link as a chip, and one whole message again before it is sent; the plus; nothing without an article
//   LA-7  what is typed by others is text
//   LA-8  Phone alerts ends with sign out and pairing, and More holds three pages
//   LA-12 the open message's card folds its talk up and unfolds it
//   LA-9  the earlier messages: Claude's grade and the reader's under their own headings, and "Pending" where there is neither
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { loadWorkerModule } from "./helpers/portal.js";
import { NOW, lookSite } from "./helpers/look-site.js";

hookJsonImports();
const { worker } = await loadWorkerModule();
const { ADD_JS, ADD_STYLE, addBox, sentMessage } = await import("../worker/src/portal-look-add.js");

const frozen = (name, fn) => test(name, async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { await fn(); } finally { mock.timers.reset(); }
});
const main = (t) => /<main[^]*<\/main>/.exec(t)[0].replace(/<style[^]*?<\/style>|<script[^]*?<\/script>/g, "");
const plain = (s) => s.replace(/<[^>]*>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
const site = (extra = {}, change = () => {}) => { const s = lookSite(worker, { LOOK: "on", ...extra }); change(s.env.DB.db, s.ids); return s; };
const needsText = (db, id) => db.prepare("UPDATE ask_requests SET state = 'answered', outcome = NULL, read_state = 'needs_text' WHERE id = ?").run(id);

frozen("LA-1: the page in its order, each earlier message once", async () => {
  const s = site({}, (db, ids) => needsText(db, ids.ask2)), t = main((await s.get("/p/ask")).text);
  const places = ['class="needs"', 'class="box"', 'class="past"', 'class="co"'].map((x) => t.indexOf(x));
  assert.ok(places.every((x) => x > 0) && places.join() === [...places].sort((a, b) => a - b).join(), places.join());
  const rows = [...t.matchAll(/<li><a href="\/p\/ask\?r=(\d+)">/g)].map((m) => Number(m[1]));
  assert.deepEqual(rows, [s.ids.ask2, s.ids.ask1], "newest first, the one that needs the reader among them");
  assert.match(t, /<span class="st me">Needs you<\/span>/);
  assert.match(t, /<b class="z z-lead">94<\/b><b>85<\/b>/);
  assert.match(plain(/<section class="needs"[^]*?<\/section>/.exec(t)[0]), /^Needs you Add what is missing: /);
  assert.ok(!t.includes('class="talk"') && !t.includes("For example"));
  // Its fields and their order are the older form's.
  assert.deepEqual([.../<form[^>]*class="box"[^]*?<\/form>/.exec(t)[0].matchAll(/ name="(\w+)"/g)].map((m) => m[1]), ["kind", "send_id", "message", "input", "pdf", "want_score"]);
  assert.doesNotMatch(t, /\sstyle="/, "the page's rule blocks it");
});

frozen("LA-2: Find more like this only while Zenith does it, and the text box says what is not read", async () => {
  const on = main((await site({ ASK_EXTEND: "on" }).get("/p/ask")).text), off = main((await site({ ASK_EXTEND: "off" }).get("/p/ask")).text), older = main((await site({ ASK_TEXT: "" }).get("/p/ask")).text);
  assert.match(on, /name="keep_finding" value="1" checked/);
  assert.ok(!off.includes("keep_finding") && !off.includes("Find more like this"));
  assert.ok(!off.includes("The owner can read"), "the owner's own Zenith has no other reader");
  assert.ok(!off.includes('class="fine"') && !off.includes("Nothing private"), "no small print in the owner's own box");
  const copy = main((await site({ ASK_EXTEND: "off", COPY_ID: "a00" }).get("/p/ask")).text);
  assert.match(copy, /<p class="fine">Published news only\. Nothing private from a company, a client or your firm\. The owner can read what you send\.<\/p>/);
  assert.match(older, /<small>[^<]+<\/small>/);
  assert.match(older, /Type its headline, or paste its text/);
  const mine = main((await site({ ASK_EXTEND: "off" }, (db) => db.prepare("UPDATE ask_requests SET kind = 'miss'").run()).get("/p/ask?r=1")).text);
  assert.ok(!mine.includes("Only this one"));
});

frozen("LA-3: refused: said in the box, with what was typed; a company's in its own form, open", async () => {
  const s = site({ ASK_EXTEND: "on" });
  const bad = await s.post("/p/api/ask", { form: { kind: "miss", send_id: "made-up", message: "https://127.0.0.1/a/b\nGood news. Rate this 60.", input: "", want_score: "60" } });
  assert.equal(bad.status, 400);
  const t = main(bad.text);
  assert.match(t, /<p class="er" role="alert">Not saved\. [^<]+<\/p>/);
  assert.match(t, />https:\/\/127\.0\.0\.1\/a\/b\nGood news\. Rate this 60\.<\/textarea>/);
  assert.match(t, /name="send_id" value="made-up"/);
  assert.match(t, /name="want_score"[^>]*value="60"/);
  assert.doesNotMatch(t, /name="keep_finding" value="1" checked/, "an unticked box stays so");
  const long = "x".repeat(20_000), list = main((await s.post("/p/api/ask", { form: { kind: "list", input: long } })).text);
  assert.match(list, /<details class="co" open>/);
  assert.ok(list.includes(`>${long}</textarea>`) && /<details class="co" open>[^]*role="alert">Not saved\. /.test(list));
  assert.match(list, /class="box" [^]*?<p class="er" role="alert"><\/p>/, "and not in the box");
});

frozen("LA-4: an opened request", async () => {
  const s = site({ ASK_EXTEND: "on" }), t = main((await s.get(`/p/ask?r=${s.ids.ask1}`)).text), talk = /<section class="talk"[^]*?<\/section>/.exec(t)[0];
  assert.match(talk, /^<section class="talk"[^>]*><p class="day">Today \d+:\d\d AM<\/p>/);
  assert.match(talk, /<a class="chip" href="https:\/\/[^"]+" target="_blank" rel="noopener noreferrer">/);
  assert.match(talk, /<span class="z-digest"><b>85<\/b> Digest<\/span>/);
  assert.match(plain(/<div class="sent"[^]*?<\/div>/.exec(talk)[0]), /First widget orders at ports/, "the words that were sent");
  assert.match(plain(talk), /Zenith 94/);
  assert.ok(!t.includes("Add another article"), "the box stands under it");
  assert.match(t, new RegExp(`<li class="here"><a href="/p/ask" aria-current="true" aria-expanded="true" data-other="/p/ask\\?r=${s.ids.ask1}">`), "its card leads to the page without it");
  assert.equal((await s.get("/p/ask?r=999")).status, 404);
  assert.match(plain(main((await s.get("/p/ask?r=999")).text)), /No such request\./);
});

frozen("LA-5: the first visit", async () => {
  const s = site({}, (db) => { db.exec("DELETE FROM ask_events"); db.exec("DELETE FROM ask_requests"); }), t = main((await s.get("/p/ask")).text);
  assert.match(t, /<div class="ask first">/);
  assert.match(plain(t), /For example E example\.com /);
  assert.ok(!t.includes('class="past"') && !t.includes('class="needs"'));
});

// The box as ADD_JS finds it: only what the script touches.
class El {
  constructor(over = {}) { Object.assign(this, { value: "", textContent: "", hidden: false, open: false, kids: [], on: {}, dataset: {}, style: { setProperty() {} }, cls: new Set(), selectionStart: 0, scrollHeight: 44, attrs: {} }, over); }
  get classList() { const c = this.cls; return { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x), toggle: (x, on) => (on ? c.add(x) : c.delete(x)) }; }
  addEventListener(t, f) { (this.on[t] ??= []).push(f); }
  fire(t, e = {}) { const ev = { target: this, preventDefault() { this.stopped = true; }, ...e }; for (const f of this.on[t] ?? []) f(ev); return ev; }
  appendChild(x) { this.kids.push(x); return x; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  cloneNode() { return new El(); }
  contains(x) { return x === this; }
  querySelector(s) { return this.parts?.[s] ?? null; }
  setSelectionRange(a) { this.selectionStart = a; }
  getBoundingClientRect() { return { top: 0, bottom: 0 }; }
  focus() {} scrollIntoView() {} click() { this.clicked = true; }
}
function box({ message = "", input = "", error = "", first = false, parts = {}, history = null } = {}) {
  const chips = new El(), words = new El({ value: message }), text = new El({ value: input }), pdf = new El({ files: [] }), er = new El({ textContent: error }), send = new El(), plus = new El({ firstElementChild: new El() });
  Object.defineProperty(chips, "textContent", { get: () => "", set() { chips.kids = []; } });
  const form = new El({ elements: { message: words, input: text, pdf, want_score: new El() }, parts: { ".chips": chips, ".er": er, ".send": send, ".plus": plus, ".gt span": new El({ textContent: "Slide it" }), "[data-do=notext]": new El() } });
  const co = new El({ parts: { "[data-do=noco]": new El({ hidden: true }), textarea: new El() }, firstElementChild: new El() }), ask = new El({ cls: new Set(first ? ["first"] : []) });
  const D = new El({ documentElement: new El({ scrollHeight: 800 }), parts: { ".box": form, ".ask": ask, ".co": co, ...parts } });
  D.createElement = (tag) => new El({ tag });
  const window = new El({ history, innerHeight: 800, pageYOffset: 0, scrollTo() {}, scrollBy() {}, matchMedia: () => new El({ matches: false }) });
  new Function("document", "window", "performance", "URL", "setTimeout", ADD_JS)(D, window, { getEntriesByType: () => [] }, URL, (f) => f());
  const said = (c) => c.kids[1].kids.map((k) => k.textContent);
  return { form, words, text, pdf, er, co, plus, window, chips: () => chips.kids.map(said), off: (i) => chips.kids[i].kids[2].fire("click"),
    type(t, how = "insertText") { words.value = t; words.selectionStart = t.length; words.fire("input", { inputType: how }); },
    press: (what) => ask.fire("click", { target: { closest: () => ({ dataset: { do: what } }) } }), send: () => form.fire("submit").stopped !== true };
}
const LINK = "https://wire.example.com/ports/first-order";

test("LA-6: a link becomes a chip and the message is whole again when it goes", () => {
  const b = box();
  b.type(LINK);
  assert.deepEqual([b.chips(), b.words.value], [[], LINK], "still being typed");
  b.type(`${LINK} `);
  assert.deepEqual([b.chips(), b.words.value], [[["wire.example.com", "first-order"]], ""]);
  b.type("First order. I would rate this 87.");
  assert.equal(b.send(), true);
  assert.equal(b.words.value, `${LINK} First order. I would rate this 87.`);
  assert.equal(b.send(), false, "a second tap sends nothing");
  // Back in the browser: the message is taken apart again.
  b.window.fire("pageshow");
  assert.deepEqual([b.chips().length, b.words.value], [1, "First order. I would rate this 87."]);
  // In the middle of a sentence, in brackets, with a full stop, and with brackets of its own.
  for (const [typed, left, sent] of [[`See ${LINK}. It matters.`, "See. It matters.", `See ${LINK}. It matters.`], [`${LINK}_(two) is new`, "is new", `${LINK}_(two) is new`]]) {
    const c = box(); c.type(typed, "insertFromPaste");
    assert.deepEqual([c.words.value, c.send() && c.words.value], [left, sent], typed);
  }
  // What the server reads another way stays where it is: a front page, and an address without http that stands first.
  for (const typed of ["https://example.com has news", `www.example.com/a/b-c and ${LINK} `]) { const c = box(); c.type(typed, "insertFromPaste"); assert.deepEqual([c.chips(), c.words.value], [[], typed]); }
  const x = box(); x.type(`${LINK} Good.`, "insertFromPaste"); x.off(0);
  assert.deepEqual([x.chips(), x.words.value, x.send(), x.er.textContent], [[], "Good.", false, "Add the article first: its link, its text or a PDF."]);
  x.type(`${LINK} Good.`, "insertFromPaste");
  assert.equal(x.er.textContent, "");
});

test("LA-6: several links, each a chip, up to five", () => {
  const A = "https://wire.example.com/a/one-1", B = "https://wire.example.com/a/two-2", b = box();
  b.type(`${A}\nAre both in?\n\n${B}\n\nA crane story.`, "insertFromPaste");
  assert.deepEqual([b.chips().map((c) => c[1]), b.words.value.replace(/\n+/g, "\n")], [["one-1", "two-2"], "Are both in?\nA crane story."]);
  assert.equal(b.send(), true);
  assert.equal(b.words.value, `${A}\nAre both in?\n\n${B}\n\nA crane story.`, "sent as it was typed");
  const c = box(); c.type(`${A} ${B} Good.`, "insertFromPaste"); c.off(0);
  assert.deepEqual([c.chips().length, c.send() && c.words.value], [1, `${B} Good.`]);
  const six = box(), all = [1, 2, 3, 4, 5, 6].map((i) => `https://wire.example.com/a/s-${i}`); six.type(`${all.join(" ")} `, "insertFromPaste");
  assert.deepEqual([six.chips().length, six.words.value.trim()], [5, all[5]]);
  assert.equal(six.send() && six.words.value.trim(), all.join(" "), "nothing is lost: the server says that it is one too many");
});

test("LA-6: a link inside a sentence stays there when there are others, as the server reads it", async () => {
  const { readMessage } = await import("../worker/src/ask-message.js");
  const A = "https://wire.example.com/a/one-1", B = "https://other.example.org/a/two-2", C = "https://third.example.net/a/three-3";
  const graded = (m) => readMessage(m).links.filter((x) => x.graded).map((x) => x.link), hint = (b) => b.form.parts[".gt span"].textContent;
  // [message, the chips, the words]. However it is typed or pasted, what is sent has the same links with the grade.
  for (const [message, chips, left] of [
    [`${A} is worth 90, much better than ${B}, which was graded too high`, ["one-1"], `is worth 90, much better than ${B}, which was graded too high`],
    [`Much better than ${B}:\n${A}`, ["one-1"], `Much better than ${B}:`],
    [`${A}\n${B}\nBoth beat ${C} by far.`, ["one-1", "two-2"], `Both beat ${C} by far.`],
    [`${A} and ${B} are both great`, ["one-1", "two-2"], "are both great"],
    [`The order ${A} beats ${B} by far`, [], `The order ${A} beats ${B} by far`],
    [`${B} was graded too high.\n${A}`, ["one-1"], `${B} was graded too high.`],
  ]) {
    const b = box(); b.type(message, "insertFromPaste");
    assert.deepEqual([b.chips().map((c) => c[1]), b.words.value.trim()], [chips, left], message);
    const total = readMessage(message).links.length;
    assert.match(hint(b), total === chips.length ? /^One grade for all 2/ : chips.length ? /^For the links? above\./ : /^A link in a sentence asks/, message);
    assert.equal(b.send(), true);
    assert.deepEqual([graded(b.words.value), readMessage(b.words.value).links.length], [graded(message), total], message);
  }
  // Typed a letter at a time, the cursor at the end: a link that was taken out of its sentence goes back once it is not the only one.
  for (const message of [`Much better than ${B} by far:\n${A}`, `The order ${A} beats ${B} by far`]) {
    const b = box();
    for (const c of message) { b.words.value += c; b.words.selectionStart = b.words.value.length; b.words.fire("input", { inputType: "insertText" }); }
    assert.equal(b.send(), true);
    assert.deepEqual(graded(b.words.value), graded(message), message);
    assert.equal(readMessage(b.words.value).reason, readMessage(message).reason, message);
  }
  // A link taken away with its chip never comes back.
  const x = box(); x.type(`Better than ${B} by far`, "insertFromPaste"); x.off(0); x.type(`${x.words.value}\n${A}`, "insertFromPaste");
  assert.deepEqual([x.chips().map((c) => c[1]), x.words.value.trim()], [["one-1"], "Better than by far"]);
});

test("LA-6: words typed after a pasted link are read with it", async () => {
  const { readMessage } = await import("../worker/src/ask-message.js");
  const A = "https://wire.example.com/a/one-1", B = "https://other.example.org/a/two-2", key = (m) => readMessage(m).links.map((x) => `${x.graded ? "+" : "-"}${x.link}`).join(" ");
  // Links are pasted at the cursor, the words typed a letter at a time.
  const put = (b, t, how) => { const w = b.words, p = w.selectionStart; w.value = w.value.slice(0, p) + t + w.value.slice(p); w.selectionStart = p + t.length; w.fire("input", { inputType: how }); };
  const drive = (parts) => { const b = box(); for (const x of parts) if (x.startsWith("http")) put(b, x, "insertFromPaste"); else for (const c of x) put(b, c, "insertText"); return b; };
  for (const [parts, chips, left] of [
    [[A, " is worth 90.\n", B, " is the one graded too high"], ["one-1"], `is worth 90.\n${B} is the one graded too high`], [[A, "\n", B, " is the one graded too high"], ["one-1"], `${B} is the one graded too high`],
    [["Worth 90: ", A, "\n", B, " was graded too high"], [], `Worth 90: ${A}\n${B} was graded too high`], [[A, "\n", B, "\nBoth matter"], ["one-1", "two-2"], "Both matter"], [["See ", A, ", it is new"], ["one-1"], "See, it is new"],
  ]) {
    const b = drive(parts), typed = parts.join("");
    assert.deepEqual([b.chips().map((c) => c[1]), b.words.value], [chips, left], typed);
    assert.equal(b.send(), true); assert.equal(b.words.value, typed, "sent as it was typed"); assert.equal(key(b.words.value), key(typed));
  }
  // Two pasted one after the other are a row; a pasted list ends its line. Words never grow onto an address.
  for (const [parts, sent] of [[[A, B, "Both matter"], `${A} ${B} Both matter`], [[`${A}\n${B}`, "Both matter"], `${A}\n${B}\nBoth matter`]]) {
    const b = drive(parts); assert.deepEqual([b.chips().length, b.words.value, b.send() && b.words.value, key(sent)], [2, "Both matter", sent, `+${A} +${B}`]);
  }
  // In the middle, and taken back: the chip stays with its sentence, and an emptied box keeps its chip.
  const m = drive(["See ", A, " it"]); m.words.selectionStart = 3; put(m, "n", "insertText");
  assert.deepEqual([m.words.value, m.words.selectionStart, m.send() && m.words.value], ["Seen it", 4, `Seen ${A} it`]);
  const e = drive([A, " beats ", B, " by far"]); e.type(""); assert.deepEqual([e.chips().map((c) => c[1]), e.words.value, e.send() && e.words.value.trim()], [["one-1"], "", A]);
  // Backspace in an empty box takes the last chip.
  const x = drive([A, "\n", B, "\n"]); x.words.fire("keydown", { key: "Backspace" }); assert.deepEqual([x.chips().map((c) => c[1]), x.send() && x.words.value.trim()], [["one-1"], A]);
  // Any message, typed or pasted, reaches the server as it was written.
  const U = [A, B, "https://third.example.net/a/three-3", "https://wire.example.com/a/four-4"], G = ["\n", " and ", ", ", " beats ", " ", "\nGood ", "See ", ". It matters. ", " (or ", "\n- ", "\n\n", ": "]; let seed = 7;
  const pick = (list) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return list[(seed >> 8) % list.length]; };
  for (let i = 0; i < 150; i++) {
    let t = pick(["", "", "See ", "Good. "]); for (let j = 0, k = pick([1, 2, 3, 4]); j < k; j++) t += pick(U) + (j < k - 1 ? pick(G) : pick(["", "\nGood", " is good"]));
    const p = box(); p.type(t, "insertFromPaste"); p.send(); const b = drive([...t]); b.send();
    assert.deepEqual([p.words.value, b.words.value], [t, t]);
  }
});

test("LA-6: a website alone can be sent", () => {
  for (const typed of ["example.com", "www.example.com/", "https://example.com"]) { const b = box(); b.type(typed); assert.deepEqual([b.chips(), b.send(), b.words.value], [[], true, typed]); }
});

test("LA-6: the plus, a long paste, a PDF, and a refusal that stays until something is changed", () => {
  const b = box();
  assert.ok(b.form.cls.has("rest"), "one line until it is used");
  b.words.fire("focus");
  assert.ok(!b.form.cls.has("rest"));
  const paste = (t) => b.words.fire("paste", { clipboardData: { getData: () => t } }).stopped === true;
  assert.equal(paste("a few words"), false);
  assert.equal(paste("word ".repeat(130)), true);
  assert.ok(b.text.value.length > 600 && b.form.cls.has("with-text") && b.send());
  const p = box(); p.press("pdf"); assert.ok(p.pdf.clicked);
  p.pdf.files = [{ name: "made-up.pdf", size: 220_000 }]; p.pdf.fire("change");
  assert.deepEqual(p.chips(), [["215 KB", "made-up.pdf"]]);
  assert.equal(p.send(), true, "a PDF alone goes");
  const c = box(); c.press("company"); assert.equal(c.co.open, true); c.press("noco"); assert.equal(c.co.open, false);
  const r = box({ message: `${LINK}\nGood.`, error: "Not saved. Made up." });
  assert.deepEqual([r.er.textContent, r.form.cls.has("rest"), r.chips().length], ["Not saved. Made up.", false, 1]);
  r.type("Better."); assert.equal(r.er.textContent, "");
  assert.ok(!box({ first: true }).form.cls.has("rest"), "nothing to read beside it");
});

test("LA-7: typed text is text", () => {
  const bad = '"><b>x</b>', args = { action: "/p/api/ask", v: { message: bad, input: bad, want_score: bad }, sendId: bad, keep: true, pdf: "", reads: true, notRead: "", readBy: "", error: bad };
  for (const t of [String(addBox(args)), String(sentMessage({ article: { href: `https://example.com/${bad}`, host: bad, title: bad }, words: bad, more: "", grade: null, find: null }))]) assert.ok(!t.includes(bad) && !t.includes("<b>x"), t);
  assert.doesNotMatch(ADD_JS, /innerHTML|insertAdjacent|fetch\(|XMLHttp|localStorage/);
});

frozen("LA-8: Phone alerts and More", async () => {
  const s = site(), t = (await s.get("/p/alerts")).text, foot = /<(\w+) class="acct"[^]*?<\/\1>/.exec(t)[0];
  assert.match(foot, /action="\/p\/logout"/);
  assert.match(foot, /href="\/p\/pair"/);
  assert.ok(t.indexOf('class="acct"') > t.indexOf("data-push-settings"));
  assert.ok(!(await s.get("/p/coverage")).text.includes('class="acct"'));
  const more = /<div class="more-in"[^]*?<\/div>/.exec(t)[0];
  assert.deepEqual([...more.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]), ["/p/search", "/p/earnings", "/p/alerts"]);
});

test("LA-12: the card of the open message folds its talk up and unfolds it again, on a phone too", () => {
  const li = new El({ cls: new Set(["here"]) }), talk = new El(), urls = [];
  const card = new El({ parentNode: li, href: "/p/ask", dataset: { other: "/p/ask?r=7" }, attrs: { "aria-current": "true", "aria-expanded": "true" } });
  const b = box({ parts: { ".past .here a": card, ".talk": talk }, history: { state: null, replaceState: (_s, _t, u) => urls.push(u) } });
  b.type("half a thought");
  assert.equal(card.fire("click", { button: 0 }).stopped, true, "nothing is loaded");
  assert.deepEqual([talk.hidden, li.cls.has("here"), card.attrs["aria-expanded"], card.attrs["aria-current"], card.href], [true, false, "false", undefined, "/p/ask?r=7"]);
  assert.equal(b.words.value, "half a thought");
  card.fire("click", { button: 0 });
  assert.deepEqual([talk.hidden, li.cls.has("here"), card.attrs["aria-expanded"], card.attrs["aria-current"], card.href], [false, true, "true", "true", "/p/ask"]);
  assert.deepEqual(urls, ["/p/ask", "/p/ask?r=7"], "a reload shows what is on the screen");
  assert.equal(card.fire("click", { button: 0, ctrlKey: true }).stopped, undefined, "a new tab stays the browser's own");
  assert.equal(talk.hidden, false);
  assert.doesNotMatch(ADD_STYLE, /\.here[^{}]*\{display:none\}/, "the open card is never hidden");
  assert.match(ADD_STYLE, /\.box:first-child,\.talk\[hidden\]:first-child\+\.box\{grid-row:2\}/, "on a laptop the box stays at the foot when the talk before it is folded");
});

frozen("LA-9: each grade under its heading, and Pending while there is none", async () => {
  const s = site(), past = async () => /<section class="past"[^]*?<\/section>/.exec(main((await s.get("/p/ask")).text))[0];
  const grades = (t, id) => new RegExp(`<a href="/p/ask\\?r=${id}"><span class="gr">([^]*?)</span><span class="t">`).exec(t)[1];
  const t = await past();
  // The heading and every row share the class that lays the two columns out.
  assert.match(t, /<div class="hd gr" aria-hidden="true"><span>Claude<\/span><span>You<\/span><\/div>/);
  assert.equal(grades(t, s.ids.ask1), '<b class="z z-lead">94</b><b>85</b>');
  assert.equal(grades(t, s.ids.ask2), '<span class="st">Pending</span>');
  assert.ok(!t.includes("·"), "no bare dots");
  // Both columns are held open by the same unseen words in the heading and in the rows, apart by a width that grows with the text.
  assert.match(ADD_STYLE, /\.past \.gr\{[^}]*grid-template-columns:max-content max-content;/);
  assert.match(ADD_STYLE, /\.past \.gr::before\{content:"Claude";grid-column:1;padding-right:[\d.]+em;/);
  assert.match(ADD_STYLE, /\.past \.gr::after\{content:"100";grid-column:2;/);
  assert.match(ADD_STYLE, /\.past \.gr>\*\{[^}]*white-space:nowrap/, "a grade stays on one line");
  // The reader's own grade stands while Claude's is on its way.
  s.env.DB.db.prepare("UPDATE ask_requests SET want_score = 60 WHERE id = ?").run(s.ids.ask2);
  assert.equal(grades(await past(), s.ids.ask2), '<b class="z">·</b><b>60</b>');
  // News Zenith already had is not pending.
  s.env.DB.db.prepare("UPDATE ask_requests SET want_score = NULL, item_id = ?, pipeline = 'coverage', state = 'done', outcome = 'graded' WHERE id = ?").run(s.ids.copy1, s.ids.ask2);
  assert.equal(grades(await past(), s.ids.ask2), '<span class="st">Graded</span>');
});
