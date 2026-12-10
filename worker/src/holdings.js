// The holding label: "[<holding>] " in front of a covered fund's card title, added at display time only.
// One function for every title surface that shows it: the portal cards (itemCard: feed, Company, Today, Brief,
// Search and Item pages) and the /v1/feed JSON the app reads (holding, holding_title).
//
// Data: covered.json holdings (scripts/sync-covered.mjs buildHoldings), per covered ticker T:
//   keys:  { source key: short name } for the keys about one holding that file under T;
//   names: { short name: [names] }, the short name first, then names T's sheet already writes.
//
// The rule (one input, computed the same way everywhere):
//   1. Scope: a card whose ticker (the shown grade's, else the item's) has holdings.
//   2. Subject: a row from a holding key -> that holding. Any other row of that ticker -> the holding whose names
//      appear as whole words in the stored original title, when exactly one does. Never the grader's headline
//      and never the excerpt. No holding named, or two or more: no subject, no label.
//   3. Label = "[" + short name + "] ", at most one leading bracket group: a text that already starts with
//      "[<short name>]" is left as it is; a leading "[<ticker>]" tag is replaced by the label; any other leading
//      bracket group is left and nothing is added.
//   4. On screen, a name the text starts with right after the label (the short name or a listed name, followed by a
//      space and then a word) is dropped and the next letter capitalised, unless the name is one of two subjects ("<name> and ...",
//      "<name> with ..."), where dropping it would change the meaning. A possessive ("Acme Robotics' ...") is left as it is.
//   5. Display only: stored titles, headlines, grader input, story dedupe and the search index never change. One routing
//      use: with ROUTE_NAMED on, the ingest name gate (ingest.js nameExempt) keeps a holding key's row, and a holdings
//      ticker's row naming exactly one holding in its title, on Coverage under the fund.
// Other covered names get no label until the catalog gives them holdings.
// Imports covered.json only.
import COVERED from "./covered.json";

const own = (o, k) => o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// An all-capitals name (an acronym such as QRX) matches only as written; any other name ignores case.
const nameRe = (name, { start = false } = {}) => {
  const n = escRe(name);
  const flags = /\p{Ll}/u.test(name) ? "iu" : "u";
  const tail = "(?![\\p{L}\\p{N}])";
  return start ? new RegExp(`^${n}${tail}`, flags) : new RegExp(`(?<![\\p{L}\\p{N}])${n}${tail}`, flags);
};

// { T: { keys: Map(key -> short), names: Map(short -> [names]), any: [[short, [RegExp]]] } } from a holdings map.
export function compileHoldings(map) {
  const out = {};
  for (const [t, h] of Object.entries(map && typeof map === "object" ? map : {})) {
    if (!h || typeof h !== "object") continue;
    const keys = new Map(Object.entries(own(h, "keys") ? h.keys : {}).filter(([, v]) => typeof v === "string" && v.trim()));
    const names = Object.entries(own(h, "names") ? h.names : {}).map(([short, list]) => [short,
      [...new Set([short, ...(Array.isArray(list) ? list : [])].filter((n) => typeof n === "string" && n.trim().length >= 2))]]);
    for (const short of new Set(keys.values())) if (!names.some(([s]) => s === short)) names.push([short, [short]]);
    const any = names.map(([short, list]) => [short, list.map((n) => nameRe(n))]);
    out[t] = { keys, names: new Map(names), any };
  }
  return out;
}

let compiled = compileHoldings(COVERED.holdings);

// Tests only: swap the holdings map (null restores the bundled one).
export function setHoldingsForTest(map) {
  compiled = compileHoldings(map === null ? COVERED.holdings : map);
}

// The tickers with holdings (in the catalog's order).
export const holdingTickers = () => Object.keys(compiled);

