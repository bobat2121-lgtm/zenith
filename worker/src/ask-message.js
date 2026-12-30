// One message of the Add news tab (ask-send.js askForm): which articles and websites it holds, whom its grade is for, and its reason.
// Pure. readMessage(message) -> { text (as it was typed), links, reason, named, one }. links: the articles and websites in the order they
// stand, each { link, site, graded }, and each a request of its own.
//   an article  every address of a page that starts with http or www, and one without them when it stands on a line of its own or no surer
//               one stands there. An address that stands there twice is one article. Two things look like an address and are none: two names with a stroke
//               ("Example.com/Testco"), and two sentences without the space between them ("robots.And/or").
//   a website   ("https://example.com", "www.example.com/", "example.com" alone on its line) counts on a line of its own, or when the
//               message holds no article; else it stays in the reason. So does a line that only looks like one beside an article ("TST.TO").
//   graded      whether the message's grade is meant for it. A single article: always. Of several: those on lines of their own; without
//               any, the ones in a row that open the message; without those, all when all stand in one row. One inside a sentence may stand there only to compare with ("better than
//               ..."), so it gets no grade, and its page asks for one.
//   the reason  what is left without the links; no word of it is ever a headline or a text of an article. When an article stood inside a
//               sentence, the site's name stands in for each link that had words beside it, so that the sentence still says what it said.
// one: { link, reason } when the grade is meant for exactly one article of several: that article alone, with the others left in the
// reason. A text or a PDF sent beside the message is its. Else null.
// named: the website in the words of a message that holds no address at all ("follow example.com"), else null.
import { ASK_MAX } from "./ask-mode.js";
import { cleanUrl, headlineOk, siteOf } from "./ask.js";
import { bareLink, isSite, squash } from "./ask-paste.js";

