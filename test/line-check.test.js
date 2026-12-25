// The deterministic check of a card's line (worker/src/line-check.js), the size line of a company sheet
// (size-line.js) and the text a line is written from (line-text.js). Made-up companies and figures only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { checkLine, checkWatch, usesSize, LINE_MAX, WATCH_MAX } = await import("../worker/src/line-check.js");
const { sizeLine } = await import("../worker/src/size-line.js");
const { documentText, excerptText, TEXT_MAX } = await import("../worker/src/line-text.js");

const NAMES = ["TST", "Test Drones, Inc.", "Test Drones"];
const HEADLINE = "Test Drones wins $12 million order for 400 small drones from a coast guard, signed Dec. 3, 2026";
const TEXT = "Test Drones will ship the drones over 18 months from March 2027. The buyer pays $4.5 million up front, up from $1,200,000 last year. "
  + "Revenue rose 23.4 percent to $31,250,000. It has 1,250 employees, 60 of them hired in 2025, and beat nine rivals.";
const SIZE = "Base $48M: FY2026 revenue guidance midpoint ($46-50M), set 2026-11-05 (sheet of 2026-11-18). Market cap $240M (2026-11-13).";
const check = (line, over = {}) => checkLine({ line, names: NAMES, cut: false, ...over, printed: { text: TEXT, size: SIZE, headline: HEADLINE, dates: ["2026-12-04", "2026-12-05"], ...over.printed } });
const ok = (line, over) => assert.equal(check(line, over), null, line);
const no = (line, re, over) => assert.match(String(check(line, over)), re, line);
const withText = (text) => ({ printed: { text, size: "" } });

test("a good line passes: new figures as printed, rounded or in other words", () => {
  ok("The buyer pays $4.5M up front. Deliveries run 18 months from March 2027.");
  ok("Revenue rose 23% to $31.3M; it beat nine rivals.");
  ok("It pays $4.5 million up front, up from $1.2M.");
  ok("Test Drones Inc. (TST) now has 1,250 employees, 60 of them hired in 2025.", {});
  ok("The news is from Dec. 4.");
});

test("shape: one line, at most 200 characters, no URL, no bracketed source tag", () => {
  no("Ships over 18 months.\nThe buyer pays $4.5M up front.", /one line/);
  no("x".repeat(LINE_MAX + 1), /201 characters; the most is 200/);
  no("Deliveries run 18 months; see https://example.com/a", /URL/);
  no("About 25% of the $48M 2026 revenue guide (company sheet).", /no source tag/);
});

