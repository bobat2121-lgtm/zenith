// Brings an analyst's changed lists, sheets, rules or settings live in their own copy, and touches no other.
//   node scripts/copy/publish.mjs --copy=<id> --folder=<dir> [--add=<a,b>] [--drop=<a,b>] [--news-monitor=<dir>] [--commit=<ref>] [--apply]
// It runs only from inside that folder. Without --apply it shows what would change and stops there. With it, in this order:
//   1. the lists are compared with the last good set (packs/): every company, other name, source, sheet, peer, key account
//      and own name that is new or gone is printed, and one that --add or --drop does not name stops the publish, because
//      a name that went missing goes quiet without any error. A name is given by its ticker, its key in sources.json or
//      its words with _ between them; a ticker or key covers everything of that company. Texts, search words and settings
//      that changed are printed only;
//   2. sources.json becomes the pool's rows and the feed's subscriptions (gen-sources.mjs), and the rows go into the source
//      pool (pool.mjs). It says which websites are crowded and how often they are read now;
//   3. when sources only go away, the feed drops them first, so the new build never sees one it does not know;
//   4. build, which stops when the lists are no longer the compared ones; deploy, then the feed gets the new list:
//      additions, removals and sources that came back. Just before and just after, sources the copy had added by itself and
//      that are now on the list are settled in the copy (added.mjs);
//   5. smoke.mjs's checks, until they pass or eight minutes are over;
//   6. while EARNINGS is on, the companies whose results are watched (earnings-watch.mjs), when anything changed;
//   7. the set that was built is kept as the new last good one, and one line goes into publishes.jsonl.
// With --apply it waits for nobody: while a release or another publish runs, it refuses (zenith-ops/release.lock).
// After a failure, put it right and run it again with the same words: each step takes up what is there. The way back for the
// running copy is rollback.mjs; the lists of any earlier set are in packs/<time>/from/.
// A paused copy (add-analyst.mjs) is built, deployed and checked in the same way. Its sources are only checked against the
// pool, and neither the pool nor the feed learns of them.
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { REPO, Stop, alone, folderOf, listFiles, openCopy, parseArgs, runCommand, runScript, sha256, topOf, wranglerFor } from "./common.mjs";
import { PACK, buildFromCommit } from "./build.mjs";
import { buildSources, keyAccountsOf, writeSources } from "./gen-sources.mjs";
import { sourceKey } from "./source-key.mjs";
import { deploy } from "./deploy.mjs";
import { checkDeployed, main as feedAdmit } from "./feed-admit.mjs";
import { requireFeedOpen } from "../feed/deploy.mjs";
import { readDeploys } from "./rollback.mjs";
import { NEWS_MONITOR, admitToPool } from "./pool.mjs";
import { liveListed, muteListed } from "./added.mjs";
import { putWatch } from "./earnings-watch.mjs";
import { smokeCopy, smokeUntil } from "./smoke.mjs";
import { earningsOn } from "../../worker/src/earnings-mode.js";

export const SMOKE_MINUTES = 8;
const IN = { from: " in the last good set", lists: " in out/lists" };
const readJson = (dir, name, none) => { const file = join(dir, name); if (!existsSync(file)) return none; try { return JSON.parse(readFileSync(file, "utf8")); } catch { throw new Stop(`${name}${IN[basename(dir)] ?? ""} is not valid JSON`); } };

