// Grade ledger (GL-B3): the archive page, /p/archive (worker/src/portal-archive.js).
// PA-1 the gate and the view counter, PA-2 following Older to the end shows every grade once,
// PA-3 tabs, band and status links and the form keep the other filters, PA-4 escaping and the page
// shell, PA-5 a bad filter, PA-6 the phone-width contract and the import boundary; plus the
// partial sentence, the ticker field read in capitals, and the item page's Archive link.
// Synthetic rows only (TST, TS2, TSTX, example.com, syn_*); the page is opened through portal.js
// with the universe ["TST", "TS2"], and through the Worker only where no ticker matters.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, pfetch, sessionEnv, accessEnv, sessionCookie, spyDb, ORIGIN, UA } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const { worker, imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");
const { BAD_FILTER, NO_WINDOW } = await imp("portal-archive.js");
const NOW = Date.parse("2026-06-02T15:00:00.000Z");
const BASE = Date.parse("2026-03-01T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const UNIVERSE = ["TST", "TS2"];

// --- Synthetic rows (this file's own helpers) ------------------------------------------------------
let nm = 140_000;
function item(env, o = {}) {
  const r = { ticker: "TST", source_key: "syn_src", title: "Synthetic archive title", url: undefined, seen: iso(BASE), state: "pending", admit: null,
    nm_rowid: ++nm, ...o };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, attempts, admit) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, 1, ?)`)
    .run(r.nm_rowid, r.source_key, r.ticker, r.url === undefined ? `https://example.com/syn/${r.nm_rowid}` : r.url, r.title, r.seen, r.seen, r.seen, r.state,
      r.admit).lastInsertRowid);
}
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
function grade(env, itemId, o = {}) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const g = { ticker: own, run: "syn_run_1", score: 74, why: "Synthetic why", at: iso(BASE), model: "syn-model", rubric: "r-syn", ...o };
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, event_type, why, confidence,
      read_source, flags, thesis_drivers, graded_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'contract', ?, 0.7, 1, '[]', '[]', ?)`)
    .run(itemId, g.ticker, g.run, g.rubric, g.model, g.score, g.band ?? bandOf(g.score), g.why, g.at).lastInsertRowid);
  if (g.ticker === own) {
    env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2) WHERE id = ?1").run(itemId, own);
  }
  return id;
}
function auxItem(env, o = {}) {
  const r = { source_key: "syn_aux_src", title: "Synthetic aux title", entity: "Synthwing", nm_rowid: ++nm, ...o };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, ?, 'synthwing', ?, 'private', ?, ?, ?, NULL, ?, ?, 'pending', 1, 0)`)
    .run(r.nm_rowid, r.source_key, r.entity, `https://example.com/syn/a/${r.nm_rowid}`, r.title, iso(BASE), iso(BASE), iso(BASE)).lastInsertRowid);
}
function auxGrade(env, itemId, o = {}) {
  const g = { run: "syn_aux_run_1", score: 66, entity: "Synthwing", at: iso(BASE), why: "Synthetic aux why", model: "syn-model", rubric: "a-syn", ...o };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
      confidence, read_source, dup_of, rubric_version, model, graded_at) VALUES (?, ?, ?, NULL, ?, ?, 'contract', ?, '[]', '[]', 0.6, 1, NULL, ?, ?, ?)`)
    .run(itemId, g.run, g.entity, g.score, g.band ?? bandOf(g.score), g.why, g.rubric, g.model, g.at).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}

async function open(env, path, { tickers = UNIVERSE } = {}) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers, muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const main = (text) => /<main>(.*)<\/main>/s.exec(text)?.[1] ?? "";
const reads = (spy) => spy.seen.filter((s) => /\b(items|aux_items|grades|aux_grades)\b/.test(s));
const unescape = (s) => s.replace(/&amp;/g, "&");
const hrefs = (m) => [...m.matchAll(/href="([^"]*)"/g)].map((x) => unescape(x[1]));
const gradeIds = (m) => [...m.matchAll(/<article class="card(?: aux)?" id="g(\d+)">/g)].map((x) => Number(x[1]));
// The link with this text, and whether it is marked current.
function linkFor(m, label) {
  const x = new RegExp(`<a href="([^"]*)"([^>]*)>${label}</a>`).exec(m);
  return x ? { href: unescape(x[1]), on: x[2].includes(' aria-current="true"') } : null;
}
const paramsOf = (href) => Object.fromEntries(new URL(href, ORIGIN).searchParams);

