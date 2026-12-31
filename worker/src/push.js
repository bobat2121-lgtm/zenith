// Phone alerts (web push): the stage that decides and sends them. Imported only by index.js (P13).
// Shipped off: pushTick returns { status: "off" } with no statement and no network call unless PUSH_ENABLED is "1" and
// the VAPID key pair is set and matches (pushReady: env and WebCrypto only).
//
// Four categories, chosen per device (push-rules.js CATEGORIES): Coverage For You, Coverage Latest, Auxiliary For You,
// Auxiliary Latest. An item alerts when it first shows on that list, as the portal shows it: the feed itself is asked,
// restricted to candidate ids (the feeds' onlyIds option), so no For You or Latest rule is written twice.
//   candidates  an arrival (a new row, not skipped or held), a release of a held row, or a grade (the graded item, and on
//               Latest the other items of its story: a grade can bring a card out from behind the wide-net row);
//   decide      one row per (category, item) in push_alerts, UNIQUE: stale when not fresh (push-rules.js freshFor), folded
//               when its story already alerted in that category, else pending with its notification text;
//   send        each pending alert to every live device whose choice for that category is on and that subscribed before
//               the alert was made; one push_alert_sends row per (alert, device) is the claim, so a device gets an alert
//               once. 404/410 revoke the device; 429, 5xx and timeouts retry at +1, +5 minutes (3 attempts).
//   tests       queued test notifications, each to its own person's devices.
// A sixth choice, ops_alarm, has no feed and no candidates: ops-alert.js writes its rows and sends them (scope ops), and a
// tick's own sweep sends one it meets first. It exists only while OPS_TOKEN is set. grader-silent.js does the same with
// grader_silent, which is no choice: it goes to every device with any of the four on, as ask_done does.
// Callable from the cron's full and minute ticks (index.js ARRIVALS and GRADED hooks: right after each ingest, scope
// coverage or aux, and once more at the end of the tick, scope all) and from the grade-submit requests (GRADED, scope
// coverage-graded or aux-graded, through ctx.waitUntil), every minute and at once:
// cursors only move forward (after the candidates are written), a category's decisions take a short lease in meta, an
// alert's sending takes a lease on its row (renewed while it sends), and every send needs its own claim. Leases and claims
// are stamped with the run's clock (wall time; `now` is the run's reference time for freshness and the cursors), so a run
// that started late never mistakes another run's live lease or claim for an abandoned one.
// Runaway guards only (push-rules.js): nothing narrows what reaches the owner.
// No backlog: the first run, or a gap over PUSH_RESUME_MINUTES, starts from now, and an alert not finished within
// PUSH_SEND_MAX_MINUTES of its decision is never sent. A Latest category that no device wanted, then is turned on, only
// alerts items that arrive from then on (push_want_<category> in meta: the arrival cursor when it was turned on), so a
// grade never sends "New" for an item that was already on Latest.
// Logs (written by the caller) carry counts only (and the push service's reason codes, counts.reasons): never an item,
// a title, an endpoint, a key or a JWT.
import { pushOn, allowedEndpoint, PUSH_SUBS_PER_ACTOR, OPS_ALARM, ASK_DONE, GRADER_SILENT, silentTopic } from "./push-routes.js";
import { sendPush, vapidKeysMatch, validSubject } from "./webpush.js";
import { feedQuery } from "./portal-feed.js";
import {
  CATEGORIES, PUSH_DEFAULTS, prefsOf, freshFor, alertPayload, storyIds, topicOf, PUSH_DEVICE_DAILY_GUARD, PUSH_SENDS_PER_RUN,
  PUSH_IDS_PER_CALL, PUSH_WATCH_MINUTES, PUSH_RESUME_MINUTES, PUSH_SEND_MAX_MINUTES, RETRY_MINUTES, MAX_ATTEMPTS, SHOW_SCORE,
} from "./push-rules.js";

export { PUSH_FRESH_HOURS, PUSH_MAX_LAG_HOURS } from "./push-rules.js";
export const PUSH_TESTS_PER_TICK = 3;
export const PUSH_TEST_MAX_AGE_MINUTES = 60;
export const SCOPES = Object.freeze(["coverage", "aux", "coverage-graded", "aux-graded", "tests", "ops", "all"]);
const SCAN_LIMIT = 500;
const RELEASE_LIMIT = 200;
const DUE_LIMIT = 50;
const DEVICES_MAX = 250;
const LEASE_MS = 120_000;          // an alert's send lease (renewed while it sends), and when a claimed send counts as abandoned
const RENEW_MS = 30_000;           // a sending run renews its alert lease when it is older than this
const DECIDE_LEASE_MS = 60_000;    // a category's decide lease
const TEST_CLAIM_MS = 600_000;
const STORY_DAYS = 7;
const MIN = 60_000;
const DAY = 86_400_000;

