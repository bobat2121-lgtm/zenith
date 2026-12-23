// scripts/copy/resolve-names.mjs: a list of names to SEC numbers, exchanges, former names, figures and the mark for insider
// purchases. Made-up companies and made-up answers of sec.gov and the quote page; nothing here reaches a network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jsonText } from "../scripts/copy/common.mjs";
import { URLS, companiesOf, insiderBuys, linesOf, main, marketValue, match, plainName, shareCount, yearlyRevenue } from "../scripts/copy/resolve-names.mjs";
import { SHARED, copyFolder, dropTemp, tempDir } from "./helpers/copies.js";

after(dropTemp);
const LIST = { fields: ["cik", "name", "ticker", "exchange"], data: [
  [1234, "Testco Holdings, Inc.", "TST", "Nasdaq"], [1234, "Testco Holdings, Inc.", "TST-B", "Nasdaq"], [2345, "SAMPLEX SYSTEMS CORP /DE/", "TSX", "NYSE"],
  [3456, "Example Garden Bancorp", "GARDEN", "NYSE"], [4567, "Garden Example Industries Ltd", "GEX", null], [5678, "Garden Example Tools plc", "GET", "OTC"], [6789, "Made & Up Co", "MUC", "NYSE"]] };
const companies = companiesOf(LIST);
const fact = (start, end, val, form = "10-K", filed = "2026-02-01") => ({ start, end, val, form, filed });
const FACTS = { facts: { "us-gaap": {
  Revenues: { units: { USD: [fact("2023-01-01", "2023-12-31", 70, "10-K", "2024-02-01")] } },
  RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [fact("2024-01-01", "2024-12-31", 90), fact("2025-01-01", "2025-12-31", 100), fact("2025-10-01", "2025-12-31", 30), fact("2025-04-01", "2026-03-31", 999, "10-Q", "2026-05-01"),
    fact("2025-01-01", "2025-12-31", 101, "10-K/A", "2026-04-01")] } } },
  dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: "2026-01-20", val: 5000, form: "10-K", filed: "2026-02-01" }, { end: "2026-04-20", val: 5100, form: "10-Q", filed: "2026-05-01" }] } } } } };
const quote = (value) => ({ data: { summaryData: { MarketCap: { label: "Market Cap", value } } } });

// sec.gov and the quote page. quotes: { ticker: text of the market value }.
function web({ quotes = {}, status = 200 } = {}) {
  const w = { asked: [], waits: 0 };
  w.fetch = async (url, { headers }) => {
    w.asked.push({ url, ua: headers["user-agent"] });
    const answer = (body, s = 200) => new Response(JSON.stringify(body), { status: s });
    if (url === URLS.list) return status === 200 ? answer(LIST) : answer({}, status);
    const cik = /CIK(\d{10})/.exec(url)?.[1];
    if (url === URLS.company(cik)) return answer({ name: companies.find((c) => c.cik === cik).name, fiscalYearEnd: "1231", formerNames: cik === "0000001234" ? [{ name: "OLD TESTCO INC", from: "2001-01-01T05:00:00.000Z", to: "2019-08-05T04:00:00.000Z" }] : [] });
    if (url === URLS.facts(cik)) return cik === "0000001234" ? answer(FACTS) : answer({}, 404);
    const t = /quote\/([^/]+)\//.exec(url)[1];
    if (quotes[t] === undefined) throw new TypeError("no answer");
    return answer(quote(quotes[t]));
  };
  w.sleep = async () => { w.waits++; };
  return w;
}
const run = async (folder, w, ...more) => { const lines = []; const code = await main(["--copy=a00", `--folder=${folder}`, ...more], { log: (l) => lines.push(l), fetch: w.fetch, sleep: w.sleep, now: () => Date.parse("2026-12-20T10:00:00Z") }); return { code, lines, text: lines.join("\n") }; };

test("the list: one name or ticker a line, without comments, blanks and what follows a bar", () => {
  assert.deepEqual(linesOf("\uFEFF# a comment\r\nTST | Testco | 1234\r\n\r\n  Samplex Systems \nTST\n"), ["TST", "Samplex Systems"]);
  for (const [a, b] of [["Testco Holdings, Inc.", "testco holdings"], ["SAMPLEX SYSTEMS CORP /DE/", "samplex systems"], ["The Example Company", "example"], ["Made & Up Co", "made and up"], ["Éxample N.V.", "example"], ["Co", "co"]]) assert.equal(plainName(a), b);
});

test("a name or a ticker finds its company; an ordinary word, a shared beginning and an unknown name are never guessed", () => {
  const found = (line) => match(line, companies).company?.ticker;
  for (const [line, ticker] of [["TST", "TST"], ["$TST", "TST"], ["TST-B", "TST.B"], ["TST.B", "TST.B"], ["tsx", "TSX"], ["Testco Holdings", "TST"], ["testco", "TST"], ["Samplex Systems Corporation", "TSX"], ["Made and Up", "MUC"], ["GARDEN", "GARDEN"]]) assert.equal(found(line), ticker, line);
  const word = match("Garden", companies);
  assert.deepEqual([word.company, word.candidates.map((c) => c.ticker)], [undefined, ["GARDEN", "GEX", "GET"]], "the word is one company's ticker and two others' first word");
  assert.deepEqual(match("Garden Example", companies).candidates.map((c) => c.ticker), ["GEX", "GET"]);
  assert.match(match("Nobody Example", companies).why, /no company of that name or ticker/);
  assert.throws(() => companiesOf({ fields: ["a"], data: [] }), /another form/);
});

