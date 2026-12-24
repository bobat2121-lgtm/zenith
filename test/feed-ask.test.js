// zenith-feed, test and change: a copy has a place read once, and changes a source it follows. Then the whole way with
// the source pool's own code, when a news-monitor checkout with it is there. Made-up sources only.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SAID, TRANSCRIPT_HOST } from "../feed/src/propose.js";
import { SA_HOST } from "../worker/src/earnings-sources.js";
import { sourceKeyOf } from "../feed/src/source-key.js";
import { registry } from "./stubs/pool.js";
import { feedEnv, subscribe, binding, addRow, seedAt, ask, quiet, iso, DAY, TOKENS } from "./helpers/feed.js";

const NOW = "2026-06-01T10:00:00.000Z";
const src = (over = {}) => ({ name: "TST news", entity: "tst", ticker: "TST", lane: "aux_public", adapter: "rss", endpoint: "https://news.example.com/feed.xml", config: {}, ...over });
const no = (reason) => ({ result: "refused", reason, words: SAID[reason] });
const WAIT = { result: "wait", words: SAID.wait };
const KEY = "src_one000000001", token = TOKENS.a00;
const read = (env, source, copy = "a00") => binding(env, copy).test({ token: TOKENS[copy], source });
const change = (env, source_key, what, copy = "a00") => binding(env, copy).change({ token: TOKENS[copy], source_key, do: what });
const sub = (env, key = KEY, copy = "a00") => ({ ...env.DB.rows("SELECT * FROM subscriptions WHERE copy_id = ? AND source_key = ?", copy, key)[0] });
const all = (env) => ["subscriptions", "proposals"].map((t) => env.DB.rows(`SELECT * FROM ${t}`));

// --- test ---------------------------------------------------------------------------------------------------------------
const ITEMS = [{ title: "TST opens a plant", url: "https://news.example.com/1", date: NOW, text: "TST" }, { title: "TST", url: "https://news.example.com/2", date: null, text: null }];
const READER = { adapter: "rss", endpoint: "https://news.example.com/feed.xml", config: {} };

test("test: what the pool read, always read again, and nothing stored; the pool learns the place and never who asks", async () => {
  const good = { ok: true, items: ITEMS, reader: READER };
  let given = { ...good, addresses: ITEMS.map((i) => i.url) };
  const env = feedEnv({ registry: registry(null, { read: () => given }) });
  subscribe(env, "a00", await sourceKeyOf(src()));
  const was = all(env);
  assert.deepEqual(await read(env, src({ name: " TST news ", endpoint: "https://news.example.com/feed.xml#top", why: "a made-up reason" })), { result: "ok", items: ITEMS, reader: READER, addresses: ITEMS.map((i) => i.url) });
  given = good;
  assert.deepEqual(await read(env, src()), { result: "ok", items: ITEMS, reader: READER }, "followed already: read all the same");
  assert.deepEqual(env.POOL_REGISTRY.reads, Array(2).fill({ adapter: "rss", endpoint: "https://news.example.com/feed.xml", config: {}, name: "TST news", entity: "tst", ticker: "TST", lane: "aux_public" }));
  assert.deepEqual([all(env), env.POOL_REGISTRY.calls, env.POOL_REGISTRY.states], [was, [], []]);
});

test("test: the faults of propose before anything is read, then the pool's reasons, and wait for all that was not read", async () => {
  let answer;
  const env = feedEnv({ registry: registry(null, { read: () => { if (answer instanceof Error) throw answer; return answer; } }) });
  for (const [over, reason] of [[{ adapter: "sitemap" }, "unsupported"], [{ adapter: "edgar" }, "unsupported"], [{ lane: "x" }, "unsupported"], [{ name: "" }, "unsupported"], [{ endpoint: "http://example.com" }, "bad_url"]]) {
    assert.deepEqual(await read(env, src(over)), no(reason), JSON.stringify(over));
  }
  assert.deepEqual(await read(env, null), no("unsupported"));
  assert.deepEqual(env.POOL_REGISTRY.reads, []);
  for (const [reason, said] of [["bad_url", "bad_url"], ["unsupported", "unsupported"], ["closed_site", "closed_site"], ["held", "needs_review"], ["probe_failed", "unreadable"], [undefined, "needs_review"]]) {
    answer = { ok: false, reason, detail: "rss 403" };
    assert.deepEqual(await read(env, src()), no(said), reason);
  }
  for (const a of [{ ok: false, reason: "wait" }, new Error("secret detail"), "odd", { ok: true }]) {
    answer = a;
    assert.deepEqual((await quiet(() => read(env, src()))).out, WAIT, String(a));
  }
  assert.deepEqual(all(env), [[], []]);
});

