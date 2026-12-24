// Two copies with earnings summaries on, from the routine's side: the real command-line tool, run as a program against the two
// Workers, the link that starts a routine, and texts that both keep or fetch. The three `todo` tests are about this repo's own tool,
// which the main Zenith's routine uses and which is not changed here: an analyst's routine has a tool of its own, one folder for one
// analyst, that stops at another's address.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dropTemp } from "./helpers/copies.js";
import { addDocText, addItem, insertRow, rows, sha256, TESTCO_RELEASE } from "./helpers/earnings-fixtures.js";
import { earningsCliHarness } from "./helpers/earnings-cli.js";
import { makePair, tableNames } from "./helpers/isolation.js";
import { DAY0, mainChecksIn, startClock } from "./helpers/earnings-copies-pair.js";
import { SITE, callHtml, listHtml, pathOf, setDesk } from "./helpers/feed-site.js";
import { COPIES, DOORS, EARNINGS_ON, ETOK, OWN, PAGES, WORD, builds, card, changedTables, claim, moved, otherOf, seed, shots, signIn, snapshot, w, wordsOf, work, workingPair } from "./helpers/earnings-copies.js";

let built, cli;
before(async () => { built = await builds(); cli = await earningsCliHarness(); });
after(async () => { await cli.close(); dropTemp(); });
const both = async (fn) => { for (const copy of COPIES) await fn(copy, otherOf(copy)); };
// The tool in a folder, at one copy's address, with one token.
const run = (co, args, c, token) => cli.runCli(args, { checkout: co, worker: { fetch: c.worker.fetch, env: c.env }, env: { ZENITH_EARNINGS_TOKEN: token, ZENITH_COPY: "zn-000000000000" } });
const freshPair = async (env = EARNINGS_ON) => { const p = await makePair(built, { env }); for (const x of COPIES) { p[x].ids = seed(p[x]); p[x].cookie = await signIn(p[x]); } return p; };
const allText = (r) => [r.stdout, r.stderr, ...Object.values(r.files)].join("\n");

test("control: each routine, with its own address and token, gets its own claim and sheet", async () => {
  const p = await freshPair();
  await both(async (copy, other) => {
    const r = await run(cli.checkout(), ["claim", "1"], p[copy], ETOK(copy));
    assert.equal(r.code, 0, r.stdout);
    assert.ok(allText(r).includes(w(copy, "sheet")));
    assert.deepEqual(wordsOf(other, allText(r)), []);
  });
});

test("one analyst's routine pointed at the other's address, with its own token", async () => {
  const p = await freshPair(), was = shots(p);
  await both(async (copy, other) => {
    const r = await run(cli.checkout(), ["claim", "1"], p[other], ETOK(copy));
    assert.equal(r.code, 3);
    assert.match(r.stdout, /API ERROR 401/);
    assert.deepEqual(Object.keys(r.files), []);
  });
  assert.deepEqual(moved(p, was), []);
});

test("a routine set up with the other's address and the other's token", { todo: "this tool takes any https address and never asks whose routine it is" }, async () => {
  const p = await freshPair(), co = cli.checkout();
  const r = await run(co, ["claim", "1"], p.a00, ETOK("a00"));   // in a99's routine
  const got = wordsOf("a00", allText(r));
  mkdirSync(join(co.root, ".zenith/earnings"), { recursive: true });
  writeFileSync(join(co.root, ".zenith/earnings/summary.json"), JSON.stringify(card("a99", 1)));
  await run(co, ["submit"], p.a00, ETOK("a00"));
  const stored = wordsOf("a99", JSON.stringify(snapshot(p.a00.dbs)));
  assert.deepEqual([got, stored], [[], []]);
});

test("a claim taken at one copy, the summary sent to the other", async () => {
  const p = await freshPair();
  await both(async (copy, other) => {
    const co = cli.checkout();
    p[copy].dbs.DB.exec("DROP TRIGGER IF EXISTS earnings_claims_no_delete"); p[copy].dbs.DB.exec("DELETE FROM earnings_claims"); // so that each way round starts fresh
    assert.equal((await run(co, ["claim", "1"], p[copy], ETOK(copy))).code, 0);
    writeFileSync(join(co.root, ".zenith/earnings/summary.json"), JSON.stringify(card(copy, 1)));
    const was = shots(p), r = await run(co, ["submit"], p[other], ETOK(other));
    assert.equal(r.code, 3);
    assert.match(r.stdout, /NOT POSTED: unknown claim/);
    assert.deepEqual(moved(p, was), []);
  });
});

