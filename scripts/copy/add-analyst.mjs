// The one order for a new analyst's copy, from a name to a copy that is graded and watched. Run it from any folder.
//   node scripts/copy/add-analyst.mjs --copy=<id> --folder=<dir> --apply                 makes the copy, then stops
//   node scripts/copy/add-analyst.mjs --copy=<id> --folder=<dir> --paused --apply        makes it, and starts nothing
//   node scripts/copy/add-analyst.mjs --copy=<id> --folder=<dir> --from=live --apply     starts a paused copy
//   node scripts/copy/add-analyst.mjs --copy=<id> --folder=<dir> --from=grading --apply  after the first graded run
//   node scripts/copy/add-analyst.mjs --copy=<id> --folder=<dir> --from=earnings --apply its earnings cards, after grading
//   node scripts/copy/add-analyst.mjs --copy=<id> --folder=<dir> --alarms=off --apply    a test copy between two tests
// Also --news-monitor=<dir> (a checkout that holds the source pool) and --commit=<ref>. Without --apply it prints the steps
// that are left and does none.
//
// Making: copy.json with a free tick minute, name, databases, tokens and phone keys (create.mjs --prepare); here it stops
// until the folder holds sources.json and rubric/. Then the sources into the pool; build, migrations, seal and the first
// deploy; the feed; smoke.mjs's checks until the first news is in (up to 25 minutes, 15 of them for a new cron); the first
// good set for publish.mjs; zenith-ops, which from then on watches the copy without telling anyone ("dry"). It ends with
// what only the owner can do: the grader's environment and routine, its two secrets, the sign-in codes, and the
// environment and routine that write its earnings cards.
// From grading: a graded item of the last two hours is there; an analyst's copy gets early starts (GRADER_FIRE on, by one
// publish, whose checks want both secrets); then two clean checks of zenith-ops, ten minutes, turn its alarms on.
// From earnings: the companies whose results are watched (earnings-watch.mjs); EARNINGS on "detect", by one publish; the two
// start secrets, set by the owner; EARNINGS on "summarize", by one publish; then up to a quarter of an hour for the first
// start to be answered in this copy, because a wrong address in the secret starts another copy's routine and neither says so.
// a99 has no routine: its cards are written by hand, and the two steps about starts are left out.
//
// Paused is a copy that is made, deployed and checked, and that nobody uses yet. copy.json says so ("paused": true), and:
//   no collecting   its sources are only checked against the pool; the pool and the feed hold no row of it, so nothing is
//                   polled for it and the feed refuses it (smoke.mjs wants exactly that of a paused copy);
//   no grading      GRADER_FIRE stays off, no item ever comes in, and --from=grading refuses. Its routine, if there is one,
//                   stays off by hand until the copy goes live;
//   no alarms       its row in ops_targets is "off";
//   no sign-in      code.mjs makes no code.
// publish.mjs still brings changed lists live in it. --from=live then loads the pool and the feed, with the start dates of that
// moment, takes "paused" away, waits for the first news and turns the watching on ("dry").
//
// Every finished step is a line in steps.jsonl. After a failure, put it right and run the same command again: it goes on after
// the last finished step, and from the pool on once more when sources.json or rubric/ changed since. Once the checks have
// passed there is a good set, and changed lists go live with publish.mjs only. A stage that is complete is not done again,
// except from grading, which a test copy goes through before each test, and from earnings once EARNINGS is off again. A copy that was made paused and then started is made:
// the command without --from does nothing in it. --paused is for a copy that the pool does not collect for yet.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, Stop, TEST_COPIES, WRANGLER, alone, d1, dbNames, folderOf, freeMinute, graderEnv, jsonOf, jsonText, listFiles, openCopy, openFolder, opsFolderOf, parseArgs, runScript, sha256, topOf, workerName, wranglerFor } from "./common.mjs";
import { buildFromCommit } from "./build.mjs";
import { firstDeploy, prepare, saveConfig } from "./create.mjs";
import { writeSources } from "./gen-sources.mjs";
import { NEWS_MONITOR, admitToPool } from "./pool.mjs";
import { admitToFeed, compareSets, lastPack, publish, savePack, setOf } from "./publish.mjs";
import { smokeCopy, smokeUntil } from "./smoke.mjs";
import { putWatch } from "./earnings-watch.mjs";
import { earningsOn } from "../../worker/src/earnings-mode.js";
import { requireFeedOpen } from "../feed/deploy.mjs";
import { OPS_DB, deployOps, openOps } from "../ops/build.mjs";

