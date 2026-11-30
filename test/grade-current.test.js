// Grade ledger (GL-B1): worker/src/grade-current.js, the one definition of "current grade".
// GC-1..GC-7: the fragment equals the feed's shown grade (index.js SHOWN_GRADE), the brief's
// CURRENT_GRADE and push.js CURRENT_GRADE_LITERAL; it is 0 or 1, never NULL; the status
// classes; the aux pointer rule; alias checks; and the plan inside the item record's grade read.
// Synthetic rows only. Covered tickers are taken from covered.json at run time and never
// written down here or printed (messages name them by position).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, request, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const C = await import("../worker/src/grade-current.js");
const { CURRENT_GRADE } = await import("../worker/src/brief.js");
const { CURRENT_GRADE_LITERAL } = await import("../worker/src/push.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const SRC = readFileSync(new URL("../worker/src/grade-current.js", import.meta.url), "utf8");
const COV = COVERED.tickers.slice(0, 3);
const OUT = "TSTX";                       // a synthetic name outside the universe
const T0 = Date.parse("2026-03-02T14:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const name = (t) => (COV.includes(t) ? `covered#${COV.indexOf(t) + 1}` : t);

// Deterministic numbers (this file's own copy; no shared helper).
function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
}
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");

// Builds items and grades the way submitGrades stores them: grades are inserted, never
// updated; an own-ticker grade moves the pointer to MAX(id) for the item's own ticker
// (index.js submitGrades); a "#T" grade is stored alongside.
function fixture(d1, { n = 160, seed = 7, unpointed = 0 } = {}) {
  const db = d1.db;
  const rnd = lcg(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const insI = db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_src', ?, ?, ?, ?, 1, ?, 'pending')`);
  const insG = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'Synthetic why.', 1, 0.8, '["reason:material"]', ?)`);
  const point = db.prepare("UPDATE items SET state = 'graded', grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2) WHERE id = ?1");
  let row = 0;
  const item = (own, k) => {
    const seen = T0 + k * 60_000;
    row++;
    return Number(insI.run(row, own, `https://example.com/gc/${row}`, `Synthetic item ${row}`, iso(seen), iso(seen)).lastInsertRowid);
  };
  const grade = (id, t, run, at) => {
    const s = rnd() < 0.15 ? null : Math.floor(rnd() * 101);
    return Number(insG.run(id, t, run, s, bandOf(s), iso(at)).lastInsertRowid);
  };
  // One pass: grades for these tickers in this run; the own one moves the pointer.
  const pass = (id, own, run, tickers, at) => {
    for (const t of tickers) grade(id, t, run, at);
    if (tickers.includes(own)) point.run(id, own);
  };
  const [A, B] = COV;
  let k = 0;
  // Fixed shapes, so every class exists whatever the random part draws.
  let id = item(A, ++k);                                   // a cross grade the latest pass drops: retracted
  pass(id, A, "syn_run_a1", [A, B], T0 + 1e6);
  pass(id, A, "syn_run_a2", [A], T0 + 2e6);
  id = item(A, ++k);                                       // a cross grade carried by the latest pass: current; the older one superseded
  pass(id, A, "syn_run_b1", [A, B], T0 + 1e6);
  pass(id, A, "syn_run_b2", [A, B], T0 + 2e6);
  id = item(A, ++k);                                       // NULL runs: two NULL-run grades for one cross ticker
  pass(id, A, null, [A, B, B], T0 + 1e6);
  id = item(OUT, ++k);                                     // a dropped name graded only for a covered ticker: no pointer
  pass(id, OUT, "syn_run_c1", [B], T0 + 1e6);
  id = item(A, ++k);                                       // a later pass grades only another ticker
  pass(id, A, "syn_run_d1", [A, B], T0 + 1e6);
  pass(id, A, "syn_run_d2", [B], T0 + 2e6);
  // The random part: each item owns a covered ticker or the outside name; 0-3 passes.
  const pool = [...COV, OUT];
  for (let j = 0; j < n; j++) {
    const own = pick(pool);
    const at0 = T0 + (++k) * 60_000;
    id = item(own, k);
    const passes = pick([0, 1, 1, 2, 3]);
    for (let p = 0; p < passes; p++) {
      const run = rnd() < 0.1 ? null : `syn_run_${k}_${p}`;
      const tickers = [];
      if (rnd() < 0.85) tickers.push(own);               // sometimes a pass grades only another ticker
      for (const t of pool) if (t !== own && rnd() < 0.3) { tickers.push(t); if (run === null && rnd() < 0.5) tickers.push(t); }
      pass(id, own, run, tickers, at0 + (p + 1) * 3_600_000 - (k % 5 === 0 ? k * 60_000 : 0));
    }
  }
  // Items with own-ticker grades and no pointer (a state submitGrades never leaves, held
  // here so the predicate is proven 0 or 1 even then). Every third one is graded in a NULL
  // run: with no pointer the primary run is NULL too, the one state where the
  // "g.ticker != i.ticker" guard keeps an own-ticker grade from matching the cross branch.
  for (let j = 0; j < unpointed; j++) {
    const own = pick(pool);
    const run = j % 3 === 0 ? null : `syn_run_u${j}`;
    id = item(own, ++k);
    grade(id, own, run, T0 + k * 60_000);
    if (rnd() < 0.5) grade(id, pick(pool.filter((t) => t !== own)), run, T0 + k * 60_000);
  }
  return d1;
}

