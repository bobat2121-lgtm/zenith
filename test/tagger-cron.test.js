// Phase 4 entity tags: the cron stage (worker/src/tagger.js entityTagTick, index.js scheduled()).
// R-T6 cursors and bounds, R-T9 the stage position, R-T11 the queued retag, W-RA3-4 grade
// supersession, W-RA3-5 off means 0 D1 calls, W-RA3-6 the deadline, W-RA3-7 no item, grade or
// label table changes. Synthetic rows only (test/fixtures/registry/, syn_* sources, example.com).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import * as B from "../scripts/registry-bundle.mjs";

hookJsonImports();
const T = await import("../worker/src/tagger.js");
const A = await import("../worker/src/registry-admin.js");
const { default: worker } = await import("../worker/src/index.js");

const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const BUNDLE = (await B.buildBundle({ pub: B.readPublic(join(FIX, "public")), nm: await B.readNm(join(FIX, "nm")) })).bundle;
const readJson = (p) => JSON.parse(readFileSync(join(FIX, "public", p), "utf8"));
const CATALOG = { covered: readJson("worker/src/covered.json"), aux: readJson("worker/src/aux-sources.json") };
const WHO = { actor: "admin", via: "token", request_id: null };
const NOW = Date.UTC(2026, 2, 18, 16, 0);
const SUNDAY_15Z = Date.UTC(2026, 0, 4, 15, 0);
const iso = (ms = NOW) => new Date(ms).toISOString();

async function syncedEnv(extra = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ENTITY_TAGS: "on", ...extra };
  const r = await A.registryAdmin(env, { op: "sync", bundle: BUNDLE, force: true }, WHO);
  assert.equal(r.status, 200);
  return env;
}
const admin = async (env, body) => { const r = await A.registryAdmin(env, body, WHO); return { status: r.status, body: await r.json() }; };

let nm = 0;
function item(env, over = {}) {
  const it = { source_key: "syn_a", ticker: "TST", title: "Synthetic update", url: `https://example.com/c/${nm + 1}`, role: null, affects: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, role, affects)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(++nm, it.source_key, it.ticker, it.url, it.title, iso(), iso(), it.role, it.affects).lastInsertRowid);
}
function auxItem(env, over = {}) {
  const it = { source_key: "ia_media_tstwire", entity_key: "media_tstwire", title: "Synthetic aux update", url: `https://example.com/a/${nm + 1}`, coverage_subject: 0, affects: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, coverage_subject, affects)
    VALUES (?, ?, ?, 'Synthetic', 'unknown', ?, ?, ?, ?, 'pending', ?, ?)`).run(++nm, it.source_key, it.entity_key, it.url, it.title, iso(), iso(), it.coverage_subject, it.affects).lastInsertRowid);
}
// A coverage grade; the item's pointer moves when the grade is for the item's own ticker.
function grade(env, itemId, ticker, runId) {
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', 75, 'digest', 'synthetic why', '[]', 0.8, 1, ?)`).run(itemId, ticker, runId, iso()).lastInsertRowid);
  if (env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker === ticker) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxGrade(env, itemId, { entity = "Synthco", covered_ticker = null, band = "digest", run = `aux-${nm}` } = {}) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, ?, 60, ?, 'synthetic aux why', '[]', '[]', 0.8, 1, ?)`).run(itemId, run, entity, covered_ticker, band, iso()).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const tick = (env, deps = {}) => T.entityTagTick(env, { now: NOW, deps: { catalog: CATALOG, ...deps } });
async function drain(env, deps = {}, max = 50) {
  const out = [];
  for (let k = 0; k < max; k++) {
    const r = await tick(env, deps);
    out.push(r);
    if (!r.ran) return out;
  }
  throw new Error("the stage did not settle");
}
const tagsOf = (env, pipeline, id) => env.DB.rows("SELECT entity_key, role, method FROM item_entities WHERE pipeline = ? AND item_id = ? ORDER BY entity_key", pipeline, id)
  .map((r) => `${r.entity_key}:${r.role}:${r.method}`);
const meta = (env, key) => env.DB.rows("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? null;

// A D1 wrapper that logs every statement run (reads with their binds) and every batch.
function recorded(d) {
  const log = [];
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push({ sql: st.sql, args: st.args }); return st.all(); },
    first: (c) => { log.push({ sql: st.sql, args: st.args }); return st.first(c); },
    run: () => { log.push({ sql: st.sql, args: st.args }); return st.run(); } });
  return { log, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), prepare: (sql) => wrap(d.prepare(sql)),
    batch: (stmts) => { log.push({ batch: stmts.map((s) => ({ sql: s.sql, args: s.args })) }); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}
const isWrite = (sql) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql);

test("Q13 is the planned statement: a grade tag never takes over a non-grade row; non-grade evidence takes over a grade row", () => {
  assert.equal(T.SQL.q13, `INSERT INTO item_entities (pipeline, item_id, entity_key, role, method, matched, tagger, tagged_at)
