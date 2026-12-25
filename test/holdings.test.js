// The holding label and the Holdings section (a covered fund's holdings, filed under the fund's ticker):
// the catalog sync (scripts/sync-covered.mjs buildHoldings and the holding entities), the display-time label
// (worker/src/holdings.js) on the portal cards and the /v1/feed JSON, the Company page's Holdings section,
// the story key of filing-line sources (story.js SEC_LINE_SOURCES), and Next up left as it is.
// Synthetic fixtures only: holding names, source keys and titles are made up here; the covered ticker and its
// channel keys are picked from the bundled maps at run time by their properties.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildHoldings, buildAux, buildCovered, buildChannels, FILTER_ADAPTERS } from "../scripts/sync-covered.mjs";
import { loadWorkerModule, pfetch, sessionEnv, sessionCookie, TOKENS, ORIGIN } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const COV = JSON.parse(readFileSync(new URL("covered.json", SRC), "utf8"));
const { worker, imp } = await loadWorkerModule();
const H = await imp("holdings.js");
const company = await imp("company.js");
const { itemCard } = await imp("portal-html.js");
const { cardOf } = await imp("portal-feed.js");
const story = await imp("story.js");

const DAY = 86_400_000, HOUR = 3_600_000;
const NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();

// A covered ticker with own channels and competitor entities (the fold needs one), picked by its properties.
const chOf = new Map(await Promise.all(COV.tickers.map(async (t) => [t, await company.channelsFor(t)])));
const T = COV.tickers.find((t) => chOf.get(t).own.length >= 2 && chOf.get(t).entities.length);
assert.ok(T, "a covered ticker with two own channels and a competitor");
const OTHER = COV.tickers.find((t) => t !== T);
const CH = chOf.get(T);

// The synthetic holdings of T.
const MAP = {
  [T]: {
    keys: { syn_acme: "Acme Robotics", syn_acme_sec: "Acme Robotics", syn_zeta: "Zeta Machines", syn_qrx: "QRX" },
    names: { "Acme Robotics": ["Acme Robotics", "Acme Labs"], "Zeta Machines": ["Zeta Machines"], QRX: ["QRX", "Quantum Rex"] },
  },
};
H.setHoldingsForTest(MAP);
test.after(() => H.setHoldingsForTest(null));

// --- The catalog sync -------------------------------------------------------------------------------------------

test("HL-1 sync: holding keys per ticker, names the sheet already writes (legal suffix dropped), short name first", () => {
  const sources = [
    { key: "syn_fund_own", coveredTicker: "FND", lane: "covered" },
    { key: "syn_acme", holding: "Acme Robotics", role: "relationship", affects: ["FND"] },
    { key: "syn_acme_sec", holding: "Acme Robotics", role: "relationship", affects: ["FND"] },
    { key: "syn_zeta", holding: "Zeta Machines", role: "relationship", affects: ["FND"] },
    { key: "syn_lost", holding: "Lost Co", role: "relationship", affects: ["NOPE"] },
    { key: "syn_partner", role: "relationship", affects: ["FND"] },
  ];
  const covered = buildCovered(sources);
  const list = [
    { short: "Acme Robotics", entity: "acme", names: ["Acme Robotics, Inc.", "Acme Labs LLC", "Acme Secret Vehicle", "ACME ROBOTICS"] },
    { short: "Zeta Machines", entity: "zeta", names: ["Zeta Machines Inc."] },
    { short: "Not Held", entity: "nothere", names: ["Not Held"] },
  ];
  const sheets = { FND: "Holdings: Acme Robotics and Acme Labs. Zeta Machines." };
  const warnings = [];
  const out = buildHoldings(sources, covered, list, sheets, warnings);
  assert.deepEqual(Object.keys(out), ["FND"]);
  assert.deepEqual(out.FND.keys, { syn_acme: "Acme Robotics", syn_acme_sec: "Acme Robotics", syn_zeta: "Zeta Machines" });
  // "Acme Labs" from "Acme Labs LLC"; "Acme Secret Vehicle" is not in the sheet and stays private; the upper-case copy is the short name.
  assert.deepEqual(out.FND.names, { "Acme Robotics": ["Acme Robotics", "Acme Labs"], "Zeta Machines": ["Zeta Machines"] });
  assert.ok(warnings.some((w) => w.startsWith("syn_lost:")), warnings.join("; "));
  assert.equal(JSON.stringify(out).includes("Secret"), false);
});

