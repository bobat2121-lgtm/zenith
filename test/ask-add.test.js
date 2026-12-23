// "Add it" (ask.js addArticle): an article the analyst adds by hand.
//   AD-1  a Coverage add is an ordinary pending row with its text, and a claim hands it to the grader like any other
//   AD-2  an Auxiliary add: the company's name, its place in the list, and what a page that cannot be read leaves
//   AD-3  intake is untouched: the cursors, the next collected row stored once, the intake count, the later real copy graded too
//   AD-4  no page reader ever picks an added row, so no unchecked fetch is made for a typed link
//   AD-5  one article once: a double tap, the same address again, another form of it, the other list
//   AD-6  refusals: no link, already in Zenith, no headline, an unknown company; nothing is stored
//   AD-7  why and the analyst's own grade stay out of what the grader is given, the page's text included
//   AD-8  an answer's link goes through safeFetch only, and an added row's date is the page's own or none
//   AD-9  added under another company but about a covered one: it can be added again under that company, and only there
//   AD-10 a sign-in, consent or front page in the article's place is never stored as it: the link and the headline are kept
//   AD-11 the headline in the form is the one stored
//   AD-13 two records at one government address are two articles
//   AD-12 an added article whose grading failed goes back in the queue when it is added again
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, ago, NOW, HOUR, DAY } from "./helpers/ask.js";
import { request, TOKENS } from "./helpers/worker-env.js";

const { default: worker, feedHandlers } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { intakeCheck } = await import("../worker/src/intake-trace.js");
const { enrich, refreshSecExcerpts } = await import("../worker/src/excerpt.js");
const { enrichAuxText } = await import("../worker/src/aux-text.js");
const { cleanUrl, isWall, alike, settleAsk } = await import("../worker/src/ask.js");

// Two of the covered companies the Worker itself knows; every story here is made up.
const TICKERS = ["RCAT", "ONDS"];
const URL1 = "https://paper.example.com/widgets/made-up-order";
const TITLE = "A made-up agency orders 400 synthetic widgets";
const BODY = `<p>${"The made-up agency said it ordered four hundred synthetic widgets for delivery next year. ".repeat(8)}</p>`;
const HTML = page({ og: TITLE, published: "2026-03-18T09:30:00Z", body: BODY });
const net = () => web({ [URL1]: HTML });
const add = (w, body, o = {}) => send(w.env, { kind: "miss", ...body }, { net: net(), tickers: TICKERS, ...o });
const find = (w, input, o = {}) => send(w.env, { kind: "find", input }, { net: net(), tickers: TICKERS, ...o });
const addedRows = (w) => ({ coverage: w.rows("SELECT * FROM items WHERE source_key = 'ask_added'"), aux: w.rows("SELECT * FROM aux_items WHERE source_key = 'ask_added'") });

test("AD-1: a Coverage add is a pending row with its text, and the grader's claim hands it out", async () => {
  const w = world(TOKENS);
  const f = await find(w, URL1);
  assert.equal(f.outcome, "not_collected");
  const a = await add(w, { request_id: f.request.id, ticker: "RCAT", why: "It names the company", want_score: "80" });
  assert.deepEqual([a.status, a.request.id, a.request.kind, a.request.state, a.outcome], [200, f.request.id, "miss", "queued", "added"]);
  const [row] = addedRows(w).coverage;
  assert.equal(addedRows(w).coverage.length, 1);
  assert.deepEqual([row.nm_rowid, row.ticker, row.affects, row.role, row.url, row.title, row.state, row.attempts, row.published, row.excerpt_status],
    [-f.request.id, "RCAT", "RCAT", "media", URL1, TITLE, "pending", 0, "2026-03-18T09:30:00.000Z", "ok"]);
  assert.match(row.excerpt, /four hundred synthetic widgets/);
  assert.equal(row.excerpt_at, ago(0));
  assert.deepEqual([row.story_key, row.story_of, row.skip_reason], [null, null, null]);
  assert.deepEqual(w.rows("SELECT event FROM ask_events ORDER BY id").map((e) => e.event), ["asked", "added"]);

  const claim = await request(worker, w.env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 5, run_id: "syn-run" } });
  const item = claim.body.items.find((i) => i.item_id === row.id);
  assert.ok(item, JSON.stringify(claim.body));
  assert.equal(item.title, TITLE);
  const g = await request(worker, w.env, "POST", "/v1/grades", { role: "grader", body: { claim_id: claim.body.claim_id, run_id: "syn-run",
    grades: [{ item_id: row.id, score: 81, why: "Synthetic", read_source: true, confidence: 0.8, flags: ["reason:material"] }] } });
  assert.equal(g.body.accepted, 1, JSON.stringify(g.body));
  // The next auxiliary ingest closes the request.
  await ingestAux(w.env);
  assert.deepEqual(w.rows("SELECT state, outcome FROM ask_requests")[0], { state: "done", outcome: "added" });
  const again = await find(w, URL1, { now: NOW + HOUR });
  assert.deepEqual([again.outcome, again.item.item_id, again.item.score], ["graded", row.id, 81]);
});

