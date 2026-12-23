// An analyst's list of names in, what the research starts from out.
//   node scripts/copy/resolve-names.mjs --copy=<id> --folder=<dir> [--list=<file>]
// The list is the folder's names.txt: one company name or ticker a line. Empty lines, lines that start with #, and
// whatever follows a | are skipped. The folder needs no copy.json yet.
//
// It writes names.json: for each name its ticker, SEC number (CIK), exchange, former names, last yearly revenue and share
// count as filed, market value, and insider_buys, which is 1 for a company worth under 2 billion dollars or of unknown
// value: only there are insiders' open-market purchases news. When the folder has a sources.json, insider_buys is set on
// the SEC row of each of these companies too, so running it again each quarter is the re-check; a publish brings it live.
//
// A name that fits no company, or more than one, is never guessed: it is printed and listed under "unclear" with what it
// could be, and the exit code is then 2. Put the ticker in the list instead and run it again.
//
// Read from sec.gov, two requests a second, with the contact address of shared.local.json (secrets.mjs) as it asks for;
// and one Nasdaq quote for each company.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Stop, jsonText, openFolder, parseArgs, runScript } from "./common.mjs";
import { sharedValue } from "./secrets.mjs";

export const SMALL_CAP_USD = 2_000_000_000;
export const URLS = Object.freeze({
  list: "https://www.sec.gov/files/company_tickers_exchange.json",
  company: (cik) => `https://data.sec.gov/submissions/CIK${cik}.json`,
  facts: (cik) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`,
  quote: (ticker) => `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/summary?assetclass=stocks`,
});
const SEC_GAP_MS = 500;
const TIMEOUT_MS = 30_000;
const CANDIDATES = 5;
const SHARES_MAX_AGE_MS = 400 * 86_400_000;

// --- The list -----------------------------------------------------------------------------------------------------
export const linesOf = (text) => [...new Set(text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).map((l) => l.split("|")[0].trim()).filter(Boolean))];

// A company's name without its legal form, its state ("/DE/"), its marks and its capitals.
const FORMS = new Set(["the", "inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "limited", "plc", "llc", "lp", "sa", "ag", "nv", "se", "ab", "asa", "and"]);
export function plainName(name) {
  const words = String(name).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\/[a-z]{2,3}\/?\s*$/, "").replace(/&/g, " and ").replace(/['’.]/g, "")
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && FORMS.has(words.at(-1))) words.pop();
  if (words.length > 1 && words[0] === "the") words.shift();
  return words.join(" ");
}
export const plainTicker = (t) => String(t).trim().replace(/^\$/, "").toUpperCase().replace(/-/g, ".");

// The SEC's list as [{ cik, name, ticker, exchange }], in its own order (the largest company first).
export function companiesOf(json) {
  const at = Object.fromEntries((json?.fields ?? []).map((f, i) => [f, i]));
  if (!["cik", "name", "ticker"].every((f) => f in at) || !Array.isArray(json.data)) throw new Stop("sec.gov's list of companies has another form than expected");
  return json.data.map((r) => ({ cik: String(r[at.cik]).padStart(10, "0"), name: r[at.name], ticker: plainTicker(r[at.ticker]), exchange: r[at.exchange] ?? null }));
}

// One line of the list. -> { company } or { why, candidates }. A ticker counts as one when it is written in capitals, or when no
// company's name begins with it, so an ordinary word is not taken for the ticker it happens to be.
export function match(line, companies) {
  const firstOf = (list) => { const seen = new Map(); for (const c of list) if (!seen.has(c.cik)) seen.set(c.cik, c); return [...seen.values()]; };
  const ticker = companies.find((c) => c.ticker === plainTicker(line)) ?? null;
  const plain = plainName(line);
  const same = firstOf(companies.filter((c) => plainName(c.name) === plain));
  const begins = firstOf(companies.filter((c) => plainName(c.name).startsWith(`${plain} `)));
  const several = (list) => ({ why: "it fits more than one company", candidates: firstOf(list).slice(0, CANDIDATES) });
  if (ticker && plainTicker(line) === line.replace(/^\$/, "")) {
    const others = same.filter((c) => c.cik !== ticker.cik);
    return others.length ? several([ticker, ...others]) : { company: ticker };
  }
  const byName = same.length ? same : begins;
  if (ticker && byName.some((c) => c.cik !== ticker.cik)) return several([ticker, ...byName]);
  if (byName.length > 1) return several(byName);
  if (byName.length === 1) return { company: byName[0] };
  return ticker ? { company: ticker } : { why: "the SEC lists no company of that name or ticker", candidates: [] };
}

// --- The figures --------------------------------------------------------------------------------------------------
const REVENUE = [["us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"], ["us-gaap", "Revenues"], ["us-gaap", "RevenuesNetOfInterestExpense"], ["us-gaap", "SalesRevenueNet"], ["ifrs-full", "Revenue"]];
const YEARLY = /^(?:10-K|20-F|40-F)/;
const days = (f) => (Date.parse(f.end) - Date.parse(f.start)) / 86_400_000;
const later = (a, b) => (a.end === b.end ? (a.filed > b.filed ? a : b) : a.end > b.end ? a : b);

// The last whole year of revenue in a yearly report, whichever of the usual tags is newest: { value, currency, start, end,
// form, filed, tag }, or null.
export function yearlyRevenue(facts) {
  const found = [];
  for (const [space, tag] of REVENUE) for (const [currency, list] of Object.entries(facts?.facts?.[space]?.[tag]?.units ?? {})) {
    const years = list.filter((f) => YEARLY.test(f.form ?? "") && f.start && days(f) > 345 && days(f) < 385);
    if (years.length) found.push({ ...years.reduce(later), currency, tag });
  }
  if (!found.length) return null;
  const newest = found.reduce((a, b) => (b.end > a.end || (b.end === a.end && b.val > a.val) ? b : a)); // one tag can hold a part of another's
  return { value: newest.val, currency: newest.currency, start: newest.start, end: newest.end, form: newest.form, filed: newest.filed, tag: newest.tag };
}
// The newest share count, or null: a company with several classes of shares stopped giving one here years ago.
export function shareCount(facts, now = Date.now()) {
  const list = facts?.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares ?? [];
  if (!list.length) return null;
  const f = list.reduce(later);
  if (now - Date.parse(f.end) > SHARES_MAX_AGE_MS) return null;
  return { value: f.val, as_of: f.end, form: f.form, filed: f.filed };
}
export function marketValue(quote) {
  const text = String(quote?.data?.summaryData?.MarketCap?.value ?? "").replace(/[$,\s]/g, "");
  const n = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : 0;
  return n > 0 ? n : null;
}
export const insiderBuys = (value) => (value === null || value < SMALL_CAP_USD ? 1 : 0);

// --- Everything together ------------------------------------------------------------------------------------------
// -> { names, unclear }
export async function resolveNames(lines, { fetch, sleep, contact, now = Date.now() }) {
  let asked = false;
  const get = async (url, headers) => {
    const r = await fetch(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: r.status, body: r.status === 200 ? await r.json() : null };
  };
  const sec = async (url) => {
    if (asked) await sleep(SEC_GAP_MS);
    asked = true;
    let r;
    try { r = await get(url, { "user-agent": `zenith-core ${contact}` }); } catch (e) { throw new Stop(`sec.gov gave no usable answer (${e?.name || "Error"})`); }
    if (r.status !== 200 && r.status !== 404) throw new Stop(`sec.gov answered ${r.status}${r.status === 403 || r.status === 429 ? ": it refuses for now, so wait ten minutes and check contact_email in shared.local.json" : ""}`);
    return r.body;
  };
  const companies = companiesOf(await sec(URLS.list));
  const names = [], unclear = [];
  for (const line of lines) {
    const m = match(line, companies);
    if (!m.company) { unclear.push({ line, ...m }); continue; }
    const { cik, ticker, exchange, name } = m.company;
    const twin = names.find((n) => n.cik === cik);
    if (twin) { unclear.push({ line, why: `it is ${twin.ticker} again, which "${twin.line}" names`, candidates: [] }); continue; }
    const company = await sec(URLS.company(cik)), facts = await sec(URLS.facts(cik));
    let value = null;
    try { value = marketValue((await get(URLS.quote(ticker), { "user-agent": "zenith/1.0" })).body); } catch { /* not known */ }
    names.push({
      line, ticker, name: company?.name ?? name, cik, exchange,
      tickers: companies.filter((c) => c.cik === cik).map((c) => c.ticker),
      former_names: (company?.formerNames ?? []).map((f) => ({ name: f.name, until: String(f.to ?? "").slice(0, 10) || null })),
      fiscal_year_end: /^\d{4}$/.test(company?.fiscalYearEnd ?? "") ? company.fiscalYearEnd.replace(/^(..)/, "$1-") : null,
      revenue: yearlyRevenue(facts), shares: shareCount(facts, now),
      market_value_usd: value, insider_buys: insiderBuys(value),
      sources: { company: URLS.company(cik), figures: URLS.facts(cik), market_value: URLS.quote(ticker) },
    });
  }
  return { names, unclear };
}

// insider_buys on the SEC rows of sources.json, by SEC number. -> { rows, changed }: how many rows it knows and changed.
export function markSources(rows, names) {
  const by = new Map(names.map((n) => [Number(n.cik), n.insider_buys]));
  let known = 0, changed = 0;
  for (const r of rows) {
    if (r?.list !== "covered" || r.adapter !== "edgar" || !by.has(Number(r.config?.cik))) continue;
    const want = by.get(Number(r.config.cik));
    known++;
    if ((r.insider_buys ?? 0) !== want) changed++;
    r.insider_buys = want;
  }
  return { known, changed };
}

const dollars = (n) => (n === null ? "value not known" : n >= 1e9 ? `$${(n / 1e9).toFixed(1)} billion` : `$${Math.round(n / 1e6)} million`);

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["list"] });
  const folder = openFolder(args);
  const file = args.list ? resolve(args.list) : join(folder, "names.txt");
  if (!existsSync(file)) throw new Stop(`no list of names: ${args.list ? "the file of --list" : "names.txt"} is missing`);
  const lines = linesOf(readFileSync(file, "utf8"));
  if (!lines.length) throw new Stop("the list holds no name");
  const now = (io.now ?? Date.now)();
  const { names, unclear } = await resolveNames(lines, { fetch: io.fetch, sleep: io.sleep, contact: sharedValue(folder, "contact_email"), now });

  const checked = new Date(now).toISOString().slice(0, 10);
  writeFileSync(join(folder, "names.json"), jsonText({ checked, small_cap_usd: SMALL_CAP_USD, names, unclear }));
  for (const n of names) io.log(`${n.ticker}  ${n.name}  CIK ${n.cik}  ${n.exchange ?? "no exchange"}  ${dollars(n.market_value_usd)}${n.insider_buys ? "  insider purchases kept" : ""}`);
  const at = join(folder, "sources.json");
  if (existsSync(at)) {
    let list;
    try { list = JSON.parse(readFileSync(at, "utf8")); } catch { throw new Stop("sources.json is not valid JSON"); }
    const { known, changed } = markSources(Array.isArray(list?.rows) ? list.rows : [], names);
    if (changed) writeFileSync(at, jsonText(list));
    io.log(`sources.json: insider purchases checked on ${known} SEC rows, ${changed} changed${changed ? " (publish.mjs brings it live)" : ""}`);
  }
  for (const u of unclear) io.log(`UNCLEAR  ${u.line}: ${u.why}${u.candidates.length ? `: ${u.candidates.map((c) => `${c.ticker} ${c.name}`).join("; ")}` : ""}`);
  io.log(`${names.length} of ${lines.length} names found, ${unclear.length} unclear -> names.json`);
  return unclear.length ? 2 : 0;
}

await runScript(import.meta.url, main);
