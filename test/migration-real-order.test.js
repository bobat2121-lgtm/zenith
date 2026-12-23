// MR: the order live applies migration files in, built for real. Live applied the 24 frozen files, then the
// ledger, view-index, document-store, intake, triage and recall files, and the full-note file after the recall
// file. Every grounding file (the replay arm record and the files numbered after it) applies after those, by
// name, and the text-regrade file numbered just below them applies last (a synthetic stand-in while it is not in
// the directory). Tests build in name order, so this file builds the live order on tables that already hold rows
// and checks it gives name order's schema. MR-2 applies the grounding files in reverse name order, as live would
// if a later file landed before an earlier one; a file that changes a table an earlier one makes stays after it (NEEDS). When a file is applied live in another place, this list is moved
// to match the live migrations list.
// Synthetic rows only: ticker TST, syn_* keys and run ids, example.com URLs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1 } from "./helpers/worker-env.js";

const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const FROZEN = [
  "0001_init.sql", "0002_grade_contract_v3.sql", "0003_retries_idempotency.sql", "0004_counterparty.sql",
  "0005_labels_excerpts.sql", "0006_delivery.sql", "0007_feed_text_pdf.sql", "0008_aux.sql",
  "0009_aux_coverage_subject.sql", "0010_headlines.sql", "0011_tuning.sql", "0012_expansion.sql",
  "0013_expansion_about.sql", "0014_bill_lines.sql", "0015_recall.sql", "0016_gate_budget.sql",
  "0017_universe_audit.sql", "0018_golden_replay.sql", "0019_story_dedup.sql", "0020_text.sql",
  "0021_portal.sql", "0022_brief_days.sql", "0023_company_indexes.sql", "0024_push.sql",
];
// Applied after the frozen files, in this order (the full-note file after the recall file).
const APPLIED = ["0030_grade_ledger.sql", "0031_ledger_view_indexes.sql", "0034_doc_store.sql", "0035_intake_unrouted.sql",
  "0036_skip_triage.sql", "0038_recall_standing.sql", "0037_full_why.sql"];
const GROUNDING_FROM = 40; // the replay arm record's number; every file from it on is a grounding file
const NEEDS = { "0062_add_news.sql": "0061_ask.sql" }; // adds columns to a table the other makes: never applied before it
const LAST_NUM = 39; // the text-regrade file: applied last
const LAST_STAND_IN = {
  "0039_syn_last.sql": `CREATE TABLE IF NOT EXISTS syn_last_work (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS syn_last_work_item ON syn_last_work(item_id);
CREATE TRIGGER IF NOT EXISTS syn_last_work_no_update BEFORE UPDATE ON syn_last_work
BEGIN SELECT RAISE(ABORT, 'syn_last_work is append-only'); END;`,
};
const ARM_OBJECTS = ["replay_ground_arms", "replay_ground_arms_fixed", "replay_ground_arms_no_delete", "replay_ground_items",
  "replay_ground_items_replay", "replay_ground_items_no_update", "replay_ground_items_no_delete"];
const AT = "2026-01-15T00:00:00.000Z";

const num = (f) => Number(f.slice(0, 4));
const files = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const norm = (sql) => (sql == null ? null : sql.replace(/\s+/g, " ").trim());
const master = (d1) => d1.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name, type")
  .map((r) => ({ type: r.type, name: r.name, tbl_name: r.tbl_name, sql: norm(r.sql) }));
const names = (d1) => new Set(d1.rows("SELECT name FROM sqlite_master").map((r) => r.name));

// The grounding files with the later first, but a file that changes another's table right after that one.
const reversed = (grounding) => {
  const out = [...grounding].reverse().filter((f) => !NEEDS[f]);
  for (const f of grounding.filter((x) => NEEDS[x])) out.splice(out.indexOf(NEEDS[f]) + 1, 0, f);
  return out;
};

// The live list and the name-order list of the directory: frozen, applied, grounding (by name, or reversed),
// then the file numbered just below them (or its stand-in), then any other file.
function orders(all, { reverse = false } = {}) {
  const rest = all.filter((f) => !FROZEN.includes(f) && !APPLIED.includes(f));
  const grounding = rest.filter((f) => num(f) >= GROUNDING_FROM).sort();
  const lastReal = rest.filter((f) => num(f) === LAST_NUM);
  const last = lastReal.length ? lastReal : Object.keys(LAST_STAND_IN);
  const other = rest.filter((f) => !grounding.includes(f) && !last.includes(f));
  const live = [...FROZEN, ...APPLIED, ...(reverse ? reversed(grounding) : grounding), ...last, ...other];
  return { grounding, last, other, live, byName: [...live].sort() };
}

