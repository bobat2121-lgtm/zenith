// The news sources that are out, of every Zenith a private config names, as one text: a heading each and under it that
// Zenith's own list (worker/src/outage-list.js), with the names under a line that stands for many sources. Reads only.
//   node scripts/outage-list.mjs --config=<file> [--saved]     (or the file's path in OUTAGE_LIST_CONFIG)
//     --saved   the list each one saved at 17:00 New York time, in place of the list as it is now. A day without one is said.
// The config lies outside every repo, because its headings are names. It holds, in the order to print:
//   { "zeniths": [
//     { "heading": "<name>", "url": "https://<address>", "token_file": "<file>", "token_name": "APP_TOKEN" },
//     { "heading": "<name>", "folder": "<a private copy's folder>" },
//     { "heading": "<name>", "database": true } ] }
//   url       a Zenith over GET /v1/outages, with the token of that name (APP_TOKEN when left out) from a JSON file.
//   folder    a private copy: its address and token come from its own folder, and the token is sent only after /health there
//             has answered as that copy.
//   database  the main Zenith without its Worker, by three SELECTs on the collector's database with Wrangler, judged by this
//             checkout's code: for a Worker that does not have the route yet. It has no saved list.
// A Zenith that cannot be read gets a line that says so under its heading, never an empty list. The exit code is 1 when a list is not
// there in full: that, or a collector's state in it could not be read, or with --saved the day's list is missing. A list that was
// read in full and says that a collector stands still is a result, so 0.
// No token, address or folder is ever printed.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { REPO, Stop, d1, gitTreeOf, parseArgs, readCopyJson, runCommand, runScript, workerName } from "./copy/common.mjs";
import { isOwnAddress } from "./copy/smoke.mjs";
import { SECRETS } from "./copy/secrets.mjs";
import { hookJsonImports } from "./json-import-hook.mjs";

const TIMEOUT_MS = 30_000;
const text = (v) => typeof v === "string" && v.trim() !== "";
const LOCAL = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

export function readConfig(file) {
  if (!text(file)) throw new Stop("--config=<file> is required (or OUTAGE_LIST_CONFIG)");
  if (!existsSync(file)) throw new Stop("the config file is not there");
  if (gitTreeOf(dirname(resolve(file)))) throw new Stop("the config is inside a git work tree: it holds names, so it stays outside every repo");
  let c;
  try { c = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { throw new Stop("the config is not valid JSON"); }
  if (!Array.isArray(c?.zeniths) || !c.zeniths.length) throw new Stop('the config must be {"zeniths": [...]} with at least one');
  c.zeniths.forEach((z, i) => {
    const bad = (p) => { throw new Stop(`the config's entry ${i + 1} ${p}`); };
    if (!text(z?.heading)) bad("has no heading");
    if ([z.url, z.folder, z.database].filter((v) => v !== undefined).length !== 1) bad("must have exactly one of url, folder and database");
    if (z.url !== undefined && !(text(z.url) && (/^https:\/\/[^/\s@]+\/?$/.test(z.url) || LOCAL.test(z.url.replace(/\/$/, ""))))) bad("needs a url that is an https address without a path");
    if (z.url !== undefined && !text(z.token_file)) bad("has a url and no token_file");
    if (z.folder !== undefined && !text(z.folder)) bad("needs a folder");
    if (z.database !== undefined && z.database !== true) bad("has a database that is not true");
  });
  return c.zeniths;
}

function tokenFrom(file, name) {
  let t;
  try { t = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))[name]; } catch { throw new Stop("its token file cannot be read"); }
  if (!text(t)) throw new Stop(`its token file has no ${name}`);
  return t.trim();
}

const ask = (io, url, headers = {}) => io.fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers });

