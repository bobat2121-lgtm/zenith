// Two copies of Zenith keep to themselves. Two made-up copies, a00 and a99, each a real build with its own Worker and
// databases, share one feed, one pool and one company (TST). Nothing that a person or a grader does in one changes a row
// of the other or can be read there, and a copy wired to anything of the other's refuses. Each way of looking is also
// turned on a pair that is broken on purpose, where it must find something. Made-up data only.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SQL as FEED_SQL } from "../feed/src/pull.js";
import { main as liveMain, PAGES, READS, isolationLive, said } from "../scripts/copy/isolation-live.mjs";
import { openCopy } from "../scripts/copy/common.mjs";
import { backup } from "../scripts/copy/backup.mjs";
import { restore } from "../scripts/copy/restore.mjs";
import { schemaOf, writeLoad } from "../scripts/copy/pair.mjs";
import { WORKERS, dropTemp, editJson, loadBuilt, opsIn, tempDir } from "./helpers/copies.js";
import { pairCloud, redeployOn } from "./helpers/pair.js";
import { addRow } from "./helpers/feed.js";
import {
  COPIES, OWN, SHARED_TITLE, act, addNews, buildPair, changedTables, codeFor, crossed, day, feedRowsOf, freshWorker, gradeAll, issue, itemOf, keyOf, label, look, makePair, mark, marksIn, missing, notRefused,
  otherOf, pushesOf, runCopy, settle, signIn, snapshot, tableNames, tokensOf,
} from "./helpers/isolation.js";
import { summaryDay, w as earningsWord, wordsOf } from "./helpers/earnings-copies.js";
import { POOL_SQL, poolDb, realPoolSql } from "./stubs/pool.js";


after(dropTemp);
let built, pair;
const changedBy = { a00: null, a99: null };
before(async () => {
  built = await buildPair();
  pair = await makePair(built, { env: Object.fromEntries(COPIES.map((c) => [c, { ASK_EXTEND: "on", EARNINGS: "summarize" }])) });
  for (const copy of COPIES) await settle(pair[copy], pair);
  addNews(pair);
  // One copy's whole day, then the other's, each watched from the other side.
  for (const copy of COPIES) {
    const other = otherOf(copy), was = snapshot(pair[other].dbs), feed = feedRowsOf(pair, other);
    await day(pair[copy], pair);
    await summaryDay(pair[copy], pair);
    changedBy[copy] = [...changedTables(was, snapshot(pair[other].dbs)), ...(feedRowsOf(pair, other) === feed ? [] : ["the feed's rows"])];
  }
});
// Two running copies that both hold the news, graded.
async function freshPair() {
  const p = await makePair(built);
  for (const copy of COPIES) await settle(p[copy], p);
  addNews(p);
  for (const copy of COPIES) { await p[copy].tick(); await p[copy].tick(); assert.deepEqual((await gradeAll(p[copy])).rejected, []); }
  return p;
}

// Every table of a copy. A new table belongs in one of these lists: written, when the day above puts a row in it, or not
// written, with what does. All of them are compared and searched, whichever list they are in.
const WRITTEN = ["core.added_sources", "core.ask_events", "core.ask_extend", "core.ask_requests", "core.ask_tested", "core.ask_texts", "core.ask_words", "core.audit_log", "core.aux_feedback", "core.aux_grades", "core.aux_items", "core.claim_inputs", "core.copy_identity",
  "core.earnings_actions", "core.earnings_candidates", "core.earnings_claims", "core.earnings_event_items", "core.earnings_events", "core.earnings_fires", "core.earnings_state", "core.earnings_summaries",
  "core.earnings_texts", "core.earnings_watch", "core.feedback",
  "core.grade_stamps", "core.grader_reads", "core.grades", "core.items", "core.kept_rules", "core.label_removals", "core.ledger_texts", "core.meta", "core.portal_codes", "core.portal_tries", "core.portal_views",
  "core.push_alert_sends", "core.push_alerts", "core.push_prefs", "core.push_subs", "core.push_tests", "core.rule_manifests", "core.rule_reads", "core.run_facts", "core.runs", "core.source_holders", "core.source_prefs", "core.universes",
  "mirror.copy_identity", "mirror.items", "mirror.mirror_meta", "mirror.mirror_sources", "mirror.source_state"];
