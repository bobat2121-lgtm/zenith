// Shared fixtures for the phase 4 recommendation tests (test/recommend.test.js, rec-probes, rec-sec-seed).
// Everything is synthetic: ticker TST (TS2, TSTX from the registry fixture), names "Synthco ..." and
// "Example ...", CIK 0000000001, hosts under example.com or the reserved .test domain, SEC URLs under
// /Archives/edgar/data/1/. The catalog the recommender sees is passed in (deps.covered), never covered.json.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, FakeD1, TOKENS } from "./worker-env.js";
import * as B from "../../scripts/registry-bundle.mjs";

hookJsonImports();
const A = await import("../../worker/src/registry-admin.js");
const R = await import("../../worker/src/registry.js");

export const NOW = Date.UTC(2026, 2, 18, 15, 0); // a Wednesday, minute 0: the hourly parts run
export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const iso = (ms = NOW) => new Date(ms).toISOString();
export const ago = (ms) => iso(NOW - ms);
export const WHO = { actor: "admin", via: "token", request_id: null };
// The catalog the recommender is given: one synthetic covered ticker with an SEC source.
export const COVERED_SYN = { tickers: ["TST", "TS2", "TSTX"], sources: { edgar_tst: "TST", tst_news: "TST", ts2_news: "TS2" } };
export const CIK = "0000000001";
export const ACC = (n) => `0000000001260000${String(n).padStart(2, "0")}`;
export const SEC_DIR = (acc) => `https://www.sec.gov/Archives/edgar/data/1/${acc}/`;

const FIX = fileURLToPath(new URL("../fixtures/registry/", import.meta.url));
let bundle = null;
export async function registryBundle() {
  if (!bundle) bundle = (await B.buildBundle({ pub: B.readPublic(join(FIX, "public")), nm: await B.readNm(join(FIX, "nm")) })).bundle;
  return bundle;
}

// news-monitor-db with the tables the recommender reads.
export function newsDb() {
  const d = new FakeD1();
  d.exec(`CREATE TABLE items (source_key TEXT, url TEXT, title TEXT, published TEXT, category TEXT, first_seen TEXT, notified INTEGER);
CREATE TABLE item_matches (source_key TEXT NOT NULL, record_id TEXT NOT NULL, ticker TEXT, matched INTEGER NOT NULL, basis TEXT, reason TEXT, label TEXT,
  first_seen TEXT NOT NULL, PRIMARY KEY (source_key, record_id));
CREATE TABLE series_points (series TEXT NOT NULL, subject TEXT NOT NULL, period TEXT NOT NULL, value REAL NOT NULL, source_key TEXT NOT NULL, ticker TEXT,
  label TEXT, record_url TEXT, record_id TEXT, observed_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (series, subject, period));
CREATE TABLE source_state (key TEXT PRIMARY KEY, fail_count INTEGER, last_ok TEXT, last_error TEXT);
CREATE TABLE register_state (source_key TEXT NOT NULL, subject TEXT NOT NULL, field TEXT NOT NULL, value TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (source_key, subject, field));`);
  return d;
}

export function recEnv(over = {}) {
  return { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, RECS: "on", CONTACT_EMAIL: "test-contact@example.com", ...over };
}
export async function syncRegistry(env) {
  const r = await A.registryAdmin(env, { op: "sync", bundle: await registryBundle(), force: true }, WHO);
  if (r.status !== 200) throw new Error(`registry sync ${r.status}`);
  return R.loadRegistry(env, { maxAgeMs: 0 });
}
export { A as registryAdmin, R as registry };

