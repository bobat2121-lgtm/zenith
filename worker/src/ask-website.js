// A stop or a mute holds for the website, not for one address of it (ask-apply.js asks before it takes a place). One website has many
// places, a feed, a section, a list page, and each is a source of its own. So a place is not taken while the analyst has stopped or
// muted another source on its website, unless another one there is still followed.
//
// A website is what the finder counts three places on (ask-find.js PER_WEBSITE): the registrable domain. Narrower only where that
// domain is shared by many companies, so that a stop on one of them never holds back another:
//   a host for many   each has its own host there (one.host.example): that host is the website;
//   a press wire, a platform, the Federal Register   all under one host: the address without its general words is the website, so the
//                     page and the feed of one newsroom are one, and two newsrooms are two.
import { registrableDomain } from "./rec-meta.js";
import { WIRE_SERVICES } from "./text-class.js";
import { STOP_KEY, isBuildListed } from "./source-lists.js";
import { mutedSources } from "./tuning.js";

const OWN_HOSTS = new Set(["q4web.com", "gcs-web.com", "mziq.com", "b2i.us", "contentstack.io", "prezly.com", "substack.com", "medium.com", "wordpress.com", "blogspot.com", "tumblr.com", "typepad.com", "beehiiv.com", "ghost.io",
  "github.io", "netlify.app", "vercel.app", "pages.dev", "webflow.io", "wixsite.com", "squarespace.com", "weebly.com", "dot.gov"]);
const SHARED = new Set([...WIRE_SERVICES, "newswire.ca", "mynewsdesk.com", "q4cdn.com", "feedburner.com", "federalregister.gov", "google.com", "youtube.com", "linkedin.com", "facebook.com", "x.com", "twitter.com", "github.com", "reddit.com"]);
// A public suffix that registrableDomain does not know, such as gov.uk: the name before it belongs to the website.
const SUFFIX = /^(?:ac|co|com|edu|go|gob|gouv|gov|govt|ne|net|or|org)\.[a-z]{2}$/;
const GENERAL = /^(?:en|us|en-us|news|newsroom|press|press-?releases?|news-?releases?|media|rss|rss2|feeds?|rssfeeds?|atom|index)$/;

// The website of an address, or null for one without a host (a company's SEC filings).
export function websiteOf(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, ""), domain = registrableDomain(host);
  if (!host.includes(".")) return null;
  if (SUFFIX.test(domain)) return host.split(".").slice(-3).join(".");
  if (OWN_HOSTS.has(domain) && host !== domain) return host;
  if (!OWN_HOSTS.has(domain) && !SHARED.has(domain)) return domain;
  const parts = u.pathname.toLowerCase().split("/").map((p) => p.replace(/\.(?:rss|xml|atom|html?|php|aspx?)$/, "")).filter((p) => p && !GENERAL.test(p));
  const asked = [...u.searchParams].filter(([k]) => k !== "feed" && k !== "order").map(([k, v]) => `${k}=${v}`.toLowerCase()).sort();
  return [domain, ...parts, ...asked].join("/");
}

const PLACE = "json_extract(t.source_json, '$.source.endpoint')";
export const WEBSITE_SQL = Object.freeze({
  // Every added source with the address it was tested at. A request that began anew has other places under the same numbers, so the
  // host is compared. ?1: the request that asks. others: whether another one holds the source.
  added: `SELECT s.source_key AS key, s.state, COALESCE(${PLACE}, 'https://' || s.host || '/') AS endpoint,
      EXISTS (SELECT 1 FROM meta m WHERE m.key = '${STOP_KEY}' || s.source_key) AS mark,
      EXISTS (SELECT 1 FROM source_holders h WHERE h.source_key = s.source_key AND h.released_at IS NULL) AS held,
      EXISTS (SELECT 1 FROM source_holders h WHERE h.source_key = s.source_key AND h.released_at IS NULL AND h.request_id != ?1) AS others
    FROM added_sources s LEFT JOIN ask_tested t ON t.request_id = s.tested_request AND t.n = s.tested_n AND json_extract(t.source_json, '$.host') = s.host`,
  // The places that led to a source, also to one of the copy's own list.
  picked: `SELECT DISTINCT COALESCE(json_extract(p.value, '$.key'), json_extract(p.value, '$.of')) AS key, ${PLACE} AS endpoint
    FROM ask_extend x, json_each(x.answer_json, '$.picks') p JOIN ask_tested t ON t.request_id = x.request_id AND t.n = json_extract(p.value, '$.n') AND json_extract(t.source_json, '$.host') = json_extract(p.value, '$.host')
   WHERE COALESCE(json_extract(p.value, '$.key'), json_extract(p.value, '$.of')) IS NOT NULL`,
  latest: "SELECT url FROM items WHERE source_key = ?1 ORDER BY id DESC LIMIT 20",
  carries: "SELECT DISTINCT source_key AS key FROM items WHERE instr(url, ?1) > 0",
});
const rowsOf = (r) => r?.results || [];

// The build's list has no addresses, so a source of it is placed by its articles: on the website that three in four of its newest ones
// stand on. One that carries many websites, or fewer than three articles, is on none.
async function listedOn(env, keys, site) {
  if (!keys.length || !env.NEWS) return null;
  const read = await env.NEWS.batch(keys.map((k) => env.NEWS.prepare(WEBSITE_SQL.latest).bind(k)));
  return keys.find((_, i) => { const urls = rowsOf(read[i]).map((r) => r.url); return urls.length >= 3 && urls.filter((u) => websiteOf(u) === site).length >= urls.length * 0.75; }) ?? null;
}

// The source that the analyst stopped on a place's website, or null: none, or another one there is still followed. loadAdded first.
// id: the request that asks; key: the place's own source, once the feed has named it: being switched on for this request alone is not
// yet being followed; picks: [{ key, endpoint }] of this request that are not stored yet; places: the addresses of all its places. The
// general page of a shared host holds every newsroom there, so it is no way around a stop on the newsroom of the request's own places;
// for any other company's request it is free.
export async function stoppedOnWebsite(env, endpoint, { id = 0, key = null, picks = [], places = [] } = {}) {
  const site = websiteOf(endpoint), db = env.DB;
  if (!site) return null;
  const within = OWN_HOSTS.has(site) || SHARED.has(site) ? places.map(websiteOf).filter((w) => w?.startsWith(`${site}/`)) : [];
  const [added, stored] = (await db.batch([db.prepare(WEBSITE_SQL.added).bind(id), db.prepare(WEBSITE_SQL.picked)])).map(rowsOf), muted = await mutedSources(db);
  const led = [...stored, ...picks], quiet = [...muted].filter(isBuildListed), on = (list, at) => list.filter((o) => websiteOf(o.endpoint) === at);
  let off = null;
  for (const at of new Set([site, ...within])) {
    off ??= on(added, at).find((a) => muted.has(a.key) || (!isBuildListed(a.key) && a.state === "stopped" && a.mark))?.key ?? on(led, at).find((p) => muted.has(p.key))?.key ?? await listedOn(env, quiet, at);
  }
  if (!off) return null;
  if (on(added, site).some((a) => a.state === "live" && !muted.has(a.key) && (a.key === key ? a.others : a.held))) return null;
  const goes = (k) => isBuildListed(k) && !muted.has(k);
  if (on(led, site).some((p) => goes(p.key))) return null;
  const carry = env.NEWS ? rowsOf(await env.NEWS.prepare(WEBSITE_SQL.carries).bind(site.split("/")[0]).all()).map((r) => r.key).filter(goes) : [];
  return await listedOn(env, carry, site) ? null : off;
}
