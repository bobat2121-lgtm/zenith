// The owner's 1-100 grade on portal cards (OWNER_GRADES exactly "on"; off when unset).
//  PG-0: the off-state record. test/fixtures/portal-grade-off.json holds, recorded on the commit before any
//        grade control (PG_RECORD=1 writes it): the status and SHA-256 of the full document of every listed
//        page, and the status, body and prepared SQL texts of every listed label POST (JSON and form), with
//        the rows they store. Every later test compares against it.
//  PG-1: switch off (unset or not exactly "on"): every recorded entry is equal and no page holds a grade control.
//  PG-2: itemCard with grade null and page with owner false are byte-equal to the calls without them.
//  PG-3: on: one grade form per card, posting to its kind's route, with the zones of GET /v1/scale; the owner
//        style, script and help once per page with cards (Industry, Rare and Today's duplicates shown on their
//        own included, on extra seeded rows); a page without cards keeps its bytes.
//  PG-4: parseLabelBody without the owner option is main's; with it a grade keeps owner_score.
//  PG-5: on: a grade through the portal answers as the /v1 route does; a native form lands on its return path.
//  PG-6: off: a grade alone is main's label 400 with no statement; a label with a grade saves the label alone.
//  PG-7: escaping. PG-8: the import rule. PG-9: raise only. PG-10: no zones, no control, the same bytes.
//  PG-11: a grade under an earlier higher one is a new row, and Today never places the card under Claude's score.
// Synthetic rows only (TST, TS2, example.com, syn_* sources and keys). A fixed clock and randomUUID; the
// page nonce is written as NONCE before hashing. The pages run on a temp copy of worker/src in which
// company.js reads a synthetic covered map (TST, TS2), so the Company page has cards; Competitors,
// Industry and Rare finds read synthetic relations.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sessionEnv, sessionCookie, ORIGIN, UA, TOKENS } from "./helpers/portal.js";
import { buildRelations } from "../scripts/build-relations.mjs";

const SRC = new URL("../worker/src/", import.meta.url);
const FIXTURE = new URL("./fixtures/portal-grade-off.json", import.meta.url);
const RECORD = process.env.PG_RECORD === "1";
const SYN_COVERED = { tickers: ["TST", "TS2"], sources: { syn_tst: "TST", syn_ts2: "TS2" }, counterparty: {}, records: [], channels: {}, media_accounts: {} };

// A temp copy of worker/src (JSON imports rewritten as test/helpers/portal.js does). company.js reads
// SYN_COVERED; `patch` maps a file name to a function editing its text.
async function loadPatched(patch = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zenith-pgrade-"));
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    let code = readFileSync(new URL(f, SRC), "utf8");
    if (f === "company.js") {
      const line = 'import COVERED from "./covered.json";';
      assert.ok(code.includes(line), "company.js reads covered.json");
      code = code.replace(line, `const COVERED = ${JSON.stringify(SYN_COVERED)};`);
    }
    code = code.replace(/from\s+"\.\/([^"]+\.json)"/g, (m, rel) => `from "${new URL(rel, SRC).href}" with { type: "json" }`);
    if (patch[f]) code = patch[f](code);
    writeFileSync(join(dir, f), code);
  }
  const imp = (name) => import(pathToFileURL(join(dir, name)).href);
  const index = await imp("index.js");
  const { loadRelations } = await imp("relations.js");
  return { worker: index.default, imp, portalMod: await imp("portal.js"), viewsPage: await imp("views-page.js"), MUTED_SQL: (await imp("tuning.js")).MUTED_SQL,
    viewOpts: () => ({ rel: synRel(loadRelations), aux: synAux }) };
}

// --- Synthetic relations (the views-page.test.js shapes) -------------------------------------------------
const TICKERS = ["TST", "TS2"];
const synAux = {
  sources: {
    syn_rival: { entity: "syn_rival", name: "Syn Rival", status: "private" },
    syn_widget: { entity: "syn_widget", name: "Syn Widget", status: "private" },
  },
  exclude: {},
};
const synCovered = { tickers: TICKERS, sources: { syn_tst: "TST" }, counterparty: { syn_rival: { role: "rival", affects: ["TST"] } }, records: [] };
const synBuilt = buildRelations({
  peers: [{ key: "syn_widget", name: "Syn Widget", status: "private", reads_through: [{ ticker: "TST", direction: "−" }] }],
  keyAccounts: { TST: [], TS2: [] }, rivals: {}, tickers: TICKERS, auxKeys: Object.keys(synAux.sources),
});
const synRel = (loadRelations) => loadRelations({ relations: synBuilt.relations, version: "rel-test", covered: synCovered, aux: synAux,
  match: { TST: { terms: ["Testco"], accounts: [] }, TS2: { terms: ["Testtwo"], accounts: [] } }, industry: {}, isRecordSource: (k) => k.startsWith("edgar_") });

const W = await loadPatched();

// --- Clock and fixture --------------------------------------------------------------------------------------
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

