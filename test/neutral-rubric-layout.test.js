// The strict sheet layout (scripts/sheet-layout.mjs) and the copy builds (build-rubric.mjs
// --strict-sheets and --empty): each rule refused with its reason, every accepted shape read in full
// by the readers that use it, and neither flag able to touch this checkout. Made-up sheets only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { hookJsonImports } from "./helpers/worker-env.js";
import { REPO, TICKERS, sheetOf, copyFiles, copyRoot, drop, build, bundle } from "./helpers/neutral-rubric.js";
import { SHEET_KEYS, SECTIONS, LAYOUT, checkSheet, realDate } from "../scripts/sheet-layout.mjs";
import { loadRubric, frontMatter, sheetTerms } from "../scripts/rubric-hash.mjs";
import { readTemplate } from "../scripts/rubric-template.mjs";
import { AUX_LINE_SECTIONS, readThroughSections } from "../grader/aux-lines.mjs";

hookJsonImports();
const { extractSheetCalendar } = await import("../worker/src/calendar.js");
const { frontList, namesFor } = await import("../worker/src/entity-check.js");

const swap = (md, a, b) => { assert.ok(md.includes(a), `the sheet holds ${a}`); return md.replace(a, () => b); };
const line = (md, key, value) => { const re = new RegExp(`^${key}:.*$`, "m"); assert.match(md, re); return md.replace(re, () => `${key}: ${value}`); };
const TST = sheetOf("TST");
const refused = (md, want, t = "TST") => {
  const p = checkSheet(md, t);
  assert.ok(p.some((x) => want.test(x)), `${want} among ${JSON.stringify(p)}`);
};

