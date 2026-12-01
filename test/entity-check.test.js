// Entity check (worker/src/entity-check.js) on synthetic sheets for TST and TS2,
// plus counts over the bundle (no name or term is printed).
//   EN-1..8  named, guarded, trap_only, absent, off_entity; case rules; trap
//            alternatives; cashtag and exchange forms; aux names; no pattern
//            from text; every bundled ticker has a strong name
//   EN-9..12 product_only, a name inside a trap, named_doc_only, routed_only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { entityCheck, namesFor, frontList, findName } from "../worker/src/entity-check.js";
import { COMPANIES, COVERED_NAMES } from "../worker/src/rubric.generated.js";
import { frontMatter } from "../worker/src/calendar.js";
import { text, SYN_SOURCES, SYN_SHEETS } from "./helpers/syn-quotes.js";

const check = (body, extra = {}) => entityCheck({ ticker: "TST", texts: [text(body, { kind: "title" })], sources: SYN_SOURCES, ...extra }).verdict;

test("EN-1: named, absent, no_text, off_entity", () => {
  assert.equal(check("Testco Robotics wins a depot order"), "named");
  assert.equal(check("TESTCO ROBOTICS, INC. wins"), "named", "covered names fold case");
  assert.equal(check("An unrelated depot opens"), "absent");
  assert.equal(entityCheck({ ticker: "TST", texts: [], sources: SYN_SOURCES }).verdict, "no_text");
  assert.equal(entityCheck({ ticker: "TST", texts: [text("Testco", { trust: "grader" })], sources: SYN_SOURCES }).verdict, "no_text");
  assert.equal(check("An unrelated depot opens", { reason: "reason:off_entity" }), "off_entity");
  assert.equal(check("Testco wins", { reason: "out_of_scope" }), "off_entity");
  assert.equal(check("Testcorobotics wins"), "absent", "word-bounded");
});

test("EN-2: guarded aliases", () => {
  assert.equal(check("Quillon robot fleet grows"), "guarded");
  assert.equal(check("Testco Legacy Holdings files a note"), "named", "a context note alone is not a guard");
});

test("EN-3: case rules: sensitive and lower", () => {
  assert.equal(check("quillon robot fleet grows"), "absent", "a case-sensitive alias needs its case");
  assert.equal(check("the tstx feed"), "trap_only", "a lower-case trap matches only in lower case");
  assert.equal(check("the TSTX feed"), "absent");
});

test("EN-4: trap alternatives split on | and ' / '", () => {
  assert.equal(check("Testco Pay launches a card"), "trap_only");
  assert.equal(check("Testco Capital buys a bond"), "trap_only");
  assert.equal(check("the testcorp release"), "trap_only");
  assert.equal(check("Testco Pay and Testco Robotics"), "named");
  const n = namesFor("TST", SYN_SOURCES);
  assert.deepEqual(n.traps.map((t) => t.term), ["Testco Capital", "Testco Pay", "Image: TST Corp", "TSTX", "Testcorp", "Sprocket"]);
});

test("EN-5: cashtag and exchange forms (ticker case-sensitive)", () => {
  assert.equal(check("Shares of $TST rose"), "named");
  assert.equal(check("listed as NASDAQ: TST today"), "named");
  assert.equal(check("listed as Nasdaq: TST today"), "named");
  assert.equal(check("listed as NYSE American: TST today"), "named");
  assert.equal(check("listed as nasdaq: tst today"), "absent");
});

test("EN-6: aux names through dedupeKey", () => {
  const aux = (body, a) => entityCheck({ texts: [text(body, { kind: "title" })], aux: a, sources: SYN_SOURCES }).verdict;
  assert.equal(aux("Example Widgets Inc. wins", { entity: "Example Widgets", entity_name: "Example Widgets, Inc." }), "named");
  assert.equal(aux("example widgets wins", { entity: "Example Widgets, Inc.", entity_name: "Other" }), "named");
  assert.equal(aux("nothing here", { entity: "Example Widgets", entity_name: "Other" }), "absent");
  assert.equal(aux("Testco Robotics on depot", { entity: "Example Widgets", entity_name: "Other", covered_ticker: "TST" }, ), "absent");
  assert.equal(entityCheck({ texts: [text("Testco Robotics on depot", { kind: "title" })], reason: "reason:covered_name",
    aux: { entity: "Example Widgets", entity_name: "Other", covered_ticker: "TST" }, sources: SYN_SOURCES }).verdict, "named");
});

test("EN-7: sheet text never becomes a pattern", () => {
  const sheets = { ...SYN_SHEETS, TST: SYN_SHEETS.TST.replace("Testco Pay", "(a+)+$|.*[") };
  const src = { ...SYN_SOURCES, sheets };
  const t0 = performance.now();
  const v = entityCheck({ ticker: "TST", texts: [text(`${"a".repeat(5000)}!`, { kind: "title" })], sources: src }).verdict;
  assert.ok(performance.now() - t0 < 500);
  assert.equal(v, "absent");
  assert.equal(entityCheck({ ticker: "TST", texts: [text("we saw (a+)+$ here", { kind: "title" })], sources: src }).verdict, "trap_only");
  const code = readFileSync(new URL("../worker/src/entity-check.js", import.meta.url), "utf8");
  assert.doesNotMatch(code, /new RegExp/);
});