test("HL-2 sync: a holding key takes its holding's entity and short name; the Form D name match is a filter (coverage subject, no channel)", () => {
  const sources = [
    { key: "syn_fund_own", coveredTicker: "FND", lane: "covered", adapter: "rss", endpoint: "https://fund.example.com/feed" },
    { key: "acme", holding: "Acme Robotics", name: "Acme Robotics (FND holding) — site", adapter: "rss", endpoint: "https://acme.example.com/feed", role: "relationship", affects: ["FND"], lane: "private_adjacent", companyStatus: "private" },
    { key: "acme_sec", holding: "Acme Robotics", name: "Acme Robotics (FND holding) — SEC Form D", adapter: "edgar_keyword", endpoint: "data.sec.gov", role: "relationship", affects: ["FND"], lane: "private_adjacent", companyStatus: "private" },
    { key: "zeta_sec", holding: "Zeta Machines", name: "Zeta Machines (FND holding) — SEC Form D", adapter: "edgar_keyword", endpoint: "data.sec.gov", role: "relationship", affects: ["FND"], lane: "private_adjacent", companyStatus: "private" },
    { key: "syn_formd", name: "SEC Form D feed — filers naming a holding", adapter: "edgar_formd_names", endpoint: "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=D", role: "relationship", affects: ["FND"], lane: "strategic_noncompany" },
  ];
  const covered = buildCovered(sources);
  const aux = buildAux(sources, covered, [], { holdingEntities: { "Acme Robotics": "acme", "Zeta Machines": "zeta" } });
  assert.deepEqual([aux.sources.acme.entity, aux.sources.acme.name], ["acme", "Acme Robotics"]);
  assert.deepEqual([aux.sources.acme_sec.entity, aux.sources.acme_sec.name], ["acme", "Acme Robotics"]);
  // No zeta key yet: the per-company watch still files under the zeta entity, named by its short name.
  assert.deepEqual([aux.sources.zeta_sec.entity, aux.sources.zeta_sec.name], ["zeta", "Zeta Machines"]);
  assert.ok(FILTER_ADAPTERS.includes("edgar_formd_names"));
  assert.equal(aux.sources.syn_formd.coverage_subject, true);
  assert.deepEqual(aux.sources.syn_formd.affects, ["FND"]);
  assert.equal(buildChannels(sources).syn_formd, undefined, "a filtered third-party feed is no company's own channel");
  // Without holding entities (an older news-monitor tree) the entity is the key, as before.
  assert.equal(buildAux(sources, covered, []).sources.zeta_sec.entity, "zeta_sec");
});

test("HL-3 catalog: every holding key files under its ticker, names start with the short name, the covered tickers are unchanged", () => {
  const holdings = COV.holdings || {};
  for (const [t, h] of Object.entries(holdings)) {
    assert.ok(COV.tickers.includes(t), t);
    for (const [k, short] of Object.entries(h.keys)) {
      assert.ok(COV.sources[k] === t || COV.counterparty[k]?.affects?.includes(t), `${k} files under ${t}`);
      assert.equal(h.names[short]?.[0], short, `${short} names start with the short name`);
    }
  }
  const sheets = Object.fromEntries(Object.keys(holdings).map((t) => [t, readFileSync(new URL(`../rubric/companies/${t}.md`, import.meta.url), "utf8")]));
  for (const [t, h] of Object.entries(holdings)) {
    for (const list of Object.values(h.names)) for (const n of list.slice(1)) assert.ok(sheets[t].toLowerCase().includes(n.toLowerCase()), `${n} is written in ${t}'s sheet`);
  }
});

