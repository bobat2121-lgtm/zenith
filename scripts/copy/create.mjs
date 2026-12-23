// Makes a new copy of Zenith, from an empty account entry to a running Worker.
//   node scripts/copy/create.mjs --copy=<id> --folder=<dir> [--commit=<ref>] [--empty] [--apply]
// Without --apply it prints what it would do and changes nothing, in the folder or anywhere else. With it:
//   1. the copy's SEC rate and tick minute fit beside the main Zenith and every other copy in the folder above, and a
//      token file that is already there is this copy's own;
//   2. the random name of its Worker and two databases, the name and their ids into copy.json;
//   3. the build (build.mjs: the config needs the ids);
//   4. five tokens into secrets.local.json, made here and never printed (a file from before the fifth gains it);
//   5. both databases migrated, then sealed as this copy's;
//   6. the first deploy, which carries the tokens, and the copy's address into copy.json.
// After a failure, run it again: it goes on from what copy.json, the token file and the sealed rows already show. It
// never makes a second set of tokens, and never seals twice.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { COPY_RE, REPO, Stop, checkBuild, checkNeighbours, dbNames, identityOf, jsonOf, jsonText, liveVersion, openCopy, parseArgs, requireSealed, runScript,
  sha256, workerName, wranglerFor } from "./common.mjs";
import { buildFromCommit } from "./build.mjs";
import { migrate } from "./migrate.mjs";
import { seal } from "./seal.mjs";
import { deploy } from "./deploy.mjs";

// OPS_TOKEN lets the alarm checker (ops/) ask this copy how it is doing. It came later than the other four.
export const TOKENS = ["ADMIN_TOKEN", "GRADER_TOKEN", "APP_TOKEN", "FEED_TOKEN", "OPS_TOKEN"];
const FIRST_FOUR = TOKENS.slice(0, 4);

// The copy's Worker name, made once and kept in copy.json.
export function makeWorkerName({ folder, config }) {
  if (config.worker) return false;
  config.worker = `zn-${randomBytes(6).toString("hex")}`;
  writeFileSync(join(folder, "copy.json"), jsonText(config));
  return true;
}

// Both databases, found by name or made, with their ids in copy.json.
function databases(opened, wrangler, log) {
  const { copy, folder, config } = opened;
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
    writeFileSync(join(folder, "copy.json"), jsonText(config));
  }
}

const SECRETS = "secrets.local.json";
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
    if (mine.some((h) => theirs.has(h))) throw new Stop(`${SECRETS} holds a token of ${name}: every copy has its own five. If this folder was copied from ${name}'s, delete the file here`);
  }
  if (!(config.core_db_id && config.mirror_db_id) && (!config.worker || liveVersion(wrangler, config) === null)) throw new Stop(`${SECRETS} is there, but copy.json has no database ids and ${copy} was never deployed: the file is not this copy's, so delete it`);
}

// The copy's tokens, made once. 43 characters each (256 random bits). Never printed. A file that holds exactly the first
// four gains the fifth and keeps the four.
const newToken = () => randomBytes(32).toString("base64url");
export function makeTokens(folder) {
  const file = join(folder, SECRETS);
  if (existsSync(file)) {
    let have;
    try { have = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Stop(`${SECRETS} is not valid JSON`); }
    const holds = (names) => Object.keys(have ?? {}).sort().join() === [...names].sort().join() && names.every((t) => String(have[t]).length >= 32);
    if (holds(FIRST_FOUR)) {
      writeFileSync(`${file}.new`, jsonText({ ...have, OPS_TOKEN: newToken() }), { mode: 0o600 });
      renameSync(`${file}.new`, file); // whole or not at all: the four are nowhere else on this PC
      return { file, made: false, added: true };
    }
    if (!holds(TOKENS)) throw new Stop(`${SECRETS} does not hold the copy's five tokens`);
    return { file, made: false };
  }
  writeFileSync(file, jsonText(Object.fromEntries(TOKENS.map((t) => [t, newToken()]))), { mode: 0o600, flag: "wx" });
  return { file, made: true };
}

// build: the step that builds (tests pass their own).
export async function create(opened, io, { ref = "HEAD", empty = false, repo = REPO, build = () => buildFromCommit(opened, { ref, empty, repo }) } = {}) {
  const { copy, folder, config } = opened;
  const { rate, copies } = checkNeighbours(opened);
  io.log(`${copy}: SEC ${rate.toFixed(1)} requests a second with ${copies} ${copies === 1 ? "copy" : "copies"}, full tick on minute ${config.tick_offset_min} of 5`);
  if (io.apply) mkdirSync(join(folder, "out"), { recursive: true });
  const early = wranglerFor(opened, io, { noBuild: true }); // there is no build yet
  const wrangler = wranglerFor(opened, io);

  checkOwnTokens(opened, early);
  if (!io.apply) { if (!config.worker) io.log("  (make the Worker's name)"); }
  else if (makeWorkerName(opened)) io.log(`the Worker's name: ${workerName(config)}`);
  databases(opened, early, io.log);
  if (!io.apply) return plan(opened, wrangler, io);

  const { manifest, notes } = await build();
  for (const n of notes) io.log(`note: ${n}`);
  io.log(`built ${Object.keys(manifest.files).length} files, rubric ${manifest.rubric_version}`);
  const { file, made, added } = makeTokens(folder);
  io.log(made ? "five tokens made" : added ? "the fifth token made, the four kept" : "the tokens were already made");

  const { dir } = checkBuild(opened);
  for (const kind of ["core", "mirror"]) identityOf(wrangler, copy, kind); // stops on another copy's database
  migrate(wrangler, copy, dir, io.log);
  seal(wrangler, copy, io.log);
  await deploy(opened, io, { secretsFile: file, repo });
  io.log(`${copy} runs at ${opened.config.origin}. Left for the owner: the CONTACT_EMAIL secret, without which it reads no SEC filing`);
  return 0;
}

// The commands that follow the databases, for a copy that may have no build yet.
function plan(opened, wrangler, io) {
  const { copy, folder } = opened;
  io.log("  (build, then make five tokens in secrets.local.json)");
  for (const kind of ["core", "mirror"]) { identityOf(wrangler, copy, kind); wrangler(["d1", "migrations", "apply", dbNames(copy)[kind], "--remote", "--force"]); }
  seal(wrangler, copy, io.log);
  requireSealed(wrangler, copy);
  wrangler(["deploy", "--tag", "<commit and build>", "--secrets-file", join(folder, "secrets.local.json")]);
  io.log("  (then deploy.mjs's checks of the live Worker; the address goes into copy.json)");
  return 0;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["commit"], flags: ["empty", "apply"] });
  return create(openCopy(args), { ...io, apply: io.apply ?? Boolean(args.apply) }, { ref: args.commit, empty: args.empty });
}

await runScript(import.meta.url, main);
