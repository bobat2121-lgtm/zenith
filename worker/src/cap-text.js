// The most of a text that is stored. chars are code points: at most TEXT_MAX_CHARS of them and TEXT_MAX_BYTES UTF-8 bytes
// (truncated 1 when cut; full_chars before the cap). Imports nothing.
export const TEXT_MAX_CHARS = 250_000;
export const TEXT_MAX_BYTES = 1_000_000;
export function capText(full) {
  let chars = 0, bytes = 0, end = 0, cut = false;
  for (const ch of full) {
    const cp = ch.codePointAt(0);
    const b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (chars + 1 > TEXT_MAX_CHARS || bytes + b > TEXT_MAX_BYTES) { cut = true; break; }
    chars++; bytes += b; end += ch.length;
  }
  let fullChars = chars;
  if (cut) { fullChars = 0; for (const _ of full) fullChars++; } // eslint-disable-line no-unused-vars
  return { text: full.slice(0, end), chars, bytes, full_chars: fullChars, truncated: cut ? 1 : 0 };
}
