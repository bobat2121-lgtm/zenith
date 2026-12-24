// Earnings summaries: what a private copy tells the writer of an auxiliary card about its analyst (earnings-api.js puts it
// in the claim as `focus`). Without it two analysts' cards on one outside company would be written from the same texts
// alone, and the takeaways could not say which of their companies it affects or why. All of it is in the copy's own build:
//   - the covered names the company affects, each with its direction (relations.js, tickersOfEntity);
//   - the company's peer note (rubric/peers.md), which says why;
//   - what each of those names trades on (its sheet);
//   - the analyst's own rules (section 13 of the filled auxiliary rubric).
// Context only, never evidence for a figure. Pure over the bundle: no database read, no request.
import { AUX_RUBRIC, COVERED_NAMES, PEERS } from "./rubric.generated.js";

const TRADES_ON = "What the stock trades on";
const RULES = "## 13. The analyst's own rules";
const DIRECTION = Object.freeze({ "+": "same direction (+): a partner, a customer or a sign of demand", "-": "opposite direction (-): a competitor",
  "±": "depends on the event (±)" });
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const lines = (s) => String(s ?? "").replace(/\r\n?/g, "\n").split("\n");
const same = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

// The text under a heading line, up to the next heading of its level or above; "" when there is none.
function under(md, isHeading) {
  const all = lines(md), at = all.findIndex(isHeading);
  if (at < 0) return "";
  const level = /^#+/.exec(all[at])[0].length, rest = all.slice(at + 1);
  const end = rest.findIndex((l) => { const m = /^(#+)\s/.exec(l); return m && m[1].length <= level; });
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}
export const peerNote = (name, peers = PEERS) => (name ? under(peers, (l) => /^###\s/.test(l) && same(l.slice(3)) === same(name)) : "");
// The rules without the template's own first paragraph, which tells the grader how to rank them.
export function ownRules(rubric = AUX_RUBRIC) {
  const s = under(rubric, (l) => l.trim() === RULES), at = s.indexOf("\n\n");
  return at < 0 ? "" : s.slice(at).trim();
}

// subject: the company's key (earnings_watch.subject); name: its display name, which finds its note when no covered name is
// tied to it. sections: a covered ticker -> its sheet's sections, or null. rel: a loadRelations() object (tests); else the
// bundle's, loaded on first use (its JSON imports stay out of earnings-api.js).
// -> Markdown, or null when this copy has nothing to say about the company.
export async function focusOf(subject, name, sections, { rel, peers = PEERS, rubric = AUX_RUBRIC, names = COVERED_NAMES } = {}) {
  const relations = rel ?? await (await import("./relations.js")).loadRelations(), key = String(subject ?? "");
  const reads = relations.tickersOfEntity(key), rules = ownRules(rubric);
  const noted = [reads.length ? relations.competitorsOf(reads[0].ticker).get(key)?.name : null, name].find((n) => peerNote(n, peers));
  const parts = [];
  if (reads.length) {
    parts.push(["Covered names this company affects", reads.map((r) => {
      const full = own(names, r.ticker)?.[0];
      return `- ${r.ticker}${full ? ` (${full})` : ""}: ${DIRECTION[r.direction] ?? "direction not given"}`;
    }).join("\n")]);
  }
  if (noted) parts.push([`Note on ${noted}`, peerNote(noted, peers)]);
  for (const r of reads) {
    const text = own(sections(r.ticker), TRADES_ON);
    if (text) parts.push([`What ${r.ticker} trades on`, text]);
  }
  if (rules) parts.push(["The analyst's own rules", rules]);
  return parts.length ? `${["# The analyst's focus", ...parts.map(([h, t]) => `## ${h}\n\n${t}`)].join("\n\n")}\n` : null;
}
