// The newer look of the earnings cards and pages (switch LOOK): the card, the line over a row of cards, figures in bold, and
// their style. portal-earnings.js reads and decides everything a card says (its bullets, marks and links) and hands it over
// while the look is on; nothing here reads a row. portal-look-top.js draws Next up with the same row line.
import { html } from "./portal-html.js";

// Figures: money, percentages, multiples and plain numbers, with their sign and their unit, stand out and are never parted.
// Left alone: a plain number of one or two digits, a year, and digits inside a word ("Q3", "8-K").
const UNIT = "(?:\\s?(?:thousand|million|billion|trillion|percent|bps|pts|points?)\\b|(?:bn|[MBKTx])\\b|%)";
const FIGURE = new RegExp(`(?<![\\w.,]|(?<!\\d)[A-Za-z]-(?=\\d))[+\\u2212-]?(?:(?:US|C|A|HK)?\\$|[€£¥])?\\d(?:[\\d.,]*\\d)?${UNIT}?(?!\\w)`, "g");
export function figures(text) {
  const s = String(text ?? "");
  const out = [];
  let at = 0;
  for (const m of s.matchAll(FIGURE)) {
    const f = m[0];
    if (/^\d{1,2}$|^(?:19|20)\d\d$/.test(f)) continue;
    // A hyphen before a figure is a minus sign.
    out.push(s.slice(at, m.index), html`<b class="fig">${f.replace(/^-/, "−")}</b>`);
    at = m.index + f.length;
  }
  return [...out, s.slice(at)];
}

const CHEVRON = (d) => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const IC_RIGHT = CHEVRON("m9 5 7 7-7 7");
const IC_LEFT = CHEVRON("m15 5-7 7 7 7");
const IC_UP = CHEVRON("m5 15 7-7 7 7");
const IC_DOWN = CHEVRON("m5 9 7 7 7-7");

// The line over a row of cards: rowHead("Earnings · 36 h", 3, see) -> the name, its window, the count, one button, and the
// arrows that move the row (script only, from a tablet's width; hidden while the whole row is in view).
export function rowHead(heading, n, see = "") {
  const [name, note] = String(heading).split(" · ");
  return html`<div class="nus-hd"><h3>${name}${note ? html` <span>${note}</span>` : ""}</h3><span class="nu-ct">${n}</span>${see}<span class="ar" hidden><button type="button" data-side="-1" aria-label="${
    name}: back">${IC_LEFT}</button><button type="button" data-side="1" aria-label="${name}: more">${IC_RIGHT}</button></span></div>`;
}

// One bullet. b: { n, title, text, pending, withheld, lines }.
const bullet = (b) => html`<li><span class="earn-n">${b.n ?? ""}</span><b>${b.title}</b>${b.pending ? html` <span class="earn-pend">${b.text}</span>` : b.text ? html` ${figures(b.text)}` : ""}${
  b.withheld ? html` <em class="earn-wh">${b.withheld}</em>` : ""}${b.lines.length ? html`<ul class="earn-l">${b.lines.map((l) => html`<li>${figures(l)}</li>`)}</ul>` : ""}</li>`;
// One link of the last line, or its words where there is none. l: { word, note, href, title, out }.
const link = (l) => {
  const words = html`<span class="w">${l.word}</span>${l.note ? html`<small>${l.note}</small>` : ""}`;
  return !l.href ? html`<span>${words}</span>`
    : l.out ? html`<a href="${l.href}" target="_blank" rel="noopener noreferrer"${l.title ? html` title="${l.title}"` : ""}>${words}</a>` : html`<a href="${l.href}">${words}</a>`;
};

