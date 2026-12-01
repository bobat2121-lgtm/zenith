// Owner grades 1-100 (OWNER_GRADES=on) through the views: an owner grade only ever raises its card.
//  W-F3-1:  owner 85 on a Claude 60 card places it at 85 in For You, marked raised; on Today it moves to Digest with "raised by you".
//  W-F3-2:  owner 50 on a Claude 80 card leaves it at 80 in For You (never lowered), not marked raised.
//  W-F3-3:  owner 20 is a Noise label: out of For You, still on Latest, as Noise is today.
//  W-F3-5:  a body's universe_id is ignored; the row carries lib.js universeOf's universe.
//  W-F3-6:  a label that is not the grade's own gives 400 and stores nothing.
//  W-F3-9:  the valve tile's removed_other stays 0 over a synthetic day with owner grades from 1 to 100.
//  W-F3-14: an unscored card with owner 50 places at 50; owner 20 is Noise; switch off, main's placement.
//  W-F3-15: with the lift on, a lifted Claude 66 card (71) graded 60, 66 or 68 stays in For You at 71 or more on
//           both feeds and in Today's Digest, leaves the near-miss list, and is never shown lower; 75 places at
//           75; 20 hides it as Noise.
//  W-F3-16: RAISE_OWN_CARD=off or tuning=off: an owner 85 on a Claude 60 card stays at 60 (no owner placement
//           outside the raise path).
// Synthetic rows only (example.com, syn_* sources). The feeds read the bundled covered.json: two of its plain
// tickers are picked at run time; portal Today is opened with the synthetic names TST and TS2.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, sessionCookie, TOKENS, ORIGIN, UA } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");
const C = await imp("ledger-checks.js");
const lift = await imp("lift.js");

const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const MIN = 60_000, HOUR = 60 * MIN;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
// A fixed, synthetic "now" (a Wednesday, 12:00 ET), so Today's range always holds the cards.
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
test.beforeEach(() => mock.timers.enable({ apis: ["Date"], now: NOW }));
test.afterEach(() => mock.timers.reset());

let serial = 0;
function item(env, { ticker = CT, source_key = "syn_a", seen = HOUR, published = 3 * HOUR } = {}) {
  const n = ++serial;
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
    .run(700_000 + n, source_key, ticker, `https://example.com/ogf/${n}`, `Synthetic owner feed item ${n}`, ago(published), ago(seen), ago(seen)).lastInsertRowid);
}
function grade(env, itemId, score) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, own, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const card = (env, score, over = {}) => { const id = item(env, over); if (score !== undefined) grade(env, id, score); return id; };
function label(env, itemId, lbl, at = ago(HOUR), owner = null) {
  const row = env.DB.db.prepare("SELECT ticker, grade_id FROM items WHERE id = ?").get(itemId);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, ?, ?, ?, ?, ?)")
    .run(itemId, lbl, row.ticker, row.grade_id ?? null, at, owner);
}
function auxCard(env, score, { source_key = "syn_c", entity_key = "synthco", seen = HOUR } = {}) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(750_000 + n, source_key, entity_key, `https://example.com/ogfa/${n}`, `Synthetic owner feed aux item ${n}`, ago(3 * HOUR), ago(seen), ago(seen)).lastInsertRowid);
  if (score === undefined) return id;
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(id, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return id;
}
function auxLabel(env, itemId, lbl, at = ago(HOUR)) {
  const gid = env.DB.db.prepare("SELECT grade_id FROM aux_items WHERE id = ?").get(itemId).grade_id;
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, ?, ?, ?)").run(itemId, gid, lbl, at);
}

async function call(env, method, path, body) {
  const init = { method, headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, init), env, { waitUntil: () => {} });
  const text = await r.text();
  return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}
