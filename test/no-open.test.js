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
import { world, web, page, send, change } from "./helpers/ask.js";
import { LINK as SENT, TITLE as SENT_TITLE, SITE as DAILY, pickWorld } from "./helpers/pick.js";

hookJsonImports();
const { NO_OPEN } = await import("../worker/src/no-open.generated.js");
const N = await import("../worker/src/no-open.js");
const { default: worker } = await import("../worker/src/index.js");
const { fetchExcerpt, fetchPage, enrich, feedSummary } = await import("../worker/src/excerpt.js");
const { fetchCapped } = await import("../worker/src/fetch-capped.js");
const { CLOSED, safeFetch } = await import("../worker/src/safe-fetch.js");
const { feedFields, ingest } = await import("../worker/src/ingest.js");
const { enrichAuxText } = await import("../worker/src/aux-text.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { freeCopies, rescueSkipped } = await import("../worker/src/budget.js");
const { billLinesPass } = await import("../worker/src/bill-lines.js");
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { findPlaces } = await import("../worker/src/ask-find.js");
const { articleFor } = await import("../worker/src/ask-extend.js");
const { addressClosed } = await import("../worker/src/closed-address.js");
const { earningsAction } = await import("../worker/src/earnings-actions.js");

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

test("an auxiliary page that ended at a closed host: the claim says no_open with page text shown or not, and with the feed's words", () => closing({ hosts: [HOST] }, async () => {
  for (const AUX_TEXT_SHOW of ["1", "0"]) {
    const env = { DB: zenithDb(), ...TOKENS, AUX_TEXT_SHOW }, now = new Date().toISOString(), row = { nm_first_seen: now, ingested_at: now };
    const add = (n, status, o = {}) => { const id = addAuxItem(env.DB, { title: `Testco ships widgets ${n}`, url: `https://moved.example.org/${n}`, ...row, ...o }); env.DB.db.prepare("UPDATE aux_items SET page_status = ? WHERE id = ?").run(status, id); return id; };
    const ids = [add(1, "headline_only"), add(2, "headline_only", { excerpt: "The feed's line.", excerpt_status: "feed_summary" }), add(3, "blocked")];
    const { body } = await request(worker, env, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 10 } });
    const got = ids.map((id) => { const i = body.items.find((x) => x.item_id === id); return [i.excerpt, i.excerpt_status, i.no_open === true, "page_status" in i || "page_excerpt" in i]; });
    assert.deepEqual(got, [[null, "headline_only", true, false], ["The feed's line.", "headline_only", true, false], [null, null, false, false]], `AUX_TEXT_SHOW ${AUX_TEXT_SHOW}`);
  }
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

test("a typed address: closed by its host, or because a closed source brought it, in any form of the address", async () => {
  const DB = zenithDb(), NEWS = newsDb(), NONE = { prepare() { throw new Error("no read while nothing is closed"); } };
  addItem(DB, { source_key: KEY, url: OPEN }); addAuxItem(DB, { source_key: KEY, url: `${OPEN}/aux?utm_source=feed#top` }); addItem(DB, { source_key: "src_other", url: `${OPEN}/2` });
  for (const [key, url] of [[KEY, `${OPEN}/news`], ["src_other", `${OPEN}/3`]]) NEWS.db.prepare("INSERT INTO items (source_key, url, title, first_seen, notified) VALUES (?, ?, 'Testco ships widgets', '2026-01-05T00:00:00Z', 1)").run(key, url);
  assert.equal(await addressClosed({ DB: NONE, NEWS: NONE }, OPEN), false);
  const forms = (u) => [u, `${u}/`, `${u}?utm_source=mail`, `${u}#a`, u.replace("https://", "https://www."), u.replace("https://open.example.com", "https://OPEN.example.com."), u.replace("https:", "http:")];
  await closing({ hosts: [HOST], sources: [KEY] }, async () => {
    for (const u of [OPEN, `${OPEN}/aux`, `${OPEN}/news`]) for (const f of forms(u)) assert.equal(await addressClosed({ DB, NEWS }, f), true, f);
    for (const u of [`${OPEN}/2`, `${OPEN}/3`, `${OPEN}/au`, `${OPEN}?page=2`, "https://open.example.com/", "no address"]) assert.equal(await addressClosed({ DB, NEWS }, u), false, u);
    assert.equal(await addressClosed({ DB, NEWS }, `https://${HOST}/x`), true);
    assert.equal(await addressClosed({ DB }, OPEN), true);
  });
});

test("the earnings watch: a pasted link to an article of a closed source is not asked for, in any form of its address and after a redirect", async () => {
  const REL = "2026-11-10T21:05:00.000Z", now = Date.parse(REL) + 600_000, CALLS = "https://transcripts.example.com/calls", CALL = `${CALLS}/testco-q3-2026`, SA = "https://stockanalysis.com/stocks/tst/transcripts";
  const paste = async (url, { article = CALL, from = KEY, answers = {} } = {}) => {
    const env = { DB: zenithDb(), NEWS: newsDb(), EARNINGS: "detect", CONTACT_EMAIL: "ops@example.com" };
    for (const [key, value] of [["cursor_cov", "9"], ["cursor_aux", "9"], ["terms_next_at", "2026-12-31T00:00:00Z"]]) insertRow(env.DB, "earnings_state", { key, value });
    const watch_id = insertRow(env.DB, "earnings_watch", earningsRows.watch({ transcript_status: "ok" }));
    insertRow(env.DB, "earnings_hosts", earningsRows.host({ robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: new Date(now - 60_000).toISOString(), hour_key: null, hour_count: 0 }));
    const event_id = insertRow(env.DB, "earnings_events", earningsRows.event({ watch_id, period_key: "FY2026Q3", release_at: REL, release_src: "sec", poll_next_at: "2026-11-20T00:00:00Z" }));
    if (from === "news") env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, first_seen, notified) VALUES (?, ?, 'Testco call', ?, 1)").run(KEY, article, REL);
    else addItem(env.DB, { source_key: from, url: article, title: "Testco call", nm_first_seen: REL, ingested_at: REL });
    const said = await earningsAction(env, { action: "paste_url", event_id, url }, { actor: "app", via: "app" }, { now });
    assert.equal(said.status, 200, await said.clone().text());
    const { calls } = await net((f) => closing({ sources: [KEY] }, () => earningsTick(env, { now, fetchImpl: f, sleep: async () => {} })), answers);
    return [env.DB.rows("SELECT value FROM earnings_actions WHERE action = 'paste_result'").map((r) => r.value), calls.map((c) => c.split(" ")[1])];
  };
  for (const from of [KEY, "news"]) for (const u of [CALL, `${CALL}?utm_source=mail`, `${CALL}/`, `${CALL}#a`, CALL.replace("//", "//www.")]) assert.deepEqual(await paste(u, { from }), [["headline_only"], []], `${from} ${u}`);
  const robots = "https://transcripts.example.com/robots.txt", hop = { [robots]: "User-agent: *", [`${CALLS}/1`]: to(`${CALLS}/2`), [`${CALLS}/2`]: to(`${CALL}?utm_source=mail`) };
  assert.deepEqual(await paste(`${CALLS}/1`, { answers: hop }), [["headline_only"], [robots, `${CALLS}/1`, `${CALLS}/2`]]);
  // The transcript site has a door of its own.
  assert.deepEqual(await paste(`${SA}/1001-q2-2026/`, { article: `${SA}/1003-q3-2026/`, answers: { [`${SA}/1001-q2-2026/`]: to(`${SA}/1003-q3-2026/?utm_source=mail`) } }), [["headline_only"], [`${SA}/1001-q2-2026/`]]);
  // An open source's article is read as before.
  const [value, asked] = await paste(CALL, { from: "src_other", answers: { [robots]: "User-agent: *" } });
  assert.ok(!value.includes("headline_only") && asked.includes(CALL));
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
  assert.equal((await closing({ sources: [KEY] }, () => articleFor(w.env, asked))).closed, true);
  assert.ok(!("closed" in await articleFor(w.env, asked)));
});

test("Add news: the search for news like an added article does not open one whose page is closed, nor does the grading session", async () => {
  const short = "https://short.example.com/x", site = { "https://short.example.com/robots.txt": "User-agent: *", [short]: { to: SENT } }, html = DAILY[SENT];
  const run = async ({ input = SENT, late = false, open = false, ticker }) => {
    const w = pickWorld({ site }), lists = { sources: open ? [] : [KEY] };
    w.env.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen, notified) VALUES (1, ?, ?, ?, '2026-03-18T10:00:00Z', 1)").run(KEY, SENT, SENT_TITLE);
    w.cursors(9); // collected, and left out by both lists: it is added by hand
    const add = () => w.ask({ input, title: SENT_TITLE, ...(ticker ? { ticker } : {}) });
    const id = late ? await add() : await closing(lists, add);
    const [r] = w.rows("SELECT r.pipeline, r.item_id, r.url FROM ask_requests r WHERE id = ?", id), table = r.pipeline === "aux" ? "aux_items" : "items";
    const [row] = w.rows(`SELECT source_key, excerpt_status AS s FROM ${table} WHERE id = ?`, r.item_id);
    return closing(lists, async () => {
      w.graded(id); w.net.calls.length = 0;
      await w.find();
      const found = w.net.calls.splice(0), places = w.rows("SELECT n FROM ask_tested WHERE request_id = ?", id).length;
      const took = await w.take();
      return { row, found, places, took: w.net.calls.splice(0), links: took.requests[0]?.quoted.links.length ?? null };
    });
  };
  assert.ok(html);
  for (const input of [SENT, short]) {
    const open = await run({ open: true, input });
    assert.ok([input, SENT].every((u) => open.found.includes(u) && open.took.includes(u)) && open.links > 0, `an open one is opened, or this test shows nothing: ${input}`);
  }
  for (const o of [{}, { ticker: "TST" }, { input: short }, { late: true }]) {
    const x = await run(o), says = JSON.stringify([o, x]);
    assert.equal(x.row.source_key, "ask_added", says);
    if (!o.late) assert.equal(x.row.s, "headline_only", says);
    assert.ok(![...x.found, ...x.took].some((u) => u === SENT || u === short), says);
    if (x.links !== null) assert.equal(x.links, 0, says);
  }
});

