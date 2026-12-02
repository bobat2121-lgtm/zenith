// Earnings summaries: migration 0046 (new tables only) and the EARNINGS switch (off by default).
// Synthetic rows only (test/helpers/earnings-fixtures.js: TST, TS2, syn_aux, Testco, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { zenithDb } from "./helpers/worker-env.js";
import { D1_LIMITS } from "./helpers/d1-limits.js";
import { EARNINGS_TABLES, EARNINGS_SEALED, EARNINGS_INDEXES, EARNINGS_TRIGGERS, insertRow, rows, seedEarnings, sha256 } from "./helpers/earnings-fixtures.js";
import { EARNINGS_MODES, earningsMode, earningsOn, summarizeOn } from "../worker/src/earnings-mode.js";

const MIGRATION = "0046_earnings.sql";
const DIR = new URL("../worker/migrations/", import.meta.url);
const SQL = readFileSync(new URL(MIGRATION, DIR), "utf8");
const CODE = SQL.replace(/--[^\n]*/g, "");
const files = () => readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const names = (db, type) => db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type).map((r) => r.name);
function dbFrom(list) {
  const db = new DatabaseSync(":memory:");
  for (const f of list) db.exec(readFileSync(new URL(f, DIR), "utf8"));
  return db;
}
// A fresh migrated test database with one TST watch, one event and one release text (ids 1).
function base() {
  const d = zenithDb();
  insertRow(d, "earnings_watch", rows.watch());
  insertRow(d, "earnings_events", rows.event());
  insertRow(d, "earnings_texts", rows.text());
  return d;
}
const plain = (list) => list.map((r) => ({ ...r }));
const rejects = (fn, re, msg) => assert.throws(fn, re, msg);
const CHECK = /CHECK constraint failed/;

