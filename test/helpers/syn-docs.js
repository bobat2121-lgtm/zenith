// Synthetic documents for the excerpt and document-store tests. Seeded and generated: no real
// text, name, title or URL. The corpus holds release pages with boilerplate tails ("About"
// sections cut and kept, forward-looking statements, contacts), a flattened table sentence over
// half a budget, unanchored pages, SEC filings (an 8-K with Items 2.02 / 5.02 / 9.01 and an
// EX-99.1, a 10-Q with a contents table, a filing whose exhibit is only in the filing index),
// PDFs built with buildPdf/simplePdf, Federal Register records with their GPO text, feed bodies,
// and CJK, emoji and 400,000-character texts. Hosts: example.com, www.sec.gov (CIKs 999xxxx,
// accessions starting 999), www.federalregister.gov and www.govinfo.gov.
//   corpus()        the documents, in a fixed order, each { id, kind, title, url, ... }
//   fetchStub()     a fetch that answers every corpus URL as its host would; anything else is 404
//   withFetch(f)    runs f with globalThis.fetch set to fetchStub()
//   builderOutputs  every pure excerpt builder over every document and budget (deep JSON)
//   readResults     fetchExcerpt over every fetched document and budget, through the stub
//   enrichScenario  one enrich() tick over a database of corpus items: its result and the rows
// sha256 digests of these are recorded in test/fixtures/excerpt-digests.json.
import { createHash } from "node:crypto";
import { simplePdf } from "./pdf.js";

export const BUDGETS = [2500, 6000, 8000];
export const SYN_CONTACT = "syn-contact@example.com";
export const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];

const WORDS = ("the company said its new line of units will ship to customers in several regions after a review by the board while " +
  "team plans expand capacity at plant with partners under program update service network product launch schedule pilot phase " +
  "design build test supply agreement first second next quarter year group office field site work order").split(" ");

function sentence(rnd, n = 8 + Math.floor(rnd() * 14)) {
  const w = [];
  for (let i = 0; i < n; i++) w.push(pick(rnd, WORDS));
  const s = w.join(" ");
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}
function figure(rnd) {
  const n = (a, b) => Math.floor(a + rnd() * (b - a));
  return pick(rnd, [
    () => `Revenue rose to $${n(5, 95)}.${n(0, 9)} million, up ${n(3, 60)}% from a year earlier.`,
    () => `The order covers ${n(100, 990)} units worth about $${n(1, 40)}.${n(0, 9)} million in total.`,
    () => `Gross margin was ${n(20, 55)}.${n(0, 9)}% for the quarter, against ${n(20, 55)}% a year ago.`,
    () => `Backlog reached $${n(50, 900)} million at quarter end, with ${n(5, 80)} new customers added.`,
    () => `Operating expenses fell ${n(2, 30)} percent to $${n(2, 60)} million as the plant reached ${n(60, 99)}% use.`,
    () => `The agreement runs ${n(2, 9)} years and is valued at up to $${n(1, 9)}.${n(0, 9)} billion.`,
  ])();
}
function paragraph(rnd, figures = 0.35) {
  const out = [];
  for (let i = 0, n = 2 + Math.floor(rnd() * 4); i < n; i++) out.push(rnd() < figures ? figure(rnd) : sentence(rnd));
  return out.join(" ");
}
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const page = (title, paras, { h1 = true, head = "Synthetic site" } = {}) => `<!doctype html><html><head><title>${esc(head)}</title>
<style>.x{color:red}</style><script>var syn = 1;</script></head><body><nav>Home | News | Contact</nav>
${h1 ? `<h1>${esc(title)}</h1>` : ""}
${paras.map((p) => `<p>${esc(p)}</p>`).join("\n")}
<footer>Synthetic footer line</footer></body></html>`;

