// Intake trace: what one ingest window stores and what the grader routes answer after it, recorded
// before the intake trace exists (GU-0). test/fixtures/intake-trace-base.json holds that record
// (GU_RECORD=1 rewrites it); every later commit only compares against it.
//   stored: (state, skip_reason, admit) of every row both ingests store from one synthetic window,
//           keyed by pipeline and case label, and the two cursors after it. The window holds a covered
//           source's rows (fresh, 30 days late, and the same URL again under a later row), a
//           counterparty row, a rival row the key-account gate drops, an auxiliary source's row, a
//           source no catalog names, and rows no pipeline stores: probe_ and site_ keys, edgar_latest,
//           an aux-sources.json exclude key, managed_ and ia_ copies of a covered source and an edgar_
//           key named after one.
//   routes: status and SHA-256 of the content-type, cache-control and body of /v1/stats, /v1/labels,
//           /v1/recent (the covered source's ticker), /v1/aux/labels, /v1/aux/recent and both claims
//           (limit 20) after the window.
// Synthetic rows only (example.com URLs, syn_* sources and run ids). Catalog sources are picked from the
// bundled catalogs at run time by their properties, never named here; before hashing, each picked key
// and auxiliary name is written as a placeholder, every covered ticker as TKR, the covered list as
// "COVERED" and the rubric versions as r-VERSION and a-VERSION. Fixed clock (mock.timers, Date only)
// and a fixed crypto.randomUUID.
//
// Then the intake trace (intake-trace.js) and its tile, each against that record where it applies:
//   GU-1        each reason, in the pure rule and through ingest; a source no catalog names is stored on
//               Auxiliary, not counted; the ingest answer carries unrouted only above 0.
//   GU-2        a 3-window run: one write; the counts sum to the rows neither table stores; the stored
//               rows equal the switch-off run's; nm_rowids keeps the first 50 ids across two runs; every
//               bound JSON is at most 60,000 bytes.
//   GU-3, GU-4  a re-added URL is counted same_url (a Coverage-owned counterparty's too; not when Auxiliary
//               stores it); a replayed window adds 0.
//   GU-5, GU-5b fail-open: the table missing, or a write that never answers (8-second timer); a run that
//               throws in a later window still counts the windows it committed.
//   GU-6        INTAKE_TRACE=off: no statement names the table, in ingest or in the tile.
//   GU-7        the intake tile: ok, red, partial, lag, over, error; the other tiles unchanged; query plans.
//   GU-8, GU-9  the grader routes with the switch either way; /v1/ledger gives the app counts only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { isRecordSource, isRegisterSource, isFpdsSource } = await import("../worker/src/records.js");
const { auxRoute } = await import("../worker/src/aux-route.js");
const T = await import("../worker/src/intake-trace.js");
const C = await import("../worker/src/ledger-checks.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/intake-trace-base.json", import.meta.url);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const iso = (ms) => new Date(ms).toISOString();

// --- Catalog picks (by property; sorted, first match) ----------------------------------------------
const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const known = (k) => Object.hasOwn(COVERED.sources, k) || Object.hasOwn(CP, k) || Object.hasOwn(AUX.sources, k) || Object.hasOwn(AUX.exclude, k);
const routes = (k) => (CP[k]?.affects || []).some((t) => R.MATCH[t]);
const special = (k) => isRecordSource(k) || isRegisterSource(k) || isFpdsSource(k) || k.startsWith("legistar_") || k.startsWith("edgar_");
const plainCps = keys(CP).filter((k) => ["relationship", "customer", "program"].includes(CP[k].role) && !CP[k].group_routed && !CP[k].tag_affects
  && routes(k) && !special(k) && !Object.hasOwn(COVERED.sources, k));
const auxOnly = (k) => !Object.hasOwn(CP, k) && !Object.hasOwn(COVERED.sources, k) && auxRoute(k) != null && !AUX.sources[k].coverage_subject
  && !AUX.sources[k].group_routed;
const ops = (k) => /^(probe|site)_/.test(k) || k === "edgar_latest";
// A covered source whose managed_, ia_ and edgar_ namesakes no catalog lists and no pipeline stores.
const copies = (k) => [`managed_${k}_news`, `ia_${k}`, `edgar_${k}`];
const PICK = {
  own: keys(COVERED.sources).find((k) => !special(k) && !Object.hasOwn(CP, k) && copies(k).every((x) => !known(x) && auxRoute(x) == null)),
  cp: plainCps[0],
  rival: keys(CP).find((k) => CP[k].role === "rival" && !CP[k].tag_affects && !CP[k].group_routed && routes(k)),
  aux: keys(AUX.sources).find((k) => auxOnly(k) && !special(k)),
  excluded: keys(AUX.exclude).find((k) => !ops(k) && !Object.hasOwn(COVERED.sources, k) && !Object.hasOwn(CP, k) && auxRoute(k) == null),
};
const [MANAGED, IA, EDGAR] = copies(PICK.own);
const UNKNOWN = "syn_unknown_feed";

