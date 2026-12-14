// Grade ledger lane C, GL-C5: the gentle lift's maths (worker/src/lift.js), its SQL text and
// the admin preview. LF-1 the constants are tune-math.js's; LF-2 one or two raises lift
// nothing; LF-3 the lift table; LF-4 nothing moves down; LF-5 one label moves a scope or a
// card a bounded amount; LF-6 a labelled or ungraded card is never lifted; LF-7 non-raise
// labels never change a lift; LF-8 latest label per card and the age limit; LF-9 the SQL
// text is safe and bounded; LF-19 a non-raise label lowers nothing; LF-14 the preview;
// LF-15 the label reads still run with a later phase's owner-grade columns.
// Synthetic data only (TST / TS2, example.com, syn_* sources).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, spyDb, TOKENS, ORIGIN } from "./helpers/portal.js";

const lift = await import("../worker/src/lift.js");
const { TUNE, scopeOffset, round1 } = await import("../worker/src/tune-math.js");
const { RAISE_RANK } = await import("../worker/src/raise.js");

const DAY = 86_400_000, HOUR = 3_600_000;
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const iso = (ms) => new Date(NOW - ms).toISOString();

// This file's own seeded PRNG (no shared helper).
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let seq = 0;
// One label row as L1 / L2 read it. A fresh item unless item_id is given.
const row = (over = {}) => {
  const n = ++seq;
  return { id: n, item_id: 10_000 + n, ticker: "TST", label: "medium", created_at: iso(0), grade_id: n, score: 50, source_key: "syn_a", entity_key: "synthco", ...over };
};
const build = (cov = [], aux = [], now = NOW) => lift.buildLift({ coverage: cov, aux }, { now });
const scopeLift = (L, kind, key, p = "coverage") => L.scopes.find((s) => s.pipeline === p && s.scope_kind === kind && s.scope_key === key)?.lift ?? 0;
const card = (over = {}) => ({ pipeline: "coverage", label: null, score: 50, source_key: "syn_a", ticker: "TST", entity_key: "synthco", ...over });
// The label that gives a raise residual r (r > 0), or a dropped row (r <= 0).
const LABEL_OF = { 40: ["medium", 30], 20: ["medium", 50], 10: ["medium", 60], 5: ["medium", 65], 0: ["medium", 75], [-5]: ["low", 74], [-20]: ["noise", 49] };

test("LF-1: the lift uses tune-math.js TUNE and scopeOffset, Part F's numbers; only RAISE_LIFT exactly \"on\" turns it on; lift.js imports tune-math, raise and lib only", () => {
  // A scope's lift is scopeOffset's own number: K, K0, H, R, MIN_R, RAMP and the caps all come from TUNE.
  const rows = [10, 20, 30, 40].map((d, k) => row({ score: 40 + k * 5, created_at: iso(d * DAY) }));
  const L = build(rows);
  const grades = rows.map((r) => ({ r: Math.max(0, RAISE_RANK.medium - r.score), age: (NOW - Date.parse(r.created_at)) / DAY }));
  assert.equal(scopeLift(L, "source", "syn_a"), scopeOffset(grades, { kind: "source" }).from_grades);
  assert.equal(scopeLift(L, "company", "TST"), scopeOffset(grades, { kind: "entity" }).from_grades);
  // Caps: a scope at most TUNE.CAP (source 6, company 4 = entity), a card TUNE.CARD_CAP, never to TUNE.LEAD.
  const many = build(Array.from({ length: 30 }, () => row({ score: 10 })));
  assert.equal(scopeLift(many, "source", "syn_a"), TUNE.CAP.source);
  assert.equal(scopeLift(many, "company", "TST"), TUNE.CAP.entity);
  assert.equal(lift.cardLift(card({ score: 20 }), many), TUNE.CARD_CAP);
  assert.equal(lift.cardLift(card({ score: 85 }), many), TUNE.LEAD - 1 - 85);
  assert.equal(lift.cardLift(card({ score: TUNE.LEAD }), many), 0);
  assert.deepEqual([TUNE.K, TUNE.CAP.source, TUNE.CAP.entity, TUNE.CARD_CAP, TUNE.H, TUNE.MAX_AGE_DAYS, TUNE.LEAD], [3, 6, 4, 8, 30, 120, 90]);
  for (const v of [undefined, null, "", "off", "ON", "On", " on", "on ", "true", "1", "yes"]) assert.equal(lift.liftOn({ RAISE_LIFT: v }), false, JSON.stringify(v));
  assert.equal(lift.liftOn({ RAISE_LIFT: "on" }), true);
  assert.equal(lift.liftOn(undefined), false);
  assert.match(lift.LIFT_UNIVERSE, /^u[0-9]{1,6}$/);
  const src = readFileSync(new URL("../worker/src/lift.js", import.meta.url), "utf8");
  assert.deepEqual([...src.matchAll(/^\s*import\s[^;]*?from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]).sort(), ["label-live.js", "lib.js", "raise.js", "tune-math.js"]); // label-live.js: LABEL_REMOVE (no imports of its own)
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|REPLACE)\b/, "lift.js writes nothing");
});

