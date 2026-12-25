// A made-up Zenith with something on every portal page, for the tests of the page looks (test/portal-look*.test.js) and for
// taking pictures of the pages by hand: zenith-db with every migration, the switches the pages read, and rows for Coverage,
// Auxiliary, Next up, Earnings, Add news and the rest. The feeds list only covered tickers, so the first plain ones of the
// bundled covered.json carry the rows; every title, link and figure is made up (example.com). Freeze Date at NOW first:
// the pages and the feeds read the clock.
import { readFileSync } from "node:fs";
import { zenithDb, newsDb } from "./worker-env.js";
import { TOKENS, ORIGIN, UA, portalTables, sessionCookie, pfetch } from "./portal.js";
import { insertRow, rows, coverageCard, auxCard } from "./earnings-fixtures.js";

export const NOW = Date.parse("2026-03-18T14:00:00.000Z"); // 10:00 in New York, a Wednesday
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (ms) => new Date(NOW - ms).toISOString();
const day = (n) => new Date(NOW + n * DAY).toISOString().slice(0, 10);
const COVERED = JSON.parse(readFileSync(new URL("../../worker/src/covered.json", import.meta.url), "utf8"));
export const [T1, T2, T3, T4] = COVERED.tickers.filter((t) => /^[A-Z]{3,4}$/.test(t));
// Every switch a page reads, so every part of it is drawn. The push key is made-up bytes: nothing is ever sent here.
export const SWITCHES = { ASK: "on", ASK_TEXT: "on", RECS: "on", OWNER_GRADES: "on", EARNINGS: "summarize", PUSH_ENABLED: "1",
  VAPID_PUBLIC_KEY: Buffer.from([4, ...Array(64).fill(7)]).toString("base64url") };

