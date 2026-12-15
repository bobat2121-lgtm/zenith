// Phone alerts (push.js pushTick): the four categories, asked of the feeds themselves (onlyIds), once per item, category
// and device, safe to run every minute and at once. Synthetic rows only (Testco titles, news.example.com, push endpoints
// with synthetic paths on the public push-service hosts); covered tickers and catalog keys are picked at run time and
// never written down.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { newDb, spyDb } from "./helpers/portal.js";

hookJsonImports();
const { pushTick, SCOPES, TEST_PAYLOAD } = await import("../worker/src/push.js");
const R = await import("../worker/src/push-rules.js");
const { feedHandlers } = await import("../worker/src/index.js");
const { b64uEncode, b64uDecode } = await import("../worker/src/push-routes.js");
const { clearVapidCache } = await import("../worker/src/webpush.js");
const { isWideNetSource, isRecordSource } = await import("../worker/src/records.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const TAGCOV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role !== "rival");
const ownKeys = (t) => keys(COVERED.sources).filter((k) => COVERED.sources[k] === t && !k.startsWith("edgar_") && !isRecordSource(k) && !isWideNetSource(k));
const [T] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t) && ownKeys(t).length >= 1 && (CP[TAGCOV]?.affects || []).includes(t));
const [OWN] = ownKeys(T);
const PARTNER = keys(CP).find((k) => CP[k].role === "relationship" && (CP[k].affects || []).includes(T) && !isWideNetSource(k));
const AUXSRC = keys(AUX.sources).find((k) => !AUX.sources[k].drain && !isWideNetSource(k) && !Object.prototype.hasOwnProperty.call(CP, k)) || "syn_src_aux";

const subtle = crypto.subtle;
const enc = new TextEncoder();
const MIN = 60_000, HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 0, 6, 15, 0);
const iso = (ms) => new Date(ms).toISOString();
const EP = (n) => `https://fcm.googleapis.com/fcm/send/synthetic-endpoint-${n}`;

async function vapidKeys() {
  const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const KEYS = await vapidKeys();
const onEnv = (db = newDb()) => ({ DB: db, PUSH_ENABLED: "1", ...KEYS });
const deps = (env) => ({ feeds: feedHandlers(env) });
async function uaKeys() {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
  return { pub, priv: kp.privateKey, p256dh: b64uEncode(pub), auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))) };
}
const UA = await uaKeys();
async function hkdf(salt, ikm, info, bytes) {
  const k = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}
async function decrypt(body, ua = UA) {
  const asPub = body.slice(21, 21 + body[20]);
  const asKey = await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: asKey }, ua.priv, 256));
  const ikm = await hkdf(b64uDecode(ua.auth), ecdh, new Uint8Array([...enc.encode("WebPush: info\0"), ...ua.pub, ...asPub]), 32);
  const salt = body.slice(0, 16);
  const key = await subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const out = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, key, body.slice(21 + body[20])));
  return JSON.parse(new TextDecoder().decode(out.slice(0, out.lastIndexOf(2))));
}

const rows = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const one = (env, sql, ...a) => ({ ...env.DB.db.prepare(sql).get(...a) });

// A device: subscribed 10 hours before NOW, with optional choices.
function addSub(env, n, { created = iso(NOW - 10 * HOUR), prefs = {}, actor = "user:owner" } = {}) {
  const id = Number(env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES (?, ?, ?, ?, 'google', ?)")
    .run(actor, EP(n), UA.p256dh, UA.auth, created).lastInsertRowid);
  for (const [k, v] of Object.entries(prefs)) {
    env.DB.db.prepare("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (?, ?, ?, ?)").run(id, k, v ? 1 : 0, created);
  }
  return id;
}
// The cursors as a run left them a minute ago, at the newest rows (what came before never alerts).
function prime(env, at = NOW - MIN) {
  const m = one(env, "SELECT (SELECT MAX(id) FROM items) AS ci, (SELECT MAX(id) FROM aux_items) AS ai, (SELECT MAX(id) FROM grades) AS cg, (SELECT MAX(id) FROM aux_grades) AS ag");
  const set = env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  for (const [k, v] of [["push_c_item", m.ci], ["push_a_item", m.ai], ["push_c_grade", m.cg], ["push_a_grade", m.ag]]) set.run(k, String(v || 0));
  for (const k of ["push_c_rel", "push_a_rel"]) set.run(k, `${iso(at)}|${"0".repeat(19)}`);
  set.run("push_seen_at", iso(at));
}

