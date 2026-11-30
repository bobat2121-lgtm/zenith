// Standing recall: the recall scoreboard and the grader routes over one synthetic set, recorded before the
// weekly recall check exists (GR-0). test/fixtures/recall-standing-base.json holds that record
// (GR_RECORD=1 rewrites it); every later commit only compares against it.
//   recall: status and SHA-256 of the content-type, cache-control and body of GET /v1/recall (app token)
//           and GET /v1/recall?events=1 (admin token) over synthetic recall_events rows.
//   routes: the same digests of /v1/stats, /v1/labels, /v1/recent (the fixture's ticker), /v1/aux/labels,
//           /v1/aux/recent and both claims (limit 20), after the recall reads.
// The set: synthetic recall_events rows (TST and TS2 events, a synthetic source label), SEC filing rows of a
// covered EDGAR source (stored, skipped, pending and graded; CIKs 9990001-9990003, accessions starting 999),
// skipped and pending rows of both pipelines, and news-monitor rows of that source. The intake stages run
// once at a Monday 03:12 UTC tick before the reads. Synthetic rows only (example.com and sec.gov URLs with
// synthetic CIKs and accessions, syn_* sources and run ids). The covered EDGAR source and its ticker are
// picked from the bundled catalog at run time by their properties, never named here; before hashing, the
// picked key is written as a placeholder, every covered ticker as TKR, the covered list as "COVERED" and the
// rubric versions as r-VERSION and a-VERSION. Fixed clock (mock.timers, Date only) and a fixed
// crypto.randomUUID.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { intakeStages } = await import("../worker/src/intake-stages.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/recall-standing-base.json", import.meta.url);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const iso = (ms) => new Date(ms).toISOString();
// A Monday 03:12 UTC tick; the week it checks starts on the Monday before.
const NOW = Date.parse("2026-12-07T03:12:00.000Z");
const WEEK = "2026-11-30";

// --- Catalog picks (by property; sorted, first match) ----------------------------------------------
const EDGAR = Object.keys(COVERED.sources || {}).filter((k) => k.startsWith("edgar_")).sort()[0];
const TK = COVERED.sources[EDGAR];

