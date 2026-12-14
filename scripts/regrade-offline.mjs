#!/usr/bin/env node
// The offline recompute for class 4b changes (evaluation redesign step 4; CHANGE-CLASSES.md): grade-check code
// (normalizeGrade, the band and floor code, worker/src/score-bands.js) cannot run old and new side by side in one
// Worker, so stored grades are re-checked here with the old code and the new code, and every changed result is
// listed. No grader cost, no network, nothing written outside a temporary folder.
//
//   node scripts/regrade-offline.mjs --grades <file.json> [--old <ref>] [--new <ref>|.] [--json]
//     --grades  stored grades joined with their items, one object per grade: the grade's fields (item_id, ticker,
//               score, band, rung, event_type, why, flags, confidence, read_source, magnitude_usd, magnitude_pct,
//               status_label, thesis_drivers, note_hook, dup_of) and the item's (title, published, first_seen or
//               nm_first_seen, excerpt, source_key, url, item_ticker). Test grades (replay_grades with their item
//               copy) work the same way. wrangler's `d1 execute --json` output ([{ "results": [...] }]) is read as is.
//               Optional per row: also_ticker (a #TICKER grade), floors and industry (the grade's rubric version's;
//               default: the new ref's bundle).
//     --old     the ref of the old code (default: the merge base of HEAD and origin/main)
//     --new     the ref of the new code (default "." : the working tree)
//
// The fields a stored grade does not keep (for example the grader's raw band word or relations) are listed under
// "missing" so the builder can add them before trusting a "no change".
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "worker/src/lib.js";
// The fields normalizeGrade reads from a raw grade; a stored grade row keeps all but these.
export const RAW_FIELDS = ["item_id", "ticker", "score", "band", "why", "flags", "confidence", "read_source", "event_type", "rung", "status_label",
  "magnitude_usd", "magnitude_pct", "thesis_drivers", "note_hook", "dup_of", "relations"];

let hooked = false;
function hookJson() {
  if (hooked) return;
  hooked = true;
  registerHooks({ load(url, context, next) {
    if (url.startsWith("file:") && url.endsWith(".json") && !context.importAttributes?.type) return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
    return next(url, context);
  } });
}

