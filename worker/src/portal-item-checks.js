// Portal: the item page's check-result lines (portal-item.js recordPart), from item-record.js's `checks` part
// (CHECKS_PAGE). The part exists only with the switch on; it lists the shadow checks of the item's grades in the
// Record section only, never on a card. While the pipeline's checks are younger than 14 days it says only from when
// they show; once the auto lines show, the fact verdicts and quotes wait for their own 14 days.
// Per check one line (figures quoted and found by value, the entity, the rule ids), then a <details> block with each
// fact: kind, value, verdict, where found and the quote (at most 200 characters, as text).
// Every value goes through `html` interpolation. Imports portal-html.js only (the portal import rule, S18).
import { html } from "./portal-html.js";

export const CHECKS_TITLE = "Checks (shadow: not shown on any card)";
export const CHECKS_SHADOW = (date) => `Checks are recorded and show here from ${date}.`;
export const CHECKS_NOT_STARTED = "Checks show here 14 days after they start recording.";
export const CHECKS_UNAVAILABLE = "The checks could not be read.";
export const CHECKS_NONE = "No check is recorded for this item's grades.";
export const FACTS_LATER = (date) => `Fact verdicts and quotes show here from ${date}.`;
export const FACTS_NOT_STARTED = "Fact verdicts and quotes show here 14 days after the grader starts sending facts.";
export const CHECKS_MORE = (n) => `More checks are stored; showing the newest ${n}.`;
export const ENTITY_TEXT = {
  named: "entity named", guarded: "entity named (guarded term)", trap_only: "entity: only a trap term", absent: "entity not named",
  off_entity: "entity check not applied", no_text: "no text to check the entity", error: "entity not checked",
  product_only: "entity: only a product named", named_doc_only: "entity named only in a stored document", routed_only: "entity: only a routed name",
};
const FOUND_TEXT = { title: "title", excerpt: "excerpt", excerpt_now: "current excerpt", doc: "stored document", window: "document window",
  autonomy: "autonomy lines", sheet: "sheet" };
const num = (n) => String(Math.max(0, Math.trunc(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const str = (v) => (typeof v === "string" ? v : "");

function lineOf(r, facts) {
  const figures = num(r.figures) === "0" ? "no figures"
    : facts ? `Figures ${num(r.figures_ok)} of ${num(r.figures)} quoted (${num(r.figures_auto)} found in the text by value)`
      : `Figures ${num(r.figures)} (${num(r.figures_auto)} found in the text by value)`;
  const entity = Object.hasOwn(ENTITY_TEXT, str(r.entity)) ? ENTITY_TEXT[r.entity] : `entity ${str(r.entity) || "unknown"}`;
  const cited = r.rules_cited === null || r.rules_cited === undefined ? null : Math.max(0, Math.trunc(Number(r.rules_cited) || 0));
  const implied = cited === null ? 0 : Math.max(0, (Math.trunc(Number(r.rules) || 0)) - cited);
  const rules = [cited === null ? `rules ${num(r.rules)}` : `rules ${num(cited)} cited`, implied ? `${num(implied)} implied` : "",
    `${num(r.rules_unknown)} unknown`].filter(Boolean).join(", ");
  const extra = [r.mode === "backfill" ? "checked later" : "", Number(r.served_text) === 0 ? "no served text recorded" : "",
    facts && Array.isArray(r.flags) && r.flags.length ? `flags ${r.flags.map(String).join(", ")}` : ""].filter(Boolean);
  return [`Grade ${num(r.grade_id)}`, figures, entity, rules, ...extra].join(" · ");
}

function factLine(f) {
  const value = f.value === null || f.value === undefined ? "" : `${String(f.value)}${f.cur ? ` ${f.cur}` : ""}`;
  const where = f.found_in ? `found in the ${FOUND_TEXT[f.found_in] || f.found_in}${f.seen === 0 ? " (not shown to the grader)" : ""}` : "";
  const parts = [f.origin === "relation" ? "party (relation)" : str(f.kind) || "fact", value, str(f.verdict), where].filter(Boolean);
  return html`<p class="meta">${parts.join(" · ")}</p>${f.quote ? html`<p>“${f.quote}”</p>` : ""}`;
}

// rec: the item record; when(iso): the page's time format. An array of lines (empty when the part is absent).
export function checksPart(rec, when = (s) => String(s ?? "")) {
  const k = rec?.checks;
  if (!k || typeof k !== "object") return [];
  if (k.status === "shadow") return [html`<p class="meta">${k.shown_from ? CHECKS_SHADOW(when(k.shown_from)) : CHECKS_NOT_STARTED}</p>`];
  if (k.status !== "ok") return [html`<p class="meta">${CHECKS_UNAVAILABLE}</p>`];
  const facts = Number(k.facts_shown) === 1;
  const rows = Array.isArray(k.rows) ? k.rows : [];
  const lines = [html`<p class="meta">${CHECKS_TITLE}</p>`];
  if (!rows.length) lines.push(html`<p class="meta">${CHECKS_NONE}</p>`);
  for (const r of rows) {
    lines.push(html`<p class="meta">${lineOf(r, facts)}</p>`);
    const list = facts && Array.isArray(r.fact_checks) ? r.fact_checks : [];
    if (list.length) lines.push(html`<details><summary>Facts of grade ${num(r.grade_id)} (${num(list.length)})</summary>${list.map(factLine)}</details>`);
  }
  if (k.more) lines.push(html`<p class="meta">${CHECKS_MORE(rows.length)}</p>`);
  if (!facts) lines.push(html`<p class="meta">${k.facts_from ? FACTS_LATER(when(k.facts_from)) : FACTS_NOT_STARTED}</p>`);
  return lines;
}
