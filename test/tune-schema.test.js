// Migration 0027: owner-grade columns. Four nullable columns (owner_score and undo_of on feedback and
// aux_feedback) and one index (aux_feedback_time); no table, no row. Tests TS-1 to TS-7.
// Schema and local query plans only. Synthetic rows only: ticker TST, syn_* keys, example.com URLs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1, zenithDb } from "./helpers/worker-env.js";

const MIGRATION = "0027_owner_grades.sql";
const DIR = new URL("../worker/migrations/", import.meta.url);
const SQL = readFileSync(new URL(MIGRATION, DIR), "utf8");
const CODE = SQL.replace(/--[^\n]*/g, "");   // statements without comments
const AT = "2026-01-06T12:00:00.000Z";

// The four ALTER lines, byte for byte the text test/gl-lift.test.js (LF-15) and test/item-record.test.js apply.
const ALTERS = [
  "ALTER TABLE feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100);",
  "ALTER TABLE feedback ADD COLUMN undo_of INTEGER;",
  "ALTER TABLE aux_feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100);",
  "ALTER TABLE aux_feedback ADD COLUMN undo_of INTEGER;",
];
const INDEX_LINE = "CREATE INDEX IF NOT EXISTS aux_feedback_time ON aux_feedback(created_at);";
const GONE = ["tune_actions", "tune_actions_live", "tune_offsets", "tune_meta", "tune_history", "replay_inputs"];
const SEAL = {
  feedback_no_update: "feedback is append-only",
  feedback_no_delete: "feedback is append-only",
  aux_feedback_no_update: "aux_feedback is append-only",
  aux_feedback_no_delete: "aux_feedback is append-only",
};

const files = () => readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const text = (f) => readFileSync(new URL(f, DIR), "utf8");
const info = (d1, t) => d1.rows(`PRAGMA table_info(${t})`).map((r) => ({ ...r }));
const cols = (d1, t) => info(d1, t).map((r) => r.name);
const names = (d1) => new Set(d1.rows("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").map((r) => r.name));
const master = (d1) => d1.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name, type")
  .map((r) => ({ type: r.type, name: r.name, tbl_name: r.tbl_name, sql: r.sql == null ? null : r.sql.replace(/\s+/g, " ").trim() }));
const row = (d1, t) => d1.rows(`SELECT * FROM ${t} WHERE id = 1`).map((r) => ({ ...r }))[0];

// The live order, a copy of the rule in test/ledger-seal.test.js (LS-10), not an import: the 24 files
// applied before the seal, then every file numbered 0030 and up, then the rest in name order.
const FROZEN = [
  "0001_init.sql", "0002_grade_contract_v3.sql", "0003_retries_idempotency.sql", "0004_counterparty.sql",
  "0005_labels_excerpts.sql", "0006_delivery.sql", "0007_feed_text_pdf.sql", "0008_aux.sql",
  "0009_aux_coverage_subject.sql", "0010_headlines.sql", "0011_tuning.sql", "0012_expansion.sql",
  "0013_expansion_about.sql", "0014_bill_lines.sql", "0015_recall.sql", "0016_gate_budget.sql",
  "0017_universe_audit.sql", "0018_golden_replay.sql", "0019_story_dedup.sql", "0020_text.sql",
  "0021_portal.sql", "0022_brief_days.sql", "0023_company_indexes.sql", "0024_push.sql",
];
function liveOrder(list) {
  const sorted = [...list].sort();
  const frozen = sorted.filter((f) => FROZEN.includes(f));
  const rest = sorted.filter((f) => !FROZEN.includes(f));
  return [...frozen, ...rest.filter((f) => Number(f.slice(0, 4)) >= 30), ...rest.filter((f) => !(Number(f.slice(0, 4)) >= 30))];
}
const SEED_AFTER = FROZEN[FROZEN.length - 1];

