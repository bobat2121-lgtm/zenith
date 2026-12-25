// The desk of the call transcripts' website (feed/src/desk.js): every request of both readers is counted, the main Zenith
// is never refused while the copies read nothing, and no 60 minutes with a copy's request in them hold more than 15. Also
// when calls run at the same time. Times are given to each call, so no test waits.
import test from "node:test";
import assert from "node:assert/strict";
import { LEVEL, SQL, done, finish, here, linkDone, markCoverage, reserve, resume, slot } from "../feed/src/desk.js";
import { backoffNow } from "../worker/src/block-steps.js";
import { SA_POLICY } from "../worker/src/transcript-pages.js";
import { iso, quiet } from "./helpers/feed.js";
import { HOUR, MIN, deskOf, most, openFeed, past, requestsOf, setDesk } from "./helpers/feed-site.js";

const T0 = Date.parse("2026-11-10T21:00:00.000Z"), SEC = 1000, DAY = 24 * HOUR;
const NONE = { paused_until: null, reason: null, unconfirmed: [], waiting_since: null };
const kinds = (env) => requestsOf(env).map((r) => r.kind);
const ask = (env, kind, now, over = {}) => reserve(env, { kind, ...over }, now);
// A copy's request that went well: a slot, and its end a second later.
async function copyAsks(env, kind, now, over) {
  const r = await ask(env, kind, now, over);
  if (r.id) await finish(env, r.id, { status: "ok" }, now + SEC);
  return r.id ? "ok" : r.word;
}
async function ownerAsks(env, now, status = "ok") {
  const word = await slot(env, { now });
  if (word === "ok") await done(env, status, null, { now: now + SEC });
  return word;
}

test("the main Zenith alone: 20 requests in 50 minutes across the hour, each counted and none refused", async () => {
  const env = openFeed(T0);
  for (let i = 0; i < 20; i++) assert.equal(await ownerAsks(env, T0 - 25 * MIN + i * 2.5 * MIN), "ok");
  assert.deepEqual(kinds(env), Array(20).fill("owner"));
  assert.ok(requestsOf(env).every((r) => Date.parse(r.ended_at) - Date.parse(r.at) === SEC));
  setDesk(env, { here_at: iso(T0 + 23 * MIN) });
  assert.equal(await copyAsks(env, "coverage", T0 + 23 * MIN), "wait", "nothing is left for a copy then");
  // From the start too: no check-in, and the copies' reading stopped by hand.
  const fresh = openFeed(T0, { stopped: 1, here_at: null, serve_from: null });
  for (let i = 0; i < 20; i++) assert.equal(await ownerAsks(fresh, T0 + i * MIN), "ok");
});

test("both readers: a copy's request leaves 3 of 15 free, and for an hour after it the main Zenith is held to 15", async () => {
  const env = openFeed(T0);
  past(env, T0, "owner", [50, 45, 40, 35, 30, 25, 20, 15, 10, 8, 6]);
  assert.equal(await copyAsks(env, "coverage", T0), "ok", "11 came before it");
  assert.equal(await copyAsks(env, "coverage", T0 + 20 * SEC), "wait", "12 did");
  for (let i = 1; i <= 3; i++) assert.equal(await ownerAsks(env, T0 + i * MIN), "ok");
  assert.equal(await slot(env, { now: T0 + 4 * MIN }), "wait", "15 in the hour, one of them a copy's");
  assert.equal(await slot(env, { now: T0 + 10 * MIN }), "wait");
  assert.equal(await slot(env, { now: T0 + 10 * MIN + 1 }), "ok", "the first one has left the hour");
});

test("copies that ask all the time get 7, auxiliary names 5 of them; the main Zenith always finds 8", async () => {
  for (const [first, most7] of [["aux", 5], ["coverage", 7]]) {
    const env = openFeed(T0);
    let n = 0;
    for (let i = 0; i < 20; i++) if (await copyAsks(env, first, T0 + i * 20 * SEC) === "ok") n++;
    assert.equal(n, most7, first);
    if (first === "aux") for (const want of ["ok", "ok", "wait"]) assert.equal(await copyAsks(env, "coverage", T0 + (n++) * 100 * SEC), want);
    for (let i = 0; i < 8; i++) assert.equal(await ownerAsks(env, T0 + 20 * MIN + i * 5 * SEC), "ok");
    assert.equal(await slot(env, { now: T0 + 25 * MIN }), "wait");
  }
});