const items = async (env, path) => {
  const r = await call(env, "GET", path);
  assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 200)}`);
  return r.body.items;
};
const rowOf = async (env, path, id) => (await items(env, path)).find((r) => Number(r.item_id) === Number(id)) ?? null;
const grade1 = (env, id, owner_score, extra = {}) => call(env, "POST", "/v1/feedback", { item_id: id, owner_score, ...extra });

// The For You placement of one card: the highest min_score at which /v1/feed still lists it (null: never).
async function placedAt(env, id, path = "/v1/feed", extra = "") {
  let lo = null;
  for (const s of [0, 20, 49, 50, 51, 59, 60, 61, 65, 66, 67, 69, 70, 71, 72, 74, 75, 76, 79, 80, 81, 84, 85, 86, 90]) {
    if (await rowOf(env, `${path}?min_score=${s}&pin_lead_hours=0&limit=200${extra}`, id)) lo = s;
  }
  return lo;
}

async function openToday(env) {
  const now = Date.now();
  const cookie = await sessionCookie(env, now);
  const req = new Request(`${ORIGIN}/p/today`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: ["TST", "TS2"], muted: MUTED_SQL, feedback: () => null, now: () => now });
  assert.equal(res.status, 200);
  return /<main>.*<\/main>/s.exec(await res.text())[0];
}
// The section heading a card's title sits under, and its card's markup.
function todayCard(main, id) {
  const at = main.indexOf(`<article class="card" id="i${id}">`);
  if (at < 0) return null;
  const heads = [...main.matchAll(/<h2>([^<]+)<\/h2>/g)].filter((m) => m.index < at);
  return { section: heads.length ? heads[heads.length - 1][1] : null, html: main.slice(at, main.indexOf("</article>", at)) };
}

const ON = { OWNER_GRADES: "on" };

test("W-F3-1: owner 85 on a Claude 60 card places it at 85, marked raised; on Today it moves to Digest with \"raised by you\"", async () => {
  const env = sessionEnv(ON);
  const id = card(env, 60);
  assert.equal(await placedAt(env, id), 60);
  const r = await grade1(env, id, 85);
  assert.equal(r.status, 200, r.text);
  assert.equal(await placedAt(env, id), 85);
  const row = await rowOf(env, "/v1/feed?min_score=70", id);
  assert.deepEqual([row.label, row.owner_score, row.raised, row.raised_in, row.score], ["medium", 85, 1, 1, 60]);
  // Today (synthetic names): the same card under TST.
  const t = sessionEnv(ON);
  const tid = item(t, { ticker: "TST" }); grade(t, tid, 60);
  assert.equal(todayCard(await openToday(t), tid).section, "Borderline");
  label(t, tid, "medium", ago(MIN), 85);
  const c = todayCard(await openToday(t), tid);
  assert.equal(c.section, "Digest");
  assert.match(c.html, /raised by you/);
});

test("W-F3-2: owner 50 on a Claude 80 card leaves it at 80 in For You and on Today's Digest; it is never lowered", async () => {
  const env = sessionEnv(ON);
  const id = card(env, 80);
  assert.equal((await grade1(env, id, 50)).status, 200);
  assert.equal(await placedAt(env, id), 80);
  const row = await rowOf(env, "/v1/feed?min_score=70", id);
  assert.deepEqual([row.label, row.owner_score, row.raised, row.raised_in], ["low", 50, 0, 0]);
  const t = sessionEnv(ON);
  const tid = item(t, { ticker: "TST" }); grade(t, tid, 80); label(t, tid, "low", ago(MIN), 50);
  const c = todayCard(await openToday(t), tid);
  assert.equal(c.section, "Digest");
  assert.doesNotMatch(c.html, /raised by you/);
});

test("W-F3-3: owner 20 is a Noise label: out of For You, still on Latest", async () => {
  const env = sessionEnv(ON);
  const id = card(env, 75);
  assert.equal((await grade1(env, id, 20)).status, 200);
  assert.equal(env.DB.db.prepare("SELECT label FROM feedback WHERE item_id = ?").get(id).label, "noise");
  assert.equal(await placedAt(env, id), null);
  assert.ok(await rowOf(env, "/v1/feed?order=newest", id), "Latest still lists it");
  // Exactly what a Noise label does with the switch off.
  const off = sessionEnv();
  const oid = card(off, 75); label(off, oid, "noise");
  assert.equal(await placedAt(off, oid), null);
});

test("W-F3-5: a body universe_id is ignored; the stored row carries the caller's universe", async () => {
  const env = sessionEnv(ON);
  const id = card(env, 60);
  const r = await grade1(env, id, 85, { universe_id: "u9", label: "medium" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({ ...env.DB.db.prepare("SELECT universe_id, owner_score, label FROM feedback WHERE item_id = ?").get(id) }, { universe_id: "u1", owner_score: 85, label: "medium" });
  const a = auxCard(env, 60);
  assert.equal((await call(env, "POST", "/v1/aux/feedback", { item_id: a, owner_score: 85, universe_id: "u9" })).status, 200);
  assert.equal(env.DB.db.prepare("SELECT universe_id FROM aux_feedback WHERE item_id = ?").get(a).universe_id, "u1");
});

test("W-F3-6: a label that is not the grade's own gives 400 and stores nothing; a bad owner_score gives 400", async () => {
  const env = sessionEnv(ON);
  const id = card(env, 60);
  const a = auxCard(env, 60);
  for (const [path, body] of [["/v1/feedback", { item_id: id, owner_score: 85, label: "high" }], ["/v1/feedback", { item_id: id, owner_score: 50, label: "medium" }],
    ["/v1/aux/feedback", { item_id: a, owner_score: 20, label: "low" }], ["/v1/feedback", { item_id: id, owner_score: 0 }], ["/v1/feedback", { item_id: id, owner_score: 101 }],
    ["/v1/feedback", { item_id: id, owner_score: 85.5 }], ["/v1/aux/feedback", { item_id: a, owner_score: "high" }]]) {
    const r = await call(env, "POST", path, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 0);
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM aux_feedback").get().n, 0);
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM audit_log").get().n, 0);
  // The grade's own label, in any case, is accepted.
  assert.equal((await call(env, "POST", "/v1/feedback", { item_id: id, owner_score: "85", label: "Medium" })).status, 200);
});

test("W-F3-9: the valve tile's removed_other stays 0 over a synthetic day with owner grades from 1 to 100", async () => {
  for (const extra of [ON, { ...ON, RAISE_LIFT: "on" }]) {
    const env = sessionEnv(extra);
    const ids = [];
    let k = 0;
    for (const s of [35, 55, 66, 70, 72, 78, 84, 88, 92, 97]) {
      for (const o of [1, 15, 29, 30, 45, 60, 69, 70, 71, 85, 89, 90, 100]) {
        const id = card(env, s, { seen: (2 + (k++ % 20)) * HOUR, source_key: k % 2 ? "syn_a" : "syn_b" });
        ids.push(id);
        assert.equal((await grade1(env, id, o)).status, 200);
      }
    }
    const aux = [];
    for (const s of [55, 72, 88]) for (const o of [5, 40, 65, 80, 95]) { const a = auxCard(env, s); aux.push(a); assert.equal((await call(env, "POST", "/v1/aux/feedback", { item_id: a, owner_score: o })).status, 200); }
    const feed = (path) => (qs) => worker.fetch(new Request(`${ORIGIN}${path}?${qs}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
    const r = await C.runChecks(env, { now: Date.now(), dry: true, deps: { tickers: COVERED.tickers, muted: MUTED_SQL, feeds: { coverage: feed("/v1/feed"), aux: feed("/v1/aux/feed") } } });
    const byId = Object.fromEntries(r.rows.map((x) => [x.check_id, x]));
    for (const pipe of ["coverage", "aux"]) {
      const v = byId[`valve_${pipe}`];
      assert.equal(v.detail.removed_other, 0, `${pipe} ${JSON.stringify(v.detail)}`);
      assert.notEqual(v.status, "red", `${pipe} ${JSON.stringify(v.detail)}`);
      assert.ok(v.detail.removed_noise > 0, "the 1-29 grades are Noise, today's hide");
    }
  }
});

