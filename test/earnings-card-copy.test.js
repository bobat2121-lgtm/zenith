// A private copy's own card (EARNINGS_CARD=seven_four): seven bullets for a covered company, four for another, no topic of the
// writer's choosing; the `focus` its auxiliary claims carry (worker/src/earnings-focus.js); the site beside its transcript
// link and "Your actions"; the transcript desk's pause on the health tile.
// Synthetic data only (TST, TS2, syn_aux, the made-up copies a00 and a99).
import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { insertRow, rows } from "./helpers/earnings-fixtures.js";
import { seedVerifyEvent, addVerifyText, verifySummaryFor, verifyFixture, VERIFY_TEXTS } from "./helpers/earnings-cli.js";
import { FORMATS, formatsOf, limitsFor } from "../worker/src/earnings-format.js";
import { verifySummary } from "../worker/src/earnings-verify.js";
import { focusOf, ownRules, peerNote } from "../worker/src/earnings-focus.js";
import { builtCopy, dropTemp, loadBuilt } from "./helpers/copies.js";

hookJsonImports();
after(dropTemp);
const API = await import("../worker/src/earnings-api.js");
const PE = await import("../worker/src/portal-earnings.js");
const NOW = Date.parse("2026-03-18T16:00:00.000Z"), MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const post = (path, body) => new Request(`https://zenith.test${path}`, { method: "POST", body: JSON.stringify(body) });
const copyEnv = (over = {}) => ({ DB: zenithDb(), EARNINGS: "summarize", COPY_ID: "a00", EARNINGS_CARD: "seven_four", ...over });
const claimOf = async (env, event, companies = {}) => (await API.earningsClaim(env, post("/v1/earnings/claim", { event_id: event }), { companies })).json();
async function frozen(fn, now = NOW) {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}

// --- the card ----------------------------------------------------------------------------------------
// A good summary of the owner's card cut to the copy's: n bullets, no topic.
function summaryOf(name, n) {
  const s = structuredClone(verifyFixture(name));
  s.bullets = s.bullets.slice(0, n);
  if (s.format === "aux" || name.startsWith("aux")) delete s.chosen_tag;
  while (s.bullets.length < n) s.bullets.push({ n: s.bullets.length + 1, title: "Widget supply", text: "More widgets came." });
  return s;
}
const check = (s, over = {}) => {
  const texts = over.stage === "first_take" || s.stage === "first_take" ? VERIFY_TEXTS.filter((t) => t.kind !== "transcript") : VERIFY_TEXTS;
  const pipeline = s.format;
  return verifySummary(s, { event: { ...verifyFixture("claim.json").event, id: s.event_id, pipeline }, stage: s.stage, format: s.format,
    texts: texts.map((t, i) => ({ text_id: i + 1, sha256: null, ...t })), card: "seven_four", ...over });
};
const blocked = (r) => (r.blocking || []).map((b) => b.class ?? b.check ?? b[0]);

test("the copy's card: 7 and 4 bullets pass, first take too; 8, 5 and 3 are refused", () => {
  for (const [name, n] of [["coverage-full.json", 7], ["coverage-first-take.json", 7], ["aux-full.json", 4], ["aux-first-take.json", 4]]) {
    const r = check(summaryOf(name, n));
    assert.deepEqual(r.blocking, [], name);
    assert.equal(r.card.bullets.length, n, name);
  }
  for (const [name, n] of [["coverage-full.json", 8], ["coverage-full.json", 6], ["coverage-first-take.json", 8], ["aux-full.json", 5], ["aux-full.json", 3],
    ["aux-first-take.json", 5], ["aux-first-take.json", 3]]) {
    const r = check(summaryOf(name, n));
    assert.equal(r.ok, false, `${name} ${n}`);
    assert.ok(blocked(r).includes("bullets"), `${name} ${n}: ${JSON.stringify(r.blocking)}`);
  }
});

test("the copy's auxiliary card has no topic: a chosen_tag is refused", () => {
  const s = summaryOf("aux-full.json", 4);
  s.chosen_tag = "Widget supply";
  const r = check(s);
  assert.equal(r.ok, false);
  assert.deepEqual(blocked(r), ["title"]);
  assert.equal(check({ ...s, chosen_tag: null }).ok, true, "null says there is none");
});

