// Grade ledger lane C, GL-C1: a raise moves its own card in /v1/feed and /v1/aux/feed.
// RC-10 pins "off" to the base commit: the SHA-256 of the SQL text each feed prepares
// under tuning=off, and of its response body (with the new raise_on, raised and
// raised_in keys deleted), were recorded on 23a777a before any lane C edit.
// Synthetic rows only (example.com, syn_* sources). The covered tickers are picked from
// the bundled covered.json at run time and written as TST / TS2 before hashing; the
// inlined universe list is written as (UNIVERSE).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { withOldAuxOrder } from "./helpers/aux-order.js";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { universeSql } = await import("../worker/src/lib.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const [T, T2] = PLAIN;
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const UNIVERSE = universeSql(COVERED.tickers);
const norm = (s) => s.split(UNIVERSE).join("(UNIVERSE)")
  .replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");

async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}

// A D1 wrapper that records every prepared statement's text.
function spy(db) {
  const seen = [];
  return { seen, db: db.db, rows: (...a) => db.rows(...a), exec: (s) => db.exec(s), batch: (s) => db.batch(s), prepare(sql) { seen.push(sql); return db.prepare(sql); } };
}
async function get(env, path, role = "app") {
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { headers: { authorization: `Bearer ${TOKENS[role === "app" ? "APP_TOKEN" : "ADMIN_TOKEN"]}` } }), env);
  return { status: r.status, text: await r.text() };
}

let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_a", published: ago(3 * HOUR), nm_first_seen: ago(n * MIN), state: "pending", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0)`)
    .run(n, it.source_key, it.ticker, `https://example.com/c/${n}`, `synthetic item ${n}`, it.published, it.nm_first_seen, it.nm_first_seen, it.state,
      it.state === "skipped" ? "synthetic" : null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function grade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 75, run_id: "run-1", ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, ago(HOUR)).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { source_key: "syn_a", entity_key: "synthco", entity_name: "Synthco", nm_first_seen: ago(n * MIN), state: "pending", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, ?, 0, 0)`)
    .run(n, it.source_key, it.entity_key, it.entity_name, `https://example.com/a/${n}`, `synthetic aux item ${n}`, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen,
      it.state, it.state === "skipped" ? "synthetic" : null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE aux_items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function auxGrade(env, itemId, over = {}) {
  const g = { score: 75, ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', ?, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`)
    .run(itemId, band === "covered" ? T : null, g.score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lbl, ticker = T) => env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, ?, ?, ?)").run(itemId, lbl, ticker, ago(MIN));
const auxLabel = (env, itemId, lbl) => env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, created_at) VALUES (?, ?, ?)").run(itemId, lbl, ago(MIN));
const pref = (env, key, action) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, ?, ?)").run(key, action, ago(DAY));

