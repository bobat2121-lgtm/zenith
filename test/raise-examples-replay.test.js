// The owner's standing raises in a grounding replay arm (worker/src/raise-examples.js raiseReplay).
//   ER-1  no arm (a baseline or candidate replay), a control or frame arm, an arm without raises, an empty claim or an
//         arm whose as_of is not a time: `out` itself, untouched, with no statement, RAISE_EXAMPLES=on included
//   ER-2  an arm listing raises: the block as of arm.as_of (a re-run of a series, armed later with the first arm's
//         as_of, sees the first arm's set); a raise kept or a label made after as_of changes nothing; every golden
//         ref and every twin of a golden item held; the raise switches unset, off, record or on give the same answer
//   ER-3  a golden id equal to a card id does not hide that card's raise, unless the card is golden-referenced
//   ER-4  no worker route calls raiseReplay yet; a throwing pool or a hanging one (by the 1,000 ms timer) leaves
//         `out` untouched, a late result changes nothing, and the warning holds a fixed tag and the error name only
// Synthetic rows only: tickers TST, TS2, syn_* sources and keys, example.com URLs.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const RX = await import("../worker/src/raise-examples.js");

const NOW = Date.UTC(2026, 2, 18, 16, 0);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (t) => new Date(t).toISOString();
const ago = (ms) => iso(NOW - ms);

const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });

