// Grade ledger lane C, GL-C5: the gentle lift of similar cards (lift.js), seen through the
// views. The lift is OFF unless RAISE_LIFT is exactly "on" (owner only).
// LF-10 (switch unset) and LF-18 pin "off" to the base commit: the SHA-256 of every SQL
// text the two feeds, the near-miss route and portal Today prepare, and of their response
// bytes, were recorded on gl-today-ledger's tip (274e912) before any GL-C5 edit, for one
// fixture that holds raises enough to lift. Any RAISE_LIFT value but "on" must give them.
// Synthetic rows only (example.com, syn_* sources). The feeds read the bundled covered.json:
// its first two plain tickers are picked at run time and written as TST / TS2 before
// hashing, and the inlined universe list as (UNIVERSE). Portal Today is opened with the
// synthetic names TST and TS2.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, sessionCookie, spyDb, TOKENS, ORIGIN, UA } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");
const { universeSql } = await imp("lib.js");

const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const UNIVERSE = universeSql(COVERED.tickers);
const norm = (s) => s.split(UNIVERSE).join("(UNIVERSE)")
  .replace(new RegExp(`\\b${CT}\\b`, "g"), "TST").replace(new RegExp(`\\b${CT2}\\b`, "g"), "TS2");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// A fixed, synthetic "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function frozen(fn) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try { return await fn(); } finally { mock.timers.reset(); }
}

// --- This file's own fixture helpers (no shared helper) ----------------------------------------
let serial = 0;
function item(env, over = {}) {
  const n = ++serial;
  const it = { ticker: "TST", source_key: "syn_a", published: ago(3 * HOUR), nm_first_seen: ago(HOUR), state: "pending", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 0)`)
    .run(700_000 + n, it.source_key, it.ticker, `https://example.com/l/${n}`, `Synthetic lift item ${n}`, it.published, it.nm_first_seen, it.nm_first_seen,
      it.state === "skipped" ? "pending" : it.state, null).lastInsertRowid);
  if (it.held) env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
  return id;
}
function grade(env, itemId, over = {}) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const g = { ticker: own, score: 60, run_id: "run-1", ...over };
  const band = g.band ?? (g.score == null ? "duplicate" : g.score >= 90 ? "lead" : g.score >= 70 ? "digest" : g.score >= 40 ? "borderline" : "reject");
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, ?, 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, g.ticker, g.run_id, g.score, band, ago(HOUR)).lastInsertRowid);
  if (g.ticker === own) env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
const skip = (env, id) => env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?").run(id);
// A label as the label route stores it: against the grade shown, on that grade's ticker.
function label(env, itemId, lbl, at, ticker = null) {
  const row = env.DB.db.prepare("SELECT i.ticker, g.id AS gid FROM items i LEFT JOIN grades g ON g.item_id = i.id AND g.ticker = COALESCE(?, i.ticker) WHERE i.id = ? ORDER BY g.id DESC LIMIT 1")
    .get(ticker, itemId);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at) VALUES (?, ?, ?, ?, ?)").run(itemId, lbl, ticker ?? row.ticker, row.gid ?? null, at);
}
function aux(env, over = {}) {
  const n = ++serial;
  const it = { source_key: "syn_c", entity_key: "synthco", entity_name: "Synthco", nm_first_seen: ago(HOUR), state: "pending", ...over };
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, ?, NULL, 0, 0)`)
    .run(800_000 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/la/${n}`, `Synthetic lift aux item ${n}`, ago(3 * HOUR), it.nm_first_seen,
      it.nm_first_seen, it.state).lastInsertRowid);
  return id;
}
function auxGrade(env, itemId, score) {
  const band = score == null ? "duplicate" : score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxLabel(env, itemId, lbl, at) {
  const gid = env.DB.db.prepare("SELECT grade_id FROM aux_items WHERE id = ?").get(itemId).grade_id;
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at) VALUES (?, ?, ?, ?)").run(itemId, gid, lbl, at);
}
const pref = (env, key, action) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, ?, ?)").run(key, action, ago(DAY));

