// Golden documents: stored source documents for golden items, so a grounding replay arm can show the cut
// line and serve the more route on golden items as live claims do on live items. Three parts:
//   capture   POST /v1/admin/golden-docs { codes?, limit 1-6 (default 4), dry_run?, after? }, admin only; the body must be
//             a JSON object (a missing or unparsable body is 400, so a mistyped dry run never reads). 409 while
//             any replay is armed and while a grounding series is open on the bundled rubric version (a
//             missing arm table counts as closed). Picks active golden items with an excerpt (status ok, pdf
//             or feed) and no usable document; items with no golden_docs row yet go first, so items whose rows
//             never become usable (rebuilt 0, or an excerpt changed since) do not hold back the rest. A read that
//             writes no row (http_*, no_document, error, sec_busy, sec_later) leaves its item never tried, so the
//             answer's `next_after` (the golden id of the last item picked, null when nothing waits) pages past it:
//             with `after` (a golden id, 0 or more) the pending items go in id order from the first id above it,
//             wrapping to the lowest, so following next_after reaches every pending item. Per item:
//             a copy of the live item's stored document whose excerpt is the golden excerpt and that has a cut
//             row (origin store), else a fresh read through
//             the live reader with a row copy that has no id, so the reader writes nothing (origin read).
//             sec.gov reads: at most SEC_PER_CALL a call, under the SEC lease (sec_busy when another reader
//             holds it, sec_later past the cap), released in a finally. A dry run fetches and writes nothing.
//             The answer names items by code only: origin, status, characters and rebuilt, never a text, URL
//             or title; `check` lists the read documents more than twice the length the excerpt builder read
//             (chars_in), for a private check of text newer than the item before arming; `waiting` lists the
//             pending codes this call did not pick. A document already stored for an older excerpt (same bytes)
//             is answered `stale_excerpt`, not `same`.
//   usable    the newest row of a golden id with rebuilt = 1 whose excerpt_sha is the SHA-256 of the item's
//             current golden excerpt (and, for an arm, id <= its docs_max_id). Fail closed: a golden load
//             that changes the excerpt makes the document unusable.
//   goldenCut goldenCut(env, out, arm): the cut object on the items of a replay claim, only when the arm lists
//             `cut`; the shape of the live cut object (cut-line.js) from the row's cut_json, `none` for an item
//             with no usable document, `more` 1 only when the arm also lists `more`. One statement inside one
//             GOLDEN_CUT_TIMER race; on a timeout or any error every item gets { status: "unavailable" }. All
//             or nothing, each `cut` the item's last key; never throws.
// cut_json holds the integer values of the cut record against the golden excerpt, the source kind and at most
// ITEMS_OUT_LIST_MAX pattern-checked filing item numbers; never the record's detail_json.
// Document text is untrusted data: nothing here logs it, returns it or builds a pattern from it. A caught error
// is logged as a fixed tag and the error's name only.
import { json, nowIso, audit } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { ledgerUniverse } from "./grade-current.js";
import { windowCount } from "./doc-windows.js";
import { RUBRIC_VERSION } from "./rubric.generated.js";
import { fetchExcerpt, takeReadDoc, takeSecLease, releaseSecLease, secLeaseUntil } from "./excerpt.js";
import { docText } from "./doc-store.js";
import { cutManifest } from "./cut-manifest.js";
import { noFetch } from "./text-class.js";

export const CAPTURE_LIMIT_MAX = 6;
export const CAPTURE_LIMIT_DEFAULT = 4;
export const SEC_PER_CALL = 2;
export const CAPTURE_BUDGET = 2500;
export const GOLDEN_CUT_TIMER = { ms: 1_000 };
export const ITEMS_OUT_LIST_MAX = 8;
export const CAPTURE_BAD_BODY = "codes must be an array of 1-64 golden codes; limit an integer 1-6; dry_run a boolean; after a golden id (an integer 0 or more)";
const KINDS = ["page", "sec", "pdf", "fedreg", "feed"];
const CUT_KEYS = ["v", "budget", "chars_in", "chars_out", "anchored", "tail_chars", "tail_sections", "sent_total", "sent_kept", "sent_long",
  "figs_doc", "figs_out", "items_doc", "items_out", "cut_any", "rebuilt"];
