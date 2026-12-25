// The 1-100 scale (portal-shell.js SCALE_JS): one source for the Grade panel of a card and the Add news form. Run on a small
// stand-in document. Everything here is made up.
//   SC-1  one source: the card's script and the form's script hold the same text, and nothing else builds a scale
//   SC-2  the form's scale: it begins empty, and a drag, a tap in the middle, a key, plus and minus give it a number; Clear
//   SC-3  what the form sends: no want_score from an empty scale; an empty one when a change takes the grade off
//   SC-4  a grade that is there (on file, refused, or brought back by the browser) is where it starts
//   SC-5  the scale without marks on the form, and with Claude's mark on a card
//   SC-6  no grade from another button of the mouse, nor from a touch the system takes away
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
hookJsonImports();
const { SCALE_JS, ASK_SCRIPT, ASK_STYLE, page } = await import("../worker/src/portal-shell.js");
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
function form({ value = "", change = false } = {}) {
  const window = new El(), document = new El(), grade = new El(), num = new El("input"), box = new El("label"), f = new El("form");
  document.createElement = (t) => new El(t);
  document.querySelectorAll = (s) => (s === ".grade" ? [grade] : []);
  box.parts = { input: num };
  num.value = value; num.form = f; f.elements = change ? { request_id: {} } : {};
  grade.className = "grade";
  grade.parts = Object.fromEntries([".num", ".clr", ".scale", ".sl", ".ro .v", ".zone", ".mean", ".step", ".dn", ".up"].map((s) => [s, new El()]));
  grade.parts[".num"] = box; grade.parts[".scale"].hidden = grade.parts[".step"].hidden = true;
  new Function("document", "window", ASK_SCRIPT)(document, window);
  const p = grade.parts, range = p[".sl"].kids.at(-1);
  return { window, grade, num, box, p, range,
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