// --- What is in a set ---------------------------------------------------------------------------------------------
// Every name in the folder's lists: { items: Map(id -> { text, labels }), changes: Map(id -> what else is compared) }.
// labels: the words by which --add and --drop can name it.
export function setOf(dir) {
  const items = new Map(), changes = new Map();
  const put = (id, text, labels) => items.set(id, { text, labels: labels.filter(Boolean).map(plainLabel) });
  const rows = readJson(dir, "sources.json", { rows: [] }).rows, company = new Map();
  for (const r of rows) {
    const who = [r.ticker, r.entity, r.name], key = sourceKey(r);
    if (r.list === "covered") { company.set(r.ticker, who); put(`covered ${r.ticker}`, `covered company ${r.ticker} (${r.name})`, who); }
    else put(`other ${r.entity}`, `${r.list === "program" ? "program" : "other name"} ${r.name}`, who);
    put(`source ${key}`, `source of ${r.name}: ${r.endpoint || "SEC filings"}`, [...who, key]);
    changes.set(`source ${key}`, { ...Object.fromEntries(["name", "ticker", "list", "status", "lane", "affects", "role", "terms", "transcript_listing", "headline_only"].map((f) => [f, r[f] ?? null])), insider_buys: r.insider_buys ?? 0 });
  }
  const of = (ticker) => company.get(ticker) ?? [ticker], rubric = join(dir, "rubric");
  const files = existsSync(rubric) ? listFiles(rubric) : {};
  for (const [f, path] of Object.entries(files)) {
    const sheet = /^companies\/(.+)\.md$/.exec(f)?.[1];
    if (sheet) put(`sheet ${sheet}`, `sheet of ${sheet}`, of(sheet));
    changes.set(sheet ? `sheet ${sheet}` : `file ${f}`, { text: sha256(readFileSync(path)) });
  }
  for (const p of readJson(dir, "rubric/peers.json", [])) put(`peer ${p.key}`, `peer ${p.name}`, [p.key, p.name]);
  const { company_names = {}, ...accounts } = readJson(dir, "rubric/key-accounts.json", {});
  for (const [t, list] of Object.entries(accounts)) for (const a of list) put(`account ${t} ${a.name}`, `key account of ${t}: ${a.name}`, [...of(t), a.name]);
  for (const [t, list] of Object.entries(company_names)) for (const n of list) put(`company name ${t} ${n}`, `company name of ${t}: ${n}`, [...of(t), n]);
  for (const [t, list] of Object.entries(readJson(dir, "rubric/own-names.json", {}).names ?? {})) for (const n of list) put(`own name ${t} ${n.phrase}`, `own name of ${t}: ${n.phrase}`, [...of(t), n.phrase]);
  const { switches, transcripts, never_open } = readJson(dir, "copy.json", {});
  for (const [k, v] of Object.entries(switches ?? {})) changes.set(`setting ${k}`, { value: v });
  changes.set("setting transcripts", { value: transcripts === "none" ? "no source" : "from their sources" });
  changes.set("setting never_open", { value: [...(never_open ?? [])].sort().join(", ") || "no host" });
  return { items, changes };
}
const plainLabel = (s) => String(s).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
export const wordsOf = (text) => String(text ?? "").split(",").map(plainLabel).filter(Boolean);

// -> { added, dropped, changed: [text], unasked: [text], idle: [word] }. idle: words of --add or --drop that nothing fits.
export function compareSets(before, after, { add = [], drop = [] } = {}) {
  const only = (a, b) => [...a.items].filter(([id]) => !b.items.has(id)).map(([id, v]) => ({ id, ...v }));
  const used = new Set();
  const asked = (item, words, how) => { const hit = words.filter((w) => item.labels.includes(w)); for (const w of hit) used.add(`--${how}=${w}`); return hit.length > 0; };
  const added = only(after, before), dropped = only(before, after);
  const unasked = [...dropped.filter((i) => !asked(i, drop, "drop")).map((i) => `gone: ${i.text}`), ...added.filter((i) => !asked(i, add, "add")).map((i) => `new: ${i.text}`)];
  const changed = [];
  const show = (v) => (v == null ? "none" : Array.isArray(v) ? v.join(", ") || "none" : String(v));
  for (const id of new Set([...before.changes.keys(), ...after.changes.keys()])) {
    const was = before.changes.get(id), now = after.changes.get(id);
    if (id.startsWith("setting ")) { if (was?.value !== now?.value) changed.push(`${id}: ${show(was?.value)} -> ${show(now?.value)}`); continue; }
    if (!was || !now) { if (id.startsWith("file ")) changed.push(`${now ? "new" : "gone"} ${id}`); continue; } // the others are in added and dropped
    for (const f of Object.keys(now)) if (JSON.stringify(was[f]) !== JSON.stringify(now[f])) changed.push(f === "text" ? id : `${after.items.get(id).text}: ${f} ${show(was[f])} -> ${show(now[f])}`);
  }
  return { added, dropped, changed, unasked, idle: [...add.map((w) => `--add=${w}`), ...drop.map((w) => `--drop=${w}`)].filter((w) => !used.has(w)) };
}

