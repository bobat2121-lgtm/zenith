// Grade ledger (GL-B2): the item record, worker/src/item-record.js and GET /v1/item.
// IR-1..IR-14: every grade with its status, every label, the twin in the other pipeline, history,
// quoting, a dropped ticker, the universe (per statement), bad input, auth, read-only, schema
// growth and failures, malformed JSON, no silent cap and hidden_by; plus a source check that
// index.js calls itemRoute only inside its own case. IR-20..IR-26: what each grade was made from
// (its input stamp: the trust level and a quote of at most 600 characters), on /v1/item and /p/item.
// Synthetic rows only (TST, TS2, TSTX, example.com, syn_*). Grades and labels are inserted, never
// updated (the seal); a covered ticker, where the Worker's bundled list matters, is picked from
// covered.json at run time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { D1 } from "./helpers/d1.js";
import { loadWorkerModule, TOKENS, spyDb, sessionCookie, ORIGIN, UA } from "./helpers/portal.js";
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
  assert.equal(rec.stamps, "ok", "the stamp read ran; no grade here has a stamp row, so every input is null");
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

// --- Input stamps: IR-20 .. IR-26 -------------------------------------------------------------------
// Stamp rows are written as lane A's writers write them: a served stamp from ledger.js stampItem (the
// served item's bytes, its texts moved out of meta_json), a probable stamp by ledger-backfill.js
// backfillInputs itself, and one end-to-end through a real claim and submit.
const L = await imp("ledger.js");
const { backfillInputs } = await imp("ledger-backfill.js");
const portalMod = await imp("portal.js");
const { STAMP_SQL, QUOTED_LEVELS } = await imp("item-record.js");
const { NO_STAMP, INPUT_TEXT, NO_EXCERPT, TEXT_NOT_STORED } = await imp("portal-item.js");
const { fmtEt } = await imp("et.js");
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const STAMP_TABLES = ["grade_stamps", "claim_inputs", "ledger_texts"];

