// Finds the places where a sent article could be followed from, and has each one read once. Called by the tick's search
// (ask-extend.js), with ASK_EXTEND on only. It asks nothing of Claude and switches no source on.
//
//   findPlaces   from the article's own page to at most PLACES_MAX places, at most PER_WEBSITE on one website, in this order:
//                  original   where a syndicated copy came from
//                  sec        a listed company's SEC filings (only with sec: true, and only filers the caller names)
//                  federal    the Federal Register's documents of the agency the story is about
//                  search     the site's own search as a feed
//                  section    the feed of the article's tag or section
//                  site       the site's feed; never a comment feed, never one on another website
//                  list       the list pages above the article's address
//                  company    the news page of a company in the article
//   testPlaces   has the feed read each place once (FEED.test) and keeps what it found in ask_tested, one row per place. A
//                place that could not be read yet is asked again later; one that cannot be read, once a week.
//   findStep     both, a little at a time: one call per tick until its answer is no longer "finding".
//   linksOn, placeAt, tryPlace   for a request that is with a grading session: the links of the sent page, and one of them read as a place.
//   readAgain    for a place without dates, shortly before it is switched on: whether its addresses hold still.
//
// What goes into an address: names of companies on file, and words that stand on the article's own public page. A text
// that was pasted or came as a file gives names only, because an address stands in a website's log. The words kept beside a place
// (words_json) stay in the copy and may come from the whole text and the reasons.
//
// robots.txt is asked about every address, redirects included, and read once per call, as is each page. The feed's own
// reader does not ask and follows redirects anywhere, so each place is opened here before it is taken. One that leads to an
// address robots.txt closes, or to another website, is refused; else the feed gets the address it ends at. What a website
// changes after that is not seen here.
import AUX from "./aux-sources.json";
import { COVERED_NAMES } from "./rubric.generated.js";
import { dedupeKey, nowIso } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { entityFor } from "./ask.js";
import { keptShut } from "./closed-address.js";
import { SA_HOST, decodeEntities } from "./earnings-sources.js";
import { registrableDomain, safeHttpsUrl } from "./rec-meta.js";
import { WIRE_HOSTS, feedUrl, probeFetch, robotsAllows } from "./rec-probes.js";
import { canonUrl, shortAddress } from "./story.js";
import { formOf, termsOf } from "./terms.js";

export const PLACES_MAX = 8;
export const PER_WEBSITE = 3;
export const NUMBERS_MAX = 99;       // the places of one request, ever: at the feed place n of request r is r * 100 + n
export const PAGES_MAX = 30;         // requests for pages and places in one findPlaces, redirects counted, robots.txt files aside
export const POSTS_MAX = 100;
export const POST_TEXT_CHARS = 2000;
export const WORDS_MAX = 40;
export const BUSY_A_DAY = 20;        // more posts a day than this is a busy place
export const ENDPOINT_CHARS = 2000;  // a longer address is no place
// What one place may fill of its row: the database refuses a row over 2 MB, and a request whose row is refused would never
// end. The rest of the row (headlines, words, the place) adds at most 0.3 MB.
export const POSTS_BYTES = 900_000;
const ADDRESSES_MAX = 1000;          // each at most ADDRESS_BYTES long (story.js); the pool gives 500
const CONFIG_BYTES = 10_000;
const TITLE_CHARS = 300, NAME_CHARS = 80, DATE_CHARS = 40;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const WEEK_MS = 7 * DAY;
const TEST_MS = 50_000;              // the feed gives up after 45 seconds
export const STEP_MS = 60_000;       // no new test starts later than this in one call

// --- Reading, with robots.txt -----------------------------------------------------------------------------------------
// -> { visit(url), page(url) }. Every answer is kept for as long as the reader is.
//   visit   where an address leads: { status, url, html }, url being the last address. status: "ok"; "http" or "error", it
//           gives no page now; "robots", it or an address it leads to is closed; "redirect", it leads where nobody can
//           follow, or it is a page that is never opened (closed-address.js); "budget", PAGES_MAX is used up.
//   page    { url, html } of a page that can be read, or null.
// env: for that rule, asked about every address before a request, robots.txt's own redirects included.
export function politeReader({ env, fetchImpl = fetch } = {}) {
  const robots = new Map(), steps = new Map(), closed = keptShut(env);
  let left = PAGES_MAX;
  // robots.txt of a host: its text, "" when it has none, null when it closes the host or cannot be read now.
  const robotsOf = (host) => {
    if (!robots.has(host)) {
      robots.set(host, (async () => {
        const own = (u) => (registrableDomain(u.hostname) === registrableDomain(host) ? null : "off_domain");
        const r = await probeFetch(`https://${host}/robots.txt`, { accept: "text/plain,*/*", hop: own, closed, fetchImpl });
        if (r.status === "ok") return r.body;
        return r.status === "http" && r.http >= 400 && r.http < 500 && ![401, 403, 429].includes(r.http) ? "" : null;
      })());
    }
    return robots.get(host);
  };
  const allows = async (url) => {
    const u = safeHttpsUrl(url);
    // The website of the call transcripts is read by the earnings reader alone, a few pages an hour: more would close it to every Zenith.
    if (!u || registrableDomain(u.hostname) === SA_HOST) return false;
    const text = await robotsOf(u.hostname);
    return text !== null && robotsAllows(text, u.pathname + u.search);
  };
  // One request. A redirect stops here first, so its own robots.txt is asked before it is followed: { next }.
  async function step(at) {
    if (await closed(at)) return { status: "redirect", url: at };
    if (!await allows(at)) return { status: "robots", url: at };
    if (left <= 0) return { status: "budget", url: at };
    left--;
    let next = null;
    const r = await probeFetch(at, { fetchImpl, hop: (u) => (u.href === at ? null : ((next = u.href), "redirect")) });
    return next ? { next } : { status: r.status === "refused" ? "redirect" : r.status, url: at, html: r.status === "ok" ? r.body : "" };
  }
  async function visit(url) {
    let at = new URL(url).href;
    for (let turn = 0; turn < 4; turn++) {
      if (!steps.has(at)) steps.set(at, step(at));
      const r = await steps.get(at);
      if (!r.next) return r;
      at = r.next;
    }
    return { status: "redirect", url: at };
  }
  return { visit, page: async (url) => { const r = await visit(url); return r.status === "ok" ? { url: r.url, html: r.html } : null; } };
}

