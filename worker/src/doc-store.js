// Document store: the full text of each page, filing, PDF, Federal Register record and feed body the
// reader fetched, kept privately beside the excerpt (doc_texts). Nothing the grader is shown changes:
// every excerpt and items write stays byte-identical, and no route returns a document's text.
//   capture  excerpt.js notes each read's document (noteDoc); the cron's readers stash their reads
//            after the excerpt batch (stashReads, synchronous). docStoreTick, the cron's last stage
//            (text-stages.js), keeps at most KEEP_PER_TICK of them and KEEP_CHARS_PER_TICK input
//            characters a tick; the rest wait for the next tick in the same isolate (an evicted
//            isolate loses them, and the text_kept tile shows the gap).
//   feeds    the feed keeper walks items and aux_items by id from a meta cursor (doc_feed_cursor,
//            doc_feed_cursor_aux) and keeps the news-monitor body of each 'feed' row, at most
//            FEED_PER_TICK a pipeline a tick (NEWS: SELECT only). A page with more feed rows moves the
//            cursor only to the last one kept, so no feed row is skipped.
//   cap      CAP_CHARS characters and CAP_BYTES UTF-8 bytes, whichever comes first (capDoc); sha and
//            full_chars describe the text before the cap.
//   write    one INSERT ... SELECT per document in its own batch, tied to the read's own excerpt write
//            (items.excerpt_at, aux_items.page_at; a refused write keeps no document), one row per
//            item and distinct text (ON CONFLICT DO NOTHING). All of one call inside one KEEP_TIMER
//            race. Never throws; a failure warns once and is counted.
//   cuts     each kept document whose read gave an excerpt gets its cut record (cut-manifest.js, switch
//            CUT_MANIFEST) in the same batch: what the excerpt left out. A manifest that throws, or a cut
//            row the database refuses, keeps the document alone.
//   route    GET /v1/admin/doc?kind=coverage|aux&item_id=N (admin only): metadata, newest 20.
// Switch (Worker secret): DOC_STORE=off writes nothing and makes no keeper D1 or NEWS call.
import { json, nowIso } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { ledgerUniverse } from "./grade-current.js";
import { takeKept, docStoreOn, EXCERPT_CHARS } from "./excerpt.js";
import { cutManifest, cutManifestOn } from "./cut-manifest.js";

export { docStoreOn };
export const CAP_CHARS = 60_000;
export const CAP_BYTES = 96_000;
export const KEEP_PER_TICK = 6;
export const KEEP_CHARS_PER_TICK = 600_000;
export const FEED_PER_TICK = 10;
export const FEED_PAGE = 200;
export const KEEP_TIMER = { ms: 8_000 };
export const ROUTE_MAX = 20;
export const PIPELINES = ["coverage", "aux"];
export const FEED_CURSOR = { coverage: "doc_feed_cursor", aux: "doc_feed_cursor_aux" };
const SEP = "\n\n";
const ERROR_MAX = 200;

