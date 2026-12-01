// Phase 4 recommendations: deterministic feed probes (dark: RECS=on).
//   admin : POST /v1/admin/recs/probe { kind, slug | name | url } -- one probe, writes nothing
//   cron  : runProbes(env, rows, ...) from recommend.js's stage, up to PROBE_ROWS due rows a tick
// Probes find what a recommended target already publishes: a Legistar client (legistar_client), a
// newsroom feed on its own domain (newsroom_rss, after robots), and, only for targets whose evidence
// names a ticker or exchange, its SEC CIK (sec_cik) and an investor-relations page with a feed on
// investors.<domain> or ir.<domain> (ir_page). Nothing is provisioned: results are feed_probes rows
// that wait for phase 6.
// Politeness: at most PROBE_FETCHES fetches a tick and one per host; REC_PROBE_DAILY a UTC day
// (default 300); a 403 or 429 pauses the host 24 h (efts.sec.gov for every SEC request), and SEC
// name probes also wait while the SEC parties pass is paused; robots.txt is read once per host per 7 days and a
// Disallow is obeyed; redirects are followed by hand (at most 3), each hop re-checked; at most 8 KB of
// an error body is read. Every non-SEC request carries PAGE_UA (never the contact address); SEC
// requests go through fetchPage with the SEC agent, secPace and the SEC lease.
// A target probed in the last 30 days reuses its rows with no fetch.
// Imports ./lib.js, ./rec-meta.js and ./excerpt.js only.
import { json, nowIso, dedupeKey, candidateName } from "./lib.js";
import { getMeta, setMeta, recsOn, safeHttpsUrl, hostAllowed, registrableDomain, nameInDomain } from "./rec-meta.js";
import { PAGE_UA, fetchPage, secUserAgent, takeSecLease, releaseSecLease, secLeaseUntil } from "./excerpt.js";

export const PROBE_ROWS = 3;
export const PROBE_FETCHES = 6;
export const PROBE_BUDGET_MS = 12_000;
export const PROBE_FETCH_MS = 8_000;
export const PROBE_DAILY_DEFAULT = 300;
export const HOST_PAUSE_MS = 24 * 3_600_000;
export const RETRY_MS = 6 * 3_600_000;
export const REUSE_MS = 30 * 86_400_000;
export const ROBOTS_MS = 7 * 86_400_000;
export const ERROR_BODY_BYTES = 8 * 1024;
export const PAGE_BYTES = 256 * 1024;
export const MAX_HOPS = 3;
export const MAX_TRIES = 3;
export const ROBOTS_AGENT = "zenith-core";
export const LEGISTAR_HOST = "webapi.legistar.com";
// The pause key of every SEC name probe request (efts.sec.gov and data.sec.gov).
export const SEC_HOST = "efts.sec.gov";
// A copy of sec-parties.js's pause key (test/rec-sec-seed.test.js checks they are equal).
export const SEC_PAUSE_META = "sec_parties_pause_until";
export const NOT_SET_UP = "not set up in InSite for client";
export const DAY_META = "rec_probe_day";
export const PAUSE_META = "rec_host_pause";
// News wires and aggregators: an evidence host here never gives a target's own domain.
export const WIRE_HOSTS = Object.freeze(["businesswire.com", "prnewswire.com", "globenewswire.com", "accesswire.com", "newswire.ca", "einpresswire.com",
  "newsfilecorp.com", "marketwatch.com", "finance.yahoo.com", "yahoo.com", "seekingalpha.com", "benzinga.com", "reuters.com", "bloomberg.com",
  "sec.gov", "google.com", "news.google.com", "bing.com", "msn.com", "linkedin.com", "x.com", "twitter.com", "facebook.com", "youtube.com"]);
const FINAL = new Set(["ok", "possible", "not_found", "robots", "blocked", "not_feed", "off_domain"]);
const FEED_PATHS = ["/feed", "/rss.xml", "/news/rss"];

export function probeDaily(env) {
  const v = env?.REC_PROBE_DAILY;
  if (v === undefined || v === null || v === "") return PROBE_DAILY_DEFAULT;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 10_000 ? n : PROBE_DAILY_DEFAULT;
}
const parse = (text, fallback) => { try { const v = JSON.parse(text); return v ?? fallback; } catch { return fallback; } };
const isWire = (host) => WIRE_HOSTS.includes(registrableDomain(host)) || WIRE_HOSTS.includes(String(host).toLowerCase());

