// Earnings summaries: the transcript poll schedule (switch EARNINGS; earnings-tick.js sub-stages "probe" and "poll").
//   A released event of a watch with a transcript source is polled from 30 minutes after the call:
//   due every tick (5 minutes) until 6 hours after the call, then every 30 minutes until 48 hours after it,
//   then it is marked transcript_missing. A poll is one request: the source's index while the event has no
//   candidate page, else the candidate page; an index read that finds the call's entry is followed by that page
//   in the same tick when the host's page slot and the time allow, else the page goes first next tick. The host's
//   per-tick limit (earnings-net.js: one index read a tick) is shared: with more events due than it allows, events
//   within FAST_UNTIL_HOURS of their call go first, then the oldest due; the rest keep their turn for the next tick.
//   Coverage before auxiliary names: in each of those levels coverage events come first, and every coverage request
//   of the tick (with the page that follows an index read) has its turn before any aux request, so aux polls use only
//   the slots coverage left, and an aux request leaves the hour one request for each tick still to come in it
//   (auxHourReserve); probes stay last, a coverage watch's before an aux watch's.
//   A ready transcript moves the event to transcript_found and ends the polling.
// The functions here decide; the tick makes the requests and writes the rows.
import { slugOf, indexUrl, parseIndex, matchEntry, pageHeader, parseTranscriptPage, titleTickers, SA_TEXT_TITLE } from "./earnings-sources.js";
import { capText } from "./earnings-net.js";
import { entityOk } from "./earnings-store.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const POLL_PER_TICK = 8;        // due events read a tick per pipeline (DUE_EVENTS_SQL); the host's per-tick limit decides how many get a request
export const isCoverage = (w) => w?.pipeline === "coverage";
// The hour's requests an aux request leaves to coverage (earnings-net.js takeSlots reserve): one for each tick still to
// come in the host's count hour (UTC, a tick every 5 minutes), so aux polls in a quiet tick never use up what a coverage
// poll due later in the hour needs. A coverage request takes none.
export const TICK_MIN = 5;
export const auxHourReserve = (w, now) => (isCoverage(w) ? 0 : Math.floor((59 - new Date(now).getUTCMinutes()) / TICK_MIN));
export const PROBE_PER_TICK = 1;       // the lowest priority: one a tick, and none while an event is due a poll
export const POLL_START_MIN = 30;       // first poll this long after the call starts
export const FAST_UNTIL_HOURS = 6;      // every tick until then
export const FAST_MIN = 5;
export const SLOW_MIN = 30;             // then every 30 minutes
export const MISSING_HOURS = 48;        // then the transcript is missing
export const WAIT_MIN = 5;              // no request made (paused host, caps, robots): try again this much later
export const PROBE_RETRY_MS = 24 * HOUR; // a probe that ended in error (or robots) is tried again a day later
const iso = (ms) => new Date(ms).toISOString();

// The next poll time (ISO) of an event, or null once the 48 hours after the call are over.
export function nextPollAt(event, now) {
  const call = Date.parse(event?.call_at ?? "");
  if (!Number.isFinite(call)) return null;
  const start = call + POLL_START_MIN * MIN;
  if (now < start) return iso(start);
  if (now < call + FAST_UNTIL_HOURS * HOUR) return iso(now + FAST_MIN * MIN);
  if (now < call + MISSING_HOURS * HOUR) return iso(now + SLOW_MIN * MIN);
  return null;
}
export const waitAt = (now) => iso(now + WAIT_MIN * MIN);

// A watch whose source slug is due a probe: never checked, or an error / robots refusal a day old.
export function probeDue(w, now) {
  if (!w?.enabled || !w.transcript_source) return false;
  if (w.transcript_status === "unchecked") return true;
  if (w.transcript_status !== "error" && w.transcript_status !== "disallowed") return false;
  const at = Date.parse(w.transcript_checked_at ?? "");
  return !Number.isFinite(at) || at + PROBE_RETRY_MS <= now;
}
// The probe's verdict from the index fetch: ok | not_found | error.
export const probeStatus = (res) => (res?.status === "ok" ? "ok" : res?.status === "http_404" ? "not_found" : "error");

