// The Ask tab's one form (switch ASK, ask-mode.js): one message that holds up to five links and why they matter (ask-message.js), with
// a grade, and beside it a pasted text, a headline or a PDF. Each link is a request of its own: Send looks it up and adds it when Zenith
// does not have it. The fields of older pages (input with the link, why) go on working.
//
// The request is saved first and read afterwards, so a read that fails or is cut off never loses it. read_state says where it is:
//   reading     saved. askTick takes one that has stood for two minutes: a link or a text goes through the same steps again,
//               three tries in all; of a PDF nothing is stored, so it goes on with the link beside it, or asks for the text.
//   needs_text  no headline and no text could be read. The read_text event holds a fixed code for why (NEEDS).
//   ok          read. Its article is in a list (item_id), or was collected and is in neither list yet (outcome waiting): then
//               askTick finds it there, or adds it when both ingests have passed it over.
// The same form sent twice has one send_key, so it is one request. Sent texts are in ask_texts and reach the grader only as the
// article's own excerpt, and only with ASK_TEXT on. The article itself is stored by ask.js insertArticle.
import { json, nowIso } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { htmlToText, excerptInfo, pdfExcerpt, firstHeading, usableHeading, EXCERPT_CHARS, MIN_BODY_CHARS } from "./excerpt.js";
import { firstNamed, nameText } from "./own-names.js";
import { keepFetched } from "./doc-store.js";
import { pasteHopProblem } from "./earnings-net.js";
import { PDF_MAX_BYTES } from "./safe-fetch.js";
import { underLease } from "./minute-tick.js";
import { askOn, textsOn, extendMode, ASK_MAX } from "./ask-mode.js";
import { gradeChanges, openSearches } from "./ask-article.js";
import { ASK_SOURCE, OTHER, TABLE, alike, askSubmit, askedDetail, askedOf, best, byId, cleanUrl, closeStatement, contextOf, dateOf, entityFor, fromBoth, getRequest, headlineOk, hiddenAdd, httpsOf,
  insertArticle, isArticle, keyOf, knownAdd, lookUp, messageOf, openPage, original, outcomeOf, passedBoth, readBody, readPdf, readStatus, reasonOf, relatedTo, refuse, requestAnswer, siteOf, unopened } from "./ask.js";
import { neverOpen, urlClosed } from "./no-open.js";
import { LINKS_MAX, addressTitle, readMessage } from "./ask-message.js";
import { ADDRESS, isSite, readPaste, readSent, squash } from "./ask-paste.js";
export { readSent } from "./ask-paste.js";
export { addressTitle, readMessage } from "./ask-message.js";

export const TEXT_KEPT = 60_000; // characters of a sent or read text that ask_texts keeps
const STALE_MS = 2 * 60_000, TRIES = 3, PER_TICK = 5, WAITING_PER_TICK = 20;
export const READ_LEASE = "tick_lease:ask_read";
const PDF_MARK = "~"; // ask_texts.sha256 while a PDF is being read

// Why a request needs the analyst, as the read_text event keeps it. The page has the words.
export const NEEDS = Object.freeze(["site", "refused", "no_access", "x_post", "pdf_no_text", "pdf_locked", "pdf_not", "pdf_large", "pdf_stopped", "text_kept", "could_not_read"]);

// --- What was sent ----------------------------------------------------------------------------------
// The link field: { link } an article's address, { site } a website alone ("example.com"), or { error }.
export function readLink(value) {
  const s = String(value ?? "").trim();
  if (!s) return {};
  if (s.length > ASK_MAX.input) return { error: `this address is over ${ASK_MAX.input.toLocaleString("en-US")} characters` };
  if (!ADDRESS.test(s)) return { error: /^https?:/i.test(s) ? "that link is not a public web address" : "that is not a web address" };
  const link = /^https?:/i.test(s) ? s : `https://${s}`;
  let u = null;
  try { u = new URL(httpsOf(link)); } catch { /* refused below */ }
  if (!u || pasteHopProblem(u)) return { error: "that link is not a public web address" };
  return isSite(link) ? { site: link } : { link };
}
// A request's url is the article's address, or its website's alone, which names the publisher and is never looked up.
export const articleUrl = (r) => (r.url && !isSite(r.url) ? r.url : null);

const MB = 1024 * 1024;
// The attached file, checked by its size alone: { file } or { error }. file.take() gives its bytes once, and lets go of the form.
export function readFile(pdf) {
  if (!pdf || !pdf.size) return { file: null };
  if (pdf.size > PDF_MAX_BYTES) return { error: `This PDF is ${Math.ceil(pdf.size / MB)} MB. The limit is ${PDF_MAX_BYTES / MB} MB. Paste the text or the link instead.` };
  let held = pdf;
  return { file: { name: squash(pdf.name).slice(0, ASK_MAX.title), take: async () => { const f = held; held = null; return new Uint8Array(await f.arrayBuffer()); } } };
}

// The first line of a text that says something, as a headline.
const firstLine = (text) => squash(String(text ?? "").split("\n").map(squash).find(Boolean)).slice(0, ASK_MAX.title);
const wordCount = (text) => String(text).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
export const truthy = (v) => v === true || ["1", "on", "true", "yes"].includes(String(v ?? "").toLowerCase());
const isX = (url) => /^(?:x|twitter)\.com$/.test(siteOf(url));
export const originUrl = (id) => `zenith://request/${id}`; // the address of an article sent without one

// A page that shows only the start of a paid story: it says so itself, or it is short and ends in the prompt.
const PROMPT = /\b(?:subscribe|subscribers?|subscription|sign (?:in|up)|log ?in|register|create (?:an|a free) account|start your (?:free )?trial)\b/i;
export const isTeaser = (html, text) => /["']isAccessibleForFree["']\s*:\s*["']?false\b/i.test(html) || (text.length < 1500 && PROMPT.test(text.slice(-200)));

