// The owner's 1-100 grade on portal cards (OWNER_GRADES exactly "on"; off when unset).
//  PG-0: the off-state record. test/fixtures/portal-grade-off.json holds, recorded on the commit before any
//        grade control (PG_RECORD=1 writes it): the status and SHA-256 of the full document of every listed
//        page, and the status, body and prepared SQL texts of every listed label POST (JSON and form), with
//        the rows they store. Every later test compares against it.
// Synthetic rows only (TST, TS2, example.com, syn_* sources and keys). A fixed clock and randomUUID; the
// page nonce is written as NONCE before hashing. The pages run on a temp copy of worker/src in which
// company.js reads a synthetic covered map (TST, TS2), so the Company page has cards; Competitors,
// Industry and Rare finds read synthetic relations.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sessionEnv, sessionCookie, ORIGIN, UA } from "./helpers/portal.js";
import { buildRelations } from "../scripts/build-relations.mjs";

const SRC = new URL("../worker/src/", import.meta.url);
const FIXTURE = new URL("./fixtures/portal-grade-off.json", import.meta.url);
const RECORD = process.env.PG_RECORD === "1";
const SYN_COVERED = { tickers: ["TST", "TS2"], sources: { syn_tst: "TST", syn_ts2: "TS2" }, counterparty: {}, records: [], channels: {}, media_accounts: {} };

// A temp copy of worker/src (JSON imports rewritten as test/helpers/portal.js does). company.js reads
// SYN_COVERED; `patch` maps a file name to a function editing its text.
async function loadPatched(patch = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zenith-pgrade-"));
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    let code = readFileSync(new URL(f, SRC), "utf8");
    if (f === "company.js") {
      const line = 'import COVERED from "./covered.json";';
      assert.ok(code.includes(line), "company.js reads covered.json");
      code = code.replace(line, `const COVERED = ${JSON.stringify(SYN_COVERED)};`);
    }
    code = code.replace(/from\s+"\.\/([^"]+\.json)"/g, (m, rel) => `from "${new URL(rel, SRC).href}" with { type: "json" }`);
    if (patch[f]) code = patch[f](code);
    writeFileSync(join(dir, f), code);
  }
  const imp = (name) => import(pathToFileURL(join(dir, name)).href);
  const index = await imp("index.js");
  return { worker: index.default, imp };
}

const W = await loadPatched();
const portalMod = await W.imp("portal.js");
const { MUTED_SQL } = await W.imp("tuning.js");
const { loadRelations } = await W.imp("relations.js");
const viewsPage = await W.imp("views-page.js");

// --- Synthetic relations (the views-page.test.js shapes) -------------------------------------------------
const TICKERS = ["TST", "TS2"];
const synAux = {
  sources: {
    syn_rival: { entity: "syn_rival", name: "Syn Rival", status: "private" },
    syn_widget: { entity: "syn_widget", name: "Syn Widget", status: "private" },
  },
  exclude: {},
};
const synCovered = { tickers: TICKERS, sources: { syn_tst: "TST" }, counterparty: { syn_rival: { role: "rival", affects: ["TST"] } }, records: [] };
const synBuilt = buildRelations({
  peers: [{ key: "syn_widget", name: "Syn Widget", status: "private", reads_through: [{ ticker: "TST", direction: "−" }] }],
  keyAccounts: { TST: [], TS2: [] }, rivals: {}, tickers: TICKERS, auxKeys: Object.keys(synAux.sources),
});
const REL = loadRelations({ relations: synBuilt.relations, version: "rel-test", covered: synCovered, aux: synAux,
  match: { TST: { terms: ["Testco"], accounts: [] }, TS2: { terms: ["Testtwo"], accounts: [] } }, industry: {}, isRecordSource: (k) => k.startsWith("edgar_") });
const VIEW_OPTS = { rel: REL, aux: synAux };