const ITEM_NO = /^\d{1,2}(?:\.\d{1,2})?[A-Z]?$/;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const STATUS_WORD = /^[a-z0-9_]{1,40}$/;
const REF_ITEM = /^item:(\d{1,12})$/;

// Usable documents of golden ids (golden_docs_golden), newest first; the columns stop before body.
// ?1 JSON array of golden ids, ?2 universe, ?3 the arm's docs_max_id or NULL (capture: any id).
export const USABLE_SQL = `SELECT id, golden_id, source_kind, chars, full_chars, truncated, excerpt_sha, cut_json, parts_json
  FROM golden_docs WHERE golden_id IN (SELECT value FROM json_each(?1)) AND universe_id = ?2 AND rebuilt = 1 AND (?3 IS NULL OR id <= ?3)
 ORDER BY id DESC LIMIT 200`;
// The replay more route's document: the usable one the cut line named (?5), else the newest usable one.
// ?1 golden id, ?2 universe, ?3 SHA-256 of the claimed golden excerpt, ?4 the arm's docs_max_id.
export const REPLAY_DOC_SQL = "SELECT id, source_kind, chars, full_chars, truncated, parts_json, body FROM golden_docs WHERE golden_id = ?1 AND universe_id = ?2 AND rebuilt = 1 AND excerpt_sha = ?3 AND id <= ?4 AND (?5 IS NULL OR id = ?5) ORDER BY id DESC LIMIT 1";
// A replay is armed (replays_status).
export const ARMED_SQL = "SELECT id FROM replays WHERE status = 'armed' LIMIT 1";
// Evaluation redesign step 3 (REPLAY_MANY, on unless "off"; migration 0056): a test reads its own copy of its items,
// so only a test armed before item copies freezes the capture (ARMED_SQL before 0056 or with the switch off).
export const ARMED_UNCOPIED_SQL = "SELECT id FROM replays WHERE status = 'armed' AND copied = 0 LIMIT 1";
async function armedFrozen(env) {
  const db = env.DB;
  if (String(env?.REPLAY_MANY ?? "").trim().toLowerCase() === "off") return db.prepare(ARMED_SQL).first();
  try { return await db.prepare(ARMED_UNCOPIED_SQL).first(); }
  catch (e) { if (!/no such column: copied/i.test(String(e?.message ?? ""))) throw e; return db.prepare(ARMED_SQL).first(); }
}
// The newest non-aborted treated arms (control 0, kind baseline) on the rubric version ?1.
export const SERIES_SQL = `SELECT r.status, a.summary_json FROM replay_ground_arms a JOIN replays r ON r.id = a.replay_id WHERE a.control = 0 AND r.kind = 'baseline' AND r.rubric_version = ?1 AND r.status != 'aborted' ORDER BY r.armed_at DESC, r.id DESC LIMIT 3`;
// Capture candidates: active golden items with an excerpt; ?1 JSON array of codes or NULL, ?2 universe.
export const CANDIDATES_SQL = `SELECT id, code, source_key, role, title, url, ref, excerpt, excerpt_status, universe_id FROM golden_items
 WHERE active = 1 AND excerpt_status IN ('ok','pdf','feed') AND excerpt IS NOT NULL AND universe_id = ?2
   AND (?1 IS NULL OR code IN (SELECT value FROM json_each(?1))) ORDER BY id LIMIT 64`;
