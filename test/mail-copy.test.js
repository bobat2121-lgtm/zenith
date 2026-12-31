// An e-mail list in a private copy: a row of sources.json becomes a subscription and a source of the build, never a row of the pool,
// and mails that zenith-mail files under its key come through the real feed and ingest into the grader's queue. Made up.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { buildSources, writeSources } from "../scripts/copy/gen-sources.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { FAKE_TOKENS, REPO, START, builtCopy, copyDbs, copyFolder, dropTemp, editJson, loadBuilt, varsOf } from "./helpers/copies.js";
import { TOKENS, binding, feedEnv, quiet, subscribe, tap } from "./helpers/feed.js";
import { DAY, MINUTE, arrive, items, mailEnv, rulesText } from "./helpers/mail.js";

after(dropTemp);
const iso = (ms) => new Date(ms).toISOString();
const row = (over) => ({ name: "Example Port List", entity: "example_port_list", ticker: null, list: "aux", status: "public", lane: "aux_public", adapter: "mail", endpoint: "https://www.example.org/lists", config: {}, affects: [], role: null, terms: null, headline_only: true, ...over });
const AUX = row(), OTHER = row({ name: "Example Ferry List", entity: "example_ferry_list", endpoint: "https://www.example.org/lists/ferry" }), COVERED = row({ name: "Testco Holdings, Inc.", entity: "testco", ticker: "TST", list: "covered", lane: "covered_release", endpoint: "https://www.example.org/lists/testco" });
const rowsOf = () => JSON.parse(readFileSync(join(REPO, "test", "fixtures", "copies", "a00", "sources.json"), "utf8")).rows;
const built = (rows) => buildSources({ copy: "a00", rows, start: START });

test("a row with adapter mail: a subscription, a catalog entry and closed pages, and no row for the pool", () => {
  const without = built(rowsOf()), b = built([...rowsOf(), AUX, COVERED]), keys = [AUX, COVERED].map(sourceKey);
  assert.deepEqual(b.poolRows, without.poolRows);
  for (const key of keys) {
    assert.match(key, /^src_[0-9a-f]{12}$/);
    assert.equal(b.subscriptions.filter((s) => s.source_key === key && s.status === "active").length, 1);
  }
  assert.ok(b.catalog["aux-sources.json"].sources[keys[0]]);
  assert.equal(b.catalog["covered.json"].sources[keys[1]], "TST");
  assert.deepEqual([b.noOpen.sources, b.catalog["source-places.json"].mailed], [[...keys].sort(), [...keys].sort()]);
  assert.ok(!("mailed" in without.catalog["source-places.json"]));
  assert.notEqual(sourceKey({ ...AUX, adapter: "rss" }), keys[0], "a source the pool reads at that address is another one");
  assert.throws(() => built([...rowsOf(), row({ headline_only: undefined })]), /comes by e-mail, so it needs headline_only: true/);
  assert.throws(() => built([...rowsOf(), row({ config: { minItems: 1 } })]), /config must be empty/);
});

test("gen-sources counts it and says that zenith-mail must know it", () => {
  const folder = copyFolder("a00", { sources: false }), lines = [];
  writeSources({ copy: "a00", folder, config: {}, sources: [...rowsOf(), AUX] }, { log: (l) => lines.push(l) }, { start: START });
  assert.deepEqual([lines[0], lines[2]], ["a00: 12 sources for 2 covered names (12 new, 0 no longer listed)", "a00: 1 of them comes by e-mail: zenith-mail's rules must name its key"]);
});