// One synthetic row in feedback and in aux_feedback, with their parent items and aux_items rows.
function seed(d1) {
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  run(`INSERT INTO items (id, nm_rowid, ticker, source_key, url, title, ingested_at, nm_first_seen, state)
       VALUES (1, 1, 'TST', 'syn_src', 'https://example.com/syn-1', 'Synthetic item 1', ?, ?, 'pending')`, AT, AT);
  run(`INSERT INTO aux_items (id, nm_rowid, entity_key, entity_name, status, source_key, url, title, ingested_at, nm_first_seen, state)
       VALUES (1, 2, 'syn_entity', 'Synthetic Entity', 'private', 'syn_aux_src', 'https://example.com/syn-a1', 'Synthetic aux item 1', ?, ?, 'pending')`, AT, AT);
  run("INSERT INTO feedback (id, item_id, label, ticker, created_at) VALUES (1, 1, 'medium', 'TST', ?)", AT);
  run("INSERT INTO aux_feedback (id, item_id, label, created_at) VALUES (1, 1, 'medium', ?)", AT);
}
// Apply `list` in the given order; the seed rows go in right after `seedAfter`, as live holds rows then.
function build(list, { seedAfter } = {}) {
  const d1 = new FakeD1();
  for (const f of list) {
    d1.exec(text(f));
    if (f === seedAfter) seed(d1);
  }
  return d1;
}

test("TS-1: 0027 is additive: four ADD COLUMN lines and one index, no DROP, rebuild, UPDATE, DELETE or REPLACE", () => {
  assert.ok(files().includes(MIGRATION));
  assert.doesNotMatch(SQL, /\b(DROP|REPLACE)\b/i, "not even in a comment");
  assert.doesNotMatch(CODE, /\b(UPDATE|DELETE|INSERT|RENAME|TRIGGER)\b/i, "no row change, no rebuild");
  assert.doesNotMatch(CODE, /\bCREATE\s+(TEMP\s+|TEMPORARY\s+)?TABLE\b/i, "no table is created or rebuilt");
  const statements = CODE.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(statements, [...ALTERS, INDEX_LINE], "exactly the four ALTER lines and the index");
  const before = new FakeD1();
  for (const f of files().filter((f) => f !== MIGRATION)) before.exec(text(f));
  const after = zenithDb();
  assert.deepEqual([...names(after)].filter((n) => !names(before).has(n)), ["aux_feedback_time"], "one new name");
  for (const t of ["feedback", "aux_feedback"]) {
    assert.deepEqual(cols(after, t), [...cols(before, t), "owner_score", "undo_of"], t);
    for (const c of ["owner_score", "undo_of"]) {
      const r = info(after, t).find((x) => x.name === c);
      assert.equal(r.type, "INTEGER", `${t}.${c}`);
      assert.equal(r.notnull, 0, `${t}.${c} nullable`);
      assert.equal(r.dflt_value, null, `${t}.${c} no default`);
    }
  }
});

test("TS-2: owner_score accepts NULL, 1 and 100 and refuses 0 and 101; the label CHECK still refuses probe", () => {
  const d1 = zenithDb();
  seed(d1);
  const cov = d1.db.prepare("INSERT INTO feedback (item_id, label, owner_score, created_at) VALUES (1, ?, ?, ?)");
  const aux = d1.db.prepare("INSERT INTO aux_feedback (item_id, label, owner_score, created_at) VALUES (1, ?, ?, ?)");
  for (const ins of [cov, aux]) {
    ins.run("medium", null, AT);
    ins.run("noise", 1, AT);
    ins.run("high", 100, AT);
    assert.throws(() => ins.run("noise", 0, AT), /CHECK/, "0");
    assert.throws(() => ins.run("high", 101, AT), /CHECK/, "101");
  }
  // feedback's label CHECK (0005) still holds; aux_feedback has no label CHECK (0008), so it is not asserted there.
  assert.throws(() => cov.run("probe", 50, AT), /CHECK/, "label probe");
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM feedback")[0].n, 4);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM aux_feedback")[0].n, 4);
});

test("TS-3: the full folder applies in name order, with the columns and the index", () => {
  const list = files();
  assert.ok(list.includes(MIGRATION));
  let d1;
  assert.doesNotThrow(() => { d1 = build(list, { seedAfter: SEED_AFTER }); });
  for (const t of ["feedback", "aux_feedback"]) for (const c of ["owner_score", "undo_of"]) assert.ok(cols(d1, t).includes(c), `${t}.${c}`);
  assert.deepEqual(d1.rows("PRAGMA index_info(aux_feedback_time)").map((r) => r.name), ["created_at"]);
  assert.deepEqual(master(d1), master(zenithDb()), "the seeded build has the plain build's schema");
});

