// Call transcripts in a private copy (binding FEED). A copy never reads the transcript site by itself, apart from a link its
// analyst pasted and got a place for: one shared reader behind FEED reads each public page once for all copies, so the site sees
// few requests however many copies there are. This is a copy's side of it; without FEED nothing here runs.
//   transcript(ask)  ready (the page's text, which the copy checks itself before it stores it) | not_yet (when to ask again, or that
//                    this was the last look) | wait | paused | no_owner | stopped | no_page | disallowed
//   slot, done       one request for a pasted link: a place and robots.txt, then how the request ended
// An event is marked missing only on the last look for its own call time or when the site has no such company, never because the
// reader was busy, stopped or did not answer: it keeps its turn for FEED_DAYS after the call. No answer (an error, a timeout, an
// answer not known here) changes nothing, and the event is asked for again in the next run.
// Kept in earnings_state: "reader" { why, since, at } while the only answers are no_owner or stopped (the alarm reads it), and
// "paste_at:<paste id>" { url, hops, asked }, where a pasted link had got to when it had to wait and the addresses before it.
import { etParts, etToUtc } from "./et.js";
import { capText } from "./cap-text.js";
import { ROBOTS_READABLE, robotsAllowed } from "./robots.js";
import { PAGE_UA, fetchCapped } from "./fetch-capped.js";
import { hostClosed } from "./no-open.js";
import { hostOf, pasteUrlCheck } from "./web-address.js";
import { SA_HOST, SA_POLICY, matchEntry } from "./transcript-pages.js";
import { SA_TEXT_TITLE, titleTickers } from "./earnings-sources.js";
import { isCoverage, urlTag, waitAt } from "./earnings-poll.js";
import { owesFire } from "./earnings-fire.js";
import * as S from "./earnings-store.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const FEED_DAYS = 14;
export const ASK_MS = 28_000;            // one question; the reader answers within 25 seconds
export const ASK_LEFT_MS = 12_000;       // none is started with less of the run left
export const DONE_MS = 3_000;            // how a request ended is always said, however little of the run is left
export const START_WAIT_MS = 20_000;     // before a run's first question, at random: no copy always comes first
export const FIRST_LOOK_MS = 90 * MIN;
const READER_KEY = "reader";
const HOPS = 3;
const iso = (ms) => new Date(ms).toISOString();
const time = (v) => { const t = Date.parse(typeof v === "string" ? v : ""); return Number.isFinite(t) ? t : null; };
const realSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// --- Times ------------------------------------------------------------------------------------------
// The first look at a call: its start, rounded down to the half hour, plus 90 minutes. The reader names every later one.
export const firstLookAt = (callAt) => iso(Math.floor(Date.parse(callAt) / (30 * MIN)) * 30 * MIN + FIRST_LOOK_MS);
// When a released event is asked for next, or null once its days are over.
export function feedNextAt(callAt, now) {
  const call = time(callAt);
  if (call === null || now > call + FEED_DAYS * DAY) return null;
  const first = firstLookAt(callAt);
  return Date.parse(first) > now ? first : iso(now);
}
// When a release came out, for a copy that sees it late (a new source, or a new copy's first days): more than a day before it was
// first seen, the date it carries counts, noon in New York when that has no time. Its card would otherwise name the wrong day and
// look for the wrong call. null: older than FEED_DAYS, no longer news.
export function releasedAt(published, firstSeen, now) {
  const pub = time(published), seen = time(firstSeen);
  if (pub === null || seen === null || seen - pub <= DAY) return firstSeen;
  const day = /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|\+00:00)?)?$/.exec(published)?.[1];
  const at = day ? etToUtc(day, 12, 0) : pub;
  return now - at > FEED_DAYS * DAY ? null : iso(at);
}

// --- One question -----------------------------------------------------------------------------------
const ANSWERS = ["ready", "not_yet", "wait", "paused", "no_owner", "stopped", "no_page", "disallowed"];
// -> the answer, or null: none within ms.
async function call(fn, ms) {
  let timer;
  const none = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try { return await Promise.race([(async () => fn())().catch(() => null), none]); } finally { clearTimeout(timer); }
}
// The same for a question, which may take long. { late: true }: no time left for one.
async function ask(ctx, fn) {
  if (!ctx.feedAsked) {
    ctx.feedAsked = true;
    const ms = Math.min(Math.floor((ctx.random || Math.random)() * START_WAIT_MS), ctx.left() - ASK_LEFT_MS - 500);
    if (ms > 0) await (ctx.sleep || realSleep)(ms);
  }
  return ctx.left() < ASK_LEFT_MS ? { late: true } : call(fn, Math.min(ASK_MS, ctx.left() - 500));
}