// One fixture for every view: raises enough on source syn_a and company A (coverage) and on
// source syn_c and entity synthco (aux) to lift, the non-raise labels the lift ignores, and
// unlabelled cards in and before Today's range that a lift would move, badge or leave alone.
function seed(A, B) {
  serial = 0;
  const env = sessionEnv({ DUP_FOLD: "off" }); // DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
  pref(env, "syn_m", "mute");
  pref(env, "syn_d", "demote");
  const c = {};
  const add = (k, over, score, extra = {}) => { c[k] = item(env, { ticker: A, ...over }); if (score !== undefined) grade(env, c[k], { score, ...extra }); return c[k]; };
  // Raises on syn_a / A (four before the range, one inside it) and a High on syn_b / A.
  add("r40", { nm_first_seen: ago(5 * DAY) }, 40); label(env, c.r40, "medium", ago(4 * DAY));
  add("r45", { nm_first_seen: ago(4 * DAY) }, 45); label(env, c.r45, "medium", ago(3 * DAY));
  add("r50", { nm_first_seen: ago(3 * DAY) }, 50); label(env, c.r50, "medium", ago(2 * DAY));
  add("r55", { nm_first_seen: ago(2 * DAY) }, 55); label(env, c.r55, "too_low", ago(DAY));
  add("r58", { nm_first_seen: ago(2 * HOUR) }, 58); label(env, c.r58, "medium", ago(30 * MIN));
  add("h85", { nm_first_seen: ago(3 * HOUR), source_key: "syn_b" }, 85); label(env, c.h85, "high", ago(2 * HOUR));
  // Labels the lift ignores: Low, Noise, Too high, and a Medium on a card already at 70+.
  add("low65", { nm_first_seen: ago(90 * MIN) }, 65); label(env, c.low65, "low", ago(MIN));
  add("noise50", { nm_first_seen: ago(3 * DAY) }, 50); label(env, c.noise50, "noise", ago(2 * DAY));
  add("th60", { nm_first_seen: ago(4 * HOUR) }, 60); label(env, c.th60, "too_high", ago(3 * HOUR));
  add("m76", { nm_first_seen: ago(5 * HOUR) }, 76); label(env, c.m76, "medium", ago(4 * HOUR));
  // Unlabelled cards inside the range.
  for (const [k, s, over] of [["a34", 34], ["a62", 62], ["a64", 64], ["a75", 75], ["a88", 88], ["a92", 92], ["b67", 67, { source_key: "syn_b" }],
    ["aB66", 66, { ticker: B }], ["bB65", 65, { ticker: B, source_key: "syn_b" }], ["m66", 66, { source_key: "syn_m" }], ["d80", 80, { source_key: "syn_d" }],
    ["undated68", 68, { published: null }]]) add(k, { nm_first_seen: ago(HOUR + s * MIN), ...over }, s);
  add("dup", { nm_first_seen: ago(2 * HOUR) }, null);
  add("held66", { nm_first_seen: ago(2 * HOUR), held: true }, 66);
  add("skip66", { nm_first_seen: ago(2 * HOUR) }, 66); skip(env, c.skip66);
  add("waiting", { nm_first_seen: ago(2 * HOUR) });
  // A cross-ticker grade: a B item graded for A in the same pass (shown under ticker=A).
  add("cross", { ticker: B, nm_first_seen: ago(150 * MIN) }, 52, { run_id: "run-x" }); grade(env, c.cross, { ticker: A, score: 63, run_id: "run-x" });
  // Unlabelled cards before the range: the near-miss strip's 14 days, and older.
  for (const [k, s, d, over] of [["o66", 66, 2], ["o68", 68, 3], ["o61", 61, 4], ["o50", 50, 5, { source_key: "syn_b" }], ["o45", 45, 6], ["o69", 69, 7, { ticker: B }],
    ["o41", 41, 9], ["o71", 71, 3], ["o20", 20, 2], ["o60old", 60, 20]]) add(k, { nm_first_seen: ago(d * DAY + s * MIN), ...over }, s);
  // Auxiliary: raises on syn_c / synthco, the ignored labels, unlabelled cards.
  const a = {};
  const addA = (k, over, score) => { a[k] = aux(env, over); if (score !== undefined) auxGrade(env, a[k], score); return a[k]; };
  addA("r40", { nm_first_seen: ago(5 * DAY) }, 40); auxLabel(env, a.r40, "medium", ago(4 * DAY));
  addA("r45", { nm_first_seen: ago(4 * DAY) }, 45); auxLabel(env, a.r45, "medium", ago(3 * DAY));
  addA("r50", { nm_first_seen: ago(3 * DAY) }, 50); auxLabel(env, a.r50, "medium", ago(2 * DAY));
  addA("r55", { nm_first_seen: ago(2 * DAY) }, 55); auxLabel(env, a.r55, "too_low", ago(DAY));
  addA("low60", { nm_first_seen: ago(3 * HOUR) }, 60); auxLabel(env, a.low60, "low", ago(MIN));
  addA("noise45", { nm_first_seen: ago(3 * DAY) }, 45); auxLabel(env, a.noise45, "noise", ago(2 * DAY));
  for (const [k, s, over] of [["c64", 64], ["c66", 66], ["c68", 68], ["c72", 72], ["c88", 88], ["oth66", 66, { entity_key: "otherco", entity_name: "Otherco" }],
    ["e67", 67, { source_key: "syn_e" }], ["eo65", 65, { source_key: "syn_e", entity_key: "otherco", entity_name: "Otherco" }],
    ["old62", 62, { nm_first_seen: ago(3 * DAY) }]]) addA(k, { nm_first_seen: ago(HOUR + s * MIN), ...over }, s);
  return { env, c, a };
}

async function getV1(env, path) {
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  return { status: r.status, text: await r.text() };
}
async function openToday(env, path) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: ["TST", "TS2"], muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  return { status: res.status, text: await res.text() };
}
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)[0];

const V1_PATHS = ["/v1/feed?min_score=70", "/v1/feed?min_score=60", "/v1/feed?min_score=80", "/v1/feed", "/v1/feed?min_score=70&limit=3",
  "/v1/feed?order=newest", "/v1/feed?sort=to_label", "/v1/feed?min_score=60&ticker=TICKER", "/v1/feed?min_score=70&tuning=off",
  "/v1/aux/feed?min_score=70", "/v1/aux/feed?min_score=60", "/v1/aux/feed?order=newest", "/v1/aux/feed?sort=to_label", "/v1/aux/feed?min_score=70&tuning=off"];