// --- What a page says about itself --------------------------------------------------------------------------------------
const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag); return m ? decodeEntities(m[1] ?? m[2] ?? m[3]).trim() : ""; };
const tagsOf = (html, name) => String(html ?? "").match(new RegExp(`<${name}\\b[^>]{0,2000}>`, "gi")) ?? [];
const metaOf = (html, prop) => { const t = tagsOf(html, "meta").find((x) => [attr(x, "property"), attr(x, "name")].some((v) => v.toLowerCase() === prop)); return t ? attr(t, "content") : ""; };
const canonicalOf = (html) => { const t = tagsOf(html, "link").find((x) => attr(x, "rel").toLowerCase() === "canonical"); return t ? attr(t, "href") : ""; };
// Its headline, without the site's name that often ends it ("Headline | Site").
const titleOf = (html) => (metaOf(html, "og:title") || decodeEntities(/<title[^>]*>([^<]{1,400})/i.exec(String(html ?? ""))?.[1] ?? "").trim()).replace(/(\S)\s+[|\u2013\u2014-]\s+[^|\u2013\u2014]{1,60}$/u, "$1");
// A feed of readers' comments, by its title or its address. The word in the languages blogs are kept in, but not
// "commentary", which is a section; and in an address the number of one article (?p=12&feed=rss2).
const isComments = (text) => /\bcomment(?!ary\b|aries\b|at)|\b(?:komment|koment|coment|reacties)|\u30b3\u30e1\u30f3\u30c8/i.test(text);
const isCommentFeed = (address, title) => isComments(title) || isComments(address) || [...new URL(address).searchParams].some(([k, v]) => /^withcomments$/i.test(k) || (/^(?:p|page_id)$/i.test(k) && /^\d+$/.test(v)));
const site = (host) => registrableDomain(host);
const known = (list, host) => list.includes(site(host)) || list.includes(String(host).toLowerCase());
const bare = (text) => String(text ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
// Whether a website is a company's own: its domain is the company's name, with or without the legal ending, or the name's
// first word. A domain that only holds the name is somebody else's. said: what the website calls itself (og:site_name), if
// that is known, whole or one part of it ("Name | What we do"); another name than the company's means it is not the company's.
const isOwnSite = (host, company, said = "") => {
  const names = new Set();
  for (const name of company.names) {
    const key = dedupeKey(name), first = key.split(" ")[0];
    if (bare(key).length < 3) continue;
    names.add(bare(key)).add(bare(name.replace(/\s*\([^()]*\)$/, "")));
    if (first.length >= 4) names.add(bare(first));
  }
  names.delete("");
  if (!names.has(bare(site(host).split(".")[0]))) return false;
  const own = String(said).replace(/[\s|:\u2013\u2014-]+(?:newsroom|investor relations|official (?:web)?site)$/i, "");
  const its = (name) => names.has(bare(name)) || names.has(bare(dedupeKey(name))) || bare(name) === bare(site(host));
  return !own || its(own) || own.split(/\s*[|\u00b7\u2022]\s*|\s+[\u2013\u2014-]\s+|:\s+/).some((part) => bare(part) && its(part));
};
const isGov = (host) => /\.(?:gov|mil)$/i.test(host);

// The feeds a page names: { url, title }, without comment feeds and without any on another website.
export function feedsOf({ url, html }) {
  const out = [];
  for (const t of tagsOf(html, "link")) {
    if (!/\balternate\b/i.test(attr(t, "rel")) || !/^application\/(?:rss|atom)\+xml/i.test(attr(t, "type"))) continue;
    const title = attr(t, "title"), at = feedUrl(attr(t, "href"), url);
    if (!at.url || isCommentFeed(at.url, title) || out.some((f) => f.url === at.url)) continue;
    out.push({ url: at.url, title });
  }
  return out;
}
// The links of a page: { url, text, tag }, absolute and https.
function linksOf({ url, html }) {
  const out = [];
  for (const m of String(html ?? "").matchAll(/(<a\b[^>]{0,2000}>)([^<]{0,200})/gi)) {
    const u = safeHttpsUrl(attr(m[1], "href"), url);
    if (u) out.push({ url: u, text: decodeEntities(m[2]).trim(), tag: /\btag\b/i.test(attr(m[1], "rel")) });
    if (out.length >= 2000) break;
  }
  return out;
}

// The folders and the last part of an article's address, without what only says how it is shown: /amp, /page/2, or a bare
// number after the headline of a dated address.
function partsOf(u) {
  const parts = u.pathname.split("/").filter(Boolean);
  while (parts.length > 1) {
    const last = parts.at(-1), before = parts.at(-2);
    if (/^amp$/i.test(last)) parts.pop();
    else if (/^\d{1,3}$/.test(last) && /^page$/i.test(before) && parts.length > 2) parts.splice(-2);
    else if (/^\d{1,2}$/.test(last) && !DATED.test(before) && parts.some((p) => /^(?:19|20)\d\d$/.test(p))) parts.pop();
    else break;
  }
  return parts;
}
// The address a page gives as its own, when that is on the same website, else the one it was read at.
function ownAddress({ url, html }) {
  const here = new URL(url), named = safeHttpsUrl(canonicalOf(html), url);
  return named && site(named.hostname) === site(here.hostname) && named.pathname.length > 1 ? named : here;
}

// Where a syndicated copy came from: its canonical address on another website, or the link after "originally published".
export function originalOf({ url, html }) {
  const here = site(new URL(url).hostname), elsewhere = (href) => { const u = safeHttpsUrl(href, url); return u && site(u.hostname) !== here && u.pathname.length > 1 ? u.href : null; };
  const named = elsewhere(canonicalOf(html));
  if (named) return named;
  const at = /(?:originally (?:published|appeared|posted)|first (?:published|appeared)|this (?:article|story) (?:first )?appeared)[^<]{0,80}((?:<(?!a\b)[^>]{0,200}>[^<]{0,80}){0,4}<a\b[^>]{0,2000}>)/i.exec(String(html ?? ""));
  return at ? elsewhere(attr(tagsOf(at[1], "a")[0] ?? "", "href")) : null;
}

// --- Names and words ----------------------------------------------------------------------------------------------------
const SUFFIX = /[,\s]+(?:inc|incorporated|corp|corporation|co|company|ltd|limited|llc|plc|holdings|group|ag|sa|nv)\.?$/i;
export function shortName(name) {
  let s = String(name ?? "").replace(/\s*\([^()]*\)$/, "").trim();
  for (let prev = null; prev !== s;) { prev = s; s = s.replace(SUFFIX, "").trim(); }
  return s || String(name ?? "").trim();
}
const holds = (text, name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text);
// The companies on file that a text names, as they are written there, the most mentioned first:
// { name, names (as on file), ticker or null, entity, status }.
export function companiesIn(text) {
  const out = new Map(), t = String(text ?? "");
  const put = (name, more) => {
    const short = shortName(name), key = short.toLowerCase();
    if (out.has(key)) { if (out.get(key).entity === more.entity) out.get(key).names.push(name); }
    else if (short.length >= 3 && holds(t, short)) out.set(key, { name: short, names: [name], ...more });
  };
  for (const [ticker, names] of Object.entries(COVERED_NAMES ?? {})) for (const n of names ?? []) put(n, { ticker, entity: ticker.toLowerCase(), status: "public" });
  for (const s of Object.values(AUX.sources)) if (!s.coverage_subject && (s.status === "public" || s.status === "private")) put(s.name, { ticker: null, entity: s.entity, status: s.status });
  const times = (c) => t.split(c.name).length;
  return [...out.values()].sort((a, b) => times(b) - times(a));
}

const COMMON = new Set(("about above after again against ahead also amid among another around away back because been before behind being below between both build builds built business came come comes company could "
  + "deal does down during each early even every first five four from gets give goes going good have help here high hits home hour into just know large last late later launch launches less like long look made make makes "
  + "many more most much must named near need never news next only open opens other over part past plan plans report reports right said same says second seen sets show shows since six some still such take takes than that "
  + "their them then there these they this those three through time today told took under until update very want week well were what when where which while will with within without work would year years your").split(" "));
const wordsIn = (text) => String(text ?? "").match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu) ?? [];
const useful = (w) => (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(w) ? w.length >= 2 : (w.length >= 4 || /^[A-Z0-9-]{3,}$/.test(w)) && !/^\d+$/.test(w) && !COMMON.has(w.toLowerCase()));
// Whether a word or phrase says nothing by itself: every word of it is a common one. Capitals make no difference, because they make
// none when an article is searched for it.
const SMALL = new Set(("a all am an and any are as at be but by can day did do few for get got had has he her him his how i if in is it its let may me my new no nor not now of off old on one or our out own per put say see set she so than the to too two up us use via was way we who why yet you").split(" "));
export const saysNothing = (phrase) => { const words = formOf(phrase).trim().split(" ").filter(Boolean); return words.length > 0 && words.every((w) => SMALL.has(w) || COMMON.has(w)); };
// The words of a headline that say most about the article: the ones its text comes back to, longest first among equals.
export function titleWords(title, text) {
  const form = formOf(text), times = (w) => form.split(formOf(w)).length - 1;
  return [...new Set(wordsIn(title).filter(useful))].map((w) => ({ w, n: times(w) })).sort((a, b) => b.n - a.n || b.w.length - a.w.length).map((x) => x.w);
}
// Words that catch the article itself, tested on its whole text: names on file, the headline's words and pairs of them,
// and what the reasons name. How many posts of a place hold each one is counted by countWords.
export function wordsFor({ title, text, reasons = "" }) {
  const all = `${title ?? ""}\n${text ?? ""}`, out = new Map();
  const pairs = (t) => { const w = wordsIn(t); return w.slice(1).flatMap((b, i) => (useful(w[i]) && useful(b) ? [`${w[i]} ${b}`] : [])); };
  const list = [...companiesIn(`${all}\n${reasons}`).map((c) => c.name), ...pairs(title), ...titleWords(title, all), ...pairs(reasons), ...wordsIn(reasons).filter(useful)];
  for (const w of list) {
    const key = formOf(w);
    if (out.has(key) || w.length > 80 || !termsOf(JSON.stringify([w]))?.({ title, body: text })) continue;
    out.set(key, w);
    if (out.size >= WORDS_MAX) break;
  }
  return [...out.values()];
}
// [{ word, posts }], the word that hits the fewest posts first.
export function countWords(words, posts) {
  return words.map((word) => { const test = termsOf(JSON.stringify([word])); return { word, posts: posts.filter((p) => test({ title: p.title, body: p.text })).length }; })
    .sort((a, b) => a.posts - b.posts);
}

