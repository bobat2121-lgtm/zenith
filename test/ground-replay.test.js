// The grounding replay wrapper: the replay claim and replay grades routes answer the same bytes and prepare the
// same statements while the claim wrapper, the submit after-hook and the report route land.
//   GW-0: test/fixtures/ground-replay-bytes.json holds, for one synthetic replay (claims empty and full, a pass-2
//         claim, accepted, rejected and resubmitted grades, an envelope, a 400, an admin submit, the finishing
//         submit and the claim after it), the status and SHA-256 of each answer and the SHA-256 of the statements
//         each request prepared (SQL text and bound values, waitUntil work included). It was recorded on the
//         commit before the wrapper existed (GROUND_REPLAY_BYTES_RECORD=1 rewrites it, on that commit only); later
//         commits only compare. GROUND_REPLAY unset, off, OFF and unknown give every recorded digest.
// The Worker runs from a temp copy of worker/src whose covered.json and aux-sources.json are synthetic (TST, TS2),
// so a sync of the real bundle never changes these digests. Synthetic rows only (example.com, syn_* sources and run
// ids). Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx whose
// waitUntil promises are awaited before the next request.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

const SRC = new URL("../worker/src/", import.meta.url);
const FIXTURE = new URL("./fixtures/ground-replay-bytes.json", import.meta.url);
const SYN_COVERED = {
  generated_from: "synthetic",
  tickers: ["TST", "TS2"],
  sources: { syn_tst_news: "TST", syn_ts2_news: "TS2" },
  counterparty: {},
  records: [],
  channels: { syn_tst_news: "direct" },
  media_accounts: {},
};
const SYN_AUX = { generated_from: "synthetic", sources: {}, exclude: {}, register_groups: {} };

// worker/src copied to a temp dir; covered.json and aux-sources.json point at the synthetic maps.
async function loadSynthetic() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-ground-replay-"));
  writeFileSync(join(dir, "covered.json"), JSON.stringify(SYN_COVERED));
  writeFileSync(join(dir, "aux-sources.json"), JSON.stringify(SYN_AUX));
  const own = new Set(["covered.json", "aux-sources.json"]);
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    let code = readFileSync(new URL(f, SRC), "utf8").replace(/from\s+"\.\/([^"]+\.json)"/g, (m, rel) =>
      `from "${own.has(rel) ? pathToFileURL(join(dir, rel)).href : new URL(rel, SRC).href}" with { type: "json" }`);
    if (f === "relations.generated.js") code = 'export const RELATIONS_VERSION = "rel-syn";\nexport const RELATIONS = {"basis":"files","peers":{},"rivals":{},"key_accounts":{}};\n';
    if (f === "calendar.generated.js") code = 'export const CALENDAR_VERSION = "c-syn";\nexport const CALENDAR = [];\n';
    writeFileSync(join(dir, f), code);
  }
  const imp = (n) => import(pathToFileURL(join(dir, n)).href);
  return { worker: (await imp("index.js")).default, R: await imp("rubric.generated.js") };
}
const { worker, R } = await loadSynthetic();

const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => {
  let out = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) out = out.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return out;
};
// The switch values every recorded digest is checked under: unset, off and unknown are all the default.
const DEFAULT_SWITCHES = [{}, { GROUND_REPLAY: "off" }, { GROUND_REPLAY: " OFF " }, { GROUND_REPLAY: "bogus" }, { GROUND_REPLAY: "replay" }];

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

