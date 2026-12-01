// Figures, values and verdicts (worker/src/grade-figures.js). Synthetic texts only.
//   FG-1..8   value parsing per kind and the calc rules
//   FG-9..12  the figures of a grade and the cover tolerance
//   FG-13..20 sheet bases, scales, dates, the money group, calc units, sheet
//             text, unseen hits, the linear scanner
import test from "node:test";
import assert from "node:assert/strict";
import { foldText, findQuote } from "../worker/src/quote-match.js";
import {
  textExpressions, valueCheck, gradeFigures, judgeFacts, coverFigures, figureFound, baseLineValue, isBare, QUOTED, COVERING,
} from "../worker/src/grade-figures.js";
import { text } from "./helpers/syn-quotes.js";

const vc = (fact, quote) => {
  const fv = fact.kind === "party" ? foldText(fact.value).C : null;
  return valueCheck(fact, foldText(quote).C, { foldedValue: fv }).result;
};
const judgeAll = (facts, texts) => judgeFacts(facts, { texts, findQuote, foldText }).map((v) => v.verdict);

test("FG-1: money with marks, words, one-letter scales only after a mark, other currencies", () => {
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth $1.4 million"), "ok");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth US$1.4M"), "ok");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth 1.4 million dollars"), "ok");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth 1.4 million usd"), "ok");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth 1.4 million"), "partial");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth 1,400,000"), "partial");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth 1.4m"), "mismatch", "a one-letter scale needs a mark");
  assert.equal(vc({ kind: "usd", value: 1400000 }, "orders worth €1.4 million"), "mismatch");
  assert.equal(vc({ kind: "money", cur: "EUR", value: 1400000 }, "orders worth €1.4 million"), "ok");
  assert.equal(vc({ kind: "money", cur: "EUR", value: 1400000 }, "orders worth EUR 1.4 million"), "ok");
  assert.equal(vc({ kind: "money", cur: "CAD", value: 12e6 }, "grant of C$12 million"), "ok");
  assert.equal(vc({ kind: "money", cur: "JPY", value: 5e9 }, "a deal of ¥5 billion"), "ok");
  assert.equal(vc({ kind: "money", cur: "CNY", value: 5e9 }, "a deal of ¥5 billion"), "ok");
  assert.equal(vc({ kind: "money", cur: "GBP", value: 2500 }, "fees of £2.5k each"), "ok");
  assert.equal(vc({ kind: "usd", value: 1410000 }, "orders worth $1.4 million"), "mismatch");
  assert.equal(vc({ kind: "usd", value: 1406000 }, "orders worth $1.4 million"), "ok", "within 0.5%");
});

test("FG-2: percents and basis points", () => {
  assert.equal(vc({ kind: "pct", value: 12 }, "margin rose 12% on year"), "ok");
  assert.equal(vc({ kind: "pct", value: 12.04 }, "margin rose 12 percent"), "ok");
  assert.equal(vc({ kind: "pct", value: 12 }, "margin rose 12 per cent"), "ok");
  assert.equal(vc({ kind: "pct", value: 12 }, "margin rose 12 pct"), "ok");
  assert.equal(vc({ kind: "pct", value: 0.4 }, "margin rose 40 bps"), "ok");
  assert.equal(vc({ kind: "pct", value: 0.4 }, "margin rose 40 basis points"), "ok");
  assert.equal(vc({ kind: "pct", value: -5 }, "margin fell -5% on year"), "ok");
  assert.equal(vc({ kind: "pct", value: 5 }, "margin fell -5% on year"), "mismatch");
  assert.equal(vc({ kind: "pct", value: 12.2 }, "margin rose 12% on year"), "mismatch");
});

test("FG-3: counts and number words", () => {
  assert.equal(vc({ kind: "count", value: 1400 }, "fleet of 1,400 units"), "ok");
  assert.equal(vc({ kind: "count", value: 12 }, "a dozen new depots"), "ok");
  assert.equal(vc({ kind: "count", value: 3 }, "three new depots"), "ok");
  assert.equal(vc({ kind: "count", value: 3200000 }, "delivered 3.2 million parts"), "ok");
  assert.equal(vc({ kind: "count", value: 3210000 }, "delivered 3.2 million parts"), "ok", "0.5% with a scale word");
  assert.equal(vc({ kind: "count", value: 1401 }, "fleet of 1,400 units"), "mismatch");
  assert.equal(vc({ kind: "count", value: 5 }, "orders of $5 each"), "mismatch", "a money expression is not a count");
});

