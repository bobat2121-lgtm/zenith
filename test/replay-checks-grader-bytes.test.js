// RP-B1: the grader routes, replay routes included, answer the same bytes whether or not the replay checks ran.
// The digests in test/fixtures/replay-checks-grader-bytes.json were recorded on this branch's base commit, before
// replayChecks() existed (REPLAY_CHECKS_BYTES_RECORD=1 rewrites the file, on the base commit only); every later
// commit re-runs this file unchanged. After each replay grade submit the scenario calls replayChecks() (from
// grade-checks.js) the way the replay after-hook will: with the replay id from the claim answer, the replay's
// universe, a grounding arm, the request body, a copy of the response and a stub text loader built from the
// golden rows. On the base, where replayChecks() is not exported, that step does nothing. Each scenario runs
// with the switches unset and with GRADE_CHECKS=shadow and GROUND_REPLAY=on, and every run must give the recorded
// digests. Each digest is the status plus the SHA-256 of the response's content-type, cache-control and body
// text. Synthetic rows only (example.com, syn_* sources and run ids). Before hashing, two covered tickers picked
// from the bundled covered.json at run time are written TST / TS2, the whole covered list "COVERED" and the
// bundle's rubric versions r-VERSION / a-VERSION. Fixed clock (mock.timers, Date only) and a fixed
// crypto.randomUUID. Every request passes a ctx whose waitUntil promises are awaited before the next.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const GC = await import("../worker/src/grade-checks.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/replay-checks-grader-bytes.json", import.meta.url);
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-06-24T15:10:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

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
  const it = { ticker: T, title: `Synthetic replay-check item ${n}`, seen: ago(3 * HOUR), state: "pending", excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, 'syn_src_rp', ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(800 + n, it.ticker, `https://example.com/syn/rp/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
const golden = (env, code, title, excerpt, expect) => Number(env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role,
    affects, title, url, published, first_seen, first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at)
    VALUES (?, 'anchor', 'rule', ?, 'syn_src_rp_gold', NULL, NULL, ?, ?, '2026-03-03T00:00:00Z', '2026-03-03T01:00:00Z', 'published_plus_1h', ?, 'ok', NULL, ?, NULL,
    'Synthetic golden note', 1, ?)`)
  .run(code, T, title, `https://example.com/syn/rp-gold/${code}`, excerpt, JSON.stringify(expect), ago(DAY)).lastInsertRowid);

const coverageFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason with orders of $1.4 million", read_source: true,
  confidence: 0.8, flags: ["reason:material"], ...over });

// A stub of the replay text loader: each grade's golden title and excerpt (trust "golden", seen), read straight
// from the test database; a key it cannot place is left out of the Map.
function stubLoader(env) {
  return async (db, { grades }) => {
    const m = new Map();
    for (const g of grades) {
      const row = env.DB.rows("SELECT title, excerpt FROM golden_items WHERE id = ?", g.golden_id)[0];
      if (!row) continue;
      const texts = [{ trust: "golden", kind: "title", sha: sha(row.title), body: row.title, segments: [[0, row.title.length]], seen: 1 }];
      if (row.excerpt) texts.push({ trust: "golden", kind: "excerpt", sha: sha(row.excerpt), body: row.excerpt, segments: [[0, row.excerpt.length]], seen: 1 });
      m.set(g.key, { status: "ok", texts });
    }
    return m;
  };
}

const ARM = { armed_at: ago(DAY), as_of: ago(DAY), docs_max_id: 0, components: ["facts", "rules", "check"], hold: true, control: false };
// What the replay after-hook will do once it exists; nothing on a base without replayChecks().
async function afterHook(env, replayId, body, r) {
  if (typeof GC.replayChecks !== "function") return;
  const universe = env.DB.rows("SELECT universe_id FROM replays WHERE id = ?", replayId)[0]?.universe_id;
  await GC.replayChecks(env, { replay_id: replayId, universe, arm: ARM, body, res: new Response(r.text, { status: r.status, headers: { "content-type": r.ct } }),
    loadTexts: stubLoader(env) });
}

async function readRoutes(env, out, tag) {
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/recent", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats"]) {
    out[`GET ${p.replace(T, "TST")} (${tag})`] = await send(env, "GET", p);
  }
  out[`GET /v1/replay (${tag})`] = await send(env, "GET", "/v1/replay", undefined, "app");
}

