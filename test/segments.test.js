// The segment filter (Physical AI / AI Apps / All): segments.js, the portal's Today and Companies
// views (portal-segment.js) and GET /v1/feed?segment=. All is the default: with SEGMENT_FILTER unset it is
// every page byte for byte as before the filter (the chips show on a segment's view only); "on" adds the
// chips to the All view and nothing else; "off" ignores ?segment= and draws no chips.
// Synthetic fixtures only (example.com, the ticker TST). The portal tests pick one AI Apps ticker from
// the bundled segments.json at run time; the /v1/feed tests load the Worker with a synthetic mapping
// (the bundled covered.json's second plain ticker as the one AI Apps name), so they hold whatever
// covered.json lists.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addItem, addGrade } from "./helpers/d1.js";
import { loadWorker } from "./helpers/worker.js";
import { loadWorkerModule, sessionEnv, sessionCookie, ORIGIN, UA, TOKENS } from "./helpers/portal.js";

const { imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const seg = await imp("segments.js");
const { segmentFilterOn, segmentChipsOnAll } = await imp("view-switches.js");
const { MUTED_SQL } = await imp("tuning.js");
const { CARD_CAP } = await imp("portal-today.js");

const MAP = JSON.parse(readFileSync(new URL("../worker/src/segments.json", import.meta.url), "utf8"));
const AIT = seg.AI_APPS_TICKERS[0];
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const at = (ms) => new Date(ms).toISOString();
let serial = 0;

async function open(env, path, { tickers = ["TST", AIT] } = {}) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers, muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  // The CSP nonce differs per open.
  return { status: res.status, text: (await res.text()).replace(/nonce="[^"]*"/g, 'nonce="N"') };
}

async function card(env, ticker, score, over = {}) {
  const n = ++serial;
  const id = await addItem(env.DB, { ticker, title: `Synthetic segment item ${n}`, url: `https://example.com/s/${n}`,
    nm_first_seen: at(NOW - n * 1000), ingested_at: at(NOW - n * 1000), published: at(NOW - 3_600_000), ...over });
  if (score !== null) await addGrade(env.DB, id, { score, graded_at: at(NOW - n * 500) });
  return id;
}
const cardIds = (text) => [...text.matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
const chips = (text) => /<nav class="presets segments" aria-label="Segment">.*?<\/nav>\n/s.exec(text)?.[0] ?? null;
const quiet = (text) => [.../<ul class="names quiet">(.*?)<\/ul>/s.exec(text)?.[1].matchAll(/>([A-Z0-9.]+)<\/a>/g) ?? []].map((m) => m[1]);

// --- segments.js -----------------------------------------------------------------------------
test("SG-1: the mapping lists upper-case tickers once; a ticker it lists is AI Apps, every other is Physical AI", () => {
  assert.deepEqual(Object.keys(MAP), ["ai_apps"]);
  assert.ok(MAP.ai_apps.length > 0);
  for (const t of MAP.ai_apps) assert.match(t, /^[A-Z][A-Z0-9.]{0,9}$/);
  assert.equal(new Set(MAP.ai_apps).size, MAP.ai_apps.length);
  assert.deepEqual(seg.AI_APPS_TICKERS, [...MAP.ai_apps].sort());
  assert.equal(seg.segmentOf(AIT), "ai_apps");
  assert.equal(seg.segmentOf(AIT.toLowerCase()), "ai_apps");
  assert.equal(seg.segmentOf("TST"), "physical_ai");
  assert.equal(seg.segmentOf(null), "physical_ai");
});

test("SG-2: parseSegment and segmentTickers; All returns the very list", () => {
  assert.equal(seg.parseSegment(" AI_Apps "), "ai_apps");
  assert.equal(seg.parseSegment("physical_ai"), "physical_ai");
  for (const v of [null, undefined, "", "all", "bogus", "ai apps"]) assert.equal(seg.parseSegment(v), "all");
  const list = ["TST", AIT, "TS2"];
  assert.equal(seg.segmentTickers(list, "all"), list);
  assert.deepEqual(seg.segmentTickers(list, "ai_apps"), [AIT]);
  assert.deepEqual(seg.segmentTickers(list, "physical_ai"), ["TST", "TS2"]);
  assert.deepEqual(seg.segmentTickers(null, "ai_apps"), []);
  assert.deepEqual(seg.SEGMENTS.map(([k]) => k), ["all", "physical_ai", "ai_apps"]);
  assert.equal(segmentFilterOn({}), true);
  assert.equal(segmentFilterOn({ SEGMENT_FILTER: " OFF " }), false);
  assert.equal(segmentFilterOn({ SEGMENT_FILTER: "on" }), true);
  assert.equal(segmentChipsOnAll({}), false);
  assert.equal(segmentChipsOnAll({ SEGMENT_FILTER: " On " }), true);
  assert.equal(segmentChipsOnAll({ SEGMENT_FILTER: "yes" }), false);
});

// --- portal Today -----------------------------------------------------------------------------
test("SG-3: Today narrows cards, the quiet list and the links to the segment; All shows both", async () => {
  const env = sessionEnv();
  const tst = await card(env, "TST", 85);
  const ait = await card(env, AIT, 80);
  const all = await open(env, "/p/today");
  assert.equal(all.status, 200);
  assert.deepEqual(cardIds(all.text).sort((a, b) => a - b), [tst, ait].sort((a, b) => a - b));
  assert.equal(chips(all.text), null, "unset: no chips on the All view");
  env.SEGMENT_FILTER = "on";
  assert.match(chips((await open(env, "/p/today")).text), /<a href="\/p\/today\?range=today" aria-current="true">All<\/a>/);
  delete env.SEGMENT_FILTER;
  const apps = await open(env, "/p/today?segment=ai_apps&range=7d");
  assert.deepEqual(cardIds(apps.text), [ait]);
  assert.match(chips(apps.text), /<a href="\/p\/today\?range=7d&amp;segment=ai_apps" aria-current="true">AI Apps<\/a>/);
  // The All chip leads to ?segment=all: the All view with the chips, so the chips never lead to a page without them.
  assert.match(chips(apps.text), /<a href="\/p\/today\?range=7d&amp;segment=all">All<\/a>/);
  const allChip = await open(env, "/p/today?range=7d&segment=all");
  assert.deepEqual(cardIds(allChip.text), cardIds((await open(env, "/p/today?range=7d")).text));
  assert.match(chips(allChip.text), /<a href="\/p\/today\?range=7d&amp;segment=all" aria-current="true">All<\/a>/);
  assert.match(chips(allChip.text), /<a href="\/p\/today\?range=7d&amp;segment=physical_ai">Physical AI<\/a>/);
  assert.match(allChip.text, /<a href="\/p\/today\?segment=all&amp;range=today">/, "the range presets keep the chips");
  assert.match(chips((await open(env, "/p/c?segment=all")).text), /<a href="\/p\/c\?segment=all" aria-current="true">All<\/a>/);
  // The range presets, the date form and the label forms keep the segment.
  assert.match(apps.text, /<a href="\/p\/today\?segment=ai_apps&amp;range=today">/);
  assert.match(apps.text, /<input type="hidden" name="segment" value="ai_apps">/);
  assert.match(apps.text, /name="return" value="\/p\/today\?range=7d&amp;segment=ai_apps"/);
  const phys = await open(env, "/p/today?segment=physical_ai");
  assert.deepEqual(cardIds(phys.text), [tst]);
  // The quiet list is the segment's own names.
  const env2 = sessionEnv();
  await card(env2, "TST", 30);
  assert.deepEqual(quiet((await open(env2, "/p/today?segment=physical_ai")).text), ["TST"]);
  assert.deepEqual(quiet((await open(env2, "/p/today?segment=ai_apps")).text), [AIT]);
  assert.deepEqual(quiet((await open(env2, "/p/today")).text), ["TST", AIT]);
});

test("SG-4: the 150-card cap applies per segment, so one segment cannot crowd out the other", async () => {
  const env = sessionEnv({ DUP_FOLD: "off" });
  for (let i = 0; i < CARD_CAP + 5; i++) await card(env, "TST", 85);
  const apps = [];
  for (let i = 0; i < 4; i++) apps.push(await card(env, AIT, 75));
  const all = await open(env, "/p/today");
  assert.equal(cardIds(all.text).length, CARD_CAP);
  assert.equal(cardIds(all.text).filter((id) => apps.includes(id)).length, 0, "All is today's view: the higher scores fill it");
  assert.deepEqual(cardIds((await open(env, "/p/today?segment=ai_apps")).text).sort((a, b) => a - b), apps);
  assert.equal(cardIds((await open(env, "/p/today?segment=physical_ai")).text).length, CARD_CAP);
});

test("SG-5: a segment with no covered name says so and shows no card", async () => {
  const env = sessionEnv();
  await card(env, "TST", 90);
  const r = await open(env, "/p/today?segment=ai_apps", { tickers: ["TST"] });
  assert.deepEqual(cardIds(r.text), []);
  assert.match(r.text, /No AI Apps name is in the covered universe yet\./);
  assert.match(r.text, /No covered names in this segment\./);
  assert.doesNotMatch(r.text, /Every covered name has a card/);
});

test("SG-6: unset, All is the page as it was; \"on\" adds only the chips; \"off\" ignores ?segment= and draws no chips", async () => {
  const fill = async (env) => { for (const [t, s] of [["TST", 95], [AIT, 75], ["TST", 50], [AIT, 20], ["TST", null]]) await card(env, t, s); };
  for (const path of ["/p/today", "/p/today?range=7d", "/p/today?rejects=1", "/p/c"]) {
    serial = 0;
    const offEnv = sessionEnv({ SEGMENT_FILTER: "off" });
    await fill(offEnv);
    const off = await open(offEnv, path);
    const offSeg = await open(offEnv, `${path}${path.includes("?") ? "&" : "?"}segment=ai_apps`);
    assert.equal(chips(off.text), null, path);
    assert.equal(offSeg.text, off.text, `${path}: off ignores the segment`);
    serial = 0;
    const unsetEnv = sessionEnv();
    await fill(unsetEnv);
    const unset = await open(unsetEnv, path);
    assert.equal(unset.text, off.text, `${path}: unset, All is the old page byte for byte`);
    assert.equal((await open(unsetEnv, `${path}${path.includes("?") ? "&" : "?"}segment=bogus`)).text, unset.text, `${path}: an unknown segment is All`);
    assert.ok(chips((await open(unsetEnv, `${path}${path.includes("?") ? "&" : "?"}segment=ai_apps`)).text), `${path}: a segment's view has chips`);
    serial = 0;
    const onEnv = sessionEnv({ SEGMENT_FILTER: " ON " });
    await fill(onEnv);
    const on = await open(onEnv, path);
    assert.ok(chips(on.text), path);
    assert.equal(on.text.replace(chips(on.text), ""), off.text, `${path}: "on", All differs from the old page by the chips only`);
  }
});

// An item whose own ticker is `own`, its primary grade `ownScore`, and a grade for `other` at `otherScore`
// from the same grading pass (or from `run` when given: an older pass, so that grade is not current).
async function crossCard(env, own, ownScore, other, otherScore, { run = "run-1" } = {}) {
  const id = await card(env, own, null);
  await addGrade(env.DB, id, { ticker: other, score: otherScore, run_id: run, graded_at: at(NOW - 2000) });
  await addGrade(env.DB, id, { score: ownScore, run_id: "run-1", graded_at: at(NOW - 1000) });
  return id;
}
const cardOf = (text, id) => new RegExp(`<article class="card" id="i${id}">.*?</article>`, "s").exec(text)?.[0] ?? "";
const shownTk = (text, id) => /<a class="tk" href="[^"]*">([A-Z0-9.]+)<\/a>[\s\S]*?<span class="n">(\d+)</.exec(cardOf(text, id))?.slice(1) ?? null;

test("SG-9: an item graded for names in both segments is a card in both, each with that segment's grade", async () => {
  const env = sessionEnv();
  const x = await crossCard(env, AIT, 60, "TST", 85);
  const all = await open(env, "/p/today");
  assert.deepEqual(cardIds(all.text), [x]);
  assert.deepEqual(shownTk(all.text, x), [AIT, "60"], "All shows the primary grade, as before");
  const phys = await open(env, "/p/today?segment=physical_ai");
  assert.deepEqual(cardIds(phys.text), [x], "the Physical AI grade keeps the item in the Physical AI view");
  assert.deepEqual(shownTk(phys.text, x), ["TST", "85"]);
  assert.match(cardOf(phys.text, x), /<input type="hidden" name="ticker" value="TST">/, "a label there is for the Physical AI grade");
  assert.deepEqual(quiet(phys.text), [], "TST has a card at 60 or more");
  const apps = await open(env, "/p/today?segment=ai_apps");
  assert.deepEqual(cardIds(apps.text), [x]);
  assert.deepEqual(shownTk(apps.text, x), [AIT, "60"]);
  assert.deepEqual(quiet(apps.text), []);
  // The other way round: a Physical AI item with an AI Apps grade shows in AI Apps under that grade.
  const env2 = sessionEnv();
  const y = await crossCard(env2, "TST", 72, AIT, 66);
  assert.deepEqual(cardIds((await open(env2, "/p/today?segment=physical_ai")).text), [y]);
  const apps2 = await open(env2, "/p/today?segment=ai_apps");
  assert.deepEqual(cardIds(apps2.text), [y]);
  assert.deepEqual(shownTk(apps2.text, y), [AIT, "66"]);
  // A grade for the other segment's name from an older pass (not current) does not pull the item across.
  const env3 = sessionEnv();
  const z = await crossCard(env3, AIT, 60, "TST", 85, { run: "run-0" });
  assert.deepEqual(cardIds((await open(env3, "/p/today?segment=physical_ai")).text), []);
  assert.deepEqual(quiet((await open(env3, "/p/today?segment=physical_ai")).text), ["TST"]);
  assert.deepEqual(cardIds((await open(env3, "/p/today?segment=ai_apps")).text), [z]);
});

test("SG-10: LEDGER_TODAY=1: a segment view does not count the other segment's cards as names no longer covered", async () => {
  const env = sessionEnv({ LEDGER_TODAY: "1" });
  await card(env, "TST", 85);
  await card(env, AIT, 80);
  await card(env, AIT, 75);
  const notShown = (text) => /<p class="meta notshown"[^>]*data-outside="(\d+)"[^>]*>Not shown here: ([^<]*)</.exec(text)?.slice(1) ?? null;
  for (const path of ["/p/today", "/p/today?segment=physical_ai", "/p/today?segment=ai_apps"]) {
    assert.deepEqual(notShown((await open(env, path)).text), ["0", "no graded card is hidden in this range · "], path);
  }
  // A graded item of a name outside the covered universe is still counted, in every view.
  await card(env, "TSZ", 70);
  for (const path of ["/p/today", "/p/today?segment=physical_ai", "/p/today?segment=ai_apps"]) {
    assert.deepEqual(notShown((await open(env, path)).text), ["1", "1 for a name no longer covered · "], path);
  }
});

// --- portal Companies -------------------------------------------------------------------------
test("SG-7: the company index lists the segment's names", async () => {
  const env = sessionEnv();
  const names = (text) => [...(/<ul class="names">(.*?)<\/ul>/s.exec(text)?.[1] ?? "").matchAll(/>([A-Z0-9.]+)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(names((await open(env, "/p/c")).text), ["TST", AIT]);
  assert.deepEqual(names((await open(env, "/p/c?segment=ai_apps")).text), [AIT]);
  assert.deepEqual(names((await open(env, "/p/c?segment=physical_ai")).text), ["TST"]);
  const empty = await open(env, "/p/c?segment=ai_apps", { tickers: ["TST"] });
  assert.match(empty.text, /No covered names in this segment yet\./);
  assert.match(chips(empty.text), /<a href="\/p\/c\?segment=ai_apps" aria-current="true">AI Apps<\/a>/);
});

// --- GET /v1/feed?segment= --------------------------------------------------------------------
const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const synWorker = await loadWorker({ patch: (f, code) => (f === "segments.js"
  ? code.replace(/import SEGMENT_MAP from [^;]+;/, `const SEGMENT_MAP = { ai_apps: ["${CT2}"] };`) : code) });

async function feed(env, q) {
  const res = await synWorker.fetch(new Request(`https://zenith.example.com/v1/feed${q}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  assert.equal(res.status, 200, q);
  return res.json();
}

test("SG-8: /v1/feed?segment= keeps the segment's cards and says so; no parameter, All or an unknown value is today's answer", async () => {
  const env = sessionEnv();
  const a = await card(env, CT, 85);
  const b = await card(env, CT2, 80);
  const base = await feed(env, "?order=newest");
  assert.deepEqual(base.items.map((r) => r.item_id).sort((x, y) => x - y), [a, b].sort((x, y) => x - y));
  assert.equal("segment" in base, false);
  for (const q of ["?order=newest&segment=all", "?order=newest&segment=bogus"]) assert.deepEqual(await feed(env, q), base, q);
  const apps = await feed(env, "?order=newest&segment=ai_apps");
  assert.deepEqual(apps.items.map((r) => r.item_id), [b]);
  assert.equal(apps.segment, "ai_apps");
  const phys = await feed(env, "?min_score=70&segment=physical_ai");
  assert.deepEqual(phys.items.map((r) => r.item_id), [a]);
  assert.equal(phys.segment, "physical_ai");
  // With a ticker, the segment narrows further (a ticker outside it shows nothing).
  assert.deepEqual((await feed(env, `?ticker=${CT}&segment=ai_apps`)).items, []);
  // SEGMENT_FILTER=off: the parameter is ignored.
  env.SEGMENT_FILTER = "off";
  assert.deepEqual(await feed(env, "?order=newest&segment=ai_apps"), base);
});

test("SG-11: /v1/feed?segment= shows an item graded for names in both segments in both, with that segment's grade", async () => {
  for (const fold of ["off", undefined]) {
    const env = sessionEnv(fold ? { DUP_FOLD: fold } : {});
    const x = await crossCard(env, CT2, 60, CT, 85);
    const base = await feed(env, "?order=newest");
    assert.deepEqual(base.items.map((r) => [r.item_id, r.grade_ticker, r.score]), [[x, CT2, 60]]);
    const phys = await feed(env, "?order=newest&segment=physical_ai");
    assert.deepEqual(phys.items.map((r) => [r.item_id, r.grade_ticker, r.score]), [[x, CT, 85]]);
    assert.deepEqual((await feed(env, "?min_score=70&segment=physical_ai")).items.map((r) => r.item_id), [x]);
    assert.deepEqual((await feed(env, "?min_score=70&segment=ai_apps")).items, [], "the AI Apps grade is under the floor");
    const apps = await feed(env, "?order=newest&segment=ai_apps");
    assert.deepEqual(apps.items.map((r) => [r.item_id, r.grade_ticker, r.score]), [[x, CT2, 60]]);
    // An older pass's grade for the other segment's name is not current: no card there.
    const old = await crossCard(env, CT2, 61, CT, 90, { run: "run-0" });
    assert.deepEqual((await feed(env, "?order=newest&segment=physical_ai")).items.map((r) => r.item_id), [x]);
    assert.deepEqual((await feed(env, "?order=newest&segment=ai_apps")).items.map((r) => r.item_id), [old, x]);
  }
});