test("calls at the same time never pass a limit together: one copy's request goes out, and 15 are the most", async () => {
  const env = openFeed(T0);
  const all = await Promise.all(Array.from({ length: 12 }, () => ask(env, "coverage", T0)));
  assert.equal(all.filter((r) => r.id).length, 1);
  assert.ok(all.filter((r) => !r.id).every((r) => r.word === "space" && r.out));
  await finish(env, all.find((r) => r.id).id, { status: "ok" }, T0 + SEC);
  const words = await Promise.all(Array.from({ length: 30 }, () => slot(env, { now: T0 + 5 * SEC })));
  assert.equal(words.filter((w) => w === "ok").length, 14);
  assert.equal(words.filter((w) => w === "wait").length, 16);
  assert.equal(requestsOf(env).length, 15);
  // The slot is taken by the statement itself, not by what a call read before it.
  for (const q of [SQL.ownerSlot, SQL.analystsSlot]) assert.match(q, /^INSERT INTO desk_requests [^;]*SELECT[^;]*COUNT\(\*\)[^;]*= 'ok'$/);
});

test("a slot that was not used comes back; an end without a slot counts once; a slot without its end stays counted", async () => {
  const env = openFeed(T0);
  await slot(env, { now: T0 });
  assert.equal(await done(env, "not_sent", null, { now: T0 + 5 }), true);
  assert.deepEqual(requestsOf(env), []);
  await done(env, "not_sent", null, { now: T0 + 6 });
  await done(env, "ok", null, { now: T0 + SEC });
  assert.deepEqual(requestsOf(env).map((r) => [r.kind, r.at, r.ended_at]), [["owner", iso(T0 + SEC), iso(T0 + SEC)]]);
  await slot(env, { now: T0 + MIN });
  await done(env, "ok", null, { now: T0 + MIN + 12 * SEC });
  assert.equal(requestsOf(env).length, 2, "an end that comes late still belongs to its request");
  await slot(env, { now: T0 + 2 * MIN });
  await done(env, "ok", null, { now: T0 + 7 * MIN });
  assert.deepEqual(requestsOf(env).map((r) => r.ended_at === null), [false, false, true, false], "one of a later run is another request");
});

test("space: a copy's request starts 10 seconds after the end of any other; the main Zenith hears soon until 3 seconds after a copy's", async () => {
  const env = openFeed(T0);
  await slot(env, { now: T0 });
  assert.deepEqual(await ask(env, "coverage", T0 + 2 * SEC), { word: "space", until: T0 + 10 * SEC, out: true });
  await done(env, "ok", null, { now: T0 + 4 * SEC });
  for (const kind of ["coverage", "aux", "paste"]) assert.deepEqual(await ask(env, kind, T0 + 14 * SEC - 1), { word: "space", until: T0 + 14 * SEC, out: false });
  const { id } = await ask(env, "aux", T0 + 14 * SEC);
  assert.equal(await slot(env, { now: T0 + 15 * SEC }), "soon");
  await finish(env, id, { status: "ok" }, T0 + 16 * SEC);
  assert.equal(await slot(env, { now: T0 + 19 * SEC - 1 }), "soon");
  assert.equal(await slot(env, { now: T0 + 19 * SEC }), "ok");
  // Its end never came: after 10 seconds nobody waits for it.
  assert.equal((await ask(env, "aux", T0 + 29 * SEC - 1)).word, "space");
  assert.ok((await ask(env, "aux", T0 + 29 * SEC)).id);
  assert.equal(await slot(env, { now: T0 + 39 * SEC - 1 }), "soon");
  assert.equal(await slot(env, { now: T0 + 39 * SEC }), "ok");
});

test("lists for the copies: one in 4 minutes, all copies together", async () => {
  const env = openFeed(T0);
  assert.equal(await copyAsks(env, "coverage", T0, { list: true }), "ok");
  assert.equal(await copyAsks(env, "coverage", T0 + 4 * MIN - 1, { list: true }), "wait");
  assert.equal(await copyAsks(env, "coverage", T0 + 2 * MIN), "ok", "a call page may go in between");
  assert.equal(await copyAsks(env, "coverage", T0 + 4 * MIN, { list: true }), "ok");
});