test("W-F3-14: an unscored card with owner 50 places at 50, with owner 20 it is Noise; with the switch off main places it", async () => {
  const env = sessionEnv(ON);
  const a = card(env), b = card(env);
  assert.equal((await grade1(env, a, 50)).status, 200);
  assert.equal((await grade1(env, b, 20)).status, 200);
  assert.equal(await placedAt(env, a), 50);
  assert.equal(await placedAt(env, b), null);
  // Off: the same stored rows, placed by the label alone (a Low on an unscored card is never in a floored For You).
  const off = { ...env, OWNER_GRADES: undefined };
  delete off.OWNER_GRADES;
  assert.equal(await placedAt(off, a), null);
  assert.ok(await rowOf(off, "/v1/feed", a), "still listed with no floor");
});

test("W-F3-15: a lifted Claude 66 card graded 60, 66 or 68 stays in For You at 71 or more, in Today's Digest and off the near-miss list; 75 places at 75; 20 is Noise", async () => {
  const LIFT = { ...ON, RAISE_LIFT: "on" };
  // Five Medium raises (residual 13 each) on syn_l under the second ticker: a source lift of 5, no company lift on the first.
  const lifted = (env, ticker = CT, other = CT2) => {
    for (let i = 0; i < 5; i++) { const r = card(env, 57, { ticker: other, source_key: "syn_l", seen: 3 * HOUR }); label(env, r, "medium", ago(2 * HOUR)); }
    return card(env, 66, { ticker, source_key: "syn_l" });
  };
  for (const o of [60, 66, 68, 75, 20]) {
    const env = sessionEnv(LIFT);
    const id = lifted(env);
    const before = await rowOf(env, "/v1/feed?min_score=70", id);
    assert.equal(before?.lifted, 5, "lifted 5 before the grade");
    assert.equal(await placedAt(env, id), 71);
    assert.ok((await items(env, "/v1/near-miss?kind=coverage")).some((r) => Number(r.item_id) === id), "on the near-miss list before");
    assert.equal((await grade1(env, id, o)).status, 200);
    const at = await placedAt(env, id);
    if (o === 20) assert.equal(at, null, "Noise");
    else assert.equal(at, o === 75 ? 75 : 71, `owner ${o}`);
    assert.ok(!(await items(env, "/v1/near-miss?kind=coverage")).some((r) => Number(r.item_id) === id), "labelled: off the near-miss list");
    // Aux: the same with an entity.
    const ax = sessionEnv(LIFT);
    for (let i = 0; i < 5; i++) { const r = auxCard(ax, 57, { entity_key: "otherco", source_key: "syn_l", seen: 3 * HOUR }); auxLabel(ax, r, "medium", ago(2 * HOUR)); }
    const aid = auxCard(ax, 66, { source_key: "syn_l" });
    assert.equal(await placedAt(ax, aid, "/v1/aux/feed"), 71);
    assert.equal((await call(ax, "POST", "/v1/aux/feedback", { item_id: aid, owner_score: o })).status, 200);
    const aat = await placedAt(ax, aid, "/v1/aux/feed");
    if (o === 20) assert.equal(aat, null);
    else assert.equal(aat, o === 75 ? 75 : 71, `aux owner ${o}`);
    // Today (synthetic names): Digest before and after.
    const t = sessionEnv(LIFT);
    const tid = lifted(t, "TST", "TS2");
    assert.equal(todayCard(await openToday(t), tid).section, "Digest");
    label(t, tid, o >= 70 ? "medium" : o >= 30 ? "low" : "noise", ago(MIN), o);
    const c = todayCard(await openToday(t), tid);
    if (o === 20) assert.notEqual(c?.section, "Digest");
    else assert.equal(c.section, "Digest", `Today owner ${o}`);
  }
});

