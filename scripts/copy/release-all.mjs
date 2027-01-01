// The one command that brings updates to the private copies. A change is one of three kinds, and each has its own word:
//   --mine        the main Zenith alone. Not this command's job: it says so and does nothing;
//   --everyone    a new version of the shared program, for every copy. No analyst's draft rides along;
//   --only=<id>   one copy's own lists, rules or settings, on the program it already runs. No new version rides along.
//
//   node scripts/copy/release-all.mjs --folder=<dir> --everyone [--commit=<ref>] [--apply]
//   node scripts/copy/release-all.mjs --folder=<dir> --only=<id> [--add=<a,b>] [--drop=<a,b>] [--set=<code>] [--news-monitor=<dir>] [--apply]
// --folder: zenith-ops, or any copy's folder beside it; every copy is found from there. Without --apply it says what would
// happen, and nothing of a copy changes. The main Zenith is never touched.
//
// --everyone, with a commit on origin/main (default: its newest):
//   1. every copy is looked at, and its new version is built aside, before anything goes live. A copy keeps the lists it
//      runs: they come from its good set (packs/), so what lies unpublished in its folder stays there. A blank copy stays
//      blank, a paused one stays paused. A copy that cannot take the version is left out by name, and the others go on:
//      its lists went live and never passed the checks, or it sets a setting that this version renamed or dropped. For
//      that one put the new name into its copy.json: this command takes such a name from there, and nothing else;
//   2. the made-up copies first, then the analysts' one at a time: build, the database changes that this copy lacks
//      (migrate.mjs), deploy.mjs, the checks of smoke.mjs for up to 8 minutes. An analyst's copy gets nothing before a
//      made-up one has passed. A copy in which something else went live since the first look is left out: its lists may
//      be newer than those that were read;
//   3. the first failure stops it. Cloudflare is asked what that copy runs now, and it says which copies have the version
//      and how to go back.
// After a failure or an interruption, run it again: a copy that has the version is only checked.
//
// --only: publish.mjs, with the program's code as it was in the version that this copy runs, whatever this checkout holds.
// Lists that nobody has looked at are a draft: without --apply it prints what would change and a code, and --apply wants
// that code as --set. An edit in between gives another code, so it stops.
//
// zenith-ops/releases.json holds, for each copy, what it ran when this command last had to do with it: version, commit,
// rubric, which good set, checked or not, and the last versions that passed. It is written after each step and after a
// failure, and is a record only: what a copy runs is always read from Cloudflare and its own deploys.jsonl. rollback.mjs,
// publish.mjs and add-analyst.mjs do not write it.
//
// Only one release, publish or setup runs at a time (alone, common.mjs).
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { COPY_RE, OPS_FOLDER, REPO, Stop, TEST_COPIES, alone, checkBuild, checkNeighbours, copiesUnder, hideFolder, jsonOf, jsonText, liveVersion, openCopy, parseArgs, readCopyJson, readDeploys,
  requireSealed, runScript, scrub, setHash, settingsOf, tagStart, topOf, workerName, wranglerFor } from "./common.mjs";
import { asks, buildCopy, commitFiles, commitOf, requireOwnCode } from "./build.mjs";
import { buildSources, keyAccountsOf } from "./gen-sources.mjs";
import { migrate } from "./migrate.mjs";
import { deploy, requireOnMain } from "./deploy.mjs";
import { SMOKE_MINUTES, compareSets, packsOf, publish, savePack, setOf, wordsOf } from "./publish.mjs";
import { NEWS_MONITOR } from "./pool.mjs";
import { smokeCopy, smokeUntil } from "./smoke.mjs";

export const RECORD = "releases.json";
const MIGRATION = /^worker\/(?:mirror-)?migrations\/[^/]+\.sql$/;
const SWITCHES = "worker/copy-switches.json";
const isTest = (copy) => TEST_COPIES.includes(copy);
const short = (commit) => (commit ? commit.slice(0, 7) : "an unknown version");
const isStop = (e) => e instanceof Stop || e?.constructor?.name === "Stop"; // a Stop of another commit's code too

