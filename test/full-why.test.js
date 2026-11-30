// The grader's full note (FULL_WHY, default on): a coverage grade stores the first 400 characters of the grader's
// why; the submit recording (ledger.js) keeps the whole note in grade_full_whys as its last step, fail-open.
//   FW-2  what is kept: 1,200 characters kept whole; 300 none; 9,000 the first 8,000 with the full length
//   FW-3  lib.js normalizeGrade stores a 401-character why as 400 (the 400 ledger.js compares with)
//   FW-4  an aux submit never writes a row (an aux why over 400 is refused, never cut)
//   FW-5  fail-open: the table missing or the write throwing leaves the submit answer, stamps and events as they
//         are; a retry adds no row
//   FW-5b the full-note write delayed past the recording's timer: the run facts and the rule manifest are written
//   FW-9  the migration: additive, applies twice and alone on the files before it; the CHECK refuses an 8,001-char body
// The Worker runs from a temp copy of worker/src whose bundle is synthetic (covered.json names TST, TS2 and TSTX
// only). Synthetic rows only (example.com, syn_* sources and run ids). Fixed clock (mock.timers, Date only).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zenithDb, FakeD1 } from "./helpers/worker-env.js";
import { TOKENS } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const SYN_COVERED = {
  generated_from: "synthetic",
  tickers: ["TST", "TS2", "TSTX"],
  sources: { syn_tst_news: "TST", syn_ts2_news: "TS2", syn_tstx_news: "TSTX" },
  counterparty: {},
  records: [],
  channels: { syn_tst_news: "direct" },
  media_accounts: {},
};
const SYN_AUX = {
  generated_from: "synthetic",
  sources: { syn_aux_wire: { entity: "synthwing", name: "Synthwing", status: "private", lane: "aux" } },
  exclude: {},
  register_groups: {},
};

// worker/src copied to a temp dir; covered.json and aux-sources.json point at the synthetic maps.
async function loadSynthetic() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-fullwhy-"));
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
  return { imp, worker: (await imp("index.js")).default };
}
const { imp, worker } = await loadSynthetic();
const L = await imp("ledger.js");
const { normalizeGrade } = await imp("lib.js");

// A fixed "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
// A synthetic grader note of exactly n characters (no leading or trailing space, so the squash keeps n).
function note(n, tag = "") {
  let s = "";
  for (let k = 1; s.length < n; k++) s += `Synthetic grader note ${tag}part ${k} on the widget order and its terms. `;
  return `${s.slice(0, n - 1)}.`;
}
// 523 raw characters that squash to 323 (lib.js clip): the stored why holds the whole note.
const SPACED = `${"Synthetic note.          \n".repeat(20)}end`;

async function fixedClock(fn, apis = ["Date"]) {
  let n = 0;
  mock.timers.enable({ apis, now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
const requestOf = (method, path, body, role) => new Request(`https://zenith.example.com${path}`, { method,
  headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function send(env, method, path, body, role = "grader") {
  const pending = [];
  const r = await worker.fetch(requestOf(method, path, body, role), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, text: await r.text() };
  await Promise.all(pending);
  return { ...out, json: JSON.parse(out.text) };
}

let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_tst_news", seen: ago((20 - (n % 10)) * 10 * MIN), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL, NULL, NULL)`)
    .run(500 + n, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, `Synthetic coverage item ${n}`, ago(5 * HOUR), it.seen, it.seen).lastInsertRowid);
}
function aux(env) {
  const n = ++seq;
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_aux_wire', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0, NULL, NULL)`)
    .run(900 + n, `https://example.com/syn/aux/${n}`, `Synthetic aux item ${n}`, ago(5 * HOUR), ago(2 * HOUR), ago(2 * HOUR)).lastInsertRowid);
}
const covGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
const auxGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract", why: "Synthetic aux reason",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

const freshEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, ...extra });
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const kept = (env) => rows(env, "SELECT * FROM grade_full_whys ORDER BY id");
const count = (env, table) => rows(env, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;

// A coverage claim of n new items, then the grades file built from their ids (as the grader submits it).
async function claimCoverage(env, n, run = "syn_run_fw") {
  const ids = Array.from({ length: n }, () => cov(env));
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 20, run_id: run, model: "syn-model" });
  assert.equal(claim.status, 200, claim.text);
  return { ids, claimId: claim.json.claim_id, run };
}
const fileOf = (c, grades) => ({ claim_id: c.claimId, run_id: c.run, model: "syn-model", grades });
const gradeOf = (env, itemId, ticker = "TST") => rows(env, "SELECT id, why FROM grades WHERE item_id = ? AND ticker = ? ORDER BY id DESC", itemId, ticker)[0];

