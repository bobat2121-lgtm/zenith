// zenith-feed, propose: a copy asks for one more source. The answers say nothing about what others follow, no
// count of polls limits it, and the same request never adds a second row. Made-up sources only.
import test from "node:test";
import assert from "node:assert/strict";
import { propose, SAID } from "../feed/src/propose.js";
import { sourceKeyOf, endpointOf } from "../feed/src/source-key.js";
import { registry } from "./stubs/pool.js";
import { feedEnv, subscribe, setStatus, quiet, TOKENS } from "./helpers/feed.js";

const src = (over = {}) => ({ name: "TST newsroom", entity: "tst", ticker: "TST", list: "covered", status: "public", lane: "aux_public", adapter: "rss",
  endpoint: "https://ir.example.com/feed.xml", config: {}, affects: ["TST"], role: "rival", terms: null, ...over });
const ask = (env, id, source, copy = "a00", opts) => propose(env, { copy }, { token: TOKENS[copy], request_id: id, source }, opts);
const subs = (env, copy = "a00") => env.DB.rows("SELECT * FROM subscriptions WHERE copy_id = ? ORDER BY source_key", copy).map((r) => ({ ...r }));
const KEY = "src_7848e97e4993";
const no = (reason) => ({ result: "refused", reason, words: SAID[reason] });
const pooled = (result) => async (s) => ({ key: await sourceKeyOf(s), result });

test("the key of a source matches the shared vectors, whatever the order of its config", async () => {
  assert.equal(await sourceKeyOf({ adapter: "rss", endpoint: endpointOf("https://ir.example.com/feed.xml#top"), config: {} }), KEY);
  assert.equal(await sourceKeyOf({ adapter: "html", endpoint: endpointOf("https://example.com/news"), config: { minItems: 1, linkPrefix: "https://example.com/news/" } }), "src_6430aa1b5146");
  assert.equal(await sourceKeyOf({ adapter: "html", endpoint: "https://example.com/", config: { b: { d: 1, c: [{ z: 1, y: 2 }] }, a: 1 } }),
    await sourceKeyOf({ adapter: "html", endpoint: "https://example.com/", config: { a: 1, b: { c: [{ y: 2, z: 1 }], d: 1 } } }));
  for (const bad of ["http://example.com/x", "ftp://example.com", "nonsense", "", null, undefined]) assert.equal(endpointOf(bad), null);
});

test("the answer and the stored row read the same whether or not the pool had the source; the pool gets seven fields", async () => {
  const seen = [];
  for (const result of ["added", "exists"]) {
    const env = feedEnv({ registry: registry(pooled(result)) });
    const now = Date.parse("2026-06-01T10:00:00.000Z");
    const out = await ask(env, 1, src({ terms: [" drone ", ""] }), "a00", { now });
    seen.push(JSON.stringify([out, subs(env), env.DB.rows("SELECT result, reason FROM proposals")]));
    assert.deepEqual(out, { result: "available" });
    assert.deepEqual(env.POOL_REGISTRY.calls, [{ adapter: "rss", endpoint: "https://ir.example.com/feed.xml", config: {}, name: "TST newsroom", entity: "tst", ticker: "TST", lane: "aux_public" }]);
    assert.deepEqual(subs(env), [{ copy_id: "a00", source_key: KEY, lane: "aux_public", start_at: "2026-06-01T10:00:00.000Z", subscribed_at: "2026-06-01T10:00:00.000Z",
      terms_json: '["drone"]', polls_per_hour: 1, origin: "ask", status: "trial" }]);
  }
  assert.equal(seen[0], seen[1]);
});

test("nothing limits how much a copy asks for: every request is available, also many at once and past any count of polls", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const url = (i) => `https://example.com/${i}.xml`;
  const out = await Promise.all(Array.from({ length: 12 }, (_, i) => ask(env, i + 1, src({ lane: "covered_wire", endpoint: url(i + 1) }))));
  assert.deepEqual(out, Array(12).fill({ result: "available" }));
  assert.deepEqual({ ...env.DB.rows("SELECT COUNT(*) AS n, SUM(polls_per_hour) AS polls FROM subscriptions WHERE copy_id = 'a00' AND origin = 'ask' AND status = 'trial'")[0] }, { n: 12, polls: 720 });
  // Already followed: available, unchanged, and the pool is not asked to raise its lane.
  const before = subs(env), calls = env.POOL_REGISTRY.calls.length;
  assert.deepEqual(await ask(env, 13, src({ lane: "aux_public", endpoint: url(1) })), { result: "available" });
  assert.deepEqual([subs(env), env.POOL_REGISTRY.calls.length], [before, calls]);
});