// --- Send -------------------------------------------------------------------------------------------
// Every POST /p/api/ask: a Send (kind miss with no request_id) here, the rest in ask.js askSubmit. body: the form's fields, pdf
// among them ({ name, size, arrayBuffer() }, a File). deps and who: askSubmit.
export async function askForm(env, body, who, deps = {}) {
  if (!askOn(env)) return json({ error: "not found" }, 404);
  if (body?.kind !== "miss" || ![undefined, null, ""].includes(body.request_id)) return askSubmit(env, body, who, deps);
  const ctx = contextOf(env, who, deps);
  const got = readSend(ctx, body);
  delete body.pdf; // the form's file is let go before it is parsed
  if (got.error) return json({ error: got.error }, got.status ?? 400);
  // One request for each link of the message, all saved before the first is read. What is not read in time is read by askTick.
  const saved = [], from = Date.now();
  for (const x of got.links.length > 1 ? got.links : [null]) saved.push(await save(ctx, x ? oneOf(got, x) : got));
  for (const [i, s] of saved.entries()) if (s.fresh && (!i || Date.now() - from < READ_FOR_MS)) await read(ctx, s.id, got.file);
  const answers = [];
  for (const s of saved) answers.push(await requestAnswer(ctx, who, s.id, s.fresh ? {} : null));
  return saved.length === 1 ? answers[0] : json({ ...(await answers[0].json()), requests: saved.map((s) => s.id) });
}
const READ_FOR_MS = 25_000; // how long one Send goes on to read its next article
// The request for one link of several. apart: it stood inside a sentence, so the grade that was sent is not put on it, and its page says so.
const oneOf = (got, { link, site, graded }) => ({ ...got, link: site ? null : link, url: link, want_score: graded ? got.want_score : null,
  message: { ...got.message, ...(!site && !graded && got.want_score !== null ? { apart: true } : {}) } });

const MESSAGE_MAX = 5000; // more than the longest address and the longest reason together
const NO_ARTICLE = "add the article's link, or paste its text under +";
function readSend(ctx, body) {
  if (body.message && typeof body.message !== "string") return refuse("the message must be text");
  if (body.message?.trim().length > MESSAGE_MAX) return refuse(`the reason is over ${ASK_MAX.why.toLocaleString("en-US")} characters`);
  // A text, a headline or a PDF beside it goes with the one article the grade is meant for; the links in its sentences stay in the reason.
  let msg = readMessage(body.message);
  if (msg.one && !body.link && (body.pdf?.size || String(body.input ?? "").trim())) msg = { ...msg, links: [msg.one.link], reason: msg.one.reason };
  if (msg.links.length > LINKS_MAX) return refuse(`this message has ${msg.links.length} links. Send up to ${LINKS_MAX} at a time`);
  // The limit of the reason counts the reason alone, never the address.
  const { fields: f, error } = readBody(msg.text ? { ...body, why: [msg.reason, body.why].filter(Boolean).join("\n") } : body, ctx.deps.tickers || [], { input: ASK_MAX.sent });
  if (error) return refuse(error);
  const { file, error: tooLarge } = readFile(body.pdf);
  if (tooLarge) return refuse(tooLarge, 413);
  const sent = readSent(f.input);
  if (sent.text && file) return refuse("send the text or the PDF, not both");
  const more = readLink(body.link);
  if (more.error) return refuse(more.error);
  const bad = msg.links.map((x) => readLink(x.link)).find((x) => x.error);
  if (bad) return refuse(bad.error);
  if (msg.links.length > 1 && (file || f.input || body.link)) return refuse("a text, a headline or a PDF goes with one link. Send the other links on their own");
  const its = msg.links[0]?.link ?? sent.link ?? (f.input && ADDRESS.test(f.input) ? f.input : null);
  let at = its ? readLink(its) : more;
  if (at.error) return refuse(at.error);
  if (at.site && more.link) at = more; // a website beside the link of an article names nothing the article does not
  const headline = headlineOk(sent.headline) ? sent.headline : "", alone = !sent.text && !file && !headline && !headlineOk(f.title ?? "");
  // A website alone is taken too (step: siteAlone). One that only stands in the words counts when there is nothing else.
  if (alone && !its && !more.link && !more.site && msg.named) at = readLink(msg.named);
  const { link = null, site = null } = at;
  if (alone && !link && !site) return refuse(body.message !== undefined && !f.input ? NO_ARTICLE : f.input ? "paste the article's link or its text, or its whole headline (three words or more)" : "paste a link or the article's text, or attach its PDF");
  // What stands beside a message and is no text (a headline, a link, both, a word; of a text its link) is kept behind it. A headline sent beside a PDF is the
  // request's own; beside a link it gives way to the page's, so that a pasted first paragraph never replaces that.
  const beside = (msg.text && (sent.text ? sent.link : f.input)) || "";
  return { ...f, title: f.title ?? (file && headline ? headline : null), link, links: msg.links, url: link ?? site, text: sent.text, file, keep_finding: extendMode(ctx.env) !== "off" && truthy(body.keep_finding) ? 1 : 0,
    send_id: typeof body.send_id === "string" && body.send_id ? body.send_id.slice(0, 80) : crypto.randomUUID(),
    message: msg.text ? { ...(beside ? { beside: beside.length } : {}), ...(sent.text ? { text: true } : {}), ...(file ? { file: file.name || "PDF" } : {}) } : null,
    label: msg.text ? [msg.text, beside].filter(Boolean).join("\n") : file ? file.name || "PDF" : sent.text ? firstLine(sent.text) : f.input ?? f.title ?? link ?? site };
}

