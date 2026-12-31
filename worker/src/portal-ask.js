// Portal: the Add news tab, /p/ask (switch ASK, ask-mode.js; off = the path is unknown and no page shows the tab). One form for an
// article: one message with its link and why it matters, the grade under it, and behind the plus a pasted text, a headline or a PDF.
//   /p/ask          what needs the analyst, the form, and the analyst's requests
//   /p/ask?r=<id>   that request as it stands now: what was sent, then Zenith's answer (whether it had the article), what was read, its card, and one line each for its grade, the search for more
//                   like it (ASK_EXTEND on) and what was learned, with a button for everything that can be changed. A source
//                   that is on has its lines, its words and its buttons whatever ASK_EXTEND says (data: ask-follow.js)
// Every open line says by what time it is normally done (New York time). Plain forms that post to /p/api/ask and
// /p/api/ask/change and come back to ?r=<id>. The page never reloads itself, so a half-typed box is never emptied: Check now
// opens it again. Its one script (portal-shell.js ASK_SCRIPT) puts the card's scale in place of the grade's number box, fills it with a grade
// that the message states, and checks a chosen PDF's size. A refused form is drawn again with everything typed in it (vctx.form, portal.js). Every read is vctx.ask.page (ask.js askPage, handed in by index.js), so this
// module reaches no database, no page and no ingest code. Every string goes through `html`, and a code is shown in words, never
// as itself.
// With the newer look on (vctx.look, LOOK) the same data, words, forms and fields are drawn as one talk: the parts are
// portal-look-add.js, and lookView below hands them what they show. There a message of several articles is one card and one talk
// (vctx.look asks ask.js askPage for it): what was sent once, then every article with its own answer, card, lines and buttons
// (parts), and what would be the same for all of them once, at the start or at the end. An address names one article, and the page opens
// at it, the first one too; with &all=1 (from the message's card, and after a Send) it opens at the start of the message.
import { html, coName, safeHref, decoded, TICKER_RE, BARE_SCALE, zoneFor } from "./portal-html.js";
import { cardFor } from "./portal-look-cards.js";
import { addPage, addBox, companyBox as lookCompany, messagePart, sentMessage, lookScale } from "./portal-look-add.js";
import { denied } from "./portal-stub.js";
import { bareLink, isSite, readSent } from "./ask-paste.js";
import { ASK_MAX, countsFrom, examplesOn, textsOn, extendMode } from "./ask-mode.js";
import { etParts, addDays, fmtDay } from "./et.js";

const PATH = "/p/ask";
export const ASK_PATH = "/p/api/ask", CHANGE_PATH = "/p/api/ask/change";
const here = (id, all = false) => `${PATH}?r=${id}${all ? "&all=1" : ""}`; // all: the message of that article, from its start

// Why a collected row was left out (items.skip_reason, aux_items.skip_reason): [in a list, a sentence].
const REASON = {
  stale_on_arrival: ["an old story", "It was already old when Zenith first saw it."],
  archive_seed: ["an old story", "It was already old when Zenith first saw it."],
  undated_burst: ["no date", "It came with no date, in a batch of older pages."],
  story_dup: ["a copy", "It is a copy of a story Zenith already had."],
  muted_source: ["a muted source", "Its source is muted."],
  own_words: ["without your words", "It has none of the words you chose for this site."],
  not_named: ["no covered company named", "It does not name a company you cover."],
  rival_no_key_account: ["no covered company named", "It is a rival's story that does not name a company you cover."],
  grading_failed: ["could not be graded", "Zenith tried to grade it and could not."],
  covered: ["about a company you cover", "The grader says it is about a company you cover. It moves to that company's page by itself."],
};
const reasonOf = (code) => (Object.hasOwn(REASON, code || "") ? REASON[code] : ["filtered", "Its filter took it out."]);
const STUCK = {
  grading_failed: "Zenith tried several times and could not grade it. Send it again to have it tried once more.",
  covered: "The grader says it is about a company you cover. Choose that company under Change company.",
  left_out: "It was taken out before it was graded. Send it again to put it back.",
  gone: "The article is no longer stored. Send it again.",
};
const stuckWords = (code) => (Object.hasOwn(STUCK, code || "") ? STUCK[code] : "Zenith did not grade it. Send it again to have it tried once more.");
// What a request still needs (ask-send.js NEEDS): [what happened, what to do, the boxes that answer it].
const NEEDS = {
  site: ["This website is noted.", "It is a website and not one article, and Zenith does not follow a website from here yet. Add the link of one article there that matters to you.", ["link"]],
  refused: ["This site does not let Zenith open the page.", "Paste the article’s text, or attach its PDF. Its headline alone is enough to add it.", ["text", "pdf", "title"]],
  no_access: ["We could not open this page.", "Type its headline, or paste the text.", ["title", "text"]],
  x_post: ["This is a post.", "Add the link behind it, or paste the text.", ["link", "text"]],
  pdf_no_text: ["Zenith could not read the text in this PDF.", "Paste the text or the link.", ["text", "link"]],
  pdf_locked: ["This PDF is locked.", "Paste the text or the link.", ["text", "link"]],
  pdf_not: ["This file is not a PDF.", "Paste the text or the link.", ["text", "link"]],
  pdf_large: ["This PDF is over 10 MB.", "Paste the text instead.", ["text"]],
  pdf_stopped: ["We could not finish reading this PDF.", "Paste the text or the link.", ["text", "link"]],
  text_kept: ["Your text is saved, but it has no headline.", "Zenith’s grader does not read sent texts yet. Type the headline to have it graded on that.", ["title"]],
  could_not_read: ["We tried three times and could not finish.", "Type its headline, or paste the text.", ["title", "text"]],
};
const needOf = (code) => (Object.hasOwn(NEEDS, code || "") ? NEEDS[code] : NEEDS.could_not_read);
// The same for one request, with its site named where that is known.
function needOn(code, r) {
  const [head, ...rest] = needOf(code), host = hostOf(r.url);
  return [!host ? head : code === "site" ? `${host} is noted.` : code === "refused" ? `${host} does not let Zenith open this page.` : head, ...rest];
}

// --- Times ------------------------------------------------------------------------------------------
// The clock an analyst reads, New York: "3:40 PM", with the day when it is not today's.
const MIN = 60_000, HOUR = 60 * MIN;
export function clock(ms, now) {
  const p = etParts(ms), today = etParts(now).date, time = `${p.hour % 12 || 12}:${String(p.minute).padStart(2, "0")} ${p.hour < 12 ? "AM" : "PM"}`;
  return p.date === today ? time : p.date === addDays(today, 1) ? `${time} tomorrow` : p.date === addDays(today, -1) ? `${time} yesterday` : `${time} on ${fmtDay(p.date)}`;
}
const byFive = (ms) => Math.ceil(ms / (5 * MIN)) * 5 * MIN;
// An article is graded by the next hourly run; what follows the grade takes a few minutes more.
const GRADE = 60 * MIN, AFTER = 10 * MIN, LATE = 2 * HOUR;
const queued = (r) => Date.parse(r.queued_at || r.created_at);
const gradeBy = (r) => byFive(queued(r) + GRADE);
const isLate = (r, now) => now - queued(r) > LATE;
const byWords = (due, now) => (now < due ? `normally by ${clock(due, now)}` : `it was due by ${clock(due, now)}, so it is a little late`);
const RUNNING_LATE = "Grading is running late. Nothing is lost.";
// A copy whose grader never ran (vctx.idle): nothing is graded, so no time is named and nothing is late.
const ONCE = { list: "once your list is in", grader: "once grading starts here" };
const notGrading = (idle) => `Saved. It is graded ${ONCE[idle]}.`;
const APART = "Its link stood inside your sentence, so your grade was not put on it. What would you grade it?"; // ask-send.js oneOf
function sentWhen(r, now) {
  const at = Date.parse(r.created_at), days = Math.round((Date.parse(etParts(now).date) - Date.parse(etParts(at).date)) / (24 * HOUR));
  return days < 1 ? `Sent ${clock(at, now)}.` : days === 1 ? "Sent yesterday." : `Sent ${days} days ago.`;
}