async function overHttp(z, io) {
  let origin, token;
  if (z.folder !== undefined) {
    let config;
    try { config = readCopyJson(z.folder); } catch { throw new Stop("its copy.json cannot be read"); }
    if (!config.origin) throw new Stop("it has no address yet");
    const worker = workerName(config);
    if (!isOwnAddress(config.origin, worker)) throw new Stop("the address in its copy.json is not its own");
    origin = config.origin;
    const health = await ask(io, `${origin}/health`);
    if (health.status !== 200 || health.headers.get("x-zenith-copy") !== worker) throw new Stop(`it does not answer as itself (${health.status}), so no token was sent`);
    token = tokenFrom(join(z.folder, SECRETS), "APP_TOKEN");
  } else {
    origin = z.url.replace(/\/$/, "");
    token = tokenFrom(z.token_file, z.token_name ?? "APP_TOKEN");
  }
  const r = await ask(io, `${origin}/v1/outages`, { authorization: `Bearer ${token}` });
  if (r.status === 404) throw new Stop("its version does not have the list yet");
  if (r.status === 409) throw new Stop("its list is switched off (OUTAGE_LIST)");
  if (r.status !== 200) throw new Stop(`it answered ${r.status}`);
  const b = await r.json().catch(() => null);
  if (!Array.isArray(b?.now?.lines) || !b.now.lines.length || !Array.isArray(b.saved)) throw new Stop("its answer is not a list");
  return b;
}

// The Worker's own reading, with the collector's database behind a stand-in for its binding.
async function overDatabase(io, L, now) {
  const toml = readFileSync(join(REPO, "worker", "wrangler.toml"), "utf8");
  const name = /binding = "NEWS"\s*\ndatabase_name = "([^"]+)"/.exec(toml.replace(/\r/g, ""))?.[1];
  if (!name) throw new Stop("worker/wrangler.toml: the collector's database is not named");
  const wrangler = (args) => (io.run ?? runCommand)(args, { cwd: join(REPO, "worker") });
  const NEWS = { prepare: (sql) => ({ all: async () => {
    const rows = d1(wrangler, name, sql.replace(/\s+/g, " ").trim(), { mayFail: true });
    if (!Array.isArray(rows)) throw new Error("the read failed");
    return { results: rows };
  } }) };
  const list = await L.outagesNow({ NEWS }, now);
  return { now: { ...list, lines: L.linesOf(list) }, saved: null, missing: null };
}

const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();
// A list's lines, and under a line that stands for many sources which ones they are.
const withNames = (l) => l.lines.flatMap((line) => {
  const o = Array.isArray(l.out) ? l.out.find((x) => x?.line === line && x.sources > 1 && Array.isArray(x.names) && x.names.length) : null;
  return o ? [line, `  (${o.names.map(oneLine).join(", ")})`] : [line];
});

// One Zenith -> { lines, whole: whether its list is there in full }. saved: the 17:00 list.
export function linesFor(b, { saved, now }, L) {
  if (!saved) return { lines: withNames(b.now), whole: b.now.unreadable !== true };
  if (b.saved === null) throw new Stop("read from the database, so there is no saved list");
  const said = b.missing ? [`No list was saved on ${L.fmtDay(b.missing)}.`] : [];
  const l = b.saved[0];
  if (!l) return { lines: [...said, "It has saved no list yet."], whole: false };
  return { lines: [...said, `Saved ${L.sinceText(Date.parse(l.as_of), now)} New York time:`, ...withNames(l)], whole: !b.missing && l.unreadable !== true };
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["config"], flags: ["saved"] });
  const zeniths = readConfig(args.config ?? process.env.OUTAGE_LIST_CONFIG);
  hookJsonImports();
  const L = { ...(await import("../worker/src/outage-list.js")), fmtDay: (await import("../worker/src/et.js")).fmtDay };
  const now = (io.now ?? Date.now)();
  let failed = 0;
  const blockOf = async (z) => {
    let lines;
    try {
      const r = linesFor(z.database ? await overDatabase(io, L, now) : await overHttp(z, io), { saved: args.saved === true, now }, L);
      lines = r.lines;
      if (!r.whole) failed++;
    }
    catch (e) {
      failed++;
      lines = [`This list could not be read: ${e instanceof Stop ? e.message : e?.name === "TimeoutError" ? "no answer in time" : `no answer (${e?.name || "Error"})`}. Its sources may be out.`];
    }
    return [`${z.heading.trim()}:`, ...lines].join("\n");
  };
  // Wrangler blocks this program while it runs, and the clock of a request goes on: the databases only after every answer is in.
  const blocks = await Promise.all(zeniths.map((z) => (z.database ? null : blockOf(z))));
  for (const [i, z] of zeniths.entries()) if (z.database) blocks[i] = await blockOf(z);
  io.log(blocks.join("\n\n"));
  return failed ? 1 : 0;
}

await runScript(import.meta.url, main);
