// A built copy, running: a made-up row of each kind goes from the pool through the real feed, pull and ingest to the
// right page, a signed-in reader sees no segment name and no company of the main Zenith, and smoke.mjs passes on it and fails on a broken
// one. The Worker is the build's own; its databases are in memory. example.com, TST.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isOwnAddress, mainLabels, main as smokeMain, pageProblems, smoke } from "../scripts/copy/smoke.mjs";
import { FAKE_TOKENS, WORKERS, builtCopy, copyDbs, dropTemp, editJson, loadBuilt, varsOf } from "./helpers/copies.js";

import { vapidKeys } from "./helpers/isolation.js";
import { addRow, binding, feedEnv, seedAt, subscribe, TOKENS as FEED_TOKENS } from "./helpers/feed.js";

after(dropTemp);
const ORIGIN = "https://zn-0a0b0c0d0e0f.example.workers.dev";
const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const etDate = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const fullTick = (offset) => Math.floor(Date.now() / (5 * MIN)) * 5 * MIN + offset * MIN;

const quietly = async (fn) => {
  const keep = { error: console.error, log: console.log, warn: console.warn }, real = globalThis.fetch;
  const lines = [], fetched = [];
  console.error = console.log = console.warn = (...a) => lines.push(a.join(" "));
  globalThis.fetch = async (u) => { fetched.push(String(u?.url ?? u)); return new Response("", { status: 404 }); };
  try { return { out: await fn(), lines, fetched }; } finally { Object.assign(console, keep); globalThis.fetch = real; }
};
const ctxOf = () => { const list = []; return { waitUntil: (p) => list.push(Promise.resolve(p).catch((e) => console.error(e))), passThroughOnException() {}, settled: async () => { while (list.length) await list.shift(); } }; };

// A running copy: its Worker, its environment with a feed that knows it, and fetch(url, init) that reaches it as the
// network would.
async function running(b, over = {}, dbs = copyDbs(b.copy)) {
  const { worker, imp } = await loadBuilt(b.dir);
  const feed = feedEnv();
  const env = { ...varsOf(b.dir), ...FAKE_TOKENS, ...dbs, FEED: binding(feed, b.copy), FEED_TOKEN: FEED_TOKENS[b.copy], PUSH_ENABLED: "1", ...await vapidKeys(), ...over };
  const fetchIt = async (url, init) => { const ctx = ctxOf(); const { out } = await quietly(async () => { const r = await worker.fetch(new Request(url, init), env, ctx); await ctx.settled(); return r; }); return out; };
  const tick = async (offset = Number(env.TICK_OFFSET_MIN)) => { const ctx = ctxOf(); return quietly(async () => { await worker.scheduled({ cron: "* * * * *", scheduledTime: fullTick(offset) }, env, ctx); await ctx.settled(); }); };
  return { worker, imp, env, feed, fetch: fetchIt, tick, dbs, b };
}
const rowsOf = (b) => JSON.parse(readFileSync(join(b.folder, "out", "pool-rows.json"), "utf8"));
const keyOf = (b, entity, adapter) => rowsOf(b).find((r) => r.entity === entity && (!adapter || r.adapter === adapter)).key;

