// Earnings summaries: the transcript poll schedule (switch EARNINGS; earnings-tick.js sub-stages "probe" and "poll").
//   A released event of a watch with a transcript source is polled from 30 minutes after the call:
//   every tick (5 minutes) until 6 hours after the call, then every 30 minutes until 48 hours after it,
//   then it is marked transcript_missing. One request per open event per tick: the source's index while
//   the event has no candidate page (a matching entry is fetched on the next tick), else the candidate page.
//   A ready transcript moves the event to transcript_found and ends the polling.
// The functions here decide; the tick makes the requests and writes the rows.
import { slugOf, indexUrl, parseIndex, matchEntry, pageHeader, parseTranscriptPage, SA_TEXT_TITLE } from "./earnings-sources.js";
import { capText } from "./earnings-net.js";
import { entityOk } from "./earnings-store.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const POLL_PER_TICK = 8;
export const PROBE_PER_TICK = 2;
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

// After the index request -> { status, next, candidate?: url, watch_status? }.
export function afterIndex(event, w, res, now) {
  const status = String(res?.status ?? "error");
  if (status === "ok") {
    const m = matchEntry(parseIndex(res.html, slugOf(w?.transcript_source)), event);
    return m ? { status: "entry_found", next: iso(now), candidate: m.url } : { status: "no_entry", next: nextPollAt(event, now) };
  }
  if (status === "http_404") return { status, next: nextPollAt(event, now), watch_status: "not_found" };
  if (blocked(status)) return { status, next: waitAt(now) };
  return { status: status === "refused" ? `refused_${res?.reason || "host"}`.slice(0, 60) : status, next: nextPollAt(event, now) };
}

// After the candidate page request -> { status, next, clear?: true, transcript?: { text, chars, bytes, full_chars, truncated, url, title } }.
// The page's header must name the event's call (the index rule applied to its <h1> and date) and match
// itself as parseTranscriptPage reads it; a transcript that does not name the company is not stored.
export function afterPage(event, w, res, now) {
  const status = String(res?.status ?? "error");
  if (status !== "ok") {
    if (blocked(status)) return { status, next: waitAt(now) };
    return { status: status === "refused" ? `refused_${res?.reason || "host"}`.slice(0, 60) : status, next: nextPollAt(event, now), clear: status === "http_404" };
  }
  const h = pageHeader(res.html);
  const url = String(event?.transcript_candidate_url ?? res.finalUrl ?? "");
  if (!matchEntry([{ url, label: h.h1, date: h.date }], event)) return { status: "header_mismatch", next: nextPollAt(event, now), clear: true };
  const p = parseTranscriptPage(res.html, { ticker: w?.ticker || null, label: h.h1, date: h.date });
  if (p.status === "rejected") return { status: p.reason, next: nextPollAt(event, now), clear: true };
  if (p.status === "not_ready") return { status: "not_ready", next: nextPollAt(event, now) };
  if (!entityOk(p.text, w)) return { status: "entity", next: nextPollAt(event, now), clear: true };
  return { status: "found", next: null, transcript: { ...capText(p.text), url: res.finalUrl || url, title: SA_TEXT_TITLE } };
}