// --- FW-2, FW-3 ----------------------------------------------------------------------------------
test("FW-2: a why of 1,200 characters is kept whole next to the stored 400; 300 keeps no row; 9,000 keeps the first 8,000 and the full length", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 6);
    const whys = [note(1200, "a "), note(300, "b "), note(9000, "c "), note(401, "d "), SPACED, note(400, "e ")];
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [...whys.map((why, k) => covGrade(c.ids[k], { why })),
      covGrade(`${c.ids[0]}#TSTX`, { score: 71, why: note(700, "x ") })]));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.accepted, 7, res.text);
    const got = kept(env);
    const byGrade = new Map(got.map((r) => [r.grade_id, r]));
    const check = (itemId, ticker, full) => {
      const g = gradeOf(env, itemId, ticker);
      assert.equal(g.why, full.slice(0, 400), "the grade keeps the first 400 characters");
      const r = byGrade.get(g.id);
      assert.ok(r, `a row for grade ${g.id}`);
      assert.deepEqual({ universe_id: r.universe_id, pipeline: r.pipeline, item_id: r.item_id, run_id: r.run_id, raw_chars: r.raw_chars, stored_chars: r.stored_chars,
        body: r.body, sha: r.sha, at: r.at },
      { universe_id: "u1", pipeline: "coverage", item_id: itemId, run_id: c.run, raw_chars: full.length, stored_chars: 400, body: full.slice(0, 8000), sha: sha(full),
        at: new Date(NOW).toISOString() });
    };
    check(c.ids[0], "TST", whys[0]);
    check(c.ids[2], "TST", whys[2]);
    check(c.ids[3], "TST", whys[3]);
    check(c.ids[0], "TSTX", note(700, "x "));
    assert.equal(byGrade.get(gradeOf(env, c.ids[2]).id).body.length, 8000);
    assert.equal(byGrade.get(gradeOf(env, c.ids[2]).id).raw_chars, 9000);
    for (const k of [1, 4, 5]) assert.equal(byGrade.has(gradeOf(env, c.ids[k]).id), false, `no row for a why of ${whys[k].length} raw characters`);
    assert.equal(gradeOf(env, c.ids[4]).why.length, 323, "the spaced note squashes to 323 and is stored whole");
    assert.equal(got.length, 4);

    // An admin grade with no run id: the row carries no run id either.
    const adminId = cov(env);
    const admin = await send(env, "POST", "/v1/grades", { grades: [covGrade(adminId, { score: 62, why: note(800, "f ") })] }, "admin");
    assert.equal(admin.json.accepted, 1, admin.text);
    const a = byGradeOf(env).get(gradeOf(env, adminId).id);
    assert.deepEqual([a.run_id, a.raw_chars, a.stored_chars, a.body], [null, 800, 400, note(800, "f ")]);
  });
});
const byGradeOf = (env) => new Map(kept(env).map((r) => [r.grade_id, r]));

