// Owner grades 1-100 (OWNER_GRADES, off unless exactly "on"): what the switch must never change.
//  W-F3-4:  with OWNER_GRADES unset or any value but "on", /v1/feed, /v1/aux/feed, /v1/near-miss and /p/today
//           prepare the same SQL and answer the same bytes as the base commit, and POST /v1/feedback and
//           /v1/aux/feedback run the same statements (with their binds), answer the same bytes and store the
//           same rows. The bodies include one carrying owner_score with a label (saved as the label alone)
//           and one with owner_score and no label (the label 400).
//  W-F3-7:  label-only bodies give the same statements, bytes and rows with OWNER_GRADES=on.
//  W-F3-11: the grader routes answer the same bytes and run the same statements with OWNER_GRADES unset
//           and on, with owner-graded feedback rows stored.
//  W-F3-12: the raise-example capture over label-only feedback posted with the switch on stores the same
//           rows as with it unset.
// The BASE digests were recorded on the commit before any owner-grade code (OG_RECORD=1 prints them).
// Synthetic rows only (example.com, syn_* sources). The feeds read the bundled covered.json: its first
// two plain tickers are picked at run time and written as TST / TS2 before hashing, and the inlined
// universe list as (UNIVERSE). Portal Today is opened with the synthetic names TST and TS2.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { withOldAuxOrder } from "./helpers/aux-order.js";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, sessionCookie, TOKENS, ORIGIN, UA } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");
const { universeSql } = await imp("lib.js");
const RX = await imp("raise-examples.js");

