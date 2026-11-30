// Grade ledger GL-E1: the entry points and the "not shown" line on portal Today
// (/p/today), behind LEDGER_TODAY (default off). TN-0: with the switch unset, the
// <main> of /p/today and /p/today?range=7d&rejects=1 and the list of prepared
// statements equal digests recorded on the base commit, before any edit. TN-L1 the
// links, TN-L2 other values are off, TN-1 the counts against a row-by-row count, TN-3
// the statements, TN-4 fail-open, TN-5 beyond the cap, TN-6 the plan, TN-7 with raised
// cards, TN-8 the valve (the same cards at every setting), TN-9 the import rule and
// read-only, TN-10 rows left out at intake.
// Synthetic fixtures only (tickers TST and TS2 injected as the universe, TSTX outside
// it, example.com hosts, syn_* sources).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { addItem, addGrade } from "./helpers/d1.js";
import { loadWorkerModule, sessionEnv, sessionCookie, spyDb, ORIGIN, UA } from "./helpers/portal.js";

const { imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// A fixed, synthetic "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");
const UNIVERSE = ["TST", "TS2"];

async function open(env, path, { tickers = UNIVERSE, now = NOW } = {}) {
  const cookie = await sessionCookie(env, now);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers, muted: MUTED_SQL, feedback: () => null, now: () => now });
  return { status: res.status, text: await res.text() };
}
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)[0];

let serial = 0;
async function item(env, over = {}, grade = null) {
  const n = ++serial;
  const id = await addItem(env.DB, { ticker: "TST", source_key: "syn_a", title: `Synthetic item ${n}`, url: `https://example.com/l/${n}`,
    nm_rowid: 800_000 + n, nm_first_seen: ago(HOUR), published: ago(2 * HOUR), ingested_at: ago(HOUR), ...over });
  if (grade) await addGrade(env.DB, id, { graded_at: ago(HOUR - MIN), ...grade });
  return id;
}
const lbl = (env, id, label, at = ago(MIN), ticker = "TST") =>
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, ?, ?, ?)").run(id, label, ticker, at);
const hold = (env, id) => env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
const skip = (env, id) => env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?").run(id);
const mute = (env, key) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, 'mute', ?)").run(key, ago(DAY));
// A grade on another ticker's item, made the item's shown grade.
async function crossGrade(env, id, grade) {
  const g = await addGrade(env.DB, id, { graded_at: ago(HOUR - MIN), ...grade });
  env.DB.db.prepare("UPDATE items SET grade_id = ?, state = 'graded' WHERE id = ?").run(g, id);
  return g;
}

// The TN page: every band, every cause the "not shown" line counts (graded and ungraded),
// raised cards (a Reject and a Borderline in the range, one card first seen before it),
// and the near-miss strip with more than 12 cards (so its "more" link shows).
async function tnFixture() {
  serial = 0;
  const env = sessionEnv({ DUP_FOLD: "off" }); // DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
  mute(env, "syn_m");
  const ids = {};
  ids.lead = await item(env, {}, { score: 93 });
  ids.digest = await item(env, { ticker: "TS2" }, { score: 75 });
  ids.border = await item(env, {}, { score: 55 });
  ids.waiting = await item(env);
  ids.undated = await item(env, { published: null }, { score: 88, band: "lead" });
  ids.rej = await item(env, {}, { score: 20 });
  ids.rej2 = await item(env, {}, { score: 15 });
  ids.dup = await item(env, {}, { score: null, band: "duplicate" });
  ids.dup2 = await item(env, { ticker: "TS2" }, { score: null, band: "duplicate" });
  ids.skipped = await item(env, {}, { score: 60 }); skip(env, ids.skipped);
  ids.held = await item(env, {}, { score: 72 }); hold(env, ids.held);
  ids.muted = await item(env, { source_key: "syn_m" }, { score: 80 });
  ids.outside = await item(env, { ticker: "TSTX" }, { score: 85 });
  ids.crossIn = await item(env, { ticker: "TSTX" }); await crossGrade(env, ids.crossIn, { ticker: "TS2", score: 77 });
  ids.crossOut = await item(env); await crossGrade(env, ids.crossOut, { ticker: "TSTX", score: 81 });
  ids.skippedU = [];
  for (let k = 0; k < 3; k++) ids.skippedU.push(await item(env, { state: "skipped", skip_reason: "synthetic" }));
  ids.heldU = [];
  for (let k = 0; k < 2; k++) { const id = await item(env); hold(env, id); ids.heldU.push(id); }
  ids.mutedU = await item(env, { source_key: "syn_m" });
  ids.outsideU = await item(env, { ticker: "TSTX" });
  lbl(env, ids.rej, "medium");
  lbl(env, ids.border, "high");
  ids.earlier = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 50 });
  lbl(env, ids.earlier, "medium");
  ids.near = [];
  for (let k = 0; k < 13; k++) ids.near.push(await item(env, { nm_first_seen: ago(DAY + k * 9 * HOUR) }, { score: [45, 60, 69, 52][k % 4] }));
  ids.near.push(await item(env, { nm_first_seen: ago(9 * DAY) }, { score: 64 }));
  ids.near.push(await item(env, { nm_first_seen: ago(10 * DAY) }, { score: 41 }));
  return { env, ids };
}