SELECT json_extract(j.value,'$.p'), json_extract(j.value,'$.i'), json_extract(j.value,'$.e'), json_extract(j.value,'$.r'),
       json_extract(j.value,'$.m'), json_extract(j.value,'$.x'), ?2, ?3
FROM json_each(?1) j WHERE true
ON CONFLICT (pipeline, item_id, entity_key) DO UPDATE
SET role = excluded.role, method = excluded.method, matched = excluded.matched, tagger = excluded.tagger, tagged_at = excluded.tagged_at
WHERE CASE
  WHEN excluded.method = 'grade' THEN item_entities.method = 'grade'
       AND (CASE excluded.role WHEN 'subject' THEN 4 WHEN 'mention' THEN 3 WHEN 'publisher' THEN 2 ELSE 1 END)
        >= (CASE item_entities.role WHEN 'subject' THEN 4 WHEN 'mention' THEN 3 WHEN 'publisher' THEN 2 ELSE 1 END)
  ELSE item_entities.method = 'grade'
       OR (CASE excluded.role WHEN 'subject' THEN 4 WHEN 'mention' THEN 3 WHEN 'publisher' THEN 2 ELSE 1 END)
        >= (CASE item_entities.role WHEN 'subject' THEN 4 WHEN 'mention' THEN 3 WHEN 'publisher' THEN 2 ELSE 1 END)
