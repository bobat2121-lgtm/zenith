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
//
// Then the weekly recall check (recall-standing.js), its stage, its two tiles and its admin action:
//   GR-1   the daily index parser (covered CIKs only, once per accession and CIK: one accession under two
//          covered CIKs is two rows); form families; URLs, accessions, weeks.
//   GR-2   covered CIKs: each edgar_ source's most common CIK among its newest 40 stored URLs, read per
//          source (a quiet source behind 1,000 newer rows of a busy one keeps its CIK); keys chunked at 90.
//   GR-3   stored (with the lag), collected_only, missed; families; the tile counts current, periodic and
//          offering losses only; the 4-week re-check only raises a status; the plans.
//   GR-3b  600 filings: every bound JSON at most 60,000 bytes and 200 rows, every row written; the re-check too.
//   GR-4   fetch rules: only www.sec.gov daily-index URLs, the SEC User-Agent, no redirect, secPace; none
//          without CONTACT_EMAIL; a busy lease skips; the lease is given back; the 4 MB cap; 404 is no index;
//          a failure stops the run's fetches and the tile is error. A 403 (a market holiday answers one) is held:
//          no index when a later request of the run answered 200, else one probe of the run's last 200 day decides
//          (at most 6 requests); no 200 in the run, a failed probe, or a failure that stopped the run: failed.
//          A 403 with a Location header or a followed redirect, a 3xx and a 429 stop the run as before. The
//          probe's body is cancelled unread; its timeout is 10 s; with less than that and a 5 s margin left on
//          the run's lease there is no probe (failed); the run gives back only the lease it took.
//   GR-4b  sec-parties' pause: no fetch, tile warn sec_paused, the next window runs; the news-monitor read
//          carries LIMIT 5000 and reads its primary key.
//   GR-5   the Monday windows and the done mark; RECALL_CHECK=off sends no statement; the weekly tiles in
//          GET /v1/ledger (after the reported ones, stale after 9 days, shown past the 14 days through one read
//          bounded to 60 days); the report action cannot write them.
//   GR-6   the sample: deterministic, at most 5 per class and pipeline, the triage score joined, one pick per
//          week; outcomes after Grade it and a grade; the tile warns on a sampled row graded 40 or more.
//   GR-7   fail-open: tables missing, a fetch that throws, the cron with the tables missing.
//   GR-8   /v1/recall and every grader route equal the record with the switch unset, on or off, after the stage ran.
//   GR-9   the recall_check action: a dry run writes only the lease; a real run writes and is audited; refusals.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, FakeD1, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { intakeStages } = await import("../worker/src/intake-stages.js");
const R = await import("../worker/src/rubric.generated.js");
const M = await import("../worker/src/recall-standing.js");
const C = await import("../worker/src/ledger-checks.js");
const T = await import("../worker/src/triage.js");
const { secUserAgent, takeSecLease } = await import("../worker/src/excerpt.js");
const { PAUSE_META } = await import("../worker/src/sec-parties.js");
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

// --- Helpers for the recall tests ---------------------------------------------------------------------
const W = WEEK; // the week a run at NOW checks
const W2 = "2026-12-07";
const AT2 = Date.parse("2026-12-14T03:12:00.000Z"); // the run that checks W2
const DAYS = M.weekDays(W);
const noPace = async () => {};
const SYN = { tickers: ["TST", "TS2"], sources: { edgar_syn_one: "TST", edgar_syn_two: "TS2", edgar_syn_three: "TST", syn_own_feed: "TST" },
  channels: { syn_own_feed: "example.com" }, media_accounts: {} };
