// Triage: the Left out answers and the grader routes over one synthetic set of skipped rows, recorded
// before the triage score exists (GT-0). test/fixtures/triage-base.json holds that record (GT_RECORD=1
// rewrites it); every later commit only compares against it.
//   left-out: status and SHA-256 of the content-type, cache-control and body of GET /v1/left-out (app
//             token) for coverage and aux, a reason, a wider window, a short limit, and an unknown sort.
//   routes  : the same digests of /v1/stats, /v1/labels, /v1/recent (the fixture's ticker),
//             /v1/aux/labels, /v1/aux/recent and both claims (limit 20), after the Left out reads.
// The set: skipped rows of every reason Left out shows or hides (stale, rival, archive seed, undated
// burst, muted with its source muted, a story copy, a row whose twin is on the other page, a row 200
// days old), pending rows for the claims and one graded row per pipeline. Synthetic rows only
// (example.com URLs, syn_* sources and run ids). The covered ticker and own-lane source are picked from
// the bundled catalog at run time by their properties, never named here; before hashing, the picked key
// is written as a placeholder, every covered ticker as TKR, the covered list as "COVERED" and the rubric
// versions as r-VERSION and a-VERSION. Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { isRecordSource, isRegisterSource, isFpdsSource } = await import("../worker/src/records.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/triage-base.json", import.meta.url);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.parse("2026-11-24T06:00:00.000Z");

// --- Catalog picks (by property; sorted, first match) ----------------------------------------------
const keys = (o) => Object.keys(o || {}).sort();
const special = (k) => isRecordSource(k) || isRegisterSource(k) || isFpdsSource(k) || k.startsWith("legistar_") || k.startsWith("edgar_");
const OWN = keys(COVERED.sources).find((k) => !special(k) && !Object.hasOwn(COVERED.counterparty || {}, k) && Boolean(R.MATCH[COVERED.sources[k]]));
const TK = COVERED.sources[OWN];