test("LF-2: one raise alone, or two, moves no other card: every scope lift is 0 and every card's lift is 0", () => {
  for (const n of [1, 2]) {
    for (const [r, [label, score]] of Object.entries(LABEL_OF)) {
      for (const lbl of [label, "high", "too_low"]) {
        const L = build(Array.from({ length: n }, () => row({ label: lbl, score })), Array.from({ length: n }, () => row({ label: lbl, score })));
        assert.deepEqual(L.scopes, [], `${n} x ${lbl} on ${score} (r ${r})`);
        for (let s = 0; s <= 100; s += 7) {
          assert.equal(lift.cardLift(card({ score: s }), L), 0);
          assert.equal(lift.cardLift(card({ pipeline: "aux", score: s }), L), 0);
        }
      }
    }
  }
});

test("LF-3: the lift table (fresh raises on one source and one company) and its fade reproduce exactly", () => {
  const TABLE = {
    5: { source: [0, 0, 0.5, 1.1, 1.9, 2.1, 2.3, 2.5], company: [0, 0, 0.5, 1.1, 1.9, 2.1, 2.3, 2.5], card: [0, 0, 1, 2.2, 3.8, 4.2, 4.6, 5] },
    10: { source: [0, 0, 0.9, 2.2, 3.8, 4.3, 4.7, 5], company: [0, 0, 0.9, 2.2, 3.8, 4, 4, 4], card: [0, 0, 1.8, 4.4, 7.6, 8, 8, 8] },
    20: { source: [0, 0, 1.8, 4, 6, 6, 6, 6], company: [0, 0, 1.3, 2.7, 4, 4, 4, 4], card: [0, 0, 3.1, 6.7, 8, 8, 8, 8] },
  };
  for (const [r, want] of Object.entries(TABLE)) {
    const [label, score] = LABEL_OF[r];
    const got = { source: [], company: [], card: [] };
    for (let n = 1; n <= 8; n++) {
      for (const p of ["coverage", "aux"]) {
        const rows = Array.from({ length: n }, () => row({ label, score }));
        const L = p === "aux" ? build([], rows) : build(rows);
        const company = scopeLift(L, "company", p === "aux" ? "synthco" : "TST", p);
        if (p === "coverage") { got.source.push(scopeLift(L, "source", "syn_a")); got.company.push(company); got.card.push(lift.cardLift(card({ score: 40 }), L)); }
        else assert.equal(lift.cardLift(card({ pipeline: "aux", score: 40 }), L), want.card[n - 1], `aux ${r} x ${n}`);
      }
    }
    assert.deepEqual(got, want, `residual ${r}`);
  }
  // Five raises of 20 with no new raise: 6 and 4 at day 0, 3.1 and 2 at day 15, 0.8 and 0.7 at day 30, nothing at day 45.
  for (const [d, s, c] of [[0, 6, 4], [15, 3.1, 2], [30, 0.8, 0.7], [45, 0, 0]]) {
    const L = build(Array.from({ length: 5 }, () => row({ created_at: iso(d * DAY) })));
    assert.deepEqual([scopeLift(L, "source", "syn_a"), scopeLift(L, "company", "TST")], [s, c], `day ${d}`);
  }
});

// A random label set: all six labels, ages 0-200 days, scores 0-100 or none, three sources,
// two companies and two entities, a few cards labelled more than once.
function randomRows(rnd, n) {
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const cov = [], aux = [];
  const items = [];
  for (let k = 0; k < n; k++) {
    const again = items.length && rnd() < 0.2 ? pick(items) : null;
    const it = again || { item: 20_000 + k, ticker: pick(["TST", "TS2"]), source: pick(["syn_a", "syn_b", "syn_c"]), entity: pick(["synthco", "otherco"]), aux: rnd() < 0.4 };
    if (!again) items.push(it);
    const r = row({ item_id: it.item, ticker: it.ticker, source_key: it.source, entity_key: it.entity, label: pick(["high", "medium", "low", "noise", "too_high", "too_low"]),
      created_at: iso(Math.floor(rnd() * 200 * DAY)), score: rnd() < 0.1 ? null : Math.floor(rnd() * 101), grade_id: rnd() < 0.05 ? null : 1 });
    (it.aux ? aux : cov).push(r);
  }
  return { cov, aux };
}
const randomCards = (rnd, n) => Array.from({ length: n }, () => ({
  pipeline: rnd() < 0.5 ? "coverage" : "aux", label: null, score: rnd() < 0.05 ? null : Math.floor(rnd() * 101),
  source_key: ["syn_a", "syn_b", "syn_c", "syn_z"][Math.floor(rnd() * 4)], ticker: ["TST", "TS2"][Math.floor(rnd() * 2)], entity_key: ["synthco", "otherco"][Math.floor(rnd() * 2)],
}));

test("LF-4: nothing moves down (500 seeds): every scope lift >= 0; every card's lift >= 0; placed >= score, <= 89 under 90, = score at 90+", () => {
  let lifted = 0;
  for (let s = 1; s <= 500; s++) {
    const rnd = mulberry32(s);
    const { cov, aux } = randomRows(rnd, 10 + Math.floor(rnd() * 60));
    const L = build(cov, aux);
    for (const x of L.scopes) assert.ok(x.lift > 0 && x.lift <= TUNE.CAP[x.scope_kind === "source" ? "source" : "entity"], JSON.stringify(x));
    for (const c of randomCards(rnd, 30)) {
      const a = lift.cardLift(c, L);
      assert.ok(a >= 0 && a <= TUNE.CARD_CAP, `seed ${s}: ${a}`);
      if (c.score === null) { assert.equal(a, 0); continue; }
      const placed = c.score + a;
      assert.ok(placed >= c.score);
      if (c.score < TUNE.LEAD) assert.ok(placed <= TUNE.LEAD - 1, `seed ${s}: ${c.score} + ${a}`);
      else assert.equal(placed, c.score);
      if (a > 0) lifted++;
    }
  }
  assert.ok(lifted > 300, `not vacuous: ${lifted} cards lifted`);
});