// Runs fn with the clock and randomUUID fixed, and M's Competitors, Industry and Rare pages on the synthetic relations.
async function frozen(fn, M = W) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  const { VIEWS } = M.portalMod;
  const views = { ...VIEWS };
  const opts = M.viewOpts();
  VIEWS.competitors = (vctx) => M.viewsPage.competitorsPage(vctx, opts);
  VIEWS.industry = (vctx) => M.viewsPage.industryPage(vctx, opts);
  VIEWS.rare = (vctx) => M.viewsPage.rarePage(vctx, opts);
  try { return await fn(); } finally { Object.assign(VIEWS, views); uuid.mock.restore(); mock.timers.reset(); }
}

let serial = 0;
function item(env, over = {}) {
  const n = ++serial;
  const it = { ticker: "TST", source_key: "syn_tst", role: null, title: `Synthetic grade card ${n}`, nm_first_seen: ago(HOUR + n * MIN), url: `https://example.com/pg/${n}`, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, ?)`)
    .run(700_000 + n, it.source_key, it.ticker, it.url, it.title, it.nm_first_seen, it.nm_first_seen, it.nm_first_seen, it.role)
    .lastInsertRowid);
}
function grade(env, itemId, score) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, own, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function label(env, itemId, lbl, at, owner = null) {
  const row = env.DB.db.prepare("SELECT ticker, grade_id FROM items WHERE id = ?").get(itemId);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, ?, ?, ?, ?, ?)")
    .run(itemId, lbl, row.ticker, row.grade_id ?? null, at, owner);
}
function aux(env, over = {}) {
  const n = ++serial;
  const it = { source_key: "syn_widget", entity_key: "syn_widget", entity_name: "Syn Widget", nm_first_seen: ago(HOUR + n * MIN), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(750_000 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/pga/${n}`, `Synthetic grade aux card ${n}`, it.nm_first_seen,
      it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
function auxGrade(env, itemId, score) {
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Syn Widget', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}

// One fixture for every page: coverage cards in each band (one owner-graded, one labelled, one waiting),
// a rival card for Competitors, and aux cards.
function seed(extra = {}) {
  serial = 0;
  const env = sessionEnv(extra);
  const c = {}, a = {};
  const add = (k, over, score) => { c[k] = item(env, over); if (score !== undefined) grade(env, c[k], score); return c[k]; };
  add("c92", {}, 92);
  add("c75", {}, 75);
  add("c60", {}, 60); label(env, c.c60, "medium", ago(30 * MIN), 85);
  add("c66", {}, 66); label(env, c.c66, "low", ago(35 * MIN));
  add("c45", {}, 45);
  add("c20", {}, 20);
  add("cTs2", { ticker: "TS2", source_key: "syn_ts2" }, 71);
  add("rival", { source_key: "syn_rival", role: "rival" }, 72);
  add("waiting", {});
  const addA = (k, over, score) => { a[k] = aux(env, over); if (score !== undefined) auxGrade(env, a[k], score); return a[k]; };
  addA("a72", {}, 72);
  addA("a58", {}, 58);
  addA("rival", { source_key: "syn_rival", entity_key: "syn_rival", entity_name: "Syn Rival" }, 77);
  return { env, c, a };
}

// --- Requests -----------------------------------------------------------------------------------------------
const nonceOf = (res) => (/'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") || "") || [])[1] || null;
// The favicon line was added to every page head after these pages were recorded; it is taken out
// before comparing, so the recording still pins every other byte (portal-static.test.js checks the line).
const FAVICON = "\n<link rel=\"icon\" type=\"image/png\" sizes=\"32x32\" href=\"/s/icon-32.png\">";
// The icon links gained a ?v=<hash> after these pages were recorded; it is taken out too.
const ICON_V = /(\/s\/icon-(?:180|32)\.png)\?v=[0-9a-f]{8}/g;
const normNonce = (text, nonce) => (nonce ? text.split(nonce).join("NONCE") : text).replace(ICON_V, "$1").split(FAVICON).join("");

// A page through portal.js as index.js calls it, with the synthetic universe.
async function openPage(env, path, depsOver = {}, M = W) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await M.portalMod.portal(req, env, new URL(req.url), { tickers: TICKERS, muted: M.MUTED_SQL, now: () => NOW,
    feedback: () => null, auxFeedback: () => null, recsOn: false, ...depsOver });
  return { status: res.status, text: normNonce(await res.text(), nonceOf(res)) };
}

// A D1 wrapper keeping every prepared SQL text.
function spy(db) {
  const seen = [];
  return { seen, db: db.db, exec: (s) => db.exec(s), prepare: (sql) => { seen.push(sql); return db.prepare(sql); }, batch: (s) => { seen.push("batch"); return db.batch(s); } };
}

// A label POST through the Worker (index.js wires the portal), JSON or a native form.
async function postLabel(env, path, body, type, M = W) {
  const cookie = await sessionCookie(env, NOW);
  const headers = { cookie, origin: ORIGIN };
  let payload;
  if (type === "form") {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(Object.entries({ ...body, return: "/p/today" }).map(([k, v]) => [k, String(v)])).toString();
  } else {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await M.worker.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers, body: payload }), env);
  const text = normNonce(await res.text(), nonceOf(res));
  const json = (res.headers.get("content-type") || "").startsWith("application/json");
  return { status: res.status, location: res.headers.get("location"), body: json ? text : text ? `sha256:${sha(text)}` : "" };
}

