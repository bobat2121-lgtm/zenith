// The ring round a logo and the logo found by a company's name in the newer look (switch LOOK, worker/src/portal-look-ring.js).
// Made-up names, keys and colours only.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { logoTries, RING_STYLE, RING_JS } = await import("../worker/src/portal-look-ring.js");
const { html, pic } = await import("../worker/src/portal-html.js");

test("the box names the other keys; an icon's box says it has none of its own; no name, no attribute", () => {
  assert.equal(String(html`${logoTries("Sample Made-up Works", { picture: pic("feed_x", "SW") })}`), ' data-lk="sample_made_up_works samplemadeupworks"');
  assert.equal(String(html`${logoTries("Sample Made-up Works", { picture: pic("feed_x", "", { glyph: "media" }) })}`), ' data-lk="sample_made_up_works samplemadeupworks" data-logo=""');
  // A story about a covered company with an icon keeps the icon: the badge at its corner has the company's key.
  const badge = html`${pic("x", "", { glyph: "media" })}<span class="co">${pic("TST", "TST", { size: "sm" })}</span>`;
  assert.ok(!String(html`${logoTries("Sample Made-up Works", { picture: badge })}`).includes("data-logo"));
  assert.equal(String(html`${logoTries("", {})}`), "");
  assert.doesNotMatch(String(html`${logoTries('"><img src=x>', {})}`), /<img/);
});

