// The grounding replay wrapper: the replay claim and replay grades routes answer the same bytes and prepare the
// same statements while the claim wrapper, the submit after-hook and the report route land.
//   GW-0: test/fixtures/ground-replay-bytes.json holds, for one synthetic replay (claims empty and full, a pass-2
//         claim, accepted, rejected and resubmitted grades, an envelope, a 400, an admin submit, the finishing
//         submit and the claim after it), the status and SHA-256 of each answer and the SHA-256 of the statements
//         each request prepared (SQL text and bound values, waitUntil work included). It was recorded on the
//         commit before the wrapper existed (GROUND_REPLAY_BYTES_RECORD=1 rewrites it, on that commit only); later
//         commits only compare. GROUND_REPLAY unset, off, OFF and unknown give every recorded digest.
//         Evaluation redesign step 2 (sealed copies, the drained tail) changed the statements the replay claim and
//         grades prepare, never an answer: the statements were re-recorded on that branch, the answer digests kept.
// The second-ticker grade names a ticker of letters only: with a digit it used to be refused, and the digests held the
// refusal. Its digests were recorded again on the commit before digits were accepted, so they still compare old with new.
// The Worker runs from a temp copy of worker/src whose covered.json and aux-sources.json are synthetic (TST, TSTX),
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
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

