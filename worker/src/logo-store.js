// Approved logos ("profile pictures" on portal cards): the shared rules for the admin upload (logo-admin.js) and
// the portal routes (portal-logo.js). Pure: no import, no statement. The bytes live only in zenith-db (table logos,
// migration 0047); no logo file or manifest is ever committed to this public repository.
//   - PNG up to 64 KB (checked by its signature), SVG up to 24 KB after sanitising.
//   - An SVG is sanitised at upload: no script, no foreignObject, no event attribute, no external reference (every
//     href must be a same-document "#id"; no url() other than url(#id); no @import, no DOCTYPE or ENTITY). What
//     remains is checked again and refused if anything of that kind is left: an HTML or embedding element under any
//     prefix, the XHTML namespace, a character reference or a CSS escape, image-set(), an animation of a link.
//     The portal also serves an SVG with a CSP that allows nothing to run or load.

export const LOGO_TABLE = "logos";
export const LOGO_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const MIME_PNG = "image/png";
export const MIME_SVG = "image/svg+xml";
export const MAX_BYTES = Object.freeze({ [MIME_PNG]: 65_536, [MIME_SVG]: 24_576 });
export const FITS = Object.freeze(["mark", "wordmark", "cover"]);
export const BGS = Object.freeze(["self", "light", "dark", "any"]);
export const KINDS = Object.freeze(["logo", "mark", "icon"]);
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const isPng = (b) => b instanceof Uint8Array && b.length > 8 && PNG_SIG.every((x, i) => b[i] === x);

