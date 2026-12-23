// The tables of the sources a private copy added by itself: only added, and what each refuses.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { FakeD1 } from "./helpers/worker-env.js";

const DIR = new URL("../worker/migrations/", import.meta.url);
const FILE = readdirSync(DIR).find((f) => f.endsWith("_added_sources.sql")); // by name: its number changes before it lands
const SQL = readFileSync(new URL(FILE, DIR), "utf8");
const objects = (d) => d.rows("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").map((r) => ({ ...r }));

test("the migration adds four tables and changes nothing that was there", () => {
  const d = new FakeD1();
  for (const f of readdirSync(DIR).filter((f) => f.endsWith(".sql") && f !== FILE).sort()) d.exec(readFileSync(new URL(f, DIR), "utf8"));
  const was = objects(d);
  d.exec(SQL);
  const now = objects(d);
  assert.deepEqual(now.filter((x) => !was.some((y) => y.name === x.name)).map((x) => `${x.type} ${x.name}`), ["table added_sources", "table ask_tested", "table ask_words", "table source_holders"]);
  assert.deepEqual(now.filter((x) => was.some((y) => y.name === x.name)), was);
  assert.doesNotMatch(SQL.replace(/--[^\n]*/g, ""), /\b(DROP|REPLACE|DELETE|UPDATE|RENAME|ALTER)\b/i);
});

test("an added source takes no covered lane, no unknown state and no unknown label", () => {
  const d = new FakeD1();
  d.exec(SQL);
  const add = (over = {}) => {
    const r = { source_key: "src_syn1", name: "Syn Weekly", adapter: "rss", lane: "aux_public", entity: "synweekly", status_label: "media", added_at: "2026-01-01T00:00:00.000Z", ...over };
    d.db.prepare(`INSERT INTO added_sources (${Object.keys(r).join(", ")}) VALUES (${Object.keys(r).map(() => "?").join(", ")})`).run(...Object.values(r));
  };
  for (const bad of [{ lane: "covered_page" }, { lane: "covered_sec" }, { adapter: "wire" }, { state: "on" }, { status_label: "rival" }, { official: 2 }]) assert.throws(() => add(bad), /constraint/i, JSON.stringify(bad));
  add();
  assert.equal(d.rows("SELECT state FROM added_sources")[0].state, "paused");
  assert.throws(() => add(), /constraint/i, "one row per source");
});
