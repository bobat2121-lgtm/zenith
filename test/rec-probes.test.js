// Phase 4 recommendations: the feed probes (worker/src/rec-probes.js).
// R12 Legistar clients and due rows, R13 the SEC name probe, R14 politeness and privacy, R15 domains and
// feed hosts, and the admin probe route that writes nothing. fetch is a stub; no host is ever reached.
import test from "node:test";
import assert from "node:assert/strict";
import * as F from "./helpers/rec-fixtures.js";

const { NOW, DAY, HOUR, iso, recEnv, recs, fetchStub, withFetch, recorded } = F;
const P = await import("../worker/src/rec-probes.js");
const M = await import("../worker/src/recommend.js");
const { default: worker } = await import("../worker/src/index.js");
const { TOKENS } = await import("./helpers/worker-env.js");
const { safeHttpsUrl, registrableDomain, nameInDomain } = await import("../worker/src/rec-meta.js");
const { PAGE_UA } = await import("../worker/src/excerpt.js");
const { dedupeKey } = await import("../worker/src/lib.js");

const LEG = (slug) => `https://webapi.legistar.com/v1/${slug}/bodies?$top=1`;
const LEG_ROBOTS = "https://webapi.legistar.com/robots.txt";
function addRec(env, over = {}) {
  const r = { kind: "entity", target_key: "synthco widgets", subject: "TST", name: "Synthco Widgets", proposal: {}, evidence: [], probe_state: "todo", ...over };
  return Number(env.DB.db.prepare(`INSERT INTO recommendations (universe_id, kind, target_key, subject, name, top_trigger, proposal, evidence, probe_state, probe_next_at,
      created_at, last_seen_at) VALUES ('u1', ?, ?, ?, ?, 'grader_counterparty', ?, ?, ?, ?, ?, ?)`).run(r.kind, r.target_key, r.subject, r.name, JSON.stringify(r.proposal),
    JSON.stringify(r.evidence), r.probe_state, r.probe_next_at ?? iso(NOW - HOUR), iso(NOW - HOUR), iso(NOW - HOUR)).lastInsertRowid);
}
const probes = (env) => env.DB.rows("SELECT target_key, kind, url, origin, status, http, tries FROM feed_probes ORDER BY id").map((r) => ({ ...r }));
const tick = (env, stub, at = NOW + 10 * 60_000) => withFetch(stub, () => M.recommendTick(env, { now: at, deps: { covered: F.COVERED_SYN, reg: null, fetchImpl: stub } }));

// --- R12 -----------------------------------------------------------------------------------------------------
test("R12: a Legistar client: robots first, then the bodies; 200 with an array is ok, a 'not set up' 500 is not_found, another 500 is retried and the third is an error", async () => {
  const run = async (answer) => {
    const env = recEnv();
    const id = addRec(env, { kind: "legistar", target_key: "legistar:exampleville", name: "Exampleville", proposal: { slugs: ["exampleville"] } });
    const stub = fetchStub({ [LEG_ROBOTS]: { status: 404, body: "" }, [LEG("exampleville")]: answer });
    const r1 = await tick(env, stub);
    assert.deepEqual(stub.calls.map((c) => c.url), [LEG_ROBOTS], "robots first, one fetch for the host this tick");
    assert.equal(r1.probes.fetches, 1);
    const r2 = await tick(env, stub, NOW + 15 * 60_000);
    return { env, id, stub, r2 };
  };
  let { env, id, stub } = await run({ body: '[{"BodyId":1}]', type: "application/json" });
  assert.deepEqual(stub.calls.map((c) => c.url), [LEG_ROBOTS, LEG("exampleville")]);
  let row = recs(env).find((r) => r.id === id);
  assert.equal(row.probe_state, "done");
  assert.equal(row.proposal.feeds.length, 1);
  assert.deepEqual(probes(env).find((p) => p.kind === "legistar_client"), { target_key: "legistar:exampleville", kind: "legistar_client", url: LEG("exampleville"),
    origin: "auto", status: "ok", http: 200, tries: 1 });
  ({ env } = await run({ status: 500, body: "LegistarConnectionString setting is not set up in InSite for client: exampleville", type: "application/json" }));
  assert.equal(probes(env).find((p) => p.kind === "legistar_client").status, "not_found");
  assert.equal(recs(env)[0].probe_state, "done");
  ({ env, stub } = await run({ status: 503, body: "busy", type: "text/plain" }));
  let p = probes(env).find((x) => x.kind === "legistar_client");
  assert.deepEqual([p.status, p.tries], ["error", 1]);
  row = recs(env)[0];
  assert.equal(row.probe_state, "todo");
  assert.equal(row.probe_next_at, new Date(NOW + 15 * 60_000 + 6 * HOUR).toISOString(), "retried after 6 h");
  await tick(env, stub, NOW + 7 * HOUR);
  await tick(env, stub, NOW + 14 * HOUR);
  p = probes(env).find((x) => x.kind === "legistar_client");
  assert.deepEqual([p.status, p.tries], ["error", 3]);
  assert.equal(recs(env)[0].probe_state, "done", "three failures end it");
});

