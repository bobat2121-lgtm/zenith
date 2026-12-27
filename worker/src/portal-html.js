// Portal (phase 3): escaping and the shared fragments every view builds with.
// Rules for every portal*.js module:
//   - Build markup only with the `html` tagged template. Each interpolation is
//     escaped unless it is a SafeHtml value, which only `html` itself and `raw()`
//     make. `raw()` takes shell-owned constants only (a test scans its arguments).
//   - Untrusted text (titles, excerpts, why, notes, source keys, tickers and
//     entity names from the database) goes only into element text or quoted
//     attribute values: never into <script>, <style>, an event-handler
//     attribute, style= or an unquoted attribute. No JSON is embedded in HTML;
//     forms carry ids in data-* attributes and hidden inputs.
//   - Links: safeHref (http and https only), tickerHref (/p/c/<T> for a
//     well-formed ticker only), safeReturn (a /p/ path only).
// Imports only mobile.js, lib.js, et.js, rubric.generated.js (the covered names; already in the brief's import
// closure) and holdings.js (the display-time holding label; covered.json only), the portal import rule, S18.
import { esc as mobileEsc } from "./mobile.js";
import { isHttpUrl, decoded } from "./lib.js";
export { decoded };
import { etParts, etToUtc, addDays, fmtDay } from "./et.js";
import { COVERED_NAMES } from "./rubric.generated.js";
import { holdingFor, holdingKeyOf, labelText } from "./holdings.js";

export const esc = mobileEsc;

class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const isSafeHtml = (v) => v instanceof SafeHtml;

// Marks a shell-owned constant (CSS, the inline script) as markup.
export function raw(s) { return new SafeHtml(String(s)); }

