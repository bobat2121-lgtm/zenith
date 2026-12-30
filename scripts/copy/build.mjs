// Builds one copy of Zenith: the Worker's code from a commit, the catalog from the copy's own list of sources, and the
// rubric from the neutral templates and the copy's own folder. The result is out/build/, deployed from there, and
// out/manifest.json, the SHA-256 of every file in it. The same commit and the same folder give the same manifest.
// out/lists/ keeps what the build read of the folder: sources.json, copy.json and rubric/ as they were at that moment.
//   node scripts/copy/build.mjs --copy=<id> --folder=<dir> [--commit=<ref>] [--empty]
//     --commit   the commit to build (default HEAD). The code that builds must be that commit's own.
//     --empty    a copy with no rubric and no source yet: it starts, shows empty pages and refuses to grade. It is
//                asked for by name, because a wrong folder must never put an empty copy over a working one.
//
// It stops when a database number in copy.json, or a sheet, is another copy's: both come from a copied folder. The build
// would hold another analyst's research, or write into their databases until a later check saw it.
//
// What goes in from the commit: worker/, scripts/, rubric-template/ and package.json. The main Zenith's rubric,
// registry, catalog, generated modules and config stay out: the folder where an analyst's research runs must not hold
// them, and a company both cover must not bring the main one's rivals or sheet along.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSources, keyAccountsOf, requireClosed } from "./gen-sources.mjs";
import { REPO, Stop, checkSwitches, copiesBeside, copyVars, fence, fillConfig, jsonText, listFiles, mainValues, noOpenText, openCopy, parseArgs, readNoOpen, runScript, sha256 } from "./common.mjs";

// The files a build takes from the commit, and those it makes itself instead.
const EXPORTED = /^(?:worker|scripts|rubric-template)\/|^package\.json$/;
const CATALOG = ["covered.json", "aux-sources.json", "site-sources.json", "source-places.json", "segments.json", "grader-priority.json"];
const GENERATED = ["rubric", "relations", "calendar", "copy-id", "no-open"].map((n) => `${n}.generated.js`);
// What of a build is the analyst's: the eleven files of its Worker made from their lists and rules.
export const PACK = Object.freeze([...CATALOG, ...GENERATED]);
const OWN = new Set(["worker/wrangler.toml", ...[...CATALOG, ...GENERATED].map((f) => `worker/src/${f}`)]);

// The code that builds, which must equal the commit's.
const BUILDERS = ["scripts/copy", "scripts/sync-covered.mjs", "scripts/site-sources.mjs", "scripts/tenant-guards.mjs", "worker/src/domain.js", "worker/src/no-open.js", "worker/src/no-open.generated.js", "worker/src/release-sites.js",
  "worker/copy-switches.json"];