const SRC = new URL("../worker/src/", import.meta.url);
const FIXTURE = new URL("./fixtures/ground-replay-bytes.json", import.meta.url);
const SYN_COVERED = {
  generated_from: "synthetic",
  tickers: ["TST", "TSTX"],
  sources: { syn_tst_news: "TST", syn_ts2_news: "TSTX" },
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
  const g3 = goldenRow(env, "SYNG3", "Synthetic golden three", "Synthetic golden excerpt with no figure.", { TST: [null, 39], TSTX: [null, 39] }, "2026-03-05T00:00:00Z");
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
  const fileB = { ...head, grades: [grade(g2, 93), grade(g3, 20), grade(`${g3}#TSTX`, 10, { flags: ["reason:out_of_scope"] })] };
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
      about: "GW-0 (test/ground-replay.test.js): status and SHA-256 of each replay claim and grades answer, and SHA-256 of the statements it prepared, synthetic rows, recorded before the grounding replay wrapper existed; statements re-recorded for evaluation redesign steps 2 and 3",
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

// The only statements GROUND_REPLAY=on adds with no arm row, written out: the arm read on a non-empty replay claim;
// after a replay grades answer with status 200 and a claim id, the replay of the claim and then the arm read.
const ARM_READ = "SELECT components, hold, control, armed_at, as_of, docs_max_id FROM replay_ground_arms WHERE replay_id = ?1";
const CLAIM_LOOKUP = "SELECT q.replay_id, r.universe_id FROM replay_queue q JOIN replays r ON r.id = q.replay_id WHERE q.claim_id = ?1 LIMIT 1";
const ADDED = {
  "POST /v1/replay/claim": ["arm"],
  "POST /v1/replay/claim (pass 2)": ["arm"],
  "POST /v1/replay/grades (first, envelope)": ["lookup", "arm"],
  "POST /v1/replay/grades (first, resubmitted)": ["lookup", "arm"],
  "POST /v1/replay/grades (second)": ["lookup", "arm"],
  "POST /v1/replay/grades (pass 2, admin)": ["lookup", "arm"],
};

test("GW-0: GROUND_REPLAY on with no arm row: the recorded bytes; the only added statements are the arm and claim-id reads", async () => {
  for (const extra of [{ GROUND_REPLAY: "on" }, { GROUND_REPLAY: " ON " }]) {
    const label = JSON.stringify(extra);
    const { out } = await answersOf(extra);
    assertBytes(out, label);
    const want = recorded().statements;
    for (const [k, r] of Object.entries(out)) {
      const added = ADDED[k] || [];
      const tail = r.stmts.slice(r.stmts.length - added.length);
      const body = JSON.parse(r.text);
      const replayId = k.startsWith("POST /v1/replay/claim") ? body.replay_id : null;
      assert.deepEqual(tail.map((s) => s.sql), added.map((a) => (a === "arm" ? ARM_READ : CLAIM_LOOKUP)), `${k} ${label}: the added statements, last`);
      for (const s of tail) {
        assert.equal(s.args.length, 1, `${k} ${label}: one bound value`);
        if (s.sql === ARM_READ && replayId) assert.equal(s.args[0], replayId, `${k}: the claim's replay`);
      }
      assert.equal(stmtsDigest(r.stmts.slice(0, r.stmts.length - added.length)), want[k], `${k} ${label}: the recorded statements before them`);
    }
  }
});

// --- The wrapper, the after-hook and the report (synthetic rows; the arm row is written straight into its table) ---
hookJsonImports();
const GR = await import("../worker/src/ground-replay.js");
const TT = await import("../worker/src/trust-texts.js");
const REPLAY = await import("../worker/src/replay.js");
const GC = await import("../worker/src/grade-checks.js");
const RX = await import("../worker/src/raise-examples.js");

const LOCAL = () => ({ live: R.RUBRIC_VERSION });
const EXCERPTS = ["Synthetic golden excerpt: the depot crews won orders worth $2.2 million this spring.",
  "Synthetic golden excerpt: a contract that rose 12% on the year.", "Synthetic golden excerpt with no figure."];
function seedReplayItems(env) {
  const ids = [
    goldenRow(env, "SYNA1", "Synthetic golden one", EXCERPTS[0], { TST: [40, 60] }, "2026-03-03T00:00:00Z"),
    goldenRow(env, "SYNA2", "Synthetic golden two", EXCERPTS[1], { TST: [70, 90] }, "2026-03-04T00:00:00Z"),
    goldenRow(env, "SYNA3", "Synthetic golden three", EXCERPTS[2], { TST: [null, 39] }, "2026-03-05T00:00:00Z"),
  ];
  env.DB.db.prepare("INSERT OR IGNORE INTO runs (id, started_at, last_seen_at, claimed) VALUES ('syn_run_idle', ?, ?, 0)").run(ago(MIN), ago(MIN));
  return ids;
}
// A usable golden document of a golden item (rebuilt, the excerpt's hash). Returns its id.
function goldenDoc(env, goldenId, excerpt, origin = "store", universe = "u1") {
  const body = `${excerpt}\n\nSynthetic stored body with more figures: 4 units and 7 units and a long tail of text for the windows.`;
  return Number(env.DB.db.prepare(`INSERT INTO golden_docs (universe_id, golden_id, source_kind, origin, from_doc_id, captured_at, sha, full_chars, chars, bytes,
      truncated, excerpt_sha, rebuilt, cut_json, parts_json, body) VALUES (?, ?, 'page', ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, '{}', ?)`)
    .run(universe, goldenId, origin, origin === "store" ? 1 : null, ago(DAY), sha(body), body.length, body.length, Buffer.byteLength(body), sha(excerpt),
      JSON.stringify({ chars_in: excerpt.length, figs_out: 2, anchored: 1, sent_long: 1, tail_sections: 0, rebuilt: 1, items_out_list: [] }), body).lastInsertRowid);
}
function armRow(env, replayId, { components = [], hold = 1, control = 0, reference = "syn-reference", docsMaxId = 0 } = {}) {
  env.DB.db.prepare(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, series_of, as_of, docs_max_id, sigma, docs, armed_at)
      VALUES (?, 'u1', ?, ?, ?, ?, NULL, ?, ?, NULL, 0, ?)`).run(replayId, JSON.stringify(components), hold, control, control ? null : reference, ago(DAY), docsMaxId, ago(DAY));
}
async function armBaseline(env) {
  const armed = await send(env, "POST", "/v1/admin/replay", { action: "arm", kind: "baseline" }, "admin");
  assert.equal(armed.status, 200, armed.text);
  return JSON.parse(armed.text).replay_id;
}
const itemRows = (env) => env.DB.rows("SELECT replay_id, claim_id, golden_id, pass, universe_id, parts_json, status_json, cut_status, cut_doc, raise_ids FROM replay_ground_items ORDER BY id");

test("GW-3, GW-11: a claim with an arm gets the cut line, then the raises, then the banner last; one item row per claimed item", async () => {
  await fixedClock(async () => {
    const env = freshEnv({ GROUND_REPLAY: "on" });
    const ids = seedReplayItems(env);
    const doc = goldenDoc(env, ids[0], EXCERPTS[0]);
    const replayId = await armBaseline(env);
    armRow(env, replayId, { components: ["cut", "more", "raises", "facts", "check"], docsMaxId: doc });
    const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: LOCAL() });
    assert.equal(rc.status, 200, rc.text);
    const body = JSON.parse(rc.text);
    assert.deepEqual(Object.keys(body), ["claim_id", "replay_id", "rubric_version", "kind", "lease_minutes", "items", "remaining", "owner_raises", "grounding"]);
    assert.deepEqual(body.grounding, { v: 1, parts: ["cut", "more", "raises", "facts"], check: "hold" });
    for (const it of body.items) {
      assert.deepEqual(Object.keys(it).slice(0, -1), ["item_id", "ticker", "source_key", "role", "affects", "title", "url", "published", "first_seen",
        "seen_after_days", "admit", "record", "excerpt", "excerpt_status"], "claimItem keys unchanged, cut last");
      assert.equal(Object.keys(it).at(-1), "cut");
    }
    const byId = new Map(body.items.map((i) => [i.item_id, i]));
    assert.equal(byId.get(ids[0]).cut.status, "ok");
    assert.equal(byId.get(ids[0]).cut.doc, doc);
    assert.equal(byId.get(ids[0]).cut.more, 1);
    assert.equal(byId.get(ids[1]).cut.status, "none");
    // Order: the arm, the golden document read, then the raise pool read, then the item rows (after the response).
    const sql = rc.stmts.map((s) => s.sql);
    const at = (re) => sql.findIndex((s) => re.test(s));
    assert.ok(at(/FROM golden_docs/) > at(/FROM replay_ground_arms/), "the arm first");
    assert.ok(at(/FROM raise_examples/) > at(/FROM golden_docs/), "raises after the cut line");
    assert.ok(at(/INSERT INTO replay_ground_items/) > at(/FROM raise_examples/), "item rows last");
    const rows = itemRows(env);
    assert.equal(rows.length, 3, "one row per claimed item");
    for (const r of rows) {
      assert.equal(r.replay_id, replayId);
      assert.equal(r.claim_id, body.claim_id);
      assert.equal(r.pass, 1);
      assert.equal(r.universe_id, "u1");
      assert.equal(r.parts_json, JSON.stringify(["cut", "more", "raises", "facts"]));
      assert.deepEqual(JSON.parse(r.status_json), { cut: "ok", more: "ok", raises: "ok" }, "keyed by the listed cut, more and raises only");
      assert.equal(r.raise_ids, null);
      assert.equal(r.cut_status, byId.get(r.golden_id).cut.status);
      assert.equal(r.cut_doc, r.golden_id === ids[0] ? doc : null);
    }
  });
});

test("GW-3: a non-grounding replay with GROUND_REPLAY on gains only the arm read; a control arm serves the plain bytes and records its items", async () => {
  const run = (extra, arm) => fixedClock(async () => {
    const env = freshEnv(extra);
    seedReplayItems(env);
    const replayId = await armBaseline(env);
    if (arm) armRow(env, replayId, arm);
    const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: LOCAL() });
    return { rc, rows: itemRows(env) };
  });
  const plain = await run({});
  const on = await run({ GROUND_REPLAY: "on" });
  assert.equal(on.rc.text, plain.rc.text);
  assert.deepEqual(on.rc.stmts.slice(0, -1), plain.rc.stmts);
  assert.equal(on.rc.stmts.at(-1).sql, ARM_READ);
  const control = await run({ GROUND_REPLAY: "on" }, { control: 1, hold: 0, components: [] });
  assert.equal(control.rc.text, plain.rc.text, "a control arm: today's bytes");
  assert.equal(control.rows.length, 3);
  for (const r of control.rows) {
    assert.equal(r.parts_json, "[]");
    assert.equal(r.status_json, "{}");
    assert.equal(r.cut_status, null);
  }
  const frame = await run({ GROUND_REPLAY: "on" }, { components: ["frame"], hold: 0 });
  assert.deepEqual(JSON.parse(frame.rc.text).grounding, { v: 1, parts: [] });
  assert.equal(frame.rows.length, 3);
  const off = await run({ GROUND_REPLAY: "off" }, { components: ["facts"] });
  assert.equal(off.rc.text, plain.rc.text, "an arm row with the switch off: today's bytes");
  assert.deepEqual(off.rc.stmts, plain.rc.stmts, "and today's statements");
  assert.equal(off.rows.length, 0);
});

test("GW-11: a throwing item insert changes no byte of the decorated answer; a hanging arm read serves today's answer", async () => {
  const run = (failInsert) => fixedClock(async () => {
    const env = freshEnv({ GROUND_REPLAY: "on" });
    seedReplayItems(env);
    const replayId = await armBaseline(env);
    armRow(env, replayId, { components: ["facts", "rules"] });
    if (failInsert) {
      const batch = env.DB.batch;
      env.DB.batch = (stmts) => { if (env.DB.seen.at(-1)?.sql === GR.ITEM_SQL) throw new TypeError("synthetic"); return batch(stmts); };
    }
    const warn = mock.method(console, "warn", () => {});
    try {
      const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: LOCAL() });
      return { rc, rows: itemRows(env), warns: warn.mock.calls.map((c) => c.arguments) };
    } finally { warn.mock.restore(); }
  });
  const ok = await run(false);
  const bad = await run(true);
  assert.equal(bad.rc.status, 200);
  assert.equal(bad.rc.text, ok.rc.text);
  assert.deepEqual(JSON.parse(bad.rc.text).grounding, { v: 1, parts: ["facts", "rules"] });
  assert.equal(ok.rows.length, 3);
  for (const r of ok.rows) assert.equal(r.status_json, "{}", "an arm listing none of cut, more and raises");
  assert.equal(bad.rows.length, 0);
  assert.deepEqual(bad.warns, [["grounding replay unavailable", "items", "TypeError"]]);
  const out = { claim_id: "syn-claim", replay_id: "syn-replay", items: [{ item_id: 1 }] };
  const hung = { prepare: () => ({ bind: () => ({ first: () => new Promise(() => {}) }) }) };
  assert.equal(await GR.groundReplayClaim({ GROUND_REPLAY: "on", DB: hung }, out, { waitUntil() {} }, { ms: 20 }), out);
});

test("GW-11: a failing cut read and a failing raise pool are recorded as unavailable; the served raise ids are recorded", async () => {
  const quiet = mock.method(console, "warn", () => {});
  const failed = await fixedClock(async () => {
    const env = freshEnv({ GROUND_REPLAY: "on" });
    const ids = seedReplayItems(env);
    const doc = goldenDoc(env, ids[0], EXCERPTS[0]);
    const replayId = await armBaseline(env);
    armRow(env, replayId, { components: ["cut", "more", "raises", "facts"], docsMaxId: doc });
    const prep = env.DB.prepare;
    env.DB.prepare = (q) => { if (/FROM (golden_docs|raise_examples)\b/.test(q)) throw new TypeError("synthetic"); return prep(q); };
    const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: LOCAL() });
    return { rc, rows: itemRows(env) };
  }).finally(() => quiet.mock.restore());
  assert.equal(failed.rc.status, 200, failed.rc.text);
  const body = JSON.parse(failed.rc.text);
  assert.ok(!("owner_raises" in body), "no raise block served");
  for (const it of body.items) assert.deepEqual(it.cut, { status: "unavailable" });
  assert.equal(failed.rows.length, 3);
  for (const r of failed.rows) {
    assert.deepEqual(JSON.parse(r.status_json), { cut: "unavailable", more: "unavailable", raises: "unavailable" });
    assert.equal(r.cut_status, "unavailable");
    assert.equal(r.cut_doc, null);
    assert.equal(r.raise_ids, null);
    assert.equal(r.parts_json, JSON.stringify(body.grounding.parts));
  }
  // A kept raise of the claimed company, kept before the arm's as_of: its id is recorded on the items it was served on.
  const served = await fixedClock(async () => {
    const env = freshEnv({ GROUND_REPLAY: "on" });
    seedReplayItems(env);
    const card = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
        state, attempts) VALUES (70001, 'syn_src_a', 'TST', 'https://example.com/syn/raised/1', 'Synthetic raised card', ?, NULL, ?, 1, ?, 'graded', 0)`)
      .run(ago(5 * DAY), ago(5 * DAY), ago(5 * DAY)).lastInsertRowid);
    const fb = Number(env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, note, created_at) VALUES (?, 'high', 'TST', 'Synthetic note', ?)")
      .run(card, ago(4 * DAY)).lastInsertRowid);
    env.DB.db.prepare(RX.RAISE_SQL.insert).run("u1", "coverage", fb, card, "TST", null, "syn_src_a", "contract", "high", 90, 1, 45, "borderline", 45, null,
      "Synthetic raised title", ago(4 * DAY), ago(3 * DAY), 1);
    const raiseId = Number(env.DB.rows("SELECT id FROM raise_examples WHERE feedback_id = ?", fb)[0].id);
    const replayId = await armBaseline(env);
    armRow(env, replayId, { components: ["raises"] });
    const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: LOCAL() });
    return { rc, rows: itemRows(env), raiseId };
  });
  const sb = JSON.parse(served.rc.text);
  assert.deepEqual(sb.owner_raises.examples.map((e) => e.id), [served.raiseId], served.rc.text);
  const byGolden = new Map(sb.items.map((it) => [it.item_id, it]));
  assert.equal(served.rows.length, 3);
  for (const r of served.rows) {
    assert.deepEqual(JSON.parse(r.status_json), { raises: "ok" });
    const ids = byGolden.get(r.golden_id).owner_raises?.ids;
    assert.equal(r.raise_ids, Array.isArray(ids) && ids.length ? JSON.stringify(ids) : null, "the raise ids as served");
  }
  assert.ok(served.rows.some((r) => r.raise_ids === JSON.stringify([served.raiseId])), "the served raise id is recorded");
});

