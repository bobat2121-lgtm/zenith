// Rule ids (worker/src/rule-ids.js). Synthetic rubric texts, plus counts over
// the bundle (no rule text or sheet name is printed).
//   RI-1 section ids; RI-2 floors and rungs; RI-3 reasons and sheet slugs;
//   RI-4 cited and implied ids; RI-5 over the bundle
import test from "node:test";
import assert from "node:assert/strict";
import { ruleIndex, checkRules, slugHeading, RULE_ID_RE } from "../worker/src/rule-ids.js";
import { COMPANIES, RUBRIC_VERSION, AUX_RUBRIC_VERSION, CORE } from "../worker/src/rubric.generated.js";
import { parseFloors } from "../worker/src/floors.js";
import { SYN_SHEETS } from "./helpers/syn-quotes.js";

const SYN_CORE = [
  "# Synthetic core",
  "## 1. Scope",
  "## 3. Event ladder",
  "",
  "| `rung` | Covers | Default |",
  "|---|---|---|",
  "| `orders` | Orders | 70-90 |",
  "| `people` | People | 60 |",
  "",
  "## 4. Modifiers",
  "### 4.2 Magnitude",
  "#### 4.2.1 Orders against the base",
  "## 6. Universal floors",
  "",
  "| Floor | When | Score |",
  "|---|---|---|",
  "| `syn_order` | a synthetic order | 70 |",
  "| `syn_fixed` | a fixed one | 75 fixed |",
  "",
  "## 9A Extra",
  "```",
  "## 99. Not a heading inside a fence",
  "```",
].join("\n");
const SYN_AUX = "# Aux\n## 2. Scope\n### 2.1 Names\n";
const idx = () => ruleIndex({ core: SYN_CORE, aux: SYN_AUX, sheets: SYN_SHEETS, reasons: ["material", "stale"] });

test("RI-1: numbered headings of core and aux", () => {
  const ids = idx();
  for (const id of ["core:1", "core:3", "core:4", "core:4.2", "core:4.2.1", "core:6", "core:9A", "aux:2", "aux:2.1"]) assert.ok(ids.has(id), id);
  assert.ok(!ids.has("core:99"), "fenced lines are not headings");
});

test("RI-2: floors via parseFloors, rungs from the ladder table (header excluded)", () => {
  const ids = idx();
  assert.ok(ids.has("floor:syn_order") && ids.has("floor:syn_fixed"));
  assert.ok(ids.has("rung:orders") && ids.has("rung:people"));
  assert.ok(!ids.has("rung:rung"));
});

test("RI-3: reasons and sheet slugs", () => {
  const ids = idx();
  assert.ok(ids.has("reason:material") && ids.has("reason:stale") && ids.has("peers"));
  assert.ok(ids.has("sheet:TST") && ids.has("sheet:TST:materiality-bases") && ids.has("sheet:TST:key-accounts"));
  assert.ok(!ids.has("sheet:TS2") && !ids.has("sheet:TS2:materiality-bases"), "an id outside RULE_ID_RE is never listed");
  assert.equal(slugHeading("Risks & Catalysts (2026)"), "risks-and-catalysts-2026");
  assert.equal(slugHeading("  Spaces -- and  Dashes  "), "spaces-and-dashes");
  assert.equal(slugHeading("x".repeat(50)).length, 40);
  assert.equal(slugHeading(`${"a".repeat(39)} b`), "a".repeat(39));
  for (const id of ids) assert.match(id, RULE_ID_RE);
});

test("RI-4: cited ids are checked; reason, known floor and rung ids are implied", () => {
  const r = checkRules(["core:4.2.1", "core:7", "sheet:TST:materiality-bases", "core:4.2.1", "bad id"],
    { flags: ["reason:material", "floor:syn_order", "floor:unknown", "dup_of:3"], rung: "orders" }, { index: idx() });
  assert.equal(r.version, RUBRIC_VERSION);
  assert.deepEqual(r.ids, [
    { id: "core:4.2.1", origin: "cited", known: 1 },
    { id: "core:7", origin: "cited", known: 0 },
    { id: "sheet:TST:materiality-bases", origin: "cited", known: 1 },
    { id: "reason:material", origin: "implied", known: 1 },
    { id: "floor:syn_order", origin: "implied", known: 1 },
    { id: "rung:orders", origin: "implied", known: 1 },
  ]);
  assert.equal(checkRules([], {}, { pipeline: "aux", index: idx() }).version, AUX_RUBRIC_VERSION);
  assert.deepEqual(checkRules(null, null, { index: idx() }).ids, []);
});

test("RI-5: over the bundle, every floor is an id and every sheet has the shared heading ids (counts only)", () => {
  const ids = ruleIndex();
  assert.equal(ruleIndex(), ids, "memoised");
  const floors = Object.keys(parseFloors(CORE));
  assert.ok(floors.length > 0);
  assert.equal(floors.filter((f) => !ids.has(`floor:${f}`)).length, 0);
  const tickers = Object.keys(COMPANIES);
  assert.ok(tickers.length > 0);
  let short = 0;
  for (const t of tickers) {
    if (!ids.has(`sheet:${t}`)) short++;
    const n = [...ids].filter((id) => id.startsWith(`sheet:${t}:`)).length;
    if (n < 11) short++;
  }
  assert.equal(short, 0);
  assert.ok([...ids].some((id) => id.startsWith("rung:")));
  assert.ok([...ids].some((id) => id.startsWith("core:")));
  assert.ok([...ids].some((id) => id.startsWith("aux:")));
  for (const id of ids) assert.ok(RULE_ID_RE.test(id));
});
