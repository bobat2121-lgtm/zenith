// Eclipse logos ("profile pictures"): migration 0047 (table logos), POST /v1/admin/logo (logo-admin.js) and the
// portal's GET /p/logo and /p/logo/<key> (portal-logo.js). Synthetic images only: a generated 1x1 PNG and small SVGs.
//  LG-1  The admin route is admin only (no token 401, grader and app 403) and writes the logos table and one audit row.
//  LG-2  Validation: the key, the type, the fit and background words, the PNG signature, the size caps (64 KB PNG,
//        24 KB SVG; the table's CHECK holds them too), https source only.
//  LG-3  SVGs are sanitised at upload: no script, no foreignObject, no event attribute, no external reference.
//  LG-3b Under any prefix too; HTML and embedding elements, the XHTML namespace, character references, CSS escapes,
//        image-set() and animations of a link are refused.
//  LG-4  The portal routes sit behind the session; the index is one bounded read; the image is cached immutable only
//        with its own ?v=<sha8>; an SVG carries a CSP that runs and loads nothing; an unknown key is 404; no table
//        (before the migration) answers an empty index.
//  LG-5  The cards name the logo key (data-logo) and draw the monogram or the type glyph underneath; no logo bytes,
//        manifest or plans file is in the repository.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { loadWorkerModule, sessionEnv, sessionCookie, pfetch, TOKENS, ORIGIN, newDb, spyDb } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const L = await imp("logo-store.js");
const H = await imp("portal-html.js");

// A valid 1x1 PNG built here (synthetic).
function png(extra = 0) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255])))];
  if (extra) parts.push(chunk("tEXt", Buffer.alloc(extra, 0x61)));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/><use href="#g"/></svg>';
const admin = (body, token = TOKENS.ADMIN_TOKEN) => worker.fetch(new Request(`${ORIGIN}/v1/admin/logo`, { method: "POST",
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), { ...ENV });
let ENV = sessionEnv();
const body = (over = {}) => ({ entity_key: "TST", mime: "image/png", data_base64: png().toString("base64"), fit: "mark", bg: "self", kind: "logo",
  source_url: "https://example.com/logo.png", ...over });

test("LG-1: admin only; one row in logos and one audit row with the size and hash, never the bytes", async () => {
  ENV = sessionEnv();
  assert.equal((await admin(body(), null)).status, 401);
  assert.equal((await admin(body(), TOKENS.GRADER_TOKEN)).status, 403);
  assert.equal((await admin(body(), TOKENS.APP_TOKEN)).status, 403);
  const r = await admin(body());
  assert.equal(r.status, 200);
  const j = await r.json();
  const row = ENV.DB.db.prepare("SELECT entity_key, mime, length(bytes) AS n, sha256, fit, bg, kind, source_url, approved_at, updated_at FROM logos").get();
  assert.deepEqual({ ...row, approved_at: Boolean(row.approved_at), updated_at: Boolean(row.updated_at) },
    { entity_key: "TST", mime: "image/png", n: png().length, sha256: row.sha256, fit: "mark", bg: "self", kind: "logo", source_url: "https://example.com/logo.png", approved_at: true, updated_at: true });
  assert.deepEqual(j, { ok: true, entity_key: "TST", mime: "image/png", bytes: png().length, v: row.sha256.slice(0, 8) });
  const audit = ENV.DB.db.prepare("SELECT action, target_kind, target_id, after_json FROM audit_log").all();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "logo_upload");
  assert.deepEqual(JSON.parse(audit[0].after_json), { mime: "image/png", bytes: png().length, sha256: row.sha256, fit: "mark", bg: "self", kind: "logo" });
  // An upsert keeps the first approval time.
  const first = ENV.DB.db.prepare("SELECT approved_at FROM logos").get().approved_at;
  assert.equal((await admin(body({ fit: "cover" }))).status, 200);
  assert.equal(ENV.DB.db.prepare("SELECT COUNT(*) AS n FROM logos").get().n, 1);
  assert.equal(ENV.DB.db.prepare("SELECT approved_at, fit FROM logos").get().approved_at, first);
});