test("LF-5: one more label moves a source by at most 2.7, a company by 2.1, a card by 4.8 (every sequence of 6 from -20, -5, 0, 5, 10, 20, 40); totals at most 6, 4, 8", () => {
  const VALUES = [-20, -5, 0, 5, 10, 20, 40];
  const memo = new Map();
  // The labels of a prefix are on distinct fresh cards of one source and company, so the lift
  // depends on the multiset of their residuals only.
  const at = (vals) => {
    const k = [...vals].sort((a, b) => a - b).join(",");
    if (!memo.has(k)) {
      const L = build(vals.map((v) => row({ label: LABEL_OF[v][0], score: LABEL_OF[v][1] })));
      memo.set(k, [scopeLift(L, "source", "syn_a"), scopeLift(L, "company", "TST"), lift.cardLift(card({ score: 40 }), L)]);
    }
    return memo.get(k);
  };
  const max = [0, 0, 0], top = [0, 0, 0];
  let n = 0;
  const walk = (prefix) => {
    const here = at(prefix);
    for (let i = 0; i < 3; i++) top[i] = Math.max(top[i], here[i]);
    if (prefix.length === 6) return;
    for (const v of VALUES) {
      const next = at([...prefix, v]);
      for (let i = 0; i < 3; i++) max[i] = Math.max(max[i], Math.abs(round1(next[i] - here[i])));
      n++;
      walk([...prefix, v]);
    }
  };
  walk([]);
  assert.ok(n > 100_000, `${n} steps`);
  assert.ok(max[0] <= TUNE.MAX_STEP.source && max[1] <= TUNE.MAX_STEP.entity && max[2] <= TUNE.MAX_STEP.card, JSON.stringify(max));
  assert.ok(top[0] <= TUNE.CAP.source && top[1] <= TUNE.CAP.entity && top[2] <= TUNE.CARD_CAP, JSON.stringify(top));
  assert.ok(max[0] > 1 && top[2] === TUNE.CARD_CAP, "not vacuous");
});

test("LF-6: a card the owner labelled (any label) is never lifted; nor an ungraded card, nor a Lead", () => {
  const L = build(Array.from({ length: 6 }, () => row({ score: 40 })), Array.from({ length: 6 }, () => row({ score: 40 })));
  assert.equal(lift.cardLift(card(), L), 8);
  assert.equal(lift.cardLift(card({ pipeline: "aux" }), L), 8);
  for (const p of ["coverage", "aux"]) {
    for (const label of ["high", "medium", "low", "noise", "too_high", "too_low"]) assert.equal(lift.cardLift(card({ pipeline: p, label }), L), 0, `${p} ${label}`);
    for (const score of [null, undefined, "", "x"]) assert.equal(lift.cardLift(card({ pipeline: p, score }), L), 0, `${p} ${score}`);
    for (const score of [90, 95, 100]) assert.equal(lift.cardLift(card({ pipeline: p, score }), L), 0);
  }
  assert.equal(lift.cardLift(card(), null), 0);
});

test("LF-7: Low, Noise and Too high never create a lift; three raises then three Lows leave the lift as three raises alone", () => {
  for (const label of ["low", "noise", "too_high"]) {
    for (const score of [10, 50, 75, 95]) {
      const L = build(Array.from({ length: 12 }, () => row({ label, score })), Array.from({ length: 12 }, () => row({ label, score })));
      assert.deepEqual(L.scopes, [], `${label} on ${score}`);
    }
  }
  const raises = Array.from({ length: 3 }, (_, k) => row({ score: 50, created_at: iso((k + 2) * HOUR) }));
  const alone = build(raises);
  assert.ok(scopeLift(alone, "source", "syn_a") > 0);
  // Lows on three other cards of the same source and company, later.
  const others = Array.from({ length: 3 }, () => row({ label: "low", score: 75, created_at: iso(HOUR) }));
  assert.deepEqual(build([...raises, ...others]).scopes, alone.scopes);
  // And Lows on the same three cards, later: a non-raise label never takes a lift away.
  const same = raises.map((r) => row({ item_id: r.item_id, label: "low", score: 75, created_at: iso(HOUR) }));
  assert.deepEqual(build([...raises, ...same]).scopes, alone.scopes);
  assert.equal(lift.cardLift(card({ score: 60 }), build([...raises, ...others, ...same])), lift.cardLift(card({ score: 60 }), alone));
});

