// A company that becomes covered while its peer note reads through to other
// covered names (relations.js readThrough). Before, its news came in on an
// auxiliary source of the peer entity, and every aux row of that entity was
// placed with the tickers the peer note reads through to (placeAux). Once it
// is covered, its own lane is graded on Coverage under its own ticker,
// Auxiliary never stores those rows (ingest.js coverageOwner) and the sync
// drops the aux source: without readThrough the read-through tickers lose
// the company's news. These tests reproduce that gap and hold the fix: the
// covered company's own rows (own lane or key-account rows, primary grade)
// reach the same tickers, with the same signs, in the Competitors view, the
// brief's competitor section and the Company page, and nothing else moves.
// Synthetic fixtures only for the pure and view tests (SYN, ACM, PEE, QXZ);
// the bundle tests compute every expected value from the bundled files and
// never write a name, key or count here.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { D1, addItem, addGrade } from "./helpers/d1.js";
import { buildRelations } from "../scripts/build-relations.mjs";

hookJsonImports();
const { loadRelations, peerTicker } = await import("../worker/src/relations.js");
const { windowRows, windowSql, competitorsView, industryView } = await import("../worker/src/views.js");
const { briefSections } = await import("../worker/src/brief-sections.js");
const { companyData, COMPANY_SQL } = await import("../worker/src/company.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { universeSql } = await import("../worker/src/lib.js");
const GEN = await import("../worker/src/relations.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json");
const { default: AUX } = await import("../worker/src/aux-sources.json");

// --- Synthetic maps: PEE is the covered peer, reading + to SYN and − to ACM ----------------------------
const TICKERS = ["ACM", "PEE", "QXZ", "SYN"];
const synPeers = [
  { key: "peer_co", name: "Peer Co Holdings (PEE)", status: "public",
    reads_through: [{ ticker: "SYN", direction: "+" }, { ticker: "ACM", direction: "−" }, { ticker: "PEE", direction: "+" }] },
  { key: "other_co", name: "Other Co (NYSE: OTH)", status: "public", reads_through: [{ ticker: "SYN", direction: "-" }] },
  { key: "widget_corp", name: "Widget Corp", status: "private", reads_through: [{ ticker: "QXZ", direction: "-" }] },
];
const synKeyAccounts = { SYN: [], ACM: [], PEE: [], QXZ: [] };
const synRivals = {};
const counterparty = {
  peer_rival_src: { role: "rival", affects: ["PEE"] },
  peer_customer_src: { role: "customer", affects: ["PEE"] },
  peer_program_src: { role: "program", affects: ["PEE"] },
  peer_media_src: { role: "media", affects: ["PEE"] },
};
// Before: PEE is not covered and its filings come in on an aux source of the peer entity.
const before = {
  covered: { tickers: ["ACM", "QXZ", "SYN"], sources: { synco: "SYN" }, counterparty: {}, records: [] },
  aux: { sources: { peer_co: { entity: "peer_co", name: "Peer Co Holdings (PEE)", status: "public", sec: true, record: true },
    widget_corp: { entity: "widget_corp", name: "Widget Corp", status: "private" } }, exclude: {} },
};
// After: PEE is covered (own lane and SEC feed), the sync dropped the aux source.
const after = {
  covered: { tickers: TICKERS, sources: { synco: "SYN", peer_news: "PEE", edgar_pee: "PEE" }, counterparty, records: ["edgar_pee"] },
  aux: { sources: { widget_corp: { entity: "widget_corp", name: "Widget Corp", status: "private" } }, exclude: {} },
};
const isRecord = (k) => k.startsWith("edgar_");
const relFor = (world) => loadRelations({
  relations: buildRelations({ peers: synPeers, keyAccounts: synKeyAccounts, rivals: synRivals, tickers: world.covered.tickers }).relations,
  version: "rel-test", covered: world.covered, aux: world.aux, match: {}, industry: {}, isRecordSource: isRecord,
});
const BEFORE = relFor(before), REL = relFor(after);
// A coverage row as views.js windowRows gives it (ticker = the item's, grade_ticker = the grade's).
let rowid = 70_000;
const cov = (over = {}) => ({ item_id: ++rowid, nm_rowid: rowid, ticker: "PEE", grade_ticker: "PEE", source_key: "peer_news", role: null, affects: [],
  url: "https://news.example.com/p", title: "Peer Co signs a synthetic platform agreement", published: new Date().toISOString(),
  first_seen: new Date().toISOString(), score: 75, band: "digest", pipeline: "coverage", industry_ids: [], reads: [], ...over });

// --- The gap, and the rule ----------------------------------------------------------------------------
test("gap: before, every aux row of the peer entity is placed with its read-through tickers; after, the covered company's own row reaches the same ones", () => {
  const auxRow = { source_key: "peer_co", entity_key: "peer_co", status: "public", coverage_subject: 0, reads_through: "[]" };
  const was = BEFORE.placeAux(auxRow).competitors;
  assert.deepEqual([...was].sort(), ["ACM", "SYN"]);
  // After the sync no aux row of that entity is stored; the company's rows are Coverage rows.
  for (const source_key of ["peer_news", "edgar_pee"]) {
    assert.deepEqual([...REL.rivalTickers(cov({ source_key }), "coverage")].sort(), [...was].sort(), source_key);
  }
  // The same signs, and the peer stays a watched competitor of each read-through ticker.
  for (const t of was) {
    assert.equal(REL.competitorsOf(t).get("peer_co").direction, BEFORE.competitorsOf(t).get("peer_co").direction, t);
    assert.equal(REL.competitorsOf(t).get("peer_co").watched, true, t);
    assert.equal(BEFORE.competitorsOf(t).get("peer_co").watched, true, t);
  }
  assert.deepEqual(REL.readThrough(cov()), { entity: "peer_co", reads: [{ ticker: "SYN", direction: "+" }, { ticker: "ACM", direction: "-" }] });
});

test("rule: only the covered company's own news under its primary grade reads through; rival, program and media rows do not", () => {
  assert.deepEqual(REL.coveredPeerTickers(), ["PEE"]);
  assert.deepEqual(REL.coveredPeersReadingTo("SYN"), ["PEE"]);
  assert.deepEqual(REL.coveredPeersReadingTo("QXZ"), []);
  assert.deepEqual(REL.coveredPeersReadingTo("PEE"), [], "a read to the company itself is left out");
  assert.deepEqual(REL.coveredPeerOf("SYN"), null);
  // Key-account rows routed to the company are its news (a contract with its customer).
  assert.deepEqual(REL.rivalTickers(cov({ source_key: "peer_customer_src", role: "customer" }), "coverage"), ["ACM", "SYN"]);
  // A rival row routed to PEE stays PEE's rival row; program and outlet rows are about someone else.
  assert.deepEqual(REL.rivalTickers(cov({ source_key: "peer_rival_src", role: "rival" }), "coverage"), ["PEE"]);
  assert.deepEqual(REL.rivalTickers(cov({ source_key: "peer_program_src", role: "program" }), "coverage"), []);
  assert.deepEqual(REL.rivalTickers(cov({ source_key: "peer_media_src", role: "media" }), "coverage"), []);
  // A cross-ticker grade is the other name's (its own page has it), in either direction.
  assert.deepEqual(REL.rivalTickers(cov({ grade_ticker: "SYN" }), "coverage"), []);
  assert.deepEqual(REL.rivalTickers(cov({ ticker: "SYN", grade_ticker: "PEE", source_key: "synco" }), "coverage"), []);
  // brief.js rows carry the item's ticker as item_ticker and the grade's as ticker.
  assert.deepEqual(REL.rivalTickers({ item_ticker: "PEE", ticker: "PEE", role: null, source_key: "peer_news" }, "coverage"), ["ACM", "SYN"]);
  assert.deepEqual(REL.rivalTickers({ item_ticker: "PEE", ticker: "SYN", role: null, source_key: "peer_news" }, "coverage"), []);
  // Another name's own row is unchanged (no peer entry names it).
  assert.deepEqual(REL.rivalTickers(cov({ ticker: "SYN", grade_ticker: "SYN", source_key: "synco" }), "coverage"), []);
  // A peer whose listed ticker is not covered reads through nothing from Coverage.
  assert.equal(REL.coveredPeerOf("OTH"), null);
});

test("peerTicker reads a name the way the registry bundle does", () => {
  assert.equal(peerTicker("Peer Co Holdings (PEE)"), "PEE");
  assert.equal(peerTicker("Other Co (NYSE: OTH)"), "OTH");
  assert.equal(peerTicker("Some Co (Nasdaq: SCO; formerly X)"), "SCO");
  assert.equal(peerTicker("Widget Corp (private)"), null);
  assert.equal(peerTicker("Widget Corp"), null);
  assert.equal(peerTicker(null), null);
});

// --- The Competitors view, end to end on zenith-db ------------------------------------------------------
const HOUR = 3_600_000, DAY = 24 * HOUR;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const WINDOW = () => ({ fromIso: iso(14 * DAY), toIso: iso(-60_000) });
function seedItem(env, over = {}) {
  const it = { nm_rowid: ++rowid, source_key: "peer_news", ticker: "PEE", url: `https://news.example.com/c/${rowid}`, title: "A synthetic story",
    published: iso(DAY), nm_first_seen: iso(DAY), state: "pending", role: null, ...over };
  const r = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, nm_notified, ingested_at, state, role)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(it.nm_rowid, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, iso(), it.state, it.role);
  return Number(r.lastInsertRowid);
}
function seedGrade(env, itemId, over = {}) {
  const item = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId);
  const g = { ticker: item.ticker, run_id: `run-${itemId}`, score: 74, flags: '["reason:material"]', ...over };
  const band = g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject";
  const r = env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'why', ?, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, g.flags, iso(HOUR));
  const id = Number(r.lastInsertRowid);
  if (g.ticker === item.ticker) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const ids = (list) => list.map((r) => r.item_id).sort((a, b) => a - b);
