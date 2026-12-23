// Makes a new copy of Zenith, from an empty account entry to a running Worker, in two parts.
//   node scripts/copy/create.mjs --copy=<id> --folder=<dir> [--prepare] [--commit=<ref>] [--empty] [--apply]
// The folder holds a copy.json with at least { copy, tick_offset_min }; the folder above it holds shared.local.json
// (secrets.mjs). Without --apply it prints what it would do and changes nothing, in the folder or anywhere else. With it:
// Prepare, which puts no Worker online; --prepare stops after it:
//   1. the copy's SEC rate and tick minute fit beside the main Zenith and every other copy in the folder above, and a
//      token file that is already there is this copy's own;
//   2. into copy.json: the random name of its Worker and the switches that a new copy starts with, then two databases by
//      their ids, then the address;
//   3. five tokens and the keys of its phone alerts, made here and never printed (a token file from before the fifth
//      gains it). The grader's environment for this copy is then complete, and its two lines that are no secret are printed.
// Deploy:
//   4. the build (build.mjs);
//   5. both databases migrated, then sealed as this copy's;
//   6. the first deploy, which carries every secret. It stops when Cloudflare printed another address than step 2's.
// After a failure, run it again: it goes on from what copy.json, the two secret files and the sealed rows already show. It
// never makes a second name, set of tokens or key pair, and never seals twice.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { COPY_RE, REPO, Stop, checkBuild, checkNeighbours, dbNames, graderEnv, identityOf, jsonOf, jsonText, liveVersion, openCopy, parseArgs, requireSealed,
  runScript, sha256, workerName, wranglerFor } from "./common.mjs";
import { buildFromCommit } from "./build.mjs";
import { migrate } from "./migrate.mjs";
import { seal } from "./seal.mjs";
import { SECRETS_FILE, deploy } from "./deploy.mjs";
import { PUSH_KEYS, SECRETS, allSecrets, makePushKeys, makeTokens, sharedValue } from "./secrets.mjs";

export const saveConfig = ({ folder, config }) => writeFileSync(join(folder, "copy.json"), jsonText(config));

// What a new copy's analyst has from the first day: phone alerts, a grade of their own on an article, and their raises
// taken as examples. They go into copy.json, once, with the Worker's name; a value that is already there stays.
export const CREATION_SWITCHES = Object.freeze({ OWNER_GRADES: "on", PUSH_ENABLED: "1", RAISE_EXAMPLES: "on", RAISE_EXAMPLES_AUX: "on", RAISE_LIFT: "on" });

// The copy's Worker name, made once and kept in copy.json.
export function makeWorkerName(opened) {
  const { config } = opened;
  if (config.worker) return false;
  config.worker = `zn-${randomBytes(6).toString("hex")}`;
  config.switches = { ...CREATION_SWITCHES, ...config.switches };
  saveConfig(opened);
  return true;
}

// Both databases, found by name or made, with their ids in copy.json.
function databases(opened, wrangler, log) {
  const { copy, config } = opened;
  const listed = () => { const r = wrangler(["d1", "list", "--json"]); return r && jsonOf(r); };
  for (const [kind, key] of [["core", "core_db_id"], ["mirror", "mirror_db_id"]]) {
    const name = dbNames(copy)[kind];
    const idOf = (all) => all?.find((d) => d.name === name)?.uuid ?? null;
    const all = listed(); // null without apply
    let id = idOf(all);
    if (config[key]) {
      if (all && id !== config[key]) throw new Stop(`${name}: copy.json has another id than Cloudflare${id ? "" : ", which has no such database"}`);
      continue;
    }
    if (!id) {
      if (wrangler(["d1", "create", name]) === null) continue;
      id = idOf(listed());
      if (!id) throw new Stop(`${name} was not made`);
      log(`${name}: made`);
    }
    config[key] = id;
    saveConfig(opened);
  }
}

// The SHA-256 of every token in a folder's file, or null without a file. whose: how a refusal names the file.
function tokenHashes(folder, whose = SECRETS) {
  if (!existsSync(join(folder, SECRETS))) return null;
  try { return Object.values(JSON.parse(readFileSync(join(folder, SECRETS), "utf8"))).map((t) => sha256(String(t))); }
  catch { throw new Stop(`${whose} is not valid JSON`); }
}
// Stops on a token file that came with a folder copied from another copy's: a token that a copy in the folder above
// also has, or a file beside a copy.json without database ids when the copy never ran (create.mjs makes the tokens
// after the databases, so it never leaves that). Compares hashes only.
export function checkOwnTokens(opened, wrangler) {
  const { copy, folder, config } = opened;
  const mine = tokenHashes(folder);
  if (!mine) return;
  const above = dirname(folder);
  for (const name of readdirSync(above).filter((n) => COPY_RE.test(n) && n !== basename(folder))) {
    const theirs = new Set(tokenHashes(join(above, name), `${name}/${SECRETS}`));
    if (mine.some((h) => theirs.has(h))) throw new Stop(`${SECRETS} holds a token of ${name}: every copy has its own five. If this folder was copied from ${name}'s, delete ${SECRETS} and ${PUSH_KEYS} here`);
  }
  if (!(config.core_db_id && config.mirror_db_id) && (!config.worker || liveVersion(wrangler, config) === null)) throw new Stop(`${SECRETS} is there, but copy.json has no database ids and ${copy} was never deployed: the file is not this copy's, so delete it and ${PUSH_KEYS}`);
}