// --- The window ---------------------------------------------------------------------------------------
// D: the day the window's rows are first seen; a source's first poll is EARLIER, so no row is a first-poll row.
const D = "2026-11-23";
const SEEN = Date.parse(`${D}T08:00:00.000Z`);
const EARLIER = Date.parse("2026-11-20T08:00:00.000Z");
const NOW = Date.parse("2026-11-24T06:00:00.000Z");
// [label, source key, age in days, url label (default: the label)]
const CASES = [
  ["own-0d", PICK.own, 0], ["own-30d", PICK.own, 30], ["cp-0d", PICK.cp, 0], ["rival-0d", PICK.rival, 0], ["aux-0d", PICK.aux, 0],
  ["unknown-0d", UNKNOWN, 0], ["probe", "probe_syn", 0], ["site", "site_syn", 0], ["edgar-latest", "edgar_latest", 0], ["excluded", PICK.excluded, 0],
  ["managed-copy", MANAGED, 0], ["ia-copy", IA, 0], ["edgar-copy", EDGAR, 0],
  // The covered source's fresh URL again under a later news-monitor row (a row news-monitor added again).
  ["own-again", PICK.own, 0, "own-0d"],
];
const POLLED = [PICK.own, PICK.cp, PICK.rival, PICK.aux, UNKNOWN];

// Inserts the window into env.NEWS; returns { rowid: label }.
function windowNews(env, cases = CASES, { seen = SEEN, tag = "trace" } = {}) {
  const ins = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)");
  const labels = {};
  const add = (key, url, title, published, firstSeen, label) => { labels[Number(ins.run(key, url, title, published, firstSeen).lastInsertRowid)] = label; };
  POLLED.forEach((k, j) => add(k, `https://example.com/syn/${tag}/poll/${j}`, `Synthetic ${tag} first poll notice ${j}`, iso(EARLIER), iso(EARLIER), `poll-${j}`));
  cases.forEach(([label, key, days, urlLabel], k) => {
    const at = seen + k * MIN;
    add(key, `https://example.com/syn/${tag}/${urlLabel ?? label}`, `Synthetic ${tag} case ${label} update notice`, iso(at - days * DAY), iso(at), label);
  });
  return labels;
}
const baseEnv = (extra = {}) => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  env.DB.db.prepare(`INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'),
    ('aux_rv_cursor', 'done'), ('aux_owner_cleanup', 'done')`).run();
  return env;
};
// Each stored row's (state, skip_reason, admit) by pipeline and case label, and the cursors.
function storedTuples(env, labels) {
  const out = {};
  for (const [kind, table] of [["coverage", "items"], ["aux", "aux_items"]]) {
    for (const r of env.DB.rows(`SELECT nm_rowid, state, skip_reason, admit FROM ${table} ORDER BY nm_rowid`)) {
      out[`${kind}:${labels[r.nm_rowid] ?? `row-${r.nm_rowid}`}`] = `${r.state}|${r.skip_reason ?? "-"}|${r.admit ?? "-"}`;
    }
  }
  for (const k of ["nm_cursor", "aux_nm_cursor"]) out[`meta:${k}`] = env.DB.rows("SELECT value FROM meta WHERE key = ?", k)[0]?.value ?? null;
  return out;
}

