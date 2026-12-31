// Latest's wide-net collapse (wide=split / wide=low, worker/src/wide-collapse.js; the portal's Latest tabs ask for it).
//   LW-1  group membership both ways (Coverage): a wide-net row graded under 40 (or Reject) or not graded yet is in the
//         group; 40 and up, a row the owner graded, raised, pinned (High), labelled Noise or noted, a regular source's
//         Reject or pending row, and a wide-net copy folded under another card stay where Latest shows them today; a group
//         card keeps its own copies under it; the count covers the last 24 hours, low and awaiting apart
//   LW-2  paging: every page of either list is full, no card repeats, nothing is lost (the two lists together are
//         today's Latest), any page size; the portal's Load more on both views
//   LW-3  the portal: one compact row at the top of Latest with the counts, opening the full view of exactly those
//         rows (newest first, the same card markup, a link back); laptop and phone the same; each row stays on its item
//         page and in Search
//   LW-4  Auxiliary behaves the same
//   LW-5  every other request keeps its bytes: the app's feed queries, For You, Today, Company, Rare finds, Search, the
//         item page, the brief and the grader's routes; wide= is honoured only on the plain Latest query
//   LW-6  statements per page: the count is the one more (Coverage Latest 3 -> 4; Auxiliary 3 -> 4, one more again when a
//         copy shows as its own card, as today), the wide views 2; plans on the indexes; sizes under D1's limits
//   LW-7  fail-open: the count read failing leaves the split list and a row without counts; WIDE_COLLAPSE=off answers
//         as today and the wide view says it is all of Latest
//   LW-8  a low card with a copy folded under it that is not low itself (a wide-net copy graded 40+; a regular source's
//         duplicate two hops down) stays on Latest with that copy under it, both feeds; a low card with only low copies
//         still moves
//   LW-9  the wide view reaches every group row: past 200 cards, Older pages on the feed's cursor; Newest goes back
// Synthetic rows only (Testco titles, news.example.com); catalog keys are picked by property at run time. Fixed clock.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie } from "./helpers/portal.js";
import { D1_LIMITS } from "./helpers/d1-limits.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const WC = await import("../worker/src/wide-collapse.js");
const DF = await import("../worker/src/dup-fold.js");
const { isWideNetSource, isRecordSource, isTagAffectsSource } = await import("../worker/src/records.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const TAGCOV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role !== "rival");
const DRAIN = keys(AUX.sources).find((k) => AUX.sources[k].drain === true && !isTagAffectsSource(k) && !own(CP, k));
const ownKeys = (t) => keys(COVERED.sources).filter((k) => COVERED.sources[k] === t && !k.startsWith("edgar_") && !isRecordSource(k) && !isWideNetSource(k));
const [T] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t) && ownKeys(t).length >= 1 && (CP[TAGCOV]?.affects || []).includes(t));
const [OWN] = ownKeys(T);

const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();
async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const quiet = async (fn) => {
  const warn = mock.method(console, "warn", () => {});
  try { return await fn(); } finally { warn.mock.restore(); }
};
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
async function send(env, path, { cookie, token = TOKENS.APP_TOKEN, ua, method = "GET", body } = {}) {
  const headers = cookie ? { cookie } : { authorization: `Bearer ${token}` };
  if (ua) headers["user-agent"] = ua;
  if (body) headers["content-type"] = "application/json";
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { method, headers, body }), env, { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  return { status: r.status, text };
}
async function getJson(env, path) {
  const r = await send(env, path);
  assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
  return JSON.parse(r.text);
}
function wrap(d, fail = () => false) {
  const seen = [];
  return { seen, db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), batch: (s) => d.batch(s),
    prepare(sql) { seen.push(sql); if (fail(sql)) throw new Error("synthetic D1 failure"); return d.prepare(sql); } };
}

// --- Synthetic rows --------------------------------------------------------------------------------
let seq = 0;
function world() {
  seq = 0;
  return { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
}
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: OWN, role: null, seen: ago(3 * HOUR), state: "pending", title: `Testco synthetic wide story ${n}`,
    url: `https://news.example.com/w/${n}`, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, story_key) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, ?, ?, NULL)`)
    .run(40_000 + n, it.source_key, it.ticker, it.url, it.title, it.seen, it.seen, it.seen, it.state, it.role, it.role ? it.ticker : null).lastInsertRowid);
}
function covGrade(env, itemId, { score = 72, dup_of = null } = {}) {
  const t = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, 'syn_run_1', 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, t, score, band, dup_of == null ? null : String(dup_of), ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const story = (env, over, score, of) => { const id = cov(env, over); if (score !== undefined) covGrade(env, id, { score, dup_of: of }); return id; };
const wideRow = { source_key: TAGCOV, role: CP[TAGCOV]?.role };
const label = (env, id, lbl, { ownerScore = null, note = null } = {}) => {
  const g = env.DB.rows("SELECT i.grade_id, COALESCE(g.ticker, i.ticker) AS t FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0];
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, owner_score, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, lbl, g.t, g.grade_id, ownerScore, note, ago(MIN));
};
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_aux", entity_key: "synent", entity_name: "Synent (private)", status: "private", seen: ago(3 * HOUR), state: "pending",
    title: `Testco synthetic wide aux story ${n}`, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, story_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, 0, NULL)`)
    .run(70_000 + n, it.source_key, it.entity_key, it.entity_name, it.status, `https://news.example.com/wa/${n}`, it.title, it.seen, it.seen, it.seen, it.state).lastInsertRowid);
}
function auxGrade(env, itemId, { score = 72, dup_of = null } = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux', 'Synent', NULL, ?, ?, 'Synthetic aux why', '[]', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, score, band, dup_of, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const astory = (env, over, score, of) => { const id = aux(env, over); if (score !== undefined) auxGrade(env, id, { score, dup_of: of ?? null }); return id; };
const wideAux = { source_key: DRAIN, entity_key: DRAIN, entity_name: "Wide net (synthetic)", status: "program" };
const auxLabel = (env, id, lbl) => env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, (SELECT grade_id FROM aux_items WHERE id = ?), ?, ?)")
  .run(id, id, lbl, ago(MIN));

