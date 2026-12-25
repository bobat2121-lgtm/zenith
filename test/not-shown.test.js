// "Not shown here" counts on the Company page and Search (NOT_SHOWN, default on).
//   NS-0: BASE below holds, for one synthetic fixture, the status and SHA-256 of /v1/company,
//         /p/c/TST, /v1/search and /p/search (best, newest, ticker scope, aux and more), with the
//         SHA-256 of the SQL texts each prepared, and of the grader routes. It was recorded on the
//         commit before the counts existed (NS_RECORD=1 prints a fresh record); later commits only
//         compare.
//   NS-1: NOT_SHOWN=off: every view and grader route answers the recorded bytes and prepares the
//         recorded SQL (no extra statement); the grader routes are the same under every value.
//   NS-2: on: each JSON answer deep-equals off minus not_shown (Search: its cost counts the extra
//         statements); each page equals off minus the one "Not shown here" line.
//   NS-3: Company causes and the archive link; the count cap; the line follows the quiet line.
//   NS-4: Search causes (literals and the fragment over 60 mutes), every match shown or counted,
//         links per scope and pipeline; the line follows the matches count.
//   NS-5: fail-open: a failed count gives not_shown null, "count unavailable", the rest equal.
//   NS-6: D1 limits: a 60-character term with 60 muted keys, the widest bind list, the JSON list.
//   NS-7: query plans: Company on idx_items_ticker and idx_grades_ticker_graded; Search on the
//         index its own statement uses.
//   NS-8: imports: not-shown.js stays inside the portal import rule; company.js reaches no page code.
//   NS-9: Company: a row in no section that the calendar shows as a notice is not counted.
//   NS-10: Company: aux and also-graded rows a mute drops are counted (a twin of the name's own row once).
//   NS-11: Search, newest paging: every page counts the same window for every pipeline searched, and
//          a twin copy is counted on the one page whose cursor moves past it.
//   NS-12: Search: the count cap against the database (and the cap note's row number), and a term
//          that matches a hidden row only through its ticker.
// The Worker runs from a temp copy of worker/src whose bundle is synthetic: covered.json names TST
// and TS2 only, aux-sources.json two synthetic sources, and the relations and calendar bundles are
// empty, so a sync of the real bundle never changes these digests. Synthetic rows only (example.com,
// syn_* sources and run ids). Fixed clock (mock.timers, Date only) and a fixed crypto.randomUUID.
// Every request passes a ctx whose waitUntil promises are awaited. Portal pages hash their <main>.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zenithDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie, spyDb } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const SYN_COVERED = {
  generated_from: "synthetic",
  tickers: ["TST", "TS2"],
  sources: { syn_tst_news: "TST", edgar_tst: "TST", syn_muted_news: "TST", syn_ts2_news: "TS2" },
  counterparty: { syn_rival_wire: { role: "rival", affects: "TST" }, syn_buyer_wire: { role: "customer", affects: "TST" } },
  records: [],
  channels: { syn_tst_news: "direct" },
  media_accounts: {},
};
const SYN_AUX = {
  generated_from: "synthetic",
  sources: {
    syn_aux_wire: { entity: "synthwing", name: "Synthwing", status: "private", lane: "aux" },
    syn_aux_muted: { entity: "synthwing", name: "Synthwing muted feed", status: "private", lane: "aux" },
  },
  exclude: {},
  register_groups: {},
};

// worker/src copied to a temp dir; covered.json and aux-sources.json point at the synthetic maps.
async function loadSynthetic() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-notshown-"));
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
  return { imp, worker: (await imp("index.js")).default, R: await imp("rubric.generated.js") };
}
const { imp, worker, R } = await loadSynthetic();

// A fixed "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => {
  let out = s.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) out = out.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return out;
};

async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, body, role = "grader", headers = {}) {
  const init = { method, headers: { ...(role ? { authorization: `Bearer ${BEARER[role]}` } : {}), "content-type": "application/json", ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_tst_news", title: `Synthetic coverage item ${n}`, seen: ago(3 * HOUR), state: "pending", skip_reason: null,
    role: null, excerpt: null, nm_rowid: 500 + n, ...over };
  const published = "published" in over ? over.published : new Date(Date.parse(it.seen) - HOUR).toISOString();
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0, ?, NULL, ?, ?)`)
    .run(it.nm_rowid, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, it.title, published, it.seen, it.seen, it.state, it.skip_reason,
      it.role, it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function covGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_prev", at: ago(2 * HOUR), dup_of: null, why: "Synthetic why text", ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, ?, '["reason:material"]', 0.75, 1, ?, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.why, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_aux_wire", entity_key: "synthwing", entity_name: "Synthwing", title: `Synthetic aux item ${n}`, seen: ago(3 * HOUR),
    state: "pending", nm_rowid: 900 + n, ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, NULL, NULL)`)
    .run(it.nm_rowid, it.source_key, it.entity_key, it.entity_name, `https://example.com/syn/aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen,
      it.state).lastInsertRowid);
  return id;
}
function auxGrade(env, itemId, score, band, dupOf = null) {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux_prev', 'Synthwing', NULL, ?, ?, 'Synthetic aux why', '[]', '["reason:material"]', 0.7, 1, ?, ?)`)
    .run(itemId, score, band, dupOf, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const mute = (env, key) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, 'mute', ?)").run(key, ago(DAY));
const label = (env, itemId, value, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, 'TST', ?, 'Synthetic label note', ?)").run(itemId, value, gradeId, at);

