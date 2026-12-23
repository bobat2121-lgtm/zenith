// Grade ledger (migration 0030): fail-open records of what each grader claim served, what each
// grade submission stored or was refused, and what each grader read route returned.
//   claim  : one claim_inputs row per served item (the item exactly as served; its excerpt and
//            autonomy lines stored once each in ledger_texts by SHA-256), and the run's counters
//   submit : one grade_stamps row per stored grade (the stamp it was claimed under, the server's own
//            rubric version, the headline it wrote, the newest grader-token reads of the run),
//            a superseded event when an own-ticker grade replaced an older one, one
//            grade_submissions row per refused grade or request, and the run's counters
//   read   : one grader_reads row per recent / labels / rubric call (a hash, a size, the row ids)
//   rules  : the text behind each rubric version, per scope, once per universe and version
// The route table (index.js) hands each hook the handler's own result. Every database write runs
// after the response, inside ctx.waitUntil, under a timer, and every hook catches its own errors:
// nothing here can fail, delay or change a claim, a grade or a byte the grader receives. A request
// with no ctx records nothing. Kill switches (Worker secrets): LEDGER_RECORD=off records nothing;
// LEDGER_READS=off keeps claims and submits but not the read log.
// Writes are inserts into the ledger tables and the run_facts counters only.
// FULL_WHY (view-switches.js, on unless "off"): the submit recording's last step keeps the grader's whole why of each
// coverage grade whose stored why holds only its first 400 characters, in grade_full_whys (insert-only).
import { nowIso, chunk, parseItemRef } from "./lib.js";
import { RUBRIC_VERSION, CORE, COMPANIES, PEERS, MATCH, AUX_RUBRIC_VERSION, AUX_RUBRIC } from "./rubric.generated.js";
import { fullWhyOn } from "./view-switches.js"; // FULL_WHY

// The 10 seal triggers of 0030, the 12 evidence triggers of the later evidence seal, the 9 tables of 0030.
export const SEAL_TRIGGERS = [
  "grades_no_update", "grades_no_delete", "aux_grades_no_update", "aux_grades_no_delete", "feedback_no_update", "feedback_no_delete",
  "aux_feedback_no_update", "aux_feedback_no_delete", "items_no_delete", "aux_items_no_delete",
];
export const EVIDENCE_SEAL_TRIGGERS = [
  "ledger_texts_no_update", "ledger_texts_no_delete", "claim_inputs_no_update", "claim_inputs_no_delete",
  "grade_stamps_no_update", "grade_stamps_no_delete", "grade_events_no_update", "grade_events_no_delete",
  "grade_submissions_no_update", "grade_submissions_no_delete", "grader_reads_no_update", "grader_reads_no_delete",
];
export const LEDGER_TABLES = ["ledger_texts", "rule_manifests", "claim_inputs", "grade_stamps", "grade_events", "grade_submissions",
  "run_facts", "grader_reads", "ledger_checks"];

const LEDGER_TIMEOUT_MS = 15_000;
const CHUNK = 40; // statements per batch call
const LONG_FIELDS = ["excerpt", "autonomy_lines"]; // the only keys ever moved out of a stamp's meta_json
const RAW_MAX = 8_000;
const ERROR_MAX = 500;
const QUERY_MAX = 300;
const IDS_MAX = 200;
const READ_WINDOW_MS = 2 * 3_600_000; // a run with no claim on record looks back this far for its reads

// --- Switches and universe --------------------------------------------------------------------
const isOff = (v) => String(v).trim().toLowerCase() === "off";
export function ledgerOn(env) { return !isOff(env?.LEDGER_RECORD); }
export function ledgerReadsOn(env) { return ledgerOn(env) && !isOff(env?.LEDGER_READS); }

// The caller's universe. One analyst today; never read from a body or a query.
const UNIVERSE_RE = /^u[0-9]{1,6}$/;
export function universeFor(who) { // eslint-disable-line no-unused-vars
  const u = "u1";
  if (!UNIVERSE_RE.test(u)) throw new Error("ledger: bad universe");
  return u;
}

// --- The fail-open frame ----------------------------------------------------------------------
const warned = new Set();
function warnOnce(stage, e) {
  try {
    if (warned.has(stage)) return;
    warned.add(stage);
    console.warn(`ledger: ${stage} unavailable`, String(e?.message ?? e).slice(0, 200));
  } catch { /* never throws */ }
}
const canDefer = (ctx) => Boolean(ctx) && typeof ctx.waitUntil === "function";

// Runs fn after the response. Returns true when it was scheduled.
function defer(env, ctx, stage, fn) {
  try {
    if (!ledgerOn(env) || !canDefer(ctx)) return false;
    ctx.waitUntil((async () => {
      let timer;
      try { await Promise.race([fn(), new Promise((ok) => { timer = setTimeout(ok, LEDGER_TIMEOUT_MS); })]); }
      catch (e) { warnOnce(stage, e); }
      finally { clearTimeout(timer); }
    })());
    return true;
  } catch (e) { warnOnce(stage, e); return false; }
}

