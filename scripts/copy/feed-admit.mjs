// Loads one copy's subscriptions, and the hash of its feed token, into zenith-feed's own database.
//
//   node scripts/copy/feed-admit.mjs --copy=<id> --folder=<dir> [--remove-missing] [--restore-removed] [--apply]
//
// Reads, from the copy's private folder: copy.json, out/subscriptions.json, the build (out/manifest.json, the two
// catalog files under out/build/ and deploys.jsonl) and, for FEED_TOKEN alone, secrets.local.json. Writes
// out/feed-admit.sql there and prints counts and the one command that runs it, with
// "<id>'s folder" for the path (hideFolder). The SQL and the rows it is made from
// name sources, so neither is ever printed; nor is the token, or any output of the command. --apply runs the command,
// after reading what the feed holds, and prints how the two compare.
//
// The copy's running build must know a source before the feed delivers it: Coverage moves past the rows of a source
// its catalog does not hold and never returns to them, and Auxiliary files them under a name made from the key. So
// this stops unless every key in the file is in the catalog of out/build/, and that build is the last one deployed.
//
// Safe to run again. A subscription that exists keeps its dates and its status: only its lane, words and charge are
// updated, so a paused or removed source is not switched back on. Two exceptions, for what a copy asks for while it runs
// (feed/src/propose.js, change.js):
//   - a source it asked for itself that is now on the list becomes the list's own, and is on, also when the copy had
//     paused or removed it: every source of the list is read, and one its reader does not want is muted in the copy;
//   - a source marked whole (whole_at) gets no words from the list: the copy takes everything and tests its own words.
// A copy that is off stays off; only its token hash is updated. Subscriptions the feed holds and the file does not are
// counted, never changed, unless --remove-missing is given; that never touches a source the copy asked for itself. A
// stale file can therefore switch nothing off unseen.
// --restore-removed is the way back: it makes the removed onboarding sources the file lists active again, with their
// old dates, and the copy still holds its position in each, so what the pool collected meanwhile arrives too. Without
// --apply, each of the two flags reads the live feed and prints how many rows it would change, so only the
// integrating session runs it with either.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hideFolder, tagStart, unknownArgument } from "./common.mjs";
import { LANES, isLane } from "./lanes.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = join(REPO, "feed", "wrangler.toml");
const DATABASE = "zenith-feed-db";
const NO_ID = "00000000-0000-0000-0000-000000000000";
const STATEMENT_MAX = 90_000; // bytes; D1 takes 100,000

class Stop extends Error {}
const stop = (msg) => { throw new Stop(msg); };

// A JSON file, or a stop that never repeats what the file holds (a parse error quotes its text).
function readJson(file, name) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { stop(`${name} cannot be read`); }
  try { return JSON.parse(text); } catch { return stop(`${name} is not valid JSON`); }
}

export function inWorkTree(folder) {
  for (let dir = realpathSync(folder); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

// The main Worker's name and database ids, which no copy or feed config may hold.
export function mainValues(text = readFileSync(join(REPO, "worker", "wrangler.toml"), "utf8")) {
  return [...text.matchAll(/^\s*(?:name|database_id)\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);
}

const KEY = /^[a-z0-9_]{1,80}$/;
const RESERVED = /^(?:probe_|site_|managed_|ia_)|^edgar_latest$/;
const isTime = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v));
const q = (v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);

// The file's rows, checked: every problem stops the run and names the row by its place, never by its source.
export function checkRows(list, copy) {
  if (!Array.isArray(list) || !list.length) stop("subscriptions.json holds no rows");
  const seen = new Set();
  return list.map((r, i) => {
    const bad = (what) => stop(`subscriptions.json row ${i + 1}: ${what}`);
    if (r?.copy_id !== copy) bad("copy_id is not the copy given with --copy");
    if (typeof r.source_key !== "string" || !KEY.test(r.source_key) || RESERVED.test(r.source_key)) bad("source_key is not usable");
    if (seen.has(r.source_key)) bad("the source is listed twice");
    seen.add(r.source_key);
    if (!isLane(r.lane)) bad("unknown lane");
    if (r.polls_per_hour !== LANES[r.lane].charge) bad("polls_per_hour is not the lane's charge");
    if (!isTime(r.start_at) || !isTime(r.subscribed_at)) bad("start_at and subscribed_at must be UTC times");
    if (r.origin !== "onboarding" || r.status !== "active") bad("origin must be onboarding and status active");
    if (r.terms != null && (!Array.isArray(r.terms) || !r.terms.every((t) => typeof t === "string"))) bad("terms must be a list of words or null");
    const terms = (r.terms ?? []).map((t) => t.trim()).filter(Boolean); // no word left: everything
    return { ...r, terms_json: terms.length ? JSON.stringify(terms) : null };
  });
}

const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const own = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);

