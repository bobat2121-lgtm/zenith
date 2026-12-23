// Migration 0061 (the Ask tab's tables and the place of an added Auxiliary row) and what ask.js may write.
//   SC-1  additive: every table and column there before is there after, unchanged, and rows stored before keep their values
//   SC-2  the CHECKs, the seal on ask_events, and the index of open requests
//   SC-3  0062 (sending an article): additive too; an older request reads as before, and each tick read uses its index
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, FakeD1, zenithDb } from "./helpers/worker-env.js";

hookJsonImports();
const DIR = new URL("../worker/migrations/", import.meta.url);
const FILE = "0061_ask.sql";
const SQL = readFileSync(new URL(FILE, DIR), "utf8");
const before = (file) => {
  const d = new FakeD1();
  for (const f of readdirSync(DIR).filter((f) => f.endsWith(".sql") && f < file).sort()) d.exec(readFileSync(new URL(f, DIR), "utf8"));
  return d;
};
const objects = (d) => d.rows("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").map((r) => ({ ...r }));
const columns = (d, t) => d.rows(`SELECT name, type, "notnull" AS nn, dflt_value FROM pragma_table_info('${t}')`).map((r) => ({ ...r }));

test("SC-1: 0061 only adds: two tables, their seal, four indexes and one nullable column; stored rows keep their values", () => {
  const d = before(FILE);
  const was = objects(d), cols = columns(d, "aux_items");
  d.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at)
    VALUES (9, 'syn', 'synent', 'Synent', 'private', 'https://example.com/a', 'Synthetic', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')`).run();
  const row = { ...d.rows("SELECT * FROM aux_items")[0] };
  d.exec(SQL);
  const now = objects(d);
  assert.deepEqual(now.filter((x) => !was.some((y) => y.name === x.name)).map((x) => `${x.type} ${x.name}`),
    ["index ask_events_request", "index ask_requests_open", "index ask_requests_url", "index aux_items_order", "table ask_events", "table ask_requests", "trigger ask_events_no_delete", "trigger ask_events_no_update"]);
  for (const x of was.filter((y) => y.name !== "aux_items")) assert.deepEqual(now.find((y) => y.name === x.name), x, x.name);
  assert.deepEqual(columns(d, "aux_items"), [...cols, { name: "order_rowid", type: "INTEGER", nn: 0, dflt_value: null }]);
  assert.deepEqual({ ...d.rows("SELECT * FROM aux_items")[0] }, { ...row, order_rowid: null });
  assert.doesNotMatch(SQL.replace(/--[^\n]*/g, ""), /\b(DROP|REPLACE|DELETE FROM|UPDATE aux_items|RENAME)\b/i);
});

test("SC-2: the CHECKs refuse unknown words, ask_events rows are permanent, the open-requests read uses its index", () => {
  const d = zenithDb();
  const ins = (over = {}) => {
    const r = { kind: "find", input: "x", want_score: null, state: "answered", outcome: "graded", pipeline: "coverage", ...over };
    return d.db.prepare("INSERT INTO ask_requests (kind, input, want_score, state, outcome, pipeline, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'a', 'a')")
      .run(r.kind, r.input, r.want_score, r.state, r.outcome, r.pipeline);
  };
  ins();
  assert.equal(d.rows("SELECT universe_id FROM ask_requests")[0].universe_id, "u1");
  for (const bad of [{ kind: "other" }, { state: "open" }, { outcome: "lost" }, { pipeline: "both" }, { want_score: 101 }, { want_score: -1 }, { input: null }]) {
    assert.throws(() => ins(bad), /constraint/i, JSON.stringify(bad));
  }
  ins({ kind: "question", state: "queued", outcome: null, pipeline: null });
  d.db.prepare("INSERT INTO ask_events (request_id, at, actor, event) VALUES (1, 'a', 'analyst', 'asked')").run();
  for (const sql of ["UPDATE ask_events SET event = 'x'", "DELETE FROM ask_events"]) assert.throws(() => d.db.prepare(sql).run(), /permanent/);
  const plan = d.rows("EXPLAIN QUERY PLAN SELECT id FROM ask_requests WHERE state = 'queued' AND item_id IS NOT NULL").map((r) => r.detail).join("\n");
  assert.match(plan, /INDEX ask_requests_open/);
});

