// Duplicates under their original (DUP_FOLD, worker/src/dup-fold.js; on unless "off"), seen through the views.
//   DF-3  superset: a full page walk of every feed query, fold on against off
//   DF-3b one request at limit 1, 40, 50 and 200: the base rows and the cursor are the off answer's
//   DF-3c a grade landing between the two feed reads; DF-3d more guard rows than the read's cap
//   DF-4  the fold: only duplicates that would show count; the newest five, and more
//   DF-5  every guard word shows on its own; valid originals (a Digest, a Lead, one waiting) carry their duplicates
//   DF-6  fail-open: the fold read, the guard-rows read and portal Today's read each fail alone
//   DF-6b the base statement fails with the fold on: the pass without the fold keeps raised cards
//   DF-7  portal Today: T1 unchanged; the fold blocks and the new section are the only additions
//   DF-8  the item record: dup_check, current, hidden_by and the sentence on the item page
//   DF-9  query plans; DF-10 every new statement under D1's limits
// Synthetic rows only (example.com, syn_* sources and run ids). The feeds read the bundled covered.json:
// two of its plain tickers are picked at run time; SYNQX is a ticker outside it. Fixed clock (mock.timers).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie } from "./helpers/portal.js";
import { D1_LIMITS } from "./helpers/d1-limits.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const DF = await import("../worker/src/dup-fold.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { universeSql } = await import("../worker/src/lib.js");
const todayMod = await import("../worker/src/portal-today.js");
const itemMod = await import("../worker/src/item-record.js");
const ledgerToday = await import("../worker/src/portal-today-ledger.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const [T, T2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const UNIVERSE = universeSql(COVERED.tickers);
// A fixed "now": a Wednesday, 12:00 ET (EDT); rows first seen up to 11 hours ago are in Today's range.
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const OFF = { DUP_FOLD: "off" };

async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const quiet = async (fn) => {
  const warn = mock.method(console, "warn", () => {});
  try { return await fn(warn); } finally { warn.mock.restore(); }
};

async function send(env, path, { role = "app", cookie } = {}) {
  const headers = cookie ? { cookie } : { authorization: `Bearer ${TOKENS[role === "admin" ? "ADMIN_TOKEN" : "APP_TOKEN"]}` };
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers }), env, { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  return { status: r.status, text };
}
async function getJson(env, path) {
  const r = await send(env, path);
  assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
  return JSON.parse(r.text);
}
// A D1 wrapper: records every prepared SQL text, and throws on the texts `fail` picks (a counter per call).
function wrap(d, fail = () => false) {
  const seen = [];
  return { seen, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), batch: (s) => d.batch(s),
    prepare(sql) { seen.push(sql); if (fail(sql)) throw new Error("synthetic D1 failure"); return d.prepare(sql); } };
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src", seen: ago(3 * HOUR), state: "pending", ...over };
  const published = "published" in over ? over.published : new Date(Date.parse(it.seen) - HOUR).toISOString();
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0)`)
    .run(10_000 + n, it.source_key, it.ticker, `https://example.com/syn/c/${n}`, `Synthetic card ${n}`, published, it.seen, it.seen, it.state).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function covGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_1", dup_of: null, ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.dup_of, ago(HOUR)).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_aux", seen: ago(3 * HOUR), state: "pending", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject) VALUES (?, ?, 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0)`)
    .run(it.rowid ?? 20_000 + n, it.source_key, `https://example.com/syn/a/${n}`, `Synthetic aux card ${n}`, ago(4 * HOUR), it.seen, it.seen, it.state).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE aux_items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function auxGrade(env, itemId, score, dupOf = null, runId = "syn_aux_1") {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, ?, 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?, ?)`)
    .run(itemId, runId, score, band, dupOf, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const skip = (env, table, id) => env.DB.db.prepare(`UPDATE ${table} SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?`).run(id);
const label = (env, id, lbl, gradeId) => env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, ?, ?, ?, ?)")
  .run(id, lbl, env.DB.rows("SELECT ticker FROM items WHERE id = ?", id)[0].ticker, gradeId ?? null, ago(MIN));

// One world for every test: originals and duplicates of every kind in both pipelines, plain cards for paging.
// c / a: item ids by name; g: grade ids; word: the guard word each duplicate shown on its own carries.
function seed(extra = {}) {
  seq = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)").run(ago(DAY));
  const c = {}, g = {}, a = {}, ag = {}, word = {}, auxWord = {};
  let t = 0;
  const at = () => ago(10 * HOUR - (++t) * 5 * MIN); // each new row first seen 5 minutes after the last
  const card = (k, score, over = {}) => { c[k] = cov(env, { seen: at(), ...over }); if (score !== undefined) g[k] = covGrade(env, c[k], { score }); return c[k]; };
  const dup = (k, of, over = {}, w = null) => { c[k] = cov(env, { seen: at(), ...over }); g[k] = covGrade(env, c[k], { score: null, dup_of: of }); if (w) word[k] = w; return c[k]; };
  for (let k = 0; k < 6; k++) card(`f${k}`, [55, 64, 71, 77, 83, 88][k]);
  card("o4", 72);
  dup("d4", String(c.o4));
  dup("d4m", String(c.o4), { source_key: "syn_muted" });
  dup("d4s", String(c.o4)); skip(env, "items", c.d4s);
  dup("d4h", String(c.o4), { held: true });
  dup("d4x", String(c.o4)); g.d4x_new = covGrade(env, c.d4x, { score: 61, run_id: "syn_run_2" });
  card("o7", 80);
  for (let k = 0; k < 7; k++) dup(`d7_${k}`, String(c.o7));
  card("oL", 93);
  dup("dL", String(c.oL));
  card("oU", 91, { published: null });
  dup("dU", String(c.oU));
  card("oW");
  dup("dW", String(c.oW));
  card("oR", 22);
  dup("dR", String(c.oR), {}, "target_reject");
  dup("dD", String(c.d4), {}, "target_duplicate");
  dup("dM", "999999", {}, "missing");
  dup("dX", "syn_x", {}, "bad_ref");
  dup("dZ", `0${c.o4}`, {}, "bad_ref");
  dup("dN", null, {}, "bad_ref");
  c.dS = cov(env, { seen: at() }); g.dS = covGrade(env, c.dS, { score: null, dup_of: String(c.dS) }); word.dS = "self";
  card("oS", 55); skip(env, "items", c.oS);
  dup("dHs", String(c.oS), {}, "target_hidden");
  card("oH", 66, { held: true });
  dup("dHh", String(c.oH), {}, "target_hidden");
  card("oM", 80, { source_key: "syn_muted" });
  dup("dHm", String(c.oM), {}, "target_hidden");
  card("oO", 70, { ticker: "SYNQX" });
  dup("dHo", String(c.oO), {}, "target_hidden");
  card("m62", 62); label(env, c.m62, "medium", g.m62);
  label(env, c.dM, "high", g.dM);
  card("o2", 74, { ticker: T2 });
  dup("d2", String(c.o2), { ticker: T2 });
  for (let k = 6; k < 10; k++) card(`f${k}`, [45, 58, 79, 86][k - 6]);
  card("w1"); card("w2");
  // Never on their own: an old duplicate grade of a missing original that a newer grade replaced (now scored; now a
  // duplicate of a card that carries it), and duplicates of a Reject original whose own row is skipped, held or muted.
  dup("xM", "999999"); g.xM_new = covGrade(env, c.xM, { score: 61, run_id: "syn_run_2" });
  dup("xF", "999999"); g.xF_new = covGrade(env, c.xF, { score: null, dup_of: String(c.oW), run_id: "syn_run_2" });
  dup("xRs", String(c.oR)); skip(env, "items", c.xRs);
  dup("xRh", String(c.oR), { held: true });
  dup("xRm", String(c.oR), { source_key: "syn_muted" });
  const acard = (k, score, over = {}) => { a[k] = aux(env, { seen: at(), ...over }); if (score !== undefined) ag[k] = auxGrade(env, a[k], score); return a[k]; };
  const adup = (k, of, over = {}, w = null) => { a[k] = aux(env, { seen: at(), ...over }); ag[k] = auxGrade(env, a[k], null, of); if (w) auxWord[k] = w; return a[k]; };
  for (let k = 0; k < 4; k++) acard(`f${k}`, [57, 73, 81, 66][k]);
  acard("o1", 78);
  adup("d1", a.o1);
  adup("d1m", a.o1, { source_key: "syn_muted" });
  adup("d1s", a.o1); skip(env, "aux_items", a.d1s);
  acard("o7", 82);
  for (let k = 0; k < 7; k++) adup(`d7_${k}`, a.o7);
  acard("oR", 25);
  adup("dR", a.oR, {}, "target_reject");
  adup("dD", a.d1, {}, "target_duplicate");
  adup("dM", 999999, {}, "missing");
  adup("dN", null, {}, "bad_ref");
  a.dS = aux(env, { seen: at() }); ag.dS = auxGrade(env, a.dS, null, a.dS); auxWord.dS = "self";
  acard("oH", 70, { held: true });
  adup("dH", a.oH, {}, "target_hidden");
  acard("oS", 60); skip(env, "aux_items", a.oS);
  adup("dHs", a.oS, {}, "target_hidden");
  acard("oM", 75, { source_key: "syn_muted" });
  adup("dHm", a.oM, {}, "target_hidden");
  for (let k = 4; k < 8; k++) acard(`f${k}`, [48, 71, 90, 52][k - 4]);
  acard("w1");
  // The same rows that never show on their own, in the aux pipeline (oV carries xF's newer grade).
  acard("oV", 68);
  adup("xM", 777777); ag.xM_new = auxGrade(env, a.xM, 61, null, "syn_aux_2");
  adup("xF", 777777); ag.xF_new = auxGrade(env, a.xF, null, a.oV, "syn_aux_2");
  adup("xRs", a.oR); skip(env, "aux_items", a.xRs);
  adup("xRh", a.oR, { held: true });
  adup("xRm", a.oR, { source_key: "syn_muted" });
  // Stored late: the newest ids, the oldest arrival order (nm_rowid below every other row), and between the two a
  // duplicate shown on its own above a base card by nm_rowid but below it by id.
  adup("dLate", 888888, { rowid: 19_995 }, "missing");
  acard("fLate", 64, { rowid: 19_990 });
  return { env, c, g, a, ag, word, auxWord };
}

const COV_QS = ["min_score=70", "min_score=60", "order=newest", "unlabeled=1&order=newest", "sort=to_label", "include_duplicates=1&order=newest",
  "include_duplicates=1&min_score=60", "", "pin_lead_hours=0&min_score=40", `ticker=${T}&order=newest`, `ticker=${T}&min_score=60`, `ticker=${T2}&order=newest`];
const AUX_QS = ["min_score=70", "min_score=60", "order=newest", "unlabeled=1&order=newest", "sort=to_label", "include_duplicates=1&order=newest", "",
  "entity=synthwing&order=newest"];
const QUERIES = [...COV_QS.map((q) => ["/v1/feed", q]), ...AUX_QS.map((q) => ["/v1/aux/feed", q])];
const url = (f, q, more) => `${f}?${[q, more].filter(Boolean).join("&")}`;
const strip = (r) => { const { dups, dup_check, ...rest } = r; return rest; };
const isSub = (sub, all) => { let j = 0; for (const x of all) if (j < sub.length && x === sub[j]) j++; return j === sub.length; };

async function walk(env, f, q, limit) {
  const rows = [];
  let before = null;
  for (let page = 0; page < 200; page++) {
    const b = await getJson(env, url(f, q, `limit=${limit}${before == null ? "" : `&before_id=${before}`}`));
    rows.push(...b.items);
    before = b.next_before_id;
    if (before == null) return rows;
  }
  throw new Error(`${f}?${q}: no end`);
}

test("DF-3: superset: a full page walk of every feed query with the fold on holds the off walk in order, each off card equal minus dups and dup_check, each guard row once", () => frozen(async () => {
  const w = seed();
  const off = { ...w.env, ...OFF };
  let guarded = 0;
  for (const [f, q] of QUERIES) {
    for (const limit of [3, 7]) {
      const on = await walk(w.env, f, q, limit), was = await walk(off, f, q, limit);
      const onIds = on.map((r) => r.item_id), offIds = was.map((r) => r.item_id);
      assert.ok(isSub(offIds, onIds), `${f}?${q} limit ${limit}: the off ids are an ordered subsequence`);
      assert.equal(new Set(onIds).size, onIds.length, `${f}?${q} limit ${limit}: each card once`);
      const byId = new Map(on.map((r) => [r.item_id, r]));
      for (const r of was) assert.deepEqual(strip(byId.get(r.item_id)), strip(r), `${f}?${q} card ${r.item_id}`);
      const extra = on.filter((r) => !offIds.includes(r.item_id));
      for (const r of extra) assert.ok(typeof r.dup_check === "string" && r.dup_check, `${f}?${q}: an added card is a duplicate shown on its own`);
      guarded += extra.length;
      if (q.includes("include_duplicates")) assert.deepEqual(onIds, offIds, `${f}?${q}: the same rows with include_duplicates=1`);
      // A ticker view shows a duplicate on its own only through the grade it shows for that ticker.
      const tk = /ticker=([A-Z]+)/.exec(q)?.[1];
      if (tk) for (const r of extra) assert.equal(r.grade_ticker, tk, `${f}?${q}: guard row ${r.item_id} is ${tk}'s`);
    }
  }
  // Latest walks every duplicate shown on its own, in both pipelines, whatever the page size.
  for (const limit of [1, 3, 200]) {
    const covAlone = (await walk(w.env, "/v1/feed", "order=newest", limit)).filter((r) => r.dup_check);
    assert.deepEqual(Object.fromEntries(covAlone.map((r) => [r.item_id, r.dup_check])), Object.fromEntries(Object.entries(w.word).map(([k, v]) => [w.c[k], v])), `limit ${limit}`);
    const auxAlone = (await walk(w.env, "/v1/aux/feed", "order=newest", limit)).filter((r) => r.dup_check);
    assert.deepEqual(Object.fromEntries(auxAlone.map((r) => [r.item_id, r.dup_check])), Object.fromEntries(Object.entries(w.auxWord).map(([k, v]) => [w.a[k], v])), `aux limit ${limit}`);
  }
  assert.ok(guarded > 50, `not vacuous (${guarded})`);
}));

