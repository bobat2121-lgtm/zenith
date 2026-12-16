// Seals a copy's two databases: the one row that says whose they are, and the ingest cursors a new copy starts from.
//   node scripts/copy/seal.mjs --copy=<id> --folder=<dir> [--apply]
// Without --apply it prints the SQL and the commands. The row can be written once only (the third trigger refuses a
// second insert), so each database is read first and one already sealed for this copy is left alone.
import { Stop, checkBuild, d1, dbNames, fence, identityOf, openCopy, parseArgs, runScript, wranglerFor } from "./common.mjs";

const AT = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
// A new mirror starts empty, so both ingests read from its first row, and the two one-time catch-up scans of the
// auxiliary ingest have nothing to catch up.
const CURSORS = { nm_cursor: "0", aux_nm_cursor: "0", aux_cs_cursor: "done", aux_rv_cursor: "done" };

// The SQL for one database, the row last: a run that stops half way leaves the database unsealed.
export function sealSql(copy, kind) {
  const meta = `INSERT INTO meta (key, value) VALUES ${Object.entries(CURSORS).map(([k, v]) => `('${k}', '${v}')`).join(", ")} ON CONFLICT(key) DO NOTHING; `;
  const sql = `${kind === "core" ? meta : ""}INSERT INTO copy_identity (one, copy_id, kind, created_at) VALUES (1, '${copy}', '${kind}', ${AT});`;
  fence(sql, "the seal");
  return sql;
}

export function seal(wrangler, copy, log) {
  for (const kind of ["core", "mirror"]) {
    const db = dbNames(copy)[kind];
    if (identityOf(wrangler, copy, kind) === "sealed") { log(`${db}: already sealed`); continue; }
    if (d1(wrangler, db, sealSql(copy, kind)) === null) continue;
    if (identityOf(wrangler, copy, kind) !== "sealed") throw new Stop(`${db} did not take its seal`);
    log(`${db}: sealed as ${copy} ${kind}`);
  }
}

export function main(argv, io) {
  const args = parseArgs(argv, { flags: ["apply"] });
  const opened = openCopy(args);
  io = { ...io, apply: io.apply ?? Boolean(args.apply) };
  if (!io.apply) for (const kind of ["core", "mirror"]) io.log(`-- ${dbNames(opened.copy)[kind]}\n${sealSql(opened.copy, kind)}`);
  checkBuild(opened);
  seal(wranglerFor(opened, io), opened.copy, io.log);
  return 0;
}

await runScript(import.meta.url, main);
