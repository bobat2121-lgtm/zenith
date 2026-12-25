// The second grading without past grades (worker/src/again-grades.js): who may ask, what the answer never says, the higher score
// wins on both pages for every ticker a card shows, and the daily checks stay green. Made-up data only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { PG, COVERED, T, T2, T3, ago, newEnv, q, watch, send, item, grade, auxItem, auxGrade, past, auxPast, claim, cov, aux, submit } from "./helpers/past-grades.js";
const C = await import("../worker/src/ledger-checks.js");
const { MUTED_SQL } = await import("../worker/src/tuning.js");
const { againSql, againClaim } = await import("../worker/src/again-grades.js");

mock.method(console, "warn", () => {});
const again = (env, run = "run-second") => send(env, "POST", "/v1/again/claim", { run_id: run, model: "syn-model" });
const answer = (env, c, grades, o = {}) => send(env, "POST", "/v1/again/grades", { claim_id: c.body.claim_id, run_id: c.body.run_id, rubric_version: c.body.rubric_version, aux_rubric_version: c.body.aux_rubric_version, model: "syn-model", grades, ...o });
const row = (env, id, ticker, pipeline = "coverage") => q(env, `SELECT * FROM again_grades WHERE pipeline = ? AND item_id = ?${ticker ? " AND ticker = ?" : ""} ORDER BY id DESC`, pipeline, id, ...(ticker ? [ticker] : []))[0];
// A graded card of a company that is no longer covered, with a second grading due (or handed out in `claim`).
function droppedCard(env, claimId = null) {
  const id = item(env, { ticker: "TSTX" }), g = grade(env, id, 50, { run: "run-first" });
  env.DB.db.prepare(`INSERT INTO again_grades (pipeline, item_id, ticker, first_grade_id, stands_grade_id, first_run_id, first_score, state, made_at, tries, again_claim_id, again_run_id, again_until)
    VALUES ('coverage', ?, 'TSTX', ?, ?, 'run-first', 50, ?, ?, 0, ?, ?, ?)`).run(id, g, g, claimId ? "claimed" : "due", ago(0), claimId, claimId && "run-second", claimId && ago(-1000));
  return id;
}
const cutover = (env) => env.DB.db.exec("INSERT INTO meta (key, value) SELECT 'ledger_cutover:coverage', COALESCE(MAX(id), 0) FROM grades; INSERT INTO meta (key, value) SELECT 'ledger_cutover:aux', COALESCE(MAX(id), 0) FROM aux_grades");
const card = (env, id) => q(env, "SELECT g.ticker, g.score, g.run_id, g.flags FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0];
const feed = async (env, id, ticker) => (await send(env, "GET", `/v1/feed?limit=50${ticker ? `&ticker=${ticker}` : ""}`, undefined, "app")).body.items.filter((i) => (i.item_id ?? i.id) === id).map((i) => i.score);

// A claim with past grades, graded; every story lands where `scores` says. Returns the story ids.
async function graded(env, scores, { before = 55, extra = null, o = {} } = {}) {
  past(env, 80, 40);
  if (!q(env, "SELECT 1 FROM meta WHERE key = 'ledger_cutover:aux'").length) cutover(env);
  const ids = scores.map(() => item(env, o)), c = await claim(env);
  const s = await submit(env, c, ids.flatMap((id, k) => [cov(id, scores[k], { before_lessons: before }), ...(extra ? extra(id) : [])]));
  assert.deepEqual(s.body.rejected, [], s.text);
  return ids;
}
async function auxGraded(env, score, o = {}) {
  auxPast(env, 80, 40);
  if (!q(env, "SELECT 1 FROM meta WHERE key = 'ledger_cutover:aux'").length) cutover(env);
  const id = auxItem(env, o), c = await claim(env, "aux"), s = await submit(env, c, [aux(id, score, { before_lessons: 55 })], "aux");
  assert.equal(s.body.accepted, 1, s.text);
  return id;
}
async function daily(env) {
  const feedOf = (p) => (qs) => send(env, "GET", `${p}?${qs}`, undefined, "app").then((r) => new Response(r.text, { status: r.status }));
  const now = Date.now(), r = await C.runChecks(env, { now, day: new Date(now).toISOString().slice(0, 10), dry: true, deps: { tickers: COVERED.tickers, muted: MUTED_SQL, feeds: { coverage: feedOf("/v1/feed"), aux: feedOf("/v1/aux/feed") } } });
  const by = Object.fromEntries(r.rows.map((x) => [x.check_id, x]));
  for (const k of ["counts", "conservation", "events", "retractions", "partition", "stamps", "versions", "journal", "runs", "why_kept", "raise_shown"]) assert.equal(by[k]?.status, "ok", `${k}: ${JSON.stringify(by[k])}`);
  return by;
}

test("nothing due: an empty answer and no run; the same without the table; the switch off still finishes what is due", async () => {
  const env = newEnv();
  assert.deepEqual((await again(env)).body, { coverage: [], aux: [], reason: "none due" });
  assert.deepEqual(q(env, "SELECT id FROM runs"), []);
  const none = watch(env, (sql) => { if (/past_grade_serves|again_grades/.test(sql)) throw new Error("no such table: x"); }).env;
  assert.deepEqual([(await again(none)).status, (await answer(none, { body: { claim_id: "c", run_id: "r" } }, [])).status], [200, 409]);
  const [id] = await graded(env, [50]);
  const c = await again({ ...env, PAST_GRADES: undefined });
  assert.deepEqual(c.body.coverage.map((i) => i.item_id), [id]);
});

test("the grader's token and admin only; a run that has read past grades is refused, and so is the run of the first grade", async () => {
  const env = newEnv(), [id] = await graded(env, [50]);
  for (const p of ["/v1/again/claim", "/v1/again/grades"]) assert.equal((await send(env, "POST", p, {}, "app")).status, 403);
  assert.equal((await send(env, "POST", "/v1/again/claim", {})).status, 400);
  const r = await again(env, "run-first");
  assert.deepEqual([r.status, r.body.error], [409, "this run has read past grades"]);
  env.DB.db.exec("DELETE FROM past_grade_serves");
  assert.deepEqual((await again(env, "run-first")).body.coverage, [], "the run of the first grade");
  // A run that read past grades between its claim and its grades is refused too.
  const c = await again(env), other = item(env);
  const got = await claim(env, "coverage", { run_id: "run-second" });
  assert.ok(got.body.items.some((i) => i.item_id === other && i.past_grades));
  assert.equal((await answer(env, c, [cov(id, 90)])).status, 409);
  assert.equal(card(env, id).score, 50);
});

test("the answer: the story as in a claim and the grades wanted; no first score, reason, past grade or earlier grade", async () => {
  const env = newEnv({ ROUTE_NAMED: "on" });
  const [id] = await graded(env, [51], { o: { named: `${T},${T2}`, excerpt: "Made-up text of the story." }, extra: (i) => [cov(`${i}#${T2}`, 43, { before_lessons: 55, why: "A secret second reason." })] });
  const c = await again(env);
  assert.equal(c.status, 200);
  const [it] = c.body.coverage;
  assert.deepEqual([it.item_id, it.grades, it.excerpt, it.state], [id, [`${id}`, `${id}#${T2}`], "Made-up text of the story.", "claimed"]);
  assert.match(c.body.claim_id, /^again-/);
  assert.ok(!/A made-up reason|secret second|past_grade|prior_|before_lessons|"score"|"band"|lesson|run-first|first_score/.test(c.text), c.text);
  assert.deepEqual(q(env, "SELECT id, claimed FROM runs WHERE id = 'run-second'").map((r) => ({ ...r })), [{ id: "run-second", claimed: 2 }], "the run counts as live work");
  assert.deepEqual(q(env, "SELECT state, attempts, claim_id FROM items WHERE id = ?", id)[0].state, "graded", "the story itself does not wait");
  assert.equal((await again(env, "run-third")).body.coverage.length, 0, "under a lease");
});

test("at most five, those tried least first; a lease that ran out is offered again, and its late grade is still taken until then", async () => {
  const env = newEnv(), ids = await graded(env, [50, 50, 50, 50, 50, 50, 50]);
  const c = await again(env);
  assert.deepEqual([c.body.coverage.length, c.body.remaining], [5, 2]);
  const got = new Set(c.body.coverage.map((i) => i.item_id));
  env.DB.db.prepare("UPDATE again_grades SET again_until = ? WHERE state = 'claimed'").run(ago(1000));
  const [first] = got;
  assert.equal((await answer(env, c, [cov(first, 45)])).body.accepted, 1);
  const d = await again(env, "run-third"), next = d.body.coverage.map((i) => i.item_id);
  assert.equal(next.length, 5);
  for (const id of ids.filter((x) => !got.has(x))) assert.ok(next.includes(id), "the ones never tried come first");
  const [taken] = next.filter((x) => got.has(x));
  const late = await answer(env, c, [cov(taken, 90)]);
  assert.deepEqual([late.body.accepted, late.body.rejected.length, card(env, taken).score], [0, 1, 50], "leased to another run since");
});

test("a score that is not higher, a tie too, writes no grade", async () => {
  const env = newEnv(), [a, b] = await graded(env, [50, 50]), had = q(env, "SELECT COUNT(*) AS n FROM grades")[0].n;
  const c = await again(env), r = await answer(env, c, [cov(a, 50), cov(b, 12)]);
  assert.deepEqual([r.body.accepted, r.body.higher, r.body.rejected], [2, 0, []]);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM grades")[0].n, had);
  assert.deepEqual([row(env, a), row(env, b)].map((x) => [x.state, x.winner, x.second_score, x.second_sent, x.second_grade_id, JSON.parse(x.second_json).score]), [["done", "first", 50, 50, null, 50], ["done", "first", 12, 12, null, 12]]);
  const twice = await answer(env, c, [cov(a, 90)]);
  assert.deepEqual([twice.body.accepted, twice.body.already], [0, [a]]);
  assert.equal(card(env, a).score, 50);
  await daily(env);
});

test("a higher score is shown at once, and sent twice it counts once; the first grade stays on record", async () => {
  const env = newEnv(), [id] = await graded(env, [50]), c = await again(env);
  assert.deepEqual(await feed(env, id), [50], "shown at its first score meanwhile");
  const r = await answer(env, c, [cov(id, 74, { before_lessons: 80, headline: "Another headline" })]);
  assert.deepEqual([r.body.accepted, r.body.higher], [1, 1], r.text);
  assert.deepEqual([card(env, id).score, card(env, id).run_id, await feed(env, id)], [74, "run-second", [74]]);
  const x = row(env, id);
  assert.deepEqual([x.state, x.winner, x.first_score, x.second_score, x.second_model], ["done", "second", 50, 74, "syn-model"]);
  assert.equal(q(env, "SELECT score FROM grades WHERE id = ?", x.first_grade_id)[0].score, 50);
  assert.equal(q(env, "SELECT headline FROM items WHERE id = ?", id)[0].headline, "A made-up headline", "no headline is written");
  assert.deepEqual((await answer(env, c, [cov(id, 90)])).body.already, [id]);
  assert.equal(q(env, "SELECT graded FROM runs WHERE id = 'run-second'")[0].graded, 1);
  await daily(env);
});

test("a duplicate, a covered_name and a grade outside the claim are refused; the row stays due", async () => {
  const env = newEnv(), [id, two] = await graded(env, [50, 50]), aid = await auxGraded(env, 50), c = await again(env);
  assert.deepEqual([c.body.coverage.length, c.body.aux.length], [2, aid === id || aid === two ? 0 : 1], "one id never means two stories");
  const r = await answer(env, c, [cov(id, null, { band: "duplicate", flags: ["reason:duplicate", `dup_of:${two}`], dup_of: String(two) }), cov(999, 80), cov(two, 101)]);
  assert.deepEqual([r.body.accepted, r.body.rejected.length], [0, 3]);
  assert.match(r.body.rejected[0].error, /needs a score/);
  assert.equal(row(env, id).state, "claimed");
  assert.equal((await answer(env, c, [cov(id, 60)])).body.accepted, 1, "corrected, it is taken");
});

test("the card was graded again, skipped or dropped meanwhile: nothing is applied; the row of a card that may come back stays due", async () => {
  const env = newEnv(), ids = await graded(env, [50, 50, 50]), c = await again(env), [newer, skipped, lower] = ids, dropped = droppedCard(env, c.body.claim_id);
  for (const id of [newer, lower]) grade(env, id, 65, { run: "run-newer" });
  env.DB.db.prepare("UPDATE items SET state = 'skipped' WHERE id = ?").run(skipped);
  const r = await answer(env, c, [cov(newer, 90), cov(skipped, 90), cov(lower, 20), cov(dropped, 90)]);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([newer, skipped, lower, dropped].map((id) => row(env, id).state), ["superseded", "due", "superseded", "due"]);
  assert.deepEqual([card(env, newer).score, card(env, skipped).score, card(env, lower).score, card(env, dropped).score], [65, 50, 65, 50]);
  // At the next claim rows whose card has a newer grade are closed without a grader; the others wait.
  const e2 = newEnv(), [a, w] = await graded(e2, [50, 50]), b = droppedCard(e2);
  grade(e2, a, 65, { run: "run-newer" });
  e2.DB.db.prepare("UPDATE items SET state = 'pending' WHERE id = ?").run(w);
  assert.deepEqual((await again(e2)).body.coverage, []);
  assert.deepEqual([a, b, w].map((id) => row(e2, id).state), ["superseded", "due", "due"]);
});

test("a card that comes back at its first score is graded again: skipped for a while, or its company dropped for a while", async () => {
  const env = newEnv(), [id] = await graded(env, [50]), aid = await auxGraded(env, 50), dropped = droppedCard(env), run = (n) => again(env, `run-${n}`);
  const skip = (state) => { for (const t of ["items", "aux_items"]) env.DB.db.prepare(`UPDATE ${t} SET state = ? WHERE id = ?`).run(state, t === "items" ? id : aid); };
  const tile = async () => (await PG.pastGradesCheck({ db: env.DB, day: ago(0).slice(0, 10), now: Date.now() + 25 * 3_600_000, deps: { tickers: COVERED.tickers } }));
  skip("skipped");
  const none = await run("a");
  assert.deepEqual([none.body.coverage, none.body.aux], [[], []]);
  assert.deepEqual([(await tile()).status, (await tile()).detail.again_waiting], ["ok", 0], "nothing that a run could do waits");
  skip("graded");
  assert.deepEqual([(await tile()).status, (await tile()).detail.again_waiting], ["warn", 2]);
  const back = await run("b");
  assert.deepEqual([...back.body.coverage, ...back.body.aux].map((i) => i.item_id), id === aid ? [id] : [id, aid]);
  // The company is taken back: the same claim with it on the list.
  env.DB.db.prepare("UPDATE again_grades SET state = 'none' WHERE item_id <> ? OR pipeline = 'aux'").run(dropped);
  const deps = { runClaimSql: "INSERT INTO runs (id, started_at, last_seen_at, claimed, rubric_version, model) VALUES (?, ?, ?, ?, ?, ?)", coverageItems: async (e, ids) => ids.map((item_id) => ({ item_id, ticker: "TSTX" })) };
  const ids = async (tickers, run_id) => ((await againClaim(env, { run_id }, { ...deps, tickers })).body.coverage || []).map((i) => i.item_id);
  assert.deepEqual([await ids(COVERED.tickers, "run-c"), await ids([...COVERED.tickers, "TSTX"], "run-d")], [[], [dropped]]);
});

test("the answer leaves out the earlier grade of the other page: of a promoted copy, and of a card that moved off Coverage", async () => {
  const env = newEnv({ ROUTE_NAMED: "on" }), from = auxItem(env), promoted = auxGrade(env, from, 47), id = item(env, { named: T });
  env.DB.db.prepare("UPDATE aux_items SET state = 'skipped' WHERE id = ?").run(from);
  env.DB.db.prepare("UPDATE items SET named_via = ? WHERE id = ?").run(`aux:${promoted}`, id);
  const moved = item(env), first = grade(env, moved, 46), aid = auxItem(env), carried = auxGrade(env, aid, 46, { flags: `["carried:${first}"]` });
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'not_named', nm_rowid = (SELECT nm_rowid FROM aux_items WHERE id = ?) WHERE id = ?").run(aid, moved);
  env.DB.db.prepare("UPDATE aux_items SET state = 'pending' WHERE id = ?").run(aid);
  const c = await claim(env, "coverage", { past_grades: undefined }), a = await claim(env, "aux", { past_grades: undefined });
  assert.deepEqual([c.body.items.find((i) => i.item_id === id).prior_aux_grade?.score, a.body.items.find((i) => i.item_id === aid).prior_grade?.score], [47, 46], "a normal claim has them");
  const due = env.DB.db.prepare(`INSERT INTO again_grades (pipeline, item_id, ticker, first_grade_id, stands_grade_id, first_run_id, first_score, state, made_at, tries) VALUES (?, ?, ?, ?, ?, 'run-first', 50, 'due', ?, 0)`);
  const g = grade(env, id, 50);
  due.run("coverage", id, T, g, g, ago(0));
  due.run("aux", aid, null, carried, carried, ago(0));
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded' WHERE id = ?").run(aid);
  const d = await again(env);
  assert.deepEqual([d.body.coverage.map((i) => i.item_id), d.body.aux.map((i) => i.item_id)], [[id], [aid]], d.text);
  assert.ok(!d.text.includes("prior_"), d.text);
});

test("a card with two more tickers: the main grade, one of the others, or both win; every ticker stays shown at its higher score", async () => {
  const shows = async (env, id) => [await feed(env, id, T), await feed(env, id, T2), await feed(env, id, T3)].map((x) => x[0]);
  for (const [wins, want, copies] of [[{ [T]: 71 }, [71, 45, 66], 2], [{ [T]: 20, [T2]: 72 }, [50, 72, 66], 2], [{ [T]: 71, [T2]: 72 }, [71, 72, 66], 1]]) {
    const env = newEnv({ ROUTE_NAMED: "on" });
    const [id] = await graded(env, [50], { o: { named: `${T},${T2},${T3}` }, extra: (i) => [cov(`${i}#${T2}`, 45, { before_lessons: 45 }), cov(`${i}#${T3}`, 66, { before_lessons: 66 })] });
    assert.deepEqual(await shows(env, id), [50, 45, 66]);
    const c = await again(env);
    assert.deepEqual(c.body.coverage[0].grades, [`${id}`, `${id}#${T2}`]);
    const r = await answer(env, c, Object.entries(wins).map(([t, s]) => cov(t === T ? id : `${id}#${t}`, s)));
    assert.deepEqual(r.body.rejected, [], r.text);
    assert.deepEqual(await shows(env, id), want, JSON.stringify(wins));
    const now = q(env, "SELECT id, ticker, flags FROM grades WHERE item_id = ? AND run_id = 'run-second' ORDER BY id", id);
    assert.equal(now.length, 3);
    assert.equal(now.filter((g) => /copied_from:\d+/.test(g.flags)).length, copies);
    // The item page and the brief read the same rows.
    const detail = await send(env, "GET", `/v1/item/${id}`, undefined, "app");
    if (detail.status === 200) assert.ok(detail.text.includes(`"score":${want[1]}`));
    await daily(env);
    // The one that was not answered stays due, on the copy of its grade, and can still win.
    if (Object.keys(wins).length === 1) {
      assert.equal(row(env, id, T2).state, "claimed");
      env.DB.db.prepare("UPDATE again_grades SET again_until = ? WHERE state = 'claimed'").run(ago(1000));
      const d = await again(env, "run-third");
      assert.deepEqual(d.body.coverage[0].grades, [`${id}#${T2}`]);
      assert.equal((await answer(env, d, [cov(`${id}#${T2}`, 73)])).body.higher, 1);
      assert.deepEqual(await shows(env, id), [71, 73, 66]);
      await daily(env);
    }
  }
});

test("program news: the card points at its best grade after a second grading", async () => {
  const source = Object.keys(COVERED.counterparty).find((k) => COVERED.counterparty[k].coverage_program && COVERED.counterparty[k].affects.length > 1), affects = COVERED.counterparty[source].affects;
  const env = newEnv(), own = affects[0], more = affects[1];
  past(env, 80, 40, { item: { ticker: own } });
  const id = item(env, { ticker: own, source_key: source, role: COVERED.counterparty[source].role, affects: affects.join(",") }), c = await claim(env);
  const s = await submit(env, c, [cov(id, 50, { before_lessons: 50 }), cov(`${id}#${more}`, 45, { before_lessons: 45 })]);
  assert.deepEqual(s.body.rejected, [], s.text);
  const d = await again(env), r = await answer(env, d, [cov(`${id}#${more}`, 68)]);
  assert.equal(r.body.higher, 1, r.text);
  const now = q(env, "SELECT i.ticker, g.ticker AS gt, g.score FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0];
  assert.deepEqual([now.gt, now.score], [more, 68]);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM grades WHERE item_id = ? AND run_id = 'run-second'", id)[0].n, 2);
});

test("the auxiliary page: higher, lower, and a row that carries its Coverage grade keeps that floor", async () => {
  for (const [score, want, state] of [[71, 71, "second"], [30, 50, "first"]]) {
    const env = newEnv(), id = await auxGraded(env, 50), c = await again(env);
    assert.deepEqual([c.body.coverage, c.body.aux[0].grades], [[], [`${id}`]]);
    assert.ok(!/"score"|"band"|prior_|past_grade/.test(c.text));
    const r = await answer(env, c, [aux(id, score)]);
    assert.equal(r.body.accepted, 1, r.text);
    assert.equal(q(env, "SELECT g.score FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0].score, want);
    assert.equal(row(env, id, null, "aux").winner, state);
    await daily(env);
  }
  const env = newEnv();
  auxPast(env, 80, 40);
  const id = auxItem(env);
  auxGrade(env, id, 48, { flags: '["carried:5"]' });
  env.DB.db.prepare("UPDATE aux_items SET state = 'pending' WHERE id = ?").run(id);
  const c = await claim(env, "aux");
  await submit(env, c, [aux(id, 42, { before_lessons: 42 })], "aux");
  assert.equal(row(env, id, null, "aux").first_score, 48);
  const d = await again(env);
  await answer(env, d, [aux(id, 20)]);
  const x = row(env, id, null, "aux");
  assert.deepEqual([x.second_sent, x.second_score, x.winner], [20, 20, "first"]);
  assert.equal(q(env, "SELECT g.score FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0].score, 48);
});

test("the daily checks read the second gradings' claims apart from the claims with past grades", async () => {
  const env = newEnv(), [id] = await graded(env, [50]), c = await again(env);
  await answer(env, c, [cov(id, 80)]);
  const tile = (await daily(env)).raise_shown;
  assert.equal(tile.expect, 1, JSON.stringify(tile));
  assert.deepEqual([tile.detail.again_done, tile.detail.again_higher, tile.detail.again_waiting], [1, 1, 0]);
});

test("the statements that run at the start of every run read the few open rows only", () => {
  const env = newEnv(), S = againSql(COVERED.tickers), plan = (sql, ...a) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a).map((r) => r.detail);
  for (const p of [plan(S.read, "r"), plan(S.drop, "n"), plan(S.pick, "n", "r"), plan(S.mine, "c"), plan(S.waiting), plan(S.shown, "[1]")]) {
    assert.ok(!p.some((d) => /^SCAN (?!json_each)/.test(d)), JSON.stringify(p));
  }
});
