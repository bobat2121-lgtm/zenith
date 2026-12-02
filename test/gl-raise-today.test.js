// Grade ledger lane C, GL-C1: a raise moves its own card on portal Today (/p/today).
// RC-T1 the placed sections and the badge; RC-T2 a card raised inside the range but
// first seen before it; RC-T3 a raise on another ticker's grade; RC-T4 fail-open; RC-T5
// the kill switch (statements and markup recorded on the base commit); RC-T6 the "more
// raised cards" line; RC-P2 / RC-P4 the superset and order properties of the pure
// regrouping; RC-P3 the T4 plan. Synthetic fixtures only (ticker TST and TST* names
// injected as the universe, example.com hosts).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addItem, addGrade } from "./helpers/d1.js";
import { loadWorkerModule, sessionEnv, sessionCookie, spyDb, ORIGIN, UA } from "./helpers/portal.js";

const { imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const todayMod = await imp("portal-today.js");
const raiseMod = await imp("portal-raise.js");
const { placedBand } = await imp("raise.js");
const { MUTED_SQL } = await imp("tuning.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// A fixed, synthetic "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const BADGE = '<span class="badge">raised by you</span>';

async function open(env, path, { tickers = ["TST"], now = NOW } = {}) {
  const cookie = await sessionCookie(env, now);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers, muted: MUTED_SQL, feedback: () => null, now: () => now });
  return { status: res.status, text: await res.text() };
}
function sections(text) {
  const main = /<main>(.*)<\/main>/s.exec(text)[1];
  return main.split("<h2>").slice(1).map((s) => [s.slice(0, s.indexOf("</h2>")), s.slice(s.indexOf("</h2>") + 5)]);
}
const section = (text, name) => sections(text).find(([h]) => h === name)?.[1] ?? null;
const cardIds = (fragment) => [...String(fragment || "").matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
const cardOf = (text, id) => new RegExp(`<article class="card" id="i${id}">(.*?)</article>`, "s").exec(text)?.[1] ?? null;
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)[0];

let serial = 0;
async function item(env, over = {}, grade = null) {
  const n = ++serial;
  const id = await addItem(env.DB, { ticker: "TST", title: `Synthetic item ${n}`, url: `https://example.com/t/${n}`, nm_rowid: 700_000 + n,
    nm_first_seen: ago(HOUR), published: ago(2 * HOUR), ...over });
  if (grade) await addGrade(env.DB, id, grade);
  return id;
}
const lbl = (env, id, label, at = ago(MIN), ticker = "TST") =>
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, ?, ?, ?)").run(id, label, ticker, at);
const off = (env) => ({ ...env, RAISE_OWN_CARD: "off" });

test("RC-T1: a Medium Reject shows in Digest and a High Borderline in Leads, with the badge and the grader's score; the reject count drops by one", async () => {
  const env = sessionEnv();
  const rej = await item(env, {}, { score: 20 });
  await item(env, {}, { score: 15 });
  const border = await item(env, {}, { score: 55 });
  const digest = await item(env, {}, { score: 75 });
  lbl(env, rej, "medium");
  lbl(env, border, "high");
  const before = await open(off(env), "/p/today");
  assert.ok(!cardIds(before.text).includes(rej), "hidden before");
  assert.match(before.text, /2 rejects · /);
  const r = await open(env, "/p/today");
  assert.equal(r.status, 200);
  assert.deepEqual(cardIds(section(r.text, "Leads")), [border]);
  assert.deepEqual(cardIds(section(r.text, "Digest")), [digest, rej], "the raised card ranks 70: under the 75");
  assert.equal(section(r.text, "Borderline"), null);
  for (const [id, score, band] of [[rej, 20, "reject"], [border, 55, "borderline"]]) {
    const c = cardOf(r.text, id);
    assert.ok(c.includes(BADGE), `card ${id} has the badge`);
    assert.match(c, new RegExp(`<span class="n">${score}</span><span class="b">${band[0].toUpperCase()}${band.slice(1)}</span>`), "the grader's score and band");
  }
  assert.ok(!cardOf(r.text, digest).includes(BADGE));
  assert.match(r.text, /<p class="meta rejects">1 reject · /);
  const shown = await open(env, "/p/today?rejects=1");
  assert.equal(cardIds(section(shown.text, "Rejects")).length, 1, "the raised Reject is not in the Rejects list");
  assert.equal(cardIds(shown.text).filter((id) => id === rej).length, 1, "rendered once");
});

