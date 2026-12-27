// Grade ledger lane C, GL-C1: the raise helpers (worker/src/raise.js) and the brief proof.
// RC-1 the ranks are the band lines; RC-2 the SQL raiseRank builds; RC-3 the row marks and
// the placed band; RC-B1 the brief's import closure is the frozen list and holds no lane C
// file; RC-B2 the brief is the same with every switch setting. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { D1, addItem, addGrade } from "./helpers/d1.js";

const SRC = new URL("../worker/src/", import.meta.url);
const raise = await import("../worker/src/raise.js");
const { BANDS, PICK_SCORE, ownerRank } = await import("../worker/src/lib.js");
const { NECESSARY_LINE, LEAD_LINE } = await import("../worker/src/score-bands.js");
const { buildBrief, renderBrief } = await import("../worker/src/brief.js");

test("RC-1: the raise ranks are the digest and lead lines and PICK_SCORE; raise.js has no import line; only \"off\" turns it off", () => {
  const min = (b) => BANDS.find((x) => x.band === b).min;
  assert.deepEqual({ ...raise.RAISE_RANK }, { high: 90, medium: 70, too_low: 70 });
  assert.equal(raise.RAISE_RANK.high, PICK_SCORE);
  assert.equal(raise.RAISE_RANK.high, min("lead"));
  assert.equal(raise.RAISE_RANK.high, LEAD_LINE);
  assert.equal(raise.RAISE_RANK.medium, min("digest"));
  assert.equal(raise.RAISE_RANK.medium, NECESSARY_LINE);
  assert.equal(raise.RAISE_RANK.too_low, NECESSARY_LINE);
  assert.deepEqual([...raise.RAISE_LABELS], ["high", "medium", "too_low"]);
  assert.ok(Object.isFrozen(raise.RAISE_RANK) && Object.isFrozen(raise.RAISE_LABELS));
  assert.doesNotMatch(readFileSync(new URL("raise.js", SRC), "utf8"), /^\s*import\b/m, "raise.js has no import line");
  for (const v of [undefined, null, "", "on", "1", "true", "0", "no", "false"]) assert.equal(raise.raiseOn({ RAISE_OWN_CARD: v }), true, String(v));
  for (const v of ["off", "OFF", " Off "]) assert.equal(raise.raiseOn({ RAISE_OWN_CARD: v }), false, v);
  assert.equal(raise.raiseOn(undefined), true);
});

test("RC-2: raiseRank wraps ownerRank: Medium and Too low rank max(score, 70); High and Noise are ownerRank's own strings", () => {
  const owner = ownerRank("S", "L");
  const r = raise.raiseRank(owner, "S", "L");
  assert.equal(r.high, owner.high);
  assert.equal(r.noise, owner.noise);
  assert.equal(r.raised, "(L IN ('medium','too_low'))");
  const line = raise.RAISE_RANK.medium;
  assert.equal(r.score, `(CASE WHEN (L IN ('medium','too_low')) THEN MAX(COALESCE(S, ${line}), ${line}) ELSE ${owner.score} END)`);
  const o = raise.raiseRank(owner, "S", "L", "lf.owner_score");
  assert.equal(o.raised, r.raised, "an owner grade never takes a card out of the raise rule");
  // The owner arm: a Too low carrying an owner grade has no rank of its own (grading direction, 2026-12-02).
  const owned = `(CASE WHEN (L = 'medium' OR (L = 'too_low' AND lf.owner_score IS NULL)) THEN MAX(COALESCE(S, ${line}), ${line}) ELSE ${owner.score} END)`;
  assert.equal(o.score, `(CASE WHEN lf.owner_score >= 30 THEN MAX(COALESCE(${owned}, lf.owner_score), COALESCE(S, lf.owner_score), lf.owner_score) ELSE ${owned} END)`);
  assert.doesNotMatch(r.raised, /IS NULL/, "no owner-grade test without the 4th argument");
  // The SQL it builds: max(score, 70) for a raise, the High rule kept, NULL scores at the rank.
  const db = new D1({ migrations: false });
  const sql = raise.raiseRank(ownerRank("?1", "?2"), "?1", "?2").score;
  const val = (score, label) => db.db.prepare(`SELECT ${sql} AS v`).get(score, label).v;
  const cases = [[40, "medium", line], [85, "medium", 85], [55, "too_low", line], [40, "high", 90], [null, "medium", line], [95, "high", 95],
    [41, "low", 41], [null, "high", 90], [42, "noise", 42], [43, null, 43]];
  for (const [s, l, want] of cases) assert.equal(val(s, l), want, `${s} ${l}`);
});

