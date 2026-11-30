// Grade ledger (GL-B2): the item record, worker/src/item-record.js and GET /v1/item.
// IR-1..IR-14: every grade with its status, every label, the twin in the other pipeline, history,
// quoting, a dropped ticker, the universe (per statement), bad input, auth, read-only, schema
// growth and failures, malformed JSON, no silent cap and hidden_by; plus a source check that
// index.js calls itemRoute only inside its own case. Synthetic rows only (TST, TS2, TSTX,
// example.com, syn_*). Grades and labels are inserted, never updated (the seal); a covered ticker,
// where the Worker's bundled list matters, is picked from covered.json at run time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { D1 } from "./helpers/d1.js";
import { loadWorkerModule, TOKENS, spyDb } from "./helpers/portal.js";
import { loadItemRecord, RECORD_CAPS } from "../worker/src/item-record.js";

const SRC = new URL("../worker/src/", import.meta.url);
const COV = JSON.parse(readFileSync(new URL("covered.json", SRC), "utf8"));
const COVERED_T = COV.tickers.find((t) => /^[A-Z]{3,5}$/.test(t));
const { worker, imp } = await loadWorkerModule();
const { MUTED_SQL } = await imp("tuning.js");
const TICKERS = ["TST", "TS2"];
const NOW = Date.parse("2026-06-02T15:00:00.000Z");
const at = (min) => new Date(NOW - min * 60_000).toISOString();