// --- Releases -------------------------------------------------------------------------------------
const TAILS = {
  fls: (rnd) => ["Forward-Looking Statements", `This release contains forward-looking statements. ${sentence(rnd)} ${sentence(rnd)}`],
  contacts: () => ["Media Contacts:", "Synthetic Person, press@example.com"],
  about_cut: (rnd) => ["About Synthco", `Synthco designs and builds units for customers in many regions. ${sentence(rnd)}`],
  about_kept: (rnd) => ["About Synthco", `${figure(rnd)} ${sentence(rnd)}`],
  about_deal: (rnd) => ["About the Transaction", `${figure(rnd)} ${sentence(rnd)}`],
  harbor: (rnd) => ["Safe Harbor Statement", sentence(rnd)],
  none: () => [],
};
function release(seed, { paras = 6, tails = ["fls"], figures = 0.35 } = {}) {
  const rnd = lcg(seed);
  const title = `Synthco reports ${pick(rnd, ["new orders", "quarterly results", "a supply agreement", "a plant update"])} number ${seed}`;
  const body = [`EXAMPLE CITY, Jan. ${1 + (seed % 27)}, 2026 -- Synthco Inc. today announced ${sentence(rnd).toLowerCase()}`];
  for (let i = 0; i < paras; i++) body.push(paragraph(rnd, figures));
  for (const t of tails) body.push(...TAILS[t](rnd), paragraph(rnd, 0));
  return { title, body };
}

// --- SEC --------------------------------------------------------------------------------------------
const SEC = "https://www.sec.gov/Archives/edgar/data";
function filing8k(seed, cik, acc) {
  const rnd = lcg(seed);
  const folder = `${SEC}/${cik}/${acc}`;
  const rel = release(seed + 1000, { paras: 5, tails: ["about_cut", "fls"] });
  const html = `<html><body><div>UNITED STATES SECURITIES AND EXCHANGE COMMISSION</div><div>FORM 8-K</div><div>CURRENT REPORT</div>
<div>Synthco Inc.</div><div>&#9744; Written communications pursuant to Rule 425 under the Securities Act</div>
<div>&#9744; Soliciting material pursuant to Rule 14a-12 under the Exchange Act</div>
<p>Item 2.02 Results of Operations and Financial Condition.</p>
<p>On January 5, 2026, Synthco Inc. issued a press release announcing its results. ${figure(rnd)} A copy is furnished as Exhibit 99.1.</p>
<p>Item 5.02 Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers.</p>
<p>${paragraph(rnd, 0.2)}</p>
<p>Item 9.01 Financial Statements and Exhibits.</p>
<table><tr><td>Exhibit No.</td><td>Description</td></tr><tr><td>99.1</td><td><a href="ex99-1.htm">Press release dated January 5, 2026</a></td></tr></table>
<p>SIGNATURES</p><p>Pursuant to the requirements of the Securities Exchange Act of 1934, the registrant has duly caused this report to be signed.</p></body></html>`;
  return { url: `${folder}/form8-k.htm`, title: `8-K: Synthco Inc. current report ${seed}`, html, exhibit: { url: `${folder}/ex99-1.htm`, html: page(rel.title, rel.body) } };
}
function filing10q(seed, cik, acc) {
  const rnd = lcg(seed);
  const toc = ["Item 1. Financial Statements 3", "Item 2. Management's Discussion and Analysis of Financial Condition 15", "Item 3. Quantitative and Qualitative Disclosures 22",
    "Item 4. Controls and Procedures 23"];
  const html = `<html><body><div>FORM 10-Q</div><div>Synthco Inc.</div><div>TABLE OF CONTENTS</div>
${toc.map((l) => `<div>${l}</div>`).join("\n")}
<p>PART I</p><p>Item 1. Financial Statements</p><p>${paragraph(rnd, 0.6)}</p><p>${paragraph(rnd, 0.6)}</p>
<p>Item 2. Management's Discussion and Analysis of Financial Condition</p><p>${paragraph(rnd, 0.5)}</p><p>${paragraph(rnd, 0.5)}</p>
<p>SIGNATURES</p><p>Signed on behalf of the registrant.</p></body></html>`;
  return { url: `${SEC}/${cik}/${acc}/form10-q.htm`, title: `10-Q: Synthco Inc. quarterly report ${seed}`, html };
}
// A filing that names Exhibit 99.1 without linking it: the exhibit is found in the filing index.
function filing6k(seed, cik, acc) {
  const rnd = lcg(seed);
  const folder = `${SEC}/${cik}/${acc}`;
  const dashed = `${acc.slice(0, 10)}-${acc.slice(10, 12)}-${acc.slice(12)}`;
  const rel = release(seed + 2000, { paras: 4, tails: ["contacts"] });
  const html = `<html><body><div>FORM 6-K</div><div>Synthco Holdings Ltd.</div><div>Form 20-F &#9746; Form 40-F &#9744;</div>
<p>${sentence(rnd)} The release is attached as Exhibit 99.1 to this report.</p><p>${paragraph(rnd, 0.3)}</p>
<p>SIGNATURES</p><p>Signed.</p></body></html>`;
  const index = `<html><body><table><tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th></tr>
<tr><td>1</td><td>Report</td><td><a href="/Archives/edgar/data/${cik}/${acc}/form6-k.htm">form6-k.htm</a></td><td>6-K</td></tr>
<tr><td>2</td><td>Release</td><td><a href="/Archives/edgar/data/${cik}/${acc}/ex991.htm">ex991.htm</a></td><td>EX-99.1</td></tr></table></body></html>`;
  return { url: `${folder}/form6-k.htm`, title: `6-K: Synthco Holdings report ${seed}`, html,
    index: { url: `${folder}/${dashed}-index.htm`, html: index }, exhibit: { url: `${folder}/ex991.htm`, html: page(rel.title, rel.body) } };
}

