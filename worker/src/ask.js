// The Ask tab (switch ASK, ask-mode.js; tables ask_requests and ask_events, migrations 0061 and 0062): the look-up, the added
// article, the settling and the reads. The tab's form is ask-send.js and its later changes are ask-change.js; both stand on
// this module. One request is one row with one number, and kind is the furthest step it reached:
//   find   "Did you find this?": an answer at once, with no Claude run: graded, waiting, filtered (Zenith read it and left
//          it out) or not_collected. See lookUp.
//   miss   "Add it": the article becomes an ordinary pending row, graded like any other. See addArticle.
//   grade  "Ask Zenith to grade it again": the graded row goes back to pending and keeps its grade meanwhile. See gradeAgain.
//   list   a company the analyst wants on their list, kept as queued for a person.
// settleAsk (called by each auxiliary ingest) closes the requests whose grade has landed or failed, and moves an added article
// the auxiliary grader calls a covered company's to that company's Coverage page, once.
//
// An added article:
//   - its nm_rowid is minus the request's id. Every negative nm_rowid belongs to this module; a collected row's is positive.
//   - its source_key is ask_added, it skips the age and name gates, and it carries no story key, URL key or story_of, so the
//     same story collected later is graded as it would have been and never held as a copy of it.
//   - excerpt_status is set at once (readStatus), so the page readers, which follow redirects without the checks
//     of safe-fetch.js, never fetch a typed link.
//   - on Auxiliary it borrows a place in the list (order_rowid; dup-fold.js auxPlaceSql).
// news-monitor-db is read only (NEWS: SELECT). why and want_score never reach the grader before the article has its grade, so
// that grade stays independent; what they do afterwards is ask-file.js and ask-examples.js.
// What was pasted is in ask_requests and ask_texts alone: no log line, audit row or ask_events row holds it.
import AUX from "./aux-sources.json";
import { json, nowIso, audit, universeOf, isSecItem, isHttpUrl, MAX_ATTEMPTS } from "./lib.js";
import { canonUrl, normTitle, titleKeyable } from "./story.js";
import { normalizeName } from "./entity-names.js";
import { sha256Hex } from "./ledger.js";
import { htmlToText, excerptInfo, firstHeading, isBlockPage, parsePdf, MIN_BODY_CHARS } from "./excerpt.js";
import { pagePublished } from "./lane-metrics.js";
import { keepFetched } from "./doc-store.js";
import { pasteHopProblem, sitePage } from "./earnings-net.js";
import { SA_HOST } from "./earnings-sources.js";
import { copyId } from "./copy-guard.js";
import { CLOSED, safeFetch } from "./safe-fetch.js";
import { FORMS, NEWS_FORM_ROWS, cleanUrl, formsOf, noFragment, urlOf } from "./page-address.js";
import { unopened } from "./closed-address.js";
import { HEADLINE_ONLY, PASTED_ONLY, urlClosed } from "./no-open.js";
import { isOfficialRecord, isRegisterSource, OFFICIAL_HOST_RE } from "./records.js";
import { onList } from "./source-lists.js";
import { andLive, labelRemoveOn } from "./label-live.js";
import { addLines } from "./current-lines.js"; // CARD_LINES
import { ownerGradesOn } from "./owner-grades.js";
import { askOn, ASK_KINDS, ASK_MAX } from "./ask-mode.js";
import { gradeInForce, isNoise, rulesFollow, searchesOf, unfileOn } from "./ask-article.js";
import { learnedOf, speaker } from "./ask-learned.js";
import { followPage } from "./ask-follow.js";
import { LINKS_MAX, addressTitle } from "./ask-message.js";
import { readPaste, squash } from "./ask-paste.js";
export { bareLink, readPaste, squash } from "./ask-paste.js";
export { NEWS_FORM_ROWS, cleanUrl, unopened };

export { askOn };
export const ASK_SOURCE = "ask_added";
export const HEADLINE_DAYS = 30; // how far back a headline is looked up
const HEADLINE_ROWS = 200;
const LIKE_BYTES = 50; // D1 refuses a longer LIKE pattern
const HEAD_CHARS = 300_000; // where a page states its title, address and date
const REPEAT_MS = 20_000; // the same text sent again this soon is a double tap
const RECENT = 20;
const LIST_MAX = 500;
const SETTLE_MAX = 200;
const DAY_MS = 86_400_000;
const REVIEW_KINDS = new Set(["list"]);

// A request's number, as GET /v1/ask gives it: z-R3 on the main Zenith, a00-R3 on copy a00. A private copy has its id in
// COPY_ID.
export function requestNumber(env, id) {
  return `${String(env?.COPY_ID ?? "").trim() || "z"}-R${Number(id)}`;
}
// The number its own reader sees, on the pages and in the form's answer: a copy's analyst has one Zenith, so R3 is enough.
export const shownNumber = (env, id) => (String(env?.COPY_ID ?? "").trim() ? `R${Number(id)}` : requestNumber(env, id));

// --- Addresses and headlines ------------------------------------------------------------------------
// On a government site the fragment can be the record itself (one vote of a matter), so there it is part of the key.
export const keyOf = async (clean) => `u:${(await sha256Hex(OFFICIAL_HOST_RE.test(clean.split(/[/?#]/)[0]) ? clean : noFragment(clean))).slice(0, 16)}`;

// A headline story.js would key: 12 characters, 3 words, not the name of a kind of notice.
export const headlineOk = (t) => titleKeyable({ source_key: ASK_SOURCE, title: t });

// The forms of a headline two sites may share: as written, and without a " - Publisher" or " | Publisher" ending.
export function headlineForms(title) {
  const t = squash(title);
  const forms = new Set();
  if (headlineOk(t)) forms.add(normTitle(t));
  const m = /^(.+)\s[-–—|]\s([^|]{2,40})$/.exec(t);
  if (m && m[2].split(" ").length <= 5 && headlineOk(m[1])) forms.add(normTitle(m[1]));
  return forms;
}
const shares = (a, b) => [...a].some((x) => b.has(x));

// Two wordings of one headline: at least two words, and six in ten of the shorter one's, are in both.
export function alike(a, b) {
  const words = (t) => new Set(normTitle(t).split(" ").filter((w) => w.length > 2));
  const x = words(a), y = words(b);
  const both = [...x].filter((w) => y.has(w)).length;
  return both >= 2 && both >= 0.6 * Math.min(x.size, y.size);
}

// A LIKE pattern of a headline's first words (its shortest form: a publisher ending is not looked for), inside D1's limit. normTitle leaves letters, digits, $, % and "." only.
export function headlinePattern(title) {
  const t = [...headlineForms(title)].pop() ?? normTitle(title);
  let p = "%";
  for (const w of t.split(" ")) {
    if (p.length + w.length + 1 > LIKE_BYTES) break;
    p += `${w}%`;
  }
  return p.length > 1 ? p : `%${t.slice(0, LIKE_BYTES - 2)}%`;
}

// --- Stored rows ------------------------------------------------------------------------------------
export const TABLE = Object.freeze({ coverage: "items", aux: "aux_items" });
const BODY = "(i.excerpt IS NOT NULL AND COALESCE(i.excerpt_status, '') NOT IN ('feed_summary','headline_only')) AS body"; // more than a headline or a teaser was read
const ROWS = {
  coverage: `SELECT 'coverage' AS pipeline, i.id AS item_id, i.nm_rowid, i.state, i.skip_reason, i.story_of, i.source_key, i.url, i.title, i.published, i.nm_first_seen, ${BODY}, i.grade_id,
      g.score, g.band, CAST(g.dup_of AS INTEGER) AS dup_of FROM items i LEFT JOIN grades g ON g.id = i.grade_id`,
  aux: `SELECT 'aux' AS pipeline, i.id AS item_id, i.nm_rowid, i.state, i.skip_reason, i.story_of, i.source_key, i.url, i.title, i.published, i.nm_first_seen, ${BODY}, i.grade_id,
      g.score, g.band, g.dup_of FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id`,
};
export const fromBoth = async (db, where, binds) => (await db.batch(["coverage", "aux"].map((p) => db.prepare(`${ROWS[p]} WHERE ${where}`).bind(...binds))))
  .flatMap((r) => r.results || []);
