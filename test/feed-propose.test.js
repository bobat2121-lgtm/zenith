// zenith-feed, propose: a copy asks for one more source. The answers say nothing about what others follow, no
// count of polls limits it, and a request number stands for one place. Made-up sources only.
import test from "node:test";
import assert from "node:assert/strict";
import { propose, SAID } from "../feed/src/propose.js";
import { sourceKeyOf, endpointOf } from "../feed/src/source-key.js";
import { sourceKey as scriptKey } from "../scripts/copy/source-key.mjs";
import { registry } from "./stubs/pool.js";
import { change } from "../feed/src/change.js";
import { feedEnv, subscribe, setStatus, seedAt, addRow, ask as askRows, quiet, iso, DAY, TOKENS } from "./helpers/feed.js";

const src = (over = {}) => ({ name: "TST newsroom", entity: "tst", ticker: "TST", list: "covered", status: "public", lane: "aux_public", adapter: "rss",
  endpoint: "https://ir.example.com/feed.xml", config: {}, affects: ["TST"], role: "rival", terms: null, ...over });
const ask = (env, id, source, copy = "a00", opts) => propose(env, { copy }, { token: TOKENS[copy], request_id: id, source }, opts);
const subs = (env, copy = "a00") => env.DB.rows("SELECT * FROM subscriptions WHERE copy_id = ? ORDER BY source_key", copy).map((r) => ({ ...r }));
const KEY = "src_7848e97e4993";
const yes = (source_key = KEY) => ({ result: "available", source_key });
const WAIT = { result: "wait", words: SAID.wait };
const no = (reason) => ({ result: "refused", reason, words: SAID[reason] });
const pooled = (result) => async (s) => ({ key: await sourceKeyOf(s), result });

test("the key of a source matches the shared vectors, whatever the order of its config", async () => {
  assert.equal(await sourceKeyOf({ adapter: "rss", endpoint: endpointOf("https://ir.example.com/feed.xml#top"), config: {} }), KEY);
  assert.equal(await sourceKeyOf({ adapter: "html", endpoint: endpointOf("https://example.com/news"), config: { minItems: 1, linkPrefix: "https://example.com/news/" } }), "src_6430aa1b5146");
  assert.equal(await sourceKeyOf({ adapter: "html", endpoint: "https://example.com/", config: { b: { d: 1, c: [{ z: 1, y: 2 }] }, a: 1 } }),
    await sourceKeyOf({ adapter: "html", endpoint: "https://example.com/", config: { a: 1, b: { c: [{ y: 2, z: 1 }], d: 1 } } }));
  // The same keys as the scripts that load a copy's own list, whatever is in an SEC row beside its number.
  for (const cik of [1234, "1234", " 0000001234 "]) {
    assert.equal(await sourceKeyOf({ adapter: "edgar", endpoint: "", config: { cik, types: "8-K" } }), "edgar_1234");
    assert.equal(scriptKey({ adapter: "edgar", config: { cik } }), "edgar_1234");
  }
  assert.equal(scriptKey({ adapter: "rss", endpoint: "https://ir.example.com/feed.xml#top", config: {} }), KEY);
  for (const bad of ["http://example.com/x", "ftp://example.com", "nonsense", "", null, undefined]) assert.equal(endpointOf(bad), null);
});

test("the answer and the stored row read the same whether or not the pool had the source; the pool gets seven fields", async () => {
  const seen = [];
  for (const result of ["added", "exists"]) {
    const env = feedEnv({ registry: registry(pooled(result)) });
    const now = Date.parse("2026-06-01T10:00:00.000Z");
    const out = await ask(env, 1, src({ terms: [" drone ", ""] }), "a00", { now });
    seen.push(JSON.stringify([out, subs(env), env.DB.rows("SELECT result, reason FROM proposals")]));
    assert.deepEqual(out, yes());
    assert.deepEqual(env.POOL_REGISTRY.calls, [{ adapter: "rss", endpoint: "https://ir.example.com/feed.xml", config: {}, name: "TST newsroom", entity: "tst", ticker: "TST", lane: "aux_public" }]);
    assert.deepEqual(subs(env), [{ copy_id: "a00", source_key: KEY, lane: "aux_public", start_at: "2026-06-01T10:00:00.000Z", subscribed_at: "2026-06-01T10:00:00.000Z",
      terms_json: '["drone"]', polls_per_hour: 1, origin: "ask", status: "trial", whole_at: null, terms_before: null }]);
  }
  assert.equal(seen[0], seen[1]);
});

