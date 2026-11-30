// MO-1: the order live applies migration files in. Wrangler applies every file missing from
// d1_migrations, so live holds the 24 frozen files, then the two applied after them, then each
// later file as it lands, and two drafted files numbered between those (an index on
// aux_grades(dup_of), and no-update / no-delete triggers on the evidence tables) only after the
// later files. Tests build in name order. With synthetic stand-ins for the two drafts, the live
// order must give the same schema as name order, on tables that already hold rows.
// Files are placed by number, so a file of other work keeps the build valid: a real file with a
// draft's number takes its stand-in's place, and any other file below the later ones goes last (as
// the seal test's live order places it).
// Synthetic rows only: ticker TST, syn_* keys and run ids, example.com URLs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1 } from "./helpers/worker-env.js";

const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
// The 24 files applied before the seal (test/ledger-seal.test.js FROZEN), then the two applied after them.
const FROZEN = [
  "0001_init.sql", "0002_grade_contract_v3.sql", "0003_retries_idempotency.sql", "0004_counterparty.sql",
  "0005_labels_excerpts.sql", "0006_delivery.sql", "0007_feed_text_pdf.sql", "0008_aux.sql",
  "0009_aux_coverage_subject.sql", "0010_headlines.sql", "0011_tuning.sql", "0012_expansion.sql",
  "0013_expansion_about.sql", "0014_bill_lines.sql", "0015_recall.sql", "0016_gate_budget.sql",
  "0017_universe_audit.sql", "0018_golden_replay.sql", "0019_story_dedup.sql", "0020_text.sql",
  "0021_portal.sql", "0022_brief_days.sql", "0023_company_indexes.sql", "0024_push.sql",
];
const APPLIED = ["0030_grade_ledger.sql", "0031_ledger_view_indexes.sql"];
// Stand-ins for the two drafts, numbered between APPLIED and the later files; each is used while no
// real file has its number.
const DRAFTS = {
  "0032_syn_draft_index.sql": "CREATE INDEX IF NOT EXISTS syn_aux_grades_dup_of ON aux_grades(dup_of);",
  "0033_syn_draft_seal.sql": `CREATE TRIGGER IF NOT EXISTS syn_ledger_texts_no_update BEFORE UPDATE ON ledger_texts
BEGIN SELECT RAISE(ABORT, 'ledger_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS syn_ledger_texts_no_delete BEFORE DELETE ON ledger_texts
BEGIN SELECT RAISE(ABORT, 'ledger_texts is append-only'); END;`,
};
const STAND_IN_OBJECTS = {
  "0032_syn_draft_index.sql": ["syn_aux_grades_dup_of"],
  "0033_syn_draft_seal.sql": ["syn_ledger_texts_no_update", "syn_ledger_texts_no_delete"],
};
const AT = "2026-01-15T00:00:00.000Z";

const num = (f) => Number(f.slice(0, 4));
const LATER_FROM = Math.max(...Object.keys(DRAFTS).map(num)) + 1;
const files = () => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const norm = (sql) => (sql == null ? null : sql.replace(/\s+/g, " ").trim());
const master = (d1) => d1.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name, type")
  .map((r) => ({ type: r.type, name: r.name, tbl_name: r.tbl_name, sql: norm(r.sql) }));

// The live list and the name-order list of a directory listing. Live: the frozen 24, the two applied
// after them, every file numbered after the drafts (by name), then each draft number (its real files,
// or its stand-in), then any other file.
function orders(all) {
  const rest = all.filter((f) => !FROZEN.includes(f) && !APPLIED.includes(f) && !(f in DRAFTS));
  const later = rest.filter((f) => num(f) >= LATER_FROM);
  const drafts = Object.keys(DRAFTS).flatMap((s) => { const real = rest.filter((f) => num(f) === num(s)); return real.length ? real : [s]; });
  const other = rest.filter((f) => !later.includes(f) && !drafts.includes(f));
  const live = [...FROZEN, ...APPLIED, ...later, ...drafts, ...other];
  return { later, drafts, other, live, byName: [...live].sort() };
}

