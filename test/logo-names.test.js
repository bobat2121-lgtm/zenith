// Which stored logos a company's name may use (worker/src/logo-names.js): the same company under another spelling, never a
// second company, and a logo uploaded later under a key that is the name. Made-up companies only.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { nameWords, companiesOf, companyNamed, logoKeys } = await import("../worker/src/logo-names.js");

const src = (entity, name, over = {}) => ({ entity, name, status: "private", lane: "aux", ...over });
const LIST = companiesOf({ TST: ["Testco Holdings", "Testco"], SMP: ["Sample Unmanned"] }, {
  a: src("widgetworks", "Widgetworks (private)"),
  b: src("orbitry_space", "Orbitry SE (Orbitry Space Works, imaging)", { status: "public" }),
  c: src("northern", "Northern Robotics GmbH"),
  d: src("kestrel_ai", "Kestrel AI"),
  e: src("kestrel_robotics", "Kestrel Robotics"),
  f: src("tst_rel", "Testco partner mentions", { affects: ["TST"], coverage_subject: true }),
  g: src("larch", "Larch+ (formerly Oldlarch)"),
  h: src("bigco_a", "Bigco"), i: src("bigco_b", "Bigco, Inc."),
  j: src("widenet_x", "Industry media", { status: "media" }),
  k: src("lumen", "Lumen Motors"),
  l: src("summit", "Summit"), m: src("beacon_robotics", "Beacon Robotics"),
});
const keys = (name, o = {}) => logoKeys(name, { companies: LIST, ...o });

test("a name's words: no accents, no brackets, no legal ending", () => {
  assert.deepEqual(nameWords("Tést+ Robotics GmbH (private)"), ["test", "plus", "robotics"]);
  assert.deepEqual(nameWords("Testco, Inc."), ["testco"]);
  assert.deepEqual(nameWords("Co"), ["co"], "a name that is only such a word stays");
  for (const none of ["", null, undefined, "()", "..."]) assert.deepEqual(nameWords(none), []);
});

test("the same company with or without its ending or a common last word", () => {
  for (const n of ["Widgetworks", "Widgetworks Inc.", "WIDGETWORKS, LLC", "Widgetworks Technologies"]) assert.equal(keys(n)[0], "widgetworks", n);
  for (const n of ["Northern Robotics", "Northern"]) assert.equal(keys(n)[0], "northern", n);
  for (const n of ["Orbitry", "Orbitry Space Works"]) assert.equal(keys(n)[0], "orbitry_space", n);
  assert.equal(keys("Larch+")[0], "larch");
});

test("never another company: two that fit, another last word, a longer or shorter name find none", () => {
  assert.equal(companyNamed("Kestrel", LIST), null, "two fit");
  assert.deepEqual(keys("Kestrel AI")[0], "kestrel_ai");
  assert.deepEqual(keys("Kestrel Robotics")[0], "kestrel_robotics");
  for (const n of ["Northern AI", "Northern Vision Labs", "Widget", "Widgetworks Foundation", "Lumen", "Lumen Vision", "Industry media", "", null]) assert.equal(companyNamed(n, LIST), null, String(n));
  // A name that is not a company's tries only keys that are the name itself, and never one on file for another company.
  assert.deepEqual(keys("Northern Vision Labs"), ["northern_vision_labs", "northernvisionlabs"]);
  assert.deepEqual(companiesOf({}, { a: src("maple", "Birch"), b: src("birch", "Maple") }).map((c) => c.keys), [["maple"], ["birch"]]);
  assert.deepEqual(logoKeys("Oak Birch", { companies: companiesOf({}, { a: src("oak_birch", "Elm") }) }), ["oakbirch"]);
});

test("a company on file under one everyday word: a longer name is another company", () => {
  assert.equal(keys("Summit")[0], "summit");
  assert.equal(keys("Summit, Inc.")[0], "summit", "a legal ending is no other name");
  for (const n of ["Summit Robotics", "Summit Group", "Summit AI Technologies"]) {
    assert.equal(companyNamed(n, LIST), null, n);
    assert.ok(!keys(n).includes("summit"), n);
  }
  // On file with the last word, the short name and the full one are still that company; another last word is not.
  for (const n of ["Beacon", "Beacon Robotics", "Beacon Robotics Group"]) assert.equal(keys(n)[0], "beacon_robotics", n);
  assert.equal(companyNamed("Beacon Technologies", LIST), null);
});

test("two entries with one name are one company, and both its keys are tried", () => {
  assert.deepEqual(keys("Bigco").slice(0, 2), ["bigco_a", "bigco_b"]);
});

test("by name, then by ticker; a ticker on file for another company than the one named is not tried", () => {
  assert.deepEqual(keys("Widgetworks", { ticker: "TST" }), ["widgetworks"], "the name's company only");
  assert.deepEqual(keys("Widgetworks", { ticker: "NEW" }), ["widgetworks", "NEW"], "a ticker on file for nobody comes last");
  assert.deepEqual(keys("Testco", { ticker: "TST" }).slice(0, 2), ["TST", "tst_rel"]);
  assert.deepEqual(keys("Unknown Works", { ticker: "TST" }).slice(0, 4), ["unknown_works", "unknownworks", "TST", "tst_rel"], "a name on file for nobody: the ticker's company");
  assert.deepEqual(keys("", { ticker: "NEW" }), ["NEW"]);
});

test("a covered company: by its ticker, with the logo its other lane holds", () => {
  assert.deepEqual(keys("Testco", { ticker: "TST", own: "TST" }).slice(0, 1), ["tst_rel"]);
  assert.ok(keys("Testco Holdings").includes("TST"));
  assert.ok(keys("", { ticker: "SMP" }).includes("SMP"));
});

test("a later upload under a key that is the company's name needs no change here", () => {
  assert.deepEqual(keys("New Made-up Works"), ["new_made_up_works", "newmadeupworks"]);
  assert.ok(keys("Northern Robotics").includes("northern_robotics"));
});

test("the keys: the own one left out, each once, eight at most, all of the shape a logo key has", () => {
  assert.ok(!keys("Widgetworks", { own: "widgetworks" }).includes("widgetworks"));
  for (const n of ["Testco", "Orbitry Space Works", "Ünïcode Größe", "株式会社", "x".repeat(300), "a/b?c=1"]) {
    const k = keys(n);
    assert.ok(k.length <= 8 && new Set(k).size === k.length, n);
    for (const x of k) assert.match(x, /^[A-Za-z0-9_.-]{1,64}$/);
  }
});

test("the bundled lists load, and an answer is the same the second time", () => {
  const all = companiesOf();
  assert.ok(all.length > 50);
  assert.deepEqual(logoKeys("Sample Company Nobody Has"), logoKeys("Sample Company Nobody Has"));
  for (const c of all) for (const w of c.names) {
    const found = companyNamed(w.join(" "), all);
    assert.ok(found === null || found === c, w.join(" "));
  }
});
