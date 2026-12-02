// Synthetic earnings rows for tests: made-up names only (tickers TST and TS2, the aux name
// syn_aux, the company "Testco", example.com hosts). Nothing here is a real company, filing or
// transcript. Works on a test database's raw node:sqlite handle (`env.DB.db`, a D1 stand-in's `.db`,
// or a D1Sqlite itself), so seeding never shows in a route's recorded statements.
import { createHash } from "node:crypto";

export const EARNINGS_TABLES = Object.freeze(["earnings_state", "earnings_watch", "earnings_candidates", "earnings_events",
  "earnings_event_items", "earnings_texts", "earnings_claims", "earnings_summaries", "earnings_fires", "earnings_actions", "earnings_hosts"]);
// Append-only tables: BEFORE UPDATE and BEFORE DELETE triggers raise.
export const EARNINGS_SEALED = Object.freeze(["earnings_event_items", "earnings_texts", "earnings_claims", "earnings_summaries", "earnings_actions"]);
export const EARNINGS_INDEXES = Object.freeze(["earnings_candidates_due", "earnings_events_poll", "earnings_events_release", "earnings_events_subject",
  "earnings_event_items_event", "earnings_texts_event", "earnings_claims_event", "earnings_summaries_event", "earnings_summaries_at",
  "earnings_fires_at", "earnings_actions_event"]);
export const EARNINGS_TRIGGERS = Object.freeze(["earnings_watch_no_delete",
  ...EARNINGS_SEALED.flatMap((t) => [`${t}_no_update`, `${t}_no_delete`])]);

export const SEED_NOW = "2026-03-18T16:00:00.000Z";
const at = (now, minutes) => new Date(Date.parse(now) + minutes * 60_000).toISOString();
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// Made-up sentences, so a later test can assert that no text body leaks into a response.
export const TESTCO_RELEASE = [
  "Testco Corp. today reported results for the third quarter of fiscal 2026.",
  "Revenue was $16.0 million, up 42% from the third quarter of fiscal 2025.",
  "Gross margin was 53.2%, compared with 48.1% a year ago.",
  "Testco expects fourth quarter revenue between $17.0 million and $18.0 million.",
].join(" ");
export const TESTCO_TRANSCRIPT = [
  "Operator: Good afternoon and welcome to the Testco third quarter 2026 earnings call.",
  "Pat Example, Chief Executive Officer: Thank you. Orders for the synthetic widget line doubled this quarter.",
  "Sam Sample, Chief Financial Officer: Revenue was $16.0 million and we ended the quarter with no debt.",
].join("\n");
export const TS2_RELEASE = "Testco Two Inc. reported results for the fourth quarter of 2025. Revenue was $3.1 million.";
export const SYN_AUX_RELEASE = "Synthco Aux reported results for the third quarter of 2026. Bookings were $9.5 million.";

// One row into a table; keys whose value is undefined are left to the column default.
export function insertRow(d, table, row) {
  const db = d?.db ?? d;
  const keys = Object.keys(row).filter((k) => row[k] !== undefined);
  const r = db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => row[k]));
  return Number(r.lastInsertRowid);
}