export const NOT_MINE = "--mine is not this command's job: the main Zenith is deployed from worker/ (README, Operate), and no copy gets that. For the copies: --everyone, or --only=<id>";

// --- The record -----------------------------------------------------------------------------------------------------
const recordFile = (top) => join(top, OPS_FOLDER, RECORD);
export function readRecord(top) {
  try { return JSON.parse(readFileSync(recordFile(top), "utf8")).copies ?? {}; } catch { return {}; } // a record only: it is made again
}
// passed: the last ten versions whose checks this command saw pass, the newest last. A record that cannot be written stops
// nothing.
function remember(top, copy, line, log) {
  const file = recordFile(top), next = `${file}.next`, all = readRecord(top), before = all[copy]?.passed ?? [];
  const passed = line.checked ? [...before.filter((v) => v !== line.version), line.version].slice(-10) : before;
  try {
    writeFileSync(next, jsonText({ copies: { ...all, [copy]: { at: new Date().toISOString(), ...line, passed } } }));
    renameSync(next, file);
  } catch (e) { log(`note: ${RECORD} was not written (${e.code}), so what it says of ${copy} is old`); }
}

// --- What a copy runs ---------------------------------------------------------------------------------------------
// { version, commit, rubric, set, settings }, or null when neither the folder nor Cloudflare's tag says. set: the hash of
// the lists it was built from (setHash), null when unknown. version: the live one, or undefined without apply, and then the
// last one of deploys.jsonl counts.
export function runsNow({ copy, folder, config }, version, { wrangler, record } = {}) {
  const lines = readDeploys(folder), id = version ?? lines.at(-1)?.after;
  // The build in out/, when it is the one with this tag: the lines of an older deploy.mjs do not say which lists they hold.
  const built = (tag) => {
    const lists = join(folder, "out", "lists");
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(folder, "out", "manifest.json"), "utf8")); } catch { return null; }
    if (manifest.copy !== copy || !String(tag ?? "").startsWith(tagStart(manifest)) || !existsSync(join(lists, "copy.json"))) return null;
    return { version: id, commit: manifest.commit, rubric: manifest.rubric_version, set: setHash(lists), settings: settingsOf(readCopyJson(lists)) };
  };
  const line = lines.findLast((d) => !d.rollback && d.after === id);
  if (line?.set) return { version: id, commit: line.commit, rubric: line.rubric, set: line.set, settings: line.settings };
  if (line) {
    const kept = record?.version === id && record.set ? record : null;
    return built(line.tag) ?? (kept ? { version: id, commit: kept.commit, rubric: kept.rubric, set: kept.set, settings: kept.settings } : { version: id, commit: line.commit ?? null, rubric: null, set: null, settings: null });
  }
  // Live, and in no line: the run that uploaded it was cut off before it wrote one.
  if (!version || !wrangler) return null;
  const tag = jsonOf(wrangler(["versions", "view", version, "--name", workerName(config), "--json"]))?.annotations?.["workers/tag"], now = built(tag);
  return now && { ...now, unwritten: { tag, before: lines.at(-1)?.after ?? null } };
}
// Writes the line that such a run left out, so that rollback.mjs knows the version before.
function writeLine(folder, { version, commit, rubric, set, settings, unwritten: { tag, before } }) {
  appendFileSync(join(folder, "deploys.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), commit, tag, before, after: version, rubric, set, settings })}\n`);
}
// What a copy runs after a step that failed. Cloudflare is asked, because an upload can be live without a line in
// deploys.jsonl; such a line is written here, so that rollback.mjs knows the way back. -> as runsNow, without a commit when
// nothing says which version it is; null when Cloudflare gives no answer.
async function runsAfter(c, io) {
  const wrangler = wranglerFor(c, io, { noBuild: true });
  for (let i = 0; i < 3; i++) {
    if (i) await io.sleep(5_000);
    try {
      const version = liveVersion(wrangler, c.config);
      if (!version) continue;
      const now = runsNow(c, version, { wrangler });
      if (now?.unwritten) writeLine(c.folder, now);
      return now ?? { ...UNKNOWN, version };
    } catch { /* asked again */ }
  }
  return null;
}
const UNKNOWN = { version: null, commit: null, rubric: null, set: null, settings: null };
const isBlank = (live) => live.rubric === "none";
const outHolds = (folder, live) => { try { return setHash(join(folder, "out", "lists")) === live.set && JSON.parse(readFileSync(join(folder, "out", "manifest.json"), "utf8")).commit === live.commit; } catch { return false; } };

// The lists that a copy runs, as a folder: { from, rows, settings }; from is null in a blank copy.
function listsOf({ copy, folder }, live) {
  if (isBlank(live)) return { from: null, rows: [], settings: live.settings };
  const packs = packsOf(folder);
  if (!packs.length) throw new Stop("its first setup is not finished, so it has no good set of lists yet: run add-analyst.mjs again first");
  const pack = live.set && packs.findLast((p) => setHash(join(p, "from")) === live.set);
  if (!pack) throw new Stop(`${live.set ? "it runs lists that never passed their checks" : "nothing says which lists it runs"}, so they are no good set yet. Finish that publish first (--only=${copy}), then run this again`);
  const from = join(pack, "from");
  return { from, rows: JSON.parse(readFileSync(join(from, "sources.json"), "utf8")).rows, settings: settingsOf(readCopyJson(from)) };
}

// The settings a copy goes on with. One that the new version does not know under its name stops this copy, until its
// copy.json no longer has that name. What copy.json says for names that only the new version has takes its place.
export function settingsFor(copy, switches, mine, { list, before }) {
  const vars = (l) => l.filter((s) => s.kind === "var").map((s) => s.name), known = new Set(vars(list)), old = new Set(vars(before));
  const lost = Object.keys(switches).filter((n) => !known.has(n));
  if (!lost.length) return { switches, moved: null };
  const fresh = [...known].filter((n) => !old.has(n)), stays = lost.filter((n) => Object.hasOwn(mine, n));
  if (stays.length) throw new Stop(`it sets ${stays.map((n) => `${n} to "${switches[n]}"`).join(" and ")}, and this version has no setting of that name any more. ${fresh.length ? `New in this version: ${fresh.join(", ")}` : "This version has no new setting in its place"}. Put the new name into ${copy}'s copy.json, or take the old one out, then run this again`);
  const taken = Object.fromEntries(fresh.filter((n) => Object.hasOwn(mine, n)).map((n) => [n, mine[n]]));
  // More new names than old ones: one of them is no new name for an old setting but an unpublished change of its own.
  if (Object.keys(taken).length > lost.length) throw new Stop(`${lost.join(", ")} is gone in this version, and its copy.json sets ${Object.keys(taken).join(" and ")}, which are all new: nobody can say which takes its place. Leave only that one in ${copy}'s copy.json, run this again, and bring the other live with --only=${copy} after that`);
  return { switches: { ...Object.fromEntries(Object.entries(switches).filter(([n]) => known.has(n))), ...taken },
    moved: `${lost.join(", ")} is gone, ${Object.keys(taken).length ? `${Object.entries(taken).map(([n, v]) => `${n}="${v}"`).join(", ")} from its copy.json takes its place` : "and nothing takes its place"}` };
}

// What lies in the folder and is not in the running copy, in words, or null. A folder in the middle of an edit is a draft too.
function draftIn({ folder }, live, { from }) {
  try {
    if (from === null) {
      const rows = existsSync(join(folder, "sources.json")) ? JSON.parse(readFileSync(join(folder, "sources.json"), "utf8")).rows : [];
      return rows.length || existsSync(join(folder, "rubric")) ? "lists that are being prepared" : null;
    }
    if (setHash(folder) === live.set) return null;
    const d = compareSets(setOf(from), setOf(folder)), n = d.added.length + d.dropped.length + d.changed.length;
    return `${n || "some"} unpublished change${n === 1 ? "" : "s"}`;
  } catch { return "lists that cannot be read as they are now"; }
}

// --- Everyone -----------------------------------------------------------------------------------------------------
// repo, ask and minutes are for the tests.
export async function releaseEveryone(top, io, { ref = "origin/main", repo = REPO, ask = smokeCopy, minutes = SMOKE_MINUTES } = {}) {
  const commit = commitOf(repo, ref);
  requireOnMain(commit, repo);
  requireOwnCode(repo, commit);
  const files = commitFiles(repo, commit), list = JSON.parse(files[SWITCHES].toString("utf8"));
  const all = copiesUnder(top), record = readRecord(top);
  const order = all.filter((c) => c.deployed).sort((a, b) => isTest(b.copy) - isTest(a.copy) || (a.copy < b.copy ? -1 : 1));
  for (const c of all.filter((x) => !x.deployed)) io.log(`${c.copy}: not made yet, so it is left out`);
  if (!order.length) throw new Stop("no copy runs yet");
  io.log(`version ${short(commit)} for ${order.map((c) => c.copy).join(", ")}. The main Zenith is not touched`);

  const commits = new Map(); // of a commit that a copy runs: its migrations and settings, or null when this clone lacks it
  const known = (id) => {
    if (!commits.has(id)) {
      let was = null;
      try { was = commitFiles(repo, commitOf(repo, id), (p) => MIGRATION.test(p) || p === SWITCHES); } catch (e) { if (!isStop(e)) throw e; }
      commits.set(id, was);
    }
    return commits.get(id);
  };

  const codes = new Map(); // of a commit that a copy runs: its own scripts
  const codeAt = async (id) => { if (!codes.has(id)) codes.set(id, await codeOf(repo, id)); return codes.get(id); };

  // 1. Every copy, before anything goes live.
  const ready = [], out = [];
  try {
    for (const c of order) {
      try {
        const wrangler = wranglerFor(c, io, { noBuild: true });
        const live = runsNow(c, io.apply ? liveVersion(wrangler, c.config) ?? undefined : undefined, { wrangler, record: record[c.copy] });
        if (!live?.commit) throw new Stop("it runs a version that its folder has no record of");
        const lists = listsOf(c, live), was = known(live.commit);
        const { switches, moved } = settingsFor(c.copy, lists.settings.switches, c.config.switches, { list, before: was?.[SWITCHES] ? JSON.parse(was[SWITCHES].toString("utf8")) : list });
        const config = { ...c.config, never_open: undefined, ...lists.settings, switches }; // every setting is the running set's, never the folder's
        const opened = { copy: c.copy, folder: c.folder, config, sources: lists.rows };
        const step = { c, opened, live, lists, blank: isBlank(live), moved, has: live.commit === commit && outHolds(c.folder, live) };
        if (!step.has) {
          checkNeighbours(opened, { deployed: true });
          if (!step.blank) await requireSameRows(c, live, lists, was && codeAt);
          try { await buildCopy(opened, { files, commit, empty: step.blank, running: lists, out: trialOf(c.folder) }); } finally { if (!io.apply) dropTrial(c.folder); }
        }
        ready.push(step);
        const what = [isTest(c.copy) ? "test copy" : "analyst's copy", step.blank && "blank", c.config.paused && "paused"].filter(Boolean).join(", ");
        io.log(`${c.copy}: ${what}; ${step.has ? `runs ${short(commit)} already, so it is only checked` : `${short(live.commit)} -> ${short(commit)}`}`);
        const waiting = was && Object.keys(files).filter((f) => MIGRATION.test(f) && !Object.hasOwn(was, f)).map((f) => basename(f));
        if (!was) io.log(`  database changes: not known, because this clone lacks the version it runs (git fetch). A backup first is backup.mjs --copy=${c.copy}`);
        if (waiting?.length) io.log(`  database changes since its version: ${waiting.join(", ")}. A backup first is backup.mjs --copy=${c.copy}`);
        if (moved) io.log(`  setting: ${moved}`);
        const draft = draftIn(c, live, lists);
        if (draft) io.log(`  stays in its folder, not live: ${draft}`);
      } catch (e) {
        if (!isStop(e)) throw e;
        out.push({ copy: c.copy, why: e.message });
        io.log(`${c.copy}: LEFT OUT, and it stays as it is: ${e.message}`);
      }
    }
  } finally { for (const code of codes.values()) code.done(); }
  const leftOut = () => { for (const o of out) io.log(`left out, without this version: ${o.copy}: ${o.why}`); return out.length ? 1 : 0; };
  if (!io.apply) { io.log("nothing ran (--apply)"); return out.length ? 1 : 0; }

  try { return await oneByOne(top, io, { ready, out, leftOut, record, commit, repo, ask, minutes }); }
  finally { for (const { folder } of order) dropTrial(folder); }
}

// The new version of a copy, built aside in the first round. The second round deploys exactly that.
const trialOf = (folder) => join(folder, "out", "trial");
const dropTrial = (folder) => rmSync(trialOf(folder), { recursive: true, force: true });
function useTrial(folder) {
  const out = join(folder, "out"), manifest = "manifest.json";
  try {
    rmSync(join(out, manifest), { force: true }); // first away and last back: without it no build is ever deployed
    for (const d of ["build", "lists"]) { rmSync(join(out, d), { recursive: true, force: true }); renameSync(join(trialOf(folder), d), join(out, d)); }
    renameSync(join(trialOf(folder), manifest), join(out, manifest));
  } catch (e) { throw new Stop(`out/ cannot be replaced (${e.code}): close what has it open, then run this again`); }
}

// 2. One at a time. ready holds the made-up copies first.
async function oneByOne(top, io, { ready, out, leftOut, record, commit, repo, ask, minutes }) {
  const done = [];
  for (const [i, step] of ready.entries()) {
    const { c, opened, live, lists } = step, { copy, folder } = c;
    if (!isTest(copy) && !done.some(isTest)) { leftOut(); throw new Stop("no made-up copy (a00, a99) could take this version first, so no analyst's copy was touched"); }
    io.log(`${i + 1} of ${ready.length}  ${copy}`);
    const note = (now, checked) => remember(top, copy, { ...now, lists: step.blank ? "blank" : basename(dirname(lists.from)), paused: Boolean(c.config.paused), checked }, io.log);
    try {
      // The copies before this one took minutes each. What went live here meanwhile is somebody's own change: never deploy over it.
      if (liveVersion(wranglerFor(c, io, { noBuild: true }), c.config) !== live.version) {
        out.push({ copy, why: "something else went live in it while this ran, so its lists may be newer than those this run has read. Run this again" });
        io.log(`${copy}: LEFT OUT, and it stays as it is: ${out.at(-1).why}`);
        continue;
      }
      if (live.unwritten) { writeLine(folder, live); io.log(`${copy}: the last deploy was cut off before it was noted: noted now`); }
      if (!step.has) {
        note(live, record[copy]?.version === live.version ? record[copy].checked : null);
        useTrial(folder);
        const wrangler = wranglerFor(opened, io), { dir } = checkBuild(opened);
        requireSealed(wrangler, copy);
        migrate(wrangler, copy, dir, io.log);
        // The lists are a good set's. Only a setting that got a new name makes another set, kept before the deploy: one that
        // stops half way would otherwise leave a copy that runs a set nobody has.
        if (step.moved && !step.blank) lists.from = join(folder, "packs", savePack(opened), "from");
        await deploy(opened, io, { repo });
      }
      const now = runsNow(c, undefined, {});
      note(now, false);
      if (!await smokeUntil(opened, io, { minutes, ask })) throw new Stop("it runs the new version, and a check fails");
      note(now, true);
      done.push(copy);
    } catch (e) {
      const now = await runsAfter(c, io), changed = step.has || (now && now.version !== live.version);
      if (changed) note(now ?? live, false); else if (!now) note(UNKNOWN, false);
      const back = (x) => backLines(x, record[x.copy]);
      io.log(`STOPPED at ${copy}: ${scrub(e.message)}`);
      if (changed) for (const l of [`${copy} runs ${short((now ?? live).commit)} now. To put it back:`, ...(now && !now.commit ? [backLine(copy, live.version)] : back(c))]) io.log(l);
      else if (now) io.log(`${copy} still runs its version from before, so there is nothing to put back. A database change that went in stays, and the old version runs with it`);
      else for (const l of [`whether ${copy} runs ${short(commit)} now is not known: Cloudflare gives no answer. Running the same command again finds out and goes on from there. To put it back on the version it ran before, whatever it runs now:`, backLine(copy, live.version)]) io.log(l);
      // Those that came to this version by their last deploy, be it in an earlier run that stopped.
      const news = ready.slice(0, i).filter((s) => done.includes(s.c.copy) && cameBy(s.c.folder, commit));
      if (news.length) for (const l of [`${news.map((s) => s.c.copy).join(", ")} ${news.length === 1 ? "has" : "have"} ${short(commit)} and passed. If it should go there too:`, ...news.flatMap((s) => back(s.c))]) io.log(l);
      if (i + 1 < ready.length) io.log(`not touched: ${ready.slice(i + 1).map((s) => s.c.copy).join(", ")}`);
      io.log("Once it is put right, run the same command again: a copy that has the version is only checked");
      leftOut();
      throw isStop(e) ? new Stop(`${copy}: ${e.message}. Nothing after it was touched`) : e;
    }
  }
  if (done.length) io.log(`${done.join(", ")}: ${done.length === 1 ? "runs" : "all run"} ${short(commit)}, checked`);
  return leftOut();
}

// The same lists can ask the pool and the feed for something else under a new version (a lane, say). A release changes neither,
// so such a copy needs a publish. Both sides are made from the lists it runs: once by the code of the version it runs, once by
// the new one's. What lies in out/ says nothing here, because a publish that was refused has written over it.
async function requireSameRows(c, live, { from, rows, settings }, codeAt) {
  if (!codeAt) throw new Stop("this clone lacks the version it runs, so nothing says whether the new one reads its sources in the same way: git fetch, then run this again");
  const asked = (build) => { const b = build({ copy: c.copy, rows, keyAccounts: keyAccountsOf(from), start: "2000-01-01T00:00:00.000Z", neverOpen: settings.never_open }); return jsonText([b.poolRows, asks(b.subscriptions)]); };
  if (asked((await codeAt(live.commit)).buildSources) === asked(buildSources)) return;
  const draft = draftIn(c, live, { from });
  throw new Stop(`this version reads the same sources in another way, so the pool and the feed must hear of it: bring it live with publish.mjs from its folder${draft ? `. That takes the lists as they lie there, and there is ${draft}: if it is not to go live too, first put back the lists it runs (packs/${basename(dirname(from))}/from)` : ""}`);
}

// --- The way back -------------------------------------------------------------------------------------------------
const backLine = (copy, to) => `  node scripts/copy/rollback.mjs --copy=${copy} --folder="<${copy}'s folder>"${to ? ` --to=${to}` : ""} --apply`;
const cameBy = (folder, commit) => { const lines = readDeploys(folder), last = lines.at(-1); return !last.rollback && lines.findLast((d) => d.after === last.before)?.commit !== commit; };
// The command that puts a copy back, and what it goes back to. was: the copy's line in the record before this run. When the
// version just before is known to have failed its checks, it is the last one that passed.
function backLines({ copy, folder }, was) {
  const lines = readDeploys(folder), last = lines.at(-1), file = join(folder, "publishes.jsonl");
  const published = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l).version) : [];
  const passed = (v) => Boolean(was?.passed?.includes(v)) || published.includes(v);
  const failed = (v) => v === was?.version && was.checked === false && !passed(v);
  const name = (v) => short(lines.findLast((d) => d.after === v)?.commit);
  const before = last.rollback ? null : last.before; // after a way back rollback.mjs wants the version by name
  if (before && !failed(before)) return [backLine(copy), `  (back to ${name(before)}, ${passed(before) ? "which passed its checks" : "and no record says whether that one passed its checks"})`];
  const good = lines.map((d) => d.after).findLast((v) => v !== last.after && passed(v));
  if (good) return [backLine(copy, good), `  (back to ${name(good)}, the last one that passed its checks${before ? `; ${name(before)}, just before this one, did not` : ""})`];
  return before ? [backLine(copy), `  (back to ${name(before)}, which failed its checks too; no record names one that passed)`] : ["  no record names a version that passed its checks. The earlier ones are in its deploys.jsonl, for rollback.mjs --to=<version id>"];
}