// news-monitor's items table as it is: primary key (source_key, url).
function nmDb() {
  const d = new FakeD1();
  d.exec(`CREATE TABLE items (source_key TEXT NOT NULL, url TEXT NOT NULL, title TEXT, published TEXT, category TEXT, first_seen TEXT NOT NULL,
    notified INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (source_key, url)); CREATE INDEX idx_items_notified ON items (notified, first_seen);`);
  return d;
}
const freshEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: nmDb(), ...TOKENS, CONTACT_EMAIL: "ops@example.com", ...extra });
const accN = (n) => `999${String(n).padStart(15, "0")}`; // 18 digits, starting 999
const dash = (a) => `${a.slice(0, 10)}-${a.slice(10, 12)}-${a.slice(12)}`;
const line = (cik, form, day, a) => `${cik}|SYNTHETIC FILER ${cik}|${form}|${day.replace(/-/g, "")}|edgar/data/${cik}/${dash(a)}.txt`;
const indexText = (lines) => ["Description:           Synthetic master index", "", "CIK|Company Name|Form Type|Date Filed|Filename", "-".repeat(80), ...lines, ""].join("\n");
const at = (day, h = 0) => iso(Date.parse(`${day}T00:00:00.000Z`) + h * HOUR);
let seq = 0;
function addRow(env, { table = "items", source = "syn_press_feed", url, state = "skipped", reason = "stale_on_arrival", seen = at(DAYS[1], 12), ticker = "TST" } = {}) {
  const j = ++seq;
  const u = url ?? `https://example.org/syn/recall/row/${j}`;
  const r = table === "items"
    ? env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, ingested_at, state, skip_reason, attempts)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0)`).run(500_000 + j, source, ticker, u, `Synthetic row ${j}`, seen, seen, state, state === "skipped" ? reason : null)
    : env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state,
        skip_reason, attempts, coverage_subject) VALUES (?, ?, 'synthco', 'Synthco', 'private', ?, ?, NULL, ?, ?, ?, ?, 0, 0)`)
      .run(500_000 + j, source, u, `Synthetic row ${j}`, seen, seen, state, state === "skipped" ? reason : null);
  return Number(r.lastInsertRowid);
}
function addNm(env, source, url, seen) {
  env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, 'Synthetic filing', NULL, NULL, ?, 1)")
    .run(source, url, seen);
}
// One stored filing URL per synthetic edgar_ source, long before the checked weeks: the CIK read finds them.
function seedCiks(env) {
  const old = iso(NOW - 90 * DAY);
  addRow(env, { source: "edgar_syn_one", url: secUrl(9990001, accN(9001)), seen: old });
  addRow(env, { source: "edgar_syn_two", url: secUrl(9990002, accN(9002)), seen: old, ticker: "TS2" });
  addRow(env, { source: "edgar_syn_three", url: secUrl(9990003, accN(9003)), seen: old });
}
// globalThis.fetch replaced for fn: handler(url, n, init) answers { status, text } or a Response, or throws.
async function withFetch(handler, fn) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, t: Date.now() });
    const out = await handler(String(url), calls.length, init);
    return out instanceof Response ? out : new Response(out.text ?? "", { status: out.status ?? 200, headers: { "content-type": "text/plain" } });
  };
  try { return { out: await fn(), calls }; } finally { globalThis.fetch = real; }
}
const dayOfUrl = (url) => { const m = /master\.(\d{4})(\d{2})(\d{2})\.idx$/.exec(url); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const byDay = (files) => (url) => (files[dayOfUrl(url)] != null ? { text: files[dayOfUrl(url)] } : { status: 404, text: "Not Found" });
const rowsOf = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const metaOf = (env, key) => env.DB.rows("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? null;
const plan = (db, sql, ...a) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a).map((r) => r.detail);
// A view of a FakeD1 that reports each prepared SQL text and each bind.
function spyDb(db, { onPrepare, onBind } = {}) {
  return {
    db: db.db, rows: (...a) => db.rows(...a), exec: (sql) => db.exec(sql),
    prepare(sql) {
      onPrepare?.(sql);
      const st = db.prepare(sql);
      if (!onBind) return st;
      const bind = st.bind.bind(st);
      st.bind = (...a) => { onBind(sql, a); return bind(...a); };
      return st;
    },
    batch(stmts) { return db.batch(stmts); },
  };
}
async function warnsOf(fn) {
  const warn = mock.method(console, "warn", () => {});
  try {
    const out = await fn();
    return { out, warns: warn.mock.calls.map((c) => String(c.arguments[0])) };
  } finally { warn.mock.restore(); }
}
const run = (env, week, now, extra = {}) => M.runRecall(env, { week, now, dry: false, covered: SYN, pace: noPace, ...extra });

// --- GR-1: the parser, families, URLs and weeks ------------------------------------------------------------
test("GR-1: the daily index parser reads the covered CIKs' lines once per accession and CIK; one accession under two covered CIKs is two rows", () => {
  const ciks = new Map([[9990001, "TST"], [9990002, "TS2"]]);
  const [a1, a2, a3] = [accN(1), accN(2), accN(3)];
  const text = indexText([
    line(9990001, "8-K", "2026-11-30", a1),
    line(9990001, "8-K", "2026-11-30", a1),
    line(9990002, "SC 13G", "2026-11-30", a2),
    line(9990001, "SC 13G", "2026-11-30", a2),
    line(9990009, "10-K", "2026-11-30", a3),
    "9990001|SYNTHETIC FILER|8-K|20261130",
    "9990001|SYNTHETIC FILER|4|2026113|edgar/data/9990001/syn.txt",
    "9990001|SYNTHETIC FILER||20261130|edgar/data/9990001/9990000000-26-000009.txt",
    `${line(9990001, "10-Q", "2026-11-30", a3)}\r`,
  ]);
  assert.deepEqual(M.parseDailyIndex(text, ciks), [
    { accession: a1, cik: 9990001, form: "8-K", filed: "2026-11-30" },
    { accession: a2, cik: 9990002, form: "SC 13G", filed: "2026-11-30" },
    { accession: a2, cik: 9990001, form: "SC 13G", filed: "2026-11-30" },
    { accession: a3, cik: 9990001, form: "10-Q", filed: "2026-11-30" },
  ]);
  assert.equal(dash(a1).replace(/-/g, ""), a1);
  // A Set of CIKs, a dashed date and a form over 20 characters (cut to 20).
  const long = "9990002|SYNTHETIC FILER|SYNTHETIC-FORM-NAME-OVER-TWENTY|2026-12-01|edgar/data/9990002/9990000000-26-000010.txt";
  assert.deepEqual(M.parseDailyIndex(long, new Set([9990002])), [{ accession: "999000000026000010", cik: 9990002, form: "SYNTHETIC-FORM-NAME-", filed: "2026-12-01" }]);
  assert.deepEqual(M.parseDailyIndex("", ciks), []);
  assert.deepEqual(M.parseDailyIndex(null, ciks), []);
});

test("GR-1: form families, daily-index URLs, accessions and weeks", () => {
  const families = {
    current: ["8-K", "8-K/A", "6-K", "6-K/A"], periodic: ["10-K", "10-Q", "10-K/A", "10-Q/A", "20-F", "40-F", "20-F/A"],
    offering: ["S-1", "S-3ASR", "S-8 POS", "F-1", "F-3/A", "424B5", "424B2"], insider: ["3", "4", "5", "4/A"],
    ownership: ["SC 13D", "SC 13G", "SC 13D/A", "SC 13G/A", "SCHEDULE 13D", "SCHEDULE 13G/A"], proxy: ["DEF 14A", "DEFA14A", "DEFA 14A"],
    other: ["SD", "FWP", "13F-HR", "D", "CORRESP", "PRE 14A", "8-K12B", "10-D", ""],
  };
  for (const [family, forms] of Object.entries(families)) for (const f of forms) assert.equal(M.formFamily(f), family, f);
  assert.deepEqual([...M.RECALL_FAMILIES], ["current", "periodic", "offering", "insider", "ownership", "proxy", "other"]);
  assert.deepEqual([...M.RECALL_COUNTED], ["current", "periodic", "offering"]);
  assert.equal(M.dailyIndexUrl("2026-11-30"), "https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/master.20261130.idx");
  for (const [d, q] of [["2027-01-04", 1], ["2027-03-31", 1], ["2027-04-01", 2], ["2027-07-01", 3], ["2027-09-30", 3], ["2027-10-01", 4]]) {
    assert.ok(M.dailyIndexUrl(d).includes(`/QTR${q}/master.${d.replace(/-/g, "")}.idx`), d);
    assert.ok(M.isDailyIndexUrl(M.dailyIndexUrl(d)), d);
  }
  for (const bad of ["http://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/master.20261130.idx", "https://sec.gov/Archives/edgar/daily-index/2026/QTR4/master.20261130.idx",
    "https://www.sec.gov/Archives/edgar/data/9990001/", "https://example.com/Archives/edgar/daily-index/2026/QTR4/master.20261130.idx"]) assert.equal(M.isDailyIndexUrl(bad), false, bad);
  const a = accN(7);
  assert.equal(M.accessionOf(secUrl(9990001, a)), a);
  assert.equal(M.accessionOf(`https://www.sec.gov/Archives/edgar/data/9990001/${a}/${dash(a)}-index.htm`), a);
  assert.equal(M.accessionOf(`https://www.sec.gov/Archives/edgar/data/9990001/${dash(a)}.txt`), a);
  assert.equal(M.accessionOf(`https://www.sec.gov/Archives/edgar/data/9990001/${a}`), a);
  assert.equal(M.accessionOf("https://example.com/syn/9990000000-26-000001.txt"), null);
  assert.equal(M.accessionOf(null), null);
  assert.equal(M.cikOf(secUrl(9990002, a)), 9990002);
  assert.equal(M.cikOf("https://example.com/"), null);
  assert.equal(M.weekOf(NOW), W);
  assert.equal(M.weekOf(Date.parse("2026-12-07T00:00:00.000Z")), W);
  assert.equal(M.weekOf(Date.parse("2026-12-08T10:00:00.000Z")), W);
  assert.equal(M.weekOf(Date.parse("2026-12-06T23:59:00.000Z")), "2026-11-23");
  assert.deepEqual(DAYS, ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  assert.deepEqual([M.isMonday(W), M.isMonday("2026-12-01"), M.isMonday("2026-13-01"), M.isMonday(null)], [true, false, false, false]);
});

// --- GR-2: the covered CIKs ------------------------------------------------------------------------------
test("GR-2: each edgar_ source's CIK is the most common among its newest 40 stored URLs, read per source; a quiet source behind 1,000 newer rows of a busy one keeps its CIK", async () => {
  const env = freshEnv();
  const cov = { sources: { edgar_syn_quiet: "TST", edgar_syn_busy: "TS2", edgar_syn_drift: "TST", edgar_syn_tie: "TS2", edgar_syn_nosec: "TST", edgar_syn_norows: "TST",
    syn_press_feed: "TST" } };
  const old = iso(NOW - 200 * DAY);
  env.DB.db.exec("BEGIN");
  addRow(env, { source: "edgar_syn_quiet", url: secUrl(9990001, accN(1)), seen: old });
  addRow(env, { source: "edgar_syn_quiet", url: secUrl(9990001, accN(2)), seen: old });
  addRow(env, { source: "edgar_syn_quiet", url: secUrl(9990008, accN(3)), seen: old });
  // drift: 35 older rows under one CIK, then 25 newer under another; the newest 40 hold all 25 newer ones.
  for (let k = 0; k < 35; k++) addRow(env, { source: "edgar_syn_drift", url: secUrl(9990003, accN(100 + k)), seen: old });
  for (let k = 0; k < 25; k++) addRow(env, { source: "edgar_syn_drift", url: secUrl(9990005, accN(200 + k)), seen: old });
  // tie: one row each; the newer row's CIK.
  addRow(env, { source: "edgar_syn_tie", url: secUrl(9990007, accN(300)), seen: old });
  addRow(env, { source: "edgar_syn_tie", url: secUrl(9990006, accN(301)), seen: old });
  addRow(env, { source: "edgar_syn_nosec", url: "https://example.com/syn/not-a-filing", seen: old });
  for (let k = 0; k < 1_000; k++) addRow(env, { source: "edgar_syn_busy", url: secUrl(9990002, accN(1_000 + k)), seen: old, ticker: "TS2" });
  env.DB.db.exec("COMMIT");
  const seen = [];
  const r = await M.coveredCiks(spyDb(env.DB, { onBind: (sql, a) => seen.push([sql, a]) }), cov);
  assert.deepEqual(r.keys, ["edgar_syn_busy", "edgar_syn_drift", "edgar_syn_norows", "edgar_syn_nosec", "edgar_syn_quiet", "edgar_syn_tie"]);
  assert.deepEqual([...r.ciks.entries()], [[9990002, "TS2"], [9990005, "TST"], [9990001, "TST"], [9990006, "TS2"]]);
  assert.deepEqual(r.noCik, ["edgar_syn_norows", "edgar_syn_nosec"]);
  assert.equal(seen.length, 1, "one statement for 6 keys");
  assert.match(seen[0][0], /ROW_NUMBER\(\) OVER \(PARTITION BY source_key ORDER BY id DESC\)/);
  assert.match(seen[0][0], /rn <= 40/);
  assert.deepEqual(plan(env.DB.db, M.RECALL_SQL.ciks(2), "a", "b").filter((d) => /items/.test(d)), ["SEARCH items USING COVERING INDEX idx_items_source_url (source_key=?)"]);
  // 95 keys: two statements, each with at most 90 bound keys.
  const many = { sources: Object.fromEntries(Array.from({ length: 95 }, (_, k) => [`edgar_syn_${String(k).padStart(3, "0")}`, "TST"])) };
  const binds = [];
  await M.coveredCiks(spyDb(env.DB, { onBind: (sql, a) => binds.push(a.length) }), many);
  assert.deepEqual(binds, [90, 5]);
  assert.deepEqual(M.edgarKeys(SYN), ["edgar_syn_one", "edgar_syn_three", "edgar_syn_two"]);
});

// --- GR-3: matching, families, the re-check ----------------------------------------------------------------
// The week's filings: stored (two, with lags), collected only (two), missed (four); one day without an index.
function gr3Set() {
  const env = freshEnv();
  seedCiks(env);
  const a = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, accN(n)]));
  const ids = {};
  ids[1] = addRow(env, { source: "edgar_syn_one", url: secUrl(9990001, a[1]), state: "pending", seen: at(DAYS[0], 14.4) });
  addNm(env, "edgar_syn_one", secUrl(9990001, a[1]), at(DAYS[0], 14.4));
  addNm(env, "edgar_syn_one", secUrl(9990001, a[2], `${dash(a[2])}-index.htm`), at(DAYS[1], 15));
  ids[6] = addRow(env, { source: "edgar_syn_three", url: secUrl(9990003, a[6]), state: "pending", seen: at(DAYS[4], 24) });
  addNm(env, "edgar_syn_one", secUrl(9990001, a[8]), at(DAYS[4], 20));
  addNm(env, "syn_other_feed", secUrl(9990002, a[3]), at(DAYS[2], 20)); // not a covered edgar_ source: not collected
  const files = {
    [DAYS[0]]: indexText([line(9990001, "8-K", DAYS[0], a[1]), line(9990009, "8-K", DAYS[0], accN(99))]),
    [DAYS[1]]: indexText([line(9990001, "10-Q", DAYS[1], a[2])]),
    [DAYS[2]]: indexText([line(9990002, "S-1", DAYS[2], a[3]), line(9990002, "4", DAYS[2], a[4])]),
    [DAYS[4]]: indexText([line(9990003, "SC 13G", DAYS[4], a[5]), line(9990003, "DEF 14A", DAYS[4], a[6]), line(9990001, "SD", DAYS[4], a[7]),
      line(9990001, "424B5", DAYS[4], a[8])]),
  };
  return { env, a, ids, files };
}
const filingRows = (env) => rowsOf(env, `SELECT universe_id, accession, cik, ticker, form, family, filed, status, item_id, lag_days, week, checked_at FROM recall_filings
  ORDER BY accession, cik`);

test("GR-3: each filing is stored (with the lag), collected only or missed; the tile counts current, periodic and offering losses; the rows and tiles are written", async () => {
  const { env, a, ids, files } = gr3Set();
  const { out, calls } = await withFetch(byDay(files), () => run(env, W, NOW));
  assert.equal(calls.length, 5);
  const t = iso(NOW);
  const row = (n, cik, ticker, form, family, filed, status, item, lag) => ({ universe_id: "u1", accession: a[n], cik, ticker, form, family, filed, status, item_id: item,
    lag_days: lag, week: W, checked_at: t });
  assert.deepEqual(filingRows(env), [
    row(1, 9990001, "TST", "8-K", "current", DAYS[0], "stored", ids[1], 0.6),
    row(2, 9990001, "TST", "10-Q", "periodic", DAYS[1], "collected_only", null, null),
    row(3, 9990002, "TS2", "S-1", "offering", DAYS[2], "missed", null, null),
    row(4, 9990002, "TS2", "4", "insider", DAYS[2], "missed", null, null),
    row(5, 9990003, "TST", "SC 13G", "ownership", DAYS[4], "missed", null, null),
    row(6, 9990003, "TST", "DEF 14A", "proxy", DAYS[4], "stored", ids[6], 1),
    row(7, 9990001, "TST", "SD", "other", DAYS[4], "missed", null, null),
    row(8, 9990001, "TST", "424B5", "offering", DAYS[4], "collected_only", null, null),
  ]);
  const e = out.edgar;
  assert.deepEqual([e.status, e.value, e.expect], ["warn", 3, 0], "10-Q collected only, S-1 missed, 424B5 collected only");
  assert.deepEqual(e.detail.families, {
    current: { stored: 1, collected_only: 0, missed: 0 }, periodic: { stored: 0, collected_only: 1, missed: 0 }, offering: { stored: 0, collected_only: 1, missed: 1 },
    insider: { stored: 0, collected_only: 0, missed: 1 }, ownership: { stored: 0, collected_only: 0, missed: 1 }, proxy: { stored: 1, collected_only: 0, missed: 0 },
    other: { stored: 0, collected_only: 0, missed: 1 },
  });
  assert.deepEqual([e.detail.week, e.detail.ciks, e.detail.no_cik, e.detail.days, e.detail.filings, e.detail.lag_days_max, e.detail.recheck],
    [W, 3, 0, { ok: 4, none: 1, failed: 0, capped: 0, none_403: 0 }, 8, 1, { rows: 0, risen: 0 }]);
  assert.deepEqual(out.days.map((d) => [d.day, d.http, d.status, d.filings]), [[DAYS[0], 200, "ok", 1], [DAYS[1], 200, "ok", 1], [DAYS[2], 200, "ok", 2],
    [DAYS[3], 404, "none", 0], [DAYS[4], 200, "ok", 4]]);
  assert.deepEqual([out.filings, out.written, out.ciks, out.no_cik, out.dry_run], [8, 8, 3, 0, false]);
  const tiles = rowsOf(env, "SELECT universe_id, day, check_id, status, value, expect, ran_at FROM ledger_checks ORDER BY check_id");
  assert.deepEqual(tiles, [
    { universe_id: "u1", day: W, check_id: "recall_edgar", status: "warn", value: 3, expect: 0, ran_at: t },
    { universe_id: "u1", day: W, check_id: "recall_sample", status: "ok", value: 0, expect: null, ran_at: t },
  ]);
  assert.deepEqual(JSON.parse(rowsOf(env, "SELECT detail_json FROM ledger_checks WHERE check_id = 'recall_edgar'")[0].detail_json), e.detail);
  // Nothing else changed: no item state and no recall event.
  assert.equal(rowsOf(env, "SELECT COUNT(*) AS n FROM recall_events")[0].n, 0);
  assert.deepEqual(rowsOf(env, "SELECT state, COUNT(*) AS n FROM items GROUP BY state ORDER BY state"), [{ state: "pending", n: 2 }, { state: "skipped", n: 3 }]);
});

