// Owner raises kept as standing examples (worker/src/raise-examples.js): the table, the capture stage, the raise
// rule, fail-open, the lint, in force, the admin route and the raise_kept tile.
//   RX-1  migration: one table, two indexes, two triggers; append-only; CHECKs; idempotent
//   RX-2  capture: one row per raise; nothing for other labels; clipping by code points; 200 a pipeline a tick
//   RX-3  raiseResidual > 0 exactly when the lift counts the label in force
//   RX-4  fail-open: missing table, refused insert, hanging D1, off makes no call, the cron goes on, no console.log
//   RX-5  lint: no UPDATE, DELETE or REPLACE of raise_examples in worker code, scripts or the grader
//   RX-6  in force: a later label retires or replaces; coverage per item and ticker, aux per item
//   RX-7  the admin route: tokens, bad queries, counts equal independent SQL, no write
//   RX-8  the raise_kept tile: ok when every raise is kept, warn on a missing one, ok when off, ok on a clean system
//   RX-L  lint: no console call in raise-examples.js passes an error or its message; the cron line logs a fixed tag
// Synthetic rows only: tickers TST, TS2, syn_* sources, example.com URLs.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { FakeD1, hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const RX = await import("../worker/src/raise-examples.js");
const { buildLift } = await import("../worker/src/lift.js");
const C = await import("../worker/src/ledger-checks.js");
const { default: worker, ALLOW } = await import("../worker/src/index.js");

const ROOT = new URL("../", import.meta.url);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const NOW = Date.UTC(2026, 2, 18, 16, 0);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (t) => new Date(t).toISOString();
const ago = (ms) => iso(NOW - ms);
const OBJECTS = ["raise_examples", "raise_examples_subject", "raise_examples_source", "raise_examples_no_update", "raise_examples_no_delete"];

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
const q = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const count = (env, where = "1 = 1") => q(env, `SELECT COUNT(*) AS n FROM raise_examples WHERE ${where}`)[0].n;

