// Who sent a mail. Cloudflare checks SPF, DKIM and DMARC on arrival and puts one Authentication-Results field on top of the
// mail, under the name mx.cloudflare.net. Its documentation says to read the first such field only: whoever sends a mail
// can write a field of the same name into it, and that one lies further down. So when the first field is not Cloudflare's or
// cannot be read, there is no verdict, and nothing is looked for below it.
//   developers.cloudflare.com/email-service/api/route-emails/email-handler/ ("Authentication results")
//
// The field also repeats what the sender chose: the envelope sender and the name it greeted with (both inside the comment
// after spf=, too), the domain of From, and parts of the signatures. Written there as it came, a ")" or ";" in one of them
// ends its place, and the rest reads as a result. So the field is read by its exact form, anything else gives no verdict, and
// neither do such characters where they come from.

import { readable } from "./mime.js";

export const SERVER = "mx.cloudflare.net";
const DOMAIN = /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)+[a-z0-9-]*[a-z0-9]$/;
const domain = (v) => { const d = String(v ?? "").toLowerCase().replace(/^.*@/, "").replace(/\.$/, ""); return DOMAIN.test(d) ? d : null; };

const HEAD = new RegExp(`^\\s*${SERVER.replaceAll(".", "\\.")}(?:\\s+1)?\\s*(?=;|$)`, "i");
// method=word, one comment, then ptype.property=value. A value in quotes holds nothing that could not stand without them.
const VALUE = '(?:"[^\\s"\\\\();]*"|[^\\s"\\\\();]+)';
const RESULT = new RegExp(`;\\s*(?:none|([a-z][a-z0-9-]*)(?:/1)?\\s*=\\s*([a-z]+)(?=[\\s;(]|$)\\s*(\\([^()"\\\\]*\\))?((?:\\s+[a-z]+\\.[a-z-]+\\s*=\\s*${VALUE})*))?\\s*(?=;|$)`, "iy");
const PROPERTY = new RegExp(`([a-z]+\\.[a-z-]+)\\s*=\\s*(${VALUE})`, "gi");

// { spf: [words], dkim and dmarc: [{ word, domain, bare: it says nothing but the word }] } from Cloudflare's own field, or null.
export function verdictOf(fields) {
  const own = fields.find((f) => f.name === "authentication-results"), head = HEAD.exec(own?.value ?? "");
  if (!head || own.cut) return null;
  const found = { spf: [], dkim: [], dmarc: [] };
  let long = false, late = false; // late: a dkim or dmarc result behind an spf one
  for (RESULT.lastIndex = head[0].length; RESULT.lastIndex < own.value.length;) {
    const m = RESULT.exec(own.value);
    if (!m) return null;
    const said = {}, method = m[1]?.toLowerCase(), word = m[2]?.toLowerCase();
    for (const [, name, value] of (m[4] ?? "").matchAll(PROPERTY)) {
      const key = name.toLowerCase();
      if (Object.hasOwn(said, key)) return null;
      said[key] = value.replaceAll('"', "");
    }
    long ||= Boolean(m[3] || m[4]);
    if (method === "spf") found.spf.push(word);
    else if (method === "dkim" || method === "dmarc") {
      late ||= found.spf.length > 0;
      found[method].push({ word, bare: !m[4], domain: domain(method === "dkim" ? said["header.d"] ?? said["header.i"] : said["header.from"]) });
    }
  }
  // With its details, Cloudflare writes spf last: a result behind it can come out of its comment.
  return long && late ? null : found;
}

