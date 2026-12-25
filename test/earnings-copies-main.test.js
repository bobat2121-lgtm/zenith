// Two copies with earnings summaries on, and the main Zenith beside them: no sheet of the main one in a copy's build, nothing of an
// analyst in the shared feed, no start without an address of one's own, no cache that keeps a page, nothing kept in memory, and no
// key, sign-in or database of the main one that opens a copy, or the other way round. All made up, offline.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dropTemp, loadBuilt, tempDir } from "./helpers/copies.js";
import { newsDb, zenithDb } from "./helpers/worker-env.js";
import { freshWorker, makePair, runCopy, tableNames } from "./helpers/isolation.js";
import { addVerifyText, earningsCliHarness, seedVerifyEvent, verifySummaryFor } from "./helpers/earnings-cli.js";
import { insertRow, rows } from "./helpers/earnings-fixtures.js";
import { REPO } from "../scripts/copy/common.mjs";
import { COPIES, DOORS, EARNINGS_ON, ETOK, PAGES, builds, card, changedTables, claim, otherOf, seed, signIn, snapshot, submit, tokensOf, w, wordsOf, work, workingPair } from "./helpers/earnings-copies.js";

let built;
before(async () => { built = await builds(); });
after(dropTemp);
const both = async (fn) => { for (const copy of COPIES) await fn(copy, otherOf(copy)); };

