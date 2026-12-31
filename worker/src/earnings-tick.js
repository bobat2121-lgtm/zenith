// Earnings summaries: the cron stage (switch EARNINGS; index.js scheduled(), last in the tick).
//   off (unset, empty or anything else): returns { ran: false } before any statement or fetch.
//   detect | summarize: sub-stages in a fixed order, each in its own try/catch:
//     detect  - scan new items and aux items (one batch, from cursors in earnings_state), keep the rows of
//               watched names that are releases or date notices as candidates; a notice makes its expected event;
//     release - up to 3 due release candidates a tick: the release text (an untruncated doc-store copy, else
//               EDGAR, else the company's own IR host only), the 6-K and periodic-report checks, the fiscal
//               period, the event (SEC and IR copies of one release share it), the call time, the texts;
//     paste   - up to 2 URLs the owner pasted (POST /v1/earnings/action), oldest first: each fetched once (robots.txt
//               read first), checked (length, company named, the event's period), answered by one paste_result row
//               and never retried; an accepted text is full-source text (transcript_found, the full summary fires);
//     fire    - summarize only: start the summary routine for each event whose first take (release text) or
//               full summary (full-source text) is due, deduped, re-fired once, capped (earnings-fire.js). It runs
//               before any Stock Analysis request, so those never hold a fire; a re-fire waits for "fire_late";
//     terms   - weekly while a watch uses Stock Analysis: a changed terms page pauses the host until an admin
//               resumes it;
//     poll    - released events due a poll (earnings-poll.js), at most one index read a tick: the index until it
//               lists the call, then the call's page (3 s later in the same tick, on the host's page slot, else first
//               next tick); a ready transcript is stored and ends the polling; an event left without a request stays
//               due and goes first next tick; coverage requests all have their turn before any aux request (aux uses
//               only the slots coverage left, and leaves the hour one request for each tick still to come);
//     probe   - the lowest priority: one watch a tick whose transcript source (Stock Analysis) was never checked (a
//               coverage watch before an aux one), one index read, and none in a tick where an event was due a poll.
//               Every Stock Analysis request obeys robots.txt, the host's lease, pause and caps, one request at a time
//               with a gap between (earnings-net.js);
//     fire_late - summarize only, when the tick owes a fire: a transcript stored by the poll, or a re-fire the first
//               pass left (after a transcript request, a further one goes only with time left for this pass);
//     house   - expected events with no release in 14 days close; an event found only by remarks that failed the
//               company check goes back to released (S.HOUSE_UNFOUND_SQL); released events with no transcript 48 h
//               after the call are marked missing; candidates pending for 48 h expire.
// At the end the desk both transcript readers share is told how things stand (reader-desk.js).
// A private copy (binding FEED) never reads the transcript site itself: "poll" asks the shared reader (reader-feed.js), "terms" and
// "probe" do nothing, "paste" reads a link to that site only on a place the shared reader gives.
// Silent, bounded and fail-open: a cooperative deadline (earningsMs, 12 s unless set) and an outer race 1 s later; the
// caller logs one line only when something changed. Writes only earnings_* tables; never reads or writes
// news-monitor-db; sends nothing but the routine fire (event id and stage only, summarize only).
import { earningsMode } from "./earnings-mode.js";
import { noticeDate } from "./calendar.js";
import { etParts, addDays } from "./et.js";
import { nowIso } from "./lib.js";
import { releaseSecLease, secLeaseHeld, secLeaseUntil, secUserAgent, takeSecLease, filingIndexUrl, primaryFromIndex, PAGE_UA } from "./excerpt.js";
import { classifyItem, parsePeriod, noticePeriod, noticeText, releasePeriod, samePeriod, notNews, OLD_DAYS, parseCallTime, callAtOn, watchIndex, matchWatch, parseWatchRow,
  parseFilingTitleE, PERIODIC_FORMS, readOpening } from "./earnings-detect.js";
import { HOSTS, fetchCapped, ownHost, hostOf, exhibitsFromIndex, earningsHtmlText, capText, REMARKS_RE, hostOpen, robotsAllowed, releaseHosts,
  hostGet, isBlock, suffixHit, NEVER_AUTO, pasteUrlCheck, pasteHopProblem, ROBOTS_MAX_BYTES, keepStreak } from "./earnings-net.js";
import { secGap } from "./sec-pace.js";
import { HEADLINE_ONLY, headlineOnly, hostClosed } from "./no-open.js";
import { addressClosed } from "./closed-address.js";
import { copyId } from "./copy-guard.js";
import { earningsMs } from "./earnings-settings.js";
import { deskCheckIn, deskOwn, hasDesk } from "./reader-desk.js";
import { FEED_DAYS, feedNextAt, feedPaste, feedPoll, releasedAt } from "./reader-feed.js";
import { SA_HOST, SA_TERMS_URL, SA_TEXT_TITLE, slugOf, indexUrl, mainSlice, pageHeader, parseTranscriptPage, pasteSlice, periodWritten,
  dateWritten, titleTickers, pastedCallOk } from "./earnings-sources.js";
import { planPoll, afterIndex, afterPage, probeDue, probeStatus, waitAt, isCoverage, auxHourReserve, PROBE_PER_TICK, FAST_UNTIL_HOURS } from "./earnings-poll.js";
import * as S from "./earnings-store.js";
import { fireStage, owesFire } from "./earnings-fire.js";

export const EARNINGS_MS = 12_000;       // the default of earningsMs (earnings-settings.js)
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const MAX_TRIES = 8;
export const RETRY_MINUTES = [5, 5, 10, 20, 40, 60];
export const MIN_RELEASE_CHARS = 2000;   // a doc-store copy is used only from this length
export const MIN_FETCHED_CHARS = 200;    // a fetched release shorter than this is a failed read
export const SEC_PER_CANDIDATE = 4;      // index, release exhibit, at most 2 remarks exhibits
export const PASTE_MIN_CHARS = 2000;    // a pasted page's text is accepted only from this length
const SEC = HOSTS["www.sec.gov"];
const IR = HOSTS.ir;
const PASTE = HOSTS.paste;
const etDate = (iso) => etParts(Date.parse(iso)).date;

const SUBSTAGES = [["detect", detectStage], ["release", releaseStage], ["paste", pasteStage], ["fire", fireStage], ["terms", termsStage],
  ["poll", pollStage], ["probe", probeStage], ["fire_late", (env, ctx) => fireStage(env, ctx, { late: true })], ["house", houseStage]];

function warnOnce(name, e) {
  console.warn(`earnings ${name} unavailable`, String(e?.name || "Error"));
}

