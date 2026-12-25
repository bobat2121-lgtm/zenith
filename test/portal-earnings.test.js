// Earnings summaries on the portal (worker/src/portal-earnings.js, its hooks in the Coverage, Auxiliary, Today, company
// and item views, /p/earnings, POST /p/api/earnings, the More entry, Next up's event links and the earnings style).
//  PE-1  EARNINGS unset, empty, off, OFF, on, yes, summarise: every page identical (status, bytes, statements); the
//        earnings paths answer as an unknown path with no statement and no count; /s/* identical in every mode.
//  PE-2  detect = off plus the two Earnings links and the earnings style in the shell; <main> and statements equal,
//        except Next up on Coverage and Auxiliary (rows of an earnings event link it; reads already on main: the
//        earnings read on both tabs, and on Coverage the graded results-release read, right after the notices read).
//  PE-3  summarize: one more statement per hook (the last read), each block at its place, compact or full, caps and
//        counts, the Today window, fail-open.
//  PE-4  the card: its exact HTML, every form and state, and parity with earnings-format.js cardMarkdown.
//  PE-5  /p/earnings: fails closed, the read handler's queries, list and event content and order, 404s, unavailable.
//  PE-6  POST /p/api/earnings: same origin, content types, pass-through, the form's redirect and "Not saved" pages,
//        the rebuilt body, the New York call time, the sign-in passed on and the portal channel recorded.
//  PE-7  hostile text renders inert; links only for https; no style= and no event attribute.
//  PE-8  no text body of a release or transcript on any page or answer.
//  PE-9  the routes and the auth sweep in every mode.
//  PE-10 imports: read-only, no fetch, the import closure.
//  PE-11 the nav: Earnings last under More, after Recommendations, current on /p/earnings.
//  PE-12 Next up rows of an earnings event open the event page.
//  PE-13 the earnings style: earn- selectors only, dark only, phone rules, contrast.
// Synthetic rows only (TST, TS2, TS3, TS4, syn_aux, example.com hosts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, pfetch, sessionCookie, stripNonce, sessionEnv, accessEnv, keyPair, withCerts, spyDb, APP, ORIGIN } from "./helpers/portal.js";
import { zenithDb, TOKENS } from "./helpers/worker-env.js";
import { seedEarningsCards, coverageCard, auxCard, CARD_NOW, MARKER, CARD_RELEASE, CARD_TRANSCRIPT, CARD_AUX_RELEASE, HOSTILE, TS2_RELEASE,
  insertRow, rows } from "./helpers/earnings-fixtures.js";

const { worker, imp } = await loadWorkerModule();
const P = await imp("portal.js");
const PE = await imp("portal-earnings.js");
const API = await imp("earnings-api.js");
const ACT = await imp("earnings-actions.js");
const SHELL = await imp("portal-shell.js");
const N = await imp("portal-nextup.js");
const FMT = await imp("earnings-format.js");
const { MUTED_SQL } = await imp("tuning.js");
const SRC = new URL("../worker/src/", import.meta.url);

const NOW = Date.parse(CARD_NOW);
const H = 3_600_000;
const DAY = 24 * H;
const iso = (ms) => new Date(ms).toISOString();
// The company page serves covered names only (company.js): two covered tickers picked at run time from covered.json
// (as test/portal-company.test.js does), the first given synthetic earnings events, the second none.
const COVERED = JSON.parse(readFileSync(new URL("covered.json", SRC), "utf8")).tickers;
const [CT, CT2] = COVERED;
const TICKERS = ["TST", "TS2", "TS3", "TS4", "TS5", CT, CT2];
const LINK = '<a href="/p/earnings">Earnings</a>';
const LINK_CUR = '<a href="/p/earnings" aria-current="page">Earnings</a>';

// --- Harness ---------------------------------------------------------------------------------------------------
// A D1 wrapper recording each statement's SQL and binds ({ sql, args }); "batch" for a batch.
function recDb(db) {
  const seen = [];
  const wrap = (st, rec) => ({ inner: st, bind: (...a) => { rec.args = a; return wrap(st.bind(...a), rec); },
    all: () => st.all(), first: (c) => st.first(c), run: () => st.run(), runSync: () => st.runSync() });
  return { seen, db: db.db, rows: (...a) => db.rows(...a), exec: (s) => db.exec(s),
    prepare(sql) { const rec = { sql, args: [] }; seen.push(rec); return wrap(db.prepare(sql), rec); },
    batch(stmts) { seen.push({ sql: "batch", args: [] }); return db.batch(stmts.map((s) => s.inner ?? s)); } };
}
const sqls = (spy) => spy.seen.map((s) => s.sql);

const FEED = {
  coverage: [
    { item_id: 701, ticker: "TST", grade_ticker: "TST", title: "Testco wins a synthetic widget order", url: "https://testco.example.com/news/order", score: 91,
      band: "lead", event_type: "order", why: "Synthetic: a large widget order.", source_key: "tst_releases", first_seen: iso(NOW - 3 * H), read_source: 1, label: null },
    { item_id: 702, ticker: "TS2", grade_ticker: "TS2", title: "Testco Two names a synthetic finance chief", url: "https://ts2.example.com/news/cfo", score: 74,
      band: "digest", event_type: "exec_change", why: "Synthetic: a new finance chief.", source_key: "ts2", first_seen: iso(NOW - 5 * H), read_source: 1, label: null },
  ],
  aux: [
    { item_id: 801, entity: "Synthco Aux Systems", entity_key: "syn_aux", status: "private", title: "Synthco Aux opens a synthetic plant",
      url: "https://synthco.example.com/news/plant", score: 77, band: "digest", event_type: "deployment", why: "Synthetic: plant two.", source_key: "syn_aux",
      first_seen: iso(NOW - 4 * H), read_source: 1, label: null },
  ],
};
const feeds = (status = 200) => ({ coverage: async () => Response.json({ items: FEED.coverage }, { status }), aux: async () => Response.json({ items: FEED.aux }, { status }) });

// Synthetic events for the covered ticker CT: this quarter's full card (40 days ago, outside every band window) and the
// quarter before.
function coveredEvents(DB) {
  const w = insertRow(DB, "earnings_watch", rows.watch({ subject: CT, display_name: "Testco Covered (synthetic)", ticker: CT, cik: null, source_keys_json: "[]",
    transcript_source: null }));
  const ev = (period_key, period_label, state, at) => insertRow(DB, "earnings_events", rows.event({ watch_id: w, subject: CT, period_key, period_label, state,
    release_at: iso(at), call_at: iso(at + 30 * 60_000), created_at: iso(at), updated_at: iso(at) }));
  const cur = ev("FY2026Q3", "third quarter of fiscal 2026", "transcript_found", NOW - 40 * DAY);
  const old = ev("FY2026Q2", "second quarter of fiscal 2026", "closed", NOW - 131 * DAY);
  for (const [e, at, n] of [[cur, NOW - 40 * DAY + 2 * H, 1], [old, NOW - 131 * DAY + 2 * H, 2]]) {
    insertRow(DB, "earnings_summaries", rows.summary({ event_id: e, stage: "full", claim_id: `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`, submitted_at: iso(at),
      card_json: JSON.stringify(coverageCard({ eight: true })) }));
  }
  return { cur, old };
}

// A seeded zenith database: the earnings cards, CT's events and a few Today cards. now: the seed's clock (an old one
// leaves every window empty at NOW).
function seeded({ now = CARD_NOW, upcoming = false, hostile = false } = {}) {
  const DB = zenithDb();
  const ids = seedEarningsCards(DB, { now, upcoming, hostile });
  ids.ct = coveredEvents(DB);
  const raw = DB.db;
  let n = 0;
  for (const [ticker, score, band, title] of [["TST", 92, "lead", "Testco lands a synthetic fleet deal"], ["TS2", 75, "digest", "Testco Two opens a synthetic office"],
    ["TS3", 52, "borderline", "Testco Three files a synthetic notice"]]) {
    const at = iso(NOW - (2 + n) * H);
    const id = Number(raw.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0)`).run(900_000 + n, `${ticker.toLowerCase()}_releases`, ticker, `https://example.com/syn/${n}`,
      title, at, at, at).lastInsertRowid);
    const g = Number(raw.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, event_type, magnitude_usd,
      magnitude_pct, read_source, confidence, flags, graded_at) VALUES (?, ?, 'syn-run', 'r-test', 'm', ?, ?, 'Synthetic why.', NULL, 'order', NULL, NULL, 1, 0.8, '[]', ?)`)
      .run(id, ticker, score, band, at).lastInsertRowid);
    raw.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, id);
    n++;
  }
  return { DB, ids };
}

const envOf = (DB, EARNINGS, extra = {}) => ({ DB, ...TOKENS, APP_TOKEN: APP, ...(EARNINGS === undefined ? {} : { EARNINGS }), ...extra });
const getterOf = (env) => (qs) => API.earningsRoute(env, new URL(`https://zenith.internal/v1/earnings?${qs}`));
const depsFor = (env, over = {}) => ({ tickers: TICKERS, muted: MUTED_SQL, now: () => NOW, feeds: feeds(), feedback: () => null, auxFeedback: () => null,
  earnings: { get: getterOf(env), action: (b, w) => ACT.earningsAction(env, b, w) }, ...over });

// One request straight to portal() (as index.js makes it, with these deps). -> { status, headers, text (nonce stripped), spy }
async function render(DB, EARNINGS, path, { method = "GET", deps = {}, form, json, origin, headers = {}, cookie, env: extra = {} } = {}) {
  const spy = recDb(DB);
  const env = envOf(spy, EARNINGS, extra);
  const h = { ...headers };
  h.cookie = cookie ?? (await sessionCookie(env, NOW));
  if (origin) h.origin = origin;
  let body;
  if (form) { body = new URLSearchParams(form).toString(); h["content-type"] = "application/x-www-form-urlencoded"; }
  if (json !== undefined) { body = JSON.stringify(json); h["content-type"] = "application/json"; }
  const url = new URL(`${ORIGIN}${path}`);
  const res = await P.portal(new Request(url, { method, headers: h, body }), env, url, depsFor(env, deps));
  const raw = method === "HEAD" ? "" : await res.text();
  return { status: res.status, headers: res.headers, text: stripNonce(raw, res.headers), spy };
}
const mainOf = (t) => t.slice(t.indexOf("<main"), t.indexOf("</main>") + 7);
const shellOf = (t) => t.slice(0, t.indexOf("<main")) + t.slice(t.indexOf("</main>") + 7);
const views = (DB) => DB.db.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM portal_views").get().n;
const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const cardIds = (t) => [...t.matchAll(/<article class="card[^"]*" id="([^"]+)"/g)].map((m) => m[1]).filter((id) => !id.startsWith("earn-"));
const h2s = (t) => [...t.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1]);
const NEW_H2 = new Set(["Latest results", "Results summary"]);

function pagesOf(ids) {
  return ["/p/today", "/p/today?range=14d", "/p/c/TST", `/p/c/${CT}`, `/p/c/${CT2}`, "/p/c", "/p/competitors", "/p/industry", "/p/rare", "/p/search?q=Testco", "/p/brief", "/p/archive",
    "/p/pair", "/p/recs", "/p/coverage", "/p/coverage?mode=latest", "/p/aux", "/p/aux?mode=latest",
    `/p/item?kind=coverage&id=${ids.itemRelease}`, `/p/item?kind=coverage&id=${ids.itemNotice}`];
}
const EARN_PATHS = [["GET", "/p/earnings"], ["GET", "/p/earnings?e=1"], ["HEAD", "/p/earnings"], ["GET", "/p/api/earnings"], ["POST", "/p/earnings"]];

