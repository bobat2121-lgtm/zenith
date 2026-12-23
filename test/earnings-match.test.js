// Earnings summaries: three calls the transcript finder used to refuse (worker/src/earnings-store.js entityOk,
// earnings-sources.js, earnings-poll.js afterPage, earnings-tick.js pasteOne, earnings-admin.js):
//  A. a company whose name carries a legal ending nobody says on the call ("Testco PBC");
//  B. a company whose calls are listed under its home exchange (stockanalysis:tsx/TSTH), the watch keeping its own ticker;
//  C. an owner's link to the call of a quarter whose event is keyed by a later filing date.
// Each ends in a stored transcript and a full summary due. Synthetic rows and pages only (company "Testco", tickers TST
// and TSTH, test/fixtures/earnings/); every fetch is a stub and nothing goes to the network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS, request } from "./helpers/worker-env.js";
import { insertRow, rows } from "./helpers/earnings-fixtures.js";
import { virtualTick, onVirtualClock } from "./helpers/earnings-clock.js";
import { entityOk as anyEntityOk, shortName } from "../worker/src/earnings-store.js";
import { slugOf, indexUrl, parseIndex, titleTickers, parseTranscriptPage, pastedCallOk } from "../worker/src/earnings-sources.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { earningsTick } = await import("../worker/src/earnings-tick.js");
const { earningsAction } = await import("../worker/src/earnings-actions.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/earnings/${name}`, import.meta.url), "utf8");
const INDEX_HTML = fixture("tst-index.html");
const PAGE_HTML = fixture("tst-transcript.html");          // "Testco Corp. (TST) Q3 2026 ...", Earnings Call: Q3 2026, Nov 10, 2026
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const REL = "2026-11-10T21:05:00.000Z", CALL = "2026-11-10T21:30:00.000Z";
const NOW = Date.parse(CALL) + 31 * MIN;
const SA = "https://stockanalysis.com";
const INDEX = `${SA}/stocks/tst/transcripts/`, PAGE = `${INDEX}1003-q3-2026/`;
const HOME_INDEX = `${SA}/quote/tsx/TSTH/transcripts/`, HOME_PAGE = `${HOME_INDEX}1003-q3-2026/`;
const TITLE = "Testco Corp. (TST) Q3 2026 Earnings Call Transcript";
const titled = (title, html = PAGE_HTML) => { assert.ok(html.includes(TITLE)); return html.replace(TITLE, title); };
const homeIndex = INDEX_HTML.replaceAll("/stocks/tst/", "/quote/tsx/TSTH/");
const homePage = titled("Testco Corporation (TSX:TSTH) Q3 2026 Earnings Call Transcript &amp; Audio");
const ETOKEN = "syn-earnings-token-0123456789abcdef-mat";

// summarize (no fire secrets: a due fire is recorded, never sent), one watch, a fresh robots.txt, terms not due.
function newEnv(watch = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, EARNINGS: "summarize", EARNINGS_TOKEN: ETOKEN, CONTACT_EMAIL: "ops@example.com" };
  for (const [key, value] of [["cursor_cov", "0"], ["cursor_aux", "0"], ["terms_next_at", iso(NOW + 30 * DAY)]]) insertRow(env.DB, "earnings_state", { key, value });
  env.tst = insertRow(env.DB, "earnings_watch", rows.watch({ transcript_status: "ok", aliases_json: "[]", ...watch }));
  insertRow(env.DB, "earnings_hosts", rows.host({ robots_status: "ok", robots_text: "User-agent: *\nDisallow: /e/\n", robots_at: iso(NOW - HOUR), hour_key: null, hour_count: 0 }));
  return env;
}
function released(env, over = {}) {
  const id = insertRow(env.DB, "earnings_events", rows.event({ watch_id: env.tst, period_key: "FY2026Q3", release_at: REL, release_src: "sec", call_at: CALL,
    call_at_source: "release", poll_next_at: iso(Date.parse(CALL) + 30 * MIN), ...over }));
  insertRow(env.DB, "earnings_texts", rows.text({ event_id: id, item_id: 7001, body: "Testco Corp. release. Revenue was $16.0 million." }));
  return id;
}
function stub(routes) {
  const urls = [];
  return Object.assign(async (url) => {
    urls.push(String(url));
    const body = routes[String(url)];
    return new Response(body ?? "not found", { status: body == null ? 404 : 200, headers: { "content-type": "text/html; charset=utf-8" } });
  }, { urls });
}
const tick = (env, f, now = NOW) => virtualTick(earningsTick, env, { now, fetchImpl: f });
const q = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const event = (env, id) => q(env, "SELECT * FROM earnings_events WHERE id = ?", id)[0];
const OWNER = { actor: "app", via: "token" }, ADMIN = { actor: "admin", via: "token" };
// The paste queued and answered by one tick -> its answer's value.
async function pasted(env, id, url, html, { who = OWNER, now = NOW } = {}) {
  const r = await earningsAction(env, { action: "paste_url", event_id: id, url }, who, { now });
  assert.equal(r.status, 200);
  await tick(env, stub({ [url]: html, "https://transcripts.example.com/robots.txt": "User-agent: *\n" }), now + MIN);
  return q(env, "SELECT value FROM earnings_actions WHERE action = 'paste_result' ORDER BY id DESC LIMIT 1")[0]?.value;
}
// The transcript is stored, the full summary's fire is due, and the claim route serves it for a full summary.
async function assertFull(env, id, url, now) {
  assert.equal(event(env, id).state, "transcript_found");
  assert.deepEqual(q(env, "SELECT url, entity_ok FROM earnings_texts WHERE event_id = ? AND kind = 'transcript'", id), [{ url, entity_ok: 1 }]);
  assert.ok(q(env, "SELECT stage FROM earnings_fires WHERE event_id = ?", id).some((f) => f.stage === "full"), "the full summary's fire is due");
  const r = await onVirtualClock(now, () => worker.fetch(new Request("https://zenith.test/v1/earnings/claim", { method: "POST",
    headers: { authorization: `Bearer ${ETOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ event_id: id }) }), env, { waitUntil() {} }));
  const c = await r.json();
  assert.equal(r.status, 200, JSON.stringify(c));
  assert.equal(c.stage, "full");
  assert.ok(c.texts.some((t) => t.kind === "transcript" && t.url === url && t.entity_ok === 1));
}

// --- A: the name -------------------------------------------------------------------------------------
test("A: shortName drops a legal ending only, and nothing when fewer than 4 letters are left", () => {
  for (const n of ["Testco Inc", "Testco, Inc.", "Testco Corp.", "Testco Corporation", "TESTCO LTD", "Testco Limited", "Testco PLC", "Testco PBC",
    "Testco Public Benefit Corporation", "Testco N.V.", "Testco S.A.", "Testco Co., Ltd.", "Testco & Co.", "Testco LLC", "Testco L.P.", "Testco AG", "Testco SE", "Testco S.p.A.", "Testco SpA"]) {
    assert.equal(shortName(n)?.toLowerCase(), "testco", n);
  }
  for (const n of ["Testco", "Testco Holdings", "Testco Group", "Testco Technologies", "Abc Inc.", "Inc.", "Testcorp", "", null]) assert.equal(shortName(n), null, String(n));
  assert.equal(shortName("Testco Holdings, Inc."), "Testco Holdings");
});

test("A: entityOk with the title's ticker checked takes the short name as a whole word in the text or the title; the title never counts for the ticker", () => {
  const w = { display_name: "Testco PBC", aliases: [], ticker: "TST" };
  const entityOk = (text, watch, o = {}) => anyEntityOk(text, watch, { ...o, tickerOk: true });
  assert.equal(entityOk("Welcome to the Testco third quarter call.", w), 1);
  assert.equal(entityOk("Welcome to our third quarter call.", w), 0);
  assert.equal(entityOk("Welcome to our third quarter call.", w, { title: "Testco PBC (TST) Q3 2026 Earnings Call Transcript" }), 1);
  assert.equal(entityOk("Welcome to our third quarter call.", w, { title: "Testco (TST) Q3 2026 Earnings Call Transcript" }), 1);
  assert.equal(entityOk("Welcome to our third quarter call.", w, { title: "Otherco (TST) Q3 2026 Earnings Call Transcript" }), 0, "a ticker in the title");
  assert.equal(entityOk("Welcome to the Testcology third quarter call.", w, { title: "Testcology Inc. (TCO) Q3 2026" }), 0, "part of another word");
  assert.equal(entityOk("Welcome to the Testco call.", { display_name: "Testco Holdings", aliases: [] }), 0, "Holdings is part of the name");
  const word = { display_name: "Widget Corp.", aliases: [] };
  assert.equal(entityOk("We sold every widget we made.", word), 0, "an ordinary word in lower case");
  assert.equal(entityOk("Thank you for joining the Widget call.", word), 1);
});

test("A: entityOk with no ticker checked: the company the title is about must be the watch's, and a short name in the text is not enough", () => {
  const ok = (title, display_name = "Testco PBC", text = "Welcome to our third quarter call.", aliases = []) => anyEntityOk(text, { display_name, aliases, ticker: "TST" }, { title });
  for (const t of ["Testco PBC (TST) Q3 2026 Earnings Call Transcript", "Testco (TST) Q3 2026", "Testco Q3 2026 call", "TESTCO, Inc. - Q3 2026 call", "Testco Earnings Call"]) assert.equal(ok(t), 1, t);
  for (const t of ["Testco Robotics Inc. (TRB) Q3 2026", "Testco Robotics Q3 2026 earnings call", "Otherco Q3 2026 earnings call", "Otherco (TST) Q3 2026", "Q3 2026 Testco", "", null]) assert.equal(ok(t), 0, String(t));
  assert.equal(ok("Testco S.p.A. Q3 2026", "Testco SpA"), 1);
  assert.equal(ok("Testco Robotics Q3 2026", "Testco"), 0, "a name with no legal ending");
  assert.equal(ok("Example Widgets Q3 2026", "Testco PBC", undefined, ["Example Widgets Ltd"]), 1, "an alias");
  assert.equal(ok("Otherco Q3 2026 earnings call", "Testco PBC", "Otherco sold widgets to Testco"), 0);
  assert.equal(ok("Otherco Q3 2026 earnings call", "Target Corp.", "Target dates remain"), 0);
  assert.equal(ok("Otherco Q3 2026 earnings call", "Testco PBC", "Welcome to the Testco PBC call."), 1, "the full name in the text, as before");
});

test("A: polled and pasted pages of a name with a legal ending are stored; a page about another company is still refused", async () => {
  // The speakers name the company without its ending, or not at all: the page's title does.
  for (const html of [titled("Testco PBC (TST) Q3 2026 Earnings Call Transcript &amp; Audio"),
    titled("Testco PBC (TST) Q3 2026 Earnings Call Transcript &amp; Audio").replace(/Testco(?! PBC)/g, "our")]) {
    const env = newEnv({ display_name: "Testco PBC" });
    const id = released(env);
    await tick(env, stub({ [INDEX]: INDEX_HTML, [PAGE]: html }));
    await assertFull(env, id, PAGE, NOW + MIN);
    const env2 = newEnv({ display_name: "Testco PBC" });
    const id2 = released(env2, { state: "transcript_missing", poll_next_at: null });
    assert.equal(await pasted(env2, id2, PAGE, html), "stored");
    await assertFull(env2, id2, PAGE, NOW + 2 * MIN);
  }
  const other = titled("Otherco PBC (TST) Q3 2026 Earnings Call Transcript").replace(/Testco/g, "Otherco");
  const env = newEnv({ display_name: "Testco PBC" });
  const id = released(env);
  await tick(env, stub({ [INDEX]: INDEX_HTML, [PAGE]: other }));
  assert.match(event(env, id).poll_last_status, /^entity#/);
  assert.equal(await pasted(env, id, PAGE, other, { now: NOW + 10 * MIN }), "rejected_entity");
  assert.equal(q(env, "SELECT COUNT(*) n FROM earnings_texts WHERE kind = 'transcript'")[0].n, 0);
  // Any other pasted page: its title counts too.
  const url = "https://transcripts.example.com/calls/q3-2026";
  const page = (title) => `<html><head><title>${title}</title></head><body><main>${"<p>Synthetic line on the made-up orders of the third quarter of fiscal 2026.</p>\n".repeat(40)}</main></body></html>`;
  for (const [title, value, said = ""] of [["Testco Q3 2026 call", "stored"], ["Otherco Q3 2026 call", "rejected_entity"],
    ["Testco Robotics Q3 2026 earnings call", "rejected_entity", "Welcome to the Testco Robotics call."],
    ["Otherco Q3 2026 earnings call", "rejected_entity", "Otherco sold widgets to Testco."]]) {
    const e = newEnv({ display_name: "Testco PBC" });
    const i = released(e, { poll_next_at: iso(NOW + DAY) });
    assert.equal(await pasted(e, i, url, page(title).replace("<main>", `<main><p>${said}</p>`)), value, title);
    assert.equal(event(e, i).state, value === "stored" ? "transcript_found" : "released", title);
  }
  // A watch with no ticker: no title ticker is checked on a Stock Analysis page, so its title must name the company itself.
  for (const [title, value] of [["Testco PBC (TST) Q3 2026 Earnings Call Transcript", "stored"], ["Testco Robotics Inc. (TRB) Q3 2026 Earnings Call Transcript", "rejected_entity"]]) {
    const html = titled(title);
    const e = newEnv({ display_name: "Testco PBC", ticker: null });
    assert.equal(await pasted(e, released(e, { state: "transcript_missing", poll_next_at: null }), PAGE, html), value, title);
    assert.equal(q(e, "SELECT COUNT(*) n FROM earnings_texts WHERE kind = 'transcript'")[0].n, value === "stored" ? 1 : 0, title);
    const e2 = newEnv({ display_name: "Testco PBC", ticker: null });
    const i2 = released(e2);
    await tick(e2, stub({ [INDEX]: INDEX_HTML, [PAGE]: html }));
    assert.equal(event(e2, i2).state === "transcript_found", value === "stored", title);
  }
});

// --- B: the home listing -----------------------------------------------------------------------------
test("B: slugOf, indexUrl, parseIndex and the title check read stockanalysis:<exchange>/<TICKER>", () => {
  assert.equal(slugOf("stockanalysis:tsx/TSTH"), "tsx/TSTH");
  assert.equal(slugOf("stockanalysis:tsxv/TST.H"), "tsxv/TST.H");
  for (const s of ["stockanalysis:tsx/", "stockanalysis:/TSTH", "stockanalysis:TSX/TSTH", "stockanalysis:tsx/tsth", "stockanalysis:tsx/../x", "stockanalysis:tsx/TSTH/x",
    "stockanalysis:tsx/TSTH?x", "stockanalysis:tsx/ABCDEFGHIJKLM"]) assert.equal(slugOf(s), null, s);
  assert.equal(indexUrl("tsx/TSTH"), HOME_INDEX);
  const entries = parseIndex(homeIndex, "tsx/TSTH");
  assert.deepEqual(entries.map((e) => e.url.replace(HOME_INDEX, "")), parseIndex(INDEX_HTML, "tst").map((e) => e.url.replace(INDEX, "")));
  assert.deepEqual([entries[0].url, entries[0].label, entries[0].date], [HOME_PAGE, "Earnings Call: Q3 2026", "2026-11-10"]);
  assert.deepEqual(parseIndex(INDEX_HTML, "tsx/TSTH"), [], "no /stocks/ link");
  assert.deepEqual(parseIndex(homeIndex, "tst"), [], "no /quote/ link for a plain slug");
  assert.deepEqual(titleTickers({ ticker: "TST", transcript_source: "stockanalysis:tsx/TSTH" }), ["TST", "TSX:TSTH"]);
  assert.deepEqual(titleTickers({ ticker: null, transcript_source: "stockanalysis:tsx/TSTH" }), ["TSX:TSTH"]);
  assert.deepEqual(titleTickers({ ticker: "TST", transcript_source: "stockanalysis:tst" }), ["TST"]);
  assert.deepEqual(titleTickers({ ticker: null, transcript_source: null }), []);
  const head = { label: "Earnings Call: Q3 2026", date: "2026-11-10" };
  assert.equal(parseTranscriptPage(homePage, { ticker: ["TST", "TSX:TSTH"], ...head }).status, "ok");
  assert.equal(parseTranscriptPage(homePage, { ticker: ["TST"], ...head }).reason, "header_mismatch");
  assert.equal(parseTranscriptPage(homePage, { ticker: "TSX:TST", ...head }).reason, "header_mismatch");
});

test("B: the admin route takes the source and has the watch probed again; the poll then stores the home listing's transcript", async () => {
  const env = newEnv({ transcript_status: "not_found", transcript_checked_at: iso(NOW - DAY), display_name: "Testco Corp." });
  const id = released(env);
  const f = stub({ [HOME_INDEX]: homeIndex, [HOME_PAGE]: homePage });
  await tick(env, f);
  assert.deepEqual(f.urls, [], "a source marked not_found is never polled");
  const row = { pipeline: "coverage", subject: "TST", display_name: "Testco Corp.", ticker: "TST", cik: "0000000001", source_keys: ["tst"] };
  const upsert = (transcript_source) => request(worker, env, "POST", "/v1/admin/earnings", { role: "admin", body: { action: "watch_upsert", rows: [{ ...row, transcript_source }] } });
  for (const bad of ["stockanalysis:tsx/tsth", "stockanalysis:tsx/", "stockanalysis:tsx/TSTH/x"]) assert.equal((await upsert(bad)).status, 400, bad);
  assert.equal((await upsert("stockanalysis:tsx/TSTH")).body.upserted, 1);
  const w = () => q(env, "SELECT ticker, transcript_source, transcript_status FROM earnings_watch")[0];
  assert.deepEqual(w(), { ticker: "TST", transcript_source: "stockanalysis:tsx/TSTH", transcript_status: "unchecked" });
  await tick(env, f, NOW + 5 * MIN);
  assert.deepEqual(f.urls, [HOME_INDEX, HOME_PAGE]);
  await assertFull(env, id, HOME_PAGE, NOW + 6 * MIN);
  await tick(env, f, NOW + 10 * MIN);                        // nothing to poll: the probe
  assert.equal(f.urls.length, 3);
  assert.equal(f.urls[2], HOME_INDEX);
  assert.equal(w().transcript_status, "ok");
});

test("B: a pasted link of the home listing is stored for that watch only", async () => {
  const env = newEnv({ transcript_source: "stockanalysis:tsx/TSTH" });
  const id = released(env, { state: "transcript_missing", poll_next_at: null });
  assert.equal(await pasted(env, id, HOME_PAGE, homePage), "stored");
  await assertFull(env, id, HOME_PAGE, NOW + 2 * MIN);
  const e2 = newEnv({ transcript_source: "stockanalysis:tsx/TSTH" });
  assert.equal(await pasted(e2, released(e2, { state: "transcript_missing", poll_next_at: null }), HOME_PAGE, homePage.replace("(TSX:TSTH)", "(TSX:TSTJ)")), "header_mismatch");
  const e3 = newEnv();
  assert.equal(await pasted(e3, released(e3, { state: "transcript_missing", poll_next_at: null }), HOME_PAGE, homePage), "header_mismatch", "a plain slug, as before");
});

// --- C: an event keyed by its filing date -------------------------------------------------------------
test("C: pastedCallOk: an Earnings Call page dated 14 days before to 10 days after the release, date-keyed events only", () => {
  const ev = { period_key: "R2026-11-10", release_at: REL };
  const at = (date, over = {}, label = "Earnings Call: Q3 2026") => pastedCallOk({ label, date }, { ...ev, ...over });
  for (const d of ["2026-10-27", "2026-11-05", "2026-11-10", "2026-11-20"]) assert.equal(at(d), true, d);
  for (const d of ["2026-10-26", "2026-11-21", null]) assert.equal(at(d), false, String(d));
  assert.equal(at("2026-11-05", {}, "Synthetic Widget Conference"), false);
  assert.equal(at("2026-11-05", { period_key: "FY2026Q3" }), false);
  assert.equal(at("2026-11-05", { period_key: "N2026-11-10" }), true);
  assert.equal(at("2026-11-05", { release_at: null }), false);
});

test("C: the owner's link to a call held before the filing is stored for a date-keyed event; automatic matching is unchanged", async () => {
  // The 10-Q filed 6 days after the call of Nov 10.
  const filed = "2026-11-16T21:05:00.000Z", now = Date.parse(filed) + 61 * MIN;
  const make = (over = {}) => {
    const env = newEnv();
    env.DB.db.prepare("UPDATE earnings_hosts SET robots_at = ?").run(iso(now - HOUR));
    return [env, released(env, { period_key: "R2026-11-16", period_label: null, release_at: filed, call_at: "2026-11-16T21:35:00.000Z", poll_next_at: iso(now), ...over })];
  };
  const [env, id] = make();
  await tick(env, stub({ [INDEX]: INDEX_HTML, [PAGE]: PAGE_HTML }), now);
  assert.equal(event(env, id).poll_last_status, "no_entry", "the poll still takes no earlier call");
  assert.equal(await pasted(env, id, PAGE, PAGE_HTML, { now: now + MIN }), "stored");
  await assertFull(env, id, PAGE, now + 3 * MIN);
  const away = { state: "transcript_missing", poll_next_at: null };
  for (const [why, over, html, who, value] of [
    ["not the owner's paste", away, PAGE_HTML, ADMIN, "rejected_period"],
    ["another kind of event", away, PAGE_HTML.replace("Earnings Call: Q3 2026", "Synthetic Widget Conference"), OWNER, "rejected_period"],
    ["a call of the quarter before", away, PAGE_HTML.replace("Nov 10, 2026", "Aug 11, 2026"), OWNER, "rejected_period"],
    ["an event keyed by its fiscal period", { ...away, period_key: "FY2025Q1" }, PAGE_HTML, OWNER, "rejected_period"],
  ]) {
    const [e, i] = make(over);
    assert.equal(await pasted(e, i, PAGE, html, { who, now }), value, why);
  }
});

test("a very long title is read in a moment", () => {
  const w = { display_name: "Testco PBC", ticker: "TST", aliases: [] };
  for (const run of ["-", ",", " ", "("]) {
    const t0 = performance.now();
    assert.equal(anyEntityOk("Widgets were sold.", w, { title: `x${run.repeat(100_000)}a` }), 0);
    assert.ok(performance.now() - t0 < 2000, `a run of "${run}"`);
  }
  assert.equal(anyEntityOk("Widgets were sold.", w, { title: `Testco Q3 2026 call ${"-".repeat(100_000)}` }), 1);
});
