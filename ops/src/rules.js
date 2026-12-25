// When something is an alarm, and when an alarm is told. Pure functions: check.js reads and writes.
//
// Judging (judge, judgeReader): one cause gives one alarm. A Zenith that does not answer is judged for nothing else. While
// a copy's every-minute cron is stopped its feed is not judged, and while either is wrong its sources are not: the mirror's
// numbers are as old as the last pull. While nothing at all is graded, one list of the two is not judged by itself. One
// shared reader fetches transcripts for every copy, so whoever reports it stuck, it is one alarm, the owner's Zenith's.
// Telling (step, due, told): an alarm is told when it opens, after 1 hour, after 4 more, then every 12; a count that
// rises is told again, at most hourly. Two good checks in a row close it, and that is told once. One that opens again
// before its end was told goes on as the old one. Once the end was told, it is told again at once as a new one, and its next
// end only after a calm time without it: half an hour, doubled each time it comes back within 4 hours of a told end, 4 hours
// at most. One that is back after half an hour or more, its end not told yet, is told again at most 4 hours after the last
// word. So an alarm that flaps is neither lost nor a flood.
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const KINDS = Object.freeze(["no_answer", "cron_stopped", "grading_stalled", "list_stalled", "feed_stale", "no_sources", "sources_late", "sources_unknown", "reader_stuck", "cards_waiting"]);
export const CRONS = Object.freeze({ tick: 10 * MIN, am: 26 * HOUR, pm: 26 * HOUR, week: 7 * 24 * HOUR + 2 * HOUR });
export const LISTS = Object.freeze(["coverage", "aux"]);
// A grader runs hourly: an item may wait for a whole hour, for a run that starts late, and for that run's first grade. The
// slack is that of a missed run (worker/src/grader-health.js LATE_SLACK_MIN).
export const STALLED_MS = 80 * MIN;
export const STALLED_MAX_MS = 95 * MIN;   // a run that is on now puts the alarm off, to this at most
export const RUN_ON_MS = 20 * MIN;        // a run says nothing while it reads and writes its first grades
export const LIST_MS = 3 * HOUR;          // one list waits this long while the other one is graded
export const EMPTY_MS = 4 * HOUR;         // an open "nothing graded" with nothing left to grade ends after this, if runs go on
export const FEED_MS = 5 * MIN;
export const FAILS = 2;                   // failed checks in a row that make "no answer"
export const GOODS = 2;                   // good checks in a row that close an alarm
export const REPEATS = Object.freeze([HOUR, 4 * HOUR, 12 * HOUR]);
export const RISE_MS = HOUR;
export const AGAIN_MS = 30 * MIN;
export const CALM_MAX_MS = 4 * HOUR;
// How long it must be gone before its end is told, by how often it came back.
export const calmMs = (opens) => (opens < 2 ? 0 : Math.min(AGAIN_MS * 2 ** (opens - 2), CALM_MAX_MS));
// Alarms whose count is of things that are wrong. The number waiting on a stalled grader rises by itself, so it is shown
// and never told again for that alone.
const RISES = new Set(["cron_stopped", "sources_late", "sources_unknown"]);

// --- The answer ---------------------------------------------------------------------------------------------------
// Exactly the shape of ops-health.js and nothing else: no other key, no other text than times and this target's own id.
const TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;
const time = (v) => v === null || (typeof v === "string" && TIME_RE.test(v) && Number.isFinite(Date.parse(v)));
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const has = (o, keys) => o !== null && typeof o === "object" && !Array.isArray(o) && Object.keys(o).sort().join() === [...keys].sort().join();
// Without the earnings part it is the answer of an older version, which is as good.
const goodEarnings = (e) => e === null || (has(e, ["stuck", "cards"])
  && (e.stuck === null || (has(e.stuck, ["cause", "since"]) && [1, 2, 3, 4, 5, 6].includes(e.stuck.cause) && time(e.stuck.since)))
  && has(e.cards, ["late", "oldest_at"]) && count(e.cards.late) && time(e.cards.oldest_at));
