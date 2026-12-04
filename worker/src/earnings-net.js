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
import { sameFiling, htmlToText, secPace, PAGE_UA } from "./excerpt.js";
import { robotsAllows, ROBOTS_AGENT } from "./rec-probes.js";
import { STATE_PUT_SQL } from "./earnings-store.js";

// Suffix match on the hostname.
export const NEVER_AUTO = ["fool.com", "roic.ai", "seekingalpha.com", "investing.com", "earningswhispers.com", "statementdog.com"];
export const HOSTS = {
  // A small site: one tick at a time (a lease of leaseMs), one request at a time, spacingMs (wall clock) after the end of the
  // one before it; perTick a tick (5 minutes), plus pagePerTick for a transcript page whose index entry was found; perHour an
  // hour (well under the 2 a tick that drew a 429), halved after each block down to minPerHour, back up 2 a quiet day.
  "stockanalysis.com": { robots: true, perTick: 1, pagePerTick: 1, perHour: 15, minPerHour: 4, spacingMs: 3000, leaseMs: 15_000, timeoutMs: 6000,
    maxBytes: 2_000_000, sameHostRedirects: true },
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
// -> { status: "ok" | "http_NNN" | "too_large" | "refused" | "error_timeout" | "error", html?, finalUrl?, bytes?, reason?, retryAfterMs? }
// retryAfterMs: a 429 or 503 answer's Retry-After header (seconds or an HTTP date), in ms from now, when it has one.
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
      if (!r.ok) {
        const out = { status: `http_${r.status}` };
        const ra = r.status === 429 || r.status === 503 ? retryAfterMs(r.headers.get("retry-after")) : null;
        if (ra != null) out.retryAfterMs = ra;
        try { await r.body?.cancel(); } catch {}
        return out;
      }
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

// A Retry-After value -> ms from now (delta seconds, or an HTTP date; a past date is 0), else null.
export function retryAfterMs(value, now = Date.now()) {
  const s = String(value ?? "").trim();
  if (/^\d{1,9}$/.test(s)) return Number(s) * 1000;
  if (!/^[A-Za-z]{3},? /.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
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
export const ROBOTS_TTL_MS = 24 * 3_600_000;
export const ROBOTS_MAX_BYTES = 65_536;
export const ROBOTS_PAUSE_MS = 3_600_000;
export const BLOCK_STEPS_MS = [30 * 60_000, 3_600_000, 2 * 3_600_000, 4 * 3_600_000, 8 * 3_600_000, 24 * 3_600_000];
export const RETRY_AFTER_MIN_MS = 60_000;
export const RETRY_AFTER_MAX_MS = 24 * 3_600_000;
export const STEP_KEEP_MS = 24 * 3_600_000;
export const LEVEL_RAISE_PER_DAY = 2;
export const FAIL_PAUSE_MS = 3_600_000;
export const FAIL_STREAK = 3;
export { ROBOTS_AGENT };
const ROBOTS_READABLE = ["ok", "http_404", "http_410"];
const DAY_MS = 24 * 3_600_000;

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
export const STATE_GET_SQL = "SELECT value FROM earnings_state WHERE key = ?1";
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

// The backoff step a pause reason records (0: none): read only for a host with no backoff record yet (a reason
// "http_429" with no step, as older code wrote it, is step 1).
export function blockStep(reason) {
  const m = /^http_(?:403|429|503)(?: step (\d{1,3}))?$/.exec(String(reason ?? ""));
  return m ? Number(m[1] || 1) : 0;
}
// An answer that tells the host's client to stay away: 403, 429, or a 503 with Retry-After.
export const isBlock = (res) => res?.status === "http_403" || res?.status === "http_429" || (res?.status === "http_503" && res?.retryAfterMs != null);

// A stored backoff record -> { step, level, at } | null.
export function parseBackoff(value) {
  let v;
  try { v = JSON.parse(String(value ?? "")); } catch { return null; }
  if (!v || !Number.isInteger(v.step) || v.step < 0 || !Number.isInteger(v.level) || v.level < 1 || !Number.isFinite(Date.parse(v.at))) return null;
  return { step: v.step, level: v.level, at: String(v.at) };
}
// Step and level as they stand at `now`: { step, level }. No record: step from an older pause reason, the full level.
export function backoffNow(row, policy, now) {
  const base = Number(policy?.perHour) || 1;
  const rec = row?.backoff;
  if (!rec) return { step: blockStep(row?.pause_reason), level: base };
  const age = Math.max(0, now - Date.parse(rec.at));
  return { step: age < STEP_KEEP_MS ? rec.step : 0, level: Math.min(base, rec.level + LEVEL_RAISE_PER_DAY * Math.floor(age / DAY_MS)) };
}
// What a block does (pure): -> { ms, reason, backoff }: the next step's pause (or the answer's Retry-After, kept within
// 1 minute to 24 h), and the record to store: that step, half the level (not under policy.minPerHour), `at` the block.
export function blockPause(cur, res, policy, at) {
  const step = Math.min((Number(cur?.step) || 0) + 1, 999);
  const ms = res?.retryAfterMs != null ? Math.min(Math.max(Number(res.retryAfterMs) || 0, RETRY_AFTER_MIN_MS), RETRY_AFTER_MAX_MS)
    : BLOCK_STEPS_MS[Math.min(step, BLOCK_STEPS_MS.length) - 1];
  const level = Math.max(Number(policy?.minPerHour) || 1, Math.floor((Number(cur?.level) || Number(policy?.perHour) || 1) / 2));
  return { ms, reason: `${res.status} step ${step}`, backoff: { step, level, at: isoAt(at) } };
}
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

// May the host's cached robots.txt be fetched at this URL's path (agent zenith-core)? An unreadable copy allows nothing.
export function robotsAllowed(row, url) {
  if (!row || !ROBOTS_READABLE.includes(row.robots_status)) return false;
  let path;
  try { const u = new URL(url); path = u.pathname + u.search; } catch { return false; }
  return robotsAllows(row.robots_text || "", path, ROBOTS_AGENT);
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
// host; opts: accept, maxBytes, allowUrl), then its end time on the host's row. -> { res } | { refused }.
export async function hostFetch(env, ctx, host, policy, url, { page = false, reserve = 0, ...opts } = {}) {
  if (!slotLeft(ctx, host, policy, page)) return { refused: "tick_cap" };
  if (ctx.hourFull?.[host]) return { refused: "hour_cap" };
  if (reserve > 0 && ctx.hourReserved?.[host]) return { refused: "hour_reserve" };
  const row = ctx.hosts?.get(host);
  if (row?.busy) return { refused: "busy" };
  if (!hostTimeFor(ctx, host, policy)) return { refused: "deadline" };
  if (reserve > 0 && policy.perHour && backoffNow(row, policy, ctx.now).level - reserve < 1) return { refused: "hour_reserve" };
  const wait = hostWait(ctx, host, policy);
  if (wait > 0) await (ctx.sleep || realSleep)(wait);
  const slot = await takeSlots(env, ctx, host, policy, { page, reserve });
  if (!slot.granted) return { refused: slot.reason || "tick_cap" };
  ctx.sent ||= {};
  ctx.sent[host] = (ctx.sent[host] || 0) + 1;
  const res = await fetchCapped(url, { ua: PAGE_UA, timeoutMs: policy.timeoutMs, maxBytes: policy.maxBytes, sameHostRedirects: true,
    allowHost: (h) => h === host, fetchImpl: ctx.fetchImpl, ...opts });
  if (slot.running) {
    const end = isoAt(wallNow(ctx));
    await env.DB.prepare(HOST_FETCHED_SQL).bind(host, end, slot.running).run();
    if (row) row.last_fetch_at = end;
  }
  return { res };
}

// One request to a capped host (hostFetch), then its effect on the host (noteResult). -> { res } | { refused }.
// opts: { page } for a transcript page, { allowUrl } for a paste's hops, { reserve } for an auxiliary name's request (takeSlots).
export async function hostGet(env, ctx, host, policy, url, { page = false, allowUrl, reserve = 0 } = {}) {
  const got = await hostFetch(env, ctx, host, policy, url, { page, reserve, ...(allowUrl ? { allowUrl } : {}) });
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