// Every statement prepared; hooks.prepare(sql, db) may throw or return a stand-in statement.
function wrap(db, hooks = {}) {
  const seen = [];
  return new Proxy(db, {
    get(t, k) {
      if (k === "seen") return seen;
      if (k === "prepare") return (sql) => { seen.push(sql); return hooks.prepare?.(sql, t) ?? t.prepare(sql); };
      if (k === "batch") return (stmts) => { seen.push("batch"); return t.batch(stmts); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

// --- Synthetic rows ------------------------------------------------------------------------------
let seq = 0;
function item(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_src_a", title: `Synthetic item ${n}`, seen: ago(2 * DAY), story_key: null, story_of: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at,
      state, attempts, story_key, story_of) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'graded', 0, ?, ?)`)
    .run(60_000 + n, it.source_key, it.ticker, `https://example.com/syn/er/${n}`, it.title, iso(Date.parse(it.seen) - HOUR), it.seen, it.seen,
      it.story_key, it.story_of).lastInsertRowid);
}
// A label row on a card.
const label = (env, itemId, value, at, ticker = "TST") => Number(env.DB.db.prepare(
  "INSERT INTO feedback (item_id, label, ticker, note, created_at) VALUES (?, ?, ?, 'Synthetic note', ?)").run(itemId, value, ticker, at).lastInsertRowid);
// A kept raise on its own card (or on `itemId`): the card's High label made at `labelled`, kept at `at`. -> raise id.
function kept(env, { itemId = null, item: itemOver = {}, subject = "TST", source = "syn_src_a", labelled = ago(2 * HOUR), at = ago(HOUR),
  event = "contract", residual = 45 } = {}) {
  const i = itemId ?? item(env, { ticker: subject, source_key: source, ...itemOver });
  const f = label(env, i, "high", labelled, subject);
  const r = { universe_id: "u1", pipeline: "coverage", feedback_id: f, item_id: i, subject, subject_name: null, source_key: source, event_type: event,
    label: "high", rank: 90, seen_grade_id: 1, seen_score: 45, seen_band: "borderline", residual, headline: null, title: `Synthetic raised title ${i}`,
    labelled_at: labelled, at, v: 1 };
  env.DB.db.prepare(RX.RAISE_SQL.insert).run(...Object.values(r));
  return Number(env.DB.rows("SELECT id FROM raise_examples WHERE pipeline = 'coverage' AND feedback_id = ?", f)[0].id);
}
const GOLDEN = `INSERT INTO golden_items (code, class, basis, ticker, source_key, title, first_seen, first_seen_rule, expect, ref, active, added_at)
  VALUES (?, 'anchor', 'rule', ?, ?, 'Synthetic golden', ?, 'real', '{}', ?, ?, ?)`;
const golden = (env, { ticker = "TST", source = "syn_src_a", first_seen = ago(2 * DAY), ref = null, active = 1 } = {}) =>
  Number(env.DB.db.prepare(GOLDEN).run(`SYNER${++seq}`, ticker, source, first_seen, ref, active, ago(DAY)).lastInsertRowid);

// A replay claim answer: items carry golden ids.
const replayOut = (items) => ({ claim_id: "00000000-0000-4000-8000-00000000e001", replay_id: "syn-replay", rubric_version: "r-syn", kind: "baseline",
  lease_minutes: 45, items: items.map((it) => ({ ...it })), remaining: 0 });
const gItem = (id, ticker = "TST", source_key = "syn_src_a") => ({ item_id: id, ticker, source_key, title: "Synthetic golden", excerpt: null });
const arm = (over = {}) => ({ armed_at: ago(0), as_of: ago(0), docs_max_id: 0, components: ["raises"], hold: false, control: false, ...over });
const replay = (env, out, a) => RX.raiseReplay(env, out, a, { now: NOW });

// --- ER-1 ----------------------------------------------------------------------------------------
test("ER-1: no arm, a control or frame arm, an arm without raises, no items or an as_of that is not a time: out itself, untouched, with no statement", async () => {
  const env = newEnv();
  kept(env);
  for (const switches of [{}, { RAISE_EXAMPLES: "on" }, { RAISE_EXAMPLES: "on", RAISE_EXAMPLES_AUX: "on" }]) {
    const cases = [
      [null, [gItem(9_001)]], [undefined, [gItem(9_001)]],                       // a baseline or candidate replay: no arm
      [arm({ components: [], control: true }), [gItem(9_001)]],                  // control arm
      [arm({ components: ["frame"] }), [gItem(9_001)]],                          // frame arm
      [arm({ components: ["cut", "more", "facts", "rules", "check"] }), [gItem(9_001)]],
      [arm({ components: "raises" }), [gItem(9_001)]], [arm({ components: null }), [gItem(9_001)]],
      [arm(), []],                                                               // nothing waiting
      [arm({ as_of: "not a time" }), [gItem(9_001)]], [arm({ as_of: null }), [gItem(9_001)]], [arm({ as_of: 12 }), [gItem(9_001)]],
    ];
    for (const [a, items] of cases) {
      const DB = wrap(env.DB);
      const out = replayOut(items);
      const got = await RX.raiseReplay({ ...env, ...switches, DB }, out, a, { now: NOW });
      assert.equal(got, out, JSON.stringify(a));
      assert.deepEqual(out, replayOut(items), JSON.stringify(a));
      assert.deepEqual(DB.seen, [], `no statement ${JSON.stringify(a)}`);
    }
    // An answer with no items array at all.
    const odd = { claim_id: "x", items: null };
    assert.equal(await RX.raiseReplay({ ...env, ...switches }, odd, arm(), { now: NOW }), odd);
    assert.deepEqual(odd, { claim_id: "x", items: null });
  }
});

// --- ER-2 ----------------------------------------------------------------------------------------
test("ER-2: an arm listing raises gets the block as of arm.as_of; a re-run of the series sees the first arm's set; later raises and labels change nothing", async () => {
  const env = newEnv();
  const asOf = ago(30 * MIN);
  const shown = kept(env, { at: ago(HOUR), labelled: ago(2 * HOUR) });
  const relabelLate = kept(env, { at: ago(HOUR), labelled: ago(2 * HOUR), event: "guidance" });
  const relabelEarly = kept(env, { at: ago(HOUR), labelled: ago(2 * HOUR), event: "order" });
  const cardOf = (id) => env.DB.rows("SELECT item_id FROM raise_examples WHERE id = ?", id)[0].item_id;
  label(env, cardOf(relabelEarly), "noise", ago(40 * MIN)); // retired before as_of
  const first = arm({ armed_at: asOf, as_of: asOf });
  const a = await replay(env, replayOut([gItem(9_001)]), first);
  const ids = a.owner_raises.examples.map((e) => e.id);
  assert.deepEqual(ids.sort(), [shown, relabelLate].sort());
  assert.deepEqual(a.items[0].owner_raises, { ids: a.items[0].owner_raises.ids, more: 0, held: 0 });
  assert.deepEqual([...a.items[0].owner_raises.ids].sort(), [shown, relabelLate].sort());
  assert.deepEqual(a.owner_raises.subjects, [{ subject: "TST", on_record: 2, listed: 2, held: 0 }]);
  assert.equal(Object.keys(a).at(-1), "owner_raises", "the block is the last key");
  assert.deepEqual(Object.keys(a).slice(0, -1), Object.keys(replayOut([])), "today's keys, in today's order");
  assert.equal(a.owner_raises.cut, false);
  // After the first arm: a raise kept after as_of, a Noise on a shown card, a new raise labelled and kept later.
  kept(env, { at: ago(10 * MIN), labelled: ago(50 * MIN), event: "pricing" });
  kept(env, { at: ago(5 * MIN), labelled: ago(6 * MIN), event: "launch" });
  label(env, cardOf(relabelLate), "noise", ago(5 * MIN));
  // A re-run of the series: armed now, with the first arm's as_of. The same block and records.
  const rerun = await replay(env, replayOut([gItem(9_001)]), arm({ armed_at: ago(0), as_of: asOf }));
  assert.deepEqual(rerun, a);
  // An arm whose as_of is now sees the later set: the as_of decides, never the time of the call.
  const fresh = await replay(env, replayOut([gItem(9_001)]), arm({ armed_at: ago(0), as_of: ago(0) }));
  assert.notDeepEqual(fresh.owner_raises, a.owner_raises);
  assert.ok(!fresh.owner_raises.examples.some((e) => e.id === relabelLate), "retired by the later Noise as of now");
  // The raise switches are never read: unset, off, record and on (and the aux switch) give the same answer.
  for (const switches of [{}, { RAISE_EXAMPLES: "off" }, { RAISE_EXAMPLES: "record" }, { RAISE_EXAMPLES: "on" }, { RAISE_EXAMPLES_AUX: "on" }]) {
    assert.deepEqual(await RX.raiseReplay({ ...env, ...switches }, replayOut([gItem(9_001)]), first, { now: NOW }), a, JSON.stringify(switches));
  }
  // The block is the live claim's for the same items as of the same time (same pick, caps and served fields).
  const plan = await RX.raisePlan(env.DB, "coverage", replayOut([gItem(9_001)]).items, { asOf, now: NOW });
  assert.deepEqual(a.owner_raises, plan.block);
});

test("ER-2: every golden ref and every twin of a golden item is held in a replay: counted, never listed", async () => {
  const env = newEnv();
  const ref = item(env, { story_key: "syn_story_1" });
  const refInactive = item(env);
  const held = [
    kept(env, { itemId: ref }),                                                     // an item: ref
    kept(env, { itemId: refInactive }),                                             // an inactive item: ref
    kept(env, { item: { story_key: "syn_story_1" } }),                              // a story twin (same story_key)
    kept(env, { item: { story_of: ref } }),                                         // a story twin (story_of the ref)
  ];
  const dup = item(env);
  env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, event_type, why, dup_of, graded_at)
    VALUES (?, 'TST', 'syn_run_er', 'r-syn', 'syn-model', NULL, 'duplicate', NULL, 'Synthetic why', ?, ?)`).run(dup, String(ref), ago(DAY));
  held.push(kept(env, { itemId: dup }));                                           // graded a duplicate of the ref
  held.push(kept(env, { source: "syn_src_b", item: { seen: ago(5 * DAY - 2 * DAY - 23 * HOUR) } })); // a no-ref golden twin (2 days 23 hours)
  const far = kept(env, { source: "syn_src_b", item: { seen: ago(5 * DAY - 3 * DAY - HOUR) } }); // 3 days 1 hour: not a twin
  const free = kept(env, { item: { seen: ago(9 * DAY) } });
  golden(env, { ref: `item:${ref}` });
  golden(env, { ref: `item:${refInactive}`, active: 0 });
  golden(env, { source: "syn_src_b", first_seen: ago(5 * DAY), ref: null });
  const out = await replay(env, replayOut([gItem(9_001), gItem(9_002, "TST", "syn_src_b")]), arm());
  const listed = out.owner_raises.examples.map((e) => e.id);
  assert.deepEqual(listed.sort(), [far, free].sort());
  for (const id of held) assert.ok(!listed.includes(id), `held ${id}`);
  assert.deepEqual(out.owner_raises.subjects, [{ subject: "TST", on_record: 8, listed: 2, held: 6 }]);
  for (const it of out.items) {
    const r = it.owner_raises;
    assert.equal(r.held, 6);
    assert.equal(r.ids.length + r.more + r.held, 8, "listed + more + held = on record");
  }
});

// --- ER-3 ----------------------------------------------------------------------------------------
test("ER-3: a golden id equal to a card id never hides that card's raise; a golden-referenced card stays held", async () => {
  const env = newEnv();
  const card = item(env);
  const id = kept(env, { itemId: card });
  // The replay item's golden id equals the raised card's id.
  const out = await replay(env, replayOut([gItem(card)]), arm());
  assert.deepEqual(out.owner_raises.examples.map((e) => e.id), [id]);
  assert.deepEqual(out.items[0].owner_raises, { ids: [id], more: 0, held: 0 });
  // The live claim, by contrast, never shows an item its own raise.
  const live = { claim_id: "c", run_id: "r", items: [{ item_id: card, ticker: "TST", source_key: "syn_src_a" }], remaining: 0, trimmed: 0 };
  await RX.attachRaises({ ...env, RAISE_EXAMPLES: "on" }, "coverage", live, { now: NOW });
  assert.deepEqual(live.owner_raises.examples, []);
  // Once the card is golden-referenced, the replay holds it.
  const env2 = newEnv();
  const card2 = item(env2);
  kept(env2, { itemId: card2 });
  golden(env2, { ref: `item:${card2}` });
  const held = await replay(env2, replayOut([gItem(card2)]), arm());
  assert.deepEqual(held.owner_raises.examples, []);
  assert.deepEqual(held.items[0].owner_raises, { ids: [], more: 0, held: 1 });
});

// --- ER-4 ----------------------------------------------------------------------------------------
test("ER-4: no worker route calls raiseReplay yet (the replay claim case line is unchanged and names no ledger)", () => {
  const index = readFileSync(new URL("../worker/src/index.js", import.meta.url), "utf8");
  assert.doesNotMatch(index, /raiseReplay/);
  const line = index.split("\n").find((l) => l.includes('case "POST /v1/replay/claim"'));
  assert.ok(line && !/ledger/i.test(line));
});

test("ER-4: a throwing pool or a hanging one (by the 1,000 ms timer) leaves out untouched; a late result changes nothing; fixed warnings", async () => {
  const env = newEnv();
  kept(env);
  const warn = mock.method(console, "warn", () => {});
  try {
    RX.resetRaiseWarnings();
    const throwing = wrap(env.DB, { prepare: (sql) => { if (sql.includes("WITH pick AS")) throw new Error("synthetic pool failure TST"); } });
    const a = replayOut([gItem(9_001)]);
    assert.equal(await RX.raiseReplay({ ...env, DB: throwing }, a, arm(), { now: NOW }), a);
    assert.deepEqual(a, replayOut([gItem(9_001)]));
    const badDb = replayOut([gItem(9_001)]);
    assert.equal(await RX.raiseReplay({ ...env, DB: null }, badDb, arm(), { now: NOW }), badDb);
    assert.deepEqual(badDb, replayOut([gItem(9_001)]));
    let release;
    const gate = new Promise((r) => { release = r; });
    const hanging = wrap(env.DB, { prepare: (sql, t) => {
      if (!sql.includes("WITH pick AS")) return undefined;
      const real = t.prepare(sql);
      return { bind: (...args) => ({ all: async () => { await gate; return real.bind(...args).all(); } }) };
    } });
    mock.timers.enable({ apis: ["setTimeout"] });
    const out = replayOut([gItem(9_001)]);
    try {
      const p = RX.raiseReplay({ ...env, DB: hanging }, out, arm(), { now: NOW });
      mock.timers.tick(RX.ATTACH_TIMER_MS);
      assert.equal(await p, out);
    } finally { mock.timers.reset(); }
    assert.deepEqual(out, replayOut([gItem(9_001)]));
    release();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(out, replayOut([gItem(9_001)]), "a late result never changes the sent object");
    const lines = warn.mock.calls.map((c) => c.arguments.join(" "));
    assert.ok(lines.includes("raise examples: replay unavailable Error"), lines.join(" / "));
    assert.ok(lines.includes("raise examples: replay timer unavailable Timeout"), lines.join(" / "));
    for (const l of lines) assert.doesNotMatch(l, /synthetic pool failure|TST/);
  } finally { warn.mock.restore(); }
});
