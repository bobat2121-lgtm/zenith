// Registrable domains, shared by scripts/sync-covered.mjs (the covered.json
// channels catalog) and the Worker. No imports, so both can load it.

// Second-level labels that sit under a two-letter country code (example.co.uk).
const COUNTRY_SECOND_LEVEL = new Set(["co", "com", "gov", "ac", "or", "ne", "org", "net"]);

// The registrable domain of a host: its last two labels, lower-cased, or its
// last three when the second-last label is one of COUNTRY_SECOND_LEVEL and the
// last is a two-letter country code. ir.example.com -> example.com;
// news.example.co.uk -> example.co.uk; www.gov.uk -> www.gov.uk (government
// hosts are classed before this is consulted, so that case does not matter).
export function regDomain(host) {
  const labels = String(host ?? "").trim().toLowerCase().replace(/\.+$/, "").split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const [second, last] = labels.slice(-2);
  const n = /^[a-z]{2}$/.test(last) && COUNTRY_SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-n).join(".");
}

// The lower-cased host of a URL, "" when it is not a URL.
export function hostOf(url) {
  try { return new URL(String(url ?? "")).hostname.toLowerCase(); } catch { return ""; }
}

// Whether an address lies in a place that is less than a whole domain: one host ("acme.example.com"), or a path on one
// ("example.com/acme/"). False for a registrable domain, which is compared as it is.
export function inPlace(url, place) {
  const at = String(place ?? "").indexOf("/"), host = at < 0 ? String(place ?? "") : place.slice(0, at);
  if (!host || (at < 0 && regDomain(host) === host)) return false;
  const h = hostOf(url);
  if (h !== host && !(at < 0 && h.endsWith(`.${host}`))) return false;
  return at < 0 || new URL(url).pathname.startsWith(place.slice(at));
}

// Hosts that serve other people's sites: their names say nothing to a person.
const CLOUD_HOST = /(?:^|\.)(?:amazonaws\.com|elastic-cloud\.com|contentstack\.io|cloudfront\.net|windows\.net|azurewebsites\.net|workers\.dev)$/;
// A source's address as a person reads it: "example.com/newsroom", without www and without a query. Only the host when the
// rest says nothing to a person (a query, a data file, a very long path). null when it is no public web address, or a cloud
// provider's.
export function placeOf(url) {
  const s = String(url ?? "").trim();
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, ""), path = u.pathname.replace(/\/+$/, "");
  if (!/^https?:$/.test(u.protocol) || !host.includes(".") || CLOUD_HOST.test(host)) return null;
  return u.search || path.length > 40 || /\.(?:xml|json|php|aspx?|txt|csv|js)$/i.test(path) ? host : host + path;
}
