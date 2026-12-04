// Latest, one card per story (fold=latest, worker/src/dup-fold.js Latest; the portal's Latest tabs ask for it).
//   LD-1  a story with an own-channel original (graded Reject) and three copies (a partner's, another own channel's, a
//         wide-net one): one card on Latest with "+3 copies", the list opening to the three, each linking to its item page;
//         every copy still opens on its item page and is on the Company page
//   LD-2  the kept card is the own-channel row even when a wide-net copy was graded first and the grader marked the
//         own-channel row as the duplicate; the wide-net original and its copies fold under it (aux too)
//   LD-3  a copy the owner labelled or graded stays its own card, and its story's card lists it "also shown on its own"
//   LD-4  one article graded for two tickers shows under both; copies are never folded across names
//   LD-5  the collector's exact story key folds a second copy under the better source; similar titles, a key shared by
//         different raw titles, a key outside 48 hours and a missing key all stay separate cards
//   LD-6  chains fold to one; a longer chain or a loop keeps today's card; a new copy of a story first seen more than two
//         days before keeps its card near the top (target_earlier)
//   LD-7  paging: every page is full, no card repeats, and every row shown without the fold is a card or under one
//   LD-8  Auxiliary behaves the same
//   LD-9  For You and every other request keep today's answer, byte for byte
//   LD-10 the statements: the fold adds none per page (coverage 3, aux 4); plans; sizes under D1's limits
//   LD-11 fail-open: any Latest read failing answers as without the fold
//   LD-12 the portal: laptop and phone draw the same markup; the badges
//   LD-13 new copies of a story first seen more than two days before: one card near the top (target_earlier), its other
//         copies under it, whatever the old card's band (a burst of copies of an old Reject; copies of an old Digest
//         sixty cards down, one a copy of a copy, the company's own copy kept)
//   LD-14 an exact key within one tier keeps the row higher on Latest, so a page edge never holds the copy without its card
//   LD-15 aux exact keys never pair rows the grader gave to different entities (wide-net rows share their entity_key)
//   LD-16 a counterparty's official record copy of a partner's article is kept over it
// Synthetic rows only (Testco titles, news.example.com); covered tickers and catalog keys are picked from the bundled
// catalog by property at run time. Fixed clock (mock.timers).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie } from "./helpers/portal.js";
import { D1_LIMITS } from "./helpers/d1-limits.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const DF = await import("../worker/src/dup-fold.js");
const { storyKeys } = await import("../worker/src/story.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { universeSql } = await import("../worker/src/lib.js");
const { wideNetListSql, isWideNetSource, isRecordSource, isTagAffectsSource, recordCounterpartyKeys } = await import("../worker/src/records.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });
const { sourceLabel } = await import("../worker/src/portal-html.js");

const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const WIDE_LIST = wideNetListSql();
const RECORD_KEYS = recordCounterpartyKeys();
const UNIVERSE = universeSql(COVERED.tickers);
const TAGCOV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role !== "rival");
const DRAIN = keys(AUX.sources).find((k) => AUX.sources[k].drain === true && !isTagAffectsSource(k) && !own(CP, k));
const PARTNER = keys(CP).find((k) => ["relationship", "customer"].includes(CP[k].role) && !isWideNetSource(k) && !CP[k].group_routed && !isRecordSource(k));
// A covered ticker with two own channels (not SEC, not a record), in the wide net's list; a second one for LD-4.
const ownKeys = (t) => keys(COVERED.sources).filter((k) => COVERED.sources[k] === t && !k.startsWith("edgar_") && !isRecordSource(k) && !isWideNetSource(k));
const [T, T2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t) && ownKeys(t).length >= 2 && (CP[TAGCOV]?.affects || []).includes(t));
const [OWN, OWN2] = ownKeys(T);
const [OWN_T2] = ownKeys(T2);

const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ago = (ms) => new Date(NOW - ms).toISOString();
async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}
const quiet = async (fn) => {
  const warn = mock.method(console, "warn", () => {});
  try { return await fn(); } finally { warn.mock.restore(); }
};

async function send(env, path, { cookie } = {}) {
  const headers = cookie ? { cookie } : { authorization: `Bearer ${TOKENS.APP_TOKEN}` };
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers }), env, { waitUntil: (p) => { pending.push(p); } });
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
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: OWN, role: null, seen: ago(3 * HOUR), state: "pending", title: `Testco synthetic story ${n}`,
    url: `https://news.example.com/c/${n}`, story_key: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, story_key) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, ?, ?, ?)`)
    .run(30_000 + n, it.source_key, it.ticker, it.url, it.title, it.seen, it.seen, it.seen, it.state, it.role, it.role ? it.ticker : null, it.story_key).lastInsertRowid);
}
function covGrade(env, itemId, { score = 72, dup_of = null, ticker, run = "syn_run_1" } = {}) {
  const own = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const t = ticker ?? own;
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, ?, 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, t, run, score, band, dup_of == null ? null : String(dup_of), ago(HOUR)).lastInsertRowid);
  if (t === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
// A coverage row and its grade in one step: score null with of = a duplicate of that item.
const story = (env, over, score, of) => { const id = cov(env, over); if (score !== undefined) covGrade(env, id, { score, dup_of: of }); return id; };
const wideRow = { source_key: TAGCOV, role: CP[TAGCOV]?.role };
const partnerRow = { source_key: PARTNER, role: CP[PARTNER]?.role };
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_aux", entity_key: "synent", entity_name: "Synent (private)", status: "private", seen: ago(3 * HOUR), state: "pending",
    title: `Testco synthetic aux story ${n}`, coverage_subject: 0, story_key: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, story_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, ?, ?)`)
    .run(60_000 + n, it.source_key, it.entity_key, it.entity_name, it.status, `https://news.example.com/a/${n}`, it.title, it.seen, it.seen, it.seen,
      it.state, it.coverage_subject, it.story_key).lastInsertRowid);
}
function auxGrade(env, itemId, { score = 72, entity = "Synent", dup_of = null } = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux', ?, NULL, ?, ?, 'Synthetic aux why', '[]', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, entity, score, band, dup_of, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const astory = (env, over, score, of) => { const id = aux(env, over); if (score !== undefined) auxGrade(env, id, { score, dup_of: of ?? null }); return id; };
const wideAux = { source_key: DRAIN, entity_key: DRAIN, entity_name: "Wide net (synthetic)", status: "program" };
const label = (env, id, lbl, ownerScore = null) => {
  const g = env.DB.rows("SELECT i.grade_id, COALESCE(g.ticker, i.ticker) AS t FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0];
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, owner_score, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, lbl, g.t, g.grade_id, ownerScore, ago(MIN));
};
const auxLabel = (env, id, lbl) => env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, (SELECT grade_id FROM aux_items WHERE id = ?), ?, ?)")
  .run(id, id, lbl, ago(MIN));
