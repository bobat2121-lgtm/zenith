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
//
// Then the triage score (triage.js), the ranked Left out (left-out-rank.js) and their stage and tile:
//   GT-1        exact scores and hit codes on synthetic rows under a synthetic catalog; the weights; hits <= 400 bytes.
//   GT-2        lint: triage.js holds no literal term list.
//   GT-3        the hourly pass, coverage and aux: primary-key plan, the mark, a rerun writes 0, a new version rescores.
//   GT-4        the daily sweep scores a row skipped after the pass went by, coverage and aux.
//   GT-5        the triage_backfill action: 5,200 rows in 11 pages, dry writes nothing, a second run 0, audited,
//               every bound JSON at most 60,000 bytes with worst-case rows (12 hit codes).
//   GT-6        GET /v1/left-out?sort=triage: no date limit, every reason, keyset, blocked and gradeable as
//               Left out, the plan; without sort=triage the record's answers.
//   GT-7        fail-open: the table missing, a write that throws; the cron and the routes unchanged.
//   GT-8        the grader routes with the switch unset, on or off, after the stage ran.
//   GT-9        the triage tile; the cron stage is silent and TRIAGE=off sends no statement.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { isRecordSource, isRegisterSource, isFpdsSource } = await import("../worker/src/records.js");
const T = await import("../worker/src/triage.js");
const { intakeStages } = await import("../worker/src/intake-stages.js");
const C = await import("../worker/src/ledger-checks.js");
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

// --- Helpers for the triage tests ---------------------------------------------------------------------
// A view of a FakeD1 that reports each prepared SQL text and each bind, and may answer a batch itself.
function spyDb(db, { onPrepare, onBind, onBatch } = {}) {
  return {
    db: db.db, rows: (...a) => db.rows(...a), exec: (sql) => db.exec(sql),
    prepare(sql) {
      onPrepare?.(sql);
      const st = db.prepare(sql);
      if (onBind) { const bind = st.bind.bind(st); st.bind = (...a) => { onBind(sql, a); return bind(...a); }; }
      return st;
    },
    batch(stmts) { return onBatch?.(stmts) ?? db.batch(stmts); },
  };
}
const triageRows = (env, pipeline) => env.DB.rows("SELECT item_id, score, class, hits, skip_reason, version FROM skip_triage WHERE pipeline = ? ORDER BY item_id", pipeline)
  .map((r) => ({ ...r }));
const metaOf = (env, key) => env.DB.rows("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? null;
const bytes = (s) => Buffer.byteLength(s);
async function warnsOf(fn) {
  const warn = mock.method(console, "warn", () => {});
  try {
    const out = await fn();
    return { out, warns: warn.mock.calls.map((c) => String(c.arguments[0])) };
  } finally { warn.mock.restore(); }
}
// A pass tick (minute 27) and the sweep tick (00:42 UTC), on the set's day.
const PASS_AT = Date.parse("2026-11-24T05:27:00.000Z");
const SWEEP_AT = Date.parse("2026-11-24T00:42:00.000Z");
const plan = (db, sql, ...a) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a).map((r) => r.detail);

// A synthetic catalog: two tickers, one own-lane source, one account each way, two floor ids.
const SYN_MATCH = { TST: { terms: ["Synthco Robotics", "TST"], accounts: ["Synthetic Freight"] }, TS2: { terms: ["Testmark"], accounts: [] } };
const SYN_COVERED = { tickers: ["TST", "TS2"], sources: { syn_own_feed: "TST" }, channels: { syn_own_feed: "example.com" },
  media_accounts: { TS2: ["Synthetic Program Office"] } };
const SYN_CORE = "# Synthetic core\n\n## 6. Score floors\n\n| Floor | When | Score |\n|---|---|---|\n| `widget_shipment` | a synthetic floor | 70 |\n"
  + "| `gadget_award` | another synthetic floor | 60 fixed |\n\n## 7. After\n";
const SYN = T.triageCatalog({ covered: SYN_COVERED, match: SYN_MATCH, core: SYN_CORE });
const SEC_URL = "https://www.sec.gov/Archives/edgar/data/9990001/999000012600000100/syn.htm";
const WIRE_URL = "https://www.prnewswire.com/news-releases/syn-release-1.html";
const PRESS_URL = "https://news.example.org/syn/story-1";
const OWN_URL = "https://example.com/news/syn-1";
const seenAt = "2026-11-20T12:00:00.000Z";
const pubAt = (days) => iso(Date.parse(seenAt) - days * DAY);
const row = (over) => ({ source_key: "syn_press_feed", url: PRESS_URL, title: "Synthetic update", published: pubAt(25), nm_first_seen: seenAt, text: null, ...over });

// --- GT-1: the score ---------------------------------------------------------------------------------
test("GT-1: the weights are the frozen table; the synthetic catalog's floor words and version", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(T.TRIAGE_WEIGHTS)), {
    class: { record: 30, issuer: 25, wire: 20, press: 5 }, own: 15, subj: 5, name: 20, acct: 10, tag: 10, form: 10, iday: 10, money: 10, pct: 5, floor: 10,
    doc: 5, fresh: 10, old: -10,
  });
  assert.ok(Object.isFrozen(T.TRIAGE_WEIGHTS) && Object.isFrozen(T.TRIAGE_WEIGHTS.class));
  assert.deepEqual(SYN.floorWords, ["gadget", "shipment", "widget"], "words of 6 letters or more, sorted, once");
  assert.equal(SYN.version, `t1-${T.fnv1a("gadget\nshipment\nwidget")}`);
  assert.match(SYN.version, /^t1-[0-9a-f]{8}$/);
  assert.match(T.triageVersion(), /^t1-[0-9a-f]{8}$/);
  assert.equal(T.fnv1a(""), "811c9dc5");
  assert.equal(T.fnv1a("a"), "e40c292c");
});