// --- The grader routes --------------------------------------------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TICKERS = new RegExp(`\\b(?:${[...COVERED.tickers].sort((a, b) => b.length - a.length).map(esc).join("|")})\\b`, "g");
const SWAPS = (() => {
  const out = [[JSON.stringify(COVERED.tickers), '"COVERED"']];
  for (const [p, k] of Object.entries(PICK)) {
    const a = auxRoute(k);
    if (a) out.push([JSON.stringify(a.entity_key), `"ENT_${p}"`], [JSON.stringify(a.entity_name), `"NAME_${p}"`]);
    out.push([JSON.stringify(k), `"SRC_${p}"`]);
  }
  return out;
})();
function normalize(text) {
  let s = text;
  for (const [from, to] of SWAPS) s = s.split(from).join(to);
  s = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(TICKERS, "TKR");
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
const digest = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
const ROUTES = [
  ["GET", "/v1/stats"], ["GET", "/v1/labels"], ["GET", `/v1/recent?ticker=${COVERED.sources[PICK.own]}`], ["GET", "/v1/aux/labels"], ["GET", "/v1/aux/recent"],
  ["POST", "/v1/queue/claim", { limit: 20, run_id: "syn_run_trace", model: "syn-model" }],
  ["POST", "/v1/aux/claim", { limit: 20, run_id: "syn_run_trace_aux", model: "syn-model" }],
];

// One window through both ingests, then every route, in a fresh database at the fixed clock.
async function windowRun(extra = {}) {
  return fixedClock(async () => {
    const env = baseEnv(extra);
    const labels = windowNews(env);
    await ingest(env);
    await ingestAux(env);
    const stored = storedTuples(env, labels);
    const routes = {};
    for (const [method, path, body] of ROUTES) routes[normalize(`${method} ${path}`)] = digest(await send(env, method, path, body));
    return { stored, routes, env, labels };
  });
}
const want = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

test("GU-0: the catalog picks exist and differ; the window's copies are named by no catalog", () => {
  for (const [p, k] of Object.entries(PICK)) assert.ok(k, `a catalog source for ${p}`);
  assert.equal(new Set(Object.values(PICK)).size, Object.keys(PICK).length, "one source per case group");
  for (const k of [MANAGED, IA, EDGAR, UNKNOWN, "probe_syn", "site_syn"]) assert.ok(!known(k), "a key no catalog lists");
});

// INTAKE_TRACE: "off" names a switch this record's commit does not read; later commits keep this
// exact call, so the same record is the switch's off proof.
test("GU-0: the window's stored rows and the grader routes after it equal the record", async () => {
  const { stored, routes } = await windowRun({ INTAKE_TRACE: "off" });
  if (process.env.GU_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "GU-0 (test/intake-trace.test.js): stored rows of one synthetic ingest window and the grader route digests after it, recorded before the intake trace", stored, routes }, null, 1)}\n`);
  }
  const w = want();
  assert.deepEqual(stored, w.stored);
  assert.deepEqual(Object.keys(routes), Object.keys(w.routes), "the same routes");
  for (const [name, d] of Object.entries(w.routes)) assert.equal(routes[name], d, name);
});

// --- Helpers for the trace tests --------------------------------------------------------------------------
// A view of a FakeD1 that reports each prepared SQL text and may answer a batch itself (onBatch returns
// a promise, or nothing to run the batch).
function spyDb(db, { onPrepare, onBatch } = {}) {
  return {
    db: db.db, rows: (...a) => db.rows(...a), exec: (sql) => db.exec(sql),
    prepare(sql) { onPrepare?.(sql); return db.prepare(sql); },
    batch(stmts) { return onBatch?.(stmts) ?? db.batch(stmts); },
  };
}
const traceRows = (env) => env.DB.rows("SELECT day, source_key, reason, n, first_rowid, last_rowid, nm_rowids FROM intake_unrouted ORDER BY day, source_key, reason")
  .map((r) => ({ ...r }));
const names = (stmts) => stmts.some((s) => /intake_unrouted/.test(s.sql));
const flush = () => new Promise((resolve) => setImmediate(resolve));
// console.warn lines from the trace while fn runs.
async function warnsOf(fn) {
  const warn = mock.method(console, "warn", () => {});
  try {
    const out = await fn();
    return { out, warns: warn.mock.calls.map((c) => String(c.arguments[0])).filter((w) => w.startsWith("intake trace")) };
  } finally { warn.mock.restore(); }
}
// The trace rows of the GU-0 window, by case label.
const WINDOW_REASONS = {
  probe: "ops_source", site: "ops_source", "edgar-latest": "ops_source", excluded: "excluded",
  "managed-copy": "covered_copy", "ia-copy": "covered_copy", "edgar-copy": "no_route", "own-again": "same_url",
};
const byLabel = (env, labels) => Object.fromEntries(traceRows(env).map((r) => {
  const ids = JSON.parse(r.nm_rowids);
  return [labels[ids[0]], { day: r.day, reason: r.reason, n: r.n, ids: ids.map((id) => labels[id]), source: r.source_key }];
}));

// --- GU-1: the reasons ---------------------------------------------------------------------------------
test("GU-1: the reason rule: ops keys, an exclude key, managed_ and ia_ copies of a covered source, anything else", () => {
  const cat = { exclude: { syn_excluded: "ops", probe_syn_listed: "ops" }, coveredSources: { synco: "TST", syn_dash: "TS2" } };
  const want = {
    probe_syn: "ops_source", site_syn: "ops_source", edgar_latest: "ops_source", probe_syn_listed: "ops_source",
    syn_excluded: "excluded",
    managed_synco_news: "covered_copy", managed_synco: "covered_copy", "managed_syn-dash_news": "covered_copy", ia_synco: "covered_copy",
    edgar_synco: "no_route", ia_media_synco: "no_route", managed_other_news: "no_route", syn_other: "no_route", "": "no_route",
  };
  for (const [key, reason] of Object.entries(want)) assert.equal(T.unroutedReason(key, cat), reason, key);
  // The bundled catalogs by default.
  assert.equal(T.unroutedReason(PICK.excluded), "excluded");
  assert.equal(T.unroutedReason(MANAGED), "covered_copy");
  assert.equal(T.unroutedReason(IA), "covered_copy");
  assert.equal(T.unroutedReason(EDGAR), "no_route");
});

test("GU-1: through ingest, each row no pipeline stores is counted once under its reason and day, with its row id; the unknown source is stored on Auxiliary; the answer carries unrouted", async () => {
  const env = baseEnv();
  const labels = windowNews(env);
  const r = await ingest(env);
  await ingestAux(env);
  assert.equal(r.unrouted, Object.keys(WINDOW_REASONS).length);
  const got = byLabel(env, labels);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(WINDOW_REASONS).sort());
  for (const [label, reason] of Object.entries(WINDOW_REASONS)) {
    const source = CASES.find((c) => c[0] === label)[1];
    assert.deepEqual(got[label], { day: D, reason, n: 1, ids: [label], source }, label);
  }
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM aux_items WHERE source_key = ? AND nm_first_seen >= ?", UNKNOWN, `${D}T00:00:00.000Z`)[0].n, 1,
    "a source no catalog names is stored on Auxiliary");
  // Every row of the window is stored on one table or counted, never both, never neither.
  const stored = new Set(env.DB.rows("SELECT nm_rowid FROM items UNION SELECT nm_rowid FROM aux_items").map((x) => x.nm_rowid));
  const counted = new Set(traceRows(env).flatMap((x) => JSON.parse(x.nm_rowids)));
  for (const id of Object.keys(labels).map(Number)) assert.equal(stored.has(id) + counted.has(id), 1, labels[id]);
  // The first write records when the trace began.
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM meta WHERE key = 'intake_trace_since'")[0].n, 1);

  // A window every row of which is stored: no unrouted key and no statement naming the table.
  const quiet = baseEnv();
  const seen = [];
  quiet.DB = spyDb(quiet.DB, { onPrepare: (sql) => seen.push(sql) });
  windowNews(quiet, CASES.filter((c) => !(c[0] in WINDOW_REASONS)), { tag: "quiet" });
  const q = await ingest(quiet);
  assert.ok(q.scanned > 0 && !("unrouted" in q), JSON.stringify(q));
  assert.ok(!seen.some((sql) => /intake_unrouted|intake_trace_since/.test(sql)), "nothing to record: no statement");
});

// --- GU-2: a run of three windows ---------------------------------------------------------------------
// run 1: 30 site_syn rows, then 970 rows cycling through a covered source, an unknown source and four
// unrouted keys; run 2: 30 more site_syn rows and 20 more probe_syn rows.
const BULK_KEYS = () => [PICK.own, UNKNOWN, "probe_syn", MANAGED, PICK.excluded, EDGAR];
function bulkNews(env, rows, start = 0) {
  const ins = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)");
  rows.forEach((key, k) => {
    const n = start + k, at = iso(SEEN + n * 1000);
    ins.run(key, `https://example.com/syn/bulk/${n}`, `Synthetic bulk row ${n} notice`, at, at);
  });
}
const RUN1 = () => [...Array(30).fill("site_syn"), ...Array.from({ length: 970 }, (_, k) => BULK_KEYS()[k % 6])];
const dump = (env, table) => env.DB.rows(`SELECT * FROM ${table} ORDER BY id`).map((r) => JSON.stringify(r));