// Bulk graded cards in range (prepared statements: hundreds of rows stay fast).
function bulkAdder(env) {
  const ins = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_a', 'TST', ?, 'Synthetic bulk', ?, 1, ?, 'graded')`);
  const gr = env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, read_source, confidence, flags, graded_at)
    VALUES (?, 'TST', 'run-1', 'r-test', 'm', ?, ?, 'why', 1, 0.8, '[]', ?)`);
  return (k, score, band) => {
    const id = Number(ins.run(800_000 + k, `https://example.com/cap/${k}`, ago(HOUR + k * 1000), ago(HOUR)).lastInsertRowid);
    env.DB.db.prepare("UPDATE items SET grade_id = ? WHERE id = ?").run(Number(gr.run(id, score, band, ago(HOUR)).lastInsertRowid), id);
    return id;
  };
}

test("RC-T1: past the card cap, raised cards are shown and the cap sentence counts them", async () => {
  const env = sessionEnv();
  const add = bulkAdder(env);
  for (let k = 0; k < 160; k++) add(k, 75, "digest");
  const raised = [add(200, 50, "borderline"), add(201, 45, "borderline")];
  for (const id of raised) lbl(env, id, "medium");
  const before = await open(off(env), "/p/today");
  assert.match(before.text, /Showing the first 150 of 162 cards; pick a shorter range for the rest\./);
  const r = await open(env, "/p/today");
  assert.match(r.text, /Showing the first 150 of 160 cards, plus 2 raised by you; pick a shorter range for the rest\./);
  const ids = cardIds(r.text);
  assert.equal(ids.length, 152);
  for (const id of [...cardIds(before.text), ...raised]) assert.ok(ids.includes(id), `card ${id}`);
});

test("RC-T1: T1 at its limit whose only reject is raised: the cap sentence keeps the exact count", async () => {
  const env = sessionEnv();
  const add = bulkAdder(env);
  for (let k = 0; k < 399; k++) add(k, 75, "digest");
  const rej = add(500, 30, "reject");
  add(501, 10, "reject");
  lbl(env, rej, "medium");
  const before = await open(off(env), "/p/today");
  assert.match(before.text, /Showing the first 150 of 399 cards; pick a shorter range for the rest\./);
  assert.match(before.text, /<p class="meta rejects">At least 1 reject · /);
  const r = await open(env, "/p/today");
  assert.match(r.text, /Showing the first 150 of 399 cards, plus 1 raised by you; pick a shorter range for the rest\./,
    "T1 reached a reject, so every non-reject row came back");
  assert.ok(cardIds(section(r.text, "Digest")).includes(rej));
  assert.match(r.text, /<p class="meta rejects">Rejects: not counted for this range · /, "the raised Reject is not counted as a reject");
});

test("RC-T2: a card first seen 5 days ago and raised now shows on range=today in its placed section; one raised before the range does not", async () => {
  const env = sessionEnv();
  const now = await item(env, { nm_first_seen: ago(5 * DAY) }, { score: 50 });
  const earlier = await item(env, { nm_first_seen: ago(5 * DAY) }, { score: 50 });
  const fresh = await item(env, {}, { score: 80 });
  lbl(env, now, "medium");
  lbl(env, earlier, "medium", ago(3 * DAY));
  const r = await open(env, "/p/today?range=today");
  assert.deepEqual(cardIds(section(r.text, "Digest")), [fresh, now]);
  assert.ok(cardOf(r.text, now).includes(BADGE));
  assert.ok(!cardIds(r.text).includes(earlier));
  assert.deepEqual(cardIds((await open(off(env), "/p/today?range=today")).text), [fresh]);
  // On a range that holds its first sighting, the earlier raise moves the card as well.
  assert.deepEqual(cardIds(section((await open(env, "/p/today?range=7d")).text, "Digest")), [fresh, earlier, now], "raised cards rank 70, newest id first");
});