const FIRST_NEWS_MINUTES = 25;
const GRADED_WITHIN_MS = 2 * 3_600_000;
const CHECK_MS = 5 * 60_000;     // zenith-ops checks once in five minutes
const CLEAN_READS = 3;           // ten minutes from the first to the third
const ALARM_READS = 13;          // for an hour
const START_READS = 15;          // a minute apart: a started session claims its card within a few
const WAITS = ["alarms", "start"]; // steps that only look, for up to an hour: a release or a publish may run beside them
const FIRE_SECRETS = ["GRADER_FIRE_URL", "GRADER_FIRE_TOKEN"];
const EARNINGS_SECRETS = ["EARNINGS_FIRE_URL", "EARNINGS_FIRE_TOKEN"];

// --- The steps ----------------------------------------------------------------------------------------------------
// Each is [name, what it says without --apply, async (x) => {}]. x: { copy, folder, io, test, open(), wrangler(), ...options }.
const ownedLists = (x) => existsSync(join(x.folder, "sources.json")) && existsSync(join(x.folder, "rubric"));
const start = (x) => new Date(x.now()).toISOString();

const PREPARE = (paused) => ["prepare", "copy.json, two databases, tokens, phone keys, address", async (x) => {
  const file = join(x.folder, "copy.json");
  if (!existsSync(file)) writeFileSync(file, jsonText({ copy: x.copy, tick_offset_min: freeMinute(x), ...(paused ? { paused } : {}) }));
  const opened = x.open({ needSources: false });
  if (paused && !opened.config.paused) { opened.config.paused = true; saveConfig(opened); }
  await prepare(opened, x.io);
}];
const POOL = ["pool", "the lists into the source pool", async (x) => {
  if (!ownedLists(x)) throw new Stop("prepared. The folder has no sources.json and rubric/ yet: put them there, then run this again");
  const opened = x.open(), { paused } = opened.config;
  requireFeedOpen(x.wrangler(), x.copy);
  const { poolRows } = writeSources(opened, x.io, { start: start(x), fresh: paused });
  await admitToPool(opened, x.io, poolRows, { checkOnly: paused, newsMonitor: x.newsMonitor });
}];
const DEPLOY = ["deploy", "build, migrations, seal, the first deploy", async (x) => { const o = x.open(); await firstDeploy(o, x.io, { repo: x.repo, build: () => x.build(o) }); }];
const FEED = ["feed", "the feed's subscriptions", async (x) => admitToFeed(x.open(), x.io, x)];
// keep: the build that was checked is the new last good set.
const CHECK = (keep) => ["check", "wait for the first news, then every check", async (x) => {
  const opened = x.open();
  if (!await smokeUntil(opened, x.io, { minutes: FIRST_NEWS_MINUTES, ask: x.ask })) throw new Stop(`${x.copy} runs, and a check fails. Put it right, then run this again`);
  if (keep) savePack(opened, x.now());
}];
const WATCH = (mode) => ["watch", mode === "off" ? "zenith-ops, with this copy switched off" : "zenith-ops, which watches this copy and tells no one yet", async (x) => {
  x.watch(openOps(opsFolderOf(x.folder)), x.io);
  if (mode === "off") setAlarms(x, "off");
}];

// Stops until the live Worker holds the secrets; before(opened): what the owner is told above their commands.
function requireSecrets(x, opened, wanted, before = () => []) {
  const names = jsonOf(x.wrangler()(["secret", "list", "--name", workerName(opened.config), "--format", "json"])).map((s) => s.name);
  const missing = wanted.filter((n) => !names.includes(n));
  if (!missing.length) return;
  for (const l of [...before(opened), ...secretLines(opened, missing)]) x.io.log(l);
  throw new Stop(`${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not set yet: the owner runs the lines above, then run this again`);
}
const goLive = (x, opened) => publish(opened, x.io, { repo: x.repo, build: () => x.build(opened), ask: x.ask, newsMonitor: x.newsMonitor, feedConfig: x.feedConfig, now: x.now });
const noRoutine = (x) => { if (x.copy === "a99") x.io.log("a99 has no earnings routine: nothing is started for it"); return x.copy === "a99"; };