test("ES-0: 0046 is additive: CREATE ... IF NOT EXISTS only, no ALTER, DROP, INSERT or change to an existing object", () => {
  assert.ok(files().includes(MIGRATION));
  assert.doesNotMatch(CODE, /\b(ALTER|DROP|INSERT|REPLACE|RENAME)\b/i);
  const creates = CODE.match(/\bCREATE\s+(TABLE|INDEX|TRIGGER)\b[^\n]*/gi);
  assert.equal(creates.length, EARNINGS_TABLES.length + EARNINGS_INDEXES.length + EARNINGS_TRIGGERS.length);
  for (const c of creates) assert.match(c, /\bIF NOT EXISTS\b/, c);
  // Only UPDATE / DELETE words are the trigger events.
  for (const m of CODE.match(/\b(UPDATE|DELETE)\b[^\n]*/g)) assert.match(m, /^(UPDATE|DELETE) ON earnings_\w+$/, m);
  const before = files().filter((f) => f < MIGRATION);
  const a = dbFrom(before), b = dbFrom([...before, MIGRATION]);
  const all = (db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name NOT LIKE 'earnings%' ORDER BY type, name").all();
  assert.deepEqual(all(b), all(a), "nothing that existed changes");
  // Applying it twice is a no-op.
  b.exec(SQL);
  assert.deepEqual(names(b, "table").filter((n) => n.startsWith("earnings")), [...EARNINGS_TABLES].sort());
});

test("ES-1: every earnings table, index and trigger exists after zenithDb(), and the tables start empty", () => {
  const db = zenithDb().db;
  assert.deepEqual(names(db, "table").filter((n) => n.startsWith("earnings")), [...EARNINGS_TABLES].sort());
  assert.deepEqual(names(db, "index").filter((n) => n.startsWith("earnings")), [...EARNINGS_INDEXES].sort());
  assert.deepEqual(names(db, "trigger").filter((n) => n.startsWith("earnings")), [...EARNINGS_TRIGGERS].sort());
  for (const t of EARNINGS_TABLES) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
  for (const t of EARNINGS_TABLES) assert.ok(db.prepare(`PRAGMA table_info(${t})`).all().length <= D1_LIMITS.column, t);
});

test("ES-1b: the synthetic fixture set seeds every earnings table", () => {
  const d = zenithDb();
  const ids = seedEarnings(d);
  for (const t of EARNINGS_TABLES) assert.ok(d.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n > 0, t);
  assert.deepEqual(plain(d.rows("SELECT subject, pipeline, ir_hosts_json FROM earnings_watch ORDER BY id")), [
    { subject: "TST", pipeline: "coverage", ir_hosts_json: '["testco.example.com"]' },
    { subject: "TS2", pipeline: "coverage", ir_hosts_json: "[]" },
    { subject: "syn_aux", pipeline: "aux", ir_hosts_json: "[]" },
  ]);
  assert.equal(d.rows("SELECT event_id FROM earnings_summaries")[0].event_id, ids.evTst);
});

test("ES-2: each sealed table refuses UPDATE and DELETE", () => {
  const db = zenithDb();
  seedEarnings(db);
  const set = { earnings_event_items: "at = at", earnings_texts: "title = 'x'", earnings_claims: "lease_until = at",
    earnings_summaries: "words = words + 1", earnings_actions: "note = 'x'" };
  let n = 0;
  for (const t of EARNINGS_SEALED) {
    const before = db.rows(`SELECT * FROM ${t} ORDER BY id`);
    assert.ok(before.length > 0, t);
    rejects(() => db.db.prepare(`UPDATE ${t} SET ${set[t]}`).run(), new RegExp(`${t} is append-only`), `${t} UPDATE`);
    rejects(() => db.db.prepare(`DELETE FROM ${t}`).run(), new RegExp(`${t} is append-only`), `${t} DELETE`);
    assert.deepEqual(db.rows(`SELECT * FROM ${t} ORDER BY id`), before, t);
    n += 2;
  }
  assert.equal(n, 10);
});

test("ES-3: earnings_watch refuses DELETE and allows UPDATE (rows are disabled, never deleted)", () => {
  const d = base();
  rejects(() => d.db.prepare("DELETE FROM earnings_watch WHERE id = 1").run(), /earnings_watch rows are disabled, never deleted/);
  d.db.prepare("UPDATE earnings_watch SET enabled = 0, ir_hosts_json = '[]', updated_at = ? WHERE id = 1").run("2026-03-19T00:00:00.000Z");
  assert.deepEqual(plain(d.rows("SELECT enabled, ir_hosts_json FROM earnings_watch")), [{ enabled: 0, ir_hosts_json: "[]" }]);
  // The mutable tables take UPDATE and DELETE.
  const s = zenithDb();
  seedEarnings(s);
  for (const t of ["earnings_state", "earnings_candidates", "earnings_events", "earnings_fires", "earnings_hosts"]) {
    s.db.prepare(`DELETE FROM ${t}`).run();
    assert.equal(s.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0, t);
  }
});

test("ES-4: CHECK constraints refuse bad rows; ir_hosts_json omitted defaults to []", () => {
  const d = base();
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", pipeline: "other" })), CHECK, "bad pipeline");
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", cik: "000000000A" })), CHECK, "cik with a letter");
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", cik: "1" })), CHECK, "cik not 10 digits");
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", transcript_source: "elsewhere:ts2" })), CHECK, "transcript_source not stockanalysis:");
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", ir_hosts_json: '{"host":"testco.example.com"}' })), CHECK, "ir_hosts an object");
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", ir_hosts_json: "testco.example.com" })), CHECK, "ir_hosts not JSON");
  const nine = JSON.stringify(Array.from({ length: 9 }, (_, k) => `h${k}.example.com`));
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", ir_hosts_json: nine })), CHECK, "9 ir_hosts entries");
  const eight = JSON.stringify(Array.from({ length: 8 }, (_, k) => `h${k}.example.com`));
  insertRow(d, "earnings_watch", rows.watch({ subject: "TS3", ir_hosts_json: eight }));
  rejects(() => insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", source_keys_json: "{}" })), CHECK, "source_keys an object");
  insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", ir_hosts_json: undefined, aliases_json: undefined }));
  assert.deepEqual(plain(d.rows("SELECT ir_hosts_json, aliases_json, transcript_status, enabled FROM earnings_watch WHERE subject = 'TS2'")),
    [{ ir_hosts_json: "[]", aliases_json: "[]", transcript_status: "unchecked", enabled: 1 }]);

  const body = "Testco reported a synthetic quarter.";
  rejects(() => insertRow(d, "earnings_texts", rows.text({ body, bytes: Buffer.byteLength(body) + 1 })), CHECK, "bytes not the body length");
  rejects(() => insertRow(d, "earnings_texts", rows.text({ body, chars: 250_001 })), CHECK, "chars 250,001");
  rejects(() => insertRow(d, "earnings_texts", rows.text({ body, kind: "slides" })), CHECK, "bad kind");
  rejects(() => insertRow(d, "earnings_texts", rows.text({ body, sha256: "abc" })), CHECK, "short sha");
  rejects(() => insertRow(d, "earnings_events", rows.event({ period_key: "FY2026Q4", state: "done" })), CHECK, "bad event state");
  rejects(() => insertRow(d, "earnings_candidates", rows.candidate({ form: "S-1" })), CHECK, "bad form");
  rejects(() => insertRow(d, "earnings_fires", rows.fire({ attempt: 3 })), CHECK, "third attempt");
  rejects(() => insertRow(d, "earnings_claims", rows.claim({ claim_id: "short" })), CHECK, "claim id length");
  rejects(() => insertRow(d, "earnings_summaries", rows.summary({ card_json: "{" })), CHECK, "card not JSON");
  rejects(() => insertRow(d, "earnings_actions", rows.action({ action: "delete" })), CHECK, "bad action");
  rejects(() => insertRow(d, "earnings_state", { key: "", value: "x" }), CHECK, "empty state key");
  rejects(() => insertRow(d, "earnings_hosts", rows.host({ host: "ab" })), CHECK, "short host");
});

test("ES-5: a 250,000-character body binds and inserts under the D1 limits (SQL well under 100 KB)", () => {
  const d = base();
  const body = "Testco synthetic sentence about widgets. ".repeat(6_200).slice(0, 250_000);
  assert.equal(body.length, 250_000);
  const row = rows.text({ body, sha256: sha256(body), url: "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/ex992.htm", kind: "remarks" });
  const keys = Object.keys(row);
  const sql = `INSERT INTO earnings_texts (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`;
  assert.ok(Buffer.byteLength(sql) < D1_LIMITS.sqlLength && keys.length <= D1_LIMITS.variableNumber);
  const out = d.db.prepare(sql).run(...keys.map((k) => row[k]));
  assert.equal(d.rows("SELECT chars, bytes, length(body) AS n FROM earnings_texts WHERE id = ?", Number(out.lastInsertRowid))[0].n, 250_000);
  // UNIQUE (event_id, kind, sha256): the same text twice is refused.
  rejects(() => d.db.prepare(sql).run(...keys.map((k) => row[k])), /UNIQUE constraint failed/);
});

test("ES-6: earnings_summaries UNIQUE (event_id, version) and UNIQUE (claim_id)", () => {
  const d = base();
  insertRow(d, "earnings_summaries", rows.summary());
  rejects(() => insertRow(d, "earnings_summaries", rows.summary({ claim_id: "00000000-0000-4000-8000-0000000000c9" })),
    /UNIQUE constraint failed: earnings_summaries\.event_id, earnings_summaries\.version/, "same event and version");
  rejects(() => insertRow(d, "earnings_summaries", rows.summary({ version: 2 })), /UNIQUE constraint failed: earnings_summaries\.claim_id/, "same claim");
  insertRow(d, "earnings_summaries", rows.summary({ version: 2, stage: "full", claim_id: "00000000-0000-4000-8000-0000000000c9" }));
  assert.deepEqual(plain(d.rows("SELECT version, stage FROM earnings_summaries ORDER BY version")), [{ version: 1, stage: "first_take" }, { version: 2, stage: "full" }]);
});

test("EM-1: earningsMode is off unless EARNINGS is detect or summarize (trimmed, any case)", () => {
  assert.deepEqual(EARNINGS_MODES, ["off", "detect", "summarize"]);
  assert.ok(Object.isFrozen(EARNINGS_MODES));
  const cases = [[{}, "off"], [{ EARNINGS: "" }, "off"], [{ EARNINGS: "OFF" }, "off"], [{ EARNINGS: "on" }, "off"], [{ EARNINGS: "yes" }, "off"],
    [{ EARNINGS: " Detect " }, "detect"], [{ EARNINGS: "SUMMARIZE" }, "summarize"]];
  for (const [env, want] of cases) assert.equal(earningsMode(env), want, JSON.stringify(env));
  for (const env of [undefined, null, { EARNINGS: null }, { EARNINGS: 1 }, { EARNINGS: "summarise" }]) assert.equal(earningsMode(env), "off", JSON.stringify(env));
  assert.equal(earningsOn({}), false);
  assert.equal(earningsOn({ EARNINGS: "detect" }), true);
  assert.equal(summarizeOn({ EARNINGS: "detect" }), false);
  assert.equal(summarizeOn({ EARNINGS: " summarize" }), true);
  assert.equal(earningsOn({ EARNINGS: "summarize" }), true);
});