// --- PE-1 ------------------------------------------------------------------------------------------------------
test("PE-1: EARNINGS unset, empty, off, OFF, on, yes or summarise: every page and statement as unset; the earnings paths answer as an unknown path", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded({ upcoming: true });
  const pages = pagesOf(ids);
  const snap = async (mode, path, recsOn) => {
    const r = await render(DB, mode, path, { deps: { recsOn, recDecide: () => null } });
    return { status: r.status, text: r.text, sql: sqls(r.spy) };
  };
  const ref = {};
  for (const path of pages) ref[path] = await snap(undefined, path, false);
  for (const path of ["/p/recs", "/p/today"]) ref[`recs ${path}`] = await snap(undefined, path, true);
  for (const path of pages) assert.ok([200, 404].includes(ref[path].status), `${path}: ${ref[path].status}`);
  assert.equal(ref["/p/today"].status, 200);
  assert.equal(ref[`/p/item?kind=coverage&id=${ids.itemRelease}`].status, 200, "the release item renders");
  for (const x of Object.values(ref)) {
    assert.doesNotMatch(x.text, /class="earn-|\.earn-[a-z]|\/p\/earnings/, "no earnings markup or link while off");
    assert.ok(!x.sql.some((s) => /earnings_/.test(s)), "no earnings read while off");
  }
  for (const mode of ["", "off", "OFF", "on", "yes", "summarise"]) {
    for (const path of pages) {
      const got = await snap(mode, path, false);
      assert.equal(got.status, ref[path].status, `${mode} ${path}`);
      assert.equal(got.text, ref[path].text, `${mode} ${path}: bytes`);
      assert.deepEqual(got.sql, ref[path].sql, `${mode} ${path}: statements`);
    }
    for (const path of ["/p/recs", "/p/today"]) assert.equal((await snap(mode, path, true)).text, ref[`recs ${path}`].text, `${mode} RECS on ${path}`);
    // The earnings paths: exactly an unknown path, for every method, with no statement after the sign-in and no count.
    for (const [method, path] of [...EARN_PATHS, ["POST", "/p/api/earnings"]]) {
      const before = views(DB);
      const nope = await render(DB, mode, "/p/nope", { method });
      for (const opts of method === "POST" ? [{ form: { action: "regenerate", event_id: "1" }, origin: ORIGIN }, { json: { action: "regenerate", event_id: 1 }, origin: ORIGIN },
        { json: {}, origin: "https://evil.example.com" }, { form: {} }] : [{}]) {
        const r = await render(DB, mode, path, { method, ...opts });
        assert.equal(r.status, nope.status, `${mode} ${method} ${path}`);
        assert.equal(r.status, 404);
        assert.equal(r.text, nope.text, `${mode} ${method} ${path}: bytes`);
        assert.deepEqual(sqls(r.spy), [], `${mode} ${method} ${path}: no statement`);
      }
      assert.equal(views(DB), before, `${mode} ${method} ${path}: not counted`);
    }
  }
  // page() with earnings absent, false or "on" is the same document.
  const args = { title: "T", active: "today", body: "b", nonce: "n0", mode: "session", now: NOW };
  for (const e of [false, "on", 1, "true"]) assert.equal(SHELL.page({ ...args, earnings: e }), SHELL.page(args), String(e));
  // /s/* in every mode.
  for (const path of ["/s/manifest.webmanifest", "/s/icon-32.png", "/s/sw.js", "/s/nope"]) {
    const base = await render(DB, undefined, path);
    for (const mode of ["detect", "summarize", "off"]) {
      const r = await render(DB, mode, path);
      assert.equal(r.status, base.status, `${mode} ${path}`);
      assert.equal(r.text, base.text, `${mode} ${path}`);
      assert.deepEqual([...r.headers], [...base.headers], `${mode} ${path}: headers`);
    }
  }
  assert.equal((await render(DB, "summarize", "/s/manifest.webmanifest")).status, 200);
});

// --- PE-2 ------------------------------------------------------------------------------------------------------
// <main> without Next up (the strip, the sheet at the end of the body, the rail panel).
const nextUpOut = (t) => t.replace(/<section class="nus"[\s\S]*?<\/section>/g, "").replace(/<div class="sheet-bd"><\/div>[\s\S]*?(?=\n<\/div>(?:<aside|<\/main>))/g, "")
  .replace(/<section class="panel nu" aria-label="Next up">[\s\S]*?<\/section>/g, "");

test("PE-2: detect is off plus the Earnings links and the earnings style; <main> and statements equal, except Next up on the feed tabs", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  // page() itself: exactly two links (end of the side nav, end of the More list) and EARN_STYLE after STYLE.
  for (const [active, recs] of [["today", false], ["", false], ["brief", true], ["coverage", true]]) {
    const args = { title: "T", active, body: "b", nonce: "n0", mode: "session", now: NOW, recs };
    const on = SHELL.page({ ...args, earnings: true });
    assert.equal(on.split(LINK).length, 3, "two links");
    assert.equal(on.split(SHELL.EARN_STYLE).length, 2, "one earnings style");
    assert.equal(on.split(LINK).join("").split(SHELL.EARN_STYLE).join(""), SHELL.page(args), "nothing else differs");
    assert.match(on, new RegExp(`${recs ? '<a href="/p/recs">Recommendations</a>' : '<a href="/p/archive">Archive</a>'}${LINK}</nav></div>`), "last in the side nav");
    assert.match(on, new RegExp(`${LINK}</div></details></nav>`), "last in the More list");
    assert.match(on, /<style nonce="n0">[\s\S]*?\.earn-card\{[\s\S]*?<\/style>/);
    assert.ok(on.indexOf("@media (prefers-reduced-motion:reduce)") < on.indexOf(".earn-card{"), "after STYLE");
  }
  assert.equal(SHELL.page({ title: "T", body: "b", nonce: "n0", bare: true, earnings: true }), SHELL.page({ title: "T", body: "b", nonce: "n0", bare: true }), "bare pages never");
  for (const variant of ["quiet", "events"]) {
    // quiet: the seed is 60 days old, so no earnings event is in any window at NOW.
    const { DB, ids } = variant === "quiet" ? seeded({ now: iso(NOW - 60 * DAY) }) : seeded({ upcoming: true });
    for (const path of pagesOf(ids)) {
      const off = await render(DB, "off", path);
      const det = await render(DB, "detect", path);
      assert.equal(det.status, off.status, path);
      if (off.status !== 200) continue;
      assert.equal(det.text.split(LINK).length, 3, `${path}: two links`);
      assert.equal(shellOf(det.text).split(LINK).join("").split(SHELL.EARN_STYLE).join(""), shellOf(off.text), `${path}: shell`);
      assert.equal((det.text.match(/<style\b/g) || []).length, 1, `${path}: one style element (S13)`);
      assert.doesNotMatch(mainOf(det.text), /earn-/, `${path}: no earnings markup in detect`);
      assert.ok(!sqls(det.spy).some((s) => /earnings_summaries/.test(s)), `${path}: no summary read in detect`);
      const tab = /^\/p\/(coverage|aux)/.exec(path)?.[1];
      if (!tab) {
        assert.equal(mainOf(det.text), mainOf(off.text), `${path}: <main>`);
        assert.deepEqual(sqls(det.spy), sqls(off.spy), `${path}: statements`);
        continue;
      }
      // Next up's reads while EARNINGS is not off, right after its first read (the tab's notices): the earnings read on
      // both tabs and, on Coverage only, the graded results-release read (portal-nextup.js REPORTED). Nothing else.
      const d = sqls(det.spy), o = sqls(off.spy);
      const extra = tab === "coverage" ? [N.NEXT_EARNINGS_SQL, N.COVERAGE_RELEASES_SQL] : [N.NEXT_EARNINGS_SQL];
      assert.equal(d.length, o.length + extra.length, `${path}: ${extra.length} more statement(s)`);
      assert.deepEqual(d.slice(1, 1 + extra.length), extra, `${path}: Next up's earnings reads, after its first read`);
      assert.deepEqual([d[0], ...d.slice(1 + extra.length)], o, `${path}: otherwise the same statements`);
      assert.equal(d.filter((s) => s === N.COVERAGE_RELEASES_SQL).length, tab === "coverage" ? 1 : 0, `${path}: the release read on Coverage only`);
      if (variant === "quiet") assert.equal(mainOf(det.text), mainOf(off.text), `${path}: no event in the window, <main> as off`);
      else {
        assert.equal(nextUpOut(mainOf(det.text)), nextUpOut(mainOf(off.text)), `${path}: only Next up differs`);
        const rows = [...mainOf(det.text).matchAll(/<(a|div) class="nu-row[^"]*"(?: href="([^"]*)")?[^>]*>[\s\S]*?<\/\1>/g)];
        // The synthetic names' earnings rows (an earnings event, or a graded notice beside one); sheet calendar rows of
        // the covered ticker keep their own form.
        const earn = rows.filter((m) => /class="ev2 t-gold">Earnings</.test(m[0]) && /<b>(TST|TS2|Synthco[^<]*)<\/b>/.test(m[0]));
        assert.ok(earn.length >= 2, `${path}: earnings rows`);
        for (const m of earn) assert.match(m[2] || "", /^\/p\/earnings\?e=\d+$/, `${path}: an earnings row opens its event`);
        assert.ok(mainOf(det.text).includes(`href="/p/earnings?e=${/coverage/.test(path) ? ids.evNext : ids.evAuxNext}"`), `${path}: the expected event`);
      }
    }
  }
});

// --- PE-3 ------------------------------------------------------------------------------------------------------
const HOOK = { today: PE.BAND_SQL, coverage: PE.BAND_SQL, aux: PE.BAND_SQL, company: PE.COMPANY_SQL, item: PE.ITEM_SQL };

