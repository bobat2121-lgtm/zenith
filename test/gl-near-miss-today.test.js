// Grade ledger lane C, GL-C3: the near-miss strip on portal Today ("Just below your
// line"). NM-T1 what the strip lists and where it sits; NM-T2 its label forms; NM-T3 a
// native Raise post and its effect; NM-T4 the "more" link; NM-T5 fail-open; NM-T6 the
// strip changes nothing else: with NEAR_MISS=off the <main> of /p/today and the list of
// prepared statements equal digests recorded on gl-raise-card's tip (43226b5), before any
// GL-C3 edit, and with the strip drawn, deleting it gives that same body.
// Synthetic fixtures only (ticker TST and TST* names injected as the universe,
// example.com hosts, syn_* sources).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addItem, addGrade } from "./helpers/d1.js";
import { loadWorkerModule, sessionEnv, sessionCookie, spyDb, pfetch, ORIGIN, UA } from "./helpers/portal.js";

const { worker, imp } = await loadWorkerModule();
const portalMod = await imp("portal.js");
const { MUTED_SQL } = await imp("tuning.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// A fixed, synthetic "now": a Wednesday, 12:00 ET (EDT).
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const ago = (ms, now = NOW) => new Date(now - ms).toISOString();
const sha = (s) => createHash("sha256").update(s).digest("hex");

async function open(env, path, { tickers = ["TST"], now = NOW } = {}) {
  const cookie = await sessionCookie(env, now);
  const req = new Request(`${ORIGIN}${path}`, { headers: { cookie, "user-agent": UA.desktop } });
  const res = await portalMod.portal(req, env, new URL(req.url), { tickers, muted: MUTED_SQL, feedback: () => null, now: () => now });
  return { status: res.status, text: await res.text() };
}
const mainOf = (text) => /<main>.*<\/main>/s.exec(text)[0];
function sections(text) {
  const main = /<main>(.*)<\/main>/s.exec(text)[1];
  return main.split("<h2>").slice(1).map((s) => [s.slice(0, s.indexOf("</h2>")), s.slice(s.indexOf("</h2>") + 5)]);
}
const section = (text, name) => sections(text).find(([h]) => h === name)?.[1] ?? null;
const cardIds = (fragment) => [...String(fragment || "").matchAll(/<article class="card" id="i(\d+)"/g)].map((m) => Number(m[1]));
const nearIds = (fragment) => [...String(fragment || "").matchAll(/<article class="card near" id="n(\d+)"/g)].map((m) => Number(m[1]));
const nearOf = (text, id) => new RegExp(`<article class="card near" id="n${id}">(.*?)</article>`, "s").exec(text)?.[1] ?? null;
const STRIP = "\n<h2>Just below your line</h2>";
// The page without the strip: from its heading up to the Elsewhere heading.
function withoutStrip(text) {
  const a = text.indexOf(STRIP);
  if (a < 0) return text;
  return text.slice(0, a) + text.slice(text.indexOf("\n<h2>Elsewhere</h2>", a));
}
const BADGE = '<span class="badge">raised by you</span>';

let serial = 0;
async function item(env, over = {}, grade = null, now = NOW) {
  const n = ++serial;
  const id = await addItem(env.DB, { ticker: "TST", source_key: "syn_a", title: `Synthetic item ${n}`, url: `https://example.com/n/${n}`,
    nm_rowid: 900_000 + n, nm_first_seen: ago(HOUR, now), published: ago(2 * HOUR, now), ...over });
  if (grade) await addGrade(env.DB, id, grade);
  return id;
}
const lbl = (env, id, label, at = ago(MIN), ticker = "TST") =>
  env.DB.db.prepare("INSERT INTO feedback (item_id, label, ticker, created_at) VALUES (?, ?, ?, ?)").run(id, label, ticker, at);
const held = (env, id) => env.DB.db.prepare("UPDATE items SET admit = 'seed_window', released_at = NULL WHERE id = ?").run(id);
const skip = (env, id) => env.DB.db.prepare("UPDATE items SET state = 'skipped', skip_reason = 'synthetic' WHERE id = ?").run(id);
const mute = (env, key) => env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES (?, 'mute', ?)").run(key, ago(DAY));
const off = (env) => ({ ...env, NEAR_MISS: "off" });

// The NM-T6 page: the range's own cards (raised, labelled, a reject, an undated lead,
// one waiting), and cards first seen before the range: unlabelled 40-69 cards (13 of
// them in the last 6 days, two more 9 and 10 days back) and every kind the shelf leaves out.
async function t6Fixture() {
  serial = 0;
  const env = sessionEnv({ DUP_FOLD: "off" }); // DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
  mute(env, "syn_m");
  const rej = await item(env, {}, { score: 20 });
  await item(env, {}, { score: 15 });
  const border = await item(env, {}, { score: 55 });
  await item(env, {}, { score: 75 });
  await item(env, { published: null }, { score: 92 });
  await item(env);
  lbl(env, rej, "medium");
  lbl(env, border, "high");
  const near = [];
  for (let k = 0; k < 13; k++) near.push(await item(env, { nm_first_seen: ago(DAY + k * 9 * HOUR) }, { score: [45, 60, 69, 52][k % 4] }));
  near.push(await item(env, { nm_first_seen: ago(9 * DAY) }, { score: 64 }));
  near.push(await item(env, { nm_first_seen: ago(10 * DAY) }, { score: 41 }));
  const left = {};
  left.s70 = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 70 });
  left.s39 = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 39 });
  left.low = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 50 }); lbl(env, left.low, "low", ago(DAY));
  left.raised = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 50 }); lbl(env, left.raised, "medium", ago(DAY));
  left.muted = await item(env, { nm_first_seen: ago(2 * DAY), source_key: "syn_m" }, { score: 50 });
  left.skipped = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 50 }); skip(env, left.skipped);
  left.held = await item(env, { nm_first_seen: ago(2 * DAY) }, { score: 50 }); held(env, left.held);
  left.outside = await item(env, { nm_first_seen: ago(2 * DAY), ticker: "TSTX" }, { score: 50 });
  left.old = await item(env, { nm_first_seen: ago(15 * DAY) }, { score: 50 });
  left.ungraded = await item(env, { nm_first_seen: ago(2 * DAY) });
  return { env, near, left };
}