const keyOf = async (row, kind = "coverage") => (await storyKeys(row, kind)).story_key;

// One world: the stories of LD-1 to LD-6 in both pipelines, among plain cards. s: item ids by name.
async function seed() {
  seq = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  const s = {};
  for (let k = 0; k < 4; k++) s[`plain${k}`] = story(env, { seen: ago(20 * HOUR - k * MIN) }, [55, 64, 71, 30][k]);
  // LD-1: an own-channel Reject, three copies the grader marked (a partner's, another own channel's, a wide-net one).
  s.a = story(env, { seen: ago(9 * HOUR), title: "Testco ships the first fleet" }, 22);
  s.a1 = story(env, { ...partnerRow, seen: ago(8 * HOUR), title: "Testco ships its first fleet" }, null, s.a);
  s.a2 = story(env, { source_key: OWN2, seen: ago(8 * HOUR - 5 * MIN), title: "Testco ships the first fleet" }, null, s.a);
  s.a3 = story(env, { ...wideRow, seen: ago(7 * HOUR), title: "[T] Testco ships the first fleet - Example News" }, null, s.a);
  // LD-2: a wide-net copy graded first; the company's own release graded its duplicate; a second wide-net copy and a
  // partner's copy of the wide-net one.
  s.w = story(env, { ...wideRow, seen: ago(6 * HOUR), title: "Testco wins a synthetic award - Example Wire" }, 35);
  s.wp = story(env, { seen: ago(5 * HOUR + 30 * MIN), title: "Testco wins a synthetic award" }, null, s.w);
  s.w2 = story(env, { ...wideRow, seen: ago(5 * HOUR), title: "Testco wins a synthetic award (Example Daily)" }, null, s.w);
  s.wm = story(env, { ...partnerRow, seen: ago(5 * HOUR - 5 * MIN), title: "Partner: Testco wins a synthetic award" }, null, s.w);
  // LD-3: the owner graded a partner's copy (High) and a wide-net copy stays folded.
  s.o = story(env, { seen: ago(4 * HOUR + 40 * MIN), title: "Testco names a synthetic officer" }, 64);
  s.o1 = story(env, { ...wideRow, seen: ago(4 * HOUR + 30 * MIN) }, null, s.o);
  s.o2 = story(env, { ...partnerRow, seen: ago(4 * HOUR + 20 * MIN) }, null, s.o);
  label(env, s.o2, "high", 91);
  // LD-5: an exact story key (same title, case aside): the own channel kept over an earlier partner copy; the owner graded
  // a third copy.
  const kTitle = "Testco opens a synthetic plant in Ohio";
  const k1 = await keyOf({ source_key: PARTNER, url: "https://news.example.com/k1", title: kTitle, ticker: T });
  s.k1 = story(env, { ...partnerRow, seen: ago(4 * HOUR), title: kTitle, story_key: k1 }, 40);
  s.k2 = story(env, { seen: ago(3 * HOUR + 50 * MIN), title: ` ${kTitle.toUpperCase()} `, story_key: await keyOf({ source_key: OWN, url: "https://news.example.com/k2", title: kTitle.toUpperCase(), ticker: T }) }, 66);
  s.k3 = story(env, { ...wideRow, seen: ago(3 * HOUR + 40 * MIN), title: kTitle, story_key: k1 }, 45);
  label(env, s.k3, "medium");
  assert.equal(env.DB.rows("SELECT story_key FROM items WHERE id = ?", s.k2)[0].story_key, k1, "one key for one title");
  // Two filings with one accession from two own channels: the earlier kept.
  s.e1 = story(env, { seen: ago(3 * HOUR + 30 * MIN), story_key: `sec:${T}:000000000000000001` }, 58);
  s.e2 = story(env, { source_key: OWN2, seen: ago(3 * HOUR + 20 * MIN), story_key: `sec:${T}:000000000000000001` }, 61);
  // Not one story: similar titles; one key over two different raw titles; one key 4 days apart; no key at all.
  s.q1 = story(env, { seen: ago(3 * HOUR + 10 * MIN), title: "Testco wins an Army order for 40 drones",
    story_key: await keyOf({ source_key: OWN, url: "x", title: "Testco wins an Army order for 40 drones", ticker: T }) }, 52);
  s.q2 = story(env, { seen: ago(3 * HOUR + 5 * MIN), title: "Testco wins an Army order for 400 drones",
    story_key: await keyOf({ source_key: OWN, url: "x", title: "Testco wins an Army order for 400 drones", ticker: T }) }, 57);
  s.r1 = story(env, { ...wideRow, seen: ago(3 * HOUR), title: "Testco Αρχή synthetic news", story_key: "t:00000000feedface" }, 20);
  s.r2 = story(env, { ...wideRow, seen: ago(2 * HOUR + 55 * MIN), title: "Testco Τέλος synthetic news", story_key: "t:00000000feedface" }, 21);
  s.f1 = story(env, { seen: ago(4 * DAY), title: "Testco synthetic monthly letter", story_key: "t:00000000cafecafe" }, 50);
  s.f2 = story(env, { seen: ago(2 * HOUR + 50 * MIN), title: "Testco synthetic monthly letter", story_key: "t:00000000cafecafe" }, 50);
  s.n1 = story(env, { seen: ago(2 * HOUR + 45 * MIN), title: "Testco synthetic update" }, 44);
  s.n2 = story(env, { seen: ago(2 * HOUR + 40 * MIN), title: "Testco synthetic update" }, 46);
  // LD-4: one article graded for two tickers (one item, an also grade); the article stored for each ticker; a duplicate
  // grade across tickers.
  s.x = story(env, { ...partnerRow, seen: ago(2 * HOUR + 30 * MIN), title: "Testco and a synthetic peer sign a supply deal" }, 70);
  covGrade(env, s.x, { score: 66, ticker: T2 });
  const yTitle = "Testco and a synthetic peer agree a joint venture";
  s.y1 = story(env, { seen: ago(2 * HOUR + 20 * MIN), title: yTitle, story_key: await keyOf({ source_key: OWN, url: "y", title: yTitle, ticker: T }) }, 62);
  s.y2 = story(env, { ticker: T2, source_key: OWN_T2, seen: ago(2 * HOUR + 15 * MIN), title: yTitle, story_key: await keyOf({ source_key: OWN_T2, url: "y", title: yTitle, ticker: T2 }) }, 63);
  s.y3 = story(env, { ticker: T2, source_key: OWN_T2, seen: ago(2 * HOUR + 10 * MIN), title: yTitle }, null, s.y1);
  // LD-6: a chain of three duplicates; a fourth hop; a loop. Copies of a 5-day-old story: of a Reject (today a card of
  // its own) and of a Digest (today folded under it).
  s.c = story(env, { seen: ago(40 * HOUR), title: "Testco synthetic chain root" }, 75);
  s.old = story(env, { seen: ago(5 * DAY), title: "Testco synthetic old story" }, 20);
  s.old1 = story(env, { ...wideRow, seen: ago(2 * HOUR + 5 * MIN) }, null, s.old);
  s.oldd = story(env, { seen: ago(5 * DAY - HOUR), title: "Testco synthetic old digest" }, 74);
  s.oldd1 = story(env, { ...wideRow, seen: ago(2 * HOUR + 4 * MIN) }, null, s.oldd);
  s.c1 = story(env, { ...wideRow, seen: ago(2 * HOUR) }, null, s.c);
  s.c2 = story(env, { ...wideRow, seen: ago(1 * HOUR + 50 * MIN) }, null, s.c1);
  s.c3 = story(env, { ...wideRow, seen: ago(1 * HOUR + 40 * MIN) }, null, s.c2);
  s.c4 = story(env, { ...wideRow, seen: ago(1 * HOUR + 30 * MIN) }, null, s.c3);
  s.l1 = cov(env, { ...wideRow, seen: ago(1 * HOUR + 20 * MIN) });
  s.l2 = cov(env, { ...wideRow, seen: ago(1 * HOUR + 10 * MIN) });
  covGrade(env, s.l1, { score: null, dup_of: s.l2 });
  covGrade(env, s.l2, { score: null, dup_of: s.l1 });
  s.pending = cov(env, { seen: ago(30 * MIN) });
  // LD-8: the aux stories.
  const a = {};
  for (let k = 0; k < 3; k++) a[`plain${k}`] = astory(env, { seen: ago(20 * HOUR - k * MIN) }, [57, 73, 25][k]);
  a.a = astory(env, { seen: ago(9 * HOUR) }, 24);
  a.a1 = astory(env, { source_key: "syn_src_aux2", seen: ago(8 * HOUR) }, null, a.a);
  a.a2 = astory(env, { ...wideAux, seen: ago(7 * HOUR) }, null, a.a);
  a.a3 = astory(env, { ...wideAux, seen: ago(6 * HOUR + 30 * MIN) }, null, a.a);
  a.w = astory(env, { ...wideAux, seen: ago(6 * HOUR) }, 33);
  a.wp = astory(env, { seen: ago(5 * HOUR) }, null, a.w);
  a.w2 = astory(env, { ...wideAux, seen: ago(4 * HOUR + 30 * MIN) }, null, a.w);
  a.o = astory(env, { seen: ago(4 * HOUR) }, 61);
  a.o1 = astory(env, { ...wideAux, seen: ago(3 * HOUR + 30 * MIN) }, null, a.o);
  auxLabel(env, a.o1, "low");
  a.o2 = astory(env, { ...wideAux, seen: ago(3 * HOUR + 20 * MIN) }, null, a.o);
  const akTitle = "Testco synthetic aux release";
  const ak = await keyOf({ source_key: "syn_src_aux", url: "https://news.example.com/ak", title: akTitle, entity_key: "synent" }, "aux");
  a.k1 = astory(env, { seen: ago(3 * HOUR), title: akTitle, story_key: ak }, 52);
  a.k2 = astory(env, { seen: ago(2 * HOUR), title: akTitle, story_key: ak }, 54);
  a.k3 = astory(env, { entity_key: "othent", entity_name: "Othent (private)", seen: ago(2 * HOUR), title: akTitle, story_key: ak }, 54);
  a.c = astory(env, { seen: ago(2 * HOUR - 10 * MIN) }, 70);
  a.c1 = astory(env, { ...wideAux, seen: ago(1 * HOUR) }, null, a.c);
  a.c2 = astory(env, { ...wideAux, seen: ago(50 * MIN) }, null, a.c1);
  return { env, s, a };
}