test("the ring takes no room and is not on the small badge", () => {
  assert.match(RING_STYLE, /:is\(\.av,\.nu-av,\.earn-av\)::before\{content:"";position:absolute;[^}]*pointer-events:none/);
  assert.doesNotMatch(RING_STYLE, /\.co\b/);
  assert.match(RING_STYLE, /--rw:2\.25px;--rg:2px/);
  assert.match(RING_STYLE, /\.ec \.nu-av\{--rw:1\.75px;--rg:1\.5px/);
});

// The script against a stand-in page. files: key -> [[r, g, b, a, count]], or "bad" for a picture that cannot be read.
function page(files, index = Object.keys(files)) {
  const idle = [], imgs = [], boxes = [];
  let reads = 0, canvases = 0;
  const el = (tag, cls = "") => ({ tag, className: cls, kids: [], appendChild(k) { this.kids.push(k); }, classList: { add() {} } });
  const box = (key, { lk = "", icon = false, round = true } = {}) => {
    const set = {}, wrap = { set, style: { setProperty: (k, v) => { set[k] = v; } }, matches: () => round };
    const attrs = { "data-lk": lk };
    const p = { parentNode: wrap, kids: [], classList: { list: [], add(...c) { this.list.push(...c); } }, appendChild(k) { this.kids.push(k); }, matches: () => true };
    wrap.getAttribute = (n) => (n === "data-logo" ? "" : attrs[n]);
    wrap.querySelector = () => p;
    const holder = lk ? wrap : null;
    if (icon) { wrap.matches = (s) => s !== ".pic"; wrap.closest = () => holder; boxes.push(wrap); return { node: wrap, p, set }; }
    p.getAttribute = () => key;
    p.closest = () => holder;
    return { node: p, p, set };
  };
  const D = { createElement: () => { canvases++; let cur = null; return { getContext: () => ({ clearRect() {}, drawImage(img) { cur = files[img.key]; if (cur === "bad") throw new Error("no"); },
    getImageData() { reads++; const out = []; for (const [r, g, b, a, n] of cur) for (let i = 0; i < n; i++) out.push(r, g, b, a); return { data: out }; } }) }; } };
  class Image { constructor() { imgs.push(this); this.naturalWidth = 64; this.naturalHeight = 64; } set src(v) { this.url = v; this.key = decodeURIComponent(/logo\/([^?]+)/.exec(v)[1]); } }
  const ctx = { D, el, Image, Math, Object, Array, setTimeout: (f) => idle.push(f), window: { requestIdleCallback: (f) => idle.push(f) }, requestAnimationFrame: (f) => f(), encodeURIComponent,
    logoMap: Object.fromEntries(index.map((k) => [k, { v: "1", fit: "mark", bg: "any" }])), paintLogos: null };
  vm.runInNewContext(RING_JS, ctx);
  return { box, imgs, idle, paint: (nodes) => ctx.paintLogos(nodes), load: () => imgs.splice(0).forEach((i) => i.onload()), drain: () => { while (idle.length) idle.shift()(); }, counts: () => ({ reads, canvases }) };
}
const RED = [200, 24, 24, 255], BLUE = [24, 48, 200, 255], DARK = [40, 8, 80, 255], GREY = [120, 120, 124, 255], WHITE = [255, 255, 255, 255];
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

test("the colours: the main one into the second, or into a lighter tone; a dark one is lifted; grey has silver", () => {
  const p = page({ two: [[...RED, 60], [...BLUE, 30], [...WHITE, 100]], one: [[...BLUE, 60], [...RED, 2]], dark: [[...DARK, 60]], grey: [[...GREY, 60], [...WHITE, 9]], bad: "bad", clear: [[200, 0, 0, 30, 90]] });
  const b = Object.fromEntries(["two", "one", "dark", "grey", "bad", "clear"].map((k) => [k, p.box(k)]));
  p.paint(Object.values(b).map((x) => x.node));
  p.load();
  assert.deepEqual(b.two.set, {}, "nothing is read while the page is busy");
  p.drain();
  const [r1, r2] = [rgb(b.two.set["--r1"]), rgb(b.two.set["--r2"])];
  assert.ok(r1[0] > 180 && r1[0] > r1[2] + 80, String(r1));
  assert.ok(r2[2] > 180 && r2[2] > r2[0] + 80, String(r2));
  const [s1, s2] = [rgb(b.one.set["--r1"]), rgb(b.one.set["--r2"])];
  assert.ok(s1.every((v, i) => s2[i] >= v) && s2[2] > s2[0], "a lighter tone of the same colour, not the speck of red");
  const d = rgb(b.dark.set["--r1"]);
  assert.ok((Math.max(...d) + Math.min(...d)) / 2 / 255 > 0.56, "lifted");
  for (const k of ["grey", "bad", "clear"]) assert.deepEqual(b[k].set, { "--r1": "var(--ag-1)", "--r2": "var(--ag-2)" }, k);
});

test("once per logo, one at a time, on one canvas; a card added later takes the colours at once", () => {
  const p = page({ a: [[...RED, 9]], b: [[...BLUE, 9]] });
  const x = [p.box("a"), p.box("a"), p.box("b")];
  p.paint(x.map((n) => n.node));
  p.load();
  assert.equal(p.idle.length, 1);
  p.idle.shift()();
  assert.equal(p.idle.length, 1);
  assert.deepEqual([x[0].set, x[1].set].map((s) => Boolean(s["--r1"])), [true, true]);
  assert.equal(x[2].set["--r1"], undefined);
  p.drain();
  assert.deepEqual(p.counts(), { reads: 2, canvases: 1 });
  const late = p.box("a");
  p.paint([late.node]);
  p.load();
  assert.equal(late.set["--r1"], x[0].set["--r1"]);
  assert.deepEqual([p.counts().reads, p.idle.length], [2, 0]);
});

test("which logo: the key's own, else the first of the others that is stored; none leaves the letters or the icon; the badge gets no ring", () => {
  const p = page({ own: [[...RED, 9]], second: [[...BLUE, 9]], third: [[...RED, 9]] });
  const cases = [["own", { lk: "second" }, "own"], ["feed", { lk: "gone second third" }, "second"], ["feed", { lk: "gone" }, null], ["feed", {}, null], ["", { icon: true, lk: "third" }, "third"], ["constructor", {}, null]];
  for (const [key, o, want] of cases) {
    const b = p.box(key, o);
    p.paint([b.node]);
    assert.equal(p.imgs[0]?.key ?? null, want, JSON.stringify([key, o]));
    p.load(); p.drain();
    assert.equal(b.p.kids.length, want ? 1 : 0);
  }
  const badge = p.box("own", { round: false });
  p.paint([badge.node]);
  p.load(); p.drain();
  assert.deepEqual([badge.p.kids.length, badge.set], [1, {}]);
});