export const LINKS_MAX = 5;
const HOST = String.raw`(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+`;
const IN_WORDS = new RegExp(String.raw`https?:\/\/[^\s<>"“”]+|(?<=^|[\s(])${HOST}[a-z]{2,24}\/[^\s<>"“”]+|(?<=^|[\s(])www\.${HOST}[a-z]{2,24}\b\/?`, "gi");
const SITE_LINE = new RegExp(String.raw`^${HOST}[a-z]{2,24}\/?$`, "i");
const ENDS = "com|org|net|gov|edu|mil|int|info|io|ai|eu|uk|ca|de|fr|jp|au";
const SITE_NAMED = new RegExp(String.raw`(?<=^|[\s(])${HOST}(?:${ENDS})(?=$|[\s.,;:!?)])`, "i");
const SITE_SURE = new RegExp(String.raw`^www\.|\.(?:${ENDS}|co|us|biz|news|tech|tv|app|dev|nl|be|ch|at|se|no|dk|fi|es|it|pl|ie|nz|kr|in|il|sg|cn|hk|tw|br|mx|ae)\/?$`, "i");
const NO_SITE = /^[A-Z\d-]{1,8}\.[A-Z]{1,2}$|\.(?:pdf|docx?|xlsx?|pptx?|txt|html?|png|jpe?g)$/; // a listing's ticker, a file's name
// What may stand between links in a row; and beside one on a line of its own, where it may also stand in brackets or after an arrow.
const FILLER = /^(?:[\s,;&+•*·–—|\/-]|and\b|or\b|\d{1,2}[.)])*$/i;
const LINE = /^(?:[\s,;&+•*·–—|\/<>()[\]"“”'‘’«»→►▪-]|and\b|or\b|\d{1,2}[.)])*$/i;

const isSure = (typed) => !/^[^/]*\/[a-z]*$/i.test(typed); // a path of one word may be two sentences that run together ("vs.it/that")
const isTyped = (s) => /^(?:https?:|www\.)/i.test(s);
const isName = (s) => {
  const [host, path] = [s.slice(0, s.indexOf("/")), s.slice(s.indexOf("/") + 1)], end = host.slice(host.lastIndexOf(".") + 1);
  return !/^www\./i.test(host) && (/^(?:[A-Z][A-Za-z]*)?$/.test(path) || (/[a-z]/.test(end) && /[A-Z]/.test(end)) || (end === "and" && path === "or"));
};
const place = (at, typed) => {
  const link = /^https?:/i.test(typed) ? typed : `https://${typed}`;
  let site = true;
  try { site = isSite(link); } catch { /* no address after all: readLink refuses it */ }
  return { at, end: at + typed.length, typed, link, site };
};
// Every address in the text: { at, end, typed, link, site }.
function addressesIn(text) {
  const all = [...text.matchAll(IN_WORDS)].map((m) => ({ at: m.index, typed: bareLink(m[0]) })).filter(({ typed }) => isTyped(typed) || !isName(typed)).map((x) => place(x.at, x.typed));
  let at = 0;
  for (const row of text.split("\n")) {
    const typed = row.replace(/^\s*(?:[•*·–—-]\s+)?/, "").trimEnd(), from = at + row.trimEnd().length - typed.length;
    if (SITE_LINE.test(typed) && !NO_SITE.test(typed) && !all.some((x) => x.at < from + typed.length && from < x.end)) all.push(place(from, typed));
    at += row.length + 1;
  }
  return all.sort((a, b) => a.at - b.at);
}
// Of these addresses, those with nothing but links beside them on their line.
function onOwnLine(text, list) {
  return new Set(list.filter((x) => {
    const from = text.lastIndexOf("\n", x.at - 1) + 1, to = text.indexOf("\n", x.end), end = to < 0 ? text.length : to;
    let left = "", last = from;
    for (const y of list) if (y.at >= from && y.end <= end) { left += text.slice(last, y.at); last = y.end; }
    return LINE.test(left + text.slice(last, end));
  }));
}
// Of these articles, those the grade is meant for.
function gradedOf(text, articles, own) {
  const out = new Set(articles.filter((x) => own.has(x)));
  if (out.size) return out;
  let end = 0;
  for (const x of articles) {
    if (!FILLER.test(text.slice(end, x.at))) break;
    out.add(x);
    end = x.end;
  }
  const inRow = (x, i) => { const between = i ? text.slice(articles[i - 1].end, x.at) : ""; return FILLER.test(between) && !between.includes("\n"); };
  return out.size || !articles.every(inRow) ? out : new Set(articles);
}
// The site of a link as the reason names it; with the last part of the address when another link is from the same site.
const hostOf = (x) => { try { return siteOf(x.link); } catch { return x.typed; } };
function nameOf(x, all) {
  const host = hostOf(x), last = x.link.replace(/[?#].*$/, "").split("/").filter(Boolean).pop();
  return !x.site && all.some((y) => cleanUrl(y.link) !== cleanUrl(x.link) && hostOf(y) === host) ? `${host} (${last.slice(0, 40)})` : host;
}

export function readMessage(message) {
  const text = String(message ?? "").replace(/\r\n?/g, "\n").trim(), found = addressesIn(text), pages = found.filter((x) => !x.site);
  const all = found.filter((x) => !x.site || !pages.length || isTyped(x.typed) || SITE_SURE.test(x.typed));
  const its = pages.find(({ typed }) => isTyped(typed) || isSure(typed)) ?? pages[0], rows = onOwnLine(text, all);
  const articles = pages.filter((x) => x === its || isTyped(x.typed) || (rows.has(x) && (isSure(x.typed) || onOwnLine(text, [x]).has(x))));
  const mine = all.filter((x) => x.site || articles.includes(x)), own = onOwnLine(text, mine);
  const taken = mine.filter((x) => !x.site || own.has(x) || !articles.length), graded = gradedOf(text, articles, own);
  const links = new Map();
  for (const x of taken) {
    const key = cleanUrl(x.link), had = links.get(key);
    links.set(key, { link: had?.link ?? x.link, site: x.site, graded: Boolean(had?.graded) || graded.has(x) });
  }
  const list = [...links.values()], stories = list.filter((x) => !x.site);
  if (stories.length === 1) stories[0].graded = true;
  else if (list.length === 1) list[0].graded = true;
  const without = (named) => {
    const left = taken.reduceRight((s, x) => (named && !own.has(x) ? `${s.slice(0, x.at)}${nameOf(x, taken)}${s.slice(x.end)}` : takeOut(s, x.at, x.typed.length)), text);
    return taken.length < 2 ? left : left.split("\n").filter((l) => !LINE.test(l)).join("\n");
  };
  const meant = stories.filter((x) => x.graded), only = list.length > 1 && meant.length === 1 ? meant[0] : null;
  const one = only && { link: only, reason: taken.filter((x) => cleanUrl(x.link) === cleanUrl(only.link)).reduceRight((s, x) => takeOut(s, x.at, x.typed.length), text) };
  // Names that would make the reason too long are left out: a message is never refused for them.
  const said = stories.every((x) => x.graded) ? null : without(true), site = all.length ? null : SITE_NAMED.exec(text);
  return { text, links: list, reason: said !== null && said.length <= ASK_MAX.why ? said : without(false), named: site ? `https://${site[0]}` : null, one };
}
// A text without the part at that place, and without what only stood there for it: a space, a pair of brackets, the punctuation of an
// empty half of a line, an empty line.
function takeOut(text, at, length) {
  let a = text.slice(0, at), b = text.slice(at + length);
  if (/[([<"“'‘]$/.test(a) && /^[)\]>"”'’]/.test(b)) { a = a.slice(0, -1); b = b.slice(1); }
  a = a.replace(/[^\S\n]+$/, ""); b = b.replace(/^[^\S\n]+/, "");
  if (!a || a.endsWith("\n")) b = b.replace(/^[.,;:!?|–—-]+(?=\s|$)[^\S\n]*/, "");
  if (!b || b.startsWith("\n")) a = a.replace(/[^\S\n]*[,|:–—-]+$/, "");
  const first = !a || a.endsWith("\n"), last = !b || b.startsWith("\n");
  if (first && last) return [a.trim(), b.trim()].filter(Boolean).join("\n");
  return `${a}${first || last || /^[.,;:!?)]/.test(b) ? "" : " "}${b}`.trim();
}

// The headline that an address holds in its last part, for a page that refused to be read: four words or more, else "". A code at its
// end ("...-1a2b3c4d") is no word of it.
export function addressTitle(link) {
  let last = "";
  try { last = decodeURIComponent(new URL(link).pathname.split("/").filter(Boolean).pop() ?? ""); } catch { return ""; }
  const t = squash(last.replace(/\.(?:pdf|html?|aspx?|php)$/i, "").replace(/[-_+]+/g, " ")).replace(/(?: (?=[a-z]*\d)[a-z\d]{5,})+$/i, "").slice(0, ASK_MAX.title);
  return t.length >= 20 && t.split(" ").filter((w) => /^\p{L}[\p{L}.’']*$/u.test(w)).length >= 4 && headlineOk(t) ? t : "";
}