// Chunks of at most CHUNK statements, each its own batch call: one failed chunk does not stop the next.
async function runChunks(db, stmts, stage) {
  for (const part of chunk(stmts, CHUNK)) {
    try { await db.batch(part); } catch (e) { warnOnce(stage, e); }
  }
}
// One statement as its own batch call (a D1 batch is one transaction).
async function runAlone(db, stmt, stage) {
  try { await db.batch([stmt]); } catch (e) { warnOnce(stage, e); }
}

// --- Pure helpers -----------------------------------------------------------------------------
export async function sha256Hex(text) { // a text, or bytes
  const buf = await crypto.subtle.digest("SHA-256", text instanceof Uint8Array ? text : new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const clipOrNull = (v, n) => { const s = v == null ? "" : String(v).slice(0, n); return s || null; };
const actorOf = (who) => (typeof who?.actor === "string" && who.actor ? who.actor.slice(0, 40) : "unknown");
const stampVia = (who) => (who?.actor === "admin" ? "admin" : "grader");
const safeId = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
const auxId = (v) => (typeof v === "number" ? safeId(v) : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? safeId(Number(v)) : null);
const itemIdOf = (pipeline, v) => (pipeline === "aux" ? auxId(v) : safeId(parseItemRef(v)?.id ?? NaN));
const refText = (v) => (v == null ? null : (typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 80));
// The run id and claim id exactly as each handler derives them (index.js submitGrades, auxiliary.js submitAuxGrades).
const runIdOf = (pipeline, body) => (pipeline === "aux"
  ? String(body?.run_id || "").trim().slice(0, 80) || null
  : String(body?.run_id || "").slice(0, 80) || null);
const claimIdOf = (body) => (body?.claim_id ? String(body.claim_id) : null);
const serverVersionOf = (pipeline) => (pipeline === "aux" ? AUX_RUBRIC_VERSION || null : RUBRIC_VERSION || null);

// A served item: its exact bytes and hash, and meta_json with each long text replaced by {"$text": sha}.
// Only LONG_FIELDS are moved, each when it is a non-empty string; title and every other key stay inline.
export async function stampItem(item, payload = JSON.stringify(item)) {
  const meta = Object.create(null);
  const texts = [];
  let textSha = null, textChars = 0;
  for (const [k, v] of Object.entries(item)) {
    if (LONG_FIELDS.includes(k) && typeof v === "string" && v !== "") {
      const s = await sha256Hex(v);
      meta[k] = { $text: s };
      if (!texts.some((t) => t.sha === s)) texts.push({ sha: s, body: v });
      if (k === "excerpt") { textSha = s; textChars = v.length; }
    } else {
      meta[k] = v;
    }
  }
  return { payload, payload_sha: await sha256Hex(payload), payload_chars: payload.length, meta_json: JSON.stringify(meta), texts,
    text_sha: textSha, text_chars: textChars };
}

// The served item JSON again, exactly. textBySha: a Map or an object of sha -> text.
export function rebuildPayload(metaJson, textBySha) {
  const get = (s) => (textBySha instanceof Map ? textBySha.get(s) : textBySha?.[s]);
  const item = JSON.parse(metaJson);
  for (const k of LONG_FIELDS) {
    if (!Object.hasOwn(item, k)) continue;
    const v = item[k];
    if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v.$text === "string") {
      const body = get(v.$text);
      if (typeof body !== "string") throw new Error(`ledger: no text for ${v.$text.slice(0, 12)}`);
      item[k] = body;
    }
  }
  return JSON.stringify(item);
}

// Pairs each entry of one outcome list of a submit response (rejected[], or results[]) with the raw grade
// object it came from. Both handlers walk body.grades in order and put each raw grade in exactly one list
// (rejected, already or results), so each list keeps the file's order. The k-th entry of an item_id
// (strictly equal, both raw?.item_id ?? null) is the k-th raw grade of that item_id when every raw grade
// of that item_id is in this list. When they are split across lists (one item_id sent twice, one stored
// and one refused) the response cannot say which went where: the entry gets no raw, never a guess.
// { entry, raw, index }; raw null and index null when none.
export function matchRejected(grades, rejected) {
  const list = Array.isArray(grades) ? grades : [];
  const entries = Array.isArray(rejected) ? rejected : [];
  const idOf = (x) => x?.item_id ?? null;
  return entries.map((entry, n) => {
    const want = idOf(entry);
    const raws = [];
    list.forEach((raw, i) => { if (idOf(raw) === want) raws.push(i); });
    if (raws.length !== entries.filter((e) => idOf(e) === want).length) return { entry, raw: null, index: null };
    const index = raws[entries.slice(0, n).filter((e) => idOf(e) === want).length];
    return { entry, raw: list[index], index };
  });
}

// --- Rubric texts -----------------------------------------------------------------------------
// SHA-256 and length of each scope of the bundled rubric, once per isolate: core, sheet:<T>, peers,
// match under RUBRIC_VERSION; aux under AUX_RUBRIC_VERSION. Each hash is over the exact string served.
let manifestMemo = null;
export function ruleManifest() {
  if (!manifestMemo) {
    manifestMemo = (async () => {
      const scope = async (name, body) => ({ scope: name, sha: await sha256Hex(body), chars: body.length, body });
      const cov = [];
      if (typeof CORE === "string" && CORE) cov.push(await scope("core", CORE));
      for (const t of Object.keys(COMPANIES || {}).sort()) {
        if (typeof COMPANIES[t] === "string" && COMPANIES[t]) cov.push(await scope(`sheet:${t}`, COMPANIES[t]));
      }
      if (typeof PEERS === "string" && PEERS) cov.push(await scope("peers", PEERS));
      if (MATCH != null) cov.push(await scope("match", JSON.stringify(MATCH)));
      const aux = [];
      if (typeof AUX_RUBRIC === "string" && AUX_RUBRIC) aux.push(await scope("aux", AUX_RUBRIC));
      return { coverage: { version: RUBRIC_VERSION || "", scopes: cov }, aux: { version: AUX_RUBRIC_VERSION || "", scopes: aux } };
    })().catch((e) => { manifestMemo = null; throw e; });
  }
  return manifestMemo;
}

const S1_MANIFEST_COUNT = "SELECT COUNT(*) AS n FROM rule_manifests WHERE universe_id = ?1 AND version = ?2";
const S_RULE_TEXT = "INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?1, 'rule', ?2, ?3, ?4) ON CONFLICT (sha) DO NOTHING";
const S_MANIFEST = "INSERT INTO rule_manifests (universe_id, version, scope, sha, chars, first_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO NOTHING";

// Registers the rubric texts of this bundle for one universe. Memoised per isolate (and database),
// universe and version; a half-finished registration leaves the count short and is retried.
const manifestDone = new WeakMap();
export async function ensureManifest(env, universe = universeFor()) {
  const db = env.DB;
  const m = await ruleManifest();
  let done = manifestDone.get(db);
  if (!done) { done = new Set(); manifestDone.set(db, done); }
  const at = nowIso();
  for (const part of [m.coverage, m.aux]) {
    if (!part.version || !part.scopes.length) continue;
    const key = `${universe}|${part.version}`;
    if (done.has(key)) continue;
    const have = await db.prepare(S1_MANIFEST_COUNT).bind(universe, part.version).first();
    if (Number(have?.n) >= part.scopes.length) { done.add(key); continue; }
    const known = new Set();
    for (const c of chunk([...new Set(part.scopes.map((s) => s.sha))], 90)) {
      const rows = (await db.prepare(`SELECT sha FROM ledger_texts WHERE sha IN (${c.map(() => "?").join(", ")})`).bind(...c).all()).results || [];
      for (const r of rows) known.add(r.sha);
    }
    const missing = part.scopes.filter((s, i) => !known.has(s.sha) && part.scopes.findIndex((x) => x.sha === s.sha) === i);
    for (const c of chunk(missing, 4)) await db.batch(c.map((s) => db.prepare(S_RULE_TEXT).bind(s.sha, s.chars, s.body, at)));
    for (const c of chunk(part.scopes, CHUNK)) {
      await db.batch(c.map((s) => db.prepare(S_MANIFEST).bind(universe, part.version, s.scope, s.sha, s.chars, at)));
    }
    done.add(key);
  }
}
async function manifestLast(env, universe) {
  try { await ensureManifest(env, universe); } catch (e) { warnOnce("manifest", e); }
}

// --- SQL --------------------------------------------------------------------------------------
// S2 text (once per distinct text; the unique sha makes a repeat a no-op)
const S2_TEXT = "INSERT INTO ledger_texts (sha, kind, chars, body, first_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (sha) DO NOTHING";

// S3 claim stamp. ?1 item id, ?2 subject, ?3 claim id, ?4 run id, ?5 at, ?6 payload sha, ?7 payload chars, ?8 meta_json,
// ?9 text sha, ?10 text chars, ?11 excerpt status, ?12 server version, ?13 caller universe
const S3_STAMP = {
  coverage: `INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, subject, claim_id, run_id, at, payload_sha, payload_chars,
  meta_json, text_sha, text_chars, excerpt_status, text_cap, server_version)
VALUES (COALESCE((SELECT universe_id FROM items WHERE id = ?1), ?13), 'coverage', 'claim', 'served', ?1, ?2, ?3, ?4, ?5, ?6, ?7,
  ?8, ?9, ?10, ?11, (SELECT excerpt_cap FROM items WHERE id = ?1), ?12)
ON CONFLICT DO NOTHING`,
  aux: `INSERT INTO claim_inputs (universe_id, pipeline, kind, tier, item_id, subject, claim_id, run_id, at, payload_sha, payload_chars,
  meta_json, text_sha, text_chars, excerpt_status, text_cap, server_version)
VALUES (COALESCE((SELECT universe_id FROM aux_items WHERE id = ?1), ?13), 'aux', 'claim', 'served', ?1, ?2, ?3, ?4, ?5, ?6, ?7,
  ?8, ?9, ?10, ?11, NULL, ?12)
ON CONFLICT DO NOTHING`,
};

// S4 run facts at claim. ?1 universe, ?2 run id, ?3 pipeline, ?4 at, ?5 empty, ?6 items, ?7 trimmed, ?8 chars_items,
// ?9 chars_text, ?10 model, ?11 asserted version, ?12 server version
const S4_CLAIM = `INSERT INTO run_facts (universe_id, run_id, pipeline, first_at, last_at, claims, empty_claims, items, trimmed, chars_items, chars_text,
  model, asserted_version, server_version)
VALUES (?1, ?2, ?3, ?4, ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
ON CONFLICT (universe_id, run_id, pipeline) DO UPDATE SET last_at = excluded.last_at, claims = claims + 1,
  empty_claims = empty_claims + excluded.empty_claims, items = items + excluded.items, trimmed = trimmed + excluded.trimmed,
  chars_items = chars_items + excluded.chars_items, chars_text = chars_text + excluded.chars_text,
  model = COALESCE(excluded.model, model), asserted_version = COALESCE(excluded.asserted_version, asserted_version),
  server_version = excluded.server_version`;

// S4 run facts at submit. ?1 universe, ?2 run id, ?3 pipeline, ?4 at, ?5 accepted, ?6 rejected, ?7 already, ?8 model,
// ?9 asserted version, ?10 server version
const S4_SUBMIT = `INSERT INTO run_facts (universe_id, run_id, pipeline, first_at, last_at, submits, accepted, rejected, already,
  model, asserted_version, server_version)
VALUES (?1, ?2, ?3, ?4, ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT (universe_id, run_id, pipeline) DO UPDATE SET last_at = excluded.last_at, submits = submits + 1,
  accepted = accepted + excluded.accepted, rejected = rejected + excluded.rejected, already = already + excluded.already,
  model = COALESCE(excluded.model, model), asserted_version = COALESCE(excluded.asserted_version, asserted_version),
  server_version = excluded.server_version`;

// S5 grade stamp, coverage.
// ?1 item id, ?2 ticker, ?3 run id, ?4 via, ?5 claim id, ?6 asserted version, ?7 server version, ?8 version_match,
// ?9 raw_chars, ?10 raw_why_chars, ?11 now, ?12 now minus 2 hours, ?13 caller universe
const S5_COVERAGE = `WITH g AS (SELECT * FROM grades WHERE id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2 AND run_id IS ?3)),
     t AS (SELECT (SELECT id FROM claim_inputs WHERE pipeline = 'coverage' AND kind = 'claim' AND claim_id = ?5 AND item_id = ?1) AS by_claim,
                  (SELECT MAX(id) FROM claim_inputs WHERE pipeline = 'coverage' AND kind = 'claim' AND item_id = ?1 AND run_id = ?3) AS by_run,
                  COALESCE((SELECT first_at FROM run_facts WHERE universe_id = ?13 AND run_id = ?3 AND pipeline = 'coverage'), ?12) AS since)
INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, claim_id, asserted_version,
  server_version, version_match, model, headline, headline_tag, recent_read_id, labels_read_id, raw_chars, raw_why_chars, at)
SELECT 'coverage', g.id, g.universe_id, g.item_id, g.ticker, COALESCE(t.by_claim, t.by_run),
       CASE WHEN t.by_claim IS NOT NULL THEN 'claim' WHEN t.by_run IS NOT NULL THEN 'run' ELSE 'none' END,
       ?4, g.run_id, ?5, ?6, ?7, ?8, g.model,
       (SELECT CASE WHEN i.headline_at = g.graded_at THEN i.headline END FROM items i WHERE i.id = g.item_id),
       (SELECT CASE WHEN i.headline_at = g.graded_at THEN i.headline_tag END FROM items i WHERE i.id = g.item_id),
       (SELECT MAX(r.id) FROM grader_reads r WHERE r.route = 'recent' AND r.key = g.ticker AND r.at >= t.since AND r.at <= ?11 AND r.via = 'grader'),
       (SELECT MAX(r.id) FROM grader_reads r WHERE r.route = 'labels' AND r.key = '' AND r.at >= t.since AND r.at <= ?11 AND r.via = 'grader'),
       ?9, ?10, ?11
  FROM g, t WHERE true
ON CONFLICT (pipeline, grade_id) DO NOTHING`;

// S5 aux. ?1 item id, ?2 run id, ?3 via, ?4 claim id, ?5 asserted version, ?6 server version, ?7 version_match,
// ?8 raw_chars, ?9 raw_why_chars, ?10 now, ?11 now minus 2 hours, ?12 caller universe
const S5_AUX = `WITH g AS (SELECT * FROM aux_grades WHERE item_id = ?1 AND run_id = ?2),
     t AS (SELECT (SELECT id FROM claim_inputs WHERE pipeline = 'aux' AND kind = 'claim' AND claim_id = ?4 AND item_id = ?1) AS by_claim,
                  (SELECT MAX(id) FROM claim_inputs WHERE pipeline = 'aux' AND kind = 'claim' AND item_id = ?1 AND run_id = ?2) AS by_run,
                  COALESCE((SELECT first_at FROM run_facts WHERE universe_id = ?12 AND run_id = ?2 AND pipeline = 'aux'), ?11) AS since)
INSERT INTO grade_stamps (pipeline, grade_id, universe_id, item_id, ticker, input_id, tie, via, run_id, claim_id, asserted_version,
  server_version, version_match, model, headline, headline_tag, recent_read_id, labels_read_id, raw_chars, raw_why_chars, at)
SELECT 'aux', g.id, g.universe_id, g.item_id, NULL, COALESCE(t.by_claim, t.by_run),
       CASE WHEN t.by_claim IS NOT NULL THEN 'claim' WHEN t.by_run IS NOT NULL THEN 'run' ELSE 'none' END,
       ?3, g.run_id, ?4, ?5, ?6, ?7, g.model,
       (SELECT CASE WHEN i.headline_at = g.graded_at THEN i.headline END FROM aux_items i WHERE i.id = g.item_id),
       (SELECT CASE WHEN i.headline_at = g.graded_at THEN i.headline_tag END FROM aux_items i WHERE i.id = g.item_id),
       (SELECT MAX(r.id) FROM grader_reads r INDEXED BY grader_reads_at WHERE r.at >= t.since AND r.at <= ?10 AND r.route = 'aux_recent' AND r.via = 'grader'),
       (SELECT MAX(r.id) FROM grader_reads r INDEXED BY grader_reads_at WHERE r.at >= t.since AND r.at <= ?10 AND r.route = 'aux_labels' AND r.via = 'grader'),
       ?8, ?9, ?10
  FROM g, t WHERE true
ON CONFLICT (pipeline, grade_id) DO NOTHING`;

// S6 superseded event, coverage (?4 = 'submit', ?5 = now). Own ticker only: the join to items keeps a
// cross-ticker grade out, so the event is exactly the pointer move.
const S6_COVERAGE = `INSERT INTO grade_events (universe_id, pipeline, kind, item_id, ticker, grade_id, by_grade_id, run_id, source, at)
SELECT n.universe_id, 'coverage', 'superseded', n.item_id, n.ticker, p.id, n.id, n.run_id, ?4, ?5
  FROM grades n JOIN items i ON i.id = n.item_id AND i.ticker = n.ticker
  JOIN grades p ON p.id = (SELECT MAX(x.id) FROM grades x WHERE x.item_id = n.item_id AND x.ticker = n.ticker AND x.id < n.id)
 WHERE n.id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2 AND run_id IS ?3)
ON CONFLICT DO NOTHING`;

// S6 aux twin (?3 = 'submit', ?4 = now)
const S6_AUX = `INSERT INTO grade_events (universe_id, pipeline, kind, item_id, ticker, grade_id, by_grade_id, run_id, source, at)
SELECT n.universe_id, 'aux', 'superseded', n.item_id, NULL, p.id, n.id, n.run_id, ?3, ?4
  FROM aux_grades n JOIN aux_grades p ON p.id = (SELECT MAX(x.id) FROM aux_grades x WHERE x.item_id = n.item_id AND x.id < n.id)
 WHERE n.item_id = ?1 AND n.run_id = ?2
ON CONFLICT DO NOTHING`;

// S7 journal: a refused grade (rejected), a refused request (request_rejected) or a store that threw (exception).
const S7_JOURNAL = `INSERT INTO grade_submissions (universe_id, pipeline, at, outcome, via, run_id, claim_id, item_ref, item_id, error, raw_json, raw_chars,
  raw_sha, asserted_version, model)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`;

// S9 read log
const S9_READ = `INSERT INTO grader_reads (universe_id, at, route, key, via, status, query, body_sha, chars, n_rows, ids_json)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`;

// Exported for the plan and statement tests.
export const LEDGER_SQL = { S1_MANIFEST_COUNT, S_RULE_TEXT, S_MANIFEST, S2_TEXT, S3_STAMP, S4_CLAIM, S4_SUBMIT, S5_COVERAGE, S5_AUX, S6_COVERAGE, S6_AUX,
  S7_JOURNAL, S9_READ };

// S10 the grader's full why, coverage (FULL_WHY): written to the latest grade of the item, ticker and run only when
// that grade's stored why is exactly what this note stores and is shorter than the full text, and no earlier grade of
// that item, ticker and run stores the same why. The write runs after the response, so with no run id (an admin
// submit) a later submit's grade can be the latest by then: its why differs from this note's start (no row), or it is
// the same (the earlier grade, this submit's own, is there: no row). A run id has one grade per item and ticker (the
// idx_grades_once index), so for the grader the earlier-grade test never refuses. Never a guess: no row instead.
// ?1 item id, ?2 ticker, ?3 run id, ?4 full length, ?5 first 8,000 chars, ?6 sha256 of full, ?7 now, ?8 the note's first
// 400 characters as the database stores them (storedStart: the text lib.js normalizeGrade stores)
export const S10_FULL_WHY = `WITH g AS (SELECT id, universe_id, item_id, run_id, length(why) AS n, why FROM grades
            WHERE id = (SELECT MAX(id) FROM grades WHERE item_id = ?1 AND ticker = ?2 AND run_id IS ?3))
INSERT INTO grade_full_whys (universe_id, pipeline, grade_id, item_id, run_id, raw_chars, stored_chars, body, sha, at)
SELECT g.universe_id, 'coverage', g.id, g.item_id, g.run_id, ?4, g.n, ?5, ?6, ?7 FROM g WHERE g.n < ?4 AND g.why = ?8
   AND NOT EXISTS (SELECT 1 FROM grades o WHERE o.item_id = ?1 AND o.ticker = ?2 AND o.run_id IS ?3 AND o.id < g.id AND o.why = g.why)
ON CONFLICT (pipeline, grade_id) DO NOTHING`;
export const FULL_WHY_STORED = 400; // lib.js normalizeGrade stores the first 400 characters of a coverage why
export const FULL_WHY_MAX = 8_000; // grade_full_whys.body keeps at most this many characters
// The why as lib.js normalizeGrade squashes it (its clip without the cut), or null.
const squashed = (v) => (v == null ? null : String(v).replace(/\s+/g, " ").trim());
// A note's first 400 characters as the database stores them. A lone surrogate (an astral character cut at 400, or one
// sent alone) is stored as U+FFFD, so two notes whose starts differ only there store the same why and must compare
// equal here; and the start bound for the match is this same text. A store that kept the lone half instead would
// match nothing: the note is then not kept, never kept against the wrong grade.
const storedStart = (s) => s.slice(0, FULL_WHY_STORED).toWellFormed();
// The stored start up to its first U+0000, for telling two notes apart: should a database cut bound text at a U+0000,
// two notes that differ only after it would store, and bind, the same why. Compared this way they are one start, so
// neither is kept (no row, never the wrong one). The tests run on node:sqlite, which keeps the whole text.
const startKey = (s) => storedStart(s).split("\u0000", 1)[0];
// One S10 statement for a stored coverage grade, or null when its why fits the stored 400 characters, or when the
// body's CHECK would refuse it (SQLite's length() stops at U+0000, so a body that starts with one counts as empty):
// one refused statement would roll back the batch the submit's other notes share.
export async function fullWhyStmt(db, f, itemId, ticker, raw) {
  const full = squashed(raw?.why);
  if (full === null || full.length <= FULL_WHY_STORED || full.startsWith("\u0000")) return null;
  return db.prepare(S10_FULL_WHY).bind(itemId, ticker, f.runId, full.length, full.slice(0, FULL_WHY_MAX), await sha256Hex(full), f.at,
    storedStart(full));
}
// The notes over 400 characters among the raws sent under one item_id, when the answer cannot say which was stored.
// A note is left out when another raw of that item_id stores the same first 400 characters (compared as stored, so a
// different astral character cut at 400 is no difference, and only up to a U+0000): never a guess. An empty or blank
// why stores nothing (normalizeGrade refuses it), so it is never a candidate.
function sentNotes(sent) {
  const notes = [...new Set((sent || []).map((r) => squashed(r?.why)).filter((s) => s))];
  return notes.filter((t) => t.length > FULL_WHY_STORED && !notes.some((s) => s !== t && startKey(s) === startKey(t)));
}
// The last step of a coverage submit's recording: every full why in its own batch calls. Never throws.
// A raw the answer names is the stored grade's. With none named, the candidates of sentNotes are tried only under a
// run id: with none (an admin submit), a later submit's grade can be the latest by the time this runs, and its stored
// why can be another candidate's start, while this submit's own grade stores a different one. No row then.
async function keepFullWhys(db, f, kept) {
  const stage = `${f.pipeline} full why`;
  try {
    const stmts = [];
    for (const k of kept) {
      const tries = k.raw ? [k.raw] : f.runId ? sentNotes(k.sent).map((why) => ({ why })) : [];
      for (const raw of tries) { const s = await fullWhyStmt(db, f, k.id, k.ticker, raw); if (s) stmts.push(s); }
    }
    if (stmts.length) await runChunks(db, stmts, stage);
  } catch (e) { warnOnce(stage, e); }
}

// A raw value as stored in the journal: the JSON text clipped to RAW_MAX; size and hash of the whole text.
async function rawOf(v) {
  const s = v == null ? undefined : JSON.stringify(v);
  if (typeof s !== "string") return { json: null, chars: 0, sha: null };
  return { json: s.slice(0, RAW_MAX), chars: s.length, sha: await sha256Hex(s) };
}
async function journalStmt(db, f, outcome, entry, raw) {
  const r = await rawOf(raw);
  const ref = entry ? refText(entry.item_id ?? null) : null;
  return db.prepare(S7_JOURNAL).bind(f.universe, f.pipeline, f.at, outcome, f.via, f.runId, f.claimId, ref,
    entry ? itemIdOf(f.pipeline, entry.item_id ?? null) : null, String(f.error ?? entry?.error ?? "").slice(0, ERROR_MAX),
    r.json, r.chars, r.sha, f.asserted, f.model);
}

// --- At claim ---------------------------------------------------------------------------------
// out: the object the claim handler returned (json(out) builds the response right after). Never throws;
// never changes out.
export function ledgerClaim(env, ctx, pipeline, reqBody, out, who) {
  try {
    if (!ledgerOn(env) || !canDefer(ctx)) return;
    const snaps = (Array.isArray(out?.items) ? out.items : []).map((it) => JSON.stringify(it));
    const f = {
      pipeline, at: nowIso(), universe: universeFor(who), claimId: out?.claim_id == null ? null : String(out.claim_id),
      runId: out?.run_id == null ? null : String(out.run_id), serverVersion: out?.rubric_version ?? null, trimmed: Number(out?.trimmed) || 0,
      asserted: clipOrNull(reqBody?.rubric_version, 40), model: clipOrNull(reqBody?.model, 60),
    };
    defer(env, ctx, `${pipeline} claim`, () => recordClaim(env, f, snaps));
  } catch (e) { warnOnce(`${pipeline} claim`, e); }
}

async function recordClaim(env, f, snaps) {
  const db = env.DB;
  const stage = `${f.pipeline} claim`;
  const served = [];
  for (const snap of snaps) {
    const item = JSON.parse(snap);
    const id = safeId(Number(item?.item_id));
    if (id == null) continue;
    served.push({ id, item, stamp: await stampItem(item, snap) });
  }
  const texts = new Map();
  for (const s of served) for (const t of s.stamp.texts) if (!texts.has(t.sha)) texts.set(t.sha, t.body);
  const stmts = [];
  for (const [sha, body] of texts) stmts.push(db.prepare(S2_TEXT).bind(sha, "input", body.length, body, f.at));
  for (const { id, item, stamp } of served) {
    const subject = f.pipeline === "aux" ? item.entity_key ?? null : item.ticker ?? null;
    stmts.push(db.prepare(S3_STAMP[f.pipeline]).bind(id, subject == null ? null : String(subject), f.claimId, f.runId, f.at, stamp.payload_sha,
      stamp.payload_chars, stamp.meta_json, stamp.text_sha, stamp.text_chars, item.excerpt_status ?? null, f.serverVersion, f.universe));
  }
  await runChunks(db, stmts, stage);
  if (f.runId) {
    const charsItems = served.reduce((n, s) => n + s.stamp.payload_chars, 0);
    const charsText = served.reduce((n, s) => n + s.stamp.text_chars, 0);
    await runAlone(db, db.prepare(S4_CLAIM).bind(f.universe, f.runId, f.pipeline, f.at, snaps.length ? 0 : 1, served.length, f.trimmed,
      charsItems, charsText, f.model, f.asserted, f.serverVersion), stage);
  }
  await manifestLast(env, f.universe);
}

// --- At submit --------------------------------------------------------------------------------
function submitFacts(pipeline, reqBody, who) {
  const asserted = clipOrNull(reqBody?.rubric_version, 40);
  const serverVersion = serverVersionOf(pipeline);
  return {
    pipeline, at: nowIso(), universe: universeFor(who), via: actorOf(who), stampVia: stampVia(who),
    runId: runIdOf(pipeline, reqBody), claimId: claimIdOf(reqBody), asserted, model: clipOrNull(reqBody?.model, 60), serverVersion,
    versionMatch: asserted == null ? null : asserted === serverVersion ? 1 : 0,
  };
}

// res: the Response the submit handler returned. Reads a clone only; never throws.
export function ledgerSubmit(env, ctx, pipeline, reqBody, res, who) {
  try {
    if (!ledgerOn(env) || !canDefer(ctx)) return;
    const status = res.status;
    const copy = res.clone();
    const f = submitFacts(pipeline, reqBody, who);
    defer(env, ctx, `${pipeline} submit`, async () => recordSubmit(env, f, reqBody, status, await copy.text()));
  } catch (e) { warnOnce(`${pipeline} submit`, e); }
}

async function recordSubmit(env, f, reqBody, status, text) {
  const db = env.DB;
  const stage = `${f.pipeline} submit`;
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  if (status !== 200 || !body || typeof body !== "object") {
    const stmt = await journalStmt(db, { ...f, error: body?.error ?? `status ${status}` }, "request_rejected", null, reqBody);
    await runChunks(db, [stmt], stage);
    await manifestLast(env, f.universe);
    return;
  }
  const grades = Array.isArray(reqBody?.grades) ? reqBody.grades : [];
  const rejected = Array.isArray(body.rejected) ? body.rejected : [];
  const results = Array.isArray(body.results) ? body.results : [];
  const pairs = matchRejected(grades, rejected);
  const since = nowIso(Date.parse(f.at) - READ_WINDOW_MS);
  const stamps = [], events = [], journal = [];
  const kept = [], keepWhy = f.pipeline === "coverage" && fullWhyOn(env); // FULL_WHY: the grades whose full why is kept last
  for (const { entry: result, raw } of matchRejected(grades, results)) {
    const want = result?.item_id ?? null;
    const rawChars = raw == null ? null : JSON.stringify(raw)?.length ?? null;
    const rawWhy = typeof raw?.why === "string" ? raw.why.length : null;
    const id = itemIdOf(f.pipeline, want);
    if (id == null) continue;
    if (f.pipeline === "aux") {
      if (!f.runId) continue;
      stamps.push(db.prepare(S5_AUX).bind(id, f.runId, f.stampVia, f.claimId, f.asserted, f.serverVersion, f.versionMatch, rawChars, rawWhy,
        f.at, since, f.universe));
      events.push(db.prepare(S6_AUX).bind(id, f.runId, "submit", f.at));
    } else {
      if (typeof result.ticker !== "string" || !result.ticker) continue;
      stamps.push(db.prepare(S5_COVERAGE).bind(id, result.ticker, f.runId, f.stampVia, f.claimId, f.asserted, f.serverVersion, f.versionMatch,
        rawChars, rawWhy, f.at, since, f.universe));
      events.push(db.prepare(S6_COVERAGE).bind(id, result.ticker, f.runId, "submit", f.at));
      // FULL_WHY. sent: with no raw named, every raw sent under this item_id (keepFullWhys: S10 keeps the stored one's note).
      if (keepWhy) kept.push({ id, ticker: result.ticker, raw, sent: raw == null ? grades.filter((g) => (g?.item_id ?? null) === want) : null });
    }
  }
  for (const p of pairs) journal.push(await journalStmt(db, f, "rejected", p.entry ?? {}, p.raw));
  await runChunks(db, [...stamps, ...events, ...journal], stage);
  if (f.runId) {
    await runAlone(db, db.prepare(S4_SUBMIT).bind(f.universe, f.runId, f.pipeline, f.at, Number(body.accepted) || 0, rejected.length,
      Number(body.already_accepted) || 0, f.model, f.asserted, f.serverVersion), stage);
  }
  await manifestLast(env, f.universe);
  if (kept.length) await keepFullWhys(db, f, kept); // FULL_WHY: last, so a slow write never delays the records above
}

// The submit handler threw: one exception row. The caller rethrows err; this never throws.
export function ledgerSubmitFailed(env, ctx, pipeline, reqBody, err, who) {
  try {
    if (!ledgerOn(env) || !canDefer(ctx)) return;
    const f = { ...submitFacts(pipeline, reqBody, who), error: `exception: ${String(err?.message ?? err)}` };
    defer(env, ctx, `${pipeline} submit`, async () => {
      const stmt = await journalStmt(env.DB, f, "exception", null, reqBody);
      await runChunks(env.DB, [stmt], `${pipeline} submit`);
    });
  } catch (e) { warnOnce(`${pipeline} submit`, e); }
}

// --- Reads ------------------------------------------------------------------------------------
const READ_ROWS = { recent: ["items", "item_id"], aux_recent: ["items", "item_id"], labels: ["labels", "feedback_id"], aux_labels: ["labels", "feedback_id"] };

function readKey(route, url) {
  const q = url.searchParams;
  if (route === "recent") return (q.get("ticker") || "").toUpperCase().slice(0, 12);
  if (route === "aux_recent") {
    const raw = String(q.get("entity") || "").replace(/\s+/g, " ").trim();
    return raw === "-" ? "" : raw.slice(0, 80);
  }
  return "";
}
// core | peers | aux | <TICKER>, as rubric() reads the path.
function rubricKey(url) {
  const seg = (url.pathname.split("/")[3] || "").toUpperCase();
  if (!seg) return "core";
  if (seg === "AUX") return "aux";
  if (seg === "PEERS") return "peers";
  return seg.slice(0, 40);
}
const rubricScope = (key) => (["core", "peers", "aux"].includes(key) ? key : `sheet:${key}`);

// res: the Response a grader read route returned. Returns res itself, always; never throws.
// at: the read's time when the caller already stamped one (OWNER_NUMBER: the arm's time); otherwise now.
export function ledgerRead(env, ctx, route, url, res, who, at = null) {
  try {
    if (!ledgerReadsOn(env) || !canDefer(ctx) || !res) return res;
    const f = { at: typeof at === "string" && at ? at : nowIso(), status: res.status, query: String(url.search || "").slice(0, QUERY_MAX) || null, universe: universeFor(who), via: actorOf(who) };
    const stage = `${route} read`;
    if (route === "rubric") {
      // No clone: the hash and size are the rule text's, from the bundle.
      const key = rubricKey(url);
      defer(env, ctx, stage, async () => {
        let s = null;
        if (f.status === 200) {
          const m = await ruleManifest();
          s = [...m.coverage.scopes, ...m.aux.scopes].find((x) => x.scope === rubricScope(key)) || null;
        }
        await runChunks(env.DB, [env.DB.prepare(S9_READ).bind(f.universe, f.at, "rubric", key, f.via, f.status, f.query, s?.sha ?? null, s?.chars ?? 0,
          null, null)], stage);
      });
      return res;
    }
    const shape = READ_ROWS[route];
    if (!shape) return res;
    const key = readKey(route, url);
    const copy = res.clone();
    defer(env, ctx, stage, async () => {
      const text = await copy.text();
      let list = null;
      try { const b = JSON.parse(text); list = Array.isArray(b?.[shape[0]]) ? b[shape[0]] : null; } catch { list = null; }
      await runChunks(env.DB, [env.DB.prepare(S9_READ).bind(f.universe, f.at, route, key, f.via, f.status, f.query, await sha256Hex(text), text.length,
        list ? list.length : null, list ? JSON.stringify(list.slice(0, IDS_MAX).map((r) => r?.[shape[1]] ?? null)) : null)], stage);
    });
  } catch (e) { warnOnce(`${route} read`, e); }
  return res;
}
