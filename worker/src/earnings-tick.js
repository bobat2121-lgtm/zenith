// Earnings summaries: the cron stage (switch EARNINGS; index.js scheduled(), last in the tick).
//   off (unset, empty or anything else): returns { ran: false } before any statement or fetch.
//   detect | summarize: sub-stages in a fixed order, each in its own try/catch:
//     detect  - scan new items and aux items (one batch, from cursors in earnings_state), keep the rows of
//               watched names that are releases or date notices as candidates; a notice makes its expected event;
//     release - up to 3 due release candidates a tick: the release text (an untruncated doc-store copy, else
//               EDGAR, else the company's own IR host only), the 6-K and periodic-report checks, the fiscal
//               period, the event (SEC and IR copies of one release share it), the call time, the texts;
//     house   - expected events with no release in 14 days close; released events with no transcript 48 h
//               after the call are marked missing; candidates pending for 48 h expire.
// Silent, bounded and fail-open: a cooperative deadline (EARNINGS_MS) and an outer race 1 s later; the
// caller logs one line only when something changed. Writes only earnings_* tables; never reads or writes
// news-monitor-db; never sends anything anywhere.
import { earningsMode } from "./earnings-mode.js";
import { noticeDate } from "./calendar.js";
import { etParts, addDays } from "./et.js";
import { nowIso } from "./lib.js";
import { secLeaseHeld, secUserAgent, filingIndexUrl, primaryFromIndex, PAGE_UA } from "./excerpt.js";
import { classifyItem, parsePeriod, parseCallTime, callAtOn, watchIndex, matchWatch, parseWatchRow, parseFilingTitleE, PERIODIC_FORMS,
  opensAsResults } from "./earnings-detect.js";
import { HOSTS, fetchCapped, ownHost, hostOf, exhibitsFromIndex, earningsHtmlText, capText, REMARKS_RE } from "./earnings-net.js";
import * as S from "./earnings-store.js";

export const EARNINGS_MS = 12_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const MAX_TRIES = 8;
export const RETRY_MINUTES = [5, 5, 10, 20, 40, 60];
export const MIN_RELEASE_CHARS = 2000;   // a doc-store copy is used only from this length
export const MIN_FETCHED_CHARS = 200;    // a fetched release shorter than this is a failed read
export const SEC_PER_CANDIDATE = 4;      // index, release exhibit, at most 2 remarks exhibits
const SEC = HOSTS["www.sec.gov"];
const IR = HOSTS.ir;
const etDate = (iso) => etParts(Date.parse(iso)).date;

const SUBSTAGES = [["detect", detectStage], ["release", releaseStage], ["house", houseStage]];

function warnOnce(name, e) {
  console.warn(`earnings ${name} unavailable`, String(e?.name || "Error"));
}

