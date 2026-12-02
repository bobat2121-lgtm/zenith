// The portal's three tabs (owner, 2026-12-02): Coverage (/p/coverage), Auxiliary (/p/aux) and Search, with the
// Streamlit app's For You and Latest filters on Coverage and Auxiliary (portal-feed.js), the app's red accents,
// and news cards drawn without the grader's note hook (the third point).
//  FD-1  For You (each Signal) and Latest show the very cards, in the very order, that GET /v1/feed and
//        /v1/aux/feed answer the app for the same query (zenith_feed.py feed_params, limit 40).
//  FD-2  Paging as the app's Load more: 40, then +40 up to 200; anything malformed falls back to the defaults.
//  FD-3  The owner's labels place cards as in the app: High always in For You, Noise out, Medium raised to 70.
//  FD-4  The near-miss shelf at 60+ and 70+ only, unlabelled cards 40 to just under the line.
//  FD-5  No card draws the note hook; the stored grade keeps it.
//  FD-6  The three tabs lead the phone bar and the side nav; every earlier page stays reachable under More.
//  FD-7  The red accents are the app's (app/.streamlit/config.toml primaryColor, app/feed.css --z-red and
//        --z-red-text), with WCAG AA contrast in light and dark mode.
//  FD-8  Hostile row text is escaped; a feed failure is a short message, never the error; no auth, no read.
// Synthetic rows only (example.com, syn_* sources). The feeds read the bundled covered.json: its first plain
// ticker is picked at run time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, pfetch, sessionEnv, sessionCookie, spyDb, APP, ORIGIN } from "./helpers/portal.js";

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
const NEAR = /<details class="near">[\s\S]*?<\/details>/;
// The feed's cards: every card outside the near-miss shelf, in page order.
const cardIds = (text) => [...text.replace(NEAR, "").matchAll(/<article class="card( aux)?" id="[ai](\d+)">/g)].map((m) => Number(m[2]));
const nearIds = (text) => { const m = NEAR.exec(text); return m ? [...m[0].matchAll(/<article class="card( aux)?" id="[ai](\d+)">/g)].map((x) => Number(x[2])) : null; };

test("FD-1: For You at each Signal and Latest show the cards /v1/feed and /v1/aux/feed answer the app, in the same order", async () => {
  const env = sessionEnv();
  seed(env);
  const cases = [
    ["", "min_score=70&limit=40"], ["?signal=60", "min_score=60&limit=40"], ["?signal=80", "min_score=80&limit=40"],
    ["?signal=90", "min_score=90&limit=40"], ["?mode=latest", "order=newest&limit=40"],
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
  assert.equal(F.feedQuery({ mode: "foryou", signal: 70, limit: 40 }), "min_score=70&limit=40");
  assert.equal(F.feedQuery({ mode: "latest", signal: 70, limit: 80 }), "order=newest&limit=80");
});

test("FD-1: the default is For You at Balanced 70+, Latest includes pending rows and leaves skipped ones out", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  const fy = await open(env, "/p/coverage");
  assert.deepEqual(cardIds(fy.text), [ids.lead, ids.d74, ids.d85].sort((a, b) => (a === ids.lead ? -1 : b === ids.lead ? 1 : b - a)), "the Lead pinned first, then newest");
  assert.match(fy.text, /<nav class="modes" aria-label="Sort"><a href="\/p\/coverage" aria-current="page">For You<\/a><a href="\/p\/coverage\?mode=latest">Latest<\/a><\/nav>/);
  assert.match(fy.text, /<a href="\/p\/coverage" aria-current="true">Balanced 70\+<\/a>/);
  const latest = await open(env, "/p/coverage?mode=latest");
  const got = cardIds(latest.text);
  assert.ok(got.includes(ids.pending) && got.includes(ids.r20) && !got.includes(ids.skipped));
  assert.deepEqual(got, [...got].sort((a, b) => b - a), "newest first");
  assert.match(latest.text, /<a href="\/p\/coverage\?mode=latest" aria-current="page">Latest<\/a>/);
  assert.doesNotMatch(latest.text, /aria-label="Signal"/, "the Signal is For You's only");
  const ax = await open(env, "/p/aux?mode=latest");
  assert.ok(cardIds(ax.text).includes(ids.aPending));
  assert.match(ax.text, /<span class="tk">Synthco<\/span>/, "the aux name without its peer-note tags");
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
  const want = (await api(env, "/v1/feed?min_score=70&limit=80")).items.map((it) => it.item_id);
  assert.deepEqual(cardIds(more.text), want);
  for (const q of ["?limit=41", "?limit=240", "?limit=-40", "?limit=x", "?signal=75", "?signal=", "?mode=bogus"]) {
    const s = F.parseFeedState(new URL(`${ORIGIN}/p/coverage${q}`));
    assert.deepEqual(s, { mode: "foryou", signal: 70, limit: 40 }, q);
  }
  assert.deepEqual(F.parseFeedState(new URL(`${ORIGIN}/p/aux?mode=latest&limit=200&signal=90`)), { mode: "latest", signal: 90, limit: 200 });
  const lat = await open(env, "/p/coverage?mode=latest");
  assert.match(lat.text, /href="\/p\/coverage\?mode=latest&amp;limit=80">Load more/);
  // The Signal survives a switch to Latest and back, as the app's per-page slider does ("{kind}-signal").
  const fy90 = await open(env, "/p/coverage?signal=90");
  assert.match(fy90.text, /<a href="\/p\/coverage\?mode=latest&amp;signal=90">Latest<\/a>/);
  const lat90 = await open(env, "/p/coverage?mode=latest&signal=90");
  assert.match(lat90.text, /<a href="\/p\/coverage\?signal=90">For You<\/a>/);
  assert.deepEqual(cardIds(lat90.text), cardIds(lat.text), "Latest ignores the Signal");
});

