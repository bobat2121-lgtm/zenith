// Applies the build's migrations to a copy's two databases: worker/migrations to its own, worker/mirror-migrations to
// its news mirror. Both must already be sealed as this copy's (create.mjs migrates before the seal).
//   node scripts/copy/migrate.mjs --copy=<id> --folder=<dir> [--apply]
// Without --apply it prints the commands and runs nothing. Back both databases up first, together.
import { Stop, checkBuild, dbNames, openCopy, parseArgs, pendingMigrations, requireSealed, runScript, wranglerFor } from "./common.mjs";

export function migrate(wrangler, copy, dir, log) {
  for (const kind of ["core", "mirror"]) {
    const db = dbNames(copy)[kind];
    const pending = pendingMigrations(wrangler, copy, kind, dir);
    if (pending && !pending.length) { log(`${db}: no migration to apply`); continue; }
    wrangler(["d1", "migrations", "apply", db, "--remote", "--force"]);
    if (!pending) continue;
    const left = pendingMigrations(wrangler, copy, kind, dir);
    if (left.length) throw new Stop(`${db}: ${left.length} migrations are still not applied, first ${left[0]}`);
    log(`${db}: applied ${pending.length} (${pending[0]} to ${pending.at(-1)})`);
  }
}

export function main(argv, io) {
  const args = parseArgs(argv, { flags: ["apply"] });
  const opened = openCopy(args);
  io = { ...io, apply: io.apply ?? Boolean(args.apply) };
  const { dir } = checkBuild(opened);
  const wrangler = wranglerFor(opened, io);
  requireSealed(wrangler, opened.copy);
  migrate(wrangler, opened.copy, dir, io.log);
  return 0;
}

await runScript(import.meta.url, main);
