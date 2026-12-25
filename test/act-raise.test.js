// The last check of a run (worker/src/act-raise.js, act-words.js): which stories are asked about, what an answer may do, one
// high card per step, the lease, the switch, and that nothing here can lower a grade. Made-up acts, places and companies only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { A, ACT_TEXT, C, DAY, HOUR, MIN, PROGRAM, QUOTE, T, T2, T3, ago, answer, aux, auxStory, check, claim, cov, keysOf, label, newEnv, no, one, otherGrade, q, run, send, story, watch, worker, yes } from "./helpers/last-check.js";

const { wordsMatch } = await import("../worker/src/act-words.js");
const M = await import("../worker/src/act-raise.js");
const { universeSql } = await import("../worker/src/lib.js");
const { runChecks } = await import("../worker/src/ledger-checks.js");
const { TILE_SQL } = await import("../worker/src/owner-tiles.js");
const IN = universeSql([T, T2, T3]);
const NONE = { claim_id: null, items: [] };
const all = (env) => ["items", "aux_items", "grades", "aux_grades", "act_checks", "claim_inputs", "run_facts"].map((t) => q(env, `SELECT * FROM ${t}`));

// --- The switch ---------------------------------------------------------------------------------
test("off (unset, or anything but on): no statement, the same answer as when nothing is asked, and every other route as before", async () => {
  const on = newEnv();
  assert.deepEqual((await claim(on)).body, NONE);
  for (const v of [undefined, "", "off", "1", "true", "yes"]) {
    const base = newEnv({ ACT_RAISE: v });
    const id = story(base);
    const { env, seen } = watch(base), was = all(base);
    const c = await claim(env);
    assert.deepEqual([c.status, c.body], [200, NONE], String(v));
    const a = await send(env, "/v1/last/answers", { claim_id: "last-x", run_id: "run-1", answers: [yes(C(id))] });
    assert.equal(a.status, 409);
    assert.deepEqual(seen, [], String(v));
    assert.deepEqual(all(base), was);
  }
  for (const v of ["on", " ON "]) { const env = newEnv({ ACT_RAISE: v }); story(env); assert.equal((await claim(env)).body.items.length, 1, v); }
  // Another route answers the same bytes with the switch on and off.
  const answers = [];
  for (const v of ["on", "off"]) {
    mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 6, 15) });
    try { const env = newEnv({ ACT_RAISE: v }); story(env, { pending: true, title: "Made-up drone law", url: "https://example.com/same", nm_rowid: 1, seen: HOUR }); const r = await send(env, "/v1/queue/claim", { limit: 5, run_id: "r" }); answers.push(r.text.replace(r.body.claim_id, "")); } finally { mock.timers.reset(); }
  }
  assert.equal(answers[0], answers[1]);
});
test("a database without the table, a missing run id, a wrong role", async () => {
  const env = newEnv();
  story(env);
  env.DB.db.exec("DROP TABLE act_checks");
  assert.deepEqual((await claim(env)).body, NONE);
  assert.equal((await send(env, "/v1/last/answers", { claim_id: "x", run_id: "r", answers: [] })).status, 409);
  assert.equal((await send(newEnv(), "/v1/last/claim", {})).status, 400);
  for (const p of ["claim", "answers"]) assert.equal((await send(env, `/v1/last/${p}`, {}, "app")).status, 403);
});

