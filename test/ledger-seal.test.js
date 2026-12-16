// Grade ledger GL-A1: migration 0030 seals grades, labels and item rows (10 triggers) and creates the
// 9 ledger tables. Tests LS-1 to LS-8 and LS-10; LS-9 checks the later evidence seal (the six evidence
// tables and rule_manifests, evaluation redesign step 2). Plus the source and
// migration lint (LS-6). Schema only: no Worker code reads or writes the new tables yet.
// Synthetic rows only: tickers TST / TS2, syn_* keys and run ids, example.com URLs.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { FakeD1, zenithDb } from "./helpers/worker-env.js";

const ROOT = new URL("../", import.meta.url);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const FILE = "0030_grade_ledger.sql";
// The evidence seal file, found by name (its number is set when it lands).
const EVIDENCE_SEAL_FILE = readdirSync(MIGRATIONS).find((f) => /^\d{4}_ledger_evidence_seal\.sql$/.test(f));
// "Without the ledger" is every migration file except these two names (never "files numbered below N"),
// so the tests keep passing when other numbered files arrive.
const LEDGER_FILES = [FILE, EVIDENCE_SEAL_FILE];
// The 24 files applied before the seal. Frozen: the migration lint (LS-6) does not read them, and the
// live-order build (LS-10) applies them first. A new file is never added to this list.
const FROZEN = [
  "0001_init.sql", "0002_grade_contract_v3.sql", "0003_retries_idempotency.sql", "0004_counterparty.sql",
  "0005_labels_excerpts.sql", "0006_delivery.sql", "0007_feed_text_pdf.sql", "0008_aux.sql",
  "0009_aux_coverage_subject.sql", "0010_headlines.sql", "0011_tuning.sql", "0012_expansion.sql",
  "0013_expansion_about.sql", "0014_bill_lines.sql", "0015_recall.sql", "0016_gate_budget.sql",
  "0017_universe_audit.sql", "0018_golden_replay.sql", "0019_story_dedup.sql", "0020_text.sql",
  "0021_portal.sql", "0022_brief_days.sql", "0023_company_indexes.sql", "0024_push.sql",
];

// The seal: trigger name -> [table, message].
const SEAL = {
  grades_no_update: ["grades", "grades is append-only"],
  grades_no_delete: ["grades", "grades is append-only"],
  aux_grades_no_update: ["aux_grades", "aux_grades is append-only"],
  aux_grades_no_delete: ["aux_grades", "aux_grades is append-only"],
  feedback_no_update: ["feedback", "feedback is append-only"],
  feedback_no_delete: ["feedback", "feedback is append-only"],
  aux_feedback_no_update: ["aux_feedback", "aux_feedback is append-only"],
  aux_feedback_no_delete: ["aux_feedback", "aux_feedback is append-only"],
  items_no_delete: ["items", "items rows are never deleted"],
  aux_items_no_delete: ["aux_items", "aux_items rows are never deleted"],
};
const GRADE_TABLES = ["grades", "aux_grades", "feedback", "aux_feedback"];
const ITEM_TABLES = ["items", "aux_items"];
const EVIDENCE = ["ledger_texts", "claim_inputs", "grade_stamps", "grade_events", "grade_submissions", "grader_reads"];
const TABLES = [...EVIDENCE, "rule_manifests", "run_facts", "ledger_checks"];
const UNIVERSE_TABLES = ["claim_inputs", "grade_stamps", "grade_events", "grade_submissions", "run_facts", "grader_reads", "ledger_checks",
  "rule_manifests"];
const INDEXES = ["claim_inputs_claim", "claim_inputs_probable", "claim_inputs_item", "claim_inputs_run", "grade_stamps_item",
  "grade_stamps_input", "grade_events_once", "grade_events_by", "grade_events_item", "grade_submissions_item", "grade_submissions_at",
  "run_facts_first", "grader_reads_route", "grader_reads_at"];
const AUTO_INDEXES = ["sqlite_autoindex_ledger_texts_1", "sqlite_autoindex_grade_stamps_1"];

const AT = "2026-01-15T00:00:00.000Z";
const files = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const text = (f) => readFileSync(new URL(f, MIGRATIONS), "utf8");
// `seedAfter`: insert the seed() rows right after that file, so later files run on tables that hold rows, as on live.
function build(list, extra = {}, { seedAfter } = {}) {
  const d1 = new FakeD1();
  for (const f of list) {
    d1.exec(extra[f] ?? text(f));
    if (f === seedAfter) seed(d1);
  }
  return d1;
}
const without = (...names) => files().filter((f) => !names.includes(f));
const objects = (d1) => new Map(d1.rows("SELECT type, name, tbl_name, sql FROM sqlite_master").map((r) => [`${r.type}:${r.name}`, { ...r }]));
const norm = (sql) => (sql == null ? null : sql.replace(/\s+/g, " ").trim());
const master = (d1) => d1.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name, type")
  .map((r) => ({ type: r.type, name: r.name, tbl_name: r.tbl_name, sql: norm(r.sql) }));
const stripComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
const TRIGGER_BLOCK = /CREATE\s+TRIGGER\b[\s\S]*?\bEND\s*;/gi;

