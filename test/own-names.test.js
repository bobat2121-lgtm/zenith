// ROUTE_NAMED: the own-name matcher (worker/src/own-names.js) on a synthetic
// list (TST/TSU tickers), and the bundled list's build rules (rubric/own-names.json).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { firstNamed, nameText, namedTickers, setOwnNamesForTest, routeNamedOn, NAME_LEAD_CHARS, NOT_NAMED } = await import("../worker/src/own-names.js");
const { OWN_NAMES, MATCH } = await import("../worker/src/rubric.generated.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;

const LIST = {
  near_default: 60,
  context_sets: {
    orbit: ["satellite", "imagery", "orbit", "launch"],
    drones: ["drone", "uas", "army", "ukrain", "takeover", "shares"],
    coin: ["bitcoin", "buyback", "digital credit"],
  },
  names: {
    TST: [
      { phrase: "Testco Labs", case: "i" },
      { phrase: "Testco", case: "exact", context: "orbit", not_after: ["the", "our", "save"] },
      { phrase: "Gizmo Unit", case: "i" },
      { phrase: "$TST", case: "exact" },
    ],
    TSU: [
      { phrase: "Tsu Cat", case: "exact" },
      { phrase: "Hawk Kit", case: "exact", context: "drones", near: 40 },
      { phrase: "Tsu Safe", case: "exact", context: "drones" },
    ],
    TSV: [
      { phrase: "Ondo", case: "exact" },
      { phrase: "Plan", case: "exact", context: "coin", near: 80 },
    ],
  },
  traps: { TST: ["Lonely Testco", "Testco Fitness"], TSU: ["Tsu Cat Racing", "Cat"], TSV: ["Las Ondo", "Ondo de"] },
};
setOwnNamesForTest(LIST);
after(() => setOwnNamesForTest(null));
const hit = (text, tickers = ["TST", "TSU", "TSV"]) => namedTickers(text, tickers);

test("ON-1: the switch reads 'on' (any case, trimmed) only", () => {
  assert.equal(routeNamedOn({ ROUTE_NAMED: " On " }), true);
  for (const v of [undefined, "", "off", "1", "true", "yes"]) assert.equal(routeNamedOn({ ROUTE_NAMED: v }), false);
  assert.equal(routeNamedOn(undefined), false);
  assert.equal(NOT_NAMED, "not_named");
});

test("ON-2: whole-word boundary; case i vs exact", () => {
  assert.deepEqual(hit("TESTCO LABS FEDERAL wins a task order"), ["TST"], "case i matches an upper-case register title");
  assert.deepEqual(hit("Testco Labsworth opens"), [], "never inside a longer word");
  assert.deepEqual(hit("Investors buy $TST"), ["TST"]);
  assert.deepEqual(hit("investors buy $tst"), [], "exact case");
  assert.deepEqual(hit("Tsu Cat ships"), ["TSU"]);
  assert.deepEqual(hit("tsu cat ships"), [], "exact case");
});

test("ON-3: context window before or after the hit, near characters, substring words", () => {
  assert.deepEqual(hit("Testco adds a satellite"), ["TST"]);
  assert.deepEqual(hit("A new satellite from Testco"), ["TST"], "context before the hit");
  assert.deepEqual(hit("Testco opens a cafe"), [], "no context word");
  assert.deepEqual(hit(`Testco ${"x".repeat(70)} satellite`), [], "context beyond near_default");
  assert.deepEqual(hit("Tsu Safe trains Ukrainian deminers"), ["TSU"], "substring context ukrain");
  assert.deepEqual(hit(`Hawk Kit ${"y".repeat(45)} drone`), [], "per-name near (40)");
  assert.deepEqual(hit("Hawk Kit drone order"), ["TSU"]);
  assert.deepEqual(hit("Plan adds 900 bitcoin to its treasury"), ["TSV"]);
  assert.deepEqual(hit("The Plan for the city park"), []);
});

test("ON-4: not_after vetoes the hit when the word before it is listed", () => {
  assert.deepEqual(hit("Save the Testco: a satellite fundraiser"), [], "after 'the'");
  assert.deepEqual(hit("Our Testco satellite launch"), [], "after 'our' (case-insensitive)");
  assert.deepEqual(hit("Rival buys Testco satellite assets"), ["TST"]);
});

test("ON-5: a longer overlapping trap vetoes the hit; a shorter trap does not", () => {
  assert.deepEqual(hit("Lonely Testco guide to orbit tourism"), [], "longer trap");
  assert.deepEqual(hit("Testco Fitness launch event"), []);
  assert.deepEqual(hit("Tsu Cat Racing wins the race"), []);
  assert.deepEqual(hit("Tsu Cat factory floor tour"), ["TSU"], "the shorter trap 'Cat' never vetoes 'Tsu Cat'");
  assert.deepEqual(hit("Premio Las Ondo"), []);
  assert.deepEqual(hit("Ondo wins a public-safety award"), ["TSV"]);
  assert.deepEqual(hit("ondo wins"), [], "exact case");
  assert.deepEqual(hit("Lonely Testco review, then Testco Labs signs a deal"), ["TST"], "a trap vetoes only the hit it overlaps");
});

test("ON-6: nameText strips every leading [...] group, appends the feed lead (HTML to text), cut at 1000 or Infinity", () => {
  assert.equal(nameText({ title: "[TST] [x] Gizmo Unit ships", body: null }), "Gizmo Unit ships");
  assert.deepEqual(hit(nameText({ title: "[TST] Partner launches product" })), [], "a configured tag never counts");
  const body = `<p>Partner &amp; <b>Testco Labs</b> sign</p>`;
  assert.equal(nameText({ title: "Partner news", body }), "Partner news\nPartner & Testco Labs sign");
  const far = `${"word ".repeat(220)}Testco Labs`;
  assert.equal(NAME_LEAD_CHARS, 1000);
  assert.deepEqual(hit(nameText({ title: "Partner news", body: far })), [], "past the 1000-character lead");
  assert.deepEqual(hit(nameText({ title: "Partner news", body: far }, { lead: Infinity })), ["TST"]);
  assert.equal(nameText({ title: "T", body: "a\n\n  b" }), "T\na b");
});

test("ON-7: namedTickers keeps the given order and only the given tickers", () => {
  const text = "Tsu Cat and Testco Labs sign";
  assert.deepEqual(namedTickers(text, ["TSU", "TST"]), ["TSU", "TST"]);
  assert.deepEqual(namedTickers(text, ["TST"]), ["TST"]);
  assert.deepEqual(namedTickers(text, ["ZZZ"]), [], "a ticker with no list entry is never named");
  assert.deepEqual(namedTickers("", ["TST"]), []);
});

test("ON-8: the bundled list: every covered ticker has names; no phrase is a never entry or its ticker's key account; generic words only exact with context or not_after", () => {
  const raw = JSON.parse(readFileSync(new URL("../rubric/own-names.json", import.meta.url), "utf8"));
  assert.ok(OWN_NAMES && OWN_NAMES.names, "bundled as OWN_NAMES");
  assert.deepEqual(Object.keys(OWN_NAMES.names).sort(), Object.keys(raw.names).sort());
  assert.ok(!("never" in OWN_NAMES) && !("_about" in OWN_NAMES), "notes stay out of the bundle");
  const lower = (s) => s.toLowerCase();
  const programs = raw.never.programs.map(lower), generic = raw.never.generic.map(lower);
  for (const t of COVERED.tickers) assert.ok(raw.names[t]?.length, `${t} has names`);
  for (const [t, list] of Object.entries(raw.names)) {
    const accounts = (MATCH[t]?.accounts || []).map(lower);
    for (const n of list) {
      assert.ok(n.phrase.length >= 3, `${t} ${n.phrase}`);
      assert.ok(!programs.includes(lower(n.phrase)), `${t} ${n.phrase} is a program`);
      assert.ok(!accounts.includes(lower(n.phrase)), `${t} ${n.phrase} is a key account`);
      if (generic.includes(lower(n.phrase))) assert.ok(n.case === "exact" && (n.context || n.not_after), `${t} ${n.phrase} generic`);
      if (n.context) assert.ok(raw.context_sets[n.context], `${t} ${n.phrase} context`);
    }
  }
});

test("ON-9: the bundled list on synthetic headlines of the shapes it was tuned for", () => {
  setOwnNamesForTest(null);
  try {
    const all = Object.keys(OWN_NAMES.names);
    const on = (title, body) => namedTickers(nameText({ title, body }), all);
    assert.ok(on("Inside Red Cat's new factory line").includes("RCAT"), "a possessive, exact case, no context needed");
    assert.ok(!on("Red Cat Racing opens a new track").includes("RCAT"), "a trap");
    assert.ok(!on("red cat adoption day at the shelter").includes("RCAT"), "exact case");
    assert.ok(on("Planet Labs PBC signs an imagery deal").includes("PL"));
    assert.ok(!on("Lonely Planet names the best cities").includes("PL"));
    assert.ok(!on("Saving the planet one satellite at a time").includes("PL"), "not after 'the'");
    assert.ok(on("Safe Pro to train Ukrainian deminers").includes("SPAI"), "drones context by substring");
    assert.ok(on("Strategy adds bitcoin and launches a digital credit buyback").includes("MSTR"));
    assert.ok(!on("A new strategy for city parks").includes("MSTR"));
    assert.ok(on("Ondas expands its drone fleet").includes("ONDS"));
    assert.ok(!on("Las Ondas festival returns").includes("ONDS"));
    assert.ok(!on("Project Suncatcher update from the partner").includes("PL"), "a program is never an own name");
    assert.ok(on("[SERV] Delivery partner adds 2,000 couriers").length === 0, "a tag alone names nobody");
  } finally {
    setOwnNamesForTest(LIST);
  }
});

test("ON-10: Title Case headlines about another company's bitcoin treasury do not name MSTR or ASST", () => {
  setOwnNamesForTest(null);
  try {
    const on = (title) => namedTickers(nameText({ title }), ["MSTR", "ASST"]);
    assert.deepEqual(on("Synthco Expands Bitcoin Treasury Strategy, Buys 1,000 BTC"), []);
    assert.deepEqual(on("Synthco Adopts Bitcoin Treasury Strategy"), []);
    assert.deepEqual(on("Synthco Unveils Bitcoin Strategy"), []);
    assert.deepEqual(on("Treasury Strategy Shifts as Fed Weighs Preferred Stock Rules"), []);
    assert.deepEqual(on("Companies Strive to Add Bitcoin to Balance Sheets"), []);
    assert.deepEqual(on("Miners Strive for Bitcoin Yield"), []);
    // The companies themselves still hit.
    assert.deepEqual(on("Strategy Buys 1,000 Bitcoin"), ["MSTR"]);
    assert.deepEqual(on("Synthco Sells Its Bitcoin Stake to Strategy"), ["MSTR"]);
    assert.deepEqual(on("Strive Raises $500 Million for Its Bitcoin Treasury"), ["ASST"]);
    assert.deepEqual(on("Synthco and Strive Agree a Bitcoin Treasury Merger"), ["ASST"]);
  } finally {
    setOwnNamesForTest(LIST);
  }
});

test("ON-10: firstNamed is the company the text names first, whatever the order of the tickers; a vetoed hit does not count", () => {
  setOwnNamesForTest({ context_sets: {}, names: { TST: [{ phrase: "Testco", case: "exact" }], TSU: [{ phrase: "Synent", case: "exact", not_after: ["former"] }] }, traps: {} });
  try {
    for (const list of [["TST", "TSU"], ["TSU", "TST"]]) {
      assert.equal(firstNamed("Synent and Testco sign a made-up deal", list), "TSU");
      assert.equal(firstNamed("A former Synent plant goes to Testco, says Synent", list), "TST");
      assert.equal(firstNamed("Nobody signs a made-up deal", list), null);
    }
    assert.equal(firstNamed("Synent and Testco", ["TST"]), "TST");
    assert.equal(firstNamed(null, ["TST"]), null);
  } finally { setOwnNamesForTest(LIST); }
});
