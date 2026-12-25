// The newer look's Add news and Phone alerts pages, the More menu and the foot that signs out (switch LOOK). The base style
// is portal-look-base.js; the colours are its variables. The two pages' markup is portal-ask.js and portal-alerts.js.
import { html } from "./portal-html.js";

const ARROW = html`<svg viewBox="0 0 13 10" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M0 5h11M7.5 1 11.5 5l-4 4"/></svg>`;
const DOTS = html`<svg viewBox="0 0 22 22" fill="currentColor" aria-hidden="true"><circle cx="4.5" cy="11" r="1.6"/><circle cx="11" cy="11" r="1.6"/><circle cx="17.5" cy="11" r="1.6"/></svg>`;

// More, twice in the page, one of them shown: on a phone the fourth place of the bar, a sheet that works without script
// (<details>); on a laptop a plain list under the word. links: [[key, label, href]], the shell's three.
export function moreMenu({ links, active }) {
  const here = links.some(([k]) => k === active);
  const cur = (k) => (k === active ? html` aria-current="page"` : "");
  return html`<details class="more"><summary${here ? html` aria-current="page"` : ""}>${DOTS}More</summary><div class="more-bd"><div class="more-in"><h2>More</h2>${
    links.map(([k, label, href]) => html`<a href="${href}"${cur(k)}>${label}${ARROW}</a>`)}<button type="button" class="more-x" hidden>Close</button></div></div></details>
<div class="more-list"><p>${DOTS}More</p>${links.map(([k, label, href]) => html`<a href="${href}"${cur(k)}>${label}</a>`)}</div>`;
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

// On every page.
export const MORE_STYLE = `
.more-bd{position:fixed;inset:0;z-index:-1;display:flex;align-items:flex-end;background:var(--scrim)}
.more-in{width:100%;max-width:640px;margin:0 auto;padding:18px 18px calc(var(--dock) + 14px);border-radius:18px 18px 0 0;background:var(--card);box-shadow:0 0 0 1px var(--line2)}
.more-in h2{margin:0 0 6px;font:680 24px/1.2 var(--f-head);letter-spacing:-.02em}.more-in a{display:flex;align-items:center;justify-content:space-between;min-height:52px;border-top:1px solid var(--line);font-size:16px;font-weight:560;color:var(--text);text-decoration:none}.more-in a:hover svg{color:var(--text)}
.more-in a svg{width:13px;height:10px;color:var(--text2)}.more-in a[aria-current]{color:var(--text2)}.more-x{min-height:44px;margin:4px 0 0 -8px;padding:0 8px;border:0;background:none;font-weight:600;font-size:14.5px;color:var(--text2)}.more-x:hover{color:var(--text)}
.more-list{display:none}
.acct{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin:26px 14px 0;padding:14px 0 6px;border-top:1px solid var(--line);font-size:13.5px;color:var(--text3)}.acct p{width:100%;margin:0}.acct form{margin:0}.acct a{display:inline-flex;align-items:center;min-height:44px;padding:0 4px;font-weight:560;color:var(--text2)}
@media (min-width:1120px){.tabs .more{display:none}.more-list{display:block}.more-list p{display:flex;align-items:center;gap:12px;height:44px;margin:0;font-size:15px;font-weight:560;color:var(--text2)}.more-list a{position:relative;display:flex;align-items:center;height:34px;padding-left:31px;font-size:14px;font-weight:500;color:var(--text2);text-decoration:none}
.more-list a:hover,.more-list a[aria-current]{color:var(--text)}.more-list a[aria-current]::after{content:"";position:absolute;left:-26px;top:8px;width:3px;height:18px;background:linear-gradient(var(--red),var(--ember))}.tabs>a:nth-child(3){margin-top:20px}.acct{margin-left:22px;margin-right:22px}}
@media (min-width:1600px){.more-list a[aria-current]::after{left:-40px}}
`;

// On /p/ask and /p/alerts only.
export const ADD_STYLE = `
.ask{max-width:700px}.ask form:not(.gp){display:grid;gap:14px;margin:0 0 18px}.ask label{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}.ask label small{font-size:13px;font-weight:400;color:var(--text3)}
.ask>.meta,.ask>.hint,.ask>p,.ask>details,.ask>form>.hint{margin-left:14px;margin-right:14px}.ask input[type=text],.ask textarea,.ask select,.ask form:not(.gp) input[type=number]{display:block;width:100%}.ask textarea{resize:vertical}.ask form:not(.gp) .go{justify-self:start}
.ask label.num{max-width:220px}.ask .gl{display:block;margin:0 0 6px;font-size:13.5px;font-weight:600;color:var(--text2)}.ask .none .ro .v{font-size:20px;color:var(--text2)}.ask .grade .zn{overflow:visible}.ask .hint{font-size:13.5px;color:var(--text3);overflow-wrap:anywhere}
.ask .msg{position:relative;border-radius:12px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}.ask .msg:focus-within{box-shadow:inset 0 0 0 1.5px var(--text2)}.ask .msg>label{padding:12px 16px 0;gap:2px}.ask .msg>label textarea{min-height:130px;padding:6px 0 8px;border-radius:0;background:none;box-shadow:none}
.ask .plus>summary{gap:10px;margin:0 16px;font-size:14px;font-weight:600}.ask .plus .pl{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:50%;box-shadow:inset 0 0 0 1px var(--line2);font-size:20px;line-height:1;color:var(--text)}.ask .plus[open] .pl{transform:rotate(45deg)}.ask .more-in{width:auto;max-width:none;margin:0;display:grid;gap:14px;padding:8px 16px 14px;border-radius:0;background:none;box-shadow:none}
.ask .msg .grade{margin-top:8px;padding:14px 16px;border-top:1px solid var(--line)}.ask .msg .gpi{padding:0;background:none;box-shadow:none}.ask .say{position:absolute;bottom:0;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}
.ask input[type=file]{width:100%;min-height:44px;font-size:13.5px;color:var(--text3)}.ask input[type=file]::file-selector-button{min-height:44px;margin:0 12px 0 0;padding:0 16px;border:1px solid var(--line2);border-radius:10px;background:none;color:var(--text);font:inherit;font-weight:600}.ask .file-bad{color:var(--red-text)}
.ask label.keep{grid-template-columns:22px minmax(0,1fr);gap:2px 12px;align-items:center;padding:12px 14px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);color:var(--text);font-size:14.5px}.keep input{width:20px;height:20px;margin:0}.keep small{grid-column:2}
.ask .ans{margin:0 0 14px;padding:14px 16px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}.ask .ans b{display:block;margin:0 0 3px;font-size:16px;font-weight:640;overflow-wrap:anywhere}.ask .ans p{margin:0;color:var(--body);overflow-wrap:anywhere}.ask .ans.me{box-shadow:inset 0 0 0 1px var(--text2)}.ask .ans form{margin:14px 0 0}
.ask .sent{width:fit-content;max-width:min(88%,600px);margin:0 0 14px auto;padding:11px 16px;border-radius:14px 14px 5px 14px;background:var(--raised);overflow-wrap:anywhere}.ask .sent p{margin:0;white-space:pre-wrap}.ask .sent small{display:block;margin-top:4px;font-size:13px;color:var(--text3)}
.ask .btns{margin:10px 0 0}.ask>.btns{margin:0 0 22px}.ask .btns form{margin:0}.ask .btns details[open]{flex:1 0 100%;min-width:0}.ask .btns details[open]>form{margin:12px 0 6px}.ask .btns .step button{min-height:44px;padding:0;background:none;box-shadow:none;font-weight:400}
.ask .btns .go{background:var(--red);color:var(--on-red);box-shadow:none}.ask .btns .go:hover{background:var(--red-hi);box-shadow:none}.ask .btns .lnk{background:none;box-shadow:none;padding:0 6px}.ask .small>summary{flex-wrap:wrap}.ask summary u{text-decoration-color:var(--under);text-underline-offset:3px}
.ask .panel{padding:2px 16px}.ask .lines{list-style:none;margin:0;padding:0}.ask .lines>li{display:grid;grid-template-columns:76px minmax(0,1fr);gap:4px 14px;align-items:baseline;margin:0;padding:13px 0;border-top:1px solid var(--line)}.ask .lines>li:first-child{border-top:0}
.ask .k{font-size:13.5px;font-weight:560;color:var(--text3)}.ask .w{min-width:0;color:var(--body);overflow-wrap:anywhere}.ask .w b{color:var(--text);font-weight:600}.ask .w .z{color:var(--c-digest)}.ask .w .y{color:var(--c-lead)}
.ask .reqs{list-style:none;margin:0 0 22px;padding:0;display:grid;gap:9px}.ask .reqs li{margin:0}.ask .reqs a{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 12px;align-items:baseline;padding:12px 14px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);text-decoration:none}.ask .reqs a:hover{box-shadow:inset 0 0 0 1px var(--line2)}
.ask .no{font-size:13px;font-weight:600;color:var(--text3)}.ask .t{overflow-wrap:anywhere}.ask .s{font-size:13px;font-weight:640;color:var(--text2);white-space:nowrap}.ask .s.me{color:var(--text)}.ask .d{grid-column:2/-1;font-size:13.5px;color:var(--text3);overflow-wrap:anywhere}
.alerts .btns{margin:12px 14px 4px}.alerts>p,.alerts>.meta{margin-left:14px;margin-right:14px}.col .alerts .al-list{margin:0}.al-list{list-style:none;padding:0;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}.al-list>li{margin:0}.al-list>li+li{border-top:1px solid var(--line)}
.al-row{display:flex;gap:14px;align-items:flex-start;min-height:44px;padding:13px 14px;cursor:pointer}.al-row input{flex:none;width:22px;height:22px;margin:1px 0 0}.al-row input:disabled+.al-txt{opacity:.75}.al-txt{display:grid;gap:2px}.al-txt b{font-size:15px;font-weight:600;color:var(--text)}.al-txt .meta{margin:0;font-weight:400}.al-est,.al-warn{color:var(--text2)}.al-note{margin-top:18px}
@media (max-width:1119px){.ask form:not(.gp) .go{width:100%}.ask .lines>li{grid-template-columns:minmax(0,1fr)}.ask .reqs a{grid-template-columns:auto minmax(0,1fr)}.ask .s{grid-column:2}}
@media (min-width:1120px){.ask>.meta,.ask>.hint,.ask>p,.ask>details,.ask>form>.hint,.alerts .btns,.alerts>p,.alerts>.meta{margin-left:22px;margin-right:22px}}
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
// On /p/ask and /p/alerts only, after portal-shell.js ASK_SCRIPT and ALERTS_SCRIPT.
export const ADD_JS = "";
