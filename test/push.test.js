// Phase 3, Part E, PR-E4: push.js (the cron's push stage) and the push route
// handlers behind the gate. Shipped off: with PUSH_ENABLED unset the tick makes no
// database call and no network call. Synthetic fixtures only: tickers TST*,
// example.com, analyst@example.com, the example-team Access team, and push
// endpoints with synthetic paths on the public push-service hosts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { addItem, addGrade } from "./helpers/d1.js";
import { hookJsonImports } from "./helpers/worker-env.js";
import { accessEnv, newDb, spyDb, keyPair, signJwt, goodClaims, withCerts, ORIGIN, BASE, EMAIL } from "./helpers/portal.js";
import { clearJwksCache } from "../worker/src/mobile.js";

hookJsonImports();
const { pushTick, pushReady, PUSH_FRESH_HOURS, PUSH_MAX_LAG_HOURS, PUSH_TEST_MAX_AGE_MINUTES, TEST_PAYLOAD } = await import("../worker/src/push.js");
const { SW_SOURCE } = await import("../worker/src/push-sw.js");
const { allowedEndpoint, b64uEncode, b64uDecode, pushOn } = await import("../worker/src/push-routes.js");
const { clearVapidCache } = await import("../worker/src/webpush.js");
const { portal } = await import("../worker/src/portal.js");
const { LEAD_FRESH_HOURS, LEAD_MAX_LAG_HOURS } = await import("../worker/src/delivery.js");

const SRC = new URL("../worker/src/", import.meta.url);
const subtle = crypto.subtle;
const enc = new TextEncoder();
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 0, 6, 15, 0);   // a Tuesday, 15:00Z
// Feeds that answer every asked id as a fresh synthetic card (the real feeds are exercised in test/push-alerts.test.js).
const SECRET_TITLE = "PUSH-SECRET-TITLE";
const DEPS = { feeds: Object.fromEntries(["coverage", "aux"].map((p) => [p, async (qs, o) => new Response(JSON.stringify({ items: (o?.onlyIds || []).map((id) => ({
  item_id: id, ticker: "TSTQ", entity: "Synthetic Q", title: `${SECRET_TITLE} ${id}`, first_seen: iso(NOW - 60_000), published: iso(NOW - 120_000), band: "lead", score: 95 })) }),
  { status: 200, headers: { "content-type": "application/json" } })])) };
const JWT_KEY = await keyPair("kid-push-tick");
const EP = (n) => `https://fcm.googleapis.com/fcm/send/synthetic-endpoint-${n}`;

// --- Fixtures -----------------------------------------------------------------------
async function vapidKeys() {
  const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const KEYS = await vapidKeys();
const onEnv = (db = newDb()) => ({ DB: db, PUSH_ENABLED: "1", ...KEYS });

async function uaKeys() {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
  return { pub, priv: kp.privateKey, p256dh: b64uEncode(pub), auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))) };
}
async function hkdf(salt, ikm, info, bytes) {
  const k = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}
// A test-only decrypt of an aes128gcm push body (RFC 8291 section 3.4).
async function decrypt(body, ua) {
  const asPub = body.slice(21, 21 + body[20]);
  const asKey = await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: asKey }, ua.priv, 256));
  const ikm = await hkdf(b64uDecode(ua.auth), ecdh, new Uint8Array([...enc.encode("WebPush: info\0"), ...ua.pub, ...asPub]), 32);
  const salt = body.slice(0, 16);
  const key = await subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const out = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, key, body.slice(21 + body[20])));
  return JSON.parse(new TextDecoder().decode(out.slice(0, out.lastIndexOf(2))));
}

const iso = (ms) => new Date(ms).toISOString();
const rows = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const one = (env, sql, ...a) => ({ ...env.DB.db.prepare(sql).get(...a) });