// An address on the way to a closed article: each stands in a request whose own address says nothing. SENT is the closed source's.
const TINY = "https://short.example.com/x", REPOST = "https://repost.example.edu/robot-crane/", ROUND = "https://paper.example.net/week-in-cranes/";
const onTheWay = {
  ...Object.fromEntries([TINY, REPOST, ROUND].map((u) => [new URL("/robots.txt", u).href, "User-agent: *"])),
  [TINY]: { to: SENT },
  [REPOST]: page({ title: SENT_TITLE, canonical: SENT, body: "<p>The harbour paid for a made-up crane.</p>" }),
  [ROUND]: page({ title: "A made-up week in cranes", body: `<link rel="alternate" type="application/rss+xml" href="/feed/"><p>The harbour paid for a made-up crane.</p><a href="${SENT}">The order</a><a href="${TINY}">The same order</a><a href="${new URL(SENT).origin}/newsroom/">Newsroom</a>` }),
  "https://paper.example.net/feed/": "<rss></rss>",
};
const sentWorld = (site = {}) => {
  const w = pickWorld({ site: { ...onTheWay, ...site } });
  w.env.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen, notified) VALUES (1, ?, ?, ?, '2026-03-18T10:00:00Z', 1)").run(KEY, SENT, SENT_TITLE);
  w.cursors(9);
  return w;
};
const routes = {
  "the text first, and a short link to it later": { via: TINY, add: async (w, lists) => {
    const id = await closing(lists, () => w.ask({ input: `${SENT_TITLE}\n${"The harbour paid for a made-up crane. ".repeat(20)}`, title: SENT_TITLE }));
    assert.equal((await closing(lists, () => w.change(id, "add_to", { link: TINY }))).status, 200);
    return id;
  } },
  "a short link that was added before its source was closed": { via: TINY, add: (w) => w.ask({ input: TINY, title: SENT_TITLE }) },
  "an open copy that names the closed article as its original": { via: REPOST, add: (w, lists) => closing(lists, () => w.ask({ input: REPOST, title: SENT_TITLE })), sessionToo: false },
};
for (const [name, x] of Object.entries(routes)) test(`Add news, the search for more: ${name}`, async () => {
  for (const lists of [{}, { sources: [KEY] }]) {
    const w = sentWorld(), id = await x.add(w, lists), shut = Boolean(lists.sources);
    w.graded(id); w.net.calls.length = 0;
    await closing(lists, () => w.find());
    const found = w.net.calls.splice(0);
    await closing(lists, () => w.take());
    const took = w.net.calls.splice(0), says = JSON.stringify([shut, found, took]);
    assert.ok(found.includes(x.via), `it looked there: ${says}`);
    assert.equal(found.includes(SENT), !shut, says);
    if (x.sessionToo !== false) assert.equal(took.includes(SENT), !shut, says);
  }
});

