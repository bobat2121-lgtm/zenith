// When something is an alarm, and when an alarm is told. Pure functions: check.js reads and writes.
//
// Judging (judge): one cause gives one alarm. A Zenith that does not answer is judged for nothing else. While a copy's
// every-minute cron is stopped its feed is not judged, and while either is wrong its sources are not: the mirror's numbers
// are as old as the last pull.
// Telling (step, due, told): an alarm is told when it opens, after 1 hour, after 4 more, then every 12; a count that
// rises is told again, at most hourly. Two good checks in a row close it, and that is told once. One that opens again
// within half an hour goes on as the old one, so an alarm that flaps does not flood.
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const KINDS = Object.freeze(["no_answer", "cron_stopped", "grading_stalled", "feed_stale", "sources_late", "sources_unknown"]);
export const CRONS = Object.freeze({ tick: 10 * MIN, am: 26 * HOUR, pm: 26 * HOUR, week: 7 * 24 * HOUR + 2 * HOUR });
export const STALLED_MS = 60 * MIN;
export const STALLED_MAX_MS = 75 * MIN;   // a run that is on now puts the alarm off, to this at most
export const RUN_ON_MS = 10 * MIN;
export const FEED_MS = 5 * MIN;
export const FAILS = 2;                   // failed checks in a row that make "no answer"
export const GOODS = 2;                   // good checks in a row that close an alarm
export const REPEATS = Object.freeze([HOUR, 4 * HOUR, 12 * HOUR]);
export const RISE_MS = HOUR;
export const AGAIN_MS = 30 * MIN;
// Alarms whose count is of things that are wrong. The number waiting on a stalled grader rises by itself, so it is shown
// and never told again for that alone.
const RISES = new Set(["cron_stopped", "sources_late", "sources_unknown"]);

// --- The answer ---------------------------------------------------------------------------------------------------
// Exactly the shape of ops-health.js and nothing else: no other key, no other text than times and this target's own id.
const TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;
const time = (v) => v === null || (typeof v === "string" && TIME_RE.test(v) && Number.isFinite(Date.parse(v)));
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const has = (o, keys) => o !== null && typeof o === "object" && !Array.isArray(o) && Object.keys(o).sort().join() === [...keys].sort().join();
export function goodAnswer(a, copy) {
  return has(a, ["v", "copy", "grading", "sources", "feed", "crons"]) && a.v === 1 && a.copy === copy
    && has(a.grading, ["waiting", "oldest_at", "graded_at", "run_at"]) && count(a.grading.waiting) && time(a.grading.oldest_at) && time(a.grading.graded_at) && time(a.grading.run_at)
    && has(a.sources, ["followed", "late"]) && count(a.sources.followed) && count(a.sources.late)
    && (copy === null ? a.feed === null : has(a.feed, ["ok_at", "unknown"]) && time(a.feed.ok_at) && count(a.feed.unknown))
    && has(a.crons, ["since", ...Object.keys(CRONS)]) && Object.values(a.crons).every(time);
}

// --- Judging ------------------------------------------------------------------------------------------------------
const ageOf = (t, now) => (t === null ? null : now - Date.parse(t));
const minutes = (ms) => Math.max(0, Math.floor(ms / MIN));

// What is wrong now: { <kind>: { n, minutes } | null (fine) }; a kind that cannot be judged now is left out. isOpen(kind):
// whether that alarm is open from before.
export function judge(a, now, isOpen = () => false) {
  const out = {};
  // A cron never seen counts from the first heartbeat of all, so a new copy does not alarm for a Monday it has not had.
  // Without any heartbeat the clock has not started: the first tick after the switch starts it.
  const since = ageOf(a.crons.since, now);
  const quiet = Object.fromEntries(Object.keys(CRONS).map((k) => [k, ageOf(a.crons[k], now) ?? since]));
  const stopped = Object.keys(CRONS).filter((k) => quiet[k] !== null && quiet[k] > CRONS[k]);
  out.cron_stopped = stopped.length ? { n: stopped.length, minutes: minutes(Math.max(...stopped.map((k) => quiet[k]))) } : null;

  // Waiting for an hour, and nothing graded in either list for an hour either. No grade yet counts as old.
  const g = a.grading, waited = ageOf(g.oldest_at, now), graded = ageOf(g.graded_at, now), run = ageOf(g.run_at, now);
  const still = waited === null ? null : Math.min(waited, graded ?? Infinity);
  const limit = run !== null && run < RUN_ON_MS ? STALLED_MAX_MS : STALLED_MS;
  out.grading_stalled = still !== null && still >= limit ? { n: g.waiting, minutes: minutes(still) } : null;

  const bad = (n) => (n > 0 ? { n, minutes: null } : null);
  if (a.feed === null) { out.sources_late = bad(a.sources.late); return out; }
  // Quiet for longer than the feed may be old, and not yet long enough to be called stopped: wait for that answer.
  const tickDown = quiet.tick !== null && quiet.tick > FEED_MS;
  const feed = ageOf(a.feed.ok_at, now);
  if (!tickDown) out.feed_stale = feed === null ? { n: null, minutes: null } : feed > FEED_MS ? { n: null, minutes: minutes(feed) } : null;
  if (!tickDown && out.feed_stale === null && !isOpen("feed_stale") && !isOpen("cron_stopped")) {
    out.sources_late = bad(a.sources.late);
    out.sources_unknown = bad(a.feed.unknown);
  }
  return out;
}

// --- One alarm's state --------------------------------------------------------------------------------------------
// { open (0|1), opened_at, closed_at, n, minutes, good, bad, opens, told (0|1: the last thing said was that it is open),
//   sends, sent_at, sent_n }, times in ms. row null: never seen.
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
  Object.assign(s, { open: 1, bad: 0, opens: s.opens + 1 });
  if (s.closed_at === null || now - s.closed_at > AGAIN_MS) Object.assign(s, { opened_at: now, told: 0, sends: 0, sent_at: null, sent_n: null });
  s.closed_at = null;
  return s;
}

// What to say about it now: "open" | "still" | "more" | "cleared", or null.
export function due(s, kind, now) {
  if (!s.open) return s.told ? "cleared" : null;
  if (!s.sends) return "open";
  const quiet = now - s.sent_at;
  if (quiet >= REPEATS[Math.min(s.sends, REPEATS.length) - 1]) return "still";
  return RISES.has(kind) && s.told && (s.n ?? 0) > (s.sent_n ?? 0) && quiet >= RISE_MS ? "more" : null;
}
// The state once that was taken by the phone's Zenith.
export function told(s, state, now) {
  if (state === "cleared") return { ...s, told: 0 };
  return { ...s, told: 1, sends: s.sends + (state === "more" ? 0 : 1), sent_at: now, sent_n: s.n };
}
