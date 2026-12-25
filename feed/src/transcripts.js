// The shared reader of the call transcripts' website: a page is read once and serves every copy that asks for it.
//
// transcript({ token, source, period, release_date, call_start, assumed, priority }) looks for one call. Answers:
//   ready        url, title, h1, date, text, full_chars, truncated: the copy checks the page itself
//   not_yet      next_at, the next look for this call's start, or last: true; found: listed, and its page is not ready
//   wait         no slot, or a read that failed: ask again in the next run; found: true when the call is listed
//   paused, no_owner, stopped   nothing is read now (desk.js); the same for the copy
//   no_page      the site has no such list; said for a day without asking again
//   disallowed   robots.txt forbids the address
// slot({ token, priority }) and done({ token, status, retryAfterMs }): one request for a pasted link, which the copy reads and
// keeps itself. ok brings robots.txt. Neither the link nor its page comes here.
//
// It answers from what it holds when it can. A list is read again when a look for the asked call has come due since the
// last read (looks.js); a page that is listed and not ready, likewise. So a copy with a wrong time uses up nothing for the
// others. What a copy sent about its event is used for this one answer and never stored or logged.
//
// One call makes at most a few requests, one after the other. After each it starts again from what is stored, so that of
// two copies waiting for one page the second finds it there.
import { fetchCapped, PAGE_UA } from "../../worker/src/fetch-capped.js";
import { ROBOTS_MAX_BYTES, ROBOTS_READABLE, ROBOTS_TTL_MS, robotsAllowed } from "../../worker/src/robots.js";
import { capText } from "../../worker/src/cap-text.js";
import { pasteHopProblem } from "../../worker/src/web-address.js";
import { isBlock } from "../../worker/src/block-steps.js";
import { SA_HOST, SA_POLICY, indexUrl, matchEntry, pageHeader, parseIndex, parseTranscriptPage, slugOf } from "../../worker/src/transcript-pages.js";
import { TEST_COPIES, guarded, holdFor, whoAsks } from "./auth.js";
import { KEEP_PAGES_MS, finish, linkDone, markCoverage, reserve } from "./desk.js";
import { halfHour, looksOf } from "./looks.js";

export const ANSWER_MS = 25_000;             // a call answers within this; what is not finished then is "wait"
const REQUEST_MS = SA_POLICY.timeoutMs + 500; // a request starts only with this much of it left
const OUT_MS = 2_000;                        // while another request is out: look again this soon, it may bring the same page
const HOPS_MAX = 3;
const NO_PAGE_MS = 24 * 3_600_000;
const AFTER_LAST_MS = 12 * 3_600_000;        // between two tries of an address that still fails when the last look is over
const GONE = ["http_404", "http_410"];
export const ROBOTS_URL = `https://${SA_HOST}/robots.txt`;

export const SQL = {
  // A test copy gets the made-up page in place of the real one. ?1 address ?2 1 for a test copy ?3 KEEP_PAGES_MS ago
  page: "SELECT * FROM transcript_pages WHERE url = ?1 AND ((test = 1 AND ?2 = 1) OR (test = 0 AND read_at >= ?3)) ORDER BY test DESC LIMIT 1",
  // A request that brought no page: what was read before stays. ?1 url ?2 kind ?3 now ?4 status ?5 next address ?6 hops
  tried: `INSERT INTO transcript_pages (url, kind, read_at, status, final_url, hops) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
   ON CONFLICT (url, test) DO UPDATE SET read_at = excluded.read_at, status = excluded.status, final_url = excluded.final_url, hops = excluded.hops`,
  read: `INSERT INTO transcript_pages (url, kind, read_at, good_at, status, final_url, calls_json, title, h1, call_date, body, full_chars, truncated)
   VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
   ON CONFLICT (url, test) DO UPDATE SET read_at = excluded.read_at, good_at = excluded.good_at, status = excluded.status, final_url = excluded.final_url,
     hops = 0, calls_json = excluded.calls_json, title = excluded.title, h1 = excluded.h1, call_date = excluded.call_date, body = excluded.body,
     full_chars = excluded.full_chars, truncated = excluded.truncated`,
};

const iso = (ms) => new Date(ms).toISOString();
const WAIT = { answer: "wait" };
const LIMITS = { robots: { accept: "text/plain,*/*;q=0.5", maxBytes: ROBOTS_MAX_BYTES }, list: { maxBytes: SA_POLICY.maxBytes }, call: { maxBytes: SA_POLICY.maxBytes } };

// --- What is stored -----------------------------------------------------------------------------------------------
async function pageOf(run, url) {
  const row = await run.env.DB.prepare(SQL.page).bind(url, Number(TEST_COPIES.includes(run.copy)), iso(run.clock() - KEEP_PAGES_MS)).first();
  return row && row.test ? { ...row, read_at: iso(run.clock()), good_at: iso(run.clock()) } : row; // a made-up page counts as just read
}

