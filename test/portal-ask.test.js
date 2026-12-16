// The Ask tab in the portal (portal-ask.js, portal.js, portal-shell.js), through the Worker's own fetch handler.
//   PA-1  ASK off: every page byte for byte the same whatever its off value, the routes unknown, no ask statement
//   PA-2  ASK on: the tabs are Coverage, Auxiliary, Ask, More, and Search leads More; the style is on the Ask page only
//   PA-3  paste, answer, add, grade again: forms that come back to the request's page
//   PA-4  every answer's words: left out with its reason, not collected, a headline alone, a title match, stuck
//   PA-10 a stuck article is recovered by following the page's own words
//   PA-11 an article more than three weeks old: the page says what that does to its grade
//   PA-5  posts: same origin, body size, types, errors with the way back; JSON callers get JSON
//   PA-6  pasted text is escaped everywhere and reaches no log line
//   PA-7  GET /v1/ask: roles, since, numbers and events; 404 while off
//   PA-8  the module reaches no database binding, page or ingest code, and shows no reason code
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { world, web, page as htmlPage, HOUR } from "./helpers/ask.js";
import { TOKENS, ORIGIN, pfetch, sessionCookie, spyDb, stripNonce } from "./helpers/portal.js";

const { default: worker, ALLOW } = await import("../worker/src/index.js");
const SHELL = await import("../worker/src/portal-shell.js");
const { askView, namedIn } = await import("../worker/src/portal-ask.js");