test("no card named, or any other word, is the main Zenith's card", () => {
  const s = verifyFixture("aux-full.json");
  for (const card of [undefined, null, "owner", "SEVEN_FOUR"]) {
    assert.equal(check(s, { card }).ok, true, String(card));
    assert.equal(formatsOf(card), FORMATS);
    assert.deepEqual(limitsFor("aux", card), limitsFor("aux"));
  }
  assert.equal(check(s).ok, false);
});

test("the copy's limits: today's five, then the titles, the first take's count and the pending bullets", () => {
  const titles = ["Prints", "New", "Forecast", "Takeaways", "Easy to miss", "Highlights", "Balance sheet"];
  assert.equal(JSON.stringify(limitsFor("coverage", "seven_four")), JSON.stringify({ words: [150, 220], bullets: [7, 7], bullet_words: [15, 30],
    quote_words_max: 40, forecast_quote_words_max: 15, titles, first_take_bullets: [7, 7], pending: [4, 5] }));
  assert.equal(JSON.stringify(limitsFor("aux", "seven_four")), JSON.stringify({ words: [80, 120], bullets: [4, 4], bullet_words: [15, 30],
    quote_words_max: 40, forecast_quote_words_max: 15, titles: ["Prints", "New", "Takeaways", "Released"], first_take_bullets: [4, 4], pending: [3] }));
  assert.equal(limitsFor("other", "seven_four"), null);
});

test("a copy's claim names its card, and its summary is checked against it and stored", async () => {
  const env = copyEnv();
  for (const [pipeline, subject, n] of [["coverage", "TST", 7], ["aux", "syn_aux", 4]]) {
    const { event } = seedVerifyEvent(env.DB, { pipeline, subject, ticker: pipeline === "aux" ? null : "TST" });
    addVerifyText(env.DB, event, "transcript");
    await frozen(async () => {
      const c = await claimOf(env, event);
      assert.equal(c.card, "seven_four");
      assert.equal(c.format, pipeline, "the stored format keeps its name");
      assert.deepEqual(c.limits, limitsFor(pipeline, "seven_four"));
      const send = (summary) => API.earningsSummary(env, post("/v1/earnings/summary", { claim_id: c.claim_id, summary }));
      const bad = await send({ ...summaryOf(`${pipeline}-full.json`, n + 1), event_id: event });
      assert.equal(bad.status, 422);
      const good = await send({ ...summaryOf(`${pipeline}-full.json`, n), event_id: event });
      assert.equal(good.status, 200, await good.clone().text());
    });
  }
  assert.deepEqual(env.DB.rows("SELECT json_array_length(card_json, '$.bullets') n FROM earnings_summaries ORDER BY id").map((r) => r.n), [7, 4]);
});

test("a copy with no card set keeps the main Zenith's card and limits; its claim names none", async () => {
  const env = copyEnv({ EARNINGS_CARD: undefined });
  const { event } = seedVerifyEvent(env.DB);
  const c = await frozen(() => claimOf(env, event));
  assert.deepEqual(c.limits, limitsFor("coverage"));
  assert.equal(Object.hasOwn(c, "card"), false);
});

// --- the focus ---------------------------------------------------------------------------------------
const { loadRelations } = await import("../worker/src/relations.js");
const SRC = {
  rel: loadRelations({ covered: { tickers: ["TST", "TS2", "TS3"] }, aux: { sources: {} }, match: {}, industry: {}, relations: { peers: { syn_aux: { name: "Synthco Aux (private)", reads: [{ ticker: "TST", direction: "-" }, { ticker: "TS2", direction: "+" }, { ticker: "TS3", direction: "±" }] },
    syn_none: { name: "Synthco None", reads: [] } }, rivals: { TS2: ["syn_rival"] } } }),
  peers: "# Peer notes\n\n### Synthco Auxiliary\nAnother company.\n\n### Synthco Aux (private)\n- **Matters:** new widget plants, because they rival TST.\n#### More\nKept.\n\n### Next\nNot this.\n",
  rubric: "# Aux\n\n## 12. Other\n\nx\n\n## 13. The analyst's own rules\n\nThe template's paragraph.\n\n- A plant opening scores 80. (made-up rule)\n",
  names: { TST: ["Testco Holdings, Inc."], TS2: ["Testco Two Inc."] },
};
const SHEETS = { TST: { "What the stock trades on": "Widget orders.", Drivers: "Not sent." } };

