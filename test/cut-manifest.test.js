// The cut record (worker/src/cut-manifest.js; its write beside each kept document in doc-store.js; the item
// record's cuts and their page lines; the text_cuts tile): what each excerpt left out of the document it was
// built from. Tests CM-1 to CM-12, CM-F1, CM-OFF and XD-3.
// Synthetic documents only (the corpus of test/helpers/syn-docs.js and texts written here: ticker TST,
// syn_* sources, example.com); no stored text is logged.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, FakeD1, TOKENS } from "./helpers/worker-env.js";
import { corpus, fetched, withFetch, readItem, pdfBytes, enrichScenario, builderOutputs, readResults, sha, BUDGETS, SYN_CONTACT } from "./helpers/syn-docs.js";

hookJsonImports();
const X = await import("../worker/src/excerpt.js");
const M = await import("../worker/src/cut-manifest.js");
const D = await import("../worker/src/doc-store.js");
const { textStages } = await import("../worker/src/text-stages.js");
const { enrichAuxText } = await import("../worker/src/aux-text.js");
const { pdfText } = await import("../worker/src/pdf-text.js");
const { default: worker } = await import("../worker/src/index.js");
const { loadItemRecord, CUTS_SQL } = await import("../worker/src/item-record.js");
const { itemView } = await import("../worker/src/portal-item.js");
const { CUTS_UNAVAILABLE } = await import("../worker/src/portal-item-text.js");
const C = await import("../worker/src/ledger-checks.js");
const { textCutsCheck, TEXT_CHECK_SQL, CUTS_WARN_TEXT } = await import("../worker/src/text-checks.js");

const SRC = new URL("../worker/src/", import.meta.url);
const detail = (m) => JSON.parse(m.detail_json);

// Every fetched corpus document at every budget, as the reader noted it: { d, b, item, r, doc }.
let noted = null;
async function notedDocs() {
  if (noted) return noted;
  noted = [];
  await withFetch(async () => {
    const docs = fetched();
    for (let k = 0; k < docs.length; k++) {
      for (const b of BUDGETS) {
        const item = readItem(docs[k], k);
        const r = await X.fetchExcerpt({ CONTACT_EMAIL: SYN_CONTACT }, item, { budget: b });
        const doc = X.takeReadDoc(item);
        if (doc) noted.push({ d: docs[k], b, item, r, doc });
      }
    }
  });
  return noted;
}
// Every corpus feed body at every budget whose feed text gives an excerpt: { d, b, doc, excerpt }.
const feeds = () => corpus().filter((d) => d.kind === "feed").flatMap((d) => BUDGETS.map((b) => ({ d, b, doc: { kind: "feed", text: d.body },
  excerpt: X.feedText(d.body, d.title, b).excerpt }))).filter((f) => f.excerpt);

// A release: a lead past cutTail's first 300 characters, then the given lines.
const LEAD = ["EXAMPLE CITY, Jan. 5, 2026 -- Synthco Inc. today announced a supply agreement with a synthetic customer for units in several regions.",
  "The agreement covers several sites in two regions over the next year, and the first units ship in the second quarter.",
  "Synthco said the program adds a second plant and a field service network for the customer's sites.",
  "Revenue rose to $5.2 million, up 30% from a year earlier."];
const release = (...lines) => [...LEAD, ...lines].join("\n");

// --- CM-1 .. CM-7: what each kind left out -------------------------------------------------------------
test("CM-1: the tail cut lists the headings it cut (an About section with figures is kept and not listed); its kept part equals cutTail() over the corpus", async () => {
  const text = release("About Synthco", "Synthco reported backlog of $40 million and 12% growth.", "Forward-Looking Statements",
    "This release contains forward-looking statements; a backlog of $9 million may change.", "Media Contacts:", "Synthetic Person, press@example.com");
  const t = M.tailCut(text);
  assert.deepEqual(t.headings, ["Forward-Looking Statements", "Media Contacts:"]);
  assert.equal(t.sections, 2);
  assert.equal(t.keptChars, X.cutTail(text).length);
  assert.equal(t.tailChars, text.slice(text.indexOf("Forward-Looking")).trim().length);
  const plain = M.tailCut(release("About Synthco", "Synthco designs and builds units for customers in many regions."));
  assert.deepEqual([plain.headings, plain.sections], [["About Synthco"], 1], "an About section without figures is cut and listed");
  const early = M.tailCut(`Media Contacts:\n${LEAD.join("\n")}`);
  assert.deepEqual([early.headings, early.tailChars], [[], 0], "no tail mark in the first 300 characters");
  assert.deepEqual(M.tailCut(LEAD.join("\n")), { keptChars: LEAD.join("\n").length, tailChars: 0, sections: 0, headings: [] });
  // Over every corpus page and feed text: the kept part is cutTail's.
  for (const d of corpus().filter((x) => x.kind === "page" || x.kind === "feed")) {
    const s = d.kind === "page" ? X.htmlToText(d.html) : d.body;
    assert.equal(M.tailCut(s).keptChars, X.cutTail(s).length, d.id);
  }
  // In a page's record.
  const page = { kind: "page", text: `Synthco supply agreement\n${text}`, heading: "" };
  const m = M.cutManifest(page, X.excerptInfo(page.text, "Synthco supply agreement", "", 2500).excerpt, { title: "Synthco supply agreement", budget: 2500 });
  assert.deepEqual([m.anchored, m.tail_sections, m.rebuilt, detail(m).tail.headings], [1, 2, 1, ["Forward-Looking Statements", "Media Contacts:"]]);
  assert.equal(m.tail_chars, t.tailChars);
});