// A replay with an arm, claimed and graded through the Worker; the last submit finishes the replay.
async function gradedArm(extra, { arm = { components: ["facts", "rules", "check"] }, setup } = {}) {
  return fixedClock(async () => {
    const env = freshEnv(extra);
    if (setup) setup(env);
    const ids = seedReplayItems(env);
    const replayId = await armBaseline(env);
    if (arm) armRow(env, replayId, arm);
    const rc = await send(env, "POST", "/v1/replay/claim", { limit: 10, run_id: "syn_run_idle", local: LOCAL() });
    const c = JSON.parse(rc.text);
    const head = { claim_id: c.claim_id, run_id: "syn_run_idle", rubric_version: c.rubric_version, model: "syn-model" };
    const fileA = { ...head, grades: [grade(ids[0], 52, { why: "Synthetic, orders worth $2.2 million",
      facts: [{ kind: "usd", value: 2200000, quote: "the depot crews won orders worth $2.2 million", src: "excerpt" }] })], grounding: ENVELOPE };
    const a = await send(env, "POST", "/v1/replay/grades", fileA);
    const b = await send(env, "POST", "/v1/replay/grades", { ...head, grades: [grade(ids[1], 80), grade(ids[2], 20)] });
    return { env, replayId, claimId: c.claim_id, a, b, ids, fileA };
  });
}
const strip = (r) => ({ status: r.status, ct: r.ct, cc: r.cc, text: r.text });
const countOf = (env, table) => env.DB.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;

