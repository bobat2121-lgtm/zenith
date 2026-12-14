// The grader's full note (FULL_WHY, default on): a coverage grade stores the first 400 characters of the grader's
// why; the submit recording (ledger.js) keeps the whole note in grade_full_whys as its last step, fail-open.
//   FW-2  what is kept: 1,200 characters kept whole; 300 none; 9,000 the first 8,000 with the full length; an item_id
//         sent twice: the stored grade's note, never the other raw's, and neither when the stored part cannot tell;
//         an empty, blank or short why beside the long note never hides it; two starts that differ only in an
//         astral character cut at 400 are stored alike (U+FFFD), so neither is kept; starts are told apart only up
//         to a U+0000 (a database could cut bound text there); generated double sends: a kept note is always the
//         stored grade's
//   FW-2b two admin submits with no run id for one item, the first's full-note write landing in time, late or last:
//         a note is kept only on the grade it produced; notes with the same stored start, or a file that sends one
//         item_id twice, keep none that could be another's; the write reads its grades by index
//   FW-3  lib.js normalizeGrade stores a 401-character why as 400 (the 400 ledger.js compares with)
//   FW-4  an aux submit never writes a row (an aux why over 400 is refused, never cut)
//   FW-5  fail-open: the table missing or the write throwing leaves the submit answer, stamps and events as they
//         are; a retry adds no row; a note the body CHECK would refuse is skipped, never taking the submit's
//         other notes with it
//   FW-5b the full-note write delayed past the recording's timer: the run facts and the rule manifest are written
//   FW-6  the item record: why_full on each grade (and the twin's), fullwhys; a read failure gives "unavailable" and
//         changes nothing else; the item page's full-note block; the read is one unique-index search
//   FW-7  the why_kept tile: counts (at the cap, kept, lost, unsure), ok / warn, its place in the daily checks, its plan
//   FW-9  the migration: additive, applies twice and alone on the files before it; the CHECK refuses an 8,001-char body
// The Worker runs from a temp copy of worker/src whose bundle is synthetic (covered.json names TST, TS2 and TSTX
// only). Synthetic rows only (example.com, syn_* sources and run ids). Fixed clock (mock.timers, Date only).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { zenithDb, FakeD1 } from "./helpers/worker-env.js";
import { TOKENS, sessionCookie, spyDb } from "./helpers/portal.js";

const SRC = new URL("../worker/src/", import.meta.url);
const MIGRATIONS = new URL("../worker/migrations/", import.meta.url);
const SYN_COVERED = {
  generated_from: "synthetic",
  tickers: ["TST", "TS2", "TSTX"],
  sources: { syn_tst_news: "TST", syn_ts2_news: "TS2", syn_tstx_news: "TSTX" },
  counterparty: {},
  records: [],
  channels: { syn_tst_news: "direct" },
  media_accounts: {},
};
const SYN_AUX = {
  generated_from: "synthetic",
  sources: { syn_aux_wire: { entity: "synthwing", name: "Synthwing", status: "private", lane: "aux" } },
  exclude: {},
  register_groups: {},
};

// worker/src copied to a temp dir; covered.json and aux-sources.json point at the synthetic maps.
async function loadSynthetic() {
  const dir = mkdtempSync(join(tmpdir(), "zenith-fullwhy-"));
  writeFileSync(join(dir, "covered.json"), JSON.stringify(SYN_COVERED));
  writeFileSync(join(dir, "aux-sources.json"), JSON.stringify(SYN_AUX));
  const own = new Set(["covered.json", "aux-sources.json"]);
  for (const f of readdirSync(SRC).filter((f) => f.endsWith(".js"))) {
    let code = readFileSync(new URL(f, SRC), "utf8").replace(/from\s+"\.\/([^"]+\.json)"/g, (m, rel) =>
      `from "${own.has(rel) ? pathToFileURL(join(dir, rel)).href : new URL(rel, SRC).href}" with { type: "json" }`);
    if (f === "relations.generated.js") code = 'export const RELATIONS_VERSION = "rel-syn";\nexport const RELATIONS = {"basis":"files","peers":{},"rivals":{},"key_accounts":{}};\n';
    if (f === "calendar.generated.js") code = 'export const CALENDAR_VERSION = "c-syn";\nexport const CALENDAR = [];\n';
    writeFileSync(join(dir, f), code);
  }
  const imp = (n) => import(pathToFileURL(join(dir, n)).href);
  return { imp, worker: (await imp("index.js")).default };
}
const { imp, worker } = await loadSynthetic();
const L = await imp("ledger.js");
const IR = await imp("item-record.js");
const { normalizeGrade } = await imp("lib.js");

// A fixed "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const MIN = 60_000, HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
// A synthetic grader note of exactly n characters (no leading or trailing space, so the squash keeps n).
function note(n, tag = "") {
  let s = "";
  for (let k = 1; s.length < n; k++) s += `Synthetic grader note ${tag}part ${k} on the widget order and its terms. `;
  return `${s.slice(0, n - 1)}.`;
}
// 523 raw characters that squash to 323 (lib.js clip): the stored why holds the whole note.
const SPACED = `${"Synthetic note.          \n".repeat(20)}end`;

async function fixedClock(fn, apis = ["Date"]) {
  let n = 0;
  mock.timers.enable({ apis, now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}

const BEARER = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN };
const requestOf = (method, path, body, role) => new Request(`https://zenith.example.com${path}`, { method,
  headers: { authorization: `Bearer ${BEARER[role]}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function send(env, method, path, body, role = "grader") {
  const pending = [];
  const r = await worker.fetch(requestOf(method, path, body, role), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, text: await r.text() };
  await Promise.all(pending);
  return { ...out, json: JSON.parse(out.text) };
}
async function page(env, path) {
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers: { cookie: await sessionCookie(env, NOW) } }), env,
    { waitUntil: () => {} });
  return { status: r.status, text: /<main>.*<\/main>/s.exec(await r.text())?.[0] ?? "" };
}

let seq = 0;
function cov(env, over = {}) {
  const n = ++seq;
  const it = { ticker: "TST", source_key: "syn_tst_news", seen: ago((20 - (n % 10)) * 10 * MIN), ...over };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified,
      ingested_at, state, skip_reason, attempts, role, affects, excerpt, excerpt_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0, NULL, NULL, NULL, NULL)`)
    .run(500 + n, it.source_key, it.ticker, `https://example.com/syn/cov/${n}`, `Synthetic coverage item ${n}`, ago(5 * HOUR), it.seen, it.seen).lastInsertRowid);
}
function aux(env) {
  const n = ++seq;
  return Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_aux_wire', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0, NULL, NULL)`)
    .run(900 + n, `https://example.com/syn/aux/${n}`, `Synthetic aux item ${n}`, ago(5 * HOUR), ago(2 * HOUR), ago(2 * HOUR)).lastInsertRowid);
}
const covGrade = (id, over = {}) => ({ item_id: id, score: 78, why: "Synthetic reason", read_source: true, confidence: 0.8, flags: ["reason:material"], ...over });
const auxGrade = (id, over = {}) => ({ item_id: id, entity: "Synthwing", score: 74, band: "digest", event_type: "contract", why: "Synthetic aux reason",
  reads_through: [], flags: ["reason:material"], confidence: 0.8, read_source: true, dup_of: null, covered_ticker: null, ...over });

