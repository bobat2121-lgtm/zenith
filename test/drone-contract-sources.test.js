// The sources of Dec 27 2026 from intake to a page: the California permit lists, drone contracts of civilian agencies,
// the EU's contract journal, a trade site's contract table and its articles, Electro Optic Systems, a defence outlet, the UK ministry and
// the wider Army xTech. An item whose title names a covered company is on Coverage under it; every other one is on
// Auxiliary under its source, for the names in the source's affects. Made-up titles and links on the catalog's keys.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

hookJsonImports();
const { ingest, routeFor, routeRow, coverageOwner, withNamedTags } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { sourceLabel, glyphKind } = await import("../worker/src/portal-html.js");
const { titleKeyable } = await import("../worker/src/story.js");
const { textClass, noFetch } = await import("../worker/src/text-class.js");
const { isFpdsSource, isOfficialRecord } = await import("../worker/src/records.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;

const iso = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const row = (source_key, title) => ({ source_key, title, url: "https://example.com/x", published: iso(1), first_seen: iso(0), body: "" });

// key, a title that names a covered company and the ticker, a title that names none, the Auxiliary parent.
const CASES = [
  ["cadmv_av_permits", "[AUR] California DMV adds Aurora to its driverless testing list", "AUR", "California DMV updates where Testco may deploy autonomous vehicles", "California DMV AV permits"],
  ["fpds_civil_drones", "[AXON] Test Agency orders $4M from Dedrone Defense: counter-drone sensors", "AXON", "Test Agency orders $4M from Testco: counter-drone sensors", "Civilian drone contracts"],
  ["ted_eu_awards", "[AXON] Test Police awards Axon Public Safety a contract for stun guns", "AXON", "Test Police awards Testco EUR 2 million for drones", "EU contract journal (TED)"],
  ["flightbrief_contracts", "[RCAT] Test Army awards Teal Drones $3 million for small drones", "RCAT", "Test Army awards Testco $3 million for small drones", "FlightBrief"],
  ["flightbrief_news", "[DPRO] Test Army buys 40 scout drones — Testco leads the team (text names Draganfly)", "DPRO", "Test Navy drone tender fails", "FlightBrief"],
  ["eos_news", "[ONDS] Electro Optic Systems (EOS): order won against Sentrycs", "ONDS", "Electro Optic Systems (EOS): $20M order (Australian dollars)", "Electro Optic Systems (EOS, owner of MARSS)"],
  ["resilience_media", "[RCAT] Red Cat wins a drone order in Europe", "RCAT", "Testco raises 50 million euros for interceptor drones", "Resilience Media"],
  ["ukmod_news", "[ONDS] UK Ministry of Defence: Ondas chosen for a drone trial", "ONDS", "UK Ministry of Defence: new powers against hostile drones", "UK Ministry of Defence"],
  ["xtech_announcements", "[PDYN] xTech Test Contest winners: Palladyne", "PDYN", "xTech Test Contest finalists named", "U.S. Army xTech"],
];

test("each new source: a title naming a covered company is Coverage's, any other goes to Auxiliary under its source", async () => {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const env = { DB: zenithDb(), NEWS: news, ROUTE_NAMED: "on" };
  insertNews(news, CASES.flatMap(([key, named, , other], i) => [
    { source_key: key, title: named, url: `https://example.com/${i}/named`, first_seen: iso(0.1), published: iso(1) },
    { source_key: key, title: other, url: `https://example.com/${i}/other`, first_seen: iso(0.1), published: iso(1) },
  ]));
  await ingest(env);
  await ingestAux(env);
  for (const [key, named, ticker, other, parent] of CASES) {
    const [cov] = env.DB.rows("SELECT ticker, state FROM items WHERE source_key = ? AND title = ?", key, named);
    assert.deepEqual([cov?.ticker, cov?.state], [ticker, "pending"], `${key}: ${named}`);
    assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM aux_items WHERE source_key = ? AND title = ?", key, named)[0].n, 0, `${key}: one page only`);
    const [aux] = env.DB.rows("SELECT entity_name, state, affects FROM aux_items WHERE source_key = ? AND title = ?", key, other);
    assert.deepEqual([aux?.entity_name, aux?.state, aux?.affects], [parent, "pending", COVERED.counterparty[key].affects.join(",")], `${key}: ${other}`);
    assert.equal(env.DB.rows("SELECT state FROM items WHERE source_key = ? AND title = ?", key, other)[0].state, "skipped", `${key}: a stub on Coverage`);
  }
});

test("a covered company only the page text names: news-monitor says it in the title, and the item is that company's", async (t) => {
  const { resolve } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const { existsSync } = await import("node:fs");
  const file = resolve(process.env.NEWS_MONITOR_REPO || "../news-monitor-repo", "src/drone-news-names.js");
  if (!existsSync(file)) return t.skip("no news-monitor checkout with the drone news names");
  const { DRONE_NAME_MATCHERS } = await import(pathToFileURL(file).href);
  for (const { ticker, name } of DRONE_NAME_MATCHERS) {
    const said = { ...row("xtech_announcements", `[${ticker}] Test Contest Winners (text names ${name})`), body: "A test page. ".repeat(200) };
    const owner = coverageOwner(said, { on: true });
    assert.deepEqual([routeRow(said, { on: true }).ticker, owner.owns], [ticker, true], ticker);
    assert.equal(coverageOwner({ ...said, title: `[${ticker}] Test Contest Winners` }, { on: true }).owns, false, "the tag alone leaves it on Auxiliary");
  }
});

test("a state permit change found weeks later is still graded on Auxiliary, never dropped as stale", async () => {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const env = { DB: zenithDb(), NEWS: news, ROUTE_NAMED: "on", INTAKE_STALE_LINE: "on" };
  const title = "California DMV permits Testco to deploy autonomous vehicles commercially";
  insertNews(news, [{ source_key: "cadmv_av_permits", title, url: "https://example.com/p", first_seen: iso(0.1), published: iso(49) }]);
  await ingest(env);
  await ingestAux(env);
  assert.deepEqual({ ...env.DB.rows("SELECT state, skip_reason, admit FROM aux_items WHERE title = ?", title)[0] }, { state: "pending", skip_reason: null, admit: "record_late" });
});

test("one deal as an article, a line of the contract table and an official record: each reaches the grader; only the same page read twice is a copy", async () => {
  const deal = (who, tag = "") => [
    ["flightbrief_news", `${tag}Test Army buys 40 scout drones from ${who} — The order is worth $9 million`, "https://flightbrief.news/articles/deal/"],
    ["flightbrief_contracts", `${tag}Test Army awards ${who} $9 million for scout drones`, "https://records.example.com/deal#fb-1"],
    ["fpds_civil_drones", `${tag}Test Army orders $9M from ${who}: scout drones`, "https://www.fpds.gov/x#9700-TEST1-0"],
  ];
  for (const reverse of [false, true]) {
    const news = newsDb();
    news.exec("ALTER TABLE items ADD COLUMN body TEXT");
    const env = { DB: zenithDb(), NEWS: news, ROUTE_NAMED: "on" };
    const rows = [...deal("Testco"), ...deal("Draganfly", "[DPRO] ").map(([k, t, u]) => [k, t, u.replace("deal", "deal2").replace("TEST1", "TEST2")])];
    if (reverse) rows.reverse();
    // The page the site later files under another tag comes from the narrow key as well; a rewrite is a story of its own.
    rows.push(["flightbrief_blue_uas", "Test Army buys 40 scout drones from Testco", "https://flightbrief.news/articles/deal/"],
      ["flightbrief_news", "Test Army cancels its scout drones — Testco loses $9 million", "https://flightbrief.news/articles/deal/#updated-2027-01-05T0000"]);
    insertNews(news, rows.map(([source_key, title, url], i) => ({ source_key, title, url, first_seen: iso(0.2 - i / 100), published: iso(1) })));
    await ingest(env);
    await ingestAux(env);
    const states = (table, where) => env.DB.rows(`SELECT source_key, state, skip_reason FROM ${table} WHERE ${where} ORDER BY source_key, id`).map((r) => [r.source_key, r.state, r.skip_reason]);
    const three = ["flightbrief_contracts", "flightbrief_news", "fpds_civil_drones"].map((k) => [k, "pending", null]);
    assert.deepEqual(states("items", "ticker = 'DPRO' AND title LIKE '[DPRO]%'"), three);
    assert.deepEqual(states("aux_items", "title LIKE '%Testco%'"), [["flightbrief_blue_uas", "skipped", "story_dup"], three[0], three[1], three[1], three[2]]);
  }
});

test("a tag for a covered company outside the source's affects counts only when the title names that company too", () => {
  const cp = COVERED.counterparty.ted_eu_awards;
  assert.equal(cp.affects.includes("DPRO"), false);
  const named = row("ted_eu_awards", "[DPRO] Test Police awards Draganfly EUR 2 million for drones");
  assert.deepEqual([routeRow(named, { on: true }).ticker, coverageOwner(named, { on: true }).owns], ["DPRO", true]);
  assert.equal(routeFor(named, cp).affects, [...cp.affects, "DPRO"].join(","));
  const tagOnly = row("ted_eu_awards", "[DPRO] Test Police awards Testco EUR 2 million for drones");
  assert.equal(coverageOwner(tagOnly, { on: true }).owns, false, "the tag alone leaves it on Auxiliary");
  assert.equal(withNamedTags(tagOnly, cp), cp);
  assert.equal(withNamedTags(row("ted_eu_awards", "Test Police awards Draganfly EUR 2 million"), cp), cp, "no tag, no change");
  // Never a media row, and never a row of a vendor's own award feed.
  assert.equal(withNamedTags(named, { ...cp, role: "media" }).affects, cp.affects);
  const vendor = COVERED.counterparty.fpds_axon;
  assert.equal(withNamedTags({ ...named, source_key: "fpds_axon" }, vendor), vendor);
});

test("the catalog and the card: official records, labels, and no title key for a table of awards", () => {
  for (const key of ["cadmv_av_permits", "fpds_civil_drones", "ted_eu_awards", "ukmod_news"]) assert.equal(isOfficialRecord({ source_key: key, url: "https://example.com/x" }), true, key);
  for (const key of ["flightbrief_contracts", "flightbrief_news"]) assert.equal(isOfficialRecord({ source_key: key, url: "https://example.com/x" }), false, key);
  assert.equal(isFpdsSource("fpds_civil_drones"), false, "asked by words, not one covered vendor's feed");
  assert.equal(isFpdsSource("fpds_axon"), true);
  assert.deepEqual(["fpds_civil_drones", "ted_eu_awards", "flightbrief_contracts", "resilience_media", "flightbrief_news", "cadmv_av_permits"].map((k) => sourceLabel(k, { status: AUX.sources[k].status })),
    ["Federal contracts", "EU contract awards", "Contract awards", "Industry media", "Industry media", "Regulators"]);
  assert.deepEqual([glyphKind("resilience_media", "program"), glyphKind("flightbrief_news", "program"), glyphKind("ted_eu_awards", "program")], ["media", "media", "government"]);
  // A trade site's article is press, never the site's "own release", which would lead a story.
  assert.deepEqual([COVERED.channels.flightbrief_news, textClass({ source_key: "flightbrief_news", url: "https://flightbrief.news/articles/x/" })], [undefined, "press"]);
  assert.equal(titleKeyable(row("flightbrief_contracts", "Test Army awards Testco a contract for small drones (value not given)")), false, "two awards may read the same");
  const eos = { source_key: "eos_news", url: `https://${COVERED.channels.eos_news}/post` };
  assert.deepEqual([textClass(eos), noFetch(eos.url)], ["issuer", true], "its page text is never read");
});