test("Add news: a grading session's try of a link that is, or leads to, a closed article is refused; the page's other links are read", async () => {
  for (const lists of [{}, { sources: [KEY] }]) await closing(lists, async () => {
    const w = sentWorld(), id = await w.ask({ input: ROUND, title: "A made-up week in cranes" });
    w.graded(id); await w.find();
    const { links } = (await w.take()).requests[0].quoted, shut = Boolean(lists.sources);
    for (const [address, closed] of [[SENT, shut], [TINY, shut], [`${new URL(SENT).origin}/newsroom/`, false]]) {
      w.net.calls.length = 0;
      const r = await w.try(id, links.find((l) => l.address === address).link), says = JSON.stringify([address, r, w.net.calls]);
      assert.equal(r.status, 200, says);
      assert.equal(r.why === "closed", closed, says);
      assert.equal(w.net.calls.includes(address === TINY ? SENT : address), !closed, says);
    }
  });
});

test("the finder's reader: each address is asked for, robots.txt's own redirect too; one that cannot be looked up is closed, and nothing is read while nothing is closed", async () => {
  const { linksOn, placeAt } = await import("../worker/src/ask-find.js"), broken = { DB: { prepare() { throw new Error("no answer"); } } }, article = { url: ROUND, title: "A made-up week in cranes", text: "" };
  const all = (env, n) => Promise.all([findPlaces(article, { env, fetchImpl: n.fetchImpl }), linksOn(ROUND, { env, fetchImpl: n.fetchImpl }), placeAt(ROUND, article, { env, fetchImpl: n.fetchImpl })]);
  const open = web(onTheWay), [places, links, at] = await all(broken, open);
  assert.ok(places.places.length && links.length && at.place && open.calls.includes(ROUND), "with empty lists the database is not asked");
  const shut = web(onTheWay), got = await closing({ sources: [KEY] }, () => all(broken, shut));
  assert.deepEqual([got[0].places, got[1], got[2], shut.calls], [[], [], { why: "redirect" }, []]);
  const w = sentWorld(), n = web({ ...onTheWay, "https://paper.example.net/robots.txt": { to: "/x" } }), ours = "https://paper.example.net/x";
  w.env.NEWS.db.prepare("INSERT INTO items (pool_id, source_key, url, title, first_seen, notified) VALUES (2, ?, ?, 'Testco', '2026-03-18T10:00:00Z', 1)").run(KEY, ours);
  await closing({ sources: [KEY] }, () => linksOn(ROUND, { env: w.env, fetchImpl: n.fetchImpl }));
  assert.deepEqual(n.calls, ["https://paper.example.net/robots.txt"]);
});

