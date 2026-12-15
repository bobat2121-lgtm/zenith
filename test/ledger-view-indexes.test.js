// Grade ledger (GL-B1): migration 0031 (two coverage indexes for the archive and the item record).
// Indexes only: no Worker code depends on them yet. The archive's scan reads and the item
// record's duplicate read are held here as copies until their PRs land; those PRs' own plan
// tests check the real strings.
// LX-1..LX-5: additive, idempotent, order-proof against phase 4's 0027 columns, the archive
// shapes are covering index reads, inserts still succeed. BR-1: the stored brief is
// byte-identical with and without 0031. LX-GR: every statement of a full 5-minute cron tick,
// of the grader routes and of the app routes keeps its plan, except a named allow-list.
// "Before" is always every migration file except 0031, "after" every file.
// Synthetic rows only; covered tickers are read from covered.json at run time and never
// written down or printed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1, hookJsonImports, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { b64uEncode } = await import("../worker/src/push-routes.js");
const { briefStoreTick } = await import("../worker/src/brief-store.js");
const { loadRelations } = await import("../worker/src/relations.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const FILES = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const MIGRATION = "0031_ledger_view_indexes.sql";
const SQL = readFileSync(new URL(MIGRATION, MIGRATIONS), "utf8");
const INDEXES = {
  idx_grades_band_graded: { table: "grades", cols: ["band", "graded_at"], where: null },
  idx_grades_dup_of: { table: "grades", cols: ["dup_of"], where: "dup_of IS NOT NULL" },
};
// The files every other work stream builds on (0025 and up are other streams' or later).
const UP_TO_0024 = FILES.filter((f) => /^\d{4}_/.test(f) && Number(f.slice(0, 4)) <= 24);
// Phase 4's 0027 column changes (worker/migrations/0027_owner_grades.sql lines 16-19), as a stand-in.
const STAND_IN_0027 = `ALTER TABLE feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100);
ALTER TABLE feedback ADD COLUMN undo_of INTEGER;
ALTER TABLE aux_feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100);
ALTER TABLE aux_feedback ADD COLUMN undo_of INTEGER;`;

const statements = (sql) => sql.replace(/--[^\n]*/g, "").split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
const schema = (d1) => d1.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").map((r) => ({ ...r }));
function built(files) {
  const d1 = new FakeD1();
  for (const f of files) d1.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  return d1;
}
const before = () => built(FILES.filter((f) => f !== MIGRATION));
const after = () => built(FILES);
const planLines = (db, sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
// A plan as an indented tree (detail and depth; opcode addresses are not part of a plan).
function planTree(db, sql) {
  let rows;
  try { rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(); } catch (e) { return [`ERROR ${e.message}`]; }
  const depth = new Map([[0, -1]]);
  return rows.map((r) => {
    const d = (depth.get(r.parent) ?? -1) + 1;
    depth.set(r.id, d);
    return `${"  ".repeat(d)}${r.detail}`;
  });
}
const scans = (lines) => lines.map((l) => /^SCAN (\w+)/.exec(l)?.[1]).filter((t) => t && t !== "json_each");
const iso = (ms) => new Date(ms).toISOString();
// A statement as a failure message shows it: one line, clipped, with the bundled universe list
// and every covered ticker replaced (they are never printed).
const reTicker = new RegExp("\\b(" + COVERED.tickers.map((t) => t.replace(/\./g, "\\.")).join("|") + ")\\b", "g");
const shown = (s) => s.replace(/json_each\('\[[^\]]*\]'\)/g, "json_each('<list>')").replace(reTicker, "<T>").replace(/\s+/g, " ").slice(0, 200);

test("LX-1: 0031 is additive: every file except 0031 and every file differ by exactly the two indexes, on these columns, one of them partial", () => {
  assert.equal(FILES.filter((f) => f.startsWith("0031_")).length, 1, "one 0031 file");
  const stmts = statements(SQL);
  assert.equal(stmts.length, 2, "2 statements");
  for (const s of stmts) {
    assert.match(s, /^CREATE INDEX IF NOT EXISTS \w+ ON grades\(/);
    assert.doesNotMatch(s, /\b(ALTER|DROP|UPDATE|DELETE|INSERT|REPLACE|RENAME|TRIGGER|TABLE|UNIQUE|VIEW)\b/i, "no change to an existing object, no data");
  }
  assert.deepEqual(stmts.map((s) => /^CREATE INDEX IF NOT EXISTS (\w+)/.exec(s)[1]), Object.keys(INDEXES));
  const was = schema(before()), d1 = after(), now = schema(d1);
  const key = (o) => `${o.type}:${o.name}`;
  assert.deepEqual(now.filter((o) => !was.some((b) => key(b) === key(o))).map(key).sort(), Object.keys(INDEXES).map((n) => `index:${n}`).sort(), "only the 2 indexes are new");
  assert.deepEqual(now.filter((o) => !(o.name in INDEXES)), was, "every other object is the same");
  for (const [name, { table, cols, where }] of Object.entries(INDEXES)) {
    const row = d1.rows("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name = ?", name)[0];
    assert.equal(row.tbl_name, table, name);
    assert.deepEqual(d1.rows(`SELECT name FROM pragma_index_info('${name}') ORDER BY seqno`).map((r) => r.name), cols, name);
    const info = d1.rows(`SELECT "unique", partial FROM pragma_index_list('${table}') WHERE name = ?`, name)[0];
    assert.deepEqual({ ...info }, { unique: 0, partial: where ? 1 : 0 }, name);
    if (where) assert.ok(row.sql.endsWith(`WHERE ${where}`), `${name} is partial: ${where}`);
    else assert.doesNotMatch(row.sql, /\bWHERE\b/, `${name} is a full index`);
  }
  // The older grade indexes stay (other reads use them).
  for (const old of ["idx_grades_item", "idx_grades_ticker", "idx_grades_once", "idx_grades_graded_at", "idx_grades_ticker_graded"]) {
    assert.equal(d1.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = ?", old)[0].n, 1, old);
  }
});

test("LX-1: 0031 leaves rows as they are and indexes the rows already there; it needs no object of 0025 and up", () => {
  const d1 = before();
  const db = d1.db;
  const item = Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (1, 'syn_src', 'TST', 'https://example.com/lx/1', 'Synthetic item', '2026-03-02T14:00:00.000Z', 1, '2026-03-02T14:00:00.000Z', 'pending')`).run().lastInsertRowid);
  const ins = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, dup_of, graded_at)
    VALUES (?, 'TST', ?, 'r-test', 'm', ?, ?, 'Synthetic why.', 1, 0.8, '[]', ?, ?)`);
  const lead = Number(ins.run(item, "syn_run_1", 92, "lead", null, "2026-03-02T15:00:00.000Z").lastInsertRowid);
  const dup = Number(ins.run(item, "syn_run_2", null, "duplicate", "77", "2026-03-02T16:00:00.000Z").lastInsertRowid);
  const rows = () => d1.rows("SELECT * FROM grades ORDER BY id").map((r) => ({ ...r }));
  const was = rows();
  d1.exec(SQL);
  assert.deepEqual(rows(), was, "rows unchanged");
  assert.deepEqual(d1.rows("SELECT id FROM grades INDEXED BY idx_grades_band_graded WHERE band = 'lead' AND graded_at >= ''").map((r) => r.id), [lead]);
  assert.deepEqual(d1.rows("SELECT id FROM grades INDEXED BY idx_grades_dup_of WHERE dup_of = '77'").map((r) => r.id), [dup]);
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM grades INDEXED BY idx_grades_dup_of WHERE dup_of IS NOT NULL")[0].n, 1, "the partial index holds only rows with dup_of");
  // Independent of 0025-0030: it applies on 0001-0024 alone and gives the same two indexes.
  const small = built([...UP_TO_0024, MIGRATION]);
  assert.deepEqual(small.rows("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_grades_band_graded', 'idx_grades_dup_of') ORDER BY name").map((r) => r.name),
    ["idx_grades_band_graded", "idx_grades_dup_of"]);
});

test("the migration text holds shapes only, no data", () => {
  assert.doesNotMatch(SQL, /https?:\/\//, "no URL");
  assert.doesNotMatch(SQL, /@/, "no email");
  assert.doesNotMatch(SQL, /\b[0-9a-f]{12,}\b/i, "no digest");
  assert.doesNotMatch(SQL.replace(/^-- 0031:/, ""), /\b\d{2,}\b/, "no number");
  assert.doesNotMatch(SQL, /'/, "no literal value");
});

test("LX-2: 0031 applies twice without error (IF NOT EXISTS) and the second apply changes nothing", () => {
  const d1 = after();
  const once = schema(d1);
  d1.exec(SQL);
  assert.deepEqual(schema(d1), once);
});

test("LX-3: 0031 applies after phase 4's 0027 column changes, and those changes still apply after 0031", () => {
  const a = built(UP_TO_0024);
  a.exec(STAND_IN_0027);
  a.exec(SQL);
  const b = built(UP_TO_0024);
  b.exec(SQL);
  b.exec(STAND_IN_0027);
  const cols = (d1, t) => d1.rows(`SELECT name FROM pragma_table_info('${t}') ORDER BY cid`).map((r) => r.name);
  for (const d1 of [a, b]) {
    for (const t of ["feedback", "aux_feedback"]) assert.deepEqual(cols(d1, t).slice(-2), ["owner_score", "undo_of"], t);
    assert.equal(d1.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name IN ('idx_grades_band_graded', 'idx_grades_dup_of')")[0].n, 2);
  }
  assert.deepEqual(schema(a).filter((o) => o.name in INDEXES), schema(b).filter((o) => o.name in INDEXES));
});

// The archive's scan (GL-B3) in its three driver forms, and the item record's duplicate
// read (GL-B2). Copies until those PRs land.
const KEY = "g.graded_at <= ?1 AND (g.graded_at < ?1 OR g.id < ?2) AND g.graded_at >= ?3";
const A1 = (driver) => `SELECT g.id, g.graded_at FROM grades g WHERE ${driver}${KEY} ORDER BY g.graded_at DESC, g.id DESC LIMIT ?4`;
const A1_NONE = A1(""), A1_TICKER = A1("g.ticker = ?5 AND "), A1_BAND = A1("g.band = ?5 AND ");
const R5 = "SELECT g.id AS grade_id, g.item_id, g.ticker, g.graded_at FROM grades g WHERE g.dup_of = ?1 AND g.universe_id = ?2 ORDER BY g.id DESC LIMIT 21";
// The band scan with literal bounds, as a read-only check would run it by hand.
const LIVE_BAND = "SELECT g.id, g.graded_at FROM grades g WHERE g.band = 'lead' AND g.graded_at <= '9999' AND (g.graded_at < '9999' OR g.id < 0) AND g.graded_at >= '' ORDER BY g.graded_at DESC, g.id DESC LIMIT 51";

test("LX-4: the archive scans read covering indexes (graded_at, ticker + graded_at, band + graded_at) with no SCAN and no temp B-tree; the duplicate read uses idx_grades_dup_of", () => {
  const db = after().db;
  const want = [
    ["A1 no filter", A1_NONE, /^SEARCH g USING COVERING INDEX idx_grades_graded_at \(graded_at>\? AND graded_at<\?\)$/],
    ["A1 ticker", A1_TICKER, /^SEARCH g USING COVERING INDEX idx_grades_ticker_graded \(ticker=\? AND graded_at>\? AND graded_at<\?\)$/],
    ["A1 band", A1_BAND, /^SEARCH g USING COVERING INDEX idx_grades_band_graded \(band=\? AND graded_at>\? AND graded_at<\?\)$/],
    ["live band check", LIVE_BAND, /^SEARCH g USING COVERING INDEX idx_grades_band_graded \(band=\? AND graded_at>\? AND graded_at<\?\)$/],
    ["R5 duplicates", R5, /^SEARCH g USING INDEX idx_grades_dup_of \(dup_of=\?\)$/],
  ];
  for (const [name, sql, first] of want) {
    const lines = planLines(db, sql);
    assert.match(lines[0], first, `${name}: ${lines.join(" | ")}`);
    assert.deepEqual(scans(lines), [], `${name}: no SCAN`);
    assert.doesNotMatch(lines.join("\n"), /TEMP B-TREE/, `${name}: the order comes from the index`);
  }
  // Before 0031 the band scan walks the graded_at index and tests the band row by row
  // (unbounded for a rare band), and the duplicate read scans the table: why the file exists.
  const old = before().db;
  assert.match(planLines(old, A1_BAND)[0], /^SEARCH g USING INDEX idx_grades_graded_at \(graded_at>\? AND graded_at<\?\)$/);
  assert.deepEqual(scans(planLines(old, R5)), ["g"]);
});

test("LX-4: the archive scans return the right synthetic rows, newest first, through the new indexes", () => {
  const d1 = after();
  const db = d1.db;
  const item = Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (1, 'syn_src', 'TST', 'https://example.com/lx/1', 'Synthetic item', '2026-03-02T14:00:00.000Z', 1, '2026-03-02T14:00:00.000Z', 'pending')`).run().lastInsertRowid);
  const ins = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, dup_of, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'Synthetic why.', 1, 0.8, '[]', ?, ?)`);
  const at = (h) => `2026-03-02T${String(h).padStart(2, "0")}:00:00.000Z`;
  const g1 = Number(ins.run(item, "TST", "syn_run_1", 92, "lead", null, at(15)).lastInsertRowid);
  const g2 = Number(ins.run(item, "TS2", "syn_run_1", 75, "digest", null, at(15)).lastInsertRowid);
  const g3 = Number(ins.run(item, "TST", "syn_run_2", 95, "lead", null, at(16)).lastInsertRowid);
  const g4 = Number(ins.run(item, "TST", "syn_run_3", null, "duplicate", String(item), at(17)).lastInsertRowid);
  const top = "9999-12-31T23:59:59.999Z";
  assert.deepEqual(d1.rows(A1_NONE, top, 0, "", 51).map((r) => r.id), [g4, g3, g2, g1]);
  assert.deepEqual(d1.rows(A1_TICKER, top, 0, "", 51, "TST").map((r) => r.id), [g4, g3, g1]);
  assert.deepEqual(d1.rows(A1_BAND, top, 0, "", 51, "lead").map((r) => r.id), [g3, g1]);
  assert.deepEqual(d1.rows(A1_BAND, at(15), g1 + 1, "", 51, "lead").map((r) => r.id), [g1], "the keyset cursor continues below (graded_at, id)");
  assert.deepEqual(d1.rows(R5, String(item), "u1").map((r) => r.grade_id), [g4]);
  assert.deepEqual(d1.rows(R5, String(item), "u2"), [], "another universe's rows are not read");
});

test("LX-5: with the indexes present a grade insert, an insert with dup_of and the pointer update succeed", () => {
  const d1 = after();
  const db = d1.db;
  const item = Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (2, 'syn_src', 'TST', 'https://example.com/lx/2', 'Synthetic item', '2026-03-02T14:00:00.000Z', 1, '2026-03-02T14:00:00.000Z', 'pending')`).run().lastInsertRowid);
  // The insert statement submitGrades prepares (index.js), with its 20 columns.
  const INSERT = `INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, rung, event_type, status_label, magnitude_usd, magnitude_pct,
         thesis_drivers, why, note_hook, confidence, read_source, flags, dup_of, graded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const POINT = "UPDATE items SET state='graded', grade_id=(SELECT MAX(id) FROM grades WHERE item_id=?1 AND ticker=?2), claim_id=NULL, claimed_until=NULL WHERE id=?1";
  const a = db.prepare(INSERT).run(item, "TST", "syn_run_1", "r-test", "m", 80, "digest", null, null, null, null, null, "[]", "Synthetic why.", null, 0.8, 1,
    '["reason:material"]', null, "2026-03-02T15:00:00.000Z");
  assert.equal(Number(a.changes), 1);
  const b = db.prepare(INSERT).run(item, "TST", "syn_run_2", "r-test", "m", null, "duplicate", null, null, null, null, null, "[]", "Synthetic why.", null, 0.8, 1,
    '["reason:duplicate"]', "1", "2026-03-02T16:00:00.000Z");
  assert.equal(Number(b.changes), 1);
  assert.equal(Number(db.prepare(POINT).run(item, "TST").changes), 1);
  assert.equal(d1.rows("SELECT grade_id FROM items WHERE id = ?", item)[0].grade_id, Number(b.lastInsertRowid));
  // Two grades with the same band, time and dup_of: the indexes are not unique.
  db.prepare(INSERT).run(item, "TS2", "syn_run_2", "r-test", "m", null, "duplicate", null, null, null, null, null, "[]", "Synthetic why.", null, 0.8, 1,
    '["reason:duplicate"]', "1", "2026-03-02T16:00:00.000Z");
  assert.equal(d1.rows("SELECT COUNT(*) AS n FROM grades INDEXED BY idx_grades_dup_of WHERE dup_of = '1'")[0].n, 2);
  assert.equal(d1.rows("PRAGMA integrity_check")[0].integrity_check, "ok");
});

// --- BR-1: the stored brief does not change -----------------------------------------------------
const BR_COVERED = { tickers: ["TST", "TS2"] };
const BR_REL = loadRelations({
  relations: { basis: "files", peers: {}, rivals: {}, key_accounts: {} }, version: "rel-test",
  covered: { tickers: ["TST", "TS2"], counterparty: {} }, aux: { sources: {} }, match: {}, industry: {}, isRecordSource: () => false,
});
const BR_NOW = Date.parse("2026-01-06T12:05:00Z");      // a Tuesday, 07:05 EST
function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
}
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
// 400 coverage items and 600 aux items, with regrades and cross-ticker grades. Grades are
// inserted, never updated; only the item pointer moves.
function briefFixture(d1) {
  const rnd = lcg(12345);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const db = d1.db;
  const insI = db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, role)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'pending', ?)`);
  const insG = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, graded_at, event_type)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'Synthetic why.', 1, 0.8, '[]', ?, 'order')`);
  for (let k = 1; k <= 400; k++) {
    const seen = BR_NOW - Math.floor(rnd() * 40 * 3_600_000);
    const t = pick(BR_COVERED.tickers);
    const id = Number(insI.run(k, `syn_${k % 17}`, t, `https://example.com/c/${k}`, `Synthetic ${k}`, rnd() < 0.2 ? null : iso(seen - 3_600_000), iso(seen), iso(seen),
      rnd() < 0.2 ? "rival" : null).lastInsertRowid);
    const n = 1 + Math.floor(rnd() * 2);
    let last = null;
    for (let j = 0; j < n; j++) {
      const s = rnd() < 0.15 ? null : Math.floor(rnd() * 101);
      last = Number(insG.run(id, t, `syn_run_${k}_${j}`, s, bandOf(s), iso(seen + (j + 1) * 600_000)).lastInsertRowid);
      if (rnd() < 0.2) { const s2 = Math.floor(rnd() * 101); insG.run(id, t === "TST" ? "TS2" : "TST", `syn_run_${k}_${j}`, s2, bandOf(s2), iso(seen + (j + 1) * 600_000)); }
    }
    if (rnd() < 0.9) db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(last, id);
  }
  const insA = db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state)
    VALUES (?, ?, ?, ?, 'private', ?, ?, ?, ?, ?, 'pending')`);
  const insAG = db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, reads_through, flags, confidence, read_source, rubric_version, model, graded_at)
    VALUES (?, ?, ?, ?, ?, 'financing', 'Synthetic why.', '[]', '["reason:material"]', 0.7, 0, 'a-test', 'm', ?)`);
  const auxBand = (s) => (s == null ? pick(["duplicate", "covered"]) : bandOf(s));
  for (let k = 1; k <= 600; k++) {
    const seen = BR_NOW - Math.floor(rnd() * 40 * 3_600_000);
    const id = Number(insA.run(10_000 + k, `syn_a${k % 23}`, `syn_ent_${k % 31}`, `Synthetic Co ${k % 31}`, `https://example.com/a/${k}`, `Synthetic aux ${k}`,
      iso(seen), iso(seen), iso(seen)).lastInsertRowid);
    const n = 1 + Math.floor(rnd() * 2);
    let last = null;
    for (let j = 0; j < n; j++) {
      const s = rnd() < 0.2 ? null : Math.floor(rnd() * 101);
      last = Number(insAG.run(id, `syn_arun_${k}_${j}`, `Synthetic Co ${k % 31}`, s, auxBand(s), iso(seen + (j + 1) * 600_000)).lastInsertRowid);
    }
    if (rnd() < 0.9) db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(last, id);
  }
  return d1;
}
function quietNews() {
  const d = new FakeD1();
  d.exec("CREATE TABLE series_points (series TEXT, subject TEXT, period TEXT, value REAL, ticker TEXT, label TEXT, observed_at TEXT, PRIMARY KEY (series, subject, period))");
  return d;
}
async function briefRun(d1) {
  briefFixture(d1);
  const sql = [];
  const env = { DB: { prepare(s) { sql.push(s); return d1.prepare(s); }, batch: (s) => d1.batch(s) }, NEWS: quietNews() };
  const out = await briefStoreTick(env, BR_COVERED, { now: BR_NOW, rel: BR_REL });
  const rows = d1.rows("SELECT universe_id, day, kind, status, attempts, window_from, window_to, built_at, counts, contents, error FROM brief_days ORDER BY day, kind")
    .map((r) => ({ ...r }));
  return { out, rows, sql, d1 };
}