// --- The places ---------------------------------------------------------------------------------------------------------
// Agencies as the Federal Register names them: [slug, its name in a text, its website].
const AGENCIES = [
  ["federal-aviation-administration", "Federal Aviation Administration", "faa.gov"], ["federal-communications-commission", "Federal Communications Commission", "fcc.gov"],
  ["national-highway-traffic-safety-administration", "National Highway Traffic Safety Administration", "nhtsa.gov"], ["federal-motor-carrier-safety-administration", "Federal Motor Carrier Safety Administration", "fmcsa.dot.gov"],
  ["federal-railroad-administration", "Federal Railroad Administration", "railroads.dot.gov"], ["federal-transit-administration", "Federal Transit Administration", "transit.dot.gov"],
  ["industry-and-security-bureau", "Bureau of Industry and Security", "bis.gov"], ["international-trade-commission", "International Trade Commission", "usitc.gov"],
  ["international-trade-administration", "International Trade Administration", "trade.gov"], ["trade-representative-office-of-united-states", "Trade Representative", "ustr.gov"],
  ["u-s-customs-and-border-protection", "Customs and Border Protection", "cbp.gov"], ["transportation-security-administration", "Transportation Security Administration", "tsa.gov"],
  ["national-aeronautics-and-space-administration", "National Aeronautics and Space Administration", "nasa.gov"], ["nuclear-regulatory-commission", "Nuclear Regulatory Commission", "nrc.gov"],
  ["federal-trade-commission", "Federal Trade Commission", "ftc.gov"], ["securities-and-exchange-commission", "Securities and Exchange Commission", "sec.gov"],
  ["food-and-drug-administration", "Food and Drug Administration", "fda.gov"], ["environmental-protection-agency", "Environmental Protection Agency", "epa.gov"],
  ["patent-and-trademark-office", "Patent and Trademark Office", "uspto.gov"], ["coast-guard", "Coast Guard", "uscg.mil"], ["postal-service", "Postal Service", "usps.com"],
  ["transportation-department", "Department of Transportation", "transportation.gov"], ["commerce-department", "Department of Commerce", "commerce.gov"], ["energy-department", "Department of Energy", "energy.gov"],
  ["homeland-security-department", "Department of Homeland Security", "dhs.gov"], ["defense-department", "Department of Defense", "defense.gov"], ["army-department", "Department of the Army", "army.mil"],
  ["navy-department", "Department of the Navy", "navy.mil"], ["air-force-department", "Department of the Air Force", "af.mil"], ["labor-department", "Department of Labor", "dol.gov"],
  ["state-department", "Department of State", "state.gov"], ["treasury-department", "Department of the Treasury", "treasury.gov"],
];
const onHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const FEDERAL = "https://www.federalregister.gov/api/v1/documents.rss";
const isWordpress = (html) => /\/wp-(?:content|includes|json)\//.test(String(html ?? ""));
// A folder that is a year, a month or a day. Whole words only: /markets/ and /marine/ are sections.
const DATED = /^(?:\d{1,4}|\d{1,2}(?:st|nd|rd|th)|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;
const NEWS_PATH = /\/(?:news|newsroom|press|press-releases?|news-releases?|media(?:-center|-room)?|announcements?|investors?\/news)(?:\/|$)/i;

// Whose website a page is: a company on file, an agency, or a publisher. companies: those the article names.
// A publisher is known by its host, never by what its page calls itself: any page can call itself a company on file, and its articles
// would then stand under that company and hide the company's own (story.js). One that does is shown by its host as well.
const hostKey = (host) => host.replace(/^www\./, "").replace(/[^a-z0-9]+/gi, "_").toLowerCase().slice(0, 60);
const plainName = (name) => dedupeKey(shortName(name));
const isCompanyName = (name) => {
  const its = plainName(name), is = (n) => its !== "" && plainName(n) === its;
  return Object.entries(COVERED_NAMES ?? {}).some(([ticker, names]) => [ticker, ...(names ?? [])].some(is)) || Object.values(AUX.sources).some((s) => !s.coverage_subject && s.status !== "media" && is(s.name));
};
function ownerOf(host, html, companies) {
  const named = metaOf(html, "og:site_name"), said = named || host.replace(/^www\./, "");
  const company = companies.find((c) => isOwnSite(host, c, named));
  if (company) return { name: company.name, entity: company.entity, status_label: company.status, lane: company.ticker ? "aux_fast" : "aux_public" };
  if (isGov(host)) { const agency = AGENCIES.find(([, , domain]) => onHost(host, domain))?.[1] ?? said; return { name: agency, entity: entityFor(agency).entity_key, status_label: "program", lane: "program", official: 1 }; }
  return { name: isCompanyName(said) ? host.replace(/^www\./, "") : said, entity: hostKey(host), status_label: "media", lane: "aux_public" };
}

// article: { url or null, title, text }.
// options: env, for the pages that are never opened; fetchImpl; sec with filers [{ name, cik }], companies the text names whose SEC number is known.
// -> { places: [{ step, source, host, status_label, official }], refused: [{ endpoint, why }] }
// why: robots, redirect or budget, as in politeReader, other_website or too_long.
export async function findPlaces(article, { env, fetchImpl = fetch, sec = false, filers = [] } = {}) {
  const reader = politeReader({ env, fetchImpl }), places = [], refused = [], perSite = new Map();
  const start = article.url ? safeHttpsUrl(article.url) : null;
  const page = start && !article.closed ? await reader.page(start.href) : null;
  const text = `${article.title ?? ""}\n${article.text ?? ""}`, companies = companiesIn(text);
  // What may stand in an address besides names: only words that the public page holds itself.
  const publicWords = page ? titleWords(titleOf(page.html), text) : [];
  const asked = companies[0]?.name ?? publicWords[0] ?? null;

  // prefixAt: for a list page, how the links to its articles begin, from the address the page ends at.
  // -> "ok": the place is on the list and gives a page now; "later": on the list, but it gave none; null: not on it.
  const put = async (step, { adapter = "rss", endpoint, config = {}, prefixAt = null, name, entity, lane, status_label, official = 0 }) => {
    const has = () => places.some((p) => p.source.endpoint === endpoint && p.source.adapter === adapter && adapter !== "edgar");
    if (has()) return "ok";
    if (places.length >= PLACES_MAX) return null;
    let gave = "ok";
    let host = adapter === "edgar" ? null : new URL(endpoint).hostname;
    const website = host ? site(host) : `sec ${config.cik}`;
    if ((perSite.get(website) ?? 0) >= PER_WEBSITE) return null;
    if (host) {
      // A place that gives no page now is taken all the same: the feed reads it, and asks again later.
      const { status, url } = await reader.visit(endpoint), at = new URL(url);
      const why = ["robots", "redirect", "budget"].includes(status) ? status : site(at.hostname) !== website ? "other_website" : at.href.length > ENDPOINT_CHARS ? "too_long" : null;
      if (why) { refused.push({ endpoint, why }); return null; }
      if (status !== "ok") gave = "later";
      at.hash = "";
      endpoint = at.href;
      host = at.hostname;
      if (has()) return gave;
      if (prefixAt) config = { ...config, linkPrefix: prefixAt(at) };
    }
    perSite.set(website, (perSite.get(website) ?? 0) + 1);
    places.push({ step, host, status_label, official, source: { adapter, endpoint, config, name: String(name).slice(0, NAME_CHARS), entity, ticker: null, lane } });
    return gave;
  };

  // Search, section, site and list of one website. step: what they are called instead (original).
  const website = async (at, step = null) => {
    const u = new URL(at.url), front = `${u.origin}/`;
    // The front page, unless it leads to another website.
    const frontPage = async () => { const home = await reader.page(front); return home && site(new URL(home.url).hostname) === site(u.hostname) ? home : null; };
    const html = at.html || ((await frontPage())?.html ?? ""), owner = ownerOf(u.hostname, html, companies), wordpress = isWordpress(html);
    const own = ownAddress(at), parts = partsOf(own);
    // A feed under the article's own address holds what readers wrote about it.
    const under = [parts, partsOf(u)].filter((p) => p.length).map((p) => `/${p.join("/")}/`);
    const feeds = feedsOf(at).filter((f) => !under.some((path) => new URL(f.url).pathname.startsWith(path)));
    if (wordpress && asked) await put(step ?? "search", { ...owner, lane: "aux_public", endpoint: `${u.origin}/?s=${encodeURIComponent(asked)}&feed=rss2` });
    // A section's feed has the section's name in its address, as the article has; or the page links its own tags.
    const segments = parts.slice(0, -1).filter((s) => !DATED.test(s));
    const bySection = feeds.filter((f) => segments.some((s) => new URL(f.url).pathname.split("/").includes(s)));
    if (bySection.length) await put(step ?? "section", { ...owner, endpoint: bySection[0].url });
    else if (wordpress) {
      const topics = linksOf(at).filter((l) => site(l.url.hostname) === site(u.hostname) && /\/(?:tag|category|topics?)\/[^/]+\/?$/.test(l.url.pathname));
      const fits = (l) => (companies.some((c) => formOf(l.text) === formOf(c.name)) ? 2 : 0) + (l.text && formOf(text).includes(formOf(l.text)) ? 1 : 0) + (l.tag ? 0.5 : 0);
      const best = topics.map((l) => ({ l, n: fits(l) })).filter((x) => x.n >= 1).sort((a, b) => b.n - a.n)[0]?.l;
      if (best) await put(step ?? "section", { ...owner, endpoint: `${best.url.origin}${best.url.pathname.replace(/\/?$/, "/")}feed/` });
    }
    let general = feeds.filter((f) => !bySection.includes(f));
    if (!general.length && !bySection.length) {
      const home = at.url === front ? null : await frontPage();
      general = home ? feedsOf(home) : [];
      if (!general.length && wordpress) general = [{ url: `${u.origin}/feed/` }];
    }
    if (general.length) await put(step ?? "site", { ...owner, endpoint: general[0].url });
    await lists(own.origin, parts.slice(0, -1), owner, step);
  };
  const lists = async (origin, folders, owner, step) => {
    for (let n = 0; n < 2; n++) {
      while (folders.length && DATED.test(folders.at(-1))) folders.pop();
      if (!folders.length) return;
      const path = `/${folders.join("/")}/`;
      await put(step ?? "list", { ...owner, adapter: "html", endpoint: `${origin}${path}`, prefixAt: (at) => `${at.origin}${path}` });
      folders.pop();
    }
  };

  if (page) {
    const from = originalOf(page), original = from ? await reader.page(from) : null;
    if (original) await website(original, "original");
  }
  if (sec) for (const f of filers) if (companies.some((c) => formOf(c.name) === formOf(shortName(f.name)))) {
    await put("sec", { adapter: "edgar", endpoint: "", config: { cik: String(f.cik) }, name: f.name, entity: entityFor(f.name).entity_key, lane: "aux_public", status_label: "public" });
  }
  // The agency goes into an address, so it is one that the public page names.
  const agency = page ? AGENCIES.find(([, , domain]) => onHost(new URL(page.url).hostname, domain)) ?? AGENCIES.find(([, name]) => holds(decodeEntities(page.html), name)) : null;
  if (agency) {
    const [slug, name] = agency, word = companies.length ? `&conditions%5Bterm%5D=${encodeURIComponent(`"${companies[0].name}"`)}` : "";
    await put("federal", { endpoint: `${FEDERAL}?conditions%5Bagencies%5D%5B%5D=${slug}${word}&order=newest`, name: `${name} notices`, entity: entityFor(name).entity_key, status_label: "program", official: 1, lane: "aux_public" });
  }
  if (start) await website(page ?? { url: start.href, html: "" });

  const linked = page ? linksOf(page).map((l) => l.url.hostname) : [];
  for (const c of companies) {
    if (places.length >= PLACES_MAX) break;
    const host = linked.find((h) => !known(WIRE_HOSTS, h) && site(h) !== site(new URL(page.url).hostname) && isOwnSite(h, c));
    const home = host ? await reader.page(`https://${host}/`) : null, there = home ? new URL(home.url).hostname : null;
    if (!home || !isOwnSite(there, c, metaOf(home.html, "og:site_name"))) continue;
    const owner = { name: c.name, entity: c.entity, status_label: c.status, lane: c.ticker ? "aux_fast" : "aux_public" }, feeds = feedsOf(home);
    const press = linksOf(home).find((l) => site(l.url.hostname) === site(there) && NEWS_PATH.test(l.url.pathname))?.url;
    // The press page also when the feed is refused, or gives nothing now: then either may be the one that can be read.
    if (feeds.length && await put("company", { ...owner, endpoint: feeds[0].url }) === "ok") continue;
    if (press) await put("company", { ...owner, adapter: "html", endpoint: press.href, prefixAt: (at) => `${at.origin}${(at.pathname.length > 1 ? at : press).pathname.replace(/\/?$/, "/")}` });
  }
  return { places, refused };
}

// --- The test-read ------------------------------------------------------------------------------------------------------
export const TESTED_SQL = Object.freeze({
  rows: "SELECT n, source_json, result, reason, tries, posts_a_day, title_only, has_article, tested_at, next_at FROM ask_tested WHERE request_id = ?1 ORDER BY n",
  used: "SELECT pick_no FROM ask_extend WHERE request_id = ?1",
  keep: "UPDATE ask_extend SET pick_no = MAX(COALESCE(pick_no, 0), ?2) WHERE request_id = ?1",
  drop: "DELETE FROM ask_tested WHERE request_id = ?1 AND n IN (SELECT value FROM json_each(?2))",
  // A link a session asked for.
  tryOne: `INSERT INTO ask_tested (request_id, n, source_json, result, next_at)
    SELECT ?1, MAX(COALESCE((SELECT MAX(n) FROM ask_tested WHERE request_id = ?1), 0), COALESCE((SELECT pick_no FROM ask_extend WHERE request_id = ?1), 0)) + 1, ?2, 'wait', ?3
     WHERE MAX(COALESCE((SELECT MAX(n) FROM ask_tested WHERE request_id = ?1), 0), COALESCE((SELECT pick_no FROM ask_extend WHERE request_id = ?1), 0)) < ?4 RETURNING n`,
  add: "INSERT INTO ask_tested (request_id, n, source_json, result, next_at) VALUES (?1, ?2, ?3, 'wait', ?4)",
  // The addresses are those of the first good read, also after a later one. A place given up on starts anew.
  // A request that was cancelled, or whose search was closed, while its place was read keeps no posts.
  good: `UPDATE ask_tested SET result = 'ok', reason = NULL, tries = tries + 1, source_json = ?3, posts_a_day = ?4, title_only = ?5, has_article = ?6, words_json = ?7, headlines_json = ?8,
    items_json = CASE WHEN EXISTS (SELECT 1 FROM ask_requests WHERE id = ?1 AND cancelled_at IS NOT NULL) OR EXISTS (SELECT 1 FROM ask_extend WHERE request_id = ?1 AND state = 'undone') THEN NULL ELSE ?9 END,
    addresses_json = CASE WHEN result = 'failed' THEN ?10 ELSE COALESCE(addresses_json, ?10) END, tested_at = ?11, next_at = NULL WHERE request_id = ?1 AND n = ?2`,
  notYet: "UPDATE ask_tested SET result = ?3, reason = ?4, tries = tries + 1, tested_at = ?5, next_at = ?6 WHERE request_id = ?1 AND n = ?2",
});

// What the feed says of a place: { ok, items, reader, addresses } | { wait: "wait" | "hold" } | { failed: reason }.
async function askTest(env, source) {
  let timer, a;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), TEST_MS); });
    a = await Promise.race([env.FEED.test({ token: env.FEED_TOKEN, source }), late]);
  } catch { a = null; } finally { clearTimeout(timer); }
  if (a?.result === "ok" && Array.isArray(a.items)) return { ok: true, items: a.items, reader: a.reader, addresses: a.addresses };
  if (a?.result === "refused") return { failed: String(a.reason || "needs_review") };
  return { wait: a?.result === "wait" ? "wait" : "hold" };
}
// When a place that was not read is asked again, by how often it has been: "wait" is over in a minute as a rule; a feed
// that holds or cannot be reached is asked every ten minutes for an hour, then hourly.
const WAITS_MAX = 10;
const againAfter = (why, tries) => (why === "wait" && tries < WAITS_MAX ? MIN : tries < (why === "wait" ? 16 : 6) ? 10 * MIN : HOUR);