// lookEarningsCard(c) -> one <article class="card earn-card">. c: { id, href, title, name, avatar, tick, posted, full, flag, alert,
// bullets, links, compact, listitem }. compact: the first bullet, the rest in a closed <details> of this one card.
export function lookEarningsCard(c) {
  const [first, ...rest] = c.bullets;
  const folds = c.compact && rest.length > 0;
  const all = `All ${c.bullets.length} bullets`;
  return html`<article class="card earn-card${folds ? " folds" : ""}${c.flag ? " earn-flag" : ""}" id="earn-${c.id}"${c.listitem ? html` role="listitem"` : ""}>
<div class="earn-hd"><span class="earn-av">${c.avatar}</span><div class="earn-who"><div class="earn-name"><b>${c.name}</b>${c.tick}</div><div class="earn-at">${
  c.posted ? html`<span>Posted ${c.posted}</span>` : ""}<span class="ev2${c.full ? "" : " dash"}">${c.full ? "Full" : "First take"}</span>${c.flag ? html`<span class="ev2 earn-bad">Marked wrong</span>` : ""}</div></div>${
  folds ? html`<button type="button" class="earn-up" aria-label="Show fewer">${IC_UP}</button>` : ""}</div>
<h3 class="earn-t">${c.href ? html`<a href="${c.href}">${c.title}</a>` : c.title}</h3>
${c.alert ? html`<p class="earn-alert">${c.alert}</p>
` : ""}${folds ? html`<ol class="earn-b">${bullet(first)}</ol>
<details class="earn-more"><summary><span class="shut">${all}</span><span class="wide">Show fewer</span>${IC_DOWN}</summary><ol class="earn-b">${rest.map(bullet)}</ol></details>`
    : html`<ol class="earn-b">${c.bullets.map(bullet)}</ol>`}
<p class="earn-links">${c.links.map(link)}</p></article>`;
}