test("one working folder used for two analysts, one after the other", { todo: "a claim does not clear summary.json" }, async () => {
  const p = await freshPair(), co = cli.checkout();
  assert.equal((await run(co, ["claim", "1"], p.a00, ETOK("a00"))).code, 0);
  writeFileSync(join(co.root, ".zenith/earnings/summary.json"), JSON.stringify(card("a00", 1)));
  assert.equal((await run(co, ["submit"], p.a00, ETOK("a00"))).code, 0);
  const next = await run(co, ["claim", "1"], p.a99, ETOK("a99"));         // a99's routine, right address and token, same folder
  const left = wordsOf("a00", allText(next));
  await run(co, ["submit"], p.a99, ETOK("a99"));                 // before it wrote a card of its own
  const stored = wordsOf("a00", JSON.stringify(snapshot(p.a99.dbs)));
  assert.deepEqual([left, stored], [[], []]);
});

test("the same folder when the second analyst has nothing due", { todo: "nothing due returns before the old files are cleared" }, async () => {
  const p = await freshPair(), co = cli.checkout();
  assert.equal((await run(co, ["claim", "2"], p.a00, ETOK("a00"))).code, 0);
  p.a99.dbs.DB.exec("UPDATE earnings_watch SET enabled = 0");
  const r = await run(co, ["claim"], p.a99, ETOK("a99")), left = wordsOf("a00", allText(r));
  assert.match(r.stdout, /NOTHING DUE/);
  assert.deepEqual(left, []);
});

test("one copy's start link aimed at the other analyst's routine", async () => {
  const link = (n) => ({ EARNINGS_FIRE_URL: `https://api.anthropic.com/v1/claude_code/routines/trig_madeup0${n}/fire`, EARNINGS_FIRE_TOKEN: `made-up-start-token-${n}` });
  const p = await freshPair({ a00: { ...EARNINGS_ON.a00, ...link(2) }, a99: { ...EARNINGS_ON.a99, ...link(1) } }); // crossed
  await both(async (copy, other) => {
    const c = p[copy], o = p[other], was = snapshot(o.dbs), { sent } = await c.tick();
    const fired = sent.filter((s) => s.url.startsWith("https://api.anthropic.com/"));
    assert.ok(fired.length >= 1, "it does start");
    for (const f of fired) {
      assert.match(JSON.parse(f.body).text, /^event=\d+ stage=(first_take|full)$/);
      const n = /event=(\d+)/.exec(f.body)[1];
      const r = await run(cli.checkout(), ["claim", n], o, ETOK(other)); // what the other's routine then does with it
      assert.deepEqual(wordsOf(copy, allText(r)), []);
    }
    assert.deepEqual(changedTables(was, snapshot(o.dbs)).filter((t) => t !== "core.earnings_claims"), []);
  });
});

// --- Texts kept or fetched for both -----------------------------------------------------------------------------------------
test("the document store: the same article number in both copies, a different stored text in each", async () => {
  const p = await makePair(built, { env: EARNINGS_ON }), now = Date.now(), ago = new Date(now - 30 * 60_000).toISOString();
  for (const copy of COPIES) {
    const db = p[copy].env.DB;
    for (const key of ["cursor_cov", "cursor_aux"]) insertRow(db, "earnings_state", { key, value: "0" });
    insertRow(db, "earnings_watch", rows.watch({ source_keys_json: '["tst_releases"]', transcript_source: null }));
    const id = addItem(db, { source_key: "tst_releases", title: "Testco Reports Third Quarter Fiscal 2026 Results", url: "https://testco.example.com/news/q3", published: ago, nm_first_seen: ago, ingested_at: ago });
    addDocText(db, { itemId: id, kind: "page", body: `${TESTCO_RELEASE} ${w(copy, "doc")} ${"A made-up sentence about widgets. ".repeat(80)}`, parts: {} });
    p[copy].item = id;
  }
  assert.equal(p.a00.item, p.a99.item, "the numbers collide");
  const calls = [];
  await both(async (copy, other) => {
    const { earningsTick } = await p[copy].imp("earnings-tick.js"), was = snapshot(p[other].dbs);
    const r = await earningsTick(p[copy].env, { now, fetchImpl: async (u, i) => { calls.push({ u: String(u), h: JSON.stringify(i?.headers ?? {}) }); return new Response("", { status: 404 }); } });
    assert.equal(r.release?.attached, 1, JSON.stringify(r));
    const texts = p[copy].dbs.DB.rows("SELECT source, body FROM earnings_texts");
    assert.deepEqual(texts.map((t) => t.source), ["doc_store"]);
    assert.deepEqual([wordsOf(copy, texts[0].body), wordsOf(other, texts[0].body)], [[w(copy, "doc")], []]);
    assert.deepEqual(changedTables(was, snapshot(p[other].dbs)), []);
  });
});