test("CM-2: sentences: total and kept per part; a long figure sentence past the lead that the excerpt leaves out is counted, only when the text exceeded the budget", async () => {
  const long = `Segment revenue by quarter in thousands ${"1,234 ".repeat(60)}total.`;
  const s = ["Synthco Inc. today announced a supply agreement with a synthetic customer for units across several regions.",
    "The agreement covers several sites in two regions over the next year and the first units ship soon.", long,
    "Revenue rose to $5.2 million, up 30% from a year earlier.", "Units ship to customers in the second quarter."];
  const text = s.join(" ");
  const excerpt = X.pickText(text, 400, 150);
  assert.ok(!excerpt.includes(long) && excerpt.includes(s[3]));
  assert.deepEqual(M.sentenceCut(text, excerpt, { budget: 400, lead: 150 }), { total: 5, kept: 3, long: 1 });
  assert.deepEqual(M.sentenceCut(text, text, { budget: 10_000, lead: 150 }), { total: 5, kept: 5, long: 0 }, "the text fits: nothing is long");
  // Little to keep: pickText carries on in order and keeps a figure sentence longer than half its budget; it was shown, so it is not long.
  const wide = `Segment revenue by quarter in thousands ${"1,234 ".repeat(48)}total.`;
  const few = [s[0], wide, "The agreement covers several sites in two regions over the next year and the first units ship in the spring.",
    "Synthco said the program adds a second plant and a field service network for the customer's many sites."].join(" ");
  const carried = X.pickText(few, 600, 150);
  assert.ok(few.length > 600 && wide.length + 3 > 600 / 2 && X.figureScore(wide) > 0 && carried.includes(wide));
  assert.deepEqual(M.sentenceCut(few, carried, { budget: 600, lead: 150 }), { total: 4, kept: 3, long: 0 }, "a long figure sentence the excerpt kept");
  assert.deepEqual(M.sentenceCut(text, excerpt, { budget: 400, lead: 150, pick: false }).long, 0, "a part kept whole");
  assert.deepEqual(M.sentenceCut("", "x"), { total: 0, kept: 0, long: 0 });
  // The corpus page with a flattened table: passed over at 2,500, kept whole at 6,000.
  const table = (await notedDocs()).filter((n) => n.d.url.endsWith("/table"));
  const by = Object.fromEntries(table.map((n) => [n.b, M.cutManifest(n.doc, n.r.excerpt, { title: n.item.title, budget: n.b })]));
  assert.deepEqual([by[2500].sent_long, by[6000].sent_long, by[8000].sent_long], [1, 0, 0]);
  assert.ok(by[2500].sent_kept < by[2500].sent_total && by[6000].sent_kept === by[6000].sent_total);
  assert.deepEqual(detail(by[2500]).parts.map((p) => [p.part, p.sents, p.kept, p.long]), [["text", by[2500].sent_total, by[2500].sent_kept, 1]]);
});

test("CM-3: figures: each money or percent expression counts once; figs_out is what the excerpt holds fewer of, the cut tail's figures included", () => {
  assert.equal(M.countFigures("Revenue rose to $5.2 million, up 30% from 2025."), 2);
  assert.equal(M.countFigures("The order covers 120 units in 2026 at 3 sites on Jan. 5."), 0);
  assert.equal(M.countFigures("Margin was 41.5 percent; costs fell 20 bps; sales hit 3.4 billion and 7 per cent."), 4);
  assert.equal(M.countFigures("US$12 and €40M and 1,200 basis points"), 3);
  // A long run of digits and commas: the money and percent rules see only its ends (they would backtrack over every digit), and count the same.
  const run = "1234567890,".repeat(40);
  const lens = [];
  for (const re of [X.MONEY_RE, X.PCT_RE]) re.test = function (s) { lens.push(s.length); return RegExp.prototype.test.call(this, s); };
  try {
    assert.deepEqual([`$${run}5`, `${run}5 million`, `${run}5%`, `${run}5`, `US$ ${run}5.25 basis points`, `€${run}5bn`, `${run}5M`, `${run}5 units`]
      .map((s) => M.countFigures(s)), [1, 1, 1, 0, 1, 1, 1, 0]);
  } finally { delete X.MONEY_RE.test; delete X.PCT_RE.test; }
  assert.ok(lens.length > 0 && Math.max(...lens) <= 56, `the rules saw ${Math.max(...lens)} characters`);
  const figures = Array.from({ length: 12 }, (_, k) => `Order ${k + 1} adds $${k + 2}.5 million and lifts margin by ${k + 3}%.`);
  const text = `Synthco orders update\n${release(...figures)}`;
  const at = (budget) => {
    const ex = X.excerptInfo(text, "Synthco orders update", "", budget).excerpt;
    return M.cutManifest({ kind: "page", text, heading: "" }, ex, { title: "Synthco orders update", budget });
  };
  const small = at(600), whole = at(10_000);
  assert.equal(small.figs_doc, 2 + 24);
  assert.ok(small.figs_out > 0 && small.cut_any === 1 && small.rebuilt === 1, JSON.stringify(small));
  assert.equal(small.figs_out, small.figs_doc - M.countFigures(X.excerptInfo(text, "Synthco orders update", "", 600).excerpt));
  assert.deepEqual([whole.figs_doc, whole.figs_out, whole.cut_any], [26, 0, 0]);
  const tail = `Synthco orders update\n${release("Forward-Looking Statements", "A backlog of $9 million may change.")}`;
  const t = M.cutManifest({ kind: "page", text: tail, heading: "" }, X.excerptInfo(tail, "Synthco orders update", "", 10_000).excerpt,
    { title: "Synthco orders update", budget: 10_000 });
  assert.deepEqual([t.figs_doc, t.figs_out, t.cut_any, t.tail_sections], [3, 1, 1, 1], "a figure in the cut tail is left out");
});

