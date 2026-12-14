// The portal's three tabs (owner, 2026-12-02): Coverage (/p/coverage), Auxiliary (/p/aux) and Search, with the
// Streamlit app's For You and Latest filters on Coverage and Auxiliary (portal-feed.js), the app's red accents,
// and news cards drawn without the grader's note hook (the third point).
//  FD-1  For You (fixed at Balanced 60+, no Signal choice, ?signal= ignored; owner 2026-12-01) and Latest show
//        the very cards, in the very order, that GET /v1/feed and /v1/aux/feed answer the app for the same
//        query (zenith_feed.py feed_params, limit 40; Latest with fold=latest, one card per story: test/latest-dedupe.test.js).
//  FD-2  Paging as the app's Load more: 40, then +40 up to 200; anything malformed falls back to the defaults.
//  FD-3  The owner's labels place cards as in the app: High always in For You, Noise out, Medium raised to 70.
//  FD-4  No near-miss shelf ("Just below your line", removed by the owner 2026-12-02): no shelf text and no shelf
//        statement on either tab; its cards stay on Latest.
//  FD-5  No card draws the note hook; the stored grade keeps it.
//  FD-6  The three tabs lead the phone bar and the side nav; every earlier page stays reachable under More.
//  FD-7  Eclipse (owner, 2026-12-02): dark only; the red action accent is the app's (app/.streamlit/config.toml
//        primaryColor, app/feed.css --z-red and --z-red-text), with WCAG AA contrast on the dark ground.
//  FD-8  Hostile row text is escaped; a feed failure is a short message, never the error; no auth, no read.
// Synthetic rows only (example.com, syn_* sources). The feeds read the bundled covered.json: its first plain
// ticker is picked at run time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, pfetch, sessionEnv, sessionCookie, spyDb, APP, ORIGIN } from "./helpers/portal.js";
import { hookJsonImports } from "./helpers/worker-env.js";

// portal-html.js's holding label reads covered.json: direct imports of the portal modules need the hook.
hookJsonImports();

const { worker, imp } = await loadWorkerModule();
const F = await imp("portal-feed.js");
const { NAV, TABS } = await imp("portal-shell.js");

const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const HOUR = 3_600_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

let serial = 0;
function item(env, over = {}) {
  const n = ++serial;
  const it = { ticker: CT, source_key: "syn_a", published: ago(3 * HOUR), nm_first_seen: ago(HOUR + n * 1000), title: `Synthetic feed item ${n}`, headline: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
    .run(900_000 + n, it.source_key, it.ticker, `https://example.com/f/${n}`, it.title, it.published, it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
function grade(env, itemId, score, over = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const g = { why: "Synthetic why line.", note_hook: "Synthetic note hook line.", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, ?, ?, '["reason:material"]', 0.8, 1, ?)`).run(itemId, CT, score, band, g.why, g.note_hook, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, score, over = {}) {
  const n = ++serial;
  const it = { entity_name: "Synthco (synthetic parent; note)", title: `Synthetic aux item ${n}`, ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, 'syn_c', 'synthco', ?, 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(950_000 + n, it.entity_name, `https://example.com/fa/${n}`, it.title, ago(3 * HOUR), ago(HOUR + n * 1000), ago(HOUR + n * 1000)).lastInsertRowid);
  if (score !== undefined) {
    const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
    const gid = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
      VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'Synthetic aux why.', '[{"ticker":"${CT}","direction":"+"}]', '["reason:material"]', 0.8, 1, ?)`).run(id, score, band, ago(HOUR)).lastInsertRowid);
    env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  }
  return id;
}
function label(env, itemId, lbl) {
  const gid = env.DB.db.prepare("SELECT grade_id FROM items WHERE id = ?").get(itemId).grade_id;
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, ?, ?, ?, ?)").run(itemId, lbl, CT, gid, ago(60_000));
}

// A mixed coverage and aux fixture: pinned Lead, digests, borderlines, rejects, pending and skipped rows.
function seed(env) {
  const ids = {};
  ids.lead = item(env); grade(env, ids.lead, 93);
  ids.d85 = item(env); grade(env, ids.d85, 85);
  ids.d74 = item(env); grade(env, ids.d74, 74);
  ids.b65 = item(env); grade(env, ids.b65, 65);
  ids.b55 = item(env); grade(env, ids.b55, 55);
  ids.r20 = item(env); grade(env, ids.r20, 20);
  ids.pending = item(env);
  ids.skipped = item(env);
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?").run(ids.skipped);
  ids.a91 = aux(env, 91); ids.a72 = aux(env, 72); ids.a62 = aux(env, 62); ids.a45 = aux(env, 45); ids.aPending = aux(env);
  return ids;
}

async function open(env, path) {
  const cookie = await sessionCookie(env);
  return pfetch(worker, env, path, { cookie });
}
async function api(env, path) {
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${APP}` } }), env);
  assert.equal(r.status, 200, path);
  return r.json();
}
// The feed's cards, in page order.
const CARD_RE = /<article class="card( aux)?" id="[ai](\d+)"><div class="ic/g;
const cardIds = (text) => [...text.matchAll(CARD_RE)].map((m) => Number(m[2]));