// Rows in the item, grade, label, replay and ledger tables, as live holds them when later files apply.
function seed(d1, after) {
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  if (after === FROZEN.at(-1)) {
    run(`INSERT INTO items (id, nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at)
         VALUES (1, 1, 'syn_src', 'TST', 'https://example.com/syn-mr-1', 'Synthetic item 1', ?, ?)`, AT, AT);
    run(`INSERT INTO aux_items (id, nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at)
         VALUES (1, 2, 'syn_aux_src', 'syn_entity', 'Synthetic Entity', 'private', 'https://example.com/syn-mr-a1', 'Synthetic aux item 1', ?, ?)`, AT, AT);
    run(`INSERT INTO grades (id, item_id, ticker, run_id, rubric_version, score, band, why, graded_at)
         VALUES (1, 1, 'TST', 'syn_run_1', 'r-syn', 50, 'borderline', 'synthetic why', ?)`, AT);
    run(`INSERT INTO aux_grades (id, item_id, run_id, entity, score, band, why, dup_of, graded_at)
         VALUES (1, 1, 'syn_run_1', 'Synthetic Entity', 50, 'borderline', 'synthetic why', NULL, ?)`, AT);
    run("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (1, 'high', 'TST', 1, 'Synthetic note', ?)", AT);
    run(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items)
         VALUES ('rp-syn-mr', 'r-syn', 'r-syn', 'baseline', 'full', 'done', ?, 1)`, AT);
  }
  if (after === APPLIED[0]) run("INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'input', 9, 'syn text.', ?)", "a".repeat(64), AT);
}
function build(list) {
  const d1 = new FakeD1();
  for (const f of list) { d1.exec(LAST_STAND_IN[f] ?? readFileSync(new URL(f, MIGRATIONS), "utf8")); seed(d1, f); }
  return d1;
}

function compare(opts) {
  const all = files();
  for (const f of [...FROZEN, ...APPLIED]) assert.ok(all.includes(f), `${f} exists`);
  const o = orders(all, opts);
  assert.ok(o.grounding.some((f) => /_replay_ground_arms\.sql$/.test(f)), "the replay arm record is a grounding file");
  assert.ok(o.live.indexOf("0038_recall_standing.sql") < o.live.indexOf("0037_full_why.sql"), "the full-note file after the recall file");
  assert.equal(o.live.indexOf(o.last[0]), FROZEN.length + APPLIED.length + o.grounding.length, "the text-regrade file after every grounding file");
  const byName = build(o.byName);
  let live;
  assert.doesNotThrow(() => { live = build(o.live); }, "the live-order build applies");
  assert.deepEqual(master(live), master(byName), "live order and name order give the same schema");
  const standIn = o.last.flatMap((f) => (f in LAST_STAND_IN ? ["syn_last_work", "syn_last_work_item", "syn_last_work_no_update"] : []));
  for (const d1 of [live, byName]) {
    const have = names(d1);
    for (const n of [...ARM_OBJECTS, ...standIn]) assert.ok(have.has(n), `${n} exists`);
    for (const t of ["grades", "aux_grades", "feedback", "replays", "ledger_texts"]) assert.equal(d1.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n, 1, t);
    assert.equal(d1.rows("SELECT COUNT(*) AS n FROM replay_ground_arms")[0].n, 0);
    assert.equal(d1.rows("SELECT COUNT(*) AS n FROM replay_ground_items")[0].n, 0);
  }
  return o;
}

test("MR-1: the frozen files, the applied files with the full note after the recall file, every grounding file by name, then the text-regrade file last give name order's schema", () => {
  compare();
});

test("MR-2: the same with the grounding files in reverse name order", () => {
  const o = compare({ reverse: true });
  assert.deepEqual(o.live.slice(FROZEN.length + APPLIED.length, FROZEN.length + APPLIED.length + o.grounding.length), reversed(o.grounding));
});

test("MR: the replay arm record adds exactly seven objects (two tables, one index, four triggers) and nothing else", () => {
  const all = files();
  const arm = all.find((f) => /_replay_ground_arms\.sql$/.test(f));
  const before = build(all.filter((f) => f < arm));
  const had = names(before);
  before.exec(readFileSync(new URL(arm, MIGRATIONS), "utf8"));
  const added = before.rows("SELECT type, name FROM sqlite_master").filter((r) => !had.has(r.name) && !r.name.startsWith("sqlite_"));
  assert.deepEqual(added.map((r) => r.name).sort(), [...ARM_OBJECTS].sort());
  assert.deepEqual(added.reduce((m, r) => ({ ...m, [r.type]: (m[r.type] || 0) + 1 }), {}), { table: 2, index: 1, trigger: 4 });
  const sql = readFileSync(new URL(arm, MIGRATIONS), "utf8");
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ""), /\b(ALTER|DROP|INSERT|DELETE FROM|UPDATE \w+ SET)\b/i, "additive only");
  // Applying it twice changes nothing.
  const once = master(before);
  before.exec(sql);
  assert.deepEqual(master(before), once);
});