test("both copies fetching the same public page: what the site sees", async () => {
  const p = await makePair(built, { env: EARNINGS_ON }), now = Date.now(), ago = new Date(now - 30 * 60_000).toISOString(), seen = {}, body = {};
  for (const copy of COPIES) {
    const db = p[copy].env.DB, url = "https://testco.example.com/news/q3";
    for (const key of ["cursor_cov", "cursor_aux"]) insertRow(db, "earnings_state", { key, value: "0" });
    insertRow(db, "earnings_watch", rows.watch({ source_keys_json: '["tst_releases"]' }));
    addItem(db, { source_key: "tst_releases", title: "Testco Reports Third Quarter Fiscal 2026 Results", url, published: ago, nm_first_seen: ago, ingested_at: ago });
    const { earningsTick } = await p[copy].imp("earnings-tick.js");
    seen[copy] = [];
    await earningsTick(p[copy].env, { now, sleep: async () => {}, fetchImpl: async (u, i) => { seen[copy].push([String(u), i?.method ?? "GET", JSON.stringify(i?.headers ?? {}), String(i?.body ?? "")]);
      return String(u) === url ? new Response(`<html><body><h1>Testco results</h1><p>${TESTCO_RELEASE}</p></body></html>`, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 }); } });
    body[copy] = db.rows("SELECT sha256, body FROM earnings_texts").map((t) => ({ ...t }));
  }
  assert.ok(seen.a00.length === 1 && body.a00.length === 1, "the release, and nothing of the transcript site, which a copy never asks by itself");
  assert.deepEqual(seen.a00, seen.a99, "the two are the same to the byte");
  assert.deepEqual(body.a00, body.a99);
  for (const copy of COPIES) assert.ok(!/a00|a99|qzz|qnn/i.test(JSON.stringify(seen[copy])), copy);
});

// A store of transcripts found by event number would hand one analyst the other's call, because the numbers of two copies collide.
// Here event 1 of a00 is TST's call and event 2 its own company's; in a99 it is the other way round.
test("the shared reader's one table of transcripts: the public page once for both, each event its own call, a pasted page in neither the table nor the other's claim", async () => {
  const stop = startClock(DAY0), iso = (ms) => new Date(ms).toISOString(), HOUR = 60 * 60_000;
  const call = { tst: { id: 7001, date: "2026-12-15" }, tsx: { id: 7002, date: "2026-12-15" }, tso: { id: 7003, date: "2026-12-15" } }, has = { a00: ["tst", "tsx"], a99: ["tso", "tst"] }, asked = [];
  const site = async (u) => {
    const url = String(u), slug = Object.keys(call).find((x) => url.startsWith(`${SITE}/stocks/${x}/transcripts/`)), html = (x) => new Response(x, { headers: { "content-type": "text/html; charset=utf-8" } });
    asked.push(url);
    if (url === `${SITE}/robots.txt`) return new Response("User-agent: *\nDisallow: /pro/", { headers: { "content-type": "text/plain" } });
    if (slug && url === SITE + pathOf(slug, call[slug])) return html(callHtml(call[slug], { title: `${slug.toUpperCase()} Example Corp. (${slug.toUpperCase()}) Q3 2026 Earnings Call Transcript` }));
    return slug ? html(listHtml(slug, [call[slug]])) : new Response("", { status: 404 });
  };
  try {
    const p = await makePair(built, { env: EARNINGS_ON, site });
    setDesk(p.feed, { stopped: 0, here_at: iso(DAY0), serve_from: iso(DAY0) });
    for (const copy of COPIES) for (const slug of has[copy]) {
      const T = slug.toUpperCase(), watch_id = insertRow(p[copy].env.DB, "earnings_watch", rows.watch({ subject: T, ticker: T, display_name: `${T} Example Corp.`, source_keys_json: `["${slug}"]`,
        aliases_json: `["${T} Example"]`, ir_hosts_json: "[]", transcript_source: `stockanalysis:${slug}`, transcript_status: "ok" }));
      insertRow(p[copy].env.DB, "earnings_events", rows.event({ watch_id, subject: T, release_at: iso(DAY0 - 4 * HOUR), release_src: "sec", call_at: iso(DAY0 - 3 * HOUR), call_at_source: "release", poll_next_at: iso(DAY0) }));
    }
    const read = (copy) => p[copy].dbs.DB.rows("SELECT event_id, url, sha256, body FROM earnings_texts WHERE kind = 'transcript' ORDER BY event_id").map((t) => ({ ...t }));
    for (let i = 0; i < 24 && COPIES.some((c) => read(c).length < 2); i++) { await mainChecksIn(p, DAY0 + i * 5 * 60_000); for (const copy of COPIES) await p[copy].tick("* * * * *", DAY0 + i * 5 * 60_000 + Number(p[copy].env.TICK_OFFSET_MIN) * 60_000); }
    const texts = { a00: read("a00"), a99: read("a99") };
    for (const copy of COPIES) assert.deepEqual(texts[copy].map((t) => [t.event_id, t.url]), has[copy].map((slug, i) => [i + 1, SITE + pathOf(slug, call[slug])]), copy);
    assert.equal(asked.filter((u) => u === SITE + pathOf("tst", call.tst)).length, 1, "the page of the company both follow is read once");
    assert.deepEqual([texts.a00[0].sha256, texts.a00[0].body], [texts.a99[1].sha256, texts.a99[1].body]);
    // What each analyst's own pasted page of that call gave stays in the copy it was pasted in.
    await both(async (copy) => {
      const body = `Testco call notes from a private page. ${w(copy, "pasted")} ${"A made-up sentence about widgets. ".repeat(40)}`;
      insertRow(p[copy].env.DB, "earnings_texts", rows.text({ event_id: has[copy].indexOf("tst") + 1, kind: "transcript", trust: "third_party", source: "owner_url", pipeline: null, item_id: null,
        url: `https://example.com/${w(copy, "paste")}`, title: "Pasted page", fetched_at: iso(Date.now()), sha256: sha256(body), body }));
      await p[copy].tick();
    });
    await both(async (copy, other) => {
      for (const [i, slug] of has[copy].entries()) {
        const r = await claim(p[copy], ETOK(copy), { event_id: i + 1, stage: "full" });
        assert.equal(r.status, 200, r.text.slice(0, 300));
        for (const x of Object.keys(call)) assert.equal(r.text.includes(`about the widgets of ${call[x].id}.`), x === slug, `${copy} event ${i + 1}: ${x}`);
        assert.equal(r.text.includes(w(copy, "pasted")), slug === "tst");
        assert.deepEqual(wordsOf(other, r.text), []);
      }
    });
    const kept = p.feed.DB.rows("SELECT * FROM transcript_pages");
    assert.ok(kept.some((r) => r.body?.includes(`about the widgets of ${call.tst.id}.`)), "the look works");
    for (const t of tableNames(p.feed.DB)) {
      const text = JSON.stringify(p.feed.DB.rows(`SELECT * FROM "${t}"`));
      assert.deepEqual([wordsOf("a00", text), wordsOf("a99", text)], [[], []], t);
      if (/^(?:transcript_pages|desk)/.test(t)) assert.ok(!/a00|a99|FY2026Q3/.test(text), `${t}: whose question it was`);
    }
  } finally { stop(); }
});

