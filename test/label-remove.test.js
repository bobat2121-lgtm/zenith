// The owner's "Remove label" (LABEL_REMOVE, on unless "off"; label-live.js, label-remove.js, migration 0053).
//  LR-I  label-live.js: no imports, its guards, the pinned fragment; the literal copies in mobile.js and brief.js.
//  LR-M  migration 0053: additive, idempotent, sealed.
//  LR-4/5/15  after a removal every reader treats the label as never given: the card falls back to its earlier label
//        (its note, reason and grade too) or to none; the history keeps it, marked removed. Coverage and aux.
//  LR-7  raise examples: never captured once removed; out of raise_kept; out of claims made after the removal, kept in
//        the replay of a claim made before it.
//  LR-8  lift, tune state, the owner-vs-Claude gap and the honest monitor (owner number) skip a removed grade.
//  LR-9  route refusals and roles; LR-10 race; LR-11 audit; LR-12 portal; LR-14 cross-ticker and tickers.
//  LR-13 a second submit of one control (shown_at) is refused, never a second removal; the script's control.
//  LR-S  the switch: off, the routes refuse and every reader counts removed labels again (nothing is deleted).
// Synthetic rows only (test/helpers/label-remove.js).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionCookie, sessionEnv, TOKENS, ORIGIN, UA } from "./helpers/portal.js";
import { seed, item, grade, label, CT, CT2, NOW, ago, MIN, HOUR, DAY } from "./helpers/label-remove.js";

const { worker, imp } = await loadWorkerModule();
const LL = await imp("label-live.js");
const LR = await imp("label-remove.js");
const RX = await imp("raise-examples.js");
const MON = await imp("owner-monitor.js");
const OG = await imp("owner-grades.js");
const mobile = await imp("mobile.js");
const brief = await imp("brief.js");
const shell = await imp("portal-shell.js");
const portalMod = await imp("portal.js");
const SRC = new URL("../worker/src/", import.meta.url);
const MIGRATION = readFileSync(new URL("../worker/migrations/0053_label_removals.sql", import.meta.url), "utf8");

async function frozen(fn, now = NOW) {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const BEARER = { app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN, admin: TOKENS.ADMIN_TOKEN };
async function call(env, method, path, body, role = "app") {
  const headers = role ? { authorization: `Bearer ${BEARER[role]}` } : {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env,
    { waitUntil: () => {} });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, text, body: json, headers: res.headers };
}
async function portal(env, method, path, { form, json, origin = ORIGIN } = {}) {
  const headers = { cookie: await sessionCookie(env, Date.now()), "user-agent": UA.desktop };
  if (method !== "GET") headers.origin = origin;
  let body;
  if (form) { body = new URLSearchParams(form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  if (json !== undefined) { body = JSON.stringify(json); headers["content-type"] = "application/json"; }
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body, redirect: "manual" }), env, { waitUntil: () => {} });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
const rows = (env, sql, ...args) => env.DB.db.prepare(sql).all(...args).map((r) => ({ ...r }));
const removals = (env) => rows(env, "SELECT * FROM label_removals ORDER BY id");
const feedRow = (body, id) => body.items.find((r) => Number(r.item_id) === Number(id));
const rm = (env, body, kind = "coverage", role = "app") => call(env, "POST", kind === "aux" ? "/v1/aux/feedback/remove" : "/v1/feedback/remove", body, role);

// --- LR-I ------------------------------------------------------------------------------------------------------
test("LR-I: label-live.js has no imports, refuses a bad alias or time parameter, and its fragment is pinned; the literal copies match", () => {
  const src = readFileSync(new URL("label-live.js", SRC), "utf8");
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.equal(LL.liveSql("f", "coverage"), "NOT EXISTS (SELECT 1 FROM label_removals lr_ WHERE lr_.pipeline = 'coverage' AND lr_.feedback_id = f.id)");
  assert.equal(LL.liveSql("f", "aux"), "NOT EXISTS (SELECT 1 FROM label_removals lr_ WHERE lr_.pipeline = 'aux' AND lr_.feedback_id = f.id)");
  assert.throws(() => LL.liveSql("f; DROP", "coverage"), /bad alias/);
  assert.throws(() => LL.liveAsOfSql("f", "coverage", "now()"), /bad time/);
  assert.equal(LL.andLive(false, "f", "coverage"), "");
  assert.equal(LL.inForceIds(false, "coverage"), "SELECT MAX(id) FROM feedback GROUP BY item_id, ticker");
  // mobile.js and brief.js keep literals (the brief's import closure is pinned): they equal label-live.js's.
  assert.equal(mobile.MOBILE_LIVE_F, LL.liveSql("f", "coverage"));
  for (const p of ["coverage", "aux"]) for (const a of ["f", "feedback", "aux_feedback"]) assert.equal(brief.briefLive(true, a, p), ` AND ${LL.liveSql(a, p)}`);
  assert.equal(brief.briefLive(false, "f", "coverage"), "");
  for (const f of ["mobile.js", "brief.js"]) assert.doesNotMatch(readFileSync(new URL(f, SRC), "utf8"), /from "\.\/label-live\.js"/, f);
  // The switch: on unless it says off (any case or spacing); the literal copies read it the same way.
  for (const [v, on] of [[undefined, true], ["", true], ["on", true], ["ON", true], ["yes", true], ["off", false], [" OFF ", false], ["Off", false]]) {
    assert.equal(LL.labelRemoveOn({ LABEL_REMOVE: v }), on, String(v));
    assert.equal(brief.briefRemovalsOn({ LABEL_REMOVE: v }), on, String(v));
  }
});