const NEAR_PATHS = ["/v1/near-miss?kind=coverage", "/v1/near-miss?kind=aux", "/v1/near-miss?kind=coverage&max_score=59&limit=3"];
const TODAY_PATHS = ["/p/today", "/p/today?range=7d&rejects=1"];

// The SHA-256 of each path's prepared SQL texts (joined by "\n;\n") and of its body (feeds and
// near-miss: the response text; Today: <main>), with RAISE_LIFT set to `value` (or unset).
async function digests(value, paths) {
  return frozen(async () => {
    const feeds = seed(CT, CT2), today = seed("TST", "TS2");
    const out = {};
    for (const p0 of paths) {
      const isToday = p0.startsWith("/p/");
      const fx = isToday ? today : feeds;
      const spy = spyDb(fx.env.DB);
      const env = { ...fx.env, DB: spy };
      if (value !== undefined) env.RAISE_LIFT = value;
      const r = isToday ? await openToday(env, p0) : await getV1(env, p0.replace("TICKER", CT));
      assert.equal(r.status, 200, `${p0}: ${r.text.slice(0, 200)}`);
      out[p0] = isToday ? { sql: sha(spy.seen.join("\n;\n")), body: sha(mainOf(r.text)) } : { sql: sha(norm(spy.seen.join("\n;\n"))), body: sha(norm(r.text)) };
    }
    return out;
  });
}

// Recorded on gl-today-ledger's tip (274e912), the base of this PR, before any GL-C5 edit.
const BASE = {
  "/v1/feed?min_score=70": { sql: "2d521d8cc31962183725099f85b79df4c883931c95a70c68cee6e618ff65919c", body: "6284389f664078fe214f87d0e7376c253902df26b9e1ce9bcbde9ebae4e6e919" },
  "/v1/feed?min_score=60": { sql: "2d521d8cc31962183725099f85b79df4c883931c95a70c68cee6e618ff65919c", body: "ccedb55d515824a1e3ce8d6784ff05b6ccf85befcf1c809e5527bd9f5631c2a9" },
  "/v1/feed?min_score=80": { sql: "2d521d8cc31962183725099f85b79df4c883931c95a70c68cee6e618ff65919c", body: "20dfec503dabbe4e6bd139dd4e26503a65698128d863c47986b21bddd9f72ca5" },
  "/v1/feed": { sql: "1cb6c00ebd05a42f43f00ad7b1482581bcd4d8c387dfa1addab19b513df10799", body: "be90760c6e11f98dda6f52f420b25ea7ddaa0244eb7aff89402804e04682ec84" },
  "/v1/feed?min_score=70&limit=3": { sql: "2d521d8cc31962183725099f85b79df4c883931c95a70c68cee6e618ff65919c", body: "4385c4a0813fabd865f4e0f86d5eaf5a813364cf06afda360ad82dd6eb4735b5" },
  "/v1/feed?order=newest": { sql: "59e7bebfe8d55a6b46fbb6ce642bfee9a4836ae6a4ae19801ed61c63ddc70eea", body: "a710e719bb6e5d915daeb479ac829b44916317a19a59ad5c3afb37a87fb7a59e" },
  "/v1/feed?sort=to_label": { sql: "08a7d8086ea68f801df83e0d12ed6c58e031f48a852c132136190750cb8cb465", body: "cb644bb5f70a28b802ba56f9943abfdb544cdfd2a49137aa45a52c7690fa0772" },
  "/v1/feed?min_score=60&ticker=TICKER": { sql: "6ae0466b83c7fab311743172f6ac80133415125eed8d335f57f77135d168eb36", body: "165de98ac02a13805fc5aa57fe97a968eec096c7320300b8c8fd7a2f2ee404d0" },
  "/v1/feed?min_score=70&tuning=off": { sql: "2920b7b55922bb476766e50b777baa476f971cae71b37bcb7ceb7a4adee2a96c", body: "59b22a3c06cff18c21b27b8f4dc7b637d0369c39a1fb81bf0bb5c847d49e5b7d" },
  "/v1/aux/feed?min_score=70": { sql: "72893d3f5c2cafc85aabc4a9bf5c69caf2cc41a7b6ad2c1793bd332835be5ee3", body: "6f89fc3b965c9c350916337c9d21740aa2724eb52b0fdee3c4d093d0f9b4576a" },
  "/v1/aux/feed?min_score=60": { sql: "72893d3f5c2cafc85aabc4a9bf5c69caf2cc41a7b6ad2c1793bd332835be5ee3", body: "8387a756b2a7968abcb6e0f3ed476eec69f95ff397f5b9515c4e2f60d1584fd7" },
  "/v1/aux/feed?order=newest": { sql: "1bf4e7d766159bcad379053bbbf1d31a5869d5876c6a9eae660addd84c57b81e", body: "d1759d1d8699c84b6b45562e872ce18cfc5eaa5b88c912bd95b358c1e4e23b72" },
  "/v1/aux/feed?sort=to_label": { sql: "f1f6e44a180f29e5169645d7555ed68ac9938890dd4a9727e189586bf5313023", body: "725d686e47be44a5dfd579e16dc93c7242e13ceb9ca2bfafbcd3aed2f4b14f1a" },
  "/v1/aux/feed?min_score=70&tuning=off": { sql: "f084ca719867730ff167942e2577724dad28965bdfa9805a9f7d64b634c243c5", body: "64cc5b6bee6047a0e3a49c7ffcb3843880129a3a8804a3f17a731b37bc66cac7" },
  "/v1/near-miss?kind=coverage": { sql: "d73aabc32a161c0f9b0c581598566d6cd8e091fda4024ac2e62754f75d3c36b0", body: "aced10f1f95cd0c1d642ce614b1369f3411a4fc1891b33bbd85ea06a99a4f4de" },
  "/v1/near-miss?kind=aux": { sql: "22a1433de261c3c6020276d586ae13879780c8f6a11f903f8f93e39ab5bd93a4", body: "4d89b363a3b951671b728d4a8517558d2b31ec7aba0879b8483a669fb62d6075" },
  "/v1/near-miss?kind=coverage&max_score=59&limit=3": { sql: "d73aabc32a161c0f9b0c581598566d6cd8e091fda4024ac2e62754f75d3c36b0", body: "c43dfa25723f8c484d5d1702542df7f73a166b4bb58f0c43d0ce070375d2ba93" },
  "/p/today": { sql: "5fb7857d59861644f0151551c3766e6679f65412b5bf22439b83a634de32f22f", body: "af28534dfefacb1bc705f7412e2bb9dcde1cc606a8dd441e2244c45048972c93" },
  "/p/today?range=7d&rejects=1": { sql: "5fb7857d59861644f0151551c3766e6679f65412b5bf22439b83a634de32f22f", body: "b63417896dbf26cfe33073b848dd2cbb2b56ebe5d7e2c3dff879e484c632858c" },
};