// Every case of the raise rule and the hides, both pipelines, on one database.
function seed() {
  rowid = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, DUP_FOLD: "off", LABEL_REMOVE: "off" }; // LABEL_REMOVE=off: the base's label reads; DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
  pref(env, "syn_m", "mute");
  pref(env, "syn_d", "demote");
  const c = {};
  for (const [k, score, lbl, over] of [["m40", 40, "medium"], ["tl55", 55, "too_low"], ["h85", 85, "high"], ["n95", 95, "noise"], ["l75", 75, "low"],
    ["th80", 80, "too_high"], ["m75", 75, "medium"], ["dm80", 80, "medium", { source_key: "syn_d" }], ["plain72", 72], ["plain30", 30],
    ["mute40", 40, "medium", { source_key: "syn_m" }], ["skip40", 40, "medium", { state: "skipped" }], ["dup", null, "medium"],
    ["old95", 95, null, { nm_first_seen: ago(20 * DAY) }]]) {
    c[k] = item(env, over);
    grade(env, c[k], { score });
    if (over?.state === "skipped") env.DB.db.prepare("UPDATE items SET state = 'skipped' WHERE id = ?").run(c[k]);
    if (lbl) label(env, c[k], lbl);
  }
  c.held = item(env, { held: true }); label(env, c.held, "medium");
  c.ungraded = item(env); label(env, c.ungraded, "medium");
  c.cross = item(env); grade(env, c.cross, { score: 50, run_id: "run-x" }); grade(env, c.cross, { ticker: T2, score: 45, run_id: "run-x" });
  label(env, c.cross, "medium", T2);
  const a = {};
  for (const [k, score, lbl, over] of [["m40", 40, "medium"], ["tl55", 55, "too_low"], ["h85", 85, "high"], ["n95", 95, "noise"], ["m75", 75, "medium"],
    ["dm80", 80, "medium", { source_key: "syn_d" }], ["plain72", 72], ["mute40", 40, "medium", { source_key: "syn_m" }], ["cov", null, "medium", { band: "covered" }],
    ["dup", null, "medium"]]) {
    a[k] = aux(env, over);
    auxGrade(env, a[k], { score, band: over?.band });
    if (lbl) auxLabel(env, a[k], lbl);
  }
  a.held = aux(env, { held: true }); auxLabel(env, a.held, "medium");
  a.ungraded = aux(env); auxLabel(env, a.ungraded, "medium");
  return { env, c, a };
}

const PARAMS = {
  coverage: ["/v1/feed?min_score=70&tuning=off", "/v1/feed?order=newest&tuning=off", "/v1/feed?sort=to_label&tuning=off", "/v1/feed?min_score=60&ticker=TICKER&tuning=off"],
  aux: ["/v1/aux/feed?min_score=70&tuning=off", "/v1/aux/feed?order=newest&tuning=off", "/v1/aux/feed?sort=to_label&tuning=off", "/v1/aux/feed?min_score=60&entity=Synthco&tuning=off"],
};
// The response without the keys this lane adds (raise_on at the top; raised, raised_in per item).
function offBody(text) {
  const b = JSON.parse(text);
  delete b.raise_on;
  for (const it of b.items || []) { delete it.raised; delete it.raised_in; }
  return JSON.stringify(b);
}
async function offDigests() {
  return frozen(async () => {
    const { env } = seed();
    const out = {};
    for (const paths of Object.values(PARAMS)) {
      for (const p0 of paths) {
        const p = p0.replace("TICKER", T);
        const db = spy(env.DB);
        const r = await get({ ...env, DB: db }, p);
        assert.equal(r.status, 200, `${p}: ${r.text}`);
        out[p0] = { sql: sha(norm(withOldAuxOrder(db.seen.join("\n;\n")))), body: sha(norm(offBody(r.text))), n: JSON.parse(r.text).items.length };
      }
    }
    return out;
  });
}