const freshEnv = (extra = {}) => ({ DB: zenithDb(), ...TOKENS, ...extra });
const rows = (env, sql, ...a) => env.DB.rows(sql, ...a).map((r) => ({ ...r }));
const kept = (env) => rows(env, "SELECT * FROM grade_full_whys ORDER BY id");
const count = (env, table) => rows(env, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;

// A coverage claim of n new items, then the grades file built from their ids (as the grader submits it).
async function claimCoverage(env, n, run = "syn_run_fw") {
  const ids = Array.from({ length: n }, () => cov(env));
  const claim = await send(env, "POST", "/v1/queue/claim", { limit: 20, run_id: run, model: "syn-model" });
  assert.equal(claim.status, 200, claim.text);
  return { ids, claimId: claim.json.claim_id, run };
}
const fileOf = (c, grades) => ({ claim_id: c.claimId, run_id: c.run, model: "syn-model", grades });
const gradeOf = (env, itemId, ticker = "TST") => rows(env, "SELECT id, why FROM grades WHERE item_id = ? AND ticker = ? ORDER BY id DESC", itemId, ticker)[0];

// --- FW-2, FW-3 ----------------------------------------------------------------------------------
test("FW-2: a why of 1,200 characters is kept whole next to the stored 400; 300 keeps no row; 9,000 keeps the first 8,000 and the full length", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 6);
    const whys = [note(1200, "a "), note(300, "b "), note(9000, "c "), note(401, "d "), SPACED, note(400, "e ")];
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [...whys.map((why, k) => covGrade(c.ids[k], { why })),
      covGrade(`${c.ids[0]}#TSTX`, { score: 71, why: note(700, "x ") })]));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.accepted, 7, res.text);
    const got = kept(env);
    const byGrade = new Map(got.map((r) => [r.grade_id, r]));
    const check = (itemId, ticker, full) => {
      const g = gradeOf(env, itemId, ticker);
      assert.equal(g.why, full.slice(0, 400), "the grade keeps the first 400 characters");
      const r = byGrade.get(g.id);
      assert.ok(r, `a row for grade ${g.id}`);
      assert.deepEqual({ universe_id: r.universe_id, pipeline: r.pipeline, item_id: r.item_id, run_id: r.run_id, raw_chars: r.raw_chars, stored_chars: r.stored_chars,
        body: r.body, sha: r.sha, at: r.at },
      { universe_id: "u1", pipeline: "coverage", item_id: itemId, run_id: c.run, raw_chars: full.length, stored_chars: 400, body: full.slice(0, 8000), sha: sha(full),
        at: new Date(NOW).toISOString() });
    };
    check(c.ids[0], "TST", whys[0]);
    check(c.ids[2], "TST", whys[2]);
    check(c.ids[3], "TST", whys[3]);
    check(c.ids[0], "TSTX", note(700, "x "));
    assert.equal(byGrade.get(gradeOf(env, c.ids[2]).id).body.length, 8000);
    assert.equal(byGrade.get(gradeOf(env, c.ids[2]).id).raw_chars, 9000);
    for (const k of [1, 4, 5]) assert.equal(byGrade.has(gradeOf(env, c.ids[k]).id), false, `no row for a why of ${whys[k].length} raw characters`);
    assert.equal(gradeOf(env, c.ids[4]).why.length, 323, "the spaced note squashes to 323 and is stored whole");
    assert.equal(got.length, 4);

    // An admin grade with no run id: the row carries no run id either.
    const adminId = cov(env);
    const admin = await send(env, "POST", "/v1/grades", { grades: [covGrade(adminId, { score: 62, why: note(800, "f ") })] }, "admin");
    assert.equal(admin.json.accepted, 1, admin.text);
    const a = byGradeOf(env).get(gradeOf(env, adminId).id);
    assert.deepEqual([a.run_id, a.raw_chars, a.stored_chars, a.body], [null, 800, 400, note(800, "f ")]);
  });
});
const byGradeOf = (env) => new Map(kept(env).map((r) => [r.grade_id, r]));

test("FW-2: an item_id sent twice, one grade stored and one refused or already stored: the stored grade's note is kept, never the other's", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 5);
    const [stored, refused, alone, second, twin] = c.ids;
    // twin: two notes that share their first 400 characters, so the stored why cannot tell them apart.
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [
      covGrade(stored, { why: note(1200, "a ") }), covGrade(stored, { score: 140, why: note(900, "z ") }),
      covGrade(alone, { why: note(800, "c ") }),
      covGrade(refused, { score: 140, why: note(1000, "r ") }), covGrade(refused, { why: note(1100, "s ") }),
      covGrade(second, { why: note(700, "f ") }), covGrade(second, { why: note(950, "g ") }),
      covGrade(twin, { score: 140, why: note(1000, "t ") }), covGrade(twin, { why: note(1300, "t ") })]));
    assert.deepEqual([res.json.accepted, res.json.already_accepted, res.json.rejected.length], [5, 1, 3], res.text);
    const got = byGradeOf(env);
    const keptFor = (itemId) => got.get(gradeOf(env, itemId).id);
    for (const [itemId, full] of [[stored, note(1200, "a ")], [alone, note(800, "c ")], [refused, note(1100, "s ")], [second, note(700, "f ")]]) {
      assert.equal(gradeOf(env, itemId).why, full.slice(0, 400));
      const r = keptFor(itemId);
      assert.ok(r, `a row for item ${itemId}`);
      assert.deepEqual([r.raw_chars, r.stored_chars, r.body, r.sha], [full.length, 400, full, sha(full)], `item ${itemId}`);
    }
    assert.equal(keptFor(twin), undefined, "two notes with the same stored start: neither is kept (never a guess)");
    assert.equal(got.size, 4);
  });
});

test("FW-2: an item_id sent twice with an empty, blank or short why next to a long note: the stored grade's note is kept and the tile counts it", async () => {
  seq = 0;
  await fixedClock(async () => {
    const { whyKeptCheck } = await imp("why-kept.js");
    const env = freshEnv();
    const c = await claimCoverage(env, 6);
    const [empty, short, blank, control, shortStored, same] = c.ids;
    const head = note(1200, "w ").slice(0, 400);
    assert.equal(head.trim(), head, "the 400-character why squashes to itself");
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [
      covGrade(empty, { why: "" }), covGrade(empty, { why: note(1200, "e ") }),
      covGrade(short, { score: 140, why: "Synthetic" }), covGrade(short, { why: note(1200, "p ") }),
      covGrade(blank, { why: note(1100, "b ") }), covGrade(blank, { why: "   " }),
      covGrade(control, { score: 140, why: note(900, "r ") }), covGrade(control, { why: note(1000, "k ") }),
      // The stored why is the short one: the refused long note that starts with it is never its note.
      covGrade(shortStored, { why: "Synthetic" }), covGrade(shortStored, { score: 140, why: note(1200, "q ") }),
      // A stored 400-character why that is the long note's start: the two cannot be told apart, so neither is kept.
      covGrade(same, { score: 140, why: note(1200, "w ") }), covGrade(same, { why: head })]));
    assert.deepEqual([res.json.accepted, res.json.already_accepted, res.json.rejected.length], [6, 0, 6], res.text);
    assert.match(res.text, /why is required/, "the empty and the blank why are refused");
    const got = byGradeOf(env);
    for (const [itemId, full] of [[empty, note(1200, "e ")], [short, note(1200, "p ")], [blank, note(1100, "b ")], [control, note(1000, "k ")]]) {
      const g = gradeOf(env, itemId);
      assert.equal(g.why, full.slice(0, 400), `item ${itemId} stores the first 400 characters`);
      const r = got.get(g.id);
      assert.ok(r, `a row for item ${itemId}`);
      assert.deepEqual([r.raw_chars, r.stored_chars, r.body, r.sha], [full.length, 400, full, sha(full)], `item ${itemId}`);
    }
    assert.equal(gradeOf(env, shortStored).why, "Synthetic");
    assert.equal(got.get(gradeOf(env, shortStored).id), undefined, "a short stored why keeps no other raw's note");
    assert.equal(gradeOf(env, same).why, head);
    assert.equal(got.get(gradeOf(env, same).id), undefined, "the same stored start: never a guess");
    assert.equal(got.size, 4);
    // The same stored start was sent twice: the recording could not tell which note was stored, so the tile flags it.
    assert.deepEqual(await whyKeptCheck({ db: env.DB, now: NOW + 20 * MIN, universe: "u1" }),
      { status: "warn", value: 5, expect: null, detail: { at_cap: 5, kept: 4, lost: 0, unsure: 1 } }, "the four notes count as kept");
  });
});

// Two astral characters whose first UTF-16 halves differ (U+1F600 is D83D DE00, U+1F916 is D83E DD16): a note cut at
// 400 inside one ends on a different lone half in JS, and SQLite stores either lone half as U+FFFD.
const SMILE = "\u{1F600}", ROBOT = "\u{1F916}";
const squash = (v) => String(v).replace(/\s+/g, " ").trim(); // lib.js normalizeGrade's clip without the cut
const storedStart = (s) => s.slice(0, 400).toWellFormed(); // what the stored why holds
const startKey = (s) => storedStart(s).split("\u0000", 1)[0]; // the stored start up to its first U+0000

