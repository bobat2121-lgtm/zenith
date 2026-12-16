// Migration 0061 (the Ask tab's tables and the place of an added Auxiliary row) and what ask.js may write.
//   SC-1  additive: every table and column there before is there after, unchanged, and rows stored before keep their values
//   SC-2  the CHECKs, the seal on ask_events, and the index of open requests
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, FakeD1, zenithDb } from "./helpers/worker-env.js";

hookJsonImports();
const DIR = new URL("../worker/migrations/", import.meta.url);
const FILE = "0061_ask.sql";
const SQL = readFileSync(new URL(FILE, DIR), "utf8");
const before0061 = () => {
  const d = new FakeD1();
  for (const f of readdirSync(DIR).filter((f) => f.endsWith(".sql") && f < FILE).sort()) d.exec(readFileSync(new URL(f, DIR), "utf8"));
  return d;
};
const objects = (d) => d.rows("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").map((r) => ({ ...r }));
const columns = (d, t) => d.rows(`SELECT name, type, "notnull" AS nn, dflt_value FROM pragma_table_info('${t}')`).map((r) => ({ ...r }));

test("SC-1: 0061 only adds: two tables, their seal, four indexes and one nullable column; stored rows keep their values", () => {
  const d = before0061();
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
