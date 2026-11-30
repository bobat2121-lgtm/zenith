// Grade ledger lane C, GL-C3: GET /v1/near-miss, the near-miss shelf ("Just below your
// line"). NM-1 coverage filters, order, limit, more, clamps and 400s; NM-2 the aux band
// hides; NM-3 disjoint from For You (property); NM-4 a Raise moves the card from the
// shelf into For You; NM-5 the query plans; NM-6 the kill switch; NM-7 auth.
// Synthetic rows only (example.com, syn_* sources). The covered tickers the route's
// universe holds are picked from the bundled covered.json at run time and never written down.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const index = await import("../worker/src/index.js");
const worker = index.default;
const nm = await import("../worker/src/near-miss.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const [T, T2] = PLAIN;
const OUTSIDE = "TSTX";
assert.ok(T && T2 && !COVERED.tickers.includes(OUTSIDE));
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();

async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}
function spy(db) {
  const seen = [];
  return { seen, db: db.db, rows: (...a) => db.rows(...a), exec: (s) => db.exec(s), batch: (s) => db.batch(s), prepare(sql) { seen.push(sql); return db.prepare(sql); } };
}
const get = (env, path, role = "app") => frozen(() => request(worker, env, "GET", path, { role }));
const post = (env, path, body) => frozen(() => request(worker, env, "POST", path, { role: "app", body }));
const ids = (b) => b.items.map((r) => r.item_id);

let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_a", published: ago(3 * HOUR), nm_first_seen: ago(n * MIN), state: "pending", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, ?)`)
    .run(it.nm_rowid ?? n, it.source_key, it.ticker, `https://example.com/c/${n}`, `synthetic item ${n}`, it.published, it.nm_first_seen, it.nm_first_seen,
      it.role ?? null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function grade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 50, ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.score, band, ago(HOUR)).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const graded = (env, score, over = {}) => { const id = item(env, over); grade(env, id, { score }); return id; };
