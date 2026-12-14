// The grader's full note (FULL_WHY): what the grader is shown and told never changes, and with FULL_WHY=off every
// view the note touches answers the bytes it answered before the note was kept.
//   FW-0: BASE below holds, for one synthetic fixture, the status and SHA-256 of every grader route's answer (both
//         submit answers among them, with notes of 300, 401, 1,200 and 9,000 characters), and of /v1/item,
//         /p/item, /v1/search and /p/search, with the SHA-256 of the SQL texts each view prepared. It was recorded
//         on the commit before the note was kept (FW_RECORD=1 prints a fresh record); later commits only compare.
//   FW-1: the grader routes answer the recorded bytes with FULL_WHY at any value and with LEDGER_RECORD=off; with
//         FULL_WHY off every view answers the recorded bytes and prepares the recorded SQL.
//   FW-6: with FULL_WHY on and no note kept, /v1/item is the recorded answer plus the new keys; /p/item is unchanged.
//   FW-8: with FULL_WHY on, Search is the recorded answer plus why_more on rows cut at 280 characters (and a link on
//         the page); with no cut row it answers the recorded bytes. Notes of exactly 280 characters and of one
//         more, on their own rows, pin where the cut starts.
// The Worker runs from a temp copy of worker/src whose bundle is synthetic: covered.json names TST, TS2 and TSTX only,
// aux-sources.json one synthetic source, and the relations and calendar bundles are empty, so a sync of the real
// bundle never changes these digests. Synthetic rows only (example.com, syn_* sources and run ids). Fixed clock
// (mock.timers, Date only) and a fixed crypto.randomUUID. Every request passes a ctx whose waitUntil promises are
// awaited. Portal pages hash their <main>. The four rubric routes carry the bundled rubric text, so they are
// compared across switch values, never stored.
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
// A synthetic grader note of exactly n characters (no leading or trailing space, so the squash keeps n).
function note(n, tag = "") {
  let s = "";
  for (let k = 1; s.length < n; k++) s += `Synthetic grader note ${tag}part ${k} on the widget order and its terms. `;
  return `${s.slice(0, n - 1)}.`;
}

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
  const it = { ticker: "TST", source_key: "syn_tst_news", title: `Synthetic coverage item ${n}`, seen: ago(3 * HOUR), state: "pending",
    excerpt: null, nm_rowid: 500 + n, ...over };
  const published = new Date(Date.parse(it.seen) - HOUR).toISOString();
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, NULL, NULL, ?, ?)`)
    .run(it.nm_rowid, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, it.title, published, it.seen, it.seen, it.state,
      it.excerpt, it.excerpt ? "ok" : null).lastInsertRowid);
}
function covGrade(env, itemId, over = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const g = { ticker: own, score: 72, run_id: "syn_run_prev", at: ago(2 * HOUR), why: "Synthetic why text", ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, ?, '["reason:material"]', 0.75, 1, NULL, ?)`)
    .run(itemId, g.ticker, g.run_id, g.score, band, g.why, g.at).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_aux_wire", title: `Synthetic aux item ${n}`, seen: ago(3 * HOUR), state: "pending", nm_rowid: 900 + n, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, ?, 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, NULL, NULL)`)
    .run(it.nm_rowid, it.source_key, `https://example.com/syn/aux/${n}`, it.title, ago(4 * HOUR), it.seen, it.seen, it.state).lastInsertRowid);
}
function auxGrade(env, itemId, score, band, why = "Synthetic aux why") {
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux_prev', 'Synthwing', NULL, ?, ?, ?, '[]', '["reason:material"]', 0.7, 1, NULL, ?)`)
    .run(itemId, score, band, why, ago(2 * HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, value, gradeId, at) => env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, grade_id, note, created_at) VALUES (?, ?, 'TST', ?, 'Synthetic label note', ?)").run(itemId, value, gradeId, at);

// The rows the item record and Search show: stored notes at the 400-character cap, cut by Search (over 280),
// and short; a cross-ticker grade at the cap; a regraded item; an aux note over 280; the same news row in
// both pipelines; and a search ("gadget") whose rows carry no note over 280.
function seedViews(env) {
  const c = {}, a = {};
  const one = (k, over, grade) => { c[k] = cov(env, over); if (grade) c[`g_${k}`] = covGrade(env, c[k], grade); return c[k]; };
  one("cap", { title: "Widget order for the synthetic fleet", seen: ago(5 * HOUR) }, { score: 91, why: note(400, "cap ") });
  c.g_capX = covGrade(env, c.cap, { ticker: "TS2", score: 70, why: note(400, "other ") });
  one("cut", { title: "Widget plant expansion", seen: ago(6 * HOUR) }, { score: 76, why: note(300, "cut ") });
  one("short", { title: "Widget webinar invitation", seen: ago(7 * HOUR) }, { score: 44, why: note(250, "short ") });
  one("regraded", { title: "Widget regraded story", seen: ago(2 * DAY) }, { score: 64, run_id: "syn_run_a", at: ago(2 * DAY), why: note(400, "old ") });
  c.g_regraded2 = covGrade(env, c.regraded, { score: 71, run_id: "syn_run_b", at: ago(DAY), why: note(120, "new ") });
  one("twin", { title: "Widget twin story", seen: ago(3 * DAY), nm_rowid: 7001 }, { score: 58, why: note(400, "twin ") });
  one("wait", { title: "Widget waiting note", seen: ago(HOUR) });
  one("gadget", { title: "Gadget supply note", seen: ago(8 * HOUR) }, { score: 81 });
  one("gadget2", { title: "Gadget pricing note", seen: ago(9 * HOUR) }, { score: 47 });
  label(env, c.cap, "high", c.g_cap, ago(MIN));
  const ax = (k, over, score, band, why) => { a[k] = aux(env, over); if (band) a[`g_${k}`] = auxGrade(env, a[k], score, band, why); return a[k]; };
  ax("long", { title: "Widget aux contract", seen: ago(5 * HOUR) }, 78, "digest", note(350, "aux "));
  ax("plain", { title: "Widget aux notice", seen: ago(6 * HOUR) }, 52, "borderline");
  ax("twin", { title: "Widget twin story", seen: ago(3 * DAY), nm_rowid: 7001 }, 30, "reject", note(400, "aux twin "));
  ax("gadget", { title: "Gadget aux note", seen: ago(7 * HOUR) }, 66, "borderline");
  return { c, a };
}

const ITEMS = (ids) => [["coverage", "cap", ids.c.cap], ["coverage", "cut", ids.c.cut], ["coverage", "regraded", ids.c.regraded],
  ["coverage", "twin", ids.c.twin], ["coverage", "wait", ids.c.wait], ["aux", "long", ids.a.long], ["aux", "twin", ids.a.twin]];
const SEARCHES = ["q=widget", "q=widget&sort=newest", "q=widget&sort=newest&limit=3", "q=widget&ticker=TST", "q=widget&pipeline=aux",
  "q=widget&pipeline=coverage&status=graded", "q=gadget", "q=gadget&sort=newest", "q=gadget&pipeline=aux", "q=nomatchword"];
// [key, path, role]: keys use symbolic ids, so they do not depend on the database.
function viewPaths(ids) {
  const out = [];
  for (const [kind, k, id] of ITEMS(ids)) {
    out.push([`/v1/item?kind=${kind}&id=<${k}>`, `/v1/item?kind=${kind}&id=${id}`, "app"]);
    out.push([`/p/item?kind=${kind}&id=<${k}>`, `/p/item?kind=${kind}&id=${id}`, null]);
  }
  for (const q of SEARCHES) out.push([`/v1/search?${q}`, `/v1/search?${q}`, "admin"]);
  for (const q of SEARCHES) out.push([`/p/search?${q}`, `/p/search?${q}`, null]);
  return out;
}

const mainOf = (text) => /<main>.*<\/main>/s.exec(text)?.[0] ?? text;
const freshEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, LABEL_REMOVE: "off", ...extra }); // LABEL_REMOVE=off: the base's label reads (label removal: test/label-remove.test.js)