const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT, CT2] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const UNIVERSE = universeSql(COVERED.tickers);
const norm = (s) => s.split(UNIVERSE).join("(UNIVERSE)").split(JSON.stringify(COVERED.tickers)).join('"COVERED"')
  .replace(new RegExp(`\\b${CT}\\b`, "g"), "TST").replace(new RegExp(`\\b${CT2}\\b`, "g"), "TS2");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function frozen(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

// Since the base commit the label-only feedback insert names its universe_id (u1, the value the column default
// gave). With "u1" as its last bind it is logged as the base statement, so the base digests below still hold;
// any other universe is logged as run, and the digest no longer matches.
const NAMED_INSERT = "INSERT INTO feedback (item_id, label, note, grade_id, ticker, reason, created_at, universe_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
const BASE_INSERT = "INSERT INTO feedback (item_id, label, note, grade_id, ticker, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
const asBase = (sql, args) => (sql === NAMED_INSERT && args?.at(-1) === "u1" ? [BASE_INSERT, args.slice(0, -1)] : [sql, args]);

// Records every statement run (SQL and binds) and every batch.
function recorded(d) {
  const log = [];
  const wrap = (st) => ({ sql: st.sql, args: st.args, raw: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { log.push(asBase(st.sql, st.args)); return st.all(); },
    first: (c) => { log.push(asBase(st.sql, st.args)); return st.first(c); },
    run: () => { log.push(asBase(st.sql, st.args)); return st.run(); } });
  return { log, db: d.db, exec: (s) => d.exec(s), prepare: (sql) => wrap(d.prepare(sql)),
    batch: (stmts) => { log.push(["batch", stmts.map((s) => [s.sql, s.args])]); return d.batch(stmts.map((s) => s.raw ?? s)); } };
}

// --- This file's own fixture helpers --------------------------------------------------------------------
let serial = 0;
function item(env, over = {}) {
  const n = ++serial;
  const it = { ticker: "TST", source_key: "syn_a", published: ago(3 * HOUR), nm_first_seen: ago(HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      skip_reason, attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
    .run(600_000 + n, it.source_key, it.ticker, `https://example.com/og/${n}`, `Synthetic owner grade item ${n}`, it.published, it.nm_first_seen, it.nm_first_seen)
    .lastInsertRowid);
}
function grade(env, itemId, score) {
  const own = env.DB.db.prepare("SELECT ticker FROM items WHERE id = ?").get(itemId).ticker;
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'synthetic why', '["reason:material"]', 0.8, 1, ?)`).run(itemId, own, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
// A stored label, with an owner grade beside it when `owner` is given (as the owner-grade route stores one).
function label(env, itemId, lbl, at, owner = null) {
  const row = env.DB.db.prepare("SELECT ticker, grade_id FROM items WHERE id = ?").get(itemId);
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, grade_id, created_at, owner_score) VALUES (?, ?, ?, ?, ?, ?)")
    .run(itemId, lbl, row.ticker, row.grade_id ?? null, at, owner);
}
function aux(env, over = {}) {
  const n = ++serial;
  const it = { source_key: "syn_c", entity_key: "synthco", entity_name: "Synthco", nm_first_seen: ago(HOUR), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
    .run(650_000 + n, it.source_key, it.entity_key, it.entity_name, `https://example.com/oga/${n}`, `Synthetic owner grade aux item ${n}`, ago(3 * HOUR),
      it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
}
function auxGrade(env, itemId, score) {
  const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const id = Number(env.DB.db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
    VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'synthetic aux why', '[]', '["reason:material"]', 0.8, 1, ?)`).run(itemId, score, band, ago(HOUR)).lastInsertRowid);
  env.DB.db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
  return id;
}
function auxLabel(env, itemId, lbl, at, owner = null) {
  const gid = env.DB.db.prepare("SELECT grade_id FROM aux_items WHERE id = ?").get(itemId).grade_id;
  env.DB.db.prepare("INSERT INTO aux_feedback (item_id, grade_id, label, created_at, owner_score) VALUES (?, ?, ?, ?, ?)").run(itemId, gid, lbl, at, owner);
}

// One fixture for every view: raises enough on syn_a / A and syn_c / synthco to lift, owner-graded rows
// (a raise above Claude, one below, a Noise-band one, an ungraded card, a lifted card graded under its
// lift), and unlabelled cards in and before Today's range.
function seed(A, B, extra = {}) {
  serial = 0;
  const env = sessionEnv({ LABEL_REMOVE: "off", ...extra }); // LABEL_REMOVE=off: the base's label reads (label removal: test/label-remove.test.js)
  const c = {}, a = {};
  const add = (k, over, score) => { c[k] = item(env, { ticker: A, ...over }); if (score !== undefined) grade(env, c[k], score); return c[k]; };
  add("r40", { nm_first_seen: ago(5 * DAY) }, 40); label(env, c.r40, "medium", ago(4 * DAY));
  add("r45", { nm_first_seen: ago(4 * DAY) }, 45); label(env, c.r45, "medium", ago(3 * DAY));
  add("r50", { nm_first_seen: ago(3 * DAY) }, 50); label(env, c.r50, "medium", ago(2 * DAY), 75);
  add("r55", { nm_first_seen: ago(2 * DAY) }, 55); label(env, c.r55, "too_low", ago(DAY));
  add("o85", { nm_first_seen: ago(2 * HOUR) }, 60); label(env, c.o85, "medium", ago(30 * MIN), 85);
  add("o50", { nm_first_seen: ago(3 * HOUR) }, 80); label(env, c.o50, "low", ago(40 * MIN), 50);
  add("o20", { nm_first_seen: ago(4 * HOUR) }, 75); label(env, c.o20, "noise", ago(50 * MIN), 20);
  add("o60", { nm_first_seen: ago(5 * HOUR) }, 66); label(env, c.o60, "low", ago(55 * MIN), 60);
  add("o95", { nm_first_seen: ago(6 * HOUR) }, 70); label(env, c.o95, "high", ago(56 * MIN), 95);
  add("oNull", { nm_first_seen: ago(7 * HOUR) }); label(env, c.oNull, "low", ago(57 * MIN), 50);
  add("oOld", { nm_first_seen: ago(3 * DAY) }, 64); label(env, c.oOld, "medium", ago(2 * DAY), 88);
  for (const [k, s, over] of [["a34", 34], ["a62", 62], ["a66", 66], ["a75", 75], ["a88", 88], ["a92", 92], ["b67", 67, { source_key: "syn_b" }],
    ["aB66", 66, { ticker: B }]]) add(k, { nm_first_seen: ago(HOUR + s * MIN), ...over }, s);
  for (const [k, s, d] of [["n66", 66, 2], ["n61", 61, 4], ["n45", 45, 6]]) add(k, { nm_first_seen: ago(d * DAY + s * MIN) }, s);
  add("waiting", { nm_first_seen: ago(2 * HOUR) });
  const addA = (k, over, score) => { a[k] = aux(env, over); if (score !== undefined) auxGrade(env, a[k], score); return a[k]; };
  addA("r40", { nm_first_seen: ago(5 * DAY) }, 40); auxLabel(env, a.r40, "medium", ago(4 * DAY));
  addA("r45", { nm_first_seen: ago(4 * DAY) }, 45); auxLabel(env, a.r45, "medium", ago(3 * DAY));
  addA("r50", { nm_first_seen: ago(3 * DAY) }, 50); auxLabel(env, a.r50, "medium", ago(2 * DAY));
  addA("r55", { nm_first_seen: ago(2 * DAY) }, 55); auxLabel(env, a.r55, "too_low", ago(DAY));
  addA("o85", { nm_first_seen: ago(2 * HOUR) }, 60); auxLabel(env, a.o85, "medium", ago(30 * MIN), 85);
  addA("o50", { nm_first_seen: ago(3 * HOUR) }, 80); auxLabel(env, a.o50, "low", ago(40 * MIN), 50);
  addA("o20", { nm_first_seen: ago(4 * HOUR) }, 75); auxLabel(env, a.o20, "noise", ago(50 * MIN), 20);
  addA("o60", { nm_first_seen: ago(5 * HOUR) }, 66); auxLabel(env, a.o60, "low", ago(55 * MIN), 60);
  for (const [k, s] of [["c64", 64], ["c66", 66], ["c72", 72], ["c88", 88]]) addA(k, { nm_first_seen: ago(HOUR + s * MIN) }, s);
  return { env, c, a };
}

async function call(env, method, path, body, role = "app") {
  const token = { app: TOKENS.APP_TOKEN, grader: TOKENS.GRADER_TOKEN, admin: TOKENS.ADMIN_TOKEN }[role];
  const init = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`${ORIGIN}${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const text = await r.text();
  await Promise.all(pending);
  return { status: r.status, text };
}
async function openToday(env, path) {
  const cookie = await sessionCookie(env, NOW);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers: ["TST", "TS2"], muted: MUTED_SQL, feedback: () => null, now: () => NOW });
  return { status: res.status, text: await res.text() };
}
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)[0];

