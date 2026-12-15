// Phone alerts: the settings page /p/alerts (portal-alerts.js) and the shell around it. 404 while push is off; while on,
// the four choices and show_score as toggles (disabled until the script reads this device), the defaults, the public key
// in a data- attribute, a live 7-day estimate per choice from the tab's own list, and the "not ready" line. Every other
// page keeps its bytes with push on apart from the two More links. Synthetic rows only (example.com, covered tickers
// taken from covered.json at run time and never written down here).
import test from "node:test";
import assert from "node:assert/strict";
import { addItem, addGrade } from "./helpers/d1.js";
import { hookJsonImports } from "./helpers/worker-env.js";
import { pfetch, sessionEnv, sessionCookie, stripNonce } from "./helpers/portal.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const A = await import("../worker/src/portal-alerts.js");
const { page, ALERTS_LINK } = await import("../worker/src/portal-shell.js");
const { b64uEncode } = await import("../worker/src/push-routes.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 6, 15, 0);
const iso = (ms) => new Date(ms).toISOString();
async function vapid() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await crypto.subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
const KEYS = await vapid();
const ON = { PUSH_ENABLED: "1", ...KEYS };
const jsonRes = (items) => new Response(JSON.stringify({ items }), { status: 200, headers: { "content-type": "application/json" } });
const card = (seenAgoMs, pubAgoMs = null) => ({ item_id: 1, first_seen: iso(NOW - seenAgoMs), published: pubAgoMs === null ? null : iso(NOW - pubAgoMs) });

test("alerts page: recentCount counts the last 7 days, drops late finds and marks a full list as capped with its span; estimateText words it", () => {
  const WEEK = 7 * DAY;
  assert.deepEqual(A.recentCount([card(DAY), card(2 * DAY, 2 * DAY + 3_600_000), card(8 * DAY), card(DAY, 5 * DAY), { first_seen: null }], NOW), { n: 2, capped: false, span: WEEK });
  const full = Array.from({ length: 200 }, (_, i) => card(i * 60_000));
  assert.deepEqual(A.recentCount(full, NOW), { n: 200, capped: true, span: 199 * 60_000 });
  assert.deepEqual(A.recentCount([...full.slice(0, 199), card(9 * DAY)], NOW), { n: 199, capped: false, span: WEEK });
  // A busy list: 800 cards in 7 days (about 114 a day) fills one read of 200 in about 1.75 days; the estimate is the rate
  // over that span, not 200 / 7.
  const busy = Array.from({ length: 800 }, (_, i) => card(Math.round((i + 0.5) * (WEEK / 800)))).slice(0, 200);
  const e = A.recentCount(busy, NOW);
  assert.equal(e.capped, true);
  assert.equal(A.estimateText(e), "About 115 a day (from the last 2 days)");
  assert.equal(A.estimateText(null), "Estimate unavailable");
  assert.equal(A.estimateText({ n: 0, capped: false }), "None in the last 7 days");
  assert.equal(A.estimateText({ n: 3, capped: false }), "About 3 a week (last 7 days)");
  assert.equal(A.estimateText({ n: 30, capped: false }), "About 4 a day (last 7 days)");
  assert.equal(A.estimateText({ n: 200, capped: true, span: 2 * DAY }), "About 100 a day (from the last 2 days)");
  assert.equal(A.estimateText({ n: 200, capped: true, span: DAY }), "About 200 a day (from the last day)");
  assert.equal(A.estimateText({ n: 200, capped: true, span: 10 * 3_600_000 }), "About 480 a day (from the last 10 hours)");
  assert.equal(A.estimateText({ n: 200, capped: true, span: 60_000 }), "About 4800 a day (from the last hour)", "at least an hour");
  assert.equal(A.estimateText({ n: 200, capped: true }), "About 29 a day (from the last 7 days)");
});

test("alerts page: the view asks each tab's own list once, shows four choices and the score toggle with the defaults, disabled until the script reads the device; a failed read says unavailable; not ready says so", async () => {
  const asked = [];
  const feeds = {
    coverage: async (qs) => { asked.push(["coverage", qs]); return jsonRes(qs.includes("min_score") ? [card(DAY), card(2 * DAY)] : Array.from({ length: 21 }, () => card(DAY))); },
    aux: async (qs) => { asked.push(["aux", qs]); if (qs.includes("min_score")) throw new Error("synthetic"); return new Response("no", { status: 500 }); },
  };
  const out = await A.alertsView({ auth: { ok: true, via: "session" }, env: { ...ON }, now: NOW, feeds, pushReady: async () => true, nonce: "n" });
  assert.equal(out.title, "Phone alerts");
  assert.equal(out.active, "alerts");
  const body = String(out.body);
  assert.deepEqual(asked.map(([p, qs]) => `${p} ${qs}`).sort(), ["aux limit=200&min_score=60", "aux order=newest&fold=latest&wide=split&limit=200",
    "coverage min_score=60&limit=200", "coverage order=newest&fold=latest&wide=split&limit=200"].map((s) => s.replace("limit=200&min_score=60", "min_score=60&limit=200")).sort());
  const prefs = [...body.matchAll(/<input type="checkbox" data-pref="([a-z_]+)"( checked)? disabled>/g)].map((m) => [m[1], !!m[2]]);
  assert.deepEqual(prefs, [["coverage_foryou", true], ["coverage_latest", true], ["aux_foryou", true], ["aux_latest", false], ["show_score", true]]);
  assert.match(body, /Coverage<\/h2>.*For You.*About 2 a week.*Latest.*About 3 a day.*Auxiliary<\/h2>.*For You.*Estimate unavailable.*Latest.*Estimate unavailable/s);
  assert.ok(body.includes(`data-key="${KEYS.VAPID_PUBLIC_KEY}"`));
  assert.match(body, /data-defaults="\{&quot;coverage_foryou&quot;:true,&quot;coverage_latest&quot;:true,&quot;aux_foryou&quot;:true,&quot;aux_latest&quot;:false,&quot;show_score&quot;:true\}"/);
  assert.doesNotMatch(body, /sending keys are not complete/);
  const notReady = String((await A.alertsView({ auth: { ok: true, via: "session" }, env: { ...ON }, now: NOW, feeds: {}, pushReady: async () => false })).body);
  assert.match(notReady, /Alerts cannot be sent yet: the sending keys are not complete\./);
  assert.equal(notReady.split("Estimate unavailable").length - 1, 4, "no feeds: every estimate unavailable");
  assert.equal((await A.alertsView({ auth: { ok: false } })).status, 403);
});

test("alerts page: through the Worker, the estimate reads the real lists (a fresh covered card counts on Coverage Latest; a 70 grade on Coverage For You)", async () => {
  const T = COVERED.tickers.find((t) => /^[A-Z]{2,5}$/.test(t));
  const key = Object.keys(COVERED.sources).find((k) => COVERED.sources[k] === T && !k.startsWith("edgar_") && !k.startsWith("widenet_"));
  const env = sessionEnv(ON);
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    const id = await addItem(env.DB, { ticker: T, source_key: key, title: `Synthetic alert estimate ${i}`, url: `https://example.com/alerts/${i}`,
      nm_first_seen: iso(now - (i + 1) * 3_600_000), published: iso(now - (i + 2) * 3_600_000) });
    if (i === 0) await addGrade(env.DB, id, { score: 70, graded_at: iso(now - 1_800_000) });
  }
  const r = await pfetch(worker, env, "/p/alerts", { cookie: await sessionCookie(env, now) });
  assert.equal(r.status, 200);
  assert.match(r.text, /Coverage<\/h2>.*For You.*About 1 a week.*Latest.*About 3 a week.*Auxiliary<\/h2>.*None in the last 7 days.*None in the last 7 days/s);
  assert.ok(!r.text.includes("Synthetic alert estimate"), "no item text on the page");
});