// The item record gained parts after this recording: the document store's `documents` key and the cut record's `cuts`
// key, each with one metadata read. Each has its own tests. They are taken out before the digest, so the recording
// still pins every other byte and every statement the views prepared when it was made.
const LATER_KEYS = ["documents", "cuts"];
const LATER_READS = [/\bFROM doc_texts\b/, /\bFROM doc_cuts\b/];
function asRecorded(path, text) {
  if (!path.startsWith("/v1/item?")) return text;
  const record = JSON.parse(text);
  assert.equal(JSON.stringify(record), text, "the item record is compact JSON, so taking a key out changes nothing else");
  for (const key of LATER_KEYS) delete record[key];
  return JSON.stringify(record);
}

// Each view's answer and the SQL texts it prepared: { key: { status, text, sql } }.
async function viewAnswers(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const env = freshEnv(extra);
    const ids = seedViews(env);
    const cookie = await sessionCookie(env, NOW);
    const out = {};
    for (const [key, path, role] of viewPaths(ids)) {
      const spy = spyDb(env.DB);
      const e = { ...env, DB: spy };
      const portal = path.startsWith("/p/");
      const r = portal ? await send(e, "GET", path, undefined, null, { cookie, "sec-fetch-site": "same-origin" }) : await send(e, "GET", path, undefined, role);
      assert.equal(r.status, 200, `${key}: ${r.text.slice(0, 300)}`);
      out[key] = { status: r.status, text: portal ? mainOf(r.text) : `${r.ct}\n${r.cc}\n${asRecorded(path, r.text)}`,
        sql: spy.seen.filter((sql) => !LATER_READS.some((re) => re.test(sql))).join("\n;\n") };
    }
    return out;
  });
}
const viewDigests = (answers) => Object.fromEntries(Object.entries(answers).map(([k, r]) => [k, { body: `${r.status} ${sha(normalize(r.text))}`, sql: sha(r.sql) }]));