test("CM-4: an 8-K's filing items: listed from the filing's body, and an item with no \"Item N.NN\" in the excerpt is left out", async () => {
  const secs = (await notedDocs()).filter((n) => n.doc.kind === "sec");
  const k8 = secs.find((n) => n.d.title.startsWith("8-K") && n.b === 2500);
  const m = M.cutManifest(k8.doc, k8.r.excerpt, { title: k8.item.title, budget: 2500 });
  assert.deepEqual([m.items_doc, m.items_out, m.rebuilt, m.anchored, detail(m).items], [3, 0, 1, null, { doc: ["2.02", "5.02", "9.01"], out: [] }]);
  const without = k8.r.excerpt.replace(/Item 5\.02[^\n]*/, "");
  const w = M.cutManifest(k8.doc, without, { title: k8.item.title, budget: 2500 });
  assert.deepEqual([w.items_doc, w.items_out, w.cut_any, w.rebuilt, detail(w).items.out], [3, 1, 1, 0, ["5.02"]]);
  const q10 = secs.find((n) => n.d.title.startsWith("10-Q") && n.b === 2500);
  assert.deepEqual(detail(M.cutManifest(q10.doc, q10.r.excerpt, { budget: 2500 })).items.doc, ["1", "2"], "the contents table is not the body");
  // Item numbers are matched whole: "Item 1A" is not "Item 1", "Item 1.012" is not "Item 1.01".
  const filing = ["FORM 10-K", "Item 1. Business", "Synthco builds units for customers in many regions and sells them under long contracts.",
    "Item 1A. Risk Factors", "Synthco faces supply risks across its regions and its field service network.", "Item 1.01 Entry into an agreement",
    "Synthco entered an agreement worth $4 million with a synthetic customer for units.", "SIGNATURES", "Signed."].join("\n");
  assert.deepEqual(M.itemNumbers(X.secBody(filing)), ["1", "1A", "1.01"]);
  const only = M.cutManifest({ kind: "sec", filing, exhibit: "" }, "Item 1A. Risk Factors Item 1.012 x", { budget: 2500 });
  assert.deepEqual(detail(only).items.out, ["1", "1.01"]);
  assert.equal(X.ITEM_RE.lastIndex, 0);
  // What the builder read counts the line and "EX-99.1: " label it puts before the exhibit: a filing and exhibit that fit are kept whole,
  // never more characters than were read.
  const k8fit = ["FORM 8-K", "Item 2.02 Results of Operations and Financial Condition", "Synthco furnished its quarterly results as Exhibit 99.1.",
    "Item 9.01 Financial Statements and Exhibits", "99.1 Press release of Synthco.", "SIGNATURES", "Signed."].join("\n");
  const fit = M.cutManifest({ kind: "sec", filing: k8fit, exhibit: LEAD.join("\n") }, X.secExcerpt(k8fit, LEAD.join("\n"), 2500), { budget: 2500 });
  assert.deepEqual([fit.rebuilt, fit.items_doc, fit.chars_out], [1, 2, fit.chars_in], JSON.stringify([fit.chars_in, fit.chars_out]));
  for (const n of secs) {
    const s = M.cutManifest(n.doc, n.r.excerpt, { title: n.item.title, budget: n.b });
    assert.ok(s.chars_out <= s.chars_in, `${n.d.id} ${n.b}: kept ${s.chars_out} of ${s.chars_in}`);
  }
});

test("CM-5: an unanchored page: the whole text, no tail, at most 2,500 characters whatever the budget, rebuilt", async () => {
  const un = (await notedDocs()).filter((n) => n.d.url.includes("/unanchored-"));
  assert.equal(un.length, 2 * BUDGETS.length);
  for (const n of un) {
    const m = M.cutManifest(n.doc, n.r.excerpt, { title: n.item.title, budget: n.b });
    assert.deepEqual([m.anchored, detail(m).start, m.tail_chars, m.tail_sections, m.chars_in, m.budget, m.rebuilt], [0, null, 0, 0, n.doc.text.length, n.b, 1], `${n.d.id} ${n.b}`);
    assert.ok(m.chars_out <= X.UNANCHORED_CHARS);
  }
});

test("CM-6: a feed body: chrome dropped, its tail cut; rebuilt 1, then 0 after the body changes or at another budget", () => {
  const all = feeds();
  for (const f of all) {
    const m = M.cutManifest(f.doc, f.excerpt, { title: f.d.title, budget: f.b });
    assert.equal(m.rebuilt, f.doc.text.length > M.MANIFEST_INPUT ? m.rebuilt : 1, `${f.d.id} ${f.b}`);
    assert.equal(m.anchored, null);
  }
  const chrome = all.find((f) => f.d.body.startsWith(`${f.d.title}\nContent Import\nGeneral\n`) && f.b === 2500);
  const m = M.cutManifest(chrome.doc, chrome.excerpt, { title: chrome.d.title, budget: 2500 });
  assert.equal(m.rebuilt, 1);
  assert.equal(m.chars_in, chrome.d.body.length - `${chrome.d.title}\nContent Import\nGeneral\n`.length, "the chrome lines are not read");
  assert.deepEqual(detail(m).tail.headings, ["About Synthco"]);
  const changed = { kind: "feed", text: chrome.d.body.replace("Synthco Inc. today announced", "Synthco Inc. said on Monday") };
  assert.equal(M.cutManifest(changed, chrome.excerpt, { title: chrome.d.title, budget: 2500 }).rebuilt, 0, "the body changed after its excerpt");
  const long = all.filter((f) => f.d.body.length > 9000 && f.d.body.length < M.MANIFEST_INPUT);
  const a = long.find((f) => f.b === 2500), b = long.find((f) => f.b === 6000 && f.d === a.d);
  assert.notEqual(a.excerpt, b.excerpt);
  assert.equal(M.cutManifest(a.doc, a.excerpt, { title: a.d.title, budget: 6000 }).rebuilt, 0, "a budget mismatch shows as rebuilt 0");
});

test("CM-7: a PDF: its pages, rebuilt from pdfExcerpt(), the page count in the detail; a Federal Register record: its head and supplementary text", async () => {
  const all = await notedDocs();
  const pdfs = all.filter((n) => n.doc.kind === "pdf");
  assert.equal(pdfs.length, 6 * BUDGETS.length);
  for (const n of pdfs) {
    const m = M.cutManifest(n.doc, n.r.excerpt, { title: n.item.title, budget: n.b });
    const d = detail(m);
    assert.deepEqual([m.rebuilt, m.anchored, m.tail_sections, m.items_doc, d.pages, m.chars_in], [1, null, 0, 0, n.doc.pages.length, n.doc.pages.join("\n").length], `${n.d.id} ${n.b}`);
  }
  const own = await pdfText([pdfBytes(corpus().find((d) => d.kind === "pdf").pages)]);
  assert.equal(M.cutManifest({ kind: "pdf", pages: own.pages }, X.pdfExcerpt(own.pages, 2500), { budget: 2500 }).rebuilt, 1);
  for (const n of all.filter((x) => x.doc.kind === "fedreg")) {
    const m = M.cutManifest(n.doc, n.r.excerpt, { title: n.item.title, budget: n.b });
    assert.deepEqual([m.rebuilt, m.chars_in, detail(m).parts.map((p) => p.part)], [1, n.doc.head.length + 1 + n.doc.supplementary.length, ["head", "supplementary"]],
      "the head, the line before the supplementary text, and that text");
    assert.ok(m.chars_out <= m.chars_in, `${n.d.id} ${n.b}: kept ${m.chars_out} of ${m.chars_in}`);
  }
  assert.throws(() => M.cutManifest({ kind: "html", text: "x" }, "x"), /unknown document kind/);
});