test("nothing limits how much a copy asks for: every request is available, also many at once and past any count of polls", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const url = (i) => `https://example.com/${i}.xml`;
  const out = await Promise.all(Array.from({ length: 12 }, (_, i) => ask(env, i + 1, src({ lane: "covered_wire", endpoint: url(i + 1) }))));
  assert.deepEqual(out, await Promise.all(out.map(async (_, i) => yes(await sourceKeyOf({ adapter: "rss", endpoint: url(i + 1), config: {} })))));
  assert.deepEqual({ ...env.DB.rows("SELECT COUNT(*) AS n, SUM(polls_per_hour) AS polls FROM subscriptions WHERE copy_id = 'a00' AND origin = 'ask' AND status = 'trial'")[0] }, { n: 12, polls: 720 });
  // Already followed: available, unchanged, and the pool is not asked to raise its lane.
  const before = subs(env), calls = env.POOL_REGISTRY.calls.length;
  assert.deepEqual(await ask(env, 13, src({ lane: "aux_public", endpoint: url(1) })), out[0]);
  assert.deepEqual([subs(env), env.POOL_REGISTRY.calls.length], [before, calls]);
});

test("a number stands for one place: asked again it gets its stored answer, for another place it is refused, and neither adds anything", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const both = await Promise.all([ask(env, 1, src()), ask(env, 1, src())]);
  assert.deepEqual(both, [yes(), yes()]);
  const was = [subs(env), env.DB.rows("SELECT * FROM proposals")], calls = env.POOL_REGISTRY.calls.length;
  // The same place under another name, on another lane, with other words or a part of the page in its address.
  assert.deepEqual(await ask(env, 1, src({ name: "TST news", lane: "program", terms: ["drone"], endpoint: "https://ir.example.com/feed.xml#top" })), yes());
  for (const other of [src({ endpoint: "https://example.com/another" }), src({ config: { dcDate: true } }), src({ adapter: "wp_json" }), src({ endpoint: "x" }), null]) {
    assert.deepEqual(await ask(env, 1, other), no("needs_review"), JSON.stringify(other));
  }
  assert.deepEqual([subs(env), env.DB.rows("SELECT * FROM proposals")], was);
  assert.equal(env.POOL_REGISTRY.calls.length, calls);
  assert.deepEqual(await ask(env, 1, src(), "a99"), yes(), "numbers are each copy's own");
  // A refusal is kept in the same way.
  assert.deepEqual([await ask(env, 2, src({ endpoint: "x" })), await ask(env, 2, src({ endpoint: "x" })), await ask(env, 2, src({ endpoint: "y" }))], [no("bad_url"), no("bad_url"), no("needs_review")]);
  assert.deepEqual([await ask(env, 3, null), await ask(env, 3, null), await ask(env, 3, src())], [no("unsupported"), no("unsupported"), no("needs_review")]);
});

test("the key in the answer is the one the pool's rows carry, also when it is another source's and when the number is asked again", async () => {
  const env = feedEnv({ registry: registry({ result: "exists", key: "src_twin00000001" }) });
  assert.deepEqual([await ask(env, 1, src()), await ask(env, 1, src())], [yes("src_twin00000001"), yes("src_twin00000001")]);
  assert.deepEqual(subs(env).map((s) => s.source_key), ["src_twin00000001"]);
  assert.equal(env.POOL_REGISTRY.calls.length, 1);
  subscribe(env, "a00", KEY);
  assert.deepEqual([await ask(env, 2, src()), await ask(env, 2, src())], [yes(), yes()], "one the copy follows under its own key");
  assert.equal(env.POOL_REGISTRY.calls.length, 1);
});

