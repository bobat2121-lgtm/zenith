// Grade ledger (GL-B3): the archive, worker/src/archive.js and GET /v1/archive.
// AR-1 everything is reachable (both pipelines), AR-2 each filter against a brute-force filter in
// code, AR-3 the scan cap and partial pages, AR-4 the plans of the real strings, AR-5 statements per
// page, AR-6 ET days, AR-7 bad parameters, AR-8 auth, AR-9 the archive hides nothing, AR-10 the
// universe, AR-11 read-only, AR-12 a long why, AR-13 a thrown read, AR-14 the cursor under inserts,
// AR-15 every archived grade is on its item's page, AR-16 never a short walk; plus a source check
// that index.js calls archiveRoute only inside its own case. Synthetic rows only (TST, TS2, TSTX,
// example.com, syn_*). Grades are inserted, never updated (the seal); a covered ticker, where the
// Worker's bundled list matters, is picked from covered.json at run time and never written down.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { D1 } from "./helpers/d1.js";
import { loadWorkerModule, TOKENS, spyDb } from "./helpers/portal.js";
import { loadArchivePage, parseArchiveQuery, scanSql, hydrateSql, ARCHIVE, ARCHIVE_ERRORS } from "../worker/src/archive.js";
import { etParts } from "../worker/src/et.js";

const SRC = new URL("../worker/src/", import.meta.url);
const COV = JSON.parse(readFileSync(new URL("covered.json", SRC), "utf8"));
const COVERED_T = COV.tickers.find((t) => /^[A-Z]{3,5}$/.test(t));
const { worker, imp } = await loadWorkerModule();
const { MUTED_SQL } = await imp("tuning.js");
const TICKERS = ["TST", "TS2"];

