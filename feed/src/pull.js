// pull: one page of a copy's own rows from the pool, with its full source list and their health.
//
// A position is the highest pool id examined for a source. It never goes back: one page can mix a new source at 0
// with an old one at 9,000, so every position answered is at least the one sent. Nothing is written here, in either
// database: the copy keeps its own positions, so this Worker can be rolled back at any time without losing a row.
//
// While the feed takes test copies only, any other copy gets { copy, hold: true } and nothing else (auth.js holdFor).
//
// Read order: the pool's highest id first, then first polls, then the rows up to that id. A source whose first poll
// is still being written has rows and no source_seeds row yet; it is left out with its position unmoved, so a first
// poll is never half read. After SEED_WAIT_MS its oldest first_seen stands in for the missing record.
//
// A row is delivered when any of these holds:
//   1. it is dated on or after the subscription's start date. Where the copy asked for no history (it subscribed no later
//      than the start), a date without a time counts from the day it was then anywhere on Earth: a site that names only
//      the day still writes yesterday's in the American evening. The pool stores such a date as midnight UTC. Accepted: a
//      feed that writes the day as midnight in its own time zone (00:00 -0400) looks like one with a time, so of a source new
//      to the pool, a post from the hours between the request and the first poll can stay out; from then on 2 holds;
//   2. it was collected after the source's first poll, and since the copy subscribed (an old page published late);
//   3. it has no date that can be read, and was collected since the start date.
// These rules run inside the statement that picks the page, so history nobody asked for never takes up a page and
// never holds other sources' fresh rows behind it. The subscription's words are tested in code afterwards (terms.js),
// because D1 limits a LIKE pattern to 50 bytes. Rows that rules or terms drop still move the position.
import { whoAsks, guarded, holdFor } from "./auth.js";
import { termsOf } from "./terms.js";
import { LANES } from "../../scripts/copy/lanes.mjs";

export const PAGE_ROWS = 200;
export const PAGE_CHARS = 2_000_000; // text in one answer, about; one row holds at most 20,000, so a page always advances
const LAST_ZONE_MS = 12 * 3_600_000; // the time zone furthest behind UTC
const TEXT_ROWS = 100;               // rows whose text is read at once
export const SEED_WAIT_MS = 10 * 60_000;

export const SQL = {
  subs: `SELECT source_key, lane, status, start_at, subscribed_at, terms_json FROM subscriptions
  WHERE copy_id = ?1 AND status != 'removed' ORDER BY source_key`,
  highest: "SELECT COALESCE(MAX(id), 0) AS id FROM items",
  seeds: "SELECT key, seeded_at FROM source_seeds WHERE key IN (SELECT value FROM json_each(?1))",
  oldest: `SELECT source_key, MIN(first_seen) AS first_seen FROM items
  WHERE source_key IN (SELECT value FROM json_each(?1)) AND id <= ?2 GROUP BY source_key`,
  health: `SELECT key, last_polled, last_ok, last_attempt, fail_count, last_error FROM source_state
  WHERE key IN (SELECT value FROM json_each(?1))`,
  // ?1 [{ k: source key, p: position, d: start date, n: the same for a date without a time, a: start time,
  // s: subscribed, f: first poll }] ?2 highest id ?3 rows
  // One JSON value, because D1 allows 100 bound values a statement. CROSS JOIN keeps the sources on the outside, so
  // each is one range of the (source_key, id) index.
  page: `SELECT i.id FROM json_each(?1) s CROSS JOIN items i
  WHERE i.source_key = json_extract(s.value, '$.k') AND i.id > json_extract(s.value, '$.p') AND i.id <= ?2
    AND (date(i.published) >= json_extract(s.value, CASE time(i.published) WHEN '00:00:00' THEN '$.n' ELSE '$.d' END)
      OR (i.first_seen > json_extract(s.value, '$.f') AND i.first_seen >= json_extract(s.value, '$.s'))
      OR (date(i.published) IS NULL AND i.first_seen >= json_extract(s.value, '$.a')))
  ORDER BY i.id LIMIT ?3`,
  text: `SELECT id AS pool_id, source_key, url, title, published, category, first_seen, body FROM items
  WHERE id IN (SELECT value FROM json_each(?1)) ORDER BY id`,
};

const rowsOf = (r) => r?.results || [];
// A stored time in the pool's own form (milliseconds, UTC), so text comparison is time comparison. A value that
// cannot be read compares lower than any time: it never drops a row.
const stamp = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : ""; };
const positionOf = (positions, key) => {
  const v = positions && typeof positions === "object" && Object.prototype.hasOwnProperty.call(positions, key) ? positions[key] : 0;
  return Number.isSafeInteger(v) && v > 0 ? v : 0;
};
const pageRows = (limit) => (Number.isFinite(limit) ? Math.min(PAGE_ROWS, Math.max(1, Math.floor(limit))) : PAGE_ROWS);