test("Add news: a link that leads to the transcript site is asked for there too, and a closed call marks the article", async () => {
  const SITE = "https://stockanalysis.com/stocks/tst/transcripts", CALL = `${SITE}/1-q3-2026/`, OTHER = `${SITE}/1-b/`;
  const { openPage } = await import("../worker/src/ask.js");
  for (const [COPY_ID, link, to] of [["a00", TINY, CALL], [undefined, TINY, CALL], [undefined, OTHER, CALL]]) for (const lists of [{}, { sources: [KEY] }]) {
    const w = world(COPY_ID ? { COPY_ID } : {}), n = web({ [link]: { to }, [CALL]: page({ title: ORDER, body: HTML }) }), at = new Date().toISOString();
    w.news(CALL, "Testco call", { key: KEY });
    insertRow(w.env.DB, "earnings_hosts", earningsRows.host({ robots_status: "ok", robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: at, hour_key: null, hour_count: 0, last_fetch_at: null }));
    const p = await closing(lists, () => openPage(w.env, link, "", { fetchImpl: n.fetchImpl, sleep: async () => {} })), says = JSON.stringify([COPY_ID, link, lists, n.calls]);
    assert.equal(Boolean(p.closed), Boolean(lists.sources), says);
    assert.equal(n.calls.includes(CALL), !lists.sources && !COPY_ID, says);
  }
});

test("the recommender's test of one typed address does not open a closed article, there or after a redirect", async () => {
  const { recProbeRoute } = await import("../worker/src/rec-probes.js"), { DB, NEWS } = world().env, moved = "https://open.example.com/moved", robots = "https://open.example.com/robots.txt";
  addItem(DB, { source_key: KEY, url: OPEN });
  for (const lists of [{}, { sources: [KEY] }]) for (const url of [OPEN, moved]) {
    const n = web({ [robots]: "User-agent: *", [moved]: { to: OPEN }, [OPEN]: HTML });
    const r = await (await closing(lists, () => recProbeRoute({ DB, NEWS, RECS: "on" }, { kind: "ir_page", url }, { actor: "admin" }, { fetchImpl: n.fetchImpl }))).json();
    assert.equal(n.calls.includes(OPEN), !lists.sources, JSON.stringify([url, r]));
    if (lists.sources) assert.equal(r.detail.why, "never_opened");
  }
});