test("AD-2: an Auxiliary add, its place in the list, and a page that cannot be read", async () => {
  const w = world();
  const ids = [1, 2, 3].map((n) => { const id = w.aux(`https://wire.example.com/${n}`, `Synthetic auxiliary story number ${n}`, { seen: new Date(Date.now() - n * HOUR).toISOString() }); w.grade("aux", id, 75); return id; });
  const top = Math.max(...w.rows("SELECT nm_rowid FROM aux_items").map((r) => r.nm_rowid));
  const f = await find(w, "Synent opens a made-up wharf https://locked.example.net/wharf");
  const a = await add(w, { request_id: f.request.id, ticker: "other", entity: "Example Robotics, Inc." });
  assert.equal(a.status, 200, a.error);
  const [row] = addedRows(w).aux;
  assert.deepEqual([row.entity_key, row.entity_name, row.status, row.title, row.url, row.excerpt, row.excerpt_status, row.order_rowid, row.nm_rowid, row.published],
    ["example_robotics", "Example Robotics, Inc.", "unknown", "Synent opens a made-up wharf", "https://locked.example.net/wharf", null, "skipped_ask", top, -f.request.id, null]);
  // Graded, it stands at the top of the list, not below every collected story; a newer collected one goes above it.
  w.env.DB.db.prepare("UPDATE aux_items SET nm_first_seen = ?").run(new Date().toISOString());
  w.grade("aux", row.id, 90);
  const next = w.aux("https://wire.example.com/4", "Synthetic auxiliary story number 4", { seen: new Date().toISOString() }); w.grade("aux", next, 75);
  const list = (await (await feedHandlers(w.env).aux("order=newest&min_score=70&days=30")).json()).items.map((i) => i.item_id);
  assert.deepEqual(list, [next, row.id, ids[2], ids[1], ids[0]]);

  // No company typed: the publisher is the name.
  const w2 = world();
  assert.equal((await add(w2, { input: URL1 })).status, 200, "one call finds and adds");
  assert.deepEqual([addedRows(w2).aux[0].entity_key, addedRows(w2).aux[0].entity_name], ["paperexamplecom", "paper.example.com"]);
  assert.deepEqual([addedRows(w2).aux[0].title, addedRows(w2).aux[0].order_rowid], [TITLE, 0]);
});

