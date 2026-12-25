// "Did you find this?" (ask.js lookUp): made-up links and rows.
//   AL-1  twenty links: five with tracking codes, five copies on other sites, three behind a paywall (401, 402, 403), and
//         seven more (graded in each tab, waiting, left out, collected but not kept, not collected, a shortened link)
//   AL-2  the best row wins, and a copy answers with its original
//   AL-3  a headline alone: publisher endings, what is too short, how far back, and no chance match on a shared start
//   AL-4  the pasted text: the link inside it, refused addresses, limits
//   AL-5  reads: news-monitor-db by its url index and SELECT only, Zenith's tables never by address; a failed read is no answer
//   AL-7  a link that differs from the stored one by its fragment is the same address, one with more in its query nearly the
//         same; a record source's fragment is the record
//   AL-8  collected and kept by neither list: waiting until both ingests have passed it, then left out, with Add
//   AL-9  the number carries the copy's id on every route of the Worker
//   AL-6  requests: one row and one sealed event a paste, a double tap is one, the number, nothing pasted in the event or audit
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, ago, NOW, DAY, HOUR } from "./helpers/ask.js";

const A = await import("../worker/src/ask.js");
const { default: worker } = await import("../worker/src/index.js");

const addable = ({ current: c }) => A.canAdd(c.request, c.asked);

test("AL-1: twenty links, twenty right answers", async () => {
  const w = world();
  // Stored stories. c*: Coverage, x*: Auxiliary.
  const c1 = w.cov("https://www.news.example.com/widgets/fleet-deal", "Testco signs a synthetic fleet deal for 400 widgets"); w.grade("coverage", c1, 82);
  const c2 = w.cov("https://news.example.com/story?id=7002", "Testco opens its second made-up widget plant"); w.grade("coverage", c2, 64);
  const x1 = w.aux("https://wire.example.com/synent-order", "Synent wins a synthetic harbour order - Example Wire"); w.grade("aux", x1, 71);
  const c3 = w.cov("http://trade.example.com/a/waiting-story/", "Testco names a synthetic head of widget sales");
  const x2 = w.aux("https://trade.example.com/a/old-preview", "A preview of the made-up widget trade show", { state: "skipped", reason: "stale_on_arrival" });
  const c4 = w.cov("https://paper.example.com/markets/testco-loan", "Testco agrees a synthetic loan with three banks"); w.grade("coverage", c4, 77);
  const x3 = w.aux("https://daily.example.com/synent-recall", "Synent recalls a batch of synthetic couplings"); w.grade("aux", x3, 88);
  w.cursors(1000);
  const kept = w.news("https://news.example.com/town-fair", "A made-up town fair has nothing to do with widgets");
  const soon = w.news("https://news.example.com/just-in", "A made-up story collected a minute ago");
  w.cursors(soon - 1);
  assert.ok(kept < soon);

  const net = web({
    // Copies of stored stories on other sites: each page says its own headline.
    "https://portal.example.net/n/1": page({ og: "Testco signs a synthetic fleet deal for 400 widgets" }),
    "https://portal.example.net/n/2": page({ title: "Synent wins a synthetic harbour order | Portal News" }),
    "https://mirror.example.org/x?p=9": page({ title: "mirror", canonical: "https://news.example.com/story?id=7002" }),
    "https://reader.example.org/r/4": page({ og: "Testco names a synthetic head of widget sales" }),
    "https://reader.example.org/r/5": page({ og: "Synent recalls a batch of synthetic couplings – The Daily Example" }),
    // Paywalls: the page is refused; its address or the pasted headline matches.
    "https://go.example.net/p1": { to: "https://paper.example.com/markets/testco-loan?utm_source=app" },
    "https://paper.example.com/markets/testco-loan?utm_source=app": 401,
    "https://locked.example.net/loan": 402,
    "https://locked.example.net/unknown": 403,
    "https://nowhere.example.net/new-plant": page({ og: "Example Robotics opens a made-up plant in the north" }),
    "https://s.example.net/ab": { to: "https://daily.example.com/synent-recall" },
    "https://daily.example.com/synent-recall": page({ og: "Synent recalls a batch of synthetic couplings" }),
  });
  const graded = (id, pipeline = "coverage") => ["graded", pipeline, id];
  const LINKS = [
    // Tracking codes.
    ["https://news.example.com/widgets/fleet-deal?utm_source=mail&utm_medium=x", graded(c1)],
    ["http://www.news.example.com/widgets/fleet-deal/?fbclid=abc#:~:text=400%20widgets", graded(c1)],
    ["https://news.example.com/story?utm_campaign=z&id=7002&gclid=1", graded(c2)],
    ["https://www.wire.example.com/synent-order?msclkid=9&_hsenc=q", graded(x1, "aux")],
    ["https://trade.example.com/a/waiting-story?mc_cid=1&igshid=2", ["waiting", "coverage", c3]],
    // Copies on other sites.
    ["https://portal.example.net/n/1", graded(c1)],
    ["https://portal.example.net/n/2", graded(x1, "aux")],
    ["https://mirror.example.org/x?p=9", graded(c2)],
    ["https://reader.example.org/r/4", ["waiting", "coverage", c3]],
    ["https://reader.example.org/r/5", graded(x3, "aux")],
    // Paywalls.
    ["https://go.example.net/p1", graded(c4)],
    ["Testco agrees a synthetic loan with three banks https://locked.example.net/loan", graded(c4)],
    ["https://locked.example.net/unknown", ["not_collected", undefined, undefined]],
    // The rest.
    ["https://paper.example.com/markets/testco-loan", graded(c4)],
    ["https://daily.example.com/synent-recall", graded(x3, "aux")],
    ["https://news.example.com/just-in", ["waiting", undefined, undefined]],
    ["https://trade.example.com/a/old-preview", ["filtered", "aux", x2]],
    ["https://news.example.com/town-fair", ["filtered", undefined, undefined]],
    ["https://nowhere.example.net/new-plant", ["not_collected", undefined, undefined]],
    ["https://s.example.net/ab", graded(x3, "aux")],
  ];
  assert.equal(LINKS.length, 20);
  const got = [];
  for (const [input] of LINKS) { const r = await send(w.env, { kind: "find", input }, { net }); got.push([input, [r.outcome, r.item?.pipeline, r.item?.item_id]]); }
  assert.deepEqual(got, LINKS);
  // Only links that matched nothing were opened.
  for (const u of ["https://news.example.com/widgets/fleet-deal", "https://trade.example.com/a/old-preview", "https://news.example.com/town-fair", "https://locked.example.net/loan"]) {
    assert.ok(!net.calls.some((c) => c.startsWith(u)), u);
  }
});

