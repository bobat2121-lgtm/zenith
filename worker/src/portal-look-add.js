// The newer look's Add news and Phone alerts pages, the More menu and the foot that signs out (switch LOOK). The base style
// is portal-look-base.js; the colours are its variables. What a request holds and says is portal-ask.js, which hands it to the drawing
// functions here (addPage, addBox, companyBox, sentMessage, messagePart, lookScale); the Phone alerts markup is portal-alerts.js.
import { html } from "./portal-html.js";
import { ARROW } from "./portal-look-cards.js";

const TILES = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.35" y="3.35" width="7" height="7" rx="2.3"/><rect x="3.35" y="13.65" width="7" height="7" rx="2.3"/><rect x="13.65" y="13.65" width="7" height="7" rx="2.3"/><circle class="ac" cx="17.15" cy="6.85" r="4.1" fill="currentColor" stroke="none"/></svg>`;

// More, twice in the page, one of them shown: on a phone the fourth place of the bar, a sheet that works without script
// (<details>); on a laptop a plain list under the word. links: [[key, label, href]], the shell's three.
export function moreMenu({ links, active }) {
  const here = links.some(([k]) => k === active);
  const cur = (k) => (k === active ? html` aria-current="page"` : "");
  return html`<details class="more"><summary${here ? html` aria-current="page"` : ""}>${TILES}More</summary><div class="more-bd"><div class="more-in"><h2>More</h2>${
    links.map(([k, label, href]) => html`<a href="${href}"${cur(k)}>${label}${ARROW}</a>`)}<button type="button" class="more-x" hidden>Close</button></div></div></details>
<div class="more-list"><p>${TILES}More</p>${links.map(([k, label, href]) => html`<a href="${href}"${cur(k)}>${label}</a>`)}</div>`;
}

// Who is signed in, the way out and Pair a device: at the foot of Phone alerts. While phone alerts are off that page does not
// exist, and the foot stands on every page, so there is always a way to sign out. mode and copy as portal-shell.js page().
export function accountFoot({ mode, copy }) {
  const out = (action) => html`<form method="post" action="${action}"><button type="submit">Sign out</button></form>`;
  const box = (words, rest) => html`<footer class="acct"><p>${words}</p>${rest}</footer>`;
  if (mode === "access") return box("Signed in through Access", "");
  if (mode === "gate") return box("Signed in", html`${out("/logout")}<a href="/account">Account</a>`);
  if (mode === "session") return box("Signed in on this device", html`${out("/p/logout")}${copy ? "" : html`<a href="/p/pair">Pair a device</a>`}`);
  return "";
}

// --- Add news: a talk with one message box under it ---------------------------------------------------
const icon = (size, d, width = 1.7) => html`<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const PLUS = icon(18, "M9 2.5v13M2.5 9h13", 1.8), UP = icon(20, "M10 16.5v-13M4.5 9 10 3.5 15.5 9", 2.1), DOWN = icon(12, "M1.5 4 6 8.5 10.5 4"), CROSS = icon(12, "M2 2l8 8M10 2l-8 8"),
  TEXT = icon(18, "M2.5 4h13M2.5 9h13M2.5 14h8"), PDF = icon(18, "M4 1.8h6.6L15 6.2v10H4zM10.400 2v4.400h4.400"), LIST = icon(18, "M2.5 4.5h8M2.5 9h8M2.5 13.5h5M13.5 9.5v6M10.500 12.500h6");

// The cards' scale, bare, with the number box of a page without script: the parts portal-shell.js ASK_SCRIPT looks for.
export const lookScale = (value) => html`<div class="grade"><label class="num">Your grade, 1 to 100<input type="number" name="want_score" min="1" max="100" step="1" inputmode="numeric" value="${value ?? ""}"></label><div class="scale" hidden><div class="gt"><b>Your grade</b><span>Slide it, or say it in your words</span></div>
<div class="ro"><span class="v"></span><span class="zone"></span><div class="step" hidden><button type="button" class="dn" aria-label="Minus one">−</button><button type="button" class="up" aria-label="Plus one">+</button></div></div>
<div class="from"><span class="mean"></span><button type="button" class="lnk clr">No grade</button></div><div class="sl"></div></div></div>`;

// The message box. The form, its fields and what the server says to them are the ones of the older page. v: what the boxes hold (message,
// input, want_score); keep: the tick of "Find more like this", or null while that feature is off; error: why it was refused.
export function addBox({ action, v, sendId, keep, pdf, reads, notRead, readBy, error = "" }) {
  const text = reads ? "Paste the article’s text" : "Type its headline, or paste its text";
  return html`<form method="post" action="${action}" enctype="multipart/form-data" class="box${v.input ? " with-text" : ""}" aria-label="Add news"><input type="hidden" name="kind" value="miss"><input type="hidden" name="send_id" value="${sendId}">