const timeOf = (v) => { const t = Date.parse(v ?? ""); return Number.isFinite(t) ? t : null; };
// Posts a day from their dates: those of the last 30 days, or since the oldest when the list is shorter. null without dates.
export function postsADay(items, now) {
  const at = items.map((i) => timeOf(i.date)).filter((t) => t !== null && t <= now + DAY);
  if (!at.length) return null;
  const from = Math.max(Math.min(...at), now - 30 * DAY), days = Math.max((now - from) / DAY, 1 / 24);
  return Math.round((at.filter((t) => t >= from).length / days) * 100) / 100;
}
// Every address of a read, none left out: a later poll takes one that is missing here for news (added-upkeep.js).
const addressesOf = (read) => Promise.all([...new Set((Array.isArray(read.addresses) && read.addresses.length ? read.addresses : read.items.map((i) => i.url)).map(String))].slice(0, ADDRESSES_MAX).map(shortAddress));
const bytesOf = (s) => new TextEncoder().encode(s).length;
// The posts as text of at most POSTS_BYTES: where they are more, first the texts get shorter, then the last posts go.
function postsJson(posts) {
  for (let chars = POST_TEXT_CHARS; ; chars = chars > 250 ? Math.floor(chars / 2) : 0) {
    const list = posts.map((p) => JSON.stringify({ ...p, text: p.text.slice(0, chars) }));
    let bytes = 2;
    const fit = list.filter((s) => (bytes += bytesOf(s) + 1) <= POSTS_BYTES);
    if (fit.length === list.length || chars === 0) return `[${fit.join(",")}]`;
  }
}
const isSent = (article) => {
  const url = article.url ? canonUrl(article.url) : null, title = formOf(article.title ?? "");
  return (p) => (url && canonUrl(String(p.url ?? "")) === url) || (title.length > 14 && formOf(p.title ?? "") === title);
};