const section = (view, t) => view.find((s) => s.ticker === t);
const compView = (rows, opts = {}) => competitorsView(rows, REL, { aux: after.aux, ...opts });

test("Competitors view: the covered company's own rows show under each read-through ticker with the peer's sign, in both forms", async () => {
  const env = { DB: zenithDb() };
  const release = seedItem(env, { title: "Peer Co and Synco expand a synthetic partnership" });
  seedGrade(env, release);
  const filing = seedItem(env, { source_key: "edgar_pee", title: "8-K: Peer Co material agreement" });
  seedGrade(env, filing, { score: 52 });
  const rival = seedItem(env, { source_key: "peer_rival_src", role: "rival" });
  seedGrade(env, rival);
  const program = seedItem(env, { source_key: "peer_program_src", role: "program" });
  seedGrade(env, program);
  const synOwn = seedItem(env, { ticker: "SYN", source_key: "synco" });   // not a rival or industry row: never in the window
  seedGrade(env, synOwn);
  const waiting = seedItem(env);                                          // ungraded: the views show graded rows only

  const all = await windowRows(env, { ...WINDOW(), muted: MUTED_SQL, rel: REL });
  assert.ok(ids(all.coverage).includes(release) && ids(all.coverage).includes(filing));
  assert.ok(!ids(all.coverage).includes(synOwn) && !ids(all.coverage).includes(waiting));
  const view = compView(all);
  assert.deepEqual(ids(section(view, "SYN").items), [release, filing].sort((a, b) => a - b));
  assert.deepEqual(ids(section(view, "ACM").items), [release, filing].sort((a, b) => a - b));
  assert.deepEqual(ids(section(view, "PEE").items), [rival], "the company's own section keeps only its rival rows");
  assert.deepEqual(ids(section(view, "QXZ").items), []);
  const card = section(view, "SYN").items.find((r) => r.item_id === release);
  assert.equal(card.direction, "+");
  assert.equal(card.entity_key, "peer_co");
  assert.equal(section(view, "ACM").items.find((r) => r.item_id === release).direction, "-");
  assert.ok(!section(view, "SYN").quiet.names.includes("Peer Co Holdings (PEE)"), "an active peer is not quiet");
  // Industry is unchanged: the program row stays under its own ticker only.
  const ind = industryView(all, REL);
  assert.ok(ids(section(ind.tickers, "PEE").groups.flatMap((g) => g.items)).includes(program));
  assert.ok(!ids(section(ind.tickers, "SYN").groups.flatMap((g) => g.items)).includes(program));

  // The ticker form keeps the same cards for SYN (its peer's ticker is bound, never spliced).
  const syn = await windowRows(env, { ...WINDOW(), ticker: "SYN", muted: MUTED_SQL, rel: REL });
  assert.deepEqual(ids(section(compView(syn, { ticker: "SYN" }), "SYN").items), [release, filing].sort((a, b) => a - b));
  const qxz = await windowRows(env, { ...WINDOW(), ticker: "QXZ", muted: MUTED_SQL, rel: REL });
  assert.deepEqual(ids(qxz.coverage), []);
});

