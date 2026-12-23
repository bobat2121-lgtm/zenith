// The Ask tab in the portal (portal-ask.js, portal.js, portal-shell.js), through the Worker's own fetch handler.
//   PA-1  ASK off: every page byte for byte the same whatever its off value, the routes unknown, no ask statement
//   PA-2  ASK on: the tabs are Coverage, Auxiliary, Add news, More, and Search leads More; the style is on the Ask page only
//   PA-3  send, answer, change, grade: forms that come back to the request's page
//   PA-4  every answer's words: what is needed, what was read, a match, stuck, cancelled, an old request
//   PA-10 a stuck article is recovered by following the page's own words
//   PA-11 an article more than three weeks old: the page says what that does to its grade
//   PA-5  posts: same origin, types, errors that draw the form again; JSON callers get JSON
//   PA-6  pasted text is escaped everywhere and reaches no log line
//   PA-7  GET /v1/ask: roles, since, numbers and events; 404 while off
//   PA-8  the module reaches no database binding, page or ingest code, and shows no reason code
//   PA-12 the form's limits: a PDF over 10 MB, a text over 200,000 characters, a body over 25 MB or without its size; every
//         other route keeps its own
//   PA-13 a change by a form: a list of words stays a list, a refused change is drawn again, no page reloads itself
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { world, web, page as htmlPage, HOUR } from "./helpers/ask.js";
import { TOKENS, ORIGIN, pfetch, sessionCookie, spyDb, stripNonce } from "./helpers/portal.js";

const { default: worker, ALLOW } = await import("../worker/src/index.js");
const SHELL = await import("../worker/src/portal-shell.js");
const { askView } = await import("../worker/src/portal-ask.js");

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
// A form with a file box, as a browser sends it: its size stated, unless length is given (null: none).
async function multi(w, path, fields, { length, ...o } = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of [v].flat()) f.append(k, x);
  const made = new Request("https://zenith.test/", { method: "POST", body: f }), body = new Uint8Array(await made.arrayBuffer());
  const n = length === undefined ? body.byteLength : length;
  return pfetch(worker, w.env, path, { method: "POST", cookie: await sessionCookie(w.env), origin: ORIGIN, body, contentType: made.headers.get("content-type"), headers: n === null ? {} : { "content-length": String(n) }, ...o });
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
      ["/p/api/ask", { method: "POST", origin: ORIGIN, form: { kind: "find", input: "https://example.com/a" } }], ["/p/api/ask", {}],
      ["/p/api/ask/change", { method: "POST", origin: ORIGIN, form: { do: "cancel", request_id: "1" } }]]) {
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
    assert.deepEqual(nav(r.text, "tabs").slice(0, 4), ["Coverage", "Auxiliary", "Add news", "Search"], path);
    assert.deepEqual(nav(r.text, "side").slice(0, 5), ["Coverage", "Auxiliary", "Add news", "Search", "Today"], path);
    assert.deepEqual(nav(r.text.slice(r.text.indexOf('<nav class="tabs"')).split("<details><summary")[0] + "</nav>", "tabs").length, 3, "Search is inside More");
    assert.equal(r.text.includes(SHELL.ASK_STYLE), path === "/p/ask", path);
  }
  const off = await get({ env: { ...w.env, ASK: "off" } }, "/p/coverage");
  assert.deepEqual(nav(off.text, "tabs").slice(0, 3), ["Coverage", "Auxiliary", "Search"]);
  const home = await get(w, "/p/ask");
  assert.match(home.text, /Paste the link or the text/);
  assert.match(home.text, /To get more of something, send one article like it\./);
  assert.doesNotMatch(home.text, /Friday|Something else/);
  assert.match(home.text, /<a href="\/p\/ask" aria-current="page">/);
  assert.ok(!home.text.includes("Your requests"), "no empty list");
});

