// Earnings summaries: what the earnings stage may fetch, and how (switch EARNINGS; earnings-tick.js).
//   Host policy: NEVER_AUTO hosts are never fetched automatically; a company IR fetch goes only to a host
//   in the watch's own-host list (earnings_watch.ir_hosts_json), on the first request and on every
//   redirect hop (ownHost, allowHost); THIRD_PARTY_HOSTS (wires, aggregators, platforms) are never a
//   company's own host. A watch's source keys decide detection only and never make a host fetchable.
//   fetchCapped: https only, manual redirects (at most 3 hops), a stream read capped at maxBytes, its own
//   charset sniffing, its own timeout (the request is abandoned even when the fetch ignores the abort).
//   exhibitsFromIndex: the exhibits of an EDGAR filing index; earningsHtmlText: text of large documents.
// No owner details anywhere: PAGE_UA for pages, secUserAgent(env) for sec.gov (excerpt.js).
//   Robots cache, host caps, pacing and backoff (hostOpen, takeSlots, hostGet): see "Host caps" below.
// The parts that need nothing of this Worker's own (no list, no table) are small files that another Worker can bundle:
// web-address.js, fetch-capped.js, robots.js, block-steps.js, cap-text.js. They are exported from here too.
import { sameFiling, htmlToText } from "./excerpt.js";
import { NEVER_AUTO, hostOf, pasteUrlCheck, suffixHit } from "./web-address.js";
import { PAGE_UA, fetchCapped } from "./fetch-capped.js";
import { ROBOTS_MAX_BYTES, ROBOTS_READABLE, ROBOTS_TTL_MS, robotsAllowed } from "./robots.js";
import { backoffNow, blockPause, blockStep, isBlock, parseBackoff } from "./block-steps.js";
import { capText } from "./cap-text.js";
import { BUILD_COPY_ID } from "./copy-id.generated.js";
import { tenantHost } from "./release-sites.js";
import { hostClosed } from "./no-open.js";
import { SA_HOST, SA_POLICY } from "./transcript-pages.js";
import { STATE_GET_SQL, STATE_PUT_SQL, SA_FAIL_STREAK } from "./earnings-store.js";
import { deskDone, deskKeep, deskSlot, hasDesk } from "./reader-desk.js";
export { NEVER_AUTO, suffixHit, hostOf, PASTE_URL_MAX, pasteHopProblem, pasteUrlCheck } from "./web-address.js";
export { charsetOfE, fetchCapped, retryAfterMs } from "./fetch-capped.js";
export { ROBOTS_AGENT, ROBOTS_MAX_BYTES, ROBOTS_TTL_MS, robotsAllowed } from "./robots.js";
export { BLOCK_STEPS_MS, LEVEL_RAISE_PER_DAY, RETRY_AFTER_MAX_MS, RETRY_AFTER_MIN_MS, STEP_KEEP_MS, backoffNow, blockPause, blockStep, isBlock,
  parseBackoff } from "./block-steps.js";
export { TEXT_MAX_BYTES, TEXT_MAX_CHARS, capText } from "./cap-text.js";

export const HOSTS = {
  "stockanalysis.com": SA_POLICY,
  "www.sec.gov":       { robots: false, perTick: 8, sec: true, timeoutMs: 8000, maxBytes: 4_000_000 },
  // company IR hosts: only a host in the watch's own-host list (earnings_watch.ir_hosts_json), checked by ownHost() before the
  // request and on every redirect hop (allowHost); never a THIRD_PARTY_HOSTS / NEVER_AUTO host, never the host of a feed key alone
  ir:                  { robots: false, perTick: 3, timeoutMs: 8000, maxBytes: 3_000_000, ownHostsOnly: true },
  // owner paste: any https host, once
  paste:               { robots: true, perTick: 2, timeoutMs: 8000, maxBytes: 3_000_000 },
};
// Hosts that carry other parties' copies or many issuers' pages: never a watch's own host (suffix match on hostname).
export const THIRD_PARTY_HOSTS = ["nasdaq.com", "medium.com", "substack.com", "mziq.com", "b2i.us", "q4cdn.com", "q4web.com",
  "gcs-web.com", "contentstack.io", "globenewswire.com", "businesswire.com", "prnewswire.com", "accessnewswire.com",
  "accesswire.com", "newsfilecorp.com", "einpresswire.com", "newswire.ca", "stocktitan.net", "yahoo.com", "marketwatch.com",
  "benzinga.com", "tipranks.com", "marketscreener.com", "x.com", "twitter.com", "linkedin.com", "youtube.com"];