// The row goes in first; the same form again finds it. { id, fresh }. A request that takes the place of another (ask-change.js otherLink) also has
// kept (that one's ask_texts row, when no newer text or PDF came), origin (its text_origin), created_at, and more: the statements of the same
// step, given the send_key of the new row.
export async function save(ctx, f, more = () => []) {
  const db = ctx.env.DB, at = nowIso(ctx.now);
  const bytes = f.file ? await f.file.take() : null, fileSha = bytes ? await sha256Hex(bytes) : null, textSha = f.kept?.sha256 ?? (f.text ? await sha256Hex(f.text) : null);
  if (bytes) f.file.bytes = bytes;
  const key = await sha256Hex(JSON.stringify([ctx.universe, f.send_id, f.input, f.url, fileSha, f.title, f.ticker, f.entity, f.why, f.want_score, f.grade_why, f.keep_finding, ...(f.message ? [f.label] : [])]));
  const urlKey = f.link ? await keyOf(cleanUrl(f.link)) : textSha ? `t:${textSha.slice(0, 16)}` : fileSha ? `f:${fileSha.slice(0, 16)}` : null;
  const [made] = await db.batch([
    db.prepare(`INSERT INTO ask_requests (universe_id, kind, input, url, url_key, title, ticker, entity, why, want_score, grade_why, keep_finding, text_origin, state, read_state, read_tries, send_key, created_at, updated_at)
      VALUES (?1, 'find', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'answered', 'reading', 1, ?13, ?15, ?14) ON CONFLICT DO NOTHING`)
      .bind(ctx.universe, f.label, f.url, urlKey, f.title, f.ticker, f.entity, f.why, f.want_score, f.grade_why, f.keep_finding, f.kept ? f.origin : f.text ? "pasted" : f.file ? "pdf" : null, key, at, f.created_at ?? at),
    ...(f.message ? [db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT r.id, ?2, ?3, 'message', ?4 FROM ask_requests r
      WHERE r.send_key = ?1 AND NOT EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = r.id AND e.event = 'message')`).bind(key, at, ctx.actor, JSON.stringify(f.message))] : []),
    // A typed headline is the analyst's own, also after the article gave the request one (ask-change.js otherLink).
    ...(f.title && headlineOk(f.title) ? [db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT r.id, ?2, ?3, 'added_to', '{"title":true}' FROM ask_requests r
      WHERE r.send_key = ?1 AND NOT EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = r.id AND e.event = 'added_to')`).bind(key, at, ctx.actor)] : []),
    ...(textSha || fileSha ? [db.prepare("INSERT INTO ask_texts (request_id, text, sha256, cut) SELECT id, ?2, ?3, ?4 FROM ask_requests WHERE send_key = ?1 ON CONFLICT DO NOTHING")
      .bind(key, f.text.slice(0, TEXT_KEPT), textSha ?? PDF_MARK, f.kept?.cut || f.text.length > TEXT_KEPT ? 1 : 0)] : []),
    ...more(key),
  ]);
  return { id: (await db.prepare("SELECT id FROM ask_requests WHERE send_key = ?1").bind(key).first()).id, fresh: made.meta.changes > 0 };
}

export const textOf = (db, id) => db.prepare("SELECT text, sha256, cut FROM ask_texts WHERE request_id = ?1").bind(id).first();
export const textStmt = (db, id, text, sha) => db.prepare(`INSERT INTO ask_texts (request_id, text, sha256, cut) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (request_id) DO UPDATE SET text = excluded.text, sha256 = excluded.sha256, cut = excluded.cut`).bind(id, text.slice(0, TEXT_KEPT), sha, text.length > TEXT_KEPT ? 1 : 0);
// A PDF that could not be read leaves the text there was before.
const unmark = (db, id) => [
  db.prepare(`DELETE FROM ask_texts WHERE request_id = ?1 AND sha256 = '${PDF_MARK}'`).bind(id),
  db.prepare(`UPDATE ask_texts SET sha256 = substr(sha256, 2) WHERE request_id = ?1 AND sha256 LIKE '${PDF_MARK}%'`).bind(id),
];
export const markPdf = (db, id) => db.prepare(`INSERT INTO ask_texts (request_id, text, sha256) VALUES (?1, '', '${PDF_MARK}')
    ON CONFLICT (request_id) DO UPDATE SET sha256 = '${PDF_MARK}' || sha256 WHERE sha256 NOT LIKE '${PDF_MARK}%'`).bind(id);

// --- Read -------------------------------------------------------------------------------------------
// Reads a saved request to the end. A step that throws leaves it as it is, and askTick tries again. Never throws.
export async function read(ctx, id, file = null) {
  try {
    if (!await step(ctx, id, file) && !await step(ctx, id)) throw new Error("the article was not stored");
    return true;
  } catch (e) {
    console.error("ask: a read stopped", e?.name || "Error");
    return false;
  }
}

const OPEN = "read_state = 'reading' AND cancelled_at IS NULL";
// The request waits for the analyst. One whose article is in a list already goes on with what it had.
// a: the look-up's answer, so that the page can say whether Zenith had it also when nothing could be read.
const needs = (ctx, r, why, a = null) => {
  const db = ctx.env.DB, at = nowIso(ctx.now);
  return db.batch([
    ...(a && !a.row ? [askedStmt(ctx, r, a)] : []),
    db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT id, ?2, ?3, 'read_text', ?4 FROM ask_requests WHERE id = ?1 AND ${OPEN}`)
      .bind(r.id, at, ctx.actor, JSON.stringify({ state: "needs_text", why })),
    ...unmark(db, r.id),
    db.prepare(`UPDATE ask_requests SET read_state = CASE WHEN item_id IS NULL THEN 'needs_text' ELSE 'ok' END, updated_at = ?2 WHERE id = ?1 AND ${OPEN}`).bind(r.id, at),
  ]);
};

// A website was sent and no article: it is noted on its request (r.url), which then asks for the link of one article there. This is where
// following the whole website begins, once Zenith does that. True: settled.
async function siteAlone(ctx, r) {
  await needs(ctx, r, "site");
  return true;
}

// A PDF gave no text. With a link the read goes on without the file, and the page says so (state "link"); without one the request
// asks. True: go on.
async function withoutPdf(ctx, r, why) {
  if (!articleUrl(r)) { await needs(ctx, r, why); return false; }
  const db = ctx.env.DB;
  await db.batch([
    db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT id, ?2, ?3, 'read_text', ?4 FROM ask_requests WHERE id = ?1 AND ${OPEN}`)
      .bind(r.id, nowIso(ctx.now), ctx.actor, JSON.stringify({ state: "link", why })),
    ...unmark(db, r.id),
  ]);
  return true;
}