async function scenario(env) {
  const out = {};
  coverageItem(env, { excerpt: "Synthetic excerpt: the depot crews won orders worth $1.4 million." });
  const g1 = golden(env, "SYNRP1", "Synthetic golden one", "Synthetic golden excerpt: the depot crews won orders worth $2.2 million this spring.", { [T]: [40, 60] });
  const g2 = golden(env, "SYNRP2", "Synthetic golden two", "Synthetic golden excerpt naming a contract that rose 12% on the year.", { [T]: [70, null], [T2]: [null, 39] });
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_rp_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));

  await readRoutes(env, out, "before");
  const c0 = await send(env, "POST", "/v1/queue/claim", { limit: 5, run_id: "syn_run_rp", model: "syn-model", rubric_version: "r-syn-given" });
  out["POST /v1/queue/claim"] = c0;
  const { claim_id: cid0, items: got0 } = JSON.parse(c0.text);
  out["POST /v1/grades"] = await send(env, "POST", "/v1/grades", { claim_id: cid0, run_id: "syn_run_rp", model: "syn-model",
    grades: got0.map((i) => coverageFileGrade(i.item_id)) });

  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_rp_idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim (first)"] = rc;
  const c = JSON.parse(rc.text);
  assert.ok(c.claim_id && c.replay_id, rc.text);
  const head = { claim_id: c.claim_id, run_id: "syn_run_rp_idle", rubric_version: c.rubric_version, model: "syn-model" };
  const envelope = { v: 1, attempt: 1, sent: 2, held: 0, released: 0, noted: 0, guide: "0123456789ab", refs: { held: [], released: [] } };
  const fileA = { ...head, grades: [
    { item_id: g1, score: 52, why: "Synthetic, orders worth $2.2 million", read_source: true, confidence: 0.7, flags: ["reason:material"],
      headline: "Synthetic replay headline", tag: "News", magnitude_usd: 2200000, rules: ["core:4.2.1", "not a rule id"],
      facts: [{ kind: "usd", value: 2200000, quote: "depot crews won orders worth $2.2 million", src: "excerpt" },
        { kind: "usd", value: 9900000, quote: "orders worth $9.9 million for the depot", src: "excerpt" }] },
    { item_id: 999999, score: 50, why: "Synthetic, not in the claim", read_source: true, confidence: 0.5, flags: ["reason:material"] },
  ], grounding: envelope };
  const fileB = { ...head, grades: [
    { item_id: g2, score: 74, why: "Synthetic, up 12% on the year", read_source: true, confidence: 0.8, flags: ["reason:material"],
      facts: [{ kind: "pct", value: 12, quote: "a contract that rose 12% on the year", src: "excerpt" }] },
    { item_id: `${g2}#${T2}`, score: 30, why: "Synthetic second ticker, nothing to count", read_source: true, confidence: 0.6, flags: ["reason:out_of_scope"] },
  ] };
  for (const [tag, file] of [["first", fileA], ["first, resubmitted", fileA], ["second", fileB], ["second, resubmitted", fileB]]) {
    const r = await send(env, "POST", "/v1/replay/grades", file);
    out[`POST /v1/replay/grades (${tag})`] = r;
    await afterHook(env, c.replay_id, file, r);
  }
  out["POST /v1/replay/grades (400 no claim)"] = await send(env, "POST", "/v1/replay/grades", { run_id: "syn_run_rp_idle", rubric_version: c.rubric_version, grades: [] });
  out["POST /v1/replay/claim (after)"] = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_rp_idle", local: { live: R.RUBRIC_VERSION } });
  await readRoutes(env, out, "after");
  return out;
}

const SWITCH = { unset: {}, on: { GRADE_CHECKS: "shadow", GROUND_REPLAY: "on" } };
const freshEnv = (mode) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...SWITCH[mode] });
async function digests(mode) {
  seq = 0;
  return fixedClock(async () => {
    const all = await scenario(freshEnv(mode));
    return Object.fromEntries(Object.entries(all).map(([k, r]) => [k, `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`]));
  });
}

test("RP-B1: every grader route, replay routes included, answers the bytes recorded on the base commit, whether or not the replay checks ran", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const unset = await digests("unset");
  if (process.env.REPLAY_CHECKS_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "RP-B1 (test/replay-checks-grader-bytes.test.js): status and SHA-256 of each grader route's answer around replay grade submits, synthetic rows, recorded on the base commit; GET /v1/replay re-recorded for evaluation redesign step 3 (its caps)", digests: unset }, null, 1)}\n`);
  }
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")).digests;
  for (const [mode, got] of [["unset", unset], ["on", await digests("on")]]) {
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), `the same routes (${mode})`);
    for (const [route, digest] of Object.entries(want)) assert.equal(got[route], digest, `${route} (${mode})`);
  }
});
