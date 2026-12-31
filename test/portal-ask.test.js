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
//   PA-14 clock times: New York, five-minute steps, the day when it is not today; after two hours, that grading is running late
//   PA-15 the Learned line, one sentence for each thing that can become of a grade
//   PA-17 a second request about an added article, what a request needs after an edit, and what is not said when it is not true
//   PA-18 on the headline only: asked of the article, not of the request
//   PA-19 with the switches of the main Zenith no page promises what nothing does
//   PA-20 the form: its order, one message, the scale beside the number box; an older request keeps its second reason
//   PA-22 the message form: what a refusal keeps, also of an older page; the words of the tick box
//   PA-23 the answer as a conversation: what was sent, then whether Zenith had it, left it out, missed it or still reads it
//   PA-21 ASK_EXAMPLES at file: the Learned line promises no example
//   PA-16 the Source and Words lines, only with the search on; what stands first; the PDF check on this page only
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { world, web, page as htmlPage, send, HOUR, NOW } from "./helpers/ask.js";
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
const plain = (s) => (s ?? "").replace(/<[^>]*>/g, "").replace(/&#39;|’/g, "'").replace(/\s+/g, " ").trim();
// The page's answer: [its headline, its sentence]; and its lines: { Article: words, Learned: words... }.
const ansOf = (t) => /<div class="ans(?: me)?" role="status"><b>([^]*?)<\/b>(?:<p>([^]*?)<\/p>)?/.exec(t)?.slice(1).map(plain);
const noTime = (s) => s.replace(/\d+:\d\d [AP]M(?: yesterday)?/, "#");
const linesOf = (t) => Object.fromEntries([...t.matchAll(/<li><span class="k">(\w+)<\/span><div class="w">([^]*?)(?:<div class="btns">|<\/div><\/li>)/g)].map((m) => [m[1], plain(m[2])]));
// Sends a form and opens the page it goes back to.
async function go(w, form) {
  const r = await post(w, form);
  assert.equal(r.status, 303, r.text.slice(0, 2000).replace(/[^]*<h1>/, ""));
  const to = r.headers.get("location");
  assert.match(to, /^\/p\/ask\?r=\d+$/);
  const p = await get(w, to);
  assert.equal(p.status, 200);
  return { id: Number(to.split("=")[1]), text: p.text, ans: ansOf(p.text), lines: linesOf(p.text) };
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
    assert.equal(r.text.includes(SHELL.ASK_SCRIPT), path === "/p/ask", path);
  }
  const off = await get({ env: { ...w.env, ASK: "off" } }, "/p/coverage");
  assert.deepEqual(nav(off.text, "tabs").slice(0, 3), ["Coverage", "Auxiliary", "Search"]);
  const home = await get(w, "/p/ask");
  assert.match(home.text, /The article’s link, and why it matters/);
  assert.match(home.text, /Published news only, paid sites included\. Nothing private from a company, a client or your firm\.<\/p>/);
  // Not said where it would not be true: with no search nothing more is found, and the owner's own Zenith has no other reader.
  assert.doesNotMatch(home.text, /send one article like it|The owner can read/);
  // The date line of the header is left out: on a Friday it says so.
  assert.doesNotMatch(home.text.replace(/class="eyebrow">[^<]*</g, ""), /Friday|Something else/);
  assert.match(home.text, /<a href="\/p\/ask" aria-current="page">/);
  assert.ok(!home.text.includes("Your requests"), "no empty list");
});

test("PA-3: send, change, grade", async () => {
  const w = make();
  const id = w.cov("https://wire.example.com/fleet", "Testco signs a synthetic fleet deal for 400 widgets"); w.grade("coverage", id, 82);
  const found = await go(w, { kind: "miss", send_id: "s1", input: "Testco signs a synthetic fleet deal for 400 widgets https://other.example.com/fleet?utm_source=mail", why: "Fleet deals", want_score: "90" });
  assert.deepEqual(found.ans.map(noTime), ["Zenith had this since #, from wire.example.com, graded 82.", "Saved as z-R1. Matched by its headline."]);
  assert.equal(found.lines.Article, "Zenith 82, you 90. Graded on the headline only. Paste the text to have all of it read.");
  assert.match(found.text, new RegExp(`<article class="card" id="i${id}"`));
  assert.match(found.text, /name="return" value="\/p\/ask\?r=1"/, "the slider comes back here");
  assert.match(found.text, /Not the same article\? Add it/);
  const again = await go(w, { kind: "grade", request_id: "1" });
  assert.match(again.lines.Article, /^Zenith 82, you 90 until the new grade is in\. New grade: normally by \d+:\d\d [AP]M/);
  assert.match(again.text, /<span class="n">82<\/span>/, "the card keeps its grade");
  w.grade("coverage", id, 88);

  const URL1 = "https://paper.example.com/port", TITLE = "Testco wins a made-up port contract";
  await withWeb({ [URL1]: htmlPage({ og: TITLE, body: `<p>${"Testco said it won a made-up contract to run a port. ".repeat(10)}</p>` }) }, async () => {
    const added = await go(w, { kind: "miss", send_id: "s2", input: URL1, ticker: "RCAT", why: "First port customer", want_score: "85", grade_why: "New market" });
    assert.equal(added.ans[0], "Zenith missed this and is adding it now, with your 85.");
    assert.match(added.ans[1], /^Saved as z-R2\. Read \d+ words\. Nothing more to do\. You can close this\.$/);
    assert.match(added.lines.Article, /^You said 85\. Zenith's grade: normally by \d+:\d\d [AP]M/);
    assert.deepEqual(Object.keys(added.lines), ["Article", "Learned"]);
    assert.match(added.text, /As of \d+:\d\d [AP]M ET\. <a href="\/p\/ask\?r=2">Check now<\/a>/);
    for (const words of ["Change my grade", "Forget my grade", "Correct the article", "Change company", "Cancel this request", "Add another article"]) assert.ok(added.text.includes(`>${words}</`), words);
    assert.match(added.text, /<option value="RCAT" selected>[^<]*\(RCAT\)<\/option>/);
    assert.match(added.text, /<option value="other">Another company \(goes to Auxiliary\)<\/option>/);
    assert.match(added.text, /name="want_score"[^>]*value="85"/);
  });
  const home = await get(w, "/p/ask");
  assert.match(home.text, /<a href="\/p\/ask\?r=2"><span class="no">z-R2<\/span><span class="t">Testco wins a made-up port contract<\/span><span class="s">Waiting<\/span><span class="d">Sent \d+:\d\d [AP]M\. Grade: normally by /);
  const row = w.rows("SELECT id FROM items WHERE source_key = 'ask_added'")[0].id;
  w.grade("coverage", row, 78);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Graded<\/span><span class="d">Sent [^<]*\. Zenith 78, you 85\./);
  assert.match((await get(w, "/p/ask?r=2")).text, /<b>Zenith missed this, and has added it\.<\/b><p>z-R2 is graded\. Read \d+ words\./);
  const other = await go(w, { kind: "list", input: "A made-up company" });
  assert.deepEqual(other.ans, ["Saved as z-R3.", "It is saved, and added by hand. Nothing adds it by itself yet. You asked for: A made-up company"]);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Queued<\/span>/);
});