test("RC-T3: a raise on a non-primary ticker's grade does not move the primary card", async () => {
  const env = sessionEnv();
  const id = await item(env, {}, { score: 30 });
  await addGrade(env.DB, id, { ticker: "TSTB", score: 50 });
  lbl(env, id, "medium", ago(MIN), "TSTB");
  const opts = { tickers: ["TST", "TSTB"] };
  const r = await open(env, "/p/today", opts);
  assert.ok(!cardIds(r.text).includes(id));
  assert.match(r.text, /<p class="meta rejects">1 reject · /);
  assert.equal(mainOf(r.text), mainOf((await open(off(env), "/p/today", opts)).text));
});

test("RC-T3: a raise on a non-primary ticker's grade does not add a card first seen before the range", async () => {
  const env = sessionEnv();
  const id = await item(env, { nm_first_seen: ago(3 * DAY) }, { score: 30 });
  await addGrade(env.DB, id, { ticker: "TSTB", score: 50 });
  lbl(env, id, "medium", ago(MIN), "TSTB");
  const control = await item(env, { nm_first_seen: ago(3 * DAY) }, { score: 30 });
  lbl(env, control, "medium");
  const r = await open(env, "/p/today", { tickers: ["TST", "TSTB"] });
  assert.deepEqual(cardIds(r.text), [control], "only the raise on the shown grade's ticker adds its card");
});

// Cards first seen before the range (so not in T1) and raised inside it: T4's own filters.
test("RC-T2: a card first seen before the range stays hidden when its raise was replaced, or it is muted, skipped, held, a duplicate or outside the universe", async () => {
  const env = sessionEnv();
  const old = { nm_first_seen: ago(3 * DAY) };
  const control = await item(env, old, { score: 50 });
  lbl(env, control, "medium");
  const replaced = await item(env, old, { score: 50 });
  lbl(env, replaced, "medium", ago(2 * HOUR));
  lbl(env, replaced, "low", ago(MIN));
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_m', 'mute', ?)").run(ago(DAY));
  const muted = await item(env, { ...old, source_key: "syn_m" }, { score: 50 });
  const skipped = await item(env, old, { score: 50 });
  env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?").run(skipped);
  const held = await item(env, old, { score: 50 });
  env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(held);
  const dup = await item(env, old, { score: null, band: "duplicate" });
  const outside = await item(env, { ...old, ticker: "TSTX" }, { score: 50 });
  for (const id of [muted, skipped, held, dup]) lbl(env, id, "medium");
  lbl(env, outside, "medium", ago(MIN), "TSTX");
  for (const path of ["/p/today", "/p/today?rejects=1"]) {
    const r = await open(env, path);
    assert.equal(r.status, 200);
    assert.deepEqual(cardIds(section(r.text, "Digest")), [control], `${path}: the control card is added`);
    const ids = cardIds(r.text);
    for (const [name, id] of Object.entries({ replaced, muted, skipped, held, dup, outside })) assert.ok(!ids.includes(id), `${path}: ${name} card ${id} is hidden`);
  }
});

// A DB whose T4 statement fails, at prepare or at all().
function failT4(db, where) {
  return { db: db.db, exec: (s) => db.exec(s), batch: (s) => db.batch(s),
    prepare(sql) {
      if (!sql.includes("/* gl-c */")) return db.prepare(sql);
      if (where === "prepare") throw new Error("synthetic D1 failure");
      return { bind: () => ({ all: async () => { throw new Error("synthetic D1 failure"); } }) };
    } };
}