let claimN = 0;
// A served (claim / run) or late stamp for one grade: the item as a claim served it, its texts, the
// claim_inputs row and the grade_stamps row. o: { text, title, tie, at, lines } (lines: a coverage
// item's AUTONOMY LINES block).
async function served(db, pipeline, gradeId, o = {}) {
  const aux = pipeline === "aux";
  const g = db.db.prepare(`SELECT item_id, universe_id, run_id${aux ? "" : ", ticker"} FROM ${aux ? "aux_grades" : "grades"} WHERE id = ?`).get(gradeId);
  const now = db.db.prepare(`SELECT title FROM ${aux ? "aux_items" : "items"} WHERE id = ?`).get(g.item_id);
  const text = o.text ?? null;
  const it = aux
    ? { item_id: g.item_id, source_key: "syn_aux_src", entity_key: "synthwing", title: o.title ?? now.title, url: "https://example.com/syn/served",
      excerpt: text, excerpt_status: text ? "ok" : null }
    : { item_id: g.item_id, ticker: g.ticker, source_key: "syn_src", title: o.title ?? now.title, url: "https://example.com/syn/served",
      excerpt: text, excerpt_status: text ? "ok" : null, admit: null, ...(o.lines ? { autonomy_lines: o.lines } : {}) };
  const s = await L.stampItem(it);
  const when = o.at ?? at(130);
  for (const t of s.texts) {
    db.db.prepare("INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?, 'input', ?, ?, ?) ON CONFLICT (sha) DO NOTHING").run(t.sha, t.body.length, t.body, when);
  }
  const claimId = `syn_claim_${++claimN}`;
  const input = Number(db.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, subject, claim_id, run_id, at, payload_sha,
      payload_chars, meta_json, text_sha, text_chars, excerpt_status) VALUES (?, ?, 'claim', 'served', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(g.universe_id, pipeline, g.item_id, aux ? "synthwing" : g.ticker, claimId, g.run_id, when, s.payload_sha, s.payload_chars, s.meta_json, s.text_sha,
      s.text_chars, it.excerpt_status).lastInsertRowid);
  const tie = o.tie ?? "claim";
  db.db.prepare(`INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, claim_id, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pipeline, gradeId, g.universe_id, g.item_id, aux ? null : g.ticker, input, tie,
    tie === "late" ? "reconcile" : "grader", g.run_id, claimId, at(99));
  return { payload_sha: s.payload_sha, meta_json: s.meta_json, stamped_at: when };
}
// A stamp row with no input (tie none), as the daily check writes one.
function noInput(db, gradeId) {
  const g = db.db.prepare("SELECT item_id, universe_id, ticker, run_id FROM grades WHERE id = ?").get(gradeId);
  db.db.prepare(`INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, at)
    VALUES ('coverage', ?, ?, ?, ?, NULL, 'none', 'reconcile', ?, ?)`).run(gradeId, g.universe_id, g.item_id, g.ticker, g.run_id, at(5));
}
// The backfill, run for real over every grade stored so far (the cut-over is the newest grade id).
async function backfill(db, pipeline = "coverage") {
  const cut = db.db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${pipeline === "aux" ? "aux_grades" : "grades"}`).get().n;
  const r = await backfillInputs({ DB: db }, { pipeline, max_grade_id: cut, dry_run: false, limit: 100 });
  assert.equal(r.error, undefined, r.error);
  return r;
}
const setText = (db, id, excerpt, excerptAt) => db.db.prepare("UPDATE items SET excerpt = ?, excerpt_status = 'ok', excerpt_at = ? WHERE id = ?").run(excerpt, excerptAt, id);
async function page(db, kind, id) {
  const env = { DB: db, ...TOKENS };
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}/p/item?kind=${kind}&id=${id}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: TICKERS, muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  assert.equal(res.status, 200);
  return /<main>(.*)<\/main>/s.exec(await res.text())?.[1] ?? "";
}
// The grade cards of a page, by grade id (each card's input part is the last part of its card).
function cardsOf(m, rec) {
  const grades = m.slice(m.indexOf("<h2>Grades"), m.indexOf("<h2>Labels")).split("<article").slice(1);
  const order = [...rec.grades, ...(rec.twin?.grades || [])].sort((a, b) => (String(b.graded_at) > String(a.graded_at) ? 1
    : String(b.graded_at) < String(a.graded_at) ? -1 : Number(b.grade_id) - Number(a.grade_id)));
  assert.equal(grades.length, order.length);
  return new Map(order.map((g, k) => [`${g.pipeline}:${g.grade_id}`, grades[k]]));
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const unitText = (word, n) => `Synthetic ${word} text. `.repeat(Math.ceil(n / (word.length + 17))).slice(0, n);

test("IR-20: each grade carries its own input: two grades of one item with different texts show different quotes (tables of 0030_grade_ledger.sql)", async () => {
  assert.ok(readdirSync(MIGRATIONS).includes("0030_grade_ledger.sql"));
  const db = new D1();
  for (const t of STAMP_TABLES) assert.ok(db.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t), t);
  const textA = unitText("first", 900), textB = unitText("second", 450);
  const id = item(db, { excerpt: textB, excerpt_status: "ok" });
  const g1 = grade(db, id, { run: "syn_r1", at: at(300) });
  const g2 = grade(db, id, { run: "syn_r2", at: at(100) });
  const s1 = await served(db, "coverage", g1, { text: textA, at: at(310) });
  const s2 = await served(db, "coverage", g2, { text: textB, tie: "run", at: at(110) });
  const rec = await record(db, "coverage", id);
  assert.equal(rec.stamps, "ok");
  const by = byId(rec.grades);
  assert.deepEqual(by[g1].input, { level: "served", hash: s1.payload_sha.slice(0, 12), stamped_at: at(310), excerpt_status: "ok", chars: 900,
    quote: textA.slice(0, 600), title_differs: false });
  assert.deepEqual(by[g2].input, { level: "served", hash: s2.payload_sha.slice(0, 12), stamped_at: at(110), excerpt_status: "ok", chars: 450,
    quote: textB, title_differs: false });
  assert.notEqual(by[g1].input.quote, by[g2].input.quote);
  // The page: each card holds its own quote and the served sentence; none says "no input stamp".
  const m = await page(db, "coverage", id);
  const cards = cardsOf(m, rec);
  assert.ok(cards.get(`coverage:${g1}`).includes(esc(textA.slice(0, 600))) && !cards.get(`coverage:${g1}`).includes(esc(textB)));
  assert.ok(cards.get(`coverage:${g2}`).includes(esc(textB)) && !cards.get(`coverage:${g2}`).includes(esc(textA.slice(0, 600))));
  for (const c of cards.values()) {
    assert.ok(c.includes(INPUT_TEXT.served) && c.includes("<details><summary>What the grader was given</summary>"));
    assert.ok(!c.includes(NO_STAMP));
  }
  assert.ok(cards.get(`coverage:${g1}`).includes("600 of 900 characters shown"));
  assert.ok(cards.get(`coverage:${g2}`).includes("450 of 450 characters shown"));
  assert.ok(cards.get(`coverage:${g1}`).includes(`input ${s1.payload_sha.slice(0, 12)}`));
});