const git = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
// Copies the relative-import closure of worker/src/lib.js at `ref` into `dir` (for ".", the working tree is imported
// in place). Returns the module path to import.
export function stage(ref, dir) {
  if (ref === ".") return join(ROOT, ENTRY);
  const seen = new Set();
  const walk = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const text = git(["show", `${ref}:${rel}`]);
    const out = join(dir, ...rel.split("/"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    if (!rel.endsWith(".js")) return;
    for (const m of text.matchAll(/(?:import|export)[^"'`;]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      walk(posix.normalize(posix.join(posix.dirname(rel), m[1] || m[2])));
    }
  };
  walk(ENTRY);
  walk("worker/src/covered.json"); // the covered list the grade is checked against
  return join(dir, ...ENTRY.split("/"));
}

const asList = (v) => { if (Array.isArray(v)) return v; try { const j = JSON.parse(v); return Array.isArray(j) ? j : []; } catch { return []; } };
// One stored row as normalizeGrade's inputs.
export function inputsOf(row) {
  const raw = {};
  for (const f of RAW_FIELDS) if (row[f] !== undefined && row[f] !== null) raw[f] = row[f];
  raw.item_id = String(row.item_id);
  raw.flags = asList(row.flags);
  if (row.thesis_drivers != null) raw.thesis_drivers = asList(row.thesis_drivers);
  if (row.read_source != null) raw.read_source = row.read_source === true || Number(row.read_source) === 1;
  const ownTicker = row.item_ticker ?? row.ticker;
  const item = { id: Number(row.item_id), ticker: ownTicker, title: row.title ?? "", published: row.published ?? null, first_seen: row.first_seen ?? row.nm_first_seen ?? null,
    excerpt: row.excerpt ?? null, source_key: row.source_key ?? "", url: row.url ?? null };
  const also = row.also_ticker ?? (row.ticker && row.ticker !== ownTicker ? row.ticker : null);
  const missing = RAW_FIELDS.filter((f) => row[f] === undefined);
  return { raw, item, also, missing };
}
const resultOf = (r) => (r?.ok ? { ok: true, score: r.grade.score, band: r.grade.band, flags: [...(r.grade.flags_list || asList(r.grade.flags))].sort() } : { ok: false, error: String(r?.error || "?").slice(0, 160) });

// Re-checks every row with both codes. Returns { rows, changed: [{item_id, ticker, old, new}], missing: {field: n} }.
export async function recompute(rows, { oldLib, newLib, covered, floors, industry }) {
  const changed = [], missing = {};
  for (const row of rows) {
    const { raw, item, also, missing: m } = inputsOf(row);
    for (const f of m) missing[f] = (missing[f] || 0) + 1;
    const fl = row.floors ? (typeof row.floors === "string" ? JSON.parse(row.floors) : row.floors) : floors;
    const ind = row.industry ? (typeof row.industry === "string" ? JSON.parse(row.industry) : row.industry) : industry;
    const run = (lib) => { try { return resultOf(lib.normalizeGrade(structuredClone(raw), item, also, covered, fl, { industry: ind })); } catch (e) { return { ok: false, error: `threw: ${String(e?.message || e).slice(0, 120)}` }; } };
    const a = run(oldLib), b = run(newLib);
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push({ item_id: row.item_id, ticker: row.ticker ?? item.ticker, old: a, new: b });
  }
  return { rows: rows.length, changed, missing };
}

function readRows(path) {
  const j = JSON.parse(readFileSync(path, "utf8"));
  return Array.isArray(j) && j[0]?.results ? j.flatMap((x) => x.results) : Array.isArray(j) ? j : [];
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const gradesPath = arg("--grades");
  if (!gradesPath) { console.error("usage: node scripts/regrade-offline.mjs --grades <file.json> [--old <ref>] [--new <ref>|.] [--json]"); process.exitCode = 2; return; }
  let oldRef = arg("--old");
  if (!oldRef) { try { oldRef = git(["merge-base", "HEAD", "origin/main"]).trim(); } catch { oldRef = "origin/main"; } }
  const newRef = arg("--new") || ".";
  hookJson();
  const dir = mkdtempSync(join(tmpdir(), "zenith-regrade-"));
  try {
    const oldLib = await import(pathToFileURL(stage(oldRef, join(dir, "old"))).href);
    const newPath = stage(newRef, join(dir, "new"));
    const newLib = await import(pathToFileURL(newPath).href);
    const gen = await import(pathToFileURL(join(dirname(newPath), "rubric.generated.js")).href);
    const coveredText = readFileSync(join(dirname(newPath), "covered.json"), "utf8");
    const r = await recompute(readRows(gradesPath), { oldLib, newLib, covered: JSON.parse(coveredText).tickers, floors: newLib.parseFloors(gen.CORE), industry: gen.INDUSTRY });
    const out = { old: oldRef, new: newRef, ...r };
    if (argv.includes("--json")) { console.log(JSON.stringify(out, null, 2)); return; }
    console.log(`re-checked ${r.rows} stored grade(s) with ${oldRef.slice(0, 12)} and ${newRef === "." ? "the working tree" : newRef.slice(0, 12)}: ${r.changed.length} changed`);
    for (const c of r.changed) console.log(`  item ${c.item_id} ${c.ticker}: ${c.old.ok ? `${c.old.score} ${c.old.band}` : `rejected (${c.old.error})`} -> ${c.new.ok ? `${c.new.score} ${c.new.band}` : `rejected (${c.new.error})`}`);
    const miss = Object.entries(r.missing).filter(([, n]) => n === r.rows).map(([f]) => f);
    if (miss.length) console.log(`missing from every row (add them before trusting "no change" where the code reads them): ${miss.join(", ")}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => { console.error(`regrade-offline: ${e?.message || e}`); process.exitCode = 1; });
}
