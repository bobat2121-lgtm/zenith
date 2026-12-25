// Earnings summaries: the admin route (admin token only; works with EARNINGS off, so the watch list can
// be seeded before detection is switched on). Never returns a text body.
//   GET  /v1/admin/earnings?view=watch|hosts|candidates|events&limit=
//   POST /v1/admin/earnings { action: watch_upsert | watch_seed_covered | watch_disable | watch_enable |
//        watch_probe | host_resume | rescan | tick, ... }
// The watch list lives only in earnings_watch (nothing of it is in the repo). A watch's source keys decide
// detection only; its own-host list (ir_hosts) is the only set of hosts an IR fetch may request.
import { json, nowIso } from "./lib.js";
import { frontMatter } from "./calendar.js";
import { earningsMode } from "./earnings-mode.js";
import { earningsTick } from "./earnings-tick.js";
import { irHostValid, suffixHit, NEVER_AUTO, THIRD_PARTY_HOSTS } from "./earnings-net.js";
import { parseWatchRow } from "./earnings-detect.js";
import { CURSOR_COV, CURSOR_AUX, STATE_PUT_SQL } from "./earnings-store.js";
import { SA_HOST, slugOf } from "./earnings-sources.js";
import { deskResume, hasDesk, sitePauses } from "./reader-desk.js";

const UNIVERSE = "u1";
const VIEWS = ["watch", "hosts", "candidates", "events"];
export const MAX_UPSERT_ROWS = 100;
export const MAX_IR_HOSTS = 8;
export const RESCAN_MAX_HOURS = 168;

const WATCH_VIEW_SQL = `SELECT id, universe_id, pipeline, subject, display_name, ticker, cik, source_keys_json, aliases_json, ir_hosts_json, transcript_source,
  transcript_status, transcript_checked_at, enabled, created_at, updated_at FROM earnings_watch ORDER BY id`;
const HOSTS_VIEW_SQL = `SELECT host, robots_status, length(robots_text) AS robots_len, robots_at, terms_sha, terms_at, terms_changed_at, paused_until,
  pause_reason, hour_key, hour_count, last_fetch_at FROM earnings_hosts ORDER BY host`;
const CANDIDATES_VIEW_SQL = `SELECT id, watch_id, pipeline, item_id, role, src, form, title, url, first_seen, ingested_at, status, tries, next_at, last_status,
  event_id, created_at, updated_at FROM earnings_candidates ORDER BY id DESC LIMIT ?`;
const EVENTS_VIEW_SQL = `SELECT e.id, e.watch_id, e.pipeline, e.subject, e.period_key, e.period_label, e.state, e.close_reason, e.expected_date, e.expected_time,
  e.release_at, e.release_src, e.release_text_at, e.call_at, e.call_at_source, e.webcast_url, e.poll_next_at, e.poll_count, e.poll_last_status,
  e.transcript_seen_at, e.first_take_at, e.full_at, e.created_at, e.updated_at,
  (SELECT COUNT(*) FROM earnings_texts t WHERE t.event_id = e.id) AS texts,
  (SELECT COUNT(*) FROM earnings_summaries s WHERE s.event_id = e.id) AS summaries,
  (SELECT COUNT(*) FROM earnings_fires f WHERE f.event_id = e.id) AS fires
  FROM earnings_events e ORDER BY e.id DESC LIMIT ?`;

const watchOut = (r) => {
  const w = parseWatchRow(r);
  const { source_keys_json, aliases_json, ir_hosts_json, ...rest } = r; // eslint-disable-line no-unused-vars
  return { ...rest, enabled: Number(r.enabled), source_keys: w.source_keys, aliases: w.aliases, ir_hosts: w.ir_hosts };
};