const VIEW_PATHS = ["/v1/feed?min_score=70", "/v1/feed?min_score=60", "/v1/feed?min_score=86", "/v1/feed", "/v1/feed?order=newest", "/v1/feed?sort=to_label",
  "/v1/feed?min_score=60&ticker=TICKER", "/v1/feed?min_score=70&tuning=off", "/v1/feed?min_score=70&include_duplicates=1",
  "/v1/aux/feed?min_score=70", "/v1/aux/feed?min_score=60", "/v1/aux/feed?order=newest", "/v1/aux/feed?sort=to_label", "/v1/aux/feed?min_score=70&tuning=off",
  "/v1/near-miss?kind=coverage", "/v1/near-miss?kind=aux", "/p/today", "/p/today?range=7d&rejects=1"];
// The switch sets the views are compared under: the lift off and on, the fold on and off.
const CONFIGS = { plain: {}, lift: { RAISE_LIFT: "on" }, liftNoFold: { RAISE_LIFT: "on", DUP_FOLD: "off" } };

async function viewDigests(extra) {
  return frozen(async () => {
    const feeds = seed(CT, CT2, extra), today = seed("TST", "TS2", extra);
    const out = {};
    for (const p of VIEW_PATHS) {
      const isToday = p.startsWith("/p/");
      const fx = isToday ? today : feeds;
      const raw = fx.env.DB;
      const env = { ...fx.env, DB: recorded(raw) };
      const r = isToday ? await openToday(env, p) : await call(env, "GET", p.replace("TICKER", CT));
      assert.equal(r.status, 200, `${p}: ${r.text.slice(0, 200)}`);
      const sql = env.DB.log.map(([s]) => (Array.isArray(s) ? "batch" : s)).join("\n;\n");
      out[p] = { sql: sha(norm(withOldAuxOrder(sql))), body: sha(norm(isToday ? mainOf(r.text) : r.text)) };
    }
    return out;
  });
}

// POST bodies. LABEL_ONLY: today's label bodies. WITH_OWNER: bodies carrying owner_score.
const LABEL_ONLY = [
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a66, label: "medium" } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a62, label: "too_low", reason: "missed_detail" } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a75, label: "noise", note: "Synthetic note" } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.waiting, label: "too_high" } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a34 } }),
  (c, a) => ({ path: "/v1/aux/feedback", body: { item_id: a.c66, label: "medium" } }),
  (c, a) => ({ path: "/v1/aux/feedback", body: { item_id: a.c72, label: "low", note: "Synthetic aux note" } }),
];
const WITH_OWNER = [
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a66, label: "medium", owner_score: 85 } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a62, owner_score: 85 } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a88, label: "low", owner_score: 99, universe_id: "u9" } }),
  (c) => ({ path: "/v1/feedback", body: { item_id: c.a75, label: "noise", owner_score: "abc" } }),
  (c, a) => ({ path: "/v1/aux/feedback", body: { item_id: a.c66, label: "high", owner_score: 92 } }),
  (c, a) => ({ path: "/v1/aux/feedback", body: { item_id: a.c64, owner_score: 40 } }),
];

async function postDigest(extra, bodies) {
  return frozen(async () => {
    const { env: base, c, a } = seed(CT, CT2, extra);
    const raw = base.DB;
    const env = { ...base, DB: recorded(raw) };
    const answers = [];
    for (const mk of bodies) {
      const { path, body } = mk(c, a);
      answers.push(await call(env, "POST", path, body));
    }
    const rows = {
      feedback: raw.db.prepare("SELECT * FROM feedback ORDER BY id").all(),
      aux_feedback: raw.db.prepare("SELECT * FROM aux_feedback ORDER BY id").all(),
      audit_log: raw.db.prepare("SELECT * FROM audit_log ORDER BY id").all(),
    };
    return sha(norm(JSON.stringify({ answers, sql: env.DB.log, rows })));
  });
}