test("DF-3b: one request, both feeds, every query at limit 1, 40, 50 and 200: the off ids are a subset; the base rows and next_before_id are the off answer's", () => frozen(async () => {
  const w = seed();
  const off = { ...w.env, ...OFF };
  for (const [f, q] of QUERIES) {
    for (const limit of [1, 40, 50, 200]) {
      const on = await getJson(w.env, url(f, q, `limit=${limit}`)), was = await getJson(off, url(f, q, `limit=${limit}`));
      const tag = `${f}?${q} limit ${limit}`;
      const onIds = new Set(on.items.map((r) => r.item_id));
      assert.equal(onIds.size, on.items.length, `${tag}: each card once`);
      for (const r of was.items) assert.ok(onIds.has(r.item_id), `${tag}: card ${r.item_id} kept`);
      const base = q.includes("include_duplicates") ? on.items : on.items.filter((r) => !r.dup_check);
      assert.deepEqual(base.map(strip), was.items.map(strip), `${tag}: the base rows`);
      assert.equal(on.next_before_id, was.next_before_id, `${tag}: the cursor`);
      assert.equal(on.raise_on, was.raise_on, tag);
      assert.ok(!("dups_cut" in on), tag);
    }
  }
}));

test("DF-3c: a grade committed between the base read and the guard-rows read: the card shows once, as the base read had it", () => frozen(async () => {
  const w = seed();
  // A card waiting at the top of Latest is graded a duplicate of a Reject card just before the guard-rows read runs.
  const race = (isGuard, write) => {
    let done = false;
    return { ...wrap(w.env.DB), prepare(sql) { if (!done && isGuard(sql)) { done = true; write(); } return w.env.DB.prepare(sql); } };
  };
  const x = cov(w.env, { seen: ago(MIN) });
  const covDb = race((s) => s.includes("FROM grades g INDEXED BY idx_grades_band_graded"), () => covGrade(w.env, x, { score: null, dup_of: String(w.c.oR) }));
  const on = await getJson({ ...w.env, DB: covDb }, "/v1/feed?order=newest&limit=40");
  assert.deepEqual(on.items.filter((r) => r.item_id === x).map((r) => [r.state, r.dup_check]), [["pending", undefined]]);
  assert.equal(new Set(on.items.map((r) => r.item_id)).size, on.items.length);
  // Once graded, the next request shows it on its own.
  assert.equal((await getJson(w.env, "/v1/feed?order=newest&limit=40")).items.find((r) => r.item_id === x).dup_check, "target_reject");
  const ax = aux(w.env, { seen: ago(MIN) });
  const auxDb = race((s) => s.includes("FROM aux_grades g CROSS JOIN aux_items i"), () => auxGrade(w.env, ax, null, w.a.oR));
  const auxOn = await getJson({ ...w.env, DB: auxDb }, "/v1/aux/feed?order=newest&limit=40");
  assert.deepEqual(auxOn.items.filter((r) => r.item_id === ax).map((r) => [r.state, r.dup_check]), [["pending", undefined]]);
  assert.equal(new Set(auxOn.items.map((r) => r.item_id)).size, auxOn.items.length);
}));