test("AD-3: the cursors do not move, the next collected row is stored once, the intake count is exact, and the real copy is graded too", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const w = world({ ASK: "on" });
    w.env.NEWS.exec("ALTER TABLE items ADD COLUMN body TEXT");
    const first = w.news("https://redcat.example.com/one", "RCAT synthetic widget order one", { key: "redcat" });
    w.env.NEWS.db.prepare("UPDATE items SET published = ?").run(ago(6 * HOUR));
    await ingest(w.env); await ingestAux(w.env);
    const cursors = () => w.rows("SELECT key, value FROM meta WHERE key IN ('nm_cursor','aux_nm_cursor') ORDER BY key").map((r) => Number(r.value));
    assert.deepEqual(cursors(), [first, first]);
    const f = await find(w, URL1);
    assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT" })).status, 200);
    assert.deepEqual(cursors(), [first, first]);
    // news-monitor now collects the very article, and another one.
    const real = w.news(URL1, TITLE, { key: "redcat", seen: ago(HOUR) });
    const other = w.news("https://redcat.example.com/two", "RCAT synthetic widget order two", { key: "redcat", seen: ago(HOUR) });
    w.env.NEWS.db.prepare("UPDATE items SET published = ?").run(ago(6 * HOUR));
    await ingest(w.env); await ingestAux(w.env);
    assert.deepEqual(cursors(), [other, other]);
    const stored = w.rows("SELECT nm_rowid, source_key, state, skip_reason, story_of FROM items ORDER BY nm_rowid");
    assert.deepEqual(stored.map((r) => r.nm_rowid), [-f.request.id, first, real, other]);
    assert.deepEqual(stored.find((r) => r.nm_rowid === real), { nm_rowid: real, source_key: "redcat", state: "pending", skip_reason: null, story_of: null });
    const day = ago(0).slice(0, 10);
    const check = await intakeCheck({ db: w.env.DB, news: w.env.NEWS, day, trace: true });
    assert.deepEqual([check.status, check.value, check.detail.stored], ["ok", 0, 3], JSON.stringify(check));
  } finally { mock.timers.reset(); }
});

test("AD-4: neither page reader, nor the filing refresh, ever fetches an added link", async () => {
  const w = world({ CONTACT_EMAIL: "contact@example.com" });
  const sec = "https://www.sec.gov/Archives/edgar/data/1/000000000026000001/made-up.htm";
  for (const [input, ticker] of [["A synthetic locked article one https://locked.example.net/1", "RCAT"], ["A synthetic locked article two https://locked.example.net/2", "other"],
    [`A synthetic filing about widgets ${sec}`, "ONDS"]]) {
    const f = await find(w, input);
    const a = await add(w, { request_id: f.request.id, ticker });
    assert.equal(a.status, 200, a.error);
  }
  const { coverage, aux } = addedRows(w);
  assert.deepEqual([...coverage, ...aux].map((r) => [r.excerpt_status, r.excerpt]), [["skipped_ask", null], ["skipped_ask", null], ["skipped_ask", null]]);
  assert.equal(coverage.find((r) => r.url === sec).role, null, "a filing is not press");
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => { calls.push(String(u)); throw new Error("offline"); };
  const quiet = mock.method(console, "error", () => {});
  try {
    await enrich(w.env);
    await enrichAuxText(w.env);
    const r = await refreshSecExcerpts(w.env, { dry_run: true, retry_failed: true }, TICKERS);
    assert.deepEqual([r.remaining, r.next], [0, []]);
  } finally { globalThis.fetch = real; quiet.mock.restore(); }
  assert.deepEqual(calls, []);
});