// Recorded on the base commit, before any owner-grade code. The /p/today entries were re-pinned when the near-miss strip
// was removed (owner, 2026-12-02): they are what 719156b answers with the strip cut out of <main> and its one statement
// left out (checked on 719156b); every other entry is as recorded. Phase 5 (wide net): the feed and near-miss SQL
// digests were re-pinned (OG_RECORD=1) when the duplicate guard gained target_wide and the near-miss shelf left
// the wide-net drains' rows out (index.js passes the catalog's wide-net keys); every body digest is unchanged.
const BASE = {
  views: {
    plain: {
      "/v1/feed?min_score=70": { sql: "f3ad0aa5960c068633698ae40169be53a8b245fe8c715a1d2e6832f30c158eb2", body: "95d34f7ad2a6c65cf3b4b610a6f85136ac943d7cbfe5f4d0651ca8f55f0e7be3" },
      "/v1/feed?min_score=60": { sql: "f3ad0aa5960c068633698ae40169be53a8b245fe8c715a1d2e6832f30c158eb2", body: "41eb8daed01d7a431ddda484b2dd319e768dce7d030b4294bbf9c12a3345d4cc" },
      "/v1/feed?min_score=86": { sql: "f3ad0aa5960c068633698ae40169be53a8b245fe8c715a1d2e6832f30c158eb2", body: "01e8021a0317547da25cdb294ad31aecb90abf9da57a7db88f6b3ed56c8be150" },
      "/v1/feed": { sql: "8f0cd898c26a7f739c965464114acdae13388bdc747f5958f22bb969f0e328ef", body: "45cbb89b9fa0bd515e2a02b936b8f42641a19c98fc01fdcb23edccab653e92ab" },
      "/v1/feed?order=newest": { sql: "396234da2b968afb9820795cfc7f2db48abef099e81d2850385aff5b444b102f", body: "880d3f5268774657afcdcdd439e4f4b8754f0104a3b77006de4fd1045916554b" },
      "/v1/feed?sort=to_label": { sql: "a32559ea4fc13cd7f21d93dc8f7716f1c4bd16b1a02ac56a24e7d39d4ddd8a9b", body: "ee4d22cd685f6c742f8fd06d1fd1398ab72fbf636ba0820c689cbd6ef0c92b85" },
      "/v1/feed?min_score=60&ticker=TICKER": { sql: "ff8163573d6e86ced0ffa6facf45772c23cc63682995eca03eda87b3ed7b55b0", body: "6d302ae1b3284268a00e16d5575fd0c091a40c960175fdf70aa8de10146df2fb" },
      "/v1/feed?min_score=70&tuning=off": { sql: "ab59900b06f469240e39e70fb5c14703752276e792ad82c3f3e30a87f37983ef", body: "45d87288bf25d40ba2068af526997790f664a72c16db3d30e6b13166ddae5442" },
      "/v1/feed?min_score=70&include_duplicates=1": { sql: "041025a5500265a779725f6cabc6def7ba9dcc3d3eb97d4546b608b08caeaece", body: "95d34f7ad2a6c65cf3b4b610a6f85136ac943d7cbfe5f4d0651ca8f55f0e7be3" },
      "/v1/aux/feed?min_score=70": { sql: "ee9548a9598b5f6490c84a3b4df36fd74fe9c87d0332cc9ab0bc50668dd7dd5e", body: "caed453705bca466b26c9b29cb827b5259a3e0e476914e80a6e6d243c3ceb95c" },
      "/v1/aux/feed?min_score=60": { sql: "ee9548a9598b5f6490c84a3b4df36fd74fe9c87d0332cc9ab0bc50668dd7dd5e", body: "6609ce738a9391191ba4be8d1129895dd36105615db6b4a71b4798aafcfed8a7" },
      "/v1/aux/feed?order=newest": { sql: "ea8459bf38d50bd1815833dcc3c653b4ec7baa5ba9bd636e7fb6eeb4916183e0", body: "01a4eaaec85cec6560ff18b7fbf8faaf769834fcd93fb8ab525a0f92e65b5c5e" },
      "/v1/aux/feed?sort=to_label": { sql: "c1d7d94b28fb4d6d61c42e967bc0e1c02e9f92007e4c4f8981449cbd14ef3555", body: "eb43d2965b57b872cf963962d59903fd86a69abf5137a4921ec6cba9ab5688e2" },
      "/v1/aux/feed?min_score=70&tuning=off": { sql: "30b4cfdc76870861ed50ea7c88e675c4681922a52755e7f399b7d9a410fe2e68", body: "590ef9ee82aff2accd9cfca0664fa82a2837b6c5fafa9f5e72ccef2a4f6b8d55" },
      "/v1/near-miss?kind=coverage": { sql: "70edcd6197d9a8a4f300346e79b684a6d286d932e600dcd4defbcee66b1a9527", body: "fea8c8ba21ecf9d5fa572297236588474134fa8747cffa603506c5df86cee72e" },
      "/v1/near-miss?kind=aux": { sql: "ad7a15918a85d48ec78cdf0ed753aa16d6fccaa727026a45e67488661acb5eee", body: "2ecb31bee5e56c88777f417b4e792ce4ffe5fd85de3cb6fe3340901ef1517aa2" },
      "/p/today": { sql: "3ae3753aa0d22e840595c1945735fab00fc48b481953a0f08159744d3aa50c24", body: "7111c348301d5cf6ef1f22bf9adbce968f378bae7adeb7b9e24e37e7c7b7d800" },
      "/p/today?range=7d&rejects=1": { sql: "3ae3753aa0d22e840595c1945735fab00fc48b481953a0f08159744d3aa50c24", body: "cf77ad780dd34034e39eefad6cce04fdb991745d2649df81d8a42c6f45feedd3" },
    },
    lift: {
      "/v1/feed?min_score=70": { sql: "c09e0efffcf9619f6b2859070605f2f4f56380a5fcf9b743c32aebe5a9ac326b", body: "e3e2fd08f0f44b45b22d0a7d043cf9d80e92994d6fc25c7f4a66e70c1d45a1c2" },
      "/v1/feed?min_score=60": { sql: "c09e0efffcf9619f6b2859070605f2f4f56380a5fcf9b743c32aebe5a9ac326b", body: "802ed6daa587551d4bb114627ec1b6c353fcb818501c9853517cdb400fbbb90c" },
      "/v1/feed?min_score=86": { sql: "c09e0efffcf9619f6b2859070605f2f4f56380a5fcf9b743c32aebe5a9ac326b", body: "9c1eeea4e26651e2b9e8cba2c3b91ae956c694c46da457297f1f87f1a040dfed" },
      "/v1/feed": { sql: "a050e99676a3a8663783505a24760c0a8cc20b1e59ac8cd0fc654f34abba52c7", body: "4c041b5961ccbc91ff7b3b6210f27db4440d1e3383275509fae57dac6d4cb712" },
      "/v1/feed?order=newest": { sql: "396234da2b968afb9820795cfc7f2db48abef099e81d2850385aff5b444b102f", body: "ed547d7e9bf52774e50ddc468a9b446711a2a63242bb6396b0f2803b9b375f51" },
      "/v1/feed?sort=to_label": { sql: "a32559ea4fc13cd7f21d93dc8f7716f1c4bd16b1a02ac56a24e7d39d4ddd8a9b", body: "a1949c91371284d1f389ad50d9464c24e0ea5491189cfdadee46fd600a9e850e" },
      "/v1/feed?min_score=60&ticker=TICKER": { sql: "cc54d0bc736a45ab26821649ef9b8416d277c43e4c76980928e6eb340b5cbaec", body: "d245d35863c3dd90a2d6a8de0e4cc11f2af61b8138f74127e0192ea49ff76e02" },
      "/v1/feed?min_score=70&tuning=off": { sql: "ab59900b06f469240e39e70fb5c14703752276e792ad82c3f3e30a87f37983ef", body: "0cc8799b2f33d77e3c4f1ceaab47834c968215603d79a9cb6254253d7202f9fc" },
      "/v1/feed?min_score=70&include_duplicates=1": { sql: "b83685f2908454438e19c3f99d7c1a3a64422d812e045c5493df1c32ba3aed5f", body: "e3e2fd08f0f44b45b22d0a7d043cf9d80e92994d6fc25c7f4a66e70c1d45a1c2" },
      "/v1/aux/feed?min_score=70": { sql: "b0df2cff542c19c5e93cdcea4ea395c74b1d8cf9439aaa850838462bd551aee9", body: "fad47cac65ec88a83dd2039e30bc90d233cd6a13cddacda348b90b6190fc72e2" },
      "/v1/aux/feed?min_score=60": { sql: "b0df2cff542c19c5e93cdcea4ea395c74b1d8cf9439aaa850838462bd551aee9", body: "08e20805d5b2e049a2e24f65bcf00053bdc0a84c9606ccd2cb39f42c51947ab1" },
      "/v1/aux/feed?order=newest": { sql: "ea8459bf38d50bd1815833dcc3c653b4ec7baa5ba9bd636e7fb6eeb4916183e0", body: "79f0c33fff8c01120a9b7f6a96f2c4917d49913cf5942b210b287b4f9262e706" },
      "/v1/aux/feed?sort=to_label": { sql: "c1d7d94b28fb4d6d61c42e967bc0e1c02e9f92007e4c4f8981449cbd14ef3555", body: "e14841bc603af51509a287a5bed247ad349cba65067d963e837cf1a436e9fcf7" },
      "/v1/aux/feed?min_score=70&tuning=off": { sql: "30b4cfdc76870861ed50ea7c88e675c4681922a52755e7f399b7d9a410fe2e68", body: "1cd91bc34f819ccccd0951f544580e6a98f809227c7c0464b817ae1ffcc669bc" },
      "/v1/near-miss?kind=coverage": { sql: "1b43c9e84215ed7617a753c896161a9f7cfa7566ba3b593759a66c500fb274ab", body: "3ae27ef150f5542800671cb75eb081dcd3c70e8f03e55606f05dfde77d0967c1" },
      "/v1/near-miss?kind=aux": { sql: "1175a74433442e41114396b79b4e9fcf0fe50a49439839ed5faae6a4d8498d3d", body: "4ccf0c06d50f13221b4028fe336e1a39552fcaa2c01dcf2a9ba06c2fc763a261" },
      "/p/today": { sql: "eb6d358c6d4c4f35e7165fcbe308cc97d9f18a5af319b6e4f99c8eb0488933c1", body: "b9818d6b2f991121430a96aef3d8d070d536fe78e7491dd4604736d73b3a470d" },
      "/p/today?range=7d&rejects=1": { sql: "eb6d358c6d4c4f35e7165fcbe308cc97d9f18a5af319b6e4f99c8eb0488933c1", body: "58da359d637dd1f7a99db27c48ebc8877626c250337fc679941192c4d479cd7c" },
    },
    liftNoFold: {
      "/v1/feed?min_score=70": { sql: "94e550b41e984fa78b580c32932855be78f405324a5c835ad8a3d4be9b270cad", body: "e3e2fd08f0f44b45b22d0a7d043cf9d80e92994d6fc25c7f4a66e70c1d45a1c2" },
      "/v1/feed?min_score=60": { sql: "94e550b41e984fa78b580c32932855be78f405324a5c835ad8a3d4be9b270cad", body: "802ed6daa587551d4bb114627ec1b6c353fcb818501c9853517cdb400fbbb90c" },
      "/v1/feed?min_score=86": { sql: "94e550b41e984fa78b580c32932855be78f405324a5c835ad8a3d4be9b270cad", body: "9c1eeea4e26651e2b9e8cba2c3b91ae956c694c46da457297f1f87f1a040dfed" },
      "/v1/feed": { sql: "6765713ec8e543458cd303e8092de93dc0203183da12e507efefdf725165cfee", body: "4c041b5961ccbc91ff7b3b6210f27db4440d1e3383275509fae57dac6d4cb712" },
      "/v1/feed?order=newest": { sql: "59e7bebfe8d55a6b46fbb6ce642bfee9a4836ae6a4ae19801ed61c63ddc70eea", body: "ed547d7e9bf52774e50ddc468a9b446711a2a63242bb6396b0f2803b9b375f51" },
      "/v1/feed?sort=to_label": { sql: "08a7d8086ea68f801df83e0d12ed6c58e031f48a852c132136190750cb8cb465", body: "a1949c91371284d1f389ad50d9464c24e0ea5491189cfdadee46fd600a9e850e" },
      "/v1/feed?min_score=60&ticker=TICKER": { sql: "0bf8b491e64f5ac638d83d41c8a7d381a8d5a7c81b112e1343c4ee56d75f906d", body: "d245d35863c3dd90a2d6a8de0e4cc11f2af61b8138f74127e0192ea49ff76e02" },
      "/v1/feed?min_score=70&tuning=off": { sql: "2920b7b55922bb476766e50b777baa476f971cae71b37bcb7ceb7a4adee2a96c", body: "0cc8799b2f33d77e3c4f1ceaab47834c968215603d79a9cb6254253d7202f9fc" },
      "/v1/feed?min_score=70&include_duplicates=1": { sql: "e4f1571128a4a757a148a52c060959e6b42d0a0ceb12ed309a2b668ba9463f99", body: "e3e2fd08f0f44b45b22d0a7d043cf9d80e92994d6fc25c7f4a66e70c1d45a1c2" },
      "/v1/aux/feed?min_score=70": { sql: "9fa0a6fafe42832123323a9d4c52a0a370339449767bd99d77c4ca8521e92034", body: "fad47cac65ec88a83dd2039e30bc90d233cd6a13cddacda348b90b6190fc72e2" },
      "/v1/aux/feed?min_score=60": { sql: "9fa0a6fafe42832123323a9d4c52a0a370339449767bd99d77c4ca8521e92034", body: "08e20805d5b2e049a2e24f65bcf00053bdc0a84c9606ccd2cb39f42c51947ab1" },
      "/v1/aux/feed?order=newest": { sql: "6685bafbeb15c812da39c66409e984209fd1261383d951d5ca0effd6354500b5", body: "79f0c33fff8c01120a9b7f6a96f2c4917d49913cf5942b210b287b4f9262e706" },
      "/v1/aux/feed?sort=to_label": { sql: "26c4af25f62e5cda0a33a0c5998ec8ae4d7f889c0776ce8c0f7a8db74b80e145", body: "e14841bc603af51509a287a5bed247ad349cba65067d963e837cf1a436e9fcf7" },
      "/v1/aux/feed?min_score=70&tuning=off": { sql: "1d8ad5eb039a9a36c6ed4f9447374fc551885386930d2610912405643e1cbb6f", body: "1cd91bc34f819ccccd0951f544580e6a98f809227c7c0464b817ae1ffcc669bc" },
      "/v1/near-miss?kind=coverage": { sql: "1b43c9e84215ed7617a753c896161a9f7cfa7566ba3b593759a66c500fb274ab", body: "3ae27ef150f5542800671cb75eb081dcd3c70e8f03e55606f05dfde77d0967c1" },
      "/v1/near-miss?kind=aux": { sql: "1175a74433442e41114396b79b4e9fcf0fe50a49439839ed5faae6a4d8498d3d", body: "4ccf0c06d50f13221b4028fe336e1a39552fcaa2c01dcf2a9ba06c2fc763a261" },
      "/p/today": { sql: "4bf80c110c64c7e83d6dca10a1b4e74af2b66419d558601162a57b3b20b609bd", body: "b9818d6b2f991121430a96aef3d8d070d536fe78e7491dd4604736d73b3a470d" },
      "/p/today?range=7d&rejects=1": { sql: "4bf80c110c64c7e83d6dca10a1b4e74af2b66419d558601162a57b3b20b609bd", body: "58da359d637dd1f7a99db27c48ebc8877626c250337fc679941192c4d479cd7c" },
    },
  },
  posts: {
    labelOnly: { plain: "8f0c68740dbdbf46bd3fbba641bfa844e97acdb3f9a72c21d970aa54c3244426", lift: "8f0c68740dbdbf46bd3fbba641bfa844e97acdb3f9a72c21d970aa54c3244426", liftNoFold: "8f0c68740dbdbf46bd3fbba641bfa844e97acdb3f9a72c21d970aa54c3244426" },
    withOwner: { plain: "8c455f00ec1ff256ba1cb09e4216c52ac46a6b1e196310241688db00e0d51c99", lift: "8c455f00ec1ff256ba1cb09e4216c52ac46a6b1e196310241688db00e0d51c99", liftNoFold: "8c455f00ec1ff256ba1cb09e4216c52ac46a6b1e196310241688db00e0d51c99" },
  },
};