const PAGES = (c, a) => ["/p/today", "/p/today?range=14d", "/p/c/TST", `/p/item?kind=coverage&id=${c.c75}`, `/p/item?kind=aux&id=${a.a72}`,
  "/p/search?q=Synthetic", "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive", "/p/recs"];
const PAGE_KEYS = ["/p/today", "/p/today?range=14d", "/p/c/TST", "/p/item?kind=coverage&id=<c75>", "/p/item?kind=aux&id=<a72>",
  "/p/search?q=Synthetic", "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive", "/p/recs"];

// pages(extra, depsOf, M, more) -> { out: { key: { status, sha } }, docs: { key: document }, env, c, a }.
// more(env, c): rows added after the shared seed (never for the off record).
async function pages(extra = {}, depsOf = () => ({}), M = W, more = null) {
  return frozen(async () => {
    const { env, c, a } = seed(extra);
    if (more) more(env, c);
    const out = {}, docs = {};
    const paths = PAGES(c, a);
    for (let i = 0; i < paths.length; i++) {
      const r = await openPage(env, paths[i], depsOf(env), M);
      out[PAGE_KEYS[i]] = { status: r.status, sha: sha(r.text) };
      docs[PAGE_KEYS[i]] = r.text;
    }
    return { out, docs, env, c, a };
  }, M);
}

// The label bodies: label only, label with its own owner_score, label with another one, owner_score alone, owner_score "".
const BODIES = {
  coverage: (id) => [{ item_id: id, label: "medium", ticker: "TST" }, { item_id: id, label: "medium", owner_score: 85, ticker: "TST" },
    { item_id: id, label: "high", owner_score: 20, ticker: "TST" }, { item_id: id, owner_score: 85, ticker: "TST" }, { item_id: id, owner_score: "", ticker: "TST" }],
  aux: (id) => [{ item_id: id, label: "medium" }, { item_id: id, label: "medium", owner_score: 85 }, { item_id: id, label: "high", owner_score: 20 },
    { item_id: id, owner_score: 85 }, { item_id: id, owner_score: "" }],
};
const ROUTE = { coverage: "/p/api/feedback", aux: "/p/api/aux-feedback" };

// posts(extra) -> { "<kind> <type>": { answers: [{ status, location, body, sql }], rows } }
async function posts(extra = {}) {
  const out = {};
  for (const kind of ["coverage", "aux"]) {
    for (const type of ["json", "form"]) {
      out[`${kind} ${type}`] = await frozen(async () => {
        const { env: base, c, a } = seed(extra);
        const raw = base.DB;
        const db = spy(raw);
        const env = { ...base, DB: db };
        const answers = [];
        for (const body of BODIES[kind](kind === "coverage" ? c.c75 : a.a72)) {
          db.seen.length = 0;
          const r = await postLabel(env, ROUTE[kind], body, type);
          answers.push({ ...r, sql: [...db.seen] });
        }
        const rows = {
          feedback: raw.db.prepare("SELECT * FROM feedback ORDER BY id").all().map((r) => ({ ...r })),
          aux_feedback: raw.db.prepare("SELECT * FROM aux_feedback ORDER BY id").all().map((r) => ({ ...r })),
          audit_log: raw.db.prepare("SELECT * FROM audit_log ORDER BY id").all().map((r) => ({ ...r })),
        };
        return { answers, rows };
      });
    }
  }
  return out;
}

const loadFixture = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

test("PG-0: the off-state record: every listed page and label POST answers as recorded", async () => {
  const got = { pages: (await pages()).out, posts: await posts() };
  if (RECORD) {
    writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
    return;
  }
  assert.ok(existsSync(FIXTURE), "the off-state fixture is recorded");
  const want = loadFixture();
  assert.deepEqual(got.pages, want.pages);
  assert.deepEqual(got.posts, want.posts);
});

// --- The grade control ----------------------------------------------------------------------------------------
const { ownerGradesOn } = await W.imp("owner-grades.js");
const { ownerScale, gradeHelp } = await W.imp("portal-grade.js");
const { itemCard, html } = await W.imp("portal-html.js");
const { page } = await W.imp("portal-shell.js");
const { parseLabelBody, MOBILE_LABELS } = await W.imp("mobile.js");

const OFF_VALUES = [undefined, "off", "ON", " on", ""];
const withSwitch = (v) => (v === undefined ? {} : { OWNER_GRADES: v });
// The deps index.js passes for the switch: ownerOn is owner-grades.js ownerGradesOn(env).
const indexDeps = (env) => ({ ownerOn: ownerGradesOn(env) });
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const count = (text, needle) => text.split(needle).length - 1;
const HELP = "How your 1-100 grade works";
// The cards drawn by itemCard: each holds one label form.
const cardsOf = (doc) => [...doc.matchAll(/<article class="card( aux)?" id="([ai])(\d+)">([\s\S]*?)<\/article>/g)]
  .filter((m) => m[4].includes('<form class="lbl"')).map((m) => ({ aux: m[1] === " aux", id: Number(m[3]), text: m[4] }));
const scriptsOf = (doc) => [...doc.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]);

