// Pages a private copy never opens (worker/src/no-open.js): by host and by source, on every path that asks for a page. The lists of
// the build are filled for one test at a time; made-up hosts and sources only, and no request leaves this machine.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import { serveWorker, runGrader } from "./helpers/aux-e2e.js";
import { addAuxItem as auxRow, addItem as covRow, insertRow, releaseHtml, rows as earningsRows } from "./helpers/earnings-fixtures.js";
import { ownTempDir } from "./helpers/temp.js";
import { world, web, page, send } from "./helpers/ask.js";

hookJsonImports();
const { NO_OPEN } = await import("../worker/src/no-open.generated.js");
const N = await import("../worker/src/no-open.js");
const { default: worker } = await import("../worker/src/index.js");
const { fetchExcerpt, fetchPage, enrich, feedSummary } = await import("../worker/src/excerpt.js");
const { fetchCapped } = await import("../worker/src/fetch-capped.js");
const { CLOSED, safeFetch } = await import("../worker/src/safe-fetch.js");
const { feedFields } = await import("../worker/src/ingest.js");
const { enrichAuxText } = await import("../worker/src/aux-text.js");
const { billLinesPass } = await import("../worker/src/bill-lines.js");
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { findPlaces } = await import("../worker/src/ask-find.js");
const { articleFor } = await import("../worker/src/ask-extend.js");

const HOST = "closed.example.net", KEY = "src_closed000000", OPEN = "https://open.example.com/story";
const HTML = `<html><body><h1>Testco ships widgets</h1><p>${"Testco said it shipped four hundred made-up widgets worth $5 million this term. ".repeat(12)}</p></body></html>`;
const src = (f) => readFileSync(new URL(`../worker/src/${f}`, import.meta.url), "utf8");

