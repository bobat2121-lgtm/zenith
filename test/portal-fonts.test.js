// Eclipse fonts: Inter and Inter Tight self-hosted as WOFF2 (SIL OFL 1.1) through scripts/gen-portal-fonts.mjs.
//  PF-1  The committed module (portal-icons.generated.js, so no new import) matches a fresh build (--check); with no font file it is empty and the shell and CSP
//        are the ones before fonts.
//  PF-2  fontModuleLines(): a synthetic WOFF2 per family gives one @font-face each (swap, the Latin range, /s/fonts/<name>?v=
//        <sha8>); a file that is not WOFF2, one over the cap, or fonts without OFL.txt next to them are refused.
//  PF-3  With fonts the CSP gains exactly font-src 'self'; no portal module names a third-party font host.
// Synthetic bytes only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { fontModuleLines, MAX_FONT } from "../scripts/gen-portal-fonts.mjs";
import { loadWorkerModule } from "./helpers/portal.js";

const { imp } = await loadWorkerModule();
const F = await imp("portal-icons.generated.js");
const S = await imp("portal-shell.js");
const ST = await imp("portal-static.js");

test("PF-1: the committed font module is a fresh build; empty, it changes nothing", () => {
  const script = fileURLToPath(new URL("../scripts/gen-portal-icons.mjs", import.meta.url));
  assert.match(execFileSync(process.execPath, [script, "--check"], { encoding: "utf8" }), /up to date/);
  if (Object.keys(F.FONTS).length === 0) {
    assert.equal(F.FONT_CSS, "");
    assert.equal(S.fontSrc(F.FONT_CSS), "");
    assert.doesNotMatch(S.PORTAL_CSP("n"), /font-src/);
    assert.ok(!Object.keys(ST.STATIC).some((k) => k.startsWith("/s/fonts/")));
  } else {
    assert.match(S.PORTAL_CSP("n"), /img-src 'self' data:; font-src 'self'; connect-src 'self'/);
    for (const [name, f] of Object.entries(F.FONTS)) {
      assert.ok(ST.STATIC[`/s/fonts/${name}`], name);
      assert.equal(ST.STATIC[`/s/fonts/${name}`].type, "font/woff2");
      assert.match(ST.STATIC[`/s/fonts/${name}`].cache, /immutable/);
      assert.ok(F.FONT_CSS.includes(`/s/fonts/${name}?v=${f.sha8}`), name);
    }
    assert.ok(S.page({ title: "T", body: "b", nonce: "n" }).includes(F.FONT_CSS), "the rules lead the style sheet");
  }
});

const css = (dir) => fontModuleLines(dir).find((l) => l.startsWith("export const FONT_CSS"));
test("PF-2: fontModuleLines() writes one @font-face per family and refuses non-WOFF2, oversize and unlicensed files", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenith-fonts-"));
  assert.equal(css(dir), 'export const FONT_CSS = "";', "no file: empty");
  const woff = (n) => Buffer.concat([Buffer.from("wOF2", "ascii"), Buffer.alloc(n, 7)]);
  writeFileSync(join(dir, "inter-latin-var.woff2"), woff(64));
  writeFileSync(join(dir, "inter-tight-latin-var.woff2"), woff(80));
  assert.throws(() => css(dir), /OFL\.txt/);
  writeFileSync(join(dir, "OFL.txt"), "Synthetic licence text.\nSIL OPEN FONT LICENSE Version 1.1\n");
  const out = css(dir);
  const sha8 = (n) => createHash("sha256").update(woff(n)).digest("hex").slice(0, 8);
  assert.ok(out.includes(`@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;font-display:swap;src:url(/s/fonts/inter-latin-var.woff2?v=${sha8(64)}) format('woff2');unicode-range:U+0000-00FF`));
  assert.ok(out.includes(`@font-face{font-family:'Inter Tight';font-style:normal;font-weight:100 900;font-display:swap;src:url(/s/fonts/inter-tight-latin-var.woff2?v=${sha8(80)})`));
  assert.equal(out.split("@font-face").length - 1, 2);
  writeFileSync(join(dir, "inter-latin-var.woff2"), Buffer.from("not a font"));
  assert.throws(() => css(dir), /not a WOFF2/);
  writeFileSync(join(dir, "inter-latin-var.woff2"), woff(MAX_FONT));
  assert.throws(() => css(dir), /over/);
});

test("PF-3: font-src only with fonts; no third-party font host in any portal module", () => {
  assert.equal(S.fontSrc("@font-face{}"), " font-src 'self';");
  const src = new URL("../worker/src/", import.meta.url);
  for (const f of readdirSync(src).filter((f) => f.endsWith(".js"))) {
    assert.doesNotMatch(readFileSync(new URL(f, src), "utf8"), /fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit|fonts\.bunny/, f);
  }
});
