// The newer look's story cards (switch LOOK): the cards of Coverage and Auxiliary and of every other page that lists items,
// the opened story and its grade scale. The base style is portal-look-base.js; the colours are its variables.
// cardFor(look) is how a view gets its card: const card = cardFor(vctx.look). Off, that is portal-html.js itemCard, so the
// page is as before. The options are itemCard's; on Coverage and Auxiliary they also carry copies, the markup of the
// copies folded under the story (portal-feed.js dupsBlock) or "".
// The headline is the only link to the article on a card.
import { html, itemCard } from "./portal-html.js";

export function lookCard(row, { copies = "", ...options } = {}) {
  return html`${itemCard(row, options)}${copies}`;
}
export const cardFor = (look) => (look === true ? lookCard : itemCard);

export const CARDS_STYLE = `
.ic{display:grid;grid-template-columns:36px minmax(0,1fr) auto;column-gap:10px}
.av{position:relative;width:36px;height:36px}.av .dial{display:none}.av>.pic{position:absolute;inset:0}
.av .co{position:absolute;right:-4px;bottom:-4px;width:18px;height:18px;border-radius:50%;box-shadow:0 0 0 2px var(--card)}.av .co .pic{position:absolute;inset:0}
.who{min-width:0}.name{display:flex;align-items:baseline;gap:6px;min-width:0}.name b{font-weight:600;font-size:15px;line-height:1.36;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tick,.tk{color:var(--text2);font-size:13px;font-weight:500;white-space:nowrap;text-decoration:none}a.tk:hover,a.tick:hover{color:var(--text);text-decoration:underline}
.src{font-size:13px;line-height:1.36;color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ic .score{color:var(--zc);text-align:right;margin-top:-1px}.ic .score .n{display:block;font:600 34px/.86 var(--f-head);letter-spacing:-.04em;padding-top:2px;font-variant-numeric:tabular-nums lining-nums}
.ic .score .b,.ic .score .you{display:block;margin-top:5px;font-size:12.5px;line-height:1.25;font-weight:600;white-space:nowrap}.ic .score .you:empty{display:none}.ic .score .you{color:var(--text)}.ic.graded .score .b{display:none}
.card .ic .hl{grid-column:1/-1;margin:8px 0 0}.ic>.why,.ic>.foot,.ic>.gp,.ic>.status,.ic>.rm{grid-column:1/-1}
.foot{display:flex;flex-wrap:wrap;align-items:center;gap:2px 12px;margin-top:4px;min-height:44px}.tag.when{color:var(--text)}
.gbtn{margin-left:auto;display:inline-flex;align-items:center;gap:7px;min-height:44px;padding:0 2px 0 10px;border:0;background:none;font-size:13.5px;font-weight:600;color:var(--text2)}.gbtn:hover{color:var(--text)}.gbtn svg{width:15px;height:15px}
.dups{margin:-4px 14px 9px;font-size:13.5px;color:var(--text2)}.dups ul{margin:0 0 6px}.dups li{padding:5px 0;margin:0;color:var(--text3)}.dups li a{color:var(--body)}
.js .gp{display:grid;grid-template-rows:0fr;transition:grid-template-rows .3s var(--ease)}.js .ic.open .gp{grid-template-rows:1fr}
.js .gp>.gpi{overflow:hidden;min-height:0;visibility:hidden;padding-top:0;padding-bottom:0;transition:visibility .3s}.js .ic.open .gp>.gpi{visibility:visible;padding:14px 12px 12px}
.gpi{padding:14px 12px 12px;border-radius:12px;background:var(--inset);box-shadow:inset 0 0 0 1px var(--line)}
.ro{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-height:44px}.ro .v{min-width:56px;font:700 32px/1 var(--f-head);letter-spacing:-.03em;color:var(--zc,var(--text));font-variant-numeric:tabular-nums lining-nums}
.zone{display:inline-flex;align-items:center;min-height:26px;padding:0 11px;border-radius:999px;border:1px solid currentColor;font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--zc,var(--text2))}.zone:empty{display:none}
.delta{padding:4px 10px;border-radius:8px;background:var(--hover);font-size:13px;font-weight:600;color:var(--text2);white-space:nowrap}.delta.up{color:var(--text)}.delta.dn{color:var(--c-data)}
.mean{margin:7px 0 0;min-height:20px;font-size:13.5px;color:var(--text2)}.gdir{margin:2px 0 0;font-size:12.5px;color:var(--text3)}
.sl{position:relative;margin:12px 4px 2px}.sl.on{height:66px;touch-action:none}.sl input[type=number]{width:6em}
.sl .zn{position:absolute;top:-1px;height:16px;font-size:12px;line-height:16px;letter-spacing:.06em;text-transform:uppercase;font-weight:600;text-align:center;color:var(--text3);white-space:nowrap;overflow:hidden}.sl .zn.lead{color:var(--c-lead);overflow:visible}
.sl .trk{position:absolute;left:0;right:0;top:30px;height:6px;border-radius:6px;overflow:hidden;background:var(--hover)}
.sl .zs{position:absolute;top:0;bottom:0;opacity:.34}.sl .zs.lead{background:var(--c-lead)}.sl .zs.digest{background:var(--c-digest)}.sl .zs.borderline{background:var(--c-border)}.sl .zs.reject{background:var(--c-reject)}.sl .zs.data{background:var(--c-data)}
.sl .dl{position:absolute;top:28px;height:10px;border-radius:6px;background:var(--zc)}
.sl .tk{position:absolute;top:24px;width:1px;height:18px;margin-left:-.5px;background:var(--line2)}.sl .tk.mj{top:19px;height:28px;width:2px;margin-left:-1px;border-radius:2px;background:var(--text3)}
.sl .num,.sl .cl{position:absolute;top:49px;transform:translateX(-50%);font-size:12px;line-height:16px;font-weight:500;color:var(--text3);white-space:nowrap}.sl .cl{font-weight:700;color:var(--text)}
.sl .cm{position:absolute;top:28px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:var(--card);border:2px solid var(--text);pointer-events:none}
.sl .th{position:absolute;top:33px;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:var(--text);box-shadow:0 0 0 3px var(--card);pointer-events:none;transition:transform .14s var(--ease)}.sl.drag .th{transform:scale(1.15)}.sl.on:focus-within .th{box-shadow:0 0 0 3px var(--card),0 0 0 5px var(--focus)}
.sl.on input[type=range]{position:absolute;left:-14px;right:-14px;top:8px;width:calc(100% + 28px);height:52px;margin:0;opacity:0;cursor:pointer;touch-action:none}
.note{margin-top:12px}.note textarea{display:block;width:100%;height:42px;min-height:42px;max-height:180px;line-height:20px;padding:11px 12px;resize:none;overflow-y:hidden}
.act{display:flex;align-items:center;gap:10px;margin-top:10px}.step{display:inline-flex;border-radius:12px;box-shadow:inset 0 0 0 1px var(--line2)}
.step button{width:44px;height:44px;border:0;background:none;font-size:20px;line-height:1;border-radius:12px 0 0 12px}.step button+button{border-left:1px solid var(--line2);border-radius:0 12px 12px 0}.step button:hover{background:var(--hover)}
.act .go{flex:1}
.rm summary{display:inline-flex;font-size:13.5px;font-weight:500;text-decoration:underline;text-decoration-color:var(--under);text-underline-offset:3px}.rmq{margin:0 0 10px;font-size:14px;color:var(--text2)}.rm[open]{margin-bottom:6px}
@media (max-width:1119px){.sl .zn.sm,.sl .num.near{visibility:hidden}.act .lnk.rs{display:none}}
@media (min-width:1120px){.ic{column-gap:12px}.ic .score .n{font-size:48px}.card .ic .hl{margin-top:9px;font-size:27px;line-height:1.16;padding-right:24px}.ic>.why{font-size:15.5px;max-width:46em}.name b{font-size:15.5px}
.js .ic.open .gp>.gpi{padding:16px}.ro .v{font-size:36px}.delta{margin-left:auto}.act .go{flex:none;margin-left:auto}.dups{margin-left:22px;margin-right:22px}}
`;

// Browser source text for this part, inside the page's one function and after the pager: every name of PAGE_JS
// (portal-shell.js) is in reach. The cards the pager appends later reach gradeCard and logos by themselves.
export const CARDS_JS = "";
