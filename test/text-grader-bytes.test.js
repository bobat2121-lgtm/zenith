// TB-1: after a full 5-minute cron tick that reads pages (coverage and aux) from the synthetic
// corpus (test/helpers/syn-docs.js), the grader routes answer the bytes recorded on the base
// commit, before any document-store change: claim and grade submit (both pipelines), labels,
// recent, stats, the headline pass, the golden-set replay claim and submit; the rubric routes
// equal JSON built from rubric.generated.js. Every later commit re-runs this file unchanged.
// The digests (test/fixtures/text-grader-bytes.json) hold the SHA-256 of each response text with
// the covered tickers written as TST / TS2, the covered list as "COVERED" and the rubric versions
// as r-VERSION / a-VERSION. TEXT_GRADER_BYTES_RECORD=1 rewrites the file (base commit only).
// Fixed clock (mock.timers, Date only), fixed crypto.randomUUID, no network (the corpus stub).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { fetchStub, fetched, sha } from "./helpers/syn-docs.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/text-grader-bytes.json", import.meta.url);
const RECORD = process.env.TEXT_GRADER_BYTES_RECORD === "1";
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-03-18T16:00:00.000Z"); // a Wednesday, 12:00 ET: outside the brief window
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const SWITCHES = [{}, { DOC_STORE: "on" }, { DOC_STORE: "off" }];

function norm(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}

async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const TOKEN = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function call(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${TOKEN[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env);
  return { status: r.status, text: await r.text() };
}

// --- Rows ------------------------------------------------------------------------------------------
let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_a", title: `synthetic item ${n}`, url: `https://example.com/c/${n}`, published: ago(3 * HOUR),
    nm_first_seen: ago(2 * HOUR), state: "pending", excerpt: null, excerpt_status: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(n, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state, it.excerpt, it.excerpt_status).lastInsertRowid);
}
function grade(env, itemId, over = {}) {
  const g = { ticker: env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker, score: 75, run_id: "run-old", graded_at: ago(HOUR), ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, g.graded_at).lastInsertRowid);
  if (env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker === g.ticker) {
    env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  }
  return id;
}
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { source_key: "syn_b", title: `synthetic aux item ${n}`, url: `https://example.com/a/${n}`, nm_first_seen: ago(2 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, ?, 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0)`)
    .run(n, it.source_key, it.url, it.title, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen, it.state).lastInsertRowid);
}
function auxGrade(env, itemId, over = {}) {
  const g = { score: 75, band: "digest", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-old', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.score, g.band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lbl, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'synthetic note', ?)").run(itemId, lbl, ticker, gradeId, at);
const auxLabel = (env, itemId, lbl, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'synthetic note', ?)").run(itemId, lbl, gradeId, at);

// Rows the cron reads in its tick: four coverage pages, a PDF and a Federal Register record, and two
// aux pages from an issuer-class source (the aux reader reads one a registrable domain a tick).
function seedReads(env) {
  const docs = fetched();
  const pick = [...docs.filter((d) => d.kind === "page").slice(0, 4), docs.find((d) => d.kind === "pdf"), docs.find((d) => d.kind === "fedreg")];
  const cov = pick.map((d, k) => item(env, { url: d.url, title: d.title, nm_first_seen: ago(6 * HOUR + k * MIN) }));
  const auxIds = docs.filter((d) => d.kind === "page").slice(4, 6).map((d, k) => aux(env, { source_key: "managed_syn", url: d.url, title: d.title,
    nm_first_seen: ago(6 * HOUR + k * MIN) }));
  return { cov, aux: auxIds };
}

// One full 5-minute cron tick at NOW, fetch answered by the corpus stub, the console quiet.
async function tick(env) {
  const saved = { fetch: globalThis.fetch, log: console.log, error: console.error, warn: console.warn };
  globalThis.fetch = fetchStub();
  console.log = console.error = console.warn = () => {};
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally {
    Object.assign(console, { log: saved.log, error: saved.error, warn: saved.warn });
    globalThis.fetch = saved.fetch;
  }
}

// --- Scenarios ---------------------------------------------------------------------------------------
async function readsScenario(env) {
  const out = {};
  const read = seedReads(env);
  await tick(env);
  for (const id of read.cov) grade(env, id, { score: 66 });
  const a = item(env, { nm_first_seen: ago(5 * HOUR) }); const ga = grade(env, a, { score: 40 });
  const b = item(env, { nm_first_seen: ago(4 * HOUR) }); const gb = grade(env, b, { score: 85 });
  const c = item(env, { nm_first_seen: ago(3 * HOUR) }); const gc = grade(env, c, { score: 95, run_id: "run-x" });
  const gc2 = grade(env, c, { ticker: T2, score: 72, run_id: "run-x" });
  const d = item(env, { nm_first_seen: ago(2 * DAY) }); const gd = grade(env, d, { score: 55 });
  label(env, a, "medium", T, ga, ago(50 * MIN));
  label(env, b, "high", T, gb, ago(40 * MIN));
  label(env, c, "noise", T2, gc2, ago(30 * MIN));
  label(env, d, "too_low", T, gd, ago(20 * MIN));
  label(env, c, "too_high", T, gc, ago(5 * MIN));
  label(env, read.cov[0], "high", T, env.DB.rows("SELECT grade_id FROM items WHERE id = ?", read.cov[0])[0].grade_id, ago(4 * MIN));
  const x = aux(env, { nm_first_seen: ago(5 * HOUR) }); const gx = auxGrade(env, x, { score: 45, band: "borderline" });
  const y = aux(env, { nm_first_seen: ago(4 * HOUR) }); const gy = auxGrade(env, y, { score: 80, band: "digest" });
  auxLabel(env, x, "medium", gx, ago(30 * MIN));
  auxLabel(env, y, "noise", gy, ago(20 * MIN));
  for (const id of read.aux) auxGrade(env, id, { score: 61, band: "borderline" });
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('run-x', ?, ?, 3, 2)").run(ago(2 * HOUR), ago(HOUR));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`, `/v1/recent?ticker=${T}&days=1&limit=3`,
    "/v1/aux/recent", "/v1/aux/recent?entity=Synthco&days=1", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await call(env, "GET", p);
  }
  return out;
}