test("PA-4: the words of every other answer", async () => {
  const w = make();
  let n = 0;
  const say = async (input, map = {}, form = {}) => withWeb(map, () => go(w, { kind: "miss", send_id: `s${n++}`, input, ...form }));
  const locked = await say("https://locked.example.net/z", { "https://locked.example.net/z": 403 });
  assert.deepEqual(locked.ans, ["locked.example.net does not let Zenith open this page.", "Zenith had not collected this page. Paste the article's text, or attach its PDF. Its headline alone is enough to add it."]);
  for (const name of ["title", "text", "link", "pdf"]) assert.match(locked.text, new RegExp(`name="${name}"`), name);
  assert.deepEqual((await say("https://x.com/someone/status/1")).ans, ["This is a post.", "Add the link behind it, or paste the text."]);
  assert.match((await say("Synthetic story for another company https://locked.example.net/y")).lines.Article, /Zenith has only its headline\. Paste the text to have all of it read\.$/);
  w.cov("https://wire.example.com/w", "Testco waits for a synthetic grade today");
  const wait = await say("Testco waits for a synthetic grade today");
  assert.deepEqual(wait.ans.map(noTime), ["Zenith had this since #, from wire.example.com. It is not graded yet.", "Saved as z-R4. Matched by its headline. Nothing more to do. You can close this."]);
  const text = await say(`A made-up story sent as a text\n${"Its synthetic words go on for a while. ".repeat(12)}`);
  assert.match(text.ans[1], /^Saved as z-R5\. Read \d+ words of your text\. Nothing/);
  assert.match(text.lines.Article, /It has no link yet\.$/);
  assert.match(text.text, /<summary class="pill">Add the link<\/summary>/);
  const gone = await pfetch(worker, w.env, "/p/api/ask/change", { method: "POST", cookie: await sessionCookie(w.env), origin: ORIGIN, form: { request_id: String(text.id), do: "cancel" } });
  assert.equal(gone.status, 303);
  assert.match((await get(w, `/p/ask?r=${text.id}`)).text, /<b>z-R5 is cancelled\.<\/b>/);
  assert.match((await get(w, "/p/ask")).text, /<span class="s">Cancelled<\/span>/);
  assert.match((await get(w, "/p/ask")).text, /<h2>Needs you<\/h2>[^]*<span class="s me">Needs you<\/span>[^]*<form method="post" action="\/p\/api\/ask" [^]*<h2>Your requests<\/h2>/);
  // The tick box and the one sentence, by ASK_EXTEND.
  for (const [ASK_EXTEND, box, words] of [["off", false, false], ["soon", true, true], ["on", true, false]]) {
    const v = make({ ASK_EXTEND });
    assert.equal(/name="keep_finding"/.test((await get(v, "/p/ask")).text), box, ASK_EXTEND);
    const p = await withWeb({}, () => go(v, { kind: "miss", input: "Synthetic story for another company", keep_finding: "1" }));
    assert.equal(/Finding similar news starts in a few days, and this request is included\./.test(p.text), words, ASK_EXTEND);
  }
  // Requests from before the one form: asked about, and closed kinds.
  const old = await go(w, { kind: "find", input: "A synthetic headline nobody collected" });
  assert.deepEqual(old.ans, ["Not collected.", "Send it again to add it."]);
  w.aux("https://news.example.com/x", "A synthetic story of nine letters", { state: "skipped", reason: "constructor" });
  const left = await go(w, { kind: "find", input: "https://news.example.com/x" });
  assert.deepEqual(left.ans.map(noTime), ["Zenith had this since # and left it out, because its filter took it out.", "Send it again to add it."]);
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
  assert.match(empty.text, /A reason that was typed\nAnother one<[^]*value="77"/, "nothing typed is lost, a second reason from an older page neither");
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
  assert.deepEqual(importsOf("portal-ask.js").sort(), ["ask-mode.js", "ask-paste.js", "et.js", "portal-html.js", "portal-look-add.js", "portal-look-cards.js", "portal-stub.js"]);
  for (const f of ["ask-mode.js", "ask-paste.js"]) assert.deepEqual(importsOf(f), [], f);
  for (const f of readdirSync(SRC).filter((x) => /^portal.*\.js$/.test(x))) assert.ok(!importsOf(f).includes("ask.js"), f);
  assert.equal((await askView({ auth: { ok: false } })).status, 403);
});

