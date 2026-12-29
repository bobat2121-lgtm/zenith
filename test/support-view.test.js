// The view-only support visit through the sign-in gate (portal-gate.js contract, portal-notice.js), in the main Zenith and
// in a private copy, both behind one public address: every page opens with its bar, no write runs, nothing is stored. And
// what the gate sends through works for an analyst at that address: Add news with a large PDF, the origin check, /p/login.
// Made-up values only: example.com hosts, usr_/wsp_ ids of made-up characters.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { lookSite, NOW } from "./helpers/look-site.js";
import { builtCopy, copyDbs, dropTemp, FAKE_TOKENS, loadBuilt, varsOf } from "./helpers/copies.js";
import { caught, changedTables, ctxOf, snapshot, vapidKeys } from "./helpers/isolation.js";

hookJsonImports();
const PUBLIC = "https://zenith.example.com"; // the gate's address, the same for every Zenith
const PROPS = { client: "zenith-gate" };
const HOME_WS = "wsp_0000000000000a01", COPY_WS = "wsp_0000000000000a02";
const ANALYST = { user_id: "usr_0000000000000b01", role: "analyst", read_only: false };
const SUPPORT = { user_id: "usr_0000000000000c01", role: "support", read_only: true };

// zenith: { name, env, dbs, ws, call(request, principal) } as the entrypoint would run it.
const zeniths = [];
const NO_ITEM = "/p/item?kind=coverage&id=1";
before(async () => {
  const main = await import("../worker/src/index.js"), mainGate = await import("../worker/src/portal-gate.js"), { ROUTES } = await import("../worker/src/portal.js");
  const site = lookSite(main.default, { TENANT_ID: HOME_WS, LOOK: "on", LABEL_REMOVE: "on", ...await vapidKeys(), PUSH_ENABLED: "1" });
  const b = await builtCopy("a00", { empty: true }), { imp } = await loadBuilt(b.dir);
  const env = { ...varsOf(b.dir), ...FAKE_TOKENS, ...copyDbs("a00"), ...await vapidKeys(), PUSH_ENABLED: "1", TENANT_ID: COPY_WS };
  const index = await imp("index.js"), gate = await imp("portal-gate.js");
  const zenith = (name, ws, zEnv, { gatePortal }, { portalRequest }, pages) => ({ name, ws, env: zEnv, dbs: { DB: zEnv.DB, NEWS: zEnv.NEWS }, pages, routes: ROUTES,
    async call(request, principal) {
      const ctx = ctxOf();
      const r = await caught(async () => { const res = await gatePortal(request, principal, { env: zEnv, props: PROPS, run: (q, p) => portalRequest(q, zEnv, ctx, p) }); await ctx.settled(); return res; });
      return r.out;
    } });
  const { pair, missing, ...pages } = site.pages; // eslint-disable-line no-unused-vars
  zeniths.push(zenith("main", HOME_WS, site.env, mainGate, main, Object.values(pages)),
    zenith("copy", COPY_WS, env, gate, index, ["/p/coverage", "/p/coverage?mode=latest", "/p/aux", "/p/today", "/p/c", "/p/competitors", "/p/industry", "/p/rare", "/p/search", "/p/search?q=port", "/p/brief", "/p/archive", "/p/alerts", "/p/ask"]));
});
after(dropTemp);

const as = (z, who, over = {}) => ({ ...who, workspace_id: z.ws, ...over });
// The gate's request: on its public address, the visitor's Origin kept, no cookie.
const ask = (path, { method = "GET", headers = {}, body } = {}) => new Request(`${PUBLIC}${path}`, { method, body, headers: { ...(method === "GET" || method === "HEAD" ? {} : { origin: PUBLIC }), ...headers } });
const FORM = { "content-type": "application/x-www-form-urlencoded", accept: "text/html,application/xhtml+xml" };
const quietDate = async (fn) => { const real = Date.now; Date.now = () => NOW; try { return await fn(); } finally { Date.now = real; } };

