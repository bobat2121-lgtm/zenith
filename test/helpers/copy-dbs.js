// The two databases of a made-up private copy, in memory, each with every migration of its own and, unless sealed is
// false, its sealed copy_identity row.
import { readFileSync } from "node:fs";
import { FakeD1, zenithDb } from "./worker-env.js";

export const IDENTITY_FILE = "0059_copy_identity.sql";
export const identitySql = () => readFileSync(new URL(`../../worker/migrations/${IDENTITY_FILE}`, import.meta.url), "utf8");
export const sealRow = (db, copy, kind) => db.db.prepare("INSERT INTO copy_identity (one, copy_id, kind, created_at) VALUES (1, ?, ?, '2026-12-15T12:00:00.000Z')").run(copy, kind);
export function copyDbs(copy, { sealed = true } = {}) {
  const core = zenithDb();
  const mirror = new FakeD1();
  mirror.exec(readFileSync(new URL("../../worker/mirror-migrations/0001_mirror.sql", import.meta.url), "utf8"));
  if (sealed) { sealRow(core, copy, "core"); sealRow(mirror, copy, "mirror"); }
  return { DB: core, NEWS: mirror };
}
