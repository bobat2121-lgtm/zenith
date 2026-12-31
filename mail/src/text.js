// Text out of HTML, and what a mailing list adds to a text. No helper of worker/src/ is used: the ones there come with the
// earnings and excerpt code. One pass, forward only: the HTML is a stranger's.
export const TEXT_MAX = 200_000; // characters of one part that are read
const LINKS_MAX = 300, LINK_CHARS = 2000;

// Four private characters carry what HTML knows and a text does not: LINK address TARGET label END, and CELL between the cells of
// a table. No mail can bring one of its own along (bare, entities).
const LINK = "\ue000", TARGET = "\ue001", END = "\ue002", CELL = "\ue003";
export const bare = (s) => s.replace(/[\ue000-\ue003]/g, "");

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  hellip: "…", bull: "•", middot: "·", deg: "°", euro: "€", pound: "£", cent: "¢", sect: "§", copy: "©", reg: "®", trade: "™", times: "×", frac12: "½", plusmn: "±", le: "≤", ge: "≥",
  laquo: "«", raquo: "»", ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "", shy: "", lrm: "", rlm: "" };
const WINDOWS = new TextDecoder("windows-1252");
const entities = (s) => bare(s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,7}));/gi, (all, dec, hex, name) => {
  if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? all;
  const n = dec ? Number(dec) : parseInt(hex, 16);
  if (n >= 128 && n < 160) return WINDOWS.decode(new Uint8Array([n])); // as browsers do
  try { return n ? String.fromCodePoint(n) : ""; } catch { return ""; }
}));

const GONE = new Set(["script", "style", "head", "title", "noscript", "template", "svg"]);
const SPACED = { p: "\n\n", table: "\n\n", ul: "\n\n", ol: "\n\n", pre: "\n\n", blockquote: "\n\n", h1: "\n\n", h2: "\n\n", h3: "\n\n", h4: "\n\n", h5: "\n\n", h6: "\n\n",
  br: "\n", div: "\n", li: "\n", tr: "\n", hr: "\n", section: "\n", article: "\n", td: CELL, th: CELL };

// The text, with each link before its label.
export function htmlText(html) {
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase()), unclosed = new Set(); // same length as html
  let out = "", at = 0, pre = false, links = 0;
  const say = (to) => { const t = html.slice(at, to); out += entities(pre ? t : t.replace(/\s+/g, " ")); at = to; };
  while (out.length < TEXT_MAX) {
    const lt = html.indexOf("<", at);
    if (lt === -1) { say(html.length); break; }
    if (!/[a-z/!?]/.test(lower.charAt(lt + 1))) { say(lt + 1); continue; } // "a < b"
    const comment = html.startsWith("<!--", lt), gt = html.indexOf(comment ? "-->" : ">", lt + 1);
    if (gt === -1) { say(comment ? lt : html.length); break; }
    say(lt);
    at = gt + (comment ? 3 : 1);
    if (comment) continue;
    const [, closing, name] = /^<(\/?)([a-z0-9]*)/.exec(lower.slice(lt, lt + 20)) ?? [];
    if (!closing && GONE.has(name) && !unclosed.has(name)) {
      const end = lower.indexOf(`</${name}`, at);
      if (end === -1) unclosed.add(name);
      else at = Math.max(at, lower.indexOf(">", end) + 1);
      continue;
    }
    if (name === "pre") pre = !closing;
    out += SPACED[name] ?? "";
    if (name === "a" && closing) out += END;
    else if (name === "a" && links < LINKS_MAX) {
      const m = /\shref\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html.slice(lt, Math.min(gt + 1, lt + 2 * LINK_CHARS)));
      const link = entities(m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim().replace(/\s+/g, "%20");
      if (/^https?:/i.test(link) && link.length <= LINK_CHARS) { out += LINK + link + TARGET; links++; }
    }
  }
  return out.slice(0, TEXT_MAX).replace(/\ue000[^\ue001]*$/, "");
}