test("support: every page opens with the bar, and neither a page nor its count writes a row", () => quietDate(async () => {
  for (const z of zeniths) {
    const was = snapshot(z.dbs);
    for (const path of [...z.pages, "/p/nothing-here", NO_ITEM.replace("id=1", "id=999999"), "/p?x=1"]) {
      const r = await z.call(ask(path), as(z, SUPPORT)), text = await r.text();
      if (path === "/p?x=1") { assert.equal(r.status, 302); continue; }
      assert.equal(r.status, /nothing-here|999999/.test(path) ? 404 : 200, `${z.name} ${path}`);
      assert.equal(text.match(/data-view-only="support"/g)?.length, 1, `${z.name} ${path}`);
      assert.match(text, /<b>View only: support<\/b><span>(Main Zenith|Zenith a00)<\/span><div><a href="\/support">Choose a Zenith<\/a><form method="post" action="\/logout"><button type="submit">Sign out<\/button><\/form><\/div>/, `${z.name} ${path}`);
      assert.equal((await z.call(ask(path, { method: "HEAD" }), as(z, SUPPORT))).status, r.status);
    }
    assert.deepEqual(changedTables(was, snapshot(z.dbs)), [], z.name);
    // The same page as the analyst has it, with no bar, and counted.
    const own = await z.call(ask("/p/coverage"), as(z, ANALYST));
    assert.doesNotMatch(await own.text(), /data-view-only/);
    assert.deepEqual(changedTables(was, snapshot(z.dbs)), ["core.portal_views"], z.name);
  }
}));

test("support: every write is refused with a plain sentence before the portal runs, in any form", () => quietDate(async () => {
  for (const z of zeniths) {
    const was = snapshot(z.dbs);
    const paths = [...new Set(z.routes.filter((r) => r.method === "POST").map((r) => r.path)), "/p/coverage", "/p/nothing-here"];
    for (const path of paths) for (const method of path === "/p/coverage" ? ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"] : ["POST"]) {
      const j = await z.call(ask(path, { method, headers: { "content-type": "application/json" }, body: "{}" }), as(z, SUPPORT));
      assert.deepEqual([j.status, await j.json()], [403, { error: "View only: support. Nothing was saved, sent or changed." }], `${z.name} ${method} ${path}`);
      const f = await z.call(ask(path, { method, headers: FORM, body: "item_id=1&label=high" }), as(z, SUPPORT)), page = await f.text();
      assert.equal(f.status, 403, path);
      assert.match(page, /<p>View only: support\. Nothing was saved, sent or changed\.<\/p>/);
      assert.match(page, /data-view-only="support"/);
    }
    assert.deepEqual(changedTables(was, snapshot(z.dbs)), [], z.name);
  }
}));

test("support: a phone-alert address answers nothing, and the alerts page holds no key, no button and no script for them", () => quietDate(async () => {
  for (const z of zeniths) {
    assert.equal((await z.call(ask("/p/api/push/key"), as(z, ANALYST))).status, 200, z.name);
    const key = await z.call(ask("/p/api/push/key"), as(z, SUPPORT));
    assert.equal(key.status, 403);
    assert.ok(!(await key.text()).includes(z.env.VAPID_PUBLIC_KEY));
    const page = await (await z.call(ask("/p/alerts"), as(z, SUPPORT))).text();
    assert.ok(!page.includes(z.env.VAPID_PUBLIC_KEY));
    assert.doesNotMatch(page, /<(?:section|button|input)[^>]*data-(?:push|pref)/);
    assert.match(page, /on the analyst’s own phone or browser/);
    assert.match(await (await z.call(ask("/p/alerts"), as(z, ANALYST))).text(), /<section class="alerts" data-push-settings/);
  }
}));

test("the principal: support only with read_only true; an unknown role, a mark of a visit on another role, or another workspace opens nothing", async () => {
  const { gatePrincipal } = await import("../worker/src/portal-gate.js");
  const env = { TENANT_ID: HOME_WS }, z = zeniths[0];
  assert.deepEqual({ ...gatePrincipal({ ...as(z, SUPPORT), expires: "x" }, env) }, as(z, SUPPORT));
  const bad = [as(z, SUPPORT, { read_only: false }), as(z, SUPPORT, { read_only: undefined }), as(z, SUPPORT, { read_only: 1 }), as(z, SUPPORT, { role: "Support" }), as(z, SUPPORT, { role: "viewer" }),
    as(z, SUPPORT, { role: ["support"] }), as(z, SUPPORT, { role: undefined }), as(z, SUPPORT, { role: "platform_admin" }), as(z, SUPPORT, { workspace_id: COPY_WS }),
    as(z, ANALYST, { support: true }), as(z, ANALYST, { view_only: true }), as(z, ANALYST, { visit: "v1" }), as(z, ANALYST, { role: "workspace_admin", support: "yes" })];
  for (const p of bad) {
    assert.equal(gatePrincipal(p, env), null, JSON.stringify(p));
    assert.equal((await z.call(ask("/p/coverage"), p)).status, 403, JSON.stringify(p));
  }
  assert.ok(gatePrincipal(as(z, ANALYST, { support: false }), env));
});

