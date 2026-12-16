// Where an article added by hand sits in the Auxiliary list (dup-fold.js auxPlaceSql; auxiliary.js auxFeed). Its own
// nm_rowid is negative, so order_rowid holds the highest one stored when it was added.
//   AO-1  it sits above everything stored before it and under everything stored after it
//   AO-2  paging: every page size walks the same list, no card lost or repeated, the page edge on an added row included
//   AO-3  two added at the same moment: the later first, on one page and across a page edge
//   AO-4  pinned Leads, duplicates shown on their own and Latest keep that order
//   AO-5  with no added row, order and paging are the ones nm_rowid alone gives
//   AO-7  on a database without the column (its migration not applied yet) every list is as it was
//   AO-6  the statements run inside D1's limits (the test database enforces them) and the cursor seeks the index
// Synthetic rows only. Fixed clock.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";

hookJsonImports();
const { auxFeed } = await import("../worker/src/auxiliary.js");
const { auxAfterSql, auxOrderSql, auxPlaceMissing, mergeGuardRows } = await import("../worker/src/dup-fold.js");

const NOW = Date.parse("2026-03-18T16:00:00.000Z"), MIN = 60_000;
const ago = (min) => new Date(NOW - min * MIN).toISOString();
async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}

let n = 0;
// nm: news-monitor's row number, negative for an added row, whose place is order.
function add(env, { nm, order = null, min = 60, key = "syn_src_aux", title, story = null }) {
  const id = ++n;
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, order_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, story_key) VALUES (?, ?, ?, 'synent', 'Synent (private)', 'private', ?, ?, ?, ?, ?, 'pending', 0, 0, ?)`)
    .run(nm, order, key, `https://example.com/a/${id}`, title ?? `Synthetic aux story ${id}`, ago(min), ago(min), ago(min), story).lastInsertRowid);
}
function grade(env, item, score, { dup_of = null } = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, confidence, read_source, dup_of, graded_at)
    VALUES (?, 'syn', 'Synent', ?, ?, 'Synthetic why', '[]', '[]', 0.7, 1, ?, ?)`).run(item, score, band, dup_of, ago(5)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, item);
}
const feed = async (env, query) => (await auxFeed(env, new URL(`https://zenith.example.com/v1/aux/feed?${query}`))).json();
const ids = async (env, query) => (await feed(env, query)).items.map((r) => r.item_id);
// Every page of a query, following next_before_id back unchanged.
async function walk(env, query, limit) {
  const pages = [];
  let before = null;
  for (let i = 0; i < 60; i++) {
    const p = await feed(env, `${query}&limit=${limit}${before === null ? "" : `&before_id=${before}`}`);
    pages.push(p.items.map((r) => r.item_id));
    if (p.next_before_id === null) return pages;
    before = p.next_before_id;
  }
  throw new Error("the walk did not end");
}

// Stored before: A, B. Added by hand: X. Stored after: C. The ids run A, B, X, C.
function scene() {
  const env = { DB: zenithDb() };
  const a = add(env, { nm: 100 }), b = add(env, { nm: 101 });
  const x = add(env, { nm: -7, order: 101 });
  const c = add(env, { nm: 102 });
  return { env, a, b, x, c };
}

test("AO-1: an added article sits above what was stored before it and under what came after", () => frozen(async () => {
  const { env, a, b, x, c } = scene();
  assert.deepEqual(await ids(env, "order=newest"), [c, x, b, a]);
  // Rows stored late by a catch-up keep their own place (their age), whatever their id.
  const late = add(env, { nm: 99 });
  assert.deepEqual(await ids(env, "order=newest"), [c, x, b, a, late]);
  // The first one ever, with nothing stored yet.
  const empty = { DB: zenithDb() };
  const only = add(empty, { nm: -1, order: 0 });
  const next = add(empty, { nm: 5 });
  assert.deepEqual(await ids(empty, "order=newest"), [next, only]);
}));

test("AO-2: every page size walks the same list, with the page edge on, above and under the added row", () => frozen(async () => {
  const env = { DB: zenithDb() };
  const want = [];
  for (let i = 0; i < 9; i++) {
    want.unshift(add(env, { nm: 200 + i }));
    if (i % 3 === 1) want.unshift(add(env, { nm: -(i + 1), order: 200 + i }));
  }
  assert.deepEqual(await ids(env, "order=newest"), want);
  for (const limit of [1, 2, 3, 4, 5, 7]) {
    const pages = await walk(env, "order=newest", limit);
    assert.deepEqual(pages.flat(), want, `limit ${limit}`);
    assert.ok(pages.slice(0, -1).every((p) => p.length === limit), "full pages");
  }
}));