const bandOf = (s) => (s === null ? "duplicate" : s >= 90 ? "lead" : s >= 70 ? "digest" : s >= 40 ? "borderline" : "reject");
const words = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1]} ${d}, ${y}`; };

export function seedLook(DB) {
  const db = DB.db;
  const run = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
  let n = 0;
  const cov = (ticker, title, score, { age = HOUR, key = "syn_press", why = "Synthetic: the order is worth 2.3 times the made-up yearly revenue, and the buyer paid a part of it now.", type = "order", role = null, dup = null, headline = null, tag = null, read = 1, flags = "[]" } = {}) => {
    n++;
    const id = run(`INSERT INTO items (nm_rowid, source_key, ticker, role, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, attempts)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0)`, 700_000 + n, key, ticker, role, `https://news.example.com/c/${n}`, title, at(age), at(age), at(age));
    if (score === undefined) return id;
    const g = run(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, event_type, read_source, confidence, flags, dup_of, graded_at${headline ? ", headline, headline_tag" : ""})
      VALUES (?, ?, 'syn-run', 'r-test', 'm', ?, ?, ?, NULL, ?, ?, 0.8, ?, ?, ?${headline ? ", ?, ?" : ""})`, id, ticker, score, bandOf(score), why, type, read, flags, dup === null ? null : String(dup), at(age - 5 * MIN), ...(headline ? [headline, tag] : []));
    db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, id);
    return id;
  };
  const aux = (entity, title, score, { age = HOUR, key = "syn_aux_news", status = "private", type = "order", reads = `[{"ticker":"${T1}","direction":"+"}]`, why = "Synthetic: a supplier of the made-up fleet doubles its output." } = {}) => {
    n++;
    const id = run(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen, ingested_at, state, attempts, coverage_subject)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'pending', 0, 0)`, 800_000 + n, key, entity.toLowerCase().replace(/\W+/g, "_"), entity, status, `https://news.example.com/a/${n}`, title, at(age), at(age), at(age));
    if (score === undefined) return id;
    const g = run(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, event_type, reads_through, flags, confidence, read_source, graded_at)
      VALUES (?, 'syn-aux', ?, NULL, ?, ?, ?, ?, ?, '[]', 0.8, 1, ?)`, id, entity, score, bandOf(score), why, type, reads, at(age - 5 * MIN));
    db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, id);
    return id;
  };
  const ids = {};
  ids.lead = cov(T1, "Testco signs a made-up order for 6,000 widgets with a synthetic port; first units ship in June", 94, { age: 38 * MIN, key: "edgar_syn" });
  ids.copy1 = cov(T1, "Testco wins the made-up widget order", null, { age: 30 * MIN, dup: ids.lead });
  ids.copy2 = cov(T1, "Synthetic port orders 6,000 widgets from Testco", null, { age: 25 * MIN, dup: ids.lead });
  ids.lead2 = cov(T2, "A made-up agency awards Sample Unmanned a synthetic imaging contract worth up to $285M over five years", 91, { age: 18 * HOUR, type: "award" });
  ids.digest = cov(T3, "Sample Mobility opens a made-up service in a second city", 82, { age: 3 * HOUR, type: "deployment", why: "Synthetic: a second city, with 40 vehicles on the road and no safety driver." });
  ids.partner = cov(T2, "A synthetic partner of Sample Unmanned raises its made-up guidance", 74, { age: 5 * HOUR, role: "relationship", type: "guidance", key: "syn_rel_partner" });
  ids.unread = cov(T4, "Sample Freight names a new made-up finance chief", 66, { age: 6 * HOUR, type: "exec_change", read: 0, why: "Synthetic: a change at the top, with no reason stated." });
  ids.border = cov(T1, "Testco speaks at a synthetic trade show", 55, { age: 7 * HOUR, type: "event" });
  ids.low = cov(T2, "Sample Unmanned repaints its made-up head office", 20, { age: 9 * HOUR, type: "event", why: "Synthetic: no effect on the business." });
  ids.wait = cov(T3, "Sample Mobility files a synthetic notice", undefined, { age: 20 * MIN });
  ids.yday = cov(T4, "Sample Freight adds a made-up lane between two synthetic towns", 71, { age: 27 * HOUR, type: "deployment" });
  ids.rare = cov(T1, "Sample Rival wins a made-up contract that Testco also bid for", 83, { age: 28 * HOUR, role: "rival", key: "syn_rival", type: "award" });
  // Dates ahead: a notice for each, as the grader files them.
  ids.confNotice = cov(T1, `Testco to speak at the Synthetic Robotics Conference on ${words(day(0))} at 5:00 p.m. ET`, 62, { age: 26 * HOUR, type: "event", flags: '["reason:calendar_card"]' });
  ids.meetNotice = cov(T3, `Sample Mobility to host an investor day on ${words(day(6))}`, 76, { age: 50 * HOUR, type: "event", flags: '["reason:calendar_card"]' });
  for (let i = 1; i <= 8; i++) cov([T2, T3, T4, T1][i % 4], `Sample company ${i} to present at the Synthetic Freight Conference on ${words(day(6 + i * 2))}`, 45, { age: (52 + i) * HOUR, type: "event", flags: '["reason:calendar_card"]' });

  ids.auxLead = aux("Synthco", "Synthco opens a made-up plant for widget parts and doubles its output", 91, { age: 50 * MIN });
  ids.auxDigest = aux("Synthetic Works", "Synthetic Works wins a made-up port contract", 78, { age: 4 * HOUR, status: "public", type: "contract" });
  ids.auxProgram = aux("Made-up Budget Office", "A synthetic budget adds money for made-up unmanned ships", 71, { age: 8 * HOUR, status: "program", key: "drv_syn_budget", type: "program" });
  ids.auxBorder = aux("Synthco", "Synthco hires a made-up plant manager", 61, { age: 10 * HOUR, type: "exec_change", reads: "[]" });
  ids.auxLow = aux("Synthetic Works", "Synthetic Works sponsors a made-up race", 22, { age: 11 * HOUR, status: "public", reads: "[]", type: "event" });
  ids.auxWait = aux("Synthco", "Synthco files a made-up form", undefined, { age: 15 * MIN });
  ids.auxNotice = aux("Synthetic Works", `Synthetic Works to report second quarter results on ${words(day(8))}`, 48, { age: 30 * HOUR, status: "public", type: "earnings_date", reads: "[]" });

  // A label from the owner and a grade of the owner's own.
  const gid = (id) => db.prepare("SELECT grade_id FROM items WHERE id = ?").get(id).grade_id;
  run("INSERT INTO feedback (item_id, ticker, label, grade_id, created_at) VALUES (?, ?, 'medium', ?, ?)", ids.digest, T3, gid(ids.digest), at(HOUR));
  run("INSERT INTO feedback (item_id, ticker, label, owner_score, grade_id, created_at) VALUES (?, ?, 'too_low', 88, ?, ?)", ids.unread, T4, gid(ids.unread), at(HOUR));

  // Earnings: two released quarters with a full card, a first take, and one date ahead; and one on Auxiliary.
  let c = 0;
  const watch = (over) => insertRow(db, "earnings_watch", rows.watch({ cik: null, transcript_source: null, aliases_json: "[]", ir_hosts_json: "[]", ...over }));
  const summary = (event_id, card, submitted_at) => insertRow(db, "earnings_summaries", rows.summary({ event_id, version: 1, stage: card.stage, format: card.format,
    claim_id: `00000000-0000-4000-8000-${String(++c).padStart(12, "0")}`, submitted_at, card_json: JSON.stringify(card), links_json: JSON.stringify(card.links) }));
  const event = (over) => insertRow(db, "earnings_events", rows.event({ period_key: "FY2026Q3", ...over }));
  const w1 = watch({ subject: T1, display_name: "Testco Corp.", ticker: T1 }), w2 = watch({ subject: T2, display_name: "Sample Unmanned Inc.", ticker: T2 }), w3 = watch({ subject: T3, display_name: "Sample Mobility Inc.", ticker: T3 }), w4 = watch({ subject: T4, display_name: "Sample Freight Inc.", ticker: T4 });
  ids.ev1 = event({ watch_id: w1, subject: T1, period_label: "third quarter of fiscal 2026", state: "transcript_found", release_at: at(17 * HOUR), call_at: at(16 * HOUR), first_take_at: at(16 * HOUR), full_at: at(14 * HOUR) });
  summary(ids.ev1, coverageCard({ eight: true }), at(14 * HOUR));
  ids.ev2 = event({ watch_id: w2, subject: T2, period_label: "first quarter of fiscal 2027", state: "transcript_found", release_at: at(19 * HOUR), call_at: at(18 * HOUR), full_at: at(15 * HOUR) });
  summary(ids.ev2, coverageCard({ label: "first quarter of fiscal 2027", withheldOn: 1, alert: "Withheld from the prints: revenue" }), at(15 * HOUR));
  ids.ev3 = event({ watch_id: w3, subject: T3, period_label: "fourth quarter of 2025", state: "released", release_at: at(2 * HOUR), call_at: at(-30 * MIN), first_take_at: at(90 * MIN) });
  summary(ids.ev3, coverageCard({ stage: "first_take", label: "fourth quarter of 2025", transcript: null }), at(90 * MIN));
  ids.ev4 = event({ watch_id: w4, subject: T4, period_label: "first quarter of 2026", state: "expected", release_at: null, expected_date: day(9), expected_time: "after the close" });
  const wa = watch({ pipeline: "aux", subject: "synthco", display_name: "Synthco (a made-up supplier)", ticker: null });
  ids.evAux = event({ watch_id: wa, pipeline: "aux", subject: "synthco", period_label: "third quarter of 2026", state: "transcript_found", release_kind: "aux", release_at: at(5 * HOUR), call_at: at(4 * HOUR), full_at: at(2 * HOUR) });
  summary(ids.evAux, auxCard(), at(2 * HOUR));

  // Add news: one message that is graded, one that waits.
  const ask = (input, over = {}) => insertRow(db, "ask_requests", { kind: "miss", input, state: "queued", outcome: "waiting", created_at: at(2 * HOUR), updated_at: at(HOUR), ...over });
  ids.ask1 = ask("https://news.example.com/c/1", { url: "https://news.example.com/c/1", title: "Testco signs a made-up order", ticker: T1, why: "First widget orders at ports", want_score: 85, state: "done", outcome: "graded", pipeline: "coverage", item_id: ids.lead });
  ids.ask2 = ask("Example Harbor orders made-up cranes for a new terminal", { title: "Example Harbor orders made-up cranes for a new terminal" });

  // One recommendation.
  insertRow(db, "recommendations", { universe_id: "u1", kind: "entity", target_key: "synthco panel", subject: T1, name: "Synthco Panel Widgets", top_trigger: "sec_201",
    triggers: JSON.stringify([{ trigger: "sec_201", weight: 90, record: true, at: at(DAY), ref: "sec:1" }]), strength: 50, proposal: JSON.stringify({ entity: { name: "Synthco Panel" }, edge: { kind: "watch" }, feeds: [] }),
    evidence: "[]", seen: "[]", hosts: "[]", status: "open", decisions: "[]", applied: null, history: 0, probe_state: "none", created_at: at(DAY), last_seen_at: at(DAY) });

  // The stored morning brief.
  const row = (n, over = {}) => ({ grade_id: n, item_id: n, ticker: T1, score: 80, band: "digest", event_type: "contract", why: "Synthetic: a made-up reason.", note_hook: null, read_source: 1, graded_at: at(20 * HOUR),
    title: `Synthetic brief row ${n}`, url: `https://example.com/b/${n}`, role: null, item_ticker: T1, source_key: "syn_press", nm_first_seen: at(21 * HOUR), headline: null, ...over });
  const auxRow = (n, over = {}) => ({ ...row(n), pipeline: "aux", entity_key: `entity_${n}`, entity_name: `Synthetic Entity ${n}`, status: "media", ...over });
  const date = (n, text) => ({ ticker: T1, kind: "catalyst", start: day(n), end: day(n), precision: "day", text });
  const brief = { kind: "brief_am", generated_at: at(3 * HOUR), from: at(27 * HOUR), to: at(3 * HOUR), today: day(0), leads_digests: [{ ticker: T1, items: [row(101, { score: 91, band: "lead" }), row(102)] }],
    counterparty: [row(103, { role: "customer", title: "A made-up customer row" })], council_outcomes: [], to_label: [], catalysts: [date(2, "Synthetic catalyst")],
    waiting: { count: 1, counterparty_count: 0, oldest: at(4 * HOUR), held: 0, items: [{ item_id: 301, ticker: T1, title: "A made-up waiting row", url: "https://example.com/w", source_key: "syn_press", state: "pending", nm_first_seen: at(4 * HOUR) }] },
    health: { grader_last_run: at(4 * HOUR), graded_in_window: 3, news_monitor: { failing: [] } },
    competitors: { by_ticker: [{ ticker: T1, items: [{ ...auxRow(201, { title: "A made-up peer row" }), direction: "+" }] }], count: 1, listed: 1, more: 0, below: [], unassigned: 0, waiting: { n: 1, held: 0 }, rival_sources: 2 },
    industry: { items: [{ ...auxRow(202, { title: "A made-up industry row", status: "program", score: 74 }), tag: "program", tickers: [T1] }], count: 1, below: [], unassigned: 0, waiting: { n: 0, held: 0 }, registers: [{ text: "Synthetic register (2026-02): 5 (+1 since 2026-01)" }] },
    calendar: [date(2, "Synthetic catalyst"), date(20, "A made-up calendar entry")] };
  const counts = { leads_digests: 2, counterparty: 1, waiting: 1, held: 0, catalysts: 1, council_outcomes: 0, competitors: 1, industry: 1, competitors_below: 0, industry_below: 0, registers: 1, calendar: 2 };
  insertRow(db, "brief_days", { universe_id: "u1", day: day(0), kind: "brief_am", status: "ok", attempts: 1, window_from: at(27 * HOUR), window_to: at(3 * HOUR), built_at: at(3 * HOUR), counts: JSON.stringify(counts), contents: JSON.stringify(brief) });
  return ids;
}