const NOT_WRITTEN = {
  "off in a copy": ["act_checks", "again_grades", "card_lines", "compare_alerts", "compare_arms", "compare_checks", "compare_live", "compare_seen", "compare_watches", "earnings_hosts", "entity_map", "expansion_candidates",
    "grade_checks", "grader_fires", "ground_submits", "item_entities", "more_reads", "past_grade_serves", "portal_pairings", "recommendations", "deliveries", "reports", "feed_probes"].map((t) => `core.${t}`),
  "an administrator's routes": ["answer_key", "entities", "entity_edges", "entity_ids", "golden_docs", "golden_items", "item_noise", "lesson_arms", "logos", "raise_examples", "recall_events",
    "registry_overrides", "registry_snapshots", "replay_checks", "replay_grade_prints", "replay_grades", "replay_ground_arms", "replay_ground_items", "replay_items", "replay_prints", "replay_queue",
    "replay_run_versions", "replay_runs", "replays", "rubric_packs", "universe_entities"].map((t) => `core.${t}`),
  "other crons, longer texts or odd news": ["brief_days", "doc_cuts", "doc_texts", "grade_events", "grade_full_whys", "grade_submissions", "grader_texts", "incidents", "intake_unrouted", "ledger_checks",
    "push_events", "push_sends", "push_watch", "recall_filings", "recall_samples", "sec_seed_done", "sec_subsidiaries", "skip_triage"].map((t) => `core.${t}`),
  "the main Zenith's collector": ["edgar_latest_matches", "item_matches", "ops_alerts", "register_state", "series_points", "site_structure_changes", "source_diagnostics", "universe_managed_config",
    "universe_managed_health"].map((t) => `mirror.${t}`),
};

test("every table is on the list, and the day writes to every table it should", () => {
  const listed = [...WRITTEN, ...Object.values(NOT_WRITTEN).flat()].sort();
  assert.equal(new Set(listed).size, listed.length, "a table is listed once");
  for (const copy of COPIES) {
    const now = snapshot(pair[copy].dbs);
    assert.deepEqual(Object.keys(now).sort(), listed, "a new table: put it in WRITTEN or NOT_WRITTEN");
    assert.deepEqual(WRITTEN.filter((t) => now[t] === "[]"), [], copy);
  }
  assert.equal(tableNames(pair.a00.dbs.DB).length + tableNames(pair.a00.dbs.NEWS).length, listed.length);
});

test("proof 1: a whole day in one copy changes no row of the other, nor its rows in the feed", () => {
  assert.deepEqual(changedBy, { a00: [], a99: [] });
});

test("proof 2: no word of one copy is in the other's tables, pages, answers, alerts, feed answers or log", async () => {
  for (const copy of COPIES) {
    assert.deepEqual(await missing(pair, pair[copy]), [], `${copy} holds each of its own words, so the search can find one`);
    assert.deepEqual(await crossed(pair, pair[copy]), [], copy);
    // The words of the earnings cards, which hold letters only: a digit in a card is a figure.
    const { heard } = pair[copy], said = heard.answers.map((a) => a.text).join("\n");
    for (const place of ["card", "note", "paste"]) assert.ok(said.includes(earningsWord(copy, place)), `${copy} shows its own ${place}`);
    assert.deepEqual(wordsOf(otherOf(copy), [said, JSON.stringify(snapshot(pair[copy].dbs)), ...heard.lines, ...heard.sent.map((x) => `${x.url} ${typeof x.body === "string" ? x.body : ""}`)].join("\n")), [], copy);
    assert.deepEqual(wordsOf(copy, heard.lines.join("\n")), [], "and no log line holds its own");
    const pushes = await pushesOf(pair, pair[copy]);
    assert.ok(pushes.length >= 5 && pushes.every((p) => p.to === copy), `${copy}: its alerts go to its own phone`);
    assert.ok(pushes.some((p) => p.payload.body.includes(mark(copy, "headline"))), "and carry its own headline");
    const pages = await look(pair[copy]);
    assert.ok(pages.filter((p) => p.status === 200).length > 45, "the look reaches the pages and routes");
    assert.deepEqual(pages.filter((p) => p.status >= 500).map((p) => p.path), []);
  }
  // The pool's owner learns the source, never who asked.
  assert.equal(pair.asked.calls.length, 4);
  assert.ok(pair.asked.calls.every((s) => !("copy" in s) && !("terms" in s)));
  assert.deepEqual(pair.feed.DB.rows("SELECT copy_id, request_id, result FROM proposals ORDER BY copy_id, request_id").map((r) => ({ ...r })),
    COPIES.flatMap((copy_id) => [1, 201].map((request_id) => ({ copy_id, request_id, result: "available" }))));
  // Both found the same source for the same article. Each has its own words for it, and neither learns of the other.
  const [a, b] = COPIES.map((copy) => pair[copy].dbs.DB.rows("SELECT source_key, state FROM added_sources").map((r) => ({ ...r })));
  assert.deepEqual([a.length, a], [1, b]);
});