// --- CM-8, CM-9, CM-12: caps, the anchor copy, the shared filing-item pattern -------------------------------
test("CM-8: detail_json: at most 8 headings of 80 characters and 20 item numbers each way, never over 4,000 characters (headings, items, then parts give way)", () => {
  const cautions = Array.from({ length: 10 }, (_, k) => [`Cautionary Statements ${"\u0001".repeat(60)}${String(k).padStart(9, "x")}`, "Some words follow here."]).flat();
  const items = Array.from({ length: 30 }, (_, k) => [`Item ${1 + Math.floor(k / 5)}.0${k % 5}`, "Synthco reports a synthetic event."]).flat();
  const filing = ["FORM 8-K", ...items, "SIGNATURES", "Signed."].join("\n");
  const m = M.cutManifest({ kind: "sec", filing, exhibit: release(...cautions) }, "Synthetic excerpt.", { budget: 2500 });
  const d = detail(m);
  assert.equal(m.items_doc, 30);
  assert.deepEqual([d.items.doc.length, d.items.out.length, m.items_out], [20, 20, 30]);
  assert.equal(m.tail_sections, 10);
  assert.equal(d.tail.headings.length, 8);
  assert.ok(d.tail.headings.every((h) => h.length === 80 && h.startsWith("Cautionary Statements")), "cut at 80 characters");
  assert.ok(m.detail_json.length <= M.DETAIL_MAX, String(m.detail_json.length));
  // Over the cap: headings go first, then the item lists, then the parts.
  const big = { v: 1, kind: "sec", start: null, full_chars: 9, tail: { chars: 1, sections: 8, headings: Array(8).fill("\u0001".repeat(80)) },
    items: { doc: Array(20).fill("9.01"), out: Array(20).fill("9.01") }, parts: [{ part: "filing", chars: 1, sents: 1, kept: 1, long: 0 }] };
  const one = JSON.parse(M.detailJson(big));
  assert.deepEqual([one.clipped, one.tail.headings, one.items.doc.length], [1, [], 20]);
  const huge = { ...big, items: { doc: Array(20).fill("x".repeat(200)), out: [] } };
  assert.deepEqual(JSON.parse(M.detailJson(huge)).items, { doc: [], out: [] });
  const worst = { ...big, parts: Array(60).fill({ part: "x".repeat(80), chars: 1, sents: 1, kept: 1, long: 0 }) };
  assert.deepEqual(JSON.parse(M.detailJson(worst)).parts, []);
  assert.deepEqual(JSON.parse(M.detailJson({ v: 1, kind: "page", parts: [], tail: {}, items: {}, pad: "x".repeat(5000) })), { v: 1, kind: "page", clipped: 1 });
  for (const x of [big, huge, worst]) assert.ok(M.detailJson(x).length <= M.DETAIL_MAX);
});

test("CM-9: anchorStart() finds excerptInfo()'s anchor on every corpus page, for its title, another title, no title and a heading alone", () => {
  const titles = (d) => [d.title, "Quite different words entirely here", "", "Synthco reports"];
  let anchored = 0, not = 0;
  for (const d of corpus().filter((x) => x.kind === "page")) {
    const text = X.htmlToText(d.html);
    for (const heading of [X.firstHeading(d.html), ""]) {
      for (const title of titles(d)) {
        const start = M.anchorStart(text, title, heading);
        for (const b of BUDGETS) {
          const info = X.excerptInfo(text, title, heading, b);
          assert.equal(start >= 0, info.anchored, `${d.id} "${title}" ${b}`);
          if (start >= 0) assert.equal(X.pickText(X.cutTail(text.slice(start)), b, X.LEAD_CHARS), info.excerpt, `${d.id} "${title}" ${b}`);
        }
        if (start >= 0) anchored++; else not++;
      }
    }
  }
  assert.ok(anchored > 10 && not > 10, `${anchored} anchored, ${not} not`);
});