test("GU-2: a 3-window run makes one write; the counts sum to the rows neither table stores; the stored rows equal the switch-off run's; nm_rowids keeps the first 50 ids across two runs", async () => {
  const runs = {};
  for (const sw of ["off", undefined]) {
    runs[sw ?? "on"] = await fixedClock(async () => {
      const env = baseEnv(sw ? { INTAKE_TRACE: sw } : {});
      bulkNews(env, RUN1());
      let traceBatches = 0, windows = 0;
      env.DB = spyDb(env.DB, { onBatch: (stmts) => { if (names(stmts)) traceBatches++; } });
      const news = env.NEWS;
      env.NEWS = spyDb(news, { onPrepare: (sql) => { if (sql.startsWith("SELECT MAX(rowid) AS hi")) windows++; } });
      const r = await ingest(env);
      env.NEWS = news;
      await ingestAux(env);
      return { env, r, traceBatches, windows, items: dump(env, "items"), aux: dump(env, "aux_items") };
    });
  }
  const { env, r, traceBatches, windows } = runs.on;
  assert.deepEqual([r.scanned, windows, traceBatches], [1000, 3, 1], "three windows, one write");
  assert.equal(runs.off.traceBatches, 0);
  assert.deepEqual(runs.on.items, runs.off.items, "items: the same rows, byte for byte");
  assert.deepEqual(runs.on.aux, runs.off.aux, "aux_items: the same rows, byte for byte");
  const notStored = () => {
    const stored = new Set(env.DB.rows("SELECT nm_rowid FROM items UNION SELECT nm_rowid FROM aux_items").map((x) => x.nm_rowid));
    return env.NEWS.db.prepare("SELECT rowid AS id, source_key FROM items").all().filter((x) => !stored.has(x.id));
  };
  const sumN = () => traceRows(env).reduce((k, x) => k + x.n, 0);
  const missing = notStored();
  assert.equal(sumN(), missing.length);
  assert.equal(r.unrouted, missing.length);
  const reason = Object.fromEntries(traceRows(env).map((x) => [x.source_key, x.reason]));
  assert.deepEqual(reason, { site_syn: "ops_source", probe_syn: "ops_source", [MANAGED]: "covered_copy", [PICK.excluded]: "excluded", [EDGAR]: "no_route" });
  for (const x of traceRows(env)) {
    const ids = missing.filter((m) => m.source_key === x.source_key).map((m) => m.id);
    assert.deepEqual(JSON.parse(x.nm_rowids), ids.slice(0, 50), x.source_key);
    assert.deepEqual([x.n, x.first_rowid, x.last_rowid], [ids.length, ids[0], ids.at(-1)], x.source_key);
  }

  // Run 2: site_syn goes from 30 ids to the first 50 of 60; probe_syn keeps its first 50.
  const before = Object.fromEntries(traceRows(env).map((x) => [x.source_key, x]));
  bulkNews(env, [...Array(30).fill("site_syn"), ...Array(20).fill("probe_syn")], 1000);
  await ingest(env);
  const after = Object.fromEntries(traceRows(env).map((x) => [x.source_key, x]));
  const site = notStored().filter((m) => m.source_key === "site_syn").map((m) => m.id);
  assert.deepEqual([after.site_syn.n, JSON.parse(after.site_syn.nm_rowids)], [60, site.slice(0, 50)]);
  assert.deepEqual([after.probe_syn.n, after.probe_syn.nm_rowids], [before.probe_syn.n + 20, before.probe_syn.nm_rowids]);
  assert.equal(after.probe_syn.last_rowid, 1050);
  assert.equal(sumN(), notStored().length);
});