// --- Clock and fixture --------------------------------------------------------------------------------------
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  const views = { ...portalMod.VIEWS };
  portalMod.VIEWS.competitors = (vctx) => viewsPage.competitorsPage(vctx, VIEW_OPTS);
  portalMod.VIEWS.industry = (vctx) => viewsPage.industryPage(vctx, VIEW_OPTS);
  portalMod.VIEWS.rare = (vctx) => viewsPage.rarePage(vctx, VIEW_OPTS);
  try { return await fn(); } finally { Object.assign(portalMod.VIEWS, views); uuid.mock.restore(); mock.timers.reset(); }
}

let serial = 0;
function item(env, over = {}) {
  const n = ++serial;
  const it = { ticker: "TST", source_key: "syn_tst", role: null, title: `Synthetic grade card ${n}`, nm_first_seen: ago(HOUR + n * MIN), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, ?)`)
    .run(700_000 + n, it.source_key, it.ticker, `https://example.com/pg/${n}`, it.title, it.nm_first_seen, it.nm_first_seen, it.nm_first_seen, it.role)
    .lastInsertRowid);
}
function grade(env, itemId, score) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, own, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function label(env, itemId, lbl, at, owner = null) {
  const row = env.DB.db.prepare("SELECT ticker, grade_id FROM items WHERE id = ?").get(itemId);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, ?, ?, ?, ?, ?)")
    .run(itemId, lbl, row.ticker, row.grade_id ?? null, at, owner);
}
function aux(env, over = {}) {
  const n = ++serial;
  const it = { source_key: "syn_widget", entity_key: "syn_widget", entity_name: "Syn Widget", nm_first_seen: ago(HOUR + n * MIN), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(750_000 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/pga/${n}`, `Synthetic grade aux card ${n}`, it.nm_first_seen,
      it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
function auxGrade(env, itemId, score) {
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Syn Widget', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}

// One fixture for every page: coverage cards in each band (one owner-graded, one labelled, one waiting),
// a rival card for Competitors, and aux cards.
function seed(extra = {}) {
  serial = 0;
  const env = sessionEnv(extra);
  const c = {}, a = {};
  const add = (k, over, score) => { c[k] = item(env, over); if (score !== undefined) grade(env, c[k], score); return c[k]; };
  add("c92", {}, 92);
  add("c75", {}, 75);
  add("c60", {}, 60); label(env, c.c60, "medium", ago(30 * MIN), 85);
  add("c66", {}, 66); label(env, c.c66, "low", ago(35 * MIN));
  add("c45", {}, 45);
  add("c20", {}, 20);
  add("cTs2", { ticker: "TS2", source_key: "syn_ts2" }, 71);
  add("rival", { source_key: "syn_rival", role: "rival" }, 72);
  add("waiting", {});
  const addA = (k, over, score) => { a[k] = aux(env, over); if (score !== undefined) auxGrade(env, a[k], score); return a[k]; };
  addA("a72", {}, 72);
  addA("a58", {}, 58);
  addA("rival", { source_key: "syn_rival", entity_key: "syn_rival", entity_name: "Syn Rival" }, 77);
  return { env, c, a };
}

// --- Requests -----------------------------------------------------------------------------------------------
const nonceOf = (res) => (/'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") || "") || [])[1] || null;
const normNonce = (text, nonce) => (nonce ? text.split(nonce).join("NONCE") : text);

// A page through portal.js as index.js calls it, with the synthetic universe.
async function openPage(env, path, depsOver = {}) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: TICKERS, muted: MUTED_SQL, now: () => NOW,
    feedback: () => null, auxFeedback: () => null, recsOn: false, ...depsOver });
  return { status: res.status, text: normNonce(await res.text(), nonceOf(res)) };
}

// A D1 wrapper keeping every prepared SQL text.
function spy(db) {
  const seen = [];
  return { seen, db: db.db, exec: (s) => db.exec(s), prepare: (sql) => { seen.push(sql); return db.prepare(sql); }, batch: (s) => { seen.push("batch"); return db.batch(s); } };
}

// A label POST through the Worker (index.js wires the portal), JSON or a native form.
async function postLabel(env, path, body, type) {
  const cookie = await sessionCookie(env, NOW);
  const headers = { cookie, origin: ORIGIN };
  let payload;
  if (type === "form") {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(Object.entries({ ...body, return: "/p/today" }).map(([k, v]) => [k, String(v)])).toString();
  } else {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await W.worker.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: payload }), env);
  const text = normNonce(await res.text(), nonceOf(res));
  const json = (res.headers.get("content-type") || "").startsWith("application/json");
  return { status: res.status, location: res.headers.get("location"), body: json ? text : text ? `sha256:${sha(text)}` : "" };
}

const PAGES = (c, a) => ["/p/today", "/p/today?range=14d", "/p/c/TST", `/p/item?kind=coverage&id=${c.c75}`, `/p/item?kind=aux&id=${a.a72}`,
  "/p/search?q=Synthetic", "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive", "/p/recs"];
const PAGE_KEYS = ["/p/today", "/p/today?range=14d", "/p/c/TST", "/p/item?kind=coverage&id=<c75>", "/p/item?kind=aux&id=<a72>",
  "/p/search?q=Synthetic", "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive", "/p/recs"];

// pages(extra, depsOf) -> { key: { status, sha } } and the documents themselves.
async function pages(extra = {}, depsOf = () => ({})) {
  return frozen(async () => {
    const { env, c, a } = seed(extra);
    const out = {}, docs = {};
    const paths = PAGES(c, a);
    for (let i = 0; i < paths.length; i++) {
      const r = await openPage(env, paths[i], depsOf(env));
      out[PAGE_KEYS[i]] = { status: r.status, sha: sha(r.text) };
      docs[PAGE_KEYS[i]] = r.text;
    }
    return { out, docs, c, a };
  });
}

// The label bodies: label only, label with its own owner_score, label with another one, owner_score alone, owner_score "".
const BODIES = {
  coverage: (id) => [{ item_id: id, label: "medium", ticker: "TST" }, { item_id: id, label: "medium", owner_score: 85, ticker: "TST" },
    { item_id: id, label: "high", owner_score: 20, ticker: "TST" }, { item_id: id, owner_score: 85, ticker: "TST" }, { item_id: id, owner_score: "", ticker: "TST" }],
  aux: (id) => [{ item_id: id, label: "medium" }, { item_id: id, label: "medium", owner_score: 85 }, { item_id: id, label: "high", owner_score: 20 },
    { item_id: id, owner_score: 85 }, { item_id: id, owner_score: "" }],
};
const ROUTE = { coverage: "/p/api/feedback", aux: "/p/api/aux-feedback" };

// posts(extra) -> { "<kind> <type>": { answers: [{ status, location, body, sql }], rows } }
async function posts(extra = {}) {
  const out = {};
  for (const kind of ["coverage", "aux"]) {
    for (const type of ["json", "form"]) {
      out[`${kind} ${type}`] = await frozen(async () => {
        const { env: base, c, a } = seed(extra);
        const raw = base.DB;
        const db = spy(raw);
        const env = { ...base, DB: db };
        const answers = [];
        for (const body of BODIES[kind](kind === "coverage" ? c.c75 : a.a72)) {
          db.seen.length = 0;
          const r = await postLabel(env, ROUTE[kind], body, type);
          answers.push({ ...r, sql: [...db.seen] });
        }
        const rows = {
          feedback: raw.db.prepare("SELECT * FROM feedback ORDER BY id").all().map((r) => ({ ...r })),
          aux_feedback: raw.db.prepare("SELECT * FROM aux_feedback ORDER BY id").all().map((r) => ({ ...r })),
          audit_log: raw.db.prepare("SELECT * FROM audit_log ORDER BY id").all().map((r) => ({ ...r })),
        };
        return { answers, rows };
      });
    }
  }
  return out;
}

const loadFixture = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

test("PG-0: the off-state record: every listed page and label POST answers as recorded", async () => {
  const got = { pages: (await pages()).out, posts: await posts() };
  if (RECORD) {
    writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
    return;
  }
  assert.ok(existsSync(FIXTURE), "the off-state fixture is recorded");
  const want = loadFixture();
  assert.deepEqual(got.pages, want.pages);
  assert.deepEqual(got.posts, want.posts);
});
