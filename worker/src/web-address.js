// Which addresses a fetch may name. Pure rules, imports nothing.
// Suffix match on the hostname.
export const NEVER_AUTO = ["fool.com", "roic.ai", "seekingalpha.com", "investing.com", "earningswhispers.com", "statementdog.com"];
export const suffixHit = (host, list) => list.some((d) => host === d || host.endsWith("." + d));
// The hostname of an https: URL, else "" (so ownHost fails).
export function hostOf(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" ? u.hostname.toLowerCase().replace(/\.$/, "") : "";
  } catch { return ""; }
}
export const isSecHost = (h) => h === "sec.gov" || h.endsWith(".sec.gov");
// Hosts no automatic fetch may name: IP literals, localhost, *.local, *.internal.
export function hostRefused(h) {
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
// apply); any other name under it is refused. callPage (a private copy, whose links to that site use the two an hour that
// all copies share): of that site only the page of one call.
const SA_APEX = "stockanalysis.com";
// The two forms such a page has, as the list of a company's calls writes them (transcript-pages.js parseIndex).
const CALL_PAGE = /^\/(?:stocks\/[a-z0-9.-]{1,12}|quote\/[a-z]{2,8}\/[A-Z0-9][A-Z0-9.-]{0,11})\/transcripts\/\d{1,9}-[a-z0-9-]{1,80}\/$/;
export function pasteUrlCheck(raw, { callPage = false } = {}) {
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
  if (callPage && suffixHit(h, [SA_APEX])) {
    const path = u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`;
    if (!CALL_PAGE.test(path)) return { error: `of ${SA_APEX} only the page of one call can be read` };
    return { url: `https://${SA_APEX}${path}` };
  }
  if (u.href.length > PASTE_URL_MAX) return { error: `url over ${PASTE_URL_MAX} characters` };
  return { url: u.href };
}