// One pass over a saved request: true when it is settled (also when there is nothing left to do), false when another request
// about the same article was stored at the same moment, so that the next pass finds that one.
async function step(ctx, id, file = null) {
  const { env, now } = ctx, db = env.DB, deps = { ...ctx.deps, pdf: true };
  let r = await getRequest(db, id, ctx.universe), doc = null;
  if (!r || r.cancelled_at || r.read_state !== "reading") return true;
  if (file) {
    let bytes = file.bytes ?? await file.take();
    const sha = await sha256Hex(bytes);
    file.bytes = null;
    const reading = readPdf(bytes);
    bytes = null;
    doc = await reading;
    if (doc.why) {
      if (!await withoutPdf(ctx, r, doc.why)) return true;
      doc = null;
    } else await db.batch([textStmt(db, id, doc.text, sha), db.prepare(`UPDATE ask_requests SET text_origin = 'pdf' WHERE id = ?1 AND ${OPEN}`).bind(id)]);
    r = await getRequest(db, id, ctx.universe);
  }
  let stored = await textOf(db, id);
  if (stored?.sha256.startsWith(PDF_MARK)) {
    if (!await withoutPdf(ctx, r, "pdf_stopped")) return true;
    stored = await textOf(db, id);
  }
  const sent = stored ? { text: stored.text, origin: r.text_origin === "pdf" ? "pdf" : "pasted", pages: doc?.pages ?? null, title: doc?.title || firstLine(stored.text) } : null;
  if (r.item_id) return bringTo(ctx, r, sent);
  const link = articleUrl(r);

  // Typed in the form, or beside the link; of a message only the name of the PDF that came with it, or what stood beside it. A text brings its own
  // first line, a PDF without one its file's name. That name is all there is of a PDF that could not be read: it is sent text too, and
  // beside a link it names a file, not the page.
  const message = await messageOf(db, id), input = message ? message.file ?? message.beside : r.input;
  const typed = sent || ((r.text_origin === "pdf" || message?.file) && (link || !textsOn(env))) ? "" : input;
  const beside = link ? readPaste(typed).headline : "", alone = link ? "" : typed;
  const said = [r.title, sent?.title, beside, alone].map(squash).find(headlineOk) || "";
  // A short text under + beside a message may be the first words of the article and not its headline: a page the link led to elsewhere
  // then counts too when it is dated, as an article is.
  const loose = Boolean(message) && said !== "" && said === squash(beside);
  if (link && isX(link) && !said) { await needs(ctx, r, "x_post"); return true; }
  if (!link && r.url && !sent && !said && !r.title) return siteAlone(ctx, r);

  // Look it up: the same text or file sent before, else the address and the headline.
  // After "Not the same article" only an address counts. A request that took the place of others (ask-change.js otherLink) is never led back
  // to their articles by a headline.
  const [exact, except] = (await db.batch([db.prepare("SELECT 1 AS x FROM ask_events WHERE request_id = ?1 AND event = 'not_same' LIMIT 1").bind(id), db.prepare(LEFT_SQL).bind(id)])).map((x) => x.results || [])
    .map((list, i) => (i ? list.flatMap((x) => [x.nm_rowid, x.url]) : list.length > 0));
  const before = !link && r.url_key ? await knownAdd(db, r.url_key, id) : null;
  const had = before ? await byId(db, before.pipeline, before.item_id) : null;
  let a = had ? { outcome: outcomeOf(had), by: "text", row: had, reason: reasonOf(had), title: had.title }
    : await lookUp(env, { link, headline: said }, { ...deps, exact, except, loose }, now);
  // A page that refused to be read: the words of its address are looked up as its headline.
  const named = link && !a.row && a.page?.refused ? addressTitle(link) : "";
  if (named && !said && !exact && a.outcome === "not_collected") {
    const b = await lookUp(env, { link: null, headline: named }, { ...deps, except }, now);
    if (b.row) a = { ...b, page: a.page };
  }
  if (!a.row && a.outcome === "not_collected") a.near = await relatedTo(env, said || a.page?.title || (link && addressTitle(link)) || "", now);
  if (a.row && (a.outcome !== "filtered" || hiddenAdd(a.row))) return attach(ctx, r, a, sent);
  if (!a.row && a.outcome === "waiting") { await settle(ctx, r, a, sent); return true; }

  // Zenith does not have it, or left it out: add it.
  let page = a.page ?? (link ? await openPage(env, link, said, deps) : null);
  const why = page?.why, closed = Boolean(page?.closed);
  if (page && (!page.read || (!page.pages && !isArticle(link, said, page, now) && !(loose && dateOf(page.html, now) !== null)))) page = null;
  const mine = !sent || !textsOn(env) ? [] : [sent.title, sent.origin === "pdf" ? (message ? message.file ?? "" : input) : ""]; // the first line and the file's name are sent text too
  const collected = a.by === "url" || a.by === "news" ? a.found : ""; // left out, and at this very address
  const title = ([r.title, mine[0], page?.title, beside, alone, collected].map(squash).find(headlineOk) || [r.title, mine[0], page?.title, mine[1], collected].map(squash).find(Boolean) || named).slice(0, ASK_MAX.title);
  const refused = Boolean(a.page?.refused);
  if (!title) { await needs(ctx, r, sent ? "text_kept" : why || (refused ? "refused" : "no_access"), a); return true; }
  const url = page?.url ?? link ?? originUrl(id), key = link ? await keyOf(cleanUrl(url)) : r.url_key;
  const known = key ? await knownAdd(db, key, id) : null;
  if (known?.hidden) { const row = await byId(db, known.pipeline, known.item_id); return attach(ctx, r, { ...a, outcome: outcomeOf(row), row, reason: reasonOf(row) }, sent); }
  const body = bodyOf(env, sent, page, title), cut = excerptOf(body, title);
  const ticker = known ? known.ticker ?? null : r.ticker ?? firstNamed(nameText({ title, body: body.text }), deps.tickers || []);
  const to = ticker ? null : known ? { ...OTHER, entity_name: known.entity_name } : publisherOf(r, page);
  const at = nowIso(now), status = readStatus(cut.excerpt, closed);
  const stmt = (p) => db.prepare(`UPDATE ${TABLE[p]} SET excerpt = ?2, excerpt_status = ?3${p === "coverage" ? ", excerpt_at = ?4" : ""} WHERE state = 'pending' AND source_key = '${ASK_SOURCE}' AND ?2 IS NOT NULL
      AND id = (SELECT item_id FROM ask_requests WHERE id = ?1 AND pipeline = '${p}' AND kind = 'miss')`).bind(id, cut.excerpt, status, ...(p === "coverage" ? [at] : []));
  const after = await insertArticle(ctx, r, { url, key, title, published: page?.html ? dateOf(page.html, now) : null, excerpt: cut.excerpt, status, ticker, to, known, read: Boolean(page), guessed: title === named },
    { before: [askedStmt(ctx, r, a), ...(refused ? [shutStmt(ctx, id, link, true)] : [])], after: [...(known ? [stmt(known.pipeline)] : []),
      db.prepare(`UPDATE ask_requests SET read_state = 'ok', text_origin = ?2, words_read = ?3 WHERE id = ?1 AND ${OPEN} AND kind = 'miss'`).bind(id, cut.excerpt ? body.origin : "headline", cut.excerpt ? wordCount(body.text) : null)] });
  if (!after) return Boolean((await getRequest(db, id, ctx.universe))?.cancelled_at);
  await keepText(env, { pipeline: after.pipeline, item_id: after.item_id, at, title, status }, body, cut, now);
  return true;
}