test("RC-3: raiseMark and placedBand", () => {
  const m = (row, o = {}) => raise.raiseMark({ demoted: 0, ...row }, { forYou: true, floor: 70, demotePoints: 15, tuned: true, ...o });
  assert.deepEqual(m({ score: 40, label: "medium" }), { raised: 1, raised_in: 1 });
  assert.deepEqual(m({ score: 75, label: "medium" }), { raised: 0, raised_in: 0 });
  assert.deepEqual(m({ score: 80, label: "medium", demoted: 1 }), { raised: 1, raised_in: 1 }, "a demoted 80 is 65 in For You");
  assert.deepEqual(m({ score: 85, label: "high" }), { raised: 1, raised_in: 0 });
  assert.deepEqual(m({ score: 85, label: "high" }, { floor: 90 }), { raised: 1, raised_in: 1 });
  assert.deepEqual(m({ score: 95, label: "high" }), { raised: 0, raised_in: 0 });
  assert.deepEqual(m({ score: 55, label: "too_low" }), { raised: 1, raised_in: 1 });
  assert.deepEqual(m({ score: null, label: "medium" }), { raised: 1, raised_in: 1 }, "an ungraded card");
  for (const label of ["low", "noise", "too_high", null, undefined, "constructor"]) assert.deepEqual(m({ score: 40, label }), { raised: 0, raised_in: 0 }, String(label));
  assert.deepEqual(m({ score: 40, label: "medium" }, { tuned: false }), { raised: 0, raised_in: 0 }, "tuning=off");
  // raised_in only in For You, with a floor the rank can pass.
  assert.deepEqual(m({ score: 40, label: "medium" }, { forYou: false }), { raised: 1, raised_in: 0 });
  assert.deepEqual(m({ score: 40, label: "medium" }, { floor: null }), { raised: 1, raised_in: 0 });
  assert.deepEqual(m({ score: 40, label: "medium" }, { floor: 80 }), { raised: 1, raised_in: 0 }, "rank 70 does not pass 80");
  assert.deepEqual(m({ score: 40, label: "medium" }, { floor: 60 }), { raised: 1, raised_in: 1 });
  assert.deepEqual(m({ score: 65, label: "medium" }, { floor: 60 }), { raised: 1, raised_in: 0 }, "already over the floor");
  // The Today section of a raised card.
  const P = raise.placedBand;
  assert.deepEqual(["lead", "digest", "borderline", "reject", "waiting"].map((b) => P(b, "high")), ["lead", "lead", "lead", "lead", "lead"]);
  assert.deepEqual(["lead", "digest", "borderline", "reject", "waiting"].map((b) => P(b, "medium")), ["lead", "digest", "digest", "digest", "digest"]);
  assert.deepEqual(["lead", "digest", "borderline", "reject", "waiting"].map((b) => P(b, "too_low")), ["lead", "digest", "digest", "digest", "digest"]);
  for (const l of ["low", "noise", "too_high", null]) assert.deepEqual(["lead", "borderline", "reject"].map((b) => P(b, l)), ["lead", "borderline", "reject"]);
  // Grading direction: a Too low carrying an owner grade has no rank (its grade places it); without one, as above.
  assert.deepEqual(["lead", "digest", "borderline", "reject", "waiting"].map((b) => P(b, "too_low", 45)), ["lead", "digest", "borderline", "reject", "waiting"]);
  assert.deepEqual(["borderline", "reject"].map((b) => P(b, "too_low", null)), ["digest", "digest"]);
  assert.deepEqual(m({ score: 33, label: "too_low", owner_score: 45 }, { ownerScores: true, floor: 60 }), { raised: 1, raised_in: 0 }, "45 over 33: raised, not into For You");
  assert.deepEqual(m({ score: 5, label: "too_low", owner_score: 20 }, { ownerScores: true, floor: 60 }), { raised: 0, raised_in: 0 }, "20 over 5: under 30, no rank");
  assert.deepEqual(m({ score: 55, label: "too_low" }, { ownerScores: true }), { raised: 1, raised_in: 1 }, "a Too low with no grade keeps the rule");
  assert.deepEqual(m({ score: 80, label: "too_high", owner_score: 70 }, { ownerScores: true, floor: 60 }), { raised: 0, raised_in: 0 });
  assert.equal(raise.labelRank("too_low", 45), null);
  assert.equal(raise.labelRank("too_low", null), 70);
  assert.equal(raise.labelRank("too_low", ""), 70);
  assert.equal(raise.labelRank("medium", 75), 70);
  assert.equal(raise.labelRank("high", 95), 90);
  assert.equal(raise.labelRank("too_high", 20), null);
});