test("W-F3-16: with RAISE_OWN_CARD=off or tuning=off an owner 85 on a Claude 60 card stays at 60, as a label raise would", async () => {
  const env = sessionEnv({ ...ON, RAISE_OWN_CARD: "off" });
  const id = card(env, 60);
  assert.equal((await grade1(env, id, 85)).status, 200);
  assert.equal(await placedAt(env, id), 60);
  const on = sessionEnv(ON);
  const id2 = card(on, 60);
  assert.equal((await grade1(on, id2, 85)).status, 200);
  assert.equal(await placedAt(on, id2, "/v1/feed", "&tuning=off"), 60);
  assert.equal(await placedAt(on, id2), 85);
  const t = sessionEnv({ ...ON, RAISE_OWN_CARD: "off" });
  const tid = item(t, { ticker: "TST" }); grade(t, tid, 60); label(t, tid, "medium", ago(MIN), 85);
  const c = todayCard(await openToday(t), tid);
  assert.equal(c.section, "Borderline");
  assert.doesNotMatch(c.html, /raised by you/);
});

// Today and the feed agree on a card shown under another ticker's grade: the lift an owner-graded card keeps is the
// company lift of the shown grade's ticker (COALESCE(g.ticker, i.ticker)), not the item's own ticker.
test("Today: an owner-graded card shown under another ticker's grade keeps that ticker's company lift", async () => {
  const t = sessionEnv({ ...ON, RAISE_LIFT: "on" });
  // Five Medium raises on TS2 cards of syn_m: a company lift on TS2. The graded card is on another source (syn_n).
  for (let i = 0; i < 5; i++) { const r = item(t, { ticker: "TS2", source_key: "syn_m", seen: 3 * HOUR }); grade(t, r, 57); label(t, r, "medium", ago(2 * HOUR)); }
  const tid = item(t, { ticker: "TST", source_key: "syn_n" });
  const gid = Number(t.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, 'TS2', 'run-1', 'r-test', 'm', 66, 'borderline', 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(tid, ago(HOUR)).lastInsertRowid);
  t.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, tid);
  const before = todayCard(await openToday(t), tid);
  assert.equal(before.section, "Digest", "lifted to 70 by the TS2 company lift");
  // Owner 60 (label low) under the shown grade's ticker: it keeps its lifted 70, still in the Digest.
  t.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, 'low', 'TS2', ?, ?, 60)").run(tid, gid, ago(MIN));
  const after = todayCard(await openToday(t), tid);
  assert.equal(after.section, "Digest", "never lower than before the grade");
});

