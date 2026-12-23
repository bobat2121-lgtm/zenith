// While ASK_EXTEND is not on, the finder, the pick and the lists of added sources change nothing: one made-up day (helpers/day.js) on this
// Worker, and on the same Worker with every call of theirs taken out of index.js.
//   the main Zenith   the same statements in the same order, answers, pages, log lines, requests to websites and rows; and all of it
//                     also on a database that never got their tables
//   a private copy    the same answers, pages, requests and rows; the extra statements only read their empty tables
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports, newsDb, zenithDb } from "./helpers/worker-env.js";
import { loadWorker } from "./helpers/worker.js";
import { copyDbs } from "./helpers/copy-dbs.js";
import { TOKENS as FEED, addRow, binding, feedEnv, iso, seedAt, subscribe } from "./helpers/feed.js";
import { START, day } from "./helpers/day.js";

hookJsonImports();
const COVERED = (await import("../worker/src/covered.json", { with: { type: "json" } })).default;
const AUX = (await import("../worker/src/aux-sources.json", { with: { type: "json" } })).default;
const OWN = Object.keys(COVERED.sources).find((k) => !k.startsWith("edgar_"));
const OTHER = Object.keys(AUX.sources).find((k) => !COVERED.sources[k] && !COVERED.counterparty[k] && AUX.sources[k].status === "private" && !AUX.sources[k].coverage_subject);
const NEWS = [[OWN, "TST old release", 60], [OTHER, "A made-up kite of long ago", 60], [OWN, "TST opens a crane works"], [OTHER, "A made-up kite company hires a pilot"]];
const TABLES = ["added_sources", "source_holders", "ask_words", "ask_tested"], THEIRS = new RegExp(`\\b(?:${TABLES.join("|")}|tick_lease:ask_(?:find|pick)|ask_lock_until|ask_silent_at|added_left_nm|requeue_due)\\b`);

// Each call of theirs in index.js, taken out. One that is not found, or a new one, fails here.
const CALLS = [["async function portalRequest", null], [".then(() => undatedBack(env))", ""], [".then(() => findTick(env))", ""], [".then(() => pickTick(env, { pushReady: () => pushReady(env) }))", ""], ["      await pickTick(env, { pushReady: () => pushReady(env) });", ""],
  ["    const locked = await lockRefusal(env, role, routeKey);", ""], ["    if (locked) return locked;", ""], ['case "POST /v1/ask/take": return askTake(env, await readJson(request));', ""], ['case "POST /v1/ask/try": return askTry(env, await readJson(request));', ""], ['case "POST /v1/ask/answer": return askAnswer(env, await readJson(request));', ""],
  ["      await compareWithFeed(env);", ""], ["      await undatedBack(env);", ""], ["      await findTick(env);", ""]];
function without(f, code) {
  if (f !== "index.js") return code;
  let out = code.replace(/await loadAddedForPage\(env\);/g, "");
  for (const [from, to] of CALLS) { assert.equal(out.split(from).length, 2, from); if (to !== null) out = out.replace(from, to); }
  assert.doesNotMatch(out.replace(/^import .*$/gm, ""), /\b(?:loadAdded\w*|compareWithFeed|undatedBack|findTick|pickTick|lockRefusal|askTake|askTry|askAnswer)\(/);
  return out;
}
const asCopy = (f, code) => (f === "copy-id.generated.js" ? code.replace("BUILD_COPY_ID = null", 'BUILD_COPY_ID = "a00"') : code);
const theirs = (tables) => Object.entries(tables).filter(([t]) => TABLES.some((x) => t === `core.${x}`)).map(([, rows]) => rows);
const others = (tables) => Object.fromEntries(Object.entries(tables).filter(([t]) => !TABLES.some((x) => t === `core.${x}`)));

test("the main Zenith with ASK_EXTEND off, or not set: the same day to the statement, with their tables or without", async () => {
  const main = (extra = {}, drop = false) => {
    const DB = zenithDb();
    if (drop) for (const t of TABLES) DB.exec(`DROP TABLE ${t}`);
    return { DB, NEWS: newsDb(), ASK: "on", ASK_EXTEND: "off", OWNER_GRADES: "on", ...extra };
  };
  const now = await loadWorker(), before = await loadWorker({ patch: without });
  for (const extra of [{}, { ASK_EXTEND: undefined }, { ASK: "off" }]) {
    const a = await day(now, main(extra), { news: NEWS }), b = await day(before, main(extra), { news: NEWS }), c = await day(now, main(extra, true), { news: NEWS });
    assert.ok(a.statements.db.length > 300 && a.answers.length > 40);
    assert.deepEqual(a, b);
    assert.deepEqual({ ...c, tables: others(c.tables) }, { ...a, tables: others(a.tables) }, "no table of theirs is needed");
    assert.ok(![...a.statements.db, ...a.statements.news].some((sql) => THEIRS.test(sql)));
    if (extra.ASK !== "off") assert.ok(a.tables["core.ask_requests"].length > 500 && a.tables["core.grades"].length > 100, "the day did something");
    assert.equal(a.tables["core.ask_extend"], "[]");
  }
});

test("a private copy with ASK_EXTEND soon: the same day, the feed is only pulled, and nothing is written for a search", async () => {
  const copy = () => {
    const feed = feedEnv(), asked = [];
    for (const k of [OWN, OTHER]) { subscribe(feed, "a00", k, k === OWN ? { lane: "covered_release", start_at: iso(START - 9e9), subscribed_at: iso(START - 9e9) } : { start_at: iso(START - 9e9), subscribed_at: iso(START - 9e9) }); seedAt(feed, k, iso(START - 9e9)); }
    for (const [key, title, days = 0] of NEWS) if (!days) addRow(feed, key, { title, url: `https://example.com/${encodeURIComponent(title)}`, published: iso(START), first_seen: iso(START) });
    const never = (what) => async () => { asked.push(what); return null; };
    return { asked, env: { ...copyDbs("a00"), COPY_ID: "a00", FEED: { ...binding(feed, "a00"), test: never("test"), propose: never("propose"), change: never("change") }, FEED_TOKEN: FEED.a00, FEED_PULL: "on",
      ASK: "on", ASK_TEXT: "on", ASK_EXAMPLES: "on", ASK_EXTEND: "soon", OWNER_GRADES: "on", ROUTE_NAMED: "on" } };
  };
  const now = await loadWorker({ patch: asCopy }), before = await loadWorker({ patch: (f, code) => without(f, asCopy(f, code)) });
  const x = copy(), y = copy(), a = await day(now, x.env, { own: true }), b = await day(before, y.env, { own: true });
  assert.deepEqual([a.answers, a.asked, a.lines, a.tables, a.errors], [b.answers, b.asked, b.lines, b.tables, b.errors]);
  assert.deepEqual([x.asked, y.asked], [[], []]);
  assert.deepEqual([theirs(a.tables), a.tables["core.ask_extend"]], [["[]", "[]", "[]", "[]"], "[]"]);
  assert.ok(a.tables["core.ask_requests"].includes('"keep_finding":1') && a.tables["core.items"].includes("TST opens a crane works"), "the wish is kept, and the news came in");
  const rest = (list) => list.filter((sql) => !THEIRS.test(sql));
  assert.deepEqual(rest(a.statements.db), rest(b.statements.db));
  assert.ok(a.statements.db.filter((sql) => THEIRS.test(sql)).every((sql) => /^SELECT /.test(sql)), "their tables are only read");
});