test("LF-8: relabelling one card three times counts once (latest per card); a label older than 120 days counts for nothing", () => {
  const one = row({ score: 50 });
  const thrice = [one, row({ item_id: one.item_id, score: 50, created_at: iso(HOUR) }), row({ item_id: one.item_id, score: 50, created_at: iso(2 * HOUR) })];
  assert.deepEqual(build(thrice).scopes, [], "one card is one raise");
  const two = [row({ score: 50 }), row({ score: 50 })];
  const three = build([...two, row({ score: 50 })]);
  assert.deepEqual(build([...two, ...thrice]).scopes, three.scopes);
  // Coverage: the same item under two tickers is two cards for the companies, one for its source.
  const dual = [row({ item_id: 1, ticker: "TST" }), row({ item_id: 1, ticker: "TS2" }), row({ item_id: 2, ticker: "TST" }), row({ item_id: 3, ticker: "TST" })];
  const D = build(dual);
  assert.equal(D.scopes.find((s) => s.scope_kind === "source").n_labels, 3);
  assert.equal(D.scopes.find((s) => s.scope_kind === "company" && s.scope_key === "TST").n_labels, 3);
  // Age: 120 days is in force, 121 is not.
  assert.ok(scopeLift(build([...two, row({ score: 50, created_at: iso(120 * DAY) })]), "source", "syn_a") >= 0);
  assert.deepEqual(build([...two, row({ score: 50, created_at: iso(121 * DAY) })]).scopes, []);
  assert.ok(build([...two, row({ score: 50, created_at: iso(119 * DAY) })]).scopes.length > 0);
  // A label on a card with no scored grade, or no grade id, counts for nothing.
  assert.deepEqual(build([...two, row({ score: null })]).scopes, []);
  assert.deepEqual(build([...two, row({ grade_id: null })]).scopes, []);
});

