// The near-miss strip on portal Today ("Just below your line", grade ledger GL-C3) was removed (owner, 2026-12-02).
//  NM-R1 With NEAR_MISS unset, "off" or anything else, the <main> of /p/today and the list of prepared statements equal
//        the digests recorded on gl-raise-card's tip (43226b5), before the strip was ever added: no strip, no
//        "below your line" text and no shelf statement (g.score BETWEEN 40 AND ...).
//  NM-R2 The cards the strip listed stay reachable: the 14-day Today range lists each in Borderline (Latest on the
//        feed tabs: test/portal-feed.test.js FD-4; GET /v1/near-miss, the app's shelf, is unchanged: gl-near-miss.test.js).
// Synthetic fixtures only (ticker TST and TST* names injected as the universe, example.com hosts, syn_* sources).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addItem, addGrade } from "./helpers/d1.js";
import { loadWorkerModule, sessionEnv, sessionCookie, spyDb, ORIGIN, UA } from "./helpers/portal.js";

const { imp } = await loadWorkerModule();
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
const SHELF_TEXT = /below your line|Just below|card near|class="near"/i;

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

// The page: the range's own cards (raised, labelled, a reject, an undated lead,
// one waiting), and cards first seen before the range: unlabelled 40-69 cards (13 of
// them in the last 6 days, two more 9 and 10 days back) and every kind the shelf leaves out.
async function t6Fixture() {
  serial = 0;
  const env = sessionEnv({ DUP_FOLD: "off", LABEL_REMOVE: "off" }); // LABEL_REMOVE=off: the base's label reads; DUP_FOLD=off: the base's duplicate hide (the fold: test/dup-fold.test.js)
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

test("NM-R1: with NEAR_MISS unset, off or anything else, Today's body and prepared statements equal gl-raise-card's (no strip, no shelf statement)", async () => {
  const { env } = await t6Fixture();
  for (const v of [undefined, "off", "on", ""]) {
    const got = {};
    for (const path of T6_PATHS) {
      const spy = spyDb(env.DB);
      const r = await open({ ...(v === undefined ? env : { ...env, NEAR_MISS: v }), DB: spy }, path);
      assert.equal(r.status, 200, path);
      assert.doesNotMatch(r.text, SHELF_TEXT, `${path} NEAR_MISS=${v}`);
      assert.ok(!spy.seen.some((q) => /g\.score BETWEEN 40 AND/.test(q)), `${path}: no shelf statement`);
      got[path] = { main: sha(mainOf(r.text)), sql: sha(spy.seen.join("\n;\n")) };
    }
    assert.deepEqual(got, NM_T6, `NEAR_MISS=${v}`);
  }
  // Every range: no strip heading.
  for (const path of ["/p/today?range=24h", "/p/today?range=7d", "/p/today?range=14d"]) {
    const r = await open(env, path);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, SHELF_TEXT, path);
    assert.deepEqual(sections(r.text).map(([h]) => h).slice(-2), ["Coming up (7 days)", "Elsewhere"], path);
  }
});

test("NM-R2: the cards the strip listed stay reachable: Today's 14-day range lists each in Borderline", async () => {
  const { env, near } = await t6Fixture();
  const more = await open(env, "/p/today?range=14d");
  assert.equal(more.status, 200);
  const border = cardIds(section(more.text, "Borderline"));
  for (const id of near) assert.ok(border.includes(id), `card ${id} is in the 14-day Borderline list`);
});
