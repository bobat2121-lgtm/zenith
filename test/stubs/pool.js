// The source pool for tests: its own schema when the news-monitor checkout (NEWS_MONITOR_REPO) holds one, else a
// stand-in with the tables the feed reads; and a registry that answers "added". Exports only.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeD1 } from "../helpers/worker-env.js";

export const POOL_SQL = `
CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, source_key TEXT NOT NULL, url TEXT NOT NULL,
  title TEXT, published TEXT, category TEXT, first_seen TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0, body TEXT, UNIQUE (source_key, url));
CREATE INDEX items_source_id ON items (source_key, id);
CREATE TABLE source_seeds (key TEXT PRIMARY KEY, seeded_at TEXT NOT NULL,
  stored INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 0, undated INTEGER NOT NULL DEFAULT 0);
CREATE TABLE source_state (key TEXT PRIMARY KEY, last_polled TEXT, last_ok TEXT, last_attempt TEXT, next_poll_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0, last_error TEXT);`;

// The checkout's schema file, or null. Looked for at each call, never when this file is loaded.
export function realPoolSql(repo = process.env.NEWS_MONITOR_REPO) {
  const file = repo ? join(repo, "pool", "migrations", "0001_pool.sql") : null;
  return file && existsSync(file) ? readFileSync(file, "utf8") : null;
}
export function poolDb(sql = realPoolSql() ?? POOL_SQL) {
  const d1 = new FakeD1();
  d1.exec(sql);
  return d1;
}

// calls: every source it was given. reply: an answer, or a function of the source.
export function registry(reply = null) {
  const calls = [];
  return { calls, async upsertSource(source) {
    calls.push(source);
    const r = typeof reply === "function" ? await reply(source) : reply;
    return r ?? { key: `src_${String(calls.length).padStart(12, "0")}`, result: "added" };
  } };
}