// --- The set ----------------------------------------------------------------------------------------
let nm = 0;
function addItem(env, over = {}) {
  const n = ++nm;
  const it = { nm_rowid: 700_000 + n, source_key: "syn_press_feed", ticker: TK, url: `https://example.com/syn/triage/c/${n}`, title: `Synthetic coverage notice ${n}`,
    published: iso(NOW - 2 * DAY), nm_first_seen: iso(NOW - DAY), state: "skipped", skip_reason: "stale_on_arrival", story_of: null, excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, story_of, excerpt) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0, ?, ?)`)
    .run(it.nm_rowid, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state, it.skip_reason, it.story_of,
      it.excerpt).lastInsertRowid);
}
function addAux(env, over = {}) {
  const n = ++nm;
  const it = { nm_rowid: 700_000 + n, source_key: "syn_aux_feed", entity_key: "synthco", entity_name: "Synthco", url: `https://example.com/syn/triage/a/${n}`,
    title: `Synthetic auxiliary notice ${n}`, published: iso(NOW - 2 * DAY), nm_first_seen: iso(NOW - DAY), state: "skipped", skip_reason: "stale_on_arrival",
    coverage_subject: 0, story_of: null, excerpt: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject, story_of, excerpt) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, ?, 0, ?, ?, ?)`)
    .run(it.nm_rowid, it.source_key, it.entity_key, it.entity_name, it.url, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state, it.skip_reason,
      it.coverage_subject, it.story_of, it.excerpt).lastInsertRowid);
}
function gradeCoverage(env, id, score) {
  const g = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'syn_run_triage', ?, 'syn-model', ?, 'digest', 'Synthetic reason', '["reason:material"]', 0.8, 1, ?)`)
    .run(id, TK, R.RUBRIC_VERSION, score, iso(NOW - 3 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', skip_reason = NULL, grade_id = ? WHERE id = ?").run(g, id);
}
function gradeAux(env, id, score) {
  const g = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, confidence, read_source, rubric_version,
      model, graded_at) VALUES (?, 'syn_run_triage_aux', 'Synthco', ?, 'digest', 'Synthetic aux reason', '[]', '["reason:material"]', 0.8, 1, ?, 'syn-model', ?)`)
    .run(id, score, R.AUX_RUBRIC_VERSION, iso(NOW - 3 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', skip_reason = NULL, grade_id = ? WHERE id = ?").run(g, id);
}

// The set, in a fresh database. Returns { env, ids } (ids by case label).
function buildSet(extra = {}) {
  nm = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, note, updated_at) VALUES ('syn_muted_feed', 'mute', NULL, ?)").run(iso(NOW - 5 * DAY));
  const ids = {};
  ids["c-stale"] = addItem(env, { title: "Synthetic coverage order worth $12 million", published: iso(NOW - 40 * DAY), nm_first_seen: iso(NOW - 2 * DAY) });
  ids["c-rival"] = addItem(env, { source_key: "syn_rival_feed", skip_reason: "rival_no_key_account", nm_first_seen: iso(NOW - 3 * HOUR) });
  ids["c-seed"] = addItem(env, { skip_reason: "archive_seed", published: null, nm_first_seen: iso(NOW - 3 * DAY) });
  ids["c-burst"] = addItem(env, { skip_reason: "undated_burst", published: null, nm_first_seen: iso(NOW - 4 * DAY) });
  ids["c-old"] = addItem(env, { published: iso(NOW - 400 * DAY), nm_first_seen: iso(NOW - 200 * DAY) });
  ids["c-muted"] = addItem(env, { source_key: "syn_muted_feed", skip_reason: "muted_source", nm_first_seen: iso(NOW - 5 * HOUR) });
  ids["c-canonical"] = addItem(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 6 * HOUR) });
  ids["c-copy"] = addItem(env, { skip_reason: "story_dup", story_of: ids["c-canonical"], nm_first_seen: iso(NOW - 5 * HOUR) });
  ids["c-own"] = addItem(env, { source_key: OWN, title: `[${TK}] Synthetic 10-Q quarterly report, revenue up 12%`, published: iso(NOW - 30 * DAY),
    nm_first_seen: iso(NOW - 7 * HOUR), excerpt: "Synthetic page text with a $3.5 billion figure." });
  ids["c-twin"] = addItem(env, { source_key: "syn_wire_feed", nm_first_seen: iso(NOW - 8 * HOUR) });
  ids["c-pending"] = addItem(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 2 * HOUR) });
  ids["c-graded"] = addItem(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 9 * HOUR) });
  gradeCoverage(env, ids["c-graded"], 74);
  ids["a-stale"] = addAux(env, { title: "Synthetic auxiliary contract of $40 million", nm_first_seen: iso(NOW - 2 * DAY) });
  ids["a-seed"] = addAux(env, { skip_reason: "archive_seed", published: null, nm_first_seen: iso(NOW - 3 * DAY) });
  ids["a-oncov"] = addAux(env, { skip_reason: "on_coverage", coverage_subject: 1, nm_first_seen: iso(NOW - 4 * HOUR) });
  ids["a-old"] = addAux(env, { published: null, skip_reason: "archive_seed", nm_first_seen: iso(NOW - 200 * DAY) });
  ids["a-muted"] = addAux(env, { source_key: "syn_muted_feed", skip_reason: "muted_source", nm_first_seen: iso(NOW - 5 * HOUR) });
  // The coverage row's twin: the same news-monitor row, pending on Auxiliary.
  const twinRow = env.DB.rows("SELECT nm_rowid FROM items WHERE id = ?", ids["c-twin"])[0].nm_rowid;
  ids["a-twin"] = addAux(env, { nm_rowid: twinRow, state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 8 * HOUR) });
  ids["a-pending"] = addAux(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 2 * HOUR) });
  ids["a-graded"] = addAux(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 9 * HOUR) });
  gradeAux(env, ids["a-graded"], 76);
  return { env, ids };
}

// --- Digests ----------------------------------------------------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TICKERS = new RegExp(`\\b(?:${[...COVERED.tickers].sort((a, b) => b.length - a.length).map(esc).join("|")})\\b`, "g");
function normalize(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"').split(JSON.stringify(OWN)).join('"SRC_own"');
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
const LEFT_OUT = [
  "/v1/left-out", "/v1/left-out?kind=aux", "/v1/left-out?kind=coverage&reason=archive_seed", "/v1/left-out?kind=aux&reason=archive_seed",
  "/v1/left-out?kind=coverage&reason=stale_on_arrival&days=30", "/v1/left-out?kind=coverage&days=90&limit=3", "/v1/left-out?kind=coverage&sort=newest",
];
const ROUTES = [
  ["GET", "/v1/stats"], ["GET", "/v1/labels"], ["GET", `/v1/recent?ticker=${TK}`], ["GET", "/v1/aux/labels"], ["GET", "/v1/aux/recent"],
  ["POST", "/v1/queue/claim", { limit: 20, run_id: "syn_run_triage_claim", model: "syn-model" }],
  ["POST", "/v1/aux/claim", { limit: 20, run_id: "syn_run_triage_claim_aux", model: "syn-model" }],
];
// Left out first (app token), then the grader routes; before (env) runs first when given.
async function readAll(env, before) {
  const leftOut = {}, routes = {};
  if (before) await before(env);
  for (const path of LEFT_OUT) leftOut[path] = digest(await send(env, "GET", path, undefined, "app"));
  for (const [method, path, body] of ROUTES) routes[normalize(`${method} ${path}`)] = digest(await send(env, method, path, body));
  return { leftOut, routes };
}
const setRun = (extra = {}, before) => fixedClock(async () => {
  const { env, ids } = buildSet(extra);
  return { ...(await readAll(env, before)), env, ids };
});
const want = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

test("GT-0: the catalog pick exists", () => {
  assert.ok(OWN && TK, "a covered company's own source with a ticker");
});

// TRIAGE: "off" names a switch this record's commit does not read; later commits keep this exact
// call, so the same record is the switch's off proof.
test("GT-0: the Left out answers and the grader routes over the synthetic set equal the record", async () => {
  const { leftOut, routes } = await setRun({ TRIAGE: "off" });
  if (process.env.GT_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "GT-0 (test/triage.test.js): GET /v1/left-out and grader route digests over one synthetic set of skipped rows, recorded before the triage score", leftOut, routes }, null, 1)}\n`);
  }
  const w = want();
  assert.deepEqual(Object.keys(leftOut), Object.keys(w.leftOut), "the same Left out reads");
  for (const [path, d] of Object.entries(w.leftOut)) assert.equal(leftOut[path], d, path);
  assert.deepEqual(Object.keys(routes), Object.keys(w.routes), "the same routes");
  for (const [name, d] of Object.entries(w.routes)) assert.equal(routes[name], d, name);
});