test("PG-1: with OWNER_GRADES unset, off, ON, \" on\" or \"\", every recorded page and label POST is equal, and no page holds a grade control", async () => {
  if (RECORD) return;
  const want = loadFixture();
  for (const v of OFF_VALUES) {
    const got = await pages(withSwitch(v), indexDeps);
    assert.deepEqual(got.out, want.pages, `pages OWNER_GRADES=${JSON.stringify(v)}`);
    for (const [k, doc] of Object.entries(got.docs)) {
      assert.ok(!doc.includes("ograde") && !doc.includes(".ogr{") && !doc.includes(HELP), `${k} OWNER_GRADES=${JSON.stringify(v)}`);
    }
    assert.deepEqual(await posts(withSwitch(v)), want.posts, `posts OWNER_GRADES=${JSON.stringify(v)}`);
  }
});

// The S12 hostile row (test/portal-shell.test.js).
const HOSTILE = {
  id: 7, ticker: "TST", grade_ticker: 'X"><b>', title: `<img src=x onerror=alert(1)>"'&`, url: "javascript:alert(1)",
  why: "</style><script>alert(1)</script>", note_hook: "<i>hook</i>", source_key: 'src"key', score: 91, band: "lead",
  event_type: "<svg onload=x>", nm_first_seen: new Date(NOW).toISOString(), label: "high",
};

test("PG-2: itemCard with grade null and page with owner false are byte-equal to the calls without them", () => {
  for (const kind of ["coverage", "aux"]) {
    const row = kind === "aux" ? { ...HOSTILE, entity_name: '"><img src=x onerror=alert(2)>' } : HOSTILE;
    const opts = { kind, now: NOW, returnTo: "/p/c/TST", extra: { badges: ["<b>badge</b>"], meta: ['"><script>m</script>'] } };
    assert.equal(String(itemCard(row, { ...opts, grade: null })), String(itemCard(row, opts)), kind);
    assert.equal(String(itemCard(row, { ...opts, grade: undefined })), String(itemCard(row, opts)), kind);
  }
  for (const args of [{ title: "Today", active: "today", body: html`<p>x</p>`, nonce: "n", mode: "session" },
    { title: "Sign in", body: html`<p>y</p>`, nonce: "n", bare: true }, { title: "Brief", active: "brief", body: "", nonce: "n", mode: "access", recs: true }]) {
    assert.equal(page({ ...args, owner: false }), page(args));
    assert.equal(page({ ...args, owner: "true" }), page(args), "only owner === true adds the owner style and script");
  }
});

// Each card's expected opening value: Today rows carry the latest owner_score (OWNER_GRADES=on); other views do not.
function expectedValue(env, card, today) {
  const [items, grades] = card.aux ? ["aux_items", "aux_grades"] : ["items", "grades"];
  const score = env.DB.db.prepare(`SELECT g.score FROM ${items} i LEFT JOIN ${grades} g ON g.id = i.grade_id WHERE i.id = ?`).get(card.id)?.score ?? null;
  const owner = today && !card.aux ? env.DB.db.prepare("SELECT owner_score FROM feedback WHERE item_id = ? ORDER BY id DESC LIMIT 1").get(card.id)?.owner_score ?? null : null;
  return { score, v: Math.min(100, Math.max(1, owner ?? score ?? 50)) };
}