async function addSub(env, n, { actor = "access:0000000000000000", ua } = {}) {
  const k = ua || (await uaKeys());
  env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES (?, ?, ?, ?, 'google', ?)")
    .run(actor, EP(n), k.p256dh, k.auth, iso(NOW - 10 * HOUR));
  return k;
}

function stubFetch(status = 201) {
  const calls = [];
  const fn = async (u, init) => {
    calls.push({ u: String(u), init });
    const s = typeof status === "function" ? status(String(u), calls.length) : status;
    if (s === "throw") throw new Error("timeout");
    return new Response(null, { status: s });
  };
  fn.calls = calls;
  return fn;
}

// --- Off ----------------------------------------------------------------------------
test("push: off (keys set, PUSH_ENABLED unset, or a bad switch value, or keys that do not match): pushTick is off with zero prepare calls and zero fetches", async () => {
  const other = await vapidKeys();
  for (const env of [{ ...KEYS }, { PUSH_ENABLED: "true", ...KEYS }, { PUSH_ENABLED: "1" }, { PUSH_ENABLED: "1", ...KEYS, VAPID_PRIVATE_KEY: other.VAPID_PRIVATE_KEY },
    { PUSH_ENABLED: "1", ...KEYS, VAPID_SUBJECT: "analyst-at-example" }, {}]) {
    clearVapidCache();
    const spy = spyDb(newDb());
    const f = stubFetch();
    const globalFetch = globalThis.fetch;
    let globalCalls = 0;
    globalThis.fetch = async () => { globalCalls++; return new Response(null, { status: 500 }); };
    try {
      assert.deepEqual(await pushTick({ ...env, DB: spy }, DEPS, { now: NOW, fetchImpl: f }), { status: "off" });
    } finally {
      globalThis.fetch = globalFetch;
    }
    assert.equal(spy.seen.length, 0, "no prepare");
    assert.equal(f.calls.length + globalCalls, 0, "no fetch");
  }
  assert.equal(pushOn({ ...KEYS }), false);
  assert.equal(await pushReady(onEnv()), true);
});

// --- Routes behind the gate (Access person, push on) -----------------------------------
async function routeCall(env, path, { method = "POST", json, email = EMAIL, origin = ORIGIN, now = NOW } = {}) {
  const jwt = await signJwt(JWT_KEY, goodClaims(now, { email }));
  const headers = { "cf-access-jwt-assertion": jwt };
  if (origin) headers.origin = origin;
  if (json !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`${BASE}${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  const r = await portal(req, env, new URL(req.url), { now: () => now });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const withAccess = (fn) => { clearJwksCache(); return withCerts({ keys: [JWT_KEY.jwk] }, fn); };
const accessOn = () => accessEnv({ PUSH_ENABLED: "1", ...KEYS });

test("push: a cross-origin POST subscribe from an Access person with push on is 403 and stores nothing", async () => {
  await withAccess(async () => {
    const env = accessOn();
    const k = await uaKeys();
    for (const origin of ["https://evil.example.com", "null", null]) {
      const r = await routeCall(env, "/p/api/push/subscribe", { origin, json: { endpoint: EP(1), keys: { p256dh: k.p256dh, auth: k.auth } } });
      assert.equal(r.status, 403, String(origin));
    }
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM push_subs").n, 0);
  });
});

test("push: allowedEndpoint refuses http, look-alike hosts, a trailing dot, IP literals, userinfo, a port and 1,025 characters; accepts the push services", () => {
  for (const bad of ["http://fcm.googleapis.com/fcm/send/x", "https://fcm.googleapis.com.evil.test/", "https://fcm.googleapis.com./x", "https://1.2.3.4/x",
    "https://[::1]/x", "https://u:p@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", `https://fcm.googleapis.com/${"a".repeat(1025 - 27)}`,
    "https://evilfcm.googleapis.com/x", "https://push.apple.com.evil.test/x", "https://example.com/x", "", null, 42, "not a url"]) {
    assert.equal(allowedEndpoint(bad), null, String(bad).slice(0, 60));
  }
  assert.equal(`https://fcm.googleapis.com/${"a".repeat(1025 - 27)}`.length, 1025);
  assert.deepEqual(allowedEndpoint("https://web.push.apple.com/synthetic-path"), { platform: "apple" });
  assert.deepEqual(allowedEndpoint("https://FCM.googleapis.com/fcm/send/synthetic"), { platform: "google" });
  assert.deepEqual(allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/synthetic"), { platform: "mozilla" });
  assert.deepEqual(allowedEndpoint("https://wns2-synthetic.notify.windows.com/w/?token=synthetic"), { platform: "microsoft" });
});