// --- Transcripts that are due -----------------------------------------------------------------------
// The page's text, checked as the reader of the main Zenith checks a page it read itself: the call of this event, a ticker of this
// company in the title, the company named. -> { t } | { status } (the page is another's).
function checked(a, event, w) {
  const tag = (why) => ({ status: `${why}#${urlTag(a.url)}` });
  const tickers = titleTickers(w);
  if (!matchEntry([{ url: a.url, label: a.h1, date: a.date }], event)) return tag("header_mismatch");
  if (tickers.length && !tickers.some((x) => String(a.title ?? "").includes(`(${x})`))) return tag("header_mismatch");
  if (!S.entityOk(a.text, w, { title: a.title, tickerOk: tickers.length > 0 })) return tag("entity");
  const t = capText(a.text);
  return { t: { ...t, full_chars: Math.max(Number(a.full_chars) || 0, t.full_chars), truncated: a.truncated || t.truncated ? 1 : 0 } };
}

// Asks for every due event, coverage first, and stores each answer at once.
export async function feedPoll(env, ctx) {
  const db = env.DB;
  const out = { due: 0, requests: 0, found: 0, missing: 0, waiting: 0, statuses: {}, changed: false };
  const refused = ctx.dry ? [] : [...ctx.watches.values()].filter((w) => w.transcript_status === "disallowed" && !(time(w.transcript_checked_at) > ctx.now - DAY));
  if (refused.length) {
    await db.prepare(S.WATCH_AGAIN_SQL).bind(iso(ctx.now - DAY)).run();
    for (const w of refused) w.transcript_status = "unchecked";
  }
  const due = (await db.prepare(S.DUE_FEED_SQL).bind(ctx.at, iso(ctx.now - FEED_DAYS * DAY)).all()).results || [];
  out.due = due.length;
  if (!due.length || ctx.dry) return out;
  const was = readerOf(ctx.state?.[READER_KEY]);
  let reader = was;
  const none = new Map();      // watches the site has no page for, or forbids, by the answer of this run
  for (const [i, e] of due.entries()) {
    const w = ctx.watches.get(Number(e.watch_id));
    let a = none.get(w.id) ?? null;
    if (!a) {
      a = await ask(ctx, () => env.FEED.transcript({ token: env.FEED_TOKEN, source: w.transcript_source, period: e.period_key,
        release_date: etParts(Date.parse(e.release_at)).date, call_start: e.call_at, assumed: e.call_at_source === "assumed", priority: isCoverage(w) ? "coverage" : "aux" }));
      if (a?.late) { out.waiting += due.length - i; out.refused = "deadline"; break; }
      if (a?.hold === true) a = { answer: "wait" };
      if (!ANSWERS.includes(a?.answer) || (a.answer === "ready" && !(typeof a.text === "string" && typeof a.url === "string"))) {
        out.waiting++;
        out.statuses.no_answer = (out.statuses.no_answer || 0) + 1;
        continue;
      }
      out.requests++;
      reader = a.answer === "no_owner" || a.answer === "stopped" ? { why: a.answer, since: reader?.since ?? ctx.at, at: ctx.at } : null;
    }
    const writes = [];
    const event = ({ status, next = waitAt(ctx.now), missing = false }) => {
      writes.push(db.prepare(S.EVENT_POLL_SQL).bind(e.id, missing ? null : next, status, 0, null, 1, ctx.at, missing ? 1 : 0));
      const k = status.split("#")[0];
      out.statuses[k] = (out.statuses[k] || 0) + 1;
      if (missing) out.missing++;
    };
    const watch = (status) => {
      none.set(w.id, a);
      if (w.transcript_status === status) return;
      writes.push(db.prepare(S.WATCH_STATUS_SQL).bind(w.id, status, ctx.at));
      Object.assign(w, { transcript_status: status, transcript_checked_at: ctx.at });
    };
    if (a.answer === "ready") {
      const got = checked(a, e, w);
      // The reader would only give the same page again, so the next question is a day later.
      if (!got.t) event({ status: got.status, next: iso(ctx.now + DAY) });
      else {
        const t = got.t;
        writes.push(db.prepare(S.TRANSCRIPT_INSERT_SQL).bind(w.universe_id || "u1", e.id, a.url, SA_TEXT_TITLE, ctx.at, await S.sha256Hex(t.text), t.full_chars,
          t.chars, t.bytes, t.truncated, t.text), db.prepare(S.EVENT_FOUND_SQL).bind(e.id, ctx.at));
        out.found++;
        out.statuses.found = (out.statuses.found || 0) + 1;
        owesFire(ctx);
      }
    } else if (a.answer === "not_yet") event({ status: a.found ? "not_ready" : "no_entry", next: time(a.next_at) === null ? waitAt(ctx.now) : a.next_at, missing: a.last === true });
    else if (a.answer === "no_page") { watch("not_found"); event({ status: "no_page", missing: true }); }
    else if (a.answer === "disallowed") { watch("disallowed"); event({ status: "robots_disallowed" }); }
    else { out.waiting++; event({ status: a.answer === "wait" && a.found ? "entry_found" : a.answer }); }
    await db.batch(writes);
  }
  if (JSON.stringify(reader) !== JSON.stringify(was)) {
    await (reader ? db.prepare(S.STATE_PUT_SQL).bind(READER_KEY, JSON.stringify(reader)) : db.prepare(S.PASTE_UNLOCK_SQL).bind(READER_KEY)).run();
  }
  out.changed = out.requests > 0;
  return out;
}
function readerOf(value) {
  try {
    const v = JSON.parse(value ?? "null");
    return v && time(v.since) !== null ? { why: v.why, since: v.since, at: v.at } : null;
  } catch { return null; }
}

