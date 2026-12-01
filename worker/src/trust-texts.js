// Trust texts: for each stored grade, every text the pipeline fetched or served for its item, with who
// produced it (trust), what it is (kind), its hash, its segments (text-segments.js) and whether the grader
// was shown it (seen). The quote checker reads these; nothing here judges a quote. Read-only and never
// throws: a statement that fails makes that part unavailable, never a guess.
//   trust    worker: the served title and excerpt, stored documents (doc_texts), and the current title and
//            excerpt of an item with no served stamp; computed: the served autonomy block (Worker-made,
//            never verifies a quote). Text the grader wrote or browsed is never loaded.
//   stamp    the served stamp is read by (pipeline, claim_id, item_id) in claim_inputs, else the newest
//            stamp of the run, else through grade_stamps (backfill): grade_stamps is written after the
//            response, concurrently with any checker that runs then. Every text taken from a stamp carries
//            its tier; only a served stamp's texts are seen (a probable stamp is a later reconstruction).
//   docs     the newest 2 of an item fetched at or before the grade (or linked to its served excerpt),
//            at most 120,000 characters an item; a complete body must hash to its sha. Each carries
//            seen_ranges: the intervals its served excerpt shows (excerptCover).
//   caps     at most 120 grades a call (the rest over_budget), maxChars of text bodies a call (the
//            remaining grades over_budget); every json_each payload under 60,000 bytes.
//   route    GET /v1/admin/trust?kind=coverage|aux&grade_id=N (admin only): classes, counts and short
//            hashes of one grade's texts, never a body or any text.
import { json } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { ledgerUniverse } from "./grade-current.js";
import { excerptSegments, docSegments, excerptCover, lineSegments, wholeSegment } from "./text-segments.js";

export const PIPELINES = ["coverage", "aux"];
export const GRADES_MAX = 120;
export const DOCS_PER_ITEM = 2;
export const DOC_CHARS_PER_ITEM = 120_000;
export const MAX_CHARS = 1_500_000;
const JSON_BYTES = 60_000;
const DOC_ITEMS_PER_READ = 20;
const DOC_ROWS = 60;
const SHA_RE = /^[0-9a-f]{64}$/;

// 1a. The served stamp of each item of one (claim_id, run_id) group: by claim id, else the newest of the run.
export const STAMP_CLAIM_SQL = `SELECT c.id AS input_id, c.item_id, c.text_sha, c.meta_json, c.at AS served_at, c.excerpt_status FROM claim_inputs c WHERE c.id IN (SELECT COALESCE((SELECT x.id FROM claim_inputs x WHERE x.pipeline = ?1 AND x.kind = 'claim' AND x.claim_id = ?2 AND x.item_id = j.value), (SELECT MAX(x.id) FROM claim_inputs x WHERE x.pipeline = ?1 AND x.kind = 'claim' AND x.run_id = ?3 AND x.item_id = j.value)) FROM json_each(?4) j) LIMIT 200`;
// 1b. The grades 1a left without a stamp: through grade_stamps (probable stamps included, with their tier).
export const STAMP_GRADE_SQL = `SELECT s.grade_id, s.item_id, s.claim_id, s.run_id, c.id AS input_id, c.tier, c.text_sha, c.meta_json, c.at AS served_at, c.excerpt_status FROM grade_stamps s LEFT JOIN claim_inputs c ON c.id = s.input_id WHERE s.pipeline = ?1 AND s.grade_id IN (SELECT value FROM json_each(?2)) LIMIT 200`;
// 2. The served excerpt and autonomy texts.
export const TEXTS_SQL = `SELECT sha, kind, body FROM ledger_texts WHERE sha IN (SELECT value FROM json_each(?1)) LIMIT 400`;
// 3. Which documents a served excerpt was cut from (+pipeline keeps the plan on doc_cuts_excerpt, not every cut row of the pipeline).
export const LINKS_SQL = `SELECT doc_id, excerpt_sha FROM doc_cuts WHERE excerpt_sha IN (SELECT value FROM json_each(?1)) AND +pipeline = ?2 LIMIT 400`;
// 4. The items' stored documents, newest first.
export const DOCS_SQL = `SELECT id, item_id, source_kind, fetched_at, sha, excerpt_sha, chars, truncated, parts_json, body FROM doc_texts WHERE pipeline = ?1 AND item_id IN (SELECT value FROM json_each(?2)) AND universe_id = ?3 ORDER BY id DESC LIMIT ${DOC_ROWS}`;
// 6. No stamp: the item's current title and excerpt (aux also its stored page text).
export const CURRENT_SQL = {
  coverage: "SELECT id, url, excerpt, excerpt_status, title FROM items WHERE id IN (SELECT value FROM json_each(?1)) AND universe_id = ?2 LIMIT 200",
  aux: "SELECT id, url, excerpt, excerpt_status, title, page_excerpt FROM aux_items WHERE id IN (SELECT value FROM json_each(?1)) AND universe_id = ?2 LIMIT 200",
};

