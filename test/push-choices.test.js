// Phone alerts: a device's four choices (Coverage For You, Coverage Latest, Auxiliary For You, Auxiliary Latest) and
// show_score through POST /p/api/push/state and /p/api/push/prefs; who a device belongs to (pushActor: the signed-in
// principal, whichever way they signed in); a replaced subscription keeping its choices; and a test sent in the same
// request through ctx.waitUntil. Synthetic fixtures only (example.com, push endpoints with synthetic paths).
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { pfetch, sessionEnv, newDb, sessionCookie, keyPair, signJwt, goodClaims, withCerts, ORIGIN, TOKENS, TEAM, AUD } from "./helpers/portal.js";

hookJsonImports();
const { clearJwksCache } = await import("../worker/src/mobile.js");
const { b64uEncode, pushActor, ACTOR_RE } = await import("../worker/src/push-routes.js");
const { PUSH_DEFAULTS, PREF_KEYS } = await import("../worker/src/push-rules.js");
const { default: worker } = await import("../worker/src/index.js");
const { principalFor } = await import("../worker/src/portal-auth.js");

const KEY = await keyPair("kid-push-choices");
const EP = (n) => `https://fcm.googleapis.com/fcm/send/synthetic-endpoint-choice-${n}`;
async function vapid() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await crypto.subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const KEYS = await vapid();
async function subKeys() {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return { p256dh: b64uEncode(await crypto.subtle.exportKey("raw", kp.publicKey)), auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))) };
}
const UAK = await subKeys();
const DEFAULTS = Object.fromEntries(PREF_KEYS.map((k) => [k, PUSH_DEFAULTS[k] === 1]));
const ON = { PUSH_ENABLED: "1", ...KEYS };

// One database, reached by a session sign-in and by an Access sign-in.
function envs() {
  const DB = newDb();
  return { session: { DB, ...TOKENS, ...ON }, access: { DB, ...TOKENS, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...ON } };
}
const post = async (env, path, json, cred) => {
  const r = await pfetch(worker, env, path, { method: "POST", origin: ORIGIN, json, ...cred });
  return { status: r.status, body: JSON.parse(r.text), text: r.text };
};
const rows = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));

test("push choices: the defaults are Coverage For You, Coverage Latest and Auxiliary For You on, Auxiliary Latest off, and the score shown", () => {
  assert.deepEqual(DEFAULTS, { coverage_foryou: true, coverage_latest: true, aux_foryou: true, aux_latest: false, show_score: true });
});

test("push choices: pushActor is user:<principal> for a session or an Access person with an email, else null", () => {
  const ses = { ok: true, mode: "session", via: "session" };
  const acc = { ok: true, mode: "access", via: "access", email: "analyst@example.com" };
  assert.equal(pushActor(ses, principalFor(ses)), "user:owner");
  assert.equal(pushActor(acc, principalFor(acc)), "user:owner");
  for (const a of [null, {}, { ok: false, via: "session" }, { ok: true, via: "access" }, { ok: true, via: "access", email: " " }, { ok: true, via: "bearer" },
    { ok: true, via: "service" }]) assert.equal(pushActor(a, principalFor(a) || { user_id: "owner" }), null, JSON.stringify(a));
  // A principal id the pattern refuses, or none, gives no actor.
  for (const p of [null, {}, { user_id: "Owner Name" }, { user_id: "x".repeat(41) }, { user_id: 7 }]) assert.equal(pushActor(ses, p), null, JSON.stringify(p));
  assert.match("user:owner", ACTOR_RE);
  assert.doesNotMatch("access:0123456789abcdef", ACTOR_RE);
});

