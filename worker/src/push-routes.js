// Phone alerts (web push): the switch and the /p/api/push/* handlers.
// Shipped OFF: until PUSH_ENABLED is "1" and VAPID_PUBLIC_KEY is set (both secrets, set only by the owner), pushOn(env)
// is false, so /s/sw.js and /p/alerts are 404 and every push route below answers 403 or 404.
//
// Order on every push route (the router has already matched the exact path and method and run portalAuth, which makes
// no database call):
//   person check (a portal sign-in: Cloudflare Access with an email, the portal's session cookie, which only the
//   owner's sign-in or a pairing code from a signed-in device mints, or a sign-in through the gate (portal-gate.js);
//   a service token or a bearer never gets further)
//   -> pushOn -> sameOrigin and the JSON content type (POST) -> handler.
// So a caller who is not signed in cannot tell whether push is on.
// A device (push_subs row) belongs to the signed-in person (pushActor: 'user:<principal id>', from portal-auth.js
// principalFor, which portal.js hands in), whichever way they signed in, so one person's devices keep their choices across sign-in methods and a
// later analyst's own Worker keys them to that analyst. Each device holds its four category choices and show_score
// (push_prefs, migration 0058; push-rules.js PUSH_DEFAULTS for a new device).
//
// This module makes no network request. It uses WebCrypto only to check that a subscription's p256dh is a P-256
// point. Sending lives in push.js and webpush.js, which only index.js imports, so no portal module reaches a sender.
// An endpoint is a capability URL: it is never logged, audited or returned, and it travels only in POST bodies.
import { audit } from "./lib.js";
import { sameOrigin } from "./mobile.js";
import { portalHeaders } from "./portal-shell.js";

export const PUSH_SUBS_PER_ACTOR = 5;
export const PUSH_TESTS_PER_DAY = 3;
export const ENDPOINT_MAX = 1024;
const BODY_MAX = 4096;

// --- The four alert categories and a device's choices (push_prefs, migration 0058) ----------
// push-rules.js re-exports these for push.js; they live here so the routes need no other module.
export const CATEGORIES = Object.freeze([
  Object.freeze({ key: "coverage_foryou", label: "Coverage For You", pipeline: "coverage", mode: "foryou" }),
  Object.freeze({ key: "coverage_latest", label: "Coverage Latest", pipeline: "coverage", mode: "latest" }),
  Object.freeze({ key: "aux_foryou", label: "Auxiliary For You", pipeline: "aux", mode: "foryou" }),
  Object.freeze({ key: "aux_latest", label: "Auxiliary Latest", pipeline: "aux", mode: "latest" }),
]);
export const CATEGORY_KEYS = Object.freeze(CATEGORIES.map((c) => c.key));
// show_score: the score in the For You alert's title, on by default (For You alerts carry the score and band); a device
// can turn it off to keep the score off its lock screen.
export const SHOW_SCORE = "show_score";
export const PREF_KEYS = Object.freeze([...CATEGORY_KEYS, SHOW_SCORE]);
// A new device's choices (the owner can change them on /p/alerts).
export const PUSH_DEFAULTS = Object.freeze({ coverage_foryou: 1, coverage_latest: 1, aux_foryou: 1, aux_latest: 0, show_score: 1 });
// ops_alarm: alarms about Zenith itself (ops-alert.js), on by default. A choice of each device like show_score, never one
// of CATEGORIES: no feed, estimate or cursor belongs to it. It exists only while the secret OPS_TOKEN is set (opsOn);
// without it every answer below is what it was before.
export const OPS_ALARM = "ops_alarm";
export const opsOn = (env) => typeof env?.OPS_TOKEN === "string" && env.OPS_TOKEN !== "";
const OPS_PREF_KEYS = Object.freeze([...PREF_KEYS, OPS_ALARM]);
const OPS_PUSH_DEFAULTS = Object.freeze({ ...PUSH_DEFAULTS, [OPS_ALARM]: 1 });
export const prefKeysOf = (env) => (opsOn(env) ? OPS_PREF_KEYS : PREF_KEYS);
export const pushDefaultsOf = (env) => (opsOn(env) ? OPS_PUSH_DEFAULTS : PUSH_DEFAULTS);
// ask_done: a request of the Add news tab has its answer (ask-done.js). No choice of its own: it goes to every device that has
// one of CATEGORIES on.
export const ASK_DONE = "ask_done";
// grader_silent: grading has stopped, or is back (grader-silent.js, switch GRADER_SILENT). To the same devices as ask_done.
export const GRADER_SILENT = "grader_silent";
// That grading stopped, its tries and that it is back are one notification (grader-silent.js: 100 numbers for each stop).
export const silentTopic = (id) => `grading${Math.floor(Number(id) / 100)}`;
export const categoryOf = (key) => CATEGORIES.find((c) => c.key === key) || null;

