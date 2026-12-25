// A feed, a pool and copies' mirrors for tests, each an in-memory database under D1's limits. Made-up sources only.
// Exports only.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { FakeD1 } from "./worker-env.js";
import { poolDb } from "../stubs/pool.js";
import { pull } from "../../feed/src/pull.js";
import { propose } from "../../feed/src/propose.js";
import { test as readOnce } from "../../feed/src/read-once.js";
import { change } from "../../feed/src/change.js";
import { transcript, slot, done } from "../../feed/src/transcripts.js";
import { LANES } from "../../scripts/copy/lanes.mjs";

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
export const DAY = 86_400_000;
export const iso = (ms) => new Date(ms).toISOString();
export const TOKENS = { a00: "syn-token-a00-aaaaaaaaaaaaaaaaaaaaaaaaaaaa", a99: "syn-token-a99-bbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  a77: "syn-token-a77-cccccccccccccccccccccccccccc" }; // a77: a made-up copy that is not one of the two test copies
export const sha = (t) => createHash("sha256").update(t).digest("hex");

export function feedDb() {
  const d1 = new FakeD1();
  for (const f of readdirSync(new URL("../../feed/migrations/", import.meta.url)).sort()) d1.exec(read(`feed/migrations/${f}`));
  return d1;
}
export function mirrorDb(copy = "a00", { sealed = true } = {}) {
  const d1 = new FakeD1();
  d1.exec(read("worker/mirror-migrations/0001_mirror.sql"));
  if (sealed) d1.db.prepare("INSERT INTO copy_identity (one, copy_id, kind, created_at) VALUES (1, ?, 'mirror', '2026-01-01T00:00:00.000Z')").run(copy);
  return d1;
}
// A feed environment with both test copies admitted.
export function feedEnv({ copies = ["a00", "a99"], registry = null } = {}) {
  const env = { DB: feedDb(), POOL: poolDb(), POOL_REGISTRY: registry };
  for (const c of copies) env.DB.db.prepare("INSERT INTO feed_copies VALUES (?, ?, 'active', '2026-01-01T00:00:00.000Z')").run(c, sha(TOKENS[c]));
  return env;
}
export function subscribe(env, copy, key, over = {}) {
  const now = Date.now();
  const s = { lane: "aux_public", start_at: iso(now - 14 * DAY), subscribed_at: iso(now), terms: null, origin: "onboarding", status: "active", ...over };
  env.DB.db.prepare("INSERT INTO subscriptions (copy_id, source_key, lane, start_at, subscribed_at, terms_json, polls_per_hour, origin, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(copy, key, s.lane, s.start_at, s.subscribed_at,
    s.terms ? JSON.stringify(s.terms) : null, s.polls_per_hour ?? LANES[s.lane].charge, s.origin, s.status);
}
export const setStatus = (env, copy, key, status) => env.DB.db.prepare("UPDATE subscriptions SET status = ? WHERE copy_id = ? AND source_key = ?").run(status, copy, key);
let n = 0;
// One pool row; its id. Dated the day it was seen unless published is given (null for undated).
export function addRow(env, key, over = {}) {
  const seen = over.first_seen ?? iso(Date.now());
  const r = { url: `https://example.com/${key}/${++n}`, title: `TST article ${n}`, published: seen, category: null, body: null, ...over, first_seen: seen };
  return Number(env.POOL.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified, body) VALUES (?, ?, ?, ?, ?, ?, 1, ?)")
    .run(key, r.url, r.title, r.published, r.category, r.first_seen, r.body).lastInsertRowid);
}
export const seedAt = (env, key, at) => env.POOL.db.prepare("INSERT INTO source_seeds (key, seeded_at) VALUES (?, ?)").run(key, at);
export function health(env, key, over = {}) {
  const h = { last_polled: null, last_ok: null, last_attempt: null, next_poll_at: null, fail_count: 0, last_error: null, ...over };
  env.POOL.db.prepare(`INSERT INTO source_state (key, last_polled, last_ok, last_attempt, next_poll_at, fail_count, last_error) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET last_polled = excluded.last_polled, last_ok = excluded.last_ok, last_attempt = excluded.last_attempt,
      next_poll_at = excluded.next_poll_at, fail_count = excluded.fail_count, last_error = excluded.last_error`)
    .run(key, h.last_polled, h.last_ok, h.last_attempt, h.next_poll_at, h.fail_count, h.last_error);
}
export const ask = (env, copy, positions = {}, over = {}) => pull(env, { copy }, { token: TOKENS[copy], positions, ...over });

// The FEED binding a copy holds: calls cross as plain data, as they do between two Workers. opts: the transcript reader's
// clock, sleep and fetchImpl.
export const binding = (env, copy, opts = {}) => ({
  pull: async (args) => structuredClone(await pull(env, { copy }, structuredClone(args))),
  propose: async (args) => structuredClone(await propose(env, { copy }, structuredClone(args))),
  test: async (args) => structuredClone(await readOnce(env, { copy }, structuredClone(args))),
  change: async (args) => structuredClone(await change(env, { copy }, structuredClone(args))),
  transcript: async (args) => structuredClone(await transcript(env, { copy }, structuredClone(args), opts)),
  slot: async (args) => structuredClone(await slot(env, { copy }, structuredClone(args), opts)),
  done: async (args) => structuredClone(await done(env, { copy }, structuredClone(args), opts.clock ? { now: opts.clock() } : {})),
});

// A database that keeps every statement sent to it (log) and every error it gave (errors).
export function tap(d1, { log = [], errors = [] } = {}) {
  const kept = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { errors.push(String(e?.message || e)); throw e; } };
  const wrap = (s) => ({ raw: s, sql: s.sql, bind: (...a) => wrap(s.bind(...a)), all: kept(() => s.all()), first: kept((c) => s.first(c)), run: kept(() => s.run()) });
  return { log, errors, db: d1.db, rows: (...a) => d1.rows(...a),
    prepare(sql) { log.push(sql); return wrap(d1.prepare(sql)); },
    batch: kept((list) => d1.batch(list.map((x) => x.raw))) };
}
export const changes = (d1) => Number(d1.rows("SELECT total_changes() AS n")[0].n);
// Runs fn with the console silenced; { out, lines }.
export async function quiet(fn) {
  const lines = [], names = ["log", "warn", "error"], was = names.map((k) => console[k]);
  names.forEach((k) => { console[k] = (...a) => lines.push(a.join(" ")); });
  try { return { out: await fn(), lines }; } finally { names.forEach((k, i) => { console[k] = was[i]; }); }
}