test("FW-2: an item_id sent twice whose notes differ only in an astral character cut at 400 keeps neither note, in either order; one such note alone is kept whole", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 6);
    const [refusedFirst, storedFirst, alreadyFirst, single, inner, named] = c.ids;
    const head = note(399, "h ");
    const smile = `${head}${SMILE} ${note(500, "s ")}`, robot = `${head}${ROBOT} ${note(600, "r ")}`;
    assert.notEqual(smile.slice(0, 400), robot.slice(0, 400), "JS sees two different starts");
    assert.equal(storedStart(smile), storedStart(robot), "the database stores the same start for both");
    // A lone half inside a note, well before the cut.
    const lone = `${note(120, "l ")}\uD83D${note(700, "l ")}`;
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [
      covGrade(refusedFirst, { score: 140, why: smile }), covGrade(refusedFirst, { why: robot }),
      covGrade(storedFirst, { why: robot }), covGrade(storedFirst, { score: 140, why: smile }),
      covGrade(alreadyFirst, { why: smile }), covGrade(alreadyFirst, { why: robot }),
      covGrade(single, { score: 140, why: note(1000, "o ") }), covGrade(single, { why: smile }),
      covGrade(inner, { why: lone }), covGrade(inner, { score: 140, why: note(900, "o ") }),
      covGrade(named, { why: robot })]));
    assert.deepEqual([res.json.accepted, res.json.already_accepted, res.json.rejected.length], [6, 1, 4], res.text);
    const got = byGradeOf(env);
    const keptFor = (itemId) => got.get(gradeOf(env, itemId).id);
    for (const itemId of [refusedFirst, storedFirst, alreadyFirst]) {
      assert.equal(gradeOf(env, itemId).why, `${head}\uFFFD`, `item ${itemId}: the stored why ends in U+FFFD`);
      assert.equal(keptFor(itemId), undefined, `item ${itemId}: the two notes store the same why, so neither is kept`);
    }
    // One note cut inside its astral character next to a refused note with another start: the stored grade's note.
    for (const [itemId, full] of [[single, smile], [named, robot]]) {
      assert.equal(gradeOf(env, itemId).why, `${head}\uFFFD`);
      const r = keptFor(itemId);
      assert.ok(r, `a row for item ${itemId}`);
      assert.deepEqual([r.raw_chars, r.stored_chars, r.body, r.sha], [full.length, 400, full, sha(full)], `item ${itemId}`);
    }
    // A lone half inside the stored note is stored as U+FFFD: the note is kept as the database stores it.
    const r = keptFor(inner);
    assert.ok(r, "a row for the note with a lone half inside");
    assert.equal(gradeOf(env, inner).why, storedStart(lone));
    assert.deepEqual([r.raw_chars, r.stored_chars, r.body, r.sha], [lone.length, 400, lone.toWellFormed(), sha(lone.toWellFormed())]);
    assert.equal(got.size, 3);
  });
});

test("FW-2: an item_id sent twice whose notes are alike up to a U+0000 in the stored 400 and differ after it keeps neither note; a different start before it keeps the stored one", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 3);
    const [refusedFirst, storedFirst, apart] = c.ids;
    const head = `${note(100, "z ")}\u0000`;
    const a = `${head}${note(900, "a ")}`, b = `${head}${note(800, "b ")}`, d = `${note(100, "d ")}\u0000${note(900, "a ")}`;
    assert.notEqual(storedStart(a), storedStart(b), "node:sqlite stores two different starts");
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [
      covGrade(refusedFirst, { score: 140, why: a }), covGrade(refusedFirst, { why: b }),
      covGrade(storedFirst, { why: a }), covGrade(storedFirst, { score: 140, why: b }),
      covGrade(apart, { score: 140, why: a }), covGrade(apart, { why: d })]));
    assert.deepEqual([res.json.accepted, res.json.rejected.length], [3, 3], res.text);
    const got = byGradeOf(env);
    assert.equal(gradeOf(env, refusedFirst).why, storedStart(b));
    assert.equal(gradeOf(env, storedFirst).why, storedStart(a));
    for (const itemId of [refusedFirst, storedFirst]) assert.equal(got.get(gradeOf(env, itemId).id), undefined, `item ${itemId}: neither is kept`);
    const r = got.get(gradeOf(env, apart).id);
    assert.ok(r, "starts that differ before the U+0000: the stored note is kept");
    assert.deepEqual([r.raw_chars, r.sha], [d.length, sha(d)]);
    assert.equal(got.size, 1);
  });
});

// A seeded generator (mulberry32): a failing case names its seed and number, and repeats.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PIECES = ["widget", "order", "terms", "margin", "7", "%,", "\u00e9", "\u2014", "\u0000", SMILE, ROBOT, "\u{1D400}"];
const RUNS = ["  ", " \n ", "\t", "\n\n", " \u00a0 "];
const ASTRAL = [SMILE, ROBOT, "\u{1D400}", "\u{1F680}"];

test("FW-2: generated double sends (shared starts of many lengths, whitespace runs, U+0000, astral characters at 398-402): a kept note is always the stored grade's", async () => {
  const seed = 20260318;
  const r = seeded(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  // A squashed text of at least n units: pieces joined by single spaces.
  const text = (n) => { let s = ""; while (s.length < n) s += (s ? " " : "") + pick(PIECES); return s; };
  // The raw why: some single spaces become runs, and maybe a run at either end (the squash gives the text back).
  const rawOf = (s) => `${r() < 0.2 ? pick(RUNS) : ""}${s.replace(/ /g, () => (r() < 0.25 ? pick(RUNS) : " "))}${r() < 0.2 ? pick(RUNS) : ""}`;
  const withAstral = (s) => (r() < 0.6 ? (() => { const p = 398 + Math.floor(r() * 5); return `${s.slice(0, p)}${pick(ASTRAL)}${s.slice(p)}`; })() : s);
  const tally = { cases: 0, kept: 0, ambiguous: 0, short: 0, nulCut: 0 };
  for (let round = 0; round < 3; round++) {
    seq = 0;
    await fixedClock(async () => {
      const env = freshEnv();
      const c = await claimCoverage(env, 20, `syn_run_gen_${round}`);
      const cases = c.ids.map((id) => {
        // The two notes share their first L units (a cut astral character leaves a lone half inside both).
        const L = pick([0, 120, 390, 396, 397, 398, 399, 400, 401, 402, 403, 410, 600]);
        const shared = text(L).slice(0, L);
        const tail = () => text(Math.floor(r() * 700));
        const a = withAstral(`${shared}${tail()}`), b = r() < 0.1 ? a : withAstral(`${shared}${tail()}`);
        const mode = pick(["refused first", "stored first", "both valid"]);
        const rawA = rawOf(a), rawB = rawOf(b);
        const grades = mode === "refused first" ? [covGrade(id, { score: 140, why: rawA }), covGrade(id, { why: rawB })]
          : mode === "stored first" ? [covGrade(id, { why: rawA }), covGrade(id, { score: 140, why: rawB })]
            : [covGrade(id, { why: rawA }), covGrade(id, { why: rawB })];
        const [stored, other] = mode === "refused first" ? [rawB, rawA] : [rawA, rawB];
        return { id, mode, grades, stored: squash(stored), other: squash(other) };
      }).filter((k) => k.stored && k.other); // an empty why is refused: both raws must be gradeable
      const res = await send(env, "POST", "/v1/grades", fileOf(c, cases.flatMap((k) => k.grades)));
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.accepted, cases.length, res.text);
      const got = byGradeOf(env);
      cases.forEach((k, n) => {
        const label = `seed ${seed}, round ${round}, case ${n} (${k.mode}, stored ${k.stored.length}, other ${k.other.length})`;
        const g = gradeOf(env, k.id);
        assert.equal(g.why, storedStart(k.stored), `${label}: the stored why is this raw's`);
        const row = got.get(g.id);
        if (row) {
          assert.equal(row.body, k.stored.slice(0, 8000).toWellFormed(), `${label}: the kept note is the stored grade's`);
          assert.equal(row.raw_chars, k.stored.length, label);
        }
        // Starts are told apart only up to a U+0000 (ledger.js startKey): a database that cut bound text there could not.
        const ambiguous = k.stored !== k.other && startKey(k.stored) === startKey(k.other);
        const want = k.stored.length > 400 && !k.stored.startsWith("\u0000") && !ambiguous;
        assert.equal(Boolean(row), want, `${label}: kept when, and only when, the stored start names one note`);
        tally.cases += 1;
        if (row) tally.kept += 1;
        if (ambiguous && k.stored.length > 400) tally.ambiguous += 1;
        if (ambiguous && k.stored.length > 400 && storedStart(k.stored) !== storedStart(k.other)) tally.nulCut += 1;
        if (k.stored.length <= 400) tally.short += 1;
      });
    });
  }
  // Most shared starts of 120 or more hold a U+0000 (one piece in twelve), so few notes are kept: nulCut counts the pairs
  // told apart only after a U+0000, now kept by neither.
  assert.ok(tally.cases >= 55 && tally.kept >= 5 && tally.ambiguous >= 5 && tally.short >= 3 && tally.nulCut >= 5, JSON.stringify(tally));
});

test("FW-3: lib.js normalizeGrade stores a 401-character why as its first 400 characters, the length the full-note write compares with", () => {
  const item = { id: 1, ticker: "TST" };
  const g = (why) => normalizeGrade({ item_id: 1, score: 50, why, flags: ["reason:material"] }, item);
  for (const [why, want] of [[note(401), note(401).slice(0, 400)], [note(400), note(400)], [note(1200), note(1200).slice(0, 400)], [SPACED, SPACED.replace(/\s+/g, " ").trim()]]) {
    const r = g(why);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.grade.why, want);
  }
  assert.equal(L.FULL_WHY_STORED, 400);
  assert.equal(L.FULL_WHY_MAX, 8000);
});