test("BR-1: the stored brief is byte-identical with and without 0031, and every statement the brief build prepares keeps its plan", async () => {
  const a = await briefRun(before());
  const b = await briefRun(after());
  assert.deepEqual(b.out, a.out, "the tick result is the same");
  assert.equal(a.rows.length, 1);
  assert.equal(a.rows[0].status, "ok", "the brief was built");
  assert.ok(a.rows[0].contents.length > 5_000, "the brief holds sections");
  assert.equal(b.rows[0].contents, a.rows[0].contents, "contents byte for byte");
  assert.deepEqual(b.rows, a.rows, "the stored row");
  assert.deepEqual(b.sql, a.sql, "the same statements in the same order");
  assert.ok(a.sql.length >= 10, `the build prepares its statements (${a.sql.length})`);
  for (const s of new Set(a.sql)) assert.deepEqual(planTree(b.d1.db, s), planTree(a.d1.db, s), `plan of: ${shown(s)}`);
});

// --- LX-GR: no other plan moves -----------------------------------------------------------------
// Statements whose plan 0031 is allowed to change. Both order by (graded_at, id), a total
// order, so their rows cannot change. No grader route prepares either of them.
const ALLOW_0031 = {
  // DUP_FOLD (dup-fold.js): two app-route reads written for 0031's indexes; neither runs on a grader route.
  "dup-fold.js coverage guard rows (INDEXED BY idx_grades_band_graded)": (s) => /FROM grades g INDEXED BY idx_grades_band_graded CROSS JOIN items i ON i\.id = g\.item_id/.test(s),
  "dup-fold.js coverage fold read (idx_grades_dup_of)": (s) => /^SELECT g\.dup_of AS of_id/.test(s) && /FROM grades g JOIN items d ON d\.id = g\.item_id/.test(s),
  "delivery.js pushLeads due read (the Lead push; off without DISCORD_LEAD_WEBHOOK)": (s) =>
    /LEFT JOIN deliveries d ON d\.channel = 'lead' AND d\.item_id = g\.item_id AND d\.ticker = g\.ticker/.test(s) && /ORDER BY g\.graded_at, g\.id LIMIT \?6/.test(s),
};

