// Every read zenith-core makes through NEWS works on a copy's own news database, empty or filled. Several readers
// swallow a database error and answer with nothing, so a missing table or column is caught at the database stand-in,
// not in the answer. Made-up rows; a source key of the bundled catalog stands for a followed source.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { hookJsonImports, zenithDb, request, TOKENS as WORKER_TOKENS } from "./helpers/worker-env.js";
import { mirrorDb, tap, quiet, iso } from "./helpers/feed.js";
import { world, web, page, send } from "./helpers/ask.js";

hookJsonImports();
const worker = (await import("../worker/src/index.js")).default;
const { ingest, useMirror } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { docStoreTick } = await import("../worker/src/doc-store.js");
const { Q11_SQL, briefSections } = await import("../worker/src/brief-sections.js");
const { COMPANY_SQL } = await import("../worker/src/company.js");
const { SQL: REC_SQL, recommendTick } = await import("../worker/src/recommend.js");
const { RECALL_SQL } = await import("../worker/src/recall-standing.js");
const { INTAKE_SQL, intakeCheck } = await import("../worker/src/intake-trace.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;

const READ = ["items", "source_state", "ops_alerts", "universe_managed_health", "universe_managed_config", "series_points", "item_matches", "register_state",
  "site_structure_changes", "source_diagnostics", "edgar_latest_matches"];
const OWN = Object.keys(COVERED.sources).find((k) => !k.startsWith("edgar_"));
const SHAPE = /no such (?:table|column)|has no column/i;

test("ingest, the document store, the pages and the checks all read a fresh or a filled mirror without one missing table or column", async () => {
  for (const filled of [false, true]) {
    const real = mirrorDb();
    if (filled) {
      real.db.prepare("INSERT INTO mirror_sources VALUES (?, 1, 'covered_release', 'active', ?, ?, ?)").run(OWN, iso(0), iso(0), iso(0));
      real.db.prepare("INSERT INTO source_state (key, last_ok, fail_count, last_error) VALUES (?, ?, 2, 'HTTP 500')").run(OWN, iso(Date.now()));
      real.db.prepare("INSERT INTO items (pool_id, source_key, url, title, published, first_seen, body) VALUES (1, ?, 'https://example.com/1', 'TST release', ?, ?, ?)")
        .run(OWN, iso(Date.now()), iso(Date.now()), `TST release\n${"A made-up sentence about an order worth $5 million. ".repeat(80)}`);
    }
    const news = tap(real);
    useMirror(news);
    const env = { DB: zenithDb(), NEWS: news, ...WORKER_TOKENS, RECS: "on", CONTACT_EMAIL: "test-contact@example.com" };
    env.DB.exec("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')");
    await quiet(async () => {
      const r = await ingest(env);
      assert.equal(r.inserted, filled ? 1 : 0);
      await ingestAux(env);
      await docStoreTick(env, { now: Date.now() });
      const T = COVERED.sources[OWN];
      for (const path of [`/v1/company?ticker=${T}`, "/v1/site-changes", "/v1/source-health", "/v1/news-ops", "/v1/brief", "/v1/ops", "/v1/stats", "/v1/source-yield"]) {
        const a = await request(worker, env, "GET", path);
        assert.equal(a.status, 200, `${path} ${JSON.stringify(a.body).slice(0, 200)}`);
      }
      await briefSections(env, COVERED, { from: iso(Date.now() - 86_400_000), to: iso(Date.now()) });
      await recommendTick(env, { now: Date.UTC(2026, 2, 18, 15, 0), deps: { covered: COVERED, reg: null } });
      const check = await intakeCheck({ db: env.DB, news, trace: true, day: iso(Date.now()).slice(0, 10) });
      assert.equal(check.detail.collected, filled ? 1 : 0);
      // Really sent: the company page's two, the brief's health and register reads, the recommender's, the document store's.
      for (const sql of [COMPANY_SQL.Q4, COMPANY_SQL.Q6, Q11_SQL, REC_SQL.nominations, INTAKE_SQL.collected]) assert.ok(news.log.includes(sql), sql.slice(0, 80));
      assert.ok(news.log.some((x) => /FROM source_state WHERE fail_count > 0/.test(x)));
      assert.equal(news.log.some((x) => /^SELECT rowid AS nm_rowid, body FROM items/.test(x)), filled);
      for (const sql of [COMPANY_SQL.Q4M, REC_SQL.nominations, REC_SQL.txdmv, REC_SQL.txdmvTickers, REC_SQL.clients, REC_SQL.fanout, RECALL_SQL.news(2)]) {
        news.log.push(sql);
        real.db.prepare(sql); // compiles: every table and column is there
      }
    });
    assert.deepEqual(news.errors, [], "no read of the mirror failed");
    const seen = news.log.join("\n");
    for (const t of READ) assert.match(seen, new RegExp(`\\b${t}\\b`), `${t} was read`);
    for (const sql of news.log) assert.match(sql, /^\s*(?:SELECT|WITH)\b/);
    assert.ok(!seen.includes("MIN(first_seen)"));
    // The stand-in does catch what this test is for.
    real.exec("DROP TABLE source_diagnostics");
    await quiet(() => request(worker, env, "GET", "/v1/source-health"));
    assert.ok(news.errors.some((e) => SHAPE.test(e)));
  }
});

test("Ask looks an address and its site up on the mirror by the url index, never by reading the whole table", async () => {
  const real = mirrorDb(), news = tap(real), env = { ...world().env, NEWS: news };
  const add = (id, url, title) => real.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen) VALUES (?, 'syn_src', ?, ?, ?)").run(id, url, title, iso(0));
  add(1, "https://news.example.com/held-1", "Testco signs a synthetic deal");
  const held = await send(env, { kind: "find", input: "https://www.news.example.com/held-1?utm_source=mail" });
  assert.deepEqual([held.status, held.outcome], [200, "waiting"]);
  const other = "https://news.example.com/other-2";
  const none = await send(env, { kind: "find", input: other }, { net: web({ [other]: page({ og: "Another synthetic story entirely" }) }) });
  assert.equal(none.outcome, "not_collected");
  const sent = [...new Set(news.log)];
  assert.ok(sent.some((s) => /^SELECT rowid AS nm/.test(s)) && sent.some((s) => /^SELECT 1 AS x/.test(s)), "the address look and the site check both ran");
  for (const s of sent) {
    const plan = real.rows(`EXPLAIN QUERY PLAN ${s}`, "a", "b").map((r) => r.detail).join("\n");
    assert.match(plan, /^SEARCH items USING (COVERING )?INDEX idx_items_url \(url>\? AND url<\?\)$/, s);
  }
  assert.deepEqual(news.errors, []);
});