const PIPES = {
  coverage: { items: "items", grades: "grades", c: "c" },
  aux: { items: "aux_items", grades: "aux_grades", c: "a" },
};
const CURSOR_KEYS = ["push_c_item", "push_a_item", "push_c_grade", "push_a_grade", "push_c_rel", "push_a_rel", "push_seen_at"];
// A Latest category's mark: the arrival cursor when a device first wanted it ('' while none does).
const MARK = { coverage: "push_want_coverage_latest", aux: "push_want_aux_latest" };
const MARK_KEYS = Object.values(MARK);

const iso = (ms) => new Date(ms).toISOString();
const utcDayStart = (ms) => `${iso(ms).slice(0, 10)}T00:00:00.000Z`;
const ok2xx = (s) => s >= 200 && s < 300;
const gone = (s) => s === 404 || s === 410;
const transient = (s) => s === 0 || s === 429 || (s >= 500 && s < 600);
const token = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
// A released-row cursor: "<released_at>|<id, 19 digits>", so it compares as text in (released_at, id) order.
const relKey = (at, id) => `${at}|${String(Math.max(0, Number(id) || 0)).padStart(19, "0")}`;
const relParts = (v) => { const [at = "", id = "0"] = String(v || "").split("|"); return { at, id: Number(id) || 0 }; };