test("test and change: a wrong token is null, and a copy that is told to wait has nothing read and nothing changed", async () => {
  const env = feedEnv({ copies: ["a00", "a99", "a77"], registry: registry(null, { read: { ok: true, items: [], reader: READER } }) });
  subscribe(env, "a77", KEY, { origin: "ask", status: "trial" });
  assert.deepEqual([await binding(env, "a99").test({ token, source: src() }), await binding(env, "a99").change({ token, source_key: KEY, do: "remove" })], [null, null]);
  const on = { ...env, TEST_COPIES_ONLY: "on" }, hold = { copy: "a77", hold: true };
  assert.deepEqual([await read(on, src(), "a77"), await change(on, KEY, "remove", "a77")], [hold, hold]);
  assert.deepEqual([env.POOL_REGISTRY.reads, sub(env, KEY, "a77").status], [[], "trial"]);
  assert.equal((await read(on, src())).result, "ok", "a test copy goes on");
});

// --- change -------------------------------------------------------------------------------------------------------------
test("change: pause, resume and remove of a source the copy asked for, each with the value before; the dates stay", async () => {
  const env = feedEnv({ registry: registry() });
  subscribe(env, "a00", KEY, { origin: "ask", status: "paused", start_at: NOW, subscribed_at: NOW });
  subscribe(env, "a99", KEY, { origin: "ask", status: "paused" });
  const was = sub(env), other = sub(env, KEY, "a99");
  for (const [what, before, after] of [["resume", "paused", "trial"], ["resume", "trial", "trial"], ["pause", "trial", "paused"], ["pause", "paused", "paused"], ["resume", "paused", "trial"], ["remove", "trial", "removed"]]) {
    assert.deepEqual(await change(env, KEY, what), { result: "changed", before: { status: before, words: null, whole: false } }, what);
    assert.deepEqual(sub(env), { ...was, status: after }, what);
  }
  assert.deepEqual([sub(env, KEY, "a99"), env.POOL_REGISTRY.states], [other, []]);
  // Removed is not followed, except to follow it again.
  for (const what of ["remove", "pause", "take_everything"]) assert.deepEqual(await change(env, KEY, what), no("not_followed"));
  assert.deepEqual((await change(env, KEY, "resume")).before.status, "removed");
  assert.deepEqual([sub(env), env.POOL_REGISTRY.states], [{ ...was, status: "trial" }, [{ key: KEY, status: "active" }]], "the pool may have stopped it meanwhile");
});

test("change: a removed source comes back only when the pool reads it again", async () => {
  let state;
  const env = feedEnv({ registry: registry(null, { state: () => { if (state) return state; throw new Error("secret detail"); } }) });
  subscribe(env, "a00", KEY, { origin: "ask", status: "removed" });
  const { out, lines } = await quiet(() => change(env, KEY, "resume"));
  assert.deepEqual([out, lines, sub(env).status], [WAIT, ["feed change: pool call failed Error"], "removed"]);
  state = { ok: false };
  assert.deepEqual([await change(env, KEY, "resume"), sub(env).status], [no("needs_review"), "removed"]);
  state = { ok: true };
  assert.deepEqual([(await change(env, KEY, "resume")).result, sub(env).status], ["changed", "trial"]);
});