const TN_PATHS = ["/p/today", "/p/today?range=7d&rejects=1"];
// Recorded on the base commit of this PR, before any edit: the SHA-256 of <main> and of
// the prepared statements (joined by "\n;\n") for the TN fixture, with LEDGER_TODAY unset.
const TN_0 = {
  "/p/today": { main: "8229862cb7b6c9d66ba6751185406b1033f9db16d1ebe45133079bedc18fad6b", sql: "5fb7857d59861644f0151551c3766e6679f65412b5bf22439b83a634de32f22f" },
  "/p/today?range=7d&rejects=1": { main: "a99b8deb1044e346558142069f7cf9c670a257fb6699b999cac7a8edff56ce3e", sql: "5fb7857d59861644f0151551c3766e6679f65412b5bf22439b83a634de32f22f" },
};

async function digests(env) {
  const got = {};
  for (const path of TN_PATHS) {
    const spy = spyDb(env.DB);
    const r = await open({ ...env, DB: spy }, path);
    assert.equal(r.status, 200, path);
    got[path] = { main: sha(mainOf(r.text)), sql: sha(spy.seen.join("\n;\n")) };
  }
  return got;
}

test("TN-0: LEDGER_TODAY unset: the body and the prepared statements equal the base commit's (digests recorded there)", async () => {
  const { env } = await tnFixture();
  const got = await digests(env);
  if (process.env.TN_0_RECORD) console.log(JSON.stringify(got, null, 1));
  assert.deepEqual(got, TN_0);
});

// --- With the switch set ----------------------------------------------------------------------
const todayMod = await imp("portal-today.js");
const ledgerMod = await imp("portal-today-ledger.js");
const { parseRange } = await imp("portal-html.js");
const { parseArchiveQuery } = await imp("archive.js");

const sections = (text) => /<main>(.*)<\/main>/s.exec(text)[1].split("<h2>").slice(1)
  .map((s) => [s.slice(0, s.indexOf("</h2>")), s.slice(s.indexOf("</h2>") + 5)]);