test("GT-1: exact scores and hit codes on synthetic rows", () => {
  const cases = [
    ["plain press, 25 days", "coverage", row({}), 5, ["c:press"]],
    ["own-lane issuer naming the company and a floor word, fresh", "coverage",
      row({ source_key: "syn_own_feed", url: OWN_URL, title: "Synthco Robotics ships widget orders", published: pubAt(2) }), 80,
      ["c:issuer", "own", "name", "floor", "fresh"]],
    ["SEC record with a form, money and a percent, fresh", "coverage",
      row({ url: SEC_URL, title: "8-K: Testmark reports $4.2 million order, margin up 12%", published: pubAt(1) }), 85,
      ["c:record", "name", "form", "money", "pct", "fresh"]],
    ["wire with a tag, an account, an investor day deck, undated", "coverage",
      row({ url: WIRE_URL, title: "[TS2] Synthetic Freight investor day presentation", published: null }), 55, ["c:wire", "acct", "tag", "iday", "doc"]],
    ["a media program account", "coverage", row({ title: "Synthetic Program Office picks a vendor" }), 15, ["c:press", "acct"]],
    ["money in the stored text only", "coverage", row({ text: "The award is worth $9 million over two years." }), 15, ["c:press", "money"]],
    ["a figure past the first 2,500 characters is not read", "coverage", row({ text: `${"x".repeat(2_500)} $9 million` }), 5, ["c:press"]],
    ["120 days late is not old", "coverage", row({ published: pubAt(120) }), 5, ["c:press"]],
    ["old press clamps at 0", "coverage", row({ published: pubAt(200) }), 0, ["c:press", "old"]],
    ["exactly 21 days is fresh", "coverage", row({ published: pubAt(21) }), 15, ["c:press", "fresh"]],
    ["just past 21 days is neither", "coverage", row({ published: iso(Date.parse(seenAt) - 21 * DAY - MIN) }), 5, ["c:press"]],
    ["a two-word form alone", "coverage", row({ title: "Form 4 filed" }), 15, ["c:press", "form"]],
    ["a bracketed form", "coverage", row({ title: "Synthetic quarterly report (10-Q) next" }), 15, ["c:press", "form"]],
    ["a form before a comma", "coverage", row({ title: "Synthetic issuer files 8-K, names a director" }), 15, ["c:press", "form"]],
    ["a dollar figure that reads as a form name is money only", "coverage", row({ title: "Synthetic issuer wins $25 million order" }), 15, ["c:press", "money"]],
    ["a percent that reads as a form name is a percent only", "coverage", row({ title: "Synthetic issuer revenue up 25%" }), 10, ["c:press", "pct"]],
    ["a figure before a full stop is not a form", "coverage", row({ title: "Synthetic issuer shares rise 25." }), 5, ["c:press"]],
    ["a year after an apostrophe is not a form", "coverage", row({ title: "Synthetic issuer Q3 '25 results" }), 5, ["c:press"]],
    ["a lower-case form name is not a form", "coverage", row({ title: "form 4 of the plan" }), 5, ["c:press"]],
    ["a tag outside the covered tickers", "coverage", row({ title: "[ZZZ] Synthetic update" }), 5, ["c:press"]],
    ["a covered name inside a longer word is not a name", "coverage", row({ title: "Testmarkets open lower" }), 5, ["c:press"]],
    ["aux: a coverage subject", "aux", row({ coverage_subject: 1 }), 10, ["c:press", "subj"]],
    ["aux: an own-lane key is not own there", "aux", row({ source_key: "syn_own_feed", url: OWN_URL, coverage_subject: 0 }), 25, ["c:issuer"]],
    ["coverage: coverage_subject is not read", "coverage", row({ coverage_subject: 1 }), 5, ["c:press"]],
    ["every rule at once clamps at 100", "coverage",
      row({ source_key: "syn_own_feed", url: SEC_URL, title: "[TST] 8-K Synthco Robotics Synthetic Freight investor day presentation widget $5 million up 10%",
        published: pubAt(1) }), 100,
      ["c:record", "own", "name", "acct", "tag", "form", "iday", "money", "pct", "floor", "doc", "fresh"]],
  ];
  for (const [label, pipeline, r, score, hits] of cases) {
    const got = T.triageScore(r, pipeline, SYN);
    assert.deepEqual([got.score, got.hits], [score, hits], label);
    assert.ok(T.TRIAGE_WEIGHTS.class[got.class] != null, label);
    assert.ok(bytes(JSON.stringify(got.hits)) <= T.TRIAGE_HITS_MAX, label);
  }
  // Deterministic: the same row twice, the same answer.
  const r = cases.at(-1)[2];
  assert.deepEqual(T.triageScore(r, "coverage", SYN), T.triageScore({ ...r }, "coverage", SYN));
});

