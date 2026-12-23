// Portal: the Ask tab, /p/ask (switch ASK, ask-mode.js; off = the path is unknown and no page shows the tab). One form for an
// article: a link, a pasted text, a PDF or a headline, with the reasons and the grade.
//   /p/ask          the form and the analyst's requests
//   /p/ask?r=<id>   that request as it stands now: its answer, its card, what it still needs and what can be changed
// Plain forms that post to /p/api/ask and /p/api/ask/change and come back to ?r=<id>; no script of its own, and the page never
// reloads itself, so a half-typed box is never emptied. A refused form is drawn again with everything typed in it (vctx.form,
// portal.js). Every read is vctx.ask.page (ask.js askPage, handed in by index.js), so this module reaches no database, no page
// and no ingest code. Every string goes through `html`, and a code is shown in words, never as itself.
import { html, itemCard, coName, TICKER_RE } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { ASK_MAX, extendMode } from "./ask-mode.js";

const PATH = "/p/ask";
export const ASK_PATH = "/p/api/ask", CHANGE_PATH = "/p/api/ask/change";
const here = (id) => `${PATH}?r=${id}`;

// Why a collected row was left out (items.skip_reason, aux_items.skip_reason): [in a list, a sentence].
const REASON = {
  stale_on_arrival: ["an old story", "It was already old when Zenith first saw it."],
  archive_seed: ["an old story", "It was already old when Zenith first saw it."],
  undated_burst: ["no date", "It came with no date, in a batch of older pages."],
  story_dup: ["a copy", "It is a copy of a story Zenith already had."],
  muted_source: ["a muted source", "Its source is muted."],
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
  not_graded: "No new grade came, so the earlier one stays.",
  gone: "The article is no longer stored.",
};
// What a request still needs (ask-send.js NEEDS).
const NEEDS = {
  no_access: "We could not open this page. Type its headline, or paste the text.",
  x_post: "This is a post. Add the link behind it, or paste the text.",
  pdf_no_text: "Zenith could not read the text in this PDF. Paste the text or the link.",
  pdf_locked: "This PDF is locked. Paste the text or the link.",
  pdf_not: "This file is not a PDF. Paste the text or the link.",
  pdf_large: "This PDF is over 10 MB. Paste the text instead.",
  pdf_stopped: "We could not finish reading this PDF. Paste the text or the link.",
  text_kept: "Your text is saved. Zenith\u2019s grader does not read sent texts yet, so type the headline to have it graded on that.",
  could_not_read: "We tried three times and could not finish. Type its headline, or paste the text.",
};
const needWords = (code) => (Object.hasOwn(NEEDS, code || "") ? NEEDS[code] : NEEDS.could_not_read);
const stuckWords = (code) => (Object.hasOwn(STUCK, code || "") ? STUCK[code] : "Zenith did not grade it.");

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
const firstLine = (s) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > 140 ? `${t.slice(0, 139)}…` : t; };
export function ago(iso, now) {
  const m = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return "";
  if (m < 1) return "just now";
  const [n, w] = m < 60 ? [m, "minute"] : m < 2880 ? [Math.floor(m / 60), "hour"] : [Math.floor(m / 1440), "day"];
  return `${n} ${w}${n === 1 ? "" : "s"} ago`;
}

const REVIEW = new Set(["source", "list", "question"]); // source and question: closed, older requests only
const isNum = (n) => n !== null && n !== undefined && Number.isFinite(Number(n));
const fromWords = (r) => { const h = hostOf(r.item_url); return r.item_source === "ask_added" ? "We have this, added by you" : `We have this${h ? ` from ${h}` : ""}`; };
const gradedWords = (r) => (isNum(r.score) ? `graded ${r.score}` : "graded");
// The grader scores an article first seen more than 21 days after its date low. One added by hand is first seen that moment.
const lateWords = (r) => (Date.parse(r.item_seen) - Date.parse(r.item_published) > 21 * 86_400_000
  ? `Its page is dated ${r.item_published.slice(0, 10)}, and news more than three weeks old usually gets a low grade.` : "");
const saidWords = (r) => (isNum(r.want_score) && isNum(r.score) ? `You said ${r.want_score}, Zenith said ${r.score}.` : "");