test("GR-3: the 4-week re-check raises a status without a fetch of those weeks; a status never falls, on a re-check or a re-run of the week", async () => {
  const { env, a, files } = gr3Set();
  await withFetch(byDay(files), () => run(env, W, NOW));
  // Later: the S-1 and the 424B5 are stored; news-monitor's 10-Q row is gone.
  const s3 = addRow(env, { source: "syn_press_feed", url: secUrl(9990002, a[3], "syn-s1.htm"), state: "pending", seen: at("2026-12-08", 6) });
  const s8 = addRow(env, { source: "edgar_syn_one", url: secUrl(9990001, a[8]), state: "pending", seen: at("2026-12-09", 12) });
  env.NEWS.db.prepare("DELETE FROM items WHERE url = ?").run(secUrl(9990001, a[2], `${dash(a[2])}-index.htm`));
  const { out, calls } = await withFetch(() => ({ status: 404, text: "Not Found" }), () => run(env, W2, AT2));
  assert.deepEqual(calls.map((c) => dayOfUrl(c.url)), M.weekDays(W2), "only the checked week's days are fetched");
  assert.deepEqual([out.edgar.status, out.edgar.value, out.edgar.detail.recheck, out.rechecked], ["ok", 0, { rows: 6, risen: 2 }, 6]);
  const byAcc = () => Object.fromEntries(filingRows(env).map((r) => [r.accession, r]));
  const b = byAcc();
  assert.deepEqual([b[a[3]].status, b[a[3]].item_id, b[a[3]].lag_days, b[a[3]].week, b[a[3]].checked_at], ["stored", s3, 6.25, W, iso(AT2)]);
  assert.deepEqual([b[a[8]].status, b[a[8]].item_id, b[a[8]].lag_days, b[a[8]].week], ["stored", s8, 5.5, W]);
  assert.deepEqual([b[a[2]].status, b[a[2]].checked_at], ["collected_only", iso(NOW)], "never falls to missed");
  assert.deepEqual([b[a[4]].status, b[a[7]].status], ["missed", "missed"]);
  // A re-run of the first week (news-monitor's row still gone): the 10-Q stays collected only.
  await withFetch(byDay(files), () => run(env, W, AT2 + HOUR));
  assert.equal(byAcc()[a[2]].status, "collected_only");
  // The re-checked weeks are the four before the checked one; the stored read starts there too.
  const seen = [];
  await withFetch(() => ({ status: 404 }), () => M.runRecall({ ...env, DB: spyDb(env.DB, { onBind: (sql, x) => seen.push([sql, x]) }) },
    { week: W2, now: AT2, dry: true, covered: SYN, pace: noPace }));
  assert.deepEqual(seen.find(([sql]) => sql === M.RECALL_SQL.recheck)[1], ["u1", "2026-11-09", W2]);
  assert.deepEqual(seen.find(([sql]) => sql === M.RECALL_SQL.stored)[1], ["2026-11-09T00:00:00.000Z"]);
});

test("GR-3: plans: the stored read walks idx_items_seen, the re-check recall_filings_week, the done mark and the sample count their primary keys", () => {
  const z = zenithDb().db;
  const S = M.RECALL_SQL;
  assert.deepEqual(plan(z, S.stored, "x"), ["SEARCH items USING INDEX idx_items_seen (nm_first_seen>?)"]);
  assert.match(S.stored, /LIMIT 5000$/);
  assert.deepEqual(plan(z, S.recheck, "u1", "a", "b"), ["SEARCH recall_filings USING INDEX recall_filings_week (universe_id=? AND week>? AND week<?)"]);
  assert.deepEqual(plan(z, S.done, "u1", "a"), ["SEARCH ledger_checks USING PRIMARY KEY (universe_id=? AND day=? AND check_id=?)"]);
  assert.deepEqual(plan(z, S.sampled, "u1", "a"), ["SEARCH recall_samples USING PRIMARY KEY (universe_id=? AND week=?)"]);
  assert.deepEqual(plan(z, S.skipped.coverage, "a", "b"), ["SEARCH items USING INDEX idx_items_seen (nm_first_seen>? AND nm_first_seen<?)"]);
  assert.deepEqual(plan(z, S.skipped.aux, "a", "b"), ["SEARCH aux_items USING INDEX aux_items_state (state=? AND nm_first_seen>? AND nm_first_seen<?)"]);
  for (const p of ["coverage", "aux"]) {
    assert.deepEqual(plan(z, S.outcomes[p], "u1", "a", "b"), ["SEARCH s USING PRIMARY KEY (universe_id=? AND week>? AND week<?)",
      "SEARCH i USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN", "SEARCH g USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN"], p);
  }
  assert.ok(plan(z, S.triage, "u1", "coverage", "[1]").includes("SEARCH skip_triage USING PRIMARY KEY (universe_id=? AND pipeline=? AND item_id=?)"));
});

// --- GR-3b: chunked writes ---------------------------------------------------------------------------------
test("GR-3b: 600 filings: every bound JSON is at most 60,000 bytes and 200 rows, every row is written; the re-check likewise", async () => {
  const env = freshEnv();
  seedCiks(env);
  const lines = Array.from({ length: 600 }, (_, k) => line(9990001 + (k % 3), ["8-K", "10-Q", "S-3"][k % 3], DAYS[k % 5], accN(10_000 + k)));
  const files = Object.fromEntries(DAYS.map((d) => [d, indexText(lines.filter((l) => l.includes(`|${d.replace(/-/g, "")}|`)))]));
  const sizes = [];
  const db = spyDb(env.DB, { onBind: (sql, a) => { if (sql === M.RECALL_SQL.filingsUpsert) sizes.push([Buffer.byteLength(a[2]), JSON.parse(a[2]).length]); } });
  const { out } = await withFetch(byDay(files), () => run({ ...env, DB: db }, W, NOW));
  assert.deepEqual([out.filings, out.written, out.edgar.value], [600, 600, 600]);
  assert.equal(rowsOf(env, "SELECT COUNT(*) AS n FROM recall_filings WHERE status = 'missed'")[0].n, 600);
  assert.ok(sizes.length >= 3 && sizes.every(([b, n]) => b <= 60_000 && n <= 200), JSON.stringify(sizes));
  assert.equal(sizes.reduce((k, [, n]) => k + n, 0), 600);
  // Every filing stored later: the re-check raises all 600, in chunks.
  env.DB.db.exec("BEGIN");
  for (let k = 0; k < 600; k++) addRow(env, { source: "syn_press_feed", url: secUrl(9990001 + (k % 3), accN(10_000 + k)), state: "pending", seen: at("2026-12-09") });
  env.DB.db.exec("COMMIT");
  sizes.length = 0;
  const again = await withFetch(() => ({ status: 404 }), () => run({ ...env, DB: db }, W2, AT2));
  assert.deepEqual([again.out.rechecked, again.out.edgar.detail.recheck.risen, again.out.written], [600, 600, 600]);
  assert.equal(rowsOf(env, "SELECT COUNT(*) AS n FROM recall_filings WHERE status = 'stored'")[0].n, 600);
  assert.ok(sizes.length >= 3 && sizes.every(([b, n]) => b <= 60_000 && n <= 200), JSON.stringify(sizes));
  // The splitter alone: large entries split by bytes before the row cap.
  const big = Array.from({ length: 500 }, (_, k) => ({ k, pad: "x".repeat(400) }));
  const parts = M.chunkJson(big);
  assert.ok(parts.every((p) => Buffer.byteLength(JSON.stringify(p)) <= 60_000 && p.length <= 200));
  assert.equal(parts.flat().length, 500);
  assert.ok(parts.some((p) => p.length < 200), "the byte cap splits first");
});

// --- GR-4: fetch rules ---------------------------------------------------------------------------------------
test("GR-4: only the five www.sec.gov daily-index URLs of the week, with the SEC User-Agent and no redirect followed; the lease is held while fetching and given back", async () => {
  const { env, files } = gr3Set();
  const during = [];
  const { calls } = await withFetch((url) => { during.push(metaOf(env, "sec_refresh_until")); return byDay(files)(url); }, () => run(env, W, NOW));
  assert.deepEqual(calls.map((c) => c.url), DAYS.map((d) => M.dailyIndexUrl(d)));
  for (const c of calls) {
    assert.ok(M.isDailyIndexUrl(c.url), c.url);
    assert.equal(c.init.headers["user-agent"], secUserAgent(env));
    assert.equal(c.init.redirect, "manual");
    assert.ok(!c.init.method || c.init.method === "GET");
  }
  assert.equal(secUserAgent(env), "zenith-core ops@example.com");
  assert.ok(during.length === 5 && during.every((v) => v && v > iso(Date.now() - MIN)), "the SEC lease is held while fetching");
  assert.equal(metaOf(env, "sec_refresh_until"), null, "and given back");
});

test("GR-4: without CONTACT_EMAIL nothing is fetched and no lease is taken (tile warn no_contact); with the lease held elsewhere nothing is fetched (warn lease_busy) and the lease is untouched", async () => {
  const { env, files } = gr3Set();
  const binds = [];
  const spied = (e) => ({ ...e, DB: spyDb(e.DB, { onBind: (sql, a) => binds.push(a) }) });
  const r1 = await withFetch(byDay(files), () => run(spied({ ...env, CONTACT_EMAIL: undefined }), W, NOW));
  assert.equal(r1.calls.length, 0);
  assert.deepEqual(r1.out.edgar, { status: "warn", value: null, expect: 0, detail: { week: W, skipped: "no_contact" } });
  assert.ok(!binds.some((a) => a.includes("sec_refresh_until")), "no lease taken");
  assert.equal(await M.weekDone(env.DB, W), false, "a skipped fetch does not finish the week");
  const held = iso(Date.now() + 10 * MIN); // the lease runs on the clock
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('sec_refresh_until', ?)").run(held);
  const r2 = await withFetch(byDay(files), () => run(env, W, NOW));
  assert.equal(r2.calls.length, 0);
  assert.deepEqual(r2.out.edgar, { status: "warn", value: null, expect: 0, detail: { week: W, skipped: "lease_busy", ciks: 3, no_cik: 0 } });
  assert.equal(metaOf(env, "sec_refresh_until"), held, "the other holder keeps the lease");
  assert.equal(await M.weekDone(env.DB, W), false);
  assert.equal(rowsOf(env, "SELECT COUNT(*) AS n FROM recall_filings")[0].n, 0);
});

