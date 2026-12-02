// Grading direction (owner, 2026-12-02): an owner 1-100 grade in the same label as Claude's current score
// (score-bands.js labelFor of both) but DIRECTION_POINTS (10) or more away from it is stored as too_high (owner below
// Claude) or too_low (owner above Claude), with owner_score; anywhere else the stored label is labelFor(grade) as before.
// Not in the noise bucket (owner, 2026-12-02): a grade of 1-29 is stored as noise whatever Claude's score, so it hides
// the card as the owner meant; a direction is told only in the low, medium and high buckets.
//  GD-1  The rule (owner-grades.js directionLabel): 9 / 10 points apart, the label edges 29/30, 69/70, 89/90, Claude's
//        score rounded and under 1 told nothing, the noise bucket never; one named constant (lib.js DIRECTION_POINTS) read by the routes and
//        the panel script.
//  GD-2  Coverage and aux, through /v1/feedback, the portal JSON path and the native (no-JavaScript) form: the stored
//        label is the rule's, decided with the score the route reads itself.
//  GD-3  The server never trusts a client score or label for this: a body's score fields are ignored, a too_high /
//        too_low sent with a grade is refused as before, the panel's own label is overridden, and a grade_id that is not
//        the current grade (stale, or unscored) tells no direction: the row is stored against it.
//  GD-4  /v1 label-only bodies are as before (switch on or off), and the grade rule needs OWNER_GRADES=on.
//  GD-5  No card is lowered or hidden: every direction row places exactly where the label it replaces placed it (the
//        feeds' raiseRank SQL, Today's placedBand / ownerPlaced, the row marks), and it is never Noise; the feeds agree.
//        A noise-bucket grade is stored as noise and hides its card like any noise label.
//        One graded 90+ keeps High's privileges: the pin of an undated card, the For You override (RAISE_OWN_CARD=off,
//        tuning=off), Your pick, and Today's raised extra (T4) in Leads.
//  GD-6  The readers: the lift counts too_low by the grade (o > s), never too_high; tune-math's residual is grade -
//        score; raise examples keep a too_low with its real distance (rank stays 70, the table's check).
//  GD-7  GET /v1/labels answers existing rows byte for byte; a direction row reads as TOO HIGH / TOO LOW.
//  GD-8  The panel's hint line: the shell script's dirOf agrees with directionLabel on every grade and score (no hint
//        in the noise bucket).
// Synthetic rows only (example.com, syn_* sources). Two plain covered tickers are picked from covered.json at run time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, sessionCookie, pfetch, TOKENS, ORIGIN } from "./helpers/portal.js";
import { D1 } from "./helpers/d1.js";

const { worker, imp } = await loadWorkerModule();
const OG = await imp("owner-grades.js");
const { labelFor } = await imp("score-bands.js");
const lib = await imp("lib.js");
const raise = await imp("raise.js");
const portalRaise = await imp("portal-raise.js");
const RX = await imp("raise-examples.js");
const lift = await imp("lift.js");
const { liftedBand } = lift;
const { residualOf } = await imp("tune-math.js");
const shell = await imp("portal-shell.js");

const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const HOUR = 3_600_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ON = { OWNER_GRADES: "on" };

let serial = 0;
function card(env, score, { ticker = CT, source_key = "syn_gd" } = {}) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
    .run(700_000 + n, source_key, ticker, `https://example.com/gd/${n}`, `Synthetic direction item ${n}`, ago(3 * HOUR), ago(HOUR), ago(HOUR)).lastInsertRowid);
  if (score === undefined) return id;
  grade(env, id, score, ticker);
  return id;
}
function grade(env, id, score, ticker = CT, run = "run-1") {
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'synthetic why', '[]', 0.8, 1, ?)`).run(id, ticker, run, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return gid;
}
function auxCard(env, score) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, 'syn_gda', 'synthgd', 'Synthgd', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(750_000 + n, `https://example.com/gda/${n}`, `Synthetic direction aux item ${n}`, ago(3 * HOUR), ago(HOUR), ago(HOUR)).lastInsertRowid);
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthgd', NULL, ?, ?, 'synthetic aux why', '[]', '[]', 0.8, 1, ?)`).run(id, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return id;
}
async function v1(env, path, body, method = "POST") {
  const init = { method, headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, init), env, { waitUntil: () => {} });
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) };
}
const last = (env, table, id) => ({ ...env.DB.db.prepare(`SELECT label, owner_score FROM ${table} WHERE item_id = ? ORDER BY id DESC LIMIT 1`).get(id) });