test("change: a source of the copy's own list cannot be paused or removed, and that answer is the one for a source nobody has", async () => {
  const env = feedEnv();
  subscribe(env, "a00", KEY);
  subscribe(env, "a99", "src_other0000001", { origin: "ask", status: "trial" });
  const was = all(env);
  for (const what of ["pause", "remove"]) for (const key of [KEY, "src_other0000001", "src_nobody000001", null, 7]) assert.deepEqual(await change(env, key, what), no("not_followed"), `${what} ${key}`);
  for (const what of ["resume", "take_everything"]) for (const key of ["src_other0000001", "src_nobody000001"]) assert.deepEqual(await change(env, key, what), no("not_followed"), `${what} ${key}`);
  for (const what of ["stop", "constructor", "followed", undefined]) assert.deepEqual(await change(env, KEY, what), no("unsupported"), String(what));
  assert.deepEqual(all(env), was);
  // A list's source that was paused goes on as the list has it; one that a publish took away does not come back here.
  env.DB.exec("UPDATE subscriptions SET status = 'paused' WHERE copy_id = 'a00'");
  assert.deepEqual([(await change(env, KEY, "resume")).before.status, sub(env).status], ["paused", "active"]);
  env.DB.exec("UPDATE subscriptions SET status = 'removed' WHERE copy_id = 'a00'");
  assert.deepEqual(await change(env, KEY, "resume"), no("not_followed"));
});

test("take_everything: the old words are in the answer, also when it is asked again, and from then on every article comes", async () => {
  const env = feedEnv();
  subscribe(env, "a00", KEY, { terms: ["drone", "radar order"] });
  seedAt(env, KEY, iso(Date.now() - 60 * DAY));
  addRow(env, KEY, { title: "a kite" });
  addRow(env, KEY, { title: "a drone" });
  const titles = async (positions = {}) => (await quiet(() => ask(env, "a00", positions))).out.rows.map((r) => r.title);
  assert.deepEqual(await titles(), ["a drone"]);
  const before = { status: "active", words: ["drone", "radar order"], whole: false };
  assert.deepEqual(await change(env, KEY, "take_everything"), { result: "changed", before });
  const now = sub(env);
  assert.deepEqual([now.terms_json, now.terms_before, now.status, now.origin, Date.now() - Date.parse(now.whole_at) < 5000], [null, '["drone","radar order"]', "active", "onboarding", true]);
  assert.deepEqual(await change(env, KEY, "take_everything"), { result: "changed", before: { ...before, whole: true } }, "the first answer may have been lost");
  assert.deepEqual(sub(env), now);
  assert.deepEqual(await titles(), ["a kite", "a drone"], "from the start again");
  // One without words is marked as well, so a later publish cannot put words on it.
  subscribe(env, "a00", "src_two000000001");
  assert.deepEqual((await change(env, "src_two000000001", "take_everything")).before, { status: "active", words: null, whole: false });
  assert.ok(sub(env, "src_two000000001").whole_at);
});

// --- With the pool's own code -------------------------------------------------------------------------------------------
const POOL_CODE = process.env.NEWS_MONITOR_REPO ? join(process.env.NEWS_MONITOR_REPO, "src", "pool", "registry.js") : null;
const real = POOL_CODE && existsSync(POOL_CODE) ? await import(pathToFileURL(POOL_CODE).href) : null;
const rss = (posts) => `<rss version="2.0"><channel><title>TST</title>${posts.map((n) => `<item><title>TST news ${n}</title><link>https://news.example.com/${n}</link><pubDate>${new Date(NOW).toUTCString()}</pubDate><description>TST text ${n}</description></item>`).join("")}</channel></rss>`;

