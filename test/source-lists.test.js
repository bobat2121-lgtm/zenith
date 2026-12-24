// The sources a private copy added by itself (worker/src/source-lists.js), on a running made-up copy: known to the pull and
// to both ingests without a new build, each article in exactly one list, their words on Auxiliary rows only, and what other
// parts copy out of the lists made again. Made-up sources only.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { dropTemp } from "./helpers/copies.js";
import { AGENCY, BUILD, DAY, FILER, MIN, PRESS, addSource, ago, hold, metaOf, pagesTried, placeOf, post, runningCopy, unknownOf } from "./helpers/added.js";
import { gradeAll } from "./helpers/isolation.js";
import { tap } from "./helpers/feed.js";
import { TOKENS, hookJsonImports, request, zenithDb } from "./helpers/worker-env.js";

after(dropTemp);
let built;
before(async () => { built = await BUILD(); });
const start = (o) => runningCopy(built, o);

test("the main Zenith: no statement, no entry, and the lists it was built with", async () => {
  hookJsonImports();
  const { loadAdded, listVersion, claimLastKeys } = await import("../worker/src/source-lists.js");
  const { wideNetKeys } = await import("../worker/src/records.js");
  const COVERED = (await import("../worker/src/covered.json")).default, AUX = (await import("../worker/src/aux-sources.json")).default;
  const was = JSON.stringify([COVERED, AUX]);
  const env = { get DB() { return assert.fail("a statement"); } };
  assert.equal(await loadAdded(env), null);
  assert.equal(await loadAdded(env, { maxAgeMs: 1 }), null);
  assert.equal(listVersion(), 0);
  assert.equal(JSON.stringify([COVERED, AUX]), was);
  assert.deepEqual(claimLastKeys(), wideNetKeys());
  // None of its lists holds an outlet, so no page reads a row in another way than before.
  assert.ok(Object.values(COVERED.counterparty).every((c) => c.role !== "media") && Object.values(AUX.sources).every((s) => s.status !== "media"));
  // A whole request runs no statement on the four tables.
  const { default: worker } = await import("../worker/src/index.js");
  const db = tap(zenithDb());
  await request(worker, { DB: db, ...TOKENS }, "GET", "/v1/feed");
  assert.ok(db.log.length && !db.log.some((s) => /added_sources|source_holders|ask_words/.test(s)));
});

test("a fresh Worker with an added source: nothing is unknown, and each article is in exactly one list under the right name", async () => {
  const c = await start();
  await c.tick();
  assert.equal(unknownOf(c), "0");
  addSource(c); addSource(c, AGENCY); addSource(c, FILER);
  post(c, PRESS.source_key, "Testco wins a radar order");
  post(c, PRESS.source_key, "Nobody Corp wins a radar order");
  post(c, AGENCY.source_key, "Notice of a new airspace rule", { url: "https://transport.example.gov/n/1" });
  post(c, FILER.source_key, "Elsewhere Motors, Inc.: 8-K filed", { url: "https://www.sec.gov/Archives/edgar/data/9876/000987626000001/x.htm" });
  await c.tick();
  assert.equal(unknownOf(c), "0");
  assert.deepEqual(placeOf(c, "Testco wins a radar order"), { coverage: { ticker: "TST", role: "media", state: "pending", reason: null }, aux: null });
  assert.deepEqual(placeOf(c, "Nobody Corp wins a radar order"), { coverage: { ticker: "TST", role: "media", state: "skipped", reason: "not_named" },
    aux: { entity: PRESS.entity, name: PRESS.name, status: "media", state: "pending", reason: null } });
  assert.deepEqual(placeOf(c, "Notice of a new airspace rule").aux, { entity: AGENCY.entity, name: AGENCY.name, status: "program", state: "pending", reason: null });
  assert.deepEqual(placeOf(c, "Elsewhere Motors, Inc.: 8-K filed").aux, { entity: FILER.entity, name: FILER.name, status: "public", state: "pending", reason: null });
  // The entries: never a channel of a covered company.
  const AUX = (await c.imp("source-lists.js")).auxEntry;
  assert.deepEqual([PRESS, AGENCY, FILER].map(AUX), [
    { entity: PRESS.entity, name: PRESS.name, status: "media", lane: "aux_public" },
    { entity: AGENCY.entity, name: AGENCY.name, status: "program", lane: "program", record: true },
    { entity: FILER.entity, name: FILER.name, status: "public", lane: "aux_public", sec: true }]);
});

