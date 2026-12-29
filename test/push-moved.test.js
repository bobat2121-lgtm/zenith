// POST /v1/admin/push-moved (push-moved.js): after PORTAL_PUBLIC closes the portal on this Worker's own address, the
// old door's phone alert subscriptions are revoked where the same platform has at least as many at the gate's address, from
// one person; a platform with fewer gate rows, or gate rows from more than one person, is ambiguous and needs a confirm.
// Made-up values only: example.com and example.workers.dev hosts, synthetic push endpoints, usr_/wsp_ ids of made-up
// characters. A device made on this Worker's own address belongs to user:owner, one made through the gate to user:usr_...
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { sessionEnv, TOKENS, ORIGIN } from "./helpers/portal.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { MOVED_WHY, MOVED_COUNT_SQL, MOVED_REVOKE_SQL } = await import("../worker/src/push-moved.js");
// The cron push stage's own read of live devices (push.js SQL.devices).
const { SQL: PUSH_SQL } = await import("../worker/src/push.js");
const { pushActor } = await import("../worker/src/push-routes.js");
const { principalFor } = await import("../worker/src/portal-auth.js");

const WS = "wsp_0000000000000a01";
const USER_ID = "usr_0000000000000b01";
const USER = `user:${USER_ID}`; // a device made through the gate
const OLD = "user:owner"; // a device made on this Worker's own address
const T0 = "2026-01-06T12:00:00.000Z";
const EP = {
  appleOld: "https://web.push.apple.com/synthetic-old-1",
  appleGate: "https://web.push.apple.com/synthetic-gate-1",
  googleOld: "https://fcm.googleapis.com/fcm/send/synthetic-old-2",
  googleGate: "https://fcm.googleapis.com/fcm/send/synthetic-gate-2",
  mozOld: "https://updates.push.services.mozilla.com/wpush/v2/synthetic-old-3",
  appleOldGone: "https://web.push.apple.com/synthetic-old-4",
};
const PLATFORM = (ep) => (ep.includes("apple") ? "apple" : ep.includes("fcm") ? "google" : "mozilla");