// Of a private copy the company's own subdomain of an investor-page platform (acme.gcs-web.com, release-sites.js) is its own host;
// the main Zenith takes none, as before.
const thirdParty = (h, tenants) => suffixHit(h, THIRD_PARTY_HOSTS) && !(tenants && tenantHost(h));
// A listed own host: valid shape, not denylisted, not third-party, not a host with its own policy (stockanalysis.com, sec.gov).
// tenants: for scripts/copy/earnings-watch.mjs, which asks on behalf of a copy.
export function irHostValid(h, { tenants = BUILD_COPY_ID !== null } = {}) {
  return typeof h === "string" && /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(h)
    && !/^\d+(?:\.\d+)*$/.test(h) && !/(?:^|\.)(?:localhost|local|internal)$/.test(h)
    && !suffixHit(h, NEVER_AUTO) && !thirdParty(h, tenants) && !suffixHit(h, ["stockanalysis.com", "sec.gov"]);
}
// True only when `host` (lowercased, trailing dot dropped) equals or is a subdomain of an entry of irHosts and is itself allowed.
export function ownHost(host, irHosts) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  return Array.isArray(irHosts) && irHosts.some((d) => irHostValid(d) && (h === d || h.endsWith("." + d)))
    && !suffixHit(h, NEVER_AUTO) && !thirdParty(h, BUILD_COPY_ID !== null);
}

// --- EDGAR exhibits -------------------------------------------------------------------------------
export const REMARKS_RE = /prepared\s+remarks|shareholder\s+letter|letter\s+to\s+(?:share|stock)holders|stockholder\s+letter|(?:earnings|conference)\s+call\s+script/i;
const EX_TYPE = /^EX-\d{2,3}(?:\.\d{1,2})?$/i;

// Rows of an EDGAR filing index table (same row split as excerpt.js exhibitFromIndex): { type, description, url }
// for each exhibit row whose link stays in the filing. releaseExhibit: EX-99.1, else the first EX-99.x;
// remarksRows: the EX-99.2 then the EX-99.3 row (at most 2).
export function exhibitsFromIndex(html, indexUrl) {
  const rows = [];
  for (const row of String(html || "").split(/<tr\b/i).slice(1, 400)) {
    const cells = [...row.split(/<\/tr>/i)[0].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]);
    const texts = cells.map((c) => htmlToText(c));
    const ti = texts.findIndex((t) => EX_TYPE.test(t.trim()));
    if (ti === -1) continue;
    let url = null;
    for (const m of cells.join(" ").matchAll(/href\s*=\s*["']([^"']+)["']/gi)) { url = sameFiling(m[1], indexUrl); if (url) break; }
    if (!url) continue;
    // EDGAR's layout: Seq | Description | Document | Type | Size.
    const description = cells.length >= 4 && ti !== 1 ? texts[1].replace(/\s+/g, " ").trim() : "";
    rows.push({ type: texts[ti].trim().toUpperCase(), description, url });
  }
  const is = (t, n) => new RegExp(`^EX-99\\.0?${n}$`).test(t);
  const releaseExhibit = rows.find((r) => is(r.type, 1)) || rows.find((r) => /^EX-99(?:\.\d{1,2})?$/.test(r.type)) || null;
  const remarksRows = [rows.find((r) => is(r.type, 2)), rows.find((r) => is(r.type, 3))].filter((r) => r && r !== releaseExhibit).slice(0, 2);
  return { rows, releaseExhibit, remarksRows };
}

// --- Large-document text --------------------------------------------------------------------------
export const PART_CHARS = 280_000;
const DROP_TAGS = ["script", "style", "noscript", "svg", "template"];
const CUTS = ["</p>", "</tr>", "</div>", "</table>", "</li>", "<br>", "<br/>", "<br />"];

// Upper-case ASCII letters lowered and nothing else, so every index matches the input's (a case-insensitive regex
// without the u flag never matches a non-ASCII character to an ASCII one).
export const asciiLower = (s) => String(s).replace(/[A-Z]+/g, (m) => m.toLowerCase());
const WORD = /[a-z0-9_]/;