// --- PA-1 ----------------------------------------------------------------------------------------
test("PA-1: without a session 303 to the sign-in page and no read; Access mode 403; signed in 200 and the view counter says archive", async () => {
  const env = sessionEnv();
  grade(env, item(env));
  const spy = spyDb(env.DB);
  const r = await pfetch(worker, { ...env, DB: spy }, "/p/archive?band=digest");
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/p/login");
  assert.equal(r.headers.get("set-cookie"), null);
  assert.deepEqual(reads(spy), []);
  const a = await pfetch(worker, accessEnv(), "/p/archive");
  assert.equal(a.status, 403);
  assert.doesNotMatch(a.text, /Synthetic archive title/);
  const ok = await pfetch(worker, env, "/p/archive", { cookie: await sessionCookie(env) });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Synthetic archive title/);
  assert.match(ok.text, /<title>Archive/);
  const views = env.DB.db.prepare("SELECT view, n FROM portal_views").all().map((v) => ({ ...v }));
  assert.deepEqual(views, [{ view: "archive", n: 1 }]);
});

// --- PA-2 ----------------------------------------------------------------------------------------
test("PA-2: following Older from the first page to the end shows every grade once, newest first", async () => {
  const env = sessionEnv();
  const want = [];
  let it = null;
  for (let k = 0; k < 130; k++) {
    if (k % 3 === 0) it = item(env);
    want.push(grade(env, it, { run: `syn_run_${k}`, at: iso(BASE + Math.floor(k / 4) * 60_000) })); // regrades; fours share a time
  }
  const auxWant = [];
  for (let k = 0; k < 60; k++) auxWant.push(auxGrade(env, auxItem(env), { at: iso(BASE + k * 60_000) }));
  for (const [start, expect] of [["/p/archive", [...want].reverse()], ["/p/archive?pipeline=aux", [...auxWant].reverse()]]) {
    const seen = [];
    const items = new Set();
    let path = start, pages = 0;
    while (path) {
      const r = await open(env, path);
      assert.equal(r.status, 200, path);
      const m = main(r.text);
      seen.push(...gradeIds(m));
      for (const h of hrefs(m).filter((x) => x.startsWith("/p/item?"))) items.add(h);
      assert.ok(m.includes(NO_WINDOW));
      const older = linkFor(m, "Older →");
      path = older ? older.href : null;
      if (pages > 0) assert.ok(linkFor(m, "Newest"), "Newest after the first page");
      pages++;
    }
    assert.deepEqual(seen, expect, start);
    assert.ok(pages >= 2, start);
    const kind = start.includes("aux") ? "aux" : "coverage";
    const table = kind === "aux" ? "aux_items" : "items";
    const ids = env.DB.db.prepare(`SELECT id FROM ${table} ORDER BY id`).all().map((x) => `/p/item?kind=${kind}&id=${x.id}`);
    assert.deepEqual([...items].sort(), ids.sort(), `${start}: every item page is linked`);
  }
});

