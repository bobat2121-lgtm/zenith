// Portal: the news sources that are out (outage-list.js; switch OUTAGE_LIST, on unless "off").
//   outagesPart   the list as it is now, for /p/alerts (portal-alerts.js) and for the page below. Read at each look.
//   outagesView   /p/outages: the same part, then the lists that were saved once a day at 5pm New York time, newest first.
// Every string goes through `html` interpolation. Reads only.
import { html } from "./portal-html.js";
import { denied } from "./portal-stub.js";
import { fmtDay } from "./et.js";
import { clock, linesOf, outagesNow, savedLists, outageListOn, LIST_HOUR } from "./outage-list.js";

export const OUTAGES_PATH = "/p/outages";
const AT = `${LIST_HOUR - 12}pm New York time`;

// One list: what is not known first, then a line an outage (with the names behind a line that stands for many), then the sum.
function listBody(l) {
  const out = l.out.map((o) => html`<li>${o.line}${o.sources > 1 && o.names?.length ? html`<details><summary>Which</summary><p class="meta">${o.names.join(", ")}</p></details>` : ""}</li>`);
  const closing = linesOf(l).slice(l.trouble.length + l.out.length);
  return html`${l.trouble.map((t) => html`<p role="alert">${t}</p>`)}${out.length ? html`<ul class="outages">${out}</ul>` : ""}${closing.map((t) => html`<p class="meta">${t}</p>`)}`;
}

// more: whether to link the page with the saved lists. "" while the switch is off, with no statement.
export async function outagesPart(env, now, { more = true } = {}) {
  if (!outageListOn(env)) return "";
  const list = await outagesNow(env, now);
  return html`<h2>News sources that are out</h2>
<p class="meta">Read just now, ${clock(now)} New York time. Out since: the last time we could read it.</p>
${listBody(list)}${more ? html`<p class="meta"><a href="${OUTAGES_PATH}">The lists saved each day at ${AT}</a></p>` : ""}`;
}

export async function outagesView(vctx) {
  if (vctx?.auth?.ok !== true) return denied("alerts");
  const { env, now } = vctx;
  const part = await outagesPart(env, now, { more: false });
  let saved;
  try {
    const { lists, missing } = await savedLists(env, now);
    saved = html`${missing && lists.length ? html`<p role="alert">No list was saved on ${fmtDay(missing)}.</p>` : ""}${
      lists.length ? lists.map((l, i) => html`<details${i === 0 ? html` open` : ""}><summary>${fmtDay(l.day)}, read at ${clock(Date.parse(l.as_of))}</summary>${listBody(l)}</details>`)
        : html`<p class="meta">None yet. The first one is saved at the next ${AT}.</p>`}`;
  } catch (e) {
    console.warn("saved outage lists unreadable", e?.name || "Error");
    saved = html`<p role="alert">The saved lists could not be read.</p>`;
  }
  return { title: "Sources out", active: "alerts", body: html`${part}
<h2>Saved each day at ${AT}</h2>
${saved}` };
}