// Minimal valid rows, one builder per table; `over` replaces fields (undefined = column default).
export const rows = {
  watch: (over = {}) => ({ universe_id: "u1", pipeline: "coverage", subject: "TST", display_name: "Testco Corp.", ticker: "TST", cik: "0000000001",
    source_keys_json: JSON.stringify(["tst", "tst_releases"]), aliases_json: JSON.stringify(["Testco"]), ir_hosts_json: JSON.stringify(["testco.example.com"]),
    transcript_source: "stockanalysis:tst", created_at: SEED_NOW, updated_at: SEED_NOW, ...over }),
  candidate: (over = {}) => ({ watch_id: 1, pipeline: "coverage", item_id: 1, role: "release", src: "sec", form: "8-K",
    title: "8-K [2.02, 9.01] Testco Corp. results of operations", url: "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/0000000001-26-000001-index.htm",
    first_seen: SEED_NOW, ingested_at: SEED_NOW, status: "pending", next_at: SEED_NOW, created_at: SEED_NOW, updated_at: SEED_NOW, ...over }),
  event: (over = {}) => ({ watch_id: 1, pipeline: "coverage", subject: "TST", period_key: "FY2026Q3", period_label: "third quarter of fiscal 2026",
    state: "released", created_at: SEED_NOW, updated_at: SEED_NOW, ...over }),
  eventItem: (over = {}) => ({ event_id: 1, pipeline: "coverage", item_id: 1, role: "release", src: "sec", at: SEED_NOW, ...over }),
  text: (over = {}) => {
    const body = over.body ?? TESTCO_RELEASE;
    return { event_id: 1, kind: "release", trust: "issuer", source: "edgar", pipeline: "coverage", item_id: 1,
      url: "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/ex991.htm", title: "Testco Corp. third quarter fiscal 2026 results",
      fetched_at: SEED_NOW, sha256: sha256(body), full_chars: body.length, chars: body.length, bytes: Buffer.byteLength(body), truncated: 0, entity_ok: 1,
      ...over, body };
  },
  claim: (over = {}) => ({ event_id: 1, stage: "first_take", claim_id: "00000000-0000-4000-8000-0000000000c1", actor: "earnings", at: SEED_NOW,
    lease_until: at(SEED_NOW, 30), text_ids_json: "[1]", ...over }),
  summary: (over = {}) => {
    const card = { format: "coverage", stage: "first_take", period_label: "third quarter of fiscal 2026", alert: null,
      bullets: [{ n: 1, title: "Prints", text: "Revenue $16.0M (+42% y/y).", lines: [], withheld_note: null }],
      links: { transcript: null, press_release: { url: "https://www.sec.gov/Archives/edgar/data/1/000000000126000001/ex991.htm", label: "Press release" } } };
    const submitted = { event_id: 1, stage: "first_take", format: "coverage", period: "Q3 2026", bullets: card.bullets };
    return { event_id: 1, version: 1, stage: "first_take", format: "coverage", claim_id: "00000000-0000-4000-8000-0000000000c1", submitted_at: at(SEED_NOW, 12),
      verifier_version: "ev1", summary_sha: sha256(JSON.stringify(submitted)), card_json: JSON.stringify(card), facts_json: "[]", verdicts_json: "[]",
      withheld_json: "[]", detail_json: "[]", flags_json: "[]", links_json: JSON.stringify(card.links), text_ids_json: "[1]",
      submitted_json: JSON.stringify(submitted), words: 4, figures_total: 2, figures_withheld: 0, quotes_total: 0, quotes_withheld: 0, ...over };
  },
  fire: (over = {}) => ({ event_id: 1, stage: "first_take", gen: 1, attempt: 1, reason: "release", at: SEED_NOW, outcome: "sent", http_status: 200,
    session_id: "syn-session-1", ...over }),
  action: (over = {}) => ({ event_id: 1, action: "set_call_time", actor: "owner", via: "portal", at: SEED_NOW, value: "2026-03-18T21:30:00.000Z", ...over }),
  host: (over = {}) => ({ host: "stockanalysis.com", robots_status: "ok", robots_text: "User-agent: *\nDisallow: /private/", robots_at: SEED_NOW,
    hour_key: "2026-03-18T16", hour_count: 2, last_fetch_at: SEED_NOW, ...over }),
};

