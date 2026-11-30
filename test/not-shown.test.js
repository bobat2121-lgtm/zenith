// "Not shown here" counts on the Company page and Search (NOT_SHOWN, default on).
//   NS-0: BASE below holds, for one synthetic fixture, the status and SHA-256 of /v1/company,
//         /p/c/TST, /v1/search and /p/search (best, newest, ticker scope, aux and more), with the
//         SHA-256 of the SQL texts each prepared, and of the grader routes. It was recorded on the
//         commit before the counts existed (NS_RECORD=1 prints a fresh record); later commits only
//         compare.
// The Worker runs from a temp copy of worker/src whose bundle is synthetic: covered.json names TST
// and TS2 only, aux-sources.json one synthetic source, and the relations and calendar bundles are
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
const freshEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, ...extra });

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
  "/v1/company?ticker=TST": { body: "200 e64eaac272e8fe30e91f47a4c435999bd08c5a6ed5f70c524ff9824a0d2adca9", sql: "8b64de432b079d6fdc9637369df88d85d67b8393a6f46326f25f266c0e975333" },
  "/v1/company?ticker=TST&days=7": { body: "200 9a3bacc30369dc5c5e4fe59f1e500e9fc15ddcfb85da7ee7fbefd3d529f202ee", sql: "8b64de432b079d6fdc9637369df88d85d67b8393a6f46326f25f266c0e975333" },
  "/v1/company?ticker=TST&section=own": { body: "200 44bf06cfa72a402457e6383ac666cd11a4a712b669f78e02d4363d624d8d63ff", sql: "8b64de432b079d6fdc9637369df88d85d67b8393a6f46326f25f266c0e975333" },
  "/v1/company?ticker=TS2": { body: "200 5879dd212471cc79a70f7bbf7d2e24f98722cec0ea2efea88f3f8633adadd712", sql: "92a192bfe36138195402cbf1733c33e21328e41cba673f17408f5b1e3c6e0c0f" },
  "/p/c/TST": { body: "200 8e1be09fe4869a586868071b8c67ac5315384ec7c7f2a19f18a53d05b8e6b5fe", sql: "c3603a62a4992df0c0dd5e4992b2158838361c3a37710a6c504e31feeb06a4ac" },
  "/p/c/TST?days=7": { body: "200 72a9650bf24c5f647b4d4428ab93a2cae6a4b1d726be79a609137c4b0fddc635", sql: "c3603a62a4992df0c0dd5e4992b2158838361c3a37710a6c504e31feeb06a4ac" },
  "/p/c/TST?section=own": { body: "200 4dd06133a453c52315e7784a299fb0470af7707977b3576b921bc95c72cea4b5", sql: "c3603a62a4992df0c0dd5e4992b2158838361c3a37710a6c504e31feeb06a4ac" },
  "/p/c/TS2": { body: "200 4bedbb29f0bb5ec9e733a773128f424416d26e552b90ecd7105f9b08c7c3a706", sql: "6dea2dd192f6640a15c80703535d1386b01131944d3b76ad9bab3590584a546e" },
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
  "/p/search?q=widget": { body: "200 836b739dddaaeca2d2d95e83962e5736a7dd0b069e285709fff606fd2d5a7584", sql: "0bc2ad279a29d4ca6b2dd36c362ef05fbcfbb4e0106ae4b4f2e5bde8700071f1" },
  "/p/search?q=widget&sort=newest": { body: "200 89a21c5e5cb00266c46f4f98069cc0f8cbafaeb5b7d4e5ccf7bb15d96fd1c7e4", sql: "dc4460d1051058a2535eb275699f126dd1cba12ffa318982bc28b3d2df0f6a93" },
  "/p/search?q=widget&sort=newest&limit=3": { body: "200 d4467b52363ab4d035ed68398d53fb5caac9e5d0d56beee53d83d70538971a73", sql: "dc4460d1051058a2535eb275699f126dd1cba12ffa318982bc28b3d2df0f6a93" },
  "/p/search?q=widget&ticker=TST": { body: "200 6825cde9d08eb9707d7ef1882c688c828c6c63c126b99f83f57d3d66017471a5", sql: "67deff250e9ad8c65e3400ac5e3cd7f5d94dca7c2ecd6895442f65ad1e7c7e32" },
  "/p/search?q=widget&pipeline=aux": { body: "200 3deb7e662792dc317cadbc32ba24e0fdfe4924a9986ce9f9a971da7922480ce1", sql: "92b613a96704926478a3e5538e7a4513cda43081b109acf6852318a757971d09" },
  "/p/search?q=widget&pipeline=coverage&status=graded": { body: "200 02e9e11652222bb813d96240e9a15b62f7f0b66a222c9bdb15076ff4d5ceb647", sql: "8d6ec22870baf214797ad86589ba92ad666fc74d9cd5e8a25c27f4c8c57ae6f1" },
  "/p/search?q=widget&source=syn_tst_news": { body: "200 6a05e3dbcdacaf4fe83f071bf7c33b352fc6f316e01d7f9af405d77f824259ab", sql: "3b14e7dc16a92ce301f1aa08d8ea20f507ded5e3d83064d2b175ab8ee15f8a6d" },
  "/p/search?q=widget&entity=synthwing": { body: "200 ccfe06164b7e2b33695bfd3502fb230fd09a93e755fad89ce2e0aa227ec74ae7", sql: "aa464871c36f57f6b0fcc82a56631d40195aef3b484bf49f8ee7c1b1d2090a4c" },
  "/p/search?q=widget&range=90d": { body: "200 a5d7da38988b757c92c009ca6a94927320a03d59ffc8407b9d84dff84dbd55f0", sql: "0bc2ad279a29d4ca6b2dd36c362ef05fbcfbb4e0106ae4b4f2e5bde8700071f1" },
  "/p/search?q=%22widget%20plant%22": { body: "200 d50c967420d2838b0f2bcef9d97f1ab017bfc8c7b8bba3051aea687183ed7c5f", sql: "0bc2ad279a29d4ca6b2dd36c362ef05fbcfbb4e0106ae4b4f2e5bde8700071f1" },
  "/p/search?q=nomatchword": { body: "200 bbdcfcc729cf4dd39be1220980fb859182a08c79dbb213f68d0205e67cff481e", sql: "80860651fe305b2f0ca7174ad58d7e97c41cbc85a6ac5b86ee1c60dec2116920" },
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
  const views = await viewDigests({ NOT_SHOWN: "off" });
  const grader = graderDigests(await graderAnswers({ NOT_SHOWN: "off" }));
  if (process.env.NS_RECORD === "1") console.log(JSON.stringify({ views, grader }, null, 1));
  assert.ok(Object.keys(BASE.views).length >= 30 && Object.keys(BASE.grader).length >= 12, "every view and grader route is recorded");
  assert.deepEqual(views, BASE.views);
  assert.deepEqual(grader, BASE.grader);
});