// One place, read and stored. -> its result
async function testPlace(env, requestId, row, article, now) {
  const place = JSON.parse(row.source_json), read = await askTest(env, place.source), at = nowIso(now), db = env.DB;
  if (!read.ok) {
    const result = read.failed ? "failed" : "wait", why = read.failed ?? read.wait;
    const next = read.failed ? nowIso(now + WEEK_MS) : nowIso(now + againAfter(why, Number(row.tries) || 0));
    await db.prepare(TESTED_SQL.notYet).bind(requestId, row.n, result, why.slice(0, 40), at, next).run();
    return result;
  }
  const posts = read.items.slice(0, POSTS_MAX).map((i) => ({ title: String(i.title ?? "").slice(0, TITLE_CHARS), url: String(i.url ?? "").slice(0, 2000), date: i.date == null ? null : String(i.date).slice(0, DATE_CHARS), text: String(i.text ?? "").slice(0, POST_TEXT_CHARS) }));
  const { adapter, endpoint, config } = read.reader ?? {};
  // The settings that worked, unless they are too much to be settings.
  const source = adapter && String(endpoint ?? "").length <= ENDPOINT_CHARS && bytesOf(JSON.stringify(config ?? {})) <= CONFIG_BYTES ? { ...place.source, adapter, endpoint, config } : place.source;
  await db.prepare(TESTED_SQL.good).bind(requestId, row.n, JSON.stringify({ ...place, source }), postsADay(posts, now), posts.some((p) => p.text) ? 0 : 1, posts.some(isSent(article)) ? 1 : 0,
    JSON.stringify(countWords(wordsFor(article), posts)), JSON.stringify(posts.map(({ title, date }) => ({ title, date }))), postsJson(posts), JSON.stringify(await addressesOf(read)), at).run();
  return "ok";
}

