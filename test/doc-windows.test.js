// Windows of a stored document (worker/src/doc-windows.js): where each window lies, how they are numbered
// and counted, the parts a document is split into, and the window map's pages, figures and excerpt share.
// Synthetic text only: generated sentences and the corpus of test/helpers/syn-docs.js.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { corpus } from "./helpers/syn-docs.js";

hookJsonImports();
const W = await import("../worker/src/doc-windows.js");
const X = await import("../worker/src/excerpt.js");
const { countFigures } = await import("../worker/src/cut-manifest.js");

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const PAIR = "\u{1F600}"; // two UTF-16 units

function prose(chars, seed = 1) {
  let s = "", k = seed;
  while (s.length < chars) { s += `Synthetic sentence ${k} reports orders of $${k}.5 million and a margin of ${k % 40}% for the period. `; k++; }
  return s.slice(0, chars);
}
// Every check a window list must pass against its document.
function checkWindows(body, parts, kind) {
  const ws = W.windowsOf(body, parts, kind);
  assert.equal(ws.length, W.windowCount(body.length, parts, kind), "the count equals windowCount");
  assert.ok(ws.length <= W.WINDOWS_MAX);
  ws.forEach((w, k) => {
    assert.equal(w.n, k + 1, "numbered from 1 across parts");
    assert.ok(w.end - w.start > 0 && w.end - w.start <= W.WINDOW_CHARS, `window ${w.n} length`);
    assert.ok(!LONE.test(body.slice(w.start, w.end)), `window ${w.n} splits no surrogate pair`);
  });
  if (ws.length < W.WINDOWS_MAX) {
    for (const p of W.docParts(body.length, parts, kind)) { // every unit of a part lies in a window of that part
      const mine = ws.filter((w) => w.part === p.part);
      let at = p.start;
      for (const w of mine) { assert.ok(w.start <= at + 1 && w.start >= p.start && w.end <= p.end, `${p.part} ${w.n}`); at = Math.max(at, w.end); }
      assert.equal(at, p.end, `${p.part} covered to its end`);
    }
  }
  return ws;
}

test("DW-1: windowsOf gives windowCount windows over every length around the window edges", () => {
  for (const L of [0, 1, 399, 3599, 3600, 3999, 4000, 4001, 7599, 7600, 7601, 7602, 11200, 11201, 25_000, 60_000]) {
    const ws = checkWindows(prose(L), "{}", "page");
    if (L === 0) assert.deepEqual(ws, []);
  }
  assert.equal(W.windowsOf(prose(300_000), "{}", "page").length, W.WINDOWS_MAX, "capped at 64");
  assert.deepEqual(W.windowsOf(null, "{}", "page"), []);
});

test("DW-2: a surrogate pair at every boundary offset is never split, and the count never changes", () => {
  const L = 12_000;
  const base = prose(L, 7);
  // A pair across each offset near a window start or end in a 12,000-unit part.
  for (const edge of [3600, 4000, 7200, 7600, 10_800]) {
    for (const d of [-2, -1, 0, 1]) {
      const at = edge + d;
      const body = base.slice(0, at) + PAIR + base.slice(at + 2);
      assert.equal(body.length, L);
      checkWindows(body, "{}", "page");
    }
  }
  // A body made of pairs only: every edge would split one without the adjustment.
  checkWindows(PAIR.repeat(6_001), "{}", "page");
  checkWindows(`x${PAIR.repeat(6_000)}`, "{}", "feed");
});

test("DW-3: 400 units of overlap within a part, none across parts; numbering runs across parts; at most 64", () => {
  const ws = checkWindows(prose(20_000), "{}", "page");
  for (let k = 1; k < ws.length; k++) assert.equal(ws[k - 1].end - ws[k].start, 400);
  // An SEC filing kept with an exhibit: two parts, the "\n\n" between them in neither.
  const filing = prose(9_000, 3), exhibit = prose(5_000, 900);
  const body = `${filing}\n\n${exhibit}`;
  const parts = JSON.stringify({ filing: [0, filing.length], exhibit: [filing.length + 2, body.length] });
  const sec = checkWindows(body, parts, "sec");
  assert.deepEqual(sec.map((w) => [w.n, w.part]), [[1, "filing"], [2, "filing"], [3, "filing"], [4, "exhibit"], [5, "exhibit"]]);
  assert.equal(sec[3].start, filing.length + 2, "the exhibit's first window starts at its part, not inside the filing");
  assert.ok(sec[2].end <= filing.length);
  // The corpus: every kept text of a page, an SEC filing and a deck.
  for (const d of corpus()) {
    if (d.kind === "page" || d.kind === "deckpage") checkWindows(X.htmlToText(d.html), "{}", "page");
    if (d.kind === "pdf") checkWindows(d.pages.map((p) => (Array.isArray(p) ? p.join("\n") : String(p))).join("\f"), "{}", "pdf");
    if (d.kind === "feed") checkWindows(d.body, "{}", "feed");
  }
});

