// What the copy scripts share: their arguments, the copy's folder and its checks, the fence around the main Zenith,
// the switch list, and the one way they reach Wrangler.
//
// A copy's folder (--folder) lives outside every repo, under any name, and zenith-ops lies beside it (topOf, below):
//   copy.json            { copy, worker, origin, core_db_id, mirror_db_id, tick_offset_min, switches: { NAME: value }, paused }
//                        paused (true, or left out): made and running, and nobody's yet (add-analyst.mjs --paused)
//                        transcripts ("none", or left out): earnings summaries from the releases alone (earnings-watch.mjs)
//   sources.json         { rows: [...] }            the single list of sources (gen-sources.mjs)
//   rubric/              the analyst's rules, sheets and lists
//   secrets.local.json   the copy's six tokens, made by create.mjs; no script prints one and none enters out/
//   push-keys.local.json the keys of its phone alerts, likewise (secrets.mjs)
//   out/                 what the scripts make: pool-rows.json, subscriptions.json, build/, manifest.json,
//                        lists/ (the lists that the build was made from)
//   deploys.jsonl        one line a deploy or rollback, which rollback.mjs reads; a deploy's says which lists it holds (setHash)
//   steps.jsonl          the finished steps of add-analyst.mjs
//   packs/<time>/        each good set of lists that went live, the last one being what publish.mjs compares with
//   publishes.jsonl      one line a publish
// Every script needs --copy=<id> and --folder=<dir> and has no default for either. Those that reach Cloudflare only
// print their commands; --apply runs them.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../tenant-guards.mjs";
import { regDomain } from "../../worker/src/domain.js";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const COPY_RE = /^a[0-9]{2}$/;
export const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// One pinned version, so a deploy never depends on which Wrangler the PC fetched last.
export const WRANGLER = "wrangler@4.169.1";
export const FEED = Object.freeze({ service: "zenith-feed", entrypoint: "FeedEntry" });
// The two made-up copies. Every other one is an analyst's.
export const TEST_COPIES = Object.freeze(["a00", "a99"]);

// A refusal: printed as one line, without a stack.
export class Stop extends Error {}

export const jsonText = (v) => `${JSON.stringify(v, null, 2)}\n`;
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
// How a deploy's tag starts: the commit and the exact build. deploy.mjs adds a random end; feed-admit.mjs checks by it
// that the build in out/ is the one deployed last.
export const tagStart = (manifest) => `${manifest.commit.slice(0, 12)}-${sha256(jsonText(manifest)).slice(0, 8)}-`;
export const dbNames = (copy) => ({ core: `zenith-${copy}-db`, mirror: `zenith-${copy}-news` });
// The name of the copy's Worker is random, made once and kept in copy.json, because it is the first word of a public
// address: that address must not lead from one copy to the next.
export const WORKER_RE = /^zn-[0-9a-f]{12}$/;
export function workerName(config) {
  if (!config.worker) throw new Stop("copy.json has no Worker name yet (create.mjs makes it)");
  return config.worker;
}

// The two settings in the environment of the copy's grader routine that are no secret: where it grades, and the Worker's
// name, which must be the first word of that address.
export const graderEnv = (config) => ({ ZENITH_API: config.origin, ZENITH_COPY: workerName(config) });

// What a refused argument is called: its name alone, because its value, or a bare word, may be a copy's folder.
export const unknownArgument = (a) => { const name = /^--[a-z-]+(?==|$)/.exec(a)?.[0]; return `unknown argument ${name ?? "without --<name>="}`; };
// --name=value arguments and bare --flags. Anything not named is a mistake, not a default.
export function parseArgs(argv, { values = [], flags = [] } = {}) {
  const out = {};
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(a);
    const name = m?.[1];
    if (name && m[2] !== undefined && ["copy", "folder", ...values].includes(name)) out[name] = m[2];
    else if (name && m[2] === undefined && flags.includes(name)) out[name] = true;
    else throw new Stop(unknownArgument(a));
  }
  return out;
}

