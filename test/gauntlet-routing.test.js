// Gauntlets for unmanned systems on their pages: the NSTXL sources and the Drone Dominance announcements in the catalog
// (all coverage_program, so an opening or a start that names no covered company is Coverage's own item; the Drone
// Dominance vendor lists are not), what their first poll and their later rows become, what happens to the announcements
// Auxiliary already holds,
// and floor:new_challenge given once at a gauntlet's opening and once at its start (core.md 4.2.5, auxiliary.md
// section 3), also for a product line no covered company sells. Titles, dates and URLs are made up.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { default: COVERED } = await import("../worker/src/covered.json");
const { default: AUX } = await import("../worker/src/aux-sources.json");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");

const LIST = "nstxl_opportunities", PHASES = "nstxl_drone_dominance";
const NEWS_PAGE = "dronedominance", VENDORS = "dronedominance_lists";
const DD_AFFECTS = ["RCAT", "DPRO", "PUSA", "UMAC", "ONDS"];
const AFFECTS = COVERED.counterparty.diu_solicitations_unmanned.affects;
const PAGE = "https://example.com/opportunity/synthetic-gauntlets/";
const HOUR = 3_600_000, DAY = 24 * HOUR;
const at = (ms) => new Date(Date.now() - ms).toISOString();
const newEnv = () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ROUTE_NAMED: "on", ...TOKENS };
  env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
  return env;
};
const run = async (env) => { await ingest(env); await ingestAux(env); };
const rows = (env, sql) => env.DB.rows(sql).map((x) => ({ ...x }));
const get = async (env, path, role = "grader") => {
  const r = await request(worker, env, "GET", path, { role });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const BODY = "NSTXL opportunity: Synthetic Reef Gauntlet\nStatus on NSTXL's list: open\nMakers of underwater drones run their vehicles against each other over a set course. Entries are taken through the synthetic portal until the closing date, and the best teams are offered orders.";
const FLOOR = ["reason:material", "floor:new_challenge"];
const grade = (item_id, over = {}) => ({ item_id, score: 70, why: "Synthetic gauntlet for underwater drones opened for entries.", read_source: true, confidence: 0.8,
  rung: "permission", event_type: "pre_award", status: "pre_award", flags: FLOOR, ...over });
const post = (env, grades) => request(worker, env, "POST", "/v1/grades", { role: "admin", body: { grades } });
const submit = async (env, grades) => { const r = await post(env, grades); assert.equal(r.body.accepted, grades.length, JSON.stringify(r.body)); };

test("the catalog carries both NSTXL sources as DIU's unmanned list is: program channels for the drone and autonomy names, unnamed items on Coverage", () => {
  for (const k of [LIST, PHASES]) {
    assert.deepEqual(COVERED.counterparty[k], { role: "program", affects: AFFECTS, coverage_program: true }, k);
    assert.equal(AUX.sources[k].status, "program", k);
    assert.equal(AUX.sources[k].coverage_program, true, k);
    assert.equal(AUX.sources[k].coverage_subject, undefined, `${k}: the consortium's own page, not a filtered feed`);
  }
  assert.deepEqual(AFFECTS, ["RCAT", "PUSA", "UMAC", "DPRO", "ONDS", "AXON", "PDYN"]);
});

test("the catalog: Drone Dominance announcements are a program channel for the five drone names, unnamed items on Coverage; its vendor lists are not", () => {
  assert.deepEqual(COVERED.counterparty[NEWS_PAGE], { role: "program", affects: DD_AFFECTS, coverage_program: true });
  assert.equal(AUX.sources[NEWS_PAGE].coverage_program, true);
  assert.deepEqual(COVERED.counterparty[VENDORS], { role: "program", affects: DD_AFFECTS });
  assert.equal(AUX.sources[VENDORS].coverage_program, undefined);
  assert.equal(AUX.sources[NEWS_PAGE].entity, AUX.sources[VENDORS].entity, "one name on Auxiliary for the rows it already holds and the list rows to come");
});

test("ingest: a Drone Dominance announcement that names no company is Coverage's only, and takes the floor and a grade per ticker; a list row that names none is Auxiliary's only", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: NEWS_PAGE, title: "Synthetic Gauntlet is ready to begin", url: "https://example.com/n/1", published: at(2 * HOUR), first_seen: at(HOUR), body: "The first day of trials is today." },
    { source_key: VENDORS, title: "Synthetic vendor list updated", url: "https://example.com/n/2", published: at(2 * HOUR), first_seen: at(HOUR) },
  ]);
  await run(env);
  assert.deepEqual(rows(env, "SELECT source_key, ticker, role, affects, state, skip_reason, admit FROM items ORDER BY id"), [
    { source_key: NEWS_PAGE, ticker: "RCAT", role: "program", affects: DD_AFFECTS.join(","), state: "pending", skip_reason: null, admit: null },
    { source_key: VENDORS, ticker: "RCAT", role: "program", affects: DD_AFFECTS.join(","), state: "skipped", skip_reason: "not_named", admit: null },
  ]);
  assert.deepEqual(rows(env, "SELECT source_key, state, coverage_subject, affects FROM aux_items"), [{ source_key: VENDORS, state: "pending", coverage_subject: 1, affects: DD_AFFECTS.join(",") }]);
  const id = rows(env, "SELECT id FROM items WHERE state = 'pending'")[0].id;
  await submit(env, [grade(id, { why: "The synthetic gauntlet's trials began." }), ...DD_AFFECTS.slice(1).map((t) => grade(`${id}#${t}`, { score: 62, band: "borderline", flags: ["reason:material"] }))]);
  const card = (await get(env, "/v1/feed?min_score=70", "app")).items[0];
  assert.deepEqual([card.item_id, card.score, card.grade_ticker], [id, 70, "RCAT"]);
});