// --- GD-1 ----------------------------------------------------------------------------------------
test("GD-1: the rule: 10 points in the same label tells a direction, 9 does not; the label edges; one constant", () => {
  assert.equal(lib.DIRECTION_POINTS, 10);
  assert.equal(OG.DIRECTION_POINTS, lib.DIRECTION_POINTS);
  const D = OG.directionLabel;
  // [owner, claude, want]
  const cases = [
    [80, 70, "too_low"], [79, 70, null], [70, 80, "too_high"], [71, 80, null], [89, 79, "too_low"], [70, 89, "too_high"],
    [100, 90, "too_low"], [99, 90, null], [90, 100, "too_high"], [91, 100, null],
    [69, 59, "too_low"], [68, 59, null], [30, 40, "too_high"], [31, 40, null], [30, 69, "too_high"], [69, 30, "too_low"],
    // The noise bucket (1-29): never a direction, however far apart (owner, 2026-12-02).
    [29, 19, null], [28, 19, null], [1, 11, null], [2, 11, null], [1, 29, null], [29, 1, null], [5, 25, null], [28, 2, null],
    // The label edges: a grade across one is a different label, whatever the distance.
    [29, 39, null], [30, 20, null], [69, 79, null], [70, 60, null], [89, 99, null], [90, 80, null],
    [29, 30, null], [30, 29, null], [69, 70, null], [70, 69, null], [89, 90, null], [90, 89, null],
    [10, 29, null], [20, 30, null], [60, 69, null], [59, 69, "too_high"], [80, 89, null], [79, 89, "too_high"],
    // The same score, or an ungraded or unscored card: nothing.
    [50, 50, null], [50, null, null], [50, undefined, null], [15, 0, null], [5, 0.4, null],
    // Claude's score as the panel shows it: rounded.
    [80, 69.6, "too_low"], [80, 70.4, "too_low"], [80, 70.5, null], [45, "35", "too_low"],
    // Not an owner grade: nothing.
    [0, 20, null], [101, 90, null], [55.5, 40, null], ["60", 40, null],
  ];
  for (const [o, c, want] of cases) assert.equal(D(o, c), want, `owner ${o} claude ${c}`);
  // Exhaustive: the rule's definition, for every grade and integer score.
  let n = 0;
  for (let o = 1; o <= 100; o++) {
    for (let s = 0; s <= 100; s++) {
      const want = s >= 1 && labelFor(o) === labelFor(s) && labelFor(o) !== "noise" && Math.abs(o - s) >= 10 ? (o < s ? "too_high" : "too_low") : null;
      assert.equal(D(o, s), want, `${o} ${s}`);
      if (want) n++;
      if (o < 30) assert.equal(OG.storedOwnerLabel({ owner_score: o, label: labelFor(o) }, s), "noise", `${o} ${s}: noise stays noise`);
      assert.equal(OG.storedOwnerLabel({ owner_score: o, label: labelFor(o) }, s), want ?? labelFor(o));
    }
  }
  assert.ok(n > 1000, `not vacuous: ${n}`);
  // The panel script carries the same number (portal-shell.js imports it from lib.js).
  assert.match(String(shell.page({ title: "t", body: "", nonce: "n" })), /var DIR = 10;/);
  assert.match(readFileSync(new URL("../worker/src/portal-shell.js", import.meta.url), "utf8"), /import \{ DIRECTION_POINTS \} from "\.\/lib\.js";/);
});

// --- GD-2 ----------------------------------------------------------------------------------------
const POST = { coverage: ["/v1/feedback", "/p/api/feedback", "feedback"], aux: ["/v1/aux/feedback", "/p/api/aux-feedback", "aux_feedback"] };
// [Claude's score, the owner's grade, the label stored]
const CASES = [[70, 80, "too_low"], [70, 79, "medium"], [80, 70, "too_high"], [81, 72, "medium"], [30, 40, "too_low"], [40, 31, "low"],
  [69, 59, "too_high"], [29, 39, "low"], [30, 20, "noise"], [89, 99, "high"], [90, 80, "medium"], [100, 90, "too_high"], [90, 100, "too_low"],
  [5, 15, "noise"], [20, 5, "noise"], [1, 29, "noise"], [29, 1, "noise"], [33, 45, "too_low"], [55, 55, "low"], [29, 30, "low"], [69, 70, "medium"], [89, 90, "high"], [90, 89, "medium"]];