// The folder of the nearest git work tree that holds dir, or null.
export function gitTreeOf(dir) {
  for (let at = realpathSync(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

// --- The fence around the main Zenith -----------------------------------------------------------------------------
// Its Worker name, database names and database ids, read from its own config. The ids may appear nowhere in a copy's
// files or commands; the names may not be a copy's Worker or database.
export function mainValues(toml = readFileSync(join(REPO, "worker", "wrangler.toml"), "utf8")) {
  const all = (key) => [...toml.matchAll(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, "gm"))].map((m) => m[1]);
  const ids = all("database_id"), names = [...all("name"), ...all("database_name")];
  if (!ids.length || names.length !== ids.length + 1) throw new Stop("worker/wrangler.toml: cannot read the main Worker's name and database ids");
  return { ids, names };
}
export function fence(text, what, main = mainValues()) {
  const s = String(text).toLowerCase();
  if (main.ids.some((id) => s.includes(id.toLowerCase()))) throw new Stop(`${what} holds a database id of the main Zenith`);
}

// --- The copy's folder --------------------------------------------------------------------------------------------
const COPY_KEYS = ["copy", "worker", "origin", "core_db_id", "mirror_db_id", "tick_offset_min", "switches", "paused", "transcripts", "never_open"];
// never_open: hosts whose pages the copy never opens, each with everything under it: "example.com" (worker/src/no-open.js).
const HOST_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
function neverOpenProblem(list) {
  if (!Array.isArray(list)) return "must be a list of hosts";
  for (const h of list) {
    if (typeof h !== "string" || !HOST_RE.test(h) || h.startsWith("www.")) return `must hold plain hosts such as example.com, without https://, www. and a path, not ${JSON.stringify(h)}`;
    if (regDomain(`x.${h}`) === `x.${h}`) return `holds ${h}, which is an ending and no website`;
    if (h === "sec.gov" || h.endsWith(".sec.gov")) return "holds sec.gov: the filings of every company are read there";
  }
  return new Set(list).size === list.length ? null : "names a host twice";
}
const readJson = (file, name) => {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { throw new Stop(`${name} is missing`); }
  try { return JSON.parse(text); } catch { throw new Stop(`${name} is not valid JSON`); }
};

export function readCopyJson(folder) {
  const c = readJson(join(folder, "copy.json"), "copy.json");
  const bad = (p) => { throw new Stop(`copy.json: ${p}`); };
  if (c === null) bad("it is empty (null)");
  for (const k of Object.keys(c)) if (!COPY_KEYS.includes(k)) bad(`unknown field ${k}`);
  if (!COPY_RE.test(c.copy ?? "")) bad("copy must be an id such as a00");
  if (c.worker != null && !WORKER_RE.test(c.worker)) bad("worker must be zn- and 12 of the characters 0-9 and a-f");
  if (!Number.isInteger(c.tick_offset_min) || c.tick_offset_min < 1 || c.tick_offset_min > 4) bad("tick_offset_min must be 1 to 4");
  for (const k of ["core_db_id", "mirror_db_id"]) if (c[k] && !UUID_RE.test(c[k])) bad(`${k} is not a database id`);
  if (c.core_db_id && c.core_db_id === c.mirror_db_id) bad("core_db_id and mirror_db_id are the same");
  if (c.origin && !/^https?:\/\/[^/\s]+$/.test(c.origin)) bad("origin must be an address without a path");
  if (c.switches != null && (typeof c.switches !== "object" || Array.isArray(c.switches))) bad("switches must be an object");
  if (c.paused != null && typeof c.paused !== "boolean") bad("paused must be true or left out");
  if (c.transcripts != null && c.transcripts !== "none") bad('transcripts must be "none" or left out');
  if (c.never_open != null) { const p = neverOpenProblem(c.never_open); if (p) bad(`never_open ${p}`); }
  return { ...c, worker: c.worker ?? null, origin: c.origin || null, core_db_id: c.core_db_id || null, mirror_db_id: c.mirror_db_id || null, switches: c.switches ?? {} };
}

// The folder of --copy, outside every repo, as a full path. It may hold no copy.json yet.
export function openFolder({ copy, folder } = {}) {
  if (!COPY_RE.test(copy ?? "")) throw new Stop("--copy=<id> is required, such as --copy=a00");
  if (!folder) throw new Stop("--folder=<dir> is required");
  const dir = resolve(folder);
  if (!existsSync(dir)) throw new Stop("--folder names no folder that is there");
  if (gitTreeOf(dir)) throw new Stop("--folder is inside a git work tree; a copy's folder stays outside every repo");
  return dir;
}

// The folder of --copy, checked: { copy, folder, config, sources }. needSources false: a sources.json that is missing or
// broken does not stop.
export function openCopy({ copy, folder } = {}, { needSources = true } = {}) {
  const dir = openFolder({ copy, folder });
  const text = existsSync(join(dir, "copy.json")) ? readFileSync(join(dir, "copy.json"), "utf8") : "";
  fence(text, "copy.json");
  const config = readCopyJson(dir);
  if (config.copy !== copy) throw new Stop(`--copy=${copy}, but copy.json says ${config.copy}`);
  return { copy, folder: dir, config, sources: needSources ? readJson(join(dir, "sources.json"), "sources.json")?.rows : undefined };
}

// --- Where the copies are -----------------------------------------------------------------------------------------
// One private folder, the top, holds every copy's folder. An analyst's may have any name; the id is the one in its
// copy.json. Beside them lies zenith-ops: the alarm checker's folder (scripts/ops/build.mjs), which also holds
// shared.local.json (secrets.mjs) and the folders of the made-up copies. A folder one level deeper, such as
// zenith-ops/closed/<id>/, is not counted.
export const OPS_FOLDER = "zenith-ops";

// The top, from a copy's folder or from zenith-ops itself.
export function topOf(folder) {
  const own = realpathSync.native(folder), above = dirname(own);
  const top = basename(above) === OPS_FOLDER ? dirname(above) : above;
  if (!existsSync(join(top, OPS_FOLDER))) throw new Stop(`there is no ${OPS_FOLDER} folder beside the copies' folders`);
  return top;
}
export const opsFolderOf = (folder) => join(topOf(folder), OPS_FOLDER);

const twice = (copy) => new Stop(`two folders are ${copy}'s by their copy.json: every copy has one. If one was copied from the other, put its copy.json right`);
// Every copy there is, by id: [{ copy, folder, config, deployed }]. deployed: it was at least once (deploys.jsonl).
// A copy.json that cannot be read stops, because a rate, a minute or an alarm that misses a copy is wrong. onBroken(stop),
// for work on each copy by itself such as a backup, is told instead, and the others come back. Two folders of one copy
// always stop.
export function copiesUnder(top, { onBroken } = {}) {
  const found = new Map();
  for (const at of [top, join(top, OPS_FOLDER)]) for (const name of readdirSync(at)) {
    const folder = join(at, name);
    if (!existsSync(join(folder, "copy.json"))) continue;
    let config;
    // Say whose file is wrong, but never the name of a folder that is not an id.
    try { config = readCopyJson(folder); } catch (e) {
      const stop = e instanceof Stop ? new Stop(`${COPY_RE.test(name) ? folderOf(name) : "a folder beside the copies' that is not named after an id"}: ${e.message}`) : e;
      if (!onBroken || stop === e) throw stop;
      onBroken(stop);
      continue;
    }
    if (found.has(config.copy)) throw twice(config.copy);
    found.set(config.copy, { copy: config.copy, folder, config, deployed: existsSync(join(folder, "deploys.jsonl")) });
  }
  return [...found.values()].sort((a, b) => (a.copy < b.copy ? -1 : 1));
}
// The others, from one copy's folder, which may hold no copy.json yet.
export function copiesBeside({ copy, folder }) {
  const own = realpathSync.native(folder), others = copiesUnder(topOf(folder)).filter((c) => c.folder !== own);
  if (others.some((c) => c.copy === copy)) throw twice(copy);
  return others;
}

// --- One at a time ------------------------------------------------------------------------------------------------
// What builds and deploys holds this file while it does: release-all.mjs, publish.mjs and the steps of add-analyst.mjs. Two
// at once would build into the same folder, or put back what the other has just brought live. A lock whose run is gone,
// after a crash, is taken over. rollback.mjs does not look at it: the way back is never closed.
export const LOCK = "release.lock";
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };
export async function alone(top, fn) {
  const file = join(top, OPS_FOLDER, LOCK);
  for (let again = false; ; again = true) {
    try { writeFileSync(file, String(process.pid), { flag: "wx" }); break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (again || alive(Number(readFileSync(file, "utf8")))) throw new Stop(`another release, publish or setup runs at the moment: wait until it ends. If none does, delete ${OPS_FOLDER}/${LOCK}`);
      rmSync(file, { force: true });
    }
  }
  try { return await fn(); } finally { rmSync(file, { force: true }); }
}

// An analyst's folder can bear their name, so nothing that is printed or logged holds its path or the last part of it:
// "a01's folder" stands there. runScript puts all that a script says through this.
export const folderOf = (copy) => `${copy}'s folder`;
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const whole = (re) => new RegExp(`${re}(?![\\p{L}\\p{N}])`, "giu");
// The path as it was given and, when the folder is there, the one it leads to: a link may have another name.
function pathsOf(folder) {
  const given = resolve(folder);
  try { return [...new Set([given, realpathSync.native(given)])]; } catch { return [given]; }
}
// The text with said in place of the folder's full path.
export const hidePath = (text, folder, said) =>
  pathsOf(folder).reduce((t, dir) => t.replace(whole(dir.split(/[\\/]+/).map(literal).join("[\\\\/]+")), said), String(text ?? ""));
export function hideFolder(text, { copy, folder }) {
  const names = pathsOf(folder).map((dir) => basename(dir)).filter((name) => !COPY_RE.test(name));
  return names.reduce((t, name) => t.replace(whole(`(?<![\\p{L}\\p{N}])${literal(name)}`), folderOf(copy)), hidePath(text, folder, folderOf(copy)));
}

// --- The copies beside this one -----------------------------------------------------------------------------------
// sec.gov takes 10 requests a second from everyone together; the main Zenith sends one every 150 ms, and the source
// pool one every 2 seconds.
export const SEC_PER_SECOND = 10;
export const MAIN_SEC_GAP_MS = 150;
export const POOL_SEC_GAP_MS = 2000;
export const COPY_SEC_GAP_MS = 5000;

// Every copy, this one first, as { copy, gap, offset }. deployed: of the others, only those that were ever deployed.
function neighbours({ copy, folder, config }, deployed) {
  const gapOf = (c) => Number(c.switches.SEC_GAP_MS ?? COPY_SEC_GAP_MS);
  const all = [{ copy, gap: gapOf(config), offset: config.tick_offset_min }];
  for (const { config: c } of copiesBeside({ copy, folder }).filter((o) => o.deployed || !deployed)) {
    // A folder made from another copy's: a deploy would replace that copy's Worker.
    if (c.worker && c.worker === config.worker) throw new Stop(`copy.json names the Worker of ${c.copy}: every copy has its own. If this folder was copied from ${c.copy}'s, take worker out here`);
    all.push({ copy: c.copy, gap: gapOf(c), offset: c.tick_offset_min });
  }
  return all;
}
// Stops when the SEC rate of everyone together would pass the limit, or the tick minute is another copy's.
export const checkNeighbours = (opened, { deployed = false } = {}) => checkRoom(neighbours(opened, deployed));
// A tick minute for a new copy, whose folder has no copy.json yet: the first that no other copy has, or, from the
// fifth copy on, the one that the fewest have.
export function freeMinute({ copy, folder }) {
  const used = neighbours({ copy, folder, config: { worker: null, switches: {}, tick_offset_min: null } }, false).map((c) => c.offset);
  const count = (o) => used.filter((u) => u === o).length;
  return [1, 2, 3, 4].reduce((a, b) => (count(b) < count(a) ? b : a));
}
// The same for a list as neighbours() gives it, the copy that asks first: { rate, copies }, or a Stop.
export function checkRoom(all) {
  const rate = 1000 / MAIN_SEC_GAP_MS + 1000 / POOL_SEC_GAP_MS + all.reduce((n, c) => n + 1000 / c.gap, 0);
  if (!(rate <= SEC_PER_SECOND)) throw new Stop(`SEC requests would reach ${rate.toFixed(1)} a second with ${all.length} copies, and the limit is ${SEC_PER_SECOND}: lengthen SEC_GAP_MS in every copy.json`);
  const mine = all[0].offset;
  const taken = new Set(all.slice(1).map((c) => c.offset));
  const free = [1, 2, 3, 4].filter((o) => !taken.has(o));
  if (taken.has(mine) && free.length) throw new Stop(`tick_offset_min ${mine} is another copy's minute; ${free.join(", ")} ${free.length === 1 ? "is" : "are"} free`);
  return { rate, copies: all.length };
}

// --- Switches -----------------------------------------------------------------------------------------------------
// copy-switches.json lists every setting the Worker reads: { name, kind, owner_default, copy_value }.
//   kind "var": copy_value is the value every copy gets; "{copy}", "{worker}" and "{tick_offset_min}" come from
//     copy.json; null leaves it unset, so the code's default (owner_default) applies. copy.json's switches may set another value.
//   kind "secret": "made" by create.mjs, "owner" for one the owner gives (shared.local.json, secrets.mjs), null for none.
const FROM_COPY_JSON = ["COPY_ID", "TICK_OFFSET_MIN", "WORKER_NAME"];
export function checkSwitchList(list) {
  if (!Array.isArray(list) || !list.length) throw new Stop("copy-switches.json is not a list");
  return new Map(list.map((s) => [s.name, s]));
}
export function copyVars(config, list) {
  const known = checkSwitchList(list);
  for (const [name, value] of Object.entries(config.switches)) {
    const bad = (p) => { throw new Stop(`copy.json switches: ${name} ${p}`); };
    if (name.startsWith("DISCORD_")) bad("can never be set in a copy");
    if (!known.has(name)) bad("is not a setting the Worker reads (worker/copy-switches.json)");
    if (known.get(name).kind !== "var") bad("is a secret, and a secret never goes into copy.json");
    if (FROM_COPY_JSON.includes(name)) bad("comes from copy.json's own fields");
    if (typeof value !== "string") bad("must be text");
  }
  const out = {};
  for (const s of list) {
    if (s.kind !== "var") continue;
    const v = config.switches[s.name] ?? s.copy_value;
    if (v == null) continue;
    if (s.name.startsWith("DISCORD_")) throw new Stop(`${s.name} can never be set in a copy`);
    out[s.name] = v === "{copy}" ? config.copy : v === "{worker}" ? workerName(config) : v === "{tick_offset_min}" ? String(config.tick_offset_min) : v;
  }
  const gap = Number(out.SEC_GAP_MS);
  if (!/^\d+$/.test(out.SEC_GAP_MS ?? "") || gap < 150 || gap > 60_000) throw new Stop("SEC_GAP_MS must be a whole number from 150 to 60000");
  return out;
}

// The five places where the Worker reads a setting by a computed name, with the names each one reads. Any other is
// refused, because a scan cannot say what it reads. lines: how many lines of the file do it.
const COMPUTED = {
  "brief.js": { lines: 2, names: ["DISCORD_BRIEF_WEBHOOK", "DISCORD_OPS_WEBHOOK"] },
  "ground-switch.js": { lines: 2, names: ["FACTS_ASK", "RULES_ASK", "GROUND_REPLAY"] },
  "intake-gates.js": { lines: 1, names: ["GATE_BUDGET_TOTAL", "GATE_BUDGET_PER_SOURCE", "GATE_QUEUE_GUARD", "GATE_FAST_CAP"] },
};
const ALIAS = { "intake-gates.js": "base" }; // const base = env ?? {}
export const BINDINGS = ["DB", "NEWS", "FEED"];
// Bindings that only the main Worker has. The scan knows them, and compareLive refuses a copy that holds one, so they are
// never part of BINDINGS.
export const OWNER_BINDINGS = ["READER_DESK"];

// Every setting the Worker's code reads, and what the scan cannot follow. files: { name: source text }.
export function scanSettings(files) {
  const names = new Set(), problems = [];
  for (const [file, src] of Object.entries(files)) {
    const code = stripComments(src);
    const who = ALIAS[file] ? `(?:env|${ALIAS[file]})` : "env";
    for (const m of code.matchAll(new RegExp(`\\b${who}\\??\\.([A-Z][A-Z0-9_]*)\\b`, "g"))) names.add(m[1]);
    const computed = code.split("\n").filter((l) => new RegExp(`\\b${who}(?:\\?\\.)?\\[`).test(l)).length;
    const want = COMPUTED[file]?.lines ?? 0;
    if (computed !== want) problems.push(`${file}: ${computed} lines read a setting by a computed name, expected ${want}`);
    for (const n of COMPUTED[file]?.names ?? []) {
      names.add(n);
      if (!src.includes(n)) problems.push(`${file}: no longer names ${n}`);
    }
    // A setting named as text, handed to a helper: serverOn(env, "NAME").
    for (const m of code.matchAll(/\(\s*env\s*,\s*["'`]([A-Z][A-Z0-9_]{3,})["'`]/g)) names.add(m[1]);
    for (const m of code.matchAll(/(?:\b(\w+)|\})\s*=\s*env\s*(?:\?\?|\|\||[;,)\n])/g)) {
      if (!m[1] || m[1] !== ALIAS[file]) problems.push(`${file}: env is read under another name (${m[0].trim()})`);
    }
  }
  for (const b of [...BINDINGS, ...OWNER_BINDINGS]) names.delete(b);
  return { names: [...names].sort(), problems };
}
export function workerSources(dir) {
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".js") && !f.endsWith(".generated.js")).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
}
// Stops when the Worker reads a setting the list does not hold.
export function checkSwitches(files, list) {
  const known = checkSwitchList(list);
  const { names, problems } = scanSettings(files);
  for (const n of names) if (!known.has(n)) problems.push(`the Worker reads ${n}, which worker/copy-switches.json does not list`);
  if (problems.length) throw new Stop(`settings: ${problems.join("; ")}`);
}

// --- The copy's config file ---------------------------------------------------------------------------------------
// The entry that puts the Worker behind the copy guard. No copy is built or deployed with another.
export const ENTRY = "src/main.js";
export function fillConfig(template, config, vars) {
  if (!config.core_db_id || !config.mirror_db_id) throw new Stop("copy.json has no database ids yet (create.mjs makes the two databases)");
  const values = { COPY: config.copy, WORKER: workerName(config), CORE_DB_ID: config.core_db_id, MIRROR_DB_ID: config.mirror_db_id,
    VARS: Object.entries(vars).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join("\n") };
  const toml = template.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => {
    if (!Object.hasOwn(values, k)) throw new Stop(`the config template has an unknown place ${m}`);
    return values[k];
  });
  const entries = [...toml.matchAll(/^\s*main\s*=\s*(.*)$/gm)].map((m) => m[1].trim());
  if (entries.length !== 1 || entries[0] !== JSON.stringify(ENTRY)) throw new Stop(`the config's entry is ${entries.join(" and ") || "missing"}, not "${ENTRY}": the copy would run without its guard`);
  return toml;
}