// prefsOf(rows, env) -> { <pref>: 0|1 } from push_prefs rows, the defaults filling what is missing.
export function prefsOf(rows, env = null) {
  const out = { ...pushDefaultsOf(env) }, known = prefKeysOf(env);
  for (const r of rows || []) if (r && known.includes(r.category)) out[r.category] = Number(r.enabled) === 1 ? 1 : 0;
  return out;
}
export const prefsBooleans = (p, env = null) => Object.fromEntries(prefKeysOf(env).map((k) => [k, Number(p?.[k]) === 1]));

// --- base64url (no Buffer: this runs in the Worker) -----------------------------------
export function b64uDecode(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;
  const t = s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  if (t.length % 4 === 1) return null;
  try {
    const bin = atob(t.padEnd(Math.ceil(t.length / 4) * 4, "="));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
export function b64uEncode(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// A 65-byte uncompressed P-256 point (0x04 || x || y), or null.
export function publicPoint(b64u) {
  const b = b64uDecode(b64u);
  return b && b.length === 65 && b[0] === 4 ? b : null;
}

// The route-side switch: PUSH_ENABLED is exactly "1" and VAPID_PUBLIC_KEY is a
// P-256 point. Env only: no database call, no network. The cron side (push.js
// pushReady) also checks that the private key matches this public key.
export function pushOn(env) {
  return env?.PUSH_ENABLED === "1" && publicPoint(env?.VAPID_PUBLIC_KEY) !== null;
}

// --- The endpoint allow-list (an exact matcher; push.js re-checks before every send) --
const HOST_RULES = [
  [(h) => h === "fcm.googleapis.com", "google"],
  [(h) => h === "updates.push.services.mozilla.com" || h === "push.services.mozilla.com", "mozilla"],
  [(h) => h.endsWith(".push.apple.com"), "apple"],
  [(h) => h.endsWith(".notify.windows.com"), "microsoft"],
];

// allowedEndpoint(raw) -> { platform } for an https URL on a known push service
// (no port, no userinfo, no IP literal, no trailing dot, at most 1,024 chars), else null.
export function allowedEndpoint(raw) {
  if (typeof raw !== "string" || !raw || raw.length > ENDPOINT_MAX) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (!h || h.endsWith(".") || h.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return null;
  for (const [match, platform] of HOST_RULES) if (match(h)) return { platform };
  return null;
}

// A subscription's keys: p256dh a P-256 point that imports as an ECDH public key,
// auth 16 bytes. -> { p256dh, auth } (the base64url strings) or { error }.
export async function subscriptionKeys(keys) {
  const p = publicPoint(keys?.p256dh);
  if (!p) return { error: "keys.p256dh must be a 65-byte P-256 point" };
  try {
    await crypto.subtle.importKey("raw", p, { name: "ECDH", namedCurve: "P-256" }, false, []);
  } catch {
    return { error: "keys.p256dh must be a 65-byte P-256 point" };
  }
  const a = b64uDecode(keys?.auth);
  if (!a || a.length !== 16) return { error: "keys.auth must be 16 bytes" };
  return { p256dh: keys.p256dh, auth: keys.auth };
}

// --- Responses ----------------------------------------------------------------------
const jsonR = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: portalHeaders(null, { "content-type": "application/json; charset=utf-8" }) });

const iso = (ms) => new Date(ms).toISOString();
const utcDayStart = (ms) => `${iso(ms).slice(0, 10)}T00:00:00.000Z`;

async function readJsonBody(request) {
  const t = (request.headers.get("content-type") || "").toLowerCase();
  if (!t.startsWith("application/json")) return { status: 415 };
  let text = "";
  try { text = await request.text(); } catch { return { status: 400 }; }
  if (text.length > BODY_MAX) return { status: 413 };
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? { body: v } : { status: 400 };
  } catch {
    return { status: 400 };
  }
}

// --- Handlers -----------------------------------------------------------------------
// The person a device belongs to: 'user:<principal id>' for a portal sign-in (Access with an email, a session, or the
// sign-in gate) and its principal (portal-auth.js principalFor), else null. Behind the gate the principal id is the
// store's user id, so a gate device is 'user:usr_...'; on this Worker's own address it is 'user:owner'.
export const ACTOR_RE = /^user:[a-z0-9_-]{1,40}$/;
export function pushActor(auth, p) {
  const person = auth?.ok === true && (auth.via === "session" || auth.via === "gate" || (auth.via === "access" && typeof auth.email === "string" && auth.email.trim() !== ""));
  if (!person) return null;
  const actor = p && typeof p.user_id === "string" ? `user:${p.user_id}` : null;
  return actor && ACTOR_RE.test(actor) ? actor : null;
}

const prefRows = async (env, subId) =>
  (await env.DB.prepare("SELECT category, enabled FROM push_prefs WHERE sub_id = ? LIMIT 10").bind(subId).all()).results || [];
// A new device's rows: the defaults, never over a choice already made (a re-subscribe keeps them).
async function seedPrefs(env, subId, t) {
  const defaults = pushDefaultsOf(env);
  for (const k of prefKeysOf(env)) {
    await env.DB.prepare(`INSERT INTO push_prefs (sub_id, universe_id, category, enabled, updated_at) VALUES (?, 'u1', ?, ?, ?)
      ON CONFLICT (sub_id, category) DO NOTHING`).bind(subId, k, defaults[k], t).run();
  }
}
const liveOwn = async (env, actor, endpoint) => {
  if (typeof endpoint !== "string" || !endpoint || endpoint.length > ENDPOINT_MAX) return null;
  const r = await env.DB.prepare("SELECT id, actor, revoked_at FROM push_subs WHERE endpoint = ?").bind(endpoint).first();
  return r && r.actor === actor && r.revoked_at === null ? r : null;
};

// The same browser after its address moved behind the sign-in gate, or back: the row was made as 'user:owner' and the person
// is now a store user (portal-gate.js), or the other way. It keeps its row and its choices, so it never gets an alert twice.
// Only with the subscription's own keys, which only that browser holds, and never from one store user to another.
const changedDoor = (row, actor, keys) => row.p256dh === keys?.p256dh && row.auth === keys?.auth
  && ((row.actor === "user:owner" && actor.startsWith("user:usr_")) || (row.actor.startsWith("user:usr_") && actor === "user:owner"));

// The subscription this browser had before, by its address: the same person's, or with its own keys one made at the other door.
const replacedOwn = async (env, actor, endpoint, keys) => {
  if (typeof endpoint !== "string" || !endpoint || endpoint.length > ENDPOINT_MAX) return null;
  const r = await env.DB.prepare("SELECT id, actor, revoked_at, revoked_why, p256dh, auth FROM push_subs WHERE endpoint = ?").bind(endpoint).first();
  return r && (r.actor === actor || changedDoor(r, actor, keys)) && (r.revoked_at === null || r.revoked_why === "gone_404" || r.revoked_why === "gone_410") ? r : null;
};

async function subscribe(env, whoOf, actor, body, now) {
  const allowed = allowedEndpoint(body.endpoint);
  if (!allowed) return jsonR({ error: "endpoint is not on a known push service" }, 400);
  const keys = await subscriptionKeys(body.keys);
  if (keys.error) return jsonR({ error: keys.error }, 400);
  const t = iso(now);
  const found = await env.DB.prepare("SELECT id, actor, revoked_at, p256dh, auth FROM push_subs WHERE endpoint = ?").bind(body.endpoint).first();
  let id;
  const moved = Boolean(found) && found.actor !== actor && changedDoor(found, actor, keys);
  if (found) {
    if (found.actor !== actor && !moved) return jsonR({ error: "this subscription belongs to another sign-in" }, 409);
    id = found.id;
    if (moved) await env.DB.prepare("UPDATE push_subs SET actor = ? WHERE id = ? AND actor = ?").bind(actor, id, found.actor).run();
    await env.DB.prepare(`UPDATE push_subs SET p256dh = ?, auth = ?, platform = ?, revoked_at = NULL, revoked_why = NULL, fail_count = 0
      WHERE id = ?`).bind(keys.p256dh, keys.auth, allowed.platform, id).run();
  } else {
    const r = await env.DB.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at)
      VALUES ('u1', ?, ?, ?, ?, ?, ?)`).bind(actor, body.endpoint, keys.p256dh, keys.auth, allowed.platform, t).run();
    id = r.meta.last_row_id;
  }
  // The browser replaced this device's subscription (the service worker's pushsubscriptionchange): the new one keeps the
  // old one's choices, and the old one is revoked as replaced. Only the same person's subscription, live or already revoked
  // because the push service answered 404 or 410 for it (the browser can learn of the change after a send did).
  const old = body.old_endpoint !== undefined && body.old_endpoint !== body.endpoint ? await replacedOwn(env, actor, body.old_endpoint, body.old_keys) : null;
  if (old) {
    await env.DB.prepare(`INSERT INTO push_prefs (sub_id, universe_id, category, enabled, updated_at)
      SELECT ?, universe_id, category, enabled, ? FROM push_prefs WHERE sub_id = ?
      ON CONFLICT (sub_id, category) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).bind(id, t, old.id).run();
    await env.DB.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'replaced' WHERE id = ? AND revoked_at IS NULL").bind(t, old.id).run();
  }
  await seedPrefs(env, id, t);
  // At most PUSH_SUBS_PER_ACTOR live subscriptions: the oldest others are revoked as 'cap'.
  const live = (await env.DB.prepare(`SELECT id FROM push_subs WHERE universe_id = 'u1' AND actor = ? AND revoked_at IS NULL
    ORDER BY id LIMIT 50`).bind(actor).all()).results || [];
  const over = live.filter((r) => r.id !== id).slice(0, Math.max(0, live.length - PUSH_SUBS_PER_ACTOR));
  for (const r of over) {
    await env.DB.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'cap' WHERE id = ? AND revoked_at IS NULL").bind(t, r.id).run();
  }
  const who = await whoOf();
  await audit(env.DB, who, { action: "push_subscribe", target_kind: "push_sub", target_id: String(id),
    after: { platform: allowed.platform, ...(old ? { replaced: true } : {}), ...(moved || (old && old.actor !== actor) ? { moved: true } : {}) } });
  return jsonR({ subscribed: true, platform: allowed.platform, prefs: prefsBooleans(prefsOf(await prefRows(env, id), env), env) }, found ? 200 : 201);
}