const FOLD = "/v1/feed?order=newest&fold=latest&limit=200";
const AUX_FOLD = "/v1/aux/feed?order=newest&fold=latest&limit=200";
const byId = (items) => new Map(items.map((r) => [r.item_id, r]));
const copies = (r) => (r?.dups?.items || []).map((x) => x.item_id);
const mainOf = (text) => /<main[^>]*>.*<\/main>/s.exec(text)?.[0] ?? text;
const cardIds = (s) => [...String(s).matchAll(/<article class="card( aux)?" id="[ai](\d+)"/g)].map((m) => Number(m[2]));
const blockAfter = (text, prefix, id) => new RegExp(`<article class="card(?: aux)?" id="${prefix}${id}">[\\s\\S]*?</article>(<details class="dups">[\\s\\S]*?</details>)?`).exec(text);
// Every item id anywhere in a JSON answer (rows and their copies).
const idsIn = (o, out = new Set()) => {
  if (Array.isArray(o)) for (const x of o) idsIn(x, out);
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if ((k === "item_id" || k === "id") && Number.isInteger(v)) out.add(v); idsIn(v, out); }
  return out;
};

test("LD-1: an own-channel Reject and three copies (one wide-net): one card with +3 copies; the list links each copy's item page; each copy is on its item page and the Company page", () => frozen(async () => {
  assert.ok(T && T2 && OWN && OWN2 && TAGCOV && PARTNER && DRAIN, "catalog keys found");
  const { env, s } = await seed();
  // Today (the app's Latest, no fold=latest): each copy is its own card and also under the Reject card.
  const before = byId((await getJson(env, "/v1/feed?order=newest&limit=200")).items);
  for (const k of ["a1", "a2", "a3"]) assert.equal(before.get(s[k])?.dup_check, "target_reject", `today ${k} is a card of its own`);
  assert.deepEqual(copies(before.get(s.a)).sort(), [s.a1, s.a2, s.a3].sort(), "and listed under the Reject card");
  const on = await getJson(env, FOLD);
  assert.equal(on.fold, "latest");
  const by = byId(on.items);
  for (const k of ["a1", "a2", "a3"]) assert.ok(!by.has(s[k]), `${k} is not a card`);
  const card = by.get(s.a);
  assert.equal(card.band, "reject");
  assert.equal(card.dups.n, 3);
  assert.deepEqual(card.dups.items.map((x) => [x.item_id, x.alone]), [[s.a3, null], [s.a2, null], [s.a1, null]], "newest first, none also on its own");
  assert.deepEqual(card.dups.items.map((x) => x.role), [CP[TAGCOV].role, null, CP[PARTNER].role], "each copy says its role (the portal names the source)");
  assert.deepEqual(card.dups.items.map((x) => x.wide), [true, false, false], "and whether it is a wide-net copy");
  // The portal: one card, "+3 copies", three links to the item pages.
  const cookie = await sessionCookie(env, NOW);
  const page = await send(env, "/p/coverage?mode=latest&limit=200", { cookie });
  assert.equal(page.status, 200);
  const ids = cardIds(mainOf(page.text));
  assert.equal(ids.filter((id) => id === s.a).length, 1);
  for (const k of ["a1", "a2", "a3"]) assert.ok(!ids.includes(s[k]), `${k}: no card`);
  const block = blockAfter(page.text, "i", s.a)[1];
  assert.match(block, /^<details class="dups"><summary>\+3 copies<\/summary><ul>/);
  for (const k of ["a1", "a2", "a3"]) assert.ok(block.includes(`<li><a href="/p/item?kind=coverage&amp;id=${s[k]}">`), `${k} links its item page`);
  // Each line: the copy's title, its source in plain words, the publisher's host and its age.
  assert.ok(block.includes(`<li><a href="/p/item?kind=coverage&amp;id=${s.a1}">Testco ships its first fleet</a> · ${sourceLabel(PARTNER, { role: CP[PARTNER].role })} · news.example.com · 8h 00m ago</li>`), block);
  assert.ok(block.includes(`<li><a href="/p/item?kind=coverage&amp;id=${s.a2}">Testco ships the first fleet</a> · ${sourceLabel(OWN2)} · news.example.com · 7h 55m ago</li>`), block);
  assert.ok(block.includes(`<li><a href="/p/item?kind=coverage&amp;id=${s.a3}">[T] Testco ships the first fleet - Example News</a> · Wide net · news.example.com · 7h 00m ago</li>`), block);
  assert.doesNotMatch(block, /also shown on its own|more on/);
  for (const k of ["a1", "a2", "a3"]) {
    const item = await send(env, `/p/item?kind=coverage&id=${s[k]}`, { cookie });
    assert.equal(item.status, 200, `${k} item page`);
    assert.ok(mainOf(item.text).includes("Testco ships"), `${k} item page shows the copy`);
  }
  // The Company page still lists every copy (as a row or among its card's copies).
  const company = new Set();
  for (const section of ["own", "key_accounts", "rivals"]) idsIn(await getJson(env, `/v1/company?ticker=${T}&section=${section}`), company);
  for (const k of ["a1", "a2", "a3"]) assert.ok(company.has(s[k]), `${k} on the Company page`);
  assert.equal((await send(env, `/p/c/${T}`, { cookie })).status, 200);
}));