test("GR-4: a body is read up to 4 MB (the day counts capped); a 404 is a day with no index; a failure or a redirect stops the run's fetches and the tile is error", async () => {
  assert.equal(M.RECALL_INDEX_MAX, 4 * 1024 * 1024, "the cap is 4 MB");
  {
    const env = freshEnv();
    seedCiks(env);
    const pad ="9990009|SYNTHETIC PADDING|8-K|20261130|edgar/data/9990009/9990000000-26-000000.txt\n".repeat(Math.ceil(M.RECALL_INDEX_MAX / 80));
    const big = `${indexText([line(9990001, "8-K", DAYS[0], accN(1))])}${pad}${line(9990001, "10-Q", DAYS[0], accN(2))}\n`;
    assert.ok(Buffer.byteLength(big) > M.RECALL_INDEX_MAX);
    const { out } = await withFetch((url) => (dayOfUrl(url) === DAYS[0] ? { text: big } : { status: 404 }), () => run(env, W, NOW));
    assert.deepEqual(out.days.map((d) => [d.http, d.status, d.filings]), [[200, "capped", 1], [404, "none", 0], [404, "none", 0], [404, "none", 0], [404, "none", 0]]);
    assert.deepEqual([out.edgar.status, out.edgar.detail.days], ["warn", { ok: 0, none: 4, failed: 0, capped: 1, none_403: 0 }]);
    assert.deepEqual(rowsOf(env, "SELECT accession FROM recall_filings").map((r) => r.accession), [accN(1)], "the line past 4 MB is not read");
  }
  for (const [label, bad] of [["a 500", { status: 500, text: "Synthetic server error" }], ["a redirect", { status: 301, text: "" }]]) {
    const { env, files } = gr3Set();
    const { out, calls } = await withFetch((url, n) => (n === 2 ? bad : byDay(files)(url)), () => run(env, W, NOW));
    assert.equal(calls.length, 2, `${label}: the run stops fetching`);
    assert.deepEqual(out.days.map((d) => [d.http, d.status]), [[200, "ok"], [bad.status, "failed"], [null, "failed"], [null, "failed"], [null, "failed"]], label);
    assert.deepEqual([out.edgar.status, out.edgar.detail.days], ["error", { ok: 1, none: 0, failed: 4, capped: 0, none_403: 0 }], label);
    assert.equal(rowsOf(env, "SELECT COUNT(*) AS n FROM recall_filings")[0].n, 1, `${label}: the first day's rows are written`);
    assert.equal(metaOf(env, "sec_refresh_until"), null, label);
    assert.equal(await M.weekDone(env.DB, W), false, `${label}: the next window tries again`);
  }
});

test("GR-4: the requests are paced by secPace, at least 150 ms apart", async () => {
  const env = freshEnv();
  seedCiks(env);
  const { calls } = await withFetch(() => ({ status: 404 }), () => M.runRecall(env, { week: W, now: NOW, dry: true, covered: SYN }));
  assert.equal(calls.length, 5);
  const gaps = calls.slice(1).map((c, k) => c.t - calls[k].t);
  assert.ok(gaps.every((g) => g >= 140), JSON.stringify(gaps));
});

// --- GR-4: a 403 -----------------------------------------------------------------------------------------------
// Each weekday's index holds one 8-K of 9990001, stored in zenith: a day that is read adds one stored filing.
const hAcc = (k) => accN(700 + k);
const holidayFiles = Object.fromEntries(DAYS.map((d, k) => [d, indexText([line(9990001, "8-K", d, hAcc(k))])]));
function holidayEnv() {
  const env = freshEnv();
  seedCiks(env);
  for (const [k, d] of DAYS.entries()) addRow(env, { source: "edgar_syn_one", url: secUrl(9990001, hAcc(k)), state: "pending", seen: at(d, 15) });
  return env;
}
// The n-th request answers codes[n - 1]: 200 (that day's index from files), another status with an empty body,
// or a function of the URL and the request's init (a Response, an answer, or a throw). A request past the list
// throws.
const answers = (codes, files = holidayFiles) => (url, n, init) => {
  if (n > codes.length) throw new Error(`synthetic: request ${n} was not expected`);
  const c = codes[n - 1];
  if (typeof c === "function") return c(url, init);
  return c === 200 ? { text: files[dayOfUrl(url)] } : { status: c, text: "" };
};
// One real run of the week with those answers, every request paced (counted).
async function holiday(codes) {
  const env = holidayEnv();
  let paced = 0;
  const { out, calls } = await withFetch(answers(codes), () => run(env, W, NOW, { pace: async () => { paced += 1; } }));
  return { env, out, calls, paced, done: await M.weekDone(env.DB, W) };
}
const daysOf = (out) => out.days.map((d) => [d.http, d.status, d.filings]);
const OK = [200, "ok", 1];
const UNTRIED = [null, "failed", 0];
const urls = (days) => days.map((d) => M.dailyIndexUrl(d));
const counts = (ok, none, failed, none403) => ({ ok, none, failed, capped: 0, none_403: none403 });

test("GR-4: a 403 with a later 200 in the run (a market holiday) is a day with no index: the next day is read, the tile is ok, the week done, 5 requests", async () => {
  const r = await holiday([200, 200, 200, 403, 200]);
  assert.deepEqual(r.calls.map((c) => c.url), urls(DAYS));
  assert.equal(r.paced, 5);
  assert.deepEqual(daysOf(r.out), [OK, OK, OK, [403, "none", 0], OK]);
  assert.deepEqual([r.out.edgar.status, r.out.edgar.value, r.out.edgar.detail.days, r.out.filings], ["ok", 0, counts(4, 1, 0, 1), 4]);
  assert.deepEqual(rowsOf(r.env, "SELECT accession, status FROM recall_filings ORDER BY accession"),
    [0, 1, 2, 4].map((k) => ({ accession: hAcc(k), status: "stored" })), "the day after the 403 is read");
  assert.equal(r.done, true);
  assert.deepEqual(rowsOf(r.env, "SELECT status FROM ledger_checks WHERE check_id = 'recall_edgar'"), [{ status: "ok" }]);
  assert.equal(metaOf(r.env, "sec_refresh_until"), null, "the lease is given back");
  // A 403 on the first weekday, then four 200s: the same judgment.
  const first = await holiday([403, 200, 200, 200, 200]);
  assert.equal(first.calls.length, 5);
  assert.deepEqual(daysOf(first.out), [[403, "none", 0], OK, OK, OK, OK]);
  assert.deepEqual([first.out.edgar.status, first.out.edgar.detail.days, first.done], ["ok", counts(4, 1, 0, 1), true]);
});

test("GR-4: a 403 on the last weekday: one probe requests again the last day that answered 200 (paced, same rules, body unread); a 200 makes it no index (6 requests), any other answer failed", async () => {
  const probeBody = indexText([line(9990001, "8-K", DAYS[3], hAcc(3)), line(9990002, "10-K", DAYS[3], accN(799))]);
  // The probe answers a streamed 200 whose source counts its pulls and cancels (highWaterMark 0: nothing is
  // pulled until the body is read).
  let pulls = 0, cancels = 0;
  const streamed = () => new Response(new ReadableStream({
    pull(c) { pulls += 1; c.enqueue(new TextEncoder().encode(probeBody)); c.close(); },
    cancel() { cancels += 1; },
  }, { highWaterMark: 0 }), { status: 200, headers: { "content-type": "text/plain" } });
  const r = await holiday([200, 200, 200, 200, 403, streamed]);
  assert.deepEqual(r.calls.map((c) => c.url), urls([...DAYS, DAYS[3]]));
  assert.equal(r.paced, 6);
  for (const c of r.calls) {
    assert.ok(M.isDailyIndexUrl(c.url), c.url);
    assert.deepEqual([c.init.headers["user-agent"], c.init.redirect], ["zenith-core ops@example.com", "manual"]);
  }
  assert.deepEqual(daysOf(r.out), [OK, OK, OK, OK, [403, "none", 0]]);
  assert.deepEqual([r.out.edgar.status, r.out.edgar.detail.days, r.out.filings, r.done], ["ok", counts(4, 1, 0, 1), 4, true]);
  assert.deepEqual({ pulls, cancels }, { pulls: 0, cancels: 1 }, "the probe's body is cancelled unread");
  assert.equal(rowsOf(r.env, "SELECT COUNT(*) AS n FROM recall_filings")[0].n, 4, "the probe's body is not read");
  assert.equal(metaOf(r.env, "sec_refresh_until"), null);
  const boom = () => { throw new Error("synthetic network failure"); };
  for (const [label, probe] of [["a 403", 403], ["a 404", 404], ["a 429", 429], ["a 500", 500], ["a 301", 301], ["a throw", boom]]) {
    const f = await holiday([200, 200, 200, 200, 403, probe]);
    assert.equal(f.calls.length, 6, label);
    assert.deepEqual(daysOf(f.out), [OK, OK, OK, OK, [403, "failed", 0]], label);
    assert.deepEqual([f.out.edgar.status, f.out.edgar.detail.days, f.done], ["error", counts(4, 0, 1, 0), false], label);
  }
});

// A request that never answers: it rejects when its signal aborts. reached(signal) runs once it is made.
const silent = (reached) => (url, init) => new Promise((_, reject) => {
  init.signal.addEventListener("abort", () => reject(new Error(`synthetic: aborted (${init.signal.reason})`)));
  reached(init.signal);
});
// Runs codes under mock timers (setTimeout only); the request built by silent() is aborted only once its own
// timer runs out: at ms, not a millisecond before.
async function abortedAt(codes, ms) {
  const env = holidayEnv();
  let signal = null, made;
  const making = new Promise((res) => { made = res; });
  const list = codes.map((c) => (c === "silent" ? silent((s) => { signal = s; made(); }) : c));
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const running = withFetch(answers(list), () => run(env, W, NOW));
    await making;
    mock.timers.tick(ms - 1);
    const before = signal.aborted;
    mock.timers.tick(1);
    const after = signal.aborted;
    mock.timers.runAll(); // a longer timer ends the request too, so a wrong timeout fails the test, never hangs it
    const { out, calls } = await running;
    return { env, out, calls, before, after, done: await M.weekDone(env.DB, W) };
  } finally { mock.timers.reset(); }
}

test("GR-4: the probe has its own timeout, 10 s (it reads no body), a day's request keeps 20 s: a probe with no answer is aborted at 10 s and the held day is failed", async () => {
  assert.deepEqual([M.RECALL_PROBE_MS, M.RECALL_FETCH_MS, M.RECALL_LEASE_MARGIN_MS], [10_000, 20_000, 5_000]);
  const p = await abortedAt([200, 200, 200, 200, 403, "silent"], M.RECALL_PROBE_MS);
  assert.deepEqual([p.before, p.after], [false, true], "the probe is aborted at its own timeout");
  assert.equal(p.calls.length, 6);
  assert.deepEqual(daysOf(p.out), [OK, OK, OK, OK, [403, "failed", 0]]);
  assert.deepEqual([p.out.edgar.status, p.out.edgar.detail.days, p.done], ["error", counts(4, 0, 1, 0), false]);
  assert.equal(metaOf(p.env, "sec_refresh_until"), null);
  // A day's request with no answer runs to 20 s (the probe's timeout is not used for it) and stops the run.
  const d = await abortedAt(["silent"], M.RECALL_FETCH_MS);
  assert.deepEqual([d.before, d.after, d.calls.length], [false, true, 1]);
  assert.deepEqual(daysOf(d.out), [UNTRIED, UNTRIED, UNTRIED, UNTRIED, UNTRIED]);
  assert.deepEqual([d.out.edgar.status, d.done], ["error", false]);
});

