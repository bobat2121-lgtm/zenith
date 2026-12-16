// The alarm checker's rules (ops/src/rules.js): when something is an alarm, just before and just after each limit, and
// when an alarm is told. Pure functions, made-up times.
import test from "node:test";
import assert from "node:assert/strict";
import { AGAIN_MS, HOUR, KINDS, MIN, due, goodAnswer, judge, step, told } from "../ops/src/rules.js";

const NOW = Date.parse("2026-12-15T15:00:00.000Z"); // a Tuesday
const ago = (ms) => (ms === null ? null : new Date(NOW - ms).toISOString());
// A Zenith where all is well. Each case changes one part.
function well({ copy = "a00", grading, sources, feed, crons } = {}) {
  return {
    v: 1, copy,
    grading: { waiting: 0, oldest_at: null, graded_at: ago(5 * HOUR), run_at: ago(20 * MIN), ...grading },
    sources: { followed: 12, late: 0, ...sources },
    feed: copy === null ? null : { ok_at: ago(MIN), unknown: 0, ...feed },
    crons: { since: ago(30 * 24 * HOUR), tick: ago(MIN), am: ago(3 * HOUR), pm: ago(17 * HOUR), week: ago(26 * HOUR), ...crons },
  };
}
const wrong = (over, isOpen) => Object.entries(judge(well(over), NOW, isOpen)).filter(([, v]) => v).map(([k]) => k);

test("rules: nothing is wrong on a good day, in a quiet night, beside an hourly grader, with paused sources or in a new copy", () => {
  assert.deepEqual(wrong({}), []);
  assert.deepEqual(wrong({ copy: null }), []);
  assert.deepEqual(wrong({ grading: { graded_at: ago(11 * HOUR), run_at: ago(11 * HOUR) } }), [], "nothing waits");
  assert.deepEqual(wrong({ grading: { waiting: 9, oldest_at: ago(58 * MIN), graded_at: ago(59 * MIN), run_at: ago(59 * MIN) } }), [], "the next hourly run is due");
  assert.deepEqual(wrong({ sources: { followed: 0, late: 0 } }), [], "every source paused");
  const first = { since: ago(MIN), tick: ago(MIN), am: null, pm: null, week: null };
  assert.deepEqual(wrong({ grading: { waiting: 400, oldest_at: ago(MIN), graded_at: null, run_at: null }, crons: first }), [], "a new copy has just taken old news in");
  assert.deepEqual(wrong({ crons: { since: null, tick: null, am: null, pm: null, week: null } }), [], "no heartbeat yet: the clock has not started");
});

test("rules: grading has stalled from 60 minutes on, from 75 while a run is on, and any newer grade stops the clock", () => {
  const g = (oldest, graded, run) => judge(well({ grading: { waiting: 3, oldest_at: ago(oldest), graded_at: ago(graded), run_at: ago(run) } }), NOW).grading_stalled;
  assert.equal(g(60 * MIN - 1, 5 * HOUR, HOUR), null);
  assert.deepEqual(g(60 * MIN, 5 * HOUR, HOUR), { n: 3, minutes: 60 });
  assert.equal(g(5 * HOUR, 60 * MIN - 1, HOUR), null);
  assert.deepEqual(g(5 * HOUR, 60 * MIN, HOUR), { n: 3, minutes: 60 });
  assert.deepEqual(g(61 * MIN, null, null), { n: 3, minutes: 61 }, "no grade yet counts as old");
  assert.equal(g(75 * MIN - 1, null, 10 * MIN - 1), null, "a run is on");
  assert.deepEqual(g(75 * MIN, null, MIN), { n: 3, minutes: 75 });
  assert.deepEqual(g(61 * MIN, null, 10 * MIN), { n: 3, minutes: 61 }, "that run is over");
});