// Each closed <script|style|noscript|svg|template ...>...</tag> block (closing tag "</tag" + optional white space + ">")
// replaced by one space; an unclosed one is kept. The same result as the global, case-insensitive regex
// /<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, in linear time: indexOf scans whose found
// positions are reused while the scan has not passed them (that regex is quadratic on a page of unclosed tags).
export function dropClosedBlocks(html) {
  const s = String(html ?? "");
  const lower = asciiLower(s);
  const close = Object.fromEntries(DROP_TAGS.map((t) => [t, { re: new RegExp(`</${t}\\s*>`, "g"), at: -1, end: -1, none: false }]));
  let out = "", pos = 0, from = 0, gt = -1;
  for (;;) {
    const i = lower.indexOf("<", from);
    if (i === -1) break;
    from = i + 1;
    const tag = DROP_TAGS.find((t) => lower.startsWith(t, i + 1) && !WORD.test(lower.charAt(i + 1 + t.length)));
    if (!tag) continue;
    const c = close[tag];
    if (c.none) continue;
    const openEnd = i + 1 + tag.length;
    if (gt < openEnd) gt = lower.indexOf(">", openEnd);
    if (gt === -1) break;                               // no ">" left: no block can close
    if (c.at <= gt) {
      c.re.lastIndex = gt + 1;
      const m = c.re.exec(lower);
      if (!m) { c.none = true; continue; }               // no closing tag left for this name
      c.at = m.index;
      c.end = m.index + m[0].length;
    }
    out += s.slice(pos, i) + " ";
    pos = from = c.end;
  }
  return out + s.slice(pos);
}

// Splits html into parts of at most PART_CHARS, each cut just after the last block end before the limit.
export function htmlParts(html, limit = PART_CHARS) {
  const parts = [];
  let s = String(html || "");
  while (s.length > limit) {
    const lower = s.slice(0, limit).toLowerCase();
    let cut = -1;
    for (const c of CUTS) { const i = lower.lastIndexOf(c); if (i !== -1) cut = Math.max(cut, i + c.length); }
    if (cut <= 0) cut = limit;
    parts.push(s.slice(0, cut));
    s = s.slice(cut);
  }
  parts.push(s);
  return parts;
}

// -> { text, chars, bytes, full_chars, truncated }: chars are code points; capped at TEXT_MAX_CHARS code
// points and TEXT_MAX_BYTES UTF-8 bytes (truncated 1 when cut; full_chars before the cap).
export function earningsHtmlText(html) {
  const clean = dropClosedBlocks(html || "");
  const full = htmlParts(clean).map((p) => htmlToText(p)).filter(Boolean).join("\n");
  return capText(full);
}

// --- Host caps, pacing, pauses and the robots cache -----------------------------------------------
// For hosts with an hourly cap (stockanalysis.com): every automatic fetch first checks NEVER_AUTO, then the
// host's lease (one tick at a time), then its pause (earnings_hosts.paused_until), then robots.txt (cached 24 h; a
// read counts toward the caps and the spacing like any other request), then the per-tick cap (in memory,
// ctx.budget) and the hourly cap and the gap (one conditional UPDATE before each fetch).
// One tick at a time: the first hostOpen of a tick takes the host's lease (earnings_state "lease:<host>", a
// conditional upsert that only replaces a lease older than policy.leaseMs, the whole stage being 13 s at most);
// a tick that does not get it makes no request to the host and writes nothing for it (its work stays due). The
// tick gives the lease back when it ends (releaseHosts).
// Pacing (wall clock: Date.now(), or the tick's scheduled time when that is later): requests to the host go one at a
// time; each starts policy.spacingMs after the end of the one before it, this tick's or an earlier tick's
// (earnings_hosts.last_fetch_at), waiting for it first (ctx.sleep), and only with time left for that wait and its
// own timeout. While a request runs, last_fetch_at holds its latest end (start + timeout) and the reservation
// requires that no other request to the host is running, so two isolates never have requests out at once.
// Hourly cap: the host's level, policy.perHour requests a UTC hour, lower after a block (below).
// Blocks: a 403 or 429 (or a 503 with Retry-After) pauses the host for the answer's Retry-After (1 minute to 24 h)
// when it gives one, else for the next backoff step (BLOCK_STEPS_MS: 30 min, 1 h, 2 h, 4 h, 8 h, then 24 h). Each
// block also halves the level (not under policy.minPerHour). Step and level live in earnings_state
// "backoff:<host>" ({ step, level, at }): the step lasts STEP_KEEP_MS after the last block, whatever happens in
// between (an answer, an error pause, an unreadable robots.txt), and the level climbs back LEVEL_RAISE_PER_DAY a
// day to policy.perHour. A pause is measured from the wall clock when it is later than the tick's scheduled time.
// pause_reason names the last pause ("http_429 step 2"); FAIL_STREAK 5xx/timeouts in a row pause it FAIL_PAUSE_MS
// ("errors"); an unreadable robots.txt pauses it at least ROBOTS_PAUSE_MS. After any pause the host is on
// probation: one request a tick until an answer that is neither a block nor an error, which clears pause_reason.
export const ROBOTS_PAUSE_MS = 3_600_000;
export const FAIL_PAUSE_MS = 3_600_000;
export const FAIL_STREAK = 3;

