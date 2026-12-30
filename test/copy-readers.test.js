// scripts/copy/reader-settings.mjs: a JSON list and a site map in a copy's sources.json take the settings that the collector's own
// admission takes, and no other. Its real code answers beside ours, from a news-monitor checkout. Made-up rows on example.com.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSources, looseBeside } from "../scripts/copy/gen-sources.mjs";
import { SETTINGS, settingsProblem } from "../scripts/copy/reader-settings.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { headlineOnly } from "../worker/src/no-open.js";
import { START, dropTemp } from "./helpers/copies.js";
import { LIST_READERS_REPO as NM } from "./stubs/pool.js";

after(dropTemp);
const GOOD = { list: "data.items", title: "{name} ({id})", link: "https://www.example.com/case/{id}", date: "filed" };
const row = (adapter, config, over = {}) => ({ name: "Example Register", entity: "example_register", ticker: null, list: "program", status: "program", lane: "program", adapter,
  endpoint: `https://register.example.com/${adapter === "json" ? "api/cases?q=tst" : "sitemap.xml"}`, config, affects: [], role: null, terms: null, ...over });
const COVERED = { ...row("rss", {}), name: "Testco Holdings, Inc.", entity: "testco", ticker: "TST", list: "covered", status: "public", lane: "covered_release", endpoint: "https://ir.example.net/feed.xml" };
const built = (...rows) => buildSources({ copy: "a00", rows: [COVERED, ...rows], start: START });

test("both kinds: a row with its settings reaches the pool's rows, the subscriptions and the catalog as it is", () => {
  const list = row("json", GOOD), map = row("sitemap", {}, { name: "Testco Holdings, Inc.", entity: "testco", ticker: "TST", list: "covered", status: "public", lane: "covered_release" });
  const { poolRows, subscriptions, catalog } = built(list, map), of = (r) => poolRows.find((p) => p.key === sourceKey(r));
  assert.deepEqual([of(list).adapter, of(list).config, of(map).adapter, of(map).config], ["json", GOOD, "sitemap", {}]);
  assert.deepEqual(subscriptions.map((s) => s.source_key), poolRows.map((p) => p.key));
  assert.equal(catalog["covered.json"].sources[sourceKey(map)], "TST");
  assert.ok(catalog["aux-sources.json"].sources[sourceKey(list)]);
});

test("both kinds: a setting that cannot be used stops the build, with the row's number and the reason", () => {
  for (const [r, re] of [
    [row("json", {}), /row 2 \(Example Register\) config\.title is needed/],
    [row("json", { title: "name" }), /config\.link is needed/],
    [row("json", { ...GOOD, titel: "name" }), /config\.titel is no setting of json, which takes list, title, link, date, emptyOk/],
    [row("json", { ...GOOD, includeTitle: "TST" }), /config\.includeTitle is no setting/],
    [row("json", { ...GOOD, link: "case/{id}" }), /config\.link must start with https/],
    [row("json", { ...GOOD, list: "data items" }), /config\.list must be the name of a value/],
    [row("json", { ...GOOD, title: "{name" }), /config\.title must be the name of a value, or a text with/],
    [row("json", { ...GOOD, emptyOk: "yes" }), /config\.emptyOk must be true or false/],
    [row("json", { ...GOOD, date: 5 }), /config\.date must be a text/],
    [row("sitemap", { emptyOk: true }), /config\.emptyOk is no setting of sitemap, which takes none/],
    [row("json", GOOD, { endpoint: "http://register.example.com/api" }), /https/],
    [row("sitemap", {}, { lane: "covered_sec" }), /SEC rows only/],
    [row("sitemap_diff", {}), /adapter must be one of edgar, rss, wp_json, html, json, sitemap/],
  ]) assert.throws(() => built(r), re, String(re));
  assert.equal(settingsProblem(row("rss", { anything: 1 })), null, "the other kinds are the pool's to judge, as before");
});