test("mails of one list under one subject all reach the grader, and the copy does not wait for a poll of the list", async () => {
  const keys = [AUX, COVERED].map(sourceKey), other = sourceKey(OTHER);
  const b = await builtCopy("a00", { edit: (dir) => editJson(join(dir, "sources.json"), (s) => { s.rows.push(AUX, OTHER, COVERED); }) });
  const { worker, imp } = await loadBuilt(b.dir), feed = feedEnv(), dbs = copyDbs("a00"), now = Date.now();
  const env = { ...varsOf(b.dir), ...FAKE_TOKENS, ...dbs, FEED: binding(feed, "a00"), FEED_TOKEN: TOKENS.a00 };
  const old = { start_at: iso(now - 50 * DAY), subscribed_at: iso(now - 6 * DAY) };
  subscribe(feed, "a00", keys[0], old);
  subscribe(feed, "a00", other, old);
  subscribe(feed, "a00", keys[1], { ...old, lane: "covered_release" });
  const mail = mailEnv({ POOL: tap(feed.POOL) });
  for (const key of keys) {
    mail.MAIL_RULES = rulesText({ routes: [{ source_key: key }] });
    for (const day of [3, 2, 1]) {
      const at = now - day * DAY, r = await arrive(mail, { head: { Subject: "Daily TST harbor summary", Date: new Date(at).toUTCString() }, body: `Ships on day ${day}: ${day * 7}. https://www.example.org/daily` }, { now: at });
      assert.equal(r.state, "filed");
    }
    // One standard alert, again after a day and after 40 days: with a link of its own, and without any.
    for (const link of ["", " https://www.example.org/alerts"]) for (const day of [41, 40, 1]) {
      const at = now - day * DAY, r = await arrive(mail, { head: { Subject: `TST standard grid alert${link && " page"}`, Date: new Date(at).toUTCString() }, body: `The TST grid alert is in effect.${link}` }, { now: at });
      assert.equal(r.state, "filed");
    }
  }
  assert.equal(items(mail).length, 18);
  // One standing page behind different notices: with other counters, with a slash at its end, and in the mails of another list.
  const PAGE = "https://www.example.org/notices", notices = [[keys[0], "TST crane collapses at pier 4", `${PAGE}?utm_source=mail&utm_campaign=c3`, 3], [keys[0], "TST gate stays shut today", `${PAGE}?utm_source=mail&utm_campaign=c2`, 2],
    [keys[0], "TST tug service resumes early", `${PAGE}?utm_source=mail&utm_campaign=c1`, 1], [keys[0], "TST dredging moves to night", PAGE, 1], [keys[0], "TST pilots change the channel", `${PAGE}/`, 1], [other, "TST ferry strike begins", PAGE, 2]];
  for (const [key, Subject, link, day] of notices) {
    mail.MAIL_RULES = rulesText({ routes: [{ source_key: key }] });
    const at = now - day * DAY, one = { head: { Subject, Date: new Date(at).toUTCString() }, body: `${Subject}. ${link}` };
    assert.deepEqual([(await arrive(mail, one, { now: at })).state, (await arrive(mail, one, { now: at })).state], ["filed", "known"], Subject);
  }
  const waits = [], real = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    await quiet(async () => {
      await worker.scheduled({ cron: "* * * * *", scheduledTime: Math.floor(now / (5 * MINUTE)) * 5 * MINUTE + Number(env.TICK_OFFSET_MIN) * MINUTE }, env, { waitUntil: (p) => waits.push(p), passThroughOnException() {} });
      while (waits.length) await waits.shift();
    });
  } finally { globalThis.fetch = real; }
  for (const [table, key, n] of [["aux_items", keys[0], 14], ["aux_items", other, 1], ["items", keys[1], 9]]) {
    const rows = dbs.DB.rows(`SELECT title, state, skip_reason FROM ${table} WHERE source_key = ?`, key).map((r) => ({ ...r }));
    assert.deepEqual([new Set(rows.map((r) => r.title)).size, rows.map((r) => r.skip_reason)], [n, Array(n).fill(null)], JSON.stringify(rows));
  }
  // The company page neither counts it nor says that it was never polled; it says that nobody looks.
  const { companyData } = await imp("company.js"), { out: page } = await quiet(() => companyData(env, "TST", { now }));
  assert.ok(page.quiet.available);
  assert.deepEqual([JSON.stringify([page.quiet, page.sections.source_health]).includes(keys[1]), page.quiet.text.match(/By e-mail.*/)?.[0]], [false, "By e-mail, never checked here: 1."]);
  // Nobody polls the two: neither out, nor late, nor not started, and the list says that it does not know.
  const { readHealth } = await imp("source-health.js"), { listOf, linesOf } = await imp("outage-list.js"), { HEALTH_SQL } = await imp("ops-health.js");
  const { out: health } = await quiet(() => readHealth(env, now));
  assert.deepEqual([health.mailed, health.paused, [...keys, other].some((k) => health.seen.has(k) || health.notStarted.includes(k))], [3, 0, false]);
  const list = listOf(health, now);
  assert.deepEqual([list.mailed, list.out], [3, []]);
  assert.match(linesOf(list).at(-1), /3 sources come by e-mail, and nothing here can tell when one stops\.$/);
  const late = (mailed) => ({ ...dbs.NEWS.rows(HEALTH_SQL.copySources, iso(now - 60 * MINUTE), iso(now - 60 * MINUTE), JSON.stringify(mailed))[0] });
  assert.deepEqual([late(keys), late([])], [{ n: 0, late: 0 }, { n: 1, late: 1 }]);
});
