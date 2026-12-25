// Two made-up analysts (a00 and a99) with earnings summaries on: the real builds, Workers, feed, shared transcript reader and schemas
// of isolation.js, plus a made-up internet (SEC, company sites, the transcript site, the routine's start
// address) and a made-up routine that claims and posts as the real one does. Nothing here reaches the network.
// Companies, people and texts are invented. Exports only.
import { mock } from "node:test";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { builtCopy, editJson, loadBuilt } from "./copies.js";
import { COPIES, changedTables, feedRowsOf, freshWorker, keyOf, makePair, mark, marksIn, otherOf, pushesOf, runCopy, snapshot, tableNames, tokensOf } from "./isolation.js";
import { addRow } from "./feed.js";
import { setDesk } from "./feed-site.js";
import { here } from "../../feed/src/desk.js";
import { REPO } from "../../scripts/copy/common.mjs";

export const MIN = 60_000, HOUR = 60 * MIN;
export const DAY0 = Date.parse("2026-12-15T19:00:00.000Z");      // 14:00 in New York
export const RELEASE_AT = Date.parse("2026-12-15T21:05:00.000Z"); // 16:05
export const CALLS_AT = Date.parse("2026-12-15T21:30:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

// --- The clock: virtual, and the Worker's own polite waits (SEC, the transcript site) move it instead of sleeping -------
export function startClock(at) {
  mock.timers.enable({ apis: ["Date"], now: at });
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => {
    if (ms > 0 && /\b(?:secPace|realSleep)\b/.test(new Error().stack)) { mock.timers.setTime(Date.now() + Math.ceil(ms)); return real(fn, 0, ...a); }
    return real(fn, ms, ...a);
  };
  return () => { globalThis.setTimeout = real; mock.timers.reset(); };
}
export const goTo = (ms) => { if (ms > Date.now()) mock.timers.setTime(ms); };

// --- The secret words: one stem for each analyst, letters only so that the number checker never touches them --------------
export const STEM = { a00: "amberwolf", a99: "cobaltfern" };
export const word = (copy, place) => `${STEM[copy]}${place}`;
export const wordsIn = (copy, text) => [...new Set(String(text).toLowerCase().match(new RegExp(`${STEM[copy]}[a-z]*`, "g")) ?? [])].sort();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// --- The companies --------------------------------------------------------------------------------------------------------
// Who holds each one, and how: coverage, aux or nobody.
export const CO = {
  TST: { name: "Testco Holdings, Inc.", short: "Testco Holdings", entity: "testco", cik: 1234, a00: "coverage", a99: "coverage" },
  TSX: { name: "Samplex Systems, Inc.", short: "Samplex Systems", entity: "samplex", cik: 2001, a00: "coverage", a99: null, site: "https://samplex.example.org" },
  TSO: { name: "Orchard Robotics Corp.", short: "Orchard Robotics", entity: "orchard_robotics", cik: 2002, a00: null, a99: "coverage", site: "https://orchard.example.com" },
  EXR: { name: "Example Robotics, Inc.", short: "Example Robotics", entity: "example_robotics", cik: 3001, a00: "coverage", a99: "aux" },
  EXS: { name: "Example Satellite Corp.", short: "Example Satellite", entity: "example_satellite", cik: 4001, a00: "aux", a99: "coverage" },
  EXF: { name: "Example Foundry Corp.", short: "Example Foundry", entity: "example_foundry", cik: 5001, a00: "aux", a99: "aux", site: "https://foundry.example.com" },
};
export const TICKERS = Object.keys(CO);
// What belongs to one analyst alone, in every form it is written: the copy's own id, and the company that only this one
// follows. The other must hold none of these.
export const ONLY = {
  a00: [/\ba00\b/, /samplex/i, /\bTSX\b/, /\bedgar_2001\b/, /data\/2001\//, /stocks\/tsx\//],
  a99: [/\ba99\b/, /orchard/i, /\bTSO\b/, /\bedgar_2002\b/, /data\/2002\//, /stocks\/tso\//],
};
const secRow = (t, list) => ({ name: CO[t].name, entity: CO[t].entity, ticker: t, list, status: "public", lane: list === "covered" ? "covered_sec" : "aux_public", adapter: "edgar",
  endpoint: "", config: { cik: String(CO[t].cik) }, affects: [], role: null, terms: null });

// --- The builds: the fixtures of test/fixtures/copies plus the companies above; the analyst's words in the sheets and rules -
export async function buildEarningsPair({ switches = {} } = {}) {
  const built = {};
  for (const copy of COPIES) {
    built[copy] = await builtCopy(copy, { edit: (dir) => {
      const own = TICKERS.filter((t) => CO[t][copy]);
      editJson(join(dir, "sources.json"), (s) => {
        for (const t of own) {
          const list = CO[t][copy] === "coverage" ? "covered" : "aux";
          if (!s.rows.some((r) => r.adapter === "edgar" && Number(r.config.cik) === CO[t].cik)) s.rows.push(secRow(t, list));
        }
      });
      const sheets = join(dir, "rubric", "companies"), model = readFileSync(join(sheets, "TST.md"), "utf8");
      for (const t of own.filter((x) => CO[x][copy] === "coverage")) {
        const at = join(sheets, `${t}.md`);
        let md;
        try { md = readFileSync(at, "utf8"); } catch { md = model.replaceAll("Testco Holdings, Inc.", CO[t].name).replace(/terms: \[.*\]/, `terms: ["${CO[t].short}"]`).replaceAll("TST", t); }
        const place = t.toLowerCase();
        md = md.replace('base_basis: "made-up guidance midpoint"', `base_basis: "made-up guidance midpoint, ${word(copy, `front${place}`)}"`)
          .replace("1. Plant count.", `1. Plant count, the made-up view ${word(copy, `sheet${place}`)}.`)
          .replace("annual results.", `annual results, ${word(copy, `calendar${place}`)}.`);
        if (wordsIn(copy, md).length !== 3) throw new Error(`${copy} ${t}: the sheet took ${wordsIn(copy, md).length} words, not 3`);
        writeFileSync(at, md);
        editJson(join(dir, "rubric", "own-names.json"), (n) => { n.names[t] ??= [{ phrase: CO[t].short, case: "i" }]; });
        editJson(join(dir, "rubric", "key-accounts.json"), (k) => { k.company_names[t] ??= [CO[t].short]; k[t] ??= []; });
      }
      appendFileSync(join(dir, "rubric", "analyst-rules.md"), `\n- A made-up rule: ${word(copy, "rule")} ${mark(copy, "rubric")}\n`);
      editJson(join(dir, "copy.json"), (c) => { c.switches = { ...c.switches, ...switches }; });
    } });
  }
  return built;
}

// --- The made-up internet --------------------------------------------------------------------------------------------------
const VERIFY = join(REPO, "test", "fixtures", "earnings", "verify");
const TEXT = { release: readFileSync(join(VERIFY, "release.txt"), "utf8"), transcript: readFileSync(join(VERIFY, "transcript.txt"), "utf8") };
const named = (t, s) => s.replaceAll("Testco Corp.", CO[t].name).replaceAll("NASDAQ: TST", `NASDAQ: ${t}`).replaceAll("(TST)", `(${t})`).replaceAll("Testco", CO[t].short)
  .replaceAll("TESTCO CORP.", CO[t].name.toUpperCase()).replaceAll("November 10, 2026", "December 15, 2026");
export const releaseText = (t) => named(t, TEXT.release);
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><main>${body}</main></body></html>`;
const paras = (text) => text.split(/\n\n+/).map((p) => (/\s{4,}/.test(p) ? `<pre>${p}</pre>` : `<p>${p.replace(/\n/g, "<br>")}</p>`)).join("\n");
const acc = (t, n) => `000000${CO[t].cik}-26-${String(n).padStart(6, "0")}`;
const folder = (t, n) => `https://www.sec.gov/Archives/edgar/data/${CO[t].cik}/${acc(t, n).replace(/-/g, "")}/`;
export const filingUrl = (t, n = 1) => `${folder(t, n)}${acc(t, n)}-index.htm`;
export const releaseTitle = (t) => `${CO[t].name}: 8-K [Items 2.02, 9.01] filed 2026-12-15`;
const transcriptUrl = (t) => `https://stockanalysis.com/stocks/${t.toLowerCase()}/transcripts/${CO[t].cik}-q3-2026/`;
export function transcriptPageFor(t) {
  const turns = named(t, TEXT.transcript).split(/\n\n+/).filter((p) => /^[\w ]+: /.test(p)).map((p) => { const i = p.indexOf(": "); return [p.slice(0, i), p.slice(i + 2).split(/(?<=\.)\s+/)]; });
  turns[1][1].push(...Array.from({ length: 60 }, (_, i) => `This is made-up sentence ${i + 1} about the ${CO[t].short} widget line and its invented customers.`));
  return `<!doctype html><html><head><title>${CO[t].name} (${t}) Q3 2026 Earnings Call Transcript</title></head><body><main><h1>Earnings Call: Q3 2026</h1><div>Dec 15, 2026</div>
<section aria-label="Full transcript">${turns.map(([who, says]) => `<div><div class="text-lg font-bold">${who}</div><p>${says.map((s) => `<span class="transcript-sentence">${s}</span>`).join(" ")}</p></div>`).join("\n")}</section></main></body></html>`;
}
export const pasteUrl = (copy) => `${CO.EXF.site}/ir/q3-2026-call?ref=${word(copy, "paste")}`;
export const fireOf = (copy) => ({ EARNINGS_FIRE_URL: `https://api.anthropic.com/v1/claude_code/routines/trig_${word(copy, "start")}/fire`, EARNINGS_FIRE_TOKEN: `made-up-${copy}-start-token` });

// The answer of an address, or null for one that does not exist (or is not out yet).
function internet(url, init) {
  const u = new URL(url), html = (body) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
  const out = Date.now() >= RELEASE_AT;
  if (u.hostname === "api.anthropic.com") {
    const copy = COPIES.find((c) => fireOf(c).EARNINGS_FIRE_URL === url);
    if (!copy) return new Response("{}", { status: 404 });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${fireOf(copy).EARNINGS_FIRE_TOKEN}`) return new Response("{}", { status: 401 });
    return Response.json({ claude_code_session_id: `session_${word(copy, "session")}` });
  }
  if (u.hostname === "stockanalysis.com") {
    if (u.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /e/\n", { headers: { "content-type": "text/plain" } });
    if (u.pathname === "/terms-of-use/") return html(page("Terms", "<h1>Terms of Use</h1><p>Made-up terms for tests. Crawlers that follow robots.txt are welcome.</p>"));
    const t = TICKERS.find((x) => u.pathname.startsWith(`/stocks/${x.toLowerCase()}/transcripts/`));
    if (!t || t === "EXF") return null;
    if (url === transcriptUrl(t)) return Date.now() >= RELEASE_AT + 60 * MIN ? html(transcriptPageFor(t)) : null;
    return html(page(`${CO[t].name} (${t}) Transcripts`, Date.now() >= RELEASE_AT + 60 * MIN ? `<ul><li><a href="${new URL(transcriptUrl(t)).pathname}" class="x">Earnings Call: Q3 2026</a><div>Dec 15, 2026</div></li></ul>` : "<p>None yet.</p>"));
  }
  for (const t of TICKERS) {
    if (url.startsWith(folder(t, 1)) && out) {
      if (url === filingUrl(t)) return html(`<html><body><table class="tableFile"><tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th><th>Size</th></tr>
<tr><td>1</td><td>8-K</td><td><a href="${new URL(folder(t, 1)).pathname}form8k.htm">form8k.htm</a></td><td>8-K</td><td>1000</td></tr>
<tr><td>2</td><td>PRESS RELEASE</td><td><a href="${new URL(folder(t, 1)).pathname}ex991.htm">ex991.htm</a></td><td>EX-99.1</td><td>1000</td></tr></table></body></html>`);
      if (url.endsWith("/form8k.htm")) return html(page("8-K", `<p>Item 2.02 Results of Operations. ${CO[t].name} issued a press release today, furnished as Exhibit 99.1.</p>`));
      if (url.endsWith("/ex991.htm")) return html(page(`${CO[t].name} Reports Third Quarter 2026 Results`, paras(releaseText(t))));
    }
    if (CO[t].site && url === `${CO[t].site}/news/q3-2026-results` && out) return html(page(`${CO[t].name} Reports Third Quarter 2026 Results`, paras(releaseText(t))));
  }
  if (url.startsWith(`${CO.EXF.site}/ir/q3-2026-call`)) return html(page(`${CO.EXF.name} Q3 2026 call`, `<h1>${CO.EXF.name}: Third Quarter 2026 call, December 15, 2026</h1>${paras(named("EXF", TEXT.transcript))}
<p>${Array.from({ length: 30 }, (_, i) => `This is made-up sentence ${i + 1} about the ${CO.EXF.short} line.`).join(" ")}</p>`));
  return null;
}

// --- The pair ---------------------------------------------------------------------------------------------------------------
export const earningsToken = (copy) => tokensOf(copy).EARNINGS_TOKEN;
// A running copy on the made-up internet. c.out: every request it sent out, with its headers.
export async function online(built, env, { guarded = true } = {}) {
  const loaded = await loadBuilt(built.dir), w = await freshWorker(loaded.imp, { guarded }), out = [];
  const on = (handler) => (first, e, ctx) => {
    const caught = globalThis.fetch; // isolation.js's own catcher, which puts the real one back
    globalThis.fetch = async (u, init) => {
      const url = String(u?.url ?? u);
      out.push({ at: iso(Date.now()), url, method: init?.method ?? "GET", headers: JSON.stringify([...new Headers(init?.headers)]), body: typeof init?.body === "string" ? init.body : init?.body ? "(bytes)" : null });
      return (url.startsWith("https://fcm.googleapis.com/") ? null : internet(url, init)) ?? caught(u, init);
    };
    return handler.call(w, first, e, ctx);
  };
  const c = await runCopy(built, env, { loaded, worker: { fetch: on(w.fetch), scheduled: on(w.scheduled) } });
  c.out = out;
  return c;
}
export async function earningsPair(built, { on = true, env = {} } = {}) {
  const read = []; // what the shared reader asked the transcript site for
  const site = async (u, init) => { read.push({ at: iso(Date.now()), url: String(u), headers: JSON.stringify([...new Headers(init?.headers)]) }); return internet(String(u), init) ?? new Response(null, { status: 404 }); };
  const pair = await makePair(built, { site, env: Object.fromEntries(COPIES.map((c) => [c, { ...(on ? fireOf(c) : {}), ...env[c] }])) });
  pair.read = read;
  setDesk(pair.feed, { stopped: 0 });
  for (const copy of COPIES) pair[copy] = await online(built[copy], pair[copy].env);
  return pair;
}
// The main Zenith's part of the shared reader, as its own five minutes do it: it reads nothing here and only checks in.
export async function mainChecksIn(pair, at) { goTo(at); await here(pair.feed, { paused_until: null, reason: null, unconfirmed: [], waiting_since: null }, { now: Date.now() }); }
// The full tick of a copy in the five minutes that start at `at`, on its own minute.
export async function fullTick(c, at) {
  const t = Math.floor(at / (5 * MIN)) * 5 * MIN + Number(c.env.TICK_OFFSET_MIN) * MIN;
  goTo(t);
  return c.tick("* * * * *", t);
}

// --- The watch list, as the owner would load it ------------------------------------------------------------------------------
// The seeding of the covered list leaves the short names (aliases) and the company's own hosts empty in a copy, so the
// administrator adds them; the auxiliary rows are loaded whole.
export const coverageWatchRows = (rows) => rows.filter((w) => w.pipeline === "coverage").map((w) => ({ pipeline: "coverage", subject: w.subject, display_name: w.display_name, ticker: w.ticker, cik: w.cik,
  source_keys: w.source_keys, aliases: [CO[w.subject].short], ir_hosts: CO[w.subject].site ? [new URL(CO[w.subject].site).hostname] : [], transcript_source: w.transcript_source }));
export const auxWatchRows = (built, copy) => TICKERS.filter((t) => CO[t][copy] === "aux").map((t) => ({ pipeline: "aux", subject: CO[t].entity, display_name: CO[t].name, ticker: t,
  cik: String(CO[t].cik).padStart(10, "0"), source_keys: [keyOf(built[copy], CO[t].entity)], aliases: [CO[t].short], ir_hosts: CO[t].site ? [new URL(CO[t].site).hostname] : [],
  transcript_source: t === "EXF" ? null : `stockanalysis:${t.toLowerCase()}` }));

// --- The releases in the shared pool -------------------------------------------------------------------------------------------
// Samplex and Orchard publish on their own sites, the rest with the SEC.
export function publish(pair) {
  for (const t of TICKERS) {
    const own = t === "TSX" || t === "TSO", holder = COPIES.find((c) => CO[t][c]);
    addRow(pair.feed, keyOf(pair.built[holder], CO[t].entity, own ? (t === "TSX" ? "wp_json" : "rss") : "edgar"), own
      ? { first_seen: iso(RELEASE_AT), title: `${CO[t].name} Reports Third Quarter 2026 Results`, url: `${CO[t].site}/news/q3-2026-results` }
      : { first_seen: iso(RELEASE_AT), title: releaseTitle(t), url: filingUrl(t) });
  }
}

// Dates that Samplex and Orchard announced beforehand (a notice, not a result).
export function announce(pair) {
  for (const [t, adapter] of [["TSX", "wp_json"], ["TSO", "rss"]]) {
    const holder = COPIES.find((c) => CO[t][c]);
    addRow(pair.feed, keyOf(pair.built[holder], CO[t].entity, adapter), { title: `${CO[t].name} to Report Third Quarter 2026 Results on December 15, 2026`, url: `${CO[t].site}/news/q3-date` });
  }
}

// --- The grader, for the releases: a grade with the analyst's own words, so that an alert carries them ---------------------------
export async function gradeReleases(c) {
  const run_id = word(c.copy, "run"), model = "made-up-model", base = { score: 90, read_source: true, confidence: 0.8, flags: ["reason:material"], tag: "News" };
  const cov = await c.call("/v1/queue/claim", "GRADER", { run_id, model, limit: 50 });
  const g = cov.items.length ? await c.call("/v1/grades", "GRADER", { claim_id: cov.claim_id, run_id, model, grades: cov.items.map((i) => ({ ...base, item_id: i.item_id, ticker: i.ticker,
    why: `A made-up reason: ${word(c.copy, "reason")}.`, headline: `Results are out, ${word(c.copy, "headline")}` })) }) : { rejected: [] };
  const aux = await c.call("/v1/aux/claim", "GRADER", { run_id, model, limit: 50 });
  const ga = aux.items.length ? await c.call("/v1/aux/grades", "GRADER", { claim_id: aux.claim_id, run_id, model, grades: aux.items.map((i) => ({ ...base, item_id: i.item_id, band: "lead", reads_through: [],
    entity: Object.values(CO).find((x) => i.title.startsWith(x.name))?.name, why: `A made-up reason: ${word(c.copy, "auxreason")}.`, headline: `Results are out, ${word(c.copy, "auxheadline")}` })) }) : { rejected: [] };
  return { graded: cov.items.length + aux.items.length, rejected: [...g.rejected, ...ga.rejected] };
}

// --- The routine ----------------------------------------------------------------------------------------------------------------
const CARD = Object.fromEntries(["coverage-first-take", "coverage-full", "aux-first-take", "aux-full"].map((n) => [n, JSON.parse(readFileSync(join(VERIFY, `${n}.json`), "utf8"))]));
// The summary the analyst's own routine writes: the made-up card of the checker's tests, with the analyst's words in it. That card has
// five auxiliary bullets, the last a topic, which this copy's format does not take: bullets cuts it.
export function write(copy, claim, { bullets = null } = {}) {
  const s = structuredClone(CARD[`${claim.format}-${claim.stage === "full" ? "full" : "first-take"}`]), at = claim.format === "coverage" ? "cov" : "aux", st = claim.stage === "full" ? "full" : "first";
  s.event_id = claim.event.id;
  s.bullets.find((b) => b.n === 2).text += ` A ${word(copy, `${at}${st}new`)} item.`;
  const last = s.bullets.find((b) => b.n === (claim.format === "coverage" ? 6 : 4));
  last.text = last.text.replace(/\.$/, `; a ${word(copy, `${at}${st}read`)} point.`);
  if (claim.format === "aux") s.chosen_tag = bullets === 5 ? word(copy, "topic") : null;
  s.detail.push(`${word(copy, `${at}${st}detail`)}: a made-up working note`);
  s.links.press_release = claim.texts.find((t) => t.kind === "release").url;
  const tr = claim.texts.find((t) => t.kind === "transcript" || t.kind === "remarks");
  s.links.transcript = tr ? tr.url : null;
  if (bullets) s.bullets = s.bullets.slice(0, bullets);
  return s;
}
// Answers every start this copy sent and has not answered yet. -> [{ event, stage, claim, claimText, tries: [{ bullets, status, error }], posted }]
export async function routine(c) {
  const token = c.env.EARNINGS_TOKEN, done = [];
  c.answered ??= 0;
  const starts = c.out.filter((r) => r.url === c.env.EARNINGS_FIRE_URL);
  for (const start of starts.slice(c.answered)) {
    c.answered++;
    const { text } = JSON.parse(start.body), [, event, stage] = /^event=(\d+) stage=(\w+)$/.exec(text);
    goTo(Date.now() + 60_000);
    const r = await c.fetch("/v1/earnings/claim", { token, body: { event_id: Number(event), stage } });
    if (r.status !== 200) { done.push({ event: Number(event), stage, status: r.status, text: r.text }); continue; }
    const claim = r.json, tries = [];
    const post = async (bullets) => {
      goTo(Date.now() + 20_000);
      const p = await c.fetch("/v1/earnings/summary", { token, body: { claim_id: claim.claim_id, summary: write(c.copy, claim, { bullets }) } });
      const n = write(c.copy, claim, { bullets }).bullets.length;
      tries.push({ bullets: n, status: p.status, answer: p.json });
      return p;
    };
    // A full auxiliary card is offered both ways, the shape this build does not take first.
    if (claim.format === "aux" && claim.stage === "full") { const takes = claim.limits.bullets[1]; await post(takes === 5 ? 4 : 5); await post(takes); } else await post(null);
    done.push({ event: claim.event.id, stage: claim.stage, status: 200, subject: claim.event.subject, format: claim.format, claim, claimText: r.text, tries, posted: tries.at(-1).status === 200 });
  }
  (c.wrote ??= []).push(...done);
  return done;
}

// --- Everything one can read -----------------------------------------------------------------------------------------------------
// Every read route with the administrator's token and every page of a signed-in reader, for every company of either
// analyst, every event number and every item. asked: the words in the address itself, which a page may repeat.
export async function lookAll(c, words = []) {
  const { ALLOW } = await c.imp("index.js"), { ROUTES } = await c.imp("portal.js");
  const db = c.dbs.DB, ids = (sql) => db.rows(sql).map((r) => r.id);
  const items = ids("SELECT id FROM items ORDER BY id"), aux = ids("SELECT id FROM aux_items ORDER BY id"), top = Math.max(0, ...ids("SELECT id FROM earnings_events"));
  const events = Array.from({ length: Math.max(top, 6) + 3 }, (_, i) => i + 1), q = words.map(encodeURIComponent);
  const more = {
    "/v1/company": TICKERS.map((t) => `?ticker=${t}`), "/v1/recent": TICKERS.map((t) => `?ticker=${t}`), "/v1/entity": TICKERS.map((t) => `?id=${CO[t].entity}`),
    "/v1/item": [...items.map((i) => `?kind=coverage&id=${i}`), ...aux.map((i) => `?kind=aux&id=${i}`)], "/v1/search": ["?q=Testco", ...q.map((w) => `?q=${w}`)],
    "/v1/admin/trust": ["?grade_id=1"], "/v1/admin/earnings": ["watch", "hosts", "candidates", "events"].map((v) => `?view=${v}`),
    "/v1/earnings": ["", "?view=list&days=90", "?view=tile", ...["coverage", "aux"].map((p) => `?view=list&pipeline=${p}`), ...TICKERS.map((t) => `?view=list&ticker=${t}`), ...events.map((e) => `?view=event&e=${e}`)],
    "/v1/admin/doc": ["", ...items.map((i) => `?pipeline=coverage&id=${i}`), ...aux.map((i) => `?pipeline=aux&id=${i}`)],
  };
  const pages = { company: TICKERS, item: [...items.map((i) => `?kind=coverage&id=${i}`), ...aux.map((i) => `?kind=aux&id=${i}`)], search: ["?q=Testco", ...q.map((w) => `?q=${w}`)],
    earnings: ["", "?days=90", "?pipeline=coverage", "?pipeline=aux", ...events.map((e) => `?e=${e}`)], today: ["", "?range=24h", "?range=7d"] };
  const out = [];
  const ask = async (kind, path, opts) => { const r = await c.fetch(path, opts); out.push({ kind, path, status: r.status, text: r.text }); };
  for (const p of [...Object.keys(ALLOW).filter((r) => r.startsWith("GET ")).map((r) => r.slice(4)), "/v1/rubric/aux"]) for (const x of more[p] ?? [""]) await ask("answer", `${p}${x}`, { token: c.env.ADMIN_TOKEN });
  for (const { method, path, view } of ROUTES) {
    if (method !== "GET" || !view) continue;
    if (path.includes(":ticker")) for (const t of pages.company) await ask("page", path.replace(":ticker", t), { cookie: c.cookie });
    else for (const x of pages[view] ?? [""]) await ask("page", `${path}${x}`, { cookie: c.cookie });
  }
  return out;
}

// --- What crossed -------------------------------------------------------------------------------------------------------------------
// The other analyst's words and the companies that only the other follows, wherever c keeps, shows, says or sends
// anything. looked: how much was searched. [] in found when nothing crossed.
// tables: the snapshot taken before the reading began (a read route logs the address it was asked for).
export async function crossedAll(pair, c, looks, tables = snapshot(c.dbs)) {
  const other = otherOf(c.copy), found = [], looked = { tables: 0, rows: 0, answers: 0, pages: 0, heard: 0, alerts: 0, requests: 0, logs: 0, characters: 0 };
  const find = (where, raw, asked = "") => {
    looked.characters += String(raw).length;
    // The search page draws a matched part between <mark> tags, which would cut a word in two.
    const text = String(raw).replace(/<\/?mark>/g, "");
    // A search page says what was searched for: the words of the address itself do not count.
    for (const w of [...wordsIn(other, text), ...marksIn(other, text)]) if (!asked.toLowerCase().includes(w.toLowerCase())) found.push(`${where}: ${w}`);
    for (const re of ONLY[other]) if (re.test(text) && !re.test(asked)) found.push(`${where}: ${String(re)}`);
  };
  for (const [kind, db] of [["core", c.dbs.DB], ["mirror", c.dbs.NEWS]]) for (const t of tableNames(db)) { looked.tables++; looked.rows += db.rows(`SELECT COUNT(*) AS n FROM "${t}"`)[0].n; }
  for (const [t, rows] of Object.entries(tables)) find(t, rows);
  for (const a of looks) { looked[a.kind === "page" ? "pages" : "answers"]++; find(a.path, a.text, decodeURIComponent(a.path)); }
  for (const a of c.heard.answers) { looked.heard++; find(`earlier ${a.path}`, a.text, decodeURIComponent(a.path)); }
  looked.logs = c.heard.lines.length;
  find("log", c.heard.lines.join("\n"));
  for (const p of await pushesOf(pair, c)) { looked.alerts++; find("alert", JSON.stringify(p.payload)); if (p.to !== c.copy) found.push(`alert: sent to ${p.to}`); }
  for (const r of c.out) { looked.requests++; find("request", `${r.url} ${r.headers} ${r.body ?? ""}`); }
  find("feed rows", feedRowsOf(pair, c.copy));
  for (const a of pair.feedAnswers.filter((x) => x.copy === c.copy)) find("feed answer", a.text);
  return { found: [...new Set(found)], looked };
}

// Runs fn for one analyst and says which rows of the other changed meanwhile.
export async function watching(pair, copy, fn, seen) {
  const other = otherOf(copy), was = snapshot(pair[other].dbs), feed = feedRowsOf(pair, other), sent = pair[other].out.length;
  const r = await fn();
  seen.steps++;
  seen.changed.push(...changedTables(was, snapshot(pair[other].dbs)).map((t) => `${copy} changed ${other} ${t}`));
  if (feedRowsOf(pair, other) !== feed) seen.changed.push(`${copy} changed ${other}'s feed rows`);
  if (pair[other].out.length !== sent) seen.changed.push(`${copy} made ${other} send something`);
  return r;
}
export const rowsOf = (c, sql, ...a) => c.dbs.DB.rows(sql, ...a).map((r) => ({ ...r }));