function seed(env) {
  const ins = env.DB.db.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at, revoked_at, revoked_why)
    VALUES ('u1', ?, ?, 'k', 'a', ?, ?, ?, ?)`);
  ins.run(OLD, EP.appleOld, "apple", T0, null, null);
  ins.run(USER, EP.appleGate, "apple", T0, null, null);
  ins.run(OLD, EP.googleOld, "google", T0, null, null);
  ins.run(USER, EP.googleGate, "google", T0, null, null);
  ins.run(OLD, EP.mozOld, "mozilla", T0, null, null); // no gate row on this platform yet
  ins.run(OLD, EP.appleOldGone, "apple", T0, T0, "gone_410"); // already revoked: left exactly as it is
  return env;
}
const subs = (env) => env.DB.db.prepare("SELECT endpoint, actor, revoked_at, revoked_why FROM push_subs ORDER BY id").all().map((r) => ({ ...r }));
const audits = (env) => env.DB.db.prepare("SELECT actor, via, action, target_kind, target_id, after_json FROM audit_log WHERE action = 'push_moved'").all().map((r) => ({ ...r }));
const movedEnv = (extra = {}) => seed(sessionEnv({ TENANT_ID: WS, PORTAL_PUBLIC: "redirect", ZENITH_PUBLIC_URL: "https://zenith-gate.example.workers.dev", ...extra }));
const call = (env, body = {}, token = TOKENS.ADMIN_TOKEN, raw) => worker.fetch(new Request(`${ORIGIN}/v1/admin/push-moved`, { method: "POST",
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: raw !== undefined ? raw : JSON.stringify(body) }), env).then(async (r) => ({ status: r.status, body: await r.json() }));

test("PM-0: the device names this step looks for are the ones the push routes write", () => {
  const gate = { ok: true, mode: "gate", via: "gate", principal: { user_id: USER_ID, workspace_id: WS, role: "analyst", read_only: false } };
  assert.equal(pushActor(gate, principalFor(gate)), USER);
  const session = { ok: true, mode: "session", via: "session" };
  assert.equal(pushActor(session, principalFor(session)), OLD);
  const db = sessionEnv().DB.db;
  const side = (actor) => ({ ...db.prepare("SELECT substr(?1, 1, 9) = 'user:usr_' AS gate, substr(?1, 1, 9) <> 'user:usr_' AS old").get(actor) });
  assert.deepEqual(side(USER), { gate: 1, old: 0 });
  assert.deepEqual(side(OLD), { gate: 0, old: 1 });
  assert.deepEqual(side("access:00000000000000aa"), { gate: 0, old: 1 }, "any other name is an old-address device");
  assert.match(MOVED_COUNT_SQL, /substr\(actor, 1, 9\) = 'user:usr_'/);
  assert.match(MOVED_COUNT_SQL, /substr\(actor, 1, 9\) <> 'user:usr_'/);
});

test("PM-1: admin only; 409 while PORTAL_PUBLIC is on or TENANT_ID is unset; 400 without a JSON object; nothing written", async () => {
  const env = movedEnv();
  const before = subs(env);
  assert.equal((await call(env, {}, TOKENS.GRADER_TOKEN)).status, 403);
  assert.equal((await call(env, {}, TOKENS.APP_TOKEN)).status, 403);
  assert.equal((await call(env, {}, null)).status, 401);
  for (const extra of [{ PORTAL_PUBLIC: undefined }, { PORTAL_PUBLIC: "on" }, { PORTAL_PUBLIC: "yes" }]) {
    const e = movedEnv(extra);
    const r = await call(e, {});
    assert.equal(r.status, 409, JSON.stringify(extra));
    assert.match(r.body.error, /PORTAL_PUBLIC is on/);
    assert.deepEqual(subs(e), before);
  }
  for (const extra of [{ TENANT_ID: undefined }, { TENANT_ID: "owner" }]) {
    const e = movedEnv(extra);
    const r = await call(e, {});
    assert.equal(r.status, 409);
    assert.match(r.body.error, /TENANT_ID/);
    assert.deepEqual(subs(e), before);
  }
  for (const raw of ["", "[]", "null", "not json"]) assert.equal((await call(env, undefined, TOKENS.ADMIN_TOKEN, raw)).status, 400, raw);
  assert.deepEqual(subs(env), before);
  assert.deepEqual(audits(env), []);
});

test("PM-2: dry_run reports per platform and writes nothing", async () => {
  const env = movedEnv();
  const before = subs(env);
  const r = await call(env, { dry_run: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, dry_run: true, portal_public: "redirect", would_revoke: 2, revoked: 0, ambiguous: [], kept: ["mozilla"],
    platforms: [{ platform: "apple", old_live: 1, gate_live: 1, gate_people: 1 }, { platform: "google", old_live: 1, gate_live: 1, gate_people: 1 },
      { platform: "mozilla", old_live: 1, gate_live: 0, gate_people: 0 }] });
  assert.deepEqual(subs(env), before);
  assert.deepEqual(audits(env), []);
  assert.ok(!JSON.stringify(r.body).includes("synthetic"), "never an endpoint");
});

test("PM-3: revokes old-door rows only where the platform has a gate row; gate rows and revoked rows untouched; one audit row", async () => {
  const env = movedEnv();
  const r = await call(env, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.revoked, 2);
  assert.deepEqual(r.body.kept, ["mozilla"]);
  const by = Object.fromEntries(subs(env).map((s) => [s.endpoint, s]));
  for (const ep of [EP.appleOld, EP.googleOld]) {
    assert.equal(by[ep].revoked_why, MOVED_WHY, ep);
    assert.ok(by[ep].revoked_at, ep);
  }
  for (const ep of [EP.appleGate, EP.googleGate, EP.mozOld]) assert.equal(by[ep].revoked_at, null, `${PLATFORM(ep)} stays live`);
  assert.deepEqual([by[EP.appleOldGone].revoked_at, by[EP.appleOldGone].revoked_why], [T0, "gone_410"], "an earlier revoke is never rewritten");
  const a = audits(env);
  assert.equal(a.length, 1);
  assert.deepEqual({ ...a[0], after_json: JSON.parse(a[0].after_json) }, { actor: "admin", via: "token", action: "push_moved", target_kind: "push_sub",
    target_id: "old_address", after_json: { portal_public: "redirect", revoked: 2, platforms: ["apple", "google"], platforms_total: 2,
      confirmed: [], confirmed_total: 0, ambiguous: [], ambiguous_total: 0, kept: ["mozilla"], kept_total: 1 } });
  assert.ok(!a[0].after_json.includes("synthetic"), "the audit row holds no endpoint");
  // The cron's push stage reads live rows only: the gate rows and the kept row.
  const liveIds = [...new Set(env.DB.db.prepare(PUSH_SQL.devices).all().map((x) => x.id))];
  const live = env.DB.db.prepare("SELECT id, endpoint FROM push_subs").all().filter((x) => liveIds.includes(x.id)).map((x) => x.endpoint).sort();
  assert.deepEqual(live, [EP.appleGate, EP.googleGate, EP.mozOld].sort());
  // A second run finds nothing to do and writes no second audit row.
  const again = await call(env, {});
  assert.equal(again.body.revoked, 0);
  assert.equal(again.body.would_revoke, 0);
  assert.equal(audits(env).length, 1);
});

test("PM-4: PORTAL_PUBLIC=off works the same; once the gate row of a platform appears, a later run takes its old rows", async () => {
  const env = movedEnv({ PORTAL_PUBLIC: "off" });
  assert.equal((await call(env, {})).body.portal_public, "off");
  env.DB.db.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at) VALUES ('u1', ?, ?, 'k', 'a', 'mozilla', ?)`)
    .run(USER, "https://updates.push.services.mozilla.com/wpush/v2/synthetic-gate-3", T0);
  const r = await call(env, {});
  assert.equal(r.body.revoked, 1);
  assert.deepEqual(r.body.kept, []);
  assert.equal(subs(env).find((s) => s.endpoint === EP.mozOld).revoked_why, MOVED_WHY);
});

