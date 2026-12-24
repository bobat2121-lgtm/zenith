// The finder: from a sent article to the places it could be followed from. Every website here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
hookJsonImports();
const { default: AUX } = await import("../worker/src/aux-sources.json");
const { COVERED_NAMES } = await import("../worker/src/rubric.generated.js");
const F = await import("../worker/src/ask-find.js");
const { safeHttpsUrl } = await import("../worker/src/rec-meta.js");
const { termsOf } = await import("../worker/src/terms.js");

COVERED_NAMES.TST = ["Testalon Systems, Inc."];
AUX.sources.syn_quorvane = { entity: "quorvane", name: "Quorvane Robotics Corp.", status: "private" };

const NOW = Date.parse("2026-06-10T12:00:00.000Z");
const min = (n) => NOW + n * 60_000, day = (n) => new Date(NOW - n * 86_400_000).toISOString();
const link = (href, title = "") => `<link rel="alternate" type="application/rss+xml" title="${title}" href="${href}">`;
const pageOf = ({ title = "Quorvane Robotics wins radar order", head = "", body = "" } = {}) =>
  `<html><head><title>${title}</title>${head}</head><body><p>Quorvane Robotics said a harbor bought its radar.</p>${body}</body></html>`;
const WP = '<script src="/wp-includes/js/a.js"></script>';
const ARTICLE = { url: "https://daily.example.com/drones/2026/06/radar-order/", title: "Quorvane Robotics wins radar order", text: "Quorvane Robotics said a harbor bought its radar." };

// The made-up web: { address: html, or [status, body], or { to: address } }. No robots.txt unless one is given.
function web(sites) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const at = sites[url];
    if (at === undefined) return new Response("no", { status: 404 });
    if (at.to) return new Response(null, { status: 302, headers: { location: at.to } });
    return Array.isArray(at) ? new Response(at[1] ?? "", { status: at[0] }) : new Response(at, { status: 200 });
  };
  return { fetchImpl, asked };
}
const find = async (sites, article = ARTICLE, options = {}) => { const w = web(sites); return { ...await F.findPlaces(article, { fetchImpl: w.fetchImpl, ...options }), asked: w.asked }; };
const seen = (r) => r.places.map((p) => [p.step, p.source.adapter, p.source.endpoint]);

// --- Finding --------------------------------------------------------------------------------------------------------------
test("a comment feed is skipped by its address, by its title, and when it hangs under the article", async () => {
  const head = link("/comments/feed/") + link("/x/feed/", "Daily Example &raquo; Comments Feed") + link(`${ARTICLE.url}feed/`, "Radar order") + link("/commentary/feed/", "Daily Example");
  const r = await find({ [ARTICLE.url]: pageOf({ head }) });
  assert.deepEqual(r.places.filter((p) => p.source.adapter === "rss").map((p) => p.source.endpoint), ["https://daily.example.com/commentary/feed/"]);
});

test("a comment feed in another language, under an /amp/ address or of a plain address is skipped; an opinion section is not", async () => {
  const story = "https://daily.example.com/2026/06/radarauftrag/", rss = (r) => r.places.filter((p) => p.source.adapter === "rss").map((p) => p.source.endpoint);
  // Not named as comments at all: only where it hangs says so. The site's own feed is on the page too.
  for (const shown of ["amp/", "page/2/", "2/"]) {
    const url = `${story}${shown}`, r = await find({ [url]: pageOf({ head: link(`${story}feed/`, "Radarauftrag") + link("/feed/", "Daily Example") }) }, { ...ARTICLE, url });
    assert.deepEqual([rss(r), r.places.length], [["https://daily.example.com/feed/"], 1], shown);
  }
  const amp = "https://amp.daily.example.com/a/77", own = `<link rel="canonical" href="${story}">`;
  assert.deepEqual(rss(await find({ [amp]: pageOf({ head: own + link(`${story}feed/`, "Radarauftrag") + link("https://daily.example.com/feed/") }) }, { ...ARTICLE, url: amp })), ["https://daily.example.com/feed/"], "by the page's own address");
  const plain = "https://daily.example.com/?p=12";
  assert.deepEqual(rss(await find({ [plain]: pageOf({ head: link("/?feed=rss2&amp;p=12", "Radar") + link("/?feed=rss2", "Daily Example") }) }, { ...ARTICLE, url: plain })), ["https://daily.example.com/?feed=rss2"]);
  const titled = (title) => F.feedsOf({ url: story, html: link("/x/feed/", title) }).length;
  for (const t of ["Radarauftrag Kommentar-Feed", "Radar Flux des commentaires", "Radar Feed de los comentarios", "Radar Feed de coment\u00e1rios", "Radar Comment Feed", "Radar Comments Feed"]) assert.equal(titled(t), 0, t);
  for (const t of ["Commentary", "Daily Example Commentaries", "Drones"]) assert.equal(titled(t), 1, t);
  // An article whose address is its number keeps the feed of its folder.
  const numbered = "https://daily.example.com/press-releases/7";
  assert.deepEqual(rss(await find({ [numbered]: pageOf({ head: link("/press-releases/feed/") }) }, { ...ARTICLE, url: numbered })), ["https://daily.example.com/press-releases/feed/"]);
});

