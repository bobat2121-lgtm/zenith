// A made-up copy for the neutral-rubric tests: the templates filled from test/fixtures/neutral-rubric/
// (tickers TST, TS, TS.B, T2T), built in a temporary tree outside the repo, so no test writes the
// repo's own generated files (npm test runs test files side by side).
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { renderTemplate, coveredList } from "../../scripts/rubric-template.mjs";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURE = join(REPO, "test", "fixtures", "neutral-rubric");
export const fixture = (name) => readFileSync(join(FIXTURE, name), "utf8").replace(/\r\n/g, "\n");
export const TICKERS = JSON.parse(fixture("covered.json")).tickers;
export const SHEET_VALUES = JSON.parse(fixture("sheets.json"));

export const sheetOf = (ticker, over = {}) => renderTemplate("company.md", { ...SHEET_VALUES[ticker], TICKER: ticker, ...over });

// The rubric/ folder of the copy: { "<path>": text }.
export function copyFiles() {
  const sheets = Object.fromEntries(TICKERS.map((t) => [t, sheetOf(t)]));
  const values = { COVERED_LIST: coveredList(sheets, TICKERS), ANALYST_RULES: fixture("analyst-rules.md") };
  const files = { "worker/src/covered.json": fixture("covered.json") };
  for (const f of ["core.md", "auxiliary.md"]) files[`rubric/${f}`] = renderTemplate(f, values);
  for (const f of ["peers.md", "peers.json", "key-accounts.json", "own-names.json"]) files[`rubric/${f}`] = fixture(f);
  for (const [t, text] of Object.entries(sheets)) files[`rubric/companies/${t}.md`] = text;
  return files;
}

const put = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };

// A tree holding only the rubric files and covered.json (enough for the rubric and relations builds),
// or with { worker: true } also scripts/, package.json and the whole of worker/src, so the copy's own
// build scripts run in it and its Worker can be imported. `files` over the default: null leaves one out.
export function copyRoot({ worker = false, files = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "zenith-neutral-"));
  mkdirSync(join(root, "worker", "src"), { recursive: true });
  if (worker) {
    for (const p of ["scripts", "grader", "worker/src", "package.json"]) cpSync(join(REPO, p), join(root, p), { recursive: true });
    for (const g of ["rubric", "calendar", "relations"]) rmSync(join(root, "worker", "src", `${g}.generated.js`));
  }
  for (const [rel, text] of Object.entries({ ...copyFiles(), ...files })) if (text != null) put(root, rel, text);
  return root;
}
export const drop = (root) => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

// Runs a build script. from: the tree whose script runs (this repo, or the copy's own).
export function build(root, script, args = [], { from = REPO } = {}) {
  const r = spawnSync(process.execPath, [join(from, "scripts", script), `--root=${root}`, ...args], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

// The exports of a generated module of the tree.
export function bundle(root, name = "rubric") {
  const text = readFileSync(join(root, "worker", "src", `${name}.generated.js`), "utf8");
  const out = {};
  for (const m of text.matchAll(/^export const (\w+) = ([\s\S]*?);$/gm)) out[m[1]] = JSON.parse(m[2]);
  return { text, ...out };
}