// The Company page's and Search's rows: every section, rows each view leaves out today, and rows
// each "not shown" cause counts (muted graded and ungraded, muted_source and bad_url skips, a row in
// no section, superseded and retracted grades; duplicates, muted, uncovered and twin copies).
function seedViews(env) {
  const c = {}, a = {};
  mute(env, "syn_muted_news");
  mute(env, "syn_aux_muted");
  const one = (k, over, grade) => { c[k] = cov(env, over); if (grade) c[`g_${k}`] = covGrade(env, c[k], grade); return c[k]; };
  one("lead", { title: "Widget order for the synthetic fleet", seen: ago(5 * HOUR) }, { score: 92 });
  one("digest", { title: "Widget plant expansion", seen: ago(6 * HOUR) }, { score: 75 });
  one("rej", { title: "Widget webinar invitation", seen: ago(7 * HOUR) }, { score: 20 });
  one("pending", { title: "Widget pending note", seen: ago(2 * HOUR) });
  one("held", { title: "Widget held note", seen: ago(8 * HOUR), held: true });
  one("skip", { title: "Stale synthetic note", seen: ago(9 * HOUR), state: "skipped", skip_reason: "stale_on_arrival" });
  one("form4", { source_key: "edgar_tst", title: "TST: Form 4 filed 2026-03-17", seen: ago(10 * HOUR) }, { score: 55 });
  one("k8", { source_key: "edgar_tst", title: "TST: 8-K filed 2026-03-16", seen: ago(DAY) }, { score: 71 });
  one("rival", { source_key: "syn_rival_wire", role: "rival", title: "Rival widget launch", seen: ago(2 * DAY) }, { score: 60 });
  one("buyer", { source_key: "syn_buyer_wire", role: "customer", title: "Buyer widget program", seen: ago(3 * DAY) }, { score: 66 });
  one("dup", { title: "Widget plant expansion again", seen: ago(4 * HOUR) }, { score: null, dup_of: String(c.digest) });
  one("mutedG", { source_key: "syn_muted_news", title: "Widget muted story", seen: ago(5 * DAY) }, { score: 80 });
  one("mutedU", { source_key: "syn_muted_news", title: "Widget muted waiting", seen: ago(5 * DAY) });
  one("introMute", { title: "Widget intake muted", seen: ago(6 * DAY), state: "skipped", skip_reason: "muted_source" });
  one("introBad", { title: "Widget intake bad link", seen: ago(6 * DAY), state: "skipped", skip_reason: "bad_url" });
  one("loose", { source_key: "syn_loose_feed", title: "Widget loose story", seen: ago(7 * DAY) }, { score: 50 });
  one("regraded", { title: "Widget regraded story", seen: ago(8 * DAY) }, { score: 64, run_id: "syn_run_a", at: ago(8 * DAY) });
  c.g_regraded2 = covGrade(env, c.regraded, { score: 70, run_id: "syn_run_b", at: ago(7 * DAY) });
  one("other", { ticker: "TS2", source_key: "syn_ts2_news", title: "Widget other name story", seen: ago(9 * DAY) }, { score: 58, run_id: "syn_run_w", at: ago(9 * DAY) });
  c.g_otherOld = covGrade(env, c.other, { ticker: "TST", score: 77, run_id: "syn_run_w", at: ago(9 * DAY) });
  c.g_otherNew = covGrade(env, c.other, { score: 61, run_id: "syn_run_x", at: ago(8 * DAY) });
  one("also", { ticker: "TS2", source_key: "syn_ts2_news", title: "Widget also graded story", seen: ago(10 * DAY) }, { score: 62, run_id: "syn_run_y", at: ago(10 * DAY) });
  c.g_alsoX = covGrade(env, c.also, { ticker: "TST", score: 73, run_id: "syn_run_y", at: ago(10 * DAY) });
  one("outside", { ticker: "SYNQX", source_key: "syn_gone_news", title: "Widget uncovered story", seen: ago(11 * DAY) }, { score: 70 });
  one("twin", { title: "Widget twin story", seen: ago(12 * DAY), nm_rowid: 7001 }, { score: 45 });
  one("old", { title: "Widget old story", seen: ago(40 * DAY) }, { score: 71, at: ago(40 * DAY) });
  for (let k = 0; k < 4; k++) one(`more${k}`, { title: `Widget extra story ${k}`, seen: ago((13 + k) * DAY) }, { score: 41 + k });
  label(env, c.lead, "high", c.g_lead, ago(MIN));
  const ax = (k, over, score, band, dupOf = null) => { a[k] = aux(env, over); if (band) a[`g_${k}`] = auxGrade(env, a[k], score, band, dupOf); return a[k]; };
  ax("news", { title: "Widget aux news", seen: ago(5 * HOUR) }, 70, "digest");
  ax("dup", { title: "Widget aux news repeat", seen: ago(4 * HOUR) }, null, "duplicate", a.news);
  ax("muted", { source_key: "syn_aux_muted", title: "Widget aux muted", seen: ago(3 * HOUR) }, 66, "borderline");
  ax("twin", { title: "Widget twin story", seen: ago(12 * DAY), nm_rowid: 7001 }, 30, "reject");
  ax("wait", { title: "Widget aux waiting", seen: ago(HOUR) });
  return { c, a };
}

const COMPANY = ["/v1/company?ticker=TST", "/v1/company?ticker=TST&days=7", "/v1/company?ticker=TST&section=own", "/v1/company?ticker=TS2"];
const COMPANY_PAGES = ["/p/c/TST", "/p/c/TST?days=7", "/p/c/TST?section=own", "/p/c/TS2"];
const SEARCHES = ["q=widget", "q=widget&sort=newest", "q=widget&sort=newest&limit=3", "q=widget&ticker=TST", "q=widget&pipeline=aux",
  "q=widget&pipeline=coverage&status=graded", "q=widget&source=syn_tst_news", "q=widget&entity=synthwing", "q=widget&range=90d",
  "q=%22widget%20plant%22", "q=nomatchword"];
const viewPaths = () => [
  ...COMPANY.map((p) => [p, "app"]), ...COMPANY_PAGES.map((p) => [p, null]),
  ...SEARCHES.map((q) => [`/v1/search?${q}`, "admin"]), ...SEARCHES.map((q) => [`/p/search?${q}`, null]),
];

const mainOf = (text) => /<main>.*<\/main>/s.exec(text)?.[0] ?? text;
const freshEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, LABEL_REMOVE: "off", ...extra }); // LABEL_REMOVE=off: the base's label reads (label removal: test/label-remove.test.js)

async function viewDigests(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const env = freshEnv(extra);
    seedViews(env);
    const cookie = await sessionCookie(env, NOW);
    const out = {};
    for (const [path, role] of viewPaths()) {
      const spy = spyDb(env.DB);
      const e = { ...env, DB: spy };
      const portal = path.startsWith("/p/");
      const r = portal ? await send(e, "GET", path, undefined, null, { cookie, "sec-fetch-site": "same-origin" }) : await send(e, "GET", path, undefined, role);
      assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
      out[path] = { body: `${r.status} ${sha(normalize(portal ? mainOf(r.text) : `${r.ct}\n${r.cc}\n${r.text}`))}`, sql: sha(spy.seen.join("\n;\n")) };
    }
    return out;
  });
}

// --- Grader routes -------------------------------------------------------------------------------
// Reads over the same rows (labels, recent, stats, the aux twins, the replay claim with no replay
// armed), then claim and submit in both pipelines and the headline claim. The four rubric routes
// carry the bundled rubric text, so they are compared across switch values, never stored.
const RUBRIC_ROUTES = ["/v1/rubric", "/v1/rubric/TST", "/v1/rubric/peers", "/v1/rubric/aux"];
async function graderAnswers(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const out = {};
    const env = freshEnv(extra);
    seedViews(env);
    for (const p of ["/v1/labels", "/v1/recent", "/v1/recent?ticker=TST", "/v1/recent?ticker=TST&days=1&limit=2", "/v1/aux/recent", "/v1/aux/labels", "/v1/stats",
      ...RUBRIC_ROUTES]) out[`GET ${p}`] = await send(env, "GET", p);
    out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_idle_none" });
    const w = freshEnv(extra);
    const ids = [cov(w, { seen: ago(3 * HOUR) }), cov(w, { seen: ago(2 * HOUR) }), cov(w, { seen: ago(HOUR) })];
    const auxIds = [aux(w, { seen: ago(3 * HOUR) }), aux(w, { seen: ago(2 * HOUR) })];
    const claim = await send(w, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_ns", model: "syn-model" });
    out["POST /v1/queue/claim"] = claim;
    const grade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
    out["POST /v1/grades"] = await send(w, "POST", "/v1/grades", { claim_id: JSON.parse(claim.text).claim_id, run_id: "syn_run_ns", model: "syn-model",
      grades: [grade(ids[0], { headline: "Synthetic headline for the first card", tag: "News" }), grade(ids[1], { score: 22, flags: ["reason:noise"] }),
        grade(ids[2], { score: null, flags: ["reason:duplicate"], dup_of: String(ids[1]) })] });
    const auxClaim = await send(w, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_ns_aux", model: "syn-model" });
    out["POST /v1/aux/claim"] = auxClaim;
    const auxGradeOf = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract", why: "Synthetic aux reason",
      reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
    out["POST /v1/aux/grades"] = await send(w, "POST", "/v1/aux/grades", { claim_id: JSON.parse(auxClaim.text).claim_id, run_id: "syn_run_ns_aux",
      model: "syn-model", grades: [auxGradeOf(auxIds[0]), auxGradeOf(auxIds[1], { score: 28, band: "reject", flags: ["reason:noise"] })] });
    out["POST /v1/headlines/claim"] = await send(w, "POST", "/v1/headlines/claim", { limit: 10 });
    return out;
  });
}
const digestOf = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
const graderDigests = (answers) => Object.fromEntries(Object.entries(answers).filter(([k]) => !RUBRIC_ROUTES.some((p) => k === `GET ${p}`))
  .map(([k, r]) => [k, digestOf(r)]));

