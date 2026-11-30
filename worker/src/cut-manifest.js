// Cut record: what an excerpt left out of the document it was built from. Computed when the document
// store keeps a fetched document (doc-store.js keepFetched, in the cron's last stage, never inside the
// excerpt pass) and stored beside it in doc_cuts. Never shown to the grader: no claim, label, recent or
// rubric route reads it; the item record and its page show it to the owner as counts and short headings.
// Pure: no D1 call, no fetch, no clock, no log. Imports excerpt.js only.
//   chars     chars_in, the text the excerpt builder chose from (page: from the article's start, or the
//             whole page when no start was found; sec: the filing's body and the exhibit after its tail
//             cut; pdf: the pages; fedreg: the record's head and the supplementary text; feed: the body
//             with its feed chrome dropped), and chars_out, the excerpt. The line (and an exhibit's
//             "EX-99.1: " label) the builder puts between two texts it reads is counted in chars_in, so
//             a document kept whole reads chars_out = chars_in, never more.
//   tail      the boilerplate tail the builder cut (forward-looking statements, safe harbor, contacts,
//             signatures, an "About" section without figures): characters, sections and the first
//             HEADINGS_MAX headings, each at most HEADING_CHARS characters (owner-only short spans).
//   sentences per part, summed: total; kept (found in the excerpt); long, the figure sentences past the
//             lead that the picker passes over as longer than half its budget and that are not in the
//             excerpt (only when the part's text exceeded its budget).
//   figures   money and percentage figures in what the builder read before its tail cut (figs_doc) and
//             how many fewer the excerpt holds (figs_out).
//   items     an SEC filing's Item numbers (items_doc) and those with no "Item N.NN" in the excerpt.
//   rebuilt   1 when the excerpt builder, run again over the same document and budget, gives the
//             stored excerpt; 0 says the counts describe a different build (a budget changed since).
// The filing-item pattern ITEM_RE is shared and global: it is read here only through matchAll, which
// never moves its lastIndex.
// Switch (Worker secret): CUT_MANIFEST=off computes and stores nothing.
import {
  MONEY_RE, PCT_RE, ITEM_RE, HARD_TAIL_RE, aboutBoilerplate, dropFeedChrome, WP_FOOTER_RE, usableHeading, splitSentences, figureScore,
  pickText, cutTail, secBody, secExcerpt, secBodyChars, pdfExcerpt, fedregExcerpt, feedText, EXCERPT_CHARS, LEAD_CHARS, UNANCHORED_CHARS,
  MIN_BODY_CHARS,
} from "./excerpt.js";

export const CUT_V = 1;
export const HEADINGS_MAX = 8;
export const HEADING_CHARS = 80;
export const ITEMS_MAX = 20;
export const DETAIL_MAX = 4_000;
export const MANIFEST_INPUT = 300_000; // characters of each text the manifest reads
export const CUT_KINDS = ["page", "sec", "pdf", "fedreg", "feed"];
const TAIL_MIN_KEEP = 300; // cutTail's default: no tail mark in the first 300 characters
const SEC_HEAD_LEAD = 400; // secExcerpt's lead for the filing's own text when an exhibit follows
const SEC_LABEL = "EX-99.1: "; // secExcerpt's label before the exhibit, after a line break
const PDF_LEAD = 400; // pdfExcerpt's longest lead (the cover)

// CUT_MANIFEST (Worker secret): unset or any value but "off" keeps cut records.
export const cutManifestOn = (env) => String(env?.CUT_MANIFEST ?? "").trim().toLowerCase() !== "off";

// The first n UTF-16 units, one fewer when the cut would split a surrogate pair.
function units(s, n) {
  const t = typeof s === "string" ? s : s == null ? "" : String(s);
  if (t.length <= n) return t;
  const c = t.charCodeAt(n - 1);
  return t.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
const clip = (s) => units(s, MANIFEST_INPUT);

// --- Figures ------------------------------------------------------------------------------------------
// One number expression: an optional currency sign, the number, an optional scale or percent word. It is a
// figure when the builder's own money or percent rule matches it (figureScore's MONEY_RE and PCT_RE).
// A long expression (a run of digits and commas, over which the two rules backtrack at every digit) is
// tested on its first FIG_HEAD and last FIG_TAIL characters, with the same answer: its currency sign can
// only lead it, its scale or percent word only end it, and between them are digits, commas and a point.
const NUMBER_EXPR = /(?:US\$|C\$|A\$|NT\$|\$|€|£|¥)?\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|thousand|trillion|mn|bn|percent|per cent|bps|basis points|[MB])\b|\s?%)?/gi;
const FIG_HEAD = 8, FIG_TAIL = 48;
const figureEnds = (s) => (s.length <= FIG_HEAD + FIG_TAIL ? s : s.slice(0, FIG_HEAD) + s.slice(-FIG_TAIL));
export function countFigures(text) {
  let n = 0;
  for (const m of String(text ?? "").matchAll(NUMBER_EXPR)) {
    const s = figureEnds(m[0]);
    if (MONEY_RE.test(s) || PCT_RE.test(s)) n++;
  }
  return n;
}