// Rows in the item, grade and label tables from the last frozen file on, and a stored text after the
// ledger file, as live holds them.
function seed(d1, after) {
  const run = (sql, ...args) => d1.db.prepare(sql).run(...args);
  if (after === FROZEN.at(-1)) {
    run(`INSERT INTO items (id, nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at)
         VALUES (1, 1, 'syn_src', 'TST', 'https://example.com/syn-mo-1', 'Synthetic item 1', ?, ?)`, AT, AT);
    run(`INSERT INTO aux_items (id, nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at)
         VALUES (1, 2, 'syn_aux_src', 'syn_entity', 'Synthetic Entity', 'private', 'https://example.com/syn-mo-a1', 'Synthetic aux item 1', ?, ?)`, AT, AT);
    run(`INSERT INTO grades (id, item_id, ticker, run_id, rubric_version, score, band, why, graded_at)
         VALUES (1, 1, 'TST', 'syn_run_1', 'r-syn', 50, 'borderline', 'synthetic why', ?)`, AT);
    run(`INSERT INTO aux_grades (id, item_id, run_id, entity, score, band, why, dup_of, graded_at)
         VALUES (1, 1, 'syn_run_1', 'Synthetic Entity', 50, 'borderline', 'synthetic why', NULL, ?)`, AT);
  }
  if (after === APPLIED[0]) run("INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'input', 9, 'syn text.', ?)", "a".repeat(64), AT);
}
// extra: file name -> SQL text, for files that are not in the directory.
function build(list, extra = {}) {
  const d1 = new FakeD1();
  for (const f of list) { d1.exec(extra[f] ?? DRAFTS[f] ?? readFileSync(new URL(f, MIGRATIONS), "utf8")); seed(d1, f); }
  return d1;
}

// Both orders of a listing: the live build applies, gives name order's schema, holds `want` and the
// stand-ins it used, and leaves the rows already there untouched.
function compare(all, extra, want) {
  for (const f of [...FROZEN, ...APPLIED]) assert.ok(all.includes(f), `${f} exists`);
  const o = orders(all);
  assert.ok(o.later.length >= 1, "at least one file after the drafts' numbers");
  const byName = build(o.byName, extra);
  let live;
  assert.doesNotThrow(() => { live = build(o.live, extra); }, "the live-order build applies");
  assert.deepEqual(master(live), master(byName), "live order and name order give the same schema");
  const names = (d1) => new Set(d1.rows("SELECT name FROM sqlite_master").map((r) => r.name));
  const standIns = o.drafts.flatMap((f) => STAND_IN_OBJECTS[f] ?? []);
  for (const d1 of [live, byName]) {
    const have = names(d1);
    for (const n of [...standIns, ...want]) assert.ok(have.has(n), `${n} exists`);
    assert.equal(d1.rows("SELECT COUNT(*) AS n FROM grades")[0].n, 1);
    assert.equal(d1.rows("SELECT COUNT(*) AS n FROM ledger_texts")[0].n, 1);
  }
  return o;
}
const DOC_OBJECTS = ["doc_texts", "doc_cuts", "doc_texts_at", "doc_cuts_item", "doc_cuts_excerpt", "doc_texts_no_update", "doc_texts_no_delete",
  "doc_cuts_no_update", "doc_cuts_no_delete"];

test("MO-1: the frozen 24, the two applied after them, every later file, then stand-ins for the two drafts give the same schema as name order", () => {
  const o = compare(files(), {}, DOC_OBJECTS);
  assert.ok(o.later.some((f) => /_doc_store\.sql$/.test(f)), "the document store file is a later file");
});

test("MO-1b: a file of other work numbered below the applied ones, and a real file with a draft's number, keep the live-order build valid", () => {
  const extra = {
    "0026_syn_other_work.sql": "CREATE TABLE IF NOT EXISTS syn_other_work (id INTEGER PRIMARY KEY, note TEXT NOT NULL);\nCREATE INDEX IF NOT EXISTS syn_other_work_note ON syn_other_work(note);",
    "0032_syn_real_draft.sql": "CREATE INDEX IF NOT EXISTS syn_real_aux_grades_dup_of ON aux_grades(dup_of);",
  };
  const o = compare([...files(), ...Object.keys(extra)].sort(), extra, [...DOC_OBJECTS, "syn_other_work", "syn_other_work_note", "syn_real_aux_grades_dup_of"]);
  assert.ok(o.drafts.includes("0032_syn_real_draft.sql") && !o.live.includes("0032_syn_draft_index.sql"), "the real file takes its stand-in's place");
  assert.ok(o.other.includes("0026_syn_other_work.sql") && o.live.at(-1) === o.other.at(-1), "the other file goes last");
});