// One request as a list row: [status, detail].
function rowWords(r, now) {
  const when = ago(r.created_at, now);
  if (REVIEW.has(r.kind)) {
    return r.state === "done" ? ["Done", `Stored ${when}.`] : r.state === "working" ? ["In review", `Stored ${when}.`] : ["Queued", `Stored ${when}.`];
  }
  if (r.cancelled_at) return ["Cancelled", `You sent it ${when}.`];
  if (r.read_state === "needs_text") return ["Needs you", "Open it to add the headline or the text."];
  if (r.read_state === "reading") return ["Reading", "Saved. Still reading it."];
  const grade = isNum(r.score) ? `Graded ${r.score}` : "Graded";
  if (r.kind === "miss") {
    if (r.state === "stuck") return ["Not graded", `You added it ${when}. Open it to see why.`];
    return r.item_state === "graded" ? [grade, `You added it ${when}. ${saidWords(r)}`.trim()] : ["Waiting", `You added it ${when}. Normally graded within the hour.`];
  }
  if (r.kind === "grade") {
    if (r.state === "stuck") return [grade, "Zenith could not grade it again, so the earlier grade stays."];
    return r.state === "done" ? [grade, `Graded again. ${saidWords(r)}`.trim()] : ["Waiting", "Waiting for a new grade, normally within the hour."];
  }
  const a = r.answer;
  if (a === "graded") return ["Found", `${fromWords(r)}, ${gradedWords(r)}.`];
  if (a === "waiting") return ["Waiting", "We have this, waiting for a grade."];
  if (a === "filtered" && r.item_reason === "covered") return ["Moving", "The grader says it is about a company you cover."];
  if (a === "filtered") return ["Left out", `Zenith read it and left it out: ${reasonOf(r.item_reason)[0]}.`];
  return ["Not collected", `You asked ${when}.`];
}

function requestList(rows, now) {
  if (!rows.length) return "";
  return html`<h2>Your requests</h2><ul>${rows.map((r) => {
    const [status, detail] = rowWords(r, now);
    return html`<li><span class="no">${r.number}</span><a class="t" href="${here(r.id)}">${r.title || hostOf(r.url) || firstLine(r.input)}</a><span class="s">${status}</span><span class="d">${detail}</span></li>`;
  })}</ul>`;
}

// The form. v: what was typed, when it is drawn again after a refusal.
function sendForm(vctx, v = {}) {
  const find = extendMode(vctx.env) !== "off";
  return html`<form method="post" action="${ASK_PATH}" enctype="multipart/form-data"><input type="hidden" name="kind" value="miss"><input type="hidden" name="send_id" value="${v.send_id || crypto.randomUUID()}">
<label>Paste the link or the text<textarea name="input" rows="4" maxlength="${ASK_MAX.sent}">${v.input || ""}</textarea></label>
<label>Or attach its PDF (up to 10 MB)<input type="file" name="pdf" accept="application/pdf,.pdf"></label>
<label>Why do you want news like this?<textarea name="why" rows="2" maxlength="${ASK_MAX.why}">${v.why || ""}</textarea></label>
${gradeFields(v)}${find ? html`<label><span><input type="checkbox" name="keep_finding" value="1"${v.send_id && !v.keep_finding ? "" : html` checked`}> Find more news like this</span></label>` : ""}
<button type="submit" class="go">Send</button></form>`;
}
const gradeFields = (v) => html`<label>The grade you would give (1 to 100, optional)<input type="number" name="want_score" min="1" max="100" step="1" inputmode="numeric" value="${v.want_score ?? ""}"></label>
<label>Why that grade?<textarea name="grade_why" rows="2" maxlength="${ASK_MAX.grade_why}">${v.grade_why || ""}</textarea></label>`;

const answer = (head, text) => html`<div class="ans" role="status"><b>${head}</b><p>${text}</p></div>`;