test("CM-12: the shared ITEM_RE is never stepped: its lastIndex is 0 after every cutManifest() over the corpus, and the module only reads it through matchAll", async () => {
  X.ITEM_RE.lastIndex = 0;
  let n = 0;
  for (const x of await notedDocs()) {
    M.cutManifest(x.doc, x.r.excerpt, { title: x.item.title, budget: x.b });
    assert.equal(X.ITEM_RE.lastIndex, 0, `${x.d.id} ${x.b}`);
    n++;
  }
  for (const f of feeds()) { M.cutManifest(f.doc, f.excerpt, { title: f.d.title, budget: f.b }); assert.equal(X.ITEM_RE.lastIndex, 0); n++; }
  assert.ok(n >= 100, String(n));
  const code = readFileSync(new URL("cut-manifest.js", SRC), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(code, /ITEM_RE\s*\.\s*(?:exec|test|lastIndex)|\.(?:match|replace|search|split)\(\s*ITEM_RE/);
  assert.match(code, /\.matchAll\(ITEM_RE\)/);
});

// --- The write: CM-OFF, CM-6 (the feed keeper), CM-F1, XD-3 ----------------------------------------------------
const AT = "2026-01-05T12:00:00.000Z";
const hex = (v) => createHash("sha256").update(v).digest("hex");
const XD = JSON.parse(readFileSync(new URL("./fixtures/excerpt-digests.json", import.meta.url), "utf8"));
const digest = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, sha(v)]));
const enrichDigest = (e) => ({ result: sha(e.result), rows: sha(e.rows) });
const drain = () => X.takeKept({ docs: 1e6 });
const rows = (env, q, ...a) => env.DB.db.prepare(q).all(...a).map((r) => ({ ...r }));
const count = (env, table) => rows(env, `SELECT COUNT(*) AS n FROM ${table}`)[0].n;
const newEnv = (extra = {}) => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra });
// A D1 wrapper: `seen` lists every SQL text, `batches` each batch's statement count; hooks.prepare(sql) may throw.
function wrapDb(d, hooks = {}) {
  const seen = [], batches = [];
  return new Proxy(d, {
    get(t, k) {
      if (k === "seen") return seen;
      if (k === "batches") return batches;
      if (k === "prepare") return (q) => { seen.push(q); hooks.prepare?.(q); return t.prepare(q); };
      if (k === "batch") return (s) => { batches.push(s.length); return t.batch(s); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
async function quiet(fn) {
  const out = { warns: [], errors: [] };
  const w = mock.method(console, "warn", (x) => { out.warns.push(String(x)); });
  const e = mock.method(console, "error", (x) => { out.errors.push(String(x)); });
  try { out.value = await fn(); } finally { w.mock.restore(); e.mock.restore(); }
  return out;
}
let seq = 0;
function addItem(env, o = {}) {
  const n = ++seq;
  const r = { url: `https://example.com/syn/cm/${n}`, title: `Synthetic item ${n}`, excerpt: null, excerpt_status: null, excerpt_at: null, source_key: "syn_src",
    nm_rowid: 700_000 + n, universe: "u1", ...o };
  return Number(env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      excerpt, excerpt_status, excerpt_at, universe_id) VALUES (?, ?, 'TST', ?, ?, NULL, NULL, ?, 1, ?, 'pending', ?, ?, ?, ?)`)
    .run(r.nm_rowid, r.source_key, r.url, r.title, AT, AT, r.excerpt, r.excerpt_status, r.excerpt_at, r.universe).lastInsertRowid);
}
const PAGE_TITLE = "Synthco supply agreement";
const PAGE_TEXT = `${PAGE_TITLE}\n${release("Forward-Looking Statements", "This release contains forward-looking statements.")}`;
const pageEntry = (id, o = {}) => ({ pipeline: "coverage", item_id: id, at: AT, status: "ok", title: PAGE_TITLE, budget: 2500, cap: 2500,
  excerpt: X.excerptInfo(PAGE_TEXT, PAGE_TITLE, "", 2500).excerpt, doc: { kind: "page", text: PAGE_TEXT, heading: "" }, ...o });
const SWITCHES = [[{}, true], [{ CUT_MANIFEST: "on" }, true], [{ CUT_MANIFEST: "yes" }, true], [{ CUT_MANIFEST: "off" }, false], [{ CUT_MANIFEST: " OFF " }, false]];

test("CM-OFF: unset, on or any value but off, the end-of-tick stage writes one cut record per kept read, tied to its document by hash; off writes the documents and prepares no cut statement", async () => {
  for (const [sw, on] of SWITCHES) {
    drain();
    const base = newEnv(sw);
    const env = { ...base, DB: wrapDb(base.DB) };
    assert.deepEqual(enrichDigest(await enrichScenario(X, env)), XD.enrich, JSON.stringify(sw));
    assert.equal(count(base, "doc_cuts"), 0, "enrich() itself writes none");
    for (let k = 0; k < 3; k++) await textStages(env, { now: Date.now() });
    const docs = rows(base, "SELECT id, pipeline, item_id, excerpt_sha, source_kind, fetched_at, universe_id FROM doc_texts ORDER BY id");
    assert.equal(docs.length, 13);
    const cuts = rows(base, "SELECT * FROM doc_cuts ORDER BY id");
    assert.equal(M.cutManifestOn(sw), on);
    if (!on) {
      assert.equal(cuts.length, 0, JSON.stringify(sw));
      assert.ok(!env.DB.seen.some((q) => q.includes("doc_cuts")), "no cut statement");
      continue;
    }
    assert.deepEqual(cuts.map((c) => [c.doc_id, c.pipeline, c.item_id, c.excerpt_sha, c.source_kind, c.at, c.universe_id]),
      docs.map((d) => [d.id, d.pipeline, d.item_id, d.excerpt_sha, d.source_kind, d.fetched_at, d.universe_id]), "one per document, the same batch's");
    assert.ok(cuts.every((c) => c.v === 1 && c.rebuilt === 1 && c.budget === 2500 && c.detail_json.length <= M.DETAIL_MAX), JSON.stringify(cuts.map((c) => c.rebuilt)));
    const items = new Map(rows(base, "SELECT id, excerpt FROM items").map((i) => [i.id, i.excerpt]));
    for (const c of cuts) assert.equal(c.chars_out, items.get(c.item_id).length);
    assert.deepEqual(cuts.filter((c) => c.source_kind === "sec").map((c) => c.items_doc > 0), [true, true, true]);
    assert.deepEqual(cuts.filter((c) => c.source_kind !== "page").map((c) => c.anchored), Array(6).fill(null));
  }
});

// A news-monitor stand-in with the body column.
function feedEnv(extra = {}) {
  const news = new FakeD1();
  news.exec("CREATE TABLE items (source_key TEXT, url TEXT, title TEXT, published TEXT, category TEXT, first_seen TEXT, notified INTEGER, body TEXT)");
  return { DB: zenithDb(), NEWS: news, ...TOKENS, ...extra };
}
// A zenith row whose feed carried its text: the excerpt ingest built at `budget` from the corpus body; news-monitor holds `body`.
function feedItem(env, d, { url, budget, body = d.body }) {
  const nm = Number(env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, first_seen, notified, body) VALUES ('syn_src', ?, ?, ?, 1, ?)")
    .run(url, d.title, AT, body).lastInsertRowid);
  return addItem(env, { url, title: d.title, nm_rowid: nm, excerpt: X.feedText(d.body, d.title, budget).excerpt, excerpt_status: "feed" });
}

test("CM-6: the feed keeper's cut records: rebuilt 1 at the row's text-class budget, 0 when the news-monitor body changed after ingest; aux reads and the admin SEC refresh get theirs; an identical keep adds nothing", async () => {
  drain();
  const env = feedEnv({ TEXT_BUDGETS: "class", CONTACT_EMAIL: SYN_CONTACT });
  const long = corpus().find((d) => d.kind === "feed" && d.body.length > 9000 && d.body.length < M.MANIFEST_INPUT);
  assert.notEqual(X.feedText(long.body, long.title, 2500).excerpt, X.feedText(long.body, long.title, 6000).excerpt);
  const wire = feedItem(env, long, { url: "https://www.prnewswire.com/syn/cm-1", budget: 6000 });
  const press = feedItem(env, long, { url: "https://example.com/syn/cm-2", budget: 2500 });
  const changed = feedItem(env, long, { url: "https://example.com/syn/cm-3", budget: 2500, body: long.body.replace("Synthco Inc. today announced", "Synthco Inc. said on Monday") });
  await D.docStoreTick(env, { now: Date.parse(AT) });
  const cut = (id) => rows(env, "SELECT k.budget, k.rebuilt, k.source_kind, k.excerpt_sha, i.excerpt FROM doc_cuts k JOIN items i ON i.id = k.item_id WHERE k.item_id = ?", id);
  assert.deepEqual(cut(wire).map((c) => [c.budget, c.rebuilt, c.source_kind, c.excerpt_sha === hex(c.excerpt)]), [[6000, 1, "feed", true]], "a wire row: 6,000");
  assert.deepEqual(cut(press).map((c) => [c.budget, c.rebuilt]), [[2500, 1]]);
  assert.deepEqual(cut(changed).map((c) => [c.budget, c.rebuilt]), [[2500, 0]], "the body changed after its excerpt");
  // An aux page read: the cap it applied is its budget; tied to page_excerpt.
  const page = fetched().find((d) => d.kind === "page");
  env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (900001, 'managed_syn_src', 'synthco', 'Synthco', 'private', ?, ?, NULL, NULL, ?, ?, 'pending', 0, 0)`)
    .run(page.url, page.title, AT, AT);
  assert.equal((await withFetch(() => enrichAuxText(env, { now: Date.parse(AT) }))).ok, 1);
  await textStages(env, { now: Date.parse(AT) });
  const a = rows(env, "SELECT k.rebuilt, k.excerpt_sha, a.page_excerpt, a.page_cap, k.budget, k.chars_out FROM doc_cuts k JOIN aux_items a ON a.id = k.item_id WHERE k.pipeline = 'aux'");
  assert.deepEqual(a.map((c) => [c.rebuilt, c.excerpt_sha === hex(c.page_excerpt), c.chars_out === c.page_excerpt.length, c.budget === c.page_cap]), [[1, true, true, true]]);
  // The admin SEC refresh keeps inline, with its cut records.
  const secs = fetched().filter((d) => d.kind === "sec").slice(0, 2);
  const ids = secs.map((d) => addItem(env, { url: d.url, title: d.title }));
  assert.equal((await withFetch(() => X.refreshSecExcerpts(env, { limit: 5 }))).ok, 2);
  const s = rows(env, `SELECT k.item_id, k.rebuilt, k.items_doc FROM doc_cuts k WHERE k.pipeline = 'coverage' AND k.item_id IN (${ids.join(", ")}) ORDER BY k.item_id`);
  assert.deepEqual(s.map((c) => [c.item_id, c.rebuilt, c.items_doc]), ids.map((id) => [id, 1, 3]));
  // The same document and excerpt again: nothing new; another excerpt of the same document: one more cut record.
  const before = count(env, "doc_cuts");
  const id = addItem(env, { excerpt: "x", excerpt_status: "ok", excerpt_at: AT });
  assert.deepEqual(await D.keepFetched(env, [pageEntry(id)]), { kept: 1, same: 0, failed: 0, timed_out: 0 });
  // The identical keep is one batch of the document and its cut record that the database takes as it is (no refusal, no fallback, no warning).
  const counted = { ...env, DB: wrapDb(env.DB) };
  const again = await quiet(() => D.keepFetched(counted, [pageEntry(id)]));
  assert.deepEqual(again.value, { kept: 0, same: 1, failed: 0, timed_out: 0 });
  assert.deepEqual([counted.DB.batches, again.warns, again.errors], [[2], [], []], "an identical keep adds nothing and is not refused");
  assert.equal(count(env, "doc_cuts"), before + 1);
  assert.equal((await D.keepFetched(env, [pageEntry(id, { excerpt: "Another synthetic excerpt." })])).same, 1, "the document is not new");
  assert.equal(count(env, "doc_cuts"), before + 2);
});

test("CM-F1: a manifest that throws, a cut statement that cannot be prepared, or a cut row the database refuses keeps the document alone; enrich() writes the recorded rows", async () => {
  drain();
  const env = newEnv();
  const id = addItem(env, { excerpt: "x", excerpt_status: "ok", excerpt_at: AT });
  const throwing = pageEntry(id, { doc: { kind: "page", text: PAGE_TEXT, get heading() { throw new Error("synthetic manifest failure"); } } });
  const r = await quiet(() => D.keepFetched(env, [throwing]));
  assert.deepEqual(r.value, { kept: 1, same: 0, failed: 0, timed_out: 0 });
  assert.deepEqual([count(env, "doc_texts"), count(env, "doc_cuts")], [1, 0]);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warns.length <= 1 && r.warns.every((w) => w.startsWith("document store:")), JSON.stringify(r.warns));
  // The cut statement cannot be prepared.
  const id2 = addItem(env, { excerpt: "x", excerpt_status: "ok", excerpt_at: AT });
  const noPrep = { ...env, DB: wrapDb(env.DB, { prepare: (q) => { if (q.includes("INTO doc_cuts")) throw new Error("synthetic prepare failure"); } }) };
  assert.deepEqual((await quiet(() => D.keepFetched(noPrep, [pageEntry(id2)]))).value, { kept: 1, same: 0, failed: 0, timed_out: 0 });
  assert.deepEqual([count(env, "doc_texts"), count(env, "doc_cuts")], [2, 0]);
  // The database refuses the cut row (its table missing): the batch rolls back and the document is kept alone.
  drain();
  const gone = newEnv();
  gone.DB.exec("DROP TABLE doc_cuts");
  assert.deepEqual(enrichDigest(await enrichScenario(X, gone)), XD.enrich);
  const t = await quiet(async () => { const out = []; for (let k = 0; k < 3; k++) out.push(await textStages(gone, { now: Date.now() })); return out; });
  assert.deepEqual(t.value.map((x) => x.docs.reads.failed), [0, 0, 0]);
  assert.equal(count(gone, "doc_texts"), 13, "every document kept");
  assert.deepEqual(t.errors, []);
  assert.ok(t.warns.every((w) => w.startsWith("document store:")), JSON.stringify(t.warns));
});

test("XD-3: the builders, then two enrich() ticks each followed by textStages() (the cut record computed in this isolate), then the builders again: every digest equals the record", async () => {
  const builders = async () => digest(await builderOutputs(X, pdfText));
  assert.deepEqual(await builders(), XD.builders, "before");
  for (let tick = 0; tick < 2; tick++) {
    drain();
    const env = newEnv();
    assert.deepEqual(enrichDigest(await enrichScenario(X, env)), XD.enrich, `tick ${tick + 1}`);
    for (let k = 0; k < 3; k++) await textStages(env, { now: Date.now() });
    assert.equal(count(env, "doc_cuts"), 13, "the manifests ran");
    assert.equal(X.ITEM_RE.lastIndex, 0);
    assert.deepEqual(await builders(), XD.builders, `after tick ${tick + 1}`);
  }
  assert.deepEqual(digest(await readResults(X)), XD.reads, "every fetchExcerpt() result");
});

// --- CM-11: the item record and its page ---------------------------------------------------------------------
const plan = (db, q) => db.db.prepare(`EXPLAIN QUERY PLAN ${q}`).all().map((r) => r.detail);
const record = (db, id) => loadItemRecord(db, { kind: "coverage", id, universe: "u1" });
const view = async (db, id) => String((await itemView({ auth: { ok: true }, env: { DB: db }, url: new URL(`https://zenith.test/p/item?kind=coverage&id=${id}`),
  tickers: ["TST"], who: { actor: "app" }, now: Date.parse(AT) })).body);

test("CM-11: the item record lists the item's cut records (newest five, this universe's, counts and short headings only), the page one escaped line each; a failed read is unavailable and the rest identical", async () => {
  drain();
  const env = newEnv();
  const id = addItem(env, { excerpt: "Synthetic excerpt.", excerpt_status: "ok", excerpt_at: AT });
  assert.deepEqual((await record(env.DB, id)).cuts, { status: "ok", rows: [], more: false });
  assert.ok(!(await view(env.DB, id)).includes("What the excerpt left out"), "no line without a cut record");
  // A page whose cut tail heading holds markup, then a filing with an item left out (a hand-written excerpt: rebuilt 0).
  const text = `${PAGE_TITLE}\n${release("Safe Harbor <b>syn</b>", "A backlog of $9 million may change.")}`;
  await D.keepFetched(env, [pageEntry(id, { excerpt: X.excerptInfo(text, PAGE_TITLE, "", 2500).excerpt, doc: { kind: "page", text, heading: "" } })]);
  const filing = ["FORM 8-K", "Item 2.02 Results of Operations.", "Synthco reported revenue of $4 million for a synthetic quarter.",
    "Item 5.02 Departure of Officers.", "Synthco named a synthetic officer.", "SIGNATURES", "Signed."].join("\n");
  await D.keepFetched(env, [{ pipeline: "coverage", item_id: id, at: AT, status: "ok", title: "8-K: Synthco", budget: 2500,
    excerpt: "Item 2.02 Results of Operations. Synthco reported revenue of $4 million for a synthetic quarter.", doc: { kind: "sec", filing, exhibit: "" } }]);
  // Another universe's cut record of the same item id is never listed.
  env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, parts_json, body)
    VALUES ('u2', 'coverage', ?, 'page', 'ok', ?, ?, 3, 3, 3, 0, '{}', 'abc')`).run(id, AT, "c".repeat(64));
  const other = env.DB.db.prepare("SELECT id FROM doc_texts WHERE universe_id = 'u2'").get().id;
  env.DB.db.prepare(`INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out, anchored, cut_any, rebuilt,
    detail_json) VALUES ('u2', 'coverage', ?, ?, ?, ?, 1, 'page', 2500, 10, 5, 1, 0, 1, '{}')`).run(id, other, "d".repeat(64), AT);
  const rec = await record(env.DB, id);
  assert.equal(rec.cuts.status, "ok");
  assert.deepEqual(rec.cuts.rows.map((k) => [k.source_kind, k.items_out_list, k.headings, k.rebuilt]),
    [["sec", ["5.02"], [], 0], ["page", [], ["Safe Harbor <b>syn</b>"], 1]]);
  assert.deepEqual(Object.keys(rec.cuts.rows[0]), ["cut_id", "doc_id", "at", "source_kind", "budget", "chars_in", "chars_out", "anchored", "tail_chars", "tail_sections",
    "sent_total", "sent_kept", "sent_long", "figs_doc", "figs_out", "items_doc", "items_out", "items_out_list", "headings", "cut_any", "rebuilt", "excerpt12"]);
  const page = rec.cuts.rows[1];
  assert.deepEqual([page.figs_doc, page.figs_out, page.cut_any, page.tail_sections, page.anchored, page.excerpt12],
    [3, 1, 1, 1, 1, hex(X.excerptInfo(text, PAGE_TITLE, "", 2500).excerpt).slice(0, 12)]);
  assert.ok(!JSON.stringify(rec.cuts).includes("The agreement covers") && !("detail_json" in page), "counts and headings only, never the text");
  // The page: one line per cut record, escaped.
  const html = await view(env.DB, id);
  assert.equal((html.match(/What the excerpt left out: /g) || []).length, 2);
  assert.ok(html.includes(`kept ${page.chars_out.toLocaleString("en-US")} of ${page.chars_in.toLocaleString("en-US")} characters; 1 figure, 0 long figure sentences not shown; cut at &quot;Safe Harbor &lt;b&gt;syn&lt;/b&gt;&quot;.`), "the page line");
  assert.ok(html.includes("filing items 5.02") && !html.includes("<b>syn</b>"), "the filing line; escaped");
  assert.ok(!html.includes("The agreement covers"), "no text on the page");
  // Six cut records: the newest five and more.
  for (let k = 0; k < 4; k++) await D.keepFetched(env, [pageEntry(id, { excerpt: `Synthetic excerpt ${k}.` })]);
  const many = await record(env.DB, id);
  assert.deepEqual([many.cuts.rows.length, many.cuts.more], [5, true]);
  assert.ok((await view(env.DB, id)).includes("More cut records are stored; showing the newest 5."));
  // The read throws: unavailable, the rest of the record identical.
  const failing = wrapDb(env.DB, { prepare: (q) => { if (q === CUTS_SQL) throw new Error("synthetic read failure"); } });
  const bad = await record(failing, id);
  assert.deepEqual(bad, { ...many, cuts: { status: "unavailable", rows: [], more: false } });
  assert.ok((await view(failing, id)).includes(CUTS_UNAVAILABLE));
  // /v1/item carries cuts; the read searches doc_cuts by its item index.
  const r = await worker.fetch(new Request(`https://zenith.test/v1/item?kind=coverage&id=${id}`, { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).cuts.rows.length, 5);
  assert.deepEqual(plan(env.DB, CUTS_SQL), ["SEARCH k USING INDEX doc_cuts_item (pipeline=? AND item_id=?)"]);
});

