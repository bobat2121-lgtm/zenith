// Phase 4 recommendations: the SEC look-back seed (dark: RECS=on).
//   admin : POST /v1/admin/recs/sec-seed { dry_run (default true), days 1-400 (default 365) }
// The route reads only the submissions JSON of each covered CIK (data.sec.gov), inside the SEC lease
// and the SEC parties pause, picks the 8-K and 8-K/A filings with Item 1.01 or 2.01 within days and
// the latest 10-K or 10-K/A, and queues every accession not yet done in the meta queue rec_sec_seed.
// It reads no filing: sec-parties.js's RECS-gated drain is the only reader of queued accessions. It
// never writes sec_parties_seed (the pass reads and rewrites that key without the lease, so an append
// made during a tick could be lost). Former names renamed within days are queued for the recommender
// (rec_seed_renames), and the current filer name seeds rec_filer_names when it has none.
// A dry run makes the same reads and writes nothing. Audit action rec_seed (counts only).
//
//   upsertSecSighting(db, s, { now }) -> { ok, upserted, warning? }
//     One accession sighting of the drain into expansion_candidates (origin sec_filing): seen key
//     sec:<accession>, or coverage:<item id> when zenith holds the filing's item. Its evidence entry
//     carries relation, src, form, items, accession, seed and site. Not expansion.js's upsertSightings:
//     its only own-source note is a covered name (covered:<ticker>, from lib.js coveredTicker on the name
//     and its aliases), which makes a new row known as the live pass does; any other name is pending (the
//     recommender resolves names in the registry).
//
// Imports ./lib.js, ./rec-meta.js, ./excerpt.js, ./registry.js and ./covered.json only (never
// sec-parties.js, expansion.js, ingest.js, tuning.js, budget.js, delivery.js or discord.js).
import COVERED from "./covered.json";
import { json, nowIso, audit, universeOf, candidateName, dedupeKey, isHttpUrl, coveredTicker } from "./lib.js";
import { getMeta, setMeta } from "./rec-meta.js";
import { fetchPage, secUserAgent, takeSecLease, releaseSecLease, secLeaseUntil } from "./excerpt.js";
import { loadRegistry } from "./registry.js";

// Copies of sec-parties.js's meta keys (test/rec-sec-seed.test.js checks they are equal).
export const SEC_PAUSE_META = "sec_parties_pause_until";
export const SEC_SEED_META = "sec_parties_seed";
// The recommender's own keys.
export const REC_SEED_META = "rec_sec_seed";
export const REC_SEED_TRIES_META = "rec_sec_seed_tries";
export const REC_RENAMES_META = "rec_seed_renames";
export const REC_FILER_META = "rec_filer_names";
export const REC_TOUCHED_META = "rec_touched_at";
export const SEED_QUEUE_MAX = 600;      // accessions held in rec_sec_seed
export const RENAMES_MAX = 200;
export const SEED_CIKS_MAX = 60;        // submissions files read by one run
export const SEED_DAYS_DEFAULT = 365;
export const EVIDENCE_MAX = 5;          // expansion.js's EVIDENCE_MAX
const DAY = 86_400_000;
const PARTY_ITEMS = ["1.01", "2.01"];
const EIGHT_K = new Set(["8-K", "8-K/A"]);
const ANNUAL = new Set(["10-K", "10-K/A"]);
const ACC_RE = /^\d{18}$/;

const parse = (text, fallback) => { try { const v = JSON.parse(text); return v ?? fallback; } catch { return fallback; } };
const clip = (v, n) => (v == null ? null : String(v).replace(/\s+/g, " ").trim().slice(0, n) || null);
export const undash = (acc) => String(acc ?? "").replace(/-/g, "");
export const cik10 = (cik) => String(Number(cik)).padStart(10, "0");

