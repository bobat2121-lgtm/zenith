// Days of the call transcripts' website, made up: the main Zenith and several copies, each in its runs of 5 minutes, over
// the real desk and shared reader, on a clock that moves only when everybody waits. The main Zenith's reader and the
// copies' side are stand-ins that keep the rules of the real ones. Every statement, call and request takes some time, so
// calls that run at the same time do cross. Exports only.
import * as desk from "../../feed/src/desk.js";
import { backoffNow, blockPause, isBlock } from "../../worker/src/block-steps.js";
import { SA_POLICY, indexUrl } from "../../worker/src/transcript-pages.js";
import { etToUtc } from "../../worker/src/et.js";
import { binding, feedEnv, iso, quiet, TOKENS, sha } from "./feed.js";
import { HOUR, MIN, SITE, callHtml, listHtml, pathOf, virtualTime } from "./feed-site.js";

const SEC = 1000, RUN = 5 * MIN;
// Pseudo-random numbers from a seed, so that a day that went wrong can be run again.
export function numbers(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return Object.assign(next, { between: (lo, hi) => lo + next() * (hi - lo), pick: (list) => list[Math.floor(next() * list.length)] });
}

// n calls of made-up companies on the two days, 4 in 10 in the morning and the rest after the close; one in seven is never listed.
function callsOf(rnd, prefix, n, dates) {
  return Array.from({ length: n }, (_, i) => {
    const date = rnd.pick(dates), [h, m] = rnd() < 0.4 ? rnd.pick([[8, 30], [9, 0], [10, 0]]) : rnd.pick([[16, 30], [17, 0], [17, 30]]);
    const start = etToUtc(date, h, m), slug = `${prefix}${i}`;
    return { slug, id: 1000 + i, date, start, listed: rnd() < 0.15 ? Infinity : start + rnd.between(85, 125) * MIN };
  });
}