test("a page cannot name another website's feed as its own", async () => {
  const r = await find({ [ARTICLE.url]: pageOf({ head: link("https://other.example.org/feed/") + link("https://feeds.example.com/daily.xml") }) });
  assert.deepEqual(r.places.filter((p) => p.source.adapter === "rss").map((p) => p.source.endpoint), ["https://feeds.example.com/daily.xml"]);
});

test("search, section, site and list pages come in that order, and one website gets three at most", async () => {
  const head = WP + link("/feed/", "Daily Example") + link("/drones/feed/", "Drones");
  const r = await find({ [ARTICLE.url]: pageOf({ head }) });
  assert.deepEqual(seen(r), [
    ["search", "rss", "https://daily.example.com/?s=Quorvane%20Robotics&feed=rss2"],
    ["section", "rss", "https://daily.example.com/drones/feed/"],
    ["site", "rss", "https://daily.example.com/feed/"],
  ]);
  assert.deepEqual(r.places.map((p) => p.source.lane), ["aux_public", "aux_public", "aux_public"]);
  assert.ok(r.places.every((p) => p.status_label === "media" && p.host === "daily.example.com" && p.source.ticker === null));
});

test("a page without a feed gives its list pages, with the links' own beginning, and no dated folder", async () => {
  const r = await find({ [ARTICLE.url]: pageOf() });
  assert.deepEqual(r.places.map((p) => [p.step, p.source.adapter, p.source.endpoint, p.source.config]),
    [["list", "html", "https://daily.example.com/drones/", { linkPrefix: "https://daily.example.com/drones/" }]]);
});

test("a section is not taken for a month, and a folder that is a date is not taken for a section", async () => {
  const at = (folder) => find({ [`https://daily.example.com/${folder}/2026/06/radar-order/`]: pageOf({ head: link("/feed/") + link(`/${folder}/feed/`) }) }, { ...ARTICLE, url: `https://daily.example.com/${folder}/2026/06/radar-order/` });
  for (const folder of ["markets", "marine", "maritime", "decarbonization", "security", "2026-outlook"]) {
    assert.deepEqual(seen(await at(folder)).map((x) => [x[0], x[2]]), [["section", `https://daily.example.com/${folder}/feed/`], ["site", "https://daily.example.com/feed/"], ["list", `https://daily.example.com/${folder}/`]], folder);
  }
  for (const folder of ["jun", "June", "sept", "september", "05", "5th", "2026"]) assert.deepEqual(seen(await at(folder)).map((x) => x[0]), ["site"], folder);
});

test("a tag the article links to is followed when the page names no section feed", async () => {
  const body = '<a href="/category/weather/">Weather</a><a rel="tag" href="/tag/quorvane-robotics/">Quorvane Robotics</a>';
  const r = await find({ [ARTICLE.url]: pageOf({ head: WP, body }) });
  assert.deepEqual(seen(r).map((x) => x[2]), ["https://daily.example.com/?s=Quorvane%20Robotics&feed=rss2", "https://daily.example.com/tag/quorvane-robotics/feed/", "https://daily.example.com/feed/"]);
});

test("a syndicated copy leads to the original publisher first", async () => {
  const original = "https://wire.example.org/news/radar-order/", there = { [original]: pageOf({ head: link("/feed/") }) };
  for (const [name, page] of Object.entries({
    canonical: pageOf({ head: `<link rel="canonical" href="${original}">${link("/feed/")}` }),
    words: pageOf({ head: link("/feed/"), body: `<p><em>This article was originally published by <b>Wire</b> <a href="${original}">Wire Example</a></em></p>` }),
  })) {
    const r = await find({ [ARTICLE.url]: page, ...there });
    assert.deepEqual(seen(r).slice(0, 2), [["original", "rss", "https://wire.example.org/feed/"], ["original", "html", "https://wire.example.org/news/"]], name);
    assert.ok(r.places.some((p) => p.step === "site" && p.host === "daily.example.com"), name);
  }
});

test("eight places at most", async () => {
  const names = ["Alphorin", "Betrovex", "Gammalor", "Deltavyn", "Epsilork", "Zetaquil", "Etamorph", "Thetazon"], sites = {};
  for (const n of names) {
    AUX.sources[`syn_${n}`] = { entity: n.toLowerCase(), name: `${n} Inc.`, status: "private" };
    sites[`https://www.${n.toLowerCase()}.com/`] = pageOf({ head: link("/news.xml") });
  }
  try {
    const body = names.map((n) => `<a href="https://www.${n.toLowerCase()}.com/about">${n}</a>`).join("");
    const r = await find({ [ARTICLE.url]: pageOf({ head: WP + link("/feed/") + link("/drones/feed/"), body }), ...sites }, { ...ARTICLE, text: `${ARTICLE.text} ${names.join(", ")}` });
    assert.equal(r.places.length, F.PLACES_MAX);
    assert.deepEqual(r.places.slice(3).map((p) => p.step), Array(5).fill("company"));
  } finally { for (const n of names) delete AUX.sources[`syn_${n}`]; }
});