// --- CM-10: the text_cuts tile -----------------------------------------------------------------------------------
let claims = 0;
// A coverage grade stored at `at`, its stamp and the input it was served (with text unless text: false).
function servedGrade(env, { at, universe = "u1", text = true } = {}) {
  const id = addItem(env, { universe });
  const g = Number(env.DB.db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, confidence, read_source, graded_at, universe_id)
    VALUES (?, 'TST', 'syn_run', 'r-test', 'm', 75, 'digest', 'synthetic why', '[]', 0.8, 1, ?, ?)`).run(id, at, universe).lastInsertRowid);
  const n = ++claims;
  const textSha = text ? hex(`Synthetic served excerpt ${n}.`) : null;
  const input = Number(env.DB.db.prepare(`INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, claim_id, payload_sha, meta_json, at, text_sha, text_chars)
    VALUES (?, 'coverage', 'claim', 'served', ?, ?, ?, '{}', ?, ?, ?)`).run(universe, id, `syn_claim_${n}`, "e".repeat(64), at, textSha, text ? 120 : 0).lastInsertRowid);
  env.DB.db.prepare(`INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, input_id, tie, via, at) VALUES ('coverage', ?, ?, ?, ?, 'claim', 'grader', ?)`)
    .run(g, universe, id, input, at);
  return { id, textSha };
}
// A stored document of the item and a cut record of the given excerpt hash.
function cutRecord(env, { id, textSha }, { pipeline = "coverage", figs_out = 0, items_out = 0 } = {}) {
  const n = ++claims;
  const doc = Number(env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, parts_json, body)
    VALUES ('u1', ?, ?, 'page', 'ok', ?, ?, 3, 3, 3, 0, '{}', 'abc')`).run(pipeline, id, AT, hex(`syn doc ${n}`)).lastInsertRowid);
  env.DB.db.prepare(`INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out, anchored,
      figs_doc, figs_out, items_doc, items_out, cut_any, rebuilt, detail_json) VALUES ('u1', ?, ?, ?, ?, ?, 1, 'page', 2500, 10, 5, 1, 9, ?, 3, ?, ?, 1, '{}')`)
    .run(pipeline, id, doc, textSha, AT, figs_out, items_out, figs_out > 0 || items_out > 0 ? 1 : 0);
}