test("R12: a new row is due at once; a row with no domain, slug or SEC hint has nothing to probe", async () => {
  const env = recEnv();
  for (const h of ["one.example.com", "two.example.com"]) F.item(env, { url: `https://${h}/n/1`, title: "City of Exampleville council approves TST body cameras", nm_first_seen: iso(NOW - DAY) });
  F.candidate(env);
  await M.recommendTick(env, { now: NOW, deps: { covered: F.COVERED_SYN, reg: null, fetchImpl: fetchStub() } });
  const rows = recs(env);
  const leg = rows.find((r) => r.kind === "legistar");
  assert.equal(leg.probe_state, "todo");
  const plain = rows.find((r) => r.name === "Synthco Widgets");
  assert.deepEqual([plain.probe_state, plain.probe_next_at], ["none", null]);
});

// --- R13 -----------------------------------------------------------------------------------------------------
const EFTS_ROBOTS = "https://efts.sec.gov/robots.txt";
const efts = (name) => `https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(name)}`;
const SUBS = `https://data.sec.gov/submissions/CIK${F.CIK}.json`;
const hits = (...names) => JSON.stringify({ hits: { hits: names.map((n, k) => ({ _id: String(k + 1), _source: { entity: `${n} (EXH) (CIK 000000000${k + 1})` } })) } });
async function secRun(name, routes, { lease = false, eligible = true } = {}) {
  const env = recEnv();
  if (lease) F.setMetaRow(env, "sec_refresh_until", iso(NOW + 10 * 60_000 + 60_000));
  const id = addRec(env, { target_key: dedupeKey(name), name, proposal: eligible ? { sec_eligible: true } : {} });
  const stub = fetchStub(routes);
  await tick(env, stub);
  return { env, id, stub };
}
test("R13: the SEC name probe: only with a ticker or exchange hint; an inexact hit is possible and never attached; an exact one reads the submissions JSON under the lease", async () => {
  const json = { type: "application/json" };
  let { env, stub } = await secRun("Example Holdings", { [EFTS_ROBOTS]: { body: "User-agent: *\nAllow: /\n", type: "text/plain" } }, { eligible: false });
  assert.equal(stub.calls.length, 0, "no hint, no SEC request");
  ({ env, stub } = await secRun("Example Holdings", { [EFTS_ROBOTS]: { body: "User-agent: *\nAllow: /\n", type: "text/plain" },
    [efts("Example Holdings")]: { ...json, body: hits("Example Autonomous Holdings Inc.") } }));
  assert.deepEqual(stub.calls.map((c) => c.url), [EFTS_ROBOTS, efts("Example Holdings")]);
  assert.ok(stub.calls.every((c) => c.headers["user-agent"] === "zenith-core test-contact@example.com"), "the SEC agent");
  let row = recs(env)[0];
  assert.equal(probes(env).find((p) => p.kind === "sec_cik").status, "possible");
  assert.equal(row.proposal.ids, undefined, "a possible CIK is never attached");
  ({ env, stub } = await secRun("Example Holdings", { [EFTS_ROBOTS]: { body: "", type: "text/plain" },
    [efts("Example Holdings")]: { ...json, body: hits("Example Holdings Inc.") },
    [SUBS]: { ...json, body: JSON.stringify({ name: "Example Holdings Inc.", tickers: ["EXH"], exchanges: ["Nasdaq"], formerNames: [] }) } }));
  assert.deepEqual(stub.calls.map((c) => c.url), [EFTS_ROBOTS, efts("Example Holdings"), SUBS]);
  assert.match(stub.calls[2].headers.accept, /application\/json/);
  row = recs(env)[0];
  assert.deepEqual(row.proposal.ids, [{ kind: "cik", value: "1", from: "sec_cik", match: "exact" }]);
  assert.equal(F.meta(env, "sec_refresh_until"), null, "the lease is given back");
  ({ stub } = await secRun("Example Holdings", { [EFTS_ROBOTS]: "" }, { lease: true }));
  assert.equal(stub.calls.length, 0, "the lease is held: no SEC request this tick");
  ({ env, stub } = await secRun("Example Holdings", { [EFTS_ROBOTS]: { status: 403, body: "Forbidden" } }));
  assert.deepEqual(stub.calls.map((c) => c.url), [EFTS_ROBOTS]);
  assert.equal(probes(env).find((p) => p.kind === "sec_cik").status, "robots", "a refused robots.txt turns the probe off");
  assert.equal(recs(env)[0].probe_state, "done");
});