test("a covered company's own news page goes on the fast lane, and nothing goes on a covered lane", async () => {
  const text = "Testalon Systems said it will supply the harbor.";
  const sites = { [ARTICLE.url]: pageOf({ body: '<a href="https://testalon.com/">Testalon Systems</a>' }), "https://testalon.com/": pageOf({ body: '<a href="/newsroom">News</a>' }) };
  const r = await find(sites, { ...ARTICLE, text });
  const own = r.places.find((p) => p.step === "company");
  assert.deepEqual([own.source.endpoint, own.source.config, own.source.lane, own.status_label], ["https://testalon.com/newsroom", { linkPrefix: "https://testalon.com/newsroom/" }, "aux_fast", "public"]);
  const release = await find({ "https://testalon.com/press/radar/": pageOf({ head: link("/feed/") }) }, { url: "https://testalon.com/press/radar/", title: "x", text });
  assert.ok(release.places.length && release.places.every((p) => p.source.lane === "aux_fast"));
  assert.ok([...r.places, ...release.places].every((p) => !/^covered/.test(p.source.lane)));
});

test("a website that calls itself a company on file, or a covered one, is a publisher under its host, and its host is its name", async () => {
  const url = "https://daily.example.com/drones/2026/06/radar-order/", as = async (named) => (await find({ [url]: pageOf({ head: link("/feed/") + `<meta property="og:site_name" content="${named}">` }) }, { ...ARTICLE, url })).places[0];
  for (const named of ["Quorvane Robotics Corp.", "Quorvane Robotics", "quorvane robotics", "Testalon Systems", "TST"]) {
    const p = await as(named);
    assert.deepEqual([p.source.name, p.source.entity, p.status_label, p.source.lane, p.host], ["daily.example.com", "daily_example_com", "media", "aux_public", "daily.example.com"], named);
  }
  // Any other name is shown, and the host stands beside it on the page; what its articles stand under is the host's all the same.
  const p = await as("Harbour Weekly");
  assert.deepEqual([p.source.name, p.source.entity], ["Harbour Weekly", "daily_example_com"]);
});

test("a website is a company's own only when its domain is the name, and never when it calls itself something else", async () => {
  COVERED_NAMES.TSO = ["Orb"];
  try {
    const text = "Orb and Quorvane Robotics said a harbor bought radar.";
    const owners = async (url, named) => {
      const r = await find({ [url]: pageOf({ head: link("/feed/") + (named ? `<meta property="og:site_name" content="${named}">` : "") }) }, { url, title: "Radar", text });
      assert.ok(r.places.length, url);
      return [...new Set(r.places.map((p) => [p.source.name, p.status_label, p.source.lane].join()))];
    };
    assert.deepEqual(await owners("https://www.absorbent-weekly.com/news/radar/", "Absorbent Weekly"), ["Absorbent Weekly,media,aux_public"]);
    assert.deepEqual(await owners("https://www.absorbent-weekly.com/news/radar/"), ["absorbent-weekly.com,media,aux_public"]);
    assert.deepEqual(await owners("https://orb.com/news/radar/", "Orb Weekly"), ["Orb Weekly,media,aux_public"]);
    for (const named of [undefined, "Orb", "Orb Newsroom", "orb.com"]) assert.deepEqual(await owners("https://news.orb.com/news/radar/", named), ["Orb,public,aux_fast"], String(named));
    for (const host of ["quorvane.com", "www.quorvane-robotics.com", "quorvaneroboticscorp.com"]) assert.deepEqual(await owners(`https://${host}/news/radar/`, "Quorvane Robotics Corp."), ["Quorvane Robotics,private,aux_public"], host);
  } finally { delete COVERED_NAMES.TSO; }
  // A link on the article's page that only looks like the company's website, and a home page that calls itself something else.
  const body = '<a href="https://quorvane-giveaways.net/">Quorvane Robotics</a>', home = pageOf({ head: link("/feed/") });
  const alike = await find({ [ARTICLE.url]: pageOf({ body }), "https://quorvane-giveaways.net/": home });
  assert.deepEqual([alike.places.some((p) => p.step === "company"), alike.asked.some((u) => u.includes("giveaways"))], [false, false]);
  const linked = { [ARTICLE.url]: pageOf({ body: '<a href="https://quorvane.com/">Quorvane Robotics</a>' }) };
  assert.ok((await find({ ...linked, "https://quorvane.com/": home })).places.some((p) => p.step === "company"));
  assert.equal((await find({ ...linked, "https://quorvane.com/": pageOf({ head: `${link("/feed/")}<meta property="og:site_name" content="Free Prizes">` }) })).places.some((p) => p.step === "company"), false);
  assert.equal((await find({ ...linked, "https://quorvane.com/": { to: "https://prizes.example.org/" }, "https://prizes.example.org/": home })).places.some((p) => p.step === "company"), false);
});

test("a company's website that adds what it does to its name is still the company's own", async () => {
  const text = "Testalon Systems and Quorvane Robotics said a harbor bought radar.";
  const owner = async (url, named) => { const r = await find({ [url]: pageOf({ head: `${link("/feed/")}<meta property="og:site_name" content="${named}">` }) }, { url, title: "Radar", text }); return [r.places[0].source.name, r.places[0].source.lane].join(); };
  for (const named of ["Testalon Systems | News", "Testalon Systems - Radar for harbors", "Testalon Systems \u2013 Radar", "Testalon Systems: radar for harbors", "News | Testalon Systems, Inc."]) {
    assert.equal(await owner("https://testalonsystems.com/news/radar/", named), "Testalon Systems,aux_fast", named);
  }
  // Another name stays another name, also one that only begins with the company's.
  for (const named of ["Testalon Systems Weekly", "Radar Weekly | Harbor news"]) assert.equal((await owner("https://testalonsystems.com/news/radar/", named)).endsWith(",aux_public"), true, named);
  const linked = { [ARTICLE.url]: pageOf({ body: '<a href="https://quorvane.com/">Quorvane Robotics</a>' }) };
  assert.ok((await find({ ...linked, "https://quorvane.com/": pageOf({ head: `${link("/feed/")}<meta property="og:site_name" content="Quorvane Robotics | Autonomous boats">` }) })).places.some((p) => p.step === "company"));
});