// The feed's shown grade per item for one ticker, every page.
async function feedShown(env, ticker) {
  const out = new Map();
  let before = null;
  for (let pages = 0; ; pages++) {
    assert.ok(pages < 100, "feed paging ends");
    const path = `/v1/feed?ticker=${encodeURIComponent(ticker)}&order=newest&include_duplicates=1&include_skipped=1&include_held=1&limit=200`
      + (before ? `&before_id=${before}` : "");
    const r = await request(worker, env, "GET", path, { role: "app" });
    assert.equal(r.status, 200);
    for (const it of r.body.items) {
      assert.ok(!out.has(it.item_id), "each item once");
      out.set(it.item_id, it.grade_id ?? null);
    }
    if (!r.body.next_before_id) break;
    before = r.body.next_before_id;
  }
  return out;
}

const gradeRows = (d1) => d1.rows(`SELECT g.id, g.item_id, g.ticker, (g.ticker != i.ticker) AS cross_t,
    ${C.coverageCurrentSql("g", "i")} AS mine, ${CURRENT_GRADE} AS brief, ${CURRENT_GRADE_LITERAL} AS push,
    ${C.coverageStatusSql("g", "i")} AS status
  FROM grades g JOIN items i ON i.id = g.item_id LEFT JOIN grades p ON p.id = i.grade_id ORDER BY g.id`);

test("GC-1: feed parity: coverageShownIdSql equals the grade GET /v1/feed shows, for every item and three covered tickers, both ways", async () => {
  assert.ok(COV.length === 3 && !COV.includes(OUT), "three covered tickers, none of them the outside name");
  const env = { DB: fixture(zenithDb()), ...TOKENS };
  const shownSql = `SELECT i.id, ${C.coverageShownIdSql("i", "?1")} AS gid FROM items i`;
  for (const t of COV) {
    const feed = await feedShown(env, t);
    const mine = new Map(env.DB.rows(shownSql, t).map((r) => [r.id, r.gid ?? null]));
    let shown = 0;
    for (const [itemId, gid] of feed) {
      assert.equal(mine.get(itemId) ?? null, gid, `${name(t)}: item ${itemId}`);
      if (gid != null) shown++;
    }
    for (const [itemId, gid] of mine) if (gid != null) assert.equal(feed.get(itemId), gid, `${name(t)}: item ${itemId} is in the feed with that grade`);
    assert.ok(shown > 5, `${name(t)}: the feed shows graded rows (${shown})`);
  }
  // A dropped name: its own items show under it in the fragment, never in the feed (the universe filter).
  const out = env.DB.rows(shownSql, OUT).filter((r) => r.gid != null).length;
  assert.ok(out > 0, "the outside name has shown grades by the fragment");
});