let a00;
const TITLES = {
  testco_filing: ["testco", "edgar", "Testco Holdings 8-K: entry into a material agreement"],
  testco_wire: ["testco", "html", "Testco opens its second plant"],
  samplex: ["samplex", "wp_json", "Samplex Systems ships its first unit"],
  port: ["example_port", "html", "Example Port Authority orders from Testco Holdings"],
  toboggans: ["example_toboggans", "rss", "Example Toboggans opens a school"],
  press: ["example_press", "rss", "Testco Holdings plant opening in pictures"],
  program: ["harbor_program", "rss", "Harbor robots: second round opens"],
  kites: ["example_kites", "rss", "Example Kites hires a pilot"],
  board: ["standards_board", "html", "Standards board meets in spring"],
};
before(async () => {
  a00 = await running(await builtCopy("a00"));
  for (const { source_key: key, lane, terms } of JSON.parse(readFileSync(join(a00.b.folder, "out", "subscriptions.json"), "utf8"))) {
    subscribe(a00.feed, "a00", key, { lane, terms });
    seedAt(a00.feed, key, ago(60 * 24 * 60 * MIN));
  }
  for (const [entity, adapter, title] of Object.values(TITLES)) addRow(a00.feed, keyOf(a00.b, entity, adapter), { title, first_seen: ago(20 * MIN) });
  const { lines } = await a00.tick();
  assert.deepEqual(lines.filter((l) => /failed|refused/.test(l) && !/brief section failed/.test(l)), []);
  // Grades for every Coverage row, as a grader would leave them.
  const db = a00.dbs.DB.db;
  for (const it of a00.dbs.DB.rows("SELECT id, ticker FROM items")) {
    const g = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, graded_at)
      VALUES (?, ?, 'run-1', 'r-test', 'm', 85, 'digest', 'a made-up reason', 1, 0.8, '[]', ?)`).run(it.id, it.ticker, ago(10 * MIN));
    db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(Number(g.lastInsertRowid), it.id);
  }
});

test("a running copy: each kind of row reaches the right page through the real ingest", () => {
  const cov = Object.fromEntries(a00.dbs.DB.rows("SELECT title, ticker, role, affects, skip_reason FROM items").map((r) => [r.title, { ...r }]));
  const aux = Object.fromEntries(a00.dbs.DB.rows("SELECT * FROM aux_items").map((r) => [r.title, { ...r }]));
  const of = (set, k) => set[TITLES[k][2]];
  for (const [k, ticker] of [["testco_filing", "TST"], ["testco_wire", "TST"], ["samplex", "TSX"]]) { assert.equal(of(cov, k)?.ticker, ticker, k); assert.equal(of(cov, k).role, null, k); assert.ok(!of(aux, k), k); }
  assert.deepEqual([of(cov, "port").role, of(cov, "port").ticker, of(cov, "port").skip_reason], ["customer", "TST", null]);
  // A program's news reaches Coverage although it names no company.
  assert.deepEqual([of(cov, "program")?.role, of(cov, "program")?.affects, of(cov, "program")?.skip_reason], ["program", "TST,TSX", null]);
  assert.equal(of(cov, "press")?.skip_reason, null, "an outlet's article that names the company");
  // A rival's own news that names nobody covered is graded on Auxiliary; Coverage keeps at most a skipped stub.
  for (const k of ["toboggans", "kites", "board"]) { assert.ok(of(aux, k), `${k} is auxiliary`); if (of(cov, k)) assert.ok(of(cov, k).skip_reason, k); }
  assert.ok(!of(cov, "kites") && !of(cov, "board"));
});

test("a running copy: its companies' own filings are read for the parties they name", async () => {
  const { qualify } = await a00.imp("sec-parties.js");
  const filing = { source_key: "edgar_1234", role: null, url: "https://www.sec.gov/Archives/edgar/data/1234/000000123426000001/tst-8k.htm", title: "Testco Holdings, Inc.: 8-K [Items 1.01] filed 2026-12-01" };
  assert.deepEqual(qualify(filing), { ticker: "TST", cik: "1234", form: "8-K", items: ["1.01"], filed: "2026-12-01" });
  assert.equal(qualify({ ...filing, source_key: "edgar_5678" }), null, "an auxiliary company's filing is not one of them");
});

const signIn = async (c) => {
  const r = await c.fetch(`${ORIGIN}/p/login`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: c.env.APP_TOKEN }).toString() });
  assert.equal(r.status, 303);
  return r.headers.get("set-cookie").split(";")[0];
};
const PAGES = ["/p/today", "/p/c", "/p/c/TST", "/p/aux", "/p/coverage"];
// The names the main Zenith covers, read from its own bundle when the test runs, as whole words.
const ownerNames = async () => {
  const { COVERED_NAMES } = await import("../worker/src/rubric.generated.js");
  return Object.values(COVERED_NAMES).flat();
};
const words = (html) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, "\n");

test("a running copy: no page shows a segment name or a company of the main Zenith; with SEGMENT_FILTER on the test fails", async () => {
  const cookie = await signIn(a00);
  const names = await ownerNames();
  const { labels, tickers } = mainLabels();
  assert.ok(names.length > 20 && labels.length === 2);
  const look = async (c) => {
    const out = [];
    for (const path of PAGES) {
      const r = await c.fetch(`${ORIGIN}${path}`, { headers: { cookie } });
      assert.equal(r.status, 200, path);
      const html = await r.text(), text = words(html);
      for (const n of [...labels, ...names, ...tickers.filter((t) => t.length > 2)]) if (new RegExp(`(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(text)) out.push(`${path}: ${n}`);
      out.push(...pageProblems(html, ["TST", "TSX"]).map((p) => `${path}: ${p}`));
      // Until 00:20 in New York the made-up story, 20 minutes old, is yesterday's and Today rightly leaves it out.
      if ((path === "/p/today" && etDate(Date.now()) === etDate(Date.now() - 21 * MIN)) || path === "/p/c/TST") assert.ok(html.includes(TITLES.testco_wire[2]), `${path} shows the copy's own news`);
    }
    return out;
  };
  assert.deepEqual(await look(a00), []);
  const on = { ...a00, env: { ...a00.env, SEGMENT_FILTER: "on" } };
  on.fetch = async (url, init) => { const ctx = ctxOf(); return (await quietly(async () => { const r = await a00.worker.fetch(new Request(url, init), on.env, ctx); await ctx.settled(); return r; })).out; };
  const shown = await look(on);
  assert.ok(shown.some((l) => /shows the label/.test(l)), "the same look finds the labels");
});