<div class="chips"></div><label class="words"><span class="vh">The article’s link, and why it matters</span><textarea name="message" rows="1" placeholder="Paste up to five links and say why they matter">${v.message}</textarea></label>
<div class="extra"><label class="tx">${reads ? "The article’s text" : "Its headline or its text"}<textarea name="input" rows="4" placeholder="Paste it here">${v.input || ""}</textarea>${reads ? "" : html`<small>${notRead}</small>`}</label><button type="button" class="off" data-do="notext" aria-label="Take the text out" hidden>${CROSS}</button><label class="pd">Attach a PDF, up to 10 MB${pdf}</label></div>
${lookScale(v.want_score)}<p class="say" role="status"></p><p class="er" role="alert">${error}</p>
<details class="plus"><summary aria-label="Other ways to add">${PLUS}</summary><div class="menu"><button type="button" data-do="text">${TEXT}${text}</button><button type="button" data-do="pdf">${PDF}<span>Attach a PDF<small>Up to 10 MB</small></span></button><button type="button" data-do="company">${LIST}Add a company to my list</button></div></details>
${keep === null ? "" : html`<label class="find-more"><input type="checkbox" name="keep_finding" value="1"${keep ? html` checked` : ""}><span>Find more like this</span></label>`}<button type="submit" class="send" aria-label="Send">${UP}</button>
${readBy ? html`<p class="fine">Published news only. Nothing private from a company, a client or your firm.${readBy}</p>` : ""}</form>`;
}
// Asking for a whole company: its own small form, behind the plus on a phone and beside the talk on a laptop.
export const companyBox = ({ action, max, when, typed = "", error = "" }) => html`<details class="co"${error ? html` open` : ""}><summary>${LIST}Add a company to my list</summary><form method="post" action="${action}"><input type="hidden" name="kind" value="list"><label>Which company?<textarea name="input" rows="2" maxlength="${max}" required>${typed}</textarea></label>${error ? html`<p class="er" role="alert">${error}</p>` : ""}<p class="hint">${when}</p><div class="btns"><button type="button" class="pill" data-do="noco" hidden>Cancel</button><button type="submit" class="go">Send</button></div></form></details>`;

const tile = (host) => html`<i aria-hidden="true">${(host || "?")[0].toUpperCase()}</i>`;
const chip = ({ href = null, host, title }) => {
  const inside = html`${tile(host)}<span><small>${host}</small>${title ? html`<b>${title}</b>` : ""}</span>`;
  return href ? html`<a class="chip" href="${href}" target="_blank" rel="noopener noreferrer">${inside}</a>` : html`<span class="chip">${inside}</span>`;
};
// What was sent: its article ({ href, host, title }, a list of them, or null), the words, the grade ({ v, zone }, { each: true } when its articles have
// grades of their own, or null), and what came with it.
export const sentMessage = ({ article, words, more, grade, find }) => html`<div class="sent" role="group" aria-label="Your message">${[article ?? []].flat().map(chip)}${words ? html`<p>${words}</p>` : ""}${more}
<p class="mg">${grade?.each ? html`<span>Graded one by one</span>` : grade ? html`<span class="z-${grade.zone.band}"><b>${grade.v}</b> ${grade.zone.label}</span>` : html`<span>No grade</span>`}${find === null ? "" : html`<span>${find ? "Find more like this" : "Only this one"}</span>`}</p></div>`;

// One article of an open message of several, or what stands once for them. head: its place ("2 of 5"); number: its request's; title ({ words, href or null }):
// what it is about, where no card says it; at: the page opens here; label: its name for a screen reader (else head).
export const messagePart = ({ label, head, number = "", title = null, at = false, body }) => html`<section class="part${at ? " at" : ""}" aria-label="${label ?? head}">${head ? html`<h2>${head}${number ? html`<span>${number}</span>` : ""}</h2>` : ""}${
  title ? html`<p class="pt">${title.href ? html`<a href="${title.href}" target="_blank" rel="noopener noreferrer">${title.words}</a>` : title.words}</p>` : ""}${body}</section>`;

// One earlier message: { href, z, you (a number, or null), zone, status, me (it needs the reader), title, detail, day, here, fold }.
// here: its talk is open. Its card then leads to the page without it (fold), and with ADD_JS it folds and unfolds the talk in place.
const row = (r) => html`<li${r.here ? html` class="here"` : ""}><a href="${r.here ? r.fold : r.href}"${r.here ? html` aria-current="true" aria-expanded="true" data-other="${r.href}"` : ""}><span class="gr">${r.status ? html`<span class="st${r.me ? " me" : ""}">${r.status}</span>` : html`<b class="z${r.zone ? ` z-${r.zone.band}` : ""}">${r.z ?? "·"}</b><b>${r.you ?? "·"}</b>`}</span><span class="t">${r.title}${r.detail ? html`<small>${r.detail}</small>` : ""}</span><span class="day">${r.day}${r.here ? DOWN : ""}</span></a></li>`;
const needsLine = ({ href, what, title }, head) => html`<a href="${href}">${head}<span>${what}: ${title}</span></a>`;
function needsBar(list) {
  if (!list.length) return "";
  const head = html`<b>Needs you</b>`, [first] = list;
  if (list.length === 1) return html`<section class="needs" aria-label="Needs you">${needsLine(first, head)}</section>`;
  return html`<details class="needs"><summary>${head}<em>${list.length}</em><span>${first.what}: ${first.title}</span>${DOWN}</summary>${list.map((x) => needsLine(x, ""))}</details>`;
}
// The page: what needs the reader, the talk (one request, opened, or ""), the box; beside them on a laptop, above them on a phone, the
// earlier messages (rows), the company form and the sources. day: when the open request was sent.
export function addPage({ needs, questions, day, talk, box, company, sources, rows }) {
  const empty = !rows.length && !talk;
  return html`<div class="ask${empty ? " first" : ""}">${needsBar(needs)}${questions}${talk ? html`<section class="talk" aria-label="Your message and its answer">${day ? html`<p class="day">${day}</p>` : ""}${talk}</section>` : ""}${box}
${empty ? html`<div class="eg"><p>For example</p><div class="sent">${chip({ host: "example.com", title: "A port orders its first robots" })}<p>The port’s first robot order, with its size stated. I would rate this 75.</p></div></div>` : ""}<div class="side">${rows.length ? html`<section class="past" aria-label="Sent before"><div class="hd gr" aria-hidden="true"><span>Claude</span><span>You</span></div><ol>${rows.map(row)}</ol></section>` : ""}${company}${sources}</div></div>`;
}

// On every page.
export const MORE_STYLE = `
.more-bd{position:fixed;inset:0;z-index:-1;display:flex;align-items:flex-end;background:var(--scrim)}
.more-in{width:100%;max-width:640px;margin:0 auto;padding:18px 18px calc(var(--dock) + 14px);border-radius:18px 18px 0 0;background:var(--card);box-shadow:0 0 0 1px var(--line2)}
.more-in h2{margin:0 0 6px;font:680 24px/1.2 var(--f-head);letter-spacing:-.02em}.more-in a{display:flex;align-items:center;justify-content:space-between;min-height:52px;padding:0 18px 0 26px;border-top:1px solid var(--line);font-size:16px;font-weight:560;color:var(--text);text-decoration:none}.more-in a:hover svg{color:var(--text)}
.more-in a svg{width:13px;height:10px;color:var(--text2)}.more-in a[aria-current]{color:var(--text2)}.more-x{min-height:44px;margin:4px 0 0 -8px;padding:0 8px;border:0;background:none;font-weight:600;font-size:14.5px;color:var(--text2)}.more-x:hover{color:var(--text)}
.more-list{display:none}
.acct{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin:26px 14px 0;padding:14px 0 6px;border-top:1px solid var(--line);font-size:13.5px;color:var(--text3)}.acct p{width:100%;margin:0}.acct form{margin:0}.acct a{display:inline-flex;align-items:center;min-height:44px;padding:0 4px;font-weight:560;color:var(--text2)}
@media (min-width:1120px){.tabs .more{display:none}.more-list{display:block}.more-list p{display:flex;align-items:center;gap:12px;height:44px;margin:0 0 4px;font-size:15px;font-weight:560;color:var(--text2)}.more-list a{position:relative;display:flex;align-items:center;height:34px;padding-left:31px;font-size:14px;font-weight:500;color:var(--text2);text-decoration:none}
.more-list a:hover,.more-list a[aria-current]{color:var(--text)}.more-list a[aria-current]::after{content:"";position:absolute;left:-26px;top:8px;width:3px;height:18px;background:linear-gradient(var(--red),var(--ember))}.tabs>a:nth-child(3){margin-top:20px}.acct{margin-left:22px;margin-right:22px}}
@media (min-width:1600px){.more-list a[aria-current]::after{left:-40px}}
`;

// On /p/ask and /p/alerts only. --in: how far an answer stands in from its dot; --kb: the height of a phone's keyboard (ADD_JS).
export const ADD_STYLE = `
html:has(.ask){--kb:0px;scroll-padding:128px 0 calc(var(--dock) + 84px)}main:has(.ask){padding-bottom:calc(max(var(--dock),var(--kb,0px)) + 8px)}
.ask{--in:26px;display:flex;flex-direction:column;justify-content:flex-end;min-height:calc(100vh - 170px);min-height:calc(100dvh - var(--safe) - 118px - var(--dock))}
.col:has(>.ask)>.phead h1{position:sticky;top:var(--safe);z-index:6;margin:0 14px 2px;padding:5px 0;font-size:27px;line-height:52px}.col:has(>.ask) h1::before{content:"";position:absolute;z-index:-1;inset:0 -22px;background:var(--bg);box-shadow:inset 0 -1px 0 var(--line);opacity:0}.stuck .col:has(>.ask) h1::before,html:not(.js) .col:has(>.ask) h1::before{opacity:1}
.ask .say{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}.ask .hint,.ask small{font-size:13px;line-height:1.42;font-weight:400;color:var(--text3)}.ask .hint{margin:0;overflow-wrap:anywhere}.ask .er{margin:0;font-size:14px;line-height:1.4;font-weight:560;color:var(--red-text)}.ask .er:empty{display:none}