test("coverage first: its mark holds auxiliary asks back for 6 minutes, and nobody else", async () => {
  const env = openFeed(T0);
  past(env, T0, "owner", [55, 50, 45, 40, 30, 20, 10, 5]);
  past(env, T0, "aux", [58, 57, 48, 25]);
  assert.equal(await copyAsks(env, "coverage", T0), "wait");
  await markCoverage(env, T0);
  const later = T0 + 5.5 * MIN; // three have left the hour
  assert.equal(await copyAsks(env, "aux", later), "wait");
  assert.equal(await copyAsks(env, "paste", later, { aux: true }), "wait");
  assert.equal(await copyAsks(env, "coverage", later), "ok");
  assert.equal(await copyAsks(env, "aux", T0 + 6 * MIN), "ok", "a mark of 6 minutes holds nobody");
});

test("the check-in: without one for 15 minutes the copies hear no_owner, and after it they wait 60 minutes more", async () => {
  const env = openFeed(T0, { here_at: null, serve_from: null });
  assert.equal((await ask(env, "coverage", T0)).word, "no_owner");
  for (let m = 0; m <= 60; m += 5) await here(env, NONE, { now: T0 + m * MIN });
  assert.equal((await ask(env, "coverage", T0 + HOUR - 1)).word, "wait");
  assert.equal(await copyAsks(env, "coverage", T0 + HOUR), "ok");
  assert.equal(await copyAsks(env, "coverage", T0 + 75 * MIN), "ok", "15 minutes after the last one");
  assert.equal((await ask(env, "coverage", T0 + 75 * MIN + 1)).word, "no_owner");
  await here(env, NONE, { now: T0 + 76 * MIN });
  assert.equal((await ask(env, "coverage", T0 + 77 * MIN)).word, "wait");
  for (let m = 81; m <= 136; m += 5) await here(env, NONE, { now: T0 + m * MIN });
  assert.equal(await copyAsks(env, "coverage", T0 + 136 * MIN), "ok");
});

test("requests the desk did not confirm: added by the check-in, each once, before the copies are served again", async () => {
  const env = openFeed(T0);
  await slot(env, { now: T0 - 20 * MIN }); // the desk counted this one, and its answer got lost
  const missed = [T0 - 20 * MIN - 300, T0 - 30 * MIN, T0 - 30 * MIN + 4 * SEC, T0 - 40 * MIN].map(iso);
  for (let i = 0; i < 2; i++) await here(env, { ...NONE, unconfirmed: [...missed, "not a time", iso(T0 - 3 * HOUR), iso(T0 + HOUR)] }, { now: T0 + i * MIN });
  assert.deepEqual(requestsOf(env).map((r) => r.at), [T0 - 40 * MIN, T0 - 30 * MIN, T0 - 30 * MIN + 4 * SEC, T0 - 20 * MIN].map(iso));
  past(env, T0, "owner", [9, 8, 7, 6, 5, 4, 3]);
  assert.equal(await copyAsks(env, "coverage", T0 + 2 * MIN), "ok");
  past(env, T0, "owner", 2);
  assert.equal(await copyAsks(env, "coverage", T0 + 3 * MIN), "wait", "with those four there are 12");
});

test("a request the desk missed is never taken for the one just before it, and one it counted too late to say so counts once", async () => {
  const env = openFeed(T0), at = (min, ms) => T0 - min * MIN + ms;
  // A redirect: the first request is confirmed, the slot for the second never reached the desk.
  await slot(env, { now: at(50, 0) });
  await done(env, "redirect", null, { now: at(50, 300) });
  // The same, and the second was counted; only its answer got lost.
  await slot(env, { now: at(40, 0) });
  await done(env, "redirect", null, { now: at(40, 300) });
  await slot(env, { now: at(40, 420) });
  // The first of two was counted after the caller had stopped waiting, so the second was not asked for.
  await slot(env, { now: at(30, 500) });
  // No slot was given, and the answer to the end of the request got lost.
  await done(env, "ok", null, { now: at(20, 700) });
  const unconfirmed = [at(50, 400), at(40, 400), at(30, 0), at(30, 400), at(20, 0)].map(iso);
  for (let i = 0; i < 2; i++) {
    await here(env, { ...NONE, unconfirmed }, { now: T0 + i * MIN });
    assert.deepEqual([50, 40, 30, 20].map((m) => requestsOf(env).filter((r) => Math.abs(Date.parse(r.at) - at(m, 0)) < MIN).length), [2, 2, 2, 1]);
  }
});