// On a page only while EARNINGS is not off. The last line holds the button that opens the card (it stands there from the
// <details> above it) and the links, so both share one line, closed and open.
export const EARN_LOOK_STYLE = `
.earn-band{margin:3px 0 0}.earn-row{display:flex;gap:9px;margin:0 calc(var(--gut)*-1) 4px;padding:0 var(--gut);overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding-left:var(--gut);scrollbar-width:none;overscroll-behavior-x:contain}.earn-row::-webkit-scrollbar{display:none}
.earn-row:has(.earn-more[open]){align-items:flex-start}.earn-row>.earn-card{flex:none;width:calc(100vw - var(--gut)*2 - 28px);scroll-snap-align:start;margin:0}.earn-row>.earn-card:only-child{width:100%}
.earn-card{display:flex;flex-direction:column;padding:12px 14px 3px}
.earn-hd{position:relative;display:grid;grid-template-columns:40px minmax(0,1fr);gap:0 11px;align-items:center;min-height:44px}.earn-av{position:relative;width:40px;height:40px}.earn-av .pic{position:absolute;inset:0}
.earn-name{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 6px}.earn-name b{font-weight:600;font-size:16px;line-height:20px;overflow-wrap:anywhere}.earn-name a.tk::after{content:"";position:absolute;inset:-6px 0 0}
.earn-at{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;margin-top:1px;font-size:13px;line-height:21px;color:var(--text2)}
.earn-card .ev2,.earn-list .ev2{padding:0 6px;background:none;box-shadow:inset 0 0 0 1px var(--line2);font-size:12px;line-height:18px;color:var(--text2)}.earn-card .ev2.dash,.earn-list .ev2.t-blue{box-shadow:none;border:1px dashed var(--line2);padding:0 5px;line-height:16px}
.earn-card .ev2.earn-bad,.earn-list .ev2.earn-bad{color:var(--c-data)}
.earn-up{display:none;position:absolute;z-index:1;right:-14px;top:-11px;width:46px;height:46px;padding:0;border:0;background:none;place-items:center;color:var(--text)}.earn-up svg{width:18px;height:18px}.js .earn-card:has(.earn-more[open]) .earn-up{display:grid}.js .earn-card:has(.earn-more[open]) .earn-name{padding-right:28px}
.card .earn-t,.earn-t{position:relative;margin:7px 0 0;font:660 18.5px/23px var(--f-head);letter-spacing:-.012em}.card .earn-t a{padding:0;margin:0}.earn-t a::before{content:"";position:absolute;inset:-6px 0}.earn-alert{margin:7px 0 0;font-size:14px;font-weight:560;color:var(--c-data)}
.earn-b{list-style:none;margin:0;padding:0}.earn-b>li{position:relative;margin:0;padding:6px 0 6px 29px;color:var(--body);line-height:21px;text-wrap:pretty}.earn-b b{color:var(--text);font-weight:640}.earn-b b.fig,.earn-list b.fig{font-weight:560;color:var(--text);white-space:nowrap}
.earn-b>li+li,.earn-more .earn-b>li{border-top:1px solid var(--line);padding-top:8px;padding-bottom:8px}.earn-more .earn-b>li>.earn-n,.earn-b>li+li>.earn-n{top:9px}
.earn-n{position:absolute;left:0;top:7px;width:20px;height:20px;border-radius:50%;background:var(--raised);text-align:center;font-size:12px;line-height:20px;font-weight:600;color:var(--body);font-variant-numeric:tabular-nums}.earn-wh{font-size:13px;color:var(--c-data)}.earn-pend{color:var(--text3);font-style:italic}
.earn-l{list-style:none;margin:2px 0 0;padding:0}.earn-l li{position:relative;margin:0;padding:3px 0 3px 14px}.earn-l li::before{content:"";position:absolute;left:0;top:13px;width:7px;height:1.5px;background:var(--text3)}
.earn-more>summary{position:absolute;left:14px;bottom:3px;z-index:1;height:44px;gap:7px;padding-right:8px;font-size:14px;font-weight:600;color:var(--text);white-space:nowrap}.earn-more>summary svg{width:15px;height:15px;transition:transform .3s}.earn-more[open]>summary svg{transform:rotate(180deg)}
.earn-more>summary .wide,.earn-more[open]>summary .shut{display:none}.earn-more[open]>summary .wide{display:inline}
.earn-links{display:flex;flex-wrap:wrap;align-items:stretch;gap:0 16px;min-height:45px;margin:auto 0 0;border-top:1px solid var(--line);font-size:14px;line-height:15px;color:var(--text3)}.earn-links:has(small){column-gap:12px}.folds .earn-links{justify-content:flex-end;padding-left:104px}
.earn-links>*{display:flex;flex-direction:column;justify-content:center;min-height:44px}.earn-links a{font-weight:600;color:var(--text);text-decoration:none;white-space:nowrap}.earn-links a .w{text-decoration:underline;text-decoration-thickness:1px;text-decoration-color:var(--under);text-underline-offset:4px}.earn-links a:hover .w{text-decoration-color:var(--text)}.earn-links small{font-size:12px;font-weight:400;color:var(--text3)}
.earn-list{--rp:var(--pad);padding-top:6px}.earn-list .nu-hd{margin:0}.earn-list .nu-row{margin:0 calc(var(--pad)*-1);padding-left:var(--pad);padding-right:var(--pad)}
.earn-src li,.earn-past li{margin:7px 0}.earn-ok{color:var(--good);font-weight:640}.earn-tw{overflow-x:auto;margin:0 14px}.earn-tw th,.earn-tw td{white-space:nowrap;font-size:13.5px}
.earn-jump{display:flex;gap:18px;flex-wrap:wrap}.earn-jump a{min-height:44px;display:inline-flex;align-items:center;font-weight:560}.earn-sec{margin:0 14px}.earn-sec>summary h2{margin:0}.col>.kpis{margin:0 14px}.col>.meta+.earn-card{margin-top:9px}.earn-band+.meta{margin-top:11px}
.earn-f{display:grid;gap:12px;max-width:560px;margin:0 14px 18px}.earn-f label{display:grid;gap:6px}.earn-f input,.earn-f select,.earn-f textarea{width:100%}.earn-f input[type=datetime-local]{-webkit-appearance:none;appearance:none}.earn-f .go{justify-self:start}.earn-f .meta{margin:0}
@media (min-width:600px) and (max-width:1119px){.earn-row>.earn-card:not(:only-child){width:600px}}
@media (min-width:1120px){
.earn-band{margin:0}.earn-row{gap:12px;margin:0 0 4px;padding:0;scroll-padding:0}.earn-card{padding:15px 20px 4px}.earn-t,.card .earn-t{font-size:19.5px}.earn-links:not(:has(small)){column-gap:20px}.earn-more>summary{left:20px;bottom:4px}
.earn-row>.earn-card:not(:only-child){width:calc(100% - 64px)}.earn-more .earn-b{columns:2;column-gap:34px}.earn-more .earn-b>li{break-inside:avoid}
.earn-tw,.earn-sec,.earn-f,.col>.kpis{margin-left:22px;margin-right:22px}
}
@media (min-width:1340px){.earn-row>.earn-card:not(:only-child){width:calc((100% - 12px)/2)}.earn-row:has(>.earn-card:nth-child(3))>.earn-card{width:calc((100% - 58px)/2)}}
@media (min-width:1120px){.earn-row>.earn-card:has(.earn-more[open]){width:100%}}
`;