test("a source the build lists itself keeps the build's entries, and a stopped one keeps its name", async () => {
  const c = await start();
  const press = Object.entries((await c.imp("relations.js")).loadRelations ? JSON.parse(JSON.stringify((await import(`file://${built.dir.replaceAll("\\", "/")}/worker/src/aux-sources.json`)).default.sources)) : {}).find(([, s]) => s.entity === "example_press");
  addSource(c, { ...PRESS, source_key: press[0], name: "Another name" }, { follow: false });
  addSource(c, { ...PRESS, source_key: "src_synold", name: "Syn Old Paper", entity: "syn_old_paper" }, { state: "stopped", follow: false });
  await c.lists.loadAdded(c.env);
  const { auxRoute } = await c.imp("aux-route.js");
  assert.equal(auxRoute(press[0]).entity_name, "Example Trade Press");
  assert.equal(auxRoute("src_synold").entity_name, "Syn Old Paper");
});

test("a read of the added sources that fails: nothing is pulled or taken in, and no position moves", async () => {
  const c = await start();
  addSource(c);
  await c.tick();
  const at = () => JSON.stringify([metaOf(c, "nm_cursor"), metaOf(c, "aux_nm_cursor"), c.dbs.NEWS.rows("SELECT source_key, position FROM mirror_sources ORDER BY source_key"), c.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items")]);
  post(c, PRESS.source_key, "Testco opens a depot");
  const was = at(), real = c.env.DB;
  c.env.DB = { prepare: (sql) => { if (/FROM added_sources/.test(sql)) throw new Error("made-up outage"); return real.prepare(sql); }, batch: (l) => real.batch(l) };
  await c.tick();
  assert.equal(at(), was);
  assert.match(c.dbs.NEWS.rows("SELECT value FROM mirror_meta WHERE key = 'feed_last_error'")[0].value, / added_sources$/);
  // The pull went well and only the ingests cannot read: the article stays above both positions.
  const { feedPull } = await c.imp("feed-pull.js"), { ingest } = await c.imp("ingest.js"), { ingestAux } = await c.imp("auxiliary.js");
  await feedPull({ ...c.env, DB: real });
  await assert.rejects(ingest(c.env), /made-up outage/);
  await assert.rejects(ingestAux(c.env), /made-up outage/);
  assert.equal(JSON.stringify([metaOf(c, "nm_cursor"), metaOf(c, "aux_nm_cursor")]), JSON.stringify(JSON.parse(was).slice(0, 2)));
  // A page goes on with the lists it has.
  assert.equal((await c.fetch("/v1/feed", { token: c.env.APP_TOKEN })).status, 200);
  c.env.DB = real;
  await c.tick();
  assert.equal(placeOf(c, "Testco opens a depot").coverage.state, "pending");
});

test("the copy stopped between asking and storing: a paused source the copy does not know rings nothing", async () => {
  const c = await start();
  addSource(c, PRESS, { state: "paused" });
  c.dbs.DB.exec("DELETE FROM added_sources");
  await c.tick();
  assert.equal(c.dbs.NEWS.rows("SELECT status FROM mirror_sources WHERE source_key = ?", PRESS.source_key)[0].status, "paused");
  assert.equal(unknownOf(c), "0");
  // One that delivers and is not known still does.
  c.feed.DB.exec(`UPDATE subscriptions SET status = 'active' WHERE source_key = '${PRESS.source_key}'`);
  await c.tick();
  assert.equal(unknownOf(c), "1");
});

test("an old read never undoes a newer one", async () => {
  const c = await start(), real = c.env.DB;
  let release;
  const slow = { prepare: (s) => real.prepare(s), batch: async (l) => { const r = await real.batch(l); await new Promise((ok) => { release = ok; }); return r; } };
  const first = c.lists.loadAdded({ ...c.env, DB: slow });
  await new Promise((ok) => setTimeout(ok, 5));
  addSource(c, PRESS, { follow: false });
  await c.lists.loadAdded(c.env);
  release(); await first;
  assert.ok(c.lists.isMediaSource(PRESS.source_key));
});

test("a source added while the Worker runs: every part that copied something out of the lists follows", async () => {
  const c = await start();
  const { inCatalog } = await c.imp("ingest.js"), { entityFor } = await c.imp("ask.js"), { registryNotes } = await c.imp("expansion.js"), { loadRelations } = await c.imp("relations.js");
  const { channelsFor } = await c.imp("company.js"), fire = await c.imp("grader-fire.js");
  await c.tick();
  const rel = await loadRelations(), channels = await channelsFor("TST");
  assert.equal(entityFor("Syn Transport Agency").status, "unknown");
  assert.equal(inCatalog(AGENCY.source_key), false);
  addSource(c); addSource(c, AGENCY);
  await c.tick();
  assert.equal(inCatalog(AGENCY.source_key), true);
  assert.deepEqual(entityFor("Syn Transport Agency"), { entity_key: AGENCY.entity, entity_name: AGENCY.name, status: "program" });
  assert.deepEqual(registryNotes(["Syn Defense Weekly"]).own, [`aux_source:${PRESS.source_key}`]);
  const later = await loadRelations();
  assert.notEqual(later, rel);
  assert.equal(await loadRelations(), later, "and is kept until the lists change again");
  assert.equal(later.sourceClass(AGENCY.source_key), "twin:media");
  assert.notEqual(await channelsFor("TST"), channels);
  assert.deepEqual((await channelsFor("TST")).registers, channels.registers, "an agency is no company's register");
  assert.ok(fire.stateSql().includes(AGENCY.source_key), "its notices start the grader early");
  const db = tap(c.env.DB);
  await fire.graderFireTick({ ...c.env, DB: db, GRADER_FIRE: "dry" });
  assert.ok(db.log.some((s) => s.includes(AGENCY.source_key)), "in the statement that is kept too");
});

test("claims: an added news site after everything else, on both lists; with none waiting, the exact statement of a copy that added nothing", async () => {
  const claims = async (c, path, over = {}) => {
    const db = tap(c.env.DB), was = c.env.DB;
    c.env.DB = db;
    try { return { got: await c.call(path, "GRADER", { limit: 1, ...over }), sql: db.log.filter((s) => /SET state='claimed'/.test(s)) }; } finally { c.env.DB = was; }
  };
  const bare = await start();
  await bare.tick();
  const plain = [await claims(bare, "/v1/queue/claim"), await claims(bare, "/v1/aux/claim")].map((x) => x.sql);

  const c = await start();
  addSource(c); addSource(c, AGENCY);
  await c.tick();
  assert.deepEqual([await claims(c, "/v1/queue/claim"), await claims(c, "/v1/aux/claim")].map((x) => x.sql), plain);
  const kites = c.feed.DB.rows("SELECT source_key FROM subscriptions WHERE origin = 'onboarding'").map((r) => r.source_key);
  const { auxRoute } = await c.imp("aux-route.js");
  const kite = kites.find((k) => auxRoute(k)?.entity_key === "example_kites"), own = kites.find((k) => !auxRoute(k));
  // The added site's articles are the newest, so today's order would take them first.
  post(c, own, "Testco Holdings opens a plant", { first_seen: ago(40 * MIN) });
  post(c, kite, "Example Kites hires a pilot", { first_seen: ago(40 * MIN) });
  post(c, AGENCY.source_key, "Notice of an airspace rule", { first_seen: ago(30 * MIN) });
  post(c, PRESS.source_key, "Testco in the weekly");
  post(c, PRESS.source_key, "Nobody Corp in the weekly");
  await c.tick();
  pagesTried(c);
  const titles = [];
  for (let i = 0; i < 2; i++) titles.push((await claims(c, "/v1/queue/claim")).got.items[0].title);
  assert.deepEqual(titles, ["Testco Holdings opens a plant", "Testco in the weekly"]);
  titles.length = 0;
  for (let i = 0; i < 3; i++) titles.push((await claims(c, "/v1/aux/claim")).got.items[0].title);
  assert.equal(titles[2], "Nobody Corp in the weekly");
  assert.ok(c.lists.isClaimLast(PRESS.source_key) && !c.lists.isClaimLast(AGENCY.source_key));
  const { isWideNetSource } = await c.imp("records.js");
  assert.equal(isWideNetSource(PRESS.source_key), false, "and it is not a wide-net source anywhere else");
});

test("an added site's articles are on Latest whether graded low or not graded yet", async () => {
  const c = await start();
  addSource(c);
  post(c, PRESS.source_key, "Testco sponsors a race");
  await c.tick();
  await gradeAll(c, 25);
  post(c, PRESS.source_key, "Testco opens a museum");
  post(c, PRESS.source_key, "Nobody Corp opens a museum");
  await c.tick();
  const titles = async (path) => JSON.stringify((await c.call(path, "APP")).items.map((i) => i.title));
  const latest = await titles("/v1/feed?limit=50&mode=latest");
  assert.ok(latest.includes("Testco sponsors a race") && latest.includes("Testco opens a museum"), latest);
  assert.ok((await titles("/v1/aux/feed?limit=50&mode=latest")).includes("Nobody Corp opens a museum"));
});

const gradeAux = async (c, over) => {
  const run_id = "syn-run", claim = await c.call("/v1/aux/claim", "GRADER", { run_id, model: "made-up", limit: 50 });
  const r = await c.call("/v1/aux/grades", "GRADER", { claim_id: claim.claim_id, run_id, model: "made-up", grades: claim.items.map((i) => ({ item_id: i.item_id, entity: i.entity_name, score: 82, band: "digest",
    read_source: true, confidence: 0.8, flags: ["reason:material"], reads_through: [], why: "A made-up reason.", headline: i.title, tag: "News", ...over?.(i) })) });
  assert.deepEqual(r.rejected, []);
  return claim.items;
};

test("an article about a stranger is under no company: company page, brief, Industry and Rare finds; one that reads through is under that one only", async () => {
  const c = await start();
  addSource(c); addSource(c, AGENCY);
  post(c, PRESS.source_key, "Nobody Corp buys a harbor");
  post(c, AGENCY.source_key, "A steel duty that hits suppliers", { url: "https://transport.example.gov/n/3" });
  post(c, AGENCY.source_key, "Notice about ferries", { url: "https://transport.example.gov/n/2" });
  await c.tick();
  pagesTried(c);
  const reads = (i) => (/steel/.test(i.title) ? { reads_through: [{ ticker: "TSX", direction: "-", note: "Made-up." }] } : {});
  assert.equal((await gradeAux(c, reads)).length, 3);
  assert.equal(c.dbs.DB.rows("SELECT affects FROM aux_items WHERE title LIKE 'Nobody%'")[0].affects, "TST,TSX", "as it is stored");

  for (const t of ["TST", "TSX"]) {
    const page = JSON.stringify(await c.call(`/v1/company?ticker=${t}`, "APP"));
    assert.ok(!page.includes("Nobody Corp buys") && !page.includes("Notice about ferries"), t);
  }
  const { rareData } = await c.imp("rarity.js");
  const rare = async (ticker) => (await rareData(c.env, { since: ago(DAY), floor: 60, ticker, muted: null })).aux.map((r) => [r.title, r.rarity]).sort();
  assert.deepEqual(await rare(null), [["A steel duty that hits suppliers", "register"], ["Nobody Corp buys a harbor", "original"], ["Notice about ferries", "register"]]);
  assert.deepEqual([await rare("TST"), await rare("TSX")], [[], [["A steel duty that hits suppliers", "register"]]]);

  const { industryView, windowRows } = await c.imp("views.js"), { loadRelations } = await c.imp("relations.js");
  const rel = await loadRelations();
  const rows = await windowRows(c.env, { fromIso: ago(DAY), toIso: ago(-MIN), muted: "(SELECT source_key FROM source_prefs WHERE action = 'mute')", rel });
  const view = industryView(rows, rel, {});
  const titles = (groups) => groups.flatMap((g) => g.items.map((i) => i.title)).sort();
  assert.deepEqual(view.tickers.map((t) => [t.ticker, titles(t.groups)]), [["TST", []], ["TSX", ["A steel duty that hits suppliers"]]]);
  assert.deepEqual(titles(view.sector_wide.groups), ["Nobody Corp buys a harbor", "Notice about ferries"]);

  const { briefSections } = await c.imp("brief-sections.js");
  const brief = await briefSections(c.env, undefined, { from: ago(DAY), to: ago(-MIN) });
  const tagged = Object.fromEntries((brief.industry.items ?? brief.industry).map((e) => [e.headline ?? e.title, (e.tickers || []).join()]));
  assert.deepEqual([tagged["Nobody Corp buys a harbor"], tagged["Notice about ferries"], tagged["A steel duty that hits suppliers"]], ["", "", "TSX"]);
});

test("words: an article without them goes to Coverage when it names a covered company, else it is left out on Auxiliary and counted", async () => {
  const c = await start();
  addSource(c, PRESS, { holders: { 7: ["radar order"] } });
  post(c, PRESS.source_key, "Testco hires a cook");
  post(c, PRESS.source_key, "Nobody Corp hires a cook");
  post(c, PRESS.source_key, "Nobody Corp books a radar order");
  post(c, PRESS.source_key, "Nobody Corp in brief", { body: "In the text only: two radar orders." });
  await c.tick();
  assert.equal(placeOf(c, "Testco hires a cook").coverage.state, "pending");
  assert.deepEqual(["Nobody Corp hires a cook", "Nobody Corp books a radar order", "Nobody Corp in brief"].map((t) => { const { state, reason } = placeOf(c, t).aux; return [state, reason]; }),
    [["skipped", "own_words"], ["pending", null], ["pending", null]]);
  const left = await c.call("/v1/left-out?kind=aux", "APP");
  assert.equal(left.counts.own_words, 1);
  assert.deepEqual(left.items.map((i) => [i.title, i.skip_reason, i.gradeable]), [["Nobody Corp hires a cook", "own_words", true]]);
});

test("words on a source that only the Auxiliary list knows: an article that names a covered company is taken without them", async () => {
  const c = await start(), { requeueWords } = await c.imp("added-upkeep.js"), { auxRoute } = await c.imp("aux-route.js");
  const kite = c.feed.DB.rows("SELECT source_key FROM subscriptions WHERE origin = 'onboarding'").map((r) => r.source_key).find((k) => auxRoute(k)?.entity_key === "example_kites");
  assert.equal(c.lists.isMediaSource(kite), false);
  hold(c, kite, { 0: ["radar order"] });
  post(c, kite, "Testco opens a pier");
  post(c, kite, "Example Kites in brief", { body: "In the text only: a pier for Testco." });
  post(c, kite, "Example Kites hires a cook");
  await c.tick();
  const reasons = () => ["Testco opens a pier", "Example Kites in brief", "Example Kites hires a cook"].map((t) => { const p = placeOf(c, t); return [p.coverage, p.aux.state, p.aux.reason]; });
  assert.deepEqual(reasons(), [[null, "pending", null], [null, "pending", null], [null, "skipped", "own_words"]]);
  // One that was left out before goes back at the next change of words.
  c.dbs.DB.exec("UPDATE aux_items SET state = 'skipped', skip_reason = 'own_words' WHERE title = 'Testco opens a pier'");
  assert.equal(await requeueWords(c.env, kite), 1);
  assert.equal(reasons()[0][1], "pending");
});

test("a source added while an ingest is under way: its articles wait for the next one, on both lists", async () => {
  for (const [file, run, title] of [["ingest.js", "ingest", "Testco wins the race"], ["auxiliary.js", "ingestAux", "Nobody Corp wins the race"]]) {
    const c = await start(), module = await c.imp(file), real = c.env.DB;
    await c.tick();
    const cursors = () => [Number(metaOf(c, "nm_cursor")), Number(metaOf(c, "aux_nm_cursor"))], was = cursors();
    // Right after the list was read, another Worker adds the source and stores its first article.
    let done = false;
    const DB = { prepare: (s) => real.prepare(s), batch: async (l) => {
      const r = await real.batch(l);
      if (!done) {
        done = true;
        addSource(c);
        c.dbs.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, published, first_seen) VALUES (900001, ?, 'https://weekly.example.net/race', ?, ?, ?)").run(PRESS.source_key, title, ago(MIN), ago(MIN));
      }
      return r;
    } };
    await module[run]({ ...c.env, DB });
    assert.ok(done);
    assert.deepEqual([placeOf(c, title), cursors()], [{ coverage: null, aux: null }, was], run);
    await c.tick();
    assert.equal(placeOf(c, title)[run === "ingest" ? "coverage" : "aux"].state, "pending", run);
  }
});

test("words only ever add: one holder without words takes everything, for a source of the first list too", async () => {
  const c = await start();
  const press = c.feed.DB.rows("SELECT source_key FROM subscriptions WHERE terms_json IS NULL AND lane = 'aux_private'")[0].source_key;
  hold(c, press, { 0: [], 7: ["radar order"] });
  addSource(c, PRESS, { holders: { 7: ["radar order"], 8: ["ferry"] } });
  const left = (key, title) => c.lists.missesWords({ source_key: key, title, body: null });
  await c.lists.loadAdded(c.env);
  assert.equal(left(press, "A cook is hired"), false);
  assert.deepEqual(["A cook is hired", "A new ferry", "A radar order"].map((t) => left(PRESS.source_key, t)), [true, false, false]);
  // The first list narrowed by its owner; a holder that takes everything; a word taken back; every holder gone.
  c.dbs.DB.exec(`INSERT INTO ask_words (source_key, word, request_id) VALUES ('${press}', 'kite', 0)`);
  hold(c, PRESS.source_key, { 9: [] });
  await c.lists.loadAdded(c.env);
  assert.deepEqual([left(press, "A cook is hired"), left(press, "A kite"), left(PRESS.source_key, "A cook is hired")], [true, false, false]);
  c.dbs.DB.exec(`UPDATE source_holders SET released_at = 'x' WHERE source_key = '${PRESS.source_key}' AND request_id = 9; UPDATE ask_words SET removed_at = 'x' WHERE word = 'ferry'`);
  await c.lists.loadAdded(c.env);
  assert.equal(left(PRESS.source_key, "A cook is hired"), false, "request 8 has no word left, so it takes everything");
  c.dbs.DB.exec(`UPDATE source_holders SET released_at = 'x' WHERE source_key = '${PRESS.source_key}'`);
  await c.lists.loadAdded(c.env);
  assert.equal(left(PRESS.source_key, "A cook is hired"), false);
});
