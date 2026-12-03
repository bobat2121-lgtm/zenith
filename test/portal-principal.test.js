// The principal seam (portal-auth.js principalFor): who acts on a portal request, as
// { user_id, workspace_id, role }. One analyst today: every signed-in request is the owner, in the
// owner's workspace, as its workspace admin; a request that is not signed in has none. Nothing reads it
// yet, so no answer changes. Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { sessionEnv, accessEnv, sessionCookie, keyPair, signJwt, goodClaims, withCerts, ORIGIN } from "./helpers/portal.js";
import { portalAuth, principalFor, OWNER_PRINCIPAL, WORKSPACE_ROLES, clearNegativeCache } from "../worker/src/portal-auth.js";
import { clearJwksCache } from "../worker/src/mobile.js";

const SRC = new URL("../worker/src/", import.meta.url);
const URL_TODAY = new URL(`${ORIGIN}/p/today`);
const OWNER = { user_id: "owner", workspace_id: "owner", role: "workspace_admin" };
const req = (headers = {}) => new Request(URL_TODAY, { headers });

test("a session sign-in is the owner, in the owner's workspace, as its workspace admin", async () => {
  const env = sessionEnv();
  const auth = await portalAuth(req({ cookie: await sessionCookie(env) }), env, URL_TODAY);
  assert.equal(auth.ok, true);
  assert.deepEqual({ ...principalFor(auth) }, OWNER);
});

test("an Access sign-in is the same owner principal", async () => {
  clearJwksCache();
  clearNegativeCache();
  const key = await keyPair("kid-principal");
  await withCerts({ keys: [key.jwk] }, async () => {
    const env = accessEnv();
    const auth = await portalAuth(req({ "cf-access-jwt-assertion": await signJwt(key, goodClaims()) }), env, URL_TODAY);
    assert.deepEqual([auth.ok, auth.via], [true, "access"]);
    assert.deepEqual({ ...principalFor(auth) }, OWNER);
  });
});

test("no sign-in, a refused sign-in or any other answer has no principal", async () => {
  const env = sessionEnv();
  const none = await portalAuth(req(), env, URL_TODAY);
  assert.equal(none.ok, false);
  assert.equal(principalFor(none), null);
  const forged = await portalAuth(req({ cookie: `__Host-zp=v1.9999999999.${"A".repeat(43)}` }), env, URL_TODAY);
  assert.equal(forged.ok, false);
  assert.equal(principalFor(forged), null);
  for (const a of [undefined, null, {}, { ok: false, mode: "session" }, { ok: "true", via: "session" }, { ok: true }, { ok: true, via: "token" }, { ok: true, mode: "off" }]) {
    assert.equal(principalFor(a), null, JSON.stringify(a));
  }
});

test("the role is a role in this workspace only; the ids are not universe ids; each answer is its own frozen copy", () => {
  const p = principalFor({ ok: true, mode: "session", via: "session" });
  assert.deepEqual(Object.keys(p).sort(), ["role", "user_id", "workspace_id"]);
  assert.deepEqual([...WORKSPACE_ROLES], ["workspace_admin", "analyst"]);
  assert.ok(WORKSPACE_ROLES.includes(p.role));
  for (const r of WORKSPACE_ROLES) assert.doesNotMatch(r, /platform|^admin$/, "no cross-workspace role, and not the admin token's role name");
  for (const v of [p.user_id, p.workspace_id]) assert.doesNotMatch(v, /^u[0-9]+$/, "never shaped like a universe id");
  assert.ok(Object.isFrozen(p) && Object.isFrozen(OWNER_PRINCIPAL) && Object.isFrozen(WORKSPACE_ROLES));
  assert.throws(() => { p.role = "analyst"; }, TypeError);
  const q = principalFor({ ok: true, via: "session" });
  assert.notEqual(q, p, "a fresh object each call");
  assert.deepEqual({ ...q }, OWNER);
});

test("no Worker module names a cross-workspace admin flag", () => {
  const files = readdirSync(SRC).filter((f) => f.endsWith(".js") && !f.endsWith(".generated.js"));
  assert.ok(files.includes("portal-auth.js"), "worker/src was read");
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(f, SRC), "utf8"), /platform_admin/, f);
});