// One world in both pipelines. g: the ids that belong in the group, per pipeline.
function seed(env = world()) {
  const s = {}, a = {};
  s.reg = story(env, { seen: ago(10 * HOUR) }, 72);
  s.regRej = story(env, { seen: ago(9 * HOUR + 50 * MIN) }, 20);
  s.regPend = cov(env, { seen: ago(9 * HOUR + 40 * MIN) });
  s.w20 = story(env, { ...wideRow, seen: ago(9 * HOUR) }, 20);
  s.w39 = story(env, { ...wideRow, seen: ago(8 * HOUR) }, 39);
  s.w40 = story(env, { ...wideRow, seen: ago(7 * HOUR) }, 40);
  s.w75 = story(env, { ...wideRow, seen: ago(6 * HOUR) }, 75);
  s.wPend = cov(env, { ...wideRow, seen: ago(5 * HOUR) });
  // The owner acted: pinned (High), raised (Medium), graded (an owner score), labelled Noise, noted.
  s.wHigh = story(env, { ...wideRow, seen: ago(4 * HOUR + 50 * MIN) }, 25);
  label(env, s.wHigh, "high");
  s.wRaised = story(env, { ...wideRow, seen: ago(4 * HOUR + 40 * MIN) }, 30);
  label(env, s.wRaised, "medium");
  s.wGraded = story(env, { ...wideRow, seen: ago(4 * HOUR + 30 * MIN) }, 15);
  label(env, s.wGraded, "too_low", { ownerScore: 55 });
  s.wNoise = story(env, { ...wideRow, seen: ago(4 * HOUR + 25 * MIN) }, 12);
  label(env, s.wNoise, "noise");
  s.wNoted = story(env, { ...wideRow, seen: ago(4 * HOUR + 20 * MIN) }, 10);
  label(env, s.wNoted, "low", { note: "synthetic note" });
  // A wide-net copy folded under a regular card stays there.
  s.host = story(env, { seen: ago(4 * HOUR), title: "Testco synthetic host story" }, 66);
  s.hostCopy = story(env, { ...wideRow, seen: ago(3 * HOUR + 50 * MIN) }, null, s.host);
  // A low wide-net card with its own wide-net copy: both move to the wide view, the copy under its card.
  s.wh = story(env, { ...wideRow, seen: ago(3 * HOUR), title: "Testco synthetic wide-net head" }, 18);
  s.whCopy = story(env, { ...wideRow, seen: ago(2 * HOUR + 50 * MIN) }, null, s.wh);
  // Older than the count's window: in the view, not counted.
  s.wOld = story(env, { ...wideRow, seen: ago(30 * HOUR) }, 12);
  s.wOldPend = cov(env, { ...wideRow, seen: ago(26 * HOUR) });
  // Skipped: on neither list, as today.
  s.wSkip = cov(env, { ...wideRow, seen: ago(2 * HOUR), state: "skipped" });
  // Auxiliary.
  a.reg = astory(env, { seen: ago(10 * HOUR) }, 72);
  a.regRej = astory(env, { seen: ago(9 * HOUR) }, 20);
  a.w20 = astory(env, { ...wideAux, seen: ago(8 * HOUR) }, 20);
  a.w55 = astory(env, { ...wideAux, seen: ago(7 * HOUR) }, 55);
  a.wPend = aux(env, { ...wideAux, seen: ago(6 * HOUR) });
  a.wOwn = astory(env, { ...wideAux, seen: ago(5 * HOUR) }, 22);
  auxLabel(env, a.wOwn, "low");
  a.host = astory(env, { seen: ago(4 * HOUR) }, 66);
  a.hostCopy = astory(env, { ...wideAux, seen: ago(3 * HOUR) }, null, a.host);
  a.wOld = astory(env, { ...wideAux, seen: ago(30 * HOUR) }, 10);
  const g = { coverage: new Set([s.w20, s.w39, s.wPend, s.wh, s.wOld, s.wOldPend]), aux: new Set([a.w20, a.wPend, a.wOld]) };
  return { env, s, a, g };
}

const LATEST = { coverage: "/v1/feed?order=newest&fold=latest", aux: "/v1/aux/feed?order=newest&fold=latest" };
const ids = (items) => items.map((r) => r.item_id);
const byId = (items) => new Map(items.map((r) => [r.item_id, r]));
const copies = (r) => (r?.dups?.items || []).map((x) => x.item_id);
const mainOf = (text) => /<main[^>]*>.*<\/main>/s.exec(text)?.[0] ?? text;
const cardIds = (s) => [...String(s).matchAll(/<article class="card( aux)?" id="[ai](\d+)"/g)].map((m) => Number(m[2]));
const cardBlock = (text, prefix, id) => new RegExp(`<article class="card(?: aux)?" id="${prefix}${id}">[\\s\\S]*?</article>(<details class="dups">[\\s\\S]*?</details>)?`).exec(text)?.[0];
const shownIds = (items) => new Set(items.flatMap((r) => [r.item_id, ...copies(r)]));
const noNonce = (t) => t.replace(/nonce="[^"]*"/g, 'nonce=""');
async function walkAll(env, path, limit) {
  const pages = [];
  let before = null;
  for (let n = 0; n < 500; n++) {
    const b = await getJson(env, `${path}&limit=${limit}${before == null ? "" : `&before_id=${before}`}`);
    pages.push(b);
    before = b.next_before_id;
    if (before == null) return pages;
  }
  throw new Error("no end");
}

