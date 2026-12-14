// Evaluation redesign step 4 (synthetic fixtures only): the class script (scripts/change-class.mjs, report only) and
// the class 4b offline recompute (scripts/regrade-offline.mjs).
// CC-1 the raise-only rules for an added sheet line; CC-2 each class on a synthetic repository; CC-3 the covered-list
// rules; CC-4 a MATCH change: removed terms and the routing diff; CC-5 a revert; CC-6 GRADER.md steps 4 and 7 found
// by line number; RG-1 the offline recompute lists every changed result and the fields a stored grade lacks; RG-2
// the working tree's normalizeGrade loads and re-checks a grade.
// Tickers TST and SYN, example.com URLs; the synthetic repository lives in a temporary folder.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const CC = await import("../scripts/change-class.mjs");
const RG = await import("../scripts/regrade-offline.mjs");

const sheet = (terms = "[Testco]", body = "") => `---\nbase_usd: 100000000\nterms: ${terms}\n---\n# TST\n\nA synthetic sheet.${body}\n`;
function repo() {
  const root = mkdtempSync(join(tmpdir(), "zenith-cc-"));
  const g = (...a) => execFileSync("git", ["-c", "user.name=Syn", "-c", "user.email=syn@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: root, encoding: "utf8" });
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  g("init", "-q");
  put("rubric/core.md", "# Synthetic core\n\nRule one.\n");
  put("rubric/peers.md", "# Synthetic peers\n");
  put("rubric/companies/TST.md", sheet());
  put("rubric/key-accounts.json", JSON.stringify({ company_names: { TST: ["Testco Holdings"] }, TST: [{ name: "Syn Agency", terms: ["Syn Agency"] }] }));
  put("worker/src/covered.json", JSON.stringify({ tickers: ["TST"] }));
  put("worker/src/score-bands.js", "export const X = 1;\n");
  put("grader/GRADER.md", "# Grader\n\n## 4. Score\n\nScore it.\n\n## 9. Print\n\nPrint it.\n");
  put("wrangler.toml", "[vars]\nCLAIM_CUT = \"off\"\nOTHER = \"1\"\n");
  put("README.md", "Synthetic.\n");
  g("add", "-A"); g("commit", "-q", "-m", "base");
  const base = g("rev-parse", "HEAD").trim();
  const commit = (msg = "change") => { g("add", "-A"); g("commit", "-q", "-m", msg); return g("rev-parse", "HEAD").trim(); };
  return { root, put, commit, base, g, done: () => rmSync(root, { recursive: true, force: true }) };
}
const cls = async (r, head, items) => CC.classify({ base: r.base, head, items, cwd: r.root });

test("CC-1: an added sheet line is class 3 when it caps, holds a lowering word or a range under the For You line; otherwise 2; any removed line is 3", () => {
  const s = (added, removed = []) => CC.sheetClass({ added, removed });
  assert.equal(s(["Holding news raises the score."]).cls, 2);
  assert.equal(s(["Minor holding news 0-15."]).cls, 3);
  assert.equal(s(["Routine notices: 20-45."]).cls, 3);
  assert.equal(s(["Major awards 60-80."]).cls, 2, "a range reaching the For You line is a raise");
  for (const w of ["at most 30", "a ceiling of 50", "treat as noise", "reject it", "cap it"]) assert.equal(s([`Fund flows: ${w}.`]).cls, 3, w);
  assert.equal(s(["New line."], ["Old line."]).cls, 3);
  assert.equal(s(["", "  "], ["  "]).cls, 2, "whitespace only");
  assert.deepEqual(CC.diffLines("--- a/x\n+++ b/x\n@@ -1 +1 @@ ctx\n-old\n+new\n same"), { added: ["new"], removed: ["old"], hunks: ["@@ -1 +1 @@ ctx"] });
});

test("CC-2: each class on a synthetic repository, the primary class the most severe", async () => {
  const r = repo();
  try {
    r.put("README.md", "Synthetic, edited.\n");
    let x = await cls(r, r.commit());
    assert.deepEqual([x.primary, x.files.map((f) => f.cls)], ["0", ["0"]]);
    r.put("rubric/companies/TST.md", sheet("[Testco]", "\n\nHolding news raises the score."));
    x = await cls(r, r.commit());
    assert.equal(x.primary, "2");
    r.put("rubric/companies/TST.md", sheet("[Testco]", "\n\nHolding news raises the score.\n\nMinor holding news 0-15."));
    x = await cls(r, r.commit());
    assert.equal(x.primary, "3", JSON.stringify(x.files));
    r.put("worker/src/score-bands.js", "export const X = 2;\n");
    x = await cls(r, r.commit());
    assert.equal(x.primary, "3", "3 outranks 4b");
    assert.ok(x.files.some((f) => f.cls === "4b" && f.path === "worker/src/score-bands.js"));
    r.put("rubric/core.md", "# Synthetic core\n\nRule one, edited.\n");
    x = await cls(r, r.commit());
    assert.equal(x.primary, "4");
    assert.match(x.check, /72-hour watch/);
  } finally { r.done(); }
  const r2 = repo();
  try {
    r2.put("grader/GRADER.md", "# Grader\n\n## 4. Score\n\nScore it.\n\n## 9. Print\n\nPrint it twice.\n");
    let x = await cls(r2, r2.commit());
    assert.equal(x.primary, "6", JSON.stringify(x.files));
    r2.put("wrangler.toml", "[vars]\nCLAIM_CUT = \"on\"\nOTHER = \"1\"\n");
    x = await cls(r2, r2.commit());
    assert.equal(x.primary, "5");
    assert.match(x.files.find((f) => f.path === "wrangler.toml").why, /CLAIM_CUT/);
    r2.put("worker/src/ingest.js", "export const Y = 1;\n");
    r2.put("README.md", "x\n");
    x = await cls(r2, r2.commit());
    assert.equal(x.files.find((f) => f.path === "worker/src/ingest.js").cls, "1", "intake");
    assert.equal(x.primary, "5");
    r2.put("README.md", "y\n");
    x = await CC.classify({ base: r2.base, head: ".", cwd: r2.root });
    assert.ok(x.files.some((f) => f.path === "README.md"), "the working tree");
  } finally { r2.done(); }
});

test("CC-3: the covered list: an add with its sheet is 2, without is 1; a drop of a name with a sheet is 3", async () => {
  const r = repo();
  try {
    r.put("worker/src/covered.json", JSON.stringify({ tickers: ["TST", "SYN"] }));
    let x = await cls(r, r.commit());
    assert.deepEqual(x.files.map((f) => [f.path, f.cls]), [["worker/src/covered.json", "1"]]);
    r.put("rubric/companies/SYN.md", sheet("[Synco]").replace("# TST", "# SYN"));
    r.put("worker/src/covered.json", JSON.stringify({ tickers: ["TST", "SYN"] }));
    x = await CC.classify({ base: r.base, head: r.commit(), cwd: r.root });
    assert.ok(x.files.some((f) => f.path === "worker/src/covered.json" && f.cls === "2"), JSON.stringify(x.files));
    assert.equal(x.primary, "2");
    r.put("worker/src/covered.json", JSON.stringify({ tickers: ["SYN"] }));
    x = await CC.classify({ base: r.base, head: r.commit(), cwd: r.root });
    assert.equal(x.primary, "3");
    assert.match(x.files.find((f) => f.cls === "3").why, /drops TST, which has a sheet/);
  } finally { r.done(); }
});

test("CC-4: a MATCH change that removes a term is 3; the routing diff lists items that arrive and leave", async () => {
  const r = repo();
  try {
    r.put("rubric/key-accounts.json", JSON.stringify({ company_names: { TST: ["Testco Holdings"] }, TST: [{ name: "Syn Agency", terms: ["Syn Agency", "Syn Bureau"] }] }));
    const items = [{ id: 1, title: "Syn Bureau awards a synthetic contract" }, { id: 2, title: "Testco wins an order" }, { id: 3, title: "Unrelated news" }];
    let x = await cls(r, r.commit(), items);
    assert.equal(x.primary, "2", "an added term that moves nothing away");
    assert.deepEqual(x.routing, { items: 3, arrive: [{ id: 1, ticker: "TST" }], leave: [] });
    r.put("rubric/companies/TST.md", sheet("[Testcorp]"));
    x = await cls(r, r.commit(), items);
    assert.equal(x.primary, "3");
    assert.deepEqual(x.routing.leave, [{ id: 2, ticker: "TST" }]);
    assert.ok(x.files.some((f) => f.path === "(MATCH)" && /term\(s\) removed/.test(f.why)));
  } finally { r.done(); }
});

test("CC-5: a revert is class R", async () => {
  const r = repo();
  try {
    r.put("rubric/core.md", "# Synthetic core\n\nRule two.\n");
    const c = r.commit("A synthetic rule");
    r.g("revert", "--no-edit", c);
    const head = r.g("rev-parse", "HEAD").trim();
    const x = await CC.classify({ base: c, head, cwd: r.root });
    assert.equal(x.primary, "R");
  } finally { r.done(); }
});

test("CC-6: a GRADER.md edit deep inside a numbered step 4 or 7 is class 4 though no hunk shows the step; elsewhere it is 6", async () => {
  const filler = (k) => Array.from({ length: 20 }, (_, i) => `   Synthetic line ${k}.${i + 1}.`).join("\n");
  const md = (four = "", seven = "", eight = "") => `# Grader\n\n## Procedure\n\n1. **One.** x\n${filler(1)}\n4. **Grade in batches.** x\n${filler(4)}${four}\n5. **Five.** x\n${filler(5)}\n` +
    `7. **Replay pass.** x\n${filler(7)}${seven}\n8. **Report.** x\n${filler(8)}${eight}\n\n## Rules\n\nA rule.\n`;
  const r = repo();
  try {
    r.put("grader/GRADER.md", md());
    r.commit("numbered steps");
    const base = r.g("rev-parse", "HEAD").trim();
    const at = async (text) => { r.put("grader/GRADER.md", text); const head = r.commit(); const x = await CC.classify({ base, head, cwd: r.root }); r.g("reset", "-q", "--hard", base); return x; };
    for (const [name, text] of [["step 4", md("\n   Score it lower.")], ["step 7", md("", "\n   Score replays lower.")]]) {
      const x = await at(text);
      assert.deepEqual([x.primary, x.files[0].cls], ["4", "4"], `${name}: ${JSON.stringify(x.files)}`);
    }
    const removed = await at(md().replace("   Synthetic line 4.12.\n", ""));
    assert.equal(removed.primary, "4", "a removed line inside step 4");
    const x = await at(md("", "", "\n   Print the counts."));
    assert.deepEqual([x.primary, x.files[0].why], ["6", "grader mechanics"], "step 8 is mechanics");
    assert.deepEqual(CC.stepRanges("x\n4. A\nb\n5. C\n## R\n7. D\n"), { 4: [2, 3], 5: [4, 4], 7: [6, 7] });
    assert.equal(CC.graderScoring("@@ -1 +1 @@\n-a\n+b\n", "a\n", "b\n").scoring, true, "no step 4 or 7 found: scoring");
  } finally { r.done(); }
});

test("RG-1: the offline recompute lists every changed result and the fields a stored grade lacks", async () => {
  const row = { item_id: 7, ticker: "TST", score: 72, band: "digest", why: "w", flags: '["reason:material"]', confidence: 0.7, read_source: 1,
    title: "Synthetic Co wins a synthetic order", published: "2026-01-05T00:00:00Z", nm_first_seen: "2026-01-05T01:00:00Z", source_key: "syn_src", url: "https://example.com/x" };
  const { raw, item, also, missing } = RG.inputsOf(row);
  assert.deepEqual([raw.item_id, raw.flags, raw.read_source, item.first_seen, item.ticker, also], ["7", ["reason:material"], true, "2026-01-05T01:00:00Z", "TST", null]);
  assert.ok(missing.includes("relations") && missing.includes("event_type"));
  const lib = (cap) => ({ normalizeGrade: (r) => ({ ok: true, grade: { score: Math.min(r.score, cap), band: "digest", flags: r.flags } }) });
  const same = await RG.recompute([row, { ...row, item_id: 8, score: 50 }], { oldLib: lib(100), newLib: lib(100), covered: ["TST"], floors: {}, industry: {} });
  assert.deepEqual([same.rows, same.changed], [2, []]);
  const moved = await RG.recompute([row, { ...row, item_id: 8, score: 50 }], { oldLib: lib(100), newLib: lib(60), covered: ["TST"], floors: {}, industry: {} });
  assert.deepEqual(moved.changed.map((c) => [c.item_id, c.old.score, c.new.score]), [[7, 72, 60]]);
  const thrown = await RG.recompute([row], { oldLib: lib(100), newLib: { normalizeGrade: () => { throw new Error("boom"); } }, covered: [], floors: {}, industry: {} });
  assert.match(thrown.changed[0].new.error, /threw: boom/);
});

test("RG-2: the working tree's normalizeGrade loads and re-checks a stored grade the same way twice", async () => {
  const lib = await import(pathToFileURL(RG.stage(".", "")).href);
  const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
  const T = COVERED.tickers.find((t) => /^[A-Z]{3,5}$/.test(t));
  const row = { item_id: 7, ticker: T, score: 55, band: "borderline", why: "w", flags: '["reason:material"]', confidence: 0.7, read_source: 1,
    title: "Synthetic Co wins a synthetic order", published: "2026-01-05T00:00:00Z", nm_first_seen: "2026-01-05T01:00:00Z", source_key: "syn_src", url: "https://example.com/x" };
  const r = await RG.recompute([row], { oldLib: lib, newLib: lib, covered: COVERED.tickers, floors: null, industry: null });
  assert.deepEqual(r.changed, []);
  const { raw, item } = RG.inputsOf(row);
  const ok = lib.normalizeGrade(raw, item, null, COVERED.tickers, null);
  assert.equal(ok.ok, true, ok.error);
});
