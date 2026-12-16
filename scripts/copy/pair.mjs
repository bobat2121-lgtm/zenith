// A backup pair: a copy's own database (core) and its news mirror, saved together. Ingest counts on the mirror's row
// numbers, so one of them put back without the other would skip news or take it in twice. This file holds the checks and
// the writing of load files; backup.mjs makes a pair and restore.mjs puts one back. Nothing here reaches Cloudflare.
//
// A pair is a folder <copy's folder>/backups/<time>/:
//   core-<pair id>.sql, mirror-<pair id>.sql   what wrangler d1 export wrote
//   pair.json   copy, pair id, and for each file its hash, row counts, migrations and Time Travel bookmark; the ingest
//               cursors and the mirror's highest row number. Written last, so a folder without it is no backup.
// The files hold the copy's news, grades and notes: they stay in the copy's private folder, and no check repeats a row's
// text, only names of tables and counts.
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Stop, sha256 } from "./common.mjs";

export const KINDS = ["core", "mirror"];
export const PAIR_RE = /^[0-9a-f]{16}$/;
export const fileName = (kind, pair) => `${kind}-${pair}.sql`;
export const LEASES = Object.freeze(["tick_lease:ingest", "tick_lease:aux", "tick_lease:feed"]);
const CURSORS = ["nm_cursor", "aux_nm_cursor", "aux_cs_cursor", "aux_rv_cursor"];
const q = (name) => `"${String(name).replaceAll('"', '""')}"`;

// --- A file, loaded ------------------------------------------------------------------------------------------------
// SQLite's own message can repeat a piece of the statement, so only its code is said.
export const sqlCode = (e) => e?.errstr ?? e?.code ?? "an error";
export function loadDump(text, what) {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try { db.exec(text); } catch (e) { db.close(); throw new Stop(`${what} does not load: ${sqlCode(e)}`); }
  return db;
}
const mine = (name) => !/^(sqlite_|_cf_)/.test(name);
export const tablesOf = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name).filter(mine);
const columnsOf = (db, t) => db.prepare("SELECT name, pk FROM pragma_table_xinfo(?) WHERE hidden = 0 ORDER BY cid").all(t);
const has = (db, t) => db.prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;
const num = (db, sql, ...a) => Number(db.prepare(sql).get(...a)?.n ?? 0);

// What pair.json says about one database.
export function describe(db) {
  return {
    rows: Object.fromEntries(tablesOf(db).map((t) => [t, num(db, `SELECT COUNT(*) AS n FROM ${q(t)}`)])),
    migrations: has(db, "d1_migrations") ? db.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map((r) => r.name) : [],
  };
}
export const cursorsOf = (core) => Object.fromEntries(CURSORS.map((k) => [k, core.prepare("SELECT value FROM meta WHERE key = ?").get(k)?.value ?? null]));
export const highestOf = (mirror) => num(mirror, "SELECT COALESCE(MAX(id), 0) AS n FROM items");