// Every statement the Worker prepares during a request, with the values bound to it, and each batch.
function spy(db) {
  const seen = [];
  const wrap = (stmt, entry) => new Proxy(stmt, {
    get(t, k) {
      if (k === "bind") {
        return (...args) => {
          const e = entry.args === null ? entry : { sql: entry.sql, args: null };
          if (e !== entry) seen.push(e);
          e.args = args;
          return t.bind(...args);
        };
      }
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return {
    seen,
    prepare(sql) { const entry = { sql, args: null }; seen.push(entry); return wrap(db.prepare(sql), entry); },
    batch(stmts) { seen.push({ sql: "batch", args: [stmts.length] }); return db.batch(stmts); },
    exec(sql) { return db.exec(sql); },
    rows: (...a) => db.rows(...a),
    db: db.db,
  };
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader") {
  const init = { method, headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const before = env.DB.seen.length;
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  out.stmts = env.DB.seen.slice(before).map((e) => ({ sql: e.sql, args: e.args }));
  return out;
}

// --- The synthetic replay --------------------------------------------------------------------------
function goldenRow(env, code, title, excerpt, expect, published) {
  return Number(env.DB.db.prepare(`INSERT INTO golden_items (code, class, basis, ticker, source_key, role, affects, title, url, published, first_seen,
      first_seen_rule, excerpt, excerpt_status, admit, expect, ref, note, active, added_at) VALUES (?, 'anchor', 'rule', 'TST', 'syn_src_gold', NULL, NULL, ?, ?, ?, ?,
      'published_plus_1h', ?, 'ok', NULL, ?, NULL, 'Synthetic golden note', 1, ?)`)
    .run(code, title, `https://example.com/syn/gold/${code}`, published, published.replace("T00", "T01"), excerpt, JSON.stringify(expect), ago(DAY)).lastInsertRowid);
}
const grade = (id, score, over = {}) => ({ item_id: id, score, why: "Synthetic reason", read_source: true, confidence: 0.7, flags: ["reason:material"], ...over });
const ENVELOPE = { v: 1, attempt: 1, sent: 1, held: 1, released: 0, noted: 0, guide: "0123456789ab", refs: { held: ["2"], released: [] } };

// The scenario's answers, keyed by request: { key: { status, ct, cc, text, stmts } }.
async function scenario(env) {
  const out = {};
  out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_idle" });
  const g1 = goldenRow(env, "SYNG1", "Synthetic golden one", "Synthetic golden excerpt: orders worth $2.2 million.", { TST: [40, 60] }, "2026-03-03T00:00:00Z");
  const g2 = goldenRow(env, "SYNG2", "Synthetic golden two", "Synthetic golden excerpt: a contract that rose 12% on the year.", { TST: [70, 90] }, "2026-03-04T00:00:00Z");
  const g3 = goldenRow(env, "SYNG3", "Synthetic golden three", "Synthetic golden excerpt with no figure.", { TST: [null, 39], TS2: [null, 39] }, "2026-03-05T00:00:00Z");
  env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  const local = { live: R.RUBRIC_VERSION };
  out["POST /v1/replay/claim (checkout mismatch)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_idle", local: { live: "r-other" } });
  out["POST /v1/replay/claim (busy run)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_unknown", local });
  const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local });
  out["POST /v1/replay/claim"] = rc;
  const c = JSON.parse(rc.text);
  assert.equal(c.items.length, 3, rc.text);
  out["POST /v1/replay/claim (nothing claimable)"] = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local });
  const head = { claim_id: c.claim_id, run_id: "syn_run_idle", rubric_version: c.rubric_version, model: "syn-model" };
  const fileA = { ...head, grades: [grade(g1, 52), grade(g2, 140), grade(999999, 50)], grounding: ENVELOPE };
  out["POST /v1/replay/grades (first, envelope)"] = await send(env, "POST", "/v1/replay/grades", fileA);
  out["POST /v1/replay/grades (first, resubmitted)"] = await send(env, "POST", "/v1/replay/grades", fileA);
  out["POST /v1/replay/grades (400 no claim)"] = await send(env, "POST", "/v1/replay/grades", { run_id: "syn_run_idle", rubric_version: c.rubric_version, grades: [] });
  out["POST /v1/replay/grades (400 no grades)"] = await send(env, "POST", "/v1/replay/grades", { claim_id: c.claim_id });
  out["POST /v1/replay/grades (400 version)"] = await send(env, "POST", "/v1/replay/grades", { ...head, rubric_version: "r-other", grades: [grade(g3, 20)] });
  const fileB = { ...head, grades: [grade(g2, 93), grade(g3, 20), grade(`${g3}#TS2`, 10, { flags: ["reason:out_of_scope"] })] };
  out["POST /v1/replay/grades (second)"] = await send(env, "POST", "/v1/replay/grades", fileB);
  const rc2 = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local });
  out["POST /v1/replay/claim (pass 2)"] = rc2;
  const c2 = JSON.parse(rc2.text);
  assert.equal(c2.items.length, 1, rc2.text);
  out["POST /v1/replay/grades (pass 2, admin)"] = await send(env, "POST", "/v1/replay/grades",
    { claim_id: c2.claim_id, run_id: "syn_run_idle", rubric_version: c2.rubric_version, model: "syn-model", grades: [grade(g2, 80)] }, "admin");
  out["POST /v1/replay/claim (after the verdict)"] = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local });
  out["POST /v1/replay/grades (409 none armed)"] = await send(env, "POST", "/v1/replay/grades", fileB);
  return out;
}