export const byId = (db, pipeline, id) => db.prepare(`${ROWS[pipeline]} WHERE i.id = ?1`).bind(id).first();
export const placeKey = (a) => `${a.pipeline}:${a.item_id}`;
// The rows of any number of articles in one read: Map of placeKey to row.
export async function rowsAt(db, list) {
  const of = ["coverage", "aux"].map((p) => [p, [...new Set(list.filter((a) => a.pipeline === p).map((a) => a.item_id))]]).filter(([, ids]) => ids.length);
  const res = of.length ? await db.batch(of.map(([p, ids]) => db.prepare(`${ROWS[p]} WHERE i.id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids)))) : [];
  return new Map(res.flatMap((r) => r.results || []).map((x) => [placeKey(x), x]));
}

// An article added under another company that the grader says is about a covered one. Auxiliary hides it, and until the
// next settling moves it to that company's Coverage page no list shows it: it answers as left out.
export const hiddenAdd = (row) => row.pipeline === "aux" && row.source_key === ASK_SOURCE && row.state === "graded" && row.band === "covered";
export const outcomeOf = (row) => (hiddenAdd(row) ? "filtered" : row.state === "graded" ? "graded" : row.state === "skipped" ? "filtered" : "waiting");
export const reasonOf = (row) => (hiddenAdd(row) ? "covered" : row.state === "skipped" ? row.skip_reason ?? null : null);

// A row held or graded as a copy answers with its original: up to three steps, stopping at a missing row or a loop. However many
// rows there are, a step is one read.
const copyOf = (row) => {
  const of = row.state === "skipped" && row.skip_reason === "story_dup" ? row.story_of : row.state === "graded" && row.band === "duplicate" && row.score == null ? row.dup_of : null;
  return Number.isInteger(of) && of > 0 ? of : null;
};
export async function originals(db, rows) {
  const ways = rows.map((row) => ({ row, seen: new Set([row.item_id]) }));
  let on = ways;
  for (let hop = 0; hop < 3; hop++) {
    on = on.filter((w) => { w.of = copyOf(w.row); return w.of !== null && !w.seen.has(w.of); });
    if (!on.length) break;
    const next = await rowsAt(db, on.map((w) => ({ pipeline: w.row.pipeline, item_id: w.of })));
    on = on.filter((w) => { const to = next.get(placeKey({ pipeline: w.row.pipeline, item_id: w.of })); w.seen.add(w.of); w.row = to ?? w.row; return Boolean(to); });
  }
  return ways.map((w) => w.row);
}
export const original = async (db, row) => (await originals(db, [row]))[0];

// Every request about each of these articles (originals), those on a copy of it included: Map of placeKey to [{ id, item_id,
// want_score, cancelled_at, label_id }], the newest first.
const IS_COPY = "((i.state = 'graded' AND g.band = 'duplicate' AND g.score IS NULL) OR (i.state = 'skipped' AND i.skip_reason = 'story_dup'))";
export async function requestsOn(db, articles) {
  const out = new Map(articles.map((a) => [placeKey(a), []])), of = ["coverage", "aux"].map((p) => [p, articles.filter((a) => a.pipeline === p).map((a) => a.item_id)]).filter(([, ids]) => ids.length);
  if (!of.length) return out;
  const list = (await db.batch(of.map(([p, ids]) => db.prepare(`SELECT r.id, r.pipeline, r.item_id, r.want_score, r.cancelled_at, r.label_id, ${IS_COPY} AS copy FROM ask_requests r LEFT JOIN ${TABLE[p]} i ON i.id = r.item_id
      LEFT JOIN ${p === "aux" ? "aux_grades" : "grades"} g ON g.id = i.grade_id WHERE r.pipeline = ?1 AND r.item_id IS NOT NULL AND (r.item_id IN (SELECT value FROM json_each(?2)) OR ${IS_COPY}) ORDER BY r.id DESC`)
    .bind(p, JSON.stringify(ids))))).flatMap((r) => r.results || []);
  const copies = [...(await rowsAt(db, list.filter((r) => r.copy))).values()], firsts = await originals(db, copies);
  const first = new Map(copies.map((c, i) => [placeKey(c), placeKey(firsts[i])]));
  for (const { copy, pipeline, ...r } of list) {
    const own = placeKey({ pipeline, item_id: r.item_id });
    for (const at of new Set([own, first.get(own)])) out.get(at)?.push(r);
  }
  return out;
}
export const requestsAbout = async (db, a) => (await requestsOn(db, [a])).get(placeKey(a));

const RANK = { graded: 3, waiting: 2, filtered: 1 };
// The best of the rows a step matched: graded, then waiting, then left out; then Coverage, the higher grade, the newer row.
export async function best(db, rows) {
  const list = await originals(db, rows.slice(0, 40));
  const key = (r) => [RANK[outcomeOf(r)], r.pipeline === "coverage" ? 1 : 0, r.score ?? -1, r.item_id];
  const before = (a, b) => {
    const x = key(a), y = key(b);
    const i = x.findIndex((v, k) => v !== y[k]);
    return i < 0 ? 0 : y[i] - x[i];
  };
  return list.sort(before)[0] || null;
}

// --- Find -------------------------------------------------------------------------------------------
// The rows whose url starts with ?1 (a range on the url index); ?2 sorts after every such url.
const startsWith = (news, sql, start) => news.prepare(sql).bind(start, `${start}\u{10FFFF}`);

// A last path part that names one article ("story-one", "7002"), unlike "news" or "index".
const picksArticle = (u) => /[-_\d]/.test(u.pathname.replace(/\/+$/, "").split("/").pop());
// Nearly the same address: the pasted one is the stored one with another fragment or more in its query (?page=2).
function nearly(pasted, stored) {
  const a = urlOf(noFragment(pasted)), b = urlOf(noFragment(stored));
  if (!a || !b || a.hostname !== b.hostname || a.pathname !== b.pathname || a.hash !== b.hash) return false;
  if (a.search === b.search) return true;
  return (b.search ? [...b.searchParams].every(([k, v]) => a.searchParams.getAll(k).includes(v)) : picksArticle(b));
}

// The rows of news-monitor-db at this address, looked for under each form of it: https or http, with or without www, with
// the cleaned query and without any. The fragment on a pasted link is a place on the page and is ignored; the one on a
// record source's stored address is the record itself, so it has to be equal. near: those at nearly the same address.
async function newsAt(news, clean, near = false) {
  if (!urlOf(clean)) return [];
  const sql = `SELECT rowid AS nm, url, title, source_key, first_seen FROM items WHERE url >= ?1 AND url < ?2 ORDER BY url LIMIT ${NEWS_FORM_ROWS}`;
  const res = await news.batch(formsOf(clean).map((start) => startsWith(news, sql, start)));
  const bare = noFragment(clean);
  const same = (r) => {
    const stored = cleanUrl(r.url);
    if (stored === clean) return true;
    return !isOfficialRecord(r) && !isRegisterSource(r.source_key) && (near ? nearly(clean, stored) : stored === bare);
  };
  return [...new Map(res.flatMap((x) => x.results || []).filter(same).map((r) => [Number(r.nm), r])).values()];
}

// Whether news-monitor has ever collected from the site.
async function siteRead(news, clean) {
  const host = clean.split(/[/?#]/)[0];
  const res = await news.batch(FORMS.map((f) => startsWith(news, "SELECT 1 AS x FROM items WHERE url >= ?1 AND url < ?2 LIMIT 1", `${f}${host}/`)));
  return res.some((x) => (x.results || []).length > 0);
}

// The newest nm_rowid both ingests have passed: a collected row up to it that neither table holds was left out by both.
export async function passedBoth(db) {
  const meta = new Map(((await db.prepare("SELECT key, value FROM meta WHERE key IN ('nm_cursor', 'aux_nm_cursor')").all()).results || [])
    .map((r) => [r.key, Number(r.value) || 0]));
  return Math.min(meta.get("nm_cursor") ?? 0, meta.get("aux_nm_cursor") ?? 0);
}

// The same address (near: nearly the same): what news-monitor collected, read in Zenith's tables by nm_rowid, and the
// articles added by hand.
async function atAddress(env, cleans, near = false) {
  const rows = [], collected = [];
  for (const clean of cleans) collected.push(...await newsAt(env.NEWS, clean, near));
  const noQuery = (clean) => { const u = urlOf(clean); return u && u.search && picksArticle(u) ? [clean.slice(0, clean.indexOf("?"))] : []; };
  const keys = await Promise.all((near ? cleans.flatMap(noQuery) : cleans).map(keyOf));
  const added = (await env.DB.prepare(`SELECT DISTINCT pipeline, item_id FROM ask_requests WHERE url_key IN (SELECT value FROM json_each(?1))
      AND item_id IS NOT NULL AND kind IN ('miss','grade')`).bind(JSON.stringify(keys)).all()).results || [];
  for (const a of added) {
    const r = a.pipeline ? await byId(env.DB, a.pipeline, a.item_id) : null;
    if (r?.source_key === ASK_SOURCE) rows.push(r);
  }
  if (collected.length) rows.push(...await fromBoth(env.DB, "i.nm_rowid IN (SELECT value FROM json_each(?1))", [JSON.stringify(collected.map((c) => c.nm))]));
  if (rows.length) return { by: near ? "near" : "url", row: await best(env.DB, rows) };
  if (!collected.length) return null;
  // Collected, and in neither table: still ahead of an ingest, or passed over by both.
  const newest = collected.reduce((a, b) => (b.nm > a.nm ? b : a));
  return { by: near ? "near" : "news", nm: Number(newest.nm), seen: collected.map((c) => c.first_seen).filter(Boolean).sort()[0] ?? null, title: newest.title, outcome: newest.nm > await passedBoth(env.DB) ? "waiting" : "filtered" };
}

// The same headline, over the last HEADLINE_DAYS days of both tables. except: the nm_rowids and addresses of articles that are no answer (the
// two rows of one that moved to Coverage share them).
async function atHeadline(env, titles, now, except = []) {
  const out = (r) => except.includes(r.nm_rowid) || except.includes(r.url), since = nowIso(now - HEADLINE_DAYS * DAY_MS);
  const wanted = titles.map(headlineForms).filter((f) => f.size);
  const patterns = new Set(titles.filter((t) => headlineForms(t).size).map(headlinePattern));
  for (const pattern of patterns) {
    const near = await fromBoth(env.DB, `i.nm_first_seen >= ?1 AND i.title LIKE ?2 ORDER BY i.nm_first_seen DESC LIMIT ${HEADLINE_ROWS}`, [since, pattern]);
    const hits = near.filter((r) => { const f = headlineForms(r.title); return !out(r) && wanted.some((w) => shares(w, f)); });
    const row = hits.length ? await best(env.DB, hits) : null;
    if (row && !out(row)) return { by: "title", row };
  }
  return null;
}

// Stored news close to an article Zenith does not have: up to three rows that share half of its headline's longer words, three at the
// least, those that share most and have the higher grade first. Only shown, as a likeness: nothing is ever matched or added by it, and a
// search that fails is none. [{ pipeline, item_id }].
const NEAR_DAYS = 100, NEAR_MAX = 3, NEAR_WORDS = 8;
const COMMON = new Set("about after again announces before could first their there these those today under until which while would years".split(" "));
export async function relatedTo(env, title, now) {
  const words = [...new Set(normTitle(title).split(" "))].filter((w) => w.length > 4 && new TextEncoder().encode(w).length <= LIKE_BYTES - 2 && !COMMON.has(w)).slice(0, NEAR_WORDS);
  if (words.length < 3) return [];
  const hits = words.map((_, i) => `(i.title LIKE ?${i + 3})`).join(" + ");
  const of = (p) => env.DB.prepare(`SELECT * FROM (SELECT '${p}' AS pipeline, i.id AS item_id, i.nm_rowid, g.score, ${hits} AS hits FROM ${TABLE[p]} i LEFT JOIN ${p === "aux" ? "aux_grades" : "grades"} g ON g.id = i.grade_id
      WHERE i.nm_first_seen >= ?1 AND i.state != 'skipped' AND i.source_key != '${ASK_SOURCE}' AND COALESCE(g.band, '') NOT IN ('duplicate', 'covered')) WHERE hits >= ?2 ORDER BY hits DESC, score DESC LIMIT ${NEAR_MAX}`)
    .bind(nowIso(now - NEAR_DAYS * DAY_MS), Math.max(3, Math.ceil(words.length / 2)), ...words.map((w) => `%${w}%`));
  let rows = [];
  try { rows = (await env.DB.batch([of("coverage"), of("aux")])).flatMap((r) => r.results || []); } catch (e) { console.error("ask: no close news", e?.name || "Error"); }
  // One article that stands in both lists is shown once.
  const seen = new Set();
  return rows.sort((a, b) => b.hits - a.hits || (b.score ?? -1) - (a.score ?? -1)).filter((r) => !seen.has(r.nm_rowid) && seen.add(r.nm_rowid)).slice(0, NEAR_MAX).map(({ pipeline, item_id }) => ({ pipeline, item_id }));
}

// What a page says about itself: { title, canonical, site (the name of the publication) }.
export function pageFacts(html) {
  const head = String(html || "").slice(0, HEAD_CHARS);
  const meta = new Map();
  let canonical = null;
  for (const [tag] of head.matchAll(/<(?:meta|link)\b[^>]{0,3000}>/gi)) {
    const attr = (n) => {
      const m = new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
      return m ? m[1] ?? m[2] ?? m[3] : "";
    };
    if (/^<link/i.test(tag)) {
      if (!canonical && /^canonical$/i.test(attr("rel"))) canonical = attr("href");
      continue;
    }
    const name = (attr("property") || attr("name")).toLowerCase();
    if (name && !meta.has(name)) meta.set(name, attr("content"));
  }
  const title = meta.get("og:title") || meta.get("twitter:title") || /<title\b[^>]*>([\s\S]{0,2000}?)<\/title>/i.exec(head)?.[1] || "";
  return { title: squash(htmlToText(title)).slice(0, ASK_MAX.title), canonical: htmlToText(canonical || meta.get("og:url") || "").trim() || null,
    site: squash(htmlToText(meta.get("og:site_name") || "")).slice(0, ASK_MAX.entity) };
}

// The typed link as it is fetched: https, whatever was typed.
export const httpsOf = (u) => String(u).replace(/^http:/i, "https:");

// A page that stands in front of the article and answers 200: sign-in, sign-up, consent. Told by its title, or, where the
// link was redirected, by the address it landed on: a part that names such a page, a parameter that holds the way back, or
// the site's front page.
const WALL_TITLE = /^(?:(?:please )?(?:sign|log)[ -]?(?:in|on|up)\b|(?:\S+ )?login\s*(?:$|[,|:–—-])|(?:create|verify) (?:an|your) account\b|before you continue\b|(?:cookie|privacy|consent) (?:consent|preferences|settings|choices)\b|we value your privacy\b|(?:subscribe|register) to (?:read|continue)\b|access denied\b)|[|:–—-]\s*(?:sign|log)[ -]?in$/i;
const WALL_PART = /^(?:log-?[io]n|sign-?(?:in|up)|auth|auth-?wall|sso|saml2?|oauth2?|consent|checkpoint|captcha|paywall|cookie-?wall|registration|subscribe)$/i;
const WALL_HOST = /^(?:log-?in|sign-?in|auth|accounts?|sso|idp|identity|consent)\./i;
const WAY_BACK = /^(?:return|redirect|redir|next|continue|goto|dest|destination|back|target|origin(?:al)?|session_?redirect|service)(?:_?(?:to|url|uri|path))?$/i;
const parts = (u) => u.pathname.split("/").filter(Boolean).map((p) => p.replace(/\.[a-z]{2,5}$/i, ""));
export function isWall(link, landed, title) {
  if (WALL_TITLE.test(squash(title))) return true;
  let a, b;
  try { a = new URL(link); b = new URL(landed); } catch { return false; }
  if (cleanUrl(a.href) === cleanUrl(b.href)) return false;
  const known = new Set(parts(a));
  return (WALL_HOST.test(b.hostname) && !WALL_HOST.test(a.hostname)) || parts(b).some((p) => WALL_PART.test(p) && !known.has(p))
    || [...b.searchParams].some(([k, v]) => WAY_BACK.test(k) && !a.searchParams.has(k) && /^(?:https?:|\/)/i.test(v))
    || (!parts(b).length && !b.search && !b.hash && parts(a).length > 0);
}

// A PDF's text: { pages, text, title (its first readable line) } or { why }, why it could not be read. Read one at a time.
export async function readPdf(bytes) {
  let r;
  try { r = await parsePdf(bytes); } catch { r = { status: "no_text", pages: [] }; }
  if (r.status !== "ok") return { why: { encrypted: "pdf_locked", not_pdf: "pdf_not" }[r.status] || "pdf_no_text" };
  const text = r.pages.map((p) => String(p || "").trim()).filter(Boolean).join("\n\n");
  const line = text.split("\n").map(squash).find((l) => /\p{L}{3}/u.test(l)) || "";
  return { pages: r.pages, text, title: line.slice(0, ASK_MAX.title) };
}

// The website of the call transcripts, which gives a visitor few pages an hour. A copy never reads it here: the article counts as
// one whose page cannot be read, so its text can be pasted. The main Zenith reads it through the earnings reader's own door
// (earnings-net.js sitePage), which spaces and counts its requests and obeys its pauses; what gets no turn there counts the same.
const ofTranscripts = (host) => `.${host.replace(/\.$/, "")}`.endsWith(`.${SA_HOST}`);
// The answers of a page that is there and lets no reader in. One that is gone (404, 410) is another matter.
const REFUSED = new Set([401, 402, 403, 429, 451]);
// An article that came from a source whose pages are never opened (closed-address.js) is not opened from a typed link either, also when a
// short link leads there; a host that is never opened answers CLOSED (safe-fetch.js). Both count as a page that cannot be read, so the
// text can be pasted, and the page says closed: its article is stored with a status that every claim shows (readStatus).
// The excerpt_status of an added article. closed: its page is never opened, whether or not a text was pasted.
export const readStatus = (excerpt, closed) => (closed ? (excerpt ? PASTED_ONLY : HEADLINE_ONLY) : excerpt ? "ok" : "skipped_ask");
// The page behind a typed link: { url (the last address), read, html, title, canonical, site }. With deps.pdf a link to a PDF is
// read too, and gives pages and text; why says why it was not. read: its own page came back, not a
// refusal, a bot check or a wall; a page titled as the headline (said) is never a wall. refused: the site lets no reader in.
// closed: the page, or one the link leads to, is never opened (no-open.js).
// A refusal still gives the address a short link led to; a wall's own address is worth nothing, so url is then the link.
export async function openPage(env, link, said, deps) {
  const shut = (url) => ({ url, read: false, refused: false, closed: true, html: "", title: "", canonical: null, site: "" });
  if (await unopened(env, link)) return shut(link);
  const its = deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {};
  // Each address on the way is asked for too. One that cannot be looked up is not opened.
  let closed = false;
  const closedUrl = async (url) => (closed = await unopened(env, url).catch(() => true));
  const leaves = async (host, url) => await closedUrl(url) || ofTranscripts(host);
  let r = await safeFetch(httpsOf(link), { closed: leaves, ...(deps.pdf ? { pdf: true } : {}), ...its });
  if (closed || (r.reason === CLOSED && urlClosed(r.url))) return shut(r.url);
  if (r.reason === CLOSED && !copyId(env)) {
    r = await sitePage(env, r.url, { ...its, closedUrl, ...(typeof deps.now === "function" ? { now: deps.now() } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) });
    if (closed) return shut(r.url);
  }
  if (r.pdf) {
    // A part of a PDF is never read: its fonts and its list of pages often stand at its end.
    const doc = r.cut ? { why: "pdf_large" } : await readPdf(r.pdf);
    return { url: r.url, read: !doc.why, html: "", title: "", canonical: null, site: "", ...doc };
  }
  const facts = r.ok && !isBlockPage(r.text) ? pageFacts(r.text) : null;
  const wall = facts && !alike(said, facts.title) && isWall(httpsOf(link), r.url, facts.title);
  return facts && !wall ? { url: r.url, read: true, html: r.text, ...facts } : { url: wall ? link : r.url || link, read: false, refused: Boolean(wall) || r.ok || REFUSED.has(r.status), html: "", title: "", canonical: null, site: "" };
}

export const siteOf = (u) => new URL(u).hostname.replace(/^(?:www|m|mobile|amp)\./, "");
const absolute = (u, base) => { try { const x = new URL(u, base); return isHttpUrl(x.href) && x.pathname.length > 1 ? x.href : null; } catch { return null; } };
// The cleaned address on the site's plain host: m., www. and amp. are the same page.
const placeOf = (u) => cleanUrl(u).replace(/^[^/?#]*/, siteOf(u));
// Whether a page that was read is the article the analyst added. One at the link's own address is. One the link led to
// elsewhere, on the same site too (a removed story's section page), has to carry the headline, or name the link as its own
// address. With no headline to compare, a page on another site has to be dated, as an article is and a sign-in page is not.
export function isArticle(link, said, page, now) {
  const from = httpsOf(link), a = placeOf(from), b = placeOf(page.url);
  if (a === b || nearly(a, b)) return true;
  if (!said) return siteOf(from) === siteOf(page.url) || dateOf(page.html, now) !== null;
  if (alike(said, page.title) || alike(said, firstHeading(page.html))) return true;
  const own = page.canonical && absolute(page.canonical, page.url);
  return Boolean(own) && cleanUrl(own) === cleanUrl(link);
}

// The answer to a paste: { outcome, by, row?, nm?, reason?, site?, read?, title, found?, page? }, found: the headline of the article
// that matched, page: what the link's page gave, when it was opened. With deps.exact only the same address counts, never a headline; deps.except: articles that no headline finds. The first step that matches wins:
//   1 the same address (or collected there and kept by neither table)   2 the same headline
//   3 the page itself, read once for its last address, its own canonical link and its title, then 1 and 2 again with those
//   4 nearly the same address.
export async function lookUp(env, { link, headline }, deps, now) {
  const answer = (hit, title, page) => ({ page, outcome: hit.outcome ?? outcomeOf(hit.row), by: hit.by, row: hit.row ?? null, nm: hit.nm ?? null, seen: hit.seen ?? null,
    reason: hit.row ? reasonOf(hit.row) : null, title: title || hit.row?.title || hit.title || "", found: hit.row?.title || hit.title || "" });
  const first = link ? cleanUrl(link) : null;
  const titles = headline ? [headline] : [];
  const sameHeadline = (list) => (deps.exact ? null : atHeadline(env, list, now, deps.except));
  let hit = (first && await atAddress(env, [first])) || await sameHeadline(titles);
  if (hit) return answer(hit, headline);
  if (!link) return { outcome: "not_collected", by: null, title: headline };
  const page = await openPage(env, link, headline, deps);
  const more = new Set([cleanUrl(page.url)]);
  const own = page.canonical && absolute(page.canonical, page.url);
  if (own) more.add(cleanUrl(own));
  more.delete(first);
  if (more.size) hit = await atAddress(env, [...more]);
  if (!hit && page.title) hit = await sameHeadline([...titles, page.title]);
  if (!deps.exact) hit ||= await atAddress(env, [first, ...more], true);
  if (hit) return answer(hit, headline || page.title, page);
  let site = false;
  for (const clean of [first, ...more]) site = site || await siteRead(env.NEWS, clean);
  // A page that is not the article offers no headline: the form asks for it.
  const its = page.read && (isArticle(link, headline, page, now) || (deps.loose && dateOf(page.html, now) !== null));
  return { outcome: "not_collected", by: null, site, read: its, title: headline || (its ? page.title : ""), page };
}

// --- Requests ---------------------------------------------------------------------------------------
const REQUEST_COLS = ["id", "kind", "input", "url", "url_key", "title", "ticker", "entity", "why", "want_score", "state", "outcome", "pipeline", "item_id", "created_at", "updated_at",
  "grade_why", "keep_finding", "words_read", "text_origin", "read_state", "read_tries", "filed_at", "label_id", "cancelled_at"];
export const getRequest = (db, id, universe) => db.prepare(`${REQUEST_SQL} AND r.id = ?2`).bind(universe, id).first();
export const parse = (s) => { try { return JSON.parse(s || "{}") || {}; } catch { return {}; } };
// The answer "Did you find this?" gave, as its event kept it: { outcome, by, nm?, seen?, reason?, site?, read? }.
export const askedOf = async (db, id) => parse((await db.prepare("SELECT detail_json FROM ask_events WHERE request_id = ?1 AND event = 'asked' ORDER BY id DESC LIMIT 1")
  .bind(id).first())?.detail_json);
// Requests as they stand now: each gets answer, what "Did you find this?" answers today. The article may have been stored,
// graded or left out since it was asked about; one that was collected and is in neither table past both ingests was left out.
async function asNow(env, list) {
  const away = list.filter((r) => r.kind === "find" && r.outcome === "waiting" && !r.item_id);
  const stored = new Map();
  let nmOf = new Map(), passed = 0;
  if (away.length) {
    const ev = (await env.DB.prepare(`SELECT request_id, json_extract(detail_json, '$.nm') AS nm FROM ask_events WHERE event = 'asked'
        AND request_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(away.map((r) => r.id))).all()).results || [];
    nmOf = new Map(ev.filter((e) => e.nm != null).map((e) => [e.request_id, Number(e.nm)]));
    passed = await passedBoth(env.DB);
    for (const row of await fromBoth(env.DB, "i.nm_rowid IN (SELECT value FROM json_each(?1))", [JSON.stringify([...nmOf.values()])])) {
      stored.set(row.nm_rowid, [...(stored.get(row.nm_rowid) || []), row]);
    }
  }
  const out = [];
  for (let r of list) {
    const nm = away.includes(r) ? nmOf.get(r.id) : undefined;
    const row = stored.has(nm) ? await best(env.DB, stored.get(nm)) : null;
    if (row) r = { ...r, pipeline: row.pipeline, item_id: row.item_id, item_state: row.state, item_reason: row.skip_reason, item_url: row.url, item_title: row.title, item_source: row.source_key, score: row.score, band: row.band };
    const item = r.item_state ? { pipeline: r.pipeline, source_key: r.item_source, state: r.item_state, band: r.band, skip_reason: r.item_reason } : null;
    out.push({ ...r, ...(item ? { item_reason: reasonOf(item) } : {}), answer: item ? outcomeOf(item) : nm !== undefined && nm <= passed ? "filtered" : r.outcome });
  }
  return out;
}
// A request sent as one message (ask-message.js) keeps the message in input, as it was sent, and after it, on lines of its own, the
// headline or link that stood beside it. The words of the message are the reason and are never read as a headline. Its message event says
// how to read input, without any of the words: { beside: how many characters the last part has, text: true when a text came with it, file:
// the PDF's name, apart: true when its link stood inside a sentence, so that the message's grade is not on it }. This gives { words, beside,
// text?, file?, apart? }; null for any other request.
export async function messageOf(db, id) {
  const e = await db.prepare("SELECT e.detail_json, r.input FROM ask_events e JOIN ask_requests r ON r.id = e.request_id WHERE e.request_id = ?1 AND e.event = 'message' LIMIT 1").bind(id).first();
  return e ? messageIn(e.input, e.detail_json) : null;
}
function messageIn(input, detail) {
  const { beside = 0, ...more } = parse(detail);
  return { ...more, words: beside ? input.slice(0, -beside - 1) : input, beside: beside ? input.slice(-beside) : "" };
}
// Whether "Add it" applies (r from asNow): the paste holds a link, and nothing was found, or it was left out, or the match
// was only by a headline or a nearly equal address.
export const canAdd = (r, asked) => r.kind === "find" && r.state === "answered" && Boolean(r.url)
  && (r.answer === "not_collected" || r.answer === "filtered" || asked.by === "title" || asked.by === "near");