async function vapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await crypto.subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const GR_NOW = Date.parse("2026-01-06T12:05:00Z");      // a Tuesday 07:05 EST: the brief store runs in this tick
const GR_MIDNIGHT = Date.parse("2026-01-07T00:02:00Z"); // the once-a-day story-orphan tick
const HOUR = 3_600_000;

// Seeds coverage and aux rows (covered tickers from covered.json at run time), as of GR_NOW.
function grSeed(d1) {
  const [A, B, Cc] = COVERED.tickers;
  const db = d1.db;
  const rnd = lcg(99);
  const insI = db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, excerpt, excerpt_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'pending', ?, ?)`);
  const insG = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, dup_of, graded_at, event_type)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'Synthetic why.', 1, 0.8, '["reason:material"]', ?, ?, 'order')`);
  const point = db.prepare("UPDATE items SET state = 'graded', grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2) WHERE id = ?1");
  for (let k = 1; k <= 60; k++) {
    const own = [A, B, Cc, "TSTX"][k % 4];
    const seen = GR_NOW - (k % 3 === 0 ? 30 : 2) * HOUR - k * 60_000;
    const id = Number(insI.run(k, `syn_src_${k % 5}`, own, `https://example.com/gr/${k}`, `Synthetic item ${k}`, iso(seen - HOUR), iso(seen), iso(seen),
      k % 2 ? "Synthetic stored text." : null, k % 2 ? "ok" : null).lastInsertRowid);
    if (k > 45) continue;                                   // pending rows for the claims
    const s = k % 7 === 0 ? null : k % 5 === 0 ? 95 : Math.floor(rnd() * 90);
    insG.run(id, own, `syn_run_${k}`, s, bandOf(s), s == null ? String(Math.max(1, id - 1)) : null, iso(seen + 600_000));
    if (k % 3 === 0) { const s2 = Math.floor(rnd() * 100); insG.run(id, own === A ? B : A, `syn_run_${k}`, s2, bandOf(s2), null, iso(seen + 600_000)); }
    if (k % 4 === 0) { const s3 = 91 + (k % 9); insG.run(id, own, `syn_run_${k}b`, s3, bandOf(s3), null, iso(seen + 1_200_000)); }
    point.run(id, own);
  }
  const insA = db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state)
    VALUES (?, ?, 'syn_entity', 'Synthetic Co', 'private', ?, ?, ?, ?, ?, 'pending')`);
  const insAG = db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, reads_through, flags, confidence, read_source, rubric_version, model, graded_at)
    VALUES (?, ?, 'Synthetic Co', ?, ?, 'financing', 'Synthetic why.', '[]', '["reason:material"]', 0.7, 0, 'a-test', 'm', ?)`);
  for (let k = 1; k <= 30; k++) {
    const seen = GR_NOW - 3 * HOUR - k * 60_000;
    const id = Number(insA.run(20_000 + k, `syn_aux_${k % 3}`, `https://example.com/gra/${k}`, `Synthetic aux ${k}`, iso(seen - HOUR), iso(seen), iso(seen)).lastInsertRowid);
    if (k > 20) continue;
    const s = 30 + k * 3;
    const g = Number(insAG.run(id, `syn_arun_${k}`, s, bandOf(s), iso(seen + 600_000)).lastInsertRowid);
    db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, id);
  }
  // Phone alerts (push.js): cursors as a run left them a minute before the first tick (every seeded row is new), and one
  // device with both For You categories on, so the cron's push statements (and the feeds' restricted For You reads) are
  // captured. Latest is off on it: the Latest fold's guard-rows read names an index 0031 makes (before 0031 it fails
  // open to another statement list), so a before/after comparison of it says nothing about 0031.
  for (const k of ["push_c_item", "push_a_item", "push_c_grade", "push_a_grade"]) db.prepare("INSERT INTO meta (key, value) VALUES (?, '0')").run(k);
  for (const k of ["push_c_rel", "push_a_rel"]) db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(k, `${iso(GR_NOW - 6 * HOUR)}|${"0".repeat(19)}`);
  db.prepare("INSERT INTO meta (key, value) VALUES ('push_seen_at', ?)").run(iso(GR_NOW - 60_000));
  const sub = Number(db.prepare(`INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at)
    VALUES ('user:owner', 'https://fcm.googleapis.com/fcm/send/synthetic-endpoint-lx', 'k', 'a', 'google', ?)`).run(iso(GR_NOW - 24 * HOUR)).lastInsertRowid);
  for (const c of ["coverage_latest", "aux_latest"]) db.prepare("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (?, ?, 0, ?)").run(sub, c, iso(GR_NOW - 24 * HOUR));
  return d1;
}
function grNews() {
  const d = new FakeD1();
  d.exec(`CREATE TABLE items (source_key TEXT NOT NULL, url TEXT NOT NULL, title TEXT, published TEXT, category TEXT, first_seen TEXT NOT NULL,
            notified INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (source_key, url));
          CREATE TABLE source_state (key TEXT PRIMARY KEY, last_polled TEXT, last_ok TEXT, last_attempt TEXT, next_poll_at TEXT,
            fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT);
          CREATE TABLE series_points (series TEXT, subject TEXT, period TEXT, value REAL, ticker TEXT, label TEXT, observed_at TEXT, PRIMARY KEY (series, subject, period));`);
  return d;
}