test("push: subscribe refuses a 64-byte p256dh and a 15-byte auth; another sign-in's endpoint is 409; a 6th subscription revokes the oldest as cap; the audit row holds the platform only", async () => {
  await withAccess(async () => {
    const env = accessOn();
    const k = await uaKeys();
    const short = b64uEncode(b64uDecode(k.p256dh).slice(0, 64));
    assert.equal((await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(1), keys: { p256dh: short, auth: k.auth } } })).status, 400);
    const auth15 = b64uEncode(crypto.getRandomValues(new Uint8Array(15)));
    assert.equal((await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(1), keys: { p256dh: k.p256dh, auth: auth15 } } })).status, 400);
    const notPoint = b64uEncode(new Uint8Array([4, ...new Uint8Array(64)]));
    assert.equal((await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(1), keys: { p256dh: notPoint, auth: k.auth } } })).status, 400);
    assert.equal((await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: "https://example.com/x", keys: { p256dh: k.p256dh, auth: k.auth } } })).status, 400);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM push_subs").n, 0);
    for (let n = 1; n <= 6; n++) {
      const r = await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(n), keys: { p256dh: k.p256dh, auth: k.auth } } });
      assert.equal(r.status, 201, `sub ${n}`);
    }
    const subs = rows(env, "SELECT endpoint, revoked_at IS NULL AS live, revoked_why FROM push_subs ORDER BY id");
    assert.equal(subs.filter((s) => s.live).length, 5);
    assert.deepEqual({ ...subs[0] }, { endpoint: EP(1), live: 0, revoked_why: "cap" });
    // Every device belongs to the signed-in principal (user:owner today), whatever the email: a subscription another
    // principal holds (a later analyst's, stored here as a synthetic row) answers 409 and is not taken over.
    const k2 = await uaKeys();
    env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('user:other', ?, ?, ?, 'google', ?)").run(EP(7), k2.p256dh, k2.auth, iso(NOW));
    const other = await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(7), keys: { p256dh: k.p256dh, auth: k.auth } } });
    assert.equal(other.status, 409);
    assert.equal(one(env, "SELECT actor FROM push_subs WHERE endpoint = ?", EP(7)).actor, "user:other");
    assert.deepEqual([...new Set(rows(env, "SELECT actor FROM push_subs WHERE endpoint != ?", EP(7)).map((r) => r.actor))], ["user:owner"]);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM push_subs").n, 7);
    // Re-subscribing a revoked endpoint re-activates it (and caps the oldest other).
    assert.equal((await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(1), keys: { p256dh: k.p256dh, auth: k.auth } } })).status, 200);
    assert.equal(one(env, "SELECT revoked_at IS NULL AS live FROM push_subs WHERE endpoint = ?", EP(1)).live, 1);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM push_subs WHERE revoked_at IS NULL AND actor = 'user:owner'").n, 5);
    // Unsubscribe: only the caller's own row.
    assert.equal((await routeCall(env, "/p/api/push/unsubscribe", { json: { endpoint: EP(7) } })).status, 404);
    assert.equal((await routeCall(env, "/p/api/push/unsubscribe", { json: { endpoint: EP(3) } })).status, 200);
    assert.equal(one(env, "SELECT revoked_why FROM push_subs WHERE endpoint = ?", EP(3)).revoked_why, "user");
    const audits = rows(env, "SELECT actor, via, action, target_kind, target_id, before_json, after_json FROM audit_log ORDER BY id");
    assert.deepEqual([...new Set(audits.map((a) => a.action))], ["push_subscribe", "push_unsubscribe"]);
    for (const a of audits) {
      assert.match(a.actor, /^access:[0-9a-f]{16}$/);
      assert.equal(a.target_kind, "push_sub");
      const text = JSON.stringify(a);
      assert.ok(!text.includes("synthetic-endpoint") && !text.includes(k.p256dh) && !text.includes(k.auth) && !text.includes(EMAIL), "no endpoint, key or email");
    }
    assert.deepEqual(JSON.parse(audits.find((a) => a.action === "push_subscribe").after_json), { platform: "google" });
    // Each new device starts with the default choices.
    assert.deepEqual(rows(env, "SELECT category, enabled FROM push_prefs WHERE sub_id = (SELECT id FROM push_subs WHERE endpoint = ?) ORDER BY category", EP(2)),
      [{ category: "aux_foryou", enabled: 1 }, { category: "aux_latest", enabled: 0 }, { category: "coverage_foryou", enabled: 1 },
        { category: "coverage_latest", enabled: 1 }, { category: "show_score", enabled: 1 }]);
  });
});