const placesOf = async (env, requestId) => (await env.DB.prepare(TESTED_SQL.rows).bind(requestId).all()).results ?? [];
// Reads the places of a request that are due, in their order and one per website, because the feed's reader waits a minute
// between two reads of one website.
export async function testPlaces(env, requestId, article, { now = Date.now(), clock = Date.now, stepMs = STEP_MS } = {}) {
  const started = clock(), seen = new Set();
  for (const row of await placesOf(env, requestId)) {
    if (row.next_at === null || row.next_at > nowIso(now)) continue;
    const { host } = JSON.parse(row.source_json), website = host ? site(host) : "sec";
    if (seen.has(website)) continue;
    if (clock() - started > stepMs) break;
    seen.add(website);
    await testPlace(env, requestId, row, article, now);
  }
}

// What the rows of a request add up to: "finding" while one is still to be read, "waiting" when that is only because the
// feed holds or cannot be reached, "ready" when one was read, else "nothing". A place that keeps saying "wait" does not
// hold up the ones that were read. next_at: the next read, if any.
export function stateOf(rows) {
  const ok = rows.filter((r) => r.result === "ok").length, waits = rows.filter((r) => r.result === "wait" && !(ok && r.tries >= WAITS_MAX));
  const state = waits.length ? (waits.some((r) => r.reason === "hold") && waits.every((r) => r.reason === "hold" || !r.reason) ? "waiting" : "finding") : ok ? "ready" : "nothing";
  return { state, ok, next_at: rows.map((r) => r.next_at).filter(Boolean).sort()[0] ?? null };
}

