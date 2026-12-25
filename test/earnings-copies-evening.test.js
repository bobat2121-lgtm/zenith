// Two copies' earnings summaries never overlap. The real builds and Workers of two made-up copies (a00, a99) go through one results
// evening on one feed and its shared transcript reader: detection, storage, claim, submit, page, search, company page and alert.
// Everything is made up and offline (test/helpers/earnings-copies-pair.js).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COPIES, changedTables, marksIn, otherOf, pushesOf, signIn, snapshot } from "./helpers/isolation.js";
import { dropTemp, varsOf } from "./helpers/copies.js";
import { EARNINGS_TABLES } from "./helpers/earnings-fixtures.js";
import { REPO } from "../scripts/copy/common.mjs";
import { CO, DAY0, MIN, ONLY, RELEASE_AT, STEM, TICKERS, buildEarningsPair, coverageWatchRows, auxWatchRows, crossedAll, earningsPair, earningsToken, fireOf, fullTick, goTo, lookAll, online,
  publish, rowsOf, startClock, watching, word, wordsIn, write } from "./helpers/earnings-copies-pair.js";
import { eventOf, resultsEvening, subjectOf, summariesOf } from "./helpers/earnings-copies-day.js";

const RULE = { coverage: 7, aux: 4 }; // the bullets of a copy's finished card
const ON = { EARNINGS: "summarize" };
const holders = COPIES.flatMap((copy) => TICKERS.filter((t) => CO[t][copy]).map((t) => ({ copy, t, how: CO[t][copy] })));
const strangers = COPIES.flatMap((copy) => TICKERS.filter((t) => !CO[t][copy]).map((t) => ({ copy, t })));
// The bullets a reader sees in the first card of a page, its fold included.
const drawn = (html) => { const card = /<article class="card earn-card[\s\S]*?<\/article>/.exec(html)?.[0] ?? ""; return (card.match(/<li><span class="earn-n">/g) ?? []).length; };
const admin = (c, path) => c.fetch(path, { token: c.env.ADMIN_TOKEN });
const page = (c, path) => c.fetch(path, { cookie: c.cookie });
const searchWords = (c) => [word(c.copy, "headline"), word(c.copy, "covfullnew"), word(otherOf(c.copy), "headline"), word(otherOf(c.copy), "covfullnew"), word(otherOf(c.copy), "topic"), "Samplex", "Orchard"];

let stop, on;
// One evening with earnings on, and everything searched once.
async function evening() {
  const built = await buildEarningsPair({ switches: ON });
  const { pair, seen, notes } = await resultsEvening(built);
  const crossed = {}, looks = {};
  for (const x of COPIES) {
    const tables = snapshot(pair[x].dbs); // before the reading, which leaves its own log of what was asked
    looks[x] = await lookAll(pair[x], searchWords(pair[x]));
    crossed[x] = await crossedAll(pair, pair[x], looks[x], tables);
  }
  return { built, pair, seen, notes, looks, crossed };
}
before(async () => { stop = startClock(DAY0); on = await evening(); });
after(() => { stop?.(); dropTemp(); });

// ===== A. Switched on: every company, for each analyst that follows it ======================================================
for (const { copy, t, how } of holders) {
  test(`on: ${copy} ${t} (${how}): detected once, texts stored, claimed, a first take and a full card stored and shown`, async () => {
    const c = on.pair[copy], subject = subjectOf(t, copy);
    const events = rowsOf(c, "SELECT e.* FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id WHERE w.ticker = ? OR e.subject IN (?, ?)", t, t, CO[t].entity);
    assert.equal(events.length, 1, "one event, in one list only");
    assert.equal(events[0].subject, subject);
    assert.equal(events[0].pipeline, how);
    const kinds = rowsOf(c, "SELECT DISTINCT kind FROM earnings_texts WHERE event_id = ?", events[0].id).map((r) => r.kind).sort();
    assert.deepEqual(kinds, ["release", "transcript"]);
    const all = summariesOf(c, subject);
    assert.deepEqual([...new Set(all.map((s) => s.stage))], ["first_take", "full"]);
    assert.ok(all.every((s) => s.format === how), "every version has the analyst's own format");
    const own = word(copy, `${how === "coverage" ? "cov" : "aux"}fullnew`);
    for (const [where, r] of [["the event answer", await admin(c, `/v1/earnings?view=event&e=${events[0].id}`)], ["the event page", await page(c, `/p/earnings?e=${events[0].id}`)]]) {
      assert.equal(r.status, 200, where);
      assert.ok(r.text.includes(own), `${where} shows ${own}`);
    }
    // The list page shows the company, a link to the event and the card's first line.
    const list = await page(c, "/p/earnings");
    assert.equal(list.status, 200);
    assert.ok(list.text.includes(`/p/earnings?e=${events[0].id}"`) && list.text.replace(/<\/?b\b[^>]*>/g, "").includes("Revenue $12.0M"), "on the list"); // the words: a look may set a figure in bold
    assert.ok((await admin(c, `/v1/earnings?view=list&ticker=${t}`)).text.includes(own), "on the list answer");
    // The company page exists for a covered company only; an auxiliary card is on the Auxiliary page and its news item.
    const co = await page(c, `/p/c/${t}`);
    if (how === "coverage") { assert.equal(co.status, 200); assert.match(co.text, /Latest results/); assert.ok(co.text.includes(own)); }
    else { assert.equal(co.status, 404); assert.ok((await page(c, "/p/aux")).text.includes(own)); assert.ok((await page(c, `/p/item?kind=aux&id=${events[0].release_item_id}`)).text.includes(own)); }
  });
  test(`on: ${copy} ${t} (${how}): the finished card has ${RULE[how]} bullets, stored and on the page`, async () => {
    const c = on.pair[copy], subject = subjectOf(t, copy), full = summariesOf(c, subject).filter((s) => s.stage === "full");
    const shown = drawn((await page(c, `/p/earnings?e=${eventOf(c, subject).id}`)).text);
    assert.ok(full.length >= 1, "a finished card was stored"); // without one the page shows the first take, and the count below would pass on nothing
    assert.deepEqual({ stored: full.map((s) => s.card.bullets.length), shown }, { stored: full.map(() => RULE[how]), shown: RULE[how] });
  });
}
for (const { copy, t } of strangers) {
  test(`on: ${copy} does not follow ${t}: no row, no page, no list entry, no item`, async () => {
    const c = on.pair[copy], short = CO[t].short;
    const tables = Object.entries(snapshot(c.dbs)).filter(([name, rows]) => name !== "core.grader_reads" && name !== "core.portal_views" && (rows.includes(short) || new RegExp(`\\b${t}\\b`).test(rows))).map(([name]) => name);
    assert.deepEqual(tables, []);
    assert.equal((await page(c, `/p/c/${t}`)).status, 404);
    assert.deepEqual((await admin(c, `/v1/earnings?view=list&ticker=${t}`)).json.events ?? [], []);
    assert.doesNotMatch((await page(c, "/p/earnings")).text, new RegExp(short));
  });
}
test("on: a company one covers and the other holds as auxiliary: 7 bullets for the first, 4 for the second, both ways", () => {
  const n = (copy, t) => summariesOf(on.pair[copy], subjectOf(t, copy)).filter((s) => s.stage === "full").at(-1).card.bullets.length;
  assert.deepEqual({ EXR: { a00: n("a00", "EXR"), a99: n("a99", "EXR") }, EXS: { a00: n("a00", "EXS"), a99: n("a99", "EXS") } }, { EXR: { a00: 7, a99: 4 }, EXS: { a00: 4, a99: 7 } });
});
test("on: an auxiliary card of 4 bullets is accepted", () => {
  const tries = COPIES.flatMap((x) => on.pair[x].wrote.filter((w) => w.format === "aux" && w.stage === "full").map((w) => ({ copy: x, subject: w.subject, ...w.tries.find((y) => y.bullets === 4) })));
  assert.equal(tries.length, 4);
  assert.deepEqual(tries.map((y) => `${y.copy} ${y.subject} ${y.status} ${y.answer.failures?.[0]?.reason ?? ""}`.trim()), tries.map((y) => `${y.copy} ${y.subject} 200`));
});

// ===== B. Switched on: what crossed ==============================================================================================
test("on: no step of one analyst's evening changes a row of the other, its feed or its outgoing requests", () => {
  assert.ok(on.seen.steps >= 80, String(on.seen.steps));
  assert.deepEqual(on.seen.changed, []);
});
for (const copy of COPIES) {
  const other = otherOf(copy), part = (re) => on.crossed[copy].found.filter((f) => re.test(f));
  test(`on: ${copy}: no table of either database holds a word, a company or the id of ${other}`, () => {
    const { looked } = on.crossed[copy];
    assert.ok(looked.tables >= 100 && looked.rows > 250);
    // The one that stays empty keeps the pace of a site that only the shared reader asks.
    assert.deepEqual(EARNINGS_TABLES.filter((name) => !rowsOf(on.pair[copy], `SELECT COUNT(*) AS n FROM ${name}`)[0].n), ["earnings_hosts"]);
    assert.deepEqual(part(/^(?:core|mirror)\./), []);
  });
  test(`on: ${copy}: no API answer holds anything of ${other}`, () => { assert.ok(on.crossed[copy].looked.answers > 80); assert.deepEqual(part(/^(?:earlier )?\/v1\//), []); });
  test(`on: ${copy}: no page holds anything of ${other}`, () => { assert.ok(on.crossed[copy].looked.pages > 40); assert.deepEqual(part(/^(?:earlier )?\/(?!v1\/)/), []); });
  test(`on: ${copy}: no alert holds anything of ${other}, and every alert goes to its own phone`, () => { assert.ok(on.crossed[copy].looked.alerts >= 10); assert.deepEqual(part(/^alert/), []); });
  test(`on: ${copy}: no outgoing request, log line or feed answer holds anything of ${other}`, () => { assert.ok(on.crossed[copy].looked.requests > 40); assert.deepEqual(part(/^(?:request|log|feed)/), []); });
  test(`on: ${copy}: its log holds none of its own summaries, sheets, notes or links either`, () => assert.deepEqual(wordsIn(copy, on.pair[copy].heard.lines.join("\n")), []));
  test(`on: ${copy}: nothing at all crossed from ${other}`, () => assert.deepEqual(on.crossed[copy].found, []));
  test(`on: ${copy}: its own words are there to be found: sheet, rules, summary, topic, corrections, link, grade`, () => {
    const c = on.pair[copy], tables = Object.values(snapshot(c.dbs)).join("\n"), shown = on.looks[copy].map((l) => l.text).join("\n"), claims = c.wrote.map((w) => w.claimText).join("\n");
    const topic = c.wrote.some((x) => x.format === "aux" && x.stage === "full" && x.claim.limits.bullets[1] === 5) ? ["topic"] : []; // no topic bullet in a card of 4
    const places = { tables: ["covfirstnew", "covfullnew", "covfullread", "covfulldetail", "auxfullnew", "auxfulldetail", ...topic, "fixtst", "fixexr", "fixexs", "fixexf", "paste", "session", "headline", "auxheadline"],
      shown: ["rule", "covfullnew", "auxfullnew", "covfulldetail", ...topic, "fixtst", "fixexf", "paste", "headline"], claims: TICKERS.filter((t) => CO[t][copy] === "coverage").flatMap((t) => [`sheet${t.toLowerCase()}`, `front${t.toLowerCase()}`, `calendar${t.toLowerCase()}`]) };
    for (const [where, list] of Object.entries(places)) for (const w of list) assert.ok(({ tables, shown, claims })[where].toLowerCase().includes(word(copy, w)), `${where}: ${word(copy, w)}`);
    assert.ok(marksIn(copy, tables + shown).length > 5, "and the marks of the ordinary day");
  });
  test(`on: ${copy}: a search for a word of ${other} finds nothing; a search for its own headline does`, async () => {
    const c = on.pair[copy];
    for (const place of ["headline", "covfullnew", "topic", "fixtst"]) {
      const r = (await admin(c, `/v1/search?q=${word(other, place)}`)).json;
      assert.deepEqual(r.results, [], place);
      assert.doesNotMatch((await page(c, `/p/search?q=${word(other, place)}`)).text, /<article class="card"|Matched in/);
    }
    assert.ok((await admin(c, `/v1/search?q=${word(copy, "headline")}`)).json.results.length >= 3);
    assert.match((await page(c, `/p/search?q=${word(copy, "headline")}`)).text, /Matched in the grader headline/);
    for (const t of TICKERS.filter((x) => CO[x][other] && !CO[x][copy])) {
      const r = (await admin(c, `/v1/search?q=${encodeURIComponent(CO[t].short)}`)).json;
      assert.deepEqual([r.results, r.companies, r.names, r.sources], [[], [], [], []], t);
    }
  });
  test(`on: ${copy}: every start goes to its own routine with its own key, and says a number and a stage only`, () => {
    const starts = on.pair[copy].out.filter((r) => r.url.startsWith("https://api.anthropic.com/"));
    assert.ok(starts.length >= 11, String(starts.length));
    for (const s of starts) { assert.equal(s.url, fireOf(copy).EARNINGS_FIRE_URL); assert.ok(s.headers.includes(fireOf(copy).EARNINGS_FIRE_TOKEN)); assert.match(JSON.parse(s.body).text, /^event=\d+ stage=(?:first_take|full)$/); }
  });
}
test("on: a finished summary sends no alert of its own; alerts are for the news items", async () => {
  assert.equal(on.notes.alertsWhilePosting, 0);
  for (const x of COPIES) for (const p of await pushesOf(on.pair, on.pair[x])) assert.match(p.payload.url, /^\/p\/(?:item\?kind=|alerts$)/);
});
test("on: the shared reader asks for each page once, for whoever needs it, and at most 7 times an hour; no copy asks that site itself", () => {
  const { read } = on.pair, times = read.map((x) => Date.parse(x.at));
  assert.deepEqual([new Set(read.map((x) => x.url)).size, read.length], [11, 11], "robots.txt, and a list and a page for each of five companies");
  assert.ok(times.every((t) => times.filter((x) => x >= t && x - t < 60 * MIN).length <= 7));
  for (const x of read) assert.doesNotMatch(`${x.url} ${x.headers}`, /a00|a99|amberwolf|cobaltfern/i);
  for (const x of COPIES) assert.deepEqual(on.pair[x].out.filter((q) => q.url.includes("stockanalysis")), []);
  const [a, b] = COPIES.map((x) => rowsOf(on.pair[x], "SELECT t.sha256 FROM earnings_texts t JOIN earnings_events e ON e.id = t.event_id WHERE e.subject = 'TST' AND t.kind = 'transcript'"));
  assert.deepEqual(a, b, "both copies hold the same bytes of the page that both needed");
});
test("on: nothing sent to a public site names an analyst, a sheet, a rule or a correction", () => {
  for (const x of COPIES) for (const r of on.pair[x].out.filter((q) => !/^https:\/\/(?:api\.anthropic\.com|fcm\.googleapis\.com)\//.test(q.url))) {
    const said = wordsIn(x, `${r.url} ${r.headers} ${r.body ?? ""}`).filter((w) => w !== word(x, "paste")); // the analyst's own pasted link is asked for as pasted
    assert.deepEqual(said, [], r.url);
    assert.ok(!ONLY[x][0].test(`${r.url} ${r.headers}`), `${r.url} names the copy`);
  }
});

// ===== C. Switched on: keys, claims and databases mixed up =======================================================================
for (const copy of COPIES) {
  const other = otherOf(copy);
  test(`keys: every earnings route and page of ${copy} refuses each key of ${other}`, async () => {
    const c = on.pair[copy], o = on.pair[other], was = snapshot(c.dbs), claimId = c.wrote[0].claim.claim_id;
    const calls = [["/v1/earnings/claim", { event_id: 1, stage: "full" }], ["/v1/earnings/summary", { claim_id: claimId, summary: {} }], ["/v1/earnings", null], ["/v1/earnings?view=event&e=1", null], ["/v1/earnings?view=tile", null],
      ["/v1/earnings/action", { action: "regenerate", event_id: 1 }], ["/v1/admin/earnings", null], ["/v1/admin/earnings", { action: "watch_seed_covered" }]];
    let asked = 0;
    for (const [path, body] of calls) for (const token of [o.env.EARNINGS_TOKEN, o.env.APP_TOKEN, o.env.ADMIN_TOKEN, o.env.GRADER_TOKEN, o.env.FEED_TOKEN]) {
      const r = await c.fetch(path, { token, ...(body ? { body } : {}) });
      asked++;
      assert.equal(r.status, 401, `${path}: ${r.status}`);
      assert.deepEqual(wordsIn(copy, r.text), []);
    }
    for (const path of ["/p/earnings", "/p/earnings?e=1", "/p/coverage", `/p/c/TST`]) { const r = await c.fetch(path, { cookie: o.cookie }); asked++; assert.notEqual(r.status, 200, path); assert.deepEqual(wordsIn(copy, r.text), []); }
    const post = await c.fetch("/p/api/earnings", { cookie: o.cookie, form: { action: "regenerate", event_id: "1" } });
    assert.notEqual(post.status, 303);
    assert.equal(asked, 44);
    assert.deepEqual(changedTables(was, snapshot(c.dbs)).filter((x) => !/earnings/.test(x) && !/audit_log|portal_|grader_reads/.test(x)), []);
    assert.deepEqual(changedTables(was, snapshot(c.dbs)).filter((x) => /earnings/.test(x)), [], "no earnings row");
  });
  test(`claims: ${copy} takes no summary under a claim of ${other}, even with its own key`, async () => {
    const c = on.pair[copy], o = on.pair[other], was = rowsOf(c, "SELECT COUNT(*) AS n FROM earnings_summaries")[0].n;
    for (const w of o.wrote.filter((x) => x.claim)) {
      const r = await c.fetch("/v1/earnings/summary", { token: c.env.EARNINGS_TOKEN, body: { claim_id: w.claim.claim_id, summary: write(other, w.claim) } });
      assert.ok([404, 409].includes(r.status), `${r.status} ${r.text}`);
    }
    assert.equal(rowsOf(c, "SELECT COUNT(*) AS n FROM earnings_summaries")[0].n, was);
    assert.deepEqual(wordsIn(other, JSON.stringify(snapshot(c.dbs))), []);
  });
  test(`databases: ${copy} pointed at the databases of ${other} answers nothing, writes nothing and starts nothing`, async () => {
    const o = on.pair[other], was = snapshot(o.dbs);
    const wrong = await online(on.built[copy], { ...on.pair[copy].env, DB: o.env.DB, NEWS: o.env.NEWS });
    const said = [];
    for (const [path, opts] of [["/v1/earnings", { token: wrong.env.APP_TOKEN }], ["/v1/earnings?view=event&e=1", { token: wrong.env.APP_TOKEN }], ["/v1/admin/earnings?view=events", { token: wrong.env.ADMIN_TOKEN }],
      ["/v1/earnings/claim", { token: wrong.env.EARNINGS_TOKEN, body: { event_id: 1, stage: "full" } }], ["/v1/earnings/summary", { token: wrong.env.EARNINGS_TOKEN, body: { claim_id: o.wrote[0].claim.claim_id, summary: {} } }],
      ["/v1/earnings/action", { token: wrong.env.APP_TOKEN, body: { action: "regenerate", event_id: 1 } }], ["/p/earnings", { cookie: on.pair[copy].cookie }], ["/p/earnings?e=1", { cookie: on.pair[copy].cookie }]]) {
      const r = await wrong.fetch(path, opts);
      said.push(`${path} ${r.status}`);
      assert.equal(r.status, 503, `${path}: ${r.status}`);
      assert.deepEqual(wordsIn(other, r.text), []);
    }
    await fullTick(wrong, Date.now() + 10 * MIN);
    assert.equal(said.length, 8);
    assert.deepEqual(changedTables(was, snapshot(o.dbs)), []);
    assert.deepEqual(wrong.out, []);
  });
}

test("wiring: a99 given a00's routine address and key: no sentence crosses, but a99 gets no summary", async () => {
  const p = await earningsPair(on.built, { env: { a99: fireOf("a00") } }), first = Date.now() + 5 * MIN;
  for (const x of COPIES) { const c = p[x]; await c.tick(); c.cookie = await signIn(c); await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_seed_covered" });
    await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_upsert", rows: [...coverageWatchRows((await admin(c, "/v1/admin/earnings?view=watch")).json), ...auxWatchRows(on.built, x)] }); }
  publish(p);
  for (let i = 0; i < 8; i++) for (const x of COPIES) await fullTick(p[x], first + i * 5 * MIN);
  const wrong = p.a99.out.filter((r) => r.url === fireOf("a00").EARNINGS_FIRE_URL);
  assert.ok(wrong.length >= 5, "the starts of a99 went to a00's routine");
  // a00's routine answers them the only way it can: at a00, with a00's key.
  for (const r of wrong) { const [, e, stage] = /^event=(\d+) stage=(\w+)$/.exec(JSON.parse(r.body).text); const a = await p.a00.fetch("/v1/earnings/claim", { token: p.a00.env.EARNINGS_TOKEN, body: { event_id: Number(e), stage } });
    if (a.status === 200) assert.equal((await p.a00.fetch("/v1/earnings/summary", { token: p.a00.env.EARNINGS_TOKEN, body: { claim_id: a.json.claim_id, summary: write("a00", a.json) } })).status, 200); }
  assert.equal(rowsOf(p.a99, "SELECT COUNT(*) AS n FROM earnings_summaries")[0].n, 0);
  assert.deepEqual(wordsIn("a99", JSON.stringify(snapshot(p.a00.dbs))), []);
  assert.deepEqual(wordsIn("a00", JSON.stringify(snapshot(p.a99.dbs))), [word("a00", "session")], "only the number of the run it started");
});

// ===== D. How personal the summaries can be =======================================================================================
const strip = (claim) => { const { claim_id, lease_until, first_take, ...rest } = structuredClone(claim); return rest; }; // eslint-disable-line no-unused-vars
const claimOf = (copy, t) => on.pair[copy].wrote.filter((w) => w.claim && w.subject === subjectOf(t, copy) && w.stage === "full")[0].claim;
test("personal: a company both cover: each routine is handed its own analyst's sheet and never the other's", () => {
  const [a, b] = COPIES.map((x) => claimOf(x, "TST"));
  assert.notDeepEqual(a.sheet, b.sheet);
  assert.deepEqual([wordsIn("a99", JSON.stringify(a)), wordsIn("a00", JSON.stringify(b))], [[], []]);
  for (const x of COPIES) assert.deepEqual(wordsIn(x, JSON.stringify(claimOf(x, "TST").sheet)), ["calendartst", "fronttst", "sheettst"].map((p) => word(x, p)));
  for (const x of COPIES) for (const p of ["sheettst", "fronttst", "calendartst"]) assert.ok(JSON.stringify(claimOf(x, "TST").sheet).includes(word(x, p)));
});
test("personal: a company both hold as auxiliary: each routine is handed something of its own analyst", () => {
  const [a, b] = COPIES.map((x) => { const c = strip(claimOf(x, "EXF")); for (const t of c.texts) { delete t.id; delete t.fetched_at; delete t.url; } return c; });
  assert.notDeepEqual(a, b, "the two claims are the same: nothing in them says which analyst the summary is for");
  // An id or a name would make them differ and make nothing personal: words of the analyst's own sheets or rules are asked for.
  COPIES.forEach((x, i) => assert.ok(wordsIn(x, JSON.stringify([a, b][i])).some((v) => /(?:front|sheet|calendar|rule)[a-z]*$/.test(v)), `${x}: nothing from its own sheets or rules`));
});
test("personal: no page or answer of a copy names the first analyst's fields", () => {
  for (const x of COPIES) assert.deepEqual(on.looks[x].filter((l) => /Physical AI|AI Applications/.test(l.text)).map((l) => l.path), []);
});

// ===== E. Would the search notice? Planted leaks ====================================================================================
test("control: a sentence of a99 planted in one stored card of a00 is found in the table, the answers and the pages", async () => {
  const c = on.pair.a00, id = rowsOf(c, "SELECT MAX(id) AS id FROM earnings_summaries")[0].id, planted = word("a99", "planted");
  const p = await earningsPair(on.built); // fresh databases, so nothing planted stays in the evening's
  for (const t of ["earnings_watch", "earnings_events", "earnings_texts", "earnings_claims"]) for (const r of rowsOf(c, `SELECT * FROM ${t}`)) {
    const k = Object.keys(r); p.a00.dbs.DB.prepare(`INSERT INTO ${t} (${k.join(",")}) VALUES (${k.map(() => "?").join(",")})`); await p.a00.env.DB.prepare(`INSERT INTO ${t} (${k.join(",")}) VALUES (${k.map((_, i) => `?${i + 1}`).join(",")})`).bind(...k.map((x) => r[x])).run();
  }
  const s = rowsOf(c, "SELECT * FROM earnings_summaries WHERE id = ?", id)[0], k = Object.keys(s);
  s.card_json = s.card_json.replace("A amberwolfcovfullnew item.", `A ${planted} item.`);
  assert.ok(s.card_json.includes(planted));
  await p.a00.env.DB.prepare(`INSERT INTO earnings_summaries (${k.join(",")}) VALUES (${k.map((_, i) => `?${i + 1}`).join(",")})`).bind(...k.map((x) => s[x])).run();
  p.a00.cookie = c.cookie;
  const tables = snapshot(p.a00.dbs), looks = await lookAll(p.a00), { found } = await crossedAll(p, p.a00, looks, tables);
  assert.ok(found.includes(`core.earnings_summaries: ${planted}`), found.join("; "));
  assert.ok(found.some((f) => f.startsWith("/v1/earnings")), "an answer");
  assert.ok(found.some((f) => f.startsWith("/p/earnings")), "a page");
});
test("control: a99 with a00's databases and the guard left out shows a00's summaries, and the search says so", async () => {
  const a = on.pair.a00, open = await online(on.built.a99, { ...on.pair.a99.env, DB: a.env.DB, NEWS: a.env.NEWS }, { guarded: false });
  const r = await open.fetch("/v1/earnings?view=event&e=2", { token: open.env.ADMIN_TOKEN });
  assert.equal(r.status, 200);
  const { found } = await crossedAll({ ...on.pair, a99: open }, open, [{ kind: "answer", path: "/v1/earnings?view=event&e=2", text: r.text }]);
  assert.ok(found.some((f) => f.startsWith("/v1/earnings") && f.includes(STEM.a00)), found.slice(0, 5).join("; "));
  assert.ok(found.some((f) => f.startsWith("core.earnings_summaries")));
});
test("control: a row written to the other analyst while one works is reported", async () => {
  const seen = { steps: 0, changed: [] }, p = await earningsPair(on.built);
  await watching(p, "a00", async () => { await p.a99.env.DB.prepare("INSERT INTO source_prefs (source_key, action, note, updated_at) VALUES ('planted', 'mute', 'x', '2026-12-15T12:00:00.000Z')").run(); }, seen);
  assert.deepEqual(seen.changed, ["a00 changed a99 core.source_prefs"]);
});

// ===== F. As copies ship today: earnings off ==========================================================================================
let off;
test("off: both builds say off, with the other settings of a copy in place", async () => {
  const built = await buildEarningsPair();
  off = { built, pair: await earningsPair(built, { on: false }) };
  for (const x of COPIES) assert.equal(varsOf(built[x].dir).EARNINGS, "off");
  const rows = JSON.parse(readFileSync(join(REPO, "worker", "copy-switches.json"), "utf8"));
  assert.deepEqual(rows.filter((r) => /^EARNINGS/.test(r.name)).map((r) => [r.name, r.copy_value]), [["EARNINGS", "off"], ["EARNINGS_CARD", "seven_four"], ["EARNINGS_FIRE_TOKEN", null], ["EARNINGS_FIRE_URL", null],
    ["EARNINGS_MS", "50000"], ["EARNINGS_RETRY_MIN", "60"], ["EARNINGS_TOKEN", "made"]]);
});
test("off: a results evening writes no event, text, claim or summary, starts nothing, asks no public site and shows nothing, keys set or not", async () => {
  for (const pair of [off.pair, await earningsPair(off.built, { on: true })]) {
    for (const x of COPIES) { const c = pair[x]; await c.tick(); c.cookie = await signIn(c); await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_seed_covered" });
      const watch = (await admin(c, "/v1/admin/earnings?view=watch")).json; await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_upsert", rows: [...coverageWatchRows(watch), ...auxWatchRows(off.built, x)] }); }
    goTo(RELEASE_AT); publish(pair);
    const from = Date.now();
    for (let i = 0; i < 6; i++) for (const x of COPIES) await fullTick(pair[x], from + i * 5 * MIN);
    for (const x of COPIES) {
      const c = pair[x], used = EARNINGS_TABLES.filter((t) => t !== "earnings_watch" && rowsOf(c, `SELECT COUNT(*) AS n FROM ${t}`)[0].n > 0);
      assert.deepEqual(used, []);
      assert.ok(rowsOf(c, "SELECT COUNT(*) AS n FROM items WHERE title LIKE '%Results%' OR title LIKE '%8-K%'")[0].n >= 3, "the news itself still arrives");
      assert.deepEqual(c.out.filter((r) => /anthropic|stockanalysis/.test(r.url)), []);
      assert.doesNotMatch((await page(c, "/p/c/TST")).text, /Latest results/);
      assert.doesNotMatch((await page(c, "/p/aux")).text, /earn-card/);
    }
  }
});
test("off: every earnings route says it is off, and the page does not exist", async () => {
  const pair = await earningsPair(off.built, { on: true }); // the keys are set, the switch is not
  for (const x of COPIES) {
    const c = pair[x];
    c.cookie = await signIn(c);
    const said = {};
    for (const [name, path, opts] of [["claim", "/v1/earnings/claim", { token: earningsToken(x), body: { event_id: 1, stage: "full" } }], ["summary", "/v1/earnings/summary", { token: earningsToken(x), body: { claim_id: "x", summary: {} } }],
      ["read", "/v1/earnings", { token: c.env.APP_TOKEN }], ["tile", "/v1/earnings?view=tile", { token: c.env.APP_TOKEN }], ["action", "/v1/earnings/action", { token: c.env.APP_TOKEN, body: { action: "regenerate", event_id: 1 } }],
      ["page", "/p/earnings", { cookie: c.cookie }]]) said[name] = (await c.fetch(path, opts)).status;
    assert.deepEqual(said, { claim: 409, summary: 409, read: 409, tile: 409, action: 409, page: 404 });
  }
});

