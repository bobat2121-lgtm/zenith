// Migration 0048: entity_map, the shared company id beside each Zenith key (one row per stint).
// Schema only. Made-up rows only: keys ZZTA, ZZTB, syn_aux; ids are random-looking made-up strings.
//  EM-0  Additive: CREATE ... IF NOT EXISTS only; nothing that existed changes; applying twice is a no-op.
//  EM-1  Exactly one table, two indexes and one trigger; the columns, indexes and no universe_id.
//  EM-2  CHECKs: key shape, id shape, real dates, start before end, origin.
//  EM-3  One row per stint (a NULL start counts as one value); another start or another id is another row.
//  EM-4  A stored key, id or start day is never rewritten; the end day can be set and cleared; rows can be deleted.
//  EM-5  The registry tables and every earlier table are unchanged; the folder still builds in name order.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { zenithDb } from "./helpers/worker-env.js";

const MIGRATION = "0048_entity_map.sql";
const DIR = new URL("../worker/migrations/", import.meta.url);
const SQL = readFileSync(new URL(MIGRATION, DIR), "utf8");
const CODE = SQL.replace(/--[^\n]*/g, "");
const OBJECTS = { table: ["entity_map"], index: ["entity_map_ont_id", "entity_map_stint"], trigger: ["entity_map_keep_ids"] };
const AT = "2026-12-03T00:00:00Z";
const ID_A = "ent_0123456789abcdef";
const ID_B = "ent_ghjkmnpqrstvwxyz";

const files = () => readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
function dbFrom(list) {
  const db = new DatabaseSync(":memory:");
  for (const f of list) db.exec(readFileSync(new URL(f, DIR), "utf8"));
  return db;
}
const master = (db, where = "1") => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE ${where} ORDER BY type, name`).all().map((r) => ({ ...r }));
const add = (db, row = {}) => {
  const r = { local_key: "ZZTA", ont_id: ID_A, valid_from: null, valid_to: null, origin: "cards:2026-12-08:0123456789ab", ...row };
  return db.prepare(`INSERT INTO entity_map (local_key, ont_id, valid_from, valid_to, origin, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(r.local_key, r.ont_id, r.valid_from, r.valid_to, r.origin, AT, AT);
};
const CHECK = /CHECK constraint failed/;