// One row in each sealed table (plain inserts: the form every writer uses).
function seed(d1) {
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  run(`INSERT INTO items (id, nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at)
       VALUES (1, 1, 'syn_src', 'TST', 'https://example.com/syn-1', 'Synthetic item 1', ?, ?)`, AT, AT);
  run(`INSERT INTO aux_items (id, nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at)
       VALUES (1, 2, 'syn_aux_src', 'syn_entity', 'Synthetic Entity', 'private', 'https://example.com/syn-a1', 'Synthetic aux item 1', ?, ?)`, AT, AT);
  run(`INSERT INTO grades (id, item_id, ticker, run_id, rubric_version, score, band, why, graded_at)
       VALUES (1, 1, 'TST', 'syn_run_1', 'r-syn', 50, 'borderline', 'synthetic why', ?)`, AT);
  run(`INSERT INTO aux_grades (id, item_id, run_id, entity, score, band, why, graded_at)
       VALUES (1, 1, 'syn_run_1', 'Synthetic Entity', 50, 'borderline', 'synthetic why', ?)`, AT);
  run(`INSERT INTO feedback (id, item_id, label, grade_id, ticker, created_at) VALUES (1, 1, 'high', 1, 'TST', ?)`, AT);
  run(`INSERT INTO aux_feedback (id, item_id, grade_id, label, created_at) VALUES (1, 1, 1, 'high', ?)`, AT);
  run("UPDATE items SET state = 'graded', grade_id = 1 WHERE id = 1");
  run("UPDATE aux_items SET state = 'graded', grade_id = 1 WHERE id = 1");
  return d1;
}
const row = (d1, table, id = 1) => d1.rows(`SELECT * FROM ${table} WHERE id = ?`, id).map((r) => ({ ...r }))[0];
const throwsExactly = (fn, message, what) => assert.throws(fn, (e) => e.message === message, what);

test("LS-1: 0030 is additive: exactly the 9 tables, 14 indexes, 2 automatic indexes and 10 triggers, nothing else changes", () => {
  const before = objects(build(without(...LEDGER_FILES)));
  const after = objects(build(without(EVIDENCE_SEAL_FILE)));
  const added = [...after.keys()].filter((k) => !before.has(k)).sort();
  const expected = [
    ...TABLES.map((t) => `table:${t}`), ...INDEXES.map((i) => `index:${i}`), ...AUTO_INDEXES.map((i) => `index:${i}`),
    ...Object.keys(SEAL).map((t) => `trigger:${t}`),
  ].sort();
  assert.deepEqual(added, expected);
  assert.equal(added.length, 9 + 14 + 2 + 10);
  for (const [k, v] of before) assert.deepEqual(after.get(k), v, `${k} is unchanged by 0030`);
  for (const [name, [table]] of Object.entries(SEAL)) assert.equal(after.get(`trigger:${name}`).tbl_name, table, `${name} is on ${table}`);
  // The file: 10 trigger blocks of one fixed form, then only CREATE TABLE / CREATE INDEX statements.
  const src = stripComments(text(FILE));
  const blocks = src.match(TRIGGER_BLOCK) || [];
  assert.equal(blocks.length, 10);
  for (const b of blocks) {
    const m = b.replace(/\s+/g, " ").match(/^CREATE TRIGGER IF NOT EXISTS (\w+) BEFORE (UPDATE|DELETE) ON (\w+) BEGIN SELECT RAISE\(ABORT, '([^']+)'\); END;$/);
    assert.ok(m, `trigger block form: ${b}`);
    assert.deepEqual([m[3], m[4]], SEAL[m[1]], `${m[1]}: table and message`);
    assert.ok(m[1].endsWith(`_no_${m[2].toLowerCase()}`), `${m[1]} is named for its verb`);
  }
  const rest = src.replace(TRIGGER_BLOCK, " ");
  assert.doesNotMatch(rest, /\b(ALTER|DROP|UPDATE|DELETE|INSERT|RENAME)\b/i);
  const stmts = rest.split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const s of stmts) assert.match(s, /^CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS \w+/, `additive and idempotent: ${s.slice(0, 60)}`);
  assert.equal(stmts.length, 9 + 14);
});