// --- Where a request stands -------------------------------------------------------------------------
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
const firstLine = (s) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > 140 ? `${t.slice(0, 139)}…` : t; };
const REVIEW = new Set(["source", "list", "question"]); // source and question: closed, older requests only
const isNum = (n) => n !== null && n !== undefined && Number.isFinite(Number(n));
const added = (r) => r.item_source === "ask_added";
function standing(r) {
  if (REVIEW.has(r.kind)) return "review";
  if (r.cancelled_at) return "cancelled";
  if (r.read_state === "needs_text" || r.read_state === "reading") return r.read_state;
  if (r.item_state === "pending" || r.item_state === "claimed") return "waiting";
  if (r.item_state && r.answer === "graded") return "graded";
  if (r.state === "stuck") return "stuck";
  return r.answer === "waiting" ? "waiting" : r.answer === "filtered" ? (r.item_reason === "covered" ? "moving" : "left") : "none";
}
const youWords = (r) => (isNum(r.want_score) ? `, you ${r.want_score}` : "");

const titleOf = (r) => r.title || decoded(r.item_title) || (hostOf(r.url) ? `${isSite(r.url) ? "The website" : "A page on"} ${hostOf(r.url)}` : firstLine(r.input));
// One request as a list row: [status, detail, needs the analyst].
function rowWords(r, now, idle = null) {
  const sent = sentWhen(r, now);
  switch (standing(r)) {
    case "review": return [r.state === "done" ? "Done" : r.state === "working" ? "In review" : "Queued", sent];
    case "cancelled": return r.went ? ["Another link", `${sent} It goes on as ${r.went.number}.`] : ["Cancelled", sent];
    case "needs_text": return ["Needs you", `${sent} Open it to add what is missing.`, true];
    case "reading": return ["Reading", `${sent} Saved. Still reading it.`];
    case "stuck": return ["Not graded", `${sent} Open it to see why.`, true];
    case "graded": return ["Graded", `${sent} ${isNum(r.score) ? `Zenith ${r.score}${youWords(r)}.` : "Zenith already had this news."}`];
    case "waiting": return ["Waiting", `${sent} ${idle ? notGrading(idle) : isLate(r, now) ? RUNNING_LATE : `${isNum(r.score) ? "New grade" : "Grade"}: ${byWords(gradeBy(r), now)}.`}`];
    case "moving": return ["Moving", `${sent} It is about a company you cover.`];
    case "left": return ["Left out", `${sent} Zenith left it out: ${reasonOf(r.item_reason)[0]}.`];
    default: return ["Not collected", sent];
  }
}
function requestList(title, rows, now, idle = null) {
  if (!rows?.length) return "";
  return html`<h2>${title}</h2><ul class="reqs">${rows.map((r) => {
    const [status, words, me] = rowWords(r, now, idle), detail = r.apart && !isNum(r.want_score) && !r.cancelled_at ? `${words} It has no grade from you yet.` : words;
    return html`<li><a href="${here(r.id)}"><span class="no">${r.number}</span><span class="t">${titleOf(r)}</span><span class="s${me ? " me" : ""}">${status}</span><span class="d">${detail}</span></a></li>`;
  })}</ul>`;
}

// --- Forms ------------------------------------------------------------------------------------------
const NOT_READ = "A pasted text, or a PDF’s text, is saved, but Zenith’s grader does not read it yet."; // ASK_TEXT off
const PDF_BOX = html`<input type="file" name="pdf" accept="application/pdf,.pdf" data-mb="10">`;
// The reason and the grade. v: what the boxes hold. kept: the second reason of an older request (grade_why). No box asks for one any
// more: it is shown, and a change that does not name it leaves it stored. One typed on an older page that was refused joins the box.
const gradeBoxes = (v, kept = null, look = false) => html`<label>Why does it matter?<textarea name="why" rows="2" maxlength="${ASK_MAX.why}" placeholder="For example: a port’s first robot order, with its size stated">${[v.why, v.grade_why === kept ? null : v.grade_why].filter(Boolean).join("\n")}</textarea></label>${kept ? html`
<p class="hint">Also saved, about your grade: “${kept}”</p>` : ""}
${look ? lookScale(v.want_score) : scaleBox(v)}`;
const scaleBox = (v) => html`<div class="grade"><label class="num">Your grade, 1 to 100<input type="number" name="want_score" min="1" max="100" step="1" inputmode="numeric" value="${v.want_score ?? ""}"></label>${BARE_SCALE}</div>`;

// What an older page sent, for the form of today: its link goes first in the message, before the reasons, so that it stays the article also
// when a reason holds another one; its headline or text goes under the plus.
function asMessage(v) {
  if (v.message !== undefined) return v;
  const s = readSent(v.input), words = [s.link ?? v.link, v.why, v.grade_why].filter(Boolean).join("\n");
  return { ...v, message: words, input: s.text || s.headline };
}
// typed: what the form held, when it is drawn again after a refusal. The two text boxes have no maxlength: a browser would cut a long
// paste without a word, and the server refuses it with everything still there. The plus is drawn open when something is behind it (pdf: a PDF was attached).
function sendForm(vctx, typed = {}, pdf = false) {
  const v = asMessage(typed);
  const find = extendMode(vctx.env) !== "off", copy = String(vctx.env?.COPY_ID ?? "").trim(), reads = textsOn(vctx.env);
  return html`<form method="post" action="${ASK_PATH}" enctype="multipart/form-data"><input type="hidden" name="kind" value="miss"><input type="hidden" name="send_id" value="${v.send_id || crypto.randomUUID()}">
<div class="msg"><label>The article’s link, and why it matters<textarea name="message" rows="5" placeholder="Paste the link, say why it matters, and grade it. For example: https://example.com/port The port’s first robot order, with its size stated. I would rate this 75.">${v.message}</textarea></label>
<details class="plus"${pdf || v.input ? html` open` : ""}><summary><span class="pl">+</span>${reads ? "Paste the article’s text, or attach a PDF" : "Add the headline, the text or a PDF"}</summary><div class="more-in"><label>${reads ? "Paste the article’s text" : "Type the headline, or paste the article’s text"}<textarea name="input" rows="4">${v.input || ""}</textarea><small>${reads ? "For a paid story, or one without a link." : `For a paid story, or one without a link. ${NOT_READ}`}</small></label><label>Attach a PDF, up to 10 MB${PDF_BOX}</label></div></details>
${scaleBox(v)}<p class="say" role="status"></p></div>
${find ? html`<label class="keep"><input type="checkbox" name="keep_finding" value="1"${v.send_id && !v.keep_finding ? "" : html` checked`}><span>Find more like this</span><small>Zenith looks for places with similar news, and asks you before it follows one.</small></label>` : ""}
<p class="hint">Only the article is needed. Published news only, paid sites included. Nothing private from a company, a client or your firm.${copy ? " The owner can read what you send." : ""}</p>
<button type="submit" class="go">Send</button></form>`;
}
// Who adds a company: a private copy's requests are looked after; on the main Zenith nothing takes them up by itself.
const companyWhen = (env) => (String(env?.COPY_ID ?? "").trim() ? "Normally within one working day." : "It is saved, and added by hand. Nothing adds it by itself yet.");
const listForm = (find, env) => html`<details class="small"><summary>Want a whole company followed? <u>Add a company to my list</u></summary><form method="post" action="${ASK_PATH}"><input type="hidden" name="kind" value="list"><label>Which company?<textarea name="input" rows="2" maxlength="${ASK_MAX.input}" required></textarea></label><p class="hint">${companyWhen(env)}</p><button type="submit" class="go">Send</button></form></details>
${find ? html`<p class="hint">To get more of something, send one article like it.</p>` : ""}`;