test("LW-1: group membership both ways on Coverage: low or ungraded wide-net rows only; 40+, the owner's, regular sources and folded copies stay", () => frozen(async () => {
  assert.ok(T && OWN && TAGCOV && DRAIN, "catalog keys found");
  const { env, s, g } = seed();
  const all = await getJson(env, `${LATEST.coverage}&limit=200`);
  const split = await getJson(env, `${LATEST.coverage}&wide=split&limit=200`);
  const low = await getJson(env, `${LATEST.coverage}&wide=low&limit=200`);
  assert.equal(split.wide, "split");
  assert.equal(low.wide, "low");
  assert.equal(split.fold, "latest", "the Latest fold still applies");
  // In the group: exactly these, newest first in Latest's order; out of it: everything else Latest shows.
  assert.deepEqual(ids(low.items), ids(all.items).filter((id) => g.coverage.has(id)));
  assert.deepEqual(ids(split.items), ids(all.items).filter((id) => !g.coverage.has(id)));
  for (const k of ["reg", "regRej", "regPend", "w40", "w75", "wHigh", "wRaised", "wGraded", "wNoise", "wNoted", "host"]) {
    assert.ok(byId(split.items).has(s[k]), `${k} stays on Latest`);
    assert.ok(!byId(low.items).has(s[k]), `${k} is not in the group`);
  }
  for (const k of ["w20", "w39", "wPend", "wh", "wOld", "wOldPend"]) assert.ok(!byId(split.items).has(s[k]), `${k} leaves Latest`);
  for (const k of ["wSkip", "hostCopy", "whCopy"]) assert.ok(!byId(split.items).has(s[k]) && !byId(low.items).has(s[k]), `${k} is not a card`);
  // Copies stay where the fold puts them: the wide-net copy of a regular card under it on Latest; a low card's copy under it
  // in the wide view.
  assert.deepEqual(copies(byId(split.items).get(s.host)), [s.hostCopy]);
  assert.deepEqual(copies(byId(low.items).get(s.wh)), [s.whCopy]);
  // Nothing lost: the two lists together show what Latest shows.
  assert.deepEqual([...shownIds([...split.items, ...low.items])].sort((x, y) => x - y), [...shownIds(all.items)].sort((x, y) => x - y));
  // The count: the last 24 hours, graded low and awaiting a grade apart.
  assert.deepEqual(split.wide_count, { low: 3, awaiting: 1, hours: 24 });
  assert.ok(!("wide_count" in low));
  // The pure test, both ways, row by row (alias form).
  const sql = WC.wideLowSql({ pipeline: "coverage", wide: "('x')" });
  assert.match(sql, /i\.source_key IN \('x'\)/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM feedback fw WHERE fw\.item_id = i\.id\)/);
  const one = (id) => env.DB.rows(`SELECT ${WC.wideLowSql({ pipeline: "coverage", wide: `('${TAGCOV}')` })} AS low, NOT ${WC.wideLowSql({ pipeline: "coverage", wide: `('${TAGCOV}')` })} AS kept
    FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = ?`, id)[0];
  for (const [k, v] of Object.entries(s)) {
    const r = one(v);
    assert.equal(r.low + r.kept, 1, `${k}: never NULL`);
    assert.equal(r.low, ["w20", "w39", "wPend", "wh", "wOld", "wOldPend", "wSkip"].includes(k) ? 1 : 0, k);
  }
}));