test("a company whose feed is refused, or gives nothing now, is followed by its press page", async () => {
  const feed = "https://quorvane.com/feed/", press = "https://quorvane.com/news/", base = { [ARTICLE.url]: pageOf({ body: '<a href="https://quorvane.com/">Quorvane Robotics</a>' }),
    "https://quorvane.com/": pageOf({ head: link("/feed/"), body: '<a href="/news/">News</a>' }), [press]: pageOf() };
  const own = async (more) => (await find({ ...base, ...more })).places.filter((p) => p.step === "company").map((p) => [p.source.adapter, p.source.endpoint]);
  assert.deepEqual(await own({ [feed]: "<rss></rss>" }), [["rss", feed]], "a feed that can be read is enough");
  assert.deepEqual(await own({ [feed]: { to: "https://feeds.example.org/q" }, "https://feeds.example.org/q": "x" }), [["html", press]], "it leads to another website");
  assert.deepEqual(await own({ [feed]: "x", "https://quorvane.com/robots.txt": "User-agent: *\nDisallow: /feed" }), [["html", press]], "robots.txt closes it");
  assert.deepEqual(await own({ [feed]: [403] }), [["rss", feed], ["html", press]], "it answers 403: both are tried");
});

test("a government story gives a search of federal notices, and the agency's own page", async () => {
  const story = await find({ [ARTICLE.url]: pageOf({ body: "The Federal Aviation Administration agreed." }) });
  const federal = story.places.find((p) => p.step === "federal");
  assert.equal(federal.source.endpoint, "https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bagencies%5D%5B%5D=federal-aviation-administration&conditions%5Bterm%5D=%22Quorvane%20Robotics%22&order=newest");
  assert.deepEqual([federal.source.lane, federal.status_label, federal.official], ["aux_public", "program", 1]);
  const url = "https://www.faa.gov/newsroom/radar-rule", nameless = await find({ [url]: pageOf({ title: "Radar rule | Federal Aviation Administration" }) }, { url, title: "x", text: "y" });
  assert.equal(nameless.places[0].source.endpoint, "https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bagencies%5D%5B%5D=federal-aviation-administration&order=newest", "no company on file: the agency alone");
  const own = await find({ [url]: pageOf({ head: link("/rss.xml") }) }, { ...ARTICLE, url });
  assert.deepEqual(own.places.map((p) => [p.step, p.source.lane]), [["federal", "aux_public"], ["site", "program"], ["list", "program"]]);
});

test("a company's SEC filings are asked for only when that is switched on and its number is known", async () => {
  const sites = { [ARTICLE.url]: pageOf() }, filers = [{ name: "Quorvane Robotics Corp.", cik: "0000012345" }, { name: "Unnamed Corp.", cik: "99" }];
  assert.equal((await find(sites, ARTICLE, { filers })).places.some((p) => p.step === "sec"), false);
  const sec = (await find(sites, ARTICLE, { sec: true, filers })).places.filter((p) => p.step === "sec");
  assert.deepEqual(sec.map((p) => [p.source.adapter, p.source.config, p.source.lane, p.host]), [["edgar", { cik: "0000012345" }, "aux_public", null]]);
});

// --- robots.txt -------------------------------------------------------------------------------------------------------------
test("robots.txt is asked about every address, redirects included, and read once", async () => {
  const head = WP + link("/feed/") + link("/drones/feed/"), robots = "https://daily.example.com/robots.txt";
  const closed = await find({ [ARTICLE.url]: pageOf({ head }), [robots]: "User-agent: *\nDisallow: /?s=\nDisallow: /drones/feed" });
  assert.deepEqual(seen(closed).map((x) => x[2]), ["https://daily.example.com/feed/", "https://daily.example.com/drones/"]);
  assert.deepEqual(closed.refused.map((x) => x.why), ["robots", "robots"]);
  assert.equal(closed.asked.filter((u) => u === robots).length, 1);
  assert.equal(new Set(closed.asked).size, closed.asked.length, "no page is read twice");

  const page = await find({ [ARTICLE.url]: pageOf({ head }), [robots]: "User-agent: *\nDisallow: /" });
  assert.deepEqual([page.places, page.asked], [[], [robots]]);
  // The website of the call transcripts is not asked at all, its robots.txt included, directly or by a redirect.
  const call = "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/";
  const direct = await find({ [call]: pageOf({ head }) }, { ...ARTICLE, url: call }), led = await find({ [ARTICLE.url]: { to: call }, [call]: pageOf({ head }) });
  assert.deepEqual([direct.places, direct.asked, led.places.map((p) => p.host), led.asked.filter((u) => u.includes("stockanalysis"))], [[], [], ["daily.example.com"], []]);
  const forbidden = await find({ [ARTICLE.url]: pageOf({ head }), [robots]: [403] });
  assert.deepEqual([forbidden.places, forbidden.asked], [[], [robots]]);

  const moved = "https://new.example.org/drones/radar-order/";
  const hop = await find({ [ARTICLE.url]: { to: moved }, [moved]: pageOf({ head }), "https://new.example.org/robots.txt": "User-agent: *\nDisallow: /" });
  assert.equal(hop.asked.includes(moved), false, "the address a redirect leads to is not read when its robots.txt closes it");
  const open = await find({ [ARTICLE.url]: { to: moved }, [moved]: pageOf({ head }) });
  assert.equal(open.places[0].host, "new.example.org");
});