// lookSite(worker, { LOOK, ...env }) -> { env, ids, get(path, options), pages } (portal.js pfetch options; signed in unless cookie is null).
export function lookSite(worker, extra = {}) {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...SWITCHES, ...extra };
  portalTables(env.DB);
  const ids = seedLook(env.DB);
  const get = async (path, { cookie, ...o } = {}) => pfetch(worker, env, path, { cookie: cookie === null ? undefined : cookie ?? (await sessionCookie(env, NOW)), ua: UA.iphone, ...o });
  const post = (path, o = {}) => get(path, { method: "POST", origin: ORIGIN, ...o });
  // Every page, by a short name.
  const pages = {
    coverage: "/p/coverage", "coverage-latest": "/p/coverage?mode=latest", aux: "/p/aux", "aux-latest": "/p/aux?mode=latest", ask: "/p/ask", search: "/p/search", "search-results": "/p/search?q=made-up",
    today: "/p/today", "today-14d": "/p/today?range=14d", companies: "/p/c", company: `/p/c/${T1}`, competitors: "/p/competitors", industry: "/p/industry", rare: "/p/rare", brief: "/p/brief", archive: "/p/archive",
    "archive-aux": "/p/archive?pipeline=aux", recs: "/p/recs", earnings: "/p/earnings", "earnings-event": `/p/earnings?e=${ids.ev1}`, alerts: "/p/alerts", item: `/p/item?kind=coverage&id=${ids.lead}`,
    "item-aux": `/p/item?kind=aux&id=${ids.auxLead}`, pair: "/p/pair", missing: "/p/nothing-here",
  };
  return { env, ids, get, post, pages };
}