// --- Synthetic rows (this file's own helpers) ------------------------------------------------------
// A small seeded generator (this file's own copy).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let nm = 120_000;
const iso = (ms) => new Date(ms).toISOString();
const BASE = Date.parse("2026-03-01T12:00:00.000Z");
function item(db, o = {}) {
  const r = { ticker: "TST", source_key: "syn_src", title: "Synthetic title", published: "2026-02-28T12:00:00.000Z", seen: "2026-02-28T12:00:00.000Z",
    state: "pending", skip_reason: null, role: null, universe: "u1", admit: null, released_at: null, nm_rowid: ++nm, headline: null, ...o };
  const url = r.url === undefined ? `https://example.com/syn/${r.nm_rowid}` : r.url;
  return Number(db.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, admit, released_at, headline, universe_id)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 1, ?, NULL, ?, ?, ?, ?)`).run(r.nm_rowid, r.source_key, r.ticker, url, r.title, r.published, r.seen, r.seen,
    r.state, r.skip_reason, r.role, r.admit, r.released_at, r.headline, r.universe).lastInsertRowid);
}
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
// A coverage grade; an own-ticker u1 grade moves the pointer as submitGrades does.
function grade(db, itemId, o = {}) {
  const own = db.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const g = { ticker: own, run: "syn_run_1", score: 72, why: "Synthetic why", at: iso(BASE), universe: "u1", model: "syn-model", rubric: "r-syn",
    dup_of: null, rung: null, ...o };
  const band = g.band ?? bandOf(g.score);
  const id = Number(db.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, rung, event_type, why, note_hook,
      confidence, read_source, flags, thesis_drivers, dup_of, graded_at, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'contract', ?, NULL, 0.7, 1, '["reason:material"]', '[]', ?, ?, ?)`)
    .run(itemId, g.ticker, g.run, g.rubric, g.model, g.score, band, g.rung, g.why, g.dup_of, g.at, g.universe).lastInsertRowid);
  if (g.ticker === own && g.universe === "u1" && g.pointer !== false) {
    db.db.prepare("UPDATE items SET state = 'graded', grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2) WHERE id = ?1").run(itemId, own);
  }
  return id;
}
function auxItem(db, o = {}) {
  const r = { source_key: "syn_aux_src", title: "Synthetic aux title", seen: "2026-02-28T12:00:00.000Z", state: "pending", skip_reason: null,
    universe: "u1", nm_rowid: ++nm, admit: null, ...o };
  return Number(db.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject, admit, universe_id) VALUES (?, ?, 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, ?, 1, 0, ?, ?)`)
    .run(r.nm_rowid, r.source_key, `https://example.com/syn/a/${r.nm_rowid}`, r.title, r.seen, r.seen, r.seen, r.state, r.skip_reason, r.admit, r.universe)
    .lastInsertRowid);
}
// An aux grade; a u1 grade becomes the item's pointer as submitAuxGrades does.
function auxGrade(db, itemId, o = {}) {
  const g = { run: "syn_aux_run_1", score: 64, band: undefined, why: "Synthetic aux why", at: iso(BASE), universe: "u1", dup_of: null, covered_ticker: null,
    entity: "Synthwing", ...o };
  const id = Number(db.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
      confidence, read_source, dup_of, rubric_version, model, graded_at, universe_id) VALUES (?, ?, ?, ?, ?, ?, 'contract', ?, '[{"ticker":"TST","direction":"+"}]',
      '["reason:material"]', 0.6, 1, ?, 'a-syn', 'syn-model', ?, ?)`)
    .run(itemId, g.run, g.entity, g.covered_ticker, g.score, g.band ?? bandOf(g.score), g.why, g.dup_of, g.at, g.universe).lastInsertRowid);
  if (g.universe === "u1") db.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}

// The AR-1 fixture: 400 coverage items over TST, TS2 and TSTX with 1-3 grading passes each (own
// and cross-ticker grades, about 10% NULL runs, duplicates, regrades), a muted source, held and
// skipped items with grades; about 150 aux items with 300 grades (covered and duplicate bands,
// regrades), 20 of them twins of a coverage row. One run of 20 grades in each pipeline shares a
// timestamp, and about 10% of grade times run backwards against the insert order.
function bigFixture(db, seed = 20261130) {
  const rnd = mulberry32(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  db.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', '2026-02-01T00:00:00.000Z')").run();
  let ms = BASE;
  let shared = null, sharedLeft = 0;
  const nextAt = () => {
    if (sharedLeft > 0) { sharedLeft--; return shared; }
    ms += 1 + Math.floor(rnd() * 3_600_000);
    return iso(rnd() < 0.1 ? ms - Math.floor(rnd() * 7_200_000) : ms);
  };
  const share = () => { ms += 60_000; shared = iso(ms); sharedLeft = 20; };
  const cov = [];
  for (let k = 0; k < 400; k++) {
    if (k === 150) share();
    const ticker = pick(["TST", "TST", "TS2", "TS2", "TSTX"]);
    const id = item(db, { ticker, source_key: rnd() < 0.06 ? "syn_muted" : pick(["syn_src_a", "syn_src_b", "syn_src_c"]), title: `Synthetic item ${k}`,
      admit: rnd() < 0.05 ? "syn_admit" : null });
    const passes = 1 + Math.floor(rnd() * 3);
    for (let p = 0; p < passes; p++) {
      const run = rnd() < 0.1 ? null : `syn_run_${k}_${p}`;
      const others = ["TST", "TS2", "TSTX"].filter((t) => t !== ticker);
      const tickers = rnd() < 0.85 ? [ticker] : [];
      if (rnd() < 0.45 || !tickers.length) tickers.push(pick(others));
      if (run === null && rnd() < 0.5) tickers.push(tickers[tickers.length - 1]); // two NULL-run grades for one ticker
      for (const t of tickers) {
        const dup = cov.length > 0 && rnd() < 0.07;
        grade(db, id, { ticker: t, run, at: nextAt(), score: dup ? null : Math.floor(rnd() * 101), dup_of: dup ? String(pick(cov)) : null });
      }
    }
    if (rnd() < 0.08) db.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_reason' WHERE id = ?").run(id);
    cov.push(id);
  }
  const aux = [];
  let auxN = 0;
  for (let k = 0; auxN < 300; k++) {
    if (k === 50) share();
    const twin = k < 20 ? db.db.prepare("SELECT nm_rowid FROM items WHERE id = ?").get(cov[k * 7]).nm_rowid : null;
    const a = auxItem(db, { ...(twin ? { nm_rowid: twin } : {}), source_key: rnd() < 0.06 ? "syn_muted" : "syn_aux_src", title: `Synthetic aux item ${k}`,
      admit: rnd() < 0.05 ? "syn_admit" : null });
    const runs = Math.min(1 + Math.floor(rnd() * 3), 300 - auxN);
    for (let p = 0; p < runs; p++) {
      const r = rnd();
      const band = r < 0.06 ? "covered" : r < 0.12 && aux.length ? "duplicate" : undefined;
      auxGrade(db, a, { run: `syn_aux_run_${k}_${p}`, at: nextAt(), band, score: band ? null : Math.floor(rnd() * 101),
        dup_of: band === "duplicate" ? pick(aux) : null, covered_ticker: band === "covered" ? "TST" : null });
      auxN++;
    }
    aux.push(a);
  }
  return { cov, aux };
}

// Brute force, in code: every grade with its status, from the rules of grade-current.js written
// out row by row (pointer; or another ticker's newest grade of the primary grade's run, NULL IS NULL).
function bruteCoverage(db) {
  const items = new Map(db.db.prepare("SELECT id, ticker, grade_id, state, source_key, admit, released_at FROM items").all().map((r) => [r.id, { ...r }]));
  const grades = db.db.prepare("SELECT id, item_id, ticker, run_id, band, graded_at, universe_id FROM grades").all().map((r) => ({ ...r }));
  const byId = new Map(grades.map((g) => [g.id, g]));
  const statusOf = (g) => {
    const it = items.get(g.item_id);
    const primRun = it.grade_id == null ? null : byId.get(it.grade_id)?.run_id ?? null;
    if (g.id === it.grade_id) return "current";
    if (g.ticker != null && it.ticker != null && g.ticker !== it.ticker) {
      const same = grades.filter((x) => x.item_id === g.item_id && x.ticker === g.ticker && (x.run_id ?? null) === primRun);
      if (same.length && Math.max(...same.map((x) => x.id)) === g.id) return "current";
    }
    if (grades.some((x) => x.item_id === g.item_id && x.ticker != null && x.ticker === g.ticker && x.id > g.id)) return "superseded";
    return "retracted";
  };
  return grades.filter((g) => g.universe_id === "u1").map((g) => ({ ...g, status: statusOf(g), day: etParts(Date.parse(g.graded_at)).date }));
}
function bruteAux(db) {
  const ptr = new Map(db.db.prepare("SELECT id, grade_id FROM aux_items").all().map((r) => [r.id, r.grade_id]));
  return db.db.prepare("SELECT id, item_id, band, graded_at, universe_id FROM aux_grades").all().map((r) => ({ ...r }))
    .filter((g) => g.universe_id === "u1").map((g) => ({ ...g, status: ptr.get(g.item_id) === g.id ? "current" : "superseded", day: etParts(Date.parse(g.graded_at)).date }));
}
const order = (rows) => [...rows].sort((a, b) => (a.graded_at < b.graded_at ? 1 : a.graded_at > b.graded_at ? -1 : b.id - a.id)).map((g) => g.id);

// --- Route helpers -----------------------------------------------------------------------------------
const BEARER = { app: TOKENS.APP_TOKEN, admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN };
async function get(env, path, token = BEARER.app) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json(), headers: r.headers };
}
const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== undefined)).toString();
// Pages /v1/archive with the given filters to the end; returns the pages.
async function walk(env, params = {}) {
  const pages = [];
  let cursor = null;
  for (let k = 0; k < 2000; k++) {
    const r = await get(env, `/v1/archive?${qs({ ...params, cursor })}`);
    assert.equal(r.status, 200, `${JSON.stringify(params)} page ${k}: ${JSON.stringify(r.body).slice(0, 200)}`);
    pages.push(r.body);
    cursor = r.body.next_cursor;
    if (!cursor) return pages;
  }
  throw new Error("the walk did not end");
}
const idsOf = (pages) => pages.flatMap((p) => p.rows.map((r) => r.grade_id));
function assertDescending(pages, what) {
  const rows = pages.flatMap((p) => p.rows);
  for (let k = 1; k < rows.length; k++) {
    const a = rows[k - 1], b = rows[k];
    assert.ok(a.graded_at > b.graded_at || (a.graded_at === b.graded_at && a.grade_id > b.grade_id), `${what}: strictly descending at ${k}`);
  }
}
// A D1 wrapper that records each statement's SQL with its bound arguments.
function bindSpy(db) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const st = db.prepare(sql);
      const entry = { sql, args: [] };
      calls.push(entry);
      return { bind(...args) { entry.args = args; return st.bind(...args); }, all: () => st.all(), first: (c) => st.first(c), run: () => st.run() };
    },
    db: db.db,
  };
}
const page = (db, params, o = {}) => {
  const p = parseArchiveQuery(new URLSearchParams(params));
  assert.ok(p.query, JSON.stringify(p));
  return loadArchivePage(db, p.query, { tickers: TICKERS, muted: MUTED_SQL, universe: "u1", ...o });
};

const FIX = (() => {
  const db = new D1();
  const ids = bigFixture(db);
  return { db, ids, env: { DB: db, ...TOKENS } };
})();

// --- AR-1 --------------------------------------------------------------------------------------------
test("AR-1: everything is reachable: paging with no filter returns every grade once, strictly newest first, across a shared timestamp (both pipelines)", async () => {
  const { db, env } = FIX;
  const cov = bruteCoverage(db);
  const aux = bruteAux(db);
  assert.ok(cov.length > 800 && aux.length === 300, `${cov.length} coverage and ${aux.length} aux grades`);
  const sharedCov = db.db.prepare("SELECT MAX(n) AS n FROM (SELECT COUNT(*) AS n FROM grades GROUP BY graded_at)").get().n;
  const sharedAux = db.db.prepare("SELECT MAX(n) AS n FROM (SELECT COUNT(*) AS n FROM aux_grades GROUP BY graded_at)").get().n;
  assert.ok(sharedCov >= 20 && sharedAux >= 20, "20 grades share one timestamp in each pipeline");
  for (const limit of [null, "100", "7"]) {
    const pages = await walk(env, { limit });
    assert.deepEqual(idsOf(pages), order(cov), `coverage, limit ${limit}`);
    assertDescending(pages, `coverage, limit ${limit}`);
    assert.ok(pages.length > 1);
    assert.ok(pages.every((p) => p.partial === false && p.pipeline === "coverage"));
    const apages = await walk(env, { pipeline: "aux", limit });
    assert.deepEqual(idsOf(apages), order(aux), `aux, limit ${limit}`);
    assertDescending(apages, `aux, limit ${limit}`);
  }
  const first = (await get(env, "/v1/archive")).body;
  assert.deepEqual(first.filters, { ticker: null, band: null, from: null, to: null, current: null });
  assert.equal(first.limit, 50);
  assert.equal(first.scanned, 51);
  assert.equal(first.rows.length, 50);
  assert.match(first.next_cursor, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z~\d+$/);
  const r = first.rows[0];
  for (const k of ["grade_id", "item_id", "ticker", "item_ticker", "in_universe", "status", "score", "band", "rung", "event_type", "why", "confidence",
    "read_source", "dup_of", "graded_at", "rubric_version", "model", "run_id", "title", "headline", "url", "source_key", "role", "published", "first_seen",
    "state", "skip_reason", "held", "muted_source"]) assert.ok(k in r, k);
  const ar = (await get(env, "/v1/archive?pipeline=aux")).body.rows[0];
  for (const k of ["entity", "entity_key", "covered_ticker", "reads_through"]) assert.ok(k in ar, k);
  for (const k of ["ticker", "item_ticker", "in_universe", "rung", "role"]) assert.ok(!(k in ar), k);
  assert.deepEqual(ar.reads_through, [{ ticker: "TST", direction: "+" }], "reads_through is parsed");
});

// --- AR-2 --------------------------------------------------------------------------------------------
test("AR-2: each filter equals a brute-force filter of every row in code", async () => {
  const { db, env } = FIX;
  const cov = bruteCoverage(db);
  const aux = bruteAux(db);
  const days = [...new Set(cov.map((g) => g.day))].sort();
  const mid = days[Math.floor(days.length / 2)], late = days[Math.floor((days.length * 3) / 4)];
  const covCases = [
    [{ ticker: "TST" }, (g) => g.ticker === "TST"],
    [{ ticker: "TSTX" }, (g) => g.ticker === "TSTX"],
    ...ARCHIVE.bands.coverage.map((b) => [{ band: b }, (g) => g.band === b]),
    [{ ticker: "TST", band: "digest" }, (g) => g.ticker === "TST" && g.band === "digest"],
    [{ ticker: "TS2", band: "duplicate" }, (g) => g.ticker === "TS2" && g.band === "duplicate"],
    [{ current: "0" }, (g) => g.status !== "current"],
    [{ current: "1" }, (g) => g.status === "current"],
    [{ current: "1", band: "lead" }, (g) => g.status === "current" && g.band === "lead"],
    [{ from: mid }, (g) => g.day >= mid],
    [{ to: mid }, (g) => g.day <= mid],
    [{ from: mid, to: late }, (g) => g.day >= mid && g.day <= late],
    [{ ticker: "TS2", current: "0", from: mid }, (g) => g.ticker === "TS2" && g.status !== "current" && g.day >= mid],
    [{ band: "borderline", to: late, current: "0" }, (g) => g.band === "borderline" && g.day <= late && g.status !== "current"],
  ];
  const classes = new Set(cov.map((g) => g.status));
  assert.deepEqual([...classes].sort(), ["current", "retracted", "superseded"], "the fixture has every status");
  for (const [params, keep] of covCases) {
    const want = order(cov.filter(keep));
    assert.ok(want.length > 0, `${JSON.stringify(params)} matches something`);
    const pages = await walk(env, params);
    assert.deepEqual(idsOf(pages), want, JSON.stringify(params));
    const status = new Map(cov.map((g) => [g.id, g.status]));
    for (const row of pages.flatMap((p) => p.rows)) assert.equal(row.status, status.get(row.grade_id), `${JSON.stringify(params)}: status of ${row.grade_id}`);
  }
  const auxMid = aux.map((g) => g.day).sort()[150];
  const auxCases = [
    [{ pipeline: "aux", band: "covered" }, (g) => g.band === "covered"],
    [{ pipeline: "aux", band: "duplicate" }, (g) => g.band === "duplicate"],
    [{ pipeline: "aux", band: "digest" }, (g) => g.band === "digest"],
    [{ pipeline: "aux", current: "0" }, (g) => g.status === "superseded"],
    [{ pipeline: "aux", current: "1", band: "covered" }, (g) => g.status === "current" && g.band === "covered"],
    [{ pipeline: "aux", from: auxMid }, (g) => g.day >= auxMid],
    [{ pipeline: "aux", to: auxMid, band: "reject" }, (g) => g.day <= auxMid && g.band === "reject"],
  ];
  for (const [params, keep] of auxCases) {
    const want = order(aux.filter(keep));
    assert.ok(want.length > 0, `${JSON.stringify(params)} matches something`);
    assert.deepEqual(idsOf(await walk(env, params)), want, JSON.stringify(params));
  }
});

// --- AR-3 --------------------------------------------------------------------------------------------
test("AR-3: the scan cap: sparse superseded grades come back on partial pages with a cursor; no scan binds a LIMIT above 200", async () => {
  const db = new D1();
  const want = [];
  let regraded = null;
  for (let k = 0; k < 500; k++) {
    const at = iso(BASE + k * 60_000);
    if (k % 50 === 25) { regraded = item(db); want.push(grade(db, regraded, { run: `syn_old_${k}`, at })); }
    else if (k % 50 === 49) grade(db, regraded, { run: `syn_new_${k}`, at });
    else grade(db, item(db), { at });
  }
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM grades").get().n, 500);
  const spy = bindSpy(db);
  const pages = await walk({ DB: spy, ...TOKENS }, { current: "0" });
  assert.deepEqual(idsOf(pages), want.reverse(), "exactly the 10 superseded grades, newest first");
  assert.ok(pages.length >= 3);
  assert.ok(pages.slice(0, -1).every((p) => p.partial === true && p.next_cursor && p.scanned === 200 && p.rows.length < 50), "partial pages with a cursor");
  const scans = spy.calls.filter((c) => /^SELECT g\.id, g\.graded_at FROM grades g/.test(c.sql));
  assert.equal(scans.length, pages.length);
  for (const s of scans) assert.ok(s.args[3] <= 200, `A1 LIMIT ${s.args[3]}`);
  const none = await walk({ DB: bindSpy(db), ...TOKENS }, {});
  assert.equal(idsOf(none).length, 500);
  // Many matches under a residual filter: a full page and a cursor from the page's last row.
  const cur = await page(db, { current: "1", limit: "20" });
  assert.equal(cur.rows.length, 20);
  assert.equal(cur.partial, false);
  assert.equal(cur.next_cursor, `${cur.rows[19].graded_at}~${cur.rows[19].grade_id}`);
});

// --- AR-4 --------------------------------------------------------------------------------------------
const planLines = (db, sql) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
const scansIn = (lines) => lines.filter((l) => /^SCAN (?!json_each)/.test(l));
test("AR-4: the plans of the real strings: each coverage scan reads its covering index with no SCAN and no temp B-tree; A2 reads g and i by primary key", () => {
  const db = new D1();
  const KEY = "g.graded_at <= ?1 AND (g.graded_at < ?1 OR g.id < ?2) AND g.graded_at >= ?3 ORDER BY g.graded_at DESC, g.id DESC LIMIT ?4";
  assert.equal(scanSql("coverage", "none"), `SELECT g.id, g.graded_at FROM grades g WHERE ${KEY}`, "the string the 0031 plan test (LX-4) holds");
  assert.equal(scanSql("coverage", "ticker"), `SELECT g.id, g.graded_at FROM grades g WHERE g.ticker = ?5 AND ${KEY}`);
  assert.equal(scanSql("coverage", "band"), `SELECT g.id, g.graded_at FROM grades g WHERE g.band = ?5 AND ${KEY}`);
  const want = [
    ["none", /^SEARCH g USING COVERING INDEX idx_grades_graded_at \(graded_at>\? AND graded_at<\?\)$/],
    ["ticker", /^SEARCH g USING COVERING INDEX idx_grades_ticker_graded \(ticker=\? AND graded_at>\? AND graded_at<\?\)$/],
    ["band", /^SEARCH g USING COVERING INDEX idx_grades_band_graded \(band=\? AND graded_at>\? AND graded_at<\?\)$/],
  ];
  for (const [driver, first] of want) {
    const lines = planLines(db, scanSql("coverage", driver));
    assert.match(lines[0], first, `${driver}: ${lines.join(" | ")}`);
    assert.deepEqual(scansIn(lines), [], driver);
    assert.doesNotMatch(lines.join("\n"), /TEMP B-TREE/, driver);
  }
  const variants = [{}, { current: 1 }, { current: 0 }, { bandResidual: true }, { bandResidual: true, current: 0 }];
  for (const v of variants) {
    for (const [pipeline, outer, inner] of [["coverage", "g", "i"], ["aux", "g", "a"]]) {
      if (pipeline === "aux" && v.bandResidual) continue;
      const lines = planLines(db, hydrateSql(pipeline, { ...v, muted: MUTED_SQL }));
      const what = `${pipeline} ${JSON.stringify(v)}: ${lines.join(" | ")}`;
      assert.equal(lines[0], `SEARCH ${outer} USING INTEGER PRIMARY KEY (rowid=?)`, what);
      assert.ok(lines.includes(`SEARCH ${inner} USING INTEGER PRIMARY KEY (rowid=?)`), what);
      assert.deepEqual(scansIn(lines).filter((l) => l !== "SCAN source_prefs"), [], what);
      assert.doesNotMatch(lines.join("\n"), /TEMP B-TREE/, what);
    }
  }
  assert.throws(() => scanSql("aux", "ticker"), TypeError);
  assert.throws(() => scanSql("grades; DROP", "none"), TypeError);
});

// The rows a scan reads when its cursor sits in a group of grades that share one graded_at (one
// submission stores all its grades at one time). The index range is on graded_at only, so the
// group's grades at or above the cursor's id are read and refused one by one: the scan reads its
// LIMIT plus those, never more. A counted twin of the real string (same plan) shows it.
test("AR-3: a cursor inside one submission's graded_at: the scan's rows are exact, and it reads at most its LIMIT plus that group's grades at or above the cursor id", () => {
  const db = new D1();
  const it = item(db);
  const all = [];
  for (let k = 0; k < 200; k++) all.push({ id: grade(db, it, { run: `syn_old_${k}`, at: iso(BASE + k * 1000) }), at: iso(BASE + k * 1000) });
  const T = iso(BASE + 86_400_000);
  const group = [];
  for (let k = 0; k < 120; k++) group.push(grade(db, it, { run: `syn_grp_${k}`, at: T }));
  for (const id of group) all.push({ id, at: T });
  all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id));
  let tested = 0;
  db.db.function("syn_seen", (x) => { tested++; return x; });
  for (const driver of ["none", "ticker", "band"]) {
    const real = scanSql("coverage", driver);
    // Only a row at the upper graded_at reaches the id test (the OR stops at "graded_at < ?1").
    const counted = real.replace("g.id < ?2", "syn_seen(g.id) < ?2");
    assert.notEqual(counted, real);
    assert.deepEqual(planLines(db, counted), planLines(db, real), `${driver}: the counted twin runs the same plan`);
    const extra = driver === "ticker" ? ["TST"] : driver === "band" ? ["digest"] : [];
    const cases = [[group[0], 51], [group[5], 51], [group[119], 51], [group[0], 200], [group[60], 200], [group[0], 1]];
    for (const [cursor, lim] of cases) {
      const want = all.filter((r) => r.at < T || r.id < cursor).slice(0, lim).map((r) => r.id);
      const what = `${driver} cursor ${group.indexOf(cursor)} LIMIT ${lim}`;
      assert.deepEqual(db.db.prepare(real).all(T, cursor, "", lim, ...extra).map((r) => r.id), want, what);
      tested = 0;
      const rows = db.db.prepare(counted).all(T, cursor, "", lim, ...extra);
      assert.deepEqual(rows.map((r) => r.id), want, what);
      const above = group.filter((id) => id >= cursor).length;
      const keptAtT = rows.filter((r) => r.graded_at === T).length;
      assert.equal(tested - keptAtT, above, `${what}: the group's grades at or above the cursor are read and refused`);
      const read = tested + rows.filter((r) => r.graded_at < T).length;
      assert.equal(read, rows.length + above, what);
      assert.ok(read <= lim + group.length, `${what}: read ${read}`);
    }
    // The worst case: a cursor at the group's lowest id reads the whole group, then its LIMIT.
    tested = 0;
    const worst = db.db.prepare(counted).all(T, group[0], "", 51, ...extra);
    assert.equal(tested + worst.filter((r) => r.graded_at < T).length, 51 + 120, driver);
  }
});