test("GU-2: every bound JSON of the write is at most 60,000 bytes; 600 sources of 50 rows each are all written", async () => {
  const env = baseEnv();
  const bound = [];
  env.DB = spyDb(env.DB, { onBatch: (stmts) => { for (const s of stmts) if (/^INSERT INTO intake_unrouted/.test(s.sql)) bound.push(s.args[0]); } });
  const tally = T.newTally(env);
  const scanned = [];
  for (let k = 0; k < 600; k++) {
    const key = `probe_syn_${"x".repeat(100)}_${k}`;
    for (let j = 0; j < 50; j++) scanned.push({ nm_rowid: 100_000 + k * 50 + j, source_key: key, first_seen: `${D}T12:00:00.000Z` });
  }
  T.noteUnrouted(tally, scanned);
  assert.equal(await T.traceUnrouted(env, tally, iso(NOW)), 30_000);
  assert.ok(bound.length >= 2, `${bound.length} statements`);
  for (const b of bound) assert.ok(Buffer.byteLength(b) <= 60_000, `${Buffer.byteLength(b)} bytes`);
  const rows = traceRows(env);
  assert.equal(rows.length, 600);
  assert.ok(rows.every((x) => x.n === 50 && JSON.parse(x.nm_rowids).length === 50 && x.source_key.length <= 120));
});