test("GD-2: coverage and aux, /v1 and the portal (JSON and the native form): the stored label is the rule's", async () => {
  for (const kind of ["coverage", "aux"]) {
    const [v1Path, pPath, table] = POST[kind];
    for (const [claude, o, want] of CASES) {
      const env = sessionEnv(ON);
      const cookie = await sessionCookie(env);
      const mk = () => (kind === "coverage" ? card(env, claude) : auxCard(env, claude));
      const extra = kind === "coverage" ? { ticker: CT } : {};
      // /v1, the grade alone.
      const a = mk();
      const r = await v1(env, v1Path, { item_id: a, owner_score: o, ...extra });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.label, want, `${kind} v1 ${claude} ${o}`);
      assert.deepEqual(last(env, table, a), { label: want, owner_score: o }, `${kind} v1 ${claude} ${o}`);
      // The portal panel's JSON body: the grade with its own label.
      const b = mk();
      const p = await pfetch(worker, env, pPath, { method: "POST", cookie, origin: ORIGIN, json: { item_id: b, owner_score: o, label: labelFor(o), ...extra } });
      assert.equal(p.status, 200, p.text);
      assert.equal(JSON.parse(p.text).label, want);
      assert.deepEqual(last(env, table, b), { label: want, owner_score: o }, `${kind} portal ${claude} ${o}`);
      // The native form (no JavaScript): the number, the note and the return path.
      const c = mk();
      const f = await pfetch(worker, env, pPath, { method: "POST", cookie, origin: ORIGIN,
        form: { item_id: String(c), owner_score: String(o), note: "", return: "/p/coverage", ...extra } });
      assert.equal(f.status, 303, f.text);
      assert.deepEqual(last(env, table, c), { label: want, owner_score: o }, `${kind} form ${claude} ${o}`);
    }
  }
});