// --- The label rule ------------------------------------------------------------------------------------------------

test("HL-4 subject: a holding key's row; else exactly one holding named in the stored title; never another ticker's card", () => {
  const f = (row) => H.holdingFor({ ticker: T, ...row });
  assert.equal(f({ source_key: "syn_acme", title: "Quarterly product update" }), "Acme Robotics");
  assert.equal(f({ source_key: "syn_acme", title: "Zeta Machines partners with us" }), "Acme Robotics", "the key wins over the title");
  assert.equal(f({ source_key: "fund_wire", title: "Fund leads $40M round in Zeta Machines" }), "Zeta Machines");
  assert.equal(f({ source_key: "fund_wire", title: "Fund adds Acme Labs to the book" }), "Acme Robotics", "a listed name");
  assert.equal(f({ source_key: "fund_wire", title: "Fund NAV up 4% on Acme Robotics and Zeta Machines marks" }), null, "two holdings: no subject");
  assert.equal(f({ source_key: "fund_wire", title: "Fund reports NAV per share" }), null, "no holding: no subject");
  assert.equal(f({ source_key: "fund_wire", title: "Zeta Machinesque is a different word" }), null, "whole words only");
  assert.equal(f({ source_key: "fund_wire", title: "QRX ships" }), "QRX");
  assert.equal(f({ source_key: "fund_wire", title: "qrx ships" }), null, "an all-capitals name matches only as written");
  assert.equal(H.holdingFor({ ticker: OTHER, source_key: "syn_acme", title: "Acme Robotics raises" }), null, "another ticker's card");
  assert.equal(H.holdingFor({ ticker: T, grade_ticker: OTHER, source_key: "syn_acme", title: "x" }), null, "graded for another ticker");
  assert.equal(H.holdingFor({ ticker: OTHER, grade_ticker: T, source_key: "x", title: "Zeta Machines raises" }), "Zeta Machines", "the shown grade's ticker");
});

test("HL-5 label: at most one leading bracket group, a [ticker] tag replaced, a repeated name dropped on screen, a possessive kept", () => {
  const L = (text, short = "Acme Robotics") => H.labelText(text, short, T);
  assert.equal(L("Raises $300M Series E - Press release"), "[Acme Robotics] Raises $300M Series E - Press release");
  assert.equal(L("Acme Robotics raises $300M"), "[Acme Robotics] Raises $300M");
  assert.equal(L("Acme Labs opens a plant"), "[Acme Robotics] Opens a plant", "a listed name");
  assert.equal(L("ACME ROBOTICS raises"), "[Acme Robotics] Raises", "case-insensitive for a mixed-case name");
  assert.equal(L("Acme Robotics' new arm"), "[Acme Robotics] Acme Robotics' new arm");
  assert.equal(L("Acme Robotics, a fund holding, raises"), "[Acme Robotics] Acme Robotics, a fund holding, raises");
  assert.equal(L("Acme Robotics"), "[Acme Robotics] Acme Robotics", "nothing would be left");
  assert.equal(L("Acme Robotics - Press release"), "[Acme Robotics] Acme Robotics - Press release", "no word after the name: kept");
  assert.equal(L("Acme Labs (Acme Robotics) expands"), "[Acme Robotics] Acme Labs (Acme Robotics) expands", "a bracketed name after it: kept");
  assert.equal(L("Acme Robotics 2026 plan"), "[Acme Robotics] 2026 plan", "a number counts as a word");
  assert.equal(L("Acme Robotics and Delta Corp team up"), "[Acme Robotics] Acme Robotics and Delta Corp team up", "one of two subjects stays");
  assert.equal(L("Acme Robotics with Delta Corp wins a bid"), "[Acme Robotics] Acme Robotics with Delta Corp wins a bid");
  assert.equal(L("Acme Robotics Andersen plant opens"), "[Acme Robotics] Andersen plant opens", "a word that only starts like one is dropped as usual");
  assert.equal(L("Zeta Machines and Acme Robotics team up"), "[Acme Robotics] Zeta Machines and Acme Robotics team up", "another holding's name stays");
  assert.equal(L(`[${T}] Acme Robotics raises`), "[Acme Robotics] Raises", "the ticker tag is replaced");
  assert.equal(L("[Acme Robotics] Raises"), "[Acme Robotics] Raises", "never double-prefixed");
  assert.equal(L("[SOMEONE] Acme Robotics raises"), "[SOMEONE] Acme Robotics raises", "another bracket group: nothing added");
  assert.equal(L("Raises", ""), "Raises");
  assert.equal(H.labelText("QRX ships a unit", "QRX", T), "[QRX] Ships a unit");
});