// --- Grader routes -------------------------------------------------------------------------------
const RUBRIC_ROUTES = ["/v1/rubric", "/v1/rubric/TST", "/v1/rubric/peers", "/v1/rubric/aux"];
const covFileGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
const auxFileGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract", why: "Synthetic aux reason",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });
// The coverage grades file: notes of 1,200, 300, 9,000 and 401 characters, a whitespace-heavy note of 903 raw
// characters that squashes to 768, a cross-ticker grade with a long note, and one refused grade.
function coverageFile(cid, ids, run = "syn_run_fw") {
  return { claim_id: cid, run_id: run, model: "syn-model", grades: [
    covFileGrade(ids[0], { why: note(1200, "a "), headline: "Synthetic headline for the first card", tag: "News" }),
    covFileGrade(`${ids[0]}#TSTX`, { score: 71, why: note(700, "x ") }),
    covFileGrade(ids[1], { score: 22, why: note(300, "b "), flags: ["reason:below_materiality"] }),
    covFileGrade(ids[2], { score: 64, why: note(9000, "c ") }),
    covFileGrade(ids[3], { score: 55, why: note(401, "d ") }),
    covFileGrade(ids[4], { score: 49, why: `${"Synthetic   spaced\n\n".repeat(45)}end` }),
    covFileGrade(ids[5], { score: 140, why: note(500, "e ") })] };
}
function auxFile(cid, ids, run = "syn_run_fw_aux") {
  return { claim_id: cid, run_id: run, model: "syn-model", grades: [
    auxFileGrade(ids[0], { why: note(400, "aux a "), headline: "Synthetic aux headline for one card", tag: "News" }),
    auxFileGrade(ids[1], { score: 28, band: "reject", why: note(401, "aux b "), flags: ["reason:noise"] }),
    auxFileGrade(ids[2], { score: 61, band: "borderline", why: note(300, "aux c ") })] };
}

