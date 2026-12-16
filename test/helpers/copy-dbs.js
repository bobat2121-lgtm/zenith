// The two databases of a made-up private copy, in memory: its own (every migration) and its news mirror, each with
// the copy_identity table and, unless sealed is false, its sealed row.
import { readFileSync } from "node:fs";
import { newsDb, zenithDb } from "./worker-env.js";

export const IDENTITY_FILE = "0059_copy_identity.sql";
export const identitySql = () => readFileSync(new URL(`../../worker/migrations/${IDENTITY_FILE}`, import.meta.url), "utf8");
export const sealRow = (db, copy, kind) => db.db.prepare("INSERT INTO copy_identity (one, copy_id, kind, created_at) VALUES (1, ?, ?, '2026-12-15T12:00:00.000Z')").run(copy, kind);
export function copyDbs(copy, { sealed = true } = {}) {
  const core = zenithDb();
  const mirror = newsDb();
  mirror.exec(identitySql());
  if (sealed) { sealRow(core, copy, "core"); sealRow(mirror, copy, "mirror"); }
  return { DB: core, NEWS: mirror };
}