const OFF_VALUES = [undefined, "off", "", "ON", " on", "on ", "true", "1"];
const RECORD = process.env.OG_RECORD === "1";

test("W-F3-4: with OWNER_GRADES unset or not exactly \"on\", the feeds, near-miss and Today prepare the base SQL and answer the base bytes", async () => {
  if (RECORD) {
    for (const [name, extra] of Object.entries(CONFIGS)) BASE.views[name] = await viewDigests(extra);
    console.log(`OG_RECORD views ${JSON.stringify(BASE.views)}`);
    return;
  }
  for (const [name, extra] of Object.entries(CONFIGS)) {
    for (const v of OFF_VALUES) {
      const got = await viewDigests(v === undefined ? extra : { ...extra, OWNER_GRADES: v });
      assert.deepEqual(got, BASE.views[name], `${name} OWNER_GRADES=${JSON.stringify(v)}`);
    }
  }
});

test("W-F3-4: with OWNER_GRADES unset or not exactly \"on\", POST /v1/feedback and /v1/aux/feedback run the base statements, answer the base bytes and store the base rows, owner_score bodies included", async () => {
  if (RECORD) {
    for (const [name, extra] of Object.entries(CONFIGS)) {
      BASE.posts.labelOnly[name] = await postDigest(extra, LABEL_ONLY);
      BASE.posts.withOwner[name] = await postDigest(extra, WITH_OWNER);
    }
    console.log(`OG_RECORD posts ${JSON.stringify(BASE.posts)}`);
    return;
  }
  for (const [name, extra] of Object.entries(CONFIGS)) {
    for (const v of OFF_VALUES) {
      const e = v === undefined ? extra : { ...extra, OWNER_GRADES: v };
      assert.equal(await postDigest(e, LABEL_ONLY), BASE.posts.labelOnly[name], `${name} label-only OWNER_GRADES=${JSON.stringify(v)}`);
      assert.equal(await postDigest(e, WITH_OWNER), BASE.posts.withOwner[name], `${name} with owner_score OWNER_GRADES=${JSON.stringify(v)}`);
    }
  }
});

