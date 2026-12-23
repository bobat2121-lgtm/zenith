// feed/src/terms.js: which rows a subscription's words let through. Made-up names only.
import test from "node:test";
import assert from "node:assert/strict";
import { termsOf } from "../feed/src/terms.js";

const has = (term, title, body = null) => termsOf(JSON.stringify([term]))({ title, body });
const finds = (term, ...texts) => { for (const t of texts) assert.equal(has(term, t), true, `${term} in ${JSON.stringify(t)}`); };
const leaves = (term, ...texts) => { for (const t of texts) assert.equal(has(term, t), false, `${term} in ${JSON.stringify(t)}`); };

test("a term is a whole word or words, in any case, with its plural and its possessive", () => {
  finds("Synthco", "SYNTHCO wins", "Synthco", "a deal for synthco.", "Synthco's award", "Synthco\u2019s award", "the Synthcos", "(Synthco)", "[Synthco]", "\u201cSynthco\u201d", "'Synthco'",
    "Synthco/Testco", "Synthco-led team", "pre-Synthco", "https://example.com/synthco/news", "Synthco\nwins", "Synthco\u2122 wins", "Synthco\u00ae wins", "Synthco\u00a0Inc",
    "Synthco\u00b9 said", "Synthco\u00b2\u2070 said", "Synthco\u2074, Testco\u00b3", "Synthco\u2019s\u2079 award");
  leaves("Synthco", "Synthcolor wins", "Biosynthco", "Synthco2", "2Synthco", "Synth co", "nothing", "");
  finds("Tst Box", "two Tst boxes", "TST BOX");
  leaves("Tst Box", "Tst boxer", "Tst big box");
  finds("AI", "AI spending", "the AI", "gen-AI");
  leaves("AI", "said", "maintain", "AIR");
  finds("7", "7 of them");
  leaves("7", "17", "7th", "2027");
});

test("signs: a dot, dash, comma, bracket or leading $ makes no difference; neither do accents, wide letters or soft hyphens", () => {
  finds("Tst Inc.", "Tst, Inc wins", "TST INC. wins", "(Tst Inc)", "Tst  Inc", "Tst Inc");
  finds("Tst-Box", "Tst Box", "Tst\u2010Box", "Tst\u2013Box", "TST-BOXES");
  finds("Tst Box", "Tst-Box");
  finds("$TST", "$TST up", "TST up", "(NYSE: TST)");
  leaves("$TST", "TSTX", "XTST");
  finds("Tst (Holdings), Inc.", "Tst Holdings Inc");
  finds("Caf\u00e9 Tst", "CAFE TST", "cafe\u0301 tst", "Caf\u00e9 Tst");
  finds("Cafe Tst", "Caf\u00e9 Tst");
  finds("Synthco", "Syn\u00adthco", "\uff33\uff39\uff2e\uff34\uff28\uff23\uff2f");
  finds("O'Tst", "OTST", "O\u2019Tst", "o'tst's");
});

test("& reads as and, however it arrives", () => {
  finds("A&B Tst", "A&B Tst", "A & B Tst", "A&amp;B Tst", "A and B Tst", "A &AMP; B TST");
  finds("A and B Tst", "A&B Tst", "A&amp;B Tst");
  finds("A&amp;B Tst", "A & B Tst");
  leaves("A&B Tst", "AB Tst", "A B Tst");
});

test("a term whose signs say something is looked for as written", () => {
  finds("C++", "in c++ now", "C++17");
  leaves("C++", "vitamin C", "C + +", "plan C");
  finds("50% off_", "now 50% OFF_x");
  leaves("50% off_", "50 off");
  finds("Tst!", "tst! wins");
  leaves("Tst!", "Tst wins");
  finds("Tst&Co!", "TST&amp;CO!");
  finds("US$", "US$5");
  finds("Tst\u00b2", "TST\u00b2 wins");
  leaves("Tst\u00b2", "Tst wins");
  for (const t of ["...", "-", "$", "*"]) { finds(t, `a ${t} b`); leaves(t, "a b"); }
});

test("a trailing * keeps a stem; the start is still the start of a word", () => {
  finds("robot*", "robots", "Robotics", "a robot", "robo-Robotic", "robot's");
  leaves("robot*", "microrobots", "robo");
  finds("Tst Box*", "tst-boxing");
  finds("C++*", "C++20");
});

test("Han, Kana and Hangul are found anywhere", () => {
  finds("\u8bd5\u9a8c\u673a\u5668", "\u4e00\u5bb6\u8bd5\u9a8c\u673a\u5668\u516c\u53f8");
  finds("\u30c6\u30b9\u30c8", "\u65b0\u30c6\u30b9\u30c8\u793e", "\uff83\uff7d\uff84"); // half-width too
  finds("\uc2dc\ud5d8", "\ud55c\uad6d\uc2dc\ud5d8\uc0ac");
  leaves("\u8bd5\u9a8c\u673a\u5668", "\u8bd5\u9a8c");
});

test("any one term is enough, in the title or the text, and never across the two", () => {
  const f = termsOf('["Synthco", " Tst Box ", "", 7]');
  assert.deepEqual([f({ title: "Synthco", body: null }), f({ title: null, body: "a tst box" }), f({ title: "Tst", body: "Box" }), f({ title: null, body: null }), f({})], [true, true, false, false, false]);
  assert.equal(has("C++", "C+", "+"), false);
});

test("no usable word means everything", () => {
  for (const v of [null, undefined, "", "[]", '["", " "]', "not json", "{}", "null", "[7]"]) assert.equal(termsOf(v), null, String(v));
});
