// One list of sources gives a private copy its pool rows, its subscriptions and its catalog. Made-up sources on
// example.com; the rows of each kind also go through the Worker's real ingest (test/copy-pages.test.js).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LANES, isLane } from "../scripts/copy/lanes.mjs";
import { sourceKey, canonicalConfig, canonicalEndpoint } from "../scripts/copy/source-key.mjs";
import { buildSources, looseBeside, main, requireClosed } from "../scripts/copy/gen-sources.mjs";
import { RELEASE_SITES } from "../worker/src/release-sites.js";
import { hookJsonImports } from "./helpers/worker-env.js";
import { REPO, START, copyFolder, dropTemp, editJson } from "./helpers/copies.js";

hookJsonImports();
const { textClass, WIRE_SERVICES } = await import("../worker/src/text-class.js");
after(dropTemp);
const fixture = (copy) => JSON.parse(readFileSync(join(REPO, "test", "fixtures", "copies", copy, "sources.json"), "utf8")).rows;
const accounts = (copy) => JSON.parse(readFileSync(join(REPO, "test", "fixtures", "copies", copy, "rubric", "key-accounts.json"), "utf8"));
const built = (copy = "a00", rows = fixture(copy)) => buildSources({ copy, rows, keyAccounts: accounts(copy), start: START });

test("source key: the same words for the same source, whatever the order of its config or the form of its address", () => {
  assert.equal(sourceKey({ adapter: "rss", endpoint: "https://ir.example.com/feed.xml", config: {} }), "src_7848e97e4993");
  assert.equal(sourceKey({ adapter: "html", endpoint: "https://example.com/news", config: { linkPrefix: "https://example.com/news/", minItems: 1 } }), "src_6430aa1b5146");
  assert.equal(sourceKey({ adapter: "html", endpoint: "HTTPS://Example.com:443/news#top", config: { minItems: 1, linkPrefix: "https://example.com/news/" } }), "src_6430aa1b5146");
  for (const cik of ["0000001234", "1234", 1234, " 1234 "]) assert.equal(sourceKey({ adapter: "edgar", endpoint: "", config: { cik } }), "edgar_1234");
  assert.deepEqual(canonicalConfig({ adapter: "edgar", config: { cik: 1234, forms: ["8-K"] } }), { cik: "0000001234" });
  assert.equal(canonicalEndpoint({ adapter: "edgar", endpoint: "https://example.com" }), "");
  for (const cik of ["", "0", "12345678901", "x", null, 1.5]) assert.throws(() => sourceKey({ adapter: "edgar", config: { cik } }), /cik/);
  for (const endpoint of ["", "example.com", "http://example.com/a", "ftp://example.com/a", null]) assert.throws(() => sourceKey({ adapter: "rss", endpoint, config: {} }), /endpoint/);
});

test("lanes: how often each polls and what one subscription costs an hour", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(LANES).map(([k, v]) => [k, [v.minutes, v.charge]])), {
    covered_release: [2, 30], covered_wire: [1, 60], covered_sec: [2, 1], aux_fast: [2, 30], program: [15, 4], aux_public: [60, 1], aux_private: [120, 0.5] });
  for (const [k, v] of Object.entries(LANES)) if (k !== "covered_sec") assert.equal(v.charge, 60 / v.minutes, k);
  assert.ok(isLane("program") && !isLane("toString") && !isLane(null));
});

