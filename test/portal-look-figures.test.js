// Which figures of a text the newer look draws in bold (worker/src/portal-look-figures.js), in a story's note and in an
// earnings summary. The words themselves never change. Made-up texts only.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { figures } = await import("../worker/src/portal-look-figures.js");
const { html } = await import("../worker/src/portal-html.js");
const B = /<b class="fig">([^<]*)<\/b>/g;
const drawn = (s, o) => String(html`${figures(s, o)}`);
const bold = (s, o) => [...drawn(s, o).matchAll(B)].map((m) => m[1]);

test("a story's note: amounts are bold; years, dates, times and the numbers inside names are not", () => {
  for (const [s, want] of [
    ["2.3 times 2026 revenue of $179M; 1,500 robots at $62 million", ["2.3 times", "$179M", "1,500", "$62 million"]],
    ["up 5% to 7%, +16% and −$5.1M vs -$2.6M, -3%, 150 bps, 3x", ["5%", "7%", "+16%", "−$5.1M", "-$2.6M", "-3%", "150 bps", "3x"]],
    ["10-12% growth, 11 ships and 20 hours", ["10", "12%", "11", "20"]],
    ["An 8-K on March 22, 2026 at 17:10, or 1 p.m.; 4 April; 2026-03-18; Q3; an F-35; 400MW; a 100-day test; v1.2.3", []],
    ["", []], [null, []],
  ]) assert.deepEqual(bold(s), want, String(s));
});

test("an earnings summary: small counts stay plain, and a hyphen before a figure is a minus sign", () => {
  const o = { results: true };
  assert.deepEqual(bold("Revenue $39.2M (+16% y/y); EBITDA -$2.6M vs $1.1 million; margin up 5.1 pts, 150 bps, to 64%", o), ["$39.2M", "+16%", "−$2.6M", "$1.1 million", "5.1 pts", "150 bps", "64%"]);
  assert.deepEqual(bold("11 boats against 7 in 2025, Q3, an 8-K, TST-2", o), []);
  assert.deepEqual(bold("1,500 units and 190 a month", o), ["1,500", "190"]);
});

test("no word is lost and none becomes markup", () => {
  for (const s of ["", "no digits", "a $5M <b>order</b> & 3x, -5% on May 4"]) for (const results of [false, true]) {
    const plain = String(html`${results ? s.replace("-5%", "−5%") : s}`);
    assert.equal(drawn(s, { results }).replace(B, "$1"), plain);
  }
});