// The live item's stored document whose excerpt is the golden excerpt (?3), with its cut row for that excerpt.
export const STORE_SQL = `SELECT d.id, d.source_kind, d.fetched_at, d.sha, d.full_chars, d.chars, d.bytes, d.truncated, d.parts_json, d.body,
       k.v, k.budget, k.chars_in, k.chars_out, k.anchored, k.tail_chars, k.tail_sections, k.sent_total, k.sent_kept, k.sent_long, k.figs_doc,
       k.figs_out, k.items_doc, k.items_out, k.cut_any, k.rebuilt, json_extract(k.detail_json, '$.items.out') AS items_out_list
  FROM doc_texts d JOIN doc_cuts k ON k.doc_id = d.id AND k.excerpt_sha = ?3
 WHERE d.pipeline = 'coverage' AND d.item_id = ?1 AND d.universe_id = ?2 AND d.excerpt_sha = ?3 ORDER BY d.id DESC LIMIT 1`;
// Capture order: the golden ids (?1) that already have any golden_docs row in universe ?2.
export const ATTEMPTED_SQL = "SELECT DISTINCT golden_id FROM golden_docs WHERE golden_id IN (SELECT value FROM json_each(?1)) AND universe_id = ?2 LIMIT 64";
// The excerpt hash of the stored row a conflicting insert ran into (UNIQUE golden_id, sha).
export const CONFLICT_SQL = "SELECT excerpt_sha FROM golden_docs WHERE golden_id = ?1 AND sha = ?2 LIMIT 1";
export const INSERT_SQL = `INSERT INTO golden_docs (universe_id, golden_id, source_kind, origin, from_doc_id, captured_at, sha, full_chars, chars, bytes,
  truncated, excerpt_sha, rebuilt, cut_json, parts_json, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
ON CONFLICT (golden_id, sha) DO NOTHING`;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const int = (v) => { const n = Number(v); return v !== null && v !== "" && Number.isSafeInteger(n) ? n : null; };
const flag = (v) => { const n = int(v); return n === 0 || n === 1 ? n : null; };
const kindOf = (v) => (KINDS.includes(v) ? v : null);
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const warn = (tag, e) => { try { console.warn(tag, e?.name || "Error"); } catch { /* never throws */ } };
const missingTable = (e) => /no such table/i.test(String(e?.message ?? ""));

// The first ITEMS_OUT_LIST_MAX filing item numbers of a list (or its JSON text) that match ITEM_NO.
export function itemsOutList(list) {
  const v = typeof list === "string" ? parse(list) : list;
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    if (out.length >= ITEMS_OUT_LIST_MAX) break;
    if (typeof x === "string" && x.length <= 16 && ITEM_NO.test(x)) out.push(x);
  }
  return out;
}

// cut_json: the cut record's integer values (anchored may be null), the source kind and the item list; never detail_json.
export function cutJsonOf(m, sourceKind, itemsOut) {
  const out = {};
  for (const k of CUT_KEYS) {
    const v = int(m?.[k]);
    out[k] = k === "anchored" ? flag(m?.[k]) : v ?? 0;
  }
  out.source_kind = kindOf(sourceKind);
  out.items_out_list = itemsOutList(itemsOut);
  return out;
}
const itemsFromDetail = (detailJson) => { const d = parse(detailJson); return isObj(d) && isObj(d.items) ? d.items.out : []; };

// Map golden id -> the newest usable row (metadata only), for items whose current excerpt sha is in `shas`
// (Map golden id -> sha). docsMaxId null reads any id.
export async function usableGoldenDocs(db, shas, { universe = ledgerUniverse(), docsMaxId = null } = {}) {
  const ids = [...shas.keys()];
  const out = new Map();
  if (!ids.length) return out;
  const rows = (await db.prepare(USABLE_SQL).bind(JSON.stringify(ids), universe, docsMaxId).all())?.results || [];
  for (const r of rows) {
    const id = int(r.golden_id);
    if (id == null || out.has(id) || r.excerpt_sha !== shas.get(id)) continue;
    out.set(id, r);
  }
  return out;
}