// What an answer says, without its clock times.
const plain = (text) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T").replace(/"(?:age|age_min|minutes|hours)":\d+/g, "");
const COUNTS = ["/v1/feed?limit=200", "/v1/feed?limit=200&mode=latest", "/v1/aux/feed?limit=200", "/v1/stats", "/v1/labels", "/v1/aux/labels", "/v1/calibration", "/v1/source-prefs", "/v1/source-yield",
  "/v1/company?ticker=TST", "/v1/search?q=Testco", "/v1/archive", "/v1/left-out", "/v1/ask", "/v1/item?kind=coverage&id=1"];
const states = async (c) => {
  const out = {};
  for (const path of COUNTS) { const r = await c.fetch(path, { token: c.env.ADMIN_TOKEN }); assert.equal(r.status, 200, path); out[path] = plain(r.text); }
  const page = await c.fetch("/p/coverage", { cookie: c.cookie });
  out.order = [...page.text.matchAll(/<article class="card" id="i(\d+)"[\s\S]*?<span class="n">(\d+)/g)].map((m) => `${m[1]}:${m[2]}`).join(); // the cards in order, with their scores
  return out;
};

test("proof 3: the shared article has two grades, and a label or a mute in one copy moves nothing in the other", async () => {
  const p = await freshPair();
  const grade = (copy) => ({ ...p[copy].dbs.DB.rows("SELECT g.score, g.why FROM items i JOIN grades g ON g.id = i.grade_id WHERE i.title = ?", SHARED_TITLE)[0] });
  assert.deepEqual([grade("a00").score, grade("a99").score], [92, 71]);
  assert.notEqual(grade("a00").why, grade("a99").why);
  for (const copy of COPIES) {
    const c = p[copy], other = p[otherOf(copy)];
    const was = await states(other), own = await states(c);
    assert.equal(was.order.split(",").length, 2, "the page lists both articles");
    await label(c);
    await c.call("/v1/source-prefs", "APP", { source_key: keyOf(c.built, "example_kites"), action: "mute", note: mark(copy, "mute") });
    assert.deepEqual(await states(other), was, `${copy} changed an answer of the other`);
    const now = await states(c);
    for (const path of ["/v1/labels", "/v1/stats", "/v1/source-prefs", "/v1/item?kind=coverage&id=1"]) assert.notEqual(now[path], own[path], `its own ${path} does change`);
    if (copy === "a00") { // muted in a00 only: the next article of that source still reaches a99
      addRow(p.feed, keyOf(c.built, "example_kites"), { title: "Example Kites opens a shop" });
      for (const x of COPIES) await p[x].tick();
      const state = (x) => p[x].dbs.DB.rows("SELECT state, skip_reason FROM aux_items WHERE title = 'Example Kites opens a shop'").map((r) => ({ ...r }))[0];
      assert.equal(state("a00")?.skip_reason, "muted_source");
      assert.deepEqual(state("a99"), { state: "pending", skip_reason: null });
    }
  }
});

// --- Wrong wiring -------------------------------------------------------------------------------------------------------------
// A copy's Worker with something of the other copy's. Each has databases of its own, filled, so that a write shows.
const WIRINGS = {
  "the other's core database": { reason: "core_db", env: (own, other) => ({ ...own, DB: other.DB }) },
  "the other's mirror": { reason: "mirror_db", env: (own, other) => ({ ...own, NEWS: other.NEWS }) },
  "both of the other's databases": { reason: "core_db", env: (own, other) => ({ ...own, DB: other.DB, NEWS: other.NEWS }) },
  "its two databases the wrong way round": { reason: "core_db", env: (own) => ({ ...own, DB: own.NEWS, NEWS: own.DB }) },
  "the other's build": { reason: "build", env: (own) => own, build: (copy) => otherOf(copy) },
  "the other's name": { reason: "build", env: (own, other) => ({ ...own, COPY_ID: other.COPY_ID }) },
};
async function wired(p, copy, { env, build = (c) => c }, { guarded = true } = {}) {
  const other = otherOf(copy), b = p.built[build(copy)], loaded = await loadBuilt(b.dir);
  const c = await runCopy({ ...b, copy }, env(p[copy].env, p[other].env), { loaded, worker: await freshWorker(loaded.imp, { guarded }) });
  return { c, watched: COPIES.map((x) => p[x].dbs) };
}