// One step for one request. article: { url, title, text, reasons }. -> stateOf's answer. The places are written down
// before the first is read, so a step that is cut off goes on where it was. A request without any place, and one asked for
// with again: true, is looked at afresh; the places it has stay. The ones found from another address than the article has now
// (the analyst added its link, or said that it was another article) go, and new ones get new numbers.
export async function findStep(env, requestId, article, { now = Date.now(), again = false, ...options } = {}) {
  const all = await placesOf(env, requestId), of = article.url ? canonUrl(article.url) : "";
  const before = all.filter((r) => (JSON.parse(r.source_json).of ?? of) === of), stale = all.filter((r) => !before.includes(r));
  if (!before.length || again) {
    const { places } = await findPlaces(article, { ...options, env }), has = new Set(before.map((r) => { const { source } = JSON.parse(r.source_json); return `${source.adapter} ${source.endpoint} ${source.config?.cik ?? ""}`; }));
    const fresh = places.filter(({ source }) => !has.has(`${source.adapter} ${source.endpoint} ${source.config?.cik ?? ""}`));
    // A number is never given twice, also not after its place has gone: the feed keeps one answer a number.
    const from = Math.max(all.at(-1)?.n ?? 0, Number((await env.DB.prepare(TESTED_SQL.used).bind(requestId).first())?.pick_no) || 0);
    const stmts = fresh.slice(0, NUMBERS_MAX - from).map((p, i) => env.DB.prepare(TESTED_SQL.add).bind(requestId, from + i + 1, JSON.stringify({ ...p, of }), nowIso(now)));
    if (stale.length) stmts.unshift(env.DB.prepare(TESTED_SQL.keep).bind(requestId, from), env.DB.prepare(TESTED_SQL.drop).bind(requestId, JSON.stringify(stale.map((r) => r.n))));
    if (stmts.length) await env.DB.batch(stmts);
  }
  await testPlaces(env, requestId, article, { now, ...options });
  const rows = await placesOf(env, requestId);
  return rows.length ? stateOf(rows) : { ...stateOf(rows), next_at: nowIso(now + WEEK_MS) };
}