test("LS-2: the seal aborts update, delete and upsert-update on grades and labels, and delete on item rows", async () => {
  const d1 = seed(zenithDb());
  const change = { grades: "why = 'changed'", aux_grades: "why = 'changed'", feedback: "label = 'noise'", aux_feedback: "label = 'noise'" };
  const conflict = {
    grades: ["INSERT INTO grades (id, item_id, ticker, rubric_version, score, band, why, graded_at) VALUES (1, 1, 'TST', 'r-syn', 90, 'lead', 'changed', ?) ON CONFLICT (id) DO UPDATE SET why = excluded.why", AT],
    aux_grades: ["INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, graded_at) VALUES (1, 'syn_run_1', 'Synthetic Entity', 90, 'lead', 'changed', ?) ON CONFLICT (item_id, run_id) DO UPDATE SET why = excluded.why", AT],
    feedback: ["INSERT INTO feedback (id, item_id, label, ticker, created_at) VALUES (1, 1, 'noise', 'TST', ?) ON CONFLICT (id) DO UPDATE SET label = excluded.label", AT],
    aux_feedback: ["INSERT INTO aux_feedback (id, item_id, label, created_at) VALUES (1, 1, 'noise', ?) ON CONFLICT (id) DO UPDATE SET label = excluded.label", AT],
  };
  for (const t of GRADE_TABLES) {
    const msg = `${t} is append-only`;
    const was = row(d1, t);
    throwsExactly(() => d1.db.prepare(`UPDATE ${t} SET ${change[t]} WHERE id = 1`).run(), msg, `${t}: update`);
    throwsExactly(() => d1.db.prepare(`UPDATE ${t} SET item_id = item_id`).run(), msg, `${t}: update of every row`);
    throwsExactly(() => d1.db.prepare(`DELETE FROM ${t} WHERE id = 1`).run(), msg, `${t}: delete`);
    throwsExactly(() => d1.db.prepare(`DELETE FROM ${t}`).run(), msg, `${t}: delete of every row`);
    throwsExactly(() => d1.db.prepare(conflict[t][0]).run(conflict[t][1]), msg, `${t}: upsert-update`);
    assert.deepEqual(row(d1, t), was, `${t}: the row is unchanged`);
  }
  for (const t of ITEM_TABLES) {
    const was = row(d1, t);
    throwsExactly(() => d1.db.prepare(`DELETE FROM ${t} WHERE id = 1`).run(), `${t} rows are never deleted`, `${t}: delete`);
    throwsExactly(() => d1.db.prepare(`DELETE FROM ${t}`).run(), `${t} rows are never deleted`, `${t}: delete of every row`);
    assert.deepEqual(row(d1, t), was, `${t}: the row is unchanged`);
  }
  // A batch holding a sealed write rolls back whole, as on D1.
  const before = d1.rows("SELECT COUNT(*) AS n FROM grades")[0].n;
  await assert.rejects(d1.batch([
    d1.prepare("INSERT INTO grades (item_id, ticker, run_id, rubric_version, score, band, why, graded_at) VALUES (1, 'TS2', 'syn_run_2', 'r-syn', 40, 'borderline', 'w', ?)").bind(AT),
    d1.prepare("DELETE FROM grades WHERE id = 1"),
  ]), (e) => e.message === "grades is append-only");
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM grades")[0].n, before, "the insert in the same batch is rolled back");
});

test("LS-3: nothing legitimate breaks: inserts, ON CONFLICT DO NOTHING, item updates and the aux_items upsert run as before", async () => {
  const d1 = seed(zenithDb());
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  // Plain inserts stay free on every sealed table.
  assert.equal(run(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, score, band, why, graded_at)
    VALUES (1, 'TS2', 'syn_run_1', 'r-syn', 72, 'digest', 'cross', ?)`, AT).changes, 1);
  assert.equal(run(`INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (1, 'low', 'TST', ?)`, AT).changes, 1);
  assert.equal(run(`INSERT INTO aux_feedback (item_id, label, created_at) VALUES (1, 'low', ?)`, AT).changes, 1);
  // The aux submit form: a resubmission of the same (item, run) is a no-op, not an abort.
  const dup = run(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, graded_at)
    VALUES (1, 'syn_run_1', 'Synthetic Entity', 90, 'lead', 'again', ?) ON CONFLICT (item_id, run_id) DO NOTHING`, AT);
  assert.equal(dup.changes, 0);
  assert.equal(row(d1, "aux_grades").why, "synthetic why");
  assert.equal(run(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, graded_at)
    VALUES (1, 'syn_run_2', 'Synthetic Entity', 60, 'borderline', ?) ON CONFLICT (item_id, run_id) DO NOTHING`, AT).changes, 1);
  // Items stay updatable (state, lease, pointer, headline, excerpt ...).
  assert.equal(run("UPDATE items SET state = 'pending', claim_id = 'syn_claim', claimed_until = ?, headline = 'Synthetic headline' WHERE id = 1", AT).changes, 1);
  assert.equal(run("UPDATE items SET grade_id = (SELECT MAX(id) FROM grades WHERE item_id = 1 AND ticker = 'TST') WHERE id = 1").changes, 1);
  assert.equal(run("UPDATE aux_items SET state = 'pending', excerpt = 'Synthetic text' WHERE id = 1").changes, 1);
  // The ingest form on items: a duplicate is ignored.
  assert.equal(run(`INSERT OR IGNORE INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at)
    VALUES (1, 'syn_src', 'TST', 'https://example.com/syn-1', 'Synthetic item 1', ?, ?)`, AT, AT).changes, 0);
  // The rival catch-up upsert on aux_items (an update, never a delete).
  const up = run(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, coverage_subject, affects)
    VALUES (2, 'syn_aux_src', 'syn_entity', 'Synthetic Entity', 'private', 'https://example.com/syn-a1', 'Synthetic aux item 1', ?, ?, 1, '["TS2"]')
    ON CONFLICT (nm_rowid) DO UPDATE SET coverage_subject = 1, affects = excluded.affects WHERE aux_items.state != 'graded'`, AT, AT);
  assert.equal(up.changes, 1);
  assert.deepEqual([row(d1, "aux_items").coverage_subject, row(d1, "aux_items").affects], [1, '["TS2"]']);
  // Through the D1 stand-in, as the Worker writes.
  const res = await d1.batch([
    d1.prepare("INSERT INTO grades (item_id, ticker, run_id, rubric_version, score, band, why, graded_at) VALUES (1, 'TST', 'syn_run_3', 'r-syn', 80, 'digest', 'w', ?)").bind(AT),
    d1.prepare("UPDATE items SET state='graded', grade_id=(SELECT MAX(id) FROM grades WHERE item_id=?1 AND ticker=?2), claim_id=NULL, claimed_until=NULL WHERE id=?1").bind(1, "TST"),
  ]);
  assert.deepEqual(res.map((r) => r.meta.changes), [1, 1]);
  assert.equal(row(d1, "items").grade_id, d1.rows("SELECT MAX(id) AS id FROM grades WHERE ticker = 'TST'")[0].id);
});

