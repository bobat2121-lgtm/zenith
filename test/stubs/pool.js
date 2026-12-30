// The source pool for tests: its own schema when the news-monitor checkout (NEWS_MONITOR_REPO) holds one, else a
// stand-in with the tables the feed reads; and a registry that answers "added". Exports only.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
// The first checkout whose pool reads JSON lists and site maps: the one that is named, else one beside this clone. Or undefined.
const beside = (up) => fileURLToPath(new URL(`${up}news-monitor-repo`, import.meta.url));
export const LIST_READERS_REPO = [process.env.NEWS_MONITOR_REPO, beside("../../../"), beside("../../../../")]
  .find((p) => p && ["adapters-pool-list.js", "adapters-pool-map.js"].every((f) => existsSync(join(p, "src", f))));
export function poolDb(sql = realPoolSql() ?? POOL_SQL) {
  const d1 = new FakeD1();
  d1.exec(sql);
  return d1;
}

// calls: every source it was given to add; reads: to read once; states: the changes of a row's state. reply: the answer
// to an addition, or a function of the source; read and state the same for the other two.
export function registry(reply = null, { read = null, state = null } = {}) {
  const calls = [], reads = [], states = [], of = async (r, v) => (typeof r === "function" ? r(v) : r);
  return { calls, reads, states,
    async testRead(source) { reads.push(source); return (await of(read, source)) ?? { ok: false, reason: "wait" }; },
    async setState(change) { states.push(change); return (await of(state, change)) ?? { ok: true }; },
    async upsertSource(source) {
      calls.push(source);
      return (await of(reply, source)) ?? { key: `src_${String(calls.length).padStart(12, "0")}`, result: "added" };
    } };
}
