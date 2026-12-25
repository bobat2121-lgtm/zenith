// The three newest steps of a grading run on one Worker and one database: the second grading and the past grades (again-grades.js,
// past-grades.js), the line under a headline (card-lines.js) and the last check of a run (act-raise.js), all switched on. What each
// one leaves on a card, the others must read right. Made-up stories, acts and companies only.
import test, { after, before, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { A, C, HOUR, T, T2, ago, answer, aux as auxCard, auxStory, check, claim as lastClaim, cov as card, newEnv as lastEnv, no, one, otherGrade, q, run, story, worker, yes } from "./helpers/last-check.js";
import { COVERED, PG, auxPast, past, send } from "./helpers/past-grades.js";
import { runGrader, serveWorker } from "./helpers/aux-e2e.js";
import { REPO, RUN_ID, cliHarness } from "./helpers/grader-cli.js";
import { TOKENS } from "./helpers/worker-env.js";

mock.method(console, "warn", () => {});
const { runChecks } = await import("../worker/src/ledger-checks.js"), { MUTED_SQL } = await import("../worker/src/tuning.js"), { TILE_SQL } = await import("../worker/src/owner-tiles.js");
const newEnv = (o = {}) => { PG.resetPastGrades(); return lastEnv({ PAST_GRADES: "on", CARD_LINES: "on", CARD_WATCH: "on", ...o }); };
const SHOWN = { coverage: card, aux: auxCard }, MAKE = { coverage: story, aux: auxStory }, KEY = { coverage: C, aux: A };
const row = (env, p, id, ticker = T) => one(env, `SELECT * FROM again_grades WHERE pipeline = ? AND item_id = ?${p === "aux" ? "" : " AND ticker = ?"}`, p, id, ...(p === "aux" ? [] : [ticker]));
// A second grading that is due for the grade the card shows for this ticker, as a submit with past grades in play writes it.
function due(env, p, id, ticker = T) {
  const g = p === "aux" ? auxCard(env, id) : one(env, "SELECT * FROM grades WHERE item_id = ? AND ticker = ? ORDER BY id DESC", id, ticker);
  run(env, `INSERT INTO again_grades (pipeline, item_id, ticker, first_grade_id, stands_grade_id, first_run_id, first_score, state, made_at, tries) VALUES (?, ?, ?, ?, ?, ?, ?, 'due', ?, 0)`, p, id, p === "aux" ? null : ticker, g.id, g.id, g.run_id, g.score, ago(0));
}
const again = (env, run_id = "run-again") => send(env, "POST", "/v1/again/claim", { run_id, model: "syn" });
const TEXT = { why: "A made-up reason.", read_source: true, confidence: 0.8, event_type: "policy" };
const bandOf = (s) => (s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
const give = (item_id, score, o = {}) => ({ item_id, score, band: bandOf(score), flags: ["reason:material"], ...TEXT, ...o });
const second = (env, c, grades) => send(env, "POST", "/v1/again/grades", { claim_id: c.body.claim_id, run_id: c.body.run_id, rubric_version: c.body.rubric_version, aux_rubric_version: c.body.aux_rubric_version, model: "syn", grades });
const giveOn = (p, id, score) => (p === "aux" ? give(id, score, { entity: "Synthco", reads_through: [] }) : give(id, score));

// --- The order of a run -------------------------------------------------------------------------
test("GRADER.md: the steps stand in the order a run takes them, the overview names them in that order, and the report names what they did", () => {
  const md = readFileSync(join(REPO, "grader", "GRADER.md"), "utf8").replace(/\r\n/g, "\n"), body = md.split("## Procedure")[1].split("\n## ")[0];
  assert.deepEqual([...body.matchAll(/^(\d+b?)\. \*\*([^*]+?)\.?\*\*/gm)].map((m) => `${m[1]} ${m[2]}`),
    ["0 Grade again", "1 Claim first", "2 Load the rubric", "3 Learn from the analyst", "4 Grade in batches", "5 Auxiliary pass", "6 Headline pass", "6b Lines pass", "7 Replay pass", "7b Last check", "8 Report"]);
  const overview = body.split("\n0. ")[0].replace(/\s+/g, " "), at = ["Step 0 comes before", "Steps 1-4", "(step 5)", "(step 6)", "(step 6b)", "(step 7,", "step 7b", "(step 8)"].map((s) => overview.indexOf(s));
  assert.ok(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])), overview);
  const report = body.split("\n8. ")[1].replace(/\s+/g, " ");
  for (const s of ["how many headlines", "how many lines the lines pass had accepted and refused", '"replay: N graded (<kind> <version>)"', '"again: N graded"', 'report "nothing to grade"']) assert.ok(report.includes(s), s);
});