// --- AR-5 --------------------------------------------------------------------------------------------
test("AR-5: two statements per page (A1, A2), one when A1 finds nothing, none for a bad parameter", async () => {
  const db = new D1();
  for (let k = 0; k < 5; k++) grade(db, item(db), { at: iso(BASE + k * 60_000) });
  const spy = spyDb(db);
  const env = { DB: spy, ...TOKENS };
  assert.equal((await get(env, "/v1/archive")).status, 200);
  assert.equal(spy.seen.length, 2);
  assert.match(spy.seen[0], /^SELECT g\.id, g\.graded_at FROM grades g/);
  assert.match(spy.seen[1], /FROM grades g CROSS JOIN items i ON i\.id = g\.item_id/);
  spy.seen.length = 0;
  assert.equal((await get(env, "/v1/archive?ticker=TSTZ")).body.rows.length, 0);
  assert.equal(spy.seen.length, 1, "A2 is skipped when A1 is empty");
  spy.seen.length = 0;
  assert.equal((await get(env, "/v1/archive?band=nope")).status, 400);
  assert.equal(spy.seen.length, 0);
});

// --- AR-6 --------------------------------------------------------------------------------------------
test("AR-6: dates are ET days on graded time (EST and EDT): from=to returns that day only", async () => {
  const db = new D1();
  const id = item(db);
  const g = {
    prevLate: grade(db, id, { run: "syn_a", at: "2026-03-03T03:30:00.000Z" }), // 22:30 ET on 2 March
    dayStart: grade(db, id, { run: "syn_b", at: "2026-03-03T05:00:00.000Z" }), // 00:00 ET on 3 March
    dayEarly: grade(db, id, { run: "syn_c", at: "2026-03-03T05:30:00.000Z" }), // 00:30 ET on 3 March
    before: grade(db, id, { run: "syn_d", at: "2026-03-02T04:59:59.999Z" }), // 23:59 ET on 1 March
    summer: grade(db, id, { run: "syn_e", at: "2026-06-02T03:30:00.000Z" }), // 23:30 EDT on 1 June
    summerDay: grade(db, id, { run: "syn_f", at: "2026-06-02T04:00:00.000Z" }), // 00:00 EDT on 2 June
  };
  const env = { DB: db, ...TOKENS };
  const ids = async (p) => idsOf(await walk(env, p));
  assert.deepEqual(await ids({ from: "2026-03-02", to: "2026-03-02" }), [g.prevLate]);
  assert.deepEqual(await ids({ from: "2026-03-03", to: "2026-03-03" }), [g.dayEarly, g.dayStart]);
  assert.deepEqual(await ids({ from: "2026-03-01", to: "2026-03-01" }), [g.before]);
  assert.deepEqual(await ids({ from: "2026-06-01", to: "2026-06-01" }), [g.summer]);
  assert.deepEqual(await ids({ from: "2026-06-02" }), [g.summerDay]);
  assert.deepEqual(await ids({ to: "2026-03-02" }), [g.prevLate, g.before]);
  // A cursor never reaches past `to`.
  const late = await get(env, `/v1/archive?to=2026-03-02&cursor=${encodeURIComponent(`2026-06-30T00:00:00.000Z~${g.summerDay + 1}`)}`);
  assert.deepEqual(late.body.rows.map((r) => r.grade_id), [g.prevLate, g.before]);
  const inside = await get(env, `/v1/archive?to=2026-03-03&cursor=${encodeURIComponent(`2026-03-03T05:00:00.000Z~${g.dayStart}`)}`);
  assert.deepEqual(inside.body.rows.map((r) => r.grade_id), [g.prevLate, g.before], "a cursor inside the range continues below it");
});