// T4: a card first seen before the range, owner-graded in it, sorts by the owner's grade.
test("Today: an owner-graded card from before the range sorts in the Digest by the owner's grade", async () => {
  const t = sessionEnv(ON);
  const eighty = item(t, { ticker: "TST" }); grade(t, eighty, 80);
  const old = item(t, { ticker: "TST", seen: 72 * HOUR, published: 74 * HOUR }); grade(t, old, 60);
  label(t, old, "medium", ago(MIN), 85);
  const main = await openToday(t);
  const a = todayCard(main, old), b = todayCard(main, eighty);
  assert.equal(a?.section, "Digest");
  assert.equal(b.section, "Digest");
  assert.match(a.html, /raised by you/);
  assert.ok(main.indexOf(`id="i${old}"`) < main.indexOf(`id="i${eighty}"`), "placed at 85, above the Claude 80 card");
});

// Fail-open: with the switch on, a failure of the owner_score read (0027 not applied, say) still answers Today.
test("Today: with OWNER_GRADES=on a failing owner_score read still answers the page with its sections", async () => {
  const t = sessionEnv(ON);
  const tid = item(t, { ticker: "TST" }); grade(t, tid, 80);
  const raised = item(t, { ticker: "TST" }); grade(t, raised, 60); label(t, raised, "medium", ago(MIN));
  const cookie = await sessionCookie(t, Date.now());
  const real = t.DB;
  const DB = Object.create(real);
  DB.prepare = (sql) => { if (/owner_score/.test(sql)) throw new Error("synthetic: no such column: owner_score"); return real.prepare(sql); };
  const env = { ...t, DB };
  const req = new Request(`${ORIGIN}/p/today`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: ["TST", "TS2"], muted: MUTED_SQL, feedback: () => null, now: () => Date.now() });
  assert.equal(res.status, 200);
  const main = /<main>.*<\/main>/s.exec(await res.text())[0];
  assert.equal(todayCard(main, tid).section, "Digest");
  // The label raise still applies (the range's own cards carry their labels).
  assert.equal(todayCard(main, raised).section, "Digest");
});

