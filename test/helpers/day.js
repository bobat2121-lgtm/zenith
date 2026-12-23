// One made-up day of a Zenith, always the same: news, ticks of both kinds, sent articles, their changes, grades, and every page
// and route that shows them. Two Workers that are given the same databases can be compared by what comes back. Exports only.
import { mock } from "node:test";
import { page, web } from "./ask.js";
import { DAY, iso, quiet, tap } from "./feed.js";
import { ORIGIN, TOKENS, pfetch, sessionCookie, stripNonce } from "./portal.js";

export const START = Date.parse("2026-03-18T15:00:00.000Z");
const MIN = 60_000, CURSORS = "INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'), ('aux_rv_cursor', 'done')";
const LINK = "https://daily.example.com/markets/crane/", LONG = "The harbour paid for a made-up crane. ".repeat(14);
const SITES = { "https://daily.example.com/robots.txt": "User-agent: *", [LINK]: page({ title: "Made-up harbour orders a robot crane today", body: `<link rel="alternate" type="application/rss+xml" href="/feed/"><p>${LONG}</p>` }) };
const PAGES = ["/p/coverage", "/p/aux", "/p/today", "/p/search?q=crane", "/p/archive", "/p/ask", "/p/ask?r=1", "/p/ask?r=2", "/p/ask?r=3", "/p/item?kind=coverage&id=1", "/p/item?kind=aux&id=2", "/p/c",
  "/p/c/RCAT", "/p/competitors", "/p/industry", "/p/rare", "/p/brief"];
const ROUTES = ["/v1/ask", "/v1/labels", "/v1/aux/labels", "/v1/feed", "/v1/aux/feed", "/v1/left-out", "/v1/left-out?kind=aux", "/v1/source-yield", "/v1/rare", "/v1/ops", "/v1/brief"];

const seen = (r) => [r.status, r.headers.get("location"), stripNonce(r.text, r.headers)];
// env: the Zenith's settings and its { DB, NEWS }. news: rows for NEWS (own true: the copy's mirror gets them from its feed
// instead). -> { answers, statements, asked, lines, tables }
export async function day(worker, env, { news = [], own = false } = {}) {
  let n = 0, now = START;
  const answers = [], lines = [], real = globalThis.fetch, net = web(SITES), waits = [];
  const DB = tap(env.DB), NEWS = tap(env.NEWS), e = { MINUTE_TICK: "on", ...TOKENS, ...env, DB, NEWS };
  const ctx = { waitUntil: (p) => waits.push(p), passThroughOnException() {} };
  const settle = async () => { while (waits.length) await waits.shift(); };
  mock.timers.enable({ apis: ["Date"], now });
  const at = (ms) => { now = START + ms; mock.timers.setTime(now); };
  mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  globalThis.fetch = net.fetchImpl;
  const did = async (what, fn) => { const r = await quiet(fn); await quiet(settle).then((s) => lines.push(...s.lines)); lines.push(...r.lines); answers.push([what, r.out]); return r.out; };
  const tick = (ms) => { at(ms); return did(`tick ${ms / MIN}`, async () => { await worker.scheduled({ cron: "* * * * *", scheduledTime: now }, e, ctx); await settle(); }); };
  const cookie = await sessionCookie(e);
  const form = (path, fields) => did(`${path} ${fields.do ?? fields.input}`, async () => { const r = await pfetch(worker, e, path, { method: "POST", cookie, origin: ORIGIN, form: fields, ctx }); return seen(r); });
  const call = (path, role, body) => did(path, async () => {
    const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${TOKENS[`${role}_TOKEN`]}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), e, ctx);
    return [r.status, await r.text()];
  });
  try {
    env.DB.exec(CURSORS);
    if (!own) for (const [key, title, days = 0] of news) env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, first_seen, notified) VALUES (?, ?, ?, ?, ?, 1)")
      .run(key, `https://example.com/${encodeURIComponent(title)}`, title, iso(START - days * DAY), iso(START - days * DAY));
    await tick(0);
    await tick(MIN);
    await form("/p/api/ask", { kind: "miss", send_id: "s1", input: LINK, want_score: "85", why: "Cranes", grade_why: "A first order", keep_finding: "1" });
    await form("/p/api/ask", { kind: "miss", send_id: "s2", input: `A second made-up headline about a ferry\n${LONG}\nIts end.`, keep_finding: "1" });
    await form("/p/api/ask", { kind: "miss", send_id: "s3", input: "https://closed.example.com/story", want_score: "20" });
    await tick(2 * MIN);
    await form("/p/api/ask/change", { request_id: "2", do: "add_to", link: LINK });
    await form("/p/api/ask/change", { request_id: "1", do: "edit", want_score: "90", why: "Cranes", grade_why: "Again" });
    for (const id of ["1", "2", "3"]) await form("/p/api/ask/change", { request_id: id, do: "find_more" });
    await form("/p/api/ask/change", { request_id: "3", do: "cancel" });
    for (const [claim, submit, extra] of [["/v1/queue/claim", "/v1/grades", (i) => ({ ticker: i.ticker, headline: "A made-up crane", tag: "News" })],
      ["/v1/aux/claim", "/v1/aux/grades", () => ({ entity: "Example Kites", band: "digest", reads_through: [], headline: "A made-up kite", tag: "News" })]]) {
      const [, text] = await call(claim, "GRADER", { run_id: "r1", model: "made-up", limit: 20 }), got = JSON.parse(text);
      if (got.items?.length) await call(submit, "GRADER", { claim_id: got.claim_id, run_id: "r1", model: "made-up", grades: got.items.map((i) => ({ item_id: i.item_id, score: 72, read_source: true, confidence: 0.8, flags: ["reason:material"], why: "A made-up reason.", ...extra(i) })) });
    }
    await tick(3 * MIN);
    await tick(5 * MIN);
    await tick(6 * MIN);
    for (const path of PAGES) await did(path, async () => { const r = await pfetch(worker, e, path, { cookie, ctx }); return seen(r); });
    for (const path of ROUTES) await call(path, /labels$/.test(path) ? "GRADER" : "APP");
    const names = (db) => db.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
    const tables = Object.fromEntries([["core", env.DB], ["news", env.NEWS]].flatMap(([k, db]) => names(db).map((t) => [`${k}.${t}`, JSON.stringify(db.rows(`SELECT * FROM "${t}"`))])));
    return { answers, statements: { db: DB.log, news: NEWS.log }, errors: [...DB.errors, ...NEWS.errors], asked: net.calls, lines, tables };
  } finally { globalThis.fetch = real; mock.restoreAll(); mock.timers.reset(); }
}