test("announcements stored before the page became program news stay on Auxiliary, graded or waiting, and are never stored again on Coverage", async () => {
  const env = newEnv();
  const cp = COVERED.counterparty[NEWS_PAGE], now = { ...cp };
  const row = (n, ms) => ({ source_key: NEWS_PAGE, title: `Synthetic announcement ${n}`, url: `https://example.com/s/${n}`, published: at(ms + HOUR), first_seen: at(ms), body: "The first day of trials is today." });
  try {
    // The catalog as it was: four tickers, the name gate.
    delete cp.coverage_program;
    cp.affects = DD_AFFECTS.slice(0, 4);
    insertNews(env.NEWS, [row(1, 2 * DAY), row(2, DAY)]);
    await run(env);
    insertNews(env.NEWS, [row(3, 2 * HOUR)]);
    await ingest(env); // the catalog changes between Coverage's ingest and Auxiliary's
  } finally {
    Object.assign(cp, now);
  }
  const [first] = rows(env, "SELECT id FROM aux_items ORDER BY id").map((x) => x.id);
  const g = { item_id: first, entity: "Drone Dominance", score: 70, band: "digest", event_type: "program", why: "The synthetic gauntlet's trials began.", reads_through: [], flags: FLOOR, confidence: 0.8, read_source: true };
  assert.equal((await request(worker, env, "POST", "/v1/aux/grades", { role: "admin", body: { run_id: "syn-run", grades: [g] } })).body.accepted, 1);

  insertNews(env.NEWS, [row(4, HOUR)]);
  await run(env);
  await run(env);
  const cov = rows(env, "SELECT title, state, skip_reason, affects FROM items ORDER BY id");
  assert.deepEqual(cov.map((x) => [x.title.slice(-1), x.state, x.skip_reason]), [["1", "skipped", "not_named"], ["2", "skipped", "not_named"], ["3", "skipped", "not_named"], ["4", "pending", null]],
    "only the new announcement waits on Coverage: no look back");
  assert.equal(cov[3].affects, DD_AFFECTS.join(","));
  const aux = rows(env, "SELECT title, state, affects FROM aux_items ORDER BY id");
  assert.deepEqual(aux.map((x) => [x.title.slice(-1), x.state]), [["1", "graded"], ["2", "pending"], ["3", "pending"]], "the row between the two ingests is not lost, and the new one has no copy here");
  // Still readable: the graded card and the grader's look-back; the waiting ones are claimed as before.
  assert.deepEqual((await get(env, "/v1/aux/feed?min_score=70", "app")).items.map((i) => [i.item_id, i.score, i.entity]), [[first, 70, "Drone Dominance"]]);
  assert.deepEqual((await get(env, "/v1/aux/recent?floor=new_challenge&days=60")).items.map((i) => i.item_id), [first]);
  env.DB.exec(`UPDATE aux_items SET ingested_at = '${at(HOUR)}'`); // past the short wait for the page's text
  const claim = (await request(worker, env, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 10 } })).body;
  assert.deepEqual(claim.items.map((i) => [i.title.slice(-1), i.coverage_subject]).sort(), [["2", true], ["3", true]]);
  assert.equal((await get(env, "/v1/feed", "app")).items.some((i) => /announcement [123]$/.test(i.title)), false);
});