const skip = (env, id, reason = "synthetic") => env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = ? WHERE id = ?").run(reason, id);
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { source_key: "syn_a", nm_first_seen: ago(n * MIN), ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(it.nm_rowid ?? n, it.source_key, `https://example.com/a/${n}`, `synthetic aux item ${n}`, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE aux_items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function auxGrade(env, itemId, score, band = null) {
  const b = band ?? (score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', ?, ?, ?, 'synthetic aux why', '["TS2"]', '["reason:material"]', 0.8, 1, ?)`)
    .run(itemId, b === "covered" ? T : null, score, b, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const auxGraded = (env, score, over = {}, band = null) => { const id = aux(env, over); auxGrade(env, id, score, band); return id; };
const label = (env, itemId, lbl, ticker = T) => env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, ?, ?, ?)").run(itemId, lbl, ticker, ago(MIN));
const auxLabel = (env, itemId, lbl) => env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, created_at) VALUES (?, ?, ?)").run(itemId, lbl, ago(MIN));
const pref = (env, key, action) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, ?, ?)").run(key, action, ago(DAY));
const newEnv = (extra = {}) => { rowid = 0; return { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra }; };

function seedCoverage() {
  const env = newEnv();
  pref(env, "syn_m", "mute");
  const c = {};
  c.s45 = graded(env, 45);
  c.s60 = graded(env, 60);
  c.s69 = graded(env, 69);
  c.t2 = graded(env, 55, { ticker: T2 });
  c.otherTicker = graded(env, 50); grade(env, c.otherTicker, { ticker: T2, score: 75 }); label(env, c.otherTicker, "high", T2);
  c.s40old = graded(env, 40, { nm_first_seen: ago(13 * DAY) });
  // Left out: the score, a label on the shown grade, the window, the hides, a cross-ticker grade, no grade.
  const left = {};
  left.s70 = graded(env, 70);
  left.s39 = graded(env, 39);
  left.low = graded(env, 50); label(env, left.low, "low");
  left.medium = graded(env, 50); label(env, left.medium, "medium");
  left.old = graded(env, 50, { nm_first_seen: ago(15 * DAY) });
  left.muted = graded(env, 50, { source_key: "syn_m" });
  left.held = graded(env, 50, { held: true });
  left.skipped = graded(env, 50); skip(env, left.skipped);
  left.outside = graded(env, 50, { ticker: OUTSIDE });
  left.cross = graded(env, 80); grade(env, left.cross, { ticker: T2, score: 50 });
  left.ungraded = item(env);
  left.dup = item(env); grade(env, left.dup, { score: null });
  return { env, c, left };
}

test("NM-1: coverage: graded, unlabelled, 40-69, in the window, in the universe, unmuted, not held, not skipped, primary grades; newest first", async () => {
  const { env, c, left } = seedCoverage();
  const r = await get(env, "/v1/near-miss");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual({ ...r.body, items: undefined }, { kind: "coverage", days: 14, min_score: 40, max_score: 69, items: undefined, more: false });
  // Newest first sighting first (each row was first seen one minute before the one inserted ahead of it).
  assert.deepEqual(ids(r.body), [c.s45, c.s60, c.s69, c.t2, c.otherTicker, c.s40old]);
  for (const id of Object.values(left)) assert.ok(!ids(r.body).includes(id), `item ${id} is left out`);
  const row = r.body.items.find((x) => x.item_id === c.otherTicker);
  assert.equal(row.grade_ticker, T, "the primary grade, though another ticker's grade is labelled");
  assert.equal(row.score, 50);
  for (const k of ["item_id", "ticker", "source_key", "role", "title", "url", "published", "first_seen", "headline", "headline_tag", "grade_id",
    "grade_ticker", "score", "band", "event_type", "why", "confidence", "read_source", "event_date"]) assert.ok(k in row, k);
  assert.equal(row.band, "borderline");
});

test("NM-1: limit and more, max_score, days, tickers; clamps; a bad kind, ticker list or aux tickers is 400", async () => {
  const { env, c } = seedCoverage();
  const all = ids((await get(env, "/v1/near-miss")).body);
  assert.equal(all.length, 6);
  const two = (await get(env, "/v1/near-miss?limit=2")).body;
  assert.deepEqual([ids(two), two.more], [all.slice(0, 2), true]);
  const six = (await get(env, "/v1/near-miss?limit=6")).body;
  assert.deepEqual([ids(six), six.more], [all, false]);
  const m59 = (await get(env, "/v1/near-miss?max_score=59")).body;
  assert.equal(m59.max_score, 59);
  assert.deepEqual(ids(m59), all.filter((id) => ![c.s60, c.s69].includes(id)), "60-69 dropped");
  assert.deepEqual(ids((await get(env, "/v1/near-miss?days=1")).body), all.filter((id) => id !== c.s40old));
  assert.deepEqual(ids((await get(env, `/v1/near-miss?tickers=${T2}`)).body), [c.t2]);
  assert.deepEqual(ids((await get(env, `/v1/near-miss?tickers=${T2.toLowerCase()},${T}`)).body), all);
  // Clamps.
  for (const [q, key, v] of [["max_score=99", "max_score", 69], ["max_score=10", "max_score", 40], ["max_score=x", "max_score", 69],
    ["days=0", "days", 1], ["days=100", "days", 14], ["days=", "days", 14]]) {
    assert.equal((await get(env, `/v1/near-miss?${q}`)).body[key], v, q);
  }
  assert.deepEqual(ids((await get(env, "/v1/near-miss?max_score=10")).body), [c.s40old], "40 to 40");
  assert.equal((await get(env, "/v1/near-miss?limit=0")).body.items.length, 1);
  assert.equal((await get(env, "/v1/near-miss?limit=500")).body.items.length, 6);
  // 400s, with no database read.
  const tooMany = Array.from({ length: 31 }, (_, k) => `TS${String.fromCharCode(65 + (k % 26))}${k}`).join(",");
  for (const q of ["kind=news", "kind=AUX", "tickers=bad!", "tickers=1ABC", `tickers=${tooMany}`, `kind=aux&tickers=${T}`]) {
    const db = spy(env.DB);
    const r = await get({ ...env, DB: db }, `/v1/near-miss?${q}`);
    assert.equal(r.status, 400, q);
    assert.equal(typeof r.body.error, "string", q);
    assert.deepEqual(db.seen, [], q);
  }
  assert.equal((await get(env, "/v1/near-miss?kind=")).body.kind, "coverage", "an empty kind is the default");
});

test("NM-2: auxiliary: the duplicate, covered and rival-twin hides apply; a labelled, muted, held or skipped card is absent", async () => {
  const env = newEnv();
  pref(env, "syn_m", "mute");
  const inn = [auxGraded(env, 45), auxGraded(env, 66)];
  // A covered aux copy whose coverage twin was dropped by the key-account gate still shows (as in the feed).
  const dropped = item(env, { nm_rowid: 5001 }); skip(env, dropped, "rival_no_key_account");
  inn.push(auxGraded(env, 50, { nm_rowid: 5001 }, "covered"));
  const left = [];
  left.push(auxGraded(env, 50, {}, "duplicate"));
  left.push(auxGraded(env, 50, {}, "covered"));
  const twin = item(env, { nm_rowid: 5002, role: "rival" }); grade(env, twin, { score: 30 });
  left.push(auxGraded(env, 50, { nm_rowid: 5002 }));
  const lab = auxGraded(env, 55); auxLabel(env, lab, "low"); left.push(lab);
  left.push(auxGraded(env, 55, { source_key: "syn_m" }));
  left.push(auxGraded(env, 55, { held: true }));
  const sk = auxGraded(env, 55); env.DB.db.prepare("UPDATE aux_items SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?").run(sk); left.push(sk);
  left.push(auxGraded(env, 70), auxGraded(env, 39), auxGraded(env, 50, { nm_first_seen: ago(15 * DAY) }), aux(env));
  const r = await get(env, "/v1/near-miss?kind=aux");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.kind, "aux");
  assert.deepEqual(new Set(ids(r.body)), new Set(inn));
  for (const id of left) assert.ok(!ids(r.body).includes(id), `aux item ${id} is left out`);
  const row = r.body.items[0];
  for (const k of ["item_id", "entity", "entity_key", "status", "source_key", "title", "url", "published", "first_seen", "headline", "headline_tag",
    "grade_id", "score", "band", "event_type", "why", "reads_through", "confidence", "read_source", "event_date"]) assert.ok(k in row, k);
  assert.deepEqual(row.reads_through, ["TS2"]);
  assert.equal(row.entity, "Synthco");
});

// This file's own seeded PRNG (no shared helper).
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const LABELS = ["high", "medium", "low", "noise", "too_high", "too_low"];

test("NM-3: disjoint from For You: no id is both on /v1/near-miss?max_score=F-1 and in /v1/feed?min_score=F (F = 60, 70), both pipelines", async () => {
  let onShelf = 0, inForYou = 0;
  for (let s = 1; s <= 25; s++) {
    const rnd = mulberry32(s);
    const env = newEnv();
    pref(env, "syn_m", "mute");
    pref(env, "syn_d", "demote");
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    for (let k = 0; k < 40; k++) {
      const over = { source_key: pick(["syn_a", "syn_b", "syn_m", "syn_d"]), nm_first_seen: ago(Math.floor(rnd() * 20 * DAY)), held: rnd() < 0.05 };
      // Half the scores near the lines (35-75), so the shelf and For You both fill.
      const score = rnd() < 0.1 ? null : rnd() < 0.5 ? 35 + Math.floor(rnd() * 41) : Math.floor(rnd() * 101);
      const lbl = rnd() < 0.6 ? null : pick(LABELS);
      if (rnd() < 0.5) {
        const id = item(env, over);
        if (rnd() < 0.9) grade(env, id, { score });
        if (rnd() < 0.05) skip(env, id);
        if (lbl && !(lbl.startsWith("too_") && score == null)) label(env, id, lbl);
      } else {
        const id = aux(env, over);
        if (rnd() < 0.9) auxGrade(env, id, score);
        if (lbl) auxLabel(env, id, lbl);
      }
    }
    for (const F of [60, 70]) {
      for (const [kind, feed] of [["coverage", "/v1/feed"], ["aux", "/v1/aux/feed"]]) {
        const shelf = (await get(env, `/v1/near-miss?kind=${kind}&max_score=${F - 1}&limit=50`)).body;
        const fy = (await get(env, `${feed}?min_score=${F}&limit=200`)).body;
        assert.equal(fy.items.length < 200 && !shelf.more, true, `seed ${s}: one page each`);
        const inFy = new Set(ids(fy));
        for (const id of ids(shelf)) assert.ok(!inFy.has(id), `seed ${s} ${kind} F=${F}: item ${id} is on both`);
        onShelf += shelf.items.length;
        inForYou += fy.items.length;
      }
    }
  }
  assert.ok(onShelf > 150 && inForYou > 150, `cards across the seeds: ${onShelf} on the shelf, ${inForYou} in For You`);
});

test("NM-4: a Medium on a shelf card (the Raise) takes it off the shelf and into For You at 70 with raised = 1, both pipelines", async () => {
  const env = newEnv();
  const c = graded(env, 52);
  const a = auxGraded(env, 48);
  assert.ok(ids((await get(env, "/v1/near-miss")).body).includes(c));
  assert.ok(ids((await get(env, "/v1/near-miss?kind=aux")).body).includes(a));
  assert.ok(!ids((await get(env, "/v1/feed?min_score=70")).body).includes(c));
  const pc = await post(env, "/v1/feedback", { item_id: c, label: "medium", ticker: T });
  assert.equal(pc.status, 200, JSON.stringify(pc.body));
  const pa = await post(env, "/v1/aux/feedback", { item_id: a, label: "medium" });
  assert.equal(pa.status, 200, JSON.stringify(pa.body));
  assert.ok(!ids((await get(env, "/v1/near-miss")).body).includes(c), "off the shelf");
  assert.ok(!ids((await get(env, "/v1/near-miss?kind=aux")).body).includes(a), "off the aux shelf");
  for (const [path, id] of [["/v1/feed?min_score=70", c], ["/v1/aux/feed?min_score=70", a]]) {
    const row = (await get(env, path)).body.items.find((r) => r.item_id === id);
    assert.ok(row, `${path}: the raised card is in For You`);
    assert.deepEqual([row.raised, row.raised_in, row.label], [1, 1, "medium"]);
  }
});

test("NM-5: plans: N1 searches idx_items_seen with no temp B-tree, N2 aux_items_seen; no scan of items, grades or feedback", () => {
  const db = zenithDb().db;
  const plan = (sql, args) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join("\n");
  const args = [ago(14 * DAY), ago(0), 69, 13];
  for (const p of [plan(nm.nearMissSql(COVERED.tickers, MUTED_SQL), args), plan(nm.nearMissSql(COVERED.tickers, MUTED_SQL, { filter: true }), [...args, JSON.stringify([T])])]) {
    assert.match(p, /SEARCH i USING INDEX idx_items_seen \(nm_first_seen>\? AND nm_first_seen<\?\)/);
    assert.match(p, /SEARCH g USING INTEGER PRIMARY KEY/);
    assert.match(p, /SEARCH f USING COVERING INDEX idx_feedback_item/);
    assert.doesNotMatch(p, /USE TEMP B-TREE/);
    assert.doesNotMatch(p, /SCAN (i|g|f)\b|idx_items_ticker/);
  }
  const a = plan(nm.auxNearMissSql(MUTED_SQL), args);
  assert.match(a, /SEARCH i USING INDEX aux_items_seen/);
  assert.match(a, /SEARCH g USING INTEGER PRIMARY KEY/);
  assert.match(a, /SEARCH f USING COVERING INDEX aux_feedback_item/);
  assert.doesNotMatch(a, /USE TEMP B-TREE/);
  assert.doesNotMatch(a, /SCAN (i|g|f|c)\b/);
  // Every statement of this lane carries the marker.
  for (const sql of [nm.nearMissSql([T], MUTED_SQL), nm.auxNearMissSql(MUTED_SQL), nm.shelfSql([T], MUTED_SQL)]) assert.match(sql, /^SELECT \/\* gl-c \*\//);
});

test("NM-6: NEAR_MISS=off: an empty answer with off: true and no prepare call; any other value is on", async () => {
  const { env } = seedCoverage();
  for (const v of ["off", " OFF ", "Off"]) {
    for (const kind of ["coverage", "aux"]) {
      const db = spy(env.DB);
      const r = await get({ ...env, DB: db, NEAR_MISS: v }, `/v1/near-miss?kind=${kind}`);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { kind, days: 14, min_score: 40, max_score: 69, items: [], more: false, off: true });
      assert.deepEqual(db.seen, [], `${v} ${kind}: no D1 call`);
    }
  }
  for (const v of [undefined, "", "0", "on", "false"]) {
    const r = await get({ ...env, NEAR_MISS: v }, "/v1/near-miss");
    assert.equal(r.body.items.length, 6, String(v));
    assert.ok(!("off" in r.body));
  }
  assert.equal(nm.nearMissOn({}), true);
});

test("NM-7: auth: the route is in ALLOW for app and admin only; no token 401, grader 403, app and admin 200", async () => {
  assert.deepEqual(index.ALLOW["GET /v1/near-miss"], ["app", "admin"]);
  const { env } = seedCoverage();
  assert.equal((await get(env, "/v1/near-miss", "app")).status, 200);
  assert.equal((await get(env, "/v1/near-miss", "admin")).status, 200);
  assert.equal((await get(env, "/v1/near-miss", "grader")).status, 403);
  const none = await frozen(() => worker.fetch(new Request("https://zenith.test/v1/near-miss"), env));
  assert.equal(none.status, 401);
});
