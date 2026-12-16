// Portal: the Ask tab, /p/ask (switch ASK, ask-mode.js; off = the path is unknown and no page shows the tab). One box
// for a link or a headline; its answer, the card and the next step (grade it again, add it); the analyst's requests.
//   /p/ask          the box, the recent requests, and the form for anything else
//   /p/ask?r=<id>   the same with that request's answer, as it stands now
// Plain forms that post to /p/api/ask and come back to ?r=<id>; no script of its own. Every read is vctx.ask.page (ask.js
// askPage, handed in by index.js), so this module reaches no database, no page and no ingest code. Every string goes
// through `html`, and a skip reason is shown in words from REASON, never as its code.
import { html, itemCard, coName, TICKER_RE } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { ASK_MAX } from "./ask-mode.js";

const PATH = "/p/ask";
export const ASK_PATH = "/p/api/ask";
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
  covered: ["about a company you cover", "You added it under another company, and the grader says it is about a company you cover, so neither list shows it. Add it under that company."],
};
const reasonOf = (code) => (Object.hasOwn(REASON, code || "") ? REASON[code] : ["filtered", "Its filter took it out."]);
const STUCK = {
  grading_failed: "Zenith tried several times and could not grade it. Paste the link again and add it to have it tried once more.",
  covered: "The grader says it is about a company you cover. Paste the link again and add it under that company.",
  left_out: "It was taken out before it was graded. Paste the link again and add it to put it back.",
  gone: "The article is no longer stored.",
};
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

const REVIEW = new Set(["source", "list", "question"]);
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
    return r.state === "done" ? ["Done", `Stored ${when}.`] : r.state === "working" ? ["In review", `Stored ${when}.`] : ["Queued", `Stored ${when}. It goes on the Friday review.`];
  }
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
  if (a === "filtered" && r.item_reason === "covered") return ["Add it again", "The grader says it is about a company you cover. Open it to add it there."];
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

const hidden = (kind, id) => html`<input type="hidden" name="kind" value="${kind}">${id ? html`<input type="hidden" name="request_id" value="${id}">` : ""}`;

const askBox = (value = "") => html`<form method="post" action="${ASK_PATH}">${hidden("find")}<label>Paste a link or a headline<textarea name="input" rows="2" maxlength="${ASK_MAX.input}" placeholder="https://example.com/story" required>${value}</textarea></label><button type="submit" class="go">Did you find this?</button></form>`;

const answer = (head, text) => html`<div class="ans" role="status"><b>${head}</b><p>${text}</p></div>`;