export function goodAnswer(a, copy) {
  const parts = ["v", "copy", "grading", "sources", "feed", "crons"];
  return (has(a, parts) || (has(a, [...parts, "earnings"]) && goodEarnings(a.earnings))) && a.v === 1 && a.copy === copy
    && has(a.grading, [...LISTS, "run_at"]) && time(a.grading.run_at)
    && LISTS.every((l) => has(a.grading[l], ["waiting", "oldest_at", "graded_at"]) && count(a.grading[l].waiting) && time(a.grading[l].oldest_at) && time(a.grading[l].graded_at))
    && has(a.sources, ["followed", "late"]) && count(a.sources.followed) && count(a.sources.late)
    && (copy === null ? a.feed === null : has(a.feed, ["ok_at", "unknown"]) && time(a.feed.ok_at) && count(a.feed.unknown))
    && has(a.crons, ["since", ...Object.keys(CRONS)]) && Object.values(a.crons).every(time);
}

// --- Judging ------------------------------------------------------------------------------------------------------
const ageOf = (t, now) => (t === null ? null : now - Date.parse(t));
const minutes = (ms) => Math.max(0, Math.floor(ms / MIN));

// Since when each list has been seen waiting, in ms: { coverage, aux }, null while nothing waits. An item's age in the queue
// is not its wait: one that was held back on purpose, or is asked to be graded again, is old on the minute it begins.
export const seenWaiting = (was, a, now) => Object.fromEntries(LISTS.map((l) => [l, a.grading[l].waiting ? was?.[l] ?? now : null]));

// What is wrong now: { <kind>: { n, minutes } | null (fine) }; a kind that cannot be judged now is left out. isOpen(kind):
// when that alarm opened, in ms, if it is open from before, else false. seen: seenWaiting's answer for this check; a list without one counts by age alone.
export function judge(a, now, isOpen = () => false, seen = {}) {
  const out = {};
  // A cron never seen counts from the first heartbeat of all, so a new copy does not alarm for a Monday it has not had.
  // Without any heartbeat the clock has not started: the first tick after the switch starts it.
  const since = ageOf(a.crons.since, now);
  const quiet = Object.fromEntries(Object.keys(CRONS).map((k) => [k, ageOf(a.crons[k], now) ?? since]));
  const stopped = Object.keys(CRONS).filter((k) => quiet[k] !== null && quiet[k] > CRONS[k]);
  out.cron_stopped = stopped.length ? { n: stopped.length, minutes: minutes(Math.max(...stopped.map((k) => quiet[k]))) } : null;

  // How long a list has waited: since its oldest item came in and since it was first seen waiting, whichever is shorter.
  const g = a.grading, run = ageOf(g.run_at, now);
  const lists = LISTS.map((l) => ({ n: g[l].waiting, graded: ageOf(g[l].graded_at, now) ?? Infinity,
    waited: g[l].waiting && g[l].oldest_at !== null ? Math.min(ageOf(g[l].oldest_at, now), now - (seen[l] ?? -Infinity)) : -Infinity }));
  // News waits, and nothing was graded in either list for as long. No grade yet counts as old.
  const still = Math.min(Math.max(...lists.map((l) => l.waited)), ...lists.map((l) => l.graded));
  const limit = run !== null && run < RUN_ON_MS ? STALLED_MAX_MS : STALLED_MS;
  out.grading_stalled = still >= limit ? { n: lists.reduce((n, l) => n + l.n, 0), minutes: minutes(still) } : null;
  // Once open, a grade ends it: a list also empties when its items are given up, and a run that begins has graded nothing.
  // With nothing left to grade no grade can come, so then it ends after EMPTY_MS, if the grader still runs.
  const opened = isOpen("grading_stalled"), last = Math.min(...lists.map((l) => l.graded));
  if (opened && last > now - opened) {
    const n = lists.reduce((sum, l) => sum + l.n, 0), runs = run !== null && run < STALLED_MS;
    out.grading_stalled = n === 0 && runs && now - opened >= EMPTY_MS ? null : { n, minutes: minutes(Math.max(still, Math.min(last, now - opened + STALLED_MS))) };
  }
  // One list is stuck while the other is graded.
  if (out.grading_stalled === null && !opened) {
    const stuck = lists.map((l) => ({ n: l.n, ms: Math.min(l.waited, l.graded) })).filter((l) => l.ms >= LIST_MS).sort((x, y) => y.ms - x.ms)[0];
    out.list_stalled = stuck ? { n: stuck.n, minutes: minutes(stuck.ms) } : null;
  }

  // The answer itself has the limit in it (worker/src/ops-health.js): each card it counts is late.
  const cards = a.earnings?.cards;
  out.cards_waiting = cards?.late ? { n: cards.late, minutes: cards.oldest_at === null ? null : minutes(ageOf(cards.oldest_at, now)) } : null;

  const bad = (n) => (n > 0 ? { n, minutes: null } : null);
  if (a.feed === null) { out.sources_late = bad(a.sources.late); return out; }
  // Quiet for longer than the feed may be old, and not yet long enough to be called stopped: wait for that answer.
  const tickDown = quiet.tick !== null && quiet.tick > FEED_MS;
  const feed = ageOf(a.feed.ok_at, now);
  if (!tickDown) out.feed_stale = feed === null ? { n: null, minutes: null } : feed > FEED_MS ? { n: null, minutes: minutes(feed) } : null;
  if (!tickDown && out.feed_stale === null && !isOpen("feed_stale") && !isOpen("cron_stopped")) {
    out.no_sources = a.sources.followed === 0 ? { n: null, minutes: null } : null;
    out.sources_late = bad(a.sources.late);
    out.sources_unknown = bad(a.feed.unknown);
  }
  return out;
}

