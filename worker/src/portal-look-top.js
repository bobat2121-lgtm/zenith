// The newer look above and beside the list of Coverage and Auxiliary (switch LOOK): Next up, Earnings, the lines that open a
// group ("Leads", "Newest first", a day) and the laptop's right rail; and the style of the Earnings pages. The base style is
// portal-look-base.js; the colours are its variables. portal-feed.js calls the three functions below while the look is on:
//   topBlock({ kind, nu, now, strip, band }) -> what stands under the switch, before the list. nu is portal-nextup.js
//     loadNextUp's answer or null, strip its phone strip and sheet or null, band portal-earnings.js earningsBand's markup.
//   groupHead(key) -> the line over a group. key: lead | rest (For You), today | yesterday | earlier (Latest).
//   railBlock({ kind, items, nu, now }) -> the right rail. items: the For You cards, or null (Latest, or a failed read).
import { html } from "./portal-html.js";
import { nextUpRail } from "./portal-nextup.js";

export function topBlock({ strip, band }) {
  return html`${strip ? strip.strip : ""}${band}`;
}

const HEADS = { lead: ["Leads", "pinned first"], rest: ["Newest first", ""], today: ["Today", ""], yesterday: ["Yesterday", ""], earlier: ["Earlier", ""] };
export function groupHead(key) {
  const [name, note] = HEADS[key];
  return html`<div class="group${key === "lead" ? " z-lead" : ""}">${key === "lead" ? html`<span class="sw"></span>` : ""}<b>${name}</b>${note ? html` <span>${note}</span>` : ""}</div>`;
}

// The For You cards by band: one quiet line at the top of the rail.
export function railBlock({ items, nu, now }) {
  const n = (b) => items.filter((it) => it?.band === b).length;
  const sum = items ? html`<div class="panel sum"><div class="kpis">${[["lead", "Lead"], ["digest", "Digest"], ["borderline", "Borderline"]].map(([b, w]) =>
    html`<span class="z-${b}"><b>${n(b)}</b> ${w}</span>`)}</div></div>` : "";
  return html`${sum}${nu ? nextUpRail(nu, { now }) : ""}`;
}