// --- AR-7 --------------------------------------------------------------------------------------------
test("AR-7: bad parameters are 400 with one fixed message per parameter and no statement", async () => {
  const db = new D1();
  grade(db, item(db));
  const spy = spyDb(db);
  const env = { DB: spy, ...TOKENS };
  const cases = [
    ["pipeline=x", "pipeline"], ["pipeline=Coverage", "pipeline"],
    ["band=nope", "band"], ["band=covered", "band"], ["band=LEAD", "band"], ["pipeline=aux&band=held", "band"],
    ["ticker=tst", "ticker"], ["ticker=ABCDEFGHIJK", "ticker"], ["ticker=1AB", "ticker"], ["ticker=TST&pipeline=aux", "ticker"], ["ticker=T%27S", "ticker"],
    ["from=2026-1-01", "from"], ["from=2026-02-30", "from"], ["from=1969-12-31", "from"], ["from=2026-03-05&to=2026-03-01", "from"],
    ["to=2026-13-01", "to"], ["to=20260301", "to"], ["to=9999-12-31", "to"],
    ["current=2", "current"], ["current=true", "current"],
    ["limit=0", "limit"], ["limit=101", "limit"], ["limit=abc", "limit"], ["limit=1.5", "limit"], ["limit=-1", "limit"], ["limit=050", "limit"],
    ["cursor=2026-03-01T12%3A00%3A00.000Z~5%27", "cursor"], ["cursor=2026-02-30T12%3A00%3A00.000Z~5", "cursor"], ["cursor=2026-03-01T12%3A00%3A00Z~5", "cursor"],
    ["cursor=2026-03-01T12%3A00%3A00.000Z", "cursor"], ["cursor=x", "cursor"], ["cursor=2026-03-01T12%3A00%3A00.000Z~1234567890123456", "cursor"],
  ];
  for (const [q, param] of cases) {
    const r = await get(env, `/v1/archive?${q}`);
    assert.equal(r.status, 400, q);
    assert.deepEqual(r.body, { error: ARCHIVE_ERRORS[param] }, q);
  }
  assert.deepEqual(spy.seen, [], "no statement for a bad parameter");
  for (const q of ["ticker=&band=&from=&to=&current=&limit=&cursor=", "pipeline=coverage&ticker=BRK.B", "pipeline=aux&band=covered", "limit=100", "limit=1"]) {
    assert.equal((await get(env, `/v1/archive?${q}`)).status, 200, `${q}: empty values are absent; good values pass`);
  }
});

