// Phase 4 entity tags (W-RA3-8): the grader routes answer the same bytes and prepare the same SQL
// with ENTITY_TAGS unset and with ENTITY_TAGS=on, a synced synthetic registry loaded in both, and,
// with the switch on, the entity tags of the scenario's rows written by the cron stage before the
// routes are called. The scenarios are test/registry-grader-bytes.test.js's (synthetic rows: TST /
// TS2 written for two covered tickers, syn_* sources, example.com URLs), with a fixed clock and
// fixed UUIDs; the titles name synthetic registry entities so that tags exist.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import * as B from "../scripts/registry-bundle.mjs";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { entityTagTick } = await import("../worker/src/tagger.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const BUNDLE = (await B.buildBundle({ pub: B.readPublic(join(FIX, "public")), nm: await B.readNm(join(FIX, "nm")) })).bundle;
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN.find((t) => R.COMPANIES[t]);
const T2 = PLAIN.find((t) => t !== T);
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
function norm(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"');
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}
const sha = (s) => createHash("sha256").update(s).digest("hex");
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

let rowid = 0;
function item(env, over = {}) {
  const n = ++rowid;
  const it = { ticker: T, source_key: "syn_a", title: `synthetic item ${n} on Tstco Innovation`, published: ago(3 * HOUR), nm_first_seen: ago(2 * HOUR), state: "pending", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(n, it.source_key, it.ticker, `https://example.com/c/${n}`, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state,
      it.excerpt ?? null, it.excerpt ? "ok" : null).lastInsertRowid);
}
function grade(env, itemId, over = {}) {
  const g = { ticker: env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker, score: 75, run_id: "run-old", ...over };
  const band = g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, ago(HOUR)).lastInsertRowid);
  if (env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker === g.ticker) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++rowid;
  const it = { title: `synthetic aux item ${n} on Tstbig Robotics`, nm_first_seen: ago(2 * HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_b', 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`)
    .run(n, `https://example.com/a/${n}`, it.title, ago(3 * HOUR), it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
function auxGrade(env, itemId, score, band) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-old', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lbl, ticker, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, ?, ?, 'synthetic note', ?)").run(itemId, lbl, ticker, gradeId, at);

async function reads(env, prep) {
  const out = {};
  const a = item(env, { nm_first_seen: ago(5 * HOUR) }); const ga = grade(env, a, { score: 40 });
  const b = item(env, { nm_first_seen: ago(4 * HOUR) }); const gb = grade(env, b, { score: 85 });
  const c = item(env, { nm_first_seen: ago(3 * HOUR) }); grade(env, c, { score: 95, run_id: "run-x" });
  const gc2 = grade(env, c, { ticker: T2, score: 72, run_id: "run-x" });
  item(env, { nm_first_seen: ago(HOUR) });
  label(env, a, "medium", T, ga, ago(50 * MIN));
  label(env, b, "high", T, gb, ago(40 * MIN));
  label(env, c, "noise", T2, gc2, ago(30 * MIN));
  const x = aux(env, { nm_first_seen: ago(5 * HOUR) }); const gx = auxGrade(env, x, 45, "borderline");
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, label, grade_id, note, created_at) VALUES (?, 'medium', ?, 'synthetic note', ?)").run(x, gx, ago(30 * MIN));
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed, graded) VALUES ('run-x', ?, ?, 3, 2)").run(ago(2 * HOUR), ago(HOUR));
  await prep(env);
  for (const p of ["/v1/labels", `/v1/recent?ticker=${T}`, "/v1/aux/recent", "/v1/aux/labels", "/v1/stats", "/v1/rubric", `/v1/rubric/${T}`, "/v1/rubric/peers", "/v1/rubric/aux"]) {
    out[`GET ${p.replace(T, "TST")}`] = await call(env, "GET", p);
  }
  return out;
}
async function writes(env, prep) {
  const out = {};
  const ids = [item(env, { nm_first_seen: ago(3 * HOUR), excerpt: "synthetic excerpt text" }), item(env, { nm_first_seen: ago(2 * HOUR) })];
  const auxIds = [aux(env, { nm_first_seen: ago(3 * HOUR) })];
  await prep(env);
  const claim = await call(env, "POST", "/v1/queue/claim", { limit: 10, run_id: "run-gb", model: "m" });
  out["POST /v1/queue/claim"] = claim;
  const cid = JSON.parse(claim.text).claim_id;
  const cg = (id, over = {}) => ({ item_id: id, score: 80, why: "synthetic order", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
  out["POST /v1/grades"] = await call(env, "POST", "/v1/grades", { claim_id: cid, run_id: "run-gb", model: "m", grades: [cg(ids[0]), cg(ids[1], { score: 45 })] });
  const ac = await call(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "run-gb-aux", model: "m" });
  out["POST /v1/aux/claim"] = ac;
  out["POST /v1/aux/grades"] = await call(env, "POST", "/v1/aux/grades", { claim_id: JSON.parse(ac.text).claim_id, run_id: "run-gb-aux", model: "m",
    grades: [{ item_id: auxIds[0], entity: "Synthco", score: 75, band: "digest", event_type: "contract", why: "synthetic aux order", reads_through: [],
      flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null }] });
  const hc = await call(env, "POST", "/v1/headlines/claim", { limit: 10 });
  out["POST /v1/headlines/claim"] = hc;
  const h = JSON.parse(hc.text);
  out["POST /v1/headlines"] = await call(env, "POST", "/v1/headlines", { claim_id: h.claim_id,
    headlines: h.items.map((x, k) => ({ kind: x.kind, item_id: x.item_id, headline: `Synthetic headline number ${k + 1} for this card`, tag: "News" })) });
  return out;
}
async function replay(env, prep) {
  const out = {};
  const golden = env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', ?, 'syn_c', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', 'synthetic excerpt', 'ok', NULL, ?, NULL, 'synthetic note', 1, ?)`);
  const g1 = Number(golden.run("G1", T, "synthetic golden 1", "https://example.com/g/1", "2026-01-05T00:00:00Z", "2026-01-05T01:00:00Z",
    JSON.stringify({ [T]: [40, 60] }), ago(DAY)).lastInsertRowid);
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('run-idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  await prep(env);
  assert.equal((await call(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin")).status, 200);
  const rc = await call(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "run-idle", local: { live: R.RUBRIC_VERSION } });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  out["POST /v1/replay/grades"] = await call(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id, run_id: "run-idle", rubric_version: c.rubric_version,
    model: "m", grades: [{ item_id: g1, score: 50, why: "synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] }] });
  return out;
}

function wrapDb(d) {
  const seen = [];
  return { seen, inner: d, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s),
    batch: (stmts) => { seen.push("batch"); return d.batch(stmts); }, prepare(sql) { seen.push(sql); return d.prepare(sql); } };
}
// on: ENTITY_TAGS=on, and the cron stage tags the scenario's rows before its routes are called (the
// stage's own statements are not counted: the wrapper is unwrapped for it).
let tagged = 0;
async function run(on) {
  rowid = 0;
  return frozen(async () => {
    const bodies = {}, sql = [];
    for (const s of [reads, writes, replay]) {
      const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...(on ? { ENTITY_TAGS: "on" } : {}) };
      const r = await call(env, "POST", "/v1/admin/registry", { op: "sync", bundle: BUNDLE, force: true }, "admin");
      assert.equal(r.status, 200, r.text.slice(0, 200));
      // The registry is loaded and cached in this isolate for this DB, as a live tagger or route would.
      assert.equal((await call(env, "GET", "/v1/registry", undefined, "app")).status, 200);
      const prep = async (e) => {
        if (!on) return;
        const wrapped = e.DB;
        e.DB = wrapped.inner;
        try {
          for (let k = 0; k < 10; k++) if (!(await entityTagTick(e, { now: NOW })).ran) break;
        } finally { e.DB = wrapped; }
        tagged += e.DB.rows("SELECT COUNT(*) n FROM item_entities")[0].n;
      };
      env.DB = wrapDb(env.DB);
      Object.assign(bodies, await s(env, prep));
      sql.push(...env.DB.seen);
    }
    return { bodies: Object.fromEntries(Object.entries(bodies).map(([k, r]) => [k, `${r.status} ${sha(norm(r.text))}`])), sql };
  });
}

test("W-RA3-8: every grader route's bytes and SQL are the same with ENTITY_TAGS unset and on, a registry loaded and tags present", async () => {
  assert.ok(T && T2, "two plain covered tickers");
  const off = await run(false);
  assert.equal(tagged, 0);
  const on = await run(true);
  assert.ok(tagged > 0, "the cron stage wrote tags before the routes ran");
  assert.ok(Object.keys(off.bodies).length >= 15 && off.sql.length > 20);
  assert.deepEqual(on.bodies, off.bodies);
  assert.deepEqual(on.sql, off.sql);
  assert.ok(Object.values(off.bodies).every((d) => d.startsWith("200 ")), JSON.stringify(off.bodies));
  assert.ok(!off.sql.some((s) => /item_entities|entity_tag_|entity_ids|entity_edges|universe_entities|registry_/.test(s)), "no registry or tag statement on a grader route");
});