test("rules: a cron has stopped after 10 minutes, 26 hours or 7 days and 2 hours; one never seen counts from the first heartbeat", () => {
  for (const [k, limit] of [["tick", 10 * MIN], ["am", 26 * HOUR], ["pm", 26 * HOUR], ["week", 170 * HOUR]]) {
    assert.equal(judge(well({ crons: { [k]: ago(limit) } }), NOW).cron_stopped, null, k);
    assert.deepEqual(judge(well({ crons: { [k]: ago(limit + 1) } }), NOW).cron_stopped, { n: 1, minutes: limit / MIN }, k);
    assert.equal(judge(well({ crons: { since: ago(limit), tick: ago(1), am: ago(1), pm: ago(1), week: ago(1), [k]: null } }), NOW).cron_stopped, null, k);
    assert.equal(judge(well({ crons: { since: ago(limit + 1), tick: ago(1), am: ago(1), pm: ago(1), week: ago(1), [k]: null } }), NOW).cron_stopped.n, 1, k);
  }
  assert.deepEqual(judge(well({ copy: null, crons: { tick: ago(HOUR), am: ago(27 * HOUR) } }), NOW).cron_stopped, { n: 2, minutes: 27 * 60 });
});

test("rules: the feed is stale after 5 minutes or when it never answered; late and unknown sources from the first one", () => {
  const feed = (ms) => judge(well({ feed: { ok_at: ago(ms) } }), NOW).feed_stale;
  assert.equal(feed(5 * MIN), null);
  assert.deepEqual(feed(5 * MIN + 1), { n: null, minutes: 5 });
  assert.deepEqual(feed(null), { n: null, minutes: null });
  assert.deepEqual(judge(well({ sources: { late: 2 }, feed: { unknown: 1 } }), NOW), { cron_stopped: null, grading_stalled: null, feed_stale: null, sources_late: { n: 2, minutes: null }, sources_unknown: { n: 1, minutes: null } });
  assert.deepEqual(judge(well({ copy: null, sources: { late: 2 } }), NOW), { cron_stopped: null, grading_stalled: null, sources_late: { n: 2, minutes: null } }, "the main Zenith has no feed");
});

test("rules: one cause, one alarm", () => {
  const all = { sources: { late: 3 }, feed: { ok_at: ago(40 * MIN), unknown: 2 }, crons: { tick: ago(40 * MIN) } };
  assert.deepEqual(wrong(all), ["cron_stopped"]);
  assert.ok(!("feed_stale" in judge(well(all), NOW)), "not judged, so an alarm that is open stays as it is");
  assert.deepEqual(wrong({ ...all, crons: { tick: ago(7 * MIN) }, feed: { ok_at: ago(8 * MIN), unknown: 2 } }), [], "the cron is quiet and not yet called stopped: wait for that answer");
  assert.deepEqual(wrong({ ...all, crons: {} }), ["feed_stale"]);
  // The feed has just come back: the sources wait until its alarm is closed.
  const back = { sources: { late: 3 }, feed: { unknown: 2 } };
  assert.deepEqual(wrong(back, (k) => k === "feed_stale"), []);
  assert.deepEqual(wrong(back, (k) => k === "cron_stopped"), []);
  assert.deepEqual(wrong(back), ["sources_late", "sources_unknown"]);
  assert.deepEqual(wrong({ ...all, copy: null, feed: undefined }), ["cron_stopped", "sources_late"], "the main Zenith's sources are another Worker's, so its own cron says nothing about them");
});

