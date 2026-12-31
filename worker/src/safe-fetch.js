// Reads a page whose address someone typed (the Ask tab). Public https only: the address and every redirect are checked by
// the rule for pasted links (earnings-net.js pasteHopProblem) before a request is made, so a link cannot lead the Worker
// to an address literal, a local name, another port or plain http.
//   safeFetch(url, { maxBytes, timeoutMs, maxHops }) -> { ok, status, url, text, reason? }
//   ok      the page answered 2xx with text. Otherwise text is "" and reason says why, in words with no address in them
//   status  the last answer's status, 0 when there was none
//   url     the last address reached, kept on a refusal too: a paywall's 401, 402 or 403 still says where a short link led
//   text    at most maxBytes of the body: a longer page keeps its start, where its title and text are
//   With { pdf: true } a PDF is read too: { ok, status, url, text: "", pdf: its first PDF_MAX_BYTES bytes, cut: whether there
//   were more }, and the time limit is PDF_MS unless one is given. Without it nothing changes.
// One time limit covers every hop and the body. The user agent is the page readers' (PAGE_UA): no contact address.
// Never throws, logs nothing. fetchImpl: for tests.
import { pasteHopProblem, charsetOfE } from "./earnings-net.js";
import { PAGE_UA, secPace } from "./excerpt.js";
import { hostClosed } from "./no-open.js";

export const CLOSED = "not read from here"; // the reason for a host the caller leaves alone, or that is never opened (no-open.js)
const ACCEPT = "text/html,application/xhtml+xml,*/*;q=0.8";
export const PDF_MAX_BYTES = 10 * 1024 * 1024;
const PDF_MS = 20_000;
const PDF_ACCEPT = "text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8";
const PDF_TYPE = /^application\/(?:x-)?pdf\b|octet-stream|binary|download/i;
const TEXTUAL = /^(?:text\/|application\/(?:xhtml\+xml|xml|json|[a-z0-9.+-]+\+xml)\b)/i;
const isSec = (h) => /(?:^|\.)sec\.gov$/i.test(h.replace(/\.$/, ""));

export async function safeFetch(url, { maxBytes = 2_000_000, pdf = false, timeoutMs = pdf ? PDF_MS : 10_000, maxHops = 5, fetchImpl = fetch, closed = null } = {}) {
  const ctl = new AbortController();
  const at = { status: 0, url: String(url ?? "") };
  const no = (reason) => ({ ok: false, status: at.status, url: at.url, text: "", reason });
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => { resolve(no("timed out")); try { ctl.abort(); } catch { /* the request is abandoned either way */ } }, timeoutMs);
  });
  const drop = async (r) => { try { await r.body?.cancel(); } catch { /* nothing to read */ } };
  const work = (async () => {
    let next = at.url;
    for (let hop = 0; hop <= maxHops; hop++) {
      let u;
      try { u = new URL(next, hop ? at.url : undefined); } catch { return no("not a web address"); }
      const bad = pasteHopProblem(u);
      if (bad) return no(bad);
      at.url = u.href;
      if (hostClosed(u.hostname) || await closed?.(u.hostname, u.href)) return no(CLOSED); // also when a redirect leads there
      if (isSec(u.hostname)) await secPace();
      const r = await fetchImpl(u.href, { headers: { "user-agent": PAGE_UA, accept: pdf ? PDF_ACCEPT : ACCEPT }, redirect: "manual", signal: ctl.signal });
      at.status = r.status;
      if (r.status >= 300 && r.status < 400) {
        next = r.headers.get("location");
        await drop(r);
        if (!next) return no("redirect without an address");
        continue;
      }
      if (!r.ok) { await drop(r); return no(`the site answered ${r.status}`); }
      const type = r.headers.get("content-type") || "";
      if (pdf && PDF_TYPE.test(type.trim())) {
        // One byte more than is kept tells a file that ends there from one that goes on.
        const file = await startOf(r.body, PDF_MAX_BYTES + 1);
        if (!isPdf(file)) return no("not a text page");
        return { ok: true, status: at.status, url: at.url, text: "", pdf: file.subarray(0, PDF_MAX_BYTES), cut: file.length > PDF_MAX_BYTES };
      }
      if (type && !TEXTUAL.test(type.trim())) { await drop(r); return no("not a text page"); }
      const buf = await startOf(r.body, maxBytes);
      const head = new TextDecoder("latin1").decode(buf.subarray(0, 2048));
      if (head.startsWith("%PDF")) return no("not a text page");
      return { ok: true, status: at.status, url: at.url, text: new TextDecoder(charsetOfE(type, head)).decode(buf) };
    }
    return no("too many redirects");
  })().catch(() => no("no answer"));
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

const isPdf = (buf) => new TextDecoder("latin1").decode(buf.subarray(0, 1024)).includes("%PDF-");

// The first limit bytes of a body.
async function startOf(body, limit) {
  const chunks = [];
  let size = 0;
  if (body) {
    const reader = body.getReader();
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, limit - size);
      chunks.push(part);
      size += part.length;
    }
    try { await reader.cancel(); } catch { /* already ended */ }
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return buf;
}