test("AL-1: a paywalled short link is answered by the address it leads to, for 401, 402 and 403", async () => {
  for (const status of [401, 402, 403]) {
    const w = world();
    const id = w.cov("https://paper.example.com/loan", "Testco agrees a synthetic loan with three banks"); w.grade("coverage", id, 77);
    const net = web({ "https://go.example.net/p": { to: "https://www.paper.example.com/loan?utm_source=app" }, "https://www.paper.example.com/loan?utm_source=app": status });
    const r = await send(w.env, { kind: "find", input: "https://go.example.net/p" }, { net });
    assert.deepEqual([r.outcome, r.item.item_id], ["graded", id], String(status));
  }
});

test("AL-2: graded before waiting before left out; a copy answers with its original", async () => {
  const w = world();
  const url = "https://news.example.com/same";
  const skipped = w.cov(url, "Testco repeats a synthetic story", { state: "skipped", reason: "not_named" });
  const nm = w.rows("SELECT nm_rowid FROM items WHERE id = ?", skipped)[0].nm_rowid;
  const auxId = w.aux(url, "Testco repeats a synthetic story", { nm });
  assert.equal((await send(w.env, { kind: "find", input: url })).outcome, "waiting", "the row Auxiliary holds, not the stub");
  w.grade("aux", auxId, 55);
  const r = await send(w.env, { kind: "find", input: `${url}?utm_source=1` });
  assert.deepEqual([r.outcome, r.item.pipeline, r.item.score], ["graded", "aux", 55]);

  // Held as a copy (story_of), and graded as a duplicate (dup_of), one behind the other.
  const first = w.cov("https://a.example.com/1", "Testco original synthetic story"); w.grade("coverage", first, 73);
  const dup = w.cov("https://b.example.com/1", "Testco original synthetic story again"); w.grade("coverage", dup, null, { dup_of: first });
  const held = w.cov("https://c.example.com/1", "Testco original synthetic story once more", { state: "skipped", reason: "story_dup", story_of: dup });
  assert.ok(held);
  const h = await send(w.env, { kind: "find", input: "https://c.example.com/1" });
  assert.deepEqual([h.outcome, h.item.item_id, h.item.url], ["graded", first, "https://a.example.com/1"]);
  // A loop or a missing original stops the walk.
  const l1 = w.aux("https://d.example.com/1", "Synthetic loop story one"), l2 = w.aux("https://d.example.com/2", "Synthetic loop story two");
  w.grade("aux", l1, null, { dup_of: l2 }); w.grade("aux", l2, null, { dup_of: l1 });
  assert.equal((await send(w.env, { kind: "find", input: "https://d.example.com/1" })).outcome, "graded");
});