// The one address in a From field, in small letters, or null. A name that looks like an address is only a name. The field is read as it is
// written, encoded words too: a stranger can put his own address inside one.
export function fromAddress(value) {
  let out = "", depth = 0, quoted = false;
  for (let i = 0; i < value.length; i++) { // without comments, and a quoted name as one quote
    const c = value[i];
    if (c === "\\" && (quoted || depth)) i++;
    else if (quoted) quoted = c !== '"';
    else if (c === "(") depth++;
    else if (c === ")") { if (!depth--) return null; out += " "; }
    else if (!depth) { out += c; quoted = c === '"'; }
  }
  const angles = [...out.matchAll(/<([^<>]*)>/g)];
  if (quoted || depth || /[,:;]/.test(out) || angles.length > 1 || (angles.length && !/>\s*$/.test(out)) || (!angles.length && /[<>]/.test(out))) return null;
  const mail = (angles.length ? angles[0][1] : out).trim();
  return /^[^@\s"\\[\]]+@[^@\s"\\[\]]+$/.test(mail) && domain(mail) ? mail.toLowerCase() : null;
}
export const fromDomain = (value) => { const mail = fromAddress(value); return mail && domain(mail); };

// Fields whose value is used. A signature covers the lowest field of a name, and the first one is read here: a second one put on
// top of a genuine mail leaves its signature good.
const ONCE = ["subject", "date", "message-id", "list-id", "content-type", "content-transfer-encoding"];
// "=" may stand in an envelope sender (many lists write the reader's address into it); it starts no result by itself.
const PLAIN = /^[^\s"\\()<>;,[\]\x00-\x1f\x7f]*$/;
// The tags of a DKIM-Signature field. Those that Cloudflare's field repeats: a domain or selector is plain characters, else a space in it
// could end its place; the identity may be written with codes (=3B for ";"), which come out as the characters.
const tagsOf = (value) => value.split(";").map((t) => { const at = t.indexOf("="); return [t.slice(0, Math.max(at, 0)).trim().toLowerCase(), t.slice(at + 1).trim()]; });
const odd = ([name, value]) => (/^[ds]$/.test(name) && !/^[\w.-]*$/.test(value)) || (name === "i" && value.includes("="));

const under = (list, d) => d !== null && list.some((x) => d === x || d.endsWith(`.${x}`));

// { reason: null when the mail is from a domain of the rule, auth: the verdict in short, fromProved: whether the From address itself is proved,
// by DMARC or, where its domain has none, by a signature of exactly that domain }. Accepted: DMARC passed for the From
// address, or a DKIM signature of the domain itself, because a list server may put its own address into From. For the signature From
// need not be read, only be there once and hold no "=", without which it writes no result into Cloudflare's field.
// partly_signed: a signature with l= covers the start of the text only, and anybody can add to the rest.
export function checkSender({ fields, problem }, allowed, envelope = "") {
  const all = (name) => fields.filter((f) => f.name === name);
  // A field that was cut hides its end, and a signature allows any number of spaces in one. A genuine one is never that long.
  const whole = !["from", "dkim-signature", ...ONCE].some((name) => all(name).some((f) => f.cut));
  const tags = all("dkim-signature").flatMap((f) => tagsOf(f.value)), plain = whole && PLAIN.test(envelope) && !tags.some(odd);
  const v = plain ? verdictOf(fields) : null;
  if (!v) return { reason: "no_verdict", auth: null };
  const auth = [...v.spf.map((w) => `spf=${w}`), ...["dkim", "dmarc"].flatMap((k) => v[k].map((r) => `${k}=${r.word}${r.domain ? `(${r.domain})` : ""}`))].join(" ").slice(0, 500);
  const from = all("from"), own = from.length === 1 ? fromDomain(from[0].value) : null, [dmarc, ...more] = v.dmarc;
  const signed = v.dkim.filter((r) => r.word === "pass"), listed = signed.some((r) => under(allowed, r.domain));
  if (own === null && !(listed && from.length === 1 && !readable(from[0].value).includes("="))) return { reason: "from_unclear", auth };
  const passed = dmarc?.word === "pass" && !more.length && (dmarc.bare || dmarc.domain === own);
  if (!(passed && under(allowed, own)) && !listed) return { reason: passed || signed.length ? "other_sender" : "not_authenticated", auth };
  const fromProved = passed || (own !== null && dmarc?.word !== "fail" && signed.some((r) => r.domain === own));
  return { fromProved, reason: problem ?? (ONCE.some((name) => all(name).length > 1) ? "field_twice" : tags.some(([name]) => name === "l") ? "partly_signed" : null), auth };
}
