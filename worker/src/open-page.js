// One request for a page that never ends at a host this Zenith does not open (no-open.js).
import { NO_OPEN } from "./no-open.generated.js";
import { urlClosed } from "./no-open.js";

// fetch(url, init) that follows redirects, for a caller that would leave them to the platform. While no host is closed it is
// just that. Else each redirect is followed by hand, so none leads to a closed host.
// -> { r, url } (the answer and the address it came from), or { closed: true }: the address, or one it leads to, is closed.
const MAX_HOPS = 10;
export async function openPageAt(url, init, fetchImpl = fetch) {
  if (!NO_OPEN.hosts.length) { const r = await fetchImpl(url, { ...init, redirect: "follow" }); return { r, url: r.url || url }; }
  let at = String(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (urlClosed(at)) return { closed: true };
    const r = await fetchImpl(at, { ...init, redirect: "manual" });
    const next = [301, 302, 303, 307, 308].includes(r.status) ? r.headers.get("location") : null;
    if (!next) return { r, url: at };
    try { await r.body?.cancel(); } catch { /* nothing to read */ }
    at = new URL(next, at).href;
    if (!/^https?:/.test(at)) break;
  }
  throw new Error("too many redirects");
}