// What the poll does for one due event: { kind: "index" | "page", url } | { kind: "missing" } | { kind: "skip", status }.
export function planPoll(event, w, now) {
  const slug = slugOf(w?.transcript_source);
  if (!slug) return { kind: "skip", status: "no_source" };
  if (nextPollAt(event, now) == null) return { kind: "missing" };
  if (event?.transcript_candidate_url) return { kind: "page", url: String(event.transcript_candidate_url) };
  return { kind: "index", url: indexUrl(slug) };
}

const blocked = (status) => status === "http_403" || status === "http_429";

// A rejected candidate page (another call's header, a parse rejection, another company) is remembered by a
// short hash of its URL after the status ("header_mismatch#1a2b3c4d"); the index entry naming that same URL is
// then not taken again, so a page that can never pass is not fetched again every other tick. A different URL
// for the call is taken as usual. The tag lasts while poll_last_status keeps it (a later wait replaces it).
export function urlTag(url) {
  let h = 0x811c9dc5;                       // FNV-1a, 32 bits
  for (const c of String(url ?? "")) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}
const tagOf = (status) => /#([0-9a-f]{8})$/.exec(String(status ?? ""))?.[1] ?? null;
const rejected = (status, url, next) => ({ status: `${String(status).slice(0, 51)}#${urlTag(url)}`, next, clear: true });

// After the index request -> { status, next, candidate?: url, watch_status? }. An entry whose page was rejected is not taken again.
export function afterIndex(event, w, res, now) {
  const status = String(res?.status ?? "error");
  if (status === "ok") {
    const m = matchEntry(parseIndex(res.html, slugOf(w?.transcript_source)), event);
    if (!m) return { status: "no_entry", next: nextPollAt(event, now) };
    const tag = tagOf(event?.poll_last_status);
    if (tag && tag === urlTag(m.url)) return { status: `entry_rejected#${tag}`, next: nextPollAt(event, now) };
    return { status: "entry_found", next: iso(now), candidate: m.url };
  }
  if (status === "http_404") return { status, next: nextPollAt(event, now), watch_status: "not_found" };
  if (blocked(status)) return { status, next: waitAt(now) };
  return { status: status === "refused" ? `refused_${res?.reason || "host"}`.slice(0, 60) : status, next: nextPollAt(event, now) };
}

// After the candidate page request -> { status, next, clear?: true, transcript?: { text, chars, bytes, full_chars, truncated, url, title } }.
// The page's header must name the event's call (the index rule applied to its <h1> and date) and match
// itself as parseTranscriptPage reads it; a transcript that names the company neither in its text nor in the page's title is not stored.
export function afterPage(event, w, res, now) {
  const status = String(res?.status ?? "error");
  if (status !== "ok") {
    if (blocked(status)) return { status, next: waitAt(now) };
    return { status: status === "refused" ? `refused_${res?.reason || "host"}`.slice(0, 60) : status, next: nextPollAt(event, now), clear: status === "http_404" };
  }
  const h = pageHeader(res.html);
  const url = String(event?.transcript_candidate_url ?? res.finalUrl ?? "");
  if (!matchEntry([{ url, label: h.h1, date: h.date }], event)) return rejected("header_mismatch", url, nextPollAt(event, now));
  const ticker = titleTickers(w);
  const p = parseTranscriptPage(res.html, { ticker, label: h.h1, date: h.date });
  if (p.status === "rejected") return rejected(p.reason, url, nextPollAt(event, now));
  if (p.status === "not_ready") return { status: "not_ready", next: nextPollAt(event, now) };
  if (!entityOk(p.text, w, { title: h.title, tickerOk: ticker.length > 0 })) return rejected("entity", url, nextPollAt(event, now));
  return { status: "found", next: null, transcript: { ...capText(p.text), url: res.finalUrl || url, title: SA_TEXT_TITLE } };
}