test("CM-10: text_cuts: the day's coverage grades through their served input to its newest cut record; value = left out a figure or a filing item, expect = with a cut record; ok on a clean day, warn when 5 had text and none a cut record; never red; the plan reads only the day's grades", async () => {
  const env = newEnv();
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10); // yesterday, so GET /v1/ledger shows it
  const at = (h) => `${day}T${String(h).padStart(2, "0")}:10:00.000Z`;
  const tile = (e = env) => textCutsCheck({ db: e.DB, day, universe: "u1" });
  const zero = { graded: 0, with_text: 0, with_manifest: 0, cut_figure: 0, cut_item: 0, cut_any: 0, share_pct: 0 };
  assert.deepEqual(await tile(), { status: "ok", value: 0, expect: 0, detail: zero });
  cutRecord(env, servedGrade(env, { at: at(1) }), { figs_out: 2 });
  cutRecord(env, servedGrade(env, { at: at(5) }), { items_out: 1 });
  const c = servedGrade(env, { at: at(9) });
  cutRecord(env, c, { figs_out: 3 });
  cutRecord(env, c); // the newest cut record of an excerpt is the one counted
  const d = servedGrade(env, { at: at(12) });
  cutRecord(env, d, { pipeline: "aux", figs_out: 4 }); // an aux document's cut record is not a coverage one
  servedGrade(env, { at: at(23), text: false });
  cutRecord(env, servedGrade(env, { at: `${new Date(Date.parse(at(1)) - 86_400_000).toISOString().slice(0, 10)}T23:59:00.000Z` }), { figs_out: 1 }); // the day before
  cutRecord(env, servedGrade(env, { at: at(3), universe: "u2" }), { figs_out: 1 }); // another universe
  assert.deepEqual(await tile(), { status: "ok", value: 2, expect: 3,
    detail: { graded: 5, with_text: 4, with_manifest: 3, cut_figure: 1, cut_item: 1, cut_any: 2, share_pct: 67 } });
  // Warn: CUTS_WARN_TEXT grades served text and none has a cut record.
  const bare = newEnv();
  for (let k = 0; k < CUTS_WARN_TEXT - 1; k++) servedGrade(bare, { at: at(2) });
  assert.equal((await tile(bare)).status, "ok", "four is not enough to judge");
  servedGrade(bare, { at: at(2) });
  assert.deepEqual(await tile(bare), { status: "warn", value: 0, expect: 0, detail: { ...zero, graded: 5, with_text: 5 } });
  // In the daily run, its label on GET /v1/ledger.
  assert.ok(C.CHECKS.includes("text_cuts"));
  const r = await C.runChecks(env, { now: Date.now(), day, dry: false, deps: {} });
  assert.deepEqual(r.rows.find((x) => x.check_id === "text_cuts").status, "ok");
  const v = await worker.fetch(new Request("https://zenith.test/v1/ledger", { headers: { authorization: `Bearer ${TOKENS.APP_TOKEN}` } }), env);
  assert.deepEqual((await v.json()).tiles.find((x) => x.id === "text_cuts"),
    { id: "text_cuts", label: "Graded items whose excerpt left out a figure or a filing item", status: "ok", value: 2, expect: 3 });
  // The plan: the day's grades by idx_grades_graded_at, then keys and indexes only; the write searches the document by its unique index.
  const p = plan(env.DB, TEXT_CHECK_SQL.cuts);
  for (const want of ["SEARCH g USING INDEX idx_grades_graded_at (graded_at>? AND graded_at<?)", "SEARCH s USING INDEX sqlite_autoindex_grade_stamps_1 (pipeline=? AND grade_id=?)",
    "SEARCH c USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN", "SEARCH k USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN", "SEARCH x USING INDEX doc_cuts_excerpt (excerpt_sha=?)"]) {
    assert.ok(p.includes(want), `${want}: ${p.join(" | ")}`);
  }
  assert.ok(p.every((x) => !/^SCAN|AUTOMATIC|TEMP B-TREE/.test(x)), p.join(" | "));
  assert.deepEqual(plan(env.DB, D.CUT_SQL), ["SEARCH d USING INDEX sqlite_autoindex_doc_texts_1 (pipeline=? AND item_id=? AND sha=?)"]);
});
