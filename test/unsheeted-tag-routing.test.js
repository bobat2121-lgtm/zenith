// A covered ticker that joined a counterparty source's affects before its
// rubric sheet landed (no MATCH entry): a row news-monitor tagged for that
// ticker alone is never routed to another covered company's Coverage page (by
// a key account or affects[0]); Auxiliary stores it as a coverage-subject row
// whose affects are the tagged tickers. Rows that name a sheeted company, or
// whose tag includes one, route as before.
// Synthetic only: the Worker modules load a synthetic covered.json,
// aux-sources.json and MATCH (sheeted TST and UVW, unsheeted NEW and NXT,
// keys unsheet_x_*), swapped in by a loader hook below.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb } from "./helpers/worker-env.js";
import { insertNews } from "./helpers/aux-e2e.js";

const AFFECTS = ["TST", "UVW", "NEW", "NXT"];
const SYN_MATCH = { TST: { terms: ["Testco"], accounts: ["Newco Federal"] }, UVW: { terms: ["Uvwco"], accounts: [] } };
const SYN_NAMES = { TST: ["Testco Inc."], UVW: ["Uvwco"] };
const SYN_COVERED = {
  tickers: ["NEW", "NXT", "TST", "UVW"], sources: { tst_news: "TST", new_news: "NEW" },
  counterparty: {
    unsheet_x_matched: { role: "customer", affects: AFFECTS },
    unsheet_x_media: { role: "media", affects: AFFECTS },
    unsheet_x_tagged: { role: "relationship", affects: AFFECTS, tag_affects: true },
  },
  records: [], channels: {}, media_accounts: {},
};
const subject = (name, extra = {}) => ({ entity: name, name, status: "program", lane: "strategic_noncompany", coverage_subject: true, affects: AFFECTS, ...extra });
const SYN_AUX = {
  sources: {
    unsheet_x_matched: subject("unsheet_x_matched"),
    unsheet_x_media: subject("unsheet_x_media"),
    unsheet_x_tagged: subject("unsheet_x_tagged", { tag_affects: true }),
  },
  exclude: {},
};
const swap = { "covered.json": SYN_COVERED, "aux-sources.json": SYN_AUX };
hookJsonImports();
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.includes("/worker/src/")) {
      const file = url.slice(url.lastIndexOf("/") + 1);
      if (Object.hasOwn(swap, file)) return { format: "module", source: `export default ${JSON.stringify(swap[file])};`, shortCircuit: true };
      if (file === "rubric.generated.js") {
        const text = readFileSync(fileURLToPath(url), "utf8")
          .replace(/^export const MATCH = .*$/m, `export const MATCH = ${JSON.stringify(SYN_MATCH)};`)
          .replace(/^export const COVERED_NAMES = .*$/m, `export const COVERED_NAMES = ${JSON.stringify(SYN_NAMES)};`);
        return { format: "module", source: text, shortCircuit: true };
      }
    }
    return nextLoad(url, context);
  },
});
const { unsheetedTag, routeFor, routeRow, coverageOwner, ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { routeCounterparty } = await import("../worker/src/lib.js");

const matched = SYN_COVERED.counterparty.unsheet_x_matched;

test("unsheetedTag: only a tag whose in-affects tickers all lack a sheet, with no sheeted company named", () => {
  assert.deepEqual(unsheetedTag({ title: "[NEW] Contracts: Newco Federal wins a task order" }, matched, SYN_MATCH), ["NEW"]);
  assert.deepEqual(unsheetedTag({ title: "[NEW/NXT] Contracts: Newco and Nxtco share an award" }, matched, SYN_MATCH), ["NEW", "NXT"]);
  assert.deepEqual(unsheetedTag({ title: "[NEW/ZZZ] Contracts: Newco wins" }, matched, SYN_MATCH), ["NEW"], "a tag outside affects is ignored");
  assert.equal(unsheetedTag({ title: "[NEW/TST] Contracts: Newco and Testco" }, matched, SYN_MATCH), null, "a sheeted ticker in the tag");
  assert.equal(unsheetedTag({ title: "[NEW] Contracts: Newco teams with Testco" }, matched, SYN_MATCH), null, "a sheeted company named");
  assert.equal(unsheetedTag({ title: "[ZZZ] Contracts: someone wins" }, matched, SYN_MATCH), null, "no tagged ticker in affects");
  assert.equal(unsheetedTag({ title: "Contracts: Newco Federal wins" }, matched, SYN_MATCH), null, "no tag");
  assert.equal(unsheetedTag({ title: " [NEW] leading space is not a tag" }, matched, SYN_MATCH), null);
  assert.equal(unsheetedTag({ title: "[TST] Contracts: Testco wins" }, matched, SYN_MATCH), null);
  assert.equal(unsheetedTag({}, matched, SYN_MATCH), null);
});

test("routeFor: an unsheeted-only tag is not routed to a sheeted ticker by a key account or affects[0]", () => {
  // The bug: routeCounterparty drops NEW (no MATCH) and the key account sends the row to TST.
  const title = "[NEW] Contracts: Newco Federal wins a task order";
  assert.equal(routeCounterparty(title, matched, SYN_MATCH).ticker, "TST");
  assert.equal(routeFor({ title }, matched, SYN_MATCH), null);
  assert.equal(routeFor({ title: "[NXT] Contracts: Nxtco wins" }, matched, SYN_MATCH), null, "not affects[0] either");
  assert.equal(routeFor({ title: "[NEW] Outlet: Newco story" }, SYN_COVERED.counterparty.unsheet_x_media, SYN_MATCH), null, "media role too");
  // Unchanged: every title without an unsheeted-only tag routes exactly as routeCounterparty does.
  for (const t of ["[NEW/TST] Contracts: Newco and Testco", "[NEW] Contracts: Newco teams with Testco", "[TST] Contracts: Newco Federal",
    "[ZZZ] Contracts: Uvwco", "Contracts: Newco Federal wins", "no tag at all", ""]) {
    assert.deepEqual(routeFor({ title: t }, matched, SYN_MATCH), routeCounterparty(t, matched, SYN_MATCH), t);
  }
  assert.equal(routeFor({ title: "[NEW/TST] Contracts: Newco and Testco" }, matched, SYN_MATCH).ticker, "TST");
  // A tag_affects source already leaves such a row unrouted (tagRoute).
  assert.equal(routeFor({ title: "[NEW] Newco news" }, SYN_COVERED.counterparty.unsheet_x_tagged, SYN_MATCH), null);
});

test("routeRow and coverageOwner on the bundled-shape catalog: Coverage does not own it; the tagged tickers are its affects", () => {
  const r = { source_key: "unsheet_x_matched", title: "[NEW] Contracts: Newco Federal wins a task order" };
  assert.equal(routeRow(r), null);
  assert.deepEqual(coverageOwner(r), { owns: false, affects: ["NEW"] });
  assert.deepEqual(coverageOwner({ source_key: "unsheet_x_tagged", title: "[NEW/NXT] Newco news" }), { owns: false, affects: ["NEW", "NXT"] });
  assert.deepEqual(coverageOwner({ source_key: "unsheet_x_matched", title: "[NEW/TST] Contracts: Newco and Testco" }), { owns: true });
  assert.deepEqual(coverageOwner({ source_key: "unsheet_x_matched", title: "Contracts: Uvwco wins" }), { owns: true });
  assert.deepEqual(coverageOwner({ source_key: "new_news", title: "[NEW] own channel" }), { owns: true }, "an own-lane row is unchanged");
});

test("end to end: the unsheeted-only row is stored once, on Auxiliary, with its tagged affects; sheeted rows stay on Coverage", async () => {
  const news = newsDb();
  news.exec("ALTER TABLE items ADD COLUMN body TEXT");
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const row = (title, n) => ({ source_key: "unsheet_x_matched", title, first_seen: at, url: `https://example.com/unsheet/${n}` });
  insertNews(news, [
    row("[NEW] Contracts: Newco Federal wins a task order", 1),
    row("[NEW/TST] Contracts: Newco and Testco share an award", 2),
    row("[UVW] Contracts: Uvwco wins", 3),
  ]);
  const db = zenithDb();
  await ingest({ DB: db, NEWS: news });
  await ingestAux({ DB: db, NEWS: news });
  const cov = db.rows("SELECT url, ticker, skip_reason FROM items WHERE url LIKE 'https://example.com/%' ORDER BY url").map((r) => ({ ...r }));
  assert.deepEqual(cov, [
    { url: "https://example.com/unsheet/2", ticker: "TST", skip_reason: null },
    { url: "https://example.com/unsheet/3", ticker: "UVW", skip_reason: null },
  ]);
  const aux = db.rows("SELECT url, coverage_subject, affects FROM aux_items WHERE url LIKE 'https://example.com/%'").map((r) => ({ ...r }));
  assert.deepEqual(aux, [{ url: "https://example.com/unsheet/1", coverage_subject: 1, affects: "NEW" }]);
});