// --- Which command answers when -----------------------------------------------------------------
let cli, dir;
before(async () => { cli = await cliHarness(); dir = mkdtempSync(join(tmpdir(), "zenith-three-")); });
after(async () => { await cli?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });
const ok = (json) => ({ status: 200, json });
const DONE = "The last check has been read: finish with the report\n";
const COMMANDS = ["again-claim", "again-submit", "claim", "submit", "aux-claim", "aux-submit", "headlines-claim", "headlines-submit", "lines-claim", "lines-submit", "replay-claim", "replay-submit"];
const ROUTES = Object.fromEntries(["again/claim", "again/grades", "queue/claim", "grades", "aux/claim", "aux/grades", "headlines/claim", "headlines", "lines/claim", "lines", "replay/claim", "replay/grades", "last/claim"].map((p) => [`POST /v1/${p}`,
  ok(p === "last/claim" ? { claim_id: "last-1", run_id: RUN_ID, text: "WHAT TO DO", items: [{ key: "C1" }] } : { mode: "write", items: [], coverage: [], aux: [], remaining: 0, accepted: 0, rejected: [], already: [], results: [] })]));
const FILES = { "f.json": [], ...Object.fromEntries(["claim", "aux-claim", "headlines-claim", "lines-claim", "replay-claim", "again-claim"].map((f) => [`.zenith/${f}.json`, { claim_id: "syn-1", run_id: RUN_ID, items: [] }])) };
const asks = async (co, cmd) => cli.runCli([cmd, ...(cmd.endsWith("submit") ? ["f.json"] : [])], { checkout: co, routes: ROUTES, files: FILES });