test("FD-1: For You (Balanced 60+, any old ?signal= ignored) and Latest show the cards /v1/feed and /v1/aux/feed answer the app, in the same order", async () => {
  const env = sessionEnv();
  seed(env);
  const cases = [
    ["", "min_score=60&limit=40"], ["?signal=90", "min_score=60&limit=40"], ["?signal=70", "min_score=60&limit=40"],
    ["?signal=bogus", "min_score=60&limit=40"], ["?mode=latest", "order=newest&fold=latest&wide=split&limit=40"], ["?mode=latest&signal=90", "order=newest&fold=latest&wide=split&limit=40"],
  ];
  for (const [kind, page, route] of [["coverage", "/p/coverage", "/v1/feed"], ["aux", "/p/aux", "/v1/aux/feed"]]) {
    for (const [q, qs] of cases) {
      const r = await open(env, `${page}${q}`);
      assert.equal(r.status, 200, `${page}${q}`);
      const want = (await api(env, `${route}?${qs}`)).items.map((it) => it.item_id);
      assert.ok(want.length > 0, `${kind} ${qs} has cards`);
      assert.deepEqual(cardIds(r.text), want, `${page}${q} = ${route}?${qs}`);
    }
  }
  // The query the app sends (zenith_feed.py feed_params with Unlabeled only off).
  assert.equal(F.FOR_YOU_MIN, 60);
  assert.equal(F.feedQuery({ mode: "foryou", limit: 40 }), "min_score=60&limit=40");
  assert.equal(F.feedQuery({ mode: "foryou", signal: 90, limit: 40 }), "min_score=60&limit=40", "a stray signal is not read");
  assert.equal(F.feedQuery({ mode: "latest", limit: 80 }), "order=newest&fold=latest&wide=split&limit=80", "Latest asks for one card per story (dup-fold.js) and the wide net's split (wide-collapse.js)");
});

test("FD-1: For You on Coverage and Auxiliary asks the feed for min_score=60 whatever ?signal= says", async () => {
  const env = sessionEnv();
  seed(env);
  for (const [key, page] of [["coverage", "/p/coverage"], ["aux", "/p/aux"]]) {
    for (const q of ["", "?signal=60", "?signal=70", "?signal=80", "?signal=90", "?signal=x", "?mode=latest"]) {
      const sent = [];
      const feeds = { [key]: async (qs) => { sent.push(qs); return Response.json({ items: [] }); } };
      const r = await F[key === "aux" ? "auxView" : "coverageView"]({ auth: { ok: true }, env, url: new URL(`${ORIGIN}${page}${q}`), now: Date.now(), feeds });
      assert.deepEqual(sent, [q === "?mode=latest" ? "order=newest&fold=latest&wide=split&limit=40" : "min_score=60&limit=40"], `${page}${q}`);
      assert.match(String(r.head), /aria-label="Sort"/, `${page}${q}: the page drew its For You / Latest switch beside the title`);
      assert.doesNotMatch(String(r.body), /Cards graded \d+ and up|<span class="chip"><i><\/i>Balanced/, `${page}${q}: no For You caption (owner, 2026-12-02)`);
      assert.doesNotMatch(String(r.body), /aria-label="Signal"|Broad|Tight|Lead 90\+|Balanced 70/, `${page}${q}: no Signal choice`);
    }
  }
});