test("both kinds: headline_only closes every page they link to, and names an open neighbour", () => {
  const list = row("json", GOOD, { headline_only: true }), map = row("sitemap", {}, { headline_only: true }), open = row("rss", {});
  const { noOpen } = built(list, map, open);
  assert.deepEqual(noOpen, { hosts: [], sources: [sourceKey(list), sourceKey(map)].sort() });
  for (const r of [list, map]) assert.ok(headlineOnly({ source_key: sourceKey(r), url: "https://elsewhere.example.org/a" }, noOpen));
  assert.ok(!headlineOnly({ source_key: sourceKey(open), url: "https://register.example.com/a" }, noOpen));
  assert.deepEqual(looseBeside([list, map, open], noOpen).length, 1);
});

// --- Beside the collector's own admission -----------------------------------------------------------------------------
const NO_NM = NM ? false : "no news-monitor checkout whose pool reads JSON lists and site maps";
const load = (...path) => import(pathToFileURL(join(NM, ...path)).href);

test("the collector's own admission takes exactly the settings taken here", { skip: NO_NM }, async () => {
  const { checkRow } = await load("src", "pool", "admission.js"), { CONFIG_KEYS, FILTER_KEYS } = await load("src", "pool", "rows.js");
  for (const [kind, names] of Object.entries(SETTINGS)) assert.deepEqual([...names].sort(), [...CONFIG_KEYS[kind]].sort(), kind);

  const texts = [undefined, null, "", " ", "name", "a.b.0", "a..b", ".a", "a.", "a b", "a\tb", "{a}", "{a.b} – {c}", "{}", "{ a }", "{a", "a}", "{{a}}", "{a}{b}", "x".repeat(300), "x".repeat(301), 0, 5, true, false, {}, ["name"]];
  const links = [...texts, "/case/{id}", "//example.com/{id}", "case/{id}", "https://www.example.com/{id}", "https://www.example.com{id}", "https://{host}/a", "http://www.example.com/{id}", "HTTPS://www.example.com/{id}", "https:///{id}", "https://www.example.com/case", "/case", "/{a b}", "https://www.example.com//{id}"];
  const configs = [];
  for (const list of texts) for (const date of texts) configs.push(["json", { ...GOOD, list, date }]);
  for (const title of texts) for (const link of links) configs.push(["json", { title, link }]);
  for (const emptyOk of [undefined, null, true, false, 0, 1, "", "true", {}, []]) for (const kind of ["json", "sitemap"]) configs.push([kind, { ...(kind === "json" ? GOOD : {}), emptyOk }]);
  const foreign = [...new Set([...Object.values(CONFIG_KEYS).flat(), ...FILTER_KEYS, "titel", "kind", "headline_only", "toString"])];
  for (const name of foreign) for (const value of [undefined, null, true, false, "a"]) for (const [kind, base] of [["json", GOOD], ["sitemap", {}]]) if (!Object.hasOwn(base, name)) configs.push([kind, { ...base, [name]: value }]);
  configs.push(["sitemap", {}], ["json", {}], ["json", GOOD]);

  let taken = 0;
  for (const [adapter, config] of configs) {
    const r = row(adapter, config), ours = settingsProblem(r), theirs = await checkRow(r, { origin: "ask", adapters: ["json", "sitemap"] }), said = `${adapter} ${JSON.stringify(config)}: ${ours} / ${theirs.refused?.detail}`;
    assert.equal(ours === null, !theirs.refused, said);
    if (ours !== null) continue;
    taken++;
    // What is taken comes out of the build under the collector's key, and a loaded list is no stricter than a request.
    const [mine] = built(r).poolRows.filter((p) => p.adapter === adapter), loaded = await checkRow(mine, { origin: "onboarding", adapters: ["json", "sitemap"] });
    assert.deepEqual([loaded.refused, loaded.row?.key, loaded.row?.config], [undefined, mine.key, mine.config], said);
  }
  assert.ok(taken > 50 && configs.length - taken > 500, `${taken} of ${configs.length} taken`);
});

test("the collector's loading script takes a JSON list of a copy as it is made here", { skip: NO_NM }, async () => {
  const { planRows } = await load("scripts", "pool-admit.mjs");
  const state = [..."abcdef"].map((shard) => ({ list: "shards", entry: JSON.stringify({ shard, enabled: shard === "a" ? 1 : 0 }) }));
  const { poolRows } = built(row("json", { ...GOOD, emptyOk: true })), { refused, counts } = await planRows(poolRows, state);
  assert.deepEqual([refused, counts.added], [[], 2]);
});
