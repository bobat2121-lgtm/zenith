// Whether a mail to a company's address is that company's own release. Its sender has been proved before (sender.js), which says no more
// than who sent it: a vendor sends for many companies, and anybody can type this address into another company's form. So the
// exact sender or list has to fit where the rule names one, and the subject has to begin with the company's full name. The text is never
// a proof, because other companies' releases name this one. In doubt a mail is kept, with a reason of its own.
import { linkless } from "./text.js";

const plain = (s) => s.replace(/[®™℠]/g, "").normalize("NFKC").replace(/[‘’]/g, "'").replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
// What makes the name another one: "Alphabet", "Alpha-Omega" and "Alpha.com" are not Alpha. "Alpha's" is.
const GOES_ON = /^(?:[-.&+@/_]?[\p{L}\p{N}\p{M}]|'(?!s(?![\p{L}\p{N}]))[\p{L}\p{N}])/u;
export function beginsWith(text, name) {
  const s = plain(text), n = plain(name);
  return s.startsWith(n) && !GOES_ON.test(s.slice(n.length));
}

// The subject without the words that the sender puts before each one.
export function withoutPrefix(subject, prefix) {
  if (!prefix) return subject;
  const words = prefix.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return subject.replace(new RegExp(`^\\s*${words}\\s*(?=\\S)`, "i"), "");
}

// A mail with the news of several. Several releases in one text: a wire's mark at the start of each, with another beginning behind it (one
// release can stand there twice, as HTML and as plain text).
const MANY = /\bdigest\b|\b(?:daily|weekly|monthly) (?:e-?mail |news )?(?:alerts?|news|summary|headlines|e-?mail)\b|\b\d+ new (?:alerts|items|stories|headlines|(?:press |news )?releases|updates)\b/i;
const WIRE = /(?:\((?:business wire|globe newswire|accesswire|access newswire|newsfile corp\.?)\)|\/(?:prnewswire|cnw|accesswire)\/)\s*[-\u2013\u2014]/gi;
function severalIn({ subject, type, text }) {
  if (MANY.test(subject) || /^multipart\/digest\b/i.test(type)) return true;
  const flat = linkless(text);
  return new Set([...flat.matchAll(WIRE)].map((m) => plain(flat.slice(m.index + m[0].length, m.index + m[0].length + 300)).replace(/[^\p{L}\p{N}]/gu, "").slice(0, 40))).size > 1;
}

// null, or why it is kept. from: the address in From. listId: the field as it is read, in small letters.
export function companyProblem({ subject, from, listId, type, text }, rule) {
  if (rule.sender && from !== rule.sender) return "company_sender";
  if (rule.list_id && (/<([^<>]*)>\s*$/.exec(listId)?.[1] ?? listId).trim() !== rule.list_id) return "company_list";
  if (!rule.unnamed && !rule.names.some((n) => beginsWith(withoutPrefix(subject, rule.prefix), n))) return "company_name";
  return severalIn({ subject, type, text }) ? "digest" : null;
}

// Whether a mail asks to confirm a sign-up, in the words of the vendors of company alerts. Wider than asksToConfirm (story.js), because what
// is held here is reported. In the text only of a short mail: a release may tell its readers to confirm something.
const ACT = "(?:confirm|verify|validate|activate)", WHAT = "(?:subscriptions?|sign-?up|registration|e-?mails?(?: address| alerts?)?|address|account|alerts?|opt-?in)", NOUN = "(?:confirmation|verification|validation|activation)";
const ASKS = new RegExp(`\\b${ACT} (?:your|my) (?:[\\w-]+ ){0,3}${WHAT}\\b|^(?:please |action required\\W+|click (?:here )?to )*${ACT} (?:[\\w-]+ ){0,3}${WHAT}\\W*$|^${WHAT} ${NOUN}\\b|\\b${WHAT} ${NOUN}\\W*$`, "i");
const TEXT_ASKS = new RegExp(`\\b${ACT} (?:your|this|the) (?:[\\w-]+ ){0,3}(?:subscription|sign-?up|e-?mail|account|alerts?)\\b(?! (?:settings|preferences|options))`, "i");
const SHORT = 2000;
export function asksToSignUp({ subject, text }) {
  const flat = linkless(text).replace(/\s+/g, " ").trim();
  return ASKS.test(subject) || (flat.length <= SHORT && TEXT_ASKS.test(flat));
}