// -> { ran: false } | { ran: true, mode, changed, detect, release, probe, poll, paste, terms, fire, fire_late?, house, timeout? }
// dry: reads only (no write, no fetch), for the admin tick action. sleep(ms): the wait between two requests to one
// host (a timer by default; tests pass their own), random: Math.random unless a test says otherwise. The time left is measured with Date.now(); the gap between
// requests to a host, its lease and its pauses with earnings-net.js wallNow (Date.now(), or `now` when later).
export async function earningsTick(env, { now = Date.now(), fetchImpl = fetch, deadlineMs = earningsMs(env), dry = false, sleep = null, random = Math.random } = {}) {
  const mode = earningsMode(env);
  if (mode === "off" || !env?.DB) return { ran: false };
  const t0 = Date.now(), left = () => deadlineMs - (Date.now() - t0);
  const r = { ran: true, mode, changed: false, detect: null, release: null, probe: null, poll: null, paste: null, terms: null, fire: null, house: null };
  if (dry) r.dry = true;
  // The site's lease outlasts the stage, however long that is set to run.
  const SA = { ...HOSTS[SA_HOST], leaseMs: Math.max(HOSTS[SA_HOST].leaseMs, earningsMs(env) + 3000) };
  const ctx = { now: Number(now) || Date.now(), fetchImpl, left, dry, mode, random, site: SA, budget: { sec: SEC.perTick, ir: IR.perTick, [SA_HOST]: SA.perTick },
    pageBudget: { [SA_HOST]: SA.pagePerTick }, hosts: new Map() };
  if (typeof sleep === "function") ctx.sleep = sleep;
  ctx.at = nowIso(ctx.now);
  const work = (async () => {
    for (const [name, fn] of SUBSTAGES) {             // fixed order
      if ((name === "fire" || name === "fire_late") && mode !== "summarize") continue;
      if (name === "fire_late" && !ctx.fireLate) continue;
      if (left() < 500) { r[name] = { skipped: "deadline" }; continue; }
      try { r[name] = await fn(env, ctx); if (r[name]?.changed) r.changed = true; }
      catch (e) { r[name] = { error: String(e?.name || "Error") }; warnOnce(name, e); }
    }
    try { await releaseHosts(env, ctx); } catch (e) { warnOnce("lease", e); }
    if (!dry) try { await deskCheckIn(env, ctx); } catch (e) { warnOnce("desk", e); }
    return r;
  })();
  work.catch(() => {});
  let timer;
  try {
    return await Promise.race([work, new Promise((res) => { timer = setTimeout(() => res({ ...r, timeout: true }), deadlineMs + 1000); })]);
  } finally { clearTimeout(timer); }   // no outer timer left pending after return
}

async function loadWatches(env, ctx) {
  const rows = ((await env.DB.prepare(S.WATCH_READ_SQL).all()).results || []).map(parseWatchRow);
  ctx.watches = new Map(rows.map((w) => [Number(w.id), w]));
  ctx.index = watchIndex(rows);
}

// --- detect ---------------------------------------------------------------------------------------
async function detectStage(env, ctx) {
  const db = env.DB;
  const state = Object.fromEntries(((await db.prepare(S.STATE_READ_SQL).all()).results || []).map((x) => [x.key, x.value]));
  ctx.state = state;
  ctx.fails = { [SA_HOST]: Number(state[S.SA_FAIL_STREAK]) || 0 };
  await loadWatches(env, ctx);
  const start = (key, max) => (/^\d+$/.test(String(state[key] ?? "")) ? Number(state[key]) : Number(state[max]) || 0);
  const from = { coverage: start(S.CURSOR_COV, "max_cov"), aux: start(S.CURSOR_AUX, "max_aux") };
  const [cov, aux] = await db.batch([db.prepare(S.SCAN_COV_SQL).bind(from.coverage), db.prepare(S.SCAN_AUX_SQL).bind(from.aux)]);
  const out = { scanned: 0, matched: 0, releases: 0, notices: 0, ignored: {}, changed: false };
  const writes = [];
  const to = { ...from };
  const ignore = (why) => { out.ignored[why] = (out.ignored[why] || 0) + 1; };
  for (const [pipeline, res] of [["coverage", cov], ["aux", aux]]) {
    for (const row of res?.results || []) {
      out.scanned++;
      to[pipeline] = Math.max(to[pipeline], Number(row.id));
      const w = matchWatch(ctx.index, pipeline, row.source_key);
      if (!w) continue;
      out.matched++;
      const cls = classifyItem(row);
      if (cls.ignored) { ignore(cls.ignored); continue; }
      const url = String(row.url || "");
      if (!url || url.length > 2000) { ignore("bad_url"); continue; }
      let firstSeen = row.nm_first_seen || row.ingested_at || ctx.at;
      if (cls.wider && notNews(row)) { ignore("too_old"); continue; }
      if (cls.role === "release" && copyId(env)) {
        firstSeen = releasedAt(row.published, firstSeen, ctx.now);
        if (!firstSeen) { ignore("too_old"); continue; }
      }
      const cand = (status, lastStatus, periodKey) => db.prepare(S.CANDIDATE_INSERT_SQL).bind(w.universe_id || "u1", w.id, pipeline, row.id, cls.role, cls.src,
        cls.form ?? null, String(row.title || "").slice(0, 500), url, firstSeen, row.ingested_at || ctx.at, status, ctx.at, lastStatus ?? null, periodKey ?? null, ctx.at);
      if (cls.role === "release") { out.releases++; writes.push(cand("pending", cls.last_status)); continue; }
      out.notices++;
      const d = noticeDate(noticeText(row.title), row.excerpt, row.published || row.nm_first_seen);
      if (!d) { writes.push(cand("gave_up", "no_date")); continue; }
      const p = parsePeriod(row.title) || noticePeriod(row.title, { refDate: etDate(firstSeen) });
      const key = p?.key || `N${d.date}`;
      const callAt = callAtOn(d.date, d.time);
      writes.push(db.prepare(S.NOTICE_EVENT_SQL).bind(w.universe_id || "u1", w.id, pipeline, w.subject, key, p?.label ?? null, d.date,
        d.time ? String(d.time).slice(0, 40) : null, row.id, callAt, callAt ? "notice" : null, ctx.at));
      writes.push(cand("attached", null, key));
      writes.push(db.prepare(S.EVENT_ITEM_SQL).bind(w.id, key, pipeline, row.id, "notice", "ir", ctx.at));
    }
  }
  const rowWrites = writes.length;
  for (const [key, pipeline] of [[S.CURSOR_COV, "coverage"], [S.CURSOR_AUX, "aux"]]) {
    if (state[key] == null || Number(state[key]) !== to[pipeline]) writes.push(db.prepare(S.STATE_PUT_SQL).bind(key, String(to[pipeline])));
  }
  if (writes.length && !ctx.dry) {
    const res = await db.batch(writes);
    out.changed = res.slice(0, rowWrites).some((x) => Number(x?.meta?.changes) > 0);
  }
  return out;
}

// --- release --------------------------------------------------------------------------------------
async function releaseStage(env, ctx) {
  const db = env.DB;
  const due = (await db.prepare(S.DUE_CANDIDATES_SQL).bind(ctx.at).all()).results || [];
  const out = { due: due.length, attached: 0, not_results: 0, failed: 0, waiting: 0, closed: 0, changed: false };
  if (!due.length || ctx.dry) return out;
  if (!ctx.watches) await loadWatches(env, ctx);
  for (const c of due) {
    if (ctx.left() < 500) { out.waiting++; continue; }
    // One candidate that throws (a bad stored value, a write the database refuses) spends a try and moves
    // its next_at, so it neither blocks the candidates behind it nor re-fetches every tick.
    let res;
    try { res = await processCandidate(env, ctx, c); }
    catch (e) {
      warnOnce("release candidate", e);
      try { res = await failCandidate(env, ctx, c, "error_internal"); } catch { res = { failed: true }; }
    } finally { await secDone(env, ctx); }
    if (res.attached) out.attached++;
    else if (res.status === "not_results") out.not_results++;
    else if (res.wait) out.waiting++;
    else if (res.failed) out.failed++;
    else out.closed++;
    if (!res.wait) out.changed = true;
  }
  return out;
}