test("DF-3d: more duplicates shown on their own than the guard-rows read returns: the page says so (dups_alone_cut); none past the cap is shown twice", () => frozen(async () => {
  seq = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  const plain = Array.from({ length: 60 }, (_, k) => { const id = cov(env, { seen: ago(9 * HOUR - k * MIN) }); covGrade(env, id, { score: 50 }); return id; });
  const extra = DF.GUARD_ROWS_CAP + 5;
  const dups = Array.from({ length: extra }, (_, k) => { const id = cov(env, { seen: ago(8 * HOUR - k * MIN) }); covGrade(env, id, { score: null, dup_of: "999999" }); return id; });
  const first = await getJson(env, "/v1/feed?order=newest&limit=50");
  assert.equal(first.items.filter((r) => !r.dup_check).length, 50);
  assert.equal(first.items.filter((r) => r.dup_check).length, DF.GUARD_ROWS_CAP);
  assert.deepEqual(first.items.filter((r) => r.dup_check).map((r) => r.item_id), dups.slice(-DF.GUARD_ROWS_CAP).reverse(), "the newest, in order");
  assert.equal(first.dups_alone_cut, true);
  assert.equal(first.next_before_id, plain[10]);
  const second = await getJson(env, `/v1/feed?order=newest&limit=50&before_id=${first.next_before_id}`);
  assert.deepEqual(second.items.map((r) => r.item_id), plain.slice(0, 10).reverse());
  assert.ok(!("dups_alone_cut" in second));
  // Under the cap, or with the fold off: no key.
  assert.ok(!("dups_alone_cut" in (await getJson(env, "/v1/feed?order=newest&limit=50&before_id=" + dups[10]))));
  assert.ok(!("dups_alone_cut" in (await getJson({ ...env, ...OFF }, "/v1/feed?order=newest&limit=50"))));
  // The merge alone: a guard row already among the base rows is dropped; the cap is noted only when a row past it would be kept.
  const key = (r) => r.item_id;
  const base = [{ item_id: 9, pinned: 0 }, { item_id: 5, pinned: 0 }];
  assert.deepEqual(DF.mergeGuardRows(base, [{ item_id: 9, pinned: 0 }, { item_id: 7, pinned: 0 }], { full: true, key }),
    { items: [base[0], { item_id: 7, pinned: 0 }, base[1]], cut: false });
  const many = Array.from({ length: DF.GUARD_ROWS_CAP + 1 }, (_, k) => ({ item_id: 1000 - k, pinned: 0 }));
  assert.equal(DF.mergeGuardRows(base, many, { full: true, key }).cut, true);
  assert.equal(DF.mergeGuardRows(base, many, { full: true, key }).items.length, 2 + DF.GUARD_ROWS_CAP);
  assert.equal(DF.mergeGuardRows([{ item_id: 900, pinned: 0 }], many, { full: true, key }).cut, false, "the row past the cap sorts below the page");
  assert.equal(DF.mergeGuardRows([{ item_id: 900, pinned: 0 }], many, { full: false, key }).cut, true, "a short page keeps every row");
}));