const section = (text, name) => sections(text).find(([h]) => h === name)?.[1] ?? null;
const cardIds = (fragment) => [...String(fragment || "").matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
const nearIds = (fragment) => [...String(fragment || "").matchAll(/<article class="card near" id="n(\d+)"/g)].map((m) => Number(m[1]));
const REC = /<p class="meta rec"><a href="\/p\/item\?kind=coverage&amp;id=(\d+)">Grade history for this item<\/a><\/p>/g;
const ARCHIVE_LI = '<li><a href="/p/archive">Archive</a></li>';
const MORE_TODAY = '<a href="/p/today?range=14d">Borderline cards of the last 14 days (first 150 cards)</a>';
const MORE_ARCHIVE = '<a href="/p/archive?band=borderline">Every Borderline grade in the archive</a>';
const notShown = (text) => /<p class="meta notshown"([^>]*)>(.*?)<\/p>/s.exec(text);
const attr = (attrs, name) => new RegExp(`data-${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
// The body with every GL-E1 addition taken out again.
const undo = (main) => main.replace(REC, "").replace(`${ARCHIVE_LI}</ul>`, "</ul>").replace(MORE_ARCHIVE, MORE_TODAY)
  .replace(/<p class="meta notshown"[^>]*>.*?<\/p>/s, "");
const withMode = (env, v) => (v === undefined ? env : { ...env, LEDGER_TODAY: v });
const rangeOf = (path) => parseRange(new URL(`${ORIGIN}${path}`), { now: NOW, def: "today", maxDays: todayMod.TODAY_MAX_DAYS });

// One open: <main>, the prepared statements, the status.
async function look(env, path, mode, opts) {
  const spy = spyDb(env.DB);
  const r = await open({ ...withMode(env, mode), DB: spy }, path, opts);
  return { status: r.status, text: r.text, main: mainOf(r.text), sql: spy.seen };
}

// Own copy of the bulk seeding (test/portal-today.test.js keeps its bulk() local).
let bulkSerial = 0;
function bulk(env, n, score, { graded = true, state = "graded", ticker = "TST", seen = HOUR } = {}) {
  const ins = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_bulk', ?, ?, 'Synthetic bulk', ?, 1, ?, ?)`);
  const gr = env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, graded_at)
    VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'why', 1, 0.8, '[]', ?)`);
  const link = env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?");
  const band = score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
  const ids = [];
  for (let k = 0; k < n; k++) {
    const m = ++bulkSerial;
    const id = Number(ins.run(600_000 + m, ticker, `https://example.com/b/${m}`, ago(seen + k * 1000), ago(HOUR), state).lastInsertRowid);
    if (graded) link.run(Number(gr.run(id, ticker, score, band, ago(HOUR)).lastInsertRowid), id);
    ids.push(id);
  }
  return ids;
}

test("TN-L1: links and 1: one record link after each card, the Archive link, the strip's archive link; undone, the unset body byte for byte; links adds no statement", async () => {
  const { env, ids } = await tnFixture();
  const routes = new Set(portalMod.ROUTES.filter((x) => x.method === "GET").map((x) => x.path));
  assert.ok(routes.has("/p/item") && routes.has("/p/archive"), "both pages are portal routes");
  assert.ok(parseArchiveQuery(new URLSearchParams("band=borderline")).query, "the strip's link is a valid archive filter");
  for (const path of [...TN_PATHS, "/p/today?range=14d", "/p/today?range=3d"]) {
    const unset = await look(env, path);
    for (const mode of ["links", "1"]) {
      const r = await look(env, path, mode);
      assert.equal(r.status, 200, `${path} ${mode}`);
      const cards = cardIds(r.main);
      assert.ok(cards.length > 0, path);
      const recs = [...r.main.matchAll(REC)].map((m) => Number(m[1]));
      assert.deepEqual(recs, cards, `${path} ${mode}: one record link per card, in card order`);
      for (const id of cards) {
        assert.match(r.main, new RegExp(`<article class="card" id="i${id}">((?!</article>).)*</article><p class="meta rec"><a href="/p/item\\?kind=coverage&amp;id=${id}">`, "s"),
          `${path} ${mode}: card ${id} is followed by its own link`);
      }
      assert.doesNotMatch(r.main, /<article class="card near"((?!<\/article>).)*<\/article><p class="meta rec">/s, "no record link on the strip's cards");
      assert.ok(section(r.text, "Elsewhere").includes(`<li><a href="/p/rare">Rare finds</a></li>${ARCHIVE_LI}</ul>`), `${path} ${mode}: Archive link`);
      if (unset.main.includes(MORE_TODAY)) {
        assert.ok(r.main.includes(`More below your line: ${MORE_ARCHIVE}`), `${path} ${mode}: the strip's more link`);
        assert.ok(!r.main.includes(MORE_TODAY));
      }
      assert.equal(undo(r.main), unset.main, `${path} ${mode}: undone, the unset body`);
      if (mode === "links") {
        assert.deepEqual(r.sql, unset.sql, `${path}: links adds no statement`);
        assert.equal(notShown(r.main), null, "links has no count line");
      }
    }
  }
  // The fixture exercised every kind of card: raised, first seen earlier, Reject cards, waiting; the strip's more link.
  const r = await look(env, "/p/today?range=7d&rejects=1", "links");
  for (const id of [ids.rej, ids.earlier, ids.waiting, ids.rej2]) assert.ok(cardIds(r.main).includes(id), `card ${id}`);
  const t = await look(env, "/p/today", "links");
  assert.equal(nearIds(t.main).length, 12);
  assert.ok(t.main.includes(MORE_ARCHIVE));
});