const iso = (ms) => new Date(ms).toISOString();

async function setCandidate(env, ctx, c, status, lastStatus, { tries = Number(c.tries) || 0, nextAt = ctx.at } = {}) {
  await env.DB.prepare(S.CANDIDATE_SET_SQL).bind(c.id, status, tries, nextAt, String(lastStatus).slice(0, 60), ctx.at).run();
  return { status };
}
// A failed attempt: tries + 1, retried on the schedule, given up after MAX_TRIES.
async function failCandidate(env, ctx, c, status) {
  const tries = (Number(c.tries) || 0) + 1;
  const nextAt = iso(ctx.now + RETRY_MINUTES[Math.min(tries - 1, RETRY_MINUTES.length - 1)] * MIN);
  await setCandidate(env, ctx, c, tries >= MAX_TRIES ? "gave_up" : "pending", status, { tries, nextAt });
  return { failed: true, status };
}

async function processCandidate(env, ctx, c) {
  const db = env.DB;
  const w = ctx.watches.get(Number(c.watch_id));
  if (!w || !w.enabled) return setCandidate(env, ctx, c, "expired", "watch_disabled");
  const events = (await db.prepare(S.WATCH_EVENTS_SQL).bind(w.id, c.pipeline, c.story_of ?? -1).all()).results || [];
  const relDate = etDate(c.first_seen);
  // A periodic report is a release only when no release of the name was seen in the 21 days before it was filed.
  if (PERIODIC_FORMS.includes(c.form)) {
    const filed = parseFilingTitleE(c.title)?.filed || relDate;
    const lo = addDays(filed, -21);
    if (events.some((e) => e.release_at && etDate(e.release_at) >= lo && etDate(e.release_at) <= filed)) return setCandidate(env, ctx, c, "not_results", "release_seen_21d");
  }
  const got = await releaseText(env, ctx, c, w);
  if (got.wait) return { wait: got.wait };
  if (got.retry) return setCandidate(env, ctx, c, "pending", got.retry, { nextAt: iso(ctx.now + RETRY_MINUTES[0] * MIN) }).then(() => ({ failed: true }));
  // A page that is never opened is not asked for again: the event waits for another copy of the release.
  if (got.fail === HEADLINE_ONLY) return setCandidate(env, ctx, c, "gave_up", HEADLINE_ONLY);
  if (got.fail) return failCandidate(env, ctx, c, got.fail);
  const rel = got.release;
  const firstMs = Date.parse(c.first_seen);
  const near = (e) => Math.abs(Date.parse(e.release_at) - firstMs) <= 36 * HOUR;
  // A 6-K is a release only when its release exhibit opens as results.
  if (c.form === "6-K" || c.form === "6-K/A") {
    const opening = readOpening(rel.text, undefined, relDate);
    if (!opening) return setCandidate(env, ctx, c, "not_results", "not_results_6k");
    if (opening.wider && (parseFilingTitleE(c.title)?.filed ?? relDate) < addDays(relDate, -OLD_DAYS)) return setCandidate(env, ctx, c, "not_results", "too_old");
    // Interim statements follow the release of the same months, by weeks at times: a release only when none came since those months ended.
    if (opening.statement) {
      const since = opening.end && opening.end < relDate ? opening.end : addDays(relDate, -21);
      if (events.some((e) => e.release_at && !near(e) && etDate(e.release_at) >= since && etDate(e.release_at) <= relDate)) return setCandidate(env, ctx, c, "not_results", "release_seen");
    }
  }

  const p = releasePeriod({ title: c.src === "ir" ? c.title : null, text: rel.text, refDate: relDate });
  const key = p?.key || `R${relDate}`;
  // The event: (a) linked to the item's canonical copy; (b) released within 36 h; (b2) expected within 3 days
  // (nearest first; keeps its key); (c) same period (samePeriod: a first half is one with the second quarter); (d) new.
  const nearest = (list, dist) => list.sort((a, b) => dist(a) - dist(b) || Number(a.id) - Number(b.id))[0] || null;
  let ev = c.story_of != null ? events.find((e) => Number(e.story) === 1) || null : null;
  ev ||= nearest(events.filter((e) => e.release_at && near(e)), (e) => Math.abs(Date.parse(e.release_at) - firstMs));
  const dayGap = (e) => Math.abs(Date.parse(`${e.expected_date}T00:00:00Z`) - Date.parse(`${relDate}T00:00:00Z`)) / DAY;
  ev ||= nearest(events.filter((e) => e.state === "expected" && !e.release_at && /^\d{4}-\d{2}-\d{2}$/.test(String(e.expected_date || "")) && dayGap(e) <= 3), dayGap);
  ev ||= events.find((e) => e.period_key === key) || events.find((e) => samePeriod(e, p)) || null;
  const evKey = ev ? ev.period_key : key;
  const first = !ev || !ev.release_at;

  // The company check runs before the full-source rule reads it: remarks that do not name the company are kept (as
  // first-take context) but are not full-source text, so the event stays released and its first take is due.
  const texts = [{ kind: "release", ...rel }, ...got.remarks.map((t) => ({ kind: "remarks", ...t }))].map((t) => ({ ...t, entity_ok: S.entityOk(t.text, w) }));
  const full = texts.some((t) => S.fullSourceText(t, w));
  const stmts = [];
  if (!ev) stmts.push(db.prepare(S.EVENT_CREATE_SQL).bind(w.universe_id || "u1", w.id, c.pipeline, w.subject, key, ctx.at));
  if (first) {
    const call = parseCallTime(rel.text, { releaseAt: c.first_seen });
    let callAt = call.call_at, callSrc = call.call_at_source;
    // A time the owner set, or one a notice stated, is kept over an assumed one.
    if (ev?.call_at && (ev.call_at_source === "owner" || (ev.call_at_source === "notice" && callSrc === "assumed"))) { callAt = ev.call_at; callSrc = ev.call_at_source; }
    const poll = full || !w.transcript_source || !callAt ? null : env.FEED ? feedNextAt(callAt, ctx.now) : iso(Date.parse(callAt) + 30 * MIN);
    stmts.push(db.prepare(S.EVENT_RELEASE_SQL).bind(w.id, evKey, full ? "transcript_found" : "released", c.item_id, c.pipeline, c.src, c.first_seen,
      c.ingested_at, p?.label ?? null, callAt, callSrc, call.webcast_url, poll, full ? ctx.at : null, ctx.at));
  } else {
    stmts.push(db.prepare(S.EVENT_LATER_COPY_SQL).bind(w.id, evKey, full ? 1 : 0, ctx.at));
  }
  stmts.push(db.prepare(S.EVENT_ITEM_SQL).bind(w.id, evKey, c.pipeline, c.item_id, "release", c.src, ctx.at));
  for (const t of texts) {
    stmts.push(db.prepare(S.TEXT_INSERT_SQL).bind(w.universe_id || "u1", w.id, evKey, t.kind, "issuer", t.source, c.pipeline, c.item_id, t.url,
      t.title ? String(t.title).slice(0, 300) : null, t.fetched_at || ctx.at, await S.sha256Hex(t.text), t.full_chars, t.chars, t.bytes, t.truncated,
      t.entity_ok, t.text));
  }
  stmts.push(db.prepare(S.CANDIDATE_ATTACH_SQL).bind(c.id, w.id, evKey, String(got.note || "ok").slice(0, 60), ctx.at));
  await db.batch(stmts);
  return { attached: true };
}