// SQL (named for the plan tests).
export const SQL = {
  cursors: `SELECT key, value FROM meta WHERE key IN (${[...CURSOR_KEYS, ...MARK_KEYS].map((k) => `'${k}'`).join(", ")})`,
  maxIds: "SELECT (SELECT MAX(id) FROM items) AS ci, (SELECT MAX(id) FROM aux_items) AS ai, (SELECT MAX(id) FROM grades) AS cg, (SELECT MAX(id) FROM aux_grades) AS ag",
  // Writes only when the value changes (a run with no device rewrites nothing that stayed the same).
  setCursor: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value IS NOT excluded.value",
  // A time-like cursor (the release cursor, push_seen_at): moved only when it is older than ?3 (at most once a minute).
  setOlder: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value < ?3",
  markSet: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value = ''",
  markRead: "SELECT value FROM meta WHERE key = ?",
  advanceInt: "UPDATE meta SET value = ?1 WHERE key = ?2 AND CAST(value AS INTEGER) < CAST(?1 AS INTEGER)",
  advanceText: "UPDATE meta SET value = ?1 WHERE key = ?2 AND value < ?1",
  seen: "UPDATE meta SET value = ?1 WHERE key = 'push_seen_at' AND value < ?2",
  devices: `SELECT s.id, s.created_at, p.category, p.enabled FROM push_subs s LEFT JOIN push_prefs p ON p.sub_id = s.id
    WHERE s.universe_id = 'u1' AND s.revoked_at IS NULL ORDER BY s.id LIMIT ${DEVICES_MAX * 6}`,
  arrivals: (t) => `SELECT id, state, admit, released_at FROM ${t} WHERE id > ? ORDER BY id LIMIT ${SCAN_LIMIT}`,
  released: (t) => `SELECT id, released_at FROM ${t} WHERE admit IS NOT NULL AND released_at IS NOT NULL AND (released_at > ?1 OR (released_at = ?1 AND id > ?2))
    ORDER BY released_at, id LIMIT ${RELEASE_LIMIT}`,
  graded: (g) => `SELECT id, item_id, dup_of FROM ${g} WHERE id > ? ORDER BY id LIMIT ${SCAN_LIMIT}`,
  siblings: (t) => `SELECT s.id FROM ${t} x JOIN ${t} s ON s.story_key = x.story_key AND s.id != x.id
    WHERE x.id IN (SELECT value FROM json_each(?1)) AND x.story_key IS NOT NULL AND s.nm_first_seen >= ?2 LIMIT 200`,
  watch: `INSERT INTO push_watch (universe_id, category, item_id, until_at, added_at)
    SELECT 'u1', ?1, value, ?2, ?3 FROM json_each(?4)
     WHERE NOT EXISTS (SELECT 1 FROM push_alerts a WHERE a.universe_id = 'u1' AND a.category = ?1 AND a.item_id = value)
    ON CONFLICT (universe_id, category, item_id) DO UPDATE SET until_at = MAX(push_watch.until_at, excluded.until_at), added_at = excluded.added_at`,
  decideLease: "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value < ?3",
  decideFree: "UPDATE meta SET value = '' WHERE key = ?1 AND value = ?2",
  watched: `SELECT w.item_id FROM push_watch w WHERE w.universe_id = 'u1' AND w.category = ?1 AND w.until_at >= ?2
     AND NOT EXISTS (SELECT 1 FROM push_alerts a WHERE a.universe_id = 'u1' AND a.category = ?1 AND a.item_id = w.item_id)
    ORDER BY w.until_at LIMIT ${PUSH_IDS_PER_CALL}`,
  unwatch: "DELETE FROM push_watch WHERE universe_id = 'u1' AND category = ?1 AND item_id IN (SELECT value FROM json_each(?2)) AND added_at <= ?3",
  // A story is taken only by an alert that is reaching (or reached) a phone: a failed, held, stale or 'none' one never
  // silences a later copy.
  story: `SELECT a.id FROM push_alerts a WHERE a.universe_id = 'u1' AND a.category = ?1 AND a.status IN ('pending','partial','sent') AND a.created_at >= ?2
     AND (a.item_id IN (SELECT value FROM json_each(?3))
          OR EXISTS (SELECT 1 FROM json_each(a.story_ids) j WHERE j.value IN (SELECT value FROM json_each(?3))))
    ORDER BY a.id LIMIT 1`,
  // At send time: a story-mate already sent (this one folds), or an older story-mate being sent right now by another run
  // (this one waits for the next run; the older one never waits for a newer one, so two never wait for each other).
  storySent: `SELECT a.id, a.status FROM push_alerts a WHERE a.universe_id = 'u1' AND a.category = ?1 AND a.id != ?2 AND a.created_at >= ?3
     AND (a.status IN ('sent','partial') OR (a.status = 'pending' AND a.id < ?2 AND a.lease IS NOT NULL AND a.next_at > ?5))
     AND (a.item_id IN (SELECT value FROM json_each(?4))
          OR EXISTS (SELECT 1 FROM json_each(a.story_ids) j WHERE j.value IN (SELECT value FROM json_each(?4))))
    ORDER BY a.status = 'pending', a.id LIMIT 1`,
  insertAlert: `INSERT INTO push_alerts (universe_id, category, item_id, status, grade_id, score, band, story_ids, story_of, payload, payload_score,
      attempts, next_at, created_at) VALUES ('u1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT (universe_id, category, item_id) DO NOTHING`,
  due: `SELECT id, category, item_id, story_ids, payload, payload_score, attempts, created_at FROM push_alerts
    WHERE status IN ('pending','partial') AND next_at <= ?1 AND created_at >= ?2 ORDER BY next_at, id LIMIT ${DUE_LIMIT}`,
  // Scope ops: the alarms about Zenith itself, and that grading stopped or is back, and nothing else.
  dueOps: `SELECT id, category, item_id, story_ids, payload, payload_score, attempts, created_at FROM push_alerts
    WHERE status IN ('pending','partial') AND next_at <= ?1 AND created_at >= ?2 AND category IN ('${OPS_ALARM}', '${GRADER_SILENT}') ORDER BY next_at, id LIMIT ${DUE_LIMIT}`,
  lease: "UPDATE push_alerts SET lease = ?1, next_at = ?2 WHERE id = ?3 AND status IN ('pending','partial') AND next_at <= ?4",
  renew: "UPDATE push_alerts SET next_at = ?1 WHERE id = ?2 AND lease = ?3",
  // Alerts decided before ?1 and still not finished are never sent: 'sent' when a device already got them, else 'stale'.
  // A live lease (another run sending it now) is left alone.
  expire: `UPDATE push_alerts SET status = CASE WHEN EXISTS (SELECT 1 FROM push_alert_sends s WHERE s.alert_id = push_alerts.id
      AND s.status BETWEEN 200 AND 299) THEN 'sent' ELSE 'stale' END, next_at = NULL, lease = NULL
    WHERE status IN ('pending','partial') AND created_at < ?1 AND (lease IS NULL OR next_at <= ?2)`,
  // An alert that reached no phone (failed, held or none) hands its story to the newest copy folded under it.
  revive: `UPDATE push_alerts SET status = 'pending', story_of = NULL, next_at = ?1, attempts = 0, lease = NULL
    WHERE id = (SELECT id FROM push_alerts WHERE story_of = ?2 AND status = 'folded' AND payload IS NOT NULL AND created_at >= ?3
      ORDER BY id DESC LIMIT 1)`,
  free: "UPDATE push_alerts SET lease = NULL, next_at = ?1 WHERE id = ?2 AND lease = ?3",
  fold: "UPDATE push_alerts SET status = 'folded', story_of = ?1, next_at = NULL, lease = NULL WHERE id = ?2 AND lease = ?3",
  finish: "UPDATE push_alerts SET status = ?1, attempts = ?2, next_at = ?3, sent_at = ?4, lease = NULL WHERE id = ?5 AND lease = ?6",
  dayCounts: "SELECT sub_id, COUNT(*) AS n FROM push_alert_sends WHERE at >= ? AND held IS NULL GROUP BY sub_id LIMIT 1000",
  subs: (ids) => `SELECT id, endpoint, p256dh, auth FROM push_subs WHERE id IN (${ids.map(() => "?").join(", ")}) AND revoked_at IS NULL`,
  claim: "INSERT INTO push_alert_sends (alert_id, sub_id, status, attempts, at) VALUES (?, ?, NULL, 0, ?) ON CONFLICT (alert_id, sub_id) DO NOTHING",
  sendRow: "SELECT status, attempts, at, held FROM push_alert_sends WHERE alert_id = ? AND sub_id = ?",
  reclaim: `UPDATE push_alert_sends SET status = NULL, at = ?1 WHERE alert_id = ?2 AND sub_id = ?3 AND status IS ?4 AND at = ?5 AND held IS NULL
     AND attempts < ${MAX_ATTEMPTS}`,
  hold: "UPDATE push_alert_sends SET status = -2, held = 'guard', at = ? WHERE alert_id = ? AND sub_id = ?",
  sent: "UPDATE push_alert_sends SET status = ?, attempts = attempts + 1, at = ? WHERE alert_id = ? AND sub_id = ?",
  sendsOf: "SELECT sub_id, status, attempts, held FROM push_alert_sends WHERE alert_id = ? LIMIT 1000",
  tests: `SELECT id, actor, created_at, sent_at FROM push_tests WHERE status = 'pending' ORDER BY id LIMIT ${PUSH_TESTS_PER_TICK}`,
  testFail: "UPDATE push_tests SET status = 'failed', sent_at = NULL WHERE id = ? AND status = 'pending'",
  testClaim: "UPDATE push_tests SET sent_at = ? WHERE id = ? AND status = 'pending' AND sent_at IS NULL",
  testDone: "UPDATE push_tests SET status = ?, sent_at = ? WHERE id = ?",
  actorSubs: `SELECT id, endpoint, p256dh, auth FROM push_subs WHERE universe_id = 'u1' AND actor = ? AND revoked_at IS NULL
    ORDER BY id LIMIT ${PUSH_SUBS_PER_ACTOR}`,
  cleanup: "DELETE FROM push_watch WHERE until_at < ?",
};