// Runs the grader routes, the app routes and two full 5-minute cron ticks against a recording
// D1 with a fixed clock and no network (every fetch answers 404 from a stub). Returns the
// statements prepared, by phase.
async function capture(d1, keys) {
  grSeed(d1);
  const seen = { grader: [], app: [], cron: [] };
  let phase = "grader";
  const DB = { prepare(sql) { seen[phase].push(sql); return d1.prepare(sql); }, batch: (s) => d1.batch(s) };
  const env = { DB, NEWS: grNews(), ...TOKENS, ...keys, PUSH_ENABLED: "1", DISCORD_LEAD_WEBHOOK: "https://example.com/syn-lead-hook" };
  const [A, B] = COVERED.tickers;
  const saved = { now: Date.now, fetch: globalThis.fetch, log: console.log, error: console.error, warn: console.warn };
  let clock = GR_NOW;
  const fetches = [];
  Date.now = () => clock;
  globalThis.fetch = async (u) => { fetches.push(String(u)); return new Response("{}", { status: 404, headers: { "content-type": "application/json" } }); };
  console.log = console.error = console.warn = () => {};
  const call = (role, method, path, body) => request(worker, env, method, path, { role, body });
  try {
    // Grader routes, with the grader token, as a grading run calls them.
    const claim = await call("grader", "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_lx", model: "m" });
    assert.equal(claim.status, 200);
    const items = claim.body.items || [];
    assert.ok(items.length >= 3, `the claim holds pending rows (${items.length})`);
    const g = (item_id, over = {}) => ({ item_id, score: 80, why: "Synthetic why.", read_source: true, confidence: 0.7, flags: ["reason:material"], ...over });
    const other = (t) => (t === A ? B : A);
    const grades = await call("grader", "POST", "/v1/grades", { claim_id: claim.body.claim_id, run_id: "syn_run_lx", model: "m", grades: [
      g(items[0].item_id, { score: 95 }),
      g(`${items[0].item_id}#${other(items[0].ticker)}`, { score: 72 }),
      g(items[1].item_id, { score: null, band: "duplicate", flags: ["reason:duplicate"], dup_of: String(items[0].item_id) }),
      ...items.slice(2).map((it) => g(it.item_id, { score: 55 })),
    ] });
    assert.equal(grades.status, 200);
    assert.ok(grades.body.accepted >= 3, `grades accepted (${grades.body.accepted})`);
    for (const p of ["/v1/labels", `/v1/recent?ticker=${encodeURIComponent(A)}`, "/v1/stats", "/v1/rubric", `/v1/rubric/${encodeURIComponent(A)}`, "/v1/rubric/peers",
      "/v1/rubric/aux", "/v1/aux/recent", "/v1/aux/recent?entity=Synthetic%20Co", "/v1/aux/labels"]) {
      assert.equal((await call("grader", "GET", p)).status, 200, shown(p));
    }
    const aux = await call("grader", "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_arun_lx", model: "m" });
    assert.equal(aux.status, 200);
    const auxItems = aux.body.items || [];
    assert.ok(auxItems.length >= 2, `the aux claim holds pending rows (${auxItems.length})`);
    const auxGrades = await call("grader", "POST", "/v1/aux/grades", { claim_id: aux.body.claim_id, run_id: aux.body.run_id, model: "m",
      grades: auxItems.map((it, n) => ({ item_id: it.item_id, entity: "Synthetic Co", score: 50 + n, event_type: "financing", why: "Synthetic why.", reads_through: [],
        confidence: 0.6, read_source: true, dup_of: null, covered_ticker: null, flags: ["reason:material"] })) });
    assert.equal(auxGrades.status, 200);
    const hc = await call("grader", "POST", "/v1/headlines/claim", { limit: 10 });
    assert.equal(hc.status, 200);
    const hItems = hc.body.items || [];
    assert.ok(hItems.length >= 1, "the headline claim holds rows");
    assert.equal((await call("grader", "POST", "/v1/headlines", { claim_id: hc.body.claim_id,
      headlines: hItems.slice(0, 3).map((it) => ({ kind: it.kind, item_id: it.item_id, headline: "Synthetic headline", tag: "news" })) })).status, 200);
    assert.equal((await call("grader", "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_lx" })).status, 200);
    await call("grader", "POST", "/v1/replay/grades", { claim_id: "syn_claim", run_id: "syn_run_lx", grades: [] });

    // App routes, with the app token (labels first, so the label reads have rows).
    phase = "app";
    assert.equal((await call("app", "POST", "/v1/feedback", { item_id: items[0].item_id, label: "high" })).status, 200);
    assert.equal((await call("app", "POST", "/v1/aux/feedback", { item_id: auxItems[0].item_id, label: "medium" })).status, 200);
    for (const p of ["/v1/feed", `/v1/feed?ticker=${encodeURIComponent(A)}`, `/v1/feed?ticker=${encodeURIComponent(B)}&order=newest&include_duplicates=1&include_skipped=1&include_held=1`,
      "/v1/feed?min_score=70", "/v1/feed?order=newest&min_score=60&limit=5", "/v1/feed?sort=to_label", "/v1/feed?unlabeled=1&before_id=40",
      "/v1/aux/feed", "/v1/aux/feed?order=newest&min_score=60", "/v1/aux/feed?entity=Synthetic%20Co", "/v1/aux/feed?sort=to_label",
      "/v1/ops", "/v1/stats", "/v1/brief", `/v1/company?ticker=${encodeURIComponent(A)}`]) {
      assert.equal((await call("app", "GET", p)).status, 200, shown(p));
    }

    // Two full 5-minute cron ticks: 07:05 ET on a weekday (the brief store runs) and the
    // 00:00-00:04 UTC tick (story orphans).
    phase = "cron";
    for (const t of [GR_NOW, GR_MIDNIGHT]) {
      clock = t;
      const waits = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: t }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    }
  } finally {
    Date.now = saved.now;
    globalThis.fetch = saved.fetch;
    console.log = saved.log;
    console.error = saved.error;
    console.warn = saved.warn;
  }
  return { seen, fetches };
}

