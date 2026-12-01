// KC-B1: the grader routes answer the same bytes whatever GRADE_CHECKS says. The digests in
// test/fixtures/grade-checks-grader-bytes.json were recorded on this branch's base commit, before the
// shadow checker existed (GRADE_CHECKS_BYTES_RECORD=1 rewrites the file, on the base commit only); every
// later commit re-runs this file unchanged. Each scenario runs three times, with GRADE_CHECKS unset, "off"
// and "shadow", and every run must give the recorded digests. Each digest is the status plus the SHA-256 of
// the response's content-type, cache-control and body text. The rubric routes are compared with JSON built
// from rubric.generated.js, so they hold no stored digest.
// The grade files carry facts, rules and a source passage, malformed facts, quotes that match nothing, a
// grounding envelope and synthetic trap terms taken only from the syn sheets of test/helpers/syn-quotes.js
// (never a bundled sheet's term). Synthetic rows only (example.com, syn_* sources and run ids); stored
// documents are present for the claimed items. Before hashing, two covered tickers picked from the bundled
// covered.json at run time are written TST / TS2, the whole covered list "COVERED" and the bundle's rubric
// versions r-VERSION / a-VERSION. Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every
// request passes a ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import { SYN_SHEETS } from "./helpers/syn-quotes.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/grade-checks-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-10T15:10:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

// Trap terms of the synthetic TST sheet (its "traps:" front-matter lines), never a bundled sheet's.
const SYN_TRAPS = SYN_SHEETS.TST.split("\n").filter((l) => l.includes("rule:")).map((l) => /term: "([^"]+)"/.exec(l)?.[1]).filter(Boolean)
  .flatMap((t) => t.split("|")).flatMap((t) => t.split(" / "));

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

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function coverageItem(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: "syn_src_kc", title: `Synthetic check item ${n}`, published: ago(4 * HOUR), seen: ago(3 * HOUR),
    state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(800 + n, it.source_key, it.ticker, `https://example.com/syn/kc/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function coverageGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_kc_prev", at: ago(2 * HOUR), ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why with $2.5 million', '["reason:material"]', 0.75, 1, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxItem(env, over = {}) {
  const n = ++seq;
  const it = { title: `Synthetic check aux item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_kc_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?, ?)`)
    .run(950 + n, `https://example.com/syn/kc-aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function storedDoc(env, pipeline, itemId, body, excerpt) {
  const doc = Number(env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars,
      bytes, truncated, excerpt_sha, parts_json, body) VALUES ('u1', ?, ?, 'page', 'ok', ?, ?, ?, ?, ?, 0, ?, '{}', ?)`)
    .run(pipeline, itemId, ago(5 * HOUR), sha(body), body.length, body.length, Buffer.byteLength(body), excerpt ? sha(excerpt) : null, body).lastInsertRowid);
  if (excerpt) {
    env.DB.db.prepare(`INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out,
        anchored, cut_any, rebuilt, detail_json) VALUES ('u1', ?, ?, ?, ?, ?, 1, 'page', 2500, ?, ?, 1, 1, 1, '{}')`)
      .run(pipeline, itemId, doc, sha(excerpt), ago(5 * HOUR), body.length, excerpt.length);
  }
  return doc;
}

// --- Scenarios -----------------------------------------------------------------------------------
async function readRoutes(env) {
  const out = {};
  const a = coverageItem(env, { seen: ago(7 * HOUR) }); const ga = coverageGrade(env, a, { score: 44 });
  const b = coverageItem(env, { seen: ago(6 * HOUR) }); coverageGrade(env, b, { score: 86 });
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, 'medium', ?, ?, 'Synthetic label note', ?)")
    .run(a, T, ga, ago(50 * MIN));
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/recent", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")}`] = await send(env, "GET", p);
  }
  return out;
}

const TRAP = (k) => SYN_TRAPS[k % SYN_TRAPS.length];
const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason with orders of $1.4 million", read_source: true,
  confidence: 0.8, flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract",
  why: "Synthetic aux reason, up 12%", reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null,
  covered_ticker: null, ...over });