// --- FW-4 ----------------------------------------------------------------------------------------
test("FW-4: an aux submit never writes a full note: 400 characters are stored whole and 401 are refused", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const ids = [aux(env), aux(env), aux(env)];
    const claim = await send(env, "POST", "/v1/aux/claim", { limit: 10, run_id: "syn_run_fw_aux", model: "syn-model" });
    const res = await send(env, "POST", "/v1/aux/grades", { claim_id: claim.json.claim_id, run_id: "syn_run_fw_aux", model: "syn-model",
      grades: [auxGrade(ids[0], { why: note(400, "aux ") }), auxGrade(ids[1], { score: 28, band: "reject", why: note(401, "aux "), flags: ["reason:noise"] }),
        auxGrade(ids[2], { why: note(300, "aux ") })] });
    assert.equal(res.json.accepted, 2, res.text);
    assert.match(res.json.rejected[0].error, /at most 400/);
    assert.equal(rows(env, "SELECT why FROM aux_grades WHERE item_id = ?", ids[0])[0].why, note(400, "aux "));
    assert.equal(count(env, "grade_stamps"), 2, "the aux stamps are written");
    assert.equal(count(env, "grade_full_whys"), 0);
  });
});

// --- FW-5, FW-5b ---------------------------------------------------------------------------------
// The answer and the records of one coverage submit with three long notes and one refused grade.
async function submitOnce(extra = {}, wrap = (db) => db) {
  seq = 0;
  return fixedClock(async () => {
    const env = freshEnv(extra);
    const c = await claimCoverage(env, 4);
    const file = fileOf(c, [covGrade(c.ids[0], { why: note(1200, "a ") }), covGrade(c.ids[1], { why: note(600, "b ") }),
      covGrade(c.ids[2], { why: note(900, "c ") }), covGrade(c.ids[3], { score: 140 })]);
    const res = await send({ ...env, DB: wrap(env.DB) }, "POST", "/v1/grades", file);
    const again = await send({ ...env, DB: wrap(env.DB) }, "POST", "/v1/grades", file);
    return { env, c, file, res, again, stamps: count(env, "grade_stamps"), events: count(env, "grade_events"), journal: count(env, "grade_submissions"),
      submits: rows(env, "SELECT submits, accepted, rejected FROM run_facts WHERE pipeline = 'coverage' AND run_id = ?", c.run)[0] };
  });
}
// A D1 wrapper: hooks.batch(stmts) may return a value to answer instead of the database.
function wrapDb(db, hooks) {
  return new Proxy(db, {
    get(t, k) {
      if (k === "batch") return (stmts) => hooks.batch?.(stmts) ?? t.batch(stmts);
      // prepare: true makes every grade_full_whys statement fail when it runs.
      if (k === "prepare" && hooks.prepare) {
        return (sql) => (/grade_full_whys/.test(sql) ? { bind: () => ({ all: () => Promise.reject(new Error("synthetic read failure")) }) } : t.prepare(sql));
      }
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
const isFullWhy = (stmts) => stmts.some((s) => /INSERT INTO grade_full_whys/.test(s.sql));

test("FW-5: fail-open: with the table missing or its write throwing the submit answers the same bytes and its stamps, events and run facts are written; a retry adds no row", async () => {
  const warn = mock.method(console, "warn", () => {});
  const err = mock.method(console, "error", () => {});
  try {
    const base = await submitOnce();
    assert.equal(kept(base.env).length, 3, "three notes kept");
    assert.equal(base.again.json.already_accepted, 3, "the retry stores nothing new");
    const off = await submitOnce({ FULL_WHY: "off" });
    assert.equal(count(off.env, "grade_full_whys"), 0, "FULL_WHY=off writes nothing");
    const noRecord = await submitOnce({ LEDGER_RECORD: "off" });
    assert.equal(count(noRecord.env, "grade_full_whys"), 0, "LEDGER_RECORD=off stops the write too");

    const dropped = await submitOnce({}, (db) => { try { db.exec("DROP TABLE IF EXISTS grade_full_whys"); } catch { /* dropped once */ } return db; });
    const throwing = await submitOnce({}, (db) => wrapDb(db, { batch: (stmts) => (isFullWhy(stmts) ? Promise.reject(new Error("synthetic write failure")) : undefined) }));
    for (const [name, r] of [["off", off], ["no record", noRecord], ["dropped", dropped], ["throwing", throwing]]) {
      assert.equal(r.res.text, base.res.text, `${name}: the submit answer`);
      assert.equal(r.again.text, base.again.text, `${name}: the retry's answer`);
      if (name === "no record") continue;
      assert.deepEqual([r.stamps, r.events, r.journal, r.submits], [base.stamps, base.events, base.journal, base.submits], `${name}: stamps, events, journal, run facts`);
    }
    assert.equal(kept(throwing.env).length, 0, "the throwing write kept nothing");
    assert.equal(err.mock.callCount(), 0, "nothing is logged as an error");
    assert.ok(warn.mock.calls.some((c) => c.arguments[0] === "ledger: coverage full why unavailable"), "one warn line for the failed write");
    assert.ok(warn.mock.calls.every((c) => /^ledger: /.test(String(c.arguments[0]))), "only the ledger's own warn lines");

    // The write itself is idempotent: the same statement again adds no row.
    const g = gradeOf(base.env, base.c.ids[0]);
    const f = { runId: base.c.run, at: new Date(NOW).toISOString() };
    const stmt = await L.fullWhyStmt(base.env.DB, f, base.c.ids[0], "TST", { why: note(1200, "a ") });
    await base.env.DB.batch([stmt]);
    assert.equal(kept(base.env).length, 3);
    assert.equal(byGradeOf(base.env).get(g.id).raw_chars, 1200);
    assert.equal(await L.fullWhyStmt(base.env.DB, f, base.c.ids[0], "TST", { why: note(400) }), null, "400 characters: no statement");
    assert.equal(await L.fullWhyStmt(base.env.DB, f, base.c.ids[0], "TST", {}), null, "no why: no statement");
  } finally {
    warn.mock.restore();
    err.mock.restore();
  }
});

test("FW-5: a note the table's CHECK would refuse (it starts with U+0000, which SQLite counts as empty) is skipped; the other notes of that submit are kept", async () => {
  seq = 0;
  const warn = mock.method(console, "warn", () => {});
  try {
    await fixedClock(async () => {
      const env = freshEnv();
      const c = await claimCoverage(env, 4);
      const bad = `\u0000${note(900, "n ")}`, inner = `${note(500, "m ")}\u0000${note(300, "m ")}`;
      const res = await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: note(1200, "a ") }), covGrade(c.ids[1], { why: bad }),
        covGrade(c.ids[2], { why: note(800, "c ") }), covGrade(c.ids[3], { why: inner })]));
      assert.equal(res.json.accepted, 4, res.text);
      assert.equal(count(env, "grade_stamps"), 4, "the stamps are written");
      // A U+0000 inside a note leaves its body non-empty to SQLite: that note is kept.
      assert.deepEqual(kept(env).map((r) => [r.item_id, r.raw_chars]), [[c.ids[0], 1200], [c.ids[2], 800], [c.ids[3], 801]]);
      assert.equal(await L.fullWhyStmt(env.DB, { runId: c.run, at: new Date(NOW).toISOString() }, c.ids[1], "TST", { why: bad }), null);
    });
  } finally {
    warn.mock.restore();
  }
});

test("FW-5b: with the full-note write held past the recording's timer, the stamps, the run facts and the rule manifest are already written", async () => {
  seq = 0;
  const env = freshEnv();
  const c = await fixedClock(() => claimCoverage(env, 2));
  // The claim's own recording registered the rule manifest: empty it, so only the submit's recording can write it.
  env.DB.exec("DROP TRIGGER IF EXISTS rule_manifests_no_delete"); // the evidence seal (0052) refuses the delete
  env.DB.exec("DELETE FROM rule_manifests");
  assert.equal(count(env, "rule_manifests"), 0);
  const state = { held: 0, at: null };
  const db = wrapDb(env.DB, { batch: (stmts) => {
    if (!isFullWhy(stmts)) return undefined;
    state.held += 1;
    state.at = { stamps: count(env, "grade_stamps"), submits: rows(env, "SELECT submits FROM run_facts WHERE pipeline = 'coverage' AND run_id = ?", c.run)[0]?.submits ?? 0,
      manifest: count(env, "rule_manifests") };
    return new Promise(() => {}); // never answers
  } });
  await fixedClock(async () => {
    const pending = [];
    const r = await worker.fetch(requestOf("POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: note(1500, "a ") }), covGrade(c.ids[1], { why: note(450, "b ") })]), "grader"),
      { ...env, DB: db }, { waitUntil: (p) => { pending.push(p); } });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).accepted, 2);
    for (let k = 0; k < 200 && !state.held; k++) await new Promise((ok) => setImmediate(ok));
    assert.equal(state.held, 1, "the full-note write was reached");
    assert.deepEqual(state.at, { stamps: 2, submits: 1, manifest: state.at.manifest });
    assert.ok(state.at.manifest > 0, "the submit's recording writes the rule manifest before the full note");
    mock.timers.tick(15_000);
    await Promise.all(pending);
  }, ["Date", "setTimeout"]);
  assert.equal(count(env, "grade_full_whys"), 0, "the held write kept nothing");
  assert.equal(count(env, "grade_stamps"), 2);
});