test("TN-L2: any other value of LEDGER_TODAY is off: the body and the statements are the unset ones", async () => {
  const { env } = await tnFixture();
  assert.equal(ledgerMod.ledgerMode({}), "");
  assert.equal(ledgerMod.ledgerMode(undefined), "");
  assert.equal(ledgerMod.ledgerMode({ LEDGER_TODAY: "1" }), "all");
  assert.equal(ledgerMod.ledgerMode({ LEDGER_TODAY: "links" }), "links");
  for (const path of TN_PATHS) {
    const unset = await look(env, path);
    for (const v of ["0", "true", "on", "", "off", "LINKS", " 1", "1 ", "links ", "all", "yes"]) {
      assert.equal(ledgerMod.ledgerMode({ LEDGER_TODAY: v }), "", JSON.stringify(v));
      const r = await look(env, path, v);
      assert.equal(r.main, unset.main, `${path} ${JSON.stringify(v)}: body`);
      assert.deepEqual(r.sql, unset.sql, `${path} ${JSON.stringify(v)}: statements`);
    }
  }
});

// The cause of each row in a window, counted row by row in code (not by the statement's CASE).
function causesByRow(env, tickers, fromIso, toIso) {
  const muted = new Set(env.DB.db.prepare("SELECT source_key FROM source_prefs WHERE action = 'mute'").all().map((r) => r.source_key));
  const rows = env.DB.db.prepare(`SELECT i.ticker, i.source_key, i.state, i.admit, i.released_at, i.published, g.id AS gid, g.ticker AS gt, g.band
    FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.nm_first_seen >= ? AND i.nm_first_seen < ?`).all(fromIso, toIso);
  const n = { outside: 0, muted: 0, skipped: 0, held: 0, duplicate: 0, cards: 0, rejects: 0, skipped_ungraded: 0, held_ungraded: 0, muted_ungraded: 0 };
  for (const r of rows) {
    const graded = r.gid !== null;
    const shown = r.band === "lead" && r.published === null ? "digest" : r.band;
    if (!tickers.includes(r.gt ?? r.ticker)) { if (graded) n.outside++; }
    else if (muted.has(r.source_key)) n[graded ? "muted" : "muted_ungraded"]++;
    else if (r.state === "skipped") n[graded ? "skipped" : "skipped_ungraded"]++;
    else if (r.admit !== null && r.released_at === null) n[graded ? "held" : "held_ungraded"]++;
    else if (r.band === "duplicate") n.duplicate++;
    else if (shown === "reject") n.rejects++;
    else n.cards++;
  }
  return n;
}

// One TN-1 check of path (the window starts on ET day `day`): the line's numbers against
// causesByRow, cards and rejects against Today's own split. Returns the attributes.
async function checkCounts(env, path, day) {
  const r = await look(env, path, "1");
  const m = notShown(r.main);
  assert.ok(m, path);
  const range = rangeOf(path);
  const want = causesByRow(env, UNIVERSE, range.fromIso, range.toIso);
  for (const [k, a] of [["duplicate", "duplicate"], ["skipped", "skipped"], ["held", "held"], ["muted", "muted"], ["outside", "outside"],
    ["skipped_ungraded", "skipped-ungraded"], ["held_ungraded", "held-ungraded"], ["muted_ungraded", "muted-ungraded"]]) {
    assert.equal(attr(m[1], a), String(want[k]), `${path}: ${a}`);
  }
  // cards and rejects of the statement the page ran, against the row count and Today's own split.
  const row = env.DB.db.prepare(r.sql.at(-2)).get(range.fromIso, range.toIso);
  assert.equal(row.cards, want.cards, `${path}: cards`);
  assert.equal(row.rejects, want.rejects, `${path}: rejects`);
  const split = todayMod.splitRows(env.DB.db.prepare(todayMod.cardsSql(UNIVERSE, MUTED_SQL)).all(range.fromIso, range.toIso));
  assert.equal(row.cards, split.nonReject, `${path}: cards = Today's non-reject rows`);
  assert.equal(row.rejects, split.rejectCount, `${path}: rejects = Today's reject rows`);
  // The page's own read (its binds): beyond = the window's cards less the shown cards first seen in it.
  const seenOf = env.DB.db.prepare("SELECT i.nm_first_seen AS seen, g.band FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = ?");
  const shown = ["Leads", "Digest", "Borderline", "Waiting for a grade"].flatMap((h) => cardIds(section(r.text, h)));
  const fromWindow = shown.filter((id) => { const x = seenOf.get(id); return x.seen >= range.fromIso && x.seen < range.toIso && x.band !== "reject"; }).length;
  assert.equal(attr(m[1], "beyond"), String(Math.max(0, want.cards - fromWindow)), `${path}: beyond`);
  // The archive links start on the ET day the window starts on and parse as archive filters.
  assert.ok(m[2].includes(`<a href="/p/archive?from=${day}">See every grade in the archive</a> · <a href="/p/archive?pipeline=aux&amp;from=${day}">Auxiliary grades</a>`), path);
  for (const q of [`from=${day}`, `pipeline=aux&from=${day}`]) assert.ok(parseArchiveQuery(new URLSearchParams(q)).query, q);
  return m[1];
}