// The second read of a place without dates. More than half of its addresses new: they change on every read, so it cannot
// be followed. Two or more new, at a pace of more than BUSY_A_DAY: it counts as busy. The first read's list stays.
// When there is no first list, or most of it is new and it is hours old, one read cannot tell a page that changes from a page with
// news: the answer is then { wait: "again", look }, and the caller asks once more, with that look, a little later.
// -> { ok: true, busy } | { ok: false, reason } | { ok: false, wait, look? }
const LIST_OLD_MS = 2 * HOUR, LOOK_MAX = 200;
export async function readAgain(env, requestId, n, { now = Date.now(), look = null } = {}) {
  const row = await env.DB.prepare("SELECT source_json, addresses_json, posts_a_day, tested_at FROM ask_tested WHERE request_id = ?1 AND n = ?2 AND result = 'ok'").bind(requestId, n).first();
  if (!row) return { ok: false, reason: "not_tested" };
  if (row.posts_a_day !== null) return { ok: true, busy: row.posts_a_day > BUSY_A_DAY }; // it has dates
  const read = await askTest(env, JSON.parse(row.source_json).source);
  if (!read.ok) return read.failed ? { ok: false, reason: read.failed } : { ok: false, wait: read.wait };
  const here = await addressesOf(read), had = row.addresses_json === null ? null : new Set(JSON.parse(row.addresses_json)), age = now - (Date.parse(row.tested_at ?? "") || 0);
  const fresh = had ? here.filter((a) => !had.has(a)).length : 0, marks = await Promise.all(here.slice(0, LOOK_MAX).map(async (a) => (await sha256Hex(a)).slice(0, 8)));
  const moved = look ? marks.filter((m) => !look.includes(m)).length : 0;
  if (!look && (!had || (fresh * 2 > here.length && age > LIST_OLD_MS))) {
    if (!had) await env.DB.prepare("UPDATE ask_tested SET addresses_json = ?3 WHERE request_id = ?1 AND n = ?2 AND addresses_json IS NULL").bind(requestId, n, JSON.stringify(here)).run();
    return { ok: false, wait: "again", look: marks };
  }
  if (look ? moved * 2 > marks.length : fresh * 2 > here.length) {
    await env.DB.prepare(TESTED_SQL.notYet).bind(requestId, n, "failed", "changes", nowIso(now), nowIso(now + WEEK_MS)).run();
    return { ok: false, reason: "changes" };
  }
  const busy = moved >= 2 || (fresh >= 2 && fresh / (Math.max(age, HOUR) / DAY) > BUSY_A_DAY);
  if (busy) await env.DB.prepare("UPDATE ask_tested SET posts_a_day = ?3 WHERE request_id = ?1 AND n = ?2").bind(requestId, n, BUSY_A_DAY + 1).run();
  return { ok: true, busy };
}

// --- A link of the sent page --------------------------------------------------------------------------------------------
// While a request is with a grading session, that session may have a few links of the sent page read as places too, by their numbers.
export const LINKS_MAX = 40;
const looksLikeArticle = (u) => { const last = u.pathname.split("/").filter(Boolean).at(-1) ?? ""; return last.split("-").length > 4 || /\d{4,}/.test(last); };
// The links of the article's page that could be a place, in the page's order: [{ url, text }]. No page: none.
export async function linksOn(address, { env, fetchImpl = fetch } = {}) {
  if (!address || !safeHttpsUrl(address)) return [];
  const page = await politeReader({ env, fetchImpl }).page(address);
  if (!page) return [];
  const here = canonUrl(page.url), seen = new Set([here]), out = [];
  for (const { url, text } of linksOf(page)) {
    url.hash = "";
    const key = canonUrl(url.href);
    if (seen.has(key) || !text || url.href.length > ENDPOINT_CHARS || isCommentFeed(url.href, text)) continue;
    seen.add(key);
    const rank = (NEWS_PATH.test(url.pathname) ? 3 : 0) + (/\/(?:tag|category|topics?|section)\//.test(url.pathname) ? 2 : 0) + (site(url.hostname) !== site(new URL(page.url).hostname) ? 1 : 0) - (looksLikeArticle(url) ? 3 : 0);
    out.push({ url: url.href, text: text.slice(0, 100), rank, at: out.length });
  }
  return out.sort((a, b) => b.rank - a.rank || a.at - b.at).slice(0, LINKS_MAX).sort((a, b) => a.at - b.at).map(({ url, text }) => ({ url, text }));
}

// What a link leads to, as a place: the first feed its page names, else the page itself as a list. -> { place } or { why }, why as
// in findPlaces, or "http" when it gives no page now.
export async function placeAt(url, article, { env, fetchImpl = fetch } = {}) {
  const r = await politeReader({ env, fetchImpl }).visit(url);
  if (r.status !== "ok") return { why: r.status === "error" ? "http" : r.status };
  const at = new URL(r.url), companies = companiesIn(`${article.title ?? ""}\n${article.text ?? ""}`), feed = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)?<(?:rss|feed|rdf:RDF)\b/i.test(r.html);
  at.hash = "";
  if (at.href.length > ENDPOINT_CHARS) return { why: "too_long" };
  const { lane, status_label, official = 0, name, entity } = ownerOf(at.hostname, feed ? "" : r.html, companies), found = feed ? null : feedsOf(r)[0];
  const source = { adapter: feed || found ? "rss" : "html", endpoint: feed ? at.href : found?.url ?? at.href, config: feed || found ? {} : { linkPrefix: `${at.origin}${at.pathname.replace(/\/?$/, "/")}` },
    name: String(name).slice(0, NAME_CHARS), entity, ticker: null, lane };
  if (found) { const f = await politeReader({ env, fetchImpl }).visit(found.url); if (["robots", "redirect", "budget"].includes(f.status) || site(new URL(f.url).hostname) !== site(at.hostname)) return { why: f.status === "ok" ? "other_website" : f.status }; source.endpoint = f.url; }
  return { place: { step: "link", host: new URL(source.endpoint).hostname, status_label, official, source } };
}

const samePlace = (a, b) => a.adapter === b.adapter && a.endpoint === b.endpoint;
// Reads one link as a place of the request, under the next free number. -> { n, result }, or null when no number is left.
export async function tryPlace(env, requestId, place, article, { now = Date.now() } = {}) {
  const db = env.DB, of = article.url ? canonUrl(article.url) : "", rows = await placesOf(env, requestId);
  const had = rows.find((r) => samePlace(JSON.parse(r.source_json).source, place.source));
  if (had) return { n: had.n, result: had.result };
  const made = await db.prepare(TESTED_SQL.tryOne).bind(requestId, JSON.stringify({ ...place, of }), nowIso(now), NUMBERS_MAX).first();
  if (!made) return null;
  const row = (await placesOf(env, requestId)).find((r) => r.n === made.n);
  return { n: made.n, result: await testPlace(env, requestId, row, article, now) };
}
