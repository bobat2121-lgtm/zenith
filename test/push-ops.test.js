// Phone alerts on GET /v1/ops (push-ops.js): off, no statement and no key; on, counts only (devices, choices on,
// alerts by category and status, sends, tests, last run), never an endpoint, a key or an item; a failed read gives an
// error line and never fails the route. Synthetic rows only.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { pushOps, PUSH_OPS_SQL } = await import("../worker/src/push-ops.js");
const { b64uEncode } = await import("../worker/src/push-routes.js");
const { default: worker } = await import("../worker/src/index.js");

const NOW = Date.UTC(2026, 0, 6, 15, 0);
const iso = (ms) => new Date(ms).toISOString();
async function vapid() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await crypto.subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const KEYS = await vapid();
const EP = (n) => `https://fcm.googleapis.com/fcm/send/synthetic-endpoint-ops-${n}`;
const opsCall = (env) => worker.fetch(new Request("https://zenith.test/v1/ops", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil() {} })
  .then(async (r) => ({ status: r.status, text: await r.text() }));

function seed(db) {
  const d = db.db;
  const sub = d.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at, revoked_at) VALUES ('user:owner', ?, 'k', 'a', 'google', ?, ?)");
  sub.run(EP(1), iso(NOW - 86_400_000), null);
  sub.run(EP(2), iso(NOW - 86_400_000), null);
  sub.run(EP(3), iso(NOW - 86_400_000), iso(NOW - 3_600_000));
  // Device 1: aux_latest on, coverage_latest off; device 2: no rows (the defaults).
  d.prepare("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (1, 'aux_latest', 1, ?), (1, 'coverage_latest', 0, ?)").run(iso(NOW), iso(NOW));
  const al = d.prepare("INSERT INTO push_alerts (category, item_id, status, next_at, created_at) VALUES (?, ?, ?, ?, ?)");
  al.run("coverage_latest", 1, "sent", null, iso(NOW - 600_000));
  al.run("coverage_latest", 2, "folded", null, iso(NOW - 600_000));
  al.run("aux_foryou", 3, "partial", iso(NOW + 60_000), iso(NOW - 600_000));
  al.run("coverage_foryou", 4, "sent", null, iso(NOW - 3 * 86_400_000));
  const se = d.prepare("INSERT INTO push_alert_sends (alert_id, sub_id, status, attempts, at, held) VALUES (?, ?, ?, ?, ?, ?)");
  se.run(1, 1, 201, 1, iso(NOW - 500_000), null);
  se.run(1, 2, 429, 1, iso(NOW - 500_000), null);
  se.run(3, 1, -2, 0, iso(NOW - 500_000), "guard");
  se.run(3, 2, null, 0, iso(NOW - 500_000), null);
  d.prepare("INSERT INTO push_tests (actor, created_at, status) VALUES ('user:owner', ?, 'sent'), ('user:owner', ?, 'pending')").run(iso(NOW - 60_000), iso(NOW - 30_000));
  d.prepare("INSERT INTO meta (key, value) VALUES ('push_seen_at', ?)").run(iso(NOW - 60_000));
}

test("push ops: off (no switch, a bad value, no key) is null with no statement, and /v1/ops has no push key", async () => {
  const trap = new Proxy({}, { get() { throw new Error("DB touched while off"); } });
  for (const env of [{ ...KEYS }, { PUSH_ENABLED: "true", ...KEYS }, { PUSH_ENABLED: "1" }]) {
    assert.equal(await pushOps({ ...env, DB: trap }, { now: NOW, ready: () => { throw new Error("asked"); } }), null);
  }
  const env = { DB: zenithDb(), ...TOKENS, ...KEYS };
  seed(env.DB);
  const r = await opsCall(env);
  assert.equal(r.status, 200);
  assert.equal("push" in JSON.parse(r.text), false);
});

test("push ops: on, the counts (live devices, choices with defaults filled, alerts of the last 24 h by category and status, waiting, sends, tests, last run) and nothing else", async () => {
  const env = { DB: zenithDb(), PUSH_ENABLED: "1", ...KEYS };
  seed(env.DB);
  const out = await pushOps(env, { now: NOW, ready: async () => true });
  assert.deepEqual(out, {
    ready: true,
    last_run_at: iso(NOW - 60_000),
    devices: 2,
    choices_on: { coverage_foryou: 2, coverage_latest: 1, aux_foryou: 2, aux_latest: 1 },
    alerts_24h: { coverage_foryou: {}, coverage_latest: { sent: 1, folded: 1 }, aux_foryou: { partial: 1 }, aux_latest: {} },
    waiting: 1,
    sends_24h: { ok: 1, failed: 1, guard_held: 1, in_flight: 1 },
    tests_24h: { sent: 1, pending: 1 },
  });
  assert.equal((await pushOps(env, { now: NOW })).ready, null, "not asked");
  assert.equal((await pushOps(env, { now: NOW, ready: () => { throw new Error("x"); } })).ready, false);
  // Through the route: the block sits under "push" and holds no endpoint or key.
  const r = await opsCall({ ...env, ...TOKENS });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.equal(body.push.devices, 2);
  assert.equal(body.push.ready, true);
  assert.ok(!r.text.includes("synthetic-endpoint") && !r.text.includes(KEYS.VAPID_PRIVATE_KEY));
});

test("push ops: a failed read gives { ready, error } and the ops route still answers 200", async () => {
  const env = { DB: zenithDb(), PUSH_ENABLED: "1", ...KEYS, ...TOKENS };
  env.DB.db.exec("DROP TABLE push_alert_sends");
  const errs = [];
  const orig = console.error;
  console.error = (...a) => errs.push(a.join(" "));
  try {
    assert.deepEqual(await pushOps(env, { now: NOW, ready: async () => true }), { ready: true, error: "push counts unavailable" });
    const r = await opsCall(env);
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.text).push.error, "push counts unavailable");
  } finally {
    console.error = orig;
  }
  assert.ok(errs.every((e) => !e.includes("synthetic")));
});

test("push ops: EXPLAIN of the reads uses the push indexes", () => {
  const db = zenithDb();
  const plan = (sql, ...b) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...b).map((r) => r.detail).join(" | ");
  assert.match(plan(PUSH_OPS_SQL.alerts, "x"), /push_alerts_day/);
  assert.match(plan(PUSH_OPS_SQL.waiting), /push_alerts_due/);
  assert.match(plan(PUSH_OPS_SQL.sends, "x"), /push_alert_sends_at/);
  assert.match(plan(PUSH_OPS_SQL.devices), /push_subs_live/);
});