// D1's 100,000-byte statement limit: the lift's own bounds (LIFT_MAX_SCOPES scopes, keys of up to 120 characters)
// must not push the owner-grade For You statement into the plain fail-open pass, which would drop every raise.
test("For You: at the lift's largest bounds the owner-grade statement stays under D1's size limit and keeps every raise", async () => {
  const LIFT = { ...ON, RAISE_LIFT: "on" };
  const key = (n) => `syn_${String(n).padStart(3, "0")}_${"k".repeat(112)}`;
  assert.equal(key(1).length, 120);
  assert.match(key(1), lift.LIFT_KEY_RE);
  const env = sessionEnv(LIFT);
  const raised = [], auxRaised = [];
  for (let s = 0; s < lift.LIFT_MAX_SCOPES; s++) {
    for (let j = 0; j < 3; j++) {
      const id = card(env, 50, { ticker: CT2, source_key: key(s), seen: (3 + (s % 40)) * HOUR }); label(env, id, "medium", ago(2 * HOUR)); raised.push(id);
      const a = auxCard(env, 50, { source_key: key(s), entity_key: `syn_e${s}`, seen: (3 + (s % 40)) * HOUR }); auxLabel(env, a, "medium", ago(2 * HOUR)); auxRaised.push(a);
    }
  }
  const sizes = [];
  const real = env.DB;
  const DB = Object.create(real);
  DB.prepare = (sql) => { sizes.push(new TextEncoder().encode(sql).length); return real.prepare(sql); };
  const e = { ...env, DB };
  for (const [path, ids] of [["/v1/feed", raised], ["/v1/aux/feed", auxRaised]]) {
    const r = await call(e, "GET", `${path}?min_score=70&before_id=-999999&limit=200`);
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.equal(r.body.raise_on, true, `${path}: not the plain pass`);
    assert.equal(r.body.items.length, 200, `${path}: the raised cards stay in For You`);
    assert.ok(r.body.items.every((x) => ids.includes(Number(x.item_id))));
  }
  assert.ok(Math.max(...sizes) <= 100_000, `largest statement ${Math.max(...sizes)} bytes`);
});

// Over the owner statement's budget the feeds are built again without keep; an owner grade on a lifted card must
// still never drop it from For You on that path (its lifted score stays in the floor).
test("For You: over the statement budget, an owner grade on a lifted card keeps it on the page (both feeds)", async () => {
  const LIFT = { ...ON, RAISE_LIFT: "on" };
  const key = (n) => `syn_${String(n).padStart(3, "0")}_${"k".repeat(112)}`;
  const env = sessionEnv(LIFT);
  // Three Medium raises on every scope; the first source has five (on Claude 57, as W-F3-15), a lift of 5.
  for (let s = 0; s < lift.LIFT_MAX_SCOPES; s++) {
    for (let j = 0; j < (s === 0 ? 5 : 3); j++) {
      const sc = s === 0 ? 57 : 50;
      const id = card(env, sc, { ticker: CT2, source_key: key(s), seen: (3 + (s % 40)) * HOUR }); label(env, id, "medium", ago(2 * HOUR));
      const a = auxCard(env, sc, { source_key: key(s), entity_key: `syn_e${s}`, seen: (3 + (s % 40)) * HOUR }); auxLabel(env, a, "medium", ago(2 * HOUR));
    }
  }
  const id = card(env, 66, { ticker: CT, source_key: key(0) });
  const aid = auxCard(env, 66, { source_key: key(0), entity_key: "synthco" });
  const sizes = [];
  const real = env.DB;
  const DB = Object.create(real);
  DB.prepare = (sql) => { sizes.push(new TextEncoder().encode(sql).length); return real.prepare(sql); };
  const e = { ...env, DB };
  const page = async (path) => {
    const r = await call(e, "GET", `${path}?min_score=70&before_id=-999999&limit=200`);
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.equal(r.body.raise_on, true, `${path}: not the plain pass`);
    return r.body.items;
  };
  for (const [path, post, cid] of [["/v1/feed", "/v1/feedback", id], ["/v1/aux/feed", "/v1/aux/feedback", aid]]) {
    const before = (await page(path)).find((x) => Number(x.item_id) === cid);
    assert.ok(before && before.lifted > 0 && before.score + before.lifted >= 70, `${path}: lifted into For You before the grade`);
    for (const o of [60, 66, 68]) {
      assert.equal((await call(env, "POST", post, { item_id: cid, owner_score: o })).status, 200);
      const after = await page(path);
      assert.ok(after.some((x) => Number(x.item_id) === cid), `${path}: owner ${o} keeps the lifted card on the page`);
    }
  }
  assert.ok(Math.max(...sizes) <= 100_000, `largest statement ${Math.max(...sizes)} bytes`);
});