// Every statement prepared; hooks.prepare(sql) may throw or return a stand-in statement.
function wrap(db, hooks = {}) {
  const seen = [];
  return new Proxy(db, {
    get(t, k) {
      if (k === "seen") return seen;
      if (k === "prepare") return (sql) => { seen.push(sql); return hooks.prepare?.(sql, t) ?? t.prepare(sql); };
      if (k === "batch") return (stmts) => { seen.push("batch"); return hooks.batch ? hooks.batch(stmts, t) : t.batch(stmts); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function item(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_src_a", title: `Synthetic item ${n}`, headline: null, universe: "u1", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, attempts, headline, universe_id) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'graded', 0, ?, ?)`)
    .run(80_000 + n, it.source_key, it.ticker, `https://example.com/syn/rx/${n}`, it.title, ago(3 * DAY), ago(2 * DAY), ago(2 * DAY), it.headline, it.universe)
    .lastInsertRowid);
}
function grade(env, itemId, score, over = {}) {
  const g = { ticker: env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker, event_type: "contract", ...over };
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  return Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, event_type, why, graded_at)
      VALUES (?, ?, 'syn_run_rx', 'r-syn', 'syn-model', ?, ?, ?, 'Synthetic why', ?)`).run(itemId, g.ticker, score, band, g.event_type, ago(DAY)).lastInsertRowid);
}
function label(env, itemId, value, gradeId, over = {}) {
  const l = { ticker: "TST", at: ago(HOUR), universe: "u1", ...over };
  return Number(env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at, universe_id) VALUES (?, ?, ?, ?, 'Synthetic note', ?, ?)")
    .run(itemId, value, l.ticker, gradeId, l.at, l.universe).lastInsertRowid);
}
// A coverage card graded `score`, labelled `value`: [item, grade, label].
function raised(env, value, score, over = {}) {
  const i = item(env, over.item);
  const g = score === undefined ? null : grade(env, i, score, over.grade);
  return [i, g, label(env, i, value, g, over.label)];
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { entity_key: "syn_entity", entity_name: "Synthetic Entity", title: `Synthetic aux item ${n}`, headline: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, headline)
      VALUES (?, 'syn_aux_src', ?, ?, 'private', ?, ?, ?, ?, 'graded', ?)`)
    .run(90_000 + n, it.entity_key, it.entity_name, `https://example.com/syn/rxa/${n}`, it.title, ago(2 * DAY), ago(2 * DAY), it.headline).lastInsertRowid);
}
function auxRaised(env, value, score, over = {}) {
  const i = auxItem(env, over.item);
  const g = score === undefined ? null : Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, dup_of, graded_at)
      VALUES (?, 'syn_run_rxa', ?, ?, ?, 'grant', 'Synthetic aux why', NULL, ?)`)
    .run(i, over.entity === undefined ? "Synthetic Graded Entity" : over.entity, score, score == null ? "duplicate" : score >= 70 ? "digest" : "borderline", ago(DAY)).lastInsertRowid);
  const f = Number(env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic note', ?)")
    .run(i, value, g, over.at ?? ago(HOUR)).lastInsertRowid);
  return [i, g, f];
}
const tick = (env, extra = {}) => RX.raiseExamplesTick({ ...env, RAISE_EXAMPLES: "record", ...extra }, { now: NOW });

// --- RX-1 ----------------------------------------------------------------------------------------
test("RX-1: the migration adds one table, two indexes and two triggers; refuses UPDATE, DELETE and bad rows; a second run changes nothing", () => {
  const file = readdirSync(MIGRATIONS).find((f) => /_raise_examples\.sql$/.test(f));
  assert.ok(file, "the migration file exists");
  const sql = readFileSync(new URL(file, MIGRATIONS), "utf8");
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ""), /\b(ALTER|DROP|INSERT|DELETE FROM|UPDATE \w+ SET)\b/i, "additive only");
  const before = new FakeD1();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f !== file).sort()) before.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  const had = new Set(before.rows("SELECT name FROM sqlite_master").map((r) => r.name));
  before.exec(sql);
  const added = before.rows("SELECT type, name FROM sqlite_master").filter((r) => !had.has(r.name) && !r.name.startsWith("sqlite_"));
  assert.deepEqual(added.map((r) => r.name).sort(), [...OBJECTS].sort());
  assert.deepEqual(added.reduce((m, r) => ({ ...m, [r.type]: (m[r.type] || 0) + 1 }), {}), { table: 1, index: 2, trigger: 2 });
  const shape = () => before.rows("SELECT type, name, sql FROM sqlite_master ORDER BY name");
  const once = shape();
  before.exec(sql);
  assert.deepEqual(shape(), once, "idempotent");

  const env = newEnv();
  const ins = (over = {}) => {
    const r = { universe_id: "u1", pipeline: "coverage", feedback_id: ++seq, item_id: 1, subject: "TST", subject_name: null, source_key: "syn_src_a",
      event_type: "contract", label: "high", rank: 90, seen_grade_id: 1, seen_score: 45, seen_band: "borderline", residual: 45, headline: null,
      title: "Synthetic title", labelled_at: ago(HOUR), at: ago(0), v: 1, ...over };
    return env.DB.db.prepare(RX.RAISE_SQL.insert).run(...Object.values(r));
  };
  ins();
  assert.equal(count(env), 1);
  assert.equal(Number(ins({ feedback_id: seq }).changes), 0, "a second insert of one label keeps one row");
  for (const bad of [{ label: "noise" }, { label: "too_high" }, { rank: 80 }, { seen_score: 101 }, { seen_score: -1 }, { residual: 0 }, { residual: -1 },
    { title: "x".repeat(301) }, { pipeline: "replay" }, { subject: "" }, { subject: "S".repeat(81) }, { source_key: "" }, { headline: "h".repeat(161) },
    { event_type: "e".repeat(61) }, { subject_name: "n".repeat(81) }, { v: 0 }, { universe_id: null }]) {
    assert.throws(() => ins(bad), /CHECK|NOT NULL/, JSON.stringify(bad));
  }
  assert.throws(() => env.DB.db.exec("UPDATE raise_examples SET residual = 2"), /append-only/);
  assert.throws(() => env.DB.db.exec("DELETE FROM raise_examples"), /append-only/);
  assert.equal(count(env), 1);
});

// --- RX-2 ----------------------------------------------------------------------------------------
test("RX-2: one row per raise that moved its card; none for other labels, a raise that moved nothing, no grade or a duplicate; clipped by code points; a second tick adds 0", async () => {
  const env = newEnv();
  const keep = [];
  keep.push(raised(env, "high", 45, { grade: { event_type: "guidance" }, item: { headline: "Synthetic headline for the high raise" } }));
  keep.push(raised(env, "medium", 65));
  keep.push(raised(env, "too_low", 80));
  keep.push(raised(env, "high", 85));
  keep.push(raised(env, "too_low", 95));
  const skip = [raised(env, "low", 50), raised(env, "noise", 50), raised(env, "too_high", 50), raised(env, "medium", 75), raised(env, "high", 92),
    raised(env, "high", undefined), raised(env, "high", null)];
  // Clipping: a title of 299 letters then an emoji at the cut, a 200-char headline, a 100-char aux name, a 70-char event type.
  const longTitle = `${"t".repeat(299)}\u{1F600}more`;
  const [ct] = raised(env, "high", 30, { item: { title: longTitle, headline: "h".repeat(200) }, grade: { event_type: "e".repeat(70) }, label: { universe: "u7" } });
  const [ai, ag, af] = auxRaised(env, "medium", 50, { entity: "N".repeat(100) });
  const [ai2, , af2] = auxRaised(env, "high", 60, { entity: "Synthetic Entity Two" });
  auxRaised(env, "medium", 83);

  const r = await tick(env);
  assert.deepEqual(r.coverage, { read: 6, kept: 6, written: 6, refused: 0 }); // only labels that moved their card are read
  assert.deepEqual(r.aux, { read: 2, kept: 2, written: 2, refused: 0 });
  const rows = q(env, "SELECT * FROM raise_examples WHERE pipeline = 'coverage' ORDER BY feedback_id");
  assert.deepEqual(rows.map((x) => x.feedback_id), [...keep.map((k) => k[2]), q(env, "SELECT id FROM feedback WHERE item_id = ?", ct)[0].id]);
  for (const [, , f] of skip) assert.equal(count(env, `feedback_id = ${f} AND pipeline = 'coverage'`), 0);
  const first = rows[0];
  assert.deepEqual({ ...first, id: 0, at: "", labelled_at: "" }, { id: 0, universe_id: "u1", pipeline: "coverage", feedback_id: keep[0][2], item_id: keep[0][0],
    subject: "TST", subject_name: null, source_key: "syn_src_a", event_type: "guidance", label: "high", rank: 90, seen_grade_id: keep[0][1], seen_score: 45,
    seen_band: "borderline", residual: 45, headline: "Synthetic headline for the high raise", title: q(env, "SELECT title FROM items WHERE id = ?", keep[0][0])[0].title,
    labelled_at: "", at: "", v: 1 });
  assert.equal(first.at, iso(NOW));
  assert.equal(first.labelled_at, q(env, "SELECT created_at FROM feedback WHERE id = ?", keep[0][2])[0].created_at);
  assert.deepEqual(rows.map((x) => [x.label, x.rank, x.residual]), [["high", 90, 45], ["medium", 70, 5], ["too_low", 70, 10], ["high", 90, 5],
    ["too_low", 70, 10], ["high", 90, 60]]);
  const clipped = rows.at(-1);
  assert.equal(clipped.universe_id, "u7", "the universe of the label row");
  assert.equal(Array.from(clipped.title).length, 300);
  assert.ok(clipped.title.endsWith("\u{1F600}"), "the emoji at the cut stays whole");
  assert.equal(clipped.headline.length, 160);
  assert.equal(clipped.event_type.length, 60);
  const auxRows = q(env, "SELECT * FROM raise_examples WHERE pipeline = 'aux' ORDER BY feedback_id");
  assert.deepEqual(auxRows.map((x) => [x.feedback_id, x.item_id, x.subject, x.source_key, x.seen_grade_id, x.event_type]),
    [[af, ai, "syn_entity", "syn_aux_src", ag, "grant"], [af2, ai2, "syn_entity", "syn_aux_src", auxRows[1].seen_grade_id, "grant"]]);
  assert.equal(auxRows[0].subject_name, "N".repeat(80), "the graded entity name, clipped");
  assert.equal(auxRows[1].subject_name, "Synthetic Entity Two", "the name on the grade the analyst saw");

  const again = await tick(env);
  assert.deepEqual([again.coverage.written, again.aux.written], [0, 0]);
  assert.equal(count(env), 8);
});

test("RX-2: with 201 raises waiting in one pipeline, one tick writes exactly 200 rows and the next the remaining 1", async () => {
  assert.equal(RX.CAPTURE_LIMIT, 200);
  const env = newEnv();
  for (let k = 0; k < 201; k++) raised(env, "high", 40 + (k % 40));
  const db = wrap(env.DB);
  const first = await RX.raiseExamplesTick({ ...env, DB: db, RAISE_EXAMPLES: "record" }, { now: NOW });
  assert.deepEqual(first.coverage, { read: 200, kept: 200, written: 200, refused: 0 });
  assert.equal(count(env), 200);
  assert.ok(db.seen.filter((s) => s.includes("FROM feedback f")).every((s) => /LIMIT 200\s*$/.test(s)));
  const second = await tick(env);
  assert.deepEqual(second.coverage, { read: 1, kept: 1, written: 1, refused: 0 });
  assert.equal(count(env), 201);
  assert.equal((await tick(env)).coverage.read, 0);
});

test("RX-2: raise-type labels that moved nothing never hold the cursor: 200 of them before a raise, it is kept in one tick; trailing ones are not read again", async () => {
  const env = newEnv();
  for (let k = 0; k < 200; k++) raised(env, k % 2 ? "medium" : "high", k % 2 ? 75 : 95);
  for (let k = 0; k < 5; k++) raised(env, "high", null);
  const [, , f] = raised(env, "high", 45);
  for (let k = 0; k < 10; k++) raised(env, "high", 95);
  for (let k = 0; k < 3; k++) auxRaised(env, "medium", 83);
  const [, , af] = auxRaised(env, "too_low", 90);
  const first = await tick(env);
  assert.deepEqual(first.coverage, { read: 1, kept: 1, written: 1, refused: 0 });
  assert.deepEqual(first.aux, { read: 1, kept: 1, written: 1, refused: 0 });
  assert.deepEqual(q(env, "SELECT pipeline, feedback_id FROM raise_examples ORDER BY pipeline").map((x) => [x.pipeline, x.feedback_id]), [["aux", af], ["coverage", f]]);
  const second = await tick(env);
  assert.deepEqual([second.coverage.read, second.aux.read], [0, 0]);
  // The candidate reads stay a primary-key range on the label rows, with the item and grade by primary key.
  for (const p of ["coverage", "aux"]) {
    const plan = env.DB.rows(`EXPLAIN QUERY PLAN ${RX.RAISE_SQL.candidates[p]}`, 0).map((r) => r.detail);
    assert.match(plan[0], /^SEARCH f USING INTEGER PRIMARY KEY \(rowid>\?\)$/, plan.join(" | "));
    // LABEL_REMOVE (on by default): one probe of label_removals per row read, on its covering unique index.
    assert.ok(plan.slice(1).every((l) => /USING INTEGER PRIMARY KEY \(rowid=\?\)( LEFT-JOIN)?$/.test(l) || /^CORRELATED SCALAR SUBQUERY \d+$/.test(l)
      || l === "SEARCH lr_ USING COVERING INDEX label_removals_label (pipeline=? AND feedback_id=?)"), plan.join(" | "));
  }
});

// --- RX-3 ----------------------------------------------------------------------------------------
test("RX-3: raiseResidual > 0 exactly when the lift counts the label in force, for every label and score 0-100", () => {
  const now = Date.UTC(2026, 2, 18);
  for (const value of ["high", "medium", "too_low", "low", "noise", "too_high", "mute", null]) {
    for (let s = 0; s <= 100; s++) {
      const row = { id: 1, item_id: 1, ticker: "TST", label: value, created_at: iso(now - HOUR), grade_id: 1, score: s, source_key: "syn_src_a", entity_key: "syn_entity" };
      const lift = buildLift({ coverage: [row], aux: [row] }, { now });
      const r = RX.raiseResidual(value, s);
      assert.equal(r > 0, lift.labels_in_force.coverage === 1, `${value} ${s}`);
      assert.equal(r > 0, lift.labels_in_force.aux === 1, `${value} ${s} aux`);
    }
  }
  for (const s of [null, undefined, "", NaN, "x", true]) assert.equal(RX.raiseResidual("high", s), 0, String(s));
  assert.equal(RX.raiseResidual("medium", 75), 0);
  assert.equal(RX.raiseResidual("high", 85), 5);
  assert.equal(RX.raiseResidual("too_low", 95), 10);
});

// --- RX-4 ----------------------------------------------------------------------------------------
test("RX-4: off, unset or unknown makes no D1 call; a missing table, a refused insert and a hanging D1 never throw; the cron goes on and never logs", async () => {
  for (const v of [undefined, "", "off", " OFF ", "replay", "yes", "recorded"]) {
    const env = newEnv();
    raised(env, "high", 45);
    const db = wrap(env.DB);
    assert.deepEqual(await RX.raiseExamplesTick({ ...env, DB: db, RAISE_EXAMPLES: v }, { now: NOW }), { off: true }, String(v));
    assert.equal(db.seen.length, 0, String(v));
  }
  for (const v of ["record", " RECORD ", "on", "On"]) assert.notEqual(RX.raiseMode({ RAISE_EXAMPLES: v }), "off", v);

  const warns = [];
  const warn = mock.method(console, "warn", (...a) => { warns.push(a); });
  const log = mock.method(console, "log", () => { throw new Error("console.log called"); });
  try {
    RX.resetRaiseWarnings();
    { // the table missing
      const env = newEnv();
      raised(env, "high", 45);
      env.DB.db.exec("DROP TABLE raise_examples");
      const r = await tick(env);
      assert.deepEqual(r, { coverage: { error: true }, aux: { error: true } });
    }
    { // one refused row does not block the next
      const env = newEnv();
      const [, , f1] = raised(env, "high", 45);
      const [, , f2] = raised(env, "high", 46);
      let n = 0;
      const db = wrap(env.DB, { batch: (stmts, t) => { if (++n === 1) throw new Error("synthetic refusal with private text"); return t.batch(stmts); } });
      const r = await RX.raiseExamplesTick({ ...env, DB: db, RAISE_EXAMPLES: "record" }, { now: NOW });
      assert.deepEqual(r.coverage, { read: 2, kept: 2, written: 1, refused: 1 });
      assert.deepEqual(q(env, "SELECT feedback_id FROM raise_examples").map((x) => x.feedback_id), [f2]);
      assert.equal(count(env, `feedback_id = ${f1}`), 0);
    }
    { // a hanging D1 returns by the timer
      const env = newEnv();
      raised(env, "high", 45);
      const db = wrap(env.DB, { prepare: () => ({ bind: () => ({ first: () => new Promise(() => {}), all: () => new Promise(() => {}) }) }) });
      const t0 = Date.now();
      const r = await RX.raiseExamplesTick({ ...env, DB: db, RAISE_EXAMPLES: "record" }, { now: NOW, timerMs: 50 });
      assert.deepEqual(r, { timeout: true });
      assert.ok(Date.now() - t0 < 2000);
    }
    for (const [tag, e] of warns) assert.match(tag, /^raise examples: (capture|insert|timer) unavailable$/), assert.ok(["Error", "Timeout"].includes(e), String(e));
    assert.ok(!warns.flat().some((x) => String(x).includes("private text")), "no message is logged");
    assert.equal(new Set(warns.map((w) => w[0])).size, warns.length, "one warn per tag");
  } finally { warn.mock.restore(); log.mock.restore(); }

  // The whole cron tick: the same logged stages with the switch off and with record, the raises captured, no raise log line.
  const cron = async (env) => {
    const labels = [], errors = [], warnsC = [];
    const l = mock.method(console, "log", (x) => { labels.push(x); });
    const e = mock.method(console, "error", (x) => { errors.push(String(x)); });
    const w = mock.method(console, "warn", (x) => { warnsC.push(String(x)); });
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response("offline", { status: 404 });
    try {
      const waits = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    } finally { l.mock.restore(); e.mock.restore(); w.mock.restore(); globalThis.fetch = realFetch; }
    return { labels, errors, warns: warnsC };
  };
  const off = newEnv();
  raised(off, "high", 45);
  const on = newEnv({ RAISE_EXAMPLES: "record" });
  raised(on, "high", 45);
  const a = await cron(off), b = await cron(on);
  assert.deepEqual(b.labels, a.labels);
  assert.deepEqual(b.errors, a.errors);
  assert.ok(!b.labels.some((x) => /raise/i.test(String(x))));
  assert.ok(!b.warns.some((x) => /raise/i.test(x)));
  assert.equal(count(off), 0);
  assert.equal(count(on), 1);
  // A stage that throws: the cron still ends, with one fixed-tag warn.
  const broken = newEnv({ RAISE_EXAMPLES: "record" });
  broken.DB.db.exec("DROP TABLE raise_examples");
  RX.resetRaiseWarnings();
  const c = await cron(broken);
  assert.deepEqual(c.labels, a.labels);
  assert.deepEqual(c.warns.filter((x) => /raise/.test(x)), ["raise examples: capture unavailable"]);
});

// --- RX-5, RX-L ----------------------------------------------------------------------------------
function walk(dir, keep) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const u = new URL(n, dir);
    if (statSync(u).isDirectory()) { if (n !== "node_modules") out.push(...walk(new URL(`${n}/`, dir), keep)); } else if (keep(n)) out.push(u);
  }
  return out;
}
test("RX-5: no UPDATE, DELETE or REPLACE of raise_examples in worker code, scripts or the grader", () => {
  const sources = [...walk(new URL("worker/src/", ROOT), (n) => /\.m?js$/.test(n)), ...walk(new URL("scripts/", ROOT), () => true),
    ...walk(new URL("grader/", ROOT), () => true)];
  assert.ok(sources.length > 50);
  const bad = /\b(UPDATE\s+raise_examples|DELETE\s+FROM\s+raise_examples|REPLACE\s+INTO\s+raise_examples|INSERT\s+OR\s+REPLACE\s+INTO\s+raise_examples)\b/i;
  const found = sources.filter((u) => bad.test(readFileSync(u, "utf8"))).map((u) => u.pathname);
  assert.deepEqual(found, []);
  const own = readFileSync(new URL("worker/src/raise-examples.js", ROOT), "utf8");
  assert.ok(/INSERT INTO raise_examples/.test(own) && /ON CONFLICT \(pipeline, feedback_id\) DO NOTHING/.test(own));
  assert.doesNotMatch(own, /DO\s+UPDATE/i);
});

test("RX-L: no console call in raise-examples.js passes an error or its message; the cron line warns with a fixed tag and the error's name", () => {
  const own = readFileSync(new URL("worker/src/raise-examples.js", ROOT), "utf8");
  const calls = [...own.matchAll(/console\.(\w+)\(([^;\n]*)\)/g)];
  assert.ok(calls.length >= 1);
  assert.ok(!calls.some((m) => m[1] === "log"), "never console.log");
  for (const [, , args] of calls) {
    assert.doesNotMatch(args, /\.message|\bString\(e|,\s*e\s*(\)|,|$)|\(e\)/, args);
    assert.match(args, /e\?\.name \|\| "Error"/, args);
  }
  const index = readFileSync(new URL("worker/src/index.js", ROOT), "utf8");
  const line = index.split("\n").find((l) => l.includes("raiseExamplesTick(env"));
  assert.ok(line, "the cron line exists");
  assert.match(line, /catch \(e\) \{ console\.warn\("raise examples unavailable", e\?\.name \|\| "Error"\); \}/);
  assert.doesNotMatch(line, /message|console\.log/);
  // The stage line is the last of the tick, after the text stages.
  const sched = index.slice(index.indexOf("async scheduled("));
  assert.ok(sched.indexOf("raiseExamplesTick(") > sched.indexOf("textStages(env"));
});

// --- RX-6 ----------------------------------------------------------------------------------------
test("RX-6: in force: a later Noise, Low or Too high retires; a later raise replaces; coverage per item and ticker, aux per item", async () => {
  const env = newEnv({ RAISE_EXAMPLES: "record" });
  const at = (m) => ({ at: ago(m * MIN) });
  const retired = [];
  for (const later of ["noise", "low", "too_high"]) {
    const [i, g] = raised(env, "high", 45, { label: at(50) });
    label(env, i, later, g, at(40));
    retired.push(i);
  }
  const [r, rg] = raised(env, "medium", 60, { label: at(50) });
  const replacer = label(env, r, "high", rg, at(30));
  // One item labelled under two tickers: each ticker's latest label counts apart.
  const [x, xg] = raised(env, "high", 50, { label: at(50) });
  const x2 = label(env, x, "too_low", xg, { ticker: "TS2", at: ago(45 * MIN) });
  label(env, x, "noise", xg, { ticker: "TS2", at: ago(20 * MIN) });
  const xKeep = q(env, "SELECT id FROM feedback WHERE item_id = ? AND ticker = 'TST'", x)[0].id;
  // Aux: per item.
  const [ai, ag] = auxRaised(env, "medium", 50, { at: ago(50 * MIN) });
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, created_at) VALUES (?, 'noise', ?, ?)").run(ai, ag, ago(10 * MIN));
  const [, , aKeep] = auxRaised(env, "high", 50);

  await tick(env);
  const res = await worker.fetch(new Request("https://zenith.example.com/v1/admin/raise-examples?kind=coverage", { headers: { authorization: `Bearer ${TOKENS.ADMIN_TOKEN}` } }), env);
  const body = await res.json();
  assert.equal(body.in_feedback, 2, JSON.stringify(body));
  const inForce = q(env, RX.RAISE_SQL.inForce.coverage.replace("?1", "'u1'").replaceAll("?2", "NULL")).filter((r0) => RX.raiseResidual(r0.label, r0.score) > 0).map((r0) => r0.feedback_id);
  assert.deepEqual(inForce.sort((a, b) => a - b), [replacer, xKeep].sort((a, b) => a - b));
  assert.ok(!inForce.includes(x2));
  for (const i of retired) assert.ok(!q(env, "SELECT id FROM feedback WHERE item_id = ?", i).some((f) => inForce.includes(f.id)));
  const auxIn = q(env, RX.RAISE_SQL.inForce.aux.replace("?1", "'u1'").replaceAll("?2", "NULL")).filter((r0) => RX.raiseResidual(r0.label, r0.score) > 0).map((r0) => r0.feedback_id);
  assert.deepEqual(auxIn, [aKeep]);
  // Every raise row stays (sealed); in force is computed when read.
  assert.equal(count(env), 3 + 2 + 2 + 2);
});

// --- RX-7 ----------------------------------------------------------------------------------------
async function get(env, path, role = "admin") {
  const headers = role ? { authorization: `Bearer ${TOKENS[`${role.toUpperCase()}_TOKEN`]}` } : {};
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers }), env);
  return { status: r.status, body: await r.json(), ct: r.headers.get("content-type"), cc: r.headers.get("cache-control") };
}
test("RX-7: the admin route: 401 without a token, 403 for app and grader, 200 for admin; 400 for a bad kind or key; values equal independent SQL; no write", async () => {
  assert.deepEqual(ALLOW["GET /v1/admin/raise-examples"], ["admin"]);
  const env = newEnv({ RAISE_EXAMPLES: "record", RAISE_EXAMPLES_AUX: " ON " });
  const [a] = raised(env, "high", 45);
  raised(env, "medium", 65, { item: { source_key: "syn_src_b" } });
  raised(env, "too_low", 80, { item: { ticker: "TS2" }, label: { ticker: "TS2" } });
  const [gi] = raised(env, "high", 50);
  raised(env, "medium", 75);
  env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, title, first_seen, first_seen_rule, expect, ref, active, added_at)
      VALUES ('SYNG1', 'anchor', 'rule', 'TST', 'syn_src_a', 'Synthetic golden', ?, 'real', '{}', ?, 0, ?)`).run(ago(DAY), `item:${gi}`, ago(DAY));
  env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, title, first_seen, first_seen_rule, expect, ref, active, added_at)
      VALUES ('SYNG2', 'anchor', 'rule', 'TST', 'syn_src_a', 'Synthetic golden two', ?, 'real', '{}', 'item:12x', 1, ?)`).run(ago(DAY), ago(DAY));
  auxRaised(env, "medium", 50);
  await tick(env);
  raised(env, "high", 30); // not captured yet: missing 1
  // Not captured yet, on a golden-referenced item: missing, and never counted as held.
  const [gu] = raised(env, "too_low", 60);
  env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, title, first_seen, first_seen_rule, expect, ref, active, added_at)
      VALUES ('SYNG3', 'anchor', 'rule', 'TST', 'syn_src_a', 'Synthetic golden three', ?, 'real', '{}', ?, 1, ?)`).run(ago(DAY), `item:${gu}`, ago(DAY));

  const path = "/v1/admin/raise-examples?kind=coverage";
  assert.equal((await get(env, path, null)).status, 401);
  assert.equal((await get(env, path, "app")).status, 403);
  assert.equal((await get(env, path, "grader")).status, 403);
  for (const bad of ["", "?kind=replay", "?kind=coverage&subject=", "?kind=coverage&subject=T%20ST", `?kind=coverage&source=${"s".repeat(121)}`, "?kind=aux&source=a%27b"]) {
    const r = await get(env, `/v1/admin/raise-examples${bad}`);
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.error, RX.RAISE_BAD_QUERY);
  }
  const before = q(env, "SELECT COUNT(*) AS n FROM raise_examples")[0].n;
  const r = await get(env, path);
  assert.equal(r.status, 200);
  assert.deepEqual([r.ct, r.cc], ["application/json; charset=utf-8", "no-store"]);
  const indep = q(env, `SELECT f.id, f.item_id, COALESCE(f.ticker, i.ticker) AS subject, f.label, g.score,
      EXISTS (SELECT 1 FROM raise_examples x WHERE x.pipeline = 'coverage' AND x.feedback_id = f.id) AS kept
    FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id
    WHERE f.id = (SELECT MAX(n.id) FROM feedback n WHERE n.item_id = f.item_id AND n.ticker IS f.ticker)`)
    .filter((x) => RX.raiseResidual(x.label, x.score) > 0);
  const keptN = indep.filter((x) => x.kept).length;
  assert.deepEqual({ ...r.body, as_of: null }, { switch: { examples: "record", aux: "on" }, kind: "coverage", as_of: null, in_feedback: indep.length, kept: keptN,
    missing: indep.length - keptN, held_test: 1, subjects: [{ subject: "TST", kept: 3, held_test: 1 }, { subject: "TS2", kept: 1, held_test: 0 }],
    preview: null, cut: false });
  assert.deepEqual([indep.length, keptN], [6, 4]);
  assert.ok(indep.some((x) => x.item_id === a));
  // Filters.
  assert.deepEqual((await get(env, `${path}&subject=TS2`)).body.in_feedback, 1);
  assert.deepEqual((await get(env, `${path}&source=syn_src_b`)).body.in_feedback, 1);
  assert.deepEqual((await get(env, `${path}&subject=TST&source=syn_src_b`)).body.in_feedback, 1);
  const auxR = (await get(env, "/v1/admin/raise-examples?kind=aux")).body;
  assert.deepEqual([auxR.in_feedback, auxR.kept, auxR.missing, auxR.held_test, auxR.subjects], [1, 1, 0, 0, [{ subject: "syn_entity", kept: 1, held_test: 0 }]]);
  // Works in every mode; the switch is reported.
  const offEnv = { ...env, RAISE_EXAMPLES: undefined, RAISE_EXAMPLES_AUX: undefined };
  assert.deepEqual((await get(offEnv, path)).body.switch, { examples: "off", aux: "off" });
  // No write: every statement the route prepares is a SELECT.
  const db = wrap(env.DB);
  await get({ ...env, DB: db }, path);
  assert.ok(db.seen.length > 0 && db.seen.every((s) => /^\s*SELECT\b/i.test(s)), db.seen.join("\n"));
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM raise_examples")[0].n, before);
  // A failed read: 500 with a fixed error, never a message.
  const broken = newEnv();
  broken.DB.db.exec("DROP TABLE raise_examples");
  const warn = mock.method(console, "warn", () => {});
  try {
    const b = await get(broken, path);
    assert.deepEqual([b.status, b.body], [500, { error: "raise examples unavailable" }]);
  } finally { warn.mock.restore(); }
});