test("R13: eftsCandidates reads names and CIKs defensively", () => {
  assert.deepEqual(P.eftsCandidates(JSON.parse(hits("Example Holdings Inc."))), [{ name: "Example Holdings Inc.", cik: "1" }]);
  assert.deepEqual(P.eftsCandidates({ hits: { hits: [{ _id: "x", _source: { display_names: ["Synthco Inc. (CIK 0000000001)"] } }, null, { _source: {} }] } }), [{ name: "Synthco Inc.", cik: "1" }]);
  assert.deepEqual(P.eftsCandidates(null), []);
});

// --- R14 -----------------------------------------------------------------------------------------------------
test("R14: robots Disallow, a 429 pause, 6 fetches and one per host a tick, the daily cap, and no contact address off sec.gov", async () => {
  // Robots Disallow: no request to the path.
  let env = recEnv();
  addRec(env, { proposal: { website: "https://synthcowidgets.test/" } });
  let stub = fetchStub({ "https://synthcowidgets.test/robots.txt": { body: "User-agent: *\nDisallow: /\n", type: "text/plain" } });
  await tick(env, stub);
  await tick(env, stub, NOW + 20 * 60_000);
  assert.deepEqual(stub.calls.map((c) => c.url), ["https://synthcowidgets.test/robots.txt"]);
  assert.equal(probes(env).find((p) => p.kind === "newsroom_rss").status, "robots");
  // A 429 pauses the host for 24 h.
  env = recEnv();
  addRec(env, { proposal: { website: "https://synthcowidgets.test/" } });
  stub = fetchStub({ "https://synthcowidgets.test/robots.txt": { status: 404, body: "" }, "https://synthcowidgets.test/": { status: 429, body: "slow down" } });
  await tick(env, stub);
  await tick(env, stub, NOW + 20 * 60_000);
  assert.equal(JSON.parse(F.meta(env, "rec_host_pause"))["synthcowidgets.test"], new Date(NOW + 20 * 60_000 + 24 * HOUR).toISOString());
  // Many due rows: at most 3 rows, 6 fetches, one per host; the daily cap stops the rest.
  env = recEnv({ REC_PROBE_DAILY: "4" });
  for (const k of [1, 2, 3, 4]) addRec(env, { target_key: `synthco ${k}`, name: `Synthco ${k}`, proposal: { website: `https://synthco${k}.test/` } });
  stub = fetchStub();
  const r = await tick(env, stub);
  assert.equal(r.probes.rows, 3);
  assert.ok(r.probes.fetches <= 6);
  const hostsHit = stub.calls.map((c) => new URL(c.url).hostname);
  assert.equal(new Set(hostsHit).size, hostsHit.length, "one fetch per host");
  assert.ok(stub.calls.length && stub.calls.every((c) => c.headers["user-agent"] === PAGE_UA), "PAGE_UA, never the contact address");
  const day = JSON.parse(F.meta(env, "rec_probe_day"));
  assert.equal(day.n, 3);
  await tick(env, stub, NOW + 20 * 60_000);
  await tick(env, stub, NOW + 25 * 60_000);
  assert.equal(JSON.parse(F.meta(env, "rec_probe_day")).n, 4, "the daily cap");
  assert.equal(stub.calls.length, 4);
  assert.equal(P.probeDaily({ REC_PROBE_DAILY: "abc" }), 300);
  assert.equal(P.probeDaily({}), 300);
  assert.equal(P.probeDaily({ REC_PROBE_DAILY: "0" }), 0);
});

test("R14: slow probes end within the stage's budget; what came late is due again", async () => {
  const env = recEnv();
  for (const k of [1, 2, 3]) addRec(env, { target_key: `synthco ${k}`, name: `Synthco ${k}`, proposal: { website: `https://synthco${k}.test/` } });
  const slow = fetchStub(Object.fromEntries([1, 2, 3].map((k) => [`https://synthco${k}.test/robots.txt`, () => new Promise((ok) => setTimeout(() => ok(new Response("", { status: 404 })), 600))])));
  const due = env.DB.rows("SELECT * FROM recommendations").map(M.rowOf);
  const t0 = Date.now();
  const r = await P.runProbes(env, due, { now: NOW, fetchImpl: slow, budgetMs: 150 });
  assert.ok(Date.now() - t0 < 550, String(Date.now() - t0));
  assert.equal(r.late, true);
  assert.ok(r.results.every((x) => !x.done));
  assert.equal(probes(env).length, 0, "nothing late is written");
  await new Promise((ok) => setTimeout(ok, 700));
});

test("R14: robots.txt rules: the named group, the longest match, Allow over an equal Disallow", () => {
  const txt = "User-agent: *\nDisallow: /private\nAllow: /private/feed\n\nUser-agent: zenith-core\nDisallow: /news/\n";
  assert.equal(P.robotsAllows(txt, "/news/rss"), false, "the zenith-core group");
  assert.equal(P.robotsAllows(txt, "/private/x"), true, "the named group replaces *");
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /private\nAllow: /private/feed", "/private/feed.xml"), true);
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /private\nAllow: /private/feed", "/private/x"), false);
  assert.equal(P.robotsAllows("User-agent: *\nDisallow:", "/anything"), true);
  assert.equal(P.robotsAllows("", "/anything"), true);
});

