// The strict layout of a company sheet (rubric-template/company.md), used by
// scripts/build-rubric.mjs --strict-sheets. checkSheet(text, ticker) returns the problems of one
// sheet, [] when it is fine. It refuses what the readers would drop without an error: the title
// match and the hash (scripts/rubric-hash.mjs), the entity check (worker/src/entity-check.js), the
// calendar (worker/src/calendar.js) and the auxiliary floors (grader/aux-lines.mjs) each read a few
// fixed shapes and skip everything else. No imports from the Worker, so a build can always run it.
import { sheetTerms, frontMatterSpan } from "./rubric-hash.mjs";
import { lf } from "../worker/src/rubric-text.js";
import { parseFlowMap } from "../worker/src/industry-links.js";

export const LAYOUT = "1";

// Every front-matter key a sheet may carry. rubric-template/company.md and section 12 of
// rubric-template/core.md name the same keys (test/neutral-rubric-layout.test.js checks it).
export const SHEET_KEYS = Object.freeze({
  required: Object.freeze(["layout", "ticker", "name", "as_of", "asset_class", "fiscal_year_end", "currency", "base_usd", "base_basis",
    "tiny_usd", "lead_usd", "terms", "aliases", "match_traps", "thesis_drivers", "open_items"]),
  optional: Object.freeze(["filer_type", "cik", "exchange", "fx_as_of", "alt_base", "unit_base", "shares_outstanding", "market_cap_usd",
    "last_print", "next_print_expected", "key_customers", "anchor_holders", "removed", "status_events"]),
});

// The "## " headings, exact and in order. aux-lines and the calendar find their sections by these words.
export const SECTIONS = Object.freeze([
  "Identity & matching",
  "What the stock trades on",
  "Materiality bases",
  "Event ladder for this name",
  "Always surface (floors)",
  "Noise patterns",
  "Catalyst calendar",
  "Customers, programs, agencies & counterparties",
  "Competitors & read-through",
  "Source coverage gaps",
  "Grader notes",
]);

export const ASSET_CLASSES = Object.freeze(["operating", "treasury", "fund"]);
const LIST_KEYS = new Set(["terms", "aliases", "match_traps", "thesis_drivers", "open_items", "key_customers", "anchor_holders", "removed", "status_events"]);
const NAME_LISTS = ["terms", "aliases", "match_traps"]; // entries are names to match
const DATED_LISTS = { open_items: "{id, text, expires_at}", status_events: "{date, event}" }; // read only as "- {...}" lines
const TERM_MIN = 3; // rubric-hash.mjs buildMatch and entity-check.js drop anything shorter

