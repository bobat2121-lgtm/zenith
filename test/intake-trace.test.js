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
