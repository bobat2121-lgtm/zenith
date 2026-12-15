// Phone alerts (push.js) ask the feeds themselves which items are on a list, restricted to candidate ids: the internal
// option onlyIds on index.js feed and auxiliary.js auxFeed (one more WHERE term, i.id IN json_each(?)).
//   FI-1  parity: for the portal's four queries (Coverage and Auxiliary, For You and Latest), the cards answered with
//         onlyIds = S are exactly the unrestricted page's cards that are in S, in the same order, on a world holding
//         pending, graded, skipped, held, muted, low and graded wide-net rows, S2 story copies, a grader duplicate and the
//         owner's Noise and High; also on every fail-open pass down to the plain one
//   FI-2  without onlyIds the statements and binds are byte-identical; with it no wide-count statement runs
//   FI-3  an empty or unusable id list restricts to nothing; the statements stay under D1's limits
// Synthetic rows only (Testco titles, news.example.com); catalog keys are picked by property at run time. Fixed clock.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { feedHandlers } = await import("../worker/src/index.js");
const { feedQuery } = await import("../worker/src/portal-feed.js");
const { onlyIdsJson } = await import("../worker/src/lib.js");
const { isWideNetSource, isRecordSource, isTagAffectsSource } = await import("../worker/src/records.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const TAGCOV = keys(CP).find((k) => CP[k].tag_affects === true && CP[k].role !== "rival");
const DRAIN = keys(AUX.sources).find((k) => AUX.sources[k].drain === true && !isTagAffectsSource(k) && !own(CP, k));
const ownKeys = (t) => keys(COVERED.sources).filter((k) => COVERED.sources[k] === t && !k.startsWith("edgar_") && !isRecordSource(k) && !isWideNetSource(k));
const [T] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t) && ownKeys(t).length >= 1 && (CP[TAGCOV]?.affects || []).includes(t));
const [OWN] = ownKeys(T);
const PARTNER = keys(CP).find((k) => CP[k].role === "relationship" && (CP[k].affects || []).includes(T) && !isWideNetSource(k)) || TAGCOV;

const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();
async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const warn = mock.method(console, "warn", () => {});
  try { return await fn(); } finally { warn.mock.restore(); mock.timers.reset(); }
}

