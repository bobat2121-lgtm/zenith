// Earnings summaries: expected and released earnings events as GET /v1/calendar entries, for the app and
// admin roles only. index.js calls this after the plain calendar route has answered 200, and only when
// EARNINGS is not off and the role is not the grader, so the grader's bytes and statements never change
// and an off switch never enters this file.
//   One statement (coverage events whose call, or expected date when no call time is known, falls in the
//   range; the call_at window is widened by one day each side because call_at is UTC and an evening ET
//   call is the next UTC day), then the ET date of each event decides whether it is in range.
//   Entries are appended to the plain route's list, then the whole list is re-sorted by start with a
//   stable sort, so existing entries keep their relative order; no other key of the body changes.
//   Fail-open: the plain route's body is read once, and on any error (a bad statement, a body that is not
//   JSON) the plain route's bytes and headers are returned unchanged.
import { json } from "./lib.js";
import { addDays, etParts, fmtEt } from "./et.js";

export const EARNINGS_CALENDAR_SQL = `SELECT e.id, e.subject, e.pipeline, e.state, e.period_label, e.expected_date, e.expected_time, e.release_at, e.call_at, e.call_at_source
  FROM earnings_events e WHERE e.pipeline = 'coverage'
   AND ((e.call_at IS NOT NULL AND e.call_at >= ? AND e.call_at < ?)
     OR (e.call_at IS NULL AND e.expected_date >= ? AND e.expected_date < ?))
 ORDER BY e.id LIMIT 200`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// One event row -> one calendar entry, or null when it has no usable date or was closed. start is the ET
// date of the call when its time is known, else the expected date from the notice. A closed event is an
// expected date that never got a release (housekeeping closes it), so it is not shown, as a call or otherwise.
export function earningsEntry(r) {
  if (r.state === "closed") return null;
  const callMs = r.call_at ? Date.parse(r.call_at) : NaN;
  const start = Number.isFinite(callMs) ? etParts(callMs).date : r.expected_date;
  if (!start || !DATE_RE.test(start)) return null;
  // An assumed call time is a guess (release + 30 min), so it is not shown as a time; the notice's own
  // wording is used when there is no call time at all.
  const time = Number.isFinite(callMs) && r.call_at_source !== "assumed" ? fmtEt(callMs, { day: false })
    : !Number.isFinite(callMs) && r.expected_time ? String(r.expected_time) : undefined;
  const label = r.period_label || "Results";
  const entry = { ticker: r.subject, kind: "earnings", start, end: start, precision: "day", confirmed: r.state !== "expected",
    time, text: `${label}: ${r.state === "expected" ? "expected" : "call"}`, event_id: r.id };
  if (entry.time === undefined) delete entry.time;
  return entry;
}

// res: the plain route's 200 Response. covered: the covered universe ({ tickers }); only its tickers get
// entries (subject = ticker for coverage watch rows).
export async function earningsCalendar(env, res, url, covered) {
  const text = await res.text();
  const plain = () => new Response(text, { status: res.status, headers: res.headers });
  try {
    const body = JSON.parse(text);
    const { from, days } = body || {};
    if (!DATE_RE.test(String(from)) || !Number.isInteger(days) || days < 1 || !Array.isArray(body.entries)) return plain();
    const ticker = body.ticker ? String(body.ticker) : null;
    const tickers = Array.isArray(covered?.tickers) ? covered.tickers : [];
    const to = addDays(from, days);
    const rows = (await env.DB.prepare(EARNINGS_CALENDAR_SQL)
      .bind(`${addDays(from, -1)}T00:00:00.000Z`, `${addDays(from, days + 1)}T00:00:00.000Z`, from, to).all()).results || [];
    const added = [];
    for (const r of rows) {
      if (!tickers.includes(r.subject) || (ticker && r.subject !== ticker)) continue;
      const e = earningsEntry(r);
      if (e && e.start >= from && e.start < to) added.push(e);
    }
    if (!added.length) return plain();
    const entries = [...body.entries, ...added];
    entries.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)); // stable: same-start entries keep their order
    body.entries = entries;
    return json(body);
  } catch {
    return plain();
  }
}