// --- PA-3 ----------------------------------------------------------------------------------------
test("PA-3: tabs, band links and status links keep the other filters and drop the cursor; the form keeps them; aria-current marks the active ones", async () => {
  const env = sessionEnv();
  for (let k = 0; k < 60; k++) grade(env, item(env), { at: iso(BASE + k * 60_000), score: 75 });
  const filters = { ticker: "TST", band: "digest", from: "2026-03-01", to: "2026-03-10", current: "1" };
  const first = main((await open(env, `/p/archive?${new URLSearchParams(filters)}`)).text);
  const older = linkFor(first, "Older →");
  assert.ok(older, "a cursor to follow");
  assert.equal(paramsOf(older.href).band, "digest");
  const m = main((await open(env, older.href)).text);
  const same = { ...filters };
  const check = (label, want, on) => {
    const l = linkFor(m, label);
    assert.ok(l, label);
    assert.deepEqual(paramsOf(l.href), want, label);
    assert.equal(l.on, on, `${label} aria-current`);
  };
  check("Coverage", same, true);
  check("Auxiliary", { pipeline: "aux", band: "digest", from: "2026-03-01", to: "2026-03-10", current: "1" }, false);
  check("All", { ticker: "TST", from: "2026-03-01", to: "2026-03-10", current: "1" }, false);
  check("Lead", { ...same, band: "lead" }, false);
  check("Digest", same, true);
  check("Duplicate", { ...same, band: "duplicate" }, false);
  assert.equal(linkFor(m, "Covered"), null, "no Covered band on Coverage");
  check("All grades", { ticker: "TST", band: "digest", from: "2026-03-01", to: "2026-03-10" }, false);
  check("Current only", same, true);
  check("Superseded only", { ...same, current: "0" }, false);
  check("Newest", same, false);
  const form = /<form method="get" action="\/p\/archive" class="dates">(.*?)<\/form>/s.exec(m)?.[1] ?? "";
  assert.ok(form.includes('<input type="hidden" name="band" value="digest">'));
  assert.ok(form.includes('<input type="hidden" name="current" value="1">'));
  assert.ok(!form.includes('name="pipeline"'), "coverage is the default");
  assert.ok(!form.includes('name="cursor"'), "the form starts again from the newest");
  assert.match(form, /<input type="text" name="ticker" value="TST" maxlength="10" autocapitalize="characters"/);
  assert.match(form, /<input type="date" name="from" value="2026-03-01">/);
  assert.match(form, /<input type="date" name="to" value="2026-03-10">/);
  assert.match(form, /<button type="submit">Show<\/button>/);
  // Auxiliary: a Covered band; the Coverage tab drops it; no ticker field; the pipeline is kept.
  const a = main((await open(env, "/p/archive?pipeline=aux&band=covered&limit=20")).text);
  assert.deepEqual(paramsOf(linkFor(a, "Coverage").href), { limit: "20" });
  assert.equal(linkFor(a, "Auxiliary").on, true);
  assert.equal(linkFor(a, "Covered").on, true);
  assert.doesNotMatch(a, /name="ticker"/);
  assert.ok(a.includes('<input type="hidden" name="pipeline" value="aux">'));
  assert.ok(a.includes('<input type="hidden" name="limit" value="20">'));
});

test("archive page: the partial sentence on a residual filter, and the ticker field read in capitals", async () => {
  const env = sessionEnv();
  // 450 items, three regraded: the newest 200 grades hold two superseded ones, the next 200 one.
  for (let k = 0; k < 450; k++) {
    const id = item(env);
    grade(env, id, { at: iso(BASE + k * 60_000) });
    if (k === 400 || k === 300 || k === 150) grade(env, id, { run: "syn_regrade", at: iso(BASE + k * 60_000 + 1) });
  }
  const m = main((await open(env, "/p/archive?current=0")).text);
  assert.match(m, /Searched the 200 newest grades; 2 match\./);
  const next = linkFor(m, "Older →");
  const m2 = main((await open(env, next.href)).text);
  assert.match(m2, /Searched the 200 grades before \w{3} \d+ \w{3} \d\d:\d\d ET; 1 matches\./);
  const lower = await open(env, "/p/archive?ticker=%20tst%20&band=digest");
  assert.equal(lower.status, 200);
  assert.match(main(lower.text), /<input type="text" name="ticker" value="TST"/);
  assert.equal((await pfetch(worker, env, "/v1/archive?ticker=tst", { headers: { authorization: `Bearer ${env.APP_TOKEN}` } })).status, 400, "the API stays strict");
});