// --- GD-3 ----------------------------------------------------------------------------------------
test("GD-3: the route reads Claude's score itself: client score fields are ignored, a client direction is refused, a stale grade_id is not used", async () => {
  const env = sessionEnv(ON);
  const cookie = await sessionCookie(env);
  for (const kind of ["coverage", "aux"]) {
    const [v1Path, pPath, table] = POST[kind];
    const extra = kind === "coverage" ? { ticker: CT } : {};
    const mk = (s) => (kind === "coverage" ? card(env, s) : auxCard(env, s));
    // Claude 50, grade 55: no direction, whatever score the body claims.
    const a = mk(50);
    for (const lie of [{ score: 90 }, { claude: 90 }, { claude_score: 30 }, { data_score: 65 }, { current_score: 64 }]) {
      const r = await v1(env, v1Path, { item_id: a, owner_score: 55, ...extra, ...lie });
      assert.equal(r.body.label, "low", `${kind} ${JSON.stringify(lie)}`);
      const p = await pfetch(worker, env, pPath, { method: "POST", cookie, origin: ORIGIN, json: { item_id: a, owner_score: 55, label: "low", ...extra, ...lie } });
      assert.equal(JSON.parse(p.text).label, "low");
    }
    // Claude 40, grade 55: a direction, whatever score the body claims.
    const b = mk(40);
    const r = await v1(env, v1Path, { item_id: b, owner_score: 55, score: 55, claude: 55, ...extra });
    assert.equal(r.body.label, "too_low");
    // A direction label sent with a grade is refused, as any label that is not the grade's own (nothing stored).
    const before = env.DB.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    for (const label of ["too_low", "too_high"]) {
      assert.equal((await v1(env, v1Path, { item_id: b, owner_score: 55, label, ...extra })).status, 400, label);
      const p = await pfetch(worker, env, pPath, { method: "POST", cookie, origin: ORIGIN, json: { item_id: b, owner_score: 55, label, ...extra } });
      assert.equal(p.status, 400, label);
    }
    assert.equal(env.DB.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, before);
  }
  // Coverage, /v1 with grade_id (the app always sends it): the label is stored against that grade, so a direction is
  // told only when it is the current grade; a stale one stores the grade's own label (no direction against either score).
  const id = card(env, 80);
  const oldGrade = env.DB.db.prepare("SELECT grade_id FROM items WHERE id = ?").get(id).grade_id;
  const curGrade = grade(env, id, 50, CT, "run-2"); // the current grade is now 50
  const r = await v1(env, "/v1/feedback", { item_id: id, grade_id: oldGrade, owner_score: 65 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.grade_id, oldGrade);
  assert.equal(r.body.label, "low", "a stale grade_id: no direction (65 is not too low for the 80 it is stored against)");
  assert.deepEqual({ ...env.DB.db.prepare("SELECT label, owner_score, grade_id FROM feedback WHERE item_id = ? ORDER BY id DESC LIMIT 1").get(id) },
    { label: "low", owner_score: 65, grade_id: oldGrade });
  const r2 = await v1(env, "/v1/feedback", { item_id: id, grade_id: curGrade, owner_score: 65 });
  assert.deepEqual([r2.body.grade_id, r2.body.label], [curGrade, "too_low"], "the current grade_id: 65 over its 50");
  assert.equal((await v1(env, "/v1/feedback", { item_id: id, grade_id: oldGrade, owner_score: 69 })).body.label, "low", "69 vs the old 80: no direction");
  // A sent grade with no score (the current one scored): never a direction stored against an unscored grade.
  const u = card(env, 50);
  const unscored = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-0', 'r-test', 'm', NULL, 'duplicate', 'synthetic why', '[]', 0.8, 1, ?)`).run(u, CT, ago(2 * HOUR)).lastInsertRowid);
  const ru = await v1(env, "/v1/feedback", { item_id: u, grade_id: unscored, owner_score: 65 });
  assert.deepEqual([ru.status, ru.body.label], [200, "low"], ru.text);
  // The current grade itself unscored: the grade's own label.
  env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(unscored, u);
  assert.equal((await v1(env, "/v1/feedback", { item_id: u, grade_id: unscored, owner_score: 65 })).body.label, "low");
  // A cross-ticker grade: the grade the feed shows under that ticker.
  const x = card(env, 85);
  const xg = grade(env, x, 45, CT2);
  env.DB.db.prepare("UPDATE items SET grade_id = (SELECT MIN(id) FROM grades WHERE item_id = ?) WHERE id = ?").run(x, x);
  assert.equal((await v1(env, "/v1/feedback", { item_id: x, ticker: CT2, owner_score: 60 })).body.label, "too_low", "60 over CT2's 45");
  assert.equal((await v1(env, "/v1/feedback", { item_id: x, ticker: CT, owner_score: 72 })).body.label, "too_high", "72 under CT's 85");
  assert.equal((await v1(env, "/v1/feedback", { item_id: x, ticker: CT2, grade_id: xg, owner_score: 50 })).body.label, "low", "50 vs 45: 5 apart");
});

// --- GD-4 ----------------------------------------------------------------------------------------
test("GD-4: /v1 label-only bodies are as before; with OWNER_GRADES off the grade rule never runs", async () => {
  for (const sw of [ON, {}]) {
    const env = sessionEnv(sw);
    for (const label of ["high", "medium", "low", "noise", "too_high", "too_low"]) {
      const id = card(env, 75);
      const r = await v1(env, "/v1/feedback", { item_id: id, label });
      assert.equal(r.status, 200);
      assert.deepEqual(Object.keys(r.body), ["ok", "feedback_id", "grade_id", "ticker", "reason"], "no label or lift key");
      assert.deepEqual(last(env, "feedback", id), { label, owner_score: null });
      const a = auxCard(env, 75);
      const ra = await v1(env, "/v1/aux/feedback", { item_id: a, label });
      assert.deepEqual(Object.keys(ra.body), ["ok", "feedback_id", "grade_id", "reason"]);
      assert.deepEqual(last(env, "aux_feedback", a), { label, owner_score: null });
    }
  }
  // Off: the portal panel's body stores the grade's own label alone, never a direction.
  for (const kind of ["coverage", "aux"]) {
    const env = sessionEnv();
    const cookie = await sessionCookie(env);
    const [, pPath, table] = POST[kind];
    const id = kind === "coverage" ? card(env, 70) : auxCard(env, 70);
    const extra = kind === "coverage" ? { ticker: CT } : {};
    await pfetch(worker, env, pPath, { method: "POST", cookie, origin: ORIGIN, json: { item_id: id, owner_score: 85, label: "medium", ...extra } });
    await pfetch(worker, env, pPath, { method: "POST", cookie, origin: ORIGIN, form: { item_id: String(id), owner_score: "86", return: "/p/today", ...extra } });
    assert.deepEqual(env.DB.db.prepare(`SELECT label, owner_score FROM ${table} WHERE item_id = ? ORDER BY id`).all(id).map((x) => ({ ...x })),
      [{ label: "medium", owner_score: null }, { label: "medium", owner_score: null }]);
  }
});

// --- GD-5 ----------------------------------------------------------------------------------------
const { ownerRank } = lib;
test("GD-5: a direction row places exactly as the label it replaces, in the feeds' SQL, on Today and in the row marks; it is never Noise", () => {
  const db = new D1({ migrations: false });
  // The owner arm, as the feeds build it: ownerRank and raiseRank both carry the owner grade (?3).
  const owned = raise.raiseRank(ownerRank("?1", "?2", "?3"), "?1", "?2", "?3", "?4");
  const noKeep = raise.raiseRank(ownerRank("?1", "?2", "?3"), "?1", "?2", "?3");
  const plain = ownerRank("?1", "?2", "?3"); // tuning=off / RAISE_OWN_CARD=off with owner grades on
  const val = (sql, ...a) => db.db.prepare(`SELECT ${sql} AS v`).get(...a).v;
  const noise = (l) => db.db.prepare(`SELECT ${owned.noise} AS v`).get(null, l).v;
  const high = (x, l, o) => db.db.prepare(`SELECT ${x.high} AS v`).get(null, l, o).v;
  // Without an owner grade SQL, ownerRank's text is today's.
  assert.equal(ownerRank("s", "l").high, "(l IS 'high')");
  assert.equal(ownerRank("s", "l", null).score, ownerRank("s", "l").score);
  let n = 0;
  for (let s = 1; s <= 100; s++) {
    for (let o = 1; o <= 100; o++) {
      const dir = OG.directionLabel(o, s);
      if (!dir) continue;
      n++;
      const was = labelFor(o);
      assert.notEqual(was, "noise", `${s} ${o}: a noise-bucket grade tells no direction`);
      for (const keep of [null, s, Math.min(89, s + 5)]) {
        const a = val(owned.score, s, dir, o, keep), b = val(owned.score, s, was, o, keep);
        // The same placement as before.
        assert.equal(a, b, `${s} ${o} ${dir} keep ${keep}`);
        assert.ok(a >= s, "never below Claude's score");
        if (o >= raise.OWNER_PLACE_MIN) assert.ok(a >= o, "never below the grade (30+)");
        if (dir === "too_low" && o < 70) assert.ok(a < 70 || a === keep || a === s, `${s} ${o}: never raised to the 70 line past the grade`);
      }
      assert.equal(val(noKeep.score, s, dir, o), val(noKeep.score, s, was, o));
      assert.equal(noise(dir), 0, "never Noise");
      // High's privileges (pin, For You override): a direction row is a High exactly when the label it replaced was.
      for (const x of [owned, plain]) assert.equal(high(x, dir, o), high(x, was, o), `${s} ${o} high`);
      assert.equal(val(plain.score, s, dir, o), val(plain.score, s, was, o), `${s} ${o} plain`);
      assert.equal(raise.labelRank(dir, o), raise.labelRank(was, o), `${s} ${o} rank`);
      for (const demoted of [0, 1]) {
        const pr = (label) => lib.ownerPick({ score: s, demoted, label, owner_score: o }, 95, 15);
        assert.equal(pr(dir), pr(was), `${s} ${o} owner_pick`);
      }
      // Today (portal-raise.js placeToday's raisedTo): the section and the placed score are the replaced label's.
      const band = s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject";
      const row = { score: s, label: dir, owner_score: o, grade_ticker: CT, source_key: "syn_gd" };
      const raisedTo = (r) => { const p = portalRaise.ownerPlaced(r, null); const b = raise.placedBand(band, r.label, r.owner_score); return p === null ? b : liftedBand(b, p); };
      assert.equal(portalRaise.ownerPlaced(row, null), portalRaise.ownerPlaced({ ...row, label: was }, null));
      assert.equal(raisedTo(row), raisedTo({ ...row, label: was }), `${s} ${o}`);
      assert.ok(["lead", "digest", "borderline", "reject"].indexOf(raisedTo(row)) <= ["lead", "digest", "borderline", "reject"].indexOf(band), "never a lower section");
      // The row marks (For You at 60): the same as the replaced label's.
      const m = (label) => raise.raiseMark({ score: s, demoted: 0, label, owner_score: o }, { forYou: true, floor: 60, demotePoints: 15, tuned: true, ownerScores: true });
      assert.deepEqual(m(dir), m(was), `${s} ${o}`);
    }
  }
  assert.ok(n > 1000, `not vacuous: ${n}`);
  // A Too low with no grade (the app, /m, label-only /v1) keeps the raise rule.
  assert.equal(val(owned.score, 55, "too_low", null, null), 70);
  assert.equal(raise.placedBand("borderline", "too_low", null), "digest");
  // ... and a Too high or Too low with no grade is no High.
  assert.equal(raise.labelRank("too_high", null), null);
  assert.equal(high(owned, "too_high", null), 0);
  assert.equal(high(owned, "too_low", null), 0);
  assert.equal(lib.ownerPick({ score: 50, demoted: 0, label: "too_low" }, 95, 15), 0);
});

// --- GD-5 (High) ---------------------------------------------------------------------------------
// The undated cards the review measured: Claude 90 graded 100 (too_low) and Claude 100 graded 90 (too_high), each
// replacing a High. Coverage and aux, with the default switches, RAISE_OWN_CARD=off and tuning=off.
function undated(env, kind, score, seenAgo = HOUR) {
  const id = kind === "coverage" ? card(env, score) : auxCard(env, score);
  const t = kind === "coverage" ? "items" : "aux_items";
  env.DB.db.prepare(`UPDATE ${t} SET published = NULL, nm_first_seen = ? WHERE id = ?`).run(ago(seenAgo), id);
  return id;
}
test("GD-5: a direction grade of 90+ keeps High's pin, For You override and Your pick (coverage and aux)", async () => {
  for (const kind of ["coverage", "aux"]) {
    const [v1Path] = POST[kind];
    const feedPath = kind === "coverage" ? "/v1/feed" : "/v1/aux/feed";
    for (const sw of [ON, { ...ON, RAISE_OWN_CARD: "off" }]) {
      const env = sessionEnv(sw);
      if (kind === "coverage") card(env, 50); else auxCard(env, 50); // a newer card that does not pin
      const up = undated(env, kind, 90), down = undated(env, kind, 100);
      const extra = kind === "coverage" ? { ticker: CT } : {};
      assert.equal((await v1(env, v1Path, { item_id: up, owner_score: 100, ...extra })).body.label, "too_low");
      assert.equal((await v1(env, v1Path, { item_id: down, owner_score: 90, ...extra })).body.label, "too_high");
      for (const q of ["min_score=60", "min_score=95", "min_score=60&tuning=off", "min_score=95&tuning=off"]) {
        const f = await v1(env, `${feedPath}?${q}`, undefined, "GET");
        const row = (id) => f.body.items.find((x) => x.item_id === id);
        const tag = `${kind} ${JSON.stringify(sw)} ${q}`;
        assert.ok(row(up), `${tag}: Claude 90 graded 100 stays in For You`);
        assert.ok(row(down), `${tag}: Claude 100 graded 90 stays in For You`);
        assert.equal(row(up).pinned, 1, `${tag}: pinned as a High`);
        assert.equal(row(down).pinned, 1, `${tag}: pinned as a High`);
        assert.deepEqual(f.body.items.slice(0, 2).map((x) => x.pinned), [1, 1], `${tag}: the pinned Leads lead`);
        assert.equal(row(up).owner_pick, q.startsWith("min_score=95") ? 1 : 0, `${tag}: Your pick under the floor`);
        assert.equal(row(down).owner_pick, 0, `${tag}: Claude's 100 is over the floor`);
      }
    }
  }
});

test("GD-5: Today reads a direction grade replacing a High or Medium as before (an undated 100 graded 90 shows in Leads)", async () => {
  const env = sessionEnv(ON);
  const cookie = await sessionCookie(env);
  const DAY = 24 * HOUR;
  const a = undated(env, "coverage", 100, 5 * DAY); // first seen 5 days ago, before Today's range
  const titleOf = (id) => env.DB.db.prepare("SELECT title FROM items WHERE id = ?").get(id).title;
  assert.equal((await v1(env, "/v1/feedback", { item_id: a, owner_score: 90, ticker: CT })).body.label, "too_high");
  // A few milliseconds on, so the label is inside Today's range (which ends at the request's millisecond, exclusive).
  await new Promise((r) => setTimeout(r, 5));
  const p = await pfetch(worker, env, "/p/today", { cookie });
  assert.equal(p.status, 200);
  const leads = /<h2>Leads<\/h2>([\s\S]*?)(?:<h2>|$)/.exec(p.text);
  assert.ok(leads && leads[1].includes(titleOf(a)), "the undated Claude-100 card graded 90 shows in Leads");
  // T4 on the owner arm reads a Too high graded 70+ (the High / Medium it replaced), never one under 70; off, as before.
  const env2 = sessionEnv(ON);
  const t4 = (owner) => portalRaise.raisedSql([CT], "", { owner });
  const range = [ago(2 * DAY), new Date(Date.now() + HOUR).toISOString()];
  const ids = [];
  for (const [s, o] of [[100, 90], [85, 70], [69, 59], [33, 45]]) {
    const id = card(env2, s);
    ids.push(id);
    await v1(env2, "/v1/feedback", { item_id: id, owner_score: o, ticker: CT });
  }
  assert.deepEqual(env2.DB.db.prepare("SELECT label FROM feedback ORDER BY id").all().map((x) => x.label), ["too_high", "too_high", "too_high", "too_low"]);
  const read = (owner) => env2.DB.db.prepare(t4(owner)).all(...range).map((x) => x.id).sort((x, y) => x - y);
  assert.deepEqual(read(true), [ids[0], ids[1], ids[3]]);
  assert.deepEqual(read(false), [ids[3]]);
  assert.doesNotMatch(t4(false), /too_high/, "off: today's text");
});

test("GD-5: the feeds: a direction grade lowers and hides nothing; a noise-bucket grade is noise and hides its card (For You at 60 and with no floor, coverage and aux)", async () => {
  const env = sessionEnv(ON);
  const c = { low: card(env, 33), mid: card(env, 72), hi: card(env, 100), noise: card(env, 25), noiseUp: card(env, 5) };
  const a = { low: auxCard(env, 33), mid: auxCard(env, 72), noise: auxCard(env, 25) };
  const grades = { low: 45, mid: 85, hi: 90, noise: 10, noiseUp: 20 };
  const before = { cov: await v1(env, "/v1/feed?min_score=60", undefined, "GET"), all: await v1(env, "/v1/feed?min_score=0", undefined, "GET"),
    aux: await v1(env, "/v1/aux/feed?min_score=60", undefined, "GET"), auxAll: await v1(env, "/v1/aux/feed?min_score=0", undefined, "GET") };
  for (const [k, id] of Object.entries(c)) await v1(env, "/v1/feedback", { item_id: id, owner_score: grades[k] });
  for (const [k, id] of Object.entries(a)) await v1(env, "/v1/aux/feedback", { item_id: id, owner_score: grades[k] });
  assert.deepEqual(env.DB.db.prepare("SELECT label FROM feedback ORDER BY id").all().map((x) => x.label), ["too_low", "too_low", "too_high", "noise", "noise"]);
  assert.deepEqual(env.DB.db.prepare("SELECT label FROM aux_feedback ORDER BY id").all().map((x) => x.label), ["too_low", "too_low", "noise"]);
  const ids = (r) => r.body.items.map((x) => x.item_id);
  const hidden = [c.noise, c.noiseUp, a.noise];
  assert.ok(ids(before.all).includes(c.noise) && ids(before.all).includes(c.noiseUp) && ids(before.auxAll).includes(a.noise), "shown before the grade");
  const fy = await v1(env, "/v1/feed?min_score=60", undefined, "GET");
  for (const id of ids(before.cov)) assert.ok(ids(fy).includes(id), `card ${id} stays in For You`);
  assert.ok(ids(fy).includes(c.mid) && ids(fy).includes(c.hi));
  assert.ok(!ids(fy).includes(c.low), "45 over Claude's 33: not raised to 70 into For You");
  const all = await v1(env, "/v1/feed?min_score=0", undefined, "GET");
  for (const id of ids(before.all).filter((id) => !hidden.includes(id))) assert.ok(ids(all).includes(id), `card ${id} stays at min_score=0`);
  assert.ok(!ids(all).includes(c.noise) && !ids(all).includes(c.noiseUp), "a 1-29 grade is noise, 10 or more from Claude's score or not: hidden");
  const axAll = await v1(env, "/v1/aux/feed?min_score=0", undefined, "GET");
  for (const id of ids(before.auxAll).filter((id) => !hidden.includes(id))) assert.ok(ids(axAll).includes(id), `aux card ${id} stays at min_score=0`);
  assert.ok(!ids(axAll).includes(a.noise), "an aux 1-29 grade is noise: hidden");
  const ax = await v1(env, "/v1/aux/feed?min_score=60", undefined, "GET");
  for (const id of ids(before.aux)) assert.ok(ids(ax).includes(id), `aux card ${id} stays in For You`);
  assert.ok(ids(ax).includes(a.mid) && !ids(ax).includes(a.low));
  const row = (r, id) => r.body.items.find((x) => x.item_id === id);
  assert.equal(row(fy, c.mid).raised, 1, "85 over Claude's 72: raised by you");
  assert.equal(row(all, c.low).raised, 1);
  assert.equal(row(all, c.low).raised_in, 0);
});

// --- GD-6 ----------------------------------------------------------------------------------------
test("GD-6: the lift, tune-math and raise examples read a direction row by its grade", async () => {
  const now = Date.now();
  const row = (label, score, owner_score, id) => ({ id, item_id: id, ticker: CT, label, owner_score, created_at: new Date(now - HOUR).toISOString(), grade_id: id, score, source_key: "syn_gd" });
  // The lift (owner-grade reads): too_low counts min(o - s, 20); too_high never counts.
  const L = lift.buildLift({ coverage: [row("too_low", 33, 45, 1), row("too_low", 40, 55, 2), row("too_low", 40, 69, 3), row("too_high", 80, 70, 4)], aux: [] }, { now });
  assert.equal(L.labels_in_force.coverage, 3);
  assert.equal(lift.buildLift({ coverage: [row("too_high", 80, 70, 4), row("too_high", 60, 45, 5)], aux: [] }, { now }).labels_in_force.coverage, 0);
  // tune-math: the residual is the grade's distance, not the legacy +-10.
  assert.equal(residualOf({ label: "too_low", score: 33, owner_score: 45 }), 12);
  assert.equal(residualOf({ label: "too_high", score: 100, owner_score: 75 }), -25);
  assert.equal(residualOf({ label: "too_low", score: 33 }), 10, "a label alone: the legacy step");
  // Raise examples: residual = grade - score; a label alone as before.
  assert.equal(RX.raiseResidual("too_low", 33, 45), 12);
  assert.equal(RX.raiseResidual("too_low", 40, 55), 15);
  assert.equal(RX.raiseResidual("too_low", 50, 45), 0, "a grade at or under the seen score moved nothing");
  assert.equal(RX.raiseResidual("too_low", 33), 37, "a label alone: rank 70 minus the score");
  assert.equal(RX.raiseResidual("too_low", 95, null), 10);
  assert.equal(RX.raiseResidual("too_high", 80, 70), 0);
  // The capture end to end: a too_low grade is kept with its real distance; a too_high is not a raise.
  const env = sessionEnv(ON);
  const up = card(env, 33), down = card(env, 80), au = auxCard(env, 40), auNoise = auxCard(env, 5);
  await v1(env, "/v1/feedback", { item_id: up, owner_score: 45 });
  await v1(env, "/v1/feedback", { item_id: down, owner_score: 70 });
  await v1(env, "/v1/aux/feedback", { item_id: au, owner_score: 55 });
  // A noise-bucket grade over Claude's score (20 over 5) is stored as noise: never a raise example.
  assert.equal((await v1(env, "/v1/aux/feedback", { item_id: auNoise, owner_score: 20 })).body.label, "noise");
  const t = await RX.raiseExamplesTick({ ...env, RAISE_EXAMPLES: "record" }, { now });
  assert.deepEqual([t.coverage.written, t.aux.written], [1, 1]);
  assert.deepEqual(env.DB.db.prepare("SELECT pipeline, item_id, label, rank, seen_score, residual FROM raise_examples ORDER BY pipeline").all().map((x) => ({ ...x })),
    [{ pipeline: "aux", item_id: au, label: "too_low", rank: 70, seen_score: 40, residual: 15 }, { pipeline: "coverage", item_id: up, label: "too_low", rank: 70, seen_score: 33, residual: 12 }]);
  // A too_low with a grade at or under the score the analyst saw is never a candidate (the cursor is never held back).
  const stale = card(env, 80);
  const g = env.DB.db.prepare("SELECT grade_id FROM items WHERE id = ?").get(stale).grade_id;
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, 'too_low', ?, ?, ?, 75)").run(stale, CT, g, ago(1000));
  assert.equal(env.DB.db.prepare(RX.RAISE_SQL.candidates.coverage).all(0).filter((x) => x.item_id === stale).length, 0);
});