// A text as the operator reads it, links included, and one without any link.
export const shown = (text) => text.replace(/\ue000([^\ue001]*)\ue001/g, "<$1> ").replace(/[\ue000-\ue003]/g, " ");
const ANY_LINK = /\ue000[^\ue001]*\ue001|<?\b(?:https?:\/\/|mailto:|www\.)[^\s<>"'\ue000-\ue003]{1,2000}>?/gi;
export const linkless = (text, by = " ") => text.replace(ANY_LINK, by).replaceAll(CELL, by).replace(/[\ue000-\ue003]/g, " ");

const address = (found) => found.replace(/^[\ue000<]|[\ue001>]$/g, "").replace(/[.,;:!?)\]}]{1,20}$/, "").replace(/^www\./i, "https://$&");
// What a mail filter (Proofpoint) made of a link, back to the link.
const unwrap = (text) => text.replace(/https:\/\/urldefense\.(?:com|proofpoint\.com)\/v3\/__([^\s<>"'*\ue000-\ue003]{1,2000}?)__;[^\s<>"'\ue000-\ue003]{0,2000}/gi, "$1");

// The parts of an address that are words of their own: the steps of its path, the names and values of its query.
const steps = (link) => {
  let s = link.replace(/^[a-z]+:\/\/[^/?#]*/i, "");
  try { s = decodeURIComponent(s); } catch { /* as written */ }
  return s.toLowerCase().split(/[/?&=#;]/).map((w) => w.replace(/\.[a-z]{2,5}$/, ""));
};
const CONFIRMS = /^(?:(?:confirm|verify|activate|validate)(?:[-_]?(?:e?-?mail|address|account|subscription|sign[-_]?up|registration|opt-?in|list|user))?|opt[-_]?in)$/, ANSWERS = /[?&](?:ok|token)=/i;
const LEAVES = /unsubscr|^(?:unsub|sign[-_]?off|opt[-_]?out|subed\d*|(?:(?:e?-?mail|manage|update|list|user|account|my)[-_]?)?(?:(?:re-?)?subscri(?:be|bers?|ptions?)|preferences))$/;
// A link that changes a subscription. Whoever opens it acts for the subscriber, so it never leaves this Worker.
export const actsForReader = (link) => steps(link).some((w) => LEAVES.test(w) || CONFIRMS.test(w)) || ANSWERS.test(link) || /\/mailman\/options\//i.test(link);

const THESE = "(?:these|this|our|such|further|future|any more|e-?mails?|messages?|mailings?)";
const LISTED = "(?:(?:this|our)(?: [\\w-]+)? list|(?:(?:the|your|our|this) )?(?:[\\w-]+ ){0,2}(?:mailing|e-?mail|distribution) list)";
const MAILS = "(?:e-?mails?|messages?|mailings?|newsletters?|alerts?|notices?|notifications?|updates?)";
const HERE = "(?: on)? (?:here|below|(?:this|the)(?: following)? link(?: below)?)\\b", TO = "(?: an?)?(?: blank| empty)?(?: e-?mail| message)? to [^\\s@]{1,100}@[^\\s@]{1,200}";
// A line about leaving the list is its own only in the form of one: "To unsubscribe, click", "Unsubscribe here", "Unsubscribe" with a
// link behind it. Customers who want to unsubscribe from a tariff are news, and so is why somebody receives a mail. In doubt it stays.
const LINKED = "\x01"; // a link, in the text that LIST_LINE reads: storyText takes such characters out of the mail first
// What only a list's own sentence goes on with: "to be removed from this list" can be a rule for a market. ON: up to there.
const VERB = ",? (?:please |just |simply )?(?:click|visit|go to|follow|reply|send|use|open|see|e-?mail|write)\\b";
const ACT = `(?:${VERB}(?:${HERE}|${TO}|(?=\\W{0,5}(?:${LINKED}|$)))|(?=${VERB})|\\W*(?:here\\W*)?$)`;
const ON = `(?:(?: [\\w-]+){0,4}?(?:${ACT}|\\W{0,5}${LINKED}))?`;
const LEAVE = "(?:unsubscribe|(?:manage|update|change) (?:(?:your|e-?mail|mailing|list|subscription) )+(?:preferences|subscriptions?))";
const LIST_LINE = new RegExp(`(?:${[`^\\W*(?:to |if you (?:wish|want|would like) to |you (?:can|may)(?: also)? )?${LEAVE}(?: from(?: [\\w-]+){1,6}?)?(?: at any time)?(?:${ACT}|\\W{0,5}${LINKED}| here\\b| (?:or|and) (?:to )?(?:unsubscribe|manage|update|change)\\b| by (?:click|repl|visit|follow|send|e-?mail)[a-z]*\\b)`,
  `\\b${LEAVE}(?: here| now)?\\W{0,5}${LINKED}`, `\\bclick\\b[^.!?|]{0,30}\\bto ${LEAVE}\\b`, "\\bunsubscribe here\\b",
  "\\bview (?:this|the) (?:e-?mail|message|mail) (?:in|with) (?:your|a) (?:web )?browser\\b",
  `\\bif you no longer (?:wish|want) to receive ${THESE}\\b${ON}`, `^\\W*to stop receiving ${THESE}\\b${ON}`,
  `^\\W*to opt[- ]?out(?: (?:of|from) (?:receiving )?(?:${THESE}(?: [\\w-]+){0,2}? ${MAILS}\\b|${LISTED}|${THESE}(?: [\\w-]+){0,3}?(?=[^${LINKED}]{0,40}(?:${LINKED}|:$))))?${ACT}`, `^\\W*to (?:be (?:removed|taken off|deleted) from|leave) ${LISTED}${ACT}`,
  `\\bif you (?:do(?: not|n['’]t) (?:wish|want)|(?:would )?prefer not) to (?:receive|get) (?:(?:these|this)(?=,)|(?:(?:any|these|this|our|such|further|future|more) ){1,3}(?:[\\w-]+ ){0,2}${MAILS}\\b)${ON}`].join("|")})
  (?: from (?:${LISTED}|(?:(?:any|all|these|this|our|such|further|future) ){1,3}(?:[\\w-]+ ){0,2}${MAILS}))?(?:(?<!${LINKED})${HERE})?(?:\\W{0,5}${LINKED})?(?:(?<=${LINKED})(?:click here|here|(?:this|the) link)\\b)?`.replace(/\n +/g, ""), "i");
// What a link is called that acts for the reader.
const LEAVE_LABEL = /^\W*(?:opt[- ]?out|(?:e-?mail |subscription |my |your )*(?:preferences|subscriptions?|subscription settings))\W*$/i;
const CONFIRM_LABEL = /^\W*(?:yes\W{1,3})?(?:(?:click here to|please) )?(?:(?:confirm|activate|verify|validate)(?: (?:my|your|the|this))?(?: (?:subscription|registration|e-?mail(?: address)?|address|account|sign-?up|membership|request))?|subscribe(?: me)?(?: to (?:this|the) (?:mailing )?list)?)\W*$/i;
const LABELLED = /\ue000([^\ue001]*)\ue001([^\ue000-\ue003]*)\ue002/g;

// A line that is nothing but a link, whatever stands on it: "click here". A headline is a story's.
const ONLY_LINK = /^\W*(?:(?:please )?click(?: here| this link| the link| below)?|here|(?:this|the) (?:link|page)|link)?\W*$/i;
const RULE_LINE = /^[-_=#*~ ]{3,}$/;
const quoted = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Every way in which an address may stand in a text or a link.
const hider = (mail) => { const [name, host] = mail.split("@"); return host ? new RegExp(`<?${quoted(name)}\\s?(?:@|=|%40|%3d|[([]at[)\\]])\\s?${quoted(host)}>?`, "gi") : null; };
export const without = (s, mail) => { const re = hider(mail); return re ? s.replace(re, " ") : s; };

// A sentence without the list's words and without any link, or null when it has no such words. What stands before and behind them
// stays: a short alert can share its line with them.
function strip(sentence) {
  const kept = [];
  let rest = linkless(sentence, LINKED), found = LIST_LINE.exec(rest);
  if (!found) return null;
  for (; found; found = LIST_LINE.exec(rest)) {
    kept.push(rest.slice(0, found.index).replaceAll(LINKED, " ").trimEnd().replace(/[ ([\u2013\u2014-]{1,9}$/, ""));
    rest = rest.slice(found.index + found[0].length).replace(/^[ )\].,:;|]{1,9}/, "");
  }
  return [...kept, rest.replaceAll(LINKED, " ")].filter((s) => /[\p{L}\p{N}]/u.test(s)).join(" ");
}

// { text, links }: the text for the pool and the links in it that may be opened. Even spacing, paragraphs kept, and without what
// a mailing list adds: its words and their link, never the rest of a line. Only links
// to the websites named in hosts stay: a list may lead every link through a counter, and there an unsubscribe link looks like
// any other. hide: the address the mail came to, which is nobody else's business.
export function storyText(text, { hosts = [], hide = "" } = {}) {
  const links = [], even = unwrap(text).replace(LABELLED, (all, link, label) => {
    const own = label.length >= 80 ? null : LEAVE_LABEL.test(label) || CONFIRM_LABEL.test(label) ? "" : strip(label);
    return own === null ? LINK + link + TARGET + label : ` ${own} `;
  })
    .replaceAll(END, "").replace(/[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g, "").replace(/[^\S\n]+/g, " ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, " ").replace(/ ?\n ?/g, "\n");
  const own = (u) => {
    try {
      const url = new URL(u);
      return /^https?:$/.test(url.protocol) && hosts.includes(url.hostname) && !url.port && !url.username && !url.password && !actsForReader(url.href) && without(u, hide) === u ? url : null;
    } catch { return null; }
  };
  const keepOwn = (s) => s.replace(ANY_LINK, (found) => {
    const u = address(found);
    if (/^mailto:/i.test(u)) return actsForReader(u.replace(/^mailto:/i, "/")) || /unsubscribe|signoff|confirm/i.test(u) ? "" : found;
    const url = own(u);
    if (url?.protocol === "https:") links.push(url.href);
    return url && !found.startsWith(LINK) ? found : "";
  });
  const tidy = (line) => without(line, hide).replace(/<?\b[\w.+-]{0,64}(?:unsubscribe|signoff|confirm)[\w.+-]{0,64}@[\w.-]{1,200}>?/gi, "").replace(/ {2,}/g, " ").trim();
  const joined = (lines) => {
    while (lines.length && (!lines.at(-1) || RULE_LINE.test(lines.at(-1)))) lines.pop();
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  };
  let owed = false; // the list's sentence announced a link that has not come yet: it stands on the next line
  const story = joined(even.split("\n").map((line) => {
    if (!line) return "";
    const words = linkless(line);
    if (owed && words.length < line.length && words.trim().length < 40 && ONLY_LINK.test(words.trim())) { owed = false; return ""; }
    return tidy(line.split(/(?<=[.!?|]) |\ue003/).map((s) => {
      const left = strip(s);
      if (left === null) { if (s.trim()) owed = false; return keepOwn(s); }
      owed = !linkless(s, LINKED).includes(LINKED);
      return left;
    }).join(" "));
  }));
  // Nothing left: then the words were no list's, or there was no story.
  return { text: story || joined(linkless(even).split("\n").map(tidy)), links };
}