test("wrong wiring: a copy with a database, a mirror, a build or a name of the other answers nothing, ticks nothing and writes nothing", async () => {
  const p = await freshPair();
  // Something is waiting, so that a tick that should not run would have work.
  for (const copy of COPIES) addRow(p.feed, keyOf(built[copy], "testco", "edgar"), { title: `Testco Holdings news for ${copy}` });
  for (const copy of COPIES) {
    for (const [what, w] of Object.entries(WIRINGS)) {
      const { c, watched } = await wired(p, copy, w);
      assert.deepEqual(await notRefused(c, w.reason, watched), [], `${copy} with ${what}`);
    }
  }
  // And the right wiring, looked at the same way, does answer and take the news in.
  const right = await wired(p, "a00", { env: (own) => own });
  const found = await notRefused(right.c, "none", right.watched);
  assert.ok(found.includes("/v1/stats gave 200") && found.includes("changed core.items"), found.join("; "));
});

test("wrong wiring: with the guard left out, the same look finds each of these", async () => {
  for (const [what, w] of Object.entries(WIRINGS)) {
    const p = await freshPair();
    addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings news" });
    const { c, watched } = await wired(p, "a00", w, { guarded: false });
    const found = await notRefused(c, w.reason, watched);
    assert.ok(found.length >= 2, `${what}: ${found.join("; ")}`);
    if (what.includes("other's core")) assert.ok(found.some((f) => f.startsWith("changed core.")), found.join("; "));
  }
});

// A pair that backup.mjs saved and restore.mjs put back (test/copy-pair.test.js has the rest of it).
const restoring = async (p, copy, from = copy) => {
  const parent = opsIn(tempDir()), made = {};
  for (const x of COPIES) {
    cpSync(built[x].folder, join(parent, x), { recursive: true });
    const b = { ...built[x], folder: join(parent, x), opened: openCopy({ copy: x, folder: join(parent, x) }) };
    made[x] = { b, cloud: pairCloud({ ...p[x], built: b }) };
    p[x].dbs.DB.exec("UPDATE runs SET last_seen_at = '2025-12-31T00:00:00.000Z'"); // no grader is at work
  }
  const at = Date.now() - 60_000, name = backup(made[from].b.opened, made[from].cloud.io(), { now: at });
  if (from !== copy) cpSync(join(parent, from, "backups"), join(parent, copy, "backups"), { recursive: true });
  return { ...made[copy], name, dir: join(parent, copy, "backups", name) };
};

test("a restored pair of the other copy: the script refuses it, and a copy that runs on one all the same answers nothing and writes nothing", async () => {
  for (const copy of COPIES) {
    const p = await freshPair(), other = otherOf(copy);
    const { b, cloud, name, dir } = await restoring(p, copy, other);
    const was = snapshot(p[copy].dbs);
    await assert.rejects(restore(b.opened, cloud.io(), { pair: name, ...redeployOn(cloud) }), new RegExp(`a backup of ${other}, not of ${copy}`));
    editJson(join(dir, "pair.json"), (j) => { j.copy = copy; });
    await assert.rejects(restore(b.opened, cloud.io(), { pair: name, ...redeployOn(cloud) }), new RegExp(`the core file is ${other}'s, not ${copy}'s`));
    assert.deepEqual(changedTables(was, snapshot(p[copy].dbs)), []);
    // Loaded by hand, past every check, into this copy's own databases.
    for (const [kind, db] of [["core", p[other].dbs.DB], ["mirror", p[other].dbs.NEWS]]) {
      const mine = kind === "core" ? p[copy].dbs.DB : p[copy].dbs.NEWS, file = join(dir, `${kind}.sql`);
      writeLoad(file, db.db, { there: schemaOf(mine.db) });
      mine.exec(readFileSync(file, "utf8"));
    }
    addRow(p.feed, keyOf(built[copy], "testco", "edgar"), { title: "Testco Holdings news" });
    const { c, watched } = await wired(p, copy, { env: (own) => own });
    assert.deepEqual(await notRefused(c, "core_db", watched), [], copy);
  }
});

test("a copy on its own restored pair: nothing of the other is in it, the other is untouched, and the next article comes once", async () => {
  const p = await freshPair();
  for (const copy of COPIES) await act(p[copy], p);
  const { b, cloud, name } = await restoring(p, "a00"), other = snapshot(p.a99.dbs), feed = feedRowsOf(p, "a99");
  // One article that came after the backup and is gone with the restore, and one that comes after it.
  const add = (title) => addRow(p.feed, keyOf(built.a00, OWN.a00.entity), { title });
  add("Samplex Systems ships its second unit");
  await p.a00.tick();
  await restore(b.opened, cloud.io(), { pair: name, ...redeployOn(cloud) });
  add("Samplex Systems ships its third unit");
  await p.a00.tick(); await p.a00.tick();
  for (const n of ["second", "third"]) assert.equal(p.a00.dbs.DB.rows("SELECT COUNT(*) AS n FROM items WHERE title = ?", `Samplex Systems ships its ${n} unit`)[0].n, 1, n);
  assert.deepEqual(changedTables(other, snapshot(p.a99.dbs)), []);
  assert.equal(feedRowsOf(p, "a99"), feed);
  await look(p.a00);
  assert.deepEqual(await crossed(p, p.a00), []);
  assert.deepEqual(await missing(p, p.a00), [], "and its own words are all back");
});