test("ingest: what the pages hold on the first poll is history on both; a later opening, a card that opens and a second phase of one page are each Coverage's own fresh item", async () => {
  const env = newEnv();
  const seen = at(3 * DAY);
  insertNews(env.NEWS, [
    ...[1, 2, 3, 4, 5, 6].map((n) => ({ source_key: LIST, seed: true, title: `NSTXL opportunity (awarded): Synthetic Drone Prototype ${n}`, url: `https://example.com/opportunity/old-${n}/`, published: null, first_seen: seen, body: BODY })),
    ...[1, 2, 3, 4, 5].map((n) => ({ source_key: PHASES, seed: true, title: `NSTXL Drone Dominance opening: Phase ${n}, released 2026-0${n}-02, closed 2026-0${n}-16`, url: `${PAGE}#phase-${n}@2026-0${n}-02`,
      published: at((200 - 20 * n) * DAY), first_seen: seen, body: BODY })),
  ]);
  await run(env);
  assert.deepEqual(rows(env, "SELECT DISTINCT state, skip_reason FROM items"), [{ state: "skipped", skip_reason: "archive_seed" }], "nothing of the first poll waits for a grade");
  insertNews(env.NEWS, [
    { source_key: LIST, title: "NSTXL coming soon: Synthetic Reef Gauntlet", url: "https://example.com/opportunity/reef/", published: at(2 * DAY), first_seen: at(2 * DAY), body: BODY },
    { source_key: LIST, title: "NSTXL opening: Synthetic Reef Gauntlet", url: "https://example.com/opportunity/reef/#open", published: at(2 * HOUR), first_seen: at(2 * HOUR), body: BODY },
    { source_key: PHASES, title: "NSTXL Drone Dominance opening: Phase 6, released 2099-01-04, closes 2099-01-31", url: `${PAGE}#phase-6@2099-01-04`, published: at(3 * HOUR), first_seen: at(HOUR), body: BODY },
    { source_key: PHASES, title: "NSTXL Drone Dominance opening: Ground Drones, released 2099-01-04, closes 2099-01-31", url: `${PAGE}#ground-drones@2099-01-04`, published: at(3 * HOUR), first_seen: at(HOUR), body: BODY },
  ]);
  await run(env);
  const fresh = rows(env, "SELECT source_key, ticker, role, affects, admit, excerpt_fallback, url FROM items WHERE state = 'pending' ORDER BY id");
  assert.deepEqual(fresh.map((x) => [x.source_key, x.url.split("/").pop()]), [[LIST, ""], [LIST, "#open"], [PHASES, "#phase-6@2099-01-04"], [PHASES, "#ground-drones@2099-01-04"]],
    "the address keeps its fragment, so one page gives an item per opening");
  for (const x of fresh) assert.deepEqual([x.ticker, x.role, x.affects, x.admit, /Entries are taken/.test(x.excerpt_fallback)], ["RCAT", "program", AFFECTS.join(","), null, true], x.url);
  assert.equal(rows(env, "SELECT id FROM aux_items").length, 0, "Coverage holds the only copy");
});