test("windowSql: without covered peers the text is as before; with them Q-V1 is the first part as before, and the peers' rows a second part under their own LIMIT", async () => {
  const universe = universeSql(TICKERS);
  for (const ticker of [false, true]) {
    assert.equal(windowSql({ ticker, muted: MUTED_SQL, universe, peers: null }).coverage, windowSql({ ticker, muted: MUTED_SQL, universe }).coverage);
  }
  const plain = windowSql({ ticker: true, muted: MUTED_SQL, universe }).coverage;
  assert.match(plain, /AND g\.ticker = \?3\n/);
  assert.doesNotMatch(plain, /UNION/);
  for (const ticker of [false, true]) {
    const base = windowSql({ ticker, muted: MUTED_SQL, universe }).coverage;
    const withPeers = windowSql({ ticker, muted: MUTED_SQL, universe, peers: universeSql(["PEE"]) }).coverage;
    assert.ok(withPeers.startsWith(`SELECT *, 0 AS part FROM (${base})\nUNION ALL\n`), "the first part is Q-V1, text for text");
    assert.equal(withPeers.match(/LIMIT 1000/g).length, 2, "each part has its own LIMIT");
    assert.ok(withPeers.includes(`WHERE g.ticker IN ${universeSql(["PEE"])} AND`));
    assert.ok(withPeers.includes("COALESCE(i.role, '') NOT IN ('rival', 'program', 'media')"));
  }
  // The ticker form binds the ticker as before; the peers reading to it are the second part's list.
  const calls = [];
  const DB = { prepare: (sql) => ({ bind: (...b) => ({ all: async () => { calls.push({ sql, b }); return { results: [] }; } }) }) };
  const w = WINDOW();
  await windowRows({ DB }, { ...w, ticker: "QXZ", muted: MUTED_SQL, rel: REL });
  assert.deepEqual(calls[0].b, [w.fromIso, w.toIso, "QXZ"]);
  assert.doesNotMatch(calls[0].sql, /UNION/, "no covered peer reads to QXZ: Q-V1 as before");
  await windowRows({ DB }, { ...w, ticker: "SYN", muted: MUTED_SQL, rel: REL });
  assert.deepEqual(calls[2].b, [w.fromIso, w.toIso, "SYN"]);
  assert.match(calls[2].sql, /UNION ALL/);
  assert.doesNotMatch(calls[2].sql.replace(universeSql(TICKERS), ""), /'\["SYN"/, "the ticker is bound");
  // The plans start from the grades indexes and scan no row table.
  const db = zenithDb();
  const plan = (sql, binds) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds).map((r) => r.detail);
  const allPlan = plan(windowSql({ ticker: false, muted: MUTED_SQL, universe, peers: universeSql(["PEE"]) }).coverage, [w.fromIso, w.toIso]);
  assert.ok(allPlan.some((l) => /SEARCH g USING INDEX idx_grades_graded_at/.test(l)), allPlan.join(" | "));
  assert.ok(allPlan.some((l) => /SEARCH g USING INDEX idx_grades_ticker/.test(l)), allPlan.join(" | "));
  const tickerPlan = plan(calls[2].sql, calls[2].b);
  assert.ok(tickerPlan.some((l) => /SEARCH g USING INDEX idx_grades_ticker/.test(l)), tickerPlan.join(" | "));
  for (const l of [...allPlan, ...tickerPlan]) assert.doesNotMatch(l, /^SCAN (items|grades|i|g|p)\b/, l);
});