test("wrong keys: no token, session or one-time code of one copy opens the other, and nothing is written", async () => {
  const p = await freshPair();
  for (const copy of COPIES) {
    const c = p[copy], other = p[otherOf(copy)];
    const code = codeFor(other.copy, 2);
    await issue(other, "computer", code);
    const was = COPIES.map((x) => snapshot(p[x].dbs));
    const changed = () => COPIES.flatMap((x, i) => changedTables(was[i], snapshot(p[x].dbs)).map((t) => `${x} ${t}`));
    const { ALLOW } = await c.imp("index.js");
    for (const [name, token] of Object.entries(tokensOf(other.copy))) {
      assert.notEqual(token, c.env[name]);
      for (const route of Object.keys(ALLOW)) {
        const [method, path] = route.split(" ");
        const r = await c.fetch(path, { token, ...(method === "POST" ? { body: { item_id: 1, label: "high" } } : {}) });
        assert.equal(r.status, 401, `${copy} ${route} with the other's ${name}`);
      }
    }
    for (const path of ["/p/today", "/p/coverage", "/p/item?kind=coverage&id=1"]) {
      const r = await c.fetch(path, { cookie: other.cookie });
      assert.ok([302, 303].includes(r.status) && /\/p\/login/.test(r.headers.get("location")), `${path} gave ${r.status}`);
    }
    for (const path of ["/p/api/ask", "/p/api/feedback", "/p/api/push/test"]) assert.ok([401, 403].includes((await c.fetch(path, { cookie: other.cookie, body: { kind: "list", input: "x" } })).status), path);
    assert.deepEqual(changed(), [], "a token or a session of the other");
    assert.equal(await signIn(c, { code }), null, "a one-time code of the other");
    assert.equal(await signIn(c, { token: other.env.APP_TOKEN }), null, "an app token of the other");
    assert.deepEqual(changed(), [`${copy} core.portal_tries`], "only the copy's own count of wrong tries moves");
    assert.ok(await signIn(other, { code }), "the code still works where it was made");
  }
});

test("wrong keys: the feed answers nothing to a copy with the other's token or name, and the tick takes nothing in", async () => {
  const p = await freshPair();
  const item = addRow(p.feed, keyOf(built.a00, "testco", "edgar"), { title: "Testco Holdings news" });
  const mine = p.a00.env, theirs = p.a99.env, rows = () => p.a00.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items")[0].n;
  for (const [what, over, word] of [
    ["the other's token", { FEED_TOKEN: theirs.FEED_TOKEN }, "refused"],
    ["the other's connection", { FEED: theirs.FEED }, "refused"],
    ["both", { FEED: theirs.FEED, FEED_TOKEN: theirs.FEED_TOKEN }, "bad_answer"],
  ]) {
    const loaded = await loadBuilt(built.a00.dir), n = rows();
    const c = await runCopy(built.a00, { ...mine, ...over }, { loaded, worker: await freshWorker(loaded.imp) });
    const was = snapshot(p.a99.dbs), feed = feedRowsOf(p, "a99");
    await c.tick();
    assert.equal(rows(), n, what);
    assert.match(c.dbs.NEWS.rows("SELECT value FROM mirror_meta WHERE key = 'feed_last_error'")[0].value, new RegExp(` ${word}$`), what);
    assert.deepEqual([changedTables(was, snapshot(p.a99.dbs)), feedRowsOf(p, "a99") === feed], [[], true], what);
    if (word === "refused") assert.equal(await c.env.FEED.propose({ token: c.env.FEED_TOKEN, request_id: 9, source: {} }), null, what);
  }
  await p.a00.tick();
  assert.equal(p.a00.dbs.NEWS.rows("SELECT COUNT(*) AS n FROM items WHERE pool_id = ?", item)[0].n, 1, "its own token and connection do");
});