test("the focus: the covered names it affects with each direction, the note that says why, what they trade on, the analyst's rules", async () => {
  assert.equal(await focusOf("syn_aux", "Synthco", (t) => SHEETS[t], SRC), `# The analyst's focus

## Covered names this company affects

- TST (Testco Holdings, Inc.): opposite direction (-): a competitor
- TS2 (Testco Two Inc.): same direction (+): a partner, a customer or a sign of demand
- TS3: depends on the event (±)

## Note on Synthco Aux (private)

- **Matters:** new widget plants, because they rival TST.
#### More
Kept.

## What TST trades on

Widget orders.

## The analyst's own rules

- A plant opening scores 80. (made-up rule)
`);
});

test("the focus: a company with no peer entry gets the rules alone; with nothing to say it is null", async () => {
  assert.equal(await focusOf("syn_other", "Other", () => null, SRC), "# The analyst's focus\n\n## The analyst's own rules\n\n- A plant opening scores 80. (made-up rule)\n");
  const none = { ...SRC, rubric: "## 13. The analyst's own rules\n\nThe template's paragraph.\n" };
  for (const s of ["syn_other", "syn_none", "constructor", "", null]) assert.equal(await focusOf(s, "Other", () => null, none), null, String(s));
  assert.equal(await focusOf("syn_next", "next", () => null, none), "# The analyst's focus\n\n## Note on next\n\nNot this.\n", "a note found by the display name");
  assert.match(await focusOf("syn_rival", "Rival", () => null, none), /- TS2 \(Testco Two Inc\.\): opposite direction/, "a declared rival");
  assert.equal(ownRules("no such section"), "");
  assert.equal(peerNote(undefined, SRC.peers), "");
});

test("the claim: focus for a copy's auxiliary company only; no such key for its covered ones or for the main Zenith", async () => {
  for (const [COPY_ID, pipeline, has] of [["a00", "aux", true], ["a00", "coverage", false], [undefined, "aux", false], [undefined, "coverage", false]]) {
    const env = { DB: zenithDb(), EARNINGS: "summarize", ...(COPY_ID ? { COPY_ID } : {}) };
    const { event } = seedVerifyEvent(env.DB, { pipeline, subject: pipeline === "aux" ? "syn_aux" : "TST" });
    const c = await frozen(() => claimOf(env, event));
    assert.equal(Object.hasOwn(c, "focus"), has, `${COPY_ID} ${pipeline}`);
    if (has) assert.equal(c.focus, null, "this checkout's peer list and rules say nothing of a made-up company");
  }
});

