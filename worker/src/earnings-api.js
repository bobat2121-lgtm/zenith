// Earnings summaries: the routine's API and the read route (switch EARNINGS).
//   POST /v1/earnings/claim   (earnings, admin)  {} | { event_id } | { event_id, stage }: the due stage of one event (or,
//        with no event_id, the oldest due event released in the last 14 days whose due stage has a backstop try left,
//        BACKSTOP_TRIES in 24 hours) with its texts, under a 30-minute lease. The only route that ever returns a text body.
//        A private copy's claim may add three things, never the main Zenith's: with EARNINGS_CARD=seven_four `card` and the
//        limits that go with it, and for an auxiliary company `focus` (earnings-focus.js).
//   POST /v1/earnings/summary (earnings, admin)  { claim_id, summary }: re-verified here (earnings-verify.js, the very
//        module the routine's CLI runs); blocking failures answer 422 and store nothing; otherwise one append-only
//        version is stored (figure and quote failures withheld from the card, never blocking).
//   GET  /v1/earnings         (app, admin)  view=list|event: events and their latest card; text metadata only.
//        view=tile: the earnings tile, computed on read (open events, lags, missing transcripts, withheld figures,
//        fire outcomes, host pauses (the transcript desk's too), due events the backstop has given up on for now);
//        it flags and never blocks anything.
// EARNINGS off: every route answers 409 before any statement. detect: claim and summary answer 409 (no summaries are
// written); the read route works. Earnings code writes only earnings_* tables.
import { json } from "./lib.js";
import { frontMatter } from "./calendar.js";
import { copyId } from "./copy-guard.js";
import { focusOf } from "./earnings-focus.js";
import { earningsMode } from "./earnings-mode.js";
import { earningsCard } from "./earnings-settings.js";
import { FULL_SOURCE_SQL, sha256Hex } from "./earnings-store.js";
import { verifySummary, VERIFIER_VERSION } from "./earnings-verify.js";
import { limitsFor, cardMarkdown } from "./earnings-format.js";

export const LEASE_MS = 30 * 60_000;
export const LEASE_GRACE_MS = 10 * 60_000;      // a summary is still taken this long after its lease ends
export const BACKSTOP_DAYS = 14;
export const BACKSTOP_SCAN = 50;
export const CLAIM_TEXTS_MAX = 20;
export const CLAIM_BODY_MAX = 4096;
export const SUMMARY_BODY_MAX = 256 * 1024;
export const LIST_MAX = 200;
export const DAYS_DEFAULT = 14;
export const DAYS_MAX = 90;
// Sheet sections a coverage claim carries (context only, never evidence), plus any section whose heading names a Driver.
export const SHEET_SECTIONS = Object.freeze(["What the stock trades on", "Catalyst calendar"]);

const DAY = 86_400_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
const STAGES = ["first_take", "full"];
const iso = (ms) => new Date(ms).toISOString();
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const parse = (s, dflt) => { try { const v = JSON.parse(s); return v ?? dflt; } catch { return dflt; } };

// --- Switch ---------------------------------------------------------------------------------------
function summariesOff(env) {
  const m = earningsMode(env);
  if (m === "off") return json({ error: "earnings is off" }, 409);
  if (m === "detect") return json({ error: "earnings summaries are off" }, 409);
  return null;
}

// --- Bodies ---------------------------------------------------------------------------------------
// The body as text, refused past max bytes: by its declared length before reading, else while streaming.
// -> { text } | { tooLarge: true } | { error: true }
export async function readCapped(request, max) {
  const declared = request.headers.get("content-length");
  if (declared != null && /^\d+$/.test(declared.trim()) && Number(declared) > max) return { tooLarge: true };
  if (!request.body) return { text: "" };
  const reader = request.body.getReader();
  const chunks = [];
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) {
        try { await reader.cancel(); } catch { /* ignore */ }
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { error: true };
  }
  const buf = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.byteLength; }
  return { text: new TextDecoder().decode(buf) };
}

export async function bodyOf(request, max, { emptyOk = false } = {}) {
  const raw = await readCapped(request, max);
  if (raw.tooLarge) return { res: json({ error: `body over ${Math.round(max / 1024)} KB` }, 413) };
  if (raw.error) return { res: json({ error: "body could not be read" }, 400) };
  if (!raw.text.trim()) return emptyOk ? { body: {} } : { res: json({ error: "body must be a JSON object" }, 400) };
  let body;
  try { body = JSON.parse(raw.text); } catch { return { res: json({ error: "body must be a JSON object" }, 400) }; }
  if (!isObj(body)) return { res: json({ error: "body must be a JSON object" }, 400) };
  return { body };
}

// --- Due stage ------------------------------------------------------------------------------------
// One row per event with what decides its due stage (full-source text: fullSourceText / FULL_SOURCE_SQL, shared with
// the fire due rule) and each stage's live lease (a claim whose lease runs and that no summary used).
// The backstop keeps only due events (DUE_SQL, the SQL form of dueStage) whose due stage still has a try left
// (BACKSTOP_TRIES_SQL) before its scan limit, oldest release first, so events already summarized, or given up by the
// backstop, never crowd a due one out of the scan.
// ?1 now ?2 the event id, or the backstop's release cutoff ?3 (backstop only) the start of the tries window
const REGEN_SQL = "(z.regen_at IS NOT NULL AND (z.last_summary_at IS NULL OR z.regen_at > z.last_summary_at))";
const FULL_DUE_SQL = `(z.full_text_id IS NOT NULL AND (z.full_covered = 0 OR ${REGEN_SQL}))`;
const FIRST_TAKE_DUE_SQL = `(z.has_release = 1 AND (z.last_summary_at IS NULL OR ${REGEN_SQL}))`;
export const DUE_SQL = `(${FULL_DUE_SQL}
    OR ${FIRST_TAKE_DUE_SQL})`;