// The covered companies by name: [[ticker, name]...].
const companies = (tickers) => (tickers || []).filter((t) => TICKER_RE.test(t)).map((t) => [t, coName(t)]).sort((a, b) => a[1].localeCompare(b[1]));
const listForm = () => html`<details><summary>Add a company to my list</summary><form method="post" action="${ASK_PATH}"><input type="hidden" name="kind" value="list"><label>Which company?<textarea name="input" rows="2" maxlength="${ASK_MAX.input}" required></textarea></label><p>Normally within one working day.</p><button type="submit" class="go">Send</button></form></details>`;

// One change of a request: its button and, for some, its boxes.
const change = (r, what, button, boxes = "", cls = "go") => html`<form method="post" action="${CHANGE_PATH}" enctype="multipart/form-data"><input type="hidden" name="request_id" value="${r.id}"><input type="hidden" name="do" value="${what}">${boxes}<button type="submit" class="${cls}">${button}</button></form>`;
const boxesFor = (v = {}, { link = true } = {}) => html`<label>Headline<input type="text" name="title" maxlength="${ASK_MAX.title}" value="${v.title || ""}"></label>
<label>Text<textarea name="text" rows="4" maxlength="${ASK_MAX.sent}">${v.text || ""}</textarea></label>
${link ? html`<label>Link, or the website's name<input type="text" name="link" maxlength="${ASK_MAX.input}" value="${v.link || ""}"></label>` : ""}
<label>PDF (up to 10 MB)<input type="file" name="pdf" accept="application/pdf,.pdf"></label>`;
// What can be changed on a request now. v: a refused change's fields.
function changes(cur, vctx, v) {
  const r = cur.request, of = (what) => (v?.do === what ? v : {}), added = r.item_source === "ask_added", mode = extendMode(vctx.env);
  const company = r.pipeline === "coverage" ? r.ticker : null;
  return html`${r.item_id && (cur.asked.by === "title" || cur.asked.by === "near") && r.kind !== "miss" ? change(r, "not_same", "Not the same article? Add it", "", "lnk") : ""}