async function unsubscribe(env, whoOf, actor, body, now) {
  if (typeof body.endpoint !== "string" || !body.endpoint || body.endpoint.length > ENDPOINT_MAX) return jsonR({ error: "endpoint required" }, 400);
  const found = await env.DB.prepare("SELECT id, actor, revoked_at FROM push_subs WHERE endpoint = ?").bind(body.endpoint).first();
  if (!found || found.actor !== actor) return jsonR({ error: "not found" }, 404);
  if (found.revoked_at === null) {
    await env.DB.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'user' WHERE id = ? AND revoked_at IS NULL").bind(iso(now), found.id).run();
    const who = await whoOf();
    await audit(env.DB, who, { action: "push_unsubscribe", target_kind: "push_sub", target_id: String(found.id) });
  }
  return jsonR({ unsubscribed: true });
}

// POST state { endpoint }: this device's choices when the endpoint is the person's live subscription.
async function state(env, actor, body) {
  const own = await liveOwn(env, actor, body.endpoint);
  if (!own) return jsonR({ subscribed: false, prefs: prefsBooleans(pushDefaultsOf(env), env) });
  return jsonR({ subscribed: true, prefs: prefsBooleans(prefsOf(await prefRows(env, own.id), env), env) });
}

// POST prefs { endpoint, prefs: { <category or show_score>: boolean, ... } }: sets those choices for this device.
async function setPrefs(env, whoOf, actor, body, now) {
  const p = body.prefs;
  if (!p || typeof p !== "object" || Array.isArray(p)) return jsonR({ error: "prefs must be an object" }, 400);
  const keys = Object.keys(p);
  if (!keys.length) return jsonR({ error: "prefs is empty" }, 400);
  for (const k of keys) {
    if (!prefKeysOf(env).includes(k)) return jsonR({ error: `unknown choice: use ${prefKeysOf(env).join(", ")}` }, 400);
    if (typeof p[k] !== "boolean") return jsonR({ error: "each choice must be true or false" }, 400);
  }
  if (typeof body.endpoint !== "string" || !body.endpoint || body.endpoint.length > ENDPOINT_MAX) return jsonR({ error: "endpoint required" }, 400);
  const own = await liveOwn(env, actor, body.endpoint);
  if (!own) return jsonR({ error: "not found" }, 404);
  const t = iso(now);
  for (const k of keys) {
    await env.DB.prepare(`INSERT INTO push_prefs (sub_id, universe_id, category, enabled, updated_at) VALUES (?, 'u1', ?, ?, ?)
      ON CONFLICT (sub_id, category) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).bind(own.id, k, p[k] ? 1 : 0, t).run();
  }
  const who = await whoOf();
  await audit(env.DB, who, { action: "push_prefs", target_kind: "push_sub", target_id: String(own.id),
    after: Object.fromEntries(keys.map((k) => [k, p[k]])) });
  return jsonR({ subscribed: true, prefs: prefsBooleans(prefsOf(await prefRows(env, own.id), env), env) });
}

// Queues a test notification for the person's devices. kick (index.js, through ctx.waitUntil) sends it in this request,
// after the response; without one, the next cron tick sends it.
async function queueTest(env, actor, now, kick) {
  const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM push_tests WHERE actor = ? AND created_at >= ?")
    .bind(actor, utcDayStart(now)).first())?.n || 0;
  if (n >= PUSH_TESTS_PER_DAY) return jsonR({ error: `${PUSH_TESTS_PER_DAY} tests a day` }, 429);
  await env.DB.prepare("INSERT INTO push_tests (universe_id, actor, created_at, status) VALUES ('u1', ?, ?, 'pending')").bind(actor, iso(now)).run();
  if (typeof kick === "function") { try { kick(); } catch { /* the next tick sends it */ } }
  return jsonR({ queued: true }, 202);
}

// pushRoute(name, request, env, url, auth, { now, kick, principal, who }) for a ROUTES entry with push: name.
// auth is portalAuth's result and is already ok; principal is principalFor(auth); who() resolves the audit actor
// (portal-auth.js whoForPortal).
export async function pushRoute(name, request, env, url, auth, { now = Date.now(), kick = null, principal = null, who = null } = {}) {
  const actor = pushActor(auth, principal);
  const whoOf = async () => (typeof who === "function" ? who() : null);
  if (!actor) return jsonR({ error: "push needs a portal sign-in" }, 403);
  if (!pushOn(env)) return jsonR({ error: "push is off" }, 404);
  try {
    if (name === "key") return jsonR({ public_key: env.VAPID_PUBLIC_KEY });
    if (!sameOrigin(request, url)) return jsonR({ error: "forbidden" }, 403);
    const read = await readJsonBody(request);
    if (read.status === 415) return jsonR({ error: "content-type must be application/json" }, 415);
    if (read.status === 413) return jsonR({ error: "body too large" }, 413);
    if (!read.body) return jsonR({ error: "body must be a JSON object" }, 400);
    if (name === "subscribe") return await subscribe(env, whoOf, actor, read.body, now);
    if (name === "unsubscribe") return await unsubscribe(env, whoOf, actor, read.body, now);
    if (name === "state") return await state(env, actor, read.body);
    if (name === "prefs") return await setPrefs(env, whoOf, actor, read.body, now);
    if (name === "test") return await queueTest(env, actor, now, kick);
    return jsonR({ error: "not found" }, 404);
  } catch {
    console.error("push route failed", name);
    return jsonR({ error: "push unavailable" }, 500);
  }
}
