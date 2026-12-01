// The cut object on claimed items (CLAIM_CUT, doc-windows.js): for each served item, zenith-core's own
// numbers on how much of the stored source document its excerpt shows and what it left out, from the
// document store (doc_texts) and its cut record (doc_cuts). Numbers only: every value is an integer, a
// fixed enum or a pattern-checked filing item number; no source text, heading or title enters it.
//
// attachCut(env, pipeline, items, { now }) never throws and never holds, rejects or drops an item. It runs
// only when the switch scopes the pipeline, inside one CUT_TIMER race; on a timeout or any error every item
// gets { status: "unavailable" }. All or nothing: the keys are set only after both reads finish, each as the
// item's last key. The claim's text budget (max_chars) is applied before this runs, so the same items are
// served with the switch on or off.
//   ok           the item's served excerpt has a cut row: the document's and the cut's numbers
//   doc_only     no cut row for this excerpt, but a stored document of the item (the newest)
//   none         no stored document
//   unavailable  the lookup failed or ran out of time
import { sha256Hex } from "./ledger.js";
import { ledgerUniverse } from "./grade-current.js";
import { cutOn, moreOn, windowCount } from "./doc-windows.js";

export { cutOn };
export const CUT_TIMER = { ms: 1_000 };
export const ITEMS_OUT_MAX = 8;
const ITEM_NO = /^\d{1,2}(?:\.\d{1,2})?[A-Z]?$/;
const KINDS = ["page", "sec", "pdf", "fedreg", "feed"];

// ?1 JSON array of excerpt hashes, ?2 pipeline, ?3 universe, ?4 JSON array of the claimed item ids. CROSS JOIN
// keeps the order: doc_cuts by its item index (pipeline, item_id), so only the claimed items' own cut rows are
// read however many other items share an excerpt, then doc_texts by primary key; the columns read stop before
// body. The unary plus on the excerpt term keeps the planner off doc_cuts_excerpt, whose rows grow with every
// item that repeats an excerpt.
export const CUT_ROWS_SQL = `SELECT k.id AS cut_id, k.item_id, k.excerpt_sha, k.doc_id, k.source_kind, k.chars_in, k.anchored, k.tail_sections, k.sent_long, k.figs_out,
       k.rebuilt, json_extract(k.detail_json, '$.items.out') AS items_out_list, d.chars, d.full_chars, d.truncated, d.parts_json
  FROM doc_cuts k CROSS JOIN doc_texts d ON d.id = k.doc_id
 WHERE k.pipeline = ?2 AND k.item_id IN (SELECT value FROM json_each(?4)) AND +k.excerpt_sha IN (SELECT value FROM json_each(?1))
   AND d.universe_id = ?3
 ORDER BY k.id DESC LIMIT 240`;
// ?1 pipeline, ?2 JSON array of item ids, ?3 universe: the documents of the items with no cut row of their own.
export const DOC_ROWS_SQL = `SELECT d.id AS doc_id, d.item_id, d.source_kind, d.chars, d.full_chars, d.truncated, d.parts_json
  FROM doc_texts d WHERE d.pipeline = ?1 AND d.item_id IN (SELECT value FROM json_each(?2)) AND d.universe_id = ?3
 ORDER BY d.id DESC LIMIT 240`;

const int = (v) => { const n = Number(v); return v !== null && v !== "" && Number.isSafeInteger(n) ? n : null; };
const flag = (v) => { const n = int(v); return n === 0 || n === 1 ? n : null; };
const kindOf = (v) => (KINDS.includes(v) ? v : null);
const idOf = (v) => { const n = int(v); return n !== null && n > 0 ? n : null; };

// The filing item numbers left out, each matching ITEM_NO, at most ITEMS_OUT_MAX.
function itemsOut(text) {
  let list;
  try { list = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list) {
    if (out.length >= ITEMS_OUT_MAX) break;
    if (typeof v === "string" && v.length <= 8 && ITEM_NO.test(v)) out.push(v);
  }
  return out;
}

function docFields(row) {
  const kind = kindOf(row.source_kind);
  return { doc: int(row.doc_id), kind, stored: int(row.chars), full: int(row.full_chars), truncated: flag(row.truncated),
    windows: windowCount(int(row.chars) ?? 0, row.parts_json, kind) };
}

// Map of item index -> cut object, computed without touching the items.
async function lookup(env, pipeline, items) {
  const db = env.DB;
  const universe = ledgerUniverse();
  const more = moreOn(env, pipeline) ? 1 : 0;
  const keys = [];
  for (const it of items) {
    const excerpt = it?.excerpt;
    keys.push({ id: idOf(it?.item_id), shown: typeof excerpt === "string" && excerpt ? excerpt.length : 0,
      sha: typeof excerpt === "string" && excerpt ? await sha256Hex(excerpt) : null });
  }
  const keyed = keys.filter((k) => k.id !== null && k.sha);
  const shas = [...new Set(keyed.map((k) => k.sha))];
  const cutIds = [...new Set(keyed.map((k) => k.id))];
  const cutRows = keyed.length
    ? (await db.prepare(CUT_ROWS_SQL).bind(JSON.stringify(shas), pipeline, universe, JSON.stringify(cutIds)).all()).results || []
    : [];
  const out = new Map();
  const need = [];
  keys.forEach((k, i) => {
    const row = k.id !== null && k.sha ? cutRows.find((r) => int(r.item_id) === k.id && r.excerpt_sha === k.sha) : null;
    if (row) {
      const d = docFields(row);
      out.set(i, { status: "ok", doc: d.doc, kind: d.kind, anchored: flag(row.anchored), shown: k.shown, read: int(row.chars_in), stored: d.stored,
        full: d.full, truncated: d.truncated, figs_out: int(row.figs_out), items_out: itemsOut(row.items_out_list), long: int(row.sent_long),
        tail: int(row.tail_sections), rebuilt: flag(row.rebuilt), windows: d.windows, more });
    } else if (k.id !== null) {
      need.push(i);
    } else {
      out.set(i, { status: "none" });
    }
  });
  const ids = [...new Set(need.map((i) => keys[i].id))];
  const docRows = ids.length
    ? (await db.prepare(DOC_ROWS_SQL).bind(pipeline, JSON.stringify(ids), universe).all()).results || []
    : [];
  for (const i of need) {
    const row = docRows.find((r) => int(r.item_id) === keys[i].id);
    if (!row) { out.set(i, { status: "none" }); continue; }
    const d = docFields(row);
    out.set(i, { status: "doc_only", doc: d.doc, kind: d.kind, stored: d.stored, full: d.full, truncated: d.truncated, windows: d.windows, more });
  }
  return out;
}

// Sets `cut` as the last key of every item. Never throws.
export async function attachCut(env, pipeline, items, { now } = {}) { // eslint-disable-line no-unused-vars
  try {
    if (!cutOn(env, pipeline) || !Array.isArray(items) || !items.length) return;
    let timer, result = null;
    const work = (async () => {
      try { result = await lookup(env, pipeline, items); } catch { result = null; }
    })();
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, CUT_TIMER.ms); });
    try { await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
    const found = result; // a lookup that finishes after the race is never read
    items.forEach((it, i) => {
      if (!it || typeof it !== "object") return;
      delete it.cut;
      it.cut = found?.get(i) ?? { status: "unavailable" };
    });
  } catch {
    // Never throws: a failure here leaves the items as they were served.
  }
}