// The raw topic and the notification tag of an alarm about Zenith itself: never an item's ("c12", "a12"). The Topic
// header carries it encoded (webpush.js pushTopic).
export const opsTopic = (id) => `ops${Number(id)}`;

// The tick-side switch: pushOn, a matching private key and a subject. No statement, no network.
export async function pushReady(env) {
  if (!pushOn(env)) return false;
  if (!validSubject(env.VAPID_SUBJECT)) return false;
  return vapidKeysMatch(env);
}

export const TEST_PAYLOAD = Object.freeze({ v: 2, title: "Zenith test", body: "Alerts work on this device", url: "/p/alerts" });

// One send to one subscription, with its bookkeeping. -> the HTTP status (0 = none, -1 = refused endpoint).
// The push service's reason code for a refusal (webpush.js sendPush) is counted in counts.reasons, by code.
async function sendOne(env, sub, payload, { fetchImpl, now, topic, counts }) {
  // An endpoint that no longer passes the allow-list (edited in place) is never sent to.
  if (!allowedEndpoint(sub.endpoint)) {
    await env.DB.prepare("UPDATE push_subs SET last_status = 0, fail_count = fail_count + 1 WHERE id = ?").bind(sub.id).run();
    return -1;
  }
  const { status, reason } = await sendPush(sub, payload, env, { fetchImpl, now, topic });
  if (reason) counts.reasons[reason] = (Object.hasOwn(counts.reasons, reason) ? counts.reasons[reason] : 0) + 1;
  const t = iso(now);
  if (ok2xx(status)) {
    await env.DB.prepare("UPDATE push_subs SET last_ok_at = ?, last_status = ?, fail_count = 0 WHERE id = ?").bind(t, status, sub.id).run();
  } else if (gone(status)) {
    await env.DB.prepare("UPDATE push_subs SET last_status = ?, revoked_at = ?, revoked_why = ? WHERE id = ? AND revoked_at IS NULL")
      .bind(status, t, status === 404 ? "gone_404" : "gone_410", sub.id).run();
    counts.revoked++;
  } else {
    await env.DB.prepare("UPDATE push_subs SET last_status = ?, fail_count = fail_count + 1 WHERE id = ?").bind(status, sub.id).run();
  }
  return status;
}

const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
const run = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).run())?.meta?.changes ?? 0;

// Every cursor to "now": the newest ids and the release time, and no Latest mark (the next run with a device sets it).
// A value that did not change is not rewritten, and the time-like ones move at most once a minute.
async function startCursors(env, at) {
  const m = (await env.DB.prepare(SQL.maxIds).first()) || {};
  const t = iso(at), older = iso(at - MIN);
  for (const [k, v] of [["push_c_item", m.ci], ["push_a_item", m.ai], ["push_c_grade", m.cg], ["push_a_grade", m.ag]]) await run(env, SQL.setCursor, k, String(Number(v) || 0));
  for (const k of MARK_KEYS) await run(env, SQL.setCursor, k, "");
  for (const k of ["push_c_rel", "push_a_rel"]) await run(env, SQL.setOlder, k, relKey(t, 0), relKey(older, 0));
  await run(env, SQL.setOlder, "push_seen_at", t, older);
}

