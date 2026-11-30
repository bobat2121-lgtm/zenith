// Portal: the item page's stored-document lines (portal-item.js recordPart), from item-record.js's
// `documents` part. The document store never serves text: each line says what was kept (kind,
// status, when, size, short hashes), one line per document, nothing when the item has none.
// The cut-record lines (leftOutPart), from the record's `cuts` part: what each stored excerpt left
// out, as counts and the cut's short headings, one line per record, nothing when there is none.
// Every value goes through `html` interpolation. Imports portal-html.js only (the portal import rule, S18).
import { html } from "./portal-html.js";

export const DOCS_UNAVAILABLE = "The stored documents could not be read.";
const KIND_TEXT = { page: "page", sec: "filing", pdf: "PDF", fedreg: "Federal Register record", feed: "feed text" };
const num = (n) => String(Math.max(0, Math.trunc(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// rec: the item record; when(iso): the page's time format. An array of lines (empty when there is nothing to say).
export function documentsPart(rec, when = (s) => String(s ?? "")) {
  const d = rec?.documents;
  if (!d || typeof d !== "object") return [];
  if (d.status !== "ok") return [html`<p class="meta">${DOCS_UNAVAILABLE}</p>`];
  const rows = Array.isArray(d.rows) ? d.rows : [];
  const lines = rows.map((r) => {
    const size = Number(r.truncated) === 1 ? `${num(r.chars)} of ${num(r.full_chars)} characters kept (cut at the cap)` : `${num(r.chars)} characters`;
    const parts = [`Stored document: ${KIND_TEXT[r.source_kind] || String(r.source_kind ?? "")}`, r.status ? `status ${r.status}` : "",
      r.fetched_at ? `fetched ${when(r.fetched_at)}` : "", size, r.sha12 ? `text ${r.sha12}` : "", r.excerpt12 ? `excerpt ${r.excerpt12}` : ""];
    return html`<p class="meta">${parts.filter(Boolean).join(" · ")}</p>`;
  });
  if (d.more) lines.push(html`<p class="meta">More documents are stored; showing the newest ${rows.length}.</p>`);
  return lines;
}

// Cut record (CUT_MANIFEST). rec: the item record. An array of lines (empty when there is nothing to say).
export const CUTS_UNAVAILABLE = "The cut record could not be read.";
const plural = (n, one, many = `${one}s`) => `${num(n)} ${Math.trunc(Number(n) || 0) === 1 ? one : many}`;
export function leftOutPart(rec) {
  const k = rec?.cuts;
  if (!k || typeof k !== "object") return [];
  if (k.status !== "ok") return [html`<p class="meta">${CUTS_UNAVAILABLE}</p>`];
  const rows = Array.isArray(k.rows) ? k.rows : [];
  const lines = rows.map((r) => {
    const items = Array.isArray(r.items_out_list) ? r.items_out_list.map(String) : [];
    const headings = Array.isArray(r.headings) ? r.headings.map(String) : [];
    const out = [plural(r.figs_out, "figure"), items.length ? `filing items ${items.join(", ")}` : "", plural(r.sent_long, "long figure sentence")].filter(Boolean);
    const cut = headings.length ? `; cut at ${headings.map((h) => `"${h}"`).join(", ")}` : "";
    return html`<p class="meta">What the excerpt left out: kept ${num(r.chars_out)} of ${num(r.chars_in)} characters; ${out.join(", ")} not shown${cut}.</p>`;
  });
  if (k.more) lines.push(html`<p class="meta">More cut records are stored; showing the newest ${rows.length}.</p>`);
  return lines;
}
