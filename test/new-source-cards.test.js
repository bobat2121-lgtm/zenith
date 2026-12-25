// The federal contract notices (contract_notices) and the AI launch readers (ai_launches: each company's own channel)
// from intake to the grader's claim to the portal card: the right page, the right tickers, the right label and picture.
// Made-up titles, bodies and links on the catalog's keys.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, request, TOKENS as WORKER_TOKENS } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";
import { APP, portalTables, sessionCookie, pfetch } from "./helpers/portal.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { sourceLabel, glyphKind } = await import("../worker/src/portal-html.js");
const { cardFor } = await import("../worker/src/portal-look-cards.js");
const { rarityClass } = await import("../worker/src/rarity.js");
const { textClass } = await import("../worker/src/text-class.js");
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;

const AI_KEYS = ["openai_news", "anthropic_news", "google_suncatcher_launches", "google_suncatcher_cloud_press", "amazon_humanoid_aws", "microsoft_dynamics"];
const AI_TICKERS = ["PLTR", "AI", "BBAI", "CXDO", "FIVN", "MCHX", "NICE", "RZLV", "SOUN", "TWLO"];
const iso = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const NOTICE = "[RCAT/PUSA/UMAC/DPRO/ONDS/AXON/PDYN] Federal contract notice (open for offers): Small drones for training — Test Agency";
const BODY = "A made-up text about the thing in the title. ".repeat(12);

test("the catalog: contract notices are an official record and a program for the names in the tag; the AI labs' and clouds' channels are their own", () => {
  const n = AUX.sources.contract_notices, cp = COVERED.counterparty.contract_notices;
  assert.deepEqual([n.status, n.record, n.coverage_subject, n.coverage_program, cp.role, cp.coverage_program], ["program", true, true, true, "program", true]);
  assert.equal(COVERED.channels.contract_notices, undefined, "a file kept by its words, not a company's channel");
  const notice = { source_key: "contract_notices", url: "https://notices.example.com/1" };
  assert.deepEqual([textClass(notice), rarityClass(notice)], ["record", "register"]);
  for (const key of AI_KEYS) {
    const a = AUX.sources[key];
    assert.deepEqual([a.coverage_subject, a.record, COVERED.counterparty[key].role, COVERED.counterparty[key].affects], [undefined, undefined, "rival", AI_TICKERS], key);
    const post = { source_key: key, url: `https://${COVERED.channels[key]}/post` };
    assert.deepEqual([textClass(post), rarityClass(post)], ["issuer", "issuer"], `${key}: the company's own words`);
  }
  assert.deepEqual(AI_KEYS.map((k) => AUX.sources[k].entity), ["openai", "anthropic", "google_suncatcher", "google_suncatcher", "amazon_humanoid", "microsoft"]);
});

test("the card names a contract notice for what it is, on every view", () => {
  for (const o of [{}, { role: "program" }, { status: "program" }]) assert.equal(sourceLabel("contract_notices", o), "Federal contract notices");
  assert.equal(glyphKind("contract_notices", "program"), "government");
  assert.deepEqual([sourceLabel("openai_news", { status: "private" }), glyphKind("openai_news", "private")], ["Company newsroom", null]);
});