// A new request row and its first event. Returns its id.
async function newRequest(ctx, f, event, detail) {
  const at = nowIso(ctx.now);
  const r = await ctx.env.DB.prepare(`INSERT INTO ask_requests (universe_id, kind, input, url, url_key, title, ticker, entity, why, want_score, state, outcome,
      pipeline, item_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15) RETURNING id`)
    .bind(ctx.universe, f.kind, f.input, f.url ?? null, f.url_key ?? null, f.title || null, f.ticker ?? null, f.entity ?? null, f.why ?? null, f.want_score ?? null,
      f.state, f.outcome ?? null, f.pipeline ?? null, f.item_id ?? null, at).first();
  await ctx.env.DB.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(r.id, at, ctx.actor, event, JSON.stringify(detail)).run();
  return r.id;
}

// The body's fields, checked: { fields } or { error }.
export function readBody(body, tickers, max = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "body must be an object" };
  const f = { kind: body.kind, want_score: null, ticker: null, request_id: null };
  if (!ASK_KINDS.includes(f.kind)) return { error: `kind must be one of ${ASK_KINDS.join(", ")}` };
  const empty = (v) => v === undefined || v === null || v === "";
  for (const [k, label] of [["input", "the pasted text"], ["title", "the headline"], ["why", "the reason"], ["grade_why", "the reason for the grade"], ["entity", "the company name"]]) {
    const v = body[k];
    if (!empty(v) && typeof v !== "string") return { error: `${label} must be text` };
    f[k] = empty(v) ? null : (k === "input" || k.endsWith("why") ? v.replace(/\r\n?/g, "\n").trim() : squash(v)) || null;
    if (f[k] && f[k].length > (max[k] ?? ASK_MAX[k])) return { error: `${label} is over ${(max[k] ?? ASK_MAX[k]).toLocaleString("en-US")} characters` };
  }
  if (!empty(body.want_score)) {
    const n = /^\s*\d{1,3}\s*$/.test(String(body.want_score)) ? Number(body.want_score) : NaN;
    if (!(n >= 1 && n <= 100)) return { error: "the grade must be a whole number from 1 to 100" };
    f.want_score = n;
  }
  if (!empty(body.ticker) && body.ticker !== "other") {
    f.ticker = String(body.ticker).trim().toUpperCase();
    if (!tickers.includes(f.ticker)) return { error: "that company is not on the covered list" };
  }
  if (!empty(body.request_id)) {
    f.request_id = Number(body.request_id);
    if (!Number.isSafeInteger(f.request_id) || f.request_id < 1) return { error: "request_id must be a request's id" };
  }
  return { fields: f };
}