// A fetch may start only with time for its own timeout left.
const timeFor = (ctx, timeoutMs) => ctx.left() > timeoutMs + 500;

// The same for sec.gov, where a private copy's requests stand secGap (5 s) apart.
const secTimeFor = (env, ctx) => timeFor(ctx, SEC.timeoutMs + (copyId(env) ? secGap : 0));

// Before a candidate's first sec.gov request: a contact address, SEC_PER_CANDIDATE requests of the tick's
// budget, time, and no SEC lease held by an admin refresh (checked once a tick).
async function secGate(env, ctx) {
  if (ctx.budget.sec < SEC_PER_CANDIDATE) return "sec_budget";
  if (!secTimeFor(env, ctx)) return "deadline";
  return await secBusy(env, ctx) ? "sec_lease" : null;
}
// Is another reader of sec.gov at work? In a private copy this stage takes the lease itself, for one release or link at a time
// (secDone gives it back), as the readers of filings do (excerpt.js eachFiling): its stage is long, and beside the minute's
// filings it would double the copy's requests. A lease held by one of those is waited for, SEC_WAIT_MS at most.
const SEC_WAIT_MS = 20_000, SEC_ASK_MS = 1000, SEC_TURN_MS = 1500;
const secSleep = (ctx, ms) => (ctx.sleep ? ctx.sleep(ms) : new Promise((resolve) => { setTimeout(resolve, ms); }));
async function secBusy(env, ctx) {
  if (!copyId(env)) {
    if (ctx.secLease === undefined) ctx.secLease = await secLeaseHeld(env, ctx.at);
    return ctx.secLease;
  }
  if (ctx.secUntil) return false;
  if (ctx.secLease) return true;                        // waited for once already
  // Between two releases a waiting reader gets its turn.
  if (ctx.secHad) await secSleep(ctx, Math.min(secGap, SEC_TURN_MS));
  for (const from = Date.now(); ;) {
    const at = nowIso(Date.now());
    if (await takeSecLease(env.DB, at)) { ctx.secUntil = secLeaseUntil(at); ctx.secHad = true; return false; }
    if (Date.now() - from >= SEC_WAIT_MS || !secTimeFor(env, ctx)) { ctx.secLease = true; return true; }
    await secSleep(ctx, SEC_ASK_MS);
  }
}
async function secDone(env, ctx) {
  if (!ctx.secUntil) return;
  const until = ctx.secUntil;
  ctx.secUntil = null;
  try { await releaseSecLease(env.DB, until); } catch (e) { warnOnce("sec lease", e); }
}
function secGet(env, ctx, url) {
  ctx.budget.sec--;
  return fetchCapped(url, { ua: secUserAgent(env), timeoutMs: SEC.timeoutMs, maxBytes: SEC.maxBytes, sameHostRedirects: true,
    allowHost: (h) => h === "www.sec.gov", fetchImpl: ctx.fetchImpl });
}
function indexUrlOf(url) {
  try { return filingIndexUrl(url); } catch { return null; }
}
const textOf = (doc, extra) => ({ ...capText(doc), ...extra });

// -> { release, remarks, note } | { wait } | { retry } | { fail }
async function releaseText(env, ctx, c, w) {
  const doc = await env.DB.prepare(S.DOC_TEXT_SQL).bind(c.pipeline, c.item_id).first();
  let docBody = null;
  if (doc && Number(doc.truncated) === 0) {
    if (doc.source_kind === "sec") {
      let parts = null;
      try { parts = JSON.parse(doc.parts_json); } catch { parts = null; }
      const ex = parts?.exhibit;
      if (Array.isArray(ex) && ex.length === 2) {
        const slice = String(doc.body).slice(Number(ex[0]), Number(ex[1]));
        if (slice.length >= MIN_RELEASE_CHARS) docBody = slice;
      }
    } else if (String(doc.body).length >= MIN_RELEASE_CHARS) docBody = String(doc.body);
  }
  if (docBody != null) {
    const release = textOf(docBody, { source: "doc_store", url: c.url, title: c.title, fetched_at: doc.fetched_at });
    if (doc.source_kind !== "sec") return { release, remarks: [] };
    // The filing index still gives the exhibit's own URL and the remarks exhibits (the body is not re-read).
    if (!env.CONTACT_EMAIL) return { release, remarks: [], note: "index_no_contact" };
    const gate = await secGate(env, ctx);
    if (gate) return { wait: gate };
    const idxUrl = indexUrlOf(c.url);
    const idx = idxUrl ? await secGet(env, ctx, idxUrl) : { status: "bad_url" };
    if (idx.status !== "ok") return { release, remarks: [], note: `index_${idx.status}` };
    const ex = exhibitsFromIndex(idx.html, idxUrl);
    if (ex.releaseExhibit) release.url = ex.releaseExhibit.url;
    const rm = await fetchRemarks(env, ctx, ex.remarksRows);
    return { release, remarks: rm.remarks, note: rm.note };
  }
  if (headlineOnly(c)) return { fail: HEADLINE_ONLY };
  if (c.src === "sec") {
    if (!env.CONTACT_EMAIL) return { retry: "no_contact" };
    const gate = await secGate(env, ctx);
    if (gate) return { wait: gate };
    const idxUrl = indexUrlOf(c.url);
    if (!idxUrl) return { fail: "bad_url" };
    const idx = await secGet(env, ctx, idxUrl);
    if (idx.status !== "ok") return { fail: idx.status };
    const ex = exhibitsFromIndex(idx.html, idxUrl);
    const docUrl = PERIODIC_FORMS.includes(c.form) ? primaryFromIndex(idx.html, idxUrl) : ex.releaseExhibit?.url;
    if (!docUrl) return { fail: "no_exhibit" };
    if (!secTimeFor(env, ctx)) return { wait: "deadline" };
    const page = await secGet(env, ctx, docUrl);
    if (page.status !== "ok") return { fail: page.status };
    const t = earningsHtmlText(page.html);
    if (t.chars < MIN_FETCHED_CHARS) return { fail: "empty" };
    const rm = PERIODIC_FORMS.includes(c.form) ? { remarks: [], note: null } : await fetchRemarks(env, ctx, ex.remarksRows);
    return { release: { ...t, source: "edgar", url: docUrl, title: c.title, fetched_at: ctx.at }, remarks: rm.remarks, note: rm.note };
  }
  // The company's own IR host only: no request at all for any other host.
  if (!ownHost(hostOf(c.url), w.ir_hosts)) return { fail: "ir_host_not_own" };
  if (ctx.budget.ir <= 0) return { wait: "ir_budget" };
  if (!timeFor(ctx, IR.timeoutMs)) return { wait: "deadline" };
  ctx.budget.ir--;
  const page = await fetchCapped(c.url, { ua: PAGE_UA, timeoutMs: IR.timeoutMs, maxBytes: IR.maxBytes, allowHost: (h) => ownHost(h, w.ir_hosts), closed: hostClosed, fetchImpl: ctx.fetchImpl });
  if (page.status === "refused") return { fail: ["denylisted", HEADLINE_ONLY].includes(page.reason) ? page.reason : "ir_host_not_own" };
  if (page.status !== "ok") return { fail: page.status };
  const t = earningsHtmlText(page.html);
  if (t.chars < MIN_FETCHED_CHARS) return { fail: "empty" };
  // The page's own URL after redirects, unless it is longer than a stored URL may be.
  const url = page.finalUrl && page.finalUrl.length <= 2000 ? page.finalUrl : c.url;
  return { release: { ...t, source: "ir", url, title: c.title, fetched_at: ctx.at }, remarks: [] };
}

