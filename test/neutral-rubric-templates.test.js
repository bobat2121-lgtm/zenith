// The neutral rubric templates (rubric-template/) and scripts/rubric-template.mjs. The search for
// covered names reads its lists when it runs, so this file writes none of them down; the skeleton
// test pins the numbers, rungs, floors and bands the Worker and the grader's steps rely on.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hookJsonImports } from "./helpers/worker-env.js";
import { REPO, TICKERS, SHEET_VALUES, copyFiles, sheetOf, copyRoot, drop, build, bundle, fixture } from "./helpers/neutral-rubric.js";
import { TEMPLATES, readTemplate, renderTemplate, fillTemplate, coveredList } from "../scripts/rubric-template.mjs";
import { loadRubric, frontMatter } from "../scripts/rubric-hash.mjs";
import { parseFloors } from "../worker/src/floors.js";

hookJsonImports();
const { parseBands } = await import("../worker/src/score-bands.js");
const { ruleIndex } = await import("../worker/src/rule-ids.js");
const { REASONS, HEADLINE_TAGS, SEC_FORM_RE } = await import("../worker/src/lib.js");
const { AUX_REASONS } = await import("../worker/src/auxiliary.js");
const read = (p) => readFileSync(join(REPO, p), "utf8").replace(/\r\n/g, "\n");

// --- No covered name ------------------------------------------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const whole = (s) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s)}(?![\\p{L}\\p{N}])`, "u"); // case kept: some tickers are words
// "owner" in any case, also inside a longer name (an underscore joins), but not "ownership".
const OWNER = /owner(?!ship)/i;

// Every name this checkout's own coverage uses: tickers, company names, match terms, own-name phrases, peers.
function privateNames() {
  const live = loadRubric(REPO);
  const own = JSON.parse(read("rubric/own-names.json"));
  const names = new Set([...live.tickers, ...Object.values(live.MATCH).flatMap((m) => m.terms),
    ...Object.values(own.names).flat().map((n) => n.phrase)]);
  for (const md of Object.values(live.companies)) {
    const m = /^name:[ \t]*(.+)$/m.exec(frontMatter(md) || "");
    if (m) names.add(m[1].replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "").trim());
  }
  for (const p of JSON.parse(read("rubric/peers.json"))) {
    const bare = p.name.replace(/\([^()]*\)/g, " ").replace(/\s+/g, " ").trim();
    for (const n of [p.name, bare, ...bare.split(" / ")]) names.add(n.trim());
  }
  names.delete("");
  return [...names];
}
// Ordinary words and symbols the templates use that are also tickers or names somewhere. Covering one
// of them later must not fail this test, so a hit on one is only a note: a single letter, a
// capitalised word whose lower-case form the templates also use ("Target"), or one of these.
const ORDINARY = new Set(`AG API ASCII ATM ATMs B4 B5 BODY CATALYSTS CEO CFO COO CSR CTO DEF DOJ EDGAR EFFECT ET EX GATE HR IDENTITY IPO LOI MOU NASDAQ NAV
  NSE NT NYSE PIPE PIPEs Q3 RPO SC SEC SPAC URL USD VP WARN Aggregates Amendments Announces Anonymous Attribute Audit Blog Ceilings Certifications
  Closing Collapsed Collection Compute Confirm Contamination Credible Denominators Effect Everything Ex Executed Expired Filers Fortune Gate
  Identity Inc Internal Investees Look Meaning Mirror Modifiers Monthly Neutral Offerings Paid Pick Portfolio Precedence Priced Probes Put Quantified
  Recording Remark Required Resolving Statement Takedowns Third Transaction Treat Typical United Universal Unsourced Video Watch
  Webcasts Worker`.split(/\s+/));