// An address of the site itself: a redirect may lead nowhere else.
const ours = (url) => { try { const u = new URL(url); return !pasteHopProblem(u) && u.hostname === SA_HOST; } catch { return false; } };

// What a page's columns hold, from its HTML: [status, calls_json, title, h1, call_date, body, full_chars, truncated].
export function readPage(kind, slug, html) {
  if (kind === "robots") return ["ok", null, null, null, null, String(html).slice(0, ROBOTS_MAX_BYTES), null, null];
  if (kind === "list") return ["ok", JSON.stringify(parseIndex(html, slug)), null, null, null, null, null, null];
  const h = pageHeader(html), p = parseTranscriptPage(html, { label: h.h1, date: h.date });
  if (p.status !== "ok") return ["not_ready", null, null, null, null, null, null, null];
  const t = capText(p.text);
  return ["ok", null, h.title.slice(0, 500), h.h1.slice(0, 500), h.date, t.text, t.full_chars, t.truncated];
}

async function store(run, get, res) {
  const db = run.env.DB, at = iso(run.clock()), { url, kind } = get;
  if (res.status === "redirect" && get.hops < HOPS_MAX && ours(res.url)) {
    await db.prepare(SQL.tried).bind(url, kind, at, "redirect", res.url, get.hops + 1).run();
  } else if (isBlock(res)) { // nothing was read: the first look after the pause asks again
  } else if (res.status === "ok" || (GONE.includes(res.status) && kind !== "list")) { // an answer, also when it says that there is nothing
    const [status, ...cols] = res.status === "ok" ? readPage(kind, get.slug, res.html) : [res.status, null, null, null, null, null, null, null];
    await db.prepare(SQL.read).bind(url, kind, at, status, get.from, ...cols).run();
  } else {
    await db.prepare(SQL.tried).bind(url, kind, at, res.status === "redirect" ? "refused" : res.status, null, 0).run();
  }
}

// --- One request --------------------------------------------------------------------------------------------------
// The request that reads this address, or goes on where its redirects had led.
const getOf = (kind, url, row, slug) => (row?.status === "redirect" ? { kind, url, slug, from: row.final_url, hops: row.hops } : { kind, url, slug, from: url, hops: 0 });

// Asks a slot, reads and stores. -> { read: true }, {} after a wait for the space, or the { answer } that ends the call.
async function send(run, get, as) {
  const got = await slotFor(run, { ...as, list: get.kind === "list" && get.hops === 0 }, REQUEST_MS);
  if (!got.id) return got;
  const res = await fetchCapped(get.from, { ua: PAGE_UA, timeoutMs: SA_POLICY.timeoutMs, follow: false, allowHost: (h) => h === SA_HOST, fetchImpl: run.fetchImpl, ...LIMITS[get.kind] });
  // Stored before the request counts as ended: until then nobody else gets a slot, so nobody reads the page a second time.
  try { await store(run, get, res); } finally { await finish(run.env, got.id, res, run.clock()); }
  return isBlock(res) ? { answer: "paused" } : { read: true };
}
// Waits out the space after the last request while there is time, and then lets the caller look again at what is stored.
// -> { id }, {} after such a wait, or { answer }.
async function slotFor(run, ask, needMs) {
  const r = await reserve(run.env, ask, run.clock());
  if (r.id) return r;
  if (r.word === "space") {
    const ms = r.out ? OUT_MS : Math.max(r.until - run.clock(), 100);
    if (run.until - run.clock() >= ms + (r.out ? 0 : needMs)) { await run.sleep(ms); return {}; }
  } else if (r.word !== "wait") return { answer: r.word };
  if (ask.kind === "coverage") await markCoverage(run.env, run.clock());
  return WAIT;
}

// robots.txt, read once a day: { row } to judge an address with, { get } when it has to be read first, or { answer }.
async function robotsOf(run) {
  const row = await pageOf(run, ROBOTS_URL), now = run.clock();
  if (row && ROBOTS_READABLE.includes(row.status) && Date.parse(row.good_at) > now - ROBOTS_TTL_MS) return { row };
  if (row && row.status !== "redirect" && !ROBOTS_READABLE.includes(row.status) && Date.parse(row.read_at) >= halfHour(now)) return WAIT;
  return { get: getOf("robots", ROBOTS_URL, row) };
}
const allowed = (robots, url) => robotsAllowed({ robots_status: robots.status, robots_text: robots.body }, url);

// --- transcript ---------------------------------------------------------------------------------------------------
// The question as it is used here. A malformed one is a fault, never an answer about the site.
function askOf(a) {
  const slug = slugOf(a?.source), start = Date.parse(a?.call_start ?? "");
  if (!slug || !Number.isFinite(start) || typeof a.period !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(a.release_date ?? "") || !["coverage", "aux"].includes(a.priority)) throw new TypeError("ask");
  return { slug, kind: a.priority, looks: looksOf(start, a.assumed === true), event: { period_key: a.period, release_at: `${a.release_date}T17:00:00Z` } };
}

