// Owner grades 1-100 (worker/src/owner-grades.js, OWNER_GRADES exactly "on"): the module, the lift's owner rule,
// the two routes and the label routes' answer.
//  W-F3-6:  parseOwnerScore: 1-100 integers; a label is optional, and one that is not the grade's own is refused.
//  W-F3-8:  the lift counts an owner grade above the score the owner saw (residual capped at 20), never one at or below it.
//  W-F3-10: GET /v1/scale reads nothing, answers the same with the switch off, and the grader role gets 403.
//  W-F3-13: lift.js's inline switch check agrees with ownerGradesOn; the lift cache never serves the other mode's lift.
//  W-F3-14: raiseRank's SQL: an unscored card graded 50 places at 50, never NULL; 20 keeps today's rule; nothing is lowered.
//  W-F3-16: GET /v1/tune/state with the switch off answers 409 with no D1 call.
//  W-F3-17: POST /v1/feedback and /v1/aux/feedback with owner_score make one read after the grade is saved and answer
//           the lift it moved; a failing read answers lift null with the grade saved; a label-only body has no lift.
//  W-F3-18: GET /v1/tune/state makes exactly six reads and no write, binds the caller's universe, and answers exactly
//           its keys; the gap weeks start on Monday and rows with no owner grade are not counted.
// Synthetic rows only (example.com, syn_* sources). Two plain covered tickers are picked from covered.json at run time.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, spyDb, TOKENS, ORIGIN } from "./helpers/portal.js";
import { D1 } from "./helpers/d1.js";
import { ownTempDir } from "./helpers/temp.js";

const { worker, imp } = await loadWorkerModule();
const OG = await imp("owner-grades.js");
const SB = await imp("score-bands.js");
const lift = await imp("lift.js");
const raise = await imp("raise.js");
const { ownerRank, universeOf } = await imp("lib.js");
const { TUNE, scopeOffset } = await imp("tune-math.js");

const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// A fixed, synthetic "now": Wednesday 2026-03-18.
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
test.beforeEach(() => mock.timers.enable({ apis: ["Date"], now: NOW }));
test.afterEach(() => mock.timers.reset());