test("DF-4: the fold: only a duplicate that would show counts (not muted, skipped, held or superseded); 7 duplicates give the newest 5 and more", () => frozen(async () => {
  const w = seed();
  const latest = await getJson(w.env, "/v1/feed?order=newest&limit=200");
  const card = (id) => latest.items.find((r) => r.item_id === id);
  const d4 = card(w.c.o4).dups;
  assert.deepEqual(d4, { n: 1, items: [{ item_id: w.c.d4, grade_id: w.g.d4, ticker: T, source_key: "syn_src", title: `Synthetic card ${w.c.d4}`,
    url: `https://example.com/syn/c/${w.c.d4}`, first_seen: d4.items[0].first_seen, alone: null }], more: false });
  const d7 = card(w.c.o7).dups;
  assert.equal(d7.n, 7);
  assert.equal(d7.more, true);
  assert.deepEqual(d7.items.map((x) => x.grade_id), [6, 5, 4, 3, 2].map((k) => w.g[`d7_${k}`]), "the newest five grades");
  assert.equal(card(w.c.f0).dups, undefined, "no key where nothing folds");
  // The duplicates of a Reject card fold under it where it shows, flagged as also on their own.
  assert.deepEqual(card(w.c.oR).dups.items.map((x) => [x.item_id, x.alone]), [[w.c.dR, "target_reject"]]);
  const auxLatest = await getJson(w.env, "/v1/aux/feed?order=newest&limit=200");
  const acard = (id) => auxLatest.items.find((r) => r.item_id === id);
  assert.deepEqual(acard(w.a.o1).dups.items.map((x) => [x.item_id, x.grade_id, x.entity]), [[w.a.d1, w.ag.d1, "Synthwing"]]);
  assert.equal(acard(w.a.o1).dups.n, 1);
  assert.deepEqual([acard(w.a.o7).dups.n, acard(w.a.o7).dups.items.length, acard(w.a.o7).dups.more], [7, 5, true]);
  // groupFolds and foldOf: the cap, a non-http url.
  const rows = Array.from({ length: DF.FOLD_CAP + 1 }, (_, k) => ({ of_id: "5", item_id: 10_000 + k, grade_id: k, ticker: "TST", url: k ? "https://example.com/x" : "javascript:x" }));
  const folds = DF.groupFolds(rows);
  assert.equal(folds.cut, true);
  const f = DF.foldOf(folds, 5);
  assert.deepEqual([f.n, f.items.length, f.more, f.items[0].url, f.items[1].url], [DF.FOLD_CAP, 5, true, null, "https://example.com/x"]);
  assert.equal(DF.foldOf(folds, 6), null);
  assert.equal(DF.foldOf(null, 5), null);
  // A duplicate that names itself never folds under itself (coverage of_id is text, aux an integer).
  assert.deepEqual(DF.foldOf(DF.groupFolds([{ of_id: "7", item_id: 7, grade_id: 2 }, { of_id: "7", item_id: 8, grade_id: 1 }]), 7).items.map((x) => x.item_id), [8]);
  assert.equal(DF.foldOf(DF.groupFolds([{ of_id: 7, item_id: 7, grade_id: 2 }]), 7, "aux"), null);
}));