// The covered companies by name: [[ticker, name]...].
const companies = (tickers) => (tickers || []).filter((t) => TICKER_RE.test(t)).map((t) => [t, coName(t)]).sort((a, b) => a[1].localeCompare(b[1]));
// The one covered company a headline names, so the form opens on it; none or several: the analyst picks.
export function namedIn(title, list) {
  const t = ` ${String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const hits = list.filter(([, name]) => { const n = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); return n.length > 2 && t.includes(` ${n} `); });
  return hits.length === 1 ? hits[0][0] : null;
}

function addForm(r, tickers) {
  // It opens on the company the grader named (an article added under another one), else on the one the headline names.
  const list = companies(tickers), named = r.covered_ticker || namedIn(r.title, list);
  return html`<form method="post" action="${ASK_PATH}">${hidden("miss", r.id)}
<label>Headline<input type="text" name="title" maxlength="${ASK_MAX.title}" value="${r.title || ""}" required></label>
<label>Company<select name="ticker" required><option value="">Choose a company</option>${list.map(([t, name]) => html`<option value="${t}"${t === named ? html` selected` : ""}>${
  name === t ? t : `${name} (${t})`}</option>`)}<option value="other">Another company (goes to Auxiliary)</option></select></label>
<label>Its name, if another company<input type="text" name="entity" maxlength="${ASK_MAX.entity}" placeholder="Leave empty for a covered company"></label>
<label>Why it matters to you<textarea name="why" rows="2" maxlength="${ASK_MAX.why}"></textarea></label>
<label>The grade you would give (1 to 100, optional)<input type="number" name="want_score" min="1" max="100" step="1" inputmode="numeric"></label>
<p>An article more than three weeks old usually gets a low grade, because it is late.</p>
<button type="submit" class="go">Add it</button></form>`;
}

const otherForm = () => html`<h2>Something else?</h2><form method="post" action="${ASK_PATH}"><label>What you need<select name="kind"><option value="source">More news like this</option><option value="list">Change my list</option><option value="question">A question</option></select></label><label>In your words<textarea name="input" rows="2" maxlength="${ASK_MAX.input}" placeholder="For example: more on port automation orders" required></textarea></label><button type="submit" class="go">Send</button></form>`;

const againForm = (r) => html`<form method="post" action="${ASK_PATH}">${hidden("grade", r.id)}<button type="submit" class="lnk">Ask Zenith to grade it again</button></form>`;

// The open request: its answer, its card and the step it offers.
function current(cur, vctx) {
  const r = cur.request, n = `Number ${r.number}.`;
  const card = cur.card ? itemCard(cur.card, { kind: r.pipeline === "aux" ? "aux" : "coverage", now: vctx.now, returnTo: here(r.id), grade: vctx.grade ?? null }) : "";
  if (REVIEW.has(r.kind)) {
    return r.state === "done" ? answer(`${r.number} is done.`, firstLine(r.input))
      : answer(`Stored as ${r.number}.`, "This is not automatic yet. It goes on the Friday review, and you will see the result here.");
  }
  const said = isNum(r.want_score) ? `Your grade of ${r.want_score} is kept beside Zenith's, and is not shown to the grader.` : "";
  if (r.kind === "miss") {
    if (r.state === "stuck") return html`${answer(`Added as ${r.number}, but not graded.`, stuckWords(cur.stuck))}${card}`;
    return r.item_state === "graded" ? html`${answer(`Added as ${r.number}, ${gradedWords(r)}.`, `${saidWords(r)} ${lateWords(r)}`.trim() || "It is in your list like any other article.")}${card}${againForm(r)}`
      : html`${answer(`Added as ${r.number}. Waiting for a grade.`, ["Normally graded within the hour.", lateWords(r), said].filter(Boolean).join(" "))}${card}`;
  }
  if (r.kind === "grade") {
    if (r.state === "stuck") return html`${answer("The earlier grade stays.", `Zenith could not grade it again. ${n}`)}${card}${againForm(r)}`;
    return r.state === "done" ? html`${answer(`Graded again: ${isNum(r.score) ? r.score : "no number"}.`, `${saidWords(r)} ${n}`.trim())}${card}${againForm(r)}`
      : html`${answer("Waiting for a new grade.", `Normally within the hour. The card keeps its grade until then. ${said} ${n}`.replace(/ {2}/, " "))}${card}`;
  }
  const a = r.answer;
  if (a === "graded" || a === "waiting") {
    const copy = r.url && r.item_url && hostOf(r.url) !== hostOf(r.item_url) ? "You sent another site's copy of the same story. " : cur.asked.by === "title" ? "Matched by its headline. "
      : cur.asked.by === "near" ? "Matched by its address, which is nearly the one you sent. " : "";
    return html`${answer(a === "graded" ? `${fromWords(r)}, ${gradedWords(r)}.` : "We have this, waiting for a grade.", `${copy}${a === "waiting" ? "Normally graded within the hour. " : ""}${n}`)}
${card}${a === "graded" ? againForm(r) : ""}${cur.canAdd ? html`<details><summary>Not the same article? Add it</summary>${addForm(r, vctx.tickers)}</details>` : ""}`;
  }
  if (a === "filtered") {
    const why = reasonOf(r.item_reason)[1];
    if (cur.canAdd && r.item_reason === "covered") return html`${answer("You added this, but it is in neither list.", `${why} ${n}`)}${addForm(r, vctx.tickers)}`;
    return cur.canAdd ? html`${answer("Zenith read this and left it out.", `${why} If it matters to you, add it and it is graded like any other article. ${n}`)}${addForm(r, vctx.tickers)}`
      : answer("Zenith read this and left it out.", `${why} Paste the article's link to add it. ${n}`);
  }
  if (!r.url) return answer("Not collected.", `Zenith has no story with this headline in the last 30 days. Paste the article's link to add it. ${n}`);
  const say = cur.asked.site ? "Zenith reads this site, so its filter may have left this out." : "Zenith does not have this story.";
  const next = cur.asked.read === false && !r.title ? "It could not read the page: type the headline to add it." : "Add it and it is graded like any other article, normally within the hour.";
  return html`${answer("Not collected.", `${say} ${next} ${n}`)}${cur.canAdd ? addForm(r, vctx.tickers) : ""}`;
}

export async function askView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("ask");
  const param = vctx.url.searchParams.get("r");
  const id = /^\d{1,15}$/.test(param || "") ? Number(param) : null;
  const { recent, current: cur } = await vctx.ask.page({ id, who: vctx.who });
  const done = (body, status = 200) => ({ title: "Ask", active: "ask", body: html`<div class="ask">${body}</div>`, status });
  if (param !== null && !cur) return done(html`${askBox()}${answer("No such request.", "Paste the link or the headline again.")}${requestList(recent, vctx.now)}`, 404);
  if (!cur) return done(html`${askBox()}${requestList(recent, vctx.now)}${otherForm()}`);
  // The box shows what was asked while its answer is open; after a step was taken it is empty, ready for the next one.
  return done(html`${askBox(cur.request.kind === "find" ? cur.request.input : "")}${current(cur, vctx)}${
    REVIEW.has(cur.request.kind) ? html`${otherForm()}${requestList(recent, vctx.now)}` : ""}`);
}
