// Phone alerts on the minute tick (index.js hooks ARRIVALS and GRADED, minute-tick.js): one push stage after each
// ingest, the sweep last on every tick, and one alert path for a grade submit. Synthetic rows only (example.com pages,
// Testco titles, push endpoints with synthetic paths on a public push-service host); the covered own-channel key is
// picked from the bundled catalog at run time and never written down. Every fetch is a stub.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { b64uEncode } = await import("../worker/src/push-routes.js");
const { clearVapidCache } = await import("../worker/src/webpush.js");
const { priorityKeys } = await import("../worker/src/grader-fire.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const OWN = priorityKeys().coverage.find((k) => !k.startsWith("edgar_") && typeof COVERED.sources[k] === "string");
const T = COVERED.sources[OWN];
const EP = (n) => `https://fcm.googleapis.com/fcm/send/synthetic-minute-endpoint-${n}`;
const PAGE = `<html><body><article><h1>Synthetic release</h1>${"<p>Testco announced a synthetic order for robots worth $5 million and expects delivery next quarter.</p>".repeat(6)}</article></body></html>`;

const subtle = crypto.subtle;
async function vapidKeys() {
  const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const KEYS = await vapidKeys();
const ua = await (async () => {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return { p256dh: b64uEncode(new Uint8Array(await subtle.exportKey("raw", kp.publicKey))), auth: b64uEncode(crypto.getRandomValues(new Uint8Array(16))) };
})();

const newEnv = (extra = {}) => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done'), ('aux_owner_cleanup', 'done')").run();
  return env;
};
const pushOnEnv = (extra = {}) => newEnv({ PUSH_ENABLED: "1", ...KEYS, ...extra });
const rows = (env, sql, ...a) => env.DB.db.prepare(sql).all(...a).map((r) => ({ ...r }));
const alerts = (env) => rows(env, "SELECT category, item_id, status FROM push_alerts ORDER BY id");

// A device subscribed a day ago, with optional choices.
function addSub(env, n, prefs = {}) {
  const at = iso(Date.now() - DAY);
  const id = Number(env.DB.db.prepare("INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('user:owner', ?, ?, ?, 'google', ?)")
    .run(EP(n), ua.p256dh, ua.auth, at).lastInsertRowid);
  for (const [k, v] of Object.entries(prefs)) env.DB.db.prepare("INSERT INTO push_prefs (sub_id, category, enabled, updated_at) VALUES (?, ?, ?, ?)").run(id, k, v ? 1 : 0, at);
  return id;
}
// The alert cursors as a run left them a minute ago, at the newest rows (what came before never alerts).
function prime(env) {
  const at = Date.now() - MIN;
  const m = rows(env, "SELECT (SELECT MAX(id) FROM items) AS ci, (SELECT MAX(id) FROM aux_items) AS ai, (SELECT MAX(id) FROM grades) AS cg, (SELECT MAX(id) FROM aux_grades) AS ag")[0];
  const set = env.DB.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  for (const [k, v] of [["push_c_item", m.ci], ["push_a_item", m.ai], ["push_c_grade", m.cg], ["push_a_grade", m.ag]]) set.run(k, String(v || 0));
  for (const k of ["push_c_rel", "push_a_rel"]) set.run(k, `${iso(at)}|${"0".repeat(19)}`);
  set.run("push_seen_at", iso(at));
}
let seq = 0;
// A news-monitor row of the covered own channel, first seen `ago` ms before now.
const nmRow = (env, ago = 30_000) => {
  seq++;
  const t = iso(Date.now() - ago);
  env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)")
    .run(OWN, `https://example.com/syn/pm-${seq}`, `Testco synthetic release ${seq}`, t, t);
};
// A pending coverage row already in zenith-db, first seen 5 minutes ago.
function covItem(env) {
  seq++;
  const t = iso(Date.now() - 5 * MIN);
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, nm_first_seen, ingested_at, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`).run(80_000 + seq, OWN, T, `https://example.com/syn/pm-${seq}`, `Testco synthetic release ${seq}`, t, t, t).lastInsertRowid);
}