test("windowRows: the peers' rows never take the room of Q-V1's rival, program and industry rows, and a row read by both parts is taken once", async () => {
  const env = { DB: zenithDb() };
  // An industry-flagged peer row is in both parts.
  const both = seedItem(env, { title: "Peer Co industry note" });
  seedGrade(env, both, { flags: '["industry:synthetic_area"]' });
  const rival = seedItem(env, { ticker: "SYN", source_key: "syn_rival_src", role: "rival" });
  seedGrade(env, rival);
  const calls = [];
  const spy = { prepare: (sql) => { const st = env.DB.prepare(sql); return { bind: (...b) => ({ all: async () => { calls.push(sql); return st.bind(...b).all(); } }) }; } };
  const rows = await windowRows({ DB: spy }, { ...WINDOW(), muted: MUTED_SQL, rel: REL });
  assert.equal(calls.length, 2, "two statements, as before");
  const got = rows.coverage.map((r) => r.item_id);
  assert.equal(got.filter((x) => x === both).length, 1, "taken once");
  assert.ok(got.includes(rival));
  assert.ok(rows.coverage.every((r) => !("part" in r)), "the part column is dropped");
  assert.deepEqual(rows.capped, { coverage: false, aux: false });
});

// --- The brief's competitor section ----------------------------------------------------------------------
test("brief: a covered company's own row at 70+ joins the competitor section under its read-through tickers with the peer's signs", async () => {
  const NEWS = { prepare: () => ({ all: async () => ({ results: [] }) }) };
  const graded = [
    { grade_id: 1, item_id: 11, ticker: "PEE", item_ticker: "PEE", score: 81, band: "digest", role: null, source_key: "peer_news", title: "Peer Co release", url: "https://news.example.com/1", graded_at: iso(HOUR) },
    { grade_id: 2, item_id: 12, ticker: "PEE", item_ticker: "PEE", score: 80, band: "digest", role: "rival", source_key: "peer_rival_src", title: "A rival of Peer Co", url: "https://news.example.com/2", graded_at: iso(HOUR) },
    { grade_id: 3, item_id: 13, ticker: "SYN", item_ticker: "SYN", score: 85, band: "digest", role: null, source_key: "synco", title: "Synco release", url: "https://news.example.com/3", graded_at: iso(HOUR) },
  ];
  const out = await briefSections({ DB: zenithDb(), NEWS }, after.covered, { from: iso(DAY), to: iso(-60_000), graded, rel: REL, aux: after.aux });
  const by = Object.fromEntries(out.competitors.by_ticker.map((g) => [g.ticker, g.items.map((x) => [x.item_id, x.direction])]));
  assert.deepEqual(by.SYN, [[11, "+"]]);
  assert.deepEqual(by.ACM, [[11, "-"]]);
  assert.deepEqual(by.PEE, [[12, "-"]], "the company's rival row stays under its own ticker");
  assert.equal(by.QXZ, undefined);
});