// --- R15 -----------------------------------------------------------------------------------------------------
test("R15: the domain: a wire host gives none, a host carrying the name gives one, the EX-99.1 site wins; feeds on another domain are off_domain", async () => {
  const ev = (host, extra = {}) => ({ ref: `coverage:${host}`, host, url: `https://${host}/x`, at: iso(), ...extra });
  assert.equal(P.domainOf({ name: "Synthco Widgets", proposal: {}, evidence: [ev("businesswire.com"), ev("www.prnewswire.com")] }), null);
  assert.deepEqual(P.domainOf({ name: "Synthco Widgets", proposal: {}, evidence: [ev("news.example.com"), ev("synthcowidgets.test")] }), { host: "synthcowidgets.test", owner: false });
  assert.deepEqual(P.domainOf({ name: "Synthco Widgets", proposal: {}, evidence: [ev("synthcowidgets.test"), ev("sec.gov", { site: "https://about-synthco.test/" })] }), { host: "about-synthco.test", owner: false });
  assert.deepEqual(P.domainOf({ name: "Synthco Widgets", proposal: { website: "https://typed.test/", website_by: "owner" }, evidence: [] }), { host: "typed.test", owner: true });
  for (const bad of ["http://synthco.test/", "https://synthco.test:8443/", "https://127.0.0.1/", "https://localhost/", "https://x.workers.dev/", "https://[::1]/", "ftp://synthco.test/"]) {
    assert.equal(safeHttpsUrl(bad), null, bad);
  }
  assert.equal(registrableDomain("www.synthco.co.uk"), "synthco.co.uk");
  assert.ok(nameInDomain("www.synthcowidgets.test", "Synthco Widgets LLC"));
  assert.ok(nameInDomain("synthco.test", "Synthco Widgets"), "a 4+ letter token");
  assert.ok(!nameInDomain("news.example.com", "Synthco Widgets"));
  // The newsroom probe: home page, then its autodiscovered feed on the same domain.
  let env = recEnv();
  addRec(env, { proposal: { website: "https://www.synthcowidgets.test/" } });
  const feed = '<?xml version="1.0"?><rss><channel><item><title>a</title><pubDate>Mon, 02 Mar 2026 10:00:00 GMT</pubDate></item><item><title>b</title></item></channel></rss>';
  let stub = fetchStub({ "https://www.synthcowidgets.test/robots.txt": { status: 404, body: "" },
    "https://www.synthcowidgets.test/": '<html><head><link rel="alternate" type="application/rss+xml" href="/news/feed.xml"></head></html>',
    "https://www.synthcowidgets.test/news/feed.xml": { body: feed, type: "application/rss+xml" } });
  for (const k of [0, 1, 2]) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
  assert.deepEqual(stub.calls.map((c) => c.url), ["https://www.synthcowidgets.test/robots.txt", "https://www.synthcowidgets.test/", "https://www.synthcowidgets.test/news/feed.xml"]);
  assert.ok(stub.calls.every((c) => c.redirect === "manual"));
  let row = recs(env)[0];
  assert.equal(row.probe_state, "done");
  const ok = env.DB.rows("SELECT id, status, detail FROM feed_probes WHERE status = 'ok' AND kind = 'newsroom_rss'");
  assert.deepEqual(row.proposal.feeds, ok.map((x) => x.id));
  assert.deepEqual(JSON.parse(ok[0].detail), { entries: 2, newest: "2026-03-02T10:00:00.000Z", feed_host: "www.synthcowidgets.test" });
  // A feed on another registrable domain is recorded off_domain and never listed.
  env = recEnv();
  addRec(env, { proposal: { website: "https://synthcowidgets.test/" } });
  stub = fetchStub({ "https://synthcowidgets.test/robots.txt": { status: 404, body: "" },
    "https://synthcowidgets.test/": '<link rel="alternate" type="application/atom+xml" href="https://feeds.example.com/synthco.xml">' });
  for (const k of [0, 1, 2, 3, 4]) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
  assert.ok(!stub.calls.some((c) => c.url.startsWith("https://feeds.example.com")));
  assert.equal(probes(env).find((p) => p.url === "https://feeds.example.com/synthco.xml").status, "off_domain");
  row = recs(env)[0];
  assert.deepEqual(row.proposal.feeds, []);
  // A redirect to another host on the same domain needs that host's robots.txt; to another domain it stops.
  env = recEnv();
  addRec(env, { proposal: { website: "https://synthcowidgets.test/" } });
  stub = fetchStub({ "https://synthcowidgets.test/robots.txt": { status: 404, body: "" },
    "https://synthcowidgets.test/": { status: 301, body: "", headers: { location: "https://elsewhere.test/" } } });
  await tick(env, stub);
  await tick(env, stub, NOW + 20 * 60_000);
  assert.ok(!stub.calls.some((c) => c.url.startsWith("https://elsewhere.test")), "never followed off the domain");
  assert.equal(probes(env).find((p) => p.kind === "newsroom_rss").status, "off_domain");
});

