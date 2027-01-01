// scripts/copy/who-gets-what.mjs: which copy gets the news of which company, from the live feed. Made up; nothing reaches a network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, dbNames } from "../scripts/copy/common.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { main } from "../scripts/copy/who-gets-what.mjs";
import { copyFolder, dropTemp, tempDir } from "./helpers/copies.js";

after(dropTemp);
const row = (name, entity, over = {}) => ({ name, entity, ticker: null, list: "aux", status: "public", lane: "aux_public", adapter: "rss", endpoint: `https://${entity.replaceAll("_", "-")}.example.com/feed`, config: {}, affects: [], role: null, terms: null, ...over });
const mail = { adapter: "mail", endpoint: "https://www.example.org/lists/alpha", headline_only: true };
const ROWS = {
  a00: [row("Alpha Widgets", "alpha_widgets", { ticker: "TST", list: "covered", lane: "covered_release" }), row("Alpha Widgets", "alpha_widgets", { ticker: "TST", list: "covered", lane: "covered_release", ...mail }),
    row("Charlie Kites", "charlie_kites"), row("Example Trade Press", "trade_press", { status: "media", terms: ["widget"] }), row("Delta Parts", "delta_parts", { terms: ["widget"] })],
  a99: [row("Alpha Widgets Inc.", "alpha", { ticker: "TST", adapter: "edgar", endpoint: "", config: { cik: "1234" } }), row("Bravo Tools", "bravo_tools", { ticker: "TSX", list: "covered", lane: "covered_release" }),
    row("Example Trade Press", "trade_press", { status: "media" }), row("Example Program", "a_program", { list: "program", status: "program", lane: "program" }), row("Delta Parts", "delta_parts")],
};
const sub = (copy_id, r, over = {}) => ({ copy_id, source_key: typeof r === "string" ? r : sourceKey(r), origin: "onboarding", status: "active", words: r.terms ? 1 : 0, ...over });
const POOL = [{ key: "src_0123456789ab", adapter: "rss", endpoint: "https://daily.example.net/feed", name: "Example Daily", entity: "example_daily", ticker: null, lane: "aux_public" },
  { key: "src_ba9876543210", adapter: "html", endpoint: "https://echo.example.net/news", name: "Echo Cranes", entity: "echo_cranes", ticker: null, lane: "aux_public" }];

// The copies' folders beside each other, and a Wrangler that answers reads alone.
function world(subs, added = []) {
  const parent = tempDir(), seen = [], lines = [];
  const [folder] = ["a00", "a99"].map((copy) => copyFolder(copy, { parent, sources: false, edit: (dir) => { writeFileSync(join(dir, "sources.json"), JSON.stringify({ rows: ROWS[copy] })); writeFileSync(join(dir, "deploys.jsonl"), "{}\n"); } }));
  const run = (args) => {
    const sql = args[args.indexOf("--command") + 1], db = args[2];
    assert.match(sql, /^SELECT [^;]*$/);
    seen.push(db);
    const results = { "zenith-feed-db": subs, "news-pool-db": POOL, [dbNames("a00").core]: added }[db];
    return results ? { status: 0, stdout: JSON.stringify([{ results }]), stderr: "" } : { status: 1, stdout: "", stderr: "no such table: added_sources" };
  };
  return { seen, lines, say: (...words) => main([`--folder=${folder}`, ...words], { log: (l) => lines.push(l), run }) };
}

test("each company with the copies that get it, by every kind of source; what both have is marked, and the press and the programs stand apart", async () => {
  const w = world(Object.entries(ROWS).flatMap(([copy, rows]) => rows.map((r) => sub(copy, r))));
  assert.equal(await w.say(), 0);
  assert.deepEqual(w.lines, ["companies: 4, with more than one copy: 2",
    "", "both  Alpha Widgets (TST)", "  a00, covered: e-mail www.example.org, feed alpha-widgets.example.com", "  a99, auxiliary: SEC filings",
    "", "Bravo Tools (TSX)", "  a99, covered: feed bravo-tools.example.com",
    "", "Charlie Kites", "  a00, auxiliary: feed charlie-kites.example.com",
    "", "both  Delta Parts", "  a00, auxiliary: feed delta-parts.example.com (only what has its words)", "  a99, auxiliary: feed delta-parts.example.com",
    "", "sources that can name any company: 2", "  Example Program, feed a-program.example.com: a99", "  Example Trade Press, feed trade-press.example.com: a00 (only what has its words), a99"]);
  assert.deepEqual(w.seen, ["zenith-feed-db"], "the lists say it all");
});

test("a source of a request, a paused one, one that is on nobody's list and one that nobody knows", async () => {
  const w = world([sub("a00", ROWS.a00[2], { status: "paused" }), sub("a99", ROWS.a00[2]), sub("a00", POOL[0].key, { origin: "ask", status: "trial" }), sub("a00", POOL[1].key, { origin: "ask" }), sub("a99", "src_aaaaaaaaaaaa")],
    [{ source_key: POOL[0].key, status_label: "media" }, { source_key: POOL[1].key, status_label: "private" }]);
  assert.equal(await w.say(), 0);
  assert.deepEqual(w.lines, ["companies: 2, with more than one copy: 1",
    "", "LOOK  Charlie Kites", "  a00, auxiliary: feed charlie-kites.example.com (paused)", "  a99: feed charlie-kites.example.com (not on its list)",
    "", "Echo Cranes", "  a00: web page echo.example.net (asked for)",
    "", "sources that can name any company: 1", "  Example Daily, feed daily.example.net: a00 (asked for)",
    "", "LOOK  on no list and not in the pool: 1", "  a99: src_aaaaaaaaaaaa (not on its list)"]);
});

test("into a file outside every repo, never inside one; nothing to apply", async () => {
  const w = world([sub("a00", ROWS.a00[2])]), file = join(tempDir(), "who.txt");
  assert.equal(await w.say(`--out=${file}`), 0);
  assert.deepEqual(w.lines, ["written: 6 lines"]);
  assert.match(readFileSync(file, "utf8"), /^companies: 1, .*\n\nCharlie Kites\n {2}a00, /);
  const inside = join(REPO, "test", "who.txt");
  await assert.rejects(w.say(`--out=${inside}`), /inside a git work tree/);
  await assert.rejects(w.say(`--out=${join(file, "no", "who.txt")}`), /a folder that is not there/);
  await assert.rejects(w.say("--apply"), /unknown argument/);
  await assert.rejects(w.say("--copy=a00"), /every copy is read/);
  assert.deepEqual([existsSync(inside), w.seen.length], [false, 1]);
});
