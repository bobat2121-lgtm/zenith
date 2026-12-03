// Earnings summaries: what the earnings stage may fetch, and how (switch EARNINGS; earnings-tick.js).
//   Host policy: NEVER_AUTO hosts are never fetched automatically; a company IR fetch goes only to a host
//   in the watch's own-host list (earnings_watch.ir_hosts_json), on the first request and on every
//   redirect hop (ownHost, allowHost); THIRD_PARTY_HOSTS (wires, aggregators, platforms) are never a
//   company's own host. A watch's source keys decide detection only and never make a host fetchable.
//   fetchCapped: https only, manual redirects (at most 3 hops), a stream read capped at maxBytes, its own
//   charset sniffing, its own timeout (the request is abandoned even when the fetch ignores the abort).
//   exhibitsFromIndex: the exhibits of an EDGAR filing index; earningsHtmlText: text of large documents.
// No owner details anywhere: PAGE_UA for pages, secUserAgent(env) for sec.gov (excerpt.js).
//   Robots cache and host caps (hostOpen, takeSlots, hostGet): see "Host caps" below.
import { sameFiling, htmlToText, secPace, PAGE_UA } from "./excerpt.js";
import { robotsAllows, ROBOTS_AGENT } from "./rec-probes.js";

// Suffix match on the hostname.
export const NEVER_AUTO = ["fool.com", "roic.ai", "seekingalpha.com", "investing.com", "earningswhispers.com", "statementdog.com"];
export const HOSTS = {
  "stockanalysis.com": { robots: true, perTick: 8, perHour: 150, concurrency: 4, timeoutMs: 8000, maxBytes: 2_000_000, sameHostRedirects: true },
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
export const suffixHit = (host, list) => list.some((d) => host === d || host.endsWith("." + d));
// A listed own host: valid shape, not denylisted, not third-party, not a host with its own policy (stockanalysis.com, sec.gov).
export function irHostValid(h) {
  return typeof h === "string" && /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(h)
    && !/^\d+(?:\.\d+)*$/.test(h) && !/(?:^|\.)(?:localhost|local|internal)$/.test(h)
    && !suffixHit(h, NEVER_AUTO) && !suffixHit(h, THIRD_PARTY_HOSTS) && !suffixHit(h, ["stockanalysis.com", "sec.gov"]);
}
// True only when `host` (lowercased, trailing dot dropped) equals or is a subdomain of an entry of irHosts and is itself allowed.
export function ownHost(host, irHosts) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  return Array.isArray(irHosts) && irHosts.some((d) => irHostValid(d) && (h === d || h.endsWith("." + d)))
    && !suffixHit(h, NEVER_AUTO) && !suffixHit(h, THIRD_PARTY_HOSTS);
}
// The hostname of an https: URL, else "" (so ownHost fails).
export function hostOf(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" ? u.hostname.toLowerCase().replace(/\.$/, "") : "";
  } catch { return ""; }
}
const isSecHost = (h) => h === "sec.gov" || h.endsWith(".sec.gov");
// Hosts no automatic fetch may name: IP literals, localhost, *.local, *.internal.
function hostRefused(h) {
  return !h || h.includes(":") || /^\[/.test(h) || /^\d+(?:\.\d+){3}$/.test(h) || /(?:^|\.)(?:localhost|local|internal)$/.test(h);
}

// --- Owner-pasted URLs ----------------------------------------------------------------------------
// A URL the owner pastes (POST /v1/earnings/action paste_url) and every redirect hop of its one fetch: https on the
// default port, no user name or password, a host name of two labels or more that is not an address in any form
// (the URL parser turns decimal, hex and octal IPv4 forms into dotted decimal; IPv6 is bracketed) and not a
// local name. -> null when allowed, else the reason.
export const PASTE_URL_MAX = 2000;
const LOCAL_NAMES = ["localhost", "local", "internal", "home.arpa"];
export function pasteHopProblem(u) {
  if (!(u instanceof URL)) return "not a URL";
  if (u.protocol !== "https:") return "url must be https";
  if (u.username || u.password) return "url must not carry a user name or password";
  if (u.port !== "") return "url must use the default https port";
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!h || h.startsWith("[") || h.includes(":") || /^[0-9.]+$/.test(h)) return "url host must be a name, not an address";
  if (!/^(?=.{3,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/.test(h) || !/[a-z]/.test(h.slice(h.lastIndexOf(".") + 1))) {
    return "url host must be a public host name";
  }
  if (suffixHit(h, LOCAL_NAMES)) return "url host must be a public host name";
  return null;
}
// The pasted text as given: a string of at most PASTE_URL_MAX characters, no spaces or control characters, then
// pasteHopProblem. -> { url } (the parsed URL's href, the form that is fetched, stored and shown) | { error }.
// Stock Analysis is one host: its www name is read as stockanalysis.com (so the host's pause, caps and parser
// apply); any other name under it is refused.
const SA_APEX = "stockanalysis.com";
export function pasteUrlCheck(raw) {
  if (typeof raw !== "string" || !raw) return { error: "url must be a non-empty string" };
  if (raw.length > PASTE_URL_MAX) return { error: `url over ${PASTE_URL_MAX} characters` };
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(raw)) return { error: "url must not contain spaces or control characters" };
  let u;
  try { u = new URL(raw); } catch { return { error: "url is not a URL" }; }
  const bad = pasteHopProblem(u);
  if (bad) return { error: bad };
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  if (h !== SA_APEX && suffixHit(h, [SA_APEX])) {
    if (h !== `www.${SA_APEX}`) return { error: `url host must be ${SA_APEX}` };
    u.hostname = SA_APEX;
  }
  if (u.href.length > PASTE_URL_MAX) return { error: `url over ${PASTE_URL_MAX} characters` };
  return { url: u.href };
}

// --- Charset --------------------------------------------------------------------------------------
// The page's charset: charset= in the Content-Type header, else a <meta charset> or <meta http-equiv
// content="...charset=..."> in the first 2,048 bytes; normalised to a TextDecoder label; unknown -> utf-8.
export function charsetOfE(contentType, head) {
  const label = /charset\s*=\s*["']?([\w.:-]+)/i.exec(String(contentType || ""))?.[1]
    || /<meta\b[^>]*?\bcharset\s*=\s*["']?\s*([\w.:-]+)/i.exec(String(head || "").slice(0, 2048))?.[1];
  if (!label) return "utf-8";
  try { return new TextDecoder(label.toLowerCase()).encoding; } catch { return "utf-8"; }
}

// --- fetchCapped ----------------------------------------------------------------------------------
// -> { status: "ok" | "http_NNN" | "too_large" | "refused" | "error_timeout" | "error", html?, finalUrl?, bytes?, reason? }
// auto (default true): an automatic fetch, refused for a NEVER_AUTO host (reason "denylisted").
// allowHost(host): checked for the first URL and every redirect hop before any request (reason "host_not_allowed").
// allowUrl(url): the same for the whole parsed URL (reason "url_not_allowed").
export async function fetchCapped(url, { ua, accept = "text/html,application/xhtml+xml,*/*;q=0.8", timeoutMs = 8000, maxBytes = 2_000_000,
  sameHostRedirects = false, allowHost = null, allowUrl = null, auto = true, fetchImpl = fetch } = {}) {
  const ctl = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => { try { ctl.abort("timeout"); } catch {} resolve({ status: "error_timeout" }); }, timeoutMs); });
  const work = (async () => {
    let cur = String(url);
    let firstHost = null;
    for (let hop = 0; hop <= 3; hop++) {
      let u;
      try { u = new URL(cur); } catch { return { status: "refused", reason: "bad_url" }; }
      const h = u.hostname.toLowerCase().replace(/\.$/, "");
      if (u.protocol !== "https:" || hostRefused(h)) return { status: "refused", reason: "bad_host" };
      if (auto && suffixHit(h, NEVER_AUTO)) return { status: "refused", reason: "denylisted" };
      if (allowHost && !allowHost(h)) return { status: "refused", reason: "host_not_allowed", host: h };
      if (allowUrl && !allowUrl(u)) return { status: "refused", reason: "url_not_allowed", host: h };
      if (firstHost == null) firstHost = h;
      else if (sameHostRedirects && h !== firstHost) return { status: "refused", reason: "cross_host_redirect", host: h };
      if (isSecHost(h)) await secPace();
      const r = await fetchImpl(u.toString(), { headers: { "user-agent": ua, accept }, redirect: "manual", signal: ctl.signal });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get("location");
        try { await r.body?.cancel(); } catch {}
        if (!loc) return { status: `http_${r.status}` };
        try { cur = new URL(loc, u).toString(); } catch { return { status: "refused", reason: "bad_url" }; }
        continue;
      }
      if (!r.ok) { try { await r.body?.cancel(); } catch {} return { status: `http_${r.status}` }; }
      const len = Number(r.headers.get("content-length"));
      if (Number.isFinite(len) && len > maxBytes) { try { await r.body?.cancel(); } catch {} return { status: "too_large" }; }
      const { buf, more } = await readCapped(r.body, maxBytes);
      if (more) return { status: "too_large" };
      const head = new TextDecoder("latin1").decode(buf.subarray(0, 2048));
      let html;
      try { html = new TextDecoder(charsetOfE(r.headers.get("content-type"), head)).decode(buf); } catch { html = new TextDecoder("utf-8").decode(buf); }
      return { status: "ok", html, finalUrl: u.toString(), bytes: buf.length };
    }
    return { status: "refused", reason: "too_many_redirects" };
  })().catch((e) => ({ status: String(e).includes("timeout") ? "error_timeout" : "error" }));
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

