// What an analyst may change on a request they sent (POST /p/api/ask/change, switch ASK): { request_id, do, ...fields }.
//   add_to        a text, a PDF, a link, a headline or another company, in any state (ask-send.js reads them). Another link than the one of a
//                 request that has its article is another article, and a request of its own (otherLink)
//   edit          the grade and both reasons, whichever of the three the form holds
//   cancel        until its search is live: nothing more happens for it, and the article stays an ordinary card
//   not_same      the article Zenith matched by its headline or by nearly its address is another one: add this one
//   find_more     look for more news like it after all
//   remove_grade  the analyst's grade on this article is taken back
//   undo, narrow, take_everything, stop_source, resume_source, keep_source, keep_rule, rule_off   ask-source-change.js
// Each compares what it would write with what is stored, so a second tap changes nothing. DO is the whole list: a step that needs
// another module puts its own handler in. A handler gets (ctx, r, body) and gives { changed, id? (another request than r, which the answer is about) } or { error, status }.
import { json, nowIso } from "./lib.js";
import { sha256Hex } from "./ledger.js";
import { askOn, extendMode, ASK_MAX } from "./ask-mode.js";
import { draftsEnd, gradeChanges, gradeInForce, postsGo, rulesEnd, rulesFollow, searchEnds, searchOf, unfile, unfileOn } from "./ask-article.js";
import { ASK_SOURCE, askedOf, byId, cleanUrl, contextOf, getRequest, headlineOk, keyOf, moveToCoverage, newHeadline, original, parse, readBody, refuse, requestAnswer, requestsAbout, wentOn } from "./ask.js";
import { release, stopInFeed } from "./ask-apply.js";
import { SOURCE_DO } from "./ask-source-change.js";
import { CLAIMED, articleUrl, markPdf, publisherOf, read, readFile, readLink, save, takeOff, textFits, textOf, textStmt } from "./ask-send.js";

const same = { changed: false }, done = { changed: true };
const event = (ctx, id, name, detail = {}) => ctx.env.DB.prepare("INSERT INTO ask_events (request_id, at, actor, event, detail_json) VALUES (?1, ?2, ?3, ?4, ?5)")
  .bind(id, nowIso(ctx.now), ctx.actor, name, JSON.stringify(detail));
const articleOf = (r) => (r.item_id && r.pipeline ? { pipeline: r.pipeline, item_id: r.item_id } : null);
const zenithsGrade = async (db, a) => { const row = await byId(db, a.pipeline, a.item_id); return row ? (await original(db, row)).score : null; };
const GRADING = "Claude is grading that article now. Try again in a few minutes";
const empty = (v) => v === undefined || v === null || v === "";

