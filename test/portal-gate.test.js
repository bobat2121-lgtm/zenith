// The portal behind the sign-in gate (portal-gate.js, gate-entry.js) and PORTAL_PUBLIC.
// The gate itself lives in the private platform repo; here the gate's call is made by hand, as the service binding
// would make it: handlePortal(request, principal) with the binding's props. Made-up values only: example.com and
// example.workers.dev hosts, syn-style store ids (usr_/wsp_ followed by 16 made-up characters), the ticker TST.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addItem, addGrade } from "./helpers/d1.js";
import { hookJsonImports } from "./helpers/worker-env.js";
import { hookCloudflareWorkers } from "./helpers/cloudflare-workers.js";
import { pfetch, sessionEnv, sessionCookie, ORIGIN } from "./helpers/portal.js";

hookJsonImports();
hookCloudflareWorkers();

const index = await import("../worker/src/index.js");
const worker = index.default;
const { gatePortal, gatePrincipal, gatePath, tenantId, publicPortalAnswer, publicPortalSwitch, GATE_CLIENT } = await import("../worker/src/portal-gate.js");
const { principalFor, whoForPortal } = await import("../worker/src/portal-auth.js");
const { viaOf } = await import("../worker/src/earnings-actions.js");
const { PortalEntry } = await import("../worker/src/gate-entry.js");
const { b64uEncode, pushActor, ACTOR_RE } = await import("../worker/src/push-routes.js");

const GATE = "https://zenith-gate.example.workers.dev";
const WS = "wsp_0000000000000a01";
const USER = "usr_0000000000000b01";
const PROPS = { client: GATE_CLIENT };
const P = (over = {}) => ({ user_id: USER, workspace_id: WS, role: "analyst", read_only: false, ...over });
const gateEnv = (extra = {}) => sessionEnv({ TENANT_ID: WS, ...extra });
const rowCount = (env, table) => env.DB.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

// The gate's request: rebuilt on the gate's address with the visitor's Origin kept, no cookie.
function gateReq(path, { method = "GET", json, origin = GATE, headers = {} } = {}) {
  const h = { ...headers };
  if (method !== "GET" && method !== "HEAD" && origin) h.origin = origin;
  if (json !== undefined) h["content-type"] = "application/json";
  return new Request(`${GATE}${path}`, { method, headers: h, body: json === undefined ? undefined : JSON.stringify(json) });
}
// handlePortal as the entrypoint runs it, with the real portal.
const viaGate = (env, req, principal, props = PROPS) => gatePortal(req, principal, { env, props, run: (r, p) => index.portalRequest(r, env, null, p) });

test("dark until TENANT_ID is set, and only for the gate client's binding", async () => {
  const env = sessionEnv();
  assert.equal((await viaGate(env, gateReq("/p/coverage"), P())).status, 404, "no TENANT_ID");
  assert.equal((await viaGate(sessionEnv({ TENANT_ID: "owner" }), gateReq("/p/coverage"), P())).status, 404, "a TENANT_ID that is not a workspace id");
  const e2 = gateEnv();
  for (const props of [undefined, null, {}, { client: "zenith-gate-x" }, { client: "smelter" }]) {
    const r = await gatePortal(gateReq("/p/coverage"), P(), { env: e2, props, run: (q, p) => index.portalRequest(q, e2, null, p) });
    assert.equal(r.status, 404, JSON.stringify(props));
  }
  assert.equal(tenantId({ TENANT_ID: ` ${WS} ` }), WS);
  assert.equal(tenantId({}), null);
});

test("only /p, /p/... and /s/...: /v1, /m and /health are never reached through the entrypoint", async () => {
  const env = gateEnv();
  let ran = 0;
  for (const path of ["/v1/feed", "/v1/queue/claim", "/m", "/m/feedback", "/health", "/px", "/"]) {
    const r = await gatePortal(gateReq(path), P(), { env, props: PROPS, run: () => { ran++; return new Response("x"); } });
    assert.equal(r.status, 404, path);
  }
  assert.equal(ran, 0);
  assert.deepEqual(["/p", "/p/x", "/s/sw.js", "/pp", "/sx"].map(gatePath), [true, true, true, false, false]);
});

