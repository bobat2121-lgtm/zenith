// Grade ledger (GL-B2): the item page, /p/item (worker/src/portal-item.js).
// PI-1 the gate, PI-2 every grade and label with its badges and facts, PI-3 escaping, PI-4 the
// page shell and the view counter, PI-5 bad and unknown ids, PI-6 the label form and a dropped
// ticker, PI-7 the import boundary, PI-8 the hidden-card sentence and badges. Synthetic rows only
// (TST, TS2, TSTX, example.com, syn_*); the page is opened through portal.js with the universe
// ["TST", "TS2"], and through the Worker (its bundled list) only where no ticker is shown.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, pfetch, sessionEnv, accessEnv, sessionCookie, spyDb, ORIGIN, UA } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const { worker, imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");
const { safeReturn } = await imp("portal-html.js");
const { HIDDEN_LEAD, HIDDEN_LABEL } = await imp("portal-item.js");
const NOW = Date.parse("2026-06-02T15:00:00.000Z");
const at = (min) => new Date(NOW - min * 60_000).toISOString();
const UNIVERSE = ["TST", "TS2"];

// --- Synthetic rows (this file's own helpers) ------------------------------------------------------
let nm = 90_000;
function item(env, o = {}) {
  const r = { ticker: "TST", source_key: "syn_src", title: "Synthetic item title", url: null, published: at(900), seen: at(800), state: "pending",
    skip_reason: null, role: null, admit: null, released_at: null, excerpt: null, nm_rowid: ++nm, ...o };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, admit, released_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 1, ?, NULL, ?, ?, ?, ?)`)
    .run(r.nm_rowid, r.source_key, r.ticker, r.url ?? `https://example.com/syn/${r.nm_rowid}`, r.title, r.published, r.seen, r.seen, r.state, r.skip_reason,
      r.role, r.excerpt, r.excerpt ? "ok" : null, r.admit, r.released_at).lastInsertRowid);
}
const bandOf = (s) => (s == null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
function grade(env, itemId, o = {}) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const g = { ticker: own, run: "syn_run_1", score: 74, why: "Synthetic why", flags: '["reason:material"]', dup_of: null, at: at(100), rung: null,
    model: "syn-model", rubric: "r-syn", note_hook: null, ...o };
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, rung, event_type, why, note_hook,
      confidence, read_source, flags, thesis_drivers, dup_of, graded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'contract', ?, ?, 0.7, 1, ?, '[]', ?, ?)`)
    .run(itemId, g.ticker, g.run, g.rubric, g.model, g.score, g.band ?? bandOf(g.score), g.rung, g.why, g.note_hook, g.flags, g.dup_of, g.at).lastInsertRowid);
  if (g.ticker === own) {
    env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2) WHERE id = ?1").run(itemId, own);
  }
  return id;
}
function auxItem(env, o = {}) {
  const r = { source_key: "syn_aux_src", title: "Synthetic aux title", seen: at(800), nm_rowid: ++nm, ...o };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, ?, 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 1, 0)`)
    .run(r.nm_rowid, r.source_key, `https://example.com/syn/a/${r.nm_rowid}`, r.title, at(900), r.seen, r.seen).lastInsertRowid);
}
function auxGrade(env, itemId, o = {}) {
  const g = { run: "syn_aux_run_1", score: 66, band: undefined, ...o };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, event_type, why, reads_through, flags,
      confidence, read_source, dup_of, rubric_version, model, graded_at) VALUES (?, ?, 'Synthwing', NULL, ?, ?, 'contract', 'Synthetic aux why', '[]', '[]', 0.6, 1, NULL, 'a-syn', 'syn-model', ?)`)
    .run(itemId, g.run, g.score, g.band ?? bandOf(g.score), at(90)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const label = (env, itemId, lbl, ticker, gradeId, o = {}) => Number(env.DB.db.prepare(`INSERT INTO feedback (item_id, label, note, grade_id, ticker, reason, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`).run(itemId, lbl, o.note ?? "Synthetic label note", gradeId, ticker, o.reason ?? null, o.at ?? at(50)).lastInsertRowid);

async function open(env, path, { tickers = UNIVERSE } = {}) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers, muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const main = (text) => /<main>(.*)<\/main>/s.exec(text)?.[1] ?? "";
const reads = (spy) => spy.seen.filter((s) => /\b(items|aux_items|grades|aux_grades|feedback|aux_feedback|audit_log)\b/.test(s));

// --- PI-1 ----------------------------------------------------------------------------------------
test("PI-1: without a session 303 to the sign-in page with no cookie and no read; Access mode 403; with a session 200", async () => {
  const env = sessionEnv();
  const id = item(env);
  grade(env, id);
  const spy = spyDb(env.DB);
  const r = await pfetch(worker, { ...env, DB: spy }, `/p/item?kind=coverage&id=${id}`);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/p/login");
  assert.equal(r.headers.get("set-cookie"), null);
  assert.deepEqual(reads(spy), []);
  const acc = accessEnv();
  const a = await pfetch(worker, acc, `/p/item?kind=coverage&id=${id}`);
  assert.equal(a.status, 403);
  assert.doesNotMatch(a.text, /Synthetic item title/);
  const ok = await pfetch(worker, env, `/p/item?kind=coverage&id=${id}`, { cookie: await sessionCookie(env) });
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Synthetic item title/);
});

// --- PI-2 ----------------------------------------------------------------------------------------
test("PI-2: every grade and label with current / superseded / retracted badges, and each grade's time, rubric, model and run", async () => {
  const env = sessionEnv();
  const id = item(env);
  const g1 = grade(env, id, { run: "syn_r1", score: 61, at: at(300), rubric: "r-syn-one", model: "syn-model-a" });
  grade(env, id, { run: "syn_r1", ticker: "TS2", score: 55, at: at(300) });
  grade(env, id, { run: "syn_r1", ticker: "TSTX", score: 48, at: at(300) });
  const g4 = grade(env, id, { run: "syn_r2", score: 83, at: at(200), rubric: "r-syn-two", model: "syn-model-b" });
  const g5 = grade(env, id, { run: "syn_r2", ticker: "TS2", score: 66, at: at(200) });
  label(env, id, "medium", "TST", g1, { at: at(250), note: "Synthetic first label" });
  label(env, id, "too_low", "TST", g4, { at: at(150), reason: "missed_detail" });
  label(env, id, "noise", "TS2", g5, { at: at(120) });
  const r = await open(env, `/p/item?kind=coverage&id=${id}`);
  assert.equal(r.status, 200);
  const m = main(r.text);
  assert.match(m, /<h2>Grades \(5\)<\/h2>/);
  assert.match(m, /<h2>Labels \(3\)<\/h2>/);
  const grades = m.slice(m.indexOf("<h2>Grades"), m.indexOf("<h2>Labels"));
  const cards = grades.split("<article").slice(1);
  assert.equal(cards.length, 5);
  const statusOf = (c) => /<span class="badge">(current|superseded|retracted)<\/span>/.exec(c)?.[1];
  assert.deepEqual(cards.map(statusOf).sort(), ["current", "current", "retracted", "superseded", "superseded"]);
  assert.equal(cards.filter((c) => /<span class="badge">other ticker<\/span>/.test(c)).length, 3);
  for (const run of ["syn_r1", "syn_r2"]) assert.match(grades, new RegExp(`run ${run}`));
  for (const v of ["rubric r-syn-one", "rubric r-syn-two", "model syn-model-a", "model syn-model-b"]) assert.ok(grades.includes(v), v);
  assert.match(grades, /graded Tue 2 Jun 0[67]:00 ET/, "graded time in ET");
  assert.ok(grades.includes('<a class="tk" href="/p/c/TS2">TS2</a>'), "a universe ticker links to its Company page");
  assert.ok(grades.includes('<span class="tk">TSTX</span>'), "a ticker outside the universe is plain text");
  assert.equal((grades.match(/No input stamp recorded for this grade\./g) || []).length, 5);
  const labels = m.slice(m.indexOf("<h2>Labels"), m.indexOf("<h2>Record"));
  assert.match(labels, /noise · .* · on grade \d+ \(score 66\) · TS2/);
  assert.match(labels, /too low · reason missed_detail · .* · on grade \d+ \(score 83\) · TST/);
  assert.match(labels, /medium · .* · on grade \d+ \(score 61\) · TST<br>Synthetic first label/);
  assert.ok(labels.indexOf("noise") < labels.indexOf("too low") && labels.indexOf("too low") < labels.indexOf("medium"), "newest first");
  assert.match(m, /State changes are not recorded yet: this is the current state only\./);
  assert.ok(m.indexOf(`id="i${id}"`) < m.indexOf("<h2>Grades"), "the card comes first");
});

// --- PI-3 ----------------------------------------------------------------------------------------
test("PI-3: hostile strings render as entities; a javascript: URL is not a link; a non-numeric dup_of is text", async () => {
  const env = sessionEnv();
  const bad = ["<script>alert(1)</script>", "\"><img src=x onerror=alert(1)>", "javascript:alert(1)"];
  const id = item(env, { title: bad[0], source_key: bad[1], url: bad[2] });
  grade(env, id, { why: bad[1], flags: JSON.stringify([bad[0]]), rung: bad[0], model: bad[1], run: bad[0], score: null, band: "duplicate", dup_of: bad[1],
    note_hook: bad[0] });
  label(env, id, "high", "TST", null, { note: bad[0], reason: null });
  const r = await open(env, `/p/item?kind=coverage&id=${id}`);
  assert.equal(r.status, 200);
  const m = main(r.text);
  assert.doesNotMatch(m, /<script/);
  assert.doesNotMatch(m, /<img/);
  assert.doesNotMatch(m, /href="javascript:/i);
  assert.match(m, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(m, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(m, /duplicate of &quot;&gt;&lt;img/, "a non-numeric dup_of is plain text");
  assert.doesNotMatch(m, /duplicate of item <a/);
  const ok = item(env);
  grade(env, ok, { score: null, band: "duplicate", dup_of: String(id) });
  const r2 = main((await open(env, `/p/item?kind=coverage&id=${ok}`)).text);
  assert.ok(r2.includes(`duplicate of item <a href="/p/item?kind=coverage&amp;id=${id}">${id}</a>`), "a numeric dup_of links to that item");
  // The dropped-ticker card has its own URL guard: a javascript: URL is not a link and the title is text.
  const dropped = item(env, { ticker: "TSTX", title: bad[0], url: bad[2] });
  grade(env, dropped, { score: 81 });
  const md = main((await open(env, `/p/item?kind=coverage&id=${dropped}`)).text);
  assert.match(md, /<span class="badge">no longer covered<\/span>/);
  assert.doesNotMatch(md, /href="javascript:/i);
  assert.doesNotMatch(md, /<script/);
  assert.ok(md.includes("<h3>&lt;script&gt;alert(1)&lt;/script&gt;</h3>"), "the title is plain text");
});

// --- PI-4 ----------------------------------------------------------------------------------------
test("PI-4: one shell script and style, a nonce CSP, no inline handler or style attribute; the view counter says item", async () => {
  const env = sessionEnv();
  const id = item(env);
  grade(env, id);
  label(env, id, "high", "TST", null);
  const r = await open(env, `/p/item?kind=coverage&id=${id}`);
  assert.equal(r.status, 200);
  assert.equal((r.text.match(/<script\b/g) || []).length, 1);
  assert.equal((r.text.match(/<style\b/g) || []).length, 1);
  assert.match(r.headers.get("content-security-policy"), /'nonce-[^']+'/);
  assert.doesNotMatch(r.text, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(r.text, /\sstyle\s*=/i);
  assert.match(r.text, /<title>Item \d+/);
  const views = env.DB.db.prepare("SELECT view, n FROM portal_views").all().map((v) => ({ ...v }));
  assert.deepEqual(views, [{ view: "item", n: 1 }]);
});

// --- PI-5 ----------------------------------------------------------------------------------------
test("PI-5: a bad or unknown id is a 404 page with fixed text; a bad id makes no statement", async () => {
  const env = sessionEnv();
  const spy = spyDb(env.DB);
  const env2 = { ...env, DB: spy };
  for (const q of ["kind=x&id=1", "kind=coverage&id=abc", "kind=coverage", "id=1", "kind=coverage&id=-4", "kind=aux&id=1234567890123"]) {
    const r = await open(env2, `/p/item?${q}`);
    assert.equal(r.status, 404, q);
    assert.match(main(r.text), /<p class="empty">No such item\.<\/p>/, q);
  }
  assert.deepEqual(spy.seen, [], "no statement for a bad id");
  for (const q of ["kind=coverage&id=999999999", "kind=aux&id=999999999"]) {
    const r = await open(env, `/p/item?${q}`);
    assert.equal(r.status, 404, q);
    assert.match(main(r.text), /<p class="empty">No such item\.<\/p>/, q);
  }
  assert.equal(env.DB.db.prepare("SELECT COUNT(*) AS n FROM portal_views").get().n, 0, "a 404 is not counted");
});

// --- PI-6 ----------------------------------------------------------------------------------------
test("PI-6: the label form posts to /p/api/feedback and returns to the item page; a dropped ticker has no form and no Company link", async () => {
  const env = sessionEnv();
  const id = item(env);
  grade(env, id);
  const m = main((await open(env, `/p/item?kind=coverage&id=${id}`)).text);
  assert.match(m, /<form class="gp" method="post" action="\/p\/api\/feedback"/);
  assert.ok(m.includes(`<input type="hidden" name="return" value="/p/item?kind=coverage&amp;id=${id}">`));
  assert.equal(safeReturn(`/p/item?kind=coverage&id=${id}`), `/p/item?kind=coverage&id=${id}`, "the return path is accepted");
  const a = auxItem(env);
  auxGrade(env, a);
  const ma = main((await open(env, `/p/item?kind=aux&id=${a}`)).text);
  assert.match(ma, /<form class="gp" method="post" action="\/p\/api\/aux-feedback"/);
  assert.ok(ma.includes(`<input type="hidden" name="return" value="/p/item?kind=aux&amp;id=${a}">`));
  const dropped = item(env, { ticker: "TSTX" });
  grade(env, dropped, { score: 81 });
  const md = main((await open(env, `/p/item?kind=coverage&id=${dropped}`)).text);
  assert.doesNotMatch(md, /<form/);
  assert.doesNotMatch(md, /\/p\/c\//);
  assert.match(md, /<span class="badge">no longer covered<\/span>/);
  assert.match(md, /<p class="meta hid">This card is hidden from For You and Today \(no longer covered\)\.<\/p>/, "no label sentence without a form");
});

// --- PI-7 ----------------------------------------------------------------------------------------
const FORBIDDEN = ["delivery.js", "discord.js", "brief.js", "ingest.js", "excerpt.js", "tuning.js", "auxiliary.js", "index.js"];
const importsOf = (f) => [...readFileSync(new URL(f, SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)].map((m) => m[1]);
function walk(start) {
  const seen = new Set();
  const go = (f) => { if (!seen.has(f)) { seen.add(f); for (const m of importsOf(f)) go(m); } };
  go(start);
  return seen;
}
test("PI-7: the import walk: no forbidden module, no env.NEWS, no fetch(; portal.js imports portal-item.js only", () => {
  assert.deepEqual(importsOf("portal-item.js").sort(), ["et.js", "grade-current.js", "item-record.js", "portal-earnings.js", "portal-html.js", "portal-item-checks.js", "portal-item-reads.js", "portal-item-text.js", "portal-look-cards.js", "portal-stub.js"]);
  assert.deepEqual(importsOf("item-record.js").sort(), ["dup-fold.js", "grade-current.js", "label-live.js", "lib.js", "view-switches.js"]);
  for (const start of ["portal-item.js", "item-record.js"]) {
    const set = walk(start);
    for (const f of FORBIDDEN) assert.ok(!set.has(f), `${start} reaches ${f}`);
    for (const f of set) {
      const code = readFileSync(new URL(f, SRC), "utf8");
      if (f !== "company.js") assert.doesNotMatch(code, /\benv\.NEWS\b/, f);
      if (f !== "mobile.js") assert.doesNotMatch(code, /\bfetch\(/, f);
    }
  }
  const portalImports = importsOf("portal.js");
  assert.ok(portalImports.includes("portal-item.js"));
  assert.ok(!portalImports.includes("item-record.js") && !portalImports.includes("grade-current.js"));
  assert.equal(typeof portalMod.VIEWS.item, "function");
  assert.deepEqual(portalMod.ROUTES.find((r) => r.path === "/p/item"), { method: "GET", path: "/p/item", view: "item" });
});

// --- PI-8 ----------------------------------------------------------------------------------------
test("PI-8: a hidden item prints the fixed sentence with its reason above the card, and the matching badge; a shown item prints none", async () => {
  const env = sessionEnv();
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)").run(at(1000));
  const canon = item(env);
  grade(env, canon);
  const dup = item(env); grade(env, dup, { score: null, band: "duplicate", dup_of: String(canon) });
  const skipped = item(env); grade(env, skipped);
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'syn_skip' WHERE id = ?").run(skipped);
  const held = item(env, { admit: "syn_admit" });
  const muted = item(env, { source_key: "syn_muted" }); grade(env, muted);
  const cov = auxItem(env); auxGrade(env, cov, { band: "covered", score: 72 });
  const hostile = item(env); grade(env, hostile);
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = '<b>syn</b>' WHERE id = ?").run(hostile);
  const cases = [
    ["coverage", dup, "duplicate", "duplicate"],
    ["coverage", skipped, "skipped: syn_skip", "skipped: syn_skip"],
    ["coverage", held, "held for the daily budget", "held"],
    ["coverage", muted, "muted source", "muted source"],
    ["aux", cov, "covered name", "covered"],
    ["coverage", hostile, "skipped: &lt;b&gt;syn&lt;/b&gt;", "skipped: &lt;b&gt;syn&lt;/b&gt;"],
  ];
  for (const [kind, id, reason, badge] of cases) {
    const m = main((await open(env, `/p/item?kind=${kind}&id=${id}`)).text);
    const sentence = `<p class="meta hid">${HIDDEN_LEAD} (${reason}). ${HIDDEN_LABEL}</p>`;
    assert.ok(m.includes(sentence), `${kind} ${id}: ${reason}`);
    assert.ok(m.indexOf(sentence) < m.indexOf("<article"), `${kind} ${id}: above the card`);
    assert.ok(m.includes(`<span class="badge">${badge}</span>`), `${kind} ${id}: badge ${badge}`);
    assert.doesNotMatch(m, /<b>syn<\/b>/);
  }
  assert.equal(HIDDEN_LEAD, "This card is hidden from For You and Today");
  assert.equal(HIDDEN_LABEL, "A label here is recorded and teaches the grader; it does not show the card.");
  const shown = main((await open(env, `/p/item?kind=coverage&id=${canon}`)).text);
  assert.doesNotMatch(shown, /class="meta hid"/);
  assert.doesNotMatch(shown, /hidden from For You/);
});

test("PI-8: 'waiting for a grade' shows only on a pending or claimed row with no grade; a skipped story copy with no grade has none", async () => {
  const env = sessionEnv();
  const canon = item(env);
  grade(env, canon);
  const copy = item(env, { state: "skipped", skip_reason: "story_dup" });
  env.DB.db.prepare("UPDATE items SET story_of = ? WHERE id = ?").run(canon, copy);
  const pending = item(env);
  const claimed = item(env, { state: "claimed" });
  const WAIT = '<span class="badge">waiting for a grade</span>';
  const mc = main((await open(env, `/p/item?kind=coverage&id=${copy}`)).text);
  assert.ok(mc.includes('<span class="badge">skipped: story_dup</span>'));
  assert.ok(!mc.includes(WAIT), "a skipped row is never claimed, so it is not waiting");
  for (const id of [pending, claimed]) assert.ok(main((await open(env, `/p/item?kind=coverage&id=${id}`)).text).includes(WAIT), `item ${id}`);
  assert.ok(!main((await open(env, `/p/item?kind=coverage&id=${canon}`)).text).includes(WAIT), "a graded row is not waiting");
});