// The live devices and their choices.
async function loadDevices(env) {
  const rows = await all(env, SQL.devices);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.id)) by.set(r.id, { id: r.id, created_at: r.created_at, rows: [] });
    if (r.category) by.get(r.id).rows.push(r);
  }
  return [...by.values()].slice(0, DEVICES_MAX).map((d) => ({ id: d.id, created_at: d.created_at, prefs: prefsOf(d.rows, env) }));
}

// The Latest marks: set to the arrival cursor this run started from when a device first wants the category, cleared when
// none does (writes only on a change). -> { coverage, aux }: the mark, or null while not wanted.
async function latestMarks(env, cur, wanted) {
  const out = {};
  for (const [p, key] of Object.entries(MARK)) {
    const on = wanted.has(`${p}_latest`);
    const have = cur[key] == null ? "" : String(cur[key]);
    if (!on) {
      if (have !== "") await run(env, SQL.setCursor, key, "");
      out[p] = null;
      continue;
    }
    if (have !== "") { out[p] = Number(have) || 0; continue; }
    await run(env, SQL.markSet, key, String(Number(cur[`push_${PIPES[p].c}_item`]) || 0));
    out[p] = Number((await env.DB.prepare(SQL.markRead).bind(key).first())?.value) || 0;
  }
  return out;
}

// Step 3: candidates from arrivals, releases and grades, into push_watch for the categories some device wants. The
// cursors move only after the candidates are written, so a run that stops in between repeats them (harmless: the watch is
// an upsert and an item with an alert row is never watched again) instead of losing them.
async function scan(env, pipeline, kinds, cur, wanted, marks, at, counts) {
  const P = PIPES[pipeline];
  const latest = [], foryou = [];
  const advance = [];
  if (kinds.arrivals) {
    const key = `push_${P.c}_item`;
    const rows = await all(env, SQL.arrivals(P.items), Number(cur[key]) || 0);
    for (const r of rows) if (r.state !== "skipped" && !(r.admit != null && r.released_at == null)) latest.push(r.id);
    if (rows.length) advance.push([SQL.advanceInt, String(rows[rows.length - 1].id), key]);
  }
  if (kinds.released) {
    const key = `push_${P.c}_rel`;
    const c = relParts(cur[key]);
    const rows = await all(env, SQL.released(P.items), c.at, c.id);
    for (const r of rows) latest.push(r.id);
    if (rows.length) { const last = rows[rows.length - 1]; advance.push([SQL.advanceText, relKey(last.released_at, last.id), key]); }
  }
  if (kinds.graded) {
    const key = `push_${P.c}_grade`;
    const rows = await all(env, SQL.graded(P.grades), Number(cur[key]) || 0);
    const items = [...new Set(rows.map((r) => Number(r.item_id)))];
    foryou.push(...items);
    // Latest from a grade: a grade can bring a card out from behind the wide-net row (a low wide-net card kept by a copy
    // graded 40+), and a duplicate's original may change its card, so those items are asked too, but only items that
    // arrived after the category was wanted (the mark): one that arrived before it was already on Latest, or was asked
    // then, and is never "New" now.
    const mark = marks[pipeline];
    if (mark != null) {
      const after = (id) => id > mark;
      const late = [...items];
      for (const r of rows) { const d = Number(r.dup_of); if (Number.isSafeInteger(d) && d > 0) late.push(d); }
      for (let i = 0; i < items.length; i += 100) {
        const sib = await all(env, SQL.siblings(P.items), JSON.stringify(items.slice(i, i + 100)), iso(at - STORY_DAYS * DAY));
        late.push(...sib.map((r) => Number(r.id)));
      }
      latest.push(...late.filter(after));
    }
    if (rows.length) advance.push([SQL.advanceInt, String(rows[rows.length - 1].id), key]);
  }
  const until = iso(at + PUSH_WATCH_MINUTES * MIN);
  const stamp = new Date().toISOString();
  for (const [cat, ids] of [[`${pipeline}_latest`, latest], [`${pipeline}_foryou`, foryou]]) {
    const uniq = [...new Set(ids)];
    if (!uniq.length || !wanted.has(cat)) continue;
    await run(env, SQL.watch, cat, until, stamp, JSON.stringify(uniq));
    counts.watched += uniq.length;
  }
  for (const [sql, v, key] of advance) await run(env, sql, v, key);
}

async function readCards(res) {
  if (!res || typeof res.json !== "function" || !res.ok) return null;
  const j = await res.json();
  return j && Array.isArray(j.items) ? j.items : null;
}