test("the principal must be a store user in THIS workspace with a workspace role; each answer is a fresh frozen copy", async () => {
  const env = gateEnv();
  const bad = [null, undefined, "x", {}, P({ workspace_id: "wsp_0000000000000a02" }), P({ user_id: "owner" }), P({ user_id: "usr_short" }),
    P({ role: "admin" }), P({ role: "platform" }), P({ role: "app_admin" }), P({ read_only: "no" }), P({ read_only: undefined })];
  for (const p of bad) {
    assert.equal(gatePrincipal(p, env), null, JSON.stringify(p));
    const r = await viaGate(env, gateReq("/p/coverage"), p);
    assert.equal(r.status, 403, JSON.stringify(p));
  }
  const g = gatePrincipal({ ...P(), extra: "dropped" }, env);
  assert.deepEqual({ ...g }, P());
  assert.ok(Object.isFrozen(g));
  assert.deepEqual({ ...principalFor({ ok: true, mode: "gate", via: "gate", principal: g }) }, { user_id: USER, workspace_id: WS, role: "analyst" });
  assert.equal(principalFor({ ok: true, via: "gate", principal: P({ user_id: "owner" }) }), null);
  assert.equal(principalFor({ ok: true, via: "gate" }), null);
});

test("a read_only principal (the gate's store-outage answer) may read but not write", async () => {
  const env = gateEnv();
  let ran = 0;
  const run = () => { ran++; return new Response("ran"); };
  const w = await gatePortal(gateReq("/p/api/feedback", { method: "POST", json: {} }), P({ read_only: true }), { env, props: PROPS, run });
  assert.equal(w.status, 503);
  assert.equal(ran, 0);
  const r = await gatePortal(gateReq("/p/coverage"), P({ read_only: true }), { env, props: PROPS, run });
  assert.equal(r.status, 200);
  assert.equal(ran, 1);
});

test("/s/ install files need no principal", async () => {
  const env = gateEnv();
  let seen = "unset";
  const r = await gatePortal(gateReq("/s/manifest.webmanifest"), null, { env, props: PROPS, run: (_r, p) => { seen = p; return new Response("ok"); } });
  assert.equal(r.status, 200);
  assert.equal(seen, null);
});

test("the portal under the gate: the feed renders, the footer is the gate's account and sign-out, and the old sign-in paths are closed", async () => {
  const env = gateEnv();
  const r = await viaGate(env, gateReq("/p/coverage"), P());
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.match(page, /<a href="\/account">Account<\/a>/);
  assert.match(page, /<form method="post" action="\/logout">/);
  assert.doesNotMatch(page, /\/p\/pair|\/p\/logout/);
  const old = await viaGate(env, gateReq("/p/login?src=x"), P());
  assert.deepEqual([old.status, old.headers.get("location")], [302, "/p/coverage"], "a bookmark of the old sign-in page");
  for (const [path, method] of [["/p/login", "POST"], ["/p/logout", "POST"], ["/p/pair", "GET"], ["/p/pair", "POST"]]) {
    const x = await viaGate(env, gateReq(path, { method, json: method === "POST" ? {} : undefined }), P());
    assert.equal(x.status, 404, `${method} ${path}`);
  }
  assert.equal(rowCount(env, "portal_pairings"), 0);
});

test("the old door is unchanged on zenith-core's own address while the entrypoint is live (the two-week overlap)", async () => {
  const env = gateEnv();
  const login = await pfetch(worker, env, "/p/login");
  assert.equal(login.status, 200);
  assert.match(login.text, /App token/);
  const cookie = await sessionCookie(env);
  const page = await pfetch(worker, env, "/p/coverage", { cookie });
  assert.equal(page.status, 200);
  assert.match(page.text, /action="\/p\/logout"/);
  assert.match(page.text, /href="\/p\/pair"/);
  assert.equal((await pfetch(worker, env, "/p/coverage")).status, 303, "no cookie: to the old sign-in, as today");
});

test("a label through the gate records the store user as the actor (via gate); a cross-origin or Origin-less write is refused", async () => {
  const env = gateEnv();
  const id = await addItem(env.DB, { ticker: "TST", title: "x" });
  await addGrade(env.DB, id, { score: 80 });
  const ok = await viaGate(env, gateReq("/p/api/feedback", { method: "POST", json: { item_id: id, label: "high" }, headers: { "cf-ray": "ray-gate-1" } }), P());
  assert.equal(ok.status, 200, await ok.clone().text());
  const rows = env.DB.db.prepare("SELECT actor, via, request_id FROM audit_log ORDER BY id").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ actor: USER, via: "gate", request_id: "ray-gate-1" }]);
  const before = [rowCount(env, "feedback"), rowCount(env, "audit_log")];
  for (const origin of [ORIGIN, "https://evil.example", null]) {
    const r = await viaGate(env, gateReq("/p/api/feedback", { method: "POST", json: { item_id: id, label: "low" }, origin }), P());
    assert.equal(r.status, 403, String(origin));
  }
  assert.deepEqual([rowCount(env, "feedback"), rowCount(env, "audit_log")], before);
});

