// Builds and deploys zenith-ops, the alarm checker (ops/), from a folder of its own.
//   node scripts/ops/build.mjs --folder=<dir> [--apply]
//   node scripts/ops/build.mjs --folder=<dir> --main-token [--apply]
// The folder is named zenith-ops and lies outside every repo, beside the copies' folders:
//   ops.json             { db_id }, the id of zenith-ops-db
//   secrets.local.json   TOKEN_MAIN, made here once, and each copy's OPS_TOKEN as TOKEN_A00; nothing prints one
//   out/build/           the Worker's files and its config, made anew each time
// It also holds shared.local.json (scripts/copy/secrets.mjs) and the folders of the made-up copies.
// It watches every copy, there and beside it, that was ever deployed (deploys.jsonl), and the main Zenith, whose Worker name it reads
// from worker/wrangler.toml. Without --apply it writes out/build and prints the commands; nothing runs and no token is
// made. With it: the tokens, the database, the build, its migration, the deploy. Every Zenith it names must already run a
// version with OpsEntry, or Cloudflare refuses the deploy.
// --main-token is the other, separate step: it gives the main Zenith TOKEN_MAIN as its OPS_TOKEN, on Wrangler's stdin.
// That turns the alarms' reads, the heartbeat and the "Operations" choice on there, so it is a live step of its own.
import { randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { OPS_FOLDER, REPO, Stop, UUID_RE, WORKER_RE, WRANGLER, copiesUnder, fence, gitTreeOf, hidePath, jsonOf, jsonText, listFiles, mainValues, parseArgs, runCommand, runScript, scrub,
  sha256, topOf, workerName } from "../copy/common.mjs";
import { requireOnMain } from "../copy/deploy.mjs";

export const OPS_DB = "zenith-ops-db";
const NO_ID = "00000000-0000-0000-0000-000000000000";
const SECRETS = "secrets.local.json";
const readJson = (file, name) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { throw new Stop(`${name} is missing or not valid JSON`); } };

export function openOps(folder) {
  if (!folder) throw new Stop("--folder=<dir> is required");
  const dir = resolve(folder);
  if (!existsSync(dir)) throw new Stop("--folder names no folder that is there");
  if (gitTreeOf(dir)) throw new Stop("--folder is inside a git work tree; it stays outside every repo");
  if (existsSync(join(dir, "copy.json"))) throw new Stop("this is a copy's folder: zenith-ops has its own, beside it");
  if (basename(realpathSync.native(dir)) !== OPS_FOLDER) throw new Stop(`the alarm checker's folder is the one named ${OPS_FOLDER}, beside the copies' folders`);
  const file = join(dir, "ops.json");
  const config = existsSync(file) ? readJson(file, "ops.json") : { db_id: null };
  if (Object.keys(config).join() !== "db_id" || (config.db_id !== null && !UUID_RE.test(config.db_id))) throw new Stop("ops.json must hold db_id alone, a database id or null");
  return { folder: dir, config, copies: watched(dir) };
}

// The copies that were ever deployed: [{ copy, worker, folder, ids }].
const watched = (dir) => copiesUnder(topOf(dir)).filter((c) => c.deployed)
  .map(({ copy, folder, config: c }) => ({ copy, worker: workerName(c), folder, ids: [c.core_db_id, c.mirror_db_id].filter(Boolean) }));

const binding = (key, service, props) => `[[services]]\nbinding = "Z_${key}"\nservice = "${service}"\nentrypoint = "OpsEntry"\nprops = { ${props} }`;

// out/build, anew: ops/src, ops/migrations and the config. -> { dir, files }
export function build({ folder, config, copies }, { repo = REPO } = {}) {
  const main = mainValues();
  if (config.db_id && copies.some((c) => c.ids.includes(config.db_id))) throw new Stop("ops.json holds a copy's database id");
  const targets = [binding("MAIN", main.names[0], 'client = "zenith-ops"'),
    ...copies.map((c) => binding(c.copy.toUpperCase(), c.worker, `client = "zenith-ops", copy = "${c.copy}"`))].join("\n\n");
  const from = join(repo, "ops");
  const toml = readFileSync(join(from, "wrangler.template.toml"), "utf8").replace("{{OPS_DB_ID}}", config.db_id ?? NO_ID).replace("{{TARGETS}}", targets);
  const files = { "wrangler.toml": toml };
  for (const part of ["src", "migrations"]) for (const [name, path] of Object.entries(listFiles(join(from, part)))) files[`${part}/${name}`] = readFileSync(path, "utf8");
  for (const [name, text] of Object.entries(files)) fence(text, `out/build/${name}`, main);
  const dir = join(folder, "out", "build");
  rmSync(dir, { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); }
  return { dir, files };
}

// secrets.local.json: TOKEN_MAIN as it is, or new; each copy's token read again from its own folder. -> { file, made }
export function gatherTokens({ folder, copies }) {
  const file = join(folder, SECRETS);
  const have = existsSync(file) ? readJson(file, SECRETS) : null;
  if (have && !(typeof have.TOKEN_MAIN === "string" && have.TOKEN_MAIN.length >= 32)) throw new Stop(`${SECRETS} holds no TOKEN_MAIN`);
  const out = { TOKEN_MAIN: have?.TOKEN_MAIN ?? randomBytes(32).toString("base64url") };
  for (const c of copies) {
    const t = readJson(join(c.folder, SECRETS), `${c.copy}/${SECRETS}`).OPS_TOKEN;
    if (typeof t !== "string" || t.length < 32) throw new Stop(`${c.copy} has no OPS_TOKEN yet: run create.mjs --apply for it again, which adds it`);
    out[`TOKEN_${c.copy.toUpperCase()}`] = t;
  }
  const all = Object.values(out).map((t) => sha256(t));
  if (new Set(all).size !== all.length) throw new Stop("two Zeniths have the same token");
  writeFileSync(`${file}.new`, jsonText(out), { mode: 0o600 });
  renameSync(`${file}.new`, file);
  return { file, made: !have };
}

