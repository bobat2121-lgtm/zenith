// Earnings summaries: what the earnings stage may fetch, and how (switch EARNINGS; earnings-tick.js).
//   Host policy: NEVER_AUTO hosts are never fetched automatically; a company IR fetch goes only to a host
//   in the watch's own-host list (earnings_watch.ir_hosts_json), on the first request and on every
//   redirect hop (ownHost, allowHost); THIRD_PARTY_HOSTS (wires, aggregators, platforms) are never a
//   company's own host. A watch's source keys decide detection only and never make a host fetchable.
//   fetchCapped: https only, manual redirects (at most 3 hops), a stream read capped at maxBytes, its own
//   charset sniffing, its own timeout (the request is abandoned even when the fetch ignores the abort).
//   exhibitsFromIndex: the exhibits of an EDGAR filing index; earningsHtmlText: text of large documents.
// No owner details anywhere: PAGE_UA for pages, secUserAgent(env) for sec.gov (excerpt.js).
import { sameFiling, htmlToText, secPace } from "./excerpt.js";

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
export async function fetchCapped(url, { ua, accept = "text/html,application/xhtml+xml,*/*;q=0.8", timeoutMs = 8000, maxBytes = 2_000_000,
  sameHostRedirects = false, allowHost = null, auto = true, fetchImpl = fetch } = {}) {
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
const DROP_E = /<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const CUTS = ["</p>", "</tr>", "</div>", "</table>", "</li>", "<br>", "<br/>", "<br />"];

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
  const clean = String(html || "").replace(DROP_E, " ");
  const full = htmlParts(clean).map((p) => htmlToText(p)).filter(Boolean).join("\n");
  return capText(full);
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