test("the main Zenith heard only wait: after 30 minutes the copies stop, until it gets a slot; after 60 for an hour more", async () => {
  const waits = (min, now) => ({ ...NONE, waiting_since: iso(now - min * MIN) });
  const env = openFeed(T0);
  await here(env, waits(29, T0), { now: T0 });
  assert.equal(await copyAsks(env, "coverage", T0), "ok");
  await here(env, waits(30, T0 + MIN), { now: T0 + MIN });
  assert.equal(await copyAsks(env, "coverage", T0 + 2 * MIN), "wait");
  assert.equal(await ownerAsks(env, T0 + 3 * MIN), "ok");
  assert.equal(deskOf(env).waiting_since, null);
  assert.equal(await copyAsks(env, "coverage", T0 + 4 * MIN), "ok");

  // It had gone on alone. The slot ends the waiting, or the check-in when the slot's answer was lost.
  for (const end of [(at) => ownerAsks(env, at), (at) => here(env, NONE, { now: at }), (at) => here(env, waits(1, at), { now: at })]) {
    const at = T0 + 3 * HOUR;
    setDesk(env, { here_at: iso(at - MIN), serve_from: iso(T0), waiting_since: iso(at - 61 * MIN) });
    env.DB.exec("DELETE FROM desk_requests");
    assert.equal(await copyAsks(env, "coverage", at), "wait");
    await end(at);
    for (let m = 5; m <= 60; m += 5) await here(env, NONE, { now: at + m * MIN });
    assert.equal(await copyAsks(env, "coverage", at + HOUR - 1), "wait");
    assert.equal(await copyAsks(env, "coverage", at + HOUR), "ok");
  }
});

test("a desk that says wait to the main Zenith alone: no 60 minutes with a copy's request in them hold more than 15", async () => {
  // The fault: the main Zenith hears "wait" whatever the desk holds, and after an hour goes on by itself, 2 a run.
  const env = openFeed(T0);
  const times = [], theirs = [];
  for (let m = 0; m < 5 * 60; m += 5) {
    const now = T0 + m * MIN;
    if (m >= 60) for (const s of [0, 5]) { times.push(now + s * SEC); await done(env, "ok", null, { now: now + s * SEC }); }
    await here(env, { ...NONE, waiting_since: iso(T0) }, { now: now + 8 * SEC });
    for (let k = 1; k <= 4; k++) if (await copyAsks(env, "coverage", now + k * MIN) === "ok") { times.push(now + k * MIN); theirs.push(now + k * MIN); }
  }
  assert.ok(theirs.length >= 5 && theirs.every((t) => t < T0 + 30 * MIN), "the copies read for half an hour");
  assert.ok(most(times.sort((a, b) => a - b), HOUR, theirs) <= 15);
});

test("a block pauses both readers, and only the pause of the reader that saw it is set", async () => {
  const env = openFeed(T0);
  // Seen by the main Zenith: the copies stop at once; the main Zenith obeys its own row.
  await slot(env, { now: T0 });
  await done(env, "http_429", 45 * MIN, { now: T0 + SEC });
  assert.deepEqual([deskOf(env).owner_paused_until, deskOf(env).owner_pause_reason, deskOf(env).own_paused_until], [iso(T0 + SEC + 45 * MIN), "http_429 step 1", null]);
  assert.equal((await ask(env, "coverage", T0 + MIN)).word, "paused");
  assert.equal(await slot(env, { now: T0 + MIN }), "ok");
  // Its check-in says what holds, also that nothing does.
  assert.deepEqual(await here(env, NONE, { now: T0 + 2 * MIN }), { paused_until: null, reason: null, pause_ended_at: null });
  assert.equal(await copyAsks(env, "coverage", T0 + 3 * MIN), "ok");

  // Seen by the copies' reader: both stop, and no check-in ends it.
  const at = T0 + 4 * MIN, r = await ask(env, "coverage", at);
  await finish(env, r.id, { status: "http_503", retryAfterMs: 2 * HOUR }, at + SEC);
  const until = iso(at + SEC + 2 * HOUR);
  assert.equal(await slot(env, { now: at + MIN }), "paused");
  assert.deepEqual(await here(env, NONE, { now: at + MIN }), { paused_until: until, reason: "http_503 step 2", pause_ended_at: null });
  assert.equal(await slot(env, { now: at + 2 * MIN }), "paused");
  assert.equal((await ask(env, "coverage", at + 2 * MIN)).word, "paused");
  assert.equal(await slot(env, { now: Date.parse(until) }), "ok");
  assert.deepEqual(await here(env, NONE, { now: Date.parse(until) + 1 }), { paused_until: null, reason: null, pause_ended_at: until });
});