test("GR-4: a run whose earlier requests used up the lease makes no probe (less than the probe's timeout and the 5 s margin left): the held day is failed, the tile error, the week not done; a lease another reader took after it ran out is kept", async () => {
  const need = M.RECALL_PROBE_MS + M.RECALL_LEASE_MARGIN_MS;
  // The fifth request (the last weekday's 403) moves the clock so that left ms remain on the run's lease; then,
  // when other is set, another SEC reader takes the lease (it ran out).
  async function leaseRun(left, { other = false } = {}) {
    const env = holidayEnv();
    let end = null, otherLease = null;
    const codes = [200, 200, 200, 200, 403, 200];
    mock.timers.enable({ apis: ["Date"], now: NOW });
    try {
      const handler = async (url, n, init) => {
        if (n === 1) end = Date.parse(metaOf(env, "sec_refresh_until"));
        if (n === 5) {
          mock.timers.tick(end - left - Date.now());
          if (other) {
            assert.equal(await takeSecLease(env.DB, new Date().toISOString()), true, "the run's lease ran out");
            otherLease = metaOf(env, "sec_refresh_until");
          }
        }
        return answers(codes)(url, n, init);
      };
      const { out, calls } = await withFetch(handler, () => run(env, W, NOW));
      return { env, out, calls, end, otherLease, done: await M.weekDone(env.DB, W) };
    } finally { mock.timers.reset(); }
  }
  // Exactly the probe's timeout and the margin left: the probe goes.
  const enough = await leaseRun(need);
  assert.equal(enough.end, NOW + 120_000, "the lease ran from the run's take");
  assert.deepEqual(enough.calls.map((c) => c.url), urls([...DAYS, DAYS[3]]));
  assert.deepEqual([daysOf(enough.out)[4], enough.out.edgar.status, enough.done], [[403, "none", 0], "ok", true]);
  assert.equal(metaOf(enough.env, "sec_refresh_until"), null);
  // A millisecond less: no probe, the held day failed, the tile error, the week not done, the lease given back.
  const short = await leaseRun(need - 1);
  assert.deepEqual(short.calls.map((c) => c.url), urls(DAYS), "no probe");
  assert.deepEqual(daysOf(short.out), [OK, OK, OK, OK, [403, "failed", 0]]);
  assert.deepEqual([short.out.edgar.status, short.out.edgar.detail.days, short.done], ["error", counts(4, 0, 1, 0), false]);
  assert.deepEqual(rowsOf(short.env, "SELECT status FROM ledger_checks WHERE check_id = 'recall_edgar'"), [{ status: "error" }]);
  assert.equal(metaOf(short.env, "sec_refresh_until"), null);
  // The lease ran out during the run and another reader took it: no probe, and the run gives back only its own.
  const gone = await leaseRun(-1_000, { other: true });
  assert.equal(gone.calls.length, 5, "no probe");
  assert.deepEqual([daysOf(gone.out)[4], gone.out.edgar.status, gone.done], [[403, "failed", 0], "error", false]);
  assert.ok(gone.otherLease > new Date(gone.end).toISOString(), gone.otherLease);
  assert.equal(metaOf(gone.env, "sec_refresh_until"), gone.otherLease, "the other reader's lease is kept");
});

test("GR-4: two 403s in a row with a 200 after them are both days with no index, with no probe; a 404 after a 403 does not judge it", async () => {
  const r = await holiday([200, 403, 403, 200, 200]);
  assert.deepEqual(r.calls.map((c) => c.url), urls(DAYS));
  assert.deepEqual(daysOf(r.out), [OK, [403, "none", 0], [403, "none", 0], OK, OK]);
  assert.deepEqual([r.out.edgar.status, r.out.edgar.detail.days, r.done], ["ok", counts(3, 2, 0, 2), true]);
  // 403, 404, 403 between two 200s: the 200 after them judges both 403s.
  const mixed = await holiday([200, 403, 404, 403, 200]);
  assert.equal(mixed.calls.length, 5);
  assert.deepEqual(daysOf(mixed.out), [OK, [403, "none", 0], [404, "none", 0], [403, "none", 0], OK]);
  assert.deepEqual([mixed.out.edgar.status, mixed.out.edgar.detail.days], ["ok", counts(2, 3, 0, 2)]);
  // Only 404s after the 403: the probe of the first day decides.
  const tail = await holiday([200, 403, 404, 404, 404, 200]);
  assert.deepEqual(tail.calls.map((c) => c.url), urls([...DAYS, DAYS[0]]));
  assert.deepEqual(daysOf(tail.out), [OK, [403, "none", 0], [404, "none", 0], [404, "none", 0], [404, "none", 0]]);
  assert.deepEqual([tail.out.edgar.status, tail.out.edgar.detail.days, tail.done], ["ok", counts(1, 4, 0, 1), true]);
});

test("GR-4: three 403s to the end of the week and a probe that answers 403 are a refusal: all three failed, the tile error, the week not done", async () => {
  const r = await holiday([200, 200, 403, 403, 403, 403]);
  assert.deepEqual(r.calls.map((c) => c.url), urls([...DAYS, DAYS[1]]));
  assert.equal(r.paced, 6);
  assert.deepEqual(daysOf(r.out), [OK, OK, [403, "failed", 0], [403, "failed", 0], [403, "failed", 0]]);
  assert.deepEqual([r.out.edgar.status, r.out.edgar.detail.days, r.done], ["error", counts(2, 0, 3, 0), false]);
  assert.deepEqual(rowsOf(r.env, "SELECT status FROM ledger_checks WHERE check_id = 'recall_edgar'"), [{ status: "error" }]);
  assert.equal(rowsOf(r.env, "SELECT COUNT(*) AS n FROM recall_filings")[0].n, 2, "the days read are written");
  assert.equal(metaOf(r.env, "sec_refresh_until"), null);
});

test("GR-4: a 403 on every weekday: no day answered 200, so no probe; all failed, the tile error, 5 requests; a 403 among 404s alone is failed too", async () => {
  const r = await holiday([403, 403, 403, 403, 403]);
  assert.deepEqual(r.calls.map((c) => c.url), urls(DAYS));
  assert.deepEqual(daysOf(r.out), DAYS.map(() => [403, "failed", 0]));
  assert.deepEqual([r.out.edgar.status, r.out.edgar.detail.days, r.done], ["error", counts(0, 0, 5, 0), false]);
  const s = await holiday([404, 403, 404, 404, 404]);
  assert.equal(s.calls.length, 5);
  assert.deepEqual(daysOf(s.out), [[404, "none", 0], [403, "failed", 0], [404, "none", 0], [404, "none", 0], [404, "none", 0]]);
  assert.deepEqual([s.out.edgar.status, s.out.edgar.detail.days, s.done], ["error", counts(0, 4, 1, 0), false]);
});

test("GR-4: a 429, a 5xx or a throw stops the run at once as before, with no probe: a held 403 with no 200 after it is failed, one with a 200 after it stays no index", async () => {
  const boom = () => { throw new Error("synthetic network failure"); };
  for (const [label, codes, days, want] of [
    ["a 429 on day 2", [200, 429], [OK, [429, "failed", 0], UNTRIED, UNTRIED, UNTRIED], counts(1, 0, 4, 0)],
    ["a 403, then a 429", [200, 403, 429], [OK, [403, "failed", 0], [429, "failed", 0], UNTRIED, UNTRIED], counts(1, 0, 4, 0)],
    ["a 403, a 200, then a 429", [200, 403, 200, 429], [OK, [403, "none", 0], OK, [429, "failed", 0], UNTRIED], counts(2, 1, 2, 1)],
    ["a 403, then a 503", [200, 403, 503], [OK, [403, "failed", 0], [503, "failed", 0], UNTRIED, UNTRIED], counts(1, 0, 4, 0)],
    ["a 403, then a throw", [200, 403, boom], [OK, [403, "failed", 0], UNTRIED, UNTRIED, UNTRIED], counts(1, 0, 4, 0)],
  ]) {
    const r = await holiday(codes);
    assert.equal(r.calls.length, codes.length, `${label}: no request after the failure`);
    assert.deepEqual(daysOf(r.out), days, label);
    assert.deepEqual([r.out.edgar.status, r.out.edgar.detail.days, r.done], ["error", want, false], label);
    assert.equal(metaOf(r.env, "sec_refresh_until"), null, label);
  }
});

test("GR-4: a 403 with a Location header, a 403 after a followed redirect and a 3xx are failures that stop the run as before", async () => {
  const located = () => new Response("", { status: 403, headers: { location: "https://example.com/syn/elsewhere" } });
  const followed = () => {
    const r = new Response("", { status: 403 });
    Object.defineProperty(r, "redirected", { value: true });
    return r;
  };
  for (const [label, codes, days, want] of [
    ["a 403 with a Location header", [200, 403, 200, located], [OK, [403, "none", 0], OK, [403, "failed", 0], UNTRIED], counts(2, 1, 2, 1)],
    ["a 403 after a followed redirect", [200, 200, followed], [OK, OK, [403, "failed", 0], UNTRIED, UNTRIED], counts(2, 0, 3, 0)],
    ["a 302 after a held 403", [200, 403, 302], [OK, [403, "failed", 0], [302, "failed", 0], UNTRIED, UNTRIED], counts(1, 0, 4, 0)],
  ]) {
    const r = await holiday(codes);
    assert.equal(r.calls.length, codes.length, `${label}: no request after the failure`);
    assert.deepEqual(daysOf(r.out), days, label);
    assert.deepEqual([r.out.edgar.status, r.out.edgar.detail.days, r.done], ["error", want, false], label);
  }
});

test("GR-4: a recall_check dry run with a 403 on the last weekday reports a real run's statuses (the probe included, 6 requests) and writes nothing but the SEC lease", async () => {
  const W9 = M.weekOf(Date.now());
  const D9 = M.weekDays(W9);
  const files = Object.fromEntries(D9.map((d, k) => [d, indexText([line(9990001, "8-K", d, acc(80 + k))])]));
  const build = () => {
    const env = freshEnv();
    addRow(env, { source: EDGAR, url: secUrl(9990001, acc(90)), seen: iso(Date.parse(`${W9}T00:00:00.000Z`) - 60 * DAY), ticker: TK });
    return env;
  };
  const codes = [200, 200, 200, 200, 403, 200];
  const env = build();
  const tables = () => Object.fromEntries(env.DB.rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map(({ name }) => [name, env.DB.rows(`SELECT * FROM "${name}"`).map((r) => JSON.stringify(r)).sort()]));
  const before = tables();
  const writes = [];
  const spied = { ...env, DB: spyDb(env.DB, { onBind: (sql, a) => { if (!/^\s*SELECT/i.test(sql)) writes.push([sql, a[0]]); } }) };
  const dry = await withFetch(answers(codes, files), () => send(spied, "POST", "/v1/admin/ledger", { action: "recall_check" }, "admin"));
  assert.equal(dry.out.status, 200, dry.out.text);
  const b = JSON.parse(dry.out.text);
  assert.deepEqual(dry.calls.map((c) => c.url), urls([...D9, D9[3]]));
  assert.deepEqual([b.dry_run, b.week, b.days.map((d) => [d.http, d.status]), b.edgar.detail.days, b.written],
    [true, W9, [[200, "ok"], [200, "ok"], [200, "ok"], [200, "ok"], [403, "none"]], counts(4, 1, 0, 1), 0]);
  assert.deepEqual(tables(), before, "a dry run leaves every table as it was");
  assert.ok(writes.length === 2 && writes.every(([, key]) => key === "sec_refresh_until"), JSON.stringify(writes.map(([s, k]) => [s.slice(0, 30), k])));
  // A real run of the same answers in a twin database: the same statuses and counts, and the week done.
  const twin = build();
  const real = await withFetch(answers(codes, files), () => M.runRecall(twin, { week: W9, now: Date.now(), dry: false, pace: noPace }));
  assert.equal(real.calls.length, 6);
  assert.deepEqual(real.out.days, b.days);
  assert.deepEqual([real.out.edgar.status, real.out.edgar.detail.days], [b.edgar.status, b.edgar.detail.days]);
  assert.equal(await M.weekDone(twin.DB, W9), true);
});