// Properties over random small fixtures (seeded), on the keep statement and on the statement built without keep:
//  (a) with OWNER_GRADES on, For You lists every card it lists with the switch off;
//  (b) with it on, owner grades of 30 or more given to unlabelled cards never take a card out of For You.
const { labelFor } = await imp("score-bands.js");
function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const auxMark = (env, a, lbl, owner) => {
  const gid = env.DB.db.prepare("SELECT grade_id FROM aux_items WHERE id = ?").get(a).grade_id;
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at, owner_score) VALUES (?, ?, ?, ?, ?)").run(a, gid, lbl, ago(MIN), owner);
};
// One random trial's cards on both feeds: scores, sources, tickers, legacy labels and owner grades.
// -> { cov, aux, open: { cov, aux } } (open: the cards left unlabelled)
function randomCards(env, rnd, sources) {
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const score = () => (rnd() < 0.1 ? null : rnd() < 0.1 ? 90 + Math.floor(rnd() * 6) : 30 + Math.floor(rnd() * 60));
  const mark = () => {
    const r = rnd();
    if (r < 0.4) return null;
    if (r < 0.6) return { label: pick(["medium", "too_low", "high", "low", "noise"]), owner: null };
    const o = 1 + Math.floor(rnd() * 100);
    return { label: labelFor(o), owner: o };
  };
  const cov = [], aux = [], open = { cov: [], aux: [] };
  // Sometimes a scope the owner raised three or more times, so a lift is in force.
  if (rnd() < 0.6) {
    const src = pick(sources);
    for (let k = 0, n = 3 + Math.floor(rnd() * 3); k < n; k++) {
      const c = card(env, 50 + Math.floor(rnd() * 8), { ticker: CT2, source_key: src, seen: 3 * HOUR }); label(env, c, "medium", ago(2 * HOUR)); cov.push(c);
      const a = auxCard(env, 50 + Math.floor(rnd() * 8), { source_key: src, entity_key: "syn_raised", seen: 3 * HOUR }); auxLabel(env, a, "medium", ago(2 * HOUR)); aux.push(a);
    }
  }
  for (let k = 0; k < 10; k++) {
    const s = score();
    const c = card(env, s, { ticker: pick([CT, CT2]), source_key: pick(sources), seen: (1 + Math.floor(rnd() * 5)) * HOUR });
    const m = mark();
    if (m && s != null) label(env, c, m.label, ago(MIN), m.owner); else open.cov.push(c);
    cov.push(c);
    const a = auxCard(env, s ?? 50, { source_key: pick(sources), entity_key: pick(["syn_raised", "synthco", "otherco"]), seen: (1 + Math.floor(rnd() * 5)) * HOUR });
    const am = mark();
    if (am) auxMark(env, a, am.label, am.owner); else open.aux.push(a);
    aux.push(a);
  }
  return { cov, aux, open };
}
// The trial's For You cards per feed and floor. With a cursor (extra), a card pinned on the first page counts too:
// the pages after a negative cursor leave out the pinned Leads, which the first page shows.
async function forYouSets(env, ids, extra) {
  const out = new Map();
  for (const [path, list] of [["/v1/feed", ids.cov], ["/v1/aux/feed", ids.aux]]) {
    for (const s of [40, 60, 66, 70, 75]) {
      const q = `${path}?min_score=${s}&limit=200${extra}`;
      const rows = await items(env, q);
      if (extra) rows.push(...(await items(env, `${path}?min_score=${s}&limit=200`)).filter((r) => r.pinned));
      out.set(q, new Set(rows.map((r) => Number(r.item_id)).filter((x) => list.includes(x))));
    }
  }
  return out;
}
const assertSuperset = (big, small, tag) => {
  for (const [q, b] of small) for (const x of b) assert.ok(big.get(q).has(x), `${tag} ${q}: card ${x} left For You`);
};
async function trial(env, rnd, sources, tag, extra = "") {
  const ids = randomCards(env, rnd, sources);
  const off = { ...env, OWNER_GRADES: undefined };
  // Past the lift's 60 s cache, so each read sees this trial's labels in both modes.
  mock.timers.tick(61_000);
  const on0 = await forYouSets(env, ids, extra);
  assertSuperset(on0, await forYouSets(off, ids, extra), `${tag} (a) on vs off`);
  // (b) Owner grades of 30-100 on some unlabelled cards.
  for (const c of ids.open.cov) if (rnd() < 0.6) { const o = 30 + Math.floor(rnd() * 71); label(env, c, labelFor(o), ago(MIN), o); }
  for (const a of ids.open.aux) if (rnd() < 0.6) { const o = 30 + Math.floor(rnd() * 71); auxMark(env, a, labelFor(o), o); }
  mock.timers.tick(61_000);
  const on1 = await forYouSets(env, ids, extra);
  assertSuperset(on1, on0, `${tag} (b) after the grades vs before`);
  assertSuperset(on1, await forYouSets(off, ids, extra), `${tag} (a) on vs off after the grades`);
}

