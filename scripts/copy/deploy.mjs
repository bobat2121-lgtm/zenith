// Deploys a copy's build.
//   node scripts/copy/deploy.mjs --copy=<id> --folder=<dir> [--apply]
// Without --apply it checks the build and prints the commands; nothing runs. With it, in this order:
//   1. the build is exactly what its manifest says, its commit is on origin/main (git fetch first), and the copy's SEC
//      rate and tick minute fit beside the main Zenith and every other copy that was ever deployed;
//   2. both databases are sealed as this copy's and have no migration waiting;
//   3. the live version is noted; no variable of the build is also a live secret; a copy that has a rubric never gets
//      a build without one;
//      After a way back to a version that did not know the copy's added sources, the positions it began at are written
//      first (added.mjs);
//   4. wrangler deploy, with a tag that names the commit and the build. The first one, by create.mjs, carries every secret
//      in a file that is deleted right after. When Cloudflare answers with error 10013 the
//      version is uploaded but not started: it is started by its tag, and the cron and address are set on their own;
//   5. one line is added to deploys.jsonl (commit, tag, the version before and after), which rollback.mjs reads, with the
//      rubric, the hash of the lists and the settings of this build, by which release-all.mjs knows what the copy runs;
//   6. /health answers as this copy with this rubric, and the live variables, secret names and bindings are the
//      build's. Before that, a first deploy stops when Cloudflare printed another address than copy.json's.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, Stop, checkBuild, checkNeighbours, compareLive, jsonOf, jsonText, liveVersion, openCopy, parseArgs, pendingMigrations, readCopyJson, readDeploys, requireSealed, runScript,
  scrub, setHash, settingsOf, tagStart, workerName, wranglerFor } from "./common.mjs";
import { allSecrets } from "./secrets.mjs";
import { knowsAdded, leftIn, writeLeft } from "./added.mjs";

export const HEALTH_TRIES = 6;
const HEALTH_WAIT_MS = 5_000;
// Every secret of the copy, in its folder, for as long as one wrangler deploy takes.
export const SECRETS_FILE = "deploy-secrets.local.json";

