// A made-up copy (a00) whose searches end in a pick: the Ask tab's world (helpers/ask.js) with the real feed on a pool in memory, so
// a pick goes through test, propose and change as it does live. Exports only.
import { HOUR, NOW, change, page, send, tick, web, world } from "./ask.js";
import { TOKENS, binding, feedEnv, iso, mirrorDb } from "./feed.js";
import { registry } from "../stubs/pool.js";

const { findTick } = await import("../../worker/src/ask-extend.js");
const { pickTick } = await import("../../worker/src/ask-apply.js");
const { askAnswer, askTake, askTry } = await import("../../worker/src/ask-pick.js");
const { forgetAdded } = await import("../../worker/src/source-lists.js");
export { HOUR, NOW, iso, web, page };
export const MIN = 60_000, DAY = 24 * HOUR;
export const HOST = "https://daily.example.com", LINK = `${HOST}/markets/2026/03/harbour-crane/`, FEED = `${HOST}/feed/`, LIST = `${HOST}/markets/`, SECOND = `${HOST}/markets/2026/03/river-ferry/`, NEWSROOM = `${HOST}/newsroom/`;
export const TITLE = "Made-up harbour orders a robot crane from Synthetic Works";
const BODY = `The harbour paid for a made-up crane. ${"It lifts boxes without a driver. ".repeat(12)}The last line names a tide table.`;
export const SITE = {
  [`${HOST}/robots.txt`]: "User-agent: *",
  [LINK]: page({ title: TITLE, body: `<link rel="alternate" type="application/rss+xml" href="/feed/"><p>${BODY}</p><a href="/newsroom/">Newsroom</a><a href="https://closed.example.org/news/">Elsewhere</a>` }),
  [SECOND]: page({ title: "Made-up river ferry gets a tide table of its own", body: `<link rel="alternate" type="application/rss+xml" href="/feed/"><p>${"The river ferry waits for the tide. ".repeat(12)}</p>` }),
  [FEED]: "<rss></rss>", [LIST]: page({ title: "Markets" }), [NEWSROOM]: page({ title: "Newsroom" }),
  "https://closed.example.org/robots.txt": "User-agent: *\nDisallow: /", "https://closed.example.org/news/": page({ title: "Closed" }),
};
// n posts with the crane in the first few, one an hour unless dated is false.
export const posts = (n = 40, { crane = 3, dated = true, sent = false } = {}) => Array.from({ length: n }, (_, i) => ({ title: i === 0 && sent ? TITLE : i < crane ? `A robot crane, part ${i}` : `Ferry news ${i}`,
  url: i === 0 && sent ? LINK : `${HOST}/p${i}`, date: dated ? iso(NOW - (i + 1) * 3 * HOUR) : null, text: i < crane ? "A crane without a driver." : "Boats and more boats." }));
const keyOf = (s) => (s.adapter === "edgar" ? `edgar_${s.config.cik}` : `src_${Buffer.from(s.endpoint).toString("hex").slice(-12)}`);