test("AD-5: one article once", async () => {
  const w = world();
  const f = await find(w, URL1);
  const a = await add(w, { request_id: f.request.id, ticker: "RCAT" });
  const tap = await add(w, { request_id: f.request.id, ticker: "ONDS" });
  assert.deepEqual([tap.status, tap.item], [200, a.item], "the second tap changes nothing");
  // Asked again, it is found: no second add.
  const g = await find(w, `${URL1}?utm_source=x`, { now: NOW + HOUR });
  assert.deepEqual([g.outcome, g.item.item_id], ["waiting", a.item.item_id]);
  const no = await add(w, { request_id: g.request.id, ticker: "RCAT" });
  assert.deepEqual([no.status, no.error], [409, "Zenith already has this article"]);
  // Two answers given before either was added: the second add points at the first row.
  const w2 = world();
  const one = await find(w2, URL1), two = await find(w2, `${URL1}?utm_source=x`);
  const r1 = await add(w2, { request_id: one.request.id, ticker: "other" }), r2 = await add(w2, { request_id: two.request.id, ticker: "RCAT" }, { net: web({ [`${URL1}?utm_source=x`]: HTML }) });
  assert.deepEqual([r1.item.pipeline, r2.item], ["aux", r1.item]);
  assert.deepEqual([addedRows(w2).coverage.length, addedRows(w2).aux.length], [0, 1]);
  assert.deepEqual(w2.rows("SELECT DISTINCT ticker, entity FROM ask_requests"), [{ ticker: null, entity: "Other company" }], "both requests name the company the row has");
  assert.deepEqual(w2.rows("SELECT kind, state, item_id FROM ask_requests"), [{ kind: "miss", state: "queued", item_id: r1.item.item_id }, { kind: "miss", state: "queued", item_id: r1.item.item_id }]);
  // Both taps at once.
  const w3 = world();
  const h = await find(w3, URL1);
  await Promise.all([add(w3, { request_id: h.request.id, ticker: "RCAT" }), add(w3, { request_id: h.request.id, ticker: "RCAT" })]);
  assert.equal(addedRows(w3).coverage.length, 1);
  assert.equal(w3.rows("SELECT COUNT(*) AS n FROM ask_events WHERE event = 'added'")[0].n, 1);
});

test("AD-6: refusals store nothing", async () => {
  const w = world();
  const headline = await find(w, "A synthetic headline nobody collected");
  const r = await add(w, { request_id: headline.request.id, ticker: "RCAT" });
  assert.deepEqual([r.status, r.error], [409, "paste the article's link to add it"]);
  const bare = await find(w, "https://locked.example.net/none");
  const t = await add(w, { request_id: bare.request.id, ticker: "RCAT" });
  assert.deepEqual([t.status, t.error], [400, "type the headline to add it"]);
  assert.equal(w.rows("SELECT state FROM ask_requests WHERE id = ?", bare.request.id)[0].state, "answered");
  assert.equal((await add(w, { request_id: bare.request.id, ticker: "ZZZZ" })).status, 400);
  assert.equal((await add(w, { request_id: 999, ticker: "RCAT" })).status, 404);
  const id = w.cov("https://news.example.com/has", "Synthetic story Zenith has"); w.grade("coverage", id, 72);
  const has = await add(w, { input: "https://news.example.com/has", ticker: "RCAT" });
  assert.deepEqual([has.status, has.outcome, has.request.kind, has.item.item_id], [200, "graded", "find", id], "one call: the answer is the story it has");
  assert.deepEqual(addedRows(w), { coverage: [], aux: [] });
  // Typing the headline is enough for a page that cannot be read.
  const ok = await add(w, { request_id: bare.request.id, ticker: "RCAT", title: "A synthetic headline typed by hand" });
  assert.deepEqual([ok.status, addedRows(w).coverage[0].title], [200, "A synthetic headline typed by hand"]);
  // A story left out, or a match by headline alone, can still be added.
  const out = w.aux("https://news.example.com/old", "Synthetic story left out", { state: "skipped", reason: "stale_on_arrival" });
  assert.ok(out);
  const left = await find(w, "https://news.example.com/old");
  assert.equal(left.outcome, "filtered");
  assert.equal((await add(w, { request_id: left.request.id, ticker: "RCAT" })).outcome, "added");
});