export const refuse = (error, status = 400) => ({ error, status });
const publicItem = (i) => ({ pipeline: i.pipeline, item_id: i.item_id, title: i.title, url: i.url, state: i.state, score: i.score ?? null, band: i.band ?? null });

export const contextOf = (env, who, deps) => ({ env, deps, universe: universeOf(who), actor: typeof who?.actor === "string" && who.actor ? who.actor : "unknown",
  now: typeof deps.now === "function" ? deps.now() : Date.now() });
// A form's answer: its request as it is stored now. action: its audit row; null = nothing changed.
export async function requestAnswer(ctx, who, id, action) {
  const { env } = ctx;
  const r = await getRequest(env.DB, id, ctx.universe);
  if (action) {
    await audit(env.DB, who, { action: "ask", target_kind: "ask_requests", target_id: r.id,
      after: { ...action, kind: r.kind, state: r.state, outcome: r.outcome, pipeline: r.pipeline, item_id: r.item_id } });
  }
  const item = r.item_id && r.pipeline ? await byId(env.DB, r.pipeline, r.item_id) : null;
  return json({ request: { id: r.id, number: shownNumber(env, r.id), kind: r.kind, state: r.state, outcome: r.outcome, read_state: r.read_state ?? "ok", created_at: r.created_at,
    updated_at: r.updated_at }, outcome: r.outcome, ...(item ? { item: publicItem(item) } : {}) });
}

// Every kind but a Send (ask-send.js askForm takes that one). deps: { tickers (the covered list), fetchImpl?, now? }. who: the
// caller, for the audit row. 200 { request, outcome, item? }; 400, 404, 409 or 503 { error }.
export async function askSubmit(env, body, who, deps = {}) {
  if (!askOn(env)) return json({ error: "not found" }, 404);
  const { fields: f, error } = readBody(body, deps.tickers || []);
  if (error) return json({ error }, 400);
  const ctx = contextOf(env, who, deps);
  const out = await step(ctx, f);
  return out.error ? json({ error: out.error }, out.status) : requestAnswer(ctx, who, out.id, out.changed === false ? null : {});
}

// One request's step: { id, changed? } or { error, status }.
async function step(ctx, f) {
  if (REVIEW_KINDS.has(f.kind) || f.kind === "find") {
    if (f.request_id !== null) return refuse("a new request has no request_id");
    return f.kind === "find" ? ask(ctx, f) : storeForReview(ctx, f);
  }
  if (f.request_id === null) return refuse("request_id is missing");
  const stored = await getRequest(ctx.env.DB, f.request_id, ctx.universe);
  if (!stored) return refuse("no such request", 404);
  if (f.kind === "grade") return gradeAgain(ctx, stored, f);
  const [r] = await asNow(ctx.env, [stored]);
  return addArticle(ctx, r, await askedOf(ctx.env.DB, r.id), f);
}

// The same text of the same kind sent twice within seconds is one request (a Send has its send_key for that).
async function repeated(ctx, kind, input) {
  const r = await ctx.env.DB.prepare(`SELECT id FROM (SELECT id, kind, input, created_at FROM ask_requests WHERE universe_id = ?1 AND send_key IS NULL ORDER BY id DESC LIMIT 5)
    WHERE kind = ?2 AND input = ?3 AND created_at >= ?4 ORDER BY id DESC LIMIT 1`).bind(ctx.universe, kind, input, nowIso(ctx.now - REPEAT_MS)).first();
  return r ? { id: r.id, changed: false } : null;
}

async function storeForReview(ctx, f) {
  if (!f.input) return refuse("say what you need");
  return await repeated(ctx, f.kind, f.input)
    || { id: await newRequest(ctx, { ...f, title: null, state: "queued" }, "stored", { kind: f.kind }) };
}

