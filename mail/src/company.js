// Whether a mail to a company's address is that company's own release. Its sender has been proved before (sender.js), which says no more
// than who sent it: a vendor sends for many companies, and anybody can type this address into another company's form. So the
// exact sender or list has to fit where the rule names one, and the subject has to begin with the company's full name. The text is never
// a proof, because other companies' releases name this one. In doubt a mail is kept, with a reason of its own.
import { linkless } from "./text.js";

const plain = (s) => s.replace(/[®™℠]|\((?:r|tm|sm)\)/gi, "").normalize("NFKC").replace(/[‘’]/g, "'").replace(/[\u034f\p{Cf}]/gu, "").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
// What makes the name another one: a letter behind it, also after any sign but those that end a name. "Alphabet", "Alpha-Omega",
// "Alpha & Sons" and "Alpha.com" are not Alpha. "Alpha's" is.
const GOES_ON = /^(?:(?:[^\s,:;()'!?|"“”]| [&+] )?[\p{L}\p{N}\p{M}]|'(?!s(?![\p{L}\p{N}]))[\p{L}\p{N}])/u;
// What stands behind the name, or null when the text does not begin with it.
function restOf(text, name) {
  const s = plain(text), n = plain(name), rest = s.slice(n.length);
  return s.startsWith(n) && !GOES_ON.test(rest) ? rest : null;
}
export const beginsWith = (text, name) => restOf(text, name) !== null;

// The subject without the words that the sender puts before each one.
export function withoutPrefix(subject, prefix) {
  if (!prefix) return subject;
  const words = prefix.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return subject.replace(new RegExp(`^\\s*${words}(?<![\\p{L}\\p{N}](?=[\\p{L}\\p{N}]))\\s*(?=\\S)`, "iu"), "");
}

// A mail with the news of several. In the subject: words of a digest, a count, or a list of names with ; | / or a dot between them. In the
// text: a wire's mark at the start of each release, with different texts behind the marks that are not all the company's own. One release
// can stand there twice, as HTML and as plain text, and an earlier one or the note on a correction (CORRECTS) beside it.
const MANY = /\bdigest\b|\b(?:daily|weekly|monthly) (?:e-?mail |news )?(?:alerts?|news|summary|headlines|e-?mail)\b|\b\d+ new (?:alerts|items|stories|headlines|(?:press |news )?releases|updates)\b|\b(?:new|\d+) (?:press|news) releases\b|\band (?:\d+ others|1 other)\b|(?:\band|\+) \d+ more(?:\W*$| (?:companies|alerts|(?:press |news )?releases)\b)|\(\+\d+\)\W*$|\bcompanies on your watch ?list\b/i;
const NAMES = /^(?:,? (?:inc|corp|co|ltd|llc|plc)\b\.?)?(?: \([^()]*\))?\s*(?:;|\|[^|]*\||([/•·]) .* \1 )/;
const ACCESS = "access(?:wire|\\s+newswire)", DASH = "\\s*[-\\u2013\\u2014]", MORE = `(?:${DASH}|\\s+via\\s)`;
const WIRE = new RegExp(`\\((?:business\\s+wire|globe\\s*newswire|${ACCESS}|newsfile\\s+corp\\.?)(?:${MORE}[^()]{1,40})?\\)${DASH}|/(?:prnewswire(?:${MORE}[^/]{1,40})?|cnw(?:\\s+telbec)?|accesswire|einpresswire(?:\\.com)?|3bl)/${DASH}|/\\s?(?:${ACCESS}|thenewswire)\\s?/[^/]{1,40}/`, "gi");
const CORRECTS = /^(?:in (?:a|the) (?:press |news )?release\b|please replace the\b)/;
function severalIn({ subject, type, text }, names) {
  if (MANY.test(subject) || names.some((n) => NAMES.test(restOf(subject, n) ?? "")) || /^multipart\/digest\b/i.test(type)) return true;
  const flat = linkless(text).replace(/\[\d{1,3}\]/g, ""); // the numbers that a plain version gives its links
  const texts = [...flat.matchAll(WIRE)].map((m, i, all) => plain(flat.slice(m.index + m[0].length, all[i + 1]?.index).slice(0, 300)).replace(/^[^\p{L}\p{N}]+/u, ""));
  const own = (t) => names.some((n) => beginsWith(t, n) || (CORRECTS.test(t) && t.includes(plain(n))));
  return !texts.every(own) && new Set(texts.map((t) => t.replace(/\([^()]*\)/g, "").normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 40))).size > 1;
}

// null, or why it is kept. from: the address in From. fromProved: whether that address itself is proved (sender.js). listId: the field as
// it is read, in small letters. released: the operator looked at this mail and lets it pass (mail-lists.mjs --file): then only sender and
// list count.
export function companyProblem({ subject, from, fromProved, listId, type, text }, rule, released = false) {
  if (rule.sender && from !== rule.sender) return "company_sender";
  if (rule.sender && !fromProved) return "from_unproved";
  if (rule.list_id && (/<([^<>]*)>\s*$/.exec(listId)?.[1] ?? listId).trim() !== rule.list_id) return "company_list";
  if (released) return null;
  const bare = withoutPrefix(subject, rule.prefix);
  if (!rule.unnamed && !rule.names.some((n) => beginsWith(bare, n))) return "company_name";
  return severalIn({ subject: bare, type, text }, rule.names) ? "digest" : null;
}

// Whether a mail asks to confirm a sign-up, in the words of the vendors of company alerts. Wider than asksToConfirm (story.js), because what
// is held here is reported. Two tests: asksInSubject, for every mail, knows the forms that no headline has. asksToSignUp is for a mail that is
// no release by its sender and name: there the words count anywhere in the subject, and in a short text. A release may have them in its footer.
const ACT = "(?:confirm|verify|validate|activate)", WHAT = "(?:subscriptions?|sign-?up|registration|e-?mails?(?: address| alerts?)?|address|account|alerts?|opt-?in)", NOUN = "(?:confirmation|verification|validation|activation)";
const YOURS = `${ACT} (?:your|my) (?:[\\w-]+ ){0,3}${WHAT}\\b`, START = "(?:please |action required\\W+|click (?:here )?to )*";
const SUBJECT = new RegExp(`(?:^|[^\\w\\s]\\s*)${START}${YOURS}|^${START}${ACT} (?:[\\w-]+ ){0,3}${WHAT}\\W*$|^${WHAT} ${NOUN}\\b|\\b(?:subscription|sign-?up|opt-?in|alerts?) ${NOUN}\\W*$|\\bthank(?:s| you) for (?:subscribing|signing up|registering|your (?:subscription|registration))\\b`, "i");
const ASKS = new RegExp(`\\b${YOURS}|\\b${WHAT} ${NOUN}\\W*$`, "i");
const TEXT_ASKS = new RegExp(`\\b${ACT} (?:your|this|the) (?:[\\w-]+ ){0,3}(?:subscription|sign-?up|e-?mail|account|alerts?)\\b(?! (?:settings|preferences|options))`, "i");
const SHORT = 2000;
export const asksInSubject = (subject) => SUBJECT.test(subject);
export function asksToSignUp({ subject, text }) {
  const flat = linkless(text).replace(/\s+/g, " ").trim();
  return SUBJECT.test(subject) || ASKS.test(subject) || (flat.length <= SHORT && TEXT_ASKS.test(flat));
}