test("LD-2: the own-channel row is kept when a wide-net copy was graded first and the grader marked the own-channel row as its duplicate", () => frozen(async () => {
  const { env, s } = await seed();
  const before = byId((await getJson(env, "/v1/feed?order=newest&limit=200")).items);
  assert.ok(before.has(s.w) && before.get(s.wp)?.dup_check === "target_reject" && before.get(s.wm)?.dup_check === "target_reject", "today: three cards");
  const by = byId((await getJson(env, FOLD)).items);
  assert.ok(!by.has(s.w) && !by.has(s.w2) && !by.has(s.wm), "the wide-net original, its wide-net copy and the partner's copy fold");
  const kept = by.get(s.wp);
  assert.equal(kept.dup_check, "kept");
  assert.equal(kept.band, "duplicate", "the grader's band is unchanged");
  assert.deepEqual(copies(kept), [s.wm, s.w2, s.w], "the scored wide-net original is in its list");
  // The portal: the kept card says why it is the card; no "not shown" badge.
  const cookie = await sessionCookie(env, NOW);
  const text = (await send(env, "/p/coverage?mode=latest&limit=200", { cookie })).text;
  const m = blockAfter(text, "i", s.wp);
  assert.match(m[0], /<span class="badge">Best source of its story<\/span>/);
  assert.doesNotMatch(m[0], /Duplicate of a card not shown/);
  assert.match(m[1], /<summary>\+3 copies<\/summary>/);
  assert.ok(!cardIds(mainOf(text)).includes(s.w));
}));

test("LD-3: a copy the owner graded stays its own card, flagged, and is listed under its story's card as also shown on its own", () => frozen(async () => {
  const { env, s } = await seed();
  const by = byId((await getJson(env, FOLD)).items);
  assert.deepEqual(by.get(s.o).dups.items.map((x) => [x.item_id, x.alone]), [[s.o2, "owner"], [s.o1, null]]);
  assert.equal(by.get(s.o2)?.dup_check, "owner", "the graded copy is a card");
  assert.equal(by.get(s.o2).label, "high");
  assert.equal(by.get(s.o2).my_label, "high");
  assert.ok(!by.has(s.o1), "the wide-net copy folds");
  // An owner-labelled copy of an exact story key stays a card too.
  assert.ok(by.has(s.k3));
  assert.equal(by.get(s.k3).label, "medium");
  assert.deepEqual(by.get(s.k2).dups.items.map((x) => [x.item_id, x.alone]), [[s.k3, "owner"], [s.k1, null]]);
  const cookie = await sessionCookie(env, NOW);
  const text = (await send(env, "/p/coverage?mode=latest&limit=200", { cookie })).text;
  assert.match(blockAfter(text, "i", s.o2)[0], /<span class="badge">Copy shown: you graded it<\/span>/);
  assert.ok(blockAfter(text, "i", s.o)[1].includes(`id=${s.o2}">Testco synthetic story ${s.o2}</a> · ${sourceLabel(PARTNER, { role: CP[PARTNER].role })} · news.example.com · 4h 20m ago · also shown on its own</li>`));
}));

test("LD-4: one article graded for two tickers shows under both; copies never fold across names", () => frozen(async () => {
  const { env, s } = await seed();
  const by = byId((await getJson(env, FOLD)).items);
  assert.ok(by.has(s.x), "the article is a card");
  assert.match(by.get(s.x).also, new RegExp(`\\b${T2}:66\\b`), "with its second ticker's grade beside it");
  for (const t of [T, T2]) {
    assert.ok((await getJson(env, `/v1/feed?ticker=${t}&order=newest&limit=200`)).items.some((r) => r.item_id === s.x), `under ${t}`);
    const company = new Set();
    for (const section of ["own", "key_accounts", "rivals"]) idsIn(await getJson(env, `/v1/company?ticker=${t}&section=${section}`), company);
    assert.ok(company.has(s.x), `on ${t}'s Company page`);
  }
  // The same article stored for each ticker: one card each. A grade naming another ticker's card as its original stays
  // a card, flagged, and is not under that card.
  assert.ok(by.has(s.y1) && by.has(s.y2));
  assert.equal(by.get(s.y3)?.dup_check, "target_scope");
  assert.ok(!copies(by.get(s.y1)).includes(s.y3));
  const cookie = await sessionCookie(env, NOW);
  assert.match(blockAfter((await send(env, "/p/coverage?mode=latest&limit=200", { cookie })).text, "i", s.y3)[0], /<span class="badge">Duplicate of a card under another name<\/span>/);
}));