// opts: seed, days, copies, ownerCalls, copyCalls, shared (calls all copies have), busy (every copy asks for something in every run),
// deskFails (share of the main Zenith's calls to the desk that get no answer), pastes (a copy's chance of a pasted link a run),
// blockAt ([{ at: ms after the start, status, retryAfter }]: the next request then gets that answer), together (every run in the main
// Zenith's minute, where the two readers meet).
export async function simulate({ seed = 1, days = 2, copies = 5, ownerCalls = 20, copyCalls = 15, shared = 2, busy = false, deskFails = 0, pastes = 0, blockAt = [], together = false } = {}) {
  const rnd = numbers(seed), start = Date.parse("2026-11-10T05:00:00Z"), end = start + days * 24 * HOUR, dates = ["2026-11-10", "2026-11-11"].slice(0, days);
  const time = virtualTime(start), { clock, sleep, run } = time;
  const ids = Array.from({ length: copies }, (_, i) => `a${70 + i}`);
  const raw = feedEnv({ copies: [] });
  for (const id of ids) {
    TOKENS[id] ??= `syn-token-${id}-${"d".repeat(28)}`;
    raw.DB.db.prepare("INSERT INTO feed_copies VALUES (?, ?, 'active', '2026-01-01T00:00:00.000Z')").run(id, sha(TOKENS[id]));
  }
  raw.DB.exec("UPDATE desk SET stopped = 0");
  const slowly = (fn) => async (...a) => { await sleep(rnd.between(1, 15)); return fn(...a); };
  const statement = (s) => ({ raw: s, bind: (...a) => statement(s.bind(...a)), all: slowly(() => s.all()), first: slowly(() => s.first()), run: slowly(() => s.run()) });
  const env = { ...raw, DB: { prepare: (q) => statement(raw.DB.prepare(q)), batch: slowly((list) => raw.DB.batch(list.map((x) => x.raw))) } };

  // --- The site ---
  const mine = callsOf(rnd, "own", ownerCalls, dates), all = callsOf(rnd, "all", shared, dates);
  const theirs = new Map(ids.map((id) => [id, [...callsOf(rnd, `${id}x`, copyCalls, dates), ...all].map((c) => ({ ...c, aux: rnd() < 0.7, next: c.start + 90 * MIN }))]));
  const listed = new Map([...mine, ...all, ...[...theirs.values()].flat()].map((c) => [c.slug, c]));
  const log = [], blocks = [...blockAt];
  const fetchAs = (who) => async (url) => {
    const r = { who, url: String(url), start: clock(), end: null };
    log.push(r);
    await sleep(rnd.between(200, 2500));
    r.end = clock();
    if (blocks.length && r.start >= start + blocks[0].at) {
      const b = blocks.shift();
      r.status = b.status;
      return new Response("", { status: b.status, headers: b.retryAfter ? { "retry-after": String(b.retryAfter) } : {} });
    }
    r.status = 200;
    if (r.url === `${SITE}/robots.txt`) return new Response("User-agent: *\nDisallow: /pro/");
    const c = [...listed.values()].find((x) => r.url.startsWith(indexUrl(x.slug)));
    if (!c) return new Response("", { status: r.status = 404 });
    const there = r.start >= c.listed;
    if (r.url === indexUrl(c.slug)) return new Response(listHtml(c.slug, there ? [c] : [{ id: 1, name: "q2-2026", label: "Earnings Call: Q2 2026", date: "2026-08-11" }]));
    return new Response(callHtml(c), { status: there ? 200 : 404 });
  };

  // --- The main Zenith: 15 requests a clock hour, 3 seconds apart, its own pause; a first look 30 minutes after the call,
  // then every 5 minutes to 6 hours and every 30 to 48 ---
  const own = { hour: null, count: 0, last: 0, paused: 0, reason: null, backoff: null, waiting: null, alone: false, unconfirmed: [], ended: 0, deskPaused: null, refused: 0, asked: 0, longestWait: 0 };
  const got = [];
  for (const c of mine) Object.assign(c, { next: c.start + 30 * MIN, found: false });
  async function ownerRun(at) {
    await sleep(rnd.between(1, 40) * SEC); // the stage comes late in a run
    const until = clock() + 12 * SEC;
    let asks = true, host = true;
    // A call to the desk: 1 in some gets no answer within 300 ms, and half of those reached the desk all the same.
    const call = async (fn) => {
      if (!asks) return undefined;
      if (rnd() < deskFails) {
        if (rnd() < 0.5) await fn();
        await sleep(300);
        asks = false;
        return undefined;
      }
      await sleep(rnd.between(2, 60));
      return fn();
    };
    const ask = async () => {
      for (;;) {
        const asked = clock(), word = await call(() => desk.slot(env, { now: clock() }));
        own.asked++;
        if (word === undefined) { own.unconfirmed.push(asked); return true; }
        if (word === "ok") { own.waiting = null; own.alone = false; return true; }
        if (word === "paused") { own.waiting = null; own.alone = false; return false; }
        if (word === "soon" && clock() + 2 * SEC + 6500 < until) { await sleep(2 * SEC); continue; }
        own.refused++;
        own.waiting ??= clock();
        own.longestWait = Math.max(own.longestWait, clock() - own.waiting);
        const since = Math.max(own.waiting, own.ended);
        if (!own.deskPaused && clock() - since >= HOUR) { own.alone = true; return true; }
        return false;
      }
    };
    const get = async (url) => {
      const wait = Math.max(0, own.last + SA_POLICY.spacingMs - clock());
      if (!host || clock() < own.paused || clock() + wait + 6500 > until) return null;
      await sleep(wait);
      const hour = iso(clock()).slice(0, 13), level = backoffNow({ backoff: own.backoff }, SA_POLICY, clock()).level;
      if (hour !== own.hour) Object.assign(own, { hour, count: 0 });
      if (!await ask()) { host = false; return null; }
      if (own.count >= level) { host = false; await call(() => desk.done(env, "not_sent", null, { now: clock() })); if (!asks) own.unconfirmed.pop(); return null; }
      own.count++;
      const r = await fetchOwner(url), res = { status: r.status === 200 ? "ok" : `http_${r.status}`, retryAfterMs: r.headers.get("retry-after") ? Number(r.headers.get("retry-after")) * SEC : null };
      own.last = clock();
      if (isBlock(res)) {
        const p = blockPause(backoffNow({ backoff: own.backoff }, SA_POLICY, clock()), res, SA_POLICY, clock());
        Object.assign(own, { backoff: p.backoff, paused: clock() + p.ms, reason: p.reason });
        host = false;
      }
      await call(() => desk.done(env, res.status, res.retryAfterMs, { now: clock() }));
      return r;
    };
    const due = mine.filter((c) => c.next <= at && !c.done).sort((a, b) => a.start - b.start);
    if (due[0]) {
      const c = due[0], again = () => { const age = clock() - c.start; c.next = at + (age < 6 * HOUR ? RUN : 30 * MIN); if (age > 48 * HOUR) c.done = "missing"; };
      let ok = true;
      if (!c.found) { const r = await get(indexUrl(c.slug)); ok = r?.status === 200; if (ok) { c.found = (await r.text()).includes(pathOf(c.slug, c)); if (!c.found) again(); } }
      if (ok && c.found) { const r = await get(SITE + pathOf(c.slug, c)); if (r?.status === 200) { c.done = "found"; got.push({ who: "owner", after: clock() - c.start }); } }
    }
    asks ||= rnd() < 0.5; // the check-in is asked again half of the time after a failed call: it is another call to the desk
    const back = await call(() => desk.here(env, { paused_until: own.paused > clock() ? iso(own.paused) : null, reason: own.paused > clock() ? own.reason : null,
      unconfirmed: own.unconfirmed.map(iso), waiting_since: own.waiting ? iso(own.waiting) : null }, { now: clock() }));
    if (back) { own.deskPaused = back.paused_until; own.ended = Date.parse(back.pause_ended_at ?? "") || own.ended; }
    own.unconfirmed = own.unconfirmed.filter((t) => t > clock() - HOUR);
  }
  const fetchOwner = fetchAs("owner");

  // --- A copy: coverage first, then a page already found, then the oldest call ---
  const answers = {};
  async function copyRun(id, at) {
    const feed = binding(env, id, { clock, sleep, fetchImpl: fetchAs(id) }), until = clock() + 50 * SEC, token = TOKENS[id];
    if (rnd() < pastes) {
      const s = await feed.slot({ token, priority: rnd.pick(["coverage", "aux"]) });
      answers[`paste ${s.answer}`] = (answers[`paste ${s.answer}`] ?? 0) + 1;
      if (s.answer === "ok") {
        const r = await fetchAs(`${id} paste`)(`${SITE}/stocks/pasted/transcripts/${Math.floor(rnd() * 1e6)}-q3-2026/`);
        await feed.done({ token, status: `http_${r.status}`, retryAfterMs: null });
      }
    }
    await sleep(rnd.between(0, 20) * SEC);
    const list = theirs.get(id);
    if (busy && !list.some((c) => !c.done && c.next <= at)) { // something new to look for in every run
      const c = { slug: `${id}y${log.length}`.slice(0, 12), id: 1, date: "2026-11-10", start: at - 2 * HOUR, listed: Infinity, aux: rnd() < 0.7, next: at };
      listed.set(c.slug, c); list.push(c);
    }
    for (const c of list.filter((x) => !x.done && x.next <= at).sort((a, b) => a.aux - b.aux || Boolean(b.found) - Boolean(a.found) || a.start - b.start)) {
      if (until - clock() < 12 * SEC) break;
      const a = await feed.transcript({ token, source: `stockanalysis:${c.slug}`, period: "FY2026Q3", release_date: c.date, call_start: iso(c.start), assumed: false, priority: c.aux ? "aux" : "coverage" });
      answers[a.answer] = (answers[a.answer] ?? 0) + 1;
      if (a.answer === "ready") { c.done = "found"; got.push({ who: id, aux: c.aux, after: clock() - c.start }); }
      else if (a.answer === "not_yet") { if (a.last) c.done = "missing"; else c.next = Date.parse(a.next_at); }
      else c.found ||= a.found;
    }
  }

  const { lines } = await quiet(() => {
    const work = [];
    const every = (offset, fn) => work.push(run(async () => {
      for (let at = start + offset; at < end; at += RUN) { if (clock() < at) await sleep(at - clock()); await fn(at); }
    }));
    every(0, ownerRun);
    ids.forEach((id, i) => every(together ? 0 : ((i % 4) + 1) * MIN, (at) => copyRun(id, at)));
    return Promise.all(work);
  });
  return { log, got, own, answers, env: raw, lines, open: [...theirs.values()].flat().filter((c) => !c.done && c.listed < end).length, ids };
}