async function scaleJson(env) {
  const r = await W.worker.fetch(new Request(`${ORIGIN}/v1/scale`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  assert.equal(r.status, 200);
  return r.json();
}

const isOwnerScore = (s) => Number.isInteger(s) && s >= 1 && s <= 100;

// Every card of one page with the switch on: one grade form posting to its kind's route, the scale's zones, its
// value, its zone line and Match Claude only for a score 1-100; the owner script, help and style once.
function assertGraded(doc, key, env, scale) {
  const cards = cardsOf(doc);
  assert.ok(cards.length >= 1, `${key} has cards`);
  for (const card of cards) {
    const where = `${key} ${card.aux ? "a" : "i"}${card.id}`;
    assert.equal(count(card.text, '<form class="ograde"'), 1, where);
    const endpoint = card.aux ? "/p/api/aux-feedback" : "/p/api/feedback";
    assert.match(card.text, new RegExp(`<form class="ograde" method="post" action="${endpoint}" data-endpoint="${endpoint}" data-item="${card.id}"`), where);
    assert.ok(card.text.indexOf('<form class="lbl"') < card.text.indexOf('<form class="ograde"'), `${where}: under the label form`);
    const { score, v } = expectedValue(env, card, key.startsWith("/p/today"));
    assert.match(card.text, new RegExp(`<input type="number" name="owner_score" min="1" max="100" step="1" value="${v}" inputmode="numeric" required>`), where);
    const zones = scale[card.aux ? "aux" : "coverage"];
    const opts = [...card.text.matchAll(/<option value="(\d+)" label="([^"]*)" data-does="([^"]*)">/g)];
    assert.deepEqual(opts.map((m) => Number(m[1])), zones.map((z) => z.lo), `${where}: the zone starts of /v1/scale`);
    assert.deepEqual(opts.map((m) => unesc(m[2])), zones.map((z) => `${z.label} ${z.lo}-${z.hi}`), where);
    assert.deepEqual(opts.map((m) => unesc(m[3])), zones.map((z) => z.does), where);
    const z = zones.find((x) => x.lo <= v && v <= x.hi);
    assert.equal(unesc(/<p class="zl">([^<]*)<\/p>/.exec(card.text)[1]), `${z.label} ${z.lo}-${z.hi}: ${z.does}`, where);
    assert.equal(card.text.includes('data-v="match"'), isOwnerScore(score), `${where}: Match Claude only with a score 1-100`);
    if (isOwnerScore(score)) assert.ok(card.text.includes(`Match Claude (${score})</button>`), where);
  }
  assert.equal(scriptsOf(doc).length, 2, `${key}: the owner script once`);
  assert.ok(scriptsOf(doc)[1].includes("form.ograde"), key);
  assert.equal(count(doc, HELP), 1, `${key}: the help once`);
  assert.equal(count(doc, "<style nonce="), 2, `${key}: the owner style once`);
  return cards;
}

test("PG-3: on, each card has one grade form posting to its kind's route, with the scale's zones, its value and its zone line", async () => {
  const want = RECORD ? null : loadFixture();
  const on = await pages({ OWNER_GRADES: "on" }, () => ({ ownerOn: true }));
  const scale = await scaleJson(on.env);
  const GRADED = ["/p/today", "/p/today?range=14d", "/p/c/TST", "/p/item?kind=coverage&id=<c75>", "/p/item?kind=aux&id=<a72>", "/p/search?q=Synthetic", "/p/competitors"];
  for (const key of GRADED) {
    const cards = assertGraded(on.docs[key], key, on.env, scale);
    if (key === "/p/search?q=Synthetic" || key === "/p/competitors") assert.ok(cards.some((c) => c.aux) && cards.some((c) => !c.aux), `${key}: both kinds`);
  }
  assert.ok(cardsOf(on.docs["/p/today"]).some((c) => c.id === on.c.c60 && /value="85"/.test(c.text)), "Today opens the owner-graded card at the owner's grade");
  assert.ok(cardsOf(on.docs["/p/today"]).some((c) => c.id === on.c.waiting && /name="owner_score"[^>]*value="50"/.test(c.text)), "an unscored card opens at 50");
  // A page with no grade form is byte-equal to the off record with the switch on (Industry and Rare draw no card
  // on the shared seed; the next test gives them cards).
  for (const key of ["/p/brief", "/p/archive", "/p/recs", "/p/industry", "/p/rare"]) {
    assert.ok(!on.docs[key].includes("ograde"), key);
    if (want) assert.deepEqual(on.out[key], want.pages[key], key);
  }
});

// A grade row with the columns the shared helper leaves out (rung, flags, dup_of); a duplicate has no score.
function gradeRow(env, itemId, { score = null, rung = null, flags = '["reason:material"]', dupOf = null } = {}) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const band = score === null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, rung, why, flags, confidence, read_source, dup_of, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, ?, 'synthetic why', ?, 0.8, 1, ?, ?)`).run(itemId, own, score, band, rung, flags, dupOf, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}

test("PG-3: on, Industry and Rare cards and Today's duplicates shown on their own carry the grade form", async () => {
  const more = (env, c) => {
    c.ind = item(env, { url: "https://www.tradepress.example/pg-industry" });
    gradeRow(env, c.ind, { score: 66, rung: "industry", flags: '["industry:x"]' });
    c.reg = item(env, { source_key: "syn_register", url: "https://town.legistar.com/Matter.aspx?ID=1" });
    gradeRow(env, c.reg, { score: 70 });
    c.alone = item(env);
    gradeRow(env, c.alone, { dupOf: "999999" });
  };
  const on = await pages({ OWNER_GRADES: "on" }, () => ({ ownerOn: true }), W, more);
  const scale = await scaleJson(on.env);
  const has = (key, id) => assertGraded(on.docs[key], key, on.env, scale).some((card) => !card.aux && card.id === id);
  assert.ok(has("/p/industry", on.c.ind), "the industry row is a graded card on Industry");
  assert.ok(has("/p/rare", on.c.reg), "the register row is a graded card on Rare");
  const alone = /<h2>Duplicates shown on their own<\/h2>([\s\S]*?)(?=<h2>|<\/main>)/.exec(on.docs["/p/today"]);
  assert.ok(alone, "Today shows the duplicate on its own");
  assert.deepEqual(cardsOf(alone[1]).map((card) => card.id), [on.c.alone]);
  assert.ok(has("/p/today", on.c.alone), "the duplicate shown on its own is a graded card");
  assert.equal(count(alone[1], '<form class="ograde"'), 1);
  assert.ok(!alone[1].includes('data-v="match"'), "a duplicate has no score, so no Match Claude");
});

test("PG-3: index.js passes ownerOn from OWNER_GRADES to the portal", async () => {
  await frozen(async () => {
    const { tickers } = JSON.parse(readFileSync(new URL("covered.json", SRC), "utf8"));
    const T = tickers.find((t) => /^[A-Z]{2,5}$/.test(t));
    for (const [v, graded] of [[undefined, false], ["off", false], ["on", true]]) {
      serial = 0;
      const env = sessionEnv(withSwitch(v));
      grade(env, item(env, { ticker: T }), 77);
      const cookie = await sessionCookie(env, NOW);
      const res = await W.worker.fetch(new Request(`${ORIGIN}/p/today`, { headers: { cookie, "user-agent": UA.desktop } }), env);
      const text = await res.text();
      assert.equal(res.status, 200);
      assert.equal(count(text, '<form class="lbl"'), 1, String(v));
      assert.equal(count(text, '<form class="ograde"'), graded ? 1 : 0, String(v));
    }
  });
});

// main's parseLabelBody, kept here as the reference for the off path.
function mainParse(raw) {
  const body = { item_id: Number(raw?.item_id), label: String(raw?.label || "").toLowerCase() };
  if (raw?.note && String(raw.note).trim()) body.note = String(raw.note).trim().slice(0, 1000);
  if (raw?.ticker && /^[A-Za-z.]{1,8}$/.test(String(raw.ticker))) body.ticker = String(raw.ticker).toUpperCase();
  if (!MOBILE_LABELS.some(([v]) => v === body.label)) return { error: `label must be one of ${MOBILE_LABELS.map(([v]) => v).join(", ")}` };
  return { body };
}

test("PG-4: parseLabelBody keeps main's answer without the owner option, and with it keeps owner_score and drops an empty label", () => {
  const S11 = [
    { item_id: 1, label: "bogus" }, { item_id: 2, label: "too_high" }, { item_id: 1, label: "high", note: "n".repeat(3000) },
    { item_id: 1, label: "low", ticker: "X\"><b>" }, { item_id: 1, label: "medium", ticker: "OTHER" }, { item_id: "abc", label: "high" },
    { item_id: 999999, label: "noise" }, { label: "high" }, { item_id: 1, label: "HIGH", reason: "stale" },
  ];
  const pg0 = [...BODIES.coverage(5), ...BODIES.aux(6)];
  const asForm = (b) => Object.fromEntries(Object.entries({ ...b, return: "/p/today" }).map(([k, v]) => [k, String(v)]));
  for (const b of [...S11, ...pg0, ...pg0.map(asForm), null, undefined, {}]) {
    assert.deepEqual(parseLabelBody(b), mainParse(b), JSON.stringify(b));
    assert.deepEqual(parseLabelBody(b, { owner: false }), mainParse(b), JSON.stringify(b));
    assert.deepEqual(parseLabelBody(b, { owner: "true" }), mainParse(b), JSON.stringify(b));
  }
  const alone = parseLabelBody({ item_id: 5, owner_score: 85, ticker: "tst", note: " why " }, { owner: true });
  assert.deepEqual(alone, { body: { item_id: 5, note: "why", ticker: "TST", owner_score: 85 } });
  assert.ok(!("label" in alone.body));
  assert.deepEqual(parseLabelBody({ item_id: "5", owner_score: "85", label: "", return: "/p/today" }, { owner: true }), { body: { item_id: 5, owner_score: "85" } });
  assert.equal(parseLabelBody({ item_id: 5, owner_score: "123456789012" }, { owner: true }).body.owner_score, "12345678", "a text grade is cut to 8 characters");
  assert.deepEqual(parseLabelBody({ item_id: 5, label: "Medium", owner_score: 85, ticker: "TST" }, { owner: true }),
    { body: { item_id: 5, label: "medium", ticker: "TST", owner_score: 85 } });
  assert.deepEqual(parseLabelBody({ item_id: 5, label: "bogus", owner_score: 85 }, { owner: true }), mainParse({ item_id: 5, label: "bogus" }), "a given label is still checked");
  for (const b of [{ item_id: 5, label: "high" }, { item_id: 5, label: "low", note: "n" }, { item_id: 5, owner_score: null }, { item_id: 5, owner_score: "" }, { item_id: 5, label: "low", owner_score: "" }]) {
    assert.deepEqual(parseLabelBody(b, { owner: true }), mainParse(b), JSON.stringify(b));
  }
});

// One POST through the Worker as the app (a /v1 route with the app token).
async function v1(env, path, body) {
  const r = await W.worker.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(body) }), env);
  return { status: r.status, body: await r.text() };
}
const stripId = (t) => { const j = JSON.parse(t); delete j.feedback_id; return j; };
const lastRow = (env, table, id) => ({ ...env.DB.db.prepare(`SELECT label, owner_score FROM ${table} WHERE item_id = ? ORDER BY id DESC LIMIT 1`).get(id) });

test("PG-5: on, a grade through the portal answers as the /v1 route does and stores the grade with its label; a native form lands on its return path", async () => {
  await frozen(async () => {
    for (const [kind, v1Path, table] of [["coverage", "/v1/feedback", "feedback"], ["aux", "/v1/aux/feedback", "aux_feedback"]]) {
      const one = seed({ OWNER_GRADES: "on" });
      const id = kind === "coverage" ? one.c.c75 : one.a.a72;
      const body = kind === "coverage" ? { item_id: id, owner_score: 85, ticker: "TST" } : { item_id: id, owner_score: 85 };
      const p = await postLabel(one.env, ROUTE[kind], body, "json");
      const two = seed({ OWNER_GRADES: "on" });
      const a = await v1(two.env, v1Path, body);
      assert.equal(p.status, 200, p.body);
      assert.equal(p.status, a.status);
      assert.deepEqual(stripId(p.body), stripId(a.body), kind);
      assert.ok("lift" in JSON.parse(p.body), `${kind}: the answer carries lift`);
      assert.deepEqual(lastRow(one.env, table, id), { label: "medium", owner_score: 85 });
      const three = seed({ OWNER_GRADES: "on" });
      const f = await postLabel(three.env, ROUTE[kind], { item_id: id, owner_score: 85 }, "form");
      assert.equal(f.status, 303);
      assert.equal(f.location, "/p/today");
      assert.deepEqual(lastRow(three.env, table, id), { label: "medium", owner_score: 85 });
      const bad = await postLabel(three.env, ROUTE[kind], { item_id: id, owner_score: 85, label: "high" }, "json");
      assert.equal(bad.status, 400, "a label that disagrees with the grade is refused");
    }
  });
});

test("PG-6: off, a grade alone gets main's label 400 with no statement, and a label with a grade saves the label alone", async () => {
  await frozen(async () => {
    for (const v of OFF_VALUES) {
      for (const kind of ["coverage", "aux"]) {
        const { env: base, c, a } = seed(withSwitch(v));
        const db = spy(base.DB);
        const env = { ...base, DB: db };
        const id = kind === "coverage" ? c.c75 : a.a72;
        const r = await postLabel(env, ROUTE[kind], { item_id: id, owner_score: 85 }, "json");
        assert.equal(r.status, 400);
        assert.match(JSON.parse(r.body).error, /^label must be one of /);
        assert.equal(db.seen.length, 0, `${kind} ${JSON.stringify(v)}: no statement`);
        const ok = await postLabel(env, ROUTE[kind], { item_id: id, label: "high", owner_score: 20 }, "json");
        assert.equal(ok.status, 200);
        assert.ok(!ok.body.includes("lift") && !ok.body.includes("owner_score"), ok.body);
        assert.deepEqual(lastRow(base, kind === "coverage" ? "feedback" : "aux_feedback", id), { label: "high", owner_score: null });
      }
    }
  });
});

test("PG-7: the grade form and the help escape every value; no title, no style=, no script but the two nonce scripts", () => {
  const scale = ownerScale();
  assert.ok(scale);
  for (const kind of ["coverage", "aux"]) {
    for (const base of [HOSTILE, { ...HOSTILE, owner_score: '"><b>x</b>', score: '"><svg onload=x>' }]) {
      const row = kind === "aux" ? { ...base, entity_name: '"><img src=x onerror=alert(2)>' } : base;
      const card = String(itemCard(row, { kind, now: NOW, grade: scale }));
      const doc = page({ title: "T", body: html`${itemCard(row, { kind, now: NOW, grade: scale })}${gradeHelp(scale)}`, nonce: "n", owner: true });
      for (const out of [card, doc]) {
        assert.doesNotMatch(out, /<img|<svg|<b>|<i>/i, kind);
        // No live event attribute (quoted attribute values are text).
        assert.doesNotMatch(out.replace(/"[^"]*"/g, '""'), /<[^>]*\son[a-z]+\s*=/i, kind);
      }
      assert.doesNotMatch(card, /<script/i, kind);
      assert.equal(count(doc, "<script"), 2, kind);
      assert.equal(count(doc, '<script nonce="n">'), 2, kind);
      const form = /<form class="ograde"[\s\S]*?<\/form>/.exec(card)[0];
      assert.doesNotMatch(form, /\stitle=|\sstyle=/, kind);
    }
  }
  const bad = '"><b>x</b>';
  const syn = Object.freeze({ coverage: [{ lo: 1, hi: 100, label: bad, does: bad }], aux: [{ lo: 1, hi: 100, label: bad, does: bad }], note: bad, labels: [[1, bad]] });
  for (const kind of ["coverage", "aux"]) {
    const out = `${itemCard({ id: 3, ticker: "TST", title: "t", score: 50 }, { kind, now: NOW, grade: syn })}${gradeHelp(syn)}`;
    assert.doesNotMatch(out, /<b>/, kind);
    assert.ok(out.includes("&quot;&gt;&lt;b&gt;x&lt;/b&gt;"), kind);
    assert.doesNotMatch(out, /\stitle=|\sstyle=/, kind);
  }
});

test("PG-8: portal-grade.js imports exactly score-bands.js and portal-html.js", () => {
  const code = readFileSync(new URL("portal-grade.js", SRC), "utf8");
  const imports = [...code.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["./portal-html.js", "./score-bands.js"]);
});

const RAISE_ONLY = ["Less", "Undo", "Confirm", "lower", "held"];

test("PG-9: the grade form, the owner script and the help only raise, and the script posts only grades to the form's own route", () => {
  const scale = ownerScale();
  const card = String(itemCard({ id: 3, ticker: "TST", title: "t", score: 66 }, { now: NOW, grade: scale }));
  const form = /<form class="ograde"[\s\S]*?<\/form>/.exec(card)[0];
  const doc = page({ title: "T", body: html`${itemCard({ id: 3, ticker: "TST", title: "t", score: 66 }, { now: NOW, grade: scale })}`, nonce: "n", owner: true });
  const script = scriptsOf(doc)[1];
  assert.ok(script && script.includes("form.ograde"));
  assert.doesNotThrow(() => new Function(script), "the owner script parses");
  const help = String(gradeHelp(scale));
  for (const [name, text] of [["form", form], ["script", script], ["help", help]]) {
    for (const w of RAISE_ONLY) assert.ok(!text.includes(w), `${name} holds ${w}`);
  }
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.deepEqual([...script.matchAll(/\.open\(([^)]*)\)/g)].map((m) => m[1]), ['"POST", form.dataset.endpoint']);
  assert.equal(count(script, ".send("), 1);
  assert.match(script, /x\.send\(JSON\.stringify\(body\)\)/);
  const keys = new Set([...script.matchAll(/var body = \{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/(\w+):/g)].map((k) => k[1])));
  for (const m of script.matchAll(/\bbody\.(\w+)\s*=/g)) keys.add(m[1]);
  assert.deepEqual([...keys].sort(), ["item_id", "owner_score", "ticker"]);
  const quick = [...form.matchAll(/<button type="submit" class="q"[^>]*>/g)].map((m) => m[0]);
  assert.equal(quick.length, 3);
  for (const b of quick) assert.match(b, /\shidden>$/);
  // The quick buttons carry their own value: a bad number box must not block them (no native check).
  for (const b of quick) assert.match(b, /\sformnovalidate\s/, b);
  assert.doesNotMatch(/<button type="submit" class="og-save">[^<]*<\/button>/.exec(form)[0], /formnovalidate/, "Grade keeps the number box's check");
  // Match Claude only for a score the route takes (1-100): a 0, a fraction or a text score has none.
  for (const [score, drawn] of [[0, false], [1, true], [100, true], [101, false], [66.5, false], ["66", false], [null, false]]) {
    const one = String(itemCard({ id: 3, ticker: "TST", title: "t", score }, { now: NOW, grade: scale }));
    assert.equal(one.includes('data-v="match"'), drawn, `score ${JSON.stringify(score)}`);
  }
  assert.match(form, /<input type="range" class="ogr"[^>]*\shidden>/);
  assert.match(form, /<button type="submit" class="og-save">Grade<\/button>/);
  assert.deepEqual([...form.matchAll(/data-v="(\w+)"/g)].map((m) => m[1]), ["95", "80", "match"]);
});

// OWNER_GRADES=on also places owner-graded cards on Today (owner-grades.js, before this control): so the
// pages with the control asked for (deps.ownerOn) are compared with the off record under an unset switch,
// and with the same switch's pages without the control when it is on.
test("PG-10: when the zones cannot be built, ownerScale() is null and every page with the control asked for keeps its bytes", async () => {
  const M = await loadPatched({ "score-bands.js": (code) => {
    const head = 'export function sliderZones(pipeline = "coverage") {';
    assert.ok(code.includes(head));
    return code.replace(head, `${head}\n  throw new Error("stubbed zones");`);
  } });
  assert.equal((await M.imp("portal-grade.js")).ownerScale(), null);
  const asked = await pages({}, () => ({ ownerOn: true }), M);
  for (const doc of Object.values(asked.docs)) assert.ok(!doc.includes("ograde") && !doc.includes(HELP));
  if (!RECORD) assert.deepEqual(asked.out, loadFixture().pages);
  const on = await pages({ OWNER_GRADES: "on" }, () => ({ ownerOn: true }), M);
  for (const doc of Object.values(on.docs)) assert.ok(!doc.includes("ograde") && !doc.includes(HELP));
  assert.deepEqual(on.out, (await pages({ OWNER_GRADES: "on" }, () => ({ ownerOn: false }))).out);
});

const sectionOf = (doc, id) => {
  const at = doc.indexOf(`id="i${id}"`);
  return at < 0 ? null : [...doc.slice(0, at).matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]).at(-1);
};

test("PG-11: a grade under an earlier higher one is a new row, and Today places the card at no less than Claude's score", async () => {
  await frozen(async () => {
    const { env, c } = seed({ OWNER_GRADES: "on" });
    // c60: Claude 60 with an earlier owner grade of 85 (seeded). Match Claude sends 60.
    assert.equal(sectionOf((await openPage(env, "/p/today", { ownerOn: true })).text, c.c60), "Digest", "the earlier 85 placed it");
    const before = env.DB.db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE item_id = ?").get(c.c60).n;
    const r = await postLabel(env, ROUTE.coverage, { item_id: c.c60, owner_score: 60, ticker: "TST" }, "json");
    assert.equal(r.status, 200, r.body);
    const rows = env.DB.db.prepare("SELECT label, owner_score FROM feedback WHERE item_id = ? ORDER BY id").all(c.c60).map((x) => ({ ...x }));
    assert.equal(rows.length, before + 1);
    assert.deepEqual(rows.at(-2), { label: "medium", owner_score: 85 });
    assert.deepEqual(rows.at(-1), { label: "low", owner_score: 60 });
    assert.equal(sectionOf((await openPage(env, "/p/today", { ownerOn: true })).text, c.c60), "Borderline", "placed at MAX(60, Claude's 60), its own band");
    // Claude 75, graded 95 then Match Claude 75: back to Digest, its own band, never under it.
    await postLabel(env, ROUTE.coverage, { item_id: c.c75, owner_score: 95, ticker: "TST" }, "json");
    assert.equal(sectionOf((await openPage(env, "/p/today", { ownerOn: true })).text, c.c75), "Leads");
    await postLabel(env, ROUTE.coverage, { item_id: c.c75, owner_score: 75, ticker: "TST" }, "json");
    assert.equal(sectionOf((await openPage(env, "/p/today", { ownerOn: true })).text, c.c75), "Digest");
  });
});