test("SC-3: 0062 only adds: eleven columns, eight indexes and four tables; a stored request keeps its values", () => {
  const file = "0062_add_news.sql", sql = readFileSync(new URL(file, DIR), "utf8"), d = before(file);
  d.db.prepare("INSERT INTO ask_requests (kind, input, want_score, state, outcome, created_at, updated_at) VALUES ('miss', 'x', 80, 'done', 'added', 'a', 'a')").run();
  const was = objects(d), cols = columns(d, "ask_requests"), row = { ...d.rows("SELECT * FROM ask_requests")[0] };
  d.exec(sql);
  const now = objects(d);
  assert.deepEqual(now.filter((x) => !was.some((y) => y.name === x.name)).map((x) => `${x.type} ${x.name}`),
    ["index ask_events_not_same", "index ask_extend_state", "index ask_requests_item", "index ask_requests_loose", "index ask_requests_reading", "index ask_requests_send", "index ask_requests_unfiled", "index kept_rules_request",
      "table ask_extend", "table ask_texts", "table kept_rules", "table rule_reads"]);
  for (const x of was.filter((y) => y.name !== "ask_requests")) assert.deepEqual(now.find((y) => y.name === x.name), x, x.name);
  const added = columns(d, "ask_requests").slice(cols.length);
  assert.deepEqual(columns(d, "ask_requests").slice(0, cols.length), cols);
  assert.deepEqual(added.map((c) => c.name), ["grade_why", "keep_finding", "words_read", "text_origin", "send_key", "read_state", "read_tries", "filed_at", "label_id", "cancelled_at", "brought_json"]);
  assert.deepEqual({ ...d.rows("SELECT * FROM ask_requests")[0] }, { ...row, ...Object.fromEntries(added.map((c) => [c.name, null])), keep_finding: 0, read_tries: 0 });
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ""), /\b(DROP|REPLACE|DELETE FROM|UPDATE|RENAME)\b/i);
  // One form once, however often a request without a form was asked.
  const send = (key) => d.db.prepare("INSERT INTO ask_requests (kind, input, state, send_key, created_at, updated_at) VALUES ('find', 'x', 'answered', ?, 'a', 'a')").run(key);
  send(null); send(null); send("k1");
  assert.throws(() => send("k1"), /UNIQUE/);
  for (const [col, v] of [["read_state", "open"], ["text_origin", "photo"], ["keep_finding", 2]]) assert.throws(() => d.db.prepare(`UPDATE ask_requests SET ${col} = ?`).run(v), /constraint/i, col);
  const plan = (q) => d.rows(`EXPLAIN QUERY PLAN ${q}`).map((r) => r.detail).join("\n");
  assert.match(plan("SELECT id FROM ask_requests WHERE read_state = 'reading' AND updated_at <= 'a'"), /INDEX ask_requests_reading/);
  assert.match(plan("SELECT id FROM ask_requests WHERE read_state = 'ok' AND item_id IS NULL AND cancelled_at IS NULL"), /INDEX ask_requests_loose/);
  assert.match(plan("SELECT id FROM ask_requests WHERE pipeline = 'aux' AND item_id = 3"), /INDEX ask_requests_item/);
  assert.match(plan("SELECT detail_json FROM ask_events e WHERE e.event = 'not_same'"), /INDEX ask_events_not_same/);
  assert.match(plan("SELECT id FROM ask_requests WHERE want_score IS NOT NULL AND label_id IS NULL AND cancelled_at IS NULL"), /INDEX ask_requests_unfiled/);
});