test("LX-GR: every statement of a cron tick, the grader routes and the app routes keeps its plan with 0031, except the named allow-list", async () => {
  const keys = await vapidKeys();
  const was = before(), now = after();
  const a = await capture(was, keys);
  const b = await capture(now, keys);
  for (const p of Object.keys(a.seen)) assert.deepEqual(b.seen[p], a.seen[p], `${p}: the same statements in the same order with and without 0031`);
  assert.ok(a.fetches.every((u) => !/discord/i.test(u)), "no Discord host is ever fetched");
  const all = new Set([...a.seen.grader, ...a.seen.app, ...a.seen.cron]);
  // The phone-alert stage ran its whole path in the cron: a restricted feed read and an alert row.
  assert.ok(a.seen.cron.some((s) => s.includes("i.id IN (SELECT value FROM json_each(?))")), "the push stage asked a feed");
  assert.ok(a.seen.cron.some((s) => s.startsWith("INSERT INTO push_alerts")), "the push stage decided an alert");
  assert.ok(new Set(a.seen.grader).size >= 30, `grader routes captured (${new Set(a.seen.grader).size})`);
  assert.ok(new Set(a.seen.app).size >= 50, `app routes captured (${new Set(a.seen.app).size})`);
  assert.ok(new Set(a.seen.cron).size >= 45, `the cron ticks captured (${new Set(a.seen.cron).size})`);
  const allowedBy = (s) => Object.entries(ALLOW_0031).find(([, f]) => f(s))?.[0] ?? null;
  const changed = [];
  for (const s of all) {
    const pa = planTree(was.db, s), pb = planTree(now.db, s);
    if (JSON.stringify(pa) === JSON.stringify(pb) || allowedBy(s)) continue;
    changed.push(`${shown(s)}\n  before: ${pa.join(" | ")}\n  after:  ${pb.join(" | ")}`);
  }
  assert.deepEqual(changed, [], "a plan outside the allow-list changed");
  // The allow-list names real statements of this capture, and no grader route prepares one.
  for (const label of Object.keys(ALLOW_0031)) assert.ok([...all].some((s) => ALLOW_0031[label](s)), `captured: ${label}`);
  for (const s of new Set(a.seen.grader)) assert.equal(allowedBy(s), null, `a grader-route statement is on the allow-list: ${shown(s)}`);
  // The two grader-visible reads with no total order (recent, by_band of /v1/stats) were captured and kept their plans.
  // recent: today's statement, or with coverage_program keys in the catalog the program form (program-news.js programRecentSql).
  const recent = [...all].find((s) => /FROM items i JOIN grades g ON g\.id = i\.grade_id\s+WHERE i\.ticker = \? AND i\.nm_first_seen >= \? AND NOT \(i\.state = 'skipped' AND i\.skip_reason IN \('rival_no_key_account', 'not_named'\)\) ORDER BY i\.nm_first_seen DESC LIMIT \?/.test(s)
    || /FROM items i JOIN grades g ON g\.id = CASE WHEN i\.ticker = \?1 THEN i\.grade_id ELSE [\s\S]*\s+WHERE \(i\.ticker = \?1 OR i\.source_key IN \(SELECT value FROM json_each\('\[[^']*\]'\)\)\) AND i\.nm_first_seen >= \?2 AND NOT \(i\.state = 'skipped' AND i\.skip_reason IN \('rival_no_key_account', 'not_named'\)\) ORDER BY i\.nm_first_seen DESC LIMIT \?3/.test(s));
  const byBand = [...all].find((s) => /^SELECT g\.band, COUNT\(\*\) AS n FROM items i JOIN grades g ON g\.id = i\.grade_id WHERE i\.ticker IN .* GROUP BY g\.band$/.test(s));
  for (const [label, s] of [["recent", recent], ["stats by_band", byBand]]) {
    assert.ok(s, `${label} captured`);
    assert.deepEqual(planTree(now.db, s), planTree(was.db, s), `${label} plan`);
  }
  // No statistics table: every plan above is the default planner's (nothing here runs ANALYZE).
  for (const d1 of [was, now]) assert.equal(d1.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'sqlite_stat%'")[0].n, 0);
});