let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: OWN, role: null, seen: iso(NOW - 5 * MIN), published: iso(NOW - 20 * MIN), state: "pending", story_key: null, admit: null,
    released_at: null, title: `Testco synthetic release ${n}`, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, story_key, admit, released_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, ?, ?, ?, ?, ?)`)
    .run(90_000 + n, it.source_key, it.ticker, `https://news.example.com/pa/${n}`, it.title, it.published, it.seen, it.seen, it.state,
      it.role, it.role ? it.ticker : null, it.story_key, it.admit, it.released_at).lastInsertRowid);
}
function grade(env, itemId, score = 70, { dup_of = null } = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, 'syn_run', 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, T, score, band, dup_of == null ? null : String(dup_of), iso(NOW)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: AUXSRC, seen: iso(NOW - 5 * MIN), published: iso(NOW - 20 * MIN), state: "pending", story_key: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, story_key) VALUES (?, ?, 'synent', 'Synent (synthetic note)', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?)`)
    .run(95_000 + n, it.source_key, `https://news.example.com/pb/${n}`, `Testco synthetic aux news ${n}`, it.published, it.seen, it.seen, it.state, it.story_key).lastInsertRowid);
}
function auxGrade(env, itemId, score = 75) {
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, graded_at) VALUES (?, 'syn_aux', 'Synent', NULL, ?, ?, 'Synthetic aux why', '[]', '[]', 0.7, 1, ?)`).run(itemId, score, band, iso(NOW)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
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
const tick = (env, scope, f, now = NOW) => pushTick(env, deps(env), { now, scope, fetchImpl: f });
const payloads = async (f) => Promise.all(f.calls.map(async (c) => ({ u: c.u, p: await decrypt(new Uint8Array(c.init.body)), topic: c.init.headers.topic })));
const alerts = (env) => rows(env, "SELECT category, item_id, status FROM push_alerts ORDER BY id");

// --- Off ------------------------------------------------------------------------------------------------
test("alerts: off (no switch, a bad switch value, no keys, a mismatched key): every scope makes no statement and no fetch", async () => {
  const other = await vapidKeys();
  for (const env of [{ ...KEYS }, { PUSH_ENABLED: "true", ...KEYS }, { PUSH_ENABLED: "1" }, { PUSH_ENABLED: "1", ...KEYS, VAPID_PRIVATE_KEY: other.VAPID_PRIVATE_KEY }, {}]) {
    for (const scope of SCOPES) {
      clearVapidCache();
      const spy = spyDb(newDb());
      const f = stubFetch();
      assert.deepEqual(await pushTick({ ...env, DB: spy }, { feeds: { coverage: () => { throw new Error("no"); }, aux: () => { throw new Error("no"); } } },
        { now: NOW, scope, fetchImpl: f }), { status: "off" });
      assert.equal(spy.seen.length, 0, `${scope}: no prepare`);
      assert.equal(f.calls.length, 0);
    }
  }
});

// --- Start and resume ---------------------------------------------------------------------------------
test("alerts: the first run starts from now and alerts nothing older; a gap over 3 hours starts again from now", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  cov(env);
  const f = stubFetch();
  assert.equal((await tick(env, "coverage", f)).status, "started");
  assert.equal((await tick(env, "coverage", f, NOW + MIN)).status, "ok");
  assert.equal(f.calls.length, 0);
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM push_alerts").n, 0);
  // A new row, then nothing runs for 4 hours: the restart skips it.
  cov(env, { seen: iso(NOW + 2 * MIN) });
  const r = await tick(env, "all", f, NOW + 4 * HOUR);
  assert.equal(r.status, "started");
  assert.equal(f.calls.length, 0);
  assert.equal(one(env, "SELECT value FROM meta WHERE key = 'push_seen_at'").value, iso(NOW + 4 * HOUR));
});

// --- Latest and For You -------------------------------------------------------------------------------
test("alerts: a fresh coverage row gives one Latest POST in the coverage scope (name · New, its text, its item page, tag and topic c<id>); the next run sends nothing", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  prime(env);
  const id = cov(env, { title: "Testco synthetic contract award" });
  const f = stubFetch(201);
  const r = await tick(env, "coverage", f);
  assert.equal(r.status, "ok");
  assert.equal(r.decided.latest, 1);
  assert.equal(r.sent, 1);
  const [c] = await payloads(f);
  assert.equal(c.u, EP(1));
  assert.deepEqual(c.p, { v: 2, title: `${T} · New`, body: "Testco synthetic contract award", url: `/p/item?kind=coverage&id=${id}`, tag: `c${id}`, renotify: true });
  assert.equal(c.topic, `c${id}`);
  assert.deepEqual(alerts(env), [{ category: "coverage_latest", item_id: id, status: "sent" }]);
  await tick(env, "all", f, NOW + MIN);
  assert.equal(f.calls.length, 1, "once per item, category and device");
});

test("alerts: a grade of 70 gives a For You POST in the coverage-graded scope, '<name> · For You · Digest' with no score; a device with show_score sees '<name> · 70 Digest'", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1, { prefs: { coverage_latest: 0 } });
  addSub(env, 2, { prefs: { coverage_latest: 0, show_score: 1 } });
  prime(env);
  const id = cov(env);
  const f = stubFetch(201);
  await tick(env, "coverage", f);
  assert.equal(f.calls.length, 0, "Latest is off on both devices");
  grade(env, id, 70);
  const r = await tick(env, "coverage-graded", f, NOW + MIN);
  assert.equal(r.decided.foryou, 1);
  const got = await payloads(f);
  assert.deepEqual(got.map((x) => [x.u, x.p.title]), [[EP(1), `${T} · For You · Digest`], [EP(2), `${T} · 70 Digest`]]);
  assert.doesNotMatch(JSON.stringify(got[0].p), /70/);
  assert.deepEqual(rows(env, "SELECT grade_id IS NOT NULL AS g, score, band, status FROM push_alerts"), [{ g: 1, score: 70, band: "digest", status: "sent" }]);
  // A grade under 60 is no For You alert.
  const low = cov(env);
  grade(env, low, 55);
  await tick(env, "coverage-graded", f, NOW + 2 * MIN);
  assert.equal(f.calls.length, 2);
});

test("alerts: not alerted: skipped, held (until released), muted, a wide-net row under 40 (until a grade of 40+), first seen 80 h ago, first seen 100 h after published, undated and first seen over an hour ago", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  // Ids 1..8 first, so the two held rows released together are ids 9 and 10 (the release cursor orders 9 before 10).
  for (let i = 0; i < 8; i++) cov(env, { seen: iso(NOW - 99 * HOUR), state: "skipped" });
  const h9 = cov(env, { admit: "source_cap" });
  const h10 = cov(env, { admit: "source_cap" });
  prime(env);
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_src_muted', 'mute', ?)").run(iso(NOW));
  cov(env, { state: "skipped" });
  cov(env, { admit: "source_cap" });
  cov(env, { source_key: "syn_src_muted" });
  const wide = cov(env, { source_key: TAGCOV, role: CP[TAGCOV]?.role });
  cov(env, { seen: iso(NOW - 80 * HOUR), published: iso(NOW - 81 * HOUR) });
  cov(env, { published: iso(NOW - 101 * HOUR) });
  cov(env, { published: null, seen: iso(NOW - 61 * MIN) });
  const undatedNew = cov(env, { published: null, seen: iso(NOW - 10 * MIN) });
  const f = stubFetch(201);
  const r = await tick(env, "coverage", f);
  assert.deepEqual(alerts(env).filter((a) => a.status === "sent").map((a) => a.item_id), [undatedNew], "only the undated row first seen 10 minutes ago");
  assert.equal(r.stale, 3, "the old, the late and the undated row seen an hour ago are stale (final)");
  // The two held rows are released in one pass: both alert.
  env.DB.db.prepare("UPDATE items SET released_at = ? WHERE id IN (?, ?)").run(iso(NOW + 30_000), h9, h10);
  await tick(env, "coverage", f, NOW + MIN);
  assert.deepEqual(alerts(env).filter((a) => a.status === "sent").map((a) => a.item_id).sort((a, b) => a - b), [h9, h10, undatedNew].sort((a, b) => a - b));
  assert.match(one(env, "SELECT value FROM meta WHERE key = 'push_c_rel'").value, new RegExp(`\\|0{17}${h10}$`));
  // The wide-net row graded 45 comes out from behind the wide-net row.
  grade(env, wide, 45);
  await tick(env, "coverage-graded", f, NOW + 2 * MIN);
  assert.ok(alerts(env).some((a) => a.item_id === wide && a.category === "coverage_latest" && a.status === "sent"));
  assert.equal(f.calls.length, 4);
});

test("alerts: one alert per story: a copy folded under an alerted card never alerts; a better copy arriving later is folded", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  prime(env);
  const f = stubFetch(201);
  const first = PARTNER ? cov(env, { source_key: PARTNER, role: CP[PARTNER].role, story_key: "syn:story:pa" }) : cov(env);
  await tick(env, "coverage", f);
  assert.equal(f.calls.length, 1);
  if (PARTNER) {
    // The covered company's own release of the same story: it becomes the card, the partner's article folds under it.
    const better = cov(env, { story_key: "syn:story:pa", seen: iso(NOW - 4 * MIN) });
    await tick(env, "coverage", f, NOW + MIN);
    assert.equal(f.calls.length, 1, "no second alert for the story");
    assert.deepEqual(one(env, "SELECT status, story_of IS NOT NULL AS s FROM push_alerts WHERE item_id = ?", better), { status: "folded", s: 1 });
  }
  // A grader duplicate of the first card folds under it: never a card, never an alert.
  const dup = cov(env);
  await tick(env, "coverage", f, NOW + 2 * MIN);
  assert.equal(f.calls.length, 2, "the duplicate arrived as its own card first (pending)");
  grade(env, first, 72);
  const dup2 = cov(env);
  grade(env, dup2, null, { dup_of: first });
  await tick(env, "all", f, NOW + 3 * MIN);
  assert.ok(!alerts(env).some((a) => a.item_id === dup2 && a.status === "sent"), "a folded duplicate is never sent");
  assert.ok(alerts(env).some((a) => a.item_id === dup));
});

test("alerts: choices: Auxiliary Latest is off by default; a device with Coverage Latest off gets nothing; two devices with different choices; a device made after the alert gets nothing", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  addSub(env, 2, { prefs: { coverage_latest: 0, aux_latest: 1 } });
  prime(env);
  const c = cov(env);
  const a = aux(env);
  const f = stubFetch(201);
  await tick(env, "all", f);
  const got = await payloads(f);
  assert.deepEqual(got.map((x) => [x.u, x.p.tag]).sort(), [[EP(1), `c${c}`], [EP(2), `a${a}`]].sort());
  assert.equal(got.find((x) => x.u === EP(2)).p.title, "Synent · New");
  // A device subscribed after these alerts were made gets none of them, even on a retry.
  addSub(env, 3, { created: iso(NOW + 30_000) });
  env.DB.db.prepare("UPDATE push_alerts SET status = 'partial', next_at = ?").run(iso(NOW));
  await tick(env, "all", f, NOW + MIN);
  assert.ok(!f.calls.some((x) => x.u === EP(3)));
  // Aux For You: a grade of 75.
  auxGrade(env, a, 75);
  await tick(env, "aux-graded", f, NOW + 2 * MIN);
  const fy = (await payloads(f)).filter((x) => x.p.title.includes("For You"));
  // Device 3 subscribed before this For You alert was made, so it gets it.
  assert.deepEqual(fy.map((x) => [x.u, x.p.title]).sort(), [[EP(1), "Synent · For You · Digest"], [EP(2), "Synent · For You · Digest"], [EP(3), "Synent · For You · Digest"]]);
});

// --- Guards, retries, revokes -------------------------------------------------------------------------
test("alerts: the daily guard holds the 301st send of a device and counts it (never retried); the per-run cap defers and never drops", async () => {
  clearVapidCache();
  const env = onEnv();
  const s1 = addSub(env, 1);
  addSub(env, 2);
  prime(env);
  const ins = env.DB.db.prepare("INSERT INTO push_alert_sends (alert_id, sub_id, status, attempts, at) VALUES (?, ?, 201, 1, ?)");
  for (let i = 0; i < R.PUSH_DEVICE_DAILY_GUARD; i++) ins.run(100_000 + i, s1, iso(NOW - HOUR));
  cov(env);
  const f = stubFetch(201);
  const r = await tick(env, "coverage", f);
  assert.equal(r.guard_held, 1);
  assert.deepEqual(f.calls.map((c) => c.u), [EP(2)]);
  assert.deepEqual(one(env, "SELECT status, held FROM push_alert_sends WHERE sub_id = ? AND alert_id < 100000", s1), { status: -2, held: "guard" });
  // The per-run cap: 40 rows to three devices is 120 sends: 100 now, 20 in the next run.
  const env2 = onEnv();
  addSub(env2, 1);
  addSub(env2, 2);
  addSub(env2, 3);
  prime(env2);
  for (let i = 0; i < 40; i++) cov(env2);
  const g = stubFetch(201);
  const a = await tick(env2, "coverage", g);
  assert.equal(g.calls.length, R.PUSH_SENDS_PER_RUN);
  assert.ok(a.deferred >= 1);
  await tick(env2, "all", g, NOW + MIN);
  assert.equal(g.calls.length, 120);
  assert.equal(one(env2, "SELECT COUNT(*) AS n FROM push_alerts WHERE status = 'sent'").n, 40);
  assert.equal(one(env2, "SELECT COUNT(*) AS n FROM push_alert_sends").n, 120, "each device once per alert");
});

test("alerts: 404 and 410 revoke the device; 429 retries at +1 and +5 minutes and fails after 3 attempts; a guard-held device is never re-claimed meanwhile", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  addSub(env, 2);
  prime(env);
  cov(env);
  const r = await tick(env, "coverage", stubFetch((u) => (u === EP(1) ? 404 : 410)));
  assert.equal(r.revoked, 2);
  assert.deepEqual(rows(env, "SELECT revoked_why FROM push_subs ORDER BY id").map((x) => x.revoked_why), ["gone_404", "gone_410"]);

  const env2 = onEnv();
  const held = addSub(env2, 1);
  addSub(env2, 2);
  prime(env2);
  const ins = env2.DB.db.prepare("INSERT INTO push_alert_sends (alert_id, sub_id, status, attempts, at) VALUES (?, ?, 201, 1, ?)");
  for (let i = 0; i < R.PUSH_DEVICE_DAILY_GUARD; i++) ins.run(100_000 + i, held, iso(NOW - HOUR));
  cov(env2);
  const busy = stubFetch(429);
  await tick(env2, "coverage", busy);
  const st = () => one(env2, "SELECT status, attempts, next_at FROM push_alerts");
  assert.deepEqual(st(), { status: "partial", attempts: 1, next_at: iso(NOW + MIN) });
  await tick(env2, "all", busy, NOW + 30_000);
  assert.equal(busy.calls.length, 1, "not due yet");
  await tick(env2, "all", busy, NOW + MIN);
  assert.deepEqual(st(), { status: "partial", attempts: 2, next_at: iso(NOW + 6 * MIN) });
  await tick(env2, "all", busy, NOW + 6 * MIN);
  assert.deepEqual(st(), { status: "failed", attempts: 3, next_at: null });
  assert.deepEqual(busy.calls.map((c) => c.u), [EP(2), EP(2), EP(2)], "the guard-held device was never sent to");
  assert.deepEqual(one(env2, "SELECT status, held, attempts FROM push_alert_sends WHERE sub_id = ? AND alert_id < 100000", held), { status: -2, held: "guard", attempts: 0 });
  await tick(env2, "all", busy, NOW + 60 * MIN);
  assert.equal(busy.calls.length, 3, "a failed alert is done");
});

// --- Concurrency ----------------------------------------------------------------------------------------
test("alerts: concurrent runs (coverage, all, coverage-graded) give exactly one POST per item, category and device", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  addSub(env, 2, { prefs: { aux_latest: 1 } });
  prime(env);
  const ids = [cov(env), cov(env), cov(env)];
  aux(env);
  grade(env, ids[0], 80);
  const f = stubFetch(201);
  await Promise.all([tick(env, "coverage", f), tick(env, "all", f), tick(env, "coverage-graded", f), tick(env, "aux", f)]);
  await Promise.all([tick(env, "all", f, NOW + MIN), tick(env, "coverage", f, NOW + MIN), tick(env, "coverage-graded", f, NOW + MIN)]);
  await tick(env, "all", f, NOW + 2 * MIN);
  const keysOf = (await payloads(f)).map((x) => `${x.u}|${x.p.tag}|${x.p.title.includes("For You") ? "fy" : "la"}`);
  assert.equal(new Set(keysOf).size, keysOf.length, "no device got one alert twice");
  // 3 coverage Latest + 1 For You to each device, and 1 aux Latest to device 2.
  assert.equal(keysOf.length, 2 * 4 + 1);
});

test("alerts: two runs sending one alert at once, one device answering 429: the alert ends partial with its retry time (the lease holds)", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  addSub(env, 2);
  prime(env);
  cov(env);
  const f = stubFetch((u) => (u === EP(2) ? 429 : 201));
  await Promise.all([tick(env, "coverage", f), tick(env, "all", f)]);
  assert.deepEqual(one(env, "SELECT status, next_at, lease FROM push_alerts"), { status: "partial", next_at: iso(NOW + MIN), lease: null });
  assert.equal(f.calls.length, 2);
  await tick(env, "all", stubFetch(201), NOW + MIN);
  assert.equal(one(env, "SELECT status FROM push_alerts").status, "sent");
});

test("alerts: two copies of one story arriving across two concurrent runs give one alert", async () => {
  if (!PARTNER) return;
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  prime(env);
  const f = stubFetch(201);
  cov(env, { source_key: PARTNER, role: CP[PARTNER].role, story_key: "syn:story:race" });
  const p1 = tick(env, "coverage", f);
  cov(env, { story_key: "syn:story:race" });
  await Promise.all([p1, tick(env, "all", f), tick(env, "coverage", f)]);
  await tick(env, "all", f, NOW + MIN);
  assert.equal(f.calls.length, 1, "one alert for the story");
});

test("alerts: a queued test goes out in the tests scope with no cursor and no device read, claimed once under concurrent runs", async () => {
  clearVapidCache();
  const env = onEnv();
  addSub(env, 1);
  env.DB.db.prepare("INSERT INTO push_tests (actor, created_at, status) VALUES ('user:owner', ?, 'pending')").run(iso(NOW - MIN));
  const spy = spyDb(env.DB);
  const f = stubFetch(201);
  const r = await Promise.all([pushTick({ ...env, DB: spy }, deps(env), { now: NOW, scope: "tests", fetchImpl: f }), tick(env, "tests", f), tick(env, "all", f)]);
  assert.equal(r[0].status, "ok");
  assert.equal(f.calls.length, 1, "one send for one test");
  assert.deepEqual(await decrypt(new Uint8Array(f.calls[0].init.body)), TEST_PAYLOAD);
  assert.ok(spy.seen.every((s) => !/FROM meta|push_prefs/.test(s)), "the tests scope reads no cursor and no choices");
  assert.equal(one(env, "SELECT status FROM push_tests").status, "sent");
  assert.equal(one(env, "SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'push_%'").n > 0, true, "the all run started the cursors");
});

// --- Rules ------------------------------------------------------------------------------------------------
test("alerts: freshFor, the payload clip (512 bytes) and storyIds", () => {
  const card = (o) => ({ item_id: 7, ticker: "TST", title: "Testco synthetic title", first_seen: iso(NOW - HOUR), published: iso(NOW - 2 * HOUR), ...o });
  assert.equal(R.freshFor("latest", card(), NOW), true);
  assert.equal(R.freshFor("latest", card({ first_seen: iso(NOW - 73 * HOUR), published: iso(NOW - 74 * HOUR) }), NOW), false);
  assert.equal(R.freshFor("latest", card({ published: iso(NOW - 74 * HOUR) }), NOW), false);
  assert.equal(R.freshFor("latest", card({ published: null, first_seen: iso(NOW - 59 * MIN) }), NOW), true);
  assert.equal(R.freshFor("latest", card({ published: null, first_seen: iso(NOW - 61 * MIN) }), NOW), false);
  assert.equal(R.freshFor("foryou", card({ published: null, first_seen: iso(NOW - 61 * MIN) }), NOW), true);
  const p = R.alertPayload("coverage_foryou", card({ headline: "€".repeat(400), score: 95, band: "lead" }));
  assert.ok(enc.encode(JSON.stringify(p)).length <= 512);
  assert.equal(p.title, "TST · For You · Lead");
  assert.equal(R.alertPayload("coverage_foryou", card({ score: 95, band: "lead" }), { score: true }).title, "TST · 95 Lead");
  assert.equal(R.alertPayload("coverage_latest", card({ headline: "Synthetic headline", headline_tag: "order" })).body, "Synthetic headline - order");
  assert.deepEqual(R.storyIds({ item_id: 7, dups: { items: [{ item_id: 8 }, { item_id: 7 }, { item_id: "x" }] }, stored_band: "duplicate", dup_of: "9" }).sort(), [8, 9]);
  assert.deepEqual(R.PUSH_DEFAULTS, { coverage_foryou: 1, coverage_latest: 1, aux_foryou: 1, aux_latest: 0, show_score: 0 });
  assert.deepEqual(R.CATEGORIES.map((c) => c.label), ["Coverage For You", "Coverage Latest", "Auxiliary For You", "Auxiliary Latest"]);
});