// Stops unless the copy runs a build whose catalog holds every row's source. The deploy step adds one line to
// deploys.jsonl for each deploy or rollback, and its tag starts with the commit and the hash of the build's manifest.
export function checkDeployed(folder, rows, copy) {
  const first = "build and deploy the copy first";
  if (!existsSync(join(folder, "out", "manifest.json"))) stop(`there is no finished build in out/: ${first}`);
  const manifest = readJson(join(folder, "out", "manifest.json"), "out/manifest.json");
  if (manifest?.copy !== copy || typeof manifest.commit !== "string") stop("out/manifest.json is not this copy's build");
  const [covered, aux] = ["covered.json", "aux-sources.json"].map((f) => {
    const path = `worker/src/${f}`, file = join(folder, "out", "build", ...path.split("/"));
    if (!existsSync(file) || !own(manifest.files, path) || sha256(readFileSync(file)) !== manifest.files[path]) stop(`out/build is not what its manifest says (${f}): build again`);
    return readJson(file, f);
  });
  const unknown = rows.flatMap((r, i) => ([covered.sources, covered.counterparty, aux.sources].some((m) => own(m, r.source_key)) ? [] : [i + 1]));
  if (unknown.length) stop(`${unknown.length} of the ${rows.length} sources in the file are not in the build's catalog (first: row ${unknown[0]}): ${first}`);

  const log = join(folder, "deploys.jsonl");
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.trim()) : [];
  if (!lines.length) stop(`deploys.jsonl records no deploy: ${first}`);
  let last;
  try { last = JSON.parse(lines.at(-1)); } catch { stop("the last line of deploys.jsonl is not valid JSON"); }
  if (!String(last?.tag ?? "").startsWith(tagStart(manifest))) stop("the build in out/ is not the one deployed last: deploy it first");
}

export function admitSql({ copy, tokenSha, rows, removeMissing, restoreRemoved, at }) {
  const keys = q(JSON.stringify(rows.map((r) => r.source_key)));
  const out = [
    `INSERT INTO feed_copies (copy_id, token_sha256, status, created_at) VALUES (${q(copy)}, ${q(tokenSha)}, 'active', ${q(at)})\n` +
    "  ON CONFLICT (copy_id) DO UPDATE SET token_sha256 = excluded.token_sha256;",
    ...rows.map((r) => "INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status)\n" +
      `  VALUES (${[copy, r.source_key, r.lane, r.start_at, r.subscribed_at, r.terms_json].map(q).join(", ")}, ${r.polls_per_hour}, 'onboarding', 'active')\n` +
      "  ON CONFLICT (copy_id, source_key) DO UPDATE SET lane = excluded.lane, polls_per_hour = excluded.polls_per_hour, origin = excluded.origin,\n" +
      "    terms_json = CASE WHEN subscriptions.whole_at IS NOT NULL THEN NULL ELSE excluded.terms_json END,\n" +
      "    status = CASE subscriptions.origin WHEN 'ask' THEN excluded.status ELSE subscriptions.status END;"),
  ];
  if (removeMissing) {
    out.push(`UPDATE subscriptions SET status = 'removed' WHERE copy_id = ${q(copy)} AND origin = 'onboarding' AND status != 'removed'\n` +
      `  AND source_key NOT IN (SELECT value FROM json_each(${keys}));`);
  }
  if (restoreRemoved) {
    out.push(`UPDATE subscriptions SET status = 'active' WHERE copy_id = ${q(copy)} AND origin = 'onboarding' AND status = 'removed'\n` +
      `  AND source_key IN (SELECT value FROM json_each(${keys}));`);
  }
  if (out.some((s) => Buffer.byteLength(s) > STATEMENT_MAX)) stop("a statement would be longer than D1 takes");
  return `${out.join("\n")}\n`;
}

const quoted = (a) => (/^[\w.:\\/-]+$/.test(a) ? a : `"${a}"`);

// Runs wrangler and returns { ok, stdout }. On Windows npx is a command file, which needs a shell.
function wrangler(args) {
  const opts = { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };
  const r = process.platform === "win32" ? spawnSync(["npx", "wrangler", ...args.map(quoted)].join(" "), { ...opts, shell: true })
    : spawnSync("npx", ["wrangler", ...args], opts);
  return { ok: r.status === 0, stdout: r.stdout ?? "" };
}