test("LD-5: an exact story key folds a copy under the better source; similar titles, a key over different titles, a key 4 days apart and no key stay separate", () => frozen(async () => {
  const { env, s } = await seed();
  const by = byId((await getJson(env, FOLD)).items);
  assert.ok(!by.has(s.k1), "the partner's copy folds under the company's own, though it came first");
  assert.ok(copies(by.get(s.k2)).includes(s.k1));
  assert.ok(by.has(s.e2) && !by.has(s.e1), "one accession on two own channels (one tier): the one higher on Latest kept");
  assert.deepEqual(copies(by.get(s.e2)), [s.e1]);
  for (const k of ["q1", "q2", "r1", "r2", "f1", "f2", "n1", "n2"]) {
    assert.ok(by.has(s[k]), `${k} is a card`);
    assert.equal(by.get(s[k]).dups, undefined, `${k} carries no copies`);
  }
  // Without the fold every one of them is a card, as today.
  const before = byId((await getJson(env, "/v1/feed?order=newest&limit=200")).items);
  for (const k of ["k1", "k2", "k3", "e1", "e2"]) assert.ok(before.has(s[k]));
}));

test("LD-6: chains fold to one card; a fourth hop and a loop keep today's card; a copy of a story first seen over two days before stays a card", () => frozen(async () => {
  const { env, s } = await seed();
  const page = await getJson(env, FOLD);
  const by = byId(page.items);
  // The chain's root is 40 hours old: on this page or not, its card carries the chain.
  const walk = [];
  let before = null;
  do {
    const b = await getJson(env, `/v1/feed?order=newest&fold=latest&limit=5${before ? `&before_id=${before}` : ""}`);
    walk.push(...b.items);
    before = b.next_before_id;
  } while (before);
  const root = walk.find((r) => r.item_id === s.c);
  assert.deepEqual(copies(root).sort((x, y) => x - y), [s.c1, s.c2, s.c3]);
  for (const k of ["c1", "c2", "c3"]) assert.ok(!by.has(s[k]), `${k} folds`);
  assert.equal(by.get(s.c4)?.dup_check, "target_duplicate", "a fourth hop: today's card");
  assert.equal(by.get(s.l1)?.dup_check, "target_duplicate");
  assert.equal(by.get(s.l2)?.dup_check, "target_duplicate");
  // Today the chain's copies show as cards of their own.
  const today = byId((await getJson(env, "/v1/feed?order=newest&limit=200")).items);
  assert.ok(today.get(s.c2)?.dup_check === "target_duplicate" && today.get(s.c3)?.dup_check === "target_duplicate");
  // A new copy of a story first seen 5 days ago is not moved under that old card (it may sit past what the portal pages
  // through): it stays a card near the top, named as a copy of an earlier card, whatever the old card's band. Today a
  // copy of an old Reject is a card and a copy of an old Digest is only under that old card.
  assert.equal(today.get(s.old1)?.dup_check, "target_reject");
  assert.equal(by.get(s.old1)?.dup_check, "target_earlier");
  assert.ok(!copies(walk.find((r) => r.item_id === s.old)).includes(s.old1));
  assert.ok(!today.has(s.oldd1));
  assert.equal(by.get(s.oldd1)?.dup_check, "target_earlier");
  assert.equal(walk.find((r) => r.item_id === s.oldd).dups, undefined);
  const cookie = await sessionCookie(env, NOW);
  assert.match(blockAfter((await send(env, "/p/coverage?mode=latest&limit=200", { cookie })).text, "i", s.old1)[0], /<span class="badge">Copy of an earlier card<\/span>/);
}));

// Every item a walk shows, as a card or listed under one.
function shownIds(items) {
  const out = new Set();
  for (const r of items) { out.add(r.item_id); for (const id of copies(r)) out.add(id); }
  return out;
}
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

test("LD-7: paging: full pages, no card twice, every row shown without the fold is a card or under one, both feeds, any page size", () => frozen(async () => {
  const { env, s, a } = await seed();
  for (const [f, ids] of [["/v1/feed", s], ["/v1/aux/feed", a]]) {
    const all = (await getJson(env, `${f}?order=newest&fold=latest&limit=200`)).items;
    const todayAll = (await getJson(env, `${f}?order=newest&limit=200`)).items;
    for (const limit of [1, 2, 3, 7, 40]) {
      const pages = await walkAll(env, `${f}?order=newest&fold=latest`, limit);
      const cards = pages.flatMap((p) => p.items);
      const tag = `${f} limit ${limit}`;
      assert.equal(new Set(cards.map((r) => r.item_id)).size, cards.length, `${tag}: no card twice`);
      for (const p of pages.slice(0, -1)) assert.equal(p.items.filter((r) => !r.dup_check).length, limit, `${tag}: a full page`);
      assert.deepEqual(cards.map((r) => r.item_id).sort((x, y) => x - y), all.map((r) => r.item_id).sort((x, y) => x - y), `${tag}: the one-page cards`);
      const shown = shownIds(cards);
      for (const id of shownIds(todayAll)) assert.ok(shown.has(id), `${tag}: item ${id} is shown`);
      // A copy is listed once, under one card; only a row the owner acted on is a card as well.
      const listed = cards.flatMap((r) => (r.dups?.items || []).map((x) => [x.item_id, x.alone]));
      assert.equal(new Set(listed.map(([id]) => id)).size, listed.length, `${tag}: each copy under one card`);
      const cardSet = new Set(cards.map((r) => r.item_id));
      for (const [id, alone] of listed) assert.equal(cardSet.has(id), alone === "owner", `${tag}: copy ${id}`);
    }
  }
  const cov = byId((await getJson(env, FOLD)).items);
  assert.ok(cov.has(s.pending), "a row waiting for a grade is on Latest");
  // The portal's Load more counts only the base rows.
  const cookie = await sessionCookie(env, NOW);
  for (let k = 0; k < 45; k++) story(env, { seen: ago(10 * MIN + k * 1000) }, 50);
  const first = await send(env, "/p/coverage?mode=latest", { cookie });
  assert.match(first.text, /href="\/p\/coverage\?mode=latest&amp;limit=80">Load more/);
  const more = cardIds(mainOf((await send(env, "/p/coverage?mode=latest&limit=80", { cookie })).text));
  assert.equal(new Set(more).size, more.length);
  assert.deepEqual(more, (await getJson(env, "/v1/feed?order=newest&fold=latest&wide=split&limit=80")).items.map((r) => r.item_id), "the portal's cards are the feed's");
}));