// --- The cards -------------------------------------------------------------------------------------------------------

test("HL-6 itemCard: the label from the stored original title (never the headline), Holding for a holding key, none on aux cards", () => {
  const base = { id: 1, ticker: T, url: "https://example.com/h/1", score: 72, band: "digest", nm_first_seen: ago(HOUR) };
  const a = String(itemCard({ ...base, source_key: "syn_acme", role: "relationship", title: "Acme Robotics raises $40M" }));
  assert.match(a, /\[Acme Robotics\] Raises \$40M/);
  assert.match(a, /<span class="tag">Holding<\/span>/);
  assert.match(a, /Holding news/);
  assert.doesNotMatch(a, />Partner</);
  // A fund card whose headline names a holding but whose stored title does not: no label.
  const b = String(cardCard({ item_id: 2, ticker: T, grade_ticker: T, source_key: "fund_wire", title: "Fund monthly letter", headline: "Zeta Machines raises", headline_tag: "Press release" }));
  assert.doesNotMatch(b, /\[Zeta Machines\]/);
  // The same through the feed card with the stored title naming one holding: the label goes in front of the headline.
  const c = String(cardCard({ item_id: 3, ticker: T, grade_ticker: T, source_key: "fund_wire", title: "Fund leads round in Zeta Machines", headline: "Zeta Machines raises $40M Series A", headline_tag: "Press release" }));
  assert.match(c, /\[Zeta Machines\] Raises \$40M Series A/);
  // A null stored title is never replaced by the headline (the feed row carries orig_title: null).
  const c2 = String(cardCard({ item_id: 5, ticker: T, grade_ticker: T, source_key: "fund_wire", title: null, headline: "Zeta Machines raises $40M", headline_tag: "Press release" }));
  assert.doesNotMatch(c2, /\[Zeta Machines\]/);
  // A row with no orig_title at all (the Company and Today pages) still reads its title.
  const c3 = String(itemCard({ ...base, source_key: "fund_wire", title: "Zeta Machines raises $40M" }));
  assert.match(c3, /\[Zeta Machines\] Raises \$40M/);
  // A partner key (no fixed holding) keeps Partner.
  const d = String(itemCard({ ...base, source_key: "syn_partner", role: "relationship", title: "Partner news on QRX" }));
  assert.match(d, /\[QRX\] Partner news on QRX/);
  assert.match(d, /<span class="tag">Partner<\/span>/);
  // Aux cards never carry the label (decision 11: not yet), other tickers neither.
  const e = String(itemCard({ id: 4, entity_name: "Acme Robotics", entity_key: "acme", status: "private", source_key: "syn_acme", title: "Acme Robotics raises", url: "https://example.com/h/4" }, { kind: "aux" }));
  assert.doesNotMatch(e, /\[Acme Robotics\]/);
  const f = String(itemCard({ ...base, ticker: OTHER, source_key: "x", title: "Acme Robotics raises" }));
  assert.doesNotMatch(f, /\[Acme Robotics\]/);
  // Escaped like any title.
  const g = String(itemCard({ ...base, source_key: "syn_acme", role: "relationship", title: "Acme Robotics raises <b>$40M</b>" }));
  assert.match(g, /\[Acme Robotics\] Raises &lt;b&gt;\$40M&lt;\/b&gt;/);
});
function cardCard(it) {
  const { row, extra } = cardOf({ score: 70, band: "digest", first_seen: ago(HOUR), url: "https://example.com/h/x", ...it }, "coverage");
  return itemCard(row, { extra });
}