test("a terms pause and a block at the same time: each ends by itself alone", async () => {
  const env = openFeed(T0), terms = { ...NONE, paused_until: "9999-01-01T00:00:00Z", reason: "terms_changed" };
  await here(env, terms, { now: T0 });
  assert.equal((await ask(env, "coverage", T0)).word, "paused");
  setDesk(env, { own_paused_until: iso(T0 + 4 * HOUR), own_pause_reason: "http_429 step 4" });
  await here(env, NONE, { now: T0 + MIN }); // the terms were read
  assert.equal((await ask(env, "coverage", T0 + MIN)).word, "paused");
  assert.equal(await slot(env, { now: T0 + MIN }), "paused");
  await here(env, terms, { now: T0 + 2 * MIN });
  assert.equal(await resume(env, { now: T0 + 2 * MIN }), true);
  assert.equal(await slot(env, { now: T0 + 2 * MIN }), "ok");
  assert.equal((await ask(env, "coverage", T0 + 3 * MIN)).word, "paused", "the terms pause still stands");
  assert.deepEqual(await here(env, NONE, { now: T0 + 4 * MIN }), { paused_until: null, reason: null, pause_ended_at: iso(T0 + 2 * MIN) });
  assert.equal(await resume(env, { now: T0 + 5 * MIN }), true, "without a pause it changes nothing");
  assert.equal(deskOf(env).own_paused_until, iso(T0 + 2 * MIN));
});

test("after a block the level halves, 2 come back a day, and the copies get half of it", async () => {
  const env = openFeed(T0), r = await ask(env, "coverage", T0);
  await finish(env, r.id, { status: "http_429", retryAfterMs: null }, T0);
  assert.deepEqual([deskOf(env).level, deskOf(env).step, deskOf(env).level_by], [7, 1, "analysts"]);
  await resume(env, { now: T0 + 1 });
  // It holds for the main Zenith too, with no copy's request in the hour.
  env.DB.exec("DELETE FROM desk_requests");
  for (let i = 1; i <= 7; i++) assert.equal(await ownerAsks(env, T0 + i * MIN), "ok");
  assert.equal(await slot(env, { now: T0 + 8 * MIN }), "wait");
  // The copies: half of 7, and 3 of the 7 stay free.
  env.DB.exec("DELETE FROM desk_requests");
  setDesk(env, { here_at: iso(T0 + 12 * MIN) });
  for (const want of ["ok", "ok", "ok", "wait"]) assert.equal(await copyAsks(env, "coverage", T0 + 10 * MIN + 1 + requestsOf(env).length * MIN), want);
  env.DB.exec("DELETE FROM desk_requests");
  past(env, T0 + 10 * MIN, "owner", [1, 2, 3, 4]);
  assert.equal(await copyAsks(env, "coverage", T0 + 10 * MIN), "wait");

  // The level the statements use is the one of the owner's reader (block-steps.js), at any time after the block.
  for (const [l, hours] of [[7, 0], [7, 23.99], [7, 24], [4, 47], [4, 49], [4, 24 * 6], [9, 24 * 30], [7, -0.1]]) {
    setDesk(env, { level: l, level_at: iso(T0) });
    const now = T0 + hours * HOUR, [{ n }] = env.DB.rows(`SELECT ${LEVEL} AS n FROM desk d`, iso(now));
    assert.equal(n, backoffNow({ backoff: { step: 1, level: l, at: iso(T0) } }, SA_POLICY, now).level, `${l} after ${hours} h`);
  }
  // Back at 15 the block is forgotten: the main Zenith alone is not refused any more.
  setDesk(env, { level: 7, level_at: iso(T0 - 4 * DAY), here_at: iso(T0) });
  env.DB.exec("DELETE FROM desk_requests");
  for (let i = 1; i <= 18; i++) assert.equal(await ownerAsks(env, T0 + i * MIN), "ok");
});