// The filer-name comparison form: a trailing EDGAR state tag (" /DE/") stripped, upper case, runs of
// punctuation and space made one space. Legal suffixes are kept.
export function squashFiler(name) {
  const m = /^(.*?)\s*\/[A-Z]{2,3}\/?$/.exec(String(name ?? "").trim());
  return (m ? m[1] : String(name ?? "")).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// The SEC sources of a catalog (sec-parties.js's rule): unusual, and edgar_<letters or digits>
// (a private copy's keys hold the company's CIK).
export const secSourcesOf = (covered = COVERED) => Object.entries(covered?.sources || {})
  .filter(([k]) => k === "unusual" || /^edgar_[a-z0-9]+$/.test(k)).map(([k, t]) => [k, t]).sort(([a], [b]) => (a < b ? -1 : 1));

// --- Covered CIKs ----------------------------------------------------------------------------------------
// A copy of recall-standing.js coveredCiks (test/rec-sec-seed.test.js checks they agree): each covered
// edgar_ source's most common CIK among its newest RECALL_CIK_ROWS stored URLs, a tie going to the newest
// row's; a CIK two sources share keeps the first key's ticker.
export const RECALL_CIK_ROWS = 40;
const KEYS_CHUNK = 90;
const marks = (n) => Array.from({ length: n }, (_, k) => `?${k + 1}`).join(", ");
const CIKS_SQL = (n) => `SELECT source_key, url, rn FROM (SELECT source_key, url, ROW_NUMBER() OVER (PARTITION BY source_key ORDER BY id DESC) AS rn
  FROM items WHERE source_key IN (${marks(n)})) WHERE rn <= ${RECALL_CIK_ROWS} ORDER BY source_key, rn`;
export function cikOf(url) {
  const m = /\/Archives\/edgar\/data\/(\d{1,10})\//.exec(String(url ?? ""));
  return m ? Number(m[1]) : null;
}
export const edgarKeys = (covered = COVERED) => Object.keys(covered?.sources || {}).filter((k) => k.startsWith("edgar_")).sort();
export async function coveredCiks(db, covered = COVERED) {
  const keys = edgarKeys(covered);
  const rows = [];
  for (let i = 0; i < keys.length; i += KEYS_CHUNK) {
    const part = keys.slice(i, i + KEYS_CHUNK);
    rows.push(...((await db.prepare(CIKS_SQL(part.length)).bind(...part).all())?.results || []));
  }
  const byKey = new Map();
  for (const r of rows) {
    const cik = cikOf(r.url);
    if (cik == null || cik < 1) continue;
    if (!byKey.has(r.source_key)) byKey.set(r.source_key, new Map());
    const m = byKey.get(r.source_key);
    const e = m.get(cik) ?? { n: 0, first: Number(r.rn) };
    e.n += 1;
    m.set(cik, e);
  }
  const ciks = new Map();
  const noCik = [];
  for (const key of keys) {
    const m = byKey.get(key);
    if (!m?.size) { noCik.push(key); continue; }
    const [cik] = [...m.entries()].sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first)[0];
    if (!ciks.has(cik)) ciks.set(cik, String(covered.sources[key]).slice(0, 10));
  }
  return { keys, ciks, noCik };
}

// The covered CIKs: the registry's cik ids of the universe's covered members when a registry is loaded
// and has any, else the copy above. -> Map(cik number -> ticker)
export async function seedCiks(env, { covered = COVERED, reg } = {}) {
  if (reg) {
    const covKeys = new Set(reg.members("covered").map((m) => m.entity_key));
    const out = new Map();
    for (const r of reg.ids) {
      if (r.kind !== "cik" || !covKeys.has(r.entity_key)) continue;
      const n = Number(String(r.value).replace(/\D/g, ""));
      if (n > 0 && !out.has(n)) out.set(n, String(reg.entity(r.entity_key)?.ticker || r.entity_key).slice(0, 10));
    }
    if (out.size) return out;
  }
  return (await coveredCiks(env.DB, covered)).ciks;
}