const smokeOf = (c, over = {}) => smoke({ worker: WORKERS.a00, origin: ORIGIN, secrets: FAKE_TOKENS, manifest: c.b.manifest, tickers: ["TST", "TSX"], fetch: c.fetch, ...over });
const failed = (r) => r.results.filter((x) => !x.ok).map((x) => x.name);
const withEnv = (c, over) => ({ ...c, fetch: async (url, init) => { const ctx = ctxOf(); return (await quietly(async () => { const r = await c.worker.fetch(new Request(url, init), { ...c.env, ...over }, ctx); await ctx.settled(); return r; })).out; } });

test("smoke: passes on a right copy that has its contact address, and writes nothing but its own page views", async () => {
  const good = withEnv(a00, { CONTACT_EMAIL: "ops@example.com" });
  const count = () => Object.fromEntries(a00.dbs.DB.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(({ name }) => [name, JSON.stringify(a00.dbs.DB.rows(`SELECT * FROM "${name}"`))]));
  const was = count();
  const r = await smokeOf(good);
  assert.deepEqual(failed(r), [], JSON.stringify(r.results.filter((x) => !x.ok)));
  assert.equal(r.passed, r.results.length);
  assert.ok(r.results.length >= 12);
  const now = count();
  assert.deepEqual(Object.keys(now).filter((t) => now[t] !== was[t] && !["portal_views", "grader_reads"].includes(t)), []);
});