// --- The good sets ------------------------------------------------------------------------------------------------
// packs/<time>/ holds the eleven files of a build that are the analyst's, and in from/ the lists they were made from.
export function packsOf(folder) { // the oldest first
  const all = join(folder, "packs");
  return existsSync(all) ? readdirSync(all).filter((n) => existsSync(join(all, n, "from", "sources.json"))).sort().map((n) => join(all, n)) : [];
}
export const lastPack = (folder) => packsOf(folder).at(-1) ?? null;
export function savePack({ folder }, now = Date.now()) {
  const name = new Date(now).toISOString().replace(/[-:]|\.\d+/g, ""), at = join(folder, "packs", name), next = join(folder, `packs.${name}.next`);
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  for (const f of PACK) cpSync(join(folder, "out", "build", "worker", "src", f), join(next, f));
  cpSync(join(folder, "out", "lists"), join(next, "from"), { recursive: true }); // as built, not as they are by now
  mkdirSync(join(folder, "packs"), { recursive: true });
  rmSync(at, { recursive: true, force: true });
  renameSync(next, at); // whole or not at all
  return name;
}

// --- The feed -----------------------------------------------------------------------------------------------------
// feed-admit.mjs with the pinned Wrangler: the feed then holds exactly the folder's list.
export function admitToFeed({ copy, folder }, io, { feedConfig } = {}) {
  const run = (args) => { const r = (io.run ?? runCommand)(args, { cwd: REPO }); return { ok: r.status === 0, stdout: r.stdout }; };
  const code = feedAdmit([`--copy=${copy}`, `--folder=${folder}`, "--remove-missing", "--restore-removed", "--apply"], { run, log: io.log, error: io.log, ...(feedConfig ? { config: feedConfig } : {}) });
  if (code !== 0) throw new Stop("the feed did not take the list");
}
const outIsLive = ({ copy, folder }) => { try { checkDeployed(folder, [], copy); return true; } catch { return false; } };