// --- A direct link ------------------------------------------------------------------------------------------------------------
test("a link to the other copy's summary pasted in as a transcript: the Worker itself fetches it", async () => {
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const c = p[copy], o = p[other], links = ["/p/earnings?e=1", "/p/earnings", "/v1/earnings?view=event&e=1", "/m"];
    c.dbs.DB.exec("DROP TRIGGER earnings_actions_no_delete"); c.dbs.DB.exec("DELETE FROM earnings_actions");
    for (const l of links) assert.equal((await c.fetch("/v1/earnings/action", { token: c.env.APP_TOKEN, body: { action: "paste_url", event_id: 1, url: `${o.origin}${l}` } })).status, 200);
    const { earningsTick } = await c.imp("earnings-tick.js"), seen = [], was = snapshot(c.dbs)["core.earnings_texts"];
    // The other Worker on the network; robots.txt let through as well, so that the page itself is asked.
    for (let i = 0; i < 3; i++) await earningsTick(c.env, { now: Date.now(), sleep: async () => {}, fetchImpl: async (u, init) => {
      const url = new URL(String(u));
      if (url.origin !== o.origin) return new Response("", { status: 404 });
      const r = url.pathname === "/robots.txt" ? new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } }) : await o.worker.fetch(new Request(url, { headers: init?.headers, redirect: "manual" }), o.env, { waitUntil() {} });
      seen.push(`${url.pathname} ${r.status}`);
      return r;
    } });
    const results = c.dbs.DB.rows("SELECT value FROM earnings_actions WHERE action = 'paste_result'").map((r) => r.value);
    assert.equal(results.length, links.length, JSON.stringify(seen));
    assert.ok(!results.includes("stored"), JSON.stringify(results));
    assert.equal(snapshot(c.dbs)["core.earnings_texts"], was);
    assert.deepEqual(wordsOf(other, JSON.stringify(snapshot(c.dbs))), []);
  });
});