test("GW-4, GW-14: a submit with an arm writes one envelope row and one check row per accepted grade, the answers unchanged", async () => {
  const plain = await gradedArm({ GROUND_REPLAY: "on" }, { arm: null });
  const armed = await gradedArm({ GROUND_REPLAY: "on" });
  assert.deepEqual(strip(armed.a), strip(plain.a));
  assert.deepEqual(strip(armed.b), strip(plain.b));
  assert.equal(JSON.parse(armed.b.text).status, "done", "the last submit finished the replay");
  const subs = armed.env.DB.rows("SELECT pipeline, replay_id, claim_id, guide, universe_id FROM ground_submits").map((r) => ({ ...r }));
  assert.deepEqual(subs, [{ pipeline: "replay", replay_id: armed.replayId, claim_id: armed.claimId, guide: "0123456789ab", universe_id: "u1" }]);
  const checks = armed.env.DB.rows("SELECT replay_id, golden_id, pass FROM replay_checks ORDER BY golden_id");
  assert.deepEqual(checks.map((r) => [r.replay_id, r.golden_id, r.pass]), armed.ids.map((id) => [armed.replayId, id, 1]),
    "one row per accepted grade, the last submit's included although the replay is no longer armed");
  // No arm row, or the switch off: nothing is written, and with the switch off the hook prepares nothing.
  assert.equal(countOf(plain.env, "ground_submits") + countOf(plain.env, "replay_checks"), 0);
  const off = await gradedArm({});
  assert.equal(countOf(off.env, "ground_submits") + countOf(off.env, "replay_checks"), 0);
  assert.ok(!off.env.DB.seen.some((s) => s.sql === CLAIM_LOOKUP || s.sql === ARM_READ), "switch off: no statement of the hook");
  // A claim id in no queue row: the lookup only, nothing written.
  const env = armed.env;
  const pending = [];
  const before = env.DB.seen.length;
  GR.groundReplayAfter(env, { waitUntil: (p) => pending.push(p) }, { claim_id: "00000000-0000-4000-8000-0000000000ff", grades: [], grounding: ENVELOPE },
    new Response(JSON.stringify({ accepted: 0, rejected: [], results: [] }), { status: 200 }));
  await Promise.all(pending);
  assert.deepEqual(env.DB.seen.slice(before).map((s) => s.sql), [CLAIM_LOOKUP], "an unknown claim: the lookup only");
  assert.equal(countOf(env, "ground_submits"), 1);
});

