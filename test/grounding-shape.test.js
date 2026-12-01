// The grade shape check and the banner reader (worker/src/grounding-shape.js).
//   GS-1..8  every shape rule of the fields contract; readBanner accepts only the
//            banner's keys and values; messages are short, few and never quote
//   GS-9     why_type, quote_lines, quote_gap are errors, never notes
//   GS-10    readBanner refusals
//   GS-11    a spaced bar is quote_lines; a bare bar is not
//   GS-12    empty parts accepted; a min_score key refused
import test from "node:test";
import assert from "node:assert/strict";
import {
  readBanner, checkGrade, asksFacts, NOTE_ONLY, FACTS_MAX, QUOTE_MAX, RULES_MAX, SOURCE_TEXT_MAX, FACT_KINDS, FACT_SRCS, CALC_OPS, RULE_ID_RE,
} from "../worker/src/grounding-shape.js";
import { foldText, findQuote } from "../worker/src/quote-match.js";
import { judgeFacts } from "../worker/src/grade-figures.js";
import { text } from "./helpers/syn-quotes.js";

const BANNER = { v: 1, parts: ["facts", "rules"], check: "hold" };
const grade = (extra = {}) => ({ item_id: "1", score: 72, why: "Testco won a depot order.", flags: ["reason:material"], ...extra });
const fact = (extra = {}) => ({ kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt", ...extra });
const codes = (r) => r.errors.map((e) => e.split(":")[0]);
const errs = (g) => codes(checkGrade(g, BANNER));

test("GS-1: facts is a list of at most 8 objects", () => {
  assert.deepEqual(errs(grade({ facts: [] })), []);
  assert.deepEqual(errs(grade({ facts: null })), []);
  assert.deepEqual(errs(grade({ facts: "x" })), ["facts_type"]);
  assert.deepEqual(errs(grade({ facts: Array.from({ length: FACTS_MAX }, () => fact()) })), []);
  assert.deepEqual(errs(grade({ facts: Array.from({ length: FACTS_MAX + 1 }, () => fact()) })), ["facts_count"]);
  assert.deepEqual(errs(grade({ facts: [5] })), ["fact_type"]);
});

test("GS-2: kind, cur and value", () => {
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "weight" })] })), ["fact_kind"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "money", cur: "EUR" })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "money" })] })), ["fact_cur"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "money", cur: "USD" })] })), ["fact_cur"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "money", cur: "eur" })] })), ["fact_cur"]);
  // cur is required only for kind money; on another kind it is ignored, never held.
  assert.deepEqual(errs(grade({ facts: [fact({ cur: "EUR" })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "usd", cur: "USD" })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ value: -1 })] })), ["fact_value"]);
  assert.deepEqual(errs(grade({ facts: [fact({ value: "1400000" })] })), ["fact_value"]);
  assert.deepEqual(errs(grade({ facts: [fact({ value: Infinity })] })), ["fact_value"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "pct", value: -5 })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "pct", value: -1001 })] })), ["fact_value"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "pct", value: 100001 })] })), ["fact_value"]);
  for (const v of ["2026", "2026-05", "2026-05-11", "2024-02-29"]) assert.deepEqual(errs(grade({ facts: [fact({ kind: "date", value: v })] })), [], v);
  for (const v of ["2026-13", "2026-02-30", "2025-02-29", "26-05-11", 2026, "2026/05/11"]) assert.deepEqual(errs(grade({ facts: [fact({ kind: "date", value: v })] })), ["fact_value"], String(v));
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "party", value: "Example Agency" })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "party", value: "X" })] })), ["fact_value"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "party", value: "Example\nAgency" })] })), ["fact_value"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "party", value: "x".repeat(81) })] })), ["fact_value"]);
});

test("GS-3: quote length and presence", () => {
  assert.deepEqual(errs(grade({ facts: [fact({ quote: undefined })] })), ["quote_missing"]);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: 12 })] })), ["quote_type"]);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "x" })] })), ["quote_length"]);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "  x  " })] })), ["quote_length"]);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "x".repeat(QUOTE_MAX) })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "x".repeat(QUOTE_MAX + 1) })] })), ["quote_length"]);
  for (const bad of ["a\u0001b", "a\u0090b", "a‮b", "a⁦b", "a�b", "a\ud800b"]) {
    assert.deepEqual(errs(grade({ facts: [fact({ quote: `orders ${bad} here` })] })), ["quote_chars"], JSON.stringify(bad));
  }
});