test("EN-8: over the bundle every ticker has a strong name (counts only)", () => {
  let missing = 0, unparsed = 0;
  for (const t of Object.keys(COMPANIES)) {
    const n = namesFor(t);
    const covered = new Set((COVERED_NAMES[t] || []).map((x) => x.trim()));
    if (!n.strong.some((s) => covered.has(s.term)) && !n.strong.some((s) => !s.term.startsWith("$") && !s.term.includes(`: ${t}`))) missing++;
    const fm = frontMatter(COMPANIES[t]);
    for (const key of ["aliases", "traps", "match_traps"]) {
      if (fm.split("\n").some((l) => l.startsWith(`${key}:`)) && frontList(fm, key).length === 0) unparsed++;
    }
  }
  assert.equal(missing, 0);
  assert.equal(unparsed, 0);
  assert.equal(namesFor(Object.keys(COMPANIES)[0]), namesFor(Object.keys(COMPANIES)[0]), "memoised");
});

test("EN-9: a single-word match term is a product, matched case-sensitively", () => {
  assert.equal(check("the new Widget ships"), "product_only");
  assert.equal(check("the new widget ships"), "absent");
  assert.equal(check("Lifter 5 ships"), "named", "a term with a digit is a name");
  assert.equal(check("TST ships"), "named", "a term with an inner capital is a name");
  assert.equal(check("a Sprocket ships"), "trap_only", "a name equal to a trap term sits inside the trap hit");
  assert.ok(namesFor("TST", SYN_SOURCES).guarded.some((n) => n.term === "Sprocket"), "and is listed as guarded");
  assert.equal(check("the TST team"), "named");
  assert.equal(check("the tst team"), "absent", "a one-word term keeps its case");
});

test("EN-10: a name inside a trap phrase does not count", () => {
  assert.equal(check("Image: TST Corp"), "trap_only");
  assert.equal(check("Image: TST Corp and $TST rose"), "named");
});

test("EN-11: a name only in a stored document is named_doc_only", () => {
  const texts = [text("A depot opens downtown", { kind: "title" }), text("Related: Testco Robotics news", { kind: "doc", seen: 0 })];
  assert.deepEqual(entityCheck({ ticker: "TST", texts, sources: SYN_SOURCES }), { verdict: "named_doc_only", where: "doc" });
  const win = [...texts, text("window: Testco Robotics", { kind: "window" })];
  assert.equal(entityCheck({ ticker: "TST", texts: win, sources: SYN_SOURCES }).verdict, "named");
});

test("EN-12: aux routed name only is routed_only", () => {
  const texts = [text("Example Holdings opens a depot", { kind: "title" })];
  assert.equal(entityCheck({ texts, aux: { entity: "Example Widgets", entity_name: "Example Holdings" }, sources: SYN_SOURCES }).verdict, "routed_only");
  assert.deepEqual(findName("Example Holdings", texts), { found: 1, where: "shown" });
  assert.deepEqual(findName("Nobody Here", texts), { found: 0, where: null });
  assert.deepEqual(findName(null, texts), { found: 0, where: null });
});

test("front matter lists: flow lists, flow maps, block lists", () => {
  const fm = frontMatter(SYN_SHEETS.TS2);
  assert.deepEqual(frontList(fm, "aliases"), ["Second Testco", "Old Testco Trust (pre-2024, closed)", "S2T"]);
  assert.deepEqual(frontList("aliases: {\"Alpha\": \"only with a context\", \"Beta\": \"x, y\"}", "aliases"), [{ term: "Alpha", guard: "only with a context" }, { term: "Beta", guard: "x, y" }]);
  assert.deepEqual(frontList(frontMatter(SYN_SHEETS.TST), "match_traps"), [{ term: "Sprocket", case: "sensitive", rule: "a common word" }]);
  assert.deepEqual(frontList("x: 1", "aliases"), []);
  const n2 = namesFor("TS2", SYN_SOURCES);
  assert.ok(n2.strong.some((s) => s.term === "Old Testco Trust (pre-2024, closed)"));
  assert.ok(!n2.strong.some((s) => s.term === "S2T") || n2.strong.length > 0);
  assert.equal(entityCheck({ ticker: "TS2", texts: [text("Second Testco expands", { kind: "title" })], sources: SYN_SOURCES }).verdict, "named");
  assert.equal(entityCheck({ ticker: "TS2", texts: [text("Second Avenue store", { kind: "title" })], sources: SYN_SOURCES }).verdict, "trap_only");
});

test("entityCheck never throws", () => {
  assert.equal(entityCheck({ ticker: "TST", texts: [{ trust: "worker", kind: "title", get body() { throw new Error("x"); } }], sources: SYN_SOURCES }).verdict, "error");
  assert.equal(entityCheck().verdict, "no_text");
});