test("property: owner grades only add to For You (on is a superset of off; grades never take a card out), over random small fixtures", async () => {
  for (let t = 0; t < 30; t++) {
    const rnd = seeded(1000 + t);
    const env = sessionEnv({ ...ON, ...(rnd() < 0.7 ? { RAISE_LIFT: "on" } : {}), ...(rnd() < 0.15 ? { RAISE_OWN_CARD: "off" } : {}) });
    await trial(env, rnd, ["syn_p1", "syn_p2", "syn_p3"], `trial ${t}`);
  }
});

test("property: the same on the statement built without keep (the lift's largest bounds)", async () => {
  const key = (n) => `syn_${String(n).padStart(3, "0")}_${"k".repeat(112)}`;
  const env = sessionEnv({ ...ON, RAISE_LIFT: "on" });
  for (let s = 0; s < lift.LIFT_MAX_SCOPES; s++) {
    for (let j = 0; j < (s < 3 ? 5 : 3); j++) {
      const sc = s < 3 ? 57 : 50;
      const id = card(env, sc, { ticker: CT2, source_key: key(s), seen: (3 + (s % 40)) * HOUR }); label(env, id, "medium", ago(2 * HOUR));
      const a = auxCard(env, sc, { source_key: key(s), entity_key: `syn_e${s}`, seen: (3 + (s % 40)) * HOUR }); auxLabel(env, a, "medium", ago(2 * HOUR));
    }
  }
  const texts = [];
  const real = env.DB;
  const DB = Object.create(real);
  DB.prepare = (sql) => { texts.push(sql); return real.prepare(sql); };
  // A negative cursor (the pinned Leads' rest) is the largest statement: over the budget, so built without keep.
  for (let t = 0; t < 8; t++) await trial({ ...env, DB }, seeded(5000 + t), [key(0), key(1), key(2), "syn_p1"], `large trial ${t}`, "&before_id=-999999");
  assert.ok(texts.some((s) => s.includes("THEN NULL ELSE lf.label END")), "the statement built without keep ran");
  assert.ok(Math.max(...texts.map((s) => new TextEncoder().encode(s).length)) <= 100_000);
});