test("the layout's keys are the ones company.md and section 12 of core.md name", () => {
  const company = readTemplate("company.md");
  const fm = company.slice(4, company.indexOf("\n---\n", 4));
  assert.deepEqual([...fm.matchAll(/^([a-z_]+):/gm)].map((m) => m[1]), [...SHEET_KEYS.required]);
  assert.deepEqual(/^# Optional keys, no others: (.*)$/m.exec(fm)[1].split(", "), [...SHEET_KEYS.optional]);
  assert.deepEqual([...company.matchAll(/^## (.*)$/gm)].map((m) => m[1]), [...SECTIONS]);
  assert.ok(company.startsWith(`---\nlayout: ${LAYOUT}\n`));
  const s12 = readTemplate("core.md").split(/^## 12\. .*$/m)[1].split(/^## /m)[0];
  const named = (label) => [...new RegExp(`^- \\*\\*${label}:\\*\\* (.*)$`, "m").exec(s12)[1].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
  assert.deepEqual(named("Required"), [...SHEET_KEYS.required]);
  assert.deepEqual(named("Optional"), [...SHEET_KEYS.optional]);
});

test("the filled template passes for every made-up ticker, and none of this checkout's own sheets does", () => {
  for (const t of TICKERS) assert.deepEqual(checkSheet(sheetOf(t), t), [], t);
  assert.deepEqual(checkSheet(TST.replace(/\n/g, "\r\n"), "TST"), [], "line endings do not matter");
  const live = loadRubric(REPO).companies;
  for (const [t, md] of Object.entries(live)) assert.ok(checkSheet(md, t).some((p) => /^front matter: layout is missing$|^no front matter/.test(p)), `sheet ${t} is the older layout`);
});

test("front matter: each rule is refused with its reason", () => {
  const cases = [
    [`\n${TST}`, /no front matter/],
    [TST.replace("---\n", "--- \n"), /no front matter/],
    [line(TST, "layout", "2"), /layout must be 1/],
    [swap(TST, "layout: 1\n", ""), /layout is missing/],
    [swap(TST, "layout: 1\n", "layout: 1\nlayout: 1\n"), /layout appears twice/],
    [swap(TST, "currency: USD\n", "currency: USD\ncolour: blue\n"), /colour is not a key/],
    [swap(TST, "currency: USD\n", "currency: USD\n  nested: 1\n"), /nothing reads the line/],
    [line(TST, "ticker", "TS"), /not the file's ticker TST/],
    [line(TST, "as_of", "2026-02-30"), /as_of .* not a real/],
    [line(TST, "asset_class", "bank"), /asset_class must be one of/],
    [line(TST, "currency", "dollars"), /three-letter code/],
    [line(TST, "fiscal_year_end", ""), /fiscal_year_end is empty/],
    [line(TST, "base_usd", "about 5"), /base_usd must be a number/],
    [line(line(TST, "base_usd", "null"), "base_basis", '""'), /base_basis is empty/],
    [line(TST, "tiny_usd", "0"), /tiny_usd must be a number above zero/],
    [line(TST, "lead_usd", "10%"), /lead_usd must be a number above zero/],
    [line(TST, "tiny_usd", "10000000"), /tiny_usd must be below lead_usd/],
    [line(TST, "lead_usd", "200000000"), /lead_usd is above base_usd/],
    [line(TST, "filer_type", ""), /filer_type is empty/],
  ];
  for (const [md, want] of cases) refused(md, want);
});

test("front-matter lists: a shape a reader would drop is refused", () => {
  const cases = [
    [line(TST, "terms", "[Testco,"), /terms must open and close its brackets on one line/],
    [line(TST, "terms", '["Testco"] # the short name'), /terms must open and close its brackets/],
    [line(TST, "terms", "Testco"), /terms must be a bracketed list/],
    [line(TST, "terms", ""), /terms is empty; write \[\]/],
    [line(TST, "terms", "[]"), /terms holds no plain name/],
    [line(TST, "terms", '\n  - {term: "Testco", case: sensitive}'), /terms holds no plain name/],
    [line(TST, "terms", '["TC", "Testco"]'), /entry "TC" is shorter than 3/],
    [line(TST, "terms", '\n  - "Testco"\n\n  - "Testco Marine"'), /blank or comment line/],
    [line(TST, "terms", '\n  - "Testco"\n  # units\n  - "Testco Marine"'), /blank or comment line/],
    [line(TST, "terms", '\n  - "Testco" # short'), /comment after it/],
    [line(TST, "terms", '["Testco, "Other"]'), /unclosed quote/],
    [line(TST, "terms", '["Testco \\"Marine\\" Co", Other Name]'), /terms entry .* holds a backslash/],
    [line(TST, "aliases", '\n  - {term: "Testco \\"Golf\\""}'), /aliases entry .* holds a backslash/],
    [line(TST, "match_traps", '\n  - "Testco \\"Golf\\""'), /match_traps entry .* holds a backslash/],
    [line(TST, "name", '"Testco \\"Marine\\" Co"'), /name holds a backslash/],
    [line(TST, "terms", "['Testco''s Marine', Other Name]"), /terms has a quote mark inside a quoted name/],
    [line(TST, "terms", "['Testco's Marine', Other Name]"), /terms has a quote mark inside a quoted name/],
    [line(TST, "terms", "\n  - 'Testco''s Marine'"), /terms entry .* has a quote mark inside a quoted name/],
    [line(TST, "terms", "\n  - 'Testco's Marine'"), /terms entry .* has a quote mark inside a quoted name/],
    [line(TST, "aliases", "\n  - {term: 'Testco's Golf', case: sensitive}"), /aliases entry .* has a quote mark/],
    [line(TST, "name", "'Testco''s Marine'"), /name has a quote mark/],
    [line(TST, "aliases", '[{term: "Testco Golf"}]'), /\{\.\.\.\} entry inside brackets/],
    [line(TST, "aliases", '\n  - {case: sensitive}'), /has no term/],
    [line(TST, "match_traps", '\n  - {term: "Testco Golf | TG", verdict: off_entity}'), /shorter than 3/],
    [line(TST, "match_traps", '\n  - {term: "Testco Golf",'), /does not close its brace|nothing reads/],
    [line(TST, "thesis_drivers", "[plants, plants]"), /repeats the id plants/],
    [line(TST, "thesis_drivers", '["new plants"]'), /needs an id/],
    [line(TST, "open_items", "[plant2]"), /open_items must be \[\] or one/],
    [line(TST, "open_items", '\n  - {id: p3, expires_at: 2027-06-30}'), /has no text/],
    [line(TST, "open_items", '\n  - {id: p3, text: "Third plant"}'), /no expires_at/],
    [line(TST, "open_items", '\n  - {id: p3, text: "Third plant", expires_at: 2027-06-31}'), /not a real YYYY-MM-DD/],
    [line(TST, "open_items", '\n  - {id: p3, text: "Third plant", expires_at: mid-2027}'), /not a real YYYY-MM-DD/],
    [swap(TST, "{date: 2027-02-01, ", "{date: soon, "), /no date it can be filed under/],
  ];
  for (const [md, want] of cases) refused(md, want);
  // The natural spellings of a name with an apostrophe load, and read whole.
  for (const terms of [`["Testco's Marine", 'Other Name', Third Co's Unit]`, `\n  - "Testco's Marine"\n  - 'Other Name'\n  - Third Co's Unit`]) {
    const md = line(TST, "terms", terms);
    assert.deepEqual(checkSheet(md, "TST"), [], terms);
    assert.deepEqual(sheetTerms(md), ["Testco's Marine", "Other Name", "Third Co's Unit"]);
  }
  assert.ok(realDate("2028-02-29") && !realDate("2027-02-29") && !realDate("2027-2-01") && !realDate(null));
});

test("the body: an unfilled place, a mark, a split line, and headings the readers find by name", () => {
  const cases = [
    [swap(TST, "- Trade shows.", "- {{NOISE}}"), /left unfilled/],
    [swap(TST, "- Trade shows.", "- Trade shows score 10 (owner:2026-12-01)"), /owner:<date> mark/],
    [swap(TST, "- Trade shows.", "- Trade\u2028shows"), /line separator/],
    [swap(TST, "- A plant opening: 85.", "- Own plants count.\r# Plants\r- A plant opening: 85."), /lone carriage return/],
    [swap(TST, "- Trade shows.\n", "- Trade shows.\r\r\n"), /lone carriage return/],
    [swap(TST, "## Noise patterns\n", ""), /"## Noise patterns" is missing/],
    [swap(TST, "## Noise patterns", "## Noise"), /"## Noise" is not in this layout/],
    [swap(TST, "## Noise patterns", "##Noise patterns"), /one space after ##/],
    [swap(TST, "## Grader notes", "## Noise patterns\n\n## Grader notes"), /appears more than once/],
    [swap(swap(TST, "## Noise patterns", "## X"), "## Always surface (floors)", "## Noise patterns").replace("## X", "## Always surface (floors)"), /not in the layout's order/],
    [swap(TST, "- A plant opening: 85.", "# Plants\n- A plant opening: 85."), /ends the section/],
  ];
  for (const [md, want] of cases) refused(md, want);
});

test("every shape the layout accepts is read in full by the title match, the entity check, the calendar and the sheet lines", () => {
  const t2t = sheetOf("T2T");
  assert.deepEqual(sheetTerms(t2t), ["Twotwo Labs"], "the guarded name is left to the entity check");
  assert.equal(frontList(frontMatter(t2t), "terms").length, 2);
  assert.equal(frontList(frontMatter(t2t), "aliases").length, 1);
  assert.deepEqual(sheetTerms(TST), ["Testco Holdings", "Testco Marine"]);
  assert.equal(frontList(frontMatter(TST), "match_traps").length, 1);
  const names = namesFor("TST", { sheets: { TST }, covered: { TST: ["Testco"] }, match: { TST: { terms: ["Testco Holdings"], accounts: [] } } });
  assert.ok(JSON.stringify(names).includes("Testco Golf"), "the trap reaches the entity check");
  const cal = JSON.stringify(extractSheetCalendar("TST", TST));
  for (const d of ["2027-06-30", "2027-02-01", "2027-03-10"]) assert.ok(cal.includes(d), `${d} reaches the calendar`);
  assert.ok(JSON.stringify(extractSheetCalendar("TS.B", sheetOf("TS.B"))).includes("2027-05-15"));
  for (const t of TICKERS) {
    const s = readThroughSections(sheetOf(t));
    assert.equal(JSON.stringify(s).match(/plant opening/g)?.length >= 2, true, `${t}: ${AUX_LINE_SECTIONS.length} sections`);
  }
});

// --- The build flags -------------------------------------------------------------------------------
test("--strict-sheets builds the filled templates, and refuses each problem by file and reason", () => {
  const root = copyRoot();
  const files = copyFiles();
  const put = (rel, text) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), text); };
  const out = join(root, "worker", "src", "rubric.generated.js");
  try {
    const ok = build(root, "build-rubric.mjs", ["--strict-sheets"]);
    assert.equal(ok.status, 0, ok.out);
    assert.doesNotMatch(ok.out, /WARNING|ERROR/);
    const before = readFileSync(out, "utf8");
    const b = bundle(root);
    assert.match(b.RUBRIC_VERSION, /^r-[0-9a-f]{12}$/);
    assert.match(b.AUX_RUBRIC_VERSION, /^a-[0-9a-f]{12}$/);
    assert.deepEqual(Object.keys(b.COMPANIES), TICKERS);
    assert.equal(build(root, "build-rubric.mjs", ["--strict"]).status, 0, "the plain strict build passes too");
    assert.equal(readFileSync(out, "utf8"), before, "and writes the same bytes");

    const covered = JSON.parse(files["worker/src/covered.json"]);
    const withTickers = (...t) => JSON.stringify({ ...covered, tickers: [...covered.tickers, ...t] });
    const C = "rubric/core.md", A = "rubric/auxiliary.md", S = "rubric/companies/TST.md", COV = "worker/src/covered.json";
    const cases = [
      [S, files[S].replace("layout: 1\n", ""), /rubric\/companies\/TST\.md: front matter: layout is missing/],
      [S, null, /rubric\/companies\/TST\.md: missing, and TST is covered/],
      ["rubric/companies/TSX.md", files[S], /TSX\.md: TSX is not a covered ticker/],
      ["rubric/companies/tst2.md", files[S], /tst2\.md: the name is not <TICKER>\.md/],
      ["rubric/companies/notes.txt", "x", /notes\.txt: the name is not/],
      // The build would bundle aux-rubric.md before auxiliary.md, and read an overlay in candidate/.
      ...["aux-rubric.md", "analyst-rules.md", "notes.md"].map((f) => [`rubric/${f}`, "# Another rulebook\n", new RegExp(`rubric/${f.replace(".", "\\.")}: not a file of a copy's rubric`)]),
      ["rubric/candidate/core.md", files[C], /rubric\/candidate: not a file of a copy's rubric/],
      ...[C, A, "rubric/peers.md", "rubric/peers.json", "rubric/key-accounts.json", "rubric/own-names.json"].map((f) => [f, null, new RegExp(`${f.replace(/\./g, "\\.")}: missing`)]),
      ["rubric/peers.json", "{}", /peers\.json: not the expected shape/],
      ["rubric/own-names.json", "{", /own-names\.json: not valid JSON/],
      [C, files[C].replace("| 70-89 | **Digest** |", "| 70 to 89 | **Digest** |"), /core\.md: /],
      [A, files[A].replace("| 90-100 | **Lead** |", "| 90-100 | Lead |"), /auxiliary\.md: /],
      [C, files[C].replace(/^\| `buyout` \|(.*)\| 90 \|$/m, "| `buyout` |$1| ninety |"), /core\.md: floor row "buyout"/],
      [C, files[C].replace("## 6. Universal floors", "## 6a. Universal floors"), /core\.md: no floor table/],
      [A, files[A].replace(/ · TST [^\n]*/, ""), /auxiliary\.md: TST is not in the covered list/],
      [COV, withTickers("AUX"), /AUX cannot be a covered ticker/],
      [COV, withTickers("PEERS"), /PEERS cannot be a covered ticker/],
      [COV, withTickers("CORE"), /CORE cannot be a covered ticker/],
      [COV, withTickers("9TST"), /9TST starts with a digit/],
      [COV, withTickers("TS-C"), /TS-C is not a ticker/],
      [COV, "{}", /no covered tickers/],
    ];
    for (const [rel, text, want] of cases) {
      if (text != null) assert.notEqual(text, files[rel], `${want} changes ${rel}`);
      if (text == null) put(rel, ""); else put(rel, text);
      if (text == null) { drop(join(root, rel)); }
      const r = build(root, "build-rubric.mjs", ["--strict-sheets"]);
      assert.equal(r.status, 1, `${want}: ${r.out}`);
      assert.match(r.out, want);
      assert.equal(readFileSync(out, "utf8"), before, `${want}: no rubric written`);
      if (files[rel] == null) drop(join(root, rel)); else put(rel, files[rel]);
      if (rel.startsWith("rubric/candidate/")) drop(join(root, "rubric", "candidate"));
    }
    assert.equal(build(root, "build-rubric.mjs", ["--strict-sheets"]).status, 0, "every case was put back");
  } finally { drop(root); }
});

test("--strict-sheets from a tree without a bundle never replaces another tree's bundle", () => {
  const root = copyRoot(), from = copyRoot({ worker: true });
  const out = join(root, "worker", "src", "rubric.generated.js");
  try {
    assert.equal(build(root, "build-rubric.mjs", ["--strict-sheets"]).status, 0);
    const before = readFileSync(out, "utf8");
    const r = build(root, "build-rubric.mjs", ["--strict-sheets"], { from });
    assert.equal(r.status, 1);
    assert.match(r.out, /ERROR --strict-sheets needs a built rubric beside its own script/);
    assert.equal(readFileSync(out, "utf8"), before);
    assert.ok(!existsSync(join(from, "worker", "src", "rubric.generated.js")));
    assert.equal(build(from, "build-rubric.mjs", ["--strict-sheets"], { from }).status, 0, "the tree's own script starts it");
  } finally { drop(root); drop(from); }
});

test("a misspelt flag stops the build", () => {
  const root = copyRoot({ files: { "rubric/companies/TST.md": TST.replace("layout: 1\n", "") } });
  const live = join(REPO, "worker", "src", "rubric.generated.js");
  const before = readFileSync(live, "utf8");
  try {
    for (const flag of ["--strict-sheet", "--emtpy", "--strictsheets", "strict-sheets"]) {
      const r = build(root, "build-rubric.mjs", [flag]);
      assert.equal(r.status, 1, flag);
      assert.match(r.out, new RegExp(`unknown argument ${flag} `));
    }
    // Without --root=<dir> the build would be this checkout's own.
    for (const args of [["--strict-sheet"], ["--empty-bundle"], ["--root", root]]) {
      const r = spawnSync(process.execPath, [join(REPO, "scripts", "build-rubric.mjs"), ...args], { encoding: "utf8" });
      assert.equal(r.status, 1, args[0]);
      assert.match(r.stdout, /unknown argument/);
    }
    assert.ok(!existsSync(join(root, "worker", "src", "rubric.generated.js")));
    assert.equal(readFileSync(live, "utf8"), before);
  } finally { drop(root); }
});

test("--empty writes a bundle with no rubric and reads no file", () => {
  const root = copyRoot({ files: { "rubric/core.md": "not read", "rubric/peers.json": "{", "worker/src/covered.json": "{" } });
  try {
    const r = build(root, "build-rubric.mjs", ["--empty"]);
    assert.equal(r.status, 0, r.out);
    const { text, ...b } = bundle(root);
    assert.deepEqual(b, { RUBRIC_VERSION: "none", CORE: "", COMPANIES: {}, PEERS: "", MATCH: {}, COVERED_NAMES: {}, OWN_NAMES: null,
      AUX_RUBRIC_VERSION: "none", AUX_RUBRIC: null, INDUSTRY: {}, CANDIDATE_VERSION: null, CANDIDATE_FLOORS: null, CANDIDATE_INDUSTRY: null, CANDIDATE_SCOPE: null });
    const live = readFileSync(join(REPO, "worker", "src", "rubric.generated.js"), "utf8");
    const names = (s) => [...s.matchAll(/^export const (\w+) = /gm)].map((m) => m[1]);
    assert.deepEqual(names(text), names(live), "the same exports, in the same order");
  } finally { drop(root); }
});

test("the copy flags refuse this checkout, any git checkout, and each other", () => {
  const live = join(REPO, "worker", "src", "rubric.generated.js");
  const before = readFileSync(live, "utf8");
  const root = copyRoot();
  try {
    for (const flag of ["--empty", "--strict-sheets"]) {
      const bare = build(REPO, "build-rubric.mjs", [flag]);
      assert.equal(bare.status, 1);
      assert.match(bare.out, /refuses a --root that is a git checkout/);
    }
    writeFileSync(join(root, ".git"), "gitdir: elsewhere\n"); // a worktree's .git is a file
    assert.match(build(root, "build-rubric.mjs", ["--empty"]).out, /git checkout/);
    drop(join(root, ".git"));
    assert.match(build(root, "build-rubric.mjs", ["--empty", "--strict-sheets"]).out, /pass one of them/);
    assert.match(build(root, "build-rubric.mjs", ["--empty", "--promote-candidate"]).out, /no candidate flag/);
    assert.ok(!existsSync(join(root, "worker", "src", "rubric.generated.js")));
    assert.equal(readFileSync(live, "utf8"), before);
  } finally { drop(root); }
});

test("the relations build of a copy reads a missing list as empty, and says so", () => {
  const root = copyRoot({ files: { "rubric/peers.json": null, "rubric/key-accounts.json": null } });
  try {
    const r = build(root, "build-relations.mjs");
    assert.equal(r.status, 0, r.out);
    assert.equal((r.out.match(/WARNING .* missing/g) || []).length, 3, r.out);
    assert.ok(bundle(root, "relations").text.startsWith("// GENERATED"));
  } finally { drop(root); }
});
