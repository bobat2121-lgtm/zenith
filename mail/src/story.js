// What an accepted mail is: a story for the pool, or a request to confirm the subscription.
import { field, readable } from "./mime.js";
import { CONFIRM, OTHER, answers, linkless, storyText, without } from "./text.js";

export const BODY_MAX = 20_000; // characters, as the pool's own reader stores
const TITLE_MAX = 300, NUMBER_MAX = 60, DAY = 86_400_000;
export const LATE_DAYS = 5; // mail servers give up on a mail by then

const oneLine = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");

// The subject without "Re:" and "[LIST-NAME]", the first bracket and its repeats. A later one is the sender's own word, and so
// is a first one that says what became of the notice.
const NEWS_WORD = /\b(?:updat|correct|cancel|revis|amend|withdr|urgent|emergency|final|draft|resolved)/i;
export function titleOf(subject, text) {
  let s = subject, list = null;
  for (let was = null; was !== s;) {
    was = s;
    const m = /^(?:(?:re|fwd?)\s?:|\[([^\]]{1,80})\])\s*(?=\S)/i.exec(s), name = m?.[1]?.toLowerCase();
    if (!m || (name !== undefined && (NEWS_WORD.test(name) || (list ?? name) !== name))) continue;
    list ??= name ?? null;
    s = s.slice(m[0].length);
  }
  return oneLine(s || text.split("\n", 1)[0] || "(no subject)", TITLE_MAX);
}

// What a copy takes for the same title (worker/src/story.js normTitle; test/mail-read.test.js holds the two together): of two
// stories with one such title within 14 days it grades the first only.
export const titleKey = (title) => title.normalize("NFKC").replace(/[‘’“”]/g, "'").trim().replace(/^(\[[^\]]{1,40}\]\s*)+/, "").replace(/^\([^)]{1,60}\)\s*/, "")
  .toLowerCase().replace(/[^a-z0-9$%.]+/g, " ").replace(/\s+/g, " ").trim();

// The titles a story may get, best first: its own, then with its day, its time and its mark. take.js gives it the first one that no
// other mail has. late: the mail is old, and its title always says so.
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export function titlesOf(title, { sent, late }, mark) {
  const [y, m, d] = sent.slice(0, 10).split("-"), day = `${late ? "sent " : ""}${Number(d)} ${MONTHS[m - 1]} ${y}`, at = (to) => `${day}, ${sent.slice(11, to)} UTC`;
  return [...(late ? [] : [title]), ...[day, at(16), at(19), `${at(19)}, ${mark}`].map((s) => `${oneLine(title, TITLE_MAX - 60)} (${s})`)];
}

// { published, sent, late }, in ISO UTC. published: the Date field, or the time of arrival when there is none that can be read, when
// it lies later than that, and when it is days older (late), because a copy leaves out what looks old on arrival. sent: the same, but
// for a late mail its real date. Anybody can send an old mail of a list again, and its signature still holds.
export function datesOf(date, received) {
  const m = /\b\d{1,2} +[a-z]{3,9} +\d{4} +\d{1,2}:\d{2}(?::\d{2})?(?: +(?:[+-]\d{4}|[a-z]{1,4})\b)?/i.exec(date.replace(/\([^()]*\)/g, " ").replace(/\s+/g, " "));
  const at = m ? Date.parse(/\d$/.test(m[0]) && !/[+-]\d{4}$/.test(m[0]) ? `${m[0]} +0000` : m[0]) : NaN, late = at < received - LATE_DAYS * DAY;
  const iso = (ms) => new Date(ms).toISOString();
  return { published: iso(at <= received && !late ? at : received), sent: iso(at <= received ? at : received), late };
}

// Whether a mail asks to confirm a subscription. A real notice that is held is worse than such a mail among the stories, so only
// the forms of list servers count, and the plain request "confirm your subscription" with its own link or code right behind it, in
// the same sentence or after "click the link below". Any other use of these words is a story: notices speak of subscriptions,
// passwords and confirmations, and carry a footer about the list with a link of its own.
const LIST = "(?:mailing|e-?mail|distribution) list\\b";
const CODE = "(?:confirmation|verification|activation|one-time) code(?: is)?\\s?:?\\s?(?=[A-Z]*\\d)[A-Z0-9]{4,12}\\b";
const GAP = `[\\s.!?:|<>()${OTHER}]{0,10}`, REST = `[^.!?|${CONFIRM}${OTHER}]`;
const REQUEST = new RegExp(`(?:\\b(?:confirm|activate|verify|validate|complete) your (?:e-?mail(?: address)? (?:and|to) (?:start|activate|complete|confirm) your )?(?:(?:mailing |e-?mail )?list |e-?mail |newsletter )?(?:subscription|sign[- ]?up)`
  + `(?=\\s*(?:[.,:;!|<(${CONFIRM}${OTHER}-]|$)| (?:to|by|for|here|now|open|click|follow|request|and|please|using|via|with|within)\\b)`
  + `|\\bto be (?:added to|removed from) [^.!?|]{0,40}\\b${LIST},? (?:please )?confirm\\b)${REST}{0,120}${GAP}`
  + `(?:(?:please |just |simply )?(?:click|tap|press|follow|open|use|visit|go to|copy|paste)\\b${REST}{0,80}${GAP})?(?:${CONFIRM}|${CODE})`, "i");