test("GS-4: src, calc and from", () => {
  assert.deepEqual(errs(grade({ facts: [fact({ src: "web" })] })), ["fact_src"]);
  for (const s of FACT_SRCS.filter((x) => x !== "calc")) assert.deepEqual(errs(grade({ facts: [fact({ src: s })] })), [], s);
  const calc = (extra) => ({ kind: "pct", value: 2.8, src: "calc", calc: "ratio_pct", from: [0, 1], ...extra });
  const two = [fact(), fact({ value: 50600000, quote: "base_usd: 50600000", src: "sheet" })];
  assert.deepEqual(errs(grade({ facts: [...two, calc()] })), []);
  for (const op of CALC_OPS) {
    const from = op === "sum" ? [0, 1] : [0, 1];
    assert.deepEqual(errs(grade({ facts: [...two, calc({ calc: op, from })] })), [], op);
  }
  assert.deepEqual(errs(grade({ facts: [...two, calc({ calc: "pow" })] })), ["fact_calc"]);
  assert.deepEqual(errs(grade({ facts: [...two, calc({ from: [0, 2] })] })), ["fact_from"]);
  assert.deepEqual(errs(grade({ facts: [...two, calc({ from: [0] })] })), ["fact_from"]);
  assert.deepEqual(errs(grade({ facts: [...two, calc({ calc: "sum", from: [0, 1, 0, 1, 0] })] })), ["fact_from"]);
  assert.deepEqual(errs(grade({ facts: [fact({ kind: "date", value: "2026" }), fact(), calc({ from: [0, 1] })] })), ["fact_from"]);
  assert.deepEqual(errs(grade({ facts: [...two, calc({ kind: "date", value: "2026" })] })), ["fact_calc"]);
  assert.deepEqual(errs(grade({ facts: [fact({ calc: "sum" })] })), ["fact_calc"]);
});

test("GS-5: rules", () => {
  assert.deepEqual(errs(grade({ rules: ["core:4.2.1", "floor:order", "rung:money", "reason:material", "sheet:TST", "sheet:TST:materiality-bases"] })), []);
  assert.deepEqual(errs(grade({ rules: ["peers", "aux:3"] })), []);
  assert.deepEqual(errs(grade({ rules: "core:4" })), ["rules_type"]);
  assert.deepEqual(errs(grade({ rules: Array(RULES_MAX + 1).fill("peers") })), ["rules_count"]);
  for (const bad of ["core:", "Core:4", "floor:Order", "sheet:tst", "sheet:TST:Bases", "peer", 5, `floor:${"a".repeat(41)}`]) {
    assert.deepEqual(errs(grade({ rules: [bad] })), ["rule_id"], String(bad));
  }
  assert.ok(RULE_ID_RE.test("core:12.3.4.5A") && !RULE_ID_RE.test("core:123"));
});

test("GS-6: sources", () => {
  const src = (extra) => ({ url: "https://example.com/release", text: "x".repeat(40), ...extra });
  assert.deepEqual(errs(grade({ sources: [src()] })), []);
  assert.deepEqual(errs(grade({ sources: [src(), src()] })), ["sources_count"]);
  assert.deepEqual(errs(grade({ sources: src() })), ["sources_type"]);
  assert.deepEqual(errs(grade({ sources: [src({ url: "ftp://example.com/x" })] })), ["source_url"]);
  assert.deepEqual(errs(grade({ sources: [src({ url: `https://example.com/${"a".repeat(300)}` })] })), ["source_url"]);
  assert.deepEqual(errs(grade({ sources: [src({ text: "short" })] })), ["source_text"]);
  assert.deepEqual(errs(grade({ sources: [src({ text: "x".repeat(SOURCE_TEXT_MAX + 1) })] })), ["source_text"]);
});