test("DF-5: each guard word shows on its own, flagged; a Digest, a Lead and a waiting original carry their duplicates; a High-labelled duplicate of a missing item is in For You", () => frozen(async () => {
  const w = seed();
  const latest = await getJson(w.env, "/v1/feed?order=newest&limit=200");
  const by = new Map(latest.items.map((r) => [r.item_id, r]));
  for (const [k, word] of Object.entries(w.word)) {
    const r = by.get(w.c[k]);
    assert.ok(r, `${k} shows`);
    assert.equal(r.dup_check, word, k);
    assert.equal(r.band, "duplicate", k);
  }
  assert.deepEqual(new Set(Object.values(w.word)), new Set(["target_reject", "target_duplicate", "missing", "bad_ref", "self", "target_hidden"]));
  assert.equal(Object.values(w.word).filter((x) => x === "target_hidden").length, 4, "skipped, held, muted and no-longer-covered originals");
  for (const [o, d] of [["oU", "dU"], ["oL", "dL"], ["oW", "dW"], ["o4", "d4"], ["o2", "d2"]]) {
    assert.ok(!by.has(w.c[d]), `${d} is not a card of its own`);
    assert.ok(by.get(w.c[o]).dups.items.some((x) => x.item_id === w.c[d]), `${d} folds under ${o}`);
  }
  assert.equal(by.get(w.c.oU).band, "digest", "the undated Lead shows as a Digest");
  // A duplicate that names itself shows on its own and does not fold under itself.
  assert.equal(by.get(w.c.dS).dups, undefined, "self: no dups key");
  // Only the grade a view shows, on a row it shows: a superseded duplicate grade and the hidden duplicates of a Reject
  // original never show on their own (xM shows once, by its newer grade; xF folds under oW).
  for (const [f, rows, ids, words] of [["/v1/feed", latest.items, w.c, w.word], ["/v1/aux/feed", (await getJson(w.env, "/v1/aux/feed?order=newest&limit=200")).items, w.a, w.auxWord]]) {
    const n = (id) => rows.filter((r) => r.item_id === id).length;
    assert.deepEqual([n(ids.xM), rows.find((r) => r.item_id === ids.xM).band, rows.find((r) => r.item_id === ids.xM).dup_check], [1, "borderline", undefined], f);
    for (const k of ["xF", "xRs", "xRh", "xRm"]) assert.equal(n(ids[k]), 0, `${f}: ${k}`);
    assert.deepEqual(rows.filter((r) => r.dup_check).map((r) => r.item_id).sort((x, y) => x - y), Object.keys(words).map((k) => ids[k]).sort((x, y) => x - y), f);
    assert.equal(rows.find((r) => r.item_id === ids.dS).dups, undefined, `${f}: self`);
  }
  assert.ok(by.get(w.c.oW).dups.items.some((x) => x.item_id === w.c.xF), "xF's current grade folds under oW");
  // For You (the default, pinned Leads first): the Lead carries its duplicate; the owner's High shows a duplicate of a missing item.
  const fy = await getJson(w.env, "/v1/feed?min_score=70&limit=200");
  const fyBy = new Map(fy.items.map((r) => [r.item_id, r]));
  assert.ok(fyBy.get(w.c.oL).pinned === 1 && fyBy.get(w.c.oL).dups.n === 1);
  assert.equal(fyBy.get(w.c.dM)?.dup_check, "missing");
  assert.ok(!(await getJson({ ...w.env, ...OFF }, "/v1/feed?min_score=70&limit=200")).items.some((r) => r.item_id === w.c.dM), "hidden with the fold off");
  // The ticker view: T2's duplicate folds under T2's card.
  const t2 = await getJson(w.env, `/v1/feed?ticker=${T2}&order=newest`);
  assert.deepEqual(t2.items.find((r) => r.item_id === w.c.o2).dups.items.map((x) => [x.item_id, x.ticker]), [[w.c.d2, T2]]);
  const auxLatest = new Map((await getJson(w.env, "/v1/aux/feed?order=newest&limit=200")).items.map((r) => [r.item_id, r]));
  for (const [k, word] of Object.entries(w.auxWord)) assert.equal(auxLatest.get(w.a[k])?.dup_check, word, `aux ${k}`);
  // include_duplicates=1: every duplicate, a word only where it shows on its own.
  const inc = await getJson(w.env, "/v1/feed?include_duplicates=1&order=newest&limit=200");
  assert.equal(inc.items.find((r) => r.item_id === w.c.dR).dup_check, "target_reject");
  assert.ok(!("dup_check" in inc.items.find((r) => r.item_id === w.c.d4)));
  assert.ok(!("dup_check" in inc.items.find((r) => r.item_id === w.c.f0)));
  // A scored row in the duplicate band is outside the grade writers' contract: it keeps today's hide.
  const s = aux(w.env, { seen: ago(MIN) });
  w.env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'syn_aux_1', 'Synthwing', 81, 'duplicate', 'Synthetic', '[]', '["reason:duplicate"]', 0.7, 1, ?)`).run(s, ago(MIN));
  w.env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = (SELECT MAX(id) FROM aux_grades) WHERE id = ?").run(s);
  assert.ok(!(await getJson(w.env, "/v1/aux/feed?order=newest&limit=200")).items.some((r) => r.item_id === s));
}));

test("DF-6: fail-open: the fold read, the guard-rows read and the aux order read each failing alone leave a 200 with the base cards; portal Today's read failing gives the off page", () => frozen(() => quiet(async () => {
  const w = seed();
  const FOLD = (s) => s.startsWith("SELECT g.dup_of AS of_id");
  const GUARD = (s) => s.includes("AS dup_check") && s.includes("FROM grades g INDEXED BY") || s.includes("AS dup_check") && s.includes("FROM aux_grades g CROSS JOIN aux_items i");
  const ORDER = (s) => s.startsWith("SELECT a.id, COALESCE(a.order_rowid, a.nm_rowid) AS place FROM aux_items");
  for (const [f, q] of [["/v1/feed", "order=newest"], ["/v1/feed", "min_score=60"], ["/v1/aux/feed", "order=newest"]]) {
    const path = url(f, q, "limit=40");
    const on = await getJson(w.env, path), off = await getJson({ ...w.env, ...OFF }, path);
    const noFold = await getJson({ ...w.env, DB: wrap(w.env.DB, FOLD) }, path);
    assert.deepEqual(noFold, { ...on, items: on.items.map(({ dups, ...r }) => r) }, `${path}: the fold read fails`);
    const noGuard = await getJson({ ...w.env, DB: wrap(w.env.DB, GUARD) }, path);
    assert.deepEqual(noGuard.items.map(strip), off.items.map(strip), `${path}: the guard-rows read fails`);
    assert.equal(noGuard.next_before_id, off.next_before_id);
    const both = await getJson({ ...w.env, DB: wrap(w.env.DB, (s) => FOLD(s) || GUARD(s)) }, path);
    assert.deepEqual(both, off, `${path}: both fail: the off answer`);
    if (f === "/v1/aux/feed") assert.deepEqual(await getJson({ ...w.env, DB: wrap(w.env.DB, (s) => FOLD(s) || ORDER(s)) }, path), off, `${path}: the order read fails`);
  }
  // Portal Today: T6 fails in prepare or in its read: the page is the off page.
  const cookie = await sessionCookie(w.env, NOW);
  for (const path of ["/p/today", "/p/today?range=14d&rejects=1"]) {
    const off = await send({ ...w.env, ...OFF }, path, { cookie });
    const failing = await send({ ...w.env, DB: wrap(w.env.DB, (s) => s.startsWith("SELECT * FROM (SELECT 'fold' AS arm")) }, path, { cookie });
    assert.equal(failing.status, 200);
    assert.equal(mainOf(failing.text), mainOf(off.text), path);
  }
})));

test("DF-6b: the base statement fails with the fold on: the pass without the fold answers 200 and keeps a raised card; a second failure gives the plain pass", () => frozen(() => quiet(async () => {
  const w = seed();
  const BASE = (s) => s.startsWith("SELECT i.id AS item_id") && /LIMIT \?$/.test(s);
  let n = 0;
  const once = wrap(w.env.DB, (s) => BASE(s) && ++n === 1);
  const first = await getJson({ ...w.env, DB: once }, "/v1/feed?min_score=70&limit=200");
  const card = first.items.find((r) => r.item_id === w.c.m62);
  assert.ok(card, "the Medium-labelled 62 is still in For You at 70");
  assert.equal(card.raised, 1);
  assert.equal(first.raise_on, true);
  assert.ok(first.items.every((r) => !("dups" in r) && !("dup_check" in r)), "no fold in that pass");
  assert.deepEqual(first.items.map(strip), (await getJson({ ...w.env, ...OFF }, "/v1/feed?min_score=70&limit=200")).items.map(strip));
  assert.equal(once.seen.filter(BASE).length, 2, "the base, then the pass without the fold");
  let m = 0;
  const twice = wrap(w.env.DB, (s) => BASE(s) && ++m <= 2);
  const plain = await getJson({ ...w.env, DB: twice }, "/v1/feed?min_score=70&limit=200");
  assert.equal(plain.raise_on, false);
  assert.ok(!plain.items.some((r) => r.item_id === w.c.m62), "the plain pass is today's text");
  assert.equal(twice.seen.filter(BASE).length, 3);
  // The same in the aux feed; and every text failing still fails after at most three prepares.
  let k = 0;
  const AUX = (s) => s.startsWith("SELECT i.id AS item_id, COALESCE(g.entity") && /LIMIT \?$/.test(s);
  const auxOnce = await getJson({ ...w.env, DB: wrap(w.env.DB, (s) => AUX(s) && ++k === 1) }, "/v1/aux/feed?min_score=60&limit=200");
  assert.deepEqual(auxOnce.items.map(strip), (await getJson({ ...w.env, ...OFF }, "/v1/aux/feed?min_score=60&limit=200")).items.map(strip));
  for (const f of ["/v1/feed", "/v1/aux/feed"]) {
    const all = wrap(w.env.DB, () => true);
    await assert.rejects(worker.fetch(new Request(`https://zenith.example.com${f}?min_score=70`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }),
      { ...w.env, DB: all }), /synthetic D1 failure/);
    assert.ok(all.seen.length <= 3, `${f}: ${all.seen.length} prepares`);
  }
})));