// Wrangler for zenith-ops: the only names it may touch are its own. Without --apply a command is printed and null comes back.
// "zenith-ops" stands for the folder's path in what is printed.
function wranglerOf(folder, io) {
  const main = mainValues();
  return (args, { build: inBuild = true, mayFail = false } = {}) => {
    for (const a of args) {
      fence(a, "a command", main);
      if (main.names.includes(a) || /^zenith-a\d\d(-|$)/.test(a) || WORKER_RE.test(a)) throw new Stop(`a command names ${a}, which is not zenith-ops's`);
    }
    if (!io.apply) { io.log(`  [${inBuild ? "out/build" : "out"}] wrangler ${hidePath(args.join(" "), folder, OPS_FOLDER)}`); return null; }
    const r = (io.run ?? runCommand)(args, { cwd: join(folder, "out", ...(inBuild ? ["build"] : [])) });
    if (r.status !== 0 && !mayFail) throw new Stop(`wrangler ${args.slice(0, 3).join(" ")} failed: ${hidePath(scrub(`${r.stderr}\n${r.stdout}`).split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join(" | "), folder, OPS_FOLDER)}`);
    return r;
  };
}

// The database, found by name or made, with its id in ops.json.
function database(opened, wrangler, log) {
  const listed = () => { const r = wrangler(["d1", "list", "--json"], { build: false }); return r && (jsonOf(r).find((d) => d.name === OPS_DB)?.uuid ?? ""); };
  let id = listed();
  if (opened.config.db_id) {
    if (id !== null && id !== opened.config.db_id) throw new Stop(`ops.json has another id for ${OPS_DB} than Cloudflare`);
    return;
  }
  if (!id) {
    if (wrangler(["d1", "create", OPS_DB], { build: false }) === null) return;
    id = listed();
    if (!id) throw new Stop(`${OPS_DB} was not made`);
    log(`${OPS_DB}: made`);
  }
  opened.config.db_id = id;
  writeFileSync(join(opened.folder, "ops.json"), jsonText(opened.config));
}

// What is deployed is a commit on origin/main, with no change of ops/ on top.
function requireCommitted(repo) {
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
  if (git("status", "--porcelain", "--", "ops")) throw new Stop("ops/ has changes that are not committed");
  const commit = git("rev-parse", "HEAD");
  requireOnMain(commit, repo);
  return commit;
}

export function deployOps(opened, io, { repo = REPO, committed = requireCommitted } = {}) {
  const wrangler = wranglerOf(opened.folder, io);
  io.log(`zenith-ops watches the main Zenith and ${opened.copies.map((c) => c.copy).join(", ") || "no copy yet"}`);
  const commit = io.apply ? committed(repo) : null;
  mkdirSync(join(opened.folder, "out"), { recursive: true });
  const tokens = io.apply ? gatherTokens(opened) : { file: join(opened.folder, SECRETS) };
  if (tokens.made) io.log("the main Zenith's token made");
  database(opened, wrangler, io.log);
  const { files } = build(opened, { repo });
  io.log(`built ${Object.keys(files).length} files`);
  wrangler(["d1", "migrations", "apply", OPS_DB, "--remote", "--force"]);
  wrangler(["deploy", "--secrets-file", tokens.file, ...(commit ? ["--message", `commit ${commit}`] : [])]);
  io.log(io.apply ? `deployed. Every Zenith starts as "dry": a row in ops_targets turns its alarms on` : "nothing ran (--apply)");
  return 0;
}

// The main Zenith's OPS_TOKEN: the value goes to Wrangler's stdin and nowhere else.
function pipeSecret(args, { cwd, input }) {
  const npx = join(dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
  const [cmd, pre] = existsSync(npx) ? [process.execPath, [npx]] : ["npx", []];
  const r = spawnSync(cmd, [...pre, "--yes", WRANGLER, ...args], { cwd, input, encoding: "utf8", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  if (r.error) throw new Stop(`wrangler did not start: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
export function mainToken(opened, io) {
  const args = ["secret", "put", "OPS_TOKEN", "--name", mainValues().names[0]];
  if (!io.apply) { io.log(`  [out] wrangler ${args.join(" ")}   (TOKEN_MAIN on its stdin)`); io.log("nothing ran (--apply)"); return 0; }
  const value = readJson(join(opened.folder, SECRETS), SECRETS).TOKEN_MAIN;
  if (typeof value !== "string" || value.length < 32) throw new Stop(`${SECRETS} holds no TOKEN_MAIN`);
  mkdirSync(join(opened.folder, "out"), { recursive: true });
  const r = (io.pipe ?? pipeSecret)(args, { cwd: join(opened.folder, "out"), input: value });
  if (r.status !== 0) throw new Stop("wrangler secret put OPS_TOKEN failed. Nothing was printed");
  io.log("the main Zenith has its OPS_TOKEN");
  return 0;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { flags: ["apply", "main-token"] });
  if (args.copy) throw new Stop("--copy is not an argument here: every deployed copy is watched");
  const opened = openOps(args.folder), live = { ...io, apply: io.apply ?? Boolean(args.apply) };
  return args["main-token"] ? mainToken(opened, live) : deployOps(opened, live);
}

await runScript(import.meta.url, main);