// The texts a claim serves: a transcript or an owner-pasted text that failed the entity check never is (and is never
// stored); release and EDGAR remarks texts always are.
export const SERVED_SQL = "NOT (t.entity_ok = 0 AND (t.kind = 'transcript' OR t.source = 'owner_url'))";

// The backstop's bound. A run takes one claim through its own two fix rounds and then submits (submit --final), so a
// claim whose lease ended with no summary is a whole run that stopped without posting: nothing it could post (no text
// that names the company), blocking failures it could not fix, or a run that broke off. The backstop gives the due stage
// BACKSTOP_TRIES such runs in BACKSTOP_TRIES_MS (24 hours), the first try and two more as a summary gets its first check
// and two fix rounds (two more also ride out a crash or an outage that spans the next hourly run); then it stops handing
// the event out until its oldest spent claim is a day old, instead of re-claiming it every lease for 14 days and spending
// one of each run's 3 events on it. So a stage that never posts costs at most 3 runs a day, and one given up during an
// outage is tried again within a day; the tile lists the due events given up for now (GIVEN_UP_SQL). The count also
// starts again when the event gets a text the spent claims did not see, or an owner regenerate newer than them. An
// explicit claim ({ event_id }: a fire, an owner action) is never bounded.
export const BACKSTOP_TRIES = 3;
export const BACKSTOP_TRIES_MS = DAY;
// Spent claims of a stage: made in the tries window, lease ended, no summary, made after the newest regenerate, and
// served every text the event now serves (texts are append-only, so a claim that saw fewer, below the CLAIM_TEXTS_MAX
// cap, came before a new one).
export const spentSql = (stage) => `(SELECT COUNT(*) FROM earnings_claims c WHERE c.event_id = y.id AND c.stage = '${stage}' AND c.at > ?3 AND c.lease_until <= ?1
        AND NOT EXISTS (SELECT 1 FROM earnings_summaries s WHERE s.claim_id = c.claim_id)
        AND (y.regen_at IS NULL OR c.at > y.regen_at) AND json_array_length(c.text_ids_json) >= y.served_n)`;
export const BACKSTOP_TRIES_SQL = `(CASE WHEN ${FULL_DUE_SQL} THEN z.fu_spent < ${BACKSTOP_TRIES}
    WHEN ${FIRST_TAKE_DUE_SQL} THEN z.ft_spent < ${BACKSTOP_TRIES} ELSE 0 END)`;

// spent: the backstop's columns (served_n, ft_spent, fu_spent); the explicit claim's statement leaves them out.
const claimEventSql = (where, { tail = "", spent = false } = {}) => `SELECT z.*,
  (SELECT MAX(c.lease_until) FROM earnings_claims c WHERE c.event_id = z.id AND c.stage = 'first_take' AND c.lease_until > ?1
    AND NOT EXISTS (SELECT 1 FROM earnings_summaries s WHERE s.claim_id = c.claim_id)) AS ft_lease,
  (SELECT MAX(c.lease_until) FROM earnings_claims c WHERE c.event_id = z.id AND c.stage = 'full' AND c.lease_until > ?1
    AND NOT EXISTS (SELECT 1 FROM earnings_summaries s WHERE s.claim_id = c.claim_id)) AS fu_lease
  FROM (
    SELECT y.*,
      EXISTS (SELECT 1 FROM earnings_summaries s, json_each(s.text_ids_json) j WHERE s.event_id = y.id AND s.stage = 'full'
        AND j.value = y.full_text_id) AS full_covered${spent ? `,
      ${spentSql("first_take")} AS ft_spent,
      ${spentSql("full")} AS fu_spent` : ""}
    FROM (
      SELECT e.id, e.universe_id, e.pipeline, e.subject, e.period_key, e.period_label, e.state, e.release_at, e.call_at, e.call_at_source,
        w.display_name, w.ticker,
        EXISTS (SELECT 1 FROM earnings_texts r WHERE r.event_id = e.id AND r.kind = 'release') AS has_release,
        (SELECT MAX(t.id) FROM earnings_texts t WHERE t.event_id = e.id AND ${FULL_SOURCE_SQL}) AS full_text_id,
        (SELECT MAX(s.submitted_at) FROM earnings_summaries s WHERE s.event_id = e.id) AS last_summary_at,
        (SELECT MAX(a.at) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'regenerate') AS regen_at${spent ? `,
        MIN(${CLAIM_TEXTS_MAX}, (SELECT COUNT(*) FROM earnings_texts t WHERE t.event_id = e.id AND ${SERVED_SQL})) AS served_n` : ""}
      FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id
      WHERE ${where}
    ) y
  ) z${tail}`;