test("GC-2: brief and push parity: coverageCurrentSql = brief.js CURRENT_GRADE = push.js CURRENT_GRADE_LITERAL on every grade; all five classes present", () => {
  const rows = gradeRows(fixture(zenithDb()));
  const tally = {};
  for (const r of rows) {
    assert.equal(Boolean(r.mine), Boolean(r.brief), `grade ${r.id}: brief`);
    assert.equal(Boolean(r.mine), Boolean(r.push), `grade ${r.id}: push`);
    assert.equal(r.status === "current", Boolean(r.mine), `grade ${r.id}: status`);
    const key = `${r.status}/${r.cross_t ? "cross" : "own"}`;
    tally[key] = (tally[key] || 0) + 1;
  }
  for (const k of ["current/own", "current/cross", "superseded/own", "superseded/cross", "retracted/cross"]) assert.ok(tally[k] > 0, `class ${k} present`);
  assert.equal(tally["retracted/own"] || 0, 0, "an own-ticker grade is never retracted (the pointer is the newest own grade)");
});

test("GC-3: the predicate is 0 or 1 on every row, items with no pointer included, and equals the brief and push copies there; NOT <predicate> returns exactly the non-current rows", () => {
  const d1 = fixture(zenithDb(), { unpointed: 12 });
  const rows = gradeRows(d1);
  for (const r of rows) {
    assert.ok(r.mine === 0 || r.mine === 1, `grade ${r.id}: ${r.mine}`);
    assert.equal(Boolean(r.mine), Boolean(r.brief), `grade ${r.id}: brief`);
    assert.equal(Boolean(r.mine), Boolean(r.push), `grade ${r.id}: push`);
  }
  // An item with no pointer whose own-ticker grade has a NULL run: the ticker guard decides it.
  const guard = d1.rows(`SELECT g.id, ${C.coverageStatusSql("g", "i")} AS status FROM grades g JOIN items i ON i.id = g.item_id
    WHERE i.grade_id IS NULL AND g.ticker = i.ticker AND g.run_id IS NULL`);
  assert.ok(guard.length > 0, "unpointed items with a NULL-run own-ticker grade");
  for (const r of guard) assert.equal(r.status, "retracted", `grade ${r.id}: an own-ticker grade off the pointer is never current`);
  // The rows where a bare predicate (no IS 1) is NULL exist in this fixture, so the wrap is exercised.
  assert.ok(rows.some((r) => r.brief === null), "the fixture holds rows where the unwrapped form is NULL");
  assert.ok(d1.rows("SELECT COUNT(*) AS n FROM items i WHERE i.grade_id IS NULL AND EXISTS (SELECT 1 FROM grades g WHERE g.item_id = i.id)")[0].n > 0,
    "items with grades and no pointer");
  const not = d1.rows(`SELECT g.id FROM grades g JOIN items i ON i.id = g.item_id WHERE NOT ${C.coverageCurrentSql("g", "i")} ORDER BY g.id`).map((r) => r.id);
  assert.deepEqual(not, rows.filter((r) => r.status !== "current").map((r) => r.id));
  const yes = d1.rows(`SELECT g.id FROM grades g JOIN items i ON i.id = g.item_id WHERE ${C.coverageCurrentSql("g", "i")} ORDER BY g.id`).map((r) => r.id);
  assert.equal(yes.length + not.length, rows.length, "current and not current partition the grades");
});

test("GC-4: status is exactly one of three values; superseded iff not current and a newer grade for the same item and ticker exists, else retracted", () => {
  const d1 = fixture(zenithDb(), { unpointed: 12 });
  const rows = gradeRows(d1);
  const newest = new Map();
  for (const r of rows) newest.set(`${r.item_id}|${r.ticker}`, Math.max(newest.get(`${r.item_id}|${r.ticker}`) || 0, r.id));
  let currentWithNewer = 0;
  for (const r of rows) {
    assert.ok(["current", "superseded", "retracted"].includes(r.status), `grade ${r.id}: ${r.status}`);
    const newer = newest.get(`${r.item_id}|${r.ticker}`) > r.id;
    if (r.mine) { assert.equal(r.status, "current"); if (newer) currentWithNewer++; continue; }
    assert.equal(r.status, newer ? "superseded" : "retracted", `grade ${r.id}`);
  }
  // A pass that grades only another ticker leaves the pass of the primary grade current for it.
  assert.ok(currentWithNewer > 0, "a current cross grade with a newer grade of another run is in the fixture");
  assert.equal(new Set(rows.filter((r) => r.status === "current" && !r.cross_t).map((r) => r.item_id)).size,
    rows.filter((r) => r.status === "current" && !r.cross_t).length, "one current own-ticker grade per item at most");
});