// Is this address to be read (again)? After a read that failed only from the next half hour on, and after the last look, which
// is then still owed, only every 12 hours.
function toRead(row, looks, now) {
  if (row?.status === "redirect") return true;
  const good = Date.parse(row?.good_at ?? "") || 0, tried = Date.parse(row?.read_at ?? "") || 0;
  return looks.some((t) => t > good && t <= now) && (tried < looks.at(-1) ? tried < halfHour(now) : tried <= now - AFTER_LAST_MS);
}
// The answer when nothing is to be read: the next look, or that the last one is over.
function notYet(row, looks, now, found) {
  const good = Date.parse(row?.good_at ?? "") || 0;
  if (looks.some((t) => t > good && t <= now)) return found ? { ...WAIT, found } : WAIT; // the last read failed
  const next = looks.find((t) => t > now);
  return { answer: "not_yet", next_at: next ? iso(next) : null, last: !next, found };
}

// What to do now for one call: { answer, ... } or { get, found }.
async function stepOf(run, ask) {
  const listUrl = indexUrl(ask.slug), list = await pageOf(run, listUrl), now = run.clock();
  if (GONE.includes(list?.status) && Date.parse(list.read_at) > now - NO_PAGE_MS) return { answer: "no_page" };
  const known = GONE.includes(list?.status) ? null : list;
  const entry = known?.calls_json ? matchEntry(JSON.parse(known.calls_json), ask.event) : null;
  const call = entry && await pageOf(run, entry.url);
  if (call?.status === "ok") {
    return { answer: "ready", url: call.final_url, title: call.title, h1: call.h1, date: call.call_date, text: call.body, full_chars: call.full_chars, truncated: call.truncated };
  }
  const found = Boolean(entry);
  let get = null;
  if (known?.test) return notYet(known, ask.looks, now, found); // beside a made-up list nothing real is read
  // A page that is gone may be listed under another address by now.
  if ((!entry || GONE.includes(call?.status)) && toRead(known, ask.looks, now)) get = getOf("list", listUrl, known, ask.slug);
  else if (!entry) return notYet(known, ask.looks, now, false);
  else if (!call || toRead(call, ask.looks, now)) get = getOf("call", entry.url, call);
  else return notYet(call, ask.looks, now, true);
  const robots = await robotsOf(run);
  if (robots.answer) return { ...robots, ...(found ? { found } : {}) };
  if (robots.get) return { get: robots.get, found };
  return allowed(robots.row, get.from) ? { get, found } : { answer: "disallowed" };
}

async function look(run, ask) {
  for (;;) {
    const step = await stepOf(run, ask);
    if (step.answer) return step;
    const end = await send(run, step.get, { kind: ask.kind });
    if (end.answer) return end.answer === "wait" && step.found ? { ...end, found: true } : end;
  }
}

const realSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const runOf = (env, copy, { clock = Date.now, sleep = realSleep, fetchImpl } = {}) => ({ env, copy, clock, sleep, fetchImpl, until: clock() + ANSWER_MS });

// later(promise): keeps the Worker running until the work is done, so a page read for a caller that has gone is still stored.
export function transcript(env, props, args, { later = () => {}, ...opts } = {}) {
  return guarded("transcript", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    const work = look(runOf(env, copy, opts), askOf(args));
    later(work.catch(() => {}));
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(WAIT), ANSWER_MS); });
    try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
  });
}

// --- Pasted links -------------------------------------------------------------------------------------------------
export function slot(env, props, args, opts = {}) {
  return guarded("slot", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    if (!["coverage", "aux"].includes(args.priority)) throw new TypeError("ask");
    const run = runOf(env, copy, opts), as = { kind: "paste", aux: args.priority === "aux" };
    for (;;) {
      let robots = await robotsOf(run);
      if (robots.answer) return robots;
      if (robots.row) {
        const got = await slotFor(run, { ...as, link: true }, 0);
        if (got.id) return { answer: "ok", robots: { status: robots.row.status, text: robots.row.body ?? "" } };
        if (!got.answer) continue;
        if (got.answer !== "look") return got;
        // After a pause the first request is never a pasted link. No look came before it, so robots.txt is read.
        robots = { get: getOf("robots", ROBOTS_URL, robots.row) };
      }
      const end = await send(run, robots.get, as);
      if (end.answer) return end;
      if (end.read) return WAIT; // that was the request; the link goes in a later run
    }
  });
}

export function done(env, props, args, { now = Date.now() } = {}) {
  return guarded("done", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    await linkDone(env, args.status, args.retryAfterMs ?? null, now);
    return { ok: true };
  });
}