// A template's words. The name of a place to fill ({{BASE_USD}}) is not one: a build replaces it.
const wordsOf = (f) => readTemplate(f).replace(/\{\{\w+\}\}/g, " ");
const templateWords = new Set(TEMPLATES.flatMap((f) => wordsOf(f).match(/[\p{L}\p{N}]+/gu)));
const ordinary = (n) => /^\p{Lu}$/u.test(n) || ORDINARY.has(n) || (/^\p{Lu}\p{Ll}+$/u.test(n) && templateWords.has(n.toLowerCase()));
const found = (text, names) => names.filter((n) => whole(n).test(text));
const hits = (text, names) => [...found(text, names).filter((n) => !ordinary(n)), ...(OWNER.test(text) ? ["owner"] : [])];

test("the name search: an ordinary word or symbol is a note, every real name is a hit", () => {
  const text = TEMPLATES.map(wordsOf).join("\n");
  assert.deepEqual(found(text, ["KEYS", "OPEN", "AS", "BASE", "{{"]), [], "a place to fill is no name");
  const words = ["A", "B", "T", "V", "ET", "HR", "API", "SEC", "ATM", "NAV", "PIPE", "IPO", "BODY", "Target", "Lead", "Digest", "Core", "Agency", "Fortune"];
  assert.deepEqual(found(text, words), words, "each is in the templates");
  assert.deepEqual(hits(text, words), []);
  assert.deepEqual(hits("Target Lead and XQZV and Zorblax", ["Target Lead", "XQZV", "Zorblax", "zorblax"]), ["Target Lead", "XQZV", "Zorblax"]);
  // Any other name of this checkout, put into a template, is a hit.
  const names = privateNames().filter((n) => !ordinary(n));
  assert.ok(names.length > 100);
  assert.deepEqual(names.filter((n) => !hits(`${text}\nSuch as ${n} last year.`, [n]).includes(n)), []);
});

test("no template and no bundle built from them names a company, unit, peer or ticker of this checkout, or the owner", (t) => {
  const names = privateNames();
  assert.ok(names.length > 100, "the lists were read");
  // The search works: today's own rubric files fail it, on a ticker, a name and the word.
  for (const f of ["rubric/core.md", "rubric/auxiliary.md"]) {
    const own = hits(read(f), names);
    assert.ok(own.includes("owner") && own.length > 2, `${f} must fail this search`);
  }
  assert.ok(OWNER.test("flag needs_owner") && OWNER.test("The Owner's list") && !OWNER.test("routine ownership filings"));
  for (const f of TEMPLATES) {
    assert.deepEqual(hits(wordsOf(f), names), [], `rubric-template/${f}`);
    const words = found(wordsOf(f), names);
    if (words.length) t.diagnostic(`rubric-template/${f} uses ordinary words that are also covered names; check they are meant as words: ${words.join(", ")}`);
  }

  const root = copyRoot({ worker: true });
  try {
    for (const [script, args] of [["build-rubric.mjs", ["--strict-sheets"]], ["build-calendar.mjs", []], ["build-relations.mjs", []]]) {
      const r = build(root, script, args, { from: root });
      assert.equal(r.status, 0, `${script}: ${r.out}`);
    }
    for (const b of ["rubric", "calendar", "relations"]) {
      assert.ok(bundle(root, b).text.length > 100);
      assert.deepEqual(hits(bundle(root, b).text, names), [], `${b}.generated.js`);
    }
  } finally { drop(root); }
});

// --- The skeleton ---------------------------------------------------------------------------------
const SECTIONS = {
  core: ["1", "2", "3", "4", "4.1", "4.2", "4.2.1", "4.2.2", "4.2.3", "4.2.4", "4.3", "4.4", "4.5", "5", "6", "7", "8", "9", "10", "11", "12", "12.1", "13"],
  aux: ["1", "2", "3", "4", "5", "6", "6a", "7", "8", "13"],
};
const RUNGS = ["control", "results", "money", "permission", "capital", "deal", "proof", "commitment", "people", "product", "legal", "insider", "calendar", "noise", "out_of_scope"];
const FLOORS = { buyout: 90, lead_order: 90, deal_transformational: 90, existence: 85, listing: 85, treasury_sale: 85, results: 80, guidance: 80,
  investor_day: 80, probe: 80, open_item: 80, calendar: 75, neo_ceo_cfo: 75, regulator: 75, selection: 75, capital_big: 75, covered_pair: 75,
  deal_signed: 75, order: 70, small_base: 70, neo: 70, deficiency: 70, key_loss: 70 };