// The EX-99.2 / EX-99.3 rows: a description that reads as remarks is fetched and kept; another description
// is skipped with no request; an empty one is fetched and kept only when its opening reads as remarks.
// A miss never fails the release (noted as remarks_<status>).
async function fetchRemarks(env, ctx, rows) {
  const remarks = [];
  let note = null;
  for (const row of rows || []) {
    const desc = String(row.description || "").trim();
    if (desc && !REMARKS_RE.test(desc)) continue;
    if (ctx.budget.sec <= 0) { note = "remarks_sec_budget"; continue; }
    if (!secTimeFor(env, ctx)) { note = "remarks_deadline"; continue; }
    const page = await secGet(env, ctx, row.url);
    if (page.status !== "ok") { note = `remarks_${page.status}`; continue; }
    const t = earningsHtmlText(page.html);
    if (!t.chars) continue;
    if (!desc && !REMARKS_RE.test(t.text.slice(0, 400))) continue;
    remarks.push({ ...t, source: "edgar", url: row.url, title: desc || row.type, fetched_at: ctx.at });
  }
  return { remarks, note };
}

// --- paste ----------------------------------------------------------------------------------------
// paste: up to PASTES_PER_TICK URLs the owner pasted, oldest first. Each is locked (earnings_state), fetched once
// and answered by one paste_result row (value below); a paste is never fetched again, whatever its answer: the
// owner may paste again. Work that waits before its one request (no time, the tick's or the hour's cap) drops the
// lock and is taken up by a later tick.
//   Host rules: the URL and every redirect hop pass pasteHopProblem (https, no address, no local name, no user
//   name, default port); redirects stay on the pasted host. A NEVER_AUTO host is fetched only for a paste the owner
//   made (via portal or app); one filed with the admin token gets "denylisted" with no request. robots.txt (agent
//   zenith-core) is read first: Stock Analysis through its 24-hour cache, pause and caps (as the poll), any other
//   host once for the paste, on that host only (404/410 = allowed; another answer = robots_unreadable); it is
//   checked for the pasted path and for every redirect hop's path. sec.gov: the contact user agent only (no
//   CONTACT_EMAIL: no_contact), the tick's SEC budget, and the SEC lease (a paste waits while an admin refresh holds it).
//   While a link to the transcript site may have to wait for days (the desk bound, or a private copy), a tick takes one such link
//   beside PASTES_PER_TICK others. In a private copy that link goes through reader-feed.js: call pages only, and no pause here.
//   Text: a Stock Analysis transcript page through its parser; any other page from its <main>, else <article>,
//   else the whole page (text only: nothing in the page is run or followed). Accepted from PASTE_MIN_CHARS
//   characters when it names the company (entityOk, the page's title included) and the event's period (FY..Q.. keys) or
//   date (R.../N... keys) in its first 6,000 characters; for a date key, an owner's link to a Stock Analysis page headed
//   "Earnings Call:" is also accepted when its date is near the release's (pastedCallOk). Stored in earnings_texts only (source owner_url; trust issuer only for
//   remarks on one of the watch's own hosts); the event moves to transcript_found.
// Values: stored | duplicate | too_short | rejected_entity | rejected_period | header_mismatch | robots_disallowed |
// robots_unreadable | host_paused | denylisted | headline_only | no_contact | not_released | redirect_other_host | refused | too_large |
// http_NNN | error_timeout | error | interrupted (a lock left by a tick that never answered).
async function pasteStage(env, ctx) {
  const db = env.DB;
  const due = (await db.prepare(env.FEED || hasDesk(env) ? S.PENDING_PASTES_APART_SQL : S.PENDING_PASTES_SQL).bind(iso(ctx.now - S.PASTE_WINDOW_MS)).all()).results || [];
  const out = { due: due.length, fetched: 0, results: {}, waiting: 0, changed: false };
  if (!due.length || ctx.dry) return out;
  if (!ctx.watches) await loadWatches(env, ctx);
  const answer = (p, value, { url = null, writes = [] } = {}) => [...writes,
    db.prepare(S.PASTE_RESULT_SQL).bind(p.event_id, p.id, ctx.at, url, p.kind ?? null, String(value).slice(0, 60)),
    db.prepare(S.PASTE_UNLOCK_SQL).bind(S.pasteLockKey(p.id)), ...(env.FEED ? [db.prepare(S.PASTE_UNLOCK_SQL).bind(S.pasteAtKey(p.id))] : [])];
  const tally = (value) => { out.results[value] = (out.results[value] || 0) + 1; };
  const stale = due.filter((p) => p.locked_at != null && !(Date.parse(p.locked_at) + S.PASTE_LOCK_STALE_MS > ctx.now));
  if (stale.length) {
    await db.batch(stale.flatMap((p) => answer(p, "interrupted")));
    stale.forEach(() => tally("interrupted"));
    ctx.wrote = true;
  }
  for (const p of due.filter((x) => x.locked_at == null)) {
    if (!timeFor(ctx, PASTE.timeoutMs)) { out.waiting++; continue; }
    // Locked just before its own work, and only while it has no answer: a tick that read it before another tick
    // answered it gets no lock and makes no request.
    const lock = await db.prepare(S.PASTE_LOCK_SQL).bind(S.pasteLockKey(p.id), ctx.at, p.id).run();
    if (Number(lock?.meta?.changes) !== 1) continue;
    let res;
    try { res = await pasteOne(env, ctx, p); }
    catch (e) { warnOnce("paste", e); res = { value: "error" }; }
    finally { await secDone(env, ctx); }
    if (res.fetched) out.fetched++;
    if (res.wait) {
      out.waiting++;
      await db.prepare(S.PASTE_UNLOCK_SQL).bind(S.pasteLockKey(p.id)).run();
      continue;
    }
    let value = res.value;
    try { await db.batch(answer(p, value, { url: res.url ?? null, writes: res.writes || [] })); }
    catch (e) {
      // The text or event write refused: the paste is still answered ("error"), so it is never fetched again.
      if (!res.writes?.length) throw e;
      warnOnce("paste store", e);
      value = "error";
      await db.batch(answer(p, value, { url: res.url ?? null }));
    }
    tally(value);
    ctx.wrote = true;
  }
  await keepStreak(env, ctx);
  out.changed = tookWrites(ctx);
  return out;
}

const PAGE_REFUSED = { cross_host_redirect: "redirect_other_host", denylisted: "denylisted", [HEADLINE_ONLY]: HEADLINE_ONLY };
const pageValue = (res) => (res.status === "refused" ? PAGE_REFUSED[res.reason] || "refused" : String(res.status || "error"));