// --- The checks ----------------------------------------------------------------------------------------------------
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Stops unless the two databases are this copy's, whole, and of one moment: nothing in the core points past its mirror.
export function checkDatabases({ core, mirror }, copy) {
  for (const [kind, db] of [["core", core], ["mirror", mirror]]) {
    if (db.prepare("PRAGMA integrity_check").all()[0]?.integrity_check !== "ok") throw new Stop(`the ${kind} file is damaged`);
    const broken = db.prepare("PRAGMA foreign_key_check").all().length;
    if (broken) throw new Stop(`the ${kind} file has ${broken} rows that point at no row`);
    const seal = has(db, "copy_identity") ? db.prepare("SELECT copy_id, kind FROM copy_identity").all() : [];
    if (seal.length !== 1) throw new Stop(`the ${kind} file carries no seal, so nobody can say whose it is`);
    if (seal[0].copy_id !== copy) throw new Stop(`the ${kind} file is ${seal[0].copy_id}'s, not ${copy}'s`);
    if (seal[0].kind !== kind) throw new Stop(`the ${kind} file holds a ${seal[0].kind} database`);
    // A numbering that is behind would give a new row an old row's number.
    const seq = has(db, "sqlite_sequence") || db.prepare("SELECT 1 AS n FROM sqlite_master WHERE name = 'sqlite_sequence'").get();
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'").all()) {
      const id = columnsOf(db, name).find((c) => c.pk)?.name;
      const top = num(db, `SELECT COALESCE(MAX(${q(id)}), 0) AS n FROM ${q(name)}`);
      if (top > (seq ? num(db, "SELECT seq AS n FROM sqlite_sequence WHERE name = ?", name) : 0)) throw new Stop(`the ${kind} file's numbering of ${name} is behind its rows`);
    }
  }
  const highest = highestOf(mirror);
  for (const [key, value] of Object.entries(cursorsOf(core))) {
    if (/^\d+$/.test(value ?? "") && Number(value) > highest) throw new Stop(`the core is newer than its mirror: ${key} is ${value}, and the mirror ends at ${highest}`);
  }
  const rows = new Map(mirror.prepare("SELECT id, source_key, url FROM items").all().map((r) => [Number(r.id), r]));
  for (const t of ["items", "aux_items"]) {
    let lost = 0, other = 0;
    for (const r of core.prepare(`SELECT nm_rowid, source_key, url FROM ${t} WHERE nm_rowid > 0`).iterate()) {
      const m = rows.get(Number(r.nm_rowid));
      if (!m) lost++; else if (m.source_key !== r.source_key || m.url !== r.url) other++;
    }
    if (lost) throw new Stop(`the core is newer than its mirror: ${lost} rows of ${t} are not in it`);
    if (other) throw new Stop(`the two are not of one pair: ${other} rows of ${t} are another article in the mirror`);
  }
}

const readText = (file, what) => { try { return readFileSync(file); } catch { throw new Stop(`${what} is missing`); } };
// Reads a pair's folder and checks all of it. -> { info, core, mirror }: pair.json and the two databases, open in memory.
export function openPair(dir, copy) {
  if (!existsSync(join(dir, "pair.json"))) throw new Stop("no pair.json: this folder is no finished backup");
  let info;
  try { info = JSON.parse(readFileSync(join(dir, "pair.json"), "utf8")); } catch { throw new Stop("pair.json is not valid JSON"); }
  if (info?.v !== 1 || !PAIR_RE.test(info.pair ?? "") || KINDS.some((k) => typeof info[k]?.sha256 !== "string" || typeof info[k]?.rows !== "object")) throw new Stop("pair.json is not a pair's");
  if (info.copy !== copy) throw new Stop(`this is a backup of ${info.copy}, not of ${copy}`);
  const dbs = {};
  for (const kind of KINDS) {
    if (info[kind].pair !== info.pair) throw new Stop(`pair.json names two pairs: its ${kind} is of another one`);
    const bytes = readText(join(dir, fileName(kind, info.pair)), `the ${kind} file of pair ${info.pair}`);
    if (sha256(bytes) !== info[kind].sha256) throw new Stop(`the ${kind} file is not the one that was saved with this pair`);
    dbs[kind] = loadDump(bytes.toString("utf8"), `the ${kind} file`);
  }
  for (const kind of KINDS) {
    const now = describe(dbs[kind]);
    if (!same(now, { rows: info[kind].rows, migrations: info[kind].migrations })) throw new Stop(`the ${kind} file does not hold the rows or migrations that pair.json lists`);
  }
  checkDatabases(dbs, copy);
  if (!same(cursorsOf(dbs.core), info.cursors) || highestOf(dbs.mirror) !== info.mirror_highest) throw new Stop("the cursors are not those that pair.json lists");
  return { info, ...dbs };
}

// A hash of every row of every table, in the order of its values: two databases with the same rows give the same.
export function contentHash(db, { skip = [] } = {}) {
  const h = createHash("sha256");
  for (const t of tablesOf(db).filter((n) => !skip.includes(n))) {
    const cols = columnsOf(db, t).map((c) => q(c.name));
    const s = db.prepare(`SELECT ${cols.map((c, i) => `typeof(${c}) AS t${i}, ${c} AS v${i}`).join(", ")} FROM ${q(t)} ORDER BY ${cols.join(", ")}`);
    s.setReadBigInts(true);
    h.update(`\0table ${t}\0`);
    for (const r of s.iterate()) h.update(JSON.stringify(Object.values(r), (_, v) => (typeof v === "bigint" ? `${v}n` : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v)));
  }
  return h.digest("hex");
}
export const schemaOf = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name").all().filter((o) => mine(o.name)).map((o) => ({ ...o }));