/* what waits for the reader */
.needs{position:sticky;top:calc(var(--safe) + 72px);z-index:5;margin:0 0 auto;border-radius:12px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--line2),0 -10px 0 var(--bg)}
.needs>summary,.needs>a{display:flex;align-items:center;gap:9px;min-height:44px;padding:0 13px;font-size:14px;font-weight:400;color:var(--text2);text-decoration:none}.needs>summary~a{border-top:1px solid var(--line)}
.needs b{flex:none;font-weight:650;color:var(--red-text)}.needs em{flex:none;min-width:20px;padding:0 6px;border-radius:10px;background:var(--red);color:var(--on-red);font:700 12.5px/20px var(--f-ui);text-align:center}.needs span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.needs svg{flex:none}.needs[open] svg{transform:rotate(180deg)}.needs[open]>summary>span{visibility:hidden}.needs>:hover span{color:var(--text)}

/* the messages sent before, a line each: the newest stands next to the box */
.side{display:contents}.past{order:-2}.ask>.needs{order:-4}.ask>.ans{order:-1}.co{order:1}.ask .box{order:2}.sources{order:-3}
/* the two grades, .gr in the heading and in every row: an unseen "Claude" and "100" hold both columns open, so they stand under each other and apart at any text size */
.past .gr{flex:none;display:grid;grid-template-columns:max-content max-content;align-items:baseline}.past .gr::before,.past .gr::after{grid-row:1;align-self:start;height:0;overflow:hidden;visibility:hidden}.past .gr::before{content:"Claude";grid-column:1;padding-right:1.5em;font:400 12px/1.3 var(--f-ui)}.past .gr::after{content:"100";grid-column:2;font:640 19px/1 var(--f-head);letter-spacing:-.03em;font-variant-numeric:tabular-nums lining-nums}
.past .gr>*{grid-row:1;white-space:nowrap}.past .gr>:first-child{grid-column:1}.past .gr>:last-child{grid-column:2}.past .hd{padding:6px 8px 5px;font-size:12px;line-height:1.3;color:var(--text3)}
.past ol{display:flex;flex-direction:column-reverse;list-style:none;margin:0;padding:0}.past li{margin:0;border-top:1px solid var(--line)}.past li.here{order:-1}.ask:has(.past .here) .talk{border-top:0}
.past a{position:relative;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;min-height:46px;padding:11px 8px;font-size:14.5px;line-height:1.36;text-decoration:none}
.past b{font:640 19px/1 var(--f-head);letter-spacing:-.03em;font-variant-numeric:tabular-nums lining-nums}.past .z{color:var(--zc,var(--text3))}.past .gr>.st{grid-column:1/-1;width:0;min-width:100%;white-space:normal;font-size:12.5px;font-weight:600;color:var(--text2)}.past .st.me{color:var(--red-text)}
.past .t{flex:1 1 8em;min-width:0;color:var(--body);text-wrap:pretty;overflow-wrap:anywhere}.past .t small{display:block}.past a:hover .t{color:var(--text)}.past .day{margin-left:auto;font-size:12.5px;color:var(--text3);white-space:nowrap}.past .day svg{display:none;margin-left:8px}.past .here .day svg{display:inline;transform:rotate(180deg)}.past .here .t{font-weight:600;color:var(--text)}.past .here .t small{font-weight:400}