END`);
  const db = zenithDb();
  const put = (rows) => db.batch([db.prepare(T.SQL.q13).bind(JSON.stringify(rows), "reg-x/t1", iso())]);
  const row = () => db.rows("SELECT role, method FROM item_entities WHERE item_id = 1").map((r) => `${r.role}:${r.method}`);
  return (async () => {
    await put([{ p: "coverage", i: 1, e: "TST", r: "mention", m: "grade", x: "ticker:TST" }]);
    await put([{ p: "coverage", i: 1, e: "TST", r: "subject", m: "grade", x: "ticker:TST" }]);
    assert.deepEqual(row(), ["subject:grade"], "a stronger grade replaces a grade");
    await put([{ p: "coverage", i: 1, e: "TST", r: "watch", m: "route", x: "ticker:TST" }]);
    assert.deepEqual(row(), ["watch:route"], "non-grade evidence takes over a grade row at any role");
    await put([{ p: "coverage", i: 1, e: "TST", r: "subject", m: "grade", x: "ticker:TST" }]);
    assert.deepEqual(row(), ["watch:route"], "a grade never takes over a non-grade row");
    await put([{ p: "coverage", i: 1, e: "TST", r: "mention", m: "name", x: "alias:tstco" }]);
    assert.deepEqual(row(), ["mention:name"]);
    await put([{ p: "coverage", i: 1, e: "TST", r: "watch", m: "route", x: "ticker:TST" }]);
    assert.deepEqual(row(), ["mention:name"], "among non-grade rows the stronger role stays");
  })();
});

test("R-T6: at most ENTITY_TAG_BATCH rows a table a tick; each batch holds its upserts and its cursor; a re-run writes 0; no entity_tag_counts", async () => {
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "2" });
  const ids = [1, 2, 3, 4, 5].map((k) => item(env, { title: `Tstco Innovation note ${k}` }));
  const auxIds = [1, 2, 3].map((k) => auxItem(env, { title: `Tstbig Robotics note ${k}` }));
  auxGrade(env, auxIds[0], { entity: "Tstbig Robotics" });
  grade(env, ids[0], "TST", "run-1");
  env.DB = recorded(env.DB);
  const first = await tick(env);
  assert.deepEqual([first.ran, first.cov, first.aux, first.grade, first.grade_cov], [true, 2, 2, 1, 1]);
  const batches = env.DB.log.filter((x) => x.batch).map((x) => x.batch);
  assert.equal(batches.length, 4);
  for (const b of batches) {
    const last = b[b.length - 1];
    assert.equal(last.sql, T.SQL.metaPut);
    assert.ok(Object.values(T.META_KEYS).includes(last.args[0]), last.args[0]);
    assert.ok(b.slice(0, -1).every((s) => s.sql === T.SQL.q13 || s.sql === T.SQL.gradeClear));
  }
  assert.deepEqual([meta(env, "entity_tag_cov"), meta(env, "entity_tag_aux"), meta(env, "entity_tag_grade"), meta(env, "entity_tag_grade_cov")], ["2", "2", "1", "1"]);
  const reads = env.DB.log.filter((x) => x.sql === T.SQL.q5 || x.sql === T.SQL.q5b);
  assert.ok(reads.every((x) => x.args[1] === 2));
  const runs = await drain(env);
  assert.deepEqual(runs.at(-1), { ran: false, reason: "idle" });
  assert.deepEqual([meta(env, "entity_tag_cov"), meta(env, "entity_tag_aux")], [String(ids[4]), String(auxIds[2])]);
  for (const id of ids) assert.ok(tagsOf(env, "coverage", id).includes("TST:mention:name"), String(id));
  env.DB.log.length = 0;
  assert.deepEqual(await tick(env), { ran: false, reason: "idle" });
  assert.ok(!env.DB.log.some((x) => x.batch || isWrite(x.sql)), "a re-run writes nothing");
  assert.ok(!JSON.stringify(env.DB.log).includes("entity_tag_counts"));
  assert.equal(meta(env, "entity_tag_counts"), null);
});

test("R-T6: ENTITY_TAG_BATCH 0, -1, abc or unset reads 200 rows; 600 reads 500", async () => {
  for (const [v, n] of [["0", 200], ["-1", 200], ["abc", 200], [undefined, 200], ["600", 500], ["7", 7]]) {
    const env = await syncedEnv(v === undefined ? {} : { ENTITY_TAG_BATCH: v });
    item(env);
    env.DB = recorded(env.DB);
    await tick(env);
    const q5 = env.DB.log.find((x) => x.sql === T.SQL.q5);
    assert.equal(q5.args[1], n, String(v));
  }
});

test("R-T6: with no registry the stage is skipped; no statement it issues is a table SCAN (retag batches included)", async () => {
  const bare = { DB: recorded(zenithDb()), ENTITY_TAGS: "on" };
  assert.deepEqual(await tick(bare), { ran: false, reason: "no registry" });
  assert.ok(!bare.DB.log.some((x) => x.batch || isWrite(x.sql)));
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "2" });
  const ids = [1, 2, 3].map(() => item(env, { title: "Tstco Innovation note" }));
  grade(env, ids[0], "TST", "run-1");
  grade(env, ids[0], "TS2", "run-1");
  auxGrade(env, auxItem(env, { title: "Tstbig Robotics note" }), { entity: "Tstbig Robotics" });
  env.DB = recorded(env.DB);
  await drain(env);
  assert.equal((await admin(env, { op: "retag" })).status, 200);
  await drain(env);
  assert.equal(JSON.parse(meta(env, "entity_tag_retag")).coverage, null);
  const sqls = [...new Set(env.DB.log.flatMap((x) => (x.batch ? x.batch.map((s) => s.sql) : [x.sql])))];
  for (const s of [T.SQL.meta, T.SQL.q5, T.SQL.q5b, T.SQL.q6, T.SQL.q6c, T.SQL.q6cc, T.SQL.q6ac, T.SQL.q6t, T.SQL.q13, T.SQL.q13r, T.SQL.gradeClear, T.SQL.q5r, T.SQL.metaPut, T.SQL.retagPut]) {
    assert.ok(sqls.includes(s), s.slice(0, 60));
  }
  for (const s of sqls) {
    const n = Math.max(0, ...[...s.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]))) || (s.match(/\?/g) || []).length;
    const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${s}`).all(...Array.from({ length: n }, () => "[1]")).map((r) => r.detail).join(" | ");
    // The bound id list (json_each) is a virtual table; no real table is scanned.
    assert.doesNotMatch(plan.replace(/SCAN (j|json_each) VIRTUAL TABLE/g, "").replace(/SCAN CONSTANT ROW/g, ""), /\bSCAN\b/, `${s.slice(0, 80)}: ${plan}`);
  }
});