async function closing({ hosts = [], sources = [] }, run) {
  NO_OPEN.hosts.push(...hosts); NO_OPEN.sources.push(...sources);
  try { return await run(); } finally { NO_OPEN.hosts.length = 0; NO_OPEN.sources.length = 0; }
}
// answers: { url: Response maker | html }; any other address gives HTML. -> the addresses asked, with their redirect mode
async function net(run, answers = {}) {
  const real = globalThis.fetch, calls = [];
  const fake = async (u, init = {}) => {
    calls.push(`${init.redirect ?? "-"} ${u}`);
    const a = answers[String(u)];
    return typeof a === "function" ? a() : new Response(a ?? HTML, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  globalThis.fetch = fake;
  try { return { out: await run(fake), calls }; } finally { globalThis.fetch = real; }
}
const to = (location) => () => new Response(null, { status: 302, headers: { location } });
const plain = (r) => ({ ...r });
// The fixture's row, and the columns it does not set.
const made = (add, table) => (db, { excerpt = null, excerpt_status = null, ...over } = {}) => { const id = add(db, over); db.db.prepare(`UPDATE ${table} SET excerpt = ?, excerpt_status = ? WHERE id = ?`).run(excerpt, excerpt_status, id); return id; };
const addItem = made(covRow, "items"), addAuxItem = made(auxRow, "aux_items");

test("the main Zenith's lists are empty, and with empty lists nothing is closed and redirects are left to the platform", async () => {
  assert.deepEqual(NO_OPEN, { hosts: [], sources: [] });
  assert.ok(!N.hostClosed(HOST) && !N.urlClosed(`https://${HOST}/a`) && !N.headlineOnly({ source_key: KEY, url: `https://${HOST}/a` }));
  assert.deepEqual(N.markNoOpen([{ source_key: KEY, url: OPEN, excerpt_status: "ok" }]), [{ source_key: KEY, url: OPEN, excerpt_status: "ok" }]);
  const { calls, out } = await net(() => fetchPage(OPEN, "ua"));
  assert.deepEqual([calls, out.status], [[`follow ${OPEN}`], "ok"]);
});

test("a host is closed with everything under it, a source wherever it links", () => closing({ hosts: [HOST], sources: [KEY] }, () => {
  for (const h of [HOST, `www.${HOST}`, `a.b.${HOST}`, HOST.toUpperCase(), `${HOST}.`]) assert.ok(N.hostClosed(h), h);
  for (const h of ["example.net", `not${HOST}`, `${HOST}.example.org`, "", null]) assert.ok(!N.hostClosed(h), String(h));
  assert.ok(N.urlClosed(`https://user@www.${HOST}:8443/a`) && !N.urlClosed("no address") && !N.urlClosed(`https://open.example.com/?u=https://${HOST}/`));
  assert.ok(N.headlineOnly({ source_key: KEY, url: OPEN }) && !N.headlineOnly({ source_key: "src_other", url: OPEN }) && !N.headlineOnly(null));
}));

test("coverage excerpts: no request, one final status; a redirect to a closed host is not followed", () => closing({ hosts: [HOST], sources: [KEY] }, async () => {
  const item = (o) => ({ id: 1, title: "Testco ships widgets", excerpt_tries: 0, source_key: "src_other", ...o });
  for (const o of [{ url: `https://${HOST}/a` }, { url: `https://${HOST}/a.pdf` }, { url: OPEN, source_key: KEY }, { url: "https://www.sec.gov/Archives/x.htm", source_key: KEY }]) {
    const { out, calls } = await net(() => fetchExcerpt({ CONTACT_EMAIL: "ops@example.com" }, item(o)));
    assert.deepEqual([out.status, out.excerpt ?? null, calls], ["headline_only", null, []], JSON.stringify(o));
  }
  const hop = await net(() => fetchExcerpt({}, item({ url: OPEN })), { [OPEN]: to("https://mid.example.com/x"), "https://mid.example.com/x": to(`https://www.${HOST}/a`) });
  assert.deepEqual([hop.out.status, hop.calls], ["headline_only", [`manual ${OPEN}`, "manual https://mid.example.com/x"]]);
  const fine = await net(() => fetchExcerpt({}, item({ url: OPEN })), { [OPEN]: to("/there") });
  assert.deepEqual([fine.out.status, fine.calls.length], ["ok", 2]);
  const loop = await net(() => fetchExcerpt({}, item({ url: OPEN })), { [OPEN]: to(OPEN) });
  assert.ok(loop.out.status !== "ok" && loop.calls.length <= 11, "a loop ends");
}));

test("the retry of a page that is closed since: final at once, and the claim says no_open", () => closing({ hosts: [HOST] }, async () => {
  const env = { DB: zenithDb(), ...TOKENS };
  const id = addItem(env.DB, { url: `https://${HOST}/a`, title: "Testco ships widgets", excerpt: null, excerpt_status: null });
  env.DB.db.prepare("UPDATE items SET excerpt_tries = 1, excerpt_next_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(id);
  const { calls } = await net(() => enrich(env));
  assert.deepEqual([calls, env.DB.rows("SELECT excerpt, excerpt_status AS s FROM items").map(plain)], [[], [{ excerpt: null, s: "headline_only" }]]);
  const { body } = await request(worker, env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 5 } });
  assert.deepEqual(body.items.map((i) => [i.item_id, i.no_open]), [[id, true]]);
}));

test("ingest: final at once, with whatever the feed said and never waiting for the page", () => closing({ hosts: [HOST], sources: [KEY] }, () => {
  const row = (o) => ({ url: `https://${HOST}/a`, title: "Testco ships widgets", source_key: "src_other", ...o }), at = "2026-12-01T00:00:00.000Z";
  assert.deepEqual(feedFields(row(), {}, at), { excerpt: null, status: "headline_only", at, source: null, fallback: null });
  assert.deepEqual(feedFields(row({ body: "Testco ships widgets" }), {}, at).excerpt, null, "the title again says nothing");
  const short = feedFields(row({ url: OPEN, source_key: KEY, body: "The order is worth $5 million." }), {}, at);
  assert.deepEqual([short.excerpt, short.status, short.at, short.fallback, short.source], ["The order is worth $5 million.", "headline_only", at, null, null]);
  assert.equal(feedFields(row({ body: "The order is worth $5 million." , url: OPEN }), {}, at).status, null, "an open page is still read");
  assert.equal(feedSummary("", "x"), null);
}));

test("the auxiliary page reader: closed rows of any class end without a request or a try, beside the ones it reads", () => closing({ hosts: [HOST], sources: [KEY] }, async () => {
  const env = { DB: zenithDb(), ...TOKENS, AUX_TEXT_SHOW: "1", AUX_TEXT_PRESS: "1" }, now = new Date().toISOString();
  const add = (o) => addAuxItem(env.DB, { title: "Testco ships widgets", nm_first_seen: now, ingested_at: now, ...o });
  const a = add({ url: `https://${HOST}/a` }), b = add({ url: OPEN, source_key: KEY }), c = add({ url: "https://moved.example.org/x" }), d = add({ url: "https://fine.example.edu/x" });
  const { out, calls } = await net(() => enrichAuxText(env), { "https://moved.example.org/x": to(`https://${HOST}/b`) });
  assert.deepEqual(calls.sort(), ["manual https://fine.example.edu/x", "manual https://moved.example.org/x"]);
  assert.deepEqual([out.policy, out.tried, out.retry], [2, 2, 0]);
  const got = Object.fromEntries(env.DB.rows("SELECT id, page_status AS s, page_tries AS n FROM aux_items").map((r) => [r.id, [r.s, r.n]]));
  assert.deepEqual([got[a], got[b], got[c], got[d][0]], [["headline_only", 0], ["headline_only", 0], ["headline_only", 1], "ok"]);
  const { body } = await request(worker, env, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 10 } });
  const of = (id) => body.items.find((i) => i.item_id === id);
  assert.deepEqual([a, b, c].map((id) => [of(id).no_open, of(id).excerpt, of(id).excerpt_status]), Array(3).fill([true, null, "headline_only"]));
  assert.ok(!("no_open" in of(d)) && of(d).excerpt);
}));