test("AO-3: two added at the same moment: the later one first, also across a page edge", () => frozen(async () => {
  const env = { DB: zenithDb() };
  const a = add(env, { nm: 300 });
  const x1 = add(env, { nm: -11, order: 300 }), x2 = add(env, { nm: -12, order: 300 });
  const b = add(env, { nm: 301 });
  const want = [b, x2, x1, a];
  assert.deepEqual(await ids(env, "order=newest"), want);
  for (const limit of [1, 2, 3]) assert.deepEqual((await walk(env, "order=newest", limit)).flat(), want, `limit ${limit}`);
}));

test("AO-4: pinned Leads, duplicates shown on their own and Latest keep the order", () => frozen(async () => {
  const env = { DB: zenithDb(), DUP_FOLD: "on" };
  const rows = [];
  for (let i = 0; i < 6; i++) { const id = add(env, { nm: 400 + i, min: 300 - i }); grade(env, id, 72); rows.push(id); }
  const x = add(env, { nm: -21, order: 403, min: 200 }); grade(env, x, 95); // a Lead added by hand
  const y = add(env, { nm: -22, order: 403, min: 199 }); grade(env, y, 75);
  const lead = add(env, { nm: 410, min: 100 }); grade(env, lead, 93);
  const want = [lead, x, rows[5], rows[4], y, rows[3], rows[2], rows[1], rows[0]];
  assert.deepEqual(await ids(env, "min_score=60"), want, "For You: the Leads first, in the list's order");
  for (const limit of [1, 2, 3, 4]) assert.deepEqual((await walk(env, "min_score=60", limit)).flat(), want, `limit ${limit}`);

  // A duplicate whose original is not a card here shows on its own, in its place, the added row's place included.
  const hidden = add(env, { nm: 350, min: 400 }); grade(env, hidden, 20);
  const dupA = add(env, { nm: -23, order: 403, min: 198 }); grade(env, dupA, null, { dup_of: hidden });
  const all = [lead, rows[5], rows[4], dupA, y, x, rows[3], rows[2], rows[1], rows[0], hidden];
  assert.deepEqual(await ids(env, "order=newest"), all, "Latest without the story fold");
  for (const limit of [1, 2, 3, 5]) assert.deepEqual((await walk(env, "order=newest", limit)).flat(), all, `limit ${limit}`);
  const folded = await ids(env, "order=newest&fold=latest");
  assert.deepEqual(folded, all.filter((id) => folded.includes(id)), "with the story fold: the same order, less what folds");
  for (const id of [lead, x, y, rows[0], rows[3]]) assert.ok(folded.includes(id));
  for (const limit of [1, 2, 3]) assert.deepEqual((await walk(env, "order=newest&fold=latest", limit)).flat(), folded, `fold, limit ${limit}`);
}));

test("AO-4: two exact copies in one place fold to exactly one card", () => frozen(async () => {
  const env = { DB: zenithDb(), DUP_FOLD: "on" };
  add(env, { nm: 500 });
  // Added rows carry no story key; the fold's order must still be a strict one wherever two rows share a place.
  const one = add(env, { nm: -31, order: 500, title: "Synthetic twin", story: "t:twin" }); grade(env, one, 60);
  const two = add(env, { nm: -32, order: 500, title: "Synthetic twin", story: "t:twin" }); grade(env, two, 60);
  const shown = (await ids(env, "order=newest&fold=latest")).filter((id) => id === one || id === two);
  assert.deepEqual(shown, [two]);
}));

test("AO-5: with no added row the order and the paging are the ones nm_rowid alone gives", () => frozen(async () => {
  const env = { DB: zenithDb(), DUP_FOLD: "on" };
  const nms = [611, 605, 640, 602, 633, 618, 601, 650, 627, 609, 644, 615];
  const byNm = nms.map((nm, i) => { const id = add(env, { nm, min: 30 + i }); if (i % 4) grade(env, id, 40 + i * 4); return { nm, id }; })
    .sort((p, q) => q.nm - p.nm).map((r) => r.id);
  assert.deepEqual(await ids(env, "order=newest"), byNm);
  for (const limit of [1, 2, 5]) assert.deepEqual((await walk(env, "order=newest", limit)).flat(), byNm, `limit ${limit}`);
  // The old order term and the old cursor, run beside the new ones for every row.
  const old = (b) => env.DB.rows("SELECT i.id FROM aux_items i WHERE i.nm_rowid < (SELECT b.nm_rowid FROM aux_items b WHERE b.id = ?) ORDER BY i.nm_rowid DESC", b);
  const now = (b) => env.DB.rows(`SELECT i.id FROM aux_items i WHERE ${auxAfterSql("i")} ORDER BY ${auxOrderSql("i")}`, b, b, b);
  for (const b of [...byNm, 999_999]) assert.deepEqual(now(b), old(b));
}));