test("FW-3: lib.js normalizeGrade stores a 401-character why as its first 400 characters, the length the full-note write compares with", () => {
  const item = { id: 1, ticker: "TST" };
  const g = (why) => normalizeGrade({ item_id: 1, score: 50, why, flags: ["reason:material"] }, item);
  for (const [why, want] of [[note(401), note(401).slice(0, 400)], [note(400), note(400)], [note(1200), note(1200).slice(0, 400)], [SPACED, SPACED.replace(/\s+/g, " ").trim()]]) {
    const r = g(why);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.grade.why, want);
  }
  assert.equal(L.FULL_WHY_STORED, 400);
  assert.equal(L.FULL_WHY_MAX, 8000);
});

// --- FW-4 ----------------------------------------------------------------------------------------
test("FW-4: an aux submit never writes a full note: 400 characters are stored whole and 401 are refused", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const ids = [aux(env), aux(env), aux(env)];
    const claim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_fw_aux", model: "syn-model" });
    const res = await send(env, "POST", "/v1/aux/grades", { claim_id: claim.json.claim_id, run_id: "syn_run_fw_aux", model: "syn-model",
      grades: [auxGrade(ids[0], { why: note(400, "aux ") }), auxGrade(ids[1], { score: 28, band: "reject", why: note(401, "aux "), flags: ["reason:noise"] }),
        auxGrade(ids[2], { why: note(300, "aux ") })] });
    assert.equal(res.json.accepted, 2, res.text);
    assert.match(res.json.rejected[0].error, /at most 400/);
    assert.equal(rows(env, "SELECT why FROM aux_grades WHERE item_id = ?", ids[0])[0].why, note(400, "aux "));
    assert.equal(count(env, "grade_stamps"), 2, "the aux stamps are written");
    assert.equal(count(env, "grade_full_whys"), 0);
  });
});