test("paused, and from the moment of the request: nothing arrives before it is resumed, then everything since", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const asked = Date.now() - 3 * 3_600_000, at = (min) => iso(asked + min * 60_000);
  const own = { source: src(), request_id: 7, token: TOKENS.a00, paused: true, start_at: at(0) };
  assert.deepEqual(await propose(env, { copy: "a00" }, own), yes());
  const [row] = subs(env);
  assert.deepEqual([row.status, row.start_at, row.subscribed_at, row.whole_at > at(60)], ["paused", at(0), at(0), true]);
  // The first poll finds what was published since the request, and what stood there before.
  const polled = { first_seen: iso(Date.now()) };
  seedAt(env, KEY, polled.first_seen);
  addRow(env, KEY, { ...polled, title: "before", published: iso(asked - 3 * DAY) });
  addRow(env, KEY, { ...polled, title: "since", published: at(30) });
  const pull = async (positions) => (await quiet(() => askRows(env, "a00", positions))).out;
  const still = await pull({});
  assert.deepEqual([still.rows, still.positions, still.sources.map((s) => s.status)], [[], { [KEY]: 0 }, ["paused"]]);
  assert.deepEqual((await change(env, { copy: "a00" }, { token: TOKENS.a00, source_key: KEY, do: "resume" })).before.status, "paused");
  assert.deepEqual((await pull(still.positions)).rows.map((r) => r.title), ["since"]);
  // A time that cannot be read is now, and only true pauses.
  for (const [n, over] of [[8, { start_at: "soon" }], [9, { start_at: null, paused: "yes" }]]) {
    await propose(env, { copy: "a00" }, { ...own, paused: false, ...over, request_id: n, source: src({ endpoint: `https://example.com/${n}` }) }, { now: Date.parse("2026-06-01T10:00:00.000Z") });
  }
  assert.deepEqual(subs(env).filter((s) => s.source_key !== KEY).map((s) => [s.start_at, s.status]), Array(2).fill(["2026-06-01T10:00:00.000Z", "trial"]));
});

// Asked at 21:00 on the US east coast, where it is still 1 June, and switched on an hour later.
const SENT = "2026-06-02T01:00:00.000Z", ON = "2026-06-02T02:00:00.000Z";
async function evening(result, start_at = SENT) {
  const env = feedEnv({ registry: registry(pooled(result)) }), args = { token: TOKENS.a00, request_id: 1, source: src(), paused: true, start_at };
  assert.deepEqual(await propose(env, { copy: "a00" }, args, { now: Date.parse(ON) }), yes());
  await change(env, { copy: "a00" }, { token: TOKENS.a00, source_key: KEY, do: "resume" });
  return { env, titles: async () => (await quiet(() => askRows(env, "a00"))).out.rows.map((r) => r.title) };
}

test("a source the pool already had: what it collected between the request and the answer comes, whatever day it is dated", async () => {
  const { env, titles } = await evening("exists");
  seedAt(env, KEY, "2026-05-01T00:00:00.000Z");
  const put = (title, published, time) => addRow(env, KEY, { title, published, first_seen: `2026-06-0${time}.000Z` });
  put("before the request", "2026-06-01T20:00:00.000Z", "2T00:30:00");
  put("a day", "2026-06-01", "2T01:30:00");
  put("a day, as the pool writes it", "2026-06-01T00:00:00.000Z", "2T01:30:00");
  put("a time", "2026-06-01T23:50:00.000Z", "2T01:30:00");
  put("an old page", "2021-05-05", "2T01:30:00");
  put("after the answer", "2026-06-01", "2T02:30:00");
  assert.deepEqual(await titles(), ["a day", "a day, as the pool writes it", "a time", "an old page", "after the answer"]);
  assert.equal(subs(env)[0].subscribed_at, SENT);
});

