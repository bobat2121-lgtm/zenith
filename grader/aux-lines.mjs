// The covered-company lines the auxiliary grader applies as raise-only floors (aux.md section 6a), read from a
// ticker's sheet so the sheet stays the single source: the event ladder, the customers table, the competitors and
// read-through section, and every owner-marked section ("## ... (owner:<date>)", Driver lines included). Each
// section runs to the next "## " heading. Used by `node grader/zenith.mjs aux-lines <T>`; pure, no I/O.
export const AUX_LINE_SECTIONS = Object.freeze([
  "Event ladder for this name",
  "Customers, programs, agencies & counterparties",
  "Competitors & read-through",
]);
const OWNER_RE = /\(owner:\d{4}-\d{2}-\d{2}\)\s*$/;

// md: a sheet's text. Returns the sections, in sheet order, each with its heading line; "" when none.
export function readThroughSections(md) {
  const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let keep = false;
  for (const line of lines) {
    if (/^## /.test(line)) {
      const name = line.slice(3).trim();
      keep = AUX_LINE_SECTIONS.includes(name) || OWNER_RE.test(name);
      if (keep && out.length) out.push("");
    } else if (/^# /.test(line)) {
      keep = false;
    }
    if (keep) out.push(line);
  }
  while (out.length && out[out.length - 1].trim() === "") out.pop();
  return out.join("\n");
}