test("no page can send the finder to a local name or a workers.dev host, by a link, a canonical address or a redirect", async () => {
  for (const host of ["metadata.google.internal", "localhost.", "printer.local", "router.home.arpa", "some-worker.workers.dev.", "metadata.google.internal.", "127.0.0.1.", "169.254.169.254"]) {
    const away = `https://${host}/v1/x`, feed = "https://daily.example.com/feed/";
    for (const [name, sites] of Object.entries({
      canonical: { [ARTICLE.url]: pageOf({ head: `<link rel="canonical" href="${away}">` }) },
      published: { [ARTICLE.url]: pageOf({ body: `<p>This article was originally published by <a href="${away}">Wire</a></p>` }) },
      company: { [ARTICLE.url]: pageOf({ body: `<a href="${away}">Quorvane Robotics</a>` }) },
      redirect: { [ARTICLE.url]: { to: away } },
      feed: { [ARTICLE.url]: pageOf({ head: link("/feed/") }), [feed]: { to: away } },
    })) {
      const r = await find(sites);
      assert.ok(r.asked.includes(ARTICLE.url), name);
      assert.deepEqual([...new Set(r.asked.map((u) => new URL(u).hostname))], ["daily.example.com"], `${name} ${host}`);
      assert.ok(r.places.every((p) => p.host === "daily.example.com"), `${name} ${host}`);
    }
  }
  for (const bad of ["https://localhost./", "https://x.workers.dev./", "https://a.internal/", "https://a.home.arpa/", "https://daily.example.com../"]) assert.equal(safeHttpsUrl(bad), null, bad);
  // A public name with a dot at its end is still that name, and names that only look like a local one are public.
  for (const url of ["https://daily.example.com./a/b/", "https://thelocal.example/a/b/", "https://internal.example.com/a/b/"]) assert.ok((await find({ [url]: pageOf() }, { ...ARTICLE, url })).asked.includes(url), url);
});

test("a place is followed to where it ends: closed there or on another website it is refused, else that address is handed over", async () => {
  const feed = "https://daily.example.com/feed/", page = { [ARTICLE.url]: pageOf({ head: link("/feed/") }) }, away = "https://other.example.org/private/feed";
  const rss = (r) => r.places.filter((p) => p.source.adapter === "rss").map((p) => p.source.endpoint);
  const closed = await find({ ...page, [feed]: { to: away }, "https://other.example.org/robots.txt": "User-agent: *\nDisallow: /" });
  assert.deepEqual([rss(closed), closed.refused], [[], [{ endpoint: feed, why: "robots" }]]);
  assert.ok(closed.asked.includes("https://other.example.org/robots.txt") && !closed.asked.includes(away));
  const elsewhere = await find({ ...page, [feed]: { to: away }, [away]: "x" });
  assert.deepEqual([rss(elsewhere), elsewhere.refused], [[], [{ endpoint: feed, why: "other_website" }]]);
  const here = await find({ ...page, [feed]: { to: "https://feeds.example.com/daily.xml" }, "https://feeds.example.com/daily.xml": "x" });
  assert.deepEqual([rss(here), here.places[0].host, here.refused], [["https://feeds.example.com/daily.xml"], "feeds.example.com", []]);
  const inside = await find({ ...page, [feed]: { to: "/closed/feed" }, "https://daily.example.com/robots.txt": "User-agent: *\nDisallow: /closed/" });
  assert.deepEqual([rss(inside), inside.refused.map((x) => x.why)], [[], ["robots"]]);
  const round = await find({ ...page, [feed]: { to: "/feed" }, "https://daily.example.com/feed": { to: "/feed/" } });
  assert.deepEqual([rss(round), round.refused.map((x) => x.why)], [[], ["redirect"]]);
  const down = await find({ ...page, [feed]: [503] });
  assert.deepEqual([rss(down), down.refused], [[feed], []], "one that does not answer now is left to the feed's own read");
  // A list page that moved to another host of the website: its links begin there.
  const moved = await find({ [ARTICLE.url]: pageOf(), "https://daily.example.com/drones/": { to: "https://www.example.com/drones/" }, "https://www.example.com/drones/": pageOf() });
  assert.deepEqual(moved.places.map((p) => [p.source.endpoint, p.source.config.linkPrefix]), [["https://www.example.com/drones/", "https://www.example.com/drones/"]]);
});

test("a front page on another website gives nothing for this one", async () => {
  const r = await find({ [ARTICLE.url]: [403], "https://daily.example.com/": { to: "https://other.example.org/" }, "https://other.example.org/": pageOf({ head: link("/feed/") }) });
  assert.deepEqual(r.places.map((p) => p.host), ["daily.example.com"]);
});