// --- The replay claim's cut object ----------------------------------------------------------------
function cutOf(row, shown, more) {
  const c = isObj(parse(row.cut_json)) ? parse(row.cut_json) : null;
  if (!c) return { status: "none" };
  const kind = kindOf(row.source_kind);
  const stored = int(row.chars);
  return { status: "ok", doc: int(row.id), kind, anchored: flag(c.anchored), shown, read: int(c.chars_in), stored, full: int(row.full_chars),
    truncated: flag(row.truncated), figs_out: int(c.figs_out), items_out: itemsOutList(c.items_out_list), long: int(c.sent_long),
    tail: int(c.tail_sections), rebuilt: flag(c.rebuilt), windows: windowCount(stored ?? 0, row.parts_json, kind), more };
}

async function cutLookup(env, items, arm) {
  const more = arm.components.includes("more") ? 1 : 0;
  const keys = [];
  for (const it of items) {
    const id = int(it?.item_id);
    const excerpt = typeof it?.excerpt === "string" && it.excerpt ? it.excerpt : null;
    keys.push({ id: id != null && id > 0 ? id : null, shown: excerpt ? excerpt.length : 0, sha: excerpt ? await sha256Hex(excerpt) : null });
  }
  const shas = new Map();
  for (const k of keys) if (k.id != null && k.sha) shas.set(k.id, k.sha);
  const docsMaxId = Number.isSafeInteger(arm.docs_max_id) && arm.docs_max_id >= 0 ? arm.docs_max_id : 0;
  const usable = await usableGoldenDocs(env.DB, shas, { docsMaxId });
  const out = new Map();
  keys.forEach((k, i) => {
    const row = k.id != null && k.sha && shas.get(k.id) === k.sha ? usable.get(k.id) : null;
    out.set(i, row ? cutOf(row, k.shown, more) : { status: "none" });
  });
  return out;
}

// Sets `cut` as the last key of every claimed item when the arm lists `cut`; returns `out`. Never throws.
export async function goldenCut(env, out, arm) {
  try {
    if (!arm || arm.control || !Array.isArray(arm.components) || !arm.components.includes("cut")) return out;
    const items = Array.isArray(out?.items) ? out.items : [];
    if (!items.length) return out;
    let timer, result = null;
    const work = (async () => {
      try { result = await cutLookup(env, items, arm); } catch (e) { warn("golden cut unavailable", e); result = null; }
    })();
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, GOLDEN_CUT_TIMER.ms); });
    try { await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
    const found = result; // a lookup that finishes after the race is never read
    items.forEach((it, i) => {
      if (!it || typeof it !== "object") return;
      delete it.cut;
      it.cut = found?.get(i) ?? { status: "unavailable" };
    });
  } catch {
    // Never throws: a failure here leaves the items as they were.
  }
  return out;
}

// --- Capture -------------------------------------------------------------------------------------
// The request, or null when the body is malformed. The body must be a JSON object: the route's reader gives null
// for a missing or unparsable body, and neither may run a capture with the defaults.
function captureBody(body) {
  if (!isObj(body)) return null;
  const b = body;
  let codes = null;
  if (b.codes !== undefined && b.codes !== null) {
    if (!Array.isArray(b.codes) || !b.codes.length || b.codes.length > 64 || !b.codes.every((c) => typeof c === "string" && CODE_RE.test(c))) return null;
    codes = [...new Set(b.codes)];
  }
  let limit = CAPTURE_LIMIT_DEFAULT;
  if (b.limit !== undefined && b.limit !== null) {
    if (!Number.isSafeInteger(b.limit) || b.limit < 1 || b.limit > CAPTURE_LIMIT_MAX) return null;
    limit = b.limit;
  }
  if (b.dry_run !== undefined && b.dry_run !== null && typeof b.dry_run !== "boolean") return null;
  let after = null;
  if (b.after !== undefined && b.after !== null) {
    if (!Number.isSafeInteger(b.after) || b.after < 0) return null;
    after = b.after;
  }
  return { codes, limit, dry: b.dry_run === true, after };
}

