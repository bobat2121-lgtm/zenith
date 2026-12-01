// --- Rule ids a grade may cite ------------------------------------------------
// The ids that exist, built from the bundled rubric (memoised per rubric
// version), and the check of a grade's cited ids. An id never changes a grade:
// an unknown one is recorded, never refused.
//   core:<n> / aux:<n>   a numbered heading of core.md / auxiliary.md (## to ####)
//   floor:<id>           a floor of core.md's floor table
//   rung:<id>            the first column of core.md's event ladder table
//   reason:<r>           a reason flag
//   sheet:<T>            a company sheet; sheet:<T>:<slug> one of its ## / ### headings
//   peers                the peer notes
import { CORE, AUX_RUBRIC, COMPANIES, RUBRIC_VERSION, AUX_RUBRIC_VERSION } from "./rubric.generated.js";
import { parseFloors } from "./floors.js";
import { REASONS } from "./lib.js";
import { RULE_ID_RE } from "./grounding-shape.js";

export { RULE_ID_RE };
export const SLUG_MAX = 40;

// A sheet heading as an id part: lower case, "&" as "and", every run of other
// characters as "-", no "-" at either end, at most 40 characters.
export function slugHeading(text) {
  let out = "";
  let dash = false;
  for (const ch of String(text ?? "").toLowerCase().split("&").join(" and ")) {
    const ok = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9");
    if (ok) { out += ch; dash = false; } else if (!dash && out) { out += "-"; dash = true; }
  }
  out = out.slice(0, SLUG_MAX);
  while (out.endsWith("-")) out = out.slice(0, -1);
  return out;
}

// Lines outside code fences, so a sheet's front matter adds no heading.
function proseLines(md) {
  const lines = String(md ?? "").split(/\r?\n/);
  const out = [];
  let fence = false;
  for (const l of lines) {
    if (l.trimStart().startsWith("```")) { fence = !fence; continue; }
    if (!fence) out.push(l);
  }
  return out;
}

// The numbered heading ids of a rubric text ("## 4. Modifiers" → "4", "#### 4.2.1 Orders" → "4.2.1").
function headingNumbers(md) {
  const out = [];
  for (const l of proseLines(md)) {
    const m = /^#{2,4}\s+(\d+(?:\.\d+){0,3}[A-Z]?)\.?\s/.exec(l);
    if (m) out.push(m[1]);
  }
  return out;
}

// The rung ids: the backticked first column of the event ladder table (header excluded).
function rungIds(md) {
  const lines = proseLines(md);
  const start = lines.findIndex((l) => /^## 3\.\s/.test(l));
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length && !/^## /.test(lines[i]); i++) {
    const m = /^\|\s*`([a-z0-9_]+)`\s*\|/.exec(lines[i]);
    if (!m) continue;
    if (/^\|\s*:?-{3,}/.test(lines[i + 1] || "")) continue; // a header row
    out.push(m[1]);
  }
  return out;
}

function sheetIds(ticker, md) {
  const out = [`sheet:${ticker}`];
  for (const l of proseLines(md)) {
    const m = /^#{2,3}\s+(.+?)\s*#*\s*$/.exec(l);
    if (!m) continue;
    const slug = slugHeading(m[1]);
    if (slug) out.push(`sheet:${ticker}:${slug}`);
  }
  return out;
}

let memo = null;

// The set of known ids. Sources are injectable (tests use synthetic texts);
// the bundle's index is memoised by its two rubric versions.
export function ruleIndex({ core = CORE, aux = AUX_RUBRIC, sheets = COMPANIES, reasons = REASONS } = {}) {
  const bundled = core === CORE && aux === AUX_RUBRIC && sheets === COMPANIES && reasons === REASONS;
  const key = `${RUBRIC_VERSION}|${AUX_RUBRIC_VERSION}`;
  if (bundled && memo && memo.key === key) return memo.ids;
  const ids = new Set(["peers"]);
  for (const n of headingNumbers(core)) ids.add(`core:${n}`);
  for (const n of headingNumbers(aux)) ids.add(`aux:${n}`);
  for (const f of Object.keys(parseFloors(core))) ids.add(`floor:${f}`);
  for (const r of rungIds(core)) ids.add(`rung:${r}`);
  for (const r of reasons) ids.add(`reason:${r}`);
  for (const [t, md] of Object.entries(sheets || {})) for (const id of sheetIds(t, md)) ids.add(id);
  for (const id of [...ids]) if (!RULE_ID_RE.test(id)) ids.delete(id);
  if (bundled) memo = { key, ids };
  return ids;
}

// A grade's cited ids and the ids it implies (its reason flag, its known floor
// flags, its rung): { version, ids: [{ id, origin: "cited"|"implied", known: 0|1 }] }.
// Cited entries that are not id-shaped are left out (the shape check flags them).
export function checkRules(rules, grade, { pipeline = "coverage", index = null } = {}) {
  const known = index || ruleIndex();
  const out = [];
  const seen = new Set();
  const add = (id, origin) => {
    if (typeof id !== "string" || !RULE_ID_RE.test(id) || seen.has(id)) return;
    seen.add(id);
    out.push({ id, origin, known: known.has(id) ? 1 : 0 });
  };
  for (const r of Array.isArray(rules) ? rules : []) add(r, "cited");
  const flags = Array.isArray(grade?.flags) ? grade.flags : [];
  for (const f of flags) {
    if (typeof f !== "string") continue;
    if (f.startsWith("reason:")) add(f, "implied");
    else if (f.startsWith("floor:") && known.has(f)) add(f, "implied");
  }
  if (typeof grade?.rung === "string" && grade.rung) add(`rung:${grade.rung}`, "implied");
  return { version: pipeline === "aux" ? AUX_RUBRIC_VERSION : RUBRIC_VERSION, ids: out };
}