test("W-RA3-5: ENTITY_TAGS unset, off or not exactly on: 0 D1 calls and no log line (a queued retag waits)", async () => {
  for (const v of [undefined, "off", "On", "on ", "1", "true"]) {
    const env = await syncedEnv({ ENTITY_TAGS: v });
    item(env, { title: "Tstco Innovation note" });
    env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('entity_tag_retag', ?)").run(JSON.stringify({ version: "reg-x", coverage: 1, aux: null, to: { coverage: 1, aux: null } }));
    const counted = { prepare: 0, batch: 0 };
    const raw = env.DB;
    env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), prepare: (s) => { counted.prepare++; return raw.prepare(s); }, batch: (s) => { counted.batch++; return raw.batch(s); } };
    assert.deepEqual(await T.entityTagTick(env, { now: NOW }), { ran: false });
    assert.deepEqual(counted, { prepare: 0, batch: 0 }, String(v));
    env.DB = raw;
    // Through the cron: no "entity tags" line, no tag statement, no tag row.
    const { lines, sql } = await cron(env);
    assert.ok(!lines.some((l) => /entity tags/.test(l)), String(v));
    assert.ok(!sql.some((s) => /item_entities|entity_tag_/.test(s)), String(v));
    assert.equal(env.DB.rows("SELECT COUNT(*) n FROM item_entities")[0].n, 0);
  }
});

// One 5-minute tick of zenith-core's cron, offline, on a Sunday 15:00Z. -> { lines, sql }
async function cron(env, { at = SUNDAY_15Z } = {}) {
  const lines = [], sql = [];
  const raw = env.DB;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => { sql.push(s); return raw.prepare(s); }, batch: (s) => raw.batch(s) };
  const { log, warn, error } = console;
  const realFetch = globalThis.fetch;
  console.log = (label) => lines.push(String(label));
  console.warn = (label) => lines.push(`warn ${label}`);
  console.error = (label) => lines.push(`error ${label}`);
  globalThis.fetch = async () => new Response("offline", { status: 404 });
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: at }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally {
    Object.assign(console, { log, warn, error });
    globalThis.fetch = realFetch;
    env.DB = raw;
  }
  return { lines, sql };
}

test("R-T9: the cron stage runs after sec parties and logs one line with ENTITY_TAGS=on and a registry", async () => {
  const env = await syncedEnv();
  const id = item(env, { title: "Tstco Innovation, Inc. reports", url: "https://www.sec.gov/Archives/edgar/data/1010101/x.htm" });
  const { lines } = await cron(env);
  const order = lines.filter((l) => !l.startsWith("warn") && !l.startsWith("error"));
  assert.deepEqual(order, ["ingest", "delivery", "enrich", "bill lines", "aux ingest", "wargov excerpts", "gate budget", "aux text", "expansion backfill", "brief store",
    "push", "sec parties", "entity tags"]);
  assert.ok(tagsOf(env, "coverage", id).includes("TST:subject:cik"), tagsOf(env, "coverage", id).join());
  // The next tick has nothing new: silent.
  const again = await cron(env);
  assert.ok(!again.lines.includes("entity tags"));
});

test("W-RA3-6: the cooperative deadline stops the stage between rows with no partial batch; the next tick resumes", async () => {
  const env = await syncedEnv();
  const ids = [1, 2, 3].map(() => item(env, { title: "Tstco Innovation note" }));
  let t = 0, calls = 0;
  // The clock passes the deadline after a few checks, mid-way through the title pass.
  const clock = () => (++calls > 4 ? 10_000 : t);
  env.DB = recorded(env.DB);
  const r = await tick(env, { clock, ms: 5_000 });
  assert.equal(r.stopped, "deadline");
  assert.ok(!env.DB.log.some((x) => x.batch), "no partial batch");
  assert.equal(meta(env, "entity_tag_cov"), null);
  const next = await tick(env);
  assert.equal(next.cov, 3);
  for (const id of ids) assert.ok(tagsOf(env, "coverage", id).length);
});

// A catalog that counts its rule reads (tagRow reads it on every row; nothing else in a tick does).
function countingCatalog(onRead = () => {}) {
  const c = { n: 0 };
  c.catalog = { aux: CATALOG.aux };
  Object.defineProperty(c.catalog, "covered", { get() { c.n++; onRead(c.n); return CATALOG.covered; } });
  return c;
}