// Step 4: ask the feed about one category's candidates and decide each card that came back. The lease is taken only
// when there is something to decide.
async function decide(env, deps, cat, now, clock, counts) {
  if (!(await all(env, SQL.watched, cat.key, iso(clock()))).length) return;
  const leaseKey = `push_decide_${cat.key}`;
  const mine = `${iso(clock())}|${token()}`;
  if ((await run(env, SQL.decideLease, leaseKey, mine, iso(clock() - DECIDE_LEASE_MS))) !== 1) { counts.decide_busy++; return; }
  try {
    const ids = (await all(env, SQL.watched, cat.key, iso(clock()))).map((r) => Number(r.item_id));
    if (!ids.length) return;
    const feed = deps?.feeds?.[cat.pipeline];
    const readAt = new Date().toISOString();
    let cards = null;
    try { cards = typeof feed === "function" ? await readCards(await feed(feedQuery({ mode: cat.mode, limit: 200 }), { onlyIds: ids })) : null; }
    catch { cards = null; }
    if (!cards) { counts.feed_failed++; return; }
    const set = new Set(ids);
    for (const card of cards) {
      const id = Number(card?.item_id);
      if (!set.has(id)) continue;
      set.delete(id);
      const t = iso(clock());
      const story = storyIds(card);
      const g = cat.mode === "foryou" ? [card.grade_id ?? null, card.score ?? null, card.band ?? null] : [null, null, null];
      let status = "pending", storyOf = null, payload = null, scored = null;
      if (!freshFor(cat.mode, card, now)) status = "stale";
      else {
        const hit = await env.DB.prepare(SQL.story).bind(cat.key, iso(clock() - STORY_DAYS * DAY), JSON.stringify([id, ...story])).first();
        if (hit) { status = "folded"; storyOf = hit.id; }
        // A folded alert keeps its text too: if the alert it folds under never reaches a phone, it is sent instead.
        payload = JSON.stringify(alertPayload(cat.key, card));
        scored = cat.mode === "foryou" ? JSON.stringify(alertPayload(cat.key, card, { score: true })) : null;
      }
      const changed = await run(env, SQL.insertAlert, cat.key, id, status, ...g, JSON.stringify(story), storyOf, payload, scored,
        status === "pending" ? t : null, t);
      if (changed === 1) {
        if (status === "pending") counts.decided[cat.mode]++;
        else counts[status]++;
      }
    }
    // Asked: the candidates leave the watch (a newer event for one of them, added after this read, stays).
    await run(env, SQL.unwatch, cat.key, JSON.stringify(ids), readAt);
  } finally {
    await run(env, SQL.decideFree, leaseKey, mine);
  }
}

