#!/usr/bin/env node
// The change class of a diff (evaluation redesign step 4; CHANGE-CLASSES.md). Report only: it names the class of
// each changed file and the check that class gets, and always exits 0. It is advice, never a merge gate; a builder
// may raise a class, never lower it.
//
//   node scripts/change-class.mjs [--base <ref>] [--head <ref>|.] [--items <file.json>] [--json]
//     --base   the ref the change is measured from (default: the merge base of HEAD and origin/main)
//     --head   the ref of the change (default HEAD); "." reads the working tree
//     --items  recent items, [{ "id": ..., "title": "..." }] (or wrangler's [{ "results": [...] }]): prints the routing
//              diff of a MATCH change (which items newly route to a name, and which leave it)
//     --json   one JSON object instead of text
//
// The rules (CHANGE-CLASSES.md):
//   0 no grader effect; 1 intake; 2 raise-only company content; 3 company content that can lower;
//   4 shared scoring rules; 4b grade-check code; 5 grader-input switch; 6 grader mechanics; R a revert.
//   An added sheet line is 3, not 2, when it holds a score range whose top is under the For You line (60), a word
//   such as cap, at most, ceiling, noise or reject, or a 0-15 style range. A removed or edited sheet line is 3. A
//   MATCH change that removes a term, or moves a recent item away from a name, is 3. A covered-list add is 2 when the
//   name's sheet comes in the same change, else 1; a drop of a name that has a sheet is 3.
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMatch } from "./rubric-hash.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FOR_YOU_LINE = 60;
export const RANK = { R: 8, 4: 7, 3: 6, "4b": 5, 5: 4, 6: 3, 2: 2, 1: 1, 0: 0 };
export const CHECKS = {
  0: "npm test, including the grader byte tests (minutes)",
  1: "npm test; the valve and intake tiles after deploy (minutes)",
  2: "ships at once; the automatic company check after deploy (by the next morning)",
  3: "old-versus-new check on that company before deploy (waits for its own check)",
  4: "full old-versus-new check before deploy, an automatic re-check after, then the 72-hour watch",
  "4b": "offline recompute of stored live and test grades with old and new code (scripts/regrade-offline.mjs)",
  5: "before/after input check on 20-40 recent items, then the 48-hour watch; the switch is the undo",
  6: "CLI byte tests in npm test, then a 10-item smoke run",
  R: "none before; a mirror check after",
};
// Intake: collection, routing, dedup, gates and the collector.
const INTAKE = /^worker\/src\/(ingest[\w-]*|claimable|budget|intake[\w-]*|dedup[\w-]*|story[\w-]*|route[\w-]*|reroute[\w-]*|catalog[\w-]*|wargov|bill-lines|enrich[\w-]*|excerpt|aux-text|aux-sources|left-out[\w-]*|gate[\w-]*|records)\.(js|json)$/;
// Grade-check code: bands, floors and the grade normalizer.
const GRADE_CHECK = /^worker\/src\/(score-bands|industry-links)\.js$/;
const GRADE_CHECK_FNS = /\b(normalizeGrade|parseFloors|capUndated|sightingAgeDays)\b/;
// Grader-input switches (class 5) when their value changes in wrangler.toml.
const INPUT_SWITCHES = /\b(CLAIM_CUT|MORE_READS|MORE_READS_VIEW|TEXT_BUDGETS|RAISE_EXAMPLES|TEXT_REGRADE|OWNER_NUMBER|FACTS_ASK|RULES_ASK|GROUND_CHECK|GRADE_DIRECTION)\b/;
const LOWERING = /\b(cap|caps|capped|at most|ceiling|noise|reject|rejects)\b/i;