// What the feed holds for the copy, or a stop. wrangler may print lines before its JSON.
function held(run, args, copy, state = "nothing was changed") {
  const r = run([...args, "--json", "--command", `SELECT source_key, origin, status FROM subscriptions WHERE copy_id = '${copy}'`]);
  if (!r.ok) stop("the feed's subscriptions could not be read (its output is not shown); " + state);
  try {
    const rows = JSON.parse(r.stdout.slice(r.stdout.search(/^\[/m)))[0].results;
    if (Array.isArray(rows)) return rows;
  } catch { /* below */ }
  return stop("the feed's subscriptions could not be read; " + state);
}

export function main(argv, { run = wrangler, now = Date.now(), log = console.log, error = console.error, config = CONFIG } = {}) {
  try {
    const known = /^--(?:copy=.*|folder=.*|remove-missing|restore-removed|apply)$/;
    const odd = argv.find((a) => !known.test(a));
    if (odd !== undefined) stop(unknownArgument(odd));
    const opt = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
    const copy = opt("copy"), removeMissing = argv.includes("--remove-missing"),
      restoreRemoved = argv.includes("--restore-removed"), apply = argv.includes("--apply");
    if (!/^a[0-9]{2}$/.test(copy ?? "")) stop("--copy=<id> is required, a and two digits");
    if (!opt("folder")) stop("--folder=<dir> is required");
    const folder = resolve(opt("folder"));
    if (!existsSync(folder)) stop("--folder does not exist");
    if (/["%$`]/.test(folder)) stop('--folder may not hold any of " % $ `');
    if (inWorkTree(folder)) stop("--folder is inside a git work tree; a copy's folder is private");
    if (readJson(join(folder, "copy.json"), "copy.json")?.copy !== copy) stop("copy.json names another copy");

    const toml = readFileSync(config, "utf8");
    if (mainValues().some((v) => toml.includes(v))) stop("feed/wrangler.toml holds the main Worker's name or a database id of its own");

    const rows = checkRows(readJson(join(folder, "out", "subscriptions.json"), "out/subscriptions.json"), copy);
    checkDeployed(folder, rows, copy);
    const token = readJson(join(folder, "secrets.local.json"), "secrets.local.json")?.FEED_TOKEN;
    if (typeof token !== "string" || token.length < 32 || token.trim() !== token) stop("secrets.local.json has no usable FEED_TOKEN");
    const file = join(folder, "out", "feed-admit.sql");
    writeFileSync(file, admitSql({ copy, rows, removeMissing, restoreRemoved, at: new Date(now).toISOString(), tokenSha: sha256(token) }));
    log(`feed-admit ${copy}: ${rows.length} subscriptions in the file, ${rows.filter((r) => r.terms_json).length} with words; the SQL is written`);

    const base = ["d1", "execute", DATABASE, "--remote", "--config", config];
    const command = `npx wrangler ${base.map(quoted).join(" ")} --yes --file "${file}"`;
    const reads = apply || removeMissing || restoreRemoved;
    if (reads && toml.includes(NO_ID)) stop("feed/wrangler.toml still holds a placeholder database id");
    const before = reads ? held(run, base, copy) : [], listed = new Set(rows.map((r) => r.source_key));
    const missing = before.filter((r) => r.origin === "onboarding" && r.status !== "removed" && !listed.has(r.source_key)).length;
    const removed = (list) => list.filter((r) => r.origin === "onboarding" && r.status === "removed" && listed.has(r.source_key)).length;
    const gone = removed(before);
    if (!apply) {
      if (removeMissing) log(`--remove-missing: ${missing} not in the file would be removed (sources the copy asked for itself stay)`);
      if (restoreRemoved) log(`--restore-removed: ${gone} in the file are removed in the feed and would be active again`);
      log(`not applied. --apply runs: ${hideFolder(command, { copy, folder })}`);
      return 0;
    }
    const has = new Map(before.map((r) => [r.source_key, r]));
    if (!run([...base, "--yes", "--file", file]).ok) stop("the SQL did not run cleanly (its output is not shown, because it can name sources); read the feed's state before running again");
    log(`applied: ${rows.filter((r) => !has.has(r.source_key)).length} new, ${rows.filter((r) => has.has(r.source_key)).length} already there`);
    const asked = rows.filter((r) => has.get(r.source_key)?.origin === "ask").length;
    const paused = rows.filter((r) => has.get(r.source_key)?.origin === "onboarding" && has.get(r.source_key).status === "paused").length;
    if (paused) log(`${paused} in the file are paused in the feed and stay paused`);
    if (restoreRemoved) log(`--restore-removed: ${gone} in the file were removed in the feed, ${removed(held(run, base, copy, "the SQL was applied"))} are now`);
    else if (gone) log(`${gone} in the file are removed in the feed and stay removed (--restore-removed brings them back)`);
    if (asked) log(`${asked} in the file were asked for by the copy itself: they are the list's now, and on`);
    if (missing) log(removeMissing ? `${missing} not in the file: removed` : `${missing} in the feed are not in the file: unchanged (--remove-missing removes them)`);
    return 0;
  } catch (e) {
    if (!(e instanceof Stop)) { error(`feed-admit failed: ${e?.name || "Error"}`); return 2; }
    error(`feed-admit stopped: ${e.message}`);
    return 1;
  }
}

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