test("GS-7: readBanner accepts only the banner's keys and values", () => {
  assert.deepEqual(readBanner({ v: 1, parts: ["cut", "more", "raises", "facts", "rules"], check: "hold" }), { v: 1, parts: ["cut", "more", "raises", "facts", "rules"], check: "hold" });
  assert.deepEqual(readBanner({ v: 1, parts: ["facts"] }), { v: 1, parts: ["facts"] });
  assert.deepEqual(readBanner({ v: 1, parts: ["raises"], check: "note" }), { v: 1, parts: ["raises"], check: "note" });
  for (const bad of [null, [], "x", { v: "1", parts: [] }, { v: 1.5, parts: [] }, { v: 1 }, { parts: [] }, { v: 1, parts: [1] },
    { v: 1, parts: ["facts"], check: true }, { v: 1, parts: ["facts"], check: "HOLD" }, Object.create({ v: 1, parts: [] })]) {
    assert.equal(readBanner(bad), null, JSON.stringify(bad));
  }
  const b = { v: 1, parts: ["facts"] };
  const r = readBanner(b);
  r.parts.push("rules");
  assert.deepEqual(b.parts, ["facts"], "a copy is returned");
});

test("GS-8: at most 3 messages, each at most 200 characters, never quoting the text", () => {
  const secret = "SYNSECRETQUOTE";
  const bad = Array.from({ length: 8 }, () => fact({ quote: `${secret}\n${"y".repeat(300)}`, kind: "weight" }));
  const r = checkGrade(grade({ facts: bad, rules: ["bad id"], sources: "x", why: 5 }), BANNER);
  assert.equal(r.errors.length, 3);
  for (const m of r.errors) {
    assert.ok(m.length <= 200);
    assert.ok(!m.includes(secret));
  }
  const all = [];
  const many = grade({
    why: 5,
    facts: [fact({ quote: "x".repeat(300) }), fact({ quote: "a\nb" }), fact({ quote: "a … b" }), fact({ kind: "money" }), fact({ src: "web" }),
      fact({ quote: "a\u0001b" }), fact({ value: -2 }), fact({ quote: undefined })],
    rules: [5], sources: [{ url: "x", text: "y" }],
  });
  for (let k = 0; k < 8; k++) all.push(...checkGrade({ ...many, facts: many.facts.slice(k, k + 1) }, BANNER).errors);
  for (const m of all) assert.doesNotMatch(m, /reach|auth|API|rubric/i, m);
  assert.ok(Array.isArray(NOTE_ONLY) && NOTE_ONLY.includes("figure_unquoted"));
  assert.deepEqual([...FACT_KINDS], ["usd", "money", "pct", "count", "date", "party"]);
});

test("GS-9: why_type, quote_lines and quote_gap are errors, never notes", () => {
  assert.deepEqual(errs(grade({ why: 5 })), ["why_type"]);
  assert.deepEqual(errs(grade({ why: { a: 1 } })), ["why_type"]);
  assert.deepEqual(errs(grade({ why: null })), ["why_type"]);
  const noWhy = grade();
  delete noWhy.why;
  assert.deepEqual(errs(noWhy), [], "an absent why is not a shape problem here");
  for (const q of ["orders\nworth $5 million", "orders\rworth", "orders worth", "orders worth", "orders\u0085worth", "orders\u000bworth", "orders\u000cworth", "| orders worth $5 million", "  | orders worth $5 million"]) {
    const r = checkGrade(grade({ facts: [fact({ quote: q })] }), BANNER);
    assert.deepEqual(codes(r), ["quote_lines"], JSON.stringify(q));
    assert.ok(!r.notes.some((n) => n.startsWith("quote_lines")));
  }
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "orders worth … $5 million" })] })), ["quote_gap"]);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "orders worth…$5 million" })] })), []);
});

test("GS-10: readBanner refusals", () => {
  for (const bad of [
    { v: 2, parts: [] },
    { v: 1, parts: "facts" },
    { v: 1, parts: ["facts", "quotes"] },
    { v: 1, parts: ["facts", "facts"] },
    { v: 1, parts: ["rules", "facts"] },
    { v: 1, parts: [], check: "block" },
    { v: 1, parts: [], guide: "abc" },
    { v: 1, parts: [], caps: {} },
  ]) assert.equal(readBanner(bad), null, JSON.stringify(bad));
});

test("GS-11: a spaced bar is quote_lines; a bar without spaces is not", () => {
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "orders worth | $5 million" })] })), ["quote_lines"]);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "orders worth|$5 million" })] })), []);
  assert.deepEqual(errs(grade({ facts: [fact({ quote: "orders worth |$5 million" })] })), []);
});

test("GS-12: empty parts accepted; a min_score key refused", () => {
  assert.deepEqual(readBanner({ v: 1, parts: [] }), { v: 1, parts: [] });
  assert.equal(readBanner({ v: 1, parts: ["facts"], min_score: 40 }), null);
});