test("rules: an answer of another shape, of another copy or with any other text is no answer", () => {
  assert.ok(goodAnswer(well(), "a00") && goodAnswer(well({ copy: null }), null));
  assert.ok(!goodAnswer(well(), "a99") && !goodAnswer(well(), null) && !goodAnswer(well({ copy: null }), "a00"));
  for (const bad of [null, undefined, "ok", [], {}, { ...well(), v: 2 }, { ...well(), title: "x" }, well({ grading: { why: "x" } }), well({ grading: { waiting: "3" } }), well({ grading: { waiting: -1 } }),
    well({ grading: { oldest_at: "Testco opens a plant" } }), well({ sources: { late: 1.5 } }), well({ sources: { names: ["x"] } }), { ...well(), feed: null }, well({ feed: { ok_at: 5 } }),
    well({ crons: { tick: "soon" } }), well({ crons: { noon: ago(1) } }), { ...well(), crons: undefined }]) assert.ok(!goodAnswer(bad, "a00"), JSON.stringify(bad));
});

// Plays minutes through step, due and told as check.js does every five minutes. found(min) -> { n } | null | undefined.
function play(kind, found, until, { taken = () => true } = {}) {
  let s = null;
  const said = [];
  for (let m = 0; m <= until; m += 5) {
    const now = NOW + m * MIN, f = found(m);
    s = step(s, f && { minutes: null, ...f }, now);
    const what = due(s, kind, now);
    if (what && taken(m)) { said.push([m, what, s.n]); s = told(s, what, now); }
  }
  return { said, s };
}

test("rules: an open alarm is told at once, after 1 hour, after 4 more, then every 12; two good checks close it, told once", () => {
  const { said } = play("feed_stale", (m) => (m < 1900 ? { n: null } : null), 3000);
  assert.deepEqual(said.map(([m, w]) => [m, w]), [[0, "open"], [60, "still"], [300, "still"], [1020, "still"], [1740, "still"], [1905, "cleared"]]);
});

test("rules: a count that rises is told again, at most hourly, and puts nothing else off; the number waiting on a stalled grader never is", () => {
  const rising = play("sources_late", (m) => ({ n: 1 + Math.floor(m / 20) }), 180).said;
  assert.deepEqual(rising.map(([m, w]) => [m, w]), [[0, "open"], [60, "still"], [120, "more"], [180, "more"]]);
  assert.deepEqual(play("sources_late", (m) => ({ n: m < 70 ? 2 : 1 }), 180).said.map(([m]) => m), [0, 60], "a count that falls says nothing");
  assert.deepEqual(play("grading_stalled", (m) => ({ n: m }), 180).said.map(([m]) => m), [0, 60]);
});

test("rules: an alarm that flaps goes on as the old one; one that opens later is new; what was not judged changes nothing", () => {
  // Bad for 10 minutes, good for 15, again and again: opened once, closed and reopened inside half an hour each time.
  const flap = play("sources_late", (m) => (m % 25 < 10 ? { n: 1 } : null), 24 * 60);
  const opens = flap.said.filter(([, w]) => w === "open").length;
  assert.equal(opens, 1);
  assert.ok(flap.s.opens > 40);
  assert.ok(flap.said.filter(([, w]) => w === "still").length <= 4, JSON.stringify(flap.said));
  const twice = play("sources_late", (m) => (m < 10 || m >= 10 + 5 + AGAIN_MS / MIN + 5 ? { n: 1 } : null), 60).said;
  assert.deepEqual(twice.map(([m, w]) => [m, w]), [[0, "open"], [15, "cleared"], [50, "open"]]);
  assert.deepEqual(play("feed_stale", (m) => (m === 0 ? { n: null } : undefined), 55).said.map(([m]) => m), [0]);
});

test("rules: what could not be sent is told when it can be, if it is still so; an alarm that nobody heard of clears in silence", () => {
  const late = play("sources_late", (m) => (m < 400 ? { n: 1 } : null), 500, { taken: (m) => m >= 300 }).said;
  assert.deepEqual(late.map(([m, w]) => [m, w]), [[300, "open"], [360, "still"], [405, "cleared"]]);
  assert.deepEqual(play("sources_late", (m) => (m < 100 ? { n: 1 } : null), 500, { taken: (m) => m >= 300 }).said, []);
  assert.equal(KINDS.length, 6);
});