export async function earningsAdminRoute(env, url) {
  const view = url.searchParams.get("view") || "watch";
  if (!VIEWS.includes(view)) return json({ error: `view must be one of ${VIEWS.join(", ")}` }, 400);
  const raw = Math.trunc(Number(url.searchParams.get("limit")));
  const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 100) : 100;
  const all = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
  if (view === "watch") return json((await all(WATCH_VIEW_SQL)).map(watchOut));
  if (view === "hosts") {
    const rows = await all(HOSTS_VIEW_SQL), desk = hasDesk(env) ? (await sitePauses(env)).desk : null;
    return json(hasDesk(env) ? rows.map((r) => (r.host === SA_HOST ? { ...r, desk } : r)) : rows);
  }
  if (view === "candidates") return json(await all(CANDIDATES_VIEW_SQL, limit));
  return json(await all(EVENTS_VIEW_SQL, limit));
}

// --- Validation -----------------------------------------------------------------------------------
const isStr = (v, lo, hi) => typeof v === "string" && v.length >= lo && v.length <= hi;
const KEY_RE = /^[a-z0-9_]{1,64}$/;

// -> { row } | { error }. `has` lists the optional fields given (ir_hosts and enabled omitted keep the stored value).
export function validateWatchRow(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return { error: "row must be an object" };
  if (r.pipeline !== "coverage" && r.pipeline !== "aux") return { error: "pipeline must be coverage or aux" };
  if (!isStr(r.subject, 1, 80)) return { error: "subject must be 1-80 characters" };
  if (!isStr(r.display_name, 1, 120)) return { error: "display_name must be 1-120 characters" };
  if (r.ticker != null && !isStr(r.ticker, 1, 12)) return { error: "ticker must be 1-12 characters" };
  if (r.cik != null && !(typeof r.cik === "string" && /^\d{10}$/.test(r.cik))) return { error: "cik must be 10 digits" };
  if (!Array.isArray(r.source_keys) || !r.source_keys.every((k) => typeof k === "string" && KEY_RE.test(k))) return { error: "source_keys must be keys matching [a-z0-9_]{1,64}" };
  const sourceKeys = JSON.stringify([...new Set(r.source_keys)]);
  if (sourceKeys.length > 4000) return { error: "source_keys too long" };
  if (r.aliases != null && (!Array.isArray(r.aliases) || !r.aliases.every((a) => isStr(a, 1, 120)))) return { error: "aliases must be strings" };
  const aliases = JSON.stringify(r.aliases ?? []);
  if (aliases.length > 2000) return { error: "aliases too long" };
  let irHosts = null;
  if (r.ir_hosts !== undefined) {
    if (!Array.isArray(r.ir_hosts) || r.ir_hosts.length > MAX_IR_HOSTS) return { error: `ir_hosts must be a list of at most ${MAX_IR_HOSTS} hosts` };
    const bad = r.ir_hosts.find((h) => !irHostValid(h));
    if (bad !== undefined) return { error: `ir_hosts entry not allowed: ${String(bad).slice(0, 80)}` };
    irHosts = JSON.stringify([...new Set(r.ir_hosts)]);
    if (irHosts.length > 1000) return { error: "ir_hosts too long" };
  }
  if (r.transcript_source != null && !(typeof r.transcript_source === "string" && slugOf(r.transcript_source))) return { error: "transcript_source must be stockanalysis:<slug> or stockanalysis:<exchange>/<TICKER>" };
  if (r.enabled !== undefined && ![true, false, 0, 1].includes(r.enabled)) return { error: "enabled must be a boolean" };
  return { row: { pipeline: r.pipeline, subject: r.subject, display_name: r.display_name, ticker: r.ticker ?? null, cik: r.cik ?? null,
    source_keys_json: sourceKeys, aliases_json: aliases, ir_hosts_json: irHosts, transcript_source: r.transcript_source ?? null,
    enabled: r.enabled === undefined ? null : Number(Boolean(r.enabled)) } };
}

const UPSERT_SQL = `INSERT INTO earnings_watch (universe_id, pipeline, subject, display_name, ticker, cik, source_keys_json, aliases_json, ir_hosts_json,
  transcript_source, transcript_status, enabled, created_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
  ON CONFLICT (universe_id, pipeline, subject) DO UPDATE SET display_name = excluded.display_name, ticker = excluded.ticker, cik = excluded.cik,
    source_keys_json = excluded.source_keys_json, aliases_json = excluded.aliases_json, ir_hosts_json = excluded.ir_hosts_json,
    transcript_source = excluded.transcript_source, transcript_status = excluded.transcript_status, enabled = excluded.enabled,
    updated_at = excluded.updated_at`;