export const CLAIM_EVENT_SQL = claimEventSql("e.id = ?2");
const BACKSTOP_WHERE = "e.release_at IS NOT NULL AND e.release_at >= ?2 AND w.enabled = 1";
export const BACKSTOP_EVENTS_SQL = claimEventSql(BACKSTOP_WHERE,
  { spent: true, tail: `\n  WHERE ${DUE_SQL}\n    AND ${BACKSTOP_TRIES_SQL}\n  ORDER BY z.release_at, z.id LIMIT ${BACKSTOP_SCAN}` });
// The due events the backstop has given up on for now (no try left), for the tile; the same binds.
export const GIVEN_UP_SQL = claimEventSql(BACKSTOP_WHERE,
  { spent: true, tail: `\n  WHERE ${DUE_SQL}\n    AND NOT ${BACKSTOP_TRIES_SQL}\n  ORDER BY z.release_at, z.id LIMIT ${BACKSTOP_SCAN}` });
// The binds of BACKSTOP_EVENTS_SQL and GIVEN_UP_SQL at a time (ms).
const backstopBinds = (now) => [iso(now), iso(now - BACKSTOP_DAYS * DAY), iso(now - BACKSTOP_TRIES_MS)];

// The stage a claim gives (pure; DUE_SQL is its SQL form): full when a full-source text is not yet covered by a full
// summary (or an owner regenerate is newer than the newest summary); else first_take when a release text exists and no
// summary does (or the same regenerate); else null.
export function dueStage(row) {
  if (!row) return null;
  const regen = row.regen_at != null && (row.last_summary_at == null || String(row.regen_at) > String(row.last_summary_at));
  if (row.full_text_id != null && (!Number(row.full_covered) || regen)) return "full";
  if (Number(row.has_release) && (row.last_summary_at == null || regen)) return "first_take";
  return null;
}
const leaseOf = (row, stage) => (stage === "full" ? row.fu_lease : row.ft_lease) ?? null;
// A backstop row's due stage has a try left (pure; BACKSTOP_TRIES_SQL is its SQL form).
export const triesLeft = (row, stage) => Number(stage === "full" ? row?.fu_spent : row?.ft_spent) < BACKSTOP_TRIES;

// The texts of a claim (SERVED_SQL), in trust order (release, remarks, transcript), oldest first within a kind.
const TRUST_ORDER = "CASE t.kind WHEN 'release' THEN 0 WHEN 'remarks' THEN 1 WHEN 'transcript' THEN 2 ELSE 3 END, t.id";
const TEXT_COLS = "t.id AS text_id, t.kind, t.trust, t.source, t.url, t.title, t.fetched_at, t.sha256, t.chars, t.truncated, t.entity_ok, t.body";
export const CLAIM_TEXTS_SQL = `SELECT ${TEXT_COLS} FROM earnings_texts t
  WHERE t.event_id = ?1 AND ${SERVED_SQL}
  ORDER BY ${TRUST_ORDER} LIMIT ${CLAIM_TEXTS_MAX}`;
// The texts a claim served (its text_ids_json), in the same order. ?1 event ?2 text_ids_json
export const SUBMIT_TEXTS_SQL = `SELECT ${TEXT_COLS} FROM earnings_texts t
  WHERE t.event_id = ?1 AND t.id IN (SELECT value FROM json_each(?2)) ORDER BY ${TRUST_ORDER}`;
export const FIRST_TAKE_SQL = `SELECT id AS summary_id, version, card_json FROM earnings_summaries
  WHERE event_id = ?1 AND stage = 'first_take' ORDER BY version DESC LIMIT 1`;
// The lease: inserted only while no live lease of the stage exists (two runs racing get one claim).
// ?1 event ?2 stage ?3 claim_id ?4 actor ?5 now ?6 lease_until ?7 text_ids_json
export const CLAIM_INSERT_SQL = `INSERT INTO earnings_claims (event_id, stage, claim_id, actor, at, lease_until, text_ids_json)
  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT EXISTS (SELECT 1 FROM earnings_claims c WHERE c.event_id = ?1 AND c.stage = ?2
    AND c.lease_until > ?5 AND NOT EXISTS (SELECT 1 FROM earnings_summaries s WHERE s.claim_id = c.claim_id))`;
const LEASE_SQL = `SELECT MAX(c.lease_until) AS lease_until FROM earnings_claims c WHERE c.event_id = ?1 AND c.stage = ?2 AND c.lease_until > ?3
  AND NOT EXISTS (SELECT 1 FROM earnings_summaries s WHERE s.claim_id = c.claim_id)`;

// The event as a claim shows it; the verifier reads id, period_key, period_label and release_at from it (the CLI's check
// gets this same object from claim.json).
export function eventOut(r) {
  return { id: r.id, pipeline: r.pipeline, subject: r.subject, display_name: r.display_name ?? null, ticker: r.ticker ?? null,
    period_key: r.period_key, period_label: r.period_label ?? null, release_at: r.release_at ?? null, call_at: r.call_at ?? null,
    call_at_source: r.call_at_source ?? null, state: r.state };
}
// The fields the verifier reads from a claim text: exactly the ones the claim serves.
export const verifierText = (t) => ({ text_id: t.text_id, kind: t.kind, trust: t.trust, url: t.url, sha256: t.sha256, body: t.body, entity_ok: t.entity_ok });