// --- GR-4b: sec-parties' pause --------------------------------------------------------------------------------
test("GR-4b: while sec-parties' pause is in the future nothing is fetched and the tile warns sec_paused; the next window runs; the news-monitor read carries LIMIT 5000 and reads its primary key", async () => {
  const { env, files } = gr3Set();
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(PAUSE_META, iso(NOW + 30 * MIN));
  const tick = (t) => withFetch(byDay(files), () => M.recallTick(env, { now: t, covered: SYN, pace: noPace }));
  const first = await tick(NOW);
  assert.equal(first.calls.length, 0);
  assert.deepEqual(first.out, { ran: true, week: W, edgar: { status: "warn", value: null }, sample: { status: "ok", value: 0 } });
  const row = rowsOf(env, "SELECT status, detail_json FROM ledger_checks WHERE check_id = 'recall_edgar'")[0];
  assert.deepEqual([row.status, JSON.parse(row.detail_json)], ["warn", { week: W, skipped: "sec_paused" }]);
  assert.equal(metaOf(env, PAUSE_META), iso(NOW + 30 * MIN), "the pause is not extended");
  const second = await tick(NOW + HOUR);
  assert.equal(second.calls.length, 5, "the 04:12 window runs once the pause has passed");
  assert.deepEqual(second.out.edgar, { status: "warn", value: 3 });
  const third = await tick(NOW + 2 * HOUR);
  assert.deepEqual([third.calls.length, third.out], [0, { ran: false, skipped: "done", week: W }]);
  // The news-monitor read: the covered edgar_ keys, the first re-checked week, LIMIT 5000, on its primary key.
  const seen = [];
  await withFetch(byDay(files), () => M.runRecall({ ...env, NEWS: spyDb(env.NEWS, { onBind: (sql, a) => seen.push([sql, a]) }) },
    { week: W, now: NOW + 3 * HOUR, dry: true, covered: SYN, pace: noPace }));
  assert.equal(seen.length, 1);
  assert.match(seen[0][0], /^SELECT url, first_seen FROM items WHERE source_key IN \(\?1, \?2, \?3\) AND first_seen >= \?4 LIMIT 5000$/);
  assert.deepEqual(seen[0][1], ["edgar_syn_one", "edgar_syn_three", "edgar_syn_two", "2026-11-02T00:00:00.000Z"]);
  assert.deepEqual(plan(env.NEWS.db, M.RECALL_SQL.news(3), "a", "b", "c", "d"), ["SEARCH items USING INDEX sqlite_autoindex_items_1 (source_key=?)"]);
});

// --- GR-5: windows, the done mark, the weekly tiles ---------------------------------------------------------
test("GR-5: the stage runs on Mondays 03:10-03:14, 04:10-04:14 and 05:10-05:14 UTC only; outside them no D1 call and no recall key; RECALL_CHECK=off sends no statement", async () => {
  const base = Date.parse("2026-12-07T00:00:00.000Z");
  for (let m = 0; m < 7 * 24 * 60; m++) {
    const d = new Date(base + m * MIN);
    const want = d.getUTCDay() === 1 && d.getUTCHours() >= 3 && d.getUTCHours() <= 5 && d.getUTCMinutes() >= 10 && d.getUTCMinutes() < 15;
    assert.equal(M.isRecallTick(base + m * MIN), want, d.toISOString());
  }
  for (const bad of [NaN, undefined, "x"]) assert.equal(M.isRecallTick(bad), false);
  const env = freshEnv();
  seedCiks(env);
  const seen = [];
  env.DB = spyDb(env.DB, { onPrepare: (sql) => seen.push(sql) });
  for (const t of ["2026-12-07T03:09:00Z", "2026-12-07T03:15:00Z", "2026-12-07T02:12:00Z", "2026-12-07T06:12:00Z", "2026-12-08T03:12:00Z", "2026-12-06T04:12:00Z"]) {
    const r = await intakeStages(env, { now: Date.parse(t) });
    assert.deepEqual(r, { triage: { ran: false, skipped: "time" } }, t);
  }
  for (const off of ["off", " OFF ", "Off"]) {
    assert.deepEqual(await intakeStages({ ...env, RECALL_CHECK: off }, { now: NOW }), { triage: { ran: false, skipped: "time" }, recall: { ran: false, skipped: "off" } });
    assert.deepEqual(await M.recallTick({ ...env, RECALL_CHECK: off }, { now: NOW }), { ran: false, skipped: "off" });
  }
  assert.deepEqual(seen, [], "no statement outside the windows or with the switch off");
  assert.deepEqual([M.recallOn({}), M.recallOn({ RECALL_CHECK: "on" }), M.recallOn({ RECALL_CHECK: "0" }), M.recallOn({ RECALL_CHECK: "off" })], [true, true, true, false]);
});

test("GR-5: through the intake stages on the bundled catalog, the first Monday window runs; a later window reads one primary-key row; a skipped or failed run is not done", async () => {
  const { env } = buildSet({ CONTACT_EMAIL: "ops@example.com" });
  const files = { [DAYS[0]]: indexText([line(9990001, "8-K", DAYS[0], acc(1)), line(9990001, "8-K", DAYS[0], acc(4))]), [DAYS[2]]: indexText([line(9990001, "10-Q", DAYS[2], acc(2))]) };
  const first = await withFetch(byDay(files), () => intakeStages(env, { now: NOW }));
  assert.equal(first.calls.length, 5);
  assert.deepEqual(first.out.recall, { ran: true, week: W, edgar: { status: "warn", value: 1 }, sample: { status: "ok", value: 6 } });
  assert.deepEqual(rowsOf(env, "SELECT accession, status FROM recall_filings ORDER BY accession"), [{ accession: acc(1), status: "stored" },
    { accession: acc(2), status: "stored" }, { accession: acc(4), status: "collected_only" }]);
  const db = env.DB;
  for (const t of [NOW + HOUR, NOW + 2 * HOUR]) {
    const seen = [];
    env.DB = spyDb(db, { onPrepare: (sql) => seen.push(sql) });
    const r = await withFetch(byDay(files), () => intakeStages(env, { now: t }));
    assert.deepEqual([r.calls.length, r.out.recall], [0, { ran: false, skipped: "done", week: W }]);
    assert.deepEqual(seen, [M.RECALL_SQL.done], "one primary-key read");
  }
  env.DB = db;
  // The done mark: a finished row only.
  const put = (status, detail) => db.db.prepare(`INSERT INTO ledger_checks (universe_id, day, check_id, status, value, expect, detail_json, ran_at, ms)
    VALUES ('u1', '2026-11-16', 'recall_edgar', ?, NULL, 0, ?, ?, 0) ON CONFLICT (universe_id, day, check_id) DO UPDATE SET status = excluded.status,
    detail_json = excluded.detail_json`).run(status, JSON.stringify(detail), iso(NOW));
  assert.equal(await M.weekDone(db, "2026-11-16"), false, "no row");
  put("warn", { week: "2026-11-16", skipped: "sec_paused" });
  assert.equal(await M.weekDone(db, "2026-11-16"), false, "skipped");
  put("error", { week: "2026-11-16", error: "synthetic" });
  assert.equal(await M.weekDone(db, "2026-11-16"), false, "error");
  put("warn", { week: "2026-11-16", filings: 3 });
  assert.equal(await M.weekDone(db, "2026-11-16"), true);
  put("ok", { week: "2026-11-16" });
  assert.equal(await M.weekDone(db, "2026-11-16"), true);
});

test("GR-5: GET /v1/ledger shows the weekly tiles after the reported ones with fixed labels; stale after 9 days and still shown past the 14-day read; the report action cannot write them", async () => {
  assert.deepEqual([...C.WEEKLY], [M.RECALL_EDGAR, M.RECALL_SAMPLE]);
  assert.ok(C.WEEKLY.every((id) => !C.CHECKS.includes(id) && !C.REPORTED.includes(id)));
  const env = freshEnv();
  const now = Date.now();
  const put = (day, id, status, value, expect, ranAt, detail = null) => env.DB.db.prepare(`INSERT INTO ledger_checks (universe_id, day, check_id, status, value, expect,
      detail_json, ran_at, ms) VALUES ('u1', ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT (universe_id, day, check_id) DO UPDATE SET ran_at = excluded.ran_at`)
    .run(day, id, status, value, expect, detail == null ? null : JSON.stringify(detail), ranAt);
  const yday = iso(now - DAY).slice(0, 10);
  for (const id of C.CHECKS) put(yday, id, "ok", 0, 0, iso(now - HOUR));
  put(yday, "ran", "ok", C.CHECKS.length, C.CHECKS.length, iso(now - HOUR));
  const wk = iso(now - 9 * DAY).slice(0, 10);
  put(wk, "recall_edgar", "warn", 2, 0, iso(now - 2 * DAY), { week: wk, filings: 9 });
  put(wk, "recall_sample", "ok", 12, null, iso(now - 2 * DAY), { week: wk, sampled: 12 });
  const get = async (role = "app", q = "") => JSON.parse((await send(env, "GET", `/v1/ledger${q}`, undefined, role)).text);
  let g = await get();
  assert.deepEqual(g.tiles.map((t) => t.id), [...C.CHECKS, "recall_edgar", "recall_sample"]);
  assert.deepEqual(g.tiles.slice(-2), [
    { id: "recall_edgar", label: "Covered names' SEC filings were collected", status: "warn", value: 2, expect: 0 },
    { id: "recall_sample", label: "Weekly sample of skipped rows by source class", status: "ok", value: 12, expect: null },
  ]);
  assert.deepEqual([g.stale, g.status], [false, "warn"], "a weekly finding shows in the roll-up");
  assert.deepEqual((await get("admin", "?detail=1")).tiles.at(-2).detail, { week: wk, filings: 9 });
  // The 9-day line: 8.9 days since the run keeps the stored status; 9.1 days is stale.
  for (const [age, want] of [[8.9, ["warn", "ok"]], [9.1, ["stale", "stale"]]]) {
    env.DB.db.prepare("UPDATE ledger_checks SET ran_at = ? WHERE check_id LIKE 'recall%'").run(iso(now - age * DAY));
    assert.deepEqual((await get()).tiles.slice(-2).map((t) => t.status), want, `${age} days since the run`);
  }
  // Over 9 days since the run: stale (a warning in the roll-up).
  env.DB.db.prepare("UPDATE ledger_checks SET ran_at = ? WHERE check_id LIKE 'recall%'").run(iso(now - 10 * DAY));
  g = await get();
  assert.deepEqual([g.tiles.at(-2).status, g.tiles.at(-1).status, g.stale, g.status], ["stale", "stale", false, "warn"]);
  // Past the 14-day read: still shown, stale.
  env.DB.db.prepare("UPDATE ledger_checks SET day = ? WHERE check_id LIKE 'recall%'").run(iso(now - 20 * DAY).slice(0, 10));
  g = await get();
  assert.deepEqual(g.tiles.slice(-2).map((t) => [t.id, t.status, t.value]), [["recall_edgar", "stale", 2], ["recall_sample", "stale", 12]]);
  // No weekly row: no weekly tile.
  env.DB.db.exec("DELETE FROM ledger_checks WHERE check_id LIKE 'recall%'");
  assert.deepEqual((await get()).tiles.map((t) => t.id), [...C.CHECKS]);
  for (const id of C.WEEKLY) {
    const r = await send(env, "POST", "/v1/admin/ledger", { action: "report", check_id: id, day: yday, status: "ok", value: 1, expect: 0 }, "admin");
    assert.equal(r.status, 400, id);
  }
});