// Splits values into lists whose JSON stays under JSON_BYTES.
function chunks(values) {
  const out = [];
  let cur = [], bytes = 2;
  for (const v of values) {
    const n = JSON.stringify(v).length + 1;
    if (cur.length && bytes + n > JSON_BYTES) { out.push(cur); cur = []; bytes = 2; }
    cur.push(v); bytes += n;
  }
  if (cur.length) out.push(cur);
  return out;
}
async function all(db, sql, ...args) {
  return (await db.prepare(sql).bind(...args).all())?.results || [];
}
const safeInt = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const idText = (v) => (typeof v === "string" && v ? v : null);
const parseMeta = (s) => { try { const m = JSON.parse(s); return m && typeof m === "object" && !Array.isArray(m) ? m : {}; } catch { return {}; } };
const shaOf = (v) => (typeof v === "string" && SHA_RE.test(v) ? v : null);

// The longest prefix of at most n UTF-16 units that does not split a surrogate pair.
function prefix(s, n) {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}
const clip = (ranges, n) => ranges.map(([a, b]) => [a, Math.min(b, n)]).filter(([a, b]) => a < n && b > a);

async function text(trust, kind, ref, at, seen, body, segments, extra = {}) {
  return { trust, kind, ref, sha: await sha256Hex(body), chars: body.length, at: at ?? null, seen: seen ? 1 : 0, body, segments, ...extra };
}

