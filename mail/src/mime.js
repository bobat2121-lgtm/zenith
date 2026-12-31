// Reads a mail (RFC 5322, 2045 to 2047) without a library: its fields and its text. The mail is a string of one character per
// byte. Whoever sends it decides what is in it, so every loop here goes forward only, depth and number of parts
// are capped, and what cannot be read as it says it is, is read as plain text.
import { bare, htmlText, linkless, TEXT_MAX } from "./text.js";

export const DEPTH_MAX = 8, PARTS_MAX = 100;
export const HEAD_MAX = 300_000, FIELD_MAX = 20_000;

const bytesOf = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };

// The text of bytes in a named character set. Without a name, or with one nobody knows: UTF-8 if it is that, else Windows.
export function decode(binary, charset = "") {
  const bytes = bytesOf(binary), name = charset.trim().toLowerCase();
  if (name && !/^(?:us-)?ascii$/.test(name)) try { return new TextDecoder(name).decode(bytes); } catch { /* unknown */ }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}

export function unbase64(s) {
  const clean = s.split("=", 1)[0].replace(/[^A-Za-z0-9+/]/g, "");
  return atob(clean.length % 4 === 1 ? clean.slice(0, -1) : clean);
}
export const unquote = (s) => s.replace(/=[ \t]{0,20}\n/g, "").replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

// A field's value as people read it. Neighbouring words of one character set are put together before they are decoded,
// because a sender may cut a letter in two.
const WORD = /=\?([^?\s]{1,60})\?([bq])\?([^?]*)\?=/gi;
export function readable(value) {
  const s = /[\x80-\xff]/.test(value) ? decode(value) : value;
  return s.replace(/\?=\s+(?==\?)/g, "?=").replace(/(?:=\?[^?\s]{1,60}\?[bq]\?[^?]*\?=)+/gi, (run) => {
    let out = "", held = "", set = "";
    for (const [, charset, how, text] of run.matchAll(WORD)) {
      const name = charset.split("*")[0].toLowerCase();
      if (name !== set) { out += decode(held, set); held = ""; set = name; }
      held += how.toLowerCase() === "b" ? unbase64(text) : unquote(text.replaceAll("_", " "));
    }
    return out + decode(held, set);
  }).replace(/[\s\x00-\x1f\x7f]+/g, " ").trim();
}

// A mail or a part of one: { fields: [{ name, value, cut }] in their order, body }. Text without any field is all body. cut: the
// field was longer than what is read of it.
function open(part) {
  const end = part.startsWith("\n") ? 0 : part.indexOf("\n\n");
  const head = end === -1 ? part : part.slice(0, end), fields = [];
  if (end === -1 && !/^[!-9;-~]+[ \t]*:/.test(part)) return { fields, body: part };
  for (const line of head.slice(0, HEAD_MAX).replaceAll("\r", " ").split("\n")) {
    const at = fields.at(-1), m = /^([!-9;-~]+)[ \t]*:(.*)$/s.exec(line);
    if (/^[ \t]/.test(line)) { if (at) { at.cut ||= at.value.length + line.length > FIELD_MAX; at.value = (at.value.length < FIELD_MAX ? at.value + line : at.value).slice(0, FIELD_MAX); } }
    else if (m) fields.push({ name: m[1].toLowerCase(), value: m[2].slice(0, FIELD_MAX), cut: m[2].length > FIELD_MAX });
  }
  return { fields, body: end === -1 ? "" : part.slice(end + (end ? 2 : 1)) };
}
export const field = (fields, name) => fields.find((f) => f.name === name)?.value.trim() ?? "";

const setting = (value, name) => { const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(value); return m?.[1] ?? m?.[2] ?? ""; };

// The parts between the lines "--boundary". A last line that never comes ends the last part with the mail.
function pieces(body, boundary) {
  const text = `\n${body}`, mark = `\n--${boundary}`, out = [];
  let from = -1;
  for (let at = text.indexOf(mark); at !== -1 && out.length < PARTS_MAX; at = text.indexOf(mark, at + mark.length)) {
    const eol = text.indexOf("\n", at + mark.length), rest = text.slice(at + mark.length, eol === -1 ? text.length : eol);
    const closing = rest.startsWith("--");
    if (!closing && rest.trim()) continue; // the longer boundary of a part inside
    if (from !== -1) out.push(text.slice(from, at));
    from = closing || eol === -1 ? -1 : eol + 1;
    if (closing) break;
  }
  if (from !== -1 && out.length < PARTS_MAX) out.push(text.slice(from));
  return out;
}