// --- Submissions ---------------------------------------------------------------------------------------
// The submissions JSON -> { name, formers: [{ name, from, to }], filings: [{ accession, form, filed, items, primary }] }.
export function submissionsOf(data) {
  const r = data?.filings?.recent || {};
  const n = Array.isArray(r.accessionNumber) ? r.accessionNumber.length : 0;
  const filings = [];
  for (let k = 0; k < n; k++) {
    const accession = undash(r.accessionNumber[k]);
    if (!ACC_RE.test(accession)) continue;
    const items = String(r.items?.[k] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    filings.push({ accession, form: String(r.form?.[k] ?? "").toUpperCase(), filed: String(r.filingDate?.[k] ?? "").slice(0, 10),
      items, primary: typeof r.primaryDocument?.[k] === "string" && /^[\w.-]{1,120}$/.test(r.primaryDocument[k]) ? r.primaryDocument[k] : null });
  }
  const formers = (Array.isArray(data?.formerNames) ? data.formerNames : [])
    .filter((f) => f && typeof f.name === "string").map((f) => ({ name: f.name, from: String(f.from ?? "").slice(0, 10), to: String(f.to ?? "").slice(0, 10) }));
  return { name: typeof data?.name === "string" ? data.name : null, formers, filings };
}

// The filings a seed run queues from one CIK's submissions: 8-K/8-K/A with Item 1.01 or 2.01 filed on
// or after since, and the newest 10-K/10-K/A filed on or after since.
export function pickFilings(sub, since) {
  const out = [];
  let tenk = null;
  for (const f of sub.filings) {
    if (!f.filed || f.filed < since) continue;
    if (EIGHT_K.has(f.form) && f.items.some((c) => PARTY_ITEMS.includes(c))) out.push(f);
    else if (ANNUAL.has(f.form) && (!tenk || f.filed > tenk.filed)) tenk = f;
  }
  return { eightK: out, tenk };
}

// Renames within days: a former name whose to-date is on or after since, whose squashed form differs
// from the current name's and whose dedupe key differs. Older names are not used.
export function pickRenames(sub, since) {
  if (!sub.name) return [];
  const cur = squashFiler(sub.name);
  const out = [];
  for (const f of sub.formers) {
    if (!f.to || f.to < since) continue;
    if (squashFiler(f.name) === cur) continue;
    if (dedupeKey(f.name) === dedupeKey(sub.name)) continue;
    out.push({ old: f.name, new: sub.name, to: f.to });
  }
  return out;
}

// The item zenith holds for each accession of a covered SEC source (N8), or null: one statement for a
// chunk of accessions, ?1 = [{ keys, lo, hi }] (the source keys and the filing folder's URL range).
const ITEM_CHUNK = 50;
const ITEMS_OF_SQL = `SELECT f.key AS k, (SELECT i.id FROM items i WHERE i.source_key IN (SELECT value FROM json_each(json_extract(f.value, '$.keys')))
  AND i.url >= json_extract(f.value, '$.lo') AND i.url < json_extract(f.value, '$.hi') LIMIT 1) AS id FROM json_each(?1) f`;

// --- The route ---------------------------------------------------------------------------------------
const bad = (error) => json({ error }, 400);
export async function recSecSeedRoute(env, body, who, { now = Date.now(), covered = COVERED, maxCiks = SEED_CIKS_MAX } = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (b.dry_run !== undefined && typeof b.dry_run !== "boolean") return bad("dry_run must be true or false");
  const dry = b.dry_run !== false;
  const days = b.days === undefined ? SEED_DAYS_DEFAULT : Number(b.days);
  if (!Number.isInteger(days) || days < 1 || days > 400) return bad("days must be a whole number 1-400");
  if (!env.CONTACT_EMAIL) return json({ error: "CONTACT_EMAIL is not set: no SEC request" }, 409);
  const db = env.DB;
  const at = nowIso(now);
  const pause = await getMeta(db, SEC_PAUSE_META);
  if (pause && pause > at) return json({ error: "SEC paused", until: pause }, 409);
  const until = secLeaseUntil(at);
  if (!await takeSecLease(db, at)) return json({ error: "SEC lease held: retry" }, 409);
  try {
    const u = universeOf(who);
    const reg = await loadRegistry(env, { universe: u });
    const ciks = [...(await seedCiks(env, { covered, reg })).entries()].sort((a, b) => a[0] - b[0]).slice(0, maxCiks);
    const since = nowIso(Date.parse(at) - days * DAY).slice(0, 10);
    const ua = secUserAgent(env);
    const sources = secSourcesOf(covered);
    const out = { ok: true, dry_run: dry, days, ciks: ciks.length, requests: 0, filings_8k: 0, tenk: 0, in_zenith: 0, done_before: 0, queued: 0,
      renames: [], stopped: null };
    const picked = [];
    const names = new Map(); // cik -> squashed current name
    const renames = [];
    for (const [cik, ticker] of ciks) {
      out.requests++;
      const page = await fetchPage(`https://data.sec.gov/submissions/CIK${cik10(cik)}.json`, ua, { accept: "application/json" });
      if (page.status !== "ok") {
        if (page.status === "http_403" || page.status === "http_429" || page.status === "blocked" || /^http_5\d\d$/.test(page.status) || page.status.startsWith("error")) {
          out.stopped = page.status;
          break;
        }
        continue;
      }
      const sub = submissionsOf(parse(page.html, null));
      if (sub.name) names.set(String(cik), squashFiler(sub.name));
      const { eightK, tenk } = pickFilings(sub, since);
      out.filings_8k += eightK.length;
      if (tenk) out.tenk++;
      for (const f of [...eightK, ...(tenk ? [tenk] : [])]) picked.push({ cik: String(cik), ticker, ...f });
      for (const r of pickRenames(sub, since)) renames.push({ cik: String(cik), ticker, ...r });
    }
    // Done before (sec_seed_done) and already queued accessions are skipped.
    const doneRows = picked.length
      ? (await db.prepare("SELECT accession FROM sec_seed_done WHERE accession IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(picked.map((p) => p.accession))).all())?.results || []
      : [];
    const doneSet = new Set(doneRows.map((r) => r.accession));
    const stored = parse(await getMeta(db, REC_SEED_META), []);
    const current = Array.isArray(stored) ? stored.filter((e) => e && ACC_RE.test(String(e.accession))) : [];
    const queued = new Set(current.map((e) => e.accession));
    // The queue holds SEED_QUEUE_MAX: what does not fit is counted in more (a later run picks it up).
    const room = Math.max(0, SEED_QUEUE_MAX - current.length);
    const add = [];
    out.more = 0;
    for (const p of picked) {
      if (doneSet.has(p.accession)) { out.done_before++; continue; }
      if (queued.has(p.accession)) continue;
      queued.add(p.accession);
      if (add.length >= room) { out.more++; continue; }
      add.push({ cik: p.cik, ticker: p.ticker, accession: p.accession, form: p.form, items: p.items.length ? p.items : null, filed: p.filed,
        primary: p.primary, from: "seed" });
    }
    for (let i = 0; i < add.length; i += ITEM_CHUNK) {
      const chunk = add.slice(i, i + ITEM_CHUNK);
      const ask = chunk.map((a) => {
        const folder = `https://www.sec.gov/Archives/edgar/data/${Number(a.cik)}/${a.accession}/`;
        return { keys: sources.filter(([, t]) => t === a.ticker).map(([k]) => k), lo: folder, hi: `${folder.slice(0, -1)}0` };
      });
      if (!ask.some((x) => x.keys.length)) continue;
      for (const r of (await db.prepare(ITEMS_OF_SQL).bind(JSON.stringify(ask)).all())?.results || []) {
        if (r.id == null) continue;
        chunk[Number(r.k)].item_id = r.id;
        out.in_zenith++;
      }
    }
    out.queued = add.length;
    out.renames = renames.map((r) => ({ ticker: r.ticker, old: r.old, new: r.new, to: r.to }));
    if (dry) {
      out.accessions = add.map((a) => ({ ticker: a.ticker, accession: a.accession, form: a.form, filed: a.filed, in_zenith: a.item_id != null }));
      return json(out);
    }
    const writes = [];
    const next = [...current, ...add];
    if (add.length) writes.push(setMeta(db, REC_SEED_META, JSON.stringify(next)));
    if (renames.length) {
      const prev = parse(await getMeta(db, REC_RENAMES_META), []);
      const list = Array.isArray(prev) ? prev : [];
      const have = new Set(list.map((r) => `${r.cik}|${r.old}`));
      for (const r of renames) if (!have.has(`${r.cik}|${r.old}`)) list.push(r);
      writes.push(setMeta(db, REC_RENAMES_META, JSON.stringify(list.slice(-RENAMES_MAX))));
    }
    if (names.size) {
      const prev = parse(await getMeta(db, REC_FILER_META), {});
      const map = prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {};
      let changed = false;
      for (const [cik, n] of names) if (!map[cik]) { map[cik] = n; changed = true; }
      if (changed) writes.push(setMeta(db, REC_FILER_META, JSON.stringify(map)));
    }
    if (writes.length) {
      writes.push(setMeta(db, REC_TOUCHED_META, at));
      await db.batch(writes);
    }
    await audit(env.DB, who, { action: "rec_seed", target_kind: "sec_seed", target_id: null,
      before: null, after: { days, ciks: out.ciks, filings_8k: out.filings_8k, tenk: out.tenk, queued: out.queued, more: out.more, renames: renames.length, stopped: out.stopped } });
    return json(out);
  } finally {
    await releaseSecLease(db, until);
  }
}

// --- The drain's candidate upsert -------------------------------------------------------------------------
// ?1 dedupe key ?2 name ?3 relation ?4 subject ?5 tickers ?6 seen key ?7 evidence entry ?8 now ?9 accession
// ?10 item id (or null) ?11 known notes (JSON, or null)
const SEC_UPSERT_SQL = `INSERT INTO expansion_candidates (dedupe_key, name, origins, relation, subject, tickers, seen, evidence, known, status, created_at, last_seen_at)
  VALUES (?1, ?2, json_array('sec_filing'), ?3, ?4, json(?5), json_array(?6), json_array(json(?7)), ?11, CASE WHEN ?11 IS NULL THEN 'pending' ELSE 'known' END, ?8, ?8)
  ON CONFLICT(dedupe_key) DO UPDATE SET
    known = CASE WHEN ?11 IS NULL THEN expansion_candidates.known
                 WHEN expansion_candidates.known IS NULL THEN ?11
                 ELSE (SELECT json_group_array(value) FROM (SELECT value FROM json_each(expansion_candidates.known) UNION SELECT value FROM json_each(?11) ORDER BY 1)) END,
    origins = CASE WHEN EXISTS (SELECT 1 FROM json_each(expansion_candidates.origins) WHERE value = 'sec_filing') THEN expansion_candidates.origins
                   ELSE json_insert(expansion_candidates.origins, '$[#]', 'sec_filing') END,
    relation = COALESCE(expansion_candidates.relation, ?3),
    subject = COALESCE(expansion_candidates.subject, ?4),
    tickers = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(expansion_candidates.tickers) UNION SELECT value FROM json_each(?5) ORDER BY 1)),
    seen = CASE WHEN EXISTS (SELECT 1 FROM json_each(expansion_candidates.seen) WHERE value = ?6) THEN expansion_candidates.seen
                ELSE json_insert(expansion_candidates.seen, '$[#]', ?6) END,
    evidence = (SELECT json_group_array(json(v)) FROM (
                 SELECT v FROM (SELECT ?7 AS v, -1 AS k
                                UNION ALL
                                SELECT value AS v, key AS k FROM json_each(expansion_candidates.evidence)
                                 WHERE NOT (json_extract(value, '$.origin') IS 'sec_filing'
                                            AND ((json_extract(value, '$.kind') IS 'sec' AND json_extract(value, '$.accession') IS ?9)
                                                 OR (json_extract(value, '$.kind') IS 'coverage' AND json_extract(value, '$.item_id') IS ?10))))
                  ORDER BY k LIMIT ${EVIDENCE_MAX})),
    last_seen_at = ?8`;
const RELATIONS = ["acquired", "acquirer", "customer", "partner", "supplier", "subsidiary", "award"];
const SRCS = ["item_201", "item_101", "ex2_1", "ex10", "ex21"];
const coveredTickers = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === "string").map((x) => x.trim().toUpperCase())
  .filter((x) => COVERED.tickers.includes(x)))].sort();