// One paste: -> { value, url?, fetched?, writes? } | { wait }.
async function pasteOne(env, ctx, p) {
  const w = ctx.watches.get(Number(p.watch_id));
  if (!w) return { value: "error" };
  const check = pasteUrlCheck(p.url, { callPage: Boolean(env.FEED) });
  if (check.error) return { value: "refused" };
  const url = check.url;
  const host = hostOf(url);
  const owner = p.via === "portal" || p.via === "app";
  if (!owner && suffixHit(host, NEVER_AUTO)) return { value: "denylisted" };
  // A page a private copy never opens (no-open.js), here and at every redirect, by the same reading of an address as Add news.
  if (await addressClosed(env, url)) return { value: HEADLINE_ONLY };
  const closedUrl = async (at) => at !== url && await addressClosed(env, at);
  // An event with no release yet takes no paste (the route refuses one); never fetched.
  if (!p.release_at) return { value: "not_released" };
  const hopOk = (u) => !pasteHopProblem(u);
  // The page request and each of its redirect hops: the hop rules, then robots.txt for that hop's path (the same host:
  // redirects never leave it). A hop robots.txt disallows is answered robots_disallowed with no request to it.
  let robotsHop = false;
  const pageHopOk = (row) => (u) => {
    if (!hopOk(u)) return false;
    if (hostOf(u.href) !== host) return true;           // refused by fetchCapped as a hop off the host (sameHostRedirects)
    if (robotsAllowed(row, u.href)) return true;
    robotsHop = true;
    return false;
  };
  let page, reached = url;
  if (host === SA_HOST && env.FEED) {
    const got = await feedPaste(env, ctx, p, w, { closedUrl });
    if (!got.page) return got;
    ({ page, url: reached } = got);
  } else if (host === SA_HOST) {
    const SA = ctx.site;
    const gate = await hostOpen(env, ctx, SA_HOST, SA);
    if (HELD.includes(gate.refused)) return { wait: gate.refused };
    if (gate.refused) return { value: gate.refused };
    if (!robotsAllowed(gate.row, url)) return { value: "robots_disallowed" };
    const got = await hostGet(env, ctx, SA_HOST, SA, url, { allowUrl: pageHopOk(gate.row), closedUrl });
    if (got.refused) return { wait: got.refused };
    page = got.res;
  } else {
    // sec.gov: always the contact user agent (none set: answered no_contact, no request), the tick's SEC budget, and
    // no request while an admin refresh holds the SEC lease (checked once a tick, only when a sec.gov paste is due).
    const sec = host === "sec.gov" || host.endsWith(".sec.gov");
    const enough = () => (sec ? secTimeFor(env, ctx) : timeFor(ctx, PASTE.timeoutMs));
    if (sec && !env.CONTACT_EMAIL) return { value: "no_contact" };
    if (sec && ctx.budget.sec < 2) return { wait: "sec_budget" };
    if (!enough()) return { wait: "deadline" };
    if (sec) {
      if (await secBusy(env, ctx)) return { wait: "sec_lease" };
    }
    const ua = sec ? secUserAgent(env) : PAGE_UA;
    if (sec) ctx.budget.sec--;
    // robots.txt of the pasted host only: a redirect off the host is not followed (robots_unreadable).
    const robots = await fetchCapped(`https://${host}/robots.txt`, { ua, accept: "text/plain,*/*;q=0.5", timeoutMs: PASTE.timeoutMs,
      maxBytes: ROBOTS_MAX_BYTES, sameHostRedirects: true, auto: !owner, closed: hostClosed, closedUrl, allowUrl: hopOk, fetchImpl: ctx.fetchImpl });
    const readable = robots.status === "ok" ? "ok" : robots.status === "http_404" || robots.status === "http_410" ? robots.status : null;
    if (!readable) return { value: "robots_unreadable" };
    const row = { robots_status: readable, robots_text: readable === "ok" ? String(robots.html ?? "").slice(0, ROBOTS_MAX_BYTES) : "" };
    if (!robotsAllowed(row, url)) return { value: "robots_disallowed" };
    if (!enough()) return { wait: "deadline" };
    if (sec) ctx.budget.sec--;
    page = await fetchCapped(url, { ua, timeoutMs: PASTE.timeoutMs, maxBytes: PASTE.maxBytes, sameHostRedirects: true, auto: !owner,
      closed: hostClosed, closedUrl, allowUrl: pageHopOk(row), fetchImpl: ctx.fetchImpl });
  }
  if (page.status === "refused" && robotsHop) return { value: "robots_disallowed", fetched: true };
  if (page.status !== "ok") return { value: pageValue(page), fetched: true };
  const finalUrl = page.finalUrl && page.finalUrl.length <= 2000 ? page.finalUrl : reached;
  const head = pageHeader(page.html);
  let t, title, scan, tickerOk = false;
  if (host === SA_HOST) {
    const ticker = titleTickers(w);
    const pp = parseTranscriptPage(page.html, { ticker, label: head.h1, date: head.date });
    if (pp.status === "rejected") return { value: "header_mismatch", url: finalUrl, fetched: true };
    tickerOk = ticker.length > 0;
    t = capText(pp.text);
    title = SA_TEXT_TITLE;
    scan = `${head.h1}\n${head.date || ""}\n${t.text}`;
  } else {
    t = earningsHtmlText(pasteSlice(page.html));
    title = head.title ? head.title.slice(0, 300) : null;
    scan = `${head.title}\n${t.text}`;
  }
  if (t.chars < PASTE_MIN_CHARS) return { value: "too_short", url: finalUrl, fetched: true };
  if (!S.entityOk(t.text, w, { title: head.title, tickerOk })) return { value: "rejected_entity", url: finalUrl, fetched: true };
  // The owner's own link to a call of this site, for an event keyed by its filing date: the call may be some days earlier.
  const callOk = owner && host === SA_HOST && pastedCallOk({ label: head.h1, date: head.date }, p);
  if (!callOk && !pastePeriodOk(scan, p, ctx)) return { value: "rejected_period", url: finalUrl, fetched: true };
  const kind = p.kind === "remarks" ? "remarks" : "transcript";
  const sha = await S.sha256Hex(t.text);
  if (await env.DB.prepare(S.TEXT_BY_SHA_SQL).bind(p.event_id, kind, sha).first()) return { value: "duplicate", url: finalUrl, fetched: true };
  const trust = kind === "remarks" && ownHost(hostOf(finalUrl), w.ir_hosts) ? "issuer" : "third_party";
  return { value: "stored", url: finalUrl, fetched: true, writes: [
    env.DB.prepare(S.PASTE_TEXT_SQL).bind(w.universe_id || "u1", p.event_id, kind, trust, finalUrl, title, ctx.at, sha, t.full_chars, t.chars, t.bytes,
      t.truncated, t.text),
    env.DB.prepare(S.PASTE_EVENT_SQL).bind(p.event_id, ctx.at),
  ] };
}