const mainOf = (text) => /<main>.*<\/main>/s.exec(text)?.[0] ?? text;
const cardIds = (s) => [...String(s).matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
const sectionOf = (text, name) => mainOf(text).split("<h2>").slice(1).find((s) => s.startsWith(`${name}</h2>`)) ?? null;
const undo = (main) => main.replace(/<details class="dups">[\s\S]*?<\/details>/g, "").replace(/<h2>Duplicates shown on their own<\/h2>[\s\S]*?(?=<h2>)/, "");

test("DF-7: portal Today: T1's text is unchanged; the off cards in order; taking out the fold blocks and the new section gives the off page", () => frozen(async () => {
  const w = seed();
  const cookie = await sessionCookie(w.env, NOW);
  for (const path of ["/p/today", "/p/today?range=14d", "/p/today?rejects=1", "/p/today?range=7d&rejects=1"]) {
    const spyOn = wrap(w.env.DB), spyOff = wrap(w.env.DB);
    const on = await send({ ...w.env, DB: spyOn }, path, { cookie }), off = await send({ ...w.env, ...OFF, DB: spyOff }, path, { cookie });
    assert.equal(on.status, 200);
    assert.equal(spyOn.seen[0], spyOff.seen[0], `${path}: T1`);
    assert.equal(spyOn.seen.length, spyOff.seen.length + 1, `${path}: one more statement`);
    assert.ok(isSub(cardIds(mainOf(off.text)), cardIds(mainOf(on.text))), path);
    assert.equal(undo(mainOf(on.text)), mainOf(off.text), path);
    const alone = sectionOf(on.text, "Duplicates shown on their own");
    assert.deepEqual(new Set(cardIds(alone)), new Set(Object.keys(w.word).map((k) => w.c[k])), `${path}: every duplicate shown on its own`);
    assert.match(alone, /<span class="badge">duplicate of a card not shown<\/span>/);
    assert.match(alone, /shown on its own: its original is graded Reject/);
    const heads = mainOf(on.text).split("<h2>").slice(1).map((s) => s.slice(0, s.indexOf("</h2>")));
    assert.equal(heads.indexOf("Duplicates shown on their own"), heads.indexOf("Borderline") + 1, `${path}: after Borderline`);
    assert.equal(heads.indexOf("Waiting for a grade"), heads.indexOf("Borderline") + 2);
  }
  const page = await send(w.env, "/p/today", { cookie });
  const block = new RegExp(`<article class="card" id="i${w.c.o7}">[\\s\\S]*?</article>(<details class="dups">[\\s\\S]*?</details>)`).exec(mainOf(page.text))[1];
  assert.match(block, /<summary>7 duplicates of this card<\/summary>/);
  assert.equal((block.match(/<li>/g) || []).length, 5);
  assert.ok(block.includes(`2 more on <a href="/p/item?kind=coverage&amp;id=${w.c.o7}">this item's page</a>.`), block);
  assert.ok(block.includes(`<a href="/p/item?kind=coverage&amp;id=${w.c.d7_6}">Synthetic card ${w.c.d7_6}</a> · syn_src ·`), block);
  // The "Not shown here" line (LEDGER_TODAY=1) says where the duplicates are.
  const all = await send({ ...w.env, LEDGER_TODAY: "1" }, "/p/today", { cookie });
  assert.match(mainOf(all.text), /Not shown here: \d+ duplicates \(under their originals or shown on their own\)/);
  assert.doesNotMatch(mainOf((await send({ ...w.env, ...OFF, LEDGER_TODAY: "1" }, "/p/today", { cookie })).text), /under their originals/);
  assert.match(String(ledgerToday.notShownLine({ duplicate: 1, cards: 0 }, 0, null, { fold: true })), /1 duplicate \(under their originals or shown on their own\)/);
  assert.equal(String(ledgerToday.notShownLine({ duplicate: 2 }, 0, null)), String(ledgerToday.notShownLine({ duplicate: 2 }, 0, null, { fold: false })));
}));

test("DF-8: the item record: dup_check, current on graded duplicates, hidden_by, the item page's sentence; a failed read changes nothing else", () => frozen(async () => {
  const w = seed();
  const rec = async (env, kind, id) => getJson(env, `/v1/item?kind=${kind}&id=${id}`);
  const dR = await rec(w.env, "coverage", w.c.dR);
  assert.equal(dR.grades[0].dup_check, "target_reject");
  assert.ok(!dR.hidden_by.includes("duplicate"), "shown as its own card");
  const d4 = await rec(w.env, "coverage", w.c.d4);
  assert.equal(d4.grades[0].dup_check, null);
  assert.ok(d4.hidden_by.includes("duplicate"), "folded, not a card of its own");
  const d4x = await rec(w.env, "coverage", w.c.d4x);
  assert.deepEqual(d4x.grades.map((x) => [x.grade_id, x.dup_check]), [[w.g.d4x_new, null], [w.g.d4x, null]]);
  const o4 = await rec(w.env, "coverage", w.c.o4);
  assert.deepEqual(o4.history.graded_duplicates.map((x) => [x.item_id, x.current]),
    [[w.c.d4x, 0], [w.c.d4h, 1], [w.c.d4s, 1], [w.c.d4m, 1], [w.c.d4, 1]]);
  const offO4 = await rec({ ...w.env, ...OFF }, "coverage", w.c.o4);
  assert.deepEqual(offO4.history.graded_duplicates, o4.history.graded_duplicates.map(({ current, ...x }) => x));
  const adR = await rec(w.env, "aux", w.a.dR);
  assert.equal(adR.grades[0].dup_check, "target_reject");
  assert.ok(!adR.hidden_by.includes("duplicate"));
  // The guard text is the feeds' (item-record.js imports dupGuardSql).
  assert.ok(itemMod.dupCheckSql("coverage", { tickers: ["TST"], muted: MUTED_SQL }).includes(DF.dupGuardSql({ pipeline: "coverage", g: "g", d: "d", tickers: ["TST"], muted: MUTED_SQL })));
  // A failed read: every other key as with the fold off, dup_check and current null.
  for (const [kind, id] of [["coverage", w.c.dR], ["coverage", w.c.o4], ["aux", w.a.dR]]) {
    const failed = await rec({ ...w.env, DB: wrap(w.env.DB, (s) => s.includes("'check' AS part")) }, kind, id);
    const off = await rec({ ...w.env, ...OFF }, kind, id);
    assert.deepEqual(failed, { ...off, grades: off.grades.map((x) => ({ ...x, dup_check: null })),
      history: { ...off.history, graded_duplicates: off.history.graded_duplicates.map((x) => ({ ...x, current: null })) } }, `${kind} ${id}`);
  }
  // The item page: one sentence for a duplicate shown on its own; "no longer current" on a superseded graded duplicate.
  const cookie = await sessionCookie(w.env, NOW);
  const page = mainOf((await send(w.env, `/p/item?kind=coverage&id=${w.c.dR}`, { cookie })).text);
  assert.match(page, /<p class="meta">Shown as its own card, flagged: its original is graded Reject\.<\/p>/);
  assert.doesNotMatch(page, /This card is hidden from For You and Today/);
  const offPage = mainOf((await send({ ...w.env, ...OFF }, `/p/item?kind=coverage&id=${w.c.dR}`, { cookie })).text);
  assert.match(offPage, /This card is hidden from For You and Today \(duplicate\)/);
  const o4Page = mainOf((await send(w.env, `/p/item?kind=coverage&id=${w.c.o4}`, { cookie })).text);
  assert.ok(o4Page.includes(`Item ${w.c.d4x}</a> ${T}, grade ${w.g.d4x}, no longer current</li>`), o4Page);
  // The sentence is about the card: only on the item's current grade, and only when no view hides the item. A superseded
  // duplicate grade keeps its word in the record (xF), as does a skipped, held or muted duplicate.
  const xF = await rec(w.env, "coverage", w.c.xF);
  assert.deepEqual(xF.grades.map((x) => [x.grade_id, x.dup_check]), [[w.g.xF_new, null], [w.g.xF, "missing"]]);
  assert.deepEqual((await rec(w.env, "coverage", w.c.xRs)).hidden_by, ["skipped"]);
  for (const [kind, id] of [["coverage", w.c.xF], ["coverage", w.c.xM], ["coverage", w.c.xRs], ["coverage", w.c.xRh], ["coverage", w.c.xRm],
    ["aux", w.a.xF], ["aux", w.a.xRs]]) {
    const p = mainOf((await send(w.env, `/p/item?kind=${kind}&id=${id}`, { cookie })).text);
    assert.match(p, /duplicate of (item )?/, `${kind} ${id}`);
    assert.doesNotMatch(p, /Shown as its own card/, `${kind} ${id}`);
  }
  assert.match(mainOf((await send(w.env, `/p/item?kind=aux&id=${w.a.dR}`, { cookie })).text), /Shown as its own card, flagged: its original is graded Reject\./);
}));

// --- DF-9, DF-10 -----------------------------------------------------------------------------------
const plan = (db, sql, ...binds) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds).map((r) => r.detail).join("\n");