// Recorded on 23a777a (the lane's base commit), before any lane C edit.
const RC_10 = {
  "/v1/feed?min_score=70&tuning=off": { sql: "2920b7b55922bb476766e50b777baa476f971cae71b37bcb7ceb7a4adee2a96c",
    body: "43ca3d79ffc4b97a4246eac931816fe5552ec7bfbcef42d18e720df4713553db", n: 6 },
  "/v1/feed?order=newest&tuning=off": { sql: "59e7bebfe8d55a6b46fbb6ce642bfee9a4836ae6a4ae19801ed61c63ddc70eea",
    body: "4e38f9b2668b397b5b8e0289e385f9203c3a65e1a8b6fdf94621cab19ac0b8b3", n: 13 },
  "/v1/feed?sort=to_label&tuning=off": { sql: "08a7d8086ea68f801df83e0d12ed6c58e031f48a852c132136190750cb8cb465",
    body: "dceb0c95f6039cb3e490188d9655bce86b55b3049237d8d3c12bb2c4c03879f4", n: 3 },
  "/v1/feed?min_score=60&ticker=TICKER&tuning=off": { sql: "7d5d1087db94b8d6a3daf314ea4a308c0965b8a2c248627ca1f27b9c1dad3c4b",
    body: "25167ddc36c908b28340712fe4def5f89b33d435b9e3df01c0c53ce1cda869ed", n: 7 },
  "/v1/aux/feed?min_score=70&tuning=off": { sql: "1d8ad5eb039a9a36c6ed4f9447374fc551885386930d2610912405643e1cbb6f",
    body: "4c747f62ae5de68ebf5d56ff69f2bf4a1f62131bf9391a17934fdd4a54f8f805", n: 3 },
  "/v1/aux/feed?order=newest&tuning=off": { sql: "6685bafbeb15c812da39c66409e984209fd1261383d951d5ca0effd6354500b5",
    body: "c7cef186e955fc1cf2e5fe3720e604af0a60a4f49a03c5382eedd7204899feab", n: 8 },
  "/v1/aux/feed?sort=to_label&tuning=off": { sql: "26c4af25f62e5cda0a33a0c5998ec8ae4d7f889c0776ce8c0f7a8db74b80e145",
    body: "5ab6fe70e545370299e2e9a16500d78fd0d49d61097941ea9fcbd34a6d2e440a", n: 1 },
  "/v1/aux/feed?min_score=60&entity=Synthco&tuning=off": { sql: "0e7fe6bbf99e180a714579a6aa8c9ae23ec82c56c22ffe72f22075ccbe1cd30d",
    body: "2bed9df475b8a8695a450a7d9b522a55484650b467a137432c4a21abc05b070d", n: 4 },
};

test("RC-10: under tuning=off both feeds prepare today's SQL text and answer today's body (digests recorded on the base commit)", async () => {
  const got = await offDigests();
  if (process.env.RC_10_RECORD) console.log(JSON.stringify(got, null, 1));
  assert.deepEqual(Object.keys(got), Object.keys(RC_10));
  for (const [p, want] of Object.entries(RC_10)) assert.deepEqual(got[p], want, p);
});

// --- GL-C1 behaviour ------------------------------------------------------------------------
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, DUP_FOLD: "off", LABEL_REMOVE: "off", ...extra }); // LABEL_REMOVE=off: the base's label reads; DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
const appReq = (path) => new Request(`https://zenith.test${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } });
async function getJson(env, path, w = worker) {
  const r = await w.fetch(appReq(path), env);
  const text = await r.text();
  assert.equal(r.status, 200, `${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
async function post(env, path, body) {
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST",
    headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }), env);
  return { status: r.status, body: await r.json() };
}
const idsOf = (b) => b.items.map((i) => i.item_id);
const byId = (b, id) => b.items.find((i) => i.item_id === id);
const PIPES = {
  coverage: { feed: "/v1/feed", add: item, grade, label: (env, id, l) => post(env, "/v1/feedback", { item_id: id, label: l, ticker: T }),
    rawLabel: (env, id, l) => label(env, id, l) },
  aux: { feed: "/v1/aux/feed", add: aux, grade: auxGrade, label: (env, id, l) => post(env, "/v1/aux/feedback", { item_id: id, label: l }),
    rawLabel: (env, id, l) => auxLabel(env, id, l) },
};

