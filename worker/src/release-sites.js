// Websites that carry the releases of many companies: wires, portals and the platforms investor pages run on. Such a website
// is nobody's own channel. Imports nothing: the scripts that build a private copy (scripts/copy/release-sites.mjs) and its
// earnings watch (earnings-net.js) read it. The main Zenith's own lists (covered.json channels) are not made with it.
//
// On a platform every company has a subdomain of its own (acme.example-platform.com), which is that company's alone.
export const TENANT_SITES = Object.freeze(["gcs-web.com", "investorroom.com", "q4web.com", "mediaroom.com"]);
export const RELEASE_SITES = Object.freeze([...TENANT_SITES,
  "prnewswire.com", "globenewswire.com", "businesswire.com", "accessnewswire.com", "accesswire.com", "newswire.ca", "newswire.com", "newsfilecorp.com",
  "newmediawire.com", "einpresswire.com", "thenewswire.com", "prweb.com", "prlog.org", "openpr.com", "newsdirect.com", "eqs-news.com", "cision.com",
  "investegate.co.uk", "londonstockexchange.com", "financialcontent.com", "finviz.com", "nasdaq.com", "stocktitan.net", "otcmarkets.com", "stockhouse.com",
  "barchart.com", "yahoo.com", "marketwatch.com", "marketscreener.com", "marketbeat.com", "businessinsider.com", "morningstar.com", "streetinsider.com",
  "benzinga.com", "tipranks.com", "tradingview.com", "gurufocus.com", "zacks.com", "msn.com", "aol.com", "seekingalpha.com", "investing.com", "fool.com",
  "stockanalysis.com", "q4cdn.com", "mziq.com", "b2i.us"]);

const under = (host, list) => list.find((d) => host === d || host.endsWith(`.${d}`)) ?? null;
export const releaseSiteOf = (host) => under(String(host ?? "").toLowerCase().replace(/\.$/, ""), RELEASE_SITES);
// Subdomains that name a part of a website and no company.
export const PLAIN_LABEL = /^(?:www\d*|m|mobile|amp|web|app|apps|api|cdn|static|assets?|img|feeds?|rss|news|newsroom|press|media|ir|investors?|markets?|finance|money|stocks?|quotes?|search|data|blog|en|us|uk|ca)$/;
// A company's own subdomain of a platform.
export function tenantHost(host) {
  const h = String(host ?? "").toLowerCase().replace(/\.$/, ""), site = under(h, TENANT_SITES);
  return Boolean(site) && h !== site && !PLAIN_LABEL.test(h.slice(0, -site.length - 1).split(".").at(-1));
}