test("LD-8: Auxiliary: one card with its copies; the own row kept over an earlier wide-net original; the owner's copy stays; exact keys within one entity only", () => frozen(async () => {
  const { env, a } = await seed();
  const before = byId((await getJson(env, "/v1/aux/feed?order=newest&limit=200")).items);
  assert.equal(before.get(a.a1)?.dup_check, "target_reject", "today: each copy of a Reject is a card");
  const on = await getJson(env, AUX_FOLD);
  assert.equal(on.fold, "latest");
  const by = byId(on.items);
  assert.deepEqual(copies(by.get(a.a)), [a.a3, a.a2, a.a1]);
  assert.deepEqual(by.get(a.a).dups.items.map((x) => x.status), ["program", "program", "private"]);
  for (const k of ["a1", "a2", "a3", "w", "w2", "o2", "k1", "c1", "c2"]) assert.ok(!by.has(a[k]), `${k} folds`);
  assert.equal(by.get(a.wp).dup_check, "kept");
  assert.deepEqual(copies(by.get(a.wp)), [a.w2, a.w]);
  assert.equal(by.get(a.o1).dup_check, "owner");
  assert.deepEqual(by.get(a.o).dups.items.map((x) => [x.item_id, x.alone]), [[a.o2, null], [a.o1, "owner"]]);
  assert.deepEqual(copies(by.get(a.k2)), [a.k1], "an exact key within one entity: the row higher on Latest kept");
  assert.ok(by.has(a.k3), "the same key for another entity stays a card");
  assert.equal(by.get(a.k3).dups, undefined);
  assert.deepEqual(copies(by.get(a.c)), [a.c2, a.c1]);
  const cookie = await sessionCookie(env, NOW);
  const text = (await send(env, "/p/aux?mode=latest&limit=200", { cookie })).text;
  const block = blockAfter(text, "a", a.a)[1];
  assert.match(block, /<summary>\+3 copies<\/summary>/);
  assert.ok(block.includes(`<a href="/p/item?kind=aux&amp;id=${a.a1}">`));
  assert.match(block, /Wide net · news\.example\.com/);
  assert.match(block, new RegExp(`id=${a.a1}">[^<]*</a> · ${sourceLabel("syn_src_aux2", { status: "private" })} · news\\.example\\.com`), "a copy from another source says its source");
  assert.match(blockAfter(text, "a", a.wp)[0], /<span class="badge">Best source of its story<\/span>/);
  for (const k of ["a1", "a2", "a3", "w"]) assert.equal((await send(env, `/p/item?kind=aux&id=${a[k]}`, { cookie })).status, 200, `aux ${k} item page`);
}));

test("LD-9: For You and every other request keep today's answer byte for byte; fold=latest is honoured only on the plain Latest query", () => frozen(async () => {
  const { env } = await seed();
  for (const f of ["/v1/feed", "/v1/aux/feed"]) {
    for (const q of ["min_score=60&limit=40", "min_score=70", "order=newest&unlabeled=1", "order=newest&include_duplicates=1", "sort=to_label",
      "order=newest&min_score=40", "order=newest&include_skipped=1", ...(f === "/v1/feed" ? [`order=newest&ticker=${T}`, "order=newest&segment=physical_ai"] : ["order=newest&entity=synent"])]) {
      const plain = await send(env, `${f}?${q}`);
      const asked = await send(env, `${f}?${q}&fold=latest`);
      assert.equal(asked.text, plain.text, `${f}?${q}: fold=latest is not honoured`);
      assert.ok(!("fold" in JSON.parse(plain.text)));
    }
    // The app's Latest (no fold=latest) is today's: duplicates of a Reject card are cards of their own.
    const app = await getJson(env, `${f}?order=newest&limit=200`);
    assert.ok(app.items.some((r) => r.dup_check === "target_reject"));
    // With DUP_FOLD off, fold=latest changes nothing.
    const off = { ...env, DUP_FOLD: "off" };
    assert.equal((await send(off, `${f}?order=newest&fold=latest&limit=200`)).text, (await send(off, `${f}?order=newest&limit=200`)).text);
  }
  // For You on the portal asks for exactly what it asked before.
  const F = await import("../worker/src/portal-feed.js");
  assert.equal(F.feedQuery({ mode: "foryou", limit: 40 }), "min_score=60&limit=40");
  assert.equal(F.feedQuery({ mode: "latest", limit: 40 }), "order=newest&fold=latest&wide=split&limit=40");
  for (const [q, ok] of [["order=newest&fold=latest", true], ["fold=latest&order=newest&limit=40&before_id=9", true], ["order=newest&fold=latest&tuning=off", false],
    ["order=newest", false], ["fold=latest", false], ["order=newest&fold=Latest", false], ["min_score=60&fold=latest", false]]) {
    assert.equal(DF.latestAsked(new URLSearchParams(q)), ok, q);
  }
}));

test("LD-10: statements: the fold adds none per page (coverage 3, aux 4); plans on the indexes; every statement under D1's limits", () => frozen(async () => {
  const { env } = await seed();
  for (const [f, n] of [["/v1/feed", 3], ["/v1/aux/feed", 4]]) {
    const off = wrap(env.DB), on = wrap(env.DB);
    await getJson({ ...env, DB: off }, `${f}?order=newest&limit=40`);
    await getJson({ ...env, DB: on }, `${f}?order=newest&fold=latest&limit=40`);
    assert.equal(off.seen.length, n, `${f}: today's statements`);
    assert.equal(on.seen.length, n, `${f}: the same count with the fold`);
  }
  const db = env.DB.db;
  const plan = (sql, ...binds) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds).map((r) => r.detail).join("\n");
  const o = { universe: UNIVERSE, muted: MUTED_SQL, wide: WIDE_LIST, records: RECORD_KEYS };
  assert.ok(RECORD_KEYS.length > 0, "the catalog has counterparty record keys");
  const fold = plan(DF.latestFoldSql({ pipeline: "coverage", ...o }), "[1,2]");
  assert.match(fold, /USING INDEX idx_grades_dup_of \(dup_of=\?\)/, fold);
  assert.match(fold, /USING INDEX idx_items_story_key \(story_key=\?/, fold);
  assert.doesNotMatch(fold, /SCAN (i|g|x|xg|y|z|r|rg|o|og|t\d|t\dg|e\d|e\dg|m|mg|items|grades)\b/, fold);
  const spy = wrap(env.DB);
  await getJson({ ...env, DB: spy }, "/v1/feed?order=newest&fold=latest&limit=40");
  const base = plan(spy.seen[0], 40);
  assert.match(base, /USING INDEX idx_grades_dup_of/, base);
  assert.match(plan(spy.seen[1]), /SEARCH g USING INDEX idx_grades_band_graded \(band=\?\)/);
  // Aux: the exact-key copies on aux_items_story_key, never on an entity index (a wide net's entity holds many rows).
  const auxFold = plan(DF.latestFoldSql({ pipeline: "aux", ...o }), "[1,2]");
  assert.match(auxFold, /SEARCH z USING INDEX aux_items_story_key \(story_key=\?\)/, auxFold);
  assert.doesNotMatch(auxFold, /SEARCH (y|z) USING (COVERING )?INDEX aux_items_entity/, auxFold);
  // Aux has no dup_of index: every statement reads aux_grades' duplicates once (adup), and each lookup of a row's copies
  // (IK, the copies card's walk) is a search of that, never a scan of aux_grades per row: the base statement looks at
  // every row of the view (it sorts before its LIMIT), so a scan per row would grow with the table squared.
  const auxSpy = wrap(env.DB);
  await getJson({ ...env, DB: auxSpy }, "/v1/aux/feed?order=newest&fold=latest&limit=40");
  const auxPlans = [plan(auxSpy.seen[0], 40), plan(auxSpy.seen[1]), auxFold];
  for (const p of auxPlans) {
    assert.match(p, /MATERIALIZE adup\nSCAN ag\b/, p);
    assert.match(p, /SEARCH ka2? USING AUTOMATIC (COVERING )?INDEX \(rid=\?\)/, p);
    assert.doesNotMatch(p, /SCAN (og|og2|dg|e\d|ka|ka2|xg|rg|yg|zg|mg|tg|t\dg|aux_grades)\b/, p);
  }
  assert.match(auxPlans[1], /SEARCH e1 USING AUTOMATIC (COVERING )?INDEX \(rid=\?\)/, auxPlans[1]);
  // Sizes at the widest input (fixed text: no page or data makes them longer), each under a third of D1's limit, and each
  // runs under the D1 shim.
  const ids = JSON.stringify(Array.from({ length: 450 }, (_, k) => 999_999_000 + k));
  for (const pipeline of ["coverage", "aux"]) {
    const p = { pipeline, ...o };
    const texts = [DF.latestFoldSql(p), DF.latestWithSql(p) + DF.latestCardSql(p), DF.latestRowsSql({ ...p, select: "i.id AS item_id, 0 AS pinned" })];
    for (const t of texts) assert.ok(Buffer.byteLength(t) < D1_LIMITS.sqlLength / 3, `${pipeline}: ${Buffer.byteLength(t)} bytes`);
    assert.ok(Array.isArray(env.DB.db.prepare(texts[0]).all(ids)));
  }
  for (const s of [...spy.seen]) assert.ok(Buffer.byteLength(s) < D1_LIMITS.sqlLength / 2, `${Buffer.byteLength(s)} bytes`);
}));