test("AL-3: a headline alone", async () => {
  const w = world();
  const id = w.cov("https://news.example.com/h", "Testco wins a made-up port contract - Example Wire"); w.grade("coverage", id, 78);
  const old = w.aux("https://news.example.com/old", "Synent built a synthetic tower last month", { seen: ago(31 * DAY) });
  assert.ok(old);
  const ask = (input) => send(w.env, { kind: "find", input });
  for (const t of ["Testco wins a made-up port contract", "  “Testco wins a made-up port contract” ", "TESTCO WINS A MADE-UP PORT CONTRACT | Other Site",
    "Testco wins a made-up port contract - Example Wire"]) {
    const r = await ask(t);
    assert.deepEqual([r.outcome, r.item?.item_id], ["graded", id], t);
  }
  for (const t of ["Testco wins a made-up port contract worth $40", "Testco wins a made-up port", "Synent built a synthetic tower last month"]) {
    assert.equal((await ask(t)).outcome, "not_collected", t);
  }
  for (const t of ["Testco", "port contract", "hello there", "Notice of annual general meeting"]) {
    const r = await ask(t);
    assert.deepEqual([r.status, r.error], [400, "paste the article's link, or its whole headline (three words or more)"], t);
  }
  // A long headline: its LIKE pattern stays inside D1's 50 bytes (the test database refuses a longer one).
  const long = "Testco and the very long named synthetic harbour authority of nowhere agree on widgets for the next decade";
  const lid = w.cov("https://news.example.com/long", long);
  assert.equal((await ask(long)).item.item_id, lid);
  for (const t of [long, "Supercalifragilisticexpialidociousandthensomemorelettersstill was said", "100% of 5 $40 orders"]) assert.ok(Buffer.byteLength(A.headlinePattern(t)) <= 50, t);
});