test("IR-20: the twin's grades carry their own stamps; late, none, title-only and missing stamps; one statement per pipeline with grades", async () => {
  const db = new D1();
  const id = item(db, { nm_rowid: 87_001 });
  const gServed = grade(db, id, { run: "syn_r1", at: at(400) });
  const gLate = grade(db, id, { run: "syn_r2", at: at(300) });
  const gNone = grade(db, id, { run: "syn_r3", at: at(200) });
  const gMissing = grade(db, id, { run: "syn_r4", at: at(100) });
  await served(db, "coverage", gServed); // the grader was given the title only
  await served(db, "coverage", gLate, { text: unitText("late", 300), tie: "late" });
  noInput(db, gNone);
  const a = auxItem(db, { nm_rowid: 87_001 });
  const ag = auxGrade(db, a, { run: "syn_aux_r1" });
  await served(db, "aux", ag, { text: unitText("aux", 200) });
  const spy = spyDb(db);
  const rec = await record(spy, "coverage", id);
  const stampReads = (s) => s.seen.filter((x) => /FROM grade_stamps s/.test(x));
  assert.deepEqual(stampReads(spy), [STAMP_SQL.coverage, STAMP_SQL.aux], "one statement for the item's grades, one for its twin's");
  const by = byId(rec.grades);
  assert.equal(by[gServed].input.level, "served");
  assert.equal(by[gServed].input.quote, null, "no text was served");
  assert.equal(by[gServed].input.chars, 0);
  assert.equal(by[gLate].input.level, "served_late");
  assert.equal(by[gLate].input.quote, unitText("late", 300));
  assert.deepEqual(by[gNone].input, { level: "none", hash: null, stamped_at: null, excerpt_status: null, chars: 0, quote: null, title_differs: false });
  assert.equal(by[gMissing].input, null, "no stamp row: input stays null");
  assert.equal(rec.twin.grades[0].input.level, "served");
  assert.equal(rec.twin.grades[0].input.quote, unitText("aux", 200));
  const ax = await record(db, "aux", a);
  assert.equal(ax.grades[0].input.quote, unitText("aux", 200));
  assert.equal(byId(ax.twin.grades)[gLate].input.level, "served_late");
  // The page, one card per grade of both pipelines.
  const cards = cardsOf(await page(db, "coverage", id), rec);
  assert.ok(cards.get(`coverage:${gServed}`).includes(INPUT_TEXT.served) && cards.get(`coverage:${gServed}`).includes(`<p class="meta">${NO_EXCERPT}</p>`));
  assert.ok(cards.get(`coverage:${gLate}`).includes(INPUT_TEXT.served_late));
  for (const g of [gNone, gMissing]) {
    assert.ok(cards.get(`coverage:${g}`).includes(`<p class="meta">${NO_STAMP}</p>`), String(g));
    assert.ok(!cards.get(`coverage:${g}`).includes("<details>"), String(g));
  }
  assert.ok(cards.get(`aux:${ag}`).includes(esc(unitText("aux", 200))), "the twin's grade shows its own quote");
  // No twin grade: no second statement.
  const lone = item(db);
  grade(db, lone);
  const spy2 = spyDb(db);
  await record(spy2, "coverage", lone);
  assert.deepEqual(stampReads(spy2), [STAMP_SQL.coverage]);
});