test("LG-2: validation, the size caps (route and table) and https sources", async () => {
  ENV = sessionEnv();
  const bad = [
    [{ entity_key: "bad key!" }, /entity_key/], [{ entity_key: "x".repeat(65) }, /entity_key/], [{ mime: "image/jpeg" }, /mime/],
    [{ fit: "stretch" }, /fit/], [{ bg: "red" }, /bg/], [{ kind: "photo" }, /kind/], [{ source_url: "http://example.com/x.png" }, /source_url/],
    [{ data_base64: "not base64!!" }, /data_base64/], [{ data_base64: Buffer.from("GIF89a....").toString("base64") }, /not a PNG/],
    [{ data_base64: png(70_000).toString("base64") }, /over 64 KB/],
    [{ mime: "image/svg+xml", data_base64: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(7000)}</svg>`).toString("base64") }, /over 24 KB/],
    [{ mime: "image/svg+xml", data_base64: Buffer.from("<html>no svg</html>").toString("base64") }, /not an SVG/],
  ];
  for (const [over, re] of bad) {
    const r = await admin(body(over));
    assert.equal(r.status, 400, JSON.stringify(over).slice(0, 60));
    assert.match((await r.json()).error, re);
  }
  assert.equal(ENV.DB.db.prepare("SELECT COUNT(*) AS n FROM logos").get().n, 0, "nothing stored");
  assert.equal(L.MAX_BYTES["image/png"], 65_536);
  assert.equal(L.MAX_BYTES["image/svg+xml"], 24_576);
  const db = newDb().db;
  const ins = (mime, n) => db.prepare("INSERT INTO logos (entity_key, mime, bytes, sha256, fit, bg, kind, approved_at, updated_at) VALUES (?, ?, ?, ?, 'mark', 'any', 'logo', 'x', 'x')")
    .run(`k${n}`, mime, new Uint8Array(n), "0".repeat(64));
  assert.throws(() => ins("image/png", 65_537), /CHECK/);
  assert.throws(() => ins("image/svg+xml", 24_577), /CHECK/);
  assert.doesNotThrow(() => ins("image/png", 65_536));
  assert.throws(() => db.prepare("INSERT INTO logos (entity_key, mime, bytes, sha256, fit, bg, kind, approved_at, updated_at) VALUES ('t', 'image/png', 'text', ?, 'mark', 'any', 'logo', 'x', 'x')").run("0".repeat(64)), /CHECK/, "bytes must be a BLOB");
});

test("LG-3: SVGs are sanitised: no script, foreignObject, event attribute or external reference survives", async () => {
  const hostile = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)">'
    + '<script>alert(2)</script><script href="https://evil.example/x.js"/><foreignObject><div>x</div></foreignObject>'
    + '<image href="https://evil.example/a.png"/><use xlink:href="https://evil.example/s.svg#a"/><a href="javascript:alert(3)"><rect onclick="x()" width="1" height="1"/></a>'
    + '<style>@import url(https://evil.example/c.css); rect{fill:url(https://evil.example/f)}</style><rect style="fill:url(#g)" width="2" height="2"/><use href="#g"/></svg>';
  const r = L.sanitizeSvg(hostile);
  assert.equal(r.ok, true, r.error);
  for (const bad of [/<script/i, /foreignObject/i, /\son[a-z]+\s*=/i, /evil\.example/, /javascript:/i, /@import/i, /<!DOCTYPE|<!ENTITY/i]) assert.doesNotMatch(r.svg, bad, String(bad));
  assert.match(r.svg, /<use href="#g"\/>/, "a same-document reference stays");
  assert.match(r.svg, /fill:url\(#g\)/, "url(#id) stays");
  assert.deepEqual(L.sanitizeSvg(SVG), { ok: true, svg: SVG }, "a clean SVG is kept byte for byte");
  ENV = sessionEnv();
  const up = await admin(body({ entity_key: "synth_svg", mime: "image/svg+xml", data_base64: Buffer.from(hostile).toString("base64"), fit: "wordmark", bg: "light" }));
  assert.equal(up.status, 200);
  const stored = Buffer.from(ENV.DB.db.prepare("SELECT bytes FROM logos WHERE entity_key = 'synth_svg'").get().bytes).toString("utf8");
  assert.equal(stored, r.svg, "the sanitised text is what is stored");
});

test("LG-3b: prefixed elements, encoded schemes, CSS escapes and link animations are refused or stripped", async () => {
  const S = (inner, ns = "") => `<svg xmlns="http://www.w3.org/2000/svg"${ns}>${inner}</svg>`;
  // Stripped (the whole element goes), whatever the prefix.
  for (const svg of [
    S("<s:script>alert(document.domain)</s:script><rect/>", ' xmlns:s="http://www.w3.org/2000/svg"'),
    S('<s:script href="https://evil.example/x.js"/><rect/>', ' xmlns:s="http://www.w3.org/2000/svg"'),
    S("<s:foreignObject><div>x</div></s:foreignObject><rect/>", ' xmlns:s="http://www.w3.org/2000/svg"'),
    S('<h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script><rect/>'),
    S('<rect s:onclick="x()"/>', ' xmlns:s="http://www.w3.org/2000/svg"'),
    S('<use x:href="https://evil.example/s.svg#a"/>', ' xmlns:x="http://www.w3.org/1999/xlink"'),
  ]) {
    const r = L.sanitizeSvg(svg);
    assert.equal(r.ok, true, `${svg}: ${r.error}`);
    assert.doesNotMatch(r.svg, /script|foreignObject|onclick|evil\.example/i, svg);
  }
  // Refused.
  const refused = [
    S('<h:iframe xmlns:h="http://www.w3.org/1999/xhtml" src="https://evil.example"/>'),
    S('<h:img xmlns:h="http://www.w3.org/1999/xhtml" src="https://evil.example/a.png"/>'),
    S('<x:img xmlns:x="urn:x" src="https://evil.example/a.png"/>'),
    S('<a href="#a"><set attributeName="href" to="javascript&#58;alert(1)"/></a>'),
    S('<a href="#a"><set attributeName="xlink:href" to="#b"/></a>'),
    S('<a href="#a"><animate attributeName="href" values="https://evil.example"/></a>'),
    S('<animate attributeName="fill" values="u:x"/>'),
    S('<style>@\\69mport "https://evil.example/c.css";</style>'),
    S('<style>rect{fill:u\\72l(https://evil.example/f)}</style>'),
    S('<style>rect{background:image-set("https://evil.example/f.png" 1x)}</style>'),
    S('<rect style="fill:-webkit-image-set(\'https://evil.example/f.png\' 1x)"/>'),
    S('<rect fill="&#x75;rl(https://evil.example/f)"/>'),
    S('<g xml:base="https://evil.example/"><use href="#a"/></g>'),
  ];
  for (const svg of refused) {
    const r = L.sanitizeSvg(svg);
    assert.equal(r.ok, false, svg);
    const up = await L.validateLogo({ entity_key: "synth_x", mime: "image/svg+xml", data_base64: Buffer.from(svg).toString("base64") });
    assert.equal(up.ok, false, `validateLogo: ${svg}`);
  }
  // Ordinary logos still pass byte for byte (gradients, clip paths, a style block, a same-document link, AT&amp;T text).
  const fine = S('<defs><clipPath id="c"><rect width="4" height="4"/></clipPath><style>.a{fill:#123}</style></defs><g clip-path="url(#c)"><path class="a" d="M0 0h4v4z"/></g><text>AT&amp;T</text><use href="#c"/>');
  assert.deepEqual(L.sanitizeSvg(fine), { ok: true, svg: fine });
});

test("LG-4: the portal routes: session only, one bounded index read, immutable only with its own ?v, SVG CSP, 404 and fail-open", async () => {
  ENV = sessionEnv();
  await admin(body());
  await admin(body({ entity_key: "synth_svg", mime: "image/svg+xml", data_base64: Buffer.from(SVG).toString("base64"), fit: "wordmark", bg: "light" }));
  const anon = await pfetch(worker, ENV, "/p/logo/TST");
  assert.equal(anon.status, 303, "the gate sends a signed-out visitor to sign in");
  assert.equal((await pfetch(worker, ENV, "/p/logo")).status, 303);
  const cookie = await sessionCookie(ENV);
  const spy = spyDb(ENV.DB);
  const idx = await pfetch(worker, { ...ENV, DB: spy }, "/p/logo", { cookie });
  assert.equal(idx.status, 200);
  assert.equal(idx.headers.get("cache-control"), "private, max-age=300");
  const j = JSON.parse(idx.text);
  const sha = ENV.DB.db.prepare("SELECT sha256 FROM logos WHERE entity_key = 'TST'").get().sha256;
  assert.deepEqual(j.logos.TST, { v: sha.slice(0, 8), fit: "mark", bg: "self" });
  assert.deepEqual(j.logos.synth_svg.fit, "wordmark");
  assert.deepEqual(spy.seen.filter((s) => /logos/.test(s)), ["SELECT entity_key, sha256, fit, bg FROM logos ORDER BY entity_key LIMIT 1000"]);
  const img = await worker.fetch(new Request(`${ORIGIN}/p/logo/TST?v=${sha.slice(0, 8)}`, { headers: { cookie } }), ENV);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(img.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(img.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), png());
  const stale = await worker.fetch(new Request(`${ORIGIN}/p/logo/TST?v=deadbeef`, { headers: { cookie } }), ENV);
  assert.equal(stale.headers.get("cache-control"), "private, max-age=300", "a stale version is not cached for a year");
  const svg = await worker.fetch(new Request(`${ORIGIN}/p/logo/synth_svg`, { headers: { cookie } }), ENV);
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(svg.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  for (const p of ["/p/logo/NOPE", "/p/logo/bad%20key", "/p/logo/a%2Fb"]) assert.equal((await pfetch(worker, ENV, p, { cookie })).status, 404, p);
  assert.equal((await pfetch(worker, ENV, "/p/logo/TST", { cookie, method: "POST", origin: ORIGIN, json: {} })).status, 405);
  // Before the migration: an empty index, not cached.
  const noTable = sessionEnv();
  noTable.DB.db.exec("DROP TABLE logos");
  const empty = await pfetch(worker, noTable, "/p/logo", { cookie: await sessionCookie(noTable) });
  assert.equal(empty.status, 200);
  assert.deepEqual(JSON.parse(empty.text), { logos: {} });
  assert.equal(empty.headers.get("cache-control"), "no-store");
  assert.equal((await admin(body())).status, 200);
});

test("LG-5: cards name the logo key over a monogram or a type glyph; no logo file, manifest or plans file is committed", () => {
  const cov = String(H.itemCard({ id: 1, ticker: "TST", title: "t", score: 80, band: "digest", source_key: "syn_tst" }, {}));
  assert.match(cov, /<span class="pic mono t\d" data-logo="TST">TST<\/span>/);
  const reg = String(H.itemCard({ id: 2, ticker: "TST", title: "t", score: 80, band: "digest", source_key: "fedreg_syn_rule" }, {}));
  assert.match(reg, /<span class="pic glyph"><svg[^>]*>/, "a regulation source draws the glyph");
  assert.match(reg, /<span class="co"><span class="pic mono t\d sm" data-logo="TST">TST<\/span><\/span>/, "with the company's small badge");
  const aux = String(H.itemCard({ id: 3, entity_name: "Synth Widget Co", entity_key: "syn_widget", status: "private", title: "t", score: 70, source_key: "syn_widget" }, { kind: "aux" }));
  assert.match(aux, /<span class="pic mono t\d" data-logo="syn_widget">SW<\/span>/);
  const media = String(H.itemCard({ id: 4, entity_name: "Synth Media", entity_key: "media_syn", status: "media", title: "t", score: 70, source_key: "ia_media_syn" }, { kind: "aux" }));
  assert.match(media, /<span class="pic glyph">/);
  assert.equal(H.tintOf("TST"), H.tintOf("TST"), "the tint is stable");
  assert.match(H.tintOf("ANY"), /^t\d$/);
  const ROOT = new URL("../", import.meta.url);
  const walk = (dir) => readdirSync(new URL(dir, ROOT), { withFileTypes: true }).flatMap((d) => (d.name === "node_modules" || d.name === ".git" ? []
    : d.isDirectory() ? walk(`${dir}${d.name}/`) : [`${dir}${d.name}`]));
  const files = walk("");
  assert.ok(!files.some((f) => /(^|\/)logos\//.test(f) || /manifest\.json$/.test(f) || /^plans\//.test(f)), "no logo folder, manifest or plans file in the repository");
  assert.ok(!files.some((f) => /\.(png|svg|jpe?g|webp)$/i.test(f) && !/^worker\/assets\/icons\/(?:icon|mark)-/.test(f) && !/^app\//.test(f)),
    "no image besides the app icons and Zenith's own mark");
  assert.ok(existsSync(new URL("worker/migrations/0047_logos.sql", ROOT)));
  assert.doesNotMatch(readFileSync(new URL("worker/migrations/0047_logos.sql", ROOT), "utf8"), /INSERT/i, "schema only, nothing seeded");
});