test("GW-14: the claim-id lookup reads replay_queue by its claim_id index (0056) and replays by primary key", () => {
  const db = zenithDb();
  const plan = db.rows(`EXPLAIN QUERY PLAN ${GR.LOOKUP_SQL}`, "x").map((r) => r.detail).join(" | ");
  assert.match(plan, /SEARCH q USING INDEX replay_queue_claim \(claim_id=\?\)/, "step 3: no scan, however many tests are kept");
  assert.match(plan, /SEARCH r USING INDEX sqlite_autoindex_replays_1 \(id=\?\)/);
  const own = db.rows(`EXPLAIN QUERY PLAN ${REPLAY.CLAIM_LOOKUP_SQL}`, "x").map((r) => r.detail).join(" | ");
  assert.match(own, /USING (COVERING )?INDEX replay_queue_claim \(claim_id=\?\)/, "the submit's own lookup too");
  assert.equal(GR.LOOKUP_SQL, CLAIM_LOOKUP);
});

test("GW-4: a failing text read never gives a verified fact; a hanging database is released by the 5,000 ms timer", async () => {
  const quiet = mock.method(console, "warn", () => {});
  const armed = await gradedArm({ GROUND_REPLAY: "on" }, { setup: (env) => {
    const prep = env.DB.prepare;
    env.DB.prepare = (q) => { if (q === TT.REPLAY_GOLDEN_SQL) throw new TypeError("synthetic"); return prep(q); };
  } }).finally(() => quiet.mock.restore());
  const plain = await gradedArm({ GROUND_REPLAY: "on" }, { arm: null });
  assert.deepEqual(strip(armed.a), strip(plain.a));
  const rows = armed.env.DB.rows("SELECT detail_json FROM replay_checks");
  assert.equal(rows.length, 3);
  const grader = rows.flatMap((r) => (JSON.parse(r.detail_json).facts || []).filter((f) => f.origin === "grader"));
  assert.ok(grader.length >= 1);
  for (const f of grader) assert.ok(!/^verified/.test(f.verdict), f.verdict);
  // A check that cannot run (its text fold stopped by a spent budget) gives every grader fact "error", never "verified".
  const loaded = await gradedArm({ GROUND_REPLAY: "on" });
  const env = loaded.env;
  const runs = [];
  const deps = { replayChecks: async (e, args) => { const r = await GC.replayChecks(e, args, { budgetMs: -1 }); runs.push(r); return r; } };
  const pending = [];
  GR.groundReplayAfter(env, { waitUntil: (p) => pending.push(p) }, loaded.fileA, new Response(loaded.a.text, { status: 200 }), { deps });
  await Promise.all(pending);
  assert.equal(runs.length, 1);
  // The grade with a quoted fact (whose quote the excerpt holds, verified in the run above): "error" now.
  assert.deepEqual(runs[0].grades.map((g) => [g.golden_id, g.verdicts]), [[loaded.ids[0], ["error"]]]);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const hung = { prepare: () => ({ bind: () => ({ first: () => new Promise(() => {}) }) }) };
    const pending = [];
    const res = new Response('{"accepted":1}', { status: 200, headers: { "content-type": "application/json; charset=utf-8" } });
    GR.groundReplayAfter({ GROUND_REPLAY: "on", DB: hung }, { waitUntil: (p) => pending.push(p) }, { claim_id: "syn-claim" }, res);
    assert.equal(pending.length, 1);
    let settled = false;
    pending[0].then(() => { settled = true; });
    mock.timers.tick(4_999);
    await null;
    assert.equal(settled, false);
    mock.timers.tick(1);
    await pending[0];
    assert.equal(settled, true);
    assert.equal(await res.text(), '{"accepted":1}');
  } finally { mock.timers.reset(); }
});