test("LF-9: liftSql inlines only safe keys (others skipped and counted), returns the score unchanged with no scope, and adds no bind", () => {
  const bad = ["syn'a", "syn a", "x".repeat(121), "syn;a", "", 'syn"a'];
  const rows = [];
  for (const key of ["syn_ok", ...bad]) for (let k = 0; k < 4; k++) rows.push(row({ source_key: key, ticker: "TST", score: 40 }));
  const L = build(rows);
  assert.equal(L.skipped_keys, bad.length - 1, "the empty key is no scope at all");
  const sql = lift.liftSql(L, { pipeline: "coverage", score: "S", label: "lf.label", source: "i.source_key", company: "COALESCE(g.ticker, i.ticker)" });
  assert.match(sql, /WHEN 'syn_ok' THEN \d+/);
  assert.match(sql, /WHEN 'TST' THEN \d+/);
  for (const k of bad.filter(Boolean)) assert.ok(!sql.includes(k), k);
  assert.equal((sql.match(/'/g) || []).length, 4, "two quoted keys, nothing else quoted");
  assert.doesNotMatch(sql, /\?/, "no bind");
  // A hand-made lift with an unsafe key still writes no quote into the SQL.
  const hand = { coverage: { source: new Map([["x' OR 1=1 --", 50], ["syn_b", 20]]), company: new Map() } };
  const h = lift.liftSql(hand, { pipeline: "coverage", score: "S", label: "L", source: "a", company: "b" });
  assert.ok(!h.includes("OR 1=1") && h.includes("WHEN 'syn_b' THEN 20"));
  assert.equal(lift.cardLift({ pipeline: "coverage", score: 50, source_key: "x' OR 1=1 --", ticker: "TST" }, hand), 0, "cardLift skips what liftSql skips");
  assert.equal(lift.cardLift({ pipeline: "coverage", score: 50, source_key: "syn_b", ticker: "TST" }, hand), 2);
  for (const empty of [build([]), null, undefined, { coverage: { source: new Map(), company: new Map() } }]) {
    assert.equal(lift.liftSql(empty, { pipeline: "coverage", score: "S", label: "L", source: "a", company: "b" }), "S");
  }
});

test("LF-9: the SQL fragment and cardLift give the same number for every score, label and scope (node:sqlite)", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE g (score INTEGER, label TEXT, src TEXT, co TEXT)");
  const rnd = mulberry32(7);
  const { cov } = randomRows(rnd, 200);
  for (let k = 0; k < 40; k++) cov.push(row({ source_key: "syn_a", ticker: "TST", score: 40 + k }));
  const L = build(cov);
  assert.ok(L.scopes.length >= 2);
  const ins = db.prepare("INSERT INTO g VALUES (?, ?, ?, ?)");
  for (let s = 0; s <= 100; s++) for (const label of [null, "low"]) for (const src of ["syn_a", "syn_b", "syn_c", "syn_z", null]) for (const co of ["TST", "TS2"]) ins.run(s, label, src, co);
  ins.run(null, null, "syn_a", "TST");
  const expr = lift.liftSql(L, { pipeline: "coverage", score: "g.score", label: "g.label", source: "g.src", company: "g.co" });
  for (const r of db.prepare(`SELECT score, label, src, co, ${expr} AS p FROM g`).all()) {
    const a = lift.cardLift({ pipeline: "coverage", label: r.label, score: r.score, source_key: r.src, ticker: r.co }, L);
    if (r.score === null) { assert.equal(r.p, null); continue; }
    assert.equal(r.p, r.score + a, JSON.stringify(r));
  }
});

test("LF-9: 200 scopes of 40-character keys keep the whole feed statement under 60,000 bytes; past 200 the rest is dropped and counted", async () => {
  const { worker } = await loadWorkerModule();
  const covered = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8")).tickers;
  const [T] = covered.filter((t) => /^[A-Z]{3,5}$/.test(t));
  const env = sessionEnv({ RAISE_LIFT: "on" });
  const D = env.DB.db;
  let n = 0;
  for (let s = 0; s < 205; s++) {
    const key = `syn_${String(s).padStart(3, "0")}_${"k".repeat(32)}`;
    assert.equal(key.length, 40);
    for (let k = 0; k < 3; k++) {
      n++;
      const id = Number(D.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts)
        VALUES (?, ?, ?, ?, 'synthetic', ?, 1, ?, 'pending', 0)`).run(n, key, T, `https://example.com/s/${n}`, iso(DAY), iso(DAY)).lastInsertRowid);
      const gid = Number(D.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at)
        VALUES (?, ?, 'run-1', 'r-test', 'm', 40, 'borderline', 'w', '[]', 1, ?)`).run(id, T, iso(DAY)).lastInsertRowid);
      D.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
      D.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, 'medium', ?, ?, ?)").run(id, T, gid, iso(HOUR));
      const aid = Number(D.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts, coverage_subject)
        VALUES (?, ?, ?, 'E', 'private', ?, 'synthetic', ?, ?, 'pending', 0, 0)`).run(n, key, `ent_${s}`, `https://example.com/as/${n}`, iso(DAY), iso(DAY)).lastInsertRowid);
      const ag = Number(D.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, read_source, graded_at)
        VALUES (?, 'aux-1', 'E', 40, 'borderline', 'w', '[]', '[]', 1, ?)`).run(aid, iso(DAY)).lastInsertRowid);
      D.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(ag, aid);
      D.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, ?, 'medium', ?)").run(aid, ag, iso(HOUR));
    }
  }
  const L = lift.buildLift({ coverage: env.DB.db.prepare(lift.LIFT_LABELS_SQL.coverage).all(iso(120 * DAY)), aux: env.DB.db.prepare(lift.LIFT_LABELS_SQL.aux).all(iso(120 * DAY)) }, { now: NOW });
  assert.equal(L.coverage.source.size + L.coverage.company.size, 200);
  assert.equal(L.aux.source.size + L.aux.company.size, 200);
  assert.equal(L.truncated, (206 - 200) + (410 - 200), "205 sources and one company; 205 sources and 205 entities");
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
  for (const path of ["/v1/feed?min_score=70", "/v1/aux/feed?min_score=70"]) {
    const spy = spyDb(env.DB);
    const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), { ...env, DB: spy });
    assert.equal(r.status, 200);
    const feedSql = spy.seen.find((s) => /\/ 10\.0 END\)/.test(s));
    assert.ok(feedSql, `${path}: the lift is in the statement`);
    assert.equal((feedSql.match(/ WHEN '/g) || []).length, 200, path);
    assert.ok(feedSql.length < 60_000, `${path}: ${feedSql.length} bytes`);
    assert.ok(JSON.parse(await r.text()).items.length > 0);
  }
  } finally {
    mock.timers.reset();
  }
});

test("LF-19: a non-raise label lowers nothing (500 seeds): one more Low, Noise or Too high on any card, or a raise that moved nothing, leaves every scope lift and every other card's lift equal", () => {
  let changedSomething = 0;
  for (let s = 1; s <= 500; s++) {
    const rnd = mulberry32(1000 + s);
    const { cov, aux } = randomRows(rnd, 10 + Math.floor(rnd() * 60));
    const cards = randomCards(rnd, 20);
    const before = build(cov, aux);
    const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
    const target = rnd() < 0.5 ? "aux" : "coverage";
    const list = target === "aux" ? aux : cov;
    const on = list.length && rnd() < 0.7 ? pick(list) : null; // an existing labelled card, else a new one
    const kind = pick(["low", "noise", "too_high", "medium0", "high0"]);
    const [label, score] = kind === "medium0" ? ["medium", 70 + Math.floor(rnd() * 31)] : kind === "high0" ? ["high", 90 + Math.floor(rnd() * 11)] : [kind, Math.floor(rnd() * 101)];
    const add = row({ ...(on ? { item_id: on.item_id, ticker: on.ticker, source_key: on.source_key, entity_key: on.entity_key } : {}), label, score, created_at: iso(Math.floor(rnd() * 10 * HOUR)) });
    const after = target === "aux" ? build(cov, [...aux, add]) : build([...cov, add], aux);
    assert.deepEqual(after.scopes, before.scopes, `seed ${s}: ${label} on ${score}`);
    for (const c of cards) assert.equal(lift.cardLift(c, after), lift.cardLift(c, before), `seed ${s}`);
    if (before.scopes.length) changedSomething++;
  }
  assert.ok(changedSomething > 50, `not vacuous: ${changedSomething} seeds had a lift`);
});

// --- LF-14, LF-15: the preview route and the label reads through the Worker -------------------------
const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8")).tickers;
const [CT] = COVERED.filter((t) => /^[A-Z]{3,5}$/.test(t));

function previewFixture() {
  const env = sessionEnv();
  const D = env.DB.db;
  let n = 0;
  const add = (ticker, source, score, seen) => {
    n++;
    const id = Number(D.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts)
      VALUES (?, ?, ?, ?, 'synthetic', ?, 1, ?, 'pending', 0)`).run(500 + n, source, ticker, `https://example.com/p/${n}`, seen, seen).lastInsertRowid);
    if (score === undefined) return { id, gid: null };
    const gid = Number(D.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at)
      VALUES (?, ?, 'run-1', 'r-test', 'm', ?, 'borderline', 'w', '[]', 1, ?)`).run(id, ticker, score, seen).lastInsertRowid);
    D.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
    return { id, gid };
  };
  const lbl = (x, label, ticker, at) => D.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, ?, ?, ?, ?)").run(x.id, label, ticker, x.gid, at);
  // Three raises of 20, five days ago, and a raise of 1 an hour ago: the lift falls a little today.
  for (let k = 0; k < 3; k++) lbl(add(CT, "syn_a", 50, iso(6 * DAY)), "medium", CT, iso(5 * DAY));
  lbl(add(CT, "syn_a", 69, iso(2 * HOUR)), "medium", CT, iso(HOUR));
  lbl(add(CT, "syn_a", 66, iso(3 * HOUR)), "low", CT, iso(HOUR));
  const cards = {};
  for (const [k, s] of [["s68", 68], ["s69", 69], ["s60", 60], ["s85", 85], ["s30", 30], ["s92", 92]]) cards[k] = add(CT, "syn_a", s, iso(DAY)).id;
  cards.outside = add("TSTX", "syn_a", 66, iso(DAY)).id;
  cards.other = add(CT, "syn_b", 66, iso(10 * DAY)).id; // the company's lift only
  // Auxiliary: four raises of 20 on syn_c / synthco; one unlabelled 66 of synthco, one of another entity and source.
  const addA = (entity, source, score, seen) => {
    n++;
    const id = Number(D.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts, coverage_subject)
      VALUES (?, ?, ?, 'E', 'private', ?, 'synthetic', ?, ?, 'pending', 0, 0)`).run(500 + n, source, entity, `https://example.com/pa/${n}`, seen, seen).lastInsertRowid);
    const gid = Number(D.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, read_source, graded_at)
      VALUES (?, 'aux-1', 'E', ?, 'borderline', 'w', '[]', '[]', 1, ?)`).run(id, score, seen).lastInsertRowid);
    D.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
    return { id, gid };
  };
  for (let k = 0; k < 4; k++) {
    const x = addA("synthco", "syn_c", 50, iso(6 * DAY));
    D.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, ?, 'medium', ?)").run(x.id, x.gid, iso(2 * DAY));
  }
  cards.aux66 = addA("synthco", "syn_e", 66, iso(DAY)).id;
  cards.auxOther = addA("otherco", "syn_e", 66, iso(DAY)).id;
  return { env, cards };
}
async function preview(worker, env, path = "/v1/admin/lift-preview", token = TOKENS.ADMIN_TOKEN) {
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), env);
  return { status: r.status, body: await r.json() };
}

test("LF-14: the admin preview lists scopes and cards with the switch off, counts what would enter and leave For You at 70, moves nothing down and writes nothing", async () => {
  const { worker } = await loadWorkerModule();
  const { env, cards } = previewFixture();
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const spy = spyDb(env.DB);
    const r = await preview(worker, { ...env, DB: spy });
    assert.equal(r.status, 200);
    const b = r.body;
    assert.equal(b.switch, "off");
    assert.equal(b.window_days, 14);
    assert.deepEqual(b.params, { k: 3, cap_source: 6, cap_company: 4, card_cap: 8, half_life_days: 30, max_age_days: 120 });
    assert.deepEqual(b.labels_in_force, { coverage: 4, aux: 4 }, "four raises each; the Low is not counted");
    assert.deepEqual(b.scopes.map((s) => [s.pipeline, s.scope_kind, s.scope_key === CT ? "TST" : s.scope_key, s.n_labels, s.n_agree, s.applied]).sort(),
      [["aux", "company", "synthco", 4, 4, true], ["aux", "source", "syn_c", 4, 4, true], ["coverage", "company", "TST", 4, 3, true], ["coverage", "source", "syn_a", 4, 3, true]]);
    assert.ok(b.scopes.every((s) => s.lift > 0));
    const want = new Set([cards.s68, cards.s69, cards.s60, cards.s85, cards.s30, cards.other, cards.aux66]);
    assert.deepEqual(new Set(b.cards.map((c) => c.item_id)), want, "the lifted cards; not the Lead, not outside the universe, not the labelled ones");
    assert.deepEqual(b.cards_checked, { coverage: 6, aux: 1 }, "the window: syn_a and the company; under 90; in the universe; unlabelled");
    assert.deepEqual(b.would_move, { coverage: 6, aux: 1 });
    assert.deepEqual(b.would_enter_for_you_70, { coverage: 1, aux: 0 }, "the 69");
    assert.deepEqual(b.would_leave_for_you_70, { coverage: 1, aux: 0 }, "the 68: the newest raise lowered the average a little");
    assert.equal(b.moved_down, 0);
    for (const c of b.cards) {
      assert.ok(c.lifted > 0 && c.placed === round1(c.score + c.lifted) && c.placed <= 89);
      assert.equal(c.crosses_70, c.score < 70 && c.placed >= 70);
    }
    assert.equal(b.max_move, Math.max(...b.cards.map((c) => c.lifted)));
    assert.ok(spy.seen.length >= 3 && spy.seen.every((s) => !/\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(s)), "read-only");
    assert.ok(spy.seen.every((s) => s.includes("/* gl-c */")), "every statement carries the lane's marker");
    // The switch on: the same numbers, switch "on"; days clamps to 1-30.
    const on = await preview(worker, { ...env, RAISE_LIFT: "on" });
    assert.equal(on.body.switch, "on");
    assert.deepEqual({ ...on.body, switch: "off" }, b);
    assert.equal((await preview(worker, env, "/v1/admin/lift-preview?days=99")).body.window_days, 30);
    assert.equal((await preview(worker, env, "/v1/admin/lift-preview?days=0")).body.window_days, 1);
    assert.equal((await preview(worker, env, "/v1/admin/lift-preview?days=1")).body.cards_checked.coverage, 5, "the 10-day-old card is outside one day");
    // Admin only.
    assert.equal((await preview(worker, env, undefined, TOKENS.APP_TOKEN)).status, 403);
    assert.equal((await preview(worker, env, undefined, TOKENS.GRADER_TOKEN)).status, 403);
    assert.equal((await preview(worker, env, undefined, null)).status, 401);
  } finally {
    mock.timers.reset();
  }
});

test("LF-14: with no lift in force the preview reads only the two label statements", async () => {
  const { worker } = await loadWorkerModule();
  const env = sessionEnv();
  const spy = spyDb(env.DB);
  const r = await preview(worker, { ...env, DB: spy });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.scopes, r.body.cards, r.body.would_move, r.body.moved_down], [[], [], { coverage: 0, aux: 0 }, 0]);
  assert.equal(spy.seen.length, 2);
});

test("LF-14: the preview checks only cards For You can show (no muted source, no held card, no auxiliary rival twin) and crosses 70 at the For You score (a demoted source counts its demote points): would_enter_for_you_70 is the feed's difference less the raised cards", async () => {
  const { worker } = await loadWorkerModule();
  const env = sessionEnv();
  const D = env.DB.db;
  let n = 0;
  const addC = (source, score, { held = false, seen = iso(DAY) } = {}) => {
    n++;
    const id = Number(D.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts)
      VALUES (?, ?, ?, ?, 'synthetic', ?, 1, ?, 'pending', 0)`).run(900 + n, source, CT, `https://example.com/pv/${n}`, seen, seen).lastInsertRowid);
    const gid = Number(D.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at)
      VALUES (?, ?, 'run-1', 'r-test', 'm', ?, 'borderline', 'w', '[]', 1, ?)`).run(id, CT, score, seen).lastInsertRowid);
    D.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
    if (held) D.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
    return { id, gid };
  };
  const addA = (source, score, { held = false, seen = iso(DAY) } = {}) => {
    n++;
    const id = Number(D.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, attempts, coverage_subject)
      VALUES (?, ?, 'synthco', 'E', 'private', ?, 'synthetic', ?, ?, 'pending', 0, 0)`).run(900 + n, source, `https://example.com/pva/${n}`, seen, seen).lastInsertRowid);
    const gid = Number(D.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, read_source, graded_at)
      VALUES (?, 'aux-1', 'E', ?, 'borderline', 'w', '[]', '[]', 1, ?)`).run(id, score, seen).lastInsertRowid);
    D.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
    if (held) D.prepare("UPDATE aux_items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
    return { id, gid, nm_rowid: 900 + n };
  };
  // Five raises of 20 on syn_a / the company and on syn_c / synthco: a company lift of about 4 on each side.
  const raised = { coverage: [], aux: [] };
  for (let k = 0; k < 5; k++) {
    const x = addC("syn_a", 50, { seen: iso(3 * DAY) });
    D.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, 'medium', ?, ?, ?)").run(x.id, CT, x.gid, iso(2 * DAY));
    raised.coverage.push(x.id);
    const a = addA("syn_c", 50, { seen: iso(3 * DAY) });
    D.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, ?, 'medium', ?)").run(a.id, a.gid, iso(2 * DAY));
    raised.aux.push(a.id);
  }
  for (const [key, action] of [["syn_m", "mute"], ["syn_d", "demote"]]) D.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, ?, ?)").run(key, action, iso(DAY));
  // Unlabelled 68 cards of the company: plain, muted, demoted, held (and on aux a rival twin on Coverage).
  const c = { plain: addC("syn_b", 68).id, muted: addC("syn_m", 68).id, demoted: addC("syn_d", 68).id, held: addC("syn_b", 68, { held: true }).id };
  const a = { plain: addA("syn_e", 68).id, muted: addA("syn_m", 68).id, demoted: addA("syn_d", 68).id, held: addA("syn_e", 68, { held: true }).id };
  const twin = addA("syn_e", 68);
  a.twin = twin.id;
  D.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, attempts, role)
    VALUES (?, 'syn_e', ?, 'https://example.com/pv/twin', 'synthetic', ?, 1, ?, 'pending', 0, 'rival')`).run(twin.nm_rowid, CT, iso(DAY), iso(DAY));
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const b = (await preview(worker, env)).body;
    assert.deepEqual(b.cards_checked, { coverage: 2, aux: 2 }, "the plain and the demoted card; not the muted, the held or the rival twin");
    assert.deepEqual(b.would_move, { coverage: 2, aux: 2 }, "a demoted card still moves in For You");
    assert.deepEqual(b.would_enter_for_you_70, { coverage: 1, aux: 1 }, "68 plus the company's lift crosses; the demoted 68 is 53 plus it in For You");
    assert.deepEqual(b.would_leave_for_you_70, { coverage: 0, aux: 0 });
    assert.equal(b.moved_down, 0);
    const byId = (p, id) => b.cards.find((x) => x.pipeline === p && x.item_id === id);
    for (const [p, ids] of [["coverage", c], ["aux", a]]) {
      for (const k of ["muted", "held", "twin"]) assert.equal(byId(p, ids[k]), undefined, `${p} ${k} is not listed`);
      const plain = byId(p, ids.plain), demoted = byId(p, ids.demoted);
      assert.ok(plain.lifted >= 2 && plain.lifted <= TUNE.CAP.entity, `${p}: the company's lift (${plain.lifted})`);
      assert.deepEqual([plain.crosses_70, plain.demoted, plain.placed], [true, false, round1(68 + plain.lifted)]);
      assert.deepEqual([demoted.crosses_70, demoted.demoted, demoted.lifted, demoted.placed], [false, true, plain.lifted, plain.placed], `${p}: lifted the same, under 70 in For You`);
    }
    // Live check C5-c: with the switch on, For You at 70 gains exactly the raised cards and the cards the preview says cross.
    const ids = async (path, e) => new Set((await (await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), e)).json()).items.map((x) => x.item_id ?? x.id));
    for (const [p, path] of [["coverage", "/v1/feed?min_score=70&limit=200"], ["aux", "/v1/aux/feed?min_score=70&limit=200"]]) {
      const on = await ids(path, { ...env, RAISE_LIFT: "on" });
      const off = await ids(`${path}&tuning=off`, { ...env, RAISE_LIFT: "on" });
      const gained = [...on].filter((id) => !off.has(id) && !raised[p].includes(id));
      assert.ok([...off].every((id) => on.has(id)), `${p}: superset`);
      assert.deepEqual(gained.sort(), b.cards.filter((x) => x.pipeline === p && x.crosses_70).map((x) => x.item_id).sort(), `${p}: the preview's crossing cards are the feed's`);
      assert.equal(gained.length, b.would_enter_for_you_70[p]);
    }
  } finally {
    mock.timers.reset();
  }
});

