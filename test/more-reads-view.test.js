// What the grader read with the more route, shown to the owner (MORE_VIEW): the item record's `reads` part
// (item-record.js), its line on the item page (portal-item-reads.js) and the daily tile more_reads
// (more-route.js moreReadsCheck, run by ledger-checks.js). The grader-route and item-view bytes with the
// switch unset, off or unknown are RV-0 (test/more-reads-view-bytes.test.js).
// Synthetic rows only: example.com URLs, syn_* sources, claim and run ids; no text is stored or shown.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie } from "./helpers/portal.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const IR = await import("../worker/src/item-record.js");
const M = await import("../worker/src/more-route.js");
const LC = await import("../worker/src/ledger-checks.js");
const PR = await import("../worker/src/portal-item-reads.js");
const R = await import("../worker/src/rubric.generated.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.now();
const iso = (ms) => new Date(NOW + ms).toISOString();
const DAY0 = new Date(NOW - DAY).toISOString().slice(0, 10); // the day the tile is checked for
const inDay = (min) => new Date(Date.parse(`${DAY0}T00:00:00.000Z`) + min * MIN).toISOString();
const SHA = "ab".repeat(32);
// Its place in CHECKS on this tree (pinned by index, never by position from the end).
const MORE_READS_INDEX = 18;

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
async function send(env, method, path, { body, role = "app", cookie } = {}) {
  const headers = { "content-type": "application/json" };
  if (role) headers.authorization = `Bearer ${BEARER[role]}`;
  if (cookie) headers.cookie = cookie;
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    env, { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  let json = null;
  try { json = JSON.parse(text); } catch { /* a page */ }
  return { status: r.status, text, json };
}
// A D1 wrapper that records every prepared statement's SQL text.
function spy(env) {
  const seen = [];
  const db = env.DB;
  const DB = new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (q) => { seen.push(String(q)); return t.prepare(q); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { env: { ...env, DB }, seen };
}

// --- Synthetic rows --------------------------------------------------------------------------------
let n = 0;
function coverageItem(env, { universe = "u1", state = "pending", claim = null, until = null } = {}) {
  const k = ++n;
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, skip_reason, attempts, role, affects, excerpt, excerpt_status, universe_id, claim_id, claimed_until)
    VALUES (?, 'syn_src_rv', 'TST', ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 1, NULL, NULL, 'Synthetic served excerpt.', 'ok', ?, ?, ?)`)
    .run(40_000 + k, `https://example.com/syn/rv/${k}`, `Synthetic read title ${k}`, iso(-5 * HOUR), iso(-5 * HOUR), iso(-5 * HOUR), state, universe, claim, until).lastInsertRowid);
}
function auxItem(env) {
  const k = ++n;
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, 'syn_src_rv_aux', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`)
    .run(50_000 + k, `https://example.com/syn/rv-aux/${k}`, `Synthetic aux read title ${k}`, iso(-5 * HOUR), iso(-5 * HOUR), iso(-5 * HOUR)).lastInsertRowid);
}
const INSERT = `INSERT INTO more_reads (universe_id, pipeline, item_id, claim_id, run_id, via, at, mode, outcome, reason, replay_id, pass, doc_id, win,
    start_at, end_at, chars, text_sha) VALUES (?, ?, ?, ?, ?, 'grader', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
// One more_reads row: a served window (win set), a served map (win null), or a refusal (reason set).
function read(env, { universe = "u1", pipeline = "coverage", item, claim = "syn-claim-rv-0001", run = "syn_run_rv", at = iso(-MIN), mode = "window",
  reason = null, doc = 1, win = mode === "window" ? 1 : null, chars = 4_000, replay = null, pass = null } = {}) {
  const served = reason === null;
  const w = served && mode === "window";
  env.DB.db.prepare(INSERT).run(universe, pipeline, item, claim, run, at, mode, served ? "served" : "refused", reason, replay, pass,
    served ? doc : null, win, w ? win * 3_600 : null, w ? win * 3_600 + chars : null, w ? chars : 0, w ? SHA : null);
}

const ROW_KEYS = ["at", "claim12", "mode", "outcome", "reason", "doc_id", "window", "chars"];

// --- RV-1: off ---------------------------------------------------------------------------------------
test("RV-1: with MORE_VIEW unset, off or unknown the record has no reads key and no statement names more_reads; the tile is ok 0 with detail.off and reads nothing", async () => {
  const env = newEnv();
  const id = coverageItem(env);
  read(env, { item: id });
  for (const v of [undefined, "off", " OFF ", "bogus", "1", "true", "yes"]) {
    const e = v === undefined ? env : { ...env, MORE_VIEW: v };
    assert.equal(IR.moreViewOn(e), false, String(v));
    const s = spy(e);
    const r = await send(s.env, "GET", `/v1/item?kind=coverage&id=${id}`);
    assert.equal(r.status, 200);
    assert.equal(Object.hasOwn(r.json, "reads"), false, String(v));
    assert.deepEqual(s.seen.filter((q) => /\bmore_reads\b/.test(q)), [], String(v));
    const t = spy(e);
    const run = await LC.runChecks(t.env, { now: NOW, day: DAY0, dry: true, deps: {} });
    const row = run.rows.find((x) => x.check_id === "more_reads");
    assert.deepEqual([row.status, row.value, row.expect, row.detail], ["ok", 0, null, { off: true }], String(v));
    assert.deepEqual(t.seen.filter((q) => /\bmore_reads\b/.test(q)), [], String(v));
  }
  for (const v of ["on", " ON ", "On"]) assert.equal(IR.moreViewOn({ MORE_VIEW: v }), true, v);
  // Called without the option, the loader reads nothing new either.
  const s = spy(env);
  const rec = await IR.loadItemRecord(s.env.DB, { kind: "coverage", id });
  assert.equal(Object.hasOwn(rec, "reads"), false);
  assert.deepEqual(s.seen.filter((q) => /\bmore_reads\b/.test(q)), []);
  assert.deepEqual(await M.moreReadsCheck({ db: null, day: DAY0, universe: "u1" }), { status: "ok", value: 0, expect: null, detail: { off: true } });
});

// --- RV-2: the record ----------------------------------------------------------------------------------
test("RV-2: with MORE_VIEW on the record carries reads: the item's rows of its own pipeline and universe, newest first, numbers and fixed words only", async () => {
  const env = newEnv({ MORE_VIEW: "on" });
  const id = coverageItem(env);
  const other = coverageItem(env);
  read(env, { item: id, claim: "syn-claim-rv-older-0001", at: iso(-26 * HOUR), win: 3 });
  read(env, { item: id, mode: "map", at: iso(-40 * MIN) });
  read(env, { item: id, win: 2, at: iso(-39 * MIN) });
  read(env, { item: id, mode: "window", reason: "day_cap", win: 9, at: iso(-38 * MIN) });
  read(env, { item: other, win: 1 }); // another item
  read(env, { item: id, pipeline: "aux", win: 4 }); // the same id in the other pipeline
  read(env, { item: id, pipeline: "replay", win: 5, replay: "syn-replay-1", pass: 1 }); // a golden id equal to this id
  read(env, { item: id, universe: "u2", win: 6 }); // another universe
  const r = await send(env, "GET", `/v1/item?kind=coverage&id=${id}`);
  assert.equal(r.status, 200);
  const keys = Object.keys(r.json);
  assert.equal(keys.at(-1), "reads", "reads is the record's last key, right after cuts");
  assert.equal(keys.at(-2), "cuts");
  assert.equal(r.json.reads.status, "ok");
  assert.equal(r.json.reads.more, false);
  assert.deepEqual(r.json.reads.rows.map((x) => [x.mode, x.outcome, x.reason, x.window, x.claim12]), [
    ["window", "refused", "day_cap", 9, "syn-claim-rv"],
    ["window", "served", null, 2, "syn-claim-rv"],
    ["map", "served", null, null, "syn-claim-rv"],
    ["window", "served", null, 3, "syn-claim-rv"],
  ]);
  for (const row of r.json.reads.rows) assert.deepEqual(Object.keys(row), ROW_KEYS);
  assert.deepEqual(r.json.reads.rows[1], { at: iso(-39 * MIN), claim12: "syn-claim-rv", mode: "window", outcome: "served", reason: null, doc_id: 1, window: 2, chars: 4_000 });
  assert.deepEqual(r.json.reads.rows[0].doc_id, null);
  // No text, hash or offset leaves the record.
  assert.doesNotMatch(JSON.stringify(r.json.reads), new RegExp(`${SHA}|text_sha|start_at|end_at|"text"`));

  // Everything else equals the record with the switch off.
  const off = await send({ ...env, MORE_VIEW: "off" }, "GET", `/v1/item?kind=coverage&id=${id}`);
  const { reads, ...rest } = r.json;
  assert.ok(reads);
  assert.equal(JSON.stringify(rest), off.text);

  // The aux record reads aux rows only.
  const a = auxItem(env);
  read(env, { item: a, pipeline: "aux", win: 7 });
  const ar = await send(env, "GET", `/v1/item?kind=aux&id=${a}`);
  assert.deepEqual(ar.json.reads.rows.map((x) => x.window), a === id ? [7, 4] : [7]);
});

test("RV-2: at most 20 rows with more set; a read that throws gives status unavailable and leaves the rest of the record unchanged", async () => {
  const env = newEnv({ MORE_VIEW: "on" });
  const id = coverageItem(env);
  for (let k = 0; k < 21; k++) read(env, { item: id, win: 1 + (k % 3), claim: `syn-claim-rv-${String(k).padStart(4, "0")}`, at: iso(-(30 - k) * MIN) });
  const r = await send(env, "GET", `/v1/item?kind=coverage&id=${id}`);
  assert.equal(r.json.reads.rows.length, IR.READS_MAX);
  assert.equal(r.json.reads.more, true);
  assert.equal(r.json.reads.rows[0].at, iso(-10 * MIN), "newest first");
  const before = await send({ ...env, MORE_VIEW: "off" }, "GET", `/v1/item?kind=coverage&id=${id}`);
  env.DB.exec("DROP TABLE more_reads");
  const gone = await send(env, "GET", `/v1/item?kind=coverage&id=${id}`);
  assert.equal(gone.status, 200);
  const { reads, ...rest } = gone.json;
  assert.deepEqual(reads, { status: "unavailable", rows: [], more: false });
  assert.equal(JSON.stringify(rest), before.text);
});

test("RV-2: the record statement plans on more_reads_item and binds three parameters; the tile statement plans on more_reads_at", () => {
  const d = zenithDb();
  const plan = (sql, ...args) => d.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail);
  const p1 = plan(IR.READS_SQL, "coverage", 1, "u1");
  assert.ok(p1.some((l) => /SEARCH more_reads USING INDEX more_reads_item \(pipeline=\? AND item_id=\?\)/.test(l)), p1.join(" | "));
  assert.ok(!p1.some((l) => /^SCAN more_reads/.test(l)), p1.join(" | "));
  const p2 = plan(M.MORE_READS_TILE_SQL, `${DAY0}T00:00:00.000Z`, `${DAY0}T23:59:59.999Z`, "u1");
  assert.ok(p2.some((l) => /SEARCH more_reads USING INDEX more_reads_at \(at>\? AND at<\?\)/.test(l)), p2.join(" | "));
  assert.equal((IR.READS_SQL.match(/\?\d/g) || []).length, 3);
  assert.equal((M.MORE_READS_TILE_SQL.match(/\?\d/g) || []).length, 3);
  assert.doesNotMatch(`${IR.READS_SQL}\n${M.MORE_READS_TILE_SQL}`, /\b(LIKE|GLOB)\b|text_sha|\bbody\b/i);
});

// --- RV-3: the item page ---------------------------------------------------------------------------
test("RV-3: /p/item says, one escaped line per claim, which windows the grader read and the refusals as counts; nothing with the switch off", async () => {
  const env = newEnv({ MORE_VIEW: "on" });
  const id = coverageItem(env);
  // Rows in the order they were written (the record lists them newest first).
  read(env, { item: id, claim: "syn-claim-c-0001", reason: "lease_ended", at: iso(-5 * HOUR) });
  read(env, { item: id, claim: "<b>x</b>&\"'-claim", mode: "map", at: iso(-3 * HOUR) });
  read(env, { item: id, claim: "syn-claim-a-0001", mode: "map", at: iso(-40 * MIN) });
  read(env, { item: id, claim: "syn-claim-a-0001", win: 6, at: iso(-39 * MIN) });
  read(env, { item: id, claim: "syn-claim-a-0001", win: 2, at: iso(-38 * MIN) });
  read(env, { item: id, claim: "syn-claim-a-0001", win: 5, at: iso(-37 * MIN) });
  read(env, { item: id, claim: "syn-claim-a-0001", reason: "item_cap", win: 1, at: iso(-36 * MIN) });
  read(env, { item: id, claim: "syn-claim-a-0001", reason: "day_cap", win: 3, at: iso(-35 * MIN) });
  read(env, { item: id, claim: "syn-claim-a-0001", reason: "day_cap", mode: "map", at: iso(-34 * MIN) });
  const cookie = await sessionCookie(env, NOW);
  const page = await send(env, "GET", `/p/item?kind=coverage&id=${id}`, { role: null, cookie });
  assert.equal(page.status, 200);
  const lines = page.text.split("\n").filter((l) => l.includes("More reads in claim"));
  assert.equal(lines.length, 3, "one line per claim");
  assert.match(lines[0], /^<p class="meta">More reads in claim syn-claim-a-, [^<]+? ET: The grader read 3 windows of the stored document \(2, 5, 6\) and its window map\. 3 requests refused: 1 item cap, 2 day cap\.<\/p>$/);
  assert.match(lines[1], /More reads in claim &lt;b&gt;x&lt;\/b&gt;&amp;&quot;&#39;-, [^<]+? ET: The grader read the window map of the stored document\.<\/p>$/);
  assert.match(lines[2], /More reads in claim syn-claim-c-, [^<]+? ET: The grader read nothing with more\. 1 request refused: 1 lease ended\.<\/p>$/);
  assert.doesNotMatch(page.text, /<b>x<\/b>/);
  const off = await send({ ...env, MORE_VIEW: "off" }, "GET", `/p/item?kind=coverage&id=${id}`, { role: null, cookie });
  assert.doesNotMatch(off.text, /More reads|grader read/);
  // The rest of the page (its <main>) is the same: the lines are only added.
  const mainOf = (text) => /<main>.*<\/main>/s.exec(text)?.[0] ?? text;
  assert.equal(mainOf(page.text).split("\n").filter((l) => !l.includes("More reads in claim")).join("\n"), mainOf(off.text));
});

test("RV-3: readsPart wording: one window, two documents, maps twice, unknown reasons, unavailable, more, and nothing without a reads part", () => {
  const w = (o) => ({ at: null, claim12: "syn-claim-x", mode: "window", outcome: "served", reason: null, doc_id: 1, window: 1, chars: 10, ...o });
  assert.equal(PR.claimSentence([w({ window: 4 })]), "The grader read 1 window of the stored document (4).");
  assert.equal(PR.claimSentence([w({ window: 4, doc_id: 2 }), w({ window: 1 })]), "The grader read 2 windows of 2 stored documents (1, 4).");
  assert.equal(PR.claimSentence([w({ mode: "map", window: null }), w({ mode: "map", window: null })]), "The grader read the window map of the stored document (2 times).");
  assert.equal(PR.claimSentence([w({ window: 2 }), w({ mode: "map", window: null }), w({ mode: "map", window: null })]),
    "The grader read 1 window of the stored document (2) and its window map (2 times).");
  assert.equal(PR.claimSentence([w({ outcome: "refused", reason: "something_new", doc_id: null })]), "The grader read nothing with more. 1 request refused: 1 other.");
  for (const [reason, text] of Object.entries(PR.REASON_TEXT)) {
    assert.equal(PR.claimSentence([w({ outcome: "refused", reason })]), `The grader read nothing with more. 1 request refused: 1 ${text}.`);
  }
  assert.deepEqual(PR.readsPart({}), []);
  assert.deepEqual(PR.readsPart({ reads: { status: "ok", rows: [], more: false } }), []);
  assert.deepEqual(PR.readsPart({ reads: { status: "unavailable", rows: [], more: false } }).map(String), [`<p class="meta">${PR.READS_UNAVAILABLE}</p>`]);
  const more = PR.readsPart({ reads: { status: "ok", rows: [w({ claim12: null })], more: true } }).map(String);
  assert.deepEqual(more, ['<p class="meta">More reads in an unknown claim: The grader read 1 window of the stored document (1).</p>',
    `<p class="meta">${PR.READS_MORE(1)}</p>`]);
  // The module imports portal-html.js only and logs nothing.
  const src = readFileSync(new URL("../worker/src/portal-item-reads.js", import.meta.url), "utf8");
  assert.deepEqual([...src.matchAll(/^import .* from "\.\/([^"]+)";/gm)].map((m) => m[1]), ["portal-html.js"]);
  assert.doesNotMatch(src, /console\./);
});

test("RV-3: a window read more than once counts each read, and the sentence names the repeats so its count and its list agree", () => {
  const w = (o) => ({ at: null, claim12: "syn-claim-x", mode: "window", outcome: "served", reason: null, doc_id: 1, window: 1, chars: 10, ...o });
  assert.equal(PR.claimSentence([w({ window: 2 }), w({ window: 2 }), w({ window: 5 })]),
    "The grader read 3 windows of the stored document (2, 5; window 2 read twice).");
  assert.equal(PR.claimSentence([w({ window: 5 }), w({ window: 2 }), w({ window: 2 }), w({ window: 5 }), w({ window: 2 })]),
    "The grader read 5 windows of the stored document (2, 5; window 2 read 3 times, window 5 read twice).");
  // The same window number in two documents is two reads of window 1.
  assert.equal(PR.claimSentence([w({ window: 1, doc_id: 2 }), w({ window: 1 })]),
    "The grader read 2 windows of 2 stored documents (1; window 1 read twice).");
  assert.equal(PR.claimSentence([w({ window: 2 }), w({ window: 2 }), w({ mode: "map", window: null })]),
    "The grader read 2 windows of the stored document (2; window 2 read twice) and its window map.");
});

test("RV-3: a window the grader read through the more route shows on the record and the page with the view on", async () => {
  const env = newEnv({ MORE_READS: "on", MORE_VIEW: "on" });
  const id = coverageItem(env, { state: "claimed", claim: "syn-claim-live-0001", until: iso(30 * MIN) });
  const body = "Synthetic stored sentence about orders and deliveries for the period. ".repeat(200);
  env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, excerpt_sha,
      parts_json, body) VALUES ('u1', 'coverage', ?, 'page', 'ok', ?, ?, ?, ?, ?, 0, NULL, '{}', ?)`).run(id, iso(-HOUR), SHA, body.length, body.length, body.length, body);
  const served = await send(env, "POST", "/v1/more", { role: "grader", body: { pipeline: "coverage", item_id: id, claim_id: "syn-claim-live-0001", window: 2 } });
  assert.equal(served.json.status, "served", served.text);
  const r = await send(env, "GET", `/v1/item?kind=coverage&id=${id}`);
  assert.deepEqual(r.json.reads.rows.map((x) => [x.mode, x.outcome, x.window, x.chars]), [["window", "served", 2, served.json.chars]]);
  assert.ok(!r.text.includes(served.json.text.slice(0, 40)), "no window text in the record");
  const cookie = await sessionCookie(env, NOW);
  const page = await send(env, "GET", `/p/item?kind=coverage&id=${id}`, { role: null, cookie });
  assert.match(page.text, /The grader read 1 window of the stored document \(2\)\./);
  assert.ok(!page.text.includes(served.json.text.slice(0, 40)), "no window text on the page");
});