export const HOST_ENSURE_SQL = "INSERT INTO earnings_hosts (host) VALUES (?1) ON CONFLICT (host) DO NOTHING";
export const HOST_READ_SQL = `SELECT host, robots_status, robots_text, robots_at, terms_sha, terms_at, terms_changed_at, paused_until, pause_reason,
  hour_key, hour_count, last_fetch_at FROM earnings_hosts WHERE host = ?1`;
export const leaseKey = (host) => `lease:${host}`;
export const backoffKey = (host) => `backoff:${host}`;
// Taken only when free or older than the lease time. ?1 key ?2 value ("<iso> <token>") ?3 stale before (iso)
export const HOST_LEASE_SQL = `INSERT INTO earnings_state (key, value) VALUES (?1, ?2)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE earnings_state.value < ?3`;
// ?1 key ?2 the holder's value
export const HOST_UNLEASE_SQL = "DELETE FROM earnings_state WHERE key = ?1 AND value = ?2";
// One request: the hour's count (within the host's level), and no other request to the host running, in one
// conditional UPDATE. ?1 UTC hour key (YYYY-MM-DDTHH) ?2 slots (1) ?3 host ?4 level ?5 the request's latest end ?6 now
export const HOUR_RESERVE_SQL = `UPDATE earnings_hosts SET hour_count = CASE WHEN hour_key = ?1 THEN hour_count + ?2 ELSE ?2 END, hour_key = ?1, last_fetch_at = ?5
   WHERE host = ?3 AND (hour_key IS NOT ?1 OR hour_count + ?2 <= ?4) AND (last_fetch_at IS NULL OR last_fetch_at <= ?6)`;
export const HOUR_READ_SQL = "SELECT hour_key, hour_count, last_fetch_at FROM earnings_hosts WHERE host = ?1";
// The request's end. ?1 host ?2 end ?3 the latest end the reservation wrote
export const HOST_FETCHED_SQL = "UPDATE earnings_hosts SET last_fetch_at = ?2 WHERE host = ?1 AND last_fetch_at = ?3";
// ?1 host ?2 status ?3 text ?4 now
export const ROBOTS_PUT_SQL = "UPDATE earnings_hosts SET robots_status = ?2, robots_text = ?3, robots_at = ?4 WHERE host = ?1";
// A pause never shortens a longer one. ?1 host ?2 until ?3 reason
export const HOST_PAUSE_SQL = "UPDATE earnings_hosts SET paused_until = ?2, pause_reason = ?3 WHERE host = ?1 AND (paused_until IS NULL OR paused_until < ?2)";
// ?1 host ?2 status ?3 until ?4 reason (robots unreadable: status kept, host paused)
export const ROBOTS_FAIL_SQL = `UPDATE earnings_hosts SET robots_status = ?2,
  pause_reason = CASE WHEN paused_until IS NULL OR paused_until < ?3 THEN ?4 ELSE pause_reason END,
  paused_until = CASE WHEN paused_until IS NULL OR paused_until < ?3 THEN ?3 ELSE paused_until END WHERE host = ?1`;
// Probation over (an answer after the pause ended): the reason is cleared (the backoff step is kept). ?1 host ?2 now
export const HOST_CLEAR_SQL = "UPDATE earnings_hosts SET pause_reason = NULL WHERE host = ?1 AND (paused_until IS NULL OR paused_until <= ?2)";

const isoAt = (ms) => new Date(ms).toISOString();
const realSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// The wall clock: Date.now(), or the tick's scheduled time when that is later. A pause starts then (the stage can run
// minutes after its scheduled time, and a Retry-After counts from the answer).
export const wallNow = (ctx) => Math.max(Number(ctx?.now) || 0, Date.now());

async function putBackoff(env, host, rec) {
  await env.DB.prepare(STATE_PUT_SQL).bind(backoffKey(host), JSON.stringify(rec)).run();
}