test("DF-9: plans: the coverage fold on idx_grades_dup_of, guard rows on idx_grades_band_graded, no scan of items or grades; the aux fold reads aux_grades then each item by its key", () => frozen(async () => {
  const w = seed();
  const db = w.env.DB.db;
  const NO_SCAN = /SCAN (i|g|d|t|tg|items|grades)\b/;
  const fold = plan(db, DF.foldSql({ pipeline: "coverage", universe: UNIVERSE, muted: MUTED_SQL }), "[\"1\",\"2\"]");
  assert.match(fold, /SEARCH g USING INDEX idx_grades_dup_of \(dup_of=\?\)/, fold);
  assert.match(fold, /SEARCH d USING INTEGER PRIMARY KEY/, fold);
  assert.doesNotMatch(fold, NO_SCAN, fold);
  const spy = wrap(w.env.DB);
  for (const q of ["order=newest", "min_score=70", `ticker=${T}&order=newest`, "order=newest&before_id=40"]) await getJson({ ...w.env, DB: spy }, `/v1/feed?${q}`);
  const guards = spy.seen.filter((s) => s.includes("FROM grades g INDEXED BY idx_grades_band_graded"));
  assert.equal(guards.length, 4);
  for (const s of guards) {
    const p = plan(db, s);
    assert.match(p, /SEARCH g USING INDEX idx_grades_band_graded \(band=\?\)/, p);
    assert.match(p, /SEARCH i USING INTEGER PRIMARY KEY/, p);
    assert.doesNotMatch(p, NO_SCAN, p);
  }
  // Aux: a CROSS JOIN, aux_grades first, then each item by its key; an aux_grades(dup_of) index plans when it exists.
  const auxFold = DF.foldSql({ pipeline: "aux", muted: MUTED_SQL });
  const before = plan(db, auxFold, "[1,2]");
  assert.match(before, /SCAN g\b/, before);
  assert.match(before, /SEARCH d USING INTEGER PRIMARY KEY/, before);
  assert.doesNotMatch(before, /SCAN d\b|aux_items_entity_live/, before);
  const aspy = wrap(w.env.DB);
  await getJson({ ...w.env, DB: aspy }, "/v1/aux/feed?order=newest");
  const auxGuard = plan(db, aspy.seen.find((s) => s.includes("FROM aux_grades g CROSS JOIN aux_items i")));
  assert.match(auxGuard, /SCAN g\b/);
  assert.match(auxGuard, /SEARCH i USING INTEGER PRIMARY KEY/);
  assert.match(plan(db, aspy.seen.find((s) => s.startsWith("SELECT a.id, COALESCE(a.order_rowid")), "[1]"), /SEARCH a USING INTEGER PRIMARY KEY/);
  const indexed = zenithDb();
  indexed.exec("CREATE INDEX IF NOT EXISTS aux_grades_dup_of ON aux_grades(dup_of) WHERE dup_of IS NOT NULL");
  assert.match(plan(indexed.db, auxFold, "[1,2]"), /SEARCH g USING INDEX aux_grades_dup_of \(dup_of=\?\)/);
  // Portal Today's T6: the fold arm on idx_grades_dup_of, the alone arm on idx_grades_band_graded; the item record's read by grade keys.
  const t6 = plan(db, todayMod.dupsSql(["TST"], MUTED_SQL), ago(DAY), ago(0), "[\"1\"]");
  assert.match(t6, /SEARCH g USING INDEX idx_grades_dup_of \(dup_of=\?\)/, t6);
  assert.match(t6, /SEARCH g USING INDEX idx_grades_band_graded \(band=\? AND graded_at>\?\)/, t6);
  assert.doesNotMatch(t6, NO_SCAN, t6);
  const r5b = plan(db, itemMod.dupCheckSql("coverage", { tickers: ["TST"], muted: MUTED_SQL }), 1, "u1", "[1]");
  assert.match(r5b, /SEARCH g USING INDEX idx_grades_item \(item_id=\?\)/, r5b);
  assert.doesNotMatch(r5b, NO_SCAN, r5b);
}));