// --- GU-3, GU-4: a re-added URL, a replayed window ---------------------------------------------------
test("GU-3: a row news-monitor added again under the same URL is folded by Coverage and counted same_url, a Coverage-owned counterparty's too; a rival's re-added URL that Auxiliary stores is not counted", async () => {
  const env = baseEnv();
  const cases = [["own-0d", PICK.own, 0], ["own-again", PICK.own, 0, "own-0d"], ["rival-0d", PICK.rival, 0], ["rival-again", PICK.rival, 0, "rival-0d"],
    ["cp-0d", PICK.cp, 0], ["cp-again", PICK.cp, 0, "cp-0d"]];
  const labels = windowNews(env, cases, { tag: "again" });
  await ingest(env);
  await ingestAux(env);
  const got = byLabel(env, labels);
  assert.deepEqual(Object.keys(got).sort(), ["cp-again", "own-again"]);
  assert.deepEqual([got["own-again"].reason, got["own-again"].n, got["own-again"].source], ["same_url", 1, PICK.own]);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM items WHERE url = ?", "https://example.com/syn/again/own-0d")[0].n, 1, "Coverage keeps the first row");
  const idOf = (label) => Number(Object.keys(labels).find((id) => labels[id] === label));
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM aux_items WHERE nm_rowid = ?", idOf("rival-again"))[0].n, 1, "Auxiliary stores the rival's copy");
  // A counterparty source auxRoute also names: Coverage owns its rows, so Auxiliary never stores the fold either.
  assert.ok(auxRoute(PICK.cp) != null, "auxRoute names the counterparty source");
  assert.deepEqual([got["cp-again"].reason, got["cp-again"].n, got["cp-again"].source], ["same_url", 1, PICK.cp]);
  for (const table of ["items", "aux_items"]) {
    assert.equal(env.DB.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE nm_rowid = ?`, idOf("cp-again"))[0].n, 0, `${table} does not hold the counterparty's fold`);
  }
});

test("GU-4: a window replayed after a cursor reset adds 0: the same counts and ids, and no stored row is counted as a fold", async () => {
  const env = baseEnv();
  windowNews(env);
  await ingest(env);
  await ingestAux(env);
  const first = traceRows(env);
  for (const cursor of ["0", "8"]) {
    env.DB.db.prepare("UPDATE meta SET value = ? WHERE key = 'nm_cursor'").run(cursor);
    const r = await ingest(env);
    assert.equal(r.inserted, 0);
    assert.deepEqual(traceRows(env), first, `replay from ${cursor}`);
  }
});

// --- GU-5, GU-5b: fail-open ----------------------------------------------------------------------------
test("GU-5: with intake_unrouted missing, both ingests store the record's rows, the cursor advances and the trace warns once", async () => {
  const { out, warns } = await warnsOf(() => fixedClock(async () => {
    const env = baseEnv();
    env.DB.exec("DROP TABLE intake_unrouted");
    const labels = windowNews(env);
    const r = await ingest(env);
    await ingestAux(env);
    const again = await ingest(env);
    return { r, again, stored: storedTuples(env, labels) };
  }));
  assert.deepEqual(out.stored, want().stored);
  assert.equal(out.r.cursor, 19);
  assert.ok(!("unrouted" in out.r) && !("unrouted" in out.again), "nothing was written");
  assert.equal(warns.length, 1, warns.join("\n"));
  assert.match(warns[0], /^intake trace: write unavailable/);
});

test("GU-5b: a trace write that never answers: ingest returns at the 8-second timer with the cursor advanced, one warning", async () => {
  const env = baseEnv();
  windowNews(env);
  let reached = false;
  env.DB = spyDb(env.DB, { onBatch: (stmts) => (names(stmts) ? ((reached = true), new Promise(() => {})) : undefined) });
  const warn = mock.method(console, "warn", () => {});
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let done = null;
    const p = ingest(env).then((r) => { done = r; });
    for (let i = 0; i < 1000 && !reached; i++) await flush();
    assert.ok(reached, "the trace write was sent");
    for (let i = 0; i < 10; i++) await flush();
    mock.timers.tick(T.TRACE_TIMEOUT_MS - 1);
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(done, null, "still waiting before the timer");
    mock.timers.tick(1);
    for (let i = 0; i < 100 && !done; i++) await flush();
    await p;
    assert.equal(T.TRACE_TIMEOUT_MS, 8_000);
    assert.equal(done.cursor, 19);
    assert.ok(!("unrouted" in done));
    assert.equal(env.DB.rows("SELECT value FROM meta WHERE key = 'nm_cursor'")[0].value, "19", "the cursor was written before the trace");
    const w = warn.mock.calls.map((c) => String(c.arguments[0])).filter((x) => x.startsWith("intake trace"));
    assert.deepEqual(w, ["intake trace: write unavailable"]);
  } finally {
    mock.timers.reset();
    warn.mock.restore();
  }
});

test("GU-5: an ingest that throws in its second window still counts the first window's rows and rethrows the same error; after the next run the day's tile reads ok", async () => {
  await fixedClock(async () => {
    const env = baseEnv();
    env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('intake_trace_since', ?)").run("2026-11-01T00:00:00.000Z");
    bulkNews(env, RUN1());
    const news = env.NEWS, boom = new Error("synthetic window read failure");
    let windows = 0;
    env.NEWS = spyDb(news, { onPrepare: (sql) => { if (sql.startsWith("SELECT MAX(rowid) AS hi") && ++windows === 2) throw boom; } });
    const { warns } = await warnsOf(() => assert.rejects(ingest(env), (e) => e === boom, "the window's own error"));
    env.NEWS = news;
    assert.deepEqual(warns, []);
    assert.equal(env.DB.rows("SELECT value FROM meta WHERE key = 'nm_cursor'")[0].value, "400", "window 1 committed");
    // Window 1's rows no pipeline stores, counted by the run that threw.
    const unrouted = new Set(["site_syn", "probe_syn", MANAGED, PICK.excluded, EDGAR]);
    const first = traceRows(env);
    assert.equal(first.reduce((k, x) => k + x.n, 0), RUN1().slice(0, 400).filter((k) => unrouted.has(k)).length);
    assert.ok(first.every((x) => x.last_rowid <= 400), "window 1 only");
    // The next run takes windows 2 and 3; the day then balances.
    const r = await ingest(env);
    await ingestAux(env);
    assert.equal(r.cursor, 1000);
    const stored = new Set(env.DB.rows("SELECT nm_rowid FROM items UNION SELECT nm_rowid FROM aux_items").map((x) => x.nm_rowid));
    const missing = news.db.prepare("SELECT rowid AS id FROM items").all().filter((x) => !stored.has(x.id)).length;
    assert.equal(traceRows(env).reduce((k, x) => k + x.n, 0), missing);
    const tile = (await C.runChecks(env, { now: NOW, day: D })).rows.find((x) => x.check_id === "intake");
    assert.deepEqual([tile.status, tile.value, tile.detail.collected, tile.detail.reason], ["ok", 0, 1000, undefined]);
  });
});

