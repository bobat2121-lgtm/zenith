// A private copy that is not ready says so on every page (copy-setup.js, portal-notice.js), before and after its ticks and
// its brief hours ran, and says nothing of a Zenith that runs: no grader that is down, no time a grade is due, no company
// that is quiet. A copy with its list and the main Zenith never say it. Made-up copy a00 (test/fixtures/copies).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { lookSite, NOW } from "./helpers/look-site.js";
import { builtCopy, copyDbs, dropTemp, FAKE_TOKENS, loadBuilt, varsOf, WORKERS } from "./helpers/copies.js";
import { feedEnv, binding } from "./helpers/feed.js";
import { caught, ctxOf, vapidKeys } from "./helpers/isolation.js";

hookJsonImports();
after(dropTemp);
const ORIGIN = `https://${WORKERS.a00}.example.workers.dev`;
const PAGES = ["/p/coverage", "/p/coverage?mode=latest", "/p/aux", "/p/aux?mode=latest", "/p/today", "/p/today?range=7d", "/p/brief", "/p/c", "/p/competitors", "/p/industry", "/p/rare", "/p/search", "/p/archive", "/p/alerts", "/p/ask"];
const LINE = "This Zenith is being set up. Its list of companies and sources is not in yet, so no news is collected and nothing is graded. News starts to come in once the list is in.";
// What is only true of a Zenith that runs.
const UNTRUE = /Grader (?:down|late|ok)|never seen|runs every \d+ min|runs hourly|running late|grading…|normally by|daily budget|Every covered name|company sheets|from these companies|each weekday from/i;
const wordsOf = (html) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, "\n").replace(/\s+/g, " ");