// The event's period in a pasted text: a fiscal-period key (FY2026Q3) named there; an event keyed by date (R... for a
// release with no period words, N... for a notice) by its release's ET date, else its expected date, written there.
function pastePeriodOk(text, p, ctx) {
  const rel = p.release_at && Number.isFinite(Date.parse(p.release_at)) ? etDate(p.release_at) : null;
  const expected = /^\d{4}-\d{2}-\d{2}$/.test(String(p.expected_date || "")) ? p.expected_date : null;
  const key = String(p.period_key || "");
  if (/^FY\d{4}Q[1-4]$/.test(key)) return periodWritten(text, key, { refDate: rel || expected || etParts(ctx.now).date });
  const date = rel || expected || (/^[RN]\d{4}-\d{2}-\d{2}$/.test(key) ? key.slice(1) : null);
  return date ? dateWritten(text, date) : false;
}

// --- Stock Analysis: terms, poll, probe -----------------------------------------------------------
// Every request to stockanalysis.com goes through hostOpen (denylist, the host's lease, pause, probation after a pause,
// robots cache), robotsAllowed (the path) and hostGet (a slot: 1 a tick, and the page slot for a transcript page;
// time for the wait and the timeout; the wait, 3 s after the host's last request ended; the hourly level and no other
// request running, reserved before fetching; PAGE_UA, no hop off the host; block backoff and error-streak pauses). In
// a tick the weekly terms read comes first, then the polls, then a probe. No request: the reason is recorded and the
// work waits.
// No request for lack of time or slots, or while another tick holds the host: nothing written, still due.
const HELD = ["deadline", "tick_cap", "hour_cap", "hour_reserve", "busy"];

const tookWrites = (ctx) => { const w = Boolean(ctx.wrote); ctx.wrote = false; return w; };

// probe: the lowest priority. One watch a tick (PROBE_PER_TICK) whose source slug was never checked (or failed a day
// ago), and none in a tick where a released event was due a poll request: one index request. 200 -> ok; 404 ->
// not_found (until an admin watch_probe); robots -> disallowed; a block (403, 429) -> no verdict, so the watch is
// probed again after the pause; else error.
async function probeStage(env, ctx) {
  if (env.FEED) return { skipped: "feed" };
  const SA = ctx.site;
  if (!ctx.watches) await loadWatches(env, ctx);
  const all = [...ctx.watches.values()].filter((w) => probeDue(w, ctx.now));
  const due = [...all.filter(isCoverage), ...all.filter((w) => !isCoverage(w))].slice(0, PROBE_PER_TICK);   // coverage first, then by id
  const out = { due: due.length, requests: 0, ok: 0, not_found: 0, disallowed: 0, error: 0, waiting: 0, changed: false };
  if (!due.length || ctx.dry) return out;
  if (ctx.pollDue) { out.waiting = due.length; out.refused = "poll_due"; return out; }
  const writes = [];
  const verdict = (w, status) => {
    writes.push(env.DB.prepare(S.WATCH_STATUS_SQL).bind(w.id, status, ctx.at));
    Object.assign(w, { transcript_status: status, transcript_checked_at: ctx.at });
    out[status]++;
  };
  for (const w of due) {
    const slug = slugOf(w.transcript_source);
    if (!slug) { verdict(w, "error"); continue; }
    const url = indexUrl(slug);
    const gate = await hostOpen(env, ctx, SA_HOST, SA);
    if (gate.refused) { out.waiting++; out.refused = gate.refused; continue; }
    if (!robotsAllowed(gate.row, url)) { verdict(w, "disallowed"); continue; }
    const got = await hostGet(env, ctx, SA_HOST, SA, url, { reserve: auxHourReserve(w, ctx.now) });
    if (got.refused) { out.waiting++; out.refused = got.refused; continue; }
    out.requests++;
    const res = got.res;
    if (isBlock(res)) { out.waiting++; out.refused = res.status; continue; }
    verdict(w, probeStatus(res));
  }
  if (writes.length) await env.DB.batch(writes);
  await keepStreak(env, ctx);
  out.changed = tookWrites(ctx) || writes.length > 0;
  return out;
}

// poll: released events due a poll (DUE_EVENTS_SQL: a page whose index entry was just found first, then events within
// FAST_UNTIL_HOURS of their call, then the oldest due), one request each (the index or the candidate page), one at a
// time while the tick's slots last. An index read that finds the call's entry is followed by that page in the same
// tick when the page slot and the time allow (else the page goes first next tick). An event that gets no request for
// lack of time or slots is not written: it keeps its older poll time, so it goes before the events polled this tick
// (each open event gets its turn). A stored transcript makes the tick owe its full summary fire (fire_late).
// Coverage first: the coverage requests (in that order, each index read with the page it finds) all have their turn
// before the first aux request, so an aux poll takes only a slot (the tick's one, or the page slot) that no due coverage
// event could use this tick, and never one of the hour's requests a coverage poll due later in the hour may need
// (auxHourReserve: hour_reserve); an aux request left without a slot is not written and stays due.
async function pollStage(env, ctx) {
  if (env.FEED) {
    if (!ctx.watches) await loadWatches(env, ctx);
    return feedPoll(env, ctx);
  }
  const db = env.DB, SA = ctx.site;
  const due = (await db.prepare(S.DUE_EVENTS_SQL).bind(ctx.at, iso(ctx.now - FAST_UNTIL_HOURS * HOUR)).all()).results || [];
  const out = { due: due.length, requests: 0, entries: 0, found: 0, missing: 0, waiting: 0, statuses: {}, changed: false };
  if (!due.length || ctx.dry) return out;
  if (!ctx.watches) await loadWatches(env, ctx);
  const writes = [];
  const eventWrite = (e, { next = null, status, candidate, requested = 0, missing = 0 }) => {
    const s = String(status).slice(0, 60), k = s.split("#")[0];   // counted without a rejected page's URL tag
    writes.push(db.prepare(S.EVENT_POLL_SQL).bind(e.id, next, s, candidate === undefined ? 0 : 1, candidate ?? null, requested, ctx.at, missing));
    out.statuses[k] = (out.statuses[k] || 0) + 1;
  };
  const wait = (e, status) => { out.waiting++; eventWrite(e, { next: waitAt(ctx.now), status }); };
  const held = (reason, n = 1) => { out.waiting += n; out.refused = reason; };
  const watchStatus = (w, status) => {
    if (!w || w.transcript_status === status) return;
    writes.push(db.prepare(S.WATCH_STATUS_SQL).bind(w.id, status, ctx.at));
    Object.assign(w, { transcript_status: status, transcript_checked_at: ctx.at });
  };
  let reqs = [];
  for (const e of due) {
    const w = ctx.watches.get(Number(e.watch_id));
    const plan = planPoll(e, w, ctx.now);
    if (plan.kind === "skip") eventWrite(e, { status: plan.status });
    else if (plan.kind === "missing") { out.missing++; eventWrite(e, { status: "missing", missing: 1 }); }
    else reqs.push({ e, w, plan });
  }
  reqs = [...reqs.filter((r) => isCoverage(r.w)), ...reqs.filter((r) => !isCoverage(r.w))];   // stable: each keeps the read's order
  ctx.pollDue = reqs.length;   // the probe stands aside this tick
  if (reqs.length) {
    const gate = await hostOpen(env, ctx, SA_HOST, SA);
    if (HELD.includes(gate.refused)) { held(gate.refused, reqs.length); reqs = []; }   // e.g. no time for robots.txt: no write
    else if (gate.refused) { for (const r of reqs) wait(r.e, gate.refused); reqs = []; }
    else {
      reqs = reqs.filter((r) => {
        if (robotsAllowed(gate.row, r.plan.url)) return true;
        wait(r.e, "robots_disallowed");
        watchStatus(r.w, "disallowed");
        return false;
      });
    }
  }
  for (let i = 0; i < reqs.length; i++) {
    const r = reqs[i];
    const row = ctx.hosts.get(SA_HOST);
    if (row?.paused_until && row.paused_until > ctx.at) { if (!r.follow) wait(r.e, "host_paused"); continue; }
    // A transcript page whose index entry was found (this tick or before) may take the host's page slot.
    const page = r.plan.kind === "page" && (r.follow || r.e.poll_last_status === "entry_found");
    const got = await hostGet(env, ctx, SA_HOST, SA, r.plan.url, { page, reserve: auxHourReserve(r.w, ctx.now) });
    if (got.refused) { if (!r.follow) held(got.refused); continue; }   // a page left for next tick: its index write says so
    const res = got.res;
    out.requests++;
    const a = r.plan.kind === "index" ? afterIndex(r.e, r.w, res, ctx.now) : afterPage(r.e, r.w, res, ctx.now);
    if (a.watch_status) watchStatus(r.w, a.watch_status);
    if (a.transcript) {
      const t = a.transcript;
      writes.push(db.prepare(S.TRANSCRIPT_INSERT_SQL).bind(r.w.universe_id || "u1", r.e.id, t.url, t.title, ctx.at, await S.sha256Hex(t.text), t.full_chars,
        t.chars, t.bytes, t.truncated, t.text));
      writes.push(db.prepare(S.EVENT_FOUND_SQL).bind(r.e.id, ctx.at));
      out.found++;
      out.statuses.found = (out.statuses.found || 0) + 1;
      owesFire(ctx);
      continue;
    }
    if (a.candidate) {
      out.entries++;
      // The page goes next only where robots.txt allows it (else next tick's poll answers robots_disallowed).
      if (robotsAllowed(ctx.hosts.get(SA_HOST), a.candidate)) {
        reqs.splice(i + 1, 0, { e: { ...r.e, transcript_candidate_url: a.candidate, poll_last_status: a.status }, w: r.w,
          plan: { kind: "page", url: a.candidate }, follow: true });
      }
    }
    const candidate = r.plan.kind === "index" ? a.candidate : a.clear ? null : undefined;
    eventWrite(r.e, { next: a.next, status: a.status, candidate, requested: 1, missing: a.next == null ? 1 : 0 });
  }
  if (writes.length) await db.batch(writes);
  await keepStreak(env, ctx);
  out.changed = tookWrites(ctx) || writes.length > 0;
  return out;
}