export const TOP_STYLE = `
.group{display:flex;align-items:center;gap:7px;min-height:22px;margin:12px 6px 8px 14px;font-size:14px;color:var(--text2);white-space:nowrap}
.group b{font:660 16px/1 var(--f-head);letter-spacing:-.008em;color:var(--text)}.group::after{content:"";flex:1;height:1px;margin-left:8px;background:var(--line)}
.group .sw{width:8px;height:8px;border-radius:50%;background:var(--c-lead)}.group.z-lead::after{background:linear-gradient(90deg,var(--ember),var(--line) 34%);opacity:.8}
.line-note{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;font-size:13.5px;color:var(--text3)}
.nus-hd,.nu-hd{display:flex;align-items:center;gap:9px;min-height:44px;margin:0 0 0 14px;white-space:nowrap}.nus-hd h3,.nu-hd h3,.panel .nu-hd h3{margin:0;font:660 17px/1 var(--f-head);letter-spacing:-.01em}
.panel .nu-hd{margin-left:0}
.nu-ct{min-width:22px;padding:0 6px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line2);background:var(--card);text-align:center;font-size:13px;line-height:21px;font-weight:600;color:var(--text)}
.see{position:relative;z-index:0;margin-left:auto;padding:0 12px;font-size:14px;background:none;box-shadow:none}.see::before{content:"";position:absolute;z-index:-1;inset:6px 0;border-radius:9px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}.see:hover{box-shadow:none}.see:hover::before{box-shadow:inset 0 0 0 1px var(--text2)}.see svg,.nu-more svg{width:12px;height:12px}
.nus>.strip{display:flex;gap:9px;margin:0 calc(var(--gut)*-1) 9px;padding:0 var(--gut);overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding-left:var(--gut);scrollbar-width:none;overscroll-behavior-x:contain}.strip::-webkit-scrollbar{display:none}
.ec{flex:none;width:288px;scroll-snap-align:start;display:flex;gap:12px;padding:10px 13px 10px 10px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);text-decoration:none}.ec:hover{box-shadow:inset 0 0 0 1px var(--line2)}
.db{flex:none;width:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;border-radius:7px;background:var(--raised);font-size:12.5px;font-weight:500;line-height:1.2;color:var(--text2)}.db .d{font:700 25px/27px var(--f-head);letter-spacing:-.03em;color:var(--text);font-variant-numeric:tabular-nums}.db .d.sm{font-size:15px}.db .d.xs{font-size:12.5px}.db .w.now{color:var(--ember)}
.ec.hot .db{background:var(--sel);color:var(--on-sel)}.ec.hot .db .d{color:var(--on-sel)}.ec.hot .db .w.now{color:var(--on-sel);font-weight:700}
.ec-b{flex:1;min-width:0;display:flex;flex-direction:column}.ec-who,.nu-who{display:flex;align-items:center;gap:7px;min-width:0}.ec-who b,.nu-who b{font-weight:600;font-size:15px;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nu-av{position:relative;flex:none;width:24px;height:24px}.nu-av .pic{position:absolute;inset:0}.nu-av .pic.mono{font-size:8.5px}.nu-av .pic.mono.long{font-size:7.5px}
.ec-t{margin:3px 0 7px;font-size:15px;line-height:20px;color:var(--body);text-wrap:pretty}.ec-m{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto}.nu-in{font-size:13.5px;font-weight:600;white-space:nowrap}
.ec.more{width:112px;flex-direction:column;align-items:center;justify-content:center;font-weight:600}.ec.more svg{width:18px;height:18px}
.ev2{display:inline-block;padding:0 7px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line2);font-size:12.5px;line-height:21px;font-weight:600;color:var(--text);white-space:nowrap}.ev2.t-gold{background:var(--sel);color:var(--on-sel);box-shadow:none}.ev2.t-grey,.ev2.t-quiet{color:var(--text2)}
.nu-note{display:flex;gap:9px;align-items:flex-start;padding:4px 14px 6px;font-size:13.5px;line-height:1.42;color:var(--text2)}.nu-note svg{flex:none;width:15px;height:15px;margin-top:2px}.nu-empty{padding:2px 14px 8px;color:var(--text2)}.nus-empty{color:var(--text2)}
.nu-day{padding:12px 0 4px;font:640 15px/20px var(--f-head)}.nu-day em{margin-left:6px;font:400 13.5px/1 var(--f-ui);font-style:normal;color:var(--text2)}
.nu-row{position:relative;display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:2px 12px;padding:9px 0 11px;color:var(--text2);text-decoration:none}.nu-row+.nu-row{box-shadow:0 -1px 0 var(--line)}.nu-row .nu-av{width:36px;height:36px;grid-row:1/span 3}.nu-row .nu-av .pic.mono{font-size:12px}.nu-row .nu-av .pic.mono.long{font-size:10.5px}
a.nu-row:hover .nu-t{color:var(--text)}.nu-t{grid-column:2/-1;font-size:15px;line-height:21px;color:var(--body);text-wrap:pretty}.nu-row .nu-in{color:var(--text)}.nu-m{grid-column:2/-1;display:flex;align-items:center;gap:9px;margin-top:4px;font-size:13.5px}
.sheet-bd{position:fixed;inset:0;z-index:10;background:var(--scrim);opacity:0;visibility:hidden;transition:.22s}.sheet-bd.on{opacity:1;visibility:visible}
.sheet{position:fixed;z-index:11;left:0;right:0;bottom:0;height:calc(100% - var(--safe) - 28px);max-width:640px;margin:0 auto;display:flex;flex-direction:column;background:var(--card);border-radius:18px 18px 0 0;box-shadow:0 0 0 1px var(--line2);transform:translateY(40px);opacity:0;visibility:hidden;transition:.26s var(--ease)}.sheet.on,.sheet:target{transform:none;opacity:1;visibility:visible}
.sheet:focus{outline:none}.grab{position:absolute;left:50%;top:8px;width:40px;height:4px;margin-left:-20px;border-radius:2px;background:var(--line2)}
.sheet-hd{position:relative;padding:21px 70px 11px 20px;border-bottom:1px solid var(--line)}.sheet-hd h2{margin:0;font:700 24px/28px var(--f-head);letter-spacing:-.02em}.sheet-hd .sub{display:block;margin:1px 0 0;font:400 13.5px/1.45 var(--f-ui);color:var(--text2)}
.sheet-hd .x{position:absolute;right:13px;top:19px;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;box-shadow:inset 0 0 0 1px var(--line2)}.sheet-hd .x svg{width:16px;height:16px}
.sheet .nu-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 20px calc(24px + env(safe-area-inset-bottom,0px))}.sheet .nu-day{position:sticky;top:0;z-index:1;background:var(--card)}.sheet .nu-note{padding:14px 0 0}
.kpis{display:flex;gap:8px 18px;flex-wrap:wrap}.kpi b{display:block;font:680 22px/1.1 var(--f-head);color:var(--zc,var(--text));font-variant-numeric:tabular-nums}.kpi span{font-size:13px;color:var(--text2)}
@media (min-width:1120px){
.nus{display:none}.nus-hd{margin-left:22px}.nus-hd h3{font-size:18px}.group{height:22px;margin:12px 0 8px 22px}.group b{font-size:17px}
.sum.panel{margin:0;padding:0;background:none;box-shadow:none}.sum .kpis{justify-content:center;gap:16px;height:14px;font-size:13.5px;line-height:14px;color:var(--text2);white-space:nowrap}.sum b{margin-right:2px;font:680 16px/1 var(--f-head);color:var(--zc);font-variant-numeric:tabular-nums}
.rail .nu{margin:0;padding:0;background:none;box-shadow:none}.rail .nu-hd{margin:0 0 0 2px;height:42px;min-height:0}.rail .nu-day{padding:10px 2px 6px;font-size:14px}.rail .nu-row{margin:0 0 8px;padding:11px 13px 11px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}a.nu-row:hover{box-shadow:inset 0 0 0 1px var(--line2)}
.js .nu .x{display:none}.js .nu.all .nu-day.x{display:block}.js .nu.all .nu-row.x{display:grid}.nu-more{width:100%;min-height:40px}.nu.all .nu-more svg{transform:rotate(180deg)}.rail .nu-note{padding:6px 2px}
}
`;