test("LW-2: paging: full pages, no card twice, nothing lost, both lists, both feeds, any page size; the portal's Load more on both views", () => frozen(async () => {
  const { env, g } = seed();
  // More rows on both sides of the line, interleaved.
  for (let k = 0; k < 12; k++) {
    story(env, { seen: ago(2 * HOUR - k * MIN) }, 55);
    // Every third ungraded, the rest graded 20 to 31: all in the group.
    g.coverage.add(story(env, { ...wideRow, seen: ago(2 * HOUR - k * MIN - 20_000) }, k % 3 === 0 ? undefined : 20 + k));
    astory(env, { seen: ago(2 * HOUR - k * MIN) }, 55);
    g.aux.add(astory(env, { ...wideAux, seen: ago(2 * HOUR - k * MIN - 20_000) }, k % 3 === 0 ? undefined : 20 + k));
  }
  for (const pipeline of ["coverage", "aux"]) {
    const all = (await getJson(env, `${LATEST[pipeline]}&limit=200`)).items;
    for (const mode of ["split", "low"]) {
      const one = (await getJson(env, `${LATEST[pipeline]}&wide=${mode}&limit=200`)).items;
      for (const limit of [1, 2, 3, 7]) {
        const pages = await walkAll(env, `${LATEST[pipeline]}&wide=${mode}`, limit);
        const cards = pages.flatMap((p) => p.items);
        const tag = `${pipeline} ${mode} limit ${limit}`;
        assert.equal(new Set(ids(cards)).size, cards.length, `${tag}: no card twice`);
        for (const p of pages.slice(0, -1)) assert.equal(p.items.filter((r) => !r.dup_check).length, limit, `${tag}: a full page`);
        assert.deepEqual(ids(cards).sort((x, y) => x - y), ids(one).sort((x, y) => x - y), `${tag}: the one-page cards`);
        for (const p of pages.slice(1)) assert.ok(!("wide_count" in p), `${tag}: the count only on the first page`);
        assert.equal(p0count(pages[0], mode), true, `${tag}: the first page's count`);
      }
      const inGroup = ids(one).filter((id) => (mode === "low") === g[pipeline].has(id));
      assert.deepEqual(inGroup, ids(one), `${pipeline} ${mode}: each list holds only its side`);
    }
    const both = [...(await getJson(env, `${LATEST[pipeline]}&wide=split&limit=200`)).items, ...(await getJson(env, `${LATEST[pipeline]}&wide=low&limit=200`)).items];
    assert.deepEqual([...shownIds(both)].sort((x, y) => x - y), [...shownIds(all)].sort((x, y) => x - y), `${pipeline}: nothing lost`);
  }
  // The portal: 45 more on each side; each view pages by 40 with its own Load more, every page full.
  for (let k = 0; k < 45; k++) {
    story(env, { seen: ago(40 * MIN - k * 10_000) }, 50);
    story(env, { ...wideRow, seen: ago(40 * MIN - k * 10_000 - 5000) }, 25);
  }
  const cookie = await sessionCookie(env, NOW);
  const lat = mainOf((await send(env, "/p/coverage?mode=latest", { cookie })).text);
  assert.equal(cardIds(lat).length, 40, "Latest's first page is full");
  assert.match(lat, /href="\/p\/coverage\?mode=latest&amp;limit=80">Load more/);
  const view = mainOf((await send(env, "/p/coverage?mode=latest&wide=low", { cookie })).text);
  assert.equal(cardIds(view).length, 40, "the wide view's first page is full");
  assert.match(view, /href="\/p\/coverage\?mode=latest&amp;wide=low&amp;limit=80">Load more/);
  const view2 = cardIds(mainOf((await send(env, "/p/coverage?mode=latest&wide=low&limit=80", { cookie })).text));
  assert.deepEqual(view2, ids((await getJson(env, `${LATEST.coverage}&wide=low&limit=80`)).items), "the view's cards are the feed's");
  assert.deepEqual(view2.slice(0, 40), cardIds(view), "Load more adds below");
}));
const p0count = (page, mode) => (mode === "split" ? Number.isInteger(page.wide_count?.low) : !("wide_count" in page));

test("LW-3: the portal: one compact row at the top of Latest with the counts, opening exactly those rows; laptop and phone the same", () => frozen(async () => {
  const { env, s, g } = seed();
  const cookie = await sessionCookie(env, NOW);
  const lat = await send(env, "/p/coverage?mode=latest", { cookie });
  const main = mainOf(lat.text);
  const row = `<p class="line-note"><a class="loadmore" href="/p/coverage?mode=latest&amp;wide=low">Wide net, low relevance · 4 in 24 hours</a><span>3 low relevance · 1 awaiting grade</span></p>`;
  assert.ok(main.includes(row), "the row with the counts");
  assert.ok(main.indexOf(row) < main.indexOf("<article"), "at the top of the list, before the first card");
  assert.equal(main.split('class="line-note"').length, 2, "one row");
  assert.deepEqual(cardIds(main), ids((await getJson(env, `${LATEST.coverage}&wide=split&limit=40`)).items));
  for (const id of g.coverage) assert.ok(!cardIds(main).includes(id), `group row ${id} is not on Latest`);
  // The full view: exactly the group's cards, newest first, the same card markup, a link back, Latest the current mode.
  const v = await send(env, "/p/coverage?mode=latest&wide=low", { cookie });
  const vm = mainOf(v.text);
  assert.deepEqual(cardIds(vm), ids((await getJson(env, `${LATEST.coverage}&wide=low&limit=40`)).items));
  assert.deepEqual(new Set(cardIds(vm)), g.coverage);
  assert.match(vm, /<p class="line-note"><a class="loadmore" href="\/p\/coverage\?mode=latest">‹ Back to Latest<\/a><span>Wide net, low relevance: wide-net articles graded under 40 or awaiting a grade, newest first, of any age\./);
  assert.match(v.text, /<a href="\/p\/coverage\?mode=latest" aria-current="page">Latest<\/a>/);
  assert.match(v.text, /<a href="\/p\/coverage">For You<\/a>/, "For You from the view is plain For You");
  const before = mainOf((await send({ ...env, WIDE_COLLAPSE: "off" }, "/p/coverage?mode=latest&limit=200", { cookie })).text);
  for (const id of g.coverage) {
    const a = cardBlock(vm, "i", id), b = cardBlock(before, "i", id);
    assert.ok(a && b, `card ${id}`);
    assert.equal(a.replaceAll("mode=latest&amp;wide=low", "mode=latest"), b.replaceAll("mode=latest&amp;limit=200", "mode=latest"), `card ${id}: the same markup`);
  }
  assert.match(cardBlock(vm, "i", s.wh), /<summary>\+1 copy<\/summary>/);
  // Laptop and phone: one responsive page.
  for (const path of ["/p/coverage?mode=latest", "/p/coverage?mode=latest&wide=low"]) {
    const laptop = await send(env, path, { cookie });
    const phone = await send(env, path, { cookie, ua: PHONE });
    assert.equal(mainOf(phone.text), mainOf(laptop.text), path);
  }
  // Every row stays on its item page and in Search.
  for (const id of g.coverage) assert.equal((await send(env, `/p/item?kind=coverage&id=${id}`, { cookie })).status, 200, `item ${id}`);
  const title = env.DB.rows("SELECT title FROM items WHERE id = ?", s.w20)[0].title;
  const found = await send(env, `/p/search?q=${encodeURIComponent(title)}`, { cookie });
  assert.ok(found.text.includes(`id=${s.w20}`) || cardIds(found.text).includes(s.w20), "Search finds a group row");
  // For You is unchanged: no row, the same cards as without the collapse.
  const fy = mainOf((await send(env, "/p/coverage", { cookie })).text);
  assert.doesNotMatch(fy, /Wide net, low relevance/);
  assert.equal(noNonce(fy), noNonce(mainOf((await send({ ...env, WIDE_COLLAPSE: "off" }, "/p/coverage", { cookie })).text)));
}));