const freshEnv = (extra = {}) => ({ DB: spy(zenithDb()), NEWS: newsDb(), ...TOKENS, ...extra });
async function answersOf(extra = {}, setup = null) {
  return fixedClock(async () => {
    const env = freshEnv(extra);
    if (setup) setup(env);
    const out = await scenario(env);
    return { out, env };
  });
}
const digestOf = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
const stmtsDigest = (stmts) => sha(normalize(JSON.stringify(stmts)));
const recorded = () => JSON.parse(readFileSync(FIXTURE, "utf8"));
function assertBytes(out, label) {
  const want = recorded().digests;
  assert.deepEqual(Object.keys(out).sort(), Object.keys(want).sort(), `the same requests ${label}`);
  for (const [k, d] of Object.entries(want)) assert.equal(digestOf(out[k]), d, `${k} ${label}`);
}
function assertStatements(out, label) {
  const want = recorded().statements;
  for (const [k, d] of Object.entries(want)) assert.equal(stmtsDigest(out[k].stmts), d, `${k} ${label}: the same statements`);
}

test("GW-0: replay claim and grades answer the recorded bytes and prepare the recorded statements with GROUND_REPLAY unset", async () => {
  const { out } = await answersOf();
  assert.equal(JSON.parse(out["POST /v1/replay/claim (after the verdict)"].text).reason, "none_armed");
  if (process.env.GROUND_REPLAY_BYTES_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({
      about: "GW-0 (test/ground-replay.test.js): status and SHA-256 of each replay claim and grades answer, and SHA-256 of the statements it prepared, synthetic rows, recorded before the grounding replay wrapper existed",
      digests: Object.fromEntries(Object.entries(out).map(([k, r]) => [k, digestOf(r)])),
      statements: Object.fromEntries(Object.entries(out).map(([k, r]) => [k, stmtsDigest(r.stmts)])),
    }, null, 1)}\n`);
  }
  assert.ok(Object.keys(recorded().digests).length >= 15, "every replay request is recorded");
  assertBytes(out, "(GROUND_REPLAY unset)");
  assertStatements(out, "(GROUND_REPLAY unset)");
});

test("GW-0: GROUND_REPLAY off, OFF, unknown: the recorded bytes and statements", async () => {
  for (const extra of DEFAULT_SWITCHES.slice(1)) {
    const label = JSON.stringify(extra);
    const { out } = await answersOf(extra);
    assertBytes(out, label);
    assertStatements(out, label);
  }
});

test("GW-0: GROUND_REPLAY on with no arm row: the recorded bytes and statements", async () => {
  for (const extra of [{ GROUND_REPLAY: "on" }, { GROUND_REPLAY: " ON " }]) {
    const label = JSON.stringify(extra);
    const { out } = await answersOf(extra);
    assertBytes(out, label);
    assertStatements(out, label);
  }
});