test("LF-14: both preview window statements walk the first-seen index inside the window (no MULTI-INDEX OR over the source and entity indexes, no temp B-tree for the order)", async () => {
  const { worker } = await loadWorkerModule();
  const { env } = previewFixture();
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const spy = spyDb(env.DB);
    assert.equal((await preview(worker, { ...env, DB: spy })).status, 200);
    const windows = spy.seen.filter((s) => /\bnm_first_seen >= \?1/.test(s));
    assert.equal(windows.length, 2, "one window statement per pipeline");
    for (const sql of windows) {
      const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(iso(14 * DAY), JSON.stringify(["syn_a"]), JSON.stringify([CT])).map((r) => r.detail).join("\n");
      const aux = /\bFROM aux_items i\b/.test(sql);
      assert.match(plan, aux ? /SEARCH i USING INDEX aux_items_seen \(nm_first_seen>\?\)/ : /SEARCH i USING INDEX idx_items_seen \(nm_first_seen>\?\)/, plan);
      assert.doesNotMatch(plan, /MULTI-INDEX OR/, plan);
      assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
    }
  } finally {
    mock.timers.reset();
  }
});

// The four ALTER lines of the later phase's 0027, held as a fixture. Order-proof: a line runs only
// when its column is missing, so the test passes whether or not that migration is in worker/migrations.
const OWNER_GRADE_ALTERS = [
  ["feedback", "owner_score", "ALTER TABLE feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100)"],
  ["feedback", "undo_of", "ALTER TABLE feedback ADD COLUMN undo_of INTEGER"],
  ["aux_feedback", "owner_score", "ALTER TABLE aux_feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100)"],
  ["aux_feedback", "undo_of", "ALTER TABLE aux_feedback ADD COLUMN undo_of INTEGER"],
];
const hasColumn = (D, table, col) => D.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
const addOwnerGradeColumns = (D) => { for (const [t, col, sql] of OWNER_GRADE_ALTERS) if (!hasColumn(D, t, col)) D.exec(sql); };