// --- Synthetic rows (this file's own helpers) ------------------------------------------------------
let nm = 70_000;
function item(db, o = {}) {
  const r = { ticker: "TST", source_key: "syn_src", title: "Synthetic title", published: at(900), seen: at(800), state: "pending", skip_reason: null,
    role: null, universe: "u1", story_of: null, admit: null, released_at: null, excerpt: null, excerpt_status: null, nm_rowid: ++nm, attempts: 1, ...o };
  return Number(db.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, admit, released_at, story_of, universe_id)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`).run(r.nm_rowid, r.source_key, r.ticker, `https://example.com/syn/${r.nm_rowid}`,
    r.title, r.published, r.seen, r.seen, r.state, r.skip_reason, r.attempts, r.role, r.excerpt, r.excerpt_status, r.admit, r.released_at, r.story_of, r.universe).lastInsertRowid);
}
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
// Inserts a coverage grade; an own-ticker u1 grade becomes the pointer as submitGrades sets it.
function grade(db, itemId, o = {}) {
  const own = db.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const g = { ticker: own, run: "syn_run_1", score: 72, why: "Synthetic why", flags: '["reason:material"]', drivers: "[]", dup_of: null, at: at(100),
    universe: "u1", rung: null, model: "syn-model", rubric: "r-syn", note_hook: null, ...o };
  const band = g.band ?? bandOf(g.score);
  const id = Number(db.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, rung, event_type, why, note_hook,
      confidence, read_source, flags, thesis_drivers, dup_of, graded_at, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'contract', ?, ?, 0.7, 1, ?, ?, ?, ?, ?)`)
    .run(itemId, g.ticker, g.run, g.rubric, g.model, g.score, band, g.rung, g.why, g.note_hook, g.flags, g.drivers, g.dup_of, g.at, g.universe).lastInsertRowid);
  if (g.ticker === own && g.universe === "u1" && g.pointer !== false) {
    db.db.prepare("UPDATE items SET state = 'graded', grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2 AND universe_id = 'u1') WHERE id = ?1")
      .run(itemId, own);
  }
  return id;
}
function auxItem(db, o = {}) {
  const r = { source_key: "syn_aux_src", entity_key: "synthwing", entity_name: "Synthwing", title: "Synthetic aux title", seen: at(800), state: "pending",
    skip_reason: null, universe: "u1", nm_rowid: ++nm, story_of: null, coverage_subject: 0, excerpt: null, page_excerpt: null, page_status: null, ...o };
  return Number(db.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject, excerpt, excerpt_status, page_excerpt, page_status, story_of, universe_id)
    VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`).run(r.nm_rowid, r.source_key, r.entity_key, r.entity_name,
    `https://example.com/syn/a/${r.nm_rowid}`, r.title, at(900), r.seen, r.seen, r.state, r.skip_reason, r.coverage_subject, r.excerpt, r.excerpt ? "ok" : null,
    r.page_excerpt, r.page_status, r.story_of, r.universe).lastInsertRowid);
}
function auxGrade(db, itemId, o = {}) {
  const g = { run: "syn_aux_run_1", score: 64, band: undefined, why: "Synthetic aux why", flags: '["reason:material"]', reads: "[]", dup_of: null, at: at(90),
    universe: "u1", ...o };
  const id = Number(db.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
      confidence, read_source, dup_of, rubric_version, model, graded_at, universe_id) VALUES (?, ?, 'Synthwing', NULL, ?, ?, 'contract', ?, ?, ?, 0.6, 1, ?, 'a-syn', 'syn-model', ?, ?)`)
    .run(itemId, g.run, g.score, g.band ?? bandOf(g.score), g.why, g.reads, g.flags, g.dup_of, g.at, g.universe).lastInsertRowid);
  if (g.universe === "u1" && g.pointer !== false) db.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (db, itemId, lbl, ticker, gradeId, o = {}) => Number(db.db.prepare(`INSERT INTO feedback (item_id, label, note, grade_id, ticker, reason, created_at, universe_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(itemId, lbl, o.note ?? "Synthetic note", gradeId, ticker, o.reason ?? null, o.at ?? at(50), o.universe ?? "u1").lastInsertRowid);
const auxLabel = (db, itemId, lbl, gradeId, o = {}) => Number(db.db.prepare(`INSERT INTO aux_feedback (item_id, grade_id, label, note, reason, created_at, universe_id)
  VALUES (?, ?, ?, ?, ?, ?, ?)`).run(itemId, gradeId, lbl, o.note ?? "Synthetic aux note", o.reason ?? null, o.at ?? at(40), o.universe ?? "u1").lastInsertRowid);
const auditRow = (db, kind, target, o = {}) => db.db.prepare(`INSERT INTO audit_log (universe_id, at, actor, via, action, target_kind, target_id)
  VALUES (?, ?, ?, 'token', ?, ?, ?)`).run(o.universe ?? "u1", o.at ?? at(30), o.actor ?? "app", o.action ?? "label", kind, target);

const record = (db, kind, id, o = {}) => loadItemRecord(db, { kind, id, tickers: TICKERS, muted: MUTED_SQL, universe: "u1", ...o });
const byId = (rows) => Object.fromEntries(rows.map((g) => [g.grade_id, g]));

// The fixture of IR-1 / IR-2: a regraded TST item with cross-ticker grades and a duplicate-band grade.
function regraded(db) {
  const other = item(db, { title: "Synthetic canonical" });
  const id = item(db);
  const g1 = grade(db, id, { run: "syn_r1", score: 61, at: at(300) });
  const g2 = grade(db, id, { run: "syn_r1", ticker: "TS2", score: 55, at: at(300) });
  const g3 = grade(db, id, { run: "syn_r1", ticker: "TSTX", score: 48, at: at(300) });
  const g4 = grade(db, id, { run: "syn_r2", score: null, band: "duplicate", dup_of: String(other), at: at(200) });
  const g5 = grade(db, id, { run: "syn_r2", ticker: "TS2", score: 66, at: at(200) });
  return { id, other, g1, g2, g3, g4, g5 };
}

// --- IR-1 .. IR-3 ------------------------------------------------------------------------------------
test("IR-1: every grade of the item, newest first, with its status (regrade, carried and dropped cross-ticker grades, a duplicate)", async () => {
  const db = new D1();
  const f = regraded(db);
  const rec = await record(db, "coverage", f.id);
  assert.deepEqual(rec.grades.map((g) => g.grade_id), [f.g5, f.g4, f.g3, f.g2, f.g1], "every grade, newest first");
  const s = Object.fromEntries(rec.grades.map((g) => [g.grade_id, g.status]));
  assert.deepEqual(s, { [f.g1]: "superseded", [f.g2]: "superseded", [f.g3]: "retracted", [f.g4]: "current", [f.g5]: "current" });
  const g = byId(rec.grades);
  assert.equal(g[f.g4].band, "duplicate");
  assert.equal(g[f.g4].dup_of, String(f.other));
  assert.deepEqual([g[f.g4].primary, g[f.g5].primary, g[f.g3].primary], [true, false, false]);
  for (const x of rec.grades) {
    assert.equal(x.pipeline, "coverage");
    assert.equal(x.rubric_version, "r-syn");
    assert.equal(x.model, "syn-model");
    assert.ok(x.run_id && x.graded_at);
    assert.equal(x.input, null);
  }
  assert.equal(rec.now.current_grade_id, f.g4);
  assert.equal(rec.stamps, "not_recorded");
  assert.deepEqual(rec.truncated, { grades: false, labels: false });
  assert.equal(rec.history.recorded, "current state only");
  assert.deepEqual(rec.hidden_by, ["duplicate"]);
});

test("IR-2: every label, newest first, with grade_id and time (two on one ticker, one on another)", async () => {
  const db = new D1();
  const f = regraded(db);
  const l1 = label(db, f.id, "medium", "TST", f.g1, { at: at(250) });
  const l2 = label(db, f.id, "high", "TST", f.g4, { at: at(150), reason: "missed_detail" });
  const l3 = label(db, f.id, "noise", "TS2", f.g5, { at: at(100) });
  const rec = await record(db, "coverage", f.id);
  assert.deepEqual(rec.labels.map((l) => l.feedback_id), [l3, l2, l1]);
  assert.deepEqual(rec.labels[1], { feedback_id: l2, pipeline: "coverage", label: "high", reason: "missed_detail", note: "Synthetic note", grade_id: f.g4,
    ticker: "TST", created_at: at(150) });
  assert.equal(rec.labels[2].grade_id, f.g1);
});

test("IR-3: the twin in the other pipeline, both ways", async () => {
  const db = new D1();
  const id = item(db, { nm_rowid: 81_001 });
  const g = grade(db, id, { score: 77 });
  label(db, id, "high", "TST", g);
  const a = auxItem(db, { nm_rowid: 81_001 });
  const ag1 = auxGrade(db, a, { run: "syn_aux_r1", score: 40 });
  const ag2 = auxGrade(db, a, { run: "syn_aux_r2", score: 58 });
  const al = auxLabel(db, a, "medium", ag2);
  const cov = await record(db, "coverage", id);
  assert.equal(cov.twin.kind, "aux");
  assert.equal(cov.twin.item_id, a);
  assert.deepEqual(cov.twin.grades.map((x) => [x.grade_id, x.status, x.pipeline]), [[ag2, "current", "aux"], [ag1, "superseded", "aux"]]);
  assert.deepEqual(cov.twin.labels.map((x) => x.feedback_id), [al]);
  assert.deepEqual(cov.twin.truncated, { grades: false, labels: false });
  for (const k of ["entity", "covered_ticker", "reads_through"]) assert.ok(k in cov.twin.grades[0], k);
  for (const k of ["ticker", "rung", "note_hook"]) assert.ok(!(k in cov.twin.grades[0]), k);
  const ax = await record(db, "aux", a);
  assert.equal(ax.kind, "aux");
  assert.deepEqual(ax.grades.map((x) => x.grade_id), [ag2, ag1]);
  assert.equal(ax.twin.kind, "coverage");
  assert.equal(ax.twin.item_id, id);
  assert.deepEqual(ax.twin.grades.map((x) => [x.grade_id, x.status, x.primary]), [[g, "current", true]]);
  assert.equal(ax.twin.labels[0].ticker, "TST");
  const lone = item(db);
  assert.equal((await record(db, "coverage", lone)).twin, null, "no twin");
});

// --- IR-4 .. IR-6 ------------------------------------------------------------------------------------
test("IR-4: history: story_of, story copies (cap 20), graded duplicates, audit lines of both target forms and no neighbour's", async () => {
  const db = new D1();
  const canon = item(db, { title: "Synthetic canonical" });
  const id = item(db, { story_of: canon });
  grade(db, id, { score: 70 });
  const copies = [];
  for (let k = 0; k < 21; k++) copies.push(item(db, { story_of: id, state: "skipped", skip_reason: "story_dup" }));
  const dupItem = item(db);
  const dg = grade(db, dupItem, { score: null, band: "duplicate", dup_of: String(id) });
  auditRow(db, "coverage_item", `${id}:TST`, { at: at(20), action: "label" });
  auditRow(db, "coverage_item", String(id), { at: at(10), action: "left_out_grade" });
  for (const t of [`${id}0`, `${id}1`, `${id}0:TST`, `${id}1:TST`, `${id}`]) {
    auditRow(db, t === String(id) ? "aux_item" : "coverage_item", t, { actor: "neighbour" });
  }
  const rec = await record(db, "coverage", id);
  const h = rec.history;
  assert.equal(h.story_of, canon);
  assert.equal(h.story_copies.length, 20);
  assert.equal(h.story_copies_more, true);
  assert.deepEqual(h.story_copies.map((c) => c.item_id), copies.slice(0, 20));
  assert.deepEqual(h.story_copies[0], { item_id: copies[0], state: "skipped", skip_reason: "story_dup", first_seen: at(800) });
  assert.deepEqual(h.graded_duplicates, [{ item_id: dupItem, grade_id: dg, ticker: "TST", graded_at: at(100) }]);
  assert.equal(h.graded_duplicates_more, false);
  assert.deepEqual(h.audit.map((a) => a.action), ["left_out_grade", "label"], "both target forms, newest first");
  assert.ok(h.audit.every((a) => a.actor === "app"), "no neighbour's audit row");
  assert.deepEqual(Object.keys(h.audit[0]), ["at", "actor", "via", "action"]);
  assert.equal(h.audit_more, false);
});

test("IR-5: quoting: a 420-character snippet and the length; no long field; the aux page text never appears", async () => {
  const db = new D1();
  const text = `${"a".repeat(430)} SYNMARKER ${"b".repeat(2500 - 441)}`;
  assert.equal(text.length, 2500);
  const id = item(db, { excerpt: text, excerpt_status: "ok", nm_rowid: 82_001 });
  grade(db, id);
  const a = auxItem(db, { nm_rowid: 82_001, excerpt: "Synthetic aux excerpt", page_excerpt: `Synthetic page SYNPAGEMARK ${"c".repeat(3000)}`, page_status: "ok" });
  auxGrade(db, a);
  const rec = await record(db, "coverage", id);
  assert.equal(rec.item.text.chars, 2500);
  assert.equal(rec.item.text.snippet.length, RECORD_CAPS.snippet);
  assert.equal(rec.item.text.snippet, text.slice(0, 420));
  const body = JSON.stringify(rec);
  assert.ok(!body.includes("SYNMARKER"), "nothing past character 420");
  const ax = await record(db, "aux", a);
  assert.ok(!JSON.stringify(ax).includes("SYNPAGEMARK"), "page_excerpt text is never returned");
  assert.equal(ax.item.page.status, "ok");
  assert.equal(ax.item.page.chars, 3027);
  const long = [];
  const walk = (v, path) => {
    if (typeof v === "string" && v.length > 1000 && !/\.(why|note)$/.test(path)) long.push(path);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(rec, "rec");
  walk(ax, "ax");
  assert.deepEqual(long, []);
});

test("IR-6: a dropped ticker (TSTX): 200 data, in_universe false, grades present, hidden as not_covered", async () => {
  const db = new D1();
  const id = item(db, { ticker: "TSTX" });
  const g = grade(db, id, { score: 81 });
  const rec = await record(db, "coverage", id);
  assert.equal(rec.item.ticker, "TSTX");
  assert.equal(rec.item.in_universe, false);
  assert.deepEqual(rec.grades.map((x) => x.grade_id), [g]);
  assert.deepEqual(rec.hidden_by, ["not_covered"]);
});

// --- Route: IR-7 .. IR-9, IR-11 -----------------------------------------------------------------------
const BEARER = { app: TOKENS.APP_TOKEN, admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN };
async function get(env, path, token) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json(), headers: r.headers };
}