test("the grader's CLI says under the link that it is not to be opened, in every claim, and only there", async () => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS }, now = new Date().toISOString();
  addItem(env.DB, { url: `https://${HOST}/a`, title: "Testco ships closed widgets", ingested_at: now, excerpt: "The feed's line.", excerpt_status: "headline_only" });
  addItem(env.DB, { url: OPEN, title: "Testco ships open widgets", ingested_at: now, excerpt: "Read.", excerpt_status: "ok" });
  addAuxItem(env.DB, { url: `https://${HOST}/b`, title: "Synthco ships closed widgets", nm_first_seen: now, ingested_at: now, excerpt_status: "headline_only" });
  const srv = await serveWorker(worker, env), cwd = ownTempDir("zenith-no-open-");
  const says = async (...args) => { const r = await runGrader(args, { api: srv.url, token: TOKENS.GRADER_TOKEN, cwd }); assert.equal(r.code, 0, r.stderr); return r.stdout; };
  try {
    await closing({ hosts: [HOST] }, async () => {
      const cov = await says("claim", "10");
      assert.equal(cov.match(/NEVER OPEN this link/g)?.length, 1);
      assert.match(cov, new RegExp(`URL: https://${HOST}/a\\nNEVER OPEN this link.*\\nEXCERPT \\(headline_only\\):`));
      assert.match(cov, /URL: https:\/\/open\.example\.com\/story\nEXCERPT \(ok\)/);
      assert.match(await says("aux-claim", "10"), new RegExp(`URL: https://${HOST}/b\\nNEVER OPEN this link.*\\nEXCERPT: none \\(headline_only\\)`));
    });
  } finally { await srv.close(); rmSync(cwd, { recursive: true, force: true }); }
});

test("the headline pass: no_open on a closed item, and today's fields and no other on the rest", async () => {
  const at = new Date().toISOString(), { default: COVERED } = await import("../worker/src/covered.json");
  const claim = async () => {
    const env = { DB: zenithDb(), ...TOKENS };
    for (const [n, url] of [[1, `https://${HOST}/a`], [2, OPEN]]) graded(env, n, url);
    return (await request(worker, env, "POST", "/v1/headlines/claim", { role: "grader", body: { limit: 10, days: 30 } })).body.items;
  };
  const graded = (env, n, url) => {
    const id = addItem(env.DB, { url, ticker: COVERED.tickers[0], source_key: `syn_${n}`, title: `Testco ships widgets ${n}`, nm_first_seen: at, ingested_at: at });
    const g = insertRow(env.DB, "grades", { item_id: id, ticker: COVERED.tickers[0], run_id: "syn", rubric_version: "r-syn", model: "syn", score: 80, band: "digest", why: "Synthetic", flags: "[]", graded_at: at });
    env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, id);
  };
  const open = await claim(), closed = await closing({ hosts: [HOST] }, claim);
  assert.equal(open.length, 2);
  assert.ok(open.every((i) => !("no_open" in i) && !("source_key" in i) && !("read" in i)));
  assert.deepEqual(closed, open.map((i) => (i.url.includes(HOST) ? { ...i, no_open: true } : i)));
});

