// A covered peer's own rows (relations.js readThrough) on the surfaces the first
// read-through change left out, and the room they take (test/covered-peer-read-through.test.js
// holds the rule, the Competitors view, the brief's 70+ list and the Company page):
//   * Rare finds filtered to a read-through ticker (rarity.js rareData `peers`), as the
//     peer's aux rows matched there on reads_through;
//   * /v1/feed: the row says which names it reads through to (reads_through), as its aux
//     rows did on /v1/aux/feed (the app draws the same chips);
//   * the brief's "below the Digest line" fallback: the peer's own rows at 40-69 (Q5P);
//   * the Company page: the peer's rows have a LIMIT of their own (Q1P's second part), so
//     the name's own rows are never cut by them, and truncated says which part was cut.
// Synthetic fixtures only (SYN, ACM, PEE, QXZ, example.com / example.gov hosts); the bundle
// tests compute every expected value from the bundled files.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, TOKENS, request } from "./helpers/worker-env.js";
import { D1, addItem, addGrade } from "./helpers/d1.js";
import { buildRelations } from "../scripts/build-relations.mjs";

hookJsonImports();
const { loadRelations } = await import("../worker/src/relations.js");
const { rareData } = await import("../worker/src/rarity.js");
const { briefSections, Q5P_SQL, PEER_OWN_NEWS_SQL } = await import("../worker/src/brief-sections.js");
const { companyData } = await import("../worker/src/company.js");
const { universeSql, ownNewsSql } = await import("../worker/src/lib.js");
const { default: worker } = await import("../worker/src/index.js");
const { default: COVERED } = await import("../worker/src/covered.json");

const TICKERS = ["ACM", "PEE", "QXZ", "SYN"];
const synPeers = [
  { key: "peer_co", name: "Peer Co Holdings (PEE)", status: "public",
    reads_through: [{ ticker: "SYN", direction: "+" }, { ticker: "ACM", direction: "−" }] },
];
const world = {
  covered: { tickers: TICKERS, sources: { synco: "SYN", peer_news: "PEE" }, counterparty: { peer_award_src: { role: "customer", affects: ["PEE"] } }, records: [] },
  aux: { sources: {}, exclude: {} },
};
const REL = loadRelations({
  relations: buildRelations({ peers: synPeers, keyAccounts: { SYN: [], ACM: [], PEE: [], QXZ: [] }, rivals: {}, tickers: TICKERS }).relations,
  version: "rel-test", covered: world.covered, aux: world.aux, match: {}, industry: {}, isRecordSource: () => false,
});

const HOUR = 3_600_000, DAY = 24 * HOUR;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
let rowid = 90_000;
function seedItem(env, over = {}) {
  const it = { source_key: "peer_news", ticker: "PEE", url: `https://news.example.com/s/${++rowid}`, title: "A synthetic story",
    published: iso(DAY), nm_first_seen: iso(DAY), state: "pending", role: null, ...over };
  const r = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, role)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(rowid, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, iso(), it.state, it.role);
  return Number(r.lastInsertRowid);
}
function seedGrade(env, itemId, over = {}) {
  const item = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId);
  const g = { ticker: item.ticker, run_id: `run-${itemId}`, score: 74, ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const r = env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'why', '[]', 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, iso(HOUR));
  const id = Number(r.lastInsertRowid);
  if (g.ticker === item.ticker) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const ids = (list) => list.map((r) => r.item_id).sort((a, b) => a - b);

// --- Rare finds -------------------------------------------------------------------------------------------
test("Rare finds: filtered to a read-through ticker, the covered peer's own rare rows show; its rival rows and other names' do not", async () => {
  const env = { DB: zenithDb() };
  const award = seedItem(env, { source_key: "peer_award_src", role: "customer", url: "https://contracts.example.gov/award/1", title: "Peer Co award" });
  seedGrade(env, award, { score: 82 });
  const rival = seedItem(env, { source_key: "peer_rival_src", role: "rival", url: "https://contracts.example.gov/award/2" });
  seedGrade(env, rival, { score: 88 });
  const other = seedItem(env, { ticker: "QXZ", source_key: "qxz_award", url: "https://contracts.example.gov/award/3" });
  seedGrade(env, other, { score: 90 });
  const base = { since: iso(14 * DAY), floor: 60, tickers: TICKERS, universe: universeSql(TICKERS) };
  const peers = REL.coveredPeersReadingTo("SYN");
  assert.deepEqual(peers, ["PEE"]);
  assert.deepEqual(ids((await rareData(env, { ...base, ticker: "SYN", peers })).coverage), [award]);
  assert.deepEqual(ids((await rareData(env, { ...base, ticker: "SYN" })).coverage), [], "without peers the filter is as before");
  assert.deepEqual(ids((await rareData(env, { ...base, ticker: "PEE" })).coverage), [award, rival], "PEE's own filter is unchanged");
  assert.deepEqual(ids((await rareData(env, { ...base, ticker: "QXZ", peers: REL.coveredPeersReadingTo("QXZ") })).coverage), [other]);
  assert.deepEqual(ids((await rareData(env, base)).coverage), [award, rival, other], "unfiltered is unchanged");
});