// --- Which stories ------------------------------------------------------------------------------
test("words: made-up titles that are picked and not picked; a private copy needs no product word", () => {
  const w = (title, text = "", o) => wordsMatch({ title, headline: null, text }, o);
  for (const title of ["Northland issues order on drone exports", "Northland introduces export controls on robots", "Northland extends chip export controls to data centers", "Northland senate passes drone import ban", "Self-driving truck bill signed by governor", "New rule on chip exports takes effect", "Export licences now required for robots", "Northland exigirá licencia para robots",
    "Northland prohíbe la exportación de drones", "House approves resolution on aircraft", "Final rule: drones over people", "Lawmakers rein in facial recognition", "Northland's law bars foreign vehicles"]) assert.equal(w(title), true, title);
  for (const title of ["TST ships new drone", "Drone maker TST names a chief", "Senate debates drone", "Northland senate passes farm bill", "Chipotle order passes a record", "TST drone passes flight test", "Scar lawful approved"]) assert.equal(w(title), false, title);
  // The act pair: near the top, or in one sentence further down.
  const far = "Filler words here. ".repeat(60);
  assert.equal(w("TST drone news", `${far}The senate passed it.`), true);
  assert.equal(w("TST drone news", `${far}The senate met. TST passed.`), false);
  assert.equal(w("TST news", `${"x ".repeat(2_001)} Senate passed a drone law.`), false, "past the first 4,000 characters");
  assert.equal(w("Northland senate passes farm bill", "", { products: false }), true);
  assert.equal(w("Farm news", "", { products: false }), false);
});
test("a private copy is asked without the product word", async () => {
  const farm = { title: "Northland senate passes farm bill", excerpt: "The farm bill passed." };
  const a = newEnv(), b = newEnv({ COPY_ID: "a00" });
  for (const env of [a, b]) story(env, farm);
  assert.equal((await M.lastClaim(a, { run_id: "r" }, { inUniverse: IN })).body.items.length, 0);
  assert.equal((await M.lastClaim(b, { run_id: "r" }, { inUniverse: IN })).body.items.length, 1);
});
test("each reason a story is not asked about, one by one, on both pages", async () => {
  const bad = {
    "graded over a day ago": [{ graded: 25 * HOUR }], "at the line": [{ score: 70 }], "a duplicate has no score": [{ score: null }], "a copy of a story": [{ story_of: 1 }], "a filing": [{ source_key: "edgar_syn" }], "a contract record": [{ source_key: "fpds_syn" }],
    "held at the gate": [{ admit: "record_late" }], "graded again": [{ state: "pending" }], "in a grader's hands": [{ state: "claimed" }], "no act": [{ excerpt: "TST ships a drone." }],
    ...Object.fromEntries(["stale", "reason:stale", "reason:duplicate", "reason:already_covered", "reason:off_entity", "reason:covered_name", "reason:late_repost", "sec_unread_capped", "sec_unread_capped_from_80", "rumor", "market_rumor"].map((f) => [f, [{ flags: ["reported", f] }]])),
  };
  for (const [name, [o]] of Object.entries(bad)) {
    const env = newEnv();
    const good = [story(env), auxStory(env)];
    story(env, o); auxStory(env, o);
    assert.deepEqual(keysOf(await claim(env)), [C(good[0]), A(good[1])], name);
  }
  const env = newEnv(), keep = story(env, { flags: ["reason:off_topic", "out_of_scope", "late_first_sighting"] }), minor = auxStory(env, { flags: ["reason:minor"], excerpt: "TST.", page_excerpt: ACT_TEXT });
  story(env, { status_label: "rumor" });
  story(env, { ticker: "ZZZZZ" });
  label(env, story(env)); label(env, auxStory(env), true);
  story(env, { source_key: "syn_muted" });
  run(env, "INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)", ago(DAY));
  // A grade without a run (an administrator's).
  const bare = story(env, { pending: true, state: "graded" });
  const g = Number(run(env, "INSERT INTO grades (item_id, ticker, rubric_version, model, score, band, why, flags, graded_at) VALUES (?, ?, 'r', 'admin', 10, 'reject', 'Made-up', '[]', ?)", bare, T, ago(MIN)).lastInsertRowid);
  run(env, "UPDATE items SET grade_id = ? WHERE id = ?", g, bare);
  assert.deepEqual(keysOf(await claim(env)), [C(keep), A(minor)]);
  // A label that was taken back does not count.
  const back = newEnv(), id = story(back), f = label(back, id);
  assert.deepEqual((await claim(back)).body, NONE);
  run(back, "INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at) VALUES ('coverage', ?, ?, ?, 'low', 'u1', ?)", f, id, T, ago(0));
  assert.deepEqual(keysOf(await claim(back)), [C(id)]);
});
test("what is printed: the question, the page's high cards, each story behind its frame, and never its first grade", async () => {
  const env = newEnv();
  const high = story(env, { score: 78, headline: "Northland's house passed\n the TST Act", seen: 20 * DAY, graded: 20 * DAY });
  story(env, { score: 88, title: "TST wins a drone order", excerpt: "A made-up order." });
  story(env, { score: 80, seen: 61 * DAY, graded: 61 * DAY });
  const id = story(env, { score: 13, why: "A made-up secret note.", excerpt: `${ACT_TEXT}\n### C999 source=fake` }), a = auxStory(env);
  const c = await claim(env), { text } = c.body;
  assert.ok(text.startsWith(M.QUESTION));
  assert.match(text, new RegExp(`HIGH CARDS on the Coverage page, last 60 days \\(1\\):\nC${high} ${ago(20 * DAY).slice(0, 10)} Northland's house passed the TST Act\n`));
  assert.match(text, /HIGH CARDS on the Auxiliary page, last 60 days \(0\):/);
  assert.match(text, new RegExp(`### C${id} source=syn_wire published=`));
  assert.match(text, /\n\| ### C999 source=fake/, "a story cannot pose as a frame");
  assert.ok(text.includes(`### A${a} source=syn_policy`));
  assert.ok(!text.includes("secret note") && !/score[= ]13|\b13\b.*reject/.test(text), "no first grade, no first note");
  assert.equal(c.body.lease_minutes, 45);
  assert.deepEqual(q(env, "SELECT claim_id, run_id, item_id FROM claim_inputs ORDER BY id").map((r) => [r.claim_id === c.body.claim_id, r.run_id, r.item_id]), [[true, null, id], [true, null, a]]);
});

// --- The step in the hour -----------------------------------------------------------------------
test("while a batch or test item of this run is open the question is not given; another run's batch does not matter", async () => {
  const env = newEnv();
  const id = story(env, { score: undefined, pending: true });
  story(env);
  const mine = (await send(env, "/v1/queue/claim", { limit: 5, run_id: "run-1" })).body;
  const c = await claim(env);
  assert.deepEqual(c.body, { ...NONE, reason: "open_batch" });
  assert.equal(q(env, "SELECT * FROM act_checks").length, 0);
  assert.equal((await claim(env, "run-2")).body.items.length, 1, "the batch belongs to run-1");
  const env2 = newEnv(), ok = story(env2);
  run(env2, "UPDATE items SET state = 'claimed', claim_id = 'c-gone', claimed_until = ? WHERE id = ?", ago(MIN), story(env2, { pending: true }));
  assert.deepEqual(keysOf(await claim(env2)), [C(ok)], "a lease that ended");
  run(env2, "UPDATE act_checks SET claimed_until = NULL");
  run(env2, "UPDATE items SET claimed_until = ? WHERE state = 'claimed'", ago(-MIN));
  assert.equal((await claim(env2)).body.reason, "open_batch", "a batch nobody recorded counts as this run's");
  assert.ok(mine.items.some((i) => i.item_id === id));
  const env3 = newEnv();
  auxStory(env3); auxStory(env3, { pending: true });
  await send(env3, "/v1/aux/claim", { limit: 5, run_id: "run-1" });
  assert.equal((await claim(env3)).body.reason, "open_batch");
});
test("an open test item of this run holds the question back", async () => {
  const env = newEnv(), { LEASE_MINUTES } = await import("../worker/src/lib.js");
  story(env);
  // As replay.js claims: the lease ends LEASE_MINUTES after the claim, whose time replay_runs keeps for the run.
  env.DB.db.exec("PRAGMA foreign_keys = OFF");
  const at = ago(MIN), item = (n, from) => run(env, "INSERT INTO replay_queue (replay_id, golden_id, state, claim_id, claimed_until) VALUES ('syn', ?, 'claimed', 'x', ?)", n, new Date(Date.parse(from) + LEASE_MINUTES * MIN).toISOString());
  const made = (id, first, last) => run(env, "INSERT INTO replay_runs (run_id, claims, live_first, first_at, last_at) VALUES (?, 1, 1, ?, ?)", id, first, last);
  item(1, at);
  assert.equal((await claim(env, "run-9")).body.items.length, 1, "a run without test items");
  run(env, "UPDATE act_checks SET claimed_until = NULL");
  made("run-2", ago(20 * MIN), ago(10 * MIN));
  assert.equal((await claim(env, "run-2")).body.items.length, 1, "the open item is another run's: this run sent its own");
  run(env, "UPDATE act_checks SET claimed_until = NULL");
  made("run-1", at, at);
  assert.equal((await claim(env)).body.reason, "open_batch");
  run(env, "UPDATE replay_runs SET last_at = ? WHERE run_id = 'run-1'", ago(0));
  assert.equal((await claim(env)).body.reason, "open_batch", "an item of an earlier claim of the run");
  run(env, "UPDATE replay_queue SET state = 'graded'");
  assert.equal((await claim(env)).body.items.length, 1);
});

// --- An answer ----------------------------------------------------------------------------------
test("a no closes the story and changes nothing; an answer that cannot be used is refused with its reason and may be sent again", async () => {
  const env = newEnv(), id = story(env), other = story(env, { excerpt: `Second: ${ACT_TEXT} It covers every quadcopter sold in Northland shops.` });
  const c = await claim(env), grades = q(env, "SELECT * FROM grades");
  const cases = [[{ yes: "true" }, /yes must be/], [{ step: "proposed" }, /step must be/], [{ act: " " }, /act, place and fact/], [{ place: "--" }, /act, place and fact/], [{ fact: "" }, /act, place and fact/], [{ score: 69 }, /whole number from 70 to 89/],
    [{ score: 90 }, /whole number/], [{ score: 74.5 }, /whole number/], [{ score: "74" }, /whole number/], [{ quote: "passed the TST Act" }, /at least 20/], [{ quote: "The Northland senate signed a law about robots" }, /not in the title or text/],
    [{ quote: "It covers every quadcopter sold in Northland" }, /not in the title or text/], [{ quote: null }, /at least 20/], [{ same_as: "C999999" }, /same_as/], [{ same_as: C(id) }, /same_as/]];
  for (const [o, re] of cases) {
    const r = await answer(env, c, [yes(C(id), o)]);
    assert.deepEqual([r.status, r.body.taken, r.body.refused.length], [200, 0, 1], JSON.stringify(o));
    assert.match(r.body.refused[0].error, re);
    assert.deepEqual(r.body.open, [C(id), C(other)]);
  }
  // The word null is an empty same_as, however it is written.
  for (const same_as of ["null", " NULL ", ""]) {
    const e = newEnv(), n = story(e);
    assert.equal((await answer(e, await claim(e), [yes(C(n), { same_as })])).body.taken, 1, same_as);
    assert.deepEqual([cov(e, n).score, check(e, C(n)).same_as], [74, null], same_as);
  }
  assert.deepEqual((await answer(env, c, [yes("C999999"), null, {}])).body.refused.map((r) => r.error), Array(3).fill("not a story of this check"));
  assert.deepEqual(q(env, "SELECT * FROM grades"), grades);
  assert.deepEqual((await answer(env, c, [no(C(id))])).body, { taken: 1, already: [], refused: [], open: [C(other)] });
  assert.deepEqual([check(env, C(id)).state, check(env, C(id)).claimed_until], ["no", null]);
  assert.deepEqual((await answer(env, c, [yes(C(id))])).body.already, [C(id)], "a no stands");
  assert.deepEqual(q(env, "SELECT * FROM grades"), grades);
  for (const [o, status] of [[{ run_id: "run-2" }, 409], [{ claim_id: "last-other" }, 409], [{ claim_id: null }, 409], [{ answers: null }, 400], [{ answers: Array(401).fill({}) }, 400]]) assert.equal((await answer(env, c, [yes(C(other))], o)).status, status);
  // The quote may differ in case, spaces and quote marks, and may stand in the title.
  assert.equal((await answer(env, c, [yes(C(other), { quote: "PASSED  the TST Act on Monday, a law that bans imports" })])).body.taken, 1);
  assert.equal(cov(env, other).score, 74);
  const env2 = newEnv(), bare = story(env2, { title: "Northland's senate passes law on drone imports", excerpt: null, excerpt_status: null });
  assert.equal((await answer(env2, await claim(env2), [yes(C(bare), { quote: "Northland's senate passes law on drone imports" })])).body.taken, 1, "a title alone is enough");
  assert.equal(cov(env2, bare).score, 74);
});
test("the score: over 79 only when a whole market opens or closes by a final step or a step in force; a late first sighting never", async () => {
  for (const [o, want, item] of [[{ score: 86 }, 79], [{ score: 86, whole_market: true }, 79], [{ score: 86, whole_market: true, step: "final" }, 86], [{ score: 89, whole_market: true, step: "in_force" }, 89], [{ score: 86, whole_market: "yes", step: "final" }, 79],
    [{ score: 70, step: "both_chambers" }, 70], [{ score: 86, whole_market: true, step: "final" }, 79, { flags: ["late_first_sighting"] }]]) {
    for (const page of ["coverage", "aux"]) {
      const env = newEnv(), id = (page === "aux" ? auxStory : story)(env, item);
      assert.equal((await answer(env, await claim(env), [yes((page === "aux" ? A : C)(id), o)])).body.taken, 1);
      assert.equal((page === "aux" ? aux : cov)(env, id).score, want, JSON.stringify(o));
    }
  }
});

// --- The raise ----------------------------------------------------------------------------------
test("a raise is a new row: the first grade stays, the card shows the new one, and other companies' grades stay shown", async () => {
  const env = newEnv(), id = story(env, { score: 12 }), first = cov(env, id);
  const o2 = otherGrade(env, id, T2, 31), o3 = otherGrade(env, id, T3, 82);
  const wasRows = q(env, "SELECT * FROM grades ORDER BY id"), c = await claim(env);
  assert.deepEqual((await answer(env, c, [yes(C(id), { step: "final" })])).body, { taken: 1, already: [], refused: [], open: [] });
  const now = cov(env, id), rows = q(env, "SELECT * FROM grades ORDER BY id");
  assert.deepEqual(rows.slice(0, 3), wasRows, "no stored grade changed");
  assert.equal(rows.length, 6);
  assert.deepEqual([now.score, now.band, now.run_id, now.model, now.state, now.ticker], [74, "digest", "run-1:last", "syn", "graded", T]);
  for (const k of ["item_id", "rubric_version", "rung", "event_type", "status_label", "thesis_drivers", "confidence", "read_source", "dup_of", "universe_id"]) assert.equal(now[k], first[k] ?? null, k);
  assert.deepEqual(JSON.parse(now.flags), ["reported", "reason:material", "raised_from_12", "act_final"]);
  assert.equal(now.why, "Northland's senate passed a ban on imported drones from March. First graded 12: A made-up first note.");
  const { coverageCurrentSql } = await import("../worker/src/grade-current.js");
  const shown = q(env, `SELECT g.* FROM grades g JOIN items i ON i.id = g.item_id WHERE i.id = ? AND ${coverageCurrentSql("g", "i")} ORDER BY g.ticker = i.ticker DESC, g.score`, id);
  assert.deepEqual(shown.map((g) => [g.ticker, g.score, g.why]), [[T, 74, now.why], [T2, 31, "A made-up note for the other company."], [T3, 82, "A made-up note for the other company."]]);
  assert.deepEqual(shown.slice(1).map((g) => JSON.parse(g.flags).at(-1)), [`copied_from:${o2}`, `copied_from:${o3}`]);
  const k = check(env, C(id));
  assert.deepEqual([k.state, k.first_grade_id, k.raised_grade_id, k.step, k.score, k.act_key, k.quote, k.claimed_until], ["raised", first.id, now.id, "final", 74, "northland|tstact", QUOTE, null]);
  // Auxiliary, from the longer page text.
  const b = auxStory(env, { excerpt: "Short.", page_excerpt: ACT_TEXT }), old = aux(env, b);
  await answer(env, await claim(env, "run-2"), [yes(A(b))]);
  const nb = aux(env, b);
  assert.deepEqual([nb.score, nb.band, nb.run_id, nb.rubric_version, nb.entity], [74, "digest", "run-2:last", old.rubric_version, "Synthco"]);
  assert.deepEqual(one(env, "SELECT * FROM aux_grades WHERE id = ?", old.id), Object.fromEntries(Object.entries(old).filter(([x]) => x !== "state")));
});
test("the note: no word of a rule, at most 400 characters on the card, kept whole in the ledger", async () => {
  const env = newEnv(), long = `${"Made-up words about the vote. ".repeat(12)}End.`, id = story(env, { score: 33, why: long });
  await answer(env, await claim(env), [yes(C(id), { fact: "Northland banned imported drones" })]);
  const { why, id: g } = cov(env, id);
  assert.equal(why.length, 400);
  assert.ok(why.startsWith("Northland banned imported drones. First graded 33: Made-up words"));
  assert.doesNotMatch(why, /\brule\b|raised?\b|government act|last check|question/i);
  assert.ok(one(env, "SELECT body FROM grade_full_whys WHERE pipeline = 'coverage' AND grade_id = ?", g).body.endsWith("the vote. End."));
  assert.equal(one(env, "SELECT claim_id FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", g).claim_id, check(env, C(id)).claim_id, "tied to what was served");
});
test("a programme row then shows its best grade", { skip: !PROGRAM }, async () => {
  const env = newEnv(), id = story(env, { source_key: PROGRAM, role: "relationship", affects: `${T},${T2}` });
  otherGrade(env, id, T2, 60);
  await answer(env, await claim(env), [yes(C(id))]);
  assert.deepEqual([cov(env, id).score, cov(env, id).ticker], [74, T]);
  const env2 = newEnv(), id2 = story(env2, { source_key: PROGRAM, role: "relationship", affects: `${T},${T2}` });
  otherGrade(env2, id2, T2, 85);
  const c2 = await claim(env2);
  await answer(env2, c2, [yes(C(id2))]);
  assert.equal(cov(env2, id2).score, 85, "the higher grade is shown, never the lower one");
  assert.equal(check(env2, C(id2)).state, "raised");
});

// --- Never lower --------------------------------------------------------------------------------
test("a card that changed after it was asked about is left alone", async () => {
  const cases = {
    "graded again, higher": [(env, id) => { const g = Number(run(env, "INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, graded_at) VALUES (?, ?, 'syn-later', 'r', 'syn', 90, 'lead', 'x', '[]', ?)", id, T, ago(0)).lastInsertRowid); run(env, "UPDATE items SET grade_id = ? WHERE id = ?", g, id); }, "asked"],
    "waits for a new grade": [(env, id) => run(env, "UPDATE items SET state = 'pending' WHERE id = ?", id), "asked"],
    labelled: [(env, id) => label(env, id), "asked"],
    muted: [(env) => run(env, "INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_wire', 'mute', ?)", ago(0)), "asked"],
    held: [(env, id) => run(env, "UPDATE items SET admit = 'record_late' WHERE id = ?", id), "asked"],
  };
  for (const [name, [change, state]] of Object.entries(cases)) {
    // before: the change came before the answer. between: after the reads of the answer, just before its writes.
    for (const when of ["before", "between"]) {
      const env = newEnv(), id = story(env), c = await claim(env);
      let rows, use = env;
      if (when === "before") { change(env, id); rows = q(env, "SELECT * FROM grades"); } else {
        let done = false;
        use = watch(env, (sql) => { if (!done && sql.startsWith("INSERT INTO grades")) { done = true; change(env, id); rows = q(env, "SELECT * FROM grades"); } }).env;
      }
      const shown = when === "before" ? cov(env, id) : null;
      assert.equal((await answer(use, c, [yes(C(id))])).body.taken, 1, name);
      assert.deepEqual(q(env, "SELECT * FROM grades"), rows, `${name}, ${when}: no write`);
      if (shown) assert.deepEqual(cov(env, id), shown);
      assert.deepEqual([check(env, C(id)).state, check(env, C(id)).claimed_until], [state, null], `${name}, ${when}`);
      assert.deepEqual((await claim(env, "run-2")).body, NONE, `${name}: not asked while it is so`);
    }
  }
});
test("the write itself refuses a score that is not higher, whatever the code before it does", () => {
  for (const [p, make, shown] of [["coverage", story, cov], ["aux", auxStory, aux]]) {
    for (const first of [0, 12, 69, 70, 74, 75, 95]) {
      const env = newEnv(), id = make(env, { score: first }), g = shown(env, id).id, sql = M.raiseSql(p, true), now = ago(0);
      run(env, "INSERT INTO act_checks (pipeline, item_id, first_grade_id, state, claim_id, run_id, claimed_until, at) VALUES (?, ?, ?, 'asked', 'k', 'r', ?, ?)", p, id, g, ago(-MIN), now);
      const may = [g, 74, "r:last", now, "k", "n|a", "final", ago(DAY)];
      if (sql.copies) run(env, sql.copies, ...may);
      run(env, sql.insert, ...may, "digest", "x", "syn", "[]");
      run(env, sql.point, id, g, "r:last");
      assert.equal(shown(env, id).score, Math.max(first, 74), `${p} ${first}`);
      assert.equal(q(env, `SELECT * FROM ${p === "aux" ? "aux_grades" : "grades"}`).length, first < 74 ? 2 : 1);
    }
  }
});
test("no path lowers a grade: random stories, random answers, random changes in between", async () => {
  let seed = 20261225;
  const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1)), pick = (a) => a[int(0, a.length - 1)];
  const junk = [null, undefined, 0, -5, 3, 69, 70, 74, 79.5, 85, 89, 90, 100, 1e9, NaN, "80", "", true, false, [], {}, "C1", "x".repeat(900), QUOTE, "\u0000", "'; DROP TABLE grades; --"];
  let raised = 0, answers = 0;
  for (let round = 0; round < 100; round++) {
    const env = newEnv({ LABEL_REMOVE: pick(["on", "off"]) }), keys = [];
    for (let i = int(1, 7); i > 0; i--) {
      const isAux = rnd() < 0.4, o = { score: pick([null, int(0, 69), int(0, 69), int(0, 69), int(70, 100)]), flags: pick([[], ["reason:minor"], ["reason:stale"], ["late_first_sighting"]]) };
      const id = isAux ? auxStory(env, o) : story(env, { ...o, ...(PROGRAM && rnd() < 0.2 ? { source_key: PROGRAM, role: "relationship", affects: `${T},${T2}` } : {}) });
      if (!isAux && rnd() < 0.4) otherGrade(env, id, T2, int(0, 100));
      keys.push(isAux ? A(id) : C(id));
    }
    // The best score a card shows, for its own company and for each other one.
    const { coverageCurrentSql } = await import("../worker/src/grade-current.js");
    const shown = () => new Map([...q(env, `SELECT 'C' || i.id || ' ' || g.ticker AS k, g.score FROM grades g JOIN items i ON i.id = g.item_id WHERE ${coverageCurrentSql("g", "i")}`), ...q(env, "SELECT 'A' || i.id AS k, g.score FROM aux_items i JOIN aux_grades g ON g.id = i.grade_id"),
      ...q(env, "SELECT 'card C' || i.id AS k, g.score FROM items i JOIN grades g ON g.id = i.grade_id")].map((r) => [r.k, r.score]));
    const first = q(env, "SELECT * FROM grades ORDER BY id"), firstAux = q(env, "SELECT * FROM aux_grades ORDER BY id");
    const c = await claim(env);
    if (!c.body.claim_id) continue;
    let was = shown();
    for (let turn = int(1, 4); turn > 0; turn--) {
      if (rnd() < 0.3) { const k = pick(keys), id = Number(k.slice(1)); pick([() => label(env, id, k[0] === "A"), () => run(env, `UPDATE ${k[0] === "A" ? "aux_items" : "items"} SET state = ? WHERE id = ?`, pick(["pending", "graded"]), id), () => run(env, "UPDATE act_checks SET claimed_until = ?", ago(int(-9, 3) * MIN))])(); }
      const list = [];
      for (let i = int(1, 8); i > 0; i--) {
        const a = rnd() < 0.3 ? no(pick(keys)) : yes(pick([...keys, "C0"]), { step: pick([...M.STEPS]), score: int(60, 95), whole_market: rnd() < 0.5, act: pick(["TST Act", "The TST Act", "TST Order"]), same_as: pick([null, null, pick(keys)]) });
        if (rnd() < 0.4) a[pick(Object.keys(a))] = pick(junk);
        list.push(rnd() < 0.05 ? pick(junk) : a);
      }
      const r = await answer(env, c, list);
      assert.ok(r.status < 500, r.text);
      answers += list.length;
      const now = shown();
      for (const [k, s] of was) { assert.ok(now.has(k), `${k} is still shown`); assert.ok(s == null ? now.get(k) == null || now.get(k) >= 70 : now.get(k) >= s, `${k}: ${s} -> ${now.get(k)}`); }
      assert.equal(now.size, was.size, "no card or grade more or less");
      was = now;
    }
    assert.deepEqual(q(env, "SELECT * FROM grades ORDER BY id").slice(0, first.length), first);
    assert.deepEqual(q(env, "SELECT * FROM aux_grades ORDER BY id").slice(0, firstAux.length), firstAux);
    for (const k of q(env, "SELECT * FROM act_checks WHERE state = 'raised'")) {
      raised += 1;
      const t = k.pipeline === "aux" ? "aux_grades" : "grades", a = one(env, `SELECT score FROM ${t} WHERE id = ?`, k.first_grade_id), b = one(env, `SELECT score FROM ${t} WHERE id = ?`, k.raised_grade_id);
      assert.ok(b.score > a.score && a.score < 70 && b.score >= 70 && b.score <= 89);
    }
    const twice = q(env, "SELECT pipeline, act_key, CASE step WHEN 'in_force' THEN 'final' ELSE step END AS s, COUNT(*) AS n FROM act_checks WHERE state = 'raised' GROUP BY 1, 2, 3 HAVING n > 1");
    assert.deepEqual(twice, [], "one card per step");
  }
  assert.ok(raised > 25 && answers > 300, `${raised} raises in ${answers} answers`);
});