test("IR-7: an item of another universe is 404 with the same body as an unknown id", async () => {
  const db = new D1();
  const u2 = item(db, { universe: "u2" });
  const env = { DB: db, ...TOKENS };
  const a = await get(env, `/v1/item?kind=coverage&id=${u2}`, BEARER.app);
  const b = await get(env, "/v1/item?kind=coverage&id=999999999", BEARER.app);
  assert.equal(a.status, 404);
  assert.deepEqual(a.body, { error: "unknown item" });
  assert.deepEqual(a, { ...b, headers: a.headers });
  const ax = auxItem(db, { universe: "u2" });
  assert.deepEqual(await get(env, `/v1/item?kind=aux&id=${ax}`, BEARER.app).then((r) => [r.status, r.body]), [404, { error: "unknown item" }]);
});

test("IR-8: bad input is 400 with no prepared statement", async () => {
  const db = new D1();
  const spy = spyDb(db);
  const env = { DB: spy, ...TOKENS };
  for (const q of ["kind=x&id=1", "kind=coverage&id=abc", "kind=coverage&id=-1", "kind=coverage&id=1e3", "kind=coverage", "kind=aux&id=1234567890123",
    "id=1", "kind=Coverage&id=1", "kind=coverage&id=1.5", "kind=coverage&id="]) {
    const r = await get(env, `/v1/item?${q}`, BEARER.app);
    assert.equal(r.status, 400, q);
    assert.deepEqual(r.body, { error: "kind must be coverage or aux, id an integer" }, q);
  }
  assert.deepEqual(spy.seen, []);
});