// --- FW-2b ---------------------------------------------------------------------------------------
// Two admin submits with no run id for one item (each stores a new grade): the full-note write runs after the
// response, so by then the item's latest grade can be the other submit's. order says when the first submit's
// full-note write lands: "in time" (before the second submit is sent), "late" (after the second submit's grade is
// stored, before the second's own write) or "last" (after the second's own write). held: the first submit's
// recording reached a full-note write (a file whose raw cannot be named under no run id has none).
async function twoAdminSubmits(env, first, second, order) {
  const at = { held: false };
  let release, done;
  const gate = new Promise((ok) => { release = ok; });
  const firstDone = new Promise((ok) => { done = ok; });
  const db1 = order === "in time" ? env.DB : wrapDb(env.DB, { batch: (stmts) => (isFullWhy(stmts)
    ? (async () => { at.held = true; await gate; try { return await env.DB.batch(stmts); } finally { done(); } })() : undefined) });
  const db2 = order === "late" ? wrapDb(env.DB, { batch: (stmts) => (isFullWhy(stmts)
    ? (async () => { release(); await firstDone; return env.DB.batch(stmts); })() : undefined) })
    : order === "last" ? wrapDb(env.DB, { batch: (stmts) => (isFullWhy(stmts)
      ? (async () => { const r = await env.DB.batch(stmts); release(); await firstDone; return r; })() : undefined) }) : env.DB;
  const p1 = [];
  const r1 = await worker.fetch(requestOf("POST", "/v1/grades", { model: "syn-model", grades: first }, "admin"), { ...env, DB: db1 },
    { waitUntil: (p) => { p1.push(p); } });
  assert.equal(r1.status, 200);
  const a1 = await r1.json();
  const recorded = Promise.all(p1).then(() => done()); // with no full-note write, the first recording ends unheld
  if (order === "in time") await recorded;
  else for (let k = 0; k < 200 && !at.held; k++) await new Promise((ok) => setImmediate(ok));
  const a2 = await send({ ...env, DB: db2 }, "POST", "/v1/grades", { model: "syn-model", grades: second }, "admin");
  await recorded;
  return { a1, a2: a2.json, held: at.held };
}
const ORDERS = ["in time", "late", "last"];
const keptBodies = (env) => kept(env).map((r) => ({ grade_id: r.grade_id, raw_chars: r.raw_chars, sha: r.sha }));
const keptAs = (gradeId, full) => ({ grade_id: gradeId, raw_chars: full.length, sha: sha(full) });

test("FW-2b: two admin submits with no run id for one item: a late full-note write never lands on the other submit's grade, in any order", async () => {
  for (const order of ORDERS) {
    seq = 0;
    await fixedClock(async () => {
      const env = freshEnv();
      const id = cov(env);
      const A = note(1200, "ra "), B = note(900, "rb ");
      const { a1, a2, held } = await twoAdminSubmits(env, [covGrade(id, { why: A })], [covGrade(id, { score: 79, why: B })], order);
      assert.deepEqual([a1.accepted, a2.accepted, held], [1, 1, order !== "in time"], order);
      const [g1, g2] = rows(env, "SELECT id, why FROM grades WHERE item_id = ? ORDER BY id", id);
      assert.deepEqual([g1.why, g2.why], [A.slice(0, 400), B.slice(0, 400)], order);
      // In time, each grade keeps its own note. Late or last, the first submit's note matches no stored why of the
      // latest grade, so it is not kept; the second submit's note is kept on its own grade.
      const want = order === "in time" ? [keptAs(g1.id, A), keptAs(g2.id, B)] : [keptAs(g2.id, B)];
      assert.deepEqual(keptBodies(env).sort((x, y) => x.grade_id - y.grade_id), want, order);
      assert.deepEqual(rows(env, "SELECT grade_id, raw_why_chars FROM grade_stamps WHERE pipeline = 'coverage' ORDER BY grade_id").map((r) => r.raw_why_chars),
        [1200, 900], `${order}: the stamps are unchanged`);
    });
  }
});

test("FW-2b: two admin submits with no run id whose notes share their stored 400 characters keep no row that could be the other's", async () => {
  const { whyKeptCheck } = await imp("why-kept.js");
  for (const order of ORDERS) {
    seq = 0;
    await fixedClock(async () => {
      const env = freshEnv();
      const id = cov(env);
      const head = note(400, "h ");
      const A = `${head} ${note(800, "sa ")}`, B = `${head} ${note(500, "sb ")}`;
      assert.equal(storedStart(A), storedStart(B), "the two notes store the same why");
      const { held } = await twoAdminSubmits(env, [covGrade(id, { why: A })], [covGrade(id, { score: 79, why: B })], order);
      assert.equal(held, order !== "in time", order);
      const [g1, g2] = rows(env, "SELECT id, why FROM grades WHERE item_id = ? ORDER BY id", id);
      assert.deepEqual([g1.why, g2.why], [head, head], order);
      // In time, the first note is kept on the first grade; the second grade's why is the earlier grade's, so the
      // second note is not kept (it could be the first's). Late or last, neither is kept.
      assert.deepEqual(keptBodies(env), order === "in time" ? [keptAs(g1.id, A)] : [], order);
      // Flag only: a note over 400 with no row counts lost on the tile once its stamp is 15 minutes old.
      const t = await whyKeptCheck({ db: env.DB, now: NOW + 20 * MIN, universe: "u1" });
      assert.equal(t.status, "warn", order);
      assert.equal(t.detail.lost, order === "in time" ? 1 : 2, order);
    });
  }
});

test("FW-2b: an admin file with no run id that sends an item_id twice keeps no note, even when a later submit's grade stores the other raw's start", async () => {
  for (const order of ORDERS) {
    seq = 0;
    await fixedClock(async () => {
      const env = freshEnv();
      const id = cov(env);
      const R = note(1100, "rr "), P = note(1000, "pp "), N = `${R.slice(0, 400)} ${note(700, "nn ")}`;
      // The first file: R refused (score 140), P stored, under one item_id: the answer cannot name the stored raw.
      // The second submit's note N starts as R does.
      const { a1, a2, held } = await twoAdminSubmits(env, [covGrade(id, { score: 140, why: R }), covGrade(id, { why: P })], [covGrade(id, { score: 79, why: N })], order);
      assert.deepEqual([a1.accepted, a1.rejected.length, a2.accepted], [1, 1, 1], order);
      assert.equal(held, false, `${order}: the first file writes no full note`);
      const [g1, g2] = rows(env, "SELECT id, why FROM grades WHERE item_id = ? ORDER BY id", id);
      assert.deepEqual([g1.why, g2.why], [P.slice(0, 400), R.slice(0, 400)], order);
      assert.deepEqual(keptBodies(env), [keptAs(g2.id, N)], `${order}: R is never kept on the second grade; P is not kept either`);
    });
  }
});

test("FW-2b: the full-note write reads the item's latest grade and its earlier ones by index, never a scan", () => {
  const d = zenithDb();
  for (const run of [null, "syn_run_plan"]) {
    const plan = d.db.prepare(`EXPLAIN QUERY PLAN ${L.S10_FULL_WHY}`).all(1, "TST", run, 900, "x", "a".repeat(64), new Date(NOW).toISOString(), "x")
      .map((r) => r.detail);
    assert.ok(!plan.some((l) => /^SCAN /.test(l)), plan.join(" | "));
    assert.ok(plan.some((l) => /^SEARCH o USING (COVERING )?INDEX \w+ \(.*item_id=\?.*rowid<\?\)/.test(l)), plan.join(" | "));
  }
});

// --- FW-9 ----------------------------------------------------------------------------------------
const FILES = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
const FILE = FILES.find((f) => /_full_why\.sql$/.test(f));
const DDL = readFileSync(new URL(FILE, MIGRATIONS), "utf8");
// The files up to and including the grade-view indexes, the last file the live database had before this one.
const UPTO = FILES.slice(0, FILES.findIndex((f) => /_ledger_view_indexes\.sql$/.test(f)) + 1);
const schema = (d) => d.db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => ({ ...r }));
const dbOf = (files) => { const d = new FakeD1(); for (const f of files) d.exec(readFileSync(new URL(f, MIGRATIONS), "utf8")); return d; };