// --- RV-4, RV-5: the tile ------------------------------------------------------------------------------
const tile = (env, over = {}) => M.moreReadsCheck({ db: env.DB, day: DAY0, universe: "u1", moreView: true, ...over });

test("RV-4: the tile counts one UTC day's windows, characters, refusals and runs for the universe; warn when a run cap refused; never red", async () => {
  const env = newEnv();
  assert.deepEqual(await tile(env), { status: "ok", value: 0, expect: null, detail: { chars: 0, refused: 0, run_cap: 0, day_cap: 0, runs: 0 } });
  read(env, { item: 1, at: inDay(60), chars: 4_000, run: "syn_run_a" });
  read(env, { item: 1, at: inDay(61), chars: 2_500, win: 2, run: "syn_run_a" });
  read(env, { item: 2, at: inDay(62), mode: "map", run: "syn_run_b" });
  read(env, { item: 2, at: inDay(63), reason: "item_cap", run: "syn_run_b" });
  read(env, { item: 3, at: inDay(64), pipeline: "replay", chars: 1_000, run: null, replay: "syn-replay-1", pass: 1 });
  read(env, { item: 1, at: inDay(-1), chars: 4_000 }); // the day before
  read(env, { item: 1, at: inDay(24 * 60), chars: 4_000 }); // the day after
  read(env, { item: 1, at: inDay(70), chars: 4_000, universe: "u2" }); // another universe
  assert.deepEqual(await tile(env), { status: "ok", value: 3, expect: null, detail: { chars: 7_500, refused: 1, run_cap: 0, day_cap: 0, runs: 2 } });
  read(env, { item: 4, at: inDay(80), reason: "run_cap", run: "syn_run_b" });
  assert.deepEqual(await tile(env), { status: "warn", value: 3, expect: null, detail: { chars: 7_500, refused: 2, run_cap: 1, day_cap: 0, runs: 2 } });
});