test("LD-11: fail-open: the Latest base, word or fold read failing answers as without the fold (every copy back as today)", () => frozen(() => quiet(async () => {
  const { env } = await seed();
  const parts = {
    base: (s) => /^(WITH (adup|rk)\b[\s\S]*?\n)?SELECT i\.id AS item_id/.test(s) && s.includes("fo.item_id = i.id") && /LIMIT \?$/.test(s),
    word: (s) => s.includes("THEN 'kept'"),
    fold: (s) => s.startsWith("WITH p(id)"),
  };
  for (const f of ["/v1/feed", "/v1/aux/feed"]) {
    const today = await send(env, `${f}?order=newest&limit=40`);
    for (const [name, fail] of Object.entries(parts)) {
      const r = await send({ ...env, DB: wrap(env.DB, fail) }, `${f}?order=newest&fold=latest&limit=40`);
      assert.equal(r.status, 200, `${f} ${name}`);
      assert.equal(r.text, today.text, `${f}: the ${name} read fails: today's answer`);
    }
  }
})));

test("LD-12: the portal: laptop and phone draw the same Latest markup; the block is a closed, touch-sized <details>", () => frozen(async () => {
  const { env, s } = await seed();
  const cookie = await sessionCookie(env, NOW);
  const laptop = await send(env, "/p/coverage?mode=latest&limit=200", { cookie });
  const phone = await worker.fetch(new Request("https://zenith.example.com/p/coverage?mode=latest&limit=200", { headers: { cookie,
    "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" } }), env, { waitUntil: () => {} });
  const phoneText = await phone.text();
  assert.equal(mainOf(phoneText), mainOf(laptop.text), "one responsive page");
  const style = /<style nonce="[^"]*">([\s\S]*?)<\/style>/.exec(laptop.text)[1];
  assert.match(style, /\.dups summary\{min-height:44px/, "a 44px touch target");
  assert.match(style, /\.dups ul\{[^}]*overflow-wrap:anywhere/, "long titles wrap on a phone");
  assert.match(style, /\.dups li a\{display:inline-block;padding:7px 0\}/, "each copy's link is a taller tap target, the lines apart");
  assert.doesNotMatch(mainOf(laptop.text), /<details class="dups" open/, "closed until opened");
  // For You keeps its fold, drawn the same way (its own five lines and a link for the rest).
  const fy = await send(env, "/p/coverage", { cookie });
  assert.equal(fy.status, 200);
  assert.doesNotMatch(mainOf(fy.text), /duplicates? of this card/);
  const fyBlock = blockAfter(fy.text, "i", s.o)[1];
  assert.match(fyBlock, /^<details class="dups"><summary>\+2 copies<\/summary>/, "For You folds as before, drawn the same way");
  assert.ok(fyBlock.includes(`<a href="/p/item?kind=coverage&amp;id=${s.o2}">`) && fyBlock.includes(`<a href="/p/item?kind=coverage&amp;id=${s.o1}">`));
  assert.ok(cardIds(mainOf(laptop.text)).includes(s.a));
}));