// Of versions of one text the HTML first, because the plain one may only say that the other should be read. A version with a word that
// none before it has goes below it: the HTML may be nothing but a picture. One that adds no word goes into more.
function choose(read) {
  const seen = new Set(), text = [], more = [];
  for (const r of [...read.filter((v) => v.html), ...read.filter((v) => !v.html)]) {
    const words = linkless(r.text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    (words.some((w) => !seen.has(w)) ? text : more).push(r.text);
    for (const w of words) seen.add(w);
    more.push(r.more);
  }
  return { text: text.join("\n\n"), more: more.filter(Boolean).join("\n\n"), html: read.some((r) => r.html) };
}

const NOTHING = Object.freeze({ text: "", more: "", html: false });
const together = (read, of) => read.map((r) => r[of]).filter(Boolean).join("\n\n");
function textOf({ fields, body }, depth, left, usual = "text/plain") {
  // Of the whole mail the disposition says nothing: anybody could put that field on top of a genuine one.
  if (left.parts-- <= 0 || (depth && /^attachment/i.test(field(fields, "content-disposition")))) return NOTHING;
  const type = field(fields, "content-type"), name = /^[\w.+-]+\/[\w.+-]+/.exec(type)?.[0].toLowerCase() ?? usual;
  if (name.startsWith("multipart/") && depth < DEPTH_MAX) {
    const boundary = setting(type, "boundary"), parts = boundary ? pieces(body, boundary) : [];
    const read = parts.map((p) => textOf(open(p), depth + 1, left, name === "multipart/digest" ? "message/rfc822" : "text/plain"));
    if (name === "multipart/alternative" && read.length) return choose(read);
    if (read.length) return { text: together(read, "text"), more: together(read, "more"), html: read.some((r) => r.html) };
  }
  if (name === "message/rfc822" && depth < DEPTH_MAX) {
    const inner = open(body), read = textOf(inner, depth + 1, left);
    return { ...read, text: [readable(field(inner.fields, "subject")), read.text].filter(Boolean).join("\n\n") };
  }
  if (!/^(?:text\/(?:plain|html)|multipart\/.*)$/.test(name)) return NOTHING;
  const how = field(fields, "content-transfer-encoding").toLowerCase();
  const text = bare(decode(how === "base64" ? unbase64(body) : how === "quoted-printable" ? unquote(body) : body, setting(type, "charset"))).replace(/\r\n?/g, "\n");
  if (name === "text/html" || /^\s{0,100}<(?:!doctype html|html)\b/i.test(text)) return { text: htmlText(text), more: "", html: true };
  return { text: text.slice(0, TEXT_MAX), more: "", html: false };
}

// Why the header cannot be trusted, or null. Whoever checked the signatures may have cut the mail into lines in another way, and
// then a field that was one line there is several here: a CR alone, or an empty line made of LF alone above the real one.
// What stands past HEAD_MAX is not seen.
function headProblem(raw) {
  const end = /\r?\n\r?\n/.exec(raw), head = end ? raw.slice(0, end.index) : raw;
  if (/\r(?!\n)/.test(head) || (end && end[0] !== "\r\n\r\n" && raw.includes("\r\n\r\n"))) return "broken_header";
  return head.length > HEAD_MAX ? "header_too_long" : null;
}

// { fields, body, text, more, problem }. body: all that follows the fields. A space at the end of its lines is gone: a signature
// allows one to be added there, and an empty line with a space on it no longer ends the fields of a part. text: with the marks of
// text.js. more: the versions of the same text that add no word to it.
export function readMail(raw) {
  const mail = open(raw.replaceAll("\r\n", "\n"));
  mail.body = mail.body.replaceAll(/(?<![ \t])[ \t]+\n/g, "\n");
  const { text, more } = textOf(mail, 0, { parts: PARTS_MAX });
  return { fields: mail.fields, body: mail.body, text, more, problem: headProblem(raw) };
}
