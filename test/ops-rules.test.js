// The alarm checker's rules (ops/src/rules.js): when something is an alarm, just before and just after each limit, and
// when an alarm is told. Pure functions, made-up times.
import test from "node:test";
import assert from "node:assert/strict";
import { AGAIN_MS, HOUR, KINDS, MIN, calmMs, due, goodAnswer, judge, judgeReader, seenWaiting, step, told } from "../ops/src/rules.js";

const NOW = Date.parse("2026-12-15T15:00:00.000Z"); // a Tuesday
const ago = (ms) => (ms === null ? null : new Date(NOW - ms).toISOString());
// A Zenith where all is well. Each case changes one part; of grading, the coverage list's numbers, the other list's (aux)
// and the last run.
function well({ copy = "a00", grading, sources, feed, crons } = {}) {
  return {
    v: 1, copy,
    grading: grades(grading),
    sources: { followed: 12, late: 0, ...sources },
    feed: copy === null ? null : { ok_at: ago(MIN), unknown: 0, ...feed },
    crons: { since: ago(30 * 24 * HOUR), tick: ago(MIN), am: ago(3 * HOUR), pm: ago(17 * HOUR), week: ago(26 * HOUR), ...crons },
  };
}
function grades({ aux, run_at = ago(30 * MIN), ...coverage } = {}) {
  const list = { waiting: 0, oldest_at: null, graded_at: ago(5 * HOUR) };
  return { coverage: { ...list, ...coverage }, aux: { ...list, ...aux }, run_at };
}
const wrong = (over, isOpen) => Object.entries(judge(well(over), NOW, isOpen)).filter(([, v]) => v).map(([k]) => k);

test("rules: nothing is wrong on a good day, in a quiet night, beside an hourly grader or in a new copy", () => {
  assert.deepEqual(wrong({}), []);
  assert.deepEqual(wrong({ copy: null }), []);
  assert.deepEqual(wrong({ grading: { graded_at: ago(11 * HOUR), run_at: ago(11 * HOUR) } }), [], "nothing waits");
  assert.deepEqual(wrong({ grading: { waiting: 9, oldest_at: ago(58 * MIN), graded_at: ago(59 * MIN), run_at: ago(59 * MIN) } }), [], "the next hourly run is due");
  const first = { since: ago(MIN), tick: ago(MIN), am: null, pm: null, week: null };
  assert.deepEqual(wrong({ grading: { waiting: 400, oldest_at: ago(MIN), graded_at: null, run_at: null }, crons: first }), [], "a new copy has just taken old news in");
  assert.deepEqual(wrong({ crons: { since: null, tick: null, am: null, pm: null, week: null } }), [], "no heartbeat yet: the clock has not started");
});

test("rules: grading has stalled from 80 minutes on, from 95 while a run is on, and any newer grade stops the clock", () => {
  const g = (oldest, graded, run, seen) => judge(well({ grading: { waiting: 3, oldest_at: ago(oldest), graded_at: ago(graded), run_at: ago(run) } }), NOW, undefined, seen).grading_stalled;
  for (let m = 59; m < 80; m++) assert.equal(g(m * MIN, 3 * HOUR, (m + 1) * MIN), null, `${m} minutes: an hourly run that starts late`);
  assert.equal(g(80 * MIN - 1, 5 * HOUR, HOUR), null);
  assert.deepEqual(g(80 * MIN, 5 * HOUR, HOUR), { n: 3, minutes: 80 });
  assert.equal(g(5 * HOUR, 80 * MIN - 1, HOUR), null);
  assert.deepEqual(g(5 * HOUR, 80 * MIN, HOUR), { n: 3, minutes: 80 });
  assert.deepEqual(g(81 * MIN, null, null), { n: 3, minutes: 81 }, "no grade yet counts as old");
  assert.equal(g(95 * MIN - 1, null, 20 * MIN - 1), null, "a run is on");
  assert.deepEqual(g(95 * MIN, null, MIN), { n: 3, minutes: 95 });
  assert.deepEqual(g(81 * MIN, null, 20 * MIN), { n: 3, minutes: 81 }, "that run is over");
  // Old in the queue, and waiting for less long than that: the wait counts.
  assert.equal(g(5 * 24 * HOUR, 5 * HOUR, HOUR, { coverage: NOW - 80 * MIN + 1 }), null);
  assert.deepEqual(g(5 * 24 * HOUR, 5 * HOUR, HOUR, { coverage: NOW - 80 * MIN }), { n: 3, minutes: 80 });
  assert.equal(g(10 * MIN, 5 * HOUR, HOUR, { coverage: NOW - 9 * HOUR }), null, "a list that always has something waiting, and a new item");
  // Both lists wait: the longer wait, the newer grade of either, and everything that waits.
  const two = (aux) => judge(well({ grading: { waiting: 3, oldest_at: ago(20 * MIN), aux } }), NOW).grading_stalled;
  assert.deepEqual(two({ waiting: 2, oldest_at: ago(100 * MIN) }), { n: 5, minutes: 100 });
  assert.equal(two({ waiting: 2, oldest_at: ago(100 * MIN), graded_at: ago(79 * MIN) }), null);
});