// --- The record ----------------------------------------------------------------------------------
const BASE = {
 views: {
  "/v1/company?ticker=TST": { body: "200 e64eaac272e8fe30e91f47a4c435999bd08c5a6ed5f70c524ff9824a0d2adca9", sql: "2101d8449cb5cecc2f84e80628f3de20b81dbd1dae3216864979036eb01794dd" },
  "/v1/company?ticker=TST&days=7": { body: "200 9a3bacc30369dc5c5e4fe59f1e500e9fc15ddcfb85da7ee7fbefd3d529f202ee", sql: "2101d8449cb5cecc2f84e80628f3de20b81dbd1dae3216864979036eb01794dd" },
  "/v1/company?ticker=TST&section=own": { body: "200 44bf06cfa72a402457e6383ac666cd11a4a712b669f78e02d4363d624d8d63ff", sql: "2101d8449cb5cecc2f84e80628f3de20b81dbd1dae3216864979036eb01794dd" },
  "/v1/company?ticker=TS2": { body: "200 5879dd212471cc79a70f7bbf7d2e24f98722cec0ea2efea88f3f8633adadd712", sql: "753b22e592fd1a0f3f50911a36436757d0d70642d23bbf0b274333e1db604c7b" },
  "/p/c/TST": { body: "200 fe657cc40d470400263ea357f3e494ea450be3a2161540ae1b7c507889e654ca", sql: "d636a3124801fc30b67e2a2dfe6c03ac46e678c502c7092fccff5bce7348f581" },
  "/p/c/TST?days=7": { body: "200 0666c047151348ee472b0e528399314c0c6cbfe0ab288ef5c2c47a95c037032e", sql: "d636a3124801fc30b67e2a2dfe6c03ac46e678c502c7092fccff5bce7348f581" },
  "/p/c/TST?section=own": { body: "200 5226c62da4d86d1a11d778c204e5406c50a9254a175e6aae21b808acef55d6d4", sql: "d636a3124801fc30b67e2a2dfe6c03ac46e678c502c7092fccff5bce7348f581" },
  "/p/c/TS2": { body: "200 28480c14ae1ed33ad1d1b16e01c5e714bc1ec71a66d5e5ecadbab4f1254deebc", sql: "100cc91ca2eccde99f550ff4b87ca58c57e8d60771cc038ddcc59b95d8b83cc9" },
  "/v1/search?q=widget": { body: "200 fbfb2f3516d1438ecfff16fdac02ba4b77bc864327b08d309d827c0b9242a9d8", sql: "f9dcea4f18a2c16add97229c38c7b80b7a23e5b799001e5d2491fb4b37695127" },
  "/v1/search?q=widget&sort=newest": { body: "200 beb585789d240f831f1dfd88160af4467cd47de69a8350a252c4f4819d4e216d", sql: "d93c516d0478425fc0a876ec4489b553f2510964bb6ef252a267a4a2fac54527" },
  "/v1/search?q=widget&sort=newest&limit=3": { body: "200 3747556e7d240203dcc11cf4c85fc708583fcd44c3afde48695b6cc0e64bfc4f", sql: "d93c516d0478425fc0a876ec4489b553f2510964bb6ef252a267a4a2fac54527" },
  "/v1/search?q=widget&ticker=TST": { body: "200 25ec07373a42fe2a43dbd33c710dacbf2ef6d9a82bd994bcca3a870b5bcd7726", sql: "1f4cf591b0066842bfe5915856c685b026630b1959f9cd65b6d05c1a148f11b5" },
  "/v1/search?q=widget&pipeline=aux": { body: "200 f84cf22a9cb5d122e0caa4380b67ce3c89dccde50a7deb025ff9c09d2cb672f5", sql: "e751e1fcc2ee970e02da62b9508965b45456f1dcaadbd55773db8c030fcbd72b" },
  "/v1/search?q=widget&pipeline=coverage&status=graded": { body: "200 83155dd0ae6cff529447c3a059a4e8ffa1dc725c0cd69fb515715b5022fb334d", sql: "e782150458ad9d509014d9f187c5bc99f51ef5f98aced9c89f3d1ba5c303bb54" },
  "/v1/search?q=widget&source=syn_tst_news": { body: "200 22732a5410d603dec291a1ac2cf04e32701deb23b1a49f50d31c24bd3ad544b2", sql: "371d64314855276d77352ced6cfde5395e4fcbe189ba249f8896313058dfa537" },
  "/v1/search?q=widget&entity=synthwing": { body: "200 c6f0a90232c449921a0b8e55c915d9489af8bef52881b34ca9a66c36b91f8de9", sql: "2534c5af701e067085afab120def9355c3996b5272e488b8976724dac6cc02e8" },
  "/v1/search?q=widget&range=90d": { body: "200 b43771f9c4860f5c654567ea680b9ad5a4d71e0e2ba368f0ec17a8359af91bb7", sql: "f9dcea4f18a2c16add97229c38c7b80b7a23e5b799001e5d2491fb4b37695127" },
  "/v1/search?q=%22widget%20plant%22": { body: "200 2751cc47792a0bcd30d599882efd1f24a45facf74cbf87ae605c9bd81ff8760d", sql: "f9dcea4f18a2c16add97229c38c7b80b7a23e5b799001e5d2491fb4b37695127" },
  "/v1/search?q=nomatchword": { body: "200 21d4daf1bb1b84181e1ef363f77970a49be2c6d9eeacac58d9b56465623f1751", sql: "3cdbfcd5be062410ec85be702c72c8de3567f2762cbbc03609138526e4310d2e" },
  "/p/search?q=widget": { body: "200 822b86783a493da915c8829ee37c78d4e2dc090ee38bc31e767dc20d58a61dd5", sql: "0bc2ad279a29d4ca6b2dd36c362ef05fbcfbb4e0106ae4b4f2e5bde8700071f1" },
  "/p/search?q=widget&sort=newest": { body: "200 fb88cf90428a0c1377dddc5286fd8dd4816b5665f44fcdb1e4bf9a6e90c75b83", sql: "dc4460d1051058a2535eb275699f126dd1cba12ffa318982bc28b3d2df0f6a93" },
  "/p/search?q=widget&sort=newest&limit=3": { body: "200 f5c22bc95eeddfe3015850eab45311d71b1ce9922c4f030cae341e7daaf30fae", sql: "dc4460d1051058a2535eb275699f126dd1cba12ffa318982bc28b3d2df0f6a93" },
  "/p/search?q=widget&ticker=TST": { body: "200 ec87d43cbf8b2145e03c2e709052ebe0bfba4fc0b4aa356e3147511fc47b5748", sql: "67deff250e9ad8c65e3400ac5e3cd7f5d94dca7c2ecd6895442f65ad1e7c7e32" },
  "/p/search?q=widget&pipeline=aux": { body: "200 7621b00b0a1a1fa9d74873b75c1555d6b1050928d2a0de329c0ac91cfb5aca17", sql: "92b613a96704926478a3e5538e7a4513cda43081b109acf6852318a757971d09" },
  "/p/search?q=widget&pipeline=coverage&status=graded": { body: "200 c55e150804ccb0e504f743eed9667bd5294db4ecbe4e0d5aff4c08e7aeb8d3d9", sql: "8d6ec22870baf214797ad86589ba92ad666fc74d9cd5e8a25c27f4c8c57ae6f1" },
  "/p/search?q=widget&source=syn_tst_news": { body: "200 a95a53f0f50267e6ec6d8e5a08007734904689210ae39c06b6f4de9739c7bc08", sql: "3b14e7dc16a92ce301f1aa08d8ea20f507ded5e3d83064d2b175ab8ee15f8a6d" },
  "/p/search?q=widget&entity=synthwing": { body: "200 136e7613ec90869f3a2a6ca6668f04c7780ea2072f88585887dec98692d484fb", sql: "aa464871c36f57f6b0fcc82a56631d40195aef3b484bf49f8ee7c1b1d2090a4c" },
  "/p/search?q=widget&range=90d": { body: "200 34424d22987b8f1e4a80de0e01f946a2d60c90ba050609749164c30e81cebfa8", sql: "0bc2ad279a29d4ca6b2dd36c362ef05fbcfbb4e0106ae4b4f2e5bde8700071f1" },
  "/p/search?q=%22widget%20plant%22": { body: "200 f7408bb5c05fc155a96262b748f1aa22ba516665612673a01c20e7b975ffcb09", sql: "0bc2ad279a29d4ca6b2dd36c362ef05fbcfbb4e0106ae4b4f2e5bde8700071f1" },
  "/p/search?q=nomatchword": { body: "200 e83cc9166c45c20d0aea90eca88cd191e8a4fc48bc2b54e9efc88843a4f7a419", sql: "80860651fe305b2f0ca7174ad58d7e97c41cbc85a6ac5b86ee1c60dec2116920" },
 },
 grader: {
  "GET /v1/labels": "200 e78e5ca92df78df9ec969032dc409ac317252a640d4e494f4abba0a71f6c89f8",
  "GET /v1/recent": "400 f0c814f78b4beaded878a1a6d6dcb5182ad0b6b2ecb26e8e8e4ea150e1b46e7e",
  "GET /v1/recent?ticker=TST": "200 3fbbd6e59f7dec861dedc4fa6ad1e7fa2dc0f0f5047b9b64c63326e1958e927b",
  "GET /v1/recent?ticker=TST&days=1&limit=2": "200 bfa065871273241cee6d96c4e24575cd0485138c48852039dc3ecdf038772d14",
  "GET /v1/aux/recent": "200 986370e88d2acf7c2c32f8002299f86afafca48c9ee741dbf2cbfcc316fe1aae",
  "GET /v1/aux/labels": "200 94dc3b36674235da9884802cf9beceb4a84149772322034c68359f401d12508e",
  "GET /v1/stats": "200 a3d73dd43b684476aa83003046c23b047ba2190a7f6fcf269ac27704989df7e9",
  "POST /v1/replay/claim (none armed)": "200 23837a524723814032f66ce345bcff53a5b3624ccf1984ed4f917f701d07babb",
  "POST /v1/queue/claim": "200 ba4dc3b61e3f2b415a246a439d45d4b1bbb942bbdc914596e052fe544c933974",
  "POST /v1/grades": "200 15aa5f4d5d6a6cd24f7a72c9bfc4817ad751dd9201ad070c0349de025be16526",
  "POST /v1/aux/claim": "200 b12706cce48439de688b7154d5ac8d1ed3417bb810cc9f219633c08a099b1a8d",
  "POST /v1/aux/grades": "200 706642b6df068b3abecd9537f68f1cc89e9c3d8376b8ad286f42b7007470b2b6",
  "POST /v1/headlines/claim": "200 d6c8b0ee382cc758b8fa035c548a0d9dd23ccf276574a7f1089cabe917ed0816",
 },
};