// --- The publish --------------------------------------------------------------------------------------------------
// opened: openCopy's answer. build, ask, feedConfig, newsMonitor and now are for the tests.
export async function publish(opened, io, { add = [], drop = [], ref = "HEAD", repo = REPO, newsMonitor = NEWS_MONITOR, feedConfig,
  build = () => buildFromCommit(opened, { ref, repo }), ask = smokeCopy, now = Date.now } = {}) {
  const { copy, folder, config } = opened, paused = Boolean(config.paused);
  const pack = lastPack(folder);
  if (!pack) throw new Stop("there is no good set to compare with yet: add-analyst.mjs keeps the first one");
  buildSources({ copy, rows: opened.sources, keyAccounts: keyAccountsOf(folder), neverOpen: config.never_open }); // stops on a row that cannot be used
  const asked = setOf(folder), diff = compareSets(setOf(join(pack, "from")), asked, { add, drop });
  for (const i of diff.dropped) io.log(`gone     ${i.text}`);
  for (const i of diff.added) io.log(`new      ${i.text}`);
  for (const c of diff.changed) io.log(`changed  ${c}`);
  if (!diff.added.length && !diff.dropped.length && !diff.changed.length) io.log("nothing differs from the last good set");
  for (const w of diff.idle) io.log(`note: ${w} fits nothing that changed`);
  if (diff.unasked.length) throw new Stop(`${diff.unasked.length} change${diff.unasked.length === 1 ? "" : "s"} nobody asked for: ${diff.unasked.slice(0, 5).join("; ")}${diff.unasked.length > 5 ? "; and more" : ""}. Name each with --add or --drop, or put the lists right`);
  if (!io.apply) { io.log("nothing ran (--apply): it would now load the sources, build, deploy and check"); return 0; }
  requireFeedOpen(wranglerFor(opened, io, { noBuild: true }), copy);

  const { poolRows } = writeSources(opened, io, { start: new Date(now()).toISOString() });
  await admitToPool(opened, io, poolRows, { checkOnly: paused, newsMonitor });
  const sources = (list) => list.filter((i) => i.id.startsWith("source ")).length;
  if (!paused && sources(diff.dropped) && !sources(diff.added) && outIsLive(opened)) admitToFeed(opened, io, { feedConfig });

  const was = readDeploys(folder).at(-1)?.commit;
  const { manifest, notes } = await build();
  for (const n of notes) io.log(`note: ${n}`);
  const late = compareSets(asked, setOf(join(folder, "out", "lists")));
  if (late.unasked.length + late.changed.length) throw new Stop(`the lists changed while this ran, first: ${[...late.unasked, ...late.changed][0]}. The new version is not deployed: run this again`);
  if (was && was !== manifest.commit) io.log(`note: the program itself changes too, from ${was.slice(0, 12)} to ${manifest.commit.slice(0, 12)}`);
  const { before, after } = await deploy(opened, io, { repo });
  if (!paused) {
    const keys = (rows) => new Set(rows.map(sourceKey)), listed = { covered: keys(opened.sources.filter((r) => r.list === "covered")), all: keys(opened.sources),
      terms: Object.fromEntries(opened.sources.filter((r) => r.terms).map((r) => [sourceKey(r), r.terms])) };
    muteListed(wranglerFor(opened, io), copy, listed, io.log, now());
    admitToFeed(opened, io, { feedConfig });
    liveListed(wranglerFor(opened, io), copy, listed, now());
  }
  if (!await smokeUntil(opened, io, { minutes: SMOKE_MINUTES, ask })) throw new Stop(`${copy} runs the new version, and a check fails. Run this again, or go back: rollback.mjs --copy=${copy}`);

  // Before the set counts as good: a list that was not taken is then still a change for the next run.
  if (earningsOn(config.switches) && diff.added.length + diff.dropped.length + diff.changed.length) await putWatch(opened, io);

  const name = savePack(opened, now());
  const texts = (list) => list.map((i) => i.text);
  appendFileSync(join(folder, "publishes.jsonl"), `${JSON.stringify({ at: new Date(now()).toISOString(), commit: manifest.commit, rubric_version: manifest.rubric_version, before, version: after,
    pack: name, added: texts(diff.added), dropped: texts(diff.dropped), changed: diff.changed })}\n`);
  io.log(`${copy}: published. ${diff.added.length} new, ${diff.dropped.length} gone, ${diff.changed.length} changed${paused ? ". The copy stays paused" : ""}`);
  return 0;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["add", "drop", "news-monitor", "commit"], flags: ["apply"] });
  const opened = openCopy(args);
  if (realpathSync(io.cwd ?? process.cwd()) !== realpathSync(opened.folder)) throw new Stop(`publish runs only from inside ${folderOf(args.copy)}: go there first`);
  const apply = io.apply ?? Boolean(args.apply);
  const run = () => publish(opened, { ...io, apply }, { add: wordsOf(args.add), drop: wordsOf(args.drop), ref: args.commit, newsMonitor: args["news-monitor"] });
  return apply ? alone(topOf(opened.folder), run) : run();
}

await runScript(import.meta.url, main);