test("wrong keys: the alarm checker's door answers one copy's token and name only, says nothing anyone wrote, and opens for no mix of the two", async () => {
  for (const copy of COPIES) {
    const c = pair[copy], other = pair[otherOf(copy)];
    const was = COPIES.map((x) => snapshot(pair[x].dbs));
    const { OpsEntry } = await c.imp("main.js"), { opsHealth } = await c.imp("ops-health.js");
    const { makeGuard } = await c.imp("copy-guard.js"), { BUILD_COPY_ID } = await c.imp("copy-id.generated.js");
    const door = (env, name) => new OpsEntry({ props: { client: "zenith-ops", copy: name } }, env);
    const line = { copy: other.copy, kind: "grading_stalled", state: "open", n: 1, minutes: 60 };
    const right = await door(c.env, copy).health({ token: c.env.OPS_TOKEN });
    assert.equal(right.copy, copy);
    assert.ok(right.sources.followed > 0 && right.grading.coverage.graded_at);
    for (const x of COPIES) assert.deepEqual(marksIn(x, JSON.stringify(right)), []);
    for (const [env, name, token] of [[c.env, copy, other.env.OPS_TOKEN], [c.env, other.copy, c.env.OPS_TOKEN], [c.env, other.copy, other.env.OPS_TOKEN]]) {
      assert.equal(await door(env, name).health({ token }), null);
      assert.equal(await door(env, name).alert({ token, id: 1, lines: [{ ...line, copy }] }), null);
    }
    assert.equal(await door(c.env, copy).alert({ token: c.env.OPS_TOKEN, id: 1, lines: [line] }), null, "an alarm about the other");
    // A guard that has not answered yet, on a database or a mirror of the other.
    for (const over of [{ DB: other.env.DB }, { NEWS: other.env.NEWS }]) {
      assert.equal(await opsHealth({ ...c.env, ...over }, { client: "zenith-ops", copy }, { token: c.env.OPS_TOKEN }, { guard: makeGuard(BUILD_COPY_ID).copyGuard }), null);
    }
    assert.deepEqual(COPIES.map((x, i) => changedTables(was[i], snapshot(pair[x].dbs))), [[], []]);
  }
});

// --- The looks above can fail --------------------------------------------------------------------------------------------------
test("a feed that does not ask who is calling is found", async () => {
  const right = FEED_SQL.subs;
  try {
    FEED_SQL.subs = right.replace("copy_id = ?1 AND status != 'removed'", "?1 IS NOT NULL AND status != 'removed' GROUP BY source_key");
    assert.notEqual(FEED_SQL.subs, right);
    const p = await freshPair();
    for (const copy of COPIES) {
      const found = await crossed(p, p[copy]);
      assert.ok(found.includes("feed answer: a source it does not follow") && found.includes("mirror: a source it does not follow"), found.join("; "));
    }
  } finally { FEED_SQL.subs = right; }
});

test("a planted word and a planted row are found", async () => {
  const p = await freshPair(), c = p.a99, was = snapshot(c.dbs);
  assert.deepEqual(await crossed(p, c), []);
  c.dbs.DB.exec(`INSERT INTO source_prefs (source_key, action, note, updated_at) VALUES ('planted', 'mute', '${mark("a00", "mute")}', '2026-12-15T12:00:00.000Z')`);
  assert.deepEqual(await crossed(p, c), [`core.source_prefs: ${mark("a00", "mute")}`]);
  assert.deepEqual(changedTables(was, snapshot(c.dbs)), ["core.source_prefs"]);
  await look(c);
  assert.ok((await crossed(p, c)).some((f) => f === `/v1/source-prefs: ${mark("a00", "mute")}`), "and in the answers");
  p.a99.heard.sent.push({ url: p.phones.a00.endpoint, body: p.a00.heard.sent.find((s) => s.url === p.phones.a00.endpoint).body });
  assert.ok((await crossed(p, c)).includes("push: sent to a00"));
  assert.deepEqual(marksIn("a00", "mka00label mka99label mka00label"), ["mka00label"]);
});

test("the pool's own schema has the stand-in's columns", { skip: realPoolSql() ? false : "this news-monitor checkout has no pool schema" }, () => {
  const columns = (db, t) => db.rows(`PRAGMA table_info(${t})`).map((c) => `${c.name} ${c.type} ${c.notnull} ${c.pk}`);
  const real = poolDb(), stub = poolDb(POOL_SQL);
  for (const t of tableNames(stub)) assert.deepEqual(columns(real, t), columns(stub, t), t);
});

// --- The live check, run here against the two running copies -----------------------------------------------------------------------
const sideOf = (p, copy) => ({ copy, worker: WORKERS[copy], origin: p[copy].origin, secrets: tokensOf(copy), tickers: copy === "a00" ? ["TST", "TSX"] : ["TSO", "TST"],
  keys: JSON.parse(readFileSync(join(built[copy].folder, "out", "subscriptions.json"), "utf8")).map((s) => s.source_key) });