// --- What goes into an address --------------------------------------------------------------------------------------------------
test("only names on file and words of the public page go into an address", async () => {
  const secret = { title: "Memorandum Zanzibar", text: "Zanzibar memorandum about Quorvane Robotics and the Federal Aviation Administration", reasons: "Because of Project Halcyon" };
  const none = await find({}, { ...secret, url: null });
  assert.deepEqual([none.places, none.asked], [[], []], "a pasted text without an address asks nobody");
  const plain = pageOf({ title: "Harbor buys lighthouse equipment - Extraordinarily Daily", head: WP + link("/feed/") }).replace("Quorvane Robotics said a harbor bought its radar.", "The harbor paid.");
  const pasted = await find({ [ARTICLE.url]: plain }, { ...secret, url: ARTICLE.url });
  const all = JSON.stringify([pasted.asked, pasted.places.map((p) => p.source)]);
  assert.doesNotMatch(all, /zanzibar|memorandum|halcyon|aviation/i);
  assert.match(all, /\?s=Quorvane%20Robotics&/, "a name on file may stand there");
  const nameless = await find({ [ARTICLE.url]: plain }, { url: ARTICLE.url, title: "Memorandum Zanzibar", text: "Zanzibar" });
  assert.match(nameless.places[0].source.endpoint, /\?s=(?:lighthouse|equipment)&/i, "else a word of the page's own headline");
});

test("a page that cannot be read still gives the site's feed and its list pages", async () => {
  const r = await find({ [ARTICLE.url]: [403], "https://daily.example.com/": pageOf({ head: link("/feed/") }) });
  assert.deepEqual(seen(r).map((x) => [x[0], x[2]]), [["site", "https://daily.example.com/feed/"], ["list", "https://daily.example.com/drones/"]]);
});

// --- Words ----------------------------------------------------------------------------------------------------------------------
test("words catch the article itself and are ranked by the fewest posts they hit", () => {
  const article = { title: "Quorvane Robotics wins radar order", text: "The harbor radar order is worth nine million.", reasons: "I care about harbor radar and moon bases" };
  const words = F.wordsFor(article);
  assert.ok(words.includes("Quorvane Robotics") && words.includes("radar order") && words.includes("harbor radar"));
  assert.ok(words.every((w) => termsOf(JSON.stringify([w]))({ title: article.title, body: article.text })), "each stands in the article");
  assert.equal(words.some((w) => /moon|bases/i.test(w)), false);
  const posts = [{ title: "Radar news", text: "" }, { title: "A storm", text: "radar order" }, { title: "Tides", text: "" }];
  const counted = F.countWords(["radar", "radar order", "Quorvane Robotics"], posts);
  assert.deepEqual(counted, [{ word: "Quorvane Robotics", posts: 0 }, { word: "radar order", posts: 1 }, { word: "radar", posts: 2 }]);
});

test("posts a day come from the dates, and a list without dates has none", () => {
  const items = (n, from) => Array.from({ length: n }, (_, i) => ({ date: day((from * (i + 1)) / n) }));
  assert.equal(F.postsADay(items(20, 10), NOW), 2);
  assert.equal(F.postsADay([{ date: null }, {}], NOW), null);
  assert.equal(F.postsADay([{ date: day(400) }, { date: day(1) }], NOW) < 1, true);
});

// --- The test-read ----------------------------------------------------------------------------------------------------------------
const items = (n, over = () => ({})) => Array.from({ length: n }, (_, i) => ({ title: `Post ${i}`, url: `https://daily.example.com/drones/p${i}`, date: day(i / 4), text: `Text ${i} radar`, ...over(i) }));
const good = (list, more = {}) => ({ result: "ok", items: list, ...more });
// A copy's database and a feed that answers from a function of the source.
function copy(answer) {
  const calls = [], DB = zenithDb();
  return { calls, DB, env: { DB, FEED_TOKEN: "syn", FEED: { test: async ({ token, source }) => { assert.equal(token, "syn"); calls.push(source); return answer(source, calls.length); } } }, rows: () => DB.rows("SELECT * FROM ask_tested ORDER BY request_id, n") };
}
const THREE = { [ARTICLE.url]: pageOf({ head: WP + link("/feed/") + link("/drones/feed/") }) };
const step = (c, now, options = {}, article = ARTICLE) => F.findStep(c.env, 7, article, { now, fetchImpl: web(THREE).fetchImpl, clock: () => now, ...options });

test("one place of a website is read per step, and each is stored in a row of its own", async () => {
  const c = copy((source) => good(items(3, (i) => (i ? {} : { url: `${ARTICLE.url}?utm_source=x` })), { reader: { adapter: source.adapter, endpoint: `${source.endpoint}#read`, config: { dcDate: true } }, addresses: ["https://daily.example.com/a", "https://daily.example.com/b"] }));
  assert.deepEqual([(await step(c, NOW)).state, c.calls.length, c.rows().length], ["finding", 1, 3]);
  assert.equal((await step(c, min(1))).state, "finding");
  assert.deepEqual(await step(c, min(2)), { state: "ready", ok: 3, next_at: null });
  await step(c, min(3));
  assert.equal(c.calls.length, 3, "a place that was read is not read again");
  const [row] = c.rows(), { source, step: how } = JSON.parse(row.source_json);
  assert.equal(how, "search");
  assert.deepEqual([source.adapter, source.config], ["rss", { dcDate: true }], "the reader settings that worked are kept");
  assert.deepEqual([row.result, row.title_only, row.has_article, row.tries], ["ok", 0, 1, 1]);
  assert.deepEqual(JSON.parse(row.addresses_json), ["https://daily.example.com/a", "https://daily.example.com/b"]);
  assert.equal(JSON.parse(row.words_json).find((w) => w.word === "radar").posts, 3);
  assert.deepEqual(JSON.parse(row.headlines_json)[1], { title: "Post 1", date: day(1 / 4) });
});