test("bill texts: a closed host ends the read at once", () => closing({ hosts: ["govinfo.gov", "congress.gov"] }, async () => {
  const env = { DB: zenithDb() }, { BILL_SOURCES: [key] } = await import("../worker/src/bill-lines.js");
  addItem(env.DB, { source_key: key, url: "https://www.govinfo.gov/app/details/BILLS-119hr3838rh", ingested_at: new Date().toISOString() });
  const { out, calls } = await net(() => billLinesPass(env));
  assert.deepEqual([calls, out.items.map((i) => [i.status, i.error])], [[], [["failed", "headline_only"]]]);
}));

// --- An article added by hand whose page was not opened ---------------------------------------------
const ORDER = "A made-up order of widgets", MINE = "https://paper.example.com/a-made-up-order", SHORT = "https://short.example.com/x";
const PASTED = `${ORDER}\n${"The made-up order is worth $5 million this term. ".repeat(20)}`;
const claims = async (env, path = "/v1/queue/claim") => (await request(worker, { ...env, ...TOKENS }, "POST", path, { role: "grader", body: { limit: 10 } })).body.items;
const mark = (i) => [i.source_key, i.url, i.excerpt_status, Boolean(i.excerpt), i.no_open === true];
const ways = {
  "an article of a closed source, collected and left out": { lists: { sources: [KEY] }, link: MINE, asked: [], found: "filtered", setUp: (w) => w.cursors(w.news(MINE, ORDER, { key: KEY }) + 5) },
  "a short link that ends at a closed host": { lists: { hosts: [HOST] }, link: SHORT, asked: [SHORT, SHORT], found: "not_collected" },
  "a short link that ends at an article of a closed source": { lists: { sources: [KEY] }, link: SHORT, asked: [SHORT, SHORT], found: "filtered", to: MINE, setUp: (w) => w.cursors(w.news(MINE, ORDER, { key: KEY }) + 5) },
};
const wayTo = (x) => web({ [SHORT]: { to: x.to ?? `https://${HOST}/a` }, [`https://${HOST}/a`]: page({ og: ORDER, body: HTML }), [MINE]: page({ og: ORDER, body: HTML }) });

for (const [name, x] of Object.entries(ways)) {
  test(`Add it: ${name} is stored as one whose page is never opened, and its claims say so`, () => closing(x.lists, async () => {
    for (const [ticker, path] of [["TST", "/v1/queue/claim"], ["other", "/v1/aux/claim"]]) {
      const w = world(), n = wayTo(x);
      x.setUp?.(w);
      const f = await send(w.env, { kind: "find", input: x.link }, { net: n });
      assert.equal(f.outcome, x.found);
      assert.equal((await send(w.env, { kind: "miss", request_id: f.request.id, ticker, title: ORDER }, { net: n })).outcome, "added");
      assert.deepEqual(n.calls.filter((u) => u !== SHORT), []);
      assert.deepEqual((await claims(w.env, path)).map(mark), [["ask_added", x.link, "headline_only", false, true]], path);
    }
  }));
  test(`A message: ${name} keeps the mark, alone, with its text, and with a text that comes later`, () => closing(x.lists, async () => {
    const at = (w) => claims(w.env, "/v1/aux/claim");
    const sent = async (message, more = {}) => { const w = world(); x.setUp?.(w); await send(w.env, { kind: "miss", send_id: "s", message, title: ORDER, ...more }, { net: wayTo(x) }); return w; };
    const w = await sent(x.link);
    await change(w.env, 1, "add_to", { text: PASTED }, { net: wayTo(x) });
    assert.deepEqual((await at(w)).map(mark), [["ask_added", x.link, "pasted_only", true, true]]);
    const [row] = w.rows("SELECT excerpt FROM aux_items");
    assert.match(row.excerpt, /worth \$5 million/);
    assert.deepEqual((await at(await sent(x.link))).map(mark), [["ask_added", x.link, "headline_only", false, true]]);
  }));
}

test("a text without a link, then the link of an article of a closed source: the text stays and the mark comes", () => closing({ sources: [KEY] }, async () => {
  const w = world(), n = web({ [MINE]: page({ og: ORDER, body: HTML }) });
  w.cursors(w.news(MINE, ORDER, { key: KEY }) + 5);
  await send(w.env, { kind: "miss", send_id: "s", input: PASTED }, { net: n });
  assert.equal(w.rows("SELECT excerpt_status AS s FROM aux_items")[0].s, "ok");
  await change(w.env, 1, "add_to", { link: MINE }, { net: n });
  assert.deepEqual([(await claims(w.env, "/v1/aux/claim")).map(mark), n.calls], [[["ask_added", MINE, "pasted_only", true, true]], []]);
}));