test("W-F3-4: off, a body with owner_score and a label saves the label alone; one with owner_score and no label gets the label 400", async () => {
  await frozen(async () => {
    const { env, c } = seed(CT, CT2);
    const saved = await call(env, "POST", "/v1/feedback", { item_id: c.a66, label: "medium", owner_score: 85 });
    assert.equal(saved.status, 200);
    assert.ok(!/owner_score|"lift"/.test(saved.text), saved.text);
    const row = env.DB.db.prepare("SELECT label, owner_score, universe_id FROM feedback WHERE item_id = ? ORDER BY id DESC LIMIT 1").get(c.a66);
    assert.deepEqual({ ...row }, { label: "medium", owner_score: null, universe_id: "u1" });
    const refused = await call(env, "POST", "/v1/feedback", { item_id: c.a62, owner_score: 85 });
    assert.equal(refused.status, 400);
    assert.match(JSON.parse(refused.text).error, /^label must be one of /);
  });
});

test("W-F3-7: label-only bodies run the same statements, answer the same bytes and store the same rows with OWNER_GRADES=on", async () => {
  if (RECORD) return;
  for (const [name, extra] of Object.entries(CONFIGS)) {
    assert.equal(await postDigest({ ...extra, OWNER_GRADES: "on" }, LABEL_ONLY), BASE.posts.labelOnly[name], name);
  }
});