// --- /v1/feed ---------------------------------------------------------------------------------------------
const BUNDLE = loadRelations();
const PEERS_OF = BUNDLE.coveredPeerTickers();

test("/v1/feed: a covered peer's own row carries reads_through (its peer entry's reads); other rows carry no key", async (t) => {
  if (!PEERS_OF.length) return t.skip("no covered peer in the bundle");
  const P = PEERS_OF[0];
  const ownKey = Object.keys(COVERED.sources).find((k) => COVERED.sources[k] === P);
  const other = COVERED.tickers.find((x) => x !== P && !PEERS_OF.includes(x));
  const env = { DB: zenithDb(), ...TOKENS };
  const mine = seedItem(env, { ticker: P, source_key: ownKey, title: "Synthetic peer release" });
  seedGrade(env, mine, { score: 76 });
  const theirs = seedItem(env, { ticker: other, source_key: "syn_other", title: "Synthetic other release" });
  seedGrade(env, theirs, { score: 76 });
  const res = await request(worker, env, "GET", "/v1/feed?order=newest", { role: "app" });
  assert.equal(res.status, 200);
  const by = Object.fromEntries(res.body.items.map((r) => [r.item_id, r]));
  assert.deepEqual(by[mine].reads_through, BUNDLE.coveredPeerOf(P).reads);
  assert.ok(by[mine].reads_through.length > 0);
  assert.ok(!("reads_through" in by[theirs]));
});

// --- The brief's below-the-line fallback -----------------------------------------------------------------
test("brief: with nothing at 70+, the covered peer's own rows at 40-69 join the competitor fallback under its read-through tickers; with a 70+ row, Q5P is not read", async () => {
  const env = { DB: zenithDb(), NEWS: { prepare: () => ({ all: async () => ({ results: [] }) }) } };
  const low = seedItem(env, { title: "Peer Co minor update" });
  seedGrade(env, low, { score: 58 });
  const lowRival = seedItem(env, { source_key: "peer_rival_src", role: "rival" });
  seedGrade(env, lowRival, { score: 65 });
  const window = { from: iso(DAY), to: iso(-60_000), rel: REL, aux: world.aux };
  const out = await briefSections(env, world.covered, { ...window, graded: [] });
  assert.deepEqual(out.competitors.below.map((e) => [e.item_id, e.ticker, e.score]), [[low, "PEE", 58]]);
  assert.equal(out.competitors.count, 0);

  const seen = [];
  const spy = { ...env, DB: { prepare: (sql) => { seen.push(sql); return env.DB.prepare(sql); } } };
  const graded = [{ grade_id: 1, item_id: 11, ticker: "PEE", item_ticker: "PEE", score: 81, band: "digest", role: null, source_key: "peer_news",
    title: "Peer Co release", url: "https://news.example.com/1", graded_at: iso(HOUR) }];
  const top = await briefSections(spy, world.covered, { ...window, graded });
  assert.equal(top.competitors.count, 1);
  assert.deepEqual(top.competitors.below, []);
  assert.ok(!seen.includes(Q5P_SQL));
  // The role test is lib.js ownNewsSql, inlined (brief-sections.js's only static import is lib.js's isHttpUrl).
  assert.equal(PEER_OWN_NEWS_SQL, ownNewsSql("i"));
  assert.ok(Q5P_SQL.includes(ownNewsSql("i")));
});

// --- Company page: the peers' rows have a LIMIT of their own -----------------------------------------------
test("bundle: on a read-through name's Company page the covered peer's rows never cut the name's own rows", async (t) => {
  if (!PEERS_OF.length) return t.skip("no covered peer in the bundle");
  const P = PEERS_OF[0];
  const T = BUNDLE.coveredPeerOf(P).reads[0].ticker;
  const ownKey = Object.keys(COVERED.sources).find((k) => COVERED.sources[k] === P);
  const tKey = Object.keys(COVERED.sources).find((k) => COVERED.sources[k] === T);
  if (!tKey) return t.skip(`${T} has no own lane in the bundle`);
  const db = new D1();
  const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
  const mineT = [];
  for (let k = 0; k < 4; k++) mineT.push(await addItem(db, { ticker: T, source_key: tKey, nm_first_seen: ago(20 + k), published: ago(20 + k), title: `Synthetic own ${k}` }));
  // The peer's rows are newer than every own row and fill the whole LIMIT.
  const stmt = db.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, ?, ?, ?, 'Synthetic peer row', ?, ?, 1, ?, 'pending')`);
  for (let k = 0; k < 1000; k++) stmt.run(500_000 + k, ownKey, P, `https://news.example.com/p/${k}`, ago(1), ago(1), ago(1));
  const page = await companyData({ DB: db }, T);
  assert.equal(page.error, undefined);
  const placed = Object.values(page.sections).flatMap((s) => (s.rows || []).map((r) => r.item_id));
  for (const id of mineT) assert.ok(placed.includes(id), `own row ${id} is on the page`);
  assert.equal(page.truncated.q1, false, "the name's own read was complete");
  assert.equal(page.truncated.q1p, true, "the peers' part reached its own LIMIT");
  assert.ok(page.sections.rivals.rows.filter((r) => r.ticker === P).length > 0);
});