const unquote = (s) => s.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
const noComment = (s) => s.replace(/(^|\s+)#[^"']*$/, "").trim();
const clip = (s) => { const t = String(s).trim(); return t.length > 60 ? `${t.slice(0, 60)}...` : t; };

// A real calendar day, YYYY-MM-DD, in the years the calendar reads (20xx).
export function realDate(s) {
  const m = /^(20\d\d)-(\d\d)-(\d\d)$/.exec(String(s ?? ""));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
// A status event may also carry a month, a quarter or a year ("2027-03", "Q1 2027", "2027").
const eventDate = (s) => realDate(s) || /^(20\d\d-(0[1-9]|1[0-2])|Q[1-4] 20\d\d|20\d\d)$/.test(String(s ?? ""));

// The front matter as { key: { value, items } }, with the problems of its lines. A list is either
// "key: [a, b]" on one line or "key:" and then one "  - entry" line per entry with nothing between.
function readFront(fm, problems) {
  const keys = new Map();
  let key = null, broken = false;
  for (const line of fm.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) { broken = true; continue; }
    const top = /^([A-Za-z_]\w*):(?:[ \t]+(.*))?$/.exec(line);
    if (top) {
      key = top[1];
      broken = false;
      if (keys.has(key)) problems.push(`front matter: ${key} appears twice`);
      else keys.set(key, { value: (top[2] ?? "").trim(), items: [] });
      continue;
    }
    const item = /^[ \t]+-[ \t]+(.*)$/.exec(line);
    if (!item || !key || !LIST_KEYS.has(key)) { problems.push(`front matter: nothing reads the line "${clip(line)}"`); continue; }
    if (broken) problems.push(`front matter: ${key} has a blank or comment line before "${clip(line)}", so the rest of the list is dropped`);
    keys.get(key).items.push(item[1].trim());
  }
  return keys;
}

// The entries of a bracketed one-line list, as the title match splits them.
const bracketed = (value) => (value.slice(1, -1).match(/\s*(?:"[^"]*"|'[^']*'|[^,]+)/g) || []).map(unquote).filter(Boolean);

// The readers end a quoted entry at its next quote, so each must run to a comma or the end. A name with
// a quote mark inside single quotes ('Testco''s Marine') would be read as two names, or kept as typed.
function wholeEntries(value) {
  for (let s = value.slice(1, -1).trim(); s;) {
    if (s[0] === ",") { s = s.slice(1).trim(); continue; }
    const m = /^(?:"[^"]*"|'[^']*'|[^,"'][^,]*)/.exec(s);
    if (!m) return false;
    s = s.slice(m[0].length).trim();
    if (s && s[0] !== ",") return false;
  }
  return true;
}
const singleQuoteInside = (entry) => entry.includes("''") || (entry.startsWith("{") ? /term:\s*'[^']*'(?!\s*[,}])/.test(entry) : entry.startsWith("'") && !/^'[^']*'$/.test(entry));
const IN_DOUBLE_QUOTES = "has a quote mark inside a quoted name; write the name in double quotes, with nothing after the closing one";

function checkList(key, { value, items }, problems) {
  const say = (p) => problems.push(`front matter: ${key} ${p}`);
  if (value.startsWith("[")) {
    if (!/^\[[^\[\]]*\]$/.test(value)) { say(`must open and close its brackets on one line, with nothing after them and no list or comment inside (got "${clip(value)}")`); return []; }
    if (value.includes("{")) { say("holds a {...} entry inside brackets, which is dropped; write each as its own \"  - {...}\" line"); return []; }
    if ((value.match(/"/g) || []).length % 2) say("has an unclosed quote");
    else if (!wholeEntries(value)) say(IN_DOUBLE_QUOTES);
    if (items.length) say("has both a bracketed list and \"- \" lines");
    const list = bracketed(value);
    if (DATED_LISTS[key] && list.length) say(`must be [] or one "  - ${DATED_LISTS[key]}" line per entry`);
    return DATED_LISTS[key] ? [] : list;
  }
  if (noComment(value)) { say(`must be a bracketed list or "  - " lines (got "${clip(value)}")`); return []; }
  if (!items.length) { say("is empty; write [] for none"); return []; }
  return items;
}

// The text of a name entry: a plain string, or the term of a "{term: ..., case: ...}" entry.
const termOf = (entry) => {
  if (!entry.startsWith("{")) return unquote(entry);
  const m = /term:\s*("[^"]*"|'[^']*'|[^,}]+)/.exec(entry);
  return m ? unquote(m[1]) : null;
};

function checkNames(key, list, problems) {
  const seen = new Set();
  for (const entry of list) {
    const say = (p) => problems.push(`front matter: ${key} entry "${clip(entry)}" ${p}`);
    if (entry.startsWith("{") && !/\}$/.test(noComment(entry))) { say("does not close its brace on its own line"); continue; }
    if (!entry.startsWith("{") && /\s#/.test(entry)) say("has a comment after it, which would become part of the name");
    if ((entry.match(/"/g) || []).length % 2) say("has an unclosed quote");
    if (entry.includes("\\")) say("holds a backslash; the title match does not read an escaped quote, so write the name without quotes inside it");
    else if (singleQuoteInside(noComment(entry))) say(IN_DOUBLE_QUOTES);
    const term = termOf(entry);
    if (!term) { say("has no term"); continue; }
    // A trap may hold alternatives ("a | b", "a / b"), each matched on its own.
    const parts = key === "match_traps" ? term.split("|").flatMap((p) => p.split(" / ")).map((p) => p.trim()) : [term];
    for (const p of parts) if ([...p].length < TERM_MIN) say(`is shorter than ${TERM_MIN} characters and is never matched`);
    if (seen.has(entry)) say("appears twice");
    seen.add(entry);
  }
}

function checkIds(key, list, problems) {
  const seen = new Set();
  for (const entry of list) {
    const say = (p) => problems.push(`front matter: ${key} entry "${clip(entry)}" ${p}`);
    let id = entry.startsWith("{") ? null : unquote(entry);
    let map = null;
    if (entry.startsWith("{")) {
      map = parseFlowMap(noComment(entry));
      if (!map) { say("is not one {key: value, ...} line"); continue; }
      id = map.id ?? null;
    } else if (key !== "thesis_drivers") { say(`must be ${DATED_LISTS[key]}`); continue; }
    if (key === "status_events") {
      if (!map.event?.trim()) say("has no event");
      if (!eventDate(map.date)) say(`has no date it can be filed under (got "${clip(map.date ?? "")}"; write YYYY-MM-DD, YYYY-MM, "Q1 2027" or a year)`);
      if (id == null) continue; // an id is optional here
    }
    if (key === "open_items") {
      if (!map.text?.trim()) say("has no text");
      const dates = ["expires_at", "target"].filter((k) => map[k] != null);
      if (!dates.length) say("has no expires_at date");
      for (const k of dates) if (!realDate(map[k])) say(`has ${k} "${clip(map[k])}", which is not a real YYYY-MM-DD date`);
    }
    if (!/^[A-Za-z0-9_]+$/.test(id ?? "")) say("needs an id of letters, digits and _");
    else if (seen.has(id)) say(`repeats the id ${id}`);
    seen.add(id);
  }
}

// A number above zero, plain digits; null when it is not one.
function amount(value) {
  const v = noComment(value);
  return /^\d+(\.\d+)?$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

function checkFront(fm, ticker, problems) {
  const say = (p) => problems.push(`front matter: ${p}`);
  const keys = readFront(fm, problems);
  for (const k of SHEET_KEYS.required) if (!keys.has(k)) say(`${k} is missing`);
  for (const k of keys.keys()) if (!SHEET_KEYS.required.includes(k) && !SHEET_KEYS.optional.includes(k)) say(`${k} is not a key of this layout`);
  const value = (k) => unquote(noComment(keys.get(k)?.value ?? ""));
  if (keys.has("layout") && value("layout") !== LAYOUT) say(`layout must be ${LAYOUT}`);
  if (keys.has("ticker") && value("ticker") !== ticker) say(`ticker "${clip(value("ticker"))}" is not the file's ticker ${ticker}`);
  if (value("name").includes("\\")) say("name holds a backslash, which stays in the name; write it without an escaped quote");
  else if (singleQuoteInside(noComment(keys.get("name")?.value ?? ""))) say(`name ${IN_DOUBLE_QUOTES}`);
  if (keys.has("as_of") && !realDate(value("as_of"))) say(`as_of "${clip(value("as_of"))}" is not a real YYYY-MM-DD date`);
  if (keys.has("asset_class") && !ASSET_CLASSES.includes(value("asset_class"))) say(`asset_class must be one of ${ASSET_CLASSES.join(", ")}`);
  if (keys.has("currency") && !/^[A-Z]{3}$/.test(value("currency"))) say("currency must be a three-letter code");
  for (const k of [...SHEET_KEYS.required, ...SHEET_KEYS.optional]) {
    if (keys.has(k) && !LIST_KEYS.has(k) && !value(k)) say(`${k} is empty`);
  }

  // Dollar lines: numbers in order. The shares of the base they stand for are the analyst's choice.
  const num = (k) => (keys.has(k) ? amount(keys.get(k).value) : null);
  const tiny = num("tiny_usd"), lead = num("lead_usd"), base = num("base_usd");
  if (keys.has("base_usd") && base == null && value("base_usd") !== "null") say("base_usd must be a number above zero, or null with the reason in base_basis");
  for (const [k, n] of [["tiny_usd", tiny], ["lead_usd", lead]]) if (keys.has(k) && n == null) say(`${k} must be a number above zero`);
  if (tiny != null && lead != null && tiny >= lead) say("tiny_usd must be below lead_usd");
  if (lead != null && base != null && lead > base) say("lead_usd is above base_usd");

  for (const k of LIST_KEYS) {
    if (!keys.has(k)) continue;
    const list = checkList(k, keys.get(k), problems);
    if (NAME_LISTS.includes(k)) checkNames(k, list, problems);
    else if (k === "thesis_drivers" || DATED_LISTS[k]) checkIds(k, list, problems);
  }
}

// text: the whole sheet; ticker: from its file name. Returns the problems, [] when it loads in full.
export function checkSheet(text, ticker) {
  const problems = [];
  const md = lf(text);
  if (md.includes("{{")) problems.push("a template place is left unfilled ({{)");
  if (/[\u2028\u2029]/.test(md)) problems.push("a line separator character (U+2028 or U+2029) splits a line for some readers; use a plain line break");
  if (/\bowner:\s?\d/i.test(md)) problems.push("a line carries an owner:<date> mark; in this layout every line counts and none is marked");
  // aux-lines.mjs splits a line on a lone CR; the calendar and the sections here do not.
  if (md.includes("\r")) problems.push("a lone carriage return (CR) splits a line for some readers; use a plain line break");
  const span = md.startsWith("---\n") ? frontMatterSpan(md) : null;
  if (!span) { problems.push("no front matter: the file must start with a --- line and close the block with another"); return problems; }
  checkFront(md.slice(span.start, span.end), ticker, problems);
  if (!sheetTerms(md).some((t) => [...t].length >= TERM_MIN)) {
    problems.push("front matter: terms holds no plain name, so no title would match this company (entries marked case: sensitive or with a requires rule do not count)");
  }

  const found = [];
  let titles = 0;
  for (const line of md.slice(span.end + "\n---".length).split("\n")) {
    if (/^## /.test(line)) { found.push(line.slice(3).trim()); continue; }
    if (/^##[^#]/.test(line) || line === "##") problems.push(`heading "${clip(line)}" needs one space after ##`);
    if (!/^#\s/.test(line)) continue;
    if (found.length) problems.push(`the "# " line "${clip(line)}" ends the section it is in, so the lines under it are not read; use ### inside a section`);
    else if (++titles > 1) problems.push(`more than one "# " title line ("${clip(line)}")`);
  }
  for (const h of SECTIONS) if (!found.includes(h)) problems.push(`section "## ${h}" is missing`);
  for (const h of found) if (!SECTIONS.includes(h)) problems.push(`section "## ${clip(h)}" is not in this layout`);
  const known = found.filter((h) => SECTIONS.includes(h));
  const repeated = known.filter((h, i) => known.indexOf(h) !== i);
  for (const h of new Set(repeated)) problems.push(`section "## ${h}" appears more than once`);
  if (!repeated.length && known.some((h, i) => i > 0 && SECTIONS.indexOf(h) < SECTIONS.indexOf(known[i - 1]))) problems.push("the sections are not in the layout's order");
  return problems;
}
