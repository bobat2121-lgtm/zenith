// Reading a pasted text of the Ask tab: its web address, its headline, or whether it is an article's text. Pure, so the page can read what
// an older page sent without reaching ask.js.
export const squash = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

const LINK_RE = /https?:\/\/[^\s<>"“”]+/i;
const BARE_RE = /(?:^|\s)((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}\/[^\s<>"“”]+)/i;

// { link, headline }: the first web address in the text (or null) and what is left of it, the headline.
export function readPaste(text) {
  const s = String(text ?? "");
  const m = LINK_RE.exec(s);
  const b = m ? null : BARE_RE.exec(s);
  let link = m ? m[0] : b ? b[1] : null;
  if (!link) return { link: null, headline: squash(s) };
  const headline = squash(s.replace(link, " ")).replace(/^[\s"'“”‘’:|-]+|[\s"'“”‘’:|-]+$/g, "");
  link = bareLink(link);
  return { link: m ? link : `https://${link}`, headline };
}
// An address without the punctuation of the sentence it stood in.
export function bareLink(link) {
  let end = link.length, open = 0;
  while (end && ".,;:!?'’»]".includes(link[end - 1])) end--;
  for (let i = 0; i < end; i++) open += link[i] === "(" ? 1 : link[i] === ")" ? -1 : 0;
  for (; open < 0 && link[end - 1] === ")"; open++) end--;
  return link.slice(0, end);
}

// Whether an address is a website's front page and names no page of it.
export const isSite = (url) => { const u = new URL(url); return u.pathname.length <= 1 && !u.search; };
export const ADDRESS = /^(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(?:[/?#]\S*)?$/i;
const isAddress = (s) => ADDRESS.test(s) && (/^https?:/i.test(s) || /[/?#]/.test(s));
const LONG = 300, LINES = 2; // over either, a paste is the article's text

// One field that may hold a link, a headline with or without a link, or the article's text: { link, headline, text }. In a text
// a link counts only alone on its first or last line: a newsletter's own links stand inside one.
export function readSent(input) {
  const s = String(input ?? "").trim();
  if (!s) return { link: null, headline: "", text: "" };
  if (isAddress(s)) return { link: readPaste(s).link ?? `https://${s}`, headline: "", text: "" };
  const lines = s.split("\n").filter((l) => l.trim());
  if (s.length <= LONG && lines.length <= LINES) return { ...readPaste(s), text: "" };
  let link = null;
  for (const at of [0, lines.length - 1]) {
    if (link || !isAddress(lines[at].trim())) continue;
    link = readPaste(lines[at]).link ?? `https://${lines[at].trim()}`;
    lines.splice(at, 1);
  }
  const text = link ? lines.join("\n").trim() : s;
  // A long address under its headline is still a link and a headline.
  return link && text.length <= LONG && lines.length <= LINES ? { link, headline: squash(text), text: "" } : { link, headline: "", text };
}