test("NS-0: the recorded digests are the views' and the grader routes' answers before the counts existed", async () => {
  const views = await viewDigests({ NOT_SHOWN: "off", FULL_WHY: "off" }); // FULL_WHY off: Search selects one more column with it on
  const grader = graderDigests(await graderAnswers({ NOT_SHOWN: "off" }));
  if (process.env.NS_RECORD === "1") console.log(JSON.stringify({ views, grader }, null, 1));
  assert.ok(Object.keys(BASE.views).length >= 30 && Object.keys(BASE.grader).length >= 12, "every view and grader route is recorded");
  assert.deepEqual(views, BASE.views);
  assert.deepEqual(grader, BASE.grader);
});

// --- The counts ----------------------------------------------------------------------------------
const company = await imp("company.js");
const search = await imp("search.js");
const notShown = await imp("not-shown.js");
const switches = await imp("view-switches.js");
const { MUTED_SQL } = await imp("tuning.js");

const LINE = /<p class="meta notshown"[^>]*>.*?<\/p>/gs;
const withoutLine = (text) => text.replace(LINE, "");
const isJson = (path) => path.startsWith("/v1/");

// Each view's answer (JSON parsed, or the page's <main>) and the SQL texts it prepared.
async function views(extra = {}, { seed = seedViews, paths = viewPaths(), wrap = (db) => db } = {}) {
  seq = 0;
  return fixedClock(async () => {
    const env = freshEnv(extra);
    const ids = seed(env);
    const cookie = await sessionCookie(env, NOW);
    const out = {};
    for (const [path, role] of paths) {
      const spy = spyDb(wrap(env.DB));
      const e = { ...env, DB: spy };
      const page = path.startsWith("/p/");
      const r = page ? await send(e, "GET", path, undefined, null, { cookie, "sec-fetch-site": "same-origin" }) : await send(e, "GET", path, undefined, role);
      assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
      out[path] = { body: page ? mainOf(r.text) : JSON.parse(r.text), sql: spy.seen, ids };
    }
    return out;
  });
}

test("NS-1: NOT_SHOWN off answers the recorded bytes and prepares the recorded SQL; the grader routes never change", async () => {
  for (const value of ["off", "OFF", " Off "]) assert.deepEqual(await viewDigests({ NOT_SHOWN: value, FULL_WHY: "off" }), BASE.views, `NOT_SHOWN=${JSON.stringify(value)}`); // FULL_WHY off
  const offAnswers = await graderAnswers({ NOT_SHOWN: "off" });
  for (const value of [undefined, "off", "on", "ON", " off ", "", "1", "no"]) {
    const got = await graderAnswers(value === undefined ? {} : { NOT_SHOWN: value });
    assert.deepEqual(graderDigests(got), BASE.grader, `NOT_SHOWN=${JSON.stringify(value)}`);
    for (const p of RUBRIC_ROUTES) assert.equal(digestOf(got[`GET ${p}`]), digestOf(offAnswers[`GET ${p}`]), `${p} NOT_SHOWN=${JSON.stringify(value)}`);
  }
  // The switch: on unless "off" (trimmed, any case).
  for (const [v, on] of [[undefined, true], ["", true], ["on", true], ["1", true], ["false", true], ["off", false], [" OFF ", false], ["Off", false]]) {
    assert.equal(switches.notShownOn({ NOT_SHOWN: v }), on, JSON.stringify(v));
  }
  assert.equal(switches.notShownOn(undefined), true);
});

test("NS-2: on, every JSON answer is the off answer plus not_shown, and every page is the off page plus one line", async () => {
  const off = await views({ NOT_SHOWN: "off" });
  for (const extra of [{}, { NOT_SHOWN: "on" }, { NOT_SHOWN: "yes" }]) {
    const on = await views(extra);
    for (const [path] of viewPaths()) {
      const a = on[path].body, b = off[path].body;
      if (isJson(path)) {
        assert.ok("not_shown" in a && a.not_shown !== null, `${path}: not_shown`);
        assert.ok(!("not_shown" in b), `${path}: off has no not_shown`);
        const { not_shown: ns, ...rest } = a;
        if (path.startsWith("/v1/search")) {
          const ran = ["coverage", "aux"].filter((k) => k in ns).length;
          assert.equal(rest.cost.statements, b.cost.statements + ran, `${path}: one count per pipeline that ran`);
          assert.equal(rest.cost.rows_read, b.cost.rows_read);
          assert.deepEqual({ ...rest, cost: null }, { ...b, cost: null }, path);
        } else {
          assert.deepEqual(rest, b, path);
        }
      } else {
        assert.equal((a.match(LINE) || []).length, 1, `${path}: one line`);
        assert.equal(withoutLine(a), b, path);
      }
      // The view's own statements are unchanged, in order; the count is the only new read (Search: one
      // statement per pipeline that ran, in one batch).
      const added = [...on[path].sql];
      let at = 0;
      for (const sql of off[path].sql) {
        const k = added.indexOf(sql, at);
        assert.ok(k >= 0, `${path}: the view's own statement is still prepared, in order`);
        added.splice(k, 1);
        at = k;
      }
      assert.ok(added.length >= 1 && added.length <= 3, `${path}: ${added.length} new statements`);
      for (const sql of added) assert.match(sql, /^batch$|TOTAL\(c = 'muted'\)/, path);
    }
  }
});