test("from intake to the claim to the page: a notice on Coverage under its tag's names, a lab's post on Auxiliary, or on Coverage when it names a covered company", async () => {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const env = { DB: portalTables(zenithDb()), NEWS: news, ...WORKER_TOKENS, APP_TOKEN: APP, ROUTE_NAMED: "on" };
  insertNews(news, [
    { source_key: "contract_notices", title: NOTICE, first_seen: iso(3), body: BODY },
    { source_key: "openai_news", title: "Introducing new voice agents for contact centers", first_seen: iso(2), body: BODY },
    { source_key: "openai_news", title: "Twilio builds voice agents with OpenAI", first_seen: iso(1), body: BODY },
  ]);
  await ingest(env);
  await ingestAux(env);
  env.DB.db.exec("UPDATE items SET excerpt = 'A made-up text.', excerpt_status = 'ok'");
  const post = async (path, body) => (await request(worker, env, "POST", path, { role: "grader", body: { run_id: "run-c", ...body } })).body;

  const claim = await post("/v1/queue/claim", { limit: 10 });
  const by = Object.fromEntries(claim.items.map((i) => [i.source_key, i]));
  assert.equal(claim.items.length, 2, "the post that names no covered company is not Coverage's");
  assert.deepEqual([by.contract_notices.ticker, by.contract_notices.role, by.contract_notices.affects], ["RCAT", "program", "RCAT,PUSA,UMAC,DPRO,ONDS,AXON,PDYN"], "the tag's names, not all of the source's");
  assert.deepEqual([by.openai_news.ticker, by.openai_news.role, by.openai_news.title], ["TWLO", "rival", "Twilio builds voice agents with OpenAI"]);
  const grade = { score: 75, band: "digest", event_type: "product", why: "Synthetic", read_source: true, confidence: 0.7, flags: ["reason:material"] };
  const done = await post("/v1/grades", { claim_id: claim.claim_id, grades: [
    { ...grade, item_id: by.contract_notices.item_id, event_type: "pre_award" },
    { ...grade, item_id: `${by.contract_notices.item_id}#AXON`, score: 70, event_type: "pre_award" },
    { ...grade, item_id: by.openai_news.item_id }] });
  assert.deepEqual([done.accepted, done.rejected], [3, []]);

  const aux = await post("/v1/aux/claim", { limit: 10 });
  assert.deepEqual(aux.items.map((i) => [i.source_key, i.entity_key, i.status, i.role, i.record, i.affects]), [["openai_news", "openai", "private", "rival", false, AI_TICKERS]]);
  assert.equal((await post("/v1/aux/grades", { claim_id: aux.claim_id, grades: [{ ...grade, item_id: aux.items[0].item_id, entity: aux.items[0].entity_name, dup_of: null, covered_ticker: null, reads_through: [{ ticker: "FIVN", direction: "-" }] }] })).accepted, 1);

  const cookie = await sessionCookie(env);
  for (const LOOK of ["", "on"]) { // the older look, then the newer one: the same names, labels and titles
    const src = LOOK ? /class="src">(.*?), <span/ : /class="src">(.*?) · /;
    const cards = async (path) => [...(await pfetch(worker, { ...env, LOOK }, path, { cookie })).text.matchAll(/<article[\s\S]*?<\/article>/g)].map(([html]) => ({
      name: /class="name"><b>(.*?)<\/b>/.exec(html)[1], source: src.exec(html)[1], title: /<h3 class="hl">([\s\S]*?)<\/h3>/.exec(html)[1].replace(/<[^>]+>/g, "") }));
    const coverage = await cards("/p/coverage");
    assert.equal(coverage.length, 2);
    assert.deepEqual(coverage.find((c) => c.title === NOTICE), { name: "Red Cat", source: "Federal contract notices", title: NOTICE });
    assert.equal(coverage.find((c) => c.title !== NOTICE).source, "Rival news");
    assert.deepEqual(await cards("/p/aux"), [{ name: "OpenAI", source: "Company newsroom", title: "Introducing new voice agents for contact centers" }]);
  }
});

test("both looks draw the new sources with the same label and picture", () => {
  const drawn = (look, row, kind) => {
    const html = String(cardFor(look)({ id: 1, url: "https://example.com/1", title: "A made-up title", score: 75, band: "digest", nm_first_seen: iso(3), ...row }, { kind }));
    return { source: /class="src">(.*?)(?: · |, <span)/.exec(html)[1], picture: /<span class="pic[\s\S]*?<\/span>/.exec(html)[0] };
  };
  const GOVERNMENT = "M3 9.5 12 4l9 5.5"; // the roof of the public building
  for (const [source_key, label] of [["contract_notices", "Federal contract notices"], ["govinfo_passed_bills", "Bills passed by Congress"], ["fcc_releases", "Program news"], ["openai_news", "Company newsroom"]]) {
    const program = source_key !== "openai_news", aux = { source_key, entity_name: "Test Office", entity_key: "test_office", status: program ? "program" : "private" };
    const older = drawn(false, aux, "aux");
    assert.equal(older.source, label);
    assert.equal(older.picture.includes(GOVERNMENT), program, source_key);
    assert.deepEqual(drawn(true, aux, "aux"), older, source_key);
    // On Coverage the picture is the company's own.
    const own = { source_key, ticker: "TST", role: program ? "program" : "rival" }, first = drawn(false, own, "coverage");
    assert.deepEqual([first.source, first.picture.includes("data-logo=\"TST\"")], [program ? label : "Rival news", true], source_key);
    assert.deepEqual(drawn(true, own, "coverage"), first, source_key);
  }
});