test("GW-15: the hook passes the looked-up universe to replayChecks and recordEnvelope, and the replay text loader itself", async () => {
  const env = { GROUND_REPLAY: "on", DB: zenithDb() };
  env.DB.db.prepare("INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items, universe_id) VALUES ('syn-rp1', 'r-syn', 'r-syn', 'baseline', 'full', 'done', ?, 1, 'u_syn')").run(ago(DAY));
  env.DB.db.prepare("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id) VALUES ('syn-rp1', 7, 1, 'graded', 'syn-claim-1')").run();
  env.DB.db.prepare(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at)
      VALUES ('syn-rp1', 'u_syn', '["facts"]', 0, 0, 'syn-ref', ?, 3, ?)`).run(ago(DAY), ago(DAY));
  const calls = [];
  const deps = {
    recordEnvelope: async (...a) => { calls.push(["envelope", ...a]); },
    replayChecks: async (...a) => { calls.push(["checks", ...a]); },
  };
  const body = { claim_id: "syn-claim-1", grades: [] };
  const res = new Response("{}", { status: 200 });
  const pending = [];
  GR.groundReplayAfter(env, { waitUntil: (p) => pending.push(p) }, body, res, { deps });
  await Promise.all(pending);
  assert.deepEqual(calls.map((c) => c[0]), ["envelope", "checks"], "the envelope first, then the checks");
  assert.deepEqual(calls[0].slice(1), [env, "replay", body, { replay_id: "syn-rp1", universe: "u_syn" }]);
  const args = calls[1][2];
  assert.deepEqual(Object.keys(args), ["replay_id", "universe", "arm", "body", "res", "loadTexts"]);
  assert.equal(args.replay_id, "syn-rp1");
  assert.equal(args.universe, "u_syn");
  assert.equal(args.loadTexts, TT.loadTrustSetsReplay, "the replay text loader itself");
  assert.equal(args.body, body);
  assert.notEqual(args.res, res, "a clone of the answer");
  assert.deepEqual(args.arm, { armed_at: ago(DAY), as_of: ago(DAY), docs_max_id: 3, components: ["facts"], hold: false, control: false });
  // A 409, a missing claim id, a non-string claim id, an 81-char claim id: nothing is scheduled.
  for (const [b, r] of [[body, new Response("{}", { status: 409 })], [{ grades: [] }, res], [{ claim_id: 5 }, res], [{ claim_id: "x".repeat(81) }, res]]) {
    const p = [];
    GR.groundReplayAfter(env, { waitUntil: (x) => p.push(x) }, b, r, { deps });
    assert.equal(p.length, 0);
  }
});

// --- The report ----------------------------------------------------------------------------------
function reportFixture(env) {
  const ins = (sql, ...a) => env.DB.db.prepare(sql).run(...a);
  const g = seedReplayItems(env);
  const replay = (id, status) => ins(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items, summary)
      VALUES (?, 'r-syn', 'r-syn', 'baseline', 'full', ?, ?, 3, ?)`, id, status, ago(2 * DAY),
    JSON.stringify({ verdict: status, reasons: ["G2 shift -3.0", "R3b report misses 3 > 2: SYNA1"], review: ["guides_differ"],
      report_only: { R2: ["SYNA2"] }, misses: ["SYNA2"], regressions: [], live_agreement: { live: [{ pair: "SYNA1", delta: 2 }], confirm: [{ pair: "SYNA2", delta: 4 }] }, warn: null }));
  replay("syn-ref", "done");
  replay("syn-var", "failed");
  ins(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at)
      VALUES ('syn-ref', 'u1', '[]', 0, 1, NULL, ?, 0, ?)`, ago(2 * DAY), ago(2 * DAY));
  const d1 = goldenDoc(env, g[0], EXCERPTS[0], "store");
  const d2 = goldenDoc(env, g[1], EXCERPTS[1], "read");
  goldenDoc(env, g[2], "Synthetic older excerpt", "read"); // another excerpt's document: not usable
  ins(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at)
      VALUES ('syn-var', 'u1', '["cut","more","facts","check"]', 1, 0, 'syn-ref', ?, ?, ?)`, ago(2 * DAY), Math.max(d1, d2) + 5, ago(2 * DAY));
  const grade1 = (rid, gid, score) => ins("INSERT INTO replay_grades (replay_id, golden_id, ticker, pass, score, band, graded_at) VALUES (?, ?, 'TST', 1, ?, 'digest', ?)", rid, gid, score, ago(DAY));
  grade1("syn-ref", g[0], 60); grade1("syn-ref", g[1], 80); grade1("syn-ref", g[2], 30);
  grade1("syn-var", g[0], 62); grade1("syn-var", g[1], 71); grade1("syn-var", g[2], 25);
  // Two claims served a banner; the first sent no envelope; the second sent two, with two guide values.
  for (const [gid, claim] of [[g[0], "syn-c1"], [g[1], "syn-c2"], [g[2], "syn-c2"]]) {
    ins("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id) VALUES ('syn-var', ?, 1, 'graded', ?)", gid, claim);
    ins(`INSERT INTO replay_ground_items (universe_id, replay_id, claim_id, golden_id, pass, at, parts_json, status_json, cut_status, cut_doc, raise_ids)
        VALUES ('u1', 'syn-var', ?, ?, 1, ?, '["cut","more","facts"]', ?, ?, ?, ?)`, claim, gid, ago(DAY),
      JSON.stringify({ cut: gid === g[2] ? "unavailable" : "ok", more: "ok", facts: "ok", check: "ok" }), gid === g[2] ? "unavailable" : "ok", gid === g[0] ? d1 : null,
      gid === g[1] ? "[11,12]" : null);
  }
  for (const guide of ["aaaaaaaaaaaa", "bbbbbbbbbbbb"]) {
    ins(`INSERT INTO ground_submits (universe_id, pipeline, run_id, claim_id, at, attempt, sent, held, released, noted, refs_json, guide, replay_id)
        VALUES ('u1', 'replay', 'syn_run', 'syn-c2', ?, 1, 2, 1, 0, 1, NULL, ?, 'syn-var')`, ago(DAY), guide);
  }
  // An envelope of another replay: never counted for this one.
  ins(`INSERT INTO ground_submits (universe_id, pipeline, run_id, claim_id, at, attempt, sent, held, released, noted, refs_json, guide, replay_id)
      VALUES ('u1', 'replay', 'syn_run', 'syn-c1', ?, 1, 9, 9, 9, 9, NULL, 'cccccccccccc', 'syn-ref')`, ago(DAY));
  ins(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, reason, replay_id, pass, doc_id, win, start_at, end_at, chars, text_sha)
      VALUES ('u1', 'replay', ?, 'syn-c2', 'grader', ?, 'window', 'served', NULL, 'syn-var', 1, ?, 1, 0, 40, 40, ?)`, g[1], ago(DAY), d2, sha("w"));
  ins(`INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, via, at, mode, outcome, reason, replay_id, pass, doc_id, win, start_at, end_at, chars, text_sha)
      VALUES ('u1', 'replay', ?, 'syn-c2', 'grader', ?, 'map', 'refused', 'item_cap', 'syn-var', 1, NULL, NULL, NULL, NULL, 0, NULL)`, g[2], ago(DAY));
  const check = (gid, facts, ok, seen, offpage, none, flags) => ins(`INSERT INTO replay_checks (universe_id, replay_id, golden_id, ticker, pass, v, at, score, sent_facts,
      figures, figures_ok, figures_auto, figures_seen, facts, facts_ok, facts_bad, facts_grader, facts_offpage, facts_seen, facts_none, entity, mag_set, rules, rules_unknown, flags_json, detail_json)
      VALUES ('u1', 'syn-var', ?, 'TST', 1, 1, ?, 50, 1, 2, 1, 0, 1, ?, ?, 0, ?, ?, ?, ?, 'named', 0, 1, 0, ?, '{}')`, gid, ago(DAY), facts, ok, facts, offpage, seen, none, JSON.stringify(flags));
  check(g[0], 3, 2, 1, 3, 1, ["facts_missing", "figure_unquoted:2"]);
  check(g[1], 2, 2, 2, 1, 0, []);
  return g;
}
function keysDeep(v, out = new Set()) {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysDeep(x, out); }
  return out;
}

test("GW-9: GET /v1/admin/replay-ground is admin only, 400 for a bad id, 404 for an unknown replay, and holds no text key", async () => {
  await fixedClock(async () => {
    const env = freshEnv();
    reportFixture(env);
    const path = "/v1/admin/replay-ground?replay_id=syn-var";
    const anon = await worker.fetch(new Request(`https://zenith.example.com${path}`), env, { waitUntil() {} });
    assert.equal(anon.status, 401);
    assert.equal((await send(env, "GET", path, undefined, "app")).status, 403);
    assert.equal((await send(env, "GET", path, undefined, "grader")).status, 403);
    const ok = await send(env, "GET", path, undefined, "admin");
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await send(env, "GET", "/v1/admin/replay-ground?replay_id=syn-none", undefined, "admin")).status, 404);
    assert.equal((await send(env, "GET", "/v1/admin/replay-ground", undefined, "admin")).status, 400);
    assert.equal((await send(env, "GET", "/v1/admin/replay-ground?replay_id=a%20b", undefined, "admin")).status, 400);
    const keys = keysDeep(JSON.parse(ok.text));
    for (const k of ["why", "title", "quote", "body", "text", "excerpt"]) assert.ok(!keys.has(k), k);
    assert.ok(!ok.text.includes("Synthetic golden excerpt"), "no golden text");
    assert.ok(ok.stmts.every((s) => !/^\s*(INSERT|UPDATE|DELETE)/i.test(s.sql)), "read-only");
  });
});