const T6_PATHS = ["/p/today", "/p/today?range=7d&rejects=1"];
// Recorded on 43226b5 (gl-raise-card's tip, the base of this PR) before any GL-C3 edit:
// the SHA-256 of <main> and of the prepared statements (joined by "\n;\n") for the NM-T6 fixture.
const NM_T6 = {
  "/p/today": { main: "0378257442ccd2b85e09b7ab79e767c236ed318cdba713fb6a8d23058f85d352", sql: "fa6e80d13b9bf5a5c9cee5e31e7b595f01160203344fe37bd6bf07ee0218d296" },
  "/p/today?range=7d&rejects=1": { main: "b27f3fb3f63b7a60eeb6a8fe1863057ea7df4635fc4f1bca7a4134c3313756f7", sql: "fa6e80d13b9bf5a5c9cee5e31e7b595f01160203344fe37bd6bf07ee0218d296" },
};

test("NM-T6: NEAR_MISS=off: the body and the prepared statements equal gl-raise-card's (digests recorded on its tip)", async () => {
  const { env } = await t6Fixture();
  const got = {};
  for (const path of T6_PATHS) {
    const spy = spyDb(env.DB);
    const r = await open(off({ ...env, DB: spy }), path);
    assert.equal(r.status, 200, path);
    got[path] = { main: sha(mainOf(r.text)), sql: sha(spy.seen.join("\n;\n")) };
  }
  if (process.env.NM_T6_RECORD) console.log(JSON.stringify(got, null, 1));
  assert.deepEqual(got, NM_T6);
});