test("FD-3: the owner's labels place cards as in the app: High in, Noise out, Medium raised to the 70 line", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  label(env, ids.b55, "high");
  label(env, ids.d85, "noise");
  label(env, ids.b65, "medium");
  const fy = cardIds((await open(env, "/p/coverage")).text);
  assert.ok(fy.includes(ids.b55), "High is in For You whatever the score");
  assert.ok(!fy.includes(ids.d85), "Noise is out of For You");
  const feed = await api(env, "/v1/feed?min_score=70&limit=40");
  assert.deepEqual(fy, feed.items.map((it) => it.item_id), "the same placement as the app's feed");
  assert.equal(fy.includes(ids.b65), feed.raise_on === true, "Medium raises the card only while the feed answers raise_on");
  const text = (await open(env, "/p/coverage")).text;
  const b55 = new RegExp(`id="i${ids.b55}">[\\s\\S]*?</article>`).exec(text)[0];
  assert.match(b55, /<span class="badge">Your pick<\/span>|<span class="badge">Raised by you<\/span>/, "the app's badge for a card only the owner's label put in");
});

test("FD-4: the near-miss shelf sits above For You's cards at 60+ and 70+ only, unlabelled cards 40 to just under the line", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  const at70 = await open(env, "/p/coverage");
  assert.deepEqual(nearIds(at70.text)?.sort(), [ids.b55, ids.b65].sort());
  assert.match(at70.text, /<summary>Just below your line · 2<\/summary>/);
  assert.ok(at70.text.indexOf('class="near"') < at70.text.indexOf(`id="i${ids.lead}"`), "above the cards");
  const at60 = await open(env, "/p/coverage?signal=60");
  assert.deepEqual(nearIds(at60.text), [ids.b55], "ends just under the Signal");
  const at80 = await open(env, "/p/coverage?signal=80");
  assert.equal(nearIds(at80.text), null);
  assert.match(at80.text, /Just below your line is shown at Balanced 70\+ and Broad 60\+\. Cards graded 70 to 79 are in Latest\./);
  assert.equal(nearIds((await open(env, "/p/coverage?mode=latest")).text), null, "Latest has no shelf");
  assert.equal(nearIds((await open({ ...env, NEAR_MISS: "off" }, "/p/coverage")).text), null, "the switch off draws nothing");
  const ax = await open(env, "/p/aux");
  assert.deepEqual(nearIds(ax.text)?.sort(), [ids.a45, ids.a62].sort());
});