test("W-RA3-6: the deadline is checked between rows of the title pass, with no D1 call in between", async () => {
  // The full pass over three like rows, for its catalog read count.
  const full = await syncedEnv();
  for (let k = 0; k < 3; k++) item(full, { title: "Tstco Innovation note" });
  const all = countingCatalog();
  assert.equal((await tick(full, { catalog: all.catalog })).cov, 3);
  assert.equal(all.n % 3, 0);

  // The clock passes the deadline once the first row's rules have run.
  const env = await syncedEnv();
  for (let k = 0; k < 3; k++) item(env, { title: "Tstco Innovation note" });
  let late = false;
  const one = countingCatalog(() => { late = true; });
  env.DB = recorded(env.DB);
  const r = await tick(env, { catalog: one.catalog, clock: () => (late ? 10_000 : 0), ms: 5_000 });
  assert.equal(r.stopped, "deadline");
  assert.equal(one.n, all.n / 3, "only the first row was derived");
  assert.ok(!env.DB.log.some((x) => x.batch), "no partial batch");
  assert.equal(meta(env, "entity_tag_cov"), null);
});

test("The stage never sticks on a row whose universe has no registry: it gets no tag and the cursors move past it", async () => {
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "2" });
  const ids = [1, 2, 3, 4].map(() => item(env, { title: "Tstco Innovation note" }));
  env.DB.db.prepare("UPDATE items SET universe_id = 'none' WHERE id IN (?, ?)").run(ids[0], ids[2]);
  await drain(env);
  assert.equal(meta(env, "entity_tag_cov"), String(ids[3]));
  assert.deepEqual([ids[0], ids[2]].map((id) => tagsOf(env, "coverage", id)), [[], []]);
  for (const id of [ids[1], ids[3]]) assert.ok(tagsOf(env, "coverage", id).length, String(id));

  // A queued retag whose first row has no registry still works the rest of its range.
  env.DB.db.prepare("DELETE FROM item_entities WHERE pipeline = 'coverage' AND item_id = ?").run(ids[1]);
  assert.equal((await admin(env, { op: "retag", pipelines: ["coverage"] })).status, 200);
  await drain(env);
  assert.equal(JSON.parse(meta(env, "entity_tag_retag")).coverage, null);
  assert.ok(tagsOf(env, "coverage", ids[1]).length, "the retag reached the row after the one with no registry");
});

test("R-T11: a retag the admin op queues during a tick is not overwritten by the tick's older copy", async () => {
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "2" });
  for (let k = 0; k < 4; k++) item(env, { title: "Tstco Innovation note" });
  await drain(env);
  assert.equal((await admin(env, { op: "retag", pipelines: ["coverage"] })).status, 200);
  assert.equal((await tick(env)).retag.coverage, 2);
  assert.equal(JSON.parse(meta(env, "entity_tag_retag")).coverage, 3);
  // The owner queues a new full-range retag while the tick reads its retag range.
  const raw = env.DB;
  let queued = null;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), batch: (s) => raw.batch(s),
    prepare: (sql) => {
      const st = raw.prepare(sql);
      if (sql !== T.SQL.q5r) return st;
      return { bind: (...a) => ({ all: async () => {
        queued = JSON.stringify({ version: "v-new", coverage: 0, aux: null, to: { coverage: 4, aux: null } });
        raw.db.prepare("UPDATE meta SET value = ? WHERE key = 'entity_tag_retag'").run(queued);
        return st.bind(...a).all();
      } }) };
    } };
  const r = await tick(env);
  assert.equal(r.retag.coverage, 2);
  env.DB = raw;
  assert.equal(meta(env, "entity_tag_retag"), queued, "the newer queue stands");
  await drain(env);
  assert.equal(JSON.parse(meta(env, "entity_tag_retag")).coverage, null);
});

