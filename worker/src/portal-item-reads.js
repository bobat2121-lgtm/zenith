// Portal: the item page's line about what the grader read with the more route (MORE_VIEW), from item-record.js's
// `reads` part (portal-item.js recordPart). One line per claim, newest claim first: how many windows of the stored
// document the grader read and which, whether it read the window map, and the refused requests as counts by reason.
// Numbers and fixed words only: the record holds no text, and every value goes through `html` interpolation.
// Nothing when the record has no `reads` part (MORE_VIEW off) or no row. Imports portal-html.js only (the portal
// import rule, S18).
import { html } from "./portal-html.js";

export const READS_UNAVAILABLE = "What the grader read with more could not be read.";
export const READS_MORE = (n) => `More reads are stored; showing the newest ${n}.`;
// The refusal reasons as the page says them; a reason not listed reads "other".
export const REASON_TEXT = { no_document: "no stored document", not_in_claim: "not in the claim", lease_ended: "lease ended", item_cap: "item cap",
  claim_cap: "claim cap", run_cap: "run cap", day_cap: "day cap", bad_window: "no such window", record_failed: "not recorded", unavailable: "unavailable" };

const int = (v) => (Number.isSafeInteger(Number(v)) && v !== null && v !== "" ? Number(v) : null);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The sentence for one claim's rows (newest first).
export function claimSentence(rows) {
  const served = rows.filter((r) => r.outcome === "served");
  const windows = served.filter((r) => r.mode === "window");
  const maps = served.filter((r) => r.mode === "map").length;
  const docs = new Set(served.map((r) => int(r.doc_id)).filter((d) => d !== null)).size;
  const of = docs > 1 ? `of ${docs} stored documents` : "of the stored document";
  // Each window number once, in order, then the ones read more than once, so the count (every read) and the list agree.
  const times = new Map();
  for (const n of windows.map((r) => int(r.window)).filter((n) => n !== null)) times.set(n, (times.get(n) || 0) + 1);
  const nums = [...times.keys()].sort((a, b) => a - b);
  const repeats = nums.filter((n) => times.get(n) > 1).map((n) => `window ${n} read ${times.get(n) === 2 ? "twice" : `${times.get(n)} times`}`);
  const list = nums.length ? ` (${nums.join(", ")}${repeats.length ? `; ${repeats.join(", ")}` : ""})` : "";
  const map = maps === 0 ? "" : maps === 1 ? "its window map" : `its window map (${maps} times)`;
  let read;
  if (windows.length) {
    read = `The grader read ${plural(windows.length, "window")} ${of}${list}${map ? ` and ${map}` : ""}.`;
  } else if (maps) {
    read = `The grader read the window map ${of}${maps > 1 ? ` (${maps} times)` : ""}.`;
  } else {
    read = "The grader read nothing with more.";
  }
  const refused = rows.filter((r) => r.outcome === "refused");
  if (!refused.length) return read;
  // Counts by reason, in REASON_TEXT's order, "other" last.
  const by = new Map([...Object.values(REASON_TEXT), "other"].map((w) => [w, 0]));
  for (const r of refused) {
    const w = typeof r.reason === "string" && Object.hasOwn(REASON_TEXT, r.reason) ? REASON_TEXT[r.reason] : "other";
    by.set(w, by.get(w) + 1);
  }
  return `${read} ${plural(refused.length, "request")} refused: ${[...by].filter(([, n]) => n > 0).map(([w, n]) => `${n} ${w}`).join(", ")}.`;
}

// rec: the item record; when(iso): the page's time format. An array of lines (empty when there is nothing to say).
export function readsPart(rec, when = (s) => String(s ?? "")) {
  const p = rec?.reads;
  if (!p || typeof p !== "object") return [];
  if (p.status !== "ok") return [html`<p class="meta">${READS_UNAVAILABLE}</p>`];
  const rows = Array.isArray(p.rows) ? p.rows.filter((r) => r && typeof r === "object") : [];
  const claims = new Map(); // claim -> rows, in the record's order (newest first)
  for (const r of rows) {
    const k = typeof r.claim12 === "string" && r.claim12 ? r.claim12 : "";
    if (!claims.has(k)) claims.set(k, []);
    claims.get(k).push(r);
  }
  const lines = [...claims].map(([claim, rs]) => {
    const head = [claim ? `More reads in claim ${claim}` : "More reads in an unknown claim", rs[0].at ? when(rs[0].at) : ""].filter(Boolean).join(", ");
    return html`<p class="meta">${head}: ${claimSentence(rs)}</p>`;
  });
  if (p.more) lines.push(html`<p class="meta">${READS_MORE(rows.length)}</p>`);
  return lines;
}