// terms: weekly, while some watch uses Stock Analysis: hash the terms page text; the first hash is kept, a
// changed one pauses the host until an admin resumes it (host_resume). A failure tries again in an hour. The text is kept too,
// with the one before it when it changed (termsPieces), so whoever reads the page can see what is new.
async function termsStage(env, ctx) {
  if (env.FEED) return { skipped: "feed" };
  const SA = ctx.site;
  if (!ctx.state) return { skipped: "no_state" };
  if (!ctx.watches) await loadWatches(env, ctx);
  const nextAt = Date.parse(ctx.state[S.TERMS_NEXT_AT] ?? "");
  const used = [...ctx.watches.values()].some((w) => w.enabled && w.transcript_source);
  const out = { due: used && !(nextAt > ctx.now), changed: false };
  if (!out.due || ctx.dry) return out;
  const putNext = (ms) => env.DB.prepare(S.STATE_PUT_SQL).bind(S.TERMS_NEXT_AT, iso(ctx.now + ms));
  const done = async (status, { retry = true } = {}) => {
    out.status = status;
    if (retry) { await putNext(S.TERMS_RETRY_MS).run(); ctx.state[S.TERMS_NEXT_AT] = iso(ctx.now + S.TERMS_RETRY_MS); ctx.wrote = true; }
    await keepStreak(env, ctx);
    out.changed = tookWrites(ctx);
    return out;
  };
  // No request for lack of time, a slot this tick, or the lease: the next tick tries again; anything else in an hour.
  const soon = (reason) => reason === "deadline" || reason === "tick_cap" || reason === "busy";
  const gate = await hostOpen(env, ctx, SA_HOST, SA);
  if (gate.refused) return done(gate.refused, { retry: !soon(gate.refused) });
  if (!robotsAllowed(gate.row, SA_TERMS_URL)) return done("robots_disallowed");
  const got = await hostGet(env, ctx, SA_HOST, SA, SA_TERMS_URL);
  if (got.refused) return done(got.refused, { retry: !soon(got.refused) });
  const res = got.res;
  if (res.status !== "ok") return done(res.status);
  const text = earningsHtmlText(mainSlice(res.html)).text.replace(/\s+/g, " ").trim();
  if (!text) return done("empty");
  const sha = await S.sha256Hex(text);
  const old = gate.row.terms_sha ?? null;
  const changed = old != null && old !== sha ? 1 : 0;
  await env.DB.batch([env.DB.prepare(S.TERMS_PUT_SQL).bind(SA_HOST, sha, ctx.at, changed), putNext(S.TERMS_EVERY_MS),
    ...(old !== sha ? S.TERMS_OLD_SQL.map((sql) => env.DB.prepare(sql)) : []), env.DB.prepare(S.TERMS_TEXT_SQL).bind(JSON.stringify(S.termsPieces(text)))]);
  ctx.state[S.TERMS_NEXT_AT] = iso(ctx.now + S.TERMS_EVERY_MS);
  Object.assign(gate.row, { terms_sha: sha, terms_at: ctx.at }, changed ? { terms_changed_at: ctx.at, paused_until: S.TERMS_PAUSE_UNTIL, pause_reason: "terms_changed" } : {});
  ctx.wrote = true;
  return done(old == null ? "first" : changed ? "terms_changed" : "same", { retry: false });
}

// --- house ----------------------------------------------------------------------------------------
async function houseStage(env, ctx) {
  if (ctx.dry) return { dry: true };
  const db = env.DB;
  const today = etParts(ctx.now).date;
  const ago48 = iso(ctx.now - 48 * HOUR);
  const [closed, reopened, missing, expired] = await db.batch([
    db.prepare(S.HOUSE_CLOSE_SQL).bind(addDays(today, -14), ctx.at),
    db.prepare(S.HOUSE_UNFOUND_SQL).bind(ctx.at),
    env.FEED ? db.prepare(S.HOUSE_MISSING_FEED_SQL).bind(ago48, ctx.at, iso(ctx.now - FEED_DAYS * DAY)) : db.prepare(S.HOUSE_MISSING_SQL).bind(ago48, ctx.at),
    db.prepare(S.HOUSE_EXPIRE_SQL).bind(ago48, ctx.at),
    ...[deskOwn(env, ctx)].filter(Boolean),
  ]);
  const n = (x) => Number(x?.meta?.changes) || 0;
  const out = { closed: n(closed), missing: n(missing), expired: n(expired), reopened: n(reopened) };
  out.changed = out.closed + out.missing + out.expired + out.reopened > 0;
  return out;
}