const OFF_VALUES = [undefined, "off", "", "ON", " on", "on ", "true", "1", "yes"];

test("LF-10 (switch unset): both feeds prepare the base commit's SQL texts and answer its bytes, for every RAISE_LIFT value but \"on\"", async () => {
  const want = Object.fromEntries(V1_PATHS.map((p) => [p, BASE[p]]));
  for (const value of OFF_VALUES) {
    const got = await digests(value, V1_PATHS);
    if (process.env.LF_RECORD && value === undefined) console.log(JSON.stringify(got, null, 1));
    assert.deepEqual(got, want, `RAISE_LIFT=${JSON.stringify(value)}`);
  }
});

test("LF-18: switch unset: /v1/near-miss and portal Today prepare the base commit's SQL texts and answer its bytes, for every RAISE_LIFT value but \"on\"", async () => {
  const paths = [...NEAR_PATHS, ...TODAY_PATHS];
  const want = Object.fromEntries(paths.map((p) => [p, BASE[p]]));
  for (const value of OFF_VALUES) {
    const got = await digests(value, paths);
    if (process.env.LF_RECORD && value === undefined) console.log(JSON.stringify(got, null, 1));
    assert.deepEqual(got, want, `RAISE_LIFT=${JSON.stringify(value)}`);
  }
});

// --- GL-C5 behaviour ---------------------------------------------------------------------------
const { loadLift, cardLift } = await imp("lift.js");
const json = (r) => JSON.parse(r.text);
const ids = (b) => b.items.map((i) => i.item_id);
const on = (env) => ({ ...env, RAISE_LIFT: "on" });

test("LF-10: RAISE_LIFT=on, raises on syn_a and the company: an unlabelled 68 from syn_a is in For You at 70 with lifted > 0; not with tuning=off; labelled cards are never lifted", () => frozen(async () => {
  const { env, c, a } = seed(CT, CT2);
  const unset = json(await getV1(env, "/v1/feed?min_score=70"));
  const lifted = json(await getV1(on(env), "/v1/feed?min_score=70"));
  const off = json(await getV1(on(env), "/v1/feed?min_score=70&tuning=off"));
  assert.equal(lifted.raise_on, true);
  const row = lifted.items.find((i) => i.item_id === c.o68);
  assert.ok(row && row.lifted > 0, "the 68 is lifted into For You");
  assert.deepEqual([row.score, row.band, row.pinned, row.raised, row.raised_in, row.label], [68, "borderline", 0, 0, 0, null], "the grader's score and band stay");
  assert.ok(!ids(unset).includes(c.o68) && !ids(off).includes(c.o68));
  assert.ok(lifted.items.every((i) => typeof i.lifted === "number" && i.lifted >= 0), "every row says what the lift added");
  assert.ok(off.items.every((i) => i.lifted === 0), "tuning=off: no lift");
  assert.ok(unset.items.every((i) => !("lifted" in i)), "switch unset: no new key");
  for (const i of lifted.items) if (i.label !== null) assert.equal(i.lifted, 0, `labelled card ${i.item_id}`);
  assert.ok(!ids(lifted).includes(c.low65), "a Low card is not lifted and not shown");
  assert.equal(lifted.items.find((i) => i.item_id === c.a92).lifted, 0, "a Lead is never lifted");
  assert.equal(lifted.items.find((i) => i.item_id === c.a88).lifted, 1, "never to 90");
  assert.ok(!ids(lifted).includes(c.d80), "a demoted 80 is 65 in For You; plus 4 is 69");
  // Superset, the same order of the common cards, the same pins and grades.
  assert.deepEqual(ids(lifted).filter((id) => ids(unset).includes(id)), ids(unset));
  for (const u of unset.items) {
    const { lifted: _, ...rest } = lifted.items.find((i) => i.item_id === u.item_id);
    assert.deepEqual(rest, u, `card ${u.item_id}: every field but lifted is the same`);
  }
  // Latest and To label: the same answer but the lifted key (0).
  for (const p of ["/v1/feed?order=newest", "/v1/feed?sort=to_label", "/v1/aux/feed?order=newest"]) {
    const u = json(await getV1(env, p)), l = json(await getV1(on(env), p));
    assert.ok(l.items.every((i) => i.lifted === 0), p);
    assert.deepEqual(l.items.map(({ lifted: _, ...r }) => r), u.items, p);
  }
  // Auxiliary: an unlabelled 66 of syn_c / synthco enters at 70.
  const ax = json(await getV1(on(env), "/v1/aux/feed?min_score=70"));
  assert.ok(ax.items.find((i) => i.item_id === a.c66)?.lifted > 0);
  assert.ok(!ids(json(await getV1(env, "/v1/aux/feed?min_score=70"))).includes(a.c66));
}));