test("AD-7: the grader is given neither why nor the analyst's grade", async () => {
  const w = world(TOKENS);
  for (const ticker of ["RCAT", "other"]) {
    const url = `${URL1}-${ticker}`;
    const r = await add(w, { input: url, ticker, why: "PRIVATEREASON", want_score: 97 }, { net: web({ [url]: page({ og: `${TITLE} for ${ticker === "other" ? "a harbour" : "an airport"}`, body: BODY }) }) });
    assert.equal(r.status, 200, r.error);
  }
  const cov = await request(worker, w.env, "POST", "/v1/queue/claim", { role: "grader", body: { limit: 5 } });
  const aux = await request(worker, w.env, "POST", "/v1/aux/claim", { role: "grader", body: { limit: 5 } });
  assert.deepEqual([cov.body.items.length, aux.body.items.length], [1, 1], JSON.stringify([cov.body, aux.body]).slice(0, 400));
  for (const i of [...cov.body.items, ...aux.body.items]) assert.match(i.excerpt, /four hundred synthetic widgets/, "the page's text is in the claim");
  assert.doesNotMatch(JSON.stringify([cov.body, aux.body]), /PRIVATEREASON|want_score|"97"|\b97\b/);
  assert.doesNotMatch(JSON.stringify(w.rows("SELECT * FROM audit_log").concat(w.rows("SELECT * FROM ask_events"))), /PRIVATEREASON/);
});

test("AD-8: the page's date, or none", async () => {
  for (const [published, want] of [["2026-03-18T09:30:00Z", "2026-03-18T09:30:00.000Z"], [new Date(NOW + 3 * DAY).toISOString(), null], ["soon", null], ["", null]]) {
    const w = world();
    const n = web({ [URL1]: page({ og: TITLE, published }) });
    const f = await find(w, URL1, { net: n });
    await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: n });
    assert.equal(addedRows(w).coverage[0].published, want, published);
  }
  // A redirect into a private address is never followed, for the answer or the add.
  const w = world();
  const bad = web({ "https://go.example.net/x": { to: "http://169.254.169.254/latest" } });
  const f = await find(w, "A synthetic headline typed by hand https://go.example.net/x", { net: bad });
  await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: bad });
  assert.ok(bad.calls.every((u) => u === "https://go.example.net/x"), bad.calls.join());
  assert.equal(addedRows(w).coverage[0].url, "https://go.example.net/x");
  assert.equal(cleanUrl("HTTP://WWW.Example.com/A/"), "example.com/A");
});

test("AD-9: an article the grader says is about a covered company can be added again under it, once", async () => {
  const w = world();
  const LINK = "https://other.example.com/a/cov", n = web({ [LINK]: HTML });
  const a = await add(w, { input: LINK, ticker: "other", entity: "Synent" }, { net: n });
  w.grade("aux", a.item.item_id, 20, { as: "covered" });
  assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 1, moved: 0 });
  // The page's advice: paste the link again (also another form of it, or its headline with a link) and add it.
  for (const input of [LINK, `${LINK}?utm_source=x#top`]) {
    const f = await find(w, input, { net: n, now: NOW + HOUR });
    assert.deepEqual([f.outcome, f.item.pipeline, f.item.band], ["filtered", "aux", "covered"], input);
  }
  assert.equal(w.rows("SELECT json_extract(detail_json, '$.reason') AS r FROM ask_events WHERE event = 'asked' ORDER BY id DESC LIMIT 1")[0].r, "covered");
  const f = await find(w, LINK, { net: n, now: NOW + 2 * HOUR });
  // Under another company again it would be hidden again, so that is refused.
  const no = await add(w, { request_id: f.request.id, ticker: "other" }, { net: n });
  assert.deepEqual([no.status, no.error], [409, "the grader says this is about a company you cover; choose that company"]);
  const yes = await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: n });
  assert.deepEqual([yes.status, yes.outcome, yes.item.pipeline, yes.item.state], [200, "added", "coverage", "pending"], yes.error);
  const { coverage, aux } = addedRows(w);
  assert.deepEqual([coverage.length, aux.length, coverage[0].nm_rowid, coverage[0].ticker], [1, 1, -f.request.id, "RCAT"]);
  // Now it is found where it is shown, and is not added a third time.
  const g = await find(w, LINK, { net: n, now: NOW + 3 * HOUR });
  assert.deepEqual([g.outcome, g.item.pipeline, g.item.item_id], ["waiting", "coverage", coverage[0].id]);
  assert.equal((await add(w, { request_id: g.request.id, ticker: "ONDS" }, { net: n })).status, 409);
  w.grade("coverage", coverage[0].id, 84);
  assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 1, stuck: 0, moved: 0 });
  assert.equal((await find(w, LINK, { net: n, now: NOW + 4 * HOUR })).item.score, 84);
});

