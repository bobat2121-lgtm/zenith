// Saves a copy's two databases as one pair (pair.mjs) in backups/<time>/ of the copy's private folder.
//   node scripts/copy/backup.mjs --copy=<id> --folder=<dir> [--apply]
// Without --apply it prints the commands; nothing runs. With it: the core is exported first and the mirror after it, so the
// mirror is never behind; each file's Time Travel bookmark is read just after its export; both files are loaded and
// checked on this PC, and only then is pair.json written. It changes nothing in either database.
// While a database is exported it answers nobody, so run it at night, one copy at a time. A tick that falls into it is
// caught up by the next one. Nothing is ever deleted here: old pairs stay until the owner removes them.
// Wrangler's export writes a text that holds both a line break and the two characters \n with both as line breaks.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, dbNames, jsonOf, jsonText, openCopy, parseArgs, requireSealed, runScript, sha256, wranglerFor } from "./common.mjs";
import { KINDS, checkDatabases, cursorsOf, describe, fileName, highestOf, loadDump, openPair } from "./pair.mjs";

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, ""); // 20260101T020304Z
export const backupsOf = (folder) => join(folder, "backups");
export const totalOf = (rows) => Object.values(rows).reduce((n, v) => n + v, 0);

// The folder's name of the pair that was made, or null without apply.
export function backup(opened, io, { now = Date.now() } = {}) {
  const { copy, folder } = opened;
  if (io.apply) mkdirSync(join(folder, "out"), { recursive: true });
  const wrangler = wranglerFor(opened, io, { noBuild: true });
  requireSealed(wrangler, copy);
  const pair = randomBytes(8).toString("hex"), name = stamp(now), dir = join(backupsOf(folder), name);
  if (io.apply) {
    if (existsSync(dir)) throw new Stop(`backups/${name} is there already`);
    mkdirSync(dir, { recursive: true });
  }
  const info = { v: 1, copy, pair, at: new Date(now).toISOString() };
  for (const kind of KINDS) {
    const db = dbNames(copy)[kind];
    wrangler(["d1", "export", db, "--remote", "--skip-confirmation", "--output", join(dir, fileName(kind, pair))]);
    const r = wrangler(["d1", "time-travel", "info", db, "--json"]);
    if (r) info[kind] = { pair, bookmark: jsonOf(r).bookmark ?? null };
  }
  if (!io.apply) { io.log("  (then both files are loaded and checked here, and pair.json is written)"); return null; }
  const dbs = {};
  for (const kind of KINDS) {
    const file = join(dir, fileName(kind, pair));
    if (!existsSync(file)) throw new Stop(`the export of the ${kind} wrote no file`);
    const bytes = readFileSync(file);
    dbs[kind] = loadDump(bytes.toString("utf8"), `the ${kind} file`);
    Object.assign(info[kind], { sha256: sha256(bytes), ...describe(dbs[kind]) });
    if (!info[kind].bookmark) throw new Stop(`no Time Travel bookmark of the ${kind}`);
  }
  checkDatabases(dbs, copy);
  Object.assign(info, { cursors: cursorsOf(dbs.core), mirror_highest: highestOf(dbs.mirror) });
  for (const db of Object.values(dbs)) db.close();
  // Read back whole before it counts as a backup.
  writeFileSync(join(dir, "pair.json.new"), jsonText(info), { mode: 0o600 });
  renameSync(join(dir, "pair.json.new"), join(dir, "pair.json"));
  const back = openPair(dir, copy);
  back.core.close(); back.mirror.close();
  io.log(`backups/${name}: pair ${pair}, core ${totalOf(info.core.rows)} rows, mirror ${totalOf(info.mirror.rows)} rows, checked`);
  return name;
}

export function main(argv, io) {
  const args = parseArgs(argv, { flags: ["apply"] });
  // A copy whose source list is broken can still be saved.
  backup(openCopy(args, { needSources: false }), { ...io, apply: io.apply ?? Boolean(args.apply) });
  return 0;
}

await runScript(import.meta.url, main);