async function addTo(ctx, r, body) {
  const db = ctx.env.DB, tickers = ctx.deps.tickers || [], at = nowIso(ctx.now);
  const { fields: f, error } = readBody({ kind: "miss", title: body.title, input: body.text }, tickers, { input: ASK_MAX.sent });
  if (error) return refuse(error);
  const { file, error: tooLarge } = readFile(body.pdf);
  delete body.pdf;
  if (tooLarge) return refuse(tooLarge, 413);
  if (f.input && file) return refuse("send the text or the PDF, not both");
  const link = readLink(body.link);
  if (link.error) return refuse(link.error);
  if (f.title && !headlineOk(f.title)) return refuse("type the whole headline (three words or more)");
  const to = empty(body.ticker) ? null : String(body.ticker).trim().toUpperCase();
  if (to && to !== "OTHER" && !tickers.includes(to)) return refuse("that company is not on the covered list");
  const url = link.link ?? link.site ?? null;
  if (!f.title && !f.input && !file && !url && !to) return refuse("add the text, the link, the PDF or the headline");

  const a = articleOf(r), row = a && await byId(db, a.pipeline, a.item_id), added = row?.source_key === ASK_SOURCE;
  if (a && !added && (f.title || url || to)) return refuse("Zenith collected this article itself, so its headline, link and company stay. You can paste its text", 409);
  const had = articleUrl(r), linkKey = link.link ? await keyOf(cleanUrl(link.link)) : null;
  if (link.site && had) return refuse("add the link of an article: this request has one already, and a website alone says no more");
  if (linkKey && had && ![r.url_key, ...await Promise.all([had, row?.url].filter(Boolean).map((u) => keyOf(cleanUrl(u))))].includes(linkKey)) {
    if (r.read_state === "reading") return refuse("Zenith is still reading this one. Try again in a few minutes", 409);
    // One that found nothing to read has no article yet: it goes on here with the new link.
    if (r.read_state !== "needs_text") return otherLink(ctx, r, a, { ...f, file, link: link.link, to });
  }
  let moved = false;
  if (to && row) {
    const m = await changeCompany(ctx, r, row, to === "OTHER" ? null : to);
    if (m.error) return m;
    moved = m.changed;
  }
  const stored = await textOf(db, r.id), sha = f.input ? await sha256Hex(f.input) : null;
  // The same text again is new while the article still stands on its headline alone.
  const lacks = Boolean(sha) && row && r.read_state !== "reading" && textFits(ctx.env, row, f.input);
  // The same link again is tried again while nothing could be read.
  const fresh = { title: Boolean(f.title) && f.title !== r.title, text: Boolean(sha) && (sha !== stored?.sha256 || lacks), pdf: Boolean(file),
    link: Boolean(url) && (url !== r.url || Boolean(link.link && r.read_state === "needs_text")) };
  const set = to && !row ? (to === "OTHER" ? r.ticker !== null : r.ticker !== to) : false;
  if (!set && !Object.values(fresh).some(Boolean)) return { changed: moved };
  // The new link is the key a later request finds this article by; a site alone names the publisher and is no key.
  const key = fresh.link ? linkKey : null;
  await db.batch([
    db.prepare(`UPDATE ask_requests SET title = COALESCE(?2, title), url = COALESCE(?3, url), url_key = COALESCE(?4, url_key), ticker = CASE WHEN ?5 = 1 THEN ?6 ELSE ticker END,
        text_origin = CASE WHEN ?7 = 1 THEN 'pasted' ELSE text_origin END, read_state = 'reading', read_tries = 1, updated_at = ?8 WHERE id = ?1 AND cancelled_at IS NULL`)
      .bind(r.id, fresh.title ? f.title : null, fresh.link ? url : null, key, set ? 1 : 0, to === "OTHER" ? null : to, fresh.text ? 1 : 0, at),
    // With a link the search for more like it starts again: without one there was no website to look at.
    ...(fresh.link && extendMode(ctx.env) === "on" ? [db.prepare("UPDATE ask_extend SET state = 'finding', made_at = ?2, tries = 0, lease_run = NULL, next_at = NULL, answer_json = NULL WHERE request_id = ?1 AND state IN ('finding','waiting','nothing','ready')").bind(r.id, at)] : []),
    ...(fresh.text ? [textStmt(db, r.id, f.input, sha)] : file ? [markPdf(db, r.id)] : []),
    event(ctx, r.id, "added_to", Object.fromEntries(Object.entries(fresh).filter(([, v]) => v).map(([k]) => [k, true]))),
  ]);
  await read(ctx, r.id, file);
  return done;
}

