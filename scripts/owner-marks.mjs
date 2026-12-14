// owner_marks in a sheet's front matter (plans/round7-driver-coverage.md 4.1.2).
// One format only:
//   owner_marks: []
// or a YAML list of flow maps, one per owner-marked section:
//   owner_marks:
//     - {line: "Driver lines", mark: "owner:2026-11-24", overrides: "core 1 ..."}
// `line` is the section heading without its "(owner:<date>)" suffix, so each
// entry must match a "## <line> (<mark>)" heading in the same sheet. The
// package has no YAML library, so this is a small parser for that shape only.
// The same list reader serves the phase 2 candidate's industry_links
// (parseFlowList, parseIndustryLinks), and ownerSectionsEqual checks that a
// candidate sheet (rubric/candidate/) leaves every owner-marked section alone.

import { parseFlowMap, parseFlowList, parseIndustryLinks, INDUSTRY_FIELDS, INDUSTRY_KINDS } from "../worker/src/industry-links.js";

// The flow-list reader and industry_links live in worker/src/industry-links.js (no Node imports), so
// the Worker reads a stored rubric copy's industry_links the same way (packs.js); re-exported here.
export { parseFlowMap, parseFlowList, parseIndustryLinks, INDUSTRY_FIELDS, INDUSTRY_KINDS };

const FIELDS = ["line", "mark", "overrides"];
const MARK = /^owner:(\d{4})-(\d{2})-(\d{2})$/;
const lf = (s) => String(s ?? "").replace(/\r\n/g, "\n");

// frontMatter: the sheet's front-matter text. Returns null when the sheet has
// no owner_marks key, else { marks: [{line, mark, overrides}], errors: [] }.
export function parseOwnerMarks(frontMatter) {
  const parsed = parseFlowList(frontMatter, "owner_marks", FIELDS);
  if (!parsed) return null;
  const marks = [];
  const errors = [...parsed.errors];
  const seen = new Set();
  for (const entry of parsed.entries) {
    const key = `${entry.line}\u0000${entry.mark}`;
    if (seen.has(key)) errors.push(`owner_marks has a duplicate entry for "${entry.line}" (${entry.mark})`);
    else { seen.add(key); marks.push({ line: entry.line, mark: entry.mark, overrides: entry.overrides }); }
  }
  return { marks, errors };
}

// The text of each "## <line> (owner:<date>)" section, keyed by its heading
// line: from the heading up to the next "## " heading.
function ownerSections(md) {
  const lines = lf(md).split("\n");
  const out = new Map();
  for (let i = 0; i < lines.length; i++) {
    if (!/^## .+ \(owner:[^)]*\)\s*$/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !/^## /.test(lines[j])) j++;
    out.set(lines[i].trim(), lines.slice(i, j).join("\n"));
  }
  return out;
}

// liveMd, candMd: a live sheet and its candidate copy (rubric/candidate/);
// frontMatterOf(md) gives a sheet's front-matter text. Every owner-marked
// section of the live sheet must be in the candidate under the same heading
// with byte-identical text up to the next "## " heading, and the owner_marks
// entries must be the same. Returns the problems found (empty when equal).
export function ownerSectionsEqual(liveMd, candMd, frontMatterOf) {
  const problems = [];
  const cand = ownerSections(candMd);
  for (const [heading, text] of ownerSections(liveMd)) {
    if (!cand.has(heading)) problems.push(`owner-marked section "${heading}" is missing from the candidate`);
    else if (cand.get(heading) !== text) problems.push(`owner-marked section "${heading}" differs in the candidate`);
  }
  const marks = (md) => JSON.stringify(parseOwnerMarks(frontMatterOf(md) || "")?.marks ?? null);
  if (marks(liveMd) !== marks(candMd)) problems.push("owner_marks entries differ in the candidate");
  return problems;
}

// A real calendar date in owner:YYYY-MM-DD form.
export function validMark(mark) {
  const m = MARK.exec(String(mark ?? ""));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// md: the whole sheet; frontMatter: its front-matter text. Returns a list of
// problems (empty when the sheet is fine): bad entries, marks that are not
// owner:YYYY-MM-DD, entries with no "## <line> (<mark>)" heading, and
// "## ... (owner:<date>)" headings with no entry.
export function checkOwnerMarks(md, frontMatter) {
  const parsed = parseOwnerMarks(frontMatter);
  const headings = String(md ?? "").replace(/\r\n/g, "\n").split("\n").filter((l) => /^## /.test(l)).map((l) => l.trim());
  const problems = parsed ? [...parsed.errors] : [];
  const marks = parsed?.marks || [];
  for (const { line, mark } of marks) {
    if (!validMark(mark)) problems.push(`owner_marks "${line}": mark "${mark}" is not owner:YYYY-MM-DD`);
    else if (!headings.includes(`## ${line} (${mark})`)) problems.push(`owner_marks "${line}": no "## ${line} (${mark})" heading in the sheet`);
  }
  for (const h of headings) {
    const m = /^## (.+) \((owner:[^)]*)\)$/.exec(h);
    if (m && !marks.some((e) => e.line === m[1] && e.mark === m[2])) problems.push(`heading "${h}" carries an owner mark but owner_marks has no entry for it`);
  }
  return problems;
}