test("FD-1: the default is For You at Balanced 60+, Latest includes pending rows and leaves skipped ones out", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  const fy = await open(env, "/p/coverage");
  assert.deepEqual(cardIds(fy.text), [ids.lead, ids.d74, ids.d85, ids.b65].sort((a, b) => (a === ids.lead ? -1 : b === ids.lead ? 1 : b - a)), "the Lead pinned first, then newest");
  assert.match(fy.text, /<nav class="modes" aria-label="Sort"><a href="\/p\/coverage" aria-current="page">For You<\/a><a href="\/p\/coverage\?mode=latest">Latest<\/a><\/nav>/);
  assert.doesNotMatch(fy.text, /Cards graded 60 and up|recent Leads first\./, "For You draws no caption line (owner, 2026-12-02)");
  for (const page of ["/p/coverage", "/p/aux", "/p/coverage?signal=90", "/p/aux?signal=80"]) {
    const t = (await open(env, page)).text;
    assert.doesNotMatch(t, /aria-label="Signal"/, `${page}: no Signal selector`);
    assert.doesNotMatch(t, /Broad 60|Balanced 70|Tight 80|Lead 90\+/, `${page}: no old preset names`);
    assert.doesNotMatch(t, /signal=/, `${page}: no link carries a signal`);
  }
  const latest = await open(env, "/p/coverage?mode=latest");
  const got = cardIds(latest.text);
  assert.ok(got.includes(ids.pending) && got.includes(ids.r20) && !got.includes(ids.skipped));
  assert.deepEqual(got, [...got].sort((a, b) => b - a), "newest first");
  assert.match(latest.text, /<a href="\/p\/coverage\?mode=latest" aria-current="page">Latest<\/a>/);
  assert.doesNotMatch(latest.text, /aria-label="Signal"|Balanced 60\+/, "Latest names no line");
  const ax = await open(env, "/p/aux?mode=latest");
  assert.ok(cardIds(ax.text).includes(ids.aPending));
  assert.match(ax.text, /<div class="name"><b>Synthco<\/b><span class="tk">Private<\/span><\/div>/, "the aux name without its peer-note tags, its status a chip");
});

test("FD-2: paging is the app's Load more: 40 cards, then 40 more per step, up to 200", async () => {
  const env = sessionEnv();
  for (let i = 0; i < 45; i++) grade(env, item(env), 75);
  const first = await open(env, "/p/coverage");
  assert.equal(cardIds(first.text).length, 40);
  assert.match(first.text, /<a class="loadmore" href="\/p\/coverage\?limit=80">Load more<\/a>/);
  const more = await open(env, "/p/coverage?limit=80");
  assert.equal(cardIds(more.text).length, 45);
  assert.doesNotMatch(more.text, /Load more/);
  const want = (await api(env, "/v1/feed?min_score=60&limit=80")).items.map((it) => it.item_id);
  assert.deepEqual(cardIds(more.text), want);
  for (const q of ["?limit=41", "?limit=240", "?limit=-40", "?limit=x", "?signal=75", "?signal=90", "?signal=", "?mode=bogus"]) {
    const s = F.parseFeedState(new URL(`${ORIGIN}/p/coverage${q}`));
    assert.deepEqual(s, { mode: "foryou", limit: 40 }, q);
  }
  assert.deepEqual(F.parseFeedState(new URL(`${ORIGIN}/p/aux?mode=latest&limit=200&signal=90`)), { mode: "latest", limit: 200 });
  const lat = await open(env, "/p/coverage?mode=latest");
  assert.match(lat.text, /href="\/p\/coverage\?mode=latest&amp;limit=80">Load more/);
  // An old bookmarked ?signal= link still loads, and no link it draws carries the signal on.
  const fy90 = await open(env, "/p/coverage?signal=90");
  assert.equal(fy90.status, 200);
  assert.deepEqual(cardIds(fy90.text), cardIds(first.text), "For You ignores ?signal=");
  assert.match(fy90.text, /<a href="\/p\/coverage\?mode=latest">Latest<\/a>/);
  assert.match(fy90.text, /<a class="loadmore" href="\/p\/coverage\?limit=80">Load more<\/a>/);
  const lat90 = await open(env, "/p/coverage?mode=latest&signal=90");
  assert.match(lat90.text, /<a href="\/p\/coverage">For You<\/a>/);
  assert.deepEqual(cardIds(lat90.text), cardIds(lat.text), "Latest ignores ?signal=");
});