// --- Text ------------------------------------------------------------------------------------------
const encoder = new TextEncoder();
const utf8 = (s) => encoder.encode(s).length;
const wellFormed = (s) => {
  const t = typeof s === "string" ? s : s == null ? "" : String(s);
  return typeof t.toWellFormed === "function" ? t.toWellFormed() : t;
};
// The first n UTF-16 units, one fewer when the cut would split a surrogate pair.
function cutUnits(s, n) {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
// The longest prefix of whole code points that fits in max UTF-8 bytes.
function cutBytes(s, max) {
  if (utf8(s) <= max) return s;
  return s.slice(0, encoder.encodeInto(s, new Uint8Array(max)).read);
}
// { body, chars, bytes, truncated }: text cut at CAP_CHARS units, then at CAP_BYTES bytes.
export function capDoc(text) {
  const s = wellFormed(text);
  const body = cutBytes(cutUnits(s, CAP_CHARS), CAP_BYTES);
  return { body, chars: body.length, bytes: utf8(body), truncated: body.length < s.length ? 1 : 0 };
}
// Two parts under one limit: each gets min(own, half) and the unused half goes to the other.
function share(a, b, room) {
  const half = Math.floor(room / 2);
  let x = Math.min(a, half), y = Math.min(b, half);
  const spare = room - x - y;
  if (a > x) x += Math.min(a - x, spare);
  else y += Math.min(b - y, spare);
  return [x, y];
}
// Two parts joined by SEP, capped by share() (characters, then bytes); parts: offsets in the body.
function joined(names, a, b) {
  const full = `${a}${SEP}${b}`;
  let x = a, y = b;
  if (full.length > CAP_CHARS || utf8(full) > CAP_BYTES) {
    const [ca, cb] = share(x.length, y.length, CAP_CHARS - SEP.length);
    x = cutUnits(x, ca); y = cutUnits(y, cb);
    const [ba, bb] = share(utf8(x), utf8(y), CAP_BYTES - SEP.length);
    x = cutBytes(x, ba); y = cutBytes(y, bb);
  }
  const body = `${x}${SEP}${y}`;
  return { full, body, parts: { [names[0]]: [0, x.length], [names[1]]: [x.length + SEP.length, body.length] } };
}

// What a noted document stores. Pure. { kind, full (the text before the cap), body, chars, bytes,
// truncated, parts }. page and feed: the text; sec: filing, then exhibit (each half of the cap, the
// unused half to the other); pdf: pages joined by form feeds; fedreg: the record's head, then the
// supplementary information.
export function docText(doc) {
  const kind = doc?.kind;
  let full, body, parts = {};
  if ((kind === "sec" && doc.exhibit) || (kind === "fedreg" && doc.supplementary)) {
    const names = kind === "sec" ? ["filing", "exhibit"] : ["head", "supplementary"];
    const j = joined(names, wellFormed(kind === "sec" ? doc.filing : doc.head), wellFormed(kind === "sec" ? doc.exhibit : doc.supplementary));
    full = j.full; body = j.body; parts = j.parts;
  } else {
    const pages = kind === "pdf" ? (Array.isArray(doc.pages) ? doc.pages : []).map(wellFormed) : null;
    full = pages ? pages.join("\f") : wellFormed(kind === "sec" ? doc.filing : kind === "fedreg" ? doc.head : doc?.text);
    body = full;
    if (pages) parts = { pages: pages.length };
  }
  const c = capDoc(body);
  return { kind, full, body: c.body, chars: c.chars, bytes: c.bytes, truncated: c.body.length < full.length ? 1 : 0, parts: clampParts(parts, c.body.length) };
}
function clampParts(parts, n) {
  const out = {};
  for (const [k, v] of Object.entries(parts)) out[k] = Array.isArray(v) ? [Math.min(v[0], n), Math.min(v[1], n)] : v;
  return out;
}

// --- Writes ----------------------------------------------------------------------------------------
const INSERT = `INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, excerpt_sha, parts_json, body)`;
const VALUES = "?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12";
const UPSERT = "ON CONFLICT (pipeline, item_id, sha) DO NOTHING";
// ?1 item id, ?2 source kind, ?3 status, ?4 fetched_at, ?5 sha, ?6 full_chars, ?7 chars, ?8 bytes, ?9 truncated,
// ?10 excerpt_sha, ?11 parts_json, ?12 body. A read is tied to its own excerpt write (?4 = excerpt_at or
// page_at); a feed body to the row's 'feed' status, fetched_at the keep time.
export const DOC_SQL = Object.freeze({
  coverage: `${INSERT}\nSELECT i.universe_id, 'coverage', i.id, ${VALUES} FROM items i WHERE i.id = ?1 AND i.excerpt_at = ?4\n${UPSERT}`,
  aux: `${INSERT}\nSELECT a.universe_id, 'aux', a.id, ${VALUES} FROM aux_items a WHERE a.id = ?1 AND a.page_at = ?4\n${UPSERT}`,
  coverage_feed: `${INSERT}\nSELECT i.universe_id, 'coverage', i.id, ${VALUES} FROM items i WHERE i.id = ?1 AND i.excerpt_status = 'feed'\n${UPSERT}`,
  aux_feed: `${INSERT}\nSELECT a.universe_id, 'aux', a.id, ${VALUES} FROM aux_items a WHERE a.id = ?1 AND a.excerpt_status = 'feed'\n${UPSERT}`,
});

// Cut record (CUT_MANIFEST): one doc_cuts row per kept document and excerpt, tied to the document row by
// (pipeline, item_id, sha); ON CONFLICT DO NOTHING. ?1 pipeline, ?2 item id, ?3 the document's sha, ?4 excerpt_sha,
// ?5 at, ?6 v, ?7 budget, ?8 chars_in, ?9 chars_out, ?10 anchored, ?11 tail_chars, ?12 tail_sections, ?13 sent_total,
// ?14 sent_kept, ?15 sent_long, ?16 figs_doc, ?17 figs_out, ?18 items_doc, ?19 items_out, ?20 cut_any, ?21 rebuilt, ?22 detail_json.
export const CUT_SQL = `INSERT INTO doc_cuts (universe_id, pipeline, item_id, doc_id, excerpt_sha, at, v, source_kind, budget, chars_in, chars_out, anchored,
  tail_chars, tail_sections, sent_total, sent_kept, sent_long, figs_doc, figs_out, items_doc, items_out, cut_any, rebuilt, detail_json)
SELECT d.universe_id, d.pipeline, d.item_id, d.id, ?4, ?5, ?6, d.source_kind, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22
  FROM doc_texts d WHERE d.pipeline = ?1 AND d.item_id = ?2 AND d.sha = ?3
ON CONFLICT (doc_id, excerpt_sha) DO NOTHING`;

const warned = new Set();
function warnOnce(stage, e) {
  try {
    if (warned.has(stage)) return;
    warned.add(stage);
    console.warn(`document store: ${stage} unavailable`, String(e?.message ?? e).slice(0, ERROR_MAX));
  } catch { /* never throws */ }
}

// The bound values of one stashed or feed entry ({ pipeline, item_id, at, status, excerpt, doc, feed }).
async function rowOf(e) {
  const t = docText(e.doc);
  const sql = DOC_SQL[`${e.pipeline}${e.feed ? "_feed" : ""}`];
  if (!sql) throw new Error(`unknown pipeline ${String(e.pipeline).slice(0, 20)}`);
  const excerptSha = typeof e.excerpt === "string" && e.excerpt ? await sha256Hex(e.excerpt) : null;
  const sha = await sha256Hex(t.full);
  return { sql, args: [e.item_id, t.kind, String(e.status), String(e.at), sha, t.full.length, t.chars, t.bytes, t.truncated, excerptSha,
    JSON.stringify(t.parts), t.body], sha, excerptSha, fullChars: t.full.length };
}

// Cut record (CUT_MANIFEST): the bound values of the entry's doc_cuts row, or null with the switch off, without an
// excerpt, or when the manifest throws (the document is then kept alone).
function cutOf(env, e, row) {
  if (!row.excerptSha || !cutManifestOn(env)) return null;
  try {
    const budget = [e.budget, e.cap].find((b) => Number.isInteger(b) && b > 0) ?? EXCERPT_CHARS;
    const m = cutManifest(e.doc, e.excerpt, { title: e.title ?? "", budget, full_chars: row.fullChars });
    return [e.pipeline, e.item_id, row.sha, row.excerptSha, String(e.at), m.v, m.budget, m.chars_in, m.chars_out, m.anchored, m.tail_chars, m.tail_sections,
      m.sent_total, m.sent_kept, m.sent_long, m.figs_doc, m.figs_out, m.items_doc, m.items_out, m.cut_any, m.rebuilt, m.detail_json];
  } catch (err) {
    warnOnce("cut record", err);
    return null;
  }
}

// Writes the given entries, one batch each, inside one timer race. Never throws.
// { kept, same (refused or already kept), failed, timed_out }.
export async function keepFetched(env, docs, now = Date.now(), { timeoutMs = KEEP_TIMER.ms } = {}) {
  const out = { kept: 0, same: 0, failed: 0, timed_out: 0 };
  try {
    if (!docStoreOn(env) || !env?.DB || !Array.isArray(docs) || !docs.length) return out;
    let timer;
    const work = (async () => {
      for (const e of docs) {
        if (out.timed_out) return;
        try {
          const row = await rowOf(e);
          const doc = env.DB.prepare(row.sql).bind(...row.args);
          const cut = cutOf(env, e, row); // cut record (CUT_MANIFEST): in the document's batch
          let r;
          if (!cut) [r] = await env.DB.batch([doc]);
          else {
            try { [r] = await env.DB.batch([doc, env.DB.prepare(CUT_SQL).bind(...cut)]); }
            catch (err) { warnOnce("cut record", err); [r] = await env.DB.batch([doc]); }
          }
          if (r?.meta?.changes > 0) out.kept++; else out.same++;
        } catch (err) {
          out.failed++;
          warnOnce("write", err);
        }
      }
    })();
    const timeout = new Promise((resolve) => { timer = setTimeout(() => { out.timed_out = 1; resolve(); }, timeoutMs); });
    try { await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
    return { ...out };
  } catch (e) {
    warnOnce("keep", e);
    return { ...out, failed: out.failed + 1 };
  }
}

// --- Feed keeper -----------------------------------------------------------------------------------
// Cut record: ingest builds a feed excerpt at the row's text class budget (text-class.js, loaded when used as
// enrich() does); 2,500 when that cannot be read. A budget changed since shows as rebuilt = 0.
async function feedBudgetOf(env) {
  try {
    const { textClass, visibleBudgets } = await import("./text-class.js");
    const budgets = visibleBudgets(env);
    return (row) => budgets[textClass(row)] ?? EXCERPT_CHARS;
  } catch {
    return () => EXCERPT_CHARS;
  }
}
async function feedKeeper(env, pipeline, at, opts) {
  const table = pipeline === "aux" ? "aux_items" : "items";
  const key = FEED_CURSOR[pipeline];
  const out = { scanned: 0, feed: 0, kept: 0 };
  try {
    const cursor = Number((await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first())?.value) || 0;
    const page = (await env.DB.prepare(`SELECT id, excerpt_status FROM ${table} WHERE id > ?1 ORDER BY id LIMIT ${FEED_PAGE}`).bind(cursor).all()).results || [];
    out.scanned = page.length;
    if (!page.length) return out;
    const feeds = page.filter((r) => r.excerpt_status === "feed").map((r) => Number(r.id));
    const take = feeds.slice(0, FEED_PER_TICK);
    // More feed rows than one tick keeps: the cursor stops at the last one kept.
    const next = feeds.length > FEED_PER_TICK ? take[take.length - 1] : Number(page[page.length - 1].id);
    if (take.length) {
      out.feed = take.length;
      const rows = (await env.DB.prepare(`SELECT id, nm_rowid, excerpt, title, source_key, url FROM ${table} WHERE id IN (${take.map((_, k) => `?${k + 1}`).join(", ")}) AND excerpt_status = 'feed'`)
        .bind(...take).all()).results || [];
      const rowids = [...new Set(rows.map((r) => Number(r.nm_rowid)).filter(Number.isSafeInteger))];
      const bodies = new Map();
      if (rowids.length) {
        const found = (await env.NEWS.prepare(`SELECT rowid AS nm_rowid, body FROM items WHERE rowid IN (${rowids.map((_, k) => `?${k + 1}`).join(", ")})`)
          .bind(...rowids).all()).results || [];
        for (const r of found) bodies.set(Number(r.nm_rowid), r.body);
      }
      const docs = [];
      const budgetOf = cutManifestOn(env) ? await feedBudgetOf(env) : () => null; // cut record: the budget ingest built the excerpt with
      for (const r of rows) {
        const body = bodies.get(Number(r.nm_rowid));
        if (typeof body !== "string" || !body.trim()) continue;
        docs.push({ pipeline, item_id: Number(r.id), at, status: "feed", excerpt: r.excerpt, feed: true, doc: { kind: "feed", text: body },
          title: r.title ?? null, budget: budgetOf(r) });
      }
      const k = await keepFetched(env, docs, at, opts);
      out.kept = k.kept;
      // A write that failed or ran out of time: the cursor stays, and the next tick tries the page again.
      if (k.failed || k.timed_out) return { ...out, held: 1 };
    }
    await env.DB.prepare("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(next)).run();
    return out;
  } catch (e) {
    warnOnce(`feed keeper (${pipeline})`, e);
    return { ...out, error: 1 };
  }
}

// The cron stage (text-stages.js): this isolate's stashed reads under the tick's budget, then the feed
// texts of each pipeline, all inside one KEEP_TIMER race (opts.timeoutMs for tests). Returns counts.
export async function docStoreTick(env, { now = Date.now(), timeoutMs = KEEP_TIMER.ms } = {}) {
  if (!docStoreOn(env)) return { off: true };
  const t = Number(now);
  const at = nowIso(Number.isFinite(t) ? t : Date.now());
  const end = Date.now() + timeoutMs;
  const left = () => Math.max(0, end - Date.now());
  const out = {};
  let timer;
  const work = (async () => {
    const q = takeKept({ docs: KEEP_PER_TICK, chars: KEEP_CHARS_PER_TICK });
    out.reads = { taken: q.docs.length, dropped: q.dropped, waiting: q.left, ...await keepFetched(env, q.docs, at, { timeoutMs: left() }) };
    for (const p of PIPELINES) {
      if (out.timed_out) return;
      out[`feed_${p}`] = await feedKeeper(env, p, at, { timeoutMs: left() });
    }
  })();
  const timeout = new Promise((resolve) => { timer = setTimeout(() => { out.timed_out = 1; resolve(); }, timeoutMs); });
  try { await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
  return { ...out };
}

// --- Route -----------------------------------------------------------------------------------------
export const ROUTE_SQL = `SELECT d.id AS doc_id, d.source_kind, d.status, d.fetched_at, d.full_chars, d.chars, d.bytes, d.truncated,
       substr(d.sha, 1, 12) AS sha12, substr(d.excerpt_sha, 1, 12) AS excerpt12, d.parts_json
  FROM doc_texts d WHERE d.pipeline = ?1 AND d.item_id = ?2 AND d.universe_id = ?3 ORDER BY d.id DESC LIMIT ${ROUTE_MAX + 1}`;
const ITEM_SQL = { coverage: "SELECT id FROM items WHERE id = ?1 AND universe_id = ?2", aux: "SELECT id FROM aux_items WHERE id = ?1 AND universe_id = ?2" };
export const DOC_BAD_QUERY = "kind must be coverage or aux, item_id an integer";
const parseParts = (s) => { try { return JSON.parse(s); } catch { return null; } };

// GET /v1/admin/doc?kind=coverage|aux&item_id=N: the item's stored documents, newest first, metadata
// only (never the text). 400 with no statement for a bad query; 404 for an item unknown in the
// caller's universe.
export async function docRoute(env, url, { who } = {}) {
  const kind = url.searchParams.get("kind");
  const raw = url.searchParams.get("item_id");
  if (!PIPELINES.includes(kind) || typeof raw !== "string" || !/^\d{1,12}$/.test(raw)) return json({ error: DOC_BAD_QUERY }, 400);
  const id = Number(raw);
  const universe = ledgerUniverse(who);
  try {
    if (!await env.DB.prepare(ITEM_SQL[kind]).bind(id, universe).first()) return json({ error: "unknown item" }, 404);
    const rows = (await env.DB.prepare(ROUTE_SQL).bind(kind, id, universe).all()).results || [];
    const docs = rows.slice(0, ROUTE_MAX).map((r) => ({ doc_id: r.doc_id, source_kind: r.source_kind, status: r.status, fetched_at: r.fetched_at,
      full_chars: r.full_chars, chars: r.chars, bytes: r.bytes, truncated: r.truncated, sha12: r.sha12, excerpt12: r.excerpt12 ?? null, parts: parseParts(r.parts_json) }));
    return json({ kind, item_id: id, docs, more: rows.length > ROUTE_MAX });
  } catch (e) {
    console.error("document route failed", e?.name);
    return json({ error: "document store unavailable" }, 500);
  }
}