test("GR-5: GET /v1/ledger reads weekly ids missing from the 14 days with one statement on a 60-day primary-key range; none when both are in the 14 days; a tile shows, stale, until its newest row is 60 days old", async () => {
  const env = freshEnv();
  const db = env.DB;
  const now = Date.now();
  const dayAgo = (n) => iso(now - n * DAY).slice(0, 10);
  const put = (day, id, value, ranAt = iso(now - HOUR)) => db.db.prepare(`INSERT INTO ledger_checks (universe_id, day, check_id, status, value, expect,
      detail_json, ran_at, ms) VALUES ('u1', ?, ?, 'ok', ?, 0, NULL, ?, 1) ON CONFLICT (universe_id, day, check_id) DO UPDATE SET value = excluded.value,
      ran_at = excluded.ran_at`).run(day, id, value, ranAt);
  for (const id of C.CHECKS) put(dayAgo(1), id, 0);
  put(dayAgo(1), "ran", C.CHECKS.length);
  put(dayAgo(1), "backup", 1);
  const probe = async () => {
    const seen = [];
    env.DB = spyDb(db, { onPrepare: (sql) => seen.push(sql) });
    try {
      const g = JSON.parse((await send(env, "GET", "/v1/ledger", undefined, "app")).text);
      return { g, probes: seen.filter((s) => /FROM ledger_checks/.test(s) && s !== C.CHECK_SQL.tiles) };
    } finally { env.DB = db; }
  };
  const weeklyTiles = (g) => g.tiles.filter((t) => C.WEEKLY.includes(t.id)).map((t) => [t.id, t.status, t.value]);
  // No weekly row: one statement for both ids, a primary-key range on (universe_id, day), no sort; no tile.
  let { g, probes } = await probe();
  assert.equal(probes.length, 1, probes.join(" | "));
  const p = plan(db.db, probes[0]);
  assert.ok(p.some((d) => /^SEARCH ledger_checks USING PRIMARY KEY \(universe_id=\? AND day>\?\)/.test(d)) && !p.some((d) => /TEMP B-TREE/.test(d)), p.join(" | "));
  assert.deepEqual(weeklyTiles(g), []);
  // Both ids in the 14 days: no extra read.
  put(dayAgo(8), "recall_edgar", 3, iso(now - 2 * DAY));
  put(dayAgo(8), "recall_sample", 12, iso(now - 2 * DAY));
  ({ g, probes } = await probe());
  assert.deepEqual([probes.length, weeklyTiles(g)], [0, [["recall_edgar", "ok", 3], ["recall_sample", "ok", 12]]]);
  // One id in the 14 days, the other older: the read gives only the missing id, its newest row, stale.
  db.db.exec("DELETE FROM ledger_checks WHERE check_id = 'recall_sample'");
  put(dayAgo(30), "recall_sample", 7, iso(now - 30 * DAY));
  put(dayAgo(37), "recall_sample", 5, iso(now - 37 * DAY));
  ({ g, probes } = await probe());
  assert.deepEqual([probes.length, weeklyTiles(g)], [1, [["recall_edgar", "ok", 3], ["recall_sample", "stale", 7]]]);
  // Both older than the 14 days: each id's newest row in the 60 days, stale.
  db.db.exec("DELETE FROM ledger_checks WHERE check_id LIKE 'recall%'");
  put(dayAgo(20), "recall_edgar", 4, iso(now - 20 * DAY));
  put(dayAgo(27), "recall_edgar", 6, iso(now - 27 * DAY));
  put(dayAgo(34), "recall_sample", 9, iso(now - 34 * DAY));
  ({ g, probes } = await probe());
  assert.deepEqual([probes.length, weeklyTiles(g)], [1, [["recall_edgar", "stale", 4], ["recall_sample", "stale", 9]]]);
  // At 59 days still shown; at 61 days past the read, not shown.
  db.db.exec("DELETE FROM ledger_checks WHERE check_id LIKE 'recall%'");
  put(dayAgo(59), "recall_edgar", 2, iso(now - 59 * DAY));
  put(dayAgo(61), "recall_sample", 8, iso(now - 61 * DAY));
  ({ g } = await probe());
  assert.deepEqual(weeklyTiles(g), [["recall_edgar", "stale", 2]]);
  assert.equal(C.WEEKLY_READ_DAYS, 60);
});

// --- GR-6: the sample -----------------------------------------------------------------------------------------
// The week's skipped rows: 12 press, 7 record, 3 wire and 2 issuer on Coverage, 8 press on Auxiliary; and rows
// that are not candidates (pending, the week before, the week after).
function gr6Set() {
  seq = 0;
  const env = freshEnv({ CONTACT_EMAIL: undefined });
  const ids = { press: [], record: [], wire: [], issuer: [], aux: [] };
  for (let k = 0; k < 12; k++) ids.press.push(addRow(env, { seen: at(DAYS[k % 5], 10 + k) }));
  for (let k = 0; k < 7; k++) ids.record.push(addRow(env, { source: "syn_filings_feed", url: secUrl(9990001, accN(500 + k)), seen: at(DAYS[k % 5], 9) }));
  for (let k = 0; k < 3; k++) ids.wire.push(addRow(env, { source: "syn_wire_feed", url: `https://www.prnewswire.com/news-releases/syn-recall-${k}.html`, seen: at(DAYS[1], 8 + k) }));
  for (let k = 0; k < 2; k++) ids.issuer.push(addRow(env, { source: "syn_own_feed", url: `https://example.com/news/syn-${k}`, seen: at(DAYS[2], 8 + k) }));
  for (let k = 0; k < 8; k++) ids.aux.push(addRow(env, { table: "aux_items", source: "syn_aux_feed", seen: at(DAYS[k % 5], 7) }));
  addRow(env, { state: "pending", seen: at(DAYS[0], 3) });
  addRow(env, { seen: at("2026-11-29", 23) });
  addRow(env, { seen: at("2026-12-07", 1) });
  return { env, ids };
}
const pickOf = (list, week) => [...list].sort((x, y) => {
  const hx = T.fnv1a(`${week}${x}`), hy = T.fnv1a(`${week}${y}`);
  return hx < hy ? -1 : hx > hy ? 1 : x - y;
}).slice(0, 5);
const samples = (env, week) => rowsOf(env, `SELECT pipeline, item_id, class, skip_reason, triage, picked_at, outcome, outcome_score, outcome_at FROM recall_samples
  WHERE week = ? ORDER BY pipeline, class, item_id`, week);

test("GR-6: the sample is deterministic: at most 5 rows per class and pipeline, picked by FNV-1a of week + id; the triage score joined; one pick per week", async () => {
  const { env, ids } = gr6Set();
  const scored = [...ids.press, ...ids.record];
  for (const [k, id] of scored.entries()) {
    env.DB.db.prepare(`INSERT INTO skip_triage (universe_id, pipeline, item_id, score, class, hits, skip_reason, version, scored_at)
      VALUES ('u1', 'coverage', ?, ?, 'press', '[]', 'stale_on_arrival', 't1-00000000', ?)`).run(id, 20 + k, iso(NOW));
  }
  const r = await run(env, W, NOW);
  const want = [
    ...pickOf(ids.issuer, W).map((id) => ["coverage", id, "issuer"]), ...pickOf(ids.press, W).map((id) => ["coverage", id, "press"]),
    ...pickOf(ids.record, W).map((id) => ["coverage", id, "record"]), ...pickOf(ids.wire, W).map((id) => ["coverage", id, "wire"]),
    ...pickOf(ids.aux, W).map((id) => ["aux", id, "press"]),
  ].sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]) || a[1] - b[1]);
  const got = samples(env, W);
  assert.deepEqual(got.map((s) => [s.pipeline, s.item_id, s.class]), want);
  assert.equal(got.length, 20);
  for (const s of got) {
    const k = scored.indexOf(s.item_id);
    assert.deepEqual([s.skip_reason, s.triage, s.picked_at, s.outcome, s.outcome_score, s.outcome_at],
      ["stale_on_arrival", s.pipeline === "coverage" && k >= 0 ? 20 + k : null, iso(NOW), "still_skipped", null, iso(NOW)], String(s.item_id));
  }
  const mean = (list) => Math.round(list.reduce((x, y) => x + y, 0) / list.length);
  const tri = (cls) => got.filter((s) => s.class === cls && s.triage != null).map((s) => s.triage);
  assert.deepEqual([r.sample.status, r.sample.value, r.sample.expect, r.sampled, r.samples_written], ["ok", 20, null, 20, 20]);
  assert.deepEqual(r.sample.detail, { week: W, weeks: 8, sampled: 20, coverage: 15, aux: 5, candidates: { coverage: 24, aux: 8 },
    classes: { record: { sampled: 5, mean_triage: mean(tri("record")), graded: 0, graded_40: 0 }, wire: { sampled: 3, mean_triage: null, graded: 0, graded_40: 0 },
      issuer: { sampled: 2, mean_triage: null, graded: 0, graded_40: 0 }, press: { sampled: 10, mean_triage: mean(tri("press")), graded: 0, graded_40: 0 } },
    graded: 0, graded_40: 0 });
  // The same set in another database: the same picks.
  const other = gr6Set();
  await run(other.env, W, NOW);
  assert.deepEqual(samples(other.env, W).map((s) => [s.pipeline, s.item_id, s.class]), want);
  // A later run of the week picks nothing more, though new rows were skipped in it.
  for (let k = 0; k < 6; k++) addRow(env, { seen: at(DAYS[3], 5 + k) });
  const again = await run(env, W, NOW + HOUR);
  assert.deepEqual([again.sampled, again.samples_written, samples(env, W).length, "candidates" in again.sample.detail], [20, 0, 20, false]);
  // Another week, another order.
  assert.notDeepEqual(pickOf(ids.press, W), pickOf(ids.press, W2));
});

test("GR-6: outcomes: Grade it turns a sampled row waiting, a grade turns it graded with its score; a sampled row graded 40 or more warns, in later weeks too", async () => {
  const { env } = gr6Set();
  await run(env, W, NOW);
  const picked = samples(env, W);
  const cov = picked.find((s) => s.pipeline === "coverage" && s.class === "press").item_id;
  const aux = picked.find((s) => s.pipeline === "aux").item_id;
  const sent = await send(env, "POST", "/v1/left-out/grade", { kind: "coverage", id: cov }, "app");
  assert.equal(sent.status, 200, sent.text);
  let r = await run(env, W, NOW + HOUR);
  const of = (id, p = "coverage") => samples(env, W).find((s) => s.item_id === id && s.pipeline === p);
  assert.deepEqual([of(cov).outcome, of(cov).outcome_score, of(cov).outcome_at, r.samples_written, r.sample.status], ["waiting", null, iso(NOW + HOUR), 1, "ok"]);
  const g1 = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, 'TST', 'syn_run_recall', 'r-syn', 'syn-model', 55, 'borderline', 'Synthetic reason', '[]', 0.8, 1, ?)`).run(cov, iso(NOW + HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g1, cov);
  const g2 = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, confidence, read_source, rubric_version,
      model, graded_at) VALUES (?, 'syn_run_recall_aux', 'Synthco', 30, 'reject', 'Synthetic aux reason', '[]', '[]', 0.8, 1, 'a-syn', 'syn-model', ?)`)
    .run(aux, iso(NOW + HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', skip_reason = NULL, grade_id = ? WHERE id = ?").run(g2, aux);
  r = await run(env, W, NOW + 2 * HOUR);
  assert.deepEqual([of(cov).outcome, of(cov).outcome_score, of(aux, "aux").outcome, of(aux, "aux").outcome_score], ["graded", 55, "graded", 30]);
  assert.deepEqual([r.sample.status, r.sample.value, r.sample.detail.graded, r.sample.detail.graded_40, r.sample.detail.classes.press.graded_40], ["warn", 20, 2, 1, 1]);
  // The next week: its own sample (the row skipped after the first week), and the earlier row still warns.
  r = await run(env, W2, AT2);
  assert.deepEqual([r.sample.status, r.sample.value, r.sample.detail.graded_40], ["warn", 1, 1]);
  // Eight weeks on, the first week's sample is out of the window.
  r = await run(env, "2027-01-25", Date.parse("2027-02-01T03:12:00.000Z"));
  assert.deepEqual([r.sample.status, r.sample.detail.graded_40], ["ok", 0]);
  r = await run(env, "2027-01-18", Date.parse("2027-01-25T03:12:00.000Z"));
  assert.deepEqual([r.sample.status, r.sample.detail.graded_40], ["warn", 1], "the eighth week still holds it");
  // Nothing re-pended or graded by the check itself.
  assert.equal(rowsOf(env, "SELECT COUNT(*) AS n FROM items WHERE state != 'skipped'")[0].n, 2);
});