const SRC = new URL("../worker/src/", import.meta.url);
const seen = (h = 5) => new Date(Date.now() - h * HOUR).toISOString();
const recent = (w) => ({ ...w, cov: (u, t, o = {}) => w.cov(u, t, { ticker: "RCAT", seen: seen(), ...o }), aux: (u, t, o = {}) => w.aux(u, t, { seen: seen(), ...o }) });
const make = (extra = {}) => recent(world({ ...TOKENS, ...extra }));
async function withWeb(map, fn) {
  const saved = globalThis.fetch, net = web(map);
  globalThis.fetch = net.fetchImpl;
  try { return await fn(net); } finally { globalThis.fetch = saved; }
}
const get = async (w, path) => pfetch(worker, w.env, path, { cookie: await sessionCookie(w.env) });
const post = async (w, form, o = {}) => pfetch(worker, w.env, "/p/api/ask", { method: "POST", cookie: await sessionCookie(w.env), origin: ORIGIN, form, ...o });
// Sends a form and opens the page it goes back to.
async function go(w, form) {
  const r = await post(w, form);
  assert.equal(r.status, 303, r.text.slice(0, 2000).replace(/[^]*<h1>/, ""));
  const to = r.headers.get("location");
  assert.match(to, /^\/p\/ask\?r=\d+$/);
  const p = await get(w, to);
  assert.equal(p.status, 200);
  return { id: Number(to.split("=")[1]), text: p.text, ans: /<div class="ans" role="status"><b>([^]*?)<\/b><p>([^]*?)<\/p>/.exec(p.text)?.slice(1).map((s) => s.replace(/&#39;/g, "'")) };
}
const nav = (t, cls) => [...new RegExp(`<nav class="${cls}"[^>]*>([^]*?)</nav>`).exec(t)[1].matchAll(/>([^<>]+)<\/a>/g)].map((m) => m[1]);

test("PA-1: off means the portal as before", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const bodies = new Map();
  for (const ASK of [undefined, "", "off", "true"]) {
    const w = make({ ASK });
    const spy = spyDb(w.env.DB);
    const env = { ...w.env, DB: spy };
    const cookie = await sessionCookie(env);
    for (const path of ["/p/coverage", "/p/aux", "/p/search", "/p/today", "/p/pair", "/p/archive"]) {
      const r = await pfetch(worker, env, path, { cookie });
      const text = stripNonce(r.text, r.headers);
      assert.equal(r.status, 200, path);
      assert.ok(!/\/p\/ask|\.ask\b/.test(text), path);
      if (bodies.has(path)) assert.equal(text, bodies.get(path), path); else bodies.set(path, text);
    }
    const unknown = await pfetch(worker, env, "/p/nothing-here", { cookie });
    for (const [path, o] of [["/p/ask", {}], ["/p/ask?r=1", {}], ["/p/ask", { method: "POST", origin: ORIGIN, form: { a: "1" } }],
      ["/p/api/ask", { method: "POST", origin: ORIGIN, form: { kind: "find", input: "https://example.com/a" } }], ["/p/api/ask", {}]]) {
      const r = await pfetch(worker, env, path, { cookie, ...o });
      assert.deepEqual([r.status, stripNonce(r.text, r.headers)], [404, stripNonce(unknown.text, unknown.headers)], path);
    }
    assert.ok(!spy.seen.some((s) => /\bask_/.test(s)), "no ask statement");
  }
  // page() itself: any value but true is the page without it.
  const args = { title: "T", active: "search", body: "", nonce: "n", mode: "session", recs: true, earnings: true, alerts: true };
  for (const ask of [false, undefined, "on", 1]) assert.equal(SHELL.page({ ...args, ask }), SHELL.page(args));
  assert.equal(SHELL.page({ ...args, bare: true, active: "ask", ask: true }), SHELL.page({ ...args, bare: true, active: "ask" }));
});

test("PA-2: the tab bar, More and the style", async () => {
  const w = make();
  for (const path of ["/p/coverage", "/p/pair", "/p/ask"]) {
    const r = await get(w, path);
    assert.deepEqual(nav(r.text, "tabs").slice(0, 4), ["Coverage", "Auxiliary", "Ask", "Search"], path);
    assert.deepEqual(nav(r.text, "side").slice(0, 5), ["Coverage", "Auxiliary", "Ask", "Search", "Today"], path);
    assert.deepEqual(nav(r.text.split("<details><summary")[0] + "</nav>", "tabs").length, 3, "Search is inside More");
    assert.equal(r.text.includes(SHELL.ASK_STYLE), path === "/p/ask", path);
  }
  const off = await get({ env: { ...w.env, ASK: "off" } }, "/p/coverage");
  assert.deepEqual(nav(off.text, "tabs").slice(0, 3), ["Coverage", "Auxiliary", "Search"]);
  const home = await get(w, "/p/ask");
  assert.match(home.text, /Paste a link or a headline/);
  assert.match(home.text, /Something else\?/);
  assert.match(home.text, /<a href="\/p\/ask" aria-current="page">/);
  assert.ok(!home.text.includes("Your requests"), "no empty list");
});

test("PA-3: paste, add, grade again", async () => {
  const w = make();
  const id = w.cov("https://wire.example.com/fleet", "Testco signs a synthetic fleet deal for 400 widgets"); w.grade("coverage", id, 82);
  const found = await go(w, { kind: "find", input: "Testco signs a synthetic fleet deal for 400 widgets https://other.example.com/fleet?utm_source=mail" });
  assert.deepEqual(found.ans, ["We have this from wire.example.com, graded 82.", "You sent another site's copy of the same story. Number z-R1."]);
  assert.match(found.text, new RegExp(`<article class="card" id="i${id}"`));
  assert.match(found.text, /name="return" value="\/p\/ask\?r=1"/, "the slider comes back here");
  assert.match(found.text, /Not the same article\? Add it/);
  const again = await go(w, { kind: "grade", request_id: "1" });
  assert.equal(again.ans[0], "Waiting for a new grade.");
  assert.match(again.text, /<span class="n">82<\/span>/, "the card keeps its grade");
  w.grade("coverage", id, 88);

  const URL1 = "https://paper.example.com/port", TITLE = "Testco wins a made-up port contract";
  await withWeb({ [URL1]: htmlPage({ og: TITLE }) }, async () => {
    const no = await go(w, { kind: "find", input: URL1 });
    assert.deepEqual(no.ans, ["Not collected.", "Zenith does not have this story. Add it and it is graded like any other article, normally within the hour. Number z-R2."]);
    assert.match(no.text, new RegExp(`name="title" maxlength="300" value="${TITLE}"`));
    assert.match(no.text, /<option value="RCAT">[^<]*\(RCAT\)<\/option>/);
    assert.match(no.text, /<option value="other">Another company \(goes to Auxiliary\)<\/option>/);
    const added = await go(w, { kind: "miss", request_id: "2", title: TITLE, ticker: "RCAT", entity: "", why: "First port customer", want_score: "85" });
    assert.deepEqual(added.ans, ["Added as z-R2. Waiting for a grade.", "Normally graded within the hour. Your grade of 85 is kept beside Zenith's, and is not shown to the grader."]);
    assert.ok(added.text.includes(TITLE) && added.text.includes("WAITING") || /Waiting/.test(added.text));
  });
  const home = await get(w, "/p/ask");
  assert.match(home.text, /z-R2<\/span><a class="t" href="\/p\/ask\?r=2">Testco wins a made-up port contract<\/a><span class="s">Waiting<\/span><span class="d">You added it just now\. Normally graded within the hour\./);
  const row = w.rows("SELECT id FROM items WHERE source_key = 'ask_added'")[0].id;
  w.grade("coverage", row, 78);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Graded 78<\/span><span class="d">You added it just now\. You said 85, Zenith said 78\./);
  const done = await get(w, "/p/ask?r=2");
  assert.match(done.text, /Added as z-R2, graded 78\./);

  const other = await go(w, { kind: "source", input: "more on port automation orders" });
  assert.equal(other.ans[0], "Stored as z-R3.");
  assert.match(other.text, /<span class="s">Queued<\/span>/);
});

test("PA-4: the words of every other answer", async () => {
  const w = make();
  const say = async (input, map = {}) => withWeb(map, () => go(w, { kind: "find", input }));
  for (const [reason, words] of [["stale_on_arrival", "It was already old when Zenith first saw it."], ["not_named", "It does not name a company you cover."],
    ["muted_source", "Its source is muted."], ["some_new_code", "Its filter took it out."], ["constructor", "Its filter took it out."]]) {
    w.aux(`https://news.example.com/${reason}`, `A synthetic story of ${reason.length} letters`, { state: "skipped", reason });
    const r = await say(`https://news.example.com/${reason}`);
    assert.equal(r.ans[0], "Zenith read this and left it out.");
    assert.ok(r.ans[1].startsWith(`${words} If it matters to you, add it`), r.ans[1]);
    assert.match(r.text, /value="miss"/);
    assert.ok(!r.text.replace(/https:\/\/news\.example\.com\/\w+/g, "").includes(reason), "never the raw code");
  }
  const site = await say("https://news.example.com/never-seen");
  assert.equal(site.ans[1], "Zenith reads this site, so its filter may have left this out. It could not read the page: type the headline to add it. Number z-R6.");
  const head = await say("Testco wins a made-up port contract");
  assert.deepEqual(head.ans, ["Not collected.", "Zenith has no story with this headline in the last 30 days. Paste the article's link to add it. Number z-R7."]);
  assert.ok(!head.text.includes('value="miss"'));
  w.cov("https://wire.example.com/w", "Testco waits for a synthetic grade today");
  const wait = await say("Testco waits for a synthetic grade today");
  assert.deepEqual(wait.ans, ["We have this, waiting for a grade.", "Matched by its headline. Normally graded within the hour. Number z-R8."]);
  // Stuck, with the reason and the way on.
  const add = await withWeb({}, () => go(w, { kind: "miss", input: "Synthetic story for another company https://locked.example.net/z", ticker: "other" }));
  w.env.DB.db.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (?, ?, 'zenith', 'stuck', '{\"reason\":\"covered\"}')").run(add.id, seen(0));
  w.env.DB.db.prepare("UPDATE ask_requests SET state = 'stuck', outcome = 'failed' WHERE id = ?").run(add.id);
  const stuck = await get(w, `/p/ask?r=${add.id}`);
  assert.match(stuck.text, /but not graded\.<\/b><p>The grader says it is about a company you cover\. Paste the link again and add it under that company\./);
  for (const r of ["999", "abc", "-1", "1e3"]) {
    const p = await get(w, `/p/ask?r=${r}`);
    assert.equal(p.status, 404, r);
    assert.match(p.text, /No such request\./);
  }
  // A request of another analyst's view is not shown.
  w.env.DB.db.prepare("UPDATE ask_requests SET universe_id = 'u2' WHERE id = 1").run();
  assert.equal((await get(w, "/p/ask?r=1")).status, 404);
  assert.ok(!(await get(w, "/p/ask")).text.includes('"/p/ask?r=1"'));
});

test("PA-5: posts", async () => {
  const w = make();
  const form = { kind: "find", input: "A synthetic headline nobody collected" };
  for (const o of [{ origin: "https://evil.example.com" }, { origin: undefined }, { origin: undefined, secFetchSite: "cross-site" }, { cookie: undefined }]) {
    assert.equal((await post(w, form, o)).status, 403, JSON.stringify(o));
  }
  assert.equal((await post(w, undefined, { body: "x", contentType: "text/plain" })).status, 415);
  const big = await post(w, { kind: "find", input: "x".repeat(9000) });
  assert.equal(big.status, 413);
  const bad = await post(w, { kind: "miss", request_id: "7", ticker: "RCAT", input: "" });
  assert.equal(bad.status, 404);
  assert.match(bad.text, /Not sent: no such request\./);
  assert.match(bad.text, /href="\/p\/ask\?r=7"/);
  assert.match((await post(w, { kind: "find", input: "" })).text, /Not sent: paste a link or a headline\./);
  assert.equal((await get(w, "/p/api/ask")).status, 405);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, 0);
  const j = await post(w, undefined, { json: { ...form, universe_id: "u2", state: "done" } });
  assert.equal(j.status, 200);
  assert.deepEqual([JSON.parse(j.text).outcome, JSON.parse(j.text).request.number], ["not_collected", "z-R1"]);
  assert.deepEqual(w.rows("SELECT universe_id, state FROM ask_requests"), [{ universe_id: "u1", state: "answered" }]);
  assert.equal((await post(w, undefined, { json: { kind: "nope" } })).status, 400);
  const audit = w.rows("SELECT actor, via, action FROM audit_log");
  assert.deepEqual(audit.map((a) => a.action), ["ask"]);
});