// The host's row for this tick, read once a tick (created when missing) with its backoff record, after taking the
// host's lease when its policy has one; then kept in ctx.hosts. row.busy: another tick holds the lease.
async function hostRow(env, ctx, host, policy) {
  ctx.hosts ||= new Map();
  if (!ctx.hosts.has(host)) {
    const db = env.DB;
    const stmts = [db.prepare(HOST_ENSURE_SQL).bind(host), db.prepare(HOST_READ_SQL).bind(host), db.prepare(STATE_GET_SQL).bind(backoffKey(host))];
    let lease = null;
    if (policy?.leaseMs) {
      const wall = wallNow(ctx);
      lease = `${isoAt(wall)} ${Math.random().toString(36).slice(2, 10)}`;
      stmts.unshift(db.prepare(HOST_LEASE_SQL).bind(leaseKey(host), lease, isoAt(wall - policy.leaseMs)));
    }
    const res = await db.batch(stmts);
    const k = lease ? 1 : 0;
    if (Number(res?.[k]?.meta?.changes) > 0) ctx.wrote = true;
    const row = { host, hour_count: 0, ...(res?.[k + 1]?.results?.[0] || {}) };
    row.backoff = parseBackoff(res?.[k + 2]?.results?.[0]?.value);
    if (lease) { if (Number(res?.[0]?.meta?.changes) === 1) row.lease = lease; else row.busy = true; }
    ctx.hosts.set(host, row);
  }
  return ctx.hosts.get(host);
}
const robotsStale = (row, now) => !row.robots_at || !(Date.parse(row.robots_at) + ROBOTS_TTL_MS > now);

// Gives back the leases this tick took (the tick's end; a lease left behind is free after policy.leaseMs anyway).
export async function releaseHosts(env, ctx) {
  for (const row of ctx.hosts?.values() || []) {
    if (!row.lease) continue;
    await env.DB.prepare(HOST_UNLEASE_SQL).bind(leaseKey(row.host), row.lease).run();
    row.lease = null;
  }
}

// The wait before the host's next request: policy.spacingMs after the end of the last one (wall clock).
export function hostWait(ctx, host, policy) {
  const last = Date.parse(ctx.hosts?.get(host)?.last_fetch_at ?? "");
  return Number.isFinite(last) ? Math.max(0, last + (policy.spacingMs || 0) - wallNow(ctx)) : 0;
}
// Is there time for the host's next request: its wait, its timeout, and (after the tick's first request to the host)
// ctx.reserveMs kept for what must still run after it (a fire the tick owes)?
export const hostTimeFor = (ctx, host, policy) => ctx.left() > hostWait(ctx, host, policy) + policy.timeoutMs + 500
  + (ctx.sent?.[host] ? Number(ctx.reserveMs) || 0 : 0);

// May the host be asked for anything this tick? -> { row } | { refused: denylisted | busy | host_paused | tick_cap |
// hour_cap | deadline | robots_unreadable }. A host on probation (a pause_reason left after its pause) gets at most
// one request this tick. Reads robots.txt when the cached copy is a day old.
// ctx: { now, at, left, fetchImpl, sleep, budget: { [host]: n }, pageBudget: { [host]: n }, hosts, sent, reserveMs }.
export async function hostOpen(env, ctx, host, policy) {
  if (suffixHit(host, NEVER_AUTO)) return { refused: "denylisted" };
  const row = await hostRow(env, ctx, host, policy);
  if (row.busy) return { refused: "busy" };
  if (row.paused_until && row.paused_until > ctx.at) return { refused: "host_paused" };
  if (row.pause_reason != null && ctx.budget) {
    ctx.budget[host] = Math.min(ctx.budget[host] ?? policy.perTick ?? 1, 1);
    (ctx.pageBudget ||= {})[host] = 0;
  }
  if (policy.robots && robotsStale(row, ctx.now)) {
    const got = await hostFetch(env, ctx, host, policy, `https://${host}/robots.txt`, { accept: "text/plain,*/*;q=0.5", maxBytes: ROBOTS_MAX_BYTES });
    if (got.refused) return { refused: got.refused };
    const res = got.res;
    const status = res.status === "ok" ? "ok" : res.status;
    if (ROBOTS_READABLE.includes(status)) {
      const text = status === "ok" ? String(res.html ?? "").slice(0, ROBOTS_MAX_BYTES) : "";
      await env.DB.prepare(ROBOTS_PUT_SQL).bind(host, status, text, ctx.at).run();
      ctx.wrote = true;
      Object.assign(row, { robots_status: status, robots_text: text, robots_at: ctx.at });
      await noteResult(env, ctx, host, res, policy);
    } else {
      // Unreadable: paused at least ROBOTS_PAUSE_MS; a block answer also takes its Retry-After or backoff step when longer.
      let ms = ROBOTS_PAUSE_MS, reason = "robots_unreadable";
      const from = wallNow(ctx);
      if (isBlock(res)) {
        const p = blockPause(backoffNow(row, policy, ctx.now), res, policy, from);
        await putBackoff(env, host, p.backoff);
        row.backoff = p.backoff;
        ms = Math.max(ms, p.ms);
        reason = p.reason;
      }
      const until = isoAt(from + ms);
      await env.DB.prepare(ROBOTS_FAIL_SQL).bind(host, String(status).slice(0, 30), until, reason).run();
      ctx.wrote = true;
      if (!row.paused_until || row.paused_until < until) Object.assign(row, { paused_until: until, pause_reason: reason });
      row.robots_status = String(status).slice(0, 30);
      return { refused: "robots_unreadable" };
    }
  }
  return { row };
}