let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: T, source_key: OWN, role: null, seen: ago(3 * HOUR), state: "pending", story_key: null, admit: null, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, story_key, admit) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, NULL, 0, ?, ?, ?, ?)`)
    .run(60_000 + n, it.source_key, it.ticker, `https://news.example.com/fi/${n}`, `Testco synthetic story ${n}`, it.seen, it.seen, it.seen, it.state,
      it.role, it.role ? it.ticker : null, it.story_key, it.admit).lastInsertRowid);
}
function covGrade(env, itemId, { score = 72, dup_of = null } = {}) {
  const t = env.DB.rows("SELECT ticker FROM items WHERE id = ?", itemId)[0].ticker;
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
      read_source, dup_of, graded_at) VALUES (?, ?, 'syn_run_1', 'r-syn', 'syn-model', ?, ?, 'Synthetic why', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, t, score, band, dup_of == null ? null : String(dup_of), ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const story = (env, over, score, of) => { const id = cov(env, over); if (score !== undefined) covGrade(env, id, { score, dup_of: of }); return id; };
const label = (env, id, lbl) => {
  const g = env.DB.rows("SELECT i.grade_id, COALESCE(g.ticker, i.ticker) AS t FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = ?", id)[0];
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, ?, ?, ?, ?)").run(id, lbl, g.t, g.grade_id, ago(MIN));
};
function aux(env, over = {}) {
  const n = ++seq;
  const it = { source_key: "syn_src_aux", entity_key: "synent", entity_name: "Synent (private)", status: "private", seen: ago(3 * HOUR), state: "pending",
    story_key: null, admit: null, coverage_subject: 0, ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, story_key, admit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, ?, ?, ?)`)
    .run(80_000 + n, it.source_key, it.entity_key, it.entity_name, it.status, `https://news.example.com/fa/${n}`, `Testco synthetic aux story ${n}`, it.seen,
      it.seen, it.seen, it.state, it.coverage_subject, it.story_key, it.admit).lastInsertRowid);
}
function auxGrade(env, itemId, { score = 72, dup_of = null } = {}) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags,
      confidence, read_source, dup_of, graded_at) VALUES (?, 'syn_aux', 'Synent', NULL, ?, ?, 'Synthetic aux why', '[]', '[]', 0.7, 1, ?, ?)`)
    .run(itemId, score, band, dup_of, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const astory = (env, over, score, of) => { const id = aux(env, over); if (score !== undefined) auxGrade(env, id, { score, dup_of: of ?? null }); return id; };
const auxLabel = (env, id, lbl) => env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, (SELECT grade_id FROM aux_items WHERE id = ?), ?, ?)")
  .run(id, id, lbl, ago(MIN));
const wideRow = { source_key: TAGCOV, role: CP[TAGCOV]?.role };
const wideAux = { source_key: DRAIN, entity_key: DRAIN, entity_name: "Wide net (synthetic)", status: "program" };

// One world in both pipelines.
function world() {
  seq = 0;
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS };
  const t = (h) => ago(h * HOUR);
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_src_muted', 'mute', ?)").run(t(0));
  // Coverage.
  story(env, { seen: t(10) }, 72);
  story(env, { seen: t(9.8) }, 20);
  cov(env, { seen: t(9.6) });
  story(env, { seen: t(9.5) }, 95);
  story(env, { seen: t(9.4) }, 61);
  story(env, { seen: t(9.3) }, 59);
  cov(env, { seen: t(9.2), state: "skipped" });
  cov(env, { seen: t(9.1), admit: "source_cap" });
  story(env, { seen: t(9.05), source_key: "syn_src_muted" }, 80);
  story(env, { ...wideRow, seen: t(9) }, 20);
  story(env, { ...wideRow, seen: t(8) }, 45);
  cov(env, { ...wideRow, seen: t(7.5) });
  const hi = story(env, { seen: t(7) }, 25);
  label(env, hi, "high");
  const no = story(env, { seen: t(6.9) }, 88);
  label(env, no, "noise");
  // S2 story copies: the own lane's release (tier 0) and a partner's article (tier 1) with one story key.
  story(env, { seen: t(6), story_key: "syn:story:1" }, 70);
  story(env, { source_key: PARTNER, role: CP[PARTNER]?.role, seen: t(5.9), story_key: "syn:story:1" }, 66);
  // A grader duplicate under a card, and one whose original is a Reject (shown alone, flagged).
  const host = story(env, { seen: t(5) }, 66);
  story(env, { seen: t(4.9) }, null, host);
  const rej = story(env, { seen: t(4.8) }, 10);
  story(env, { seen: t(4.7) }, null, rej);
  // Aux.
  astory(env, { seen: t(10) }, 72);
  astory(env, { seen: t(9.8) }, 20);
  aux(env, { seen: t(9.6) });
  astory(env, { seen: t(9.5) }, 93);
  aux(env, { seen: t(9.4), state: "skipped" });
  aux(env, { seen: t(9.3), admit: "source_cap" });
  astory(env, { seen: t(9.2), source_key: "syn_src_muted" }, 80);
  astory(env, { ...wideAux, seen: t(9) }, 20);
  astory(env, { ...wideAux, seen: t(8) }, 55);
  aux(env, { ...wideAux, seen: t(7.5) });
  aux(env, { seen: t(7.2), coverage_subject: 1 });
  const ahi = astory(env, { seen: t(7) }, 25);
  auxLabel(env, ahi, "high");
  const ano = astory(env, { seen: t(6.9) }, 91);
  auxLabel(env, ano, "noise");
  const ahost = astory(env, { seen: t(5) }, 66);
  astory(env, { seen: t(4.9) }, null, ahost);
  astory(env, { seen: t(4.8), story_key: "syn:astory:1" }, 64);
  astory(env, { seen: t(4.7), story_key: "syn:astory:1" }, 62);
  return env;
}

const MODES = [["coverage", "foryou"], ["coverage", "latest"], ["aux", "foryou"], ["aux", "latest"]];
const allIds = (env, pipeline) => env.DB.rows(`SELECT id FROM ${pipeline === "aux" ? "aux_items" : "items"} ORDER BY id`).map((r) => r.id);
async function cards(env, pipeline, mode, opts) {
  const res = await feedHandlers(env)[pipeline](feedQuery({ mode, limit: 200 }), opts);
  assert.equal(res.status, 200);
  return (await res.json()).items.map((r) => r.item_id);
}
// Subsets of the ids: every id, none, each third, and a few fixed picks.
function subsets(ids) {
  return [ids, ids.filter((_, i) => i % 3 === 0), ids.filter((_, i) => i % 3 === 1), ids.filter((_, i) => i % 2 === 0), ids.slice(0, 5), ids.slice(-7)];
}

test("FI-1: for each of the portal's four queries, onlyIds = S answers exactly the unrestricted cards in S, in order", () => frozen(async () => {
  assert.ok(T && OWN && TAGCOV && DRAIN, "catalog keys found");
  const env = world();
  for (const [pipeline, mode] of MODES) {
    const full = await cards(env, pipeline, mode);
    assert.ok(full.length >= 6, `${pipeline} ${mode}: the page holds cards (${full.length})`);
    for (const s of subsets(allIds(env, pipeline))) {
      const set = new Set(s);
      const got = await cards(env, pipeline, mode, { onlyIds: s.slice(0, 100) });
      assert.deepEqual(got, full.filter((id) => set.has(id) && s.slice(0, 100).includes(id)), `${pipeline} ${mode} S=${s.length}`);
    }
  }
  // The lists differ where they should (not a vacuous parity).
  const fyC = await cards(env, "coverage", "foryou"), laC = await cards(env, "coverage", "latest");
  assert.ok(laC.some((id) => !fyC.includes(id)) && fyC.length < laC.length);
}));

// Fails the first k main statements of a feed (the ones ordered by pinned), so the feed takes its fail-open passes.
function failing(env, k) {
  let n = 0;
  const d = env.DB;
  return { ...env, DB: { db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), batch: (s) => d.batch(s),
    prepare(sql) { if (/ORDER BY pinned DESC/.test(sql) && n++ < k) throw new Error("synthetic D1 failure"); return d.prepare(sql); } } };
}

test("FI-1: parity holds on every fail-open pass, down to the plain one (the plain pass keeps the restriction)", () => frozen(async () => {
  const env = world();
  for (const [pipeline, mode] of MODES) {
    let reachedPlain = false;
    for (let k = 1; k <= 4; k++) {
      let full;
      try { full = await cards(failing(env, k), pipeline, mode); } catch { reachedPlain = true; break; }
      for (const s of subsets(allIds(env, pipeline)).slice(1, 4)) {
        const got = await cards(failing(env, k), pipeline, mode, { onlyIds: s });
        assert.deepEqual(got, full.filter((id) => s.includes(id)), `${pipeline} ${mode} k=${k}`);
      }
    }
    assert.ok(reachedPlain, `${pipeline} ${mode}: the plain pass was reached and checked`);
  }
}));

function spy(env) {
  const seen = [];
  const d = env.DB;
  return { env: { ...env, DB: { db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s), batch: (s) => d.batch(s),
    prepare(sql) { const st = d.prepare(sql); return { bind: (...b) => { seen.push({ sql, b }); return st.bind(...b); }, all: () => { seen.push({ sql, b: [] }); return st.all(); },
      first: (c) => { seen.push({ sql, b: [] }); return st.first(c); }, run: () => st.run() }; } } }, seen };
}

test("FI-2: without onlyIds the statements and binds are byte-identical to a call with no options; with it no wide-count statement runs", () => frozen(async () => {
  const env = world();
  for (const [pipeline, mode] of MODES) {
    const a = spy(env), b = spy(env);
    await feedHandlers(a.env)[pipeline](feedQuery({ mode, limit: 200 }));
    await feedHandlers(b.env)[pipeline](feedQuery({ mode, limit: 200 }), {});
    assert.deepEqual(b.seen, a.seen, `${pipeline} ${mode}`);
    assert.ok(a.seen.every((s) => !s.sql.includes("json_each(?)")), "no restriction term");
    const c = spy(env);
    await feedHandlers(c.env)[pipeline](feedQuery({ mode, limit: 200 }), { onlyIds: [1, 2, 3] });
    if (mode === "latest") assert.ok(a.seen.length > c.seen.length, `${pipeline}: the wide count is not read when restricted`);
    assert.ok(c.seen.some((s) => s.sql.includes("i.id IN (SELECT value FROM json_each(?))") && s.b.includes("[1,2,3]")));
  }
}));

test("FI-3: onlyIdsJson keeps distinct positive safe integers (at most 100); an empty or unusable list restricts to nothing", () => frozen(async () => {
  assert.equal(onlyIdsJson(undefined), null);
  assert.equal(onlyIdsJson("1,2"), null);
  assert.equal(onlyIdsJson([3, "4", 3, 0, -1, 1.5, "x", "07", Number.MAX_SAFE_INTEGER + 2]), "[3,4]");
  assert.equal(JSON.parse(onlyIdsJson(Array.from({ length: 150 }, (_, i) => i + 1))).length, 100);
  const env = world();
  for (const [pipeline, mode] of MODES) {
    assert.deepEqual(await cards(env, pipeline, mode, { onlyIds: [] }), [], `${pipeline} ${mode}: []`);
    assert.deepEqual(await cards(env, pipeline, mode, { onlyIds: ["x", -3] }), [], `${pipeline} ${mode}: unusable`);
  }
}));