async function watchUpsert(env, body) {
  const rows = body?.rows;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_UPSERT_ROWS) return json({ error: `rows must be a list of 1-${MAX_UPSERT_ROWS} rows` }, 400);
  const errors = [], valid = [], seen = new Set();
  rows.forEach((r, i) => {
    const v = validateWatchRow(r);
    if (v.error) { errors.push({ index: i, error: v.error }); return; }
    const k = `${v.row.pipeline}|${v.row.subject}`;
    if (seen.has(k)) { errors.push({ index: i, error: "duplicate pipeline and subject" }); return; }
    seen.add(k);
    valid.push(v.row);
  });
  if (errors.length) return json({ upserted: 0, unchanged: 0, errors }, 400);
  const stored = new Map(((await env.DB.prepare(WATCH_VIEW_SQL).all()).results || []).filter((r) => r.universe_id === UNIVERSE)
    .map((r) => [`${r.pipeline}|${r.subject}`, r]));
  const at = nowIso();
  const stmts = [];
  let unchanged = 0;
  for (const v of valid) {
    const old = stored.get(`${v.pipeline}|${v.subject}`);
    const next = { ...v, ir_hosts_json: v.ir_hosts_json ?? old?.ir_hosts_json ?? "[]", enabled: v.enabled ?? (old ? Number(old.enabled) : 1) };
    next.transcript_status = old && old.transcript_source === next.transcript_source ? old.transcript_status : "unchecked";
    const same = old && ["display_name", "ticker", "cik", "source_keys_json", "aliases_json", "ir_hosts_json", "transcript_source", "enabled"]
      .every((f) => String(old[f] ?? "") === String(next[f] ?? ""));
    if (same) { unchanged++; continue; }
    stmts.push(env.DB.prepare(UPSERT_SQL).bind(UNIVERSE, next.pipeline, next.subject, next.display_name, next.ticker, next.cik, next.source_keys_json,
      next.aliases_json, next.ir_hosts_json, next.transcript_source, next.transcript_status, next.enabled, at));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ upserted: stmts.length, unchanged, errors: [] });
}

// --- Seed from the covered list -------------------------------------------------------------------
// The company's main feed (named without an underscore) or a releases / press / newsroom / IR feed.
export const RELEASE_KEY_RE = /^[a-z0-9]+$|_(?:releases|press|newsroom|news|ir|ir_docs|pr)$/;

// The own-host list of one covered ticker: the channel hosts of its release keys, minus Nasdaq backup feeds,
// counterparty keys, third-party and denylisted hosts, and hosts that also serve another ticker's key.
// -> { hosts: string[] (sorted, at most 8), excluded: [{ key, host, why }] }. Pure; no fetch.
export function seedIrHosts(covered, ticker) {
  const sources = covered?.sources || {}, channels = covered?.channels || {}, counterparty = covered?.counterparty || {};
  const others = new Set(Object.keys(sources).filter((k) => sources[k] !== ticker).map((k) => String(channels[k] || "").toLowerCase()).filter(Boolean));
  const kept = new Set(), excluded = [];
  for (const k of Object.keys(sources)) {
    if (sources[k] !== ticker) continue;
    const d = String(channels[k] || "").toLowerCase();
    if (!d) continue;
    let why = null;
    if (k.endsWith("_nasdaq")) why = "backup_feed";
    else if (Object.prototype.hasOwnProperty.call(counterparty, k)) why = "counterparty";
    else if (!RELEASE_KEY_RE.test(k)) why = "not_release_key";
    else if (!irHostValid(d)) why = suffixHit(d, THIRD_PARTY_HOSTS) || suffixHit(d, NEVER_AUTO) ? "third_party" : "invalid";
    else if (others.has(d)) why = "shared_host";
    if (why) excluded.push({ key: k, host: d, why });
    else kept.add(d);
  }
  const sorted = [...kept].sort();
  for (const d of sorted.slice(MAX_IR_HOSTS)) excluded.push({ key: Object.keys(sources).find((k) => sources[k] === ticker && String(channels[k] || "").toLowerCase() === d), host: d, why: "over_8" });
  return { hosts: sorted.slice(0, MAX_IR_HOSTS), excluded };
}