test("NM-T1: the strip lists unlabelled 40-69 cards first seen before the range (14 days back), newest first, 12 at most, between Coming up and Elsewhere", async () => {
  const { env, near, left } = await t6Fixture();
  const own = await item(env, {}, { score: 50 }); // the range's own unlabelled Borderline card
  const r = await open(env, "/p/today");
  assert.equal(r.status, 200);
  const heads = sections(r.text).map(([h]) => h);
  assert.deepEqual(heads.slice(-3), ["Coming up (7 days)", "Just below your line", "Elsewhere"]);
  const strip = section(r.text, "Just below your line");
  assert.match(strip, /^\n<p class="meta">Graded 40-69 in the last 14 days, not labelled, older than this range\. Newest first\.<\/p>\n/);
  assert.deepEqual(nearIds(strip), near.slice(0, 12), "newest first, 12 at most");
  assert.match(strip, /More below your line: <a href="\/p\/today\?range=14d">Borderline cards of the last 14 days \(first 150 cards\)<\/a>/);
  for (const id of [...Object.values(left), own]) assert.ok(!nearIds(r.text).includes(id), `item ${id} is not in the strip`);
  assert.ok(cardIds(section(r.text, "Borderline")).includes(own), "the range's own card stays in its section");
  assert.deepEqual(cardIds(r.text), cardIds((await open(off(env), "/p/today")).text), "the same cards, the strip aside");
  // A 7-day range: the 7 days before it; two cards, no "more" line.
  const w = await open(env, "/p/today?range=7d");
  assert.deepEqual(nearIds(section(w.text, "Just below your line")), near.slice(13));
  assert.doesNotMatch(w.text, /More below your line/);
  for (const id of near.slice(0, 13)) assert.ok(cardIds(w.text).includes(id), `card ${id} is in the 7-day range itself`);
  // 14 days: no strip; nothing to show: no strip.
  assert.equal(section((await open(env, "/p/today?range=14d")).text, "Just below your line"), null);
  assert.equal(section((await open(sessionEnv(), "/p/today")).text, "Just below your line"), null);
});

test("NM-T2: each strip form posts label medium to /p/api/feedback on the grade's ticker and returns to the same Today range; a hostile title is escaped", async () => {
  const { env, near } = await t6Fixture();
  const evil = await item(env, { nm_first_seen: ago(9 * DAY + HOUR), title: '<script>alert("x")</script>', url: "javascript:alert(1)" }, { score: 50, why: '"><img src=x>' });
  for (const [path, ret, ids] of [["/p/today", "/p/today?range=today", near.slice(0, 12)],
    ["/p/today?range=7d&rejects=1", "/p/today?range=7d&amp;rejects=1", [near[13], evil, near[14]]]]) {
    const r = await open(env, path);
    assert.deepEqual(nearIds(r.text), ids, path);
    for (const id of ids) {
      const c = nearOf(r.text, id);
      assert.match(c, new RegExp(`<form class="lbl" method="post" action="/p/api/feedback" data-endpoint="/p/api/feedback" data-item="${id}" data-ticker="TST">`));
      assert.equal([...c.matchAll(/<button /g)].length, 2, "the disabled placeholder and Raise");
      assert.match(c, /<button type="submit" class="nodefault" disabled hidden tabindex="-1" aria-hidden="true"><\/button>/);
      assert.match(c, /<div class="btns"><button type="submit" name="label" value="medium">Raise<\/button><\/div>/);
      assert.match(c, new RegExp(`<input type="hidden" name="item_id" value="${id}"><input type="hidden" name="ticker" value="TST">`));
      assert.ok(c.includes(`<input type="hidden" name="return" value="${ret}"><input type="hidden" name="note" value="">`), `${path}: the return path`);
      assert.match(c, /<a class="tk" href="\/p\/c\/TST">TST<\/a><span class="score">\d+<\/span><span class="band">borderline<\/span>/);
      assert.match(c, /<p class="status" aria-live="polite"><\/p>/);
    }
  }
  const c = nearOf((await open(env, "/p/today?range=7d")).text, evil);
  assert.ok(c.includes("<h3>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</h3>"), "the title is text, and no link for a javascript: URL");
  assert.ok(c.includes('<p class="why">&quot;&gt;&lt;img src=x&gt;</p>'));
  assert.doesNotMatch(c, /<script|<img/);
});