for (const [kind, P] of Object.entries(PIPES)) {
  test(`RC-4 ${kind}: Medium on a 40 and Too low on a 55 enter For You at 70 and 60 (not at 80), unpinned, marked, with the grader's score and band`, () => frozen(async () => {
    rowid = 0;
    const env = newEnv();
    const top = P.add(env, { nm_first_seen: ago(30 * MIN) }); P.grade(env, top, { score: 85 });
    const m40 = P.add(env, { nm_first_seen: ago(20 * MIN) }); P.grade(env, m40, { score: 40 });
    const t55 = P.add(env, { nm_first_seen: ago(10 * MIN) }); P.grade(env, t55, { score: 55 });
    assert.equal((await P.label(env, m40, "medium")).status, 200);
    assert.equal((await P.label(env, t55, "too_low")).status, 200);
    const off = await getJson(env, `${P.feed}?min_score=70&tuning=off`);
    assert.deepEqual(idsOf(off), [top]);
    assert.equal(off.raise_on, false);
    assert.ok(off.items.every((i) => i.raised === 0 && i.raised_in === 0));
    const on = await getJson(env, `${P.feed}?min_score=70`);
    assert.equal(on.raise_on, true);
    assert.deepEqual(idsOf(on), [t55, m40, top], "newest first, among the other cards");
    for (const [id, score] of [[m40, 40], [t55, 55]]) {
      const r = byId(on, id);
      assert.deepEqual([r.raised, r.raised_in, r.pinned, r.owner_pick, r.score, r.band], [1, 1, 0, 0, score, "borderline"], `card ${id}`);
    }
    assert.deepEqual([byId(on, top).raised, byId(on, top).raised_in], [0, 0]);
    assert.deepEqual(idsOf(await getJson(env, `${P.feed}?min_score=80`)), [top], "rank 70 is under an 80 floor");
    assert.deepEqual(idsOf(await getJson(env, `${P.feed}?min_score=60`)), [t55, m40, top]);
    assert.deepEqual(idsOf(await getJson(env, `${P.feed}?min_score=60&tuning=off`)), [top]);
  }));

  test(`RC-5 ${kind}: an ungraded card labelled Medium is in For You at 70; Too low on an ungraded card is still refused`, () => frozen(async () => {
    rowid = 0;
    const env = newEnv();
    const u = P.add(env, { nm_first_seen: ago(10 * MIN) });
    const v = P.add(env, { nm_first_seen: ago(5 * MIN) });
    assert.equal((await P.label(env, u, "medium")).status, 200);
    assert.equal((await P.label(env, v, "too_low")).status, 400, "unchanged: Too low needs a scored grade");
    assert.deepEqual(idsOf(await getJson(env, `${P.feed}?min_score=70&tuning=off`)), []);
    const on = await getJson(env, `${P.feed}?min_score=70`);
    assert.deepEqual(idsOf(on), [u]);
    assert.deepEqual([byId(on, u).raised, byId(on, u).raised_in, byId(on, u).score], [1, 1, null]);
  }));

  test(`RC-6 ${kind}: High, Noise, Low and Too high place exactly as before (ids, order, pinned, owner_pick)`, () => frozen(async () => {
    rowid = 0;
    const env = newEnv();
    let k = 0;
    for (const score of [40, 75, 85, 95, null]) {
      for (const l of ["high", "noise", "low", "too_high", null]) {
        k++;
        const id = P.add(env, { nm_first_seen: ago((k % 2 ? 2 * HOUR : 5 * DAY) + k * MIN), published: k % 3 ? ago(6 * DAY) : null });
        if (score !== null) P.grade(env, id, { score });
        if (l) P.rawLabel(env, id, l);
      }
    }
    const shape = (b) => b.items.map((i) => [i.item_id, i.pinned, i.owner_pick, i.score, i.band]);
    for (const q of ["", "min_score=60", "min_score=70", "min_score=80", "min_score=90", "min_score=70&limit=4"]) {
      const off = await getJson(env, `${P.feed}?${q}&tuning=off`);
      const on = await getJson(env, `${P.feed}?${q}`);
      assert.deepEqual(shape(on), shape(off), q);
      assert.equal(on.next_before_id, off.next_before_id, q);
    }
  }));

  test(`RC-7 ${kind}: the usual hides win over a raise`, () => frozen(async () => {
    rowid = 0;
    const env = newEnv();
    pref(env, "syn_m", "mute");
    const muted = P.add(env, { source_key: "syn_m" }); P.grade(env, muted, { score: 40 });
    const dup = P.add(env); P.grade(env, dup, { score: null });
    const skipped = P.add(env, { state: "skipped" });
    const held = P.add(env, { held: true });
    const hidden = [muted, dup, skipped, held];
    if (kind === "coverage") {
      const dropped = item(env, { ticker: "TSTX" }); grade(env, dropped, { score: 40 }); label(env, dropped, "medium", "TSTX");
    } else {
      const cov = aux(env); auxGrade(env, cov, { score: null, band: "covered" });
      hidden.push(cov);
    }
    for (const id of hidden) P.rawLabel(env, id, "medium");
    for (const q of ["min_score=70", "min_score=60", ""]) assert.deepEqual(idsOf(await getJson(env, `${P.feed}?${q}`)), [], q);
  }));
}