test("the second wall: the portal itself refuses a write, a device and an unknown role, whoever hands it the principal", async () => {
  const { portalRequest } = await import("../worker/src/index.js");
  const { principalFor } = await import("../worker/src/portal-auth.js");
  const z = zeniths[0], run = (req, p) => portalRequest(req, z.env, ctxOf(), p);
  const was = snapshot(z.dbs), json = { "content-type": "application/json" };
  assert.equal((await run(ask("/p/api/feedback", { method: "POST", headers: json, body: "{}" }), as(z, SUPPORT))).status, 403);
  assert.equal((await run(ask("/p/api/push/key"), as(z, SUPPORT))).status, 403);
  assert.equal((await run(ask("/p/coverage"), as(z, ANALYST, { role: "viewer" }))).status, 403);
  assert.equal(principalFor({ ok: true, via: "gate", principal: as(z, SUPPORT) }), null, "a visitor owns no device");
  assert.deepEqual(changedTables(was, snapshot(z.dbs)), []);
});

test("a store outage: the analyst reads, and a form gets the reason as a page, a script as JSON", async () => {
  const z = zeniths[0], down = as(z, ANALYST, { read_only: true });
  const page = await z.call(ask("/p/coverage"), down);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /data-view-only/);
  const f = await z.call(ask("/p/api/ask", { method: "POST", headers: FORM, body: "kind=miss" }), down);
  assert.equal(f.status, 503);
  assert.match(await f.text(), /<p>Read only for now: the sign-in store cannot be reached\.<\/p>/);
  const j = await z.call(ask("/p/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), down);
  assert.deepEqual([j.status, await j.json()], [503, { error: "read only for now: the sign-in store cannot be reached" }]);
});

// A message with a file of about 10 MB, as the browser sends it and the gate passes it on: whole, with its two content headers.
async function message(bytes, over = {}) {
  const f = new FormData();
  f.set("kind", "miss"); f.set("message", "https://news.example.com/port-robots The port’s first robots. I would rate this 75."); f.set("input", "Example port orders robots\n\nThe port bought four robots.");
  f.set("pdf", new File([bytes], "a.pdf", { type: "application/pdf" }));
  const r = new Response(f), body = new Uint8Array(await r.arrayBuffer());
  return ask("/p/api/ask", { method: "POST", body, headers: { "content-type": r.headers.get("content-type"), "content-length": String(body.length), accept: "text/html", ...over } });
}
test("Add news at the gate's address: a PDF of 10 MB is taken, and one without its length or from another origin is refused", async () => {
  const pdf = new Uint8Array(10 * 1024 * 1024 - 1000).fill(32); // no PDF inside: it is read, found unreadable, and the request stays
  pdf.set(new TextEncoder().encode("%PDF-1.4\n"));
  for (const z of zeniths) {
    const n = () => z.dbs.DB.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, was = n();
    const r = await z.call(await message(pdf), as(z, ANALYST));
    assert.equal(r.status, 303, `${z.name} ${(await r.clone().text()).slice(0, 300)}`);
    assert.match(r.headers.get("location"), /^\/p\/ask\?r=\d+$/, "a path, so the browser stays at the gate's address");
    assert.equal(n(), was + 1);
    assert.equal((await z.call(await message(pdf, { "content-length": "" }), as(z, ANALYST))).status, 413, "the gate must keep content-length");
    assert.equal((await z.call(await message(pdf, { origin: "https://zn-0a0b0c0d0e0f.example.workers.dev" }), as(z, ANALYST))).status, 403);
    assert.equal((await z.call(await message(pdf), as(z, SUPPORT))).status, 403);
    assert.equal(n(), was + 1);
  }
});

test("the phone app's files and the old sign-in paths at the gate's address", async () => {
  for (const z of zeniths) {
    for (const path of ["/s/manifest.webmanifest", "/s/sw.js"]) assert.equal((await z.call(ask(path), null)).status, 200, `${z.name} ${path}`);
    const m = await (await z.call(ask("/s/manifest.webmanifest"), null)).json();
    assert.ok(String(m.start_url).startsWith("/p/") && String(m.scope).startsWith("/"), "paths, so the app belongs to the address it was installed from");
    const login = await z.call(ask("/p/login"), as(z, ANALYST));
    assert.deepEqual([login.status, login.headers.get("location")], [302, "/p/coverage"]);
    assert.equal((await z.call(ask("/p/login", { method: "POST", headers: FORM, body: "code=ABCDEFGHIJ" }), as(z, ANALYST))).status, 404);
    const foot = await (await z.call(ask("/p/alerts"), as(z, ANALYST))).text();
    assert.match(foot, /<form method="post" action="\/logout">/);
    assert.match(foot, /<a href="\/account">/);
    const logo = await z.call(ask("/p/logo"), as(z, SUPPORT));
    assert.equal(logo.headers.get("cache-control"), "no-store");
  }
});