test("NS-3: Company counts each cause once and links the archive from the window's first day", async () => {
  const v = await views({}, { paths: [["/v1/company?ticker=TST", "app"], ["/v1/company?ticker=TST&days=7", "admin"], ["/p/c/TST", null], ["/p/c/TST?days=7", null]] });
  assert.deepEqual(v["/v1/company?ticker=TST"].body.not_shown, { muted: 1, muted_ungraded: 1, skipped_intake: 2, unplaced: 1, muted_other: 0, replaced: 2,
    capped: false, window_days: 30 });
  assert.deepEqual(v["/v1/company?ticker=TST&days=7"].body.not_shown, { muted: 1, muted_ungraded: 1, skipped_intake: 2, unplaced: 0, muted_other: 0, replaced: 0,
    capped: false, window_days: 7 });
  const line = v["/p/c/TST"].body.match(LINE)[0];
  assert.match(line, /data-muted="1" data-muted-ungraded="1" data-skipped-intake="2" data-unplaced="1" data-muted-other="0" data-replaced="2"/);
  // The muted source's ungraded row (mutedU) is waiting, state pending, so it is not called "left out at intake".
  assert.match(line, /Not shown here: 1 graded row from a muted source, 1 ungraded row from a muted source \(waiting, held or skipped\), 1 row in no section, 2 earlier grades replaced or retracted · 2 left out at intake \(skipped for a muted source or a bad link\)/);
  assert.doesNotMatch(line, /left out at intake \([^)]*from a muted source/);
  // The line follows the quiet line, which carries the filled counts.
  assert.match(v["/p/c/TST"].body, /<p class="quiet"[^>]*data-filled="\d+"[^>]*>[^<]*<\/p>\s*<p class="meta notshown"/);
  assert.match(line, /<a href="\/p\/archive\?ticker=TST&amp;from=2026-02-16">Every grade for TST graded on or after Mon 16 Feb in the archive<\/a>/);
  assert.match(v["/p/c/TST?days=7"].body.match(LINE)[0], /href="\/p\/archive\?ticker=TST&amp;from=2026-03-11"/);
  // The rows counted are rows the page leaves out: none of them is a card.
  const ids = v["/v1/company?ticker=TST"].ids.c;
  const shown = new Set(Object.values(v["/v1/company?ticker=TST"].body.sections).flatMap((s) => (s.rows || []).flatMap((r) => [r.id, ...(r.copies || []).map((x) => x.id)])));
  for (const k of ["mutedG", "mutedU", "introMute", "introBad", "loose"]) assert.ok(!shown.has(ids[k]), `${k} is not on the page`);
  for (const k of ["lead", "digest", "dup", "form4", "k8", "rival", "buyer", "regraded"]) assert.ok(shown.has(ids[k]), `${k} is on the page`);

  // Nothing to count: the line says so.
  const quiet = await views({}, { seed: (env) => { cov(env, { seen: ago(HOUR) }); return {}; }, paths: [["/p/c/TST", null]] });
  // It names the causes it counts and never says that nothing is hidden.
  assert.match(quiet["/p/c/TST"].body.match(LINE)[0],
    /Not shown here: no row in this window is muted, skipped for a muted source or a bad link, in no section or replaced · <a/);
  await fixedClock(async () => {
    seq = 0;
    const env = freshEnv();
    seedViews(env);
    // Muted keys passed in are counted the same way.
    const given = await company.companyData(env, "TST", { now: NOW, muted: ["syn_muted_news"] });
    assert.deepEqual(given.not_shown, { muted: 1, muted_ungraded: 1, skipped_intake: 2, unplaced: 1, muted_other: 0, replaced: 2, capped: false, window_days: 30 });
    // Over the cap: the count stops and says so.
    env.DB.db.exec(`WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < ${company.NOT_SHOWN_CAP + 1})
      INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts)
      SELECT 100000 + k, 'syn_tst_news', 'TST', 'https://example.com/syn/bulk/' || k, 'Synthetic bulk row', '${ago(2 * DAY)}', 1, '${ago(2 * DAY)}', 'pending', 0 FROM n`);
    const capped = await company.companyData(env, "TST", { now: NOW });
    assert.equal(capped.not_shown.capped, true);
    // The statement reads NOT_SHOWN_CAP + 1 rows and counts every one, and the note says so.
    assert.match(String(notShown.companyLine(capped.not_shown, { ticker: "TST", fromIso: capped.from, cap: company.NOT_SHOWN_CAP })),
      /\(counting stopped after 5,001 rows; there may be more\)/);
  });
});