test("RC-T4: T4 fails: 200, a superset of the switch-off page, the switch-on page minus the out-of-range raised cards", async () => {
  const env = sessionEnv();
  const rej = await item(env, {}, { score: 20 });
  const out = await item(env, { nm_first_seen: ago(3 * DAY) }, { score: 50 });
  const plain = await item(env, {}, { score: 72 });
  lbl(env, rej, "medium");
  lbl(env, out, "too_low");
  const offIds = cardIds((await open(off(env), "/p/today")).text);
  const onIds = cardIds((await open(env, "/p/today")).text);
  assert.deepEqual(onIds, [plain, out, rej]);
  assert.deepEqual(offIds, [plain]);
  const warn = mock.method(console, "warn", () => {});
  try {
    for (const where of ["prepare", "all"]) {
      const r = await open({ ...env, DB: failT4(env.DB, where) }, "/p/today");
      assert.equal(r.status, 200, where);
      const ids = cardIds(r.text);
      assert.ok(offIds.every((id) => ids.includes(id)), `${where}: superset of the off page`);
      assert.deepEqual(ids, onIds.filter((id) => id !== out), where);
      assert.deepEqual(cardIds(section(r.text, "Digest")), [plain, rej], `${where}: the in-range raised Reject is in its placed section`);
      assert.ok(cardOf(r.text, rej).includes(BADGE));
    }
  } finally {
    warn.mock.restore();
  }
});

// Recorded on 23a777a (the lane's base commit): the <main> of /p/today for the RC-T5
// fixture, before any lane C edit.
const RC_T5 = {
  "/p/today": "55bc6006c09417f5bed9302e178355a9184527eb2c3e0421a8f2021566ccdd85",
  "/p/today?range=7d&rejects=1": "55e4765afd70e0b7c6266941bb54baf744c1a343867b801afdcbd46c398fbe52",
};
async function t5Fixture() {
  serial = 0;
  const env = sessionEnv({ DUP_FOLD: "off" }); // DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
  const rej = await item(env, {}, { score: 20 });
  await item(env, {}, { score: 15 });
  const border = await item(env, {}, { score: 55 });
  await item(env, {}, { score: 75 });
  await item(env, { published: null }, { score: 92 });
  const old = await item(env, { nm_first_seen: ago(3 * DAY) }, { score: 45 });
  await item(env);
  lbl(env, rej, "medium");
  lbl(env, border, "high");
  lbl(env, old, "too_low");
  return env;
}

test("RC-T5: RAISE_OWN_CARD=off: three data statements and the markup of the base commit", async () => {
  const env = await t5Fixture();
  const got = {};
  for (const path of ["/p/today", "/p/today?range=7d&rejects=1"]) {
    const spy = spyDb(env.DB);
    // GL-C3: the near-miss strip has its own switch (NEAR_MISS); with both off, Today is main's.
    const r = await open(off({ ...env, DB: spy, NEAR_MISS: "off" }), path);
    assert.equal(r.status, 200);
    assert.equal(spy.seen.length, 4, `${path}: T1, T2, T3 and the view counter`);
    assert.ok(!spy.seen.some((s) => s.includes("/* gl-c */")));
    got[path] = createHash("sha256").update(mainOf(r.text)).digest("hex");
  }
  if (process.env.RC_T5_RECORD) console.log(JSON.stringify(got, null, 1));
  assert.deepEqual(got, RC_T5);
  // The fixture has raises: with the switch on the page differs.
  const on = await open(env, "/p/today");
  assert.notEqual(createHash("sha256").update(mainOf(on.text)).digest("hex"), RC_T5["/p/today"]);
});

test("RC-T6: 60 raises in the range (55 on its own cards) print the \"more raised cards\" line; 50 raises do not", async () => {
  for (const [inRange, older, line] of [[55, 5, true], [45, 5, false]]) {
    const env = sessionEnv();
    const olderIds = [];
    for (let k = 0; k < inRange + older; k++) {
      const id = await item(env, { nm_first_seen: k < inRange ? ago(HOUR + k * 1000) : ago(3 * DAY + k * 1000) }, { score: 50 });
      if (k >= inRange) olderIds.push(id);
      lbl(env, id, "medium", ago(30 * MIN - k * 1000));
    }
    const r = await open(env, "/p/today");
    assert.equal(/More raised cards may exist in this range: pick a shorter range\./.test(r.text), line, `${inRange + older} raises`);
    if (!line) assert.ok(olderIds.every((id) => cardIds(r.text).includes(id)), "every older raised card is shown");
    assert.equal(cardIds(section(r.text, "Digest")).length, inRange + older, "the newest raises hold every older card here");
  }
});