// A random world for the property tests: covered names A and B (and TSTX outside), four
// sources (syn_m muted, syn_d demoted), every state, and raises enough for lifts to form.
function mulberry32(x) {
  return () => {
    x = (x + 0x6d2b79f5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const LABELS = ["medium", "medium", "medium", "too_low", "high", "low", "noise", "too_high"];
function world(seedN, A, B, n = 45) {
  serial = 0;
  const rnd = mulberry32(seedN);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const env = sessionEnv();
  pref(env, "syn_m", "mute");
  pref(env, "syn_d", "demote");
  // Scores crowd the 50-75 band the lift can move; raises fall mostly on cards under 65.
  const score = () => (rnd() < 0.08 ? null : rnd() < 0.5 ? Math.floor(rnd() * 101) : 50 + Math.floor(rnd() * 26));
  const labelFor = (s) => (s !== null && s < 65 && rnd() < 0.8 ? pick(["medium", "medium", "too_low", "high"]) : pick(LABELS));
  for (let k = 0; k < n; k++) {
    const t = rnd();
    const ticker = t < 0.1 ? "TSTX" : t < 0.4 ? B : A;
    const seen = rnd() < 0.35 ? ago(Math.floor(rnd() * 10 * HOUR)) : ago(Math.floor(rnd() * 20 * DAY));
    const st = pick(["graded", "graded", "graded", "graded", "pending", "skipped", "held"]);
    const id = item(env, { ticker, source_key: pick(["syn_a", "syn_a", "syn_b", "syn_m", "syn_d"]), nm_first_seen: seen, published: rnd() < 0.2 ? null : seen, held: st === "held" });
    const sc = st !== "pending" && st !== "held" ? score() : null;
    if (st !== "pending" && st !== "held") grade(env, id, { score: sc });
    if (st === "skipped") skip(env, id);
    if (st === "graded" && rnd() < 0.45) label(env, id, labelFor(sc), ago(Math.floor(rnd() * 8 * DAY)));
  }
  for (let k = 0; k < Math.floor(n * 0.7); k++) {
    const st = pick(["graded", "graded", "graded", "pending", "skipped"]);
    const id = aux(env, { source_key: pick(["syn_c", "syn_c", "syn_e", "syn_m", "syn_d"]), entity_key: pick(["synthco", "otherco"]), nm_first_seen: ago(Math.floor(rnd() * 20 * DAY)) });
    const sc = st !== "pending" ? score() : null;
    if (st !== "pending") auxGrade(env, id, sc);
    if (st === "skipped") env.DB.db.prepare("UPDATE aux_items SET state = 'skipped' WHERE id = ?").run(id);
    if (st === "graded" && rnd() < 0.45) auxLabel(env, id, labelFor(sc), ago(Math.floor(rnd() * 8 * DAY)));
  }
  return env;
}
async function walk(env, path) {
  if (path.includes("sort=to_label")) return json(await getV1(env, `${path}&limit=200`)).items;
  const out = [];
  let before = null;
  for (let k = 0; k < 60; k++) {
    const r = await getV1(env, `${path}&limit=7${before === null ? "" : `&before_id=${before}`}`);
    assert.equal(r.status, 200, path);
    const b = json(r);
    out.push(...b.items);
    if (b.next_before_id === null) return out;
    before = b.next_before_id;
  }
  throw new Error(`${path}: paging did not end`);
}

test("LF-11: superset (20 seeds): with RAISE_LIFT=on every card of the unset feed is still there, in the same order, with the same score, band and pin; both feeds, every floor and order, every page", { timeout: 600_000 }, () => frozen(async () => {
  let extra = 0;
  for (let s = 1; s <= 20; s++) {
    const env = world(s, CT, CT2);
    for (const base of ["/v1/feed", "/v1/aux/feed"]) {
      for (const floor of [null, 60, 70, 80, 90]) {
        for (const order of ["", "order=newest", "sort=to_label"]) {
          const path = `${base}?${[order, floor === null ? "" : `min_score=${floor}`].filter(Boolean).join("&") || "x=1"}`;
          const u = await walk(env, path), l = await walk(on(env), path);
          const uIds = u.map((r) => r.item_id), lIds = l.map((r) => r.item_id);
          assert.equal(new Set(lIds).size, lIds.length, `seed ${s} ${path}: an id twice`);
          assert.ok(uIds.every((id) => lIds.includes(id)), `seed ${s} ${path}: superset`);
          assert.deepEqual(lIds.filter((id) => uIds.includes(id)), uIds, `seed ${s} ${path}: order`);
          for (const r of l) {
            const was = u.find((x) => x.item_id === r.item_id);
            if (was) assert.deepEqual([r.score, r.band, r.pinned], [was.score, was.band, was.pinned], `seed ${s} ${path}: card ${r.item_id}`);
            else assert.ok(r.lifted > 0 && r.label === null, `seed ${s} ${path}: an added card is a lifted, unlabelled one`);
          }
          extra += lIds.length - uIds.length;
        }
      }
    }
  }
  assert.ok(extra > 20, `not vacuous: ${extra} cards added`);
}));

test("LF-12: SQL and JS parity (20 seeds): the cards For You adds with the lift are exactly the unlabelled ones where score + cardLift passes the floor; each row's lifted is cardLift", { timeout: 600_000 }, () => frozen(async () => {
  let added = 0;
  for (let s = 1; s <= 20; s++) {
    const env = world(100 + s, CT, CT2);
    const lift = await loadLift({ DB: spyDb(env.DB) }, { now: NOW });
    assert.ok(lift);
    for (const [base, p] of [["/v1/feed", "coverage"], ["/v1/aux/feed", "aux"]]) {
      const all = json(await getV1(env, `${base}?order=newest&limit=200`)).items;
      const liftOf = (r) => cardLift({ pipeline: p, label: r.label, score: r.score, source_key: r.source_key, ticker: r.grade_ticker ?? r.ticker, entity_key: r.entity_key }, lift);
      for (const F of [60, 70, 80, 90]) {
        const u = ids(json(await getV1(env, `${base}?min_score=${F}&limit=200`)));
        const l = json(await getV1(on(env), `${base}?min_score=${F}&limit=200`));
        const want = new Set(u);
        for (const r of all) {
          if (r.label !== null || r.score === null) continue;
          const fy = r.score - (r.demoted ? 15 : 0);
          if (fy < F && fy + liftOf(r) >= F) { want.add(r.item_id); added++; }
        }
        assert.deepEqual(new Set(ids(l)), want, `seed ${s} ${base} at ${F}`);
        for (const r of l.items) assert.equal(r.lifted, liftOf(r), `seed ${s}: card ${r.item_id}`);
      }
    }
  }
  assert.ok(added > 20, `not vacuous: ${added}`);
}));

test("LF-13: fail-open: the label read throws: both feeds and the shelf answer 200 with the unset answer (lifted 0 on every row) and warn at most once", () => frozen(async () => {
  const { env } = seed(CT, CT2);
  const failing = (db) => ({ db: db.db, exec: (x) => db.exec(x), batch: (x) => db.batch(x),
    prepare(sql) { if (sql.includes("FROM feedback f JOIN items i ON i.id = f.item_id LEFT JOIN grades g ON g.id = f.grade_id")) throw new Error("synthetic D1 failure"); return db.prepare(sql); } });
  const warn = mock.method(console, "warn", () => {});
  try {
    for (const p of ["/v1/feed?min_score=70", "/v1/aux/feed?min_score=70", "/v1/feed?min_score=60", "/v1/near-miss?kind=coverage"]) {
      const u = await getV1(env, p);
      const r = await getV1(on({ ...env, DB: failing(env.DB) }), p);
      assert.equal(r.status, 200, p);
      const b = json(r);
      assert.ok(b.items.length > 0 && b.items.every((i) => i.lifted === 0), p);
      for (const i of b.items) delete i.lifted;
      assert.equal(JSON.stringify(b), u.text, p);
    }
    assert.ok(warn.mock.callCount() <= 1);
    assert.ok(warn.mock.calls.every((c) => c.arguments[0] === "raise: lift fell back"));
  } finally {
    warn.mock.restore();
  }
}));

test("LF-FO: a failing feed statement with the lift spliced in falls back to today's text: 200, the tuning=off ids, lifted 0, raise_on false, one warning per feed; no loop", () => frozen(async () => {
  const { loadWorker } = await import("./helpers/worker.js");
  const fresh = await loadWorker();
  const { env } = seed(CT, CT2);
  const LIFTED = "/ 10.0 END)";
  const throwing = (pred) => {
    const calls = [];
    return { calls, db: env.DB.db, batch: (x) => env.DB.batch(x), exec: (x) => env.DB.exec(x),
      prepare(sql) { calls.push(sql); if (pred(sql)) throw new Error("synthetic D1 failure"); return env.DB.prepare(sql); } };
  };
  const req = (path) => new Request(`${ORIGIN}${path}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } });
  const get = async (e, path) => {
    const r = await fresh.fetch(req(path), e);
    return { status: r.status, text: await r.text() };
  };
  const warn = mock.method(console, "warn", () => {});
  const error = mock.method(console, "error", () => {});
  try {
    for (const f of ["/v1/feed", "/v1/aux/feed"]) {
      const off = json(await get(on(env), `${f}?min_score=70&tuning=off`));
      for (const extra of [{}, { RAISE_OWN_CARD: "off" }]) {
        const db = throwing((sql) => sql.includes(LIFTED));
        const r = await get({ ...on(env), ...extra, DB: db }, `${f}?min_score=70`);
        assert.equal(r.status, 200, `${f} ${JSON.stringify(extra)}`);
        const b = json(r);
        assert.deepEqual(ids(b), ids(off), f);
        assert.equal(b.raise_on, false);
        assert.ok(b.items.every((i) => i.lifted === 0 && i.raised === 0 && i.raised_in === 0));
        const feedCalls = db.calls.filter((x) => !x.includes("/* gl-c */"));
        assert.equal(feedCalls.length, 2, "the lifted statement, then today's");
        assert.ok(feedCalls[0].includes(LIFTED) && !feedCalls[1].includes(LIFTED));
      }
      // Every statement throws: the same failure as before, after a bounded number of prepares.
      const all = throwing(() => true);
      await assert.rejects(fresh.fetch(req(`${f}?min_score=70`), { ...on(env), DB: all }), /synthetic D1 failure/);
      assert.ok(all.calls.length <= 4, `${all.calls.length} prepares`);
    }
    assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]).filter((m) => m !== "raise: lift fell back"), ["raise: feed fell back", "raise: aux feed fell back"]);
    assert.equal(error.mock.callCount(), 0);
  } finally {
    warn.mock.restore();
    error.mock.restore();
  }
}));

// Portal Today: the card ids of the sections and of the Rejects list, and the strip's ids.
const cardIdsOf = (text) => [...mainOf(text).matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
const stripIdsOf = (text) => [...mainOf(text).matchAll(/<article class="card near" id="n(\d+)"/g)].map((m) => Number(m[1]));
function sectionsOf(text) {
  const out = {};
  for (const part of mainOf(text).split("<h2>").slice(1)) out[part.slice(0, part.indexOf("</h2>"))] = [...part.matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
  return out;
}
const articleOf = (text, id) => new RegExp(`<article class="card" id="i${id}">[^]*?</article>`).exec(text)?.[0] ?? "";

test("LF-16: Today with the lift: a lifted card moves to its placed section with the badge; a lifted Reject is shown; the strip keeps every card, badged; nothing else moves", () => frozen(async () => {
  const { env, c } = seed("TST", "TS2");
  for (const path of TODAY_PATHS) {
    const u = await openToday(env, path), l = await openToday(on(env), path);
    assert.equal(l.status, 200);
    const su = sectionsOf(u.text), sl = sectionsOf(l.text);
    assert.ok(sl.Digest.includes(c.a64) && su.Borderline.includes(c.a64), "64 + 8 = 72: Borderline to Digest");
    assert.ok(sl.Borderline.includes(c.a34) && !(su.Borderline || []).includes(c.a34), "34 + 8 = 42: a Reject shown in Borderline");
    assert.match(articleOf(l.text, c.a64), /<span class="badge">lifted by your tuning \+8<\/span>/);
    assert.match(articleOf(l.text, c.a88), /<span class="badge">lifted by your tuning \+1<\/span>/, "a lifted card that keeps its section is badged too");
    for (const id of [c.r58, c.low65, c.m76, c.a92]) assert.doesNotMatch(articleOf(l.text, id), /lifted by/, `card ${id} is not lifted`);
    assert.match(articleOf(l.text, c.r58), /raised by you/);
    assert.ok(cardIdsOf(u.text).every((id) => cardIdsOf(l.text).includes(id)), "superset");
    assert.equal(new Set(cardIdsOf(l.text)).size, cardIdsOf(l.text).length, "no card twice");
    assert.deepEqual(stripIdsOf(l.text), stripIdsOf(u.text), "the strip keeps every card");
    assert.ok(stripIdsOf(l.text).length > 0);
    assert.match(mainOf(l.text), /<article class="card near" id="n\d+">\n<div class="top">[^\n]*<span class="badge">lifted by your tuning \+\d/);
    // Each section keeps its own cards in their order.
    for (const [h, list] of Object.entries(su)) assert.deepEqual((sl[h] || []).filter((id) => list.includes(id)), list.filter((id) => (sl[h] || []).includes(id)), h);
    // Remove the lift's badges: the strip is byte for byte the same.
    const strip = (t) => t.slice(t.indexOf("<h2>Just below your line</h2>"), t.indexOf("<h2>Elsewhere</h2>"));
    assert.equal(strip(l.text).replace(/<span class="badge">lifted by your tuning \+[\d.]+<\/span>/g, ""), strip(u.text));
  }
}));

test("LF-16: Today, superset (200 seeds): every card and strip card of the unset page is on the page with RAISE_LIFT=on, and the strip is the same", { timeout: 600_000 }, () => frozen(async () => {
  let moved = 0, badges = 0;
  for (let s = 1; s <= 200; s++) {
    const env = world(1000 + s, "TST", "TS2", 40);
    for (const path of ["/p/today", "/p/today?range=7d&rejects=1", "/p/today?range=24h"]) {
      const u = await openToday(env, path), l = await openToday(on(env), path);
      assert.equal(l.status, 200);
      const cu = cardIdsOf(u.text), cl = cardIdsOf(l.text);
      assert.ok(cu.every((id) => cl.includes(id)), `seed ${s} ${path}: superset`);
      assert.equal(new Set(cl).size, cl.length, `seed ${s} ${path}: a card twice`);
      assert.deepEqual(stripIdsOf(l.text), stripIdsOf(u.text), `seed ${s} ${path}: the strip`);
      const su = sectionsOf(u.text), sl = sectionsOf(l.text);
      for (const [h, list] of Object.entries(sl)) moved += list.filter((id) => !(su[h] || []).includes(id)).length;
      badges += (l.text.match(/lifted by your tuning/g) || []).length;
    }
  }
  assert.ok(moved > 30 && badges > 200, `not vacuous: ${moved} moves, ${badges} badges`);
}));

test("LF-17: the app's view (20 seeds): For You at F plus the shelf under F with the lift on hold every card they hold off; the shelf's ids are the same on and off", { timeout: 600_000 }, () => frozen(async () => {
  let badged = 0;
  for (let s = 1; s <= 20; s++) {
    const env = world(2000 + s, CT, CT2, 60);
    for (const [feed, kind] of [["/v1/feed", "coverage"], ["/v1/aux/feed", "aux"]]) {
      for (const F of [60, 70, 80, 90]) {
        const near = `/v1/near-miss?kind=${kind}&max_score=${Math.min(69, F - 1)}&limit=50`;
        const nu = json(await getV1(env, near)), nl = json(await getV1(on(env), near));
        assert.deepEqual(ids(nl), ids(nu), `seed ${s} ${near}: the same shelf`);
        assert.ok(nu.items.every((i) => !("lifted" in i)) && nl.items.every((i) => typeof i.lifted === "number" && i.lifted >= 0));
        badged += nl.items.filter((i) => i.lifted > 0).length;
        const view = (n, f) => new Set([...ids(f), ...ids(n)]);
        const before = view(nu, json(await getV1(env, `${feed}?min_score=${F}&limit=200`)));
        const after = view(nl, json(await getV1(on(env), `${feed}?min_score=${F}&limit=200`)));
        for (const id of before) assert.ok(after.has(id), `seed ${s} ${kind} at ${F}: card ${id}`);
      }
    }
  }
  assert.ok(badged > 20, `not vacuous: ${badged} lifted shelf cards`);
}));

test("LF-16: past the card cap, the cap sentence counts the lifted cards apart from the raised ones, and the page still holds every card it held", () => frozen(async () => {
  serial = 0;
  const env = sessionEnv();
  for (let k = 0; k < 6; k++) { const id = item(env, { nm_first_seen: ago(3 * DAY) }); grade(env, id, { score: 50 }); label(env, id, "medium", ago(2 * DAY)); }
  const up = [];
  for (let k = 0; k < 10; k++) { const id = item(env, { nm_first_seen: ago(2 * HOUR + k * MIN) }); grade(env, id, { score: 64 }); up.push(id); }
  for (let k = 0; k < 160; k++) { const id = item(env, { nm_first_seen: ago(3 * HOUR + k * MIN), source_key: "syn_b", ticker: "TS2" }); grade(env, id, { score: 45 }); }
  const u = await openToday(env, "/p/today"), l = await openToday(on(env), "/p/today");
  assert.match(u.text, /Showing the first 150 of 170 cards; pick a shorter range for the rest\./);
  assert.match(l.text, /Showing the first 150 of 160 cards, plus 10 lifted by your tuning; pick a shorter range for the rest\./);
  assert.deepEqual(sectionsOf(l.text).Digest, [...up].reverse(), "the ten 64s, plus 8, in Digest, newest id first at one score");
  assert.ok(cardIdsOf(u.text).every((id) => cardIdsOf(l.text).includes(id)));
  assert.equal(cardIdsOf(l.text).length, 160);
}));

test("LF-16: with RAISE_OWN_CARD=off the lift still moves only unlabelled cards, and the page holds every card of the RAISE_OWN_CARD=off page", () => frozen(async () => {
  const { env, c } = seed("TST", "TS2");
  const killed = { ...env, RAISE_OWN_CARD: "off" };
  for (const path of TODAY_PATHS) {
    const u = await openToday(killed, path), l = await openToday(on(killed), path);
    assert.ok(cardIdsOf(u.text).every((id) => cardIdsOf(l.text).includes(id)), path);
    assert.doesNotMatch(mainOf(l.text), /raised by you/, "no raise moves with RAISE_OWN_CARD=off");
    assert.ok(sectionsOf(l.text).Digest.includes(c.a64) && sectionsOf(u.text).Borderline.includes(c.a64));
    assert.doesNotMatch(articleOf(l.text, c.r58), /lifted by/, "a raised card is labelled: never lifted");
  }
}));