test("TN-1: 1: the line's graded numbers and the three intake numbers equal a row-by-row count; cards and rejects equal Today's own split", async () => {
  const { env } = await tnFixture();
  const days = { "/p/today": "2026-03-18", "/p/today?range=7d&rejects=1": "2026-03-11", "/p/today?range=3d": "2026-03-15" };
  for (const path of Object.keys(days)) await checkCounts(env, path, days[path]);
  // Every cause is in the fixture; the wording for "today" in full.
  const t = await look(env, "/p/today", "1");
  assert.equal(notShown(t.main)[0], '<p class="meta notshown" data-duplicate="2" data-skipped="1" data-held="1" data-muted="1" data-outside="2" data-beyond="0"'
    + ' data-skipped-ungraded="3" data-held-ungraded="2" data-muted-ungraded="1">Not shown here: 2 duplicates, 1 graded but skipped, 1 graded but held,'
    + ' 1 from a muted source, 2 for names no longer covered · 6 left out at intake (3 skipped, 2 held, 1 from a muted source)'
    + ' · <a href="/p/archive?from=2026-03-18">See every grade in the archive</a> · <a href="/p/archive?pipeline=aux&amp;from=2026-03-18">Auxiliary grades</a></p>');
  // The line sits on the reject line's own template line.
  assert.match(t.main, /<p class="meta rejects">[^\n]*<\/p><p class="meta notshown"/);
});

test("TN-1: 1: a row with two causes counts once, under the first (outside, muted, skipped, held, duplicate); a window in the past ends at its end", async () => {
  const { env } = await tnFixture();
  // Two causes on one row, graded and ungraded, all first seen on 2026-03-16 (ET).
  const at = ago(2 * DAY + 2 * HOUR);
  const ungraded = { state: "skipped", skip_reason: "synthetic", nm_first_seen: at };
  const g = (over, grade) => item(env, { nm_first_seen: at, ...over }, grade);
  skip(env, await g({ source_key: "syn_m" }, { score: 80 }));                                    // muted + skipped: muted
  await item(env, { ...ungraded, source_key: "syn_m" });                                         // muted + skipped, ungraded: muted_ungraded
  hold(env, await g({ source_key: "syn_m" }));                                                   // muted + held, ungraded: muted_ungraded
  await g({ source_key: "syn_m" }, { score: null, band: "duplicate" });                          // muted + duplicate: muted
  const sh = await g({}, { score: 70 }); skip(env, sh); hold(env, sh);                           // skipped + held: skipped
  hold(env, await item(env, ungraded));                                                          // skipped + held, ungraded: skipped_ungraded
  skip(env, await g({}, { score: null, band: "duplicate" }));                                    // skipped + duplicate: skipped
  skip(env, await g({}, { score: 20 }));                                                         // skipped + reject: skipped
  hold(env, await g({}, { score: null, band: "duplicate" }));                                    // held + duplicate: held
  hold(env, await g({}, { score: 25 }));                                                         // held + reject: held
  await g({ ticker: "TSTX", source_key: "syn_m" }, { score: 85 });                               // outside + muted: outside
  skip(env, await g({ ticker: "TSTX" }, { score: 66 }));                                         // outside + skipped: outside
  await item(env, { ticker: "TSTX", source_key: "syn_m", nm_first_seen: at });                   // outside + muted, ungraded: not counted
  const days = { "/p/today": "2026-03-18", "/p/today?range=7d&rejects=1": "2026-03-11", "/p/today?range=3d": "2026-03-15",
    "/p/today?start=2026-03-16&end=2026-03-16": "2026-03-16", "/p/today?start=2026-03-15&end=2026-03-16": "2026-03-15" };
  for (const path of Object.keys(days)) await checkCounts(env, path, days[path]);
  // The past window: only its own rows (today's duplicates, skipped, held and muted rows come after its end).
  assert.equal(await checkCounts(env, "/p/today?start=2026-03-16&end=2026-03-16", "2026-03-16"), ' data-duplicate="0" data-skipped="3" data-held="2"'
    + ' data-muted="2" data-outside="2" data-beyond="0" data-skipped-ungraded="1" data-held-ungraded="0" data-muted-ungraded="2"');
  // Today is unchanged by rows first seen before it.
  assert.equal(await checkCounts(env, "/p/today", "2026-03-18"), ' data-duplicate="2" data-skipped="1" data-held="1" data-muted="1" data-outside="2"'
    + ' data-beyond="0" data-skipped-ungraded="3" data-held-ungraded="2" data-muted-ungraded="1"');
});