let serial = 0;
function card(env, score, { ticker = CT, source_key = "syn_s" } = {}) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
    .run(800_000 + n, source_key, ticker, `https://example.com/ogm/${n}`, `Synthetic owner module item ${n}`, ago(3 * HOUR), ago(HOUR), ago(HOUR)).lastInsertRowid);
  if (score === undefined) return id;
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '[]', 0.8, 1, ?)`).run(id, ticker, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return id;
}
function auxCard(env, score, { source_key = "syn_c", entity_key = "synthco" } = {}) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(850_000 + n, source_key, entity_key, `https://example.com/ogma/${n}`, `Synthetic owner module aux item ${n}`, ago(3 * HOUR), ago(HOUR), ago(HOUR)).lastInsertRowid);
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '[]', 0.8, 1, ?)`).run(id, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return id;
}
async function call(env, method, path, body, role = "app") {
  const token = { app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN, admin: TOKENS.ADMIN_TOKEN }[role];
  const init = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, init), env, { waitUntil: () => {} });
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) };
}
// Records every statement run, with its binds.
function recorded(d, { fail } = {}) {
  const log = [];
  const wrap = (st) => ({ bind: (...a) => wrap(st.bind(...a)), sql: st.sql,
    all: () => { log.push([st.sql, st.args]); return st.all(); },
    first: (c) => { log.push([st.sql, st.args]); return st.first(c); },
    run: () => { log.push([st.sql, st.args]); return st.run(); } });
  return { log, db: d.db, exec: (s) => d.exec(s), batch: (s) => { log.push(["batch"]); return d.batch(s); },
    prepare: (sql) => { if (fail?.(sql)) throw new Error("synthetic D1 failure"); return wrap(d.prepare(sql)); } };
}
const isWrite = (sql) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql) || sql === "batch";

// --- W-F3-6 ------------------------------------------------------------------------------------------------
test("W-F3-6: parseOwnerScore accepts 1-100 with no label or its own label, refuses anything else", () => {
  assert.deepEqual(OG.parseOwnerScore({ owner_score: 85 }), { ok: true, owner_score: 85, label: "medium" });
  assert.deepEqual(OG.parseOwnerScore({ owner_score: "95", label: "HIGH" }), { ok: true, owner_score: 95, label: "high" });
  assert.deepEqual(OG.parseOwnerScore({ owner_score: 1, label: "" }), { ok: true, owner_score: 1, label: "noise" });
  for (const [o, l] of [[100, "high"], [90, "high"], [89, "medium"], [70, "medium"], [69, "low"], [30, "low"], [29, "noise"]]) {
    assert.equal(OG.parseOwnerScore({ owner_score: o }).label, l, String(o));
  }
  for (const body of [{ owner_score: 85, label: "high" }, { owner_score: 85, label: "too_low" }, { owner_score: 50, label: "medium" }, { owner_score: 0 },
    { owner_score: 101 }, { owner_score: 85.5 }, { owner_score: "8 5" }, { owner_score: "x" }, { owner_score: true }, { owner_score: [85] }]) {
    const r = OG.parseOwnerScore(body);
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.equal(typeof r.error, "string");
  }
  for (const v of [undefined, null, ""]) assert.equal(OG.hasOwnerScore({ owner_score: v }), false);
  assert.equal(OG.hasOwnerScore({ owner_score: 0 }), true);
});

// --- W-F3-8 ------------------------------------------------------------------------------------------------
const row = (o) => ({ id: ++serial, item_id: serial, ticker: "TST", label: "low", owner_score: null, created_at: ago(DAY), grade_id: 1, score: 50, source_key: "syn_a", ...o });
const srcLift = (L) => L.scopes.find((s) => s.scope_kind === "source" && s.scope_key === "syn_a")?.lift ?? 0;

test("W-F3-8: the lift counts an owner grade above the score seen, capped at 20, never one at or below it, whatever its label", () => {
  const at = { now: NOW };
  // Three grades 30 above the score seen count as three raises of 20 (the cap).
  const three = [0, 1, 2].map(() => row({ owner_score: 80, label: "medium" }));
  const want = scopeOffset([0, 1, 2].map(() => ({ r: TUNE.R, age: 1 })), { kind: "source" }).from_grades;
  assert.ok(want > 0);
  assert.equal(srcLift(lift.buildLift({ coverage: three }, at)), want);
  assert.equal(srcLift(lift.buildLift({ coverage: [0, 1, 2].map(() => row({ owner_score: 70, label: "medium" })) }, at)), want, "o - s = 20");
  // At or below the score seen: never a raise, even under a raise label.
  for (const o of [50, 49, 30, 1]) {
    const L = lift.buildLift({ coverage: [0, 1, 2, 3, 4].map(() => row({ owner_score: o, label: "high" })) }, at);
    assert.equal(L.scopes.length, 0, `owner ${o}`);
    assert.equal(L.labels_in_force.coverage, 0);
  }
  // The same rows without the owner grade (the off reads): the label rule, unchanged.
  const legacy = [0, 1, 2].map(() => row({ label: "high", owner_score: undefined }));
  for (const r of legacy) delete r.owner_score;
  assert.equal(srcLift(lift.buildLift({ coverage: legacy }, at)), scopeOffset([0, 1, 2].map(() => ({ r: 40, age: 1 })), { kind: "source" }).from_grades);
  // A small raise counts but does not agree (under MIN_R).
  const small = scopeOffset([0, 1, 2].map(() => ({ r: 3, age: 1 })), { kind: "source" });
  assert.equal(lift.scopeStats([0, 1, 2].map(() => row({ owner_score: 53 })), "coverage", { source: "syn_a" }, at).source.n_agree, small.n_agree);
  // scopeStats: every scope, a lift of 0 included; a scope with no raise is { key, 0, 0 }.
  const two = lift.scopeStats(three.slice(0, 2), "coverage", { source: "syn_a", company: "TST" }, at);
  assert.deepEqual(two.source, { key: "syn_a", lift: 0, n_agree: 2 });
  assert.deepEqual(lift.scopeStats([], "aux", { source: "syn_z", company: null }, at), { source: { key: "syn_z", lift: 0, n_agree: 0 }, company: { key: null, lift: 0, n_agree: 0 } });
});

// --- W-F3-10 -----------------------------------------------------------------------------------------------
test("W-F3-10: GET /v1/scale reads nothing, answers the same with the switch off, and the grader role gets 403", async () => {
  const want = { coverage: SB.sliderZones("coverage"), aux: SB.sliderZones("aux"), note: SB.SLIDER_NOTE, label_map: SB.OWNER_LABEL_MAP, lift: lift.LIFT_PARAMS };
  let text = null;
  for (const extra of [{ OWNER_GRADES: "on" }, {}, { OWNER_GRADES: "off" }]) {
    const env = sessionEnv(extra);
    const spy = spyDb(env.DB);
    const e = { ...env, DB: spy };
    const r = await call(e, "GET", "/v1/scale");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, JSON.parse(JSON.stringify(want)));
    assert.equal(spy.seen.length, 0, "no read");
    text ??= r.text;
    assert.equal(r.text, text);
    assert.equal((await call(e, "GET", "/v1/scale", undefined, "admin")).status, 200);
    assert.equal((await call(e, "GET", "/v1/scale", undefined, "grader")).status, 403);
    assert.equal((await call(e, "GET", "/v1/tune/state", undefined, "grader")).status, 403);
    assert.equal(spy.seen.length, 0);
  }
  assert.deepEqual(want.lift, { k: 3, cap_source: 6, cap_company: 4, card_cap: 8, half_life_days: 30, max_age_days: 120 });
  assert.match(want.note, /never moves it down/);
});

// --- W-F3-13 -----------------------------------------------------------------------------------------------
test("W-F3-13: lift.js's inline switch check agrees with ownerGradesOn; one mapping; the cache never serves the other mode's lift", async () => {
  for (const v of [undefined, null, "", "off", "ON", "On", " on", "on ", "true", "1", "on"]) {
    assert.equal(OG.ownerGradesOn({ OWNER_GRADES: v }), v === "on", JSON.stringify(v));
    assert.equal(OG.ownerGradesOn({ OWNER_GRADES: v }), ({ OWNER_GRADES: v })?.OWNER_GRADES === "on");
  }
  assert.equal(OG.ownerGradesOn(undefined), false);
  const src = readFileSync(new URL("../worker/src/lift.js", import.meta.url), "utf8");
  assert.match(src, /const ownerMode = \(env\) => env\?\.OWNER_GRADES === "on";/);
  const pt = readFileSync(new URL("../worker/src/portal-today.js", import.meta.url), "utf8");
  assert.match(pt, /env\?\.OWNER_GRADES === "on"/);
  assert.equal(OG.labelFor, SB.labelFor);
  assert.equal(OG.isOwnerScore, SB.isOwnerScore);
  assert.equal(OG.OWNER_LABEL_MAP, SB.OWNER_LABEL_MAP);
  assert.deepEqual([...SB.OWNER_LABEL_MAP.map((x) => [...x])], [[90, "high"], [70, "medium"], [30, "low"], [1, "noise"]]);
  assert.equal(raise.OWNER_PLACE_MIN, SB.OWNER_LABEL_MAP.find(([, l]) => l === "low")[0]);
  // LIFT_LABELS_OWNER_SQL is LIFT_LABELS_SQL plus f.owner_score in the select list.
  for (const p of ["coverage", "aux"]) assert.equal(lift.LIFT_LABELS_OWNER_SQL[p].replace("f.label, f.owner_score,", "f.label,"), lift.LIFT_LABELS_SQL[p]);
  // Three owner raises the label rule would not count (a Low 30 above the score seen): a lift only in the owner mode.
  const env = sessionEnv();
  for (let i = 0; i < 3; i++) {
    const id = card(env, 40);
    env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, 'low', ?, (SELECT grade_id FROM items WHERE id = ?), ?, 69)")
      .run(id, CT, id, ago(HOUR));
  }
  const spy = spyDb(env.DB);
  const offEnv = { DB: spy }, onEnv = { DB: spy, OWNER_GRADES: "on" };
  const on1 = await lift.loadLift(onEnv, { now: NOW });
  assert.deepEqual(spy.seen, [lift.LIFT_LABELS_OWNER_SQL.coverage, lift.LIFT_LABELS_OWNER_SQL.aux]);
  assert.ok(on1.scopes.some((s) => s.scope_key === "syn_s" && s.lift > 0));
  const off1 = await lift.loadLift(offEnv, { now: NOW + 1000 });
  assert.deepEqual(spy.seen.slice(2), [lift.LIFT_LABELS_SQL.coverage, lift.LIFT_LABELS_SQL.aux], "a flip reads the other mode, never serves the cached one");
  assert.equal(off1.scopes.length, 0);
  assert.equal(await lift.loadLift(onEnv, { now: NOW + 2000 }), on1, "cached per mode");
  assert.equal(await lift.loadLift(offEnv, { now: NOW + 3000 }), off1);
  assert.equal(spy.seen.length, 4);
  // The admin preview measures the lift the views use.
  spy.seen.length = 0;
  await lift.liftPreview(onEnv, new URL("https://zenith.example.com/v1/admin/lift-preview"), {});
  assert.deepEqual(spy.seen.slice(0, 2), [lift.LIFT_LABELS_OWNER_SQL.coverage, lift.LIFT_LABELS_OWNER_SQL.aux]);
  spy.seen.length = 0;
  await lift.liftPreview(offEnv, new URL("https://zenith.example.com/v1/admin/lift-preview"), {});
  assert.deepEqual(spy.seen.slice(0, 2), [lift.LIFT_LABELS_SQL.coverage, lift.LIFT_LABELS_SQL.aux]);
});

// --- W-F3-14 -----------------------------------------------------------------------------------------------
test("W-F3-14: raiseRank with an owner grade: an unscored card graded 50 places at 50; 20 keeps today's rule; the lifted score is kept; nothing is lowered", () => {
  const db = new D1({ migrations: false });
  const withOwner = raise.raiseRank(ownerRank("?1", "?2"), "?1", "?2", "?3", "?4").score;
  const noKeep = raise.raiseRank(ownerRank("?1", "?2"), "?1", "?2", "?3").score;
  const today = raise.raiseRank(ownerRank("?1", "?2"), "?1", "?2").score;
  const v = (sql, ...a) => db.db.prepare(`SELECT ${sql} AS v`).get(...a).v;
  // [score, label, owner, keep, want]
  const cases = [[null, "low", 50, null, 50], [null, "noise", 20, null, null], [60, "medium", 85, null, 85], [80, "low", 50, null, 80], [66, "low", 60, 71, 71],
    [66, "low", 66, 71, 71], [66, "low", 68, 71, 71], [66, "medium", 75, 71, 75], [66, "low", 60, null, 66], [40, "high", 95, null, 95], [95, "high", 90, null, 95],
    [75, "noise", 20, null, 75], [null, "medium", 70, null, 70], [55, "too_low", null, null, 70], [43, null, null, null, 43], [92, "low", 30, null, 92]];
  for (const [s, l, o, k, want] of cases) {
    assert.equal(v(withOwner, s, l, o, k), want, `${s} ${l} ${o} ${k}`);
    if (k === null) assert.equal(v(noKeep, s, l, o), want, `${s} ${l} ${o} (no keep)`);
    // Never below today's placement, never below the grade (30+).
    const base = v(today, s, l);
    if (base !== null && want !== null) assert.ok(want >= base, `${s} ${l} ${o}`);
    if (o !== null && o >= 30) assert.ok(want >= o);
  }
  // A legacy label (no owner grade) places as today.
  for (const [s, l] of [[40, "medium"], [85, "high"], [41, "low"], [42, "noise"], [null, "medium"]]) assert.equal(v(withOwner, s, l, null, null), v(today, s, l));
});

// --- W-F3-16 -----------------------------------------------------------------------------------------------
test("W-F3-16: GET /v1/tune/state with the switch off answers 409 with no D1 call", async () => {
  for (const extra of [{}, { OWNER_GRADES: "off" }, { OWNER_GRADES: "ON" }]) {
    const env = sessionEnv(extra);
    const spy = spyDb(env.DB);
    const r = await call({ ...env, DB: spy }, "GET", "/v1/tune/state");
    assert.deepEqual([r.status, r.body], [409, { error: "owner grades are off" }]);
    assert.equal(spy.seen.length, 0);
  }
});

// --- W-F3-17 -----------------------------------------------------------------------------------------------
// The statements after the grade's INSERT and its audit INSERT.
const afterAudit = (log) => log.slice(log.findIndex(([s]) => /INSERT INTO audit_log/.test(s)) + 1);

test("W-F3-17: a third agreeing owner raise answers the source lift it moved, with one read after the grade is saved", async () => {
  const env = sessionEnv({ OWNER_GRADES: "on" });
  const raw = env.DB;
  const e = { ...env, DB: recorded(raw) };
  // Two earlier owner raises on syn_s, under the second ticker (so the card's company has none).
  for (let i = 0; i < 2; i++) assert.equal((await call(e, "POST", "/v1/feedback", { item_id: card(env, 50, { ticker: CT2 }), owner_score: 80 })).status, 200);
  const id = card(env, 50);
  e.DB.log.length = 0;
  const r = await call(e, "POST", "/v1/feedback", { item_id: id, owner_score: 80 });
  assert.equal(r.status, 200, r.text);
  const reads = afterAudit(e.DB.log);
  assert.equal(reads.length, 1);
  assert.equal(reads[0][0], lift.LIFT_LABELS_OWNER_SQL.coverage);
  assert.deepEqual(reads[0][1], [new Date(NOW - TUNE.MAX_AGE_DAYS * DAY).toISOString()]);
  const L = r.body.lift;
  assert.deepEqual(Object.keys(r.body), ["ok", "feedback_id", "grade_id", "ticker", "reason", "label", "lift"]);
  assert.equal(r.body.label, "medium", "80 over Claude's 50: different labels, the grade's own");
  assert.deepEqual({ ...L, after: L.after > 0 }, { scope: { kind: "source", key: "syn_s" }, n_agree: 3, of: 3, before: 0, after: true, in_force: false });
  assert.equal(L.after, scopeOffset([0, 1, 2].map(() => ({ r: 20, age: 0 })), { kind: "source" }).from_grades);
  // The row and its audit carry the grade.
  assert.deepEqual({ ...raw.db.prepare("SELECT label, owner_score, universe_id FROM feedback WHERE item_id = ?").get(id) }, { label: "medium", owner_score: 80, universe_id: "u1" });
  assert.equal(JSON.parse(raw.db.prepare("SELECT after_json FROM audit_log ORDER BY id DESC LIMIT 1").get().after_json).owner_score, 80);
  // A grade at or below Claude's moves nothing.
  const flat = await call(e, "POST", "/v1/feedback", { item_id: card(env, 60), owner_score: 55 });
  assert.equal(flat.body.lift.before, flat.body.lift.after);
  // in_force follows RAISE_LIFT.
  assert.equal((await call({ ...e, RAISE_LIFT: "on" }, "POST", "/v1/feedback", { item_id: card(env, 60), owner_score: 90 })).body.lift.in_force, true);
  // A label-only body: today's answer, no lift key and no read after the audit.
  e.DB.log.length = 0;
  const plain = await call(e, "POST", "/v1/feedback", { item_id: card(env, 60), label: "medium" });
  assert.deepEqual(Object.keys(plain.body), ["ok", "feedback_id", "grade_id", "ticker", "reason"]);
  assert.equal(afterAudit(e.DB.log).length, 0);
});

test("W-F3-17: a failing lift read answers lift null with the grade saved; the aux route answers the same way", async () => {
  const env = sessionEnv({ OWNER_GRADES: "on" });
  const failing = { ...env, DB: recorded(env.DB, { fail: (sql) => sql === lift.LIFT_LABELS_OWNER_SQL.coverage || sql === lift.LIFT_LABELS_OWNER_SQL.aux }) };
  const id = card(env, 50);
  const r = await call(failing, "POST", "/v1/feedback", { item_id: id, owner_score: 80 });
  assert.equal(r.status, 200);
  assert.equal(r.body.lift, null);
  assert.equal(env.DB.db.prepare("SELECT owner_score FROM feedback WHERE item_id = ?").get(id).owner_score, 80);
  const a = auxCard(env, 50);
  const ra = await call(failing, "POST", "/v1/aux/feedback", { item_id: a, owner_score: 80 });
  assert.deepEqual([ra.status, ra.body.lift], [200, null]);
  // Aux: two earlier raises on the same source and entity, then a third.
  const ok = { ...env, DB: recorded(env.DB) };
  for (let i = 0; i < 2; i++) await call(ok, "POST", "/v1/aux/feedback", { item_id: auxCard(env, 50, { source_key: "syn_x", entity_key: "otherco" }), owner_score: 80 });
  ok.DB.log.length = 0;
  const third = await call(ok, "POST", "/v1/aux/feedback", { item_id: auxCard(env, 50, { source_key: "syn_x", entity_key: "thirdco" }), owner_score: 80 });
  const reads = afterAudit(ok.DB.log);
  assert.deepEqual(reads.map(([s]) => s), [lift.LIFT_LABELS_OWNER_SQL.aux]);
  assert.deepEqual(Object.keys(third.body), ["ok", "feedback_id", "grade_id", "reason", "label", "lift"]);
  assert.deepEqual({ ...third.body.lift, after: third.body.lift.after > 0 }, { scope: { kind: "source", key: "syn_x" }, n_agree: 3, of: 3, before: 0, after: true, in_force: false });
});

// --- W-F3-18 -----------------------------------------------------------------------------------------------
test("W-F3-18: GET /v1/tune/state makes six reads and no write, binds the caller's universe and answers exactly its keys", async () => {
  const env = sessionEnv({ OWNER_GRADES: "on" });
  const fb = (id, o, at) => env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, ?, ?, (SELECT grade_id FROM items WHERE id = ?), ?, ?)")
    .run(id, o == null ? "medium" : SB.labelFor(o), CT, id, at, o);
  fb(card(env, 50), 80, "2026-03-18T10:00:00.000Z"); // Wednesday: week of Monday 2026-03-16, +30
  fb(card(env, 60), 50, "2026-03-16T00:00:00.000Z"); // that Monday, -10
  fb(card(env, 40), 45, "2026-03-15T23:00:00.000Z"); // the Sunday before: week of 2026-03-09, +5
  fb(card(env, 40), null, "2026-03-17T10:00:00.000Z"); // no owner grade: not counted
  fb(card(env, 40), 90, ago(100 * DAY)); // older than 12 weeks: not in the gap
  // A row of another universe is never counted.
  const other = card(env, 40);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score, universe_id) VALUES (?, 'high', ?, (SELECT grade_id FROM items WHERE id = ?), ?, 95, 'u2')")
    .run(other, CT, other, ago(HOUR));
  const a = auxCard(env, 50);
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at, owner_score) VALUES (?, (SELECT grade_id FROM aux_items WHERE id = ?), 'medium', ?, 77)").run(a, a, ago(HOUR));
  const e = { ...env, DB: recorded(env.DB) };
  const r = await call(e, "GET", "/v1/tune/state?universe=u2");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(e.DB.log.map(([s]) => s), [lift.LIFT_LABELS_OWNER_SQL.coverage, lift.LIFT_LABELS_OWNER_SQL.aux, OG.GAP_SQL.coverage, OG.GAP_SQL.aux,
    OG.GAP_BY_SQL.coverage, OG.GAP_BY_SQL.aux]);
  assert.deepEqual(e.DB.log[4][1], [new Date(NOW - 7 * DAY).toISOString(), "u1"]);
  assert.deepEqual(e.DB.log[5][1], [new Date(NOW - 7 * DAY).toISOString(), "u1"]);
  assert.ok(!e.DB.log.some(([s]) => isWrite(s)));
  assert.deepEqual(e.DB.log[2][1], [new Date(NOW - 84 * DAY).toISOString(), universeOf({})]);
  assert.deepEqual(e.DB.log[3][1], [new Date(NOW - 84 * DAY).toISOString(), "u1"]);
  assert.match(OG.GAP_SQL.aux, /FROM aux_feedback f JOIN aux_grades g/);
  const b = r.body;
  assert.deepEqual(Object.keys(b), ["switch", "lift_switch", "as_of", "params", "labels_in_force", "scopes", "gap", "gap_by"]);
  assert.deepEqual([b.switch, b.lift_switch, b.as_of], ["on", "off", new Date(NOW).toISOString()]);
  assert.deepEqual(b.params, { ...lift.LIFT_PARAMS });
  assert.deepEqual(b.gap.coverage, [{ week: "2026-03-16", n: 2, mean_signed: 10, mean_abs: 20 }, { week: "2026-03-09", n: 1, mean_signed: 5, mean_abs: 5 }]);
  assert.deepEqual(b.gap.aux, [{ week: "2026-03-16", n: 1, mean_signed: 27, mean_abs: 27 }]);
  // gap_by: the last 7 days by company and by the owner's zone (80 medium; 50 and 45 low); the other universe, the
  // row with no number and the old row are left out.
  assert.equal(b.gap_by.days, 7);
  assert.deepEqual(b.gap_by.coverage.by_company, [{ key: CT, n: 3, mean_signed: 8.3, mean_abs: 15, within_10: 1 }]);
  assert.deepEqual(b.gap_by.coverage.by_zone, [{ key: "low", n: 2, mean_signed: -2.5, mean_abs: 7.5, within_10: 1 },
    { key: "medium", n: 1, mean_signed: 30, mean_abs: 30, within_10: 0 }]);
  assert.deepEqual(b.gap_by.aux.by_zone, [{ key: "medium", n: 1, mean_signed: 27, mean_abs: 27, within_10: 0 }]);
  for (const s of b.scopes) assert.deepEqual(Object.keys(s).sort(), ["applied", "lift", "n_agree", "n_labels", "pipeline", "scope_key", "scope_kind"]);
  assert.equal((await call({ ...e, RAISE_LIFT: "on" }, "GET", "/v1/tune/state")).body.lift_switch, "on");
  assert.equal((await call(e, "GET", "/v1/tune/state", undefined, "admin")).status, 200);
  assert.equal((await call(e, "GET", "/v1/tune/state", undefined, "grader")).status, 403);
});

// score-bands.js is loaded by index.js (through owner-grades.js) whether or not OWNER_GRADES is on, so a rubric band
// table that does not parse must not stop the Worker from loading: the label path keeps working and only
// GET /v1/scale answers 503. Both modules are loaded from a scratch copy beside a synthetic broken rubric and stubs.
test("a rubric band table that does not parse leaves the modules loadable: labelFor works, the lines are null, /v1/scale answers 503", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const dir = ownTempDir("zenith-bands-");
  try {
    const src = (f) => readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8");
    writeFileSync(join(dir, "score-bands.js"), src("score-bands.js"));
    writeFileSync(join(dir, "owner-grades.js"), src("owner-grades.js"));
    writeFileSync(join(dir, "label-live.js"), src("label-live.js")); // LABEL_REMOVE: the real file (no imports)
    writeFileSync(join(dir, "rubric.generated.js"), `export const CORE = ${JSON.stringify("# Synthetic rubric\n\nno band table here\n")};\nexport const AUX_RUBRIC = null;\n`);
    writeFileSync(join(dir, "lib.js"), "export const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });\n" +
      "export const nowIso = (t = Date.now()) => new Date(t).toISOString();\nexport const universeOf = () => 'u1';\nexport const DIRECTION_POINTS = 10;\n");
    writeFileSync(join(dir, "lift.js"), "export const liftOn = () => false; export const liftSql = (lift, o) => o.score; export const buildLift = () => ({}); export const scopeStats = () => ({});\n" +
      "export const LIFT_LABELS_OWNER_SQL = {}; export const liftLabelsSql = () => ({}); export const LIFT_MAX_SCOPES = 200; export const LIFT_PARAMS = {}; export const TUNE = { K: 3, MAX_AGE_DAYS: 120 }; export const round1 = (x) => x;\n");
    const sb = await import(pathToFileURL(join(dir, "score-bands.js")).href);
    assert.equal(sb.SCORE_BANDS.coverage, null);
    assert.equal(sb.NECESSARY_LINE, null);
    assert.equal(sb.LEAD_LINE, null);
    assert.equal(sb.labelFor(85), "medium");
    assert.throws(() => sb.sliderZones("coverage"), /did not parse/);
    const og = await import(pathToFileURL(join(dir, "owner-grades.js")).href);
    assert.equal(og.labelFor(20), "noise");
    assert.deepEqual(og.parseOwnerScore({ owner_score: 85 }), { ok: true, owner_score: 85, label: "medium" });
    const r = og.scaleRoute();
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: "score scale unavailable" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The owner arm's size bound: at most OWNER_SQL_BUDGET bytes, under D1's 100,000.
test("overOwnerBudget counts UTF-8 bytes over every text given, against a budget under D1's statement limit", () => {
  assert.ok(OG.OWNER_SQL_BUDGET < 100_000);
  assert.equal(OG.overOwnerBudget("x".repeat(OG.OWNER_SQL_BUDGET)), false);
  assert.equal(OG.overOwnerBudget("x".repeat(OG.OWNER_SQL_BUDGET - 10), "", null, "y".repeat(11)), true);
  assert.equal(OG.overOwnerBudget("é".repeat(OG.OWNER_SQL_BUDGET / 2 + 1)), true);
});