// --- LR-M ------------------------------------------------------------------------------------------------------
test("LR-M: 0053 adds one table, one unique index and two seal triggers, runs twice, and refuses UPDATE and DELETE", () => {
  const env = sessionEnv();
  const objs = rows(env, "SELECT type, name FROM sqlite_master WHERE name LIKE 'label_removals%' ORDER BY name");
  assert.deepEqual(objs, [{ type: "table", name: "label_removals" }, { type: "index", name: "label_removals_label" },
    { type: "trigger", name: "label_removals_no_delete" }, { type: "trigger", name: "label_removals_no_update" }]);
  env.DB.db.exec(MIGRATION);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'label_removals%'")[0].n, 4);
  env.DB.db.exec("INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at) VALUES ('coverage', 1, 1, 'TST', 'high', 'u1', '2026-03-18T00:00:00.000Z')");
  assert.throws(() => env.DB.db.exec("UPDATE label_removals SET label = 'low'"), /append-only/);
  assert.throws(() => env.DB.db.exec("DELETE FROM label_removals"), /append-only/);
  assert.throws(() => env.DB.db.exec("INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at) VALUES ('coverage', 1, 1, 'TST', 'high', 'u1', 'x')"), /UNIQUE/);
  assert.doesNotMatch(MIGRATION, /https?:\/\/|@|INSERT/i, "schema only");
});

// --- LR-4 / LR-5: coverage ----------------------------------------------------------------------------------------
test("LR-4: removing the label in force falls back to the earlier label, note and reason on every reader; again walks back; the last leaves none", async () => {
  await frozen(async () => {
    const { env, c, f } = seed({ OWNER_GRADES: "on" });
    let feed = (await call(env, "GET", "/v1/feed?min_score=0&order=newest")).body;
    assert.equal(feedRow(feed, c.three).label, "high");
    assert.equal(feedRow(feed, c.three).owner_score, 92);
    const r1 = await rm(env, { item_id: c.three, label: "high" });
    assert.equal(r1.status, 200, r1.text);
    assert.deepEqual(r1.body.removed, { feedback_id: f.threeHigh, label: "high" });
    assert.equal(r1.body.ticker, CT);
    assert.deepEqual(r1.body.in_force, { feedback_id: f.threeMed, label: "medium", reason: "missed_detail", note: "Synthetic earlier note", owner_score: null,
      created_at: ago(2 * HOUR) });
    assert.equal(removals(env)[0].removed_at, new Date(NOW).toISOString(), "removed_at is nowIso, the claim's asOf form");
    feed = (await call(env, "GET", "/v1/feed?min_score=0&order=newest")).body;
    const row = feedRow(feed, c.three);
    assert.equal(row.label, "medium");
    assert.equal(row.label_note, "Synthetic earlier note");
    assert.equal(row.my_reason, "missed_detail");
    assert.equal(row.owner_score, null);
    // The grader's label route: the fallback label (made in the window), never the removed one.
    const labels = (await call(env, "GET", "/v1/labels", undefined, "grader")).body.labels;
    assert.equal(labels.find((l) => l.item_id === c.three).feedback_id, f.threeMed);
    assert.ok(!labels.some((l) => l.feedback_id === f.threeHigh));
    // The record keeps the removed label, marked removed; the item page says so; its card shows the fallback.
    const rec = (await call(env, "GET", `/v1/item?kind=coverage&id=${c.three}`)).body;
    assert.equal(rec.labels.find((l) => l.feedback_id === f.threeHigh).removed_at, new Date(NOW).toISOString());
    assert.ok(!("removed_at" in rec.labels.find((l) => l.feedback_id === f.threeMed)));
    const page = await portal(env, "GET", `/p/item?kind=coverage&id=${c.three}`);
    assert.match(page.text, /high · removed /);
    assert.match(page.text, /Remove your Medium label\?/);
    // Again: walks back to low; again: no label, the card is unlabelled everywhere.
    assert.equal((await rm(env, { item_id: c.three })).body.in_force.label, "low");
    const r3 = await rm(env, { item_id: c.three, ticker: CT.toLowerCase() });
    assert.equal(r3.status, 200);
    assert.equal(r3.body.in_force, null);
    assert.equal((await rm(env, { item_id: c.three })).status, 409, "nothing left to remove");
    feed = (await call(env, "GET", "/v1/feed?min_score=0&order=newest")).body;
    assert.equal(feedRow(feed, c.three).label, null);
    assert.ok(feedRow((await call(env, "GET", "/v1/feed?unlabeled=1&min_score=0&order=newest")).body, c.three), "unlabeled=1 lists it again");
    assert.ok(!(await call(env, "GET", "/v1/labels", undefined, "grader")).body.labels.some((l) => l.item_id === c.three));
    // A new label after the removals is in force normally.
    assert.equal((await call(env, "POST", "/v1/feedback", { item_id: c.three, label: "noise" })).status, 200);
    assert.equal(feedRow((await call(env, "GET", "/v1/feed?min_score=0&order=newest")).body, c.three).label, "noise");
    // Nothing was written to or deleted from the label table: 3 rows, plus the new one.
    assert.equal(rows(env, "SELECT COUNT(*) AS n FROM feedback WHERE item_id = ?", c.three)[0].n, 4);
  });
});

