// The list of news sources that are out: one line a website, "example.com/newsroom - site refuses our reader (403) - out since
// Dec 26, 3:10am.", newest first. Made by code from the collectors' own state (source-health.js), never by a Claude routine, so
// it is there when Claude is not. Each Zenith lists its own sources and no other. Switch OUTAGE_LIST: on unless it is "off"
// (then no statement, no page and no part on /p/alerts; the route answers 409).
//   live    outagesNow, read again at each look: a part of /p/alerts, the page /p/outages (portal-outages.js), GET /v1/outages.
//   saved   outageListTick, on the full tick there is: once a day from 17:00 New York time the list goes into meta under
//           "outage_list:<day>", and stays KEEP_DAYS. While a collector's state could not be read, the saved list says so and
//           the ticks of the next RETRY_MIN minutes replace it. A day whose evening had no tick at all has no list, and the
//           page and the route show the newest one with its day.
// Out: the newest tries failed and there was no good read for 24 hours (source-health.js), or, the same day, at least
// SAME_DAY_FAILS failed tries in a row and none for SAME_DAY_H hours. One that needs a key and was never read is out at once. A
// source that reads well and has nothing new is not out.
// "since" is the last good read: the break came between it and the next try.
// The list never says that nothing is out unless it read the state of every source: what it does not know is said in trouble
// (a collector that cannot be read, stands still, is on hold or far behind) or in the closing line (failed, not for long). Under such
// a collector up to NAMED sources that already waited for more than a day have their own line; more of them are counted.
// Read-only but for its own meta rows. No error text of a site is shown or stored.
// A source's address: the main Zenith reads it from the collector (source-health.js), a private copy has it in source-places.json,
// which its own build fills; in this repo that file stays empty. Shown without a query. A source without one shows its name.
import PLACES from "./source-places.json";
import { json, nowIso } from "./lib.js";
import { etParts, addDays } from "./et.js";
import { placeOf } from "./domain.js";
import { copyIdOf } from "./copy-id.js";
import { FAULT_H, LANES, OVERDUE_H, kindOf, msOf, readHealth } from "./source-health.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const SAME_DAY_FAILS = 3;
export const SAME_DAY_H = 2;
export const LIST_HOUR = 17;   // New York
export const RETRY_MIN = 120;
export const KEEP_DAYS = 30;
export const SHOWN = 7;        // saved lists in one answer
const LATE_OF = 5;             // a collector is behind when more than one source in five waits past its time
export const NAMED = 10;
const PREFIX = "outage_list:";

export const outageListOn = (env) => String(env?.OUTAGE_LIST ?? "").trim().toLowerCase() !== "off";