test("FD-3: the owner's labels place cards as in the app: High in, Noise out, Medium raised to the 70 line", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  label(env, ids.b55, "high");
  label(env, ids.d85, "noise");
  // A Medium under For You's 60 line (a 65 is in For You already).
  const m45 = item(env); grade(env, m45, 45);
  label(env, m45, "medium");
  const fy = cardIds((await open(env, "/p/coverage")).text);
  assert.ok(fy.includes(ids.b55), "High is in For You whatever the score");
  assert.ok(!fy.includes(ids.d85), "Noise is out of For You");
  const feed = await api(env, "/v1/feed?min_score=60&limit=40");
  assert.deepEqual(fy, feed.items.map((it) => it.item_id), "the same placement as the app's feed");
  assert.equal(fy.includes(m45), feed.raise_on === true, "Medium raises the card only while the feed answers raise_on");
  const text = (await open(env, "/p/coverage")).text;
  const b55 = new RegExp(`id="i${ids.b55}">[\\s\\S]*?</article>`).exec(text)[0];
  assert.match(b55, /<span class="badge">Your pick<\/span>|<span class="badge">Raised by you<\/span>/, "the app's badge for a card only the owner's label put in");
});

test("FD-4: no near-miss shelf (owner, 2026-12-02): no \"below your line\" text and no shelf statement on Coverage or Auxiliary; those cards stay on Latest", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  assert.equal(F.NEAR_MAX, undefined);
  assert.equal(F.NEAR_LIMIT, undefined);
  const SHELF = /below your line|Just below|class="near"/i;
  for (const near of [undefined, "off", "on"]) {
    for (const path of ["/p/coverage", "/p/coverage?mode=latest", "/p/coverage?signal=70", "/p/aux", "/p/aux?mode=latest"]) {
      const db = spyDb(env.DB);
      const r = await open({ ...env, DB: db, ...(near === undefined ? {} : { NEAR_MISS: near }) }, path);
      assert.equal(r.status, 200, path);
      assert.doesNotMatch(r.text, SHELF, `${path} NEAR_MISS=${near}`);
      assert.ok(!db.seen.some((q) => /g\.score BETWEEN 40 AND/.test(q)), `${path}: no near-miss statement`);
    }
  }
  // The 40-59 cards the shelf listed: For You leaves them out (under its 60 line), Latest shows them.
  const fy = cardIds((await open(env, "/p/coverage")).text);
  assert.ok(!fy.includes(ids.b55), "the 55 is under For You's line");
  assert.ok(fy.includes(ids.b65));
  assert.ok(cardIds((await open(env, "/p/coverage?mode=latest")).text).includes(ids.b55), "the 55 is on Latest");
  assert.ok(cardIds((await open(env, "/p/aux?mode=latest")).text).includes(ids.a45), "the aux 45 is on Latest");
  assert.ok(cardIds((await open(env, "/p/aux")).text).includes(ids.a62));
});