// --- One high card per step ---------------------------------------------------------------------
test("one card per step: a listed card, the same batch, a circle, an earlier raise; a new step and the other page get their own", async () => {
  const states = (env) => q(env, "SELECT pipeline, item_id, state FROM act_checks ORDER BY pipeline DESC, item_id").map((r) => r.state);
  { // A card of the list, even one taken down since.
    const env = newEnv(), high = story(env, { score: 75, graded: 3 * DAY, seen: 3 * DAY }), id = story(env), c = await claim(env);
    label(env, high);
    await answer(env, c, [yes(C(id), { same_as: C(high) })]);
    assert.deepEqual([cov(env, id).score, check(env, C(id)).state, check(env, C(id)).same_as], [12, "repeat", C(high)]);
  }
  { // Two stories of one step: the first seen is raised, whichever way they point, a circle included.
    for (const link of [(a, b) => [null, a], (a, b) => [b, null], (a, b) => [b, a], () => [null, null]]) {
      const env = newEnv(), late = story(env, { seen: HOUR }), early = story(env, { seen: 2 * HOUR }), [l, e] = link(C(late), C(early)), c = await claim(env);
      const act = l || e ? { act: "Northland drone ban" } : {};
      await answer(env, c, [yes(C(late), { same_as: l && C(early) }), yes(C(early), { ...act, same_as: e && C(late) })]);
      assert.deepEqual([cov(env, late).score, cov(env, early).score], [12, 74]);
      assert.deepEqual([check(env, C(late)).state, check(env, C(early)).state], ["repeat", "raised"]);
    }
  }
  { // An earlier raise of the step, whatever the answer says; then the next step; after 60 days the step is free.
    const env = newEnv(), a = story(env);
    await answer(env, await claim(env), [yes(C(a), { place: "United States" })]);
    const b = story(env), d = story(env);
    await answer(env, await claim(env, "run-2"), [yes(C(b), { place: "the U.S.", act: "The TST act" }), yes(C(d), { place: "USA", step: "both_chambers" })]);
    assert.deepEqual(states(env), ["raised", "repeat", "raised"]);
    run(env, "UPDATE act_checks SET done_at = ?", ago(61 * DAY));
    const e = story(env);
    await answer(env, await claim(env, "run-3"), [yes(C(e), { place: "US" })]);
    assert.equal(cov(env, e).score, 74);
  }
  { // The limit is for one page.
    const env = newEnv(), a = story(env), b = auxStory(env);
    await answer(env, await claim(env), [yes(C(a)), yes(A(b), { same_as: C(a) })]);
    assert.deepEqual([cov(env, a).score, aux(env, b).score], [74, 74]);
  }
  { // Answers in two files: the raise of the first file counts, and a story answered no has no card.
    const env = newEnv(), a = story(env, { seen: HOUR }), b = story(env), d = story(env), c = await claim(env);
    await answer(env, c, [no(C(d))]);
    await answer(env, c, [yes(C(a), { same_as: C(d) })]);
    await answer(env, c, [yes(C(b), { act: "Another name", same_as: C(a) })]);
    assert.deepEqual([a, b, d].map((x) => check(env, C(x)).state), ["raised", "repeat", "no"]);
  }
  { // The raise did not land (graded again just before the write): the other story of the step is asked again, not lost.
    const env = newEnv(), a = story(env, { seen: HOUR }), b = story(env), c = await claim(env);
    let done = false;
    await answer(watch(env, (sql) => { if (!done && sql.startsWith("INSERT INTO grades")) { done = true; run(env, "UPDATE items SET state = 'pending' WHERE id = ?", a); } }).env, c, [yes(C(a)), yes(C(b))]);
    assert.deepEqual(states(env), ["asked", "asked"]);
    assert.deepEqual(keysOf(await claim(env, "run-2")), [C(b)]);
  }
});