const charsOf = (r) => [r.url, r.title, r.category, r.body].reduce((n, v) => n + (v ? String(v).length : 0), 0);

// next_poll_at is the copy's own lane after the last good poll, never the pool's real schedule.
function healthOf(sub, state) {
  const ok = Date.parse(state?.last_ok ?? "");
  const minutes = LANES[sub.lane]?.minutes;
  return { source_key: sub.source_key, last_polled: state?.last_polled ?? null, last_ok: state?.last_ok ?? null, last_attempt: state?.last_attempt ?? null,
    next_poll_at: Number.isFinite(ok) && minutes ? new Date(ok + minutes * 60_000).toISOString() : null,
    fail_count: Number(state?.fail_count) || 0, last_error: state?.last_error ?? null };
}

export function pull(env, props, args, { now = Date.now() } = {}) {
  return guarded("pull", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    const subs = rowsOf(await env.DB.prepare(SQL.subs).bind(copy).all());
    if (!subs.length) return { copy, sources: [], rows: [], positions: {}, health: [], more: false };
    const keys = JSON.stringify(subs.map((s) => s.source_key));

    const highest = Number((await env.POOL.prepare(SQL.highest).first())?.id) || 0;
    const firstPoll = new Map(rowsOf(await env.POOL.prepare(SQL.seeds).bind(keys).all()).map((r) => [r.key, r.seeded_at]));
    const unread = new Set(); // a first poll still being written
    const unseeded = subs.filter((s) => !firstPoll.has(s.source_key)).map((s) => s.source_key);
    if (unseeded.length) {
      for (const r of rowsOf(await env.POOL.prepare(SQL.oldest).bind(JSON.stringify(unseeded), highest).all())) {
        if (Date.parse(r.first_seen) > now - SEED_WAIT_MS) unread.add(r.source_key);
        else firstPoll.set(r.source_key, r.first_seen);
      }
    }

    const own = new Map(subs.map((s) => [s.source_key, positionOf(args?.positions, s.source_key)]));
    const behind = [...own.values()].filter((p) => p > highest).length;
    if (behind) console.warn("pool_behind", JSON.stringify({ copy, sources: behind }));

    // paused delivers nothing and does not move, so a source picks up where it stopped. trial delivers as active does.
    const reading = subs.filter((s) => s.status !== "paused" && !unread.has(s.source_key));
    const limit = pageRows(args?.limit);
    const picked = !reading.length ? [] : rowsOf(await env.POOL.prepare(SQL.page).bind(JSON.stringify(reading.map((s) => {
      const start = stamp(s.start_at), since = stamp(s.subscribed_at), d = start.slice(0, 10);
      return { k: s.source_key, p: own.get(s.source_key), d, n: start && since <= start ? new Date(Date.parse(start) - LAST_ZONE_MS).toISOString().slice(0, 10) : d,
        a: start, s: since, f: firstPoll.get(s.source_key) ?? null };
    })), highest, limit + 1).all()).map((r) => r.id);
    const page = picked.slice(0, limit);
    let more = picked.length > limit;

    const terms = new Map(reading.map((s) => [s.source_key, termsOf(s.terms_json)]));
    const rows = [];
    let chars = 0, last = 0;
    read: for (let i = 0; i < page.length; i += TEXT_ROWS) {
      for (const r of rowsOf(await env.POOL.prepare(SQL.text).bind(JSON.stringify(page.slice(i, i + TEXT_ROWS))).all())) {
        if (terms.get(r.source_key)?.(r) ?? true) {
          const n = charsOf(r);
          if (rows.length && chars + n > PAGE_CHARS) { more = true; break read; }
          rows.push({ pool_id: r.pool_id, source_key: r.source_key, url: r.url, title: r.title ?? null, published: r.published ?? null,
            category: r.category ?? null, first_seen: r.first_seen, body: r.body ?? null });
          chars += n;
        }
        last = r.pool_id;
      }
    }

    const upTo = more ? last : highest;
    const moving = new Set(reading.map((s) => s.source_key));
    const state = new Map(rowsOf(await env.POOL.prepare(SQL.health).bind(keys).all()).map((r) => [r.key, r]));
    if (rows.length) console.log("feed pull", JSON.stringify({ copy, rows: rows.length, more }));
    return {
      copy,
      sources: subs.map((s) => ({ source_key: s.source_key, lane: s.lane, status: s.status, start_at: s.start_at, subscribed_at: s.subscribed_at,
        first_poll_at: firstPoll.get(s.source_key) ?? null })),
      rows,
      positions: Object.fromEntries(subs.map(({ source_key: k }) => [k, moving.has(k) ? Math.max(own.get(k), upTo) : own.get(k)])),
      health: subs.map((s) => healthOf(s, state.get(s.source_key))),
      more,
    };
  });
}