test("GW-12, GW-13: envelope-less banner claims, guide values, splits by usable document and origin, more reads with a lower score", async () => {
  await fixedClock(async () => {
    const env = freshEnv();
    reportFixture(env);
    const r = JSON.parse((await send(env, "GET", "/v1/admin/replay-ground?replay_id=syn-var", undefined, "admin")).text);
    assert.equal(r.replay.status, "failed");
    assert.deepEqual(r.arm.components, ["cut", "more", "facts", "check"]);
    assert.equal(r.arm.reference_id, "syn-ref");
    assert.deepEqual(r.submits, { submits: 2, claims: 1, sent: 4, held: 2, released: 0, noted: 2, guides: ["aaaaaaaaaaaa", "bbbbbbbbbbbb"], no_envelope_claims: 1 });
    assert.deepEqual(r.items, { items: 3, claims: 2, banner_claims: 2, unavailable_items: 1, cut: { ok: 2, unavailable: 1 }, raise_items: 1, raises_shown: 2 });
    assert.deepEqual(r.more, { windows: 1, maps: 0, refused: 1, chars: 40 });
    assert.deepEqual(r.checks.facts, { total: 5, verified: 4, unverified: 1, bad: 0, grader: 5, web: 1, offpage: 4, seen: 3, none: 1, unseen: 1 });
    assert.deepEqual(r.checks.flags, { facts_missing: 1, figure_unquoted: 1 });
    assert.deepEqual(r.checks.entity, { named: 2 });
    assert.equal(r.checks.flagged, 1);
    assert.deepEqual(r.judge.review, ["guides_differ"]);
    assert.deepEqual(r.judge.r3b, ["R3b report misses 3 > 2: SYNA1"]);
    assert.deepEqual(r.judge.r7, { live: 1, live_mean: 2, confirm: 1, confirm_mean: 4, warn: null });
    assert.deepEqual(r.judge.report_only, { R2: ["SYNA2"] });
    // Deltas: SYNA1 +2 (document, store), SYNA2 -9 (document, read; read with more), SYNA3 -5 (no usable document).
    assert.deepEqual(r.deltas.all, { n: 3, mean: -4, median: -5, down: 2, up: 1 });
    assert.deepEqual(r.deltas.with_doc, { n: 2, mean: -3.5, median: -3.5, down: 1, up: 1 });
    assert.deepEqual(r.deltas.without_doc, { n: 1, mean: -5, median: -5, down: 1, up: 0 });
    assert.deepEqual(r.deltas.by_origin.store, { n: 1, mean: 2, median: 2, down: 0, up: 1 });
    assert.deepEqual(r.deltas.by_origin.read, { n: 1, mean: -9, median: -9, down: 1, up: 0 });
    assert.deepEqual(r.deltas.more_lower, [{ label: "SYNA2", delta: -9 }]);
    // The control arm: no reference, so no deltas; its own counts only.
    const c = JSON.parse((await send(env, "GET", "/v1/admin/replay-ground?replay_id=syn-ref", undefined, "admin")).text);
    assert.equal(c.arm.control, true);
    assert.equal(c.deltas, null);
    assert.deepEqual(c.submits.guides, ["cccccccccccc"]);
    assert.equal(c.submits.no_envelope_claims, 0);
    assert.equal(c.checks.grades, 0);
  });
});