test("LW-3: while grading has stopped, the row says whose count its own is", () => frozen(async () => {
  const { env, g } = seed();
  env.DB.db.prepare("INSERT INTO incidents (key, opened_at, detail) VALUES ('grader_silent', ?, '{}')").run(ago(HOUR));
  const cookie = await sessionCookie(env, NOW), facts = async (over) => /in 24 hours<\/a><span>([^<]*)<\/span>/.exec((await send({ ...env, ...over }, "/p/coverage?mode=latest", { cookie })).text)?.[1];
  assert.equal(await facts(), "3 low relevance · 1 awaiting grade", "the switch off");
  assert.equal(await facts({ GRADER_SILENT: "on" }), "3 low relevance · 1 waiting in the wide net");
  for (const id of g.coverage) if (env.DB.rows("SELECT grade_id FROM items WHERE id = ?", id)[0].grade_id === null) covGrade(env, id, { score: 20 });
  assert.equal(await facts(), "4 low relevance · 0 awaiting grade");
  assert.equal(await facts({ GRADER_SILENT: "on" }), "4 low relevance · none waiting in the wide net");
}));

test("LW-4: Auxiliary behaves the same", () => frozen(async () => {
  const { env, a, g } = seed();
  const all = await getJson(env, `${LATEST.aux}&limit=200`);
  const split = await getJson(env, `${LATEST.aux}&wide=split&limit=200`);
  const low = await getJson(env, `${LATEST.aux}&wide=low&limit=200`);
  assert.deepEqual(ids(low.items), ids(all.items).filter((id) => g.aux.has(id)));
  assert.deepEqual(ids(split.items), ids(all.items).filter((id) => !g.aux.has(id)));
  for (const k of ["reg", "regRej", "w55", "wOwn", "host"]) assert.ok(byId(split.items).has(a[k]), `aux ${k} stays on Latest`);
  assert.deepEqual(copies(byId(split.items).get(a.host)), [a.hostCopy], "a wide-net copy stays under its card");
  assert.deepEqual(split.wide_count, { low: 1, awaiting: 1, hours: 24 });
  assert.deepEqual([...shownIds([...split.items, ...low.items])].sort((x, y) => x - y), [...shownIds(all.items)].sort((x, y) => x - y));
  const cookie = await sessionCookie(env, NOW);
  const main = mainOf((await send(env, "/p/aux?mode=latest", { cookie })).text);
  const row = `<p class="line-note"><a class="loadmore" href="/p/aux?mode=latest&amp;wide=low">Wide net, low relevance · 2 in 24 hours</a><span>1 low relevance · 1 awaiting grade</span></p>`;
  assert.ok(main.includes(row) && main.indexOf(row) < main.indexOf("<article"));
  const vm = mainOf((await send(env, "/p/aux?mode=latest&wide=low", { cookie })).text);
  assert.deepEqual(cardIds(vm), ids(low.items));
  assert.match(vm, /href="\/p\/aux\?mode=latest">‹ Back to Latest<\/a>/);
  for (const id of g.aux) assert.equal((await send(env, `/p/item?kind=aux&id=${id}`, { cookie })).status, 200);
}));