test("before the last check every command asks zenith-core at its own moment; once it was read only headlines and lines may still be sent", async () => {
  const co = cli.checkout(), requests = async (cmd) => (await asks(co, cmd)).requests.length;
  // Lines wait for both live claims; the second grading comes before them and never after.
  assert.equal(await requests("lines-claim"), 0);
  assert.equal(await requests("again-claim"), 1);
  assert.equal(await requests("claim"), 1);
  assert.equal(await requests("lines-claim"), 0, "the auxiliary claim is still to come");
  for (const c of ["again-claim", "again-submit"]) { const r = await asks(co, c); assert.deepEqual([r.code, r.requests.length], [0, 0], c); assert.match(r.stdout, /^NOTHING TO GRADE AGAIN \(this run has already claimed/); }
  assert.equal(await requests("aux-claim"), 1);
  for (const c of ["headlines-claim", "lines-claim"]) assert.equal(await requests(c), 1, c);
  // An empty last check stops nothing.
  const none = await cli.runCli(["last-check"], { checkout: co, routes: { "POST /v1/last/claim": ok({ claim_id: null, items: [] }) } });
  assert.match(none.stdout, /^NOTHING TO CHECK/);
  for (const c of ["claim", "aux-claim", "headlines-claim", "lines-claim"]) assert.equal(await requests(c), 1, c);
  assert.equal((await asks(co, "last-check")).stdout, "WHAT TO DO\n");
  for (const c of COMMANDS) {
    const r = await asks(co, c), may = c === "headlines-submit" || c === "lines-submit";
    assert.deepEqual([r.requests.length, r.stdout === DONE], may ? [1, false] : [0, true], c);
    if (!may) assert.deepEqual([r.code, r.stderr], [0, ""], c);
  }
});

const LESSON = "- [TST] item_id=7 analyst=70/100 gap=+13 grade now=57 (borderline) :: Example Robotics opens a plant";
test("a session longer than a run id: that past grades were read is kept under the next id, for the old batch and the new ones; a new run starts clean", async () => {
  const claimed = (id, item_id, past_grades) => (rec) => ok({ claim_id: `syn-${id}`, run_id: JSON.parse(rec.body).run_id, rubric_version: "r-1", remaining: 0, past_grades,
    items: [{ item_id, ticker: "TST", source_key: "tst_news", first_seen: "2026-01-05T01:00:00Z", published: "2026-01-04T23:00:00Z", title: "Made-up story", url: "https://example.com/1", ...(past_grades.shown ? { past_grades: { lines: [LESSON] } } : {}) }] });
  const READ = { status: "ok", stories: 1, shown: 1 }, NONE = { status: "ok", stories: 0, shown: 0 }, OLD = "syn-run-old", state = (co) => JSON.parse(readFileSync(join(co.root, ".zenith", "run-state.json"), "utf8"));
  const late = (co) => writeFileSync(join(co.root, ".zenith", "run.json"), JSON.stringify({ id: JSON.parse(readFileSync(join(co.root, ".zenith", "run.json"), "utf8")).id, started_at: ago(3 * HOUR) }));
  const first = async () => {
    const co = cli.checkout();
    const r = await cli.runCli(["claim", "20"], { checkout: co, env: { ZENITH_RUN_ID: OLD }, routes: { "POST /v1/queue/claim": claimed("a", 12, READ) } });
    assert.match(r.stdout, /PAST GRADES: 1 lines/);
    late(co);
    return co;
  };
  const accepted = ok({ accepted: 1, already: [], rejected: [], warnings: [], results: [] });
  const submit = async (co, item_id) => cli.runCli(["submit", "g.json"], { checkout: co, files: { "g.json": [{ item_id, score: 45, before_lessons: 72, lessons_used: [] }] }, routes: { "POST /v1/grades": accepted } });
  const co = await first();
  // The next claim is made under a new id and brings no past grades; the grader has read some all the same.
  const next = await cli.runCli(["claim", "20"], { checkout: co, routes: { "POST /v1/queue/claim": claimed("b", 13, NONE) } });
  assert.equal(JSON.parse(next.requests[0].body).run_id, RUN_ID);
  assert.match(next.stdout, /PAST GRADES: none fit these items\. .* This run has read past grades: send before_lessons/);
  assert.deepEqual([state(co).run_id, state(co).past_grades_read, state(co).earlier_runs, state(co).coverage_claimed], [RUN_ID, true, [OLD], 1]);
  assert.equal(JSON.parse((await submit(co, 13)).requests[0].body).past_grades, 1);
  const refused = await cli.runCli(["again-claim"], { checkout: co, routes: ROUTES });
  assert.deepEqual([refused.requests.length, refused.stdout.startsWith("NOTHING TO GRADE AGAIN")], [0, true]);
  // A batch claimed under the old id, without a past grade of its own, and sent after the change.
  const b = await first();
  writeFileSync(join(b.root, ".zenith", "run.json"), JSON.stringify({ id: OLD, started_at: ago(HOUR) }));
  await cli.runCli(["claim", "20"], { checkout: b, routes: { "POST /v1/queue/claim": claimed("c", 14, NONE) } });
  late(b);
  await cli.runCli(["headlines-claim"], { checkout: b, routes: ROUTES });
  assert.deepEqual([state(b).run_id, state(b).earlier_runs], [RUN_ID, [OLD]]);
  assert.equal(JSON.parse((await submit(b, 14)).requests[0].body).past_grades, 1);
  // A new run in the same folder begins with again-claim: nothing is taken over.
  const c = await first(), fresh = await cli.runCli(["again-claim"], { checkout: c, routes: ROUTES });
  assert.equal(fresh.requests.length, 1);
  const own = await cli.runCli(["claim", "20"], { checkout: c, routes: { "POST /v1/queue/claim": claimed("d", 15, NONE) } });
  assert.doesNotMatch(own.stdout, /has read past grades/);
  assert.equal(state(c).past_grades_read, undefined);
});

// --- A raise and a second grading of one card ---------------------------------------------------
test("a raised card and its second grading, on both pages: the higher score stays, whichever comes first and whatever is still out", async () => {
  for (const p of ["coverage", "aux"]) {
    const start = () => { const env = newEnv(), id = MAKE[p](env, { score: 50 }); due(env, p, id); return [env, id, KEY[p](id)]; };
    const shown = (env, id) => { const g = SHOWN[p](env, id); return [g.score, g.run_id]; };
    // Raised, then graded again: a lower score, an equal one and a higher one.
    for (const [score, want, winner] of [[60, [74, "run-1:last"], "first"], [74, [74, "run-1:last"], "first"], [78, [78, "run-again"], "second"]]) {
      const [env, id, key] = start(), first = SHOWN[p](env, id);
      assert.equal((await answer(env, await lastClaim(env), [yes(key)])).body.taken, 1);
      assert.deepEqual([shown(env, id), row(env, p, id).state, row(env, p, id).stands_grade_id], [[74, "run-1:last"], "due", SHOWN[p](env, id).id]);
      const c = await again(env);
      assert.deepEqual(c.body[p].map((i) => i.item_id), [id], p);
      assert.doesNotMatch(c.text, /"score"|First graded|raised_from|:last/, "never the score it stands at");
      const r = await second(env, c, [giveOn(p, id, score)]);
      assert.deepEqual([r.body.accepted, r.body.higher], [1, winner === "second" ? 1 : 0], r.text);
      assert.deepEqual([shown(env, id), row(env, p, id).state, row(env, p, id).winner, row(env, p, id).first_grade_id, row(env, p, id).first_score], [want, "done", winner, first.id, 50], `${p} ${score}`);
    }
    // The second grading is out when the raise lands.
    for (const [score, want] of [[60, 74], [80, 80]]) {
      const [env, id, key] = start(), l = await lastClaim(env), c = await again(env);
      await answer(env, l, [yes(key)]);
      await second(env, c, [giveOn(p, id, score)]);
      assert.deepEqual([shown(env, id)[0], row(env, p, id).state], [want, "done"], `${p} ${score}`);
    }
    // Graded again while the question is out: that raise is not written, and the next run may ask about the card at its new score.
    const [env, id, key] = start(), l = await lastClaim(env);
    await second(env, await again(env), [giveOn(p, id, 62)]);
    await answer(env, l, [yes(key)]);
    assert.deepEqual([shown(env, id), check(env, key).state], [[62, "run-again"], "asked"]);
    const next = await lastClaim(env, "run-2");
    assert.deepEqual(next.body.items, [{ key }]);
    await answer(env, next, [yes(key)]);
    assert.deepEqual(shown(env, id), [74, "run-2:last"]);
    assert.deepEqual((await again(env, "run-3")).body.reason, "none due");
  }
});

test("a raise copies another company's grade, and a second grading that waits for that grade goes on with the copy", async () => {
  const env = newEnv({ ROUTE_NAMED: "on" }), id = story(env, { score: 12, named: `${T},${T2}` }), other = otherGrade(env, id, T2, 45);
  due(env, "coverage", id, T2);
  await answer(env, await lastClaim(env), [yes(C(id))]);
  const copy = one(env, "SELECT * FROM grades WHERE item_id = ? AND ticker = ? ORDER BY id DESC", id, T2);
  assert.deepEqual([copy.run_id, copy.score, row(env, "coverage", id, T2).stands_grade_id, row(env, "coverage", id, T2).first_grade_id], ["run-1:last", 45, copy.id, other]);
  const c = await again(env);
  assert.deepEqual(c.body.coverage[0].grades, [`${id}#${T2}`]);
  assert.equal((await second(env, c, [give(`${id}#${T2}`, 66)])).body.higher, 1);
  // The card stays at its raise, now as a copy under the run of the second grading, and keeps saying what it is.
  const now = card(env, id);
  assert.deepEqual([now.score, now.ticker, now.run_id, JSON.parse(now.flags).filter((f) => /^(raised|copied)_from/.test(f)).length], [74, T, "run-again", 2]);
  assert.equal(one(env, "SELECT score FROM grades WHERE item_id = ? AND ticker = ? AND run_id = 'run-again'", id, T2).score, 66);
  assert.deepEqual((await lastClaim(env, "run-2")).body.items, [], "and is not asked about again");
});

// --- What the analyst saw -----------------------------------------------------------------------
test("a grade the analyst gives on a raised card is learned against the raised score, not the first", async () => {
  const env = newEnv({ OWNER_GRADES: "on" }), id = story(env, { score: 12, title: "Made-up drone ban of Northland" });
  await answer(env, await lastClaim(env), [yes(C(id))]);
  const f = await send(env, "POST", "/v1/feedback", { item_id: id, owner_score: 40 }, "app");
  assert.equal(f.status, 200, f.text);
  assert.equal(one(env, "SELECT grade_id FROM feedback WHERE item_id = ?", id).grade_id, card(env, id).id);
  const next = story(env, { pending: true, title: "Another made-up drone story" });
  const c = await send(env, "POST", "/v1/queue/claim", { limit: 5, run_id: "run-2", past_grades: 1 }), lines = c.body.items.find((i) => i.item_id === next).past_grades.lines;
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`item_id=${id} analyst=40/100 gap=-34\\b.*grade now=74`));
});