// A coverage sheet as claim context: its front matter and the listed sections (by "## " heading, outside code fences).
export function sheetOf(md) {
  if (typeof md !== "string" || !md.trim()) return null;
  const sections = {};
  let fence = false, cur = null, buf = [];
  const flush = () => { if (cur !== null && !Object.hasOwn(sections, cur)) sections[cur] = buf.join("\n").trim(); };
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; if (cur !== null) buf.push(line); continue; }
    const m = fence ? null : /^(#{1,2})\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      const h = m[2].trim();
      cur = m[1].length === 2 && (SHEET_SECTIONS.includes(h) || h.includes("Driver")) ? h : null;
      buf = [];
      continue;
    }
    if (cur !== null) buf.push(line);
  }
  flush();
  return { front_matter: frontMatter(md), sections };
}

// --- POST /v1/earnings/claim ----------------------------------------------------------------------
export async function earningsClaim(env, request, { who = null, companies = {} } = {}) {
  const off = summariesOff(env);
  if (off) return off;
  const { body, res } = await bodyOf(request, CLAIM_BODY_MAX, { emptyOk: true });
  if (res) return res;
  const id = body.event_id ?? null;
  const want = body.stage ?? null;
  if (id !== null && !(Number.isSafeInteger(id) && id > 0)) return json({ error: "event_id must be a positive integer" }, 400);
  if (want !== null && !STAGES.includes(want)) return json({ error: "stage must be first_take or full" }, 400);
  if (want !== null && id === null) return json({ error: "stage needs event_id" }, 400);
  const db = env.DB;
  const now = Date.now();
  const at = iso(now);
  let row, stage;
  if (id !== null) {
    row = await db.prepare(CLAIM_EVENT_SQL).bind(at, id).first();
    if (!row) return json({ error: "unknown event" }, 404);
    stage = dueStage(row);
    if (want !== null && want !== stage) return json({ error: "stage not due", due: stage }, 409);
    if (!stage) return json({ nothing_due: true });
    const lease = leaseOf(row, stage);
    if (lease) return json({ error: "claimed", lease_until: lease }, 409);
  } else {
    const rows = (await db.prepare(BACKSTOP_EVENTS_SQL).bind(...backstopBinds(now)).all()).results || [];
    row = rows.find((r) => { const s = dueStage(r); return s && !leaseOf(r, s) && triesLeft(r, s); });
    if (!row) return json({ nothing_due: true });
    stage = dueStage(row);
  }
  const reads = [db.prepare(CLAIM_TEXTS_SQL).bind(row.id)];
  if (stage === "full") reads.push(db.prepare(FIRST_TAKE_SQL).bind(row.id));
  const got = await db.batch(reads);
  const texts = got[0]?.results || [];
  const ft = got[1]?.results?.[0] || null;
  const claimId = crypto.randomUUID();
  const leaseUntil = iso(now + LEASE_MS);
  const actor = who?.actor === "admin" ? "admin" : "earnings";
  const ins = await db.prepare(CLAIM_INSERT_SQL).bind(row.id, stage, claimId, actor, at, leaseUntil, JSON.stringify(texts.map((t) => t.text_id))).run();
  if (Number(ins?.meta?.changes) !== 1) {
    const held = await db.prepare(LEASE_SQL).bind(row.id, stage, at).first();
    return json({ error: "claimed", lease_until: held?.lease_until ?? null }, 409);
  }
  const format = row.pipeline;
  const ticker = row.ticker || row.subject;
  const sheetFor = (t) => (Object.hasOwn(companies || {}, t) ? sheetOf(companies[t]) : null);
  const sheet = format === "coverage" ? sheetFor(ticker) : null;
  const card = earningsCard(env);
  return json({
    claim_id: claimId, lease_until: leaseUntil, stage, format, verifier_version: VERIFIER_VERSION,
    event: eventOut(row),
    texts: texts.map((t) => ({ text_id: t.text_id, kind: t.kind, trust: t.trust, source: t.source, url: t.url, title: t.title ?? null,
      fetched_at: t.fetched_at, sha256: t.sha256, chars: t.chars, truncated: t.truncated, entity_ok: t.entity_ok, body: t.body })),
    first_take: ft ? { summary_id: ft.summary_id, version: ft.version, card: parse(ft.card_json, null) } : null,
    sheet,
    limits: limitsFor(format, card),
    ...(card === "owner" ? {} : { card }),
    ...(copyId(env) && format === "aux" ? { focus: await focusOf(row.subject, row.display_name, (t) => sheetFor(t)?.sections) } : {}),
  });
}

// --- POST /v1/earnings/summary --------------------------------------------------------------------
// The claim, its event, the summary a claim already stored (if any), and whether the event has a full summary (a first
// take is then no longer taken: it would become the latest card over the full one). ?1 claim_id
export const SUBMIT_CLAIM_SQL = `SELECT c.event_id, c.stage, c.claim_id, c.lease_until, c.text_ids_json,
  e.id, e.universe_id, e.pipeline, e.subject, e.period_key, e.period_label, e.state, e.release_at, e.call_at, e.call_at_source,
  w.display_name, w.ticker,
  s.id AS summary_id, s.version, s.stage AS summary_stage, s.summary_sha, s.words, s.figures_total, s.figures_withheld, s.quotes_total,
  s.quotes_withheld, s.withheld_json, s.flags_json, s.card_json,
  EXISTS (SELECT 1 FROM earnings_summaries f WHERE f.event_id = c.event_id AND f.stage = 'full') AS full_exists
  FROM earnings_claims c JOIN earnings_events e ON e.id = c.event_id JOIN earnings_watch w ON w.id = e.watch_id
  LEFT JOIN earnings_summaries s ON s.claim_id = c.claim_id
  WHERE c.claim_id = ?1`;