test("RV-5: a day with one day_cap refusal and no run_cap refusal warns with detail.day_cap 1; a day with none is ok with day_cap 0", async () => {
  const quiet = newEnv();
  read(quiet, { item: 1, at: inDay(30) });
  const ok = await tile(quiet);
  assert.deepEqual([ok.status, ok.detail.day_cap, ok.detail.run_cap], ["ok", 0, 0]);
  const env = newEnv();
  read(env, { item: 1, at: inDay(30) });
  read(env, { item: 1, at: inDay(31), reason: "day_cap", win: 2 });
  const t = await tile(env);
  assert.deepEqual([t.status, t.value, t.detail.day_cap, t.detail.run_cap, t.detail.refused], ["warn", 1, 1, 0, 1]);
  // A map refused at the day cap warns too.
  const maps = newEnv();
  read(maps, { item: 1, at: inDay(30), mode: "map", reason: "day_cap" });
  assert.deepEqual([(await tile(maps)).status, (await tile(maps)).detail.day_cap], ["warn", 1]);
});

// A clean system through the real claim and submit routes (two coverage grades, one aux grade).
async function gradedEnv(extra) {
  const env = newEnv(extra);
  const cov = [coverageItem(env), coverageItem(env)];
  const c = await send(env, "POST", "/v1/queue/claim", { role: "grader", body: { run_id: "syn_run_clean", limit: 10, model: "syn-model" } });
  assert.equal(c.status, 200, c.text);
  const grade = (id) => ({ item_id: id, score: 74, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"] });
  const s = await send(env, "POST", "/v1/grades", { role: "grader", body: { claim_id: c.json.claim_id, run_id: "syn_run_clean", model: "syn-model",
    rubric_version: R.RUBRIC_VERSION, grades: cov.map(grade) } });
  assert.equal(s.json.accepted, 2, s.text);
  const a = auxItem(env);
  const ac = await send(env, "POST", "/v1/aux/claim", { role: "grader", body: { run_id: "syn_run_clean_aux", limit: 10, model: "syn-model" } });
  const as = await send(env, "POST", "/v1/aux/grades", { role: "grader", body: { claim_id: ac.json.claim_id, run_id: "syn_run_clean_aux", model: "syn-model",
    rubric_version: R.AUX_RUBRIC_VERSION, grades: [{ item_id: a, entity: "Synthwing", score: 72, band: "digest", event_type: "contract", why: "Synthetic aux reason",
      reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null }] } });
  assert.equal(as.json.accepted, 1, as.text);
  return env;
}

test("RV-4: in the daily checks the tile sits at its index with its label; ok 0 on a clean system with the view on; every other check reads the same as with the view off", async () => {
  assert.equal(LC.CHECKS[MORE_READS_INDEX], "more_reads");
  assert.equal(LC.CHECKS.filter((x) => x === "more_reads").length, 1);
  const env = await gradedEnv({ MORE_VIEW: "on" });
  const day = new Date(NOW).toISOString().slice(0, 10);
  const on = await LC.runChecks(env, { now: NOW + 3 * HOUR, day, dry: true, deps: {} });
  const row = on.rows.find((x) => x.check_id === "more_reads");
  assert.deepEqual([row.status, row.value, row.detail], ["ok", 0, { chars: 0, refused: 0, run_cap: 0, day_cap: 0, runs: 0 }]);
  const off = await LC.runChecks({ ...env, MORE_VIEW: "off" }, { now: NOW + 3 * HOUR, day, dry: true, deps: {} });
  const others = (rs) => rs.rows.filter((x) => x.check_id !== "more_reads" && x.check_id !== "ran").map((x) => [x.check_id, x.status, x.value, JSON.stringify(x.detail)]);
  assert.deepEqual(others(on), others(off));
  assert.notEqual(on.rows.find((x) => x.check_id === "ran").status, "error");

  // The tile on GET /v1/ledger, with its label.
  const fresh = newEnv({ MORE_VIEW: "on" });
  await LC.runChecks(fresh, { now: NOW, day: DAY0, dry: false, deps: {} });
  const l = await send(fresh, "GET", "/v1/ledger");
  assert.deepEqual(l.json.tiles.find((x) => x.id === "more_reads"), { id: "more_reads", label: "What the grader read with more", status: "ok", value: 0, expect: null });
});

test("RV-4: fail-open: when another check throws the tile is still written and is not an error; with its table gone only its own row is an error", async () => {
  const env = newEnv({ MORE_VIEW: "on" });
  const db = env.DB;
  const wrapped = new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (q) => { if (String(q).includes("type = 'trigger' AND name IN ('grades_no_update'")) throw new Error("synthetic seal failure"); return t.prepare(q); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  const r = await LC.runChecks({ ...env, DB: wrapped }, { now: NOW, day: DAY0, dry: true, deps: {} });
  assert.equal(r.rows.find((x) => x.check_id === "seal").status, "error");
  const row = r.rows.find((x) => x.check_id === "more_reads");
  assert.deepEqual([row.status, row.value], ["ok", 0]);

  const base = await LC.runChecks(env, { now: NOW, day: DAY0, dry: true, deps: {} });
  env.DB.exec("DROP TABLE more_reads");
  const gone = await LC.runChecks(env, { now: NOW, day: DAY0, dry: true, deps: {} });
  assert.equal(gone.rows.find((x) => x.check_id === "more_reads").status, "error");
  const others = (rs) => rs.rows.filter((x) => x.check_id !== "more_reads" && x.check_id !== "ran").map((x) => [x.check_id, x.status, x.value]);
  assert.deepEqual(others(gone), others(base));
});

test("RV-4: the dup-fold recording takes the reads key and the more_reads read out, like the other later parts of the item record", () => {
  const src = readFileSync(new URL("./dup-fold-grader-bytes.test.js", import.meta.url), "utf8");
  assert.match(src, /const LATER_KEYS = \[[^\]]*"reads"[^\]]*\];/);
  assert.match(src, /const LATER_READS = \[[^\]]*\/\\bFROM more_reads\\b\/[^\]]*\];/);
});

test("RV-4: runChecks turns the view on after its rows array and before the runner loop, so other tiles that add a context line after the context object do not collide", () => {
  const src = readFileSync(new URL("../worker/src/ledger-checks.js", import.meta.url), "utf8");
  const at = src.indexOf("export async function runChecks(");
  assert.ok(at >= 0);
  const body = src.slice(at, src.indexOf("\n}\n", at));
  const ctx = body.indexOf("    writeFailed: 0 };\n");
  const rows = body.indexOf("\n  const rows = [];\n");
  const view = body.indexOf("\n  c.moreView = moreViewOn(env);");
  const loop = body.indexOf("\n  for (const id of CHECKS) {");
  assert.ok(ctx > 0 && rows > ctx && loop > rows, "runChecks keeps its context object, rows array and runner loop");
  assert.ok(view > rows && view < loop, "the view switch is set after the rows array and before the runner loop");
  assert.equal(body.indexOf("moreViewOn("), body.lastIndexOf("moreViewOn("), "the view switch is read once");
});