test("a link that comes after the headline alone: a page that is not opened marks the article; an open one does not", () => closing({ hosts: [HOST] }, async () => {
  for (const [to, want] of [[`https://${HOST}/a`, ["headline_only", true]], ["https://gone.example.com/a", ["skipped_ask", false]]]) {
    const w = world(), n = web({ [SHORT]: { to }, "https://gone.example.com/a": 403 });
    await send(w.env, { kind: "miss", send_id: "s", title: ORDER, message: ORDER }, { net: n });
    await change(w.env, 1, "add_to", { link: SHORT }, { net: n });
    const [i] = await claims(w.env, "/v1/aux/claim");
    assert.deepEqual([i.url, i.excerpt_status, i.no_open === true], [SHORT, ...want]);
  }
}));

test("Add news on the main Zenith: a page that refuses is stored as before, and nothing is marked", async () => {
  const w = world(), n = web({ [MINE]: 403 });
  const f = await send(w.env, { kind: "find", input: MINE }, { net: n });
  await send(w.env, { kind: "miss", request_id: f.request.id, ticker: "TST", title: ORDER }, { net: n });
  assert.deepEqual((await claims(w.env)).map(mark), [["ask_added", MINE, "skipped_ask", false, false]]);
});

// --- Copies of one story ----------------------------------------------------------------------------
const DEAL = "Testco signs a made-up fleet deal with Synthco", HOUR = 3_600_000, hoursAgo = (n) => new Date(Date.now() - n * HOUR).toISOString();
const A = "https://closed.example.net/a", B = "https://open.example.com/b", C1 = "volvo_autonomous", C2 = "aur_rel"; // two sources of one covered company
function lanes() {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, AUX_TEXT_SHOW: "1", AUX_TEXT_PRESS: "1" };
  env.DB.db.prepare("INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')").run();
  const nm = (key, url, h, title = DEAL) => env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)").run(key, url, title, hoursAgo(h), hoursAgo(h));
  for (const k of [C1, C2, "kratos", "managed_widgetco_news"]) nm(k, `https://old.example.com/${k}`, 960, `An earlier made-up row of ${k}`);
  const of = (table) => env.DB.rows(`SELECT url, source_key AS k, state, skip_reason AS r, admit FROM ${table} WHERE nm_first_seen > ? ORDER BY nm_rowid`, hoursAgo(48)).map((x) => [x.k, x.r ?? (x.admit ? `held ${x.admit}` : x.state)]);
  return { env, nm, of };
}

test("Coverage: a first copy whose page is never opened does not hold a second one that can be opened, in the database or in one batch", async () => {
  for (const lists of [{ hosts: [HOST] }, { sources: [C1] }]) for (const apart of [true, false]) await closing(lists, async () => {
    const { env, nm, of } = lanes();
    nm(C1, A, 3); if (apart) await ingest(env);
    nm(C2, B, 2); await ingest(env);
    assert.deepEqual(of("items"), [[C1, "pending"], [C2, "pending"]], JSON.stringify([lists, apart]));
    const { calls } = await net(() => enrich(env));
    assert.deepEqual(calls.map((c) => c.split(" ")[1]).filter((u) => !u.includes("old.example.com")), [B]);
    const got = (await claims(env)).filter((i) => i.title === DEAL).map((i) => [i.url, i.no_open === true, Boolean(i.excerpt)]).sort();
    assert.deepEqual(got, [[A, true, false], [B, false, true]]);
    // A third copy is held again: a closed one or an open one, each behind a row of its story.
    nm(C2, `${B}/3`, 1); nm(C1, `${A}/4`, 1); await ingest(env);
    assert.deepEqual(of("items").slice(2), [[C2, "story_dup"], [C1, "story_dup"]]);
  });
});

test("Coverage: with nothing closed, and with an open first copy, the later copy is held as before", async () => {
  for (const [lists, first, second] of [[{}, [C1, A], [C2, B]], [{ hosts: [HOST] }, [C2, B], [C1, A]]]) await closing(lists, async () => {
    const { env, nm, of } = lanes();
    nm(...first, 3); nm(...second, 2); await ingest(env);
    assert.deepEqual(of("items").map((x) => x[1]), ["pending", "story_dup"]);
  });
});