// --- FW-5, FW-5b ---------------------------------------------------------------------------------
// The answer and the records of one coverage submit with three long notes and one refused grade.
async function submitOnce(extra = {}, wrap = (db) => db) {
  seq = 0;
  return fixedClock(async () => {
    const env = freshEnv(extra);
    const c = await claimCoverage(env, 4);
    const file = fileOf(c, [covGrade(c.ids[0], { why: note(1200, "a ") }), covGrade(c.ids[1], { why: note(600, "b ") }),
      covGrade(c.ids[2], { why: note(900, "c ") }), covGrade(c.ids[3], { score: 140 })]);
    const res = await send({ ...env, DB: wrap(env.DB) }, "POST", "/v1/grades", file);
    const again = await send({ ...env, DB: wrap(env.DB) }, "POST", "/v1/grades", file);
    return { env, c, file, res, again, stamps: count(env, "grade_stamps"), events: count(env, "grade_events"), journal: count(env, "grade_submissions"),
      submits: rows(env, "SELECT submits, accepted, rejected FROM run_facts WHERE pipeline = 'coverage' AND run_id = ?", c.run)[0] };
  });
}
// A D1 wrapper: hooks.batch(stmts) may return a value to answer instead of the database.
function wrapDb(db, hooks) {
  return new Proxy(db, {
    get(t, k) {
      if (k === "batch") return (stmts) => hooks.batch?.(stmts) ?? t.batch(stmts);
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
const isFullWhy = (stmts) => stmts.some((s) => /INSERT INTO grade_full_whys/.test(s.sql));

test("FW-5: fail-open: with the table missing or its write throwing the submit answers the same bytes and its stamps, events and run facts are written; a retry adds no row", async () => {
  const warn = mock.method(console, "warn", () => {});
  const err = mock.method(console, "error", () => {});
  try {
    const base = await submitOnce();
    assert.equal(kept(base.env).length, 3, "three notes kept");
    assert.equal(base.again.json.already_accepted, 3, "the retry stores nothing new");
    const off = await submitOnce({ FULL_WHY: "off" });
    assert.equal(count(off.env, "grade_full_whys"), 0, "FULL_WHY=off writes nothing");
    const noRecord = await submitOnce({ LEDGER_RECORD: "off" });
    assert.equal(count(noRecord.env, "grade_full_whys"), 0, "LEDGER_RECORD=off stops the write too");

    const dropped = await submitOnce({}, (db) => { try { db.exec("DROP TABLE IF EXISTS grade_full_whys"); } catch { /* dropped once */ } return db; });
    const throwing = await submitOnce({}, (db) => wrapDb(db, { batch: (stmts) => (isFullWhy(stmts) ? Promise.reject(new Error("synthetic write failure")) : undefined) }));
    for (const [name, r] of [["off", off], ["no record", noRecord], ["dropped", dropped], ["throwing", throwing]]) {
      assert.equal(r.res.text, base.res.text, `${name}: the submit answer`);
      assert.equal(r.again.text, base.again.text, `${name}: the retry's answer`);
      if (name === "no record") continue;
      assert.deepEqual([r.stamps, r.events, r.journal, r.submits], [base.stamps, base.events, base.journal, base.submits], `${name}: stamps, events, journal, run facts`);
    }
    assert.equal(kept(throwing.env).length, 0, "the throwing write kept nothing");
    assert.equal(err.mock.callCount(), 0, "nothing is logged as an error");
    assert.ok(warn.mock.calls.some((c) => c.arguments[0] === "ledger: coverage full why unavailable"), "one warn line for the failed write");
    assert.ok(warn.mock.calls.every((c) => /^ledger: /.test(String(c.arguments[0]))), "only the ledger's own warn lines");

    // The write itself is idempotent: the same statement again adds no row.
    const g = gradeOf(base.env, base.c.ids[0]);
    const f = { runId: base.c.run, at: new Date(NOW).toISOString() };
    const stmt = await L.fullWhyStmt(base.env.DB, f, base.c.ids[0], "TST", { why: note(1200, "a ") });
    await base.env.DB.batch([stmt]);
    assert.equal(kept(base.env).length, 3);
    assert.equal(byGradeOf(base.env).get(g.id).raw_chars, 1200);
    assert.equal(await L.fullWhyStmt(base.env.DB, f, base.c.ids[0], "TST", { why: note(400) }), null, "400 characters: no statement");
    assert.equal(await L.fullWhyStmt(base.env.DB, f, base.c.ids[0], "TST", {}), null, "no why: no statement");
  } finally {
    warn.mock.restore();
    err.mock.restore();
  }
});

test("FW-5b: with the full-note write held past the recording's timer, the stamps, the run facts and the rule manifest are already written", async () => {
  seq = 0;
  const env = freshEnv();
  const c = await fixedClock(() => claimCoverage(env, 2));
  const state = { held: 0, at: null };
  const db = wrapDb(env.DB, { batch: (stmts) => {
    if (!isFullWhy(stmts)) return undefined;
    state.held += 1;
    state.at = { stamps: count(env, "grade_stamps"), submits: rows(env, "SELECT submits FROM run_facts WHERE pipeline = 'coverage' AND run_id = ?", c.run)[0]?.submits ?? 0,
      manifest: count(env, "rule_manifests") };
    return new Promise(() => {}); // never answers
  } });
  await fixedClock(async () => {
    const pending = [];
    const r = await worker.fetch(requestOf("POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: note(1500, "a ") }), covGrade(c.ids[1], { why: note(450, "b ") })]), "grader"),
      { ...env, DB: db }, { waitUntil: (p) => { pending.push(p); } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).accepted, 2);
    for (let k = 0; k < 200 && !state.held; k++) await new Promise((ok) => setImmediate(ok));
    assert.equal(state.held, 1, "the full-note write was reached");
    assert.deepEqual(state.at, { stamps: 2, submits: 1, manifest: state.at.manifest });
    assert.ok(state.at.manifest > 0, "the rule manifest is written before the full note");
    mock.timers.tick(15_000);
    await Promise.all(pending);
  }, ["Date", "setTimeout"]);
  assert.equal(count(env, "grade_full_whys"), 0, "the held write kept nothing");
  assert.equal(count(env, "grade_stamps"), 2);
});

// --- FW-9 ----------------------------------------------------------------------------------------
const FILES = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const FILE = FILES.find((f) => /_full_why\.sql$/.test(f));
const DDL = readFileSync(new URL(FILE, MIGRATIONS), "utf8");
// The files up to and including the grade-view indexes, the last file the live database had before this one.
const UPTO = FILES.slice(0, FILES.findIndex((f) => /_ledger_view_indexes\.sql$/.test(f)) + 1);
const schema = (d) => d.db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => ({ ...r }));
const dbOf = (files) => { const d = new FakeD1(); for (const f of files) d.exec(readFileSync(new URL(f, MIGRATIONS), "utf8")); return d; };

test("FW-9: the full-note migration is additive, applies twice and alone on the files before it, and its CHECKs refuse an 8,001-character body", () => {
  assert.equal(FILES.filter((f) => /_full_why\.sql$/.test(f)).length, 1, "one file");
  assert.ok(UPTO.length >= 26 && !UPTO.includes(FILE), "the earlier files");
  assert.doesNotMatch(DDL, /\b(ALTER|DROP|UPDATE|DELETE|REPLACE|RENAME|TRIGGER|VIEW)\b/i, "no change to an existing object, no data");
  const was = schema(dbOf(UPTO));
  const d = dbOf([...UPTO, FILE]);
  d.exec(DDL);
  const now = schema(d);
  const key = (o) => `${o.type}:${o.name}`;
  assert.deepEqual(now.filter((o) => !was.some((b) => key(b) === key(o))).map(key).sort(), ["index:grade_full_whys_item", "table:grade_full_whys"]);
  assert.deepEqual(now.filter((o) => o.tbl_name !== "grade_full_whys"), was, "every other object is the same");
  assert.deepEqual(d.db.prepare("SELECT name FROM pragma_index_info('grade_full_whys_item') ORDER BY seqno").all().map((r) => r.name), ["pipeline", "item_id"]);
  const col = (n) => d.db.prepare("SELECT \"notnull\", dflt_value FROM pragma_table_info('grade_full_whys') WHERE name = ?").get(n);
  assert.deepEqual({ ...col("universe_id") }, { notnull: 1, dflt_value: null }, "universe_id is required, with no default");
  // The whole tree (every migration) holds the same table.
  assert.deepEqual(schema(zenithDb()).filter((o) => o.tbl_name === "grade_full_whys"), now.filter((o) => o.tbl_name === "grade_full_whys"));

  const ins = (over = {}) => {
    const r = { universe_id: "u1", pipeline: "coverage", grade_id: 1, raw_chars: 900, stored_chars: 400, body: "x".repeat(900), sha: "a".repeat(64), ...over };
    return d.db.prepare(`INSERT INTO grade_full_whys (universe_id, pipeline, grade_id, item_id, run_id, raw_chars, stored_chars, body, sha, at)
      VALUES (?, ?, ?, 1, 'syn_run', ?, ?, ?, ?, '2026-03-18T16:00:00.000Z')`).run(r.universe_id, r.pipeline, r.grade_id, r.raw_chars, r.stored_chars, r.body, r.sha);
  };
  ins({ body: "x".repeat(8000), grade_id: 1 });
  assert.throws(() => ins({ grade_id: 2, body: "x".repeat(8001) }), /CHECK/);
  assert.throws(() => ins({ grade_id: 3, body: "" }), /CHECK/);
  assert.throws(() => ins({ grade_id: 4, pipeline: "other" }), /CHECK/);
  assert.throws(() => ins({ grade_id: 5, raw_chars: 0 }), /CHECK/);
  assert.throws(() => ins({ grade_id: 6, sha: "short" }), /CHECK/);
  assert.throws(() => ins({ grade_id: 7, universe_id: null }), /NOT NULL/);
  assert.throws(() => ins({ grade_id: 1 }), /UNIQUE/);
});