test("RC-8: Latest and To label: the same item ids in the same order with and without tuning=off, both feeds", () => frozen(async () => {
  const { env } = seed();
  for (const f of ["/v1/feed", "/v1/aux/feed"]) {
    for (const q of ["order=newest", "sort=to_label", "order=newest&limit=3", "order=newest&min_score=60"]) {
      const on = await getJson(env, `${f}?${q}`);
      const off = await getJson(env, `${f}?${q}&tuning=off`);
      assert.deepEqual(idsOf(on), idsOf(off), `${f}?${q}`);
      assert.equal(on.next_before_id, off.next_before_id);
      assert.deepEqual([on.raise_on, off.raise_on], [true, false]);
    }
  }
}));

test("RC-9: RAISE_OWN_CARD=off prepares the tuning=off SQL text and answers the tuning=off body byte for byte", () => frozen(async () => {
  const { env } = seed();
  const paths = [...PARAMS.coverage, ...PARAMS.aux].map((p) => p.replace("&tuning=off", "").replace("TICKER", T))
    .concat(["/v1/feed", "/v1/feed?min_score=70&limit=2", "/v1/aux/feed?min_score=70&limit=2", "/v1/feed?min_score=90", "/v1/aux/feed?min_score=60"]);
  for (const p of paths) {
    const a = spy(env.DB), b = spy(env.DB);
    const killed = await get({ ...env, DB: a, RAISE_OWN_CARD: "off" }, p);
    const off = await get({ ...env, DB: b }, `${p}${p.includes("?") ? "&" : "?"}tuning=off`);
    assert.equal(killed.status, 200, p);
    assert.deepEqual(a.seen, b.seen, p);
    assert.equal(killed.text, off.text, p);
    assert.equal(JSON.parse(killed.text).raise_on, false, p);
  }
}));

test("RC-FO: a failing tuned statement falls back to today's text (200, tuning=off ids, raise_on false, one warning); no loop, no retry when off", () => frozen(async () => {
  const { loadWorker } = await import("./helpers/worker.js");
  const fresh = await loadWorker();
  const { env } = seed();
  const TUNED = "IN ('medium','too_low')";
  const throwing = (pred) => {
    const calls = [];
    return { calls, db: env.DB.db, batch: (s) => env.DB.batch(s), exec: (s) => env.DB.exec(s),
      prepare(sql) { calls.push(sql); if (pred(sql)) throw new Error("synthetic D1 failure"); return env.DB.prepare(sql); } };
  };
  const warn = mock.method(console, "warn", () => {});
  const error = mock.method(console, "error", () => {});
  try {
    for (const f of ["/v1/feed", "/v1/aux/feed"]) {
      const off = await getJson(env, `${f}?min_score=70&tuning=off`, fresh);
      assert.ok(off.items.length > 0);
      for (let n = 0; n < 2; n++) {
        const db = throwing((sql) => sql.includes(TUNED));
        const b = await getJson({ ...env, DB: db }, `${f}?min_score=70`, fresh);
        assert.deepEqual(idsOf(b), idsOf(off), f);
        assert.equal(b.raise_on, false);
        assert.ok(b.items.every((i) => i.raised === 0 && i.raised_in === 0));
        assert.equal(db.calls.length, 2, "the tuned statement, then today's");
        assert.ok(db.calls[0].includes(TUNED) && !db.calls[1].includes(TUNED));
      }
      // Every feed text throws: the same failure as before this PR, after at most two prepares.
      const all = throwing(() => true);
      await assert.rejects(fresh.fetch(appReq(`${f}?min_score=70`), { ...env, DB: all }), /synthetic D1 failure/);
      assert.ok(all.calls.length <= 2, `${all.calls.length} prepares`);
      // tuning=off: nothing is caught, no retry.
      const plain = throwing(() => true);
      await assert.rejects(fresh.fetch(appReq(`${f}?min_score=70&tuning=off`), { ...env, DB: plain }), /synthetic D1 failure/);
      assert.equal(plain.calls.length, 1);
    }
    assert.equal(warn.mock.callCount(), 2, "one warning per feed, once per isolate");
    assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]), ["raise: feed fell back", "raise: aux feed fell back"]);
    assert.equal(error.mock.callCount(), 0);
  } finally {
    warn.mock.restore();
    error.mock.restore();
  }
}));