// A full synthetic data set across every earnings table: watch TST and TS2 (coverage) and syn_aux
// (aux); TST owns testco.example.com, TS2 owns no host. Returns the ids it wrote.
export function seedEarnings(d, { now = SEED_NOW } = {}) {
  const t = (m) => at(now, m);
  const ids = {};
  insertRow(d, "earnings_state", { key: "cursor_cov", value: "0" });
  insertRow(d, "earnings_state", { key: "cursor_aux", value: "0" });
  ids.tst = insertRow(d, "earnings_watch", rows.watch({ created_at: t(-10_080), updated_at: t(-10_080) }));
  ids.ts2 = insertRow(d, "earnings_watch", rows.watch({ subject: "TS2", display_name: "Testco Two Inc.", ticker: "TS2", cik: "0000000002",
    source_keys_json: JSON.stringify(["ts2"]), aliases_json: JSON.stringify(["Testco Two"]), ir_hosts_json: "[]", transcript_source: null,
    created_at: t(-10_080), updated_at: t(-10_080) }));
  ids.aux = insertRow(d, "earnings_watch", rows.watch({ pipeline: "aux", subject: "syn_aux", display_name: "Synthco Aux", ticker: null, cik: null,
    source_keys_json: JSON.stringify(["syn_aux"]), aliases_json: "[]", ir_hosts_json: "[]", transcript_source: null,
    created_at: t(-10_080), updated_at: t(-10_080) }));

  // Events: TST released with a transcript found, TS2 expected, syn_aux released.
  ids.evTst = insertRow(d, "earnings_events", rows.event({ watch_id: ids.tst, state: "transcript_found", release_item_id: 9001, release_kind: "coverage",
    release_src: "sec", release_at: t(-120), ingested_at: t(-118), release_text_at: t(-110), call_at: t(-60), call_at_source: "release",
    webcast_url: "https://testco.example.com/events/q3-2026", poll_count: 3, poll_last_status: "found",
    transcript_candidate_url: "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", transcript_seen_at: t(-10), first_take_at: t(-100),
    created_at: t(-120), updated_at: t(-10) }));
  ids.evTs2 = insertRow(d, "earnings_events", rows.event({ watch_id: ids.ts2, subject: "TS2", period_key: "N2026-03-24", period_label: null,
    state: "expected", expected_date: "2026-03-24", expected_time: "4:30 p.m. ET", notice_item_id: 9002, created_at: t(-2_880), updated_at: t(-2_880) }));
  ids.evAux = insertRow(d, "earnings_events", rows.event({ watch_id: ids.aux, pipeline: "aux", subject: "syn_aux", period_key: "FY2026Q3",
    period_label: "third quarter of 2026", state: "released", release_item_id: 9003, release_kind: "aux", release_src: "ir", release_at: t(-90),
    ingested_at: t(-88), release_text_at: t(-80), call_at: t(30), call_at_source: "assumed", poll_next_at: t(5), created_at: t(-90), updated_at: t(-80) }));

  insertRow(d, "earnings_candidates", rows.candidate({ watch_id: ids.tst, item_id: 9001, status: "attached", tries: 1, event_id: ids.evTst,
    first_seen: t(-120), ingested_at: t(-118), next_at: t(-115), created_at: t(-118), updated_at: t(-110) }));
  insertRow(d, "earnings_candidates", rows.candidate({ watch_id: ids.ts2, item_id: 9002, role: "notice", src: "ir", form: null,
    title: "Testco Two to Report Fourth Quarter Results on March 24", url: "https://ts2.example.com/news/notice", status: "attached",
    event_id: ids.evTs2, first_seen: t(-2_880), ingested_at: t(-2_878), next_at: t(-2_878), created_at: t(-2_878), updated_at: t(-2_878) }));
  insertRow(d, "earnings_candidates", rows.candidate({ watch_id: ids.tst, item_id: 9004, src: "ir", form: null,
    title: "Testco Reports Third Quarter Fiscal 2026 Results", url: "https://wire.example.com/news/testco-q3", status: "pending", tries: 1,
    last_status: "ir_host_not_own", first_seen: t(-100), ingested_at: t(-99), next_at: t(5), created_at: t(-99), updated_at: t(-5) }));
  insertRow(d, "earnings_candidates", rows.candidate({ watch_id: ids.aux, pipeline: "aux", item_id: 9003, src: "ir", form: null,
    title: "Synthco Aux Reports Third Quarter 2026 Results", url: "https://synthco.example.com/news/q3-2026", status: "attached", event_id: ids.evAux,
    first_seen: t(-90), ingested_at: t(-88), next_at: t(-88), created_at: t(-88), updated_at: t(-80) }));

  insertRow(d, "earnings_event_items", rows.eventItem({ event_id: ids.evTst, item_id: 9001, at: t(-118) }));
  insertRow(d, "earnings_event_items", rows.eventItem({ event_id: ids.evTs2, item_id: 9002, role: "notice", src: "ir", at: t(-2_878) }));
  insertRow(d, "earnings_event_items", rows.eventItem({ event_id: ids.evAux, pipeline: "aux", item_id: 9003, src: "ir", at: t(-88) }));

  ids.textRelease = insertRow(d, "earnings_texts", rows.text({ event_id: ids.evTst, item_id: 9001, fetched_at: t(-110) }));
  ids.textTranscript = insertRow(d, "earnings_texts", rows.text({ event_id: ids.evTst, kind: "transcript", trust: "third_party", source: "stockanalysis",
    pipeline: null, item_id: null, url: "https://stockanalysis.com/stocks/tst/transcripts/1-q3-2026/", title: "Earnings Call: Q3 2026",
    fetched_at: t(-10), body: TESTCO_TRANSCRIPT }));
  ids.textAux = insertRow(d, "earnings_texts", rows.text({ event_id: ids.evAux, pipeline: "aux", item_id: 9003, source: "ir",
    url: "https://synthco.example.com/news/q3-2026", title: "Synthco Aux third quarter 2026 results", fetched_at: t(-80), body: SYN_AUX_RELEASE }));

  insertRow(d, "earnings_claims", rows.claim({ event_id: ids.evTst, at: t(-108), lease_until: t(-78), text_ids_json: JSON.stringify([ids.textRelease]) }));
  insertRow(d, "earnings_claims", rows.claim({ event_id: ids.evTst, stage: "full", claim_id: "00000000-0000-4000-8000-0000000000c2", at: t(-8),
    lease_until: t(22), text_ids_json: JSON.stringify([ids.textRelease, ids.textTranscript]) }));
  ids.summary = insertRow(d, "earnings_summaries", rows.summary({ event_id: ids.evTst, submitted_at: t(-100), text_ids_json: JSON.stringify([ids.textRelease]) }));

  insertRow(d, "earnings_fires", rows.fire({ event_id: ids.evTst, at: t(-115) }));
  insertRow(d, "earnings_fires", rows.fire({ event_id: ids.evTst, stage: "full", reason: "transcript", at: t(-9), session_id: "syn-session-2" }));
  insertRow(d, "earnings_fires", rows.fire({ event_id: ids.evAux, reason: "release", at: t(-79), outcome: "rate_limited", http_status: 429, session_id: null }));

  insertRow(d, "earnings_actions", rows.action({ event_id: ids.evTs2, at: t(-60), value: "2026-03-24T20:30:00.000Z" }));
  insertRow(d, "earnings_hosts", rows.host({ robots_at: t(-60), hour_key: "2026-03-18T16", last_fetch_at: t(-10) }));
  return ids;
}