// s: { name, party?, relation, subject, tickers, accession, item_id?, url, title, at, src, form, items, seed?, site? }
export async function upsertSecSighting(db, s, { now = nowIso() } = {}) {
  const name = candidateName(s?.name);
  if (!name) return { ok: false, upserted: 0, warning: "not a candidate name" };
  const key = dedupeKey(name);
  if (!key) return { ok: false, upserted: 0, warning: "empty dedupe key" };
  const accession = String(s.accession ?? "");
  if (!ACC_RE.test(accession)) return { ok: false, upserted: 0, warning: "accession must be 18 digits" };
  const itemId = Number.isInteger(s.item_id) && s.item_id > 0 ? s.item_id : null;
  const relation = RELATIONS.includes(s.relation) ? s.relation : null;
  const evidence = { kind: itemId ? "coverage" : "sec", ...(itemId ? { item_id: itemId } : {}), accession,
    url: isHttpUrl(s.url) ? String(s.url).slice(0, 500) : null, title: clip(s.title, 300), at: clip(s.at, 40), origin: "sec_filing" };
  const party = clip(s.party, 120);
  if (party) evidence.party = party;
  if (relation) evidence.relation = relation;
  if (SRCS.includes(s.src)) evidence.src = s.src;
  if (s.form) evidence.form = clip(s.form, 12);
  if (Array.isArray(s.items)) evidence.items = s.items.filter((x) => typeof x === "string").slice(0, 12);
  if (s.seed) evidence.seed = true;
  if (typeof s.site === "string" && /^https:\/\/[a-z0-9.-]+\/?$/.test(s.site)) evidence.site = s.site;
  const seenKey = itemId ? `coverage:${itemId}` : `sec:${accession}`;
  const own = [...new Set([name, ...(Array.isArray(s.aliases) ? s.aliases : []).map(candidateName).filter(Boolean)]
    .map((n) => coveredTicker(n)).filter(Boolean).map((t) => `covered:${t}`))].sort();
  await db.prepare(SEC_UPSERT_SQL).bind(key, name, relation, clip(s.subject, 80), JSON.stringify(coveredTickers(s.tickers)), seenKey,
    JSON.stringify(evidence), now, accession, itemId, own.length ? JSON.stringify(own) : null).run();
  return { ok: true, upserted: 1 };
}