// One append-only version: the next number of the event. ?1 universe ?2 event ?3 stage ?4 format ?5 claim_id ?6 submitted_at
// ?7 verifier_version ?8 summary_sha ?9 card ?10 facts ?11 verdicts ?12 withheld ?13 detail ?14 flags ?15 links ?16 text_ids
// ?17 submitted ?18 words ?19 figures_total ?20 figures_withheld ?21 quotes_total ?22 quotes_withheld
export const SUMMARY_INSERT_SQL = `INSERT INTO earnings_summaries (universe_id, event_id, version, stage, format, claim_id, submitted_at, verifier_version,
  summary_sha, card_json, facts_json, verdicts_json, withheld_json, detail_json, flags_json, links_json, text_ids_json, submitted_json, words,
  figures_total, figures_withheld, quotes_total, quotes_withheld)
  SELECT ?1, ?2, COALESCE(MAX(version), 0) + 1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22
  FROM earnings_summaries WHERE event_id = ?2`;
// ?1 event ?2 stage ?3 now
export const EVENT_DONE_SQL = `UPDATE earnings_events SET first_take_at = CASE WHEN ?2 = 'first_take' THEN COALESCE(first_take_at, ?3) ELSE first_take_at END,
  full_at = CASE WHEN ?2 = 'full' THEN COALESCE(full_at, ?3) ELSE full_at END, updated_at = ?3 WHERE id = ?1`;
export const SUMMARY_BY_CLAIM_SQL = `SELECT id AS summary_id, version, stage AS summary_stage, summary_sha, words, figures_total, figures_withheld, quotes_total,
  quotes_withheld, withheld_json, flags_json, card_json FROM earnings_summaries WHERE claim_id = ?1`;

// Column bounds of earnings_summaries (CHECKs in migration 0046): a value past one refuses the summary (422) rather than
// failing the insert.
const BOUNDS = Object.freeze({ card: 20_000, facts: 100_000, verdicts: 100_000, withheld: 20_000, detail: 20_000, links: 4_500, submitted: 200_000 });
const FLAGS_MAX = 4_000;

function storedOut(s, extra = {}) {
  return { summary_id: s.summary_id, version: s.version, stage: s.summary_stage, words: s.words, figures_total: s.figures_total,
    figures_withheld: s.figures_withheld, quotes_total: s.quotes_total, quotes_withheld: s.quotes_withheld,
    withheld: parse(s.withheld_json, []), warnings: parse(s.flags_json, []), alert: parse(s.card_json, {})?.alert ?? null, ...extra };
}

// Warnings as stored: in full when they fit flags_json, else their class and bullet, else the classes alone.
function flagsJson(warnings) {
  for (const v of [warnings, warnings.map((w) => ({ class: w.class, bullet: w.bullet ?? null })), [...new Set(warnings.map((w) => w.class))]]) {
    const s = JSON.stringify(v);
    if (s.length <= FLAGS_MAX) return s;
  }
  return "[]";
}

export async function earningsSummary(env, request) {
  const off = summariesOff(env);
  if (off) return off;
  const { body, res } = await bodyOf(request, SUMMARY_BODY_MAX);
  if (res) return res;
  const claimId = body.claim_id;
  const summary = body.summary;
  if (typeof claimId !== "string" || !UUID_RE.test(claimId)) return json({ error: "claim_id must be the claim's id" }, 400);
  if (!isObj(summary)) return json({ error: "summary must be a JSON object" }, 400);
  const db = env.DB;
  const now = Date.now();
  const c = await db.prepare(SUBMIT_CLAIM_SQL).bind(claimId).first();
  if (!c || summary.event_id !== c.event_id || summary.stage !== c.stage) return json({ error: "unknown claim" }, 409);
  const submitted = JSON.stringify(summary);
  const sha = await sha256Hex(submitted);
  if (c.summary_id != null) return c.summary_sha === sha ? json(storedOut(c, { duplicate: true })) : json({ error: "claim already used" }, 409);
  if (!(now <= Date.parse(c.lease_until) + LEASE_GRACE_MS)) return json({ error: "lease expired" }, 409);
  if (c.stage === "first_take" && Number(c.full_exists)) return json({ error: "stage not due" }, 409);
  const texts = (await db.prepare(SUBMIT_TEXTS_SQL).bind(c.event_id, c.text_ids_json).all()).results || [];
  const format = c.pipeline;
  const r = verifySummary(summary, { event: eventOut(c), stage: c.stage, format, texts: texts.map(verifierText), card: earningsCard(env) });
  if (!r.ok) return json({ error: "blocking", failures: r.blocking }, 422);

  const facts = summary.bullets.flatMap((b) => (isObj(b) && Array.isArray(b.facts) ? b.facts.filter(isObj).map((f) => ({ bullet: b.n, ...f })) : []));
  const detail = Array.isArray(summary.detail) ? summary.detail.filter((d) => typeof d === "string") : [];
  const cols = {
    card: JSON.stringify(r.card), facts: JSON.stringify(facts), verdicts: JSON.stringify(r.verdicts), withheld: JSON.stringify(r.withheld),
    detail: JSON.stringify(detail), links: JSON.stringify(r.card?.links ?? {}), submitted,
  };
  const over = Object.entries(BOUNDS).filter(([k, max]) => cols[k].length > max);
  if (over.length) {
    return json({ error: "blocking", failures: over.map(([k, max]) => ({ class: "shape", bullet: null, reason: `${k} over ${max} characters as stored`, snippet: "" })) }, 422);
  }
  const at = iso(now);
  const k = r.counts;
  const stmts = [
    db.prepare(SUMMARY_INSERT_SQL).bind(c.universe_id, c.event_id, c.stage, format, claimId, at, VERIFIER_VERSION, sha, cols.card, cols.facts,
      cols.verdicts, cols.withheld, cols.detail, flagsJson(r.warnings), cols.links, c.text_ids_json, cols.submitted, k.words, k.figures_total,
      k.figures_withheld, k.quotes_total, k.quotes_withheld),
    db.prepare(EVENT_DONE_SQL).bind(c.event_id, c.stage, at),
    db.prepare(SUMMARY_BY_CLAIM_SQL).bind(claimId),
  ];
  let out;
  for (let attempt = 0; ; attempt++) {
    try { out = await db.batch(stmts); break; } catch (e) {
      // A concurrent submit of the same claim stored first: answer as a resubmission. A version taken by another
      // claim of the event: retry once.
      const again = await db.prepare(SUMMARY_BY_CLAIM_SQL).bind(claimId).first();
      if (again) return again.summary_sha === sha ? json(storedOut(again, { duplicate: true })) : json({ error: "claim already used" }, 409);
      if (attempt >= 1 || !/UNIQUE/i.test(String(e?.message || ""))) throw e;
    }
  }
  const s = out[2]?.results?.[0];
  return json({ summary_id: s?.summary_id ?? null, version: s?.version ?? null, stage: c.stage, words: k.words, figures_total: k.figures_total,
    figures_withheld: k.figures_withheld, quotes_total: k.quotes_total, quotes_withheld: k.quotes_withheld, withheld: r.withheld,
    warnings: r.warnings, alert: r.card?.alert ?? null });
}

