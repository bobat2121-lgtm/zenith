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

test("figures: years joined to a word are read, and a day no calendar has is refused", () => {
  for (const [line, year] of [["Service starts end-2031.", /2031/], ["Work is due by year-end-2031.", /2031/], ["The post-2031 rules are open.", /2031/], ["It covers pre-2031 homes.", /2031/], ["Service starts end\u20132031.", /2031/],
    ["End-2031 is the goal.", /2031/], ["The fiscal-year-2031 plan stands.", /2031/], ["Work starts in Mar-2031.", /mar 2031/], ["Work starts on 4-Mar-2031.", /4 mar 2031/]]) {
    no(line, year, withText("The plan has no year."));
    ok(line, withText("It starts on March 4, 2031."));
  }
  no("It starts mid-2031.", /mid 2031/, withText("It starts on March 4, 2031."));
  ok("Service starts end-2031.", withText("Service starts at the end of 2031."));
  ok("The end-2031 goal stays.", withText("Das Ziel ist Ende 2031."));
  ok("The Vision-2031 plan stays.", withText("The plan stays."));
  for (const [line, day] of [["The vote is on Dec. 48.", /dec\. 48 is no day of the calendar/], ["The vote is on December 48, 2026.", /december 48, 2026 is no day/], ["The vote is on 31 November 2026.", /31 november 2026 is no day/],
    ["The vote is on Feb. 29, 2027.", /feb\. 29, 2027 is no day/], ["The vote is on 2027-02-30.", /2027-02-30 is no day/], ["The vote is on 13/45/2027.", /is no day/], ["The vote runs Dec. 28-48.", /is no day/]]) {
    no(line, day);
    no(line, day, withText(line));
  }
  ok("The vote is on Feb. 29, 2028.", withText("The vote is on February 29, 2028."));
  no("It took on in December 48 people.", /48/, withText("It took on people in December."));
  ok("It took on in December 48 people.", withText("In December it took on 48 people."));
  ok("The 48 may be sent back.", withText("All 48 robots may go back."));
});

test("figures: a true bound passes however far the figure lies from it, and a refused one says what to change", () => {
  const order = (n) => ({ printed: { headline: `TST wins ${n} order`, text: "The order is for pumps." } });
  ok("Less than 1% of the $240M market cap.", order("$1.2M")); // 0.5%
  ok("Less than 1% of the market cap.", order("$40,000"));
  ok("It is under 5% of the $48M 2026 revenue guide.", order("$150,000"));
  ok("More than 10% of the $240M market cap.", order("$90M"));
  ok("It is more than three times the $48M base.", order("$700M"));
  no("Less than 1% of the $240M market cap.", /"less than 1%" is not true of the printed figure.*turn the bound round.*name the figure.*write the figure itself/, order("$12M"));
  no("More than 10% of the $240M market cap.", /"more than 10%" is not true of/, order("$12M"));
  no("Less than 1% of the $240M market cap.", /name the figure it is worked out from/, { printed: { headline: "TST has news" } });
  ok("The fee is under $5M.", withText("It pays a fee of $2 million."));
  ok("It costs less than $5M.", withText("It pays a charge of $2 million."));
  ok("It has fewer than 100 employees.", withText("It has 12 employees."));
  ok("The work takes less than 24 months.", withText("The work takes 9 months."));
  no("The fee is under $5M.", /"less than \$5 million" is not true of/, withText("It pays a fee of $7 million."));
  // The figure of the same thing decides, whatever else the text holds.
  no("Revenue rose less than 10%.", /"less than 10%"/, withText("Revenue rose 23.4 percent. The margin was 3 percent."));
  no("It has fewer than 50 employees.", /"less than 50"/, withText("It has 1,250 employees. It beat 12 rivals."));
  // "Nearly" and an "over" of time are no such bounds.
  no("It pays nearly $100M.", /\$100 million/, withText("It pays $20 million."));
  no("It ships over 6 months.", /6/, withText("It ships over 18 months."));
});