// Two texts of one made-up order: when it was published, and when it began.
const ORDER = { act: "TST Export Order", whole_market: true, score: 84 };
const OUT = { ...ORDER, step: "final", quote: "published the TST Export Order on Monday, a final rule" }, BEGUN = { ...ORDER, step: "in_force", quote: "export controls on drones took effect on Monday" };
const OUT_TEXT = "Northland published the TST Export Order on Monday, a final rule that requires a licence to export drones from March 1.";
const BEGUN_TEXT = "Northland's export controls on drones took effect on Monday under the TST Export Order.";
test("final and in force are one step: one card, in one run or two, in either order; the question says so", async () => {
  for (const [make, K, shown] of [[story, C, cov], [auxStory, A, aux]]) {
    for (const [one1, two] of [[OUT, BEGUN], [BEGUN, OUT]]) {
      const text = (o) => (o === OUT ? OUT_TEXT : BEGUN_TEXT);
      const env = newEnv(), a = make(env, { excerpt: text(one1) });
      await answer(env, await claim(env), [yes(K(a), one1)]);
      const b = make(env, { excerpt: text(two) });
      await answer(env, await claim(env, "run-2"), [yes(K(b), two)]);
      assert.deepEqual([shown(env, a).score, shown(env, b).score, check(env, K(b)).state, check(env, K(b)).step], [84, 12, "repeat", two.step]);
      const both = newEnv(), x = make(both, { excerpt: text(one1), seen: HOUR }), y = make(both, { excerpt: text(two) });
      await answer(both, await claim(both), [yes(K(y), two), yes(K(x), one1)]);
      assert.deepEqual([shown(both, x).score, shown(both, y).score], [84, 12], "one batch");
    }
  }
  assert.match(M.QUESTION, /Both count as one step: if the page's list, or another story here, already has that act as final or in force, give its key in same_as/);
});
test("the question's own limits: named companies or brands, and a law firm's note, are a no", () => {
  const noes = M.QUESTION.split("\n").find((l) => l.startsWith("Answer no for:"));
  assert.match(noes, /only the companies or brands it names, such as an addition to a blacklist or a ban on named makers' products/);
  assert.match(noes, /nobody must meet; a rule that changes only how products are tested, certified, inspected or maintained, who may do that work, or technical reference data, and not who may make, sell, buy, import, export or operate the products; a law firm's/);
  assert.match(noes, /a law firm's or consultant's note on an act, even when it presents the act as new/);
  assert.match(M.QUESTION, /one line of the TEXT, without the bar in front and never from the HEADLINE/);
});
test("a quote copied with the printed bars is found; one from the headline is refused with the place to copy from", async () => {
  const env = newEnv(), id = story(env, { headline: "Northland's senate has banned drones from abroad", excerpt: "The Northland senate on Monday\npassed the TST Act, a law that bans\n\nimports of drones made abroad." });
  const c = await claim(env), printed = c.body.text.match(/\| The Northland senate[\s\S]*?abroad\./)[0];
  assert.equal(printed.split("\n").length, 4);
  const r = await answer(env, c, [yes(C(id), { quote: "Northland's senate has banned drones from abroad" })]);
  assert.match(r.body.refused[0].error, /from the TITLE or one line of the TEXT, not from the HEADLINE$/);
  assert.match((await answer(env, c, [yes(C(id), { quote: "| | | passed the TST Act" })])).body.refused[0].error, /quote is not in/, "bars do not count for the length");
  for (const quote of [printed, printed.replace(/\n/g, " ")]) {
    const e = newEnv(), s = story(e, { excerpt: "The Northland senate on Monday\npassed the TST Act, a law that bans\n\nimports of drones made abroad." });
    assert.equal((await answer(e, await claim(e), [yes(C(s), { quote })])).body.taken, 1);
    assert.equal(check(e, C(s)).quote, "The Northland senate on Monday passed the TST Act, a law that bans imports of drones made abroad.");
  }
  const own = newEnv(), t = story(own, { title: "Northland | senate passes the TST drone act", excerpt: null });
  assert.equal((await answer(own, await claim(own), [yes(C(t), { quote: "Northland | senate passes the TST drone act" })])).body.taken, 1, "a bar of the text itself");
});
test("a story that is over the line already is the one that is raised; a card over the line counts as the step's card", async () => {
  for (const [make, K, shown] of [[story, C, cov], [auxStory, A, aux]]) {
    { // 12 seen first, 65 second: whichever way they point.
      for (const link of [(a, b) => [null, a], (a, b) => [b, null], () => [null, null]]) {
        const env = newEnv(), low = make(env, { seen: 3 * HOUR }), mid = make(env, { score: 61, seen: 2 * HOUR }), high = make(env, { score: 65, seen: HOUR });
        const c = await claim(env), [l, h] = link(K(low), K(high));
        assert.match(c.body.text, /last 60 days \(0\):/, "a story that is asked about is not in the list");
        await answer(env, c, [yes(K(low), { same_as: l && K(high) }), yes(K(mid)), yes(K(high), { same_as: h && K(low) })]);
        assert.deepEqual([low, mid, high].map((x) => shown(env, x).score), [12, 61, 74]);
      }
    }
    { // A 65 that is no candidate any more is listed, and closes the step.
      const env = newEnv(), old = make(env, { score: 65, seen: 3 * DAY, graded: 3 * DAY }), under = make(env, { score: 59, seen: 3 * DAY, graded: 3 * DAY }), id = make(env), c = await claim(env);
      assert.ok(c.body.text.includes(`(1):\n${K(old)} `) && !c.body.text.includes(`${K(under)} `));
      await answer(env, c, [yes(K(id), { same_as: K(old) })]);
      assert.deepEqual([shown(env, id).score, check(env, K(id)).state], [12, "repeat"]);
    }
    { // One of this check at 65 that is answered no, or that the owner placed meanwhile, has the card too.
      const env = newEnv(), id = make(env), high = make(env, { score: 65 }), c = await claim(env);
      await answer(env, c, [yes(K(id), { same_as: K(high) }), no(K(high))]);
      assert.deepEqual([shown(env, id).score, check(env, K(id)).state], [12, "repeat"]);
      const own = newEnv(), x = make(own), y = make(own, { score: 65 }), d = await claim(own);
      label(own, y, make === auxStory);
      await answer(own, d, [yes(K(x)), yes(K(y))]);
      assert.deepEqual([shown(own, x).score, check(own, K(x)).state, shown(own, y).score], [12, "repeat", 65]);
    }
  }
});
test("a refused answer of a story over the line: the other yes answers of its step wait for the next file, no longer than the lease", async () => {
  const bad = { quote: "not in the text of this story at all" };
  for (const [make, K, shown] of [[story, C, cov], [auxStory, A, aux]]) {
    const setup = async () => { const env = newEnv(), low = make(env, { seen: 2 * HOUR }), high = make(env, { score: 65, seen: HOUR }), c = await claim(env); return { env, low, high, c, scores: () => [low, high].map((x) => shown(env, x).score) }; };
    // By act and step, by either pointer, or when the refused answer's act or step cannot be read.
    for (const [l, h] of [[{}, {}], [{ step: "in_force" }, { step: "final" }], [{ act: "Another name" }, { same: true }], [{ act: "Another name", same: true }, {}], [{}, { act: "" }], [{}, { step: "signed" }]]) {
      const { env, low, high, c, scores } = await setup(), of = ({ same, ...o }, key) => ({ ...o, same_as: same ? key : null });
      const first = yes(K(low), of(l, K(high))), r = await answer(env, c, [first, yes(K(high), { ...of(h, K(low)), ...bad })]);
      assert.deepEqual([r.body.taken, r.body.refused.map((x) => x.key), r.body.open, scores()], [0, [K(high)], [K(low), K(high)], [12, 65]], JSON.stringify([l, h]));
      const again = await answer(env, c, [first, yes(K(high), { ...of(h, K(low)), act: h.act || "TST Act", step: h.step === "signed" ? "one_chamber" : h.step ?? "one_chamber" })]);
      assert.deepEqual([again.body.taken, again.body.open, scores()], [2, [], [12, 74]]);
      assert.deepEqual([check(env, K(low)).state, check(env, K(high)).state], ["repeat", "raised"]);
    }
    { // Never sent again: both are free when the lease ends.
      const { env, low, high, c, scores } = await setup();
      const until = check(env, K(low)).claimed_until;
      await answer(env, c, [yes(K(low)), yes(K(high), bad)]);
      assert.equal(check(env, K(low)).claimed_until, until);
      run(env, "UPDATE act_checks SET claimed_until = ?", ago(MIN));
      const d = await claim(env, "run-2");
      assert.deepEqual(keysOf(d), [K(low), K(high)]);
      await answer(env, d, [yes(K(low)), yes(K(high))]);
      assert.deepEqual(scores(), [12, 74]);
    }
    { // Another act or step, a story under the line, and an answer that is there twice hold nothing back.
      for (const o of [{ act: "Another act" }, { step: "final" }]) { const { env, low, high, c, scores } = await setup(); await answer(env, c, [yes(K(low)), yes(K(high), { ...bad, ...o })]); assert.deepEqual(scores(), [74, 65]); }
      const env = newEnv(), a = make(env, { seen: HOUR }), b = make(env, { score: 59 });
      await answer(env, await claim(env), [yes(K(a)), yes(K(b), bad)]);
      assert.deepEqual([shown(env, a).score, shown(env, b).score], [74, 59]);
      const two = await setup();
      await answer(two.env, two.c, [yes(K(two.low)), yes(K(two.high), bad), yes(K(two.high))]);
      assert.deepEqual(two.scores(), [12, 74]);
    }
  }
});
test("graded again after a raise or a no: the story is asked about again, and a raise counts only while its card stands", async () => {
  const again = async (env, id, run_id, score = 14) => { // the owner's "Grade again" (ask.js gradeAgain), then the grader
    run(env, "UPDATE items SET state = 'pending', claim_id = NULL, claimed_until = NULL, attempts = 0 WHERE id = ?", id);
    const c = (await send(env, "/v1/queue/claim", { limit: 5, run_id })).body;
    const g = { why: "A made-up reason.", read_source: true, confidence: 0.8, flags: ["reason:below_materiality"], headline: "A made-up headline", tag: "News", event_type: "policy", band: "reject", score };
    assert.equal((await send(env, "/v1/grades", { claim_id: c.claim_id, run_id, rubric_version: c.rubric_version, model: "syn", grades: [{ ...g, item_id: id }] })).body.accepted, 1);
  };
  { // Raised, graded low again: asked and raised again, with its record new.
    const env = newEnv(), id = story(env, { title: "Made-up drone law" });
    await answer(env, await claim(env), [yes(C(id))]);
    await again(env, id, "run-2");
    assert.equal(cov(env, id).score, 14);
    const c = await claim(env, "run-2"), k = check(env, C(id));
    assert.deepEqual([keysOf(c), k.state, k.act_key, k.raised_grade_id, k.done_at, k.first_grade_id], [[C(id)], "asked", null, null, null, cov(env, id).id]);
    await answer(env, c, [yes(C(id))]);
    assert.deepEqual([cov(env, id).score, cov(env, id).run_id, check(env, C(id)).state], [74, "run-2:last", "raised"]);
  }
  { // Its card fell: another report of the step gets the card. While it waits for the new grade, and when the owner placed it, it still counts.
    const env = newEnv(), id = story(env, { title: "Made-up drone law" });
    await answer(env, await claim(env), [yes(C(id))]);
    await again(env, id, "run-2");
    const b = story(env);
    await answer(env, await claim(env, "run-3"), [no(C(id)), yes(C(b))]);
    assert.deepEqual([cov(env, id).score, cov(env, b).score], [14, 74]);
    for (const how of ["waits", "placed"]) {
      const e = newEnv(), x = story(e);
      await answer(e, await claim(e), [yes(C(x))]);
      if (how === "waits") run(e, "UPDATE items SET state = 'pending' WHERE id = ?", x); else { label(e, x); run(e, "UPDATE items SET grade_id = (SELECT first_grade_id FROM act_checks) WHERE id = ?", x); }
      const y = story(e);
      await answer(e, await claim(e, "run-2"), [yes(C(y))]);
      assert.deepEqual([cov(e, y).score, check(e, C(y)).state], [12, "repeat"], how);
    }
  }
  { // A no is about one grade.
    const env = newEnv(), id = story(env, { title: "Made-up drone law" });
    await answer(env, await claim(env), [no(C(id))]);
    assert.deepEqual((await claim(env, "run-2")).body, NONE);
    await again(env, id, "run-2");
    assert.deepEqual(keysOf(await claim(env, "run-2")), [C(id)]);
  }
});
test("answers sent at the same moment: one card per step, whatever the two reads saw", async () => {
  for (const [make, K, shown] of [[story, C, cov], [auxStory, A, aux]]) {
    const env = newEnv(), a = make(env, { excerpt: OUT_TEXT }), b = make(env, { excerpt: BEGUN_TEXT }), d = make(env, { excerpt: BEGUN_TEXT }), c = await claim(env);
    await Promise.all([answer(env, c, [yes(K(a), OUT)]), answer(env, c, [yes(K(b), BEGUN), yes(K(d), { ...BEGUN, same_as: K(b) })])]);
    const ids = [a, b, d];
    assert.deepEqual(ids.map((x) => shown(env, x).score).sort(), [12, 12, 84]);
    assert.deepEqual(ids.map((x) => check(env, K(x)).state).sort(), ["raised", "repeat", "repeat"]);
  }
});
test("an Auxiliary story hidden behind the same article on Coverage is neither asked about nor listed, and takes no step", async () => {
  const env = newEnv(), hide = (id) => story(env, { role: "rival", nm_rowid: one(env, "SELECT nm_rowid AS n FROM aux_items WHERE id = ?", id).n, score: 20, excerpt: "A made-up twin." });
  const hidden = auxStory(env, { seen: 2 * HOUR }), high = auxStory(env, { score: 75 }), seen = auxStory(env, { seen: HOUR });
  hide(hidden); hide(high);
  const c = await claim(env);
  assert.deepEqual(keysOf(c), [A(seen)]);
  assert.match(c.body.text, /HIGH CARDS on the Auxiliary page, last 60 days \(0\):/);
  await answer(env, c, [yes(A(seen))]);
  assert.deepEqual([aux(env, hidden).score, aux(env, seen).score], [12, 74]);
});
test("another company's grade keeps its time: a brief shows it once, and the newest row of the table is the raise", async () => {
  const { buildBrief } = await import("../worker/src/brief.js"), { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } }), { HEALTH_SQL } = await import("../worker/src/ops-health.js");
  const env = newEnv(), id = story(env, { graded: 3 * HOUR, role: null });
  const o = otherGrade(env, id, T2, 82), at = one(env, "SELECT graded_at FROM grades WHERE id = ?", o).graded_at, mid = ago(5_000);
  const hits = async (from, to) => (JSON.stringify(await buildBrief(env, COVERED, { from, to })).match(/"score":82\b/g) ?? []).length;
  const before = await hits(ago(5 * HOUR), mid);
  assert.ok(before > 0);
  await answer(env, await claim(env), [yes(C(id))]);
  assert.equal(await hits(mid, ago(-MIN)), 0, "not again in the next brief");
  assert.equal(await hits(ago(5 * HOUR), mid), before, "still in the brief of its own time");
  assert.equal(one(env, "SELECT graded_at FROM grades WHERE ticker = ? AND run_id = 'run-1:last'", T2).graded_at, at);
  assert.equal(one(env, HEALTH_SQL.graded).t, cov(env, id).graded_at);
  assert.equal(q(env, "SELECT * FROM grade_stamps WHERE run_id = 'run-1:last'").length, 2, "both rows are in the ledger");
});
test("a label that is taken back leaves the story free: a later run asks again", async () => {
  const env = newEnv(), id = story(env), c = await claim(env), f = label(env, id);
  await answer(env, c, [yes(C(id))]);
  assert.deepEqual([cov(env, id).score, (await claim(env, "run-2")).body.items.length], [12, 0]);
  run(env, "INSERT INTO label_removals (pipeline, feedback_id, item_id, ticker, label, universe_id, removed_at) VALUES ('coverage', ?, ?, ?, 'low', 'u1', ?)", f, id, T, ago(0));
  await answer(env, await claim(env, "run-2"), [yes(C(id))]);
  assert.equal(cov(env, id).score, 74);
});

// --- The lease and the next hour ----------------------------------------------------------------
test("one run asks at a time; an ended lease is asked again, a closed story never, and a story is gone after a day", async () => {
  const env = newEnv(), a = story(env), b = story(env);
  const [c1, c2] = await Promise.all([claim(env, "run-1"), claim(env, "run-2")]);
  assert.deepEqual([c1, c2].map((c) => c.body.items.length).sort(), [0, 2]);
  const has = c1.body.claim_id ? c1 : c2, other = has === c1 ? "run-2" : "run-1";
  story(env);
  assert.deepEqual((await claim(env, other)).body, NONE, "not even a new story, while the other run asks");
  const again = await claim(env, has.body.run_id);
  assert.equal(again.body.items.length, 3, "the same run may ask again");
  assert.equal((await answer(env, has, [no(C(a))])).status, 409, "the earlier hand-out is over");
  await answer(env, again, [no(C(a))]);
  run(env, "UPDATE act_checks SET claimed_until = ? WHERE state = 'asked'", ago(MIN));
  const r = await answer(env, again, [yes(C(b))]);
  assert.deepEqual([r.body.taken, r.body.refused[0].error.startsWith("the time for this check is over")], [0, true]);
  const next = await claim(env, other);
  assert.equal(next.body.items.length, 2);
  assert.ok(!keysOf(next).includes(C(a)), "a no is not asked twice");
  mock.timers.enable({ apis: ["Date"], now: Date.now() + DAY });
  try { assert.deepEqual((await claim(env, "run-4")).body, NONE); } finally { mock.timers.reset(); }
  assert.equal(cov(env, b).score, 12);
});

// --- After the raise ----------------------------------------------------------------------------
async function alertEnv() {
  const { b64uEncode } = await import("../worker/src/push-routes.js"), { clearVapidCache } = await import("../worker/src/webpush.js"), s = crypto.subtle;
  clearVapidCache();
  const kp = await s.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]), ua = await s.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const env = newEnv({ PUSH_ENABLED: "1", VAPID_PUBLIC_KEY: b64uEncode(await s.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await s.exportKey("jwk", kp.privateKey)).d, VAPID_SUBJECT: "https://zenith.example.com/" });
  run(env, "INSERT INTO push_subs (actor, endpoint, p256dh, auth, platform, created_at) VALUES ('user:owner', 'https://fcm.googleapis.com/fcm/send/synthetic-last-check', ?, ?, 'google', ?)", b64uEncode(new Uint8Array(await s.exportKey("raw", ua.publicKey))),
    b64uEncode(crypto.getRandomValues(new Uint8Array(16))), ago(DAY));
  return env;
}
test("a raised card rings once, by the alert path of every grade; one that rang already does not ring again", async () => {
  const real = globalThis.fetch, sent = [], quiet = ["log", "warn", "error"].map((m) => mock.method(console, m, () => {}));
  globalThis.fetch = async (u) => { sent.push(String(u)); return new Response(null, { status: 201 }); };
  try {
    for (const rang of [false, true]) {
      const env = await alertEnv(), id = story(env, { role: null }), set = (k, v) => run(env, "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", k, String(v));
      for (const [k, v] of [["push_c_item", id], ["push_a_item", 0], ["push_c_grade", cov(env, id).id], ["push_a_grade", 0], ["push_seen_at", ago(MIN)], ["push_c_rel", `${ago(MIN)}|${"0".repeat(19)}`], ["push_a_rel", `${ago(MIN)}|${"0".repeat(19)}`]]) set(k, v);
      const c = await claim(env);
      sent.length = 0;
      if (rang) {
        const cols = q(env, "PRAGMA table_info(push_alerts)").filter((x) => x.notnull && x.dflt_value == null && !x.pk).map((x) => x.name);
        const val = { category: "coverage_foryou", pipeline: "coverage", item_id: id, status: "sent", kind: "foryou", created_at: ago(HOUR), at: ago(HOUR), title: "x", body: "x", url: "/p", tag: "x", payload: "{}" };
        run(env, `INSERT INTO push_alerts (${[...new Set(["category", "item_id", "status", ...cols])].join(", ")}) VALUES (${[...new Set(["category", "item_id", "status", ...cols])].map(() => "?").join(", ")})`, ...[...new Set(["category", "item_id", "status", ...cols])].map((k) => val[k] ?? "x"));
      }
      await answer(env, c, [yes(C(id))]);
      assert.equal(cov(env, id).score, 74);
      assert.equal(sent.length, rang ? 0 : 1, `rang before: ${rang}`);
      const waits = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Math.floor(Date.now() / (5 * MIN)) * 5 * MIN }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
      assert.equal(sent.filter((u) => u.includes("fcm")).length, rang ? 0 : 1, "nor on the next tick");
    }
  } finally { globalThis.fetch = real; for (const s of quiet) s.mock.restore(); }
});
test("a story in For You and an earlier one under it, of one step: no second ring and one card", async () => {
  const real = globalThis.fetch, quiet = ["log", "warn", "error"].map((m) => mock.method(console, m, () => {}));
  let rings = 0;
  globalThis.fetch = async (u) => { if (String(u).includes("fcm")) rings += 1; return new Response(null, { status: 201 }); };
  const tick = async (env) => { const waits = []; await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Math.floor(Date.now() / (5 * MIN)) * 5 * MIN }, env, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
  try {
    for (const [make, K, shown, more] of [[story, C, cov, { role: null }], [auxStory, A, aux, {}]]) {
      const env = await alertEnv(), set = (k, v) => run(env, "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", k, String(v));
      for (const [k, v] of [["push_c_item", 0], ["push_a_item", 0], ["push_c_grade", 0], ["push_a_grade", 0], ["push_seen_at", ago(MIN)], ["push_c_rel", `${ago(MIN)}|${"0".repeat(19)}`], ["push_a_rel", `${ago(MIN)}|${"0".repeat(19)}`]]) set(k, v);
      const low = make(env, { seen: 3 * HOUR, ...more }), high = make(env, { seen: 2 * HOUR, score: 65, ...more });
      rings = 0;
      await tick(env);
      const before = rings;
      assert.ok(before > 0, "the 65 rang");
      await answer(env, await claim(env), [yes(K(low)), yes(K(high), { same_as: K(low) })]);
      await tick(env); await tick(env);
      assert.deepEqual([rings, shown(env, low).score, shown(env, high).score], [before, 12, 74]);
    }
  } finally { globalThis.fetch = real; for (const s of quiet) s.mock.restore(); }
});
test("the daily checks say the same with a raise as without one, and the last check is no run of its own", async () => {
  const at = Date.UTC(2026, 0, 6, 15), results = [];
  for (const raise of [false, true]) {
    mock.timers.enable({ apis: ["Date"], now: at });
    let env, runs;
    try {
      env = newEnv();
      const id = story(env, { pending: true, title: "Made-up drone law", why: "" }), a = auxStory(env, { pending: true });
      const c = (await send(env, "/v1/queue/claim", { limit: 5, run_id: "run-1" })).body;
      const g = { why: "A made-up reason.", read_source: true, confidence: 0.8, flags: ["reason:below_materiality"], headline: "A made-up headline", tag: "News", event_type: "policy", band: "reject", score: 14 };
      assert.equal((await send(env, "/v1/grades", { claim_id: c.claim_id, run_id: "run-1", rubric_version: c.rubric_version, model: "syn", grades: [{ ...g, item_id: id }] })).body.accepted, 1);
      const x = (await send(env, "/v1/aux/claim", { limit: 5, run_id: "run-1" })).body;
      const ok = await send(env, "/v1/aux/grades", { claim_id: x.claim_id, run_id: "run-1", rubric_version: x.rubric_version, model: "syn", grades: [{ ...g, item_id: a, entity: "Synthco", reads_through: [], flags: ["reason:noise"] }] });
      assert.equal(ok.body.accepted, 1, ok.text);
      if (raise) {
        const l = await claim(env);
        assert.deepEqual((await answer(env, l, [yes(C(id)), yes(A(a))])).body.taken, 2);
        assert.deepEqual([cov(env, id).score, aux(env, a).score], [74, 74]);
      }
      runs = q(env, TILE_SQL.runs, ago(DAY), ago(-DAY), "u1");
    } finally { mock.timers.reset(); }
    const day = await runChecks(env, { now: at + 10 * HOUR, day: "2026-01-06" });
    results.push({ runs, status: Object.fromEntries(day.rows.map((r) => [r.check_id, r.status])) });
  }
  assert.deepEqual(results[1].runs.map((r) => [r.run_id, r.items]), [["run-1", 2]]);
  assert.deepEqual(results[1].runs, results[0].runs);
  assert.deepEqual(results[1].status, results[0].status);
});
test("the reads start from an index, not from a walk of all grades", () => {
  const env = newEnv();
  for (const p of ["coverage", "aux"]) {
    const sql = M.actSql(p, true, IN), plan = (s, ...a) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${s}`).all(...a).map((r) => r.detail);
    for (const [k, args] of [["asked", ["a", "b", "c", "d", 70]], ["high", ["a", 70]], ["now", ["k"]]]) {
      const walks = plan(sql[k], ...args).filter((d) => /^SCAN (i|g|k|items|grades|aux_items|aux_grades)\b/.test(d));
      assert.deepEqual(walks, [], `${p} ${k}`);
    }
  }
});