// --- Robots ----------------------------------------------------------------------------------------------
// robots.txt is remote text: its rules are matched by hand (never turned into a RegExp), and the rule
// count, the rule length and the tested path are capped, so a hostile file costs linear time.
export const ROBOTS_RULES_MAX = 500;
export const ROBOTS_RULE_MAX = 500;
export const ROBOTS_PATH_MAX = 2000;
// Whether a rule path matches the start of path: '*' is any run of characters, a final '$' anchors the
// end. Each literal segment is found leftmost with indexOf, which is exact for '*'-only patterns.
export function robotsRuleMatches(rule, path) {
  let pat = String(rule);
  const anchored = pat.endsWith("$");
  if (anchored) pat = pat.slice(0, -1);
  const segs = pat.split("*");
  const s = String(path);
  if (!s.startsWith(segs[0])) return false;
  let pos = segs[0].length;
  if (segs.length === 1) return !anchored || pos === s.length;
  for (let k = 1; k < segs.length - 1; k++) {
    if (!segs[k]) continue;
    const at = s.indexOf(segs[k], pos);
    if (at < 0) return false;
    pos = at + segs[k].length;
  }
  const last = segs[segs.length - 1];
  if (!anchored) return last ? s.indexOf(last, pos) >= 0 : true;
  return s.length - last.length >= pos && s.endsWith(last);
}
// robots.txt -> whether agent may fetch path: the group naming the agent, else the * group; the longest
// matching Allow or Disallow wins (an empty Disallow allows).
export function robotsAllows(text, path, agent = ROBOTS_AGENT) {
  const groups = [];
  let cur = null, lastWasAgent = false, rules = 0;
  path = String(path ?? "").slice(0, ROBOTS_PATH_MAX);
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else if (cur && (k === "allow" || k === "disallow")) {
      if (rules < ROBOTS_RULES_MAX && v.length <= ROBOTS_RULE_MAX) { cur.rules.push({ allow: k === "allow", path: v }); rules++; }
      lastWasAgent = false;
    } else lastWasAgent = false;
  }
  const a = agent.toLowerCase();
  const group = groups.find((g) => g.agents.some((x) => x !== "*" && a.startsWith(x))) || groups.find((g) => g.agents.includes("*"));
  if (!group) return true;
  let best = null;
  for (const r of group.rules) {
    if (!r.path) continue;
    if (robotsRuleMatches(r.path, path) &&(!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

// --- Fetching ----------------------------------------------------------------------------------------------
async function readCapped(body, limit) {
  if (!body) return "";
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); size += value.length;
  }
  try { await reader.cancel(); } catch { /* closed */ }
  const buf = new Uint8Array(Math.min(size, limit));
  let off = 0;
  for (const c of chunks) { const part = c.subarray(0, buf.length - off); buf.set(part, off); off += part.length; if (off >= buf.length) break; }
  return new TextDecoder().decode(buf);
}

// One non-SEC request with PAGE_UA, redirects followed by hand. hop(url, n) -> null to go on, or a
// refusal text; it runs before every request (n = 0 for the first). -> { status: "ok" | "http" | "refused" | "error",
// http, body, type, finalUrl, why }
export async function probeFetch(url, { accept = "text/html,application/xhtml+xml,*/*", hop = () => null, fetchImpl = fetch, timeoutMs = PROBE_FETCH_MS } = {}) {
  let u = safeHttpsUrl(url);
  if (!u) return { status: "refused", why: "url" };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort("timeout"), timeoutMs);
  try {
    for (let hops = 0; ; hops++) {
      const why = hop(u, hops);
      if (why) return { status: "refused", why, finalUrl: u.href };
      const r = await fetchImpl(u.href, { headers: { "user-agent": PAGE_UA, accept }, redirect: "manual", signal: ctl.signal });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) {
        try { await r.body?.cancel(); } catch { /* closed */ }
        if (hops >= MAX_HOPS) return { status: "refused", why: "redirects", finalUrl: u.href };
        const next = safeHttpsUrl(r.headers.get("location"), u.href);
        if (!next) return { status: "refused", why: "redirect url", finalUrl: u.href };
        u = next;
        continue;
      }
      const type = r.headers.get("content-type") || "";
      const body = await readCapped(r.body, r.ok ? PAGE_BYTES : ERROR_BODY_BYTES);
      return { status: r.ok ? "ok" : "http", http: r.status, body, type, finalUrl: u.href };
    }
  } catch (e) {
    return { status: "error", why: String(e).includes("timeout") ? "timeout" : "network", finalUrl: u.href };
  } finally {
    clearTimeout(timer);
  }
}