let CWD = ROOT;
const git = (args) => execFileSync("git", args, { cwd: CWD, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
function show(ref, path) {
  if (ref === ".") return existsSync(join(CWD, path)) ? readFileSync(join(CWD, path), "utf8") : null;
  try { return git(["show", `${ref}:${path}`]); } catch { return null; }
}
function listSheets(ref) {
  if (ref === ".") return git(["ls-files", "rubric/companies"]).split("\n").filter((f) => /^rubric\/companies\/[A-Z]+\.md$/.test(f));
  try { return git(["ls-tree", "--name-only", `${ref}`, "rubric/companies/"]).split("\n").filter((f) => /^rubric\/companies\/[A-Z]+\.md$/.test(f)); } catch { return []; }
}
function matchAt(ref) {
  const companies = {};
  for (const f of listSheets(ref)) { const t = show(ref, f); if (t != null) companies[f.slice(17, -3)] = t; }
  const ka = show(ref, "rubric/key-accounts.json");
  const cov = show(ref, "worker/src/covered.json");
  const tickers = cov ? JSON.parse(cov).tickers || [] : [];
  return { MATCH: buildMatch(companies, ka ? JSON.parse(ka) : {}, tickers), companies, tickers };
}

// The lines a diff of one file adds and removes (content only), and its hunk headers.
export function diffLines(patch) {
  const added = [], removed = [], hunks = [];
  for (const l of String(patch || "").split("\n")) {
    if (l.startsWith("+++") || l.startsWith("---")) continue;
    if (l.startsWith("@@")) hunks.push(l);
    else if (l.startsWith("+")) added.push(l.slice(1));
    else if (l.startsWith("-")) removed.push(l.slice(1));
  }
  return { added, removed, hunks };
}

// The line numbers a diff of one file removes (in the base) and adds (in the head), from its hunk headers.
export function changedLineNumbers(patch) {
  const old = [], add = [];
  let o = 0, n = 0, inHunk = false;
  for (const l of String(patch || "").split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) { o = Number(h[1]); n = Number(h[2]); inHunk = true; continue; }
    if (!inHunk || l.startsWith("\\")) continue;
    if (l.startsWith("-")) old.push(o++);
    else if (l.startsWith("+")) add.push(n++);
    else if (l.startsWith(" ") || l === "") { o++; n++; }
    else inHunk = false; // the next file's header
  }
  return { old, add };
}

// The line ranges (1-based, inclusive) of GRADER.md's procedure steps: { 4: [from, to], ... }. A step starts at a
// top-level numbered item ("4. **Grade in batches**") or a numbered heading ("## 4. Score") and runs until the next
// step with a higher number or a level 1-2 heading.
export function stepRanges(text) {
  const lines = String(text ?? "").split("\n");
  const marks = lines.map((l) => {
    const m = /^(?:#{1,6}\s+)?(\d+)\.\s/.exec(l);
    if (m) return { step: Number(m[1]) };
    return /^#{1,2}\s/.test(l) ? { step: null } : null;
  });
  const out = {};
  marks.forEach((m, i) => {
    if (!m || m.step == null || out[m.step]) return;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) if (marks[j] && (marks[j].step == null || marks[j].step > m.step)) { end = j; break; }
    out[m.step] = [i + 1, end];
  });
  return out;
}
export const SCORING_STEPS = [4, 7];
// Whether a GRADER.md diff touches scoring wording: a changed line inside step 4 or 7 of the file it belongs to (base
// for removed lines, head for added ones), or wording that names those steps. When neither step 4 nor step 7 can be
// found in a file the edit counts as scoring (a class may be raised, never lowered). { scoring, why }.
export function graderScoring(patch, baseText, headText) {
  const d = diffLines(patch);
  if ([...d.hunks, ...d.added, ...d.removed].some((l) => /step\s*[47]\b|^#+\s*[47]\./i.test(l))) return { scoring: true, why: "names step 4 or 7" };
  const { old, add } = changedLineNumbers(patch);
  const inside = (text, nums) => {
    if (text == null || !nums.length) return { found: true, hit: false };
    const r = stepRanges(text);
    const ks = SCORING_STEPS.filter((k) => r[k]);
    if (!ks.length) return { found: false, hit: true };
    return { found: true, hit: nums.some((x) => ks.some((k) => x >= r[k][0] && x <= r[k][1])) };
  };
  const a = inside(baseText, old), b = inside(headText, add);
  if (!a.found || !b.found) return { scoring: true, why: "neither step 4 nor step 7 could be found" };
  return a.hit || b.hit ? { scoring: true, why: "a changed line inside step 4 or 7" } : { scoring: false, why: "no changed line inside steps 4 and 7" };
}

// The class of a sheet edit from its added and removed lines: { cls, why }.
export function sheetClass({ added, removed }) {
  const real = (xs) => xs.filter((l) => l.trim() !== "");
  const rem = real(removed), add = real(added);
  if (rem.length) return { cls: 3, why: `${rem.length} sheet line(s) edited or deleted` };
  for (const l of add) {
    if (LOWERING.test(l)) return { cls: 3, why: `an added line holds a lowering word: "${l.trim().slice(0, 80)}"` };
    for (const m of l.matchAll(/\b(\d{1,3})\s*(?:-|–|to)\s*(\d{1,3})\b/g)) {
      const lo = Number(m[1]), hi = Number(m[2]);
      if (lo <= 100 && hi <= 100 && lo <= hi && hi < FOR_YOU_LINE) return { cls: 3, why: `an added line holds a range under the For You line: ${m[0]}` };
    }
  }
  return { cls: 2, why: add.length ? `${add.length} added line(s), none that caps` : "whitespace only" };
}

// Routing under one MATCH: { itemId: [tickers] } for items whose title names a ticker's terms or accounts.
export async function routes(MATCH, items) {
  const { phraseRegex } = await import("../worker/src/lib.js");
  const res = Object.entries(MATCH).map(([t, m]) => [t, phraseRegex([...(m.terms || []), ...(m.accounts || [])])]);
  const out = {};
  for (const it of items) out[it.id] = res.filter(([, re]) => re && re.test(String(it.title || ""))).map(([t]) => t);
  return out;
}

// The classification: { primary, files: [{path, cls, why}], routing? }.
// cwd: the repository (default this one; the tests pass a synthetic one).
export async function classify({ base, head = "HEAD", items = null, cwd = ROOT } = {}) {
  CWD = cwd;
  const range = head === "." ? [base] : [base, head];
  const names = git(["diff", "--name-status", ...range]).split("\n").filter(Boolean).map((l) => l.split("\t"));
  const subject = head === "." ? "" : git(["log", "-1", "--format=%s", head]).trim();
  const files = [];
  const put = (path, cls, why) => files.push({ path, cls: String(cls), why });
  if (/^Revert "/.test(subject)) put("(commit)", "R", `the change is a revert: ${subject.slice(0, 80)}`);
  let matchChanged = false;
  const patch = (path) => git(["diff", ...range, "--", path]);
  for (const [status, path, path2] of names) {
    const p = path2 || path;
    if (/^rubric\/companies\/[A-Z]+\.md$/.test(p)) {
      matchChanged = true;
      if (status.startsWith("D")) put(p, 3, "a sheet is deleted");
      else if (status.startsWith("A")) put(p, 2, "a new sheet (class 2 when its covered-list entry lands in the same change)");
      else { const s = sheetClass(diffLines(patch(p))); put(p, s.cls, s.why); }
    } else if (p === "rubric/core.md" || p === "rubric/peers.md") put(p, 4, "a shared scoring rule");
    else if (p === "rubric/auxiliary.md") put(p, 4, "the auxiliary rubric (its own version; no automatic check yet)");
    else if (p === "rubric/key-accounts.json") { matchChanged = true; put(p, 2, "key accounts (class 3 if a term is removed or an item leaves a name: see MATCH below)"); }
    else if (p.startsWith("rubric/candidate/")) put(p, 4, "a candidate overlay (retired: upload a branch copy instead)");
    else if (p === "worker/src/covered.json") matchChanged = true;
    else if (p === "scripts/rubric-hash.mjs" || p === "scripts/build-rubric.mjs") put(p, 4, "computes the rubric version and MATCH");
    else if (GRADE_CHECK.test(p)) put(p, "4b", "band, floor or industry check code");
    else if (p === "worker/src/lib.js") {
      const d = diffLines(patch(p));
      if ([...d.added, ...d.removed, ...d.hunks].some((l) => GRADE_CHECK_FNS.test(l))) put(p, "4b", "touches normalizeGrade or the floor code");
      else put(p, 0, "shared helpers (raise the class if it changes what the grader is sent)");
    } else if (p === "grader/GRADER.md") {
      const g = graderScoring(patch(p), show(base, p), show(head, p));
      put(p, g.scoring ? 4 : 6, g.scoring ? `scoring wording in GRADER.md steps 4 or 7 (${g.why}; only the daily sentinel sees it until step 8)` : "grader mechanics");
    } else if (p.startsWith("grader/")) put(p, 6, "the grader CLI (mechanics)");
    else if (p === "wrangler.toml") {
      const d = diffLines(patch(p));
      const sw = [...d.added, ...d.removed].filter((l) => INPUT_SWITCHES.test(l));
      put(p, sw.length ? 5 : 0, sw.length ? `a grader-input switch changes: ${sw.map((l) => l.trim().split(/\s*=/)[0]).join(", ")}` : "Worker config");
    } else if (p === "worker/src/rubric.generated.js") put(p, 0, "generated from rubric/ (its class is the rubric files')");
    else if (/^worker\/src\/(replay|compare|packs|golden-docs|ground-replay)\.js$/.test(p)) put(p, 0, "test machinery: no live grading effect (its own tests in npm test)");
    else if (INTAKE.test(p)) put(p, 1, "intake: collection, routing, dedup or gates");
    else put(p, 0, "no grader effect");
  }
  let routing = null;
  if (matchChanged) {
    const a = matchAt(base), b = matchAt(head);
    const added = b.tickers.filter((t) => !a.tickers.includes(t)), dropped = a.tickers.filter((t) => !b.tickers.includes(t));
    for (const t of added) put("worker/src/covered.json", b.companies[t] ? 2 : 1, b.companies[t] ? `adds ${t} with its sheet` : `adds ${t}, no sheet yet (no new rubric version)`);
    for (const t of dropped) put("worker/src/covered.json", a.companies[t] ? 3 : 1, a.companies[t] ? `drops ${t}, which has a sheet` : `drops ${t}, which has no sheet`);
    const removedTerms = [];
    for (const t of Object.keys(a.MATCH)) {
      const was = [...(a.MATCH[t].terms || []), ...(a.MATCH[t].accounts || [])];
      const now = new Set([...(b.MATCH[t]?.terms || []), ...(b.MATCH[t]?.accounts || [])]);
      const gone = was.filter((x) => !now.has(x));
      if (gone.length && b.MATCH[t]) removedTerms.push(`${t}: ${gone.length} term(s) removed`);
    }
    if (removedTerms.length) put("(MATCH)", 3, removedTerms.join("; "));
    if (items) {
      const ra = await routes(a.MATCH, items), rb = await routes(b.MATCH, items);
      const arrive = [], leave = [];
      for (const it of items) {
        for (const t of rb[it.id]) if (!ra[it.id].includes(t)) arrive.push({ id: it.id, ticker: t });
        for (const t of ra[it.id]) if (!rb[it.id].includes(t)) leave.push({ id: it.id, ticker: t });
      }
      routing = { items: items.length, arrive, leave };
      if (leave.length) put("(MATCH)", 3, `${leave.length} recent item(s) would leave a name`);
    }
  }
  const primary = files.reduce((m, f) => (RANK[f.cls] > RANK[m] ? f.cls : m), "0");
  return { base, head, primary, check: CHECKS[primary], files, routing };
}

function readItems(path) {
  const j = JSON.parse(readFileSync(path, "utf8"));
  const list = Array.isArray(j) && j[0]?.results ? j.flatMap((x) => x.results) : j;
  return list.filter((x) => x && x.id != null).map((x) => ({ id: x.id, title: x.title }));
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const head = arg("--head") || "HEAD";
  let base = arg("--base");
  if (!base) {
    try { base = git(["merge-base", head === "." ? "HEAD" : head, "origin/main"]).trim(); } catch { base = "origin/main"; }
  }
  const items = arg("--items") ? readItems(arg("--items")) : null;
  const r = await classify({ base, head, items });
  if (argv.includes("--json")) { console.log(JSON.stringify(r, null, 2)); return; }
  console.log(`class ${r.primary}: ${r.check}`);
  for (const f of r.files) console.log(`  ${f.cls.padEnd(2)} ${f.path}: ${f.why}`);
  if (r.routing) {
    console.log(`routing diff over ${r.routing.items} recent item(s): ${r.routing.arrive.length} arrive, ${r.routing.leave.length} leave`);
    for (const x of r.routing.arrive) console.log(`  + item ${x.id} -> ${x.ticker}`);
    for (const x of r.routing.leave) console.log(`  - item ${x.id} leaves ${x.ticker}`);
  }
  console.log("Advice only: a builder may raise a class, never lower it.");
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => { console.error(`change-class: ${e?.message || e}`); process.exitCode = 0; });
}