// --- The load file ----------------------------------------------------------------------------------------------------
// D1 takes at most 100,000 bytes in one statement. A longer text goes into a table of pieces first, and its row takes it
// from there whole, so a column's own CHECK never sees half of it.
export const STATEMENT_MAX = 90_000;
const PIECE = 20_000;      // characters: at most 60,000 bytes, or 40,000 when every one is a quote
const PIECES = "load_pieces";
const bytes = (s) => Buffer.byteLength(s);
const text = (s) => (s.includes("\0") ? `CAST(X'${Buffer.from(s).toString("hex")}' AS TEXT)` : `'${s.replaceAll("'", "''")}'`);
function literal(v) {
  if (v === null) return "NULL";
  if (typeof v === "bigint") return String(v);
  if (typeof v === "number") return !Number.isFinite(v) ? (v > 0 ? "9e999" : "-9e999") : Number.isInteger(v) && !/e/.test(String(v)) ? `${v}.0` : String(v);
  return typeof v === "string" ? text(v) : `X'${Buffer.from(v).toString("hex")}'`;
}
function* piecesOf(s, size = PIECE) {
  for (let at = 0; at < s.length;) {
    let end = Math.min(at + size, s.length);
    if (end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1])) end--; // never half a character
    yield s.slice(at, end);
    at = end;
  }
}