/* one message and its answer: a small flat dot before each part of the answer */
.talk{padding:0 0 14px;border-top:1px solid var(--line)}.past~.talk,.talk:first-child{border-top:0}.talk>.day{margin:12px 0 10px;font-size:12.5px;text-align:center;color:var(--text3)}.talk>:not(.day,.sent){margin-left:var(--in)}
.sent{width:fit-content;max-width:min(92%,540px);margin:0 0 16px auto;padding:8px 14px 11px;border-radius:18px 18px 5px 18px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--line);font-size:15.5px;line-height:1.46;color:var(--body);overflow-wrap:anywhere}
.sent p{margin:7px 0 0;white-space:pre-wrap;text-wrap:pretty}.sent>p:first-child{margin-top:0}.sent>small{display:block;margin-top:5px}.sent .mg{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;margin-top:9px;font-size:13px;white-space:normal;color:var(--text2)}.mg b{margin-right:2px;font:660 18px/1 var(--f-head);letter-spacing:-.03em;color:var(--zc);font-variant-numeric:tabular-nums}
.chip{display:flex;align-items:center;gap:10px;min-width:0;max-width:100%;min-height:52px;padding:7px 10px 7px 8px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);text-decoration:none}.sent .chip{margin:0 -6px}a.chip:hover b{text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
.chip i{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:8px;background:var(--raised);font:680 15px/1 var(--f-head);color:var(--text)}.chip>span{flex:1;min-width:0;display:flex;flex-direction:column;font-size:14.5px;line-height:1.3;color:var(--text)}.chip b{font-weight:600;text-wrap:pretty;overflow-wrap:anywhere}.chip small{font-size:12.5px;line-height:1.3;color:var(--text2)}
.ask .ans{position:relative;margin-top:0;margin-bottom:14px}.ask>.ans{margin-left:var(--in)}.ans::before,.talk .lines::before{content:"";position:absolute;left:calc(6px - var(--in));top:8px;width:8px;height:8px;border-radius:50%;background:var(--text3)}.ans.me::before{background:var(--red)}
.ans>b{display:block;font:660 17.5px/1.28 var(--f-head);letter-spacing:-.012em;overflow-wrap:anywhere;text-wrap:balance}.ans p{margin:2px 0 0;font-size:14.5px;line-height:1.42;color:var(--text2);overflow-wrap:anywhere;text-wrap:pretty}
.talk>.hint{margin-top:10px}.talk .hint a{display:inline-block;padding:13px 4px;margin:-13px 0;font-weight:600;color:var(--text)}.talk .card{margin-bottom:14px}.talk>.card:has(>.ic){width:auto}
.talk .panel{margin-bottom:0;padding:0;background:none;box-shadow:none}.lines{position:relative;list-style:none;margin:0;padding:0}.lines>li{display:grid;grid-template-columns:76px minmax(0,1fr);gap:0 8px;align-items:baseline;margin:0;padding:5px 0}
.ask .k{font-size:13.5px;color:var(--text3)}.lines .w{min-width:0;font-size:14.5px;line-height:1.46;color:var(--text2);overflow-wrap:anywhere;text-wrap:pretty}.lines .w b{font-weight:600;color:var(--text)}

.near{margin:4px 0 0;padding-left:18px;font-size:14.5px;line-height:1.42;color:var(--text2)}.near li{margin:0 0 4px;overflow-wrap:anywhere}

/* one article of several: a line and its place before it, then its own answer as if it were alone */
.sent .chip+.chip{margin-top:6px}.part{padding:12px 0 6px;border-top:1px solid var(--line)}.sent+.part{border-top:0;padding-top:0}.ask .part>h2{display:flex;align-items:baseline;gap:10px;margin:0 0 10px;font:600 13.5px/1.4 var(--f-ui);letter-spacing:0;color:var(--text)}.part>h2 span{margin-left:auto;font-size:12.5px;font-weight:400;color:var(--text3)}
.pt{margin:0 0 10px;font-size:15px;line-height:1.4;font-weight:560;color:var(--body);overflow-wrap:anywhere;text-wrap:pretty}.pt a{color:inherit;text-decoration-color:var(--under);text-underline-offset:3px}.part>.hint{margin-top:10px}.part>.card:has(>.ic){width:auto}

/* what can be changed: quiet words, their boxes open in place */
.ans .btns{margin-top:10px}.talk .btns{gap:0 20px;margin-top:0}.talk .btns form{margin:0}.talk .btns .pill{min-height:44px;padding:0;border-radius:4px;background:none;box-shadow:none;font-size:14px;font-weight:560;color:var(--text2)}.talk .btns .pill:hover,.talk details[open]>.pill{color:var(--text);box-shadow:none}.talk details[open]>.pill{text-decoration:underline;text-decoration-color:var(--under);text-underline-offset:5px}
.talk .btns details[open]{flex:1 0 100%;min-width:0}.lines .btns details[open]>form{margin-left:-84px}.talk details>form,.ans>form{display:grid;gap:12px;margin:4px 0 10px;padding:14px;border-radius:12px;background:var(--inset);box-shadow:inset 0 0 0 1px var(--line)}.ans>form{margin-top:12px}.ans>form details>:not(summary){margin-bottom:12px}
.ask form label{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}.ask form :is(input[type=text],input[type=number],textarea,select){display:block;width:100%}.ask textarea{resize:vertical}.ask form .go{justify-self:end}
.ask input[type=file]{width:100%;min-height:44px;font-size:13.5px;color:var(--text3)}.ask input[type=file]::file-selector-button{min-height:44px;margin:0 12px 0 0;padding:0 16px;border:1px solid var(--line2);border-radius:10px;background:none;color:var(--text);font:inherit;font-weight:600}.ask .file-bad{color:var(--red-text)}
.ask label.keep{grid-template-columns:22px minmax(0,1fr);gap:2px 12px;align-items:center;min-height:44px;font-size:14.5px;color:var(--text)}.keep input{width:20px;height:20px;margin:0}.keep small{grid-column:2}
.ask .small>summary{flex-wrap:wrap}.ask summary u{text-decoration-color:var(--under);text-underline-offset:3px}

/* the scale: one row while there is no grade, the cards' own once there is one */
.talk .grade button{min-height:44px;padding:0;background:none;box-shadow:none}.grade .num input{max-width:220px}.grade .gt,.grade .from{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;line-height:18px;color:var(--text3)}.gt b{font-weight:600;color:var(--text2);white-space:nowrap}.gt span{text-align:right}
.grade:not(.none) .gt,.grade.none .ro,.grade.none .from{display:none}.grade .ro{flex-wrap:nowrap;min-height:46px}.grade .zone{white-space:nowrap}.grade .ro .step{margin-left:auto}.grade .from{min-height:30px;font-size:13.5px;line-height:1.35;color:var(--text2)}.grade .mean{margin:0;min-height:0}
.grade .clr{flex:none;margin:-7px 0;padding:0 0 0 12px;font-size:13px}.grade .mean[data-said]{font-size:0}.mean[data-said]::before{font-size:13.5px;content:"From your words: \\201c" attr(data-said) "\\201d";overflow-wrap:anywhere}
.grade .sl.on{margin:4px 5px 0}.grade.none .sl.on{height:44px;margin-top:-3px;margin-bottom:-5px}.grade.none .sl :is(.zn,.num){display:none}.grade.none .sl :is(.trk,.tk,.dl){transform:translateY(-11px)}.grade.none .sl.on input[type=range]{top:0;height:44px}.grade.none .sl:hover .trk{background:var(--line2)}.grade.none .sl:focus-within .trk{outline:2px solid var(--focus);outline-offset:6px}

/* the box: it stands at the foot of the page, on the bar or on the keyboard */
.box{position:sticky;z-index:4;bottom:calc(max(var(--dock),var(--kb,0px)) + 8px);display:grid;grid-template-columns:44px minmax(0,1fr) 44px;gap:0 4px;align-items:center;padding:6px 8px 8px;border-radius:22px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2),0 -10px 14px 2px var(--bg),0 10px 0 6px var(--bg)}
.box:focus-within{box-shadow:inset 0 0 0 1px var(--under),0 -10px 14px 2px var(--bg),0 10px 0 6px var(--bg)}.box>*{grid-column:1/-1}
.chips{display:grid;gap:6px}.chips:not(:empty){padding:2px 0}.chips .chip{background:var(--inset)}.box .off{flex:none;display:grid;place-items:center;width:44px;height:44px;margin:-6px -8px -6px -6px;padding:0;border:0;background:none;color:var(--text2)}.box .off:hover{color:var(--text)}
.ask .box textarea[name=message]{min-height:44px;padding:10px 8px;border-radius:0;background:none;box-shadow:none;line-height:1.5}.js .box textarea[name=message]{height:44px;resize:none;overflow:hidden}html:not(.js) .box textarea[name=message]{min-height:120px}
.extra{display:grid;gap:10px;position:relative;padding:4px 8px}.js .extra{padding:0}.js .extra .pd{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}.js .extra .pd:has(.file-bad){position:static;width:auto;height:auto;clip-path:none;padding:4px 8px;font-size:0;gap:0}.js .pd:has(.file-bad) input{display:none}.pd .file-bad{font-size:14px;line-height:1.4}
.js .box:not(.with-text) .tx{display:none}.js .tx{margin:2px 0 6px;padding:9px 12px 10px;border-radius:12px;background:var(--field);box-shadow:inset 0 0 0 1px var(--line2);font-size:12.5px}.js .ask .tx textarea{min-height:88px;padding:4px 0;border-radius:0;background:none;box-shadow:none}.extra .off{position:absolute;right:2px;top:2px;margin:0}.box:not(.with-text) .extra .off{display:none}
.box .grade{margin:0 4px;padding-top:9px;border-top:1px solid var(--line)}.box .er{padding:7px 8px 2px}
.box .plus{grid-column:1;position:relative}.box .plus>summary{display:grid;place-items:center;width:44px;height:44px;border-radius:50%}.plus>summary:hover,.plus[open]>summary{background:var(--hover)}.plus>summary svg{transition:transform .18s}.plus[open]>summary svg{transform:rotate(45deg)}html:not(.js) .plus{visibility:hidden}
.menu{position:absolute;z-index:3;left:-4px;bottom:52px;width:max-content;max-width:calc(100vw - 32px);padding:6px;border-radius:15px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--line2)}.menu button{display:flex;align-items:center;gap:13px;width:100%;min-height:50px;padding:4px 18px 4px 12px;border:0;border-radius:10px;background:none;font-size:15.5px;font-weight:500;color:var(--text);text-align:left}.menu button:hover,.menu button:focus-visible{background:var(--hover)}
.menu svg{flex:none;color:var(--text2)}.menu small{margin-left:9px}.menu button:last-child{position:relative;margin-top:6px}.menu button:last-child::before{content:"";position:absolute;left:12px;right:12px;top:-3px;height:1px;background:var(--line)}
.ask .find-more{grid-column:2;justify-self:start;display:flex;align-items:center;gap:9px;min-height:44px;padding-right:8px;font-size:14px;color:var(--text2);cursor:pointer}.find-more input{appearance:none;position:relative;flex:none;width:34px;height:20px;margin:0;border-radius:20px;background:var(--line2);cursor:pointer;transition:background .16s}.find-more input::after{content:"";position:absolute;left:2px;top:2px;width:16px;height:16px;border-radius:50%;background:var(--text);transition:left .16s,background .16s}
.find-more input:checked{background:var(--text)}.find-more input:checked::after{left:16px;background:var(--card)}.find-more:has(:checked){color:var(--text)}
.send{grid-column:3;display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:var(--red);color:var(--on-red);transition:background .16s}.js .send:not(.can){background:var(--red-off);color:var(--on-red-off)}.send.can:hover{background:var(--red-hi)}
.box .fine{margin:0;padding:3px 8px 2px;font-size:12px;line-height:1.35;color:var(--text3);text-wrap:balance}
html:not(.js) .box{position:relative;bottom:auto}
/* on a phone, with something to read and nothing typed, it is one line */
.box.rest{padding:5px 6px;border-radius:28px}.rest>:is(.chips,.extra,.grade,.find-more,.fine){display:none}.rest>.er{padding:4px 12px 2px}.rest>.words{grid-column:2;grid-row:1}.rest>.plus,.rest>.send{grid-row:1}.ask .rest textarea[name=message]{padding:10px 2px;white-space:nowrap}

