// One request read under limits: https only, manual redirects (at most 3 hops), a body capped at maxBytes, its own charset
// sniffing, and its own timeout (the request is abandoned even when the fetch ignores the abort). The pause before a request to
// sec.gov is not part of that time: a private copy waits 5 seconds there, which would leave a slow answer 3.
import { NEVER_AUTO, hostRefused, isSecHost, suffixHit } from "./web-address.js";
import { secPace } from "./sec-pace.js";

export const PAGE_UA = "zenith-core/1.0 (research feed)";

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
// -> { status: "ok" | "http_NNN" | "too_large" | "refused" | "error_timeout" | "error" (| "redirect"), html?, finalUrl?, bytes?, reason?, retryAfterMs? }
// retryAfterMs: a 429 or 503 answer's Retry-After header (seconds or an HTTP date), in ms from now, when it has one.
// auto (default true): an automatic fetch, refused for a NEVER_AUTO host (reason "denylisted").
// closed(host): the hosts this Zenith never opens, asked for every hop (reason "headline_only"): no-open.js hostClosed, which every
// caller of the main Worker hands over, but for requests to www.sec.gov alone. closedUrl(url): the same for the whole address, and it
// may answer later (a pasted link: closed-address.js addressClosed). This file is part of another Worker too and holds no list.
// allowHost(host): checked for the first URL and every redirect hop before any request (reason "host_not_allowed").
// allowUrl(url): the same for the whole parsed URL (reason "url_not_allowed").
// follow (default true): false makes one request and no more. A redirect then answers { status: "redirect", url: the address it
// names, http: NNN }, so a caller that has to count and space every request can go on by itself; it checks that address.
export async function fetchCapped(url, { ua, accept = "text/html,application/xhtml+xml,*/*;q=0.8", timeoutMs = 8000, maxBytes = 2_000_000,
  sameHostRedirects = false, allowHost = null, allowUrl = null, closed = null, closedUrl = null, auto = true, follow = true, fetchImpl = fetch } = {}) {
  const ctl = new AbortController();
  let timer, since, left = timeoutMs, late;
  const timeout = new Promise((resolve) => { late = () => { try { ctl.abort("timeout"); } catch {} resolve({ status: "error_timeout" }); }; });
  const run = () => { since = Date.now(); timer = setTimeout(late, left); };
  const hold = () => { clearTimeout(timer); left = Math.max(0, left - (Date.now() - since)); };
  run();
  const work = (async () => {
    let cur = String(url);
    let firstHost = null;
    for (let hop = 0; hop <= 3; hop++) {
      let u;
      try { u = new URL(cur); } catch { return { status: "refused", reason: "bad_url" }; }
      const h = u.hostname.toLowerCase().replace(/\.$/, "");
      if (u.protocol !== "https:" || hostRefused(h)) return { status: "refused", reason: "bad_host" };
      if (auto && suffixHit(h, NEVER_AUTO)) return { status: "refused", reason: "denylisted" };
      if (closed?.(h) || (closedUrl && await closedUrl(u.href))) return { status: "refused", reason: "headline_only", host: h };
      if (allowHost && !allowHost(h)) return { status: "refused", reason: "host_not_allowed", host: h };
      if (allowUrl && !allowUrl(u)) return { status: "refused", reason: "url_not_allowed", host: h };
      if (firstHost == null) firstHost = h;
      else if (sameHostRedirects && h !== firstHost) return { status: "refused", reason: "cross_host_redirect", host: h };
      if (isSecHost(h)) { hold(); await secPace(); run(); }
      const r = await fetchImpl(u.toString(), { headers: { "user-agent": ua, accept }, redirect: "manual", signal: ctl.signal });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get("location");
        try { await r.body?.cancel(); } catch {}
        if (!loc) return { status: `http_${r.status}` };
        try { cur = new URL(loc, u).toString(); } catch { return { status: "refused", reason: "bad_url" }; }
        if (!follow) return { status: "redirect", url: cur, http: r.status };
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
