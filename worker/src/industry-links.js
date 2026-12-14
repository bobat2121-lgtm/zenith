// The front-matter flow-list reader and the industry_links parser (core.md section 9A), moved here
// from scripts/owner-marks.mjs (which re-exports them) so the Worker can read a stored rubric copy's
// industry_links the same way the build does (evaluation redesign step 2, packs.js). The package has
// no YAML library, so this is a small parser for the one shape the sheets use. Only rubric-text.js
// is imported: no Node globals.
import { lf, frontMatter } from "./rubric-text.js";

// `key: "value"` pairs of one flow map; values are double- or single-quoted
// strings (double quotes allow \" and \\) or bare words up to the next comma.
// Every value is returned as a string.
export function parseFlowMap(text) {
  const body = text.trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  const out = {};
  const re = /\s*(\w+):\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^,}]*)\s*(,|$)/y;
  const inner = body.slice(1, -1);
  let pos = 0;
  while (pos < inner.length) {
    if (!inner.slice(pos).trim()) break;
    re.lastIndex = pos;
    const m = re.exec(inner);
    if (!m) return null;
    const raw = m[2].trim();
    // A value that opens with a quote must be exactly one quoted string.
    if (/^["']/.test(raw) && !/^(?:"(?:[^"\\]|\\.)*"|'[^']*')$/.test(raw)) return null;
    let v = raw;
    if (v.startsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, "$1");
    else if (v.startsWith("'")) v = v.slice(1, -1);
    out[m[1]] = v;
    pos = re.lastIndex;
  }
  return out;
}

// One YAML list of flow maps under `key` in a sheet's front matter: `key: []`
// or indented "- {a: ..., b: ...}" lines (blank and comment lines skipped; an
// unindented line ends the list). Every entry needs every field in `fields`
// and no other key. Returns null when the front matter has no `key`, else
// { entries: [the valid flow maps, in order], errors: [] }.
export function parseFlowList(frontMatter, key, fields) {
  const lines = lf(frontMatter).split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at < 0) return null;
  const shape = `{${fields.join(", ")}}`;
  const rest = lines[at].slice(key.length + 1).replace(/\s+#.*$/, "").trim();
  const entries = [];
  const errors = [];
  if (rest === "[]") {
    if (/^\s+-\s/.test(lines[at + 1] || "")) errors.push(`${key}: [] is followed by list entries`);
    return { entries, errors };
  }
  if (rest !== "") return { entries, errors: [`${key} must be [] or a list of ${shape} (got "${rest}")`] };
  for (const l of lines.slice(at + 1)) {
    // Blank and comment lines inside the list are skipped; an unindented line
    // ends the list; any other indented line is an error, not a silent stop.
    if (!l.trim() || /^\s+#/.test(l)) continue;
    if (/^\S/.test(l)) break;
    if (!/^\s+-\s/.test(l)) { errors.push(`${key} line is not a "- ${shape}" list item: ${l.trim()}`); continue; }
    const entry = parseFlowMap(l.replace(/^\s+-\s+/, "").replace(/\s+#[^"']*$/, ""));
    if (!entry) { errors.push(`${key} entry is not a ${shape} flow map: ${l.trim()}`); continue; }
    const keys = Object.keys(entry);
    const missing = fields.filter((f) => !entry[f]);
    const extra = keys.filter((k) => !fields.includes(k));
    if (missing.length) errors.push(`${key} entry lacks ${missing.join(", ")}: ${l.trim()}`);
    if (extra.length) errors.push(`${key} entry has unknown keys ${extra.join(", ")}: ${l.trim()}`);
    if (!missing.length && !extra.length) entries.push(entry);
  }
  if (!entries.length && !errors.length) errors.push(`${key} is empty: write ${key}: []`);
  return { entries, errors };
}

// industry_links (core.md section 9A, the phase 2 candidate): a list of
// {id, kind, area, actors, core} flow maps. kind is regulator, policy or
// budget; core is the literal true or false (bare or quoted), coerced to a
// boolean; ids are unique within a sheet. Returns null when the front matter
// has no industry_links key, else { links: [{id, kind, area, actors, core}], errors }.
export const INDUSTRY_FIELDS = ["id", "kind", "area", "actors", "core"];
export const INDUSTRY_KINDS = ["regulator", "policy", "budget"];
export function parseIndustryLinks(frontMatter) {
  const parsed = parseFlowList(frontMatter, "industry_links", INDUSTRY_FIELDS);
  if (!parsed) return null;
  const links = [];
  const errors = [...parsed.errors];
  const seen = new Set();
  for (const e of parsed.entries) {
    const bad = [];
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(e.id)) bad.push(`id "${e.id}" must be lower-case letters, digits and _`);
    if (!INDUSTRY_KINDS.includes(e.kind)) bad.push(`kind "${e.kind}" must be one of ${INDUSTRY_KINDS.join(", ")}`);
    if (e.core !== "true" && e.core !== "false") bad.push(`core "${e.core}" must be true or false`);
    if (seen.has(e.id)) bad.push(`duplicate id "${e.id}"`);
    if (bad.length) { errors.push(`industry_links entry ${e.id}: ${bad.join("; ")}`); continue; }
    seen.add(e.id);
    links.push({ id: e.id, kind: e.kind, area: e.area, actors: e.actors, core: e.core === "true" });
  }
  return { links, errors };
}

// INDUSTRY for a set of sheets: {T: {id: {core}}}, plus the parse problems (scripts/build-rubric.mjs
// bundles the map as INDUSTRY; packs.js recomputes it from a stored copy's sheets).
export function industryOf(companies) {
  const map = {}, problems = [];
  for (const [t, md] of Object.entries(companies)) {
    const parsed = parseIndustryLinks(frontMatter(md) || "");
    if (!parsed) continue;
    for (const e of parsed.errors) problems.push(`${t}: ${e}`);
    if (parsed.links.length) map[t] = Object.fromEntries(parsed.links.map((l) => [l.id, { core: l.core }]));
  }
  return { map, problems };
}