// --- The line under the headline ----------------------------------------------------------------
test("the line stays under a card that is raised or graded again; a card that was too low for a line is due once it is raised", async () => {
  const env = newEnv(), H = "Northland senate passes a drone act.", id = story(env, { score: 50, headline: H, headline_tag: "Policy" }), low = story(env, { score: 12, headline: H, headline_tag: "Policy", excerpt: "The Westland senate passed the TST Bill on Monday, a law that bans imports of drones made abroad." });
  const put = (item_id) => run(env, "INSERT INTO card_lines (kind, item_id, ticker, headline, state, line, watch, source, claim_id, claimed_until, written_at) VALUES ('coverage', ?, ?, ?, 'line', 'A made-up line.', 'Starts in March 2027', 'text', 'c', ?, ?)", item_id, T, H, ago(0), ago(0));
  const claimLines = async () => (await send(env, "POST", "/v1/lines/claim", {})).body.items;
  const drawn = async (item_id) => (await send(env, "GET", "/v1/feed?limit=20&min_score=40", undefined, "app")).body.items.filter((i) => (i.item_id ?? i.id) === item_id).map((i) => [i.score, i.card_line, i.card_watch]);
  put(id); due(env, "coverage", id);
  assert.deepEqual(await claimLines(), [], "one has its line, the other is under 40");
  await answer(env, await lastClaim(env), [yes(C(id)), yes(C(low), { act: "TST Bill", place: "Westland", quote: "passed the TST Bill on Monday, a law that bans imports of drones" })]);
  assert.deepEqual(await drawn(id), [[74, "A made-up line.", "Starts in March 2027"]]);
  const got = await claimLines();
  assert.deepEqual(got.map((i) => [i.item_id, i.score]), [[low, 74]]);
  assert.match(got[0].why, /First graded 12/);
  assert.doesNotMatch(JSON.stringify(got), /raise|last check|question|rule/i, "the lines pass learns nothing of the last check");
  await second(env, await again(env), [give(id, 78)]);
  assert.deepEqual(await drawn(id), [[78, "A made-up line.", "Starts in March 2027"]]);
  assert.deepEqual(await claimLines(), []);
});