// --- Filing items -------------------------------------------------------------------------------------
const ITEM_NUMBER = /(\d{1,2}(?:\.\d{1,2})?[A-Z]?)$/;
// The distinct Item numbers of a filing's text, in order ("2.02", "5.02", "1A").
export function itemNumbers(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(ITEM_RE)) {
    const n = ITEM_NUMBER.exec(m[0])?.[1];
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
const itemIn = (n, excerpt) => new RegExp(`(?:ITEM|Item)[ \\t\\u00a0]+${n.replace(".", "\\.")}(?![0-9A-Za-z]|\\.[0-9])`).test(excerpt);

// --- Anchor and tail ------------------------------------------------------------------------------------
// Where excerptInfo() starts a page's excerpt: the first match of the usable heading's, then the title's,
// opening words; -1 when neither is found. A copy of excerptInfo's search (a test holds them equal).
export function anchorStart(text, title, heading = "") {
  const anchors = [usableHeading(heading) ? heading : "", title].filter(Boolean);
  for (const a of anchors) {
    const words = String(a).replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 4);
    if (words.length < 2) continue;
    const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\W+(?:\\w+\\W+){0,2}"), "i");
    const m = re.exec(text);
    if (m) return m.index;
  }
  return -1;
}

// What cutTail() drops from text: { keptChars (cutTail's length), tailChars, sections (tail marks from the
// cut on), headings (their lines, at most HEADINGS_MAX of HEADING_CHARS) }. The same marks as cutTail: a
// line past the first 300 characters, at most 120 long, matching HARD_TAIL_RE or an "About" boilerplate
// heading; the cut is at the first hard mark or the first "About" section without money or percent.
export function tailCut(text) {
  const t = String(text ?? "");
  const marks = [];
  let at = 0;
  for (const line of t.split("\n")) {
    const s = line.replace(/\s+/g, " ").trim();
    if (at >= TAIL_MIN_KEEP && s && s.length <= 120) {
      if (HARD_TAIL_RE.test(s)) marks.push({ at, hard: true, s });
      else if (aboutBoilerplate(s)) marks.push({ at, hard: false, s });
    }
    at += line.length + 1;
  }
  for (let k = 0; k < marks.length; k++) {
    const section = t.slice(marks[k].at, k + 1 < marks.length ? marks[k + 1].at : t.length);
    if (marks[k].hard || (!MONEY_RE.test(section) && !PCT_RE.test(section))) {
      const cut = marks.slice(k);
      return { keptChars: t.slice(0, marks[k].at).trim().length, tailChars: t.slice(marks[k].at).trim().length, sections: cut.length,
        headings: cut.slice(0, HEADINGS_MAX).map((m) => units(m.s, HEADING_CHARS)) };
    }
  }
  return { keptChars: t.trim().length, tailChars: 0, sections: 0, headings: [] };
}
const NO_TAIL = Object.freeze({ keptChars: 0, tailChars: 0, sections: 0, headings: [] });

// --- Sentences ----------------------------------------------------------------------------------------
// One part the builder picks from: { total, kept, long }. pick = false for a part kept whole (the Federal
// Register record's head): no sentence of it is passed over as long.
export function sentenceCut(text, excerpt, { budget = EXCERPT_CHARS, lead = LEAD_CHARS, pick = true } = {}) {
  const t = String(text ?? "").trim();
  if (!t) return { total: 0, kept: 0, long: 0 };
  const ex = String(excerpt ?? "");
  const sents = splitSentences(t);
  let kept = 0, long = 0;
  for (const s of sents) if (ex.includes(s.text)) kept++;
  if (pick && t.length > budget) {
    // pickText's lead: whole sentences up to `lead` characters, the first always.
    let used = 0, k = 0;
    for (; k < sents.length; k++) {
      const len = sents[k].text.length + 1;
      if (used > 0 && used + len > lead) break;
      used += len;
    }
    for (let j = k; j < sents.length; j++) {
      const s = sents[j].text;
      if (s.length + 3 > budget / 2 && figureScore(s) > 0 && !ex.includes(s)) long++;
    }
  }
  return { total: sents.length, kept, long };
}