test("W-RA3-6: a hung statement: the stage returns at the outer bound and makes no D1 call after it returns", async () => {
  const env = await syncedEnv();
  item(env, { title: "Tstco Innovation note" });
  const raw = env.DB;
  let calls = 0, release;
  const hung = new Promise((resolve) => { release = resolve; });
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), batch: (s) => { calls++; return raw.batch(s); },
    prepare: (sql) => {
      calls++;
      const st = raw.prepare(sql);
      if (sql !== T.SQL.q5) return st;
      return { bind: (...a) => ({ all: async () => { await hung; return st.bind(...a).all(); } }) };
    } };
  const started = Date.now();
  const r = await tick(env, { ms: 150 });
  const took = Date.now() - started;
  assert.deepEqual(r, { ran: true, stopped: "timeout" });
  assert.ok(took >= 1_100 && took < 3_000, String(took));
  const atReturn = calls;
  release();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(calls, atReturn, "no prepare or batch after the stage returned");
  assert.equal(raw.rows("SELECT COUNT(*) n FROM item_entities")[0].n, 0);
});

test("W-RA3-6: through the cron, a stage stuck past its deadline returns and the later stages still run", async () => {
  const env = await syncedEnv({ RAISE_EXAMPLES: "record" });
  item(env, { title: "Tstco Innovation note" });
  const raw = env.DB;
  const order = [];
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), batch: (s) => raw.batch(s),
    prepare: (sql) => {
      order.push(sql);
      const st = raw.prepare(sql);
      if (sql !== T.SQL.q5) return st;
      return { bind: () => ({ all: () => new Promise(() => {}) }) }; // never answers
    } };
  const started = Date.now();
  const { lines } = await cron(env);
  const took = Date.now() - started;
  assert.ok(took >= T.ENTITY_TAG_MS && took < T.ENTITY_TAG_MS + 4_000, String(took));
  assert.ok(lines.includes("entity tags"), lines.join());
  const hungAt = order.indexOf(T.SQL.q5);
  assert.ok(hungAt > 0);
  assert.ok(order.slice(hungAt + 1).some((s) => /raise_examples|raise_/.test(s)), "the raise-examples stage ran after the entity tags stage");
});

test("W-RA3-4: a superseded aux grade replaces its tags; a coverage retraction removes only that ticker's grade tag; non-grade tags never change", async () => {
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "1" });
  // Aux: the first grade names the peer, the second (the new pointer) a covered ticker.
  const a = auxItem(env, { title: "Weekly roundup" });
  auxGrade(env, a, { entity: "Tstbig Robotics", run: "aux-1" });
  await drain(env);
  assert.deepEqual(tagsOf(env, "aux", a), ["tstbig:mention:grade"]);
  auxGrade(env, a, { entity: "Tstco Innovation", covered_ticker: "TST", band: "covered", run: "aux-2" });
  await drain(env);
  assert.deepEqual(tagsOf(env, "aux", a), ["TST:mention:grade"]);
  // An aux grade whose name resolves to nothing leaves no grade tag.
  auxGrade(env, a, { entity: "Tstpeer", run: "aux-3" });
  await drain(env);
  assert.deepEqual(tagsOf(env, "aux", a), []);

  // Coverage: run 1 grades the item for TST and TSTX, run 2 for TST only (TSTX retracted).
  const c = item(env, { ticker: "TST", title: "Synthetic update", url: "https://example.com/insp?dot_number=9000002" });
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", c), ["tstatlas:subject:usdot"]);
  const g1 = grade(env, c, "TST", "run-1");
  await drain(env);
  // A batch boundary splits run 1: its second grade arrives after the first was tagged.
  grade(env, c, "TSTX", "run-1");
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", c), ["TST:mention:grade", "TSTX:mention:grade", "tstatlas:subject:usdot"]);
  const g3 = grade(env, c, "TST", "run-2");
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", c), ["TST:mention:grade", "tstatlas:subject:usdot"]);
  assert.equal(env.DB.rows("SELECT tagger FROM item_entities WHERE item_id = ? AND entity_key = 'TST'", c).length, 1);
  assert.ok(g3 > g1);
  assert.equal(meta(env, "entity_tag_grade_cov"), String(g3));
});