// --- RX-8 ----------------------------------------------------------------------------------------
test("RX-8: raise_kept: ok when every raise in force is kept, warn on a missing one, ok with {switch: off} when off; its place in the daily checks", async () => {
  assert.equal(C.CHECKS[18], "raise_kept");
  assert.equal(C.CHECKS.indexOf("raise_kept"), C.CHECKS.indexOf("why_kept") + 1);
  const env = newEnv();
  raised(env, "high", 45);
  auxRaised(env, "medium", 50);
  const c = (raises) => ({ db: env.DB, universe: "u1", raises });
  for (const m of [undefined, "off"]) {
    const db = wrap(env.DB);
    assert.deepEqual(await RX.raiseKeptCheck({ db, universe: "u1", raises: m }), { status: "ok", value: 0, expect: 0, detail: { switch: "off" } });
    assert.equal(db.seen.length, 0);
  }
  let r = await RX.raiseKeptCheck(c("record"));
  assert.deepEqual(r, { status: "warn", value: 0, expect: 2, detail: { switch: "record", coverage: { expect: 1, kept: 0, missing: 1 }, aux: { expect: 1, kept: 0, missing: 1 } } });
  await tick(env);
  r = await RX.raiseKeptCheck(c("on"));
  assert.deepEqual([r.status, r.value, r.expect], ["ok", 2, 2]);
  // A later Noise retires a kept raise: still ok (expect counts raises in force only).
  const i = q(env, "SELECT item_id, grade_id FROM feedback LIMIT 1")[0];
  label(env, i.item_id, "noise", i.grade_id, { at: ago(MIN) });
  r = await RX.raiseKeptCheck(c("record"));
  assert.deepEqual([r.status, r.value, r.expect], ["ok", 1, 1]);

  // Through runChecks: the mode comes from the env; ok on a system with no label.
  const clean = newEnv();
  const day = "2026-03-17";
  for (const extra of [{}, { RAISE_EXAMPLES: "record" }]) {
    const out = await C.runChecks({ ...clean, ...extra }, { now: NOW, day, dry: true });
    const row = out.rows.find((x) => x.check_id === "raise_kept");
    assert.deepEqual([row.status, row.value, row.expect], ["ok", 0, 0], JSON.stringify(extra));
  }
  const warnEnv = newEnv({ RAISE_EXAMPLES: "record" });
  raised(warnEnv, "high", 45);
  const out = await C.runChecks(warnEnv, { now: NOW, day, dry: true });
  const row = out.rows.find((x) => x.check_id === "raise_kept");
  assert.deepEqual([row.status, row.value, row.expect, row.detail.coverage.missing], ["warn", 0, 1, 1]);

  // The 00:50Z check runs before that tick's capture: a raise made 3 minutes before the check is not yet due, so the
  // tile stays ok; one made 20 minutes before and still not kept is missing.
  const young = newEnv({ RAISE_EXAMPLES: "record" });
  raised(young, "high", 45, { label: { at: ago(2 * HOUR) } });
  auxRaised(young, "medium", 50, { at: ago(2 * HOUR) });
  await tick(young);
  const [yi, yg] = raised(young, "high", 40, { label: { at: ago(3 * MIN) } });
  auxRaised(young, "too_low", 60, { at: ago(3 * MIN) });
  let yr = (await C.runChecks(young, { now: NOW, day, dry: true })).rows.find((x) => x.check_id === "raise_kept");
  assert.deepEqual([yr.status, yr.value, yr.expect], ["ok", 2, 2], JSON.stringify(yr));
  label(young, yi, "too_low", yg, { at: ago(20 * MIN) });
  yr = (await C.runChecks(young, { now: NOW, day, dry: true })).rows.find((x) => x.check_id === "raise_kept");
  assert.deepEqual([yr.status, yr.value, yr.expect, yr.detail.coverage.missing], ["warn", 2, 3, 1], JSON.stringify(yr));
  // The admin route counts every raise in force, however young (its missing is the capture lag).
  assert.equal((await get(young, "/v1/admin/raise-examples?kind=aux")).body.missing, 1);
});