test("TN-3: 1: the statements are the unset list plus the not-shown read just before the view counter; links and unset: the unset list", async () => {
  const { env } = await tnFixture();
  for (const path of [...TN_PATHS, "/p/today?range=14d", "/p/today?range=14d&rejects=1"]) {
    const unset = await look(env, path);
    const all = await look(env, path, "1");
    assert.equal(all.sql.length, unset.sql.length + 1, path);
    assert.deepEqual(all.sql.slice(0, -2), unset.sql.slice(0, -1), `${path}: the same statements first, in order`);
    assert.match(all.sql.at(-2), /AS skipped_ungraded/, `${path}: the not-shown read`);
    assert.match(all.sql.at(-1), /INSERT INTO portal_views/, `${path}: the view counter last`);
    assert.equal(all.sql.at(-1), unset.sql.at(-1));
    assert.deepEqual((await look(env, path, "links")).sql, unset.sql, `${path}: links`);
    // The counts test/portal-today.test.js T-6 pins: six, five on a 14-day range.
    assert.equal(unset.sql.length, path.includes("range=14d") ? 5 : 6, path);
  }
});

test("TN-4: fail-open: the not-shown read throws (in prepare or in the read): 200, 'count unavailable', every card and section as unset", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const { env } = await tnFixture();
    const failing = (db, where) => ({
      prepare(sql) {
        if (!/AS skipped_ungraded/.test(sql)) return db.prepare(sql);
        if (where === "prepare") throw new Error("synthetic failure");
        return { bind: () => ({ first: async () => { throw new Error("synthetic failure"); } }) };
      },
      batch: (s) => db.batch(s), exec: (s) => db.exec(s), db: db.db,
    });
    for (const where of ["prepare", "read"]) {
      for (const path of TN_PATHS) {
        const unset = await look(env, path);
        const r = await open({ ...env, LEDGER_TODAY: "1", DB: failing(env.DB, where) }, path);
        assert.equal(r.status, 200, `${where} ${path}`);
        const m = notShown(r.text);
        assert.ok(m, `${where} ${path}`);
        assert.equal(m[1], "", "no counts in the attributes");
        assert.match(m[2], /^Not shown here: count unavailable · <a href="\/p\/archive\?from=\d{4}-\d{2}-\d{2}">See every grade in the archive<\/a>/);
        assert.equal(undo(mainOf(r.text)), unset.main, `${where} ${path}: every card and section as unset`);
      }
    }
    assert.equal(await ledgerMod.loadNotShown(failing(env.DB, "prepare"), UNIVERSE, MUTED_SQL, rangeOf("/p/today"), "g.band"), null);
    assert.equal(await ledgerMod.loadNotShown(null, UNIVERSE, MUTED_SQL, null, "g.band"), null, "never throws");
  } finally {
    warn.mock.restore();
  }
});

test("TN-5: beyond the cap: 500 Digest rows give 150 cards and data-beyond=\"350\"; the 'Showing the first 150' sentence is unchanged", async () => {
  assert.equal(todayMod.CARD_CAP, 150, "the cap the line names is Today's");
  const env = sessionEnv();
  bulk(env, 500, 75);
  const unset = await look(env, "/p/today");
  const r = await look(env, "/p/today", "1");
  assert.equal(cardIds(r.main).length, 150);
  const m = notShown(r.main);
  assert.equal(attr(m[1], "beyond"), "350");
  assert.match(m[2], /^Not shown here: 350 beyond the 150-card cap · <a /);
  const sentence = /<p class="meta">Showing the first 150 of at least 400 cards; pick a shorter range for the rest\.<\/p>/;
  assert.match(unset.main, sentence);
  assert.match(r.main, sentence);
  assert.equal(undo(r.main), unset.main);
});