// Does the tick still have a slot for the host (a transcript page may use the page slot)?
const slotLeft = (ctx, host, policy, page) => (ctx.budget?.[host] ?? policy.perTick ?? 1) > 0
  || (page && (ctx.pageBudget?.[host] ?? policy.pagePerTick ?? 0) > 0);

// Reserves one fetch: the tick's slot (a page takes the page slot first), then, for a host with an hourly cap, one
// conditional UPDATE: the hour's count within the host's level (backoffNow) and no other request to the host
// running, marking this one as running until its timeout. -> { granted, running?, reason? }: tick_cap, hour_cap (no
// further UPDATE this tick), or busy (another isolate's request is running: no request to the host for the rest of
// the tick). Slots are not given back when a fetch fails.
// reserve (an auxiliary name's request): that many of the hour's requests stay for coverage, so the hour's count may
// reach only its level less reserve; refused with hour_reserve (no further reserve-bound request this tick).
export async function takeSlots(env, ctx, host, policy, { page = false, reserve = 0 } = {}) {
  if (!slotLeft(ctx, host, policy, page)) return { granted: 0, reason: "tick_cap" };
  const row = ctx.hosts?.get(host);
  let running = null;
  if (policy.perHour) {
    if (ctx.hourFull?.[host]) return { granted: 0, reason: "hour_cap" };
    if (row?.busy) return { granted: 0, reason: "busy" };
    const key = ctx.at.slice(0, 13);
    const level = backoffNow(row, policy, ctx.now).level;
    const cap = level - Math.max(0, Number(reserve) || 0);
    const held = () => { (ctx.hourReserved ||= {})[host] = true; return { granted: 0, reason: "hour_reserve" }; };
    if (cap < 1) return held();
    const wall = wallNow(ctx);
    const end = isoAt(wall + (policy.timeoutMs || 0));
    const ok = Number((await env.DB.prepare(HOUR_RESERVE_SQL).bind(key, 1, host, cap, end, isoAt(wall)).run())?.meta?.changes) === 1;
    if (!ok) {
      const cur = await env.DB.prepare(HOUR_READ_SQL).bind(host).first();
      if (cur && cur.hour_key === key && Number(cur.hour_count) + 1 > level) { (ctx.hourFull ||= {})[host] = true; return { granted: 0, reason: "hour_cap" }; }
      if (cur && cur.hour_key === key && Number(cur.hour_count) + 1 > cap) return held();
      if (row) row.busy = true;
      return { granted: 0, reason: "busy" };
    }
    ctx.wrote = true;
    running = end;
    if (row) row.last_fetch_at = end;
  }
  if (page && (ctx.pageBudget?.[host] ?? policy.pagePerTick ?? 0) > 0) (ctx.pageBudget ||= {})[host] = (ctx.pageBudget[host] ?? policy.pagePerTick) - 1;
  else if (ctx.budget) ctx.budget[host] = (ctx.budget[host] ?? policy.perTick ?? 1) - 1;
  return running ? { granted: 1, running } : { granted: 1 };
}