test("PE-3: summarize adds one statement per hook, the last read; each block at its place; existing cards and headings unchanged", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded();
  const cases = [["today", "/p/today"], ["coverage", "/p/coverage"], ["coverage", "/p/coverage?mode=latest"], ["coverage", "/p/coverage?limit=80"], ["aux", "/p/aux"],
    ["aux", "/p/aux?mode=latest"], ["company", `/p/c/${CT}`], ["item", `/p/item?kind=coverage&id=${ids.itemRelease}`]];
  for (const [kind, path] of cases) {
    const det = await render(DB, "detect", path);
    const sum = await render(DB, "summarize", path);
    assert.equal(sum.status, 200, path);
    const d = sqls(det.spy), s = sqls(sum.spy);
    assert.equal(s.length, d.length + 1, `${path}: one more statement`);
    assert.match(s.at(-1), /INSERT INTO portal_views/);
    assert.equal(s.at(-2), HOOK[kind], `${path}: the hook is the last read`);
    assert.deepEqual([...s.slice(0, -2), s.at(-1)], d, `${path}: otherwise detect's statements`);
    assert.deepEqual(cardIds(sum.text), cardIds(det.text), `${path}: existing cards, same order`);
    assert.deepEqual(h2s(sum.text).filter((x) => !NEW_H2.has(x)), h2s(det.text), `${path}: existing headings, same order`);
    assert.equal(shellOf(sum.text), shellOf(det.text), `${path}: the shell is detect's`);
    const m = mainOf(sum.text);
    if (kind === "company") {
      assert.ok(m.indexOf("<h2>Latest results</h2>") > m.indexOf('class="meta filled"'), "after the counts line");
      assert.ok(m.indexOf("<h2>Latest results</h2>") < m.indexOf('<section id="'), "before the first section");
      const panel = m.slice(m.indexOf("<h2>Latest results</h2>"), m.indexOf('<section id="'));
      assert.doesNotMatch(panel, /earn-more/, "full form");
      assert.equal((panel.match(/<article /g) || []).length, 1, "one card: the newest summarised event");
      assert.match(panel, new RegExp(`id="earn-${ids.ct.cur}"`));
      assert.match(panel, new RegExp(`<p class="meta">Past quarters</p><ul class="earn-past"><li><a href="/p/earnings\\?e=${ids.ct.old}">Second quarter of fiscal 2026 results</a> · Full · [A-Z][a-z]{2} \\d{1,2} [A-Z][a-z]{2}</li></ul>`));
    } else if (kind === "item") {
      assert.ok(m.indexOf("<h2>Grades") < m.indexOf("<h2>Results summary</h2>"), "after the Grades list");
      assert.match(m, new RegExp(`<h2>Results summary</h2>\\n<article class="card earn-card" id="earn-${ids.evFull}">[\\s\\S]*?</article>\\n<h2>Labels \\(`), "right before Labels");
      assert.match(m, /<details class="earn-more"><summary>All 8 bullets<\/summary>/, "compact form");
      assert.equal(m.split("\n<h2>Results summary</h2>")[0], mainOf(det.text).split("\n<h2>Labels (")[0], "everything before it as detect");
    } else {
      const band = /<section class="earn-band" aria-label="Earnings">[\s\S]*?<\/section>\n/.exec(m)?.[0];
      assert.ok(band, `${path}: the band`);
      assert.equal((band.match(/<article /g) || []).length, (band.match(/<details class="earn-more">/g) || []).length, `${path}: compact cards`);
      if (kind === "today") {
        assert.match(m, /<\/header>\n<section class="earn-band"/, "first in the body");
        assert.ok(m.indexOf(band) < m.indexOf('<p class="meta">'), "before the range line");
        assert.match(band, /<h3>Earnings · last 36 h<\/h3><span class="nu-ct">4<\/span><a class="see" href="\/p\/earnings\?pipeline=coverage">All results<\/a>/);
      } else {
        assert.match(m, /<section class="nus" aria-label="Next up">[\s\S]*?<\/section><section class="earn-band"/, `${path}: right after the Next up strip`);
        assert.match(m, /<\/section>\n(<div class="group|<p class="empty")/, `${path}: before the feed`);
        if (kind === "aux") {
          assert.match(band, /<h3>Earnings · 36 h<\/h3><span class="nu-ct">1<\/span><a class="see" href="\/p\/earnings\?pipeline=aux">/);
          assert.match(band, new RegExp(`id="earn-${ids.evAux}"`));
        } else assert.match(band, /<h3>Earnings · 36 h<\/h3><span class="nu-ct">4<\/span><a class="see" href="\/p\/earnings\?pipeline=coverage">/);
      }
    }
  }
  // The feed unavailable: the band still comes after the Next up strip and before that line.
  for (const [path, name] of [["/p/coverage", "Coverage"], ["/p/aux", "Auxiliary"]]) {
    const r = mainOf((await render(DB, "summarize", path, { deps: { feeds: feeds(500) } })).text);
    assert.match(r, new RegExp(`</section><section class="earn-band"[\\s\\S]*?</section>\\n<p class="empty">${name} feed unavailable\\. Try again\\.</p>`), path);
  }
  // Newest first; the coverage band is the tab's tickers only and at most 4 cards; Today at most 12.
  const cov = mainOf((await render(DB, "summarize", "/p/coverage")).text);
  assert.deepEqual([...cov.matchAll(/id="earn-(\d+)"/g)].map((x) => Number(x[1])), [ids.evFirst, ids.evFlag, ids.evFull, ids.evMissing]);
  const extra = (subject, n, minutes) => {
    const w = insertRow(DB, "earnings_watch", rows.watch({ subject, display_name: `Extra ${subject}`, ticker: subject, cik: null, source_keys_json: "[]", transcript_source: null }));
    const e = insertRow(DB, "earnings_events", rows.event({ watch_id: w, subject, period_key: "FY2026Q3", state: "released", release_at: iso(NOW - (minutes + 30) * 60_000) }));
    insertRow(DB, "earnings_summaries", rows.summary({ event_id: e, stage: "first_take", claim_id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
      submitted_at: iso(NOW - minutes * 60_000), card_json: JSON.stringify(coverageCard({ stage: "first_take" })) }));
    return e;
  };
  const e5 = extra("TS5", 1, 10);
  extra("ZZZ", 2, 5);   // not a tab ticker
  const cov2 = mainOf((await render(DB, "summarize", "/p/coverage")).text);
  assert.match(cov2, /<h3>Earnings · 36 h<\/h3><span class="nu-ct">5<\/span>/, "the count of every match on the tab");
  assert.deepEqual([...cov2.matchAll(/id="earn-(\d+)"/g)].map((x) => Number(x[1])), [e5, ids.evFirst, ids.evFlag, ids.evFull], "4 cards, newest first");
  for (let i = 0; i < 10; i++) extra(`TQ${i}`, 10 + i, 20 + i);
  const today = await render(DB, "summarize", "/p/today", { deps: { tickers: [...TICKERS, ...Array.from({ length: 10 }, (_, i) => `TQ${i}`)] } });
  assert.match(mainOf(today.text), /<h3>Earnings · last 36 h<\/h3><span class="nu-ct">15<\/span>/);
  assert.equal((mainOf(today.text).match(/<article class="card earn-card"/g) || []).length, 12, "Today: 12 cards");
  // Today's segment narrows the band to its tickers.
  const segBand = async (q) => mainOf((await render(DB, "summarize", `/p/today?segment=${q}`, { deps: { tickers: TICKERS.filter((x) => x !== CT && x !== CT2) } })).text);
  assert.doesNotMatch(await segBand("ai_apps"), /class="earn-band"/, "no synthetic name is an AI Apps name");
  assert.match(await segBand("physical_ai"), /class="earn-band"/);
  // The aux band lists aux events only; the coverage band none of them.
  const aux = mainOf((await render(DB, "summarize", "/p/aux")).text);
  assert.doesNotMatch(aux, /id="earn-(?!\d+")/);
  assert.ok(!cov2.includes(`id="earn-${ids.evAux}"`) && aux.includes(`id="earn-${ids.evAux}"`));
});

test("PE-3: the Today window binds; nothing in the window, a failing read or a card that does not parse renders nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded();
  const bindsOf = (r) => r.spy.seen.find((x) => x.sql === PE.BAND_SQL)?.args;
  const def = await render(DB, "summarize", "/p/today");
  assert.deepEqual(bindsOf(def), [iso(NOW - 36 * H), iso(NOW), "coverage"], "default Today reaches back 36 h");
  assert.match(def.text, new RegExp(`id="earn-${ids.evFull}"`), "last night's full card shows this morning");
  const d14 = await render(DB, "summarize", "/p/today?range=14d");
  assert.deepEqual(bindsOf(d14), [iso(NOW - 14 * DAY), iso(NOW), "coverage"]);
  assert.match(d14.text, /<h3>Earnings · 14 days<\/h3>/);
  const custom = await render(DB, "summarize", "/p/today?start=2026-12-03&end=2026-12-03");
  assert.deepEqual(bindsOf(custom), ["2026-12-03T05:00:00.000Z", "2026-12-04T05:00:00.000Z", "coverage"], "a custom range as given");
  assert.doesNotMatch(custom.text, new RegExp(`id="earn-${ids.evFull}"`), "yesterday's card is outside a custom today");
  const tabs = await render(DB, "summarize", "/p/aux");
  assert.deepEqual(bindsOf(tabs), [iso(NOW - 36 * H), iso(NOW + 60_000), "aux"]);
  // Nothing in the window: <main> as detect.
  const old = seeded({ now: iso(NOW - 60 * DAY) });
  for (const path of ["/p/today", "/p/coverage", "/p/aux", `/p/item?kind=coverage&id=${old.ids.itemNotice}`, `/p/c/${CT2}`]) {
    const det = await render(old.DB, "detect", path), sum = await render(old.DB, "summarize", path);
    assert.equal(mainOf(sum.text), mainOf(det.text), path);
  }
  // A failing hook read: the page, without the block, and one fixed log line.
  const logged = [];
  const saved = console.error;
  console.error = (...a) => logged.push(a);
  try {
    for (const [path, sql] of [["/p/today", PE.BAND_SQL], ["/p/coverage", PE.BAND_SQL], [`/p/c/${CT}`, PE.COMPANY_SQL], [`/p/item?kind=coverage&id=${ids.itemRelease}`, PE.ITEM_SQL]]) {
      const failing = { ...DB, db: DB.db, rows: (...a) => DB.rows(...a), exec: (s) => DB.exec(s), batch: (s) => DB.batch(s),
        prepare: (q) => { if (q === sql) throw new Error("SECRET-HOOK-ERROR"); return DB.prepare(q); } };
      const r = await render(failing, "summarize", path);
      const det = await render(DB, "detect", path);
      assert.equal(r.status, 200, path);
      assert.doesNotMatch(r.text, /SECRET-HOOK-ERROR/, path);
      assert.equal(mainOf(r.text), mainOf(det.text), `${path}: the page without the block`);
    }
  } finally { console.error = saved; }
  assert.deepEqual(logged.map((a) => a[0]), Array(4).fill("portal view failed"));
  assert.ok(!JSON.stringify(logged).includes("SECRET"));
  // A stored card without a bullets array is skipped (the others stay).
  const e = insertRow(DB, "earnings_events", rows.event({ watch_id: ids.ts2, subject: "TS2", period_key: "FY2026Q4", state: "released", release_at: iso(NOW - 2 * H) }));
  insertRow(DB, "earnings_summaries", rows.summary({ event_id: e, claim_id: "00000000-0000-4000-9000-00000000bad1", submitted_at: iso(NOW - 30 * 60_000),
    card_json: JSON.stringify({ format: "coverage", stage: "first_take" }) }));
  const r = await render(DB, "summarize", "/p/coverage");
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, new RegExp(`id="earn-${e}"`));
  assert.match(r.text, /<span class="nu-ct">4<\/span><a class="see" href="\/p\/earnings\?pipeline=coverage">/, "the skipped card is not counted");
});

// --- PE-4 ------------------------------------------------------------------------------------------------------
const model = (over = {}) => ({ id: 7, pipeline: "coverage", subject: "TST", period_label: "third quarter of fiscal 2026", state: "transcript_found",
  display_name: "Testco Corp.", watch_ticker: "TST", summary_id: 70, stage: "full", card: coverageCard({ eight: true, withheldOn: 2, alert: "Withheld from the prints: adj. EBITDA" }),
  submitted_at: "2026-12-02T21:19:00.000Z", marked_wrong: false, ...over });