test("PM-5: the statements touch push_subs only, never a gate row, never REPLACE; the revoke re-checks the gate row itself", () => {
  for (const sql of [MOVED_COUNT_SQL, MOVED_REVOKE_SQL]) {
    assert.doesNotMatch(sql, /REPLACE|DELETE|INSERT/i);
    const tables = [...sql.matchAll(/\b(?:FROM|UPDATE|JOIN)\s+([a-z_]+)/gi)].map((m) => m[1]);
    assert.deepEqual([...new Set(tables)], ["push_subs"]);
  }
  assert.match(MOVED_REVOKE_SQL, /substr\(actor, 1, 9\) <> 'user:usr_'/, "old-address actors only");
  assert.match(MOVED_REVOKE_SQL, /SELECT COUNT\(\*\) FROM push_subs g[\s\S]*= 'user:usr_'[\s\S]*>= \?4/, "only while the platform still has the gate rows");
  // A platform whose gate row went away between the count and the write keeps its old rows.
  const env = movedEnv();
  env.DB.db.prepare("UPDATE push_subs SET revoked_at = ?, revoked_why = 'user' WHERE endpoint = ?").run(T0, EP.appleGate);
  const r = env.DB.db.prepare(MOVED_REVOKE_SQL).run("2026-01-07T00:00:00.000Z", "apple", 1, 1);
  assert.equal(Number(r.changes), 0);
  // A platform that gained an old row between the count and the write keeps all of them.
  const env2 = movedEnv();
  env2.DB.db.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at) VALUES ('u1', ?, ?, 'k', 'a', 'google', ?)`)
    .run(OLD, "https://fcm.googleapis.com/fcm/send/synthetic-old-late", T0);
  assert.equal(Number(env2.DB.db.prepare(MOVED_REVOKE_SQL).run("2026-01-07T00:00:00.000Z", "google", 1, 1).changes), 0);
  assert.equal(Number(env2.DB.db.prepare(MOVED_REVOKE_SQL).run("2026-01-07T00:00:00.000Z", "google", 2, 2).changes), 0, "one gate row cannot cover two old rows");
});

// Two devices on one platform used the old door (a phone and a laptop, both apple); only the phone turned alerts on at
// the gate. The counts cannot say which device that was, so the laptop's alerts must not be cut on that alone.
function twoDevices(env) {
  env.DB.db.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at) VALUES ('u1', ?, ?, 'k', 'a', 'apple', ?)`)
    .run(OLD, "https://web.push.apple.com/synthetic-old-laptop", T0);
  return env;
}