test("a place that gives headlines only is marked", async () => {
  const c = copy(() => good(items(5, () => ({ text: null }))));
  await step(c, NOW);
  assert.deepEqual([c.rows()[0].title_only, c.rows()[0].has_article], [1, 0]);
});

test("eight places with a hundred long posts each are all stored", async () => {
  const c = copy(() => good(items(120, () => ({ text: "\u96f7".repeat(5000) }))));
  for (let n = 1; n <= 8; n++) {
    c.DB.db.prepare(F.TESTED_SQL.add.replace(/\?(\d)/g, "?")).run(7, n, JSON.stringify({ step: "site", host: `s${n}.example${n}.com`, source: { adapter: "rss", endpoint: `https://s${n}.example${n}.com/feed/`, config: {} } }), new Date(NOW).toISOString());
  }
  assert.deepEqual(await step(c, NOW), { state: "ready", ok: 8, next_at: null });
  for (const row of c.rows()) {
    const posts = JSON.parse(row.items_json);
    assert.deepEqual([posts.length, posts[0].text.length], [F.POSTS_MAX, F.POST_TEXT_CHARS]);
    assert.equal(JSON.parse(row.addresses_json).length, 120, "every address, not only the first hundred");
    assert.ok(Object.values(row).reduce((n, v) => n + Buffer.byteLength(String(v ?? "")), 0) < 2_000_000);
  }
});

const bytesIn = (row) => Object.values(row).reduce((n, v) => n + Buffer.byteLength(String(v ?? "")), 0);
test("a hostile page cannot fill a row: long addresses are kept as a hash, none is lost, and long posts get shorter", async () => {
  const long = (n) => `https://daily.example.com/drones/p${n}?${"%22x\"".repeat(900)}`.slice(0, 4096), addresses = Array.from({ length: 500 }, (_, i) => (i === 3 ? "https://daily.example.com/short" : long(i)));
  const hostile = items(100, (i) => ({ title: "\u0001".repeat(5000), url: long(i), date: "\u0002".repeat(100_000), text: "\u0003".repeat(100_000) }));
  const c = copy((source) => good(hostile, { addresses, reader: { adapter: "rss", endpoint: source.endpoint, config: { a: "x".repeat(2_000_000) } } }));
  await step(c, NOW);
  const [row] = c.rows(), kept = JSON.parse(row.addresses_json);
  assert.equal(row.result, "ok");
  assert.ok(bytesIn(row) < 1_500_000, String(bytesIn(row)));
  assert.deepEqual([kept.length, new Set(kept).size, kept[3]], [500, 500, "https://daily.example.com/short"]);
  assert.ok(kept.every((a) => a.length < 310));
  assert.ok(JSON.parse(row.items_json).length > 0);
  assert.deepEqual(JSON.parse(row.source_json).source.config, {}, "settings of two megabytes are none");
  // The same page read again has the same addresses.
  const same = copy(() => good(items(3, (i) => ({ date: null, url: long(i) }))));
  await step(same, NOW);
  assert.deepEqual(await F.readAgain(same.env, 7, 1, { now: min(60) }), { ok: true, busy: false });
  // An address too long to be a place is refused when it is found.
  const far = await find({ [ARTICLE.url]: pageOf({ head: link("/feed/") }), "https://daily.example.com/feed/": { to: `/feed/?${"x".repeat(2000)}` } });
  assert.deepEqual([far.places.some((p) => p.source.adapter === "rss"), far.refused.map((x) => x.why)], [false, ["too_long"]]);
});

test("places found from another address than the article has now go, and new ones get new numbers", async () => {
  const c = copy(() => good(items(3)));
  await step(c, NOW);
  const url = "https://weekly.example.net/drones/radar/", other = { ...ARTICLE, url };
  await step(c, min(1), { fetchImpl: web({ [url]: pageOf({ head: link("/feed/") }) }).fetchImpl }, other);
  assert.deepEqual(c.rows().map((r) => [r.n, JSON.parse(r.source_json).host, r.result]), [[4, "weekly.example.net", "ok"], [5, "weekly.example.net", "wait"]]);
  await step(c, min(2), { fetchImpl: async () => assert.fail("not looked at again") }, other);
  assert.deepEqual(c.rows().map((r) => r.result), ["ok", "ok"]);
});