// Earnings: on a page only while EARNINGS is not off.
export const EARN_LOOK_STYLE = `
.earn-row{display:flex;gap:9px;margin:0 calc(var(--gut)*-1) 9px;padding:0 var(--gut);overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding-left:var(--gut);scrollbar-width:none;overscroll-behavior-x:contain}.earn-row::-webkit-scrollbar{display:none}
.earn-band{margin:0 0 4px}.earn-row{align-items:flex-start}.earn-row>.earn-card{flex:none;width:calc(100vw - 44px);max-width:600px;scroll-snap-align:start;margin:0}.earn-row>.earn-card:only-child{width:100%;max-width:none}
.earn-card{padding:12px 14px 4px}.earn-hd{display:grid;grid-template-columns:40px minmax(0,1fr) auto;gap:0 11px;align-items:center}.earn-av{position:relative;width:40px;height:40px}.earn-av .pic{position:absolute;inset:0}.earn-chips{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.earn-chips .ev2,.earn-card .ev2{font-size:12px;line-height:18px;padding:0 6px;background:none;color:var(--text2);box-shadow:inset 0 0 0 1px var(--line2)}.ev2.earn-bad,.earn-card .ev2.earn-bad{color:var(--c-data)}
.card .earn-t,.earn-t{margin:7px 0 0;font:660 18.5px/23px var(--f-head);letter-spacing:-.012em}.earn-alert{margin:7px 0 0;font-size:14px;font-weight:560;color:var(--c-data)}
.earn-b{list-style:none;margin:0;padding:0}.earn-b>li{position:relative;margin:0;padding:6px 0 6px 29px;color:var(--body);line-height:21px;text-wrap:pretty}.earn-b b{color:var(--text);font-weight:640}.earn-b>li+li,.earn-more .earn-b>li{border-top:1px solid var(--line)}
.earn-n{position:absolute;left:0;top:7px;width:20px;height:20px;border-radius:50%;background:var(--raised);text-align:center;font-size:12px;line-height:20px;font-weight:600;font-variant-numeric:tabular-nums}.earn-wh{font-size:13px;color:var(--c-data)}.earn-pend{color:var(--text3)}.earn-l{margin:2px 0;padding-left:16px}.earn-l li{margin:3px 0}
.earn-more>summary{font-size:14px;font-weight:600;color:var(--text)}.earn-more>summary::after{content:"";width:7px;height:7px;margin:-4px 0 0 3px;border:solid currentColor;border-width:0 1.6px 1.6px 0;transform:rotate(45deg)}.earn-more[open]>summary::after{transform:rotate(225deg);margin-top:4px}
.earn-links{display:flex;align-items:center;gap:0 10px;flex-wrap:wrap;min-height:44px;margin:4px 0 0;border-top:1px solid var(--line);font-size:14px;color:var(--text3)}.earn-links a{display:inline-flex;align-items:center;min-height:44px;font-weight:600;color:var(--text)}
.earn-src li,.earn-past li{margin:7px 0}.earn-ok{color:var(--good);font-weight:640}.earn-tw{overflow-x:auto;margin:0 14px}.earn-tw th,.earn-tw td{white-space:nowrap;font-size:13.5px}
.earn-jump{display:flex;gap:18px;flex-wrap:wrap}.earn-jump a{min-height:44px;display:inline-flex;align-items:center;font-weight:560}.earn-sec{margin:0 14px}.earn-sec>summary h2{margin:0}
.earn-f{display:grid;gap:12px;max-width:560px;margin:0 14px 18px}.earn-f label{display:grid;gap:6px}.earn-f input,.earn-f select,.earn-f textarea{width:100%}.earn-f .go{justify-self:start}.earn-f .meta{margin:0}
@media (min-width:600px) and (max-width:1119px){.earn-row>.earn-card{width:600px}}
@media (min-width:1120px){
.earn-row{gap:12px;margin:0 0 12px;padding:0;scroll-padding:0}.earn-row>.earn-card{width:calc((100% - 12px)/2)}.earn-card{padding:15px 20px 4px}.earn-tw,.earn-sec,.earn-f{margin-left:22px;margin-right:22px}.earn-links{gap:0 14px}
}
`;

// Browser source text for this part, inside the page's one function (see portal-look-cards.js CARDS_JS).
export const TOP_JS = "";