test("RC-T6: at most 50 cards first seen before the range are added, and the \"more raised cards\" line says so", async () => {
  const env = sessionEnv();
  for (let k = 0; k < 52; k++) lbl(env, await item(env, { nm_first_seen: ago(3 * DAY + k * 1000) }, { score: 50 }), "medium", ago(30 * MIN - k * 1000));
  const r = await open(env, "/p/today");
  assert.equal(cardIds(section(r.text, "Digest")).length, raiseMod.RAISED_EXTRA_CAP);
  assert.match(r.text, /More raised cards may exist in this range: pick a shorter range\./);
});

test("RC-P3: T4 reads by idx_feedback_time and primary keys, with no scan of items or grades", async () => {
  const env = sessionEnv();
  const plan = env.DB.db.prepare(`EXPLAIN QUERY PLAN ${raiseMod.raisedSql(["TST"], MUTED_SQL)}`).all(ago(DAY), ago(0)).map((r) => r.detail).join("\n");
  assert.match(plan, /SEARCH f USING INDEX idx_feedback_time/);
  assert.match(plan, /SEARCH i USING INTEGER PRIMARY KEY/);
  assert.match(plan, /SEARCH g USING INTEGER PRIMARY KEY/);
  assert.doesNotMatch(plan, /SCAN i\b|SCAN g\b|SCAN f\b/);
});

// --- RC-P2 / RC-P4: the pure regrouping (placeToday) -------------------------------------------
// This file's own seeded PRNG (no shared helper).
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// portal-today.js ROW_BAND (a private constant there).
const ROW_BAND = (r) => (r.band === "lead" || r.band === "digest" || r.band === "borderline" || r.band === "reject" ? r.band : "waiting");
const ORDER = { lead: 0, digest: 1, borderline: 2, waiting: 3, reject: 4 };
const LABELS = ["high", "medium", "low", "noise", "too_high", "too_low", null, null, null];
const RAISES = ["high", "medium", "too_low"];
function randRow(rnd, id, label) {
  const band = [null, "lead", "digest", "borderline", "reject", "reject"][Math.floor(rnd() * 6)];
  const score = band === null ? null : band === "lead" ? 90 + Math.floor(rnd() * 11) : band === "digest" ? 70 + Math.floor(rnd() * 20)
    : band === "borderline" ? 40 + Math.floor(rnd() * 30) : Math.floor(rnd() * 40);
  return { id, ticker: "TST", band, score, label };
}
function world(seedN) {
  const rnd = mulberry32(seedN);
  const n = Math.floor(rnd() * 401);
  let id = 0;
  const rows = Array.from({ length: n }, () => randRow(rnd, ++id, LABELS[Math.floor(rnd() * LABELS.length)]));
  rows.sort((a, b) => ORDER[ROW_BAND(a)] - ORDER[ROW_BAND(b)] || (b.score ?? -1) - (a.score ?? -1) || b.id - a.id);
  const raisedT1 = rows.filter((r) => RAISES.includes(r.label));
  const t4 = [];
  const want = Math.floor(rnd() * 52);
  for (let k = 0; k < want; k++) {
    if (raisedT1.length && rnd() < 0.5) t4.push({ ...raisedT1[Math.floor(rnd() * raisedT1.length)] });
    else t4.push(randRow(rnd, 10_000 + k, RAISES[Math.floor(rnd() * 3)]));
  }
  const seen = new Set();
  return { rows, t4: t4.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))) };
}
const place = (rows, t4, on = true) => raiseMod.placeToday(rows, t4, { on, rowBand: ROW_BAND, splitRows: todayMod.splitRows, limit: todayMod.T1_LIMIT });
const rendered = (p, rejects) => [...Object.values(p.sections).flat(), ...(rejects ? p.split.rejectCards : [])].map((r) => r.id);