// Tables with their parents first, from their own REFERENCES.
export function parentsFirst(tables) {
  const left = new Map(tables.map((t) => [t.name, new Set([...String(t.sql).matchAll(/\bREFERENCES\s+["`[]?(\w+)/gi)].map((m) => m[1]).filter((p) => p !== t.name))]));
  const out = [];
  while (left.size) {
    const next = [...left].filter(([, ps]) => ![...ps].some((p) => left.has(p))).map(([n]) => n).sort();
    if (!next.length) throw new Stop("tables point at each other in a circle");
    for (const n of next) { left.delete(n); out.push(n); }
  }
  return out;
}

// Every statement that turns the database that is there now into db, in order. there: its objects now, { type, name, sql }.
//   1. every trigger, index, view and table that is there is dropped, children before parents. A drop fires no trigger.
//      In the core, meta stays and only loses its rows, all but the copy's leases, so there is no moment at which a tick
//      could take news in while the rest is loaded. Where meta is missing or has another shape it is made anew first;
//   2. each table is made and filled;
//   3. the numbering, then indexes and triggers, so no seal stands in the way of a row.
// leases: { key: until }, the rows that meta starts with. Its own old leases, heartbeats and push_seen_at are left out:
// a copy without push_seen_at starts its phone alerts from now, so an article taken in again alerts nobody twice.
const leftOut = (key) => LEASES.includes(key) || key === "push_seen_at" || key.startsWith("ops_");
export function* loadStatements(db, { there, leases = null }) {
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all().filter((t) => mine(t.name));
  const sqlOf = new Map(tables.map((t) => [t.name, t.sql]));
  const now = there.filter((o) => mine(o.name));
  yield "PRAGMA defer_foreign_keys = TRUE;";
  for (const type of ["trigger", "view", "index"]) for (const o of now) if (o.type === type && o.sql) yield `DROP ${type.toUpperCase()} IF EXISTS ${q(o.name)};`;
  const order = parentsFirst(tables);
  if (leases) {
    if (now.find((o) => o.type === "table" && o.name === "meta")?.sql !== sqlOf.get("meta")) {
      yield `DROP TABLE IF EXISTS "meta";`;
      yield `${sqlOf.get("meta")};`;
    }
    const keys = Object.keys(leases);
    yield `INSERT INTO "meta" ("key", "value") VALUES ${keys.map((k) => `(${text(k)}, ${text(leases[k])})`).join(", ")} ON CONFLICT ("key") DO UPDATE SET "value" = excluded."value";`;
    yield `DELETE FROM "meta" WHERE "key" NOT IN (${keys.map(text).join(", ")});`;
  }
  for (const name of parentsFirst(now.filter((o) => o.type === "table")).reverse()) if (!(leases && name === "meta")) yield `DROP TABLE IF EXISTS ${q(name)};`;
  yield `CREATE TABLE "${PIECES}" (k INTEGER, n INTEGER, piece TEXT, PRIMARY KEY (k, n));`;
  let k = 0;
  for (const t of leases ? ["meta", ...order.filter((n) => n !== "meta")] : order) {
    const isMeta = Boolean(leases) && t === "meta";
    if (!isMeta) yield `${sqlOf.get(t)};`;
    const cols = columnsOf(db, t).map((c) => c.name);
    const into = `INSERT INTO ${q(t)} (${cols.map(q).join(", ")}) VALUES (`;
    // A running copy may write a row of meta meanwhile (a heartbeat): the saved value wins.
    const end = isMeta ? `) ON CONFLICT ("key") DO UPDATE SET "value" = excluded."value";` : ");";
    const rows = db.prepare(`SELECT ${cols.map(q).join(", ")} FROM ${q(t)}`);
    rows.setReadBigInts(true);
    for (const r of rows.iterate()) {
      const values = cols.map((c) => r[c]);
      if (isMeta && leftOut(String(r.key))) continue;
      let parts = values.map(literal);
      for (const most of [PIECE, 2_000, 200]) {
        if (bytes(into) + bytes(parts.join(", ")) + bytes(end) <= STATEMENT_MAX) break;
        for (let i = 0; i < values.length; i++) {
          if (typeof values[i] !== "string" || values[i].length <= most || parts[i].startsWith("(SELECT")) continue;
          k++;
          let n = 0;
          for (const p of piecesOf(values[i])) yield `INSERT INTO "${PIECES}" VALUES (${k}, ${++n}, ${text(p)});`;
          parts[i] = `(SELECT group_concat(piece, '') FROM (SELECT piece FROM "${PIECES}" WHERE k = ${k} ORDER BY n))`;
        }
      }
      const sql = `${into}${parts.join(", ")}${end}`;
      if (bytes(sql) > STATEMENT_MAX) throw new Stop(`a row of ${t} does not fit in one statement`);
      yield sql;
    }
  }
  yield `DROP TABLE "${PIECES}";`;
  if (db.prepare("SELECT 1 AS n FROM sqlite_master WHERE name = 'sqlite_sequence'").get()) {
    yield "DELETE FROM sqlite_sequence;";
    for (const s of db.prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name").all()) yield `INSERT INTO sqlite_sequence (name, seq) VALUES (${text(s.name)}, ${s.seq});`;
  }
  for (const type of ["index", "view", "trigger"]) for (const o of db.prepare("SELECT sql, name FROM sqlite_master WHERE type = ? AND sql IS NOT NULL ORDER BY rowid").all(type)) if (mine(o.name)) yield `${o.sql};`;
}

// Writes the load file and proves it: run on a database with the objects that are there now, under D1's statement limit,
// it must give the same rows, numbering and schema as db. -> how many statements.
export function writeLoad(file, db, opts) {
  const trial = new DatabaseSync(":memory:", { limits: { sqlLength: 100_000 } });
  const fd = openSync(file, "w", 0o600);
  let n = 0;
  try {
    const now = opts.there.filter((o) => mine(o.name) && o.sql), tables = new Map(now.filter((o) => o.type === "table").map((o) => [o.name, o.sql]));
    for (const sql of [...parentsFirst(now.filter((o) => o.type === "table")).map((t) => tables.get(t)), ...["index", "view", "trigger"].flatMap((type) => now.filter((o) => o.type === type).map((o) => o.sql))]) trial.exec(sql);
    for (const sql of loadStatements(db, opts)) { writeSync(fd, `${sql}\n`); trial.exec(sql); n++; }
    const skip = opts.leases ? ["meta"] : [];
    if (contentHash(trial, { skip }) !== contentHash(db, { skip }) || !same(schemaOf(trial), schemaOf(db)) || !same(sequence(trial), sequence(db))) throw new Stop("the load file does not give the same database");
  } catch (e) {
    throw e instanceof Stop ? e : new Stop(`the load file does not load: ${sqlCode(e)}`);
  } finally { closeSync(fd); trial.close(); }
  return n;
}
const sequence = (db) => (db.prepare("SELECT 1 AS n FROM sqlite_master WHERE name = 'sqlite_sequence'").get() ? db.prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name").all().map((r) => ({ ...r })) : []);