// Up to limit bytes; more = the body went past them.
async function readCapped(body, limit) {
  const chunks = [];
  let size = 0, more = false;
  if (body) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { more = true; break; }
      chunks.push(value);
    }
    try { await reader.cancel(); } catch {}
  }
  const buf = new Uint8Array(more ? 0 : size);
  let off = 0;
  if (!more) for (const c of chunks) { buf.set(c, off); off += c.length; }
  return { buf, more };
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
export const TEXT_MAX_CHARS = 250_000;
export const TEXT_MAX_BYTES = 1_000_000;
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

// --- Host caps, pauses and the robots cache -------------------------------------------------------
// For hosts with an hourly cap (stockanalysis.com): every automatic fetch first checks NEVER_AUTO, then the
// host's pause (earnings_hosts.paused_until), then robots.txt (cached 24 h; one read a day counts toward the
// caps), then the per-tick cap (in memory, ctx.budget) and the hourly cap (reserved by one conditional UPDATE
// before a batch of fetches, so isolates running at once never go past it). 403/429 pause the host 6 h;
// FAIL_STREAK 5xx/timeouts in a row pause it 1 h; an unreadable robots.txt pauses it 1 h.
export const ROBOTS_TTL_MS = 24 * 3_600_000;
export const ROBOTS_MAX_BYTES = 65_536;
export const ROBOTS_PAUSE_MS = 3_600_000;
export const BLOCK_PAUSE_MS = 6 * 3_600_000;
export const FAIL_PAUSE_MS = 3_600_000;
export const FAIL_STREAK = 3;
export { ROBOTS_AGENT };
const ROBOTS_READABLE = ["ok", "http_404", "http_410"];