test("TS-4: live order (the frozen 24, then 0030 and up, then 0026 and 0027) gives the name-order schema on seeded tables", () => {
  const list = files();
  assert.deepEqual(liveOrder(["0031_syn.sql", "0027_syn.sql", "0026_syn.sql", ...FROZEN, "0030_syn.sql"]),
    [...FROZEN, "0030_syn.sql", "0031_syn.sql", "0026_syn.sql", "0027_syn.sql"], "the order rule");
  const order = liveOrder(list);
  const late = order.slice(order.indexOf(SEED_AFTER) + 1);
  assert.ok(late.indexOf(MIGRATION) > late.indexOf("0030_grade_ledger.sql"), "0027 after the seal on live");
  assert.ok(late.indexOf(MIGRATION) > late.indexOf("0026_registry.sql"), "0027 after 0026");
  assert.ok(late.filter((f) => Number(f.slice(0, 4)) >= 30).every((f) => late.indexOf(f) < late.indexOf("0026_registry.sql")),
    "every file of 0030 and up before 0026");
  let live;
  assert.doesNotThrow(() => { live = build(order, { seedAfter: SEED_AFTER }); }, "the live-order build applies");
  const byName = build(list, { seedAfter: SEED_AFTER });
  assert.deepEqual(master(live), master(byName), "name order and live order give the same schema");
  for (const t of ["feedback", "aux_feedback"]) assert.deepEqual(info(live, t), info(byName, t), t);
});

test("TS-5: after 0027 the seal triggers hold: the seeded rows refuse UPDATE and DELETE and read owner_score NULL", () => {
  const list = files();
  for (const order of [liveOrder(list), list]) {
    const d1 = build(order, { seedAfter: SEED_AFTER });   // the rows are in before 0027 applies
    const triggers = d1.rows("SELECT name FROM sqlite_master WHERE type = 'trigger'").map((r) => r.name);
    for (const t of Object.keys(SEAL)) assert.ok(triggers.includes(t), `${t} exists`);
    const before = { feedback: row(d1, "feedback"), aux_feedback: row(d1, "aux_feedback") };
    assert.throws(() => d1.exec("UPDATE feedback SET label = 'high'"), (e) => e.message.includes(SEAL.feedback_no_update));
    assert.throws(() => d1.exec("DELETE FROM aux_feedback"), (e) => e.message.includes(SEAL.aux_feedback_no_delete));
    for (const t of ["feedback", "aux_feedback"]) {
      assert.deepEqual(row(d1, t), before[t], `${t} row unchanged`);
      assert.equal(row(d1, t).label, "medium", `${t} label`);
      assert.equal(row(d1, t).owner_score, null, `${t} owner_score`);
      assert.equal(row(d1, t).undo_of, null, `${t} undo_of`);
    }
  }
});

test("TS-6: the aux_feedback read by time uses aux_feedback_time", () => {
  const d1 = zenithDb();
  const plan = d1.rows("EXPLAIN QUERY PLAN SELECT id, item_id, label, owner_score, created_at FROM aux_feedback WHERE created_at >= ? ORDER BY created_at", AT)
    .map((r) => r.detail).join(" | ");
  assert.match(plan, /SEARCH aux_feedback USING INDEX aux_feedback_time \(created_at>\?\)/, plan);
  assert.doesNotMatch(plan, /\bSCAN\b|TEMP B-TREE/, plan);
});

test("TS-7: the dropped tuning and replay-input tables are absent", () => {
  for (const d1 of [zenithDb(), build(liveOrder(files()), { seedAfter: SEED_AFTER })]) {
    const n = names(d1);
    for (const g of GONE) assert.ok(!n.has(g), g);
  }
  for (const g of GONE) assert.doesNotMatch(SQL, new RegExp(`\\b${g}\\b`), g);
});
