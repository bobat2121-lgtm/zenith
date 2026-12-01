// MW-0: the grader routes answer the same bytes while the more route's switch is unset, off or unknown,
// and POST /v1/more with a grader or admin token answers exactly the bytes of an unknown path. The
// digests in test/fixtures/more-route-bytes.json were recorded on this branch's base commit, before the
// more route existed (MORE_ROUTE_BYTES_RECORD=1 rewrites the file, on the base commit only); every later
// commit re-runs this file unchanged. Stored documents and their cut rows are kept for the claimed items
// through the document store's own writer (doc-store.js keepFetched, synthetic corpus of
// test/helpers/syn-docs.js), and the more requests name claimed items that hold a stored document, so a
// route that served or recorded anything would change a byte; a statement spy also proves that no route
// here reads more_reads, doc_cuts or doc_texts. Each digest is the status plus the SHA-256 of the
// response's content-type, cache-control and body text. Synthetic rows only (example.com, syn_* sources
// and run ids). Before hashing, two covered tickers picked from the bundled covered.json at run time are
// written TST / TS2, the whole covered list "COVERED" and the bundle's rubric versions r-VERSION /
// a-VERSION. Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a
// ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { corpus } from "./helpers/syn-docs.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const X = await import("../worker/src/excerpt.js");
const D = await import("../worker/src/doc-store.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/more-route-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-09T15:10:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const KEPT_AT = "2026-06-09T09:00:00.000Z";
// The switch values every digest is checked under: unset, off and unknown are all the default.
const SWITCH_VALUES = [{}, { MORE_READS: "off" }, { MORE_READS: " OFF " }, { MORE_READS: "bogus" }, { MORE_READS: "replay" }];

function normalize(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

// Every SQL text the routes prepare, so a read of the document tables shows.
function spied(env, seen) {
  const db = env.DB;
  const DB = new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (q) => { seen.push(String(q)); return t.prepare(q); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { ...env, DB };
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), spied(env, env.seen), { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic documents (the corpus) --------------------------------------------------------------
const PAGES = corpus().filter((d) => d.kind === "page").slice(0, 4).map((d) => {
  const text = X.htmlToText(d.html);
  return { title: d.title, text, heading: X.firstHeading(d.html), excerpt: X.excerptInfo(text, d.title, X.firstHeading(d.html), 2500).excerpt };
});
const SEC = (() => {
  const d = corpus().find((x) => x.kind === "sec" && x.exhibit);
  const filing = X.htmlToText(d.html), exhibit = X.htmlToText(d.exhibit.html);
  return { title: d.title, filing, exhibit, excerpt: X.secExcerpt(filing, exhibit, 2500) };
})();
const pageDoc = (p) => ({ kind: "page", text: p.text, heading: p.heading });
async function keep(env, pipeline, itemId, doc, excerpt, title) {
  const r = await D.keepFetched(env, [{ pipeline, item_id: itemId, at: KEPT_AT, status: "ok", title, budget: 2500, cap: 2500, excerpt, doc }]);
  assert.equal(r.kept, 1, "the document is kept");
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src_cc", title: `Synthetic cut item ${n}`, published: ago(4 * HOUR), seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status, excerpt_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?, ?)`)
    .run(700 + n, it.source_key, it.ticker, `https://example.com/syn/cc/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null, it.excerpt ? KEPT_AT : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_cc_prev", at: ago(2 * HOUR), dup_of: null, ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why text', '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic cut aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, page: false, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status, page_at) VALUES (?, 'syn_src_cc_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?, ?)`)
    .run(900 + n, `https://example.com/syn/cc-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null,
      it.page ? KEPT_AT : null).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, graded_at) VALUES (?, 'syn_aux_cc_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?)`)
    .run(itemId, score, band, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const coverageLabel = (env, itemId, label, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, ticker, gradeId, at);
const auxLabel = (env, itemId, label, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, ?, ?, 'Synthetic label note', ?)").run(itemId, label, gradeId, at);

// --- Scenarios -----------------------------------------------------------------------------------
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR), excerpt: PAGES[0].excerpt }); const ga = coverageGrade(env, a, { score: 44 });
  await keep(env, "coverage", a, pageDoc(PAGES[0]), PAGES[0].excerpt, PAGES[0].title);
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); const gb = coverageGrade(env, b, { score: 86 });
  const c = coverageItem(env, { seen: ago(5 * HOUR) }); const gc = coverageGrade(env, c, { score: 91, run_id: "syn_run_cc_c" });
  const gc2 = coverageGrade(env, c, { ticker: T2, score: 70, run_id: "syn_run_cc_c" });
  coverageLabel(env, a, "medium", T, ga, ago(50 * MIN));
  coverageLabel(env, b, "high", T, gb, ago(40 * MIN));
  coverageLabel(env, c, "noise", T2, gc2, ago(30 * MIN));
  coverageLabel(env, c, "too_high", T, gc, ago(4 * MIN));
  const x = auxItem(env, { seen: ago(7 * HOUR), page: true }); const gx = auxGrade(env, x, 47, "borderline");
  await keep(env, "aux", x, pageDoc(PAGES[1]), null, PAGES[1].title);
  auxLabel(env, x, "medium", gx, ago(25 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('syn_run_cc_c', ?, ?, 4, 3)").run(ago(3 * HOUR), ago(2 * HOUR));
  for (const p of ["/v1/labels", `/v1/labels?since=${encodeURIComponent(ago(35 * MIN))}&limit=2`, `/v1/recent?ticker=${T}`, "/v1/recent",
    "/v1/aux/recent", "/v1/aux/recent?entity=Synthwing&days=1", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  }
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_cc_idle_none" });
  return out;
}

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8,
  flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

// The more route's requests for a claimed item with a stored document, by both roles that may call it, next to
// the same bodies sent to a path that does not exist.
async function moreRequests(env, pipeline, itemId, claimId, runId) {
  const out = {};
  const bodies = {
    window: { pipeline, item_id: itemId, claim_id: claimId, run_id: runId, window: 1 },
    map: { pipeline, item_id: itemId, claim_id: claimId, run_id: runId },
    replay: { pipeline: "replay", item_id: itemId, claim_id: claimId, window: 1 },
    malformed: { pipeline, item_id: "x" },
    empty: {},
  };
  for (const role of ["grader", "admin"]) {
    for (const [name, body] of Object.entries(bodies)) {
      out[`POST /v1/more (${pipeline}, ${role}, ${name})`] = await send(env, "POST", "/v1/more", body, role);
      out[`POST /v1/nope (${pipeline}, ${role}, ${name})`] = await send(env, "POST", "/v1/nope", body, role);
    }
  }
  return out;
}

async function writeRoutes(env) {
  const out = {};
  // A page with its cut row, a filing with its cut row, a page kept for another excerpt, an item with no document.
  const ids = [coverageItem(env, { seen: ago(4 * HOUR), excerpt: PAGES[2].excerpt }), coverageItem(env, { seen: ago(3 * HOUR), excerpt: SEC.excerpt }),
    coverageItem(env, { seen: ago(2 * HOUR), excerpt: "Synthetic excerpt served after its document was kept." }), coverageItem(env, { seen: ago(HOUR) })];
  await keep(env, "coverage", ids[0], pageDoc(PAGES[2]), PAGES[2].excerpt, PAGES[2].title);
  await keep(env, "coverage", ids[1], { kind: "sec", filing: SEC.filing, exhibit: SEC.exhibit }, SEC.excerpt, SEC.title);
  await keep(env, "coverage", ids[2], pageDoc(PAGES[3]), PAGES[3].excerpt, PAGES[3].title);
  // An aux item with its served excerpt's cut row, one with stored page text and no excerpt, one with neither.
  const auxIds = [auxItem(env, { seen: ago(4 * HOUR), excerpt: "Synthetic aux excerpt.", page: true }), auxItem(env, { seen: ago(3 * HOUR), page: true }),
    auxItem(env, { seen: ago(2 * HOUR) })];
  await keep(env, "aux", auxIds[0], pageDoc(PAGES[0]), "Synthetic aux excerpt.", PAGES[0].title);
  await keep(env, "aux", auxIds[1], pageDoc(PAGES[1]), null, PAGES[1].title);
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_cc", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  Object.assign(out, await moreRequests(env, "coverage", ids[0], cid, "syn_run_cc"));
  const file = { claim_id: cid, run_id: "syn_run_cc", model: "syn-model", grades: [
    coverageFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }),
    coverageFileGrade(`${ids[0]}#${T2}`, { score: 71, flags: ["reason:material", `also:${T2}`] }),
    coverageFileGrade(ids[1], { score: 46 }), coverageFileGrade(ids[2], { score: 52 }), coverageFileGrade(ids[3], { score: 140 })] };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_cc", grades: [coverageFileGrade(ids[3])] });
  const trimmed = coverageItem(env, { seen: ago(30 * MIN), excerpt: PAGES[1].excerpt });
  await keep(env, "coverage", trimmed, pageDoc(PAGES[1]), PAGES[1].excerpt, PAGES[1].title);
  coverageItem(env, { seen: ago(20 * MIN), excerpt: "y".repeat(4_900) });
  out["POST /v1/queue/claim (max_chars trims)"] = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_cc_trim", max_chars: 5_000 });
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_cc_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  Object.assign(out, await moreRequests(env, "aux", auxIds[1], acid, "syn_run_cc_aux"));
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: acid, run_id: "syn_run_cc_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0]), auxFileGrade(auxIds[1], { score: 61, band: "borderline" }), auxFileGrade(auxIds[2], { score: 28, band: "reject", flags: ["reason:noise"] })] });
  const hc = await send(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await send(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: (h.items || []).map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) });
  return out;
}

async function replayRoutes(env) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_cc_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNC1", T, "Synthetic golden one", "https://example.com/syn/cc-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNC2", T, "Synthetic golden two", "https://example.com/syn/cc-gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_cc_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_cc_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_cc_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [grade(g1, 52), grade(g2, 93)] });
  return out;
}