// --- The finished build -------------------------------------------------------------------------------------------
// Every file under dir as { "a/b": absolute path }, without Wrangler's own state.
export function listFiles(dir) {
  const out = {};
  const walk = (at) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) { if (e.name !== ".wrangler" && e.name !== "node_modules") walk(p); }
      else out[relative(dir, p).split(sep).join("/")] = p;
    }
  };
  walk(dir);
  return out;
}

// What of copy.json belongs to an analyst's set, in one order. never_open only when there is one: the hash of a set without it
// is what it always was.
export const settingsOf = (config) => ({ tick_offset_min: config.tick_offset_min, transcripts: config.transcripts ?? null, switches: Object.fromEntries(Object.entries(config.switches).sort(([a], [b]) => (a < b ? -1 : 1))),
  ...(config.never_open?.length ? { never_open: [...config.never_open].sort() } : {}) });
// One hash of the lists, sheets, rules and settings in a folder: a copy's own, its out/lists or a good set's from/.
export function setHash(dir) {
  const files = existsSync(join(dir, "rubric")) ? listFiles(join(dir, "rubric")) : {};
  const rows = existsSync(join(dir, "sources.json")) ? readJson(join(dir, "sources.json"), "sources.json")?.rows ?? null : [];
  return sha256(JSON.stringify([rows, Object.keys(files).sort().map((f) => [f, sha256(readFileSync(files[f]))]), settingsOf(readCopyJson(dir))]));
}