let lastKept = null; // rows of grade_full_whys after the last graderAnswers run (null: no such table)
async function graderAnswers(extra = {}) {
  seq = 0;
  return fixedClock(async () => {
    const out = {};
    const env = freshEnv(extra);
    seedViews(env);
    for (const p of ["/v1/labels", "/v1/recent?ticker=TST", "/v1/recent?ticker=TST&days=1&limit=2", "/v1/recent?ticker=TS2", "/v1/aux/recent",
      "/v1/aux/recent?entity=Synthwing&days=1", "/v1/aux/labels", "/v1/stats", ...RUBRIC_ROUTES]) out[`GET ${p}`] = await send(env, "GET", p);
    out["POST /v1/replay/claim (none armed)"] = await send(env, "POST", "/v1/replay/claim", { limit: 5, run_id: "syn_run_idle_none" });

    const w = freshEnv(extra);
    const ids = Array.from({ length: 6 }, (_, k) => cov(w, { seen: ago((6 - k) * 20 * MIN) }));
    const auxIds = [aux(w, { seen: ago(3 * HOUR) }), aux(w, { seen: ago(2 * HOUR) }), aux(w, { seen: ago(HOUR) })];
    const claim = await send(w, "POST", "/v1/queue/claim", { limit: 10, run_id: "syn_run_fw", model: "syn-model" });
    out["POST /v1/queue/claim"] = claim;
    const file = coverageFile(JSON.parse(claim.text).claim_id, ids);
    out["POST /v1/grades"] = await send(w, "POST", "/v1/grades", file);
    out["POST /v1/grades (resubmitted)"] = await send(w, "POST", "/v1/grades", file);
    out["POST /v1/grades (admin)"] = await send(w, "POST", "/v1/grades", { grades: [covFileGrade(ids[5], { score: 62, why: note(800, "f ") })] }, "admin");
    const auxClaim = await send(w, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_fw_aux", model: "syn-model" });
    out["POST /v1/aux/claim"] = auxClaim;
    const af = auxFile(JSON.parse(auxClaim.text).claim_id, auxIds);
    out["POST /v1/aux/grades"] = await send(w, "POST", "/v1/aux/grades", af);
    out["POST /v1/aux/grades (resubmitted)"] = await send(w, "POST", "/v1/aux/grades", af);
    out["POST /v1/headlines/claim"] = await send(w, "POST", "/v1/headlines/claim", { limit: 10 });
    for (const p of ["/v1/recent?ticker=TST", "/v1/labels", "/v1/aux/recent", "/v1/stats"]) out[`GET ${p} (after the submits)`] = await send(w, "GET", p);
    lastKept = w.DB.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'grade_full_whys'")[0].n
      ? w.DB.rows("SELECT COUNT(*) AS n FROM grade_full_whys")[0].n : null;
    return out;
  });
}
const digestOf = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;
const graderDigests = (answers) => Object.fromEntries(Object.entries(answers).filter(([k]) => !RUBRIC_ROUTES.some((p) => k === `GET ${p}`))
  .map(([k, r]) => [k, digestOf(r)]));

// --- The record ----------------------------------------------------------------------------------
const BASE = {
 views: {
  "/v1/item?kind=coverage&id=<cap>": { body: "200 a3c7da03e456398d77f5c05978e3a332d17858972e87ab32bced7478fcee2b3b", sql: "925a254b84fd710bcb47b4d4cd8d828376e39e8ad13c4b04bfed28819a2a3cee" },
  "/p/item?kind=coverage&id=<cap>": { body: "200 de16669ebefead30ad94e8827175e577733a56887b3018ada7e89e099d5f7e25", sql: "0b300ec97c4ac38e01deb7a2d02406a2d0f7603d60848c30752c62c206370829" },
  "/v1/item?kind=coverage&id=<cut>": { body: "200 c28d23797fbb5c5747cc3887fc608522d07379539b529b5400316fd53bf46ba5", sql: "925a254b84fd710bcb47b4d4cd8d828376e39e8ad13c4b04bfed28819a2a3cee" },
  "/p/item?kind=coverage&id=<cut>": { body: "200 38d2a269718b3f6baf2be0571ce73e736b46b1bffcf566f2810acdd50a9ebbc5", sql: "0b300ec97c4ac38e01deb7a2d02406a2d0f7603d60848c30752c62c206370829" },
  "/v1/item?kind=coverage&id=<regraded>": { body: "200 c944418a9e999d1a7a21667e810b567c7e85e55d63995947674f6f2a62048ac6", sql: "925a254b84fd710bcb47b4d4cd8d828376e39e8ad13c4b04bfed28819a2a3cee" },
  "/p/item?kind=coverage&id=<regraded>": { body: "200 19ac4fe61f936abd135bce8fa5a3ac45941377acf5a994d431fbf3b84caf5a3a", sql: "0b300ec97c4ac38e01deb7a2d02406a2d0f7603d60848c30752c62c206370829" },
  "/v1/item?kind=coverage&id=<twin>": { body: "200 1a9d03e422d37cab40ea12b2ebd84d7198b8fa803e33fffa6f58fde92537fff4", sql: "3a42853fc43e440d61f7798b7dc3b1f6b5591b48c8c64d955295f736aff631dc" },
  "/p/item?kind=coverage&id=<twin>": { body: "200 29f348fdc4b4d50de44d1bcf8c6dd1ffe54e32fa60609badaeace37f2c41a6be", sql: "904d4e6f8d4b09b38f871363e5891a2621024cfe7c0c865aeb4138e1fd804c0d" },
  "/v1/item?kind=coverage&id=<wait>": { body: "200 66c9345dbf0ca50a434b8aae995638229039282e0c1bf884a8c8bb057f478738", sql: "925a254b84fd710bcb47b4d4cd8d828376e39e8ad13c4b04bfed28819a2a3cee" },
  "/p/item?kind=coverage&id=<wait>": { body: "200 f3e9ae831dcdd3ef4d4f49bfa778795d27732586b3568a79662e56656314f4b5", sql: "0b300ec97c4ac38e01deb7a2d02406a2d0f7603d60848c30752c62c206370829" },
  "/v1/item?kind=aux&id=<long>": { body: "200 23d901efc4dcb224cd4a95ed4f46111945f95df2d9b91afe023dee14d8648b1c", sql: "1d031d8797ca366a5ae520872cc8a58dd4ae0b7f1358d206b56b028590cb3943" },
  "/p/item?kind=aux&id=<long>": { body: "200 f3fa6674a03b38f08a2b220564707566fcced5b71a0e6d69d3db6d8f9eb2aff7", sql: "e5215f7eb974cd5d4d4f2bef73483339bb3a5c8d74dc9ce3675653d96461fd4c" },
  "/v1/item?kind=aux&id=<twin>": { body: "200 a4e7fab77c20834a9245afaf3b5a317a2db01916d7be3b35bef8429f41c8cb14", sql: "2f7e0f237b028e2db2c2de7effbc9a88a6b99b59d2165d6ff355364673047663" },
  "/p/item?kind=aux&id=<twin>": { body: "200 c184be3bfeaef56a53d971dcce6a409a5c3a15aca450701f58622e26f69d8dc0", sql: "67ea49c9e9a048d39d1f48bfc3e7dc8380b45f2c77db6c5ec12f5636958308b6" },
  "/v1/search?q=widget": { body: "200 2d03e3c3491afdf4a5f0717b9400d727a5e1f37a781e405fbc26364bf175ad9f", sql: "100b54a5109dd3e17f87d5af511b2b06037d327667d1748c56e8676f42815c41" },
  "/v1/search?q=widget&sort=newest": { body: "200 97e35adf7f469c65878f539e8ee69968d8a0a761de9577bd0ee64e6c50c3c920", sql: "07816f2b70ca72d3c7a4cbb4e9100cb18979c4487f1b625ac8d5aba90d58b232" },
  "/v1/search?q=widget&sort=newest&limit=3": { body: "200 aa4f3c6b58549dee74712e454431d66ea3af8720dc55015978c83dc9d30e5e0a", sql: "07816f2b70ca72d3c7a4cbb4e9100cb18979c4487f1b625ac8d5aba90d58b232" },
  "/v1/search?q=widget&ticker=TST": { body: "200 fdd26fe671d83c0e5bbb606cefeebe9c36cdbea041693ec573a15083e237f764", sql: "6740c7064fd37bf75f3ed052f4c8b3da4fd5c4f3038f970b5ec981af33f66a43" },
  "/v1/search?q=widget&pipeline=aux": { body: "200 a55e71279facc2651d1a8b12e57c7537f3ed6007195fb4c931dbdb20ddc0ee02", sql: "65760aece42abf089360c1b26950490527116ea8a366c9435aae047ae8e7d251" },
  "/v1/search?q=widget&pipeline=coverage&status=graded": { body: "200 9f71ed0a67814c4b0833cb0d8c2bae3d2510204f1fdb0641e88632c58bee8b97", sql: "3c14ce78fa67fe503f5d16bd05737d3c0a77122f673176418d13c545d0b8fecb" },
  "/v1/search?q=gadget": { body: "200 1d990691cfe803eabc2d5838b488876a8fd6d505f4f1f29a2c1549e08fc81d90", sql: "100b54a5109dd3e17f87d5af511b2b06037d327667d1748c56e8676f42815c41" },
  "/v1/search?q=gadget&sort=newest": { body: "200 b1c38e288585bfff06157e15e7f7aeae3fb9c215afe64ac1834ec39febb61490", sql: "07816f2b70ca72d3c7a4cbb4e9100cb18979c4487f1b625ac8d5aba90d58b232" },
  "/v1/search?q=gadget&pipeline=aux": { body: "200 e8260244c03b08d96e6528aa9f4a5d7adcd906968c34d9d8ce2095d8a7621625", sql: "65760aece42abf089360c1b26950490527116ea8a366c9435aae047ae8e7d251" },
  "/v1/search?q=nomatchword": { body: "200 0de67bffbb5d3685fc3c7c6f05fea8c0d9200ca62b865e317f5c867c7b26cfbf", sql: "16d7e6d859bb13fe284a3830b067e754d149559cb80a940333df40e18c438162" },
  "/p/search?q=widget": { body: "200 ff27ee0f91816af560d8aa9b4be81767be5122fb7fc96e6c38d1e276bdb3848a", sql: "d32ced16f46c634e1f9cfbe46355e3a1b5b976fd9f98eade4921d82241941efe" },
  "/p/search?q=widget&sort=newest": { body: "200 7068c1a61f851576809dd623bf977f38b4915a28ccdf31c4323276674bddd9a8", sql: "7494b00ab16a325c774568136a22c1c1e265868ea946b6c11dce7a63e783a957" },
  "/p/search?q=widget&sort=newest&limit=3": { body: "200 7a15ecaef9eaa8fc26452d3483734c46d19ad2802cb7f67108c725b54ce40a9a", sql: "7494b00ab16a325c774568136a22c1c1e265868ea946b6c11dce7a63e783a957" },
  "/p/search?q=widget&ticker=TST": { body: "200 b94d388fc2d993df2ec03488b285c1ca68f81ab383fa56b17882fe5bd69c0155", sql: "949e0514634881b46cb20ddb978183bce9eac4ed692315a0db24cc127ca4dc0f" },
  "/p/search?q=widget&pipeline=aux": { body: "200 b9fa7cbc7e2e75ce880a79bc21ceee256ca0aa0f0d80abaa54dda7b6ae96b417", sql: "e01f741fdf76f5122b32319eb6d99ec6c2c20d503613f302525a9b83f01d371c" },
  "/p/search?q=widget&pipeline=coverage&status=graded": { body: "200 c022c9f4ff34aba6a678353ac5a8a7b48139b8b22c0a833efd08e07e661b1bf7", sql: "f58824b557983688b88c62107c4f1b3f0a2167d61b4201bd44377697d4cde7a6" },
  "/p/search?q=gadget": { body: "200 beeb125bb1ce5a7c61f126c44d272537de0d853c44b992f8bb178688e0425125", sql: "d32ced16f46c634e1f9cfbe46355e3a1b5b976fd9f98eade4921d82241941efe" },
  "/p/search?q=gadget&sort=newest": { body: "200 39d05f66183bf14cb098f7bbe52213bfe0ffd041191d0538a5705ff14013da3d", sql: "7494b00ab16a325c774568136a22c1c1e265868ea946b6c11dce7a63e783a957" },
  "/p/search?q=gadget&pipeline=aux": { body: "200 48b9dd3156740f6192b88e46b0e6d6a9781ad524e6947b0bb7e9455dc6572f40", sql: "e01f741fdf76f5122b32319eb6d99ec6c2c20d503613f302525a9b83f01d371c" },
  "/p/search?q=nomatchword": { body: "200 4d93cb9e1b42be78bd72110eb2c0d0a4ed42bf9a924054d2ed3b6527ef83c94b", sql: "982cb7a741db6a847d0146281bea18108a16f5e085b236be93793a5323e444c1" },
 },
 grader: {
  "GET /v1/labels": "200 79554414d66442095a77b758bdb7d71a85d1a645d0ece681c59f55280a5e7d73",
  "GET /v1/recent?ticker=TST": "200 b594c8bf1bf54e6b9c0842d019f29d6395bebaf85ba9cb018a9be0c2371c9bd1",
  "GET /v1/recent?ticker=TST&days=1&limit=2": "200 d50c42bb9725452caa86eab0ca7ea9b3141ea65896801ea14a1fa67f96926f9d",
  "GET /v1/recent?ticker=TS2": "200 8a0ad3f519ccd1e2a6a4f8012162b36294ab49a95a5ad75c7557d991fd328078",
  "GET /v1/aux/recent": "200 5d6c23f6926ee2fd7cccab805f96646d518d3f84340160e5e8966e30aed26ce0",
  "GET /v1/aux/recent?entity=Synthwing&days=1": "200 6442d6a1b8f7ca4e240699d4f85669e206a43ee19540bcd89de808050cd478f1",
  "GET /v1/aux/labels": "200 94dc3b36674235da9884802cf9beceb4a84149772322034c68359f401d12508e",
  "GET /v1/stats": "200 ffe0c46336bbfb4ad9b3b22328786ee8c7b1d6739b714f6e03445a448ea8f78e",
  "POST /v1/replay/claim (none armed)": "200 23837a524723814032f66ce345bcff53a5b3624ccf1984ed4f917f701d07babb",
  "POST /v1/queue/claim": "200 96c87a5c34ef9bffb634f59c5fecb10252354652eb9d0676ac8898e64db8ef43",
  "POST /v1/grades": "200 55a9803e2b37e97acaa98278ce035f00abbe10e2d519efb8f975536aeefea5e7",
  "POST /v1/grades (resubmitted)": "200 58eb21fccec518085b98de5b9b5094d13d33bcbe109e22256b4ce5b3be0097a3",
  "POST /v1/grades (admin)": "200 a0fee06c8994c7c09b582ea7d833e0d6469b17fdc01d9db74af47f2d83537d95",
  "POST /v1/aux/claim": "200 7bdb105834de338164cf26f6c385c7d8aa2e80a6f45e7155614aff3996a14b45",
  "POST /v1/aux/grades": "200 c4c53a46cf61bfbbe7fd58ab5aa43d248140aba6a29444b020ed8cfd7709f775",
  "POST /v1/aux/grades (resubmitted)": "200 6c85a39882ec12722ca9ed40ce4a6193d733fe93bcf56120b00f1410578d9226",
  "POST /v1/headlines/claim": "200 e4db36776e8ada668db6e3ebc179442c5ea2d4292f391f1394f6db2178e7ab5e",
  "GET /v1/recent?ticker=TST (after the submits)": "200 82a0d0029126fddc08ca066b4e35f94b3ce87db42e83937d27ed62c5545faee6",
  "GET /v1/labels (after the submits)": "200 18e4cb141d1d4991afd7ec4d51fd8d0d26878a8dfbe03a8387f5cb6ff4fbc69d",
  "GET /v1/aux/recent (after the submits)": "200 7a1ceeca2b32725a66ace2c7b56bc46f1627326825e5984f558b9087f7aee11d",
  "GET /v1/stats (after the submits)": "200 b2d447547650cec24dcaf848717cd5cbc11fe46504f4ba95522ff41cb0b8ee56",
 },
};

test("FW-0: the recorded digests are the grader routes', the submit answers' and the views' answers before the full note was kept", async () => {
  const views = viewDigests(await viewAnswers({ FULL_WHY: "off" }));
  const grader = graderDigests(await graderAnswers({ FULL_WHY: "off" }));
  if (process.env.FW_RECORD === "1") console.log(JSON.stringify({ views, grader }, null, 1));
  assert.ok(Object.keys(BASE.views).length >= 30 && Object.keys(BASE.grader).length >= 18, "every view and grader route is recorded");
  assert.deepEqual(views, BASE.views);
  assert.deepEqual(grader, BASE.grader);
});

test("FW-1: every grader route and both submit answers answer the recorded bytes with FULL_WHY unset, off, on or any other value, and with LEDGER_RECORD=off", async () => {
  const rubric = (a) => Object.fromEntries(RUBRIC_ROUTES.map((p) => [p, digestOf(a[`GET ${p}`])]));
  const first = rubric(await graderAnswers({ FULL_WHY: "off" }));
  assert.equal(lastKept, 0, "FULL_WHY=off keeps no note");
  for (const extra of [{}, { FULL_WHY: "on" }, { FULL_WHY: "OFF" }, { FULL_WHY: " off " }, { FULL_WHY: "" }, { FULL_WHY: "1" },
    { LEDGER_RECORD: "off" }, { LEDGER_RECORD: "off", FULL_WHY: "on" }]) {
    const a = await graderAnswers(extra);
    const on = !/^off$/i.test(String(extra.FULL_WHY ?? "").trim()) && extra.LEDGER_RECORD !== "off";
    assert.equal(lastKept, on ? 6 : 0, `notes kept, ${JSON.stringify(extra)}`);
    const got = graderDigests(a);
    assert.deepEqual(Object.keys(got).sort(), Object.keys(BASE.grader).sort(), `the same routes, ${JSON.stringify(extra)}`);
    for (const [route, digest] of Object.entries(BASE.grader)) assert.equal(got[route], digest, `${route} ${JSON.stringify(extra)}`);
    assert.deepEqual(rubric(a), first, `the rubric routes, ${JSON.stringify(extra)}`);
  }
});

test("FW-1: with FULL_WHY off (any case or spacing) every view answers the recorded bytes and prepares the recorded SQL texts", async () => {
  for (const value of ["off", "OFF", " Off "]) {
    const got = viewDigests(await viewAnswers({ FULL_WHY: value }));
    assert.deepEqual(Object.keys(got).sort(), Object.keys(BASE.views).sort(), `the same views, FULL_WHY=${JSON.stringify(value)}`);
    for (const [view, digest] of Object.entries(BASE.views)) assert.deepEqual(got[view], digest, `${view} FULL_WHY=${JSON.stringify(value)}`);
  }
});

// --- FULL_WHY on: the views grow, nothing goes ---------------------------------------------------
const jsonOf = (r) => JSON.parse(r.text.split("\n").slice(2).join("\n"));
const dropKeys = (v, keys) => (Array.isArray(v) ? v.map((x) => dropKeys(x, keys))
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)).map(([k, x]) => [k, dropKeys(x, keys)])) : v);
const LINK = /<p class="meta"><a href="\/p\/item\?kind=(coverage|aux)&amp;id=\d+">Full note on the item page<\/a><\/p>/g;