// Everything a copy has before its Worker is online. In copy.json: name, switches, databases, address; beside it the
// tokens and the alert keys. sources.json and rubric/ are not needed yet.
export async function prepare(opened, io) {
  const { copy, folder, config } = opened;
  const { rate, copies } = checkNeighbours(opened);
  io.log(`${copy}: SEC ${rate.toFixed(1)} requests a second with ${copies} ${copies === 1 ? "copy" : "copies"}, full tick on minute ${config.tick_offset_min} of 5`);
  const account = sharedValue(folder, "workers_dev");
  if (io.apply) mkdirSync(join(folder, "out"), { recursive: true });
  const wrangler = wranglerFor(opened, io, { noBuild: true }); // there is no build yet

  checkOwnTokens(opened, wrangler);
  if (!io.apply) { if (!config.worker) io.log("  (make the Worker's name)"); }
  else if (makeWorkerName(opened)) io.log(`the Worker's name: ${workerName(config)}`);
  databases(opened, wrangler, io.log);
  if (!io.apply) { io.log("  (the address into copy.json; five tokens and the alert keys, each made once)"); return 0; }

  const origin = `https://${workerName(config)}.${account}`;
  if (config.origin !== origin) { config.origin = origin; saveConfig(opened); }
  const { made, added } = makeTokens(folder);
  io.log(made ? "five tokens made" : added ? "the fifth token made, the four kept" : "the tokens were already made");
  io.log(await makePushKeys(folder) ? "the alert keys made" : "the alert keys were already made");
  io.log(`the environment of ${copy}'s grader, beside its GRADER_TOKEN from ${SECRETS}:`);
  for (const [k, v] of Object.entries(graderEnv(config))) io.log(`${k}=${v}`);
  return 0;
}

// From the build to the running Worker, for a copy that prepare() has made. build: the step that builds (tests pass their
// own).
export async function firstDeploy(opened, io, { ref = "HEAD", empty = false, repo = REPO, build = () => buildFromCommit(opened, { ref, empty, repo }) } = {}) {
  const { copy, config } = opened;
  const wrangler = wranglerFor(opened, io);
  if (!io.apply) return plan(opened, wrangler, io);
  allSecrets(opened); // each file is there, before anything is built
  const { manifest, notes } = await build();
  for (const n of notes) io.log(`note: ${n}`);
  io.log(`built ${Object.keys(manifest.files).length} files, rubric ${manifest.rubric_version}`);
  const { dir } = checkBuild(opened);
  for (const kind of ["core", "mirror"]) identityOf(wrangler, copy, kind); // stops on another copy's database
  migrate(wrangler, copy, dir, io.log);
  seal(wrangler, copy, io.log);
  await deploy(opened, io, { first: true, repo });
  io.log(`${copy} runs at ${config.origin}`);
  return 0;
}

export async function create(opened, io, options = {}) {
  await prepare(opened, io);
  return firstDeploy(opened, io, options);
}

// The commands of the second part, for a copy that may have no build yet.
function plan(opened, wrangler, io) {
  const { copy, folder } = opened;
  io.log("  (build)");
  for (const kind of ["core", "mirror"]) { identityOf(wrangler, copy, kind); wrangler(["d1", "migrations", "apply", dbNames(copy)[kind], "--remote", "--force"]); }
  seal(wrangler, copy, io.log);
  requireSealed(wrangler, copy);
  wrangler(["deploy", "--tag", "<commit and build>", "--secrets-file", join(folder, SECRETS_FILE)]);
  io.log("  (then deploy.mjs's checks of the live Worker)");
  return 0;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["commit"], flags: ["empty", "prepare", "apply"] });
  const mine = { ...io, apply: io.apply ?? Boolean(args.apply) };
  if (args.prepare) return prepare(openCopy(args, { needSources: false }), mine);
  return create(openCopy(args), mine, { ref: args.commit, empty: args.empty });
}

await runScript(import.meta.url, main);