test("GC-5: aux: auxCurrentSql is true for exactly the pointer's grade; a regraded item has one current and the rest superseded", () => {
  const d1 = zenithDb();
  const db = d1.db;
  const insA = db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state)
    VALUES (?, 'syn_aux', 'syn_entity', 'Synthetic Co', 'private', ?, ?, ?, ?, 'pending')`);
  const insG = db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, event_type, why, reads_through, flags, confidence, read_source, rubric_version, model, graded_at)
    VALUES (?, ?, 'Synthetic Co', ?, ?, 'financing', 'Synthetic why.', '[]', '["reason:material"]', 0.7, 0, 'a-test', 'm', ?)`);
  const ids = [];
  for (let k = 1; k <= 12; k++) {
    const id = Number(insA.run(50_000 + k, `https://example.com/aux/${k}`, `Synthetic aux ${k}`, iso(T0 + k * 60_000), iso(T0 + k * 60_000)).lastInsertRowid);
    ids.push(id);
    const runs = k % 4 === 0 ? 0 : k % 3 === 0 ? 1 : 2;   // ungraded, graded once, regraded
    let last = null;
    for (let r = 0; r < runs; r++) last = Number(insG.run(id, `syn_arun_${r}`, 40 + k, bandOf(40 + k), iso(T0 + (k + r) * 600_000)).lastInsertRowid);
    if (last && k !== 11) db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(last, id);   // item 11: grades, no pointer
  }
  const rows = d1.rows(`SELECT g.id, g.item_id, a.grade_id, ${C.auxCurrentSql("g", "a")} AS cur, ${C.auxStatusSql("g", "a")} AS status
    FROM aux_grades g JOIN aux_items a ON a.id = g.item_id ORDER BY g.id`);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok(r.cur === 0 || r.cur === 1, `aux grade ${r.id}: 0 or 1`);
    assert.equal(r.cur, r.id === r.grade_id ? 1 : 0, `aux grade ${r.id}`);
    assert.equal(r.status, r.cur ? "current" : "superseded");
  }
  const perItem = new Map();
  for (const r of rows) perItem.set(r.item_id, [...(perItem.get(r.item_id) || []), r.status]);
  const regraded = [...perItem.entries()].filter(([id, s]) => s.length === 2 && d1.rows("SELECT grade_id FROM aux_items WHERE id = ?", id)[0].grade_id != null);
  assert.ok(regraded.length > 0, "regraded aux items exist");
  for (const [, s] of regraded) assert.deepEqual([...s].sort(), ["current", "superseded"]);
  const not = d1.rows(`SELECT g.id FROM aux_grades g JOIN aux_items a ON a.id = g.item_id WHERE NOT ${C.auxCurrentSql("g", "a")} ORDER BY g.id`).map((r) => r.id);
  assert.deepEqual(not, rows.filter((r) => !r.cur).map((r) => r.id), "NOT keeps the rows of an item with no pointer");
});

