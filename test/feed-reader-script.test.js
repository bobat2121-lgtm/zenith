// scripts/feed/reader.mjs against the feed's real tables behind a stand-in for Wrangler: what each word changes, that
// nothing changes without --apply, and that a made-up page is stored as the reader itself would have stored it.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../scripts/feed/reader.mjs";
import { REPO, mainValues } from "../scripts/copy/common.mjs";
import { iso, feedEnv, TOKENS, binding } from "./helpers/feed.js";
import { HOUR, MIN, SITE, callHtml, deskOf, listHtml, past, pathOf, setDesk } from "./helpers/feed-site.js";
import { dropTemp, tempDir } from "./helpers/copies.js";

after(dropTemp);
const NOW = Date.parse("2026-11-10T23:00:00.000Z"), TST = { id: 1, name: "tst-q3-2026", date: "2026-11-10" };
const LIST = `${SITE}/stocks/tst/transcripts/`, PAGE = SITE + pathOf("tst", TST);

// Wrangler over the feed's database in memory.
function reader(env = feedEnv({ copies: ["a00", "a99", "a77"] })) {
  const calls = [], lines = [], files = [];
  const run = (args, { cwd }) => {
    calls.push(args);
    assert.equal(cwd, join(REPO, "feed"));
    assert.deepEqual(args.slice(0, 5), ["d1", "execute", "zenith-feed-db", "--remote", "--yes"]);
    if (args[5] === "--file") { files.push(args[6]); env.DB.exec(readFileSync(args[6], "utf8")); return { status: 0, stdout: "", stderr: "" }; }
    assert.deepEqual(args.slice(5, 7), ["--json", "--command"]);
    const read = /^SELECT/.test(args[7]);
    const results = read ? env.DB.rows(args[7]) : (env.DB.exec(args[7]), []);
    return { status: 0, stdout: `made-up log line\n${JSON.stringify([{ results, success: true }])}`, stderr: "" };
  };
  const say = (...argv) => { lines.length = 0; return main(argv, { log: (l) => lines.push(l), run, now: NOW }); };
  return { env, calls, lines, files, say };
}
function folder({ page = { source: "stockanalysis:tst", path: "1-tst-q3-2026" }, list = listHtml("tst", [TST]), call = callHtml(TST) } = {}) {
  const dir = tempDir("zenith-made-up-page-");
  if (page !== null) writeFileSync(join(dir, "page.json"), typeof page === "string" ? page : JSON.stringify(page));
  writeFileSync(join(dir, "list.html"), list);
  writeFileSync(join(dir, "call.html"), call);
  return dir;
}
const kept = (env) => env.DB.rows("SELECT * FROM transcript_pages ORDER BY kind DESC, test");

test("pause and resume change the stop by hand and nothing else; without --apply nothing runs", () => {
  const r = reader(), before = deskOf(r.env);
  assert.equal(before.stopped, 1, "stopped from the start");
  assert.equal(r.say("resume"), 0);
  assert.deepEqual([r.calls, r.lines.at(-1)], [[], "nothing ran (--apply)"]);
  assert.equal(r.lines.length, 3);
  for (const v of [...mainValues().ids, ...mainValues().names]) assert.ok(!r.lines.join("\n").includes(v));
  r.say("resume", "--apply");
  assert.deepEqual(deskOf(r.env), { ...before, stopped: 0 });
  assert.deepEqual(r.lines, ["the copies' reading is on; made-up pages: none"]);
  r.say("pause", "--apply");
  assert.deepEqual(deskOf(r.env), before);
});

test("a made-up page: stored for the test copies as the reader would have stored it; resume waits until it is cleared", async () => {
  const r = reader();
  r.say("page", "--put", folder());
  assert.deepEqual([r.calls, kept(r.env)], [[], []]);
  r.say("page", "--put", folder(), "--apply");
  const [list, call] = kept(r.env);
  assert.deepEqual([list.url, list.kind, list.test, list.status, JSON.parse(list.calls_json).length], [LIST, "list", 1, "ok", 1]);
  assert.deepEqual([call.url, call.kind, call.test, call.status, call.final_url, call.h1, call.call_date], [PAGE, "call", 1, "ok", PAGE, "Earnings Call: Q3 2026", "2026-11-10"]);
  assert.ok(r.files.length === 1 && !existsSync(r.files[0]), "the file it wrote is gone");
  // Stopped by hand, and with no check-in: the test copies are answered from it, nobody else is.
  const ask = (copy) => binding(r.env, copy, { clock: () => NOW, fetchImpl: () => assert.fail("a request") }).transcript({ token: TOKENS[copy], source: "stockanalysis:tst", period: "FY2026Q3",
    release_date: "2026-11-10", call_start: "2026-11-10T21:30:00Z", assumed: false, priority: "coverage" });
  assert.deepEqual([(await ask("a00")).answer, (await ask("a99")).text, (await ask("a77")).answer], ["ready", call.body, "stopped"]);

  assert.throws(() => r.say("resume", "--apply"), /2 made-up pages are left: remove them first/);
  assert.equal(deskOf(r.env).stopped, 1);
  r.say("page", `--put=${folder({ call: callHtml(TST, { sentences: 50 }) })}`, "--apply");
  assert.ok(kept(r.env).length === 2 && kept(r.env)[1].full_chars > call.full_chars, "put again, it takes the place of the one before");
  r.env.DB.exec("INSERT INTO transcript_pages (url, kind, read_at, status) VALUES ('https://example.com/real', 'list', '2026-11-10', 'ok')");
  r.say("page", "--clear", "--apply");
  assert.deepEqual(kept(r.env).map((p) => p.url), ["https://example.com/real"]);
  r.say("resume", "--apply");
  assert.equal(deskOf(r.env).stopped, 0);
});