test("with the pool's own code: test, propose paused, resume, SEC filings, and its answers one by one", { skip: real?.testRead ? false : "no news-monitor checkout with the pool's testRead" }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(NOW) });
  const env = feedEnv(), props = { client: "zenith-feed" }, own = { DB: env.POOL, CONTACT_EMAIL: "contact@example.org" };
  const calls = [];
  env.POOL_REGISTRY = Object.fromEntries(["testRead", "upsertSource", "setState"].map((k) => [k, async (v) => structuredClone(await real[k](own, props, structuredClone(v)))]));
  let page = () => new Response(rss([1, 2]));
  t.mock.method(globalThis, "fetch", async (url) => { calls.push(String(url)); return page(); });
  const later = (min = 1) => t.mock.timers.tick(min * 60_000);
  const propose = (request_id, source, over = {}) => binding(env, "a00").propose({ token, request_id, source, paused: true, start_at: NOW, ...over });
  const poolRows = () => env.POOL.rows("SELECT key, adapter, status, lane FROM pool_sources ORDER BY key").map((r) => ({ ...r }));

  const first = await read(env, src());
  assert.deepEqual([first.result, first.items.map((i) => i.url), first.reader], ["ok", ["https://news.example.com/1", "https://news.example.com/2"], { adapter: "rss", endpoint: "https://news.example.com/feed.xml", config: {} }]);
  assert.deepEqual(await read(env, src()), WAIT, "one read a minute of one website");
  assert.deepEqual([calls.length, poolRows()], [1, []]);

  // What test read is what is asked for, and it is not read again. The stored key is the pool's.
  const key = await sourceKeyOf(src());
  later();
  page = () => new Response("no", { status: 503 });
  assert.deepEqual(await propose(101, src(first.reader)), { result: "available", source_key: key });
  assert.deepEqual([calls.length, poolRows(), sub(env, key).status], [1, [{ key, adapter: "rss", status: "active", lane: "aux_public" }], "paused"]);
  assert.deepEqual(await propose(101, src(first.reader)), { result: "available", source_key: key });
  assert.equal((await change(env, key, "resume")).before.status, "paused");
  // An address that reads the same under another key: the answer has the key of the row that is there.
  assert.deepEqual(await propose(102, src({ config: { dcDate: false } })), { result: "available", source_key: key });

  // Not tested before, and the read fails: wait, and later the same number goes on.
  const second = src({ endpoint: "https://second.example.com/feed.xml" });
  assert.deepEqual(await propose(201, second), WAIT);
  assert.deepEqual(await propose(201, second), WAIT, "and while the website may not be read again yet");
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM proposals WHERE request_id = 201")[0].n, 0);
  assert.deepEqual(await read(env, src({ endpoint: "https://third.example.com/feed.xml" })), no("unreadable"));
  page = () => new Response(rss([1]));
  later();
  assert.equal((await propose(201, second)).result, "available");

  // A company's filings by its number, without an address.
  page = () => Response.json({ name: "TST Inc", filings: { recent: { form: ["8-K"], accessionNumber: ["0000001234-26-000001"], filingDate: ["2026-06-01"], primaryDocument: ["tst8k.htm"], items: ["8.01"] } } });
  const sec = src({ adapter: "edgar", endpoint: null, config: { cik: "1234" } });
  const filings = await read(env, sec);
  assert.deepEqual([filings.result, filings.items.length, filings.reader.config.cik], ["ok", 1, "0000001234"]);
  later();
  assert.deepEqual(await propose(301, { ...sec, ...filings.reader }), { result: "available", source_key: "edgar_1234" });
  assert.deepEqual(await propose(301, sec), { result: "available", source_key: "edgar_1234" });

  // Removed, stopped in the pool because nobody followed it, then followed again.
  await change(env, key, "remove");
  env.POOL.db.prepare("UPDATE pool_sources SET status = 'stopped' WHERE key = ?").run(key);
  assert.equal((await change(env, key, "resume")).before.status, "removed");
  assert.equal(poolRows().find((r) => r.key === key).status, "active");
  // Refusals that a new try does not change.
  env.POOL.db.prepare("INSERT INTO pool_holds (target, reason, held_at) VALUES ('held.example.com', 'made up', 'x')").run();
  const held = src({ endpoint: "https://held.example.com/feed.xml" });
  assert.deepEqual([await read(env, held), await propose(401, held)], [no("needs_review"), no("needs_review")]);
  assert.deepEqual(await propose(402, src({ endpoint: "https://feeds.nasdaq.com/x" })), no("closed_site"));
  assert.deepEqual(await propose(403, src({ endpoint: "https://127.0.0.1/x" })), no("bad_url"));
  // The website of the call transcripts is never read or followed for a source, and the pool is not asked.
  const transcripts = src({ endpoint: `https://www.${TRANSCRIPT_HOST}/stocks/tst/transcripts/` });
  assert.equal(TRANSCRIPT_HOST, SA_HOST);
  assert.deepEqual([await read(env, transcripts), await propose(404, transcripts)], [no("closed_site"), no("closed_site")]);
  assert.equal(poolRows().filter((r) => JSON.stringify(r).includes(TRANSCRIPT_HOST)).length, 0);
});