test("Auxiliary: one address or one title from a closed and an open source, in the database and in one batch", async () => {
  const URL1 = "https://wire.example.com/r/1", OTHER_TITLE = "Widgetco newsroom partner deal announced today";
  for (const apart of [true, false]) await closing({ sources: ["kratos"] }, async () => {
    const { env, nm, of } = lanes();
    nm("kratos", URL1, 3); if (apart) await ingestAux(env);
    nm("managed_widgetco_news", URL1, 2, OTHER_TITLE); await ingestAux(env);
    assert.deepEqual(of("aux_items"), [["kratos", "pending"], ["managed_widgetco_news", "pending"]], String(apart));
    const { calls } = await net(() => enrichAuxText(env));
    assert.deepEqual(calls.map((c) => c.split(" ")[1]), [URL1]);
  });
  const { env, nm, of } = lanes();
  nm("kratos", URL1, 3); nm("managed_widgetco_news", URL1, 2, OTHER_TITLE); await ingestAux(env);
  assert.deepEqual(of("aux_items").map((x) => x[1]), ["pending", "story_dup"]);
});

test("while nothing is closed, the pass over held copies reads nothing", async () => {
  assert.equal(await freeCopies({ DB: { prepare() { throw new Error("a read"); } } }), null);
});

test("the copy decision: closed never holds or replaces open, and closed is held as any other row", async () => {
  const { decideCopy } = await import("../worker/src/story.js"), first = "2026-03-01T00:00:00.000Z", later = "2026-03-01T01:00:00.000Z";
  const row = (o) => ({ nm_rowid: 2, first_seen: later, rank: 0, has_text: false, admit: null, closed: false, ...o });
  const cand = (o) => ({ id: 1, nm_rowid: 1, nm_first_seen: first, rank: 0, has_text: false, held: false, closed: false, ...o });
  const says = (r, ...c) => { const d = decideCopy(row(r), c.map(cand)); return [d.action, d.canonical?.nm_rowid ?? null]; };
  assert.deepEqual(says({}, { closed: true }), ["none", null]);
  assert.deepEqual(says({}, { closed: true, rank: 3, has_text: true }), ["none", null]);
  assert.deepEqual(says({}, { closed: true }, { nm_rowid: 5 }), ["hold", 5], "the open one behind it holds");
  assert.deepEqual(says({ closed: true }, { closed: true }), ["hold", 1]);
  assert.deepEqual(says({ closed: true }, {}), ["hold", 1]);
  assert.deepEqual(says({}, { closed: true, held: true }), ["swap", 1]);
  assert.deepEqual(says({ closed: true, rank: 3 }, { held: true }), ["none", null], "an open copy that waits is not folded into a closed one");
});