test("figures: a bound is held against the figure printed for that very thing", () => {
  for (const [line, text] of [["It has fewer than 100 employees.", "It has 1,250 employees and 12 board members."], ["It has fewer than 100 employees.", "It has 1,250 employees and 95 drones."], ["The fee is more than $10M.", "It pays a fee of $1.2 million. The plant costs $140 million."],
    ["The fee is under $5M.", "It pays a fee of $7 million. A clerk earned $40,000."], ["The deal is worth more than $100M.", "The deal is worth $20 million. The market is worth $3 billion."], ["Revenue was more than $1B.", "Revenue was $31 million. Rival revenue was $4 billion."],
    ["The work costs less than $5M.", "It pays $2 million. The hall is $40 million."]]) no(line, /is not true of the printed figure whose words are closest/, withText(text));
  for (const [line, text] of [["It has fewer than 100 employees.", "It has 12 employees and 400 drones."], ["The fee is under $5M.", "It pays a fee of $2 million. The plant costs $140 million."], ["Revenue was more than $30M.", "Revenue was $31 million, up from $12 million."]]) ok(line, withText(text));
  // A "not" turns the bound round.
  for (const line of ["Not less than $5M is due.", "It is not worth less than $5M.", "It isn't less than $5M."]) { no(line, /"more than \$5 million"/, withText("It pays $2 million.")); ok(line, withText("It pays $20 million.")); }
  for (const line of ["Not more than $5M is due.", "It pays not over $5M."]) { no(line, /"less than \$5 million"/, withText("It pays $20 million.")); ok(line, withText("It pays $2 million.")); }
});