test("NM-T3: a native Raise post answers 303 to the return path; the card then sits in Digest with the badge and leaves the strip; a cross-origin post is 403", async () => {
  const now = Date.now();
  const env = sessionEnv();
  const id = await item(env, { nm_first_seen: ago(2 * DAY, now) }, { score: 50 }, now);
  const before = await open(env, "/p/today", { now });
  assert.deepEqual(nearIds(before.text), [id]);
  const cookie = await sessionCookie(env, now);
  const count = () => env.DB.db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n;
  const form = { item_id: id, label: "medium", ticker: "TST", return: "/p/today?range=today" };
  const cross = await pfetch(worker, env, "/p/api/feedback", { method: "POST", cookie, origin: "https://evil.example.com", form });
  assert.equal(cross.status, 403);
  assert.equal(count(), 0);
  const r = await pfetch(worker, env, "/p/api/feedback", { method: "POST", cookie, origin: ORIGIN, form });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/p/today?range=today");
  assert.equal(count(), 1);
  // A 24-hour range holds the label's time whatever the clock (range=today would not, just after midnight ET).
  const after = await open(env, "/p/today?range=24h", { now: now + MIN });
  assert.deepEqual(cardIds(section(after.text, "Digest")), [id]);
  assert.ok(new RegExp(`<article class="card" id="i${id}">.*?${BADGE}`, "s").test(after.text), "raised by you");
  assert.equal(section(after.text, "Just below your line"), null, "off the strip");
});

test("NM-T4: the \"more\" link goes to a portal ROUTES path, and that page lists every strip card in Borderline", async () => {
  const { env } = await t6Fixture();
  const r = await open(env, "/p/today");
  const href = /More below your line: <a href="([^"]+)">/.exec(r.text)[1];
  assert.equal(href, "/p/today?range=14d");
  const u = new URL(href, ORIGIN);
  assert.ok(portalMod.ROUTES.some((x) => x.method === "GET" && x.path === u.pathname && x.view), u.pathname);
  const more = await open(env, href);
  assert.equal(more.status, 200);
  const border = cardIds(section(more.text, "Borderline"));
  for (const id of nearIds(r.text)) assert.ok(border.includes(id), `strip card ${id} is in the 14-day Borderline list`);
});

// A DB whose shelf statement fails, at prepare or at all().
function failShelf(db, where) {
  return { db: db.db, exec: (s) => db.exec(s), batch: (s) => db.batch(s),
    prepare(sql) {
      if (!/g\.score BETWEEN 40 AND/.test(sql)) return db.prepare(sql);
      if (where === "prepare") throw new Error("synthetic D1 failure");
      return { bind: () => ({ all: async () => { throw new Error("synthetic D1 failure"); } }) };
    } };
}

test("NM-T5: fail-open: the shelf statement throws: 200, no strip, the same page as NEAR_MISS=off", async () => {
  const { env } = await t6Fixture();
  const warn = mock.method(console, "warn", () => {});
  try {
    for (const path of T6_PATHS) {
      const offMain = mainOf((await open(off(env), path)).text);
      for (const where of ["prepare", "all"]) {
        const r = await open({ ...env, DB: failShelf(env.DB, where) }, path);
        assert.equal(r.status, 200, `${path} ${where}`);
        assert.equal(section(r.text, "Just below your line"), null);
        assert.equal(mainOf(r.text), offMain, `${path} ${where}`);
      }
    }
  } finally {
    warn.mock.restore();
  }
});

test("NM-T6: the strip changes nothing else: deleting it from <main> gives gl-raise-card's body byte for byte; one more statement, before the view counter", async () => {
  const { env } = await t6Fixture();
  for (const path of T6_PATHS) {
    const spy = spyDb(env.DB);
    const r = await open({ ...env, DB: spy }, path);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes(STRIP), `${path}: the strip is drawn`);
    assert.ok(nearIds(r.text).length > 0);
    assert.equal(sha(mainOf(withoutStrip(r.text))), NM_T6[path].main, path);
    const offSpy = spyDb(env.DB);
    await open(off({ ...env, DB: offSpy }), path);
    assert.equal(spy.seen.length, offSpy.seen.length + 1);
    assert.match(spy.seen[4], /^SELECT \/\* gl-c \*\/ i\.id AS item_id/);
    assert.match(spy.seen[4], /g\.score BETWEEN 40 AND/);
    assert.deepEqual(spy.seen.filter((_, k) => k !== 4), offSpy.seen, `${path}: every other statement as before`);
  }
});