test("the audit actor and the earnings channel for a gate sign-in", async () => {
  const who = await whoForPortal({ ok: true, via: "gate", principal: P() }, new Request(GATE, { headers: { "cf-ray": "r1" } }));
  assert.deepEqual(who, { actor: USER, via: "gate", request_id: "r1" });
  assert.equal((await whoForPortal({ ok: true, via: "gate", principal: { user_id: "x" } }, null)).actor, "gate:unknown");
  assert.equal(viaOf(who), "portal");
  assert.equal(viaOf({ actor: "app", via: "session" }), "portal");
  assert.equal(viaOf({ actor: "admin", via: "token" }), "admin");
});

test("push under the gate: a gate sign-in's device belongs to user:<store user id>; the old door's stays user:owner", async () => {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const keys = { VAPID_PUBLIC_KEY: b64uEncode(await crypto.subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", kp.privateKey)).d, VAPID_SUBJECT: "https://zenith.example.com/" };
  const sk = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const subKeys = { p256dh: b64uEncode(await crypto.subtle.exportKey("raw", sk.publicKey)), auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))) };
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-endpoint-gate", keys: subKeys };
  const off = gateEnv();
  assert.equal((await viaGate(off, gateReq("/p/api/push/key"), P())).status, 404, "push off: as for any signed-in person");
  const env = gateEnv({ PUSH_ENABLED: "1", ...keys });
  const r = await viaGate(env, gateReq("/p/api/push/subscribe", { method: "POST", json: sub }), P());
  assert.equal(r.status, 201, await r.clone().text());
  assert.deepEqual(env.DB.db.prepare("SELECT actor FROM push_subs").all().map((x) => x.actor), [`user:${USER}`]);
  assert.match(`user:${USER}`, ACTOR_RE, "a store user id fits the device actor shape");
  const gateAuth = { ok: true, mode: "gate", via: "gate", principal: P() };
  assert.equal(pushActor(gateAuth, principalFor(gateAuth)), `user:${USER}`);
  assert.equal(pushActor({ ok: true, via: "gate", principal: P({ user_id: "owner" }) }, principalFor({ ok: true, via: "gate", principal: P({ user_id: "owner" }) })), null,
    "a gate principal that is not a store user id owns no device");
  const page = await (await viaGate(env, gateReq("/p/brief"), P())).text();
  assert.match(page, /class="meta push-link"><a href="\/p\/alerts">/, "the phone alerts line is offered to a gate sign-in");
  const settings = await viaGate(env, gateReq("/p/alerts"), P());
  assert.equal(settings.status, 200, "the settings page opens through the gate");
  assert.match(await settings.text(), /data-push-settings/);
  // The old door's session is its own person (user:owner): the same phone holds two devices until push-moved runs.
  const cookie = await sessionCookie(env);
  assert.equal((await pfetch(worker, env, "/p/api/push/key", { cookie })).status, 200);
  const old = await pfetch(worker, env, "/p/api/push/subscribe", { method: "POST", cookie, origin: ORIGIN,
    json: { endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-endpoint-old", keys: subKeys } });
  assert.equal(old.status, 201, old.text);
  assert.deepEqual(env.DB.db.prepare("SELECT actor FROM push_subs ORDER BY id").all().map((x) => x.actor), [`user:${USER}`, "user:owner"]);
  // One sign-in cannot take the other's device.
  const steal = await viaGate(env, gateReq("/p/api/push/unsubscribe", { method: "POST", json: { endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-endpoint-old" } }), P());
  assert.equal(steal.status, 404);
});

test("PORTAL_PUBLIC: on by default; redirect sends GETs to the gate's address; off is 404; /s, /m, /v1 and /health never change", async () => {
  assert.deepEqual([undefined, "", "on", "ON", "redirect", "off", " off "].map((v) => publicPortalSwitch({ PORTAL_PUBLIC: v })), ["on", "on", "on", "on", "redirect", "off", "off"]);
  const env = sessionEnv({ PORTAL_PUBLIC: "redirect", ZENITH_PUBLIC_URL: GATE });
  const g = await pfetch(worker, env, "/p/today?x=1");
  assert.equal(g.status, 308);
  assert.equal(g.headers.get("location"), `${GATE}/p/today?x=1`);
  assert.equal((await pfetch(worker, env, "/p/login", { method: "POST", origin: ORIGIN, form: { token: "x" } })).status, 403);
  assert.equal((await pfetch(worker, sessionEnv({ PORTAL_PUBLIC: "redirect" }), "/p/today")).status, 404, "no target: 404");
  assert.equal((await pfetch(worker, sessionEnv({ PORTAL_PUBLIC: "redirect", ZENITH_PUBLIC_URL: "http://zenith-gate.example.workers.dev" }), "/p/today")).status, 404);
  assert.equal((await pfetch(worker, sessionEnv({ PORTAL_PUBLIC: "redirect", ZENITH_PUBLIC_URL: ORIGIN }), "/p/today")).status, 404, "never to itself");
  const off = sessionEnv({ PORTAL_PUBLIC: "off" });
  assert.equal((await pfetch(worker, off, "/p/login")).status, 404);
  for (const e of [env, off]) {
    assert.equal((await pfetch(worker, e, "/m")).status, 403);
    assert.equal((await pfetch(worker, e, "/v1/feed")).status, 401);
    assert.equal((await pfetch(worker, e, "/health")).status, 200);
    assert.notEqual((await pfetch(worker, e, "/s/manifest.webmanifest")).status, 308);
  }
  assert.equal(publicPortalAnswer(new Request(`${ORIGIN}/s/x`), new URL(`${ORIGIN}/s/x`), off), null);
  // The gate's own path is never switched by PORTAL_PUBLIC.
  const both = gateEnv({ PORTAL_PUBLIC: "off" });
  assert.equal((await viaGate(both, gateReq("/p/coverage"), P())).status, 200);
});

test("PortalEntry: the entrypoint end to end, with no fetch handler; index.js never imports it or cloudflare:workers", async () => {
  const SRC = new URL("../worker/src/", import.meta.url);
  assert.doesNotMatch(readFileSync(new URL("index.js", SRC), "utf8"), /from\s+"(cloudflare:workers|\.\/gate-entry\.js)"/);
  assert.equal(typeof index.PortalEntry, "undefined", "index.js exports no entrypoint class");
  // The entrypoint end to end, as the service binding calls it.
  const env = gateEnv();
  const entry = new PortalEntry({ props: PROPS, waitUntil: () => {} }, env);
  assert.equal((await entry.handlePortal(gateReq("/p/coverage"), P())).status, 200);
  const wrong = new PortalEntry({ props: { client: "other" }, waitUntil: () => {} }, env);
  assert.equal((await wrong.handlePortal(gateReq("/p/coverage"), P())).status, 404);
  assert.equal(typeof PortalEntry.prototype.fetch, "undefined", "no fetch handler: never reachable from the internet");
});

test("PORTAL_MODE=off (the kill switch) closes /p through the gate as well; /s/ install files stay", async () => {
  const env = gateEnv({ PORTAL_MODE: "off" });
  const entry = new PortalEntry({ props: PROPS, waitUntil: () => {} }, env);
  for (const path of ["/p", "/p/coverage", "/p/today"]) {
    assert.equal((await entry.handlePortal(gateReq(path), P())).status, 404, path);
  }
  assert.equal((await entry.handlePortal(gateReq("/p/api/push/unsubscribe", { method: "POST", json: {} }), P())).status, 404);
  const s = await entry.handlePortal(gateReq("/s/manifest.webmanifest"), null);
  assert.equal(s.status, 200, "the install files are not behind the kill switch");
  // The same request with the switch unset opens.
  const on = new PortalEntry({ props: PROPS, waitUntil: () => {} }, gateEnv());
  assert.equal((await on.handlePortal(gateReq("/p/coverage"), P())).status, 200);
});

// README, "When the address itself moves behind the gate". The address is this Worker's until the gate answers there.
test("the public address itself moves behind the gate: a post's label link opens only after redirect, and redirect only works after the move", async () => {
  const { labelLink, linkBase } = await import("../worker/src/brief.js");
  const env = gateEnv({ ZENITH_PUBLIC_URL: GATE });
  const id = await addItem(env.DB, { ticker: "TST", title: "Example order" });
  const link = () => { const { publicUrl, gated } = linkBase(env), u = new URL(labelLink(publicUrl, id, gated).slice(1, -1)); return `${u.pathname}${u.search}`; };
  const own = async (path) => (await worker.fetch(new Request(`${GATE}${path}`, { headers: { cookie: await sessionCookie(env) } }), env)).status;
  const gate = async (path) => (await viaGate(env, gateReq(path), P())).status;
  // Too early: the Worker still answers at the address and every page there is gone.
  assert.equal(await own("/p/coverage"), 200);
  env.PORTAL_PUBLIC = "redirect";
  assert.equal(await own("/p/coverage"), 404);
  // The gate answers there and the setting is not made: the links of the posts are dead.
  delete env.PORTAL_PUBLIC;
  assert.equal(link(), "/m");
  assert.equal(await gate(link()), 404);
  // In the order: they open the item.
  env.PORTAL_PUBLIC = "redirect";
  assert.equal(link(), `/p/item?kind=coverage&id=${id}`);
  assert.equal(await gate(link()), 200);
});