// The articles of the requests whose place request ?1 took, wherever they stand now, and those that were not the ones meant.
const BEFORE = "(SELECT j.value FROM ask_events o, json_each(o.detail_json, '$.from') j WHERE o.request_id = ?1 AND o.event = 'other_link')";
const LEFT_SQL = `WITH x AS (SELECT pipeline, item_id FROM ask_requests WHERE id IN ${BEFORE} AND item_id IS NOT NULL
    UNION SELECT json_extract(detail_json, '$.pipeline'), json_extract(detail_json, '$.item_id') FROM ask_events WHERE event = 'not_same' AND request_id IN ${BEFORE})
  SELECT i.nm_rowid, i.url FROM x JOIN items i ON x.pipeline = 'coverage' AND i.id = x.item_id UNION SELECT a.nm_rowid, a.url FROM x JOIN aux_items a ON x.pipeline = 'aux' AND a.id = x.item_id`;

// Whose article it is when no covered company is named: what was typed, else the publisher, else nobody's yet.
export const publisherOf = (r, page) => {
  if (r.entity && r.entity !== OTHER.entity_name) return entityFor(r.entity);
  const url = page?.url || r.url;
  return url ? entityFor(page?.site || siteOf(url)) : OTHER;
};

// The article's text: what was sent, where the grader may have it and it is long enough to be the article, else what the page gave.
// origin: whose it is. An unread or paid page gives none.
function bodyOf(env, sent, page, title) {
  if (isEnough(env, sent, title)) return { ...sent, heading: "" };
  if (page?.pages) return { text: page.text, pages: page.pages, origin: "pdf", heading: "" };
  const text = page ? htmlToText(page.html) : "";
  if (text && !isTeaser(page.html, text)) return { text, origin: "page", heading: firstHeading(page.html), named: page.title };
  return sent && textsOn(env) ? { ...sent, heading: "" } : { text: "", origin: "headline" };
}
// Whether a sent text ({ text, title }) can stand as the article's own, so that its page is not needed.
const isEnough = (env, sent, title) => Boolean(sent) && textsOn(env) && excerptOf(sent, title).excerpt !== null;
// The part of a text the grader reads: { excerpt (null: too short to be the article), cap, anchored }.
function excerptOf(body, title) {
  const cut = body.pages ? { excerpt: pdfExcerpt(body.pages), cap: EXCERPT_CHARS, anchored: false } : excerptInfo(body.text, body.named || title, usableHeading(body.heading) ? body.heading : "");
  return cut.excerpt.length >= MIN_BODY_CHARS ? cut : { ...cut, excerpt: null };
}
// The full text of a Coverage article is kept beside its excerpt, as for any page read (DOC_STORE). Never throws.
const keepText = (env, row, body, cut, now) => (cut.excerpt && row.pipeline === "coverage" ? keepFetched(env, [{ ...row, excerpt: cut.excerpt, cap: cut.cap,
  doc: body.pages ? { kind: "pdf", pages: body.pages } : { kind: "page", text: body.text, heading: body.heading, anchored: cut.anchored } }], now) : null);