test("FD-5: no portal card draws the note hook (the third point); the stored grade keeps it", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  for (const path of ["/p/coverage", "/p/coverage?mode=latest", "/p/aux", "/p/today", "/p/today?range=7d", `/p/c/${CT}`,
    "/p/search?q=Synthetic", `/p/item?kind=coverage&id=${ids.d85}`]) {
    const r = await open(env, path);
    assert.ok(r.status === 200 || r.status === 404, path);
    // Every card, with an id (feed cards) or without (the item page's Grades section, gradeCard).
    const cards = [...r.text.matchAll(/<article class="card[^"]*"(?: id="[ai]\d+")?>[\s\S]*?<\/article>/g)].map((m) => m[0]);
    assert.doesNotMatch(r.text, /Synthetic note hook line\./, `${path}: anywhere on the page`);
    for (const c of cards) {
      assert.doesNotMatch(c, /class="hook"/, path);
      assert.doesNotMatch(c, /Synthetic note hook line\./, path);
    }
  }
  // The item record page: neither the top card nor any grade in its Grades section draws it.
  const rec = await open(env, `/p/item?kind=coverage&id=${ids.d85}`);
  assert.equal(rec.status, 200);
  assert.match(rec.text, /<h2>Grades/);
  assert.doesNotMatch(rec.text, /class="hook"|Synthetic note hook line\./, "item page");
  const cov = await open(env, "/p/coverage");
  assert.match(cov.text, /<p class="why">Synthetic why line\.<\/p>/, "the overview stays");
  assert.match(cov.text, /<h3 class="hl"><a href="https:\/\/example\.com\/f\/\d+" target="_blank" rel="noopener noreferrer">Synthetic feed item \d+<\/a><\/h3>/, "the headline stays");
  assert.equal(env.DB.db.prepare("SELECT note_hook FROM grades WHERE item_id = ?").get(ids.d85).note_hook, "Synthetic note hook line.");
  // itemCard itself: a note_hook in the row is never drawn, for either kind.
  const { itemCard } = await imp("portal-html.js");
  for (const kind of ["coverage", "aux"]) {
    const out = String(itemCard({ id: 1, ticker: "TST", title: "t", why: "w", note_hook: "HOOK-TEXT", score: 80, band: "digest" }, { kind }));
    assert.doesNotMatch(out, /HOOK-TEXT|class="hook"/, kind);
  }
});

test("FD-6: three tabs lead the phone bar and the side nav; every earlier page stays reachable under More", async () => {
  assert.deepEqual(TABS, ["coverage", "aux", "search"]);
  assert.deepEqual(NAV.slice(0, 3).map(([, l, h]) => [l, h]), [["Coverage", "/p/coverage"], ["Auxiliary", "/p/aux"], ["Search", "/p/search"]]);
  const env = sessionEnv();
  seed(env);
  for (const [path, active] of [["/p/coverage", "Coverage"], ["/p/aux", "Auxiliary"], ["/p/search", "Search"]]) {
    const r = await open(env, path);
    const phone = /<nav class="tabs"[^>]*>(.*?)<\/nav>/s.exec(r.text)[1];
    const [lead, rest] = phone.split("<details");
    assert.deepEqual([...lead.matchAll(/<a href="([^"]+)"( aria-current="page")?>(?:<svg[\s\S]*?<\/svg>)?([^<]+)<\/a>/g)].map((m) => [m[3], Boolean(m[2])]),
      [["Coverage", active === "Coverage"], ["Auxiliary", active === "Auxiliary"], ["Search", active === "Search"]], path);
    assert.match(rest, /^><summary>More<\/summary>/, `${path}: More closed on a tab`);
    for (const p of ["/p/today", "/p/c", "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive"]) assert.ok(rest.includes(`href="${p}"`), `${path}: More holds ${p}`);
    assert.match(r.text, /<a class="brand" href="\/p\/coverage"><span class="mark" aria-hidden="true"><\/span><b>Zenith<\/b><\/a>/);
  }
  // Every earlier page still answers.
  for (const p of ["/p/today", "/p/c", `/p/c/${CT}`, "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive", "/p/pair"]) {
    assert.equal((await open(env, p)).status, 200, p);
  }
  const recs = await pfetch(worker, { ...env, RECS: "on" }, "/p/coverage", { cookie: await sessionCookie(env) });
  assert.match(recs.text, /<div class="more">[\s\S]*<a href="\/p\/recs">Recommendations<\/a><\/div>/, "Recommendations under More when on");
  const root = await open(env, "/p");
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "/p/coverage");
  // An old home-screen shortcut (start_url /p/today?src=home) opens Coverage; Today itself still opens.
  const home = await open(env, "/p/today?src=home");
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("location"), "/p/coverage?src=home");
  const today = await open(env, "/p/today");
  assert.equal(today.status, 200);
  const other = await open(env, "/p/today?src=home&x=1");
  assert.equal(other.status, 200, "only the exact launch URL");
});