test("TN-6: the not-shown read uses idx_items_seen and the grade's primary key", async () => {
  const { env } = await tnFixture();
  const sql = (await look(env, "/p/today", "1")).sql.at(-2);
  const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(ago(DAY), ago(0)).map((r) => r.detail).join("\n");
  assert.match(plan, /SEARCH i USING INDEX idx_items_seen \(nm_first_seen>\? AND nm_first_seen<\?\)/, plan);
  assert.match(plan, /SEARCH g USING INTEGER PRIMARY KEY \(rowid=\?\)/, plan);
  assert.doesNotMatch(plan, /SCAN (i|g|items|grades)\b/, plan);
});

test("TN-7: with lane C on, a raised Reject and a card raised in the range but first seen earlier are shown, and data-beyond is max(0, cards - cards of the window shown)", async () => {
  const env = sessionEnv();
  bulk(env, 160, 75);
  const [rej] = bulk(env, 1, 20);
  const [border] = bulk(env, 1, 55);
  const [earlier] = bulk(env, 1, 50, { seen: 2 * DAY });
  lbl(env, rej, "medium");
  lbl(env, border, "high");
  lbl(env, earlier, "medium");
  const r = await look(env, "/p/today", "1");
  const shown = cardIds(r.main);
  for (const id of [rej, border, earlier]) assert.ok(shown.includes(id), `raised card ${id} is shown`);
  // Independently: the rendered cards that are the window's own non-reject rows.
  const range = rangeOf("/p/today");
  const own = new Map(env.DB.db.prepare(todayMod.cardsSql(UNIVERSE, MUTED_SQL)).all(range.fromIso, range.toIso).map((x) => [x.id, x]));
  const fromWindow = shown.filter((id) => own.has(id) && own.get(id).band !== "reject").length;
  assert.equal(fromWindow, 151, "150 under the cap and the raised Borderline");
  const m = notShown(r.main);
  assert.equal(attr(m[1], "beyond"), String(Math.max(0, 161 - fromWindow)));
  assert.equal(attr(m[1], "beyond"), "10");
  // RAISE_OWN_CARD=off: nothing moves; the same rule gives 161 - 150.
  const off = await look({ ...env, RAISE_OWN_CARD: "off" }, "/p/today", "1");
  assert.ok(!cardIds(off.main).includes(earlier) && !cardIds(off.main).includes(rej));
  assert.equal(attr(notShown(off.main)[1], "beyond"), "11");
  const win = { fromIso: "2026-03-18T04:00:00.000Z", toIso: "2026-03-19T04:00:00.000Z" };
  const inWin = "2026-03-18T15:00:00.000Z";
  const list = [{ id: 1, band: "digest", nm_first_seen: inWin }, { id: 2, band: "reject", nm_first_seen: inWin },
    { id: 3, band: "digest", nm_first_seen: "2026-03-16T15:00:00.000Z" }, { id: 4, band: "borderline", nm_first_seen: win.fromIso },
    { id: 5, band: "digest", nm_first_seen: win.toIso }, { id: 6, band: "digest" }];
  assert.equal(ledgerMod.shownFromWindow({ digest: list }, win, (x) => x.band), 2, "only non-reject cards first seen in the window count");
  assert.equal(ledgerMod.shownFromWindow({ digest: list }, null, (x) => x.band), 0);
});