// --- W-F3-11, W-F3-12 ------------------------------------------------------------------------------------
// The grader routes over the fixture (owner-graded rows stored), then a claim and a grade file in both pipelines.
async function graderRoutes(extra) {
  return frozen(async () => {
    const { env: base, c } = seed(CT, CT2, extra);
    const raw = base.DB;
    const env = { ...base, DB: recorded(raw) };
    const out = {};
    for (const p of ["/v1/labels", "/v1/labels?limit=3", "/v1/aux/labels", "/v1/aux/labels?days=1", "/v1/recent", `/v1/recent?ticker=${CT}`, "/v1/aux/recent", "/v1/stats"]) {
      out[`GET ${p}`] = await call(env, "GET", p, undefined, "grader");
    }
    const claim = await call(env, "POST", "/v1/queue/claim", { limit: 5, run_id: "syn_run_og" }, "grader");
    out["POST /v1/queue/claim"] = claim;
    const cid = JSON.parse(claim.text).claim_id;
    const g = (id, score) => ({ item_id: id, score, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"] });
    out["POST /v1/grades"] = await call(env, "POST", "/v1/grades", { claim_id: cid, run_id: "syn_run_og", grades: [g(c.waiting, 71), g(c.oNull, 44)] }, "grader");
    const ac = await call(env, "POST", "/v1/aux/claim", { limit: 5, run_id: "syn_run_og_aux" }, "grader");
    out["POST /v1/aux/claim"] = ac;
    out.sql = env.DB.log;
    return sha(norm(JSON.stringify(out)));
  });
}

test("W-F3-11: the grader routes answer the same bytes and run the same statements with OWNER_GRADES unset and on", async () => {
  if (RECORD) return;
  for (const extra of Object.values(CONFIGS)) {
    const off = await graderRoutes(extra);
    assert.equal(await graderRoutes({ ...extra, OWNER_GRADES: "on" }), off);
    assert.equal(await graderRoutes({ ...extra, OWNER_GRADES: "off" }), off);
  }
});

test("W-F3-12: the raise-example capture over label-only feedback posted with OWNER_GRADES on stores the rows it stores with the switch unset", async () => {
  if (RECORD) return;
  const capture = (extra) => frozen(async () => {
    const { env, c, a } = seed(CT, CT2, { RAISE_EXAMPLES: "record", ...extra });
    for (const mk of LABEL_ONLY) { const { path, body } = mk(c, a); await call(env, "POST", path, body); }
    await call(env, "POST", "/v1/feedback", { item_id: c.a34, label: "high" });
    RX.resetRaiseWarnings();
    await RX.raiseExamplesTick(env, { now: NOW });
    return JSON.stringify(env.DB.db.prepare("SELECT * FROM raise_examples ORDER BY id").all());
  });
  const off = await capture({});
  assert.ok(JSON.parse(off).length >= 1, "the capture keeps a raise");
  assert.equal(await capture({ OWNER_GRADES: "on" }), off);
});