test("GW-12: a check or frame arm serves a banner with no parts; a raises arm serves one only when it listed parts", async () => {
  await fixedClock(async () => {
    const env = freshEnv();
    const g = reportFixture(env);
    const ins = (sql, ...a) => env.DB.db.prepare(sql).run(...a);
    for (const [rid, components, parts] of [["syn-chk", ["check"], []], ["syn-frm", ["frame"], []], ["syn-rai", ["raises"], []], ["syn-ra2", ["raises"], ["raises"]]]) {
      ins(`INSERT INTO replays (id, rubric_version, base_version, kind, scope, status, armed_at, n_items) VALUES (?, 'r-syn', 'r-syn', 'baseline', 'full', 'done', ?, 1)`,
        rid, ago(2 * DAY));
      ins(`INSERT INTO replay_ground_arms (replay_id, universe_id, components, hold, control, reference_id, as_of, docs_max_id, armed_at)
          VALUES (?, 'u1', ?, 1, 0, 'syn-ref', ?, 0, ?)`, rid, JSON.stringify(components), ago(2 * DAY), ago(2 * DAY));
      ins("INSERT INTO replay_queue (replay_id, golden_id, pass, state, claim_id) VALUES (?, ?, 1, 'graded', ?)", rid, g[0], `${rid}-claim`);
      ins(`INSERT INTO replay_ground_items (universe_id, replay_id, claim_id, golden_id, pass, at, parts_json, status_json, cut_status, cut_doc, raise_ids)
          VALUES ('u1', ?, ?, ?, 1, ?, ?, ?, NULL, NULL, NULL)`, rid, `${rid}-claim`, g[0], ago(DAY), JSON.stringify(parts),
        components[0] !== "raises" ? "{}" : parts.length ? '{"raises":"ok"}' : '{"raises":"unavailable"}');
    }
    const report = async (rid) => JSON.parse((await send(env, "GET", `/v1/admin/replay-ground?replay_id=${rid}`, undefined, "admin")).text);
    for (const [rid, n] of [["syn-chk", 1], ["syn-frm", 1], ["syn-rai", 0], ["syn-ra2", 1]]) {
      const r = await report(rid);
      assert.equal(r.items.banner_claims, n, `${rid}: banner_claims`);
      assert.equal(r.submits.no_envelope_claims, n, `${rid}: no_envelope_claims`);
      assert.equal(r.items.claims, 1);
    }
  });
});

test("GW-10, GW-L: no 'ledger' in ground-replay.js or the two replay case lines; its console calls log a fixed tag and the error's name only", () => {
  const src = readFileSync(new URL("ground-replay.js", SRC), "utf8");
  assert.ok(!/ledger/i.test(src));
  const index = readFileSync(new URL("index.js", SRC), "utf8");
  const lines = index.split("\n").filter((l) => /case "POST \/v1\/replay\/(claim|grades)"/.test(l));
  assert.equal(lines.length, 2);
  for (const l of lines) assert.ok(!/ledger/i.test(l), l);
  for (const f of ["ground-replay.js", "ground-judge.js"]) {
    let text;
    try { text = readFileSync(new URL(f, SRC), "utf8"); } catch { continue; } // a module not built yet passes
    const calls = [...text.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
    for (const args of calls) {
      assert.ok(!/\.message\b/.test(args), args);
      assert.ok(!args.split(",").some((a) => /^\s*(e|e2|err|error)\s*\)?\s*$/.test(a)), args);
    }
    assert.ok(!/console\.(log|error)\b/.test(text), `${f}: warn only`);
  }
});