const STAGES = {
  create: [PREPARE(false), POOL, DEPLOY, FEED, CHECK(true), WATCH("dry")],
  paused: [PREPARE(true), POOL, DEPLOY, CHECK(true), WATCH("off")],
  live: [
    ["pool", "the lists into the source pool", async (x) => {
      const pack = lastPack(x.folder), opened = x.open();
      if (!pack) throw new Stop("there is no finished copy here yet: make it first, with --paused");
      const diff = compareSets(setOf(join(pack, "from")), setOf(x.folder));
      const n = diff.unasked.length + diff.changed.length;
      if (n) throw new Stop(`${n} change${n === 1 ? "" : "s"} in the lists are not in the running copy, first: ${[...diff.unasked, ...diff.changed][0]}. Run publish.mjs first, then this again`);
      requireFeedOpen(x.wrangler(), x.copy);
      const { poolRows } = writeSources(opened, x.io, { start: start(x), fresh: !hasStep(x.folder, "live", "feed") });
      await admitToPool(opened, x.io, poolRows, { newsMonitor: x.newsMonitor });
    }],
    FEED,
    ["open", "the pause ends", async (x) => { const o = x.open(); delete o.config.paused; saveConfig(o); x.io.log(`${x.copy} is no longer paused`); }],
    CHECK(false), // nothing was built, so the last good set stays
    ["watch", "zenith-ops watches this copy again", async (x) => watchAgain(x)],
  ],
  grading: [
    ["graded", "the first graded run is there", async (x) => {
      const newest = (t) => `SELECT MAX(graded_at) AS at FROM ${t} WHERE COALESCE(model, '') <> 'isolation-check'`;
      const at = d1(x.wrangler(), dbNames(x.copy).core, `SELECT MAX(at) AS at FROM (${newest("grades")} UNION ALL ${newest("aux_grades")})`)[0]?.at ?? null;
      if (!(x.now() - Date.parse(at ?? "") < GRADED_WITHIN_MS)) throw new Stop(`${at ? `nothing was graded in the last two hours (last: ${at})` : "nothing is graded yet"}: press Run now on grader-${x.copy}, wait until the run ends, then run this again`);
      x.io.log(`graded: the newest at ${at}`);
    }],
    ["early", "early starts on, by one publish", async (x) => {
      const opened = x.open();
      if (x.test) { x.io.log("a test copy keeps early starts as copy.json has them"); return; }
      requireSecrets(x, opened, FIRE_SECRETS);
      if (opened.config.switches.GRADER_FIRE !== "on") { opened.config.switches.GRADER_FIRE = "on"; saveConfig(opened); }
      await goLive(x, opened);
    }],
    ["alarms", "alarms on after ten clean minutes", async (x) => {
      watchAgain(x);
      for (let i = 0, clean = 0; i < ALARM_READS; i++) {
        if (i) await x.io.sleep(CHECK_MS);
        const rows = d1(x.wrangler(), OPS_DB, `SELECT kind, open FROM ops_alarms WHERE target = '${x.copy}'`);
        const open = [...new Set(rows.filter((r) => r.open).map((r) => r.kind))];
        clean = rows.length && !open.length ? clean + 1 : 0;
        if (clean === CLEAN_READS) { setAlarms(x, "on"); return; }
        if (!clean) x.io.log(rows.length ? `waiting, wrong now: ${open.join(", ")}` : "waiting for zenith-ops's first check");
      }
      throw new Stop("zenith-ops had no ten clean minutes in the last hour, so the alarms stay quiet. Put right what is wrong, then run this again");
    }],
  ],
  earnings: [
    ["companies", "the companies whose results are watched", async (x) => { await putWatch(x.open(), x.io); }],
    ["detect", "results are looked for, by one publish", async (x) => {
      const opened = x.open();
      if (!earningsOn(opened.config.switches)) { opened.config.switches.EARNINGS = "detect"; saveConfig(opened); }
      await goLive(x, opened);
    }],
    ["secrets", "the routine that writes its cards, and the two secrets that start it", async (x) => { if (!noRoutine(x)) requireSecrets(x, x.open(), EARNINGS_SECRETS, earningsSteps); }],
    ["summarize", "cards are written, by one publish", async (x) => {
      const opened = x.open();
      if (opened.config.switches.EARNINGS !== "summarize") { opened.config.switches.EARNINGS = "summarize"; saveConfig(opened); }
      await goLive(x, opened);
    }],
    ["start", "the first start is answered in this copy", async (x) => {
      if (noRoutine(x)) return;
      // Since the step before the last publish, because a start can be sent while that publish still checks.
      const since = readSteps(x.folder).findLast((l) => l.stage === "earnings" && l.step === "secrets").at;
      let fires = [];
      for (let i = 0; i < START_READS; i++) {
        if (i) await x.io.sleep(60_000);
        fires = d1(x.wrangler(), dbNames(x.copy).core, `SELECT f.at, f.outcome, EXISTS (SELECT 1 FROM earnings_claims c WHERE c.event_id = f.event_id AND c.stage = f.stage AND c.actor = 'earnings' AND c.at >= f.at) AS answered FROM earnings_fires f WHERE f.at >= '${since}' ORDER BY f.id`);
        const first = fires.find((f) => f.answered);
        if (first) { x.io.log(`the start of ${first.at} was answered by a session of ${x.copy}`); return; }
      }
      const sent = fires.find((f) => f.outcome === "sent");
      if (sent) throw new Stop(`a start was sent at ${sent.at} and no session took a card of ${x.copy}. Look at the routine earnings-${x.copy}: when it did not run, EARNINGS_FIRE_URL holds another routine's address, so set both secrets again. Then run this again`);
      if (fires.length) throw new Stop(`no start went through (${fires.at(-1).outcome}): set EARNINGS_FIRE_URL and EARNINGS_FIRE_TOKEN again, then run this again`);
      throw new Stop("cards are on, and no start was sent yet: one goes out when a company of the list has reported. Run this again after that");
    }],
  ],
};