test("LW-5: every other request keeps its bytes; wide= is honoured only on the plain Latest query", () => frozen(async () => {
  const { env, s } = seed();
  const off = { ...env, WIDE_COLLAPSE: "off" };
  const marker = "fw.item_id";
  // The app's feed queries: the same bytes with the collapse on or off, and with a wide= added they are not the plain
  // Latest query, so it is not honoured.
  for (const f of ["/v1/feed", "/v1/aux/feed"]) {
    for (const q of ["min_score=60&limit=40", "limit=50", "order=newest&limit=200", "order=newest&fold=latest&limit=200", "order=newest&unlabeled=1",
      "order=newest&include_duplicates=1", "sort=to_label", "order=newest&min_score=40", "order=newest&include_skipped=1",
      ...(f === "/v1/feed" ? [`order=newest&ticker=${T}`, "order=newest&segment=physical_ai"] : ["order=newest&entity=synent"])]) {
      const spy = wrap(env.DB);
      const on = await send({ ...env, DB: spy }, `${f}?${q}`);
      assert.equal(on.text, (await send(off, `${f}?${q}`)).text, `${f}?${q}`);
      assert.ok(spy.seen.every((x) => !x.includes(marker)), `${f}?${q}: no wide-net statement`);
      if (q.startsWith("order=newest&fold=latest")) continue;
      for (const w of ["split", "low"]) assert.equal((await send(env, `${f}?${q}&wide=${w}`)).text, on.text, `${f}?${q}&wide=${w}: not honoured`);
    }
    // An unknown, empty or doubled wide= makes it another query, as before: neither the split nor the Latest fold.
    const plain = (await send(env, `${f}?order=newest&limit=200`)).text;
    for (const w of ["wide=bogus", "wide=split&wide=low", "wide="]) assert.equal((await send(env, `${f}?order=newest&fold=latest&${w}&limit=200`)).text, plain, w);
  }
  for (const [q, want] of [["order=newest&fold=latest&wide=split", "split"], ["order=newest&fold=latest&wide=low&limit=40&before_id=9", "low"], ["wide=split", null],
    ["order=newest&wide=split", null], ["order=newest&fold=latest&fold=latest&wide=split&tuning=off", null],
    ["order=newest&wide=split&min_score=0", null], ["order=newest&wide=Split", null], ["order=newest&wide=split&wide=split", null]]) {
    assert.equal(WC.wideAsked(new URLSearchParams(q)), want, q);
  }
  assert.equal(DF.latestAsked(new URLSearchParams("order=newest&fold=latest&wide=split")), true);
  assert.equal(DF.latestAsked(new URLSearchParams("order=newest&fold=latest&wide=bogus")), false);
  // The portal's other pages: the same bytes on or off, and no wide-net statement.
  const cookie = await sessionCookie(env, NOW);
  for (const path of ["/p/coverage", "/p/aux", "/p/today", "/p/today?range=14d", `/p/c/${T}`, "/p/rare", "/p/search?q=Testco", `/p/item?kind=coverage&id=${s.w20}`,
    `/p/item?kind=coverage&id=${s.wPend}`, "/p/brief", "/p/competitors", "/p/industry", "/p/archive"]) {
    const spy = wrap(env.DB);
    const on = await send({ ...env, DB: spy }, path, { cookie });
    const was = await send(off, path, { cookie });
    assert.equal(on.status, was.status, path);
    assert.equal(noNonce(on.text), noNonce(was.text), `${path}: the same bytes`);
    assert.ok(spy.seen.every((x) => !x.includes(marker)), `${path}: no wide-net statement`);
  }
  // The app's other routes and the grader's: the same bytes on or off.
  for (const [path, token] of [["/v1/company?ticker=" + T, TOKENS.APP_TOKEN], ["/v1/brief", TOKENS.APP_TOKEN], ["/v1/near-miss", TOKENS.APP_TOKEN],
    ["/v1/labels", TOKENS.GRADER_TOKEN], ["/v1/recent", TOKENS.GRADER_TOKEN], ["/v1/aux/recent", TOKENS.GRADER_TOKEN], ["/v1/aux/labels", TOKENS.GRADER_TOKEN],
    ["/v1/stats", TOKENS.GRADER_TOKEN], ["/v1/calibration", TOKENS.GRADER_TOKEN]]) {
    const spy = wrap(env.DB);
    const on = await send({ ...env, DB: spy }, path, { token });
    assert.equal(on.text, (await send(off, path, { token })).text, path);
    assert.ok(spy.seen.every((x) => !x.includes(marker)), `${path}: no wide-net statement`);
  }
  // The grader's claims write, so each runs in a world of its own: the same statements and the same answer.
  for (const path of ["/v1/queue/claim", "/v1/aux/claim"]) {
    const runs = [];
    for (const extra of [{}, { WIDE_COLLAPSE: "off" }]) {
      const w = seed(world()).env;
      const spy = wrap(w.DB);
      const r = await send({ ...w, ...extra, DB: spy }, path, { token: TOKENS.GRADER_TOKEN, method: "POST", body: JSON.stringify({ limit: 5 }) });
      runs.push({ seen: spy.seen.join("\n;\n"), status: r.status, items: (() => { try { return JSON.parse(r.text).items?.map((x) => x.item_id ?? x.id); } catch { return r.text; } })() });
    }
    assert.deepEqual(runs[0], runs[1], path);
    assert.equal(runs[0].status, 200, `${path}: claimed`);
    assert.ok(Array.isArray(runs[0].items) && runs[0].items.length > 0, `${path}: claimed rows`);
    assert.ok(!runs[0].seen.includes(marker));
  }
}));