// --- The set ----------------------------------------------------------------------------------------
const secUrl = (cik, acc, doc = "syn-doc.htm") => `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/${doc}`;
const acc = (n) => `9990000126${String(n).padStart(8, "0")}`; // 18 digits, starting 999
let nm = 0;
function addItem(env, over = {}) {
  const n = ++nm;
  const it = { nm_rowid: 900_000 + n, source_key: "syn_press_feed", ticker: TK, url: `https://example.com/syn/recall/c/${n}`, title: `Synthetic coverage notice ${n}`,
    published: iso(NOW - 2 * DAY), nm_first_seen: iso(NOW - DAY), state: "skipped", skip_reason: "stale_on_arrival", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0)`)
    .run(it.nm_rowid, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state, it.skip_reason).lastInsertRowid);
}
function addAux(env, over = {}) {
  const n = ++nm;
  const it = { nm_rowid: 900_000 + n, source_key: "syn_aux_feed", url: `https://example.com/syn/recall/a/${n}`, title: `Synthetic auxiliary notice ${n}`,
    published: iso(NOW - 2 * DAY), nm_first_seen: iso(NOW - DAY), state: "skipped", skip_reason: "stale_on_arrival", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, ?, ?, 0, 0)`)
    .run(it.nm_rowid, it.source_key, it.url, it.title, it.published, it.nm_first_seen, it.nm_first_seen, it.state, it.skip_reason).lastInsertRowid);
}
function gradeCoverage(env, id, score) {
  const g = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'syn_run_recall', ?, 'syn-model', ?, 'digest', 'Synthetic reason', '["reason:material"]', 0.8, 1, ?)`)
    .run(id, TK, R.RUBRIC_VERSION, score, iso(NOW - 3 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', skip_reason = NULL, grade_id = ? WHERE id = ?").run(g, id);
}
function gradeAux(env, id, score) {
  const g = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, confidence, read_source, rubric_version,
      model, graded_at) VALUES (?, 'syn_run_recall_aux', 'Synthco', ?, 'digest', 'Synthetic aux reason', '[]', '["reason:material"]', 0.8, 1, ?, 'syn-model', ?)`)
    .run(id, score, R.AUX_RUBRIC_VERSION, iso(NOW - 3 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', skip_reason = NULL, grade_id = ? WHERE id = ?").run(g, id);
}
function addEvent(env, e) {
  env.DB.db.prepare(`INSERT INTO recall_events (id, ticker, event, event_date, kind, public_url, status, captured_kind, captured_item_id, captured_ref, first_seen,
      lag_days, verdict, verdict_ref, notes, source, checked_at, loaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, 'syn-audit', ?, ?)`)
    .run(e.id, e.ticker, e.event, e.date, e.kind, e.url ?? null, e.status, e.kind_of ?? null, e.item ?? null, e.first_seen ?? null, e.lag ?? null,
      iso(NOW - 10 * DAY), iso(NOW - 9 * DAY));
}
function addNews(env, rows) {
  for (const r of rows) env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)")
    .run(r.source_key, r.url, r.title ?? "Synthetic filing", r.published ?? null, r.first_seen);
}

// The set, in a fresh database. Returns { env, ids } (ids by case label).
function buildSet(extra = {}) {
  nm = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  const ids = {};
  const weekAt = (d, h = 14) => iso(Date.parse(`${WEEK}T00:00:00.000Z`) + d * DAY + h * HOUR);
  ids["c-filing-stored"] = addItem(env, { source_key: EDGAR, url: secUrl(9990001, acc(1)), title: "8-K Synthetic current report", published: weekAt(0, 13),
    nm_first_seen: weekAt(0), state: "pending", skip_reason: null });
  gradeCoverage(env, ids["c-filing-stored"], 72);
  ids["c-filing-pending"] = addItem(env, { source_key: EDGAR, url: secUrl(9990001, acc(2)), title: "10-Q Synthetic quarterly report", published: weekAt(2, 12),
    nm_first_seen: weekAt(2), state: "pending", skip_reason: null });
  ids["c-filing-skipped"] = addItem(env, { source_key: EDGAR, url: secUrl(9990001, acc(3)), title: "4 Synthetic insider form", published: weekAt(3, 12),
    nm_first_seen: weekAt(3), skip_reason: "stale_on_arrival" });
  ids["c-stale"] = addItem(env, { title: "Synthetic coverage order worth $12 million", published: iso(NOW - 40 * DAY), nm_first_seen: weekAt(1) });
  ids["c-rival"] = addItem(env, { source_key: "syn_rival_feed", skip_reason: "rival_no_key_account", nm_first_seen: weekAt(4) });
  ids["c-wire"] = addItem(env, { source_key: "syn_wire_feed", url: "https://www.prnewswire.com/news-releases/syn-recall-1.html", nm_first_seen: weekAt(2) });
  ids["c-pending"] = addItem(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 2 * HOUR) });
  ids["a-stale"] = addAux(env, { title: "Synthetic auxiliary contract of $40 million", nm_first_seen: weekAt(1) });
  ids["a-seed"] = addAux(env, { skip_reason: "archive_seed", published: null, nm_first_seen: weekAt(3) });
  ids["a-pending"] = addAux(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 2 * HOUR) });
  ids["a-graded"] = addAux(env, { state: "pending", skip_reason: null, nm_first_seen: iso(NOW - 9 * HOUR) });
  gradeAux(env, ids["a-graded"], 76);
  addEvent(env, { id: "TST-1", ticker: "TST", event: "Synthetic filing event", date: "2026-11-02", kind: "filing", status: "on_time",
    url: "https://www.sec.gov/Archives/edgar/data/9990001/999000012600000001/syn.htm", kind_of: "coverage", item: ids["c-filing-stored"],
    first_seen: iso(NOW - 30 * DAY), lag: 0.2 });
  addEvent(env, { id: "TST-2", ticker: "TST", event: "Synthetic regulator event", date: "2026-11-05", kind: "regulator", status: "late", lag: 3.5 });
  addEvent(env, { id: "TS2-1", ticker: "TS2", event: "Synthetic news event", date: null, kind: "news", status: "missed" });
  addNews(env, [
    { source_key: EDGAR, url: secUrl(9990001, acc(1)), first_seen: weekAt(0) },
    { source_key: EDGAR, url: secUrl(9990001, acc(4)), first_seen: weekAt(1) },
  ]);
  return { env, ids };
}

// --- Digests ----------------------------------------------------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TICKERS = new RegExp(`\\b(?:${[...COVERED.tickers].sort((a, b) => b.length - a.length).map(esc).join("|")})\\b`, "g");
function normalize(text) {
  let s = text.split(JSON.stringify(COVERED.tickers)).join('"COVERED"').split(JSON.stringify(EDGAR)).join('"SRC_edgar"');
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
const RECALL = [["/v1/recall", "app"], ["/v1/recall?events=1", "admin"]];
const ROUTES = [
  ["GET", "/v1/stats"], ["GET", "/v1/labels"], ["GET", `/v1/recent?ticker=${TK}`], ["GET", "/v1/aux/labels"], ["GET", "/v1/aux/recent"],
  ["POST", "/v1/queue/claim", { limit: 20, run_id: "syn_run_recall_claim", model: "syn-model" }],
  ["POST", "/v1/aux/claim", { limit: 20, run_id: "syn_run_recall_claim_aux", model: "syn-model" }],
];
// The recall reads first, then the grader routes; before (env) runs first when given.
async function readAll(env, before) {
  const recall = {}, routes = {};
  if (before) await before(env);
  for (const [path, role] of RECALL) recall[`${role} ${path}`] = digest(await send(env, "GET", path, undefined, role));
  for (const [method, path, body] of ROUTES) routes[normalize(`${method} ${path}`)] = digest(await send(env, method, path, body));
  return { recall, routes };
}
const setRun = (extra = {}, before) => fixedClock(async () => {
  const { env, ids } = buildSet(extra);
  return { ...(await readAll(env, before)), env, ids };
});
const want = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

test("GR-0: the catalog pick exists", () => {
  assert.ok(EDGAR && TK, "a covered EDGAR source with a ticker");
});

// RECALL_CHECK: "off" names a switch this record's commit does not read; later commits keep this exact
// call, so the same record is the switch's off proof.
test("GR-0: the recall scoreboard and the grader routes over the synthetic set, after a Monday 03:12 UTC tick of the intake stages, equal the record", async () => {
  const { recall, routes } = await setRun({ RECALL_CHECK: "off" }, (env) => intakeStages(env, { now: NOW }));
  if (process.env.GR_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "GR-0 (test/recall-standing.test.js): GET /v1/recall and grader route digests over one synthetic set, recorded before the weekly recall check", recall, routes }, null, 1)}\n`);
  }
  const w = want();
  assert.deepEqual(Object.keys(recall), Object.keys(w.recall), "the same recall reads");
  for (const [path, d] of Object.entries(w.recall)) assert.equal(recall[path], d, path);
  assert.deepEqual(Object.keys(routes), Object.keys(w.routes), "the same routes");
  for (const [name, d] of Object.entries(w.routes)) assert.equal(routes[name], d, name);
});