// --- By kind --------------------------------------------------------------------------------------------
// Each returns { anchored, start, chars_in, before (the text read before the tail cut), tail, parts
// ([{ part, text, budget, lead, pick }]), items, pages, rebuilt }.
function pageCut(doc, excerpt, title, budget) {
  const text = clip(doc.text);
  const start = anchorStart(text, title, doc.heading ?? "");
  if (start >= 0) {
    const from = text.slice(start);
    const picked = cutTail(from);
    return { anchored: 1, start, chars_in: from.length, before: from, tail: tailCut(from), parts: [{ part: "text", text: picked, budget, lead: LEAD_CHARS }],
      rebuilt: pickText(picked, budget, LEAD_CHARS) === excerpt };
  }
  const cap = Math.min(budget, UNANCHORED_CHARS);
  const whole = text.trim();
  return { anchored: 0, start: null, chars_in: text.length, before: text, tail: NO_TAIL, parts: [{ part: "text", text: whole, budget: cap, lead: LEAD_CHARS }],
    rebuilt: pickText(whole, cap, LEAD_CHARS) === excerpt };
}
function secCut(doc, excerpt, budget) {
  const filing = clip(doc.filing), exhibit = clip(doc.exhibit);
  const body = secBody(filing);
  const ex = cutTail(exhibit);
  let parts, joint = 0;
  if (ex.length >= MIN_BODY_CHARS) {
    const head = pickText(body, secBodyChars(budget), SEC_HEAD_LEAD);
    joint = 1 + SEC_LABEL.length; // the line break and label secExcerpt() puts before the exhibit
    parts = [{ part: "filing", text: body, budget: secBodyChars(budget), lead: SEC_HEAD_LEAD },
      { part: "exhibit", text: ex, budget: budget - head.length - SEC_LABEL.length - 1, lead: LEAD_CHARS }];
  } else parts = [{ part: "filing", text: body, budget, lead: LEAD_CHARS }];
  const doc_items = itemNumbers(body);
  return { anchored: null, start: null, chars_in: body.length + joint + ex.length, before: `${body}\n${exhibit}`, tail: tailCut(exhibit), parts,
    items: { doc: doc_items, out: doc_items.filter((n) => !itemIn(n, excerpt)) }, rebuilt: secExcerpt(filing, exhibit, budget) === excerpt };
}
function pdfCut(doc, excerpt, budget) {
  const pages = [];
  let left = MANIFEST_INPUT;
  for (const p of Array.isArray(doc.pages) ? doc.pages : []) {
    if (left <= 0) break;
    const s = units(p, left);
    pages.push(s);
    left -= s.length + 1;
  }
  const joined = pages.join("\n");
  return { anchored: null, start: null, chars_in: joined.length, before: joined, tail: NO_TAIL, pages: pages.length,
    parts: [{ part: "pages", text: joined, budget, lead: Math.min(PDF_LEAD, (pages[0]?.length || 0) + 1) }], rebuilt: pdfExcerpt(pages, budget) === excerpt };
}
function fedregCut(doc, excerpt, budget) {
  const head = clip(doc.head), supp = clip(doc.supplementary);
  const room = budget - head.length - 1;
  const parts = [{ part: "head", text: head, budget, lead: LEAD_CHARS, pick: false }];
  if (supp) parts.push({ part: "supplementary", text: supp, budget: Math.max(0, room), lead: Math.min(LEAD_CHARS, Math.max(0, room)), pick: room >= 300 });
  const joint = supp && room >= 300 ? 1 : 0; // the line fedregExcerpt() puts before the supplementary text it reads
  return { anchored: null, start: null, chars_in: head.length + joint + supp.length, before: `${head}\n${supp}`, tail: NO_TAIL, parts,
    rebuilt: doc.rec != null && fedregExcerpt(doc.rec, supp, budget) === excerpt };
}
function feedCut(doc, excerpt, title, budget) {
  const body = clip(doc.text);
  const text = dropFeedChrome(body.trim().replace(WP_FOOTER_RE, "").trim(), title).trim();
  const picked = cutTail(text);
  return { anchored: null, start: null, chars_in: text.length, before: text, tail: tailCut(text), parts: [{ part: "text", text: picked, budget, lead: LEAD_CHARS }],
    rebuilt: feedText(body, title, budget).excerpt === excerpt };
}