export const HOST_ENSURE_SQL = "INSERT INTO earnings_hosts (host) VALUES (?1) ON CONFLICT (host) DO NOTHING";
export const HOST_READ_SQL = `SELECT host, robots_status, robots_text, robots_at, terms_sha, terms_at, terms_changed_at, paused_until, pause_reason,
  hour_key, hour_count, last_fetch_at FROM earnings_hosts WHERE host = ?1`;
// ?1 UTC hour key (YYYY-MM-DDTHH) ?2 slots ?3 host ?4 perHour ?5 now
export const HOUR_RESERVE_SQL = `UPDATE earnings_hosts SET hour_count = CASE WHEN hour_key = ?1 THEN hour_count + ?2 ELSE ?2 END, hour_key = ?1, last_fetch_at = ?5
   WHERE host = ?3 AND (hour_key IS NOT ?1 OR hour_count + ?2 <= ?4)`;
// ?1 host ?2 status ?3 text ?4 now
export const ROBOTS_PUT_SQL = "UPDATE earnings_hosts SET robots_status = ?2, robots_text = ?3, robots_at = ?4 WHERE host = ?1";
// A pause never shortens a longer one. ?1 host ?2 until ?3 reason
export const HOST_PAUSE_SQL = "UPDATE earnings_hosts SET paused_until = ?2, pause_reason = ?3 WHERE host = ?1 AND (paused_until IS NULL OR paused_until < ?2)";
// ?1 host ?2 status ?3 until (robots unreadable: status kept, host paused)
export const ROBOTS_FAIL_SQL = `UPDATE earnings_hosts SET robots_status = ?2,
  pause_reason = CASE WHEN paused_until IS NULL OR paused_until < ?3 THEN 'robots_unreadable' ELSE pause_reason END,
  paused_until = CASE WHEN paused_until IS NULL OR paused_until < ?3 THEN ?3 ELSE paused_until END WHERE host = ?1`;