const S = (x) => String(x);

// The card's words: the alert, every ordered list and the links line, tags stripped (bullet numbers as "N. ").
function cardWords(h) {
  const parts = [...h.matchAll(/<p class="earn-alert">[\s\S]*?<\/p>|<ol class="earn-b">[\s\S]*?<\/ol>|<p class="earn-links">[\s\S]*?<\/p>/g)].map((m) => m[0]).join(" ");
  return decode(parts.replace(/<span class="earn-n">([^<]*)<\/span>/g, "$1. ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}
function markdownWords(card, state) {
  const c = structuredClone(card);
  if (c.links?.transcript) c.links.transcript.label = "Transcript";
  if (c.links?.press_release) c.links.press_release.label = "Press release";
  return FMT.cardMarkdown(c, { transcriptState: state }).replace(/\*\*/g, "").replace(/_/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^ {3}- /gm, "").replace(/\s+/g, " ").trim();
}

test("PE-4: the card: exact HTML, every state, the links line last, and the same words as cardMarkdown", () => {
  // Exact HTML of an aux full card (5 bullets).
  const aux = model({ id: 9, pipeline: "aux", subject: "syn_aux", period_label: "third quarter of 2026", display_name: "Synthco Aux Systems (Testco parts supplier; synthetic)",
    watch_ticker: null, card: auxCard(), submitted_at: "2026-12-03T13:10:00.000Z" });
  const pk = /class="pic mono (t\d)/.exec(S(PE.earningsCard(aux)))[1];
  assert.equal(S(PE.earningsCard(aux)), `<article class="card earn-card" id="earn-9">
<div class="earn-hd"><span class="earn-av"><span class="pic mono ${pk}" data-logo="syn_aux">SA</span></span><div class="who"><div class="name"><b>Synthco Aux Systems</b></div><div class="src">Posted Thu 3 Dec 08:10 ET</div></div>
<div class="earn-chips"><span class="ev2 t-gold">Full</span></div></div>
<h3 class="earn-t"><a href="/p/earnings?e=9">Third quarter of 2026 results</a></h3>
<ol class="earn-b"><li><span class="earn-n">1</span><b>Prints.</b> Bookings $9.5M; revenue grew for a third quarter running on the made-up plant line.</li><li><span class="earn-n">2</span><b>New.</b> A second synthetic plant opened in the quarter, doubling made-up capacity for the widget parts.</li><li><span class="earn-n">3</span><b>Takeaways.</b> The parts maker sells into the Testco line, so its bookings lead Testco&#39;s widget orders.</li><li><span class="earn-n">4</span><b>Released.</b> Plant two output, a new made-up parts catalogue and a service tier for the widget fleet.</li><li><span class="earn-n">5</span><b>Widget parts.</b> Parts made up two thirds of bookings; the rest was the made-up service tier.</li></ol>
<p class="earn-links"><a href="https://synthco.example.com/ir/q3-2026-call" target="_blank" rel="noopener noreferrer" title="Synthco investor relations">Transcript</a> | <a href="https://synthco.example.com/news/q3-2026" target="_blank" rel="noopener noreferrer">Press release</a></p></article>`);
  // Coverage full: 8 bullets, the alert first, a withheld note, bullet 3 lines, the logo key and monogram, the ticker link.
  const full = S(PE.earningsCard(model()));
  assert.match(full, /<span class="pic mono t\d" data-logo="TST">TST<\/span>/);
  assert.match(full, /<div class="name"><b>TST<\/b><a class="tk" href="\/p\/c\/TST">TST<\/a><\/div><div class="src">Posted Wed 2 Dec 16:19 ET<\/div>/);
  assert.match(full, /<\/h3>\n<p class="earn-alert">Withheld from the prints: adj\. EBITDA<\/p>\n<ol class="earn-b">/, "the alert is the first line under the title");
  assert.equal((full.match(/<span class="earn-n">/g) || []).length, 8);
  assert.match(full, /<b>New\.<\/b> Widget orders doubled[^<]*<em class="earn-wh">1 figure withheld: failed source check<\/em><\/li>/);
  assert.match(full, /<span class="earn-n">3<\/span><b>Forecast\.<\/b><ul class="earn-l"><li>Revenue: &quot;between \$17\.0 million and \$18\.0 million&quot;<\/li>/);
  assert.match(full, /title="Stock Analysis \(data source: Quartr\)">Transcript<\/a> \| <a href="https:\/\/www\.sec\.gov\/[^"]+" target="_blank" rel="noopener noreferrer">Press release<\/a><\/p><\/article>$/);
  assert.doesNotMatch(full, /earn-more|Marked wrong/);
  // First take: bullets 4-5 call pending, "(no formal guidance)", Transcript: pending.
  const ft = S(PE.earningsCard(model({ stage: "first_take", card: coverageCard({ stage: "first_take", transcript: null, noGuidance: true }) })));
  assert.match(ft, /<span class="ev2 t-blue">First take<\/span>/);
  assert.match(ft, /<span class="earn-n">3<\/span><b>Forecast<\/b> \(no formal guidance\)\.<\/li>/);
  assert.match(ft, /<span class="earn-n">4<\/span><b>Takeaways\.<\/b> <span class="earn-pend">call pending<\/span><\/li><li><span class="earn-n">5<\/span><b>Easy to miss\.<\/b> <span class="earn-pend">call pending<\/span>/);
  assert.match(ft, /<p class="earn-links">Transcript: pending \| <a [^>]+>Press release<\/a><\/p><\/article>$/);
  // transcript_missing: the shared words; the event page points them at the owner forms.
  const miss = model({ state: "transcript_missing", period_label: null, stage: "first_take", card: coverageCard({ stage: "first_take", transcript: null, press: null }) });
  assert.match(S(PE.earningsCard(miss)), /<p class="earn-links">Transcript: none found in 48 h \| Press release: none<\/p>/);
  assert.match(S(PE.earningsCard(miss, { eventPage: true })), /<p class="earn-links"><a href="#earn-actions">Transcript: none found in 48 h<\/a> \| Press release: none<\/p>/);
  assert.match(S(PE.earningsCard(miss)), /<a href="\/p\/earnings\?e=7">Quarterly results<\/a>/, "no period label");
  // Marked wrong: the chip and the flag class, the card still whole.
  const flagged = S(PE.earningsCard(model({ marked_wrong: true })));
  assert.match(flagged, /^<article class="card earn-card earn-flag" id="earn-7">/);
  assert.match(flagged, /<div class="earn-chips"><span class="ev2 t-gold">Full<\/span><span class="ev2 earn-bad">Marked wrong<\/span><\/div>/);
  assert.equal((flagged.match(/<span class="earn-n">/g) || []).length, 8);
  // An unparseable time: no "Posted" line, no throw.
  for (const bad of ["not a time", null, 12345, "2026-13-45T99:00:00Z"]) assert.doesNotMatch(S(PE.earningsCard(model({ submitted_at: bad }))), /class="src"/, String(bad));
  assert.equal(PE.etAt("2026-12-02T21:19:00.000Z"), "Wed 2 Dec 16:19 ET");
  assert.equal(PE.etAt("nope"), "");
  // Compact: bullet 1 open, bullets 2..n in a closed <details>.
  const compact = S(PE.earningsCard(model(), { form: "compact" }));
  assert.match(compact, /<ol class="earn-b"><li><span class="earn-n">1<\/span><b>Prints\.<\/b>[^]*?<\/li><\/ol>\n<details class="earn-more"><summary>All 8 bullets<\/summary><ol class="earn-b"><li><span class="earn-n">2<\/span>/);
  assert.doesNotMatch(compact, /<details[^>]* open/);
  assert.equal((compact.match(/<span class="earn-n">/g) || []).length, 8, "every bullet is carried");
  // Aux monogram from its ticker when it has one.
  assert.match(S(PE.earningsCard(model({ pipeline: "aux", subject: "syn_aux2", watch_ticker: "SYN2", display_name: "Synthco Two" }))),
    /<span class="pic mono t\d long" data-logo="syn_aux2">SYN2<\/span><\/span><div class="who"><div class="name"><b>Synthco Two<\/b><span class="tk">SYN2<\/span>/);
  // Parity with cardMarkdown, every fixture card and both forms.
  const fixtures = [[coverageCard({ eight: true, withheldOn: 2, alert: "Withheld from the prints: adj. EBITDA" }), "transcript_found"],
    [coverageCard({ stage: "first_take", transcript: null, noGuidance: true }), "released"], [auxCard(), "transcript_found"], [auxCard({ stage: "first_take" }), "released"],
    [coverageCard({ stage: "first_take", transcript: null, label: null }), "transcript_missing"], [coverageCard({ withheldOn: 1, alert: "Withheld from the prints: revenue" }), "closed"]];
  for (const [card, state] of fixtures) {
    for (const form of ["full", "compact"]) {
      const h = S(PE.earningsCard(model({ card, state, stage: card.stage }), { form }));
      assert.equal(cardWords(h), markdownWords(card, state), `${card.format} ${card.stage} ${state} ${form}`);
      assert.match(h, /<p class="earn-links">[\s\S]*?<\/p><\/article>$/, "the links line is the last child");
    }
  }
  // The title-note rule is the formatter's: a text that only opens with a bracket keeps the titled form.
  assert.deepEqual(PE.bulletLead({ n: 3, title: "Forecast.", text: "(a) more widgets; (b) fewer parts" }), { title: "Forecast.", text: "(a) more widgets; (b) fewer parts" });
  assert.deepEqual(PE.bulletLead({ n: 3, title: "Forecast", text: "(no formal guidance)." }), { title: "Forecast", text: "(no formal guidance)." });
  assert.deepEqual(PE.bulletLead({ n: 5, title: "Widget parts", text: "" }), { title: "Widget parts.", text: "" });
});

test("PE-4: on the pages, every earnings card ends with its links line; the shown version alone decides the Marked wrong chip", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded();
  for (const path of ["/p/coverage", "/p/aux", "/p/today", `/p/c/${CT}`, `/p/item?kind=coverage&id=${ids.itemRelease}`, `/p/earnings?e=${ids.evFull}`, `/p/earnings?e=${ids.evAux}`]) {
    const r = await render(DB, "summarize", path);
    const arts = r.text.match(/<article class="card earn-card[\s\S]*?<\/article>/g) || [];
    assert.ok(arts.length >= 1, path);
    for (const a of arts) assert.match(a, /\n<p class="earn-links">(?:(?!<\/p>)[\s\S])*<\/p><\/article>$/, path);
  }
  const cov = (await render(DB, "summarize", "/p/coverage")).text;
  const card = (id) => new RegExp(`<article class="card earn-card[^"]*" id="earn-${id}"[\\s\\S]*?</article>`).exec(cov)[0];
  assert.doesNotMatch(card(ids.evFull), /Marked wrong|earn-flag/, "marked wrong on an older version only");
  assert.match(card(ids.evFlag), /earn-flag[\s\S]*Marked wrong/);
  assert.match(card(ids.evMissing), /Quarterly results[\s\S]*Transcript: none found in 48 h/);
  assert.match(card(ids.evFirst), /First take[\s\S]*Transcript: pending/);
});

// --- PE-5 ------------------------------------------------------------------------------------------------------
const stubGet = (answer) => {
  const calls = [];
  const get = async (qs) => { calls.push(qs); return answer(qs); };
  return { calls, get };
};
const json = (body, status = 200) => Response.json(body, { status });

test("PE-5: /p/earnings fails closed, reads only the read handler, and keeps its parameters to the presets", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  for (const auth of [undefined, { ok: false }, { ok: "true" }]) {
    const out = await P.VIEWS.earnings({ env: {}, url: new URL(`${ORIGIN}/p/earnings?e=1`), auth, now: NOW });
    assert.equal(out.status, 403, JSON.stringify(auth));
  }
  const { DB } = seeded();
  const ev = { event_id: 5, pipeline: "coverage", subject: "TST", display_name: "Testco Corp.", ticker: "TST", period_label: "fourth quarter", state: "expected",
    release_at: null, latest: null, expected_date: "2026-12-10", expected_time: "after the close" };
  const s = stubGet(async (qs) => (qs === "view=tile" ? json({ release_to_first_take_min: { p50: 19 }, call_to_full_min: { p50: 130 }, transcript_missing_30d: 1 })
    : json({ mode: "detect", events: [ev, { ...ev, event_id: 6, subject: "TS2", ticker: "TS2", expected_date: null }, { ...ev, event_id: 8, state: "released",
      release_at: "2026-12-03T12:05:00.000Z", expected_date: null }] })));
  const go = async (path, mode = "detect") => render(DB, mode, path, { deps: { earnings: { get: s.get } } });
  const def = await go("/p/earnings");
  assert.equal(def.status, 200);
  assert.deepEqual(s.calls.splice(0), ["view=list&days=30", "view=tile"]);
  assert.deepEqual(sqls(def.spy).filter((q) => !/INSERT INTO portal_views/.test(q)), [], "no statement but the view counter");
  const m = mainOf(def.text);
  assert.match(def.text, /<nav class="modes" aria-label="Pipeline"><a href="\/p\/earnings" aria-current="page">All<\/a><a href="\/p\/earnings\?pipeline=coverage">Coverage<\/a><a href="\/p\/earnings\?pipeline=aux">Auxiliary<\/a><\/nav>/);
  assert.match(m, /<nav class="presets" aria-label="Window"><a href="\/p\/earnings\?days=7">7 days<\/a><a href="\/p\/earnings\?days=14">14 days<\/a><a href="\/p\/earnings" aria-current="true">30 days<\/a><a href="\/p\/earnings\?days=90">90 days<\/a><\/nav>/);
  assert.match(m, /<a class="nu-row" href="\/p\/earnings\?e=5" role="listitem">[\s\S]*?<span class="nu-t">Results expected Thu 10 Dec<\/span>/);
  assert.match(m, /<a class="nu-row" href="\/p\/earnings\?e=6" role="listitem">[\s\S]*?<span class="nu-t">Results expected<\/span>/);
  assert.match(m, /href="\/p\/earnings\?e=8"[\s\S]*?<span class="nu-in">07:05 ET<\/span><span class="nu-t">Release read; first take pending<\/span>/);
  assert.doesNotMatch(m, /<a [^>]*>(?:(?!<\/a>)[\s\S])*<a /, "no nested link");
  assert.match(m, /<h3>Timing<\/h3><div class="kpis"><div class="kpi"><b>19m<\/b><span>Release → first take, p50<\/span><\/div><div class="kpi"><b>2h 10m<\/b>/);
  await go("/p/earnings?days=7&pipeline=aux");
  assert.deepEqual(s.calls.splice(0), ["view=list&days=7&pipeline=aux", "view=tile"]);
  const bad = await go("/p/earnings?days=8&pipeline=%3Cevil%3E");
  assert.deepEqual(s.calls.splice(0), ["view=list&days=30", "view=tile"], "bad parameters fall back");
  assert.doesNotMatch(bad.text, /evil|days=8/, "never echoed");
  // The event page's query; bad ids are a 404 that reads nothing and is not counted.
  const before = views(DB);
  for (const e of ["0", "abc", "01", "1e3", "-4", "9999999999", "1000000000", ""]) {
    const r = await go(`/p/earnings?e=${e}`);
    assert.equal(r.status, 404, e);
  }
  assert.deepEqual(s.calls, [], "no read for a bad id");
  assert.equal(views(DB), before, "404s are not counted");
  const s404 = stubGet(async () => json({ error: "unknown event" }, 404));
  assert.equal((await render(DB, "detect", "/p/earnings?e=77", { deps: { earnings: { get: s404.get } } })).status, 404);
  assert.deepEqual(s404.calls, ["view=event&e=77"]);
  // The handler fails: the page says so (200) and logs a fixed line.
  const logged = [];
  const saved = console.error;
  console.error = (...a) => logged.push(a);
  try {
    for (const getter of [async () => json({ error: "x" }, 500), async () => { throw new Error("SECRET-GET"); }, async () => json({ error: "off" }, 409), null]) {
      for (const path of ["/p/earnings", "/p/earnings?e=5"]) {
        const r = await render(DB, "detect", path, { deps: { earnings: getter ? { get: getter } : null } });
        assert.equal(r.status, 200, path);
        assert.match(r.text, /<p class="empty">Earnings data unavailable\. Try again\.<\/p>/, path);
        assert.doesNotMatch(r.text, /SECRET/);
      }
    }
  } finally { console.error = saved; }
  assert.ok(logged.length >= 8 && logged.every((a) => a[0] === "portal view failed" && a[1] === "earnings"));
});

test("PE-5: the event page: meta and item links, the full card, jump links, sources, withheld, owner forms by mode, then closed history", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded();
  const r = await render(DB, "summarize", `/p/earnings?e=${ids.evFull}`);
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>TST · Third quarter of fiscal 2026 results<\/h1>/);
  const m = mainOf(r.text);
  const order = [`<p class="meta">TST · Coverage · Transcript found · Released Wed 2 Dec 16:00 ET · <a href="/p/item?kind=coverage&amp;id=${ids.itemRelease}">Release item</a> · <a href="/p/item?kind=coverage&amp;id=${ids.itemNotice}">Notice item</a></p>`,
    `<article class="card earn-card" id="earn-${ids.evFull}">`, '<nav class="earn-jump" aria-label="On this page"><a href="#earn-sources">Sources</a><a href="#earn-withheld">Withheld</a><a href="#earn-actions">Actions</a></nav>',
    '<h2 id="earn-sources">Sources</h2>', '<h2 id="earn-withheld">Withheld</h2>', '<h2 id="earn-actions">Owner actions</h2>', "<h2>Computations</h2>", "<h2>Timing</h2>",
    '<details class="earn-sec"><summary><h2>Stage history</h2></summary>', '<details class="earn-sec"><summary><h2>Texts</h2></summary>', '<details class="earn-sec"><summary><h2>Fires</h2></summary>'];
  let at = -1;
  for (const o of order) { const i = m.indexOf(o); assert.ok(i > at, `in order: ${o.slice(0, 60)}`); at = i; }
  assert.doesNotMatch(m, /earn-more/, "the full form");
  assert.match(m, /<li><b>\$16\.0M<\/b> \(bullet 1\) · “Revenue was \$16\.0 million” · <span class="earn-ok">✓<\/span> verified · release · <a href="https:\/\/www\.sec\.gov\/[^"]+" target="_blank" rel="noopener noreferrer">Source<\/a> · fetched Wed 2 Dec 16:05 ET<\/li>/);
  assert.match(m, /should double again in 2027” · <span class="earn-ok">✓<\/span> verified · per transcript · <a href="https:\/\/stockanalysis\.com\//);
  assert.match(m, /<li><b>\+5\.1 pts<\/b> \(bullet 1\) · <span class="earn-ok">✓<\/span> derived · computed<\/li>/);
  assert.match(m, /<li>Withheld: failed source check · bullet 2 · value_mismatch · <span class="earn-pend">Backlog rose to \$41\.5M\.<\/span><\/li>/);
  assert.match(m, /<li>Gross margin change: 53\.2% - 48\.1% = 5\.1 pts<\/li>/);
  assert.match(m, /<div class="kpis"><div class="kpi"><b>19m<\/b><span>Release → first take<\/span><\/div><div class="kpi"><b>1h 30m<\/b><span>Call → transcript<\/span><\/div><div class="kpi"><b>2h 10m<\/b><span>Call → full<\/span>/);
  assert.match(m, /<tr><td>1<\/td><td>First take<\/td><td>Wed 2 Dec 16:19 ET<\/td>[\s\S]*?<td>yes<\/td><\/tr><tr><td>2<\/td><td>Full<\/td><td>Wed 2 Dec 18:40 ET<\/td><td>214<\/td><td>9 \(1\)<\/td><td>3 \(0\)<\/td><td>per_transcript<\/td><td><\/td><\/tr>/);
  assert.match(m, /<td>transcript<\/td><td>third_party<\/td><td>stockanalysis<\/td><td>https:\/\/stockanalysis\.com\/stocks\/tst\/transcripts\/2-q3-2026\/<\/td>/, "the Texts URL is text");
  assert.doesNotMatch(m, /<details[^>]* open/);
  assert.match(m, /<li>Marked wrong · portal · Wed 2 Dec 17:00 ET · Synthetic: the margin bridge was off\.<\/li>/, "the action log, no actor");
  assert.doesNotMatch(m, /owner ·|· owner/, "the actor is not shown");
  // Owner forms: summarize has all four.
  const forms = [...m.matchAll(/<form class="earn-f" method="post" action="\/p\/api\/earnings"><input type="hidden" name="action" value="([a-z_]+)"><input type="hidden" name="event_id" value="(\d+)">/g)];
  assert.deepEqual(forms.map((f) => f[1]), ["paste_url", "set_call_time", "mark_wrong", "regenerate"]);
  assert.ok(forms.every((f) => Number(f[2]) === ids.evFull));
  assert.match(m, /<input type="url" name="url" maxlength="2000" required>/);
  assert.match(m, /<select name="kind"><option value="transcript">Transcript<\/option><option value="remarks">Prepared remarks<\/option><\/select>/);
  assert.match(m, /<input type="datetime-local" name="call_at_et" value="2026-12-02T16:30" required>/);
  assert.match(m, new RegExp(`<select name="summary_id"><option value="${ids.fullV2}">v2 · Full · Wed 2 Dec 18:40 ET</option><option value="${ids.fullV1}">v1 · First take`));
  assert.match(m, /<textarea name="note" maxlength="500" rows="3"><\/textarea>/);
  assert.match(m, /Fetched once by the next run \(within 5 minutes\); robots\.txt is respected\./);
  assert.match(m, /The card stays visible with a Marked wrong badge\./);
  assert.match(m, /Up to 3 a day\./);
  // Detect: the paste and call-time forms only.
  const det = mainOf((await render(DB, "detect", `/p/earnings?e=${ids.evFull}`)).text);
  assert.deepEqual([...det.matchAll(/name="action" value="([a-z_]+)"/g)].map((f) => f[1]), ["paste_url", "set_call_time"]);
  // No summary yet: one state line instead of the card.
  const pend = mainOf((await render(DB, "summarize", `/p/earnings?e=${ids.evPending}`)).text);
  assert.match(pend, /<\/p>\n<p class="empty">Release read; first take pending<\/p>\n<nav class="earn-jump"/);
  assert.doesNotMatch(pend, /Release item|Notice item|earn-card/);
  // Item links only from positive integers.
  for (const v of ["12", -1, 0, 1.5, null]) {
    const s = stubGet(async () => json({ event_id: 5, pipeline: "aux", subject: "syn_aux", state: "released", latest: null, release_item_id: v, notice_item_id: v }));
    const x = await render(DB, "detect", "/p/earnings?e=5", { deps: { earnings: { get: s.get } } });
    assert.doesNotMatch(x.text, /Release item|Notice item/, String(v));
  }
  const ok = stubGet(async () => json({ event_id: 5, pipeline: "aux", subject: "syn_aux", state: "released", latest: null, release_item_id: 31, notice_item_id: null }));
  assert.match((await render(DB, "detect", "/p/earnings?e=5", { deps: { earnings: { get: ok.get } } })).text, /<a href="\/p\/item\?kind=aux&amp;id=31">Release item<\/a><\/p>/);
  // The list from the real read handler.
  const list = mainOf((await render(DB, "summarize", "/p/earnings")).text);
  for (const id of [ids.evFull, ids.evFirst, ids.evFlag, ids.evMissing, ids.evAux, ids.evPending]) assert.match(list, new RegExp(`href="/p/earnings\\?e=${id}"`));
  assert.match(list, /<span class="ev2 t-grey">Transcript found<\/span><span class="ev2 t-gold">Full<\/span><span class="ev2 earn-bad">Marked wrong<\/span>/, "the flagged event's chips");
});

test("PE-5: the real read handler carries the notice and release items and the expected day, through the Worker", async () => {
  const env = sessionEnv({ EARNINGS: "summarize" });
  const ids = seedEarningsCards(env.DB, { now: new Date().toISOString(), upcoming: true });
  const get = getterOf(env);
  const ev = await (await get(`view=event&e=${ids.evFull}`)).json();
  assert.deepEqual([ev.release_item_id, ev.notice_item_id], [ids.itemRelease, ids.itemNotice]);
  const next = await (await get(`view=event&e=${ids.evNext}`)).json();
  assert.equal(next.expected_time, "after the close");
  assert.match(next.expected_date, /^\d{4}-\d{2}-\d{2}$/);
  const list = await (await get("view=list&days=30")).json();
  for (const e of list.events) for (const k of ["expected_date", "expected_time"]) assert.ok(k in e, k);
  const cookie = await sessionCookie(env);
  const page = await pfetch(worker, env, `/p/earnings?e=${ids.evFull}`, { cookie });
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp(`<a href="/p/item\\?kind=coverage&amp;id=${ids.itemRelease}">Release item</a> · <a href="/p/item\\?kind=coverage&amp;id=${ids.itemNotice}">Notice item</a>`));
  assert.match(page.text, /<a href="\/p\/earnings" aria-current="page">Earnings<\/a>/);
});