test("a first copy that turns out to lead to a closed host lets its open copies go, in both lists", () => closing({ hosts: [HOST] }, async () => {
  assert.match(src("index.js"), /freeCopies\(env[\s\S]*releaseHeld\(gateEnv\(env\)\)/, "each full tick, before the held rows are released");
  const LINK = "https://links.example.org/1", far = { [LINK]: to(A) };
  const { env, nm, of } = lanes();
  nm(C1, LINK, 3); nm(C2, B, 2); nm(C1, `${A}/2`, 1); await ingest(env);
  assert.deepEqual(of("items").map((x) => x[1]), ["pending", "story_dup", "story_dup"]);
  await net(() => enrich(env), far); await freeCopies(env); await freeCopies(env);
  assert.deepEqual(of("items").map((x) => x[1]), ["pending", "held rescue", "story_dup"]);
  const x = lanes();
  x.nm("kratos", LINK, 3); x.nm("kratos", B, 2); await ingestAux(x.env);
  assert.deepEqual(x.of("aux_items").map((r) => r[1]), ["pending", "story_dup"]);
  await net(() => enrichAuxText(x.env), far); await freeCopies(x.env);
  assert.deepEqual(x.of("aux_items").map((r) => r[1]), ["pending", "held rescue"]);
}));

test("the rescue: a closed live copy does not keep an open row out", async () => {
  for (const [lists, want] of [[{ hosts: [HOST] }, [1, 0]], [{}, [0, 1]]]) await closing(lists, async () => {
    const { env, nm } = lanes();
    nm(C1, A, 3); nm(C2, B, 2, "Another made-up line for now"); await ingest(env);
    env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'stale_on_arrival', title = ?, story_key = NULL WHERE url = ?").run(DEAL, B);
    const r = await rescueSkipped(env, { since: hoursAgo(48).slice(0, 10), reasons: ["stale_on_arrival"], kind: "coverage", dry_run: true });
    assert.deepEqual([r.held?.coverage, r.has_live_copy?.coverage], want, JSON.stringify(r));
  });
});

// --- Every claim ------------------------------------------------------------------------------------
test("a golden item whose page led to a closed host says no_open in a replay claim, as one at a closed host does", () => closing({ hosts: [HOST] }, async () => {
  const env = { DB: zenithDb(), ...TOKENS, REPLAY_BATCH: "10", REPLAY_DAILY: "20", REPLAY_WEEKLY: "100" }, at = "2026-01-05T01:00:00Z", now = new Date().toISOString();
  const { RUBRIC_VERSION } = await import("../worker/src/rubric.generated.js");
  const urls = [[SHORT, "headline_only"], [A, "headline_only"], [`${SHORT}/2`, "pasted_only"], [OPEN, "ok"]];
  urls.forEach(([url, s], i) => insertRow(env.DB, "golden_items", { code: `G${i}`, class: "anchor", basis: "rule", ticker: "RCAT", source_key: "redcat", title: `Synthetic golden item ${i}`, url, first_seen: at,
    first_seen_rule: "published_plus_1h", published: "2026-01-05T00:00:00Z", excerpt: s === "headline_only" ? null : "Text.", excerpt_status: s, expect: '{"RCAT":[40,60]}', active: 1, added_at: now }));
  const armed = await request(worker, env, "POST", "/v1/admin/replay", { body: { action: "arm", kind: "baseline" } });
  assert.equal(armed.status, 200, JSON.stringify(armed.body));
  insertRow(env.DB, "runs", { id: "run-idle", started_at: now, last_seen_at: now, claimed: 0 });
  const { body } = await request(worker, env, "POST", "/v1/replay/claim", { role: "grader", body: { limit: 10, run_id: "run-idle", local: { live: RUBRIC_VERSION, candidate: null } } });
  assert.deepEqual(body.items.map((i) => [i.url, i.no_open === true]).sort(), [[SHORT, true], [A, true], [`${SHORT}/2`, true], [OPEN, false]].sort(), JSON.stringify(body));
}));

test("the headline pass marks what the live claim marks, an Auxiliary page that led to a closed host included", () => closing({ hosts: [HOST] }, async () => {
  const env = { DB: zenithDb(), ...TOKENS }, at = new Date().toISOString(), { default: COVERED } = await import("../worker/src/covered.json"), ticker = COVERED.tickers[0];
  const grade = (table, grades, id, more) => env.DB.db.prepare(`UPDATE ${table} SET state = 'graded', grade_id = ? WHERE id = ?`).run(insertRow(env.DB, grades, { item_id: id, run_id: "syn", score: 80, band: "digest", why: "Synthetic", flags: "[]", graded_at: at, ...more }), id);
  for (const [n, s] of [[1, "headline_only"], [2, "pasted_only"], [3, "ok"]]) {
    const id = addItem(env.DB, { url: `${SHORT}/${n}`, ticker, title: `Testco ships widgets ${n}`, nm_first_seen: at, ingested_at: at, excerpt_status: s });
    grade("items", "grades", id, { ticker, rubric_version: "r-syn", model: "syn" });
  }
  const aux = addAuxItem(env.DB, { url: `${SHORT}/4`, title: "Synthco ships widgets", nm_first_seen: at, ingested_at: at });
  env.DB.db.prepare("UPDATE aux_items SET page_status = 'headline_only' WHERE id = ?").run(aux);
  grade("aux_items", "aux_grades", aux, { entity: "Synthco", reads_through: "[]" });
  const items = await claims(env, "/v1/headlines/claim");
  assert.deepEqual(items.map((i) => [i.url.slice(-1), i.no_open === true]).sort(), [["1", true], ["2", true], ["3", false], ["4", true]]);
  assert.ok(items.every((i) => !("read" in i) && !("page" in i) && !("source_key" in i)));
}));

test("a PDF on a closed host that a feed names does not close the item's own page", () => closing({ hosts: [HOST] }, async () => {
  const deck = { id: 1, title: "Testco ships widgets", excerpt_tries: 0, source_key: "src_other", url: OPEN, excerpt_source: `https://${HOST}/d.pdf` };
  const { out, calls } = await net(() => fetchExcerpt({}, deck), { [OPEN]: "<p>Nothing here.</p>" });
  assert.deepEqual([out.status, out.replaceSource, out.source, calls], ["skipped_empty", true, null, [`manual ${OPEN}`]]);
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