test("PA-9: an added article's card says who added it, on both lists", async () => {
  const { sourceLabel } = await import("../worker/src/portal-html.js");
  for (const o of [{}, { role: "media" }, { role: null }, { status: "unknown" }, { status: "private" }]) assert.equal(sourceLabel("ask_added", o), "Added by you");
  assert.notEqual(sourceLabel("ask_added_other"), "Added by you");
  // Its row has a role of its own, which says nothing about the company: no tag.
  const w = world(), a = await send(w.env, { kind: "miss", input: U, ticker: "TST" }, { net: story() });
  assert.doesNotMatch((await view(w, a.request.id)).text, /Counterparty/);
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
    assert.match((await get(w, `/p/ask?r=${first.id}`)).text, /<b>Zenith missed this and is adding it now\.<\/b><p>Saved as z-R1\.[^]*Zenith’s grade: normally by /);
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
    assert.match((await get(w, `/p/ask?r=${first.id}`)).text, /<b>Zenith missed this\.<\/b><p>z-R1 was not graded\.[^]*<b>Not graded\.<\/b> Zenith tried several times and could not grade it\. Send it again to have it tried once more\./);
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
  assert.match(big.text, /The first reason typed\nThe second reason typed<[^]*value="66"/);
  // The plus is closed, and open again after a PDF was refused.
  const fold = (t) => /<details class="plus"( open)?>/.exec(t)[1] ?? "";
  assert.deepEqual([big.text, (await multi(w, "/p/api/ask", { ...typed, want_score: "0", pdf: pdf(100) })).text, (await multi(w, "/p/api/ask", typed)).text, (await get(w, "/p/ask")).text].map(fold), [" open", " open", "", ""]);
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

test("PA-12b: in the newer look several articles just sent open at the start of their message, a changed one at itself", async () => {
  const where = async (look, links) => {
    const w = make(), env = { ...w.env, ...(look ? { LOOK: "on" } : {}) }, cookie = await sessionCookie(env);
    const form = (path, fields) => withWeb({}, async () => (await pfetch(worker, env, path, { method: "POST", cookie, origin: ORIGIN, form: fields })).headers.get("location"));
    return [await form("/p/api/ask", { kind: "miss", send_id: "s1", message: `${links.map((n) => `https://s${n}.example.com/made-up/${n}`).join("\n")}\nWords.` }),
      await form("/p/api/ask/change", { request_id: "1", do: "edit", why: "A better reason", grade_why: "", want_score: "61" })];
  };
  assert.deepEqual(await where(true, [1, 2]), ["/p/ask?r=1&all=1", "/p/ask?r=1"]);
  assert.deepEqual(await where(true, [1]), ["/p/ask?r=1", "/p/ask?r=1"]);
  assert.deepEqual(await where(false, [1, 2]), ["/p/ask?r=1", "/p/ask?r=1"]);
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
  assert.match(no.text, /from 1 to 100[^]*<details open><summary class="pill">Change my grade[^]*Typed again/);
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
      assert.equal(a.lines.Article.includes(words), late);
      w.grade("coverage", w.rows("SELECT id FROM items")[0].id, 20);
      assert.equal((await get(w, `/p/ask?r=${f.id}`)).text.includes(words), late);
      assert.equal(w.rows("SELECT published FROM items")[0].published, published, "the stored date is the page's own");
    });
  }
});

// The page at a stated time, for the made-up covered companies TST and TSU: { text, ans, lines }.
const MIN = 60_000, U = "https://paper.example.com/a", STORY = "Testco wins a made-up port contract";
const story = (o = {}) => web({ [U]: htmlPage({ og: STORY, body: `<p>${"Testco said it won a made-up contract to run a port. ".repeat(10)}</p>`, ...o }) });
async function view(w, r, now = NOW) {
  const { askPage } = await import("../worker/src/ask.js");
  const v = await askView({ env: w.env, auth: { ok: true }, now, url: new URL(`https://zenith.example.com/p/ask${r ? `?r=${r}` : ""}`), tickers: ["TST", "TSU"], grade: null, ask: { page: (o) => askPage(w.env, { ...o, now }) } });
  const text = String(v.body);
  return { text, ans: ansOf(text), lines: linesOf(text) };
}

test("PA-14: clock times", async () => {
  const { clock } = await import("../worker/src/portal-ask.js"), at = (s) => Date.parse(s);
  assert.equal(clock(at("2026-03-18T19:40:00Z"), NOW), "3:40 PM");
  assert.equal(clock(at("2026-03-18T04:05:00Z"), NOW), "12:05 AM");
  assert.equal(clock(at("2026-01-15T17:00:00Z"), at("2026-01-15T17:00:00Z")), "12:00 PM", "winter time");
  assert.equal(clock(at("2026-03-19T04:10:00Z"), NOW), "12:10 AM tomorrow");
  assert.equal(clock(at("2026-03-18T03:59:00Z"), NOW), "11:59 PM yesterday");
  assert.match(clock(at("2026-03-10T16:00:00Z"), NOW), /^12:00 PM on .*10/);

  const w = world({ OWNER_GRADES: "on" }), a = await send(w.env, { kind: "miss", input: U, ticker: "TST", want_score: "85", why: "Ports" }, { net: story(), now: NOW + 2 * MIN });
  const id = a.request.id, line = async (m) => (await view(w, id, NOW + m * MIN)).lines;
  assert.deepEqual(await line(3), { Article: "You said 85. Zenith's grade: normally by 1:05 PM.", Learned: "Normally by 1:15 PM." });
  assert.equal((await line(70)).Article, "You said 85. Zenith's grade: it was due by 1:05 PM, so it is a little late.");
  assert.deepEqual(await line(123), { Article: "You said 85. Grading is running late. Nothing is lost.", Learned: "After Zenith's grade." });
  assert.match((await view(w, null, NOW + 123 * MIN)).text, /Sent 12:02 PM\. Grading is running late\. Nothing is lost\./);
  assert.match((await view(w, null, NOW + 24 * HOUR)).text, /Sent yesterday\./);
  assert.match((await view(w, null, NOW + 9 * 24 * HOUR)).text, /Sent 9 days ago\./);
  // A grade asked for again is due from that moment.
  const row = w.rows("SELECT id FROM items")[0].id;
  w.grade("coverage", row, 72);
  await send(w.env, { kind: "grade", request_id: id }, { now: NOW + 300 * MIN });
  assert.equal((await line(301)).Article, "Zenith 72, you 85 until the new grade is in. New grade: normally by 6:00 PM.");
});

test("PA-15: what was learned, in words", async () => {
  const say = async (env, form = {}, { net = story(), score, then, now = NOW + 5 * MIN } = {}) => {
    const w = world({ OWNER_GRADES: "on", ...env }), a = await send(w.env, { kind: "miss", input: U, ticker: "TST", ...form }, { net });
    const item = w.rows("SELECT id FROM items")[0].id;
    if (score !== undefined) w.grade("coverage", item, score);
    if (then) await then(w, a.request.id, item);
    const v = await view(w, a.request.id, now);
    assert.equal(/>Forget my grade</.test(v.text), Boolean(form.want_score), "the button stands with a grade");
    return v.lines.Learned;
  };
  const G = { want_score: "85" };
  assert.equal(await say({}), "You gave no grade and no reason, so there is nothing to learn from yet.");
  assert.equal(await say({}, { why: "Ports" }), "Your reasons are kept as an example.");
  assert.equal(await say({ ASK_EXAMPLES: "off" }, G), "Saved. Zenith's grader does not use it yet.");
  assert.equal(await say({ ASK_EXAMPLES: "off", OWNER_NUMBER: "alternate" }, G, { score: 75 }), "Saved. Your grader starts using it when your grade-number trial is over.");
  assert.equal(await say({ OWNER_GRADES: "off" }, G), "Not used yet.");
  assert.equal(await say({}, G), "Normally by 1:10 PM.");
  assert.equal(await say({}, G, { score: 60 }), "Normally by 12:10 PM.");
  assert.equal(await say({}, { ...G, input: `${STORY} ${U}` }, { net: web({}), score: 60 }), "Kept as an example. Paste the text and it counts as a correction.");
  assert.equal(await say({ ASK_TEXT: "off" }, { ...G, input: `${STORY} ${U}` }, { net: web({}), score: 60 }), "Kept as an example, because Zenith's grader read only the headline.");
  assert.equal(await say({}, G, { net: story({ published: new Date(NOW - 30 * 24 * HOUR).toISOString() }), score: 60 }), "Kept as an example only, because the article was over three weeks old.");
  // Its grade on the article's card.
  const filed = (label = "too_low", more = async () => {}) => async (w, id, item) => {
    w.env.DB.db.prepare(`INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, note, created_at) VALUES (?1, 'TST', ?2, 85, (SELECT grade_id FROM items WHERE id = ?1), 'x', ?3)`).run(item, label, new Date(NOW).toISOString());
    w.env.DB.exec("UPDATE ask_requests SET label_id = (SELECT MAX(id) FROM feedback)");
    await more(w, id, item);
  };
  assert.equal(await say({ OWNER_NUMBER: "on" }, G, { score: 60, then: filed() }), "Your 85 is used from the next grading run.");
  assert.equal(await say({ OWNER_NUMBER: "on" }, G, { score: 83, then: filed() }), "Kept as an example. Zenith's 83 is close to your 85.");
  assert.equal(await say({ OWNER_NUMBER: "on" }, G, { score: 60, then: filed(), now: NOW + 31 * 24 * HOUR }), "Your 85 was used for 30 days, and that time is over.");
  assert.equal(await say({ OWNER_NUMBER: "on" }, G, { score: 60, then: filed("too_low", async (w, id, item) => {
    w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, note, created_at) VALUES (?1, 'TST', 'too_low', 95, (SELECT grade_id FROM items WHERE id = ?1), 'x', ?2)").run(item, new Date(NOW + MIN).toISOString());
  }) }), "You changed or removed this grade on its card, and the card is what counts.");
  assert.equal(await say({}, G, { score: 60, then: async (w) => { await send(w.env, { kind: "miss", input: U, want_score: "70" }, { net: story(), now: NOW + MIN }); } }), "z-R2 is about the same article and newer, so the grade there counts.");
});

