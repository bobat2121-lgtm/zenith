// The 1-100 scale (portal-shell.js SCALE_JS): one source for the Grade panel of a card and the Add news form. Run on a small
// stand-in document. Everything here is made up.
//   SC-1  one source: the card's script and the form's script hold the same text, and nothing else builds a scale
//   SC-2  the form's scale: it begins empty, and a drag, a tap in the middle, a key, plus and minus give it a number; Clear
//   SC-3  what the form sends: no want_score from an empty scale; an empty one when a change takes the grade off
//   SC-4  a grade that is there (on file, refused, or brought back by the browser) is where it starts
//   SC-5  the scale without marks on the form, and with Claude's mark on a card
//   SC-6  no grade from another button of the mouse, nor from a touch the system takes away
//   SC-7  a grade stated in the message: which words give one, and which numbers never do
//   SC-8  it stands on the scale while the reader has not touched it, and follows the words; after a touch or Clear it does not
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
hookJsonImports();
const { SCALE_JS, GRADE_WORDS_JS, ASK_SCRIPT, ASK_STYLE, page } = await import("../worker/src/portal-shell.js");
const { ZONES, BARE_SCALE } = await import("../worker/src/portal-html.js");

class El {
  constructor(tag = "div") { Object.assign(this, { tagName: tag, className: "", textContent: "", style: {}, dataset: {}, attrs: {}, kids: [], on: {}, value: "", hidden: false }); }
  get classList() {
    const all = () => this.className.split(" ").filter(Boolean), set = (l) => { this.className = l.join(" "); };
    return { add: (c) => set([...new Set([...all(), c])]), remove: (c) => set(all().filter((x) => x !== c)), contains: (c) => all().includes(c), toggle(c, on) { if (on) this.add(c); else this.remove(c); } };
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  appendChild(x) { this.kids.push(x); return x; }
  addEventListener(t, f) { (this.on[t] ??= []).push(f); }
  fire(t, e = {}) { for (const f of this.on[t] ?? []) f(e); }
  querySelector(sel) { return this.parts?.[sel] ?? null; }
  focus() { this.focused = true; }
}
// The form with its grade, as ASK_SCRIPT finds it. value: what the number box holds; change: a change of a sent article.
function form({ value = "", change = false, message } = {}) {
  const window = new El(), document = new El(), grade = new El(), num = new El("input"), box = new El("label"), f = new El("form");
  document.createElement = (t) => new El(t);
  document.querySelectorAll = (s) => (s === ".grade" ? [grade] : []);
  box.parts = { input: num };
  num.value = value; num.form = f; f.elements = change ? { request_id: {} } : {};
  const words = message === undefined ? null : new El("textarea");
  if (words) { words.value = message; f.elements.message = words; f.parts = { ".say": new El("p") }; }
  grade.className = "grade";
  grade.parts = Object.fromEntries([".num", ".clr", ".scale", ".sl", ".ro .v", ".zone", ".mean", ".step", ".dn", ".up"].map((s) => [s, new El()]));
  grade.parts[".num"] = box; grade.parts[".scale"].hidden = grade.parts[".step"].hidden = true;
  new Function("document", "window", ASK_SCRIPT)(document, window);
  const p = grade.parts, range = p[".sl"].kids.at(-1);
  return { window, told: f.parts?.[".say"], grade, num, box, p, range, words, type(t) { words.value = t; words.fire("input"); },
    get v() { return p[".ro .v"].textContent; },
    say: () => [p[".ro .v"].textContent, p[".zone"].textContent, p[".mean"].textContent, range.attrs["aria-valuetext"], num.value],
    // A finger or a mouse: the browser moves the range first (an input event only when that changes it), then lets go.
    press(to) { range.fire("pointerdown"); if (String(to) !== range.value) { range.value = String(to); range.fire("input"); } window.fire("pointerup"); },
    down(e) { range.fire("pointerdown", e); return p[".sl"].classList.contains("drag"); },
    key(to) { range.value = String(to); range.fire("input"); },
    tap: (sel) => p[sel].fire("click"),
    sent() { const d = new FormData(); d.set("want_score", num.value); f.fire("formdata", { formData: d }); return d.getAll("want_score"); } };
}
const EMPTY = ["Slide to grade", "", "", "No grade yet", ""];

test("SC-1: one source", () => {
  const doc = page({ title: "T", active: "ask", body: "", nonce: "n", ask: true });
  assert.equal(doc.split(SCALE_JS).length, 3, "the cards' script and the form's");
  assert.equal(page({ title: "T", active: "coverage", body: "", nonce: "n", ask: true }).split(SCALE_JS).length, 2);
  for (const own of ['range.type = "range"', '"Borderline"], [70', "var snap ="]) assert.equal(doc.split(own).length, 3, own);
  assert.ok(ASK_SCRIPT.includes(SCALE_JS));
  assert.doesNotMatch(String(BARE_SCALE), /Claude/);
  assert.match(ASK_STYLE, /\.ask \.grade \[hidden\]\{display:none\}/);
});

test("SC-2: it begins empty, and any touch gives a number", () => {
  const s = form(), { p } = s;
  assert.deepEqual(s.say(), EMPTY);
  assert.deepEqual([s.box.hidden, p[".scale"].hidden, p[".step"].hidden, p[".clr"].hidden, p[".zone"].hidden, s.grade.className], [true, false, false, true, true, "grade none"]);
  assert.equal(s.range.attrs["aria-label"], "Your grade, 1 to 100");
  s.press(82);
  assert.deepEqual(s.say(), ["82", "Digest", "70-89 · Important information", "82, Digest", "82"]);
  assert.deepEqual([s.grade.className, p[".clr"].hidden, p[".zone"].hidden], ["grade z-digest", false, false]);
  s.tap(".clr");
  assert.deepEqual([s.say(), s.grade.className, p[".clr"].hidden, s.range.focused, s.range.value], [EMPTY, "grade none", true, true, "50"]);
  s.press(50); assert.equal(s.v, "50", "a tap in the middle moves nothing, and counts");
  s.tap(".clr"); s.range.fire("click"); assert.equal(s.v, "50", "a screen reader's click");
  s.tap(".clr"); s.key(51); assert.equal(s.v, "51", "a key does not snap");
  for (const b of [".up", ".dn"]) { s.tap(".clr"); s.tap(b); assert.equal(s.v, "50", b); }
  s.tap(".up"); assert.equal(s.v, "51"); s.tap(".dn"); s.tap(".dn"); assert.equal(s.v, "49");
  // The notches, and the ends.
  for (const [at, to] of [[72, "70"], [73, "73"], [88, "90"], [21, "20"], [22, "22"], [99, "100"]]) { s.press(at); assert.equal(s.v, to, String(at)); }
  s.key(100); s.tap(".up"); assert.equal(s.v, "100"); s.key(1); s.tap(".dn"); assert.equal(s.v, "1");
  for (let v = 1; v <= 100; v++) { s.key(v); const z = ZONES.find((x) => v >= x.lo && v <= x.hi); assert.deepEqual([s.v, p[".zone"].textContent, s.grade.className], [String(v), z.label, `grade z-${z.band}`]); }
});

test("SC-3: what is sent", () => {
  const s = form();
  assert.deepEqual(s.sent(), []);
  s.press(82); assert.deepEqual(s.sent(), ["82"]);
  s.tap(".clr"); assert.deepEqual(s.sent(), []);
  const c = form({ value: "82", change: true });
  assert.deepEqual(c.sent(), ["82"]);
  c.tap(".clr"); assert.deepEqual(c.sent(), [""], "a change says that the grade was taken off");
});

test("SC-4: it starts at the grade that is there", () => {
  assert.deepEqual(form({ value: "33" }).say(), ["33", "Reject", "10-39 · Accurate but immaterial", "33, Reject", "33"]);
  for (const value of ["777", "0", "7.5", "x"]) assert.deepEqual(form({ value }).say(), EMPTY, value);
  // The browser's back button fills the number box after the script ran.
  const s = form();
  s.num.value = "64"; s.window.fire("pageshow");
  assert.deepEqual([s.v, s.sent()], ["64", ["64"]]);
});

test("SC-5: the marks", () => {
  const words = (root) => root.kids.filter((k) => k.textContent).map((k) => k.textContent);
  assert.deepEqual(words(form().p[".sl"]), ["Data", "Reject", "Borderline", "Digest", "Lead", "1", "10", "40", "70", "100"]);
  const document = { createElement: (t) => new El(t) }, sl = new El(), root = new El("form"), seen = [];
  root.className = "gp"; root.parts = Object.fromEntries([".ro .v", ".zone", ".mean", ".step", ".dn", ".up"].map((s) => [s, new El()]));
  const S = new Function("window", "D", "ZONES", `return (${SCALE_JS})(D, ZONES, true);`)(new El(), document, ZONES.map((z) => [z.lo, z.hi, z.band, z.label, z.text]));
  const s = S.scale({ root, sl, label: "Your grade", claude: 72, change: (v) => seen.push(v) });
  s.set(72); root.parts[".up"].fire("click");
  assert.deepEqual([words(sl).slice(5), seen, s.get(), root.className], [["1", "10", "40", "100", "Claude 72"], [72, 73], 73, "gp z-digest"]);
});

test("SC-6: what is no touch", () => {
  for (const button of [1, 2]) {
    const s = form();
    assert.equal(s.down({ button }), false); s.window.fire("pointerup");
    assert.deepEqual([s.say(), s.sent()], [EMPTY, []], `button ${button}`);
  }
  // Taken away on the middle: the next touch elsewhere on the page gives nothing either, and a key does not snap.
  const s = form();
  assert.equal(s.down({ button: 0 }), true); s.window.fire("pointercancel");
  assert.equal(s.p[".sl"].classList.contains("drag"), false);
  s.window.fire("pointerup");
  assert.deepEqual([s.say(), s.sent()], [EMPTY, []]);
  s.key(51); assert.equal(s.v, "51");
  // One that had moved the thumb keeps the number that is shown.
  const m = form(); m.down({ button: 0 }); m.key(80); m.window.fire("pointercancel"); m.window.fire("pointerup");
  assert.deepEqual([m.v, m.sent()], ["80", ["80"]]);
});

test("SC-7: a grade in words", () => {
  const f = new Function(`return (${GRADE_WORDS_JS})`)();
  for (const s of ["I would rate this 87", "I'd give it an 87", "I’d give it an 87.", "grade: 87", "Grade 87", "GRADE:87", "87/100", "87 / 100.", "(87/100)", "87 out of 100", "My grade is 87", "my score would be about 87", "I'd give it a grade of 87",
    // The grade closes a sentence without a stop, or a bracket follows it; Zenith's own grade beside it changes nothing.
    "First port order with its size stated grade 87", "First order, its size stated grade: 87.", "I would rate this 87 (new buyer)", "I would rate this 87 points", "I would rate 87", "i would rate this 87", "I rated this 87", "That's why I would rate this 87",
    "I would rate this 87 (Zenith said 40/100).", "I would rate this 87 (Zenith's grade was 40/100).", "Grade: 87 (new buyer). Zenith had 40/100.", "Zenith gave 40 but I would rate this 87", "Zenith gave this 40/100. I'd rate this 87.", "Zenith missed this, grade 87", "I can’t believe Zenith missed this I would rate it 87",
    "I would rate this 87. The robot scored 12/100 on a safety test.", "I would rate this 87, up from 40", "I would rate this 87, not 40", "I would rate this 87 because 40 robots were ordered", "First order, 87/100", "I'd say 87/100",
    "It matters. I would rate this article 87 because it is new.", "First order of 40 robots for $12 million.\n\nGrade: 87", "I would rate this 87, a first.", "I would rate this 87.\n400 robots ordered", "I would rate this\n87", "I’d rate this 87 - a new buyer",
    "https://example.com/a/40/100 port order. I'd grade it at 87", "Rate this https://example.com/news/12 87", "87/100 and again 87/100", "not huge but I would rate this 87"]) assert.equal(f(s), 87, s);
  assert.deepEqual([f("grade: 1"), f("grade: 100"), f("100/100")], [1, 100, 100]);
  for (const s of ["", "87", "87 robots", "87% growth", "$87 a share", "It matters",
    // money, percent, counts, dates, other sizes of number
    "I would rate this 87%", "I'd give it 87 percent", "I'd give it $87", "I'd give it $ 87", "I'd give it 87 million", "I'd give it 87 robots", "grade 80 steel for 40 ships", "80/100 robots", "80 out of 100 robots", "€ 87/100", "USD 87/100", "rates rose 87 bps",
    "June 24, 2026", "24/12/2026", "24/12", "I would rate this June 24", "Grade: 24 June", "I'd rate this 2026", "87/1000", "187/100", "grade: 101", "grade: 0", "grade: 87.5", "grade: 87,000", "grade: 87k", "grade: 87th", "9/10",
    // a range, a limit, two candidates
    "grade: 87-90", "grade: 80 to 87", "I'd rate this 80–87", "80 - 87/100", "between 80 and 87/100", "grade: 80 or 85", "I'd rate this 80, maybe 85", "I would rate this above 80", "I would rate this at least 80", "above 80/100", "less than 87/100", "80/100 or more", "I would rate this 80 or higher",
    "I would rate this 80+", "I'd give it up to 87", "I'd rate this 60. My grade: 87", "I'd rate it 80, the other one 90/100.",
    "I would rate this 80, but 90 if the order is confirmed", "I would rate this 80, 90 with the size", "I would rate this 87 (up to 90)", "My grade is 40 but it should be 87", "The grade is 40 but it should be 87.",
    // a count, or a number out of 100 that is no grade
    "How many robots? I'd say 40, for now", "I'd say 87", "The robot scored 87/100 on a safety test", "A robot that scored 12/100 on a safety test.", "Safety score: 87/100", "Made of steel grade 80", "at least grade 80", "mark the 24",
    // another's grade, a denial, a part of an address
    "Zenith would rate this 40, which is too low", "I think Zenith will give this 40.", "Why did Zenith rate this 40?", "Zenith gave it a grade of 40, too low.", "Zenith had this, grade 40", "Zenith had it already, 40/100", "Zenith's grade:\n40/100", "Zenith thinks this deserves a grade of 40", "Zenith read it and would rate this 40",
    "Analysts would rate this 40", "Its grade 40.", "I cannot rate this 87", "I'd never rate this 87", "I don't think I'd rate this 87", "I do not think I would rate this 87", "Should I rate this 87?", "Would you rate this 87?",
    "Zenith's grade is 40", "Its rating of 87 is new", "I would not rate this 87", "I wouldn’t rate this 87", "https://example.com/87/100", "example.com/a/87/100", "www.example.com/rate-this-87"]) assert.equal(f(s), null, s);
  const t = Date.now();
  for (const s of ["a".repeat(3e5), "9".repeat(3e5), "grade ".repeat(5e4), " ".repeat(3e5), "a.".repeat(1.5e5), "1 ".repeat(1e5), "1 ".repeat(2400), "I still ".repeat(600) + "8", "grade 9 ".repeat(600)]) f(s);
  assert.ok(Date.now() - t < 5000, "a long paste does not hold the page");
});

test("SC-8: the message fills the scale", () => {
  const s = form({ message: "" });
  assert.deepEqual([s.say(), s.sent()], [EMPTY, []]);
  s.type("First port order. I would rate this 87");
  assert.deepEqual([s.say(), s.p[".clr"].hidden, s.sent()], [["87", "Digest", "70-89 · Important information", "87, Digest", "87"], false, ["87"]]);
  s.type("First port order. I would rate this 82"); assert.equal(s.v, "82", "it follows the words");
  s.type("First port order. I would rate this 82%"); assert.deepEqual([s.say(), s.sent()], [EMPTY, []], "and goes with them");
  s.type("grade: 87"); s.tap(".clr"); s.type("grade: 87, a first");
  assert.deepEqual([s.say(), s.sent()], [EMPTY, []], "Clear stays");
  for (const touch of [(x) => x.press(60), (x) => x.key(60), (x) => x.tap(".up"), (x) => x.range.fire("click")]) {
    const m = form({ message: "" }); m.type("grade: 87"); touch(m); const v = m.v; m.type("grade: 40"); assert.equal(m.v, v, "a touch counts");
  }
  // Back after a refusal, or by the browser's button: the same grade follows its words, another one or none stands as it was left.
  const same = form({ message: "grade: 87", value: "87" }); same.type("grade: 40"); assert.equal(same.v, "40");
  const own = form({ message: "grade: 87", value: "60" }); own.type("grade: 40"); assert.equal(own.v, "60");
  const none = form({ message: "grade: 87" }); assert.deepEqual(none.say(), EMPTY); none.type("grade: 40"); assert.deepEqual(none.say(), EMPTY);
  const back = form({ message: "" }); back.words.value = "grade: 87"; back.num.value = "87"; back.window.fire("pageshow"); assert.equal(back.v, "87"); back.type("grade: 40"); assert.equal(back.v, "40");
  // A screen reader is told once the typing rests, and nothing more after a touch.
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const t = form({ message: "" });
    t.type("grade: 8"); mock.timers.tick(300); t.type("grade: 87"); mock.timers.tick(600); assert.equal(t.told.textContent, "");
    mock.timers.tick(100); assert.equal(t.told.textContent, "Your grade: 87, from your message");
    t.type("grade: 87%"); mock.timers.tick(700); assert.equal(t.told.textContent, "No grade on the scale");
    t.type("grade: 40"); t.key(60); mock.timers.tick(700); assert.equal(t.told.textContent, "No grade on the scale", "the scale speaks for itself");
  } finally { mock.timers.reset(); }
  // A change of a sent article has no message: its words fill nothing.
  assert.equal(form({ value: "82", change: true }).v, "82");
});