test("LS-4: order: a later ALTER TABLE ... ADD COLUMN on the label tables applies after 0030, and the seal still holds", () => {
  const d1 = seed(zenithDb());
  // A stand-in for a later migration that adds columns to the label tables.
  d1.exec(`ALTER TABLE feedback ADD COLUMN syn_score INTEGER CHECK (syn_score IS NULL OR syn_score BETWEEN 1 AND 100);
    ALTER TABLE aux_feedback ADD COLUMN syn_score INTEGER CHECK (syn_score IS NULL OR syn_score BETWEEN 1 AND 100);
    ALTER TABLE feedback ADD COLUMN syn_undo INTEGER;
    ALTER TABLE aux_feedback ADD COLUMN syn_undo INTEGER;`);
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  assert.equal(run("INSERT INTO feedback (item_id, label, ticker, created_at, syn_score, syn_undo) VALUES (1, 'high', 'TST', ?, 88, 1)", AT).changes, 1);
  assert.equal(run("INSERT INTO aux_feedback (item_id, label, created_at, syn_score, syn_undo) VALUES (1, 'high', ?, 61, 1)", AT).changes, 1);
  assert.throws(() => run("INSERT INTO feedback (item_id, label, ticker, created_at, syn_score) VALUES (1, 'high', 'TST', ?, 101)", AT), /CHECK constraint failed/);
  throwsExactly(() => run("UPDATE feedback SET syn_score = 50 WHERE id = 1"), "feedback is append-only", "feedback: update after the ALTER");
  throwsExactly(() => run("UPDATE aux_feedback SET syn_score = 50 WHERE id = 1"), "aux_feedback is append-only", "aux_feedback: update after the ALTER");
  throwsExactly(() => run("DELETE FROM feedback WHERE id = 1"), "feedback is append-only", "feedback: delete after the ALTER");
  const names = d1.rows("SELECT name FROM sqlite_master WHERE type = 'trigger'").map((r) => r.name);
  for (const t of Object.keys(SEAL)) assert.ok(names.includes(t), `${t} still exists`);
});

test("LS-5: 0030 is idempotent: a second run changes nothing and does not throw", () => {
  const d1 = seed(zenithDb());
  const schema = master(d1);
  const counts = () => GRADE_TABLES.concat(ITEM_TABLES, TABLES).map((t) => [t, d1.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n]);
  const n = counts();
  assert.doesNotThrow(() => d1.exec(text(FILE)));
  assert.doesNotThrow(() => d1.exec(text(FILE)));
  assert.deepEqual(master(d1), schema);
  assert.deepEqual(counts(), n);
  assert.deepEqual(TABLES.map((t) => d1.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n), TABLES.map(() => 0), "0030 seeds no row");
});

// --- LS-6: the lint ---------------------------------------------------------------------------------------

