// Phase 4 recommendations: module boundaries.
//  W-RE2-1b: expansion-decide.js's copied helpers (coveredList, parse, isMissingTable, REJECT_REASONS)
//            equal expansion.js's on a fixed input table, and expansion.js re-exports the moved names.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const X = await import("../worker/src/expansion.js");
const D = await import("../worker/src/expansion-decide.js");
const SRC = new URL("../worker/src/", import.meta.url);
const read = (f) => readFileSync(new URL(f, SRC), "utf8");

// expansion.js keeps coveredList, parse and isMissingTable module-private: their source text is
// evaluated here as written in that file, so the comparison runs the original, not a restatement.
function original(name) {
  const m = new RegExp(`^const ${name} = ([\\s\\S]*?);\\n(?=const |// |export |async |function |\\n)`, "m").exec(read("expansion.js"));
  assert.ok(m, `expansion.js defines ${name}`);
  return m[1];
}

test("W-RE2-1b: the copied helpers equal expansion.js's on a fixed input table", async () => {
  const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
  const coveredList = new Function("COVERED", `return ${original("coveredList")};`)(COVERED);
  const parse = new Function(`return ${original("parse")};`)();
  const isMissingTable = new Function(`return ${original("isMissingTable")};`)();
  const one = COVERED.tickers[0];
  const lists = [null, undefined, "TST", [], [one, ` ${one.toLowerCase()} `, one, 7, null, "NOPE"], ["TST", "TS2"], [one, "TST"]];
  for (const v of lists) assert.deepEqual(D.coveredList(v), coveredList(v), JSON.stringify(v));
  for (const [t, f] of [["[1,2]", []], ["null", []], ["", []], ["{bad", null], ['{"a":1}', {}], ["0", 5], [undefined, "x"]]) {
    assert.deepEqual(D.parse(t, f), parse(t, f), String(t));
  }
  for (const e of [new Error("D1_ERROR: no such table: expansion_candidates"), "No Such Table: x", new Error("database is locked"), null, undefined]) {
    assert.equal(D.isMissingTable(e), isMissingTable(e), String(e?.message ?? e));
  }
  assert.deepEqual(D.REJECT_REASONS, X.REJECT_REASONS);
});