test("sources: each kind of row lands where the Worker reads it", () => {
  const { catalog, rivals, tickers, poolRows } = built();
  const key = (entity, adapter) => poolRows.find((r) => r.entity === entity && (!adapter || r.adapter === adapter)).key;
  const cov = catalog["covered.json"], aux = catalog["aux-sources.json"].sources;
  assert.deepEqual(tickers, ["TST", "TSX"]);
  assert.deepEqual(cov.tickers, tickers);
  assert.equal(cov.sources.edgar_1234, "TST");
  assert.deepEqual(cov.counterparty[key("example_toboggans")], { role: "rival", affects: ["TST"] });
  assert.deepEqual(cov.counterparty[key("harbor_program")], { role: "program", affects: ["TST", "TSX"], coverage_program: true });
  assert.deepEqual(aux[key("harbor_program")], { entity: "harbor_program", name: "Example Harbor Program", status: "program", lane: "program", coverage_subject: true, affects: ["TST", "TSX"], record: true, coverage_program: true });
  assert.deepEqual(aux[key("example_press")], { entity: "example_press", name: "Example Trade Press", status: "media", lane: "aux_public", coverage_subject: true, affects: ["TST"] });
  assert.deepEqual(aux.edgar_5678, { entity: "digit_robotics", name: "Digit Robotics", status: "public", lane: "aux_public", sec: true, record: true });
  assert.equal(aux[key("example_toboggans")].coverage_subject, undefined, "a company's own feed is never about a covered name by itself");
  assert.ok(!cov.counterparty[key("example_kites")] && aux[key("example_kites")], "a row that affects no one is auxiliary only");
  assert.ok(!cov.counterparty[key("standards_board")] && aux[key("standards_board")], "so is such a program");
  assert.deepEqual(rivals, { TST: [key("example_toboggans")], TSX: ["edgar_5678"] });
  assert.deepEqual(catalog["grader-priority.json"].sources, [key("example_port")]);
  assert.deepEqual([catalog["grader-priority.json"].entities, catalog["segments.json"], cov.records, cov.holdings], [[], { ai_apps: [] }, [], {}]);
  assert.deepEqual([catalog["site-sources.json"].sites, catalog["site-sources.json"].probes, catalog["aux-sources.json"].exclude], [{}, {}, {}]);
  assert.ok(cov.channels[key("example_toboggans")] && !cov.channels[key("example_press")] && !cov.channels[key("harbor_program")] && !cov.channels.edgar_1234);
  assert.deepEqual(cov.media_accounts, { TST: ["Harbor Robot Program"] });
});

test("sources: every catalog key has one pool row and one subscription, and the reverse", () => {
  for (const copy of ["a00", "a99"]) {
    const { poolRows, subscriptions, catalog } = built(copy);
    const keys = poolRows.map((r) => r.key);
    assert.deepEqual([...Object.keys(catalog["covered.json"].sources), ...Object.keys(catalog["aux-sources.json"].sources)].sort(), keys);
    assert.deepEqual(subscriptions.map((s) => s.source_key), keys);
    assert.equal(keys.length, fixture(copy).length, "no row is dropped");
    for (const [i, s] of subscriptions.entries()) {
      assert.deepEqual(Object.keys(s), ["copy_id", "source_key", "lane", "start_at", "subscribed_at", "terms", "polls_per_hour", "origin", "status"]);
      assert.deepEqual([s.copy_id, s.lane, s.start_at, s.subscribed_at, s.polls_per_hour, s.status], [copy, poolRows[i].lane, "2026-12-01T12:00:00.000Z", START, LANES[s.lane].charge, "active"]);
      assert.deepEqual(Object.keys(poolRows[i]), ["key", "adapter", "endpoint", "config", "name", "entity", "ticker", "lane", "origin", "insider_buys"]);
      assert.equal(sourceKey(poolRows[i]), poolRows[i].key);
    }
  }
  // Both copies cover TST: the same two sources, one key each.
  const shared = built("a00").poolRows.map((r) => r.key).filter((k) => built("a99").poolRows.some((r) => r.key === k));
  assert.equal(shared.length, 3);
});

test("sources: the catalog has the fields of the main one, and nothing of its sources or companies", () => {
  const main = (f) => JSON.parse(readFileSync(join(REPO, "worker", "src", f), "utf8"));
  const { catalog } = built();
  // register_groups is there only with at least one group, and no pool source has one.
  const keysOf = (o) => Object.keys(o).filter((k) => k !== "register_groups").sort();
  for (const [f, mine] of Object.entries(catalog)) assert.deepEqual(keysOf(mine), keysOf(main(f)), f);
  const fields = new Set(Object.values(main("aux-sources.json").sources).flatMap((s) => Object.keys(s)));
  for (const s of Object.values(catalog["aux-sources.json"].sources)) for (const k of Object.keys(s)) assert.ok(fields.has(k), k);
  const text = JSON.stringify(catalog);
  const theirs = new Set([...Object.keys(main("covered.json").sources), ...Object.keys(main("aux-sources.json").sources), ...main("covered.json").tickers]);
  assert.ok(theirs.size > 100);
  for (const k of theirs) assert.ok(!text.includes(`"${k}"`), k);
});