// --- GET /v1/earnings -----------------------------------------------------------------------------
// Events with their newest full-source text (url and source only) and their latest summary. Never a text body.
const eventsSql = (where, tail) => `SELECT e.id AS event_id, e.pipeline, e.subject, w.display_name, w.ticker, e.period_key, e.period_label, e.state,
  e.release_at, e.ingested_at, e.call_at, e.call_at_source, e.first_take_at, e.full_at, e.transcript_seen_at,
  e.expected_date, e.expected_time, e.notice_item_id, e.release_item_id,
  tx.url AS tr_url, tx.source AS tr_source,
  s.id AS summary_id, s.version, s.stage, s.card_json, s.submitted_at,
  EXISTS (SELECT 1 FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'mark_wrong' AND a.summary_id = s.id) AS marked_wrong
  FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id
  LEFT JOIN earnings_texts tx ON tx.id = (SELECT MAX(t.id) FROM earnings_texts t WHERE t.event_id = e.id AND ${FULL_SOURCE_SQL})
  LEFT JOIN earnings_summaries s ON s.id = (SELECT s2.id FROM earnings_summaries s2 WHERE s2.event_id = e.id ORDER BY s2.version DESC LIMIT 1)
  WHERE e.close_reason IS NOT 'taken_back' AND ${where} ${tail}`; // taken_back: made from a misfiled item (scripts/copy/take-back.mjs)
// ?1 released since ?2 pipeline or NULL ?3 ticker or NULL
export const LIST_SQL = eventsSql("e.release_at >= ?1 AND (?2 IS NULL OR e.pipeline = ?2) AND (?3 IS NULL OR w.ticker = ?3 OR e.subject = ?3)",
  `ORDER BY e.release_at DESC, e.id DESC LIMIT ${LIST_MAX}`);
export const EVENT_SQL = eventsSql("e.id = ?1", "");
const VERSIONS_SQL = `SELECT s.id AS summary_id, s.version, s.stage, s.submitted_at, s.words, s.figures_total, s.figures_withheld, s.quotes_total,
  s.quotes_withheld, s.flags_json, s.withheld_json,
  EXISTS (SELECT 1 FROM earnings_actions a WHERE a.event_id = s.event_id AND a.action = 'mark_wrong' AND a.summary_id = s.id) AS marked_wrong
  FROM earnings_summaries s WHERE s.event_id = ?1 ORDER BY s.version`;
const LATEST_DETAIL_SQL = "SELECT verdicts_json, detail_json FROM earnings_summaries WHERE event_id = ?1 ORDER BY version DESC LIMIT 1";
const TEXTS_META_SQL = `SELECT id AS text_id, kind, trust, source, url, title, fetched_at, sha256, full_chars, chars, bytes, truncated, entity_ok
  FROM earnings_texts WHERE event_id = ?1 ORDER BY id`;
const FIRES_SQL = "SELECT stage, gen, attempt, reason, at, outcome, http_status FROM earnings_fires WHERE event_id = ?1 ORDER BY id";
const ACTIONS_SQL = "SELECT id AS action_id, summary_id, ref_id, action, actor, via, at, url, kind, value, note FROM earnings_actions WHERE event_id = ?1 ORDER BY id";