// Step 5: send the due alerts. Every lease and claim time is the run's clock at that moment, never the run's start.
// over() is true once the run has used its time budget (a grade-submit run): no new send starts, the rest wait.
async function sendDue(env, devices, { fetchImpl, counts, clock, sendCap, over, due: dueSql = SQL.due }) {
  const due = await all(env, dueSql, iso(clock()), iso(clock() - PUSH_SEND_MAX_MINUTES * MIN));
  if (!due.length) return;
  const day = new Map((await all(env, SQL.dayCounts, utcDayStart(clock()))).map((r) => [Number(r.sub_id), Number(r.n) || 0]));
  let budget = sendCap;
  const subCache = new Map();
  for (const a of due) {
    if (budget <= 0 || over()) { counts.deferred++; continue; }
    const lease = token();
    let leasedAt = clock();
    if ((await run(env, SQL.lease, lease, iso(leasedAt + LEASE_MS), a.id, iso(leasedAt))) !== 1) continue;
    // One alert per story: an alert not yet sent whose story another alert of its category already sent is folded; one
    // whose older story-mate another run is sending right now waits for the next run.
    if (Number(a.attempts) === 0) {
      let story = [];
      try { story = JSON.parse(a.story_ids || "[]"); } catch { story = []; }
      const hit = await env.DB.prepare(SQL.storySent)
        .bind(a.category, a.id, iso(clock() - STORY_DAYS * DAY), JSON.stringify([Number(a.item_id), ...story]), iso(clock())).first();
      if (hit && hit.status === "pending") { await run(env, SQL.free, iso(clock()), a.id, lease); counts.deferred++; continue; }
      if (hit) { await run(env, SQL.fold, hit.id, a.id, lease); counts.folded++; continue; }
    }
    const targets = devices.filter((d) => (a.category === ASK_DONE || a.category === GRADER_SILENT ? CATEGORIES.some((c) => d.prefs[c.key] === 1) : d.prefs[a.category] === 1) && String(d.created_at) <= String(a.created_at));
    const missing = targets.map((d) => d.id).filter((id) => !subCache.has(id));
    if (missing.length) {
      for (const id of missing) subCache.set(id, null);
      for (const s of await all(env, SQL.subs(missing), ...missing)) subCache.set(s.id, s);
    }
    // Only the devices still targeted can be retried; a row of a device since revoked or turned off is final.
    const targetIds = new Set(targets.filter((d) => subCache.get(d.id)).map((d) => Number(d.id)));
    let cut = false, lost = false;
    for (const d of targets) {
      const sub = subCache.get(d.id);
      if (!sub) continue;
      if (budget <= 0 || over()) { cut = true; break; }
      // A long run keeps its lease: renewed before a send once it is older than RENEW_MS; lost means another run has it.
      if (clock() - leasedAt > RENEW_MS) {
        const at = clock();
        if ((await run(env, SQL.renew, iso(at + LEASE_MS), a.id, lease)) !== 1) { lost = true; break; }
        leasedAt = at;
      }
      let claimed = (await run(env, SQL.claim, a.id, d.id, iso(clock()))) === 1;
      if (!claimed) {
        const row = await env.DB.prepare(SQL.sendRow).bind(a.id, d.id).first();
        const abandoned = row && row.status === null && Date.parse(row.at) < clock() - LEASE_MS;
        if (row && row.held == null && Number(row.attempts) < MAX_ATTEMPTS && (abandoned || (row.status !== null && transient(Number(row.status))))) {
          claimed = (await run(env, SQL.reclaim, iso(clock()), a.id, d.id, row.status, row.at)) === 1;
        }
      }
      if (!claimed) continue;
      if ((day.get(d.id) || 0) >= PUSH_DEVICE_DAILY_GUARD) {
        await run(env, SQL.hold, iso(clock()), a.id, d.id);
        counts.guard_held++;
        continue;
      }
      budget--;
      const payload = JSON.parse((d.prefs[SHOW_SCORE] === 1 && a.payload_score) || a.payload);
      const status = await sendOne(env, sub, payload, { fetchImpl, now: clock(), topic: a.category === OPS_ALARM ? opsTopic(a.item_id) : a.category === GRADER_SILENT ? silentTopic(a.item_id) : a.category === ASK_DONE ? `ask${Number(a.item_id)}` : topicOf(a.category, a.item_id), counts });
      await run(env, SQL.sent, status, iso(clock()), a.id, d.id);
      day.set(d.id, (day.get(d.id) || 0) + 1);
    }
    if (lost) continue;
    if (cut) { await run(env, SQL.free, iso(clock()), a.id, lease); counts.deferred++; continue; }
    // The alert's state from its send rows (whatever run wrote them).
    const rows = await all(env, SQL.sendsOf, a.id);
    const retry = rows.filter((r) => targetIds.has(Number(r.sub_id)) && r.held == null && Number(r.attempts) < MAX_ATTEMPTS
      && (r.status === null || transient(Number(r.status))));
    const attempts = rows.reduce((m, r) => Math.max(m, Number(r.attempts) || 0), 0);
    const t = clock();
    let status, next = null;
    if (!rows.length) status = "none";
    else if (retry.length) {
      status = "partial";
      const n = Math.max(1, Math.min(...retry.map((r) => Number(r.attempts) || 0)));
      next = iso(t + RETRY_MINUTES[Math.min(n, RETRY_MINUTES.length) - 1] * MIN);
    } else if (rows.some((r) => ok2xx(Number(r.status)))) status = "sent";
    else if (rows.every((r) => r.held != null)) status = "held";
    else status = "failed";
    const done = await run(env, SQL.finish, status, attempts, next, status === "sent" ? iso(t) : null, a.id, lease);
    counts[status === "partial" ? "partial" : status]++;
    // Reached no phone: the newest copy of its story folded under it is sent instead (wide valve).
    if (done === 1 && (status === "failed" || status === "held" || status === "none")
      && (await run(env, SQL.revive, iso(t), a.id, iso(t - PUSH_SEND_MAX_MINUTES * MIN))) === 1) counts.revived++;
  }
}

// Step 6: queued test notifications, each to its own person's live subscriptions. A test is claimed once (its sent_at)
// before it is sent; a claim older than TEST_CLAIM_MS (a run that died) is failed.
async function sendTests(env, now, { fetchImpl, counts, clock }) {
  for (const tq of await all(env, SQL.tests)) {
    const queued = Date.parse(tq.created_at || "");
    if (!Number.isFinite(queued) || queued < now - PUSH_TEST_MAX_AGE_MINUTES * MIN) {
      if ((await run(env, SQL.testFail, tq.id)) === 1) counts.tests++;
      continue;
    }
    if (tq.sent_at) {
      if (Date.parse(tq.sent_at) < clock() - TEST_CLAIM_MS && (await run(env, SQL.testFail, tq.id)) === 1) counts.tests++;
      continue;
    }
    if ((await run(env, SQL.testClaim, iso(clock()), tq.id)) !== 1) continue;
    let okN = 0;
    for (const sub of await all(env, SQL.actorSubs, tq.actor)) if (ok2xx(await sendOne(env, sub, TEST_PAYLOAD, { fetchImpl, now: clock(), topic: null, counts }))) okN++;
    await run(env, SQL.testDone, okN ? "sent" : "failed", okN ? iso(clock()) : null, tq.id);
    counts.tests++;
  }
}