test("push: four tests in one UTC day give 202, 202, 202, 429; at 00:00Z the next day 202 again; the tick sends pending tests to the person's live subscriptions only", async () => {
  await withAccess(async () => {
    const env = accessOn();
    const me = "user:owner";
    const mine = await addSub(env, 1, { actor: me });
    await addSub(env, 2, { actor: "user:other" });
    await addSub(env, 3, { actor: me });
    env.DB.db.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'user' WHERE endpoint = ?").run(iso(NOW), EP(3));
    const day = Date.UTC(2026, 0, 6, 20, 0);
    const got = [];
    for (let i = 0; i < 4; i++) got.push((await routeCall(env, "/p/api/push/test", { json: {}, now: day + i * 60_000 })).status);
    assert.deepEqual(got, [202, 202, 202, 429]);
    const f = stubFetch(201);
    clearVapidCache();
    const out = await pushTick(env, DEPS, { now: day + 5 * 60_000, clock: () => day + 5 * 60_000, scope: "tests", fetchImpl: f });
    assert.equal(out.tests, 3);
    assert.deepEqual(f.calls.map((c) => c.u), [EP(1), EP(1), EP(1)], "only the person's live subscription");
    const p = await decrypt(new Uint8Array(f.calls[0].init.body), mine);
    assert.deepEqual(p, { v: 2, title: "Zenith test", body: "Alerts work on this device", url: "/p/alerts" });
    assert.deepEqual(p, { ...TEST_PAYLOAD });
    assert.equal(f.calls[0].init.headers.topic, undefined);
    assert.equal((await routeCall(env, "/p/api/push/test", { json: {}, now: Date.UTC(2026, 0, 7, 0, 0) })).status, 202);
    assert.equal(one(env, "SELECT COUNT(*) AS n FROM push_tests").n, 4);
    assert.deepEqual(rows(env, "SELECT status FROM push_tests ORDER BY id").map((r) => r.status), ["sent", "sent", "sent", "pending"]);
    await pushTick(env, DEPS, { now: Date.UTC(2026, 0, 7, 0, 5), scope: "all", fetchImpl: f });
    assert.equal(f.calls.length, 4);
    assert.deepEqual(rows(env, "SELECT status FROM push_tests ORDER BY id").map((r) => r.status), ["sent", "sent", "sent", "sent"]);
  });
});