test("a source new to the pool: a date without a time counts from the day it was anywhere at the request", async () => {
  const first = async (start_at) => {
    const { env, titles } = await evening("added", start_at), first_seen = "2026-06-02T14:00:00.000Z";
    seedAt(env, KEY, first_seen);
    for (const published of ["2026-05-31", "2026-06-01", "2026-06-01T00:00:00.000Z", "2026-06-01T20:00:00.000Z", "2026-06-02", "2026-06-02T13:00:00.000Z"]) addRow(env, KEY, { title: published, published, first_seen });
    return titles();
  };
  const today = ["2026-06-02", "2026-06-02T13:00:00.000Z"];
  assert.deepEqual(await first(SENT), ["2026-06-01", "2026-06-01T00:00:00.000Z", ...today]);
  assert.deepEqual(await first("2026-06-02T12:00:00.000Z"), today, "by then it is 2 June everywhere");
});

test("a start in the future does not hold back what is collected from now on", async () => {
  const { env } = await evening("exists", "2026-06-09T00:00:00.000Z");
  assert.equal(subs(env)[0].subscribed_at, ON);
});

test("whole_at: set on an address followed without words, not with words and not on SEC filings", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const now = Date.parse("2026-06-01T10:00:00.000Z"), whole = async (n, source) => { const { source_key } = await ask(env, n, source, "a00", { now }); return subs(env).find((s) => s.source_key === source_key).whole_at; };
  assert.equal(await whole(1, src()), iso(now));
  assert.equal(await whole(2, src({ endpoint: "https://example.com/2", terms: ["drone"] })), null);
  assert.equal(await whole(3, src({ adapter: "edgar", endpoint: null, config: { cik: 1234 } })), null);
});

test("SEC filings by company number: no address, the key of the number, and refused without one", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const sec = (config, over = {}) => src({ adapter: "edgar", endpoint: undefined, config, name: "TST filings", ...over });
  assert.deepEqual(await ask(env, 1, sec({ cik: "0000001234" })), yes("edgar_1234"));
  assert.deepEqual(env.POOL_REGISTRY.calls, [{ adapter: "edgar", endpoint: "", config: { cik: "0000001234" }, name: "TST filings", entity: "tst", ticker: "TST", lane: "aux_public" }]);
  assert.deepEqual(await ask(env, 1, sec({ cik: 1234 })), yes("edgar_1234"), "the same company, written another way");
  assert.deepEqual(await ask(env, 1, sec({ cik: 1235 })), no("needs_review"));
  let n = 1;
  for (const config of [{}, null, undefined, { cik: "" }, { cik: 0 }, { cik: "12345678901" }, { cik: "TST" }, { cik: -1 }, { cik: 1.5 }, { cik: [1234] }]) {
    assert.deepEqual(await ask(env, ++n, sec(config)), no("unsupported"), JSON.stringify(config));
  }
  assert.equal(env.POOL_REGISTRY.calls.length, 1);
});

test("a subscription that exists is left exactly as it is; a removed one comes back as a new trial", async () => {
  const env = feedEnv({ registry: registry(pooled("exists")) });
  subscribe(env, "a00", KEY, { status: "paused", lane: "aux_private", start_at: "2026-01-01T00:00:00.000Z", subscribed_at: "2026-01-15T00:00:00.000Z" });
  const before = subs(env);
  assert.deepEqual(await ask(env, 1, src({ terms: ["drone"] })), yes());
  assert.deepEqual([subs(env), env.POOL_REGISTRY.calls.length], [before, 0]);
  env.DB.exec("UPDATE subscriptions SET whole_at = 't', terms_before = '[\"old\"]'");
  setStatus(env, "a00", KEY, "removed");
  const now = Date.parse("2026-06-01T10:00:00.000Z");
  assert.deepEqual(await ask(env, 2, src({ terms: ["drone"] }), "a00", { now }), yes());
  const [row] = subs(env);
  assert.deepEqual([row.status, row.origin, row.lane, row.start_at, row.polls_per_hour, row.terms_json, row.whole_at, row.terms_before],
    ["trial", "ask", "aux_public", "2026-06-01T10:00:00.000Z", 1, '["drone"]', null, null]);
});