let nm = 0;
export function item(env, over = {}) {
  const n = ++nm;
  const it = { source_key: "tst_news", ticker: "TST", url: `https://news.example.com/c/${n}`, title: `Synthetic item ${n}`, nm_first_seen: ago(HOUR), role: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state, role, universe_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(n + 100_000, it.source_key, it.ticker, it.url, it.title, it.nm_first_seen, it.nm_first_seen, it.role,
    it.universe_id ?? "u1").lastInsertRowid);
}
export function auxItem(env, over = {}) {
  const n = ++nm;
  const it = { source_key: "syn_media", entity_key: "syn_media", entity_name: "Industry media", status: "media", url: `https://wire${n}.example.com/a/${n}`,
    title: `Synthetic aux item ${n}`, nm_first_seen: ago(HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state,
      coverage_subject) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0)`).run(n + 200_000, it.source_key, it.entity_key, it.entity_name, it.status, it.url,
    it.title, it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
export function auxGrade(env, itemId, { entity = "Synthco", score = 60, reads = [], universe = "u1", event = null } = {}) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags, confidence,
      read_source, graded_at, universe_id) VALUES (?, ?, ?, NULL, ?, 'digest', ?, 'synthetic why', ?, '["reason:material"]', 0.8, 1, ?, ?)`)
    .run(itemId, `run-${itemId}`, entity, score, event, JSON.stringify(reads), ago(HOUR), universe).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
// One expansion_candidates row as the round 5 capture writes it.
export function candidate(env, over = {}) {
  const c = { dedupe_key: "synthco widgets", name: "Synthco Widgets", origins: ["grader_relation"], relation: "partner", subject: "TST", tickers: ["TST"],
    seen: ["coverage:1"], evidence: [{ kind: "coverage", item_id: 1, url: "https://news.example.com/c/1", title: "Synthetic partner story", at: ago(2 * DAY),
      origin: "grader_relation" }], status: "pending", decisions: [], universe_id: "u1", last_seen_at: ago(2 * DAY), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO expansion_candidates (dedupe_key, name, origins, relation, subject, tickers, seen, evidence, status, decisions,
      created_at, last_seen_at, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.dedupe_key, c.name, JSON.stringify(c.origins), c.relation,
    c.subject, JSON.stringify(c.tickers), JSON.stringify(c.seen), JSON.stringify(c.evidence), c.status, JSON.stringify(c.decisions), c.last_seen_at,
    c.last_seen_at, c.universe_id).lastInsertRowid);
}
export const recs = (env, u = "u1") => env.DB.rows("SELECT * FROM recommendations WHERE universe_id = ? ORDER BY id", u).map((r) => ({
  ...r, triggers: JSON.parse(r.triggers), proposal: JSON.parse(r.proposal), evidence: JSON.parse(r.evidence), seen: JSON.parse(r.seen),
  hosts: JSON.parse(r.hosts), decisions: JSON.parse(r.decisions), applied: r.applied == null ? null : JSON.parse(r.applied) }));
export const meta = (env, key) => env.DB.rows("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? null;
export const setMetaRow = (env, key, value) => env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
  .run(key, String(value));

// A D1 wrapper that counts and logs statements (sql and binds) and batches.
export function recorded(d) {
  const log = [];
  const counted = { prepare: 0, batch: 0 };
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push([st.sql, st.args]); return st.all(); },
    first: (c) => { log.push([st.sql, st.args]); return st.first(c); },
    run: () => { log.push([st.sql, st.args]); return st.run(); } });
  return { log, counted, inner: d, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s),
    prepare: (sql) => { counted.prepare++; return wrap(d.prepare(sql)); },
    batch: (stmts) => { counted.batch++; log.push(["batch", stmts.map((s) => [s.sql, s.args])]); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}

// A fetch stub: routes { url: body | { status, body, type, headers } | (url, init) => Response }; any other
// URL answers 404. Every call is recorded with its headers.
export function fetchStub(routes = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, headers: { ...(init.headers || {}) }, redirect: init.redirect });
    let r = routes[u];
    if (typeof r === "function") return r(u, init, calls);
    if (r == null) return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
    if (typeof r === "string") r = { body: r };
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { "content-type": r.type ?? "text/html; charset=utf-8", ...(r.headers || {}) } });
  };
  f.calls = calls;
  return f;
}
export async function withFetch(stub, run) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await run(); } finally { globalThis.fetch = real; }
}
