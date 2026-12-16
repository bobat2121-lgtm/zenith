// Made-up private copies of Zenith for the copy tests: a00 and a99 (test/fixtures/copies/), which share one company.
// Each test works on a copy of a fixture folder under the system's temporary folder; no test writes into the repo.
// Until the repo has its own rubric templates and a build-rubric with --empty, the stand-ins in test/stubs/ take
// their place in the build.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, openCopy, jsonText } from "../../scripts/copy/common.mjs";
import { buildSources, keyAccountsOf } from "../../scripts/copy/gen-sources.mjs";
import { buildCopy } from "../../scripts/copy/build.mjs";
import { hookJsonImports } from "./worker-env.js";
import { REAL_SCRIPT, SCRIPT } from "../stubs/empty-rubric.mjs";

export { REPO };
export * from "./copy-dbs.js";
export const START = "2026-12-15T12:00:00.000Z";
export const COMMIT = "c".repeat(40);
const FIXTURES = join(REPO, "test", "fixtures", "copies");
const STUBS = join(REPO, "test", "stubs");

const made = [];
export const tempDir = (name = "zenith-copy-") => { const d = mkdtempSync(join(tmpdir(), name)); made.push(d); return d; };
// For a test file's own after().
export const dropTemp = () => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };

// The worktree's files as a build reads a commit's: every tracked file and every new one, as they are now.
let cached = null;
export function worktreeFiles() {
  if (!cached) {
    cached = {};
    const list = execFileSync("git", ["-C", REPO, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "worker", "scripts", "rubric-template", "package.json"], { maxBuffer: 1 << 26 });
    for (const p of new Set(list.toString("utf8").split("\0").filter(Boolean))) if (existsSync(join(REPO, p))) cached[p] = readFileSync(join(REPO, p));
    if (!cached["scripts/rubric-template.mjs"]) cached["scripts/rubric-template.mjs"] = readFileSync(join(STUBS, "rubric-template.mjs"));
    if (!cached["scripts/build-rubric.mjs"].includes("--empty")) {
      cached[`scripts/${REAL_SCRIPT}`] = cached["scripts/build-rubric.mjs"];
      cached["scripts/build-rubric.mjs"] = Buffer.from(SCRIPT);
    }
  }
  return { ...cached };
}

// A fixture's folder in a temporary place, with its out/pool-rows.json. edit(dir) changes it first.
export function copyFolder(copy, { edit, sources = true, parent } = {}) {
  const dir = join(parent ?? tempDir(), copy);
  cpSync(join(FIXTURES, copy), dir, { recursive: true });
  edit?.(dir);
  if (sources) writePool(copy, dir);
  return dir;
}
export function writePool(copy, dir) {
  const { rows } = JSON.parse(readFileSync(join(dir, "sources.json"), "utf8"));
  mkdirSync(join(dir, "out"), { recursive: true });
  const built = buildSources({ copy, rows, keyAccounts: keyAccountsOf(dir), start: START });
  writeFileSync(join(dir, "out", "pool-rows.json"), jsonText(built.poolRows));
  writeFileSync(join(dir, "out", "subscriptions.json"), jsonText(built.subscriptions));
  return built;
}
export const editJson = (file, fn) => { const v = JSON.parse(readFileSync(file, "utf8")); const r = fn(v) ?? v; writeFileSync(file, jsonText(r)); };

// A folder with a finished build. -> { copy, folder, opened, manifest, dir }
export async function builtCopy(copy, { files = {}, empty = false, edit, parent, commit = COMMIT } = {}) {
  const folder = copyFolder(copy, { edit, parent, sources: !empty });
  if (empty) rmSync(join(folder, "rubric"), { recursive: true, force: true });
  const opened = openCopy({ copy, folder });
  const { manifest, notes } = await buildCopy(opened, { files: { ...worktreeFiles(), ...files }, commit, empty });
  return { copy, folder, opened, manifest, notes, dir: join(folder, "out", "build") };
}

// The Worker of a build, loaded from its own folder: { worker, imp }.
export async function loadBuilt(dir) {
  hookJsonImports();
  const imp = (name) => import(pathToFileURL(join(dir, "worker", "src", name)).href);
  return { worker: (await imp("main.js")).default, imp };
}
// The build's [vars], read back from its config.
export function varsOf(dir) {
  const toml = readFileSync(join(dir, "worker", "wrangler.toml"), "utf8");
  return Object.fromEntries([...toml.slice(toml.indexOf("[vars]")).matchAll(/^([A-Z_0-9]+) = (".*")$/gm)].map((m) => [m[1], JSON.parse(m[2])]));
}

// Plainly fake tokens: 43 characters, as the real ones are.
export const FAKE_TOKENS = Object.fromEntries(["ADMIN", "GRADER", "APP", "FEED"].map((n) => [`${n}_TOKEN`, `fake-${n.toLowerCase()}-token-for-tests-only`.padEnd(43, "0")]));