test("PA-3: send, change, grade", async () => {
  const w = make();
  const id = w.cov("https://wire.example.com/fleet", "Testco signs a synthetic fleet deal for 400 widgets"); w.grade("coverage", id, 82);
  const found = await go(w, { kind: "miss", send_id: "s1", input: "Testco signs a synthetic fleet deal for 400 widgets https://other.example.com/fleet?utm_source=mail", why: "Fleet deals", want_score: "90" });
  assert.deepEqual(found.ans, ["We have this from wire.example.com, graded 82.", "You said 90, Zenith said 82. You sent another site's copy of the same story. Number z-R1."]);
  assert.match(found.text, new RegExp(`<article class="card" id="i${id}"`));
  assert.match(found.text, /name="return" value="\/p\/ask\?r=1"/, "the slider comes back here");
  assert.match(found.text, /Not the same article\? Add it/);
  const again = await go(w, { kind: "grade", request_id: "1" });
  assert.equal(again.ans[0], "Waiting for a new grade.");
  assert.match(again.text, /<span class="n">82<\/span>/, "the card keeps its grade");
  w.grade("coverage", id, 88);

  const URL1 = "https://paper.example.com/port", TITLE = "Testco wins a made-up port contract";
  await withWeb({ [URL1]: htmlPage({ og: TITLE, body: `<p>${"Testco said it won a made-up contract to run a port. ".repeat(10)}</p>` }) }, async () => {
    const added = await go(w, { kind: "miss", send_id: "s2", input: URL1, ticker: "RCAT", why: "First port customer", want_score: "85", grade_why: "New market" });
    assert.equal(added.ans[0], "Added as z-R2. Waiting for a grade.");
    assert.match(added.ans[1], /^Normally graded within the hour\. Zenith read \d+ words\. Number z-R2\.$/);
    assert.match(added.text, /<option value="RCAT" selected>[^<]*\(RCAT\)<\/option>/);
    assert.match(added.text, /<option value="other">Another company \(goes to Auxiliary\)<\/option>/);
    assert.match(added.text, /name="want_score"[^>]*value="85"/);
  });
  const home = await get(w, "/p/ask");
  assert.match(home.text, /z-R2<\/span><a class="t" href="\/p\/ask\?r=2">Testco wins a made-up port contract<\/a><span class="s">Waiting<\/span><span class="d">You added it just now\. Normally graded within the hour\./);
  const row = w.rows("SELECT id FROM items WHERE source_key = 'ask_added'")[0].id;
  w.grade("coverage", row, 78);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Graded 78<\/span><span class="d">You added it just now\. You said 85, Zenith said 78\./);
  assert.match((await get(w, "/p/ask?r=2")).text, /Added as z-R2, graded 78\./);
  const other = await go(w, { kind: "list", input: "A made-up company" });
  assert.equal(other.ans[0], "Stored as z-R3.");
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Queued<\/span>/);
});

