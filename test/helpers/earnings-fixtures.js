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

// --- Cards for the portal ---------------------------------------------------------------------------
// A second, standalone data set for the portal's earnings surfaces (do not combine with seedEarnings: both write the
// TST, TS2 and syn_aux watch rows). Times are relative to `now` (default CARD_NOW, 09:00 ET on a Thursday):
//   evFull    TST  coverage, transcript found: a first take (v1, marked wrong) and a full card (v2: 8 bullets, an alert,
//                  one withheld note, bullet 3 lines, transcript and release links), posted the previous evening
//   evFirst   TS2  coverage first take this morning (bullets 4-5 call pending, "(no formal guidance)", no transcript)
//   evFlag    TS3  coverage full card marked wrong on its shown version (alert, one withheld note)
//   evMissing TS4  coverage, transcript_missing, no period label, a first take
//   evAux     syn_aux aux full card (5 bullets)
//   evPending syn_aux2 aux, released two hours ago, no summary yet
//   evOld     TST  the quarter before, a full card posted 90 days ago (the company page's past quarters)
//   upcoming: evNext (TST, expected in 7 days, beside a graded notice of the same day) and evAuxNext (syn_aux, expected)
//   hostile:  evBad (aux syn_bad) whose every stored string is markup or a bad link scheme
// Items (zenith items table): itemRelease (evFull's release), itemNotice (evFull's notice), itemNextNotice (upcoming).
// Text bodies carry MARKER, a sentence no fact quotes, so a test can assert no body reaches a page.
export const CARD_NOW = "2026-12-03T14:00:00.000Z";
export const MARKER = "Marker sentence: the synthetic Testco ledger closes on a made-up widget count that no card ever quotes.";
export const CARD_RELEASE = `${TESTCO_RELEASE} ${MARKER} Backlog was $40.0 million at quarter end. Testco ended the quarter with $25.3 million in cash and no debt.`;
export const CARD_TRANSCRIPT = `${TESTCO_TRANSCRIPT}\n${MARKER}\nSam Sample: Widget orders should double again in 2027, and we see the custom line shipping in the second half.`;
export const CARD_AUX_RELEASE = `${SYN_AUX_RELEASE} ${MARKER} Synthco Aux opened a second made-up plant in the quarter.`;
export const HOSTILE = Object.freeze({
  script: "<script>alert(1)</script>", img: '"><img src=x onerror=alert(2)>', amp: "Fish & Chips <b>bold</b>",
  js: "javascript:alert(3)", data: "data:text/html,<script>alert(4)</script>", http: "http://plain.example.com/pr",
});
const PRESS_URL = "https://www.sec.gov/Archives/edgar/data/1/000000000126000101/ex991.htm";
const TRANSCRIPT_URL = "https://stockanalysis.com/stocks/tst/transcripts/2-q3-2026/";
const SOURCE = "Stock Analysis (data source: Quartr)";