// One change of a request: a form with its hidden fields. id: the request it is for.
const changeForm = (id, what, inner) => html`<form method="post" action="${CHANGE_PATH}" enctype="multipart/form-data"><input type="hidden" name="request_id" value="${id}"><input type="hidden" name="do" value="${what}">${inner}</form>`;
const at = (place) => (place ? html`<input type="hidden" name="place" value="${place}">` : "");
const tap = (id, what, words, place = null) => changeForm(id, what, html`${at(place)}<button type="submit" class="pill">${words}</button>`);
// A button that opens its boxes in place. open: its form was refused, so its boxes are drawn again with what was typed.
const opens = (id, what, words, boxes, open = false) => html`<details${open ? html` open` : ""}><summary class="pill">${words}</summary>${changeForm(id, what, html`${boxes}<button type="submit" class="go">Save</button>`)}</details>`;
const box = (name, v = {}, words = {}) => ({
  title: () => html`<label>${words.title || "Headline"}<input type="text" name="title" maxlength="${ASK_MAX.title}" value="${v.title || ""}" placeholder="The headline"></label>`,
  text: () => html`<label>${words.text || "Text"}<textarea name="text" rows="4" placeholder="Paste the article&#39;s text">${v.text || ""}</textarea></label>`,
  link: () => html`<label>${words.link || "Link, or the website’s address"}<input type="text" name="link" maxlength="${ASK_MAX.input}" value="${v.link || ""}" placeholder="example.com/article"></label>`,
  pdf: () => html`<label>${words.pdf || "Or its PDF, up to 10 MB"}${PDF_BOX}</label>`,
})[name]();

// The covered companies by name: [[ticker, name]...].
const companies = (tickers) => (tickers || []).filter((t) => TICKER_RE.test(t)).map((t) => [t, coName(t)]).sort((a, b) => a[1].localeCompare(b[1]));
const companyBox = (r, tickers) => {
  const now = r.pipeline === "coverage" ? r.item_ticker : null; // the article's own: a later request about it names none
  return html`<label>Company<select name="ticker">${companies(tickers).map(([t, name]) => html`<option value="${t}"${t === now ? html` selected` : ""}>${name === t ? t : `${name} (${t})`}</option>`)}<option value="other"${now ? "" : html` selected`}>Another company (goes to Auxiliary)</option></select></label>`;
};

// Whether the page asks for the grade that was not put on this article.
const asksGrade = (cur) => Boolean(cur.message?.apart) && !isNum(cur.request.want_score) && !cur.request.cancelled_at;

// Every button of a request. v: a refused change's fields.
function buttonsOf(cur, vctx) {
  const r = cur.request, v = vctx.form?.request ? vctx.form.body : {}, on = (what) => v.do === what;
  // The boxes that were refused: a company, all of them, the text's or the link's.
  const which = !on("add_to") ? null : v.ticker !== undefined ? "ticker" : v.title !== undefined ? "all" : v.text !== undefined ? "text" : "link";
  const of = (k) => (which === k ? v : {});
  return {
    grade: opens(r.id, "edit", isNum(r.want_score) ? "Change my grade" : "Add my grade", gradeBoxes(on("edit") ? v : { why: r.why, want_score: r.want_score }, r.grade_why, vctx.look), on("edit") || (asksGrade(cur) && Boolean(r.item_state))),
    text: opens(r.id, "add_to", cur.refused?.state ? "Paste the text or attach the PDF" : "Paste the text", html`${box("text", of("text"))}${box("pdf")}`, which === "text"),
    link: opens(r.id, "add_to", "Add the link", box("link", of("link")), which === "link"),
    all: opens(r.id, "add_to", "Correct the article", html`<p class="hint">Fill in only what should change.${vctx.readsTexts ? "" : ` ${NOT_READ}`}</p>${["title", "link", "text", "pdf"].map((k) => box(k, of("all")))}`, which === "all"),
    company: opens(r.id, "add_to", "Change company", companyBox(r, vctx.tickers), which === "ticker"),
    forget: tap(r.id, "remove_grade", "Forget my grade"),
    cancel: tap(r.id, "cancel", "Cancel this request"),
    undo: tap(r.id, "undo", "Undo this request"),
    on: (what, words, place = null) => tap(r.id, what, words, place),
    narrow: (s) => opens(r.id, "narrow", s.words.length ? "Change the words" : "Narrow", wordBoxes(s, on("narrow") && Number(v.place) === s.n ? [v.word ?? []].flat() : null), on("narrow") && Number(v.place) === s.n),
    not_same: tap(r.id, "not_same", "Not the same article? Add it"),
    find: (id, words) => tap(id, "find_more", words),
    // In the newer look the box for the next article stands under the answer.
    another: vctx.look ? "" : html`<a class="pill" href="${PATH}">Add another article</a>`,
  };
}

// --- The lines of a request -------------------------------------------------------------------------
const answer = (head, text, more = "") => html`<div class="ans" role="status"><b>${head}</b>${text ? html`<p>${text}</p>` : ""}${more}</div>`;
// One line of a request. alone: its words may be said once for several articles, because its buttons say enough without them.
const line = (key, words, buttons = [], alone = !buttons.some(Boolean)) => ({ key, words, buttons: buttons.filter(Boolean), alone });
const drawLine = ({ key, words, buttons }) => html`<li><span class="k">${key}</span><div class="w">${words}${buttons.length ? html`<div class="btns">${buttons}</div>` : ""}</div></li>`;
const panel = (lines) => (lines.length ? html`<div class="panel"><ul class="lines">${lines.map(drawLine)}</ul></div>` : "");
// The grader scores an article first seen more than 21 days after its date low. One added by hand is first seen that moment.
const oldWords = (r) => (Date.parse(r.item_seen) - Date.parse(r.item_published) > 21 * 24 * HOUR
  ? ` Its page is dated ${r.item_published.slice(0, 10)}, and news more than three weeks old usually gets a low grade.` : "");
// Whether Zenith's grade stands on the headline: asked of the article as it is now, whichever request brought its text. A grader that
// opened the page itself has read more. Before the grade it is said of an added article only: the page of a collected one may still be read.
const headlineOnly = (r) => (r.item_text === "none" || r.item_text === "summary") && (r.item_state === "graded" ? r.read_source !== 1 : added(r));

function articleLine(cur, vctx, b) {
  const r = cur.request, now = vctx.now, at = standing(r), mine = isNum(r.want_score), regrade = isNum(r.score);
  const words = [], asks = asksGrade(cur);
  let bare = false; // the two grades alone, without a full stop
  if (at === "graded") {
    const its = isNum(r.score) ? r.score : cur.on?.score;
    if (cur.on?.copy || !isNum(r.score)) words.push(html`Zenith already had this news${isNum(its) ? html`, graded <b class="z">${its}</b>` : ""}.${mine ? html` <b class="y">You said ${r.want_score}.</b>` : ""}`);
    else { words.push(html`<b class="z">Zenith ${its}</b>${mine ? html`, <b class="y">you ${r.want_score}</b>` : asks ? "." : ". You gave no grade."}`); bare = mine; }
    if (r.state === "stuck") words.push(" Zenith could not grade it again, so the earlier grade stays.");
    if (headlineOnly(r)) words.push(r.item_text === "summary" ? " Graded on the headline and a short summary only." : " Graded on the headline only.");
  } else if (at === "waiting") {
    if (regrade) words.push(html`<b class="z">Zenith ${r.score}</b>${mine ? html`, <b class="y">you ${r.want_score}</b>` : ""} until the new grade is in. `);
    else if (mine) words.push(html`<b class="y">You said ${r.want_score}.</b> `);
    words.push(vctx.idle ? notGrading(vctx.idle) : isLate(r, now) ? RUNNING_LATE : html`${regrade ? "New grade" : "Zenith’s grade"}: ${byWords(gradeBy(r), now)}.`);
    if (headlineOnly(r)) words.push(" Zenith has only its headline.");
  } else if (at === "stuck") words.push(html`<b>Not graded.</b> ${stuckWords(cur.stuck)}`);
  else if (at === "moving") words.push(reasonOf("covered")[1]);
  if (cur.sent && !vctx.readsTexts) words.push(" Your text is saved, but Zenith’s grader does not read sent texts yet.");
  else if (headlineOnly(r) && vctx.readsTexts) words.push(cur.refused?.state ? " Paste the text or attach the PDF to have all of it read." : " Paste the text to have all of it read.");
  words.push(oldWords(r));
  const noLink = added(r) && !r.url;
  if (noLink) words.push(extendMode(vctx.env) === "off" ? " It has no link yet." : " Add the link, or the website’s address, for example example.com, and Zenith can follow that site.");
  if (asks) words.push(` ${APART}`);
  if (bare && words.slice(1).some(Boolean)) words.splice(1, 0, ".");
  return line("Article", html`${words}`, [b.grade, headlineOnly(r) && vctx.readsTexts ? b.text : "", noLink ? b.link : ""], at === "waiting" && !regrade && !asks);
}