// --- RC-P1: the superset property --------------------------------------------------------------
// This file's own seeded PRNG (no shared helper).
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const LABELS6 = ["high", "medium", "low", "noise", "too_high", "too_low"];
const SOURCES = ["syn_a", "syn_b", "syn_m", "syn_d"]; // syn_m muted, syn_d demoted
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");

// A random world: 40 coverage and 40 aux cards, with the rows the feeds read and a JS model of each.
function world(seedN) {
  const rnd = mulberry32(seedN);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const env = newEnv();
  pref(env, "syn_m", "mute");
  pref(env, "syn_d", "demote");
  const cov = [], ax = [];
  let fid = 0;
  const randScore = () => (rnd() < 0.1 ? null : Math.floor(rnd() * 101));
  const randLabels = (tk) => Array.from({ length: Math.floor(rnd() * 4) }, () => ({ label: pick(LABELS6), ticker: tk, id: ++fid }));
  for (let k = 0; k < 40; k++) {
    const r = rnd();
    const ticker = r < 0.1 ? "TSTX" : r < 0.25 ? T2 : T;
    const state = pick(["graded", "graded", "pending", "claimed", "skipped"]);
    const seen = ago(Math.floor(rnd() * 20 * DAY));
    const c = { ticker, state, source: pick(SOURCES), seen, published: rnd() < 0.2 ? null : seen, held: state === "pending" && rnd() < 0.15, grades: [], labels: [] };
    c.id = item(env, { ticker, source_key: c.source, nm_first_seen: seen, published: c.published, state: state === "skipped" ? "pending" : state, held: c.held });
    if (state === "graded" || (state === "skipped" && rnd() < 0.5)) {
      const score = randScore();
      const run = `run-${k}`;
      c.grades.push({ id: grade(env, c.id, { score, run_id: run }), ticker, score, band: bandOf(score), run, primary: true });
      // Cross-ticker grades: a T grade on a T2 card from the same pass (shown under T) or a later one (retracted).
      if (ticker === T2 && rnd() < 0.6) {
        const s2 = randScore();
        const same = rnd() < 0.7;
        c.grades.push({ id: grade(env, c.id, { ticker: T, score: s2, run_id: same ? run : `run-${k}-later` }), ticker: T, score: s2, band: bandOf(s2), run: same ? run : `run-${k}-later` });
      }
    }
    if (state === "skipped") env.DB.db.prepare("UPDATE items SET state = 'skipped' WHERE id = ?").run(c.id);
    c.labels = randLabels(ticker);
    if (c.grades.some((g) => g.ticker === T && !g.primary)) c.labels.push(...randLabels(T));
    c.labels.sort(() => rnd() - 0.5);
    for (const l of c.labels) { l.id = ++fid; label(env, c.id, l.label, l.ticker); }
    cov.push(c);
  }
  for (let k = 0; k < 40; k++) {
    const state = pick(["graded", "graded", "pending", "claimed", "skipped"]);
    const seen = ago(Math.floor(rnd() * 20 * DAY));
    const c = { state, source: pick(SOURCES), seen, held: state === "pending" && rnd() < 0.15, grade: null, labels: [] };
    c.id = aux(env, { source_key: c.source, nm_first_seen: seen, state: state === "skipped" ? "pending" : state, held: c.held });
    if (state === "graded" || (state === "skipped" && rnd() < 0.5)) {
      const score = rnd() < 0.08 ? null : randScore();
      const band = score == null ? (rnd() < 0.5 ? "covered" : "duplicate") : bandOf(score);
      auxGrade(env, c.id, { score, band });
      c.grade = { score, band };
    }
    if (state === "skipped") env.DB.db.prepare("UPDATE aux_items SET state = 'skipped' WHERE id = ?").run(c.id);
    c.labels = Array.from({ length: Math.floor(rnd() * 4) }, () => pick(LABELS6));
    for (const l of c.labels) auxLabel(env, c.id, l);
    ax.push(c);
  }
  return { env, cov, ax };
}