test("the same request gets its stored answer and adds nothing, also when both arrive at once", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  const both = await Promise.all([ask(env, 1, src()), ask(env, 1, src())]);
  assert.deepEqual(both, [{ result: "available" }, { result: "available" }]);
  assert.deepEqual(await ask(env, 1, src({ endpoint: "https://example.com/another" })), { result: "available" });
  assert.deepEqual([subs(env).length, env.DB.rows("SELECT COUNT(*) AS n FROM proposals")[0].n], [1, 1]);
  assert.deepEqual(await ask(env, 1, src(), "a99"), { result: "available" }, "request ids are each copy's own");
});

test("a subscription that exists is left exactly as it is; a removed one comes back as a new trial", async () => {
  const env = feedEnv({ registry: registry(pooled("exists")) });
  subscribe(env, "a00", KEY, { status: "paused", lane: "aux_private", start_at: "2026-01-01T00:00:00.000Z", subscribed_at: "2026-01-15T00:00:00.000Z" });
  const before = subs(env);
  assert.deepEqual(await ask(env, 1, src()), { result: "available" });
  assert.deepEqual([subs(env), env.POOL_REGISTRY.calls.length], [before, 0]);
  setStatus(env, "a00", KEY, "removed");
  const now = Date.parse("2026-06-01T10:00:00.000Z");
  assert.deepEqual(await ask(env, 2, src(), "a00", { now }), { result: "available" });
  const [row] = subs(env);
  assert.deepEqual([row.status, row.origin, row.lane, row.start_at, row.polls_per_hour], ["trial", "ask", "aux_public", "2026-06-01T10:00:00.000Z", 1]);
});

test("a copy hears three reasons of the pool, in plain words; every other one reads as needs_review, and a failed or slow call stores nothing so a retry can succeed", async () => {
  for (const [reason, said] of [["bad_url", "bad_url"], ["unsupported", "unsupported"], ["closed_site", "closed_site"], ["held", "needs_review"], ["worker_load", "needs_review"], ["host_load", "needs_review"], ["probe_failed", "needs_review"], ["toString", "needs_review"]]) {
    const env = feedEnv({ registry: registry({ result: "refused", reason }) });
    assert.deepEqual(await ask(env, 1, src()), no(said));
    assert.deepEqual(await ask(env, 1, src()), no(said), "and again, from the stored row");
    assert.equal(env.DB.rows("SELECT reason FROM proposals")[0].reason, reason);
    assert.equal(subs(env).length, 0);
  }
  let mode = "throw";
  const env = feedEnv({ registry: registry((s) => { if (mode === "throw") throw new Error("secret detail"); if (mode === "hang") return new Promise(() => {}); return pooled("added")(s); }) });
  const review = no("needs_review");
  assert.deepEqual(Object.values(SAID).filter((w) => !/^[A-Z][^_]+\.$/.test(w)), [], "a sentence each");
  const { out, lines } = await quiet(() => ask(env, 1, src()));
  assert.deepEqual([out, lines], [review, ["feed propose: pool call failed Error"]]);
  mode = "hang";
  assert.deepEqual(await ask(env, 1, src(), "a00", { poolMs: 5 }), review);
  assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM proposals")[0].n, 0);
  mode = "ok";
  assert.deepEqual(await ask(env, 1, src()), { result: "available" });
});

test("a source that cannot be polled is refused before the pool is asked, and a wrong token is null", async () => {
  const env = feedEnv({ registry: registry(pooled("added")) });
  let id = 0;
  for (const [over, reason] of [[{ adapter: "edgar" }, "unsupported"], [{ adapter: "html_diff" }, "unsupported"], [{ lane: "constructor" }, "unsupported"], [{ lane: undefined }, "unsupported"],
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
  assert.deepEqual(await ask(on, 1, src()), { result: "available" });
  assert.deepEqual(await ask(env, 1, src(), "a77"), { result: "available" });
});