// WCAG relative luminance and contrast.
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("FD-7: Eclipse is dark only; the red action accent is the app's, with AA contrast on the dark ground", async () => {
  const toml = readFileSync(new URL("../app/.streamlit/config.toml", import.meta.url), "utf8");
  const css = readFileSync(new URL("../app/feed.css", import.meta.url), "utf8");
  const primary = /primaryColor\s*=\s*"(#[0-9A-Fa-f]{6})"/.exec(toml)[1];
  const red = /--z-red:\s*(#[0-9A-Fa-f]{6})/.exec(css)[1];
  const redText = /--z-red-text:\s*(#[0-9A-Fa-f]{6})/.exec(css)[1];
  assert.equal(primary, red);
  const env = sessionEnv();
  const text = (await open(env, "/p/coverage")).text;
  const style = /<style nonce="[^"]*">([\s\S]*?)<\/style>/.exec(text)[1];
  const root = /:root\{([^}]*)\}/.exec(style)[1];
  const vars = Object.fromEntries([...root.matchAll(/--([a-z0-9-]+):(#[0-9A-Fa-f]{6})(?=[;}]|$)/g)].map((m) => [m[1], m[2].toUpperCase()]));
  assert.match(root, /color-scheme:dark/, "dark look only");
  assert.doesNotMatch(style, /prefers-color-scheme/, "no light variant");
  assert.match(text, /<meta name="color-scheme" content="dark">/);
  assert.equal(vars["red-fill"], red.toUpperCase(), "the action fill is the app's red");
  assert.equal(vars.red, redText.toUpperCase(), "the red line and markers are the app's red text colour");
  assert.equal(vars.gold, "#E8C77B", "gold for Lead");
  assert.match(style, /\.modes a\[aria-current\]\{color:#fff;background:var\(--red-fill\)/, "For You / Latest: the active one in the app's red");
  assert.match(style, /\.go\{[^}]*background:var\(--red-fill\);color:#fff/, "Grade N: white on red");
  for (const fg of [vars.text, vars.text2, vars.text3]) assert.ok(contrast(fg, vars.bg0) >= 4.5 && contrast(fg, vars.bg1) >= 4.5, `text ${fg} on the ground`);
  assert.ok(contrast("#FFFFFF", vars["red-fill"]) >= 4.5, "white on the red action");
  assert.ok(contrast(vars.gold, vars.bg1) >= 4.5, "gold on the ground");
  assert.ok(contrast("#A9C8FF", vars.bg1) >= 4.5, "links on the ground");
  for (const t of ["#1F4F8F", "#6B2E7A", "#8A3B1E", "#1E6B5C", "#5A4A9E", "#9A2F45", "#2F5E8A", "#6A5212", "#3B6B1F", "#4A4F63"]) {
    assert.ok(style.includes(`background:${t}`), `monogram tint ${t}`);
    assert.ok(contrast("#FFFFFF", t) >= 4.5, `white monogram on ${t}`);
  }
});

test("FD-8: hostile row text is escaped; a feed failure is a short message; without auth no statement runs", async () => {
  const env = sessionEnv();
  const id = item(env, { title: `<img src=x onerror=alert(1)>"'&`, source_key: 'syn"<b>' });
  grade(env, id, 80, { why: "</style><script>alert(1)</script>" });
  env.DB.db.prepare("UPDATE items SET headline = ?, headline_tag = ? WHERE id = ?").run("<svg onload=x>", "<i>tag</i>", id);
  const r = await open(env, "/p/coverage");
  const card = new RegExp(`id="i${id}">[\\s\\S]*?</article>`).exec(r.text)[0];
  assert.doesNotMatch(card, /<img|<script|<svg onload|<i>|syn"<b>/i);
  assert.doesNotMatch(card, /syn&quot;&lt;b&gt;|syn_|source_key/, "the raw source key is never shown: the source is named in plain words");
  assert.match(card, /<h3 class="hl"><a [^>]*>&lt;svg onload=x&gt;<\/a><\/h3>/, "the grader's headline as text");
  assert.match(card, /<span class="tag">&lt;i&gt;tag&lt;\/i&gt;<\/span>/, "its tag beside it, as text");
  // A failing feed: the page answers 200 with the message, never the error.
  const portalMod = await imp("portal.js");
  const cookie = await sessionCookie(env);
  const req = new Request(`${ORIGIN}/p/aux`, { headers: { cookie } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: [CT], feeds: { aux: async () => { throw new Error("SECRET-ERROR"); } } });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.match(text, /Auxiliary feed unavailable\. Try again\./);
  assert.doesNotMatch(text, /SECRET-ERROR/);
  // No auth: 403 and no statement.
  const spy = spyDb(env.DB);
  for (const v of [F.coverageView, F.auxView]) {
    const out = await v({ auth: { ok: false }, env: { DB: spy }, url: new URL(`${ORIGIN}/p/coverage`), feeds: { coverage: () => assert.fail(), aux: () => assert.fail() } });
    assert.equal(out.status, 403);
  }
  assert.equal(spy.seen.length, 0);
  const anon = await pfetch(worker, sessionEnv(), "/p/coverage");
  assert.equal(anon.status, 303, "the gate sends a signed-out visitor to sign in");
});

test("FD: the app's link text and source tags", () => {
  assert.equal(F.linkText({ headline: "H  one", headline_tag: "Press release", title: "T" }), "H one - Press release");
  assert.equal(F.linkText({ headline: "H", title: "T" }), "H");
  assert.equal(F.linkText({ title: "Acme Robotics, Inc.: 8-K/A [Items 5.02] filed 2026-11-13" }), "Acme Robotics, Inc.: 8-K/A [Items 5.02] filed 2026-11-13 - 8-K/A");
  assert.equal(F.linkText({ title: "Series D filed with the state" }), "Series D filed with the state");
  assert.equal(F.sourceBadge("edgar_tst", null), "SEC");
  assert.equal(F.sourceBadge("tst_press", null), "Wire");
  assert.equal(F.sourceBadge("tst_ir", null), "Issuer");
  assert.equal(F.sourceBadge("x", "customer"), "Customer");
  assert.equal(F.sourceBadge("x", "unknown_role"), "Counterparty");
});

test("FD-RT: a Coverage card shows a covered peer's read-through chips", async () => {
  const { cardOf } = await import("../worker/src/portal-feed.js");
  const it = { item_id: 1, title: "Synthetic peer release", url: "https://example.test/a", score: 72, band: "high", ticker: "PLTR", grade_ticker: "PLTR",
    source_key: "pltr_releases", role: null, reads_through: [{ ticker: "RCAT", direction: "+" }] };
  const { extra } = cardOf(it, "coverage");
  assert.ok(extra.badges.some((b) => typeof b === "string" && b.startsWith("→ RCAT")), JSON.stringify(extra.badges));
  const plain = cardOf({ ...it, reads_through: undefined }, "coverage");
  assert.ok(!plain.extra.badges.some((b) => typeof b === "string" && b.startsWith("→")));
});