test("W-RE2-1b: expansion.js re-exports the moved decision names, the same objects", () => {
  for (const k of ["DECISION_ACTIONS", "allowedActions", "decisionRefusal", "decideCandidate"]) assert.equal(X[k], D[k], k);
  for (const s of ["pending", "approved", "rejected", "known", "compiled", "other"]) assert.deepEqual(X.allowedActions(s), D.allowedActions(s));
  assert.match(read("expansion.js"), /^export const REJECT_REASONS = \[/m, "the app's test reads this line");
  assert.doesNotMatch(read("expansion-decide.js"), /from "\.\/(?!lib\.js|covered\.json)[^"]+"/, "expansion-decide.js imports lib.js and covered.json only");
});

// --- W-RE2-2: the recommendation modules are leaves -----------------------------------------------------------
// The walk follows static imports and re-exports and dynamic import("./x.js") calls.
function walk(start) {
  const seen = new Set();
  const go = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    if (!f.endsWith(".js")) return;
    const code = read(f);
    for (const m of code.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.(?:js|json))"/gm)) go(m[1]);
    for (const m of code.matchAll(/import\(\s*"\.\/([^"]+\.js)"\s*\)/g)) go(m[1]);
  };
  go(start);
  return seen;
}
const FORBIDDEN = ["expansion.js", "ingest.js", "sec-parties.js", "tuning.js", "budget.js", "delivery.js", "discord.js", "auxiliary.js", "index.js", "brief.js"];

test("W-RE2-2: recommend.js, rec-probes.js and rec-sec-seed.js reach none of expansion, ingest, sec-parties, tuning, budget, delivery or discord", () => {
  for (const start of ["recommend.js", "rec-probes.js", "rec-sec-seed.js", "rec-meta.js", "expansion-decide.js"]) {
    const set = walk(start);
    for (const f of FORBIDDEN) assert.ok(!set.has(f), `${start} reaches ${f} (${[...set].join(", ")})`);
  }
  // Their own import lines name only the allowed modules.
  const allowed = { "recommend.js": ["covered.json", "lib.js", "rec-meta.js", "registry.js", "expansion-decide.js", "rec-probes.js", "rec-sec-seed.js"],
    "rec-probes.js": ["lib.js", "rec-meta.js", "excerpt.js", "no-open.js", "closed-address.js"],
    "rec-sec-seed.js": ["covered.json", "lib.js", "rec-meta.js", "excerpt.js", "registry.js"],
    "rec-meta.js": ["lib.js"] };
  for (const [f, list] of Object.entries(allowed)) {
    const got = [...read(f).matchAll(/^\s*import\s[^;]*?from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]);
    assert.deepEqual(got.filter((x) => !list.includes(x)), [], f);
  }
  // sec-parties.js may import the recommendation helpers (that direction only).
  assert.ok(walk("sec-parties.js").has("rec-sec-seed.js"));
  assert.doesNotMatch(read("excerpt.js"), /from "\.\/(?:rec-|recommend)/);
});

test("W-RE2-11: the recommendation modules never write news-monitor-db (env.NEWS statements are SELECTs)", () => {
  for (const f of ["recommend.js", "rec-probes.js", "rec-sec-seed.js", "rec-meta.js"]) {
    const code = read(f);
    for (const m of code.matchAll(/env\.NEWS\.prepare\(([^)]*)\)/g)) assert.match(m[1], /^SQL\.(nominations|txdmv|txdmvTickers|clients|fanout)$/, `${f}: ${m[1]}`);
  }
  const R = read("recommend.js");
  for (const k of ["nominations", "txdmv", "txdmvTickers", "clients", "fanout"]) {
    const m = new RegExp(`\\b${k}: "([^"]+)"`).exec(R);
    assert.ok(m, k);
    assert.match(m[1], /^SELECT\b/, k);
  }
  for (const f of ["recommend.js", "rec-probes.js", "rec-sec-seed.js", "rec-meta.js", "expansion-decide.js"]) {
    assert.doesNotMatch(read(f), /OR REPLACE|REPLACE INTO/, f);
    assert.doesNotMatch(read(f), /\b(?:UPDATE|DELETE FROM|INSERT INTO)\s+(?:items|aux_items|grades|aux_grades|feedback|aux_feedback|raise_examples|audit_log)\b/, f);
  }
});

// --- R21: the public files hold synthetic values only ----------------------------------------------------------
test("R21: the recommendation files name no covered company but TST, no real CIK, accession, filer folder or host", async () => {
  const { readdirSync } = await import("node:fs");
  const TEST = new URL("./", import.meta.url);
  const files = [
    ...readdirSync(TEST).filter((f) => /^(?:rec-|recs-|recommend|portal-recs)/.test(f)).map((f) => new URL(f, TEST)),
    new URL("helpers/rec-fixtures.js", TEST),
    ...readdirSync(SRC).filter((f) => /^(?:rec-|recommend|portal-recs)/.test(f)).map((f) => new URL(f, SRC)),
  ];
  assert.ok(files.length >= 10, String(files.length));
  const { COVERED_NAMES } = await import("../worker/src/rubric.generated.js");
  const names = Object.entries(COVERED_NAMES).flatMap(([t, ns]) => (t === "TST" ? [] : [t, ...ns]));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s)}(?![\\p{L}\\p{N}])`, "u");
  // Reserved names (RFC 2606: .test, example.com) and the refused hosts the probe tests name.
  const OK_HOST = /(?:^|\.)(?:example\.com|sec\.gov|webapi\.legistar\.com)$|\.(?:test|example|invalid)$|^(?:127\.0\.0\.1|localhost)$|\.workers\.dev$|^[a-z0-9-]+$/;
  const FOLDER = new RegExp(["\\/Archives", "edgar", "data", "(\\d+)\\/"].join("\\/"), "g");
  for (const u of files) {
    const text = readFileSync(u, "utf8");
    const f = u.pathname.split("/").pop();
    for (const n of names) assert.doesNotMatch(text, word(n), `${f} names ${n.length > 3 ? "a covered name" : "a covered ticker"}`);
    // 2147483647: the largest id, the unknown candidate of the decide pin (not a CIK).
    for (const m of text.matchAll(/(?<!\d)\d{10}(?!\d)/g)) assert.ok(m[0] === "0000000001" || m[0] === "2147483647", `${f}: a 10-digit CIK`);
    for (const m of text.matchAll(/(?<!\d)\d{18}(?!\d)/g)) assert.match(m[0], /^0000000001/, `${f}: an 18-digit accession`);
    for (const m of text.matchAll(FOLDER)) assert.equal(m[1], "1", `${f}: a filer folder`);
    // A host built from a template (`https://name${k}.test/`) is checked from its literal tail.
    for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)(\$\{[^}]*\}[a-z0-9.-]*)?/gi)) {
      const host = m[2] && !m[1].includes(".") ? m[1] + m[2].replace(/^\$\{[^}]*\}/, "x") : m[1];
      assert.match(host.toLowerCase(), OK_HOST, `${f}: host ${host}`);
    }
  }
});