test("FW-6: with FULL_WHY on and no note kept, /v1/item is the recorded answer plus why_full null on every grade and fullwhys ok; /p/item is the recorded page", async () => {
  const off = await viewAnswers({ FULL_WHY: "off" });
  for (const extra of [{}, { FULL_WHY: "on" }]) {
    const on = await viewAnswers(extra);
    for (const key of Object.keys(BASE.views).filter((k) => k.includes("/item?"))) {
      if (key.startsWith("/p/")) {
        assert.equal(`${on[key].status} ${sha(normalize(on[key].text))}`, BASE.views[key].body, key);
        continue;
      }
      const got = jsonOf(on[key]), want = jsonOf(off[key]);
      assert.equal(got.fullwhys, "ok", key);
      const grades = [...got.grades, ...(got.twin?.grades || [])];
      assert.ok(grades.length > 0 || key.includes("<wait>"), key);
      for (const g of grades) assert.equal(g.why_full, null, `${key} grade ${g.grade_id}`);
      assert.deepEqual(dropKeys(got, ["why_full", "fullwhys"]), want, `${key}: the recorded answer plus the new keys`);
      assert.equal(`${off[key].status} ${sha(normalize(off[key].text))}`, BASE.views[key].body, key);
      assert.equal((on[key].sql.match(/FROM grade_full_whys/g) || []).length, key.includes("<wait>") || key.includes("aux&id=<long>") ? 0 : 1,
        `${key}: one read when the record lists a coverage grade`);
    }
  }
});