// One request to a capped host when the tick may make it: a slot left, time for the wait and the timeout, then the
// wait (ctx.sleep), then the reservation (takeSlots), then the fetch (PAGE_UA, the host's own limits, no hop off the
// host; opts: accept, maxBytes, allowUrl, follow), then its end time on the host's row. -> { res } | { refused }.
// With the desk bound (reader-desk.js) the transcript site's requests are also asked for there, just before the reservation, and
// each hop of a redirect for itself. No slot there reads as busy: nothing is written, the work stays due, and the host counts as
// busy for the rest of the run, so the desk is not asked again for each thing that waits.
export async function hostFetch(env, ctx, host, policy, url, { page = false, reserve = 0, ...opts } = {}) {
  if (!slotLeft(ctx, host, policy, page)) return { refused: "tick_cap" };
  if (ctx.hourFull?.[host]) return { refused: "hour_cap" };
  if (reserve > 0 && ctx.hourReserved?.[host]) return { refused: "hour_reserve" };
  const row = ctx.hosts?.get(host);
  if (row?.busy) return { refused: "busy" };
  if (!hostTimeFor(ctx, host, policy)) return { refused: "deadline" };
  if (reserve > 0 && policy.perHour && backoffNow(row, policy, ctx.now).level - reserve < 1) return { refused: "hour_reserve" };
  const wait = hostWait(ctx, host, policy);
  const sleep = ctx.sleep || realSleep;
  if (wait > 0) await sleep(wait);
  const desk = host === SA_HOST && hasDesk(env);
  const ask = (ms) => deskSlot(env, ctx, { sleep, need: ms + 500 + (ctx.sent?.[host] ? Number(ctx.reserveMs) || 0 : 0) });
  let pass = desk ? await ask(policy.timeoutMs) : null;
  if (pass?.busy) { if (row) row.busy = true; return { refused: "busy" }; }
  const slot = await takeSlots(env, ctx, host, policy, { page, reserve });
  if (!slot.granted) {
    if (pass) await deskDone(env, ctx, pass, "not_sent");
    return { refused: slot.reason || "tick_cap" };
  }
  ctx.sent ||= {};
  ctx.sent[host] = (ctx.sent[host] || 0) + 1;
  const how = { ua: PAGE_UA, timeoutMs: policy.timeoutMs, maxBytes: policy.maxBytes, sameHostRedirects: true,
    allowHost: (h) => h === host, closed: hostClosed, fetchImpl: ctx.fetchImpl, ...opts };
  let res;
  if (!desk) res = await fetchCapped(url, how);
  else {
    // The same hops, checks and time limit as one fetchCapped that follows, one request at a time.
    let left = policy.timeoutMs, sent = false;
    const fetchImpl = (...a) => { sent = true; return (ctx.fetchImpl || fetch)(...a); };
    for (let hop = 0, cur = url; ; hop++) {
      const from = Date.now();
      sent = false;
      res = await fetchCapped(cur, { ...how, fetchImpl, follow: false, timeoutMs: Math.max(1, left) });
      left -= Date.now() - from;
      await deskDone(env, ctx, pass, sent ? res.status : "not_sent", res.retryAfterMs ?? null);
      if (res.status !== "redirect" || how.follow === false) break;
      if (hop === 3) { res = { status: "refused", reason: "too_many_redirects" }; break; }
      cur = res.url;
      // An address off the host, or one the caller refuses: refused as fetchCapped does it, with no request and no slot.
      if (hostOf(cur) !== host || (how.allowUrl && !how.allowUrl(new URL(cur)))) { res = await fetchCapped(cur, how); break; }
      pass = await ask(Math.max(1, left));
      if (pass.busy) { if (row) row.busy = true; res = null; break; }
    }
  }
  if (slot.running) {
    const end = isoAt(wallNow(ctx));
    await env.DB.prepare(HOST_FETCHED_SQL).bind(host, end, slot.running).run();
    if (row) row.last_fetch_at = end;
  }
  return res ? { res } : { refused: "busy" };
}

// One request to a capped host (hostFetch), then its effect on the host (noteResult). -> { res } | { refused }.
// opts: { page } for a transcript page, { allowUrl, closedUrl } for a paste's hops, { reserve } for an auxiliary name's request (takeSlots).
// follow: false for a caller that asks for each redirect itself.
export async function hostGet(env, ctx, host, policy, url, { page = false, allowUrl, closedUrl, reserve = 0, follow } = {}) {
  const got = await hostFetch(env, ctx, host, policy, url, { page, reserve, ...(allowUrl ? { allowUrl } : {}), ...(closedUrl ? { closedUrl } : {}), ...(follow === false ? { follow } : {}) });
  if (got.res) await noteResult(env, ctx, host, got.res, policy);
  return got;
}
// An answer's effect on the host (res: a fetchCapped result, or its status): a block pauses it and lowers its level
// (blockPause); FAIL_STREAK 5xx/timeouts in a row (ctx.fails, kept across ticks by the caller) pause it FAIL_PAUSE_MS;
// any other answer resets the streak and ends a probation (clears pause_reason; the backoff step is kept).
export async function noteResult(env, ctx, host, res, policy = HOSTS[host] || {}) {
  const r = typeof res === "string" ? { status: res } : res || { status: "error" };
  const status = String(r.status ?? "error");
  ctx.fails ||= {};
  const row = ctx.hosts?.get(host);
  const from = wallNow(ctx);
  const pause = async (ms, reason) => {
    const until = isoAt(from + ms);
    if (row && row.paused_until && row.paused_until >= until) return;
    await env.DB.prepare(HOST_PAUSE_SQL).bind(host, until, reason).run();
    ctx.wrote = true;
    if (row) Object.assign(row, { paused_until: until, pause_reason: reason });
  };
  if (isBlock(r)) {
    ctx.fails[host] = 0;
    const p = blockPause(backoffNow(row, policy, ctx.now), r, policy, from);
    await putBackoff(env, host, p.backoff);
    if (row) row.backoff = p.backoff;
    await pause(p.ms, p.reason);
    return;
  }
  if (/^http_5\d\d$/.test(status) || status === "error_timeout" || status === "error") {
    ctx.fails[host] = (ctx.fails[host] || 0) + 1;
    if (ctx.fails[host] >= FAIL_STREAK) { ctx.fails[host] = 0; await pause(FAIL_PAUSE_MS, "errors"); }
    return;
  }
  if (status === "refused") return;
  ctx.fails[host] = 0;
  if (row && row.pause_reason != null && !(row.paused_until && row.paused_until > ctx.at)) {
    // A block an older version recorded only in pause_reason keeps its step for STEP_KEEP_MS from now.
    if (!row.backoff && blockStep(row.pause_reason) > 0 && policy.perHour) {
      row.backoff = { step: blockStep(row.pause_reason), level: policy.perHour, at: isoAt(from) };
      await putBackoff(env, host, row.backoff);
    }
    await env.DB.prepare(HOST_CLEAR_SQL).bind(host, ctx.at).run();
    ctx.wrote = true;
    row.pause_reason = null;
  }
}