// site: pages of the web beside SITE's. read: what the pool reads at a source; add: what it answers to an addition. Both functions of the source.
export function pickWorld({ read = () => ({ ok: true, items: posts() }), add = (s) => ({ key: keyOf(s), result: "added" }), env = {}, feed = null, site = {} } = {}) {
  forgetAdded(); // one loaded module for every world of a test file
  const pool = registry(add, { read: async (s) => { const r = await read(s); return r?.ok ? { reader: { adapter: s.adapter, endpoint: s.endpoint, config: s.config }, addresses: r.items.map((i) => i.url), ...r } : r; } });
  const theFeed = feed ?? feedEnv({ registry: pool }), NEWS = mirrorDb("a00");
  NEWS.exec("DROP INDEX idx_items_url");
  const w = world({ ASK_EXTEND: "on", COPY_ID: "a00", FEED_TOKEN: TOKENS.a00, OWNER_GRADES: "on", ...env, NEWS });
  const calls = [], real = binding(theFeed, "a00");
  w.env.FEED = Object.fromEntries(Object.entries(real).map(([k, fn]) => [k, async (args) => { calls.push([k, args.do ?? args.request_id ?? args.source?.endpoint]); return fn(args); }]));
  const net = web({ ...SITE, ...site });
  const body = async (res) => ({ status: res.status, ...(await res.json()) });
  const mine = {
    ...w, feed: theFeed, pool, calls, net,
    ask: async (o = {}, now = NOW, n = net) => { const r = await send(w.env, { kind: "miss", keep_finding: "1", why: "I follow robot cranes at ports", want_score: "85", grade_why: "First order", input: LINK, ...o }, { net: n, now }); await tick(w.env, { net: n, now }); return r.request.id; },
    find: async (now = NOW, turns = 3) => { for (let i = 0; i < turns; i++) await findTick(w.env, { now: () => now + i * MIN, clock: () => now + i * MIN, fetchImpl: net.fetchImpl }); },
    apply: (now = NOW, o = {}) => pickTick(w.env, { now: () => now, ...o }),
    take: async (run_id = "run-1", now = NOW) => body(await askTake(w.env, { run_id }, { now, fetchImpl: net.fetchImpl })),
    try: async (request_id, link, { run_id = "run-1", now = NOW } = {}) => body(await askTry(w.env, { run_id, request_id, link }, { now, fetchImpl: net.fetchImpl })),
    answer: async (request_id, o, { run_id = "run-1", now = NOW } = {}) => body(await askAnswer(w.env, { run_id, request_id, ...o }, { now })),
    change: (id, what, o = {}, now = NOW) => change(w.env, id, what, o, { net, now }),
    // Zenith's grade on a request's article.
    graded: (id, score = 72) => { const r = w.rows("SELECT pipeline, item_id FROM ask_requests WHERE id = ?", id)[0]; return w.grade(r.pipeline, r.item_id, score); },
    search: (id) => w.rows("SELECT * FROM ask_extend WHERE request_id = ?", id)[0],
    plan: (id) => JSON.parse(w.rows("SELECT answer_json FROM ask_extend WHERE request_id = ?", id)[0]?.answer_json ?? "null"),
    sources: () => w.rows("SELECT source_key, name, lane, state, tested_request, tested_n FROM added_sources ORDER BY source_key"),
    holders: () => w.rows("SELECT source_key, request_id FROM source_holders WHERE released_at IS NULL ORDER BY source_key, request_id"),
    words: (id) => w.rows("SELECT word FROM ask_words WHERE request_id = ? AND removed_at IS NULL ORDER BY word", id).map((r) => r.word),
    events: (id) => w.rows("SELECT event FROM ask_events WHERE request_id = ? ORDER BY id", id).map((r) => r.event),
    subs: () => theFeed.DB.rows("SELECT source_key, status, origin, lane, start_at, terms_json FROM subscriptions WHERE copy_id = 'a00' ORDER BY source_key").map((r) => ({ ...r })),
  };
  // A sent article, graded, with its places read: what a session finds.
  mine.ready = async (o = {}, score = 72, now = NOW) => { const id = await mine.ask(o, now); mine.graded(id, score); await mine.find(now); return id; };
  // The same, picked and switched on.
  mine.follow = async (o = {}, pick = {}, now = NOW) => {
    const id = await mine.ready(o, 72, now), { picks = [{ place: 1, words: ["robot crane", "without a driver"] }], ...rest } = pick;
    await mine.take(`run-${id}`, now);
    const a = await mine.answer(id, { picks, reason: "covers_topic", ...rest }, { run_id: `run-${id}`, now });
    if (a.status !== 200) throw new Error(JSON.stringify(a));
    await mine.apply(now);
    return id;
  };
  return mine;
}