test("AD-10: a sign-in page that answers 200 is not stored as the article", async () => {
  const LINK = "https://news.example.com/story", HEAD = "Synthetic maker wins a large made-up order";
  const signIn = page({ title: "Sign in to your account to continue", body: `<p>${"Enter your made-up email address to sign in and continue. ".repeat(10)}</p>` });
  const plain = page({ title: "Example Account Services Portal", body: `<p>${"Enter your made-up email address to go on reading. ".repeat(10)}</p>` });
  for (const [name, to, html] of [
    ["another host", "https://id.example.com/login?return=https%3A%2F%2Fnews.example.com%2Fstory", signIn],
    ["the same host", "https://news.example.com/authwall?sessionRedirect=https%3A%2F%2Fnews.example.com%2Fstory", plain],
    ["told by its way back alone", "https://id.example.com/x?return_to=%2Fstory", plain],
    ["told by its title alone", "https://id.example.com/x", signIn],
    ["the front page", "https://news.example.com/", plain],
    ["no sign but the wrong headline", "https://id.example.com/x", plain],
  ]) {
    const w = world(), n = web({ [LINK]: { to }, [to]: html });
    const f = await find(w, `${HEAD} ${LINK}`, { net: n });
    assert.equal(f.outcome, "not_collected", name);
    const a = await add(w, { request_id: f.request.id, ticker: "RCAT", title: HEAD }, { net: n });
    assert.equal(a.status, 200, a.error);
    const [row] = addedRows(w).coverage;
    assert.deepEqual([row.url, row.title, row.excerpt, row.excerpt_status, row.published], [LINK, HEAD, null, "skipped_ask", null], name);
  }
  // At the link's own address, and with no headline pasted: the sign-in title is not offered as the headline.
  const w = world(), n = web({ [LINK]: signIn });
  const f = await find(w, LINK, { net: n });
  assert.deepEqual(w.rows("SELECT title FROM ask_requests"), [{ title: null }]);
  assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: n })).error, "type the headline to add it");
  assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT", title: HEAD }, { net: n })).status, 200);
  assert.deepEqual([addedRows(w).coverage[0].title, addedRows(w).coverage[0].excerpt], [HEAD, null]);
});

test("AD-10: a link sent on to another page of the same site is the article only when that page carries the headline or names the link", async () => {
  const LINK = "https://news.example.com/a/story-1", HEAD = "Synthetic maker wins a large made-up order";
  const section = page({ title: "Latest made-up news from the wire", body: BODY });
  for (const [name, to, html, read] of [
    ["a section page", "https://news.example.com/latest", section, false],
    ["the story's new address", "https://news.example.com/2026/story-1-maker-wins", page({ title: `${HEAD} - Example Wire`, body: BODY }), true],
    ["a page that names the link", "https://news.example.com/amp/9", page({ title: "Reader view number nine", canonical: LINK, body: BODY }), true],
    ["the plain site's page at the same path", "https://www.news.example.com/a/story-1/", section, true],
  ]) {
    const w = world(), n = web({ [LINK]: { to }, [to]: html });
    const f = await find(w, `${HEAD} ${LINK}`, { net: n });
    assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT", title: HEAD }, { net: n })).status, 200, name);
    const [row] = addedRows(w).coverage;
    assert.deepEqual([row.url, row.title, row.excerpt_status], [read ? to : LINK, HEAD, read ? "ok" : "skipped_ask"], name);
  }
});