test("FW-9: the full-note migration is additive, applies twice and alone on the files before it, and its CHECKs refuse an 8,001-character body", () => {
  assert.equal(FILES.filter((f) => /_full_why\.sql$/.test(f)).length, 1, "one file");
  assert.ok(UPTO.length >= 26 && !UPTO.includes(FILE), "the earlier files");
  assert.doesNotMatch(DDL, /\b(ALTER|DROP|UPDATE|DELETE|REPLACE|RENAME|TRIGGER|VIEW)\b/i, "no change to an existing object, no data");
  const was = schema(dbOf(UPTO));
  const d = dbOf([...UPTO, FILE]);
  d.exec(DDL);
  const now = schema(d);
  const key = (o) => `${o.type}:${o.name}`;
  assert.deepEqual(now.filter((o) => !was.some((b) => key(b) === key(o))).map(key).sort(), ["index:grade_full_whys_item", "table:grade_full_whys"]);
  assert.deepEqual(now.filter((o) => o.tbl_name !== "grade_full_whys"), was, "every other object is the same");
  assert.deepEqual(d.db.prepare("SELECT name FROM pragma_index_info('grade_full_whys_item') ORDER BY seqno").all().map((r) => r.name), ["pipeline", "item_id"]);
  const col = (n) => d.db.prepare("SELECT \"notnull\", dflt_value FROM pragma_table_info('grade_full_whys') WHERE name = ?").get(n);
  assert.deepEqual({ ...col("universe_id") }, { notnull: 1, dflt_value: null }, "universe_id is required, with no default");
  // The whole tree (every migration) holds the same table.
  assert.deepEqual(schema(zenithDb()).filter((o) => o.tbl_name === "grade_full_whys"), now.filter((o) => o.tbl_name === "grade_full_whys"));

  const ins = (over = {}) => {
    const r = { universe_id: "u1", pipeline: "coverage", grade_id: 1, raw_chars: 900, stored_chars: 400, body: "x".repeat(900), sha: "a".repeat(64), ...over };
    return d.db.prepare(`INSERT INTO grade_full_whys (universe_id, pipeline, grade_id, item_id, run_id, raw_chars, stored_chars, body, sha, at)
      VALUES (?, ?, ?, 1, 'syn_run', ?, ?, ?, ?, '2026-03-18T16:00:00.000Z')`).run(r.universe_id, r.pipeline, r.grade_id, r.raw_chars, r.stored_chars, r.body, r.sha);
  };
  ins({ body: "x".repeat(8000), grade_id: 1 });
  assert.throws(() => ins({ grade_id: 2, body: "x".repeat(8001) }), /CHECK/);
  assert.throws(() => ins({ grade_id: 3, body: "" }), /CHECK/);
  assert.throws(() => ins({ grade_id: 4, pipeline: "other" }), /CHECK/);
  assert.throws(() => ins({ grade_id: 5, raw_chars: 0 }), /CHECK/);
  assert.throws(() => ins({ grade_id: 6, sha: "short" }), /CHECK/);
  assert.throws(() => ins({ grade_id: 7, universe_id: null }), /NOT NULL/);
  assert.throws(() => ins({ grade_id: 1 }), /UNIQUE/);
});