test("push choices: state and prefs read and set one device's choices; a device made by a session keeps them when the same person arrives through Access", async () => {
  clearJwksCache();
  await withCerts({ keys: [KEY.jwk] }, async () => {
    const { session, access } = envs();
    const s = { cookie: await sessionCookie(session, Date.now()) };
    const a = { jwt: await signJwt(KEY, goodClaims(Date.now())) };
    // Not subscribed yet: the defaults, subscribed false.
    assert.deepEqual((await post(session, "/p/api/push/state", { endpoint: EP(1) }, s)).body, { subscribed: false, prefs: DEFAULTS });
    assert.equal((await post(session, "/p/api/push/prefs", { endpoint: EP(1), prefs: { aux_latest: true } }, s)).status, 404);
    const sub = await post(session, "/p/api/push/subscribe", { endpoint: EP(1), keys: UAK }, s);
    assert.equal(sub.status, 201);
    assert.deepEqual(sub.body.prefs, DEFAULTS);
    // Flip two choices from the session sign-in.
    const set = await post(session, "/p/api/push/prefs", { endpoint: EP(1), prefs: { aux_latest: true, coverage_latest: false } }, s);
    assert.equal(set.status, 200);
    assert.deepEqual(set.body, { subscribed: true, prefs: { ...DEFAULTS, aux_latest: true, coverage_latest: false } });
    // The same person through Access: the same device, the same choices; a re-subscribe keeps them.
    assert.deepEqual((await post(access, "/p/api/push/state", { endpoint: EP(1) }, a)).body, set.body);
    const again = await post(access, "/p/api/push/subscribe", { endpoint: EP(1), keys: UAK }, a);
    assert.equal(again.status, 200);
    assert.deepEqual(again.body.prefs, set.body.prefs);
    assert.deepEqual(rows(session, "SELECT DISTINCT actor FROM push_subs"), [{ actor: "user:owner" }]);
    // show_score is a choice like the others (on by default; this device turns it off).
    assert.equal((await post(access, "/p/api/push/prefs", { endpoint: EP(1), prefs: { show_score: false } }, a)).body.prefs.show_score, false);
    // The audit rows name the changed choices and nothing else (no endpoint, no key).
    const audits = rows(session, "SELECT action, after_json FROM audit_log WHERE action = 'push_prefs' ORDER BY id");
    assert.deepEqual(audits.map((r) => JSON.parse(r.after_json)), [{ aux_latest: true, coverage_latest: false }, { show_score: false }]);
    for (const r of rows(session, "SELECT * FROM audit_log")) assert.ok(!JSON.stringify(r).includes("synthetic-endpoint"));
    // After unsubscribe the device reads as not subscribed and cannot be changed.
    assert.equal((await post(session, "/p/api/push/unsubscribe", { endpoint: EP(1) }, s)).status, 200);
    assert.deepEqual((await post(session, "/p/api/push/state", { endpoint: EP(1) }, s)).body, { subscribed: false, prefs: DEFAULTS });
    assert.equal((await post(session, "/p/api/push/prefs", { endpoint: EP(1), prefs: { aux_latest: false } }, s)).status, 404);
  });
});