test("LR-5: an only label removed: stats count drops, the near-miss shelf and the lift preview see the card as unlabelled, /m and Today show no label", async () => {
  await frozen(async () => {
    const { env, c, f } = seed({ OWNER_GRADES: "on", RAISE_LIFT: "on" });
    const n0 = (await call(env, "GET", "/v1/stats", undefined, "grader")).body.labels;
    const near0 = (await call(env, "GET", "/v1/near-miss?kind=coverage")).body.items.map((r) => r.item_id);
    assert.ok(!near0.includes(c.near2), "a labelled card is not on the shelf");
    assert.match((await call(env, "GET", "/m")).text, new RegExp(`Synthetic removal card ${c.one}\\b`));
    assert.equal((await rm(env, { feedback_id: f.near2 })).status, 200);
    assert.equal((await rm(env, { item_id: c.one, label: "medium" })).status, 200);
    assert.equal((await call(env, "GET", "/v1/stats", undefined, "grader")).body.labels, n0 - 2);
    assert.ok((await call(env, "GET", "/v1/near-miss?kind=coverage")).body.items.some((r) => r.item_id === c.near2), "back on the shelf");
    const mob = (await call(env, "GET", "/m?unlabeled=1")).text;
    assert.match(mob, new RegExp(`Synthetic removal card ${c.one}\\b`), "/m lists it as unlabelled");
    const today = await portal(env, "GET", "/p/today?range=7d");
    assert.equal(today.status, 200);
    const card = today.text.split(`id="i${c.one}"`)[1].split("</article>")[0];
    assert.doesNotMatch(card, /Labelled|class="rm"/);
  });
});

test("LR-15: aux: the fallback label and grade on the aux feed and the aux label route; the history keeps the removed row", async () => {
  await frozen(async () => {
    const { env, a, f } = seed({ OWNER_GRADES: "on" });
    const r = await rm(env, { item_id: a.three, label: "high", pipeline: "aux" }, "aux");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.pipeline, "aux");
    assert.ok(!("ticker" in r.body));
    assert.deepEqual(r.body.in_force, { feedback_id: f.aThreeLow, label: "low", reason: null, note: "Synthetic aux earlier note", owner_score: null, created_at: ago(2 * HOUR) });
    const row = feedRow((await call(env, "GET", "/v1/aux/feed?min_score=0&order=newest")).body, a.three);
    assert.equal(row.label, "low");
    assert.equal(row.owner_score, null);
    const labels = (await call(env, "GET", "/v1/aux/labels?days=30", undefined, "grader")).body;
    const mine = labels.labels.filter((l) => l.item_id === a.three);
    assert.deepEqual(mine.map((l) => l.feedback_id ?? l.id), [f.aThreeLow], "the aux label route gives the fallback");
    const rec = (await call(env, "GET", `/v1/item?kind=aux&id=${a.three}`)).body;
    assert.ok(rec.labels.find((l) => l.feedback_id === f.aThreeHigh).removed_at);
    // The removal is the aux table's: the coverage card of the same id number keeps its label.
    assert.equal(rows(env, "SELECT pipeline FROM label_removals")[0].pipeline, "aux");
    assert.equal(rows(env, `SELECT COUNT(*) AS n FROM feedback f WHERE ${LL.liveSql("f", "coverage")}`)[0].n, rows(env, "SELECT COUNT(*) AS n FROM feedback")[0].n);
    assert.equal((await rm(env, { item_id: a.one, pipeline: "coverage" }, "aux")).status, 400);
  });
});