const bullet = (n, title, text, over = {}) => ({ n, title, text, lines: [], withheld_note: null, ...over });
export function coverageCard({ stage = "full", label = "third quarter of fiscal 2026", alert = null, transcript = TRANSCRIPT_URL, press = PRESS_URL,
  withheldOn = null, eight = false, noGuidance = false } = {}) {
  const ft = stage === "first_take";
  const wh = (n) => (withheldOn === n ? "1 figure withheld: failed source check" : null);
  const bullets = [
    bullet(1, "Prints", withheldOn === 1 ? "Gross margin 53.2% (+5.1 pts y/y); adj. EBITDA $1.2M, the first positive quarter." :
      "Revenue $16.0M (+42% y/y); gross margin 53.2% (+5.1 pts y/y); adj. EBITDA $1.2M, the first positive quarter.", { withheld_note: wh(1) }),
    bullet(2, "New", "Widget orders doubled in the quarter; a second synthetic customer signed a multi-year supply deal.", { withheld_note: wh(2) }),
    noGuidance ? bullet(3, "Forecast", "(no formal guidance)") : bullet(3, "Forecast", "", { lines: ['Revenue: "between $17.0 million and $18.0 million"',
      'Widget orders: "should double again in 2027"', 'Custom line: "shipping in the second half"'] }),
    bullet(4, "Takeaways", ft ? "call pending" : "Management framed the quarter as the turn to profit; demand, not price, drove the margin gain."),
    bullet(5, "Easy to miss", ft ? "call pending" : "Cash rose to $25.3M with no debt, so the custom line is funded without new shares."),
    bullet(6, "Highlights", "The widget line passed 1,000 units shipped; the made-up service plan reached 40 accounts."),
    bullet(7, "Balance sheet", "Cash $25.3M; no debt; backlog $40.0M at quarter end."),
  ];
  if (eight) bullets.push(bullet(8, "Widget line two", "The custom line is a second product family; first revenue is planned for the second half."));
  return { format: "coverage", stage, period_label: label, alert, bullets,
    links: { transcript: transcript ? { url: transcript, label: "Transcript", source: SOURCE } : null, press_release: press ? { url: press, label: "Press release" } : null } };
}
export function auxCard({ stage = "full", label = "third quarter of 2026" } = {}) {
  return { format: "aux", stage, period_label: label, alert: null,
    bullets: [bullet(1, "Prints", "Bookings $9.5M; revenue grew for a third quarter running on the made-up plant line."),
      bullet(2, "New", "A second synthetic plant opened in the quarter, doubling made-up capacity for the widget parts."),
      bullet(3, "Takeaways", stage === "first_take" ? "call pending" : "The parts maker sells into the Testco line, so its bookings lead Testco's widget orders."),
      bullet(4, "Released", "Plant two output, a new made-up parts catalogue and a service tier for the widget fleet."),
      bullet(5, "Widget parts", "Parts made up two thirds of bookings; the rest was the made-up service tier.")],
    links: { transcript: { url: "https://synthco.example.com/ir/q3-2026-call", label: "Transcript", source: "Synthco investor relations" },
      press_release: { url: "https://synthco.example.com/news/q3-2026", label: "Press release" } } };
}