// Whether a grounding series is open on `version`: at least one and fewer than three non-aborted treated arms,
// the newest armed or failed, or passed with a non-empty review. A missing arm table is closed; any other read
// error counts as open (the capture is refused, never run against an unknown series).
export async function seriesOpen(db, version = RUBRIC_VERSION) {
  let rows;
  try {
    rows = (await db.prepare(SERIES_SQL).bind(version).all())?.results || [];
  } catch (e) {
    if (missingTable(e)) return false;
    warn("golden docs series unavailable", e);
    return true;
  }
  if (!rows.length || rows.length >= 3) return false;
  const newest = rows[0];
  if (newest.status === "armed" || newest.status === "failed") return true;
  if (newest.status !== "passed") return false;
  const s = parse(newest.summary_json);
  if (!isObj(s)) return true; // a pass whose review cannot be read is not a clean pass
  return Array.isArray(s.review) ? s.review.length > 0 : s.review != null;
}

const isSec = (url) => {
  try { return /(^|\.)sec\.gov$/i.test(new URL(String(url)).hostname); } catch { return false; }
};

// POST /v1/admin/golden-docs. deps (tests): fetchExcerpt, takeReadDoc, cutManifest, takeSecLease, releaseSecLease.
export async function goldenDocsRoute(env, body, who, { now = Date.now(), deps = {} } = {}) {
  const q = captureBody(body);
  if (!q) return json({ error: CAPTURE_BAD_BODY }, 400);
  const d = { fetchExcerpt, takeReadDoc, cutManifest, takeSecLease, releaseSecLease, ...deps };
  const db = env.DB;
  const universe = ledgerUniverse(who);
  if (await armedFrozen(env)) return json({ error: "a replay is armed: golden documents are captured only with no replay armed" }, 409);
  if (await seriesOpen(db)) return json({ error: "a grounding series is open: golden documents are frozen until it closes" }, 409);

  const rows = (await db.prepare(CANDIDATES_SQL).bind(q.codes ? JSON.stringify(q.codes) : null, universe).all())?.results || [];
  const pending = [];
  for (const g of rows) if (typeof g.excerpt === "string" && g.excerpt) pending.push({ g, sha: await sha256Hex(g.excerpt) });
  const usable = await usableGoldenDocs(db, new Map(pending.map((p) => [int(p.g.id), p.sha])), { universe });
  const todo = pending.filter((p) => !usable.has(int(p.g.id)));
  let ordered;
  if (q.after != null) {
    // A cursor: id order from the first id above `after`, then wrapping to the lowest (todo is in id order).
    const gid = (p) => int(p.g.id) ?? 0;
    ordered = [...todo.filter((p) => gid(p) > q.after), ...todo.filter((p) => gid(p) <= q.after)];
  } else {
    // Items with no row yet first (id order within each group); a failed order read keeps id order.
    let tried = new Set();
    try {
      const ids = todo.map((p) => int(p.g.id)).filter((id) => id != null);
      if (ids.length) tried = new Set(((await db.prepare(ATTEMPTED_SQL).bind(JSON.stringify(ids), universe).all())?.results || []).map((r) => int(r.golden_id)));
    } catch (e) { warn("golden docs order unavailable", e); }
    ordered = [...todo.filter((p) => !tried.has(int(p.g.id))), ...todo.filter((p) => tried.has(int(p.g.id)))];
  }
  const picked = ordered.slice(0, q.limit);
  const waiting = ordered.slice(q.limit).map((p) => p.g.code);
  // The cursor for the next call: the last picked golden id while any pending item waits.
  const nextAfter = waiting.length && picked.length ? int(picked.at(-1).g.id) : null;
  // A changed-nothing insert: `same` when the stored row is for this excerpt, `stale_excerpt` when for an older one.
  const unchanged = async (goldenId, docSha, excerptSha) => {
    try {
      const row = await db.prepare(CONFLICT_SQL).bind(goldenId, docSha).first();
      return row && row.excerpt_sha !== excerptSha ? "stale_excerpt" : "same";
    } catch (e) { warn("golden docs conflict unavailable", e); return "same"; }
  };

  const items = [], check = [];
  const at = nowIso(now);
  let lease = null; // { held, until } once a sec.gov row asks for it
  let secRead = 0;
  try {
    for (const { g, sha } of picked) {
      const entry = { code: g.code, origin: null, status: null, chars: null, rebuilt: null };
      items.push(entry);
      try {
        // 1. A copy of the live item's stored document whose excerpt is the golden excerpt.
        const ref = REF_ITEM.exec(String(g.ref ?? ""));
        const s = ref ? await db.prepare(STORE_SQL).bind(Number(ref[1]), g.universe_id, sha).first() : null;
        if (s && typeof s.body === "string") {
          Object.assign(entry, { origin: "store", chars: int(s.chars), rebuilt: flag(s.rebuilt) });
          if (q.dry) { entry.status = "would_copy"; continue; }
          const cut = cutJsonOf(s, s.source_kind, s.items_out_list);
          const r = await db.prepare(INSERT_SQL).bind(g.universe_id, g.id, s.source_kind, "store", s.id, s.fetched_at, s.sha, s.full_chars, s.chars,
            s.bytes, s.truncated, sha, flag(s.rebuilt) ?? 0, JSON.stringify(cut), s.parts_json, s.body).run();
          entry.status = int(r?.meta?.changes) === 1 ? "stored" : await unchanged(g.id, s.sha, sha);
          continue;
        }
        // 2. A fresh read through the live reader, with a row copy that has no id (the reader writes nothing).
        entry.origin = "read";
        if (q.dry) { entry.status = "would_read"; continue; }
        if (isSec(g.url)) {
          if (!lease) {
            const until = secLeaseUntil(at);
            let held = false;
            try { held = await d.takeSecLease(db, at); } catch (e) { warn("golden docs lease unavailable", e); }
            lease = { held, until };
          }
          if (!lease.held) { entry.status = "sec_busy"; continue; }
          if (secRead >= SEC_PER_CALL) { entry.status = "sec_later"; continue; }
          secRead++;
        }
        const it = { source_key: g.source_key, url: g.url, title: g.title, role: g.role ?? null, excerpt_tries: 0, id: null };
        const res = await d.fetchExcerpt(env, it, { budget: CAPTURE_BUDGET, pdfBudget: { left: 1 }, noFetch: (u) => noFetch(u) });
        const doc = d.takeReadDoc(it);
        if (!doc) {
          entry.status = typeof res?.status === "string" && STATUS_WORD.test(res.status) ? res.status : "no_document";
          continue;
        }
        const t = docText(doc);
        const m = d.cutManifest(doc, g.excerpt, { title: g.title ?? "", budget: CAPTURE_BUDGET });
        const rebuilt = flag(m?.rebuilt) ?? 0;
        const cut = cutJsonOf(m, t.kind, itemsFromDetail(m?.detail_json));
        const docSha = await sha256Hex(t.full);
        const r = await db.prepare(INSERT_SQL).bind(g.universe_id, g.id, t.kind, "read", null, at, docSha, t.full.length, t.chars,
          t.bytes, t.truncated, sha, rebuilt, JSON.stringify(cut), JSON.stringify(t.parts), t.body).run();
        Object.assign(entry, { status: int(r?.meta?.changes) === 1 ? "stored" : await unchanged(g.id, docSha, sha), chars: t.chars, rebuilt });
        if (cut.chars_in > 0 && t.full.length > 2 * cut.chars_in) check.push(g.code);
      } catch (e) {
        warn("golden docs capture failed", e);
        entry.status = "error";
      }
    }
  } finally {
    if (lease?.held) {
      try { await d.releaseSecLease(db, lease.until); } catch (e) { warn("golden docs lease release failed", e); }
    }
  }
  const totals = {};
  for (const e of items) totals[e.status] = (totals[e.status] || 0) + 1;
  const result = { pending: todo.length, picked: picked.length, totals };
  if (q.dry) return json({ dry_run: true, ...result, items, waiting, next_after: nextAfter });
  await audit(db, who, { action: "admin_run", target_kind: "job", target_id: "golden_docs", after: { ...result, check: check.length } });
  return json({ ok: true, ...result, items, check, waiting, next_after: nextAfter });
}