// What a build never opens, from the file its Worker reads. A build of a version before there was one opens every page.
const NO_OPEN_FILE = "worker/src/no-open.generated.js";
export const noOpenText = (noOpen) => `// GENERATED by scripts/copy/build.mjs: what this copy never opens (no-open.js).\nexport const NO_OPEN = ${JSON.stringify(noOpen)};\n`;
export function readNoOpen(dir) {
  const file = join(dir, NO_OPEN_FILE);
  if (!existsSync(file)) return { hosts: [], sources: [] };
  try { return JSON.parse(/^export const NO_OPEN = (\{.*\});$/m.exec(readFileSync(file, "utf8"))[1]); } catch { throw new Stop(`${NO_OPEN_FILE} cannot be read: build again`); }
}

// The manifest of out/build, once the build is exactly what it says: this copy's, every file unchanged and none
// added, this copy.json, and nothing of the main Zenith.
export function checkBuild({ copy, folder, config }) {
  const dir = join(folder, "out", "build");
  const manifest = readJson(join(folder, "out", "manifest.json"), "out/manifest.json (build first)");
  if (manifest.copy !== copy) throw new Stop(`out/build is ${manifest.copy}'s build, not ${copy}'s`);
  if (!existsSync(dir)) throw new Stop("out/build is missing: build again");
  const files = listFiles(dir);
  const wrong = [...new Set([...Object.keys(files), ...Object.keys(manifest.files)])]
    .filter((f) => !files[f] || manifest.files[f] !== sha256(readFileSync(files[f]))).sort();
  if (wrong.length) throw new Stop(`out/build is not what was built (${wrong.length} files differ, first ${wrong[0]}): build again`);
  const main = mainValues();
  for (const f of Object.keys(files)) fence(readFileSync(files[f], "latin1"), `out/build/${f}`, main);
  const list = JSON.parse(readFileSync(join(dir, "worker", "copy-switches.json"), "utf8"));
  const vars = copyVars(config, list);
  const toml = fillConfig(readFileSync(join(dir, "worker", "wrangler.copy.template.toml"), "utf8"), config, vars);
  if (toml !== readFileSync(join(dir, "worker", "wrangler.toml"), "utf8")) throw new Stop("copy.json changed after the build: build again");
  // never_open is in no line of the config, so the build's own list is compared.
  if (JSON.stringify(readNoOpen(dir).hosts) !== JSON.stringify([...(config.never_open ?? [])].sort())) throw new Stop("never_open in copy.json changed after the build: build again");
  return { manifest, dir, list, vars };
}