<details${v?.do === "add_to" ? html` open` : ""}><summary>Add the text${added ? ", the link or the headline" : ""}</summary>${change(r, "add_to", "Save", added || !r.item_id ? boxesFor(of("add_to")) : html`<label>Text<textarea name="text" rows="4" maxlength="${ASK_MAX.sent}">${of("add_to").text || ""}</textarea></label><label>PDF (up to 10 MB)<input type="file" name="pdf" accept="application/pdf,.pdf"></label>`)}</details>
<details${v?.do === "edit" ? html` open` : ""}><summary>Change my grade</summary>${change(r, "edit", "Save", html`<label>Why do you want news like this?<textarea name="why" rows="2" maxlength="${ASK_MAX.why}">${(v?.do === "edit" ? v.why : r.why) || ""}</textarea></label>${gradeFields(v?.do === "edit" ? v : r)}`)}${isNum(r.want_score) ? change(r, "remove_grade", "Forget my grade", "", "lnk") : ""}</details>
${added ? html`<details><summary>Change company</summary>${change(r, "add_to", "Save", html`<label>Company<select name="ticker">${companies(vctx.tickers).map(([t, name]) => html`<option value="${t}"${t === company ? html` selected` : ""}>${name === t ? t : `${name} (${t})`}</option>`)}<option value="other"${company ? "" : html` selected`}>Another company (goes to Auxiliary)</option></select></label>`)}</details>` : ""}
${mode !== "off" && (!r.keep_finding || cur.search === "low") ? change(r, "find_more", r.keep_finding ? "Look anyway" : "Find more news like this", "", "lnk") : ""}
${cur.search === "live" ? "" : change(r, "cancel", "Cancel this request", "", "lnk")}`;
}
const checkNow = (r) => html`<p><a href="${here(r.id)}">Check now</a></p>`;
const readWords = (r) => (r.text_origin === "headline" ? "Graded on the headline only." : isNum(r.words_read) ? `Zenith read ${r.words_read} words${{ pasted: " of your text", pdf: " of the PDF" }[r.text_origin] || ""}.` : "");

// The open request: its answer, its card and the step it offers.
function current(cur, vctx) {
  const r = cur.request, n = `Number ${r.number}.`, v = vctx.form?.body;
  const card = cur.card ? itemCard(cur.card, { kind: r.pipeline === "aux" ? "aux" : "coverage", now: vctx.now, returnTo: here(r.id), grade: vctx.grade ?? null }) : "";
  if (REVIEW.has(r.kind)) return r.state === "done" ? answer(`${r.number} is done.`, firstLine(r.input)) : answer(`Stored as ${r.number}.`, `${firstLine(r.input)} Normally within one working day.`);
  if (r.cancelled_at) return html`${answer("Cancelled.", `${r.item_id ? "The article stays an ordinary card. " : ""}${n}`)}${card}`;
  if (r.read_state === "reading") return html`${answer("Saved. Still reading it.", n)}${checkNow(r)}${changes(cur, vctx, v)}`;
  if (r.read_state === "needs_text") return html`${answer(needWords(cur.needs), `Your request is saved. ${n}`)}${change(r, "add_to", "Save", boxesFor(v?.do === "add_to" ? v : {}))}${change(r, "cancel", "Cancel this request", "", "lnk")}`;
  const more = [cur.needs ? needWords(cur.needs) : "", readWords(r), cur.sent && !r.url ? "Add the link or the website\u2019s name, and Zenith can follow that site." : "",
    extendMode(vctx.env) === "soon" && r.keep_finding ? "Saved. Finding similar news starts in a few days, and this request is included." : "", n].filter(Boolean).join(" ");
  const shown = (head, text) => html`${answer(head, [text, more].filter(Boolean).join(" "))}${card}${changes(cur, vctx, v)}`;
  if (r.state === "stuck") return shown(r.kind === "miss" && !isNum(r.score) ? `Added as ${r.number}, but not graded.` : "The earlier grade stays.", stuckWords(cur.stuck));
  if (r.kind === "miss" || r.kind === "grade") {
    return r.item_state === "graded" ? shown(r.kind === "miss" ? `Added as ${r.number}, ${gradedWords(r)}.` : `Graded again: ${isNum(r.score) ? r.score : "no number"}.`, `${saidWords(r)} ${lateWords(r)}`.trim())
      : shown(isNum(r.score) ? "Waiting for a new grade." : `Added as ${r.number}. Waiting for a grade.`, ["Normally graded within the hour.", isNum(r.score) ? "The card keeps its grade until then." : "", lateWords(r)].filter(Boolean).join(" "));
  }
  const a = r.answer;
  if (a === "graded" || a === "waiting") {
    const copy = r.url && r.item_url && hostOf(r.url) !== hostOf(r.item_url) ? "You sent another site's copy of the same story." : cur.asked.by === "title" ? "Matched by its headline."
      : cur.asked.by === "near" ? "Matched by its address, which is nearly the one you sent." : "";
    return shown(a === "graded" ? `${fromWords(r)}, ${gradedWords(r)}.` : "We have this, waiting for a grade.", [saidWords(r), copy, a === "waiting" ? "Normally graded within the hour." : ""].filter(Boolean).join(" "));
  }
  // An answer from before one Send did it all, or an article on its way to Coverage.
  return a === "filtered" ? answer("Zenith read this and left it out.", `${reasonOf(r.item_reason)[1]} Send it again to add it. ${n}`) : answer("Not collected.", `Send it again to add it. ${n}`);
}

export async function askView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("ask");
  const form = vctx.form ?? null, param = form ? form.request : vctx.url.searchParams.get("r");
  const id = /^\d{1,15}$/.test(param || "") ? Number(param) : null;
  const { recent, current: cur } = await vctx.ask.page({ id, who: vctx.who });
  const refused = form ? answer("Not saved.", form.error) : "";
  const done = (body, status = 200) => ({ title: "Add news", active: "ask", body: html`<div class="ask">${refused}${body}</div>`, status: form?.status ?? status });
  const typed = form && !form.request && form.body.kind !== "list" ? form.body : {};
  if (param && !cur) return done(html`${answer("No such request.", "Send the article again.")}${sendForm(vctx)}${requestList(recent, vctx.now)}`, 404);
  return done(cur ? html`${current(cur, vctx)}<p><a href="${PATH}">Send another article</a></p>` : html`${sendForm(vctx, typed)}${requestList(recent, vctx.now)}<p>To get more of something, send one article like it.</p>${listForm()}`);
}