// A build that took the main sheet by its file name would show only for a company that both cover.
test("a company that the main Zenith covers too: the copy's build holds the analyst's own sheet and no line of the main one's", () => {
  const dir = join(tempDir(), "program"), MARK = "mainzenithview";
  for (const p of ["worker", "scripts", "rubric-template", "rubric", "feed", "test/helpers", "test/fixtures", "test/stubs", "package.json"]) cpSync(join(REPO, p), join(dir, p), { recursive: true });
  // A main sheet for TST, and the mark in every main sheet and in each rulebook and list that the main Zenith keeps as text.
  const heading = /(## What the stock trades on\r?\n)/, companies = join(dir, "rubric/companies");
  const marked = readdirSync(companies).filter((n) => heading.test(readFileSync(join(companies, n), "utf8")));
  assert.ok(marked.length > 0);
  for (const n of marked) writeFileSync(join(companies, n), readFileSync(join(companies, n), "utf8").replace(heading, `$1\n- ${MARK}sheet\n`));
  const sheet = readFileSync(join(REPO, "test/fixtures/copies/a00/rubric/companies/TST.md"), "utf8").replace(heading, `$1\n- ${MARK}sheet\n`);
  assert.ok(sheet.includes(MARK));
  writeFileSync(join(dir, "rubric/companies/TST.md"), sheet);
  for (const f of ["core.md", "auxiliary.md", "peers.md"]) appendFileSync(join(dir, "rubric", f), `\n${MARK}${f[0]}\n`);
  assert.equal(spawnSync("git", ["init", "-q", dir]).status, 0);
  writeFileSync(join(dir, "look.mjs"), `import { appendFileSync, readFileSync } from "node:fs"; import { join } from "node:path";
import { builtCopy, dropTemp } from "./test/helpers/copies.js"; import { listFiles } from "./scripts/copy/common.mjs";
const out = {};
for (const copy of ["a00", "a99"]) { const b = await builtCopy(copy, { edit: (d) => { const f = join(d, "rubric/companies/TST.md"), s = readFileSync(f, "utf8"); appendFileSync(f, "\\n- own" + copy + "sheet\\n"); } });
  const files = listFiles(b.dir); out[copy] = { files: Object.keys(files).length, main: Object.keys(files).filter((f) => readFileSync(files[f], "latin1").includes("${MARK}")), own: Object.keys(files).filter((f) => readFileSync(files[f], "latin1").includes("own" + copy + "sheet")) }; }
console.log("LOOK" + JSON.stringify(out)); dropTemp();`);
  const r = spawnSync(process.execPath, ["look.mjs"], { cwd: dir, encoding: "utf8", timeout: 180_000 }); // two whole builds: half a minute alone, longer on a busy PC
  const said = /^LOOK(.*)$/m.exec(r.stdout);
  assert.ok(said, `the build did not finish: ${r.stderr.slice(-600)}`);
  for (const [copy, x] of Object.entries(JSON.parse(said[1]))) {
    assert.deepEqual(x.main, [], `${copy}: files with the main Zenith's words`);
    assert.ok(x.files > 100 && x.own.includes("worker/src/rubric.generated.js"), `${copy}: its own sheet is in the build`);
  }
});

test("the shared feed holds nothing of an analyst's summaries: no pasted link, sheet, card, note or text", async () => {
  const p = await workingPair(built), feed = () => [["feed", p.feed.DB], ["pool", p.feed.POOL]].flatMap(([k, db]) => tableNames(db).map((t) => [`${k}.${t}`, JSON.stringify(db.rows(`SELECT * FROM "${t}"`))]));
  const was = Object.fromEntries(feed());
  for (const copy of COPIES) for (let i = 0; i < 2; i++) await p[copy].tick();
  assert.ok(p.a00.dbs.DB.rows("SELECT COUNT(*) AS n FROM earnings_actions WHERE action = 'paste_result'")[0].n >= 1, "the pasted link was worked on");
  const tables = feed();
  assert.ok(tables.length >= 5, tables.map(([t]) => t).join(", "));
  for (const [t, text] of tables) assert.deepEqual([wordsOf("a00", text), wordsOf("a99", text)], [[], []], t);
  assert.deepEqual(tables.filter(([t, text]) => was[t] !== text && /proposal|subscription|items|copies/.test(t)).map(([t]) => t), [], "and the ticks added no row there");
  for (const a of p.feedAnswers) assert.deepEqual([wordsOf("a00", a.text), wordsOf("a99", a.text)], [[], []]);
});

test("a copy with no start address, or half of one, starts nobody's routine", async () => {
  const url = "https://api.anthropic.com/v1/claude_code/routines/trig_madeup01/fire", half = [{}, { EARNINGS_FIRE_URL: url }, { EARNINGS_FIRE_TOKEN: "made-up-start-token-1" }];
  for (const extra of half) {
    const p = await makePair(built, { env: Object.fromEntries(COPIES.map((c) => [c, { ...EARNINGS_ON[c], ...extra }])) });
    await both(async (copy) => {
      seed(p[copy]);
      const { sent } = await p[copy].tick();
      assert.deepEqual(sent.filter((s) => /anthropic/.test(s.url)), [], `${copy} ${Object.keys(extra)}`);
      const kept = p[copy].dbs.DB.rows("SELECT outcome, COUNT(*) AS n FROM earnings_fires GROUP BY outcome").map((r) => r.outcome);
      assert.deepEqual(kept, ["no_secret"], "and the copy's own record says why");
    });
  }
  const p = await makePair(built, { env: Object.fromEntries(COPIES.map((c) => [c, { ...EARNINGS_ON[c], EARNINGS_FIRE_URL: url, EARNINGS_FIRE_TOKEN: "made-up-start-token-1" }])) });
  seed(p.a00);
  assert.ok((await p.a00.tick()).sent.some((s) => s.url === url), "control: with both set it does start");
});

// A summary page or answer that a cache between the Worker and the reader may keep would go to the next person.
test("no earnings page or answer may be kept by any cache", async () => {
  const p = await workingPair(built);
  await both(async (copy) => {
    const c = p[copy], seen = [];
    for (const path of [...PAGES(1), "/p/earnings?e=999"]) for (const cookie of [c.cookie, null]) seen.push([path, await c.fetch(path, { cookie })]);
    for (const [what, path, opts] of DOORS(1)) for (const token of [c.env.ADMIN_TOKEN, c.env.APP_TOKEN, ETOK(copy), null]) seen.push([`${what} ${path}`, await c.fetch(path, { ...opts, token })]);
    assert.ok(seen.length >= 50 && seen.filter(([, r]) => r.status === 200).length >= 12);
    for (const [path, r] of seen) assert.match(r.headers.get("cache-control") ?? "", /\bno-store\b/, `${copy} ${path} ${r.status}`);
  });
});

// Something of a card kept in the program's memory would outlive the databases when those are changed under a running Worker.
test("one loaded program takes a card for one copy, then serves the other: nothing of the card is remembered", async () => {
  const p = await makePair(built, { env: EARNINGS_ON }), { imp } = await loadBuilt(built.a00.dir), index = (await imp("index.js")).default;
  const c = {};
  for (const copy of COPIES) { c[copy] = await runCopy({ ...built.a00, copy }, p[copy].env, { loaded: { imp, worker: index }, worker: index }); c[copy].ids = seed(c[copy]); c[copy].cookie = await signIn(c[copy]); }
  const got = await claim(c.a00, ETOK("a00"), { event_id: 1 });
  assert.equal((await submit(c.a00, ETOK("a00"), got.json.claim_id, card("a00", 1))).status, 200);
  assert.equal((await c.a00.fetch("/p/earnings?e=1", { cookie: c.a00.cookie })).text.includes(w("a00", "card")), true);
  const answers = [await claim(c.a99, ETOK("a99"), { event_id: 1 })];
  assert.equal(answers[0].status, 200);
  answers.push(await submit(c.a99, ETOK("a99"), answers[0].json.claim_id, card("a99", 1)));
  for (const path of PAGES(1)) answers.push(await c.a99.fetch(path, { cookie: c.a99.cookie }));
  for (const path of ["/v1/earnings", "/v1/earnings?view=event&e=1", "/v1/earnings?view=tile"]) answers.push(await c.a99.fetch(path, { token: c.a99.env.APP_TOKEN }));
  // The sheets and rules are in the one program both use here, so only what came from the databases counts.
  for (const r of answers) assert.deepEqual(wordsOf("a00", r.text).filter((x) => !/sheet|rule/.test(x)), []);
  assert.deepEqual(wordsOf("a00", JSON.stringify(snapshot(p.a99.dbs))), []);
});

// The tool of this repo leaves summary.json (a `todo` of earnings-copies-routine.test.js); anything more would be worse.
test("one folder used by two analysts: nothing but summary.json is left of the first after the second's claim", async () => {
  const cli = await earningsCliHarness();
  try {
    const p = await makePair(built, { env: EARNINGS_ON });
    for (const x of COPIES) seed(p[x]);
    const co = cli.checkout(), run = (args, c, token) => cli.runCli(args, { checkout: co, worker: { fetch: c.worker.fetch, env: c.env }, env: { ZENITH_EARNINGS_TOKEN: token } });
    const first = await run(["claim", "1"], p.a00, ETOK("a00"));
    assert.equal(first.code, 0);
    const had = Object.entries(first.files).filter(([, text]) => wordsOf("a00", text).length).map(([f]) => f);
    assert.ok(had.some((f) => f.endsWith("sheet.md")), had.join(", "));
    writeFileSync(join(co.root, ".zenith/earnings/summary.json"), JSON.stringify(card("a00", 1)));
    assert.equal((await run(["submit"], p.a00, ETOK("a00"))).code, 0);
    writeFileSync(join(co.root, ".zenith/earnings/first-take.md"), w("a00", "first")); // as a full summary's claim leaves it
    const next = await run(["claim", "1"], p.a99, ETOK("a99"));
    assert.equal(next.code, 0);
    const left = Object.entries(next.files).filter(([, text]) => wordsOf("a00", text).length).map(([f]) => f.split("/").at(-1));
    assert.deepEqual(left.filter((f) => f !== "summary.json"), []);
  } finally { await cli.close(); }
});

test("a covered company's card, first take or finished, is refused with 4 bullets, stores nothing, and is taken with its 7", async () => {
  const p = await makePair(built, { env: EARNINGS_ON });
  await both(async (copy) => {
    const { event } = seedVerifyEvent(p[copy].env.DB, {}), count = () => p[copy].dbs.DB.rows("SELECT COUNT(*) AS n FROM earnings_summaries")[0].n;
    for (const [n, stage] of ["first_take", "full"].entries()) {
      if (stage === "full") addVerifyText(p[copy].env.DB, event, "transcript");
      const got = await claim(p[copy], ETOK(copy), { event_id: event, stage }), whole = verifySummaryFor(`coverage-${stage.replace("_", "-")}.json`, event);
      assert.equal(got.status, 200, got.text.slice(0, 300));
      whole.bullets = whole.bullets.slice(0, 7);
      const cut = await submit(p[copy], ETOK(copy), got.json.claim_id, { ...whole, bullets: whole.bullets.slice(0, 4) });
      assert.deepEqual([cut.status, count()], [422, n], stage);
      const taken = await submit(p[copy], ETOK(copy), got.json.claim_id, whole);
      assert.deepEqual([taken.status, count()], [200, n + 1], `${stage}: ${taken.text.slice(0, 400)}`);
    }
  });
});

test("an auxiliary claim never carries the sheet of another company", async () => {
  const p = await makePair(built, { env: EARNINGS_ON });
  await both(async (copy) => {
    const ids = seedVerifyEvent(p[copy].env.DB, { pipeline: "aux", subject: "example_kites", ticker: null, transcriptSource: null });
    const r = await claim(p[copy], ETOK(copy), { event_id: ids.event });
    assert.equal(r.status, 200);
    assert.equal(r.json.format, "aux");
    assert.equal(r.json.sheet, null);
    assert.ok(!r.text.includes(w(otherOf(copy), "sheet"))); // the analyst's own focus has a field of its own
  });
});

test("the main Zenith and a copy: neither opens the other's summaries, by key, sign-in or databases", async () => {
  const p = await workingPair(built), MAIN = "mainzenith", etok = "made-up-main-earnings_token".padEnd(43, "m");
  const main = await import("../worker/src/index.js"), { makeGuard } = await import("../worker/src/copy-guard.js"), imp = (n) => import(`../worker/src/${n}`);
  const env = { ...p.a00.env, COPY_ID: undefined, DB: zenithDb(), NEWS: newsDb(), FEED: undefined, EARNINGS: "summarize",
    ...Object.fromEntries(Object.keys(tokensOf("a00")).map((k) => [k, `made-up-main-${k.toLowerCase()}`.padEnd(43, "m")])) };
  const worker = () => makeGuard("").guardWorker(main.default), as = (e) => runCopy({ copy: "a00", dir: null }, e, { loaded: { imp, worker: null }, worker: worker() });
  const m = await as(env), { event } = seedVerifyEvent(env.DB, { releaseAt: new Date(Date.now() - 7_200_000).toISOString(), now: new Date().toISOString(), kinds: ["release"] });
  insertRow(env.DB, "earnings_texts", rows.text({ event_id: event, pipeline: "coverage", item_id: 77, source: "ir", url: "https://example.com/main", title: "Main", fetched_at: new Date().toISOString(), body: `Testco results. ${MAIN}text` }));
  const own = await m.fetch("/v1/earnings/claim", { token: etok, body: { event_id: event } });
  assert.equal(own.status, 200, own.text.slice(0, 200));
  assert.ok(own.text.includes(`${MAIN}text`), "control: the main one's own claim works and holds its word");
  m.cookie = await signIn(m);
  // Keys and sign-ins, both ways.
  await both(async (copy) => {
    const c = p[copy];
    for (const [who, there, keys, cookie] of [["a copy's keys at the main one", m, { ...tokensOf(copy), E: ETOK(copy) }, c.cookie], ["the main one's keys at a copy", c, { ...Object.fromEntries(Object.keys(tokensOf(copy)).map((k) => [k, env[k]])), E: etok }, m.cookie]]) {
      for (const [what, path, opts] of DOORS(event)) for (const token of Object.values(keys)) assert.equal((await there.fetch(path, { ...opts, token })).status, 401, `${who}: ${what}`);
      if (cookie) for (const path of PAGES(event)) assert.notEqual((await there.fetch(path, { cookie })).status, 200, `${who}: ${path}`);
    }
  });
  // The main program on a copy's databases, and a copy's program on the main one's.
  const onCopy = await as({ ...env, DB: p.a00.env.DB, NEWS: p.a00.env.NEWS }), loaded = await loadBuilt(built.a00.dir);
  const wired = async (dbs) => runCopy(built.a00, { ...p.a00.env, ...dbs }, { loaded, worker: await freshWorker(loaded.imp) });
  const theirs = { DB: env.DB, NEWS: env.NEWS };
  // One database at a time as well: with both wrong, the refusal of one hides a hole in the other.
  for (const [who, c, watched] of [["the main one on a00's databases", onCopy, p.a00.dbs], ["a00 on both of the main one's databases", await wired(theirs), theirs],
    ["a00 on the main one's own database only", await wired({ DB: env.DB }), theirs], ["a00 on the main one's news database only", await wired({ NEWS: env.NEWS }), theirs]]) {
    const was = snapshot(watched);
    for (const [what, path, opts] of DOORS(event)) for (const t of ["ADMIN_TOKEN", "APP_TOKEN", "EARNINGS_TOKEN"]) {
      const r = await c.fetch(path, { ...opts, token: c.env[t] });
      assert.equal(r.status, 503, `${who}: ${what}`);
    }
    assert.deepEqual((await c.tick()).sent, [], who);
    assert.deepEqual(changedTables(was, snapshot(watched)), [], who);
  }
});