function stubFetch() {
  const calls = [];
  const fn = async (u) => {
    const url = String(u);
    calls.push(url);
    if (url.startsWith("https://fcm.googleapis.com/")) return new Response(null, { status: 201 });
    if (/example\.com\/syn\//.test(url)) return new Response(PAGE, { status: 200, headers: { "content-type": "text/html" } });
    return new Response("", { status: 404 });
  };
  fn.calls = calls;
  fn.pushes = () => calls.filter((u) => u.startsWith("https://fcm.googleapis.com/"));
  return fn;
}
// Runs body with the stub fetch and the console captured (the arguments joined by spaces, one entry per call).
async function harness(f, body) {
  const lines = [];
  const real = globalThis.fetch;
  globalThis.fetch = f;
  const spies = ["log", "warn", "error"].map((m) => mock.method(console, m, (...a) => lines.push(`${m === "log" ? "" : `${m} `}${a.map(String).join(" ")}`)));
  try { await body(); return lines; } finally { for (const s of spies) s.mock.restore(); globalThis.fetch = real; }
}
async function scheduled(env, cron, at) {
  const waits = [];
  await worker.scheduled({ cron, scheduledTime: at }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
}
// The minute and full ticks after now: a scheduled time on a minute that is not, and one that is, a multiple of 5.
const minuteAt = () => { const m = Math.floor(Date.now() / MIN); return (m % 5 === 0 ? m + 1 : m) * MIN; };
const fullAt = () => Math.floor(Date.now() / (5 * MIN)) * 5 * MIN;
async function gradeSubmit(env, itemId, score) {
  const waits = [];
  const res = await worker.fetch(new Request("https://zenith.test/v1/grades", { method: "POST",
    headers: { authorization: `Bearer ${TOKENS.ADMIN_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ grades: [{ item_id: itemId, score, why: "Synthetic why", read_source: true, confidence: 0.7, flags: ["reason:material"] }] }) }),
  env, { waitUntil: (p) => waits.push(p) });
  const body = await res.json();
  await Promise.all(waits);
  return { status: res.status, body };
}
// Statements recorded on env.DB (sql text only).
function recorded(env) {
  const raw = env.DB, log = [];
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), exec: (s) => raw.exec(s), prepare: (s) => { log.push(String(s)); return raw.prepare(s); },
    batch: (s) => raw.batch(s) };
  return log;
}
const pushSql = (log) => log.filter((s) => /\bpush_|'push/.test(s));

test("PM-1 a minute tick (MINUTE_TICK on, push on) sends one Latest alert for a new arrival, exactly once across later minute and full ticks", async () => {
  clearVapidCache();
  const env = pushOnEnv({ MINUTE_TICK: "on" });
  addSub(env, 1);
  nmRow(env, 40 * DAY); // an earlier poll row, so the next one is not the source's seed
  const f = stubFetch();
  // The first minute tick starts the alert cursors at the newest rows (the old poll row never alerts).
  await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  assert.equal(f.pushes().length, 0);
  nmRow(env);
  const lines = await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  const [item] = rows(env, "SELECT id FROM items ORDER BY id DESC LIMIT 1");
  assert.deepEqual(f.pushes(), [EP(1)], lines.join("\n"));
  assert.deepEqual(alerts(env), [{ category: "coverage_latest", item_id: item.id, status: "sent" }]);
  // A stage after the ingest that inserted a row (none after the aux ingest, which inserted nothing); the alert went out
  // in that stage. The sweep found nothing more, so it logged nothing (an idle stage is silent).
  const push = lines.filter((l) => l.startsWith("push "));
  assert.deepEqual(push.map((l) => l.split(" ").slice(0, 2).join(" ")), ["push coverage"], lines.join("\n"));
  assert.equal(JSON.parse(push[0].split(" ").slice(2).join(" ")).sent, 1);
  // Later minute ticks and a full tick send nothing more.
  await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  await harness(f, () => scheduled(env, "* * * * *", fullAt()));
  assert.equal(f.pushes().length, 1, "once per item, category and device");
});

test("PM-2 a grade submit sends one For You alert through GRADED only (one push stage, coverage-graded); the next tick's sweep sends nothing more", async () => {
  clearVapidCache();
  for (const minute of [undefined, "on"]) {
    const env = pushOnEnv(minute ? { MINUTE_TICK: minute } : {});
    addSub(env, 1, { coverage_latest: 0 });
    const id = covItem(env);
    prime(env);
    const f = stubFetch();
    let res;
    const lines = await harness(f, async () => { res = await gradeSubmit(env, id, 80); });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.accepted, 1);
    assert.deepEqual(lines.filter((l) => l.startsWith("push ")).map((l) => l.split(" ").slice(0, 2).join(" ")), ["push coverage-graded"], "one alert path, not two");
    assert.deepEqual(f.pushes(), [EP(1)]);
    assert.deepEqual(alerts(env), [{ category: "coverage_foryou", item_id: id, status: "sent" }]);
    // The next full tick (and minute tick) runs the sweep, which never sends the alert a second time.
    await harness(f, () => scheduled(env, "*/5 * * * *", fullAt()));
    if (minute) await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
    assert.equal(f.pushes().length, 1, String(minute));
  }
});

test("PM-3 MINUTE_TICK off, push on: the 5-minute tick runs one push stage right after an ingest that inserted rows, none after one that inserted nothing, and the sweep last", async () => {
  clearVapidCache();
  const env = pushOnEnv();
  addSub(env, 1);
  prime(env);
  nmRow(env, 40 * DAY);
  nmRow(env);
  // A queued test, so the sweep has something to do (and a log line).
  env.DB.db.prepare("INSERT INTO push_tests (actor, created_at, status) VALUES ('user:owner', ?, 'pending')").run(iso(Date.now()));
  const f = stubFetch();
  const lines = (await harness(f, () => scheduled(env, "*/5 * * * *", fullAt()))).filter((l) => !l.startsWith("warn") && !l.startsWith("error"));
  const labels = lines.map((l) => (l.startsWith("push ") ? l.split(" ").slice(0, 2).join(" ") : l.split(" ")[0]));
  const at = (l) => labels.indexOf(l);
  assert.deepEqual(labels.filter((l) => l.startsWith("push")), ["push coverage", "push all"], labels.join(", "));
  assert.equal(at("push coverage"), at("ingest") + 1);
  assert.equal(JSON.parse(lines[at("push coverage")].split(" ").slice(2).join(" ")).sent, 1);
  assert.equal(labels.at(-1), "push all", "the sweep comes last");
  assert.equal(JSON.parse(lines.at(-1).split(" ").slice(2).join(" ")).tests, 1);
  assert.equal(f.pushes().length, 2, "the Latest alert and the test");
  // The every-minute cron at :x0/:x5 with MINUTE_TICK off is the same tick; its other minutes do nothing.
  const other = await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  assert.deepEqual(other, []);
});

test("PM-4 push off (PUSH_ENABLED unset or not 1): the hooks are no-ops: no push statement, no push request, no push log line, on minute, full and grade-submit paths", async () => {
  clearVapidCache();
  for (const off of [{}, { PUSH_ENABLED: "0" }]) {
    const env = newEnv({ MINUTE_TICK: "on", ...KEYS, ...off });
    addSub(env, 1);
    prime(env);
    nmRow(env, 40 * DAY);
    nmRow(env);
    const log = recorded(env);
    const f = stubFetch();
    const lines = await harness(f, async () => {
      await scheduled(env, "* * * * *", minuteAt());
      await scheduled(env, "* * * * *", fullAt());
    });
    const [item] = rows(env, "SELECT id FROM items ORDER BY id DESC LIMIT 1");
    assert.ok(item, "the minute tick ingested");
    const graded = await harness(f, async () => { assert.equal((await gradeSubmit(env, item.id, 85)).status, 200); });
    assert.deepEqual(pushSql(log), [], JSON.stringify(off));
    assert.equal(f.pushes().length, 0);
    assert.deepEqual([...lines, ...graded].filter((l) => /^(warn |error )?push/.test(l)), []);
    assert.deepEqual(alerts(env), []);
  }
});

test("PM-5 a grade submit's For You stage stops at PUSH_GRADED_SENDS sends (the rest deferred, never dropped); the next tick's sweep sends the rest", async () => {
  clearVapidCache();
  const { PUSH_GRADED_SENDS } = await import("../worker/src/push-rules.js");
  const env = pushOnEnv();
  const n = PUSH_GRADED_SENDS + 5;
  for (let i = 1; i <= n; i++) addSub(env, i, { coverage_latest: 0 });
  const id = covItem(env);
  prime(env);
  const f = stubFetch();
  const lines = await harness(f, async () => { assert.equal((await gradeSubmit(env, id, 80)).status, 200); });
  const push = lines.filter((l) => l.startsWith("push "));
  assert.deepEqual(push.map((l) => l.split(" ")[1]), ["coverage-graded"], lines.join("\n"));
  assert.equal(f.pushes().length, PUSH_GRADED_SENDS);
  assert.equal(JSON.parse(push[0].split(" ").slice(2).join(" ")).deferred, 1);
  await harness(f, () => scheduled(env, "*/5 * * * *", fullAt()));
  assert.equal(f.pushes().length, n);
  assert.equal(new Set(f.pushes()).size, n, "each device once");
  assert.deepEqual(alerts(env), [{ category: "coverage_foryou", item_id: id, status: "sent" }]);
});

test("PM-6 an arrival stage stops at PUSH_ARRIVALS_SENDS sends, and the sweep that ends the same minute tick sends the rest; an idle minute tick logs no push line", async () => {
  clearVapidCache();
  const { PUSH_ARRIVALS_SENDS } = await import("../worker/src/push-rules.js");
  const env = pushOnEnv({ MINUTE_TICK: "on" });
  const n = PUSH_ARRIVALS_SENDS + 5;
  for (let i = 1; i <= n; i++) addSub(env, i, { coverage_foryou: 0, aux_foryou: 0 });
  nmRow(env, 40 * DAY);
  const f = stubFetch();
  await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  nmRow(env);
  const lines = await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  const push = lines.filter((l) => l.startsWith("push "));
  assert.deepEqual(push.map((l) => l.split(" ")[1]), ["coverage", "all"], lines.join("\n"));
  const [stage, sweep] = push.map((l) => JSON.parse(l.split(" ").slice(2).join(" ")));
  assert.equal(stage.deferred, 1);
  assert.equal(sweep.sent, 1);
  assert.equal(f.pushes().length, n);
  assert.equal(new Set(f.pushes()).size, n, "each device once");
  // Nothing new: no push log line at all.
  const idle = await harness(f, () => scheduled(env, "* * * * *", minuteAt()));
  assert.deepEqual(idle.filter((l) => /^(warn |error )?push/.test(l)), []);
  assert.equal(f.pushes().length, n);
});

test("PM-6 a card that rises in the second grading (again-grades.js) alerts at once, and once", async () => {
  clearVapidCache();
  const env = pushOnEnv();
  addSub(env, 1, { coverage_latest: 0 });
  const id = covItem(env);
  prime(env);
  const f = stubFetch();
  await harness(f, () => gradeSubmit(env, id, 50));
  assert.equal(f.pushes().length, 0);
  env.DB.db.exec(`INSERT INTO again_grades (pipeline, item_id, ticker, first_grade_id, stands_grade_id, first_run_id, first_score, state, made_at, tries)
    SELECT 'coverage', item_id, ticker, id, id, 'syn-run-first', score, 'due', graded_at, 0 FROM grades`);
  const post = async (path, body) => {
    const waits = [];
    const res = await worker.fetch(new Request(`https://zenith.test${path}`, { method: "POST", headers: { authorization: `Bearer ${TOKENS.GRADER_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
      env, { waitUntil: (p) => waits.push(p) });
    const out = await res.json();
    await Promise.all(waits);
    return out;
  };
  const grades = [{ item_id: id, score: 85, why: "Synthetic why", read_source: true, confidence: 0.7, flags: ["reason:material"] }];
  await harness(f, async () => {
    const c = await post("/v1/again/claim", { run_id: "syn-run-second" });
    for (const want of [1, 0]) assert.equal((await post("/v1/again/grades", { claim_id: c.claim_id, run_id: "syn-run-second", grades })).accepted, want);
  });
  assert.deepEqual(f.pushes(), [EP(1)]);
  assert.deepEqual(alerts(env), [{ category: "coverage_foryou", item_id: id, status: "sent" }]);
  await harness(f, () => scheduled(env, "*/5 * * * *", fullAt()));
  assert.equal(f.pushes().length, 1);
});