function part(v) {
  if (v === null || v === undefined || v === false) return "";
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(part).join("");
  return esc(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

export const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;

// The URL when it is http(s), else null (rendered as plain text by callers).
export const safeHref = (u) => (typeof u === "string" && isHttpUrl(u) ? u : null);

export const tickerHref = (t) => (typeof t === "string" && TICKER_RE.test(t) ? `/p/c/${encodeURIComponent(t)}` : null);

// A same-site return path for a native form POST: a /p/ path, else /p/today.
export function safeReturn(s) {
  const v = typeof s === "string" ? s : "";
  if (!/^\/p\/[A-Za-z0-9._~/?=&%#-]{0,200}$/.test(v)) return "/p/today";
  if (v.includes("//") || v.includes("\\") || /%(0d|0a|5c)/i.test(v)) return "/p/today";
  // No "." or ".." segment and no encoded "/" (plain or percent-encoded) in the path part,
  // so the target cannot leave /p/. The query may hold anything above.
  const path = v.split(/[?#]/, 1)[0];
  if (/%2f/i.test(path) || /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(path)) return "/p/today";
  return v;
}

// --- Date range ---------------------------------------------------------------------
// range=today (from 00:00 America/New_York), 24h, 3d, 7d, 14d, 30d, 90d, 1y, or a custom
// start=YYYY-MM-DD&end=YYYY-MM-DD (ET dates, inclusive). A key or span longer than the
// caller's maxDays is neither offered nor accepted; anything malformed falls back to def.
const DAY = 86_400_000;
export const RANGE_PRESETS = [
  ["today", 1, "Today"], ["24h", 1, "24 h"], ["3d", 3, "3 days"], ["7d", 7, "7 days"], ["14d", 14, "14 days"],
  ["30d", 30, "30 days"], ["90d", 90, "90 days"], ["1y", 365, "1 year"],
];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d) => DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

function preset(key, now, maxDays) {
  const p = RANGE_PRESETS.find(([k]) => k === key);
  if (!p || p[1] > maxDays) return null;
  const [k, days, label] = p;
  const from = k === "today" ? etToUtc(etParts(now).date) : now - days * DAY;
  return { key: k, fromIso: new Date(from).toISOString(), toIso: new Date(now).toISOString(), label, days, maxDays };
}

// parseRange(url, { now, def, maxDays }) -> { key, fromIso, toIso (exclusive), label, days, maxDays, start?, end? }
export function parseRange(url, { now = Date.now(), def = "today", maxDays = 30 } = {}) {
  const q = url.searchParams;
  const fallback = () => preset(def, now, maxDays) || preset("today", now, Math.max(1, maxDays));
  const start = q.get("start"), end = q.get("end");
  if (start !== null || end !== null) {
    if (!validDate(start || "") || !validDate(end || "")) return fallback();
    const today = etParts(now).date;
    if (end < start || end > today) return fallback();
    const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY) + 1;
    if (days > maxDays) return fallback();
    const label = start === end ? fmtDay(start) : `${fmtDay(start)} – ${fmtDay(end)}`;
    return { key: "custom", fromIso: new Date(etToUtc(start)).toISOString(), toIso: new Date(etToUtc(addDays(end, 1))).toISOString(),
      label, days, maxDays, start, end };
  }
  return preset(q.get("range") || def, now, maxDays) || fallback();
}

// keep: other query parameters the links and the form carry ({ name: value }).
function rangeHref(basePath, keep, extra) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(keep || {})) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return `${basePath}${s ? `?${s}` : ""}`;
}

// rangeControl(range, basePath, maxDays) or rangeControl(range, basePath, keep) or
// rangeControl(range, basePath, maxDays, keep): preset links plus a small GET form
// with two date fields. Works with JavaScript off.
export function rangeControl(range, basePath, maxDaysOrKeep, keepArg) {
  const keep = typeof maxDaysOrKeep === "object" && maxDaysOrKeep !== null ? maxDaysOrKeep : keepArg || {};
  const maxDays = typeof maxDaysOrKeep === "number" ? maxDaysOrKeep : range?.maxDays || 30;
  const links = RANGE_PRESETS.filter(([, days]) => days <= maxDays).map(([key, , label]) => html`<a href="${rangeHref(basePath, keep, { range: key })}"${
    range?.key === key ? html` aria-current="true"` : ""}>${label}</a>`);
  const hidden = Object.entries(keep).filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
  return html`<div class="range"><nav class="presets" aria-label="Date range">${links}</nav>
<details${range?.key === "custom" ? html` open` : ""}><summary>${range?.key === "custom" ? range.label : "Pick dates"}</summary>
<form method="get" action="${basePath}" class="dates">${hidden}<label>From <input type="date" name="start" value="${range?.start || ""}" required></label>
<label>To <input type="date" name="end" value="${range?.end || ""}" required></label><button type="submit">Show</button></form></details></div>`;
}


// --- Cards (Eclipse) ----------------------------------------------------------------
// itemCard(row, { kind, now, extra, returnTo, grade }):
//   kind "coverage": row has id (or item_id), ticker, grade_ticker, title (or headline), headline_tag?, url, score, band,
//     event_type, why, role, source_key, nm_first_seen, read_source, label, owner_score?. A row's note_hook is not drawn
//     (owner, 2026-12-02: it mostly repeated the why); it stays in the stored grade and the /v1/item JSON.
//     holding?: the card's holding short name (or null), when the caller computed it (the /v1/feed JSON); else it is
//     computed here from orig_title (the stored original title; title when absent), source_key and the ticker
//     (holdings.js). The title is drawn with the "[<holding>] " label in front (display only).
//   kind "aux": row has id (or item_id), entity_name (or entity), entity_key?, status?, title, url, score, band,
//     event_type, why, source_key, nm_first_seen, label, owner_score?.
//   extra: { badges: [string], meta: [string] }, plain strings (escaped), drawn as tags.
//   returnTo: where a native form POST lands afterwards (safeReturn; default /p/today).
//   grade: the owner-grade scale (portal-grade.js ownerScale) while OWNER_GRADES=on, else null. The Grade panel is drawn
//     either way; the card's own "You N" chip reads row.owner_score, which the views carry only while it is on.
// One card: the logo avatar inside its score ring, the name and ticker, the source in plain words and the age, the
// card's own score and zone, the headline, the overview (why), tags and a Grade button. The Grade button opens the
// panel: a native form (works with JavaScript off: the number and the note post to the label route) that the shell
// script turns into the 1-100 slider. There are no label buttons: the label stored with a grade is the one the
// label route derives from the number (score-bands.js labelFor), so the grader's label signal is the slider's.
// Nothing here uses style= or an event attribute: positions are SVG attributes or set by the shell script.

// The zones the panel reads out, top first: "<lo>-<hi> · <text>" (owner, 2026-12-02; display text, not rubric text).
export const ZONES = Object.freeze([
  Object.freeze({ lo: 90, hi: 100, band: "lead", label: "Lead", text: "Highly impactful" }),
  Object.freeze({ lo: 70, hi: 89, band: "digest", label: "Digest", text: "Important information" }),
  Object.freeze({ lo: 40, hi: 69, band: "borderline", label: "Borderline", text: "Relevant context" }),
  Object.freeze({ lo: 10, hi: 39, band: "reject", label: "Reject", text: "Accurate but immaterial" }),
  Object.freeze({ lo: 1, hi: 9, band: "data", label: "Reject", text: "Wrong or broken item" }),
]);
export const zoneFor = (v) => ZONES.find((z) => v >= z.lo && v <= z.hi) || null;
export const zoneLine = (z) => (z ? `${z.lo}-${z.hi} · ${z.text}` : "");

const BAND_WORD = { lead: "Lead", digest: "Digest", borderline: "Borderline", reject: "Reject", duplicate: "Duplicate", covered: "Covered" };
// "holding": a row from a covered fund's holding key (holdings.js), shown as Holding instead of Partner.
const ROLE_TAG = { relationship: "Partner", customer: "Customer", program: "Program", rival: "Rival", index_event: "Index", holding: "Holding" };
const EVENT_WORD = {
  order: "Order", acquisition: "Acquisition", regulatory: "Regulation", insider_trade: "Insider trade", earnings_date: "Earnings date",
  product: "Product", commentary: "Commentary", deployment: "Deployment", pre_award: "Pre-award", contract: "Contract", layoffs: "Cost cuts",
  financing: "Financing", partnership: "Partnership", program: "Program", ipo: "Listing", event: "Event", exec_change: "Management",
  results: "Results", guidance: "Guidance", award: "Award", filing: "Filing",
};

// Words, not codes: "insider_trade" -> "Insider trade".
export function eventWord(t) {
  const s = String(t ?? "").trim();
  if (!s) return "";
  if (Object.hasOwn(EVENT_WORD, s)) return EVENT_WORD[s];
  const w = s.replace(/[_-]+/g, " ").trim();
  return w ? w[0].toUpperCase() + w.slice(1) : "";
}

// A legal name made short: "Planet Labs PBC" -> "Planet Labs", "Kodiak AI, Inc." -> "Kodiak AI".
export function shortCompany(name) {
  let s = String(name ?? "").trim();
  for (let i = 0; i < 3; i++) {
    const t = s.replace(/,?\s+(Inc\.?|Incorporated|Ltd\.?|Limited|plc|PBC|Corp\.?|Corporation|Holdings|Group|N\.V\.|S\.A\.|AG|SE|LLC)$/i, "").trim();
    if (t === s || !t) break;
    s = t;
  }
  return s;
}

// The covered company's display name, from the rubric's covered names; the ticker when none.
export function coName(ticker) {
  const t = String(ticker ?? "");
  const names = COVERED_NAMES && Object.hasOwn(COVERED_NAMES, t) ? COVERED_NAMES[t] : null;
  return Array.isArray(names) && typeof names[0] === "string" && names[0] ? shortCompany(names[0]) : t;
}

// The source in plain words: never the raw key. status: an aux row's status; role: a coverage row's source role.
const ROLE_SOURCE = { relationship: "Partner news", customer: "Customer news", program: "Program news", rival: "Rival news", index_event: "Index news",
  holding: "Holding news" };
// Outlets the catalog lists as program sources: their stories are press, whatever that status says.
const MEDIA_KEYS = new Set(["resilience_media", "flightbrief_news"]);
export function sourceLabel(key, { status = null, role = null } = {}) {
  const raw = String(key ?? "");
  const k = raw.toLowerCase();
  if (!k) return "";
  if (k === "ask_added") return "Added by you"; // an article added on the Ask tab (ask.js)
  if (k.startsWith("edgar_") || /(^|_)sec(_|$)/.test(k)) return "SEC filing";
  if (k.startsWith("fpds_")) return "Federal contracts";
  if (k === "contract_notices") return "Federal contract notices"; // openings and plans to buy as well as awards
  if (k === "ted_eu_awards") return "EU contract awards";
  if (k === "flightbrief_contracts") return "Contract awards"; // a trade site's table of awards worldwide
  if (k.startsWith("fedreg_") || k.startsWith("drv_fedreg")) return "Federal Register";
  if (k.startsWith("wargov_")) return "War.gov contract awards";
  if (k.startsWith("fmcsa_")) return "FMCSA records";
  if (k.endsWith("_nasdaq")) return "Nasdaq.com";
  if (k.endsWith("_events")) return "Investor events";
  if (/_(presentations|decks|ir_docs)$/.test(k)) return "Investor presentations";
  if (/_rel(_|$)/.test(k)) return "Partner news";
  if (k.endsWith("_blog") || k.endsWith("_wp")) return "Company blog";
  if (k.startsWith("legistar_")) return "City council";
  if (k === "govinfo_passed_bills") return "Bills passed by Congress"; // any subject, not only defense money
  if (/^(drv_|govinfo_)/.test(k)) return /approps|budget|ndaa|bills|_cr_/.test(k) ? "Defense budget news" : "Government news";
  if (/^(oira_|regulations_|nhtsa_|safetyact_|txdmv_|cadmv_)/.test(k)) return "Regulators";
  if (k.startsWith("ia_media_") || k.startsWith("media_") || MEDIA_KEYS.has(k) || status === "media") return "Industry media";
  if (status === "program") return "Program news";
  if (role && Object.hasOwn(ROLE_SOURCE, role)) return ROLE_SOURCE[role];
  return "Company newsroom";
}

// The type glyph for a source that is not a company: regulation, budget, government or media; else null.
export function glyphKind(key, status = null) {
  const k = String(key ?? "").toLowerCase();
  if (/^(fedreg_|drv_fedreg|oira_|regulations_|nhtsa_|safetyact_|txdmv_|cadmv_|drv_whitehouse|grrr_policy)/.test(k)) return "regulation";
  if (k === "govinfo_passed_bills") return "government";
  if (/^(drv_|govinfo_)/.test(k)) return "budget";
  if (/^(ia_media_|media_)/.test(k) || MEDIA_KEYS.has(k) || status === "media") return "media";
  if (status === "program") return "government";
  return null;
}

const GLYPH = {
  regulation: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l4 4v8"/><path d="M14 3v4h4"/><path d="M7 3v15h5"/><path d="M9.5 9h5M9.5 12h5"/><circle cx="17" cy="18" r="3"/></svg>`,
  budget: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 20h16"/><rect x="5.5" y="12" width="3" height="6" rx=".6"/><rect x="10.5" y="7" width="3" height="11" rx=".6"/><rect x="15.5" y="4" width="3" height="14" rx=".6"/></svg>`,
  government: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9.5 12 4l9 5.5"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20.5h18"/></svg>`,
  media: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h13v13a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2z"/><path d="M17 9h3v9a2 2 0 0 1-2 2"/><path d="M7 9h7M7 12.5h7M7 16h4"/></svg>`,
};

// A logo key the logo route accepts: letters, digits, "_", "-" and "." (a ticker or an aux entity key).
export const LOGO_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const TINTS = 10;
// One of TINTS fixed tints (AA with white text, see the shell's .t0-.t9), from a hash of the key.
export function tintOf(key) {
  let h = 2166136261;
  for (const c of String(key ?? "")) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
  return `t${h % TINTS}`;
}
export function initials(name) {
  const w = String(name ?? "").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
  return w.slice(0, 2).map((x) => x[0].toUpperCase()).join("") || "?";
}

// The picture: a monogram (ticker or initials on a hashed tint) or a type glyph; data-logo names the approved logo
// the shell script may fade in over it (GET /p/logo). size: "" or "sm".
export function pic(key, mono, { glyph = null, size = "" } = {}) {
  const k = LOGO_KEY_RE.test(String(key ?? "")) ? String(key) : "";
  if (glyph && Object.hasOwn(GLYPH, glyph)) return html`<span class="pic glyph${size ? ` ${size}` : ""}">${GLYPH[glyph]}</span>`;
  const text = String(mono ?? "").slice(0, 4);
  return html`<span class="pic mono ${tintOf(k || text)}${text.length > 3 ? " long" : ""}${size ? ` ${size}` : ""}"${k ? html` data-logo="${k}"` : ""}>${text}</span>`;
}

const RING_R = 27;
const RING_C = 2 * Math.PI * RING_R;
const f2 = (n) => (Math.round(n * 100) / 100).toString();
const clampScore = (n) => (n !== null && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null);

// The score ring around the avatar (SVG attributes only): the arc in the card's zone colour, and the owner's mark
// when graded.
function ring(score, owner) {
  const s = clampScore(score);
  const off = s === null ? RING_C : RING_C * (1 - s / 100);
  const o = clampScore(owner);
  return html`<svg class="dial" viewBox="0 0 60 60" aria-hidden="true"><circle class="trk" cx="30" cy="30" r="${RING_R}" fill="none" stroke-width="2.5"/><circle class="arc" cx="30" cy="30" r="${RING_R}" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="${f2(RING_C)}" stroke-dashoffset="${f2(off)}"/><circle class="you" cx="30" cy="30" r="${RING_R}" fill="none" stroke-width="5" stroke-linecap="round" stroke-dasharray="0.01 ${f2(RING_C)}" stroke-dashoffset="${o === null ? "0" : f2(-(o / 100) * RING_C + 0.01)}"/></svg>`;
}

const shortAge = (ms) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
};

// The chip beside an aux name: its status, unless Public (the feed's status tag, now beside the name).
const AUX_CHIP = { private: "Private", program: "Program", media: "Media", unknown: "Other" };
const LABEL_WORD = { high: "high", medium: "medium", low: "low", noise: "noise", too_high: "too high", too_low: "too low" };
const isInt100 = (v) => Number.isInteger(v) && v >= 1 && v <= 100;

// remove (LABEL_REMOVE on, portal.js REMOVE_VIEWS only): a labelled or graded card gets the Remove label control
// (removeControl). Absent or anything but true: the card as before, byte for byte.
// draw (portal-look-cards.js only): draws the card itself from the words worked out here, so both looks say the same.
// headlined(row): a stored row with the grader's short headline as the card's headline, as on For You. The title as published
// is kept: the holding label reads it (orig_title) and the opened card shows it (full_title). No headline: the row as it is.
export function headlined(row) {
  const title = decoded(row.title).trim(), headline = String(row.headline || "").replace(/\s+/g, " ").trim();
  if (!headline || headline === title) return row;
  return { ...row, title: headline, orig_title: row.title ?? null, ...(title ? { full_title: title } : {}) };
}

export function itemCard(row, { kind = "coverage", now = Date.now(), extra = {}, returnTo = "/p/today", grade = null, remove = false, draw = null } = {}) {
  const aux = kind === "aux";
  const id = Number(row.item_id ?? row.id);
  const itemId = Number.isInteger(id) ? id : "";
  const href = safeHref(row.url);
  const shownTicker = row.grade_ticker || row.ticker || "";
  // The holding label (holdings.js): never on an aux card; from the caller's holding, else from the stored original title.
  const holding = aux ? null : Object.prototype.hasOwnProperty.call(row, "holding") ? (typeof row.holding === "string" && row.holding ? row.holding : null)
    : holdingFor({ ticker: row.ticker, grade_ticker: row.grade_ticker, source_key: row.source_key, title: Object.prototype.hasOwnProperty.call(row, "orig_title") ? row.orig_title : row.title });
  // A line is written under the graded headline (current-lines.js): the two are drawn together.
  const plainTitle = decoded((row.card_line && (row.card_headline || row.headline)) || row.title || row.headline || "(untitled)");
  const title = holding ? labelText(plainTitle, holding, shownTicker) : plainTitle;
  const role = !aux && row.role && holdingKeyOf(row.source_key, shownTicker) ? "holding" : row.role;
  const tHref = aux ? null : tickerHref(shownTicker);
  const entity = aux ? String(row.entity_name || row.entity || "") : "";
  const name = aux ? entity : coName(shownTicker) || shownTicker;
  const seen = Date.parse(row.nm_first_seen || "");
  const src = sourceLabel(row.source_key, { status: aux ? row.status ?? null : null, role: aux ? null : role ?? null });
  const srcLine = [src, Number.isFinite(seen) ? shortAge(now - seen) : ""].filter(Boolean).join(" · ");
  const score = row.score !== null && row.score !== undefined && row.score !== "" && Number.isFinite(Number(row.score)) ? Number(row.score) : null;
  const zone = score !== null ? zoneFor(Math.min(100, Math.max(1, Math.round(score)))) : null;
  const band = typeof row.band === "string" && row.band ? row.band : zone ? zone.band : "waiting";
  const bandCls = Object.hasOwn(BAND_WORD, band) ? band : zone ? zone.band : "waiting";
  const bandWord = BAND_WORD[band] || (zone ? zone.label : "Waiting");
  const owner = Number(row.owner_score);
  const ownerScore = row.owner_score !== null && row.owner_score !== undefined && row.owner_score !== "" && isInt100(owner) ? owner : null;
  const label = typeof row.label === "string" ? row.label : "";
  const tags = [];
  const seenTag = new Set();
  const tag = (t, cls = "") => {
    const s = typeof t === "string" ? t.trim() : "";
    if (!s || seenTag.has(s.toLowerCase())) return;
    seenTag.add(s.toLowerCase());
    tags.push(cls === "badge" ? html`<span class="badge">${s}</span>` : html`<span class="tag${cls ? ` ${cls}` : ""}">${s}</span>`);
  };
  if (row.headline_tag) tag(String(row.headline_tag));
  tag(eventWord(row.event_type));
  if (!aux && role && row.source_key !== "ask_added") tag(ROLE_TAG[role] || "Counterparty");
  for (const b of Array.isArray(extra.badges) ? extra.badges : []) tag(b, "badge");
  for (const m of Array.isArray(extra.meta) ? extra.meta : []) tag(m, /^event /.test(String(m)) ? "when" : "m");
  if (row.read_source === 0) tag("Source not read", "q");
  const g = glyphKind(row.source_key, aux ? row.status ?? null : null);
  const glyph = aux ? g : g === "government" ? null : g;
  const logoKey = aux ? String(row.entity_key || "") : shownTicker;
  const mono = aux ? initials(entity) : shownTicker;
  const picture = html`${pic(logoKey, mono, { glyph })}${
    !aux && glyph && shownTicker ? html`<span class="co">${pic(shownTicker, shownTicker, { size: "sm" })}</span>` : ""}`;
  const avatar = html`<div class="av">${ring(score, ownerScore)}${picture}</div>`;
  const endpoint = aux ? "/p/api/aux-feedback" : "/p/api/feedback";
  const graded = ownerScore !== null;
  const d = graded && score !== null ? ownerScore - Math.round(score) : 0;
  const you = graded ? `You ${ownerScore}${d ? ` (${d > 0 ? "+" : "−"}${Math.abs(d)})` : ""}` : "";
  const lead = band === "lead" || (graded && ownerScore >= 90);
  if (draw) return draw({ aux, itemId, href, title, name, shownTicker, tHref, src, seen, score, ownerScore, you, bandCls, bandWord, tags, picture,
    chip: aux ? AUX_CHIP[row.status] || "" : "", labelled: label && !graded ? LABEL_WORD[label] || label.replace("_", " ") : "",
    panel: gradePanel({ aux, itemId, shownTicker, endpoint, returnTo, score, ownerScore, name: aux ? entity : shownTicker }),
    remover: remove === true && (label || graded) && itemId !== "" ? removeControl({ aux, itemId, shownTicker, label, ownerScore, returnTo, now }) : "" });
  return html`<article class="card${aux ? " aux" : ""}" id="${aux ? "a" : "i"}${itemId}"><div class="ic z-${bandCls}${lead ? " lead" : ""}${graded ? " graded" : ""}">
${avatar}<div class="who"><div class="name"><b>${name || "(unnamed)"}</b>${
  aux ? (AUX_CHIP[row.status] ? html`<span class="tk">${AUX_CHIP[row.status]}</span>` : "") : tHref ? html`<a class="tk" href="${tHref}">${shownTicker}</a>` : shownTicker ? html`<span class="tk">${shownTicker}</span>` : ""}</div>
<div class="src">${srcLine}</div></div>
<div class="score"><span class="n">${score === null ? "–" : score}</span><span class="b">${bandWord}</span><span class="you">${you}</span></div>
<h3 class="hl">${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}</h3>
${row.card_line || row.why ? html`<p class="why">${row.card_line || row.why}</p>` : ""}${row.card_watch ? html`<p class="why"><b>${row.card_watch}</b></p>` : ""}${row.full_title ? html`<div class="why"><details class="dups"><summary>Full title</summary>${row.full_title}</details></div>` : ""}
<div class="foot">${tags}<button type="button" class="gbtn" aria-expanded="false" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 12h16"/><circle cx="14" cy="12" r="3" fill="currentColor" stroke="none"/></svg><span>${graded ? "Edit grade" : "Grade"}</span></button></div>
${gradePanel({ aux, itemId, shownTicker, endpoint, returnTo, score, ownerScore, name: aux ? entity : shownTicker })}
<p class="status" aria-live="polite">${label && !graded ? `Labelled ${LABEL_WORD[label] || label.replace("_", " ")}` : ""}</p>
${remove === true && (label || graded) && itemId !== "" ? removeControl({ aux, itemId, shownTicker, label, ownerScore, returnTo, now }) : ""}</div></article>`;
}

// The Remove label control (LABEL_REMOVE): a native form inside <details>, so the confirm needs no JavaScript and works
// in the home-screen app (no window.confirm). It posts to /p/api/label-remove, which removes the label in force on the
// card (label-remove.js; the label is a guard against a stale page) and answers 303 to the card's place on the page.
// The card then shows its earlier label or grade, or none; the item's history keeps the removed one, marked removed.
// shown_at (the page's time) makes a second submit of the same form a refusal, never a second removal. The return
// place keeps the #card anchor only while it still passes safeReturn (a long return path drops the anchor).
export const REMOVE_PATH = "/p/api/label-remove";
const LABEL_TITLE = { high: "High", medium: "Medium", low: "Low", noise: "Noise", too_high: "Too high", too_low: "Too low" };
export function removeControl({ aux, itemId, shownTicker, label, ownerScore, returnTo, now = Date.now() }) {
  const graded = ownerScore !== null && ownerScore !== undefined;
  const what = graded ? `grade of ${ownerScore}` : `${LABEL_TITLE[label] || String(label).replace("_", " ")} label`;
  const back = safeReturn(returnTo);
  const anchored = `${back}#${aux ? "a" : "i"}${itemId}`;
  const ret = back.includes("#") || safeReturn(anchored) !== anchored ? back : anchored;
  const at = new Date(Number.isFinite(now) ? now : Date.now()).toISOString();
  return html`<details class="rm"><summary>${graded ? "Remove grade" : "Remove label"}</summary><form class="rmf" method="post" action="${REMOVE_PATH}">
<input type="hidden" name="kind" value="${aux ? "aux" : "coverage"}"><input type="hidden" name="item_id" value="${itemId}">${
  aux ? "" : html`<input type="hidden" name="ticker" value="${shownTicker}">`}${
  label && Object.hasOwn(LABEL_TITLE, label) ? html`<input type="hidden" name="label" value="${label}">` : ""}<input type="hidden" name="shown_at" value="${at}"><input type="hidden" name="return" value="${ret}">
<p class="rmq">Remove your ${what}? The card goes back to your earlier label, or to none. It stays in the item's history, marked removed.</p>
<button type="submit" class="rm-yes">Yes, remove</button></form></details>`;
}

// The Grade panel: a native form under the card. Without JavaScript the number box and the note post to the label
// route (owner_score and note; the route derives the label). The shell script turns it into the slider panel: big
// number, zone chip, the difference from Claude, the zone line, the notched 1-100 slider starting at Claude's score,
// the note directly below it, the steppers, Reset and "Grade N". It posts { item_id, ticker?, owner_score, label, note? }
// as JSON to the same route, where label is the label the route derives from owner_score (score-bands.js labelFor).
const STEP = html`<div class="step" hidden><button type="button" class="dn" aria-label="Minus one">−</button><button type="button" class="up" aria-label="Plus one">+</button></div>`;
export function gradePanel({ aux, itemId, shownTicker, endpoint, returnTo, score, ownerScore, name }) {
  const claude = score !== null && score >= 1 ? Math.min(100, Math.round(score)) : null;
  const base = ownerScore ?? claude ?? 50;
  const z = zoneFor(base);
  const delta = claude === null ? "Claude has not graded it" : base === claude ? "Same as Claude" : `${base > claude ? "+" : "−"}${Math.abs(base - claude)} vs Claude`;
  return html`<form class="gp" method="post" action="${endpoint}" data-endpoint="${endpoint}" data-item="${itemId}"${
    aux ? "" : html` data-ticker="${shownTicker}"`} data-score="${claude ?? ""}" data-start="${base}">
<input type="hidden" name="item_id" value="${itemId}">${aux ? "" : html`<input type="hidden" name="ticker" value="${shownTicker}">`}<input type="hidden" name="return" value="${safeReturn(returnTo)}">
<div class="gpi"><div class="ro"><span class="v">${base}</span><span class="zone">${z ? z.label : ""}</span><span class="delta">${delta}</span></div>
<p class="mean">${zoneLine(z)}</p>
<div class="sl"><input type="number" name="owner_score" min="1" max="100" step="1" value="${base}" inputmode="numeric" required aria-label="Your grade"></div>
<div class="note"><textarea name="note" rows="1" maxlength="1000" placeholder="Add a note (optional)" aria-label="Your note"></textarea></div>
<div class="act">${STEP}<button type="button" class="lnk rs" hidden>Reset</button><button type="submit" class="go">Grade ${base}</button></div></div></form>`;
}

// The same scale on its own, for a grade on an article that Claude has not graded (portal-ask.js): no score to compare with, no
// note and no button of its own. It stands beside a number box and is shown by the script that makes it work (portal-shell.js
// ASK_SCRIPT); without script the box is what there is.
export const BARE_SCALE = html`<div class="scale" hidden><span class="gl">Your grade</span><div class="gpi"><div class="ro"><span class="v"></span><span class="zone"></span></div>
<p class="mean"></p>
<div class="sl"></div>
<div class="act">${STEP}<button type="button" class="lnk clr">Clear</button></div></div></div>`;
