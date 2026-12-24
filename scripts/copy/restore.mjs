// Puts a saved pair (backup.mjs) back into a copy's two databases, both or neither.
//   node scripts/copy/restore.mjs --copy=<id> --folder=<dir> --pair=<folder in backups/> [--apply]
// Every check of the pair runs first, on this PC: a file that was changed, two files of different pairs, another copy's
// pair, or a core that is newer than its mirror stops it. Without --apply it then prints the commands; nothing runs.
// With --apply:
//   1. it stops when the copy's MINUTE_TICK is off (its ingest then takes no lease and cannot be held), when a grader run
//      was seen in the last 10 minutes, or when the pair has a migration that the build in out/ does not know;
//   2. the two databases as they are now are saved as a pair of their own, which is the way back;
//   3. the copy's three ingest and feed leases are taken for 24 hours, after a running tick has given them back, so nothing
//      is fetched or taken in half way. backups/restoring.json notes it;
//   4. the mirror is loaded, then the core (pair.mjs loadStatements: what is there is dropped first);
//   5. the rows are counted and migrations that the pair lacks are applied;
//   6. the build in out/ is deployed (deploy.mjs), because a Worker that is already running checks whose databases it has
//      once in its life: a new version makes every one of them look again;
//   7. sources the copy added after the pair was saved are paused in the feed and named here, and its requests go on with a
//      number the feed has not answered (added.mjs). Then the leases are given back;
//   8. while EARNINGS is on, the list of companies whose results are watched is put in again (earnings-watch.mjs), because the
//      pair holds the one of its own day, or none.
// When something fails from step 3 to step 7, the leases stay, the copy takes in no news and its alarm rings. Run the same
// command again: it goes on from the load. Or give the pair of step 2, named in backups/restoring.json. When step 8 alone
// fails, the restore is complete: run earnings-watch.mjs --apply, never this again, which would load the old pair once more.
// While it runs, pages and the grader get errors. Articles that came after the pair was saved are fetched again and graded
// again; grades, labels and notes made since are only in the pair of step 2. Phone alerts start from now.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, checkBuild, d1, dbNames, jsonOf, jsonText, liveVersion, openCopy, parseArgs, requireSealed, runScript, workerName, wranglerFor } from "./common.mjs";
import { deploy, requireOnMain } from "./deploy.mjs";
import { migrate } from "./migrate.mjs";
import { settleRestored } from "./added.mjs";
import { putWatch } from "./earnings-watch.mjs";
import { earningsOn } from "../../worker/src/earnings-mode.js";
import { KINDS, LEASES, openPair, writeLoad } from "./pair.mjs";
import { backup, backupsOf, totalOf } from "./backup.mjs";

const HELD_MS = 24 * 3_600_000;
const GRADER_QUIET_MS = 10 * 60_000;
export const LEASE_TRIES = 30;
const LEASE_WAIT_MS = 10_000;
const iso = (ms) => new Date(ms).toISOString();
const KEYS = LEASES.map((k) => `'${k}'`).join(", ");
const takeSql = (until, now) => `INSERT INTO meta (key, value) VALUES ${LEASES.map((k) => `('${k}', '${until}')`).join(", ")} ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value <= '${now}'`;
const heldSql = (until) => `SELECT COUNT(*) AS n FROM meta WHERE key IN (${KEYS}) AND value = '${until}'`;
const giveSql = (until) => `DELETE FROM meta WHERE key IN (${KEYS}) AND value = '${until}'`;

// The three leases, waiting for whoever holds one. All or none.
async function takeLeases(wrangler, io, db, until) {
  for (let i = 0; i < LEASE_TRIES; i++) {
    if (i) await io.sleep(LEASE_WAIT_MS);
    d1(wrangler, db, takeSql(until, iso(Date.now())));
    const held = d1(wrangler, db, heldSql(until));
    if (held === null || Number(held[0]?.n) === LEASES.length) return;
  }
  d1(wrangler, db, giveSql(until));
  throw new Stop("a tick did not give its lease back: nothing was changed, try again");
}

// Rows of each table, as they are now. A copy's numbers of columns in one answer are limited, so 50 tables at a time.
function liveRows(wrangler, db, tables) {
  const out = {};
  for (let i = 0; i < tables.length; i += 50) {
    const r = d1(wrangler, db, `SELECT ${tables.slice(i, i + 50).map((t) => `(SELECT COUNT(*) FROM "${t}") AS "${t}"`).join(", ")}`);
    if (r === null) return null;
    Object.assign(out, r[0]);
  }
  return out;
}

// Runs a load file. What Wrangler says about a failure can repeat a row, so only an error code is passed on.
function load(wrangler, db, file) {
  const r = wrangler(["d1", "execute", db, "--remote", "--yes", "--file", file], { mayFail: true });
  if (r && r.status !== 0) throw new Stop(`loading ${db} failed (${/\bSQLITE_[A-Z]+\b|\bcode: \d+/.exec(`${r.stderr}\n${r.stdout}`)?.[0] ?? "no code"}). The copy stands still until this command is run again, or the pair that restoring.json names as "before" is put back`);
}

const readState = (file) => { if (!existsSync(file)) return null; try { return JSON.parse(readFileSync(file, "utf8")); } catch { throw new Stop("backups/restoring.json is not valid JSON"); } };