test("FW-8: Search with FULL_WHY on flags why_more only on rows whose note is over 280 characters; with no cut row it answers the recorded bytes", async () => {
  const off = await viewAnswers({ FULL_WHY: "off" });
  const on = await viewAnswers({});
  // The seed's notes over 280 characters (search.js shows the first 280): cap, cut, twin; aux long and twin.
  const longNote = /^Synthetic grader note (cap|cut|twin|aux|aux twin) part 1 /;
  let flagged = 0;
  for (const q of SEARCHES) {
    const api = `/v1/search?${q}`, page = `/p/search?${q}`;
    const got = jsonOf(on[api]), want = jsonOf(off[api]);
    assert.deepEqual(dropKeys(got, ["why_more"]), want, `${api}: the recorded answer plus why_more`);
    assert.ok(!want.results.some((r) => "why_more" in r), `${api}: never with FULL_WHY off`);
    for (const r of got.results) {
      assert.equal(r.why_more, typeof r.why === "string" && longNote.test(r.why) ? 1 : undefined, `${api} item ${r.item_id}`);
    }
    const cut = got.results.filter((r) => r.why_more === 1);
    flagged += cut.length;
    // The page: the recorded page plus one link under each cut card, to that card's item page.
    assert.equal(on[page].text.replace(LINK, ""), off[page].text, `${page}: the recorded page plus the links`);
    assert.deepEqual([...on[page].text.matchAll(LINK)].map((m) => m[0]),
      cut.map((r) => `<p class="meta"><a href="/p/item?kind=${r.pipeline}&amp;id=${r.item_id}">Full note on the item page</a></p>`), page);
    for (const key of [api, page]) {
      if (!cut.length) assert.equal(`${on[key].status} ${sha(normalize(on[key].text))}`, BASE.views[key].body, `${key}: no cut row, the recorded bytes`);
    }
    if (/gadget|nomatchword/.test(q)) assert.equal(cut.length, 0, `${q}: no cut row`);
    else if (!q.includes("limit=3")) assert.ok(cut.length > 0, `${q}: a cut row`);
  }
  assert.ok(flagged >= 10, `rows flagged: ${flagged}`);
});

