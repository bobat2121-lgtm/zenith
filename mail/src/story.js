// What an accepted mail is: a story for the pool, or a mail about the subscription itself.
import { field, readable } from "./mime.js";
import { asksByLink, linkless, storyText, without } from "./text.js";

export const BODY_MAX = 20_000; // characters, as the pool's own reader stores
const TITLE_MAX = 300, NUMBER_MAX = 60, DAY = 86_400_000;
export const LATE_DAYS = 5; // mail servers give up on a mail by then

const oneLine = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
export const words = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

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

// The title a story gets when the list sends every mail under one subject: with its day, and its time where the day is taken, as
// soon as an earlier mail had this title and another text. earlier: [{ title, text_key, message_id }], the mails before this one,
// so that a mail that is judged again gets the same title.
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export function titleAmong({ title, text_key, message_id, published }, earlier) {
  const same = message_id && earlier.find((e) => e.message_id === message_id && e.text_key === text_key);
  if (same) return same.title;
  if (earlier.every((e) => e.text_key === text_key)) return title;
  const [y, m, d] = published.slice(0, 10).split("-"), day = `${Number(d)} ${MONTHS[m - 1]} ${y}`, at = (to) => `${day}, ${published.slice(11, to)} UTC`;
  const all = [day, at(16), at(19), `${at(19)}, ${text_key.slice(0, 6)}`].map((s) => `${oneLine(title, TITLE_MAX - 50)} (${s})`);
  const taken = (t) => earlier.some((e) => e.text_key !== text_key && titleKey(e.title) === titleKey(t));
  return all.find((t) => !taken(t)) ?? all.at(-1);
}

// The Date field as ISO UTC. The time of arrival when there is none that can be read, when it lies later than that, and when it
// is days older, because a copy leaves out what looks old on arrival.
export function publishedOf(date, received) {
  const m = /\b\d{1,2} +[a-z]{3,9} +\d{4} +\d{1,2}:\d{2}(?::\d{2})?(?: +(?:[+-]\d{4}|[a-z]{1,4})\b)?/i.exec(date.replace(/\([^()]*\)/g, " ").replace(/\s+/g, " "));
  const at = m ? Date.parse(/\d$/.test(m[0]) && !/[+-]\d{4}$/.test(m[0]) ? `${m[0]} +0000` : m[0]) : NaN;
  return new Date(at <= received && at >= received - LATE_DAYS * DAY ? at : received).toISOString();
}

// Whether a mail is about the subscription itself: it asks to confirm one, or says that one began. Real notices use the same words
// ("confirm your account contacts", "verification deadline") and carry a footer about the list, so it takes a form that list
// servers use, or a request about a subscription together with a link or a code that answers it. In doubt it is a story.
const JOIN = "(?:subscri(?:be|bing|ptions?)|sign(?:ing)?[- ]?up|(?:added to|join(?:ing)?) .{0,40}\\blist)\\b";
const REQUEST = new RegExp(`\\b(?:confirm|activate|verify|validate|complete)\\b.{0,60}\\b${JOIN}|\\b${JOIN}.{0,30}\\b(?:confirm|activat|verif)`, "i");
const CODE = /\b(?:confirmation|verification|activation|one-time) code(?: is)?\s?:?\s?(?=[A-Z]*\d)[A-Z0-9]{4,12}\b/i;
const YOURS = /\b(?:confirm|verify|activate|validate)\b.{0,20}\byour (?:e-?mail|account|address)\b/i;
const SUBJECTS = /^confirm [0-9a-f]{16,}$|\bcommand confirmation request\b|\bmailing list memberships reminder\b/i;
const TEXTS = [/\bmailing list subscription confirmation notice\b/i, /\bto confirm that you want to be (?:added to|removed from)\b/i,
  /\b(?:thank you|thanks) for (?:signing up|subscribing)\b.{0,200}\b(?:confirm|activate|verify) your\b/i];
const STARTED = /\byou (?:are now|have been)(?: successfully)? subscribed\b/i;
export function asksToConfirm({ subject, text }) {
  const flat = linkless(text.slice(0, 20_000)).replace(/\s+/g, " ").slice(0, 5000), all = `${subject} ${flat}`, about = /\bsubscri|\bmailing list\b/i.test(all);
  return SUBJECTS.test(titleOf(subject, "")) || TEXTS.some((re) => re.test(flat)) || STARTED.test(`${subject} ${flat.slice(0, 300)}`)
    || (/\bsubscription\b/i.test(all) && /\breply to this (?:message|e-?mail|mail)\b.{0,80}\b(?:complete|confirm)\b/i.test(flat))
    || (about && /\byour (?:list |mailing list )?password(?: is)?\s?: ?\S/i.test(flat))
    || (CODE.test(all) && (REQUEST.test(all) || YOURS.test(all))) || (REQUEST.test(all) && asksByLink(text));
}

// A mail that came back, or an answer by a machine: it can carry a text that anybody sent there. Not told by an empty envelope sender
// or "auto-generated", because lists use both for their news.
const bounced = (fields) => /^multipart\/report\b/i.test(field(fields, "content-type")) || /^auto-replied\b/i.test(field(fields, "auto-submitted"))
  || /(?:^|<)\s*mailer-daemon@/i.test(field(fields, "from"));

// { reason } for a mail that is kept, else { source_key, url, spare, title, title_key, text_key, message_id, published, body }.
// url is the notice's own address, else the first link to a page of the rule's websites, else the rule's page with a mark of this
// mail. spare: the address when another story has taken url (take.js). received: when the mail came, in ms.
export async function storyOf({ fields, text, more }, rule, received) {
  if (bounced(fields)) return { reason: "bounce" };
  const subject = readable(field(fields, "subject")), listId = readable(field(fields, "list-id")).toLowerCase(), message_id = readable(field(fields, "message-id")).slice(0, 500);
  const route = rule.routes.find((r) => !r.subject || r.subject.test(subject) || listId.includes(r.list));
  if (!route) return { reason: "no_route" };
  const number = route.notice?.pattern.exec(subject)?.[1]?.trim().slice(0, NUMBER_MAX);
  if (!number && asksToConfirm({ subject, text: `${text}\n${more}` })) return { reason: "confirm" };
  const clean = (t) => storyText(t, { hosts: rule.link_hosts, hide: rule.to }), story = clean(text);
  const link = [...story.links, ...clean(more).links].find((l) => { const u = new URL(l); return u.pathname !== "/" || u.search; });
  // Not the message id alone: a sender may leave it out or use one twice.
  const mark = `#mail-${await hash([message_id, field(fields, "date"), subject, story.text].join("\n"))}`;
  const page = number ? route.notice.url(number) : link ?? null, url = page ?? rule.fallback_url + mark;
  const title = titleOf(without(subject, rule.to).trim(), story.text), body = story.text.slice(0, BODY_MAX) || null;
  return { source_key: route.source_key, url, spare: url.split("#")[0] + mark, title, title_key: titleKey(title), text_key: await hash(`${page}\n${words(body)}`), message_id,
    published: publishedOf(field(fields, "date"), received), body };
}