// --- PE-6 ------------------------------------------------------------------------------------------------------
const stubAction = (answer) => {
  const calls = [];
  const action = async (body, who) => { calls.push({ body, who }); return answer(body, who); };
  return { calls, action };
};

test("PE-6: POST /p/api/earnings: same origin, content type, JSON pass-through, the form's redirect and Not saved pages, the rebuilt body", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB } = seeded();
  const post = (s, opts) => render(DB, "summarize", "/p/api/earnings", { method: "POST", deps: { earnings: { action: s.action, get: async () => json({}) } }, ...opts });
  const s = stubAction(async () => json({ action_id: 1 }));
  for (const opts of [{ origin: "https://evil.example.com", json: { action: "regenerate", event_id: 1 } }, { origin: "null", json: {} }, { json: {} },
    { origin: "https://evil.example.com", form: { action: "regenerate", event_id: "1" } }, { headers: { "sec-fetch-site": "cross-site" }, form: { action: "regenerate" } }]) {
    const r = await post(s, opts);
    assert.equal(r.status, 403, JSON.stringify(opts));
    assert.deepEqual(JSON.parse(r.text), { error: "forbidden" });
  }
  assert.equal(s.calls.length, 0, "the handler is never called");
  const plain = await post(s, { origin: ORIGIN, headers: { "content-type": "text/plain" } });
  assert.equal(plain.status, 415);
  assert.equal((await post(s, { origin: ORIGIN, headers: { "content-type": "application/json" }, json: undefined })).status, 400);
  // Same-site by Sec-Fetch-Site alone (a native form with Origin: null).
  assert.equal((await post(s, { headers: { "sec-fetch-site": "same-origin" }, form: { action: "regenerate", event_id: "4" } })).status, 303);
  s.calls.splice(0);
  // JSON: any status passed through with the portal headers.
  for (const st of [200, 400, 409, 429, 500]) {
    const x = stubAction(async () => json({ error: `syn ${st}` }, st));
    const r = await post(x, { origin: ORIGIN, json: { action: "mark_wrong", event_id: 3, summary_id: 9, note: "n" } });
    assert.equal(r.status, st);
    assert.deepEqual(JSON.parse(r.text), { error: `syn ${st}` });
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
  // Form: 2xx -> 303 to the event page (from the integer); anything else -> Not saved with that status and a Back link.
  const ok = await post(s, { origin: ORIGIN, form: { action: "regenerate", event_id: "42" } });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/p/earnings?e=42");
  for (const st of [400, 404, 409, 429, 500]) {
    const x = stubAction(async () => json({ error: `syn <b>${st}</b>` }, st));
    const r = await post(x, { origin: ORIGIN, form: { action: "regenerate", event_id: "42" } });
    assert.equal(r.status, st);
    assert.match(r.text, new RegExp(`<h1>Not saved</h1>[\\s\\S]*<p>Not saved: syn &lt;b&gt;${st}&lt;/b&gt;</p><p><a href="/p/earnings\\?e=42">Back</a></p>`));
  }
  const evil = await post(stubAction(async () => json({ error: "x" }, 400)), { origin: ORIGIN, form: { action: "regenerate", event_id: "javascript:alert(1)" } });
  assert.match(evil.text, /<a href="\/p\/earnings">Back<\/a>/, "the Back link is built from an integer only");
  // A throw: the generic error page (form) or 500 JSON, with a fixed log line.
  const logged = [];
  const saved = console.error;
  console.error = (...a) => logged.push(a);
  try {
    const boom = stubAction(async () => { throw new Error("SECRET-ACTION"); });
    const f = await post(boom, { origin: ORIGIN, form: { action: "regenerate", event_id: "1" } });
    assert.equal(f.status, 500);
    assert.match(f.text, /Something went wrong\. Try again\./);
    const j = await post(boom, { origin: ORIGIN, json: { action: "regenerate", event_id: 1 } });
    assert.equal(j.status, 500);
    assert.deepEqual(JSON.parse(j.text), { error: "not saved" });
  } finally { console.error = saved; }
  assert.deepEqual(logged, [["portal view failed", "earnings-action"], ["portal view failed", "earnings-action"]]);
  // No handler: 500 JSON.
  const none = await render(DB, "summarize", "/p/api/earnings", { method: "POST", origin: ORIGIN, json: { action: "regenerate", event_id: 1 }, deps: { earnings: null } });
  assert.equal(none.status, 500);
  assert.deepEqual(JSON.parse(none.text), { error: "earnings unavailable" });
  // The body passed on: the allowed keys only, integers coerced, the New York call time as ISO; who as whoForPortal gives it.
  s.calls.splice(0);
  await post(s, { origin: ORIGIN, form: { action: "mark_wrong", event_id: "12", summary_id: "34", note: "n", actor: "admin", via: "admin", evil: "1" } });
  await post(s, { origin: ORIGIN, form: { action: "set_call_time", event_id: "12", call_at_et: "2026-12-03T16:30" } });
  await post(s, { origin: ORIGIN, form: { action: "set_call_time", event_id: "12", call_at_et: "2026-07-01T16:30" } });
  await post(s, { origin: ORIGIN, form: { action: "set_call_time", event_id: "12", call_at_et: "tomorrow" } });
  await post(s, { origin: ORIGIN, form: { action: "paste_url", event_id: "12", url: "https://example.com/t", kind: "remarks", call_at: "2026-01-01T00:00:00Z" } });
  await post(s, { origin: ORIGIN, json: { action: "set_call_time", event_id: "12", call_at: "2026-12-03T21:30:00Z", call_at_et: "x", who: { actor: "admin" } } });
  assert.deepEqual(s.calls.map((c) => c.body), [
    { action: "mark_wrong", note: "n", event_id: 12, summary_id: 34 },
    { action: "set_call_time", event_id: 12, call_at: "2026-12-03T21:30:00.000Z" },
    { action: "set_call_time", event_id: 12, call_at: "2026-07-01T20:30:00.000Z" },
    { action: "set_call_time", event_id: 12, call_at: "tomorrow" },
    { action: "paste_url", url: "https://example.com/t", kind: "remarks", event_id: 12 },
    { action: "set_call_time", event_id: 12, call_at: "2026-12-03T21:30:00Z" },
  ]);
  for (const c of s.calls) assert.deepEqual(c.who, { actor: "app", via: "session", request_id: null });
});