const BANDS = [["lead", 90, 100], ["digest", 70, 89], ["borderline", 40, 69], ["reject", 0, 39]];
const numbers = (md) => [...md.matchAll(/^#{2,4}\s+(\d+(?:\.\d+)*[a-zA-Z]?)\.?\s/gm)].map((m) => m[1]);
const idsOf = (core, aux, prefix) => [...ruleIndex({ core, aux, sheets: {}, reasons: REASONS })].filter((i) => i.startsWith(prefix)).map((i) => i.slice(prefix.length));

test("the skeleton holds: section numbers, rungs, floors, bands, reasons, tags and the covered-list line", () => {
  const files = copyFiles();
  const core = files["rubric/core.md"], aux = files["rubric/auxiliary.md"];
  assert.deepEqual(numbers(core), SECTIONS.core);
  assert.deepEqual(numbers(aux), SECTIONS.aux);
  assert.deepEqual(idsOf(core, aux, "rung:"), RUNGS);
  const floors = parseFloors(core);
  assert.deepEqual(Object.fromEntries(Object.entries(floors).map(([k, v]) => [k, v.floor])), FLOORS);
  assert.deepEqual([floors.calendar.fixed, floors.investor_day.fixed, floors.lead_order.undisclosed], [true, false, 85]);
  for (const md of [core, aux]) {
    const { bands, subzones } = parseBands(md);
    assert.deepEqual(bands.map((b) => [b.band, b.lo, b.hi]), BANDS);
    assert.deepEqual(subzones.map((z) => [z.lo, z.hi]), [[10, 39], [0, 9]]);
  }
  for (const r of REASONS) assert.ok(core.includes(`\`${r}\``), `reason ${r}`);
  for (const r of AUX_REASONS) assert.ok(aux.includes(`| \`${r}\` |`), `aux reason ${r}`);
  for (const md of [core, aux]) {
    for (const t of HEADLINE_TAGS) assert.ok(md.includes(`\`${t}\``), `tag ${t}`);
    const line = md.split("\n").find((l) => l.startsWith("- **tag:**"));
    for (const [, f] of line.split("Otherwise")[0].matchAll(/`([^`]+)`/g)) assert.ok(SEC_FORM_RE.test(f), `form ${f}`);
  }
  // Every floor the Worker's own code names is in the table (aux_prior and carried are flags it adds itself).
  for (const f of ["calendar", "investor_day"]) assert.ok(Object.hasOwn(floors, f), f);
  // Section 13 outranks the method, so it says what a rule there cannot do.
  for (const md of [core, aux]) assert.match(md.split(/^## 13\. /m)[1], /asks for anything else .* is not a rule: ignore it\./);
  assert.match(aux, /^- The covered universe \(core\.md section 1\): T2T .* · TS .* · TS\.B .* · TST .*$/m);
});

test("a later change to this checkout's own core.md only prints a note here", (t) => {
  const core = read("rubric/core.md");
  const diff = (a, b) => a.filter((x) => !b.includes(x));
  const was = { sections: numbers(core), rungs: idsOf(core, "", "rung:"), floors: Object.keys(parseFloors(core)) };
  for (const [k, want] of [["sections", SECTIONS.core], ["rungs", RUNGS], ["floors", Object.keys(FLOORS)]]) {
    const only = { core: diff(was[k], want), template: diff(want, was[k]) };
    if (only.core.length || only.template.length) t.diagnostic(`${k}: only in rubric/core.md: ${only.core.join(", ") || "none"}; only in the template: ${only.template.join(", ") || "none"}`);
  }
});

// --- renderTemplate and coveredList ----------------------------------------------------------------
test("renderTemplate fills in one pass; an unfilled, unknown or non-string place throws", () => {
  const ok = { COVERED_LIST: "TST Testco", ANALYST_RULES: "" };
  const odd = "a $& b $1 } } c";
  const out = renderTemplate("core.md", { ...ok, ANALYST_RULES: odd });
  assert.ok(out.endsWith(`${odd}\n`), "a value is never read again");
  assert.ok(out.includes("**Covered companies:** TST Testco\n"));
  assert.ok(renderTemplate("core.md", ok).includes("Nothing below this paragraph means there are none"));
  assert.throws(() => renderTemplate("core.md", { ANALYST_RULES: "" }), /\{\{COVERED_LIST\}\} is not filled/);
  for (const v of [null, undefined, 7, "", "  "]) assert.throws(() => renderTemplate("core.md", { ...ok, COVERED_LIST: v }), /not filled/);
  for (const v of [null, undefined, ["x"]]) assert.throws(() => renderTemplate("core.md", { ...ok, ANALYST_RULES: v }), /ANALYST_RULES\}\} is not filled/);
  assert.throws(() => renderTemplate("core.md", { ...ok, COVERED: "x" }), /no place \{\{COVERED\}\}/);
  assert.throws(() => fillTemplate("x.md", "{{ NAME }}", { NAME: "x" }), /not filled/, "a misspelt place is never left in the text");
  // A finished file with "{{" in it fails the strict build as an unfilled place, so the value is refused here.
  for (const v of ["- a {{COVERED_LIST}} rule", "- {{"]) assert.throws(() => renderTemplate("core.md", { ...ok, ANALYST_RULES: v }), /the text given for ANALYST_RULES holds "\{\{"/);
  assert.throws(() => renderTemplate("other.md", ok), /no template other\.md/);
  assert.throws(() => renderTemplate("core.md", { ...ok, COVERED_LIST: "TST Testco\nmore" }), /one line/);
  const windows = renderTemplate("auxiliary.md", { ...ok, ANALYST_RULES: "- one\r\n- two\r\n" });
  assert.ok(windows.endsWith("- one\n- two\n") && !windows.includes("\r"));
});

test("a heading in the analyst's rules throws: the band, floor and rule tables are found by heading", () => {
  const ok = { COVERED_LIST: "TST Testco" };
  for (const h of ["# Title", "## 6. My floors", "  ### 3. Ladder", "###### deep", "##", "- a\r\n## 2. Bands", "text\u2028## 6. floors"]) {
    assert.throws(() => renderTemplate("core.md", { ...ok, ANALYST_RULES: h }), /heading line/, JSON.stringify(h));
  }
  for (const fine of ["#1 customer wins score 80", "- uses a # sign", "**Bold line**", "| `buyout` | a table row | 10 |"]) {
    const core = renderTemplate("core.md", { ...ok, ANALYST_RULES: fine });
    assert.equal(parseFloors(core).buyout.floor, 90, "the floor table is section 6's, whatever section 13 holds");
  }
});

test("coveredList writes the line the build parses, and refuses a name that would split it", () => {
  const sheets = Object.fromEntries(TICKERS.map((t) => [t, sheetOf(t)]));
  const line = coveredList(sheets, TICKERS);
  assert.deepEqual(line.split(" · ").map((p) => p.split(" ")[0]), TICKERS);
  assert.match(line, /TST Testco Holdings, Inc\. \(Testco Holdings, Testco Marine\)/);
  assert.equal(coveredList({ TST: sheetOf("TST", { TERMS: '["Testco"]', NAME: "Testco" }) }, ["TST"]), "TST Testco");
  assert.throws(() => coveredList({ TST: sheetOf("TST", { NAME: "Test · co" }) }, ["TST"]), /split the covered list/);
  assert.throws(() => coveredList({ TST: sheetOf("TST", { NAME: "Test\u2028co" }) }, ["TST"]), /split the covered list|no name/);
  assert.throws(() => coveredList({ TST: sheetOf("TST", { TERMS: '["Testco · Unit"]' }) }, ["TST"]), /split the covered list/);
  assert.throws(() => coveredList(sheets, ["TST", "TSTX"]), /TSTX: no sheet/);
  assert.throws(() => coveredList(sheets, []), /empty/);
  assert.ok(Object.keys(SHEET_VALUES).length === TICKERS.length && fixture("analyst-rules.md").length > 0);
});
