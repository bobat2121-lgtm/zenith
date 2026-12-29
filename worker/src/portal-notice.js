// The lines the portal puts at the top of a page: the support bar (a support visitor behind the sign-in gate,
// portal-gate.js) and, on a private copy, that it is still being set up (copy-setup.js). And the answer to a write from a
// visitor who may only read. A page with neither is drawn by the template alone, so its bytes are the template's own.
import { html, raw } from "./portal-html.js";
import { messagePage, portalHeaders } from "./portal-shell.js";

export const SUPPORT_ROLE = "support";
// The gate's own page where the administrator picks a Zenith (never a path of this Worker).
export const SUPPORT_PATH = "/support";
export const SUPPORT_REFUSED = "View only: support. Nothing was saved, sent or changed.";
export const OUTAGE_REFUSED = "read only for now: the sign-in store cannot be reached";

// By copy-setup.js setupState's word.
export const SETUP_LINES = Object.freeze({
  list: "This Zenith is being set up. Its list of companies and sources is not in yet, so no news is collected and nothing is graded. News starts to come in once the list is in.",
  sources: "This Zenith is being set up. Its sources are not connected yet, so no news is collected. News starts to come in once they are.",
});

const STYLE = `.nt{margin:0 0 14px;padding:10px 14px;border-radius:10px;border:1px solid rgba(232,199,123,.45);background:rgba(232,199,123,.1);color:var(--text);font-size:14px;line-height:1.45}
.nt.sv{position:sticky;top:calc(var(--safe,0px) + 6px);z-index:4;display:flex;flex-wrap:wrap;align-items:center;gap:2px 12px;background:#3a2f14}.nt.sv span{color:var(--text2)}.nt.sv a{margin-left:auto;display:inline-flex;align-items:center;min-height:44px;margin-block:-8px;color:var(--text)}
/* clear of what stays at the top of a phone: For You and Latest, and the title of Add news, whose page is as high as the screen */
html:has(.modes) .nt.sv{top:calc(var(--safe,0px) + var(--bar,0px) + 4px)}
@media (max-width:1119px){.nt~.ask{--nt:0px;min-height:calc(100dvh - var(--safe) - 118px - var(--dock) - var(--nt))}.nt.sv~.ask{--nt:64px}.nt.su~.ask{--nt:118px}.nt.sv~.nt.su~.ask{--nt:182px}
html:has(.ask) .nt.sv{top:calc(var(--safe,0px) + 66px)}}`;

const supportBar = (copy) => html`<div class="nt sv" data-view-only="support"><b>View only: support</b><span>${copy ? `Zenith ${copy}` : "Main Zenith"}</span><a href="${SUPPORT_PATH}">Choose a Zenith</a></div>`;

// The page template with those lines before the page's own body. The setup line is not said on a bare page (a sign-in, an
// error). setup: "list" | "sources" | null.
export function withNotices(draw, { support = false, setup = null, copy = null } = {}) {
  const line = Object.hasOwn(SETUP_LINES, setup || "") ? SETUP_LINES[setup] : null;
  if (!support && !line) return draw;
  return (page) => {
    const said = line && !page.bare ? html`<p class="nt su" data-setup="${setup}">${line}</p>` : "";
    if (!support && !said) return draw(page);
    return draw({ ...page, body: html`<style nonce="${page.nonce}">${raw(STYLE)}</style>${support ? supportBar(copy) : ""}${said}${page.body}` });
  };
}

// The refusal of a write: a page for a browser's form, JSON for everything else (the portal's scripts show its error).
export function writeRefused(request, { error, status, draw }) {
  const json = /^application\/json\b/i.test(request.headers.get("content-type") || "") || !/\btext\/html\b/i.test(request.headers.get("accept") || "");
  if (json) return new Response(JSON.stringify({ error }), { status, headers: portalHeaders(null, { "content-type": "application/json; charset=utf-8" }) });
  return messagePage("Not saved", `${error.replace(/^./, (c) => c.toUpperCase()).replace(/([^.?!])$/, "$1.")}`, status, { link: ["/p/coverage", "Back to Coverage"], draw });
}