// --- The bundled files: the real covered peers ----------------------------------------------------------
const BUNDLE = loadRelations();
const PEERS_OF = BUNDLE.coveredPeerTickers();

test("bundle: every covered peer keeps its peer entry, maps name to ticker one way, has an own lane, and is no longer an aux entity", () => {
  const auxEntities = new Set(Object.values(AUX.sources).map((s) => s.entity));
  for (const p of PEERS_OF) {
    const { entity, reads } = BUNDLE.coveredPeerOf(p);
    const entry = GEN.RELATIONS.peers[entity];
    assert.ok(entry, `${p}: the peer entry survives the sync`);
    assert.equal(peerTicker(entry.name), p, `${p}: the entry's name gives its ticker`);
    assert.ok(COVERED.tickers.includes(p), p);
    assert.ok(Object.values(COVERED.sources).includes(p), `${p}: an own lane on Coverage`);
    assert.ok(!auxEntities.has(entity), `${p}: one pipeline per item (no aux source of ${entity})`);
    assert.deepEqual(reads, entry.reads.filter((r) => r.ticker !== p && COVERED.tickers.includes(r.ticker)), p);
    assert.ok(reads.length > 0, p);
    for (const { ticker, direction } of reads) {
      const c = BUNDLE.competitorsOf(ticker).get(entity);
      assert.equal(c?.direction, direction, `${p} -> ${ticker}`);
      assert.equal(c?.watched, true, `${p} -> ${ticker}: watched through its Coverage lane`);
    }
    // Each own-lane key of the company reads through to every ticker of the entry.
    for (const [key, t] of Object.entries(COVERED.sources)) {
      if (t !== p) continue;
      const row = { ticker: p, grade_ticker: p, role: null, source_key: key };
      assert.deepEqual([...BUNDLE.rivalTickers(row, "coverage")].sort(), reads.map((r) => r.ticker).sort(), key);
    }
  }
  // Every peer entry naming a covered ticker with reads is a covered peer (none is left with no channel).
  for (const [key, e] of Object.entries(GEN.RELATIONS.peers)) {
    const t = peerTicker(e.name);
    if (t && COVERED.tickers.includes(t) && e.reads.some((r) => r.ticker !== t && COVERED.tickers.includes(r.ticker))) {
      assert.ok(PEERS_OF.includes(t), `${key}: names covered ${t}`);
    }
  }
});

