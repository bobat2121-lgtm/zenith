// Puts a copy back on an earlier version. Other copies are not touched.
//   node scripts/copy/rollback.mjs --copy=<id> --folder=<dir> [--to=<version id>] [--apply]
// Without --to: the version that ran before the last deploy, read from deploys.jsonl. Without --apply: the commands
// only. It refuses while a rubric replay is armed, because the older version may not carry the rubric the replay is
// graded on. A version carries its own variables and secrets, so an older one can lack a secret set since, or bring
// back a replaced token: the comparison at the end says so. Its database stays as it is.
// A version from before worker/src/source-lists.js does not know the sources the copy added by itself. Before it runs they
// are paused in the feed, it waits up to ten minutes until what came is taken in, and the two positions go into the new
// line of deploys.jsonl; the way forward uses them (added.mjs). A failure there never stops the way back.
// It needs no valid build, because a failed build or an edit that was never built must not close the way back: it reads
// copy.json, deploys.jsonl and the sealed rows only. The comparison is left out, with a note, when no build is valid.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { REPO, Stop, UUID_RE, checkBuild, compareLive, d1, dbNames, liveVersion, openCopy, parseArgs, readDeploys, requireSealed, runScript, workerName, wranglerFor } from "./common.mjs";
import { knowsAdded, leftIn, pauseAdded, writeLeft } from "./added.mjs";
import { waitHealthy } from "./deploy.mjs";

export { readDeploys };

// The finished build, or null with a note: the comparison at the end is all that needs one.
function buildOrNote(opened, log) {
  try { return checkBuild(opened); }
  catch (e) {
    log(`note: no comparison with the build after the rollback, because there is no valid one${e instanceof Stop ? ` (${e.message})` : ""}`);
    return null;
  }
}

export async function rollback(opened, io, { to = null, repo = REPO } = {}) {
  const { copy, folder, config } = opened;
  const deploys = readDeploys(folder);
  const last = deploys.at(-1);
  if (!to && last?.rollback) throw new Stop("the last step was a rollback already: name the version with --to=<version id>");
  const target = to ?? last?.before;
  if (!UUID_RE.test(target ?? "")) throw new Stop("there is no earlier version to go back to");
  if (!deploys.some((d) => d.before === target || d.after === target)) throw new Stop(`${target} is not in deploys.jsonl`);

  const build = buildOrNote(opened, io.log);
  if (io.apply) mkdirSync(join(folder, "out"), { recursive: true });
  const wrangler = wranglerFor(opened, io, { noBuild: true });
  const compare = (version) => build && compareLive(wrangler, version, { copy, config, vars: build.vars, list: build.list });
  requireSealed(wrangler, copy);
  const live = liveVersion(wrangler, config);
  if (live === null) throw new Stop(`${copy} has never been deployed`);
  if (live && live === target) throw new Stop(`${target} is already live`);
  if (live && !to && live !== last.after) throw new Stop("the live version is not the last one deployed from this folder: name the version with --to=<version id>");
  const armed = d1(wrangler, dbNames(copy).core, "SELECT COUNT(*) AS n FROM replays WHERE status = 'armed'");
  if (armed && Number(armed[0]?.n) !== 0) throw new Stop("a rubric replay is armed: abort it first");

  const commitOf = (version) => deploys.findLast((d) => d.after === version)?.commit ?? null, knows = (commit) => knowsAdded(commit, repo);
  const now = commitOf(live), runsNow = now === null || knows(now); // a version this file does not name may know them
  const left = runsNow && !knows(commitOf(target)) ? await pauseAdded(wrangler, copy, io) : null;
  if (knows(commitOf(target))) writeLeft(wrangler, copy, leftIn(deploys, knows), io.log);

  wrangler(["rollback", target, "--name", workerName(config), "--message", "rollback", "--yes"]);
  const after = liveVersion(wrangler, config);
  if (after === undefined) { compare(target); return { target }; }
  if (after !== target) throw new Stop(`the live version is ${after}, not ${target}`);
  const from = deploys.find((d) => d.after === target);
  appendFileSync(join(folder, "deploys.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), rollback: true, commit: from?.commit ?? null, tag: from?.tag ?? null, before: live, after, ...(left ? { left } : {}) })}\n`);
  io.log(`${copy}: back on ${target}, before ${live}`);
  if (!config.origin) throw new Stop("copy.json has no address yet (create.mjs --prepare makes it)");
  await waitHealthy(io, config, null);
  const compared = compare(after);
  for (const n of compared?.notes ?? []) io.log(`note: ${n}`);
  if (compared?.problems.length) throw new Stop(`the rollback is done, and ${target} differs from the build in out/: ${compared.problems.join("; ")}`);
  return { target };
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["to"], flags: ["apply"] });
  await rollback(openCopy(args, { needSources: false }), { ...io, apply: io.apply ?? Boolean(args.apply) }, { to: args.to ?? null });
  return 0;
}

await runScript(import.meta.url, main);