test("PA-16: the search's lines, what stands first, and the PDF check", async () => {
  for (const [ASK_EXTEND, lines] of [["off", ["Article", "Learned"]], ["soon", ["Article", "Learned"]], ["on", ["Article", "Source", "Words", "Learned"]]]) {
    const w = world({ OWNER_GRADES: "on", ASK_EXTEND, COPY_ID: "a00" }), a = await send(w.env, { kind: "miss", input: U, ticker: "TST", want_score: "85", keep_finding: "1" }, { net: story() });
    const v = await view(w, a.request.id, NOW + MIN);
    assert.deepEqual(Object.keys(v.lines), lines, ASK_EXTEND);
    assert.equal(v.ans[1].startsWith("Saved as R1."), true, "a copy shows its short number");
    if (ASK_EXTEND === "on") assert.deepEqual([v.lines.Source, v.lines.Words], ["Looking now, normally by 1:10 PM. It counts from 12:00 PM, when you pressed Send.", "Chosen with the source, normally by 1:10 PM."]);
    const home = (await view(w)).text;
    assert.match(home, /The owner can read what you send\./);
    assert.equal(/Find more like this/.test(home), ASK_EXTEND !== "off");
    assert.equal(/send one article like it\./.test(home), ASK_EXTEND !== "off");
  }
  const { openSearches } = await import("../worker/src/ask-article.js");
  const low = world({ OWNER_GRADES: "on", ASK_EXTEND: "on" });
  await send(low.env, { kind: "miss", input: U, ticker: "TST", want_score: "10", keep_finding: "1" }, { net: story() });
  await openSearches(low.env, NOW);
  const v = await view(low, 1, NOW + MIN);
  assert.equal(v.lines.Source, "You graded this 10, so Zenith is not looking for more like it.");
  assert.match(v.text, /value="find_more">[^]*>Look anyway</);
  // Where the grader does not read sent texts, the page asks for a headline and says so.
  const off = world({ ASK_TEXT: "off" });
  await send(off.env, { kind: "miss", input: "https://locked.example.net/z" }, { net: web({ "https://locked.example.net/z": 403 }) });
  assert.deepEqual((await view(off, 1)).ans, ["locked.example.net does not let Zenith open this page.", "Zenith had not collected this page. Type its headline. A pasted text is saved, but Zenith's grader does not read it yet."]);

  // The script: over the limit, the box is emptied and the reason stands beside it; a second file takes the reason away.
  let change;
  const window = { addEventListener() {} };
  const kids = [], parent = { appendChild: (x) => kids.push(x), querySelector: () => kids[0] ?? null };
  const document = { querySelectorAll: () => [], addEventListener: (_, f) => { change = f; }, createElement: () => ({ setAttribute() {}, remove() { kids.splice(kids.indexOf(this), 1); } }) };
  new Function("document", "window", SHELL.ASK_SCRIPT)(document, window);
  const box = { type: "file", dataset: { mb: "10" }, value: "port.pdf", files: [{ size: 14 * 1024 * 1024 }], parentNode: parent };
  change({ target: box });
  assert.deepEqual([box.value, kids.map((k) => k.textContent)], ["", ["This PDF is 14 MB. The limit is 10 MB. Paste the text or the link instead."]]);
  change({ target: { ...box, value: "b.pdf", files: [{ size: 10 * 1024 * 1024 }] } });
  assert.deepEqual(kids, []);
  change({ target: { type: "text", dataset: {}, parentNode: parent } });
});