// The lines of deploys.jsonl, one for each deploy and rollback.
export function readDeploys(folder) {
  const file = join(folder, "deploys.jsonl");
  if (!existsSync(file)) throw new Stop("deploys.jsonl is missing: nothing was deployed from this folder");
  return readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// --- Wrangler -----------------------------------------------------------------------------------------------------
// The real runner: npx through node itself, so no shell reads an argument.
export function runCommand(args, { cwd }) {
  const npx = join(dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
  const [cmd, pre] = existsSync(npx) ? [process.execPath, [npx]] : ["npx", []];
  const r = spawnSync(cmd, [...pre, "--yes", WRANGLER, ...args], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  if (r.error) throw new Stop(`wrangler did not start: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Anything long enough to be a token is never repeated, whoever printed it.
export const scrub = (text) => String(text ?? "").replace(/[A-Za-z0-9_-]{40,}/g, "[removed]");
const lastLines = (r) => scrub(`${r.stderr}\n${r.stdout}`).split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join(" | ");
const shown = (a) => (/^[\w@%+=:,./\\{}-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

// One copy's Wrangler; ctx holds the copy's id and folder. Without apply it prints each command and answers null, and nothing
// runs. It only ever runs inside the copy's out/ folder: in the build's worker/ folder, whose config names this copy alone,
// or, with noBuild, in out/ itself, where there is no config. Every command there names its database or Worker in full.
export function wranglerFor(ctx, io, { noBuild = false } = {}) {
  const main = mainValues();
  const out = join(ctx.folder, "out");
  return function wrangler(args, { cwd = noBuild ? out : join(out, "build", "worker"), mayFail = false } = {}) {
    for (const a of args) {
      fence(a, "a command", main);
      if (main.names.includes(a)) throw new Stop(`a command names ${a}, which is the main Zenith's`);
    }
    const inside = relative(out, cwd);
    if (inside.startsWith("..") || resolve(out, inside) !== resolve(cwd)) throw new Stop("wrangler runs only inside the copy's out/ folder");
    if (!io.apply) { io.log(`  [${join("out", inside).split(sep).join("/")}] wrangler ${hideFolder(args.map(shown).join(" "), ctx)}`); return null; }
    const r = (io.run ?? runCommand)(args, { cwd });
    if (r.status !== 0 && !mayFail) throw new Stop(`wrangler ${args.slice(0, 3).join(" ")} failed: ${hideFolder(lastLines(r), ctx)}`);
    return r;
  };
}

// The JSON in an answer that may have log lines before it.
export function jsonOf(r) {
  const text = String(r.stdout ?? "");
  const at = text.search(/^[[{]/m);
  try { return JSON.parse(text.slice(Math.max(0, at))); } catch { throw new Stop(`wrangler gave an answer that is not JSON: ${lastLines(r)}`); }
}

// One database read or write by its full name. -> rows of the first statement; null without apply; with mayFail, a
// refusal as { failed: its last lines, noTable }.
export function d1(wrangler, db, sql, { mayFail = false } = {}) {
  const r = wrangler(["d1", "execute", db, "--remote", "--yes", "--json", "--command", sql], { mayFail });
  if (r === null) return null;
  if (r.status !== 0) return { failed: lastLines(r), noTable: /no such table/i.test(`${r.stdout}${r.stderr}`) };
  const a = jsonOf(r);
  return (Array.isArray(a) ? a[0] : a)?.results ?? [];
}

// --- What is live -------------------------------------------------------------------------------------------------
export const IDENTITY_READ = "SELECT copy_id, kind FROM copy_identity";

// "sealed" when the database holds this copy's row of this kind, "empty" when it has no row or no table yet. Any
// other row, or an answer that cannot be read, stops. null without apply.
export function identityOf(wrangler, copy, kind) {
  const db = dbNames(copy)[kind];
  const rows = d1(wrangler, db, IDENTITY_READ, { mayFail: true });
  if (rows === null) return null;
  if (rows.failed) {
    if (rows.noTable) return "empty";
    throw new Stop(`${db}: cannot read whose database it is: ${rows.failed}`);
  }
  if (!rows.length) return "empty";
  if (rows.length === 1 && rows[0].copy_id === copy && rows[0].kind === kind) return "sealed";
  throw new Stop(`${db} is sealed as ${rows[0].copy_id}'s ${rows[0].kind} database, not ${copy}'s ${kind}`);
}
export function requireSealed(wrangler, copy) {
  for (const kind of ["core", "mirror"]) {
    if (identityOf(wrangler, copy, kind) === "empty") throw new Stop(`${dbNames(copy)[kind]} is not sealed (create.mjs, seal.mjs)`);
  }
}

// The migration files of the build that a database has not applied. null without apply.
export function pendingMigrations(wrangler, copy, kind, buildDir) {
  const dir = join(buildDir, "worker", kind === "core" ? "migrations" : "mirror-migrations");
  const files = existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir).filter((f) => f.endsWith(".sql")).sort() : [];
  if (!files.length) throw new Stop(`the build has no ${kind} migrations`);
  const rows = d1(wrangler, dbNames(copy)[kind], "SELECT name FROM d1_migrations ORDER BY id", { mayFail: true });
  if (rows === null) return null;
  if (rows.failed && !rows.noTable) throw new Stop(`${dbNames(copy)[kind]}: cannot read its migrations: ${rows.failed}`);
  const done = new Set(rows.failed ? [] : rows.map((r) => r.name));
  return files.filter((f) => !done.has(f));
}

// The version that serves all of the copy's requests, or null before its first deploy. undefined without apply.
export function liveVersion(wrangler, config) {
  const r = wrangler(["deployments", "status", "--name", workerName(config), "--json"], { mayFail: true });
  if (r === null) return undefined;
  if (r.status !== 0) {
    if (/10007|10090|does not exist|no deployments/i.test(`${r.stderr}${r.stdout}`)) return null;
    throw new Stop(`cannot read the live version: ${lastLines(r)}`);
  }
  const versions = jsonOf(r)?.versions ?? [];
  if (versions.length !== 1 || Number(versions[0].percentage) !== 100) throw new Stop("the copy does not run one single version");
  return versions[0].version_id;
}

// What differs between the live version and the build: variables by name and value, secrets by name, and the
// bindings, which must be exactly DB, NEWS and FEED. notes: what is missing but waits for the owner.
export function compareLive(wrangler, version, { copy, config, vars, list }) {
  const r = wrangler(["versions", "view", version ?? "<live version>", "--name", workerName(config), "--json"]);
  if (r === null) return null;
  const known = checkSwitchList(list);
  const problems = [], notes = [], seen = new Map();
  for (const b of jsonOf(r)?.resources?.bindings ?? []) {
    if (seen.has(b.name)) problems.push(`${b.name} is there twice`);
    seen.set(b.name, b);
    if (b.type === "plain_text") { if (!Object.hasOwn(vars, b.name)) problems.push(`variable ${b.name} is not in the build`); }
    else if (b.type === "secret_text") {
      if (known.get(b.name)?.kind !== "secret" || b.name.startsWith("DISCORD_")) problems.push(`secret ${b.name} does not belong in a copy`);
    } else if (!BINDINGS.includes(b.name)) problems.push(`binding ${b.name} (${b.type}) does not belong in a copy`);
  }
  for (const [k, v] of Object.entries(vars)) {
    const b = seen.get(k);
    if (b?.type !== "plain_text") problems.push(`variable ${k} is missing`);
    else if (b.text !== v) problems.push(`variable ${k} has another value`);
  }
  for (const s of list) {
    if (s.kind !== "secret" || seen.get(s.name)?.type === "secret_text") continue;
    if (s.copy_value === "made") problems.push(`secret ${s.name} is missing`);
    if (s.copy_value === "owner") notes.push(`secret ${s.name} is not set yet: the owner sets it`);
  }
  for (const [name, id] of [["DB", config.core_db_id], ["NEWS", config.mirror_db_id]]) {
    const b = seen.get(name);
    if (b?.type !== "d1") problems.push(`binding ${name} is missing`);
    else if ((b.database_id ?? b.id) !== id) problems.push(`binding ${name} is another database`);
  }
  const feed = seen.get("FEED");
  if (feed?.type !== "service") problems.push("binding FEED is missing");
  else {
    if (feed.service !== FEED.service || feed.entrypoint !== FEED.entrypoint) problems.push("binding FEED is another service");
    if (feed.props && feed.props.copy !== copy) problems.push("binding FEED names another copy");
  }
  return { problems, notes };
}

// --- Running a script ---------------------------------------------------------------------------------------------
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
// Runs main(argv, io) when the module is the command itself. -> exit code 1 and one line on a refusal. Nothing it says
// names a copy's folder, whoever wrote the words: an error of Node or of a program it started holds full paths.
export async function runScript(url, main) {
  if (!process.argv[1] || real(process.argv[1]) !== real(fileURLToPath(url))) return;
  const given = (name) => process.argv.findLast((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const folders = [["copy", "folder"], ["with", "with-folder"]].map(([c, f]) => ({ copy: given(c), folder: given(f) })).filter((x) => x.copy && x.folder);
  const plain = (text) => folders.reduce(hideFolder, String(text));
  const io = { log: (l) => console.log(plain(l)), fetch: globalThis.fetch, sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)) };
  try { process.exitCode = await main(process.argv.slice(2), io); }
  catch (e) {
    console.error(plain(e instanceof Stop ? `stopped: ${e.message}` : scrub(e?.stack || e)));
    process.exitCode = 1;
  }
}