// --- PA-4 ----------------------------------------------------------------------------------------
test("PA-4: hostile strings render as entities; a javascript: URL is not a link; one shell script and style, a nonce CSP, no handler or style attribute", async () => {
  const env = sessionEnv();
  const bad = ["<script>alert(1)</script>", "\"><img src=x onerror=alert(1)>", "javascript:alert(1)"];
  const id = item(env, { title: bad[0], source_key: bad[1], url: bad[2] });
  grade(env, id, { why: bad[1], model: bad[0], rubric: bad[1] });
  const a = auxItem(env, { title: bad[1], source_key: bad[0] });
  auxGrade(env, a, { entity: bad[0], why: bad[0], model: bad[1], rubric: bad[0] });
  for (const path of ["/p/archive", "/p/archive?pipeline=aux"]) {
    const r = await open(env, path);
    assert.equal(r.status, 200, path);
    const m = main(r.text);
    assert.doesNotMatch(m, /<script/, path);
    assert.doesNotMatch(m, /<img/, path);
    assert.doesNotMatch(m, /href="javascript:/i, path);
    assert.match(m, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, path);
    assert.match(m, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/, path);
    assert.equal((r.text.match(/<script\b/g) || []).length, 1, path);
    assert.equal((r.text.match(/<style\b/g) || []).length, 1, path);
    assert.match(r.headers.get("content-security-policy"), /'nonce-[^']+'/);
    assert.doesNotMatch(r.text, /<[^>]*\son[a-z]+\s*=/i, `${path}: no live event attribute`);
    assert.doesNotMatch(r.text, /<[^>]*\sstyle\s*=/i, `${path}: no style attribute`);
  }
  const cov = main((await open(env, "/p/archive")).text);
  assert.doesNotMatch(cov, />source<\/a>/, "a javascript: URL gets no source link");
  const aux = main((await open(env, "/p/archive?pipeline=aux")).text);
  assert.match(aux, /<a href="https:\/\/example\.com\/syn\/a\/\d+" target="_blank" rel="noopener noreferrer">source<\/a>/);
  assert.ok(aux.includes(`<a href="/p/item?kind=aux&amp;id=${a}">`));
  assert.doesNotMatch(aux, /<form class="lbl"/, "no label form on the archive");
});

// --- PA-5 ----------------------------------------------------------------------------------------
test("PA-5: a bad filter shows the controls and the fixed sentence, status 400, with no statement and no view count", async () => {
  const env = sessionEnv();
  grade(env, item(env));
  const spy = spyDb(env.DB);
  const env2 = { ...env, DB: spy };
  for (const q of ["band=nope", "pipeline=x", "current=2", "ticker=TST&pipeline=aux", "from=2026-13-01", "from=2026-03-05&to=2026-03-01", "limit=0", "cursor=x"]) {
    const r = await open(env2, `/p/archive?${q}`);
    assert.equal(r.status, 400, q);
    const m = main(r.text);
    assert.ok(m.includes(`<p class="meta" role="alert">${BAD_FILTER}</p>`), q);
    assert.match(m, /<form method="get" action="\/p\/archive" class="dates">/, q);
    assert.equal(gradeIds(m).length, 0, q);
  }
  assert.deepEqual(reads(spy), [], "no statement for a bad filter");
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM portal_views").get().n, 0, "a 400 is not counted");
  assert.equal(BAD_FILTER, "That filter is not valid.");
});

// --- PA-6 ----------------------------------------------------------------------------------------
const FORBIDDEN = ["delivery.js", "discord.js", "brief.js", "ingest.js", "excerpt.js", "tuning.js", "auxiliary.js", "index.js"];
const importsOf = (f) => [...readFileSync(new URL(f, SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)].map((m) => m[1]);
function walkImports(start) {
  const seen = new Set();
  const go = (f) => { if (!seen.has(f)) { seen.add(f); for (const m of importsOf(f)) go(m); } };
  go(start);
  return seen;
}
test("PA-6: phone-width contract (no table, every row an article.card, every link a /p/ path or an http(s) URL) and the import walk", async () => {
  const env = sessionEnv();
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)").run(iso(BASE));
  grade(env, item(env), { at: iso(BASE + 1000) });
  grade(env, item(env, { ticker: "TSTX" }), { at: iso(BASE + 2000) });
  grade(env, item(env, { source_key: "syn_muted", admit: "syn_admit" }), { at: iso(BASE + 3000) });
  const it = item(env);
  grade(env, it, { at: iso(BASE + 4000) });
  grade(env, it, { run: "syn_regrade", at: iso(BASE + 5000) });
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_reason' WHERE id = ?").run(it);
  auxGrade(env, auxItem(env));
  for (const path of ["/p/archive", "/p/archive?pipeline=aux", "/p/archive?current=0"]) {
    const m = main((await open(env, path)).text);
    assert.doesNotMatch(m, /<table/i, path);
    const articles = m.match(/<article\b[^>]*>/g) || [];
    assert.ok(articles.length > 0, path);
    for (const a of articles) assert.match(a, /^<article class="card(?: aux)?" id="g\d+">$/, path);
    for (const h of hrefs(m)) assert.ok(h.startsWith("/p/") || /^https?:\/\//.test(h), `${path}: ${h}`);
  }
  const m = main((await open(env, "/p/archive")).text);
  for (const b of ["superseded", "skipped: syn_reason", "held", "muted source", "no longer covered"]) assert.ok(m.includes(`<span class="badge">${b}</span>`), b);
  assert.deepEqual(importsOf("portal-archive.js").sort(), ["archive.js", "et.js", "grade-current.js", "portal-html.js", "portal-stub.js"]);
  assert.deepEqual(importsOf("archive.js").sort(), ["et.js", "grade-current.js", "lib.js"]);
  for (const start of ["portal-archive.js", "archive.js"]) {
    const set = walkImports(start);
    for (const f of FORBIDDEN) assert.ok(!set.has(f), `${start} reaches ${f}`);
    for (const f of set) {
      const code = readFileSync(new URL(f, SRC), "utf8");
      if (f !== "company.js") assert.doesNotMatch(code, /\benv\.NEWS\b/, f);
      if (f !== "mobile.js") assert.doesNotMatch(code, /\bfetch\(/, f);
    }
  }
  const portalImports = importsOf("portal.js");
  assert.ok(portalImports.includes("portal-archive.js"));
  assert.ok(!portalImports.includes("archive.js"), "portal.js reaches archive.js only through the view");
  assert.equal(typeof portalMod.VIEWS.archive, "function");
  assert.deepEqual(portalMod.ROUTES.find((r) => r.path === "/p/archive"), { method: "GET", path: "/p/archive", view: "archive" });
});

test("the item page links to the archive at its foot", async () => {
  const env = sessionEnv();
  const id = item(env);
  grade(env, id);
  const m = main((await open(env, `/p/item?kind=coverage&id=${id}`)).text);
  const link = '<p class="meta"><a href="/p/archive">Archive</a>: every grade, with no time window.</p>';
  assert.ok(m.includes(link));
  assert.ok(m.indexOf(link) > m.indexOf("State changes are not recorded yet"), "at the foot, after the record");
  assert.ok(m.trimEnd().replace(/<\/div>$/, "").trimEnd().endsWith(link), "the last line of the page column");
});
