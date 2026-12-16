// SEC party extraction (plans/round5-expansion-approve-queue.md, Part B).
// Covered companies' own filings, already ingested as coverage items, name
// their counterparties in fixed places. This pass reads those places with
// fixed patterns and upserts each party into expansion_candidates (origin
// sec_filing) through the shared upsert in expansion.js. No model, no
// news-monitor change, no new source, no JSON from sec.gov.
//
//   B1  which items: role NULL, source unusual or edgar_<ticker or CIK> (covered.json),
//       URL under /Archives/edgar/data/<cik>/<accession>/, title
//       "<Company>: <form>[ [Items ...]] filed <date>", form 8-K or 8-K/A with
//       Item 1.01 or 2.01 (no item list: the document's own headings decide),
//       or 10-Q, 10-K, 10-K/A.
//   B2  exhibits by the filing index's Type cell, never by file name: EX-2.1
//       (acquired), EX-10[.n] (partner; the 2 lowest that pass the people and
//       financing rules), EX-21[.n] (10-K and 10-K/A only).
//   B3  8-K Items 1.01 (partner) and 2.01 (acquired), heading to next heading,
//       4,000 characters; EX-2.1 and EX-10 preambles in the first 6,000.
//   B4  party names, deterministic; at most 6 per filing.
//   B5  EX-21 diff per CIK in sec_subsidiaries: first sight is a baseline,
//       later filings add new names, more than 20 new is a re-baseline.
//   B7  every request through fetchPage (secPace, the SEC User-Agent), inside
//       the SEC lease; 403/429 pause 60 minutes, 5xx/timeout stop the tick,
//       3 failed ticks skip a filing; at most 2 filings, 5 requests each and
//       50 items scanned per tick; meta cursor from MAX(items.id) plus the seed.
//
//   secParties(env, { now? }) -> { scanned, filings, requests, candidates,
//     baselines, rebaselined, stopped, at, skipped_filings, warnings } or
//     { skipped, at } when the pass does nothing this tick.
//
// Phase 4 recommendations, dark (only when RECS is exactly "on", rec-meta.js
// recsOn): after its own seed and cursor queue, within the same caps, lease
// and pause, the pass drains the accession queue rec_sec_seed (rec-sec-seed.js
// fills it) with readAccession, upserting each party through
// upsertSecSighting and recording each accession in sec_seed_done; an EX-21
// read this way is stored with item_id 0 and its accession. Also only with
// RECS=on, an 8-K's first EX-99.1 is read when a request slot is left (its
// "About" link becomes the party's site) and sightings carry src. With RECS
// unset the pass fetches, builds and writes exactly as before.
import COVERED from "./covered.json";
import { nowIso } from "./lib.js";
import { getMeta, setMeta } from "./ingest.js";
import { fetchPage, filingIndexUrl, sameFiling, htmlToText, ITEM_RE, secUserAgent, takeSecLease, releaseSecLease } from "./excerpt.js";
import { candidateName, dedupeKey, coveredTicker, upsertSightings } from "./expansion.js";
import { recsOn, getMeta as getRecMeta, setMeta as setRecMeta, safeHttpsUrl, nameInDomain } from "./rec-meta.js";
import { upsertSecSighting, REC_SEED_META, REC_SEED_TRIES_META, REC_TOUCHED_META } from "./rec-sec-seed.js";

export const CURSOR_META = "sec_parties_cursor";
export const SEED_META = "sec_parties_seed";
export const PAUSE_META = "sec_parties_pause_until";
export const TRIES_META = "sec_parties_tries";
// The UMAC Upgrade Energy 8-K (filed 2026-10-23), already in zenith-db: read
// once on the first run, then removed. No other historic backfill.
export const SEED_ITEM_IDS = [18];
export const MAX_FILINGS = 2;
export const MAX_REQUESTS = 5;          // per filing: index, 8-K document, two contract exhibits, EX-21
export const MAX_SCANNED = 50;
export const MAX_TRIES = 3;
export const PAUSE_MINUTES = 60;
export const MAX_PARTIES = 6;           // B4: per filing (EX-21 diffs have their own bound)
export const MAX_SUBSIDIARIES = 400;
export const REBASELINE_OVER = 20;
const SECTION_CHARS = 4000;
const PREAMBLE_CHARS = 6000;
const LIST_CHARS = 600;
const FINANCING_HEAD = 600;

// --- B1: which items ------------------------------------------------------------
const SEC_SOURCES = Object.entries(COVERED.sources || {})
  .filter(([k]) => k === "unusual" || /^edgar_[a-z0-9]+$/.test(k)).map(([k]) => k).sort();
const SEC_SOURCE_SET = new Set(SEC_SOURCES);
const FOLDER_RE = /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/(\d+)\/(\d{18})\//;
const TITLE_RE = /^(.+): (\S+)(?: \[Items? ([^\]]*)\])? filed (\d{4}-\d{2}-\d{2})$/;
const EIGHT_K = new Set(["8-K", "8-K/A"]);
const PERIODIC = new Set(["10-Q", "10-K", "10-K/A"]);
const ANNUAL = new Set(["10-K", "10-K/A"]);
const PARTY_ITEMS = ["1.01", "2.01"];

export function parseFilingTitle(title) {
  const m = TITLE_RE.exec(String(title ?? "").trim());
  if (!m) return null;
  const items = m[3] == null ? null : m[3].split(",").map((s) => s.trim()).filter(Boolean);
  return { company: m[1], form: m[2].toUpperCase(), items, filed: m[4] };
}