test("EM-0: 0048 is additive: CREATE ... IF NOT EXISTS only, no ALTER, DROP, INSERT or change to an existing object", () => {
  assert.ok(files().includes(MIGRATION));
  assert.doesNotMatch(CODE, /\b(ALTER|DROP|INSERT|REPLACE|RENAME|DELETE)\b/i);
  const creates = CODE.match(/\bCREATE\s+(UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\b[^\n]*/gi);
  assert.equal(creates.length, 4);
  for (const c of creates) assert.match(c, /\bIF NOT EXISTS\b/, c);
  // The one UPDATE word is the trigger's event.
  assert.deepEqual(CODE.match(/\bUPDATE\b[^\n]*/g), ["UPDATE OF local_key, ont_id, valid_from ON entity_map"]);
  const before = files().filter((f) => f < MIGRATION);
  const a = dbFrom(before), b = dbFrom([...before, MIGRATION]);
  assert.deepEqual(master(b, "tbl_name <> 'entity_map' AND name <> 'sqlite_sequence'"), master(a, "name <> 'sqlite_sequence'"), "nothing that existed changes");
  const once = master(b);
  b.exec(SQL);
  assert.deepEqual(master(b), once, "applying it twice changes nothing");
});

test("EM-1: one table, two indexes and one trigger; the columns as planned; a shared fact with no universe_id; starts empty", () => {
  const before = files().filter((f) => f < MIGRATION);
  const had = new Set(master(dbFrom(before)).map((r) => r.name));
  const added = master(dbFrom([...before, MIGRATION])).filter((r) => !had.has(r.name) && !r.name.startsWith("sqlite_"));
  const byType = {};
  for (const r of added) (byType[r.type] ||= []).push(r.name);
  for (const t of Object.keys(byType)) byType[t].sort();
  assert.deepEqual(byType, OBJECTS);
  const db = zenithDb().db;
  assert.deepEqual(db.prepare("PRAGMA table_info(entity_map)").all().map((r) => r.name),
    ["id", "local_key", "ont_id", "valid_from", "valid_to", "origin", "created_at", "updated_at"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM entity_map").get().n, 0);
  assert.deepEqual(db.prepare("PRAGMA index_info(entity_map_ont_id)").all().map((r) => r.name), ["ont_id"]);
  const stint = db.prepare("PRAGMA index_list(entity_map)").all().find((r) => r.name === "entity_map_stint");
  assert.equal(stint.unique, 1);
});

test("EM-2: CHECKs refuse a bad key, a bad id, a date that is not a real day, an end not after the start, an empty origin", () => {
  const db = zenithDb().db;
  for (const local_key of ["", "Z".repeat(65), "ZZ TA", "ZZTA'", "ZZTA;", "zz/ta", "ZZTÄ"]) assert.throws(() => add(db, { local_key }), CHECK, `key ${JSON.stringify(local_key)}`);
  for (const ont_id of ["ent_0123456789abcde", "ent_0123456789abcdef0", "ENT_0123456789abcdef", "ent_0123456789ABCDEF", "ent_0123456789abcdei",
    "ent_0123456789abcdel", "ent_0123456789abcdeo", "ent_0123456789abcdeu", "xyz_0123456789abcdef", "ent-0123456789abcdef"]) {
    assert.throws(() => add(db, { ont_id }), CHECK, `id ${ont_id}`);
  }
  for (const d of ["", "2026-02-30", "2026-2-3", "2026-12-03T00:00:00Z", "tomorrow"]) {
    assert.throws(() => add(db, { valid_from: d }), CHECK, `valid_from ${d}`);
    assert.throws(() => add(db, { valid_to: d }), CHECK, `valid_to ${d}`);
  }
  assert.throws(() => add(db, { valid_from: "2026-12-08", valid_to: "2026-12-08" }), CHECK, "an empty stint");
  assert.throws(() => add(db, { valid_from: "2026-12-08", valid_to: "2026-12-07" }), CHECK, "an end before the start");
  assert.throws(() => add(db, { origin: "" }), CHECK);
  assert.throws(() => add(db, { origin: "o".repeat(81) }), CHECK);
  // Good rows: every key character Zenith uses, both ids, open and closed stints.
  add(db, { local_key: "syn_aux.b-2" });
  add(db, { local_key: "Z".repeat(64), ont_id: ID_B });
  add(db, { local_key: "ZZTB", valid_from: "2026-01-02", valid_to: "2026-12-08" });
  add(db, { local_key: "ZZTB", ont_id: ID_B, valid_from: "2026-12-08" });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM entity_map").get().n, 4);
});

test("EM-3: one row per stint: the same key, id and start (NULL included) twice is refused; another start or id is another row", () => {
  const db = zenithDb().db;
  add(db);
  assert.throws(() => add(db), /UNIQUE constraint failed/, "the same open stint from the start");
  assert.throws(() => add(db, { valid_to: "2026-12-08", origin: "cards:2026-12-09:0123456789ab" }), /UNIQUE constraint failed/, "the same stint with another end");
  add(db, { local_key: "ZZTB", valid_from: "2026-01-02" });
  assert.throws(() => add(db, { local_key: "ZZTB", valid_from: "2026-01-02" }), /UNIQUE constraint failed/);
  add(db, { local_key: "ZZTB", valid_from: "2026-01-03" });
  add(db, { local_key: "ZZTB", ont_id: ID_B, valid_from: "2026-01-02" });
  // INSERT ... ON CONFLICT DO NOTHING (the host script's form) is a quiet no-op on a stored stint.
  const r = db.prepare(`INSERT INTO entity_map (local_key, ont_id, valid_from, valid_to, origin, created_at, updated_at)
    VALUES ('ZZTA', ?, NULL, NULL, 'cards:2026-12-09:0123456789ab', ?, ?) ON CONFLICT DO NOTHING`).run(ID_A, AT, AT);
  assert.equal(Number(r.changes), 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM entity_map").get().n, 4);
});

test("EM-4: a stored key, id or start is never rewritten; the end day can be set and cleared; a row can be deleted", () => {
  const db = zenithDb().db;
  add(db, { valid_from: "2026-01-02" });
  for (const set of ["local_key = 'ZZTB'", `ont_id = '${ID_B}'`, "valid_from = '2026-01-03'", "valid_from = valid_from", "local_key = local_key, valid_to = '2026-12-08'"]) {
    assert.throws(() => db.prepare(`UPDATE entity_map SET ${set}`).run(), /never rewritten/, set);
  }
  db.prepare("UPDATE entity_map SET valid_to = '2026-12-08', updated_at = ?").run(AT);
  assert.equal(db.prepare("SELECT valid_to FROM entity_map").get().valid_to, "2026-12-08");
  db.prepare("UPDATE entity_map SET valid_to = NULL").run();
  assert.equal(db.prepare("SELECT valid_to FROM entity_map").get().valid_to, null);
  db.prepare("DELETE FROM entity_map").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM entity_map").get().n, 0);
});

test("EM-5: the registry and earnings tables are as before 0048, and the whole folder builds in name order", () => {
  const before = files().filter((f) => f < MIGRATION);
  const a = dbFrom(before), b = zenithDb().db;
  for (const t of ["entities", "entity_ids", "universe_entities", "entity_edges", "registry_overrides", "item_entities", "registry_snapshots", "earnings_watch", "logos"]) {
    const sql = (db) => db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(t)?.sql;
    assert.ok(sql(a), `${t} exists before 0048`);
    assert.equal(sql(b), sql(a), `${t} unchanged`);
  }
  assert.equal(files().at(-1) >= MIGRATION, true);
});