test("alerts page: with push on, every other page differs only by the two More links (the Brief line: test/push-auth.test.js); off, no link and /p/alerts is 404 for every method", async () => {
  const offEnv = sessionEnv({ ...KEYS });
  const onEnv = sessionEnv(ON);
  const now = Date.now();
  const link = `<a href="${ALERTS_LINK[2]}">${ALERTS_LINK[1]}</a>`;
  for (const path of ["/p/today", "/p/c", "/p/search", "/p/archive", "/p/coverage", "/p/aux"]) {
    const off = await pfetch(worker, offEnv, path, { cookie: await sessionCookie(offEnv, now) });
    const on = await pfetch(worker, onEnv, path, { cookie: await sessionCookie(onEnv, now) });
    assert.equal(on.status, off.status, path);
    // The page's clock (the date line and the Remove control's shown-at stamp) is taken out: two requests, two times.
    const clock = (t) => t.replace(/<div class="eyebrow">[^<]*<\/div>/, "").replace(/ data-rm-at="[^"]*"/, "");
    const a = clock(stripNonce(off.text, off.headers));
    const b = clock(stripNonce(on.text, on.headers));
    assert.equal(b.split(link).length - 1, 2, `${path}: the link twice`);
    assert.equal(b.split(link).join(""), a, `${path}: otherwise the same bytes`);
  }
  for (const method of ["GET", "HEAD", "POST"]) {
    const r = await pfetch(worker, offEnv, "/p/alerts", { method, cookie: await sessionCookie(offEnv, now), ...(method === "POST" ? { json: {} } : {}) });
    assert.equal(r.status, 404, method);
  }
  // page() without the flags is byte-identical to page() with them false.
  const args = { title: "T", active: "today", body: "b", nonce: "fixednonce", mode: "session", now: NOW };
  assert.equal(page(args), page({ ...args, alerts: false, alertsPage: false }));
  assert.doesNotMatch(page({ ...args, alerts: true }), /data-push-settings|al-row/);
  assert.match(page({ ...args, alerts: true, alertsPage: true }), /\.al-row\{.*\[data-push-settings\]/s);
});

test("alerts page: the settings script posts only state, prefs, subscribe, test and unsubscribe, same origin, and sets text with textContent", async () => {
  const { ALERTS_SCRIPT } = await import("../worker/src/portal-shell.js");
  const posts = [...ALERTS_SCRIPT.matchAll(/post\("([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual([...new Set(posts)], ["/p/api/push/prefs", "/p/api/push/state", "/p/api/push/subscribe", "/p/api/push/test", "/p/api/push/unsubscribe"]);
  assert.doesNotMatch(ALERTS_SCRIPT, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|fetch\(/);
  assert.doesNotMatch(ALERTS_SCRIPT, /https?:\/\//);
  assert.match(ALERTS_SCRIPT, /register\("\/s\/sw\.js", \{ scope: "\/p\/" \}\)/);
});