test("figures: a bound on one year's value of a contract, on a holding, and on one of two headline figures", () => {
  const years = { printed: { headline: "TST wins $6M order over six years", text: "Made-up news." } };
  ok("About $1M a year, less than 3% of the $48M 2026 revenue guide.", years); // 2.1%
  ok("About $1M a year, less than 1% of the $240M market cap.", years);
  no("About $1M a year, less than 2% of the $48M 2026 revenue guide.", /"less than 2%"/, years);
  no("About $1M a year, more than 5% of the $48M 2026 revenue guide.", /"more than 5%"/, years);
  no("Less than 3% of the $48M 2026 revenue guide.", /"less than 3%"/, years); // the whole order is 12.5%
  const trade = (headline, text) => ({ printed: { headline, text } });
  const sold = trade("TST chair sells 5,000 shares", "Owned after: 2,500,000 shares.");
  ok("Cuts the holding by less than 1%, to 2,500,000 shares.", sold); // 0.2%
  no("Cuts the holding by less than 0.1%, to 2,500,000 shares.", /"less than 0\.1%"/, sold);
  for (const pct of [1, 50]) no(`Cuts the holding by more than ${pct}%, to 2,500,000 shares.`, /"more than/, sold);
  ok("Cuts the holding by more than 90%, to 5,000 shares.", trade("TST chair sells 2,500,000 shares", "Shares owned after the sale: 5,000."));
  ok("Adds less than 1% to the holding, now 2,500,000 shares.", trade("TST chair buys 5,000 shares", "Shares held after the trade: 2,500,000."));
  const two = { printed: { headline: "TST wins $12M order", text: "It pays a fee of $1 million." } };
  no("Less than 1% of the $240M market cap.", /"less than 1%"/, two);
  ok("The $1M fee is less than 1% of the $240M market cap.", two);
});

const DAY = "2026-12-04";
const watchOf = (text, watch, over = {}) => checkWatch({ watch, printed: { text, headline: "News", size: "", dates: ["2026-12-03", DAY], ...over } });
test("dated line: short, one date still to come, in the text and not in the headline", () => {
  const w = (watch, headline = HEADLINE) => watchOf(TEXT, watch, { headline });
  assert.equal(w("First deliveries March 2027"), null);
  assert.match(w("First deliveries soon"), /needs a date/);
  assert.match(w("First deliveries May 2027"), /not in the printed sources/);
  assert.match(w("First deliveries March 2027", "Test Drones ships from March 2027"), /headline already gives the date march 2027/);
  assert.match(w(`March 2027 ${"x".repeat(WATCH_MAX)}`), /the most is 70/);
  assert.equal(watchOf("Results are due in Q1 2027.", "Results in Q1 2027"), null);
  assert.match(watchOf("Results are due in Q1 2027.", "Results in Q4 2027"), /q4 2027 is not in the printed sources/);
  assert.match(watchOf("The vote is on March 15.", "Vote on March 15, 2031"), /march 15, 2031 is not in the printed sources/);
  assert.match(watchOf("The vote is on Dec. 48.", "Vote on Dec. 48"), /no day of the calendar/);
  assert.equal(watchOf("It starts in the third half of 2027.", "Starts in the third half of 2027"), null, "a slip in the text breaks nothing");
  // As loosely as the text gives it.
  for (const [text, watch] of [["Bids are due January 18, 2027.", "Bids are due January 18, 2027"], ["The site is to be ready in mid-June 2027.", "Target: site ready in mid-June 2027"], ["It expects to close in or around January 2027.", "Closing expected around January 2027, if conditions are met"],
    ["The ban cannot start before late February 2027.", "Ban cannot start before late February 2027"], ["A vote follows in May 2027.", "Nonbinding city vote in May 2027"], ["It opens by the end of 2026.", "Opens by end-2026"], ["It opens in 2027.", "Opens in 2027"], ["The vote is on January 15.", "Vote on January 15"]]) assert.equal(watchOf(text, watch), null, watch);
});

test("dated line: the item's own day and the past are refused; a past quarter may stand beside a coming date", () => {
  for (const [text, watch] of [["It was signed December 4, 2026.", "Signed December 4, 2026"], ["It was signed Nov. 30, 2026.", "Signed Nov. 30, 2026"], ["It was signed Nov. 30.", "Signed Nov. 30"], ["Sales ended in Q3 2026.", "Q3 2026 sales"], ["It opened in 2025.", "Opened in 2025"],
    ["It was signed in December 2026.", "Signed in December 2026"], ["Signed December 2, 2026, it closes January 5, 2027.", "Signed December 2, 2026, closes January 5, 2027"]]) assert.match(String(watchOf(text, watch)), /is not still to come: the item is from 2026-12-04/, watch);
  assert.match(String(watchOf("", "News of Dec. 4")), /not still to come/);
  assert.equal(watchOf("The vote is due in December 2026.", "Vote due in December 2026"), null);
  assert.equal(watchOf("Q3 2026 results come on December 9, 2026.", "Q3 2026 results on December 9, 2026"), null);
});

test("dated line: a month, quarter or year that has begun counts as coming unless the words say it is past", () => {
  for (const watch of ["Vote in December 2026", "Shareholder meeting in December 2026", "Launch in December 2026", "First flight in Q4 2026", "Hearing this December", "Trial ruling in December", "Launch in late 2026", "Vote delayed to December 2026", "Limited sale in December 2026"]) assert.equal(watchOf(`${watch} 2026.`, watch), null, watch);
  for (const [watch, text = watch] of [["Launched in late 2026", "TST launched it in late 2026, on October 2, 2026."], ["Sales fell in late 2026"], ["Sales fell by 3% in Q4 2026"], ["Contract awarded December 2026"]]) assert.match(String(watchOf(text, watch)), /is not still to come: the item is from 2026-12-04; if it is, say so/, watch);
  // A numeric date with two readings is coming only when both are.
  assert.match(String(watchOf("Signed 11/12/2026", "Signed 11/12/2026")), /can be read as two days, so write the month as a word/);
  assert.equal(watchOf("Vote on 1/18/2027", "Vote on 1/18/2027"), null);
  // Nothing happens in the year of a guide.
  for (const watch of ["FY2027 guide is $50M", "2027 revenue guide of $50M", "Guidance for 2027 is $50M"]) assert.match(String(watchOf(watch, watch)), /names a figure there/, watch);
});

test("dated line: a fiscal year, \"year-end\" and \"next quarter\" are dates like any other", () => {
  const w = (headline, watch, text = watch) => String(watchOf(text, watch, { headline }));
  for (const [headline, watch] of [["TST to start service in fiscal 2028", "Service starts in fiscal 2028"], ["TST to close pump sale by year-end", "Closing expected by December 31, 2026"], ["TST to close pump sale by the end of the year", "Closing expected by December 31, 2026"],
    ["TST to close pump sale next year", "Closing expected in 2027"], ["TST to close pump sale next quarter", "Closing expected in Q1 2027"], ["TST to close pump sale next month", "Closing expected in January 2027"], ["TST faces March hearing", "Hearing in March 2027"]]) assert.match(w(headline, watch), /headline already gives the date/, headline);
  for (const headline of ["TST raises fiscal 2027 guide", "TST guides to $50M for fiscal 2027", "TST shares fall 20% this year"]) assert.equal(w(headline, "Plant opens in 2027"), "null", headline);
  for (const text of ["It should close by December 31, 2026.", "It should close by the end of 2026.", "It should close before year-end."]) assert.equal(w("News", "Closing expected by year-end", text), "null", text);
  assert.match(w("News", "Closing expected by year-end", "It should close soon."), /by year-end is not in the printed sources/);
  assert.equal(w("News", "Opens next quarter", "It opens in Q1 2027."), "null");
  for (const [line, watch] of [["Service starts in fiscal 2028.", "Service starts in fiscal 2028"], ["The deal should close by year-end.", "Closing expected by December 31, 2026"], ["It closes by December 31, 2026.", "Closing expected by year-end"], ["The March hearing decides it.", "Hearing in March 2027"], ["It ships next year.", "Ships in 2027"], ["The May vote counts.", "Vote in May 2027"]]) {
    const printed = { text: `${line} ${watch}.`, headline: "News", size: "", dates: [DAY] };
    assert.equal(checkWatch({ watch, printed }), null, watch);
    assert.match(String(checkLine({ line, printed, watch })), /your dated line already gives/, line);
  }
  // In a line of its own such words are no figure to look up, and "may" and "march" stay verbs.
  ok("Sales may march on next year, or by year-end.");
});

test("dated line: a date the headline holds is refused in any spelling, and a more exact one is not", () => {
  const w = (headline, text, watch) => String(watchOf(text, watch, { headline }));
  for (const [headline, watch] of [["Vote set for January 18", "Vote on 18 January 2027"], ["Vote set for Jan. 18, 2027", "Vote in January 2027"], ["Vote set for March 2027", "Vote in Q1 2027"], ["Vote set for March 2027", "Vote in 2027"], ["Plant opens by end-2027", "Opens at the end of 2027"]]) {
    assert.match(w(headline, "The vote is on January 18, 2027, in Q1 2027, or by the end of 2027.", watch), /headline already gives the date/, `${headline} | ${watch}`);
  }
  assert.equal(w("Vote set for January 2027", "The vote is on January 18, 2027.", "Vote on January 18, 2027"), "null");
  assert.equal(w("TST sets date for Q4 results", "Q4 results come on February 18, 2027.", "Q4 results on February 18, 2027"), "null");
  assert.equal(w("TST raises 2027 revenue guide", "A plant opens in 2027.", "Plant opens in 2027"), "null");
});

test("a line repeats no date of its own dated line, in whatever spelling", () => {
  const printed = { text: "Bids are due January 18, 2027. The work runs 18 months from March 2027 and ends by December 31, 2028. The 2027 revenue guide stands.", headline: "News", size: "", dates: [DAY] };
  const w = (line, watch) => { assert.equal(checkWatch({ watch, printed }), null, watch); return String(checkLine({ line, printed, watch })); };
  for (const line of ["Bids are due January 18, 2027.", "Bids are due by Jan. 18.", "Bids close 18 January 2027.", "Bids close on 2027-01-18.", "Bids close 1/18/2027.", "Bids close in January 2027."]) assert.match(w(line, "Bids due January 18, 2027"), /your dated line already gives .*: leave the date out/, line);
  assert.match(w("The work runs 18 months from Mar. 2027.", "Work starts March 2027"), /already gives mar\. 2027/);
  assert.match(w("The work ends by year-end 2028.", "Work ends by December 31, 2028"), /already gives 2028/);
  assert.match(w("The work ends December 31, 2028.", "Work ends by end-2028"), /already gives december 31, 2028/);
  assert.equal(w("The work runs 18 months from March 2027.", "Bids due January 18, 2027"), "null");
  assert.equal(w("The 2027 revenue guide stands.", "Bids due January 18, 2027"), "null");
  assert.equal(checkLine({ line: "Bids are due January 18, 2027.", printed }), null, "without a dated line the date may stand in the line");
});

test("usesSize: a line that leans on the company sheet is told apart from one that does not", () => {
  const printed = { text: TEXT, size: SIZE, headline: HEADLINE, dates: [] };
  assert.equal(usesSize("About 25% of the $48M 2026 revenue guide.", printed), true);
  assert.equal(usesSize("The buyer pays $4.5M up front.", printed), false);
});

test("the guide's own examples pass the check", () => {
  const md = readFileSync(new URL("../grader/GRADER.md", import.meta.url), "utf8");
  const step = /^6b\. \*\*[\s\S]*?(?=^7\. \*\*)/m.exec(md)[0];
  const examples = [...step.matchAll(/^ {3}\| (?!Headline|---)([^|]+) \| ([^|]+) \|(?: ([^|]+) \|)?$/gm)].map((m) => ({ headline: m[1], line: m[2], watch: m[3] }));
  assert.deepEqual([examples.length, examples.filter((e) => e.watch).length, examples.filter((e) => /^none: /.test(e.watch)).length], [9, 4, 1]);
  const size = "Base $50M: FY2026 revenue guidance midpoint (sheet of 2026-11-18). Market cap $200M (2026-11-13).";
  const text = "The port may return any robot within 90 days of delivery, and pays half at signing. The agent keeps 3 percent of each sale. Two more years are optional. Shares owned after the sale: 225,000, under a plan of May 6, 2026. "
    + "The track brings 35 jobs by 2028. The county pays $2 million of the cost if the track stays open for 10 years. "
    + "Bids for a budget of $3 million are due January 22, 2027. Sensors on the road may stay for five years; the ban may not start before late February 2027. The sale should close around March 2027, and a third is paid later. He was at a sensor maker for nine years.";
  for (const { headline, line, watch } of examples) {
    const printed = { text, size, headline, dates: ["2026-12-04"] }, dated = watch && !watch.startsWith("none") ? watch : null;
    if (dated) assert.equal(checkWatch({ watch: dated, printed }), null, dated);
    assert.equal(checkLine({ line, names: ["TST"], cut: false, printed, watch: dated }), null, line);
  }
  // The rules the check holds a writer to are said in the step.
  for (const say of [/one date still to come/, /never in both/, /No such date, no dated line/, /mid-June\s+2027/, /"Less than", "under", "more than" and "over" must be true/]) assert.match(step, say);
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

test("text: news about a safe harbor or risk factors stays; the legal sentences that name them go", () => {
  const of = (body, kind = "page") => documentText({ source_kind: kind, body, parts_json: "{}", truncated: 0 }, "Another title entirely");
  const news = "Test Drones opens a second plant in Ohio with 120 jobs. ".repeat(6).trim();
  for (const s of ["The agency adopted a safe harbor for small drone makers.", "The annual report adds new risk factors about tariffs.", "The Safe Harbor for solar projects ends in July."]) {
    for (const body of [`${news}\n${s}\n${news}`, `${news} ${s} ${news}`]) for (const kind of ["page", "feed", "sec"]) assert.deepEqual(of(body, kind), { text: body, cut: false }, s);
  }
  // A title-case headline is news too, and what stands under it stays.
  for (const h of ["Safe Harbor for Battery Makers Extended", "Safe Harbor Deadline Moves to July"]) for (const kind of ["page", "sec"]) assert.equal(of(`${news}\n${h}\n${news}`, kind).text, `${news}\n${h}\n${news}`, h);
  for (const h of ["Safe Harbor", "Safe Harbor Statement", "Safe Harbor for Forward-Looking Statements"]) assert.equal(of(`${news}\n${h}\nPlans may change.`).text, news, h);
  for (const s of ["For more, see \u201cRisk Factors\u201d in our annual report on Form 10-K.", "Other risks are described under the heading Risk Factors in our filings.", "These statements rely on the safe harbor of Section 27A of the Securities Act.", "The Private Securities Litigation Reform Act gives a safe harbor for such statements."]) assert.equal(of(`${news} ${s}`).text, news, s);
});

test("text: a title that comes back only in the footer does not start the text there", () => {
  const title = "Test Drones opens second plant in Ohio", of = (body) => documentText({ source_kind: "page", body, parts_json: "{}", truncated: 0 }, title);
  const article = Array.from({ length: 8 }, (_, k) => `The maker said on Friday that hall ${k + 1} will build small drones for port crews and hire local staff.`).join("\n");
  const footer = `Most read\nTest Drones opens second plant in Ohio\n${"This site is run by a made-up publisher and shows made-up stories to its readers. ".repeat(3).trim()}`;
  const got = of(`A new hall for port crews\n${article}\n${footer}`);
  assert.ok(got.text.startsWith("A new hall for port crews\nThe maker said") && got.text.includes("hall 8"));
  assert.equal(got.cut, false);
  assert.equal(of(`A new hall for port crews ${article.replace(/\n/g, " ")} ${footer.replace(/\n/g, " ")}`).text.includes("hall 1 "), true, "on one line too");
  // The title above its article still drops what stands before it.
  assert.equal(of(`Another story in short: a made-up port buys two cranes and will use them from next year on.\n${title}\n${article}`).text, `${title}\n${article}`);
});

test("text: a title among other stories, before or after the article, and a short article under a long list", () => {
  const title = "Test Drones opens second plant in Ohio", of = (parts, sep) => documentText({ source_kind: "page", body: parts.join(sep), parts_json: "{}", truncated: 0 }, title);
  const article = (n) => Array.from({ length: n }, (_, k) => `The maker said on Friday that hall ${k + 1} will build small drones for port crews and hire local staff.`);
  const others = (n) => Array.from({ length: n }, (_, k) => `Another made-up story number ${k + 1} tells of a port that buys two cranes and will use them from next year on.`);
  for (const sep of ["\n", " "]) for (const [a, b] of [[4, 6], [8, 9]]) {
    for (const head of [["Most read"], ["Related stories"], []]) {
      const got = of(["A new hall for port crews", ...article(a), ...head, title, ...others(b)], sep);
      assert.ok(got.text.startsWith("A new hall for port crews") && got.text.includes(`hall ${a} `), `${head} ${a}`);
    }
    for (const head of [["Latest news"], []]) assert.equal(of([...head, ...others(b), title, ...article(3)], sep).text, [title, ...article(3)].join(sep));
  }
});

test("text: news that uses a legal page's phrase stays, and the legal sentence goes", () => {
  const news = "Test Drones opens a second plant in Ohio with 120 jobs. ".repeat(6).trim();
  const of = (s, kind) => documentText({ source_kind: kind, body: `${news}\n${s}\n${news}`, parts_json: "{}", truncated: 0 }, "Another title entirely").text;
  for (const kind of ["page", "sec"]) {
    for (const s of ["The memorandum does not constitute an offer and lapses on May 1, 2027.", "The maker undertakes no obligation to buy the 40 drones until the port signs.", "The words such as \"drone\" are banned in ads from May 2027.", "Test results differ materially from the first flight in March.",
      "The report, discussed in the Risk Factors section, says demand fell.", "The port faces risks and uncertainties over tariffs from May 2027.", "The seller gave no representations or warranties on the 40 drones."]) assert.equal(of(s, kind), `${news}\n${s}\n${news}`, s);
    for (const s of ["This press release does not constitute an offer to sell or the solicitation of an offer to buy any securities.", "The Company undertakes no obligation to publicly update or revise any statement.", "Actual results may differ materially from those we expect.", "These statements involve known and unknown risks and uncertainties.",
      "Words such as \u201cexpects\u201d and \u201cbelieves\u201d identify them.", "They can be identified by words such as", "These and other risks are described in the \u201cRisk Factors\u201d section of our annual report.", "We make no representation or warranty as to accuracy."]) assert.equal(of(s, kind), `${news}\n${news}`, s);
  }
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
