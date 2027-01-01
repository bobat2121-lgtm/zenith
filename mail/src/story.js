// What an accepted mail is: a story for the pool, or a request to confirm the subscription.
import { field, readable } from "./mime.js";
import { asksInSubject, asksToSignUp, companyProblem, withoutPrefix } from "./company.js";
import { fromAddress } from "./sender.js";
import { linkless, storyText, without } from "./text.js";

export const BODY_MAX = 20_000; // characters, as the pool's own reader stores
const TITLE_MAX = 300, NUMBER_MAX = 60, DAY = 86_400_000;
export const LATE_DAYS = 5; // mail servers give up on a mail by then

const oneLine = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");

// The subject without "Re:" and "Fwd:". A word in brackets stays, also when it is only the list's name: it may be [DRILL] or [Postponed],
// and the subject stands nowhere else.
const unsent = (subject) => subject.replace(/^(?:(?:re|fwd?)\s?:\s*(?=\S))+/i, "");
export const titleOf = (subject, text) => oneLine(unsent(subject) || text.split("\n", 1)[0] || "(no subject)", TITLE_MAX);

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

// Whether a mail asks to confirm a subscription. Only the fixed forms of list servers count. A real notice
// that is held is worse than such a mail among the stories, and "verify your subscription" with a link can be either.
const WANTED = /\bto confirm that you want to be (?:added to|removed from) this mailing list\b/i;
const SUBJECTS = /^(?:\[[^\]]{1,80}\] ?)?confirm [0-9a-f]{16,}$|\bcommand confirmation request\b|\bmailing list memberships reminder\b/i;
const NOTICE = /\bmailing list subscription confirmation notice\b/i;
export function asksToConfirm({ subject, text }) {
  const flat = linkless(text.slice(0, 20_000)).replace(/\s+/g, " ").slice(0, 5000);
  return SUBJECTS.test(subject) || NOTICE.test(flat) || WANTED.test(flat)
    || (/\bsubscription\b/i.test(subject) && /\breply to this (?:message|e-?mail|mail) with\b.{0,20}["'“]ok["'”]/i.test(flat));
}

// The same of a mail to a company's address that is no release of that company, as it was read (company.js).
const asked = ({ fields, text, more }) => ({ subject: readable(field(fields, "subject")), text: `${text}\n${more}` });
export const confirms = (mail) => asksToConfirm(asked(mail)) || asksToSignUp(asked(mail));

// A mail that came back, or an answer by a machine: it can carry a text that anybody sent there. Not told by an empty envelope sender
// or "auto-generated", because lists use both for their news.
const bounced = (fields) => /^multipart\/report\b/i.test(field(fields, "content-type")) || /^auto-replied\b/i.test(field(fields, "auto-submitted"))
  || /(?:^|<)\s*mailer-daemon@/i.test(field(fields, "from"));

// { reason } for a mail that is kept, else { source_key, url, titles, mark, published, body }.
// mark: what makes two mails one, the same mail delivered twice or sent again by a stranger: the Date as it is written, the subject
// and all that follows the fields, also what is not read here (a link elsewhere, an attached file), and its text as read here: a field on
// top that makes it read in another way must not pass for the genuine mail. Not the message id, which a
// signature may leave open. Everything else is a story of its own: the same alert again is news.
// url: the notice's own page, else the first link to a page of the rule's websites, else the rule's page, always with the mark. A copy
// takes two stories with one address for the same, from whatever source, and a list may link one page in every mail.
// received: when the mail came, in ms. fromProved: of checkSender. released: the operator lets it pass (mail-lists.mjs --file).
const MARK_MAX = 500_000; // characters of the body that count: a long mail is cut, not always at the same place
export async function storyOf(mail, rule, received, { fromProved = false, released = false } = {}) {
  const { fields, body: whole, text, more } = mail;
  if (bounced(fields)) return { reason: "bounce" };
  const subject = readable(field(fields, "subject")), listId = readable(field(fields, "list-id")).toLowerCase(), date = field(fields, "date");
  const company = rule.kind === "company", route = company ? rule : rule.routes.find((r) => !r.subject || r.subject.test(subject) || listId.includes(r.list));
  const number = route?.notice?.pattern.exec(subject)?.[1]?.trim().slice(0, NUMBER_MAX);
  if (!number && !released && (asksToConfirm(asked(mail)) || (company && asksInSubject(subject)))) return { reason: "confirm" };
  if (!route) return { reason: "no_route" };
  const problem = company && companyProblem({ subject: unsent(subject), from: fromAddress(field(fields, "from")), fromProved, listId, type: field(fields, "content-type"), text }, rule, released);
  if (problem) return { reason: problem !== "digest" && !released && confirms(mail) ? "confirm" : problem };
  const clean = (t) => storyText(t, { hosts: rule.link_hosts, hide: rule.to }), story = clean(text);
  const link = [...story.links, ...clean(more).links].find((l) => { const u = new URL(l); return u.pathname !== "/" || u.search; });
  const dates = datesOf(date, received), mark = await hash([readable(date) || dates.published, subject, ...[whole, text].map((s) => s.replace(/\s+/g, " ").trim().slice(0, MARK_MAX))].join("\n"));
  const page = number ? route.notice.url(number) : link ?? rule.fallback_url;
  return { source_key: route.source_key, url: `${page}${page.includes("#") ? "?" : "#"}mail-${mark}`, mark, published: dates.published,
    titles: titlesOf(titleOf(withoutPrefix(unsent(without(subject, rule.to).trim()), rule.prefix), story.text), dates, mark), body: story.text.slice(0, BODY_MAX) || null };
}