test("the two readers of the earnings watch and of Add news refuse a closed host before and after a redirect", () => closing({ hosts: [HOST] }, async () => {
  const { calls } = await net(async (f) => {
    const all = { ua: "ua", timeoutMs: 1000, maxBytes: 1e6, allowHost: () => true, closed: N.hostClosed, fetchImpl: f };
    for (const u of [`https://${HOST}/a`, OPEN]) { const r = await fetchCapped(u, all); assert.deepEqual([r.status, r.reason], ["refused", "headline_only"], u); }
    for (const u of [`https://${HOST}/a`, OPEN]) assert.equal((await safeFetch(u, { fetchImpl: f })).reason, CLOSED, u);
  }, { [OPEN]: to(`https://${HOST}/b`) });
  assert.deepEqual(calls, [`manual ${OPEN}`, `manual ${OPEN}`]);
}));

test("the earnings watch: a release on a closed page is given up at once, and a pasted link to one is answered without a request", async () => {
  const REL = "2026-11-10T21:05:00.000Z", now = Date.parse(REL) + 600_000;
  const run = async (lists) => {
    const env = { DB: zenithDb(), EARNINGS: "detect", CONTACT_EMAIL: "ops@example.com" };
    for (const k of ["cursor_cov", "cursor_aux"]) insertRow(env.DB, "earnings_state", { key: k, value: "0" });
    const w = insertRow(env.DB, "earnings_watch", earningsRows.watch({ source_keys_json: JSON.stringify([KEY]), ir_hosts_json: JSON.stringify([HOST]) }));
    insertRow(env.DB, "earnings_hosts", earningsRows.host({ paused_until: "9999-12-31T00:00:00Z", pause_reason: "test" }));
    addItem(env.DB, { source_key: KEY, title: "Testco Reports Third Quarter Fiscal 2026 Results", url: `https://${HOST}/q3`, nm_first_seen: REL, ingested_at: REL });
    const { calls } = await net((f) => closing(lists, () => earningsTick(env, { now, fetchImpl: f })), { [`https://${HOST}/q3`]: releaseHtml() });
    return { calls, w, cand: env.DB.rows("SELECT status, last_status, tries FROM earnings_candidates").map(plain) };
  };
  assert.equal((await run({})).cand[0].status, "attached");
  for (const lists of [{ hosts: [HOST] }, { sources: [KEY] }]) {
    const r = await run(lists);
    assert.deepEqual([r.calls, r.cand], [[], [{ status: "gave_up", last_status: "headline_only", tries: 0 }]], JSON.stringify(lists));
  }
});

test("a pasted address: closed by its host, or because a closed source brought it", async () => {
  const DB = zenithDb();
  addItem(DB, { source_key: KEY, url: OPEN }); addAuxItem(DB, { source_key: KEY, url: `${OPEN}/aux` }); addItem(DB, { source_key: "src_other", url: `${OPEN}/2` });
  assert.equal(await N.addressClosed({ prepare() { throw new Error("no read while nothing is closed"); } }, OPEN), false);
  await closing({ hosts: [HOST], sources: [KEY] }, async () => {
    for (const [u, want] of [[OPEN, true], [`${OPEN}/aux`, true], [`${OPEN}/2`, false], [`https://${HOST}/x`, true]]) assert.equal(await N.addressClosed(DB, u), want, u);
  });
});

