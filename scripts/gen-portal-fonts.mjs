// The portal's self-hosted fonts, built into worker/src/portal-icons.generated.js (by scripts/gen-portal-icons.mjs,
// which calls fontModuleLines here, so the portal shell imports no new module) from the committed WOFF2 files in
// worker/assets/fonts/ (Eclipse: Inter for text, Inter Tight for headings; both SIL Open Font License 1.1, whose
// text must sit next to them as worker/assets/fonts/OFL.txt). The module holds each file as base64 with the first 8
// hex of its SHA-256 (the ?v= cache key) and the @font-face rules the portal shell puts first in its style sheet;
// the files are served from /s/fonts/<name> (portal-static.js, immutable). No third-party font host is asked at
// runtime. With no font file present the module is empty and every portal page keeps its bytes (system UI face).
// The expected files are the variable Latin subsets (one file per family covers every weight):
//   inter-latin-var.woff2        Inter, weights 100-900
//   inter-tight-latin-var.woff2  Inter Tight, weights 100-900
// After adding or replacing a font file: node scripts/gen-portal-icons.mjs (then --check is green again).
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SRC = join(root, "worker", "assets", "fonts");

// [file, family, weight range]
export const FACES = [
  ["inter-latin-var.woff2", "Inter", "100 900"],
  ["inter-tight-latin-var.woff2", "Inter Tight", "100 900"],
];
// The Latin subset's range (as Google Fonts serves it), so a glyph outside it falls back to the system face.
const LATIN = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const WOFF2_SIG = Buffer.from("wOF2", "ascii");
export const MAX_FONT = 200_000;

// fontModuleLines(dir) -> the lines gen-portal-icons.mjs appends to portal-icons.generated.js: FONTS (name -> family,
// sha8, b64) and FONT_CSS (the @font-face rules). Both empty when no font file is present.
export function fontModuleLines(dir = SRC) {
  const fonts = [];
  for (const [name, family, weight] of FACES) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path);
    if (!bytes.subarray(0, 4).equals(WOFF2_SIG)) throw new Error(`${name}: not a WOFF2 file`);
    if (bytes.length > MAX_FONT) throw new Error(`${name}: ${bytes.length} bytes, over ${MAX_FONT} (use the Latin subset)`);
    fonts.push({ name, family, weight, bytes, sha8: createHash("sha256").update(bytes).digest("hex").slice(0, 8) });
  }
  if (fonts.length) {
    const lic = join(dir, "OFL.txt");
    if (!existsSync(lic) || !/SIL OPEN FONT LICENSE/i.test(readFileSync(lic, "utf8"))) throw new Error("worker/assets/fonts/OFL.txt (the SIL Open Font License text) must sit next to the fonts");
  }
  const css = fonts.map((f) => `@font-face{font-family:'${f.family}';font-style:normal;font-weight:${f.weight};font-display:swap;src:url(/s/fonts/${f.name}?v=${f.sha8}) format('woff2');unicode-range:${LATIN}}`).join("");
  return [
    "// The self-hosted fonts (WOFF2, base64, SIL OFL 1.1; scripts/gen-portal-fonts.mjs from worker/assets/fonts/) and their",
    "// rules. Empty when no font file is committed: the portal then uses the system UI face.",
    "export const FONTS = Object.freeze({",
    ...fonts.map((f) => `  ${JSON.stringify(f.name)}: { family: ${JSON.stringify(f.family)}, sha8: ${JSON.stringify(f.sha8)}, b64: ${JSON.stringify(f.bytes.toString("base64"))} },`),
    "});",
    `export const FONT_CSS = ${JSON.stringify(css)};`,
  ];
}