// Another link is another article: what the analyst sent goes on as a new request with that link (its grade, reasons, message, and the text and
// headline that were typed), read from the start like any other. This one is cancelled and keeps its article, an ordinary card without the
// grade: whatever becomes of that card, settleAsk still finds it here. f: the form's fields, file, link, to (a company, OTHER, or null).
async function otherLink(ctx, r, a, f) {
  const db = ctx.env.DB, at = nowIso(ctx.now), s = a && await searchOf(db, a);
  if (s?.state === "live" && s.request_id === r.id) return refuse("this request already brings stories, so its link stays. Send the other link on its own", 409);
  // What it brought to an article that was there before goes off it, as with "Not the same article".
  if (a && !await takeOff(ctx, r)) return refuse(GRADING, 409);
  const events = (await db.prepare("SELECT event, detail_json FROM ask_events WHERE request_id = ?1 AND event IN ('message', 'added_to', 'other_link')").bind(r.id).all()).results || [];
  const of = (name) => events.filter((e) => e.event === name).map((e) => parse(e.detail_json)), typed = of("added_to").some((d) => d.title); // else its headline can be the first page's
  const ends = a && r.want_score != null ? await gradeChanges(db, a, r.id, null, await zenithsGrade(db, a), at, ctx.actor) : [];
  const kept = f.input || f.file ? null : await textOf(db, r.id), message = of("message")[0] ?? null, title = f.title ?? (typed ? r.title : null);
  const next = await save(ctx, { send_id: `another link than ${r.id}`, label: r.input, input: null, url: f.link, link: f.link, title, why: r.why, want_score: r.want_score, grade_why: r.grade_why, keep_finding: r.keep_finding, created_at: r.created_at,
    // With an article its company can be one that Zenith found in the text.
    ticker: f.to ? (f.to === "OTHER" ? null : f.to) : a ? null : r.ticker, entity: a || f.to ? null : r.entity, text: f.input ?? kept?.text ?? "", kept, origin: r.text_origin === "pdf" ? "pdf" : "pasted", file: f.file,
    message: message && f.file ? { ...message, file: f.file.name || "PDF" } : message }, (key) => {
    const its = (name, detail) => db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT r.id, ?2, ?3, ?4, ?5 FROM ask_requests r WHERE r.id = ?1 AND r.cancelled_at IS NULL`).bind(r.id, at, ctx.actor, name, JSON.stringify(detail));
    return [...unfile(db, [r.id], at), ...rulesEnd(db, r.id, at, ctx.actor), ...ends, ...(a ? [its("not_same", a)] : []),
      db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT r.id, ?3, ?4, 'went_on', json_object('to', n.id) FROM ask_requests r JOIN ask_requests n ON n.send_key = ?2 WHERE r.id = ?1 AND r.cancelled_at IS NULL`).bind(r.id, key, at, ctx.actor),
      db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT n.id, ?2, ?3, 'other_link', ?4 FROM ask_requests n WHERE n.send_key = ?1 AND NOT EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = n.id AND e.event = 'other_link')`)
        .bind(key, at, ctx.actor, JSON.stringify({ from: [...(of("other_link")[0]?.from ?? []), r.id], ...(a ? { card: true } : {}), ...(kept ? { text: true } : {}) })),
      // Its own search ends. Another request about that article keeps its wish, and gets a search of its own.
      db.prepare("UPDATE ask_extend SET state = 'undone', lease_run = NULL, lease_until = NULL, next_at = NULL WHERE request_id = ?1 AND state NOT IN ('live','undone')").bind(r.id),
      db.prepare("UPDATE ask_requests SET cancelled_at = ?2, updated_at = ?2 WHERE id = ?1 AND cancelled_at IS NULL").bind(r.id, at)];
  });
  await postsEnd(ctx, r.id, a);
  if (next.fresh) await read(ctx, next.id, f.file);
  return { changed: true, id: next.id };
}
// The request is cancelled whatever becomes of its posts: their table may be missing.
async function postsEnd(ctx, id, a) {
  try { for (const s of postsGo(ctx.env, id, a)) await s.run(); } catch (e) { console.error("ask: the posts of a cancelled request stay", e?.name || "Error"); }
}

// Puts an added article under another covered company (ticker), or under no covered one (null).
async function changeCompany(ctx, r, row, ticker) {
  const db = ctx.env.DB, at = nowIso(ctx.now), id = row.item_id;
  const now = row.pipeline === "coverage" ? (await db.prepare("SELECT ticker, claimed_until, state FROM items WHERE id = ?1").bind(id).first()) : await db.prepare("SELECT NULL AS ticker, claimed_until, state FROM aux_items WHERE id = ?1").bind(id).first();
  if ((now.ticker ?? null) === ticker) return same;
  if (now.state === "claimed" && now.claimed_until > at) return refuse("Claude is grading this article now. Try again in a few minutes", 409);
  const free = `NOT ${CLAIMED.replace("?", "?2")}`;
  // A grade that was filed belongs to the card it leaves: taken back, and filed again after the new grading.
  if (row.pipeline === "aux") {
    await db.batch([
      ...moveToCoverage(db, id, ticker, at, ctx.actor),
      db.prepare(`UPDATE aux_items SET state = 'skipped', skip_reason = 'on_coverage', claim_id = NULL, claimed_until = NULL WHERE id = ?1 AND ${free}`).bind(id, at),
    ]);
    return done;
  }
  if (ticker) {
    await db.batch([
      ...unfileOn(db, { pipeline: "coverage", item_id: id }, at),
      db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT ?1, ?3, ?4, 'grade_again', json_object('pipeline', 'coverage', 'item_id', id, 'grade_id', grade_id)
        FROM items WHERE id = ?2 AND state = 'graded'`).bind(r.id, id, at, ctx.actor),
      event(ctx, r.id, "moved", { pipeline: "coverage", item_id: id }),
      db.prepare(`UPDATE items SET ticker = ?3, affects = ?3, state = 'pending', skip_reason = NULL, claim_id = NULL, claimed_until = NULL, attempts = 0 WHERE id = ?1 AND ${free}`).bind(id, at, ticker),
      db.prepare("UPDATE ask_requests SET ticker = ?3, entity = NULL, state = CASE WHEN id = ?4 THEN 'queued' ELSE state END, updated_at = ?2 WHERE pipeline = 'coverage' AND item_id = ?1").bind(id, at, ticker, r.id),
    ]);
    return done;
  }
  const e = publisherOf(r);
  await db.batch([
    ...unfileOn(db, { pipeline: "coverage", item_id: id }, at),
    db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, nm_first_seen, ingested_at, state, attempts, excerpt, excerpt_status, order_rowid)
      SELECT i.nm_rowid, i.source_key, ?2, ?3, ?4, i.url, i.title, i.published, i.nm_first_seen, ?5, 'pending', 0, i.excerpt, i.excerpt_status,
        (SELECT COALESCE(MAX(nm_rowid), 0) FROM aux_items WHERE nm_rowid > 0) FROM items i WHERE i.id = ?1
      ON CONFLICT DO UPDATE SET state = 'pending', skip_reason = NULL, attempts = 0, claim_id = NULL, claimed_until = NULL, url = excluded.url, title = excluded.title, ${newHeadline("aux_items", "excluded")}, excerpt = excluded.excerpt, excerpt_status = excluded.excerpt_status`)
      .bind(id, e.entity_key, e.entity_name, e.status, at),
    db.prepare(`INSERT INTO ask_events (request_id, at, actor, event, detail_json) SELECT ?1, ?3, ?4, 'moved', json_object('pipeline', 'aux', 'item_id', a.id)
      FROM aux_items a JOIN items i ON i.nm_rowid = a.nm_rowid WHERE i.id = ?2`).bind(r.id, id, at, ctx.actor),
    db.prepare(`UPDATE ask_requests AS r SET pipeline = 'aux', item_id = a.id, ticker = NULL, entity = a.entity_name, updated_at = ?2, state = CASE WHEN r.state = 'answered' OR r.cancelled_at IS NOT NULL THEN r.state ELSE 'queued' END
      FROM aux_items a JOIN items i ON i.nm_rowid = a.nm_rowid WHERE i.id = ?1 AND r.pipeline = 'coverage' AND r.item_id = i.id`).bind(id, at),
    db.prepare(`UPDATE items SET state = 'skipped', skip_reason = 'not_named', named_via = 'owner:moved', claim_id = NULL, claimed_until = NULL WHERE id = ?1 AND ${free}`).bind(id, at),
  ]);
  return done;
}

async function edit(ctx, r, body) {
  const db = ctx.env.DB, at = nowIso(ctx.now);
  const { fields: f, error } = readBody({ kind: "miss", why: body.why, grade_why: body.grade_why, want_score: body.want_score }, []);
  if (error) return refuse(error);
  const next = Object.fromEntries(["why", "grade_why", "want_score"].map((k) => [k, body[k] === undefined ? r[k] ?? null : f[k]]));
  if (Object.keys(next).every((k) => next[k] === (r[k] ?? null))) return same;
  const a = articleOf(r), graded = next.want_score !== (r.want_score ?? null);
  await db.batch([
    ...unfile(db, [r.id], at), // the correction it filed; the next tick files the new one
    ...(a && graded ? await gradeChanges(db, a, r.id, next.want_score, await zenithsGrade(db, a), at, ctx.actor) : []),
    db.prepare("UPDATE ask_requests SET why = ?2, grade_why = ?3, want_score = ?4, updated_at = ?5 WHERE id = ?1").bind(r.id, next.why, next.grade_why, next.want_score, at),
    event(ctx, r.id, "edited", { grade: graded }),
  ]);
  return done;
}

async function cancel(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), a = articleOf(r);
  if (r.cancelled_at) return same;
  if (a && (await searchOf(db, a))?.state === "live") return refuse("this request already brings stories, so it can be undone but not cancelled", 409);
  await db.batch([
    db.prepare("UPDATE ask_requests SET cancelled_at = ?2, updated_at = ?2 WHERE id = ?1 AND cancelled_at IS NULL").bind(r.id, at),
    // The grade of another request about the article counts again: a rule that does not fit it goes.
    ...unfile(db, [r.id], at), ...rulesEnd(db, r.id, at, ctx.actor), ...(a ? [...rulesFollow(db, a, await gradeInForce(db, a, { id: r.id, want_score: null }), await zenithsGrade(db, a), at, ctx.actor), ...searchEnds(db, a)] : []),
    event(ctx, r.id, "cancelled"),
  ]);
  await postsEnd(ctx, r.id, a);
  return done;
}

async function notSame(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), a = articleOf(r);
  const { by } = await askedOf(db, r.id), row = a && await byId(db, a.pipeline, a.item_id);
  // Also when its very link was given later, on a request that a headline had led there (not when this request put its own link on it).
  const its = row && r.url_key && r.url_key === await keyOf(cleanUrl(row.url)) && !parse((await db.prepare("SELECT brought_json FROM ask_requests WHERE id = ?1").bind(r.id).first()).brought_json).set?.url;
  if (!a || its || (by !== "title" && by !== "near")) return (await db.prepare("SELECT 1 AS x FROM ask_events WHERE request_id = ?1 AND event = 'not_same'").bind(r.id).first()) ? same : refuse("this is the article you sent", 409);
  // A source that its own search found for the wrong article goes, as with Undo. Another request's search is that request's.
  const s = await searchOf(db, a), mine = s?.state === "live" && s.request_id === r.id ? await release(ctx.env, r.id, at) : { keys: [], stmts: [] };
  // The text, headline or link this request brought goes with it. First, so that the grades are compared as they are then.
  if (!await takeOff(ctx, r)) return refuse(GRADING, 409);
  await db.batch([
    ...unfile(db, [r.id], at), ...rulesEnd(db, r.id, at, ctx.actor), ...mine.stmts,
    ...(r.want_score == null ? [] : await gradeChanges(db, a, r.id, null, await zenithsGrade(db, a), at, ctx.actor)),
    event(ctx, r.id, "not_same", a),
    db.prepare(`UPDATE ask_requests SET kind = 'find', state = 'answered', outcome = NULL, pipeline = NULL, item_id = NULL, ticker = NULL, brought_json = NULL, read_state = 'reading', read_tries = 1, updated_at = ?2 WHERE id = ?1`).bind(r.id, at),
    // Its search starts again, for the other article.
    db.prepare("UPDATE ask_extend SET state = 'finding', answer_json = NULL, done_json = NULL, lease_run = NULL, lease_until = NULL, tries = 0, next_at = NULL, say_after = NULL, made_at = ?2 WHERE request_id = ?1 AND state != 'undone'").bind(r.id, at),
  ]);
  if (mine.keys.length) await stopInFeed(ctx.env, mine.keys).catch(() => {}); // else the tick does it (added-upkeep.js)
  await read(ctx, r.id);
  return done;
}

async function findMore(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), a = articleOf(r), mode = extendMode(ctx.env);
  if (mode === "off") return refuse("Zenith does not look for more like it yet", 409);
  const open = a ? await searchOf(db, a) : null;
  if (r.keep_finding && (mode === "soon" || !a || (open && open.state !== "low" && open.state !== "undone"))) return same;
  // Its own search was ended, together with another request's about the same article: it starts afresh. Its places go, and their
  // numbers stay used (pick_no, ask-find.js findStep), because the feed keeps one answer a number.
  const ended = a && mode === "on" && open?.state === "undone" && await db.prepare("SELECT 1 AS x FROM ask_extend WHERE request_id = ?1 AND state = 'undone'").bind(r.id).first();
  await db.batch([
    db.prepare("UPDATE ask_requests SET keep_finding = 1, updated_at = ?2 WHERE id = ?1").bind(r.id, at),
    ...(!a || mode !== "on" ? [] : open?.state === "low" ? [db.prepare("UPDATE ask_extend SET state = 'finding', made_at = ?2, tries = 0, next_at = NULL, say_after = NULL, answer_json = NULL WHERE request_id = ?1 AND state = 'low'").bind(open.request_id, at)]
      : ended ? [
        db.prepare(`UPDATE ask_extend SET state = 'finding', made_at = ?2, tries = 0, next_at = NULL, say_after = NULL, lease_run = NULL, lease_until = NULL, answer_json = NULL, done_json = NULL,
            pick_no = MAX(COALESCE(pick_no, 0), (SELECT COALESCE(MAX(n), 0) FROM ask_tested WHERE request_id = ?1)) WHERE request_id = ?1 AND state = 'undone'`).bind(r.id, at),
        db.prepare("DELETE FROM ask_tested WHERE request_id = ?1 AND EXISTS (SELECT 1 FROM ask_extend WHERE request_id = ?1 AND state = 'finding' AND made_at = ?2)").bind(r.id, at),
      ] : [db.prepare("INSERT INTO ask_extend (request_id, state, made_at) VALUES (?1, 'finding', ?2) ON CONFLICT DO NOTHING").bind(r.id, at)]),
  ]);
  return done;
}

// The search goes on, and so does a rule that is on. The grade goes from every request about the article, copies of it included:
// one that is not filed yet, or an older one, would be filed in its place.
async function removeGrade(ctx, r) {
  const db = ctx.env.DB, at = nowIso(ctx.now), a = articleOf(r);
  const row = a && await byId(db, a.pipeline, a.item_id), all = row ? await requestsAbout(db, await original(db, row)) : [r];
  if (all.every((x) => x.want_score == null && x.label_id == null)) return same;
  const ids = all.map((x) => x.id);
  await db.batch([
    ...unfile(db, ids, at), ...draftsEnd(db, ids, at, ctx.actor),
    db.prepare("UPDATE ask_requests SET want_score = NULL, grade_why = NULL, updated_at = ?2 WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(ids), at),
    event(ctx, r.id, "edited", { grade: true }),
  ]);
  return done;
}

export const DO = { add_to: addTo, edit, cancel, not_same: notSame, find_more: findMore, remove_grade: removeGrade, ...SOURCE_DO };

// POST /p/api/ask/change. body, who and deps: as ask-send.js askForm. A cancelled request changes no more.
export async function askChange(env, body, who, deps = {}) {
  if (!askOn(env)) return json({ error: "not found" }, 404);
  const run = Object.hasOwn(DO, String(body?.do ?? "")) ? DO[body.do] : null;
  if (!run) return json({ error: `do must be one of ${Object.keys(DO).join(", ")}` }, 400);
  const id = Number(body.request_id), ctx = { ...contextOf(env, who, deps), who };
  const r = Number.isSafeInteger(id) && id > 0 ? await getRequest(env.DB, id, ctx.universe) : null;
  if (!r) return json({ error: "no such request" }, 404);
  if (r.kind === "list") return json({ error: "this request is for a company, not an article" }, 409);
  if (r.cancelled_at && body.do !== "cancel" && body.do !== "undo") {
    const next = (await wentOn(env, [r.id])).get(r.id);
    return json({ error: next ? `you gave another link, so this goes on as ${next.number}` : "this request is cancelled; send the article again" }, 409);
  }
  const out = await run(ctx, r, body);
  return out.error ? json({ error: out.error }, out.status) : requestAnswer(ctx, who, out.id ?? r.id, out.changed ? { do: body.do } : null);
}