test("W-RA3-4: one row per item and entity: a grade never takes over title evidence; non-grade evidence takes over a grade row; a retraction never removes non-grade evidence", async () => {
  const env = await syncedEnv();
  // The title names TS2 (a two-word alias): the TS2 grade is corroborated, but the row stays the title's.
  const c = item(env, { ticker: "TST", title: "Tstwo Systems wins a lane" });
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", c), ["TS2:mention:name"]);
  grade(env, c, "TST", "run-1");
  grade(env, c, "TS2", "run-1");
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", c), ["TS2:mention:name", "TST:mention:grade"]);
  grade(env, c, "TST", "run-2"); // retracts TS2
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", c), ["TS2:mention:name", "TST:mention:grade"]);

  // Reverse order: a grade row first; then a retag whose new evidence (a lower role) takes it over.
  const d = item(env, { source_key: "syn_tsx", ticker: "TSTX", title: "Synthetic update" });
  grade(env, d, "TSTX", "run-1");
  grade(env, d, "TST", "run-1");
  await drain(env);
  assert.deepEqual(tagsOf(env, "coverage", d), ["TST:mention:grade", "TSTX:mention:grade"]);
  const catalog = { covered: { ...CATALOG.covered, counterparty: { ...CATALOG.covered.counterparty, syn_tsx: { role: "relationship", affects: ["TSTX", "TST"] } } },
    aux: { ...CATALOG.aux, sources: { ...CATALOG.aux.sources, syn_tsx: { entity: "tstpartner", name: "Tstpartner Logistics", status: "private", lane: "private_adjacent",
      coverage_subject: true, affects: ["TST"] } } } };
  assert.equal((await admin(env, { op: "retag", from_id: d })).status, 200);
  await drain(env, { catalog });
  assert.deepEqual(tagsOf(env, "coverage", d), ["TST:watch:filter", "TSTX:watch:route"]);
  grade(env, d, "TSTX", "run-2"); // retracts TST
  await drain(env, { catalog });
  assert.deepEqual(tagsOf(env, "coverage", d), ["TST:watch:filter", "TSTX:watch:route"]);
});

test("R-T11: retag is queued by the admin op (no tag written) and worked by the cron stage a bounded range a tick; it replaces derived tags and keeps grade tags", async (t) => {
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "2" });
  const wrong = auxItem(env, { title: "Tstatlas Energy Labs opens a depot" });
  const graded = auxItem(env, { title: "Tstco Innovation Labs wins a lane" });
  auxGrade(env, graded, { entity: "Tstco Innovation", covered_ticker: "TST", band: "covered" });
  const peer = auxItem(env, { title: "Tstpartner Logistics ships" });
  auxGrade(env, wrong, { entity: "Tstbig Robotics" });
  for (let k = 0; k < 3; k++) auxItem(env, { title: "Filler note" });
  for (let k = 0; k < 3; k++) item(env, { title: "Filler note" });
  await drain(env);
  assert.deepEqual(tagsOf(env, "aux", wrong), ["tstatlas:mention:name", "tstbig:mention:grade"]);
  assert.deepEqual(tagsOf(env, "aux", graded), ["TST:mention:name"]);
  assert.deepEqual(tagsOf(env, "aux", peer), ["tstpartner:mention:name"]);

  // Registry fixes: a negative alias for each wrong title, and one display name retired.
  const env2 = env;
  for (const [entity, value] of [["tstatlas", "Tstatlas Energy Labs"], ["TST", "Tstco Innovation Labs"]]) {
    assert.equal((await admin(env2, { op: "add", ids: [{ kind: "negative_alias", scope: "title", lens: "u1", entity_key: entity, value, qualifier: { class: "off_entity" } }] })).status, 200);
  }
  const dn = env.DB.rows("SELECT kind, scope, norm, entity_key, lens FROM entity_ids WHERE kind = 'display_name' AND entity_key = 'tstpartner'")[0];
  assert.equal((await admin(env, { op: "retire", rows: [{ target_kind: "id", ...dn }] })).status, 200);

  // A later tick loads the edited registry (its isolate cache holds a version for a minute).
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 120_000 });
  t.after(() => mock.timers.reset());
  // dry_run: counts only, no write.
  const tables = ["item_entities", "meta", "audit_log"];
  const snap = () => Object.fromEntries(tables.map((t) => [t, env.DB.rows(`SELECT * FROM ${t}`)]));
  const before = snap();
  const dry = await admin(env, { op: "retag", dry_run: true, pipelines: ["aux"] });
  assert.equal(dry.status, 200);
  assert.deepEqual([dry.body.aux.rows, dry.body.aux.would_remove > 0], [2, true]);
  assert.deepEqual(snap(), before);

  // The admin op writes only the queue key and its audit row.
  const q = await admin(env, { op: "retag" });
  assert.equal(q.status, 200);
  assert.deepEqual(q.body, { ok: true, queued: true, to: { coverage: 3, aux: 6 } });
  assert.deepEqual(env.DB.rows("SELECT * FROM item_entities"), before.item_entities);
  const audit = env.DB.rows("SELECT action, target_kind FROM audit_log").slice(before.audit_log.length).map((r) => ({ ...r }));
  assert.deepEqual(audit, [{ action: "registry_edit", target_kind: "registry" }]);
  const queued = JSON.parse(meta(env, "entity_tag_retag"));
  assert.deepEqual([queued.coverage, queued.aux, queued.to], [0, 0, { coverage: 3, aux: 6 }]);

  // Off: the queue waits with 0 D1 calls (W-RA3-5 covers the count); on: 2 rows a table a tick.
  assert.deepEqual(await T.entityTagTick({ ...env, ENTITY_TAGS: undefined }, { now: NOW }), { ran: false });
  const steps = [];
  for (let k = 0; k < 10; k++) {
    const r = await tick(env);
    if (!r.ran) break;
    steps.push(r.retag);
    const cur = JSON.parse(meta(env, "entity_tag_retag"));
    steps.push([cur.coverage, cur.aux]);
  }
  assert.deepEqual(steps, [{ coverage: 2, aux: 2 }, [3, 3], { coverage: 1, aux: 2 }, [null, 5], { aux: 2 }, [null, null]]);
  assert.deepEqual(tagsOf(env, "aux", wrong), ["tstbig:mention:grade"], "the wrong mention is gone; the grade tag stays");
  assert.deepEqual(tagsOf(env, "aux", graded), ["TST:mention:grade"], "its only corroborating title tag removed, the grade tag is a mention");
  assert.deepEqual(tagsOf(env, "aux", peer), [], "a rule change that drops a tag removes it");
  assert.deepEqual(await tick(env), { ran: false, reason: "idle" });
});