test("PA-6: pasted text is escaped, and no log line carries it", async () => {
  const w = make();
  const lines = [];
  const mocks = ["log", "error", "warn", "info"].map((m) => mock.method(console, m, (...a) => lines.push(a.join(" "))));
  try {
    const X = '"><script>alert(1)</script> PRIVATEWORDS here now';
    const r = await withWeb({}, () => go(w, { kind: "find", input: `${X} https://evil.example.com/a?b=%22%3E<i>` }));
    const q = await go(w, { kind: "question", input: X });
    for (const t of [r.text, q.text, (await get(w, "/p/ask")).text]) {
      assert.ok(!t.includes("<script>alert"), "escaped");
      assert.ok(t.includes("&lt;script&gt;alert"));
    }
    const add = await withWeb({ "https://evil.example.com/b": htmlPage({ og: "A synthetic &lt;b&gt;bold&lt;/b&gt; PRIVATEWORDS headline" }) },
      () => go(w, { kind: "miss", input: "https://evil.example.com/b", ticker: "other", entity: "<img src=x>", why: X }));
    assert.ok(!/<img src=x|<b>bold/.test(add.text));
    const broken = { ...w.env, NEWS: { prepare() { throw new Error("PRIVATEWORDS"); } } };
    const down = await pfetch(worker, broken, "/p/api/ask", { method: "POST", cookie: await sessionCookie(broken), origin: ORIGIN, form: { kind: "find", input: "https://evil.example.com/PRIVATEWORDS" } });
    assert.equal(down.status, 503);
    assert.match(down.text, /Zenith could not look this up just now; try again\./);
  } finally { for (const m of mocks) m.mock.restore(); }
  assert.ok(lines.length > 0);
  assert.doesNotMatch(lines.join("\n"), /PRIVATEWORDS|evil\.example|alert/);
});