// --- GD-7 ----------------------------------------------------------------------------------------
test("GD-7: GET /v1/labels answers existing rows byte for byte; a direction row reads as the grader's TOO LOW", async () => {
  const env = sessionEnv(ON);
  const old = [card(env, 60), card(env, 85)];
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, 'high', ?, (SELECT grade_id FROM items WHERE id = ?), ?)").run(old[0], CT, old[0], ago(HOUR));
  await v1(env, "/v1/feedback", { item_id: old[1], owner_score: 80 });
  const grader = async () => {
    const r = await worker.fetch(new Request(`${ORIGIN}/v1/labels`, { headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}` } }), env);
    return (await r.json()).labels;
  };
  const before = await grader();
  const fresh = card(env, 40);
  await v1(env, "/v1/feedback", { item_id: fresh, owner_score: 55 });
  const after = await grader();
  assert.equal(JSON.stringify(after.filter((x) => x.item_id !== fresh)), JSON.stringify(before));
  const mine = after.find((x) => x.item_id === fresh);
  assert.deepEqual([mine.label, mine.graded_score, mine.current_score], ["too_low", 40, 40]);
  assert.ok(!("owner_score" in mine), "the labels read is unchanged: no owner_score column");
});

// --- GD-8 ----------------------------------------------------------------------------------------
test("GD-8: the panel's hint line: dirOf in the shell script agrees with directionLabel; one quiet line, its words", () => {
  const src = String(shell.page({ title: "t", body: "", nonce: "n" }));
  const m = /var dirOf = function \(v\) \{([\s\S]*?)\n    \};/.exec(src);
  assert.ok(m, "dirOf is in the script");
  const LABELS = JSON.parse(/var LABELS = (\[[^\n]*\]);/.exec(src)[1]);
  const labelForJs = (v) => { for (const [min, l] of LABELS) if (v >= min) return l; return null; };
  // The panel's Claude score: portal-html.js gradePanel's data-score (rounded, null under 1).
  for (const score of [null, 0, 0.6, 5, 25, 29, 30, 33, 40, 55, 69, 70, 72, 79.6, 89, 90, 100]) {
    const claude = score !== null && score >= 1 ? Math.min(100, Math.round(score)) : null;
    const dirOf = new Function("claude", "labelFor", "DIR", `return function (v) {${m[1]}\n};`)(claude, labelForJs, 10);
    for (let v = 1; v <= 100; v++) {
      const want = OG.directionLabel(v, score);
      assert.equal(dirOf(v), want ? want.replace("_", " ") : "", `${score} ${v}`);
      if (v < 30) assert.equal(dirOf(v), "", `${score} ${v}: no hint in the noise bucket`);
    }
  }
  assert.match(src, /gd\.textContent = dw \? "Tells the grader: " \+ dw : ""; gd\.hidden = !dw;/);
  assert.match(src, /var gd = el\("p", "gdir"\); gd\.hidden = true;/);
  assert.match(src, /\.gdir\{margin:2px 0 0;font-size:12\.5px;color:var\(--text3\)\}/);
  // After a save, the status line reads the label the route stored.
  assert.match(src, /if \(j\.label === "too_high" \|\| j\.label === "too_low"\) text \+= " Tells the grader: "/);
});

test("GD-noise: a grade in the noise bucket stays noise (it hides the card), whatever the gap to Claude", async () => {
  const { directionLabel } = await import("../worker/src/owner-grades.js");
  assert.equal(directionLabel(5, 25), null, "5 under 25: noise, not too_high");
  assert.equal(directionLabel(28, 2), null, "28 over 2: noise, not too_low");
  assert.equal(directionLabel(30, 45), "too_high", "the low bucket still tells a direction");
  assert.equal(directionLabel(100, 90), "too_low", "the high bucket still tells a direction");
});
