// Deploys zenith-feed (feed/), the Worker that hands every copy its own rows.
//   node scripts/feed/deploy.mjs [--test-copies-only] [--apply]
// Without --apply it prints the commands and runs nothing. With it, in this order:
//   1. feed/ and what its bundle takes from elsewhere hold no uncommitted change, and the commit is on origin/main (git fetch first);
//   2. the live version is noted;
//   3. feed/migrations are applied to zenith-feed-db;
//   4. wrangler deploy, with a tag that names the commit and TEST_COPIES_ONLY given on the command line, "on" with the flag
//      and "off" without. The setting is in no file, so both steps below deploy the same commit;
//   5. the live version is a new one, holds the setting that was asked for and has exactly the bindings of
//      feed/wrangler.toml.
//
// A changed feed takes two runs. First with --test-copies-only: the test copies a00 and a99 read through the new code and
// every other copy is told to wait (worker/src/feed-pull.js; no alarm for an hour, nothing lost), and publish.mjs and
// add-analyst.mjs stop for it. Check the two, then run it again without the flag: it refuses a feed whose code changed
// since the check. The way back from either: wrangler rollback to the version printed as "before", which carries its own
// setting.
//
// The pool's Worker (news-monitor-pool) must be live with its PoolRegistry before the first deploy, and this one before
// any copy: Cloudflare refuses a binding to a Worker that does not exist. Before the first run with the flag, every copy
// that is not a test copy must run a build that knows the word hold.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FEED, REPO, Stop, TEST_COPIES, fence, jsonOf, mainValues, parseArgs, runCommand, runScript, scrub } from "../copy/common.mjs";
import { requireOnMain } from "../copy/deploy.mjs";

export const FEED_DB = "zenith-feed-db";
const SWITCH = "TEST_COPIES_ONLY";
// Everything the bundle is made of (test/feed-config.test.js compares it with the imports).
export const PARTS = ["feed", "scripts/copy/lanes.mjs", "worker/src/terms.js",
  ...["block-steps", "cap-text", "earnings-detect", "et", "fetch-capped", "robots", "sec-pace", "transcript-pages", "web-address"].map((f) => `worker/src/${f}.js`)];
const lastLines = (r) => scrub(`${r.stderr}\n${r.stdout}`).split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join(" | ");

// The commit that is deployed, and whether the feed's code is another one than at an earlier commit.
export const gitSource = (repo = REPO) => {
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  return {
    commit() {
      if (git("status", "--porcelain", "--", ...PARTS)) throw new Stop("feed/ or a file it uses has changes that are not committed");
      const commit = git("rev-parse", "HEAD");
      requireOnMain(commit, repo);
      return commit;
    },
    changedSince(commit) {
      try { return git("diff", "--name-only", commit, "HEAD", "--", ...PARTS) !== ""; }
      catch { throw new Stop(`the live feed's commit ${commit} is not known here: git fetch`); }
    },
  };
};

// Wrangler in feed/, whose config names zenith-feed and its two databases. Without apply a command is printed and null
// comes back.
export function wranglerOf(io, cwd) {
  const main = mainValues();
  return (args, { mayFail = false } = {}) => {
    for (const a of args) fence(a, "a command", main);
    if (!io.apply) { io.log(`  [feed] wrangler ${args.join(" ")}`); return null; }
    const r = (io.run ?? runCommand)(args, { cwd });
    if (r.status !== 0 && !mayFail) throw new Stop(`wrangler ${args.slice(0, 3).join(" ")} failed: ${lastLines(r)}`);
    return r;
  };
}

// The feed that runs now: { version, commit (its first 12 characters, or null), hold, bindings }; null before the first
// deploy, undefined without apply. hold: only the test copies are served. wrangler(args, { mayFail }) is any runner of
// common.mjs's kind.
export function liveFeed(wrangler) {
  const r = wrangler(["deployments", "status", "--name", FEED.service, "--json"], { mayFail: true });
  if (r === null) return undefined;
  if (r.status !== 0) {
    if (/10007|10090|does not exist|no deployments/i.test(`${r.stderr}${r.stdout}`)) return null;
    throw new Stop(`cannot read the feed's live version: ${lastLines(r)}`);
  }
  const versions = jsonOf(r)?.versions ?? [];
  if (versions.length !== 1 || Number(versions[0].percentage) !== 100) throw new Stop("the feed does not run one single version");
  const version = versions[0].version_id;
  const v = jsonOf(wrangler(["versions", "view", version, "--name", FEED.service, "--json"]));
  const bindings = v?.resources?.bindings;
  if (!Array.isArray(bindings)) throw new Stop("cannot read what the feed's live version holds");
  return { version, commit: /^[0-9a-f]{12}(?=-)/.exec(v.annotations?.["workers/tag"] ?? "")?.[0] ?? null,
    hold: String(bindings.find((b) => b.name === SWITCH)?.text ?? "").trim().toLowerCase() === "on", bindings };
}