test("LW-6: statements per page: the count is the one more on Latest (Coverage 4, Auxiliary 4), the wide views 2; plans on the indexes; sizes under D1's limits", () => frozen(async () => {
  const { env, a } = seed();
  for (const [f, today, split, low] of [["coverage", 3, 4, 2], ["aux", 3, 4, 2]]) {
    const counted = async (q) => { const spy = wrap(env.DB); await getJson({ ...env, DB: spy }, `${LATEST[f]}${q}`); return spy.seen; };
    assert.equal((await counted("&limit=40")).length, today, `${f}: Latest without the collapse`);
    const sp = await counted("&wide=split&limit=40");
    assert.equal(sp.length, split, `${f}: Latest with the collapse (the count is one more)`);
    assert.equal((await counted("&wide=low&limit=40")).length, low, `${f}: the wide view (no copies-alone read)`);
    // A later page (before_id) reads no count.
    const first = await getJson(env, `${LATEST[f]}&wide=split&limit=3`);
    const spy = wrap(env.DB);
    await getJson({ ...env, DB: spy }, `${LATEST[f]}&wide=split&limit=3&before_id=${first.next_before_id}`);
    assert.ok(spy.seen.every((x) => !x.includes("AS awaiting")), `${f}: no count past the first page`);
    // Plans: the count reads the first-seen index, the owner's rows on their item index; nothing scans the items table.
    const countSql = sp.find((x) => x.includes("AS awaiting"));
    const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${countSql}`).all(...Array(countSql.split("?").length - 1).fill(ago(24 * HOUR))).map((r) => r.detail).join("\n");
    assert.match(plan, f === "aux" ? /SEARCH i USING INDEX aux_items_seen \(nm_first_seen>\?\)/ : /SEARCH i USING INDEX idx_items_seen \(nm_first_seen>\?\)/, plan);
    assert.match(plan, f === "aux" ? /SEARCH fw USING (COVERING )?INDEX aux_feedback_item \(item_id=\?\)/ : /SEARCH fw USING (COVERING )?INDEX idx_feedback_item \(item_id=\?\)/, plan);
    assert.doesNotMatch(plan, /SCAN (i|items|aux_items)\b/, plan);
    for (const x of sp) assert.ok(Buffer.byteLength(x) < D1_LIMITS.sqlLength / 2, `${f}: ${Buffer.byteLength(x)} bytes`);
  }
  // Auxiliary with a copy shown as its own card (the owner labelled it): its order read, as today, plus the count.
  auxLabel(env, astory(env, { ...wideAux, seen: ago(30 * MIN) }, null, a.host), "low");
  for (const [q, n] of [["&limit=40", 4], ["&wide=split&limit=40", 5], ["&wide=low&limit=40", 2]]) {
    const spy = wrap(env.DB);
    await getJson({ ...env, DB: spy }, `${LATEST.aux}${q}`);
    assert.equal(spy.seen.length, n, `aux ${q}`);
  }
}));

test("LW-7: fail-open: a failed count leaves the split list and a row without counts; WIDE_COLLAPSE=off answers as today", () => frozen(() => quiet(async () => {
  const { env, g } = seed();
  const cookie = await sessionCookie(env, NOW);
  for (const [f, page] of [["coverage", "/p/coverage"], ["aux", "/p/aux"]]) {
    const failing = { ...env, DB: wrap(env.DB, (x) => x.includes("AS awaiting")) };
    const r = await getJson(failing, `${LATEST[f]}&wide=split&limit=200`);
    assert.equal(r.wide, "split");
    assert.ok(!("wide_count" in r));
    assert.ok(ids(r.items).every((id) => !g[f].has(id)), `${f}: still split`);
    const main = mainOf((await send(failing, `${page}?mode=latest`, { cookie })).text);
    assert.ok(main.includes(`<p class="line-note"><a class="loadmore" href="${page}?mode=latest&amp;wide=low">Wide net, low relevance</a><span>Graded under 40 or awaiting a grade</span></p>`), `${f}: the row without counts`);
    // Switch off: the feed answers as without wide=, the portal draws no row, and the wide view says it is all of Latest.
    const off = { ...env, WIDE_COLLAPSE: "off" };
    assert.equal((await send(off, `${LATEST[f]}&wide=split&limit=200`)).text, (await send(off, `${LATEST[f]}&limit=200`)).text);
    assert.equal((await send(off, `${LATEST[f]}&wide=low&limit=200`)).text, (await send(off, `${LATEST[f]}&limit=200`)).text);
    const offMain = mainOf((await send(off, `${page}?mode=latest`, { cookie })).text);
    assert.doesNotMatch(offMain, /Wide net, low relevance/);
    assert.match(mainOf((await send(off, `${page}?mode=latest&wide=low`, { cookie })).text), /The wide-net grouping is off: this is all of Latest\./);
  }
  // The pure count reader.
  assert.deepEqual(WC.wideCountOf([{ n: 5, awaiting: 2 }]), { low: 3, awaiting: 2, hours: 24 });
  for (const bad of [[], null, [{ n: 1, awaiting: 2 }], [{ n: "x", awaiting: 0 }]]) assert.equal(WC.wideCountOf(bad), null);
})));

test("LW-8: a low card with a non-low copy under it stays on Latest with that copy; one with only low copies moves", () => frozen(async () => {
  const env = world();
  const key = (tbl, id, k) => env.DB.db.prepare(`UPDATE ${tbl} SET story_key = ? WHERE id = ?`).run(k, id);
  // Coverage, case 1: a wide-net copy graded 75 under a newer wide-net card graded 20 (same tier: the newer row heads).
  const c75 = story(env, { ...wideRow, seen: ago(5 * HOUR), title: "Testco synthetic story one" }, 75);
  const c20 = story(env, { ...wideRow, seen: ago(4 * HOUR), title: "Testco synthetic story one" }, 20);
  key("items", c75, "k:syn-one"); key("items", c20, "k:syn-one");
  // Coverage, case 2: a regular source's duplicate two hops below a low wide-net root (through a wide-net duplicate).
  const root = story(env, { ...wideRow, seen: ago(3 * HOUR) }, 18);
  const hop1 = story(env, { ...wideRow, seen: ago(2 * HOUR + 50 * MIN) }, null, root);
  const hop2 = story(env, { seen: ago(2 * HOUR + 40 * MIN) }, null, hop1);
  // Coverage, control: a low card whose only copy is low (a wide-net copy graded 30) still moves, its copy under it.
  const l30 = story(env, { ...wideRow, seen: ago(2 * HOUR), title: "Testco synthetic story two" }, 30);
  const l10 = story(env, { ...wideRow, seen: ago(HOUR), title: "Testco synthetic story two" }, 10);
  key("items", l30, "k:syn-two"); key("items", l10, "k:syn-two");
  const all = await getJson(env, `${LATEST.coverage}&limit=200`);
  const split = await getJson(env, `${LATEST.coverage}&wide=split&limit=200`);
  const low = await getJson(env, `${LATEST.coverage}&wide=low&limit=200`);
  assert.deepEqual(copies(byId(all.items).get(c20)), [c75], "the fold: the 75 copy under the newer 20 card");
  assert.deepEqual(copies(byId(split.items).get(c20)), [c75], "the 20 card stays on Latest with its 75 copy");
  assert.deepEqual(copies(byId(all.items).get(root)).sort(), [hop1, hop2].sort(), "the fold: both hops under the root");
  assert.deepEqual(copies(byId(split.items).get(root)).sort(), [hop1, hop2].sort(), "the root stays on Latest with the regular copy");
  assert.deepEqual(ids(low.items), [l10], "only the all-low story moves");
  assert.deepEqual(copies(byId(low.items).get(l10)), [l30]);
  assert.deepEqual(split.wide_count, { low: 1, awaiting: 0, hours: 24 });
  assert.deepEqual([...shownIds([...split.items, ...low.items])].sort((x, y) => x - y), [...shownIds(all.items)].sort((x, y) => x - y), "nothing lost");
  // Auxiliary: the same two cases.
  const a75 = astory(env, { ...wideAux, seen: ago(5 * HOUR), title: "Testco synthetic aux one" }, 75);
  const a20 = astory(env, { ...wideAux, seen: ago(4 * HOUR), title: "Testco synthetic aux one" }, 20);
  key("aux_items", a75, "k:syn-aux-one"); key("aux_items", a20, "k:syn-aux-one");
  const aroot = astory(env, { ...wideAux, seen: ago(3 * HOUR) }, 18);
  const ahop1 = astory(env, { ...wideAux, seen: ago(2 * HOUR + 50 * MIN) }, null, aroot);
  const ahop2 = astory(env, { seen: ago(2 * HOUR + 40 * MIN) }, null, ahop1);
  const aall = await getJson(env, `${LATEST.aux}&limit=200`);
  const asplit = await getJson(env, `${LATEST.aux}&wide=split&limit=200`);
  const alow = await getJson(env, `${LATEST.aux}&wide=low&limit=200`);
  assert.deepEqual(copies(byId(aall.items).get(a20)), [a75], "aux fold: the 75 copy under the newer 20 card");
  assert.deepEqual(copies(byId(asplit.items).get(a20)), [a75], "aux: the 20 card stays with its 75 copy");
  assert.deepEqual(copies(byId(aall.items).get(aroot)).sort(), [ahop1, ahop2].sort(), "aux fold: both hops under the root");
  assert.deepEqual(copies(byId(asplit.items).get(aroot)).sort(), [ahop1, ahop2].sort(), "aux: the root stays with the regular copy");
  assert.deepEqual(ids(alow.items), [], "aux: nothing moves");
  // Without the Latest fold (DUP_FOLD off) there is no copy under a card, so the source-and-grade test alone decides.
  const nofold = await getJson({ ...env, DUP_FOLD: "off" }, `${LATEST.coverage}&wide=low&limit=200`);
  assert.ok(ids(nofold.items).includes(c20) && ids(nofold.items).includes(root));
}));

test("LW-9: the wide view reaches every group row: Older past 200 cards on the feed's cursor, Newest back", () => frozen(async () => {
  const env = world();
  const group = [];
  for (let k = 0; k < 250; k++) group.push(story(env, { ...wideRow, seen: ago(60 * HOUR - k * 10 * MIN) }, 20));
  const cookie = await sessionCookie(env, NOW);
  const top = mainOf((await send(env, "/p/coverage?mode=latest&wide=low&limit=200", { cookie })).text);
  assert.equal(cardIds(top).length, 200);
  assert.doesNotMatch(top, /Load more/);
  const m = /href="\/p\/coverage\?mode=latest&amp;wide=low&amp;before=(\d+)">Older<\/a>/.exec(top);
  assert.ok(m, "Older on the 200th card");
  const feed200 = await getJson(env, `${LATEST.coverage}&wide=low&limit=200`);
  assert.equal(Number(m[1]), feed200.next_before_id, "the feed's cursor");
  const older = mainOf((await send(env, `/p/coverage?mode=latest&wide=low&before=${m[1]}`, { cookie })).text);
  assert.deepEqual(cardIds(older), ids((await getJson(env, `${LATEST.coverage}&wide=low&limit=40&before_id=${m[1]}`)).items));
  assert.equal(cardIds(older).length, 40);
  assert.match(older, /href="\/p\/coverage\?mode=latest&amp;wide=low&amp;before=\d+&amp;limit=80">Load more/, "Load more keeps the cursor");
  assert.match(older, /<a class="loadmore" href="\/p\/coverage\?mode=latest&amp;wide=low">Newest<\/a>/);
  const rest = mainOf((await send(env, `/p/coverage?mode=latest&wide=low&before=${m[1]}&limit=80`, { cookie })).text);
  assert.equal(cardIds(rest).length, 50);
  assert.doesNotMatch(rest, /Load more|>Older</);
  assert.deepEqual(new Set([...cardIds(top), ...cardIds(rest)]), new Set(group), "every group row reachable from the row");
  // Aux the same.
  for (let k = 0; k < 205; k++) astory(env, { ...wideAux, seen: ago(60 * HOUR - k * 10 * MIN) }, 15);
  const atop = mainOf((await send(env, "/p/aux?mode=latest&wide=low&limit=200", { cookie })).text);
  const am = /href="\/p\/aux\?mode=latest&amp;wide=low&amp;before=(\d+)">Older<\/a>/.exec(atop);
  assert.ok(am);
  assert.equal(cardIds(mainOf((await send(env, `/p/aux?mode=latest&wide=low&before=${am[1]}`, { cookie })).text)).length, 5);
  // before= is read only on the wide view, as a positive id; Latest and For You ignore it.
  const F = await import("../worker/src/portal-feed.js");
  const st = (q) => F.parseFeedState(new URL(`https://zenith.example.com/p/coverage?${q}`));
  assert.deepEqual(st("mode=latest&wide=low&before=123"), { mode: "latest", limit: 40, wide: "low", before: 123 });
  for (const q of ["mode=latest&before=123", "before=123", "mode=latest&wide=low&before=-5", "mode=latest&wide=low&before=0", "mode=latest&wide=low&before=1e3", "mode=latest&wide=low&before=x"]) {
    assert.equal(st(q).before, undefined, q);
  }
  assert.equal(F.feedQuery(st("mode=latest&wide=low&before=123")), "order=newest&fold=latest&wide=low&limit=40&before_id=123");
  assert.equal(F.feedQuery({ mode: "latest", limit: 40, before: 123 }), "order=newest&fold=latest&wide=split&limit=40", "Latest never sends a cursor");
}));