test("IR-20: stamps written by lane A's own code read back: a real claim and submit reads served; the backfill's tiers read probable", async () => {
  const db = new D1();
  const env = { DB: db, ...TOKENS };
  const old = (o) => item(db, { ticker: COVERED_T, state: "graded", ...o });
  const tText = unitText("old", 700);
  const oTitle = old({ title: "Synthetic old title only" });
  const oFeed = old({ excerpt: tText, excerpt_status: "ok" });
  const oSame = old({});
  const oLater = old({});
  const gTitle = grade(db, oTitle, { at: at(500) });
  const gFeed = grade(db, oFeed, { at: at(500) });
  const gSame = grade(db, oSame, { at: at(500) });
  const gLater = grade(db, oLater, { at: at(500) });
  setText(db, oSame, unitText("same", 800), at(600));
  setText(db, oLater, unitText("later", 800), at(400));
  const bf = await backfill(db);
  assert.deepEqual([bf.stamped, bf.title, bf.feed, bf.unchanged, bf.changed_after], [4, 1, 1, 1, 1]);
  // A new grade through the Worker's own claim and submit, with the deferred writes awaited.
  const fresh = item(db, { ticker: COVERED_T, excerpt: unitText("served", 1200), excerpt_status: "ok" });
  const waits = [];
  const ctx = { waitUntil: (p) => { waits.push(p); } };
  const post = async (path, body) => {
    const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`, "content-type": "application/json" } }), env, ctx);
    assert.equal(r.status, 200, path);
    return r.json();
  };
  const c = await post("/v1/queue/claim", { run_id: "syn_e2e_run", limit: 5 });
  assert.deepEqual(c.items.map((x) => x.item_id), [fresh]);
  await Promise.all(waits.splice(0)); // the claim's stamp is written after its response, before the grader submits
  const s = await post("/v1/grades", { claim_id: c.claim_id, run_id: "syn_e2e_run",
    grades: [{ item_id: fresh, score: 80, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"] }] });
  assert.equal(s.accepted, 1);
  await Promise.all(waits);
  const served1 = db.db.prepare("SELECT payload_sha FROM claim_inputs WHERE kind = 'claim' AND item_id = ?").get(fresh);
  const r = await get(env, `/v1/item?kind=coverage&id=${fresh}`, BEARER.app);
  assert.equal(r.status, 200);
  assert.equal(r.body.stamps, "ok");
  const newest = r.body.grades[0];
  assert.deepEqual({ ...newest.input, stamped_at: typeof newest.input.stamped_at }, { level: "served", hash: served1.payload_sha.slice(0, 12),
    stamped_at: "string", excerpt_status: "ok", chars: 1200, quote: unitText("served", 600), title_differs: false });
  // The old grades: the backfill's tier is the level; changed_after carries no quote.
  const lvl = async (id) => (await get(env, `/v1/item?kind=coverage&id=${id}`, BEARER.app)).body.grades[0].input;
  assert.deepEqual(await lvl(oTitle).then((x) => [x.level, x.quote, x.hash]), ["probable_title", null, null]);
  assert.deepEqual(await lvl(oFeed).then((x) => [x.level, x.quote, x.chars]), ["probable_feed", tText.slice(0, 600), 700]);
  assert.deepEqual(await lvl(oSame).then((x) => [x.level, x.quote]), ["probable_unchanged", unitText("same", 600)]);
  assert.deepEqual(await lvl(oLater).then((x) => [x.level, x.quote, x.chars]), ["changed_after", null, 800]);
  for (const id of [oTitle, oFeed, oSame, oLater]) assert.equal((await lvl(id)).title_differs, false);
  // The backfill stamped only the grades at or below its cut-over; the new grade is tied to its claim.
  const ties = db.db.prepare("SELECT grade_id, tie FROM grade_stamps ORDER BY grade_id").all().map((x) => [x.grade_id, x.tie]);
  assert.deepEqual(ties, [[gTitle, "probable"], [gFeed, "probable"], [gSame, "probable"], [gLater, "probable"], [newest.grade_id, "claim"]]);
});

test("IR-20: no quote reads as no excerpt only when the stamp records no text: a text row lost by a failed claim batch, a missing text or input row, autonomy lines", async () => {
  // (a) Through the Worker's own claim and submit: the claim's first batch (every text row and the
  // first stamps) fails, the next one lands, so ten stamps point at texts that were never stored.
  const db = new D1();
  let failed = 0;
  const dbx = { prepare: (sql) => db.prepare(sql), exec: (sql) => db.exec(sql), db: db.db,
    batch: async (stmts) => {
      if (!failed && stmts.some((x) => x.sql === L.LEDGER_SQL.S2_TEXT)) { failed += 1; throw new Error("synthetic batch failure"); }
      return db.batch(stmts);
    } };
  const env = { DB: dbx, ...TOKENS };
  for (let k = 0; k < 25; k += 1) item(db, { ticker: COVERED_T, excerpt: unitText(`lost${k}`, 540), excerpt_status: "ok" });
  const waits = [];
  const ctx = { waitUntil: (p) => { waits.push(p); } };
  const post = async (path, body) => {
    const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`, "content-type": "application/json" } }), env, ctx);
    assert.equal(r.status, 200, path);
    return r.json();
  };
  const c = await post("/v1/queue/claim", { run_id: "syn_lost_run", limit: 25 });
  assert.equal(c.items.length, 25);
  await Promise.all(waits.splice(0));
  assert.equal(failed, 1);
  const s = await post("/v1/grades", { claim_id: c.claim_id, run_id: "syn_lost_run", grades: c.items.map((x) => ({ item_id: x.item_id, score: 72,
    why: "Synthetic reason", read_source: true, confidence: 0.7, flags: ["reason:material"] })) });
  assert.equal(s.accepted, 25);
  await Promise.all(waits);
  const lost = db.db.prepare(`SELECT c.item_id FROM grade_stamps s JOIN claim_inputs c ON c.id = s.input_id LEFT JOIN ledger_texts t ON t.sha = c.text_sha
     WHERE c.text_chars > 0 AND t.sha IS NULL ORDER BY c.item_id`).all().map((x) => x.item_id);
  assert.equal(lost.length, 10, "stamps tied to a text that was never stored");
  const card = async (id, want) => {
    const r = await get({ DB: db, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
    assert.equal(r.body.stamps, "ok");
    const input = r.body.grades[0].input;
    assert.deepEqual([input.level, input.chars, input.quote], want);
    return { input, card: cardsOf(await page(db, "coverage", id), r.body).get(`coverage:${r.body.grades[0].grade_id}`) };
  };
  const a = await card(lost[0], ["served", 540, null]);
  assert.equal(typeof a.input.hash, "string");
  assert.doesNotMatch(a.card, /title only/i, "the record says 540 characters were given");
  assert.ok(a.card.includes(`<p class="meta">${INPUT_TEXT.served}</p>`));
  assert.ok(a.card.includes(`<p class="meta">${TEXT_NOT_STORED}</p>`) && !a.card.includes(NO_EXCERPT));
  assert.ok(a.card.includes(`540 characters · level served · input ${a.input.hash}`));
  // (b) A stamp of 1,200 characters whose text row is gone, and a stamp whose input row is gone.
  const db2 = new D1();
  const gText = grade(db2, item(db2), { run: "syn_r1" });
  const gInput = grade(db2, item(db2), { run: "syn_r2" });
  await served(db2, "coverage", gText, { text: unitText("gone", 1200) });
  await served(db2, "coverage", gInput, { text: unitText("row", 300) });
  // Lost rows, as a database from before the evidence seal could hold them: the seal's triggers go first.
  for (const t of ["ledger_texts_no_delete", "claim_inputs_no_delete"]) db2.db.exec(`DROP TRIGGER IF EXISTS ${t}`);
  db2.db.prepare("DELETE FROM ledger_texts WHERE sha = (SELECT c.text_sha FROM claim_inputs c JOIN grade_stamps s ON s.input_id = c.id WHERE s.grade_id = ?)").run(gText);
  db2.db.prepare("DELETE FROM claim_inputs WHERE id = (SELECT input_id FROM grade_stamps WHERE grade_id = ?)").run(gInput);
  const one = async (g) => {
    const rec = await record(db2, "coverage", db2.db.prepare("SELECT item_id FROM grades WHERE id = ?").get(g).item_id);
    return { input: rec.grades[0].input, card: cardsOf(await page(db2, "coverage", rec.item_id), rec).get(`coverage:${g}`) };
  };
  const t = await one(gText);
  assert.deepEqual([t.input.level, t.input.chars, t.input.quote], ["served", 1200, null]);
  assert.doesNotMatch(t.card, /title only/i);
  assert.ok(t.card.includes(`<p class="meta">${TEXT_NOT_STORED}</p>`) && t.card.includes("1,200 characters · level served"));
  const i = await one(gInput);
  assert.deepEqual([i.input.level, i.input.hash, i.input.chars, i.input.quote], ["served", null, 0, null]);
  assert.doesNotMatch(i.card, /title only/i, "no input row: nothing says what was given");
  assert.ok(i.card.includes(`<p class="meta">${TEXT_NOT_STORED}</p>`) && !i.card.includes(NO_EXCERPT));
  // (c) A coverage item served with its AUTONOMY LINES block and no excerpt: no text is quoted, and
  // the page does not say the grade was made from the title only.
  const db3 = new D1();
  const gLines = grade(db3, item(db3), { run: "syn_r1" });
  await served(db3, "coverage", gLines, { lines: "AUTONOMY LINES: Synthetic line [1,000]" });
  const rec3 = await record(db3, "coverage", db3.db.prepare("SELECT item_id FROM grades WHERE id = ?").get(gLines).item_id);
  assert.deepEqual([rec3.grades[0].input.chars, rec3.grades[0].input.quote, typeof rec3.grades[0].input.hash], [0, null, "string"]);
  const c3 = cardsOf(await page(db3, "coverage", rec3.item_id), rec3).get(`coverage:${gLines}`);
  assert.doesNotMatch(c3, /title only/i);
  assert.ok(c3.includes(`<p class="meta">${NO_EXCERPT}</p>`) && !c3.includes(TEXT_NOT_STORED));
});