// A feed's entries and newest date, or null when the text is not an RSS or Atom feed with an entry.
export function feedOf(text) {
  const s = String(text ?? "");
  if (!/<(?:rss|feed|rdf:RDF)\b/i.test(s)) return null;
  const entries = (s.match(/<(?:item|entry)\b/gi) || []).length;
  if (!entries) return null;
  const dates = [...s.matchAll(/<(?:pubDate|updated|published|dc:date)>\s*([^<]{6,40})</gi)].map((m) => Date.parse(m[1].trim())).filter(Number.isFinite);
  return { entries, newest: dates.length ? new Date(Math.max(...dates)).toISOString() : null };
}
// The first <link rel="alternate" type="application/rss+xml|atom+xml" href> of a page.
export function discoverFeed(html) {
  for (const m of String(html ?? "").matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?alternate\b/i.test(tag) || !/\btype\s*=\s*["']application\/(?:rss|atom)\+xml/i.test(tag)) continue;
    const h = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (h) return h[1];
  }
  return null;
}
// A discovered feed URL, resolved against the page: { url } when it is https, has no port, is not an IP,
// localhost or workers.dev host, and is on the probed host's registrable domain; else { off: text }.
export function feedUrl(href, base) {
  const u = safeHttpsUrl(href, base);
  if (!u) return { off: String(href).slice(0, 300) };
  if (registrableDomain(u.hostname) !== registrableDomain(new URL(base).hostname)) return { off: u.href.slice(0, 300) };
  return { url: u.href };
}

// --- The domain of a recommendation ---------------------------------------------------------------------
// proposal.website, else an evidence site (an 8-K's EX-99.1 "About" link), else an evidence host that is
// not a wire and whose registrable domain carries the name. -> { host, owner } or null
export function domainOf(rec) {
  const p = rec.proposal || {};
  const w = p.website ? safeHttpsUrl(p.website) : null;
  if (w) return { host: w.hostname, owner: p.website_by === "owner" };
  for (const e of rec.evidence || []) {
    const s = e?.site ? safeHttpsUrl(e.site) : null;
    if (s && !isWire(s.hostname)) return { host: s.hostname, owner: false };
  }
  for (const e of rec.evidence || []) {
    const h = e?.host;
    if (h && hostAllowed(h) && !isWire(h) && nameInDomain(h, rec.name)) return { host: String(h).toLowerCase(), owner: false };
  }
  return null;
}
// The investor-relations hosts of an SEC filer's domain (a ticker or exchange in the evidence, or a CIK
// id): investors.<domain> and ir.<domain>, in that order.
export function irHosts(rec) {
  const p = rec.proposal || {};
  if (rec.kind === "legistar" || !(p.sec_eligible || (p.ids || []).some((i) => i?.kind === "cik"))) return [];
  const dom = domainOf(rec);
  const rd = dom ? registrableDomain(dom.host) : "";
  return rd && hostAllowed(rd) ? [`investors.${rd}`, `ir.${rd}`] : [];
}
// Whether a probe applies to a recommendation (a new row is due when one does).
export function probeApplies(rec) {
  if (rec.kind === "legistar") return (rec.proposal?.slugs || []).length > 0;
  return Boolean(domainOf(rec) || rec.proposal?.sec_eligible);
}

// --- Planning --------------------------------------------------------------------------------------------
const legistarUrl = (slug) => `https://${LEGISTAR_HOST}/v1/${slug}/bodies?$top=1`;
const robotsKey = (host) => `host:${host}`;
const fresh = (row, now, ms) => row && Date.parse(row.checked_at) > now - ms;
// A row needs no more fetch: a final status, or an error tried MAX_TRIES times.
const settled = (row) => row && (FINAL.has(row.status) || (row.status === "error" && Number(row.tries) >= MAX_TRIES));
// A robots row whose failed reads still count: an error less than 7 days old. An older error row (and any
// ok or blocked row) is read again with its tries counted afresh.
const robotsRetrying = (r, now) => Boolean(r && r.status === "error" && fresh(r, now, ROBOTS_MS));
// A host whose robots.txt is given up (MAX_TRIES * 4 failed reads in the last 7 days): it gives no feed.
const robotsGivenUp = (r, now) => robotsRetrying(r, now) && Number(r.tries) >= MAX_TRIES * 4;

// The next fetch of each probe of one recommendation, given its stored rows (target and robots):
// [{ kind, url, host, origin, robots?: true, sec?: true }], and whether every probe is settled, and the
// time a retry waits for.
export function planRec(rec, rows, robots, now) {
  const origin = (o) => (o ? `owner:${rec.universe_id}` : "auto");
  const mine = rows.filter((r) => r.target_key === rec.target_key && fresh(r, now, REUSE_MS));
  const get = (kind, url, o = "auto") => mine.find((r) => r.kind === kind && r.url === url && r.origin === o);
  const tasks = [];
  let waitUntil = null;
  const pending = (row) => {
    if (settled(row)) return false;
    if (row && row.status === "error") {
      const at = Date.parse(row.checked_at) + RETRY_MS;
      if (at > now) { waitUntil = Math.min(waitUntil ?? at, at); return false; }
    }
    return true;
  };
  // A task waits for its host's robots.txt: read when it is missing or older than 7 days; a failed read is
  // tried again after RETRY_MS, and after MAX_TRIES * 4 failed reads the host is given up (no task) until
  // that error row is 7 days old, when it is read again with its tries counted afresh.
  const withRobots = (task) => {
    const r = robots.get(task.host);
    if (fresh(r, now, ROBOTS_MS) && (r.status === "ok" || r.status === "blocked")) return task;
    const retrying = robotsRetrying(r, now);
    if (retrying) {
      if (Number(r.tries) >= MAX_TRIES * 4) return null;
      const at = Date.parse(r.checked_at) + RETRY_MS;
      if (at > now) { waitUntil = Math.min(waitUntil ?? at, at); return null; }
    }
    return { kind: "robots", url: `https://${task.host}/robots.txt`, host: task.host, origin: "auto", robots: true, target: robotsKey(task.host), tries: retrying ? Number(r.tries) || 0 : 0 };
  };
  const push = (t) => { if (t) tasks.push(t); };
  if (rec.kind === "legistar") {
    for (const slug of (rec.proposal?.slugs || []).slice(0, 3)) {
      const url = legistarUrl(slug);
      const row = get("legistar_client", url);
      if (pending(row)) { push(withRobots({ kind: "legistar_client", url, host: LEGISTAR_HOST, origin: "auto", tries: Number(row?.tries) || 0 })); break; }
    }
  }
  const dom = rec.kind === "legistar" ? null : domainOf(rec);
  if (dom) {
    const o = origin(dom.owner);
    const home = `https://${dom.host}/`;
    const homeRow = get("newsroom_rss", home, o);
    if (pending(homeRow)) push(withRobots({ kind: "newsroom_rss", url: home, host: dom.host, origin: o, home: true, tries: Number(homeRow?.tries) || 0 }));
    else if (homeRow && homeRow.status !== "robots" && homeRow.status !== "blocked") {
      const d = parse(homeRow.detail, {}) || {};
      const list = d.discovered ? [d.discovered] : FEED_PATHS.map((p) => `https://${dom.host}${p}`);
      if (!mine.some((r) => r.kind === "newsroom_rss" && r.status === "ok")) {
        for (const url of list) {
          const row = get("newsroom_rss", url, o);
          if (pending(row)) { push(withRobots({ kind: "newsroom_rss", url, host: new URL(url).hostname, origin: o, tries: Number(row?.tries) || 0 })); break; }
        }
      }
    }
    // ir_page (SEC filers): investors.<domain>/, then ir.<domain>/ while the first gives no feed; a page
    // with a discovered feed is followed by that feed. One task at a time, each settled before the next.
    // A host whose robots.txt is given up gives no feed: the next host is asked.
    for (const host of irHosts(rec)) {
      const url = `https://${host}/`;
      const row = get("ir_page", url, o);
      if (!settled(row)) {
        if (robotsGivenUp(robots.get(host), now)) continue;
        if (pending(row)) push(withRobots({ kind: "ir_page", url, host, origin: o, home: true, tries: Number(row?.tries) || 0 }));
        break;
      }
      if (row.status === "ok") break;
      const found = row.status === "not_feed" ? parse(row.detail, {})?.discovered : null;
      if (!found) continue;
      const frow = get("ir_page", found, o);
      const fhost = new URL(found).hostname;
      if (!settled(frow)) {
        if (robotsGivenUp(robots.get(fhost), now)) continue;
        if (pending(frow)) push(withRobots({ kind: "ir_page", url: found, host: fhost, origin: o, tries: Number(frow?.tries) || 0 }));
        break;
      }
      if (frow.status === "ok") break;
    }
  }
  if (rec.proposal?.sec_eligible && rec.kind !== "legistar") {
    const url = `https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(rec.name)}`;
    const row = get("sec_cik", url);
    if (pending(row)) tasks.push({ kind: "sec_cik", url, host: "efts.sec.gov", origin: "auto", sec: true, tries: Number(row?.tries) || 0 });
  }
  return { tasks, waitUntil };
}

// --- Running one fetch -------------------------------------------------------------------------------
const rowOf = (target, task, status, http, detail, checkedAt, tries) =>
  ({ target_key: target, kind: task.kind, url: task.url, origin: task.origin, status, http: http ?? null, tries, detail: detail ? JSON.stringify(detail) : null, checked_at: checkedAt });

// A robots.txt answer -> { row, pause?, text? }: a 403/429 is blocked (and pauses the host), a missing
// robots.txt (4xx) allows everything, a 5xx or a network error is retried later.
function robotsResult(target, task, res, at, tries) {
  if (res.status === "http" && (res.http === 403 || res.http === 429)) return { row: rowOf(target, task, "blocked", res.http, null, at, tries), pause: task.host };
  if (res.status === "ok" || res.status === "http" && res.http < 500) {
    const text = res.status === "ok" ? res.body.slice(0, 32_000) : "";
    return { row: rowOf(target, task, "ok", res.http ?? null, { text }, at, tries), text };
  }
  return { row: rowOf(target, task, "error", res.http ?? null, { why: res.why || "robots" }, at, tries) };
}

// Every request is counted; a redirect hop draws on the tick's spare fetches and is re-checked: the
// same registrable domain, a host not paused and not used by another task this tick, whose robots.txt
// allows the path. A hop to another host of the domain whose robots.txt is not known yet is refused as
// "robots_unknown" (fetchFollowing then reads that robots.txt).
const makeHop = (task, ctx) => (u, n) => {
  if (n > 0) {
    if (ctx.spare <= 0) return "fetch cap";
    if (u.hostname !== task.host) {
      if (registrableDomain(u.hostname) !== registrableDomain(task.host)) return "off_domain";
      if (ctx.paused(u.hostname) || ctx.usedHosts.has(u.hostname)) return "host cap";
      const r = ctx.robots.get(u.hostname);
      if (!r || r.status === "error") return "robots_unknown";
      if (r.status !== "ok" || !robotsAllows(parse(r.detail, {})?.text ?? "", u.pathname + u.search)) return "robots";
    } else if (!task.robots) {
      const r = ctx.robots.get(u.hostname);
      if (r && !robotsAllows(parse(r.detail, {})?.text ?? "", u.pathname + u.search)) return "robots";
    }
    ctx.spare--;
  }
  ctx.fetches++;
  return null;
};

// probeFetch for a task, and when a redirect reaches another host of the same domain whose robots.txt
// is not known: that robots.txt is read now (one spare fetch) and, when it allows the path, the
// redirect target is fetched (one more). With no spare fetch, or a paused or busy host, the result is
// "deferred": no try is counted and the task runs again later. A robots.txt that could not be read (now,
// or within RETRY_MS) is "robots_error": the task counts a try and waits RETRY_MS, so MAX_TRIES ends
// it. extra collects the robots row and any pause.
async function fetchFollowing(task, accept, ctx, extra) {
  const res = await probeFetch(task.url, { accept, hop: makeHop(task, ctx), fetchImpl: ctx.fetchImpl });
  if (!(res.status === "refused" && res.why === "robots_unknown")) return res;
  const next = new URL(res.finalUrl);
  const nh = next.hostname;
  if (ctx.spare < 2 || ctx.paused(nh) || ctx.usedHosts.has(nh)) return { status: "deferred", finalUrl: res.finalUrl };
  const prev = ctx.robots.get(nh);
  if (prev && prev.status === "error" && (Date.parse(prev.checked_at) + RETRY_MS > ctx.now || robotsGivenUp(prev, ctx.now))) return { status: "robots_error", finalUrl: next.href };
  ctx.usedHosts.add(nh);
  ctx.spare -= 2;
  ctx.fetches++;
  const rtask = { kind: "robots", url: `https://${nh}/robots.txt`, host: nh, origin: "auto" };
  const rb = await probeFetch(rtask.url, { accept: "text/plain,*/*", hop: (u, n) => (n > 0 ? "redirects" : null), fetchImpl: ctx.fetchImpl });
  const got = robotsResult(robotsKey(nh), rtask, rb, ctx.at, (robotsRetrying(prev, ctx.now) ? Number(prev.tries) || 0 : 0) + 1);
  extra.rows.push(got.row);
  if (got.pause) extra.pause = got.pause;
  ctx.robots.set(nh, got.row);
  if (got.row.status !== "ok") { ctx.spare++; return got.row.status === "blocked" ? { status: "refused", why: "robots", finalUrl: next.href } : { status: "robots_error", finalUrl: next.href }; }
  if (!robotsAllows(got.text, next.pathname + next.search)) { ctx.spare++; return { status: "refused", why: "robots", finalUrl: next.href }; }
  // The second reserved fetch: the redirect target, as a request to its own host (its first request is
  // counted by the hop; later hops draw on the spare fetches as usual).
  return probeFetch(next.href, { accept, hop: makeHop({ ...task, host: nh }, ctx), fetchImpl: ctx.fetchImpl });
}

// One non-SEC task -> { rows: [feed_probes rows], pause?: host }
async function runTask(rec, task, ctx) {
  const at = ctx.at;
  const target = task.target || rec.target_key;
  const tries = (Number(task.tries) || 0) + 1;
  if (task.robots) {
    const res = await probeFetch(task.url, { accept: "text/plain,*/*", hop: makeHop(task, ctx), fetchImpl: ctx.fetchImpl });
    const got = robotsResult(target, task, res, at, tries);
    if (got.pause) return { rows: [got.row], pause: got.pause, robots: { host: task.host, text: null, blocked: true } };
    if (got.row.status === "ok") return { rows: [got.row], robots: { host: task.host, text: got.text } };
    return { rows: [got.row] };
  }
  const robots = ctx.robots.get(task.host);
  const text = parse(robots?.detail, {})?.text ?? "";
  const path = new URL(task.url).pathname + new URL(task.url).search;
  if (robots?.status === "blocked" || !robotsAllows(text, path)) return { rows: [rowOf(target, task, "robots", null, { why: "robots.txt" }, at, tries)] };
  const extra = { rows: [] };
  const withExtra = (r) => ({ ...r, rows: [...extra.rows, ...r.rows], ...(extra.pause && !r.pause ? { pause: extra.pause } : {}) });
  // A deferral stores no row; a redirect host whose robots.txt could not be read stores an error try
  // naming that host (final_host), so its robots row is read with the target's next time.
  const held = (res) => {
    if (res.status === "deferred") return withExtra({ rows: [] });
    if (res.status === "robots_error") return withExtra({ rows: [rowOf(target, task, "error", null, { why: "robots_unknown", final_host: new URL(res.finalUrl).hostname }, at, tries)] });
    return null;
  };
  if (task.kind === "legistar_client") {
    const res = await fetchFollowing(task, "application/json", ctx, extra);
    return held(res) || withExtra(legistarRows(rec, task, res, at, tries, target));
  }
  // newsroom_rss and ir_page (a page, then autodiscovery)
  const res = await fetchFollowing(task, task.home ? "text/html,application/xhtml+xml,*/*" : "application/rss+xml,application/atom+xml,application/xml,text/xml,*/*", ctx, extra);
  const h = held(res);
  if (h) return h;
  if (res.status === "refused") return withExtra({ rows: [rowOf(target, task, res.why === "off_domain" ? "off_domain" : res.why === "robots" ? "robots" : "error", null, { why: res.why }, at, tries)] });
  if (res.status === "error") return withExtra({ rows: [rowOf(target, task, "error", null, { why: res.why }, at, tries)] });
  if (res.status === "http") {
    const st = res.http === 403 || res.http === 429 ? "blocked" : res.http === 404 || res.http === 410 ? "not_found" : res.http >= 500 ? "error" : "not_found";
    return withExtra({ rows: [rowOf(target, task, st, res.http, null, at, tries)], ...(st === "blocked" ? { pause: new URL(res.finalUrl).hostname } : {}) });
  }
  const finalHost = new URL(res.finalUrl).hostname;
  const moved = finalHost !== task.host ? { final_host: finalHost } : {};
  const feed = feedOf(res.body);
  if (feed) return withExtra({ rows: [rowOf(target, task, "ok", res.http, { ...feed, feed_host: finalHost }, at, tries)], feed: true });
  if (!task.home) return withExtra({ rows: [rowOf(target, task, "not_feed", res.http, Object.keys(moved).length ? moved : null, at, tries)] });
  const href = discoverFeed(res.body);
  const found = href ? feedUrl(href, res.finalUrl) : null;
  const rows = [rowOf(target, task, "not_feed", res.http, { discovered: found?.url ?? null, ...moved }, at, tries)];
  if (found?.off) rows.push(rowOf(target, { ...task, url: found.off }, "off_domain", null, { why: "another domain" }, at, 1));
  return withExtra({ rows });
}

export function legistarRows(rec, task, res, at, tries, target = rec.target_key) {
  if (res.status === "ok") {
    const data = parse(res.body, null);
    return { rows: [rowOf(target, task, Array.isArray(data) ? "ok" : "not_found", res.http, { slug: task.url.split("/")[4] }, at, tries)] };
  }
  if (res.status === "http") {
    if (res.http >= 500 && String(res.body).includes(NOT_SET_UP)) return { rows: [rowOf(target, task, "not_found", res.http, { why: "client not set up" }, at, tries)] };
    if (res.http === 403 || res.http === 429) return { rows: [rowOf(target, task, "blocked", res.http, null, at, tries)], pause: task.host };
    if (res.http >= 500) return { rows: [rowOf(target, task, "error", res.http, null, at, tries)] };
    return { rows: [rowOf(target, task, "not_found", res.http, null, at, tries)] };
  }
  return { rows: [rowOf(target, task, res.status === "refused" && res.why === "robots" ? "robots" : "error", null, { why: res.why }, at, tries)] };
}

// The efts search-index answer -> [{ name, cik }], read defensively (hits.hits[]._source and _id).
export function eftsCandidates(data) {
  const hits = Array.isArray(data?.hits?.hits) ? data.hits.hits : [];
  const out = [];
  for (const h of hits.slice(0, 20)) {
    const src = h?._source || {};
    let name = typeof src.entity === "string" ? src.entity : Array.isArray(src.display_names) ? String(src.display_names[0] ?? "") : typeof src.name === "string" ? src.name : "";
    const cikM = /\(CIK\s*(\d{1,10})\)/i.exec(name) || /^(\d{1,10})$/.exec(String(h?._id ?? "")) || /^(\d{1,10})$/.exec(String(src.cik ?? ""));
    name = name.replace(/\s*\((?:CIK\s*)?[^()]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
    if (name && cikM) out.push({ name, cik: String(Number(cikM[1])) });
  }
  return out;
}

// The SEC name probe: efts robots (once), then the search; an exact dedupe-key match reads the
// submissions JSON. Under the SEC lease (taken by the caller). -> { rows, ids? }
async function runSec(rec, task, ctx) {
  const at = ctx.at;
  const tries = (Number(task.tries) || 0) + 1;
  const ua = secUserAgent(ctx.env);
  const rk = robotsKey("efts.sec.gov");
  const stored = ctx.robots.get("efts.sec.gov");
  const robotsTask = { kind: "robots", url: "https://efts.sec.gov/robots.txt", origin: "auto" };
  const out = { rows: [] };
  let text = parse(stored?.detail, {})?.text ?? null;
  if (stored?.status === "blocked" || stored?.status === "robots") return { rows: [rowOf(rec.target_key, task, "robots", null, { why: "efts robots" }, at, tries)] };
  if (!fresh(stored, ctx.now, ROBOTS_MS)) {
    ctx.fetches++;
    const r = await fetchPage(robotsTask.url, ua);
    if (r.status === "http_403" || r.status === "http_429" || r.status === "blocked") {
      out.rows.push(rowOf(rk, robotsTask, "blocked", 403, null, at, 1), rowOf(rec.target_key, task, "robots", null, { why: "efts robots refused" }, at, tries));
      out.pause = SEC_HOST;
      return out;
    }
    text = r.status === "ok" ? String(r.html).slice(0, 32_000) : "";
    out.rows.push(rowOf(rk, robotsTask, "ok", null, { text }, at, 1));
  }
  if (!robotsAllows(text ?? "", "/LATEST/search-index", ROBOTS_AGENT)) {
    out.rows.push(rowOf(rec.target_key, task, "robots", null, { why: "efts robots disallow" }, at, tries));
    return out;
  }
  ctx.fetches++;
  const s = await fetchPage(task.url, ua, { accept: "application/json" });
  if (s.status !== "ok") {
    const refused = s.status === "http_403" || s.status === "http_429" || s.status === "blocked";
    out.rows.push(rowOf(rec.target_key, task, refused ? "blocked" : "error", null, { why: s.status }, at, tries));
    if (refused) out.pause = SEC_HOST;
    return out;
  }
  const cands = eftsCandidates(parse(s.html, null));
  const exact = cands.find((c) => dedupeKey(c.name) === rec.target_key);
  if (!exact) {
    out.rows.push(rowOf(rec.target_key, task, cands.length ? "possible" : "not_found", 200, { possible: cands.slice(0, 3) }, at, tries));
    return out;
  }
  ctx.fetches++;
  const sub = await fetchPage(`https://data.sec.gov/submissions/CIK${exact.cik.padStart(10, "0")}.json`, ua, { accept: "application/json" });
  if (sub.status === "http_403" || sub.status === "http_429" || sub.status === "blocked") out.pause = SEC_HOST;
  const d = sub.status === "ok" ? parse(sub.html, {}) : {};
  const detail = { cik: exact.cik, name: typeof d?.name === "string" ? d.name : exact.name, tickers: Array.isArray(d?.tickers) ? d.tickers.slice(0, 5) : [],
    exchanges: Array.isArray(d?.exchanges) ? d.exchanges.slice(0, 5) : [], former: (Array.isArray(d?.formerNames) ? d.formerNames : []).slice(0, 5).map((f) => f?.name).filter(Boolean) };
  out.rows.push(rowOf(rec.target_key, task, "ok", 200, detail, at, tries));
  out.ids = [{ kind: "cik", value: exact.cik, from: "sec_cik", match: "exact" }];
  return out;
}

// --- The stage's probe tick ----------------------------------------------------------------------------
const UPSERT_SQL = `INSERT INTO feed_probes (target_key, kind, url, origin, status, http, tries, detail, checked_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
  ON CONFLICT (target_key, kind, url, origin) DO UPDATE SET status = excluded.status, http = excluded.http, tries = excluded.tries,
    detail = excluded.detail, checked_at = excluded.checked_at`;
export const ROWS_SQL = `SELECT id, target_key, kind, url, origin, status, http, tries, detail, checked_at FROM feed_probes
  WHERE target_key IN (SELECT value FROM json_each(?1)) LIMIT 500`;

// rows: due recommendations { id, universe_id, kind, target_key, name, proposal, evidence }.
// -> { fetches, capped, results: [{ id, done, next_at, feeds, ids }] }. Writes feed_probes and the two
// meta keys only; recommend.js updates the recommendations.
export async function runProbes(env, rows, { now = Date.now(), fetchImpl = fetch, budgetMs = PROBE_BUDGET_MS, deadline } = {}) {
  const db = env.DB;
  const at = nowIso(now);
  const day = at.slice(0, 10);
  const dayRow = parse(await getMeta(db, DAY_META), null);
  let used = dayRow && dayRow.day === day ? Number(dayRow.n) || 0 : 0;
  const daily = probeDaily(env);
  const pauses = parse(await getMeta(db, PAUSE_META), {}) || {};
  // The robots.txt rows read with the targets': each domain host's, its www. form (or the bare form of a
  // www. host: the usual redirect), Legistar's and efts'; then, in a second read only when needed, those
  // of the other hosts the stored rows name (a discovered feed's host, a redirect's final host).
  const hostsOf = new Set();
  for (const r of rows) {
    const d = domainOf(r);
    if (d) hostsOf.add(d.host).add(d.host.startsWith("www.") ? d.host.slice(4) : `www.${d.host}`);
    for (const h of irHosts(r)) hostsOf.add(h);
  }
  const keys = [...new Set([...rows.map((r) => r.target_key), ...[...hostsOf, LEGISTAR_HOST, "efts.sec.gov"].map(robotsKey)])];
  const stored = (await db.prepare(ROWS_SQL).bind(JSON.stringify(keys)).all())?.results || [];
  const more = new Set();
  for (const r of stored) {
    if (r.kind === "robots" || r.kind === "sec_cik") continue;
    const d = parse(r.detail, {}) || {};
    for (const h of [d.final_host, d.discovered ? safeHttpsUrl(d.discovered)?.hostname : null]) if (h && hostAllowed(h) && !keys.includes(robotsKey(h))) more.add(robotsKey(h));
  }
  if (more.size) {
    keys.push(...more);
    stored.push(...((await db.prepare(ROWS_SQL).bind(JSON.stringify([...more])).all())?.results || []));
  }
  const robots = new Map(stored.filter((r) => r.kind === "robots" && r.target_key.startsWith("host:")).map((r) => [r.target_key.slice(5), r]));
  const usedHosts = new Set();
  const ctx = { env, at, now, fetchImpl, robots, fetches: 0, spare: 0, usedHosts, paused: (h) => Boolean(pauses[h] && pauses[h] > at) };
  // Plan: one fetch per host, PROBE_FETCHES in all, the daily cap. An SEC name probe reserves 3
  // (efts robots, the search, the submissions JSON); what is left pays for redirect hops.
  const total = Math.max(0, Math.min(PROBE_FETCHES, daily - used));
  const plans = rows.map((r) => ({ rec: r, ...planRec(r, stored, robots, now) }));
  // SEC name probes keep the SEC pauses: the probes' own pause of efts.sec.gov (a 403 or 429 from any
  // SEC request) and the SEC parties pass's pause (read only when an SEC probe is planned).
  const secPause = plans.some((p) => p.tasks.some((t) => t.sec)) ? await getMeta(db, SEC_PAUSE_META) : null;
  const secPausedUntil = [ctx.paused(SEC_HOST) ? pauses[SEC_HOST] : null, secPause && secPause > at ? secPause : null].filter(Boolean).sort().at(-1) ?? null;
  const run = [];
  const wanted = plans.reduce((n, p) => n + p.tasks.length, 0);
  let secTasks = [];
  for (const p of plans) {
    for (const t of p.tasks) {
      if (t.sec) { if (!secTasks.length && !secPausedUntil) secTasks.push({ p, t }); continue; }
      if (ctx.paused(t.host) || usedHosts.has(t.host)) continue;
      if (run.length >= total) break;
      usedHosts.add(t.host);
      run.push({ p, t });
    }
  }
  if (total - run.length < 3) secTasks = [];
  ctx.spare = total - run.length - (secTasks.length ? 3 : 0);
  const capped = wanted > 0 && daily - used <= PROBE_FETCHES && run.length + secTasks.length < wanted && total < PROBE_FETCHES;
  const results = new Map(rows.map((r) => [r.id, { rows: [], ids: [] }]));
  const newPauses = {};
  const t0 = Date.now();
  const end = Math.min(deadline ?? Infinity, t0 + budgetMs);
  const work = (async () => {
    const settledAll = await Promise.allSettled(run.map(async ({ p, t }) => {
      const r = await runTask(p.rec, t, ctx);
      return { p, r };
    }));
    for (const s of settledAll) {
      if (s.status !== "fulfilled") continue;
      const { p, r } = s.value;
      results.get(p.rec.id).rows.push(...r.rows);
      if (r.pause) newPauses[r.pause] = nowIso(now + HOST_PAUSE_MS);
      if (r.robots) robots.set(r.robots.host, r.rows[0]);
    }
    if (secTasks.length && env.CONTACT_EMAIL && Date.now() < end) {
      const until = secLeaseUntil(at);
      if (await takeSecLease(db, at)) {
        try {
          for (const { p, t } of secTasks) {
            const r = await runSec(p.rec, t, ctx);
            results.get(p.rec.id).rows.push(...r.rows);
            if (r.ids) results.get(p.rec.id).ids.push(...r.ids);
            if (r.pause) newPauses[r.pause] = nowIso(now + HOST_PAUSE_MS);
          }
        } finally { await releaseSecLease(db, until); }
      }
    }
  })();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve("late"), Math.max(0, end - Date.now())); });
  const how = await Promise.race([work.then(() => "done"), late]);
  clearTimeout(timer);
  // Late results are dropped: what finished in time is written, the rest is due again next tick.
  const writes = [];
  for (const r of results.values()) for (const row of r.rows) {
    writes.push(db.prepare(UPSERT_SQL).bind(row.target_key, row.kind, row.url, row.origin, row.status, row.http, row.tries, row.detail, row.checked_at));
  }
  if (ctx.fetches) writes.push(setMeta(db, DAY_META, JSON.stringify({ day, n: used + ctx.fetches })));
  if (Object.keys(newPauses).length) {
    const keep = Object.fromEntries(Object.entries(pauses).filter(([, v]) => v > at));
    writes.push(setMeta(db, PAUSE_META, JSON.stringify({ ...keep, ...newPauses })));
  }
  if (writes.length) await db.batch(writes);
  // What each recommendation's probes now are.
  for (const r of results.values()) for (const row of r.rows) if (!keys.includes(row.target_key)) keys.push(row.target_key);
  const after = writes.length ? (await db.prepare(ROWS_SQL).bind(JSON.stringify(keys)).all())?.results || [] : stored;
  const robotsAfter = new Map(after.filter((r) => r.kind === "robots" && r.target_key.startsWith("host:")).map((r) => [r.target_key.slice(5), r]));
  // A row none of whose fetches could start this tick waits for what blocks it: a host pause, the SEC
  // pause, the daily cap (the next UTC day), no contact address (an hour); a fetch that only lost this
  // tick's host or fetch share keeps it due now.
  const launched = new Set([...run, ...(env.CONTACT_EMAIL ? secTasks : [])].map(({ p }) => p.rec.id));
  const pausedUntil = (h) => newPauses[h] || (pauses[h] && pauses[h] > at ? pauses[h] : null);
  const capLeft = daily - used - ctx.fetches > 0;
  const nextDay = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
  const blockedUntil = (tasks) => {
    let until = Infinity;
    for (const t of tasks) {
      let u = null;
      if (!capLeft) u = nextDay;
      else if (t.sec) {
        const sp = [pausedUntil(SEC_HOST), secPausedUntil].filter(Boolean).sort().at(-1);
        u = sp ? Date.parse(sp) : !env.CONTACT_EMAIL ? now + 3_600_000 : null;
      } else if (pausedUntil(t.host)) u = Date.parse(pausedUntil(t.host));
      if (u == null || !Number.isFinite(u)) return null;
      until = Math.min(until, u);
    }
    return Number.isFinite(until) ? until : null;
  };
  const out = [];
  for (const rec of rows) {
    const plan = planRec(rec, after, robotsAfter, now);
    const feeds = after.filter((r) => r.target_key === rec.target_key && r.status === "ok" && r.kind !== "robots" && r.kind !== "sec_cik"
      && (r.origin === "auto" || r.origin === `owner:${rec.universe_id}`)).map((r) => r.id).sort((a, b) => a - b);
    const waits = plan.tasks.length && !launched.has(rec.id) ? blockedUntil(plan.tasks) : null;
    const next = waits ?? (plan.tasks.length ? null : plan.waitUntil);
    out.push({ id: rec.id, done: plan.tasks.length === 0 && plan.waitUntil == null, next_at: next ? nowIso(next) : null,
      feeds, ids: results.get(rec.id).ids });
  }
  return { fetches: ctx.fetches, capped, late: how === "late", results: out };
}