test("PA-17: a second request, a request that needs the analyst, and true words", async () => {
  // Another request about an added Coverage article: its own company is chosen, and saved untouched it changes nothing.
  const w = make();
  await withWeb({ [U]: htmlPage({ og: STORY }) }, async () => {
    await go(w, { kind: "miss", send_id: "a", input: U, ticker: "RCAT" });
    const two = await go(w, { kind: "miss", send_id: "b", input: U });
    assert.match(two.text, /<option value="RCAT" selected>/);
    assert.doesNotMatch(two.text, /<option value="other" selected>/);
    const save = await pfetch(worker, w.env, "/p/api/ask/change", { method: "POST", cookie: await sessionCookie(w.env), origin: ORIGIN, form: { request_id: String(two.id), do: "add_to", ticker: "RCAT" } });
    assert.equal(save.status, 303);
  });
  assert.deepEqual([w.rows("SELECT ticker, state FROM items"), w.rows("SELECT id FROM aux_items")], [[{ ticker: "RCAT", state: "pending" }], []]);
  // Why it needs the analyst stays, whatever was changed since.
  const { change } = await import("./helpers/ask.js"), LOCKED = "https://locked.example.net/z", TEXT = `A made-up story sent as a text\n${"Its synthetic words go on for a while. ".repeat(12)}`;
  for (const [env, body, head] of [[{}, { input: LOCKED }, "locked.example.net does not let Zenith open this page."], [{}, { input: "https://x.com/someone/status/1" }, "This is a post."],
    [{}, { pdf: new File(["no such file"], "a.pdf") }, "This file is not a PDF."], [{ ASK_TEXT: "off" }, { input: TEXT }, "Your text is saved, but it has no headline."]]) {
    const v = world(env), a = await send(v.env, { kind: "miss", ...body }, { net: web({ [LOCKED]: 403 }) }), was = (await view(v, a.request.id)).ans;
    assert.equal(was[0], head);
    await change(v.env, a.request.id, "edit", { want_score: "80", why: "Ports" });
    assert.deepEqual((await view(v, a.request.id)).ans, [was[0], `${was[1]} Your 80 is saved for it.`]);
  }
  // Under 40 nothing is looked for, so nothing is promised; the newest grade on the article decides.
  const s = world({ ASK_EXTEND: "soon" }), low = await send(s.env, { kind: "miss", input: U, want_score: "10", keep_finding: "1" }, { net: story() });
  const said = async () => /<p class="hint">(Saved\. [^<]*)<\/p>/.exec((await view(s, low.request.id)).text)[1];
  assert.equal(await said(), "Saved. With a grade under 40, Zenith will not look for more like it.");
  await send(s.env, { kind: "miss", input: U, want_score: "85" }, { net: story(), now: NOW + MIN });
  assert.equal(await said(), "Saved. Finding similar news starts in a few days, and this request is included.");
  // The box asks for an address, because an address is what it takes.
  const t = world({ ASK_EXTEND: "soon" }), alone = await view(t, (await send(t.env, { kind: "miss", input: TEXT })).request.id);
  assert.match(alone.lines.Article, /Add the link, or the website's address, for example example\.com, and Zenith can follow that site\.$/);
  assert.doesNotMatch(alone.text, /website’s name/);
  // A sent text that the grader does not read: the page says that, and no number of words, also for an article Zenith collected.
  const o = world({ ASK_TEXT: "off" }); o.grade("coverage", o.cov(U, STORY), 72);
  const mine = await view(o, (await send(o.env, { kind: "miss", input: `${TEXT}\n${U}` })).request.id);
  assert.match(mine.lines.Article, /Your text is saved, but Zenith's grader does not read sent texts yet\./);
  assert.doesNotMatch(mine.text, /Read \d+ word/);
});

test("PA-18: on the headline only", async () => {
  const { change } = await import("./helpers/ask.js"), { settleAsk } = await import("../worker/src/ask.js"), TEXT = `${STORY}\n${"Its synthetic words go on for a while. ".repeat(12)}`;
  const ONLY = /Graded on the headline only\./, PASTE = /Paste the text (?:or attach the PDF )?to have all of it read\./;
  // Request 1 adds the article by its headline. Request 2 brings the text, and Zenith grades it again.
  const w = world(), net = web({ [U]: 403 }), one = await send(w.env, { kind: "miss", send_id: "a", input: `${STORY} ${U}`, ticker: "TST", want_score: "90" }, { net }), at = async (id = 1) => (await view(w, id)).lines.Article;
  assert.match(await at(), /Zenith has only its headline\. Paste the text/);
  w.grade("coverage", one.item.item_id, 50); await settleAsk(w.env, NOW);
  assert.match(await at(), ONLY); assert.match(await at(), PASTE);
  await send(w.env, { kind: "miss", send_id: "b", input: `${TEXT}\n${U}` }, { net, now: NOW + MIN });
  for (const id of [1, 2]) assert.doesNotMatch(await at(id), /headline/);
  w.grade("coverage", one.item.item_id, 70); await settleAsk(w.env, NOW);
  assert.equal(await at(), "Zenith 70, you 90");
  assert.doesNotMatch((await view(w, 1)).text, PASTE);
  // An article Zenith collected: by what was read of it, and by whether the grader opened the page itself.
  for (const [excerpt, status, opened, words] of [[null, null, 0, ". Graded on the headline only. Paste the text to have all of it read."], ["A made-up teaser.", "feed_summary", 0, ". Graded on the headline and a short summary only. Paste the text to have all of it read."],
    ["A made-up text.", "ok", 0, ""], [null, null, 1, ""]]) {
    const v = world(), id = v.cov(U, STORY); v.grade("coverage", id, 61, { opened });
    v.env.DB.db.prepare("UPDATE items SET excerpt = ?, excerpt_status = ?").run(excerpt, status);
    const a = await send(v.env, { kind: "miss", input: U, want_score: "80" }, { net: story() }), p = await view(v, a.request.id);
    assert.equal(p.lines.Article, `Zenith 61, you 80${words}`);
    assert.equal(p.text.match(/>Paste the text</g).length, 1, "one button for it, wherever it stands");
  }
  // One that waits may still have its page read, so nothing is said of it yet.
  const u = world(); u.cov(U, STORY);
  assert.doesNotMatch((await view(u, (await send(u.env, { kind: "miss", input: U }, { net: story() })).request.id)).lines.Article, /headline/);
});

test("PA-19: the switches of the main Zenith", async () => {
  const MAIN = { ASK_TEXT: "off", ASK_EXAMPLES: "off", ASK_EXTEND: "off", OWNER_GRADES: "on", OWNER_NUMBER: "alternate" };
  const NEVER = /Find more like|similar news|follow that site|have all of it read|send one article like it|working day|Paste the article’s text, or/;
  const w = world(MAIN), G = { want_score: "85", why: "Ports" }, home = (await view(w)).text;
  assert.doesNotMatch(home, NEVER);
  assert.match(home, /A pasted text, or a PDF’s text, is saved, but Zenith’s grader does not read it yet\./);
  assert.match(home, /added by hand\. Nothing adds it by itself yet\./);
  const TRIAL = "Saved. Your grader starts using it when your grade-number trial is over.", NOT = "Saved. Zenith's grader does not use it yet.";
  const say = async (body, { net = story(), score, then } = {}) => {
    const v = world(MAIN), a = await send(v.env, { kind: "miss", input: U, ticker: "TST", ...body }, { net });
    if (score !== undefined) v.grade("coverage", a.item.item_id, score);
    const p = await view(v, a.request.id);
    assert.doesNotMatch(p.text, NEVER);
    return p.lines.Learned;
  };
  assert.equal(await say(G), NOT, "nothing is promised before Zenith's grade is in");
  assert.equal(await say(G, { score: 75 }), TRIAL);
  for (const [mine, score] of [["85", 60], ["72", 60], ["25", 10]]) assert.equal(await say({ want_score: mine }, { score }), NOT, `${mine} and ${score}: a lesson only if the trial ends with the number on`);
  // What is never filed, or never listed, is not promised. With the examples on, the same request says why.
  const both = async (v, id) => [(await view(v, id)).lines.Learned, (await view({ env: { ...v.env, ASK_EXAMPLES: "on" } }, id)).lines.Learned];
  const CARD = "You changed or removed this grade on its card, and the card is what counts.", NEWER = "z-R2 is about the same article and newer, so the grade there counts.";
  const card = world(MAIN), a = await send(card.env, { kind: "miss", input: U, ticker: "TST", ...G }, { net: story() });
  card.grade("coverage", a.item.item_id, 75);
  assert.equal((await view(card, 1)).lines.Learned, TRIAL);
  card.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, created_at) VALUES (?1, 'TST', 'low', 55, (SELECT grade_id FROM items WHERE id = ?1), ?2)").run(a.item.item_id, new Date(NOW + MIN).toISOString());
  assert.deepEqual(await both(card, 1), [CARD, CARD]);
  const twice = world(MAIN), b = await send(twice.env, { kind: "miss", send_id: "a", input: U, ticker: "TST", ...G }, { net: story() });
  twice.grade("coverage", b.item.item_id, 75);
  await send(twice.env, { kind: "miss", send_id: "b", input: U, want_score: "62" }, { net: story(), now: NOW + MIN });
  assert.deepEqual([await both(twice, 1), (await view(twice, 2)).lines.Learned], [[NEWER, NEWER], TRIAL]);
  for (const [mine, score] of [["70", 62], ["62", 60], ["25", 20]]) assert.equal(await say({ want_score: mine }, { score }), NOT, `${mine} and ${score}: close, so no lesson`);
  assert.equal(await say({ ...G, input: `${STORY} ${U}` }, { net: web({ [U]: 402 }) }), NOT, "a paid page, before its grade");
  assert.equal(await say({ why: "Ports" }, { score: 60 }), NOT, "only a grade is filed");
  assert.equal(await say({ ...G, input: `${STORY} ${U}` }, { net: web({}), score: 60 }), NOT, "and not one on a headline");
  // A text beside a page that Zenith read: the page's words are the ones that were read.
  const t = world(MAIN); await send(t.env, { kind: "miss", input: `${STORY}\n${"Its synthetic words go on for a while. ".repeat(12)}\n${U}` }, { net: story() });
  assert.match((await view(t, 1)).ans[1], /^Saved as z-R1\. Read 1\d\d words of its page\. Nothing/);
  assert.doesNotMatch((await view(t, 1)).text, /only its headline/);
  // A PDF is not stored, so the page does not say that it is; a post asks for the link behind it.
  const bad = () => new File(["no such file"], "a.pdf"), KEPT = /The PDF itself is not kept; your reasons and grade are\./, LOST = /Nothing you sent is lost/;
  for (const [body, net, ans, kept] of [[{ pdf: bad() }, web({}), ["This file is not a PDF.", "Add its link, or type its headline. A pasted text is saved, but Zenith's grader does not read it yet. Your 85 is saved for it."], KEPT],
    [{ input: U, pdf: bad() }, web({ [U]: 403 }), ["This file is not a PDF. paper.example.com does not let Zenith open this page.", "Zenith had not collected this page. Type its headline. A pasted text is saved, but Zenith's grader does not read it yet. Your 85 is saved for it."], KEPT],
    [{ input: "https://x.com/someone/status/1" }, web({}), ["This is a post.", "Add the link behind it, or type its headline. A pasted text is saved, but Zenith's grader does not read it yet. Your 85 is saved for it."], LOST]]) {
    const v = world(MAIN); await send(v.env, { kind: "miss", ...G, ...body }, { net });
    const p = await view(v, 1);
    assert.deepEqual(p.ans, ans);
    for (const words of [KEPT, LOST]) assert.equal(words.test(p.text), words === kept);
  }
  // Nothing of an unreadable PDF is kept, also after a link that fails too: the page never says that its text is.
  const { change } = await import("./helpers/ask.js");
  for (const first of [{ pdf: bad() }, { input: U, pdf: bad() }]) {
    const v = world(MAIN), locked = web({ [U]: 403 }); await send(v.env, { kind: "miss", ...G, ...first }, { net: locked });
    await change(v.env, 1, "add_to", { link: U }, { net: locked });
    const text = (await view(v, 1)).text;
    assert.equal(v.rows("SELECT * FROM ask_texts").length, 0);
    assert.match(text, KEPT); assert.doesNotMatch(text, /PDF’s text is kept/);
  }
  const link = world(MAIN); await send(link.env, { kind: "miss", ...G, input: U, pdf: bad() }, { net: story() });
  assert.match((await view(link, 1)).ans[1], / This file is not a PDF\. Zenith went on without it\./);
  const list = await send(w.env, { kind: "list", input: "A made-up company" });
  assert.equal((await view(w, list.request.id)).ans[1], "It is saved, and added by hand. Nothing adds it by itself yet. You asked for: A made-up company");
  // A collected article: no button for a text that the grader would not read.
  const c = world(MAIN); c.grade("coverage", c.cov(U, STORY), 61);
  assert.doesNotMatch((await view(c, (await send(c.env, { kind: "miss", input: U })).request.id)).text, />Paste the text</);
  // In an analyst's copy the texts are read and the company requests are looked after.
  assert.match((await view(world({ COPY_ID: "a00" }))).text, /Paste the article’s text[^]*Normally within one working day\./);
});

test("PA-20: the form", async () => {
  const { change } = await import("./helpers/ask.js");
  const w = world({ ASK_EXTEND: "soon" }), home = (await view(w)).text, places = ['class="msg"', 'name="message"', 'class="plus"', 'name="input"', "Attach a PDF", 'name="pdf"', 'name="want_score"', 'class="scale" hidden', "Find more like this", "Only the article is needed.", ">Send</button>"].map((s) => home.indexOf(s));
  assert.ok(places.every((x, i) => x > (places[i - 1] ?? -1)), JSON.stringify(places));
  assert.doesNotMatch(home, /name="why"|grade_why|Why does it matter|Why that grade|Why do you want|vs Claude|Claude has not graded/);
  assert.equal(home.split(">Your grade, 1 to 100<").length, 2);
  // An older request with two reasons: both are shown, and a change of the first or of the grade leaves the second.
  const a = await send(w.env, { kind: "miss", input: U, ticker: "TST", why: "Ports", grade_why: "A <new> buyer", want_score: "85" }, { net: story() }), id = a.request.id;
  const old = (await view(w, id)).text;
  assert.match(old, /name="why"[^>]*>Ports<\/textarea><\/label>\n<p class="hint">Also saved, about your grade: “A &lt;new&gt; buyer”<\/p>/);
  assert.match(old, /name="want_score"[^>]*value="85"/);
  assert.doesNotMatch(old, /name="grade_why"/);
  await change(w.env, id, "edit", { why: "Harbours", want_score: "" });
  assert.deepEqual(w.rows("SELECT why, want_score, grade_why FROM ask_requests"), [{ why: "Harbours", want_score: null, grade_why: "A <new> buyer" }]);
});

test("PA-21: grades are filed, and no example is shown", async () => {
  const say = async (env, form, { net = story(), score, label } = {}) => {
    const w = world({ OWNER_GRADES: "on", ASK_EXAMPLES: "file", ...env }), a = await send(w.env, { kind: "miss", input: U, ticker: "TST", ...form }, { net }), item = a.item.item_id;
    if (score !== undefined) w.grade("coverage", item, score);
    if (label) { w.env.DB.db.prepare("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, created_at) VALUES (?1, 'TST', ?2, 85, (SELECT grade_id FROM items WHERE id = ?1), ?3)").run(item, label, new Date(NOW).toISOString()); w.env.DB.exec("UPDATE ask_requests SET label_id = (SELECT MAX(id) FROM feedback)"); }
    const { text, lines } = await view(w, a.request.id, NOW + 5 * MIN);
    assert.doesNotMatch(text, /as an example/);
    return lines.Learned;
  };
  const G = { want_score: "85" }, HEAD = { ...G, input: `${STORY} ${U}` };
  assert.equal(await say({}, {}), "You gave no grade and no reason, so there is nothing to learn from yet.");
  assert.equal(await say({}, { why: "Ports" }), "Saved. Zenith's grader does not use it yet.");
  assert.equal(await say({}, G), "Normally by 1:10 PM.");
  assert.equal(await say({}, G, { score: 60 }), "Normally by 12:10 PM.");
  assert.equal(await say({}, HEAD, { net: web({}), score: 60 }), "Saved, but not used yet. Paste the text and it counts as a correction.");
  assert.equal(await say({ ASK_TEXT: "off" }, HEAD, { net: web({}), score: 60 }), "Saved, but not used, because Zenith's grader read only the headline.");
  assert.equal(await say({}, G, { net: story({ published: new Date(NOW - 30 * 24 * HOUR).toISOString() }), score: 60 }), "Saved, but not used, because the article was over three weeks old.");
  assert.equal(await say({}, G, { score: 60, label: "too_low" }), "Your 85 is used from the next grading run.");
  assert.equal(await say({ OWNER_NUMBER: "on" }, G, { score: 83, label: "too_low" }), "Saved. Zenith's 83 is close to your 85, so there is nothing to correct.");
  assert.equal(await say({}, G, { score: 85, label: "medium" }), "Saved. Zenith's 85 is in the same range as your 85, so there is nothing to correct.");
});

test("PA-22: the message form", async () => {
  const w = make({ ASK_EXTEND: "soon" }), M = "Testco’s first <port> order.\nI would rate this 87.";
  const box = (t, name) => new RegExp(`<textarea name="${name}"[^>]*>([^<]*)</textarea>`).exec(t)[1], plus = (t) => /<details class="plus"( open)?>/.exec(t)[1] ?? "";
  const no = await post(w, { kind: "miss", send_id: "s1", message: M, input: "", want_score: "87" });
  assert.equal(no.status, 400);
  assert.match(no.text, /<b>Not saved\.<\/b><p>Add the article&#39;s link, or paste its text under \+\.<\/p>/);
  assert.deepEqual([box(no.text, "message"), box(no.text, "input"), plus(no.text)], [M.replace("<port>", "&lt;port&gt;"), "", ""]);
  assert.match(no.text, /name="want_score"[^>]*value="87"/);
  assert.match(no.text, /name="send_id" value="s1"/);
  assert.doesNotMatch(no.text, /name="keep_finding" value="1" checked/, "a tick that was taken off stays off");
  // Refused with a text under the plus: the plus is open.
  const long = await post(w, { kind: "miss", message: `${U} ${"r".repeat(481)}`, input: "A made-up headline here", keep_finding: "1" });
  assert.match(long.text, /The reason is over 480 characters\./);
  assert.deepEqual([box(long.text, "input"), plus(long.text), box(long.text, "message").length], ["A made-up headline here", " open", U.length + 482]);
  assert.match(long.text, /name="keep_finding" value="1" checked/);
  assert.match((await post(w, { kind: "miss", message: "", input: "" })).text, /Add the article&#39;s link, or paste its text under \+\./);
  // A page from before the message, refused: its link and its two reasons are all there, and sent again they are one request.
  const old = await post(w, { kind: "miss", input: U, why: "Ports", grade_why: "New buyer", want_score: "0" });
  assert.deepEqual([box(old.text, "message"), box(old.text, "input"), plus(old.text)], [`${U}\nPorts\nNew buyer`, "", ""]);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_requests")[0].n, 0);
  await withWeb({ [U]: htmlPage({ og: STORY }) }, () => go(w, { kind: "miss", message: `${U}\r\nPorts\r\nNew buyer`, input: "" }));
  assert.deepEqual(w.rows("SELECT url, why, title FROM ask_requests"), [{ url: U, why: "Ports\nNew buyer", title: STORY }]);
  // Its article stays the article when a reason holds another link; its headline and its text go under the plus.
  const two = await post(w, { kind: "miss", input: `A made-up headline here ${U}`, why: "Bigger than https://other.example.org/older-story", want_score: "0" });
  assert.deepEqual([box(two.text, "message"), box(two.text, "input"), plus(two.text)], [`${U}\nBigger than https://other.example.org/older-story`, "A made-up headline here", " open"]);
  const LONG = `A made-up story\n${"Its synthetic words go on. ".repeat(20)}`.trim(), txt = await post(w, { kind: "miss", input: `${LONG}\n${U}`, why: "Ports", want_score: "0" });
  assert.deepEqual([box(txt.text, "message"), box(txt.text, "input")], [`${U}\nPorts`, LONG]);
  // The plus has its name for a screen reader too, and one line there says what the words did to the scale.
  assert.match(two.text, /<summary><span class="pl">\+<\/span>/);
  assert.match(two.text, /<p class="say" role="status"><\/p><\/div>/);
  // The tick box: ticked at first, and it promises to ask. Without the search there is none.
  const home = (await view(w)).text;
  assert.match(home, /name="keep_finding" value="1" checked><span>Find more like this<\/span><small>Zenith looks for places with similar news, and asks you before it follows one\.<\/small>/);
  assert.doesNotMatch(home, /follows the best one|<textarea name="message"[^>]*maxlength/);
  assert.doesNotMatch((await view(world({ ASK_EXTEND: "off" }))).text, /keep_finding|similar news/);
});

test("PA-23: the answer as a conversation", async () => {
  const { settleAsk } = await import("../worker/src/ask.js");
  const M = `See <b> ${U}?utm_source=mail, a first.\nI would rate this 87.`, story = () => web({ [`${U}?utm_source=mail`]: htmlPage({ og: STORY, body: `<p>${"Testco said it won a made-up contract to run a port. ".repeat(10)}</p>` }) });
  const SENT = `See <b> <a href="${U}?utm_source=mail" title="${U}?utm_source=mail" target="_blank" rel="noopener noreferrer">paper.example.com/a</a>, a first.\nI would rate this 87.`.replace("<b>", "&lt;b&gt;");
  const sentOf = (t) => /<div class="sent" role="group" aria-label="Your message"><p>([^]*?)<\/p>(?:<small>([^<]*)<\/small>)?<\/div>/.exec(t)?.slice(1);
  const say = async (w, body, { net = story(), now = NOW } = {}) => { const a = await send(w.env, { kind: "miss", message: M, ...body }, { net, now }), v = await view(w, a.request.id, NOW + 5 * MIN); return { ...v, a, sent: sentOf(v.text) }; };
  // Missed, then graded.
  const w = world(), miss = await say(w, {});
  assert.deepEqual(miss.sent, [SENT, undefined]);
  assert.ok(miss.text.indexOf('class="sent"') < miss.text.indexOf('class="ans"'));
  assert.deepEqual(miss.ans, ["Zenith missed this and is adding it now.", "Saved as z-R1. Read 116 words. Nothing more to do. You can close this."]);
  w.grade(miss.a.item.pipeline, miss.a.item.item_id, 71); await settleAsk(w.env, NOW);
  assert.deepEqual((await view(w, 1)).ans, ["Zenith missed this, and has added it.", "z-R1 is graded. Read 116 words."]);
  // Had it: graded, waiting, and one the analyst sent before.
  const g = world(); g.grade("coverage", g.cov(U, STORY), 72);
  assert.deepEqual((await say(g, {})).ans, ["Zenith had this since 7:00 AM, from paper.example.com, graded 72.", "Saved as z-R1."]);
  const q = world(); q.cov(U, STORY, { seen: new Date(NOW - 30 * HOUR).toISOString() });
  assert.deepEqual((await say(q, {})).ans, ["Zenith had this since 6:00 AM yesterday, from paper.example.com. It is not graded yet.", "Saved as z-R1. Nothing more to do. You can close this."]);
  assert.equal((await say(w, { send_id: "again" }, { now: NOW + MIN })).ans[0], "Zenith had this since 12:00 PM, when you added it, graded 71.");
  // Had it and left it out, with the reason; collected and kept by neither list; an unknown reason.
  const stale = world(); stale.cov(U, STORY, { state: "skipped", reason: "stale_on_arrival" });
  const left = await say(stale, {});
  assert.deepEqual(left.ans, ["Zenith had this since 7:00 AM and left it out: an old story.", "It was already old when Zenith first saw it. Zenith is adding it now. Saved as z-R1. Read 116 words. Nothing more to do. You can close this."]);
  stale.grade(left.a.item.pipeline, left.a.item.item_id, 55); await settleAsk(stale.env, NOW);
  assert.match((await view(stale, 1)).ans[1], /Zenith added it when you sent it\. z-R1 is graded\./);
  const none = world(); none.news(U, STORY); none.cursors(1000);
  assert.equal((await say(none, {})).ans[0], "Zenith had this since 7:00 AM and left it out, because its filter took it out.");
  const later = world(); later.news(U, STORY); later.cursors(0);
  assert.equal((await say(later, {})).ans[0], "Zenith had this since 7:00 AM. It is not graded yet.");
  // Still reading, and what it needs: the message stands above both.
  const r = world(); await say(r, {}); r.env.DB.exec("UPDATE ask_requests SET read_state = 'reading'");
  const reading = await view(r, 1);
  assert.deepEqual([reading.ans, sentOf(reading.text)[0]], [["Still reading it.", "Saved as z-R1. Nothing more to do. You can close this."], SENT]);
  const shut = await say(world(), {}, { net: web({ [`${U}?utm_source=mail`]: 403 }) });
  assert.deepEqual([shut.ans[0], shut.sent[0]], ["paper.example.com does not let Zenith open this page.", SENT]);
  // What came with it. The message is shown as it was sent, also after the reason was changed.
  const { change } = await import("./helpers/ask.js"), t = world(), TEXT = `A made-up story\n${"Its synthetic words go on for a while. ".repeat(12)}`;
  assert.deepEqual((await say(t, { message: "First port order", input: TEXT })).sent, ["First port order", "With the article’s text"]);
  // What stood under the plus and was no text is shown too, and a link that ends in a bracket is whole.
  const B = "https://paper.example.com/wiki/Crane_(machine)", side = await say(world(), { message: `${B} first`, input: "Crane deal" }, { net: web({ [B]: htmlPage({ og: STORY }) }) });
  assert.deepEqual(side.sent, [`<a href="${B}" title="${B}" target="_blank" rel="noopener noreferrer">paper.example.com/…/Crane_(mach…</a> first`, "Under +: Crane deal"]);
  await change(t.env, 1, "edit", { why: "Another reason" });
  assert.equal(sentOf((await view(t, 1)).text)[0], "First port order");
  assert.deepEqual((await say(world(), { pdf: new File(["no such file"], "a<b>.pdf") })).sent[1], "With the PDF a&lt;b&gt;.pdf");
  // A request from an older page shows its parts, and a very long address is short.
  const o = world(), LONG = `https://paper.example.com/${"long-".repeat(20)}end`;
  await send(o.env, { kind: "miss", input: LONG, why: "Ports", grade_why: "New buyer" }, { net: web({}) });
  assert.match(sentOf((await view(o, 1)).text)[0], /^<a href="[^"]*long-end"[^>]*>paper\.example\.com\/long-[a-z-]*…<\/a>\nPorts\nNew buyer$/);
  assert.equal(sentOf((await view(o, (await send(o.env, { kind: "list", input: "A made-up company" })).request.id)).text), undefined);
});