// --- Words ----------------------------------------------------------------------------------------------------------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function clock(ms) {
  const { hour, minute } = etParts(ms);
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${hour < 12 ? "am" : "pm"}`;
}
// A time in New York as the list says it: "3:10am" on the day of the list, else "Dec 26, 3:10am"; with the year once the month
// alone could mean another one.
export function sinceText(ms, now) {
  const p = etParts(ms);
  if (p.date === etParts(now).date) return clock(ms);
  return `${MONTHS[p.month - 1]} ${p.day}${now - ms > 300 * 24 * HOUR ? ` ${p.year}` : ""}, ${clock(ms)}`;
}

const STATUS = /\b([45]\d\d)\b/;
export function reasonOf(x) {
  const e = String(x.error ?? ""), code = STATUS.exec(e)?.[1], coded = (s) => (code ? `${s} (${code})` : s);
  switch (x.kind ?? kindOf(e)) { // a source out only since today has no kind in source-health.js
    case "refused": return coded("site refuses our reader");
    case "gone": return coded("page moved or gone");
    case "down": return coded("site not answering");
    case "key": return "needs a key";
    case "idle": return x.last_attempt ? "we stopped reading it" : "not read yet";
    default:
      if (/\b(?:exceeds|too (?:large|big))\b/i.test(e)) return "page too large for our reader";
      if (/\b0 items\b|\bno\b.*\bfound\b/i.test(e)) return "page answers but our reader finds nothing";
      if (code) return coded("site answers with an error");
      return "our reader cannot read the page";
  }
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lower = (s) => s.replace(/^T/, "t");
function troubleOf(lane, state, at, waiting, now) {
  const name = LANES[lane], when = at === null ? null : sinceText(at, now);
  if (state === "unreadable") return `The state of ${lower(name)} could not be read, so its sources are missing here.`;
  if (state === "stopped") return `${name} ${lane === "feed" ? "has not answered" : "has tried nothing"} since ${when}. What broke after that is missing here.`;
  if (state === "held") return `${name} has been on hold since ${when}. What broke after that is missing here.`;
  return `${name} is far behind: ${count(waiting, "source")} waited too long for a read, so nothing new is known of ${waiting === 1 ? "it" : "them"}.`;
}

// --- The list -------------------------------------------------------------------------------------------------------
const hostOf = (place) => place.split("/", 1)[0];
const dueOf = (x) => msOf(x.next_poll_at) ?? msOf(x.last_attempt) ?? msOf(x.known) ?? Infinity;

// health: readHealth's answer. hosts: { key: host } of the sources a copy added by itself.
// -> { v, as_of, complete, unreadable, trouble: [text], out: [{ line, place, sources, reason, since, keys, names }], checked, watched, unread, paused, not_started }
export function listOf({ lanes, seen, notStarted = [], paused = 0, mailed = 0 }, now, { places = PLACES.places ?? {}, hosts = {} } = {}) {
  const rows = [...seen].filter(([, x]) => x.lane !== "~").map(([key, x]) => ({ key, ...x, place: placeOf(x.endpoint) ?? (Object.hasOwn(places, key) ? places[key] : placeOf(hosts[key])) }));
  const trouble = [];
  const behind = {}; // lane -> whether its waiting sources are told in one line
  const named = new Set(); // of those, the ones with a line of their own
  for (const [lane, state] of Object.entries(lanes)) {
    const mine = rows.filter((x) => x.lane === lane), idle = mine.filter((x) => x.idle), waiting = idle.length;
    const said = state !== "ok" ? state : waiting > 1 && waiting * LATE_OF > mine.length ? "late" : null;
    behind[lane] = said !== null;
    if (said === null || said === "empty") continue;
    const at = msOf(seen.get(`~${lane}`)?.last_ok), until = at ?? now; // at: since when it stands still or is on hold
    const long = idle.filter((x) => x.state === "fault" && until - dueOf(x) > OVERDUE_H * HOUR && until - (msOf(x.last_ok) ?? msOf(x.known) ?? dueOf(x)) >= FAULT_H * HOUR);
    if (long.length <= NAMED) for (const x of long) named.add(x.key);
    trouble.push(troubleOf(lane, said, at, waiting, now) + (long.length > NAMED ? ` ${long.length} sources had already gone more than a day without a good read.` : ""));
  }
  const isOut = (x) => {
    if (x.idle) return x.state === "fault" && (!behind[x.lane] || named.has(x.key));
    if (x.state === "fault") return true;
    if (x.state !== "between") return false;
    const ok = msOf(x.last_ok);
    if (ok === null && kindOf(x.error) === "key") return true; // no try can go well before the key is there
    if (x.fail_count < SAME_DAY_FAILS) return false;
    return ok === null || now - ok >= SAME_DAY_H * HOUR; // never read once, and failing
  };
  const outs = rows.filter(isOut);
  const perHost = new Map();
  for (const x of rows) if (x.place) perHost.set(hostOf(x.place), (perHost.get(hostOf(x.place)) || 0) + 1);
  // One line for the sources of one website with one reason.
  const groups = new Map();
  for (const x of outs) {
    // Since when: the last good read; for one never read, the day it was added, where that is known (not in the main collector).
    const ok = msOf(x.last_ok), since = ok ?? (x.lane === "main" ? null : msOf(x.known));
    const g = { ...x, reason: reasonOf(x), ok, since };
    const id = `${x.place ? hostOf(x.place) : `~${x.key}`}|${g.reason}`;
    groups.set(id, [...(groups.get(id) ?? []), g]);
  }
  const out = [...groups.values()].map((g) => {
    g.sort((a, b) => (a.since ?? 0) - (b.since ?? 0) || (a.key < b.key ? -1 : 1));
    const first = g[0], last = g.at(-1), host = first.place ? hostOf(first.place) : null;
    const place = g.length > 1 ? `${host} (${g.length} sources)`
      : !first.place ? first.name
      : first.place === host && perHost.get(host) > 2 ? `${host} (${first.name.replace(" (", ", ").replace(/\)$/, "")})` : first.place;
    const said = (x) => (x.ok !== null ? sinceText(x.ok, now) : x.since !== null ? `it was added, ${sinceText(x.since, now)}` : "it was added");
    const later = g.length > 1 && last.since !== null && last.since - (first.since ?? 0) >= FAULT_H * HOUR ? `, the latest since ${sinceText(last.since, now)}` : "";
    return { line: `${place} - ${first.reason} - out since ${said(first)}${later}.`, place, sources: g.length, reason: first.reason,
      since: first.since === null ? null : nowIso(first.since), latest: last.since, keys: g.map((x) => x.key), names: g.map((x) => x.name) };
  }).sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0) || (a.place < b.place ? -1 : 1)).map(({ latest: _, ...o }) => o);
  const isWatched = (x) => !isOut(x) && (x.state === "between" || x.state === "fault") && !(x.idle && behind[x.lane]);
  return { v: 1, as_of: nowIso(now), complete: !trouble.length, unreadable: Object.values(lanes).includes("unreadable"), trouble, out, checked: rows.length,
    watched: rows.filter(isWatched).length, unread: rows.filter((x) => x.state === "new").length, paused, not_started: notStarted.filter((k) => !seen.has(k)).length, ...(mailed ? { mailed } : {}) };
}

// The closing line: what the list does not say by itself. Never "nothing is out" over a state that was not read.
function closing(l) {
  const n = l.out.reduce((t, o) => t + o.sources, 0);
  const rest = [l.watched ? `${count(l.watched, "source")} failed or missed the last read, not long enough to count as out` : "",
    l.unread ? `${count(l.unread, "source")} ${l.unread === 1 ? "waits" : "wait"} for a first read` : "",
    l.not_started ? `${l.not_started} more on the list ${l.not_started === 1 ? "is" : "are"} not read by any collector yet` : "",
    l.mailed ? `${count(l.mailed, "source")} ${l.mailed === 1 ? "comes" : "come"} by e-mail, and nothing here can tell when one stops` : ""].filter(Boolean);
  const all = n ? `${n} of ${count(l.checked, "source")} out.`
    : !l.complete ? (l.checked ? "No other source is known to be out, but this list is not complete." : "")
    : l.checked ? `No source is out. ${count(l.checked, "source")} checked.`
    : l.paused ? `${l.paused === 1 ? "The only source is" : `All ${l.paused} sources are`} paused, so there is nothing to check.` : "No source is followed yet, so there is nothing to check.";
  return [all, rest.length ? `${rest.join("; ")}.` : ""].filter(Boolean).join(" ");
}
// -> [line]: the trouble first, then the outages, then the closing line.
export const linesOf = (l) => [...l.trouble, ...l.out.map((o) => o.line), closing(l)].filter(Boolean);

const ADDED_HOSTS = "SELECT source_key, host FROM added_sources WHERE host IS NOT NULL";
// The list as it is now. Never throws: a state that cannot be read is said in the list.
export async function outagesNow(env, now = Date.now()) {
  let hosts = {};
  if (copyIdOf(env)) {
    try { hosts = Object.fromEntries(((await env.DB.prepare(ADDED_HOSTS).all()).results || []).map((r) => [r.source_key, r.host])); }
    catch (e) { console.warn("outage list: added sources unreadable", e?.name || "Error"); } // their names stand in
  }
  return listOf(await readHealth(env, now), now, { hosts });
}

// --- Once a day -----------------------------------------------------------------------------------------------------
export const OUTAGE_SQL = Object.freeze({
  day: "SELECT value FROM meta WHERE key = ?1",
  // Only a list with a state that could not be read is ever replaced.
  save: `INSERT INTO meta (key, value) VALUES (?1, ?2)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE json_extract(meta.value, '$.unreadable') = 1`,
  drop: `DELETE FROM meta WHERE key >= '${PREFIX}' AND key < ?1`,
  recent: `SELECT key, value FROM meta WHERE key >= '${PREFIX}' AND key < 'outage_list;' ORDER BY key DESC LIMIT ${SHOWN}`, // ";" comes after ":"
});
const parsed = (text) => { try { return JSON.parse(text ?? "null"); } catch { return null; } };

// index.js, on the full tick. Before 17:00 New York time: no statement. Never throws. -> { day, sources, complete } when it saved, else null.
export async function outageListTick(env, now = Date.now()) {
  if (!outageListOn(env)) return null;
  const p = etParts(now), late = (p.hour - LIST_HOUR) * 60 + p.minute;
  if (late < 0) return null;
  try {
    const key = PREFIX + p.date, had = await env.DB.prepare(OUTAGE_SQL.day).bind(key).first();
    if (had && !(late < RETRY_MIN && parsed(had.value)?.unreadable === true)) return null;
    const list = await outagesNow(env, now);
    await env.DB.batch([env.DB.prepare(OUTAGE_SQL.save).bind(key, JSON.stringify(list)), env.DB.prepare(OUTAGE_SQL.drop).bind(PREFIX + addDays(p.date, -KEEP_DAYS))]);
    return { day: p.date, sources: list.out.reduce((n, o) => n + o.sources, 0), complete: list.complete };
  } catch (e) {
    console.warn("outage list unavailable", e?.name || "Error");
    return null;
  }
}

// The saved lists, newest first: [{ day, ...list }]. missing: the day whose list should be there by now and is not.
export async function savedLists(env, now = Date.now()) {
  const rows = (await env.DB.prepare(OUTAGE_SQL.recent).all()).results || [];
  const lists = rows.map((r) => ({ day: r.key.slice(PREFIX.length), ...parsed(r.value) })).filter((l) => l.v === 1 && Array.isArray(l.out));
  const due = now - 10 * MIN, p = etParts(due); // the tick that saves it comes at 17:00 to 17:04, and takes a while
  const expected = p.hour >= LIST_HOUR ? p.date : addDays(p.date, -1);
  return { lists, missing: lists.length && lists[0].day >= expected ? null : expected };
}

// GET /v1/outages (app, admin) -> { now: { ...list, lines }, saved: [{ day, ...list, lines }], missing }
export async function outagesRoute(env, now = Date.now()) {
  if (!outageListOn(env)) return json({ error: "outage_list_off" }, 409);
  const list = await outagesNow(env, now);
  const { lists, missing } = await savedLists(env, now);
  const told = (l) => ({ ...l, lines: linesOf(l) });
  return json({ now: told(list), saved: lists.map(told), missing });
}
