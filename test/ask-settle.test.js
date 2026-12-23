// "Ask Zenith to grade it again" (ask.js gradeAgain) and settleAsk, which closes requests at the end of each auxiliary ingest.
//   RG-1  a re-grade puts the row back in the queue with its old grade recorded; a second tap changes nothing
//   RG-2  refusals: nothing graded, nothing found
//   ST-1  an add whose grade landed is done; a re-grade is done only with a new grade
//   ST-2  a re-grade out of tries: the row is graded again with the grade it had, and the request says stuck
//   ST-3  an add that could not be graded, was left out, belongs to a covered company, or whose row is gone: stuck, with the reason
//   ST-4  ASK off: no statement, the old ingest result
//   ST-5  it runs when the news read throws, and never throws itself
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, ago, NOW, HOUR } from "./helpers/ask.js";
import { request, TOKENS } from "./helpers/worker-env.js";

const { default: worker, feedHandlers } = await import("../worker/src/index.js");
const { settleAsk } = await import("../worker/src/ask.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");

const TICKERS = ["RCAT", "ONDS"];
const again = (w, id, o = {}) => send(w.env, { kind: "grade", request_id: id, ...o }, { tickers: TICKERS, now: o.now ?? NOW });
const reqs = (w) => w.rows("SELECT id, kind, state, outcome FROM ask_requests ORDER BY id");
const events = (w) => w.rows("SELECT event, actor, detail_json FROM ask_events ORDER BY id").map((e) => [e.event, e.actor, JSON.parse(e.detail_json)]);
async function graded(w, pipeline = "coverage", score = 62) {
  const url = `https://news.example.com/${pipeline}`;
  const id = w[pipeline === "aux" ? "aux" : "cov"](url, `A synthetic ${pipeline} story to grade again`, { ticker: "RCAT" });
  const g = w.grade(pipeline, id, score);
  const f = await send(w.env, { kind: "find", input: url });
  assert.equal(f.outcome, "graded");
  return { id, g, req: f.request.id, T: pipeline === "aux" ? "aux_items" : "items" };
}

test("RG-1: a re-grade goes back to the queue as a requeue does; a second tap changes nothing", async () => {
  for (const pipeline of ["coverage", "aux"]) {
    const w = world(TOKENS);
    const { id, g, req, T } = await graded(w, pipeline);
    const r = await again(w, req, { why: "It names a customer", want_score: "85" });
    assert.deepEqual([r.status, r.request.id, r.request.kind, r.request.state, r.outcome], [200, req, "grade", "queued", "adjusted"]);
    assert.deepEqual(w.rows(`SELECT state, grade_id, claim_id, claimed_until, attempts FROM ${T}`), [{ state: "pending", grade_id: g, claim_id: null, claimed_until: null, attempts: 0 }]);
    assert.deepEqual(w.rows("SELECT why, want_score FROM ask_requests"), [{ why: "It names a customer", want_score: 85 }]);
    const tap = await again(w, req, { why: "changed" });
    assert.equal(tap.status, 200);
    assert.equal(w.rows("SELECT why FROM ask_requests")[0].why, "It names a customer");
    assert.deepEqual(events(w).map((e) => e[0]), ["asked", "grade_again"]);
    assert.deepEqual(events(w)[1][2], { pipeline, item_id: id, grade_id: g });
    const claim = await request(worker, w.env, "POST", pipeline === "aux" ? "/v1/aux/claim" : "/v1/queue/claim", { role: "grader", body: { limit: 5 } });
    assert.deepEqual(claim.body.items.map((i) => i.item_id), [id]);
    assert.doesNotMatch(JSON.stringify(claim.body), /names a customer/);
  }
});

test("RG-2: refusals", async () => {
  const w = world();
  const f = await send(w.env, { kind: "find", input: "A synthetic headline nobody collected" });
  const none = await again(w, f.request.id);
  assert.deepEqual([none.status, none.error], [409, "Zenith has no grade for this yet"]);
  w.cov("https://news.example.com/wait", "A synthetic story still waiting");
  const ask = async (input) => again(w, (await send(w.env, { kind: "find", input })).request.id);
  const wait = await ask("https://news.example.com/wait");
  assert.deepEqual([wait.status, wait.error], [409, "Zenith has no grade for this yet"]);
  const sk = w.cov("https://news.example.com/skip", "A synthetic story left out", { state: "skipped", reason: "not_named" });
  assert.ok(sk);
  assert.equal((await ask("https://news.example.com/skip")).status, 409);
  assert.equal(w.rows("SELECT COUNT(*) AS n FROM ask_requests WHERE state = 'queued'")[0].n, 0);
  const id = w.cov("https://news.example.com/one", "A synthetic story graded once"); w.grade("coverage", id, 50);
  const r = await ask("https://news.example.com/one");
  assert.deepEqual([r.status, r.outcome, r.item.state], [200, "adjusted", "pending"]);
  assert.equal((await send(w.env, { kind: "grade", input: "https://news.example.com/one" })).status, 400, "a grade needs its request");
});

test("ST-1: done when the grade lands, and for a re-grade only when it is a new one", async () => {
  for (const pipeline of ["coverage", "aux"]) {
    const w = world();
    const { id, req, T } = await graded(w, pipeline);
    await again(w, req);
    assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 0, moved: 0 });
    const g2 = w.grade(pipeline, id, 88);
    assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 1, stuck: 0, moved: 0 });
    assert.deepEqual(reqs(w), [{ id: req, kind: "grade", state: "done", outcome: "adjusted" }]);
    assert.deepEqual(events(w).at(-1), ["done", "zenith", { pipeline, item_id: id, grade_id: g2 }]);
    assert.deepEqual(await settleAsk(w.env, NOW), { open: 0, done: 0, stuck: 0, moved: 0 });
    assert.equal(w.rows(`SELECT state FROM ${T}`)[0].state, "graded");
    // Asked once more after that: a new old grade, and open until the next one.
    await again(w, req);
    assert.deepEqual(events(w).at(-1), ["grade_again", "app", { pipeline, item_id: id, grade_id: g2 }]);
    assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 0, moved: 0 });
  }
});

