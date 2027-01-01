// Phase 3 PR-PA2: the public install files under /s/ (S15) and the generated
// icon module (S16). No auth, no data, never a cookie; a fixed allow-list.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadWorkerModule, pfetch, sessionEnv, sessionCookie } from "./helpers/portal.js";
import { hookJsonImports } from "./helpers/worker-env.js";

// portal-html.js's holding label reads covered.json: direct imports of the portal modules need the hook.
hookJsonImports();
import { ICONS, ICON_COLOR, MARK } from "../worker/src/portal-icons.generated.js";

const { worker } = await loadWorkerModule();

test("S15: the manifest and icons are public, typed, cached and cookie-free; anything else under /s/ is 404", async () => {
  const env = sessionEnv();
  const cookie = await sessionCookie(env);
  const m = await pfetch(worker, env, "/s/manifest.webmanifest");
  assert.equal(m.status, 200);
  assert.equal(m.headers.get("content-type"), "application/manifest+json");
  assert.equal(m.headers.get("cache-control"), "public, max-age=86400");
  assert.equal(m.headers.get("x-content-type-options"), "nosniff");
  const man = JSON.parse(m.text);
  assert.equal(man.start_url, "/p/coverage?src=home", "the home-screen app opens on the first tab");
  assert.equal(man.scope, "/p/");
  assert.equal(man.id, "/p/");
  assert.equal(man.display, "standalone");
  assert.equal(man.name, "Zenith");
  assert.deepEqual(man.icons.map((i) => i.sizes), ["192x192", "512x512", "512x512"]);
  assert.equal(man.icons[2].purpose, "maskable");
  const { LOOK_BG } = await import("../worker/src/portal-look-base.js");
  assert.deepEqual([man.background_color, man.theme_color, ICON_COLOR], [LOOK_BG, LOOK_BG, LOOK_BG], "the app opens on the newer look's page colour");
  const urls = [...man.icons.map((i) => i.src), "/s/icon-180.png"];
  for (const u of urls) {
    const name = /^\/s\/(icon-[a-z0-9-]+\.png)/.exec(u)[1];
    if (u.includes("?v=")) assert.equal(u, `/s/${name}?v=${ICONS[name].sha8}`);
    const r = await worker.fetch(new Request(`https://zenith.example.com${u}`), env);
    assert.equal(r.status, 200, u);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.equal(r.headers.get("cache-control"), "public, max-age=604800, immutable");
    assert.equal(r.headers.get("set-cookie"), null);
    const b = Buffer.from(await r.arrayBuffer());
    assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${u}: PNG signature`);
    assert.equal(b.subarray(12, 16).toString("latin1"), "IHDR");
    const size = Number(/(\d+)\.png/.exec(name)[1]);
    assert.equal(b.readUInt32BE(16), size, `${u}: width`);
    assert.equal(b.readUInt32BE(20), size, `${u}: height`);
  }
  const head = await pfetch(worker, env, "/s/icon-192.png", { method: "HEAD" });
  assert.equal(head.status, 200);
  for (const p of ["/s/sw.js", "/s/x", "/s/portal-auth.js", "/s/covered.json", "/s/", "/s/manifest.webmanifest/", "/s/ICON-180.png"]) {
    const r = await pfetch(worker, env, p, { cookie });
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get("set-cookie"), null, p);
  }
  const post = await pfetch(worker, env, "/s/manifest.webmanifest", { method: "POST", cookie });
  assert.equal(post.status, 405);
  for (const p of ["/s/manifest.webmanifest", "/s/icon-512.png"]) {
    assert.equal((await pfetch(worker, env, p, { cookie })).headers.get("set-cookie"), null, `${p} with a cookie`);
  }
  // /s/../p/today normalises to /p/today and still needs the gate.
  const up = await pfetch(worker, env, "/s/../p/today");
  assert.equal(up.status, 303);
  assert.equal(up.headers.get("location"), "/p/login");
});

test("S16: the committed icon module matches a fresh build (gen-portal-icons --check)", () => {
  const script = fileURLToPath(new URL("../scripts/gen-portal-icons.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [script, "--check"], { encoding: "utf8" });
  assert.match(out, /up to date/);
  for (const [name, icon] of Object.entries(ICONS)) {
    assert.match(icon.sha8, /^[0-9a-f]{8}$/, name);
    assert.ok(icon.b64.length > 100, name);
  }
});

test("S17: every page head links the browser-tab icon once in each size, after the home-screen icon, and each is a public PNG of its size", async () => {
  const { page } = await import("../worker/src/portal-shell.js");
  for (const args of [{ title: "T", body: "b", nonce: "n", mode: "session" }, { title: "T", body: "b", nonce: "n", mode: "" }, { title: "T", body: "b", nonce: "n", bare: true }]) {
    const html = page(args);
    const touch = `<link rel="apple-touch-icon" href="/s/icon-180.png?v=${ICONS["icon-180.png"].sha8}">`;
    assert.equal(html.split(touch).length, 2, "one home-screen icon link, versioned by the file hash");
    assert.equal(html.split('<link rel="icon"').length, 5, "four sizes, no other");
    for (const n of [16, 24, 32, 48]) {
      const fav = `<link rel="icon" type="image/png" sizes="${n}x${n}" href="/s/icon-${n}.png?v=${ICONS[`icon-${n}.png`].sha8}">`;
      assert.equal(html.split(fav).length, 2, `one link of ${n} px`);
      assert.ok(html.indexOf(touch) < html.indexOf(fav), "after the home-screen icon");
    }
  }
  const env = sessionEnv();
  for (const n of [16, 24, 32, 48]) {
    const r = await pfetch(worker, env, `/s/icon-${n}.png`);
    assert.deepEqual([r.status, r.headers.get("content-type"), ICONS[`icon-${n}.png`].size], [200, "image/png", n]);
  }
  for (const [name, icon] of Object.entries(ICONS)) {
    const b = Buffer.from(icon.b64, "base64");
    assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [icon.size, icon.size], name);
  }
});

test("the icon files hold a picture and nothing else: no text, date or other metadata, and no see-through part but round the browser tab's (a phone fills one with a colour of its own)", () => {
  for (const [name, icon] of Object.entries(ICONS)) {
    const b = Buffer.from(icon.b64, "base64"), kinds = new Set();
    for (let at = 8; at < b.length; at += 12 + b.readUInt32BE(at)) kinds.add(b.toString("latin1", at + 4, at + 8));
    assert.deepEqual([...kinds], ["IHDR", "IDAT", "IEND"], name);
    assert.equal(b[25], icon.size < 100 ? 6 : 2, `${name}: colour, with transparency only for the browser tab`);
  }
});

test("the mark's two files are public under /s/ with no session, typed, kept for as long as the icons, and byte for byte the committed ones", async () => {
  const env = sessionEnv();
  for (const [key, type] of [["turn", "image/webp"], ["still", "image/png"]]) {
    const m = MARK[key], file = readFileSync(new URL(`../worker/assets/icons/${m.name}`, import.meta.url));
    assert.equal(m.sha8, createHash("sha256").update(file).digest("hex").slice(0, 8), m.name);
    const r = await worker.fetch(new Request(`https://zenith.example.com/s/${m.name}?v=${m.sha8}`), env);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), type);
    assert.equal(r.headers.get("cache-control"), "public, max-age=604800, immutable");
    assert.equal(r.headers.get("set-cookie"), null);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(file), m.name);
  }
});