const UNIV = new Set(COVERED.tickers);
const TO_LABEL_FROM = () => new Date(Date.now() - 14 * DAY).toISOString();
// The model: { visible (today's rule), extra (the raise adds it), score, band } for a card in one request.
function covModel(c, { order, floor, ticker }) {
  const primary = c.grades.find((g) => g.primary) || null;
  let g = primary;
  if (ticker) {
    const cands = c.grades.filter((x) => x.ticker === ticker && (x.ticker === c.ticker || (primary && x.run === primary.run)));
    g = cands.length ? cands.reduce((a, b) => (a.id > b.id ? a : b)) : null;
    if (!(c.ticker === ticker || g)) return { visible: false, extra: false };
  }
  const shown = g ? g.ticker : c.ticker;
  const mine = c.labels.filter((l) => l.ticker === shown);
  const latest = mine.length ? mine.reduce((a, b) => (a.id > b.id ? a : b)).label : null;
  const forYou = order === "default";
  const score = g ? g.score : null;
  const fy = score == null ? null : score - (forYou && c.source === "syn_d" ? 15 : 0);
  const hides = UNIV.has(shown) && c.source !== "syn_m" && !(g && g.band === "duplicate") && c.state !== "skipped" && !c.held
    && (order !== "to_label" || (!mine.length && c.state === "graded" && score != null && c.seen >= TO_LABEL_FROM()));
  let passes = true;
  if (floor != null) passes = forYou ? latest === "high" || (fy != null && fy >= floor && latest !== "noise") : score != null && score >= floor;
  const raise = forYou && floor != null && floor <= 70 && (latest === "medium" || latest === "too_low") && (fy == null || fy < floor);
  const band = g ? (g.band === "lead" && c.published == null ? "digest" : g.band) : null;
  return { visible: hides && passes, extra: hides && !passes && raise, score, band, latest };
}
function auxModel(c, { order, floor }) {
  const latest = c.labels.length ? c.labels[c.labels.length - 1] : null;
  const forYou = order === "default";
  const score = c.grade ? c.grade.score : null;
  const fy = score == null ? null : score - (forYou && c.source === "syn_d" ? 15 : 0);
  const hides = c.source !== "syn_m" && !(c.grade && (c.grade.band === "duplicate" || c.grade.band === "covered")) && c.state !== "skipped" && !c.held
    && (order !== "to_label" || (!c.labels.length && c.state === "graded" && score != null && c.seen >= TO_LABEL_FROM()));
  let passes = true;
  if (floor != null) passes = forYou ? latest === "high" || (fy != null && fy >= floor && latest !== "noise") : score != null && score >= floor;
  const raise = forYou && floor != null && floor <= 70 && (latest === "medium" || latest === "too_low") && (fy == null || fy < floor);
  const band = c.grade ? c.grade.band : null;
  return { visible: hides && passes, extra: hides && !passes && raise, score, band, latest };
}

