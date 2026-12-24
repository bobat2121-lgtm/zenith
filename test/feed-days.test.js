// Two whole days of the main Zenith and several copies over the real desk and shared reader (helpers/feed-days.js), all on
// a made-up clock and site: whatever happens at the same time, the site never sees more than it should.
import test from "node:test";
import assert from "node:assert/strict";
import { simulate } from "./helpers/feed-days.js";
import { HOUR, MIN, most } from "./helpers/feed-site.js";

// What holds for every request in the log, oldest first.
function check(r) {
  const log = r.log.toSorted((a, b) => a.start - b.start), times = log.map((x) => x.start), theirs = log.filter((x) => x.who !== "owner").map((x) => x.start);
  for (let i = 1; i < log.length; i++) {
    const gap = log[i].start - log[i - 1].end;
    if (log[i].who !== "owner") assert.ok(gap >= 10_000, `a copy's request ${gap} ms after the one before`);
    else if (log[i - 1].who !== "owner") assert.ok(gap >= 3_000, `the main Zenith's ${gap} ms after a copy's`);
  }
  assert.ok(most(theirs, HOUR) <= 7);
  return { times, theirs };
}

test("48 hours with copies that ask in every run: 15 in any 60 minutes with a copy's request in them, and nobody is left out", async () => {
  // Every copy on the main Zenith's own minute, pasted links too: as many calls at the same time as can be.
  const r = await simulate({ seed: 3, copies: 3, ownerCalls: 16, copyCalls: 8, busy: true, together: true, pastes: 0.05 });
  const { times, theirs } = check(r);
  assert.ok(theirs.length > 100 && times.length - theirs.length > 100, "both read");
  assert.equal(most(times, HOUR, theirs), 15, "reached, and never passed");
  for (const id of r.ids) assert.ok(r.log.filter((x) => x.who === id).length > theirs.length / 10, `${id} got its turns`);
  assert.ok(r.got.some((g) => g.who === "owner") && r.ids.every((id) => r.got.some((g) => g.who === id)), "everybody got transcripts");
  assert.ok(r.own.longestWait < 55 * MIN);
  assert.deepEqual(r.lines, [], "nothing is logged, and nothing failed");
});

test("48 hours with blocks for either reader: nobody asks during a pause, and the count holds", async () => {
  const at = (h) => h * HOUR, r = await simulate({ seed: 4, copies: 3, ownerCalls: 16, copyCalls: 8, busy: true, blockAt: [{ at: at(8), status: 429 }, { at: at(13), status: 429, retryAfter: 7200 }, { at: at(30), status: 403 }, { at: at(36), status: 503, retryAfter: 600 }] });
  const { times, theirs } = check(r);
  assert.ok(most(times, HOUR, theirs) <= 15);
  // Each copy on its own minute of five: the one that comes first each time leaves the others their turns.
  for (const id of r.ids) assert.ok(r.log.filter((x) => x.who === id).length > theirs.length / 10, `${id} got its turns`);
  const blocks = r.log.filter((x) => [403, 429, 503].includes(x.status));
  assert.equal(blocks.length, 4);
  for (const b of blocks) {
    const ms = { 429: 30 * MIN, 503: 10 * MIN, 403: 30 * MIN }[b.status];
    // One that was out at that moment aside, nothing goes out before the pause ends.
    assert.deepEqual(r.log.filter((x) => x.start > b.end && x.start < b.end + ms), [], `after the ${b.status}`);
  }
});