const WANTED = new RegExp(`\\bto confirm that you want to be (?:added to|removed from) [^.!?|]{0,60}\\b${LIST}`, "i");
const SUBJECTS = /^confirm [0-9a-f]{16,}$|\bcommand confirmation request\b|\bmailing list memberships reminder\b/i;
const TEXTS = [/\bmailing list subscription confirmation notice\b/i,
  /\b(?:thank you|thanks) for signing up\b.{0,30}\bclick\b.{0,40}\bto (?:confirm|activate|verify) your (?:e-?mail|account|address|registration)\b/i];
const PASSWORD = /^[^\w\n]*your (?:(?:mailing )?list )?password(?: is)? ?: ?\S+ *$/im;
export function asksToConfirm({ subject, text }) {
  const start = text.slice(0, 20_000), lines = linkless(start), flat = lines.replace(/\s+/g, " ").slice(0, 5000);
  // Its sentences: a table cell ends one, and so does a line, unless the next line goes on in small letters.
  const said = `${subject} | ${answers(start).replace(/\n(?=[a-z])/g, " ").replace(/\n/g, " | ").replace(/\s+/g, " ").slice(0, 5000)}`;
  return SUBJECTS.test(titleOf(subject, "")) || TEXTS.some((re) => re.test(flat)) || WANTED.test(said) || REQUEST.test(said)
    || (/\bsubscription\b/i.test(subject) && /\breply to this (?:message|e-?mail|mail) with\b.{0,20}["'“]ok["'”]/i.test(flat))
    || (/\bmailing list\b/i.test(`${subject} ${flat}`) && PASSWORD.test(lines));
}

// A mail that came back, or an answer by a machine: it can carry a text that anybody sent there. Not told by an empty envelope sender
// or "auto-generated", because lists use both for their news.
const bounced = (fields) => /^multipart\/report\b/i.test(field(fields, "content-type")) || /^auto-replied\b/i.test(field(fields, "auto-submitted"))
  || /(?:^|<)\s*mailer-daemon@/i.test(field(fields, "from"));

// { reason } for a mail that is kept, else { source_key, url, titles, mark, published, body }.
// mark: what makes two mails one, the same mail delivered twice or sent again by a stranger: the Date as it is written, the subject
// and all that follows the fields, also what is not read here (a link elsewhere, an attached file). Not the message id, which a
// signature may leave open. Everything else is a story of its own: the same alert again is news.
// url: the notice's own page, else the first link to a page of the rule's websites, else the rule's page, always with the mark. A copy
// takes two stories with one address for the same, from whatever source, and a list may link one page in every mail.
// received: when the mail came, in ms.
const MARK_MAX = 500_000; // characters of the body that count: a long mail is cut, not always at the same place
export async function storyOf({ fields, body: whole, text, more }, rule, received) {
  if (bounced(fields)) return { reason: "bounce" };
  const subject = readable(field(fields, "subject")), listId = readable(field(fields, "list-id")).toLowerCase(), date = field(fields, "date");
  const route = rule.routes.find((r) => !r.subject || r.subject.test(subject) || listId.includes(r.list));
  if (!route) return { reason: "no_route" };
  const number = route.notice?.pattern.exec(subject)?.[1]?.trim().slice(0, NUMBER_MAX);
  if (!number && asksToConfirm({ subject, text: `${text}\n${more}` })) return { reason: "confirm" };
  const clean = (t) => storyText(t, { hosts: rule.link_hosts, hide: rule.to }), story = clean(text);
  const link = [...story.links, ...clean(more).links].find((l) => { const u = new URL(l); return u.pathname !== "/" || u.search; });
  const dates = datesOf(date, received), mark = await hash([readable(date) || dates.published, subject, whole.replace(/\s+/g, " ").trim().slice(0, MARK_MAX)].join("\n"));
  const page = number ? route.notice.url(number) : link ?? rule.fallback_url;
  return { source_key: route.source_key, url: `${page}${page.includes("#") ? "?" : "#"}mail-${mark}`, mark, published: dates.published,
    titles: titlesOf(titleOf(without(subject, rule.to).trim(), story.text), dates, mark), body: story.text.slice(0, BODY_MAX) || null };
}