// --- PDF, Federal Register, feeds ---------------------------------------------------------------------
function deckPages(seed, { legal = false, header = true, pages = 5 } = {}) {
  const rnd = lcg(seed);
  const out = [["Synthco Investor Update", "January 2026"]];
  for (let k = 1; k < pages; k++) {
    const lines = header ? ["Synthco Investor Update"] : [];
    if (legal && k === 1) lines.push("Forward-Looking Statements", "This presentation contains forward-looking statements and is not an offer.");
    else lines.push(figure(rnd), sentence(rnd), figure(rnd), String(k + 1));
    out.push(lines);
  }
  return out;
}
function fedreg(seed, num, day) {
  const rnd = lcg(seed);
  const rec = { document_number: num, type: "Notice", action: "Notice of a synthetic program.", agencies: [{ name: "Synthetic Agency", raw_name: "SYNTHETIC AGENCY" }],
    dates: `Comments are due by ${day}.`, abstract: `${sentence(rnd)} ${sentence(rnd)}`, publication_date: day };
  const paras = ["SUPPLEMENTARY INFORMATION:", "Background", paragraph(rnd, 0.5), paragraph(rnd, 0.5), "Instructions", paragraph(rnd, 0),
    "Program Details", paragraph(rnd, 0.6), "List of Subjects", paragraph(rnd, 0)];
  const wrap = (p) => p.replace(/(.{1,72})(\s|$)/g, "$1\n").trim();
  const html = `<html><body><pre>${paras.map((p) => esc(wrap(p))).join("\n\n")}</pre></body></html>`;
  return { url: `https://www.federalregister.gov/documents/${day.replace(/-/g, "/")}/${num}/synthetic-notice`, title: `Synthetic program notice ${seed}`, rec,
    api: `https://www.federalregister.gov/api/v1/documents/${num}.json`, govinfo: { url: `https://www.govinfo.gov/content/pkg/FR-${day}/html/${num}.htm`, html } };
}
function feedBody(seed, { chrome = false, teaser = false, footer = false, paras = 6 } = {}) {
  const r = release(seed, { paras, tails: ["about_cut"] });
  const lines = [...(chrome ? [r.title, "Content Import", "General"] : []), ...r.body];
  let body = lines.join("\n");
  if (teaser) body = `${body.slice(0, 600)} […]`;
  if (footer) body += `\nThe post ${r.title} appeared first on Synthetic Blog.`;
  return { title: r.title, body };
}