test("notes: figures without a fact, more not offered, rules missing, quotes not shown", () => {
  const g = grade({ why: "Testco won a $1.4M order and a €3 million grant, up 12%.", magnitude_usd: 1400000, facts: [fact()], rules: [] });
  const r = checkGrade(g, BANNER);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.notes.map((n) => n.split(":")[0]), ["figure_unquoted", "figure_unquoted", "rules_missing"]);
  assert.ok(r.notes[0].endsWith(" :: €3 million"));
  assert.equal(r.uncovered.length, 2);
  assert.equal(r.figures.length, 4);
  assert.deepEqual(checkGrade(g, { v: 1, parts: ["rules"] }).notes, ["rules_missing: add the ids of the rules applied to this grade"]);
  assert.deepEqual(checkGrade(g, null).notes, [], "no banner: shape only");
  const dup = { ...g, score: null, band: "duplicate" };
  assert.equal(checkGrade(dup, BANNER).notes.length, 0);
  assert.equal(asksFacts(dup), false);
  assert.equal(asksFacts(grade()), false, "no figure, no ask");
  assert.equal(asksFacts(g), true);
  const more = checkGrade(grade({ facts: [fact({ src: "more" })] }), { v: 1, parts: ["facts"] });
  assert.deepEqual(more.notes.map((n) => n.split(":")[0]), ["more_not_in_banner"]);
  const shownR = checkGrade(grade({ facts: [fact(), fact({ src: "title" })] }), BANNER, { shown: (q, src) => src === "title" });
  assert.deepEqual(shownR.notes.filter((n) => n.startsWith("quote_not_shown")), ["quote_not_shown: facts[0].quote is not in the excerpt text this claim printed"]);
  const mag = checkGrade(grade({ why: "A depot order.", magnitude_pct_of_base: 2.8 }), BANNER);
  assert.deepEqual(mag.notes, ["figure_unquoted: magnitude_pct has no pct fact :: magnitude_pct", "rules_missing: add the ids of the rules applied to this grade"]);
  for (const n of [...r.notes, ...more.notes, ...shownR.notes, ...mag.notes]) {
    assert.ok(NOTE_ONLY.includes(n.split(":")[0]));
    assert.ok(n.length <= 200);
    assert.doesNotMatch(n.split(" :: ")[0], /reach|auth|API|rubric/i);
  }
  const bar = checkGrade(grade({ why: "won |$5 million| order" }), { v: 1, parts: ["facts"] });
  assert.ok(bar.notes[0].endsWith(":: $5 million"));
  assert.ok(!bar.notes[0].split(" :: ")[1].includes("|"));
});

test("the contract examples hold two words besides their figure and verify", () => {
  const facts = [
    { kind: "usd", value: 1400000, quote: "won orders worth $1.4 million", src: "excerpt" },
    { kind: "usd", value: 50600000, quote: "base_usd: 50600000", src: "sheet" },
    { kind: "pct", value: 2.8, src: "calc", calc: "ratio_pct", from: [0, 1] },
    { kind: "date", value: "2026-05-11", quote: "signed the contract on May 11, 2026", src: "title" },
    { kind: "party", value: "Example Agency", quote: "awarded by the Example Agency", src: "excerpt" },
  ];
  const g = grade({ why: "Testco won orders worth $1.4 million, 2.8% of its base, signed May 11, 2026.", facts, rules: ["core:4.2.1", "floor:order", "sheet:TST:materiality-bases"] });
  const r = checkGrade(g, BANNER);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.notes, []);
  const texts = [
    text("Testco signed the contract on May 11, 2026"),
    text("Testco won orders worth $1.4 million, awarded by the Example Agency."),
    text("base_usd: 50600000 # B", { trust: "rule", kind: "base" }),
  ];
  const v = judgeFacts(facts, { texts, findQuote, foldText }).map((x) => x.verdict);
  assert.deepEqual(v, ["verified", "verified_base", "derived", "verified", "verified"]);
});

test("checkGrade never throws", () => {
  assert.deepEqual(checkGrade(null, BANNER).errors, ["grade_type: a grade must be an object"]);
  const hostile = { get facts() { throw new Error("x"); }, score: 1 };
  const r = checkGrade(hostile, BANNER);
  assert.deepEqual(r.errors, []);
});