// reader_stuck. asked: [{ copy, a }], each Zenith that counts with its good answer or null, the owner's among them. told: the
// cause (1 to 4 the owner's Zenith reports, 5 and 6 a copy) while the alarm is open, else null. -> { n: the lowest cause
// reported, minutes }, null, or undefined: nobody reports it, but one that could have has not answered.
export function judgeReader(asked, now, told = null) {
  const all = asked.map(({ a }) => a?.earnings?.stuck).filter(Boolean).map((s) => ({ n: s.cause, ms: ageOf(s.since, now) ?? 0 }));
  if (all.length) { const { n, ms } = all.sort((x, y) => x.n - y.n || y.ms - x.ms)[0]; return { n, minutes: minutes(ms) || null }; }
  return asked.some(({ copy, a }) => a === null && (copy === null || told > 4)) ? undefined : null;
}

// --- One alarm's state --------------------------------------------------------------------------------------------
// { open (0|1), opened_at, closed_at, n, minutes, good, bad, opens (1, or how often it came back: calmMs), told (0|1: the last thing said was that it is open), sends, sent_at, sent_n }, times in ms. row null: never seen.
export const FRESH = Object.freeze({ open: 0, opened_at: null, closed_at: null, n: null, minutes: null, good: 0, bad: 0, opens: 0, told: 0, sends: 0, sent_at: null, sent_n: null });

// The state after one check. found: { n, minutes } when it is wrong now, null when it is fine, undefined when it was not
// judged (nothing changes). need: how many checks in a row must find it before it opens.
export function step(row, found, now, need = 1) {
  const s = { ...(row ?? FRESH) };
  if (found === undefined) return s;
  if (found === null) {
    s.bad = 0;
    if (s.open && ++s.good >= GOODS) Object.assign(s, { open: 0, closed_at: now, good: 0 });
    return s;
  }
  Object.assign(s, { good: 0, n: found.n, minutes: found.minutes });
  if (s.open || ++s.bad < need) return s;
  // Sent, and the last word is not that it is open: its end was told (at sent_at), so this is news.
  const ended = s.sends > 0 && !s.told;
  const again = s.closed_at !== null && (ended ? now - s.sent_at <= CALM_MAX_MS : now - s.closed_at <= Math.max(AGAIN_MS, calmMs(s.opens)));
  // Gone for a while and back: the next word is at most 4 hours after the last one, not 12.
  if (again && !ended && now - s.closed_at >= AGAIN_MS) s.sends = Math.min(s.sends, 2);
  Object.assign(s, { open: 1, bad: 0, opened_at: now, opens: !again ? 1 : ended ? s.opens + 1 : Math.max(s.opens, 2) });
  if (!again || ended) Object.assign(s, { told: 0, sends: 0, sent_at: null, sent_n: null });
  s.closed_at = null;
  return s;
}

// What to say about it now: "open" | "still" | "more" | "cleared", or null.
export function due(s, kind, now) {
  if (!s.open) return s.told && now - s.closed_at >= calmMs(s.opens) ? "cleared" : null;
  if (!s.sends) return "open";
  const quiet = now - s.sent_at;
  if (quiet >= REPEATS[Math.min(s.sends, REPEATS.length) - 1]) return "still";
  return RISES.has(kind) && s.told && (s.n ?? 0) > (s.sent_n ?? 0) && quiet >= RISE_MS ? "more" : null;
}
// The state once that was taken by the phone's Zenith.
export function told(s, state, now) {
  if (state === "cleared") return { ...s, told: 0, sent_at: now };
  return { ...s, told: 1, sends: s.sends + (state === "more" ? 0 : 1), sent_at: now, sent_n: s.n };
}