test("AL-4: the pasted text", async () => {
  assert.deepEqual(A.readPaste("Testco wins a deal\nhttps://example.com/a?x=1."), { link: "https://example.com/a?x=1", headline: "Testco wins a deal" });
  assert.deepEqual(A.readPaste("(https://example.com/a(b))"), { link: "https://example.com/a(b)", headline: "(" });
  assert.deepEqual(A.readPaste("www.example.com/story/1, please"), { link: "https://www.example.com/story/1", headline: "please" });
  assert.deepEqual(A.readPaste("Testco and/or Synent wins"), { link: null, headline: "Testco and/or Synent wins" });
  const w = world();
  const net = web({});
  for (const input of ["https://localhost/x", "https://10.0.0.1/a", "http://169.254.169.254/latest/meta-data", "https://[::1]/", "https://user:pw@example.com/a", "https://example.com:8080/a",
    "https://db.internal/a"]) {
    const r = await send(w.env, { kind: "find", input }, { net });
    assert.deepEqual([r.status, r.error], [400, "that link is not a public web address"], input);
  }
  assert.equal(net.calls.length, 0);
  for (const [body, error] of [[{ kind: "find" }, "paste a link or a headline"], [{ kind: "find", input: "x".repeat(2001) }, "the pasted text is over 2,000 characters"],
    [{ kind: "nope", input: "x" }, "kind must be one of find, miss, grade, list"], [{ kind: "find", input: { a: 1 } }, "the pasted text must be text"],
    [{ kind: "list", input: "x", why: "y".repeat(481) }, "the reason is over 480 characters"], [{ kind: "list", input: "x", want_score: 0 }, "the grade must be a whole number from 1 to 100"],
    [{ kind: "list", input: "x", want_score: "7.5" }, "the grade must be a whole number from 1 to 100"], [{ kind: "list", input: "x", ticker: "NOPE" }, "that company is not on the covered list"],
    [null, "body must be an object"], [{ kind: "find", input: "https://example.com/a", request_id: 3 }, "a new request has no request_id"]]) {
    const r = await send(w.env, body);
    assert.deepEqual([r.status, r.error], [400, error]);
  }
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, 0, "a refused paste stores nothing");
  assert.equal((await send({ ...w.env, ASK: undefined }, { kind: "find", input: "x" })).status, 404);
});

test("AL-5: news-monitor-db is read by its url index, SELECT only; Zenith's item tables never by address; a failed read gives no answer", async () => {
  const w = world();
  const id = w.cov("https://news.example.com/s", "Testco signs a synthetic deal"); w.grade("coverage", id, 60);
  const seen = { news: [], db: [] };
  const spy = (d, log) => ({ db: d.db, prepare: (s) => { log.push(s); return d.prepare(s); }, batch: (s) => d.batch(s) });
  const env = { ...w.env, NEWS: spy(w.env.NEWS, seen.news), DB: spy(w.env.DB, seen.db) };
  await send(env, { kind: "find", input: "https://news.example.com/s" });
  await send(env, { kind: "find", input: "https://news.example.com/other" }, { net: web({ "https://news.example.com/other": page({ og: "Another synthetic story entirely" }) }) });
  assert.ok(seen.news.length >= 8);
  for (const s of seen.news) {
    assert.match(s, /^SELECT\b/);
    const plan = w.env.NEWS.rows(`EXPLAIN QUERY PLAN ${s}`, "a", "b").map((r) => r.detail).join("\n");
    assert.match(plan, /^SEARCH items USING (COVERING )?INDEX idx_items_url \(url>\? AND url<\?\)$/);
  }
  for (const s of seen.db.filter((x) => /\b(aux_)?items\b/.test(x) && /^SELECT/.test(x))) assert.doesNotMatch(s, /WHERE[^]*\b(i\.)?url\b/, s);
  for (const s of seen.db.filter((x) => /FROM (aux_)?items i/.test(x) && /^SELECT/.test(x))) {
    const plan = w.env.DB.rows(`EXPLAIN QUERY PLAN ${s}`, ...Array(new Set(s.match(/\?\d/g)).size).fill(0)).map((r) => r.detail);
    assert.ok(!plan.some((l) => /^SCAN i\b/.test(l)), `${s}\n${plan.join("\n")}`);
  }

  const err = mock.method(console, "error", () => {});
  try {
    for (const broken of [{ ...w.env, NEWS: { prepare: () => { throw new Error("secret words"); } } }, { ...w.env, NEWS: undefined }]) {
      const r = await send(broken, { kind: "find", input: "https://news.example.com/zzz" });
      assert.deepEqual([r.status, r.error], [503, "Zenith could not look this up just now; try again"]);
    }
    assert.doesNotMatch(JSON.stringify(err.mock.calls.map((c) => c.arguments)), /secret words|zzz/);
  } finally { err.mock.restore(); }
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, 2);
});