test("R-T11: retag validation", async () => {
  const env = await syncedEnv();
  for (const body of [{ from_id: -1 }, { from_id: 1.5 }, { from_id: "1" }, { pipelines: [] }, { pipelines: ["items"] }, { dry_run: "yes" }]) {
    assert.equal((await admin(env, { op: "retag", ...body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await A.registryAdmin({ DB: zenithDb() }, { op: "retag" }, WHO)).status, 409);
  assert.equal((await admin(env, { op: "add", dry_run: true, entities: [] })).status, 400);
  // An empty pipeline queues nothing for it.
  const r = await admin(env, { op: "retag", pipelines: ["coverage"] });
  assert.deepEqual(r.body.to, { coverage: null, aux: null });
  assert.deepEqual(JSON.parse(meta(env, "entity_tag_retag")), { version: JSON.parse(meta(env, "entity_tag_retag")).version, coverage: null, aux: null, to: { coverage: null, aux: null } });
});

test("W-RA3-7: ticks with the switch on leave items, aux_items, grades, aux_grades, feedback, aux_feedback, raise_examples and deliveries deep-equal", async () => {
  const env = await syncedEnv({ ENTITY_TAG_BATCH: "3" });
  const ids = [1, 2, 3, 4].map((k) => item(env, { title: `Tstco Innovation note ${k}`, url: `https://www.sec.gov/Archives/edgar/data/1010101/${k}.htm` }));
  const g = grade(env, ids[0], "TST", "run-1");
  grade(env, ids[0], "TS2", "run-1");
  const auxIds = [1, 2].map(() => auxItem(env, { title: "Tstbig Robotics note" }));
  const ag = auxGrade(env, auxIds[0], { entity: "Tstbig Robotics" });
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, 'high', 'TST', ?, 'synthetic note', ?)").run(ids[0], g, iso());
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, 'medium', ?, 'synthetic note', ?)").run(auxIds[0], ag, iso());
  const tables = ["items", "aux_items", "grades", "aux_grades", "feedback", "aux_feedback", "raise_examples", "deliveries"];
  const snap = () => Object.fromEntries(tables.map((t) => [t, env.DB.rows(`SELECT * FROM ${t} ORDER BY rowid`)]));
  const before = snap();
  await drain(env);
  assert.equal((await admin(env, { op: "retag" })).status, 200);
  await drain(env);
  assert.ok(env.DB.rows("SELECT COUNT(*) n FROM item_entities")[0].n >= 6);
  assert.deepEqual(snap(), before);
});