test("smoke: names what is broken", async () => {
  assert.deepEqual(failed(await smokeOf(a00)), ["SEC text"], "the owner has not set the contact address");
  const ok = { CONTACT_EMAIL: "ops@example.com" };
  assert.deepEqual(failed(await smokeOf(withEnv(a00, { ...ok, MINUTE_TICK: "off" }))), ["minute tick"]);
  const chips = failed(await smokeOf(withEnv(a00, { ...ok, SEGMENT_FILTER: "on" })));
  for (const off of [{ PUSH_ENABLED: "" }, { VAPID_PRIVATE_KEY: "" }, { VAPID_SUBJECT: "" }]) assert.deepEqual(failed(await smokeOf(withEnv(a00, { ...ok, ...off }))), ["phone alerts"], Object.keys(off)[0]);
  assert.ok(chips.length && chips.every((n) => n.startsWith("page ")), chips.join());
  assert.deepEqual(failed(await smokeOf(withEnv(a00, ok), { now: () => Date.now() + 6 * MIN })), ["feed"], "a cron, feed or token that stopped shows within minutes");
  assert.deepEqual(failed(await smokeOf(withEnv(a00, ok), { now: () => Date.now() + 25 * 3_600_000 })), ["minute tick", "feed"]);
  assert.deepEqual(failed(await smokeOf(withEnv(a00, ok), { manifest: { ...a00.b.manifest, rubric_version: "r-000000000000" } })), ["health", "rubric and names"]);
  assert.deepEqual(failed(await smokeOf(withEnv(a00, ok), { tickers: ["TST"] })).includes("rubric and names"), true);
  const portalOff = failed(await smokeOf(withEnv(a00, { ...ok, PORTAL_MODE: "off" })));
  assert.ok(portalOff.includes("sign-in") && portalOff.includes("page /p/today"));
  const open = { ...a00, fetch: (url, init) => withEnv(a00, ok).fetch(url, { ...init, headers: { ...init?.headers, ...(String(url).includes("/v1/") ? { authorization: `Bearer ${FAKE_TOKENS.ADMIN_TOKEN}` } : {}) } }) };
  assert.ok(failed(await smokeOf(open)).includes("wrong tokens") && failed(await smokeOf(open)).includes("roles"));
  // Wired to another copy's database: the first check says why, and no other is made.
  const wrong = await running(a00.b, ok, copyDbs("a99"));
  const { guardWorker } = (await wrong.imp("copy-guard.js")).makeGuard("a00");
  const index = (await wrong.imp("index.js")).default;
  const r = await smokeOf({ ...wrong, fetch: async (url, init) => guardWorker(index).fetch(new Request(url, init), wrong.env, ctxOf()) });
  assert.deepEqual([r.passed, r.failed], [0, 1]);
  assert.match(r.results[0].why, /503 core_db: no token was sent/);
});

test("smoke: a feed that refuses the copy, one that stopped, and a source the running build does not list", async () => {
  const c = await running(a00.b, { CONTACT_EMAIL: "ops@example.com", FEED_TOKEN: "not-the-copys-own-token-for-the-feed-00000" });
  const why = async () => (await smokeOf(c)).results.find((x) => x.name === "feed").why;
  await c.tick(2);
  assert.match(await why(), /^has never answered \(last error: 20[^)]+ refused\): run feed-admit\.mjs/, "before feed-admit has loaded the copy");
  // The same for a copy that is paused is what must be so, and it needs no news either.
  const paused = async () => (await smokeOf(c, { paused: true })).results.filter((x) => !x.ok).map((x) => [x.name, x.why]);
  assert.deepEqual(await paused(), []);
  c.env.FEED_TOKEN = FEED_TOKENS.a00;
  subscribe(c.feed, "a00", "src_00000000dead"); // followed, and in no catalog of this build
  await c.tick(2);
  assert.equal(await why(), "1 followed sources are not in the running build, so their news is lost: build and deploy it");
  assert.deepEqual(await paused(), [["feed", "the feed answers a copy that is paused: news reaches it"]]);
  const ops = async (env) => (await (await withEnv(c, env).fetch(`${ORIGIN}/v1/ops`, { headers: { authorization: `Bearer ${FAKE_TOKENS.APP_TOKEN}` } })).json()).feed;
  const f = await ops({});
  assert.deepEqual([f.sources_unknown, Date.now() - Date.parse(f.feed_last_ok_at) < MIN], [1, true]);
  c.dbs.NEWS.exec("UPDATE mirror_meta SET value = '2026-01-01T00:00:00.000Z' WHERE key = 'feed_last_ok_at'");
  assert.match(await why(), /^last answered \d+ hours ago \(last error: .* refused\); 1 followed sources/);
  // A hold: the feed answers and the stamp is fresh, but no page ever came. One page is enough, hold or not.
  const now = new Date().toISOString();
  c.dbs.NEWS.exec(`DELETE FROM mirror_meta; INSERT INTO mirror_meta (key, value) VALUES ('feed_hold_since', '${now}'), ('feed_last_ok_at', '${now}')`);
  assert.match(await why(), /^answers, and has given this copy no page yet/);
  c.dbs.NEWS.exec(`INSERT INTO mirror_meta (key, value) VALUES ('positions_at', '${now}')`);
  assert.equal(await why(), null);
});