// --- LR-7: raise examples -----------------------------------------------------------------------------------------
test("LR-7: a removed raise is never captured, leaves raise_kept and every claim made after it, and stays in the replay of a claim made before", async () => {
  // (a) removed before the capture tick: never captured.
  await frozen(async () => {
    const { env, c, f } = seed({ RAISE_EXAMPLES: "record" });
    assert.equal((await rm(env, { item_id: c.raise, label: "too_low" })).status, 200);
    await RX.raiseExamplesTick(env, { now: NOW });
    assert.equal(rows(env, "SELECT COUNT(*) AS n FROM raise_examples WHERE pipeline = 'coverage' AND feedback_id = ?", f.raise)[0].n, 0);
    assert.ok(rows(env, "SELECT COUNT(*) AS n FROM raise_examples")[0].n >= 1, "the other raises are captured");
  });
  // (b) captured, then removed: the first raise a claim lists.
  const T0 = NOW, T1 = NOW + 10 * MIN;
  const { env } = seed({ RAISE_EXAMPLES: "record" });
  await frozen(() => RX.raiseExamplesTick(env, { now: T0 }), T0);
  const items = [{ item_id: 999_999, ticker: CT, source_key: "syn_a" }];
  const plan = async (asOf, live = true) => (await RX.raisePlan(env.DB, "coverage", items, { asOf: new Date(asOf).toISOString(), now: asOf, live })).block?.examples ?? [];
  const before = await plan(T0 + MIN);
  assert.ok(before.length >= 1, "a claim lists raises");
  const { id: exId, feedback_id: gone } = before[0];
  const kept0 = await RX.raiseKeptCheck({ db: env.DB, raises: "record", now: T1 + HOUR, universe: "u1" });
  await frozen(async () => { const r = await rm(env, { feedback_id: gone }); assert.equal(r.status, 200, r.text); }, T1);
  assert.equal(rows(env, "SELECT COUNT(*) AS n FROM raise_examples WHERE id = ?", exId)[0].n, 1, "the sealed row stays");
  assert.deepEqual(await plan(T0 + MIN), before, "a claim made before the removal replays to the same block");
  assert.ok(!(await plan(T1 + MIN)).some((e) => e.id === exId), "a claim made after it leaves the removed raise out");
  assert.ok((await plan(T1 + MIN, false)).some((e) => e.id === exId), "off: the earlier pool");
  const kept1 = await RX.raiseKeptCheck({ db: env.DB, raises: "record", now: T1 + HOUR, universe: "u1" });
  assert.equal(kept1.expect, kept0.expect - 1, "raise_kept no longer expects it");
  // LABEL_REMOVE=off: the readers count it again (nothing was deleted).
  const off = await RX.raiseKeptCheck({ db: env.DB, raises: "record", now: T1 + HOUR, universe: "u1", labelLive: false });
  assert.equal(off.expect, kept0.expect);
});

// --- LR-8: lift, tune state, gap, owner monitor ------------------------------------------------------------------------
test("LR-8: a removed owner grade leaves the lift's labels, the weekly gap, the gap by company and the honest monitor (owner number)", async () => {
  await frozen(async () => {
    const { env, c, f } = seed({ OWNER_GRADES: "on" });
    const t0 = (await call(env, "GET", "/v1/tune/state")).body;
    const cal0 = (await call(env, "GET", "/v1/calibration")).body.coverage;
    const gapN = (t) => t.gap.coverage.reduce((s, w) => s + w.n, 0);
    const mon0 = await MON.monitorRows(env.DB, "coverage");
    assert.ok(mon0.some((r) => r.feedback_id === f.owner));
    assert.equal((await rm(env, { item_id: c.owner })).status, 200);
    const t1 = (await call(env, "GET", "/v1/tune/state")).body;
    assert.equal(gapN(t1), gapN(t0) - 1);
    assert.equal(t1.labels_in_force.coverage, t0.labels_in_force.coverage - 1);
    assert.equal(t1.gap_by.coverage.by_company[0].n, t0.gap_by.coverage.by_company[0].n - 1);
    assert.deepEqual(t1.gap.aux, t0.gap.aux, "the other pipeline is untouched");
    const mon1 = await MON.monitorRows(env.DB, "coverage");
    assert.ok(!mon1.some((r) => r.feedback_id === f.owner) && !mon1.some((r) => r.item_id === c.owner), "the card has no label left");
    assert.ok((await MON.monitorRows(env.DB, "coverage", "", false)).some((r) => r.feedback_id === f.owner), "off: the earlier read");
    const cal1 = (await call(env, "GET", "/v1/calibration")).body.coverage;
    assert.equal(cal1.labelled_this_week, cal0.labelled_this_week - 1);
    assert.equal(cal1.this_week.n, cal0.this_week.n - 1);
    assert.equal(cal1.this_week.numbered.n, cal0.this_week.numbered.n - 1, "the owner number leaves the honest monitor");
    const calOff = (await call({ ...env, LABEL_REMOVE: "off" }, "GET", "/v1/calibration")).body.coverage;
    assert.equal(calOff.this_week.numbered.n, cal0.this_week.numbered.n, "off: counted again");
    // The lift reads: the plain and owner forms differ by f.owner_score only, live or off.
    const lift = await imp("lift.js");
    for (const live of [true, false]) {
      const plain = lift.liftLabelsSql({ owner: false, live }), owner = lift.liftLabelsSql({ owner: true, live });
      for (const p of ["coverage", "aux"]) assert.equal(owner[p].replace("f.label, f.owner_score,", "f.label,"), plain[p]);
    }
    assert.equal(OG.GAP_SQL.coverage.replace(` AND ${LL.liveSql("f", "coverage")}`, ""), OG.GAP_SQL_OFF.coverage);
  });
});