// Every page of one feed request at limit=7 (To label has no paging: one page of 200).
async function walk(env, path) {
  if (path.includes("sort=to_label")) return (await getJson(env, `${path}&limit=200`)).items;
  const out = [];
  let before = null;
  for (let n = 0; n < 60; n++) {
    const b = await getJson(env, `${path}&limit=7${before === null ? "" : `&before_id=${before}`}`);
    out.push(...b.items);
    if (b.next_before_id === null) return out;
    before = b.next_before_id;
  }
  throw new Error(`${path}: paging did not end`);
}

const tally = { extra: 0, offCards: 0, crossShown: 0 };
async function checkFeed(env, cards, model, base, label) {
  for (const floor of [null, 60, 70, 80, 90]) {
    for (const order of ["default", "newest", "to_label"]) {
      const q = [order === "newest" ? "order=newest" : order === "to_label" ? "sort=to_label" : "", floor === null ? "" : `min_score=${floor}`].filter(Boolean).join("&");
      const path = `${base}${base.includes("?") ? "&" : "?"}${q}`;
      const what = `${label} ${path}`;
      const off = await walk(env, `${path}${q || base.includes("?") ? "&" : ""}tuning=off`);
      const on = await walk(env, path);
      const offIds = off.map((r) => r.item_id), onIds = on.map((r) => r.item_id);
      assert.equal(new Set(offIds).size, offIds.length, `${what}: (e) an id twice (off)`);
      assert.equal(new Set(onIds).size, onIds.length, `${what}: (e) an id twice`);
      const m = new Map(cards.map((c) => [c.id, model(c, { order, floor })]));
      const want = cards.filter((c) => m.get(c.id).visible).map((c) => c.id).sort((a, b) => a - b);
      assert.deepEqual([...offIds].sort((a, b) => a - b), want, `${what}: (a) tuning=off is today's rule`);
      const offSet = new Set(offIds);
      assert.ok(offIds.every((id) => onIds.includes(id)), `${what}: (b) superset`);
      const extra = onIds.filter((id) => !offSet.has(id));
      const wantExtra = cards.filter((c) => m.get(c.id).extra).map((c) => c.id).sort((a, b) => a - b);
      assert.deepEqual([...extra].sort((a, b) => a - b), wantExtra, `${what}: (c) the extra cards are the raises`);
      tally.extra += extra.length;
      tally.offCards += offIds.length;
      if (base.includes("ticker=")) tally.crossShown += on.filter((r) => r.ticker !== r.grade_ticker && r.grade_ticker).length;
      assert.deepEqual(onIds.filter((id) => offSet.has(id)), offIds, `${what}: (d) the same order once the raises are removed`);
      for (const r of on) {
        const x = m.get(r.item_id);
        assert.deepEqual([r.score, r.band], [x.score, x.band], `${what}: (f) card ${r.item_id} keeps the stored grade`);
        if (x.latest === "medium" || x.latest === "too_low") assert.equal(r.raised_in, extra.includes(r.item_id) ? 1 : 0, `${what}: raised_in ${r.item_id}`);
      }
    }
  }
}

test("RC-P1: superset property, both feeds and the per-ticker feed: 60 seeds x 40 cards, every floor and order, every page", { timeout: 600_000 }, () => frozen(async () => {
  for (let s = 1; s <= 60; s++) {
    rowid = 0;
    const { env, cov, ax } = world(s);
    await checkFeed(env, cov, covModel, "/v1/feed", `seed ${s}`);
    await checkFeed(env, ax, auxModel, "/v1/aux/feed", `seed ${s}`);
    // The per-ticker feed (the SHOWN_GRADE join): labels belong to the grade shown under T.
    await checkFeed(env, cov, (c, o) => covModel(c, { ...o, ticker: T }), `/v1/feed?ticker=${T}`, `seed ${s}`);
  }
  // Not vacuous: raises entered, cards were shown, and cross-ticker grades were shown under T.
  assert.ok(tally.extra > 100 && tally.offCards > 1000 && tally.crossShown > 20, JSON.stringify(tally));
}));