// --- One hour, then the next, on the real CLI ---------------------------------------------------
test("two whole runs with every switch on: each step in its place, one claim and one submit with all three, and the daily checks stay green", async () => {
  const env = newEnv(), server = await serveWorker({ fetch: async (req) => {
    const waits = [], r = await worker.fetch(req, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits); // the ledger's rows
    return r;
  } }, env);
  past(env, 80, 40); auxPast(env, 80, 40); auxPast(env, 80, 40); // so that no two stories of the runs share a number
  for (const p of ["coverage", "aux"]) run(env, `INSERT INTO meta (key, value) SELECT 'ledger_cutover:${p}', COALESCE(MAX(id), 0) FROM ${p === "aux" ? "aux_grades" : "grades"}`);
  const id = story(env, { pending: true, title: "Northland senate passes TST drone act" }), a = auxStory(env, { pending: true, title: "Synthco told of a made-up drone vote" });
  const inFolder = () => { const cwd = mkdtempSync(join(dir, "run-")); return { cwd, write: (name, data) => { writeFileSync(join(cwd, name), JSON.stringify(data)); return name; },
    do: async (...args) => { const r = await runGrader(args, { api: server.url, token: TOKENS.GRADER_TOKEN, cwd }); assert.equal(r.code, 0, `${args.join(" ")}: ${r.stdout}${r.stderr}`); return r.stdout; } }; };
  const G = { ...TEXT, before_lessons: 55, lessons_used: [], headline: "Northland senate passes a drone act", tag: "News", flags: ["reason:material"] };
  try {
    const one1 = inFolder();
    assert.match(await one1.do("again-claim"), /^NOTHING TO GRADE AGAIN \(none due\)/);
    assert.match(await one1.do("claim", "20"), /PAST GRADES: 1 lines for 1 of 1 items/);
    assert.match(await one1.do("submit", one1.write("g.json", [{ ...G, item_id: id, score: 50, band: "borderline" }])), /^accepted 1,/);
    assert.match(await one1.do("aux-claim"), /PAST GRADES: 2 lines for 1 of 1 items/);
    assert.match(await one1.do("aux-submit", one1.write("a.json", [{ ...G, item_id: a, entity: "Synthco", reads_through: [], score: 45, band: "borderline" }])), /^accepted 1,/);
    assert.deepEqual(["coverage", "aux"].map((p) => row(env, p, p === "aux" ? a : id).state), ["due", "due"]);
    const l = await one1.do("lines-claim");
    assert.match(l, /^lines claim [^:]+: 2 item\(s\) \(1 coverage, 1 auxiliary\)/);
    const L = { line: "The law bans imports of drones made abroad." };
    const sent = await one1.do("lines-submit", one1.write("l.json", [{ kind: "coverage", item_id: id, ticker: T, ...L }, { kind: "aux", item_id: a, ...L }]));
    assert.match(sent, /^accepted 2, refused 0/, sent);
    assert.match(await one1.do("replay-claim"), /^NOTHING TO REPLAY/);
    const asked = await one1.do("last-check");
    for (const k of [C(id), A(a)]) assert.ok(asked.includes(`### ${k} `), k);
    for (const c of ["claim", "again-claim", "lines-claim"]) assert.equal(await one1.do(c), DONE, c);
    assert.equal(await one1.do("last-send", one1.write("last.json", [yes(C(id), { same_as: "null" }), no(A(a))])), "taken 2, refused 0\n");
    assert.deepEqual([card(env, id).score, auxCard(env, a).score], [74, 45]);

    const two = inFolder(), due2 = await two.do("again-claim");
    assert.deepEqual(due2.match(/^GRADE: .*$/gm), [`GRADE: ${id}`, `GRADE: ${a}`]);
    const bare = { ...TEXT, flags: ["reason:material"] };
    assert.match(await two.do("again-submit", two.write("again.json", [{ ...bare, item_id: id, score: 58, band: "borderline" }, { ...bare, item_id: a, entity: "Synthco", reads_through: [], score: 61, band: "borderline" }])), /^graded again 2, already graded again 0, rejected 0\n/);
    assert.deepEqual([card(env, id).score, auxCard(env, a).score], [74, 61]);
    for (const c of ["claim", "aux-claim"]) assert.match(await two.do(c), /NOTHING WAITING/);
    assert.match(await two.do("lines-claim"), /^NOTHING WAITING \(every card has its line\)/);
    assert.match(await two.do("last-check"), new RegExp(`### ${A(a)} `), "graded again since its no");

    // The owner's tile counts two runs; the daily checks, the past grades' own among them, are green with all of it on record.
    const runs = q(env, TILE_SQL.runs, ago(HOUR), ago(-HOUR), "u1");
    assert.equal(runs.length, 2, JSON.stringify(runs));
    assert.ok(one(env, "SELECT 1 AS x FROM run_facts WHERE run_id LIKE '%:last'"), "the raise itself is on record");
    const feedOf = (p) => (qs) => send(env, "GET", `${p}?${qs}`, undefined, "app").then((r) => new Response(r.text, { status: r.status }));
    const now = Date.now(), day = await runChecks(env, { now, day: new Date(now).toISOString().slice(0, 10), dry: true, deps: { tickers: COVERED.tickers, muted: MUTED_SQL, feeds: { coverage: feedOf("/v1/feed"), aux: feedOf("/v1/aux/feed") } } });
    const by = Object.fromEntries(day.rows.map((x) => [x.check_id, x]));
    for (const k of ["counts", "conservation", "events", "retractions", "partition", "stamps", "versions", "journal", "runs", "why_kept", "raise_shown"]) assert.equal(by[k]?.status, "ok", `${k}: ${JSON.stringify(by[k])}`);
    assert.deepEqual([by.raise_shown.detail.claims, by.raise_shown.detail.no_record, by.raise_shown.detail.again_waiting], [2, 0, 0], "neither the last check nor the second grading is a claim of past grades");
  } finally { await server.close(); }
});