test("repeats: a headline figure, three of its key words in a row, or most of its words", () => {
  no("The $12M order ships over 18 months.", /already gives \$12 million/);
  no("Ships over 18 months; the $12.05M is a ceiling.", /already gives/);
  no("Signed on December 3 after a tender; ships over 18 months.", /already gives december 3/);
  no("All 400 ship over 18 months.", /already gives 400/);
  no("Deliveries of small drones from a coast guard yard run 18 months.", /repeats the headline's words/);
  no("A guard on the coast signed for drones.", /most of it is already in the headline/);
  // Not repeats: another year, the company's own name, a small count, a number that is part of a name.
  ok("Test Drones ships from March 2027.");
  ok("The 60 people hired in 2025 build them.");
  assert.equal(check("The Example 737 line restarts in March 2027.", { printed: { headline: "Regulator clears Example 737 output rise" } }), null);
  assert.match(check("Output restarts in March 2027.", { printed: { headline: "Test Drones restarts output in March 2027" } }), /already gives march 2027/);
  // Three names in a row are no repeat.
  assert.equal(checkLine({ line: "Example Harbor Works Ltd builds the hulls in 18 months.", names: NAMES, printed: { text: TEXT, headline: "Test Drones picks Example Harbor Works as partner" } }), null);
});

test("silence: one clause at most, and none when the text is missing or stops short", () => {
  ok("Deliveries run 18 months from March 2027. The buyer is not named.");
  no("The buyer is not named; no price is given. Deliveries run 18 months.", /more than one/);
  no("Deliveries run 18 months. The buyer is not named.", /stops short/, { cut: true });
  ok("Deliveries run 18 months with no upfront cost to the crew.", { cut: true });
});

test("figures: one that is not printed is refused; one sum, difference or share of two printed ones needs \"about\"", () => {
  no("The buyer pays $4.8M up front.", /\$4\.8 million is not in the printed sources/);
  no("Revenue rose 27%.", /27%/);
  no("Deliveries start April 2027.", /april 2027/);
  no("It hired 75 people in 2025.", /75/);
  no("Worth 25% of the $48M 2026 revenue guide.", /25%/);
  ok("About 25% of the $48M 2026 revenue guide.");
  ok("The payment is up about $3.3M from $1.2M last year.");
  no("The payment is up about $1.9M from $1.2M last year.", /\$1\.9 million is not in the printed sources, and no sum or share/);
  no("The payment is up about $3.3M on last year.", /name the figure it is worked out from/);
  ok("Revenue rose about 275% from $1.2M.", withText("The unit made $4.5 million, against $1.2 million the year before."));
  no("The buyer pays €4.5M up front.", /€4\.5 million/);
  // One year's value of a contract of several years over the base; what a purchase added to a holding.
  const contract = { printed: { headline: "TST to run Example County's road sensors for $30M over six years", text: "Two more years are optional." } };
  ok("About $5M a year, about 10% of the $48M 2026 revenue guide.", contract);
  no("About $6M a year.", /\$6 million/, contract);
  no("About 62% of the $48M 2026 revenue guide; the pact runs six years.", /already gives six|62\.0|62%/, contract);
  ok("Cuts the holding by about 10%, to 225,000 shares.", { printed: { headline: "TST chair sells 25,000 shares at $12.40", text: "Shares owned after the sale: 225,000." } });
  ok("Adds about 25% to the holding, now 125,000 shares.", { printed: { headline: "TST chair buys 25,000 shares at $12.40", text: "Shares owned after the trade: 125,000." } });
});

test("figures: other number styles, scales, tables and dates in the source are read", () => {
  ok("The order is worth €1.23M.", withText("Der Der Preis der Halle liegt bei 1.234.500,75 €, netto EUR 1.234.500"));
  ok("Sales rose 12.5% to €3.4 billion.", withText("Der Umsatz stieg um 12,5 Prozent auf 3,4 Mrd. Euro"));
  ok("It has 1,234,567 users.", withText("Elle compte 1 234 567 clients"));
  ok("The hall gets 40,000 lamps by April 8, 2031.", withText("2031年4月8日までに会場へ4万個の電球を置く"));
  ok("Nine warehouses are open.", withText("公司目前共有9個倉庫開放"));
  ok("Furniture cost $123M.", withText("Costs (in thousands): furniture $ 123,456"));
  ok("The show opens May 16.", withText("Show dates 2029/05/16 and 2029/05/21"));
  ok("It seats 3,000-4,000 guests.", withText("The hall seats 3,000 to 4,000 guests"));
  ok("7.7M shares are pledged.", withText("up to 7,700,000 shares"));
  no("7.7M shares are pledged.", /7\.7/, withText("up to 6,700,000 shares"));
  no("The price is $8M.", /\$8 million/, withText("The price is C$8 million"));
  // Two years written short, on either side; "2027-03" is a month.
  ok("The rent is fixed for FY2028-29.", withText("The rent is fixed in fiscal 2028 and 2029"));
  ok("Funding runs from 2028 to 2029.", withText("Funding covers the 2028/29 season"));
  no("The rent is fixed for FY2028-29.", /2029/, withText("The rent is fixed in fiscal 2028"));
  no("Deliveries start in 2003.", /2003/, withText("Deliveries start 2027-03"));
  // The same length in months or years.
  ok("The lease runs 24 months.", withText("Under a two-year lease"));
  ok("The lease runs two years.", withText("for a term of 24 months"));
  no("The lease runs two months.", /two/, withText("for a term of 2 years"));
  no("The lease runs 30 months.", /30/, withText("for a term of 2 years"));
  assert.match(String(check("The lease runs 24 months.", { printed: { headline: "Test Drones signs a two-year lease", text: TEXT } })), /already gives 24/);
  // A long run of digits is dropped, never matched slowly.
  const t0 = Date.now();
  no("The price is $8M.", /\$8 million/, withText("1".repeat(8_000)));
  assert.ok(Date.now() - t0 < 1_000);
});

test("figures: a share or sum has both its figures named, so a long text cannot supply them by chance", () => {
  const size = "Base $48M: FY2026 revenue guidance midpoint ($46-50M), set 2026-11-05 (sheet of 2026-11-18). Market cap $240M (2026-11-13).";
  let long = "";
  for (let k = 2; long.length < 8_000; k++) long += `Item ${k} paid $${(k * 1.37).toFixed(1)} million for ${k * 13} units, up ${(k * 0.7).toFixed(1)}% on the year. `;
  for (const text of [TEXT, long]) {
    const passed = [];
    for (let pct = 1; pct <= 100; pct++) if (check(`It is about ${pct}% of the market cap.`, { printed: { text, size } }) === null) passed.push(pct);
    assert.deepEqual(passed, [5], "$12M of the $240M market cap");
  }
  // One printed figure is not two, and one invented figure does not carry another.
  no("The payment is about $9M.", /\$9 million/, withText("It pays $4.5 million."));
  no("Sales rose about 100%.", /100%/, withText("Sales were $4.5 million."));
  no("It spent about $7.3M, leaving about $42.7M of the $50M.", /\$7\.3 million/, withText("It has $50 million."));
  // The yardstick the line names is the one the share is taken of.
  const shelf = { printed: { headline: "TST plans to sell up to $150M of stock through an agent", size: "Base $50M: revenue. Market cap $200M (2026-11-13)." } };
  ok("About 75% of the $200M market cap.", shelf);
  ok("About three times the $50M revenue base.", shelf);
  no("About 75% of the $50M revenue base.", /75%/, shelf);
  no("About 300% of the $200M market cap.", /300%/, shelf);
});

test("figures: rounding stays near the printed figure, and more than and nearly keep their direction", () => {
  no("The contract is worth $1B.", /\$1 billion/, withText("A contract worth $600 million."));
  no("The stake is 1%.", /1%/, withText("A stake of 0.6%."));
  no("It has 1,250 sites.", /1,250/, withText("It has 1,245 sites."));
  ok("It has about 1,200 sites.", withText("It has 1,245 sites."));
  no("It pays more than $100M.", /\$100 million/, withText("It pays $96 million."));
  ok("It pays more than $90M, or nearly $100M.", withText("It pays $96 million."));
  no("It pays nearly $90M.", /\$90 million/, withText("It pays $96 million."));
});

test("figures: a date, a month, a quarter or a part of a year is printed as such", () => {
  no("Deliveries start in Q4 2027.", /q4 2027/, withText("Deliveries start in Q1 2027."));
  no("Deliveries start in the fourth quarter of 2027.", /fourth quarter of 2027/, withText("Deliveries start in the first quarter of 2027."));
  no("Service starts mid-2031.", /mid 2031/, withText("Service starts in 2027."));
  no("Service starts mid-2027.", /mid 2027/, withText("Service starts in 2027."));
  no("Deliveries start in June.", /june/, withText("Deliveries start in March."));
  // A year the source leaves out is the one nearest to the day the item was printed.
  no("The vote is on March 15, 2031.", /march 15, 2031/, withText("The vote is on March 15."));
  no("The vote is on March 15, 2026.", /march 15, 2026/, withText("The vote is on March 15."));
  ok("The vote is on March 15, 2027.", withText("The vote is on March 15."));
  ok("Service starts in 2027.", withText("Service starts mid-2027."));
  ok("Service starts in late 2028.", withText("Service starts late-2028."));
  ok("Q3 2026 sales fell.", withText("Sales fell in the three months ended September 30, 2026."));
  ok("Deliveries start in March 2028.", withText("Deliveries run from March to June 2028."));
  for (const text of ["am 15. März 2027", "el 15 de marzo de 2027", "le 15 mars 2027", "il 15 marzo 2027", "op 15 maart 2027", "2027年3月15日"]) ok("The vote is on March 15, 2027.", withText(text));
  ok("The vote is on June 1, 2027.", withText("le 1er juin 2027"));
  for (const text of ["im März 2027", "en marzo de 2027", "2027年3月に"]) ok("Deliveries start in March 2027.", withText(text));
  for (const text of ["im ersten Quartal 2027", "au premier trimestre 2027", "2027年第1四半期"]) ok("Deliveries start in Q1 2027.", withText(text));
});

test("figures: losses in brackets, joined scales, ranges with one unit, number words and fractions in words", () => {
  ok("The net loss was $4.5M.", withText("Net loss was $(4.5) million."));
  ok("It pays $4.5M.", withText("The $4.5-million order"));
  ok("It guides to $5-6M.", withText("guidance of between $5 and $6 million"));
  ok("It fell 5-6%.", withText("It fell 5 to 6 percent"));
  ok("The term is 25 years.", withText("a term of twenty-five years"));
  ok("It has 2 million users in 700 towns.", withText("two million users in seven hundred towns"));
  ok("It is worth ¥120M.", withText("契約額は1億2000万円"));
  const shelf = { printed: { headline: "TST plans to sell up to $160M of stock through an agent" } };
  ok("About two thirds of the $240M market cap.", shelf);
  no("About half of the market cap.", /50\.0000 %/, shelf);
  no("Worth half of the market cap.", /50\.0000 %/, { printed: { headline: "TST has news" } });
  no("Worth a third of the $48M base.", /33\.3333 %/, { printed: { headline: "TST has news" } });
  ok("The buyer pays a third of it up front.", withText("One third is due up front, the rest later."));
  no("It lasts 25% of the third quarter.", /25%/, withText("It lasts all of the third quarter."));
});

test("figures: a unit of time, a thing that is counted and the scale are part of the figure", () => {
  no("The lease runs 18 days.", /18/, withText("The lease runs 18 months."));
  no("It runs two weeks.", /two/, withText("It runs two months."));
  ok("It runs 14 days.", withText("It runs two weeks."));
  ok("It runs 12 to 18 months.", withText("Terms of 12 and 18 months."));
  no("It pays $7.7M.", /\$7\.7 million/, withText("It pledged 7.7 million shares."));
  no("It pledged 7.7M shares.", /7\.7 million/, withText("It pays $7.7 million."));
  no("It pays $1,234M.", /\$1,234 million/, withText("It pays $1.234 million."));
});

test("good lines are not refused: a yardstick's year, a day in another year, a fact that begins with \"no\"", () => {
  ok("About 8% of the $48M 2026 revenue guide.", { printed: { headline: "TST wins $4M order for delivery in 2026" } });
  no("Delivery is due in 2026.", /already gives 2026/, { printed: { headline: "TST wins $4M order for delivery in 2026" } });
  ok("The lease ends Dec. 3, 2029.", { printed: { headline: "TST signs lease from Dec. 3", text: "It ends December 3, 2029." } });
  no("The lease is signed Dec. 3, 2026.", /already gives dec\. 3, 2026/, { printed: { headline: "TST signs lease from Dec. 3" } });
  const cut = (text) => ({ cut: true, ...withText(text) });
  ok("The deal has no price cap and runs 3 years.", cut("runs 3 years"));
  ok("Example Works has no term debt and 40 staff.", cut("40 staff"));
  ok("The state has not provided the $6M it promised.", cut("promised $6 million"));
  for (const line of ["No price is given.", "The buyer is not named.", "It has not disclosed the price.", "No terms were stated."]) no(line, /stops short/, cut("news"));
});

test("the two answers are no part of a line", () => {
  for (const line of ["No text on file; only the title.", "Nothing more in the text about it.", "Nothing new in the release."]) no(line, /send that answer alone/);
});

test("watch: short, dated, in the text and not in the headline", () => {
  const w = (watch, headline = HEADLINE) => checkWatch({ watch, printed: { text: TEXT, headline, size: "", dates: [] } });
  assert.equal(w("first deliveries March 2027"), null);
  assert.match(w("first deliveries soon"), /needs a date/);
  assert.match(w("first deliveries May 2027"), /not in the printed sources/);
  assert.match(w("first deliveries March 2027", "Test Drones ships from March 2027"), /already gives the date/);
  assert.match(w(`March 2027 ${"x".repeat(WATCH_MAX)}`), /the most is 70/);
  const of = (text, watch) => checkWatch({ watch, printed: { text, headline: "News", size: "", dates: [] } });
  assert.equal(of("Results are due in Q1 2027.", "results in Q1 2027"), null);
  assert.match(of("Results are due in Q1 2027.", "results in Q4 2027"), /q4 2027 is not in the printed sources/);
  assert.match(of("The vote is on March 15.", "vote on March 15, 2031"), /march 15, 2031 is not in the printed sources/);
});

test("usesSize: a line that leans on the company sheet is told apart from one that does not", () => {
  const printed = { text: TEXT, size: SIZE, headline: HEADLINE, dates: [] };
  assert.equal(usesSize("About 25% of the $48M 2026 revenue guide.", printed), true);
  assert.equal(usesSize("The buyer pays $4.5M up front.", printed), false);
});

test("the guide's own examples pass the check", () => {
  const md = readFileSync(new URL("../grader/GRADER.md", import.meta.url), "utf8");
  const step = /^6b\. \*\*[\s\S]*?(?=^7\. \*\*)/m.exec(md)[0];
  const examples = [...step.matchAll(/^ {3}\| (?!Headline|---)(.+?) \| (.+?) \|$/gm)].map((m) => ({ headline: m[1], line: m[2] }));
  assert.equal(examples.length, 5);
  const size = "Base $50M: FY2026 revenue guidance midpoint (sheet of 2026-11-18). Market cap $200M (2026-11-13).";
  const text = "The port may return any robot within 90 days of delivery, and pays half at signing. The agent keeps 3 percent of each sale. Two more years are optional. Shares owned after the sale: 225,000, under a plan of May 6, 2026. "
    + "The track brings 35 jobs by 2028. The county pays $2 million of the cost if the track stays open for 10 years.";
  for (const { headline, line } of examples) assert.equal(checkLine({ line, names: ["TST"], cut: false, printed: { text, size, headline, dates: [] } }), null, line);
});

test("text: what stands beside a legal phrase or inside the article stays, and a legal page goes whatever the length of the news", () => {
  const of = (body, kind = "page") => documentText({ source_kind: kind, body, parts_json: "{}", truncated: 0 }, "Another title entirely");
  const news = "Test Drones opens a second plant in Ohio with 120 jobs. ".repeat(6).trim();
  const terms = "On December 5, 2026 the Company sold $30 million of 6% notes due 2031 to one investor.";
  const offer = "This Current Report does not constitute an offer to sell the notes.";
  assert.deepEqual(of(`Item 8.01. Other Events.\n${news}\n${terms} ${offer}`, "sec"), { text: `Item 8.01. Other Events.\n${news}\n${terms}`, cut: false });
  for (const kind of ["page", "feed", "sec"]) assert.equal(of(`${news} ${terms} ${offer}`, kind).text, `${news} ${terms}`, kind);
  // Risk wording in one long line goes sentence by sentence; a short release does not keep a long legal page.
  const risk = "Forward-looking statements involve risks and uncertainties. Actual results may differ materially from those we expect. These statements speak only as of today. ";
  assert.deepEqual(of(`${news} ${risk.trim()}`), { text: news, cut: false });
  const page = of(`${news}\nForward-Looking Statements\n${`${risk.trim()}\nDemand may fall, suppliers may fail and rules may change.\n`.repeat(12)}`);
  assert.equal(page.text, news);
  // A legal page in front of the news keeps the news.
  const front = of(`${news}\nForward-Looking Statements\n${risk.trim()}\n${`The plant cost $40 million and makes 30% of all units. ${"It runs day and night. ".repeat(8).trim()}\n`.repeat(9)}`);
  assert.ok(front.text.includes("The plant cost $40 million") && !/Actual results/.test(front.text));
  // A list of names is no menu; the site's own pages are one, wherever they stand.
  const names = ["Alpha Example", "Beta Example", "Gamma Example", "Delta Example", "Epsilon Example", "Zeta Example"].join("\n");
  const menu = ["Home", "About us", "Products", "Careers", "Search", "Log in"].join("\n");
  assert.equal(of(`${news}\nLead investors\n${names}\n${news}`).text, `${news}\nLead investors\n${names}\n${news}`);
  assert.equal(of(`${news}\nThe investors are:\n${names}`).text, `${news}\nThe investors are:\n${names}`);
  assert.equal(of(`${news}\n${menu}\n${news}`).text, `${news}\n${news}`);
});

const sheet = (body) => ({ TST: `---\nticker: TST\nas_of: 2026-11-18\n${body}\n---\n\n# TST\n` });
test("size line: every way a sheet writes its base and market cap; nothing when it has neither", () => {
  const of = (body) => sizeLine("TST", sheet(body));
  assert.equal(of('base_usd: 50_000_000   # B\nbase_basis: "FY2026 revenue guidance midpoint ($48-52M), set 2026-11-05"\nmarket_cap_usd: 210000000   # ~ $1.00, a 2026-11-13 Form 4 price'),
    "Base $50M: FY2026 revenue guidance midpoint ($48-52M), set 2026-11-05 (sheet of 2026-11-18). Market cap $210M (2026-11-13).");
  assert.equal(of('base_usd: 12.34e6\nbase_basis: "last quarter x 4"\nmarket_cap_usd: null   # compute from the close'), "Base $12.34M: last quarter x 4 (sheet of 2026-11-18).");
  assert.equal(of('base_usd: 6540000   # latest quarter x4\nmarket_cap: "not stored; compute from the last close"'), "Base $6.54M: latest quarter x4 (sheet of 2026-11-18).");
  assert.equal(of("base: 700123\nbase_unit: BTC\nalt_bases:\n  market_cap_usd: 30.5e9   # shares x price"), "Holds 700,123 BTC (sheet of 2026-11-18). Market cap $30.5B (2026-11-18).");
  assert.equal(of("base: null   # exempt\nyardsticks:\n  btc_holdings: 12345   # 2026-11-13\n  market_cap_usd: 1.25e9"), "Holds 12,345 BTC (2026-11-13); no revenue base. Market cap $1.25B (2026-11-18).");
  assert.equal(of("base:\n  value_local: 14.0   # C$M, FY2026 revenue (year to 2026-07-31)\n  value_usd: 10.1   # US$M at fx below\n  base_basis: last_fy\nmarket_cap: C$50M (~US$36M)   # 2026-11-18"),
    "Base $10.1M: FY2026 revenue (year to 2026-07-31) (sheet of 2026-11-18). Market cap C$50M (~US$36M) (2026-11-18).");
  assert.equal(of("base:\n  core_default_usd: 9000000   # FY2026 guide\n  alt_base_usd: 200000000"), "Base $9M: FY2026 guide (sheet of 2026-11-18).");
  assert.equal(of('market_cap_usd: "100M-120M (2026-11-06 $1.00; 2026-10-30 $1.20)"'), "Market cap $100M to $120M (2026-11-06).");
  assert.equal(of("market_cap_usd_approx: 11000000000-12000000000   # at ~$100"), "Market cap $11B to $12B (2026-11-18).");
  assert.equal(of("market_cap_usd: ~33000000"), "Market cap $33M (2026-11-18).");
  assert.equal(of("currency: USD"), null);
  assert.equal(sizeLine("NOPE", {}), null);
});

test("text: menus, legal pages and tails are skipped, and a long text is cut at a sentence and says so", () => {
  const news = "Test Drones opens a second plant in Ohio with 120 jobs. ".repeat(6).trim();
  const menu = ["Home", "About", "Products", "Careers", "Search", "Contact us", "Log in"].join("\n");
  const page = (body, title = "Another title entirely") => documentText({ source_kind: "page", body, parts_json: "{}", truncated: 0 }, title);
  assert.deepEqual(page(`${menu}\n${news}\nForward-Looking Statements\nThis release has forward-looking statements that may change.\nMedia Contact:\nx@example.com`), { text: news, cut: false });
  assert.equal(page(`Read this first\n${menu}\nTest Drones opens second plant\n${news}`, "Test Drones opens second plant").text, `Test Drones opens second plant\n${news}`);
  // A deck whose legal page comes first keeps what follows it.
  const deck = documentText({ source_kind: "pdf", body: `Cover page of the deck\fForward-Looking Statements\nThis deck does not constitute an offer.\f${news}`, parts_json: "{}", truncated: 0 }, "Deck");
  assert.ok(deck.text.includes(news) && !/constitute/.test(deck.text));
  const sec = `Item 8.01. Other Events.\n${news}`, exhibit = `Test Drones reports results.\n${news}`;
  const filed = documentText({ source_kind: "sec", body: `${sec}\n\n${exhibit}`, parts_json: JSON.stringify({ filing: [0, sec.length], exhibit: [sec.length + 2, sec.length + 2 + exhibit.length] }), truncated: 0 }, "x");
  assert.ok(filed.text.startsWith("Item 8.01") && filed.text.includes("reports results"));
  const long = page("Every sentence says one more thing about the plant and its people. ".repeat(300));
  assert.ok(long.cut && long.text.length <= TEXT_MAX && long.text.endsWith("."));
  assert.equal(page(`${news}\n${"x".repeat(60)} …`).cut, true, "a text that ends in an ellipsis stops short");
  assert.equal(page("Too short."), null);
  assert.deepEqual([excerptText("short"), excerptText(news)], [null, { text: news, cut: true }]);
});