test("PA-4: the words of every other answer", async () => {
  const w = make();
  let n = 0;
  const say = async (input, map = {}, form = {}) => withWeb(map, () => go(w, { kind: "miss", send_id: `s${n++}`, input, ...form }));
  const locked = await say("https://locked.example.net/z", { "https://locked.example.net/z": 403 });
  assert.equal(locked.ans[0], "We could not open this page. Type its headline, or paste the text.");
  for (const name of ["title", "text", "link", "pdf"]) assert.match(locked.text, new RegExp(`name="${name}"`), name);
  assert.equal((await say("https://x.com/someone/status/1")).ans[0], "This is a post. Add the link behind it, or paste the text.");
  assert.match((await say("Synthetic story for another company https://locked.example.net/y")).ans[1], /Graded on the headline only\./);
  w.cov("https://wire.example.com/w", "Testco waits for a synthetic grade today");
  const wait = await say("Testco waits for a synthetic grade today");
  assert.deepEqual(wait.ans, ["We have this, waiting for a grade.", "Matched by its headline. Normally graded within the hour. Number z-R4."]);
  const text = await say(`A made-up story sent as a text\n${"Its synthetic words go on for a while. ".repeat(12)}`);
  assert.match(text.ans[1], /of your text\. Add the link or the website’s name, and Zenith can follow that site\./);
  const gone = await pfetch(worker, w.env, "/p/api/ask/change", { method: "POST", cookie: await sessionCookie(w.env), origin: ORIGIN, form: { request_id: String(text.id), do: "cancel" } });
  assert.equal(gone.status, 303);
  assert.match((await get(w, `/p/ask?r=${text.id}`)).text, /<b>Cancelled\.<\/b>/);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Cancelled<\/span>/);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Needs you<\/span>/);
  // The tick box and the one sentence, by ASK_EXTEND.
  for (const [ASK_EXTEND, box, words] of [["off", false, false], ["soon", true, true], ["on", true, false]]) {
    const v = make({ ASK_EXTEND });
    assert.equal(/name="keep_finding"/.test((await get(v, "/p/ask")).text), box, ASK_EXTEND);
    const p = await withWeb({}, () => go(v, { kind: "miss", input: "Synthetic story for another company", keep_finding: "1" }));
    assert.equal(/Finding similar news starts in a few days, and this request is included\./.test(p.text), words, ASK_EXTEND);
  }
  // Requests from before the one form: asked about, and closed kinds.
  const old = await go(w, { kind: "find", input: "A synthetic headline nobody collected" });
  assert.deepEqual(old.ans, ["Not collected.", `Send it again to add it. Number z-R${old.id}.`]);
  w.aux("https://news.example.com/x", "A synthetic story of nine letters", { state: "skipped", reason: "constructor" });
  assert.match((await go(w, { kind: "find", input: "https://news.example.com/x" })).ans[1], /^Its filter took it out\. Send it again/);
  w.env.DB.db.prepare("INSERT INTO ask_requests (kind, input, state, created_at, updated_at) VALUES ('question', 'An older made-up question', 'queued', ?1, ?1)").run(seen(1));
  assert.match((await get(w, "/p/ask")).text, /An older made-up question/);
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
  const bad = await post(w, { kind: "miss", request_id: "7", ticker: "RCAT", input: "" });
  assert.equal(bad.status, 404);
  assert.match(bad.text, /<b>Not saved\.<\/b><p>No such request\./);
  const empty = await post(w, { kind: "miss", input: "", why: "A reason that was typed", want_score: "77", grade_why: "Another one" });
  assert.equal(empty.status, 400);
  assert.match(empty.text, /Paste a link or the article&#39;s text, or attach its PDF\./);
  assert.match(empty.text, /A reason that was typed[^]*value="77"[^]*Another one/, "nothing typed is lost");
  assert.match((await post(w, { kind: "miss", input: "", want_score: "777" })).text, /The grade must be a whole number from 1 to 100\.[^]*value="777"/);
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
    const r = await withWeb({}, () => go(w, { kind: "miss", input: `${X} https://evil.example.com/a?b=%22%3E<i>` }));
    const q = await go(w, { kind: "list", input: X });
    for (const t of [r.text, q.text, (await get(w, "/p/ask")).text]) {
      assert.ok(!t.includes("<script>alert"), "escaped");
      assert.ok(t.includes("&lt;script&gt;alert"));
    }
    const add = await withWeb({ "https://evil.example.com/b": htmlPage({ og: "A synthetic &lt;b&gt;bold&lt;/b&gt; PRIVATEWORDS headline" }) },
      () => go(w, { kind: "miss", input: "https://evil.example.com/b", ticker: "other", entity: "<img src=x>", why: X }));
    assert.ok(!/<img src=x|<b>bold/.test(add.text));
    const broken = { ...w.env, NEWS: { prepare() { throw new Error("PRIVATEWORDS"); } } };
    const saved = await pfetch(worker, broken, "/p/api/ask", { method: "POST", cookie: await sessionCookie(broken), origin: ORIGIN, form: { kind: "miss", input: "https://evil.example.com/PRIVATEWORDS" } });
    assert.equal(saved.status, 303, "a look-up that fails loses nothing");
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
  await post(w, { kind: "list", input: "A first made-up company" });
  await post(w, { kind: "list", input: "Add a made-up company" });
  const all = await call("/v1/ask");
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.requests.map((r) => [r.number, r.kind, r.state, r.input, r.events.map((e) => e.event)]),
    [["z-R1", "list", "queued", "A first made-up company", ["stored"]], ["z-R2", "list", "queued", "Add a made-up company", ["stored"]]]);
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
    // The grader names the company: it moves there with no tap.
    const w = make();
    const first = await go(w, { kind: "miss", input: LINK });
    w.grade("aux", w.rows("SELECT id FROM aux_items")[0].id, 20, { as: "covered", covered: "ONDS" });
    await settleAsk(w.env);
    assert.match((await get(w, `/p/ask?r=${first.id}`)).text, /Added as z-R1\. Waiting for a grade\./);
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
    assert.match((await get(w, `/p/ask?r=${first.id}`)).text, /but not graded\.<\/b><p>Zenith tried several times and could not grade it\. Send it again to have it tried once more\./);
    await go(w, { kind: "miss", input: LINK });
    assert.deepEqual(w.rows("SELECT state FROM items"), [{ state: "pending" }]);
  });
});