test("NS-4: Search counts duplicates, muted sources, names no longer covered and twin copies; every match is shown or counted", async () => {
  const paths = ["q=widget", "q=widget&ticker=TST", "q=widget&pipeline=aux", "q=nomatchword"].map((q) => [`/v1/search?${q}`, "admin"]);
  const pages = ["q=widget", "q=widget&ticker=TST", "q=widget&pipeline=aux", "q=widget&pipeline=coverage", "q=widget&start=2026-03-01&end=2026-03-18",
    "q=widget&source=syn_aux_wire"].map((q) => [`/p/search?${q}`, null]);
  const v = await views({}, { paths: [...paths, ...pages] });
  const ns = (q) => v[`/v1/search?${q}`].body.not_shown;
  assert.deepEqual(ns("q=widget"), { coverage: { duplicate: 1, muted: 2, outside: 1, capped: false }, aux: { duplicate: 1, muted: 1, capped: false }, twin_copies: 1 });
  assert.deepEqual(ns("q=widget&ticker=TST"), { coverage: { duplicate: 1, muted: 2, outside: 0, capped: false }, twin_copies: 0 });
  assert.deepEqual(ns("q=widget&pipeline=aux"), { aux: { duplicate: 1, muted: 1, capped: false }, twin_copies: 0 });
  assert.deepEqual(ns("q=nomatchword"), { coverage: { duplicate: 0, muted: 0, outside: 0, capped: false }, aux: { duplicate: 0, muted: 0, capped: false }, twin_copies: 0 });

  await fixedClock(async () => {
    seq = 0;
    const env = freshEnv();
    seedViews(env);
    const deps = { tickers: SYN_COVERED.tickers, muted: MUTED_SQL, now: NOW };
    // Every stored row that matches "widget" in the window is a result, a dropped twin copy or counted.
    const from = new Date(NOW - 30 * DAY).toISOString();
    const stored = env.DB.rows(`SELECT (SELECT COUNT(*) FROM items WHERE nm_first_seen >= ?1 AND instr(lower(title), 'widget') > 0)
      + (SELECT COUNT(*) FROM aux_items WHERE nm_first_seen >= ?1 AND instr(lower(title), 'widget') > 0) AS n`, from)[0].n;
    const r = await search.searchRows(env, new URLSearchParams({ q: "widget" }), deps);
    const c = r.not_shown;
    assert.ok(r.results.length < search.SEARCH_LIMIT);
    assert.equal(r.results.length + c.coverage.duplicate + c.coverage.muted + c.coverage.outside + c.aux.duplicate + c.aux.muted + c.twin_copies, stored);

    // Over 60 muted sources the statement takes the MUTED_SQL fragment and counts the same rows.
    for (let k = 0; k < 61; k++) mute(env, `syn_extra_${String(k).padStart(2, "0")}`);
    const many = await search.searchRows(env, new URLSearchParams({ q: "widget" }), deps);
    assert.deepEqual(many.not_shown, c);
    const q = search.parseQuery(new URLSearchParams({ q: "widget" }), deps);
    q.mutedKeys = Array.from({ length: 61 }, (_, k) => `syn_k${k}`);
    assert.ok(search.hiddenStatement("coverage", q, deps).sql.includes(`source_key IN ${MUTED_SQL}`));
    q.mutedKeys = ["syn_k1", "syn_k2"];
    const lit = search.hiddenStatement("aux", q, deps);
    assert.match(lit.sql, /a\.source_key IN \(\?\d+, \?\d+\)/);
    assert.doesNotMatch(lit.sql, /THEN 'outside'|NOT IN/, "aux has no universe arm");
  });

  const line = (p) => v[`/p/search?${p}`].body.match(LINE)[0];
  assert.match(line("q=widget"), /Not shown here: 2 duplicates, 3 from muted sources, 1 for a name no longer covered, 1 copy of a row stored in both pipelines \(shown once\)/);
  assert.match(line("q=widget"), /href="\/p\/archive\?from=2026-02-16">Coverage grades graded on or after Mon 16 Feb<\/a> \(<a href="\/p\/archive\?band=duplicate&amp;from=2026-02-16">duplicates<\/a>\)/);
  assert.match(line("q=widget"), /href="\/p\/archive\?pipeline=aux&amp;from=2026-02-16">Auxiliary grades graded on or after Mon 16 Feb<\/a> \(<a href="\/p\/archive\?pipeline=aux&amp;band=duplicate&amp;from=2026-02-16">duplicates<\/a>\)/);
  assert.match(line("q=widget&ticker=TST"), /href="\/p\/archive\?ticker=TST&amp;from=2026-02-16">TST grades graded on or after Mon 16 Feb<\/a> \(<a href="\/p\/archive\?ticker=TST&amp;band=duplicate&amp;from=2026-02-16">/);
  assert.doesNotMatch(line("q=widget&ticker=TST"), /pipeline=aux/);
  assert.doesNotMatch(line("q=widget&pipeline=aux"), /Coverage grades/);
  assert.match(line("q=widget&pipeline=aux"), /Not shown here: 1 duplicate, 1 from a muted source · /);
  assert.doesNotMatch(line("q=widget&pipeline=coverage"), /pipeline=aux/);
  assert.match(line("q=widget&start=2026-03-01&end=2026-03-18"), /from=2026-03-01"/);
  assert.match(line("q=widget&source=syn_aux_wire"), /Not shown here: 1 duplicate · /);
  // The line follows the matches count.
  for (const p of ["q=widget", "q=widget&pipeline=aux"]) assert.match(v[`/p/search?${p}`].body, /<p class="meta">\d+ match(es)? shown, best first<\/p><p class="meta notshown"/, p);
  // The capped wording.
  const capped = String(notShown.searchLine({ coverage: { duplicate: 1001, muted: 0, outside: 0, capped: true }, twin_copies: 0 },
    { pipeline: "coverage", ticker: null, range: { key: "30d", fromIso: new Date(NOW - 30 * DAY).toISOString() }, cap: search.SEARCH_NOT_SHOWN_CAP }));
  assert.match(capped, /1001 duplicates \(counting stopped after 1,001 rows; there may be more\)/);
});

// A D1 stand-in that fails the count statements only: at prepare, at the read, or in the batch.
const isCount = (sql) => /TOTAL\(c = 'muted'\)/.test(String(sql));
function failing(d1, how) {
  return new Proxy(d1, {
    get(t, k) {
      if (k === "prepare") {
        return (sql) => {
          if (isCount(sql) && how === "prepare") throw new Error("synthetic prepare failure");
          const s = t.prepare(sql);
          if (!isCount(sql) || how !== "read") return s;
          const bad = async () => { throw new Error("synthetic read failure"); };
          return { sql, bind: () => ({ sql, all: bad, first: bad, run: bad, runSync: () => { throw new Error("synthetic read failure"); } }) };
        };
      }
      if (k === "batch") return (stmts) => (stmts.some((s) => isCount(s.sql)) && how === "batch" ? Promise.reject(new Error("synthetic batch failure")) : t.batch(stmts));
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

test("NS-5: a failed count gives not_shown null and \"count unavailable\"; everything else answers as off", async () => {
  const paths = [["/v1/company?ticker=TST", "app"], ["/p/c/TST", null], ["/v1/search?q=widget", "admin"], ["/p/search?q=widget", null],
    ["/v1/search?q=widget&pipeline=aux", "admin"], ["/p/search?q=widget&ticker=TST", null]];
  const off = await views({ NOT_SHOWN: "off" }, { paths });
  const warn = mock.method(console, "warn", () => {});
  try {
    for (const how of ["prepare", "read", "batch"]) {
      const on = await views({}, { paths, wrap: (db) => failing(db, how) });
      // The Company count is one statement, never in a batch.
      for (const [path] of paths.filter(([p]) => how !== "batch" || p.includes("search"))) {
        const a = on[path].body, b = off[path].body;
        if (isJson(path)) {
          assert.equal(a.not_shown, null, `${how} ${path}`);
          const { not_shown: _, ...rest } = a;
          assert.deepEqual({ ...rest, cost: null }, { ...b, cost: null }, `${how} ${path}`);
        } else {
          assert.match(a.match(LINE)[0], /^<p class="meta notshown">Not shown here: count unavailable · <a href="\/p\/archive\?/, `${how} ${path}`);
          assert.equal(withoutLine(a), b, `${how} ${path}`);
        }
      }
    }
    // Logged with a fixed text (and, for Search, the error's class name): never the query or the message.
    assert.ok(warn.mock.calls.length >= 1);
    for (const c of warn.mock.calls) {
      assert.match(String(c.arguments[0]), /^(company|search): not-shown count unavailable$/);
      assert.ok(c.arguments.slice(1).every((x) => x === "Error"), JSON.stringify(c.arguments));
    }
  } finally {
    warn.mock.restore();
  }
});

test("NS-6: D1 limits: a 60-character term with 60 muted keys, the widest bind list and the muted-key list all pass", () => {
  const d1 = zenithDb();
  const tickers = ["TST", "TS2", "TSA", "TSB", "TSC"];
  const deps = { tickers, muted: MUTED_SQL, now: NOW };
  const keys = Array.from({ length: search.SEARCH_MUTED_LITERALS }, (_, k) => `syn_muted_source_${String(k).padStart(2, "0")}`);
  const cases = [
    { q: "w".repeat(60) }, { q: `"${"wide term ".repeat(6).trim()}"`, status: "graded" }, { q: "TST TS2 TSA TSB TSC", ticker: "TST" },
    { q: "TST TS2 TSA TSB TSC", source: "syn_tst_news", status: "graded" }, { q: "w".repeat(60), entity: "synthwing" },
  ];
  let widest = 0;
  for (const o of cases) {
    const q = search.parseQuery(new URLSearchParams(o), deps);
    assert.equal(q.error, undefined, JSON.stringify(o));
    for (const mutedKeys of [[], keys, [...keys, "syn_one_more"]]) {
      q.mutedKeys = mutedKeys;
      for (const pipeline of ["coverage", "aux"]) {
        if (q.pipeline !== "all" && q.pipeline !== pipeline) continue;
        const s = search.hiddenStatement(pipeline, q, deps);
        widest = Math.max(widest, s.binds.length);
        assert.ok(s.binds.length <= 73, `${s.binds.length} binds`);
        assert.ok(Buffer.byteLength(s.sql) < 100_000);
        assert.doesNotMatch(s.sql, /\b(LIKE|GLOB)\b/);
        assert.equal(d1.db.prepare(s.sql).all(...s.binds).length, 1, JSON.stringify(o));
      }
    }
  }
  assert.equal(widest, 73, "2 + 5 + 5 + 1 + 60 binds");
  // Company: the muted-key list QM can return (500 keys of 80 characters) is one JSON value under 60,000 bytes.
  const many = Array.from({ length: 500 }, (_, k) => `syn_${String(k).padStart(3, "0")}_${"k".repeat(72)}`);
  assert.ok(many.every((k) => k.length === 80));
  const json = JSON.stringify(many);
  assert.ok(Buffer.byteLength(json) < 60_000, `${Buffer.byteLength(json)} bytes`);
  assert.ok(Buffer.byteLength(company.NOT_SHOWN_SQL) < 100_000);
  assert.equal(d1.db.prepare(company.NOT_SHOWN_SQL).all("TST", ago(30 * DAY), json).length, 1);
});

test("NS-7: Company counts on idx_items_ticker and idx_grades_ticker_graded; Search counts on the index its own statement uses", () => {
  const d1 = zenithDb();
  const plan = (sql, binds) => d1.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds).map((r) => r.detail);
  const SCAN = /^SCAN (items|aux_items|grades|aux_grades|i|a|g|s|x|g2|gcx|gcp)\b/;
  const c = plan(company.NOT_SHOWN_SQL, ["TST", ago(30 * DAY), '["syn_muted_news"]']);
  assert.ok(c.includes("SEARCH i USING INDEX idx_items_ticker (ticker=? AND nm_first_seen>?)"), c.join(" | "));
  assert.ok(c.includes("SEARCH s USING INDEX idx_grades_ticker_graded (ticker=? AND graded_at>?)"), c.join(" | "));
  assert.ok(c.includes("SEARCH g USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN") && c.includes("SEARCH x USING INTEGER PRIMARY KEY (rowid=?)"), c.join(" | "));
  for (const l of c) assert.doesNotMatch(l, SCAN, l);
  const deps = { tickers: SYN_COVERED.tickers, muted: MUTED_SQL, now: NOW };
  const driver = (lines) => lines.filter((l) => /^SEARCH (i|a) USING /.test(l)).map((l) => l.replace(/ LEFT-JOIN$/, ""));
  let n = 0;
  for (const o of [{ q: "widget" }, { q: "widget", ticker: "TST" }, { q: "widget", source: "syn_tst_news" }, { q: "widget", status: "graded" },
    { q: "widget", pipeline: "aux", status: "graded" }, { q: "widget", entity: "synthwing" }, { q: "widget", range: "90d" }]) {
    const q = search.parseQuery(new URLSearchParams(o), deps);
    for (const keys of [[], ["syn_muted_news", "syn_aux_muted"], Array.from({ length: 61 }, (_, k) => `syn_k${k}`)]) {
      q.mutedKeys = keys;
      for (const s of search.buildStatements(q, deps)) {
        const h = search.hiddenStatement(s.pipeline, q, deps);
        const base = plan(s.sql, s.binds), hidden = plan(h.sql, h.binds);
        assert.ok(driver(hidden).length >= 1, hidden.join(" | "));
        assert.deepEqual(driver(hidden), driver(base), `${JSON.stringify(o)} ${s.pipeline}:\n${base.join(" | ")}\n${hidden.join(" | ")}`);
        for (const l of hidden) assert.doesNotMatch(l, SCAN, `${JSON.stringify(o)} ${s.pipeline}: ${l}`);
        n++;
      }
    }
  }
  assert.ok(n >= 30, `${n} statements compared`);
});

test("NS-8: not-shown.js stays inside the portal import rule, and company.js reaches no page code", () => {
  const walk = (start) => {
    const seen = new Set();
    const go = (f) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const m of readFileSync(new URL(f, SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)) go(m[1]);
    };
    go(start);
    return seen;
  };
  const own = readFileSync(new URL("not-shown.js", SRC), "utf8");
  assert.deepEqual([...own.matchAll(/^\s*import\s[^;]*?from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]).sort(), ["et.js", "portal-html.js"]);
  assert.doesNotMatch(own, /\benv\.NEWS\b|\bfetch\(|\.prepare\(|\bconsole\./);
  const FORBIDDEN = ["delivery.js", "discord.js", "brief.js", "ingest.js", "excerpt.js", "tuning.js", "auxiliary.js", "index.js", "budget.js"];
  for (const start of ["not-shown.js", "portal-company.js", "portal-search.js", "search.js", "company.js"]) {
    const reached = walk(start);
    for (const f of FORBIDDEN) assert.ok(!reached.has(f), `${start} reaches ${f}`);
  }
  assert.ok(walk("portal-company.js").has("not-shown.js") && walk("portal-search.js").has("not-shown.js"));
  const fromCompany = walk("company.js");
  assert.ok(!fromCompany.has("not-shown.js") && !fromCompany.has("portal-html.js"), "company.js renders nothing");
  assert.ok(fromCompany.has("view-switches.js") && walk("search.js").has("view-switches.js"));
  assert.match(readFileSync(new URL("view-switches.js", SRC), "utf8"), /^export const notShownOn = \(env\) => !off\(env\?\.NOT_SHOWN\);/m);
});

// A graded coverage row with its own flags (covGrade's are fixed).
function flaggedGrade(env, itemId, flags, score = 70) {
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, 'TST', 'syn_run_cal', 'r-syn', 'syn-model', ?, 'digest', 'Synthetic why text', ?, 0.75, 1, NULL, ?)`)
    .run(itemId, score, flags, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
// The cards a Company answer shows ("coverage:<id>", "aux:<id>": rows, their copies, the also-graded list).
const key = (r) => `${r.kind}:${r.item_id}`;
const pageIds = (data) => new Set([...Object.values(data.sections).flatMap((s) => (s.rows || []).filter((r) => r.kind === "coverage" || r.kind === "aux")
  .flatMap((r) => [key(r), ...(r.copies || []).map(key)])), ...data.also_graded.map(key)]);

test("NS-9: a row in no section that the calendar shows as a notice is not counted as in no section", async () => {
  await fixedClock(async () => {
    seq = 0;
    const env = freshEnv();
    // Two rows of a source in no channel group: one graded as a dated notice (the calendar lists it), one not.
    const notice = cov(env, { source_key: "syn_loose_feed", title: "Synthetic investor day set for 2026-03-25", seen: ago(DAY) });
    const plain = cov(env, { source_key: "syn_loose_feed", title: "Synthetic loose story", seen: ago(DAY) });
    flaggedGrade(env, notice, '["reason:calendar_card"]');
    flaggedGrade(env, plain, '["reason:material"]');
    const data = await company.companyData(env, "TST", { now: NOW });
    assert.ok(data.sections.calendar.rows.some((r) => r.kind === "graded_notice" && r.item_id === notice), JSON.stringify(data.sections.calendar.rows));
    assert.ok(!data.sections.calendar.rows.some((r) => r.item_id === plain));
    assert.ok(!pageIds(data).has(`coverage:${plain}`));
    assert.equal(data.not_shown.unplaced, 1);
    assert.match(String(notShown.companyLine(data.not_shown, { ticker: "TST", fromIso: data.from, cap: company.NOT_SHOWN_CAP })), /Not shown here: 1 row in no section · /);
  });
});

test("NS-10: aux and also-graded rows a mute drops are counted, a twin of the name's own row once", async () => {
  const { loadRelations } = await imp("relations.js");
  // Synthwing (the two synthetic aux sources) is a competitor of TST, so the page reads its aux rows.
  const rel = loadRelations({ relations: { basis: "files", peers: { synthwing: { name: "Synthwing", status: "private", reads: [{ ticker: "TST", direction: "-" }] } },
    rivals: {}, key_accounts: {} }, version: "rel-syn-ns", covered: SYN_COVERED, aux: SYN_AUX, match: {}, industry: {}, isRecordSource: () => false });
  await fixedClock(async () => {
    seq = 0;
    const env = freshEnv();
    mute(env, "syn_aux_muted");
    mute(env, "syn_muted_news");
    const ids = {};
    ids.auxGraded = aux(env, { source_key: "syn_aux_muted", title: "Synthetic muted aux graded", seen: ago(5 * HOUR) });
    auxGrade(env, ids.auxGraded, 66, "borderline");
    ids.auxWaiting = aux(env, { source_key: "syn_aux_muted", title: "Synthetic muted aux waiting", seen: ago(4 * HOUR) });
    // A muted coverage row of TST (the statement counts it) and its aux twin (not counted again).
    ids.own = cov(env, { source_key: "syn_muted_news", title: "Synthetic muted own story", seen: ago(6 * HOUR), nm_rowid: 8001 });
    covGrade(env, ids.own, { score: 72 });
    ids.ownTwin = aux(env, { source_key: "syn_muted_news", title: "Synthetic muted own story", seen: ago(6 * HOUR), nm_rowid: 8001 });
    // Another name's item graded for TST in its primary run: one from a muted source, one not.
    ids.also = cov(env, { ticker: "TS2", source_key: "syn_muted_news", title: "Synthetic muted also story", seen: ago(7 * HOUR) });
    covGrade(env, ids.also, { score: 60, run_id: "syn_run_m", at: ago(6 * HOUR) });
    covGrade(env, ids.also, { ticker: "TST", score: 74, run_id: "syn_run_m", at: ago(6 * HOUR) });
    ids.alsoShown = cov(env, { ticker: "TS2", source_key: "syn_ts2_news", title: "Synthetic also story", seen: ago(8 * HOUR) });
    covGrade(env, ids.alsoShown, { score: 61, run_id: "syn_run_n", at: ago(7 * HOUR) });
    covGrade(env, ids.alsoShown, { ticker: "TST", score: 75, run_id: "syn_run_n", at: ago(7 * HOUR) });

    const data = await company.companyData(env, "TST", { now: NOW, rel });
    assert.deepEqual(data.not_shown, { muted: 1, muted_ungraded: 0, skipped_intake: 0, unplaced: 0, muted_other: 3, replaced: 0, capped: false, window_days: 30 });
    const on = pageIds(data);
    for (const k of ["auxGraded", "auxWaiting", "ownTwin"]) assert.ok(!on.has(`aux:${ids[k]}`), `${k} is not on the page`);
    for (const k of ["own", "also"]) assert.ok(!on.has(`coverage:${ids[k]}`), `${k} is not on the page`);
    assert.deepEqual(data.also_graded.map((r) => r.item_id), [ids.alsoShown]);
    const line = String(notShown.companyLine(data.not_shown, { ticker: "TST", fromIso: data.from, cap: company.NOT_SHOWN_CAP }));
    assert.match(line, /Not shown here: 1 graded row from a muted source, 3 auxiliary or also-graded rows from muted sources · /);
    // With nothing muted the counted rows reach the page's placement: the also-graded row shows.
    const open = await company.companyData(env, "TST", { now: NOW, rel, muted: [] });
    assert.equal(open.not_shown.muted_other, 0);
    assert.ok(open.also_graded.some((r) => r.item_id === ids.also));
  });
});

// Follows a search's Next cursors to the end.
async function allPages(env, params, deps) {
  const pages = [];
  let cur = {};
  for (let k = 0; k < 50; k++) {
    const p = new URLSearchParams(params);
    for (const key of ["cc", "ca"]) if (cur[key]) p.set(key, cur[key]);
    const r = await search.searchRows(env, p, deps);
    assert.equal(r.error, undefined, JSON.stringify(r));
    pages.push(r);
    if (!r.cursors) return pages;
    cur = r.cursors;
  }
  throw new Error("no last page");
}

test("NS-11: newest paging: every page counts the same window for every pipeline searched, and a twin copy is counted once", async () => {
  await fixedClock(async () => {
    seq = 0;
    const env = freshEnv();
    seedViews(env);
    const deps = { tickers: SYN_COVERED.tickers, muted: MUTED_SQL, now: NOW };
    const pages = await allPages(env, { q: "widget", sort: "newest", limit: "3" }, deps);
    assert.ok(pages.length >= 5, `${pages.length} pages`);
    // Some page runs one pipeline only (the other's cursor is at its end), and still counts both.
    assert.ok(pages.slice(1).some((p, k) => Object.values(pages[k].cursors || {}).includes("end")), "a page with one pipeline at its end");
    const c = pages[0].not_shown;
    for (const p of pages) {
      assert.deepEqual({ coverage: p.not_shown.coverage, aux: p.not_shown.aux }, { coverage: c.coverage, aux: c.aux });
      const line = String(notShown.searchLine(p.not_shown, { pipeline: p.pipeline, ticker: p.ticker, range: p.range, cap: search.SEARCH_NOT_SHOWN_CAP }));
      assert.match(line, /Not shown here: 2 duplicates, 3 from muted sources, 1 for a name no longer covered/, line);
    }
    // Every stored match is shown on one page, counted hidden, or counted as a twin copy on one page.
    const from = new Date(NOW - 30 * DAY).toISOString();
    const stored = env.DB.rows(`SELECT (SELECT COUNT(*) FROM items WHERE nm_first_seen >= ?1 AND instr(lower(title), 'widget') > 0)
      + (SELECT COUNT(*) FROM aux_items WHERE nm_first_seen >= ?1 AND instr(lower(title), 'widget') > 0) AS n`, from)[0].n;
    const shown = pages.flatMap((p) => p.results.map((r) => `${r.pipeline}:${r.item_id}`));
    assert.equal(new Set(shown).size, shown.length, "no row is shown twice");
    const twins = pages.map((p) => p.not_shown.twin_copies);
    assert.equal(twins.reduce((a, b) => a + b, 0), 1, twins.join(","));
    assert.equal(shown.length + c.coverage.duplicate + c.coverage.muted + c.coverage.outside + c.aux.duplicate + c.aux.muted + 1, stored);
  });
});

// n rows of a name no longer covered, titled "Widget ...", first seen two days ago.
const bulkOutside = (env, n, base) => env.DB.db.exec(`WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < ${n})
  INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts)
  SELECT ${base} + k, 'syn_gone_news', 'SYNQX', 'https://example.com/syn/gone/' || (${base} + k), 'Widget bulk uncovered row', '${ago(2 * DAY)}', 1,
    '${ago(2 * DAY)}', 'pending', 0 FROM n`);

test("NS-12: Search: the count cap against the database, and a term that matches a hidden row only through its ticker", async () => {
  const deps = { tickers: SYN_COVERED.tickers, muted: MUTED_SQL, now: NOW };
  const CAP = search.SEARCH_NOT_SHOWN_CAP;
  await fixedClock(async () => {
    // Over the cap: the statement reads CAP + 1 hidden rows, counts each, and says it stopped there.
    const env = freshEnv();
    bulkOutside(env, CAP + 11, 200000);
    const r = await search.searchRows(env, new URLSearchParams({ q: "widget", pipeline: "coverage" }), deps);
    assert.deepEqual(r.results, []);
    assert.deepEqual(r.not_shown.coverage, { duplicate: 0, muted: 0, outside: CAP + 1, capped: true });
    const line = String(notShown.searchLine(r.not_shown, { pipeline: r.pipeline, ticker: r.ticker, range: r.range, cap: CAP }));
    assert.match(line, /Not shown here: 1001 for names no longer covered \(counting stopped after 1,001 rows; there may be more\)/);
    const stated = Number(/counting stopped after ([\d,]+) rows/.exec(line)[1].replace(/,/g, ""));
    assert.equal(stated, r.not_shown.coverage.outside, "the note names the rows the count covers");
    // At the cap exactly: every hidden row is counted and the count is not capped.
    const at = freshEnv();
    bulkOutside(at, CAP, 300000);
    const exact = await search.searchRows(at, new URLSearchParams({ q: "widget", pipeline: "coverage" }), deps);
    assert.deepEqual(exact.not_shown.coverage, { duplicate: 0, muted: 0, outside: CAP, capped: false });
    assert.doesNotMatch(String(notShown.searchLine(exact.not_shown, { pipeline: "coverage", ticker: null, range: exact.range, cap: CAP })), /counting stopped/);
  });
  await fixedClock(async () => {
    // q=TST matches TST's rows through their ticker only: the shown row, and its duplicate, which is counted.
    seq = 0;
    const env = freshEnv();
    const shownId = cov(env, { title: "Synthetic coverage item", seen: ago(3 * HOUR) });
    covGrade(env, shownId, { score: 75 });
    const dupId = cov(env, { title: "Synthetic coverage item again", seen: ago(2 * HOUR) });
    covGrade(env, dupId, { score: null, dup_of: String(shownId) });
    const r = await search.searchRows(env, new URLSearchParams({ q: "TST" }), deps);
    assert.deepEqual(r.results.map((x) => [x.item_id, x.hit]), [[shownId, "ticker"]]);
    assert.deepEqual(r.not_shown.coverage, { duplicate: 1, muted: 0, outside: 0, capped: false });
  });
});