test("a file with one missing number, on the real Worker and both pages: the other stories are stored at once, the corrected file stores the rest, and nothing twice", async () => {
  const env = newEnv(), server = await serveWorker(worker, env), cwd = mkdtempSync(join(dir, "run-"));
  past(env, 80, 40); auxPast(env, 80, 40);
  const cmd = (...args) => runGrader(args, { api: server.url, token: TOKENS.GRADER_TOKEN, cwd });
  try {
    for (const p of ["coverage", "aux"]) {
      const [a, b] = [1, 2].map((n) => MAKE[p](env, { pending: true, title: `Made-up port ${n} opens a synthetic quay` })), pre = p === "aux" ? "aux-" : "";
      const stored = () => q(env, `SELECT item_id, score FROM ${pre ? "aux_grades" : "grades"} WHERE item_id IN (?, ?) ORDER BY id`, a, b).map((g) => [g.item_id, g.score]);
      const grades = [{ ...giveOn(p, a, 45), lessons_used: [] }, { ...giveOn(p, b, 72), before_lessons: 72, lessons_used: [] }];
      const file = (list) => { writeFileSync(join(cwd, "g.json"), JSON.stringify(list)); return "g.json"; };
      assert.match((await cmd(`${pre}claim`)).stdout, /PAST GRADES: \d+ lines for/);
      const first = await cmd(`${pre}submit`, file(grades));
      assert.equal(first.code, 2, first.stdout + first.stderr);
      assert.match(first.stdout, new RegExp(`^accepted 1,[^]*NOT YET GRADED from this claim: ${a}\n[^]*NOT SENT: [^\n]* on item\\(s\\) ${a}\\. `));
      assert.deepEqual(stored(), [[b, 72]], p);
      const rest = await cmd(`${pre}submit`, file([{ ...grades[0], before_lessons: 62 }, grades[1]]));
      assert.match(rest.stdout, /^accepted 1, already accepted 1, rejected 0/, rest.stdout + rest.stderr);
      assert.deepEqual(stored(), [[b, 72], [a, 60]], `${p}: the number holds the story at the line`);
    }
  } finally { await server.close(); }
});