// --- The admin route: one probe, written nowhere ---------------------------------------------------------
const PROBE_KINDS = ["legistar_client", "newsroom_rss", "ir_page", "robots", "sec_cik"];
export async function recProbeRoute(env, body, who, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!recsOn(env)) return json({ error: "recommendations are off" }, 409);
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const kind = typeof b.kind === "string" ? b.kind : "";
  if (!PROBE_KINDS.includes(kind)) return json({ error: `kind must be one of ${PROBE_KINDS.join(", ")}` }, 400);
  const at = nowIso(now);
  // Redirects stay on the first host's registrable domain.
  const sameDomain = (host) => (x) => (registrableDomain(x.hostname) === registrableDomain(host) ? null : "off_domain");
  if (kind === "legistar_client") {
    const slug = typeof b.slug === "string" ? b.slug.trim().toLowerCase() : "";
    if (!/^[a-z0-9-]{1,60}$/.test(slug)) return json({ error: "slug must be a Legistar client slug (letters, digits, -)" }, 400);
    const task = { kind, url: legistarUrl(slug), host: LEGISTAR_HOST, origin: "auto" };
    const res = await probeFetch(task.url, { accept: "application/json", hop: sameDomain(LEGISTAR_HOST), fetchImpl });
    const row = legistarRows({ target_key: `legistar:${slug}` }, task, res, at, 1).rows[0];
    return json({ status: row.status, http: row.http, detail: parse(row.detail, null) });
  }
  if (kind === "sec_cik") {
    const name = candidateName(b.name);
    if (!name) return json({ error: "name must be a company name" }, 400);
    if (!env.CONTACT_EMAIL) return json({ error: "CONTACT_EMAIL is not set: no SEC request" }, 409);
    const until = secLeaseUntil(at);
    if (!await takeSecLease(env.DB, at)) return json({ error: "SEC lease held: retry" }, 409);
    try {
      const ctx = { env, at, now, robots: new Map(), fetches: 0 };
      const rec = { target_key: dedupeKey(name), name };
      const r = await runSec(rec, { kind, url: `https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(name)}`, origin: "auto", tries: 0 }, ctx);
      const row = r.rows[r.rows.length - 1];
      return json({ status: row.status, http: row.http, detail: parse(row.detail, null) });
    } finally { await releaseSecLease(env.DB, until); }
  }
  const u = safeHttpsUrl(typeof b.url === "string" ? b.url : "");
  if (!u) return json({ error: "url must be an https URL with no port, IP literal, localhost or workers.dev host" }, 400);
  const rb = await probeFetch(`https://${u.hostname}/robots.txt`, { accept: "text/plain,*/*", hop: sameDomain(u.hostname), fetchImpl });
  const text = rb.status === "ok" ? rb.body : "";
  const path = u.pathname + u.search;
  if (kind === "robots") return json({ status: rb.status === "http" && (rb.http === 403 || rb.http === 429) ? "blocked" : "ok", http: rb.http ?? null, detail: { allows: robotsAllows(text, path) } });
  if (rb.status === "http" && (rb.http === 403 || rb.http === 429)) return json({ status: "blocked", http: rb.http, detail: null });
  if (!robotsAllows(text, path)) return json({ status: "robots", http: null, detail: { why: "robots.txt" } });
  const sameHost = (x) => (x.hostname === u.hostname ? null : "another host");
  const res = await probeFetch(u.href, { hop: sameHost, fetchImpl });
  if (res.status !== "ok") return json({ status: res.status === "http" ? (res.http === 404 ? "not_found" : "error") : res.status === "refused" ? "off_domain" : "error", http: res.http ?? null, detail: { why: res.why ?? null } });
  const feed = feedOf(res.body);
  if (feed) return json({ status: "ok", http: res.http, detail: { ...feed, feed_host: u.hostname } });
  const href = discoverFeed(res.body);
  const f = href ? feedUrl(href, res.finalUrl) : null;
  if (!f) return json({ status: "not_feed", http: res.http, detail: { discovered: null } });
  if (f.off) return json({ status: "off_domain", http: res.http, detail: { discovered: f.off } });
  const fr = await probeFetch(f.url, { hop: (x) => (registrableDomain(x.hostname) === registrableDomain(u.hostname) ? null : "off_domain"), fetchImpl });
  const ff = fr.status === "ok" ? feedOf(fr.body) : null;
  return json({ status: ff ? "ok" : "not_feed", http: fr.http ?? null, detail: ff ? { ...ff, feed_host: new URL(fr.finalUrl).hostname, url: f.url } : { discovered: f.url } });
}