// --- The corpus -----------------------------------------------------------------------------------------
const PAGE = "https://example.com/syn/doc";
let built = null;
export function corpus() {
  if (built) return built;
  const docs = [];
  const add = (d) => docs.push({ id: `d${String(docs.length + 1).padStart(2, "0")}`, ...d });
  const tailSets = [["fls"], ["contacts"], ["about_cut", "fls"], ["about_kept", "fls"], ["about_deal", "contacts"], ["harbor"], ["none"],
    ["about_cut"], ["fls", "contacts"], ["about_kept"], ["about_deal"], ["about_cut", "harbor"], ["contacts", "fls"], ["none"]];
  tailSets.forEach((tails, k) => {
    const r = release(11 + k, { paras: 3 + (k % 7) * 3, tails, figures: 0.2 + (k % 4) * 0.15 });
    add({ kind: "page", title: r.title, url: `${PAGE}/${k + 1}`, html: page(r.title, r.body, { h1: k % 3 !== 2 }) });
  });
  { // a flattened table: one sentence over half of every budget
    const rnd = lcg(71);
    const cells = [];
    while (cells.join(" ").length < 4400) cells.push(`${Math.floor(rnd() * 9000 + 100).toLocaleString("en-US")}`);
    const r = release(72, { paras: 3 });
    add({ kind: "page", title: r.title, url: `${PAGE}/table`, html: page(r.title, [r.body[0], `Segment revenue by quarter in thousands ${cells.join(" ")} total.`, ...r.body.slice(1)]) });
  }
  for (const seed of [81, 82]) { // unanchored: no heading, and the title's words are nowhere in the text
    const r = release(seed, { paras: 12 });
    add({ kind: "page", title: "Quite different words entirely here", url: `${PAGE}/unanchored-${seed}`, html: page(r.title, r.body.slice(1), { h1: false }) });
  }
  add({ kind: "sec", ...filing8k(91, "9990001", "999000000126000001") });
  add({ kind: "sec", ...filing8k(92, "9990004", "999000000426000004") });
  add({ kind: "sec", ...filing10q(93, "9990002", "999000000226000002") });
  add({ kind: "sec", ...filing6k(94, "9990003", "999000000326000003") });
  [[101, {}], [102, { legal: true }], [103, { header: false, pages: 3 }], [104, { pages: 8 }], [105, { legal: true, pages: 6 }]].forEach(([seed, o], k) => {
    add({ kind: "pdf", title: `Synthco investor presentation ${seed}`, url: `${PAGE}/deck-${k + 1}.pdf`, pages: deckPages(seed, o) });
  });
  { // a deck page that links its PDF by the item's numeric id
    const pages = deckPages(106);
    add({ kind: "deckpage", title: "Synthco investor presentation January", url: "https://example.com/syn/presentations/detail/4801/",
      html: `<html><body><h1>Synthco investor presentation January</h1><p><a href="/syn/db/575/4801/pdf/deck.pdf">Download</a></p></body></html>`,
      pdf: { url: "https://example.com/syn/db/575/4801/pdf/deck.pdf", pages } });
  }
  add({ kind: "fedreg", ...fedreg(111, "2026-99901", "2026-01-05") });
  add({ kind: "fedreg", ...fedreg(112, "2026-99902", "2026-01-06") });
  [[121, {}], [122, { chrome: true }], [123, { teaser: true }], [124, { footer: true }], [125, { paras: 1 }], [126, { chrome: true, footer: true, paras: 14 }],
    [127, { paras: 30 }], [128, { teaser: true, chrome: true }]].forEach(([seed, o]) => add({ kind: "feed", ...feedBody(seed, o) }));
  { // CJK: three UTF-8 bytes a character, so the byte cap binds before the character cap
    const rnd = lcg(131);
    const han = "本公司宣布新的合同金额为年度收入增长工厂产能客户订单交付计划";
    const lines = [];
    let n = 0;
    while (n < 50_000) { let s = ""; for (let i = 0; i < 30; i++) s += han[Math.floor(rnd() * han.length)]; s += `${Math.floor(rnd() * 900)}%。`; lines.push(s); n += s.length; }
    add({ kind: "page", title: "本公司宣布新的合同", url: `${PAGE}/cjk`, html: page("本公司宣布新的合同", lines) });
  }
  { // emoji: astral characters (two UTF-16 units each) all through the text
    const r = release(141, { paras: 40 });
    add({ kind: "page", title: r.title, url: `${PAGE}/emoji`, html: page(r.title, r.body.map((p, k) => (k % 2 ? `${p} \u{1F680}\u{1F4C8}` : p))) });
  }
  { // 400,000 characters: past the HTML text pass's input bound
    const r = release(151, { paras: 1, tails: ["none"] });
    const rnd = lcg(152);
    const paras = [...r.body];
    let n = 0;
    while (n < 400_000) { const p = paragraph(rnd, 0.3); paras.push(p); n += p.length + 7; }
    paras.push(...TAILS.fls(rnd));
    add({ kind: "page", title: r.title, url: `${PAGE}/big`, html: page(r.title, paras) });
    const f = feedBody(153, { paras: 1 });
    let body = f.body;
    while (body.length < 400_000) body += `\n${paragraph(rnd, 0.3)}`;
    add({ kind: "feed", title: f.title, body });
  }
  built = docs;
  return docs;
}