test("a website that has to wait is asked again in a minute, a feed that does not answer every ten and then hourly", async () => {
  const nextOf = (c) => (Date.parse(c.rows()[0].next_at) - Date.parse(c.rows()[0].tested_at)) / 60_000;
  const busy = copy((_, n) => (n === 1 ? { result: "wait", words: "x" } : good(items(3))));
  assert.equal((await step(busy, NOW)).state, "finding");
  assert.deepEqual([busy.rows()[0].result, busy.rows()[0].reason, nextOf(busy), busy.rows()[0].addresses_json], ["wait", "wait", 1, null]);
  await step(busy, min(1));
  assert.equal(busy.rows()[0].result, "ok");

  for (const answer of [() => ({ copy: "a01", hold: true }), () => null, () => { throw new Error("no"); }]) {
    const c = copy(answer), gaps = [];
    let now = NOW, last;
    for (let i = 0; i < 8; i++) { last = await step(c, now); gaps.push(nextOf(c)); now = Date.parse(c.rows()[0].next_at); }
    assert.deepEqual(gaps, [10, 10, 10, 10, 10, 10, 60, 60]);
    assert.equal(last.state, "waiting");
  }
});

test("a place that cannot be read is tried once a week, and is ready once it answers", async () => {
  let open = false;
  const c = copy(() => (open ? good(items(3)) : { result: "refused", reason: "unreadable", words: "x" }));
  for (const n of [0, 1, 2]) await step(c, min(n));
  assert.deepEqual(c.rows().map((r) => [r.result, r.reason]), Array(3).fill(["failed", "unreadable"]));
  const state = await step(c, min(3));
  assert.deepEqual([state.state, c.calls.length], ["nothing", 3]);
  open = true;
  await step(c, NOW + F.WEEK_MS - 1000);
  assert.equal(c.calls.length, 3);
  assert.equal((await step(c, NOW + F.WEEK_MS)).state, "ready");
});

test("an article without any place is looked at again in a week", async () => {
  const c = copy(() => good([]));
  assert.deepEqual(await step(c, NOW, {}, { url: null, title: "x", text: "y" }), { state: "nothing", ok: 0, next_at: new Date(NOW + F.WEEK_MS).toISOString() });
});

test("without a first list the read is the first, and is compared a little later; an old list with mostly new articles likewise", async () => {
  let from = 0;
  const read = (n = 10) => items(n, (i) => ({ url: `https://daily.example.com/drones/n${from + i}`, date: null }));
  const c = copy(() => good(read()));
  await step(c, NOW);
  c.env.DB.exec("UPDATE ask_tested SET addresses_json = NULL");
  const one = await F.readAgain(c.env, 7, 1, { now: NOW + 86_400_000 });
  assert.deepEqual([one.ok, one.wait, one.look.length, JSON.parse(c.rows()[0].addresses_json).length], [false, "again", 10, 10]);
  assert.deepEqual(await F.readAgain(c.env, 7, 1, { now: NOW + 86_460_000, look: one.look }), { ok: true, busy: false });
  // Four days later, all of it new: that is news, unless the next read is all new as well.
  from = 40;
  const at = NOW + 4 * 86_400_000, two = await F.readAgain(c.env, 7, 1, { now: at });
  assert.equal(two.wait, "again");
  assert.equal((await F.readAgain(c.env, 7, 1, { now: at + 60_000, look: two.look })).ok, true);
  from = 90;
  assert.deepEqual(await F.readAgain(c.env, 7, 1, { now: at + 60_000, look: two.look }), { ok: false, reason: "changes" });
});

test("without dates the place is read again: moving addresses refuse it, a few new ones make it busy", async () => {
  const read = (from, n = 10) => items(n, (i) => ({ url: `https://daily.example.com/drones/n${from + i}`, date: null }));
  for (const [from, expected, posts] of [[0, { ok: true, busy: false }, null], [1, { ok: true, busy: false }, null], [2, { ok: true, busy: true }, F.BUSY_A_DAY + 1], [6, { ok: false, reason: "changes" }, null]]) {
    const c = copy((_, n) => good(read(n === 1 ? 0 : from)));
    await step(c, NOW);
    const first = c.rows()[0].addresses_json;
    assert.equal(c.rows()[0].posts_a_day, null);
    assert.deepEqual(await F.readAgain(c.env, 7, 1, { now: min(60) }), expected, `${from} new`);
    assert.deepEqual([c.rows()[0].addresses_json, c.rows()[0].posts_a_day, c.rows()[0].result], [first, posts, expected.ok ? "ok" : "failed"], "the first list stays");
  }
  const dated = copy(() => good(items(3)));
  await step(dated, NOW);
  assert.deepEqual(await F.readAgain(dated.env, 7, 1, { now: min(60) }), { ok: true, busy: false });
  assert.equal(dated.calls.length, 1, "a place with dates is not read again");
  const held = copy((_, n) => (n === 1 ? good(read(0)) : { result: "wait" }));
  await step(held, NOW);
  assert.deepEqual(await F.readAgain(held.env, 7, 1), { ok: false, wait: "wait" });
  assert.equal(held.rows()[0].result, "ok");
});

test("looking again adds what is new and keeps what was there", async () => {
  const c = copy(() => good(items(3)));
  await step(c, NOW);
  const more = { [ARTICLE.url]: pageOf({ head: link("/feed/") + link("/drones/feed/") }) };
  await F.findStep(c.env, 7, ARTICLE, { now: min(1), again: true, fetchImpl: web(more).fetchImpl });
  assert.deepEqual(c.rows().map((r) => [r.n, JSON.parse(r.source_json).step]), [[1, "search"], [2, "section"], [3, "site"], [4, "list"]]);
});