// pushTick(env, deps, { now, scope, fetchImpl, clock, budgetMs, sendCap }) -> { status, scope, ...counts }
// deps: { feeds: { coverage(qs, opts), aux(qs, opts) } } (index.js feedHandlers). scope: SCOPES.
// now: the run's reference time (freshness, cursors, the resume guard); callers pass the wall time when the stage runs.
// clock: the time of each lease and claim (default: now plus the time this run has taken). budgetMs, sendCap: a
// grade-submit run's limits (no new send after budgetMs, at most sendCap sends); the rest wait for the next run.
export async function pushTick(env, deps, { now, scope = "all", fetchImpl = globalThis.fetch, clock = null, budgetMs = null, sendCap = PUSH_SENDS_PER_RUN } = {}) {
  if (!(await pushReady(env))) return { status: "off" };
  if (!Number.isFinite(now)) throw new Error("pushTick needs a time");
  if (!SCOPES.includes(scope)) throw new Error("pushTick: unknown scope");
  const wall0 = Date.now();
  const clk = typeof clock === "function" ? clock : () => now + (Date.now() - wall0);
  const over = Number.isFinite(budgetMs) ? () => Date.now() - wall0 >= budgetMs : () => false;
  const counts = { watched: 0, decided: { latest: 0, foryou: 0 }, sent: 0, partial: 0, failed: 0, none: 0, held: 0, folded: 0, stale: 0,
    guard_held: 0, deferred: 0, feed_failed: 0, decide_busy: 0, revoked: 0, revived: 0, expired: 0, tests: 0, reasons: {} };
  const opts = { fetchImpl, counts, clock: clk, sendCap: Number.isSafeInteger(sendCap) && sendCap >= 0 ? sendCap : PUSH_SENDS_PER_RUN, over };
  // A test needs no cursor and no device list: it goes out at once.
  if (scope === "tests") {
    await sendTests(env, now, opts);
    return { status: "ok", scope, tests: counts.tests, revoked: counts.revoked, reasons: counts.reasons };
  }
  // An alarm about Zenith itself (ops-alert.js) is sent without the steps below: the resume guard would expire it when the
  // cron has been dead for hours, which is when it is needed.
  if (scope === "ops") {
    await sendDue(env, await loadDevices(env), { ...opts, due: SQL.dueOps });
    return { status: "ok", scope, ...counts };
  }
  // Step 1: the resume guard. Missing cursors, or a gap over PUSH_RESUME_MINUTES, start from now (no backlog): every
  // alert decided before the gap and not finished is never sent.
  const cur = Object.fromEntries((await all(env, SQL.cursors)).map((r) => [r.key, r.value]));
  const seenAt = Date.parse(cur.push_seen_at || "");
  if (CURSOR_KEYS.some((k) => cur[k] == null) || !Number.isFinite(seenAt) || seenAt < now - PUSH_RESUME_MINUTES * MIN) {
    counts.expired += await run(env, SQL.expire, iso(clk()), iso(clk()));
    await startCursors(env, now);
    if (scope === "all") await sendTests(env, now, opts);
    return { status: "started", scope, tests: counts.tests, expired: counts.expired, reasons: counts.reasons };
  }
  // Step 2: the devices and their choices.
  const devices = await loadDevices(env);
  const wanted = new Set(CATEGORIES.filter((c) => devices.some((d) => d.prefs[c.key] === 1)).map((c) => c.key));
  const pipelines = scope === "all" ? ["coverage", "aux"] : [scope.replace(/-graded$/, "")];
  if (!devices.length) {
    await startCursors(env, now);
    if (scope === "all") await sendTests(env, now, opts);
    return { status: "no_devices", scope, tests: counts.tests, reasons: counts.reasons };
  }
  const marks = await latestMarks(env, cur, wanted);
  // Step 3: candidates.
  const kinds = scope === "all" ? { arrivals: true, released: true, graded: true }
    : scope.endsWith("-graded") ? { graded: true } : { arrivals: true, released: true };
  for (const p of pipelines) await scan(env, p, kinds, cur, wanted, marks, now, counts);
  // Step 4: decisions.
  for (const cat of CATEGORIES) if (pipelines.includes(cat.pipeline) && wanted.has(cat.key)) await decide(env, deps, cat, now, clk, counts);
  // Step 5: sends.
  await sendDue(env, devices, opts);
  // Steps 6 and 7, once a tick: tests, alerts too old to send, and the expired watch rows.
  if (scope === "all") {
    await sendTests(env, now, opts);
    counts.expired += await run(env, SQL.expire, iso(clk() - PUSH_SEND_MAX_MINUTES * MIN), iso(clk()));
    await run(env, SQL.cleanup, iso(now - 60 * MIN));
  }
  // A run that got here keeps the resume guard fresh (at most one write a minute).
  await run(env, SQL.seen, iso(now), iso(now - MIN));
  return { status: "ok", scope, ...counts };
}

export { PUSH_DEFAULTS };