test("AD-10: with no headline pasted, an undated page on another site is not offered as the headline", async () => {
  const SHORT = "https://s.example.net/ab", to = "https://id.example.com/x";
  const w = world(), n = web({ [SHORT]: { to }, [to]: page({ title: "Example Account Services Portal", body: BODY }) });
  const f = await find(w, SHORT, { net: n });
  assert.deepEqual(w.rows("SELECT title FROM ask_requests"), [{ title: null }]);
  assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: n })).error, "type the headline to add it");
  assert.deepEqual(addedRows(w), { coverage: [], aux: [] });
});

test("AD-13: two records at one government address are two articles", async () => {
  const at = "https://records.example.gov/matter-5";
  const w = world(), n = web({ [at]: 404 });
  const one = await add(w, { input: `${at}#vote-1`, ticker: "RCAT", title: "A made-up council matter, vote one" }, { net: n });
  assert.equal(one.status, 200, one.error);
  const f = await find(w, `${at}#vote-2`, { net: n, now: NOW + HOUR });
  assert.equal(f.outcome, "not_collected");
  const two = await add(w, { request_id: f.request.id, ticker: "RCAT", title: "A made-up council matter, vote two" }, { net: n });
  assert.notEqual(two.item.item_id, one.item.item_id);
  assert.equal((await find(w, `${at}#vote-1`, { net: n, now: NOW + 2 * HOUR })).item.item_id, one.item.item_id);
  assert.equal(addedRows(w).coverage.length, 2);
  // Anywhere else the fragment is a place on the page.
  const v = world();
  const a = await add(v, { input: `${URL1}#comments`, ticker: "RCAT", title: TITLE });
  assert.equal((await find(v, `${URL1}#top`, { now: NOW + HOUR })).item.item_id, a.item.item_id);
});

test("AD-10: a short link's article is still read, and stored at its own address", async () => {
  const SHORT = "https://s.example.net/ab", story = web({ [SHORT]: { to: URL1 }, [URL1]: HTML });
  for (const input of [SHORT, `Made-up agency orders 400 synthetic widgets ${SHORT}`]) {
    const w = world();
    const f = await find(w, input, { net: story });
    assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: story })).status, 200);
    const [row] = addedRows(w).coverage;
    assert.deepEqual([row.url, row.title, row.excerpt_status], [URL1, TITLE, "ok"], input);
  }
  // A page on another site that names the link as its own address is the article whatever its title.
  const other = "https://amp-cache.example.org/v/story";
  const w = world(), n = web({ [URL1]: { to: other }, [other]: page({ title: "Reader view number nine", canonical: URL1, body: BODY }) });
  const f = await find(w, `Synent names a made-up harbour chief ${URL1}`, { net: n });
  await add(w, { request_id: f.request.id, ticker: "RCAT" }, { net: n });
  assert.equal(addedRows(w).coverage[0].excerpt_status, "ok");

  const link = "https://news.example.com/a/story-1";
  for (const [landed, title, wall] of [
    [link, "Example news story", false], ["https://news.example.com/a/story-1-long-title", "Example news story", false], ["https://daily.example.com/login-rules-change", "New login rules", false],
    ["https://daily.example.com/b?ref=/a/story-1", "Example", false], ["https://news.example.com/login.aspx", "Example", true], ["https://accounts.example.com/v3/x", "Example", true],
    ["https://news.example.com/b?next=/a/story-1", "Example", true], [link, "Sign Up | Example", true], [link, "Example Login, Sign in | Example", true], [link, "Before you continue to Example", true],
    [link, "Testco login breach exposes a made-up list", false], [link, "Example News - Sign in", true], ["not an address", "Example", false]]) assert.equal(isWall(link, landed, title), wall, `${landed} ${title}`);
  assert.deepEqual([["Testco wins a made-up port contract", "Testco wins port contract - Example Wire"], ["Testco wins a made-up port contract", "Sign in to continue"], ["", "x"], ["Testco", "Testco"]]
    .map(([a, b]) => alike(a, b)), [true, false, false, false]);
});