// --- LR-9: refusals and roles --------------------------------------------------------------------------------------
test("LR-9: route refusals in order, both pipelines; roles app and admin only", async () => {
  await frozen(async () => {
    const { env, c, a, f } = seed();
    const cases = [
      [{ item_id: c.three, feedback_id: f.threeHigh }, 400, /exactly one/],
      [{}, 400, /exactly one/],
      [{ feedback_id: "x" }, 400, /positive integer/],
      [{ item_id: c.three, ticker: "1ST" }, 400, /ticker/],
      [{ item_id: c.three, ticker: "TS2_" }, 400, /ticker/],
      [{ item_id: c.three, ticker: "ABCDEFGHIJK" }, 400, /ticker/],
      [{ item_id: c.three, label: "great" }, 400, /label must be/],
      [{ item_id: c.three, shown_at: "yesterday" }, 400, /shown_at must be/],
      [{ item_id: c.three, shown_at: "2026-02-30T25:00:00Z" }, 400, /shown_at must be/],
      [{ item_id: c.three, pipeline: "aux" }, 400, /wrong pipeline/],
      [{ feedback_id: 987_654 }, 404, /unknown label/],
      [{ item_id: 987_654 }, 404, /unknown item/],
      [{ item_id: c.none }, 409, /no label to remove/],
      [{ feedback_id: f.threeMed }, 409, /not the label in force/],
      [{ item_id: c.three, label: "low" }, 409, /the label in force is high, not low: reload/],
    ];
    for (const [body, status, err] of cases) {
      const r = await rm(env, body);
      assert.equal(r.status, status, JSON.stringify(body) + r.text);
      assert.match(r.body.error, err);
    }
    assert.equal((await rm(env, { item_id: a.none }, "aux")).status, 409);
    assert.equal((await rm(env, { feedback_id: f.aThreeLow }, "aux")).status, 409);
    // Another universe's row looks unknown.
    const other = Number(env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at, universe_id) VALUES (?, 'high', ?, ?, 'u2')").run(c.none, CT, ago(MIN)).lastInsertRowid);
    assert.equal((await rm(env, { feedback_id: other })).status, 404);
    assert.equal((await rm(env, { feedback_id: f.threeHigh })).status, 200);
    assert.match((await rm(env, { feedback_id: f.threeHigh })).body.error, /already removed/);
    assert.equal((await rm(env, { item_id: c.one }, "coverage", "grader")).status, 403);
    assert.equal((await rm(env, { item_id: c.one }, "coverage", null)).status, 401);
    assert.equal((await rm(env, { item_id: c.one }, "coverage", "admin")).status, 200);
    assert.equal(rows(env, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'label_remove'")[0].n, 2, "refusals write no audit row");
    const { index } = await loadWorkerModule();
    assert.deepEqual(index.ALLOW["POST /v1/feedback/remove"], ["app", "admin"]);
    assert.deepEqual(index.ALLOW["POST /v1/aux/feedback/remove"], ["app", "admin"]);
  });
});

// --- LR-10: race ----------------------------------------------------------------------------------------------------
test("LR-10: two removals of one card at once: one 200, one 409, one row, one audit row; the guarded insert gives 1 then 0 changes", async () => {
  for (const kind of ["coverage", "aux"]) {
    for (const by of ["item", "id"]) {
      await frozen(async () => {
        const { env, c, a, f } = seed();
        const body = kind === "aux" ? (by === "item" ? { item_id: a.three } : { feedback_id: f.aThreeHigh }) : (by === "item" ? { item_id: c.three } : { feedback_id: f.threeHigh });
        const who = { actor: "app", via: "token", request_id: null };
        const out = await Promise.all([LR.removeLabel(env, kind, body, who), LR.removeLabel(env, kind, body, who)]);
        assert.deepEqual(out.map((r) => r.status).sort(), [200, 409], `${kind} ${by}`);
        assert.equal(removals(env).length, 1);
        assert.equal(rows(env, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'label_remove'")[0].n, 1);
      });
    }
  }
  const { env, f } = seed();
  const at = new Date(NOW).toISOString();
  assert.equal(Number(env.DB.db.prepare(LR.REMOVE_SQL.coverage).run(f.threeHigh, at, "u1").changes), 1);
  assert.equal(Number(env.DB.db.prepare(LR.REMOVE_SQL.coverage).run(f.threeHigh, at, "u1").changes), 0);
  assert.equal(Number(env.DB.db.prepare(LR.REMOVE_SQL.coverage).run(f.threeLow, at, "u1").changes), 0, "a superseded row is never removed");
  assert.equal(Number(env.DB.db.prepare(LR.REMOVE_SQL.coverage).run(f.threeMed, at, "u1").changes), 1, "the row now in force is");
});

// --- LR-11: audit and seal --------------------------------------------------------------------------------------------
test("LR-11: one label_remove audit row of counts and the removal id only; label rows never change; the label route's before names the label in force", async () => {
  await frozen(async () => {
    const { env, c, f } = seed();
    const count0 = rows(env, "SELECT COUNT(*) AS n FROM feedback")[0].n;
    const r = await rm(env, { item_id: c.three });
    const log = rows(env, "SELECT * FROM audit_log WHERE action = 'label_remove'");
    assert.equal(log.length, 1);
    assert.equal(log[0].target_kind, "coverage_item");
    assert.equal(log[0].target_id, `${c.three}:${CT}`);
    assert.deepEqual(JSON.parse(log[0].before_json), { labels_on_card: 3, removed_on_card: 0 });
    assert.deepEqual(JSON.parse(log[0].after_json), { removal_id: r.body.removal_id, labels_on_card: 3, removed_on_card: 1, label_in_force: true });
    assert.doesNotMatch(log[0].before_json + log[0].after_json, /high|medium|note|Synthetic|feedback_id/);
    assert.equal(rows(env, "SELECT COUNT(*) AS n FROM feedback")[0].n, count0);
    assert.throws(() => env.DB.db.exec(`DELETE FROM feedback WHERE id = ${f.threeHigh}`));
    assert.throws(() => env.DB.db.exec(`UPDATE label_removals SET label = 'x'`), /append-only/);
    // A new label: its audit before is the label in force (medium), not the removed high.
    await call(env, "POST", "/v1/feedback", { item_id: c.three, label: "low" });
    const lab = rows(env, "SELECT before_json FROM audit_log WHERE action = 'label' ORDER BY id DESC LIMIT 1")[0];
    assert.equal(JSON.parse(lab.before_json).feedback_id, f.threeMed);
  });
});

// --- LR-12: portal --------------------------------------------------------------------------------------------------
test("LR-12: the portal control: on labelled and graded cards only, a native form that lands back on the card; JSON answers as the core; off and cross-origin refused", async () => {
  await frozen(async () => {
    const { env, c, f } = seed({ OWNER_GRADES: "on" });
    const today = await portal(env, "GET", "/p/today?range=7d");
    const cardOf = (html, id) => html.split(`id="i${id}"`)[1].split("</article>")[0];
    // The link names what goes: "Remove grade" when the row in force carries an owner grade, else "Remove label".
    assert.match(cardOf(today.text, c.three), /<details class="rm"><summary>Remove grade<\/summary>/);
    assert.match(cardOf(today.text, c.three), /Remove your grade of 92\?/);
    assert.match(cardOf(today.text, c.one), /<details class="rm"><summary>Remove label<\/summary>/);
    assert.match(cardOf(today.text, c.one), /Remove your Medium label\?/);
    assert.match(cardOf(today.text, c.one), /name="label" value="medium"/);
    assert.match(cardOf(today.text, c.one), new RegExp(`name="return" value="/p/today\\?range=7d#i${c.one}"`));
    assert.doesNotMatch(cardOf(today.text, c.none), /class="rm"/, "no control on an unlabelled card");
    assert.ok(today.text.includes(shell.REMOVE_STYLE) && today.text.includes(shell.REMOVE_SCRIPT));
    // The script adds the control only to cards of the main list (never a shelf card) and builds it with textContent.
    assert.match(shell.REMOVE_SCRIPT, /article\.card:not\(\.near\)/);
    assert.doesNotMatch(shell.REMOVE_SCRIPT, /innerHTML/);
    // The script's control follows a grade given on the page, so it says "Remove grade", as a server-drawn graded card.
    assert.match(shell.REMOVE_SCRIPT, /sum\.textContent = "Remove grade";/);
    assert.doesNotMatch(shell.REMOVE_SCRIPT, /Remove label/);
    // A graded card's empty status line leaves no gap above the control (panel closed, script on).
    assert.ok(shell.REMOVE_STYLE.includes(".js .ic:not(.open) .status:empty+.rm{margin-top:-12px}"));
    // Native form: 303 back to the card; the card then shows the fallback.
    const res = await portal(env, "POST", "/p/api/label-remove", { form: { kind: "coverage", item_id: String(c.one), ticker: CT, label: "medium", return: `/p/today#i${c.one}` } });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), `/p/today#i${c.one}`);
    assert.equal(removals(env).length, 1);
    // JSON: the core answer. A stale label: 409 with the reason.
    const j = await portal(env, "POST", "/p/api/label-remove", { json: { kind: "coverage", item_id: c.three, ticker: CT, label: "high" } });
    assert.equal(j.status, 200);
    assert.equal(JSON.parse(j.text).in_force.label, "medium");
    const stale = await portal(env, "POST", "/p/api/label-remove", { form: { kind: "coverage", item_id: String(c.three), label: "high", return: "/p/today" } });
    assert.equal(stale.status, 409);
    assert.match(stale.text, /Not removed: the label in force is medium, not high: reload/);
    assert.equal((await portal(env, "POST", "/p/api/label-remove", { json: { kind: "x", item_id: c.three } })).status, 400);
    assert.equal((await portal(env, "POST", "/p/api/label-remove", { json: { kind: "coverage", item_id: c.three }, origin: "https://evil.example.com" })).status, 403);
    // Off: 409 before the body is read; no control, no style, no script.
    const off = { ...env, LABEL_REMOVE: "off" };
    const o = await portal(off, "POST", "/p/api/label-remove", { json: { kind: "coverage", item_id: c.three } });
    assert.equal(o.status, 409);
    assert.match(o.text, /label removal is off/);
    const offPage = await portal(off, "GET", "/p/today?range=7d");
    assert.doesNotMatch(offPage.text, /class="rm"|label-remove/);
    assert.ok(!offPage.text.includes(shell.REMOVE_STYLE));
    assert.equal((await rm(off, { item_id: c.three })).status, 409);
    assert.deepEqual(portalMod.ROUTES.find((r) => r.path === "/p/api/label-remove"), { method: "POST", path: "/p/api/label-remove", remove: true });
    assert.deepEqual([...portalMod.REMOVE_VIEWS].sort(), ["aux", "company", "coverage", "item", "search", "today"]);
    // Values are escaped (an odd stored label never reaches the markup as code).
    const { itemCard } = await imp("portal-html.js");
    const card = String(itemCard({ item_id: 5, ticker: CT, label: "high", score: 70, title: "t" }, { remove: true, returnTo: '/p/today?x="><script>' }));
    assert.doesNotMatch(card, /"><script>/);
    void f;
  });
});

// --- LR-13: a second submit ------------------------------------------------------------------------------------------
test("LR-13: a second submit of one control is refused (shown_at), never a second removal; a later page may remove again; the script's control", async () => {
  const first = await frozen(async () => {
    const { env } = seed({ OWNER_GRADES: "on" });
    // A coverage card graded 85 (high) and later regraded 88 (high): one label guard fits both rows.
    const id = item(env); grade(env, id, 70);
    const f85 = label(env, id, "high", ago(2 * HOUR), { owner: 85 });
    const f88 = label(env, id, "high", ago(HOUR), { owner: 88 });
    const today = await portal(env, "GET", "/p/today?range=7d");
    const card = today.text.split(`id="i${id}"`)[1].split("</article>")[0];
    const shown = new Date(NOW).toISOString();
    assert.match(card, new RegExp(`name="shown_at" value="${shown.replace(/\./g, "\\.")}"`));
    assert.match(today.text, new RegExp(`<body data-rm-at="${shown.replace(/\./g, "\\.")}">`));
    const form = { kind: "coverage", item_id: String(id), ticker: CT, label: "high", shown_at: shown, return: `/p/today#i${id}` };
    assert.equal((await portal(env, "POST", "/p/api/label-remove", { form })).status, 303);
    const again = await portal(env, "POST", "/p/api/label-remove", { form });
    assert.equal(again.status, 409);
    assert.match(again.text, /already removed after this page was drawn: reload/);
    assert.deepEqual(removals(env).map((r) => r.feedback_id), [f88], "one removal: the 85 grade stays in force");
    // The core route too; a page drawn after the removal may remove the next label.
    assert.equal((await rm(env, { item_id: id, ticker: CT, shown_at: shown })).status, 409);
    return { env, id, f85 };
  });
  await frozen(async () => {
    const r = await rm(first.env, { item_id: first.id, ticker: CT, shown_at: new Date(NOW + MIN).toISOString() });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.removed.feedback_id, first.f85);
  }, NOW + MIN);
  await frozen(async () => {
    const { env, a, f } = seed();
    const shown = new Date(NOW).toISOString();
    assert.equal((await rm(env, { item_id: a.three, shown_at: shown }, "aux")).status, 200);
    assert.match((await rm(env, { item_id: a.three, shown_at: shown }, "aux")).body.error, /already removed after this page was drawn/);
    assert.deepEqual(removals(env).map((r) => r.feedback_id), [f.aThreeHigh]);
    // Without shown_at (the app's calls) a second removal walks one more step back, as before.
    assert.equal((await rm(env, { item_id: a.three }, "aux")).status, 200);
  });
  // The script: replaces a control drawn for the earlier label, sends the page's time, disables a sent button, and
  // keeps the #card anchor only while the return place stays inside safeReturn's length.
  assert.doesNotMatch(shell.REMOVE_SCRIPT, /ic\.querySelector\("details\.rm"\) \|\|/);
  assert.match(shell.REMOVE_SCRIPT, /removeChild\(old\)/);
  assert.match(shell.REMOVE_SCRIPT, /hid\("shown_at", at\)/);
  assert.match(shell.REMOVE_SCRIPT, /data-rm-at/);
  assert.match(shell.REMOVE_SCRIPT, /b\.disabled = true/);
  assert.match(shell.REMOVE_SCRIPT, /r\.length <= 203 \? r : p/);
  // A long return path: the anchor is dropped rather than failing safeReturn on the POST (which lands on /p/today).
  const { itemCard, safeReturn } = await imp("portal-html.js");
  const long = `/p/today?q=${"x".repeat(191)}`;
  assert.equal(long.length, 202);
  assert.equal(safeReturn(long), long);
  assert.equal(safeReturn(`${long}#i5`), "/p/today", "the anchored path is past the limit");
  const ret = (html) => html.split('class="rmf"')[1].match(/name="return" value="([^"]*)"/)[1];
  assert.equal(ret(String(itemCard({ item_id: 5, ticker: CT, label: "high", score: 70, title: "t" }, { remove: true, returnTo: long }))), long);
  assert.equal(ret(String(itemCard({ item_id: 5, ticker: CT, label: "high", score: 70, title: "t" }, { remove: true, returnTo: "/p/today?range=7d" }))), "/p/today?range=7d#i5");
});

// --- LR-14: cross-ticker ----------------------------------------------------------------------------------------------
test("LR-14: removing one ticker's label of an item leaves the other ticker's in force; a body with no ticker names the card the label route writes", async () => {
  await frozen(async () => {
    const { env, c, f } = seed();
    const r = await rm(env, { item_id: c.cross, ticker: CT2 });
    assert.equal(r.status, 200);
    assert.equal(r.body.removed.feedback_id, f.crossB);
    assert.equal(r.body.in_force, null);
    const labels = (await call(env, "GET", "/v1/labels", undefined, "grader")).body.labels.filter((l) => l.item_id === c.cross);
    assert.deepEqual(labels.map((l) => l.feedback_id), [f.crossA]);
    // No ticker: the primary grade's ticker. An item whose primary grade is for TS2 while items.ticker is TST.
    const it = item(env, { ticker: CT });
    const g2 = grade(env, it, 70, CT2);
    env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g2, it);
    const lA = label(env, it, "high", ago(MIN), { ticker: CT });
    const lB = label(env, it, "medium", ago(MIN), { ticker: CT2 });
    const r2 = await rm(env, { item_id: it });
    assert.equal(r2.body.removed.feedback_id, lB);
    assert.equal(r2.body.ticker, CT2);
    assert.ok(!removals(env).some((x) => x.feedback_id === lA));
  });
});