// --- GU-6: the switch off --------------------------------------------------------------------------------
test("GU-6: INTAKE_TRACE=off (any case, spaces): no statement names intake_unrouted in ingest or in the tile; the tile warns not_recording; other values are on", async () => {
  for (const off of ["off", " OFF ", "Off"]) {
    const seen = [];
    const env = baseEnv({ INTAKE_TRACE: off });
    env.DB = spyDb(env.DB, { onPrepare: (sql) => seen.push(sql) });
    windowNews(env);
    const r = await ingest(env);
    await ingestAux(env);
    const checks = await C.runChecks(env, { now: NOW, day: D });
    assert.ok(!("unrouted" in r));
    assert.ok(!seen.some((sql) => /intake_unrouted|intake_trace_since/.test(sql)), off);
    assert.equal(traceRows(env).length, 0);
    const tile = checks.rows.find((x) => x.check_id === "intake");
    assert.deepEqual([tile.status, tile.value, tile.expect, tile.detail], ["warn", null, 0, { reason: "not_recording" }], off);
  }
  for (const on of ["", "on", "0", "false", "no"]) {
    const env = baseEnv({ INTAKE_TRACE: on });
    windowNews(env);
    await ingest(env);
    assert.equal(traceRows(env).length, Object.keys(WINDOW_REASONS).length, JSON.stringify(on));
  }
});

// --- GU-7: the tile --------------------------------------------------------------------------------------
// The GU-0 window through both ingests; day D holds the 14 case rows (6 stored, 8 counted).
async function tileEnv() {
  const env = baseEnv();
  windowNews(env);
  await ingest(env);
  await ingestAux(env);
  return env;
}
const tileOf = async (env, day = D) => {
  const r = await C.runChecks(env, { now: NOW, day });
  return { tile: r.rows.find((x) => x.check_id === "intake"), others: Object.fromEntries(r.rows.filter((x) => x.check_id !== "intake").map((x) => [x.check_id, x.status])) };
};
const setMeta = (env, key, value) => env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);

test("GU-7: the intake tile: ok when collected = stored + unrouted or nothing was collected; red, partial, lag, over and error as their cause; the other tiles unchanged", async () => {
  const base = await tileOf(await tileEnv());
  assert.deepEqual([base.tile.status, base.tile.value, base.tile.expect], ["ok", 0, 0]);
  const d = base.tile.detail;
  assert.deepEqual([d.collected, d.collected_in_bound, d.stored, d.unrouted, d.bound, d.hi], [14, 14, 6, 8, 19, 19]);
  assert.deepEqual(d.by_reason, { covered_copy: 2, excluded: 1, no_route: 1, ops_source: 3, same_url: 1 });
  assert.ok(!("reason" in d));
  // Nothing collected that day.
  const none = await tileOf(await tileEnv(), "2026-11-22");
  assert.deepEqual([none.tile.status, none.tile.value, none.tile.detail], ["ok", 0, { collected: 0 }]);

  const cases = [
    // A counted row lost, the trace running since before the day: red, one row unexplained.
    ["red", 1, "unexplained", (env) => { env.DB.exec("DELETE FROM intake_unrouted WHERE reason = 'no_route'"); setMeta(env, "intake_trace_since", "2026-11-01T00:00:00.000Z"); }],
    // The same loss on a day the trace began during (or with no start recorded): partial.
    ["warn", 1, "partial", (env) => { env.DB.exec("DELETE FROM intake_unrouted WHERE reason = 'no_route'"); setMeta(env, "intake_trace_since", `${D}T09:00:00.000Z`); }],
    ["warn", 1, "partial", (env) => { env.DB.exec("DELETE FROM intake_unrouted WHERE reason = 'no_route'"); env.DB.exec("DELETE FROM meta WHERE key = 'intake_trace_since'"); }],
    // A cursor short of the day's last row: lag; the value is the day's rows past it.
    ["warn", 7, "lag", (env) => setMeta(env, "aux_nm_cursor", "12")],
    ["warn", 14, "lag", (env) => env.DB.exec("DELETE FROM meta WHERE key = 'aux_nm_cursor'")],
    // Counted twice: over.
    ["warn", 2, "over", (env) => env.DB.db.prepare(`INSERT INTO intake_unrouted (day, source_key, reason, n, first_rowid, last_rowid, updated_at)
      VALUES (?, 'syn_twice', 'no_route', 2, 500, 501, ?)`).run(D, iso(NOW))],
  ];
  for (const [status, value, reason, fault] of cases) {
    const env = await tileEnv();
    fault(env);
    const r = await tileOf(env);
    assert.deepEqual([r.tile.status, r.tile.value, r.tile.detail.reason], [status, value, reason], reason);
    assert.deepEqual(r.others, base.others, `${reason}: the other tiles`);
  }
  // No news-monitor binding, or a read that throws: error.
  for (const [what, news] of [["missing", undefined], ["throws", { prepare() { throw new Error("synthetic news failure"); } }]]) {
    const env = await tileEnv();
    const r = await tileOf({ ...env, NEWS: news });
    assert.equal(r.tile.status, "error", what);
    assert.deepEqual(r.others, base.others, `${what}: the other tiles`);
  }
  // The checks' own bookkeeping counts the new id.
  assert.equal(C.CHECKS.at(-1), "intake");
});