test("AD-11: the headline in the form is the one stored", async () => {
  const w = world(), n = web({ [URL1]: page({ title: "Home | Example News Network Site", published: "2026-03-18T09:30:00Z", body: BODY }) });
  const f = await find(w, URL1, { net: n });
  assert.equal((await add(w, { request_id: f.request.id, ticker: "RCAT", title: "The real headline the analyst typed in" }, { net: n })).status, 200);
  const [row] = addedRows(w).coverage;
  assert.deepEqual([row.title, row.url, row.excerpt_status], ["The real headline the analyst typed in", URL1, "ok"], "the page's own text is kept");
  assert.equal(w.rows("SELECT title FROM ask_requests")[0].title, row.title);
});

test("AD-12: added again after its grading failed, it goes back in the queue", async () => {
  for (const [ticker, T, path] of [["RCAT", "items", "/v1/queue/claim"], ["other", "aux_items", "/v1/aux/claim"]]) {
    for (const reason of ["grading_failed", "muted_source"]) {
      const w = world(TOKENS);
      const a = await add(w, { input: URL1, ticker });
      w.env.DB.db.prepare(`UPDATE ${T} SET state = 'skipped', skip_reason = ?, attempts = 4`).run(reason);
      assert.equal((await settleAsk(w.env, NOW)).stuck, 1);
      const f = await find(w, URL1, { now: NOW + HOUR });
      assert.deepEqual([f.outcome, f.item.item_id], ["filtered", a.item.item_id]);
      const b = await add(w, { request_id: f.request.id, ticker });
      assert.deepEqual([b.outcome, b.item.item_id, b.item.state], ["added", a.item.item_id, "pending"]);
      assert.deepEqual(w.rows(`SELECT state, skip_reason, attempts, claim_id FROM ${T} WHERE source_key = 'ask_added'`), [{ state: "pending", skip_reason: null, attempts: 0, claim_id: null }]);
      assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 0, moved: 0 }, "open again, not stuck at once");
      const claim = await request(worker, w.env, "POST", path, { role: "grader", body: { limit: 5 } });
      assert.deepEqual(claim.body.items.map((i) => i.item_id), [a.item.item_id]);
    }
  }
  // Added again under another company than the row has: refused in words, and nothing moves.
  for (const [first, then, say] of [["other", "RCAT", /another company; choose "Another company"/], ["RCAT", "ONDS", /under RCAT; choose that company/], ["RCAT", "other", /under RCAT/]]) {
    const w = world();
    await add(w, { input: URL1, ticker: first, entity: first === "other" ? "Synent" : "" });
    const T = first === "other" ? "aux_items" : "items";
    w.env.DB.db.prepare(`UPDATE ${T} SET state = 'skipped', skip_reason = 'grading_failed'`).run();
    const f = await find(w, URL1, { now: NOW + HOUR });
    const b = await add(w, { request_id: f.request.id, ticker: then });
    assert.equal(b.status, 409);
    assert.match(b.error, say);
    assert.deepEqual(w.rows("SELECT kind, ticker, entity FROM ask_requests WHERE id = ?", f.request.id), [{ kind: "find", ticker: null, entity: null }]);
    assert.deepEqual(w.rows(`SELECT state FROM ${T}`), [{ state: "skipped" }]);
    // Under its own company it goes back, and the request names the company the row has.
    assert.equal((await add(w, { request_id: f.request.id, ticker: first })).item.state, "pending");
    if (first === "other") assert.equal(w.rows("SELECT entity FROM ask_requests WHERE id = ?", f.request.id)[0].entity, "Synent");
  }
  // A row that is being graded, or is graded, is never put back by an add.
  const w = world();
  const n = web({ [URL1]: HTML, [`${URL1}?utm_source=x`]: HTML });
  const one = await find(w, URL1, { net: n }), two = await find(w, `${URL1}?utm_source=x`, { net: n });
  const r = await add(w, { request_id: one.request.id, ticker: "RCAT" }, { net: n });
  w.grade("coverage", r.item.item_id, 70);
  assert.equal((await add(w, { request_id: two.request.id, ticker: "RCAT" }, { net: n })).item.state, "graded");
});