async function writesScenario(env) {
  const out = {};
  seedReads(env);
  item(env, { nm_first_seen: ago(3 * HOUR), excerpt: "synthetic stored excerpt text", excerpt_status: "ok" });
  item(env, { nm_first_seen: ago(2 * HOUR) });
  const auxIds = [aux(env, { nm_first_seen: ago(3 * HOUR) }), aux(env, { nm_first_seen: ago(2 * HOUR) })];
  await tick(env);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM items WHERE excerpt_status IN ('ok','pdf') AND excerpt_at IS NOT NULL")[0].n, 6, "the tick read the six rows");
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM aux_items WHERE page_status = 'ok'")[0].n, 1, "the aux reader read one page");
  const claim = await call(env, "POST", "/v1/queue/claim", { limit: 20, run_id: "run-tb", model: "m" });
  out["POST /v1/queue/claim"] = claim;
  const c = JSON.parse(claim.text);
  const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "synthetic order", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
  const ids = c.items.map((x) => x.item_id);
  out["POST /v1/grades"] = await call(env, "POST", "/v1/grades", { claim_id: c.claim_id, run_id: "run-tb", model: "m", grades: [
    ...ids.map((id, k) => cg(id, { score: 40 + k * 7 })), cg(`${ids[0]}#${T2}`, { score: 72, flags: ["reason:material", `also:${T2}`] }), cg(ids[1], { score: 150 })] });
  const ac = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "run-tb-aux", model: "m" });
  out["POST /v1/aux/claim"] = ac;
  const a = JSON.parse(ac.text);
  const ag = (id, over = {}) => ({ item_id: id, entity: "Synthco", score: 75, band: "digest", event_type: "contract", why: "synthetic aux order",
    reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
  out["POST /v1/aux/grades"] = await call(env, "POST", "/v1/aux/grades", { claim_id: a.claim_id, run_id: "run-tb-aux", model: "m",
    grades: [...a.items.map((x) => ag(x.item_id)), ag(auxIds[0], { score: 30, band: "reject", flags: ["reason:noise"] })] });
  const hc = await call(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await call(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: h.items.map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) });
  return out;
}

async function replayScenario(env) {
  const out = {};
  const read = seedReads(env);
  await tick(env);
  // The rows just read are graded, so no live coverage row is claimable and the idle run gets the replay.
  for (const id of read.cov) grade(env, id, { score: 58 });
  for (const id of read.aux) auxGrade(env, id, { score: 52, band: "borderline" });
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_c', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'synthetic excerpt', 'ok', NULL, ?, NULL, 'synthetic note', 1, ?)`);
  const g1 = Number(golden.run("G1", T, "synthetic golden 1", "https://example.com/g/1", "2026-01-05T00:00:00Z", "2026-01-05T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("G2", T, "synthetic golden 2", "https://example.com/g/2", "2026-01-06T00:00:00Z", "2026-01-06T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('run-idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await call(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await call(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "run-idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const gr = (id, score) => ({ item_id: id, score, why: "synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await call(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "run-idle", rubric_version: c.rubric_version,
    model: "m", grades: [gr(g1, 50), gr(g2, 95)] });
  return out;
}

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
async function digests(extra = {}) {
  rowid = 0;
  return frozen(async () => {
    const all = {};
    for (const s of [readsScenario, writesScenario, replayScenario]) Object.assign(all, await s(newEnv(extra)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(norm(r.text))}`]));
  });
}

test("TB-1: after a full cron tick that read pages, the grader routes answer the recorded bytes with DOC_STORE unset, on and off", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  for (const sw of SWITCHES) {
    const got = await digests(sw);
    if (RECORD && !Object.keys(sw).length) writeFileSync(FIXTURE, `${JSON.stringify({ note: "status and sha256 of each grader route's normalised response text (synthetic rows).", routes: got }, null, 1)}\n`);
    const want = JSON.parse(readFileSync(FIXTURE, "utf8")).routes;
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), JSON.stringify(sw));
    for (const [route, d] of Object.entries(want)) assert.equal(got[route], d, `${route} ${JSON.stringify(sw)}`);
  }
});

test("TB-1: the rubric routes equal JSON built from rubric.generated.js after the tick, with DOC_STORE unset, on and off", async () => {
  const want = {
    "/v1/rubric": { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) },
    [`/v1/rubric/${T}`]: { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] },
    "/v1/rubric/peers": R.PEERS ? { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS } : { error: "no peer notes" },
    "/v1/rubric/aux": { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC },
  };
  for (const sw of SWITCHES) {
    await frozen(async () => {
      const env = newEnv(sw);
      seedReads(env);
      await tick(env);
      for (const [p, body] of Object.entries(want)) {
        const r = await call(env, "GET", p);
        assert.equal(r.text, JSON.stringify(body), `${p} ${JSON.stringify(sw)}`);
      }
    });
  }
});