// -> { ran: false } | { ran: true, mode, changed, detect, release, probe, poll, paste, terms, fire, house, timeout? }
// dry: reads only (no write, no fetch), for the admin tick action.
export async function earningsTick(env, { now = Date.now(), fetchImpl = fetch, deadlineMs = EARNINGS_MS, dry = false } = {}) {
  const mode = earningsMode(env);
  if (mode === "off" || !env?.DB) return { ran: false };
  const t0 = Date.now(), left = () => deadlineMs - (Date.now() - t0);
  const r = { ran: true, mode, changed: false, detect: null, release: null, probe: null, poll: null, paste: null, terms: null, fire: null, house: null };
  if (dry) r.dry = true;
  const ctx = { now: Number(now) || Date.now(), fetchImpl, left, dry, budget: { sec: SEC.perTick, ir: IR.perTick } };
  ctx.at = nowIso(ctx.now);
  const work = (async () => {
    for (const [name, fn] of SUBSTAGES) {             // fixed order
      if (name === "fire" && mode !== "summarize") continue;
      if (left() < 500) { r[name] = { skipped: "deadline" }; continue; }
      try { r[name] = await fn(env, ctx); if (r[name]?.changed) r.changed = true; }
      catch (e) { r[name] = { error: String(e?.name || "Error") }; warnOnce(name, e); }
    }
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
      const firstSeen = row.nm_first_seen || row.ingested_at || ctx.at;
      const cand = (status, lastStatus, periodKey) => db.prepare(S.CANDIDATE_INSERT_SQL).bind(w.universe_id || "u1", w.id, pipeline, row.id, cls.role, cls.src,
        cls.form ?? null, String(row.title || "").slice(0, 500), url, firstSeen, row.ingested_at || ctx.at, status, ctx.at, lastStatus ?? null, periodKey ?? null, ctx.at);
      if (cls.role === "release") { out.releases++; writes.push(cand("pending", cls.last_status)); continue; }
      out.notices++;
      const d = noticeDate(row.title, row.excerpt, row.published || row.nm_first_seen);
      if (!d) { writes.push(cand("gave_up", "no_date")); continue; }
      const p = parsePeriod(row.title);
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
    }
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
  if (got.fail) return failCandidate(env, ctx, c, got.fail);
  const rel = got.release;
  // A 6-K is a release only when its release exhibit opens as results.
  if ((c.form === "6-K" || c.form === "6-K/A") && !opensAsResults(rel.text)) return setCandidate(env, ctx, c, "not_results", "not_results_6k");

  const p = (c.src === "ir" ? parsePeriod(c.title) : null) || parsePeriod(rel.text, { refDate: relDate });
  const key = p?.key || `R${relDate}`;
  // The event: (a) linked to the item's canonical copy; (b) released within 36 h; (b2) expected within 3 days
  // (nearest first; keeps its key); (c) same period key; (d) new.
  const firstMs = Date.parse(c.first_seen);
  const nearest = (list, dist) => list.sort((a, b) => dist(a) - dist(b) || Number(a.id) - Number(b.id))[0] || null;
  let ev = c.story_of != null ? events.find((e) => Number(e.story) === 1) || null : null;
  ev ||= nearest(events.filter((e) => e.release_at && Math.abs(Date.parse(e.release_at) - firstMs) <= 36 * HOUR), (e) => Math.abs(Date.parse(e.release_at) - firstMs));
  const dayGap = (e) => Math.abs(Date.parse(`${e.expected_date}T00:00:00Z`) - Date.parse(`${relDate}T00:00:00Z`)) / DAY;
  ev ||= nearest(events.filter((e) => e.state === "expected" && !e.release_at && /^\d{4}-\d{2}-\d{2}$/.test(String(e.expected_date || "")) && dayGap(e) <= 3), dayGap);
  ev ||= events.find((e) => e.period_key === key) || null;
  const evKey = ev ? ev.period_key : key;
  const first = !ev || !ev.release_at;

  const texts = [{ kind: "release", ...rel }, ...got.remarks.map((t) => ({ kind: "remarks", ...t }))];
  const full = texts.some((t) => S.fullSourceText(t, w));
  const stmts = [];
  if (!ev) stmts.push(db.prepare(S.EVENT_CREATE_SQL).bind(w.universe_id || "u1", w.id, c.pipeline, w.subject, key, ctx.at));
  if (first) {
    const call = parseCallTime(rel.text, { releaseAt: c.first_seen });
    let callAt = call.call_at, callSrc = call.call_at_source;
    // A time the owner set, or one a notice stated, is kept over an assumed one.
    if (ev?.call_at && (ev.call_at_source === "owner" || (ev.call_at_source === "notice" && callSrc === "assumed"))) { callAt = ev.call_at; callSrc = ev.call_at_source; }
    const poll = full || !w.transcript_source || !callAt ? null : iso(Date.parse(callAt) + 30 * MIN);
    stmts.push(db.prepare(S.EVENT_RELEASE_SQL).bind(w.id, evKey, full ? "transcript_found" : "released", c.item_id, c.pipeline, c.src, c.first_seen,
      c.ingested_at, p?.label ?? null, callAt, callSrc, call.webcast_url, poll, full ? ctx.at : null, ctx.at));
  } else {
    stmts.push(db.prepare(S.EVENT_LATER_COPY_SQL).bind(w.id, evKey, full ? 1 : 0, ctx.at));
  }
  stmts.push(db.prepare(S.EVENT_ITEM_SQL).bind(w.id, evKey, c.pipeline, c.item_id, "release", c.src, ctx.at));
  for (const t of texts) {
    stmts.push(db.prepare(S.TEXT_INSERT_SQL).bind(w.universe_id || "u1", w.id, evKey, t.kind, "issuer", t.source, c.pipeline, c.item_id, t.url,
      t.title ? String(t.title).slice(0, 300) : null, t.fetched_at || ctx.at, await S.sha256Hex(t.text), t.full_chars, t.chars, t.bytes, t.truncated,
      S.entityOk(t.text, w), t.text));
  }
  stmts.push(db.prepare(S.CANDIDATE_ATTACH_SQL).bind(c.id, w.id, evKey, String(got.note || "ok").slice(0, 60), ctx.at));
  await db.batch(stmts);
  return { attached: true };
}

// A fetch may start only with time for its own timeout left.
const timeFor = (ctx, timeoutMs) => ctx.left() > timeoutMs + 500;

// Before a candidate's first sec.gov request: a contact address, SEC_PER_CANDIDATE requests of the tick's
// budget, time, and no SEC lease held by an admin refresh (checked once a tick).
async function secGate(env, ctx) {
  if (ctx.budget.sec < SEC_PER_CANDIDATE) return "sec_budget";
  if (!timeFor(ctx, SEC.timeoutMs)) return "deadline";
  if (ctx.secLease === undefined) ctx.secLease = await secLeaseHeld(env, ctx.at);
  return ctx.secLease ? "sec_lease" : null;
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
    if (!timeFor(ctx, SEC.timeoutMs)) return { wait: "deadline" };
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
  const page = await fetchCapped(c.url, { ua: PAGE_UA, timeoutMs: IR.timeoutMs, maxBytes: IR.maxBytes, allowHost: (h) => ownHost(h, w.ir_hosts), fetchImpl: ctx.fetchImpl });
  if (page.status === "refused") return { fail: page.reason === "denylisted" ? "denylisted" : "ir_host_not_own" };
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
    if (!timeFor(ctx, SEC.timeoutMs)) { note = "remarks_deadline"; continue; }
    const page = await secGet(env, ctx, row.url);
    if (page.status !== "ok") { note = `remarks_${page.status}`; continue; }
    const t = earningsHtmlText(page.html);
    if (!t.chars) continue;
    if (!desc && !REMARKS_RE.test(t.text.slice(0, 400))) continue;
    remarks.push({ ...t, source: "edgar", url: row.url, title: desc || row.type, fetched_at: ctx.at });
  }
  return { remarks, note };
}

// --- house ----------------------------------------------------------------------------------------
async function houseStage(env, ctx) {
  if (ctx.dry) return { dry: true };
  const db = env.DB;
  const today = etParts(ctx.now).date;
  const ago48 = iso(ctx.now - 48 * HOUR);
  const [closed, missing, expired] = await db.batch([
    db.prepare(S.HOUSE_CLOSE_SQL).bind(addDays(today, -14), ctx.at),
    db.prepare(S.HOUSE_MISSING_SQL).bind(ago48, ctx.at),
    db.prepare(S.HOUSE_EXPIRE_SQL).bind(ago48, ctx.at),
  ]);
  const n = (x) => Number(x?.meta?.changes) || 0;
  const out = { closed: n(closed), missing: n(missing), expired: n(expired) };
  out.changed = out.closed + out.missing + out.expired > 0;
  return out;
}