async function copy(empty) {
  const b = await builtCopy("a00", { empty }), { worker, imp } = await loadBuilt(b.dir);
  const env = { ...varsOf(b.dir), ...FAKE_TOKENS, ...copyDbs("a00"), ...await vapidKeys(), PUSH_ENABLED: "1", FEED: binding(feedEnv(), "a00"), FEED_TOKEN: "not-the-copys-own-token-for-the-feed-00000" };
  const { mintSession } = await imp("portal-auth.js");
  const go = async (fn) => { const ctx = ctxOf(); return (await caught(async () => { const r = await fn(ctx); await ctx.settled(); return r; })).out; };
  const get = async (path) => { const cookie = `__Host-zp=${await mintSession(env)}`; return go((ctx) => worker.fetch(new Request(ORIGIN + path, { headers: { cookie } }), env, ctx)); };
  const post = async (path, body) => { const cookie = `__Host-zp=${await mintSession(env)}`; return go((ctx) => worker.fetch(new Request(ORIGIN + path, { method: "POST", body: new URLSearchParams(body), headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" } }), env, ctx)); };
  const cron = (at, name = "* * * * *") => go((ctx) => worker.scheduled({ cron: name, scheduledTime: at }, env, ctx));
  return { env, get, post, cron };
}

test("an empty copy: every page says that it is being set up and nothing that is only true of a running Zenith, also after its ticks and briefs", async (t) => {
  const at = Date.UTC(2026, 0, 7, 12, 1); // 07:01 in New York, a Wednesday: the hour a brief is stored
  t.mock.timers.enable({ apis: ["Date"], now: at });
  const c = await copy(true);
  const look = async (when, paths = PAGES) => {
    for (const path of paths) {
      const r = await c.get(path), html = await r.text(), words = wordsOf(html);
      assert.equal(r.status, 200, `${when} ${path}`);
      assert.equal(html.match(/data-setup="list"/g)?.length, 1, `${when} ${path}`);
      assert.ok(words.includes(LINE), path);
      assert.doesNotMatch(words, UNTRUE, `${when} ${path}: ${words.match(UNTRUE)?.[0]}`);
    }
  };
  await look("new");
  assert.equal((await c.post("/p/api/ask", { kind: "miss", message: "https://news.example.com/port-robots The port's first robots. I would rate this 75.", input: "Example port orders robots\n\nThe port bought four robots." })).status, 303);
  for (let i = 0; i < 5; i++) await c.cron(at + i * 60_000);
  assert.equal(c.env.DB.rows("SELECT status FROM brief_days")[0]?.status, "ok", "a brief was stored");
  await look("ticks", [...PAGES, "/p/ask?r=1"]);
  t.mock.timers.setTime(at + 5 * 3_600_000); // hours later nothing is late
  await look("later", ["/p/today", "/p/ask", "/p/ask?r=1", "/p/aux?mode=latest"]);
  assert.match(wordsOf(await (await c.get("/p/ask?r=1")).text()), /Saved\. It is graded once your list is in\./);
  assert.match(wordsOf(await (await c.get("/p/aux?mode=latest")).text()), /not graded yet/, "the article sent is there");
  // The stored brief itself stays one tap away.
  const day = await (await c.get("/p/brief?day=2026-01-07")).text();
  assert.match(day, /Morning brief/);
});

test("a copy with its list: its pages say only that its sources are not connected, until the feed has named one", async () => {
  const c = await copy(false);
  for (const path of PAGES) {
    const html = await (await c.get(path)).text(), words = wordsOf(html);
    assert.match(html, /data-setup="sources"/, path);
    assert.match(words, /Its sources are not connected yet, so no news is collected\./, path);
    assert.doesNotMatch(words, /never seen|runs hourly|from these companies/, path);
  }
  const at = new Date(Date.now() - 3 * 3_600_000).toISOString();
  c.env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES ('run-1', ?1, ?1)").run(at);
  assert.match(await (await c.get("/p/today")).text(), /data-grader="(?!setup)/, "a grader that was seen is told as it is");
  c.env.NEWS.exec("INSERT INTO mirror_sources (source_key, position, lane, status, start_at, subscribed_at) VALUES ('src_000000000001', 0, 'coverage', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  for (const path of PAGES) assert.doesNotMatch(await (await c.get(path)).text(), /data-setup/, path);
  c.env.NEWS.exec("DELETE FROM mirror_sources");
  assert.doesNotMatch(await (await c.get("/p/today")).text(), /data-setup/, "read once an isolate");
});

test("a copy whose sources are connected and whose grader never ran: no page calls it down or late or names an hour, until it runs", async (t) => {
  const at = Date.UTC(2026, 0, 7, 15, 1);
  t.mock.timers.enable({ apis: ["Date"], now: at });
  const c = await copy(false);
  c.env.NEWS.exec("INSERT INTO mirror_sources (source_key, position, lane, status, start_at, subscribed_at) VALUES ('src_000000000001', 0, 'coverage', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  assert.equal((await c.post("/p/api/ask", { kind: "miss", message: "https://news.example.com/port-robots The port's first robots. I would rate this 75.", input: "Example port orders robots\n\nThe port bought four robots." })).status, 303);
  const late = /Grader (?:down|late|ok)|never seen|runs every \d+ min|runs hourly|running late|grading…|normally by|a little late|daily budget/i;
  for (const hours of [0, 5]) {
    t.mock.timers.setTime(at + hours * 3_600_000);
    for (const path of [...PAGES, "/p/ask?r=1"]) {
      const html = await (await c.get(path)).text(), words = wordsOf(html);
      assert.doesNotMatch(html, /data-setup/, path);
      assert.doesNotMatch(words, late, `${hours} ${path}: ${words.match(late)?.[0]}`);
    }
  }
  assert.match(wordsOf(await (await c.get("/p/today")).text()), /Not grading yet: the grader has not run for the first time\. \d+ waiting for a grade/);
  assert.match(wordsOf(await (await c.get("/p/ask?r=1")).text()), /Saved\. It is graded once grading starts here\./);
  assert.match(wordsOf(await (await c.get("/p/aux?mode=latest")).text()), /not graded yet/);
  // Its first run: from here on the grader is told as anywhere, also when it stops.
  c.env.DB.db.prepare("INSERT INTO runs (id, started_at, last_seen_at) VALUES ('run-1', ?1, ?1)").run(new Date(at).toISOString());
  assert.match(wordsOf(await (await c.get("/p/today")).text()), /Grader (?:late|down) · last seen 300 min ago/);
  assert.match(wordsOf(await (await c.get("/p/coverage")).text()), /The grader routine runs hourly/);
  assert.match(wordsOf(await (await c.get("/p/ask?r=1")).text()), /Grading is running late/);
});

test("signed out, an empty copy says nothing of its state", async () => {
  const c = await copy(true);
  const { worker } = await loadBuilt((await builtCopy("a00", { empty: true })).dir);
  const { out } = await caught(() => worker.fetch(new Request(`${ORIGIN}/p/login`), c.env, ctxOf()));
  assert.equal(out.status, 200);
  assert.doesNotMatch(await out.text(), /being set up/);
});

test("the main Zenith is never asked and never says it, with a rubric or without", async (t) => {
  const { idleState, setupState } = await import("../worker/src/copy-setup.js");
  const no = { prepare: () => assert.fail("read") };
  assert.equal(await setupState({ NEWS: no, DB: no }, [], false), null);
  assert.equal(await setupState({ COPY_ID: "a00", NEWS: no, DB: no }, ["TST"], false), "list");
  assert.equal(await setupState({ COPY_ID: "a00", NEWS: no, DB: no }, [], true), "list");
  assert.equal(await setupState({ COPY_ID: "a00", NEWS: { prepare: () => { throw new Error("no such table"); } }, DB: no }, ["TST"], true), null, "unknown: nothing is said");
  assert.equal(await idleState({ NEWS: no, DB: no }, null), null);
  assert.equal(await idleState({ COPY_ID: "a00", DB: no }, "list"), "list");
  assert.equal(await idleState({ COPY_ID: "a00", DB: { prepare: () => { throw new Error("no such table"); } } }, null), null, "unknown: the grader is told as anywhere");
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const main = lookSite((await import("../worker/src/index.js")).default, { LOOK: "on" });
  for (const path of Object.values(main.pages)) assert.doesNotMatch((await main.get(path)).text, /class="nt|being set up/, path);
});