test("FD-5: no portal card draws the note hook (the third point); the stored grade keeps it", async () => {
  const env = sessionEnv();
  const ids = seed(env);
  for (const path of ["/p/coverage", "/p/coverage?mode=latest", "/p/coverage?signal=60", "/p/today", "/p/today?range=7d", `/p/c/${CT}`,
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
  assert.match(cov.text, /<h3><a href="https:\/\/example\.com\/f\/\d+" target="_blank" rel="noopener noreferrer">Synthetic feed item \d+<\/a><\/h3>/, "the headline stays");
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
    assert.deepEqual([...lead.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)].map((m) => [m[3], Boolean(m[2])]),
      [["Coverage", active === "Coverage"], ["Auxiliary", active === "Auxiliary"], ["Search", active === "Search"]], path);
    assert.match(rest, /^><summary>More<\/summary>/, `${path}: More closed on a tab`);
    for (const p of ["/p/today", "/p/c", "/p/competitors", "/p/industry", "/p/rare", "/p/brief", "/p/archive"]) assert.ok(rest.includes(`href="${p}"`), `${path}: More holds ${p}`);
    assert.match(r.text, /<a class="brand" href="\/p\/coverage">Zenith<\/a>/);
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
});

// WCAG relative luminance and contrast.
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("FD-7: the portal's red accents are the app's, in light and dark mode, with AA contrast", async () => {
  const toml = readFileSync(new URL("../app/.streamlit/config.toml", import.meta.url), "utf8");
  const css = readFileSync(new URL("../app/feed.css", import.meta.url), "utf8");
  const primary = /primaryColor\s*=\s*"(#[0-9A-Fa-f]{6})"/.exec(toml)[1];
  const red = /--z-red:\s*(#[0-9A-Fa-f]{6})/.exec(css)[1];
  const redText = /--z-red-text:\s*(#[0-9A-Fa-f]{6})/.exec(css)[1];
  assert.equal(primary, red);
  const env = sessionEnv();
  const text = (await open(env, "/p/coverage")).text;
  const style = /<style nonce="[^"]*">([\s\S]*?)<\/style>/.exec(text)[1];
  const light = /:root\{color-scheme:light dark;([^}]*)\}/.exec(style)[1];
  const dark = /@media \(prefers-color-scheme:dark\)\{:root\{([^}]*)\}\}/.exec(style)[1];
  const long = (h) => (h.length === 4 ? `#${[...h.slice(1)].map((c) => c + c).join("")}` : h);
  const vars = (s) => Object.fromEntries([...s.matchAll(/--([a-z]+):(#[0-9A-Fa-f]{6}|#[0-9A-Fa-f]{3})(?=[;}]|$)/g)].map((m) => [m[1], long(m[2])]));
  const L = vars(light), D = vars(dark);
  assert.equal(L.acc, red, "light: links and the active tab in the app's red");
  assert.equal(D.acc, redText, "dark: links and the active tab in the app's red text colour");
  assert.equal(L.red, red); assert.equal(D.red, red);
  assert.equal(L.on, red); assert.equal(D.on, redText);
  assert.match(style, /\.score\{background:var\(--red\);color:var\(--redfg\);/, "the score chip is the app's Lead badge: red with white text");
  assert.match(style, /\.modes a\[aria-current\]\{background:var\(--red\);border-color:var\(--red\);color:var\(--redfg\);/);
  // AA (4.5:1) for text: red links on the light page and card, red-text links on the dark ones, white on red.
  for (const bg of [L.bg, L.card]) assert.ok(contrast(L.acc, bg) >= 4.5, `light ${L.acc} on ${bg}: ${contrast(L.acc, bg).toFixed(2)}`);
  for (const bg of [D.bg, D.card]) assert.ok(contrast(D.acc, bg) >= 4.5, `dark ${D.acc} on ${bg}: ${contrast(D.acc, bg).toFixed(2)}`);
  assert.ok(contrast(L.redfg, L.red) >= 4.5 && contrast(D.redfg, D.red) >= 4.5, "white on the red chip");
  assert.doesNotMatch(style, /#1f4f99|#8fb3ff/i, "the old blue accent is gone");
});

test("FD-8: hostile row text is escaped; a feed failure is a short message; without auth no statement runs", async () => {
  const env = sessionEnv();
  const id = item(env, { title: `<img src=x onerror=alert(1)>"'&`, source_key: 'syn"<b>' });
  grade(env, id, 80, { why: "</style><script>alert(1)</script>" });
  env.DB.db.prepare("UPDATE items SET headline = ?, headline_tag = ? WHERE id = ?").run("<svg onload=x>", "<i>tag</i>", id);
  const r = await open(env, "/p/coverage");
  const card = new RegExp(`id="i${id}">[\\s\\S]*?</article>`).exec(r.text)[0];
  assert.doesNotMatch(card, /<img|<script|<svg|<i>|<b>/i);
  assert.match(card, /&lt;svg onload=x&gt; - &lt;i&gt;tag&lt;\/i&gt;/, "the app's link text: headline - tag");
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