const freshEnv = (extra, seen) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra, seen });
async function digests(extra = {}) {
  seq = 0;
  const seen = [];
  const got = await fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv(extra, seen)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
  return { got, seen };
}

function rubricWant() {
  return {
    "/v1/rubric": [200, { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) }],
    [`/v1/rubric/${T}`]: [200, { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] }],
    "/v1/rubric/peers": R.PEERS ? [200, { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS }] : [404, { error: "no peer notes" }],
    "/v1/rubric/aux": R.AUX_RUBRIC ? [200, { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC }] : [503, { error: "aux rubric not built" }],
  };
}

const READ_TABLES = /(?:more_reads|doc_cuts|doc_texts)/;
const MORE_KEYS = (o) => Object.keys(o).filter((k) => k.startsWith("POST /v1/more "));

test("MW-0: every grader route answers the bytes recorded on the base commit, with stored documents and cut rows present", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const { got, seen } = await digests();
  if (process.env.MORE_ROUTE_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "MW-0 (test/more-route-bytes.test.js): status and SHA-256 of each grader route's answer and of POST /v1/more, synthetic rows, recorded on the base commit", digests: got }, null, 1)}
`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), "the same routes");
  for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, route);
  assert.ok(seen.length > 0, "the spy saw the routes' statements");
  assert.deepEqual(seen.filter((q) => READ_TABLES.test(q)), [], "no route reads more_reads or the document tables");
});

test("MW-0: POST /v1/more with a grader or admin token answers the bytes of an unknown path, whatever its body", async () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  const keys = MORE_KEYS(want);
  assert.equal(keys.length, 20, "two pipelines, two roles, five bodies");
  for (const k of keys) {
    assert.match(want[k], /^404 /, k);
    assert.equal(want[k], want[k.replace("POST /v1/more ", "POST /v1/nope ")], k);
  }
});

test("MW-0: with the more switch off or unknown, the same bytes and no statement naming more_reads or the document tables", async () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const extra of SWITCH_VALUES) {
    const { got, seen } = await digests(extra);
    assert.deepEqual(got, want, JSON.stringify(extra));
    assert.deepEqual(seen.filter((q) => READ_TABLES.test(q)), [], JSON.stringify(extra));
  }
});

test("MW-0: the rubric routes equal JSON built from rubric.generated.js", async () => {
  await fixedClock(async () => {
    const env = freshEnv({}, []);
    for (const [p, [status, body]] of Object.entries(rubricWant())) {
      const r = await send(env, "GET", p);
      assert.equal(r.status, status, p);
      assert.equal(r.text, JSON.stringify(body), p);
    }
  });
});