test("GC-6: a bad alias throws; the module has no import, no Worker global and no database call; ledgerUniverse is u1 for any caller", () => {
  const builders = [
    ["primaryRunSql", (x) => C.primaryRunSql(x)],
    ["coverageCurrentSql g", (x) => C.coverageCurrentSql(x, "i")], ["coverageCurrentSql i", (x) => C.coverageCurrentSql("g", x)],
    ["coverageStatusSql g", (x) => C.coverageStatusSql(x, "i")], ["coverageStatusSql i", (x) => C.coverageStatusSql("g", x)],
    ["coverageShownIdSql", (x) => C.coverageShownIdSql(x, "?1")],
    ["auxCurrentSql g", (x) => C.auxCurrentSql(x, "a")], ["auxCurrentSql a", (x) => C.auxCurrentSql("g", x)],
    ["auxStatusSql g", (x) => C.auxStatusSql(x, "a")], ["auxStatusSql a", (x) => C.auxStatusSql("g", x)],
  ];
  for (const [label, f] of builders) {
    for (const bad of ["g; DROP", "", "G", "1g", "g.id", "a_very_long_alias", " g"]) assert.throws(() => f(bad), TypeError, `${label} ${JSON.stringify(bad)}`);
    assert.equal(typeof f("g2"), "string", `${label}: a good alias`);
  }
  const code = SRC.replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(code, /^\s*import\b|\bimport\s*\(|\brequire\s*\(/m, "no import");
  assert.doesNotMatch(code, /\b(fetch|env|crypto|globalThis|process|console)\b|\.prepare\s*\(|\.batch\s*\(/, "no Worker global, no database call");
  assert.doesNotMatch(code, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b/, "fragments read only");
  for (const who of [undefined, null, "app", { role: "admin" }, { universe_id: "u2" }, "u2"]) assert.equal(C.ledgerUniverse(who), "u1");
  assert.deepEqual(Object.keys(C).sort(), ["auxCurrentSql", "auxStatusSql", "coverageCurrentSql", "coverageShownIdSql", "coverageStatusSql",
    "ledgerUniverse", "primaryRunSql"]);
});

// The item record's grade read (GL-B2), held here as a copy until the item record lands;
// its own plan test then checks the real string.
const R2 = `SELECT g.id AS grade_id, g.ticker, g.run_id, g.rubric_version, g.model, g.score, g.band, g.rung, g.event_type, g.status_label,
    g.magnitude_usd, g.magnitude_pct, g.thesis_drivers, g.why, g.note_hook, g.confidence, g.read_source, g.flags, g.dup_of, g.graded_at,
    ${C.coverageStatusSql("g", "i")} AS status
  FROM grades g CROSS JOIN items i ON i.id = g.item_id WHERE g.item_id = ?1 AND g.universe_id = ?2 ORDER BY g.id DESC LIMIT 201`;

test("GC-7: plans: coverageStatusSql inside the item record's grade read is index-driven: idx_grades_item outside, the primary key for gcp, idx_grades_ticker for gcx and gcn; no SCAN of grades", () => {
  const d1 = zenithDb();
  const lines = d1.rows(`EXPLAIN QUERY PLAN ${R2}`).map((r) => r.detail);
  const all = lines.join("\n");
  assert.match(lines[0], /^SEARCH g USING INDEX idx_grades_item \(item_id=\?\)$/, all);
  assert.match(all, /SEARCH i USING INTEGER PRIMARY KEY \(rowid=\?\)/, all);
  assert.match(all, /SEARCH gcp USING INTEGER PRIMARY KEY \(rowid=\?\)/, all);
  assert.match(all, /SEARCH gcx USING (COVERING )?INDEX idx_grades_ticker \(ticker=\? AND item_id=\?\)/, all);
  assert.match(all, /SEARCH gcn USING (COVERING )?INDEX idx_grades_ticker \(ticker=\? AND item_id=\?/, all);
  assert.deepEqual(lines.filter((l) => /^SCAN /.test(l)), [], "no SCAN");
  assert.doesNotMatch(all, /TEMP B-TREE/, "ORDER BY g.id DESC comes from the index");
  // The same fragments in the feed-shaped read of one ticker: the pointer read and gcs by key.
  const shown = d1.rows(`EXPLAIN QUERY PLAN SELECT g.id FROM items i JOIN grades g ON g.id = ${C.coverageShownIdSql("i", "?1")} WHERE i.id = ?2`).map((r) => r.detail);
  assert.deepEqual(shown.filter((l) => /^SCAN /.test(l)), [], shown.join("\n"));
  assert.match(shown.join("\n"), /SEARCH gcs USING (COVERING )?INDEX idx_grades_ticker \(ticker=\? AND item_id=\?\)/, shown.join("\n"));
});
