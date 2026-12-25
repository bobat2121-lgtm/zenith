// The text the lines pass (card-lines.js) reads for a card: a stored document (doc_texts) or, when none is stored, the
// item's excerpt, without site menus and legal pages, at most TEXT_MAX characters. Pure. The rules for where a release,
// a filing or a deck begins and ends are the reader's own (excerpt.js, cut-manifest.js); nothing is picked out of the
// middle, so what is left reads in the document's order.
import { cutTail, dropFeedChrome, pdfExcerpt, secBody, secBodyChars, HARD_TAIL_RE, WP_FOOTER_RE, MIN_BODY_CHARS } from "./excerpt.js";
import { anchorStart } from "./cut-manifest.js";

export const TEXT_MAX = 8_000;
const MENU_RUN = 6;       // this many menu lines in a row may be a menu
const FRONT_LEGAL = 2_000; // a legal mark this near the top of a long text may be a page in front of the news, not its tail

// News may speak of an offer, a duty, risks or a safe harbor too, so most phrases count only beside the words a legal
// page has with them: [phrase, those words, or the end of a wrapped line (null: none needed)].
const DOC = "(?:press\\s+|news\\s+|current\\s+|quarterly\\s+|annual\\s+|investor\\s+)*(?:release|report|communication|announcement|presentation|document|deck|notice|filing|material|statement|website|page)s?";
const LEGAL = [
  [/forward[- ]looking\s+(?:statements?|information)|\bsafe\s+harbou?r\b.{0,80}\bSection\s+(?:27A|21E)\b|Private\s+Securities\s+Litigation\s+Reform\s+Act|\ball\s+rights\s+reserved\b/i, null],
  [/undertakes?\s+no\s+(?:obligation|duty)/i, /\b(?:updat|revis|publicly|correct|supplement|reflect)/i],
  [/(?:does|do|shall)\s+not\s+constitute\s+an\s+offer|not\s+an\s+offer\s+to\s+(?:sell|buy)/i, new RegExp("\\b(?:this|these)\\s+" + DOC + "\\b|\\bthis\\s+(?:is|does|shall)\\b|\\b(?:solicitation|securities|prospectus|jurisdiction)", "i")],
  [/no\s+representations?\s+or\s+warrant(?:y|ies)/i, /\b(?:accura|complete|express|implied|information)|\bwarrant(?:y|ies)$/i],
];
const RISK = [
  [/\bactual\s+(?:[a-z]+\s+){0,3}results\b.{0,80}\bdiffer|\bdiffer\s+materially\b/i, /\b(?:may|might|could|can|would|will|to),?\s+(?:[a-z]+,?\s+){0,3}differ\b|\bcaus(?:e|es|ing)\b/i],
  [/\brisks?\s+and\s+uncertaint/i, /\bstatements?\b|\bresults\b|\bknown\s+and\s+unknown\b|\bsubject\s+to\b|\b(?:these|such|other|certain|various|additional|following)\s+(?:[a-z]+\s+)?risks?\b|\bfilings?\b/i],
  [/\b(?:words|terms|expressions)\s+such\s+as\b/i, /\bsuch\s+as\W{0,3}(?:expect|anticipat|believ|intend|estimat|plan|project|should|aim|seek|target|would|continue|potential|forecast|could|might|may\b(?!\s+\d)|will\b|can\b)|\bsuch\s+as$/i],
  [/\bspeaks?\s+only\s+as\s+of\b/i, null],
];
const has = (list, s) => list.some(([phrase, beside]) => phrase.test(s) && (!beside || beside.test(s)));
// "See “Risk Factors” in our annual report", "other risks are described under Risk Factors".
const SEE_RISKS_RE = /\b(?:[Ss]ee|[Rr]efer\s+to)\b.{0,60}\bR(?:isk\s+F|ISK\s+F)(?:actors|ACTORS)\b|\b(?:risks|uncertainties|factors)\b.{0,80}\b(?:described|discussed|set\s+forth|detailed|identified|listed|included|contained)\b.{0,120}\bR(?:isk\s+F|ISK\s+F)(?:actors|ACTORS)\b/;
const isLegal = (s) => has(LEGAL, s) || SEE_RISKS_RE.test(s);
const isRisk = (s) => has(RISK, s);
// A headline about a safe harbor rule is no legal heading (excerpt.js HARD_TAIL_RE): its space is another mark while the
// text is cleaned. Same length, so the parts of a filing stay where they are.
const HARBOR_NEWS_RE = /^([ \t]*Safe)[ \t\u00a0](?=Harbor\b(?!\s*[:.]?[ \t]*$|\s+(?:Statements?|Notice|Provisions?|Disclosures?|Language|Disclaimers?|(?:and|for)\s+(?:Forward|Cautionary)|Under|Regarding|Concerning)\b))/gm;
const HARBOR_MARK = "\u0002";
const AMOUNT_RE = /[$€£¥]\s?\d|\d\s?(?:%|percent\b)/;
const LEGAL_HEAD_RE = /^risk\s+factors\s*:?$|^(?:(?:legal\s+)?disclaimers?|important\s+(?:notice|information)|(?:use\s+of\s+)?non-gaap\s+(?:financial\s+)?(?:measures?|information))\b.{0,40}$/i;
// A line of a site's menu: a few words, no figure, no end of a sentence.
const menuLine = (l) => l.length <= 40 && !/\d/.test(l) && !/[.!?:;]$/.test(l);
const MENU_WORD_RE = /^(?:home|about(?: us)?|contact(?: us)?|careers?|search|log ?in|log ?out|sign ?(?:in|up|out)|register|menu|products?|services|solutions|industries|news(?:room)?|press(?: releases)?|media|blog|events|resources|support|help|company|investors?(?: relations)?|privacy(?: policy)?|terms(?: of (?:use|service))?|cookies?(?: (?:policy|settings))?|sitemap|accessibility|subscribe|newsletter|share|print|email|facebook|twitter|linkedin|instagram|youtube|english|next|previous|back|skip to (?:main )?content)$/i;
const proseLine = (l) => l.length >= 80 && /[.!?]["”')]?(?:\s|$)/.test(l);

// A menu stands before or after the article, or names a site's pages. A list inside the article (investors, partners,
// sites) or after a line that opens one with a colon is news.
function dropMenus(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines.findIndex(proseLine), last = lines.findLastIndex(proseLine);
  const out = [];
  for (let i = 0; i < lines.length;) {
    let end = i;
    while (end < lines.length && menuLine(lines[end])) end++;
    if (end === i) { out.push(lines[i++]); continue; }
    const run = lines.slice(i, end);
    const inside = (first >= 0 && i > first && end <= last) || (i > 0 && lines[i - 1].endsWith(":"));
    if (run.length < MENU_RUN || (inside && run.filter((l) => MENU_WORD_RE.test(l)).length < 2)) out.push(...run);
    i = end;
  }
  return out.join("\n");
}

// Sentence by sentence, since a stored line may be a whole paragraph or the whole body. A sentence with an amount stays
// unless it is about forward-looking statements.
function newsSentences(line) {
  const l = line.trim();
  if (HARD_TAIL_RE.test(l) || LEGAL_HEAD_RE.test(l)) return "";
  if (!isLegal(l) && !isRisk(l)) return l;
  return l.split(/(?<=[.!?]["”')]?)\s+(?=["“(]?\p{Lu})/u).filter((s) => !isRisk(s) && (!isLegal(s) || (AMOUNT_RE.test(s) && !/forward[- ]looking/i.test(s)))).join(" ");
}
const withoutLegal = (text) => text.split("\n").map(newsSentences).filter(Boolean).join("\n");

// { text, short }: short says that a long rest was taken for a legal page, so the text may lack something.
function dropLegal(text) {
  const cut = cutTail(text);
  if (cut.length >= FRONT_LEGAL || text.length <= 4 * cut.length) return { text: withoutLegal(cut), short: false };
  // The legal mark is near the top. News behind it has amounts; risk wording has none.
  const rest = withoutLegal(text.slice(cut.length));
  return (rest.match(new RegExp(AMOUNT_RE, "g")) || []).length > 1 ? { text: withoutLegal(text), short: false } : { text: withoutLegal(cut), short: rest.length > FRONT_LEGAL };
}

const tidy = (text) => { const t = dropLegal(dropMenus(text)); return { text: t.text.trim(), short: t.short }; };
const proseChars = (text) => tidy(text).text.split("\n").filter(proseLine).reduce((n, l) => n + l.length, 0);
// How many key words of the title a text has.
const titleWords = (title) => [...new Set((String(title).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).map((w) => w.replace(/(?:ing|ed|es|s)$/, "").slice(0, 7)))];
const sharedWords = (text, words) => { const low = text.toLowerCase(); return words.filter((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}`, "u").test(low)).length; };
// The head of a list of other stories.
const LIST_HEAD_RE = /\b(?:most (?:read|popular|viewed)|more (?:news|stories|from|on this)|related (?:news|stories|articles|posts|content|reading)|you (?:may|might) also like|recommended(?: for you| stories)?|latest (?:news|stories|headlines)|top stories|trending(?: now)?|read (?:next|more|also)|up next|popular (?:now|stories|posts))\b|^related:?$/im;
// From the title on. A title that comes back only in the footer, among other stories, starts nothing: then the article
// stands before it and has the title's words, or a list head comes between. In doubt nothing is dropped.
function fromTitle(text, title) {
  const at = anchorStart(text, title);
  if (at <= 0) return text;
  const words = titleWords(title), before = text.slice(0, at), after = text.slice(at + String(title).length), list = LIST_HEAD_RE.exec(before);
  const lead = list ? before.slice(0, list.index) : before, mine = sharedWords(lead, words), theirs = sharedWords(after, words);
  const article = list && proseChars(lead) > 0 ? mine > 0 || theirs === 0
    : theirs > mine && mine < 2 ? false : theirs < mine || proseChars(lead) > proseChars(after);
  return article ? text : text.slice(at);
}
const parts = (json) => { try { return JSON.parse(json) || {}; } catch { return {}; } };
const range = (body, r) => (Array.isArray(r) ? body.slice(r[0], r[1]) : "");

// The first max characters, ended at a line or a sentence.
function head(text, max) {
  if (text.length <= max) return { text, cut: false };
  const s = text.slice(0, max);
  const end = Math.max(s.lastIndexOf("\n"), s.lastIndexOf(". ") + 1);
  return { text: s.slice(0, end > max * 0.7 ? end : max).trim(), cut: true };
}

// doc: { source_kind, parts_json, body, truncated } -> { text, cut } or null when nothing readable is left.
export function documentText(doc, title) {
  const body = String(doc?.body ?? "").replace(/\r\n?/g, "\n").replace(HARBOR_NEWS_RE, `$1${HARBOR_MARK}`);
  let text, short = false;
  const clean = (s) => { const t = tidy(s); short ||= t.short; return t.text; };
  if (doc?.source_kind === "pdf") text = pdfExcerpt(body.split("\f"), Number.MAX_SAFE_INTEGER);
  else if (doc?.source_kind === "sec") {
    const p = parts(doc.parts_json);
    const filing = clean(secBody(p.filing ? range(body, p.filing) : body));
    const exhibit = clean(range(body, p.exhibit));
    text = exhibit.length >= MIN_BODY_CHARS ? `${head(filing, secBodyChars(TEXT_MAX)).text}\n${exhibit}` : filing;
  } else if (doc?.source_kind === "feed") text = clean(dropFeedChrome(body.replace(WP_FOOTER_RE, ""), title));
  else if (doc?.source_kind === "page") text = clean(fromTitle(body, title));
  else text = body;
  text = text.replaceAll(HARBOR_MARK, " ").trim();
  if (text.length < MIN_BODY_CHARS) return null;
  const h = head(text, TEXT_MAX);
  return { text: h.text, cut: h.cut || short || Number(doc.truncated) === 1 || /(?:…|\.\.\.|\bread more)\W*$/i.test(h.text) };
}

// An excerpt is a cut of its page, so its text always counts as cut.
export function excerptText(excerpt) {
  const text = String(excerpt ?? "").trim();
  return text.length < MIN_BODY_CHARS ? null : { text: head(text, TEXT_MAX).text, cut: true };
}
