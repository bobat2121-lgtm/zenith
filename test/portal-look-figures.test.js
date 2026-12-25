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
    ["up from 5% to 7%, +16% and −$5.1M vs -$2.6M, -3%, 150 bps, 3x", ["5%", "7%", "+16%", "−$5.1M", "-$2.6M", "-3%", "150 bps", "3x"]],
    ["10-12% growth, 5 to 7%, $100 million-$115 million, 11 ships and 20 hours", ["10-12%", "5 to 7%", "$100 million-$115 million", "11"]],
    ["EPS of $(0.09), a loss of $(5.1) million; $1.2B/$1.5B, 10%/12%, $5/share", ["$(0.09)", "$(5.1) million", "$1.2B", "$1.5B", "10%", "12%", "$5"]],
    ["100 Testco cameras, 840 QRS drones, up to 500 Testco Motion-ready trucks, 400 robots, 5K units", ["100", "840", "500", "400", "5K"]],
    ["737 jets, 4K cameras, a 360 camera and 360 cameras, room 12 events; Dec 11, 16 and 21 meetings; 20 January deliveries, 10 ET calls; 24/7, 12/25/2027, 3/4 of", []],
    ["H. Rept. 100-200 covers QRS purchases", []],
    ["passed 5-2, a 61-34 vote, 9 of 11 members in favor, 12 to 3", []],
    ["Form 4, Part 108, Section 232, Items 5.02 and 7.01, Amendment 14, the Act of 1933, RFP 12-34567, a Gizmo 3, Testco 2.0", []],
    ["29 Jan 2027, Mar 4, 3 Feb. and Dec. 31; 30 days, 2 years", []],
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