test("rules: since when a list is seen waiting: from the first check that finds it so, until one finds it empty", () => {
  const a = (coverage, aux) => well({ grading: { waiting: coverage, aux: { waiting: aux } } });
  let s = seenWaiting(undefined, a(0, 2), 100);
  assert.deepEqual(s, { coverage: null, aux: 100 });
  s = seenWaiting(s, a(1, 5), 200);
  assert.deepEqual(s, { coverage: 200, aux: 100 });
  assert.deepEqual(seenWaiting(s, a(1, 0), 300), { coverage: 200, aux: null });
});

test("rules: one list that waits for 3 hours while the other is graded is an alarm of its own, and never beside the big one", () => {
  const j = (aux, over = {}, isOpen) => judge(well({ grading: { waiting: 1, oldest_at: ago(5 * MIN), graded_at: ago(5 * MIN), aux: { waiting: 40, ...aux }, ...over } }), NOW, isOpen);
  assert.equal(j({ oldest_at: ago(7 * HOUR), graded_at: ago(3 * HOUR - 1) }).list_stalled, null);
  assert.deepEqual(j({ oldest_at: ago(7 * HOUR), graded_at: ago(3 * HOUR) }).list_stalled, { n: 40, minutes: 180 });
  assert.equal(j({ oldest_at: ago(3 * HOUR - 1), graded_at: null }).list_stalled, null);
  assert.equal(j({ waiting: 0, oldest_at: null, graded_at: null }).list_stalled, null, "nothing waits there");
  // The other way round, the auxiliary list graded and coverage not.
  assert.deepEqual(judge(well({ grading: { waiting: 6, oldest_at: ago(4 * HOUR), aux: { graded_at: ago(MIN) } } }), NOW).list_stalled, { n: 6, minutes: 240 });
  const all = j({ oldest_at: ago(7 * HOUR) }, { graded_at: ago(6 * HOUR) });
  assert.ok(all.grading_stalled && !("list_stalled" in all));
  assert.ok(!("list_stalled" in j({ oldest_at: ago(7 * HOUR) }, {}, (k) => k === "grading_stalled")), "not judged until the big one is closed");
});