// --- Fetch stub -------------------------------------------------------------------------------------------
const pdfCache = new Map();
export const pdfBytes = (pages) => {
  const k = JSON.stringify(pages);
  if (!pdfCache.has(k)) pdfCache.set(k, simplePdf(pages));
  return pdfCache.get(k);
};
function routes() {
  const m = new Map();
  const html = (u, body) => m.set(u, { type: "text/html; charset=utf-8", body });
  for (const d of corpus()) {
    if (d.kind === "page") html(d.url, d.html);
    if (d.kind === "sec") {
      html(d.url, d.html);
      if (d.exhibit) html(d.exhibit.url, d.exhibit.html);
      if (d.index) html(d.index.url, d.index.html);
    }
    if (d.kind === "pdf") m.set(d.url, { type: "application/pdf", body: pdfBytes(d.pages) });
    if (d.kind === "deckpage") { html(d.url, d.html); m.set(d.pdf.url, { type: "application/pdf", body: pdfBytes(d.pdf.pages) }); }
    if (d.kind === "fedreg") {
      m.set(d.api, { type: "application/json", body: JSON.stringify(d.rec) });
      html(d.govinfo.url, d.govinfo.html);
    }
  }
  m.set(`${PAGE}/gone`, { status: 404, type: "text/plain", body: "gone" });
  m.set(`${PAGE}/busy`, { status: 503, type: "text/plain", body: "busy" });
  return m;
}
export function fetchStub() {
  const m = routes();
  const calls = [];
  const fn = async (url) => {
    const u = String(url);
    calls.push(u);
    const key = u.startsWith("https://www.federalregister.gov/api/") ? u.split("?")[0] : u;
    const r = m.get(key);
    if (!r) return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
    return new Response(r.body, { status: r.status ?? 200, headers: { "content-type": r.type } });
  };
  fn.calls = calls;
  return fn;
}
export async function withFetch(run, stub = fetchStub()) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await run(stub); } finally { globalThis.fetch = real; }
}

// The documents the reader fetches (pages, filings, PDFs, deck pages, Federal Register records).
export const fetched = () => corpus().filter((d) => d.kind !== "feed");