test("a made-up page that the reader could not read stops before anything is stored", () => {
  const r = reader();
  for (const [bad, said] of [
    [{ page: null }, /page\.json is missing/], [{ page: "{" }, /not valid JSON/], [{ page: { source: "example", path: "1-a" } }, /source must be/],
    [{ page: { source: "stockanalysis:tst", path: "../1" } }, /path must be/], [{ page: { source: "stockanalysis:tst", path: "2-tst-q3-2026" } }, /names no call at the path/],
    [{ list: "<p>nothing</p>" }, /names no call/], [{ call: callHtml(TST, { ready: false }) }, /no full transcript/], [{ call: callHtml({ ...TST, date: "2026-11-09" }) }, /another name or date/],
    [{ call: callHtml(TST, { sentences: 900 }) }, /too long/],
  ]) assert.throws(() => r.say("page", "--put", folder(bad), "--apply"), said);
  assert.throws(() => r.say("page", "--put", join(folder(), "none"), "--apply"), /page\.json is missing/);
  assert.deepEqual([r.calls, kept(r.env)], [[], []]);
});

test("status reads and never writes: the stop, the hour's requests by kind, both pauses, the check-in and the pages", () => {
  const r = reader();
  r.say("status");
  assert.match(r.lines.join("\n"), /stopped by hand[^]*last 60 minutes: 0 [^]*Zenith: none[^]*own pause: none[^]*no block yet[^]*check-in of the main Zenith: never[^]*pages: none\nmade-up pages: none$/);
  past(r.env, NOW, "owner", [70, 50, 5]); past(r.env, NOW, "aux", 20); past(r.env, NOW, "paste", 1);
  setDesk(r.env, { stopped: 0, here_at: iso(NOW - 3 * MIN), owner_paused_until: iso(NOW + HOUR), owner_pause_reason: "terms_changed", own_paused_until: iso(NOW + 2 * HOUR), own_pause_reason: "http_429 step 1",
    level: 7, step: 1, level_at: iso(NOW - MIN), level_by: "analysts", serve_from: iso(NOW + MIN), waiting_since: iso(NOW - 12 * MIN), coverage_mark_at: iso(NOW - 2 * MIN) });
  const before = JSON.stringify(deskOf(r.env));
  r.calls.length = 0;
  r.say("status");
  const said = r.lines.join("\n");
  for (const re of [/reading: on/, /minutes: 4 \(main Zenith 2, coverage 0, auxiliary 1, pasted links 1\)/, /main Zenith: until .* \(terms_changed\)/, /own pause: until .* \(http_429 step 1\)/, /7 an hour, step 1, .* the copies' reader/,
    /\(3 min ago\)/, /served again from/, /heard only "wait" since .*\(12 min ago\)/, /without a slot: .*\(2 min ago\)/]) assert.match(said, re);
  assert.ok(r.calls.every((a) => /^SELECT/.test(a[7])));
  assert.equal(JSON.stringify(deskOf(r.env)), before);
});

test("a word it does not know, or a database that does not answer, stops without a guess", () => {
  const r = reader();
  for (const argv of [[], ["start"], ["resume", "--force"], ["page"], ["page", "--put"], ["page", "--put", "--apply"], ["page", "--clear", "--put=x"], ["status", "--clear"]]) assert.throws(() => r.say(...argv), /say one of/, argv.join(" "));
  assert.deepEqual(r.calls, []);
  const io = (stderr) => ({ log() {}, run: () => ({ status: 1, stdout: "", stderr }) });
  assert.throws(() => main(["status"], io("no such table: desk")), /has no desk yet: deploy the feed first/);
  assert.throws(() => main(["pause", "--apply"], io("made-up outage")), /did not answer/);
});