function setAlarms(x, mode) {
  d1(x.wrangler(), OPS_DB, `INSERT INTO ops_targets (target, mode) VALUES ('${x.copy}', '${mode}') ON CONFLICT (target) DO UPDATE SET mode = excluded.mode`);
  x.io.log(`alarms about ${x.copy}: ${mode}`);
}
const alarmMode = (x) => d1(x.wrangler(), OPS_DB, `SELECT mode FROM ops_targets WHERE target = '${x.copy}'`)[0]?.mode ?? "dry"; // no row means dry
// Out of "off" only: alarms that are on stay on.
const watchAgain = (x) => { if (alarmMode(x) === "off") setAlarms(x, "dry"); };

// --- What is done -------------------------------------------------------------------------------------------------
// The lists as they are now, as one hash: the steps after prepare count only for the lists they were done with.
function listsNow(folder) {
  if (!existsSync(join(folder, "sources.json"))) return null;
  const rubric = existsSync(join(folder, "rubric")) ? Object.entries(listFiles(join(folder, "rubric"))).sort() : [];
  return sha256(JSON.stringify([["sources.json", join(folder, "sources.json")], ...rubric].map(([name, path]) => [name, sha256(readFileSync(path))])));
}
const readSteps = (folder) => { const f = join(folder, "steps.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
const hasStep = (folder, stage, step) => readSteps(folder).some((l) => l.stage === stage && l.step === step);
const isDone = (folder, stage) => hasStep(folder, stage, "done");
// A copy that was made paused and is so no longer: its start was begun, and is over once the stage live is done.
const wasPaused = (folder) => isDone(folder, "paused") || readSteps(folder).some((l) => l.stage === "live");
// How many steps of a stage's last run are finished, in order. After the check the lists no longer matter: they are
// compared with the good set by publish.mjs.
// Earnings that were switched off begin again at any time, so there a run is what follows its own first step.
function finished(folder, stage) {
  const all = readSteps(folder).filter((l) => l.stage === stage), lists = listsNow(folder);
  const run = all.slice(Math.max(all.findLastIndex((l) => l.step === "done") + 1, stage === "earnings" ? all.findLastIndex((l) => l.step === STAGES.earnings[0][0]) : 0));
  const checked = run.some((l) => l.step === "check");
  let n = 0;
  for (const [name] of STAGES[stage]) {
    if (!run.some((l) => l.step === name && (name === "prepare" || ["grading", "earnings"].includes(stage) || checked || l.lists === lists))) break;
    n++;
  }
  return n;
}

// --- What only the owner can do -----------------------------------------------------------------------------------
const secretLines = ({ config }, names = FIRE_SECRETS) => names.map((n) => `  npx ${WRANGLER} secret put ${n} --name ${workerName(config)}`);
// The second environment and routine, which hold the token for the earnings doors and nothing else.
function earningsSteps({ copy, config }) {
  const env = graderEnv(config);
  return [`In the browser, on claude.ai, for ${copy}'s earnings cards:`,
    `  1. an environment earnings-${copy}: ZENITH_COPY=${env.ZENITH_COPY}, ZENITH_API=${env.ZENITH_API}; network Limited to that address; its network secret is EARNINGS_TOKEN from secrets.local.json`,
    `  2. a routine earnings-${copy} on it, twice a day at about 02:47 and 10:47 UTC, some minutes away from every other copy's`,
    "  3. on that routine an API trigger; its address and token, never the grader's, go into these two, in a terminal window of your own:"];
}
function ownerSteps(x) {
  const opened = x.open(), env = graderEnv(opened.config), to = `--copy=${x.copy} --folder="${folderOf(x.copy)}"`;
  const cards = `Its earnings cards${x.copy === "a99" ? "" : ", after that"}: node scripts/copy/add-analyst.mjs ${to} --from=earnings --apply`;
  if (x.copy === "a99") return [cards, "a99 has no grader, so its alarms stay quiet. Nothing else is left to do"];
  const out = [`In the browser, on claude.ai:`,
    `  1. an environment grader-${x.copy}: ZENITH_COPY=${env.ZENITH_COPY}, ZENITH_API=${env.ZENITH_API}; network Limited to that address; its network secret is GRADER_TOKEN from secrets.local.json`,
    `  2. a routine grader-${x.copy} on it, every hour, then Run now once`];
  if (!x.test) out.push("  3. on the routine an API trigger; its address and token go into these two, in a terminal window of your own:", ...secretLines(opened).map((l) => `  ${l}`));
  out.push(...earningsSteps(opened), ...secretLines(opened, EARNINGS_SECRETS).map((l) => `  ${l}`));
  return [...out, `When the first run has graded: node scripts/copy/add-analyst.mjs ${to} --from=grading --apply`, cards,
    `Sign-in codes, in a window of your own: node scripts/copy/code.mjs ${to} --label=computer (then --label=phone)`];
}
const ENDS = {
  create: ownerSteps,
  paused: (x) => ["Paused: nothing is collected for it, nothing is graded, no alarm is told, and no sign-in code can be made. Keep its routine's schedule off",
    `To start it: node scripts/copy/add-analyst.mjs --copy=${x.copy} --folder="${folderOf(x.copy)}" --from=live --apply`],
  live: ownerSteps,
  grading: (x) => [`${x.copy} is graded and watched`],
  earnings: (x) => [`${x.copy} writes earnings cards. To stop it: EARNINGS "off" under switches in copy.json, then publish.mjs`],
};

// --- The command --------------------------------------------------------------------------------------------------
// options, for the tests: repo, build, ask, feedConfig, watch, now.
export async function addAnalyst({ copy, folder, stage, alarms }, io, { newsMonitor = NEWS_MONITOR, ref = "HEAD", repo = REPO, feedConfig, now = Date.now, ask = smokeCopy,
  build = (opened) => buildFromCommit(opened, { ref, repo }), watch = (opened, i) => deployOps(opened, i, { repo }) } = {}) {
  const x = { copy, folder, io, test: TEST_COPIES.includes(copy), newsMonitor, repo, feedConfig, now, ask, build, watch,
    open: (o) => openCopy({ copy, folder }, o), wrangler: () => wranglerFor({ copy, folder }, io, { noBuild: true }) };
  const config = existsSync(join(folder, "copy.json")) ? x.open({ needSources: false }).config : null, paused = Boolean(config?.paused);
  if (alarms) {
    if (!config) throw new Stop(`${copy} is not made yet`);
    if (io.apply) setAlarms(x, "off"); else io.log(`  (alarms about ${copy}: off)`);
    return 0;
  }
  if (stage === "create" && paused) throw new Stop(`${copy} is paused: --paused goes on making it, --from=live starts it`);
  if (stage === "create" && wasPaused(folder) && !isDone(folder, "live")) throw new Stop(`${copy} was made paused and its start is not finished: go on with --from=live`);
  if (stage === "paused" && config && !paused && existsSync(join(folder, "deploys.jsonl"))) throw new Stop(`${copy} runs already, and not paused`);
  if (stage === "paused" && (hasStep(folder, "create", "pool") || hasStep(folder, "live", "pool"))) throw new Stop(`the pool collects for ${copy} already, so it cannot be paused: go on ${paused ? "with --from=live" : "without --paused"}`);
  if (stage === "live" && !paused && !wasPaused(folder)) throw new Stop(`${copy} is not paused, so there is nothing to start`);
  if (stage === "grading") {
    if (copy === "a99") throw new Stop("a99 has no grader, so its alarms stay quiet for good");
    if (paused) throw new Stop(`${copy} is paused: start it first, with --from=live`);
    if (!lastPack(folder)) throw new Stop(`${copy} is not finished: run this without --from first`);
  }

  if (stage === "earnings") {
    if (paused) throw new Stop(`${copy} is paused: start it first, with --from=live`);
    if (!lastPack(folder)) throw new Stop(`${copy} is not finished: run this without --from first`);
  }

  const steps = STAGES[stage];
  // Earnings that are off begin with the first step, whatever was done before; a run that is half way goes on.
  const off = stage === "earnings" && !earningsOn(config.switches);
  const again = stage === "grading" || off || (stage === "earnings" && readSteps(folder).findLast((l) => l.stage === stage)?.step !== "done");
  if (!again && (isDone(folder, stage) || (stage === "create" && isDone(folder, "live")))) io.log(`${copy}: every step was done before`);
  else {
    const n = off ? 0 : finished(folder, stage);
    if (n) io.log(`${copy}: goes on after ${steps[n - 1][0]}`);
    for (const [i, [name, what, run]] of steps.entries()) {
      if (i < n) continue;
      io.log(`${i + 1} of ${steps.length}  ${name}: ${what}`);
      if (!io.apply) continue;
      const lists = listsNow(folder); // what the step works with: an edit while it runs is a later one
      await (WAITS.includes(name) ? run(x) : alone(topOf(folder), () => run(x)));
      appendFileSync(join(folder, "steps.jsonl"), `${JSON.stringify({ at: new Date(now()).toISOString(), stage, step: name, lists })}\n`);
    }
    if (!io.apply) { io.log("nothing ran (--apply)"); return 0; }
    appendFileSync(join(folder, "steps.jsonl"), `${JSON.stringify({ at: new Date(now()).toISOString(), stage, step: "done" })}\n`);
  }
  for (const l of ENDS[stage](x)) io.log(l);
  return 0;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["from", "alarms", "news-monitor", "commit"], flags: ["paused", "apply"] });
  const folder = openFolder(args);
  if (args.from !== undefined && !["live", "grading", "earnings"].includes(args.from)) throw new Stop("--from is live, grading or earnings");
  if (args.alarms !== undefined && args.alarms !== "off") throw new Stop("--alarms is off or left out: --from=grading turns them on");
  if ([args.from, args.alarms, args.paused].filter(Boolean).length > 1) throw new Stop("--paused, --from and --alarms are one each");
  return addAnalyst({ copy: args.copy, folder, stage: args.from ?? (args.paused ? "paused" : "create"), alarms: args.alarms }, { ...io, apply: io.apply ?? Boolean(args.apply) },
    { newsMonitor: args["news-monitor"], ref: args.commit });
}

await runScript(import.meta.url, main);