/* a whole company, and the sources */
.co>summary{gap:10px;padding:0 14px;font-size:14px}.co>summary svg,.co>summary{color:var(--text2)}.co>summary svg{width:16px;height:16px}.js .co:not([open]){display:none}.co[open]{margin:0 0 10px;border-radius:14px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}.co form{display:grid;gap:10px;margin:0;padding:0 14px 14px}.co .btns{justify-content:flex-end}.co .pill{background:none;box-shadow:none;color:var(--text2)}
.sources{margin:0 0 18px}.sources h2{margin:6px 8px 10px}.sources .reqs{list-style:none;margin:0;padding:0}.sources li{margin:0;border-top:1px solid var(--line)}.sources a{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 12px;align-items:baseline;padding:11px 8px;font-size:14.5px;text-decoration:none}.sources .no{display:none}.sources .t{overflow-wrap:anywhere;color:var(--body)}.sources .s{font-size:12.5px;font-weight:600;color:var(--text2)}.sources .s.me{color:var(--red-text)}.sources .d{grid-column:1/-1;font-size:13px;color:var(--text3);overflow-wrap:anywhere}

/* the first visit: one example */
.eg{order:-1;padding:0 2px 12px}.eg>p{margin:0 0 7px 6px;font-size:13px;color:var(--text2)}.eg .sent{width:auto;max-width:none;margin:0;border-radius:16px;background:var(--card);font-size:15px;color:var(--text2)}.eg .chip{padding-left:4px;box-shadow:none}

/* phone alerts */
.alerts .btns{margin:12px 14px 4px}.alerts:not(:has(input:not(:disabled))) [data-push=on]{background:var(--red);color:var(--on-red);box-shadow:none}.alerts:not(:has(input:not(:disabled))) [data-push=on]:hover{background:var(--red-hi)}.alerts>p,.alerts>.meta{margin-left:14px;margin-right:14px}.col .alerts .al-list{margin:0}.al-list{list-style:none;padding:0;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}.al-list>li{margin:0}.al-list>li+li{border-top:1px solid var(--line)}
.al-row{display:flex;gap:14px;align-items:flex-start;min-height:44px;padding:13px 14px;cursor:pointer}.al-row input{flex:none;width:22px;height:22px;margin:1px 0 0}.al-row input:disabled+.al-txt{opacity:.75}.al-txt{display:grid;gap:2px}.al-txt b{font-size:15px;font-weight:600;color:var(--text)}.al-txt .meta{margin:0;font-weight:400}.al-est,.al-warn{color:var(--text2)}.al-note{margin-top:18px}

