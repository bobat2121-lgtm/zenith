// Fills the neutral rubric templates in rubric-template/ (core.md, auxiliary.md, company.md).
//   renderTemplate(name, values)       the template with every {{PLACE}} filled. One pass: a value is
//                                      never read again for places or for "$&". Throws on a place
//                                      without a value, a value without a place, and a value holding "{{".
//   coveredList(companies, tickers)    the one-line covered list both rubrics hold, from the sheets
//                                      ({ticker: sheet text}): "TST Testco (Unit) · TS.B Other"
//
// Places: core.md and auxiliary.md take COVERED_LIST (coveredList) and ANALYST_RULES (the analyst's
// own rules as Markdown without headings; "" for none). company.md takes the sheet's fields, one line
// each, its lists either "[a, b]" or "\n  - {...}" lines, and its sections as Markdown;
// OPTIONAL_KEYS ("" for none) is whole "key: value" lines. scripts/sheet-layout.mjs checks the result.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { frontMatter, sheetTerms } from "./rubric-hash.mjs";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "rubric-template");
export const TEMPLATES = Object.freeze(["core.md", "auxiliary.md", "company.md"]);
const PLACE = /\{\{([^{}]*)\}\}/g;
const MAY_BE_EMPTY = new Set(["ANALYST_RULES", "OPTIONAL_KEYS"]);
const BREAK = /\r\n|[\n\r\u2028\u2029]/; // every break a /^.../m pattern starts a line after

export const readTemplate = (name) => {
  if (!TEMPLATES.includes(name)) throw new Error(`no template ${name} (${TEMPLATES.join(", ")})`);
  return readFileSync(join(DIR, name), "utf8").replace(/\r\n/g, "\n");
};

function checkValue(name, place, v) {
  if (typeof v !== "string" || (!v.trim() && !MAY_BE_EMPTY.has(place))) throw new Error(`${name}: {{${place}}} is not filled`);
  // The strict build and the sheet check take any "{{" in a finished file for a place left unfilled.
  if (v.includes("{{")) throw new Error(`${name}: the text given for ${place} holds "{{", which marks a place in the template; write it another way`);
  if (place === "COVERED_LIST" && BREAK.test(v.trim())) throw new Error(`${name}: COVERED_LIST must be one line`);
  // The Worker finds the band table, the floor table and the rule ids by heading, so a heading in
  // the analyst's rules could replace or add to them.
  if (place === "ANALYST_RULES") {
    const heading = v.split(BREAK).find((l) => /^\s*#{1,6}(\s|$)/.test(l));
    if (heading !== undefined) throw new Error(`${name}: ANALYST_RULES holds the heading line "${heading.trim().slice(0, 60)}"; write it as plain text or a bold line`);
  }
}

// values: { PLACE: string }. A string that is only spaces fills ANALYST_RULES and OPTIONAL_KEYS alone.
export function fillTemplate(name, text, values) {
  const places = new Set([...text.matchAll(PLACE)].map((m) => m[1]));
  for (const p of places) checkValue(name, p, Object.hasOwn(values ?? {}, p) ? values[p] : undefined);
  for (const p of Object.keys(values ?? {})) if (!places.has(p)) throw new Error(`${name} has no place {{${p}}}`);
  return text.replace(PLACE, (m, p) => values[p].replace(/\r\n?/g, "\n").replace(/\n+$/, ""));
}
export const renderTemplate = (name, values) => fillTemplate(name, readTemplate(name), values);

// companies: { ticker: sheet text }; tickers: the covered tickers, in the order to list them. Each
// company is its sheet's `name` and, in brackets, its other plain `terms` (units, brands, products),
// the names that make an item the company's own.
export function coveredList(companies, tickers) {
  if (!tickers?.length) throw new Error("the covered list is empty");
  const SEPARATOR = " · "; // build-rubric.mjs splits the list on it
  const clean = (t, s) => {
    if (BREAK.test(s) || s.includes("·")) throw new Error(`${t}: "${s.slice(0, 60)}" holds a line break or "·", which would split the covered list`);
    return s;
  };
  return tickers.map((t) => {
    const sheet = companies?.[t];
    if (typeof sheet !== "string") throw new Error(`${t}: no sheet for the covered list`);
    const line = /^name:[ \t]*([^\n]+)/m.exec(frontMatter(sheet) || "");
    const name = line ? line[1].trim().replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "").trim() : "";
    if (!name) throw new Error(`${t}: the sheet has no name for the covered list`);
    const seen = new Set([name.toLowerCase(), t.toLowerCase()]);
    const others = sheetTerms(sheet).filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
    return `${t} ${clean(t, name)}${others.length ? ` (${others.map((x) => clean(t, x)).join(", ")})` : ""}`;
  }).join(SEPARATOR);
}