test("AL-6: one request and one event a paste; a double tap is one; the number; nothing pasted outside ask_requests", async () => {
  const w = world();
  const input = "Secret phrase here https://private.example.net/token-abc";
  const a = await send(w.env, { kind: "find", input });
  const b = await send(w.env, { kind: "find", input }, { now: NOW + 5000 });
  assert.equal(b.request.id, a.request.id);
  const c = await send(w.env, { kind: "find", input }, { now: NOW + HOUR });
  assert.equal(c.request.id, a.request.id + 1);
  assert.deepEqual([a.request.number, c.request.number], ["z-R1", "z-R2"]);
  assert.equal((await send({ ...w.env, COPY_ID: "a99" }, { kind: "list", input: "A made-up question" })).request.number, "R3");
  const rows = w.rows("SELECT kind, input, url, state, outcome, universe_id FROM ask_requests ORDER BY id");
  assert.deepEqual(rows[0], { kind: "find", input, url: "https://private.example.net/token-abc", state: "answered", outcome: "not_collected", universe_id: "u1" });
  assert.deepEqual([rows[2].kind, rows[2].state, rows[2].outcome], ["list", "queued", null]);
  const events = w.rows("SELECT request_id, actor, event, detail_json FROM ask_events ORDER BY id");
  assert.deepEqual(events.map((e) => [e.request_id, e.actor, e.event]), [[1, "app", "asked"], [2, "app", "asked"], [3, "app", "stored"]]);
  const audits = w.rows("SELECT action, target_kind, target_id, after_json FROM audit_log ORDER BY id");
  assert.deepEqual(audits.map((x) => [x.action, x.target_kind, x.target_id]), [["ask", "ask_requests", "1"], ["ask", "ask_requests", "2"], ["ask", "ask_requests", "3"]]);
  assert.doesNotMatch(JSON.stringify([events, audits]), /Secret|private\.example|token|made-up question/);
});

test("AL-7: fragments, and one more key in the query", async () => {
  const w = world();
  const ask = (input, net = web()) => send(w.env, { kind: "find", input }, { net });
  const by = () => JSON.parse(w.rows("SELECT detail_json FROM ask_events ORDER BY id DESC LIMIT 1")[0].detail_json).by;
  const id = w.cov("https://wire.example.com/news/story-one", "Testco signs a synthetic fleet deal"); w.grade("coverage", id, 82);
  const other = page({ title: "An entirely different made-up page title" });
  const U = "https://wire.example.com/news/story-one";
  for (const [tail, how] of [["#comments", "url"], ["?utm_source=x#comments", "url"], ["?page=2", "near"], ["?page=2&output=1#c", "near"]]) {
    const r = await ask(U + tail, web({ [U + tail.replace("#comments", "")]: other, [U + tail]: other }));
    assert.deepEqual([r.outcome, r.item?.item_id, by()], ["graded", id, how], tail);
    // The same address is the answer; a nearly equal one can still be added.
    assert.equal(addable(await A.askPage(w.env, { id: r.request.id })), how === "near", tail);
  }
  // A query key that picks the article, a page with no name of its own, and a fragment that picks the page.
  w.cov("https://wire.example.com/story?id=1", "Testco story number one here"); w.cov("https://wire.example.com/news", "Testco has a made-up news page"); w.cov("https://app.example.com/v-1#/story/1", "Testco story in a made-up app");
  for (const u of ["https://wire.example.com/story?id=2", "https://wire.example.com/story", "https://wire.example.com/news?id=9", "https://app.example.com/v-1#/story/2", "https://app.example.com/v-1"]) {
    assert.equal((await ask(u)).outcome, "not_collected", u);
  }
  assert.equal((await ask("https://wire.example.com/story?id=1&page=2")).outcome, "waiting");
  assert.equal((await ask("https://app.example.com/v-1#/story/1")).outcome, "waiting");
  // A feed's own fragment on a stored address, pasted without it.
  const rss = w.cov("https://wire.example.com/news/story-two#feed", "Testco opens a synthetic depot"); w.grade("coverage", rss, 61);
  assert.equal((await ask("https://wire.example.com/news/story-two")).item.item_id, rss);
  // A record source: the fragment is the record.
  const vote = w.cov("https://records.example.gov/matter-5#vote-1", "A made-up council matter, vote one", { key: "edgar_syn" }); w.grade("coverage", vote, 70);
  assert.equal((await ask("https://records.example.gov/matter-5#vote-1")).item.item_id, vote);
  for (const u of ["https://records.example.gov/matter-5#vote-2", "https://records.example.gov/matter-5"]) assert.equal((await ask(u)).outcome, "not_collected", u);
  // An article added by hand is found under either form too.
  await send(w.env, { kind: "miss", input: "A synthetic headline typed by hand https://locked.example.net/story-9#top", ticker: "TST" });
  for (const tail of ["", "#end", "?page=2"]) assert.equal((await ask(`https://locked.example.net/story-9${tail}`)).outcome, "waiting", tail);
});