@media (max-width:374px){.ask{--in:22px}.lines>li{grid-template-columns:68px minmax(0,1fr)}.lines .btns details[open]>form{margin-left:-76px}.grade .ro{gap:9px}.grade .ro .v{min-width:38px}}
@media (min-width:1120px){
main:has(.ask){display:block;padding-bottom:0}.ask{--in:34px;display:grid;grid-template-columns:minmax(0,700px) minmax(290px,1fr);grid-template-rows:auto 1fr;gap:0 48px;min-height:calc(100vh - 68px);padding-right:28px}
.col:has(>.ask)>.phead{max-width:min(700px,calc(100% - 366px))}.col:has(>.ask)>.phead h1{position:relative;top:0;margin:0;padding:0;font-size:35px;line-height:42px}.col:has(>.ask) h1::before{display:none}
.ask>*{grid-column:1}.needs{top:78px;margin:0 0 8px}.ask .side{display:block;grid-column:2;grid-row:1/span 9;align-self:start;position:sticky;top:0;z-index:6;margin-top:-64px;max-height:100vh;overflow-y:auto;scrollbar-width:none;padding:0 0 20px}.ask .side::-webkit-scrollbar{display:none}
.talk,.ask>.ans{align-self:end}.talk{border:0}.talk>.day{margin:8px 0 12px}.ans>b{font-size:19px}.ans p{font-size:15px}.ans::before{top:9px}.lines>li{grid-template-columns:92px minmax(0,1fr)}.lines .btns details[open]>form{margin-left:0}.lines .w{font-size:15px}.talk .btns{gap:0 26px}.sent{max-width:520px}
.box:first-child,.talk[hidden]:first-child+.box{grid-row:2}.box{align-self:end;bottom:18px;margin-bottom:18px;padding:8px 10px 10px;box-shadow:inset 0 0 0 1px var(--line2),0 -10px 14px 2px var(--bg),0 22px 0 4px var(--bg)}.box:focus-within{box-shadow:inset 0 0 0 1px var(--under),0 -10px 14px 2px var(--bg),0 22px 0 4px var(--bg)}.box .grade{margin:0 8px}.box .fine{text-wrap:wrap}
.past{padding:6px 8px 4px;border-radius:12px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}.past ol{flex-direction:column}.past li.here{order:0}.past .here a{column-gap:5px}.past .here .day svg{width:10px;margin-left:4px}.past a:hover{background:var(--hover)}.past .here a::before{content:"";position:absolute;left:-8px;top:11px;width:3px;height:19px;background:var(--red)}
.co,.co[open]{margin-top:10px}.js .co:not([open]){display:block}.co:not([open])>summary{width:fit-content;border-radius:10px;background:var(--card)}.co>summary:hover{color:var(--text)}.sources{margin-top:20px}
.first.ask{display:block;min-height:0;padding:0}.first .side{position:static;max-width:680px;margin:0 auto;padding:0}.first .box{position:relative;bottom:auto;max-width:680px;margin:24px auto 0;box-shadow:inset 0 0 0 1px var(--line2)}.eg{max-width:680px;margin:0 auto;padding:22px 0 0}
.alerts .btns,.alerts>p,.alerts>.meta{margin-left:22px;margin-right:22px}}
`;

// Browser source text, inside the page's one function (see portal-look-cards.js CARDS_JS). MORE_JS runs on every page: the
// sheet closes on its Close button, a tap beside it and Escape, and gives the keyboard back to More.
export const MORE_JS = `
  // More (portal-look-add.js).
  D.querySelectorAll("details.more").forEach(function (m) {
    var word = m.querySelector("summary"), x = m.querySelector(".more-x");
    var shut = function (e) { if (!m.open) return; if (e) e.preventDefault(); m.open = false; word.focus({ preventScroll: true }); };
    x.hidden = false;
    x.addEventListener("click", shut);
    m.querySelector(".more-bd").addEventListener("click", function (e) { if (e.target === this) shut(e); });
    D.addEventListener("keydown", function (e) { if (e.key === "Escape") shut(e); });
    m.addEventListener("toggle", function () { D.documentElement.classList.toggle("more-open", m.open); });
  });