test("FG-4: dates", () => {
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on May 11, 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on 11 May 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on 2026-05-11 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05" }, "signed in May 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05" }, "signed in Sept. 2026 at depots"), "mismatch");
  assert.equal(vc({ kind: "date", value: "2026-09" }, "signed in Sept. 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026" }, "expected in 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on May 11 at depots"), "partial", "no year in the quote");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed in May 2026 at depots"), "partial", "no day in the quote");
  assert.equal(vc({ kind: "date", value: "2026-02-30" }, "signed on Feb 30, 2026"), "mismatch");
  assert.deepEqual(textExpressions("on February 30, 2026 and 2026-13-01").filter((e) => e.kind === "date"), [], "invalid dates are refused");
});

test("FG-5: party", () => {
  assert.equal(vc({ kind: "party", value: "Example Agency" }, "awarded by the Example Agency"), "ok");
  assert.equal(vc({ kind: "party", value: "Example Agency" }, "awarded by the Example Agencyx"), "mismatch");
  assert.equal(vc({ kind: "party", value: "Example Agency" }, "awarded by another office"), "mismatch");
});

test("FG-6: calc ops and tolerances", () => {
  const t = [text("Testco won orders worth $1.4 million and orders worth $0.6 million; the fleet of 200 units grew.")];
  const base = [
    { kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt" },
    { kind: "usd", value: 600000, quote: "orders worth $0.6 million; the fleet", src: "excerpt" },
  ];
  assert.deepEqual(judgeAll([...base, { kind: "usd", value: 2000000, src: "calc", calc: "sum", from: [0, 1] }], t).at(-1), "derived");
  assert.deepEqual(judgeAll([...base, { kind: "usd", value: 800000, src: "calc", calc: "diff", from: [0, 1] }], t).at(-1), "derived");
  assert.deepEqual(judgeAll([...base, { kind: "pct", value: 233.33, src: "calc", calc: "ratio_pct", from: [0, 1] }], t).at(-1), "derived");
  assert.deepEqual(judgeAll([...base, { kind: "pct", value: 240, src: "calc", calc: "ratio_pct", from: [0, 1] }], t).at(-1), "value_mismatch");
  assert.deepEqual(judgeAll([...base, { kind: "count", value: 2.3, src: "calc", calc: "ratio", from: [0, 1] }], t).at(-1), "derived");
  assert.deepEqual(judgeAll([...base, { kind: "count", value: 2.3, src: "calc", calc: "div", from: [0, 1] }], t).at(-1), "derived");
  const units = { kind: "count", value: 200, quote: "the fleet of 200 units grew", src: "excerpt" };
  assert.deepEqual(judgeAll([base[0], units, { kind: "usd", value: 7000, src: "calc", calc: "div", from: [0, 1] }], t).at(-1), "derived");
  assert.deepEqual(judgeAll([base[0], units, { kind: "usd", value: 280000000, src: "calc", calc: "mul", from: [0, 1] }], t).at(-1), "derived");
});

test("FG-7: a calc on an unverified input is derived_unverified", () => {
  const t = [text("Testco won orders worth $1.4 million at the river depot.")];
  const v = judgeAll([
    { kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt" },
    { kind: "usd", value: 900000, quote: "orders worth $0.9 million elsewhere", src: "page" },
    { kind: "usd", value: 2300000, src: "calc", calc: "sum", from: [0, 1] },
  ], t);
  assert.deepEqual(v, ["verified", "not_found", "derived_unverified"]);
});

test("FG-8: malformed calcs are bad_shape", () => {
  const t = [text("Testco won orders worth $1.4 million at the river depot.")];
  const f0 = { kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt" };
  assert.equal(judgeAll([f0, { kind: "usd", value: 1, src: "calc", calc: "sum", from: [0, 1] }], t)[1], "bad_shape");
  assert.equal(judgeAll([f0, { kind: "usd", value: 1, src: "calc", calc: "pow", from: [0] }], t)[1], "bad_shape");
  assert.equal(judgeAll([f0, { kind: "date", value: "2026", src: "calc", calc: "sum", from: [0, 0] }], t)[1], "bad_shape");
  assert.equal(judgeAll([{ kind: "usd", value: 1, quote: 5, src: "excerpt" }], t)[0], "bad_shape");
  assert.equal(judgeAll([null, { kind: "weight", value: 1, quote: "x", src: "excerpt" }], t).join(), "bad_shape,bad_shape");
});

test("FG-9: gradeFigures finds money, percents and dates in why, headline, note_hook and magnitude fields", () => {
  const { figures } = gradeFigures({
    why: "Order of $1.4M, up 12% on May 11, 2026.",
    headline: "Testco wins €3 million grant",
    note_hook: "Watch the 40 bps margin step",
    magnitude_usd: 1400000,
    magnitude_pct_of_base: 2.8,
  });
  const kinds = figures.map((f) => `${f.field}:${f.kind}`);
  assert.deepEqual(kinds, ["why:money", "why:pct", "why:date", "headline:money", "note_hook:pct", "magnitude_usd:money", "magnitude_pct:pct"]);
  assert.equal(figures[0].text, "$1.4M");
  assert.equal(figures[3].cur, "EUR");
  // Numeric strings in the magnitude fields count, as the server stores them.
  const s = gradeFigures({ score: 70, why: "a contract award", magnitude_usd: "280000000", magnitude_pct: "2.5" }).figures;
  assert.deepEqual(s.map((f) => [f.field, f.value]), [["magnitude_usd", 280000000], ["magnitude_pct", 2.5]]);
  assert.deepEqual(gradeFigures({ why: "x", magnitude_usd: "", magnitude_pct: "n/a" }).figures, []);
});

test("FG-10: never form names, Item numbers, quarters, years alone or bare counts", () => {
  const { figures } = gradeFigures({ why: "Filed an 8-K under Item 2.02 for Q3 2026 and FY2025; 1,400 units; in 2026." });
  assert.deepEqual(figures, []);
});

test("FG-11: dedupe and the cap of 12", () => {
  const why = Array.from({ length: 20 }, (_, i) => `$${i + 1} million`).join(", ") + " and $1 million again";
  const r = gradeFigures({ why });
  assert.equal(r.figures.length, 12);
  assert.equal(r.over, 8);
  const d = gradeFigures({ why: "$5 million and $5 million", magnitude_usd: 5000000 });
  assert.equal(d.figures.length, 2, "the magnitude field is kept apart from the text");
});

test("FG-12: cover tolerance (a rounded $1.4M covers 1,412,500; $1M does not)", () => {
  const fact = (v) => ({ kind: "usd", value: v, quote: "orders worth $1,412,500 at the depot", src: "excerpt" });
  const fig = (why) => gradeFigures({ why }).figures;
  assert.equal(coverFigures(fig("a $1.4M order"), [fact(1412500)]).uncovered.length, 0);
  assert.equal(coverFigures(fig("a $1M order"), [fact(1412500)]).uncovered.length, 1);
  assert.equal(coverFigures(fig("up 12.1%"), [{ kind: "pct", value: 12, quote: "rose 12% at depots", src: "excerpt" }]).uncovered.length, 0);
  assert.equal(coverFigures(fig("up 12.2%"), [{ kind: "pct", value: 12, quote: "rose 12% at depots", src: "excerpt" }]).uncovered.length, 1);
  assert.equal(coverFigures(fig("on May 11"), [{ kind: "date", value: "2026-05-11", quote: "signed on May 11, 2026", src: "excerpt" }]).uncovered.length, 0);
  assert.equal(coverFigures(fig("on May 12"), [{ kind: "date", value: "2026-05-11", quote: "signed on May 11, 2026", src: "excerpt" }]).uncovered.length, 1);
});

test("FG-13: sheet bases parse as USD; ratio_pct from a base ends derived", () => {
  assert.equal(baseLineValue("base_usd: 50600000"), 50600000);
  assert.equal(baseLineValue("base_usd: 50_600_000             # B: synthetic"), 50600000);
  assert.equal(baseLineValue("base_usd: 50,600,000"), 50600000);
  assert.equal(baseLineValue("base_usd: 50.6e6 # B"), 50600000);
  assert.equal(baseLineValue("base_usd: 5e9"), 5e9);
  assert.equal(baseLineValue("base_usd: 50.600.000"), null);
  assert.equal(baseLineValue("base_cad: 500"), null);
  const texts = [
    text("Testco won orders worth $1.4 million at the river depot."),
    text("base_usd: 50_600_000             # B: synthetic", { trust: "rule", kind: "base" }),
  ];
  const facts = [
    { kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt" },
    { kind: "usd", value: 50600000, quote: "base_usd: 50_600_000", src: "sheet" },
    { kind: "pct", value: 2.8, src: "calc", calc: "ratio_pct", from: [0, 1] },
  ];
  assert.deepEqual(judgeAll(facts, texts), ["verified", "verified_base", "derived"]);
  assert.deepEqual(judgeAll(facts.slice(0, 2), texts), ["verified", "rule_text"], "a base fact not used by a calc is rule text");
  // The rule text's own kind label does not matter: the base line does.
  for (const kind of ["sheet", undefined]) {
    const relabelled = [texts[0], text("base_usd: 50_600_000             # B: synthetic", { trust: "rule", kind })];
    assert.deepEqual(judgeAll(facts, relabelled), ["verified", "verified_base", "derived"], String(kind));
  }
});

test("FG-14: 40 mm and 300 mm give no figure", () => {
  assert.deepEqual(gradeFigures({ why: "a 40 mm lens and a 300 mm part and a 40mm rail" }).figures, []);
  assert.equal(vc({ kind: "usd", value: 40e6 }, "a 40 mm lens"), "mismatch");
});

test("FG-15: dates: ambiguous day and month, ordinals, day ranges", () => {
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on 05/11/2026 at depots"), "partial");
  assert.equal(vc({ kind: "date", value: "2026-11-05" }, "signed on 05/11/2026 at depots"), "partial");
  assert.equal(vc({ kind: "date", value: "2026-05-25" }, "signed on 05/25/2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-25" }, "signed on 25/05/2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-05" }, "signed on 05/05/2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on May 11th, 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "signed on 11th May 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-14" }, "held May 11–14, 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-11" }, "held May 11–14, 2026 at depots"), "ok");
  assert.equal(vc({ kind: "date", value: "2026-05-12" }, "held May 11–14, 2026 at depots"), "mismatch");
});

test("FG-16: a count never covers a money figure", () => {
  const fig = gradeFigures({ why: "a $3.2M order" }).figures;
  const count = { kind: "count", value: 3200000, quote: "delivered 3.2 million parts", src: "excerpt" };
  assert.equal(coverFigures(fig, [count]).uncovered.length, 1);
  const unmarked = { kind: "usd", value: 3200000, quote: "orders of 3.2 million units", src: "excerpt" };
  assert.equal(coverFigures(fig, [unmarked]).uncovered.length, 1, "a marked figure needs a marked quote");
  const marked = { kind: "usd", value: 3200000, quote: "orders of $3.2 million units", src: "excerpt" };
  assert.equal(coverFigures(fig, [marked]).uncovered.length, 0);
  const plain = gradeFigures({ why: "about 3.2 million in orders" }).figures;
  assert.equal(coverFigures(plain, [unmarked]).uncovered.length, 0, "an unmarked figure takes any money fact");
});

test("FG-17: calc unit rules", () => {
  const t = [text("Testco won orders worth $1.4 million and grants worth $0.6 million; the fleet of 200 units grew 10% here.")];
  const a = { kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt" };
  const b = { kind: "usd", value: 600000, quote: "grants worth $0.6 million; the fleet", src: "excerpt" };
  const n = { kind: "count", value: 200, quote: "the fleet of 200 units grew", src: "excerpt" };
  const p = { kind: "pct", value: 10, quote: "units grew 10% here", src: "excerpt" };
  assert.equal(judgeAll([a, b, { kind: "usd", value: 840000000000, src: "calc", calc: "mul", from: [0, 1] }], t)[2], "derived_unverified");
  assert.equal(judgeAll([a, n, { kind: "usd", value: 1400200, src: "calc", calc: "sum", from: [0, 1] }], t)[2], "derived_unverified");
  assert.equal(judgeAll([a, n, { kind: "pct", value: 7000, src: "calc", calc: "ratio_pct", from: [0, 1] }], t)[2], "derived_unverified");
  assert.equal(judgeAll([a, p, { kind: "usd", value: 140000, src: "calc", calc: "mul", from: [0, 1] }], t)[2], "derived");
  const eur = { kind: "money", cur: "EUR", value: 600000, quote: "grants worth €0.6 million at sea", src: "excerpt" };
  const t2 = [text("Testco won orders worth $1.4 million and grants worth €0.6 million at sea.")];
  assert.equal(judgeAll([a, eur, { kind: "usd", value: 2000000, src: "calc", calc: "sum", from: [0, 1] }], t2)[2], "derived_unverified");
  // A money result of mul covers magnitude_usd but never a why figure.
  const facts = [a, n, { kind: "usd", value: 280000000, src: "calc", calc: "mul", from: [0, 1] }];
  const verdicts = judgeFacts(facts, { texts: t, findQuote, foldText });
  assert.equal(verdicts[2].verdict, "derived");
  const figs = gradeFigures({ why: "a $280 million programme", magnitude_usd: 280000000 }).figures;
  const { covered } = coverFigures(figs, facts, verdicts);
  assert.deepEqual(covered, [-1, 2]);
});

test("FG-18: a sheet figure quoted for an item figure is rule_text and the figure stays unquoted", () => {
  const texts = [
    text("Testco opened a depot by the river."),
    text("base_usd: 50_600_000             # B: synthetic", { trust: "rule", kind: "base" }),
    text("Testco targets revenue of $50.6 million in its plan.", { trust: "rule", kind: "sheet" }),
  ];
  const facts = [{ kind: "usd", value: 50600000, quote: "targets revenue of $50.6 million in its plan", src: "sheet" }];
  const verdicts = judgeFacts(facts, { texts, findQuote, foldText });
  assert.equal(verdicts[0].verdict, "rule_text");
  assert.ok(!QUOTED.includes("rule_text") && !COVERING.includes("rule_text"));
  const figs = gradeFigures({ why: "a $50.6M revenue base" }).figures;
  assert.equal(coverFigures(figs, facts, verdicts).uncovered.length, 1);
});

test("FG-19: verified_unseen is counted apart", () => {
  const texts = [
    text("Testco opened a depot by the river.", { kind: "excerpt", seen: 1 }),
    text("Later in the filing Testco won orders worth $2.2 million at sea.", { kind: "doc", seen: 0 }),
  ];
  const facts = [{ kind: "usd", value: 2200000, quote: "won orders worth $2.2 million at sea", src: "page" }];
  const v = judgeFacts(facts, { texts, findQuote, foldText });
  assert.equal(v[0].verdict, "verified_unseen");
  assert.equal(v[0].seen, 0);
  assert.ok(QUOTED.includes("verified_unseen") && COVERING.includes("verified_unseen"));
  const calc = judgeFacts([...facts, { kind: "usd", value: 4400000, src: "calc", calc: "sum", from: [0, 0] }], { texts, findQuote, foldText });
  assert.equal(calc[1].verdict, "derived");
  assert.equal(calc[1].rests_on_unseen, true);
});

test("FG-20: a 60,000-digit run is skipped by the linear scanner", () => {
  const s = `a ${"9".repeat(60_000)} b and $5 million here`;
  const t0 = performance.now();
  const ex = textExpressions(s);
  assert.ok(performance.now() - t0 < 200);
  assert.deepEqual(ex.map((e) => [e.kind, e.value]), [["money", 5e6]]);
  const t1 = performance.now();
  textExpressions("1,".repeat(30_000) + "1.".repeat(30_000));
  assert.ok(performance.now() - t1 < 200);
  assert.deepEqual(textExpressions(`${"1".repeat(41)}%`), []);
  assert.equal(textExpressions(`${"1".repeat(40)}%`)[0].kind, "pct");
});

test("bare quotes and figureFound", () => {
  const C = foldText("won $3 million in grants").C;
  const e = textExpressions(C)[0];
  assert.equal(isBare(C, e), false);
  assert.equal(isBare(foldText("$3 million usd").C, textExpressions("$3 million usd")[0]), true);
  const fig = gradeFigures({ why: "a $3M grant" }).figures[0];
  assert.equal(figureFound(fig, e), true);
  assert.equal(figureFound(fig, textExpressions("€3 million")[0]), false);
});

test("judgeFacts: grader text never verifies; not found and no text", () => {
  const texts = [
    text("Testco opened a depot by the river."),
    text("The grader read that Testco won orders worth $9 million at sea.", { trust: "grader", kind: "grader" }),
  ];
  const f = { kind: "usd", value: 9e6, quote: "won orders worth $9 million at sea", src: "page" };
  assert.equal(judgeAll([f], texts)[0], "grader_only");
  assert.equal(judgeAll([{ ...f, quote: "orders worth $8 million nowhere" }], texts)[0], "not_found");
  assert.equal(judgeFacts([{ ...f, quote: "orders worth $8 million nowhere" }], { texts, findQuote, foldText, noText: true })[0].verdict, "no_text");
  const computed = [text("Total awards: $4.5 million across 3 lines", { trust: "computed", kind: "autonomy" })];
  assert.equal(judgeAll([{ kind: "usd", value: 4.5e6, quote: "Total awards: $4.5 million across", src: "autonomy" }], computed)[0], "computed_text");
  const boom = () => { throw new Error("x"); };
  assert.deepEqual(judgeFacts([f], { texts, findQuote: boom, foldText }).map((v) => v.verdict), ["error"]);
});