function listOut(r) {
  const card = r.summary_id != null ? parse(r.card_json, null) : null;
  return {
    event_id: r.event_id, pipeline: r.pipeline, subject: r.subject, display_name: r.display_name ?? null, ticker: r.ticker ?? null,
    period_label: r.period_label ?? null, state: r.state, release_at: r.release_at ?? null, call_at: r.call_at ?? null,
    first_take_at: r.first_take_at ?? null, full_at: r.full_at ?? null,
    transcript: r.tr_url != null ? { seen_at: r.transcript_seen_at ?? null, url: r.tr_url, source: r.tr_source } : null,
    latest: r.summary_id != null ? { summary_id: r.summary_id, version: r.version, stage: r.stage, card, submitted_at: r.submitted_at,
      marked_wrong: Boolean(Number(r.marked_wrong)), markdown: card ? cardMarkdown(card, { transcriptState: r.state }) : null } : null,
    // The notice's date and time words (an expected event's day on the portal list).
    expected_date: r.expected_date ?? null, expected_time: r.expected_time ?? null,
  };
}

const intParam = (v, lo, hi) => (v !== null && /^\d{1,9}$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : null);

// --- The tile (view=tile) -------------------------------------------------------------------------
// Lags in whole minutes over events released in the last TILE_DAYS days, p50 and p90 by nearest rank:
// release -> first take, call -> full summary, call -> transcript first seen. open_events: events still waiting on
// something automatic (expected, released). given_up_events: due events the claim backstop has given up on for now
// (GIVEN_UP_SQL: BACKSTOP_TRIES runs ended with no summary in 24 h), oldest release first, so a first take or a full
// summary that is not coming shows here (an owner regenerate fires it again on the next tick). warn: an auth fire or a
// fire that could not be sent (no_secret, bad_url) in the last 24 h, a paused host, a missing transcript (30 days), a
// withheld figure (7 days) or a given-up event.
export const TILE_DAYS = 30;
export const TILE_WITHHELD_DAYS = 7;
export const TILE_FIRE_OUTCOMES = Object.freeze(["sent", "error", "auth", "rate_limited", "no_secret", "bad_url"]);
const TILE_EVENTS_MAX = 5000;
const TILE_EVENTS_SQL = `SELECT state, release_at, call_at, first_take_at, full_at, transcript_seen_at FROM earnings_events
  WHERE release_at >= ?1 ORDER BY release_at, id LIMIT ${TILE_EVENTS_MAX}`;
const TILE_OPEN_SQL = "SELECT COUNT(*) AS n FROM earnings_events WHERE state IN ('expected','released')";
const TILE_WITHHELD_SQL = "SELECT COALESCE(SUM(figures_withheld), 0) AS n FROM earnings_summaries WHERE submitted_at >= ?1";
const TILE_FIRES_SQL = "SELECT outcome, COUNT(*) AS n FROM earnings_fires WHERE at >= ?1 GROUP BY outcome";
// The transcript desk's own pause as the reader last heard it (earnings_state "desk"): it holds this Zenith's reading too, and
// earnings_hosts has only this Zenith's own pause.
const TILE_DESK_SQL = "SELECT value FROM earnings_state WHERE key = 'desk'";
const TILE_HOSTS_SQL = "SELECT host, paused_until, pause_reason, terms_changed_at FROM earnings_hosts ORDER BY host LIMIT 50";

// The p-th percentile of values by nearest rank (the smallest value with at least p% of values at or below it); null when empty.
export function nearestRank(values, p) {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length, Math.max(1, Math.ceil((p * s.length) / 100))) - 1];
}
const lagOf = (rows, from, to) => rows.map((r) => {
  const a = Date.parse(r[from] ?? ""), b = Date.parse(r[to] ?? "");
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 60_000) : NaN;
}).filter((v) => Number.isFinite(v));
const lagStats = (vals) => ({ p50: nearestRank(vals, 50), p90: nearestRank(vals, 90), n: vals.length });

// -> the tile object (pure over the rows the tile reads).
export function tileOf({ mode, now, events = [], open = 0, withheld = 0, fires = [], hosts = [], givenUp = [], desk = null }) {
  const at = new Date(now).toISOString();
  const f = Object.fromEntries(TILE_FIRE_OUTCOMES.map((o) => [o, 0]));
  for (const r of fires) if (Object.hasOwn(f, r.outcome)) f[r.outcome] = Number(r.n) || 0;
  const hostRows = hosts.map((h) => {
    const paused = Boolean(h.paused_until && String(h.paused_until) > at);
    return { host: h.host, paused, reason: paused ? h.pause_reason ?? null : null, terms_changed_at: h.terms_changed_at ?? null };
  });
  const held = isObj(desk) && isObj(desk.desk) ? desk.desk : null;
  if (held?.until && String(held.until) > at) hostRows.push({ host: "analysts' reader", paused: true, reason: held.reason ?? null, terms_changed_at: null });
  const missing = events.filter((e) => e.state === "transcript_missing").length;
  const given = givenUp.map((r) => ({ event_id: r.id, subject: r.subject, period_label: r.period_label ?? null, stage: dueStage(r) }));
  const warn = f.auth > 0 || f.no_secret > 0 || f.bad_url > 0 || hostRows.some((h) => h.paused) || missing > 0 || Number(withheld) > 0
    || given.length > 0;
  return {
    status: warn ? "warn" : "ok", mode, open_events: Number(open) || 0,
    release_to_first_take_min: lagStats(lagOf(events, "release_at", "first_take_at")),
    call_to_full_min: lagStats(lagOf(events, "call_at", "full_at")),
    call_to_transcript_min: lagStats(lagOf(events, "call_at", "transcript_seen_at")),
    transcript_missing_30d: missing, withheld_figures_7d: Number(withheld) || 0, fires_24h: f, hosts: hostRows, given_up_events: given,
  };
}