test("PA-7: GET /v1/ask", async () => {
  const w = make();
  const call = async (path, token = TOKENS.APP_TOKEN, env = w.env) => {
    const r = await worker.fetch(new Request(`https://zenith.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), env);
    return { status: r.status, body: await r.json() };
  };
  assert.deepEqual(ALLOW["GET /v1/ask"], ["app", "admin"]);
  await post(w, { kind: "question", input: "A first made-up question" });
  await post(w, { kind: "list", input: "Add a made-up company" });
  const all = await call("/v1/ask");
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.requests.map((r) => [r.number, r.kind, r.state, r.input, r.events.map((e) => e.event)]),
    [["z-R1", "question", "queued", "A first made-up question", ["stored"]], ["z-R2", "list", "queued", "Add a made-up company", ["stored"]]]);
  w.env.DB.db.prepare("UPDATE ask_requests SET updated_at = ? WHERE id = 1").run(seen(48));
  assert.deepEqual((await call(`/v1/ask?since=${encodeURIComponent(seen(24))}`, TOKENS.ADMIN_TOKEN)).body.requests.map((r) => r.id), [2]);
  assert.equal((await call("/v1/ask?since=yesterday")).status, 400);
  assert.equal((await call("/v1/ask", TOKENS.GRADER_TOKEN)).status, 403);
  assert.equal((await call("/v1/ask", null)).status, 401);
  assert.equal((await call("/v1/ask", TOKENS.APP_TOKEN, { ...w.env, ASK: "off" })).status, 404);
});

test("PA-8: what the view reaches", async () => {
  const importsOf = (f) => [...readFileSync(new URL(f, SRC), "utf8").matchAll(/from\s+"\.\/([^"]+\.js)"/g)].map((m) => m[1]);
  assert.deepEqual(importsOf("portal-ask.js").sort(), ["ask-mode.js", "portal-html.js", "portal-stub.js"]);
  assert.deepEqual(importsOf("ask-mode.js"), []);
  for (const f of readdirSync(SRC).filter((x) => /^portal.*\.js$/.test(x))) assert.ok(!importsOf(f).includes("ask.js"), f);
  assert.equal((await askView({ auth: { ok: false } })).status, 403);
  const list = [["TST", "Testco"], ["TSU", "Testco Two"], ["SYN", "Synent"]];
  assert.deepEqual(["Synent wins a deal", "Testco Two wins", "Nobody wins", "SYNENTIA wins"].map((t) => namedIn(t, list)), ["SYN", null, null, null]);
});

test("PA-9: an added article's card says who added it, on both lists", async () => {
  const { sourceLabel } = await import("../worker/src/portal-html.js");
  for (const o of [{}, { role: "media" }, { role: null }, { status: "unknown" }, { status: "private" }]) assert.equal(sourceLabel("ask_added", o), "Added by you");
  assert.notEqual(sourceLabel("ask_added_other"), "Added by you");
});

test("PA-10: about a covered company, and not graded: what the page says to do works", async () => {
  const LINK = "https://other.example.com/a/cov", TITLE = "A made-up maker wins a synthetic order";
  const { settleAsk } = await import("../worker/src/ask.js");
  await withWeb({ [LINK]: htmlPage({ og: TITLE }) }, async () => {
    const w = make();
    const first = await go(w, { kind: "miss", input: LINK, ticker: "other" });
    const row = w.rows("SELECT id FROM aux_items")[0].id;
    w.grade("aux", row, 20, { as: "covered", covered: "ONDS" });
    await settleAsk(w.env);
    assert.match((await get(w, `/p/ask?r=${first.id}`)).text, /Paste the link again and add it under that company\./);
    const again = await go(w, { kind: "find", input: LINK });
    assert.equal(again.ans[0], "You added this, but it is in neither list.");
    assert.match(again.text, /<option value="ONDS" selected>/, "the form opens on the company the grader named");
    assert.match((await get(w, "/p/ask")).text, /<span class="s">Add it again<\/span>/);
    const added = await go(w, { kind: "miss", request_id: String(again.id), title: TITLE, ticker: "ONDS", entity: "" });
    assert.match(added.ans[0], /^Added as z-R2\. Waiting for a grade\./);
    const cov = w.rows("SELECT id, ticker, state FROM items");
    assert.deepEqual(cov.map((r) => [r.ticker, r.state]), [["ONDS", "pending"]]);
    w.grade("coverage", cov[0].id, 84);
    const { feedHandlers } = await import("../worker/src/index.js");
    const feed = await (await feedHandlers(w.env).coverage("order=newest&min_score=70&days=30")).json();
    assert.deepEqual(feed.items.map((i) => i.item_id), [cov[0].id], "it is on Coverage");
  });
  await withWeb({ [LINK]: htmlPage({ og: TITLE }) }, async () => {
    const w = make();
    const first = await go(w, { kind: "miss", input: LINK, ticker: "RCAT" });
    w.env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'grading_failed'").run();
    await settleAsk(w.env);
    assert.match((await get(w, `/p/ask?r=${first.id}`)).text, /Paste the link again and add it to have it tried once more\./);
    const again = await go(w, { kind: "find", input: LINK });
    assert.match(again.ans[1], /^Zenith tried to grade it and could not\./);
    await go(w, { kind: "miss", request_id: String(again.id), title: TITLE, ticker: "RCAT" });
    assert.deepEqual(w.rows("SELECT state FROM items"), [{ state: "pending" }]);
  });
});

test("PA-11: an old article's page date, and what it does to the grade", async () => {
  const day = (n) => new Date(Date.now() - n * 24 * HOUR).toISOString();
  for (const [days, late] of [[67, true], [5, false]]) {
    const w = make(), U = "https://paper.example.com/old", published = day(days);
    await withWeb({ [U]: htmlPage({ og: "A made-up agency orders synthetic widgets", published }) }, async () => {
      const f = await go(w, { kind: "find", input: U });
      assert.match(f.text, /An article more than three weeks old usually gets a low grade, because it is late\./);
      const a = await go(w, { kind: "miss", request_id: String(f.id), title: "A made-up agency orders synthetic widgets", ticker: "RCAT" });
      const words = `Its page is dated ${published.slice(0, 10)}, and news more than three weeks old usually gets a low grade.`;
      assert.equal(a.ans[1].includes(words), late);
      w.grade("coverage", w.rows("SELECT id FROM items")[0].id, 20);
      assert.equal((await get(w, `/p/ask?r=${f.id}`)).text.includes(words), late);
      assert.equal(w.rows("SELECT published FROM items")[0].published, published, "the stored date is the page's own");
    });
  }
});