// A front-matter value ("name:", "cik:") with quotes and a trailing # comment stripped.
function fmValue(fm, key) {
  const m = new RegExp(`^${key}:\\s*(.+?)\\s*(?:#.*)?$`, "m").exec(fm);
  return m ? m[1].trim().replace(/^(["'])(.*)\1$/, "$2").trim() : null;
}
export function sheetIdentity(md) {
  const fm = md ? frontMatter(md) : "";
  const name = fm ? fmValue(fm, "name") : null;
  const cik = fm ? fmValue(fm, "cik") : null;
  return { display_name: name ? name.slice(0, 120) : null, cik: cik && /^\d{10}$/.test(cik) ? cik : null };
}

const SEED_SQL = `INSERT INTO earnings_watch (universe_id, pipeline, subject, display_name, ticker, cik, source_keys_json, aliases_json, ir_hosts_json,
  transcript_source, created_at, updated_at) VALUES (?1, 'coverage', ?2, ?3, ?2, ?4, ?5, '[]', ?6, ?7, ?8, ?8)
  ON CONFLICT (universe_id, pipeline, subject) DO NOTHING`;

async function seedCovered(env, body, { covered, companies }) {
  const dry = body?.dry_run === true;
  const tickers = Array.isArray(covered?.tickers) ? covered.tickers : [];
  const existing = new Set(((await env.DB.prepare(WATCH_VIEW_SQL).all()).results || [])
    .filter((r) => r.universe_id === UNIVERSE && r.pipeline === "coverage").map((r) => r.subject));
  const records = new Set(Array.isArray(covered?.records) ? covered.records : []);
  const irHosts = {}, excluded = {}, rows = [];
  for (const t of tickers) {
    const keys = Object.keys(covered.sources || {}).filter((k) => covered.sources[k] === t);
    for (const r of records) if (r.startsWith("edgar_") && covered.sources?.[r] === t && !keys.includes(r)) keys.push(r);
    const seed = seedIrHosts(covered, t);
    irHosts[t] = seed.hosts;
    if (seed.excluded.length) excluded[t] = seed.excluded;
    if (existing.has(t)) continue;
    const id = sheetIdentity(companies?.[t]);
    rows.push([t, id.display_name || t, id.cik, JSON.stringify(keys.filter((k) => /^[a-z0-9_]{1,64}$/.test(k))), JSON.stringify(seed.hosts),
      /^[A-Z]{1,5}$/.test(t) ? `stockanalysis:${t.toLowerCase()}` : null]);
  }
  const existingCount = tickers.filter((t) => existing.has(t)).length;
  if (dry) return json({ would_insert: rows.length, existing: existingCount, ir_hosts: irHosts, excluded });
  const at = nowIso();
  let inserted = 0;
  if (rows.length) {
    const res = await env.DB.batch(rows.map((r) => env.DB.prepare(SEED_SQL).bind(UNIVERSE, r[0], r[1], r[2], r[3], r[4], r[5], at)));
    inserted = res.reduce((n, x) => n + (Number(x?.meta?.changes) || 0), 0);
  }
  return json({ inserted, existing: existingCount, ir_hosts: irHosts, excluded });
}

// --- Other actions --------------------------------------------------------------------------------
const pickWatch = (b) => (b?.pipeline === "coverage" || b?.pipeline === "aux") && isStr(b?.subject, 1, 80);

async function setEnabled(env, body, enabled) {
  if (!pickWatch(body)) return json({ error: "pipeline and subject are required" }, 400);
  const r = await env.DB.prepare("UPDATE earnings_watch SET enabled = ?1, updated_at = ?2 WHERE universe_id = ?3 AND pipeline = ?4 AND subject = ?5")
    .bind(enabled, nowIso(), UNIVERSE, body.pipeline, body.subject).run();
  return Number(r?.meta?.changes) ? json({ ok: true }) : json({ error: "no such watch" }, 404);
}

async function watchProbe(env, body) {
  const one = body?.pipeline !== undefined || body?.subject !== undefined;
  if (one && !pickWatch(body)) return json({ error: "give both pipeline and subject, or neither" }, 400);
  const r = one
    ? await env.DB.prepare(`UPDATE earnings_watch SET transcript_status = 'unchecked', updated_at = ?1 WHERE universe_id = ?2 AND pipeline = ?3 AND subject = ?4
        AND transcript_source IS NOT NULL`).bind(nowIso(), UNIVERSE, body.pipeline, body.subject).run()
    : await env.DB.prepare("UPDATE earnings_watch SET transcript_status = 'unchecked', updated_at = ?1 WHERE universe_id = ?2 AND transcript_source IS NOT NULL")
      .bind(nowIso(), UNIVERSE).run();
  return json({ reset: Number(r?.meta?.changes) || 0 });
}

// Ends the pause that is named, never both: a terms pause ends when a person has read the page, a block needs time. The transcript
// site has two, this reader's own and the desk's (reader-desk.js); { desk: true } ends the desk's. The answer shows both as they stand then.
async function hostResume(env, body) {
  const host = body?.host;
  if (!(typeof host === "string" && /^[a-z0-9.-]{3,253}$/.test(host))) return json({ error: "host is required" }, 400);
  const site = host === SA_HOST;
  if (site && body.desk === true) {
    return await deskResume(env) ? json({ ok: true, pauses: await sitePauses(env) }) : json({ error: "the desk did not answer" }, 502);
  }
  const r = await env.DB.prepare("UPDATE earnings_hosts SET paused_until = NULL, pause_reason = NULL WHERE host = ?").bind(host).run();
  if (!Number(r?.meta?.changes)) return json({ error: "no such host" }, 404);
  return json(site ? { ok: true, pauses: await sitePauses(env) } : { ok: true });
}

// Moves a pipeline's cursor back to just before the first row ingested in the last `hours` (never forward).
async function rescan(env, body) {
  const pipeline = body?.pipeline;
  const hours = body?.hours;
  if (pipeline !== "coverage" && pipeline !== "aux") return json({ error: "pipeline must be coverage or aux" }, 400);
  if (!Number.isInteger(hours) || hours < 1 || hours > RESCAN_MAX_HOURS) return json({ error: `hours must be a whole number 1-${RESCAN_MAX_HOURS}` }, 400);
  const table = pipeline === "coverage" ? "items" : "aux_items";
  const key = pipeline === "coverage" ? CURSOR_COV : CURSOR_AUX;
  const row = await env.DB.prepare(`SELECT (SELECT MIN(id) FROM ${table} WHERE ingested_at >= ?1) AS first, (SELECT MAX(id) FROM ${table}) AS max,
    (SELECT value FROM earnings_state WHERE key = ?2) AS cur`).bind(nowIso(Date.now() - hours * 3_600_000), key).first();
  let cursor = row?.first != null ? Number(row.first) - 1 : Number(row?.max) || 0;
  if (row?.cur != null && /^\d+$/.test(row.cur)) cursor = Math.min(cursor, Number(row.cur));
  await env.DB.prepare(STATE_PUT_SQL).bind(key, String(cursor)).run();
  return json({ cursor });
}

// deps: { covered, companies } (the bundled covered list and company sheets), fetchImpl (tests).
export async function earningsAdmin(env, body, deps = {}) {
  const action = body?.action;
  switch (action) {
    case "watch_upsert": return watchUpsert(env, body);
    case "watch_seed_covered": return seedCovered(env, body, deps);
    case "watch_disable": return setEnabled(env, body, 0);
    case "watch_enable": return setEnabled(env, body, 1);
    case "watch_probe": return watchProbe(env, body);
    case "host_resume": return hostResume(env, body);
    case "rescan": return rescan(env, body);
    case "tick": {
      if (earningsMode(env) === "off") return json({ error: "earnings is off" }, 409);
      return json(await earningsTick(env, { dry: body?.dry_run === true, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) }));
    }
    default: return json({ error: "action must be one of watch_upsert, watch_seed_covered, watch_disable, watch_enable, watch_probe, host_resume, rescan, tick" }, 400);
  }
}