// An element or attribute name with any namespace prefix ("s:script", "h:iframe" are the same elements).
const P = "(?:[\\w.-]+:)?";
// What must never be left in a stored SVG (checked after sanitising; a hit refuses the upload). Names are matched by
// their local part whatever the prefix; character references (&#...;) and backslashes (CSS escapes) are refused
// outright, so nothing encoded can hide a scheme, an @import or a url(); an animation may not target a link.
const SVG_FORBIDDEN = [
  new RegExp(`<\\s*${P}(?:script|foreignObject|iframe|frame|frameset|embed|object|applet|img|image-set|picture|source|track|audio|video|canvas|html|head|body|meta|link|base|form|input|button|textarea|select|template|portal|math|handler|listener)\\b`, "i"),
  /http:\/\/www\.w3\.org\/1999\/xhtml|http:\/\/www\.w3\.org\/1998\/Math\/MathML/i,
  new RegExp(`\\s${P}on[a-z]+\\s*=`, "i"), /javascript\s*:/i, /vbscript\s*:/i, /data\s*:\s*text\/html/i,
  /<!DOCTYPE/i, /<!ENTITY/i, /@import/i, /&#/, /\\/, /\bxml:base\b/i, /-moz-binding|\bbehavior\s*:|\bexpression\s*\(/i,
  /\b(?:-webkit-)?image-set\s*\(|\bimage\s*\(|\bcross-fade\s*\(|\belement\s*\(/i,
  new RegExp(`\\s${P}(?:src|srcset|action|formaction|data|codebase|background|poster|ping|lowsrc|dynsrc)\\s*=`, "i"),
  new RegExp(`<\\s*${P}(?:set|animate\\w*)\\b[^>]*\\battributeName\\s*=\\s*["']?\\s*${P}href\\b`, "i"),
  new RegExp(`<\\s*${P}(?:set|animate\\w*)\\b[^>]*\\b(?:to|from|by|values)\\s*=\\s*("[^"]*:|'[^']*:)`, "i"),
  /href\s*=\s*["']?\s*(?!#)[^"'\s>]/i,
  /url\(\s*["']?\s*(?!#)[^)"'\s]/i,
  /<\?(?!xml\s)/i,
];

// sanitizeSvg(text) -> { ok: true, svg } | { ok: false, error }
export function sanitizeSvg(text) {
  let s = String(text ?? "");
  if (!/<svg[\s>]/i.test(s)) return { ok: false, error: "not an SVG document" };
  s = s.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, "")
    .replace(new RegExp(`<\\s*${P}script\\b[\\s\\S]*?<\\s*\\/\\s*${P}script\\s*>`, "gi"), "")
    .replace(new RegExp(`<\\s*${P}script\\b[^>]*\\/>`, "gi"), "")
    .replace(new RegExp(`<\\s*${P}foreignObject\\b[\\s\\S]*?<\\s*\\/\\s*${P}foreignObject\\s*>`, "gi"), "")
    .replace(new RegExp(`<\\s*${P}foreignObject\\b[^>]*\\/>`, "gi"), "")
    .replace(new RegExp(`\\s+${P}on[a-z]+\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, "gi"), "")
    .replace(new RegExp(`\\s+${P}href\\s*=\\s*("(?!#)[^"]*"|'(?!#)[^']*'|(?!["'#])[^\\s>]+)`, "gi"), "")
    .replace(/url\(\s*(["']?)\s*(?!#)[^)]*\1\s*\)/gi, "none")
    .replace(/@import[^;]*;?/gi, "");
  s = s.trim();
  for (const re of SVG_FORBIDDEN) if (re.test(s)) return { ok: false, error: "the SVG still holds a script, an event attribute or an external reference" };
  return { ok: true, svg: s };
}

export async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function b64Bytes(b64) {
  const t = String(b64 ?? "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t) || t.length % 4 !== 0) return null;
  try {
    const s = atob(t);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// D1 returns a BLOB as an ArrayBuffer (or, in older runtimes, an array of numbers); node:sqlite as a Uint8Array.
export function blobBytes(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (Array.isArray(v)) return Uint8Array.from(v);
  return null;
}

// validateLogo(body) -> { ok: true, row } | { ok: false, error }. body: { entity_key, mime, data_base64, fit, bg, kind?,
// source_url? }. row: { entity_key, mime, bytes, sha256, fit, bg, kind, source_url }.
export async function validateLogo(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const key = String(b.entity_key ?? "");
  if (!LOGO_KEY_RE.test(key)) return { ok: false, error: "entity_key must be 1-64 letters, digits, '_', '-' or '.'" };
  const mime = String(b.mime ?? "");
  if (mime !== MIME_PNG && mime !== MIME_SVG) return { ok: false, error: `mime must be ${MIME_PNG} or ${MIME_SVG}` };
  const fit = String(b.fit ?? "mark");
  if (!FITS.includes(fit)) return { ok: false, error: `fit must be one of ${FITS.join(", ")}` };
  const bg = String(b.bg ?? "any");
  if (!BGS.includes(bg)) return { ok: false, error: `bg must be one of ${BGS.join(", ")}` };
  const kind = String(b.kind ?? "logo");
  if (!KINDS.includes(kind)) return { ok: false, error: `kind must be one of ${KINDS.join(", ")}` };
  const source = b.source_url == null || b.source_url === "" ? null : String(b.source_url);
  if (source !== null && (source.length > 2000 || !/^https:\/\//i.test(source))) return { ok: false, error: "source_url must be an https URL of at most 2000 characters" };
  let bytes = b64Bytes(b.data_base64);
  if (!bytes || !bytes.length) return { ok: false, error: "data_base64 must be the file in base64" };
  if (mime === MIME_PNG) {
    if (!isPng(bytes)) return { ok: false, error: "the data is not a PNG" };
  } else {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return { ok: false, error: "the SVG is not UTF-8 text" }; }
    const clean = sanitizeSvg(text);
    if (!clean.ok) return clean;
    bytes = new TextEncoder().encode(clean.svg);
  }
  if (bytes.length > MAX_BYTES[mime]) return { ok: false, error: `the ${mime === MIME_PNG ? "PNG" : "SVG"} is over ${MAX_BYTES[mime] / 1024} KB` };
  return { ok: true, row: { entity_key: key, mime, bytes, sha256: await sha256Hex(bytes), fit, bg, kind, source_url: source } };
}