async function ask(ctx, f) {
  if (!f.input) return refuse("paste a link or a headline");
  const paste = readPaste(f.input);
  if (paste.link) {
    let u = null;
    try { u = new URL(httpsOf(paste.link)); } catch { /* refused below */ }
    if (!u || pasteHopProblem(u)) return refuse("that link is not a public web address");
    if (!headlineOk(paste.headline)) paste.headline = f.title && headlineOk(f.title) ? f.title : "";
  } else if (!headlineOk(paste.headline)) return refuse("paste the article's link, or its whole headline (three words or more)");
  const again = await repeated(ctx, "find", f.input);
  if (again) return again;
  let a;
  try {
    a = await lookUp(ctx.env, paste, ctx.deps, ctx.now);
  } catch (e) {
    // "Not collected" must be a fact: with a read failed there is no answer, and nothing is stored.
    console.error("ask: look-up failed", e?.name || "Error");
    return refuse("Zenith could not look this up just now; try again", 503);
  }
  return { id: await newRequest(ctx, { kind: "find", input: f.input, url: paste.link, url_key: paste.link ? await keyOf(cleanUrl(paste.link)) : null,
    title: squash(a.title).slice(0, ASK_MAX.title), state: "answered", outcome: a.outcome, pipeline: a.row?.pipeline, item_id: a.row?.item_id }, "asked", askedDetail(a)) };
}
// What the 'asked' event keeps of an answer.
export const askedDetail = (a) => ({ outcome: a.outcome, by: a.by, ...(a.row ? { pipeline: a.row.pipeline, item_id: a.row.item_id } : {}), ...(a.nm ? { nm: a.nm } : {}), ...(a.nm && a.seen ? { seen: a.seen } : {}),
    ...(a.reason ? { reason: a.reason } : {}), ...(a.site ? { site: true } : {}), ...(a.read === false ? { read: false } : {}), ...(a.near?.length ? { near: a.near } : {}) });

// --- Add --------------------------------------------------------------------------------------------
export const OTHER = Object.freeze({ entity_key: ASK_SOURCE, entity_name: "Other company", status: "unknown" });
const names = onList(catalogNames);
function catalogNames() {
  const out = new Map();
  for (const key of Object.keys(AUX.sources).sort()) {
    const s = AUX.sources[key];
    // A filter built for a covered company is named after what it searches, not after a company.
    if (s.coverage_subject) continue;
    const e = { entity_key: s.entity, entity_name: s.name, status: s.status };
    for (const n of [normalizeName(s.name), s.entity.replace(/_/g, " ")]) if (n && (!out.has(n) || key === s.entity)) out.set(n, e);
  }
  return out;
}
// A typed company name as an Auxiliary entity: the catalog's own when it knows the name, else one made from it.
export function entityFor(typed) {
  const name = squash(typed).slice(0, ASK_MAX.entity);
  const norm = normalizeName(name);
  if (!norm) return OTHER;
  const slug = norm.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return names().get(norm) || { entity_key: slug || ASK_SOURCE, entity_name: name, status: "unknown" };
}

// The page's own date, when it is one: not later than tomorrow.
export function dateOf(html, now) {
  const d = pagePublished(String(html || "").slice(0, HEAD_CHARS));
  return d && Date.parse(d) <= now + DAY_MS ? d : null;
}

// hiddenAdd in SQL, for an added aux_items row x.
const HIDDEN = (x) => `(${x}.state = 'graded' AND EXISTS (SELECT 1 FROM aux_grades hg WHERE hg.id = ${x}.grade_id AND hg.band = 'covered'))`;
const addedAt = (t) => `(SELECT x.id FROM ${t} x WHERE x.source_key = '${ASK_SOURCE}' AND x.url = ?3${t === "aux_items" ? ` AND NOT ${HIDDEN("x")}` : ""} LIMIT 1)`;
// One article once: nothing is inserted when an added row with this address is known (?4) or either table holds one that can
// be seen (not a hiddenAdd).
const FREE = `r.id = ?1 AND r.kind = 'find' AND r.state = 'answered' AND r.cancelled_at IS NULL AND ?4 IS NULL AND ${addedAt("items")} IS NULL AND ${addedAt("aux_items")} IS NULL`;
const ADD_SQL = Object.freeze({
  // ?1 request, ?2 now, ?3 url, ?4 the added row already known, ?5 title, ?6 published, ?7 excerpt, ?8 excerpt_status
  coverage: `INSERT OR IGNORE INTO items (nm_rowid, source_key, ticker, affects, role, url, title, published, nm_first_seen, ingested_at, state, attempts,
      excerpt, excerpt_status, excerpt_at)
    SELECT -r.id, '${ASK_SOURCE}', ?9, ?9, ?10, ?3, ?5, ?6, ?2, ?2, 'pending', 0, ?7, ?8, ?2 FROM ask_requests r WHERE ${FREE}`,
  aux: `INSERT OR IGNORE INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state, attempts,
      excerpt, excerpt_status, order_rowid)
    SELECT -r.id, '${ASK_SOURCE}', ?9, ?10, ?11, ?3, ?5, ?6, ?2, ?2, 'pending', 0, ?7, ?8,
      (SELECT COALESCE(MAX(nm_rowid), 0) FROM aux_items WHERE nm_rowid > 0) FROM ask_requests r WHERE ${FREE}`,
  // ?4, ?5 the added row already known (its pipeline and id); else the row at this address, inserted just now or earlier
  request: `UPDATE ask_requests SET kind = 'miss', state = 'queued', outcome = 'added',
      pipeline = COALESCE(?4, CASE WHEN ${addedAt("items")} IS NOT NULL THEN 'coverage' ELSE 'aux' END),
      item_id = COALESCE(?5, ${addedAt("items")}, ${addedAt("aux_items")}),
      url_key = ?6, title = ?7, ticker = ?8, entity = ?9, updated_at = ?2
    WHERE id = ?1 AND kind = 'find' AND state = 'answered' AND cancelled_at IS NULL AND COALESCE(?5, ${addedAt("items")}, ${addedAt("aux_items")}) IS NOT NULL`,
  // The reason and the grade of an "Add it" form (?2, ?3). A Send has them on its row since it was saved, and they may have been
  // changed while its page was read: insertArticle never writes them for it.
  given: "UPDATE ask_requests SET why = ?2, want_score = ?3 WHERE id = ?1 AND kind = 'miss'",
  // The added row had been given up on (grading failed, or it was left out): it goes back in the queue, as a requeue does. ?1 request
  requeue: (p) => `UPDATE ${TABLE[p]} SET state = 'pending', skip_reason = NULL, attempts = 0, claim_id = NULL, claimed_until = NULL
    WHERE source_key = '${ASK_SOURCE}' AND state = 'skipped'
      AND id = (SELECT r.item_id FROM ask_requests r WHERE r.id = ?1 AND r.kind = 'miss' AND r.state = 'queued' AND r.pipeline = '${p}')`,
  // ?3 actor, ?4 whether the page was read. Written once, with the step it records.
  event: `INSERT INTO ask_events (request_id, at, actor, event, detail_json)
    SELECT r.id, ?2, ?3, 'added', json_object('pipeline', r.pipeline, 'item_id', r.item_id, 'read', ?4) FROM ask_requests r
     WHERE r.id = ?1 AND r.kind = 'miss' AND NOT EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = r.id AND e.event = 'added')`,
  // The added row another request holds for the same cleaned address (?1 its key, ?2 this request), one that can be seen first.
  known: `SELECT r.pipeline, r.item_id, i.ticker, a.entity_name, COALESCE(i.state, a.state) AS state, COALESCE(r.pipeline = 'aux' AND ${HIDDEN("a")}, 0) AS hidden FROM ask_requests r LEFT JOIN items i ON r.pipeline = 'coverage' AND i.id = r.item_id
      LEFT JOIN aux_items a ON r.pipeline = 'aux' AND a.id = r.item_id
    WHERE r.url_key = ?1 AND r.item_id IS NOT NULL AND r.kind IN ('miss','grade') AND r.id != ?2 AND COALESCE(i.source_key, a.source_key) = '${ASK_SOURCE}'
    ORDER BY hidden, r.id LIMIT 1`,
});

async function addArticle(ctx, r, asked, f) {
  const { env, now } = ctx;
  if (r.kind === "miss") return { id: r.id, changed: false };
  if (!r.url) return refuse("paste the article's link to add it", 409);
  if (!canAdd(r, asked)) return refuse("Zenith already has this article", 409);
  // What the analyst says the headline is: the form's, else the one pasted with the link.
  const message = await messageOf(env.DB, r.id), pasted = readPaste(message ? message.beside : r.input).headline;
  const said = f.title || (headlineOk(pasted) ? pasted : "");
  let page = await openPage(env, r.url, said, ctx.deps);
  const closed = Boolean(page.closed);
  if (page.read && !isArticle(r.url, said, page, now)) page = { read: false, html: "", title: "" };
  const url = page.read ? page.url : r.url;
  const titles = [page.title, r.title].map(squash);
  const title = (f.title || titles.find(headlineOk) || titles.find(Boolean) || "").slice(0, ASK_MAX.title);
  if (!title) return refuse("type the headline to add it");
  const at = nowIso(now);
  const key = await keyOf(cleanUrl(url));
  const text = htmlToText(page.html), heading = firstHeading(page.html);
  const cut = excerptInfo(text, page.title || title, heading);
  const excerpt = cut.excerpt.length >= MIN_BODY_CHARS ? cut.excerpt : null;
  const status = readStatus(excerpt, closed);
  let known = await knownAdd(env.DB, key, r.id);
  if (known?.hidden) {
    if (!f.ticker) return refuse("the grader says this is about a company you cover; choose that company", 409);
    known = null;
  }
  // The stored row keeps its company, and the request names that one. One that was given up on would go back in the queue
  // under it, so an add under another company is refused, in words.
  if (known?.state === "skipped" && (known.ticker ?? null) !== f.ticker) {
    return refuse(known.ticker ? `you added this under ${known.ticker}; choose that company to have it graded`
      : 'you added this under another company; choose "Another company" to have it graded', 409);
  }
  const ticker = known ? known.ticker ?? null : f.ticker;
  const to = ticker ? null : known ? { ...OTHER, entity_name: known.entity_name } : entityFor(f.entity);
  const after = await insertArticle(ctx, r, { url, key, title, published: dateOf(page.html, now), excerpt, status, ticker, to, known, read: page.read },
    { after: [env.DB.prepare(ADD_SQL.given).bind(r.id, f.why, f.want_score)] });
  if (!after) throw new Error("the article was not stored");
  // The full text is kept beside the excerpt, as for any page read (DOC_STORE). Tied to this row's own excerpt; never throws.
  if (excerpt && after.pipeline === "coverage") {
    await keepFetched(env, [{ pipeline: "coverage", item_id: after.item_id, at, status, excerpt, title, cap: cut.cap,
      doc: { kind: "page", text, heading, anchored: cut.anchored } }], now);
  }
  return { id: r.id };
}