export function seedEarningsCards(d, { now = CARD_NOW, upcoming = false, hostile = false } = {}) {
  const raw = d?.db ?? d;
  const t = (m) => at(now, m);
  const H = 60;
  const ids = {};
  const watch = (over) => insertRow(d, "earnings_watch", rows.watch({ created_at: t(-200 * 24 * H), updated_at: t(-200 * 24 * H), ...over }));
  ids.tst = watch({});
  ids.ts2 = watch({ subject: "TS2", display_name: "Testco Two Inc.", ticker: "TS2", cik: "0000000002", source_keys_json: '["ts2"]', transcript_source: null });
  ids.ts3 = watch({ subject: "TS3", display_name: "Testco Three Inc.", ticker: "TS3", cik: "0000000003", source_keys_json: '["ts3"]', transcript_source: null });
  ids.ts4 = watch({ subject: "TS4", display_name: "Testco Four Inc.", ticker: "TS4", cik: "0000000004", source_keys_json: '["ts4"]', transcript_source: null });
  ids.aux = watch({ pipeline: "aux", subject: "syn_aux", display_name: "Synthco Aux Systems (Testco parts supplier; synthetic)", ticker: null, cik: null,
    source_keys_json: '["syn_aux"]', aliases_json: "[]", ir_hosts_json: '["synthco.example.com"]', transcript_source: null });
  ids.aux2 = watch({ pipeline: "aux", subject: "syn_aux2", display_name: "Synthco Two", ticker: "SYN2", cik: null, source_keys_json: '["syn_aux2"]',
    aliases_json: "[]", ir_hosts_json: "[]", transcript_source: null });

  // Zenith items: evFull's release and notice.
  const item = (over) => {
    const n = ++synRow;
    const it = { source_key: "tst_releases", ticker: "TST", url: `https://testco.example.com/news/${n}`, title: `Testco synthetic item ${n}`, published: t(0),
      nm_first_seen: t(0), ...over };
    return Number(raw.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
        attempts) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0)`).run(300_000 + n, it.source_key, it.ticker, it.url, it.title, it.published,
      it.nm_first_seen, it.nm_first_seen).lastInsertRowid);
  };
  const grade = (itemId, over) => {
    const g = { ticker: "TST", score: 82, band: "digest", why: "Synthetic: the quarter's results.", event_type: "results", flags: "[]", graded_at: t(0), ...over };
    const id = Number(raw.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, event_type, magnitude_usd,
        magnitude_pct, read_source, confidence, flags, graded_at) VALUES (?, ?, 'syn-run', 'r-test', 'm', ?, ?, ?, NULL, ?, NULL, NULL, 1, 0.8, ?, ?)`)
      .run(itemId, g.ticker, g.score, g.band, g.why, g.event_type, g.flags, g.graded_at).lastInsertRowid);
    raw.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(id, itemId);
    return id;
  };
  ids.itemRelease = item({ title: "Testco Reports Third Quarter Fiscal 2026 Results", url: "https://testco.example.com/news/q3-fy2026-results",
    published: t(-17 * H), nm_first_seen: t(-17 * H + 2) });
  grade(ids.itemRelease, { score: 88, why: "Synthetic: Testco's third quarter results, revenue up 42%.", graded_at: t(-16 * H) });
  ids.itemNotice = item({ title: "Testco to Report Third Quarter Fiscal 2026 Results on December 2, 2026", url: "https://testco.example.com/news/q3-notice",
    published: t(-20 * 24 * H), nm_first_seen: t(-20 * 24 * H) });

  const event = (over) => insertRow(d, "earnings_events", rows.event(over));
  const text = (over) => insertRow(d, "earnings_texts", rows.text(over));
  let claimN = 0;
  const summary = (eventId, version, card, at, over = {}) => {
    const claim = `00000000-0000-4000-8000-${String(++claimN).padStart(12, "0")}`;
    return insertRow(d, "earnings_summaries", rows.summary({ event_id: eventId, version, stage: card.stage, format: card.format, claim_id: claim, submitted_at: at,
      card_json: JSON.stringify(card), links_json: JSON.stringify(card.links), summary_sha: sha256(`${claim}:${version}`), words: 180, ...over }));
  };

  // evFull: TST, the previous evening (release 16:00 ET, first take 16:19 ET, call 16:30 ET, full 18:40 ET).
  ids.evFull = event({ watch_id: ids.tst, state: "transcript_found", release_item_id: ids.itemRelease, notice_item_id: ids.itemNotice, release_kind: "coverage",
    release_src: "sec", release_at: t(-17 * H), ingested_at: t(-17 * H + 2), release_text_at: t(-17 * H + 5), call_at: t(-16 * H - 30), call_at_source: "release",
    transcript_seen_at: t(-15 * H), first_take_at: t(-16 * H - 41), full_at: t(-14 * H - 20), created_at: t(-20 * 24 * H), updated_at: t(-14 * H) });
  insertRow(d, "earnings_event_items", rows.eventItem({ event_id: ids.evFull, item_id: ids.itemRelease, at: t(-17 * H + 2) }));
  insertRow(d, "earnings_event_items", rows.eventItem({ event_id: ids.evFull, item_id: ids.itemNotice, role: "notice", src: "ir", at: t(-20 * 24 * H) }));
  ids.textRelease = text({ event_id: ids.evFull, item_id: ids.itemRelease, url: PRESS_URL, fetched_at: t(-17 * H + 5), body: CARD_RELEASE });
  ids.textTranscript = text({ event_id: ids.evFull, kind: "transcript", trust: "third_party", source: "stockanalysis", pipeline: null, item_id: null,
    url: TRANSCRIPT_URL, title: "Earnings Call: Q3 2026", fetched_at: t(-15 * H), body: CARD_TRANSCRIPT });
  ids.fullV1 = summary(ids.evFull, 1, coverageCard({ stage: "first_take", transcript: null }), t(-16 * H - 41));
  const verdicts = [
    { bullet: 1, id: "rev", kind: "money", item: "revenue", figures: ["$16.0M"], quote: "Revenue was $16.0 million", src: "release", verdict: "verified", accepted: true, text_id: ids.textRelease },
    { bullet: 1, id: "gm", kind: "pct", item: "gross margin", figures: ["53.2%"], quote: "Gross margin was 53.2%", src: "release", verdict: "verified", accepted: true, text_id: ids.textRelease },
    { bullet: 1, id: "gm_yy", kind: "pct", item: "gross margin change", figures: ["+5.1 pts"], quote: null, src: "calc", verdict: "derived", accepted: true },
    { bullet: 3, id: "guide", kind: "money", item: "revenue outlook", quote: "between $17.0 million and $18.0 million", src: "release", verdict: "verified", accepted: true, text_id: ids.textRelease },
    { bullet: 3, id: "orders", kind: "count", item: "widget orders", quote: "should double again in 2027", src: "transcript", verdict: "verified", accepted: true,
      per_transcript: true, text_id: ids.textTranscript },
    { bullet: 7, id: "cash", kind: "money", item: "cash", figures: ["$25.3M"], quote: "$25.3 million in cash and no debt", src: "release", verdict: "verified", accepted: true, text_id: ids.textRelease },
  ];
  const withheld = [{ bullet: 2, unit_text: "Backlog rose to $41.5M.", reasons: ["value_mismatch"], figures: ["$41.5M"] }];
  ids.fullV2 = summary(ids.evFull, 2, coverageCard({ eight: true, withheldOn: 2, alert: "Withheld from the prints: adj. EBITDA" }), t(-14 * H - 20), {
    verdicts_json: JSON.stringify(verdicts), withheld_json: JSON.stringify(withheld), detail_json: JSON.stringify(["Gross margin change: 53.2% - 48.1% = 5.1 pts"]),
    flags_json: JSON.stringify([{ class: "per_transcript", bullet: 3 }]), figures_total: 9, figures_withheld: 1, quotes_total: 3, words: 214 });
  insertRow(d, "earnings_actions", rows.action({ event_id: ids.evFull, summary_id: ids.fullV1, action: "mark_wrong", value: null, note: "Synthetic: the margin bridge was off.",
    at: t(-16 * H) }));
  insertRow(d, "earnings_fires", rows.fire({ event_id: ids.evFull, at: t(-17 * H + 6), session_id: "syn-card-1" }));
  insertRow(d, "earnings_fires", rows.fire({ event_id: ids.evFull, stage: "full", reason: "transcript", at: t(-15 * H + 1), session_id: "syn-card-2" }));

  // evFirst: TS2 first take this morning, no transcript yet.
  ids.evFirst = event({ watch_id: ids.ts2, subject: "TS2", period_key: "FY2026Q3", period_label: "third quarter of 2026", state: "released", release_kind: "coverage",
    release_src: "ir", release_at: t(-2 * H), ingested_at: t(-2 * H + 3), call_at: t(30), call_at_source: "release", first_take_at: t(-90),
    created_at: t(-10 * 24 * H), updated_at: t(-90) });
  text({ event_id: ids.evFirst, source: "ir", url: "https://ts2.example.com/news/q3-2026", title: "Testco Two third quarter", fetched_at: t(-2 * H + 4),
    body: `${TS2_RELEASE} ${MARKER}` });
  ids.firstV1 = summary(ids.evFirst, 1, coverageCard({ stage: "first_take", label: "third quarter of 2026", transcript: null, noGuidance: true,
    press: "https://ts2.example.com/news/q3-2026" }), t(-90));

  // evFlag: TS3 full card, marked wrong on the version it shows.
  ids.evFlag = event({ watch_id: ids.ts3, subject: "TS3", period_key: "FY2026Q3", period_label: "third quarter of 2026", state: "transcript_found",
    release_kind: "coverage", release_src: "sec", release_at: t(-8 * H), call_at: t(-7 * H - 30), first_take_at: t(-7 * H - 45), full_at: t(-5 * H),
    created_at: t(-10 * 24 * H), updated_at: t(-5 * H) });
  ids.flagV1 = summary(ids.evFlag, 1, coverageCard({ label: "third quarter of 2026", withheldOn: 1, alert: "Withheld from the prints: revenue",
    transcript: "https://stockanalysis.com/stocks/ts3/transcripts/q3-2026/", press: "https://ts3.example.com/news/q3-2026" }), t(-5 * H),
  { withheld_json: JSON.stringify([{ bullet: 1, unit_text: "Revenue $9.9M (+12% y/y)", reasons: ["not_found"], figures: ["$9.9M"] }]), figures_withheld: 1 });
  insertRow(d, "earnings_actions", rows.action({ event_id: ids.evFlag, summary_id: ids.flagV1, action: "mark_wrong", value: null, note: "Synthetic: wrong quarter compared.",
    at: t(-3 * H) }));

  // evMissing: TS4, no period label, the transcript never appeared.
  ids.evMissing = event({ watch_id: ids.ts4, subject: "TS4", period_key: "N2026-11-30", period_label: null, state: "transcript_missing", release_kind: "coverage",
    release_src: "ir", release_at: t(-24 * H), call_at: t(-23 * H - 30), first_take_at: t(-23 * H - 40), created_at: t(-10 * 24 * H), updated_at: t(-60) });
  ids.missingV1 = summary(ids.evMissing, 1, coverageCard({ stage: "first_take", label: null, transcript: null, press: "https://ts4.example.com/news/results" }), t(-23 * H - 40));

  // evAux: syn_aux full card.
  ids.evAux = event({ watch_id: ids.aux, pipeline: "aux", subject: "syn_aux", period_key: "FY2026Q3", period_label: "third quarter of 2026", state: "transcript_found",
    release_kind: "aux", release_src: "ir", release_at: t(-3 * H), call_at: t(-2 * H), first_take_at: t(-170), full_at: t(-50), created_at: t(-10 * 24 * H), updated_at: t(-50) });
  text({ event_id: ids.evAux, pipeline: "aux", item_id: null, source: "ir", url: "https://synthco.example.com/news/q3-2026", title: "Synthco Aux third quarter",
    fetched_at: t(-170), body: CARD_AUX_RELEASE });
  ids.auxV1 = summary(ids.evAux, 1, auxCard({ stage: "first_take" }), t(-170));
  ids.auxV2 = summary(ids.evAux, 2, auxCard(), t(-50));

  // evPending: syn_aux2 released, no summary yet.
  ids.evPending = event({ watch_id: ids.aux2, pipeline: "aux", subject: "syn_aux2", period_key: "FY2026Q3", period_label: "third quarter of 2026", state: "released",
    release_kind: "aux", release_src: "ir", release_at: t(-2 * H), created_at: t(-2 * H), updated_at: t(-2 * H) });

  // evOld: TST, the quarter before (a past quarter on the company page).
  ids.evOld = event({ watch_id: ids.tst, period_key: "FY2026Q2", period_label: "second quarter of fiscal 2026", state: "closed", release_kind: "coverage",
    release_src: "sec", release_at: t(-91 * 24 * H), call_at: t(-91 * 24 * H + 30), full_at: t(-90 * 24 * H), created_at: t(-100 * 24 * H), updated_at: t(-80 * 24 * H) });
  ids.oldV1 = summary(ids.evOld, 1, coverageCard({ label: "second quarter of fiscal 2026" }), t(-90 * 24 * H));

  if (upcoming) {
    // Expected in 7 days (ET date), beside a graded notice of the same day: the Next up row opens the event page.
    const day = new Date(Date.parse(now) + 7 * 24 * 3_600_000).toISOString().slice(0, 10);
    const [y, mo, dd] = day.split("-").map(Number);
    const words = `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][mo - 1]} ${dd}, ${y}`;
    ids.itemNextNotice = item({ title: `Testco to Report Fourth Quarter Fiscal 2026 Results on ${words}`, url: "https://testco.example.com/news/q4-notice",
      published: t(-24 * H), nm_first_seen: t(-24 * H) });
    grade(ids.itemNextNotice, { score: 72, why: "Synthetic: the results date.", event_type: "earnings_date", flags: '["group:earnings_calendar"]', graded_at: t(-23 * H) });
    ids.evNext = event({ watch_id: ids.tst, period_key: "FY2026Q4", period_label: "fourth quarter of fiscal 2026", state: "expected", expected_date: day,
      expected_time: "after the close", notice_item_id: ids.itemNextNotice, created_at: t(-24 * H), updated_at: t(-24 * H) });
    insertRow(d, "earnings_event_items", rows.eventItem({ event_id: ids.evNext, item_id: ids.itemNextNotice, role: "notice", src: "ir", at: t(-24 * H) }));
    ids.evAuxNext = event({ watch_id: ids.aux2, pipeline: "aux", subject: "syn_aux2", period_key: "FY2026Q4", period_label: "fourth quarter of 2026", state: "expected",
      expected_date: new Date(Date.parse(now) + 9 * 24 * 3_600_000).toISOString().slice(0, 10), created_at: t(-24 * H), updated_at: t(-24 * H) });
  }

  if (hostile) {
    const X = HOSTILE;
    ids.bad = watch({ pipeline: "aux", subject: "syn_bad", display_name: `${X.img} Evil & Co`, ticker: null, cik: null, source_keys_json: '["syn_bad"]',
      aliases_json: "[]", ir_hosts_json: "[]", transcript_source: null });
    ids.evBad = event({ watch_id: ids.bad, pipeline: "aux", subject: "syn_bad", period_key: "FY2026Q3", period_label: X.script, state: "transcript_found",
      release_kind: "aux", release_src: "ir", release_at: t(-4 * H), call_at: t(-3 * H), created_at: t(-4 * H), updated_at: t(-60) });
    ids.textBad = text({ event_id: ids.evBad, pipeline: "aux", item_id: null, source: "ir", url: X.data, title: X.script, fetched_at: t(-4 * H), body: `${MARKER} ${X.script}` });
    const card = { format: "aux", stage: "full", period_label: X.script, alert: X.img,
      bullets: [bullet(1, X.script, `${X.img} ${X.amp}`, { withheld_note: X.script }), bullet(2, X.img, X.js, { lines: [X.script, X.img] }),
        bullet(3, "Takeaways", `(${X.script})`), bullet(4, "Released", X.amp), bullet(5, X.amp, "")],
      links: { transcript: { url: X.js, label: X.img, source: X.img }, press_release: { url: X.http, label: X.script } } };
    ids.badV1 = summary(ids.evBad, 1, card, t(-60), {
      verdicts_json: JSON.stringify([{ bullet: 1, id: X.script, item: X.img, figures: [X.amp], quote: X.script, src: "release", verdict: X.img, accepted: true, text_id: ids.textBad }]),
      withheld_json: JSON.stringify([{ bullet: 1, unit_text: X.script, reasons: [X.img, X.js], figures: [X.amp] }]),
      detail_json: JSON.stringify([X.script, X.img]), flags_json: JSON.stringify([{ class: X.script }, X.img]) });
    insertRow(d, "earnings_actions", rows.action({ event_id: ids.evBad, summary_id: ids.badV1, action: "mark_wrong", value: null, note: X.script, at: t(-30) }));
    insertRow(d, "earnings_actions", rows.action({ event_id: ids.evBad, action: "paste_url", value: null, url: X.js, kind: "transcript", note: X.img, at: t(-20) }));
  }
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
    published: SEED_NOW, nm_first_seen: SEED_NOW, ingested_at: SEED_NOW, excerpt: null, story_of: null, skip_reason: null, ...over };
  return Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
      attempts, excerpt, story_of, skip_reason) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, 0, ?, ?, ?)`)
    .run(100_000 + n, it.source_key, it.ticker, it.url, it.title, it.published, it.nm_first_seen, it.ingested_at, it.skip_reason ? "skipped" : "pending", it.excerpt,
      it.story_of, it.skip_reason).lastInsertRowid);
}
export function addAuxItem(d, over = {}) {
  const db = d?.db ?? d;
  const n = ++synRow;
  const it = { source_key: "syn_aux", entity_key: "syn_aux", url: `https://synthco.example.com/news/${n}`, title: `Synthco synthetic item ${n}`,
    published: SEED_NOW, nm_first_seen: SEED_NOW, ingested_at: SEED_NOW, skip_reason: null, ...over };
  return Number(db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
      ingested_at, state, attempts, coverage_subject, skip_reason) VALUES (?, ?, ?, 'Synthco Aux', 'private', ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?)`)
    .run(200_000 + n, it.source_key, it.entity_key, it.url, it.title, it.published, it.nm_first_seen, it.ingested_at, it.skip_reason ? "skipped" : "pending",
      it.skip_reason).lastInsertRowid);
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