// The network between the check and the two copies. seen: what it was sent; change(url, init): an answer instead of theirs.
function network(p, change = () => null) {
  const seen = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url), c = COPIES.map((x) => p[x]).find((x) => x.origin === u.origin);
    seen.push({ url: String(url), auth: init.headers?.authorization ?? null });
    const changed = await change(u, init, c);
    if (changed) return changed;
    const r = await c.fetch(u.pathname + u.search, { method: init.method ?? "GET", headers: init.headers ?? {}, ...(init.method === "POST" && !/urlencoded/.test(init.headers["content-type"]) ? { body: JSON.parse(init.body) } : {}),
      ...(/urlencoded/.test(init.headers?.["content-type"] ?? "") ? { form: Object.fromEntries(new URLSearchParams(init.body)) } : {}) });
    return new Response([204, 303, 304].includes(r.status) ? null : r.text, { status: r.status, headers: r.headers });
  };
  return { seen, fetch };
}
const live = (p, over = {}, net = network(p)) => isolationLive({ first: sideOf(p, "a00"), second: sideOf(p, "a99"), fetch: net.fetch, sleep: async () => { for (const x of COPIES) await p[x].tick(); }, ...over });
const failedOf = (r) => r.results.filter((x) => !x.ok).map((x) => x.name);

test("the live check: passes on two right copies, and asks every read the Worker has", async () => {
  const p = await makePair(built);
  for (const copy of COPIES) await p[copy].tick();
  assert.deepEqual(failedOf(await live(p)), ["an article that both copies have", "a00 has an article from a source that a99 does not follow", "a99 has an article from a source that a00 does not follow",
    "a00 has an auxiliary article"], "what is not there yet is a failure");
  for (const copy of COPIES) assert.equal(p[copy].dbs.DB.rows("SELECT * FROM grades").length, 0, "and nothing is written then");
  addNews(p);
  for (const copy of COPIES) await p[copy].tick();
  const r = await live(p);
  assert.deepEqual(r.results.filter((x) => !x.ok), []);
  assert.equal(r.passed, 20);
  const left = (copy) => ["grades", "feedback", "aux_grades", "aux_feedback"].map((t) => p[copy].dbs.DB.rows(`SELECT * FROM ${t}`).length);
  assert.deepEqual([left("a00"), left("a99")], [[1, 1, 1, 1], [1, 1, 0, 0]]);
  const { ALLOW } = await p.a00.imp("index.js"), { ROUTES } = await p.a00.imp("portal.js");
  const bare = (list) => [...new Set(list.map((x) => x.split("?")[0]))].sort();
  assert.deepEqual(bare(READS), [...Object.keys(ALLOW).filter((x) => x.startsWith("GET ")).map((x) => x.slice(4)), "/v1/rubric/aux"].sort(), "a new read belongs in READS");
  assert.deepEqual(bare(PAGES), ROUTES.filter((x) => x.method === "GET" && x.view && !["recs", "earnings"].includes(x.view)).map((x) => x.path.replace(":ticker", "{ticker}")).sort(), "a new page belongs in PAGES");
});