test("PA-12: the form's limits", async () => {
  const w = make(), MB = 1024 * 1024, typed = { kind: "miss", send_id: "s1", input: "", why: "The first reason typed", grade_why: "The second reason typed", want_score: "66" };
  const pdf = (n) => new File([new Uint8Array(n)], "big.pdf", { type: "application/pdf" });
  const big = await multi(w, "/p/api/ask", { ...typed, pdf: pdf(14 * MB) });
  assert.equal(big.status, 413);
  assert.match(big.text, /<p>This PDF is 14 MB\. The limit is 10 MB\. Paste the text or the link instead\.<\/p>/);
  assert.match(big.text, /The first reason typed[^]*value="66"[^]*The second reason typed/);
  const wrong = await multi(w, "/p/api/ask", { ...typed, want_score: "0", pdf: pdf(100) });
  assert.match(wrong.text, /from 1 to 100\. Attach the PDF again\./);
  const long = await multi(w, "/p/api/ask", { ...typed, input: "word ".repeat(40_000) + "x" });
  assert.equal(long.status, 400);
  assert.match(long.text, /over 200,000 characters/);
  assert.ok(long.text.includes("word ".repeat(39_999)), "the text is still there");
  for (const length of [25 * MB + 1, null]) {
    const no = await multi(w, "/p/api/ask", typed, { length });
    assert.equal(no.status, 413, String(length));
    assert.match(no.text, /Not sent: this is over 25 MB\./);
  }
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, 0);
  // A form without a file box, with a long text, passes as well.
  assert.equal((await post(w, { kind: "miss", input: `A made-up long story\n${"Its words go on and on here. ".repeat(3000)}` })).status, 303);
  // Every other route keeps its types and its limits.
  assert.equal((await multi(w, "/p/api/feedback", { item_id: "1", label: "high" })).status, 415);
  const env = { ...w.env, EARNINGS: "summarize" };
  assert.equal((await pfetch(worker, env, "/p/api/earnings", { method: "POST", cookie: await sessionCookie(env), origin: ORIGIN, form: { action: "x", note: "x".repeat(9000) } })).status, 413);
});

test("PA-13: a change by a form", async () => {
  const w = make();
  const sent = await withWeb({}, () => go(w, { kind: "miss", input: "Synthetic story for another company" }));
  const change = (fields, o) => multi(w, "/p/api/ask/change", { request_id: String(sent.id), ...fields }, o);
  const ok = await change({ do: "edit", why: "A better reason", grade_why: "", want_score: "61" });
  assert.deepEqual([ok.status, ok.headers.get("location")], [303, `/p/ask?r=${sent.id}`]);
  assert.deepEqual(w.rows("SELECT why, want_score FROM ask_requests"), [{ why: "A better reason", want_score: 61 }]);
  const no = await change({ do: "edit", why: "Typed again", grade_why: "", want_score: "x" });
  assert.equal(no.status, 400);
  assert.match(no.text, /from 1 to 100[^]*<details open><summary>Change my grade[^]*Typed again/);
  assert.equal((await change({ do: "nope" })).status, 400);
  assert.equal((await change({ do: "cancel" }, { origin: "https://evil.example.com" })).status, 403);
  const { portal } = await import("../worker/src/portal.js");
  const got = [];
  const f = new FormData();
  for (const [k, v] of [["request_id", "1"], ["do", "narrow"], ["word", "radar order"], ["word", "ground radar"], ["other", "x"]]) f.append(k, v);
  const made = new Request("https://zenith.example.com/p/api/ask/change", { method: "POST", body: f }), body = await made.arrayBuffer();
  const req = new Request(made.url, { method: "POST", body, headers: { "content-type": made.headers.get("content-type"), "content-length": String(body.byteLength), origin: ORIGIN, cookie: await sessionCookie(w.env) } });
  await portal(req, w.env, new URL(req.url), { ask: { change: async (b) => { got.push(b); return Response.json({ request: { id: 1 } }); } } });
  assert.deepEqual(got, [{ request_id: "1", do: "narrow", word: ["radar order", "ground radar"] }]);
  for (const path of ["/p/ask", `/p/ask?r=${sent.id}`]) assert.doesNotMatch((await get(w, path)).text, /http-equiv="?refresh/i);
});

test("PA-11: an old article's page date, and what it does to the grade", async () => {
  const day = (n) => new Date(Date.now() - n * 24 * HOUR).toISOString();
  for (const [days, late] of [[67, true], [5, false]]) {
    const w = make(), U = "https://paper.example.com/old", published = day(days);
    await withWeb({ [U]: htmlPage({ og: "A made-up agency orders synthetic widgets", published }) }, async () => {
      const a = await go(w, { kind: "miss", input: U, ticker: "RCAT" }), f = a;
      const words = `Its page is dated ${published.slice(0, 10)}, and news more than three weeks old usually gets a low grade.`;
      assert.equal(a.ans[1].includes(words), late);
      w.grade("coverage", w.rows("SELECT id FROM items")[0].id, 20);
      assert.equal((await get(w, `/p/ask?r=${f.id}`)).text.includes(words), late);
      assert.equal(w.rows("SELECT published FROM items")[0].published, published, "the stored date is the page's own");
    });
  }
});