test("PE-6: POST /p/api/earnings caps the body at 8 KiB, as POST /v1/earnings/action does, before the handler", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB } = seeded();
  assert.equal(P.EARN_BODY_MAX, ACT.ACTION_BODY_MAX, "the same cap as the action route");
  const s = stubAction(async () => json({ action_id: 1 }));
  const post = (opts) => render(DB, "summarize", "/p/api/earnings", { method: "POST", origin: ORIGIN, deps: { earnings: { action: s.action, get: async () => json({}) } }, ...opts });
  // A form of exactly the cap passes; one byte more does not (no Content-Length: read in chunks).
  const base = { action: "mark_wrong", event_id: "7", summary_id: "9", note: "" };
  const fill = P.EARN_BODY_MAX - new URLSearchParams(base).toString().length;
  const at = { ...base, note: "n".repeat(fill) };
  assert.equal(new URLSearchParams(at).toString().length, P.EARN_BODY_MAX);
  const okForm = await post({ form: at });
  assert.equal(okForm.status, 303);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].body.note.length, fill);
  s.calls.splice(0);
  const bigForm = await post({ form: { ...at, note: at.note + "n" } });
  assert.equal(bigForm.status, 413);
  assert.match(bigForm.text, /<h1>Not saved<\/h1>[\s\S]*<p>Not saved: body over 8 KB\.<\/p><p><a href="\/p\/earnings">Back<\/a><\/p>/);
  const bigJson = await post({ json: { action: "mark_wrong", event_id: 7, summary_id: 9, note: "n".repeat(P.EARN_BODY_MAX) } });
  assert.equal(bigJson.status, 413);
  assert.deepEqual(JSON.parse(bigJson.text), { error: "body over 8 KB" });
  assert.equal(bigJson.headers.get("cache-control"), "no-store");
  // A declared Content-Length over the cap is refused before any read, whatever the body holds.
  const declared = await post({ json: { action: "regenerate", event_id: 7 }, headers: { "content-length": String(P.EARN_BODY_MAX + 1) } });
  assert.equal(declared.status, 413);
  assert.deepEqual(JSON.parse(declared.text), { error: "body over 8 KB" });
  const declaredForm = await post({ form: { action: "regenerate", event_id: "7" }, headers: { "content-length": "50000000" } });
  assert.equal(declaredForm.status, 413);
  assert.equal(s.calls.length, 0, "the handler never sees an oversized body");
  // Same origin and content type still come first; a malformed body under the cap is still 400.
  assert.equal((await post({ origin: "https://evil.example.com", json: { note: "n".repeat(P.EARN_BODY_MAX) } })).status, 403);
  assert.equal((await post({ headers: { "content-type": "text/plain", "content-length": "50000000" } })).status, 415);
  const broken = await render(DB, "summarize", "/p/api/earnings", { method: "POST", origin: ORIGIN, headers: { "content-type": "application/json" },
    deps: { earnings: { action: s.action, get: async () => json({}) } } });
  assert.equal(broken.status, 400);
  assert.equal(s.calls.length, 0);
});