test("the live check: fails on a word or an article that crossed, either way, a changed grade and a token that is taken; sends no token to a stranger", async () => {
  const p = await makePair(built);
  addNews(p);
  for (const copy of COPIES) await p[copy].tick();
  const words = ["isolationplantedfirst", "isolationplantedother"];
  const plant = (copy, note) => p[copy].dbs.DB.exec(`INSERT INTO source_prefs (source_key, action, note, updated_at) VALUES ('planted', 'mute', '${note}', '2026-12-15T12:00:00.000Z') ON CONFLICT DO UPDATE SET note = excluded.note`);
  for (const [copy, word, other] of [["a99", words[0], "a00"], ["a00", words[1], "a99"]]) {
    const leak = await live(p, { words, sleep: async () => plant(copy, word) });
    assert.deepEqual(failedOf(leak), [`no answer of ${copy} holds the word of ${other}`]);
    plant(copy, "");
    // The other's own article, as a row of its news table and nothing else.
    const { url, title, source_key } = p[other].dbs.NEWS.rows("SELECT url, title, source_key FROM items WHERE title = ?", OWN[other].title)[0];
    const row = (sql, ...a) => p[copy].dbs.DB.db.prepare(sql).run(...a);
    const crossed = await live(p, { sleep: async () => { row("UPDATE aux_items SET url = ?, title = ?, source_key = ?", url, title, source_key); } });
    assert.deepEqual(failedOf(crossed), [`no answer of ${copy} holds a source or an article that only ${other} has`]);
    row("UPDATE aux_items SET url = 'https://example.com/kites', title = 'Example Kites hires a pilot', source_key = ?", keyOf(built[copy], "example_kites"));
  }
  // A grade that one copy writes and the other shows at once, before the wait.
  const shows = network(p, async (u, init, c) => { if (c.copy !== "a00" || init.method !== "POST" || u.pathname !== "/v1/grades") return null;
    await p.a99.call("/v1/feedback", "APP", { item_id: itemOf(p.a99, SHARED_TITLE).id, label: "too_high", note: "" }); return null; });
  assert.deepEqual(failedOf(await live(p, {}, shows)), ["a99 says the same about it"]);
  const graded = await live(p, { sleep: async () => { await p.a99.call("/v1/grades", "ADMIN", { run_id: "made-up", model: "made-up", grades: [{ item_id: itemOf(p.a99, SHARED_TITLE).id, ticker: "TST", score: 72, read_source: false,
    confidence: 0.3, flags: ["reason:insufficient_evidence"], why: "A made-up reason.", headline: "Testco opens a second plant", tag: "News" }] }); } });
  assert.deepEqual(failedOf(graded), ["a99 says the same about it"]);
  const open = network(p, (u, init, c) => (c.copy === "a99" && init.headers?.authorization && u.pathname === "/v1/stats" ? c.fetch("/v1/stats", { token: c.env.ADMIN_TOKEN }).then((r) => new Response(r.text)) : null));
  assert.ok(failedOf(await live(p, {}, open)).includes("a99 refuses every token of a00"));
  // Either address answering as something else: nothing but /health is asked, of either.
  for (const copy of COPIES) {
    const net = network(p, (u, init, c) => (c.copy === copy ? new Response("{}", { headers: { "x-zenith-copy": copy } }) : null));
    const r = await live(p, {}, net);
    assert.deepEqual(failedOf(r), [`${copy} answers as itself`]);
    assert.deepEqual(net.seen.map((s) => [new URL(s.url).pathname, s.auth]), [["/health", null], ["/health", null]]);
  }
  // News that arrives meanwhile, or a text that is read, is no difference.
  const rec = { item: { headline: null }, now: { current_grade_id: null }, grades: [], labels: [], history: { audit: [] } };
  assert.equal(said(rec), said({ ...rec, item: { headline: null, text: { status: "ok", chars: 900 } }, now: { current_grade_id: null, released_at: "x" } }));
  assert.notEqual(said(rec), said({ ...rec, labels: [{ label: "high" }] }));
});

test("the live check: takes a00 and a99 only, at their own addresses, and prints no token or title", async () => {
  const p = await makePair(built);
  addNews(p);
  for (const copy of COPIES) await p[copy].tick();
  const folders = {};
  for (const copy of COPIES) {
    folders[copy] = built[copy].folder;
    editJson(join(folders[copy], "copy.json"), (c) => { c.origin = p[copy].origin; });
    writeFileSync(join(folders[copy], "secrets.local.json"), JSON.stringify(tokensOf(copy)));
  }
  const run = async (argv, fetch = network(p).fetch) => { const lines = []; const code = await liveMain(argv, { log: (l) => lines.push(l), fetch, sleep: async (ms) => { assert.equal(ms, 150_000); } }); return { code, text: lines.join("\n") }; };
  const argv = ["--copy=a00", `--folder=${folders.a00}`, "--with=a99", `--with-folder=${folders.a99}`];
  const { code, text } = await run(argv);
  assert.equal(code, 0, text);
  for (const t of [...Object.values(tokensOf("a00")), ...Object.values(tokensOf("a99")), "Testco", "example.com"]) assert.ok(!text.includes(t), t);
  const none = () => { throw new Error("nothing may be asked"); };
  for (const bad of [["--copy=a00", `--folder=${folders.a00}`], ["--copy=a00", `--folder=${folders.a00}`, "--with=a00", `--with-folder=${folders.a00}`], ["--copy=a00", `--folder=${folders.a00}`, "--with=a98", `--with-folder=${folders.a99}`]]) {
    await assert.rejects(run(bad, none), /takes the test copies a00 and a99 only/);
  }
  await assert.rejects(run(["--copy=a00", `--folder=${folders.a99}`, "--with=a99", `--with-folder=${folders.a00}`], none), /but copy\.json says/);
  await assert.rejects(run([...argv, "--wait=5"], none), /60 to 3600/);
  editJson(join(folders.a99, "copy.json"), (c) => { c.origin = "https://example.com"; });
  await assert.rejects(run(argv, none), /not its own address/);
});