test("DW-4: docParts for sec with and without exhibit, fedreg with and without supplementary, pdf, page, feed and malformed parts", () => {
  assert.deepEqual(W.docParts(100, { filing: [0, 60], exhibit: [62, 100] }, "sec"), [{ part: "filing", start: 0, end: 60 }, { part: "exhibit", start: 62, end: 100 }]);
  assert.deepEqual(W.docParts(100, "{}", "sec"), [{ part: "filing", start: 0, end: 100 }]);
  assert.deepEqual(W.docParts(100, JSON.stringify({ head: [0, 30], supplementary: [32, 100] }), "fedreg"),
    [{ part: "head", start: 0, end: 30 }, { part: "supplementary", start: 32, end: 100 }]);
  assert.deepEqual(W.docParts(100, "{}", "fedreg"), [{ part: "head", start: 0, end: 100 }]);
  assert.deepEqual(W.docParts(50, "{}", "pdf"), [{ part: "pages", start: 0, end: 50 }]);
  assert.deepEqual(W.docParts(50, "{}", "page"), [{ part: "text", start: 0, end: 50 }]);
  assert.deepEqual(W.docParts(50, "{}", "feed"), [{ part: "text", start: 0, end: 50 }]);
  assert.deepEqual(W.docParts(50, "{not json", "sec"), [{ part: "text", start: 0, end: 50 }]);
  assert.deepEqual(W.docParts(50, { filing: [0, "x"], exhibit: [1, 2] }, "sec"), [{ part: "text", start: 0, end: 50 }]);
  assert.deepEqual(W.docParts(50, { filing: [0, 80], exhibit: [60, 90] }, "sec"), [{ part: "filing", start: 0, end: 50 }], "clamped; empty dropped");
  assert.deepEqual(W.docParts(0, "{}", "page"), []);
});

test("DW-5: windowMap gives pages from form feeds, the figure count of each slice and the excerpt's share, lower when altered", () => {
  const pages = [prose(3_000, 1), prose(3_000, 200), prose(3_000, 400)];
  const body = pages.join("\f");
  const map = W.windowMap(body, "{}", "pdf", null, "pdf");
  assert.deepEqual(map.map((e) => e.n), [1, 2, 3]);
  assert.deepEqual(map.map((e) => e.pages), [[1, 2], [2, 3], [3, 3]]);
  for (const e of map) {
    assert.equal(e.figures, countFigures(body.slice(e.start, e.end)));
    assert.equal(e.in_excerpt_pct, 0, "no excerpt: nothing shown");
    assert.deepEqual(Object.keys(e), ["n", "part", "start", "end", "pages", "figures", "in_excerpt_pct"]);
  }
  // A page: the excerpt is the document's first 2,000 units and a paragraph near its end.
  const page = prose(10_000, 5);
  const tail = page.slice(9_000, 9_600);
  const excerpt = `${page.slice(0, 2_000)} … ${tail}`;
  const pm = W.windowMap(page, "{}", "page", excerpt, "ok");
  assert.ok(pm.every((e) => !("pages" in e) && e.in_excerpt_pct >= 0 && e.in_excerpt_pct <= 100));
  assert.equal(pm[0].in_excerpt_pct, 50);
  assert.equal(pm[1].in_excerpt_pct, 0);
  assert.equal(pm[2].in_excerpt_pct, Math.round((100 * 600) / (10_000 - 7_200)));
  // An excerpt segment altered by one character is no longer found: the share falls, never rises.
  const altered = `${page.slice(0, 1_000)}#${page.slice(1_001, 2_000)} … ${tail}`;
  const am = W.windowMap(page, "{}", "page", altered, "ok");
  am.forEach((e, k) => assert.ok(e.in_excerpt_pct <= pm[k].in_excerpt_pct, `window ${e.n}`));
  assert.ok(am[0].in_excerpt_pct < pm[0].in_excerpt_pct);
  // One window by number, or null past the end.
  assert.deepEqual(W.windowMap(page, "{}", "page", excerpt, "ok", { only: 2 }), pm[1]);
  assert.equal(W.windowMap(page, "{}", "page", excerpt, "ok", { only: 9 }), null);
});