test("bundle: the Company page of a read-through ticker shows the covered peer's own rows under rivals, in one batch", async (t) => {
  if (!PEERS_OF.length) return t.skip("no covered peer in the bundle");
  const P = PEERS_OF[0];
  const { entity, reads } = BUNDLE.coveredPeerOf(P);
  const T = reads[0].ticker;
  const ownKey = Object.keys(COVERED.sources).find((k) => COVERED.sources[k] === P);
  const rivalKey = Object.keys(COVERED.counterparty).find((k) => COVERED.counterparty[k].role === "rival" && COVERED.counterparty[k].affects.includes(P));
  const db = new D1();
  const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
  const mine = await addItem(db, { ticker: P, source_key: ownKey, nm_first_seen: ago(1), title: "Synthetic peer release" });
  await addGrade(db, mine, { score: 77 });
  const waiting = await addItem(db, { ticker: P, source_key: ownKey, nm_first_seen: ago(2), title: "Synthetic peer filing" });
  const skipped = await addItem(db, { ticker: P, source_key: ownKey, nm_first_seen: ago(1), state: "skipped", skip_reason: "stale_on_arrival" });
  const rival = rivalKey ? await addItem(db, { ticker: P, source_key: rivalKey, role: "rival", nm_first_seen: ago(1) }) : null;
  if (rival) await addGrade(db, rival, { score: 70 });
  const own = await addItem(db, { ticker: T, source_key: Object.keys(COVERED.sources).find((k) => COVERED.sources[k] === T) ?? "src", nm_first_seen: ago(1) });
  await addGrade(db, own, { score: 66 });

  let batches = 0;
  const spy = { prepare: (sql) => db.prepare(sql), batch: (s) => { batches++; assert.ok(s.length <= 5, "at most five statements"); return db.batch(s); } };
  const page = await companyData({ DB: spy }, T);
  assert.equal(page.error, undefined);
  assert.equal(batches, 1);
  const rivals = page.sections.rivals.rows;
  const row = rivals.find((r) => r.item_id === mine);
  assert.ok(row, "the graded own row is a rival row of T");
  assert.equal(row.ticker, P);
  assert.equal(row.entity_key, entity);
  assert.equal(row.direction, reads[0].direction);
  assert.ok(rivals.some((r) => r.item_id === waiting), "a waiting row shows, as an ungraded aux row of the entity did");
  assert.ok(!rivals.some((r) => r.item_id === skipped));
  if (rival) assert.ok(!rivals.some((r) => r.item_id === rival), "a rival of the peer is not T's");
  // T's own rows are where they were; P's own page is unchanged by T's peers.
  const ownSections = Object.entries(page.sections).filter(([, s]) => (s.rows || []).some((r) => r.item_id === own)).map(([k]) => k);
  assert.ok(!ownSections.includes("rivals"), ownSections.join(","));
  const pPage = await companyData({ DB: db }, P);
  assert.ok(Object.values(pPage.sections).some((s) => (s.rows || []).some((r) => r.item_id === mine)), "P's own page still has its row");
  assert.ok(!pPage.sections.rivals.rows.some((r) => r.item_id === mine), "on P's page it is P's own news, not a rival row");
  // The portal card says which way it reads for T.
  const { companyView } = await import("../worker/src/portal-company.js");
  const view = await companyView({ env: { DB: db }, url: new URL(`https://portal.example.com/p/c/${T}`), auth: { ok: true }, tickers: COVERED.tickers });
  const glyph = reads[0].direction === "-" ? "−" : reads[0].direction;
  assert.ok(String(view.body).includes(`${glyph} for ${T}`), "the read-through badge");
  // Q1P is Q1, text for text, then the peers' part under its own LIMIT; both parts search the ticker index.
  assert.ok(COMPANY_SQL.Q1P.startsWith(`SELECT * FROM (${COMPANY_SQL.Q1})\nUNION ALL\n`));
  assert.match(COMPANY_SQL.Q1P, /i\.ticker IN \(SELECT value FROM json_each\(\?3\)\)/);
  const plan = db.db.prepare(`EXPLAIN QUERY PLAN ${COMPANY_SQL.Q1P}`).all(T, ago(30), JSON.stringify([P])).map((r) => r.detail);
  assert.equal(plan.filter((l) => /SEARCH i USING INDEX idx_items_ticker \(ticker=\? AND nm_first_seen>\?\)/.test(l)).length, 2, plan.join(" | "));
  for (const l of plan) assert.doesNotMatch(l, /^SCAN (items|grades|i|g)\b/, l);
});
