// A stop or a mute holds for the website, not for one address of it. One website has many places, a feed, a section, a list page, and
// each is a source of its own. So a place is not taken while the analyst has stopped or muted another source on its website, unless
// another one there is still followed. ask-apply.js asks once the feed has named the place's own source: one that is followed already is
// never refused.
//
// One website is one host, with or without "www.". Two subdomains are two websites, so a host that gives each company or office a
// subdomain needs no list. Where many share one host and differ by the path (SHARED), a website is one address alone: a place that is
// followed wrongly costs one tap, and a company that is held back wrongly loses its news without a word.
import { WIRE_HOSTS as PORTALS } from "./rarity.js"; // the press wires (text-class.js WIRE_SERVICES) and the finance portals
import { WIRE_HOSTS } from "./rec-probes.js";
import { STOP_KEY, isBuildListed } from "./source-lists.js";
import { mutedSources } from "./tuning.js";

const SHARED = [...new Set([...PORTALS, ...WIRE_HOSTS, "cision.com", "prweb.com", "newswire.com", "mynewsdesk.com", "prtimes.jp", "openpr.com", "thenewswire.com", "prlog.org", "newsdirect.com", "dvidshub.net", "stockhouse.com", "asx.com.au", "eqs-news.com", "investegate.co.uk", "londonstockexchange.com", "otcmarkets.com", "q4cdn.com", "mziq.com", "b2i.us", "contentstack.io",
  "feedburner.com", "medium.com", "substack.com", "github.com", "reddit.com", "federalregister.gov", "canada.ca", "gov.uk"])];

// The website of an address, or null for one without a host (a company's SEC filings).
export function websiteOf(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  const host = u.hostname.replace(/\.$/, "").replace(/^www\./, "");
  if (!host.includes(".")) return null;
  return SHARED.some((s) => host === s || host.endsWith(`.${s}`)) ? `${host}${u.pathname.replace(/\/$/, "")}${u.search}` : host;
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
  picked: `SELECT DISTINCT json_extract(p.value, '$.key') AS key, ${PLACE} AS endpoint
    FROM ask_extend x, json_each(x.answer_json, '$.picks') p JOIN ask_tested t ON t.request_id = x.request_id AND t.n = json_extract(p.value, '$.n') AND json_extract(t.source_json, '$.host') = json_extract(p.value, '$.host')
   WHERE json_extract(p.value, '$.key') IS NOT NULL`,
  latest: "SELECT url FROM items WHERE source_key = ?1 ORDER BY id DESC LIMIT 20",
  carries: "SELECT DISTINCT source_key AS key FROM items WHERE instr(url, ?1) > 0",
});
const rowsOf = (r) => r?.results || [];

// The build's list has no addresses, so a source of it is placed by its articles: on the website that three in four of its newest ones
// stand on. One that carries many websites is on none, and neither is one with fewer than three articles: a quiet news search with a
// single article from there says nothing about the website.
const LEAST = 3;
async function listedOn(env, keys, site) {
  if (!keys.length || !env.NEWS) return null;
  const read = await env.NEWS.batch(keys.map((k) => env.NEWS.prepare(WEBSITE_SQL.latest).bind(k)));
  return keys.find((_, i) => { const urls = rowsOf(read[i]).map((r) => r.url); return urls.length >= LEAST && urls.filter((u) => websiteOf(u) === site).length >= urls.length * 0.75; }) ?? null;
}

// The source that the analyst stopped on a place's website, or null: none, or another one there is still followed. loadAdded first.
// id: the request that asks; key: the place's own source, which is neither stopped nor muted. Being switched on for this request alone
// is not yet being followed. picks: [{ key, endpoint }] of this request that are not stored yet.
export async function stoppedOnWebsite(env, endpoint, { id, key, picks = [] }) {
  const site = websiteOf(endpoint), db = env.DB;
  if (!site || isBuildListed(key)) return null;
  const [added, stored] = (await db.batch([db.prepare(WEBSITE_SQL.added).bind(id), db.prepare(WEBSITE_SQL.picked)])).map(rowsOf), muted = await mutedSources(db);
  const here = added.filter((a) => a.key === key || websiteOf(a.endpoint) === site), led = [...stored, ...picks].filter((p) => websiteOf(p.endpoint) === site);
  if (here.some((a) => a.state === "live" && !muted.has(a.key) && (a.key === key ? a.others : a.held))) return null;
  const goes = (k) => isBuildListed(k) && !muted.has(k);
  if (led.some((p) => goes(p.key))) return null;
  const off = here.find((a) => muted.has(a.key) || (!isBuildListed(a.key) && a.state === "stopped" && a.mark))?.key ?? led.find((p) => muted.has(p.key))?.key ?? await listedOn(env, [...muted].filter(isBuildListed), site);
  if (!off) return null;
  const carry = env.NEWS ? rowsOf(await env.NEWS.prepare(WEBSITE_SQL.carries).bind(site.split("/")[0]).all()).map((r) => r.key).filter(goes) : [];
  return await listedOn(env, carry, site) ? null : off;
}