test("GU-7: the tile's and the write's statements read by index: no full scan of items, aux_items or intake_unrouted; news-monitor by one covering index scan", () => {
  const plan = (db, sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
  const z = zenithDb().db;
  const stored = plan(z, T.INTAKE_SQL.stored);
  assert.ok(stored.some((d) => /^SEARCH items USING INDEX idx_items_seen/.test(d)) && stored.some((d) => /^SEARCH aux_items USING INDEX aux_items_seen/.test(d)), stored.join("; "));
  assert.deepEqual(plan(z, T.INTAKE_SQL.unrouted).filter((d) => /intake_unrouted/.test(d)), ["SEARCH intake_unrouted USING PRIMARY KEY (day=?)"]);
  assert.ok(plan(z, T.INTAKE_SQL.meta).every((d) => d.startsWith("SEARCH meta")));
  assert.ok(plan(z, T.TRACE_SQL.stored).some((d) => /^SEARCH items USING COVERING INDEX/.test(d)));
  for (const sql of [T.INTAKE_SQL.stored, T.INTAKE_SQL.unrouted, T.TRACE_SQL.stored]) {
    assert.ok(!plan(z, sql).some((d) => /^SCAN (items|aux_items|intake_unrouted)/.test(d)), sql);
  }
  // news-monitor-db holds idx_items_notified (notified, first_seen) and no plain first_seen index.
  const n = newsDb();
  n.exec("CREATE INDEX idx_items_notified ON items (notified, first_seen)");
  assert.deepEqual(plan(n.db, T.INTAKE_SQL.collected), ["SCAN items USING COVERING INDEX idx_items_notified"]);
});

// --- GU-8, GU-9: grader routes, the app's answer -----------------------------------------------------
test("GU-8: with INTAKE_TRACE unset, on or off the window's stored rows and every grader route equal the record", async () => {
  const w = want();
  for (const extra of [{}, { INTAKE_TRACE: "on" }, { INTAKE_TRACE: "off" }]) {
    const { stored, routes, env } = await windowRun(extra);
    assert.deepEqual(stored, w.stored, JSON.stringify(extra));
    assert.deepEqual(routes, w.routes, JSON.stringify(extra));
    assert.equal(traceRows(env).length, extra.INTAKE_TRACE === "off" ? 0 : Object.keys(WINDOW_REASONS).length);
  }
});

test("GU-9: /v1/ledger gives the app the intake tile as counts only; the admin detail holds counts and codes, no row text", async () => {
  await fixedClock(async () => {
    const env = await tileEnv();
    await C.runChecks(env, { now: NOW, day: D, dry: false });
    const app = await send(env, "GET", "/v1/ledger", undefined, "app");
    assert.equal(app.status, 200);
    const tile = JSON.parse(app.text).tiles.find((t) => t.id === "intake");
    assert.deepEqual(tile, { id: "intake", label: "Every collected row is stored or counted as unrouted", status: "ok", value: 0, expect: 0 });
    const admin = await send(env, "GET", "/v1/ledger?detail=1", undefined, "admin");
    const detail = JSON.parse(admin.text).tiles.find((t) => t.id === "intake").detail;
    assert.deepEqual([detail.collected, detail.stored, detail.unrouted], [14, 6, 8]);
    assert.doesNotMatch(admin.text, /example\.com|Synthetic/);
    assert.equal((await send(env, "GET", "/v1/ledger", undefined, "grader")).status, 403);
  });
});