const git = (repo, args, opts = {}) => execFileSync("git", ["-C", repo, ...args], { maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"], ...opts });

// The full id of a commit. Throws a Stop on a name git does not know.
export function commitOf(repo, ref) {
  try { return git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).toString().trim(); }
  catch { throw new Stop(`no commit ${ref}`); }
}

// The commit's files, read from git itself and never from the working tree: { path: Buffer }, only those a build uses
// (want). No line ending is changed.
export function commitFiles(repo, commit, want = (p) => EXPORTED.test(p)) {
  const entries = git(repo, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString("utf8").split("\0").filter(Boolean)
    .map((line) => { const [meta, path] = line.split("\t"); const [mode, type, sha] = meta.split(" "); return { mode, type, sha, path }; })
    .filter((e) => want(e.path));
  const odd = entries.find((e) => e.type !== "blob" || e.mode === "120000");
  if (odd) throw new Stop(`${odd.path} is not a plain file in the commit`);
  const data = git(repo, ["cat-file", "--batch"], { input: entries.map((e) => `${e.sha}\n`).join("") });
  const files = {};
  let at = 0;
  for (const e of entries) {
    const end = data.indexOf(10, at);
    const size = Number(data.subarray(at, end).toString().split(" ")[2]);
    files[e.path] = Buffer.from(data.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return files;
}

// Stops unless the code that builds, in the checkout it runs from, is the commit's own.
export function requireOwnCode(repo, commit) {
  const changed = git(repo, ["diff", "--name-only", commit, "--", ...BUILDERS]).toString().trim();
  const added = git(repo, ["ls-files", "--others", "--exclude-standard", "--", ...BUILDERS]).toString().trim();
  const first = [changed, added].filter(Boolean).join("\n").split("\n")[0];
  if (first) throw new Stop(`the build scripts here are not the commit's own (${first}): run them from a checkout of ${commit.slice(0, 12)}`);
}

const put = (root, path, data) => { const f = join(root, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, data); };

// The copy's rubric/ (from) into the tree: the two rulebooks from the templates, the rest as it is.
async function writeRubric({ from, tree, tickers }) {
  const read = (f) => (existsSync(join(from, f)) ? readFileSync(join(from, f)) : null);
  const rules = read("analyst-rules.md");
  if (rules === null) throw new Stop("rubric/analyst-rules.md is missing (an empty file means no rules of their own)");
  const files = listFiles(from);
  for (const f of ["core.md", "auxiliary.md"]) if (files[f]) throw new Stop(`rubric/${f} comes from the template: delete it and put the rules in rubric/analyst-rules.md`);
  for (const [path, file] of Object.entries(files)) if (path !== "analyst-rules.md") put(tree, `rubric/${path}`, readFileSync(file));

  const companies = Object.fromEntries(tickers.map((t) => [t, read(`companies/${t}.md`)?.toString("utf8")]));
  const none = tickers.filter((t) => companies[t] === undefined);
  if (none.length) throw new Stop(`no sheet for ${none.join(", ")} (rubric/companies/<TICKER>.md)`);
  const templates = join(tree, "scripts", "rubric-template.mjs");
  if (!existsSync(templates)) throw new Stop("this commit has no rubric templates (scripts/rubric-template.mjs)");
  // By content, because Node remembers a module by its address and every build uses the same one.
  const { renderTemplate, coveredList } = await import(`${pathToFileURL(templates).href}?${sha256(readFileSync(templates))}`);
  try {
    const values = { COVERED_LIST: coveredList(companies, tickers), ANALYST_RULES: rules.toString("utf8") };
    for (const f of ["core.md", "auxiliary.md"]) put(tree, `rubric/${f}`, renderTemplate(f, values));
  } catch (e) { throw new Stop(`rubric: ${e.message}`); }
}

// One of the commit's own build scripts, run from the tree on the tree. Its exit code stops the build.
function runBuilder(tree, script, flags = []) {
  const r = spawnSync(process.execPath, [join(tree, "scripts", script), `--root=${tree}`, ...flags], { cwd: tree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status === 0) return;
  const lines = `${r.stdout}\n${r.stderr}`.split("\n").map((l) => l.trim()).filter(Boolean);
  const said = lines.filter((l) => /^(WARNING|ERROR)|Error/.test(l));
  throw new Stop(`${script} refused the rubric (exit code ${r.status}):\n  ${(said.length ? said : lines.slice(-8)).join("\n  ")}`);
}

// Stops on a database number that another copy's copy.json also has, or a sheet that is byte for byte another copy's. Only
// hashes of the sheets are compared, and the refusal names this copy's file and never whose the other one is.
function requireOwnParts({ copy, folder, config }, { sheetsToo }) {
  const sheets = (dir) => { const at = join(dir, "rubric", "companies"); return existsSync(at) ? Object.entries(listFiles(at)).map(([name, path]) => [name, sha256(readFileSync(path))]) : []; };
  const others = copiesBeside({ copy, folder });
  const ids = new Set(others.flatMap((o) => [o.config.core_db_id, o.config.mirror_db_id]).filter(Boolean));
  for (const k of ["core_db_id", "mirror_db_id"]) if (ids.has(config[k])) throw new Stop(`copy.json: ${k} is a database of another copy: every copy has its own two`);
  if (!sheetsToo) return;
  const theirs = new Set(others.flatMap((o) => sheets(o.folder)).map(([, hash]) => hash));
  for (const [name, hash] of sheets(folder)) if (theirs.has(hash)) throw new Stop(`rubric/companies/${name} is byte for byte a sheet of another copy: every analyst has their own`);
}

// What subscriptions ask the feed for. The words a source is filtered by, and its lane, are in no pool row.
export const asks = (list) => jsonText(list.map((s) => ({ copy_id: s?.copy_id, source_key: s?.source_key, lane: s?.lane, terms: s?.terms ?? null })));
// What the lists ask for, against out/pool-rows.json and out/subscriptions.json: a refusal, or null when both hold the same.
function rowsBehind(out, built) {
  const pool = join(out, "pool-rows.json");
  if (!existsSync(pool)) return "out/pool-rows.json is missing: run gen-sources.mjs";
  if (readFileSync(pool, "utf8") !== jsonText(built.poolRows)) return "sources.json changed after out/pool-rows.json was made: run gen-sources.mjs and admit the new rows first";
  let subscriptions = null;
  try { subscriptions = JSON.parse(readFileSync(join(out, "subscriptions.json"), "utf8")); } catch { /* missing or broken */ }
  if (!Array.isArray(subscriptions)) return "out/subscriptions.json is missing or not a list: run gen-sources.mjs";
  if (asks(subscriptions) !== asks(built.subscriptions)) return "sources.json changed after out/subscriptions.json was made (a lane or the words of a source): run gen-sources.mjs and admit the new list to the feed";
  return null;
}

// opened: openCopy's answer. files: { path: Buffer } of the commit (commitFiles), worker/wrangler.toml included.
// -> { manifest, notes }. Nothing in the result holds a time, a path or a machine name.
// running: for release-all.mjs, { from }: the lists this copy runs already, read from that folder (null: a blank copy has
// none) and never from the working lists, where a draft may lie. They were compared with the pool, the feed and the other
// copies' sheets when they went live. out: another place for the result than out/, for a trial that is never deployed.
export async function buildCopy(opened, { files, commit, empty = false, running = null, out = join(opened.folder, "out") }) {
  const { copy, folder, config } = opened, from = running ? running.from : folder;
  const notes = [];
  const main = mainValues(files["worker/wrangler.toml"].toString("utf8"));

  const hasRubric = from !== null && existsSync(join(from, "rubric"));
  if (empty && hasRubric) throw new Stop("--empty, but the folder has a rubric/: leave the flag out, or the copy would lose its rubric");
  if (!empty && !hasRubric) throw new Stop("no rubric/ folder. A copy without a rubric is built only with --empty");

  requireOwnParts(opened, { sheetsToo: !running });

  const text = (path) => { if (!files[path]) throw new Stop(`this commit has no ${path}`); return files[path].toString("utf8"); };
  const list = JSON.parse(text("worker/copy-switches.json"));
  checkSwitches(Object.fromEntries(Object.keys(files).filter((f) => /^worker\/src\/[^/]+\.js$/.test(f) && !f.endsWith(".generated.js"))
    .map((f) => [f.slice("worker/src/".length), files[f].toString("utf8")])), list);
  const toml = fillConfig(text("worker/wrangler.copy.template.toml"), config, copyVars(config, list));

  // Everything below reads this one copy of the lists, so an edit in the folder meanwhile is never taken for part of the build.
  const lists = join(out, "lists.next");
  rmSync(lists, { recursive: true, force: true });
  mkdirSync(lists, { recursive: true });
  for (const f of ["sources.json", "rubric"]) if (from !== null && existsSync(join(from, f))) cpSync(join(from, f), join(lists, f), { recursive: true });
  writeFileSync(join(lists, "copy.json"), jsonText(config));
  const sources = existsSync(join(lists, "sources.json")) ? JSON.parse(readFileSync(join(lists, "sources.json"), "utf8")).rows : [];
  if (empty && sources?.length) notes.push(`--empty leaves out the ${sources.length} sources of sources.json`);
  // The start is any time at all: no date of these subscriptions is used, only what they ask for.
  const built = buildSources({ copy, rows: empty ? [] : sources, keyAccounts: empty ? {} : keyAccountsOf(lists), start: "2000-01-01T00:00:00.000Z", neverOpen: config.never_open });
  if (built.noOpen.hosts.length + built.noOpen.sources.length && !files["worker/src/no-open.js"]) throw new Stop("this version of the program opens every page: never_open and headline_only need a newer one (release-all.mjs --everyone)");
  const behind = empty || running ? null : rowsBehind(out, built);
  if (behind) throw new Stop(behind);

  // Without a matching manifest no build is ever deployed, so it goes first and comes back last.
  mkdirSync(out, { recursive: true });
  const manifestFile = join(out, "manifest.json");
  rmSync(manifestFile, { force: true });
  const tree = join(out, "build.next");
  rmSync(tree, { recursive: true, force: true });
  try {
    for (const [path, data] of Object.entries(files)) {
      if (EXPORTED.test(path) && !OWN.has(path)) put(tree, path, data);
    }
    for (const f of CATALOG) put(tree, `worker/src/${f}`, jsonText(built.catalog[f]));
    put(tree, "worker/src/copy-id.generated.js", `// GENERATED by scripts/copy/build.mjs: the copy this bundle was built for.\nexport const BUILD_COPY_ID = ${JSON.stringify(copy)};\n`);
    put(tree, "worker/src/no-open.generated.js", noOpenText(built.noOpen));
    if (!empty) requireClosed(sources, readNoOpen(tree));
    put(tree, "worker/wrangler.toml", toml);
    put(tree, "registry/rivals.json", jsonText(built.rivals));
    if (empty) { put(tree, "rubric/peers.json", "[]\n"); put(tree, "rubric/key-accounts.json", "{}\n"); }
    else await writeRubric({ from: join(lists, "rubric"), tree, tickers: built.tickers });

    runBuilder(tree, "build-rubric.mjs", empty ? ["--empty"] : ["--strict", "--strict-sheets"]);
    runBuilder(tree, "build-calendar.mjs");
    runBuilder(tree, "build-relations.mjs");
    const gone = GENERATED.filter((f) => !existsSync(join(tree, "worker", "src", f)));
    if (gone.length) throw new Stop(`the commit's scripts did not write ${gone.join(", ")}`);
    const version = /^export const RUBRIC_VERSION = "([^"]+)";$/m.exec(readFileSync(join(tree, "worker", "src", "rubric.generated.js"), "utf8"))?.[1];
    if (empty ? version !== "none" : !/^r-[0-9a-f]{12}$/.test(version ?? "")) throw new Stop(`the rubric build gave version ${version ?? "(none found)"}${empty ? ", not none: this commit cannot build an empty copy" : ""}`);

    const made = listFiles(tree);
    const hashes = {};
    for (const f of Object.keys(made).sort()) {
      const data = readFileSync(made[f]);
      fence(data.toString("latin1"), f, main);
      hashes[f] = sha256(data);
    }
    const manifest = { copy, commit, rubric_version: version, files: hashes };

    // Beside the last build until now; a folder another program holds open stops here, with no manifest written.
    const done = join(out, "build"), old = join(out, "build.old");
    rmSync(old, { recursive: true, force: true });
    try {
      if (existsSync(done)) renameSync(done, old);
      renameSync(tree, done);
    } catch (e) { throw new Stop(`out/build cannot be replaced (${e.code}): close what has it open and build again`); }
    rmSync(old, { recursive: true, force: true });
    rmSync(join(out, "lists"), { recursive: true, force: true });
    renameSync(lists, join(out, "lists"));
    writeFileSync(manifestFile, jsonText(manifest));
    return { manifest, notes };
  } finally {
    for (const d of [tree, lists]) rmSync(d, { recursive: true, force: true });
  }
}

// What create.mjs and the command below share: the commit's files, read once the running code is known to be its own.
export async function buildFromCommit(opened, { ref = "HEAD", empty = false, repo = REPO } = {}) {
  const commit = commitOf(repo, ref);
  requireOwnCode(repo, commit);
  return buildCopy(opened, { files: commitFiles(repo, commit), commit, empty });
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["commit"], flags: ["empty"] });
  const { manifest, notes } = await buildFromCommit(openCopy(args), { ref: args.commit, empty: args.empty });
  for (const n of notes) io.log(`note: ${n}`);
  io.log(`${manifest.copy}: ${Object.keys(manifest.files).length} files from ${manifest.commit.slice(0, 12)}, rubric ${manifest.rubric_version} -> out/build`);
  return 0;
}

await runScript(import.meta.url, main);