// The brief's import closure, with .json, generated files and dynamic import("./x") calls.
const BRIEF_CLOSURE = ["av-report.js", "brief.js", "brief-sections.js", "brief-store.js", "portal-brief.js", "lib.js", "et.js", "discord.js", "calendar.js",
  "calendar.generated.js", "floors.js", "rubric.generated.js", "relations.js", "relations.generated.js", "records.js", "portal-html.js",
  "portal-stub.js", "push-routes.js", "mobile.js", "portal-shell.js", "portal-icons.generated.js", "portal-look-cards.js", "portal-look-figures.js", "portal-look-ring.js", "logo-names.js", "covered.json", "aux-sources.json",
  // Holdings wave 1: the display-time holding label of every card (portal-html.js itemCard; covered.json only).
  "holdings.js",
  // The sources a private copy added itself: which of them are outlets, and their companies (nothing is read in the main Zenith).
  "source-lists.js", "terms.js", "copy-id.generated.js"];
function closure(starts) {
  const seen = new Set();
  const go = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    if (!f.endsWith(".js")) return;
    const code = readFileSync(new URL(f, SRC), "utf8");
    for (const m of code.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"\.\/([^"]+)"/gm)) go(m[1]);
    for (const m of code.matchAll(/^\s*import\s+"\.\/([^"]+)"/gm)) go(m[1]);
    for (const m of code.matchAll(/\bimport\(\s*"\.\/([^"]+)"\s*\)/g)) go(m[1]);
  };
  for (const s of starts) go(s);
  return seen;
}

test("RC-B1: the brief's import closure is the frozen list of 31 files and reaches no lane C file", () => {
  const got = closure(["brief.js", "brief-sections.js", "brief-store.js", "portal-brief.js"]);
  assert.equal(BRIEF_CLOSURE.length, 31);
  assert.deepEqual([...got].sort(), [...BRIEF_CLOSURE].sort());
  for (const f of ["raise.js", "portal-raise.js", "near-miss.js", "lift.js", "index.js", "auxiliary.js", "portal-today.js"]) assert.ok(!got.has(f), f);
});

test("RC-B2: buildBrief gives the same output with RAISE_OWN_CARD unset, off, and RAISE_LIFT=on", async () => {
  const AM = Date.parse("2026-03-18T11:00:00.000Z");
  const iso = (min) => new Date(AM - min * 60_000).toISOString();
  const db = new D1();
  const cov = { tickers: ["TST", "TS2"], sources: { syn_a: "TST", syn_b: "TS2" } };
  const rows = [["TST", 93], ["TST", 72], ["TST", 55], ["TST", 45], ["TS2", 62], ["TS2", 30], ["TS2", null]];
  for (const [k, [ticker, score]] of rows.entries()) {
    const id = await addItem(db, { ticker, source_key: ticker === "TST" ? "syn_a" : "syn_b", title: `synthetic brief item ${k}`, url: `https://example.com/b/${k}`, nm_first_seen: iso(600 - k) });
    if (score !== null) await addGrade(db, id, { score, graded_at: iso(500 - k) });
    for (const label of ["medium", "high", "too_low"]) {
      if (score !== null && score < 70) db.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, ?, ?, ?)").run(id, label, ticker, iso(100 - k));
    }
  }
  const from = iso(1440), to = iso(0);
  const out = [];
  for (const extra of [{}, { RAISE_OWN_CARD: "off" }, { RAISE_LIFT: "on" }, { RAISE_OWN_CARD: "off", RAISE_LIFT: "on" }]) {
    const b = await buildBrief({ DB: db, ...extra }, cov, { from, to, now: AM, kind: "brief_am" });
    out.push({ b, text: renderBrief(b, { now: AM }) });
  }
  for (const o of out.slice(1)) assert.deepEqual(o, out[0]);
});