const isoAt = (ms) => new Date(ms).toISOString();
const timeLeft = (ctx, timeoutMs) => ctx.left() > timeoutMs + 500;

// The host's row for this tick (created when missing; read once a tick, then kept in ctx.hosts).
async function hostRow(env, ctx, host) {
  ctx.hosts ||= new Map();
  if (!ctx.hosts.has(host)) {
    const db = env.DB;
    const res = await db.batch([db.prepare(HOST_ENSURE_SQL).bind(host), db.prepare(HOST_READ_SQL).bind(host)]);
    if (Number(res?.[0]?.meta?.changes) > 0) ctx.wrote = true;
    ctx.hosts.set(host, { host, hour_count: 0, ...(res?.[1]?.results?.[0] || {}) });
  }
  return ctx.hosts.get(host);
}
const robotsStale = (row, now) => !row.robots_at || !(Date.parse(row.robots_at) + ROBOTS_TTL_MS > now);

// May the host be asked for anything this tick? -> { row } | { refused: denylisted | host_paused | tick_cap |
// hour_cap | deadline | robots_unreadable }. Reads robots.txt when the cached copy is a day old.
// ctx: { now, at, left, fetchImpl, budget: { [host]: n }, hosts }.
export async function hostOpen(env, ctx, host, policy) {
  if (suffixHit(host, NEVER_AUTO)) return { refused: "denylisted" };
  const row = await hostRow(env, ctx, host);
  if (row.paused_until && row.paused_until > ctx.at) return { refused: "host_paused" };
  if (policy.robots && robotsStale(row, ctx.now)) {
    if (!timeLeft(ctx, policy.timeoutMs)) return { refused: "deadline" };
    const slot = await takeSlots(env, ctx, host, policy, 1);
    if (!slot.granted) return { refused: slot.reason };
    const res = await fetchCapped(`https://${host}/robots.txt`, { ua: PAGE_UA, accept: "text/plain,*/*;q=0.5", timeoutMs: policy.timeoutMs,
      maxBytes: ROBOTS_MAX_BYTES, sameHostRedirects: true, allowHost: (h) => h === host, fetchImpl: ctx.fetchImpl });
    const status = res.status === "ok" ? "ok" : res.status;
    if (ROBOTS_READABLE.includes(status)) {
      const text = status === "ok" ? String(res.html ?? "").slice(0, ROBOTS_MAX_BYTES) : "";
      await env.DB.prepare(ROBOTS_PUT_SQL).bind(host, status, text, ctx.at).run();
      ctx.wrote = true;
      Object.assign(row, { robots_status: status, robots_text: text, robots_at: ctx.at });
    } else {
      const until = isoAt(ctx.now + ROBOTS_PAUSE_MS);
      await env.DB.prepare(ROBOTS_FAIL_SQL).bind(host, String(status).slice(0, 30), until).run();
      ctx.wrote = true;
      if (!row.paused_until || row.paused_until < until) Object.assign(row, { paused_until: until, pause_reason: "robots_unreadable" });
      row.robots_status = String(status).slice(0, 30);
      return { refused: "robots_unreadable" };
    }
  }
  return { row };
}