// The item's reading plan, or null when it is not read (B1).
export function qualify(item) {
  if (!item || item.role != null) return null;
  if (!SEC_SOURCE_SET.has(item.source_key)) return null;
  const ticker = COVERED.sources[item.source_key];
  const f = FOLDER_RE.exec(String(item.url ?? ""));
  if (!ticker || !f) return null;
  const t = parseFilingTitle(item.title);
  if (!t) return null;
  if (EIGHT_K.has(t.form)) {
    if (t.items && !t.items.some((c) => PARTY_ITEMS.includes(c))) return null;
  } else if (!PERIODIC.has(t.form)) return null;
  return { ticker, cik: String(Number(f[1])), form: t.form, items: t.items, filed: t.filed };
}

// --- B2: the filing index, by Type ----------------------------------------------
// Rows of an EDGAR filing index page: { type, description, url }. Columns are
// found from the header row (Seq, Description, Document, Type, Size), else the
// EDGAR order. Links pass sameFiling, so only documents in the filing folder.
export function indexRows(html, indexUrl) {
  const out = [];
  let cols = null;
  for (const row of String(html || "").split(/<tr\b/i).slice(1, 400)) {
    const body = row.split(/<\/tr>/i)[0];
    const th = [...body.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((c) => htmlToText(c[1]).trim().toLowerCase());
    if (th.length) {
      cols = { desc: th.indexOf("description"), doc: th.indexOf("document"), type: th.indexOf("type") };
      continue;
    }
    const cells = [...body.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    if (cells.length < 4) continue;
    const at = (k, d) => cells[cols && cols[k] >= 0 ? cols[k] : d] ?? "";
    const type = htmlToText(at("type", 3)).replace(/\s+/g, "").toUpperCase();
    const link = at("doc", 2).match(/href\s*=\s*["']([^"']+)["']/i);
    const url = link ? sameFiling(link[1], indexUrl) : null;
    if (type && url) out.push({ type, description: htmlToText(at("desc", 1)).replace(/\s+/g, " ").trim(), url });
  }
  return out;
}

// B2's people and financing rules on an EX-10 Description (the financing rule
// also skips an 8-K Item 1.01 section, B3). Investors and lenders are not
// relations.
export const PEOPLE_RE = /\b(?:employment|separation|offer\s+letter|indemnification|incentive\s+plan|equity\s+plan|stock\s+option|restricted\s+stock|award\s+agreement|consulting|severance|retention|change\s+(?:in|of)\s+control|lease|sublease)\b/i;
export const FINANCING_RE = /\b(?:credit\s+agreement|loans?|promissory|notes?|indentures?|securities\s+purchase|subscriptions?|underwriting|placement|sales\s+agreement|at[-\s]the[-\s]market|equity\s+distribution|warrants?|convertible|debentures?)\b/i;

const EX21_RE = /^EX-21(?:\.\d{1,2})?$/;
const EX2_1_RE = /^EX-2\.0?1$/;
const EX10_RE = /^EX-10(?:\.(\d{1,3}))?(?:\.\d+)?[A-Z]?$/;

// The documents to read from the index rows: { primary, contracts: [{ url,
// type, relation }], ex21 }. Two contract exhibits at most, EX-2.1 first.
// opts.ex99 (RECS=on only): an 8-K's first EX-99.1 too, as ex99.
const EX99_1_RE = /^EX-99\.0?1$/;
export function pickDocuments(rows, form, opts = {}) {
  const primary = EIGHT_K.has(form) ? (rows.find((r) => r.type === form) || rows.find((r) => EIGHT_K.has(r.type)))?.url ?? null : null;
  const ex2 = rows.filter((r) => EX2_1_RE.test(r.type)).map((r) => ({ url: r.url, type: r.type, relation: "acquired" }));
  const ex10 = rows.filter((r) => EX10_RE.test(r.type) && !PEOPLE_RE.test(r.description) && !FINANCING_RE.test(r.description))
    .map((r, i) => ({ url: r.url, type: r.type, relation: "partner", n: Number(EX10_RE.exec(r.type)[1] ?? 0), i }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map(({ url, type, relation }) => ({ url, type, relation }));
  const seen = new Set();
  const contracts = [...ex2, ...ex10].filter((c) => !seen.has(c.url) && seen.add(c.url)).slice(0, 2);
  const ex21 = ANNUAL.has(form) ? rows.find((r) => EX21_RE.test(r.type))?.url ?? null : null;
  if (opts.ex99) return { primary, contracts, ex21, ex99: EIGHT_K.has(form) ? rows.find((r) => EX99_1_RE.test(r.type))?.url ?? null : null };
  return { primary, contracts, ex21 };
}

// RECS=on only: the website in an EX-99.1's "About <party>" paragraph, as https://<host>/, when its
// registrable domain carries the party's name (its dedupe key without spaces, or a 4+ letter token).
const ABOUT_RE = /\bAbout\s+/gi;
const LINK_RE = /href\s*=\s*["']([^"']+)["']|\b(https?:\/\/[^\s"'<>()]+)/gi;
export function aboutSite(html, name) {
  const text = String(html ?? "");
  for (const a of text.matchAll(ABOUT_RE)) {
    const tail = text.slice(a.index, a.index + 3000);
    for (const m of tail.matchAll(LINK_RE)) {
      const raw = (m[1] || m[2] || "").trim();
      const u = safeHttpsUrl(raw.replace(/^http:\/\//i, "https://"));
      if (u && !/(^|\.)sec\.gov$/i.test(u.hostname) && nameInDomain(u.hostname, name)) return `https://${u.hostname}/`;
    }
  }
  return null;
}

// --- B4: party names ----------------------------------------------------------
// Legal-suffix words. Case-insensitive words, plus the dotted and short forms
// with their usual case.
const SUFFIX_WORD_RE = /\b(?:inc|incorporated|llc|corp|corporation|company|ltd|limited|llp|gmbh|pty)\b\.?/giu;
const SUFFIX_FORM_RE = /(?<![\p{L}\p{N}.])(?:L\.L\.C\.?|L\.P\.?|S\.p\.A\.?|S\.A\.?|B\.V\.?|N\.V\.?|Co\.|CO\.|LP|AG|plc|PLC|Plc)(?![\p{L}\p{N}])/gu;
function suffixMatches(s) {
  const out = [];
  for (const re of [SUFFIX_WORD_RE, SUFFIX_FORM_RE]) for (const m of s.matchAll(re)) out.push({ start: m.index, end: m.index + m[0].length });
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}
// ", a Florida limited liability company": an entity description.
const DESC_RE = /,\s+an?\s+\p{Lu}[^,;()]{0,80}?\b(?:[Cc]orporation|[Cc]ompany|[Pp]artnership|[Ee]ntity|[Oo]rgani[sz]ation|[Aa]ssociation|[Tt]rust)\b/u;
const DBA_RE = /,?\s+(?:d\/b\/a|d\.b\.a\.?|dba|doing\s+business\s+as)(?![\p{L}\p{N}])[\s:]*/iu;
const SEP = "\u0001";
const DEFINED_RE = /\([^()]*["“”‘’'][^()]*\)/g;
const DESC_SPLIT_RE = /(,\s+an?\s+[^,;()\u0001]{0,80}?\b(?:corporation|company|partnership)\b)/giu;
const AND_RE = /,?\s+and\s+(?=\p{Lu})/gu;
// ", Foo Holdings": a plain comma before a capital starts a new party, unless
// what follows is only a legal suffix ("Foo Holdings, LLC", "Acme, Inc.").
const COMMA_RE = /,\s+(?=\p{Lu})(?!(?:Inc|Incorporated|LLC|L\.L\.C|Corp|Corporation|Co|Ltd|Limited|LP|L\.P|LLP|L\.L\.P|plc|PLC|Plc|GmbH|AG|S\.A|B\.V|N\.V|Pty|S\.p\.A)\.?(?![\p{L}\p{N}]))/gu;
// A prose name starts with a capital or a digit (or lower then upper, as in
// "iRobot"); "capital stock of Acme Robotics" or "into Target Corp." is not one.
const NAME_START_RE = /^(?:[\p{Lu}\p{N}]|\p{Ll}\p{Lu})/u;
const REFERENCE_RE = /^(?:the|its|our|such|each|said)\b/i;
const ROLE_KEYS = new Set(["Buyer", "Seller", "Purchaser", "Parent", "Merger Sub", "Company", "Registrant", "Lender", "Borrower", "Agent"].map(dedupeKey));
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// Lowercase words that open a clause after a party name (case-sensitive, so
// "Made In Space" or "Back To Basics" keep their capitalized words).
const CLAUSE_RE = /\s+(?:as|pursuant|under|in|dated|entered|which|that|who|whose|whereby|to|with|from|by|on|at|upon|effective|hereinafter|hereby|shall|will|has|have|is|was)\b[\s\S]*$/;

// A party list -> its raw parts (B4 "Splitting a list").
export function splitList(text) {
  return String(text ?? "").replace(DEFINED_RE, SEP).replace(DESC_SPLIT_RE, `$1${SEP}`).replace(/;/g, SEP).replace(AND_RE, SEP).replace(COMMA_RE, SEP)
    .split(SEP)
    .map((s) => squash(s).replace(/^[\s,.:]+/, "").replace(/^and\s+/i, "").replace(/[\s,;:]+$/, ""))
    .filter(Boolean);
}

// Step 3: trim at the first comma, at " a "/" an " before a capital and at "(";
// a legal name is also cut after its first run of suffix words ("Foo LLC to
// supply drones" -> "Foo LLC"). A sentence-final period is dropped unless it
// ends an abbreviation.
function trimName(s, { suffixCut }) {
  let n = squash(s);
  n = n.split(",")[0];
  n = n.replace(/\s+an?\s+(?=\p{Lu})[\s\S]*$/u, "");
  n = n.split("(")[0];
  // A trailing lowercase clause is not part of the name: "Upgrade Energy as
  // contemplated by the Merger Agreement" -> "Upgrade Energy" (live, item 18).
  n = n.replace(CLAUSE_RE, "");
  if (suffixCut) {
    const ms = suffixMatches(n);
    if (ms.length) {
      let end = ms[0].end;
      for (const m of ms.slice(1)) {
        if (m.start < end) { end = Math.max(end, m.end); continue; }
        if (/^[\s,]*$/.test(n.slice(end, m.start))) end = m.end; else break;
      }
      n = n.slice(0, end);
    }
  }
  return squash(n).replace(/(?<!\b(?:inc|corp|co|ltd|bros|\p{L}))\.$/iu, "").trim();
}

const isReference = (n) => {
  const k = dedupeKey(n);
  return REFERENCE_RE.test(n) || ROLE_KEYS.has(k) || /\bmerger sub\b/.test(k);
};

// One raw party -> { name, aliases, party } or null (B4 steps 1-5). name is the
// trade name when there is one, else the legal name; aliases carries the legal
// name beside a trade name. A party whose legal or trade name is a covered
// name (the subject among them) is dropped. opts.listed skips step 1 and the
// suffix cut (an EX-21 line already cut after its last suffix word).
export function partyFrom(raw, { listed = false } = {}) {
  const text = squash(raw).replace(/^[\s,.:;]+/, "").replace(/^and\s+/i, "");
  if (!text) return null;
  if (!listed && !suffixMatches(text).length && !DESC_RE.test(text) && !DBA_RE.test(text)) return null;
  const d = DBA_RE.exec(text);
  const legalRaw = d ? text.slice(0, d.index) : text;
  const tradeRaw = d ? text.slice(d.index + d[0].length) : "";
  const clean = (s, suffixCut) => {
    const n = trimName(s, { suffixCut });
    if (!n || isReference(n)) return null;
    if (!listed && !NAME_START_RE.test(n)) return null;
    return candidateName(n);
  };
  const legal = clean(legalRaw, !listed);
  const trade = d ? clean(tradeRaw, false) : null;
  if ([legal, trade].some((n) => n && coveredTicker(n))) return null;
  const name = trade || legal;
  if (!name || !dedupeKey(name)) return null;
  // The trailing clause is cut from the party text too, but only after a d/b/a
  // ("doing business as" itself holds " as").
  const cutAt = d ? d.index + d[0].length : 0;
  const ptext = text.slice(0, cutAt) + text.slice(cutAt).replace(CLAUSE_RE, "");
  const party = squash(ptext.replace(/,?\s+an?\s+\p{Lu}[\s\S]*$/u, "").split("(")[0]).replace(/[\s,;:]+$/, "").slice(0, 120);
  return { name, aliases: trade && legal && dedupeKey(legal) !== dedupeKey(trade) ? [legal] : [], party: party || name };
}

// Sentences of legal text: split at line ends and at . ! ? followed by space
// and a capital or opening quote, unless the period ends an abbreviation
// (Inc., Corp., L.L.C., U.S., a single letter).
const ABBR_END_RE = /(?:\b(?:inc|corp|co|ltd|no|nos|mr|mrs|ms|dr|jr|sr|st|vs|approx|etc|bros)|(?:^|[^\p{L}])\p{L})\.$/iu;
export function sentences(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    let start = 0;
    for (const m of line.matchAll(/[.!?]["'”’)]*\s+(?=[\p{Lu}"“])/gu)) {
      const end = m.index + 1;
      if (line[m.index] === "." && ABBR_END_RE.test(line.slice(Math.max(start, end - 12), end))) continue;
      const s = line.slice(start, m.index + m[0].trimEnd().length).trim();
      if (s) out.push(s);
      start = m.index + m[0].length;
    }
    const s = line.slice(start).trim();
    if (s) out.push(s);
  }
  return out;
}

const listText = (s) => s.split(";")[0].slice(0, LIST_CHARS);
const LIST_KW_RE = /\b(?:by\s+and\s+between|by\s+and\s+among|between|among|with(?:\s+and\s+into)?)\b/giu;
const PREAMBLE_KW_RE = /\b(?:by\s+and\s+between|by\s+and\s+among|between|among)\b/iu;
const DEAL_RE = /\b(?:agreements?|contracts?|orders?|mergers?|amendments?|letters?\s+of\s+intent|memorand(?:um|a))\b/i;
// The optional "all ... of" runs to the last "of" before a capital or digit:
// "all of the issued and outstanding shares of capital stock of Acme" -> Acme.
const ACQ_RE = /\b(?:acquisition\s+of|acquired|to\s+acquire|merger\s+with(?:\s+and\s+into)?)\s+(?:(?:substantially\s+)?all\s+(?:[^\s.;,]+\s+){0,12}of\s+(?=[\p{Lu}\p{N}]))?/giu;

// The parties of a party list.
const listParties = (text) => splitList(listText(text)).map((p) => partyFrom(p)).filter(Boolean);

// B3 contract exhibits: the preamble, the first sentence within the first
// 6,000 characters that names its parties after "by and between", "by and
// among", "between" or "among".
export function preambleParties(text) {
  for (const s of sentences(String(text ?? "").slice(0, PREAMBLE_CHARS))) {
    const m = PREAMBLE_KW_RE.exec(s);
    if (!m) continue;
    const parties = listParties(s.slice(m.index + m[0].length));
    if (parties.length) return parties;
  }
  return [];
}

// B3 8-K sections: { "1.01": text, "2.01": text } from the document text, each
// from its Item heading to the next, at most 4,000 characters.
export function itemSections(text) {
  const t = String(text ?? "");
  const heads = [...t.matchAll(ITEM_RE)].slice(0, 80).map((m) => ({
    at: m.index + (t[m.index] === "\n" ? 1 : 0), code: (/\d{1,2}(?:\.\d{1,2})?/.exec(m[0]) || [""])[0],
  }));
  const out = {};
  heads.forEach((h, i) => {
    if (!PARTY_ITEMS.includes(h.code) || out[h.code]) return;
    const sec = t.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : t.length).slice(0, SECTION_CHARS);
    if (sec.trim().length > 12) out[h.code] = sec;
  });
  return out;
}

// An 8-K section's parties: list sentences with a deal word before the list
// keyword, and in Item 2.01 the acquisition pattern too.
export function sectionParties(section, code) {
  const out = [];
  for (const s of sentences(section)) {
    if (code === "2.01") {
      for (const m of s.matchAll(ACQ_RE)) {
        const first = splitList(listText(s.slice(m.index + m[0].length)))[0];
        const p = first ? partyFrom(first) : null;
        if (p) out.push(p);
      }
    }
    for (const m of s.matchAll(LIST_KW_RE)) {
      if (!DEAL_RE.test(s.slice(0, m.index))) continue;
      out.push(...listParties(s.slice(m.index + m[0].length)));
      break;
    }
  }
  return out;
}

// The 8-K document's parties: [{ party, relation }], Item 2.01 first.
// items: the title's item list (null: the document's headings decide).
export function eightKParties(text, items) {
  const sections = itemSections(text);
  const out = [];
  for (const code of ["2.01", "1.01"]) {
    const sec = sections[code];
    if (!sec || (items && !items.includes(code))) continue;
    if (code === "1.01" && FINANCING_RE.test(sec.slice(0, FINANCING_HEAD))) continue;
    for (const p of sectionParties(sec, code)) out.push({ ...p, relation: code === "2.01" ? "acquired" : "partner" });
  }
  return { parties: out, codes: Object.keys(sections) };
}

// B5: an EX-21's subsidiary names, Map(dedupe key -> { name, aliases, party }).
// One line per row; a line is kept only with a legal-suffix word and is cut
// after its last one (the jurisdiction column goes).
export function ex21Names(text) {
  const out = new Map();
  for (const raw of String(text ?? "").split("\n")) {
    const line = squash(raw);
    if (!line || /^(?:list\s+of\s+)?(?:significant\s+)?subsidiaries\b/i.test(line) || /^exhibit\b/i.test(line)) continue;
    const ms = suffixMatches(line);
    if (!ms.length) continue;
    const p = partyFrom(line.slice(0, Math.max(...ms.map((m) => m.end))), { listed: true });
    if (!p) continue;
    const k = dedupeKey(p.name);
    if (k && !out.has(k)) out.set(k, p);
    if (out.size >= MAX_SUBSIDIARIES) break;
  }
  return out;
}

// --- B7: fetching ---------------------------------------------------------------
class Stop {
  constructor(kind, status) { this.kind = kind; this.status = status; }
}
// One document through fetchPage: { html, url } or null (a 404 or another
// unreadable document is skipped). A 403/429 or a block page throws a pause, a 5xx, timeout
// or network error a tick stop.
async function getDoc(ctx, url) {
  if (ctx.requests >= MAX_REQUESTS) return null;
  ctx.requests++;
  const page = await fetchPage(url, ctx.ua);
  const s = page.status;
  if (s === "ok") return { html: page.html, url };
  if (s === "http_403" || s === "http_429" || s === "blocked") throw new Stop("pause", s);
  if (/^http_5\d\d$/.test(s) || s.startsWith("error")) throw new Stop("stop", s);
  ctx.notes.push(`${url}: ${s}`);
  return null;
}

// Reads one qualifying filing: { sightings, subsidiaries: null | { url, names } }.
async function readFiling(ctx, item, q) {
  const indexUrl = filingIndexUrl(item.url);
  const isIndex = /-index\.html?$/i.test(new URL(item.url).pathname);
  const idx = indexUrl ? await getDoc(ctx, indexUrl) : null;
  const rows = idx ? indexRows(idx.html, indexUrl) : [];
  const docs = ctx.recs ? pickDocuments(rows, q.form, { ex99: true }) : pickDocuments(rows, q.form);
  return readDocs(ctx, docs, q, isIndex ? null : item.url, (p, relation, url) => sighting(item, q, p, relation, url));
}

// The reading after the index, shared by readFiling and readAccession. fallback: the 8-K document URL
// when the index names none. make(p, relation, url) -> a sighting. ctx.recs (RECS=on only) adds src,
// the EX-99.1 read and site; ctx.ex21Only (a seed 10-K) reads no contract.
async function readDocs(ctx, docs, q, fallback, make) {
  const found = [];
  if (EIGHT_K.has(q.form)) {
    const primary = docs.primary || fallback;
    const doc = primary ? await getDoc(ctx, primary) : null;
    const r = doc ? eightKParties(htmlToText(doc.html), q.items) : { parties: [], codes: [] };
    // No item list in the title: the document's own Item 1.01 or 2.01 heading
    // decides, so an unreadable or other-item document ends the filing here.
    if (!q.items && !r.codes.length) return { sightings: [], subsidiaries: null, skipped: true };
    for (const p of r.parties) found.push(ctx.recs ? { ...p, url: doc.url, src: p.relation === "acquired" ? "item_201" : "item_101" } : { ...p, url: doc.url });
  }
  if (!ctx.ex21Only) {
    for (const c of docs.contracts) {
      const doc = await getDoc(ctx, c.url);
      if (doc) for (const p of preambleParties(htmlToText(doc.html))) found.push(ctx.recs ? { ...p, relation: c.relation, url: doc.url, src: EX2_1_RE.test(c.type) ? "ex2_1" : "ex10" } : { ...p, relation: c.relation, url: doc.url });
    }
  }
  let subsidiaries = null;
  if (docs.ex21) {
    const doc = await getDoc(ctx, docs.ex21);
    if (doc) subsidiaries = { url: doc.url, names: ex21Names(htmlToText(doc.html)) };
  }
  // RECS=on: an 8-K's EX-99.1, when a request slot is left and a party was found, for its website.
  // Optional: any failure of this read (a Stop included) only means no site. The request still counts;
  // a 403/429 is kept in ctx.ex99Pause and pauses the pass after this filing's parties are written.
  let ex99 = null;
  if (ctx.recs && docs.ex99 && found.length) {
    try {
      ex99 = await getDoc(ctx, docs.ex99);
    } catch (e) {
      const why = e instanceof Stop ? e.status : `error_internal: ${String(e?.message || e).slice(0, 120)}`;
      ctx.notes.push(`${docs.ex99}: ${why} (EX-99.1 not read)`);
      if (e instanceof Stop && e.kind === "pause") ctx.ex99Pause = e.status;
    }
  }
  const keys = new Set();
  const sightings = [];
  for (const p of found) {
    const k = dedupeKey(p.name);
    if (!k || keys.has(k)) continue;
    keys.add(k);
    const s = make(p, p.relation, p.url);
    if (ctx.recs) {
      s.src = p.src;
      const site = ex99 ? aboutSite(ex99.html, p.name) : null;
      if (site) s.site = site;
    }
    sightings.push(s);
    if (sightings.length >= MAX_PARTIES) break;
  }
  return { sightings, subsidiaries };
}

// RECS=on only (the seed drain; exported for its tests): one queued accession, read with no zenith item.
// e: { cik, ticker, accession, form, items, filed, primary, item_id? }. An 8-K reads the index, the
// document and, when parties are found, up to 2 contracts and the EX-99.1; with no item list and no
// Item 1.01 or 2.01 heading it stops after the index and the document (skipped). A 10-K or 10-K/A
// reads the index and the EX-21 only. -> { sightings, subsidiaries, q, title, outcome: "read" | "skipped" }
export async function readAccession(ctx, e) {
  const acc = String(e.accession);
  const cik = String(Number(e.cik));
  const form = String(e.form ?? "").toUpperCase();
  const items = Array.isArray(e.items) && e.items.length ? e.items.map(String) : null;
  const q = { ticker: String(e.ticker ?? ""), cik, form, items, filed: String(e.filed ?? "").slice(0, 10) };
  const folder = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/`;
  const indexUrl = `${folder}${acc.slice(0, 10)}-${acc.slice(10, 12)}-${acc.slice(12)}-index.htm`;
  const title = `${q.ticker}: ${form}${items ? ` [Items ${items.join(", ")}]` : ""} filed ${q.filed}`;
  const make = (p, relation, url) => ({ name: p.name, aliases: p.aliases, party: p.party, relation, subject: q.ticker, tickers: [q.ticker],
    accession: acc, ...(e.item_id ? { item_id: e.item_id } : {}), url, title, at: `${q.filed}T00:00:00.000Z`, form, items, seed: e.from !== "recall" });
  if (EIGHT_K.has(form) && items && !items.some((c) => PARTY_ITEMS.includes(c))) return { sightings: [], subsidiaries: null, q, title, outcome: "skipped" };
  const idx = await getDoc(ctx, indexUrl);
  const docs = pickDocuments(idx ? indexRows(idx.html, indexUrl) : [], form, { ex99: true });
  const annual = ANNUAL.has(form);
  if (annual) ctx.ex21Only = true;
  const r = await readDocs(ctx, docs, q, e.primary ? `${folder}${e.primary}` : null, make);
  return { sightings: r.sightings, subsidiaries: r.subsidiaries, q, title, outcome: r.skipped ? "skipped" : "read" };
}

const sighting = (item, q, p, relation, url) => ({
  name: p.name, aliases: p.aliases, party: p.party, origin: "sec_filing", relation, subject: q.ticker, tickers: [q.ticker],
  kind: "coverage", item_id: item.id, url, title: item.title, at: item.nm_first_seen,
});

// B5: compares an EX-21 with the stored list for the CIK and writes the new
// list. Returns { sightings, baseline, rebaselined }.
async function diffSubsidiaries(db, item, q, sub, now) {
  if (!sub.names.size) return { sightings: [], baseline: false, rebaselined: false, note: `${sub.url}: no subsidiary names read` };
  const keys = [...sub.names.keys()];
  const row = await db.prepare("SELECT names, filed FROM sec_subsidiaries WHERE cik = ?").bind(q.cik).first();
  // An accession read by the seed drain (RECS=on only) has no zenith item: item_id 0 (the documented
  // sentinel) and its accession. The live pass's statement is unchanged.
  const write = () => (item.accession ? db.prepare(
    `INSERT INTO sec_subsidiaries (cik, ticker, names, item_id, filed, updated_at, accession) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)
       ON CONFLICT(cik) DO UPDATE SET ticker = excluded.ticker, names = excluded.names, item_id = excluded.item_id,
         filed = excluded.filed, updated_at = excluded.updated_at, accession = excluded.accession`,
  ).bind(q.cik, q.ticker, JSON.stringify(keys), q.filed, now, item.accession) : db.prepare(
    `INSERT INTO sec_subsidiaries (cik, ticker, names, item_id, filed, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(cik) DO UPDATE SET ticker = excluded.ticker, names = excluded.names, item_id = excluded.item_id,
         filed = excluded.filed, updated_at = excluded.updated_at`,
  ).bind(q.cik, q.ticker, JSON.stringify(keys), item.id, q.filed, now)).run();
  if (!row) { await write(); return { sightings: [], baseline: true, rebaselined: false }; }
  if (q.filed < row.filed) return { sightings: [], baseline: false, rebaselined: false, note: `EX-21 of ${q.filed} is older than the stored ${row.filed}` };
  let stored;
  try { stored = new Set(JSON.parse(row.names)); } catch { stored = new Set(); }
  const fresh = keys.filter((k) => !stored.has(k));
  if (fresh.length > REBASELINE_OVER) {
    await write();
    return { sightings: [], baseline: false, rebaselined: true, note: `EX-21 of CIK ${q.cik}: ${fresh.length} new names is a format change, stored as the new baseline` };
  }
  const sightings = fresh.map((k) => sighting(item, q, sub.names.get(k), "subsidiary", sub.url));
  return { sightings, baseline: false, rebaselined: false, write };
}

// --- The pass -----------------------------------------------------------------
const parse = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };
const isMissingTable = (e) => /no such table/i.test(String(e?.message || e));

async function tablesReady(db) {
  try {
    await db.prepare("SELECT 1 FROM expansion_candidates LIMIT 1").all();
    await db.prepare("SELECT 1 FROM sec_subsidiaries LIMIT 1").all();
    return true;
  } catch (e) {
    if (isMissingTable(e)) return false;
    throw e;
  }
}

const ITEM_COLS = "id, source_key, ticker, url, title, role, nm_first_seen";

// A later item with the same URL as an earlier SEC-source item is the same
// filing (two sources can list it): it is not read twice. The source list is
// one JSON value, not one ? per key: it grows with the catalog, and D1 refuses
// a statement over 100 bound parameters. The plan is the same (the covering
// idx_items_source_url, source_key and url).
export async function firstWithUrl(db, url, sources = SEC_SOURCES) {
  const r = await db.prepare("SELECT MIN(id) AS id FROM items WHERE source_key IN (SELECT value FROM json_each(?1)) AND url = ?2")
    .bind(JSON.stringify(sources), url).first();
  return r?.id ?? null;
}

// --- Phase 4: the seed queue drain (RECS=on only) ------------------------------------------------------
const SEED_DONE_SQL = "INSERT INTO sec_seed_done (accession, cik, outcome, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(accession) DO NOTHING";
const ACC_RE = /^\d{18}$/;
const queueStmt = (db, queue) => (queue.length ? setRecMeta(db, REC_SEED_META, JSON.stringify(queue)) : db.prepare("DELETE FROM meta WHERE key = ?1").bind(REC_SEED_META));
const triesStmt = (db, tries) => (tries ? setRecMeta(db, REC_SEED_TRIES_META, JSON.stringify(tries)) : db.prepare("DELETE FROM meta WHERE key = ?1").bind(REC_SEED_TRIES_META));

// Reads queued accessions while the tick has filing slots. An accession already in sec_seed_done
// leaves the queue with no request; a read one is recorded in sec_seed_done ('read' or 'skipped') in
// the same batch as the queue update; failures are counted in rec_sec_seed_tries and the third writes
// 'failed' and drops it, so one bad accession never holds the queue. A 403/429 pauses the pass as its
// own reads do.
async function drainRecSeed(db, out, st, { at, now, ua, writes }) {
  const raw = await getRecMeta(db, REC_SEED_META);
  if (raw == null) return;
  const parsed = parse(raw, []);
  let queue = (Array.isArray(parsed) ? parsed : []).filter((e) => e && ACC_RE.test(String(e.accession)) && /^\d{1,10}$/.test(String(e.cik)) && typeof e.form === "string");
  if (!queue.length) { await db.batch([queueStmt(db, queue)]); return; }
  let tries = parse(await getRecMeta(db, REC_SEED_TRIES_META), null);
  const seed = { read: 0, skipped: 0, failed: 0, done_before: 0, candidates: 0 };
  out.seed = seed;
  for (const e of [...queue]) {
    if (out.filings >= MAX_FILINGS) break;
    const drop = () => { queue = queue.filter((x) => x.accession !== e.accession); };
    if (await db.prepare("SELECT outcome FROM sec_seed_done WHERE accession = ?1").bind(String(e.accession)).first()) {
      drop();
      seed.done_before++;
      await db.batch([queueStmt(db, queue)]);
      continue;
    }
    if (!st.lease) {
      st.lease = await takeSecLease(db, at);
      if (!st.lease) { out.stopped = "sec lease held"; break; }
    }
    out.filings++;
    const ctx = { ua, requests: 0, notes: [], recs: true };
    try {
      const res = await readAccession(ctx, e);
      const sightings = [...res.sightings];
      let sub = null;
      if (res.subsidiaries) {
        sub = await diffSubsidiaries(db, { id: 0, accession: String(e.accession) }, res.q, res.subsidiaries, at);
        if (sub.baseline) out.baselines++;
        if (sub.rebaselined) out.rebaselined++;
        if (sub.note) out.warnings.push(sub.note);
        for (const s of sub.sightings) sightings.push({ name: s.name, aliases: s.aliases, party: s.party, relation: "subsidiary", subject: res.q.ticker,
          tickers: [res.q.ticker], accession: String(e.accession), url: s.url, title: res.title, at: `${res.q.filed}T00:00:00.000Z`, src: "ex21",
          form: res.q.form, items: res.q.items, seed: e.from !== "recall" });
      }
      for (const s of sightings) {
        try {
          const up = await upsertSecSighting(db, s, { now: at });
          seed.candidates += up.upserted;
          if (up.warning) out.warnings.push(`expansion candidate skipped: ${up.warning}`);
        } catch (err) {
          out.warnings.push(`expansion candidates not saved: ${String(err?.message || err).slice(0, 160)}`);
        }
      }
      if (sub?.write) await sub.write();
      out.warnings.push(...ctx.notes);
      drop();
      seed[res.outcome]++;
      const stmts = [db.prepare(SEED_DONE_SQL).bind(String(e.accession), String(Number(e.cik)), res.outcome, at), queueStmt(db, queue), setRecMeta(db, REC_TOUCHED_META, at)];
      if (tries && tries.accession === e.accession) { tries = null; stmts.push(triesStmt(db, null)); }
      await db.batch(stmts);
      if (ctx.ex99Pause) {
        out.stopped = ctx.ex99Pause;
        writes.push(setMeta(db, PAUSE_META, nowIso(now + PAUSE_MINUTES * 60_000)));
        break;
      }
    } catch (err) {
      const stop = err instanceof Stop ? err : new Stop("stop", `error_internal: ${String(err?.message || err).slice(0, 120)}`);
      out.stopped = stop.status;
      if (stop.kind === "pause") writes.push(setMeta(db, PAUSE_META, nowIso(now + PAUSE_MINUTES * 60_000)));
      const n = (tries && tries.accession === e.accession ? Number(tries.n) || 0 : 0) + 1;
      if (n >= MAX_TRIES) {
        drop();
        seed.failed++;
        tries = null;
        await db.batch([db.prepare(SEED_DONE_SQL).bind(String(e.accession), String(Number(e.cik)), "failed", at), queueStmt(db, queue), triesStmt(db, null)]);
      } else {
        tries = { accession: e.accession, n };
        await db.batch([triesStmt(db, tries)]);
      }
      break;
    } finally {
      out.requests += ctx.requests;
    }
  }
}

export async function secParties(env, { now = Date.now() } = {}) {
  const db = env.DB;
  const at = nowIso(now);
  if (!env.CONTACT_EMAIL) return { skipped: "CONTACT_EMAIL is not set", at };
  if (!await tablesReady(db)) return { skipped: "no table", at };
  const pause = await getMeta(db, PAUSE_META);
  if (pause && pause > at) return { skipped: "paused", until: pause, at };

  let cursor = await getMeta(db, CURSOR_META);
  const writes = [];
  let seedRaw;
  if (cursor == null) {
    // First run: only items ingested from now on, plus the seed.
    const max = (await db.prepare("SELECT MAX(id) AS id FROM items").first())?.id ?? 0;
    cursor = String(max);
    seedRaw = JSON.stringify(SEED_ITEM_IDS);
    writes.push(setMeta(db, CURSOR_META, cursor), setMeta(db, SEED_META, seedRaw));
  } else {
    seedRaw = await getMeta(db, SEED_META);
  }
  let cur = Number(cursor) || 0;
  let seed = (Array.isArray(parse(seedRaw, [])) ? parse(seedRaw, []) : []).filter((x) => Number.isInteger(x) && x > 0);
  let tries = parse(await getMeta(db, TRIES_META), null);
  const startCur = cur, startSeed = seedRaw == null ? "[]" : JSON.stringify(seed), startTries = JSON.stringify(tries);
  // A malformed or emptied seed list is cleared.
  if (seedRaw != null && (!seed.length || JSON.stringify(seed) !== seedRaw)) writes.push(seed.length ? setMeta(db, SEED_META, JSON.stringify(seed)) : db.prepare("DELETE FROM meta WHERE key = ?").bind(SEED_META));

  const seedRows = seed.length
    ? (await db.prepare(`SELECT ${ITEM_COLS} FROM items WHERE id IN (${seed.map(() => "?").join(",")})`).bind(...seed).all()).results || []
    : [];
  const byId = new Map(seedRows.map((r) => [r.id, r]));
  const queue = [
    ...seed.map((id) => ({ id, seed: true, row: byId.get(id) || null })),
    ...((await db.prepare(`SELECT ${ITEM_COLS} FROM items WHERE id > ? ORDER BY id LIMIT ?`).bind(cur, MAX_SCANNED).all()).results || [])
      .filter((row) => !seed.includes(row.id)).map((row) => ({ id: row.id, seed: false, row })),
  ];

  const out = { scanned: 0, filings: 0, requests: 0, candidates: 0, baselines: 0, rebaselined: 0, stopped: null, at, skipped_filings: [], warnings: [] };
  const done = (e) => {
    if (e.seed) seed = seed.filter((x) => x !== e.id);
    else cur = Math.max(cur, e.id);
    if (tries && tries.item_id === e.id) tries = null;
  };
  const ua = secUserAgent(env);
  let lease = false;
  try {
    for (const e of queue) {
      if (out.scanned >= MAX_SCANNED) break;
      out.scanned++;
      const q = e.row ? qualify(e.row) : null;
      if (!q) { done(e); continue; }
      const first = await firstWithUrl(db, e.row.url);
      if (first != null && first < e.id) { done(e); continue; }
      if (out.filings >= MAX_FILINGS) { out.scanned--; break; }
      if (!lease) {
        lease = await takeSecLease(db, at);
        if (!lease) { out.scanned--; out.stopped = "sec lease held"; break; }
      }
      out.filings++;
      const ctx = recsOn(env) ? { ua, requests: 0, notes: [], recs: true } : { ua, requests: 0, notes: [] };
      try {
        const res = await readFiling(ctx, e.row, q);
        const sightings = [...res.sightings];
        let sub = null;
        if (res.subsidiaries) {
          sub = await diffSubsidiaries(db, e.row, q, res.subsidiaries, at);
          if (sub.baseline) out.baselines++;
          if (sub.rebaselined) out.rebaselined++;
          if (sub.note) out.warnings.push(sub.note);
          sightings.push(...sub.sightings);
        }
        if (sightings.length) {
          const up = await upsertSightings(db, sightings, { now: at });
          out.candidates += up.upserted;
          out.warnings.push(...up.warnings.map((w) => w.warning));
        }
        // The stored list is replaced after the candidates are written; an
        // upsert failure is a warning and the filing still counts as done (B6).
        if (sub?.write) await sub.write();
        out.warnings.push(...ctx.notes);
        done(e);
        // RECS=on only: a 403/429 on the optional EX-99.1 read pauses the pass once the filing is done.
        if (ctx.ex99Pause) {
          out.stopped = ctx.ex99Pause;
          writes.push(setMeta(db, PAUSE_META, nowIso(now + PAUSE_MINUTES * 60_000)));
          break;
        }
      } catch (err) {
        // A 403/429 pauses the pass; a 5xx, timeout, network or other error
        // stops this tick. The filing is not done; its third failed tick skips it.
        const stop = err instanceof Stop ? err : new Stop("stop", `error_internal: ${String(err?.message || err).slice(0, 120)}`);
        out.stopped = stop.status;
        if (stop.kind === "pause") writes.push(setMeta(db, PAUSE_META, nowIso(now + PAUSE_MINUTES * 60_000)));
        const n = (tries && tries.item_id === e.id ? Number(tries.n) || 0 : 0) + 1;
        if (n >= MAX_TRIES) { done(e); out.skipped_filings.push(e.id); }
        else tries = { item_id: e.id, n };
        break;
      } finally {
        out.requests += ctx.requests;
      }
    }
    // Phase 4 recommendations (RECS=on only): the seed queue, after the pass's own queue.
    if (recsOn(env) && !out.stopped && out.filings < MAX_FILINGS) {
      const st = { lease };
      try {
        await drainRecSeed(db, out, st, { at, now, ua, writes });
      } catch (err) {
        out.warnings.push(`seed drain: ${String(err?.message || err).slice(0, 160)}`);
      } finally {
        lease = st.lease;
      }
    }
  } finally {
    if (lease) await releaseSecLease(db);
    if (cur !== startCur) writes.push(setMeta(db, CURSOR_META, String(cur)));
    if (JSON.stringify(seed) !== startSeed) writes.push(seed.length ? setMeta(db, SEED_META, JSON.stringify(seed)) : db.prepare("DELETE FROM meta WHERE key = ?").bind(SEED_META));
    if (JSON.stringify(tries) !== startTries) writes.push(tries ? setMeta(db, TRIES_META, JSON.stringify(tries)) : db.prepare("DELETE FROM meta WHERE key = ?").bind(TRIES_META));
    if (writes.length) await db.batch(writes);
  }
  if (!out.skipped_filings.length) delete out.skipped_filings;
  if (!out.warnings.length) delete out.warnings;
  return out;
}