test("AO-5: mergeGuardRows breaks a tie by item id, and nothing else changes", () => {
  const row = (item_id, pinned = 0) => ({ item_id, pinned });
  const key = (r) => ({ 1: 10, 2: 20, 3: 20, 4: 20, 5: 30 })[r.item_id];
  const base = [row(5), row(3), row(1)];
  assert.deepEqual(mergeGuardRows(base, [row(4), row(2)], { full: false, key }).items.map((r) => r.item_id), [5, 4, 3, 2, 1]);
  assert.deepEqual(mergeGuardRows([row(5), row(3)], [row(4), row(2)], { full: true, key }).items.map((r) => r.item_id), [5, 4, 3], "under the last card: the next page's");
});

test("AO-7: before its migration: the same cards, order and paging, the fold and raised cards included, then the column once it is there", () => frozen(async () => {
  const fill = (env) => {
    const ids = [];
    for (let i = 0; i < 12; i++) {
      const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen,
          ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_src_aux', 'synent', 'Synent (private)', 'private', ?, ?, ?, ?, ?, 'pending', 0, 0)`)
        .run(900 + ((i * 5) % 12), `https://example.com/m/${i}`, `Synthetic aux story m${i}`, ago(60 + i), ago(60 + i), ago(60 + i)).lastInsertRowid);
      if (i % 4 !== 3) grade(env, id, i % 4 === 2 ? null : 60 + i * 3, i % 4 === 2 ? { dup_of: ids[i - 1] } : {});
      ids.push(id);
    }
    env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, reason, created_at) VALUES (?, 1, 'high', '', ?)").run(ids[0], ago(1));
  };
  const on = { DUP_FOLD: "on" };
  const env = { DB: zenithDb(), ...on }, old = { DB: zenithDb(), ...on };
  fill(env); fill(old);
  old.DB.exec("DROP INDEX aux_items_order; ALTER TABLE aux_items DROP COLUMN order_rowid");
  for (const q of ["", "min_score=60", "order=newest", "order=newest&fold=latest", "order=newest&wide=split&fold=latest", "sort=to_label", "order=newest&include_duplicates=1"]) {
    for (const limit of [3, 50]) {
      mock.timers.tick(61_000); // each query meets the missing column afresh
      const want = [], got = [];
      for (const [e, out] of [[env, want], [old, got]]) {
        let before = "";
        for (let p = 0; p < 8; p++) {
          const r = await feed(e, `${q}&limit=${limit}${before}`);
          out.push(r);
          if (r.next_before_id === null) break;
          before = `&before_id=${r.next_before_id}`;
        }
      }
      assert.deepEqual(got, want, `${q} limit ${limit}`);
      assert.ok(want[0].items.length > 0, q);
    }
  }
  // The migration lands under the running code: within a minute an added article has its place.
  old.DB.exec("ALTER TABLE aux_items ADD COLUMN order_rowid INTEGER");
  const x = add(old, { nm: -77, order: 905 });
  mock.timers.tick(61_000);
  const list = await ids(old, "order=newest");
  assert.equal(list.indexOf(x) + 1, list.indexOf(old.DB.rows("SELECT id FROM aux_items WHERE nm_rowid = 905")[0].id), "just above the row it was added after");
}));

test("AO-7: any other error is not taken for the missing column", () => {
  assert.equal(auxPlaceMissing(`SELECT ${auxOrderSql("i")}`, new Error("D1_ERROR: no such column: i.other: SQLITE_ERROR")), false);
  assert.equal(auxPlaceMissing("SELECT i.nm_rowid", new Error("no such column: i.order_rowid")), false, "a statement that does not name it");
  assert.match(auxOrderSql("i"), /COALESCE/);
});

test("AO-6: the cursor's page read seeks the place index and stops at its LIMIT", () => {
  const env = { DB: zenithDb() };
  for (let i = 0; i < 50; i++) add(env, { nm: 700 + i });
  const plan = env.DB.rows(`EXPLAIN QUERY PLAN SELECT i.id FROM aux_items i WHERE ${auxAfterSql("i")} ORDER BY ${auxOrderSql("i")} LIMIT 5`, 9, 9, 9).map((r) => r.detail).join("\n");
  assert.match(plan, /SEARCH i USING (COVERING )?INDEX aux_items_order \(<expr><\?\)/);
});