test("LF-15: with a later phase's owner-grade columns (the four ALTER lines of its 0027) the label reads still run and give the same lift", async () => {
  const { env } = previewFixture();
  const at = { now: NOW };
  const before = await lift.loadLift({ DB: spyDb(env.DB) }, at);
  assert.ok(before && before.scopes.length === 4);
  addOwnerGradeColumns(env.DB.db);
  for (const [t, col] of OWNER_GRADE_ALTERS) assert.ok(hasColumn(env.DB.db, t, col), `${t}.${col}`);
  const after = await lift.loadLift({ DB: spyDb(env.DB) }, at);
  assert.deepEqual(after, before);
});

test("LF-15: order-proof when that 0027 is already applied (its columns are there before the test adds them)", async () => {
  const { env } = previewFixture();
  for (const [, , sql] of OWNER_GRADE_ALTERS.filter(([t, col]) => !hasColumn(env.DB.db, t, col))) env.DB.db.exec(sql); // as a migrated test DB would hold them
  assert.doesNotThrow(() => addOwnerGradeColumns(env.DB.db));
  const after = await lift.loadLift({ DB: spyDb(env.DB) }, { now: NOW });
  assert.ok(after && after.scopes.length === 4);
});

test("LF-13 (reads): loadLift answers null on a failing read, warns once and never throws; it caches per D1 binding for 60 seconds", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const failing = { prepare() { throw new Error("synthetic D1 failure"); } };
    assert.equal(await lift.loadLift({ DB: failing }, { now: NOW }), null);
    assert.equal(await lift.loadLift({ DB: { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("synthetic"); } }) }) } }, { now: NOW }), null);
    assert.ok(warn.mock.callCount() <= 1);
    assert.equal(await lift.loadLift({}, { now: NOW }), null);
    assert.equal(await lift.loadLift(undefined, { now: NOW }), null);
  } finally {
    warn.mock.restore();
  }
  const { env } = previewFixture();
  const spy = spyDb(env.DB);
  const e = { DB: spy };
  const a = await lift.loadLift(e, { now: NOW });
  assert.equal(spy.seen.length, 2);
  assert.equal(await lift.loadLift(e, { now: NOW + 59_000 }), a, "cached");
  assert.equal(spy.seen.length, 2);
  await lift.loadLift(e, { now: NOW + 60_000 });
  assert.equal(spy.seen.length, 4, "read again after 60 seconds");
});