test("PE-6: through the Worker the owner's action is stored with via portal; detect refuses regenerate; off is an unknown path", async () => {
  for (const mode of ["summarize", "detect", "off"]) {
    const env = sessionEnv({ EARNINGS: mode });
    const ids = seedEarningsCards(env.DB, { now: new Date().toISOString() });
    const cookie = await sessionCookie(env);
    const r = await pfetch(worker, env, "/p/api/earnings", { method: "POST", cookie, origin: ORIGIN, form: { action: "mark_wrong", event_id: String(ids.evFlag), summary_id: String(ids.flagV1), note: "Synthetic portal note" } });
    const stored = env.DB.db.prepare("SELECT action, via, actor, note FROM earnings_actions WHERE note = 'Synthetic portal note'").all().map((x) => ({ ...x }));
    if (mode === "off") {
      assert.equal(r.status, 404);
      assert.deepEqual(stored, []);
      continue;
    }
    assert.equal(r.status, 303, mode);
    assert.equal(r.headers.get("location"), `/p/earnings?e=${ids.evFlag}`);
    assert.deepEqual(stored, [{ action: "mark_wrong", via: "portal", actor: "app", note: "Synthetic portal note" }], mode);
    const regen = await pfetch(worker, env, "/p/api/earnings", { method: "POST", cookie, origin: ORIGIN, json: { action: "regenerate", event_id: ids.evFull } });
    assert.equal(regen.status, mode === "detect" ? 409 : 200, mode);
    const page = await pfetch(worker, env, "/p/api/earnings", { method: "POST", cookie, origin: ORIGIN, form: { action: "regenerate", event_id: String(ids.evFull) } });
    if (mode === "detect") assert.match(page.text, /Not saved: earnings summaries are off/);
  }
});