// A fresh world for one rule.
function world() {
  seq = 0;
  return { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
}

test("LD-13: new copies of a story first seen over two days before: one card near the top, its other copies under it, whatever the old card's band", () => frozen(async () => {
  const env = world();
  // A wide-net Reject and a Digest, both old; a company's own copy of the Digest 4 days ago (two days after it).
  const oldR = story(env, { ...wideRow, seen: ago(5 * DAY), title: "Testco synthetic old reject" }, 20);
  const oldD = story(env, { seen: ago(8 * DAY), title: "Testco synthetic old digest" }, 74);
  const d0 = story(env, { source_key: OWN2, seen: ago(4 * DAY) }, null, oldD);
  // Sixty newer cards, then the new copies: five wide-net copies of the Reject; of the Digest the company's own copy, a
  // wide-net copy and a copy of that copy.
  for (let k = 0; k < 60; k++) story(env, { seen: ago(3 * DAY - k * HOUR) }, 50);
  const rc = [5, 4, 3, 2, 1].map((h) => story(env, { ...wideRow, seen: ago(h * HOUR) }, null, oldR));
  const d1 = story(env, { source_key: OWN2, seen: ago(3 * HOUR) }, null, oldD);
  const d2 = story(env, { ...wideRow, seen: ago(2 * HOUR) }, null, oldD);
  const d3 = story(env, { ...wideRow, seen: ago(90 * MIN) }, null, d2);
  // Today: each copy of the Reject is a card of its own; the Digest's direct copies are only under the Digest, sixty cards
  // down (the copy of a copy is a card, flagged).
  const today = byId((await getJson(env, "/v1/feed?order=newest&limit=200")).items);
  for (const id of rc) assert.equal(today.get(id)?.dup_check, "target_reject");
  for (const id of [d0, d1, d2]) assert.ok(!today.has(id), `today ${id} is only under the old card`);
  assert.equal(today.get(d3)?.dup_check, "target_duplicate");
  const by = byId((await getJson(env, FOLD)).items);
  // The Reject's five copies: one card, the newest (all wide-net), the other four under it, newest first.
  const rep = rc[4];
  assert.equal(by.get(rep)?.dup_check, "target_earlier");
  for (const id of rc.slice(0, 4)) assert.ok(!by.has(id), `copy ${id} folds`);
  assert.deepEqual(copies(by.get(rep)), rc.slice(0, 4).reverse());
  assert.equal(by.get(oldR).dups, undefined, "the old card keeps no copy of today's");
  // The Digest's copies: the company's own new copy is the card (better than the newer wide-net copies); the older own
  // copy, the wide-net copy and the copy of a copy are under it.
  assert.equal(by.get(d1)?.dup_check, "target_earlier");
  for (const id of [d0, d2, d3]) assert.ok(!by.has(id), `copy ${id} folds`);
  assert.deepEqual(copies(by.get(d1)), [d3, d2, d0]);
  assert.equal(by.get(oldD).dups, undefined);
  // The first page of 40: each story's new copies are exactly one card on it, though the old cards are past it.
  const first = (await getJson(env, "/v1/feed?order=newest&fold=latest&limit=40")).items;
  const firstIds = first.map((r) => r.item_id);
  assert.ok(!firstIds.includes(oldR) && !firstIds.includes(oldD), "the old cards are past the first page");
  assert.deepEqual(firstIds.filter((id) => rc.includes(id)), [rep]);
  assert.deepEqual(firstIds.filter((id) => [d0, d1, d2, d3].includes(id)), [d1]);
  assert.equal(first.find((r) => r.item_id === rep).dups.n, 4);
  assert.equal(first.find((r) => r.item_id === d1).dups.n, 3);
  // Any page size: no card twice, every copy a card or under one card, the same cards as one page.
  for (const limit of [1, 3, 7, 40]) {
    const cards = (await walkAll(env, "/v1/feed?order=newest&fold=latest", limit)).flatMap((p) => p.items);
    assert.equal(new Set(cards.map((r) => r.item_id)).size, cards.length, `limit ${limit}: no card twice`);
    assert.deepEqual(cards.map((r) => r.item_id).sort((x, y) => x - y), [...by.keys()].sort((x, y) => x - y), `limit ${limit}`);
    const listed = cards.flatMap(copies);
    assert.equal(new Set(listed).size, listed.length, `limit ${limit}: each copy under one card`);
    for (const id of [...rc, d0, d1, d2, d3]) assert.ok(shownIds(cards).has(id), `limit ${limit}: copy ${id} shown`);
  }
  // The portal: the copies card says so, with "+4 copies".
  const cookie = await sessionCookie(env, NOW);
  const text = (await send(env, "/p/coverage?mode=latest", { cookie })).text;
  const m = blockAfter(text, "i", rep);
  assert.match(m[0], /<span class="badge">Copy of an earlier card<\/span>/);
  assert.match(m[1], /<summary>\+4 copies<\/summary>/);
  assert.equal(cardIds(mainOf(text)).filter((id) => rc.includes(id)).length, 1);
}));

test("LD-14: an exact story key within one tier keeps the row higher on Latest, so a page edge never holds the copy without its card", () => frozen(async () => {
  const env = world();
  const title = "Testco synthetic quarterly filing";
  const key = await keyOf({ source_key: OWN, url: "https://news.example.com/s1", title, ticker: T });
  // Two own channels, one story key; the earlier first seen is stored first; a card of another story between them; three
  // newer cards.
  const a = story(env, { seen: ago(10 * HOUR), title, story_key: key }, 60);
  const between = story(env, { seen: ago(10 * HOUR - 30_000) }, 52);
  const b = story(env, { source_key: OWN2, seen: ago(10 * HOUR - MIN), title, story_key: key }, 61);
  for (let k = 0; k < 3; k++) story(env, { seen: ago(5 * HOUR - k * MIN) }, 50);
  // A page of four: the story's card is on it, the other copy under it (keeping the earlier row would leave the story
  // past this page while its copy would have been on it).
  const page = (await getJson(env, "/v1/feed?order=newest&fold=latest&limit=4")).items;
  assert.ok(page.some((r) => r.item_id === b), "the story's card is on the page");
  assert.deepEqual(copies(page.find((r) => r.item_id === b)), [a]);
  assert.ok(!page.some((r) => r.item_id === a || r.item_id === between));
  const by = byId((await getJson(env, FOLD)).items);
  assert.ok(by.has(between) && !by.has(a));
  // A better tier still wins over position: the company's own release is kept over a newer partner copy.
  const p = story(env, { ...partnerRow, seen: ago(9 * HOUR), title, story_key: key }, 64);
  const after = byId((await getJson(env, FOLD)).items);
  assert.ok(!after.has(p) && copies(after.get(b)).includes(p));
}));

test("LD-15: Auxiliary exact keys never pair rows the grader gave to different entities", () => frozen(async () => {
  const env = world();
  const title = "Testco synthetic wide release";
  const key = "t:00000000beefbeef";
  const row = (seen, entity, score) => { const id = aux(env, { ...wideAux, seen, title, story_key: key }); auxGrade(env, id, { score, entity }); return id; };
  const w1 = row(ago(3 * HOUR), "Synent Alpha", 55);
  const w2 = row(ago(2 * HOUR), "Synent Beta", 56);
  const w3 = row(ago(1 * HOUR), "Synent Beta", 57);
  const by = byId((await getJson(env, AUX_FOLD)).items);
  assert.ok(by.has(w1), "one entity's row is its own card");
  assert.equal(by.get(w1).dups, undefined);
  assert.ok(by.has(w3) && !by.has(w2), "the other entity's two rows are one card");
  assert.deepEqual(copies(by.get(w3)), [w2]);
}));

test("LD-16: a counterparty's official record copy of a partner's article is kept over it", () => frozen(async () => {
  const env = world();
  const REC = keys(CP).find((k) => CP[k].role && isRecordSource(k) && !isWideNetSource(k) && !CP[k].group_routed && RECORD_KEYS.includes(k));
  assert.ok(REC && REC !== PARTNER, "a counterparty record key");
  const art = story(env, { ...partnerRow, seen: ago(4 * HOUR), title: "Testco wins a synthetic award (partner)" }, 45);
  const rec = story(env, { source_key: REC, role: CP[REC].role, seen: ago(3 * HOUR), title: "Synthetic award record for Testco" }, null, art);
  const today = byId((await getJson(env, "/v1/feed?order=newest&limit=200")).items);
  assert.ok(today.has(art) && !today.has(rec), "today the record is only under the partner's card");
  const by = byId((await getJson(env, FOLD)).items);
  assert.equal(by.get(rec)?.dup_check, "kept");
  assert.deepEqual(copies(by.get(rec)), [art]);
  assert.ok(!by.has(art));
}));