const ENVELOPE = { v: 1, attempt: 1, sent: 3, held: 0, released: 0, noted: 1, guide: "0123456789ab", refs: { held: [], released: [] } };

async function writeRoutes(env) {
  const out = {};
  const ex0 = `Synthetic excerpt: the depot crews won orders worth $1.4 million … ${TRAP(0)} said the team will ship units next quarter.`;
  const ex1 = `Synthetic excerpt for the second card, naming ${TRAP(1)} and rising 12% on the year.`;
  const ids = [coverageItem(env, { seen: ago(3 * HOUR), excerpt: ex0, title: `Synthetic title ${TRAP(2)}` }),
    coverageItem(env, { seen: ago(2 * HOUR), excerpt: ex1 }), coverageItem(env, { seen: ago(HOUR) })];
  storedDoc(env, "coverage", ids[0], `Synthetic excerpt: the depot crews won orders worth $1.4 million.\n\nA middle part.\n\n${TRAP(0)} said the team will ship units next quarter.`, ex0);
  storedDoc(env, "coverage", ids[1], `Synthetic excerpt for the second card. More text the excerpt left out, worth $3.3 million.`, ex1);
  const auxIds = [auxItem(env, { seen: ago(3 * HOUR), excerpt: "Synthetic aux excerpt: Synthwing sales rose 12% on the year." }), auxItem(env, { seen: ago(2 * HOUR) })];
  storedDoc(env, "aux", auxIds[0], "Synthetic aux page body: Synthwing sales rose 12% on the year, with more than the excerpt.", null);
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_kc", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const file = { claim_id: cid, run_id: "syn_run_kc", model: "syn-model", grades: [
    coverageFileGrade(ids[0], { headline: "Synthetic headline for the first card", tag: "News", magnitude_usd: 1400000,
      facts: [
        { kind: "usd", value: 1400000, quote: "crews won orders worth $1.4 million", src: "excerpt" },
        { kind: "usd", value: 9900000, quote: "orders worth $9.9 million for the depot", src: "excerpt" },
        { kind: "party", value: TRAP(0), quote: `${TRAP(0)} said the team`, src: "excerpt" },
        { kind: "pct", value: 2.8, src: "calc", calc: "ratio_pct", from: [0, 1] },
        { kind: "weird", value: "x", quote: 12, src: "nowhere" },
      ],
      rules: ["core:4.2.1", "floor:order", "sheet:TST:materiality-bases", "not a rule id"],
      sources: [{ url: "https://example.com/syn/kc/page", text: `A synthetic page passage the grader read, naming ${TRAP(3)} and orders worth $1.4 million.` }] }),
    coverageFileGrade(`${ids[0]}#${T2}`, { score: 71, flags: ["reason:material", `also:${T2}`],
      facts: [{ kind: "usd", value: 1400000, quote: "a quote line\nacross two lines", src: "excerpt" }] }),
    coverageFileGrade(ids[1], { score: 46, why: "Synthetic reason, up 12%", facts: "not a list", rules: "not a list", sources: [{ url: "ftp://x", text: "short" }] }),
    coverageFileGrade(ids[2], { score: 140 })], grounding: ENVELOPE };
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (resubmitted)"] = await send(env, "POST", "/v1/grades", file);
  out["POST /v1/grades (400 no claim)"] = await send(env, "POST", "/v1/grades", { run_id: "syn_run_kc", grades: [coverageFileGrade(ids[2])] });
  const auxClaim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_kc_aux", model: "syn-model" });
  out["POST /v1/aux/claim"] = auxClaim;
  const acid = JSON.parse(auxClaim.text).claim_id;
  out["POST /v1/aux/grades"] = await send(env, "POST", "/v1/aux/grades", { claim_id: acid, run_id: "syn_run_kc_aux", model: "syn-model",
    grades: [auxFileGrade(auxIds[0], { facts: [{ kind: "pct", value: 12, quote: "Synthwing sales rose 12% on the year", src: "excerpt" }],
      rules: ["aux:2"], sources: [{ url: "https://example.com/syn/kc/aux-page", text: "A synthetic aux passage that the grader read itself." }] }),
    auxFileGrade(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"], facts: [{ kind: "pct", value: 99, quote: "nothing like this anywhere", src: "page" }] })],
    grounding: { ...ENVELOPE, refs: { held: ["#1"], released: ["x".repeat(60)] } } });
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
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_src_kc_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'Synthetic golden excerpt with orders worth $2.2 million', 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`);
  const g1 = Number(golden.run("SYNK1", T, "Synthetic golden one", "https://example.com/syn/kc-gold/1", "2026-03-03T00:00:00Z", "2026-03-03T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  const g2 = Number(golden.run("SYNK2", T, "Synthetic golden two", "https://example.com/syn/kc-gold/2", "2026-03-04T00:00:00Z", "2026-03-04T01:00:00Z",
    JSON.stringify({ [T]: [70, 90] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_kc_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_kc_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  const grade = (id, score) => ({ item_id: id, score, why: "Synthetic, worth $2.2 million", read_source: true, confidence: 0.7, flags: ["reason:material"],
    facts: [{ kind: "usd", value: 2200000, quote: "golden excerpt with orders worth $2.2 million", src: "excerpt" }] });
  out["POST /v1/replay/grades"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "syn_run_kc_idle",
    rubric_version: c.rubric_version, model: "syn-model", grades: [grade(g1, 52), grade(g2, 93)], grounding: ENVELOPE });
  return out;
}

const SWITCH = { unset: {}, off: { GRADE_CHECKS: "off" }, shadow: { GRADE_CHECKS: "shadow" } };
const freshEnv = (mode) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...SWITCH[mode] });
async function digests(mode) {
  seq = 0;
  return fixedClock(async () => {
    const all = {};
    for (const scenario of [readRoutes, writeRoutes, replayRoutes]) Object.assign(all, await scenario(freshEnv(mode)));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
}

function rubricWant() {
  return {
    "/v1/rubric": [200, { rubric_version: R.RUBRIC_VERSION, core: R.CORE, tickers: Object.keys(R.COMPANIES).sort(), has_peers: Boolean(R.PEERS) }],
    [`/v1/rubric/${T}`]: [200, { rubric_version: R.RUBRIC_VERSION, ticker: T, sheet: R.COMPANIES[T] }],
    "/v1/rubric/peers": R.PEERS ? [200, { rubric_version: R.RUBRIC_VERSION, peers: R.PEERS }] : [404, { error: "no peer notes" }],
    "/v1/rubric/aux": R.AUX_RUBRIC ? [200, { rubric_version: R.AUX_RUBRIC_VERSION, aux: R.AUX_RUBRIC }] : [503, { error: "aux rubric not built" }],
  };
}

test("KC-B1: every grader route answers the bytes recorded on the base commit, with GRADE_CHECKS unset, off and shadow", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  assert.ok(SYN_TRAPS.length >= 3, "synthetic trap terms");
  const unset = await digests("unset");
  if (process.env.GRADE_CHECKS_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "KC-B1 (test/grade-checks-grader-bytes.test.js): status and SHA-256 of each grader route's answer, synthetic rows, recorded on the base commit", digests: unset }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const [mode, got] of [["unset", unset], ["off", await digests("off")], ["shadow", await digests("shadow")]]) {
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes (${mode})`);
    for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} (${mode})`);
  }
});

test("KC-B1: the rubric routes equal JSON built from rubric.generated.js, with GRADE_CHECKS shadow", async () => {
  await fixedClock(async () => {
    const env = freshEnv("shadow");
    for (const [p, [status, body]] of Object.entries(rubricWant())) {
      const r = await send(env, "GET", p);
      assert.equal(r.status, status, p);
      assert.equal(r.text, JSON.stringify(body), p);
    }
  });
});