// The error streak (5xx/timeouts in a row) of the transcript site outlives the run in earnings_state; written only when it changes.
export async function keepStreak(env, ctx) {
  if (!ctx.state || ctx.dry) return;
  const n = ctx.fails?.[SA_HOST] || 0;
  if (n === (Number(ctx.state[SA_FAIL_STREAK]) || 0)) return;
  await env.DB.prepare(STATE_PUT_SQL).bind(SA_FAIL_STREAK, String(n)).run();
  ctx.state[SA_FAIL_STREAK] = String(n);
  ctx.wrote = true;
}

// --- One page of the transcript site for Add news ---------------------------------------------------
// A link to the site that the main Zenith's owner sends to Add news goes through the reader's own door: the same lease, pause,
// robots.txt, hour count, 3 seconds between requests, desk and answer to a block, each redirect a request of its own. Before,
// such a link was read at once and uncounted, during a pause too, and its 429 stopped nobody.
// The time is less than the lease of a tick lasts, so a tick never takes the host over while this still reads.
export const SITE_PAGE_MS = 14_000;
const SITE_REQUESTS = 5;                                   // robots.txt, the page, three redirects
// closedUrl: as fetchCapped takes it, asked for each address before it takes a turn.
// -> { ok: true, status, url, text } | { ok: false, status: 0, url, text: "" }: any refusal is a page that could not be read. Never throws.
export async function sitePage(env, link, { now = Date.now(), fetchImpl = fetch, sleep = null, closedUrl = null } = {}) {
  let url = String(link);
  const unread = () => ({ ok: false, status: 0, url, text: "" });
  const until = Date.now() + SITE_PAGE_MS;
  const ctx = { now, at: isoAt(now), left: () => until - Date.now(), fetchImpl, hosts: new Map(), budget: { [SA_HOST]: SITE_REQUESTS }, pageBudget: { [SA_HOST]: 0 },
    ...(sleep ? { sleep } : {}) };
  // The site's www name and one with a trailing dot are the site; another name under it is not read.
  const site = (raw) => {
    const c = pasteUrlCheck(raw);
    if (c.error || hostOf(c.url) !== SA_HOST) return null;
    const u = new URL(c.url);
    u.hostname = SA_HOST;
    return u.href;
  };
  try {
    let next = site(url);
    if (!next) return unread();
    const rows = (await env.DB.prepare("SELECT key, value FROM earnings_state WHERE key IN ('desk', ?1)").bind(SA_FAIL_STREAK).all()).results || [];
    ctx.state = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    ctx.fails = { [SA_HOST]: Number(ctx.state[SA_FAIL_STREAK]) || 0 };
    const gate = await hostOpen(env, ctx, SA_HOST, SA_POLICY);
    if (gate.refused) return unread();
    for (let hop = 0; next && hop <= 3; hop++) {
      if (!robotsAllowed(gate.row, next)) return unread();
      url = next;
      if (await closedUrl?.(url)) return unread();
      const { res } = await hostGet(env, ctx, SA_HOST, SA_POLICY, url, { follow: false });
      if (res?.status === "ok" && !res.html.startsWith("%PDF")) return { ok: true, status: 200, url: res.finalUrl, text: res.html };
      if (res?.status !== "redirect") return unread();
      next = site(res.url);
    }
    return unread();
  } catch (e) {
    console.warn("transcript page unavailable", String(e?.name || "Error"));
    return unread();
  } finally {
    for (const last of [releaseHosts, keepStreak, deskKeep]) {
      try { await last(env, ctx); } catch (e) { console.warn("transcript page state unavailable", String(e?.name || "Error")); }
    }
  }
}