// --- /v1/feed ---------------------------------------------------------------------------------------------------------

let serial = 0;
function addRow(env, { ticker = T, source_key, title, role = null, seen = HOUR, url, state = "pending", skip_reason = null, story_of = null, headline = null }) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts, role, story_of, headline, headline_tag) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0, ?, ?, ?, ?)`)
    .run(810_000 + n, source_key, ticker, url || `https://example.com/hl/${n}`, title, ago(seen + HOUR), ago(seen), ago(seen), state, skip_reason, role, story_of,
      headline, headline ? "Press release" : null).lastInsertRowid);
  return id;
}
function gradeRow(env, id, score = 60) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(id).ticker;
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '[]', 0.8, 1, ?)`).run(id, own, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return gid;
}
async function getJson(env, path) {
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env, { waitUntil: () => {} });
  assert.equal(r.status, 200, path);
  return r.json();
}

test("HL-7 /v1/feed: holding and holding_title on a holding card only; the stored title and headline are unchanged", async () => {
  const env = sessionEnv();
  const a = addRow(env, { source_key: "syn_acme", role: "relationship", title: "Acme Robotics raises $40M" });
  gradeRow(env, a, 75);
  const b = addRow(env, { source_key: "fund_wire", title: "Fund reports NAV per share" });
  gradeRow(env, b, 65);
  const c = addRow(env, { ticker: OTHER, source_key: "syn_other", title: "Acme Robotics raises $40M elsewhere" });
  gradeRow(env, c, 65);
  const d = addRow(env, { source_key: "fund_wire", title: "Fund leads round in Zeta Machines", headline: "Zeta Machines raises $40M" });
  gradeRow(env, d, 70);
  const items = (await getJson(env, "/v1/feed?order=newest&limit=50")).items;
  const by = new Map(items.map((r) => [r.item_id, r]));
  assert.equal(by.get(a).holding, "Acme Robotics");
  assert.equal(by.get(a).holding_title, "[Acme Robotics] Raises $40M");
  assert.equal(by.get(a).title, "Acme Robotics raises $40M", "the stored title is unchanged");
  assert.equal(by.get(d).holding_title, "[Zeta Machines] Raises $40M - Press release");
  assert.equal(by.get(d).headline, "Zeta Machines raises $40M");
  for (const id of [b, c]) {
    assert.equal(Object.hasOwn(by.get(id), "holding"), false, `${id}: no holding key`);
    assert.equal(Object.hasOwn(by.get(id), "holding_title"), false);
  }
});

test("HL-8 grader routes: index.js computes the label inside the /v1/feed handler only", () => {
  const code = readFileSync(new URL("index.js", SRC), "utf8");
  const calls = [...code.matchAll(/holdingTitle\(/g)].map((m) => m.index);
  assert.equal(calls.length, 1);
  const feedStart = code.indexOf("async function feed(");
  const feedEnd = code.indexOf("\nasync function feedback(");
  assert.ok(calls[0] > feedStart && calls[0] < feedEnd, "the one call sits in feed()");
});

// --- The Company page ------------------------------------------------------------------------------------------------

async function addAux(env, { source_key, entity_key, url, title, score = 64 }) {
  const n = ++serial;
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, 'Synthetic peer', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(860_000 + n, source_key, entity_key, url, title, ago(2 * HOUR), ago(HOUR), ago(HOUR)).lastInsertRowid);
  const band = score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const gid = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthetic peer', NULL, ?, ?, 'synthetic aux why', '[]', '[]', 0.8, 1, ?)`).run(id, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  return id;
}