test("RC-P2: superset property of Today's regrouping: 200 seeds, with and without ?rejects=1; the rows (and so the quiet list) are untouched", () => {
  for (let s = 1; s <= 200; s++) {
    const { rows, t4 } = world(s);
    const copy = structuredClone(rows);
    const before = todayMod.splitRows(rows);
    const p = place(rows, t4);
    for (const rejects of [false, true]) {
      const b = new Set([...before.cards, ...(rejects ? before.rejectCards : [])].map((r) => r.id));
      const a = new Set(rendered(p, rejects));
      for (const id of b) assert.ok(a.has(id), `seed ${s} rejects=${rejects}: card ${id} lost`);
    }
    assert.deepEqual(rows, copy, `seed ${s}: rows unchanged`);
    assert.deepEqual(todayMod.quietNames(rows, ["TST", "TSTB"]), todayMod.quietNames(copy, ["TST", "TSTB"]));
    // Off: today's result exactly.
    const o = place(rows, t4, false);
    assert.deepEqual(o.split, before);
    assert.deepEqual(Object.values(o.sections).flat().map((r) => r.id), before.cards.map((r) => r.id));
    assert.equal(o.moved, 0);
  }
});

test("RC-P4: order and no double: each section keeps its before-order once the moved cards are removed; no id twice; the reject count and moved count add up", () => {
  let movedSeen = 0;
  for (let s = 1; s <= 200; s++) {
    const { rows, t4 } = world(s);
    const before = todayMod.splitRows(rows);
    const p = place(rows, t4);
    const inT1 = new Set(rows.map((r) => r.id));
    const extras = t4.filter((r) => !inT1.has(r.id)).slice(0, raiseMod.RAISED_EXTRA_CAP);
    const moved = [...rows, ...extras].filter((r) => placedBand(ROW_BAND(r), r.label) !== ROW_BAND(r));
    const movedIds = new Set(moved.map((r) => r.id));
    assert.equal(p.moved, moved.length, `seed ${s}: moved count`);
    movedSeen += moved.length;
    const beforeShown = new Set(before.cards.map((r) => r.id));
    for (const [band, list] of Object.entries(p.sections)) {
      const after = list.filter((r) => !movedIds.has(r.id)).map((r) => r.id);
      const was = before.cards.filter((r) => ROW_BAND(r) === band && !movedIds.has(r.id)).map((r) => r.id);
      assert.deepEqual(after.slice(0, was.length), was, `seed ${s} ${band}: the before-order is kept`);
      // What follows are cards the cap cut before (the moved cards no longer take a place under it).
      for (const id of after.slice(was.length)) assert.ok(!beforeShown.has(id), `seed ${s} ${band}: card ${id}`);
    }
    for (const r of moved) {
      assert.ok(p.sections[placedBand(ROW_BAND(r), r.label)].some((x) => x.id === r.id), `seed ${s}: moved card ${r.id} in its placed section`);
      assert.deepEqual(p.extraOf(r), { badges: ["raised by you"] });
    }
    for (const rejects of [false, true]) {
      const ids = rendered(p, rejects);
      assert.equal(new Set(ids).size, ids.length, `seed ${s} rejects=${rejects}: an id twice`);
    }
    const movedRejects = rows.filter((r) => movedIds.has(r.id) && ROW_BAND(r) === "reject").length;
    assert.equal(p.split.rejectCount, before.rejectCount - movedRejects, `seed ${s}: reject count`);
    assert.equal(p.split.hitLimit, rows.length >= todayMod.T1_LIMIT);
    assert.equal(p.more_raised, t4.length > raiseMod.RAISED_EXTRA_CAP);
  }
  assert.ok(movedSeen > 500, `moved cards across the seeds: ${movedSeen}`);
});