test("sources: the order of the list changes nothing", () => {
  assert.deepEqual(built("a00", fixture("a00").reverse()), built("a00"));
});

test("sources: a row that cannot be used stops the build, with its number and the reason", () => {
  const COV = 1, RIVAL = 4, PORT = 5, KITES = 8, PROGRAM = 9; // rows of a00
  const cases = [
    [(r) => r.push({ ...r[COV] }), /row 12 .* same source as row 2/],
    [(r) => { r[RIVAL].role = "friend"; }, /row 5 .* role must be one of/],
    [(r) => { r[RIVAL].lane = "fast"; }, /lane must be one of/],
    [(r) => { r[RIVAL].role = null; }, /has affects but no role/],
    [(r) => { r[KITES].role = "rival"; }, /has a role but affects no one/],
    [(r) => { r[PORT].affects = ["TST", "TSQ"]; }, /affects TSQ, which is not covered/],
    [(r) => { r[PORT].affects = ["TST", "TST"]; }, /names a ticker twice/],
    [(r) => { r[PORT].lane = "covered_release"; }, /for the covered list only/],
    [(r) => { r[COV].lane = "covered_sec"; }, /SEC rows only/],
    [(r) => { r[COV].ticker = null; }, /covered list with no ticker/],
    [(r) => { r[COV].ticker = "0700.HK"; }, /starts with a digit/],
    [(r) => { r[COV].affects = ["TST"]; }, /must be empty/],
    [(r) => { r[COV].name = "Testco"; }, /calls testco "Testco", and row 1 calls it "Testco Holdings, Inc\."/],
    [(r) => { r[KITES].entity = "Example Kites"; }, /entity must be a key/],
    [(r) => { r[PROGRAM].role = "customer"; }, /its role is program/],
    [(r) => { r[KITES].endpoint = "http://kites.example.com/feed"; }, /https/],
    [(r) => { r[KITES].adapter = "imap"; }, /adapter must be one of/],
    [(r) => { r[KITES].note = "x"; }, /a field nobody reads: note/],
    [(r) => { delete r[KITES].affects; }, /affects must be a list/],
    [(r) => { r[0].config = {}; }, /cik/],
    [(r) => { r[KITES].terms = []; }, /terms must be/],
    [(r) => { r[0].insider_buys = "1"; }, /row 1 .* insider_buys must be 0 or 1/],
    [(r) => { r[COV].insider_buys = 1; }, /row 2 .* covered company's SEC row only/],
    [(r) => { r[7].insider_buys = 0; }, /row 8 .* covered company's SEC row only/],
    [(r) => { r.push(null); }, /row 12 .*not an object/],
    // A covered company's second feed on another list: it would be graded on Auxiliary and never reach Coverage.
    [(r) => { r[KITES].ticker = "TST"; }, /row 9 .* on the aux list with ticker TST, which is covered/],
    [(r) => { r[PROGRAM].ticker = "TSX"; }, /row 10 .* on the program list with ticker TSX, which is covered/],
    [(r) => { Object.assign(r[KITES], { name: r[COV].name, entity: "testco" }); }, /row 9 .* on the aux list as testco, which is a covered company/],
  ];
  for (const [change, re] of cases) {
    const rows = fixture("a00");
    change(rows);
    assert.throws(() => built("a00", rows), re, String(re));
  }
  assert.throws(() => buildSources({ copy: "a00", rows: undefined }), /rows/);
});

test("gen-sources: writes the two files, needs --start, and an added source keeps the others' dates", () => {
  const folder = copyFolder("a00", { sources: false });
  const lines = [];
  const run = (...more) => main(["--copy=a00", `--folder=${folder}`, ...more], { log: (l) => lines.push(l) });
  assert.throws(() => run(), /--start/);
  assert.throws(() => run("--start=yesterday"), /ISO time/);
  run(`--start=${START}`);
  const read = (f) => JSON.parse(readFileSync(join(folder, "out", f), "utf8"));
  const first = read("subscriptions.json");
  assert.equal(first.length, 11);
  editJson(join(folder, "sources.json"), (s) => { s.rows.push({ ...s.rows[8], endpoint: "https://kites.example.com/other" }); s.rows.splice(10, 1); });
  run("--start=2027-02-01T00:00:00.000Z");
  const second = read("subscriptions.json");
  assert.equal(second.length, 11);
  const fresh = second.filter((s) => !first.some((f) => f.source_key === s.source_key));
  assert.deepEqual(fresh.map((s) => [s.start_at, s.subscribed_at]), [["2027-01-18T00:00:00.000Z", "2027-02-01T00:00:00.000Z"]]);
  for (const s of second) if (!fresh.includes(s)) assert.deepEqual(s, first.find((f) => f.source_key === s.source_key));
  const insider = "a00: insider purchases are kept for 0 of 1 covered companies with SEC filings";
  assert.deepEqual(lines, ["a00: 11 sources for 2 covered names (11 new, 0 no longer listed)", insider, "a00: 11 sources for 2 covered names (1 new, 1 no longer listed)", insider]);
  assert.deepEqual(read("pool-rows.json").map((r) => r.key), second.map((s) => s.source_key));
});

test("sources: insider purchases: the mark of a covered company's SEC row reaches its pool row, and no other row has one", () => {
  const rows = fixture("a00");
  rows[0].insider_buys = 1;
  const { poolRows, catalog } = built("a00", rows);
  assert.deepEqual(poolRows.filter((r) => r.insider_buys !== 0).map((r) => [r.key, r.insider_buys]), [["edgar_1234", 1]]);
  assert.deepEqual(poolRows.find((r) => r.key === "edgar_1234").config, { cik: "0000001234" }, "it is no part of what makes the source");
  assert.deepEqual(catalog, built("a00").catalog);
  rows[0].insider_buys = 0;
  assert.deepEqual(built("a00", rows), built("a00"), "left out means 0");
});

// --- Pages that are never opened, and whose channel a website is -----------------------------------------------------
const cov = (name, ticker, endpoint, more = {}) => ({ name, entity: name.toLowerCase().replaceAll(" ", "_"), ticker, list: "covered", status: "public", lane: "covered_release", adapter: "rss", endpoint, config: {}, affects: [], role: null, terms: null, ...more });
const channelsOf = (rows) => { const b = built("a00", [...fixture("a00"), ...rows]); return rows.map((r) => b.catalog["covered.json"].channels[sourceKey(r)] ?? null); };

test("headline_only: the row's key and the hosts of copy.json reach the build's list, and nothing else of the lists changes", () => {
  const rows = fixture("a00"), marked = rows.map((r, i) => (i === 1 ? { ...r, headline_only: true } : r));
  const a = built("a00", rows), b = buildSources({ copy: "a00", rows: marked, keyAccounts: accounts("a00"), start: START, neverOpen: ["wire.example.org", "a.example.net"] });
  assert.deepEqual(a.noOpen, { hosts: [], sources: [] });
  assert.deepEqual(b.noOpen, { hosts: ["a.example.net", "wire.example.org"], sources: [sourceKey(rows[1])] });
  assert.deepEqual({ ...b, noOpen: null }, { ...a, noOpen: null });
  for (const [over, re] of [[{ headline_only: "yes" }, /headline_only must be true/], [{ headline_only: false }, /headline_only must be true/]]) assert.throws(() => built("a00", rows.map((r, i) => (i === 1 ? { ...r, ...over } : r))), re);
  assert.throws(() => built("a00", rows.map((r, i) => (i === 0 ? { ...r, headline_only: true } : r))), /headline_only is not for an SEC row/);
  // The check asks the Worker's rule with the lists about to be written.
  assert.throws(() => requireClosed(marked, { hosts: [], sources: [] }), /1 source is marked headline_only, and the copy would open the pages all the same, first Testco Holdings/);
  requireClosed(marked, b.noOpen);
  const beside = [...marked, cov("Example Sleds", "TSD", "https://ir.example.com/other.xml")];
  assert.deepEqual(looseBeside(beside, b.noOpen).map((l) => l.replace(/^row \d+ /, "")), ["(Example Sleds) reads ir.example.com, where another row is headline_only, and its own pages are opened"]);
  assert.deepEqual(looseBeside(beside, { hosts: ["example.com"], sources: [] }), []);
});

test("channels: a website that carries the releases of many is nobody's own, whatever the row", () => {
  for (const site of RELEASE_SITES) assert.deepEqual(channelsOf([cov("Example Sleds", "TSD", `https://www.${site}/quote/TSD/news`)]), [null], site);
  for (const w of WIRE_SERVICES) assert.ok(RELEASE_SITES.includes(w), w);
  // A ticker in the address of a list page, or a query, is not enough: its articles stand among everybody's.
  assert.deepEqual(channelsOf([cov("Example Sleds", "TSD", "https://markets.financialcontent.com/stocks/quote/news?Symbol=TSD"), cov("Example Sleds", "TSD", "https://finviz.com/stock?t=TSD")]), [null, null]);
});

test("channels: on such a website the place that is the company's alone, and only that place", () => {
  assert.deepEqual(channelsOf([
    cov("Example Sleds", "TSD", "https://sledsinc.gcs-web.com/rss/news.xml"), cov("Example Kayaks", "TSK", "https://www.gcs-web.com/rss/kayaks.xml"),
    cov("Example Skates", "TSS", "https://skates.stocktitan.net/feed"), cov("Example Canoes", "TSC", "https://markets.stocktitan.net/feed"),
    cov("Example Rafts", "TSRA", "https://www.prnewswire.com/news/rafts", { adapter: "html", config: { linkPrefix: "https://www.prnewswire.com/news/rafts-inc/" } }),
    cov("Example Oars", "TSOA", "https://www.prnewswire.com/news/oars", { adapter: "html", config: { linkPrefix: "https://www.prnewswire.com/news-releases/" } }),
  ]), ["sledsinc.gcs-web.com", null, "skates.stocktitan.net", null, "www.prnewswire.com/news/rafts-inc/", null]);
  // Two companies on one platform host: nobody's.
  assert.deepEqual(channelsOf([cov("Example Sleds", "TSD", "https://both.gcs-web.com/a.xml"), cov("Example Kayaks", "TSK", "https://both.gcs-web.com/b.xml")]), [null, null]);
});

test("channels: a host that rows of two covered companies are read from is neither's; one company's own stays the whole domain", () => {
  const sleds = cov("Example Sleds", "TSD", "https://pages.example.org/sleds.xml"), kayaks = cov("Example Kayaks", "TSK", "https://pages.example.org/kayaks.xml");
  assert.deepEqual(channelsOf([sleds, kayaks]), [null, null]);
  // samplex.example.org is another covered company's: on their common domain each has its host.
  assert.deepEqual(channelsOf([sleds, { ...sleds, endpoint: "https://www.pages.example.org/second.xml" }]), ["pages.example.org", "pages.example.org"]);
  assert.deepEqual(channelsOf([cov("Example Sleds", "TSD", "https://news.sleds-company.com/feed")]), ["sleds-company.com"]);
});

const covered = JSON.parse(readFileSync(join(REPO, "worker", "src", "covered.json"), "utf8"));
test("the Worker takes an item as the company's own only in the place its channel names", async () => {
  const channels = { a: "sleds.gcs-web.com", b: "www.financialcontent.com/news/rafts-inc/", c: "sleds-company.com" };
  const of = (source_key, url) => textClass({ source_key, url }, { covered: { ...covered, channels } });
  const own = [["a", "https://sleds.gcs-web.com/x"], ["b", "https://www.financialcontent.com/news/rafts-inc/x.html"], ["c", "https://ir.sleds-company.com/x"]];
  const not = [["a", "https://kayaks.gcs-web.com/x"], ["b", "https://www.financialcontent.com/news/other/x.html"], ["b", "https://www.financialcontent.com.example.net/news/rafts-inc/x"], ["c", "https://example.net/x"]];
  assert.deepEqual([own.map((x) => of(...x)), not.map((x) => of(...x)).filter((x) => x === "issuer")], [["issuer", "issuer", "issuer"], []]);
});