async function fundPage() {
  const env = sessionEnv();
  const ids = {};
  ids.key = addRow(env, { source_key: "syn_acme", role: "relationship", title: "Acme Robotics ships a new arm", url: "https://example.com/hl/acme-arm" });
  gradeRow(env, ids.key, 55);
  ids.own = addRow(env, { source_key: CH.own[0], title: "Fund leads $40M round in Zeta Machines" });
  gradeRow(env, ids.own, 62);
  ids.copy = addRow(env, { source_key: "syn_zeta", role: "relationship", title: "Zeta Machines closes $40M round", state: "skipped", skip_reason: "story_dup", story_of: ids.own });
  ids.plain = addRow(env, { source_key: CH.own[1], title: "Fund reports NAV per share", headline: "Zeta Machines lifts the fund's NAV" });
  gradeRow(env, ids.plain, 58);
  ids.lone = addRow(env, { source_key: "syn_acme_sec", role: "relationship", title: "Form D for Acme Robotics", state: "skipped", skip_reason: "story_dup", story_of: ids.plain });
  ids.aux = await addAux(env, { source_key: "managed_test_news", entity_key: CH.entities[0], url: "https://example.com/hl/acme-arm", title: "Acme Robotics ships a new arm" });
  return { env, ids };
}

test("HL-9 Company: a Holdings section after own items with holding-key and labelled rows and the held copies; fill counts unchanged", async () => {
  const { env, ids } = await fundPage();
  const d = await company.companyData(env, T, { now: NOW });
  assert.deepEqual(Object.keys(d.sections).slice(0, 2), ["own", "holdings"]);
  const rows = d.sections.holdings.rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.ok(byId.has(ids.key) && byId.has(ids.own), JSON.stringify(rows.map((r) => r.id)));
  assert.equal(byId.get(ids.key).holding, "Acme Robotics");
  assert.equal(byId.get(ids.own).holding, "Zeta Machines");
  // The held copy whose canonical is in Holdings sits under it, marked; the one whose canonical is not stands, marked.
  assert.deepEqual(byId.get(ids.own).copies?.map((c) => [c.id, c.held_copy]), [[ids.copy, true]]);
  assert.equal(byId.get(ids.lone).held_copy, true);
  assert.equal(byId.get(ids.lone).held_copy_of, "Fund reports NAV per share");
  // A headline naming a holding does not move a row.
  assert.ok(d.sections.own.rows.some((r) => r.id === ids.plain));
  assert.ok(!byId.has(ids.plain));
  assert.ok(!d.sections.key_accounts.rows.some((r) => r.id === ids.key), "no longer under key accounts");
  // The auxiliary copy of the same URL folds into the Holdings row, not into rivals.
  assert.deepEqual(byId.get(ids.key).aux_copies?.map((c) => [c.id, c.score]), [[ids.aux, 64]]);
  assert.ok(!d.sections.rivals.rows.some((r) => r.kind === "aux" && r.id === ids.aux));
  assert.equal(d.sections.holdings.filled, false, "Holdings never counts as filled");
  // The filled counts are the ones the page had with no holdings map.
  H.setHoldingsForTest({});
  try {
    const before = await company.companyData((await fundPage()).env, T, { now: NOW });
    assert.equal(Object.hasOwn(before.sections, "holdings"), false);
    for (const k of ["filled_count", "filled_excluding_reject_count", "filled_lenient_count"]) assert.equal(d[k], before[k], k);
    assert.deepEqual(d.filled, before.filled);
  } finally {
    H.setHoldingsForTest(MAP);
  }
  // section=holdings is a section of T only.
  assert.equal(company.parseCompanyQuery(new URLSearchParams({ ticker: T, section: "holdings" })).section, "holdings");
  assert.equal(company.parseCompanyQuery(new URLSearchParams({ ticker: OTHER, section: "holdings" })).status, 400);
});