const NM = [process.env.NEWS_MONITOR_REPO, fileURLToPath(new URL("../../news-monitor-repo", import.meta.url)), fileURLToPath(new URL("../../../news-monitor-repo", import.meta.url))]
  .find((p) => p && existsSync(join(p, "src", "db.js")) && existsSync(join(p, "src", "universe-collector.js")));
test("the mirror's tables have news-monitor's own columns", { skip: !NM && "no news-monitor checkout" }, async () => {
  const { ensureSchema } = await import(pathToFileURL(join(NM, "src", "db.js")).href);
  const { ensureManagedSchema } = await import(pathToFileURL(join(NM, "src", "universe-collector.js")).href);
  const d = new DatabaseSync(":memory:");
  const st = (sql, args = []) => ({ bind: (...a) => st(sql, a), run: async () => { d.prepare(sql).run(...args); return { meta: {} }; },
    first: async () => d.prepare(sql).get(...args) ?? null, all: async () => ({ results: d.prepare(sql).all(...args) }) });
  const env = { DB: { prepare: (sql) => st(sql), batch: async (list) => { for (const s of list) await s.run(); return []; } } };
  await ensureSchema(env);
  await ensureManagedSchema(env);
  const cols = (db, t) => db.prepare(`SELECT name FROM pragma_table_info('${t}') ORDER BY name`).all().map((r) => r.name);
  const mirror = mirrorDb().db;
  for (const t of READ) {
    const want = cols(d, t);
    assert.ok(want.length > 1, t);
    assert.deepEqual(cols(mirror, t).filter((c) => !(t === "items" && ["id", "pool_id"].includes(c))), want, t);
  }
});