test("push choices: prefs refuses an unknown choice, a non-boolean, an empty or missing object and no endpoint (400) and another principal's device (404); nothing changes", async () => {
  const { session } = envs();
  const s = { cookie: await sessionCookie(session, Date.now()) };
  await post(session, "/p/api/push/subscribe", { endpoint: EP(2), keys: UAK }, s);
  const before = rows(session, "SELECT * FROM push_prefs ORDER BY category");
  for (const body of [{ endpoint: EP(2) }, { endpoint: EP(2), prefs: {} }, { endpoint: EP(2), prefs: [] }, { endpoint: EP(2), prefs: { lead: true } },
    { endpoint: EP(2), prefs: { aux_latest: 1 } }, { endpoint: EP(2), prefs: { aux_latest: "true" } }, { prefs: { aux_latest: true } },
    { endpoint: EP(2), prefs: { aux_latest: true, coverage_foryou: null } }]) {
    const r = await post(session, "/p/api/push/prefs", body, s);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  // A device another principal holds (a later analyst's, stored here as a synthetic row).
  const k2 = await subKeys();
  session.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('user:other', ?, ?, ?, 'google', '2026-01-01T00:00:00.000Z')").run(EP(3), k2.p256dh, k2.auth);
  assert.equal((await post(session, "/p/api/push/prefs", { endpoint: EP(3), prefs: { aux_latest: true } }, s)).status, 404);
  assert.deepEqual((await post(session, "/p/api/push/state", { endpoint: EP(3) }, s)).body, { subscribed: false, prefs: DEFAULTS });
  assert.deepEqual(rows(session, "SELECT * FROM push_prefs ORDER BY category"), before);
});

test("push choices: a subscription the browser replaced (old_endpoint) keeps the old one's choices, and the old one is revoked as replaced", async () => {
  const { session } = envs();
  const s = { cookie: await sessionCookie(session, Date.now()) };
  await post(session, "/p/api/push/subscribe", { endpoint: EP(4), keys: UAK }, s);
  await post(session, "/p/api/push/prefs", { endpoint: EP(4), prefs: { aux_latest: true, coverage_foryou: false } }, s);
  const k2 = await subKeys();
  const r = await post(session, "/p/api/push/subscribe", { endpoint: EP(5), keys: k2, old_endpoint: EP(4) }, s);
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.prefs, { ...DEFAULTS, aux_latest: true, coverage_foryou: false });
  assert.deepEqual(rows(session, "SELECT endpoint, revoked_why FROM push_subs ORDER BY id"), [{ endpoint: EP(4), revoked_why: "replaced" }, { endpoint: EP(5), revoked_why: null }]);
  // An old endpoint the push service already answered 404 or 410 for (revoked as gone) still hands over its choices.
  await post(session, "/p/api/push/prefs", { endpoint: EP(5), prefs: { aux_foryou: false } }, s);
  session.DB.db.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'gone_410' WHERE endpoint = ?").run(new Date().toISOString(), EP(5));
  const kg = await subKeys();
  const rg = await post(session, "/p/api/push/subscribe", { endpoint: EP(8), keys: kg, old_endpoint: EP(5) }, s);
  assert.equal(rg.status, 201);
  assert.deepEqual(rg.body.prefs, { ...DEFAULTS, aux_latest: true, coverage_foryou: false, aux_foryou: false });
  assert.equal(rows(session, "SELECT revoked_why FROM push_subs WHERE endpoint = ?", EP(5))[0].revoked_why, "gone_410", "stays gone");
  // A device the person turned off is not a source of choices.
  session.DB.db.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'user' WHERE endpoint = ?").run(new Date().toISOString(), EP(8));
  const ku = await subKeys();
  const ru = await post(session, "/p/api/push/subscribe", { endpoint: EP(9), keys: ku, old_endpoint: EP(8) }, s);
  assert.deepEqual(ru.body.prefs, DEFAULTS);
  // An old endpoint that is not this person's device is ignored.
  const k3 = await subKeys();
  const r2 = await post(session, "/p/api/push/subscribe", { endpoint: EP(6), keys: k3, old_endpoint: "https://fcm.googleapis.com/fcm/send/not-known" }, s);
  assert.equal(r2.status, 201);
  assert.deepEqual(r2.body.prefs, DEFAULTS);
});

test("push choices: a queued test is sent in the same request through ctx.waitUntil, to the person's live devices only; without a ctx it waits for the tick", async () => {
  const { session } = envs();
  const s = { cookie: await sessionCookie(session, Date.now()) };
  await post(session, "/p/api/push/subscribe", { endpoint: EP(7), keys: UAK }, s);
  const calls = [];
  const globalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    // No ctx: queued only.
    const r0 = await post(session, "/p/api/push/test", {}, s);
    assert.equal(r0.status, 202);
    assert.equal(calls.length, 0);
    const waits = [];
    const ctx = { waitUntil: (p) => waits.push(p) };
    const r = await pfetch(worker, session, "/p/api/push/test", { method: "POST", origin: ORIGIN, json: {}, ctx, ...s });
    assert.equal(r.status, 202);
    assert.equal(JSON.parse(r.text).queued, true);
    assert.equal(waits.length, 1, "one waitUntil");
    await Promise.all(waits);
    assert.deepEqual(calls, [EP(7), EP(7)], "both pending tests, to the one device");
    assert.deepEqual(rows(session, "SELECT status FROM push_tests ORDER BY id").map((x) => x.status), ["sent", "sent"]);
    // The kick reads no cursor and no candidate: the meta table holds no push cursor afterwards.
    assert.equal(session.DB.db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'push_%'").get().n, 0);
  } finally {
    globalThis.fetch = globalFetch;
  }
  // Push off: the route is 404 and no waitUntil is asked for.
  const off = sessionEnv({ ...KEYS });
  const waits = [];
  const r = await pfetch(worker, off, "/p/api/push/test", { method: "POST", origin: ORIGIN, json: {}, ctx: { waitUntil: (p) => waits.push(p) },
    cookie: await sessionCookie(off, Date.now()) });
  assert.equal(r.status, 404);
  assert.equal(waits.length, 0);
});