test("FW-8: why_more starts one character past 280: a stored note of exactly 280 is shown whole, one a character longer is cut (coverage and aux)", async () => {
  seq = 0;
  await fixedClock(async () => {
    // Its own rows (the recorded seed is untouched): notes of exactly 280 characters and of one more, in each pipeline.
    const SHOWN = 280; // search.js shows the first 280 characters of a note
    const env = freshEnv();
    const at = {}, over = {};
    at.coverage = cov(env, { title: "Sprocket order at the boundary", seen: ago(2 * HOUR) });
    covGrade(env, at.coverage, { why: note(SHOWN, "edge ") });
    over.coverage = cov(env, { title: "Sprocket order past the boundary", seen: ago(3 * HOUR) });
    covGrade(env, over.coverage, { why: note(SHOWN + 1, "edge ") });
    at.aux = aux(env, { title: "Sprocket aux at the boundary", seen: ago(4 * HOUR) });
    auxGrade(env, at.aux, 61, "borderline", note(SHOWN, "aux edge "));
    over.aux = aux(env, { title: "Sprocket aux past the boundary", seen: ago(5 * HOUR) });
    auxGrade(env, over.aux, 62, "borderline", note(SHOWN + 1, "aux edge "));

    const api = await send(env, "GET", "/v1/search?q=sprocket", undefined, "admin");
    assert.equal(api.status, 200, api.text);
    const results = JSON.parse(api.text).results;
    const row = (p, id) => results.find((r) => r.pipeline === p && r.item_id === id);
    for (const p of ["coverage", "aux"]) {
      assert.equal(row(p, at[p]).why.length, SHOWN, `${p}: a note of exactly ${SHOWN} characters is shown whole`);
      assert.equal("why_more" in row(p, at[p]), false, `${p}: exactly ${SHOWN} characters, no why_more`);
      assert.equal(row(p, over[p]).why.length, SHOWN, `${p}: a note one character longer is shown cut`);
      assert.equal(row(p, over[p]).why_more, 1, `${p}: one character over, why_more`);
    }
    const page = await send(env, "GET", "/p/search?q=sprocket", undefined, null, { cookie: await sessionCookie(env, NOW), "sec-fetch-site": "same-origin" });
    assert.equal(page.status, 200);
    assert.deepEqual([...mainOf(page.text).matchAll(LINK)].map((m) => [m[1], Number(m[0].match(/id=(\d+)/)[1])]).sort(),
      [["aux", over.aux], ["coverage", over.coverage]], "one link, under each card whose note is one character over only");
  });
});