// --- One copy -----------------------------------------------------------------------------------------------------
// The program's scripts as a commit has them: this checkout's when they are the same, else that commit's own, in a folder of
// their own that goes away with done(). A build is only right when the code that builds is the commit's.
export async function codeOf(repo, commit) {
  try { requireOwnCode(repo, commit); return { publish, buildCopy, buildSources, done() {} }; } catch (e) { if (!isStop(e)) throw e; }
  const at = mkdtempSync(join(tmpdir(), "zenith-code-"));
  const done = () => rmSync(at, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  try {
    for (const [path, data] of Object.entries(commitFiles(repo, commit, (p) => /^(?:worker|scripts|feed)\/|^package\.json$/.test(p)))) {
      mkdirSync(dirname(join(at, path)), { recursive: true });
      writeFileSync(join(at, path), data);
    }
    const from = (f) => import(pathToFileURL(join(at, "scripts", "copy", f)).href);
    return { publish: (await from("publish.mjs")).publish, buildCopy: (await from("build.mjs")).buildCopy, buildSources: (await from("gen-sources.mjs")).buildSources, done };
  } catch (e) { done(); throw e; }
}

// set: the code of the lists that were looked at. The others are publish.mjs's, or for the tests.
export async function releaseOne(top, copy, io, { set, add = [], drop = [], repo = REPO, newsMonitor = NEWS_MONITOR, feedConfig, ask, now } = {}) {
  const c = copiesUnder(top).find((x) => x.copy === copy);
  if (!c) throw new Stop(`there is no copy ${copy} beside this folder`);
  if (!c.deployed) throw new Stop(`${copy} is not made yet: add-analyst.mjs makes it`);
  const wrangler = wranglerFor(c, io, { noBuild: true });
  const live = runsNow(c, io.apply ? liveVersion(wrangler, c.config) ?? undefined : undefined, { wrangler, record: readRecord(top)[copy] });
  if (!live?.commit) throw new Stop(`${copy} runs a version that its folder has no record of, so its program cannot be kept as it is`);
  if (isBlank(live)) throw new Stop(`${copy} is blank, so there is no set of lists to change yet: add-analyst.mjs --copy=${copy} --apply fills it, once its lists are in the folder`);

  const opened = openCopy({ copy, folder: c.folder }), seen = setHash(c.folder).slice(0, 8);
  if (io.apply && set !== seen) throw new Stop(set === undefined ? `the lists in ${copy}'s folder are a draft until somebody has looked at them: run this without --apply first, and give the code it prints as --set`
    : `${copy}'s lists are not the ones that were looked at (--set=${set}): run this without --apply again`);
  io.log(`${copy} alone, on the version it runs already (${short(live.commit)}). No other copy and no other version`);
  const files = commitFiles(repo, commitOf(repo, live.commit)), code = await codeOf(repo, live.commit);
  const note = (runs, lists, checked) => remember(top, copy, { ...runs, lists, paused: Boolean(c.config.paused), checked }, io.log), was = readRecord(top)[copy];
  if (io.apply && live.unwritten) { writeLine(c.folder, live); io.log(`${copy}: the last deploy was cut off before it was noted: noted now`); }
  try {
    await code.publish(opened, io, { add, drop, repo, newsMonitor, build: () => code.buildCopy(opened, { files, commit: live.commit }),
      ...Object.fromEntries(Object.entries({ feedConfig, ask, now }).filter(([, v]) => v !== undefined)) });
  } catch (e) {
    const runs = io.apply ? await runsAfter(c, io) : live;
    if (!runs) {
      note(UNKNOWN, null, false);
      for (const l of [`whether ${copy} runs the new lists now is not known: Cloudflare gives no answer. To put it back on the version it ran before, whatever it runs now:`, backLine(copy, live.version)]) io.log(l);
    } else if (runs.version !== live.version) {
      note(runs, null, false);
      for (const l of [`${copy} runs the new lists now, and they are not checked. To put it back:`, ...(runs.commit ? backLines(c, was) : [backLine(copy, live.version)])]) io.log(l);
    }
    throw isStop(e) ? new Stop(e.message) : e;
  } finally { code.done(); }
  if (!io.apply) { io.log(`to bring exactly this live: the same command with --set=${seen} --apply`); return 0; }
  note(runsNow(c), basename(packsOf(c.folder).at(-1)), true);
  return 0;
}

// --- The command --------------------------------------------------------------------------------------------------
export async function main(argv, io, options = {}) {
  const args = parseArgs(argv, { values: ["only", "commit", "add", "drop", "set", "news-monitor"], flags: ["mine", "everyone", "apply"] });
  if (args.mine) throw new Stop(NOT_MINE);
  const one = args.only !== undefined;
  if (args.copy !== undefined) throw new Stop("one copy is --only=<id> here");
  if (one === Boolean(args.everyone)) throw new Stop("say what this update is: --everyone (the shared program, for every copy) or --only=<id> (that copy's own lists, on the program it runs). For the main Zenith alone this is not the command");
  if (one && !COPY_RE.test(args.only)) throw new Stop("--only=<id> is a copy's id, such as --only=a00");
  const wrong = (one ? ["commit"] : ["add", "drop", "set", "news-monitor"]).filter((n) => args[n] !== undefined);
  if (wrong.length) throw new Stop(`--${wrong[0]} does not go with ${one ? "--only: that copy stays on the version it runs" : "--everyone: every copy keeps the lists it runs"}`);
  if (!args.folder || !existsSync(args.folder)) throw new Stop(`--folder=<dir> is required: ${OPS_FOLDER}, or any copy's folder beside it`);
  const top = topOf(args.folder);

  // Every copy's folder can bear a name, so none is said, in a line or in an error.
  const folders = copiesUnder(top), plain = (text) => folders.reduce(hideFolder, String(text));
  const mine = { ...io, log: (l) => io.log(plain(l)), apply: io.apply ?? Boolean(args.apply) };
  const run = () => (one ? releaseOne(top, args.only, mine, { set: args.set, add: wordsOf(args.add), drop: wordsOf(args.drop), newsMonitor: args["news-monitor"], ...options })
    : releaseEveryone(top, mine, { ref: args.commit, ...options }));
  try { return await (mine.apply ? alone(top, run) : run()); }
  catch (e) {
    if (isStop(e)) throw new Stop(plain(e.message));
    e.message = plain(e.message); e.stack = plain(e.stack);
    throw e;
  }
}

await runScript(import.meta.url, main);