// --- FW-6 ----------------------------------------------------------------------------------------
// Coverage grades with notes of 1,200 (and a 700 cross-ticker grade), 300, 9,000 and one with markup; an aux item
// that is the same news row as the first coverage item; and one aux item with no twin.
const MARKUP = `${note(450, "m ")} <b>bold</b> & "quoted"`;
async function recordFixture(extra = {}) {
  const env = freshEnv(extra);
  const c = await claimCoverage(env, 4);
  const res = await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: note(1200, "a ") }), covGrade(`${c.ids[0]}#TSTX`, { score: 71, why: note(700, "x ") }),
    covGrade(c.ids[1], { why: note(300, "b ") }), covGrade(c.ids[2], { score: 64, why: note(9000, "c ") }), covGrade(c.ids[3], { score: 59, why: MARKUP })]));
  assert.equal(res.json.accepted, 5, res.text);
  const nm = rows(env, "SELECT nm_rowid FROM items WHERE id = ?", c.ids[0])[0].nm_rowid;
  const twin = Number(env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category,
      nm_first_seen, ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_aux_wire', 'synthwing', 'Synthwing', 'private',
      'https://example.com/syn/aux/twin', 'Synthetic twin', ?, NULL, ?, ?, 'pending', 0, 0, NULL, NULL)`).run(nm, ago(5 * HOUR), ago(2 * HOUR), ago(2 * HOUR)).lastInsertRowid);
  const lone = aux(env);
  return { env, c, twin, lone };
}
const item = (env, kind, id) => send(env, "GET", `/v1/item?kind=${kind}&id=${id}`, undefined, "app");
const gradeIn = (rec, ticker) => rec.grades.find((g) => g.ticker === ticker);
// The record without the two full-note keys.
const strip = (rec) => {
  const plain = (gs) => gs.map((g) => Object.fromEntries(Object.entries(g).filter(([k]) => k !== "why_full")));
  const out = Object.fromEntries(Object.entries(rec).filter(([k]) => k !== "fullwhys"));
  return { ...out, grades: plain(rec.grades), twin: rec.twin && { ...rec.twin, grades: plain(rec.twin.grades) } };
};

test("FW-6: the item record carries each grade's full note (why_full) and fullwhys; a failed read gives unavailable and nothing else changes", async () => {
  seq = 0;
  await fixedClock(async () => {
    const { env, c, twin, lone } = await recordFixture();
    const a = (await item(env, "coverage", c.ids[0])).json;
    assert.equal(a.fullwhys, "ok");
    const keys = Object.keys(a);
    assert.deepEqual(keys.slice(keys.indexOf("labels"), keys.indexOf("labels") + 3), ["labels", "fullwhys", "history"]);
    assert.deepEqual(gradeIn(a, "TST").why_full, { chars: 1200, stored_chars: 400, text: note(1200, "a ") });
    assert.deepEqual(gradeIn(a, "TSTX").why_full, { chars: 700, stored_chars: 400, text: note(700, "x ") });
    assert.equal(gradeIn(a, "TST").why, note(1200, "a ").slice(0, 400), "the stored why is unchanged");
    assert.equal(gradeIn((await item(env, "coverage", c.ids[1])).json, "TST").why_full, null, "300 characters: nothing kept");
    assert.deepEqual(gradeIn((await item(env, "coverage", c.ids[2])).json, "TST").why_full, { chars: 9000, stored_chars: 400, text: note(9000, "c ").slice(0, 8000) });
    // The aux twin of a coverage row lists that row's grades with their full notes; an aux item alone reads nothing.
    const t = (await item(env, "aux", twin)).json;
    assert.equal(t.fullwhys, "ok");
    assert.deepEqual(t.twin.grades.map((g) => g.why_full?.chars ?? null).sort(), [1200, 700]);
    const spy = spyDb(env.DB);
    const l = (await item({ ...env, DB: spy }, "aux", lone)).json;
    assert.deepEqual([l.fullwhys, spy.seen.some((x) => /grade_full_whys/.test(x))], ["ok", false]);
    // FULL_WHY off: neither key, no read.
    const offSpy = spyDb(env.DB);
    const off = (await item({ ...env, DB: offSpy, FULL_WHY: "off" }, "coverage", c.ids[0])).json;
    assert.equal("fullwhys" in off, false);
    assert.ok(off.grades.every((g) => !("why_full" in g)));
    assert.equal(offSpy.seen.some((x) => /grade_full_whys/.test(x)), false);
    assert.deepEqual(strip(a), off, "on is off plus the two keys");
    // A failed read (the statement throws, or the table is gone): fullwhys unavailable, every why_full null, the rest equal.
    for (const fail of [(db) => wrapDb(db, { prepare: true }), (db) => { db.exec("DROP TABLE IF EXISTS grade_full_whys"); return db; }]) {
      const e = { ...env, DB: fail(env.DB) };
      const r = (await item(e, "coverage", c.ids[0])).json;
      assert.equal(r.fullwhys, "unavailable");
      assert.ok(r.grades.every((g) => g.why_full === null));
      assert.deepEqual(strip(r), off);
      const p = await page(e, `/p/item?kind=coverage&id=${c.ids[0]}`);
      assert.equal(p.status, 200);
      assert.doesNotMatch(p.text, /Full grader note/);
    }
  });
});

test("FW-6: the item page shows the full note right under the stored why, escaped, with its length; nothing for a grade with none or with FULL_WHY off", async () => {
  seq = 0;
  await fixedClock(async () => {
    const { env, c } = await recordFixture();
    const p1 = await page(env, `/p/item?kind=coverage&id=${c.ids[0]}`);
    assert.equal(p1.status, 200);
    assert.ok(p1.text.includes(`<details><summary>Full grader note (1,200 characters; cards show the first 400)</summary><p>${note(1200, "a ")}</p></details>`));
    assert.ok(p1.text.includes(`<details><summary>Full grader note (700 characters; cards show the first 400)</summary><p>${note(700, "x ")}</p></details>`));
    assert.ok(p1.text.includes(`<p class="why">${note(1200, "a ").slice(0, 400)}</p><details><summary>Full grader note (1,200`), "right under the stored why");
    const p3 = await page(env, `/p/item?kind=coverage&id=${c.ids[2]}`);
    assert.ok(p3.text.includes(`<p>${note(9000, "c ").slice(0, 8000)}</p><p class="meta">The first 8,000 characters are kept.</p></details>`));
    assert.match(p3.text, /Full grader note \(9,000 characters; cards show the first 400\)/);
    const p4 = await page(env, `/p/item?kind=coverage&id=${c.ids[3]}`);
    assert.ok(p4.text.includes(" &lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;</p></details>"), "the note is escaped");
    assert.ok(!p4.text.includes("<b>bold</b>"));
    assert.doesNotMatch((await page(env, `/p/item?kind=coverage&id=${c.ids[1]}`)).text, /Full grader note/, "300 characters: no block");
    const off = await page({ ...env, FULL_WHY: "off" }, `/p/item?kind=coverage&id=${c.ids[0]}`);
    assert.doesNotMatch(off.text, /Full grader note/);
    assert.equal(off.text, p1.text.replace(/<details><summary>Full grader note[^]*?<\/details>/g, ""), "the page with FULL_WHY off is the page without the blocks");
  });
});

test("FW-6: the full-note read searches grade_full_whys by its unique (pipeline, grade_id) key, never a scan", () => {
  const d = zenithDb();
  const plan = d.db.prepare(`EXPLAIN QUERY PLAN ${IR.WHY_FULL_SQL}`).all("coverage", JSON.stringify([1, 2, 3])).map((r) => r.detail);
  assert.ok(plan.some((l) => /SEARCH grade_full_whys USING INDEX sqlite_autoindex_grade_full_whys_1 \(pipeline=\? AND grade_id=\?\)/.test(l)), plan.join(" | "));
  assert.ok(!plan.some((l) => /SCAN grade_full_whys/.test(l)), plan.join(" | "));
  assert.match(IR.WHY_FULL_SQL, /LIMIT 201$/);
});

// --- FW-7 ----------------------------------------------------------------------------------------
const WK = await imp("why-kept.js");
const LC = await imp("ledger-checks.js");
const tile = (env, at) => WK.whyKeptCheck({ db: env.DB, now: at, universe: "u1" });

test("FW-7: the why_kept tile counts grades at the 400 cap, kept notes and lost ones; ok when none is lost, warn when one is", async () => {
  seq = 0;
  await fixedClock(async () => {
    const clean = freshEnv();
    assert.deepEqual(await tile(clean, NOW), { status: "ok", value: 0, expect: null, detail: { at_cap: 0, kept: 0, lost: 0, unsure: 0 } }, "nothing to judge is ok");

    // Kept: 1,200, 9,000 and the 700 cross-ticker note; 300 and the spaced note are under the cap; 400 is at the cap, nothing cut.
    const env = freshEnv();
    const c = await claimCoverage(env, 5);
    await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: note(1200, "a ") }), covGrade(`${c.ids[0]}#TSTX`, { score: 71, why: note(700, "x ") }),
      covGrade(c.ids[1], { why: note(300, "b ") }), covGrade(c.ids[2], { score: 64, why: note(9000, "c ") }), covGrade(c.ids[3], { why: SPACED }),
      covGrade(c.ids[4], { why: note(400, "e ") })]));
    assert.deepEqual(await tile(env, NOW + 20 * MIN), { status: "ok", value: 4, expect: null, detail: { at_cap: 4, kept: 3, lost: 0, unsure: 0 } });

    // Lost: a note over 400 stored with FULL_WHY off. Within 15 minutes of its stamp it is not counted yet.
    const id = cov(env);
    const admin = await send({ ...env, FULL_WHY: "off" }, "POST", "/v1/grades", { grades: [covGrade(id, { why: note(650, "f ") })] }, "admin");
    assert.equal(admin.json.accepted, 1);
    assert.deepEqual((await tile(env, NOW + 5 * MIN)).detail, { at_cap: 5, kept: 3, lost: 0, unsure: 0 }, "a young stamp waits");
    assert.deepEqual(await tile(env, NOW + 20 * MIN), { status: "warn", value: 5, expect: null, detail: { at_cap: 5, kept: 3, lost: 1, unsure: 0 } });
    // A grade at the cap with no submit stamp (graded before records began) is never counted lost.
    env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at)
      VALUES (?, 'TST', 'syn_run_old', 'r-syn', 'syn-model', 60, 'borderline', ?, '["reason:material"]', 0.7, 1, ?)`).run(cov(env), note(400, "g "), ago(HOUR));
    assert.deepEqual((await tile(env, NOW + 20 * MIN)).detail, { at_cap: 6, kept: 3, lost: 1, unsure: 0 });
  });
});

test("FW-7: the tile runs in the daily checks with its label; a missing table writes its error row and no other check changes", async () => {
  seq = 0;
  await fixedClock(async () => {
    assert.ok(LC.CHECKS.includes("why_kept"));
    // Right after the daily checks before it (the last is text_cuts, index 16).
    assert.equal(LC.CHECKS[17], "why_kept");
    assert.equal(LC.CHECKS.indexOf("why_kept"), LC.CHECKS.indexOf("text_cuts") + 1);
    const env = freshEnv();
    const c = await claimCoverage(env, 1);
    await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: note(1200, "a ") })]));
    const day = new Date(NOW).toISOString().slice(0, 10);
    const r = await LC.runChecks(env, { now: NOW + 3 * HOUR, day, dry: true, deps: {} });
    const row = r.rows.find((x) => x.check_id === "why_kept");
    assert.deepEqual([row.status, row.value, row.detail], ["ok", 1, { at_cap: 1, kept: 1, lost: 0, unsure: 0 }]);
    const others = (rs) => rs.rows.filter((x) => x.check_id !== "why_kept" && x.check_id !== "ran").map((x) => [x.check_id, x.status, x.value]);
    env.DB.exec("DROP TABLE grade_full_whys");
    const gone = await LC.runChecks(env, { now: NOW + 3 * HOUR, day, dry: true, deps: {} });
    const g = gone.rows.find((x) => x.check_id === "why_kept");
    assert.equal(g.status, "error");
    assert.match(g.detail.error, /grade_full_whys/);
    assert.deepEqual(others(gone), others(r), "every other check reads the same");

    // The tile on GET /v1/ledger, with its label.
    const fresh = freshEnv();
    await LC.runChecks(fresh, { now: NOW, day, dry: false, deps: {} });
    const l = await send(fresh, "GET", "/v1/ledger", undefined, "app");
    const t = l.json.tiles.find((x) => x.id === "why_kept");
    assert.deepEqual(t, { id: "why_kept", label: "Grader notes kept in full", status: "ok", value: 0, expect: null });
  });
});

test("FW-7: the tile reads grades once, finds the stamp and the kept note by their unique keys, and counts the kept table", () => {
  const d = zenithDb();
  const plan = d.db.prepare(`EXPLAIN QUERY PLAN ${WK.WHY_KEPT_SQL}`).all("u1", new Date(NOW).toISOString()).map((r) => r.detail);
  // Table scans only (a one-row subquery read back is not one).
  assert.deepEqual(plan.filter((l) => /^SCAN (?!\()/.test(l)), ["SCAN g", "SCAN grade_full_whys"], plan.join(" | "));
  assert.ok(plan.some((l) => /SEARCH s USING (COVERING )?INDEX sqlite_autoindex_grade_stamps_1 \(pipeline=\? AND grade_id=\?\)/.test(l)), plan.join(" | "));
  assert.ok(plan.some((l) => /SEARCH f USING (COVERING )?INDEX sqlite_autoindex_grade_full_whys_1 \(pipeline=\? AND grade_id=\?\)/.test(l)), plan.join(" | "));
  // The kept grade ids by the unique index, once; the first kept row by its id; the first why_kept tile by the primary key.
  assert.ok(plan.some((l) => /SEARCH grade_full_whys USING COVERING INDEX sqlite_autoindex_grade_full_whys_1 \(pipeline=\?\)/.test(l)), plan.join(" | "));
  assert.ok(plan.some((l) => /SEARCH grade_full_whys USING INTEGER PRIMARY KEY \(rowid=\?\)/.test(l)), plan.join(" | "));
  assert.ok(plan.some((l) => /SEARCH ledger_checks USING PRIMARY KEY \(universe_id=\?\)/.test(l)), plan.join(" | "));
  assert.ok(!plan.some((l) => /TEMP B-TREE/.test(l)), plan.join(" | "));
});

// Two raws of one item_id whose notes share their first 400 characters, one refused: the stored note cannot be named.
const twinFile = (c, itemId, tag) => fileOf(c, [covGrade(itemId, { score: 140, why: note(1000, tag) }), covGrade(itemId, { why: note(1300, tag) })]);
const stampOf = (env, gradeId) => rows(env, "SELECT via, raw_why_chars FROM grade_stamps WHERE pipeline = 'coverage' AND grade_id = ?", gradeId)[0];
// An at-cap coverage grade written straight to the table (no submit, so no stamp), graded at `at`.
const rawGrade = (env, at) => Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence,
    read_source, graded_at) VALUES (?, 'TST', 'syn_run_old', 'r-syn', 'syn-model', 60, 'borderline', ?, '["reason:material"]', 0.7, 1, ?)`)
  .run(cov(env), note(1000, "o ").slice(0, 400), at).lastInsertRowid);