// --- A pasted link of the site ----------------------------------------------------------------------
// The copy reads the page itself, on a place of the shared reader's hour for the page and for each redirect, robots.txt checked for
// each. Nothing of the link reaches the shared reader. A link that gets no place waits, and goes on later from the address it had
// reached: no address is asked for twice. What the page answers, a 403 too, is this link's own answer.
// closedUrl: as fetchCapped takes it, asked for each address.
// p: a row of PENDING_PASTES_APART_SQL. -> { page, url } | { value, url?, fetched? } | { wait }.
export async function feedPaste(env, ctx, p, w, { closedUrl = null } = {}) {
  if (![...ctx.watches.values()].some((x) => x.enabled && x.transcript_source)) return { value: "refused" };   // this copy reads no transcripts
  const first = pasteUrlCheck(p.url, { callPage: true }).url;
  let { url, hops, asked: before } = reachedOf(p.reached) ?? { url: first, hops: 0, asked: [] };
  const asked = new Set([first, ...before]);
  const priority = isCoverage(w) ? "coverage" : "aux";
  const done = (status, retryAfterMs = null) => call(() => env.FEED.done({ token: env.FEED_TOKEN, status, retryAfterMs }), DONE_MS);
  for (;;) {
    const place = await ask(ctx, () => env.FEED.slot({ token: env.FEED_TOKEN, priority }));
    if (place?.answer !== "ok" || !ROBOTS_READABLE.includes(place.robots?.status)) return { wait: place?.late ? "deadline" : String(place?.answer ?? "no_answer").slice(0, 20) };
    if (!robotsAllowed({ robots_status: place.robots.status, robots_text: place.robots.text ?? "" }, url)) {
      await done("not_sent");
      return { value: "robots_disallowed", fetched: hops > 0 };
    }
    if (!(ctx.left() > SA_POLICY.timeoutMs + 500)) { await done("not_sent"); return { wait: "deadline" }; }
    asked.add(url);
    const page = await fetchCapped(url, { ua: PAGE_UA, timeoutMs: SA_POLICY.timeoutMs, maxBytes: SA_POLICY.maxBytes, allowHost: (h) => h === SA_HOST, closed: hostClosed, closedUrl, follow: false, fetchImpl: ctx.fetchImpl });
    await done(page.reason === "headline_only" ? "not_sent" : page.status, page.retryAfterMs ?? null);
    if (page.status !== "redirect") return { page, url };
    const next = pasteUrlCheck(page.url, { callPage: true });
    if (next.error || hostOf(next.url) !== SA_HOST || asked.has(next.url) || hops >= HOPS) return { value: "refused", fetched: true };
    url = next.url;
    hops++;
    await env.DB.prepare(S.STATE_PUT_SQL).bind(S.pasteAtKey(p.id), JSON.stringify({ url, hops, asked: [...asked] })).run();
  }
}
function reachedOf(value) {
  try {
    const v = JSON.parse(value ?? "null"), url = pasteUrlCheck(v?.url, { callPage: true }).url;
    return url && Number.isInteger(v.hops) ? { url, hops: v.hops, asked: Array.isArray(v.asked) ? v.asked : [] } : null;
  } catch { return null; }
}