// Marks an added article as one whose page is never opened, with the text it has or without.
export const closeStatement = (db, pipeline, id) => db.prepare(`UPDATE ${TABLE[pipeline]} SET excerpt_status = CASE WHEN excerpt IS NULL THEN '${HEADLINE_ONLY}' ELSE '${PASTED_ONLY}' END
  WHERE id = ?1 AND source_key = '${ASK_SOURCE}'`).bind(id);
// The added row another request holds under this key, or null.
export const knownAdd = (db, key, id) => db.prepare(ADD_SQL.known).bind(key, id).first();
// Stores the article of request r and makes the request a miss, in one batch. a: { url, key, title, published, excerpt, status,
// ticker or to (its Auxiliary entity), known (the added row there is), read, guessed (its headline is only its address's: the article has it,
// and the request none, so that a better one can take its place) }. before and after: more statements
// of the same step. An added row that is there already takes the mark of a page that is never opened. The request as it is then, or null
// when it was not made a miss.
export async function insertArticle(ctx, r, a, { before = [], after: then = [] } = {}) {
  const { env } = ctx, at = nowIso(ctx.now), { url, known, title, ticker, to } = a;
  const row = [r.id, at, url, known?.item_id ?? null, title, a.published ?? null, a.excerpt, a.status];
  await env.DB.batch([
    ...before,
    to ? env.DB.prepare(ADD_SQL.aux).bind(...row, to.entity_key, to.entity_name, to.status)
      : env.DB.prepare(ADD_SQL.coverage).bind(...row, ticker, isSecItem({ url }) ? null : "media"),
    env.DB.prepare(ADD_SQL.request).bind(r.id, at, url, known?.pipeline ?? null, known?.item_id ?? null, a.key, a.guessed ? null : title, ticker, to ? to.entity_name : null),
    env.DB.prepare(ADD_SQL.event).bind(r.id, at, ctx.actor, a.read ? 1 : 0),
    ...["coverage", "aux"].map((p) => env.DB.prepare(ADD_SQL.requeue(p)).bind(r.id)),
    ...(known && [HEADLINE_ONLY, PASTED_ONLY].includes(a.status) ? [closeStatement(env.DB, known.pipeline, known.item_id)] : []),
    ...then,
  ]);
  const after = await getRequest(env.DB, r.id, ctx.universe);
  return after.kind === "miss" ? after : null;
}