test("Add news: a closed host and an article of a closed source are not opened, neither to add them nor to look for places like them", async () => {
  const w = world(), mine = "https://paper.example.com/a-made-up-order", html = page({ og: "A made-up order of widgets", body: HTML });
  w.news(mine, "A made-up order of widgets", { key: KEY });
  const find = async (input, lists) => { const n = web({ [mine]: html, [`https://${HOST}/a`]: html }); await closing(lists, () => send(w.env, { kind: "find", input }, { net: n })); return n.calls; };
  assert.deepEqual(await find(`https://${HOST}/a`, { hosts: [HOST] }), []);
  assert.deepEqual((await find(mine, { sources: [KEY] })).filter((u) => u === mine), []);
  // The finder: the article is not opened, its website is.
  const n = web({ [mine]: html, "https://paper.example.com/": page({ title: "Paper" }) });
  const reader = { page: async (u) => { n.calls.push(u); return null; } };
  await findPlaces({ url: mine, title: "A made-up order", text: "", companies: [], closed: true }, { reader, fetchImpl: n.fetchImpl }).catch(() => {});
  assert.ok(!n.calls.includes(mine));
  const id = w.cov(mine, "A made-up order of widgets", { key: KEY });
  const asked = { request_id: 1, pipeline: "coverage", item_id: id, plan: {}, input_url: mine };
  assert.equal((await closing({ sources: [KEY] }, () => articleFor(w.env.DB, asked))).closed, true);
  assert.ok(!("closed" in await articleFor(w.env.DB, asked)));
});

test("bill texts: a closed host ends the read at once", () => closing({ hosts: ["govinfo.gov", "congress.gov"] }, async () => {
  const env = { DB: zenithDb() }, { BILL_SOURCES: [key] } = await import("../worker/src/bill-lines.js");
  addItem(env.DB, { source_key: key, url: "https://www.govinfo.gov/app/details/BILLS-119hr3838rh", ingested_at: new Date().toISOString() });
  const { out, calls } = await net(() => billLinesPass(env));
  assert.deepEqual([calls, out.items.map((i) => [i.status, i.error])], [[], [["failed", "headline_only"]]]);
}));

// Every request to an address that is not Zenith's own passes a reader that asks the rule. A new one has to be added here on purpose.
test("no other file of the Worker asks for a page", () => {
  const asks = /\b(?:fetch|fetchImpl)\(/, own = { "copy-guard.js": "the Worker's own handler", "index.js": "the Worker's own handler", "mobile.js": "the sign-in's keys and the page's own script",
    "discord.js": "delivery", "earnings-fire.js": "a routine's start", "webpush.js": "phone alerts", "recall-standing.js": "one index of sec.gov, which no list can close" };
  const guarded = { "open-page.js": /if \(urlClosed\(at\)\) return \{ closed: true \}/, "fetch-capped.js": /closed\?\.\(h\)/, "safe-fetch.js": /hostClosed\(/, "rec-probes.js": /hostClosed\(/ };
  for (const f of readdirSync(new URL("../worker/src/", import.meta.url)).filter((x) => x.endsWith(".js") && !x.includes("generated"))) {
    const code = src(f).split("\n").filter((l) => !/^\s*(?:\/\/|\*)/.test(l) && !/function fetch\w*\(/.test(l)).join("\n");
    if (!asks.test(code) || f.startsWith("portal")) continue;
    if (guarded[f]) assert.match(code, guarded[f], f);
    else assert.ok(own[f], `${f} asks for an address: go through no-open.js`);
  }
  // fetch-capped.js holds no list: whoever calls it hands the rule over, but for sec.gov, which no list can close.
  const calls = ["earnings-net.js", "earnings-tick.js", "reader-feed.js"].flatMap((f) => [...src(f).matchAll(/(?:await|return) fetchCapped\([\s\S]*?;(?=\s)(?! ?q=)/g)].map((m) => m[0]));
  assert.ok(calls.length >= 8);
  for (const c of calls) assert.ok(/closed: hostClosed|\bhow\b|=== "www\.sec\.gov"/.test(c), c);
  assert.match(src("earnings-net.js"), /const how = \{[^;]*closed: hostClosed/);
  const users = readdirSync(new URL("../worker/src/", import.meta.url)).filter((f) => f.endsWith(".js") && /\bfetchCapped\(/.test(src(f).replace(/^\s*\/\/.*$/gm, "")));
  assert.deepEqual(users.sort(), ["earnings-net.js", "earnings-tick.js", "fetch-capped.js", "reader-feed.js"]);
  assert.match(src("excerpt.js"), /openPageAt\(/);
  assert.match(src("bill-lines.js"), /openPageAt\(/);
});