// --- GR-7: fail-open ----------------------------------------------------------------------------------------
test("GR-7: the recall tables missing: both tiles are error, each part warns once, nothing throws, the lease is given back; the week is not done", async () => {
  const { env, files } = gr3Set();
  env.DB.exec("DROP TABLE recall_filings; DROP TABLE recall_samples;");
  const tick = (t) => warnsOf(() => withFetch(byDay(files), () => M.recallTick(env, { now: t, covered: SYN, pace: noPace })));
  const first = await tick(NOW);
  assert.deepEqual(first.out.out, { ran: true, week: W, edgar: { status: "error", value: null }, sample: { status: "error", value: null } });
  assert.deepEqual(first.warns.filter((w) => w.startsWith("recall")), ["recall: edgar unavailable", "recall: sample unavailable"]);
  const rows = rowsOf(env, "SELECT check_id, status, detail_json FROM ledger_checks ORDER BY check_id");
  assert.deepEqual(rows.map((r) => [r.check_id, r.status]), [["recall_edgar", "error"], ["recall_sample", "error"]]);
  for (const r of rows) assert.match(JSON.parse(r.detail_json).error, /no such table/);
  assert.equal(metaOf(env, "sec_refresh_until"), null);
  assert.equal(await M.weekDone(env.DB, W), false);
  const second = await tick(NOW + HOUR);
  assert.equal(second.out.out.ran, true, "the next window tries again");
  assert.deepEqual(second.warns.filter((w) => w.startsWith("recall")), [], "warned once");
});

test("GR-7: a fetch that throws: that day and the rest are failed, the tile is error, the stage returns; the lease is given back", async () => {
  const { env, files } = gr3Set();
  const { out, calls } = await withFetch((url, n) => { if (n === 1) throw new Error("synthetic network failure"); return byDay(files)(url); },
    () => M.recallTick(env, { now: NOW, covered: SYN, pace: noPace }));
  assert.equal(calls.length, 1);
  assert.deepEqual(out, { ran: true, week: W, edgar: { status: "error", value: 0 }, sample: { status: "ok", value: 0 } });
  const d = JSON.parse(rowsOf(env, "SELECT detail_json FROM ledger_checks WHERE check_id = 'recall_edgar'")[0].detail_json);
  assert.deepEqual(d.days, { ok: 0, none: 0, failed: 5, capped: 0, none_403: 0 });
  assert.equal(metaOf(env, "sec_refresh_until"), null);
});

// The 5-minute cron at time t (Date and fetch stubbed); its log labels, errors and warnings.
async function cron(env, t) {
  const labels = [], errors = [], warns = [];
  const log = mock.method(console, "log", (label) => { labels.push(label); });
  const error = mock.method(console, "error", (label) => { errors.push(String(label)); });
  const warn = mock.method(console, "warn", (label) => { warns.push(String(label)); });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("offline", { status: 404 });
  mock.timers.enable({ apis: ["Date"], now: t });
  let threw = null;
  try {
    const waits = [];
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: t }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } catch (e) { threw = e; } finally { mock.timers.reset(); log.mock.restore(); error.mock.restore(); warn.mock.restore(); globalThis.fetch = realFetch; }
  return { labels, errors, warns, threw };
}

test("GR-7: the cron at a Monday window with the recall tables, then the ledger table, missing: no throw, no console.error, the same log lines; the stage never logs", async () => {
  const runs = {};
  for (const [name, drop] of [["with", ""], ["without", "DROP TABLE recall_filings; DROP TABLE recall_samples;"],
    ["no ledger", "DROP TABLE recall_filings; DROP TABLE recall_samples; DROP TABLE ledger_checks;"]]) {
    const { env } = buildSet();
    if (drop) env.DB.exec(drop);
    runs[name] = { ...(await cron(env, NOW)), tiles: name === "no ledger" ? null : rowsOf(env, "SELECT check_id, status FROM ledger_checks ORDER BY check_id") };
  }
  for (const [k, r] of Object.entries(runs)) {
    assert.equal(r.threw, null, k);
    assert.deepEqual(r.errors, [], k);
    assert.ok(!r.labels.some((l) => /recall|intake/i.test(String(l))), k);
  }
  assert.deepEqual(runs.with.labels, runs.without.labels);
  assert.deepEqual(runs.with.labels, runs["no ledger"].labels);
  assert.deepEqual(runs.with.tiles, [{ check_id: "recall_edgar", status: "warn" }, { check_id: "recall_sample", status: "ok" }], "no CONTACT_EMAIL: the fetch is skipped");
  assert.deepEqual(runs.without.tiles, [{ check_id: "recall_edgar", status: "warn" }, { check_id: "recall_sample", status: "error" }]);
  assert.ok(runs.without.warns.includes("recall: sample unavailable"));
  assert.ok(runs["no ledger"].warns.includes("recall: stage unavailable"));
});

// --- GR-8: the grader routes -----------------------------------------------------------------------------
test("GR-8: with RECALL_CHECK unset, on or off, after the stage ran, /v1/recall and every grader route equal the record", async () => {
  const w = want();
  const files = { [DAYS[0]]: indexText([line(9990001, "8-K", DAYS[0], acc(1)), line(9990001, "8-K", DAYS[0], acc(4))]), [DAYS[2]]: indexText([line(9990001, "10-Q", DAYS[2], acc(2))]) };
  for (const extra of [{}, { RECALL_CHECK: "on" }, { RECALL_CHECK: "off" }]) {
    // The stage sees CONTACT_EMAIL; the routes read the record's env (/v1/stats reports whether it is set).
    const { out } = await withFetch(byDay(files), () => setRun(extra, async (e) => {
      await M.recallTick({ ...e, CONTACT_EMAIL: "ops@example.com" }, { now: NOW, pace: noPace });
      await intakeStages({ ...e, CONTACT_EMAIL: "ops@example.com" }, { now: NOW });
    }));
    assert.deepEqual(out.recall, w.recall, JSON.stringify(extra));
    assert.deepEqual(out.routes, w.routes, JSON.stringify(extra));
    const n = (sql) => rowsOf(out.env, sql)[0].n;
    assert.deepEqual([n("SELECT COUNT(*) AS n FROM recall_filings"), n("SELECT COUNT(*) AS n FROM recall_samples"), n("SELECT COUNT(*) AS n FROM recall_events")],
      extra.RECALL_CHECK === "off" ? [0, 0, 3] : [3, 6, 3], JSON.stringify(extra));
  }
});

// --- GR-9: the admin action ------------------------------------------------------------------------------
test("GR-9: recall_check: a dry run computes both parts and writes only the SEC lease; a real run writes and is audited with numbers only; the refusals", async () => {
  const W9 = M.weekOf(Date.now());
  const D9 = M.weekDays(W9);
  const env = freshEnv();
  addRow(env, { source: EDGAR, url: secUrl(9990001, acc(90)), seen: iso(Date.parse(`${W9}T00:00:00.000Z`) - 60 * DAY), ticker: TK });
  addRow(env, { source: EDGAR, url: secUrl(9990001, acc(91)), state: "pending", seen: at(D9[0], 15), ticker: TK });
  addNm(env, EDGAR, secUrl(9990001, acc(92)), at(D9[1], 15));
  for (let k = 0; k < 3; k++) addRow(env, { seen: at(D9[k], 9) });
  const files = { [D9[0]]: indexText([line(9990001, "8-K", D9[0], acc(91))]), [D9[1]]: indexText([line(9990001, "10-Q", D9[1], acc(92))]) };
  const tables = () => Object.fromEntries(env.DB.rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map(({ name }) => [name, env.DB.rows(`SELECT * FROM "${name}"`).map((r) => JSON.stringify(r)).sort()]));
  const before = tables();
  const writes = [];
  const spied = { ...env, DB: spyDb(env.DB, { onBind: (sql, a) => { if (!/^\s*SELECT/i.test(sql)) writes.push([sql, a[0]]); } }) };
  const dry = await withFetch(byDay(files), () => send(spied, "POST", "/v1/admin/ledger", { action: "recall_check" }, "admin"));
  assert.equal(dry.out.status, 200, dry.out.text);
  const b = JSON.parse(dry.out.text);
  assert.deepEqual([b.action, b.dry_run, b.week, b.days.map((d) => d.http), b.filings, b.written, b.edgar.value, b.sampled, b.samples_written],
    ["recall_check", true, W9, [200, 200, 404, 404, 404], 2, 0, 1, 3, 0]);
  assert.equal(dry.calls.length, 5);
  assert.deepEqual(tables(), before, "a dry run leaves every table as it was");
  assert.ok(writes.length === 2 && writes.every(([, key]) => key === "sec_refresh_until"), JSON.stringify(writes.map(([s, k]) => [s.slice(0, 30), k])));
  const real = await withFetch(byDay(files), () => send(env, "POST", "/v1/admin/ledger", { action: "recall_check", week: W9, dry_run: false }, "admin"));
  assert.equal(real.out.status, 200, real.out.text);
  const rb = JSON.parse(real.out.text);
  assert.deepEqual([rb.dry_run, rb.filings, rb.written, rb.samples_written], [false, 2, 2, 3]);
  assert.deepEqual(rowsOf(env, "SELECT check_id, day FROM ledger_checks ORDER BY check_id"), [{ check_id: "recall_edgar", day: W9 }, { check_id: "recall_sample", day: W9 }]);
  const audit = rowsOf(env, "SELECT action, target_id, after_json FROM audit_log WHERE target_id = 'ledger-recall_check'");
  assert.equal(audit.length, 1);
  const after = JSON.parse(audit[0].after_json);
  assert.ok(Object.values(after).every((v) => typeof v === "number"), audit[0].after_json);
  assert.deepEqual([after.filings, after.written], [2, 2]);
  for (const bad of [{ week: D9[1] }, { week: iso(Date.parse(`${W9}T00:00:00.000Z`) + 7 * DAY).slice(0, 10) }, { week: "2026-13-01" }, { week: 20261130 }]) {
    const r = await send(env, "POST", "/v1/admin/ledger", { action: "recall_check", ...bad }, "admin");
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match(JSON.parse(r.text).error, /^week must be/);
  }
  for (const role of ["app", "grader"]) assert.equal((await send(env, "POST", "/v1/admin/ledger", { action: "recall_check" }, role)).status, 403, role);
});