test("IR-21: a 2,500-character text gives a 600-character quote and chars 2500; no field holds character 601 onward", async () => {
  const db = new D1();
  const text = `${"q".repeat(600)}SYNPAST601${"r".repeat(2500 - 610)}`;
  assert.equal(text.length, 2500);
  const id = item(db, { excerpt: text, excerpt_status: "ok" });
  const g = grade(db, id);
  await served(db, "coverage", g, { text });
  const r = await get({ DB: db, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  assert.equal(r.status, 200);
  const input = r.body.grades[0].input;
  assert.equal(input.quote.length, RECORD_CAPS.quote);
  assert.equal(input.quote, text.slice(0, 600));
  assert.equal(input.chars, 2500);
  assert.ok(!JSON.stringify(r.body).includes("SYNPAST601"), "nothing past character 600 in the API");
  const long = [];
  const walk = (v, path) => {
    if (typeof v === "string" && v.length > RECORD_CAPS.quote) long.push(path);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(r.body, "rec");
  assert.deepEqual(long, []);
  const m = await page(db, "coverage", id);
  assert.ok(!m.includes("SYNPAST601"), "nothing past character 600 on the page");
  assert.ok(m.includes("600 of 2,500 characters shown"));
});

test("IR-22: the stamp tables missing: 200, stamps unavailable, every input null, the rest of the record identical", async () => {
  const fixture = async (db) => {
    const id = item(db, { nm_rowid: 88_001, excerpt: unitText("kept", 300), excerpt_status: "ok" });
    const g = grade(db, id, { run: "syn_r1" });
    grade(db, id, { run: "syn_r1", ticker: "TS2", score: 66 });
    label(db, id, "medium", "TST", g);
    const a = auxItem(db, { nm_rowid: 88_001 });
    auxGrade(db, a);
    return id;
  };
  const nulled = (rec) => ({ ...rec, stamps: "unavailable", grades: rec.grades.map((x) => ({ ...x, input: null })),
    twin: rec.twin && { ...rec.twin, grades: rec.twin.grades.map((x) => ({ ...x, input: null })) } });
  // (a) The tables dropped after stamps were written.
  const db = new D1();
  const id = await fixture(db);
  const g = db.db.prepare("SELECT id FROM grades WHERE item_id = ? AND ticker = 'TST'").get(id).id;
  const ag = db.db.prepare("SELECT id FROM aux_grades").get().id;
  await served(db, "coverage", g, { text: unitText("kept", 300) });
  await served(db, "aux", ag, { text: unitText("aux", 100) });
  const env = { DB: db, ...TOKENS };
  const before = (await get(env, `/v1/item?kind=coverage&id=${id}`, BEARER.app)).body;
  assert.equal(before.stamps, "ok");
  assert.ok(before.grades.some((x) => x.input) && before.twin.grades[0].input);
  db.exec("DROP TABLE grade_stamps; DROP TABLE claim_inputs; DROP TABLE ledger_texts");
  const after = await get(env, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  assert.equal(after.status, 200);
  assert.deepEqual(after.body, nulled(before));
  const m = await page(db, "coverage", id);
  assert.equal((m.match(new RegExp(NO_STAMP.replace(/\./g, "\\."), "g")) || []).length, 3, "every grade reads no input stamp");
  // (b) A database built without the ledger files (every migration except the grade ledger and the evidence seal).
  const bare = new D1({ migrations: false });
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && !f.endsWith("_grade_ledger.sql") && !f.endsWith("_ledger_evidence_seal.sql")).sort()) {
    bare.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  }
  const full = new D1();
  const idFull = await fixture(full);
  const idBare = await fixture(bare);
  const rb = await get({ DB: bare, ...TOKENS }, `/v1/item?kind=coverage&id=${idBare}`, BEARER.app);
  assert.equal(rb.status, 200);
  assert.deepEqual(rb.body, nulled((await get({ DB: full, ...TOKENS }, `/v1/item?kind=coverage&id=${idFull}`, BEARER.app)).body));
  // (c) Only the twin's stamp read throws: still unavailable, and no grade of either pipeline gets an input.
  const db2 = new D1();
  const throwing = { prepare(sql) { if (sql.includes("s.pipeline = 'aux'")) throw new Error("synthetic failure"); return db2.prepare(sql); } };
  const id2 = await fixture(db2);
  await served(db2, "coverage", db2.db.prepare("SELECT id FROM grades WHERE item_id = ? AND ticker = 'TST'").get(id2).id, { text: unitText("kept", 300) });
  const ok2 = await record(db2, "coverage", id2);
  assert.equal(ok2.stamps, "ok");
  assert.deepEqual(await record(throwing, "coverage", id2), nulled(ok2));
});

test("IR-23: a hostile quote renders as entities", async () => {
  const db = new D1();
  const bad = "<script>alert(1)</script> \"><img src=x onerror=alert(1)> javascript:alert(1) </details></article>";
  const id = item(db);
  const g = grade(db, id);
  await served(db, "coverage", g, { text: bad, title: "<b>Synthetic hostile title</b>" });
  const rec = await record(db, "coverage", id);
  assert.equal(rec.grades[0].input.quote, bad);
  assert.equal(rec.grades[0].input.title_differs, true);
  const m = await page(db, "coverage", id);
  assert.doesNotMatch(m, /<script/);
  assert.doesNotMatch(m, /<img/);
  assert.doesNotMatch(m, /<b>Synthetic/);
  assert.ok(m.includes(esc(bad)), "the quote as text");
  assert.equal((m.match(/<\/details>/g) || []).length, 2, "the record's own details block and the grade's: no closing tag from the quote");
});

test("IR-24: the stamp read searches grade_stamps by (pipeline, grade_id), claim_inputs and ledger_texts by key: no scan of the three", () => {
  const db = new D1();
  for (const p of ["coverage", "aux"]) {
    const plan = db.db.prepare(`EXPLAIN QUERY PLAN ${STAMP_SQL[p]}`).all("[1,2,3]").map((r) => r.detail);
    assert.ok(plan.includes("SEARCH s USING INDEX sqlite_autoindex_grade_stamps_1 (pipeline=? AND grade_id=?)"), `${p}: ${plan.join(" | ")}`);
    assert.ok(plan.some((l) => /^SEARCH c USING INTEGER PRIMARY KEY \(rowid=\?\)/.test(l)), p);
    assert.ok(plan.some((l) => /^SEARCH t USING INDEX sqlite_autoindex_ledger_texts_1 \(sha=\?\)/.test(l)), p);
    for (const l of plan) assert.doesNotMatch(l, /\bSCAN (s|c|t|grade_stamps|claim_inputs|ledger_texts)\b/, `${p}: ${l}`);
    assert.ok(plan.some((l) => /^SCAN json_each\b/.test(l)), `${p}: the only scan is the id list`);
    assert.match(STAMP_SQL[p], /^SELECT\b/);
    assert.ok(STAMP_SQL[p].includes(`s.pipeline = '${p}'`));
  }
});

test("IR-25: a changed_after stamp shows the fixed sentence and no quote anywhere in the response", async () => {
  const db = new D1();
  // The stored text now was fetched after the grade; the backfill stamps it as changed_after.
  const text = `${"w".repeat(450)}SYNNOTSEEN${"x".repeat(900)}`;
  const id = item(db);
  const g = grade(db, id, { at: at(500) });
  setText(db, id, text, at(200));
  await backfill(db);
  const r = await get({ DB: db, ...TOKENS }, `/v1/item?kind=coverage&id=${id}`, BEARER.app);
  const input = r.body.grades.find((x) => x.grade_id === g).input;
  assert.equal(input.level, "changed_after");
  assert.equal(input.quote, null);
  assert.equal(input.chars, text.length);
  assert.ok(!JSON.stringify(r.body).includes("SYNNOTSEEN"), "the text is not quoted anywhere (the item's own 420-character snippet stops before it)");
  const m = await page(db, "coverage", id);
  const card = cardsOf(m, r.body).get(`coverage:${g}`);
  assert.ok(card.includes(`<p class="meta">${INPUT_TEXT.changed_after}</p>`));
  assert.ok(!card.includes("<details>") && !card.includes("characters shown"));
  assert.ok(!m.includes("SYNNOTSEEN"));
});

test("IR-25: every level reads its fixed sentence on the page; a quote only where the level allows one", async () => {
  assert.deepEqual(QUOTED_LEVELS, ["served", "served_late", "probable_unchanged", "probable_feed"]);
  const db = new D1();
  const mk = (o = {}) => { const id = item(db, o); return { id, g: grade(db, id, { at: at(500) }) }; };
  const pTitle = mk(), pFeed = mk({ excerpt: unitText("feed", 300), excerpt_status: "ok" }), pSame = mk(), pLater = mk();
  setText(db, pSame.id, unitText("same", 300), at(600));
  setText(db, pLater.id, unitText("later", 300), at(400));
  await backfill(db);
  const sServed = mk(), sLate = mk(), sNone = mk(), sMissing = mk();
  await served(db, "coverage", sServed.g, { text: unitText("served", 300) });
  await served(db, "coverage", sLate.g, { text: unitText("late", 300), tie: "late" });
  noInput(db, sNone.g);
  const stampDay = db.db.prepare("SELECT at FROM claim_inputs WHERE kind = 'probable' LIMIT 1").get().at;
  const cases = [
    [sServed, "served", INPUT_TEXT.served, true],
    [sLate, "served_late", INPUT_TEXT.served_late, true],
    [pTitle, "probable_title", INPUT_TEXT.probable_title, false],
    [pSame, "probable_unchanged", null, true],
    [pFeed, "probable_feed", null, true],
    [pLater, "changed_after", INPUT_TEXT.changed_after, false],
    [sNone, "none", NO_STAMP, false],
    [sMissing, null, NO_STAMP, false],
  ];
  for (const [x, level, sentence, quoted] of cases) {
    const rec = await record(db, "coverage", x.id);
    const input = rec.grades[0].input;
    assert.equal(input?.level ?? null, level);
    assert.equal(typeof input?.quote === "string", quoted, `${level}: quote in the API`);
    const card = cardsOf(await page(db, "coverage", x.id), rec).get(`coverage:${x.g}`);
    const want = sentence ?? `Graded before records began. Probable input: the stored text as it stood on ${fmtEt(Date.parse(stampDay))}. Not a record of what was served.`;
    assert.ok(card.includes(`<p class="meta">${want}</p>`), `${level}: ${want}`);
    assert.equal(card.includes("<details>"), quoted, `${level}: a quote block only where the level allows one`);
    if (quoted) assert.ok(card.includes(esc(input.quote)));
  }
  assert.ok(cardsOf(await page(db, "coverage", pSame.id), await record(db, "coverage", pSame.id)).get(`coverage:${pSame.g}`)
    .includes("<details><summary>Probable input</summary>"));
});

test("IR-26: a 300-character title in the stamp gives a correct title_differs (false when equal, true when the item's title changed)", async () => {
  const db = new D1();
  const title = `Synthetic long title ${"t".repeat(279)}`;
  assert.equal(title.length, 300);
  const id = item(db, { title });
  const g = grade(db, id);
  const s = await served(db, "coverage", g, { text: unitText("long", 200) });
  assert.equal(JSON.parse(s.meta_json).title, title, "the title stays inline in meta_json, whatever its length");
  assert.equal(db.db.prepare("SELECT json_extract(meta_json, '$.title') AS t FROM claim_inputs WHERE item_id = ?").get(id).t, title);
  const before = await record(db, "coverage", id);
  assert.equal(before.grades[0].input.title_differs, false);
  db.db.prepare("UPDATE items SET title = ? WHERE id = ?").run(`${title.slice(0, 299)}u`, id);
  const after = await record(db, "coverage", id);
  assert.equal(after.grades[0].input.title_differs, true);
  assert.ok((await page(db, "coverage", id)).includes("the title has changed since"));
  // The twin compares with its own title.
  const c = item(db, { nm_rowid: 89_001, title: "Synthetic shared title" });
  grade(db, c);
  const a = auxItem(db, { nm_rowid: 89_001, title: "Synthetic shared title" });
  const ag = auxGrade(db, a);
  await served(db, "aux", ag, { text: unitText("aux", 100) });
  assert.equal((await record(db, "coverage", c)).twin.grades[0].input.title_differs, false);
  db.db.prepare("UPDATE aux_items SET title = 'Synthetic renamed aux title' WHERE id = ?").run(a);
  assert.equal((await record(db, "coverage", c)).twin.grades[0].input.title_differs, true);
});

// --- index.js wiring -------------------------------------------------------------------------------
test("index.js calls itemRoute only inside its own case, and the route is app and admin only", async () => {
  const code = readFileSync(new URL("index.js", SRC), "utf8");
  const uses = code.split("\n").filter((l) => /\bitemRoute\b/.test(l));
  assert.equal(uses.length, 2, uses.join("\n"));
  assert.match(uses[0], /^import \{ itemRoute \} from "\.\/item-record\.js";$/);
  // Phase 5: wide, the wide-net keys as an SQL list (the duplicate guard's target_wide, as the feeds pass it).
  assert.match(uses[1], /^\s*case "GET \/v1\/item": return itemRoute\(env, url, \{ tickers: COVERED\.tickers, muted: MUTED_SQL, wide: WIDE_LIST, who \}\);$/);
  const { index } = await loadWorkerModule();
  assert.deepEqual(index.ALLOW["GET /v1/item"], ["app", "admin"]);
});