// --- AR-8 --------------------------------------------------------------------------------------------
test("AR-8: auth with a query string: no token or a wrong one 401, grader 403 (no database call); app and admin 200", async () => {
  const db = new D1();
  grade(db, item(db));
  const spy = spyDb(db);
  const env = { DB: spy, ...TOKENS };
  const path = "/v1/archive?band=digest&limit=10";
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
    assert.equal(r.body.rows.length, 1);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

// --- AR-9 --------------------------------------------------------------------------------------------
test("AR-9: the archive hides nothing: a dropped ticker, skipped, held and muted-source rows are listed with their flags", async () => {
  const db = new D1();
  db.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', '2026-02-01T00:00:00.000Z')").run();
  let t = 0;
  const at = () => iso(BASE + ++t * 60_000);
  const plain = grade(db, item(db), { at: at() });
  const dropped = grade(db, item(db, { ticker: "TSTX" }), { at: at(), score: 91 });
  const skippedItem = item(db);
  const skipped = grade(db, skippedItem, { at: at() });
  db.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_reason' WHERE id = ?").run(skippedItem);
  const held = grade(db, item(db, { admit: "syn_admit" }), { at: at() });
  const muted = grade(db, item(db, { source_key: "syn_muted" }), { at: at() });
  const dup = grade(db, item(db), { at: at(), score: null, dup_of: "1" });
  const auxHeld = auxGrade(db, auxItem(db, { admit: "syn_admit", source_key: "syn_muted" }), { at: at(), band: "covered", score: null, covered_ticker: "TST" });
  const rows = Object.fromEntries((await page(db, {})).rows.map((r) => [r.grade_id, r]));
  assert.equal(Object.keys(rows).length, 6);
  assert.deepEqual([rows[plain].in_universe, rows[plain].state, rows[plain].held, rows[plain].muted_source], [true, "graded", 0, 0]);
  assert.deepEqual([rows[dropped].in_universe, rows[dropped].ticker, rows[dropped].band], [false, "TSTX", "lead"]);
  assert.deepEqual([rows[skipped].state, rows[skipped].skip_reason], ["skipped", "syn_reason"]);
  assert.equal(rows[held].held, 1);
  assert.equal(rows[muted].muted_source, 1);
  assert.equal(rows[dup].band, "duplicate");
  const arow = (await page(db, { pipeline: "aux" })).rows[0];
  assert.deepEqual([arow.grade_id, arow.band, arow.held, arow.muted_source, arow.covered_ticker], [auxHeld, "covered", 1, 1, "TST"]);
  // Through the route the in_universe flag uses the Worker's bundled covered list.
  const covered = grade(db, item(db, { ticker: COVERED_T }), { at: at() });
  const r = await get({ DB: db, ...TOKENS }, "/v1/archive?limit=1");
  assert.deepEqual([r.body.rows[0].grade_id, r.body.rows[0].in_universe], [covered, true]);
});

// --- AR-10 -------------------------------------------------------------------------------------------
test("AR-10: universe: a u2 grade is never returned, and the walk still ends", async () => {
  const db = new D1();
  const want = [];
  const u2 = [];
  for (let k = 0; k < 130; k++) {
    const at = iso(BASE + k * 60_000);
    if (k % 13 === 5) u2.push(grade(db, item(db, { universe: "u2" }), { at, universe: "u2", why: "U2-GRADE" }));
    else want.push(grade(db, item(db), { at }));
  }
  const ua = auxItem(db, { universe: "u2" });
  auxGrade(db, ua, { universe: "u2", why: "U2-AUX", at: iso(BASE) });
  const env = { DB: db, ...TOKENS };
  for (const params of [{}, { limit: "7" }, { current: "1" }, { band: "digest" }]) {
    const pages = await walk(env, params);
    assert.deepEqual(idsOf(pages), [...want].reverse(), JSON.stringify(params));
    assert.ok(!JSON.stringify(pages).includes("U2-GRADE"));
  }
  assert.ok(!JSON.stringify(await walk(env, { pipeline: "aux" })).includes("U2-AUX"));
  assert.equal(u2.length, 10);
});

// --- AR-11 -------------------------------------------------------------------------------------------
test("AR-11: read-only: every statement starts with SELECT; the module holds no write verb", async () => {
  const { db } = FIX;
  const spy = spyDb(db);
  const env = { DB: spy, ...TOKENS };
  for (const q of ["", "?ticker=TST&band=digest", "?current=0", "?pipeline=aux&current=1", "?band=lead&from=2026-03-05"]) {
    assert.equal((await get(env, `/v1/archive${q}`)).status, 200, q);
  }
  assert.ok(spy.seen.length >= 10);
  for (const sql of spy.seen) assert.match(sql, /^\s*SELECT\b/, sql.slice(0, 60));
  const code = readFileSync(new URL("archive.js", SRC), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
  for (const verb of ["INSERT", "UPDATE", "DELETE", "REPLACE", "DROP"]) assert.doesNotMatch(code, new RegExp(`\\b${verb}\\b`, "i"), verb);
});

// --- AR-12, AR-13 ------------------------------------------------------------------------------------
test("AR-12: a 400-character why comes back whole", async () => {
  const db = new D1();
  const why = `Synthetic ${"w".repeat(390)}`;
  assert.equal(why.length, 400);
  const id = grade(db, item(db), { why });
  const a = auxGrade(db, auxItem(db), { why });
  const r = await get({ DB: db, ...TOKENS }, "/v1/archive");
  assert.deepEqual([r.body.rows[0].grade_id, r.body.rows[0].why], [id, why]);
  assert.equal((await get({ DB: db, ...TOKENS }, "/v1/archive?pipeline=aux")).body.rows.find((x) => x.grade_id === a).why, why);
});

test("AR-13: a thrown read gives 500 archive unavailable, logged by its class only; nothing else changes", async () => {
  const db = new D1();
  grade(db, item(db));
  const logged = [];
  const saved = console.error;
  console.error = (...a) => logged.push(a);
  try {
    for (const pattern of [/^SELECT g\.id, g\.graded_at/, /CROSS JOIN items i/]) {
      const throwing = { prepare(sql) { if (pattern.test(sql)) throw new Error("synthetic failure SYNSECRET"); return db.prepare(sql); } };
      const r = await get({ DB: throwing, ...TOKENS }, "/v1/archive");
      assert.equal(r.status, 500, String(pattern));
      assert.deepEqual(r.body, { error: "archive unavailable" });
    }
  } finally {
    console.error = saved;
  }
  assert.deepEqual(logged, [["archive failed", "Error"], ["archive failed", "Error"]]);
  assert.equal((await get({ DB: db, ...TOKENS }, "/v1/archive")).status, 200);
  assert.equal((await get({ DB: db, ...TOKENS }, "/v1/item?kind=coverage&id=1")).status, 200, "the item record is not affected");
});

// --- AR-14 -------------------------------------------------------------------------------------------
test("AR-14: the cursor is stable under inserts: grades stored after page 1 never appear on page 2, and nothing is skipped", async () => {
  const db = new D1();
  const items = [];
  const want = [];
  for (let k = 0; k < 40; k++) {
    const id = item(db);
    items.push(id);
    want.push(grade(db, id, { at: iso(BASE + Math.floor(k / 2) * 60_000) })); // pairs share a time
  }
  const env = { DB: db, ...TOKENS };
  const p1 = (await get(env, "/v1/archive?limit=9")).body;
  const [cursorAt] = p1.next_cursor.split("~");
  const added = [
    grade(db, item(db), { at: iso(BASE + 100 * 60_000) }),
    grade(db, items[3], { run: "syn_regrade", at: iso(BASE + 101 * 60_000) }), // a regrade changes a status, not the set
    grade(db, item(db), { at: cursorAt }), // the cursor's own time, a higher id
  ];
  const rest = [p1];
  let cursor = p1.next_cursor;
  while (cursor) {
    const p = (await get(env, `/v1/archive?limit=9&cursor=${encodeURIComponent(cursor)}`)).body;
    rest.push(p);
    cursor = p.next_cursor;
  }
  const seen = idsOf(rest);
  assert.deepEqual([...seen].sort((a, b) => a - b), [...want].sort((a, b) => a - b), "every original grade once");
  for (const id of added) assert.ok(!seen.includes(id), `${id} was stored after page 1`);
  assertDescending(rest, "the walk");
});

// --- AR-15 -------------------------------------------------------------------------------------------
test("AR-15: the two pages agree: every grade the archive walk returns (both pipelines) is on its item's GET /v1/item record", async () => {
  const { env } = FIX;
  const records = new Map();
  let checked = 0, viaTwin = 0;
  for (const pipeline of ["coverage", "aux"]) {
    const rows = (await walk(env, { pipeline, limit: "100" })).flatMap((p) => p.rows);
    for (const row of rows) {
      const key = `${pipeline}:${row.item_id}`;
      if (!records.has(key)) {
        const r = await get(env, `/v1/item?kind=${pipeline}&id=${row.item_id}`);
        assert.equal(r.status, 200, key);
        records.set(key, r.body);
      }
      const rec = records.get(key);
      const on = new Set([...rec.grades, ...(rec.twin?.grades || [])].map((g) => `${g.pipeline}:${g.grade_id}`));
      assert.ok(on.has(`${pipeline}:${row.grade_id}`), `${pipeline} grade ${row.grade_id} on item ${row.item_id}`);
      assert.equal(rec.grades.find((g) => g.grade_id === row.grade_id)?.status, row.status, `${pipeline} grade ${row.grade_id}: the same status on both pages`);
      if (pipeline === "aux" && rec.twin) {
        const twinRec = (await get(env, `/v1/item?kind=coverage&id=${rec.twin.item_id}`)).body;
        assert.ok(twinRec.twin.grades.some((g) => g.grade_id === row.grade_id), `aux grade ${row.grade_id} under its coverage twin`);
        viaTwin++;
      }
      checked++;
    }
  }
  assert.equal(checked, bruteCoverage(FIX.db).length + 300);
  assert.ok(viaTwin > 0, "twins were checked from both sides");
});

// --- AR-16 -------------------------------------------------------------------------------------------
test("AR-16: never a short walk: a scanned graded_at without milliseconds gives 500, never a 200 with a short list or a cursor the route refuses", async () => {
  const db = new D1();
  const all = [];
  for (let k = 0; k < 60; k++) all.push(grade(db, item(db), { at: iso(BASE + k * 60_000) }));
  const odd = grade(db, item(db), { at: "2026-03-01T12:30:30Z" });
  const env = { DB: db, ...TOKENS };
  // Walks to the first non-200 answer; every 200 page on the way must carry a cursor.
  async function walkToFailure(params) {
    let cursor = null;
    const seen = [];
    for (;;) {
      const r = await get(env, `/v1/archive?${qs({ ...params, cursor })}`);
      if (r.status !== 200) return { failed: r, seen };
      seen.push(...r.body.rows.map((x) => x.grade_id));
      cursor = r.body.next_cursor;
      assert.ok(cursor, `${JSON.stringify(params)}: a 200 page before the odd row always has a cursor`);
    }
  }
  const logged = [];
  const saved = console.error;
  console.error = (...a) => logged.push(a);
  const results = [];
  try {
    for (const params of [{ limit: "10" }, { limit: "10", current: "1" }, { band: "digest", limit: "25" }, { limit: "100" }]) {
      results.push([params, await walkToFailure(params)]);
    }
  } finally {
    console.error = saved;
  }
  for (const [params, { failed, seen }] of results) {
    assert.equal(failed.status, 500, JSON.stringify(params));
    assert.deepEqual(failed.body, { error: "archive unavailable" }, JSON.stringify(params));
    assert.ok(!seen.includes(odd) && seen.length < all.length, JSON.stringify(params));
  }
  assert.equal(results[3][1].seen.length, 0, "the first page scans it too");
  assert.equal(logged.length, 4);
  assert.ok(logged.every((a) => a.length === 2 && a[0] === "archive failed" && a[1] === "RangeError"), "logged by class only");
});

// --- index.js wiring -------------------------------------------------------------------------------
test("index.js calls archiveRoute only inside its own case, and the route is app and admin only", async () => {
  const code = readFileSync(new URL("index.js", SRC), "utf8");
  const uses = code.split("\n").filter((l) => /\barchiveRoute\b/.test(l));
  assert.equal(uses.length, 2, uses.join("\n"));
  assert.match(uses[0], /^import \{ archiveRoute \} from "\.\/archive\.js";$/);
  assert.match(uses[1], /^\s*case "GET \/v1\/archive": return archiveRoute\(env, url, \{ tickers: COVERED\.tickers, muted: MUTED_SQL, who \}\);$/);
  const { index } = await loadWorkerModule();
  assert.deepEqual(index.ALLOW["GET /v1/archive"], ["app", "admin"]);
});