// --- Digests -----------------------------------------------------------------------------------------------
// Every pure builder over every document and budget: { "<doc>:<builder>:<budget>": deep JSON }.
export async function builderOutputs(X, pdfText) {
  const out = {};
  const put = (k, v) => { out[k] = JSON.stringify(v ?? null); };
  for (const d of corpus()) {
    if (d.kind === "page") {
      const text = X.htmlToText(d.html);
      const heading = X.firstHeading(d.html);
      put(`${d.id}:text`, { text, heading });
      for (const b of BUDGETS) put(`${d.id}:excerptInfo:${b}`, X.excerptInfo(text, d.title, heading, b));
      put(`${d.id}:cutTail`, X.cutTail(text));
    }
    if (d.kind === "sec") {
      const text = X.htmlToText(d.html);
      const ex = d.exhibit ? X.htmlToText(d.exhibit.html) : "";
      put(`${d.id}:secBody`, X.secBody(text));
      for (const b of BUDGETS) put(`${d.id}:secExcerpt:${b}`, X.secExcerpt(text, ex, b));
    }
    if (d.kind === "pdf" || d.kind === "deckpage") {
      const read = await pdfText([pdfBytes(d.kind === "pdf" ? d.pages : d.pdf.pages)]);
      put(`${d.id}:pdfText`, { status: read.status, pages: read.pages });
      for (const b of BUDGETS) put(`${d.id}:pdfExcerpt:${b}`, X.pdfExcerpt(read.pages, b));
    }
    if (d.kind === "fedreg") {
      const supp = X.fedregSupplementary(d.govinfo.html);
      put(`${d.id}:fedregSupplementary`, supp);
      for (const b of BUDGETS) put(`${d.id}:fedregExcerpt:${b}`, X.fedregExcerpt(d.rec, supp, b));
    }
    if (d.kind === "feed") {
      for (const b of BUDGETS) put(`${d.id}:feedText:${b}`, X.feedText(d.body, d.title, b));
    }
  }
  return out;
}

export const readItem = (d, k) => ({ id: 70_000 + k, url: d.url, title: d.title, excerpt_tries: 0, role: null, excerpt_source: null, source_key: "syn_src" });

// fetchExcerpt over every fetched document and budget: { "<doc>:fetchExcerpt:<budget>": deep JSON }.
export async function readResults(X) {
  const out = {};
  const env = { CONTACT_EMAIL: SYN_CONTACT };
  await withFetch(async () => {
    const docs = fetched();
    for (let k = 0; k < docs.length; k++) {
      for (const b of BUDGETS) {
        const r = await X.fetchExcerpt(env, readItem(docs[k], k), { budget: b });
        out[`${docs[k].id}:fetchExcerpt:${b}`] = JSON.stringify(r);
      }
    }
  });
  return out;
}

// The items of one enrich() tick: 13 non-SEC rows (pages, two PDFs, a deck page, a Federal Register
// record, a 404 and a 503) and 3 sec.gov rows, newest first in this order.
export function enrichItems() {
  const docs = fetched();
  const byKind = (k) => docs.filter((d) => d.kind === k);
  const pages = byKind("page");
  return [...pages.slice(0, 7), byKind("pdf")[0], byKind("pdf")[1], byKind("deckpage")[0], byKind("fedreg")[0],
    { url: `${PAGE}/gone`, title: "Synthetic missing page" }, { url: `${PAGE}/busy`, title: "Synthetic busy page" }, ...byKind("sec").slice(0, 3)];
}

const ENRICH_COLS = "id, excerpt, excerpt_status, excerpt_tries, excerpt_source, excerpt_cap, excerpt_at, excerpt_next_at, state";
// One enrich() tick over a fresh database of corpus items (env.DB from the caller's helper; the
// clock is real, so times are kept relative: excerpt_at as set or not, excerpt_next_at as minutes
// after the tick). Returns { result, rows } as deep JSON.
export async function enrichScenario(X, env) {
  const list = enrichItems();
  const t0 = Date.parse("2026-01-05T12:00:00.000Z");
  const ins = env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state)
    VALUES (?, 'syn_src', 'TST', ?, ?, NULL, NULL, ?, 1, ?, 'pending')`);
  list.forEach((d, k) => { const seen = new Date(t0 - k * 60_000).toISOString(); ins.run(80_000 + k, d.url, d.title, seen, seen); });
  const result = await withFetch(() => X.enrich({ ...env, CONTACT_EMAIL: SYN_CONTACT }));
  const at = Date.parse(result.at);
  const rows = env.DB.db.prepare(`SELECT ${ENRICH_COLS} FROM items ORDER BY id`).all().map((r) => ({
    ...r, excerpt_at: r.excerpt_at ? "set" : null,
    excerpt_next_at: r.excerpt_next_at ? Math.round((Date.parse(r.excerpt_next_at) - at) / 60_000) : null,
  }));
  const { at: _at, ...rest } = result;
  return { result: JSON.stringify(rest), rows: JSON.stringify(rows) };
}