test("PM-6: two old rows and one gate row on a platform: ambiguous, both old rows stay live; the other platforms go ahead", async () => {
  const env = twoDevices(movedEnv());
  const dry = await call(env, { dry_run: true });
  assert.deepEqual(dry.body.ambiguous, [{ platform: "apple", old_live: 2, gate_live: 1, gate_people: 1 }]);
  assert.equal(dry.body.would_revoke, 1, "google only");
  const r = await call(env, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.revoked, 1);
  const by = Object.fromEntries(subs(env).map((s) => [s.endpoint, s]));
  for (const ep of [EP.appleOld, "https://web.push.apple.com/synthetic-old-laptop", EP.appleGate, EP.mozOld]) assert.equal(by[ep].revoked_at, null, ep);
  assert.equal(by[EP.googleOld].revoked_why, MOVED_WHY);
  const a = JSON.parse(audits(env)[0].after_json);
  assert.deepEqual([a.platforms, a.ambiguous, a.kept], [["google"], ["apple"], ["mozilla"]]);
  // Once the laptop turns alerts on at the gate too, a later run takes both old rows.
  env.DB.db.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at) VALUES ('u1', ?, ?, 'k', 'a', 'apple', ?)`)
    .run(USER, "https://web.push.apple.com/synthetic-gate-laptop", T0);
  const again = await call(env, {});
  assert.equal(again.body.revoked, 2);
  assert.deepEqual(again.body.ambiguous, []);
});

test("PM-7: gate rows from two people never balance one person's old rows on their own", async () => {
  const env = twoDevices(movedEnv());
  env.DB.db.prepare(`INSERT INTO push_subs (universe_id, actor, endpoint, p256dh, auth, platform, created_at) VALUES ('u1', ?, ?, 'k', 'a', 'apple', ?)`)
    .run("user:usr_0000000000000b02", "https://web.push.apple.com/synthetic-gate-other-person", T0);
  const dry = await call(env, { dry_run: true });
  assert.deepEqual(dry.body.ambiguous, [{ platform: "apple", old_live: 2, gate_live: 2, gate_people: 2 }]);
  await call(env, {});
  assert.equal(subs(env).filter((s) => s.actor === OLD && s.endpoint.includes("apple") && s.revoked_at === null).length, 2);
});

test("PM-8: confirm revokes an ambiguous platform only with its live old_live count; anything else is 409 and writes nothing", async () => {
  const env = twoDevices(movedEnv());
  const before = subs(env);
  for (const confirm of [{ apple: 1 }, { apple: 3 }, { mozilla: 1 }, { google: 1 }, { nope: 1 }]) {
    const r = await call(env, { confirm });
    assert.equal(r.status, 409, JSON.stringify(confirm));
    assert.deepEqual(subs(env), before);
  }
  for (const confirm of [[], "apple", { apple: 0 }, { apple: "2" }, { apple: 1.5 }]) assert.equal((await call(env, { confirm })).status, 400, JSON.stringify(confirm));
  assert.deepEqual(subs(env), before);
  assert.deepEqual(audits(env), []);
  const dry = await call(env, { dry_run: true, confirm: { apple: 2 } });
  assert.equal(dry.body.would_revoke, 3);
  assert.deepEqual(subs(env), before, "a dry run with confirm still writes nothing");
  const r = await call(env, { confirm: { apple: 2 } });
  assert.equal(r.body.revoked, 3);
  assert.deepEqual(r.body.ambiguous, []);
  assert.deepEqual(r.body.kept, ["mozilla"], "a platform with no gate row is never taken");
  assert.equal(subs(env).filter((s) => s.actor === OLD && s.endpoint.includes("apple") && s.revoked_why === MOVED_WHY).length, 2);
  assert.equal(subs(env).find((s) => s.endpoint === EP.appleGate).revoked_at, null);
  const a = JSON.parse(audits(env)[0].after_json);
  assert.deepEqual([a.platforms, a.confirmed, a.ambiguous], [["google"], ["apple"], []]);
});

// --- The order of a move (README, "From codes to the password") -------------------------------------------------------
// One phone at two addresses: the browser gives each address its own subscription, and the push stage sends to every live row.
const { gatePortal } = await import("../worker/src/portal-gate.js");
const { portalRequest } = await import("../worker/src/index.js");
const { vapidKeys, phone } = await import("./helpers/isolation.js");
const { sessionCookie } = await import("./helpers/portal.js");
const GATE_AT = "https://zenith-gate.example.workers.dev";
const PERSON = { user_id: USER_ID, workspace_id: WS, role: "analyst", read_only: false };
async function twoDoors(extra = {}) {
  const env = sessionEnv({ TENANT_ID: WS, PUSH_ENABLED: "1", ZENITH_PUBLIC_URL: GATE_AT, ...await vapidKeys(), ...extra });
  const init = (origin, body, headers = {}) => ({ method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const old = async (name, body) => worker.fetch(new Request(`${ORIGIN}/p/api/push/${name}`, init(ORIGIN, body, { cookie: await sessionCookie(env) })), env);
  const gate = (name, body, who = PERSON) => gatePortal(new Request(`${GATE_AT}/p/api/push/${name}`, init(GATE_AT, body)), who, { env, props: { client: "zenith-gate" }, run: (r, p) => portalRequest(r, env, null, p) });
  const live = () => env.DB.db.prepare("SELECT endpoint, actor FROM push_subs WHERE revoked_at IS NULL ORDER BY id").all().map((r) => ({ ...r }));
  return { env, old, gate, live, moved: (body) => call(env, body) };
}
const subOf = async (name) => { const p = await phone(name); return { endpoint: p.endpoint, keys: p.keys }; };

test("PM-9: the move in its order: off at the old address, on at the new one, and the dry run shows it before anything is closed", async () => {
  const z = await twoDoors(), before = await subOf("before"), after = await subOf("after");
  assert.equal((await z.old("subscribe", before)).status, 201);
  // The sign-in page is open and the old address too. Turned on at the new one first, the phone would get each alert twice.
  assert.equal((await z.gate("subscribe", after)).status, 201);
  assert.equal(z.live().length, 2, "twice: the reason for the order");
  assert.deepEqual((await z.moved({ dry_run: true })).body.platforms, [{ platform: "google", old_live: 1, gate_live: 1, gate_people: 1 }]);
  assert.equal((await z.gate("unsubscribe", after)).status, 200);
  // 1. off at the old address; 2. on at the new one; 3. the dry run, while the old address still answers.
  assert.equal((await z.old("unsubscribe", { endpoint: before.endpoint })).status, 200);
  assert.deepEqual(z.live(), []);
  assert.equal((await z.gate("subscribe", after)).status, 200);
  assert.deepEqual(z.live(), [{ endpoint: after.endpoint, actor: USER }]);
  const dry = await z.moved({ dry_run: true });
  assert.deepEqual([dry.status, dry.body.portal_public, dry.body.would_revoke, dry.body.platforms], [200, "on", 0, [{ platform: "google", old_live: 0, gate_live: 1, gate_people: 1 }]]);
  // While the old address is open only the report runs: a device there turns its alerts off itself.
  assert.equal((await z.moved({})).status, 409);
  assert.equal((await z.moved({ dry_run: "yes" })).status, 409);
});

test("PM-10: the wrong order, the old address closed first: the phone cannot end its old alerts any more, and push-moved does", async () => {
  const z = await twoDoors(), before = await subOf("before"), after = await subOf("after");
  await z.old("subscribe", before);
  z.env.PORTAL_PUBLIC = "redirect";
  assert.equal((await z.old("unsubscribe", { endpoint: before.endpoint })).status, 403);
  await z.gate("subscribe", after);
  assert.equal(z.live().length, 2, "each alert twice");
  assert.equal((await z.moved({ dry_run: true })).body.would_revoke, 1);
  assert.equal((await z.moved({})).body.revoked, 1);
  assert.deepEqual(z.live(), [{ endpoint: after.endpoint, actor: USER }]);
});

test("PM-11: the same address moved behind the gate: a phone keeps its one subscription and its choices", async () => {
  const z = await twoDoors(), sub = await subOf("same");
  await z.old("subscribe", sub);
  await z.old("prefs", { endpoint: sub.endpoint, prefs: { coverage_latest: false } });
  // The settings page asks for its choices, is told that the device is not this person's, and registers it (ALERTS_SCRIPT load).
  assert.equal((await (await z.gate("state", { endpoint: sub.endpoint })).json()).subscribed, false);
  const wrong = await subOf("other");
  assert.equal((await z.gate("subscribe", { ...sub, keys: wrong.keys })).status, 409, "the address of a subscription alone is not the browser");
  const r = await z.gate("subscribe", sub), body = await r.json();
  assert.deepEqual([r.status, body.prefs.coverage_latest, body.prefs.coverage_foryou], [200, false, true]);
  assert.deepEqual(z.live(), [{ endpoint: sub.endpoint, actor: USER }]);
  // Never from one store user to another.
  assert.equal((await z.gate("subscribe", sub, { ...PERSON, user_id: "usr_0000000000000b02" })).status, 409);
  assert.equal(z.live()[0].actor, USER);
  // Back at the old door, should the gate be taken away.
  assert.equal((await z.old("subscribe", sub)).status, 200);
  assert.deepEqual(z.live(), [{ endpoint: sub.endpoint, actor: OLD }]);
  assert.deepEqual(z.env.DB.db.prepare("SELECT json_extract(after_json, '$.moved') AS m FROM audit_log WHERE action = 'push_subscribe' ORDER BY id").all().map((x) => x.m), [null, 1, 1]);
});

test("PM-12: after a browser kept its subscription, an old row is a device that has not opened the page: none goes without a confirm", async () => {
  const z = await twoDoors(), phoneSub = await subOf("phone"), tablet = await subOf("tablet");
  await z.old("subscribe", phoneSub);
  await z.old("subscribe", tablet);
  await z.gate("subscribe", phoneSub);
  z.env.PORTAL_PUBLIC = "redirect";
  const r = await z.moved({});
  assert.deepEqual([r.status, r.body.revoked, r.body.ambiguous], [200, 0, [{ platform: "google", old_live: 1, gate_live: 1, gate_people: 1 }]]);
  assert.equal(z.live().length, 2, "the tablet keeps its alerts");
  await z.gate("subscribe", tablet);
  assert.deepEqual(z.live().map((x) => x.actor), [USER, USER]);
});

// The service worker as a browser runs it when the push service renews the subscription (push-sw.js): its requests go to the gate.
async function renewed(z, old, next, { toJSON = true } = {}) {
  const { SW_SOURCE } = await import("../worker/src/push-sw.js");
  const on = {}, sent = [];
  const json = (s) => ({ endpoint: s.endpoint, expirationTime: null, keys: s.keys });
  const self = { addEventListener: (n, fn) => { on[n] = fn; }, location: { origin: GATE_AT }, clients: {},
    registration: { pushManager: { subscribe: async () => ({ toJSON: () => json(next) }) } },
    fetch: async (path, init) => {
      if (path === "/p/api/push/key") return Response.json({ public_key: z.env.VAPID_PUBLIC_KEY });
      const r = await z.gate("subscribe", JSON.parse(init.body));
      sent.push({ status: r.status, ...await r.clone().json() });
      return r;
    } };
  new Function("self", SW_SOURCE)(self);
  let settled;
  on.pushsubscriptionchange({ oldSubscription: { endpoint: old.endpoint, ...(toJSON ? { toJSON: () => json(old) } : {}) }, waitUntil: (p) => { settled = p; } });
  await settled;
  return sent;
}

test("PM-13: the address moved, and the browser renewed its subscription before anyone opened Phone alerts: the choices pass over and one stays live", async () => {
  const z = await twoDoors(), old = await subOf("first"), next = await subOf("renewed");
  await z.old("subscribe", old);
  await z.old("prefs", { endpoint: old.endpoint, prefs: { coverage_latest: false, aux_latest: true } });
  const [sent] = await renewed(z, old, next);
  assert.deepEqual([sent.status, sent.prefs.coverage_latest, sent.prefs.aux_latest], [201, false, true]);
  assert.deepEqual(z.live(), [{ endpoint: next.endpoint, actor: USER }]);
  assert.equal(z.env.DB.db.prepare("SELECT revoked_why FROM push_subs WHERE endpoint = ?").get(old.endpoint).revoked_why, "replaced");
  assert.deepEqual(JSON.parse(z.env.DB.db.prepare("SELECT after_json FROM audit_log WHERE action = 'push_subscribe' ORDER BY id DESC").get().after_json), { platform: "google", replaced: true, moved: true });
});

test("PM-13b: without the old one's keys, with wrong ones, or from another store user, the old subscription is left alone", async () => {
  const z = await twoDoors(), old = await subOf("first"), wrong = await subOf("wrong");
  await z.old("subscribe", old);
  const tries = [undefined, null, "x", {}, wrong.keys, { p256dh: old.keys.p256dh }];
  for (const [i, old_keys] of tries.entries()) {
    const sub = await subOf(`new-${i}`), r = await z.gate("subscribe", { ...sub, old_endpoint: old.endpoint, old_keys });
    assert.equal(r.status, 201, JSON.stringify(old_keys));
    await z.gate("unsubscribe", sub);
    assert.deepEqual(z.live(), [{ endpoint: old.endpoint, actor: OLD }], JSON.stringify(old_keys));
  }
  // A browser that hands over the address alone gets the usual choices, and the push service ends the old one.
  const next = await subOf("renewed"), [sent] = await renewed(z, old, next, { toJSON: false });
  assert.deepEqual([sent.status, z.live().length], [201, 2]);
  // From one store user to another nothing passes, not even with the keys.
  const last = await subOf("last");
  assert.equal((await z.gate("subscribe", { ...last, old_endpoint: next.endpoint, old_keys: next.keys }, { ...PERSON, user_id: "usr_0000000000000b02" })).status, 201);
  assert.equal(z.live().length, 3);
});