const SEALED_ROWS = [...GRADE_TABLES, ...EVIDENCE, "rule_manifests", "rubric_packs"]; // no UPDATE, DELETE or upsert-update (the last two: 0054, 0055)
const NO_DELETE = [...SEALED_ROWS, ...ITEM_TABLES];
const Q = `["\`\\[]?`; // an optional identifier quote
const S = `(?:${Q}\\w+["\`\\]]?\\s*\\.\\s*)?`; // an optional schema prefix (main.feedback, "main"."feedback")
const alt = (names) => names.join("|");
// ON CONFLICT ... DO UPDATE: the target is the nearest INTO before it, without quotes or schema prefix.
function doUpdateTargets(src) {
  return [...src.matchAll(/\bDO\s+UPDATE\b/gi)].map((m) => {
    const into = [...src.slice(Math.max(0, m.index - 4000), m.index).matchAll(/\bINTO\s+(\S+)/gi)].pop();
    return into ? into[1].replace(/\(.*$/, "").split(".").pop().replace(/^["`[]|["`\]]$/g, "").toLowerCase() : "";
  });
}

// Findings for one source file's text (worker code, scripts, the grader).
function lintSource(src) {
  const out = [];
  const find = (re, what) => { for (const m of src.matchAll(re)) out.push(`${what}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`); };
  find(/\bOR\s+REPLACE\b/gi, "OR REPLACE");
  find(/\bREPLACE\s+INTO\b/gi, "REPLACE INTO");
  find(new RegExp(`\\bUPDATE\\s+(?:OR\\s+\\w+\\s+)?${S}${Q}(?:${alt(SEALED_ROWS)})(?![\\w$])`, "gi"), "UPDATE of a sealed table");
  find(new RegExp(`\\bDELETE\\s+FROM\\s+${S}${Q}(?:${alt(NO_DELETE)})(?![\\w$])`, "gi"), "DELETE of a sealed table");
  for (const target of doUpdateTargets(src)) if (SEALED_ROWS.includes(target)) out.push(`ON CONFLICT DO UPDATE on ${target}`);
  return out;
}

// Findings for one migration file (comments stripped). Grade and label tables: no row change and no DDL that
// could drop or rebuild them (upsert-update included). items / aux_items stay updatable: no DELETE and no DDL.
// No seal trigger dropped. Every table name may carry a schema prefix.
function lintMigration(sql) {
  const src = stripComments(sql);
  const out = [];
  const find = (re, what) => { for (const m of src.matchAll(re)) out.push(`${what}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`); };
  const ddl = alt([...GRADE_TABLES, ...ITEM_TABLES]);
  const rows = alt(GRADE_TABLES);
  find(new RegExp(`\\bDROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${S}${Q}(?:${ddl})(?!\\w)`, "gi"), "DROP TABLE");
  find(new RegExp(`\\bDROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${S}${Q}(?:\\w*_no_(?:update|delete|reinsert)|copy_identity_\\w+)(?!\\w)`, "gi"), "DROP TRIGGER of a seal");
  find(new RegExp(`\\bALTER\\s+TABLE\\s+${S}${Q}(?:${ddl})${Q}\\s+(?:RENAME|DROP)\\b`, "gi"), "RENAME / DROP COLUMN");
  find(new RegExp(`\\bRENAME\\s+TO\\s+${S}${Q}(?:${ddl})(?!\\w)`, "gi"), "RENAME TO a sealed name");
  find(new RegExp(`\\bUPDATE\\s+(?:OR\\s+\\w+\\s+)?${S}${Q}(?:${rows})(?!\\w)`, "gi"), "UPDATE");
  find(new RegExp(`\\bDELETE\\s+FROM\\s+${S}${Q}(?:${ddl})(?!\\w)`, "gi"), "DELETE FROM");
  find(new RegExp(`\\bREPLACE\\s+INTO\\s+${S}${Q}(?:${rows})(?!\\w)`, "gi"), "REPLACE INTO");
  find(new RegExp(`\\bINSERT\\s+OR\\s+REPLACE\\s+INTO\\s+${S}${Q}(?:${rows})(?!\\w)`, "gi"), "INSERT OR REPLACE");
  for (const target of doUpdateTargets(src)) if (GRADE_TABLES.includes(target)) out.push(`ON CONFLICT DO UPDATE on ${target}`);
  return out;
}

function walk(dirUrl, keep) {
  const out = [];
  for (const name of readdirSync(dirUrl)) {
    const u = new URL(name, dirUrl);
    if (statSync(u).isDirectory()) out.push(...walk(new URL(`${name}/`, dirUrl), keep));
    else if (keep(name)) out.push(u);
  }
  return out;
}

test("LS-6: lint: no REPLACE anywhere and no row change of a sealed table in worker code, scripts or the grader", () => {
  const sources = [
    ...walk(new URL("worker/src/", ROOT), (n) => /\.(m?js)$/.test(n) && !n.endsWith(".generated.js")),
    ...walk(new URL("scripts/", ROOT), () => true),
    ...walk(new URL("grader/", ROOT), () => true),
  ];
  assert.ok(sources.length > 50, "the walk found the sources");
  assert.ok(sources.some((u) => u.pathname.endsWith("/worker/src/index.js")) && sources.some((u) => u.pathname.endsWith("/grader/zenith.mjs")));
  const found = sources.flatMap((u) => lintSource(readFileSync(u, "utf8")).map((f) => `${u.pathname.split("/").slice(-2).join("/")}: ${f}`));
  assert.deepEqual(found, []);
  // The lint sees what it is for, across lines and in each form the Worker writes SQL ...
  const bad = [
    "db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`)",
    "\"REPLACE INTO grades (id) VALUES (1)\"",
    "`UPDATE\n   grades SET score = 1`",
    "\"UPDATE aux_feedback SET label = 'low'\"",
    "`UPDATE OR IGNORE claim_inputs SET at = ?`",
    "`DELETE FROM\n items WHERE id = ?`",
    "\"DELETE FROM grader_reads\"",
    "`INSERT INTO feedback (id, label) VALUES (?, ?)\n  ON CONFLICT (id) DO UPDATE SET label = excluded.label`",
    "`INSERT${x ? \"\" : \" OR IGNORE\"} INTO grade_stamps (pipeline, grade_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET at = ?`",
    "`UPDATE main.grades SET x = 1`", "\"DELETE FROM main.aux_items WHERE id = ?\"",
    "`INSERT INTO \"main\".\"feedback\" (id) VALUES (?) ON CONFLICT (id) DO UPDATE SET label = ?`",
  ];
  for (const s of bad) assert.ok(lintSource(s).length > 0, `the lint flags: ${s}`);
  // ... and passes what stays allowed.
  const good = [
    "\"UPDATE items SET state='graded' WHERE id=?\"", "`UPDATE aux_items SET headline = ?`", "\"DELETE FROM meta WHERE key = ?\"",
    "`INSERT INTO aux_items (nm_rowid) VALUES (?) ON CONFLICT (nm_rowid) DO UPDATE SET coverage_subject = 1`",
    "`INSERT INTO aux_grades (item_id, run_id) VALUES (?, ?) ON CONFLICT (item_id, run_id) DO NOTHING`",
    "\"INSERT INTO runs (id) VALUES (?) ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at\"",
    "\"UPDATE grades_view_cache SET n = 1\"", "s.replace(/x/g, '')",
  ];
  for (const s of good) assert.deepEqual(lintSource(s), [], `the lint passes: ${s}`);
});

test("LS-6: lint: no migration after the frozen 24 drops, rebuilds or rewrites a sealed table, or drops a seal trigger", () => {
  assert.equal(FROZEN.length, 24);
  for (const f of FROZEN) assert.ok(files().includes(f), `${f} exists`);
  const linted = files().filter((f) => !FROZEN.includes(f));
  assert.ok(linted.includes(FILE), "0030 itself is linted");
  for (const f of linted) assert.deepEqual(lintMigration(text(f)), [], f);
  // The forms a later migration could use to unseal or rewrite a row on live, where it runs after 0030.
  const bad = [
    "DROP TABLE feedback;", "DROP TABLE IF EXISTS aux_grades;", "DROP TABLE items;",
    "DROP TRIGGER IF EXISTS grades_no_update;", "DROP TRIGGER aux_items_no_delete;", "DROP TRIGGER IF EXISTS claim_inputs_no_delete;",
    "ALTER TABLE grades RENAME TO grades_old;", "ALTER TABLE feedback RENAME COLUMN note TO syn_note;", "ALTER TABLE aux_items DROP COLUMN headline;",
    "ALTER TABLE feedback_v9 RENAME TO feedback;",
    "UPDATE grades SET band = 'lead';", "UPDATE aux_feedback SET label = 'low';", "DELETE FROM aux_feedback;", "DELETE FROM items WHERE id = 1;",
    "REPLACE INTO grades (id) VALUES (1);", "INSERT OR REPLACE INTO feedback (id) VALUES (1);",
    "CREATE TRIGGER t AFTER INSERT ON runs BEGIN UPDATE grades SET why = NULL; END;",
    // Upsert-update on a grade or label table (LS-2 shows the seal aborts it).
    "INSERT INTO feedback (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET label = 'x';",
    "INSERT INTO feedback (id, item_id, label, created_at) SELECT id, item_id, label, created_at FROM feedback WHERE true\n  ON CONFLICT (id) DO UPDATE SET label = excluded.label;",
    "INSERT INTO main.aux_grades (item_id, run_id) VALUES (1, 'syn_run_1') ON CONFLICT (item_id, run_id) DO UPDATE SET why = NULL;",
    // A schema prefix on the table name.
    "UPDATE main.grades SET band = 'lead';", "UPDATE main.feedback SET label = label;", "UPDATE \"main\".\"aux_feedback\" SET label = 'low';",
    "INSERT OR REPLACE INTO main.feedback (id) VALUES (1);", "REPLACE INTO main.grades (id) VALUES (1);",
    "DELETE FROM main.items WHERE id = 1;", "DELETE FROM main.aux_items WHERE id > 0;", "DROP TABLE main.feedback;",
    "DROP TABLE IF EXISTS [main].[aux_grades];", "ALTER TABLE main.feedback RENAME TO syn_old;", "DROP TRIGGER IF EXISTS main.grades_no_update;",
    "DROP TRIGGER IF EXISTS copy_identity_no_update;", "DROP TRIGGER copy_identity_no_reinsert;", "DROP TRIGGER copy_identity_no_replace;",
  ];
  for (const s of bad) assert.ok(lintMigration(s).length > 0, `the lint flags: ${s}`);
  const good = [
    text(FILE), "ALTER TABLE feedback ADD COLUMN syn_score INTEGER;", "UPDATE items SET state = 'pending';",
    "UPDATE main.items SET state = 'pending';", "INSERT INTO feedback (item_id, label, created_at) VALUES (1, 'high', 'x') ON CONFLICT DO NOTHING;",
    "INSERT INTO aux_items (nm_rowid) VALUES (1) ON CONFLICT (nm_rowid) DO UPDATE SET coverage_subject = 1;",
    "CREATE INDEX IF NOT EXISTS syn_idx ON grades(band, graded_at);", "-- UPDATE grades SET x = 1 (a comment)\nSELECT 1;",
    "CREATE TRIGGER IF NOT EXISTS syn_no_update BEFORE UPDATE ON grades BEGIN SELECT RAISE(ABORT, 'x'); END;",
  ];
  for (const s of good) assert.deepEqual(lintMigration(s), [], `the lint passes: ${s.slice(0, 60)}`);
});

test("LS-6: lint: a private copy's two databases are sealed by the same three triggers, and no mirror migration drops one", () => {
  const sealOf = (sql) => [...stripComments(sql).matchAll(/\bCREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(copy_identity_\w+)/gi)].map((m) => m[1]).sort();
  const want = ["copy_identity_no_delete", "copy_identity_no_reinsert", "copy_identity_no_update"];
  assert.deepEqual(sealOf(text("0059_copy_identity.sql")), want);
  // The news mirror's migrations come with the feed client. An applied trigger cannot be renamed in a sealed database,
  // so the names must agree before either file reaches a live copy.
  const dir = new URL("worker/mirror-migrations/", ROOT);
  const mirror = existsSync(dir) ? walk(dir, (n) => n.endsWith(".sql")).map((u) => readFileSync(u, "utf8")) : [];
  if (mirror.length) assert.deepEqual(mirror.flatMap(sealOf).sort(), want, "worker/mirror-migrations names its seal triggers as 0059 does");
  for (const sql of mirror) assert.deepEqual(lintMigration(sql).filter((f) => f.startsWith("DROP TRIGGER")), []);
});

test("LS-7: why the lint exists: INSERT OR REPLACE on a sealed row is not stopped by the triggers", () => {
  const d1 = seed(zenithDb());
  // REPLACE deletes the old row without firing delete triggers while recursive triggers are off.
  // If this ever throws, the database has started blocking it.
  assert.equal(d1.rows("PRAGMA recursive_triggers")[0].recursive_triggers, 0);
  assert.doesNotThrow(() => d1.db.prepare(`INSERT OR REPLACE INTO grades (id, item_id, ticker, rubric_version, score, band, why, graded_at)
    VALUES (1, 1, 'TST', 'r-syn', 95, 'lead', 'replaced', ?)`).run(AT));
  assert.deepEqual([row(d1, "grades").score, row(d1, "grades").why], [95, "replaced"]);
});

test("LS-8: universe: each of the eight universe tables requires universe_id and has no default for it", () => {
  const d1 = zenithDb();
  const cols = {
    claim_inputs: ["pipeline, kind, tier, item_id, claim_id, at, payload_sha, meta_json", "'coverage', 'claim', 'served', 1, 'syn_claim', ?, 'syn_sha', '{}'"],
    grade_stamps: ["pipeline, grade_id, item_id, tie, via, at", "'coverage', 1, 1, 'none', 'admin', ?"],
    grade_events: ["pipeline, kind, item_id, grade_id, source, at", "'aux', 'superseded', 1, 1, 'submit', ?"],
    grade_submissions: ["pipeline, at, outcome, via, error", "'coverage', ?, 'rejected', 'grader', 'syn_error'"],
    run_facts: ["run_id, pipeline, first_at, last_at", "'syn_run_1', 'coverage', ?, ?"],
    grader_reads: ["at, route, via, status", "?, 'recent', 'grader', 200"],
    ledger_checks: ["day, check_id, status, ran_at", "'2026-01-15', 'syn_check', 'ok', ?"],
    rule_manifests: ["version, scope, sha, chars, first_at", "'r-syn', 'core', 'syn_sha', 0, ?"],
  };
  assert.deepEqual(Object.keys(cols).sort(), [...UNIVERSE_TABLES].sort());
  for (const t of UNIVERSE_TABLES) {
    const [names, values] = cols[t];
    const args = Array((values.match(/\?/g) || []).length).fill(AT);
    assert.throws(() => d1.db.prepare(`INSERT INTO ${t} (${names}) VALUES (${values})`).run(...args),
      (e) => e.message.includes(`NOT NULL constraint failed: ${t}.universe_id`), `${t}: an insert without universe_id is refused`);
    assert.equal(d1.db.prepare(`INSERT INTO ${t} (universe_id, ${names}) VALUES ('u1', ${values})`).run(...args).changes, 1, `${t}: with it, the row goes in`);
    const col = d1.rows(`SELECT "notnull" AS nn, dflt_value AS d FROM pragma_table_info('${t}') WHERE name = 'universe_id'`)[0];
    assert.deepEqual({ ...col }, { nn: 1, d: null }, `${t}: universe_id is NOT NULL with no default`);
  }
  // ledger_texts is a shared fact keyed by its hash: no universe.
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM pragma_table_info('ledger_texts') WHERE name = 'universe_id'")[0].n, 0);
});

test("LS-9: the evidence seal: the six evidence tables and rule_manifests refuse every update and delete; run_facts and ledger_checks have none", () => {
  assert.ok(EVIDENCE_SEAL_FILE, "the evidence seal file exists");
  const d1 = zenithDb();
  const on = (t) => d1.rows("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?", t).map((r) => r.name).sort();
  const sealed = [...EVIDENCE, "rule_manifests"];
  for (const t of sealed) assert.deepEqual(on(t), [`${t}_no_delete`, `${t}_no_update`], `${t} is sealed`);
  for (const t of ["run_facts", "ledger_checks"]) assert.deepEqual(on(t), [], `${t} has no trigger`);
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  run("INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'rule', 9, 'syn text.', ?)", "a".repeat(64), AT);
  run("INSERT INTO rule_manifests (universe_id, version, scope, sha, chars, first_at) VALUES ('u1', 'r-syn', 'core', ?, 9, ?)", "a".repeat(64), AT);
  throwsExactly(() => run("UPDATE ledger_texts SET first_at = ?", AT), "ledger_texts is append-only", "a stored text cannot be changed");
  throwsExactly(() => run("DELETE FROM ledger_texts"), "ledger_texts is append-only", "a stored text cannot be removed");
  throwsExactly(() => run("UPDATE rule_manifests SET sha = ?", "b".repeat(64)), "rule_manifests is append-only", "a rubric part cannot be repointed");
  throwsExactly(() => run("DELETE FROM rule_manifests"), "rule_manifests is append-only", "a rubric part cannot be removed");
  // The writers' form stays free: a repeat insert is a no-op, not an update.
  assert.equal(run("INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'rule', 9, 'syn text.', ?) ON CONFLICT (sha) DO NOTHING", "a".repeat(64), AT).changes, 0);
  assert.equal(run("INSERT INTO rule_manifests (universe_id, version, scope, sha, chars, first_at) VALUES ('u1', 'r-syn', 'core', ?, 9, ?) ON CONFLICT DO NOTHING", "b".repeat(64), AT).changes, 0);
  // The file: 14 trigger blocks of 0030's form, nothing else.
  const src = stripComments(text(EVIDENCE_SEAL_FILE));
  const blocks = src.match(TRIGGER_BLOCK) || [];
  assert.equal(blocks.length, 14);
  for (const blk of blocks) {
    const m = blk.replace(/\s+/g, " ").match(/^CREATE TRIGGER IF NOT EXISTS (\w+) BEFORE (UPDATE|DELETE) ON (\w+) BEGIN SELECT RAISE\(ABORT, '([^']+)'\); END;$/);
    assert.ok(m, `trigger block form: ${blk}`);
    assert.equal(m[1], `${m[3]}_no_${m[2].toLowerCase()}`);
    assert.equal(m[4], `${m[3]} is append-only`);
  }
  assert.equal(src.replace(TRIGGER_BLOCK, " ").trim(), "");
});

// --- LS-10: live order (standing) ---------------------------------------------------------------------------

// Live applies the frozen 24, then every file numbered 0030 and up, then any other file (wrangler applies
// whatever is not in d1_migrations yet). Tests apply by name. Both orders must give the same schema.
function liveOrder(list) {
  const sorted = [...list].sort();
  const frozen = sorted.filter((f) => FROZEN.includes(f));
  const rest = sorted.filter((f) => !FROZEN.includes(f));
  return [...frozen, ...rest.filter((f) => Number(f.slice(0, 4)) >= 30), ...rest.filter((f) => !(Number(f.slice(0, 4)) >= 30))];
}
function sealTriggersFor(list) {
  const names = Object.keys(SEAL);
  if (list.includes(EVIDENCE_SEAL_FILE)) for (const t of EVIDENCE) names.push(`${t}_no_update`, `${t}_no_delete`);
  return names;
}
// Both builds hold one row in each sealed table from the last frozen file on, as live does, so a later file
// that changes a row already there aborts on the live-order build.
const SEED_AFTER = FROZEN[FROZEN.length - 1];
function compareOrders(list, extra = {}) {
  assert.ok(list.includes(SEED_AFTER), "the seed point is in the list");
  let live;
  assert.doesNotThrow(() => { live = build(liveOrder(list), extra, { seedAfter: SEED_AFTER }); }, "the live-order build applies");
  const byName = build([...list].sort(), extra, { seedAfter: SEED_AFTER });
  assert.deepEqual(master(live), master(byName), "name order and live order give the same schema");
  for (const d1 of [byName, live]) {
    const have = d1.rows("SELECT name FROM sqlite_master WHERE type = 'trigger'").map((r) => r.name);
    for (const t of sealTriggersFor(list)) assert.ok(have.includes(t), `${t} exists`);
  }
}

test("LS-10: live order: the frozen 24, then 0030 and up, then any other file give the same schema as name order", () => {
  const list = files();
  assert.deepEqual(liveOrder(["0031_syn.sql", "0027_syn.sql", ...FROZEN, FILE]),
    [...FROZEN, FILE, "0031_syn.sql", "0027_syn.sql"], "the order rule");
  compareOrders(list);
  // What the test is for: a later file numbered under 0030 that passes in name order and breaks on live.
  const rebuild = `CREATE TABLE feedback_syn AS SELECT * FROM feedback; DROP TABLE feedback; ALTER TABLE feedback_syn RENAME TO feedback;`;
  assert.throws(() => compareOrders([...list, "0027_syn.sql"], { "0027_syn.sql": rebuild }), assert.AssertionError, "a rebuild of a sealed table drops its triggers on live");
  // A later file that changes a row already in a sealed table (live has rows there before 0030).
  const changes = {
    "an update": ["UPDATE feedback SET label = label;", "feedback is append-only"],
    "an upsert-update": ["INSERT INTO feedback (id, item_id, label, created_at) SELECT id, item_id, label, created_at FROM feedback WHERE true ON CONFLICT (id) DO UPDATE SET label = excluded.label;", "feedback is append-only"],
    "a schema-prefixed update": ["UPDATE main.feedback SET label = label;", "feedback is append-only"],
    "a schema-prefixed delete": ["DELETE FROM main.aux_items WHERE id > 0;", "aux_items rows are never deleted"],
  };
  for (const [what, [sql, abort]] of Object.entries(changes)) {
    assert.throws(() => compareOrders([...list, "0027_syn.sql"], { "0027_syn.sql": sql }),
      (e) => e instanceof assert.AssertionError && e.message.includes("the live-order build applies") && e.message.includes(abort),
      `${what} of a sealed row aborts on live`);
  }
});