// --- The sources it found ----------------------------------------------------------------------------
// The tested words to tick, and one box for a word of the analyst's own. typed: what a refused form held.
function wordBoxes(s, typed = null) {
  const lower = typed?.map((w) => String(w).trim().toLowerCase()), known = new Set(s.choices.map((c) => c.word.toLowerCase())), own = typed?.find((w) => String(w).trim() && !known.has(String(w).trim().toLowerCase())) ?? "";
  return html`${at(s.n)}<p class="hint">One of these words in an article is enough. An article that names a company you cover comes in without them.</p>${s.choices.map((c) => html`<label class="keep"><input type="checkbox" name="word" value="${c.word}"${(lower ? lower.includes(c.word.toLowerCase()) : c.on) ? html` checked` : ""}><span>${c.word}</span>${c.posts === null || !s.of ? "" : html`<small>${foundIn(c.posts, s.of)}</small>`}</label>`)}
<label>Another word or phrase<input type="text" name="word" maxlength="60" value="${own}"></label>`;
}
const foundIn = (posts, of) => (posts ? `In at least ${posts} of the last ${of} articles there` : `In none of the last ${of} articles there`);
const many = (n, one, more = `${one}s`) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? one : more}`;
const everyWords = (m) => (!m ? "" : m >= 60 ? "It is read every hour." : `It is read every ${m} minutes.`);
const aDay = (n) => (n === null ? "" : n < 1 ? "It posts less than once a day." : `It posts about ${many(Math.round(n), "article")} a day.`);
const sinceWords = (iso, now) => { const d = etParts(Date.parse(iso)).date; return d === etParts(now).date ? "today" : fmtDay(d); };
const WHY = { published_this: "It published this article.", company_page: "It is the company’s own page.", official_notices: "It has the official notices.", covers_topic: "It covers this topic." };
const NOTHING = {
  nothing_similar: "No place with similar news was found. We try again every week.",
  needs_reader: "The places with similar news cannot be read yet. We try again every week.",
  cannot_follow: "The places with similar news cannot be followed yet. We try again every week.",
  muted: "The place with similar news is one you stopped following. We look for another every week.",
};
const OTHER_WAY = { muted: "The only other way in is one you stopped following.", none: "We found no other way in.", found: "Zenith found another way in and is changing to it.", looking: "Zenith is looking for another way in.", testing: "Zenith is looking for another way in." };

// A page says its own name, so its address stands beside it.
const nameAt = (s) => (s.host && s.host.toLowerCase().replace(/^www\./, "") !== s.name.toLowerCase().replace(/^www\./, "") ? s.host.replace(/^www\./, "") : null);
function sourceWords(s, now) {
  if (!s.on) return html`Not following <b>${s.name}</b> any more. What it brought stays.`;
  const w = [html`Following <b>${s.name}</b>${nameAt(s) ? ` (${nameAt(s)})` : ""} since ${sinceWords(s.since, now)}.`, WHY[s.reason] ?? "", s.about.length ? `Chosen for ${s.about.join(", ")}.` : "",
    s.auto ? "Started automatically. Words may be added at the next grading run." : ""];
  if (s.last_read !== null) w.push(html`<b>It has not answered since ${clock(s.last_read, now)}.</b> ${OTHER_WAY[s.search] ?? "We keep trying."}`);
  else w.push(everyWords(s.every), s.got ? `It brought ${many(s.got, "article")} so far.` : "Nothing new yet. What it published since " + (s.from ? sinceWords(s.from, now) : "you pressed Send") + " is included.");
  return html`${w.filter(Boolean).map((x, i) => html`${i ? " " : ""}${x}`)}`;
}
function followed(s, now, b, one) {
  const head = one ? "" : html`<b>${s.name}:</b> `;
  const source = line("Source", sourceWords(s, now), [s.stoppable ? b.on(s.on ? "stop_source" : "resume_source", s.on ? "Stop following" : "Follow again", s.n) : "", s.ask ? b.on("keep_source", "Keep", s.n) : ""]);
  if (!s.on) return [source];
  const left = s.left_out ? html` <details class="small"><summary><u>${many(s.left_out, "article")} left out by the words</u></summary><p class="hint">${s.titles.map((t, i) => html`${i ? html`<br>` : ""}${decoded(t.title)}`)}</p></details>` : "";
  const undated = s.undated ? ` ${many(s.undated, "article")} without a date ${s.undated === 1 ? "is" : "are"} not shown.` : "";
  const words = !s.takes_words ? "Everything from this page." : !s.words.length ? `Everything from this site. ${aDay(s.a_day)}` : s.whole ? `You already get everything from this site, also without: ${s.words.join(", ")}.` : `Now looking for: ${s.words.join(", ")}. ${aDay(s.a_day)}`;
  return [source, line("Words", html`${head}${words}${undated}${left}`, s.takes_words ? [b.narrow(s), s.words.length ? b.on("take_everything", "Take everything from this site", s.n) : ""] : [])];
}
// After 14 days, or thirty articles of which none was graded 40 or more: keep, narrow or stop? No answer keeps it.
function question(s, now) {
  const poor = s.none_good ? " Zenith graded none of them 40 or more." : "";
  return html`<div class="ans me"><b>Is ${s.name}${nameAt(s) ? ` (${nameAt(s)})` : ""} useful?</b><p>${s.got ? `It brought ${many(s.got, "article")} since ${sinceWords(s.since, now)}.${poor}` : `It brought nothing since ${sinceWords(s.since, now)}.`} Without an answer it stays.</p><div class="btns">${tap(s.request_id, "keep_source", "Keep", s.n)}<a class="pill" href="${here(s.request_id)}">Narrow</a>${tap(s.request_id, "stop_source", "Stop following", s.n)}</div></div>`;
}
const mySources = (list, now) => (!list?.length ? "" : html`<h2>My sources</h2><ul class="reqs">${list.map((s) => html`<li><a href="${here(s.request_id)}"><span class="no"></span><span class="t">${s.name}</span><span class="s${s.last_read !== null ? " me" : ""}">${!s.on ? "Stopped" : s.last_read !== null ? "Not answering" : "On"}</span><span class="d">${nameAt(s) ? `${nameAt(s)}. ` : ""}${s.words.length && !s.whole ? `Looking for: ${s.words.join(", ")}. ` : ""}${many(s.got, "article")} since ${sinceWords(s.since, now)}.</span></a></li>`)}</ul>`);

// A request that follows nothing because its place is one the analyst had stopped: only a tap starts that again.
const named = (s) => html`<b>${s.name}</b>${nameAt(s) ? ` (${nameAt(s)})` : ""}`;
const stoppedLine = (s, b, last) => line("Source", s.off
  ? html`${named(s)} has similar news, but you stopped following it, so this request does not follow it. It starts again only when you tap Follow again.${last ? " We look for another place every week." : ""}`
  : html`${named(s)} has similar news. You had stopped following it when this request found it, so this request does not follow it.${last ? " We look for another place every week." : ""}`,
[b.on("resume_source", s.off ? "Follow again" : "Follow it for this request", s.n)]);

// The search for more like it, as lines: ASK_EXTEND on only. One article has one search, whichever request started it.
function searchLines(cur, vctx, b) {
  const r = cur.request, now = vctx.now, s = cur.search, state = s?.state ?? (r.keep_finding ? "finding" : null);
  const its = s && s.request_id !== r.id ? s.request_id : r.id;
  if (state === null) return [line("Source", "Not looking for more news like this.", [b.find(r.id, "Find more like this")], true)];
  if (state === "low") return [line("Source", `${isNum(r.want_score) && r.want_score < 40 ? `You graded this ${r.want_score}, so` : "Your grade is under 40, so"} Zenith is not looking for more like it.`, [b.find(its, "Look anyway")])];
  if (state === "undone") return [line("Source", "The search for more like this was ended.")];
  if (state === "nothing" && cur.stopped?.length) return cur.stopped.map((x, i) => stoppedLine(x, b, i === cur.stopped.length - 1));
  if (state === "applying" && cur.starting) return [line("Source", html`Starting to follow ${named(cur.starting)}, normally within a few minutes.`)];
  if (state === "nothing") return [line("Source", NOTHING[cur.nothing] ?? NOTHING.nothing_similar)];
  // It is said ten minutes after the search began, always: until then it reads as any other search.
  const on = state === "live" ? (cur.sources ?? []).filter((x) => x.said) : [];
  if (on.length) return on.flatMap((x) => followed(x, now, b, on.length === 1));
  if (state === "waiting") return [line("Source", "The places with similar news cannot be read just now. The search goes on by itself.")];
  const from = Date.parse(s?.made_at ?? r.created_at), due = byFive(Math.max(from, standing(r) === "waiting" ? queued(r) : 0) + GRADE + AFTER), last = byFive(from + 6 * HOUR);
  const idle = vctx.idle; // no grading session chooses yet
  const when = idle ? `It is chosen ${ONCE[idle]}.` : now < due ? `Looking now, normally by ${clock(due, now)}.` : now < last ? `Still looking. It starts by ${clock(last, now)} either way.` : "Still looking. Nothing is lost.";
  const counts = s ? countsFrom(s) : r.created_at;
  return [line("Source", `${when} It counts from ${clock(Date.parse(counts), now)}, when ${s && counts !== s.created_at ? "this search began" : "you pressed Send"}.`), line("Words", !idle && now < due ? `Chosen with the source, normally by ${clock(due, now)}.` : "Chosen with the source.")];
}

// What became of the grade and the reasons (ask-learned.js): the sentence for each code. shown: the grader is shown examples
// (ASK_EXAMPLES on). Where grades are only filed, a grade that is no correction is saved and nothing reads it.
// A lasting rule: suggested, on, or gone because the two grades moved. shown: the grader is shown the rules too; else a kept one is
// only saved.
const GONE = { no_grade: "because you took your grade back", ended: "because its request was taken back" };
function ruleWords(k, shown) {
  const unread = "Zenith’s grader does not use rules yet.";
  if (k?.state === "draft") return html` Suggested rule: “${k.text.replace(/\.$/, "")}.” ${shown ? "It starts only when you tap Keep." : `Keep saves it, but ${unread}`}`;
  if (k?.state === "on") return html` Your rule: “${k.text}”${shown ? "" : `. It is saved, but ${unread}`}`;
  return k && !k.tap ? html` The rule “${k.text}” is ${k.state === "off" ? "switched off" : "withdrawn"}, ${GONE[k.why] ?? "because your grade and Zenith’s no longer differ that way"}.` : "";
}
function learnedWords(cur, now, idle = null) {
  const r = cur.request, l = cur.learned, shown = cur.examples, you = r.want_score, had = l.copy ? `Zenith already had this news, graded ${l.score}. ` : "";
  switch (l.code) {
    case "none": return "You gave no grade and no reason, so there is nothing to learn from yet.";
    case "reasons": return "Your reasons are kept as an example.";
    case "later": return l.trial ? "Saved. Your grader starts using it when your grade-number trial is over." : "Saved. Zenith’s grader does not use it yet.";
    case "off": return "Not used yet.";
    case "newer": return `${l.by} is about the same article and newer, so the grade there counts.`;
    case "wait": return !idle && standing(r) === "waiting" && now < gradeBy(r) + AFTER ? `Normally by ${clock(gradeBy(r) + AFTER, now)}.` : "After Zenith’s grade.";
    case "no_score": return `${shown ? "Kept as an example." : "Saved, but not used."} Zenith has no grade to compare it with.`;
    case "old": return `${shown ? "Kept as an example only" : "Saved, but not used"}, because the article was over three weeks old.`;
    case "headline": return cur.readsTexts ? `${shown ? "Kept as an example" : "Saved, but not used yet"}. Paste the text and it counts as a correction.` : `${shown ? "Kept as an example" : "Saved, but not used"}, because Zenith’s grader read only the headline.`;
    case "filing": return `Normally by ${clock(byFive(now + 5 * MIN), now)}.`;
    case "card": return "You changed or removed this grade on its card, and the card is what counts.";
    case "used": return had ? `${had}Your ${you} is used on that article from the next grading run.` : `Your ${you} is used from the next grading run.`;
    case "over": return `Your ${you} was used for 30 days, and that time is over.`;
    default: return `${shown ? "Kept as an example" : "Saved"}. Zenith’s ${l.score} is ${l.near ? "close to" : "in the same range as"} your ${you}${shown ? "" : ", so there is nothing to correct"}.`;
  }
}

// Not said of a sent text that the grader does not read (unread); of the page beside it, it is.
const readWords = (r, unread) => (isNum(r.words_read) && (!unread || r.text_origin === "page") ? `Read ${Number(r.words_read).toLocaleString("en-US")} word${Number(r.words_read) === 1 ? "" : "s"}${unread ? " of its page" : { pasted: " of your text", pdf: " of your PDF" }[r.text_origin] || ""}.` : "");
// Of a PDF only its text is ever stored.
const keptWords = (cur) => (cur.pdf || String(cur.needs).startsWith("pdf_") ? "The PDF itself is not kept; your reasons and grade are." : cur.request.text_origin === "pdf" ? (cur.sent ? "The PDF’s text is kept, the PDF itself is not." : "The PDF itself is not kept; your reasons and grade are.") : "Nothing you sent is lost.");
const asOf = (r, now, all = false) => html`<p class="hint">As of ${clock(now, now)} ET. <a href="${here(r.id, all)}">Check now</a></p>`;
// The answer to a request for a company (scripts/copy/requests.mjs).
const LISTED = { added: "This company is on your list now.", already: "This company was on your list already.", cannot: "This company cannot be followed." };
const CLOSE = "Nothing more to do. You can close this.";
// Stored news close to an article that Zenith did not have, and the other articles of the same message.
const nearList = (cur, now) => (!cur.near?.length ? "" : html`<p>Zenith has news close to it:</p><ul class="near">${cur.near.map((x) => { const title = decoded(x.title).replace(/^\[[A-Z/]+\]\s*/, ""), href = safeHref(x.url);
  return html`<li>${href ? html`<a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}${isNum(x.score) ? `, graded ${x.score}` : ""}, since ${clock(Date.parse(x.seen), now)}</li>`; })}</ul>`);
const togetherList = (cur, { now, idle }) => (cur.together?.length ? html`<section class="sources">${requestList("Also in this message", cur.together, now, idle)}</section>` : "");
// stays, by: ask-source-change.js staying.
const undoneWords = ({ stays, by }) => `Its ${stays === "all" ? "" : "source, "}words, grade and rule are taken back.${!stays ? "" : ` ${stays === "all" ? "The source" : "One source"} stays, because ${by === "list" ? "it is on your own list" : "another request follows it"}.`} Cards already graded stay.`;

// What the analyst sent, as it was typed; an address is shown short. A request from before the one message shows its parts.
// Short: the site and the last part of the address, which names the article.
const cutAt = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
function shortLink(u) {
  const s = String(u).replace(/^https?:\/\/(?:www\.)?/i, "").replace(/[?#].*$/, "").replace(/\/$/, "");
  if (s.length <= 32) return s;
  const parts = s.split("/"), host = cutAt(parts[0], 20);
  return parts.length > 2 ? `${host}/…/${cutAt(parts.at(-1), Math.max(8, 29 - host.length))}` : cutAt(s, 32);
}
const linked = (s) => s.split(/(https?:\/\/[^\s<>"“”]+)/i).map((p, i) => { const u = i % 2 ? bareLink(p) : ""; return safeHref(u) ? html`<a href="${safeHref(u)}" title="${u}" target="_blank" rel="noopener noreferrer">${shortLink(u)}</a>${p.slice(u.length)}` : p; });
const sentWords = ({ request: r, message: m }) => (m ? m.words : [r.input, r.why, r.grade_why].filter(Boolean).join("\n"));
const sentWith = ({ message: m }) => [m?.text ? "the article’s text" : "", m?.file ? `the PDF ${m.file}` : ""].filter(Boolean);
// An address as it can stand in the words.
const asTyped = (words, url) => (url ? [url, url.replace(/^https:\/\//, "")].find((u) => words.includes(u)) : undefined);
const LINKS_ONLY = /^(?:[\s,;&+•*·–—|\/<>()[\]"“”'‘’«»→►▪-]|and\b|or\b|\d{1,2}[.)])*$/i; // what stands beside links on a line of theirs (ask-message.js)
function sentBox(cur, vctx) {
  const m = cur.message, more = sentWith(cur);
  return html`<div class="sent" role="group" aria-label="Your message"><p>${linked(sentWords(cur))}</p>${m?.beside ? html`<small>Under +: ${linked(m.beside)}</small>` : ""}${more.length ? html`<small>With ${more.join(" and ")}</small>` : ""}</div>`;
}
// The newer look's: every article of the message stands above the words, with its headline once that is known. Of one article the first place of its
// address in the words is left out, of several each line that holds nothing but them: a sentence keeps its links. articles: those the
// message is about now; all: with the ones whose link was corrected.
function sentOnce(articles, all, vctx) {
  const [cur] = articles, m = cur.message, words = sentWords(cur), typed = [...new Set(all.map((c) => asTyped(words, c.request.url)).filter(Boolean))].sort((a, b) => b.length - a.length);
  const bare = (l) => typed.some((u) => l.includes(u)) && LINKS_ONLY.test(typed.reduce((x, u) => x.replaceAll(u, " "), l));
  const rest = all.length > 1 ? words.split("\n").filter((l) => !bare(l)).join("\n").trim() : typed.length ? words.replace(typed[0], "").replace(/[^\S\n]{2,}/g, " ").split("\n").map((l) => l.trim()).join("\n").trim() : words;
  const chips = articles.map(({ request: r, card }) => ({ href: r.url && safeHref(r.url), host: hostOf(r.url), title: decoded(card?.headline || card?.title || r.title || r.item_title) })).filter((x) => x.href);
  // The one grade of the message, while no article was given another, and its one wish for more like it.
  const grades = [...new Set(articles.map((c) => c.request.want_score).filter(isNum).map(Number))], finds = [...new Set(articles.map((c) => Boolean(c.request.keep_finding)))], more = sentWith(cur);
  return sentMessage({ article: chips, words: rest ? linked(rest) : "", grade: grades.length === 1 ? { v: grades[0], zone: zoneFor(grades[0]) } : grades.length ? { each: true } : null,
    find: extendMode(vctx.env) === "off" || finds.length > 1 ? null : finds[0], more: html`${m?.beside ? html`<small>Under +: ${linked(m.beside)}</small>` : ""}${more.length ? html`<small>With ${more.join(" and ")}</small>` : ""}` });
}
// Whether Zenith had the article, as its look-up answered (asked): [the first sentence, more of the same]. [] of a request without one.
// Its grade is the one that stands now.
function hadWords(cur, at, { now, idle }) {
  const r = cur.request, { outcome, reason } = cur.asked, open = at === "waiting" || at === "moving", since = cur.since ? ` since ${clock(Date.parse(cur.since), now)}` : " already";
  if (outcome === "filtered" && reason !== "covered") {
    const next = at === "left" ? "Send it again to add it." : open ? "Zenith is adding it now." : at === "graded" ? "Zenith added it when you sent it." : "";
    return Object.hasOwn(REASON, reason || "") ? [`Zenith had this${since} and left it out: ${reasonOf(reason)[0]}.`, `${reasonOf(reason)[1]} ${next}`.trim()] : [`Zenith had this${since} and left it out, because its filter took it out.`, next];
  }
  if (outcome === "not_collected") return r.kind !== "miss" ? [] : [at === "stuck" ? "Zenith missed this." : open && !isNum(r.score) ? `Zenith missed this and ${idle ? "has added it" : "is adding it now"}${isNum(r.want_score) ? `, with your ${r.want_score}` : ""}.` : "Zenith missed this, and has added it.", ""];
  if (!outcome) return [];
  // An article that is only here because the analyst sent it before.
  const from = added(r) ? "" : hostOf(r.item_url), by = !added(r) ? "" : cur.since ? ", when you added it" : ", because you added it", score = cur.on?.score ?? r.score;
  // Why it got that grade: the grader's own sentence, unless the card under the answer shows it.
  const why = isNum(score) && cur.on?.why && (cur.card?.card_line || cur.card?.why) !== cur.on.why ? `Its reason: ${/[.!?]$/.test(cur.on.why) ? cur.on.why : `${cur.on.why}.`}` : "";
  return [`Zenith had this${since}${by}${from ? `, from ${from}` : ""}${isNum(score) ? `, graded ${score}` : open ? ". It is not graded yet" : ""}.`, why];
}

// The answer to one request, in pieces, in the order of the page: ans (whether Zenith had it, what was read), card, lines, and the
// buttons under them. close: nothing is left to do for it. open: its answer still changes, so the page says as of when it is. kept, soon: a hint
// that several articles can share. missed: Zenith had not collected it (adding: and it waits for its first grade; under: what the answer says beside
// that). many: it is one article of several, so what its own heading or the end of the message says is left out.
function answerOf(cur, vctx, many = false) {
  const r = cur.request, now = vctx.now, b = buttonsOf(cur, vctx), at = standing(r), mode = extendMode(vctx.env), words = (...list) => list.filter(Boolean).join(" ");
  const card = cur.card ? cardFor(vctx.look)(cur.card, { kind: r.pipeline === "aux" ? "aux" : "coverage", now, returnTo: here(r.id), grade: vctx.grade ?? null, ...(cur.twice ? { idPrefix: `r${r.id}-` } : {}) }) : "";
  if (at === "review") return { ans: r.state === "done" ? answer(`${r.number} is done.`, `${LISTED[cur.listed] ?? ""} You asked for: ${firstLine(r.input)}`.trim()) : answer(`Saved as ${r.number}.`, `${companyWhen(vctx.env)} You asked for: ${firstLine(r.input)}`), buttons: [b.another], alone: true };
  if (at === "cancelled") return { ans: cur.undone ? answer(`${r.number} is undone.`, undoneWords(cur.undone)) : r.went ? answer(`${r.number} goes on as ${r.went.number}.`, `You gave another link.${r.item_id ? " The article of this one stays an ordinary card, without your grade." : ""}`, r.earlier ? "" : html`<div class="btns"><a class="pill" href="${here(r.went.id)}">Open ${r.went.number}</a></div>`) : answer(`${r.number} is cancelled.`, r.item_id ? "The article stays an ordinary card." : ""), card, buttons: [b.another] };
  if (at === "reading") return { ans: answer("Still reading it.", many ? "" : `Saved as ${r.number}. ${CLOSE}`), lines: [line("Article", `Being read now, normally done by ${clock(byFive(Math.max(Date.parse(r.updated_at) + 5 * MIN, now)), now)}.`, [b.grade], true)], close: true, open: true, buttons: [b.another, b.cancel] };
  if (at === "needs_text") {
    // Where the grader does not read sent texts, a text alone is not enough.
    const [head, todo, need] = needOn(cur.needs, r), more = !vctx.readsTexts && need.includes("text"), link = need.includes("link");
    const what = more ? `${link ? `Add ${cur.needs === "x_post" ? "the link behind it" : "its link"}, or type its headline.` : "Type its headline."} A pasted text is saved, but Zenith’s grader does not read it yet.` : todo;
    const first = more ? [...(link ? ["link"] : []), "title", "text"] : need;
    const v = vctx.form?.request && vctx.form.body.do === "add_to" ? vctx.form.body : {};
    const words = cur.needs === "site" ? { link: "The article’s link" } : Object.fromEntries(first.slice(1).map((k) => [k, more && k === "text" ? "Its text" : { title: "Or its headline", text: "Or the text", link: "Or its link", pdf: "Or its PDF, up to 10 MB" }[k]]));
    const rest = ["title", "text", "link", "pdf"].filter((k) => !first.includes(k));
    return { ans: html`<div class="ans me" role="status"><b>${cur.pdf ? `${needOf(cur.pdf)[0]} ` : ""}${head}</b><p>${cur.asked.outcome === "not_collected" ? "Zenith had not collected this page. " : ""}${what}${isNum(r.want_score) ? ` Your ${r.want_score} is saved for it.` : asksGrade(cur) ? ` ${APART}` : ""}</p>${nearList(cur, now)}
${changeForm(r.id, "add_to", html`${first.map((k) => box(k, v, words))}<details${rest.some((k) => v[k]) ? html` open` : ""}><summary><u>Other ways to add it</u></summary>${rest.map((k) => box(k, v, { pdf: "PDF, up to 10 MB" }))}</details><button type="submit" class="go">Save</button>`)}</div>`,
      kept: keptWords(cur), needs: true, buttons: [b.grade, b.another, b.cancel] };
  }
  // An answer from before one Send did it all, or an article on its way to a list.
  const [first, more] = hadWords(cur, at, vctx);
  if (at === "left") return { ans: cur.asked.outcome === "filtered" && first ? answer(first, more) : answer("Zenith read this and left it out.", `${reasonOf(r.item_reason)[1]} Send it again to add it.`), buttons: [b.another, b.cancel] };
  if (at === "none") return { ans: answer("Not collected.", "Send it again to add it."), buttons: [b.another, b.cancel] };

  const read = readWords(r, cur.sent && !vctx.readsTexts), from = hostOf(r.item_url), open = at === "waiting" || at === "moving";
  const match = r.kind !== "miss" && (cur.asked.by === "title" || cur.asked.by === "near") ? (cur.asked.by === "title" ? "Matched by its headline." : "Matched by its address, which is nearly the one you sent.") : "";
  const other = r.kind !== "miss" && !added(r) && !match && r.url && from && hostOf(r.url) !== from ? "You sent another site’s copy of the same story." : "";
  // Without an answer of the look-up the request's own number stands first.
  const its = at === "graded" && (r.kind === "miss" || added(r)) ? `${r.number} is graded.` : at === "stuck" ? `${r.number} was not graded.` : `Saved as ${r.number}.`, close = open && !asksGrade(cur);
  const text = words(more, first && !many ? its : "", match, other, read, cur.pdf ? `${needOf(cur.pdf)[0]} Zenith went on without it.` : "", cur.refused?.state ? `${hostOf(r.url) || "The site"} did not let Zenith open the page${cur.refused.address ? ", so its headline is taken from its address" : ""}.` : "", cur.left.card ? "The article of your earlier link stays an ordinary card." : "", cur.left.text ? "The text you sent came along. If it belongs to your earlier link, paste the right one." : "", close && !many ? CLOSE : "");
  const soon = mode === "soon" && r.keep_finding ? (cur.noise ? "Saved. With a grade under 40, Zenith will not look for more like it." : "Saved. Finding similar news starts in a few days, and this request is included.") : "";
  const rule = cur.rule?.state, live = cur.search?.state === "live";
  const shown = examplesOn(vctx.env);
  const learned = line("Learned", html`${learnedWords({ ...cur, readsTexts: vctx.readsTexts, examples: shown }, now, vctx.idle)}${ruleWords(cur.rule, shown)}`, [rule === "draft" ? b.on("keep_rule", "Keep") : "", rule === "draft" ? b.on("rule_off", "No thanks") : rule === "on" ? b.on("rule_off", "Forget this rule") : "", isNum(r.want_score) ? b.forget : ""], rule !== "draft" && rule !== "on");
  const rest = html`${nearList(cur, now)}${match ? html`<div class="btns">${b.not_same}</div>` : ""}`;
  return { ans: answer(first || its, text, rest), missed: cur.asked.outcome === "not_collected" && r.kind === "miss" && at !== "stuck" ? { adding: open && !isNum(r.score) && !vctx.idle, under: text || match || cur.near?.length ? html`<div class="ans"><p>${text}</p>${rest}</div>` : "" } : null,
    card, lines: [articleLine(cur, vctx, b), ...(mode === "on" || live ? searchLines(cur, vctx, b) : []), learned], close, open: true, needs: at === "stuck" || asksGrade(cur), soon,
    buttons: [b.another, added(r) ? b.company : "", added(r) ? b.all : headlineOnly(r) || !vctx.readsTexts ? "" : b.text, live ? b.undo : b.cancel] };
}
const buttonRow = (list) => { const its = list.filter(Boolean); return html`<div class="btns">${its}</div>`; };

// The open request: what was sent and its answer. sent: the message; after: what stands after its lines (the older look's other requests).
function current(cur, vctx, sent = sentBox(cur, vctx), after = togetherList(cur, vctx)) {
  const r = cur.request, a = answerOf(cur, vctx);
  if (a.alone) return html`${a.ans}${buttonRow(a.buttons)}`;
  return html`${sent}${a.ans}${a.card ?? ""}${a.lines ? html`
${panel(a.lines)}` : ""}${a.kept ? html`
<p class="hint">Saved as ${r.number}${r.title || r.url ? html`: ${r.title || firstLine(r.url)}` : ""}. ${a.kept}</p>` : ""}${a.soon ? html`<p class="hint">${a.soon}</p>` : ""}${a.open || a.needs ? after : ""}${a.open ? asOf(r, vctx.now) : ""}
${buttonRow(a.buttons)}`;
}

// --- The newer look ---------------------------------------------------------------------------------
const DAY = 24 * HOUR;
const daysAgo = (ms, now) => Math.round((Date.parse(etParts(now).date) - Date.parse(etParts(ms).date)) / DAY);
// "Today", "Tue" within the week, else "3 Mar".
const shortDay = (ms, now) => { const n = daysAgo(ms, now), day = fmtDay(etParts(ms).date); return n < 1 ? "Today" : n < 7 ? day.split(" ")[0] : day.split(" ").slice(1).join(" "); };
// One earlier message: its grades once it has one (Claude's or the reader's), else how it stands and what is said of that.
function lookRow(r, now, open, idle = null) {
  const [status, detail, me] = rowWords(r, now, idle), at = standing(r), sent = sentWhen(r, now), graded = isNum(r.score) && (at === "graded" || at === "waiting");
  const word = (at === "graded" || at === "waiting") && (graded || isNum(r.want_score)) ? null : at === "waiting" ? "Pending" : status;
  return { href: here(r.id), z: graded ? r.score : null, zone: graded ? zoneFor(Number(r.score)) : null, you: isNum(r.want_score) ? r.want_score : null, status: word, me,
    title: titleOf(r), detail: me || (at === "graded" && graded) ? "" : detail.replace(sent, "").trim(), day: shortDay(Date.parse(r.created_at), now), here: r.id === open, fold: PATH };
}
// A message of several articles (ask.js asSent) as one card: the headline and both grades of the one Claude graded highest, else of the first; under it
// how many there are and every grade of Claude's, in the order sent, then how many have none. One that needs the reader says so in place of the grades, as
// it does on a card of its own. It leads to the start of its message; while that is open, to the address
// it was opened by (whole: from its start).
const COUNT = ["no", "one", "two", "three", "four", "five"], counted = (n) => COUNT[n] ?? String(n);
const UNGRADED = { waiting: "pending", reading: "being read", needs_text: "to complete", stuck: "not graded", moving: "moving", left: "left out", cancelled: "cancelled", none: "not collected", graded: "in Zenith already", review: "in review" };
function messageRow(all, now, open, whole, idle = null) {
  const list = all.filter((r) => !r.earlier), its = all.find((r) => r.id === open), n = list.length, at = (r) => lookRow(r, now, open, idle), grade = (r) => (at(r).z === null ? null : Number(r.score));
  const best = list.reduce((a, r) => (grade(r) !== null && (a === null || grade(r) > grade(a)) ? r : a), null), top = best ?? list.find((r) => standing(r) !== "cancelled") ?? list[0], row = at(top);
  const place = { href: here((its ?? list[0]).id, its ? whole : all.length > 1), here: Boolean(its) };
  if (n === 1) return { ...row, ...place };
  const need = list.map(at).find((x) => x.me), left = Map.groupBy(list.filter((r) => grade(r) === null), (r) => UNGRADED[standing(r)]);
  const due = !best && left.size === 1 && left.has("pending") ? at(list.reduce((a, r) => (queued(r) > queued(a) ? r : a))).detail : "";
  return { ...row, ...(need ? { status: need.status, me: true } : {}), ...place,
    detail: due ? `${n} articles. ${due}` : `${n} articles: ${[...list.map(grade).filter((g) => g !== null), ...[...left].map(([word, l]) => `${counted(l.length)} ${word}`)].join(", ")}` };
}
// The open message, of any number of articles: what was sent, every article in the order sent, and once what they share. form: a refused change of one of them.
// whole: it opens at its start, else at the article of cur.
function messageTalk(list, cur, vctx) {
  const { form, whole } = vctx, mine = (c) => c.request.id === cur.request.id, own = (c) => ({ ...vctx, form: mine(c) ? form : null }), alert = form ? html`<div class="ans me" role="alert"><b>Not saved.</b><p>${form.error}</p></div>` : "";
  const articles = list.filter((c) => !c.request.earlier), n = articles.length, many = n > 1, sent = sentOnce(articles, list, vctx);
  if (list.length === 1) return html`${alert}${current(cur, vctx, sent, "")}`;
  const cards = new Set(), parts = list.map((c) => {
    const key = c.card && `${c.request.pipeline}:${c.request.item_id}`, twice = cards.has(key);
    if (key) cards.add(key);
    return { cur: c, no: articles.indexOf(c) + 1, ...answerOf({ ...c, twice }, own(c), many) };
  });
  const its = parts.filter((p) => p.no), all = n === 2 ? "both" : `all ${counted(n)}`, same = (l) => l.every((x) => String(x) === String(l[0]));
  // Zenith had none of them: said once, before them. One that was cancelled or could not be graded still says so itself.
  const missed = many && articles.every((c) => c.asked.outcome === "not_collected" && c.request.kind === "miss") && its.some((p) => p.missed), adding = missed && its.every((p) => p.missed?.adding), wants = articles.map((c) => c.request.want_score);
  const start = missed ? answer(`Zenith missed ${all}${adding ? ` and is adding them now${isNum(wants[0]) && same(wants) ? `, with your ${wants[0]}` : ""}` : ", and has added them"}.`, "") : "";
  // A line that every article with such a line has in the same words is said once, after them. Its buttons stay with each article.
  const shared = many ? [...new Set(its.flatMap((p) => (p.lines ?? []).map((l) => l.key)))].map((key) => its.map((p) => (p.lines ?? []).filter((l) => l.key === key)).filter((l) => l.length))
    .filter((l) => l.length > 1 && l.every((x) => x.length === 1 && x[0].alone) && same(l.map(([x]) => x.words))).map((l) => ({ ...l[0][0], buttons: [], of: l.length })) : [];
  const once = (p) => (p.lines ?? []).filter((l) => p.no && shared.some((x) => x.key === l.key)), hints = Map.groupBy(parts.flatMap((p) => [p.kept, p.soon].filter(Boolean)), (x) => x), apart = (x) => x && hints.get(x).length < 2;
  const part = (p) => {
    const r = p.cur.request, title = titleOf(r), href = safeHref(r.url), gone = once(p), lines = (p.lines ?? []).filter((l) => !gone.includes(l));
    return messagePart({ at: mine(p.cur) && !whole, label: !p.no ? `Earlier link: ${title}` : many ? `Article ${p.no} of ${n}: ${title}` : title, head: !p.no ? "Earlier link" : many ? `${p.no} of ${n}` : "", number: many && p.no ? r.number : "",
      title: p.card || !(many || !p.no) ? null : { words: title, href }, body: html`${mine(p.cur) ? alert : ""}${missed && p.missed ? p.missed.under : p.ans}${p.card ?? ""}${panel(lines)}${[p.kept, p.soon].filter(apart).map((x) => html`<p class="hint">${x}</p>`)}${buttonRow([...gone.flatMap((l) => l.buttons), ...p.buttons])}` });
  };
  const for_ = Map.groupBy(shared, (l) => l.of), notes = [...hints].filter(([, l]) => l.length > 1).map(([x]) => x).concat(many && its.some((p) => p.close) && !its.some((p) => p.needs) ? [CLOSE] : []);
  return html`${sent}${start}${parts.map(part)}${[...for_].map(([k, lines]) => messagePart({ head: k === n ? `For ${all}` : `For ${counted(k)} of the ${counted(n)}`, body: panel(lines) }))}${notes.map((x) => html`<p class="hint">${x}</p>`)}${its.some((p) => p.open) ? asOf(cur.request, vctx.now, whole) : ""}`;
}
function lookView({ vctx, cur, open, param, needsYou, messages, mine, find }) {
  const { env, now } = vctx, form = vctx.form ?? null, copy = String(env?.COPY_ID ?? "").trim(), reads = textsOn(env);
  // A refusal stands where it was typed: in the box, in the company's form, or over the request it was meant for.
  const said = form ? `Not saved. ${form.error}` : "", list = form?.body.kind === "list", typed = form && !form.request && !list ? form.body : {}, v = asMessage(typed);
  const box = addBox({ action: ASK_PATH, v, sendId: v.send_id || crypto.randomUUID(), keep: find ? !(v.send_id && !v.keep_finding) : null, pdf: PDF_BOX, reads, notRead: NOT_READ,
    readBy: copy ? " The owner can read what you send." : "", error: form && !form.request && !list ? said : "" });
  const whole = !form && vctx.url.searchParams.has("all"), talk = cur ? messageTalk(open, cur, { ...vctx, form, whole, readsTexts: reads }) : param ? answer("No such request.", form ? form.error : "Send the article again.") : "";
  const sent = cur && Date.parse(cur.request.created_at);
  return addPage({ needs: needsYou.map((r) => ({ href: here(r.id), what: standing(r) === "stuck" ? "Not graded" : "Add what is missing", title: titleOf(r) })), questions: html`${(mine ?? []).filter((s) => s.ask).map((s) => question(s, now))}`,
    day: cur ? `${daysAgo(sent, now) === 1 ? "Yesterday" : shortDay(sent, now)} ${clock(sent, sent)}` : "", talk, box,
    company: lookCompany({ action: ASK_PATH, max: ASK_MAX.input, when: `${companyWhen(env)}${find ? " To get more of something, send one article like it." : ""}`, typed: list ? form.body.input ?? "" : "", error: list ? said : "" }),
    sources: mine?.length ? html`<section class="sources">${mySources(mine, now)}</section>` : "", rows: messages.map((m) => messageRow(m, now, cur?.request.id, whole, vctx.idle)) });
}

export async function askView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("ask");
  const form = vctx.form ?? null, param = form ? form.request : vctx.url.searchParams.get("r");
  const id = /^\d{1,15}$/.test(param || "") ? Number(param) : null;
  const { needs_you: needsYou, recent, messages, open, current: found, mine, ...followed } = await vctx.ask.page({ id, who: vctx.who, now: vctx.now, ...(vctx.look ? { look: true } : {}) });
  const cur = found && { ...found, ...followed };
  const find = extendMode(vctx.env) !== "off";
  const done = (body, status = 200) => ({ title: "Add news", active: "ask", body: html`<div class="ask">${form ? answer("Not saved.", form.error) : ""}${body}</div>`, status: form?.status ?? status });
  if (vctx.look) return { title: "Add news", active: "ask", body: lookView({ vctx, cur, open, param, needsYou, messages, mine, find }), status: form?.status ?? (param && !cur ? 404 : 200) };
  const lists = html`${listForm(find, vctx.env)}${mySources(mine, vctx.now)}${requestList("Your requests", recent, vctx.now, vctx.idle)}`, waiting = html`${(mine ?? []).filter((s) => s.ask).map((s) => question(s, vctx.now))}${requestList("Needs you", needsYou, vctx.now, vctx.idle)}`;
  if (param && !cur) return done(html`${answer("No such request.", "Send the article again.")}${sendForm(vctx)}${waiting}${lists}`, 404);
  if (cur) return done(current(cur, { ...vctx, readsTexts: textsOn(vctx.env) }));
  // After a refusal the form stands first, with what was typed.
  return done(form ? html`${sendForm(vctx, form.body.kind === "list" ? {} : form.body, form.pdf)}${waiting}${lists}` : html`${waiting}${sendForm(vctx)}${lists}`);
}