// --- PE-7 ------------------------------------------------------------------------------------------------------
function inert(text, label) {
  const m = mainOf(text);
  assert.equal((text.match(/<script\b/g) || []).length, 1, `${label}: the shell's one script`);
  assert.doesNotMatch(m, /<script|<img|<b>bold/i, `${label}: no live markup`);
  assert.doesNotMatch(text, /<[^>]*\son[a-z]+\s*=/i, `${label}: no event attribute`);
  assert.doesNotMatch(m, /\sstyle=/i, `${label}: no style attribute`);
  for (const [, href] of m.matchAll(/\shref="([^"]*)"/g)) assert.match(href, /^(https:\/\/|\/|#)/, `${label}: href ${href}`);
  assert.doesNotMatch(m, /href="(javascript|data|http):/i, label);
}

test("PE-7: hostile stored text renders as text; links only for https; the Texts and pasted URLs are never links", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded({ hostile: true });
  const aux = await render(DB, "summarize", "/p/aux");
  inert(aux.text, "aux band");
  assert.match(aux.text, new RegExp(`id="earn-${ids.evBad}"`));
  assert.match(aux.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt; results/, "the period label as text");
  assert.match(aux.text, /<p class="earn-links">Transcript: pending \| Press release: none<\/p>/, "javascript: and http: links fall back to the text form");
  const ev = await render(DB, "summarize", `/p/earnings?e=${ids.evBad}`);
  inert(ev.text, "event page");
  const m = mainOf(ev.text);
  assert.match(m, /<td>data:text\/html,&lt;script&gt;alert\(4\)&lt;\/script&gt;<\/td>/, "the Texts URL as text");
  assert.match(m, /<li>Pasted a link · portal · [^<]* · transcript · &quot;&gt;&lt;img src=x onerror=alert\(2\)&gt; · javascript:alert\(3\)<\/li>/, "the pasted URL as text");
  assert.match(m, /· data:text\/html,&lt;script&gt;alert\(4\)&lt;\/script&gt; · fetched/, "a fact's non-https source URL as text");
  for (const path of ["/p/earnings", "/p/earnings?pipeline=aux"]) inert((await render(DB, "summarize", path)).text, path);
  // The read handler's every string field, hostile (a stub: some of these columns refuse such values in the database).
  const X = HOSTILE;
  const card = { format: "aux", stage: "full", alert: X.script, bullets: [{ n: X.img, title: X.script, text: X.amp, lines: [X.img], withheld_note: X.script }],
    links: { transcript: { url: X.data, source: X.img }, press_release: { url: X.js } } };
  const s = stubGet(async () => json({ event_id: 5, pipeline: X.img, subject: X.script, display_name: X.img, ticker: X.script, period_label: X.img, state: X.script,
    release_at: X.script, call_at: X.img, latest: { summary_id: 1, version: 1, stage: X.img, card, submitted_at: X.script, marked_wrong: true },
    versions: [{ summary_id: 1, version: X.img, stage: X.script, submitted_at: X.js, words: X.img, counts: { figures_total: X.script }, flags: [X.img, { class: X.script }],
      withheld: [{ bullet: X.img, unit_text: X.script, reasons: [X.img] }], marked_wrong: true }],
    facts: [{ bullet: 1, id: X.script, item: X.img, figure_text: X.amp, quote: X.script, src: X.img, verdict: X.script, accepted: true, text_url: X.js, fetched_at: X.img }],
    detail: [X.script], texts: [{ kind: X.script, trust: X.img, source: X.script, url: X.js, fetched_at: X.img, chars: X.img, truncated: X.img, sha256: X.script }],
    fires: [{ stage: X.img, gen: X.script, attempt: X.img, reason: X.script, at: X.img, outcome: X.script }],
    actions: [{ action: X.script, via: X.img, at: X.script, url: X.js, kind: X.img, value: X.script, note: X.img }], timing: { release_at: X.script } }));
  for (const mode of ["detect", "summarize"]) {
    const r = await render(DB, mode, "/p/earnings?e=5", { deps: { earnings: { get: s.get } } });
    assert.equal(r.status, 200);
    inert(r.text, `stub ${mode}`);
  }
  const sl = stubGet(async (qs) => (qs === "view=tile" ? json({ release_to_first_take_min: { p50: X.script } }) : json({ events: [{ event_id: X.js, pipeline: "aux",
    subject: X.script, display_name: X.img, ticker: X.script, state: X.img, release_at: X.script, expected_date: X.script, latest: { stage: "full", card, marked_wrong: true } }] })));
  inert((await render(DB, "summarize", "/p/earnings", { deps: { earnings: { get: sl.get } } })).text, "stub list");
  const code = readFileSync(new URL("portal-earnings.js", SRC), "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert.doesNotMatch(code, /(?<![\w.])raw\(/, "portal-earnings.js never calls raw(");
  assert.doesNotMatch(code, /innerHTML|\sstyle=|\son[a-z]+=/i);
});

// --- PE-8 ------------------------------------------------------------------------------------------------------
// The 60-character windows of a body that hold no part of a quote the facts or card lines carry.
function bodyWindows(body, quotes) {
  const covered = new Uint8Array(body.length);
  for (const q of quotes) for (let i = body.indexOf(q); i >= 0; i = body.indexOf(q, i + 1)) covered.fill(1, i, i + q.length);
  const out = [];
  for (let i = 0; i + 60 <= body.length; i++) if (!covered.subarray(i, i + 60).some((x) => x)) out.push(body.slice(i, i + 60));
  return out;
}

test("PE-8: no text body of a release or transcript reaches any page or answer; the hook statements name no text column", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB, ids } = seeded({ upcoming: true });
  const quotes = DB.db.prepare("SELECT verdicts_json, card_json FROM earnings_summaries").all().flatMap((r) => [
    ...JSON.parse(r.verdicts_json).map((v) => v.quote).filter(Boolean),
    ...JSON.parse(r.card_json).bullets.flatMap((b) => (b.lines || []).map((l) => (/"([^"]+)"/.exec(l) || [])[1]).filter(Boolean))]);
  const bodies = DB.db.prepare("SELECT body FROM earnings_texts").all().map((r) => r.body);
  assert.deepEqual(new Set(bodies), new Set([CARD_RELEASE, CARD_TRANSCRIPT, `${TS2_RELEASE} ${MARKER}`, CARD_AUX_RELEASE]));
  const windows = bodies.flatMap((b) => bodyWindows(b, quotes));
  assert.ok(windows.length > 100);
  const pages = [...pagesOf(ids), "/p/earnings", "/p/earnings?days=90", "/p/earnings?pipeline=aux",
    ...[ids.evFull, ids.evFirst, ids.evFlag, ids.evMissing, ids.evAux, ids.evPending, ids.evOld, ids.evNext].map((e) => `/p/earnings?e=${e}`)];
  for (const mode of ["detect", "summarize"]) {
    for (const path of pages) {
      const r = await render(DB, mode, path);
      const text = decode(r.text);
      assert.ok(!text.includes(MARKER), `${mode} ${path}: the marker sentence`);
      for (const w of windows) assert.ok(!text.includes(w), `${mode} ${path}: body text "${w}"`);
    }
    for (const body of [{ form: { action: "regenerate", event_id: String(ids.evFull) } }, { json: { action: "mark_wrong", event_id: ids.evFull, summary_id: ids.fullV2 } },
      { json: { action: "paste_url", event_id: ids.evFull, url: "https://example.com/syn" } }]) {
      const r = await render(DB, mode, "/p/api/earnings", { method: "POST", origin: ORIGIN, ...body });
      assert.ok(!decode(r.text).includes(MARKER));
      for (const w of windows) assert.ok(!decode(r.text).includes(w));
    }
  }
  for (const sql of [PE.BAND_SQL, PE.COMPANY_SQL, PE.ITEM_SQL]) {
    assert.doesNotMatch(sql, /earnings_texts|\bbody\b|submitted_json|facts_json|withheld_json|\bLIKE\b/i);
    assert.ok((sql.match(/\?\d/g) || []).length <= 3);
    assert.match(sql, /LIMIT \d+/);
  }
});

// --- PE-9 ------------------------------------------------------------------------------------------------------
test("PE-9: ROUTES gains exactly the two earnings entries; without credentials every mode gives the gate and no statement", async () => {
  assert.deepEqual(P.ROUTES.filter((r) => r.earnings), [{ method: "GET", path: "/p/earnings", view: "earnings", earnings: "page" },
    { method: "POST", path: "/p/api/earnings", earnings: "action" }]);
  assert.equal(P.VIEWS.earnings, PE.earningsView);
  const KEY = await keyPair("kid-earn");
  for (const mode of ["session", "access"]) {
    await withCerts({ keys: [KEY.jwk] }, async () => {
      for (const EARNINGS of [undefined, "off", "detect", "summarize"]) {
        const base = mode === "session" ? sessionEnv(EARNINGS ? { EARNINGS } : {}) : accessEnv(EARNINGS ? { EARNINGS } : {});
        seedEarningsCards(base.DB);
        const spy = spyDb(base.DB);
        const env = { ...base, DB: spy };
        for (const [method, path] of [...EARN_PATHS, ["POST", "/p/api/earnings"], ["GET", "/p/earnings/"], ["GET", "/P/EARNINGS"]]) {
          for (const extra of method === "POST" ? [{ origin: ORIGIN, json: { action: "regenerate", event_id: 1 } }, { form: { action: "regenerate", event_id: "1" } }] : [{}]) {
            const r = await pfetch(worker, env, path, { method, ...extra });
            const label = `${mode} ${EARNINGS} ${method} ${path}`;
            if (/^\/P/.test(path)) { assert.equal(r.status, 404, label); continue; }
            assert.ok([303, 403].includes(r.status), `${label}: ${r.status}`);
            if (r.status === 303) assert.equal(r.headers.get("location"), "/p/login", label);
            assert.doesNotMatch(r.text, /earn-|Testco|TST/, label);
          }
        }
        assert.deepEqual(spy.seen, [], `${mode} ${EARNINGS}: no statement`);
      }
    });
  }
});

// --- PE-10 -----------------------------------------------------------------------------------------------------
const importsOf = (f) => [...readFileSync(new URL(f, SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)].map((m) => m[1]);
test("PE-10: portal-earnings.js is read-only and imports the formatter, the switch, et, html, the stub and how the newer look draws a card only; the views gain one import each", () => {
  assert.deepEqual(importsOf("portal-earnings.js").sort(), ["earnings-format.js", "earnings-mode.js", "et.js", "portal-html.js", "portal-look-earnings.js", "portal-stub.js"]);
  const code = readFileSync(new URL("portal-earnings.js", SRC), "utf8");
  assert.doesNotMatch(code, /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/, "no write verb");
  assert.doesNotMatch(code, /\bfetch\(|\benv\.NEWS\b|\.run\(|\.batch\(/);
  for (const f of ["portal-feed.js", "portal-today.js", "portal-company.js", "portal-item.js"]) {
    assert.equal(importsOf(f).filter((x) => x === "portal-earnings.js").length, 1, f);
    assert.ok(!importsOf(f).includes("earnings-mode.js"), `${f}: the hook checks the switch itself`);
  }
  assert.deepEqual(importsOf("portal-shell.js").sort(), ["lib.js", "portal-html.js", "portal-icons.generated.js"]);
  // Holdings wave 1: holdings.js, the display-time holding label (covered.json only).
  assert.deepEqual(importsOf("portal-html.js").sort(), ["et.js", "holdings.js", "lib.js", "mobile.js", "rubric.generated.js"]);
  const portalImports = importsOf("portal.js");
  assert.ok(portalImports.includes("portal-earnings.js") && portalImports.includes("earnings-mode.js"));
  for (const f of ["earnings-api.js", "earnings-actions.js", "earnings-store.js", "earnings-verify.js", "earnings-net.js"]) assert.ok(!portalImports.includes(f), f);
  // The walk from portal-earnings.js reaches no excerpt, fetch or network module.
  const seen = new Set();
  const go = (f) => { if (!seen.has(f)) { seen.add(f); for (const m of importsOf(f)) go(m); } };
  go("portal-earnings.js");
  for (const f of ["excerpt.js", "earnings-net.js", "earnings-api.js", "index.js", "discord.js", "tuning.js", "auxiliary.js"]) assert.ok(!seen.has(f), f);
  for (const f of seen) if (f !== "mobile.js") assert.doesNotMatch(readFileSync(new URL(f, SRC), "utf8"), /\bfetch\(/, f);
});

// --- PE-11 -----------------------------------------------------------------------------------------------------
test("PE-11: the Earnings link is last under More (after Recommendations), only while EARNINGS is not off, and current on /p/earnings", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { DB } = seeded();
  const labels = (html) => [...html.matchAll(/>([^<]+)<\/a>/g)].map((m) => m[1]);
  const side = (t) => /<nav class="side"[^>]*>(.*?)<\/nav>/s.exec(t)[1];
  const more = (t) => /<nav class="tabs"[^>]*>(.*?)<\/nav>/s.exec(t)[1].split("<details")[1];
  const off = await render(DB, undefined, "/p/competitors");
  assert.deepEqual(labels(side(off.text)), SHELL.NAV.map(([, l]) => l), "10 entries with EARNINGS unset");
  for (const [recsOn, tail] of [[false, ["Earnings"]], [true, ["Recommendations", "Earnings"]]]) {
    const r = await render(DB, "detect", "/p/competitors", { deps: { recsOn, recDecide: () => null } });
    assert.deepEqual(labels(side(r.text)), [...SHELL.NAV.map(([, l]) => l), ...tail]);
    assert.deepEqual(labels(more(r.text)).slice(-tail.length), tail);
  }
  const page = await render(DB, "summarize", "/p/earnings");
  assert.ok(side(page.text).endsWith(LINK_CUR) && more(page.text).includes(LINK_CUR));
  assert.match(more(page.text), /^><summary aria-current="page">More<\/summary>/);
  assert.match(page.text, /<title>Earnings · Zenith<\/title>/);
});

// --- PE-12 -----------------------------------------------------------------------------------------------------
test("PE-12: Next up rows of an earnings event open its event page; other rows and EARNINGS off are as before", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const today = "2026-12-03";
  const er = (over) => ({ id: 41, subject: "TST", pipeline: "coverage", state: "expected", period_label: "Q4 FY26", expected_date: "2026-12-10", call_at: null, ...over });
  const ev = N.earningsEvents([er(), er({ id: "41" }), er({ id: 0, subject: "TS2" }), er({ id: -3, subject: "TS3" }), er({ id: 2.5, subject: "TS4" })], { today, tickers: TICKERS });
  assert.deepEqual(ev.map((e) => [e.key, e.href, e.eid ?? null]), [["TST", "/p/earnings?e=41", 41], ["TST", null, null], ["TS2", null, null], ["TS3", null, null], ["TS4", null, null]]);
  // A confirmed notice whose expected earnings twin is dropped carries the event; a merged group links it; others untouched.
  const notice = { date: "2026-12-10", approx: null, ticker: "TST", key: "TST", name: "TST", type: "Earnings", title: "Testco to Report Fourth Quarter Results", time: null,
    confirmed: true, part: null, pk: "", href: "/p/item?kind=coverage&id=9" };
  const other = { ...notice, key: "TS2", ticker: "TS2", name: "TS2", type: "Conference", title: "Testco Two at a synthetic conference", href: "/p/item?kind=coverage&id=10" };
  const [expected] = N.earningsEvents([er()], { today, tickers: TICKERS });
  const out = N.dedupe([notice, other, expected]);
  assert.equal(out.length, 2);
  assert.equal(out.find((e) => e.key === "TST").href, "/p/earnings?e=41", "the notice row opens the event");
  assert.deepEqual(out.find((e) => e.key === "TS2"), other, "a group without an earnings event is unchanged");
  const released = N.earningsEvents([er({ id: 42, state: "released", call_at: "2026-12-10T21:30:00.000Z" })], { today, tickers: TICKERS })[0];
  const merged = N.dedupe([notice, released]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].href, "/p/earnings?e=42", "a merged notice + earnings group opens the event");
  assert.deepEqual(N.dedupe([notice, other]), N.dedupe([notice, other]).map((e) => ({ ...e })), "no eid: as before");
  assert.ok(N.dedupe([notice, other]).every((e) => !("eid" in e)));
  // Through loadNextUp and the rendered rail, with the notice graded and the expected event seeded.
  const { DB, ids } = seeded({ upcoming: true });
  const det = await N.loadNextUp({ env: envOf(DB, "detect"), now: NOW, tickers: TICKERS }, "coverage");
  const tst = det.events.find((e) => e.key === "TST" && e.type === "Earnings");
  assert.equal(tst.href, `/p/earnings?e=${ids.evNext}`, "the graded notice row opens the expected event");
  assert.match(tst.title, /Testco to Report Fourth Quarter Fiscal 2026 Results/);
  assert.equal(det.events.filter((e) => e.key === "TST" && e.type === "Earnings").length, 1, "one row, the twin dropped");
  const rail = String(N.nextUpRail(det, { now: NOW }));
  assert.match(rail, new RegExp(`<a class="nu-row hot" href="/p/earnings\\?e=${ids.evNext}" role="listitem" data-n="\\d+">`));
  const aux = await N.loadNextUp({ env: envOf(DB, "detect"), now: NOW, tickers: TICKERS }, "aux");
  assert.ok(aux.events.some((e) => e.href === `/p/earnings?e=${ids.evAuxNext}`));
  // EARNINGS off: the earnings rows change nothing.
  const bare = seeded({ upcoming: true });
  bare.DB.db.exec("DELETE FROM earnings_events");
  for (const kind of ["coverage", "aux"]) {
    const a = await N.loadNextUp({ env: envOf(DB, undefined), now: NOW, tickers: TICKERS }, kind);
    const b = await N.loadNextUp({ env: envOf(bare.DB, undefined), now: NOW, tickers: TICKERS }, kind);
    assert.deepEqual(a, b, kind);
    assert.ok(a.events.every((e) => !("eid" in e) && !/\/p\/earnings/.test(e.href || "")), kind);
  }
});

// --- PE-13 -----------------------------------------------------------------------------------------------------
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("PE-13: the earnings style: every selector an earn- class, dark only, phone rules under 899 px, readable colours", () => {
  const css = SHELL.EARN_STYLE;
  const media = /@media \(max-width:899px\)\{([\s\S]*)\}\s*$/.exec(css);
  assert.ok(media, "phone rules in one block at the end");
  assert.match(media[1], /\.earn-row\{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory/);
  assert.match(media[1], /\.earn-row>\.earn-card\{flex:0 0 min\(86vw,420px\)/);
  const flat = css.replace(/@media [^{]*\{/g, "").replace(/\}\s*$/, "");
  const selectors = [...flat.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1].split(",")).map((s) => s.trim()).filter(Boolean);
  assert.ok(selectors.length > 40);
  for (const s of selectors) assert.match(s, /\.earn-[a-z]+/, s);
  assert.doesNotMatch(css, /prefers-color-scheme|@import|url\(|expression/);
  const STYLE = readFileSync(new URL("portal-shell.js", SRC), "utf8").split("export const EARN_STYLE")[0];
  assert.doesNotMatch(STYLE.split("const STYLE = `")[1], /\.earn/, "STYLE has no earn- class");
  for (const fg of ["#FFB0A8", "#FFD2CD", "#7FE0A6"]) {
    for (const bg of ["#0A1424", "#111D31", "#05080F"]) assert.ok(contrast(fg, bg) >= 4.5, `${fg} on ${bg}: ${contrast(fg, bg).toFixed(2)}`);
  }
  assert.match(css, /\.earn-f input,\.earn-f textarea\{[^}]*font-size:16px/, "16 px inputs (no zoom on a phone)");
  assert.match(css, /\.earn-f select\{width:100%;font-size:16px\}/, "16 px selects too (the shell's select is 15 px)");
  assert.match(STYLE, /\nselect\{[^}]*font-size:15px/, "the shell's own select rule is unchanged");
});