test("two blocks at the same time count as two; a block the main Zenith sees leaves its own level to itself", async () => {
  const env = openFeed(T0);
  await slot(env, { now: T0 });
  await Promise.all([done(env, "http_429", null, { now: T0 }), linkDone(env, "http_429", null, T0)]);
  assert.deepEqual([deskOf(env).step, deskOf(env).level], [2, 4]);

  const own = openFeed(T0);
  await slot(own, { now: T0 });
  await done(own, "http_403", null, { now: T0 });
  assert.equal(deskOf(own).level_by, "owner");
  await here(own, NONE, { now: T0 + MIN });
  for (let i = 0; i < 16; i++) assert.equal(await ownerAsks(own, T0 + (i + 1) * MIN), "ok", "the desk does not add its count to the main Zenith's");
  for (const status of ["http_500", "http_404", "error_timeout", "too_large", "redirect", "refused", "http_503"]) {
    await slot(own, { now: T0 + 2 * HOUR });
    await done(own, status, null, { now: T0 + 2 * HOUR });
  }
  assert.equal(deskOf(own).step, 1, "nothing else is a block, a 503 without Retry-After neither");
});

test("pasted links: 2 an hour, all copies together; a 403 pauses nobody, a 429 pauses both readers", async () => {
  const env = openFeed(T0);
  const paste = async (now, status, wait = null) => { const r = await ask(env, "paste", now, { link: true }); if (r.id) await linkDone(env, status, wait, now + SEC); return r.id ? "ok" : r.word; };
  assert.equal(await paste(T0, "http_403"), "ok");
  assert.equal(await paste(T0 + MIN, "http_403"), "ok");
  assert.equal(await paste(T0 + 2 * MIN, "ok"), "wait");
  assert.deepEqual([deskOf(env).level, deskOf(env).own_paused_until, kinds(env).length], [null, null, 2], "counted, and that is all");
  assert.equal(await copyAsks(env, "coverage", T0 + 3 * MIN), "ok");
  assert.equal(await paste(T0 + 62 * MIN, "http_429"), "no_owner");
  await here(env, NONE, { now: T0 + 62 * MIN });
  setDesk(env, { serve_from: null });
  assert.equal(await paste(T0 + 62 * MIN, "http_429", 60 * MIN), "ok");
  assert.equal(await slot(env, { now: T0 + 63 * MIN }), "paused");

  // After the pause a look goes first.
  const later = T0 + 130 * MIN;
  await here(env, NONE, { now: later });
  setDesk(env, { serve_from: null });
  assert.equal(await paste(later, "ok"), "look");
  assert.equal(await copyAsks(env, "coverage", later), "ok");
  assert.equal(await paste(later + MIN, "ok"), "ok");
  // Also after a pause of the main Zenith's, which leaves nothing behind when it ends.
  await here(env, { ...NONE, paused_until: iso(later + 3 * MIN), reason: "errors" }, { now: later + 2 * MIN });
  await here(env, NONE, { now: later + 7 * MIN });
  assert.equal((await ask(env, "paste", later + 8 * MIN, { link: true })).word, "look");
});

test("the check-in clears what is old: requests after 2 hours, pages 3 days after their last read, made-up pages never", async () => {
  const env = openFeed(T0), put = env.DB.db.prepare("INSERT INTO transcript_pages (url, test, kind, read_at, status) VALUES (?, ?, 'list', ?, 'ok')");
  past(env, T0, "owner", [121, 119]);
  for (const [url, isTest, days] of [["old", 0, 3.01], ["new", 0, 2.99], ["made-up", 1, 9]]) put.run(url, isTest, iso(T0 - days * DAY));
  await here(env, NONE, { now: T0 });
  assert.deepEqual(env.DB.rows("SELECT url FROM transcript_pages ORDER BY url").map((r) => r.url), ["made-up", "new"]);
  assert.deepEqual(requestsOf(env).map((r) => r.at), [iso(T0 - 119 * MIN)]);
});

test("a fault leaves as one fixed word", async () => {
  const env = { DB: { prepare() { throw new Error("made-up SQL detail"); }, batch() { throw new Error("made-up SQL detail"); } } };
  const { lines } = await quiet(async () => { for (const call of [() => slot(env), () => done(env, "ok"), () => here(env, NONE), () => resume(env)]) await assert.rejects(call(), /^Error: feed_error$/); });
  assert.equal(lines.length, 4);
  assert.doesNotMatch(lines.join("\n"), /made-up/);
});