test("smoke: a blank copy passes while the feed refuses it", async () => {
  const b = await builtCopy("a99", { empty: true }), c = await running(b, { CONTACT_EMAIL: "ops@example.com", FEED_TOKEN: "not-the-copys-own-token-for-the-feed-00000" });
  const wrong = async () => failed(await smoke({ worker: WORKERS.a99, origin: `https://${WORKERS.a99}.example.workers.dev`, secrets: FAKE_TOKENS, manifest: b.manifest, tickers: [], fetch: c.fetch }));
  assert.deepEqual(await wrong(), ["feed"], "its cron has not run yet");
  await c.tick(2);
  assert.deepEqual(await wrong(), []);
});

test("smoke: a paused copy whose cron never ran, and early starts that are meant to be on", async () => {
  const c = await running(a00.b, { CONTACT_EMAIL: "ops@example.com" });
  const bad = async (over, env = {}) => (await smokeOf(withEnv(c, env), over)).results.filter((x) => !x.ok).map((x) => [x.name, x.why]);
  assert.deepEqual(await bad({ paused: true }), [["feed", "the copy has not asked its feed yet: its cron can take 15 minutes to start"]]);
  const early = async (env) => (await bad({ paused: true, early: true }, env)).filter(([n]) => n === "early starts").map(([, why]) => why);
  assert.deepEqual(await early({}), ["off: GRADER_FIRE is not on"]);
  assert.deepEqual(await early({ GRADER_FIRE: "on" }), ["GRADER_FIRE_URL or GRADER_FIRE_TOKEN is missing or wrong"]);
  const { fireSecrets } = await c.imp("grader-fire.js");
  const set = { GRADER_FIRE: "on", GRADER_FIRE_URL: "https://api.anthropic.com/v1/claude_code/routines/trig_SynCopy01abcd/fire", GRADER_FIRE_TOKEN: "made-up-start-token" };
  assert.equal(fireSecrets(set).outcome, undefined, "the made-up address has the right form");
  assert.deepEqual(await early(set), []);
});

test("smoke: an address that does not answer as this copy gets no token, in any form", async () => {
  const body = JSON.stringify({ ok: true, rubric_version: a00.b.manifest.rubric_version });
  for (const [what, answer] of [
    ["another copy", () => new Response(body, { headers: { "x-zenith-copy": WORKERS.a99 } })], ["a copy id", () => new Response(body, { headers: { "x-zenith-copy": "a00" } })], ["no copy at all", () => new Response(body)], ["a page", () => new Response("<html>")],
    ["a refusal", () => new Response("{}", { status: 503 })], ["nothing", () => { throw new TypeError("fetch failed"); }],
  ]) {
    const asked = [];
    const r = await smokeOf({ ...a00, fetch: async (url, init) => { asked.push([String(url), JSON.stringify(init.headers), init.body ?? null]); return answer(); } });
    assert.deepEqual(asked, [[`${ORIGIN}/health`, "{}", null]], what);
    assert.deepEqual([r.passed, r.failed], [0, 1], what);
  }
});

test("smoke: an address is the copy's own by its host, or this computer", () => {
  for (const o of [ORIGIN, "https://zn-0a0b0c0d0e0f.example.com", "http://localhost:8787", "http://127.0.0.1:8787", "http://localhost"]) assert.ok(isOwnAddress(o, WORKERS.a00), o);
  for (const o of ["https://zn-1a1b1c1d1e1f.example.workers.dev", "https://example.com", "https://zn-0a0b0c0d0e0f", "https://zenith-a00.example.workers.dev", "https://zn-0a0b0c0d0e0f1.example.com", "http://zn-0a0b0c0d0e0f.example.com", "https://x.example.com/zn-0a0b0c0d0e0f.example.com",
    "https://zn-0a0b0c0d0e0f.example.com@example.org", "https://zn-0a0b0c0d0e0f.example.com/p", "https://zn-0a0b0c0d0e0f.example.com:8443", "http://localhost.example.com", "https://my-zn-0a0b0c0d0e0f.example.com", ""]) assert.ok(!isOwnAddress(o, WORKERS.a00), o);
});