test("HL-10 Company page: the Holdings heading, labelled cards, the held-copy marks and the auxiliary grade line; another name has no Holdings", async () => {
  const { env, ids } = await fundPage();
  const cookie = await sessionCookie(env);
  const r = await pfetch(worker, env, `/p/c/${T}`, { cookie });
  assert.equal(r.status, 200);
  const at = (s) => r.text.indexOf(s);
  assert.ok(at('<section id="own"') < at('<section id="holdings"') && at('<section id="holdings"') < at('<section id="filings"'), "after own items");
  const sec = r.text.slice(at('<section id="holdings"'), at('<section id="filings"'));
  assert.match(sec, /<h2>Holdings \(\d+\)<\/h2>/);
  assert.match(sec, /\[Acme Robotics\] Ships a new arm/);
  assert.match(sec, /\[Zeta Machines\] Fund leads \$40M round in Zeta Machines/);
  assert.match(sec, /held as a copy of Fund reports NAV per share/);
  assert.match(sec, /held as a copy, not graded/);
  assert.match(sec, new RegExp(`Auxiliary grade \\(Synthetic peer\\): 64 Borderline · <a href="/p/item\\?kind=aux&amp;id=${ids.aux}">open</a>`));
  assert.doesNotMatch(sec, /not filled/);
  // The newer look: the same copies and the same line, inside their cards.
  const look = (await pfetch(worker, { ...env, LOOK: "on" }, `/p/c/${T}`, { cookie })).text;
  const cardOf = (id) => (look.match(/<article class="card[\s\S]*?<\/article>/g) || []).find((c) => c.includes(`id="i${id}"`)) || "";
  assert.match(cardOf(ids.own), /<details class="copies"><summary>1 copy<\/summary>[\s\S]*held as a copy, not graded/);
  assert.match(cardOf(ids.key), /Auxiliary grade \(Synthetic peer\): 64 Borderline/);
  const o = await pfetch(worker, env, `/p/c/${OTHER}`, { cookie });
  assert.equal(o.status, 200);
  assert.doesNotMatch(o.text, /<section id="holdings"/);
});

// --- Story keys and Next up ---------------------------------------------------------------------------------------------

test("HL-11 story: a filing-line source keeps its URL fragment (or adds its key) in the sec key; every other source is unchanged", async () => {
  const filing = "https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/";
  const k = async (source_key, url) => (await story.storyKeys({ ticker: T, source_key, url, title: "Synthetic filing" }, "coverage")).story_key;
  assert.equal(await k("bot_marks", `${filing}d1.htm#holding-acme-robotics`), `sec:${T}:000123456726000001#holding-acme-robotics`);
  assert.notEqual(await k("bot_marks", `${filing}d1.htm#holding-acme-robotics`), await k("bot_marks", `${filing}d1.htm#holding-zeta-machines`));
  assert.equal(await k("bot_sec_commitment", `${filing}0001234567-26-000001-index.htm`), `sec:${T}:000123456726000001#bot_sec_commitment`);
  assert.equal(await k("edgar_syn", `${filing}0001234567-26-000001-index.htm`), `sec:${T}:000123456726000001`);
  assert.equal(await k("edgar_syn", `${filing}d1.htm#holding-acme-robotics`), `sec:${T}:000123456726000001`, "other sources ignore the fragment");
});

test("HL-12 Next up is unchanged: it does not read the holding label", () => {
  const code = readFileSync(new URL("portal-nextup.js", SRC), "utf8");
  assert.doesNotMatch(code, /holdings\.js|holdingFor|labelText/);
});