// --- Grade again ------------------------------------------------------------------------------------
async function gradeAgain(ctx, r, f) {
  const { env } = ctx;
  const row = r.item_id && r.pipeline ? await byId(env.DB, r.pipeline, r.item_id) : null;
  // Already waiting for its new grade: a second tap changes nothing.
  if (row && row.state !== "graded" && row.state !== "skipped" && row.grade_id) return { id: r.id, changed: false };
  if (row?.state !== "graded") return refuse("Zenith has no grade for this yet", 409);
  const at = nowIso(ctx.now), T = TABLE[r.pipeline];
  const graded = `EXISTS (SELECT 1 FROM ${T} i WHERE i.id = ?5 AND i.state = 'graded')`;
  // The old grade's id is recorded while the row still says graded; then the row goes back to pending, as a requeue does.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json)
      SELECT ?1, ?2, ?3, 'grade_again', json_object('pipeline', ?4, 'item_id', i.id, 'grade_id', i.grade_id) FROM ${T} i WHERE i.id = ?5 AND i.state = 'graded'`)
      .bind(r.id, at, ctx.actor, r.pipeline, r.item_id),
    env.DB.prepare(`UPDATE ask_requests SET kind = 'grade', state = 'queued', outcome = 'adjusted', why = COALESCE(?3, why), want_score = COALESCE(?4, want_score),
        updated_at = ?2 WHERE id = ?1 AND ${graded}`).bind(r.id, at, f.why, f.want_score, r.item_id),
    env.DB.prepare(`UPDATE ${T} SET state = 'pending', claim_id = NULL, claimed_until = NULL, attempts = 0 WHERE id = ?1 AND state = 'graded'`).bind(r.item_id),
  ]);
  return { id: r.id };
}

// --- Settling ---------------------------------------------------------------------------------------
// Grading gave up, or will at the next claim (the claims' own test). ?1 MAX_ATTEMPTS, ?2 now.
const SPENT = `((i.state = 'skipped' AND i.skip_reason = 'grading_failed')
  OR (i.state IN ('pending','claimed') AND i.attempts >= ?1 AND (i.claimed_until IS NULL OR i.claimed_until < ?2)))`;
const openSql = (p) => `SELECT r.id, r.item_id, i.state AS item_state, i.source_key, i.grade_id, ${p === "aux" ? "g.band, g.covered_ticker" : "NULL AS band, NULL AS covered_ticker"}, ${SPENT} AS spent,
    (SELECT json_extract(e.detail_json, '$.grade_id') FROM ask_events e WHERE e.request_id = r.id AND e.event = 'grade_again'
        AND json_extract(e.detail_json, '$.pipeline') = r.pipeline AND json_extract(e.detail_json, '$.item_id') = r.item_id ORDER BY e.id DESC LIMIT 1) AS old_grade,
    EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = r.id AND e.event = 'moved'
        AND e.id > COALESCE((SELECT MAX(n.id) FROM ask_events n WHERE n.request_id = r.id AND n.event = 'not_same'), 0)) AS moved
  FROM ask_requests r LEFT JOIN ${TABLE[p]} i ON i.id = r.item_id${p === "aux" ? " LEFT JOIN aux_grades g ON g.id = i.grade_id" : ""}
 WHERE r.state = 'queued' AND r.item_id IS NOT NULL AND r.pipeline = '${p}' ORDER BY r.id LIMIT ${SETTLE_MAX}`;
// An article that "Not the same article" put back in the queue has no request behind it any more, only that event: when its grading
// gives up it gets the grade it had. ?1 MAX_ATTEMPTS, ?2 now.
const LEFT = "json_extract(e.detail_json, '$.pipeline')";
const backSql = (p) => `UPDATE ${TABLE[p]} AS i SET state = 'graded', skip_reason = NULL, claim_id = NULL, claimed_until = NULL
  WHERE i.id IN (SELECT json_extract(e.detail_json, '$.item_id') FROM ask_events e WHERE e.event = 'not_same' AND ${LEFT} = '${p}') AND i.grade_id IS NOT NULL AND ${SPENT}`;
const SETTLE_SQL = Object.freeze({ open: `SELECT DISTINCT pipeline, 0 AS back FROM ask_requests WHERE state = 'queued' AND item_id IS NOT NULL
  UNION ALL SELECT DISTINCT ${LEFT}, 1 FROM ask_events e WHERE e.event = 'not_same'`,
  coverage: openSql("coverage"), aux: openSql("aux"), back: { coverage: backSql("coverage"), aux: backSql("aux") } });

// What became of one open request: null (still waiting), done, moved (to Coverage), or stuck with a reason. A request whose
// article went back for a new grade (its grade_again event keeps the old one's id) is done only with another grade.
function verdict(r) {
  const stuck = (reason) => ({ state: "stuck", reason });
  if (r.item_state == null) return stuck("gone");
  if (r.item_state !== "graded") return r.spent ? stuck("grading_failed") : r.item_state === "skipped" ? stuck("left_out") : null;
  // An Auxiliary grade "about a covered company" hides the card there, and an added article has no Coverage copy.
  if (r.source_key === ASK_SOURCE && r.band === "covered") return r.covered_ticker && !r.moved ? { state: "moved" } : stuck("covered");
  return r.old_grade == null || r.grade_id !== r.old_grade ? { state: "done" } : stuck("not_graded");
}

// The Coverage row of an added Auxiliary one: made from it, or an earlier one at the same address.
const SAME = `i.source_key = '${ASK_SOURCE}' AND (i.nm_rowid = a.nm_rowid OR i.url = a.url)`;
// A shown headline was made from the title: it goes when the title changes.
export const newHeadline = (row, from) => ["headline", "headline_tag"].map((c) => `${c} = CASE WHEN ${row}.title IS ${from}.title THEN ${row}.${c} END`).join(", ");
// Puts an added Auxiliary article on a covered company's Coverage page: one new pending row with the same text, made once, and
// every request about the article points at it. When the analyst had taken it off Coverage before, that same row comes back, as the article reads now. Its Auxiliary row stays where it is; a grade filed on that one is taken back, to
// be filed on the new one.
export const moveToCoverage = (db, itemId, ticker, at, actor) => [
  db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, affects, role, url, title, published, nm_first_seen, ingested_at, state, attempts, excerpt, excerpt_status, excerpt_at)
    SELECT a.nm_rowid, a.source_key, ?2, ?2, 'media', a.url, a.title, a.published, a.nm_first_seen, ?3, 'pending', 0, a.excerpt, a.excerpt_status, ?3
      FROM aux_items a WHERE a.id = ?1 AND a.source_key = '${ASK_SOURCE}' ON CONFLICT DO NOTHING`).bind(itemId, ticker, at),
  db.prepare(`UPDATE OR IGNORE items AS i SET url = a.url FROM aux_items a WHERE a.id = ?1 AND i.nm_rowid = a.nm_rowid AND i.state = 'skipped' AND i.named_via = 'owner:moved'`).bind(itemId),
  db.prepare(`UPDATE items AS i SET ticker = ?2, affects = ?2, state = 'pending', skip_reason = NULL, named_via = NULL, attempts = 0, title = a.title, ${newHeadline("i", "a")},
      excerpt = a.excerpt, excerpt_status = a.excerpt_status, excerpt_at = CASE WHEN i.excerpt IS a.excerpt THEN i.excerpt_at ELSE ?3 END
    FROM aux_items a WHERE a.id = ?1 AND i.nm_rowid = a.nm_rowid AND i.state = 'skipped' AND i.named_via = 'owner:moved'`).bind(itemId, ticker, at),
  ...unfileOn(db, { pipeline: "aux", item_id: itemId }, at),
  db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json)
    SELECT r.id, ?2, ?3, 'moved', json_object('pipeline', 'coverage', 'item_id', i.id) FROM aux_items a JOIN items i ON ${SAME}
      JOIN ask_requests r ON r.pipeline = 'aux' AND r.item_id = a.id WHERE a.id = ?1`).bind(itemId, at, actor),
  db.prepare(`UPDATE ask_requests AS r SET pipeline = 'coverage', item_id = i.id, ticker = i.ticker, entity = NULL, updated_at = ?2,
      state = CASE WHEN r.state = 'answered' OR r.cancelled_at IS NOT NULL THEN r.state ELSE 'queued' END, outcome = CASE WHEN r.outcome = 'failed' THEN 'added' ELSE r.outcome END
    FROM aux_items a JOIN items i ON ${SAME} WHERE a.id = ?1 AND r.pipeline = 'aux' AND r.item_id = a.id`).bind(itemId, at),
];

// Closes the requests whose grade has landed, or will not. A re-grade that ran out of tries puts its row back to graded with
// the grade it had, so its card never disappears (also one whose request turned out to be about another article). One indexed read when nothing is open, none with ASK off. Never throws.
export async function settleAsk(env, now = Date.now()) {
  if (!askOn(env)) return null;
  const out = { open: 0, done: 0, stuck: 0, moved: 0 };
  try {
    const at = nowIso(now);
    const due = ((await env.DB.prepare(SETTLE_SQL.open).all()).results || []).filter((r) => r.pipeline === "coverage" || r.pipeline === "aux");
    for (const { pipeline: p } of due.filter((r) => !r.back)) {
      for (const r of (await env.DB.prepare(SETTLE_SQL[p]).bind(MAX_ATTEMPTS, at).all()).results || []) {
        out.open++;
        const v = verdict(r);
        if (!v) continue;
        if (v.state === "moved") {
          // Two requests about one article: the first one's batch moved both.
          const done = await env.DB.batch(moveToCoverage(env.DB, r.item_id, r.covered_ticker, at, "zenith"));
          out.moved += done[0].meta.changes;
          continue;
        }
        const detail = { pipeline: p, item_id: r.item_id, ...(v.state === "done" ? { grade_id: r.grade_id } : { reason: v.reason }) };
        await env.DB.batch([
          env.DB.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT r.id, ?2, 'zenith', ?3, ?4 FROM ask_requests r WHERE r.id = ?1 AND r.state = 'queued'")
            .bind(r.id, at, v.state, JSON.stringify(detail)),
          ...(r.old_grade != null && v.reason === "grading_failed"
            ? [env.DB.prepare(`UPDATE ${TABLE[p]} AS i SET state = 'graded', skip_reason = NULL, claim_id = NULL, claimed_until = NULL
                WHERE i.id = ?3 AND i.grade_id IS NOT NULL AND ${SPENT}`).bind(MAX_ATTEMPTS, at, r.item_id)] : []),
          env.DB.prepare("UPDATE ask_requests SET state = ?2, outcome = CASE WHEN ?2 = 'stuck' THEN 'failed' ELSE outcome END, updated_at = ?3 WHERE id = ?1 AND state = 'queued'")
            .bind(r.id, v.state, at),
          // A new grade can turn or end what a suggested rule about this article says.
          ...(v.state === "done" && r.old_grade != null ? rulesFollow(env.DB, { pipeline: p, item_id: r.item_id }, await gradeInForce(env.DB, { pipeline: p, item_id: r.item_id }),
            (await original(env.DB, await byId(env.DB, p, r.item_id))).score, at, "zenith") : []),
        ]);
        out[v.state]++;
      }
    }
    for (const { pipeline: p } of due.filter((r) => r.back)) await env.DB.prepare(SETTLE_SQL.back[p]).bind(MAX_ATTEMPTS, at).run();
  } catch (e) {
    console.error("ask: settle failed", e?.name || "Error");
  }
  return out;
}

// --- Reads ------------------------------------------------------------------------------------------
// A request with what its article says now.
const REQUEST_SQL = `SELECT ${REQUEST_COLS.map((c) => `r.${c}`).join(", ")}, COALESCE(i.state, a.state) AS item_state, COALESCE(i.skip_reason, a.skip_reason) AS item_reason,
    COALESCE(i.url, a.url) AS item_url, COALESCE(i.title, a.title) AS item_title, i.ticker AS item_ticker, COALESCE(i.source_key, a.source_key) AS item_source, COALESCE(i.published, a.published) AS item_published,
    COALESCE(i.nm_first_seen, a.nm_first_seen) AS item_seen, COALESCE(g.score, ag.score) AS score, COALESCE(g.band, ag.band) AS band, ag.covered_ticker,
    COALESCE(g.read_source, ag.read_source) AS read_source, CASE WHEN COALESCE(i.id, a.id) IS NULL THEN NULL WHEN COALESCE(i.excerpt, a.excerpt) IS NULL THEN 'none'
      WHEN COALESCE(i.excerpt_status, a.excerpt_status) IN ('feed_summary','headline_only') THEN 'summary' ELSE 'text' END AS item_text
  FROM ask_requests r LEFT JOIN items i ON r.pipeline = 'coverage' AND i.id = r.item_id LEFT JOIN grades g ON g.id = i.grade_id
  LEFT JOIN aux_items a ON r.pipeline = 'aux' AND a.id = r.item_id LEFT JOIN aux_grades ag ON ag.id = a.grade_id WHERE r.universe_id = ?1`;

// The cards of articles, each with the label in force on it.
function cardSql(p, live, owner) {
  const cols = `i.id AS item_id, COALESCE(i.headline, i.title) AS title, i.title AS orig_title, i.headline_tag, i.url, i.source_key, i.nm_first_seen,
      g.score, g.band, g.event_type, g.why, g.read_source, f.label${owner ? ", f.owner_score" : ""}`;
  return p === "aux"
    ? `SELECT ${cols}, COALESCE(g.entity, i.entity_name) AS entity_name, i.entity_key, i.status FROM aux_items i LEFT JOIN aux_grades g ON g.id = i.grade_id
      LEFT JOIN aux_feedback f ON f.id = (SELECT MAX(x.id) FROM aux_feedback x WHERE x.item_id = i.id${andLive(live, "x", "aux")}) WHERE i.id IN (SELECT value FROM json_each(?1))`
    : `SELECT ${cols}, i.ticker, g.ticker AS grade_ticker, i.role FROM items i LEFT JOIN grades g ON g.id = i.grade_id
      LEFT JOIN feedback f ON f.id = (SELECT MAX(x.id) FROM feedback x WHERE x.item_id = i.id AND x.ticker = COALESCE(g.ticker, i.ticker)${andLive(live, "x", "coverage")}) WHERE i.id IN (SELECT value FROM json_each(?1))`;
}

// Requests that wait for the analyst: nothing could be read, or their article was given up on. They stand first, whatever their age.
const NEEDS_YOU = `(r.cancelled_at IS NULL AND (r.read_state IS 'needs_text' OR (r.kind = 'miss' AND r.state = 'stuck' AND (COALESCE(i.state, a.state) IS NULL OR COALESCE(i.state, a.state) = 'skipped' OR ag.band IS 'covered'))))`;
// When each request's article last went in the queue: what its grade is due from. Map of id to time; a request without one was
// asked about, and its own time counts.
const QUEUED = "('added','grade_again','moved','found')";
async function queuedAt(db, ids) {
  if (!ids.length) return new Map();
  return new Map(((await db.prepare(`SELECT request_id, MAX(at) AS at FROM ask_events WHERE event IN ${QUEUED} AND request_id IN (SELECT value FROM json_each(?1)) GROUP BY request_id`)
    .bind(JSON.stringify(ids)).all()).results || []).map((e) => [e.request_id, e.at]));
}

// The requests that went on with another link (ask-change.js otherLink): Map of id to the number of the one that took their place.
export async function wentOn(env, ids) {
  if (!ids.length) return new Map();
  return new Map(((await env.DB.prepare("SELECT request_id, json_extract(detail_json, '$.to') AS next FROM ask_events WHERE event = 'went_on' AND request_id IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(ids)).all()).results || []).map((e) => [e.request_id, { id: e.next, number: shownNumber(env, e.next) }]));
}
const TOGETHER_SQL = REQUEST_SQL.replace("SELECT ", "SELECT EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = r.id AND e.event = 'message' AND json_extract(e.detail_json, '$.apart') = 1) AS apart, ")
  + " AND r.created_at = ?2 AND r.input = ?3 AND r.id != ?4 AND r.kind != 'list' ORDER BY r.id LIMIT 10";
// Whether the page of the request's link refused to be read, as it stands now: an earlier link's refusal says nothing about this one.
function refusedOf(r, events) {
  const last = r.text_origin !== "headline" ? null : events.filter((e) => e.event === "read_text").map((e) => parse(e.detail_json)).find((d) => d.state === "refused" || d.state === "opened");
  return last?.state === "refused" && last.link === r.url ? { state: "refused", address: !r.title && r.item_title === addressTitle(last.link) } : {};
}
function leftOf(events) {
  const details = (name) => events.filter((e) => e.event === name).map((e) => parse(e.detail_json)), [its] = details("other_link");
  return { card: Boolean(its?.card), text: Boolean(its?.text) && !details("added_to").some((d) => d.text || d.pdf) };
}
// The rows that a statement with one list of ids gives for the articles of each pipeline: a Map of "pipeline:id" to its row. The rows name their id item_id.
async function ofBoth(db, sql, places) {
  const of = ["coverage", "aux"].map((p) => [p, [...new Set(places.filter((a) => a.pipeline === p).map((a) => a.item_id))]]).filter(([, ids]) => ids.length);
  const res = of.length ? await db.batch(of.map(([p, ids]) => db.prepare(sql(p)).bind(JSON.stringify(ids)))) : [];
  return new Map(res.flatMap((r, i) => (r.results || []).map((x) => [placeKey({ pipeline: of[i][0], item_id: x.item_id }), x])));
}

// Which requests are one message: those of one Send have its words and its time to the millisecond (ask-send.js), and one that goes on with
// another link keeps both (ask-change.js otherLink). A company asked for is always alone. TOGETHER_SQL asks the same.
const messageKey = (r) => (r.kind === "list" ? `list:${r.id}` : `${r.created_at} ${r.input}`);
// The requests of one message as they were sent. One that went on with another link has given its place to that one, and follows it: earlier.
function asSent(list) {
  const rows = [...list].sort((a, b) => a.id - b.id), before = new Map(rows.filter((r) => rows.some((x) => x.id === r.went?.id)).map((r) => [r.went.id, r]));
  const of = new Set([...before.values()]), out = [];
  const first = (r) => { let x = r; while (before.has(x.id)) x = before.get(x.id); return x.id; };
  for (const r of rows.filter((x) => !of.has(x)).sort((a, b) => first(a) - first(b))) {
    out.push(r);
    for (let x = before.get(r.id); x; x = before.get(x.id)) out.push({ ...x, earlier: true });
  }
  return out;
}

// What the Add news page draws: { needs_you: [request...], recent: [request...] (the newest others), current | null }. Each request
// has number, answer and queued_at. current: { request, asked, card, stuck, needs (why it could not be read, while it waits for the
// analyst), pdf (why the last PDF could not be read, when the read went on with the link), sent (whether a text was sent), search (its article's: { state, request_id, made_at }), noise (the grade in force says
// that nothing like it is looked for), message (messageOf), since (when Zenith first saw what it answered the request with), on (the article its grade is compared with: { score, copy, why (the grade's own sentence) }), learned (ask-learned.js), near (the stored news close
// to it that its look-up found), together (the other requests of the same message; apart: messageOf), refused ({ state, address: its headline is
// its address's }, when the site of its link did not let it be read), left (what is left of a request with another link whose place it took: { card, text: whether the text of that one came along and is still the one }) }. A cancelled request has went, the one that took its place, if any.
// look: for the newer look, which draws a message as one: messages, in place of recent ([request...] each, as asSent gives them; the newest message
// first, and every one that needs_you names among them), and open, one current for each request of the open message, in that order, with its sources and its rule (ask-follow.js).
export async function askPage(env, { id = null, who = null, now = Date.now(), look = false } = {}) {
  const universe = universeOf(who), db = env.DB;
  const stored = Number.isSafeInteger(id) && id > 0 ? await getRequest(db, id, universe) : null;
  // A message is LINKS_MAX articles at most, so these rows hold RECENT messages; with links that were corrected it can be a few less.
  const lists = await Promise.all([[NEEDS_YOU, RECENT], [`NOT ${NEEDS_YOU}`, look ? RECENT * LINKS_MAX : RECENT]].map(([w, most]) => db.prepare(`${REQUEST_SQL} AND ${w} ORDER BY r.id DESC LIMIT ${most}`).bind(universe).all()));
  const [needsYou, recent] = lists.map((x) => x.results || []);
  let rows = [...needsYou, ...recent, ...(stored ? [stored] : [])];
  const shown = look ? new Set([...new Set(recent.map(messageKey))].slice(0, RECENT).concat(needsYou.map(messageKey))) : null;
  if (look && rows.length) {
    // Every request of those messages, whatever its age and state.
    const wanted = new Map(rows.map((r) => [messageKey(r), r.created_at])), keys = new Set([...shown, ...(stored ? [messageKey(stored)] : [])]);
    rows = ((await db.prepare(`${REQUEST_SQL} AND r.created_at IN (SELECT value FROM json_each(?2))`).bind(universe, JSON.stringify([...new Set([...keys].map((k) => wanted.get(k)))])).all()).results || []).filter((r) => keys.has(messageKey(r)));
  }
  const numbered = async (list) => {
    const ids = list.map((r) => r.id), queued = await queuedAt(db, ids), went = await wentOn(env, list.filter((r) => r.cancelled_at).map((r) => r.id));
    return (await asNow(env, list)).map((r) => ({ ...r, number: shownNumber(env, r.id), queued_at: queued.get(r.id) ?? r.created_at, went: went.get(r.id) ?? null }));
  };
  const all = new Map((await numbered([...new Map(rows.map((r) => [r.id, r])).values()])).map((r) => [r.id, r])), said = (list) => list.map((r) => all.get(r.id)).filter(Boolean);
  const out = { needs_you: said(needsYou), ...(look ? {} : { recent: said(recent) }), current: null };
  const messages = look ? Map.groupBy(all.values(), messageKey) : null;
  if (look) out.messages = [...shown].map((k) => asSent(messages.get(k) ?? [])).filter((m) => m.length).sort((a, b) => Math.max(...b.map((r) => r.id)) - Math.max(...a.map((r) => r.id)));
  const mine = stored ? all.get(stored.id) : null, open = !mine ? [] : look ? asSent(messages.get(messageKey(mine))) : [mine];
  const currents = await currentsOf(env, open, { universe, now });
  if (look) out.open = currents;
  const at = open.findIndex((r) => r.id === mine?.id);
  if (at >= 0) {
    const { sources, rule, nothing, stopped, starting, ...current } = currents[at];
    if (!look) current.together = mine.kind === "list" ? [] : await numbered((await db.prepare(TOGETHER_SQL).bind(universe, mine.created_at, mine.input, mine.id).all()).results || []);
    Object.assign(out, { current, sources, rule, nothing, stopped, starting });
  }
  out.mine = currents.mine;
  return out;
}

// What the page says of each of these requests (askPage current), its sources among it (ask-follow.js); mine on the list itself: every followed source.
// However many there are, the number of reads is the same.
async function currentsOf(env, list, { universe, now }) {
  const db = env.DB, ids = JSON.stringify(list.map((r) => r.id)), placed = list.filter((r) => r.item_id && r.pipeline && r.item_state);
  if (!list.length) return Object.assign([], { mine: (await followPage(env, { universe, now })).mine });
  const [ev, texts] = (await db.batch([db.prepare("SELECT request_id, event, detail_json FROM ask_events WHERE request_id IN (SELECT value FROM json_each(?1)) ORDER BY id DESC").bind(ids),
    db.prepare("SELECT request_id FROM ask_texts WHERE request_id IN (SELECT value FROM json_each(?1))").bind(ids)])).map((x) => x.results || []);
  const eventsOf = Map.groupBy(ev, (e) => e.request_id), withText = new Set(texts.map((t) => t.request_id));
  const said = list.map((r) => { const events = eventsOf.get(r.id) ?? [], detail = (name) => parse(events.find((e) => e.event === name)?.detail_json); return { r, events, detail, asked: detail("asked") }; });
  const shown = placed.filter((r) => r.item_state !== "skipped"), cards = await ofBoth(db, (p) => cardSql(p, labelRemoveOn(env), ownerGradesOn(env)), shown);
  if (cards.size) { const kind = new Map([...cards].map(([k, c]) => [c, k.split(":")[0]])); await addLines(env, [...kind.keys()], (c) => kind.get(c)); }
  const stored = await rowsAt(db, [...placed, ...said.flatMap(({ asked }) => [...(asked.near ?? []), ...(asked.item_id ? [asked] : [])])]);
  // The article each grade is compared with: of a copy, the first one.
  const held = placed.map((r) => stored.get(placeKey(r))).filter(Boolean), firsts = await originals(db, held), on = new Map(held.map((row, i) => [placeKey(row), firsts[i]]));
  const about = await requestsOn(db, [...new Map(firsts.map((f) => [placeKey(f), f])).values()]), why = await ofBoth(db, (p) => `SELECT i.id AS item_id, g.why FROM ${TABLE[p]} i JOIN ${p === "aux" ? "aux_grades" : "grades"} g ON g.id = i.grade_id WHERE i.id IN (SELECT value FROM json_each(?1))`, firsts.filter((f) => f.grade_id && f.score != null));
  const each = said.map((x) => { const its = x.r.item_id && x.r.item_state ? on.get(placeKey(x.r)) ?? null : null; return { ...x, on: its, about: its ? about.get(placeKey(its)) ?? [] : [] }; });
  const learned = await learnedOf(env, each, now), searches = await searchesOf(db, list.filter((r) => r.item_id && r.pipeline));
  const search = (r) => (r.item_id ? searches.get(placeKey(r)) ?? null : null), follow = await followPage(env, { open: list.map((r) => ({ r, search: search(r) })), universe, now });
  return Object.assign(each.map(({ r, events, detail, asked, on, about }, i) => {
    const noPdf = events.find((e) => e.event === "added_to" || (e.event === "read_text" && parse(e.detail_json).state === "link")), message = events.findLast((e) => e.event === "message");
    // What the look-up found may be another row than the request's article now: one that was left out, and then added.
    const seen = !asked.item_id ? (r.kind === "miss" ? null : r.item_seen) : asked.item_id === r.item_id && asked.pipeline === r.pipeline ? r.item_seen : stored.get(placeKey(asked))?.nm_first_seen;
    return { request: r, asked, message: message ? messageIn(r.input, message.detail_json) : null, since: seen ?? asked.seen ?? null, card: r.item_id && r.item_state && r.item_state !== "skipped" ? cards.get(placeKey(r)) ?? null : null, stuck: r.state === "stuck" ? detail("stuck").reason || null : null,
      needs: r.read_state === "needs_text" ? detail("read_text").why || null : null, pdf: noPdf?.event === "read_text" ? parse(noPdf.detail_json).why : null, sent: withText.has(r.id),
      search: search(r), noise: isNoise((speaker(about.filter((x) => x.item_id === r.item_id)) ?? r).want_score), on: on ? { score: on.score ?? null, copy: on.item_id !== r.item_id, why: why.get(placeKey(on))?.why ?? null } : null,
      learned: learned[i].by ? { ...learned[i], by: shownNumber(env, learned[i].by) } : learned[i], undone: events.some((e) => e.event === "undone") ? detail("undone") : null,
      listed: detail("answered").answer ?? null, near: (asked.near ?? []).map((x) => stored.get(placeKey(x))).filter(Boolean).map((x) => ({ title: x.title, url: x.url, score: x.score, seen: x.nm_first_seen })),
      refused: refusedOf(r, events), left: leftOf(events), ...follow.open[i] };
  }), { mine: follow.mine });
}

// GET /v1/ask?since=<ISO>: the requests changed since then (without it, the last 200), oldest first, each with its events.
// more: the list stopped at its limit; ask again from the last row's updated_at.
export async function askRoute(env, url, who) {
  if (!askOn(env)) return json({ error: "not found" }, 404);
  const raw = url.searchParams.get("since");
  const since = raw ? Date.parse(raw) : NaN;
  if (raw && !Number.isFinite(since)) return json({ error: "since must be a date" }, 400);
  const universe = universeOf(who);
  const rows = (raw ? await env.DB.prepare(`${REQUEST_SQL} AND r.updated_at >= ?2 ORDER BY r.updated_at, r.id LIMIT ${LIST_MAX + 1}`).bind(universe, nowIso(since)).all()
    : await env.DB.prepare(`SELECT * FROM (${REQUEST_SQL} ORDER BY r.id DESC LIMIT 200) ORDER BY id`).bind(universe).all()).results || [];
  const list = rows.slice(0, LIST_MAX);
  const events = new Map(list.map((r) => [r.id, []]));
  if (list.length) {
    const all = (await env.DB.prepare("SELECT request_id, at, actor, event, detail_json FROM ask_events WHERE request_id IN (SELECT value FROM json_each(?1)) ORDER BY id")
      .bind(JSON.stringify(list.map((r) => r.id))).all()).results || [];
    for (const e of all) events.get(e.request_id).push({ at: e.at, actor: e.actor, event: e.event, detail: parse(e.detail_json) });
  }
  return json({ now: nowIso(), more: rows.length > LIST_MAX, requests: list.map((r) => ({ number: requestNumber(env, r.id), ...r, events: events.get(r.id) })) });
}