// --- GT-2: no term list ------------------------------------------------------------------------------
test("GT-2: triage.js holds no literal term list: no array of three or more strings, no word alternation, only catalog imports", () => {
  const src = readFileSync(new URL("../worker/src/triage.js", import.meta.url), "utf8");
  const str = String.raw`(?:"[^"\n]*"|'[^'\n]*'|` + "`[^`\\n]*`)";
  assert.doesNotMatch(src, new RegExp(String.raw`\[\s*${str}\s*(?:,\s*${str}\s*){2,}`), "an array literal of three or more strings");
  assert.doesNotMatch(src, /[A-Za-z]{3,}\|[A-Za-z]{3,}\|[A-Za-z]{3,}/, "a regex alternation of words");
  const imports = [...src.matchAll(/^import[^;]*from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["covered.json", "excerpt.js", "ingest.js", "ledger.js", "lib.js", "rubric.generated.js", "text-class.js"]);
});

// --- GT-3: the hourly pass ---------------------------------------------------------------------------
let gseq = 0;
function addRows(env, n, { table = "items", state = "skipped", reason = "stale_on_arrival", every = 1, title, url, source, subj = 0 } = {}) {
  const ids = [];
  for (let k = 0; k < n; k++) {
    const j = ++gseq;
    const st = k % every === 0 ? state : "graded";
    const at = iso(NOW - 3 * HOUR - j * 1000);
    const common = [800_000 + j, source ?? "syn_press_feed", url ? `${url}?syn=${j}` : `https://example.com/syn/bulk/${j}`, title ?? `Synthetic bulk row ${j}`, iso(NOW - 2 * DAY), at, at, st,
      st === "skipped" ? reason : null];
    const r = table === "items"
      ? env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, url, title, published, nm_first_seen, ingested_at, state, skip_reason, ticker, attempts)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(...common, TK)
      : env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, url, title, published, nm_first_seen, ingested_at, state, skip_reason, entity_key, entity_name,
          status, attempts, coverage_subject) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'synthco', 'Synthco', 'private', 0, ?)`).run(...common, subj);
    if (st === state) ids.push(Number(r.lastInsertRowid));
  }
  return ids;
}
const freshEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });

test("GT-3: the hourly pages read by primary key, coverage and aux (aux_items has no ticker); the sweep probes skip_triage by its key", () => {
  const z = zenithDb().db;
  assert.deepEqual(plan(z, T.TRIAGE_SQL.page.coverage, 0), ["SEARCH items USING INTEGER PRIMARY KEY (rowid>?)"]);
  assert.deepEqual(plan(z, T.TRIAGE_SQL.page.aux, 0), ["SEARCH aux_items USING INTEGER PRIMARY KEY (rowid>?)"]);
  assert.doesNotMatch(T.TRIAGE_SQL.page.aux, /ticker/);
  assert.doesNotMatch(T.TRIAGE_SQL.unscored.aux, /ticker/);
  for (const p of T.PIPELINES) {
    const d = plan(z, T.TRIAGE_SQL.unscored[p], 0, "u1", p, "v", 5);
    assert.ok(d.some((x) => /^SEARCH t USING PRIMARY KEY \(universe_id=\? AND pipeline=\? AND item_id=\?\)/.test(x)) && !d.some((x) => /^SCAN/.test(x)), d.join("; "));
  }
});

test("GT-3: the pass scores up to 200 skipped rows a pipeline after the mark; a full page moves the mark to its last id, else to MAX(id) at the start; a rerun writes 0; a new version rescores", async () => {
  const env = freshEnv();
  const cov = addRows(env, 250, { every: 2 }); // every other row skipped
  addRows(env, 30, { table: "aux_items", subj: 1 });
  const maxCov = env.DB.rows("SELECT MAX(id) AS m FROM items")[0].m;
  const db = env.DB;
  const p1 = await T.triagePass(db, "coverage", { cat: SYN, at: iso(NOW) });
  assert.deepEqual([p1.scanned, p1.written, p1.mark], [125, 125, maxCov], "a partial page: MAX(id) at the start");
  assert.equal(metaOf(env, "triage_hw:coverage"), String(maxCov));
  assert.deepEqual(triageRows(env, "coverage").map((r) => r.item_id), cov);
  const a1 = await T.triagePass(db, "aux", { cat: SYN, at: iso(NOW) });
  assert.deepEqual([a1.scanned, a1.written], [30, 30]);
  assert.ok(triageRows(env, "aux").every((r) => JSON.parse(r.hits).includes("subj") && r.version === SYN.version && r.skip_reason === "stale_on_arrival"));
  // Full pages: 450 more rows, all skipped.
  const more = addRows(env, 450);
  const p2 = await T.triagePass(db, "coverage", { cat: SYN, at: iso(NOW) });
  assert.deepEqual([p2.scanned, p2.written, p2.mark], [200, 200, more[199]]);
  const p3 = await T.triagePass(db, "coverage", { cat: SYN, at: iso(NOW) });
  assert.deepEqual([p3.scanned, p3.written, p3.mark], [200, 200, more[399]]);
  const p4 = await T.triagePass(db, "coverage", { cat: SYN, at: iso(NOW) });
  assert.deepEqual([p4.scanned, p4.written, p4.mark], [50, 50, more.at(-1)]);
  const p5 = await T.triagePass(db, "coverage", { cat: SYN, at: iso(NOW) });
  assert.deepEqual([p5.scanned, p5.written], [0, 0]);
  // A rerun over the same rows (mark reset) writes 0; another version rescores each row once.
  env.DB.db.prepare("DELETE FROM meta WHERE key = 'triage_hw:coverage'").run();
  assert.deepEqual([(await T.triagePass(db, "coverage", { cat: SYN })).written], [0]);
  const other = T.triageCatalog({ covered: SYN_COVERED, match: SYN_MATCH, core: "## 6. Score floors\n\n| `sprocket_delivery` | a floor | 70 |\n" });
  assert.notEqual(other.version, SYN.version);
  env.DB.db.prepare("DELETE FROM meta WHERE key = 'triage_hw:coverage'").run();
  const r = await T.triagePass(db, "coverage", { cat: other });
  assert.deepEqual([r.scanned, r.written], [200, 200]);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM skip_triage WHERE pipeline = 'coverage' AND version = ?", other.version)[0].n, 200);
  assert.equal((await T.triagePass(db, "coverage", { cat: other })).written, 200, "the next page, still of the old version");
});

test("GT-3: the stage runs the pass at minutes 25-29 of every hour and the sweep at 00:40-00:44 UTC, nothing at other minutes; TRIAGE=off sends no statement", async () => {
  for (let m = 0; m < 24 * 60; m++) {
    const t = Date.UTC(2026, 10, 24, 0, 0) + m * MIN;
    const h = Math.floor(m / 60), mm = m % 60;
    assert.equal(T.isTriageTick(t), mm >= 25 && mm < 30, `${h}:${mm}`);
    assert.equal(T.isTriageSweepTick(t), h === 0 && mm >= 40 && mm < 45, `${h}:${mm}`);
  }
  for (const bad of [NaN, undefined, "x"]) assert.equal(T.isTriageTick(bad) || T.isTriageSweepTick(bad), false);
  const env = freshEnv();
  addRows(env, 5);
  const seen = [];
  env.DB = spyDb(env.DB, { onPrepare: (sql) => seen.push(sql) });
  assert.deepEqual(await intakeStages(env, { now: Date.parse("2026-11-24T05:31:00.000Z") }), { triage: { ran: false, skipped: "time" } });
  assert.deepEqual(seen, [], "no D1 call outside the windows");
  for (const off of ["off", " OFF ", "Off"]) {
    assert.deepEqual(await intakeStages({ ...env, TRIAGE: off }, { now: PASS_AT }), { triage: { ran: false, skipped: "off" } });
    assert.deepEqual(await intakeStages({ ...env, TRIAGE: off }, { now: SWEEP_AT }), { triage: { ran: false, skipped: "off" } });
  }
  assert.deepEqual(seen, [], "TRIAGE=off: no statement");
  for (const on of ["", "on", "0", "false"]) {
    const e = freshEnv({ TRIAGE: on });
    addRows(e, 5);
    const r = await intakeStages(e, { now: PASS_AT });
    assert.deepEqual([r.triage.ran, r.triage.coverage.written, triageRows(e, "coverage").length], [true, 5, 5], JSON.stringify(on));
  }
});

// --- GT-4: the sweep ---------------------------------------------------------------------------------
test("GT-4: the daily sweep scores a row skipped after the pass went by, coverage and aux; a second sweep writes 0", async () => {
  const env = freshEnv();
  const cov = addRows(env, 10, { state: "pending" });
  const aux = addRows(env, 6, { table: "aux_items", state: "pending" });
  const first = await intakeStages(env, { now: PASS_AT });
  assert.deepEqual([first.triage.coverage.scanned, first.triage.aux.scanned], [0, 0]);
  assert.equal(metaOf(env, "triage_hw:coverage"), String(cov.at(-1)), "the mark passed the pending rows");
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'grading_failed' WHERE id IN (?, ?)").run(cov[2], cov[4]);
  env.DB.db.prepare("UPDATE aux_items SET state = 'skipped', skip_reason = 'muted_source' WHERE id = ?").run(aux[3]);
  const again = await intakeStages(env, { now: PASS_AT + HOUR });
  assert.deepEqual([again.triage.coverage.scanned, again.triage.aux.scanned], [0, 0], "the pass does not look back");
  const sweep = await intakeStages(env, { now: SWEEP_AT + DAY });
  assert.deepEqual([sweep.triage.coverage.written, sweep.triage.aux.written], [2, 1]);
  assert.deepEqual(triageRows(env, "coverage").map((r) => [r.item_id, r.skip_reason]), [[cov[2], "grading_failed"], [cov[4], "grading_failed"]]);
  assert.deepEqual(triageRows(env, "aux").map((r) => [r.item_id, r.skip_reason]), [[aux[3], "muted_source"]]);
  const twice = await intakeStages(env, { now: SWEEP_AT + 2 * DAY });
  assert.deepEqual([twice.triage.coverage.written, twice.triage.aux.written, twice.triage.coverage.scanned], [0, 0, 0]);
});

test("GT-4: the sweep and the backfill rescore every row scored under another version once, coverage and aux; a second run writes 0", async () => {
  const env = freshEnv();
  const cov = addRows(env, 30);
  const aux = addRows(env, 12, { table: "aux_items" });
  const other = T.triageCatalog({ covered: SYN_COVERED, match: SYN_MATCH, core: "## 6. Score floors\n\n| `sprocket_delivery` | a floor | 70 |\n" });
  assert.notEqual(other.version, SYN.version);
  const versions = (p) => [...new Set(triageRows(env, p).map((r) => r.version))];
  for (const [p, ids] of [["coverage", cov], ["aux", aux]]) {
    assert.equal((await T.triageSweep(env.DB, p, { cat: SYN })).written, ids.length, p);
    assert.deepEqual(versions(p), [SYN.version], p);
    // The sweep, at a new version: each row once, then nothing.
    const s = await T.triageSweep(env.DB, p, { cat: other });
    assert.deepEqual([s.scanned, s.written, s.done], [ids.length, ids.length, true], p);
    assert.deepEqual([triageRows(env, p).map((r) => r.item_id), versions(p)], [ids, [other.version]], p);
    assert.deepEqual([(await T.triageSweep(env.DB, p, { cat: other })).written, (await T.triageUnscoredPage(env.DB, p, { cat: other })).scanned], [0, 0], p);
  }
  // The backfill (the bundled catalog's version) rescores rows of another version, then writes 0.
  for (const [p, ids] of [["coverage", cov], ["aux", aux]]) {
    const r = await backfill(env, { pipeline: p, dry_run: false });
    assert.deepEqual([r.status, r.json.scanned, r.json.written, r.json.done], [200, ids.length, ids.length, true], p);
    assert.deepEqual(versions(p), [T.triageVersion()], p);
    assert.deepEqual([(await backfill(env, { pipeline: p, dry_run: false })).json.written], [0], p);
  }
});

// --- GT-5: the backfill ------------------------------------------------------------------------------
// A title that hits all 12 codes under the bundled catalog (its words picked at run time), and a
// 40-character skip reason: the widest entry.
function worstTitle() {
  const cat = T.defaultCatalog();
  const plain = (t) => t.length >= 4 && /^[A-Za-z][A-Za-z ]+$/.test(t);
  const term = Object.values(R.MATCH).flatMap((m) => m.terms || []).find(plain);
  const account = Object.values(R.MATCH).flatMap((m) => m.accounts || []).find(plain);
  return `[${TK}] 8-K ${term} ${account} investor day presentation ${cat.floorWords[0]} $5 million up 10%`;
}
const WIDE_REASON = `syn_${"x".repeat(36)}`;
const backfill = (env, body) => send(env, "POST", "/v1/admin/ledger", { action: "triage_backfill", ...body }, "admin").then((r) => ({ status: r.status, json: JSON.parse(r.text) }));

test("GT-5: triage_backfill: 5,200 rows in 11 pages; dry writes nothing; a second run writes 0; real runs are audited; every bound JSON is at most 60,000 bytes with worst-case rows", async () => {
  const env = freshEnv();
  const ids = addRows(env, 5_200, { source: OWN, url: SEC_URL, title: worstTitle(), reason: WIDE_REASON });
  addRows(env, 40, { state: "pending" });
  const worst = T.triageScore({ source_key: OWN, url: SEC_URL, title: worstTitle(), published: iso(NOW - 2 * DAY), nm_first_seen: iso(NOW - DAY) }, "coverage");
  assert.equal(worst.hits.length, 12, worst.hits.join(","));
  const sizes = [];
  env.DB = spyDb(env.DB, { onBind: (sql, a) => { if (sql.startsWith("INSERT INTO skip_triage")) sizes.push(bytes(a[4])); } });
  const audits = () => env.DB.rows("SELECT COUNT(*) AS n FROM audit_log WHERE target_id = 'ledger-triage_backfill'")[0].n;

  const dry = await backfill(env, { pipeline: "coverage" });
  assert.equal(dry.status, 200, JSON.stringify(dry.json));
  assert.deepEqual([dry.json.action, dry.json.dry_run, dry.json.scanned, dry.json.scored, dry.json.written, dry.json.done],
    ["triage_backfill", true, 500, 500, 0, false]);
  assert.deepEqual([triageRows(env, "coverage").length, sizes.length, audits()], [0, 0, 0], "dry: nothing written, not audited");

  let after = 0, pages = 0, written = 0, done = false;
  while (!done) {
    const r = await backfill(env, { pipeline: "coverage", after, dry_run: false });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.version, T.triageVersion());
    pages += 1; written += r.json.written; after = r.json.next_after; done = r.json.done;
  }
  assert.deepEqual([pages, written, after], [11, 5_200, ids.at(-1)]);
  assert.equal(audits(), 11, "each real page audited");
  assert.ok(sizes.length > 11 && sizes.every((n) => n <= T.TRIAGE_JSON_MAX), `statements ${sizes.length}, largest ${Math.max(...sizes)}`);
  const stored = triageRows(env, "coverage");
  assert.equal(stored.length, 5_200);
  assert.ok(stored.every((r) => r.score === 100 && JSON.parse(r.hits).length === 12 && r.skip_reason === WIDE_REASON));

  const second = await backfill(env, { pipeline: "coverage", dry_run: false });
  assert.deepEqual([second.json.scanned, second.json.written, second.json.done], [0, 0, true]);
  // Aux, and the refusals.
  addRows(env, 30, { table: "aux_items" });
  assert.equal((await backfill(env, { pipeline: "aux", dry_run: false })).json.written, 30);
  for (const bad of [{ pipeline: "both" }, { pipeline: "coverage", limit: 0 }, { pipeline: "coverage", limit: 501 }, { pipeline: "coverage", after: -1 },
    { pipeline: "coverage", after: "x" }]) {
    assert.equal((await backfill(env, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await backfill(env, { pipeline: "coverage", limit: 7 })).json.scanned, 0);
});

// --- GT-6: the ranked route ----------------------------------------------------------------------------
// The record's set with every skipped row scored (the sweep at 00:42 UTC).
const sweepAll = (env) => intakeStages(env, { now: SWEEP_AT });
const appGet = (env, path, role = "app") => send(env, "GET", path, undefined, role).then((r) => ({ status: r.status, json: JSON.parse(r.text), text: r.text }));
const LEFT_KEYS = { coverage: ["blocked", "copy_of", "first_seen", "gradeable", "id", "kind", "skip_reason", "source_key", "ticker", "title", "url"],
  aux: ["blocked", "copy_of", "entity", "first_seen", "gradeable", "id", "kind", "skip_reason", "source_key", "title", "url"] };

test("GT-6: without sort=triage, Left out answers the record byte for byte with every skipped row scored; an unknown sort is ignored", async () => {
  const { leftOut } = await setRun({}, sweepAll);
  assert.deepEqual(leftOut, want().leftOut);
});

test("GT-6: sort=triage ranks every skipped row by score with no date limit and every reason; Left out's own fields, blocked and gradeable; counts, unscored, version", async () => {
  await fixedClock(async () => {
    const { env, ids } = buildSet();
    await sweepAll(env);
    const r = await appGet(env, "/v1/left-out?kind=coverage&sort=triage&limit=200");
    assert.equal(r.status, 200, r.text);
    const b = r.json;
    assert.deepEqual([b.kind, b.sort, b.reason, b.days, b.version, b.unscored, b.next], ["coverage", "triage", null, null, T.triageVersion(), 0, null]);
    const skipped = ["c-stale", "c-rival", "c-seed", "c-burst", "c-old", "c-muted", "c-copy", "c-own", "c-twin"].map((k) => ids[k]);
    assert.deepEqual(b.items.map((i) => i.id).sort((x, y) => x - y), [...skipped].sort((x, y) => x - y), "every skipped row: 200 days old, archive seed, undated burst");
    const order = b.items.map((i) => [i.triage.score, i.id]);
    assert.deepEqual(order, [...order].sort((x, y) => y[0] - x[0] || y[1] - x[1]), "score, then id, highest first");
    assert.deepEqual(b.counts, { stale_on_arrival: 4, archive_seed: 1, muted_source: 1, rival_no_key_account: 1, story_dup: 1, undated_burst: 1 });
    for (const it of b.items) {
      assert.deepEqual(Object.keys(it).sort(), [...LEFT_KEYS.coverage, "triage"].sort());
      assert.deepEqual(Object.keys(it.triage), ["score", "hits"]);
      const stored = triageRows(env, "coverage").find((x) => x.item_id === it.id);
      assert.deepEqual([it.triage.score, it.triage.hits], [stored.score, JSON.parse(stored.hits)]);
    }
    // The same fields as Left out's own answer for every row both show.
    const plain = (await appGet(env, "/v1/left-out?kind=coverage&days=90&limit=200")).json.items;
    for (const p of plain) {
      const it = b.items.find((x) => x.id === p.id);
      if (!it) { assert.ok(["archive_seed", "undated_burst"].includes(p.skip_reason)); continue; }
      const { triage, ...rest } = it;
      assert.deepEqual(rest, p, `item ${p.id}`);
    }
    const byId = Object.fromEntries(b.items.map((i) => [i.id, i]));
    assert.deepEqual([byId[ids["c-muted"]].gradeable, byId[ids["c-twin"]].gradeable, byId[ids["c-old"]].gradeable], [false, false, true]);
    assert.match(byId[ids["c-twin"]].blocked, /^already on the Auxiliary page \(aux item \d+, pending\)/);
    assert.equal(byId[ids["c-copy"]].copy_of, ids["c-canonical"]);
    for (const code of ["own", "tag", "form", "money", "pct"]) assert.ok(byId[ids["c-own"]].triage.hits.includes(code), code);
    // Aux, with its own fields.
    const a = (await appGet(env, "/v1/left-out?kind=aux&sort=triage")).json;
    assert.deepEqual(a.items.map((i) => i.id).sort((x, y) => x - y), ["a-stale", "a-seed", "a-oncov", "a-old", "a-muted"].map((k) => ids[k]).sort((x, y) => x - y));
    for (const it of a.items) assert.deepEqual(Object.keys(it).sort(), [...LEFT_KEYS.aux, "triage"].sort());
    assert.ok(a.items.find((i) => i.id === ids["a-oncov"]).triage.hits.includes("subj"));
  });
});

test("GT-6: keyset pages, min, reason, the refusals and the roles", async () => {
  await fixedClock(async () => {
    const { env, ids } = buildSet();
    await sweepAll(env);
    const all = (await appGet(env, "/v1/left-out?kind=coverage&sort=triage")).json.items.map((i) => i.id);
    const walked = [];
    let next = null, pages = 0;
    do {
      const r = (await appGet(env, `/v1/left-out?kind=coverage&sort=triage&limit=2${next ? `&after=${next}` : ""}`)).json;
      walked.push(...r.items.map((i) => i.id));
      next = r.next;
      pages += 1;
      if (next) assert.match(next, /^\d{1,3}:\d+$/);
    } while (next && pages < 20);
    assert.deepEqual(walked, all, "the pages join into the whole list, once each");
    const scores = (await appGet(env, "/v1/left-out?kind=coverage&sort=triage")).json.items.map((i) => i.triage.score);
    const min = scores[Math.floor(scores.length / 2)];
    const m = (await appGet(env, `/v1/left-out?kind=coverage&sort=triage&min=${min}`)).json.items;
    assert.ok(m.length > 0 && m.every((i) => i.triage.score >= min) && m.length === scores.filter((s) => s >= min).length);
    const seed = (await appGet(env, "/v1/left-out?kind=coverage&sort=triage&reason=archive_seed")).json;
    assert.deepEqual([seed.reason, seed.items.map((i) => i.id), seed.unscored], ["archive_seed", [ids["c-seed"]], 0]);
    // A row skipped after the sweep has no score: counted as unscored, not listed.
    env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'grading_failed' WHERE id = ?").run(ids["c-pending"]);
    const later = (await appGet(env, "/v1/left-out?kind=coverage&sort=triage")).json;
    assert.deepEqual([later.unscored, later.items.some((i) => i.id === ids["c-pending"]), later.counts.grading_failed], [1, false, 1]);
    // A row no longer skipped leaves the list (its score stays stored).
    env.DB.db.prepare("UPDATE items SET state = 'pending', skip_reason = NULL WHERE id = ?").run(ids["c-stale"]);
    assert.ok(!(await appGet(env, "/v1/left-out?kind=coverage&sort=triage")).json.items.some((i) => i.id === ids["c-stale"]));
    for (const bad of ["kind=nope", "reason=DROP%20TABLE", "after=abc", "after=5", "after=1000:1"]) {
      assert.equal((await appGet(env, `/v1/left-out?sort=triage&${bad}`)).status, 400, bad);
    }
    const now = (await appGet(env, "/v1/left-out?kind=coverage&sort=triage")).json.items.length;
    assert.equal((await appGet(env, "/v1/left-out?kind=coverage&sort=triage&limit=0")).json.items.length, now, "limit 0 reads as the default (50)");
    assert.equal((await appGet(env, "/v1/left-out?sort=triage", "grader")).status, 403);
    assert.equal((await appGet(env, "/v1/left-out?sort=triage", "admin")).status, 200);
  });
});

test("GT-6: the ranked read walks skip_triage_rank and probes items by primary key", async () => {
  const { env } = buildSet();
  const seen = [];
  env.DB = spyDb(env.DB, { onBind: (sql, a) => { if (/FROM skip_triage s JOIN/.test(sql)) seen.push([sql, a]); } });
  await appGet(env, "/v1/left-out?kind=coverage&sort=triage&reason=stale_on_arrival&min=5&after=50:9");
  await appGet(env, "/v1/left-out?kind=aux&sort=triage");
  assert.equal(seen.length, 2);
  for (const [sql, a] of seen) {
    const d = plan(env.DB.db, sql, ...a);
    assert.match(d[0], /^SEARCH s USING (?:COVERING )?INDEX skip_triage_rank \(universe_id=\? AND pipeline=\?/, d.join("; "));
    assert.ok(d.includes("SEARCH i USING INTEGER PRIMARY KEY (rowid=?)") && !d.some((x) => /TEMP B-TREE|^SCAN (?:s|i|items|aux_items|skip_triage)\b/.test(x)), d.join("; "));
  }
});

// --- GT-7: fail-open -----------------------------------------------------------------------------------
test("GT-7: the table missing: the stage warns once and returns, the ranked route answers available false, Left out and the grader routes answer the record", async () => {
  const drop = (env) => env.DB.exec("DROP TABLE skip_triage");
  const { out, warns } = await warnsOf(() => fixedClock(async () => {
    const { env } = buildSet();
    drop(env);
    const stages = [await intakeStages(env, { now: PASS_AT }), await intakeStages(env, { now: PASS_AT + HOUR }), await intakeStages(env, { now: SWEEP_AT })];
    const ranked = await appGet(env, "/v1/left-out?kind=coverage&sort=triage");
    return { stages, ranked };
  }));
  assert.deepEqual(out.stages[0].triage, { ran: true, coverage: { error: 1 }, aux: { error: 1 } });
  assert.deepEqual(warns.filter((w) => w.startsWith("triage")), ["triage: pass unavailable", "triage: sweep unavailable"], "once per stage");
  assert.deepEqual([out.ranked.status, out.ranked.json], [200, { available: false, items: [] }]);
  const { leftOut, routes } = await setRun({}, async (env) => { drop(env); await warnsOf(() => intakeStages(env, { now: PASS_AT })); });
  assert.deepEqual(leftOut, want().leftOut);
  assert.deepEqual(routes, want().routes);
});

test("GT-7: a write that throws: the stage warns, never throws, and writes no mark; the next pass scores the rows", async () => {
  const env = freshEnv();
  addRows(env, 12);
  const db = env.DB;
  env.DB = spyDb(db, { onBatch: (stmts) => (stmts.some((s) => /skip_triage/.test(s.sql)) ? Promise.reject(new Error("synthetic write failure")) : undefined) });
  const { out, warns } = await warnsOf(() => intakeStages(env, { now: PASS_AT }));
  assert.deepEqual(out.triage.coverage, { error: 1 });
  assert.equal(warns.filter((w) => w.startsWith("triage")).length, 1);
  assert.equal(metaOf(env, "triage_hw:coverage"), null, "no mark past rows not written");
  env.DB = db;
  assert.equal((await intakeStages(env, { now: PASS_AT + HOUR })).triage.coverage.written, 12);
});

test("GT-7: the cron with the table missing: no throw, no console.error, the same log lines; the stage never logs", async () => {
  const runs = {};
  for (const [name, drop] of [["with", false], ["without", true]]) {
    for (const t of [PASS_AT, SWEEP_AT]) {
      const env = freshEnv();
      addRows(env, 8);
      if (drop) env.DB.exec("DROP TABLE skip_triage");
      runs[`${name} ${iso(t)}`] = { ...(await cron(env, t)), scored: drop ? null : triageRows(env, "coverage").length };
    }
  }
  for (const [k, r] of Object.entries(runs)) {
    assert.equal(r.threw, null, k);
    assert.deepEqual(r.errors, [], k);
    assert.ok(!r.labels.some((l) => /triage|intake/i.test(String(l))), k);
  }
  assert.deepEqual(runs[`with ${iso(PASS_AT)}`].labels, runs[`without ${iso(PASS_AT)}`].labels);
  assert.deepEqual(runs[`with ${iso(SWEEP_AT)}`].labels, runs[`without ${iso(SWEEP_AT)}`].labels);
  assert.deepEqual([runs[`with ${iso(PASS_AT)}`].scored, runs[`with ${iso(SWEEP_AT)}`].scored], [8, 8]);
  assert.ok(runs[`without ${iso(PASS_AT)}`].warns.some((w) => w.startsWith("triage")));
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

// --- GT-8: the grader routes -----------------------------------------------------------------------------
test("GT-8: with TRIAGE unset, on or off, after the pass and the sweep ran, Left out and every grader route equal the record", async () => {
  const w = want();
  for (const extra of [{}, { TRIAGE: "on" }, { TRIAGE: "off" }]) {
    const { leftOut, routes, env } = await setRun(extra, async (e) => { await intakeStages(e, { now: PASS_AT }); await intakeStages(e, { now: SWEEP_AT }); });
    assert.deepEqual(leftOut, w.leftOut, JSON.stringify(extra));
    assert.deepEqual(routes, w.routes, JSON.stringify(extra));
    const n = env.DB.rows("SELECT COUNT(*) AS n FROM skip_triage")[0].n;
    assert.equal(n, extra.TRIAGE === "off" ? 0 : 14, JSON.stringify(extra));
  }
});

// --- GT-9: the tile -----------------------------------------------------------------------------------
test("GT-9: the triage tile: ok on a clean system; warn while skipped rows over 2 hours old have no current score; ok after the sweep; bands per pipeline", async () => {
  const clean = await C.runChecks(freshEnv(), { now: NOW, day: "2026-11-23" });
  const t0 = clean.rows.find((r) => r.check_id === "triage");
  assert.deepEqual([t0.status, t0.value, t0.expect], ["ok", 0, 0]);
  assert.equal(C.CHECKS.indexOf("triage"), C.CHECKS.indexOf("intake") + 1, "the triage tile runs right after the intake tile");
  await fixedClock(async () => {
    const { env, ids } = buildSet();
    const before = (await C.runChecks(env, { now: NOW, day: "2026-11-23" })).rows.find((r) => r.check_id === "triage");
    assert.deepEqual([before.status, before.value, before.detail.coverage.skipped, before.detail.coverage.waiting, before.detail.aux.waiting], ["warn", 14, 9, 9, 5]);
    await sweepAll(env);
    // A row skipped within the last 2 hours is not yet late.
    env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'grading_failed', ingested_at = ? WHERE id = ?").run(iso(NOW - HOUR), ids["c-pending"]);
    const after = (await C.runChecks(env, { now: NOW, day: "2026-11-23" })).rows.find((r) => r.check_id === "triage");
    assert.deepEqual([after.status, after.value, after.expect], ["ok", 0, 0]);
    const d = after.detail;
    assert.deepEqual([d.version, d.coverage.skipped, d.coverage.scored, d.coverage.waiting, d.aux.skipped, d.aux.scored], [T.triageVersion(), 10, 9, 0, 5, 5]);
    for (const p of ["coverage", "aux"]) assert.equal(Object.values(d[p].bands).reduce((a, b) => a + b, 0), d[p].scored, p);
    // The app sees the tile as counts and a fixed label.
    await C.runChecks(env, { now: NOW, day: "2026-11-23", dry: false });
    const app = JSON.parse((await send(env, "GET", "/v1/ledger", undefined, "app")).text).tiles.find((x) => x.id === "triage");
    assert.deepEqual(app, { id: "triage", label: "Every skipped row has a triage score", status: "ok", value: 0, expect: 0 });
    // A score of another version is not a current score: the row waits again and is not counted scored.
    env.DB.db.prepare("UPDATE skip_triage SET version = 't1-00000000' WHERE pipeline = 'coverage' AND item_id = ?").run(ids["c-stale"]);
    const stale = (await C.runChecks(env, { now: NOW, day: "2026-11-23" })).rows.find((r) => r.check_id === "triage");
    assert.deepEqual([stale.status, stale.value, stale.detail.coverage.skipped, stale.detail.coverage.scored, stale.detail.coverage.waiting, stale.detail.aux.waiting],
      ["warn", 1, 10, 8, 1, 0]);
  });
});