// May the host's cached robots.txt be fetched at this URL's path (agent zenith-core)? An unreadable copy allows nothing.
export function robotsAllowed(row, url) {
  if (!row || !ROBOTS_READABLE.includes(row.robots_status)) return false;
  let path;
  try { const u = new URL(url); path = u.pathname + u.search; } catch { return false; }
  return robotsAllows(row.robots_text || "", path, ROBOTS_AGENT);
}

// Reserves up to n fetches: the tick's budget first, then the hourly cap in one conditional UPDATE (n, else
// once more with 1). -> { granted, reason? }. Slots are not given back when a fetch fails.
export async function takeSlots(env, ctx, host, policy, n) {
  const tickLeft = ctx.budget?.[host] ?? policy.perTick ?? n;
  let m = Math.min(n, tickLeft);
  if (m <= 0) return { granted: 0, reason: "tick_cap" };
  if (policy.perHour) {
    const reserve = async (k) => Number((await env.DB.prepare(HOUR_RESERVE_SQL).bind(ctx.at.slice(0, 13), k, host, policy.perHour, ctx.at).run())?.meta?.changes) === 1;
    let ok = await reserve(m);
    if (!ok && m > 1) { m = 1; ok = await reserve(1); }
    if (!ok) return { granted: 0, reason: "hour_cap" };
    ctx.wrote = true;
  }
  if (ctx.budget) ctx.budget[host] = tickLeft - m;
  return m < n ? { granted: m, reason: m < Math.min(n, tickLeft) ? "hour_cap" : "tick_cap" } : { granted: m };
}

// One fetch to a capped host (PAGE_UA, the host's own limits, no hop off the host), then its effect on the
// host: 403/429 pause it BLOCK_PAUSE_MS; FAIL_STREAK 5xx/timeouts in a row (ctx.fails, kept across ticks by
// the caller) pause it FAIL_PAUSE_MS.
export async function hostGet(env, ctx, host, policy, url) {
  const res = await fetchCapped(url, { ua: PAGE_UA, timeoutMs: policy.timeoutMs, maxBytes: policy.maxBytes, sameHostRedirects: true,
    allowHost: (h) => h === host, fetchImpl: ctx.fetchImpl });
  await noteResult(env, ctx, host, res.status);
  return res;
}
export async function noteResult(env, ctx, host, status) {
  ctx.fails ||= {};
  const row = ctx.hosts?.get(host);
  const pause = async (ms, reason) => {
    const until = isoAt(ctx.now + ms);
    if (row && row.paused_until && row.paused_until >= until) return;
    await env.DB.prepare(HOST_PAUSE_SQL).bind(host, until, reason).run();
    ctx.wrote = true;
    if (row) Object.assign(row, { paused_until: until, pause_reason: reason });
  };
  if (status === "http_403" || status === "http_429") { ctx.fails[host] = 0; await pause(BLOCK_PAUSE_MS, status); return; }
  if (/^http_5\d\d$/.test(status) || status === "error_timeout" || status === "error") {
    ctx.fails[host] = (ctx.fails[host] || 0) + 1;
    if (ctx.fails[host] >= FAIL_STREAK) { ctx.fails[host] = 0; await pause(FAIL_PAUSE_MS, "errors"); }
    return;
  }
  if (status !== "refused") ctx.fails[host] = 0;
}

export function capText(full) {
  let chars = 0, bytes = 0, end = 0, cut = false;
  for (const ch of full) {
    const cp = ch.codePointAt(0);
    const b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (chars + 1 > TEXT_MAX_CHARS || bytes + b > TEXT_MAX_BYTES) { cut = true; break; }
    chars++; bytes += b; end += ch.length;
  }
  let fullChars = chars;
  if (cut) { fullChars = 0; for (const _ of full) fullChars++; } // eslint-disable-line no-unused-vars
  return { text: full.slice(0, end), chars, bytes, full_chars: fullChars, truncated: cut ? 1 : 0 };
}