test("a built copy's claim holds its own analyst's words and none of another's", async () => {
  const text = {};
  for (const [copy, subject] of [["a00", "example_toboggans"], ["a99", "example_kites"]]) {
    const { dir } = await builtCopy(copy);
    const { imp } = await loadBuilt(dir);
    const built = await imp("earnings-api.js"), { COMPANIES } = await imp("rubric.generated.js");
    const env = copyEnv({ COPY_ID: copy });
    const { event } = seedVerifyEvent(env.DB, { pipeline: "aux", subject, ticker: null });
    const c = await frozen(async () => (await built.earningsClaim(env, post("/v1/earnings/claim", { event_id: event }), { companies: COMPANIES })).json());
    text[copy] = c.focus;
    assert.match(c.focus, /## Covered names this company affects\n\n- TST[^\n]*: opposite direction \(-\)/, copy);
    assert.match(c.focus, /## What TST trades on\n\n1\. Plant count\./, copy);
    assert.match(c.focus, new RegExp(`made-up rule of ${copy}`), copy);
    assert.doesNotMatch(c.focus, /Nothing below this paragraph/, "the template's own paragraph is not a rule");
  }
  assert.match(text.a99, /## Note on Example Kites \(private\)\n\n- \*\*Matters:\*\* new factories\./);
  assert.doesNotMatch(text.a00, /a99|Kites/);
  assert.doesNotMatch(text.a99, /a00|[Tt]oboggan/);
});

// --- the page ----------------------------------------------------------------------------------------
const pageModel = (source) => ({ id: 7, pipeline: "coverage", subject: "TST", period_label: "third quarter 2026", state: "transcript_found", display_name: "Testco Corp.",
  watch_ticker: "TST", summary_id: 70, stage: "full", submitted_at: "2026-03-18T21:19:00.000Z", marked_wrong: false,
  card: { format: "coverage", stage: "full", period_label: "third quarter 2026", alert: null, bullets: [{ n: 1, title: "Prints", text: "Revenue $16.0M.", lines: [], withheld_note: null }],
    links: { transcript: { url: "https://testco.example.com/call", source, label: "Transcript" }, press_release: null } } });
const line = (m, opt) => /<p class="earn-links">[\s\S]*?<\/p>/.exec(String(PE.earningsCard(m, opt)))[0];

test("in a copy the card names the transcript's site beside the link; the main Zenith's keeps it in the title", () => {
  const m = pageModel("Stock Analysis (data source: Quartr)");
  assert.match(line(m, { copy: true }), /title="Stock Analysis \(data source: Quartr\)">Transcript \(Stock Analysis\)<\/a>/);
  assert.match(line(m), /title="Stock Analysis \(data source: Quartr\)">Transcript<\/a>/);
  assert.match(line(pageModel("Testco investor relations"), { copy: true }), />Transcript \(Testco investor relations\)<\/a>/);
  assert.match(line(pageModel(null), { copy: true }), />Transcript<\/a>/, "no source: the word alone");
});

test("the event page of a copy: Your actions and the site's name; the main Zenith's page unchanged", async () => {
  const m = pageModel("Stock Analysis (data source: Quartr)");
  const { event } = { event: { event_id: 7, pipeline: "coverage", subject: "TST", display_name: "Testco Corp.", ticker: "TST", period_label: "third quarter 2026",
    state: "transcript_found", release_at: "2026-03-18T14:00:00.000Z", latest: { summary_id: 70, stage: "full", submitted_at: m.submitted_at, card: m.card, marked_wrong: false } } };
  const get = async () => Response.json({ ...event, mode: "summarize", texts: [], summaries: [], actions: [], fires: [], checks: null });
  const view = async (env) => String((await PE.earningsView({ env: { EARNINGS: "summarize", ...env }, url: new URL("https://zenith.test/p/earnings?e=7"), earnings: { get }, auth: { ok: true }, now: NOW })).body);
  const own = await view({}), copy = await view({ COPY_ID: "a00" });
  assert.match(own, /<h2 id="earn-actions">Owner actions<\/h2>[\s\S]*No owner actions yet\./);
  assert.match(copy, /<h2 id="earn-actions">Your actions<\/h2>[\s\S]*No actions yet\./);
  assert.doesNotMatch(copy, /[Oo]wner actions/);
  assert.match(copy, />Transcript \(Stock Analysis\)<\/a>/);
  assert.doesNotMatch(own, /Transcript \(/);
});

// --- the tile ----------------------------------------------------------------------------------------
test("the health tile shows the transcript desk's pause while it lasts; without one it answers as before", async () => {
  const tile = async (value) => {
    const env = copyEnv();
    insertRow(env.DB, "earnings_hosts", rows.host({}));
    if (value !== undefined) insertRow(env.DB, "earnings_state", { key: "desk", value });
    const url = new URL("https://zenith.test/v1/earnings?view=tile");
    return (await frozen(() => API.earningsRoute(env, url))).text();
  };
  const plain = await tile(undefined);
  assert.equal(JSON.parse(plain).hosts.length, 1);
  const desk = (until) => JSON.stringify({ desk: { since: iso(NOW - 60 * MIN), until, reason: "robots.txt changed" } });
  for (const v of ["not json", "null", "[]", "{}", JSON.stringify({ desk: null }), desk(null), desk(iso(NOW - MIN))]) assert.equal(await tile(v), plain, v);
  const paused = JSON.parse(await tile(desk(iso(NOW + 60 * MIN))));
  assert.deepEqual(paused.hosts[1], { host: "analysts' reader", paused: true, reason: "robots.txt changed", terms_changed_at: null });
  assert.deepEqual({ ...paused, status: "ok", hosts: paused.hosts.slice(0, 1) }, JSON.parse(plain));
  assert.equal(paused.status, "warn", "as a pause of its own does");
});