test("FW-7: a grade at the cap whose submit stamp could not name its raw counts unsure and warns, from the first sign of the kept table on; backfilled and check-written stamps never count", async () => {
  seq = 0;
  await fixedClock(async () => {
    const day = new Date(NOW).toISOString().slice(0, 10);
    const env = freshEnv();
    // Before any kept row and any why_kept tile: not counted (the stamp may predate the table).
    const c1 = await claimCoverage(env, 1, "syn_run_u1");
    await send(env, "POST", "/v1/grades", twinFile(c1, c1.ids[0], "t "));
    const early = gradeOf(env, c1.ids[0]);
    assert.deepEqual(stampOf(env, early.id), { via: "grader", raw_why_chars: null }, "the stamp could not name the raw");
    assert.equal(byGradeOf(env).size, 0, "neither note is kept");
    assert.deepEqual(await tile(env, NOW + 20 * MIN), { status: "ok", value: 1, expect: null, detail: { at_cap: 1, kept: 0, lost: 0, unsure: 0 } });

    // The daily checks write a why_kept tile: the table exists from then on.
    mock.timers.tick(HOUR);
    await LC.runChecks(env, { now: Date.now(), day, dry: false, deps: {} });
    assert.equal(rows(env, "SELECT status FROM ledger_checks WHERE check_id = 'why_kept'")[0].status, "ok");
    mock.timers.tick(HOUR);
    const c2 = await claimCoverage(env, 1, "syn_run_u2");
    await send(env, "POST", "/v1/grades", twinFile(c2, c2.ids[0], "u "));
    assert.equal(stampOf(env, gradeOf(env, c2.ids[0]).id).raw_why_chars, null);
    const t2 = Date.now();
    assert.deepEqual((await tile(env, t2 + 5 * MIN)).detail, { at_cap: 2, kept: 0, lost: 0, unsure: 0 }, "a young stamp waits");
    assert.deepEqual(await tile(env, t2 + 20 * MIN), { status: "warn", value: 2, expect: null, detail: { at_cap: 2, kept: 0, lost: 0, unsure: 1 } });

    // A backfilled stamp and a check-written one: raw_why_chars NULL, at the cap, no kept row, after the table; never unsure.
    const backfilled = rawGrade(env, new Date(t2 - HOUR).toISOString());
    const B = await imp("ledger-backfill.js");
    const bf = await B.backfillInputs(env, { pipeline: "coverage", max_grade_id: backfilled, dry_run: false });
    assert.equal(bf.error, undefined, JSON.stringify(bf));
    const late = rawGrade(env, new Date(t2 - HOUR).toISOString());
    mock.timers.tick(HOUR);
    // The next day's checks (a re-run of the same day would rewrite its why_kept tile's time).
    await LC.runChecks(env, { now: Date.now(), day: new Date(NOW + 24 * HOUR).toISOString().slice(0, 10), dry: false, deps: {} });
    assert.deepEqual([stampOf(env, backfilled), stampOf(env, late)], [{ via: "backfill", raw_why_chars: null }, { via: "reconcile", raw_why_chars: null }]);
    assert.deepEqual(await tile(env, Date.now() + 20 * MIN), { status: "warn", value: 4, expect: null, detail: { at_cap: 4, kept: 0, lost: 0, unsure: 1 } });

    // A kept note is never unsure.
    const c3 = await claimCoverage(env, 1, "syn_run_u3");
    await send(env, "POST", "/v1/grades", fileOf(c3, [covGrade(c3.ids[0], { why: note(1200, "k ") })]));
    assert.deepEqual((await tile(env, Date.now() + 20 * MIN)).detail, { at_cap: 5, kept: 1, lost: 0, unsure: 1 });
  });
});

test("FW-7: the first kept row also marks the table's start: an unsure grade stamped before it is not counted, one after it is", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 3, "syn_run_u4");
    await send(env, "POST", "/v1/grades", twinFile(c, c.ids[0], "t "));
    mock.timers.tick(HOUR);
    await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(c.ids[1], { why: note(900, "k ") })]));
    mock.timers.tick(HOUR);
    await send(env, "POST", "/v1/grades", twinFile(c, c.ids[2], "u "));
    assert.deepEqual(await tile(env, Date.now() + 20 * MIN), { status: "warn", value: 3, expect: null, detail: { at_cap: 3, kept: 1, lost: 0, unsure: 1 } });
  });
});

test("FW-7: a kept note whose stored 400 hold astral characters or a U+0000 counts at the cap, so kept never exceeds at_cap", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 2);
    const astral = `${ROBOT.repeat(10)} ${note(1000, "a ")}`, nul = `${note(100, "n ")}\u0000${note(900, "n ")}`;
    await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(c.ids[0], { why: astral }), covGrade(c.ids[1], { why: nul })]));
    assert.equal(byGradeOf(env).size, 2, "both notes are kept");
    assert.deepEqual(rows(env, "SELECT length(why) AS n FROM grades ORDER BY id").map((r) => r.n), [390, 100], "SQLite's length() of the stored 400");
    assert.deepEqual(await tile(env, NOW + 20 * MIN), { status: "ok", value: 2, expect: null, detail: { at_cap: 2, kept: 2, lost: 0, unsure: 0 } });
  });
});

test("FW-7: unsure also counts a double send whose shared stored start holds an astral character or a U+0000 (SQLite's length() under 400); at_cap and lost keep the 400-character test", async () => {
  seq = 0;
  await fixedClock(async () => {
    const env = freshEnv();
    const c = await claimCoverage(env, 4);
    const [control, astral, nul, short] = c.ids;
    const em = `${SMILE}${note(1000, "x ")}`, z = `${note(100, "z ")}\u0000${note(900, "z ")}`;
    const res = await send(env, "POST", "/v1/grades", fileOf(c, [covGrade(control, { why: note(1000, "k ") }),
      covGrade(astral, { score: 140, why: `${em} ${note(500, "y3 ")}` }), covGrade(astral, { why: `${em.slice(0, 900)} ${note(600, "y4 ")}` }),
      covGrade(nul, { score: 140, why: `${z} ${note(500, "y5 ")}` }), covGrade(nul, { why: `${z} ${note(600, "y6 ")}` }),
      covGrade(short, { why: note(300, "s ") }), covGrade(short, { score: 140, why: note(300, "s2 ") })]));
    assert.deepEqual([res.json.accepted, res.json.rejected.length], [4, 3], res.text);
    assert.deepEqual([...byGradeOf(env).keys()], [gradeOf(env, control).id], "only the control note is kept");
    const shape = (itemId) => rows(env, "SELECT length(why) AS n, length(CAST(why AS BLOB)) AS bytes FROM grades WHERE id = ?", gradeOf(env, itemId).id)[0];
    assert.deepEqual([shape(astral), shape(nul), shape(short)], [{ n: 399, bytes: 402 }, { n: 100, bytes: 400 }, { n: 300, bytes: 300 }]);
    for (const itemId of [astral, nul, short]) assert.equal(stampOf(env, gradeOf(env, itemId).id).raw_why_chars, null, `item ${itemId}: the raw is not named`);
    // A note whose stored start holds an astral character, named, stored with FULL_WHY off: not kept, and (the limit
    // in why-kept.js) neither at the cap nor lost.
    const off = cov(env);
    await send({ ...env, FULL_WHY: "off" }, "POST", "/v1/grades", { grades: [covGrade(off, { why: `${em} ${note(500, "y7 ")}` })] }, "admin");
    assert.deepEqual(shape(off), { n: 399, bytes: 402 });
    assert.equal(stampOf(env, gradeOf(env, off).id).raw_why_chars, em.length + 501);
    assert.deepEqual((await tile(env, NOW + 5 * MIN)).detail, { at_cap: 1, kept: 1, lost: 0, unsure: 0 }, "young stamps wait");
    assert.deepEqual(await tile(env, NOW + 20 * MIN), { status: "warn", value: 1, expect: null, detail: { at_cap: 1, kept: 1, lost: 0, unsure: 2 } },
      "the astral and the U+0000 double sends are unsure; the short one is not");
  });
});