test("TN-7: past T1's 400-row limit, a raised card first seen in the range that T1 cut is shown and counted as shown, so data-beyond is not inflated", async () => {
  const env = sessionEnv();
  bulk(env, 450, 75);
  const [late] = bulk(env, 1, 50);
  const [lateRej] = bulk(env, 1, 20);
  const [earlier] = bulk(env, 1, 50, { seen: 2 * DAY });
  for (const id of [late, lateRej, earlier]) lbl(env, id, "medium");
  const range = rangeOf("/p/today");
  const t1 = new Set(env.DB.db.prepare(todayMod.cardsSql(UNIVERSE, MUTED_SQL)).all(range.fromIso, range.toIso).map((x) => x.id));
  assert.equal(t1.size, todayMod.T1_LIMIT);
  for (const id of [late, lateRej, earlier]) assert.ok(!t1.has(id), `card ${id} is not among T1's rows`);
  const r = await look(env, "/p/today", "1");
  const shown = cardIds(r.main);
  for (const id of [late, lateRej, earlier]) assert.ok(shown.includes(id), `raised card ${id} is shown`);
  assert.equal(shown.length, 153);
  // Independently: the rendered cards first seen in the window whose shown band is not Reject.
  const seenOf = env.DB.db.prepare("SELECT i.nm_first_seen AS seen, g.band FROM items i LEFT JOIN grades g ON g.id = i.grade_id WHERE i.id = ?");
  const fromWindow = shown.filter((id) => { const x = seenOf.get(id); return x.seen >= range.fromIso && x.seen < range.toIso && x.band !== "reject"; }).length;
  assert.equal(fromWindow, 151, "150 under the cap and the raised Borderline T1 cut");
  const m = notShown(r.main);
  assert.equal(attr(m[1], "beyond"), String(451 - fromWindow));
  assert.equal(attr(m[1], "beyond"), "300");
  assert.match(m[2], /^Not shown here: 300 beyond the 150-card cap · <a /);
});

test("TN-8: valve: the card ids rendered (sections and strip) are the same, in the same order, with 1, links and unset", async () => {
  const { env } = await tnFixture();
  for (const path of [...TN_PATHS, "/p/today?range=14d", "/p/today?range=3d", "/p/today?range=24h&rejects=1"]) {
    const unset = await look(env, path);
    for (const mode of ["1", "links"]) {
      const r = await look(env, path, mode);
      assert.deepEqual(cardIds(r.main), cardIds(unset.main), `${path} ${mode}: cards`);
      assert.deepEqual(nearIds(r.main), nearIds(unset.main), `${path} ${mode}: strip`);
      assert.deepEqual(sections(r.text).map(([h]) => h), sections(unset.text).map(([h]) => h), `${path} ${mode}: sections`);
    }
  }
});

test("TN-9: the new module keeps the portal import rule and is read-only; portal.js does not import it", () => {
  const SRC = new URL("../worker/src/", import.meta.url);
  const code = readFileSync(new URL("portal-today-ledger.js", SRC), "utf8");
  const imports = [...code.matchAll(/^\s*import\s[^;]*?from\s+"\.\/([^"]+)"/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["et.js", "lib.js", "portal-html.js"]);
  const noComments = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(noComments, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b/i, "no write verb");
  assert.doesNotMatch(noComments, /\benv\.NEWS\b|\bfetch\(|\.run\(|\.batch\(/);
  const portal = readFileSync(new URL("portal.js", SRC), "utf8");
  assert.doesNotMatch(portal, /portal-today-ledger|LEDGER_TODAY/);
  const today = readFileSync(new URL("portal-today.js", SRC), "utf8");
  assert.equal([...today.matchAll(/from "\.\/portal-today-ledger\.js"/g)].length, 1, "portal-today.js imports it once");
});

test("TN-10: 300 ungraded skipped rows and no hidden graded card: 'no graded card is hidden in this range' and '300 left out at intake'", async () => {
  const env = sessionEnv();
  bulk(env, 2, 75);
  bulk(env, 300, 0, { graded: false, state: "skipped" });
  const r = await look(env, "/p/today", "1");
  const m = notShown(r.main);
  assert.equal(attr(m[1], "skipped-ungraded"), "300");
  for (const a of ["duplicate", "skipped", "held", "muted", "outside", "beyond", "held-ungraded", "muted-ungraded"]) assert.equal(attr(m[1], a), "0", a);
  assert.match(m[2], /^Not shown here: no graded card is hidden in this range · 300 left out at intake \(300 skipped\) · <a href="\/p\/archive\?from=2026-03-18">/);
  // Nothing left out at all: the sentence alone.
  const clean = sessionEnv();
  bulk(clean, 2, 75);
  const c = notShown((await look(clean, "/p/today", "1")).main);
  assert.match(c[2], /^Not shown here: no graded card is hidden in this range · <a href="\/p\/archive\?from=2026-03-18">See every grade/);
});