`;
// On /p/ask and /p/alerts only, after portal-shell.js ASK_SCRIPT and ALERTS_SCRIPT, which do the grade and the size of a PDF.
//   - the links the grade is meant for stand above the message as chips, by the server's own rule (ask-message.js gradedOf). A link inside a
//     sentence stays there, and one whose line goes on with words is put back in it. The script keeps the message as it was typed (full) and
//     only shows it without its chips (view): what goes to the server, and what the browser's back button brings, is the whole message, word for word
//   - the plus: a pasted text, a PDF, a company; a long paste is the article's text
//   - on a phone the box is one line until it is used, and stands on the keyboard
//   - the page opens at the newest message, or at the start of an open one that is longer than the screen; at one of its articles when the address
//     names that one (messagePart at)
export const ADD_JS = String.raw`
(function () {
  var D = document, R = D.documentElement, box = D.querySelector(".box");
  if (!box) return;
  var ask = D.querySelector(".ask"), chips = box.querySelector(".chips"), words = box.elements.message, text = box.elements.input, pdf = box.elements.pdf;
  var err = box.querySelector(".er"), send = box.querySelector(".send"), plus = box.querySelector(".plus"), hint = box.querySelector(".gt span"), noText = box.querySelector("[data-do=notext]"), co = D.querySelector(".co");
  var wide = window.matchMedia("(min-width:1120px)"), mouse = window.matchMedia("(hover:hover) and (pointer:fine)");
  var links = [], MOST = 5, low = false, going = false, early = false, hinted = hint.textContent;
  noText.hidden = false;
  co.querySelector("[data-do=noco]").hidden = false;
  var count = function (s) { return (s.match(/\S+/g) || []).length; };
  var file = function () { return pdf.files && pdf.files[0]; };
  // An address in the words that names a page. A front page or an address without http stays where it was typed: the server reads it there.
  var LINK = /https?:\/\/[^\s<>"“”\/]+\/[^\s<>"“”]+/gi, FILLER = /^(?:[\s,;&+•*·–—|\/-]|and\b|or\b|\d{1,2}[.)])*$/i, LINE = /^(?:[\s,;&+•*·–—|\/<>()[\]"“”'‘’«»→►▪-]|and\b|or\b|\d{1,2}[.)])*$/i;
  var trim = function (u) {
    u = u.replace(/[.,;:!?'’»]+$/, "");
    while (/\)$/.test(u) && u.split(")").length > u.split("(").length) u = u.slice(0, -1);
    return u;
  };
  var bottom = function () { return R.scrollHeight - window.innerHeight - window.pageYOffset; };
  var down = function () { window.scrollTo(0, R.scrollHeight); };
  var ready = function () { return Boolean(links.length || file() || text.value.trim() || /[^\s.]\.[a-z]{2}/i.test(words.value)); };
  var el = function (tag, cls, t) { var e = D.createElement(tag); if (cls) e.className = cls; if (t) e.textContent = t; return e; };
  var chip = function (mark, small, big, off, name) {
    var c = el("span", "chip"), i = el("i", "", mark), s = el("span"), x = noText.cloneNode(true);
    i.setAttribute("aria-hidden", "true");
    s.appendChild(el("small", "", small)); if (big) s.appendChild(el("b", "", big));
    x.removeAttribute("data-do"); x.hidden = false; x.setAttribute("aria-label", "Take " + name + " out");
    x.addEventListener("click", function () { off(); draw(); words.focus({ preventScroll: true }); });
    c.appendChild(i); c.appendChild(s); c.appendChild(x); chips.appendChild(c);
  };
  var grow = function () { var max = wide.matches ? 260 : 176; words.style.height = "auto"; var h = Math.min(words.scrollHeight, max); words.style.height = Math.max(44, h) + "px"; words.style.overflowY = words.scrollHeight > max ? "auto" : "hidden"; };
  var used = function (on) { box.classList.toggle("rest", !on && !wide.matches && !ask.classList.contains("first")); grow(); };
  var draw = function () {
    chips.textContent = "";
    links.forEach(function (link) {
      var host = "", last = "";
      try { var u = new URL(link); host = u.hostname.replace(/^www\./, ""); last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || ""); } catch (_) {}
      chip((host || "?").charAt(0).toUpperCase(), host || link, last.length > 60 ? last.slice(0, 59) + "…" : last, function () { drop(link); }, "the link");
    });
    if (file()) chip("PDF", Math.max(1, Math.round(file().size / 1024)).toLocaleString("en-US") + " KB", file().name, function () { pdf.value = ""; }, "the PDF");
    var can = ready();
    send.classList.toggle("can", can);
    if (can && early) { err.textContent = ""; early = false; }
    var loose = {}; linksIn().forEach(function (x) { if (links.indexOf(x.u) < 0) loose[x.u] = 1; }); loose = Object.keys(loose).length;
    hint.textContent = loose && loose + links.length > 1 ? (links.length ? "For the link" + (links.length > 1 ? "s" : "") + " above. One in a sentence asks for its own" : "A link in a sentence asks for its own grade") : links.length > 1 ? "One grade for all " + links.length + ". Change one on its own card" : can ? "None yet, so it goes without one" : hinted;
    words.placeholder = can ? "Why it matters, and what you would grade it" : "Paste up to five links and say why they matter";
    if (can || words.value.trim()) used(true); else grow();
  };
  // full: the message. hid: its parts that the chips stand for, [{ from, to, us }]. done: the links in it that are finished, [{ at, u }].
  // block: where the last link of a pasted list stands: words typed straight after it begin a line of their own.
  var full = "", view = "", hid = [], done = [], block = -1, more = false;
  // The links in the message: [{ at, end, u, own (nothing but links on its line), ends (a space follows) }]. None after an address without
  // http, which the server reads first; more: there is one.
  var linksIn = function () {
    var out = [], m, bare = full.replace(LINK, function (x) { return x.replace(/\S/g, "-"); });
    more = /\S\.\S+\/\S/.test(bare); LINK.lastIndex = 0;
    while ((m = LINK.exec(full))) {
      var u = trim(m[0]);
      if (!/\S\.\S+\/\S/.test(bare.slice(0, m.index))) out.push({ at: m.index, end: m.index + u.length, u: u, ends: /\s/.test(full.charAt(m.index + m[0].length)) });
    }
    out.forEach(function (x) {
      var from = full.lastIndexOf("\n", x.at - 1) + 1, to = full.indexOf("\n", x.end), left = "";
      if (to < 0) to = full.length;
      out.forEach(function (y) { if (y.at >= from && y.end <= to) { left += full.slice(from, y.at); from = y.end; } });
      x.own = LINE.test(left + full.slice(from, to));
    });
    return out;
  };
  // Of these links, those the grade is meant for.
  var meant = function (all) {
    var gap = function (i) { return full.slice(i ? all[i - 1].end : 0, all[i].at); }, own = all.filter(function (x) { return x.own; }), n = 0;
    if (!more && all.every(function (x) { return x.u === all[0].u; })) return all;
    if (own.length) return own;
    while (n < all.length && FILLER.test(gap(n))) n++;
    if (n) return all.slice(0, n);
    return !more && all.every(function (x, i) { return !i || (FILLER.test(gap(i)) && gap(i).indexOf("\n") < 0); }) ? all : [];
  };
  // Finds the chips again, up to five, and what is left to show without them. whole: also a link that nothing follows yet, which may
  // otherwise still be being typed.
  var arrange = function (whole) {
    var all = linksIn(), p = 0, out = "", isDone = function (x) { return done.some(function (d) { return d.at === x.at; }); };
    done = all.filter(function (x) { return whole || x.ends || isDone(x); });
    links = []; hid = [];
    meant(all).filter(isDone).forEach(function (x) {
      if (links.indexOf(x.u) < 0) { if (links.length >= MOST) return; links.push(x.u); }
      var g = hid[hid.length - 1];
      if (g && FILLER.test(full.slice(g.end, x.at))) { g.end = x.end; g.us.push(x); } else hid.push({ at: x.at, end: x.end, us: [x] });
    });
    hid.forEach(function (g) {
      // What only stands there for the links goes with them: a bullet, a bracket, the space.
      var from = g.at, to = g.end, before = full.slice(p, from), row = before.slice(before.lastIndexOf("\n") + 1), shut = /^[)\]>"”'’»]+/.exec(full.slice(to));
      if ((!p || before !== row || full.charAt(p - 1) === "\n") && row && LINE.test(row)) { from -= row.length; if (shut) to += shut[0].length; }
      var left = from, right = to;
      while (left > p && /[ \t]/.test(full.charAt(left - 1))) left--;
      while (/[ \t]/.test(full.charAt(right))) right++;
      before = out + full.slice(p, left);
      if (!before || /\n$/.test(before)) { from = left; to = right; while (full.charAt(to) === "\n") to++; }
      else if (right >= full.length) to = right;
      else if (/[\n.,;:!?)]/.test(full.charAt(right))) { from = left; to = right; }
      else if (right > to) from = left;
      out += full.slice(p, from); g.from = from; g.to = p = to;
    });
    view = out + full.slice(p);
    if (words.value !== view) words.value = view;
  };
  // A place in the view as one in the message, after the chips that stand there (before: ahead of them), and back.
  var inFull = function (at, before) { hid.forEach(function (g) { if (before ? g.from < at : g.from <= at) at += g.to - g.from; }); return at; };
  var inView = function (at) { var off = 0; hid.forEach(function (g) { if (g.from < at) off += Math.min(at, g.to) - g.from; }); return at - off; };
  // Puts t in the place of a part of the message, and moves what stands behind it.
  var put = function (from, to, t) {
    var by = t.length - (to - from), on = function (at) { return at >= to ? at + by : at; };
    full = full.slice(0, from) + t + full.slice(to);
    done.forEach(function (d) { d.at = d.at >= from && d.at < to ? -1 : on(d.at); }); if (block >= 0) block = on(block);
    hid.forEach(function (g) { g.from = on(g.from); g.to = on(g.to); });
  };
  // Brings into the message what was just changed in the view: the cursor stands at the end of it.
  var typed = function (whole) {
    var now = words.value, at = words.selectionStart, tail = now.length - at, p = 0;
    if (tail > view.length || view.slice(view.length - tail) !== now.slice(at)) { tail = 0; while (tail < Math.min(now.length, view.length) && now.charAt(now.length - 1 - tail) === view.charAt(view.length - 1 - tail)) tail++; }
    while (p < Math.min(now.length, view.length) - tail && now.charAt(p) === view.charAt(p)) p++;
    var ins = now.slice(p, now.length - tail), q = view.length - tail, chipped = hid.reduce(function (list, g) { return list.concat(g.us); }, []);
    chipped = done.filter(function (d) { return chipped.some(function (x) { return x.at === d.at; }); });
    // Letters put straight after a word belong to it, and stand before a chip that follows.
    var to = q === p && p && /\S/.test(view.charAt(p - 1)) && /^\S/.test(ins) ? inFull(p, true) : inFull(q === p ? p : q - 1) + (q === p ? 0 : 1);
    for (var i = q - 1; i >= p; i--) { var c = inFull(i); put(c, c + 1, ""); to--; }
    put(to, to, ins); to += ins.length;
    if (whole) { var list = linksIn().filter(function (x) { return x.at >= to - ins.length && x.at < to; }); if (list.length > 1) block = list[list.length - 1].at; }
    // Words never grow onto the address of a chip.
    chipped.forEach(function (d) {
      var end = d.at + d.u.length, rest = full.slice(end);
      if (d.at < 0 || !rest || /^\s/.test(rest) || /^[.,;:!?)\]>"”'’»]*(?:\s|$)/.test(rest)) return;
      put(end, end, d.at === block ? "\n" : " "); if (to > end) to++;
    });
    arrange(whole);
    if (view !== now) cursor(inView(to));
  };
  var cursor = function (to) { try { words.setSelectionRange(to, to); } catch (_) {} };
  // A chip taken away: its link goes out of the message, everywhere.
  var drop = function (u) {
    var g, x, one = function (h) { return h.us.some(function (y) { return y.u === u; }); };
    while ((g = hid.filter(one)[0])) {
      var i = g.us.findIndex(function (y) { return y.u === u; });
      x = g.us[i];
      if (g.us.length < 2) put(g.from, g.to, ""); else if (i) put(g.us[i - 1].end, x.end, ""); else put(x.at, g.us[1].at, "");
      arrange(false);
    }
  };
  var asText = function (t) { text.value = t; box.classList.add("with-text"); };

  // What the server refused stays said until something is changed.
  words.addEventListener("input", function (e) { if (!early) err.textContent = ""; typed(/paste|drop|replace/i.test(e.inputType || "")); draw(); });
  words.addEventListener("paste", function (e) {
    var d = e.clipboardData, t = d ? d.getData("text/plain") : "";
    if (count(t) <= 120 || text.value.trim()) return;
    e.preventDefault(); asText(t); draw();
  });
  words.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && mouse.matches) { e.preventDefault(); if (box.requestSubmit) box.requestSubmit(); else send.click(); }
    if (e.key === "Backspace" && !e.repeat && links.length && !words.value) { e.preventDefault(); drop(links[links.length - 1]); draw(); }
  });
  text.addEventListener("input", draw);
  pdf.addEventListener("change", function () { setTimeout(function () { used(true); draw(); }, 0); });
  box.addEventListener("submit", function (e) {
    if (going) { e.preventDefault(); return; }
    if (words.value !== view) typed(true); else arrange(true);
    if (!ready()) {
      e.preventDefault(); draw(); early = true; err.textContent = "Add the article first: its link, its text or a PDF.";
      words.focus({ preventScroll: true }); return;
    }
    going = true; box.classList.add("busy");
    words.value = view = full; chips.textContent = "";
  });
  // The box changes its height on a finished click only, or the click would miss what it was meant for.
  words.addEventListener("focus", function () { used(true); });
  D.addEventListener("click", function (e) {
    if (!plus.contains(e.target)) plus.open = false;
    if (!box.contains(e.target) && !ready() && !words.value.trim() && !box.elements.want_score.value) { box.classList.remove("with-text"); used(false); }
  });
  D.addEventListener("keydown", function (e) { if (e.key === "Escape" && plus.open) { plus.open = false; plus.firstElementChild.focus(); } });
  ask.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-do]") : null, what = b && b.dataset.do;
    if (!what) return;
    plus.open = false;
    if (what === "text") { box.classList.add("with-text"); used(true); text.focus(); }
    if (what === "notext") { text.value = ""; box.classList.remove("with-text"); draw(); words.focus({ preventScroll: true }); }
    if (what === "pdf") { used(true); pdf.click(); }
    if (what === "company") { co.open = true; co.scrollIntoView({ block: "center" }); co.querySelector("textarea").focus({ preventScroll: true }); }
    if (what === "noco") { co.open = false; (wide.matches ? co.firstElementChild : words).focus({ preventScroll: true }); }
  });
  wide.addEventListener("change", function () { used(ready() || Boolean(words.value.trim())); });

  // The card of the open message folds its talk up and, pressed again, unfolds it. Nothing is loaded, so what was typed stays.
  var card = D.querySelector(".past .here a"), open = D.querySelector(".talk");
  if (card && open) card.addEventListener("click", function (e) {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    var fold = !open.hidden, to = card.href;
    open.hidden = fold; card.parentNode.classList.toggle("here", !fold); card.setAttribute("aria-expanded", String(!fold));
    if (fold) card.removeAttribute("aria-current"); else card.setAttribute("aria-current", "true");
    card.href = card.dataset.other; card.dataset.other = to;
    window.history.replaceState(window.history.state, "", to);
    card.scrollIntoView({ block: fold || wide.matches ? "nearest" : "start" });
    low = bottom() < 60;
  });

  // The foot of the talk stays where it is while the box grows, for a reader who is there.
  window.addEventListener("scroll", function () { low = bottom() < 60; }, { passive: true });
  var tall = 0; // the box's height, so that its first report, which is no change, moves nothing
  if (window.ResizeObserver) new ResizeObserver(function () { if (box.offsetHeight === tall) return; tall = box.offsetHeight; if (low) down(); }).observe(box);
  var v = window.visualViewport, kb = 0;
  if (v) {
    var stand = function () {
      var k = Math.max(0, Math.round(window.innerHeight - v.height - v.offsetTop)); k = k > 120 && v.scale < 1.05 ? k : 0;
      if (k === kb) return;
      var was = low; kb = k; R.style.setProperty("--kb", k + "px"); if (was) down();
    };
    v.addEventListener("resize", stand); v.addEventListener("scroll", stand);
  }
  // Also when the browser brings the page back with what was typed.
  var begin = function () {
    if (going || words.value !== view) { full = words.value; done = []; hid = []; block = -1; }
    going = false; box.classList.remove("busy");
    if (text.value.trim()) box.classList.add("with-text");
    arrange(true); used(ready() || Boolean(words.value.trim()) || Boolean(err.textContent)); draw();
  };
  begin();
  tall = box.offsetHeight;
  window.addEventListener("pageshow", begin);
  var nav = window.performance && performance.getEntriesByType ? performance.getEntriesByType("navigation")[0] : null;
  if (!nav || nav.type === "navigate") {
    var talk = D.querySelector(".talk"), bad = err.textContent, at = talk && talk.querySelector(".at");
    down();
    if (talk && !bad) {
      var top = (at || (!wide.matches && card ? card : talk)).getBoundingClientRect().top, needs = D.querySelector(".needs"), head = needs ? needs.getBoundingClientRect().bottom : wide.matches ? 68 : 62;
      if (top < head) window.scrollBy(0, top - head);
    }
    low = bottom() < 60;
  }
})();
`;