// --- The admin route ------------------------------------------------------------------------------------------
test("POST /v1/admin/recs/probe runs one probe and writes nothing", async () => {
  const env = recEnv();
  const call = (body) => worker.fetch(new Request("https://zenith.test/v1/admin/recs/probe", { method: "POST",
    headers: { authorization: `Bearer ${TOKENS.ADMIN_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }), env).then(async (r) => ({ status: r.status, body: await r.json() }));
  const stub = fetchStub({ [LEG("exampleville")]: { body: '[{"BodyId":1}]', type: "application/json" },
    [LEG("nowhere")]: { status: 500, body: "not set up in InSite for client: nowhere", type: "application/json" } });
  const raw = env.DB;
  env.DB = recorded(raw);
  const a = await withFetch(stub, () => call({ kind: "legistar_client", slug: "exampleville" }));
  const b = await withFetch(stub, () => call({ kind: "legistar_client", slug: "nowhere" }));
  assert.deepEqual([a.status, a.body.status, a.body.http], [200, "ok", 200]);
  assert.deepEqual([b.body.status, b.body.http], ["not_found", 500]);
  assert.ok(!env.DB.log.some(([s]) => /^\s*(INSERT|UPDATE|DELETE)/i.test(String(s)) || s === "batch"), "no write");
  assert.equal(raw.rows("SELECT COUNT(*) n FROM feed_probes")[0].n, 0);
  for (const bad of [{ kind: "x" }, { kind: "legistar_client", slug: "../x" }, { kind: "newsroom_rss", url: "http://synthco.test/" }, { kind: "sec_cik", name: "https://x" }]) {
    assert.equal((await withFetch(stub, () => call(bad))).status, 400, JSON.stringify(bad));
  }
});

// --- Fixes: robots matching, same-domain redirects, SEC pauses, blocked rows ---------------------------------------
test("R14: robots.txt rules are matched without a regular expression: '*' and a final '$' as before, a hostile rule costs linear time, and the caps hold", () => {
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /*.xml$", "/feed.xml"), false);
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /*.xml$", "/feed.xml?x=1"), true);
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /news/*/rss", "/news/2026/rss.xml"), false);
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /news/*/rss", "/news/rss"), true);
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /a$b", "/a$bc"), false, "a '$' inside a rule is literal");
  assert.equal(P.robotsAllows("User-agent: *\nDisallow: /*$", "/x"), false);
  const hostile = `User-agent: *\nDisallow: /${"*a".repeat(9)}*b`;
  const t0 = Date.now();
  assert.equal(P.robotsAllows(hostile, `/${"a".repeat(40)}`), true);
  assert.ok(Date.now() - t0 < 100, `${Date.now() - t0} ms`);
  assert.equal(typeof P.ROBOTS_RULES_MAX, "number");
  const many = `User-agent: *\n${"Disallow: /x\n".repeat(P.ROBOTS_RULES_MAX)}Disallow: /y\n`;
  assert.equal(P.robotsAllows(many, "/y"), true, "rules past the cap are not read");
  assert.equal(P.robotsAllows(`User-agent: *\nDisallow: /${"z".repeat(P.ROBOTS_RULE_MAX)}`, `/${"z".repeat(P.ROBOTS_RULE_MAX + 5)}`), true, "an over-long rule is not read");
});

test("R15: a redirect to the www. host of the same domain reads that host's robots.txt, then follows the redirect to the page and its feed", async () => {
  const env = recEnv();
  addRec(env, { proposal: { website: "https://synthco.test/" } });
  const feed = '<?xml version="1.0"?><rss><channel><item><title>a</title></item></channel></rss>';
  const stub = fetchStub({ "https://synthco.test/robots.txt": { status: 404, body: "" },
    "https://synthco.test/": { status: 301, body: "", headers: { location: "https://www.synthco.test/" } },
    "https://www.synthco.test/robots.txt": { body: "User-agent: *\nAllow: /\n", type: "text/plain" },
    "https://www.synthco.test/": '<html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>',
    "https://www.synthco.test/feed.xml": { body: feed, type: "application/rss+xml" } });
  for (const k of [0, 1, 2, 3, 4]) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
  assert.deepEqual(stub.calls.map((c) => c.url), ["https://synthco.test/robots.txt", "https://synthco.test/", "https://www.synthco.test/robots.txt",
    "https://www.synthco.test/", "https://www.synthco.test/feed.xml"]);
  const row = recs(env)[0];
  assert.equal(row.probe_state, "done");
  const ok = env.DB.rows("SELECT id, url FROM feed_probes WHERE status = 'ok' AND kind = 'newsroom_rss'");
  assert.deepEqual(ok.map((x) => x.url), ["https://www.synthco.test/feed.xml"]);
  assert.deepEqual(row.proposal.feeds, ok.map((x) => x.id));
  assert.ok(!probes(env).some((p) => p.status === "error"), JSON.stringify(probes(env)));
  // A Disallow on the new host is obeyed: no request reaches the redirect target.
  const env2 = recEnv();
  addRec(env2, { proposal: { website: "https://synthco.test/" } });
  const stub2 = fetchStub({ "https://synthco.test/robots.txt": { status: 404, body: "" },
    "https://synthco.test/": { status: 301, body: "", headers: { location: "https://www.synthco.test/" } },
    "https://www.synthco.test/robots.txt": { body: "User-agent: *\nDisallow: /\n", type: "text/plain" } });
  for (const k of [0, 1, 2]) await tick(env2, stub2, NOW + (10 + 5 * k) * 60_000);
  assert.ok(!stub2.calls.some((c) => c.url === "https://www.synthco.test/"));
  assert.equal(probes(env2).find((p) => p.url === "https://synthco.test/").status, "robots");
});

test("R15: a redirect host whose robots.txt cannot be read costs the page a try and a 6 h wait, and three tries end it", async () => {
  const count = (stub, url) => stub.calls.filter((c) => c.url === url).length;
  const APEX = "https://synthco.test/";
  // The www. host's robots.txt answers 503: 48 ticks, 5 minutes apart (4 h).
  let env = recEnv();
  addRec(env, { proposal: { website: APEX } });
  let stub = fetchStub({ "https://synthco.test/robots.txt": { status: 404, body: "" },
    [APEX]: { status: 301, body: "", headers: { location: "https://www.synthco.test/" } },
    "https://www.synthco.test/robots.txt": { status: 503, body: "busy" } });
  for (let k = 0; k < 48; k++) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
  assert.equal(count(stub, APEX), 1, "the page is not fetched every tick");
  assert.equal(count(stub, "https://www.synthco.test/robots.txt"), 1);
  let home = probes(env).find((p) => p.url === APEX);
  assert.deepEqual([home.status, home.tries], ["error", 1]);
  assert.equal(recs(env)[0].probe_next_at, iso(NOW + 15 * 60_000 + 6 * HOUR), "retried after 6 h");
  await tick(env, stub, NOW + 7 * HOUR);
  await tick(env, stub, NOW + 14 * HOUR);
  home = probes(env).find((p) => p.url === APEX);
  assert.deepEqual([home.status, home.tries], ["error", 3], "three tries end the home page probe");
  assert.equal(count(stub, APEX), 3);
  assert.equal(probes(env).find((p) => p.target_key === "host:www.synthco.test").tries, 3);
  // A redirect to a host outside the www./bare pair: its robots row is read back through final_host.
  env = recEnv();
  addRec(env, { proposal: { website: APEX } });
  stub = fetchStub({ "https://synthco.test/robots.txt": { status: 404, body: "" },
    [APEX]: { status: 301, body: "", headers: { location: "https://news.synthco.test/" } },
    "https://news.synthco.test/robots.txt": { status: 503, body: "busy" } });
  for (let k = 0; k < 24; k++) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
  assert.equal(count(stub, APEX), 1);
  assert.equal(count(stub, "https://news.synthco.test/robots.txt"), 1);
  await tick(env, stub, NOW + 7 * HOUR);
  assert.equal(probes(env).find((p) => p.target_key === "host:news.synthco.test").tries, 2, "the stored robots row was read back");
});

test("ir_page: an SEC filer's investors. host, then its ir. host while the first gives no feed, with autodiscovery; a target with no SEC hint gets none", async () => {
  const feed = '<?xml version="1.0"?><rss><channel><item><title>a</title></item></channel></rss>';
  const allow = { body: "User-agent: *\nAllow: /\n", type: "text/plain" };
  const base = { "https://synthco.test/robots.txt": { status: 404, body: "" }, "https://synthco.test/": "<html><head></head></html>" };
  const run = async (routes, proposal) => {
    const env = recEnv();
    addRec(env, { proposal });
    const stub = fetchStub(routes);
    for (let k = 0; k < 12; k++) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
    return { env, stub };
  };
  let { env, stub } = await run({ ...base, "https://investors.synthco.test/robots.txt": allow,
    "https://investors.synthco.test/": '<html><head><link rel="alternate" type="application/rss+xml" href="/rss"></head></html>',
    "https://investors.synthco.test/rss": { body: feed, type: "application/rss+xml" } }, { website: "https://synthco.test/", sec_eligible: true });
  let ok = env.DB.rows("SELECT id, kind, url FROM feed_probes WHERE status = 'ok' AND kind != 'robots'");
  assert.deepEqual(ok.map((x) => [x.kind, x.url]), [["ir_page", "https://investors.synthco.test/rss"]]);
  assert.ok(!stub.calls.some((c) => new URL(c.url).hostname === "ir.synthco.test"), "the second host is not asked once the first gave a feed");
  assert.deepEqual(recs(env)[0].proposal.feeds, ok.map((x) => x.id));
  // The investors. host has no page: the ir. host is asked, robots first.
  ({ env, stub } = await run({ ...base, "https://investors.synthco.test/robots.txt": allow, "https://ir.synthco.test/robots.txt": allow,
    "https://ir.synthco.test/": { body: feed, type: "application/rss+xml" } }, { website: "https://synthco.test/", ids: [{ kind: "cik", value: "1" }] }));
  assert.deepEqual(probes(env).filter((p) => p.kind === "ir_page").map((p) => [p.url, p.status]),
    [["https://investors.synthco.test/", "not_found"], ["https://ir.synthco.test/", "ok"]]);
  assert.equal(recs(env)[0].probe_state, "done");
  // No ticker, exchange or CIK: no investor-relations request.
  ({ env, stub } = await run(base, { website: "https://synthco.test/" }));
  assert.ok(!stub.calls.some((c) => /^(investors|ir)\./.test(new URL(c.url).hostname)));
  assert.ok(!probes(env).some((p) => p.kind === "ir_page"));
});

test("R14: a host whose robots.txt never answers is given up after its retries: no request every tick afterwards", async () => {
  const env = recEnv();
  addRec(env, { proposal: { website: "https://synthco.test/" } });
  const stub = fetchStub({ "https://synthco.test/robots.txt": () => Promise.reject(new TypeError("fetch failed")) });
  let at = NOW + 10 * 60_000;
  for (let k = 0; k < P.MAX_TRIES * 4; k++) { await tick(env, stub, at); at += P.RETRY_MS + 5 * 60_000; }
  assert.equal(stub.calls.length, P.MAX_TRIES * 4);
  for (let k = 0; k < 12; k++) { await tick(env, stub, at); at += 5 * 60_000; }
  assert.equal(stub.calls.length, P.MAX_TRIES * 4, "no fetch once the host is given up");
  assert.equal(recs(env)[0].probe_state, "done");
});

test("R14: a given-up robots.txt is read again once its row is older than 7 days, with fresh tries", async () => {
  const env = recEnv();
  addRec(env, { proposal: { website: "https://synthco.test/" } });
  let failing = true;
  const ROBOTS = "https://synthco.test/robots.txt";
  const stub = fetchStub({ [ROBOTS]: () => (failing ? Promise.reject(new TypeError("fetch failed")) : new Response("", { status: 404 })),
    "https://synthco.test/": "<html><head></head></html>" });
  let at = NOW + 10 * 60_000;
  // About 3 days of failed reads: the host is given up.
  for (let k = 0; k < P.MAX_TRIES * 4; k++) { await tick(env, stub, at); at += P.RETRY_MS + 5 * 60_000; }
  assert.equal(stub.calls.length, P.MAX_TRIES * 4);
  assert.equal(recs(env)[0].probe_state, "done");
  // Inside the 7 days the give-up holds for a new recommendation of the same domain.
  addRec(env, { target_key: "synthco labs", name: "Synthco Labs", proposal: { website: "https://synthco.test/" }, probe_next_at: iso(at - HOUR) });
  for (let k = 0; k < 4; k++) { await tick(env, stub, at); at += 5 * 60_000; }
  assert.equal(stub.calls.length, P.MAX_TRIES * 4, "no read while the given-up row is fresh");
  // 30 days later robots.txt answers again: a new recommendation reads it and probes the site.
  failing = false;
  at += 30 * DAY;
  addRec(env, { target_key: "synthco tools", name: "Synthco Tools", proposal: { website: "https://synthco.test/" }, probe_next_at: iso(at - HOUR) });
  for (let k = 0; k < 8; k++) { await tick(env, stub, at); at += 5 * 60_000; }
  const robotsRow = probes(env).find((p) => p.target_key === "host:synthco.test");
  assert.deepEqual([robotsRow.status, robotsRow.tries], ["ok", 1], "read again, its tries counted afresh");
  assert.ok(stub.calls.some((c) => c.url === "https://synthco.test/"), "the home page is probed");
  const row = recs(env).find((r) => r.name === "Synthco Tools");
  assert.ok(probes(env).some((p) => p.target_key === "synthco tools" && p.url === "https://synthco.test/" && p.status === "not_feed"));
  assert.equal(row.probe_state, "done");
});

test("ir_page: an investors. host whose robots.txt is given up does not hold the ir. host", async () => {
  const feed = '<?xml version="1.0"?><rss><channel><item><title>a</title></item></channel></rss>';
  const down = () => Promise.reject(new TypeError("fetch failed"));
  const env = recEnv();
  addRec(env, { proposal: { website: "https://synthco.test/", sec_eligible: true } });
  const stub = fetchStub({ "https://synthco.test/robots.txt": { status: 404, body: "" }, "https://synthco.test/": "<html><head></head></html>",
    "https://investors.synthco.test/robots.txt": down, "https://investors.synthco.test/": down,
    "https://ir.synthco.test/robots.txt": { body: "User-agent: *\nAllow: /\n", type: "text/plain" },
    "https://ir.synthco.test/": { body: feed, type: "application/rss+xml" } });
  let at = NOW + 10 * 60_000;
  for (let k = 0; k < P.MAX_TRIES * 4 + 6; k++) { await tick(env, stub, at); at += P.RETRY_MS + 5 * 60_000; }
  const count = (u) => stub.calls.filter((c) => c.url === u).length;
  assert.equal(count("https://investors.synthco.test/robots.txt"), P.MAX_TRIES * 4, "the investors. host is given up after its retries");
  assert.equal(count("https://investors.synthco.test/"), 0);
  assert.equal(count("https://ir.synthco.test/"), 1, "the ir. host is probed");
  const ok = env.DB.rows("SELECT id, kind, url FROM feed_probes WHERE status = 'ok' AND kind = 'ir_page'");
  assert.deepEqual(ok.map((x) => x.url), ["https://ir.synthco.test/"]);
  assert.equal(recs(env)[0].probe_state, "done");
  assert.deepEqual(recs(env)[0].proposal.feeds, ok.map((x) => x.id));
});

test("R13: SEC name probes keep the SEC pauses: none while the SEC parties pass is paused; a 429 from the search pauses efts.sec.gov for 24 h", async () => {
  const json = { type: "application/json" };
  const routes = { [EFTS_ROBOTS]: { body: "User-agent: *\nAllow: /\n", type: "text/plain" }, [efts("Example Holdings")]: { ...json, body: hits("Example Autonomous Holdings Inc.") } };
  let env = recEnv();
  F.setMetaRow(env, "sec_parties_pause_until", iso(NOW + 2 * HOUR));
  addRec(env, { target_key: dedupeKey("Example Holdings"), name: "Example Holdings", proposal: { sec_eligible: true } });
  let stub = fetchStub(routes);
  await tick(env, stub);
  assert.equal(stub.calls.length, 0, "the SEC parties pass is paused");
  assert.equal(recs(env)[0].probe_next_at, iso(NOW + 2 * HOUR), "due again when the pause ends");
  env = recEnv();
  addRec(env, { target_key: dedupeKey("Example Holdings"), name: "Example Holdings", proposal: { sec_eligible: true } });
  stub = fetchStub({ ...routes, [efts("Example Holdings")]: { status: 429, body: "slow down" } });
  await tick(env, stub);
  assert.deepEqual(stub.calls.map((c) => c.url), [EFTS_ROBOTS, efts("Example Holdings")]);
  assert.equal(JSON.parse(F.meta(env, "rec_host_pause"))[P.SEC_HOST], iso(NOW + 10 * 60_000 + 24 * HOUR));
  addRec(env, { target_key: dedupeKey("Example Systems"), name: "Example Systems", proposal: { sec_eligible: true } });
  await tick(env, stub, NOW + 20 * 60_000);
  assert.equal(stub.calls.length, 2, "no SEC request while efts.sec.gov is paused");
});

test("R14: a due row none of whose fetches can start waits for its block (host pause, daily cap, no contact address) and is not rewritten every tick", async () => {
  const updates = (log) => log.filter(([s]) => s === "batch").flatMap(([, list]) => list).filter(([s]) => /^UPDATE recommendations SET probe_state/.test(String(s))).length;
  // A paused host.
  let env = recEnv();
  const until = iso(NOW + 20 * HOUR);
  F.setMetaRow(env, "rec_host_pause", JSON.stringify({ "synthcowidgets.test": until }));
  addRec(env, { proposal: { website: "https://synthcowidgets.test/" } });
  const raw = env.DB;
  env.DB = recorded(raw);
  const stub = fetchStub();
  for (const k of [0, 1, 2]) await tick(env, stub, NOW + (10 + 5 * k) * 60_000);
  assert.equal(stub.calls.length, 0);
  assert.equal(updates(env.DB.log), 1, "written once");
  env.DB = raw;
  assert.equal(recs(env)[0].probe_next_at, until);
  // The daily cap: the next UTC day.
  env = recEnv({ REC_PROBE_DAILY: "0" });
  addRec(env, { proposal: { website: "https://synthcowidgets.test/" } });
  await tick(env, stub);
  assert.equal(recs(env)[0].probe_next_at, "2026-03-19T00:00:00.000Z");
  // No contact address for an SEC name probe: an hour.
  env = recEnv({ CONTACT_EMAIL: undefined });
  addRec(env, { target_key: dedupeKey("Example Holdings"), name: "Example Holdings", proposal: { sec_eligible: true } });
  await tick(env, stub);
  assert.equal(recs(env)[0].probe_next_at, iso(NOW + 10 * 60_000 + HOUR));
});