test("push: at most 3 tests a tick; a test queued more than an hour before the tick (push was off in between) is failed and never sent", async () => {
  clearVapidCache();
  const env = onEnv();
  await addSub(env, 1);
  const q = env.DB.db.prepare("INSERT INTO push_tests (actor, created_at, status) VALUES ('access:0000000000000000', ?, 'pending')");
  q.run(iso(NOW - 7 * 24 * HOUR));
  q.run(iso(NOW - (PUSH_TEST_MAX_AGE_MINUTES + 1) * 60_000));
  for (let i = 0; i < 3; i++) q.run(iso(NOW - 2 * 60_000));
  const f = stubFetch(201);
  const out = await pushTick(env, DEPS, { now: NOW, clock: () => NOW, scope: "tests", fetchImpl: f });
  assert.equal(out.tests, 3, "3 a tick");
  assert.equal(f.calls.length, 1, "only the fresh test is sent");
  assert.deepEqual(rows(env, "SELECT status, sent_at FROM push_tests ORDER BY id"), [
    { status: "failed", sent_at: null }, { status: "failed", sent_at: null }, { status: "sent", sent_at: iso(NOW) },
    { status: "pending", sent_at: null }, { status: "pending", sent_at: null }]);
  await pushTick(env, DEPS, { now: NOW + 5 * 60_000, clock: () => NOW + 5 * 60_000, scope: "tests", fetchImpl: f });
  assert.equal(f.calls.length, 3);
  assert.deepEqual(rows(env, "SELECT status FROM push_tests ORDER BY id").map((r) => r.status), ["failed", "failed", "sent", "sent", "sent"]);
});

async function sha16(s) {
  const d = new Uint8Array(await subtle.digest("SHA-256", enc.encode(s.trim().toLowerCase())));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

// --- The tick (the categories, folding, guards and concurrency are in test/push-alerts.test.js) ---------
test("push: PUSH_FRESH_HOURS and PUSH_MAX_LAG_HOURS equal delivery.js; the push modules import no send path of the other channel", () => {
  assert.equal(PUSH_FRESH_HOURS, LEAD_FRESH_HOURS);
  assert.equal(PUSH_MAX_LAG_HOURS, LEAD_MAX_LAG_HOURS);
  for (const f of ["push.js", "push-routes.js", "webpush.js", "push-sw.js", "push-rules.js"]) {
    const code = readFileSync(new URL(f, SRC), "utf8");
    assert.doesNotMatch(code, /from\s+"\.\/(brief|delivery|tuning|discord)\.js"/, f);
  }
});

test("push: a 307 answer is a failure and is never followed; an endpoint edited to a non-listed host in D1 gets no fetch", async () => {
  clearVapidCache();
  const env = onEnv();
  await addSub(env, 1);
  env.DB.db.prepare("INSERT INTO push_tests (actor, created_at, status) VALUES ('access:0000000000000000', ?, 'pending')").run(iso(NOW - 60_000));
  const f = stubFetch(307);
  await pushTick(env, DEPS, { now: NOW, clock: () => NOW, scope: "tests", fetchImpl: f });
  assert.equal(f.calls.length, 1, "one request, no redirect followed");
  assert.equal(one(env, "SELECT last_status FROM push_subs").last_status, 307);
  assert.equal(one(env, "SELECT status FROM push_tests").status, "failed");
  const env2 = onEnv();
  await addSub(env2, 1);
  env2.DB.db.prepare("UPDATE push_subs SET endpoint = 'https://push.example.com/x'").run();
  env2.DB.db.prepare("INSERT INTO push_tests (actor, created_at, status) VALUES ('access:0000000000000000', ?, 'pending')").run(iso(NOW - 60_000));
  const g = stubFetch(201);
  await pushTick(env2, DEPS, { now: NOW, clock: () => NOW, scope: "tests", fetchImpl: g });
  assert.equal(g.calls.length, 0);
  assert.equal(one(env2, "SELECT status FROM push_tests").status, "failed");
});

// --- P13, P14 ---------------------------------------------------------------------------
function walk(start) {
  const seen = new Set();
  const go = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const m of readFileSync(new URL(f, SRC), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+\.js)"/gm)) go(m[1]);
  };
  go(start);
  return seen;
}