// loadTrustSets(db, { pipeline, universe, grades: [{ grade_id, item_id, graded_at, claim_id, run_id }], maxChars })
// → Map grade_id → { grade_id, status, texts }. status: ok | partial | none | unavailable | over_budget.
export async function loadTrustSets(db, { pipeline, universe, grades = [], maxChars = MAX_CHARS } = {}) {
  const out = new Map();
  const list = Array.isArray(grades) ? grades : [];
  const answer = (g, status, texts = []) => out.set(g?.grade_id, { grade_id: g?.grade_id ?? null, status, texts });
  let warned = false;
  const warn = (e) => { // one line a call: a fixed tag and the error's name, never its message
    if (warned) return;
    warned = true;
    console.warn("trust texts unavailable", e?.name || "Error");
  };
  try {
    if (!PIPELINES.includes(pipeline) || typeof universe !== "string" || !universe) {
      for (const g of list) answer(g, "unavailable");
      return out;
    }
    const work = [];
    list.forEach((g, k) => {
      if (k >= GRADES_MAX) return answer(g, "over_budget");
      const grade_id = safeInt(g?.grade_id), item_id = safeInt(g?.item_id);
      if (grade_id == null || item_id == null || typeof g?.graded_at !== "string") return answer(g, "unavailable");
      work.push({ g, grade_id, item_id, graded_at: g.graded_at, claim_id: idText(g.claim_id), run_id: idText(g.run_id),
        stamp: null, stampErr: false });
    });
    if (!work.length) return out;

    // 1a: by claim id, else the newest of the run, per (claim_id, run_id) group.
    const groups = new Map();
    for (const w of work) {
      if (w.claim_id == null && w.run_id == null) continue;
      const key = JSON.stringify([w.claim_id, w.run_id]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    }
    for (const ws of groups.values()) {
      const { claim_id, run_id } = ws[0];
      try {
        const byItem = new Map();
        for (const ids of chunks([...new Set(ws.map((w) => w.item_id))])) {
          for (const r of await all(db, STAMP_CLAIM_SQL, pipeline, claim_id, run_id, JSON.stringify(ids))) byItem.set(r.item_id, r);
        }
        // 1a reads kind 'claim' rows only, whose tier is always 'served'.
        for (const w of ws) { const r = byItem.get(w.item_id); w.stamp = r ? { ...r, tier: "served" } : null; }
      } catch (e) {
        for (const w of ws) w.stampErr = true;
        warn(e);
      }
    }
    // 1b: through grade_stamps for the rest.
    const rest = work.filter((w) => !w.stamp && !w.stampErr);
    if (rest.length) {
      try {
        const byGrade = new Map();
        for (const ids of chunks([...new Set(rest.map((w) => w.grade_id))])) {
          for (const r of await all(db, STAMP_GRADE_SQL, pipeline, JSON.stringify(ids))) byGrade.set(r.grade_id, r);
        }
        for (const w of rest) {
          const r = byGrade.get(w.grade_id);
          w.stamp = r && r.input_id != null && r.item_id === w.item_id ? r : null;
        }
      } catch (e) {
        for (const w of rest) w.stampErr = true;
        warn(e);
      }
    }
    const live = work.filter((w) => !w.stampErr);
    for (const w of live) {
      if (!w.stamp) continue;
      const meta = parseMeta(w.stamp.meta_json);
      w.meta = meta;
      w.excerptSha = shaOf(w.stamp.text_sha);
      w.autonomySha = shaOf(meta.autonomy_lines?.$text);
      w.cutDoc = safeInt(meta.cut?.doc);
    }

    // 2: served excerpt and autonomy bodies, kept only when they hash to their key.
    const bySha = new Map();
    let textsErr = false;
    const shas = [...new Set(live.flatMap((w) => [w.excerptSha, w.autonomySha]).filter(Boolean))];
    try {
      for (const list2 of chunks(shas)) {
        for (const r of await all(db, TEXTS_SQL, JSON.stringify(list2))) {
          if (typeof r.body === "string" && await sha256Hex(r.body) === r.sha) bySha.set(r.sha, r.body);
        }
      }
    } catch (e) { textsErr = true; warn(e); }

    // 3: documents linked to a served excerpt.
    const links = new Map(); // excerpt sha → Set of doc ids
    let linksErr = false;
    const exShas = [...new Set(live.map((w) => w.excerptSha).filter(Boolean))];
    try {
      for (const list3 of chunks(exShas)) {
        for (const r of await all(db, LINKS_SQL, JSON.stringify(list3), pipeline)) {
          if (!links.has(r.excerpt_sha)) links.set(r.excerpt_sha, new Set());
          links.get(r.excerpt_sha).add(r.doc_id);
        }
      }
    } catch (e) { linksErr = true; warn(e); }

    // 4: stored documents of the items, newest first.
    const docsByItem = new Map();
    let docsErr = false;
    const itemIds = [...new Set(live.map((w) => w.item_id))];
    try {
      const add = (r) => {
        if (!docsByItem.has(r.item_id)) docsByItem.set(r.item_id, new Map());
        docsByItem.get(r.item_id).set(r.id, r);
      };
      for (let k = 0; k < itemIds.length; k += DOC_ITEMS_PER_READ) {
        const ids = itemIds.slice(k, k + DOC_ITEMS_PER_READ);
        const rows = await all(db, DOCS_SQL, pipeline, JSON.stringify(ids), universe);
        if (rows.length < DOC_ROWS) { rows.forEach(add); continue; }
        // The read hit its row cap: read each item on its own, so no item loses its newest documents.
        for (const id of ids) (await all(db, DOCS_SQL, pipeline, JSON.stringify([id]), universe)).forEach(add);
      }
    } catch (e) { docsErr = true; warn(e); }
    const docOk = new Map(); // doc id → body hash verified (or not checkable: truncated)
    const checkDoc = async (d) => {
      if (!docOk.has(d.id)) docOk.set(d.id, typeof d.body === "string" && (Number(d.truncated) === 1 || await sha256Hex(d.body) === d.sha));
      return docOk.get(d.id);
    };

    // 6: current texts of the items with no stamp (and the title of a stamp that holds none).
    const current = new Map();
    let currentErr = false;
    const needCurrent = [...new Set(live.filter((w) => !w.stamp || typeof w.meta?.title !== "string").map((w) => w.item_id))];
    try {
      for (const ids of chunks(needCurrent)) {
        for (const r of await all(db, CURRENT_SQL[pipeline], JSON.stringify(ids), universe)) current.set(r.id, r);
      }
    } catch (e) { currentErr = true; warn(e); }

    // Assemble, in the order the grades came; past maxChars the remaining grades are over_budget.
    let used = 0, spent = false;
    for (const w of work) {
      if (w.stampErr) { answer(w.g, "unavailable"); continue; }
      if (spent) { answer(w.g, "over_budget"); continue; }
      const texts = [];
      let degraded = false;
      const s = w.stamp;
      // Only a served stamp's texts were shown to the grader; a probable stamp's keep their tier, unseen.
      const shown = s?.tier === "served" ? 1 : 0;
      const tierOf = s ? { tier: typeof s.tier === "string" ? s.tier : null } : {};
      const cur = current.get(w.item_id);
      const url = typeof w.meta?.url === "string" ? w.meta.url : cur?.url ?? null;
      const status = s ? (s.excerpt_status ?? w.meta?.excerpt_status ?? null) : cur?.excerpt_status ?? null;
      const docs = [...(docsByItem.get(w.item_id)?.values() || [])].sort((a, b) => b.id - a.id);
      const linked = new Set([...(w.excerptSha ? links.get(w.excerptSha) || [] : []), ...(w.cutDoc != null ? [w.cutDoc] : [])]);
      const kind = docs.find((d) => linked.has(d.id))?.source_kind ?? null;

      // Title.
      if (s && typeof w.meta?.title === "string" && w.meta.title) {
        texts.push(await text("worker", "title", { input_id: s.input_id }, s.served_at, shown, w.meta.title, wholeSegment(w.meta.title), tierOf));
      } else if (typeof cur?.title === "string" && cur.title) {
        texts.push(await text("worker", "title", { item_id: w.item_id }, null, 0, cur.title, wholeSegment(cur.title)));
      } else if (currentErr) degraded = true;

      // Served excerpt.
      let served = null;
      if (s && w.excerptSha) {
        served = bySha.get(w.excerptSha) ?? null;
        if (served != null) {
          texts.push(await text("worker", "excerpt", { input_id: s.input_id }, s.served_at, shown, served, excerptSegments(served, { status, kind, url }), tierOf));
        } else degraded = true;
      }
      if (s && w.excerptSha && linksErr) degraded = true;

      // Stored documents: fetched at or before the grade, or linked to the served excerpt; newest 2, 120,000 chars.
      if (docsErr) degraded = true;
      let n = 0, room = DOC_CHARS_PER_ITEM;
      for (const d of docs) {
        if (n >= DOCS_PER_ITEM || room <= 0) break;
        // A link counts only for a served stamp: a probable stamp was rebuilt after the grade, so its links can name later fetches.
        if (!((shown && linked.has(d.id)) || (typeof d.fetched_at === "string" && d.fetched_at <= w.graded_at))) continue;
        if (!await checkDoc(d)) { degraded = true; continue; }
        const body = prefix(d.body, room);
        const opts = { source_kind: d.source_kind, parts_json: d.parts_json };
        const cover = served != null && shown ? excerptCover(d.body, served, { status, kind: d.source_kind, url }) : [];
        const extra = { seen_ranges: clip(cover, body.length) };
        if (body.length < d.body.length) extra.clipped = 1;
        texts.push(await text("worker", "doc", { doc_id: d.id }, d.fetched_at, 0, body, clip(docSegments(d.body, opts), body.length), extra));
        n++; room -= body.length;
      }

      // No stamp: the current excerpt (and aux page text), never shown as served.
      if (!s) {
        if (currentErr) degraded = true;
        for (const field of ["excerpt", "page_excerpt"]) {
          const v = cur?.[field];
          if (typeof v === "string" && v && !texts.some((t) => t.kind === "excerpt_now" && t.body === v)) {
            texts.push(await text("worker", "excerpt_now", { item_id: w.item_id }, null, 0, v, excerptSegments(v, { status, kind, url })));
          }
        }
      }

      // The served autonomy block: Worker-made, never verifies a quote.
      if (s && w.autonomySha) {
        const v = bySha.get(w.autonomySha);
        if (v != null) texts.push(await text("computed", "autonomy", { input_id: s.input_id }, s.served_at, shown, v, lineSegments(v), tierOf));
        else degraded = true;
      }
      if (textsErr && s && (w.excerptSha || w.autonomySha)) degraded = true;

      const chars = texts.reduce((a, t) => a + t.chars, 0);
      if (used + chars > maxChars) { spent = true; answer(w.g, "over_budget"); continue; }
      used += chars;
      answer(w.g, texts.length ? (degraded ? "partial" : "ok") : (degraded ? "unavailable" : "none"), texts);
    }
    return out;
  } catch (e) {
    warn(e);
    for (const g of list) if (!out.has(g?.grade_id)) answer(g, "unavailable");
    return out;
  }
}

// --- Admin route ---------------------------------------------------------------------------------
const GRADE_SQL = {
  coverage: `SELECT g.id AS grade_id, g.item_id, g.graded_at, s.claim_id, COALESCE(s.run_id, g.run_id) AS run_id FROM grades g JOIN items i ON i.id = g.item_id
  LEFT JOIN grade_stamps s ON s.pipeline = 'coverage' AND s.grade_id = g.id WHERE g.id = ?1 AND i.universe_id = ?2`,
  aux: `SELECT g.id AS grade_id, g.item_id, g.graded_at, s.claim_id, COALESCE(s.run_id, g.run_id) AS run_id FROM aux_grades g JOIN aux_items i ON i.id = g.item_id
  LEFT JOIN grade_stamps s ON s.pipeline = 'aux' AND s.grade_id = g.id WHERE g.id = ?1 AND i.universe_id = ?2`,
};
export const TRUST_BAD_QUERY = "kind must be coverage or aux, grade_id an integer";

// GET /v1/admin/trust?kind=coverage|aux&grade_id=N: one grade's texts as classes, counts and short hashes.
export async function trustRoute(env, url, { who } = {}) {
  const kind = url.searchParams.get("kind");
  const raw = url.searchParams.get("grade_id");
  if (!PIPELINES.includes(kind) || typeof raw !== "string" || !/^\d{1,12}$/.test(raw)) return json({ error: TRUST_BAD_QUERY }, 400);
  const id = Number(raw);
  const universe = ledgerUniverse(who);
  try {
    const g = await env.DB.prepare(GRADE_SQL[kind]).bind(id, universe).first();
    if (!g) return json({ error: "unknown grade" }, 404);
    const set = (await loadTrustSets(env.DB, { pipeline: kind, universe, grades: [g] })).get(g.grade_id) || { status: "unavailable", texts: [] };
    return json({ kind, grade_id: id, status: set.status, texts: set.texts.map((t) => ({ trust: t.trust, kind: t.kind, ref: t.ref,
      sha12: t.sha.slice(0, 12), chars: t.chars, at: t.at, seen: t.seen, segments: t.segments.length })) });
  } catch (e) {
    console.error("trust route failed", e?.name || "Error");
    return json({ error: "trust texts unavailable" }, 500);
  }
}