test("DF-10: every new statement runs under D1's limits at its largest input (the D1 shim), and its JSON list stays far under 60,000 bytes", () => frozen(async () => {
  const w = seed();
  const ids = Array.from({ length: 450 }, (_, k) => 999_999_000_000 + k);
  const big = JSON.stringify(ids.map(String));
  assert.ok(Buffer.byteLength(big) < 10_000, `${Buffer.byteLength(big)} bytes`);
  const many = COVERED.tickers;
  const statements = [
    [DF.foldSql({ pipeline: "coverage", universe: universeSql(many), muted: MUTED_SQL }), [big]],
    [DF.foldSql({ pipeline: "aux", muted: MUTED_SQL }), [JSON.stringify(ids)]],
    [todayMod.dupsSql(many, MUTED_SQL), [ago(14 * DAY), ago(0), big]],
    [itemMod.dupCheckSql("coverage", { tickers: many, muted: MUTED_SQL }), [w.c.dR, "u1", JSON.stringify(ids.slice(0, 21))]],
    [itemMod.dupCheckSql("aux", { tickers: many, muted: MUTED_SQL }), [w.a.dR, "u1", JSON.stringify(ids.slice(0, 21))]],
    ["SELECT a.id, COALESCE(a.order_rowid, a.nm_rowid) AS place FROM aux_items a WHERE a.id IN (SELECT value FROM json_each(?1))", [JSON.stringify(ids)]],
  ];
  // The feeds' own new statements: every one prepared on the widest requests.
  const spy = wrap(w.env.DB);
  for (const p of [`/v1/feed?ticker=${T}&min_score=40&unlabeled=1&state=graded&before_id=-50&limit=200`, "/v1/feed?include_duplicates=1&min_score=10&limit=200",
    "/v1/aux/feed?entity=synthwing&min_score=10&unlabeled=1&before_id=-60&limit=200", "/v1/aux/feed?include_duplicates=1&order=newest&limit=200"]) {
    await getJson({ ...w.env, DB: spy }, p);
  }
  const fed = spy.seen.filter((s) => s.includes("dup_check") || s.includes("of_id") || s.includes("AS place FROM aux_items"));
  assert.ok(fed.length >= 6, `${fed.length} statements`);
  for (const [sql, binds] of statements) {
    assert.ok(Buffer.byteLength(sql) < D1_LIMITS.sqlLength / 4, `${Buffer.byteLength(sql)} bytes`);
    assert.ok(Array.isArray(w.env.DB.db.prepare(sql).all(...binds)));
  }
  for (const s of fed) assert.ok(Buffer.byteLength(s) < D1_LIMITS.sqlLength / 4, `${Buffer.byteLength(s)} bytes`);
}));

test("DF switch: DUP_FOLD reads off only for \"off\" (trimmed, any case); view-switches.js imports nothing and dup-fold.js lib.js only", async () => {
  const { dupFoldOn } = await import("../worker/src/view-switches.js");
  for (const v of [undefined, null, "", "on", "1", "true", "of", "offf"]) assert.equal(dupFoldOn({ DUP_FOLD: v }), true, String(v));
  for (const v of ["off", "OFF", " Off ", "off\n"]) assert.equal(dupFoldOn({ DUP_FOLD: v }), false, v);
  assert.equal(dupFoldOn(undefined), true);
  const { readFileSync } = await import("node:fs");
  const importsOf = (f) => [...readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)].map((m) => m[1]);
  assert.deepEqual(importsOf("view-switches.js"), []);
  assert.deepEqual(importsOf("dup-fold.js"), ["lib.js"]);
});