// Stops when the feed does not run yet, or serves the test copies only: an analyst's copy would then be loaded or changed
// without getting its news. publish.mjs and add-analyst.mjs ask this with the copy's own Wrangler.
export function requireFeedOpen(wrangler, copy) {
  const live = liveFeed(wrangler);
  if (live === undefined) return; // without apply
  if (live === null) throw new Stop(`${FEED.service} does not run yet: deploy it first (scripts/feed/deploy.mjs)`);
  if (live.hold && !TEST_COPIES.includes(copy)) throw new Stop("the feed serves the test copies only at the moment: finish its check first (scripts/feed/deploy.mjs without --test-copies-only), then run this again");
}

// What the live version's bindings lack or have too much, against feed/wrangler.toml and the setting asked for.
export function bindingProblems(toml, live, word) {
  const code = toml.replace(/^\s*#.*$/gm, ""), problems = [], want = new Map([[SWITCH, (b) => b.type === "plain_text" && b.text === word]]);
  for (const part of code.split(/^\[\[/m).slice(1)) {
    const of = (key) => new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, "m").exec(part)?.[1];
    want.set(of("binding"), part.startsWith("d1_databases") ? (b) => b.type === "d1" && (b.database_id ?? b.id) === of("database_id")
      : (b) => b.type === "service" && b.service === of("service") && b.entrypoint === of("entrypoint"));
  }
  for (const b of live.bindings) if (!want.has(b.name)) problems.push(`${b.name} does not belong there`);
  for (const [name, right] of want) {
    const has = live.bindings.filter((b) => b.name === name);
    if (has.length !== 1) problems.push(`${name} is ${has.length ? "there twice" : "missing"}`);
    else if (!right(has[0])) problems.push(name === SWITCH ? `${SWITCH} is not ${word}` : `${name} is another one`);
  }
  return problems;
}

export function deployFeed(io, { testCopiesOnly = false, repo = REPO, source = gitSource(repo) } = {}) {
  const word = testCopiesOnly ? "on" : "off", cwd = join(repo, "feed");
  const toml = readFileSync(join(cwd, "wrangler.toml"), "utf8");
  fence(toml, "feed/wrangler.toml");
  if (/"00000000-0000-0000-0000-000000000000"/.test(toml)) throw new Stop("feed/wrangler.toml still holds a placeholder database id");
  const commit = io.apply ? source.commit() : "<commit>";
  const wrangler = wranglerOf(io, cwd);
  const before = liveFeed(wrangler);
  if (!testCopiesOnly && before?.hold && before.commit && source.changedSince(before.commit)) {
    throw new Stop(`the feed's code changed since ${before.commit}, which the test copies are checking: check this one first (--test-copies-only)`);
  }

  wrangler(["d1", "migrations", "apply", FEED_DB, "--remote", "--force"]);
  // One tag for each upload: Wrangler starts no version by a tag that two have.
  const tag = `${commit.slice(0, 12)}-${randomBytes(4).toString("hex")}`;
  const r = wrangler(["deploy", "--var", `${SWITCH}:${word}`, "--tag", tag, "--message", `commit ${commit}`], { mayFail: true });
  if (r && r.status !== 0) {
    if (!/\b10013\b/.test(`${r.stdout}\n${r.stderr}`)) throw new Stop(`wrangler deploy failed: ${lastLines(r)}`);
    io.log("Cloudflare answered 10013: starting the uploaded version by its tag");
    wrangler(["versions", "deploy", "--version-tag", tag, "--name", FEED.service, "--yes"]);
  }
  const after = liveFeed(wrangler);
  if (after === undefined) { io.log("nothing ran (--apply)"); return null; }
  if (!after || after.version === before?.version) throw new Stop("the feed's live version did not change");
  io.log(`zenith-feed: version ${after.version}, before ${before?.version ?? "none"}`);
  const problems = bindingProblems(toml, after, word);
  if (problems.length) throw new Stop(`the live feed is not what was deployed: ${problems.join("; ")}`);
  io.log(testCopiesOnly ? `${SWITCH} is on: only the test copies are served. Check them, then run this again without --test-copies-only within the hour`
    : `${SWITCH} is off: every copy is served`);
  return { before: before?.version ?? null, after: after.version, commit, hold: after.hold };
}

export function main(argv, io) {
  const args = parseArgs(argv, { flags: ["apply", "test-copies-only"] });
  if (args.copy !== undefined || args.folder !== undefined) throw new Stop("--copy and --folder are not arguments here: one feed serves every copy");
  deployFeed({ ...io, apply: io.apply ?? Boolean(args.apply) }, { testCopiesOnly: Boolean(args["test-copies-only"]) });
  return 0;
}

await runScript(import.meta.url, main);