test("AL-8: an answer of waiting turns into left out once both ingests have passed the article", async () => {
  const w = world();
  const U = "https://news.example.com/just-in", nm = w.news(U, "A made-up story collected a minute ago");
  w.cursors(nm - 1);
  const f = await send(w.env, { kind: "find", input: U });
  assert.equal(f.outcome, "waiting");
  const open = async () => { const p = await A.askPage(w.env, { id: f.request.id }); return [p.current.request.answer, addable(p), p.recent[0].answer]; };
  assert.deepEqual(await open(), ["waiting", false, "waiting"]);
  const net = web({ [U]: page({ og: "A made-up story collected a minute ago" }) });
  const add = () => send(w.env, { kind: "miss", request_id: f.request.id, ticker: "TST" }, { net });
  assert.equal((await add()).status, 409);
  w.cursors(nm, nm - 1);
  assert.deepEqual(await open(), ["waiting", false, "waiting"], "one ingest is still behind it");
  w.cursors(nm);
  assert.deepEqual(await open(), ["filtered", true, "filtered"]);
  assert.equal((await add()).outcome, "added");
  // Stored after all: its row is the answer, and one left out since can be added.
  for (const [state, want] of [["pending", ["waiting", false, "waiting"]], ["skipped", ["filtered", true, "filtered"]]]) {
    const w2 = world(), n2 = w2.news(U, "A made-up story collected a minute ago");
    const g = await send(w2.env, { kind: "find", input: U });
    w2.cov(U, "A made-up story collected a minute ago", { nm: n2, state, reason: state === "skipped" ? "not_named" : null });
    w2.cursors(n2);
    const p = await A.askPage(w2.env, { id: g.request.id });
    assert.deepEqual([p.current.request.answer, addable(p), p.recent[0].answer], want, state);
  }
});

test("AL-9: through the Worker, GET /v1/ask numbers a copy's requests with its id; its form and pages show R1 and never the id; the main Zenith's start with z everywhere", async () => {
  const { ORIGIN, TOKENS, pfetch, sessionCookie } = await import("./helpers/portal.js");
  for (const [COPY_ID, want, shown] of [["a00", "a00-R1", "R1"], [undefined, "z-R1", "z-R1"], ["", "z-R1", "z-R1"]]) {
    const { env } = world({ ...TOKENS, COPY_ID });
    const cookie = await sessionCookie(env);
    const sent = await pfetch(worker, env, "/p/api/ask", { method: "POST", cookie, origin: ORIGIN, json: { kind: "list", input: "A made-up company" } });
    assert.equal(sent.status, 200, sent.text);
    assert.equal(JSON.parse(sent.text).request.number, shown);
    const pages = [];
    for (const path of ["/p/ask", "/p/ask?r=1"]) pages.push((await pfetch(worker, env, path, { cookie })).text);
    assert.ok(pages[0].includes(`<span class="no">${shown}</span>`));
    assert.match(pages[1], new RegExp(`Saved as ${shown}\\.`));
    if (COPY_ID) for (const text of [sent.text, ...pages]) assert.ok(!text.replace(/(name="send_id" value=")[0-9a-f-]+/g, "$1").includes(COPY_ID), "no page or answer of a copy names it"); // the send id is random and can hold the same three characters
    const list = await (await worker.fetch(new Request("https://zenith.test/v1/ask", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env)).json();
    assert.deepEqual(list.requests.map((r) => r.number), [want]);
  }
});