// --- LR-S: the switch -------------------------------------------------------------------------------------------------
test("LR-S: with LABEL_REMOVE=off the readers count a removed label again (nothing deleted); back on, it is removed again", async () => {
  await frozen(async () => {
    const { env, c } = seed({ OWNER_GRADES: "on" });
    assert.equal((await rm(env, { item_id: c.three })).status, 200);
    const off = { ...env, LABEL_REMOVE: "off" };
    assert.equal(feedRow((await call(off, "GET", "/v1/feed?min_score=0&order=newest")).body, c.three).label, "high");
    assert.ok(!("label_remove" in (await call(off, "GET", "/v1/feed?min_score=0")).body));
    assert.equal(feedRow((await call(env, "GET", "/v1/feed?min_score=0&order=newest")).body, c.three).label, "medium");
    assert.equal((await call(env, "GET", "/v1/feed?min_score=0")).body.label_remove, "on");
  });
});

// --- LR-P: plans --------------------------------------------------------------------------------------------------------
test("LR-P: the live reads probe label_removals on its unique index and never scan it", () => {
  const env = sessionEnv();
  const plan = (sql, ...args) => rows(env, `EXPLAIN QUERY PLAN ${sql}`, ...args).map((r) => r.detail);
  const stmts = [
    [LL.IN_FORCE_IDS.coverage], [LL.IN_FORCE_IDS.aux], [RX.RAISE_SQL.inForce.coverage, "u1", null], [RX.RAISE_SQL.candidates.aux, 0],
    [RX.CLAIM_SQL.pool.coverage, "u1", "x", "[]", "[]"], [OG.GAP_SQL.coverage, "x", "u1"], [MON.MONITOR_SQL.coverage, ""], [MON.MONITOR_SQL.aux, ""],
    [LR.REMOVE_SQL.coverage, 1, "x", "u1"], [LR.REMOVE_SQL.aux, 1, "x", "u1"],
    [LR.REMOVED_SINCE_SQL.coverage, 1, "TST", "x"], [LR.REMOVED_SINCE_SQL.aux, 1, "x"],
  ];
  for (const [sql, ...args] of stmts) {
    const p = plan(sql, ...args);
    assert.ok(p.some((l) => /label_removals_label \(pipeline=\? AND feedback_id=\?\)/.test(l)), p.join(" | "));
    assert.ok(!p.some((l) => /SCAN (lr_|lr|label_removals)\b/.test(l)), p.join(" | "));
  }
  assert.ok(plan(LL.IN_FORCE_IDS.coverage).includes("SCAN feedback USING COVERING INDEX idx_feedback_item"));
  assert.ok(plan(LL.IN_FORCE_IDS.aux).includes("SCAN aux_feedback USING COVERING INDEX aux_feedback_item"));
  void DAY;
});