test("ST-2: a re-grade out of tries keeps its old grade, and the request says so", async () => {
  for (const pipeline of ["coverage", "aux"]) {
    for (const how of ["tries", "marked"]) {
      const w = world();
      const { id, g, req, T } = await graded(w, pipeline);
      await again(w, req);
      // The last claim's lease is still running: not yet.
      w.env.DB.db.prepare(`UPDATE ${T} SET state = 'claimed', claim_id = 'c', claimed_until = ?, attempts = 4`).run(new Date(NOW + HOUR).toISOString());
      assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 0, moved: 0 });
      if (how === "tries") w.env.DB.db.prepare(`UPDATE ${T} SET claimed_until = ?`).run(ago(HOUR));
      else w.env.DB.db.prepare(`UPDATE ${T} SET state = 'skipped', skip_reason = 'grading_failed', claimed_until = NULL`).run();
      assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 1, moved: 0 });
      assert.deepEqual(w.rows(`SELECT id, state, skip_reason, grade_id, claim_id FROM ${T}`), [{ id, state: "graded", skip_reason: null, grade_id: g, claim_id: null }], `${pipeline} ${how}`);
      assert.deepEqual(reqs(w), [{ id: req, kind: "grade", state: "stuck", outcome: "failed" }]);
      assert.deepEqual(events(w).at(-1), ["stuck", "zenith", { pipeline, item_id: id, reason: "grading_failed" }]);
      w.env.DB.db.prepare(`UPDATE ${T} SET nm_first_seen = ?`).run(new Date().toISOString());
      const feed = await (await feedHandlers(w.env)[pipeline]("order=newest&min_score=40&days=30")).json();
      assert.deepEqual(feed.items.map((i) => [i.item_id, i.score]), [[id, 62]], "its card is back");
    }
  }
});

test("ST-3: an added article that will not be graded is stuck, with its reason", async () => {
  const set = (w, T, sql) => w.env.DB.db.prepare(`UPDATE ${T} SET ${sql} WHERE source_key = 'ask_added'`).run();
  for (const [ticker, act, reason] of [
    ["RCAT", (w, T) => set(w, T, "state = 'skipped', skip_reason = 'grading_failed'"), "grading_failed"],
    ["RCAT", (w, T) => set(w, T, `attempts = 4, claimed_until = '${ago(HOUR)}'`), "grading_failed"],
    ["other", (w, T) => set(w, T, "state = 'skipped', skip_reason = 'muted_source'"), "left_out"],
    ["other", (w, T, id) => w.grade("aux", id, 20, { as: "covered" }), "covered"],
    ["other", (w) => w.env.DB.db.prepare("UPDATE ask_requests SET item_id = 4242").run(), "gone"],
  ]) {
    const w = world();
    const r = await send(w.env, { kind: "miss", input: "A synthetic story added by hand https://locked.example.net/a", ticker }, { tickers: TICKERS });
    assert.equal(r.request.state, "queued", r.error);
    assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 0, moved: 0 });
    act(w, ticker === "other" ? "aux_items" : "items", r.item.item_id);
    assert.deepEqual(await settleAsk(w.env, NOW), { open: 1, done: 0, stuck: 1, moved: 0 }, reason);
    assert.deepEqual(events(w).at(-1)[2].reason, reason);
    assert.deepEqual([reqs(w)[0].state, reqs(w)[0].outcome], ["stuck", "failed"]);
  }
});

test("ST-4: with ASK off nothing is read, and the ingest answers as before", async () => {
  for (const ASK of [undefined, "", "off", "1"]) {
    const w = world({ ASK });
    const seen = [];
    const DB = { db: w.env.DB.db, prepare: (s) => { seen.push(s); return w.env.DB.prepare(s); }, batch: (s) => w.env.DB.batch(s), exec: (s) => w.env.DB.exec(s) };
    assert.equal(await settleAsk({ ...w.env, DB }, NOW), null);
    assert.equal(seen.length, 0);
    const out = await ingestAux({ ...w.env, DB });
    assert.equal(typeof out.scanned, "number");
    assert.ok(seen.length > 0 && !seen.some((s) => /ask_/.test(s)));
  }
});

test("ST-5: it runs when the news read throws, and a failure of its own never reaches the ingest", async () => {
  const w = world();
  const { id, req } = await graded(w);
  await again(w, req);
  w.grade("coverage", id, 91);
  const broken = { prepare: () => { throw new Error("news is down"); }, batch: () => { throw new Error("news is down"); } };
  await assert.rejects(ingestAux({ ...w.env, NEWS: broken }), /news is down/);
  assert.equal(reqs(w)[0].state, "done");

  const w2 = world();
  const DB = { db: w2.env.DB.db, batch: (s) => w2.env.DB.batch(s), exec: (s) => w2.env.DB.exec(s),
    prepare: (s) => { if (/ask_/.test(s)) throw new Error("no such table: private"); return w2.env.DB.prepare(s); } };
  const err = mock.method(console, "error", () => {});
  try {
    assert.equal(typeof (await ingestAux({ ...w2.env, DB })).scanned, "number");
    assert.deepEqual(err.mock.calls.map((c) => c.arguments), [["ask: settle failed", "Error"]]);
  } finally { err.mock.restore(); }
});