test("push (P13): the push modules, brief-sections.js and portal-brief.js reach neither discord.js nor delivery.js; brief-store.js reaches no delivery.js; push files never name the other channel", () => {
  for (const f of ["webpush.js", "push.js", "push-routes.js", "push-sw.js", "push-rules.js", "push-ops.js", "portal-alerts.js", "brief-sections.js", "portal-brief.js", "portal.js", "portal-static.js", "portal-shell.js"]) {
    const set = walk(f);
    for (const bad of ["discord.js", "delivery.js", "tuning.js", "brief.js"]) assert.ok(!set.has(bad), `${f} reaches ${bad}`);
  }
  // brief-store.js builds the brief through brief.js (which formats with discord.js
  // helpers on main); it still never reaches the Lead sender.
  assert.ok(!walk("brief-store.js").has("delivery.js"));
  // Only index.js imports the senders, and ops-alert.js, which sends alarms about Zenith itself and no page imports.
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js") && !["index.js", "push.js", "ops-alert.js"].includes(f))) {
    const code = readFileSync(new URL(f, SRC), "utf8");
    assert.doesNotMatch(code, /from\s+"\.\/(push|webpush)\.js"/, `${f} imports a push sender`);
  }
  assert.match(readFileSync(new URL("index.js", SRC), "utf8"), /import \{ pushTick, pushReady \} from "\.\/push\.js";/);
  for (const f of readdirSync(SRC).filter((f) => /^(portal|views|brief)/.test(f))) assert.ok(!walk(f).has("ops-alert.js"), `${f} reaches the alarm sender`);
  for (const f of ["webpush.js", "push.js", "push-routes.js", "push-sw.js", "push-rules.js", "push-ops.js", "portal-alerts.js"]) {
    assert.doesNotMatch(readFileSync(new URL(f, SRC), "utf8"), /discord/i, f);
  }
  // The service worker source has no fetch handler and never uses Cache Storage.
  const sw = readFileSync(new URL("push-sw.js", SRC), "utf8");
  assert.doesNotMatch(sw, /addEventListener\(\s*["']fetch["']|caches\.|cache\.add|cache\.put/);
});

// push-sw.js is browser code held as a string, so it holds the browser's fetch under
// the name `http` (the S18 scan matches only the literal fetch call). This pins where
// that alias can go: only the two same-origin push routes, and no other way out.
test("push: the service worker's only network calls are http(\"/p/api/push/key\") and http(\"/p/api/push/subscribe\"), and it has no other fetch-like call", () => {
  const calls = [...SW_SOURCE.matchAll(/\bhttp\(\s*([^,)]*)/g)].map((m) => m[1].trim());
  assert.deepEqual(calls, ['"/p/api/push/key"', '"/p/api/push/subscribe"']);
  // `http` is defined once, from self.fetch, and used only in those two calls.
  assert.equal([...SW_SOURCE.matchAll(/\bhttp\b/g)].length, 1 + calls.length);
  assert.equal([...SW_SOURCE.matchAll(/var http = self\.fetch\.bind\(self\);/g)].length, 1);
  assert.equal([...SW_SOURCE.matchAll(/\bfetch\b/g)].length, 1, "fetch is named only in the alias");
  assert.doesNotMatch(SW_SOURCE, /\bfetch\s*\(|importScripts|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bimport\s*\(|https?:\/\//);
  // No other alias of a global network API, and no computed property access to one.
  assert.doesNotMatch(SW_SOURCE, /self\[|globalThis|\beval\b|Function\(/);
});

test("push (P14): console output over subscribe, a 404, a 429, a timeout, a test send and a tick holds no endpoint, key, JWT or vapid header", async () => {
  const lines = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(saved)) console[k] = (...a) => lines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x) ?? String(x))).join(" "));
  let secrets = [];
  try {
    await withAccess(async () => {
      clearVapidCache();
      const env = accessOn();
      const k = await uaKeys();
      secrets = [EP(9), k.p256dh, k.auth, KEYS.VAPID_PRIVATE_KEY, "synthetic-endpoint", SECRET_TITLE, "TSTQ", "Synthetic Q"];
      await routeCall(env, "/p/api/push/subscribe", { json: { endpoint: EP(9), keys: { p256dh: k.p256dh, auth: k.auth } } });
      await routeCall(env, "/p/api/push/test", { json: {} });
      for (let i = 0; i < 3; i++) await addSub(env, 20 + i, { actor: "user:owner" });
      assert.equal((await pushTick(env, DEPS, { now: NOW - 60_000, clock: () => NOW - 60_000, scope: "all", fetchImpl: stubFetch(201) })).status, "started");
      for (let i = 0; i < 3; i++) await addItem(env.DB, { ticker: "TSTQ", title: `${SECRET_TITLE} ${i}`, nm_first_seen: iso(NOW - 60_000) });
      let n = 0;
      const f = stubFetch(() => [404, 429, "throw", 201][n++ % 4]);
      const r = await pushTick(env, DEPS, { now: NOW, clock: () => NOW, scope: "all", fetchImpl: f });
      assert.ok(f.calls.length >= 3, "the tick sent alerts");
      console.log("push", JSON.stringify(r));
      // A broken table makes a route fail: its log line names the route only.
      env.DB.db.exec("DROP TABLE push_tests");
      await routeCall(env, "/p/api/push/test", { json: {} });
    });
  } finally {
    Object.assign(console, saved);
  }
  assert.ok(lines.some((l) => l.startsWith("push {")), "the tick logged its counts");
  assert.ok(lines.some((l) => l === "push route failed test"), "the failed route logged its name");
  const all = lines.join("\n");
  for (const s of secrets) assert.ok(!all.includes(s), "a capability or key in the logs");
  assert.doesNotMatch(all, /vapid t=|eyJ[A-Za-z0-9_-]{10,}\./);
});

test("push: scripts/vapid-keys.mjs prints only the public key and 'done', pipes values on stdin only, and writes no file (static scan; never run here)", () => {
  const code = readFileSync(new URL("../scripts/vapid-keys.mjs", import.meta.url), "utf8");
  const body = code.replace(/^\s*\/\/.*$/gm, "");
  const logs = [...body.matchAll(/console\.(log|info|warn|debug)\(([^)]*)\)/g)].map((m) => m[2].trim());
  assert.deepEqual(logs, ["publicKey", '"done"'], "the only printed values");
  for (const m of body.matchAll(/console\.error\(([^;]*)\);/g)) assert.doesNotMatch(m[1], /\bjwk\b|\bvalues?\b(?![^"`]*["`])|publicKey|\$\{(value|values|subject|jwk|publicKey)/, "an error line prints a value");
  assert.doesNotMatch(body, /process\.stdout\.write|process\.stderr\.write/);
  assert.doesNotMatch(body, /from\s+"(node:)?fs(\/promises)?"|writeFile|appendFile|createWriteStream/, "writes no file");
  assert.match(body, /stdio: \["pipe", "inherit", "inherit"\]/, "the value goes to the child's stdin");
  assert.match(body, /child\.stdin\.end\(value\)/);
  assert.doesNotMatch(body, /cmdArgs = \[[^\]]*value/, "never an argument");
  // The private value is only ever handed to `put` for zenith-core, never with a config.
  assert.match(body, /\["VAPID_PRIVATE_KEY", null\]/);
  assert.doesNotMatch(body, /\["VAPID_PRIVATE_KEY", config\]/);
});