// onMain, redeploy: deploy.mjs's own check of the commit and its deploy (tests pass theirs).
export async function restore(opened, io, { pair: name, now = Date.now, onMain = requireOnMain, redeploy = deploy } = {}) {
  const { copy, folder, config } = opened, backups = backupsOf(folder), dbs = dbNames(copy);
  const known = existsSync(backups) ? readdirSync(backups) : [];
  if (!/^\d{8}T\d{6}Z$/.test(name ?? "") || !known.includes(name)) throw new Stop("--pair=<a folder in backups/> is required, such as --pair=20260101T020304Z");
  const dir = join(backups, name), stateFile = join(backups, "restoring.json");
  const { info, core, mirror } = openPair(dir, copy);
  io.log(`pair ${info.pair} of ${info.at}: core ${totalOf(info.core.rows)} rows, mirror ${totalOf(info.mirror.rows)} rows, one pair of ${copy}`);

  const { dir: build, manifest } = checkBuild(opened);
  onMain(manifest.commit); // the deploy at the end would refuse it, with the news held
  for (const [kind, sub] of [["core", "migrations"], ["mirror", "mirror-migrations"]]) {
    const files = readdirSync(join(build, "worker", sub)), odd = info[kind].migrations.filter((m) => !files.includes(m));
    if (odd.length) throw new Stop(`the pair has ${odd.length} ${kind} migrations that the build does not know, first ${odd[0]}: build and deploy newer code first`);
  }
  if (io.apply) mkdirSync(join(folder, "out"), { recursive: true });
  const wrangler = wranglerFor(opened, io);

  let state = readState(stateFile);
  if (state) {
    if (![state.pair, state.before].includes(name)) throw new Stop(`a restore of ${state.pair} has not finished: give --pair=${state.pair} again, or --pair=${state.before} to go back`);
    io.log(`a restore was not finished: going on from the load. The way back is --pair=${state.before}`);
    // The first try's leases for another 24 hours. A core whose load stopped before meta was made again has none, and
    // without meta no ingest runs.
    const until = iso(now() + HELD_MS);
    if (d1(wrangler, dbs.core, "SELECT name FROM sqlite_master WHERE name = 'meta'")?.length) {
      d1(wrangler, dbs.core, `UPDATE meta SET value = '${until}' WHERE key IN (${KEYS}) AND value = '${state.until}'`);
      await takeLeases(wrangler, io, dbs.core, until);
    }
    state = { ...state, pair: name, until };
    if (io.apply) writeFileSync(stateFile, jsonText(state));
  } else {
    requireSealed(wrangler, copy);
    const version = liveVersion(wrangler, config);
    if (version === null) throw new Stop(`${copy} has never been deployed`);
    const r = wrangler(["versions", "view", version ?? "<live version>", "--name", workerName(config), "--json"]);
    const mode = r && jsonOf(r)?.resources?.bindings?.find((b) => b.name === "MINUTE_TICK")?.text;
    if (r && !["on", "lite"].includes(String(mode).trim().toLowerCase())) throw new Stop("the copy's MINUTE_TICK is off, so its ingest takes no lease and could run in the middle of this: turn it on first");
    const seen = d1(wrangler, dbs.core, "SELECT MAX(last_seen_at) AS t FROM runs")?.[0]?.t;
    if (seen && now() - Date.parse(seen) < GRADER_QUIET_MS) throw new Stop("a grader run was seen in the last 10 minutes: wait until it is done");
    const before = backup(opened, io, { now: now() });
    state = { pair: name, before, until: iso(now() + HELD_MS) };
    if (io.apply) writeFileSync(stateFile, jsonText(state));
    try { await takeLeases(wrangler, io, dbs.core, state.until); } catch (e) { rmSync(stateFile, { force: true }); throw e; }
    io.log("news is held: the three leases are taken");
  }

  // The mirror first: if its load fails, the core with the leases is still whole.
  for (const kind of ["mirror", "core"]) {
    const there = d1(wrangler, dbs[kind], "SELECT type, name, sql FROM sqlite_master");
    const file = join(dir, `load-${kind}.sql`);
    if (there) writeLoad(file, kind === "core" ? core : mirror, { there, leases: kind === "core" ? Object.fromEntries(LEASES.map((k) => [k, state.until])) : null });
    try { load(wrangler, dbs[kind], file); } finally { rmSync(file, { force: true }); }
    if (there) io.log(`${dbs[kind]}: loaded`);
  }
  core.close(); mirror.close();

  for (const kind of KINDS) {
    const rows = liveRows(wrangler, dbs[kind], Object.keys(info[kind].rows));
    if (!rows) continue;
    // meta starts with other rows on purpose. A page or a tick may have added a row to the core since; none may be missing.
    const wrong = Object.entries(info[kind].rows).filter(([t, n]) => !(kind === "core" && t === "meta") && (kind === "core" ? Number(rows[t]) < n : Number(rows[t]) !== n));
    if (wrong.length) throw new Stop(`${dbs[kind]}: ${wrong.length} tables do not have the pair's rows, first ${wrong[0][0]}. News stays held: run this again`);
  }
  requireSealed(wrangler, copy);
  migrate(wrangler, copy, build, io.log);
  await redeploy(opened, io);
  settleRestored(wrangler, copy, io.log);
  d1(wrangler, dbs.core, giveSql(state.until));
  if (!io.apply) { io.log("nothing ran (--apply)"); return 0; }
  rmSync(stateFile, { force: true });
  io.log(`${copy} runs on the pair of ${info.at} again. What was there before is backups/${state.before}. Run smoke.mjs`);
  if (earningsOn(config.switches)) {
    io.log("the watched companies are put in again; if that fails, run earnings-watch.mjs --apply");
    await putWatch(opened, io);
  }
  return 0;
}

export function main(argv, io) {
  const args = parseArgs(argv, { values: ["pair"], flags: ["apply"] });
  return restore(openCopy(args), { ...io, apply: io.apply ?? Boolean(args.apply) }, { pair: args.pair });
}

await runScript(import.meta.url, main);