export async function earningsTile(env, mode, now = Date.now()) {
  const db = env.DB;
  const [events, open, withheld, fires, hosts, givenUp, desk] = await db.batch([
    db.prepare(TILE_EVENTS_SQL).bind(iso(now - TILE_DAYS * DAY)),
    db.prepare(TILE_OPEN_SQL),
    db.prepare(TILE_WITHHELD_SQL).bind(iso(now - TILE_WITHHELD_DAYS * DAY)),
    db.prepare(TILE_FIRES_SQL).bind(iso(now - DAY)),
    db.prepare(TILE_HOSTS_SQL),
    db.prepare(GIVEN_UP_SQL).bind(...backstopBinds(now)),
    db.prepare(TILE_DESK_SQL),
  ]);
  return json(tileOf({ mode, now, events: events?.results || [], open: open?.results?.[0]?.n, withheld: withheld?.results?.[0]?.n,
    fires: fires?.results || [], hosts: hosts?.results || [], givenUp: givenUp?.results || [],
    desk: parse(desk?.results?.[0]?.value ?? null, null) }));
}

export async function earningsRoute(env, url) {
  const mode = earningsMode(env);
  if (mode === "off") return json({ error: "earnings is off" }, 409);
  const q = url.searchParams;
  const view = q.get("view") ?? "list";
  if (view !== "list" && view !== "event" && view !== "tile") return json({ error: "view must be list, event or tile" }, 400);
  const days = q.has("days") ? intParam(q.get("days"), 1, DAYS_MAX) : DAYS_DEFAULT;
  if (days === null) return json({ error: `days must be 1-${DAYS_MAX}` }, 400);
  const pipeline = q.get("pipeline");
  if (pipeline !== null && pipeline !== "coverage" && pipeline !== "aux") return json({ error: "pipeline must be coverage or aux" }, 400);
  const ticker = q.get("ticker");
  if (ticker !== null && !TICKER_RE.test(ticker)) return json({ error: "ticker is not a ticker" }, 400);
  const e = q.has("e") ? intParam(q.get("e"), 1, 999_999_999) : null;
  if (q.has("e") && e === null) return json({ error: "e must be an event id" }, 400);
  const db = env.DB;
  if (view === "tile") return earningsTile(env, mode);
  if (view === "list") {
    const rows = (await db.prepare(LIST_SQL).bind(iso(Date.now() - days * DAY), pipeline, ticker).all()).results || [];
    return json({ mode, events: rows.map(listOut) });
  }
  if (e === null) return json({ error: "view=event needs e" }, 400);
  const [ev, versions, latest, texts, fires, actions] = await db.batch([EVENT_SQL, VERSIONS_SQL, LATEST_DETAIL_SQL, TEXTS_META_SQL, FIRES_SQL, ACTIONS_SQL]
    .map((sql) => db.prepare(sql).bind(e)));
  const row = ev?.results?.[0];
  if (!row) return json({ error: "unknown event" }, 404);
  const textRows = texts?.results || [];
  const byId = new Map(textRows.map((t) => [t.text_id, t]));
  const last = latest?.results?.[0] || null;
  const facts = (last ? parse(last.verdicts_json, []) : []).filter(isObj).map((v) => {
    const t = v.text_id != null ? byId.get(v.text_id) : null;
    const f = { bullet: v.bullet ?? null, id: v.id ?? null, kind: v.kind ?? null, item: v.item ?? null };
    if (Array.isArray(v.figures) && v.figures.length) f.figure_text = v.figures.join(", ");
    return { ...f, quote: v.quote ?? null, src: v.src ?? null, verdict: v.verdict ?? null, accepted: Boolean(v.accepted),
      per_transcript: Boolean(v.per_transcript), text_url: t?.url ?? null, fetched_at: t?.fetched_at ?? null };
  });
  return json({
    mode, ...listOut(row),
    // The event's notice and release items (zenith item ids; the portal's event page links them).
    notice_item_id: row.notice_item_id ?? null, release_item_id: row.release_item_id ?? null,
    versions: (versions?.results || []).map((s) => ({ summary_id: s.summary_id, version: s.version, stage: s.stage, submitted_at: s.submitted_at,
      words: s.words, counts: { figures_total: s.figures_total, figures_withheld: s.figures_withheld, quotes_total: s.quotes_total,
        quotes_withheld: s.quotes_withheld }, flags: parse(s.flags_json, []), withheld: parse(s.withheld_json, []), marked_wrong: Boolean(Number(s.marked_wrong)) })),
    facts,
    detail: last ? parse(last.detail_json, []) : [],
    texts: textRows,
    fires: fires?.results || [],
    actions: actions?.results || [],
    timing: { release_at: row.release_at ?? null, ingested_at: row.ingested_at ?? null, first_take_at: row.first_take_at ?? null, call_at: row.call_at ?? null,
      transcript_seen_at: row.transcript_seen_at ?? null, full_at: row.full_at ?? null },
  });
}