test("smoke.mjs: prints checks and counts, never a token, and sends tokens over https only", async () => {
  writeFileSync(join(a00.b.folder, "secrets.local.json"), JSON.stringify(FAKE_TOKENS));
  const lines = [];
  const io = { log: (l) => lines.push(l), fetch: a00.fetch };
  const args = ["--copy=a00", `--folder=${a00.b.folder}`];
  await assert.rejects(smokeMain(args, io), /no address/);
  const unasked = { ...io, fetch: () => assert.fail("asked") };
  for (const url of ["http://zn-0a0b0c0d0e0f.example.com", "https://example.com", "https://zn-1a1b1c1d1e1f.example.workers.dev"]) await assert.rejects(smokeMain([...args, `--url=${url}`], unasked), /--url is not a00's address/);
  editJson(join(a00.b.folder, "copy.json"), (c) => { c.origin = "https://zn-1a1b1c1d1e1f.example.workers.dev"; });
  await assert.rejects(smokeMain(args, unasked), /copy\.json's origin is not a00's address/);
  editJson(join(a00.b.folder, "copy.json"), (c) => { c.origin = ORIGIN; });
  assert.equal(await smokeMain(args, io), 1);
  assert.ok(lines.includes("FAIL  SEC text: off: the CONTACT_EMAIL secret is not set"));
  assert.match(lines.at(-1), /^a00: \d+ passed, 1 failed$/);
  assert.ok(lines.some((l) => /^pass  minute tick: last news taken in \d+ minutes ago\. /.test(l)), "a stopped cron passes for a day, so the age is said");
  for (const t of Object.values(FAKE_TOKENS)) assert.ok(!lines.join("\n").includes(t));
});

test("an empty copy that the feed knows: its ticks run, its pages open, and smoke passes", async () => {
  const c = await running(await builtCopy("a00", { empty: true }), { CONTACT_EMAIL: "ops@example.com" });
  const before = await smokeOf(c, { tickers: [] });
  assert.deepEqual(before.results.filter((x) => !x.ok).map((x) => [x.name, x.why]), [["feed", "the copy has not asked its feed yet: its cron can take 15 minutes to start"]]);
  for (const offset of [1, 2]) {
    const { lines } = await c.tick(offset);
    assert.deepEqual(lines.filter((l) => /failed|refused/.test(l) && !/brief section failed/.test(l)), []);
  }
  const r = await smokeOf(c, { tickers: [] });
  assert.deepEqual(r.results.filter((x) => !x.ok), []);
});

test("smoke: an empty copy passes while the feed refuses it, and fails when its cron, its feed or its pages are broken", async () => {
  const c = await running(await builtCopy("a00", { empty: true }), { CONTACT_EMAIL: "ops@example.com", FEED_TOKEN: "not-the-copys-own-token-for-the-feed-00000" });
  const bad = async (over = {}, env = {}) => (await smokeOf(withEnv(c, env), { tickers: [], ...over })).results.filter((x) => !x.ok).map((x) => [x.name, x.why]);
  await c.tick(2);
  assert.deepEqual(await bad(), []);
  const r = await smokeOf(c, { tickers: [] });
  assert.match(r.results.find((x) => x.name === "feed").note, /^refuses this empty copy, as it does every copy that is not admitted\. A wrong FEED_TOKEN looks the same/);
  assert.deepEqual((await bad({ now: () => Date.now() + 6 * MIN })).map(([n]) => n), ["feed"], "a cron that stopped");
  for (const word of ["no_feed", "no_token", "timeout", "bad_answer", "feed_error"]) {
    c.dbs.NEWS.exec(`UPDATE mirror_meta SET value = '${new Date().toISOString()} ${word}' WHERE key = 'feed_last_error'`);
    const [[name, why], ...more] = await bad();
    assert.deepEqual([name, more], ["feed", []], word);
    assert.ok(why.startsWith("the empty copy did not reach its feed") && why.includes(word), why);
  }
  await c.tick(2);
  assert.deepEqual((await bad({}, { PUSH_ENABLED: "" })).map(([n]) => n), ["phone alerts"]);
  assert.deepEqual((await bad({}, { CONTACT_EMAIL: "" })).map(([n]) => n), ["SEC text"]);
  assert.ok((await bad({}, { PORTAL_MODE: "off" })).some(([n]) => n === "page /p/today"));
  assert.ok((await bad({ manifest: { ...c.b.manifest, rubric_version: "r-000000000000" } })).some(([n]) => n === "health"), "a filled build is meant to run, and an empty one does");
  // Pages that do not say what the copy is, and a filled copy whose pages say it.
  const other = (from, to) => ({ ...c, fetch: async (url, init) => { const res = await c.fetch(url, init); return res.headers.get("content-type")?.includes("text/html") ? new Response((await res.text()).replaceAll(from, to), res) : res; } });
  const silent = (await smokeOf(other('data-setup="list"', ""), { tickers: [] })).results.filter((x) => !x.ok);
  assert.deepEqual(silent.map((x) => [x.name, x.why]), ["/p/today", "/p/c", "/p/aux", "/p/coverage"].map((p) => [`page ${p}`, "does not say that this Zenith is being set up"]));
  const says = await smokeOf({ ...a00, fetch: async (url, init) => { const res = await a00.fetch(url, init); return res.headers.get("content-type")?.includes("text/html") ? new Response((await res.text()).replace("</h1>", '</h1><p data-setup="list">'), res) : res; } });
  assert.ok(says.results.find((x) => x.name === "page /p/today").why.includes("says that its list is not in"));
});

test("smoke: a copy whose own address sends its pages on, or closes them", async () => {
  const to = "https://zenith.example.com", ok = { CONTACT_EMAIL: "ops@example.com", ZENITH_PUBLIC_URL: to };
  const at = async (PORTAL_PUBLIC, moved, env = {}) => (await smokeOf(withEnv(a00, { ...ok, PORTAL_PUBLIC, ...env }), { moved, now: () => Date.parse(a00.dbs.NEWS.rows("SELECT value FROM mirror_meta WHERE key = 'feed_last_ok_at'")[0].value) + MIN })).results;
  const why = (rs) => rs.filter((x) => !x.ok).map((x) => [x.name, x.why]);
  const redirect = await at("redirect", { mode: "redirect", to: `${to}/` });
  assert.deepEqual(why(redirect), []);
  assert.ok(!redirect.some((x) => x.name === "sign-in" || x.name.startsWith("page ")), "its pages need a sign-in at the gate's address");
  assert.deepEqual(why(await at("off", { mode: "off" })), []);
  assert.deepEqual(why(await at("on", { mode: "redirect", to })), [["old address", "PORTAL_PUBLIC is redirect, and /p/today gave 303"]]);
  assert.deepEqual(why(await at("redirect", { mode: "redirect", to: "https://other.example.com" })), [["old address", "PORTAL_PUBLIC is redirect, and /p/today goes to another address than ZENITH_PUBLIC_URL"]]);
  assert.deepEqual(why(await at("redirect", { mode: "redirect", to }, { ZENITH_PUBLIC_URL: "" })), [["old address", "PORTAL_PUBLIC is redirect, and /p/today gave 404"]]);
  // From copy.json, by the script itself.
  editJson(join(a00.b.folder, "copy.json"), (c) => { c.switches.PORTAL_PUBLIC = "redirect"; c.switches.ZENITH_PUBLIC_URL = to; });
  writeFileSync(join(a00.b.folder, "secrets.local.json"), JSON.stringify(FAKE_TOKENS));
  const lines = [];
  await smokeMain(["--copy=a00", `--folder=${a00.b.folder}`, `--url=${ORIGIN}`], { log: (l) => lines.push(l), fetch: withEnv(a00, { ...ok, PORTAL_PUBLIC: "redirect" }).fetch });
  assert.ok(lines.some((l) => l.startsWith("pass  old address: sends its pages to the gate's address")), lines.join("\n"));
});
