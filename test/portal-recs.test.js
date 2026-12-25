// Phase 4 recommendations: the portal panel (worker/src/portal-recs.js), its NAV link and
// POST /p/api/recs/decide. R20 the gate, CSRF and content type, escaping, no news-monitor-db read and a
// bad filter with no statement; W-RE3-4 paging reaches every open row; W-RE3-5 with RECS unset every
// page is as before and with RECS=on it differs only by the Recommendations link; W-RE3-8 the off view
// (404, not counted) and the decide route's 409 with RECS off, and the label routes unchanged.
// Synthetic rows only (TST, example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as F from "./helpers/rec-fixtures.js";
import { pfetch, sessionCookie, spyDb, stripNonce, APP, ORIGIN } from "./helpers/portal.js";
import { zenithDb, TOKENS } from "./helpers/worker-env.js";

const { NOW, DAY, ago, recs } = F;
const { default: worker } = await import("../worker/src/index.js");
const P = await import("../worker/src/portal.js");
const R = await import("../worker/src/portal-recs.js");
const { NAV, page } = await import("../worker/src/portal-shell.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");

const env0 = (over = {}) => ({ DB: zenithDb(), ...TOKENS, APP_TOKEN: APP, RECS: "on", ...over });
const LINK = '<a href="/p/recs">Recommendations</a>';
let seq = 0;
function rec(env, over = {}) {
  const n = ++seq;
  const r = { universe_id: "u1", kind: "entity", target_key: `synthco panel ${n}`, subject: "TST", name: `Synthco Panel ${n} Widgets`, top_trigger: "sec_201",
    triggers: [{ trigger: "sec_201", weight: 90, record: true, at: ago(DAY), ref: `sec:${n}` }], strength: 50, proposal: { entity: { name: `Synthco Panel ${n}` },
      edge: { kind: "watch" }, feeds: [] }, evidence: [], seen: [], hosts: [], status: "open", decisions: [], applied: null, history: 0, probe_state: "none",
    created_at: ago(DAY), last_seen_at: ago(DAY), ...over };
  const cols = Object.keys(r);
  const v = (k) => (["triggers", "proposal", "evidence", "seen", "hosts", "decisions"].includes(k) || (k === "applied" && r[k] != null) ? JSON.stringify(r[k]) : r[k]);
  return Number(env.DB.db.prepare(`INSERT INTO recommendations (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map(v)).lastInsertRowid);
}
const views = (env) => env.DB.rows("SELECT view, n FROM portal_views ORDER BY view").map((r) => ({ ...r }));
async function get(env, path, opts = {}) {
  return pfetch(worker, env, path, { cookie: await sessionCookie(env), ...opts });
}
async function post(env, path, body, opts = {}) {
  return pfetch(worker, env, path, { method: "POST", cookie: await sessionCookie(env), origin: ORIGIN, json: body, ...opts });
}

// --- R20: the gate ---------------------------------------------------------------------------------------------
test("R20: without credentials /p/recs answers 303 to the sign-in page and /p/api/recs/decide 403, with 0 statements", async () => {
  const env = env0();
  const spy = spyDb(env.DB);
  const e = { ...env, DB: spy };
  const g = await pfetch(worker, e, "/p/recs");
  assert.equal(g.status, 303);
  assert.equal(g.headers.get("location"), "/p/login");
  const p = await pfetch(worker, e, "/p/api/recs/decide", { method: "POST", origin: ORIGIN, json: { action: "snooze", id: 1 } });
  assert.equal(p.status, 403);
  assert.deepEqual(JSON.parse(p.text), { error: "forbidden" });
  assert.equal(spy.seen.length, 0);
  assert.ok(P.ROUTES.some((r) => r.path === "/p/recs" && r.view === "recs"), "S1 walks it through ROUTES");
  assert.ok(P.ROUTES.some((r) => r.path === "/p/api/recs/decide" && r.method === "POST" && r.recs === "decide" && !r.api));
});

test("R20: the decide POST checks the origin, then the switch, then JSON; with RECS=on it reaches recDecide", async () => {
  const env = env0();
  const id = rec(env);
  let r = await post(env, "/p/api/recs/decide", { action: "snooze", id }, { origin: "https://evil.example.com" });
  assert.equal(r.status, 403, "cross-origin");
  r = await post(env, "/p/api/recs/decide", undefined, { body: "action=snooze", contentType: "text/plain" });
  assert.equal(r.status, 415);
  r = await post(env, "/p/api/recs/decide", undefined, { form: { action: "snooze", id: String(id) } });
  assert.equal(r.status, 415, "JSON bodies only");
  r = await post(env, "/p/api/recs/decide", { action: "undo", id });
  assert.equal(r.status, 400, "no undo");
  r = await post(env, "/p/api/recs/decide", { action: "snooze", id });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get("cache-control"), "no-store", "the portal headers");
  assert.equal(recs(env).find((x) => x.id === id).status, "snoozed");
  const a = env.DB.rows("SELECT actor, via, action FROM audit_log WHERE action = 'rec_snooze'").map((x) => ({ ...x }));
  assert.deepEqual(a, [{ actor: "app", via: "session", action: "rec_snooze" }], "the portal session's actor");
});

test("W-RE3-8: with RECS unset the decide POST answers 409 with no statement, /p/recs renders the off page (404, not counted), and the label routes still reach their handlers", async () => {
  for (const v of [undefined, "off"]) {
    const env = env0({ RECS: v });
    const id = rec(env);
    const spy = spyDb(env.DB);
    const e = { ...env, DB: spy };
    const cookie = await sessionCookie(env);
    const r = await pfetch(worker, e, "/p/api/recs/decide", { method: "POST", cookie, origin: ORIGIN, json: { action: "snooze", id } });
    assert.equal(r.status, 409, String(v));
    assert.deepEqual(JSON.parse(r.text), { error: "recommendations are off" });
    assert.ok(!spy.seen.some((s) => /recommendations|audit_log/.test(s)), "no statement from the handler");
    spy.seen.length = 0;
    const g = await pfetch(worker, e, "/p/recs", { cookie });
    assert.equal(g.status, 404);
    assert.match(g.text, /<\/header>\n<p class="empty">Recommendations are off\.<\/p>\n<\/div><\/main>/);
    assert.ok(!spy.seen.some((s) => /portal_views|recommendations/.test(s)), "no portal_views write and no read of its own");
    assert.ok(!g.text.includes(LINK), "no NAV link");
    const t = await pfetch(worker, e, "/p/today", { cookie });
    assert.equal(t.status, 200);
    assert.ok(spy.seen.some((s) => /INSERT INTO portal_views/.test(s)), "Today is still counted");
    assert.deepEqual(views(env).map((x) => x.view), ["today"]);
  }
  const env = env0();
  rec(env);
  const g = await get(env, "/p/recs");
  assert.equal(g.status, 200);
  assert.deepEqual(views(env), [{ view: "recs", n: 1 }]);
  // The api dispatch is unchanged: feedback and aux feedback reach their own handlers, the recs key its own.
  const calls = [];
  const deps = { feedback: async () => { calls.push("feedback"); return new Response("{}"); }, auxFeedback: async () => { calls.push("aux"); return new Response("{}"); },
    recDecide: async () => { calls.push("recs"); return new Response("{}"); }, recsOn: true, tickers: ["TST"] };
  const cookie = await sessionCookie(env);
  const req = (path, body) => new Request(`${ORIGIN}${path}`, { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const [path, body] of [["/p/api/feedback", { item_id: 1, label: "high" }], ["/p/api/aux-feedback", { item_id: 1, label: "high" }], ["/p/api/recs/decide", { action: "snooze", id: 1 }]]) {
    const res = await P.portal(req(path, body), env, new URL(`${ORIGIN}${path}`), deps);
    assert.equal(res.status, 200, path);
  }
  assert.deepEqual(calls, ["feedback", "aux", "recs"]);
});

// --- The panel ---------------------------------------------------------------------------------------------------
test("W-RE3-4: paging reaches every open row, strongest first (61 rows, 3 pages); a closed row is on its own tab", async () => {
  const env = env0();
  const ids = [];
  for (let i = 0; i < 61; i++) ids.push(rec(env, { strength: 100 - i, name: `Synthco Page ${String(i).padStart(2, "0")} Widgets` }));
  const closed = rec(env, { status: "rejected", name: "Synthco Closed Widgets", decisions: [{ at: ago(DAY), by: "app", action: "reject", reason: "not_relevant" }] });
  const seen = [];
  let path = "/p/recs";
  const pages = [];
  for (let n = 0; n < 5 && path; n++) {
    const r = await get(env, path);
    assert.equal(r.status, 200, path);
    const found = [...r.text.matchAll(/<article class="card rec" id="r(\d+)">/g)].map((m) => Number(m[1]));
    pages.push(found.length);
    seen.push(...found);
    const more = /<a href="(\/p\/recs\?more=\d+)">More<\/a>/.exec(r.text);
    path = more ? more[1] : null;
    if (n === 0) assert.match(r.text, />Open \(61\)</, "the open count on /p/recs");
  }
  assert.deepEqual(pages, [30, 30, 1]);
  assert.deepEqual(seen, ids, "every open row once, strongest first");
  const rej = await get(env, "/p/recs?status=rejected");
  assert.deepEqual([...rej.text.matchAll(/id="r(\d+)"/g)].map((m) => Number(m[1])), [closed]);
  assert.doesNotMatch(rej.text, /value="reject"/, "no reject on a rejected row");
  assert.match(rej.text, /value="reopen"/);
});

test("R20: an unknown status, kind or offset answers 400 with no statement and no count", async () => {
  const env = env0();
  for (const q of ["status=nope", "status=", "kind=nope", "more=-1", "more=x", "more=1234567"]) {
    const spy = spyDb(env.DB);
    const r = await pfetch(worker, { ...env, DB: spy }, `/p/recs?${q}`, { cookie: await sessionCookie(env) });
    assert.equal(r.status, 400, q);
    assert.match(r.text, /That filter is not valid\./);
    assert.ok(!spy.seen.some((s) => /recommendations|feed_probes|portal_views/.test(s)), `${q}: no statement`);
  }
  assert.deepEqual(R.parseQuery(new URL(`${ORIGIN}/p/recs?status=history&kind=legistar&more=30`)), { status: "history", kind: "legistar", more: 30 });
});

test("the card: kind and trigger chips in plain words, traps, the Tuning-page chip, feeds with their host, and only the decisions the status allows", async () => {
  const env = env0();
  const a = rec(env, { strength: 90, name: "Synthco Card Widgets", target_key: "synthco card widgets", history: 1, candidate_status: "approved",
    triggers: [{ trigger: "sec_201", weight: 90, record: true }, { trigger: "grader_counterparty", weight: 60, record: false }],
    proposal: { entity: { name: "Synthco Card Widgets" }, edge: { kind: "customer" }, not_entity: ["TSTX"], ids: [{ kind: "cik", value: "1", match: "exact" }], feeds: [] },
    evidence: [{ url: "https://news.example.com/a", title: "Synthetic filing story", at: "2026-03-01T00:00:00.000Z" }],
    decisions: [{ at: ago(DAY), by: "system", action: "reopen", why: "record" }] });
  env.DB.db.prepare(`INSERT INTO feed_probes (target_key, kind, url, origin, status, http, tries, detail, checked_at)
    VALUES ('synthco card widgets', 'newsroom_rss', 'https://synthco.example.com/feed', 'auto', 'ok', 200, 1, '{"feed_host":"synthco.example.com"}', ?),
           ('synthco card widgets', 'newsroom_rss', 'https://owner.example.com/feed', 'owner:u2', 'ok', 200, 1, NULL, ?)`).run(ago(DAY), ago(DAY));
  const b = rec(env, { strength: 40, kind: "legistar", name: "Exampleville", status: "approved", applied: { rows: [] }, proposal: { slugs: ["exampleville"] } });
  const r = await get(env, "/p/recs?status=history");
  assert.equal(r.status, 200);
  const card = r.text.slice(r.text.indexOf(`id="r${a}"`), r.text.indexOf("</article>", r.text.indexOf(`id="r${a}"`)));
  for (const s of ["New company", "8-K Item 2.01", "Grader: counterparty", "From the 365-day look-back", "not TSTX (known trap)", "Tuning page says approved",
    "act now", "reopened: a new primary record", "cik 1 (exact)", "newsroom_rss ok on", ">synthco.example.com<", "Synthetic filing story", '<a href="/p/c/TST">TST</a>']) {
    assert.ok(card.includes(s), s);
  }
  assert.ok(!card.includes("owner.example.com"), "another universe's owner probe is not shown");
  assert.match(card, /<option value="customer" selected>customer<\/option>/, "the edge kind prefilled");
  assert.doesNotMatch(card, /<option value="rival" selected>/, "rival never prefilled");
  assert.match(card, /<option value="not_relevant" selected>/, "the reason prefilled");
  for (const v of ["approve", "reject", "snooze", "set_website"]) assert.match(card, new RegExp(`value="${v}"`), v);
  const all = await get(env, "/p/recs?status=approved");
  const legistar = all.text.slice(all.text.indexOf(`id="r${b}"`));
  assert.match(legistar, /approved; fetched after the fan-out reads the registry/);
  assert.doesNotMatch(legistar.slice(0, legistar.indexOf("</article>")), /value="reject"|value="approve"|value="apply"/, "no reject or undo on an approved row");
});

test("the website field has a form of its own: Enter in it can only add the website, never approve, apply or reject", async () => {
  const env = env0();
  const ids = [rec(env, { strength: 90 }), rec(env, { strength: 80, status: "snoozed" }), rec(env, { strength: 70, status: "rejected" }),
    rec(env, { strength: 60, status: "approved", applied: null })];
  let checked = 0;
  for (const status of ["open", "snoozed", "rejected", "approved"]) {
    const r = await get(env, `/p/recs?status=${status}`);
    assert.equal(r.status, 200);
    const forms = [...r.text.matchAll(/<form class="rec"[^>]*data-id="(\d+)">([\s\S]*?)<\/form>/g)].map((m) => ({ id: Number(m[1]), inner: m[2] }));
    const site = forms.filter((f) => /name="website"/.test(f.inner));
    assert.equal(site.length, 1, `${status}: one website form`);
    assert.ok(ids.includes(site[0].id));
    assert.deepEqual([...site[0].inner.matchAll(/<button[^>]*value="([a-z_]+)"/g)].map((m) => m[1]), ["set_website"], `${status}: only Add website beside the field`);
    for (const f of forms.filter((x) => !/name="website"/.test(x.inner))) assert.doesNotMatch(f.inner, /<input[^>]*type="text"/, `${status}: no text field beside a decision`);
    assert.ok(forms.some((f) => /value="(?:approve|apply)"/.test(f.inner)), `${status}: the decision form is still there`);
    checked++;
  }
  assert.equal(checked, 4);
});

test("with a kind filter the tab counts and the footer count that kind only; without one every kind", async () => {
  const env = env0();
  for (let i = 0; i < 4; i++) rec(env, { strength: 90 - i });
  for (let i = 0; i < 3; i++) rec(env, { strength: 50 - i, kind: "legistar", name: `Exampleville ${i}`, proposal: { slugs: [`exampleville${i}`] } });
  rec(env, { kind: "legistar", status: "snoozed", name: "Exampleville Snoozed", proposal: {} });
  const k = await get(env, "/p/recs?kind=legistar");
  assert.equal(k.status, 200);
  assert.equal([...k.text.matchAll(/<article class="card rec"/g)].length, 3);
  assert.match(k.text, />Open \(3\)</);
  assert.match(k.text, />Snoozed \(1\)</);
  assert.match(k.text, /<p class="meta">1-3 of 3</);
  const all = await get(env, "/p/recs");
  assert.match(all.text, />Open \(7\)</);
  assert.match(all.text, /<p class="meta">1-7 of 7</);
  const e = await get(env, "/p/recs?kind=entity&status=snoozed");
  assert.match(e.text, />Snoozed \(0\)</);
  assert.match(e.text, />Open \(4\)</);
});

test("R20: every rendered field is escaped and every URL goes through safeHref; the view reads no news-monitor-db", async () => {
  const PAYLOADS = ["<script>alert(1)</script>", '"><img src=x onerror=alert(1)>', '<meta http-equiv="refresh" content="0;url=https://evil.example.com">',
    "JaVaScRiPt:alert(1)", "data:text/html;base64,PHNjcmlwdD4="];
  const env = env0({ NEWS: new Proxy({}, { get() { throw new Error("env.NEWS read"); } }) });
  for (const [i, x] of PAYLOADS.entries()) {
    rec(env, { strength: 90 - i, name: x, subject: x, target_key: `hostile ${i}`, candidate_status: x, triggers: [{ trigger: x, weight: 50 }],
      proposal: { entity: { name: x }, edge: { kind: x }, not_entity: [x], ambiguous: [x], ids: [{ kind: x, value: x, match: x }], renamed_to: x, parent: x, website: x, feeds: [] },
      evidence: [{ url: x, title: x, host: x, at: x }, { url: `https://news.example.com/${encodeURIComponent(x)}`, title: x }],
      decisions: [{ at: ago(DAY), by: "system", action: "reopen", why: x }] });
    env.DB.db.prepare(`INSERT INTO feed_probes (target_key, kind, url, origin, status, http, tries, detail, checked_at) VALUES (?, 'newsroom_rss', ?, 'auto', 'ok', 200, 1, ?, ?)`)
      .run(`hostile ${i}`, x, JSON.stringify({ feed_host: x }), ago(DAY));
  }
  const r = await get(env, "/p/recs");
  assert.equal(r.status, 200);
  const body = stripNonce(r.text, r.headers);
  const main = body.slice(body.indexOf("<main>"), body.indexOf("</main>"));
  assert.equal((main.match(/<script/g) || []).length, 1, "only the panel's own nonce script");
  assert.doesNotMatch(main, /<img|<meta/i);
  // Attribute values are quoted and their quotes escaped, so with each value emptied no tag may hold an event attribute.
  assert.doesNotMatch(main.replace(/="[^"]*"/g, '=""'), /<[^>]*\son[a-z]+\s*=/i, "no live event attribute");
  assert.doesNotMatch(main, /href="(?:javascript|data):/i);
  assert.ok(main.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(main.includes("JaVaScRiPt:alert(1)"), "a bad URL shows as text");
  const code = readFileSync(new URL("../worker/src/portal-recs.js", import.meta.url), "utf8");
  const imports = [...code.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["aux-sources.json", "covered.json", "grade-current.js", "label-live.js", "lib.js", "portal-html.js", "rec-gate.js"], "S18: stored lists, the shared SQL pieces, the gate's rule and the page helpers only");
  assert.doesNotMatch(code, /\bfetch\(|\benv\.NEWS\b/);
});

test("R10: every recommendations statement of the panel binds universe_id, and the owner probes shown are the caller's", () => {
  const own = [...Object.values(R.SQL), R.GATE_SQL.rows].filter((s) => /\bFROM recommendations\b/.test(s));
  assert.equal(own.length, 4);
  for (const s of own) assert.match(s, /universe_id = \?/);
  assert.match(R.SQL.feeds, /origin = 'auto' OR origin = \?2/);
  const code = readFileSync(new URL("../worker/src/portal-recs.js", import.meta.url), "utf8");
  assert.equal((code.match(/\bFROM recommendations\b/g) || []).length, 4, "every statement is in SQL or GATE_SQL");
  assert.doesNotMatch(code, /searchParams\.get\("universe/);
});

test("the view fails closed: no auth gives 403 with no statement", async () => {
  const env = env0();
  const spy = spyDb(env.DB);
  const out = await R.recsView({ auth: { ok: false }, env: { DB: spy }, url: new URL(`${ORIGIN}/p/recs`), recsOn: true });
  assert.equal(out.status, 403);
  assert.equal(spy.seen.length, 0);
});

// --- W-RE3-5: every other page ---------------------------------------------------------------------------------------
const PAGES = ["/p/today", "/p/c", "/p/c/TST", "/p/competitors", "/p/industry", "/p/rare", "/p/search", "/p/brief", "/p/item", "/p/archive", "/p/pair"];
// The NAV as it is without this panel: the exported array must stay exactly this. Re-pinned 2026-12-02 when the
// owner's three tabs (Coverage, Auxiliary, Search) came to lead it, with every earlier page kept under More and
// Archive added there; before that it was Today, Companies, Competitors, Industry, Rare finds, Search, Brief.
const NAV_BEFORE = [["coverage", "Coverage", "/p/coverage"], ["aux", "Auxiliary", "/p/aux"], ["search", "Search", "/p/search"],
  ["today", "Today", "/p/today"], ["companies", "Companies", "/p/c"], ["competitors", "Competitors", "/p/competitors"],
  ["industry", "Industry", "/p/industry"], ["rare", "Rare finds", "/p/rare"], ["brief", "Brief", "/p/brief"], ["archive", "Archive", "/p/archive"]];

// SHA-256 (base64url) of the pages as main renders them with RECS unset: page() for fixed
// arguments ("<mode>/<active>", "-" for empty), and for each route its status and the page around <main>
// (the shell: head, side nav, header, footer and phone tabs; <main> is compared with the render below).
// Re-recorded 2026-12-02 for the three tabs, the red accents (app/feed.css, app/.streamlit/config.toml) and the
// side nav's More heading; re-recorded again 2026-12-02 for the Eclipse shell (dark theme, corona, side nav with the
// brand, the date over the title, the phone tab bar); the test itself (RECS unset = these bytes, RECS=on adds only
// two links) is unchanged.
// The favicon line was added to every page head after these hashes were recorded; it is taken out before
// hashing, so they still pin every other byte (portal-static.test.js checks the line).
const FAVICON = "\n<link rel=\"icon\" type=\"image/png\" sizes=\"32x32\" href=\"/s/icon-32.png\">";
// The icon links gained a ?v=<hash> after these hashes were recorded; it is taken out too.
const ICON_V = /(\/s\/icon-(?:180|32)\.png)\?v=[0-9a-f]{8}/g;
// The self-hosted fonts' @font-face rules (FONT_CSS, generated, at the head of the style block) were committed after
// these hashes were recorded; the block is taken out too, so the hashes still pin every other byte.
const { FONT_CSS } = await import("../worker/src/portal-icons.generated.js");
const sha = (s) => createHash("sha256").update(String(s).replace(ICON_V, "$1").split(FAVICON).join("")
  .split(FONT_CSS || "\u0000no-fonts\u0000").join("")).digest("base64url");
const shellOf = (text) => text.slice(0, text.indexOf("<main>")) + text.slice(text.indexOf("</main>"));
// PAGE_BEFORE and SHELL_BEFORE re-pinned on 2026-12-02 for the shell change of the grading-direction hint line and the
// near-miss shelf removal (shell CSS and script only); re-pinned again 2026-12-02 when the hint line stopped telling a
// direction in the noise bucket (the shell script's dirOf only); re-pinned again 2026-12-03 for the taller tap targets
// of the copies listed under a card (shell CSS only: .dups li); re-pinned again 2026-12-07 for the feed tabs' kept place
// and in-place Load more (shell script and two CSS rules only); re-pinned again 2026-12-24 when the Grade panel's scale became one
// source with the Add news form's (the shell script only, SCALE_JS); the RECS checks below are unchanged.
const PAGE_BEFORE = {
  "session/-": "wMijdfkcsyHPm92jIOnjphzsp9fNdLH02z-3ktuBniw",
  "session/today": "6HiToRc_VnE7KZE4q0-sTVc5OgHbtEc6W_TWMiTfOO8",
  "session/brief": "-P5BF6prUg5FOUxek-venDuL9e4AbZrScZu8-tu-8fg",
  "session/rare": "Yxu4icm5q4Q1w5kCTTjrAFOac9usdDcoG6ojrNXIBFA",
  "-/-": "SYIPX-MI7kFxoUHpTPvBsfcG6Q7o-LBv0-6HXPKZGi8",
  "-/today": "0UtjRf4O-Rj_XRQeplVdaHI-H4RQDvkxjo_CIrAxDh4",
  "-/brief": "I65j1Nqt81fsBc_xUH2i79VhrUG4BhaPcbkkpcdPiHI",
  "-/rare": "0sD75kGJPlxxjXHZEaSeuyd_NorebYQaJdHx4UjjPF4",
  bare: "67_Qr8YvFBk7IggqqvO2keIgUMnxJ528a_VaO6hD5WM",
};
const SHELL_BEFORE = {
  "/p/today": [200, "vo0dm7YMVj8836xbmc9T2qgmJ6GeDiqW4Z-0dl0ASaE"],
  "/p/c": [200, "pJuT7zUWO08d7MQx5yZlNq_t3nyiUzCO3mCQL_MZ7As"],
  "/p/c/TST": [200, "vPiwjkGo_yLqlgDe8OelSp-4Qdvhn6M1kt1Sk16B2vk"],
  "/p/competitors": [200, "M9l2FNm9YNphnpcacU2T4cCpBozXCSg_rzfaY6n2pO8"],
  "/p/industry": [200, "dvv_VZtrwCjXZEpizbgf1SH46JGoWpEAVTUkUou24aM"],
  "/p/rare": [200, "OmaZ_A4QlVe4P1g__D4KUqHde9hfykKbOl3tWLsVZj4"],
  "/p/search": [200, "EVpcT_67Chy2PvKS0dTI7DxsJ-edQadw9MaScb_6oUE"],
  "/p/brief": [200, "lbm4kr5sNqaoBliqrmLRleHMKyby32PSEUV9wjJlCkU"],
  "/p/item": [404, "6SZIisjWhaHuwOFhMv0IPfkqoKXwKV2xEzXcoo1DIVE"],
  "/p/archive": [200, "xpBhsJXWQBP6W6kzEDAV8twTYXT_Wc2AHXwWXXRxK0g"],
  "/p/pair": [200, "NagZO6OLynYE2WpW8vIhrBOzgvvQ-oZjIT2tR4ZdgZg"],
};

test("W-RE3-5: with RECS unset every page is byte-identical to the pinned shell; with RECS=on it differs only by the two Recommendations links", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  assert.deepEqual(NAV, NAV_BEFORE, "NAV unchanged");
  const nonce = "fixednonce";
  const gotPage = {};
  for (const mode of ["session", ""]) {
    for (const active of ["", "today", "brief", "rare"]) {
      const key = `${mode || "-"}/${active || "-"}`;
      gotPage[key] = sha(page({ title: "T", active, body: "b", nonce, mode }));
      assert.equal(sha(page({ title: "T", active, body: "b", nonce, mode, recs: false })), gotPage[key], `page() ${key} recs false`);
    }
  }
  gotPage.bare = sha(page({ title: "T", body: "b", nonce, bare: true }));
  assert.deepEqual(gotPage, PAGE_BEFORE, "page() as pinned");
  for (const active of ["", "today", "brief", "rare"]) {
    const args = { title: "T", active, body: "b", nonce, mode: "session" };
    assert.equal(page({ ...args, recs: false }), page(args), `page() with recs false (${active})`);
    assert.equal(page({ ...args, recs: "on" }), page(args), "only recs === true adds the link");
    const on = page({ ...args, recs: true });
    const parts = on.split(LINK);
    assert.equal(parts.length, 3, "two links: the side nav and the More list");
    assert.equal(parts.join(""), page(args), "nothing else differs");
    assert.match(on, new RegExp(`${LINK}</nav></div>\\n<div class="mhead">`), "the end of the side nav");
    assert.match(on, new RegExp(`${LINK}</div></details></nav>`), "the end of the More list");
  }
  assert.equal(page({ title: "T", body: "b", nonce, bare: true, recs: true }), page({ title: "T", body: "b", nonce, bare: true }), "bare pages have no NAV");
  const tickers = ["TST"];
  const render = async (deps, path) => {
    const env = { DB: zenithDb(), ...TOKENS, APP_TOKEN: APP };
    const cookie = await sessionCookie(env, NOW);
    const res = await P.portal(new Request(`${ORIGIN}${path}`, { headers: { cookie } }), env, new URL(`${ORIGIN}${path}`), { tickers, muted: MUTED_SQL, now: () => NOW, ...deps });
    const text = await res.text();
    return { status: res.status, text: stripNonce(text, res.headers) };
  };
  const gotShell = {};
  for (const path of PAGES) {
    const before = await render({}, path);
    gotShell[path] = [before.status, sha(shellOf(before.text))];
    const off = await render({ recsOn: false, recDecide: () => null }, path);
    assert.equal(off.status, before.status, path);
    assert.equal(off.text, before.text, `${path}: RECS unset`);
    const on = await render({ recsOn: true, recDecide: () => null }, path);
    assert.equal(on.status, before.status, path);
    if (path !== "/p/item") assert.equal(before.status, 200, `${path} renders`);
    if (before.status === 200) {
      assert.equal(on.text.split(LINK).length, 3, `${path}: two links`);
      assert.equal(on.text.split(LINK).join(""), before.text, `${path}: only the links differ`);
    }
  }
  assert.deepEqual(gotShell, SHELL_BEFORE, "status and shell as pinned");
  // Through the Worker: RECS unset, off and any other value give the same page.
  const via = async (RECS, path) => {
    const env = { DB: zenithDb(), ...TOKENS, APP_TOKEN: APP, ...(RECS === undefined ? {} : { RECS }) };
    const r = await pfetch(worker, env, path, { cookie: await sessionCookie(env, NOW) });
    return stripNonce(r.text, r.headers);
  };
  for (const path of ["/p/today", "/p/brief"]) {
    const unset = await via(undefined, path);
    assert.ok(!unset.includes(LINK));
    for (const v of ["off", "ON", ""]) assert.equal(await via(v, path), unset, `${path} RECS=${v}`);
    assert.equal((await via("on", path)).split(LINK).join(""), unset);
  }
});