test("figures: the last whole year of revenue in a yearly report, the newest share count, and a market value that is a number", () => {
  assert.deepEqual(yearlyRevenue(FACTS), { value: 101, currency: "USD", start: "2025-01-01", end: "2025-12-31", form: "10-K/A", filed: "2026-04-01", tag: "RevenueFromContractWithCustomerExcludingAssessedTax" });
  const both = structuredClone(FACTS);
  both.facts["us-gaap"].Revenues.units.USD.push(fact("2025-01-01", "2025-12-31", 160));
  assert.equal(yearlyRevenue(both).value, 160, "the whole, not the part that comes from contracts");
  const NOW = Date.parse("2026-12-20T00:00:00Z");
  assert.equal(shareCount(FACTS, NOW + 365 * 86_400_000), null, "an old count is no count");
  assert.deepEqual(shareCount(FACTS, NOW), { value: 5100, as_of: "2026-04-20", form: "10-Q", filed: "2026-05-01" });
  for (const none of [null, {}, { facts: {} }]) assert.deepEqual([yearlyRevenue(none), shareCount(none)], [null, null]);
  assert.deepEqual(["1,234,567", "$5", "N/A", "", "0"].map((v) => marketValue(quote(v))), [1234567, 5, null, null, null]);
  assert.equal(marketValue({ data: null }), null);
  assert.deepEqual([1_999_999_999, 2_000_000_000, null].map(insiderBuys), [1, 0, 1], "under the line or not known");
});

test("the command: names.json, the marks in sources.json, short lines, and exit code 2 while a name is unclear", async () => {
  const folder = copyFolder("a00", { sources: false });
  writeFileSync(join(folder, "names.txt"), "TST\nSamplex Systems\nGarden\nTestco\n");
  const w = web({ quotes: { TST: "1,500,000,000", TSX: "9,000,000,000" } });
  const r = await run(folder, w);
  assert.equal(r.code, 2);
  assert.deepEqual(r.lines, [
    "TST  Testco Holdings, Inc.  CIK 0000001234  Nasdaq  $1.5 billion  insider purchases kept",
    "TSX  SAMPLEX SYSTEMS CORP /DE/  CIK 0000002345  NYSE  $9.0 billion",
    "sources.json: insider purchases checked on 1 SEC rows, 1 changed (publish.mjs brings it live)",
    "UNCLEAR  Garden: it fits more than one company: GARDEN Example Garden Bancorp; GEX Garden Example Industries Ltd; GET Garden Example Tools plc",
    'UNCLEAR  Testco: it is TST again, which "TST" names',
    "2 of 4 names found, 2 unclear -> names.json"]);
  const out = JSON.parse(readFileSync(join(folder, "names.json"), "utf8"));
  assert.deepEqual([out.checked, out.names.length, out.unclear.length], ["2026-12-20", 2, 2]);
  const { line, ticker, tickers, cik, former_names, fiscal_year_end, revenue, shares, market_value_usd, insider_buys } = out.names[0];
  assert.deepEqual([line, ticker, tickers, cik, former_names, fiscal_year_end, revenue.value, shares.value, market_value_usd, insider_buys],
    ["TST", "TST", ["TST", "TST.B"], "0000001234", [{ name: "OLD TESTCO INC", until: "2019-08-05" }], "12-31", 101, 5100, 1_500_000_000, 1]);
  assert.deepEqual([out.names[1].revenue, out.names[1].shares, out.names[1].insider_buys], [null, null, 0]);
  const sec = () => JSON.parse(readFileSync(join(folder, "sources.json"), "utf8")).rows.filter((x) => x.adapter === "edgar").map((x) => x.insider_buys);
  assert.deepEqual(sec(), [1, undefined], "only the covered company's row");

  // The contact address goes to sec.gov alone, at two requests a second, and is never printed.
  for (const { url, ua } of w.asked) assert.equal(ua.includes(SHARED.contact_email), new URL(url).hostname.endsWith("sec.gov"), url);
  assert.equal(w.waits, w.asked.filter(({ url }) => url.includes("sec.gov")).length - 1);
  assert.ok(!r.text.includes(SHARED.contact_email));

  // The quarterly check: it outgrew the line, and an unknown value counts as small.
  writeFileSync(join(folder, "names.txt"), "TST\n");
  assert.equal((await run(folder, web({ quotes: { TST: "2,500,000,000" } }))).code, 0);
  assert.deepEqual(sec(), [0, undefined]);
  assert.match((await run(folder, web())).lines[0], /value not known {2}insider purchases kept$/);
  assert.deepEqual(sec(), [1, undefined]);
  assert.match((await run(folder, web())).lines[1], /checked on 1 SEC rows, 0 changed$/);
});

test("the command: it needs no copy.json, takes another list, and a refusal of sec.gov writes nothing", async () => {
  const above = tempDir(), folder = join(above, "a00"), list = join(above, "list.txt");
  mkdirSync(folder);
  writeFileSync(join(above, "shared.local.json"), jsonText(SHARED));
  await assert.rejects(run(folder, web()), /names\.txt is missing/);
  writeFileSync(list, "# nothing\n");
  await assert.rejects(run(folder, web(), `--list=${list}`), /holds no name/);
  writeFileSync(list, "TSX\n");
  await assert.rejects(run(folder, web({ status: 403 }), `--list=${list}`), /sec\.gov answered 403: it refuses for now/);
  assert.ok(!existsSync(join(folder, "names.json")));
  assert.equal((await run(folder, web(), `--list=${list}`)).code, 0);
});