test("rules: a copy that follows no source is an alarm, unless its numbers are old; the main Zenith is not judged for it", () => {
  assert.deepEqual(judge(well({ sources: { followed: 0 } }), NOW).no_sources, { n: null, minutes: null });
  assert.equal(judge(well({ sources: { followed: 1 } }), NOW).no_sources, null);
  assert.deepEqual(wrong({ sources: { followed: 0 }, feed: { ok_at: null } }), ["feed_stale"]);
  assert.deepEqual(wrong({ sources: { followed: 0 }, crons: { tick: ago(40 * MIN) } }), ["cron_stopped"]);
  assert.ok(!("no_sources" in judge(well({ copy: null, sources: { followed: 0 } }), NOW)));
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
  assert.deepEqual(judge(well({ sources: { late: 2 }, feed: { unknown: 1 } }), NOW), { cron_stopped: null, grading_stalled: null, list_stalled: null, cards_waiting: null, feed_stale: null, no_sources: null, sources_late: { n: 2, minutes: null }, sources_unknown: { n: 1, minutes: null } });
  assert.deepEqual(judge(well({ copy: null, sources: { late: 2 } }), NOW), { cron_stopped: null, grading_stalled: null, list_stalled: null, cards_waiting: null, sources_late: { n: 2, minutes: null } }, "the main Zenith has no feed");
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
  for (const bad of [null, undefined, "ok", [], {}, { ...well(), v: 2 }, { ...well(), title: "x" }, well({ grading: { why: "x" } }), well({ grading: { waiting: "3" } }), well({ grading: { waiting: -1 } }), well({ grading: { aux: { title: "x" } } }),
    well({ grading: { aux: { waiting: null } } }), { ...well(), grading: { coverage: grades().coverage, run_at: null } },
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
  // Bad for 10 minutes, good for 15, again and again: told, told that it is over, told again, and from then on one alarm.
  const flap = play("sources_late", (m) => (m % 25 < 10 ? { n: 1 } : null), 24 * 60);
  assert.deepEqual(flap.said.filter(([, w]) => w !== "still").map(([m, w]) => [m, w]), [[0, "open"], [15, "cleared"], [25, "open"]]);
  assert.equal(flap.s.opens, 2, "while its end was not told it did not come back");
  assert.ok(flap.said.filter(([, w]) => w === "still").length <= 4, JSON.stringify(flap.said));
  const twice = play("sources_late", (m) => (m < 10 || m >= 10 + 5 + AGAIN_MS / MIN + 5 ? { n: 1 } : null), 60).said;
  assert.deepEqual(twice.map(([m, w]) => [m, w]), [[0, "open"], [15, "cleared"], [50, "open"]]);
  assert.deepEqual(play("feed_stale", (m) => (m === 0 ? { n: null } : undefined), 55).said.map(([m]) => m), [0]);
});

test("rules: one that opens again after its end was told is told again at once, with the repeats from the start; its next end waits half an hour", () => {
  // Wrong for 5 hours, fine for 10 minutes, and wrong again: 12 hours without a word was the fault here.
  const back = play("feed_stale", (m) => (m < 305 || (m >= 315 && m < 25 * 60) ? { n: null } : null), 27 * 60).said;
  assert.deepEqual(back.map(([m, w]) => [m, w]), [[0, "open"], [60, "still"], [300, "still"], [310, "cleared"], [315, "open"], [375, "still"], [615, "still"], [1335, "still"], [1535, "cleared"]]);
  // The count after it opened again is news too.
  assert.deepEqual(play("sources_late", (m) => (m < 5 ? { n: 1 } : m < 20 ? null : { n: m < 60 ? 2 : 9 }), 100).said, [[0, "open", 1], [10, "cleared", 1], [20, "open", 2], [80, "still", 9]]);
  // The end could not be sent, so nobody heard of it: the old one goes on.
  assert.deepEqual(play("sources_late", (m) => (m < 10 || m >= 30 ? { n: 1 } : null), 100, { taken: (m) => m === 0 || m >= 30 }).said.map(([m, w]) => [m, w]), [[0, "open"], [60, "still"]]);
  // No answer counts its minutes from the opening that was told.
  let s = null;
  for (let m = 0; m <= 20; m += 5) { const now = NOW + m * MIN; s = step(s, m < 5 || m >= 20 ? { n: null, minutes: null } : null, now); const w = due(s, "no_answer", now); if (w) s = told(s, w, now); }
  assert.equal(s.opened_at, NOW + 20 * MIN);
});

test("rules: an alarm that comes back after each told end waits longer each time to say it is over; every opening is told at once", () => {
  // One bad check at 0 and 15 minutes past each hour: 4 pushes an hour, for ever, was the fault here.
  const day = play("sources_late", (m) => (m % 60 === 0 || m % 60 === 15 ? { n: 1 } : null), 24 * 60).said;
  assert.deepEqual(day.slice(0, 4).map(([m, w]) => [m, w]), [[0, "open"], [10, "cleared"], [15, "open"], [55, "cleared"]]);
  assert.equal(day[4][0], 60); assert.equal(day[4][1], "open");
  assert.ok(day.length <= 11, JSON.stringify(day));
  // No rhythm of one bad check sends more than 14 in a day after its first 4 hours, and each ends by itself once it is calm.
  for (let every = 10; every <= 720; every += 5) {
    const { said, s } = play("sources_late", (m) => (m < 1440 && m % every === 0 ? { n: 1 } : null), 1440 + 300);
    assert.ok(said.filter(([m]) => m >= 240 && m < 1440).length <= 14, `every ${every}: ${JSON.stringify(said)}`);
    assert.equal(said.at(-1)[1], "cleared", `every ${every}`);
    assert.equal(s.told, 0);
  }
  // The 4 hours count from the told end, not from the last word before it.
  const long = play("sources_late", (m) => (m < 600 || m === 620 ? { n: 1 } : null), 800).said;
  assert.deepEqual(long.map(([m, w]) => [m, w]), [[0, "open"], [60, "still"], [300, "still"], [605, "cleared"], [620, "open"], [660, "cleared"]]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 400].map((n) => calmMs(n) / MIN), [0, 30, 60, 120, 240, 240, 240]);
});

test("rules: a stalled grader is over when something was graded, not when its list emptied or a run began", () => {
  const list = (waiting, oldest, graded) => ({ waiting, oldest_at: oldest === null ? null : ago(oldest * MIN), graded_at: ago(graded * MIN) });
  const at = (grading, openedMin) => judge({ ...well(), grading }, NOW, (k) => (k === "grading_stalled" && openedMin !== null ? NOW - openedMin * MIN : false), { coverage: 0, aux: 0 }).grading_stalled;
  const empty = { coverage: list(0, null, 200), aux: list(0, null, 300), run_at: ago(5 * MIN) };
  assert.equal(at(empty, null), null, "nothing waits and it was not open: fine");
  assert.deepEqual(at(empty, 60), { n: 0, minutes: 140 }, "given up, not graded: shown as at most its own time and the limit");
  assert.equal(at({ ...empty, aux: list(0, null, 59) }, 60), null, "graded since it opened");
  assert.deepEqual(at({ coverage: list(3, 85, 90), aux: list(0, null, 300), run_at: ago(5 * MIN) }, 5), { n: 3, minutes: 85 }, "a run that began");
});

test("rules: a fault that returns before its end was told is told within 4 hours of the last word, and counts from its return", () => {
  // Back twice, then wrong until 430, well for 55 minutes, and wrong for good from 485: 11 hours without a word was the fault here.
  const bad = (m) => m < 5 || (m >= 30 && m < 35) || (m >= 120 && m < 430) || m >= 485;
  const { said, s } = play("sources_late", (m) => (bad(m) ? { n: 1 } : null), 1000);
  const told = said.map(([m]) => m);
  assert.ok(told.some((m) => m >= 485 && m <= 660), JSON.stringify(said));
  assert.equal(s.opened_at, NOW + 485 * MIN);
  // A blip is not news: what is gone for less than half an hour changes no repeat.
  assert.deepEqual(play("sources_late", (m) => (m >= 15 && m < 25 ? null : m >= 45 && m < 55 ? null : { n: 1 }), 400).said.map(([m, w]) => [m, w]), [[0, "open"], [20, "cleared"], [25, "open"], [85, "still"], [325, "still"]]);
});

test("rules: an open stall never shows fewer minutes because its old item was given up and a new one waits", () => {
  const list = (waiting, oldest, graded) => ({ waiting, oldest_at: oldest === null ? null : ago(oldest * MIN), graded_at: ago(graded * MIN) });
  const a = { ...well(), grading: { coverage: list(1, 130, 680), aux: list(0, null, 900), run_at: ago(30 * MIN) } };
  assert.deepEqual(judge(a, NOW, (k) => (k === "grading_stalled" ? NOW - 300 * MIN : false)).grading_stalled, { n: 1, minutes: 380 });
});

test("rules: what could not be sent is told when it can be, if it is still so; an alarm that nobody heard of clears in silence", () => {
  const late = play("sources_late", (m) => (m < 400 ? { n: 1 } : null), 500, { taken: (m) => m >= 300 }).said;
  assert.deepEqual(late.map(([m, w]) => [m, w]), [[300, "open"], [360, "still"], [405, "cleared"]]);
  assert.deepEqual(play("sources_late", (m) => (m < 100 ? { n: 1 } : null), 500, { taken: (m) => m >= 300 }).said, []);
  assert.equal(KINDS.length, 10);
});

// --- Earnings ----------------------------------------------------------------------------------------------------------
const earnings = (stuck = null, cards = {}) => ({ stuck, cards: { late: 0, oldest_at: null, ...cards } });
const withE = (e, over) => ({ ...well(over), earnings: e });

test("rules: the answer of a version without the earnings part is good, and one with it; any other shape of the part is not", () => {
  for (const e of [null, earnings(), earnings({ cause: 1, since: ago(HOUR) }), earnings({ cause: 6, since: ago(HOUR) }, { late: 2, oldest_at: ago(13 * HOUR) })]) {
    assert.ok(goodAnswer(withE(e), "a00") && goodAnswer(withE(e, { copy: null }), null), JSON.stringify(e));
  }
  for (const e of [undefined, "off", [], {}, { stuck: null }, { ...earnings(), why: "x" }, earnings({ cause: 0, since: ago(1) }), earnings({ cause: 7, since: ago(1) }), earnings({ cause: "1", since: ago(1) }), earnings({ cause: 1 }),
    earnings({ cause: 1, since: "terms_changed" }), earnings({ cause: 1, since: ago(1), reason: "x" }), earnings(null, { late: -1 }), earnings(null, { oldest_at: "Testco" }), earnings(null, { subject: "TST" })]) {
    assert.ok(!goodAnswer(withE(e), "a00"), JSON.stringify(e));
  }
});

test("rules: late cards are each Zenith's own alarm, as its answer counts them; with earnings off, or an older version, none", () => {
  for (const copy of ["a00", null]) {
    const cards = (e) => judge(withE(e, { copy }), NOW).cards_waiting;
    assert.deepEqual(cards(earnings(null, { late: 3, oldest_at: ago(13 * HOUR) })), { n: 3, minutes: 13 * 60 });
    for (const e of [earnings(), null, undefined]) assert.equal(cards(e), null);
    assert.ok(!("reader_stuck" in judge(withE(earnings({ cause: 1, since: ago(HOUR) }), { copy }), NOW)), "not a Zenith's own");
  }
  assert.deepEqual(play("cards_waiting", (m) => ({ n: 1 + m }), 180).said.map(([m]) => m), [0, 60], "more cards alone are not told again");
});

test("rules: a stuck reader: the lowest cause of all who report it, its longest time; over only once who told of it has answered", () => {
  const main = (stuck) => ({ copy: null, a: withE(earnings(stuck), { copy: null }) }), a = (copy, stuck) => ({ copy, a: withE(earnings(stuck), { copy }) });
  const five = (h) => ({ cause: 5, since: ago(h * HOUR) });
  assert.equal(judgeReader([main(null), a("a00", null)], NOW), null);
  assert.deepEqual(judgeReader([main(null), a("a00", five(7)), a("a99", five(9))], NOW), { n: 5, minutes: 9 * 60 });
  assert.deepEqual(judgeReader([main({ cause: 1, since: ago(MIN) }), a("a00", five(7))], NOW), { n: 1, minutes: 1 });
  assert.deepEqual(judgeReader([{ copy: null, a: null }, a("a00", five(7))], NOW), { n: 5, minutes: 7 * 60 }, "the owner's Zenith does not answer");
  // Nobody reports it, and somebody did not answer.
  assert.equal(judgeReader([{ copy: null, a: null }, a("a00", null)], NOW, 1), undefined);
  assert.equal(judgeReader([main(null), { copy: "a00", a: null }], NOW, 5), undefined);
  assert.equal(judgeReader([main(null), { copy: "a00", a: null }], NOW, 1), null, "only the owner's Zenith could know");
  assert.equal(judgeReader([{ copy: null, a: well({ copy: null }) }, { copy: "a00", a: withE(null) }], NOW, 5), null, "older version, and earnings off");
});