// The document's characters before any cap, as the document store counts them (doc-store.js docText).
function fullChars(doc) {
  const len = (s) => (typeof s === "string" ? s.length : 0);
  if (doc.kind === "sec") return len(doc.filing) + (len(doc.exhibit) ? 2 + len(doc.exhibit) : 0);
  if (doc.kind === "fedreg") return len(doc.head) + (len(doc.supplementary) ? 2 + len(doc.supplementary) : 0);
  if (doc.kind === "pdf") return (Array.isArray(doc.pages) ? doc.pages : []).reduce((n, p, k) => n + len(p) + (k ? 1 : 0), 0);
  return len(doc.text);
}

// detail_json within DETAIL_MAX characters: headings, then item lists, then parts give way.
export function detailJson(d) {
  let s = JSON.stringify(d);
  if (s.length <= DETAIL_MAX) return s;
  const steps = [(x) => ({ ...x, tail: { ...x.tail, headings: [] } }), (x) => ({ ...x, items: { doc: [], out: [] } }), (x) => ({ ...x, parts: [] })];
  let cur = { ...d, clipped: 1 };
  for (const step of steps) {
    cur = step(cur);
    s = JSON.stringify(cur);
    if (s.length <= DETAIL_MAX) return s;
  }
  return JSON.stringify({ v: d.v, kind: d.kind, clipped: 1 });
}

// The cut record of one excerpt. doc: the document excerpt.js noted ({ kind, ... }); excerpt: the stored
// excerpt; title: the item's title (page anchor, feed chrome); budget: the budget the read applied;
// full_chars: the stored document's full_chars when known. Returns the doc_cuts values (detail as
// detail_json). Throws on an unknown kind (the caller keeps the document alone).
export function cutManifest(doc, excerpt, { title = "", budget = EXCERPT_CHARS, full_chars = null } = {}) {
  const kind = doc?.kind;
  if (!CUT_KINDS.includes(kind)) throw new Error("unknown document kind");
  const ex = String(excerpt ?? "");
  const b = Number.isInteger(budget) && budget > 0 ? budget : EXCERPT_CHARS;
  const t = String(title ?? "");
  const r = kind === "page" ? pageCut(doc, ex, t, b) : kind === "sec" ? secCut(doc, ex, b) : kind === "pdf" ? pdfCut(doc, ex, b)
    : kind === "fedreg" ? fedregCut(doc, ex, b) : feedCut(doc, ex, t, b);
  const items = r.items ?? { doc: [], out: [] };
  const parts = r.parts.map((p) => ({ part: p.part, chars: String(p.text ?? "").length, ...sentenceCut(p.text, ex, p) }));
  const sum = (k) => parts.reduce((n, p) => n + p[k], 0);
  const figsDoc = countFigures(r.before);
  const figsOut = Math.max(0, figsDoc - countFigures(ex));
  const detail = { v: CUT_V, kind, start: r.start, full_chars: Number.isInteger(full_chars) ? full_chars : fullChars(doc),
    tail: { chars: r.tail.tailChars, sections: r.tail.sections, headings: r.tail.headings },
    items: { doc: items.doc.slice(0, ITEMS_MAX), out: items.out.slice(0, ITEMS_MAX) },
    ...(r.pages != null ? { pages: r.pages } : {}),
    parts: parts.map((p) => ({ part: p.part, chars: p.chars, sents: p.total, kept: p.kept, long: p.long })) };
  return {
    v: CUT_V, source_kind: kind, budget: b, chars_in: r.chars_in, chars_out: ex.length, anchored: r.anchored,
    tail_chars: r.tail.tailChars, tail_sections: r.tail.sections, sent_total: sum("total"), sent_kept: sum("kept"), sent_long: sum("long"),
    figs_doc: figsDoc, figs_out: figsOut, items_doc: items.doc.length, items_out: items.out.length,
    cut_any: figsOut > 0 || items.out.length > 0 ? 1 : 0, rebuilt: r.rebuilt ? 1 : 0, detail_json: detailJson(detail),
  };
}