test("IR-9: auth with a query string: no token or a wrong one 401, grader 403 (no database call); app and admin 200", async () => {
  const db = new D1();
  const id = item(db);
  grade(db, id);
  const spy = spyDb(db);
  const env = { DB: spy, ...TOKENS };
  const path = `/v1/item?kind=coverage&id=${id}`;
  assert.equal((await get(env, path, null)).status, 401);
  assert.equal((await get(env, path, "not-a-token")).status, 401);
  assert.equal((await get(env, `${path}&token=${TOKENS.APP_TOKEN}`, null)).status, 401, "a token in the query string is not read");
  const gr = await get(env, path, BEARER.grader);
  assert.equal(gr.status, 403);
  assert.deepEqual(gr.body, { error: "forbidden" });
  assert.deepEqual(spy.seen, [], "401 and 403 touch no database");
  for (const role of ["app", "admin"]) {
    const r = await get(env, path, BEARER[role]);
    assert.equal(r.status, 200, role);
    assert.equal(r.body.item_id, id);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("IR-9: the route uses the bundled covered list for in_universe", async () => {
  const db = new D1();
  const id = item(db, { ticker: COVERED_T });
  grade(db, id);
  const r = await get({ DB: db, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  assert.equal(r.body.item.in_universe, true);
  assert.deepEqual(r.body.hidden_by, []);
});

// --- IR-10 .. IR-12 ------------------------------------------------------------------------------------
test("IR-10: read-only: every statement starts with SELECT; the module holds no write verb", async () => {
  const db = new D1();
  const id = item(db, { nm_rowid: 83_001 });
  grade(db, id);
  label(db, id, "high", "TST", null);
  const a = auxItem(db, { nm_rowid: 83_001 });
  auxGrade(db, a);
  const spy = spyDb(db);
  await record(spy, "coverage", id);
  await record(spy, "aux", a);
  const r = await get({ DB: spy, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  assert.equal(r.status, 200);
  assert.ok(spy.seen.length >= 14);
  for (const sql of spy.seen) assert.match(sql, /^\s*SELECT\b/, sql.slice(0, 60));
  const code = readFileSync(new URL("item-record.js", SRC), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
  for (const verb of ["INSERT", "UPDATE", "DELETE", "REPLACE", "DROP"]) assert.doesNotMatch(code, new RegExp(`\\b${verb}\\b`, "i"), verb);
});

test("IR-11: schema growth, a missing audit_log and a thrown read", async () => {
  const db = new D1();
  const id = item(db);
  const g = grade(db, id);
  label(db, id, "medium", "TST", g);
  auditRow(db, "coverage_item", `${id}:TST`);
  const before = await record(db, "coverage", id);
  // Order-proof: owner_score and undo_of stand in for a later migration's feedback columns and are
  // added only when that migration is not already in worker/migrations; the syn_* columns are
  // always added, so the growth is exercised either way.
  const has = (table, col) => db.db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  for (const col of ["owner_score", "undo_of"]) if (!has("feedback", col)) db.exec(`ALTER TABLE feedback ADD COLUMN ${col} INTEGER`);
  db.exec("ALTER TABLE feedback ADD COLUMN syn_extra_a INTEGER; ALTER TABLE feedback ADD COLUMN syn_extra_b TEXT; ALTER TABLE grades ADD COLUMN extra_syn TEXT");
  assert.ok(has("feedback", "owner_score") && has("feedback", "undo_of") && has("feedback", "syn_extra_a"), "the columns are there");
  assert.deepEqual(await record(db, "coverage", id), before, "new columns change nothing");
  db.exec("DROP TABLE audit_log");
  const noAudit = await record(db, "coverage", id);
  assert.deepEqual(noAudit, { ...before, history: { ...before.history, audit: [] } }, "the same minus audit");
  // A read that throws (R2) gives 500 and only the error.
  const throwing = { prepare(sql) { if (/FROM grades g CROSS JOIN/.test(sql)) throw new Error("synthetic failure"); return db.prepare(sql); } };
  const r = await get({ DB: throwing, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  assert.equal(r.status, 500);
  assert.deepEqual(r.body, { error: "item record unavailable" });
  const ok = await get({ DB: db, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  assert.equal(ok.status, 200, "nothing else changes");
});

test("IR-11: a failing story-copy, duplicate or audit read empties that part only", async () => {
  const db = new D1();
  const id = item(db);
  grade(db, id);
  item(db, { story_of: id });
  const other = item(db);
  grade(db, other, { score: null, band: "duplicate", dup_of: String(id) });
  auditRow(db, "coverage_item", `${id}:TST`);
  const full = await record(db, "coverage", id);
  assert.equal(full.history.story_copies.length, 1);
  const failing = { prepare(sql) { if (/story_of = \?1|dup_of = \?1|FROM audit_log/.test(sql)) throw new Error("synthetic failure"); return db.prepare(sql); } };
  const rec = await record(failing, "coverage", id);
  assert.deepEqual(rec, { ...full, history: { ...full.history, story_copies: [], graded_duplicates: [], audit: [] } });
});

test("IR-12: malformed stored JSON in flags or thesis_drivers gives []", async () => {
  const db = new D1();
  const id = item(db);
  grade(db, id, { flags: "not json", drivers: "{\"a\":1}" });
  grade(db, id, { run: "syn_run_2", flags: "[\"reason:material\"]", drivers: "[\"syn driver\"]" });
  const rec = await record(db, "coverage", id);
  assert.deepEqual(rec.grades.map((g) => [g.flags, g.thesis_drivers]), [[["reason:material"], ["syn driver"]], [[], []]]);
  const a = auxItem(db);
  auxGrade(db, a, { flags: "{", reads: "nope" });
  const ax = await record(db, "aux", a);
  assert.deepEqual([ax.grades[0].flags, ax.grades[0].reads_through], [[], []]);
});

// --- IR-13 -----------------------------------------------------------------------------------------
test("IR-13: universe, statement by statement: no u2 grade, label, copy, duplicate or audit line appears", async () => {
  const db = new D1();
  const id = item(db, { nm_rowid: 84_001 });
  const g = grade(db, id, { run: "syn_r1" });
  label(db, id, "high", "TST", g);
  item(db, { story_of: id });
  const dupU1 = item(db);
  grade(db, dupU1, { score: null, band: "duplicate", dup_of: String(id) });
  auditRow(db, "coverage_item", String(id));
  auditRow(db, "coverage_item", `${id}:TST`);
  const a = auxItem(db, { nm_rowid: 84_001 });
  const ag = auxGrade(db, a);
  auxLabel(db, a, "medium", ag);
  const auxDupU1 = auxItem(db);
  auxGrade(db, auxDupU1, { score: null, band: "duplicate", dup_of: a });
  // One u2 row per statement, each matching the statement's key.
  const u2 = {
    R2: grade(db, id, { ticker: "TS2", run: "syn_r1", why: "U2-R2", universe: "u2" }),
    R3: label(db, id, "noise", "TST", g, { note: "U2-R3", universe: "u2" }),
    R4: item(db, { story_of: id, universe: "u2", title: "U2-R4" }),
    R5: grade(db, item(db, { universe: "u2" }), { score: null, band: "duplicate", dup_of: String(id), universe: "u2", why: "U2-R5" }),
    R2a: auxGrade(db, a, { run: "syn_aux_u2", why: "U2-R2a", universe: "u2" }),
    R3a: auxLabel(db, a, "noise", ag, { note: "U2-R3a", universe: "u2" }),
    R5a: auxGrade(db, auxItem(db, { universe: "u2" }), { score: null, band: "duplicate", dup_of: a, universe: "u2", why: "U2-R5a" }),
  };
  auditRow(db, "coverage_item", String(id), { universe: "u2", actor: "U2-R6a" });
  auditRow(db, "coverage_item", `${id}:TS2`, { universe: "u2", actor: "U2-R6b" });
  auditRow(db, "aux_item", String(a), { universe: "u2", actor: "U2-R6a-aux" });
  const cov = await record(db, "coverage", id);
  const ax = await record(db, "aux", a);
  const text = JSON.stringify([cov, ax]);
  // R2, R3, R4, R5, R6a, R6b on the coverage item; R2a, R3a on its twin; R5a on the aux record.
  assert.ok(!cov.grades.some((x) => x.grade_id === u2.R2) && !text.includes("U2-R2\""), "R2");
  assert.ok(!cov.labels.some((x) => x.feedback_id === u2.R3) && !text.includes("U2-R3\""), "R3");
  assert.ok(!cov.history.story_copies.some((c) => c.item_id === u2.R4) && cov.history.story_copies.length === 1, "R4");
  assert.ok(!cov.history.graded_duplicates.some((d) => d.grade_id === u2.R5) && cov.history.graded_duplicates.length === 1, "R5");
  assert.ok(!text.includes("U2-R6a\"") && cov.history.audit.length === 2, "R6a");
  assert.ok(!text.includes("U2-R6b"), "R6b");
  assert.ok(!cov.twin.grades.some((x) => x.grade_id === u2.R2a) && cov.twin.grades.length === 1, "R2a");
  assert.ok(!cov.twin.labels.some((x) => x.feedback_id === u2.R3a) && cov.twin.labels.length === 1, "R3a");
  assert.ok(!ax.history.graded_duplicates.some((d) => d.grade_id === u2.R5a) && ax.history.graded_duplicates.length === 1, "R5a");
  assert.ok(!text.includes("U2-R6a-aux"), "R6a (aux)");
  assert.ok(!ax.grades.some((x) => x.grade_id === u2.R2a) && !ax.labels.some((x) => x.feedback_id === u2.R3a), "R2a and R3a on the aux record");
  assert.equal(cov.universe_id, "u1");
});

// --- IR-14 -----------------------------------------------------------------------------------------
test("IR-14: no silent cap: 26 audit rows give 25 and audit_more; a twin with 201 grades is truncated", async () => {
  const db = new D1();
  const id = item(db, { nm_rowid: 85_001 });
  grade(db, id);
  for (let k = 0; k < 26; k++) auditRow(db, "coverage_item", String(id), { at: at(200 - k) });
  const a = auxItem(db, { nm_rowid: 85_001 });
  for (let k = 0; k < 201; k++) auxGrade(db, a, { run: `syn_aux_${k}`, at: at(500 - k) });
  for (let k = 0; k < 201; k++) label(db, id, "low", "TST", null, { at: at(400 - k) });
  const rec = await record(db, "coverage", id);
  assert.equal(rec.history.audit.length, 25);
  assert.equal(rec.history.audit_more, true);
  assert.equal(rec.twin.grades.length, 200);
  assert.deepEqual(rec.twin.truncated, { grades: true, labels: false });
  assert.equal(rec.labels.length, 200);
  assert.deepEqual(rec.truncated, { grades: false, labels: true });
  const few = item(db);
  grade(db, few);
  for (let k = 0; k < 25; k++) auditRow(db, "coverage_item", String(few));
  const r2 = await record(db, "coverage", few);
  assert.deepEqual([r2.history.audit.length, r2.history.audit_more], [25, false], "exactly 25 is not truncated");
});

test("IR-14: hidden_by names each hide cause with its fixed word, and is [] for a plain graded item", async () => {
  const db = new D1();
  db.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)").run(at(1000));
  const cases = [];
  const plain = item(db); grade(db, plain);
  cases.push(["coverage", plain, []]);
  const dup = item(db); grade(db, dup, { score: null, band: "duplicate", dup_of: String(plain) });
  cases.push(["coverage", dup, ["duplicate"]]);
  const skipped = item(db); grade(db, skipped);
  db.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_reason' WHERE id = ?").run(skipped);
  cases.push(["coverage", skipped, ["skipped"]]);
  const held = item(db, { admit: "syn_admit" });
  cases.push(["coverage", held, ["held"]]);
  const released = item(db, { admit: "syn_admit", released_at: at(10) });
  cases.push(["coverage", released, []]);
  const muted = item(db, { source_key: "syn_muted" }); grade(db, muted);
  cases.push(["coverage", muted, ["muted_source"]]);
  const dropped = item(db, { ticker: "TSTX" }); grade(db, dropped);
  cases.push(["coverage", dropped, ["not_covered"]]);
  const all = item(db, { ticker: "TSTX", source_key: "syn_muted", admit: "syn_admit" });
  grade(db, all, { score: null, band: "duplicate", dup_of: String(plain) });
  db.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_reason' WHERE id = ?").run(all);
  cases.push(["coverage", all, ["duplicate", "skipped", "held", "muted_source", "not_covered"]]);
  const auxPlain = auxItem(db); auxGrade(db, auxPlain);
  cases.push(["aux", auxPlain, []]);
  const covered = auxItem(db); auxGrade(db, covered, { band: "covered", score: 75 });
  cases.push(["aux", covered, ["covered"]]);
  // A covered card whose rival twin the gate dropped is shown by the feed: not hidden.
  const rivalDrop = auxItem(db, { nm_rowid: 86_001 }); auxGrade(db, rivalDrop, { band: "covered", score: 75 });
  item(db, { nm_rowid: 86_001, role: "rival", state: "skipped", skip_reason: "rival_no_key_account" });
  cases.push(["aux", rivalDrop, []]);
  // Any aux copy whose rival twin is on Coverage is hidden.
  const rivalOn = auxItem(db, { nm_rowid: 86_002 }); auxGrade(db, rivalOn, { score: 80 });
  item(db, { nm_rowid: 86_002, role: "rival" });
  cases.push(["aux", rivalOn, ["covered"]]);
  // A covered-subject aux row waiting for its grade is hidden by the same rule.
  const subject = auxItem(db, { coverage_subject: 1 });
  cases.push(["aux", subject, ["covered"]]);
  const auxDup = auxItem(db); auxGrade(db, auxDup, { score: null, band: "duplicate", dup_of: auxPlain });
  cases.push(["aux", auxDup, ["duplicate"]]);
  const auxMuted = auxItem(db, { source_key: "syn_muted" }); auxGrade(db, auxMuted);
  cases.push(["aux", auxMuted, ["muted_source"]]);
  for (const [kind, id, want] of cases) assert.deepEqual((await record(db, kind, id)).hidden_by, want, `${kind} ${id}`);
});

// --- index.js wiring -------------------------------------------------------------------------------
test("index.js calls itemRoute only inside its own case, and the route is app and admin only", async () => {
  const code = readFileSync(new URL("index.js", SRC), "utf8");
  const uses = code.split("\n").filter((l) => /\bitemRoute\b/.test(l));
  assert.equal(uses.length, 2, uses.join("\n"));
  assert.match(uses[0], /^import \{ itemRoute \} from "\.\/item-record\.js";$/);
  assert.match(uses[1], /^\s*case "GET \/v1\/item": return itemRoute\(env, url, \{ tickers: COVERED\.tickers, muted: MUTED_SQL, who \}\);$/);
  const { index } = await loadWorkerModule();
  assert.deepEqual(index.ALLOW["GET /v1/item"], ["app", "admin"]);
});