test("a copy hears three reasons of the pool, in plain words; every other one reads as needs_review, and all are kept", async () => {
  assert.deepEqual(Object.values(SAID).filter((w) => !/^[A-Z][^_]+\.$/.test(w)), [], "a sentence each");
  for (const [reason, said] of [["bad_url", "bad_url"], ["unsupported", "unsupported"], ["closed_site", "closed_site"], ["held", "needs_review"], ["worker_load", "needs_review"], ["host_load", "needs_review"], ["toString", "needs_review"]]) {
    const env = feedEnv({ registry: registry({ result: "refused", reason }) });
    assert.deepEqual(await ask(env, 1, src()), no(said));
    assert.deepEqual(await ask(env, 1, src()), no(said), "and again, from the stored row");
    assert.equal(env.POOL_REGISTRY.calls.length, 1);
    assert.equal(env.DB.rows("SELECT reason FROM proposals")[0].reason, reason);
    assert.equal(subs(env).length, 0);
  }
});

test("wait: a read that failed, a website that is not read now, a call that fails, hangs or says nothing. Nothing is stored, and the same number is answered later", async () => {
  const bad = {
    "a failed read": () => ({ key: KEY, result: "refused", reason: "probe_failed", detail: "rss 503" }),
    "the pool's wait": () => ({ key: KEY, reason: "wait" }),
    "an error": () => { throw new Error("secret detail"); },
    "no answer": () => new Promise(() => {}),
    "no key": () => ({ result: "added" }),
  };
  for (const [what, reply] of Object.entries(bad)) {
    let mode = reply;
    const env = feedEnv({ registry: registry((s) => mode(s)) });
    for (let i = 0; i < 10; i++) {
      const { out, lines } = await quiet(() => ask(env, 1, src(), "a00", { poolMs: 5 }));
      assert.deepEqual(out, WAIT, what);
      assert.deepEqual(lines, what === "an error" ? ["feed propose: pool call failed Error"] : [], what);
    }
    assert.deepEqual([env.DB.rows("SELECT * FROM proposals"), subs(env)], [[], []], what);
    mode = pooled("added");
    assert.deepEqual(await ask(env, 1, src()), yes(), what);
  }
});

test("a source that cannot be polled is refused before the pool is asked, and a wrong token is null", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  let id = 0;
  for (const [over, reason] of [[{ adapter: "edgar" }, "unsupported"], [{ adapter: "sitemap" }, "unsupported"], [{ adapter: "html_diff" }, "unsupported"], [{ lane: "constructor" }, "unsupported"], [{ lane: undefined }, "unsupported"],
    [{ config: [] }, "unsupported"], [{ name: " " }, "unsupported"], [{ endpoint: "http://example.com" }, "bad_url"], [{ endpoint: "x" }, "bad_url"]]) {
    assert.deepEqual(await ask(env, ++id, src(over)), no(reason), JSON.stringify(over));
  }
  for (const request of [0, -1, 1.5, "1", undefined]) assert.deepEqual(await ask(env, request, src()), no("needs_review"));
  assert.deepEqual(await ask(env, ++id, null), no("unsupported"));
  assert.equal(env.POOL_REGISTRY.calls.length, 0);
  assert.equal(await propose(env, { copy: "a00" }, { token: TOKENS.a99, request_id: 99, source: src() }), null);
  assert.equal(await propose(env, {}, { token: TOKENS.a00, request_id: 99, source: src() }), null);
});

test("TEST_COPIES_ONLY: a request of another copy is told to wait, stores nothing and asks the pool nothing, so it can be sent again", async () => {
  const env = feedEnv({ copies: ["a00", "a77"], registry: registry(pooled("added")) }), on = { ...env, TEST_COPIES_ONLY: "on" };
  assert.deepEqual(await ask(on, 1, src(), "a77"), { copy: "a77", hold: true });
  assert.deepEqual([env.DB.rows("SELECT * FROM proposals"), subs(env, "a77"), env.POOL_REGISTRY.calls], [[], [], []]);
  assert.deepEqual(await ask(on, 1, src()), yes());
  assert.deepEqual(await ask(env, 1, src(), "a77"), yes());
});