// The answer, once: a second run of the same step adds no second event.
const askedStmt = (ctx, r, a) => ctx.env.DB.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT id, ?2, ?3, 'asked', ?4 FROM ask_requests r WHERE id = ?1 AND ${OPEN}
    AND ?4 IS NOT (SELECT e.detail_json FROM ask_events e WHERE e.request_id = r.id AND e.event = 'asked' ORDER BY e.id DESC LIMIT 1)`).bind(r.id, nowIso(ctx.now), ctx.actor, JSON.stringify(askedDetail(a)));

// Stores the answer of a request whose article is not added: Zenith has it (a.row), or has it on its way. Only then, and at the very
// address that was sent, is its headline kept on the request: title goes to the grader, so it never holds the first line of a sent
// text or the headline of an article that only looked the same. goesOn: the read is not over yet.
function settle(ctx, r, a, sent, { more = [], goesOn = false } = {}) {
  const db = ctx.env.DB, row = a.row;
  return db.batch([askedStmt(ctx, r, a), ...more,
    db.prepare(`UPDATE ask_requests SET read_state = ?9, outcome = ?2, pipeline = ?3, item_id = ?4, title = COALESCE(title, ?5), state = ?6, words_read = ?7, updated_at = ?8 WHERE id = ?1 AND ${OPEN}`)
      .bind(r.id, row && hiddenAdd(row) ? "waiting" : a.outcome, row?.pipeline ?? null, row?.item_id ?? null, (!row && a.by === "news" && squash(a.found).slice(0, ASK_MAX.title)) || null,
        // A row on its way to Coverage is settled like one that waits for its grade.
        row && hiddenAdd(row) ? "queued" : "answered", sent && textsOn(ctx.env) ? wordCount(sent.text) : null, nowIso(ctx.now), goesOn ? "reading" : "ok")]);
}
// Zenith has the article: the reasons and the grade are kept on it, and the newest grade is the one that counts. A text goes on to
// an article that was read by its headline only.
async function attach(ctx, r, a, sent) {
  const db = ctx.env.DB, row = a.row, on = { pipeline: row.pipeline, item_id: row.item_id }, goesOn = lacksText(ctx.env, row, sent, a.by);
  const { want_score: mine } = await getRequest(db, r.id, ctx.universe); // as it is now: it may have been changed while the page was read
  await settle(ctx, r, a, sent, { goesOn, more: mine == null ? [] : await gradeChanges(db, on, r.id, mine, (await original(db, row)).score, nowIso(ctx.now), ctx.actor) });
  if (!goesOn) return true;
  const now = await getRequest(db, r.id, ctx.universe);
  return now.cancelled_at || now.read_state !== "reading" ? true : bringTo(ctx, now, sent);
}
// Whether a sent text ({ text, title }) is what this article (a row of ask.js) lacks. One matched by nearly its address may be
// another article, so there the text has to carry its headline.
const lacksText = (env, row, sent, by) => !row.body && isEnough(env, sent, row.title) && (by !== "near" || alike(sent.title, row.title));
// The same for a text pasted on the article's own request.
export const textFits = (env, row, text) => lacksText(env, row, { text }, null);

// --- More for an article that is in a list ----------------------------------------------------------
export const CLAIMED = "(state = 'claimed' AND claimed_until > ?)";
// Brings a text, a headline or a link sent later (ask-change.js add_to) to the article itself, and puts it back in the queue once,
// with its grade meanwhile. While Claude is grading it, it waits for askTick. Always true: there is nothing to look up, and the request
// stays with this article. Only "Not the same article" (ask-change.js) takes it off again.
async function bringTo(ctx, r, sent) {
  const { env, now } = ctx, db = env.DB, T = TABLE[r.pipeline], at = nowIso(now);
  const row = await heldRow(db, r);
  if (row?.state === "claimed" && row.claimed_until > at) return true;
  const added = row?.source_key === ASK_SOURCE, link = articleUrl(r);
  // A headline that is only the words of the article's address gives way to the one of a text or of the page.
  const guessed = added && !r.title && row.title === addressTitle(row.url), its = guessed && sent && textsOn(env) ? squash(sent.title) : "";
  const said = (added && r.title) || (headlineOk(its) ? its : ""), known = said || (guessed ? "" : row?.title) || "";
  let page = null, shut = null, closed = Boolean(row) && neverOpen(row); // closed: the page of its address is never opened (no-open.js)
  if (row && link && !row.excerpt && added && !isEnough(env, sent, said || row.title)) {
    page = await openPage(env, link, known, { ...ctx.deps, pdf: true });
    shut = shutStmt(ctx, r.id, link, Boolean(page.refused));
    closed = Boolean(page.closed) || (closed && !page.read);
    if (page.why || !page.read || (!page.pages && !isArticle(link, known, page, now))) page = null;
  }
  if (added && link && !closed) closed = urlClosed(link) || await unopened(env, link); // its text is there, so its page was not asked for
  const title = (said || (guessed && [page?.title].map(squash).find(headlineOk)) || row?.title || "").slice(0, ASK_MAX.title);
  const body = bodyOf(env, sent, page, title), cut = excerptOf(body, title);
  const newText = cut.excerpt && cut.excerpt !== row?.excerpt, newTitle = row && title !== row.title;
  const url = row && added && link && row.url?.startsWith("zenith://") ? link : null, entity = row && added && r.url && row.entity_key === OTHER.entity_key ? publisherOf(r, page) : null;
  const set = { ...(newText ? { excerpt: cut.excerpt } : {}), ...(newTitle ? { title } : {}), ...(url ? { url } : {}), ...(entity ? { entity_key: entity.entity_key } : {}) };
  const back = `(SELECT 1 FROM ${T} i WHERE i.id = ?2 AND NOT ${CLAIMED.replace("?", "?3").replace(/\b(state|claimed_until)\b/g, "i.$1")})`;
  const done = [
    // The article is not this request's own: what stood there is kept, for "Not the same article".
    ...(row && row.nm_rowid !== -r.id && Object.keys(set).length ? [db.prepare(`UPDATE ask_requests SET brought_json = ?4 WHERE id = ?1 AND ${OPEN} AND EXISTS ${back}`).bind(r.id, r.item_id, at, JSON.stringify(broughtTo(row, r.pipeline, set)))] : []),
    ...(row && newText || newTitle ? [
    db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT ?1, ?3, ?4, 'grade_again', json_object('pipeline', '${r.pipeline}', 'item_id', i.id, 'grade_id', i.grade_id)
      FROM ${T} i WHERE i.id = ?2 AND i.state = 'graded'`).bind(r.id, r.item_id, at, ctx.actor),
    db.prepare(`UPDATE ${T} SET state = 'pending', skip_reason = NULL, claim_id = NULL, claimed_until = NULL, attempts = 0, title = ?2${newTitle ? ", headline = NULL, headline_tag = NULL" : ""}
      ${newText ? `, excerpt = ?4, excerpt_status = '${readStatus(cut.excerpt, closed)}'${r.pipeline === "coverage" ? ", excerpt_at = ?3" : ""}` : ""} WHERE id = ?1 AND NOT ${CLAIMED.replace("?", "?3")}`).bind(r.item_id, title, at, ...(newText ? [cut.excerpt] : [])),
    db.prepare(`UPDATE ask_requests SET state = 'queued', kind = CASE kind WHEN 'miss' THEN 'miss' ELSE 'grade' END, outcome = CASE kind WHEN 'miss' THEN 'added' ELSE 'adjusted' END
      WHERE id = ?1 AND ${OPEN} AND EXISTS ${back}`).bind(r.id, r.item_id, at)] : []),
  ...(url ? [db.prepare(`UPDATE OR IGNORE ${T} SET url = ?2 WHERE id = ?1 AND url LIKE 'zenith://%'`).bind(r.item_id, url)] : []),
  ...(added && closed && !newText ? [closeStatement(db, r.pipeline, r.item_id)] : []),
  ...(entity ? [db.prepare("UPDATE aux_items SET entity_key = ?2, entity_name = ?3, status = ?4 WHERE id = ?1 AND entity_key = ?5").bind(r.item_id, entity.entity_key, entity.entity_name, entity.status, OTHER.entity_key)] : []),
  ...(shut ? [shut] : []),
  db.prepare(`UPDATE ask_requests SET read_state = 'ok', updated_at = ?3, text_origin = COALESCE(?4, text_origin), words_read = COALESCE(?5, words_read) WHERE id = ?1 AND ${OPEN} AND EXISTS ${back}`)
    .bind(r.id, r.item_id, at, cut.excerpt ? body.origin : sent && !textsOn(env) ? (row?.excerpt ? "page" : "headline") : null, cut.excerpt ? wordCount(body.text) : sent && textsOn(env) ? wordCount(sent.text) : null)];
  await db.batch(done);
  if (newText) await keepText(env, { pipeline: r.pipeline, item_id: r.item_id, at, title, status: readStatus(cut.excerpt, closed) }, body, cut, now);
  return true;
}
// Whether the page of a request's link refused to be read, for its page: written when it refuses, and when it opens after all.
const shutStmt = (ctx, id, link, refused) => ctx.env.DB.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT r.id, ?2, ?3, 'read_text', json_object('state', ?4, 'link', ?5) FROM ask_requests r
  WHERE r.id = ?1 AND ${OPEN} AND ?4 != COALESCE((SELECT json_extract(e.detail_json, '$.state') FROM ask_events e WHERE e.request_id = r.id AND e.event = 'read_text' AND json_extract(e.detail_json, '$.link') = ?5 ORDER BY e.id DESC LIMIT 1), 'opened')`)
  .bind(id, nowIso(ctx.now), ctx.actor, refused ? "refused" : "opened", link);

// What a request may change on an article, each with the columns that go with it; and what follows from the text and the headline.
const HELD = Object.freeze({ excerpt: ["excerpt", "excerpt_status", "excerpt_at"], title: ["title"], url: ["url"], entity_key: ["entity_key", "entity_name", "status"] });
const READ = Object.freeze(["headline", "headline_tag", "headline_at", "grade_id", "state"]);
const isRead = (keys) => keys.includes("excerpt") || keys.includes("title");
const heldRow = (db, r) => db.prepare(`SELECT i.id, i.nm_rowid, i.source_key, i.claimed_until, i.excerpt, i.excerpt_status, i.title, i.url, ${READ.map((c) => `i.${c}`).join(", ")},
    ${r.pipeline === "aux" ? "i.entity_key, i.entity_name, i.status" : "i.excerpt_at"}, q.brought_json FROM ${TABLE[r.pipeline]} i JOIN ask_requests q ON q.id = ?2 WHERE i.id = ?1`).bind(r.item_id, r.id).first();
// The parts of an article that are still as a request left them.
const stillIts = (row, brought) => Object.keys(brought?.set ?? {}).filter((k) => row[k] === brought.set[k]);
// brought_json: { pipeline, set (what this request puts there), was (what stood there before it first did) }.
function broughtTo(row, pipeline, set) {
  const before = row.brought_json ? JSON.parse(row.brought_json) : null, its = stillIts(row, before), was = {};
  for (const c of [...Object.values(HELD).flat(), ...READ]) if (c in row) was[c] = row[c];
  for (const c of [...its.flatMap((k) => HELD[k]), ...(isRead(its) ? READ : [])]) if (c in before.was) was[c] = before.was[c];
  return { pipeline, set: { ...Object.fromEntries(its.map((k) => [k, before.set[k]])), ...set }, was };
}
// Takes what this request brought off an article that turns out to be another one (ask-change.js notSame, otherLink): what stood there before
// is back, unless something newer stands there now. An article that was not graded with it gets its grade back at once, any other is
// graded again: the requests that were done with it wait for that grade, and the text of another one takes the empty place with the next tick.
// False while Claude is grading it: nothing changed.
export async function takeOff(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), row = await heldRow(db, r), brought = row?.brought_json ? JSON.parse(row.brought_json) : null;
  const its = row ? stillIts(row, brought) : [];
  if (!its.length) return true;
  const again = isRead(its), { was } = brought, cols = [...its.flatMap((k) => HELD[k]), ...(again ? READ.slice(0, 3) : [])].filter((c) => c in was && c in row);
  const same = was.state === "graded" && was.grade_id != null && was.grade_id === row.grade_id && brought.pipeline === r.pipeline;
  const done = await db.prepare(`UPDATE ${TABLE[r.pipeline]} SET ${cols.map((c, i) => `${c} = ?${i + 3}`).join(", ")}${again ? `, skip_reason = NULL, claim_id = NULL, claimed_until = NULL, attempts = 0,
      state = CASE WHEN ${same ? 1 : 0} = 1 AND NOT EXISTS (SELECT 1 FROM ask_requests o WHERE o.pipeline = '${r.pipeline}' AND o.item_id = ?1 AND o.id != ${Number(r.id)} AND o.state = 'queued' AND o.cancelled_at IS NULL) THEN 'graded' ELSE 'pending' END` : ""}
    WHERE id = ?1 AND NOT ${CLAIMED.replace("?", "?2")}`).bind(r.item_id, at, ...cols.map((c) => was[c])).run();
  if (!done.meta.changes) return false;
  const others = `q.pipeline = ?1 AND q.item_id = ?2 AND q.id != ?3`, on = `SELECT 1 FROM ${TABLE[r.pipeline]} i WHERE i.id = ?2`;
  if (again) await db.batch([
    db.prepare(`UPDATE ask_requests AS q SET state = 'queued' WHERE ${others} AND q.state = 'done' AND EXISTS (${on} AND i.state = 'pending')`).bind(r.pipeline, r.item_id, r.id),
    db.prepare(`UPDATE ask_requests SET read_state = 'reading', read_tries = 1, updated_at = ?4 WHERE id = (SELECT MAX(q.id) FROM ask_requests q JOIN ask_texts t ON t.request_id = q.id
        WHERE ${others} AND q.cancelled_at IS NULL AND q.read_state = 'ok') AND EXISTS (${on} AND i.excerpt IS NULL)`).bind(r.pipeline, r.item_id, r.id, at),
  ]);
  return true;
}

// --- The tick ---------------------------------------------------------------------------------------
// Runs after both ingests on every minute and full tick, whatever ASK_EXTEND says. With ASK off it reads nothing, with nothing due
// it is two reads of short indexes. Finishes the reads that stopped, and settles the articles that were collected and in neither
// list. With ASK_EXTEND on it also opens the searches that were asked for. Never throws.
export async function askTick(env, deps = {}) {
  if (!askOn(env)) return null;
  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  try {
    const db = env.DB, at = nowIso(now);
    const held = ["coverage", "aux"].map((p) => `EXISTS (SELECT 1 FROM ${TABLE[p]} i WHERE r.pipeline = '${p}' AND i.id = r.item_id AND i.state = 'claimed' AND i.claimed_until > ?2)`).join(" OR ");
    const [stopped, loose] = (await db.batch([
      db.prepare(`SELECT r.id, r.universe_id, r.read_tries, r.updated_at FROM ask_requests r WHERE r.read_state = 'reading' AND r.updated_at <= ?1 AND r.cancelled_at IS NULL AND NOT (${held}) ORDER BY r.updated_at LIMIT ${PER_TICK}`)
        .bind(nowIso(now - STALE_MS), at),
      db.prepare(`SELECT r.id, r.universe_id FROM ask_requests r WHERE r.read_state = 'ok' AND r.item_id IS NULL AND r.cancelled_at IS NULL ORDER BY r.id LIMIT ${WAITING_PER_TICK}`),
    ])).map((x) => x.results || []);
    if (!stopped.length && !loose.length && extendMode(env) !== "on") return { read: 0, found: 0 };
    return await underLease(db, READ_LEASE, async () => {
      const ctx = { env, deps, now, actor: "zenith" }, out = { read: 0, found: 0 };
      for (const r of loose) if (await findLoose({ ...ctx, universe: r.universe_id }, r.id)) out.found++;
      for (const r of stopped) {
        const c = { ...ctx, universe: r.universe_id };
        // The try is counted before it, so a read that ends the Worker cannot come back for ever.
        const mine = await db.prepare("UPDATE ask_requests SET read_tries = read_tries + 1, updated_at = ?2 WHERE id = ?1 AND read_state = 'reading' AND updated_at = ?3").bind(r.id, at, r.updated_at).run();
        if (!mine.meta.changes) continue;
        if (r.read_tries >= TRIES) await needs(c, r, "could_not_read");
        else await read(c, r.id);
        out.read++;
      }
      if (extendMode(env) === "on") out.searches = await openSearches(env, now);
      return out;
    }, { now });
  } catch (e) {
    console.error("ask: tick failed", e?.name || "Error");
    return null;
  }
}

// An article that was collected and stood in neither list: found in one now, or passed over by both ingests (or left out by one),
// and then it is added.
async function findLoose(ctx, id) {
  const db = ctx.env.DB, r = await getRequest(db, id, ctx.universe), { nm, by } = await askedOf(db, id);
  const row = nm == null ? null : await best(db, await fromBoth(db, "i.nm_rowid = ?1", [nm]));
  if (row && outcomeOf(row) !== "filtered") {
    const at = nowIso(ctx.now), on = { pipeline: row.pipeline, item_id: row.item_id };
    const kept = row.body ? null : await textOf(db, id), goesOn = lacksText(ctx.env, row, kept && { text: kept.text, title: firstLine(kept.text) }, by);
    await db.batch([
      db.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (?1, ?2, ?3, 'found', ?4)").bind(id, at, ctx.actor, JSON.stringify(on)),
      ...(r.want_score == null ? [] : await gradeChanges(db, on, id, r.want_score, row.score, at, ctx.actor)),
      db.prepare(`UPDATE ask_requests SET pipeline = ?2, item_id = ?3, updated_at = ?4${goesOn ? ", read_state = 'reading', read_tries = 1" : ""} WHERE id = ?1 AND item_id IS NULL AND cancelled_at IS NULL`).bind(id, row.pipeline, row.item_id, at),
    ]);
    if (goesOn) await read(ctx, id);
    return true;
  }
  if (!row && nm != null && nm > await passedBoth(db)) return false;
  await db.prepare("UPDATE ask_requests SET read_state = 'reading', read_tries = 1, updated_at = ?2 WHERE id = ?1 AND item_id IS NULL AND cancelled_at IS NULL").bind(id, nowIso(ctx.now)).run();
  return read(ctx, id);
}