// The holding a source key is about, under ticker T (when given) or any ticker; null when it is no holding key.
export function holdingKeyOf(key, ticker = null) {
  const k = String(key ?? "");
  for (const [t, h] of Object.entries(compiled)) {
    if (ticker && t !== ticker) continue;
    if (h.keys.has(k)) return h.keys.get(k);
  }
  return null;
}

// The holding a stored original title names under ticker T: exactly one holding named, else null.
export function holdingInTitle(title, ticker) {
  const h = own(compiled, String(ticker ?? "")) ? compiled[ticker] : null;
  const t = String(title ?? "");
  if (!h || !t) return null;
  const hits = h.any.filter(([, res]) => res.some((re) => re.test(t))).map(([short]) => short);
  return hits.length === 1 ? hits[0] : null;
}

// holdingFor({ ticker, grade_ticker?, source_key, title }) -> the card's holding short name, or null.
// title: the STORED ORIGINAL title (never the grader's headline). The shown ticker is the grade's, else the item's.
export function holdingFor(row) {
  const t = String(row?.grade_ticker || row?.ticker || "");
  if (!own(compiled, t)) return null;
  // A holding key's row filed under another name (an item graded for another ticker) is not this fund's card.
  return compiled[t].keys.get(String(row?.source_key ?? "")) || holdingInTitle(row?.title, t);
}

// labelText(text, short, ticker) -> the text as shown: the label in front (rule 3) and a repeated name dropped
// (rule 4). With no short name, the text unchanged.
export function labelText(text, short, ticker = null) {
  const s = String(text ?? "");
  const name = typeof short === "string" ? short.trim() : "";
  if (!name) return s;
  let rest = s.replace(/^\s+/, "");
  const m = /^\[([^\]\n]{0,80})\]\s*/.exec(rest);
  if (m) {
    if (m[1].trim() === name) return s;
    if (!ticker || m[1].trim().toUpperCase() !== String(ticker).toUpperCase()) return s;
    rest = rest.slice(m[0].length);
  }
  return `[${name}] ${dropRepeat(rest, name, ticker)}`;
}

const CO_SUBJECT = /^(and|&|or|with|plus|vs\.?|x)\s/i;

// Rule 4: the text without a leading name of the label's own holding (its short name or a listed name), the next
// letter capitalised; unchanged when nothing would be left. Another holding's name is never dropped.
function dropRepeat(rest, short, ticker) {
  const tables = ticker && own(compiled, ticker) ? [compiled[ticker]] : Object.values(compiled);
  const names = new Set([short, ...tables.flatMap((h) => h.names.get(short) || [])]);
  // Longest first, so "Acme Robotics" is dropped before "Acme" is tried.
  const leads = [...names].sort((a, b) => b.length - a.length).map((n) => [n, nameRe(n, { start: true })]);
  for (const [, re] of leads) {
    const m = re.exec(rest);
    if (!m) continue;
    // Only "<name> <more>": a possessive, a comma or the bare name keeps the text as it is.
    if (rest[m[0].length] !== " ") return rest;
    const after = rest.slice(m[0].length).replace(/^ +/, "");
    // A name that is one of two subjects ("Acme Robotics and Zeta team up") stays: dropping it would change the meaning.
    // So does a name not followed by a word ("Acme Robotics - Press release", "Acme Robotics (Acme Labs) ..."): the
    // label would then sit in front of punctuation or the name again.
    if (!/^[\p{L}\p{N}]/u.test(after) || CO_SUBJECT.test(after)) return rest;
    return after[0].toUpperCase() + after.slice(1);
  }
  return rest;
}

// holdingTitle(row, text) -> { holding, text }: the card's holding (holdingFor on the row's stored title) and the
// shown text with its label, or { holding: null, text } unchanged.
export function holdingTitle(row, text) {
  const holding = holdingFor(row);
  if (!holding) return { holding: null, text: String(text ?? "") };
  return { holding, text: labelText(text, holding, String(row?.grade_ticker || row?.ticker || "")) };
}