test("Coverage: a gauntlet no covered company sells shows at 70 at its opening and again at its start, under two sources and two tickers; a later copy of the start is a duplicate", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [
    { source_key: LIST, title: "NSTXL opening: Synthetic Reef Gauntlet", url: "https://example.com/g/1", published: at(28 * DAY), first_seen: at(28 * DAY), body: BODY },
    { source_key: "pn_defensescoop", title: "[PDYN] Trials begin at the Synthetic Reef Gauntlet", url: "https://example.com/g/2", published: at(5 * HOUR), first_seen: at(4 * HOUR), body: "Underwater drones entered the water today at the first day of the synthetic gauntlet." },
    { source_key: "pn_wargov_releases", title: "[RCAT/PUSA] Synthetic office kicks off Reef Gauntlet", url: "https://example.com/g/3", published: at(2 * HOUR), first_seen: at(HOUR), body: "The synthetic gauntlet for underwater drones started." },
  ]);
  await run(env);
  const items = rows(env, "SELECT id, ticker FROM items WHERE state = 'pending' ORDER BY id");
  assert.deepEqual(items.map((x) => x.ticker), ["RCAT", "PDYN", "RCAT"]);
  const [opening, start, copy] = items.map((x) => x.id);
  const listed = async () => (await get(env, "/v1/recent?floor=new_challenge&days=60")).items.map((i) => i.item_id).sort((a, b) => a - b);
  // The row's sheet calls the line out of scope: that never holds the flagged grade under the floor.
  assert.match(JSON.stringify((await post(env, [grade(opening, { score: 10, flags: ["reason:out_of_scope", "floor:new_challenge"] })])).body.rejected), /below floor:new_challenge/);
  await submit(env, [grade(opening)]);
  assert.deepEqual(await listed(), [opening], "the look-back before the start shows the opening, four weeks old");
  await submit(env, [grade(start, { why: "The synthetic gauntlet's trials for underwater drones began." })]);
  assert.deepEqual(await listed(), [opening, start]);
  await submit(env, [grade(copy, { score: null, band: "duplicate", flags: ["reason:duplicate", `dup_of:${start}`], dup_of: String(start) })]);
  assert.deepEqual(await listed(), [opening, start], "once per milestone");
  const shown = (await get(env, "/v1/feed?min_score=70", "app")).items.map((i) => [i.item_id, i.score]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(shown, [[opening, 70], [start, 70]]);
});

test("Coverage: company grades sit beside the item's own 70 and never lower what shows", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [{ source_key: LIST, title: "NSTXL opening: Synthetic Swarm Gauntlet", url: "https://example.com/h/1", published: at(2 * HOUR), first_seen: at(HOUR), body: BODY }]);
  await run(env);
  const id = rows(env, "SELECT id FROM items WHERE state = 'pending'")[0].id;
  await submit(env, [grade(id), grade(`${id}#PDYN`, { score: 62, band: "borderline", flags: ["reason:material"] })]);
  const card = (await get(env, "/v1/feed?min_score=70", "app")).items[0];
  assert.deepEqual([card.item_id, card.score, card.grade_ticker, card.also], [id, 70, "RCAT", "PDYN:62"]);
});

test("Auxiliary: a start seen only on a program page that is not coverage_program takes the same floor there", async () => {
  const env = newEnv();
  insertNews(env.NEWS, [{ source_key: VENDORS, title: "Synthetic Gauntlet is ready to begin", url: "https://example.com/i/1", published: at(2 * HOUR), first_seen: at(HOUR), body: "The first day of trials is today." }]);
  await run(env);
  assert.equal(rows(env, "SELECT id FROM items WHERE state = 'pending'").length, 0, "it names no covered company");
  const item_id = rows(env, "SELECT id FROM aux_items WHERE state = 'pending'")[0].id;
  const g = (over) => request(worker, env, "POST", "/v1/aux/grades", { role: "admin", body: { run_id: "syn-run", grades: [{ item_id, entity: "Drone Dominance", score: 70, band: "digest", event_type: "program",
    why: "The synthetic gauntlet's trials began.", reads_through: [], flags: FLOOR, confidence: 0.8, read_source: true, ...over }] } });
  assert.match((await g({ score: 30, band: "reject", flags: ["reason:noise", "floor:new_challenge"] })).body.rejected[0].error, /is not a U\.S\. gauntlet for unmanned or autonomous systems opening for entries or starting/);
  assert.equal((await g({})).body.accepted, 1);
  assert.deepEqual((await get(env, "/v1/aux/recent?floor=new_challenge&days=60")).items.map((i) => [i.item_id, i.score]), [[item_id, 70]]);
});