export function requireOnMain(commit, repo = REPO) {
  try { execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", commit, "origin/main"], { stdio: "ignore" }); }
  catch { throw new Stop(`commit ${String(commit).slice(0, 12)} is not on origin/main (git fetch, or build a commit that is)`); }
}

// { status, worker, body } of GET /health, or { failed }. worker: the Worker's name, as it gives it itself.
export async function health(io, origin) {
  try {
    const r = await io.fetch(`${origin}/health`, { headers: { "cache-control": "no-cache" } });
    return { status: r.status, worker: r.headers.get("x-zenith-copy"), body: await r.json().catch(() => null) };
  } catch (e) { return { failed: e?.name || "Error" }; }
}

// Waits for /health to answer as this copy's Worker with the build's rubric: a new version takes a moment to reach
// everyone.
export async function waitHealthy(io, { copy, worker, origin }, rubric) {
  let last = null;
  for (let i = 0; i < HEALTH_TRIES; i++) {
    if (i) await io.sleep(HEALTH_WAIT_MS);
    last = await health(io, origin);
    if (last.status === 200 && last.worker === worker && (rubric === null || last.body?.rubric_version === rubric)) return last;
  }
  const what = last.failed ? `no answer (${last.failed})` : last.status === 503 ? `503 ${last.body?.reason ?? ""}` : `status ${last.status}, Worker ${last.worker ?? "none"}, rubric ${last.body?.rubric_version ?? "none"}`;
  throw new Stop(`/health is not right after ${HEALTH_TRIES} tries: ${what.trim()}. The way back: rollback.mjs --copy=${copy}`);
}

export function reportCompare(result, log) {
  for (const n of result.notes) log(`note: ${n}`);
  if (result.problems.length) throw new Stop(`the live Worker is not the build: ${result.problems.join("; ")}`);
  log("live variables, secret names and bindings are the build's");
}

// The address Cloudflare printed for this Worker, if it did.
const addressIn = (text, worker) => new RegExp(`https://${worker}\\.[a-z0-9-]+\\.workers\\.dev`).exec(text)?.[0] ?? null;

// Of out/lists, the lists that the build was made from.
function listsOf(folder) {
  const lists = join(folder, "out", "lists");
  return existsSync(join(lists, "copy.json")) ? { set: setHash(lists), settings: settingsOf(readCopyJson(lists)) } : {};
}

// first: create.mjs's first deploy, which carries the copy's secrets.
export async function deploy(opened, io, { first = false, repo = REPO } = {}) {
  const { copy, folder, config } = opened, name = workerName(config);
  if (!config.origin) throw new Stop("copy.json has no address yet (create.mjs --prepare makes it)");
  const { manifest, vars, list, dir } = checkBuild(opened);
  requireOnMain(manifest.commit, repo);
  checkNeighbours(opened, { deployed: true });
  const wrangler = wranglerFor(opened, io);
  requireSealed(wrangler, copy);
  for (const kind of ["core", "mirror"]) {
    const waiting = pendingMigrations(wrangler, copy, kind, dir);
    if (waiting?.length) throw new Stop(`the ${kind} database has ${waiting.length} migrations waiting, first ${waiting[0]} (migrate.mjs)`);
  }

  const before = liveVersion(wrangler, config);
  if (before === null && !first) throw new Stop(`${copy} has never been deployed: create.mjs makes a copy`);
  if (before !== null) {
    const r = wrangler(["secret", "list", "--name", name, "--format", "json"]);
    const both = r === null ? [] : jsonOf(r).map((s) => s.name).filter((n) => Object.hasOwn(vars, n));
    if (both.length) throw new Stop(`${both.join(", ")} is a live secret and a variable of the build: delete the secret first`);
  }
  if (before && manifest.rubric_version === "none") {
    const h = await health(io, config.origin);
    if (h.body?.rubric_version !== "none") throw new Stop("this build has no rubric, and the live copy has one or cannot be asked");
  }

  const knows = (commit) => knowsAdded(commit, repo);
  if (before && knows(manifest.commit)) writeLeft(wrangler, copy, leftIn(readDeploys(folder), knows), io.log);

  // The tag names the commit, the exact build and this one upload: Wrangler starts no version by a tag that two have.
  const tag = `${tagStart(manifest)}${randomBytes(2).toString("hex")}`;
  const file = join(folder, SECRETS_FILE), command = ["deploy", "--tag", tag, "--message", `commit ${manifest.commit}`, ...(first ? ["--secrets-file", file] : [])];
  if (first && io.apply) writeFileSync(file, jsonText(allSecrets(opened)), { mode: 0o600 });
  let r;
  try { r = wrangler(command, { mayFail: true }); } finally { if (first && io.apply) rmSync(file, { force: true }); }
  let said = r ? `${r.stdout}\n${r.stderr}` : "";
  if (r && r.status !== 0) {
    if (!/\b10013\b/.test(said)) throw new Stop(`wrangler deploy failed: ${scrub(said).split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join(" | ")}`);
    io.log("Cloudflare answered 10013: starting the uploaded version by its tag, then its cron and address");
    wrangler(["versions", "deploy", "--version-tag", tag, "--name", name, "--yes"]);
    const t = wrangler(["triggers", "deploy"]);
    said += `\n${t.stdout}\n${t.stderr}`;
  } else if (!r) io.log("  (on error 10013 only: wrangler versions deploy --version-tag, then wrangler triggers deploy)");

  const after = liveVersion(wrangler, config);
  if (r) {
    if (!after || after === before) throw new Stop("the live version did not change");
    appendFileSync(join(folder, "deploys.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), commit: manifest.commit, tag, before, after, rubric: manifest.rubric_version, ...listsOf(folder) })}\n`);
    const printed = addressIn(said, name);
    if (first && printed && printed !== config.origin) throw new Stop(`${copy} runs at ${printed}, not at copy.json's ${config.origin}: correct workers_dev in shared.local.json and run create.mjs again. The grader's environment needs the right address too`);
    await waitHealthy(io, config, manifest.rubric_version);
  } else io.log(`  (GET /health, until it answers as ${name} with rubric ${manifest.rubric_version})`);
  const compared = compareLive(wrangler, after, { copy, config: opened.config, vars, list });
  if (compared) {
    reportCompare(compared, io.log);
    io.log(`${copy}: deployed ${tag}, version ${after}, before ${before ?? "none"}`);
  }
  return { tag, before, after };
}

export async function main(argv, io) {
  const args = parseArgs(argv, { flags: ["apply"] });
  await deploy(openCopy(args), { ...io, apply: io.apply ?? Boolean(args.apply) });
  return 0;
}

await runScript(import.meta.url, main);