// --- The earnings cron stage ------------------------------------------------------------------------
// A D1 wrapper that counts round trips: each .all()/.first()/.run()/.raw() outside a batch is 1, and each
// batch() call is 1 however many statements it holds. log: [sql] per round trip ("batch: <n>" for a batch).
export function roundTrips(d) {
  const counter = { count: 0, log: [] };
  const wrap = (st) => ({
    sql: st.sql, args: st.args, inner: st,
    bind: (...a) => wrap(st.bind(...a)),
    all: () => { counter.count++; counter.log.push(st.sql); return st.all(); },
    first: (c) => { counter.count++; counter.log.push(st.sql); return st.first(c); },
    run: () => { counter.count++; counter.log.push(st.sql); return st.run(); },
    raw: (...a) => { counter.count++; counter.log.push(st.sql); return st.raw(...a); },
    runSync: () => st.runSync(),
  });
  const db = {
    db: d.db, rows: (...a) => d.rows(...a), exec: (s) => d.exec(s),
    prepare: (sql) => wrap(d.prepare(sql)),
    batch: (stmts) => { counter.count++; counter.log.push(`batch: ${stmts.length}`); return d.batch(stmts.map((s) => s.inner ?? s)); },
  };
  return Object.assign(db, { counter });
}

// Synthetic rows the stage reads (written through the raw handle).
let synRow = 0;
export function addItem(d, over = {}) {
  const db = d?.db ?? d;
  const n = ++synRow;
  const it = { source_key: "tst_releases", ticker: "TST", url: `https://testco.example.com/news/${n}`, title: `Testco synthetic item ${n}`,
    published: SEED_NOW, nm_first_seen: SEED_NOW, ingested_at: SEED_NOW, excerpt: null, story_of: null, ...over };
  return Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      attempts, excerpt, story_of) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0, ?, ?)`)
    .run(100_000 + n, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, it.ingested_at, it.excerpt, it.story_of).lastInsertRowid);
}
export function addAuxItem(d, over = {}) {
  const db = d?.db ?? d;
  const n = ++synRow;
  const it = { source_key: "syn_aux", entity_key: "syn_aux", url: `https://synthco.example.com/news/${n}`, title: `Synthco synthetic item ${n}`,
    published: SEED_NOW, nm_first_seen: SEED_NOW, ingested_at: SEED_NOW, ...over };
  return Number(db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject) VALUES (?, ?, ?, 'Synthco Aux', 'private', ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`)
    .run(200_000 + n, it.source_key, it.entity_key, it.url, it.title, it.published, it.nm_first_seen, it.ingested_at).lastInsertRowid);
}
// A doc-store row; parts as doc-store.js writes them ({ filing: [a, b], exhibit: [c, d] } for SEC filings).
export function addDocText(d, { pipeline = "coverage", itemId, kind = "sec", body, parts = {}, truncated = 0, fetchedAt = SEED_NOW }) {
  const db = d?.db ?? d;
  return Number(db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated,
      excerpt_sha, parts_json, body) VALUES ('u1', ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
    .run(pipeline, itemId, kind, fetchedAt, sha256(body), body.length, body.length, Buffer.byteLength(body), truncated, JSON.stringify(parts), body).lastInsertRowid);
}

// A synthetic EDGAR filing (made-up CIK 1, accession 0000000001-26-000NNN) and its index page.
export function filing(n = 1) {
  const acc = `0000000001-26-${String(n).padStart(6, "0")}`;
  const folder = `https://www.sec.gov/Archives/edgar/data/1/${acc.replace(/-/g, "")}/`;
  return { acc, folder, filingUrl: `${folder}tst-8k.htm`, indexUrl: `${folder}${acc}-index.htm` };
}
// rows: [{ type, description, file }] in EDGAR's layout (Seq | Description | Document | Type | Size).
export function edgarIndexHtml(f, rows) {
  const tr = rows.map((r, i) => `<tr><td>${i + 1}</td><td>${r.description ?? ""}</td><td><a href="/Archives/edgar/data/1/${f.acc.replace(/-/g, "")}/${r.file}">${r.file}</a></td><td>${r.type}</td><td>1000</td></tr>`).join("\n");
  return `<html><body><table class="tableFile"><tr><th>Seq</th><th>Description</th><th>Document</th><th>Type</th><th>Size</th></tr>\n${tr}\n</table></body></html>`;
}
// A synthetic Testco release page (made-up sentences, padded past 2,000 characters).
export function releaseHtml({ headline = "Testco Reports Third Quarter Fiscal 2026 Results", call = "Testco will host a conference call at 4:30 p.m. ET today to discuss the results.", extra = "" } = {}) {
  const filler = Array.from({ length: 30 }, (_, i) => `<p>Synthetic paragraph ${i + 1} about the Testco widget line and its made-up customers.</p>`).join("");
  return `<html><head><title>${headline}</title><script>var hidden = "SCRIPT_MARKER";</script></head><body><h1>${headline}</h1><p>${TESTCO_RELEASE}</p><p>${call}</p>${extra}${filler}</body></html>`;
}
export function remarksHtml(lead = "Prepared remarks of the Testco third quarter fiscal 2026 earnings call.") {
  const filler = Array.from({ length: 20 }, (_, i) => `<p>Synthetic remark ${i + 1}: the Testco team thanks its made-up partners.</p>`).join("");
  return `<html><body><p>${lead}</p>${filler}</body></html>`;
}
