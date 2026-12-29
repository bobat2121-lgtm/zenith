// The portal behind a sign-in gate: the checks the private entrypoint (gate-entry.js PortalEntry.handlePortal)
// runs before today's portal sees a request, and the PORTAL_PUBLIC switch for the portal on this Worker's own address.
// No import of index.js here (test/portal-imports.test.js S18): gate-entry.js hands the portal in as run.
//
// handlePortal(request, principal) is reachable only through a service binding (never from the internet: the
// entrypoint has no fetch handler). It still refuses unless every one of these holds, in this order:
//   1. the binding's props name the gate client ("zenith-gate"); props are set by the binding's config, not the caller;
//   2. this Worker's TENANT_ID secret is set to a workspace id (unset: every call answers 404, the entrypoint is dark);
//   3. the path is /p, /p/... or /s/... (anything else 404: /v1, /m and /health are never reachable this way);
//   4. for /p: the principal is one of the contract below; /s/ needs none (public install files);
//   5. a principal that only reads may only GET or HEAD.
// PORTAL_MODE=off (the portal's kill switch) answers 404 for every /p path here as well; /s/ is unaffected.
// Then the portal runs with a gate sign-in (portal.js deps.gate). /p/login opens Coverage; /p/logout and /p/pair are 404.
//
// THE CONTRACT WITH THE GATE. principal is a plain object with exactly these four fields; the rest is dropped:
//   user_id       "usr_" + 16 characters of the store's alphabet (USER_ID_RE): the person who signed in
//   workspace_id  "wsp_" + 16 of them (WORKSPACE_ID_RE), equal to this Worker's TENANT_ID: the Zenith that opens
//   role          "workspace_admin" | "analyst" (the person's role in that workspace) | "support"
//   read_only     true | false, always a boolean
//     an analyst in their own Zenith     { ..., role: "workspace_admin" or "analyst", read_only: false }
//     the same while the store is down   { ..., role: "workspace_admin" or "analyst", read_only: true }: a write gets 503
//     the administrator on a visit       { user_id: the administrator's own, workspace_id: the Zenith picked,
//                                          role: "support", read_only: true }: a write gets 403
// Anything else is 403 and nothing runs: another role, "support" without read_only true, a missing field, a workspace that
// is not this one, or a principal of another role that carries a field support, view_only or visit that is not false (a gate
// that marks a visit that way must not open the Zenith for writing by it).
// A visit is only this: no field says when it began or ends, and nothing about it is stored here. The gate checks its own
// session at every request and stops sending the principal when the visit is over.
// Of a visit the portal draws each page as the analyst has it, with a bar "View only: support" that links to the gate's own
// page SUPPORT_PATH (portal-notice.js). It counts no page view, and answers no phone-alert address, not even a read.
// The refusal of a write is JSON { error } for a script and a page for a form.
import { WORKSPACE_ROLES, USER_ID_RE, WORKSPACE_ID_RE } from "./portal-auth.js";
import { pageFor } from "./portal-look.js";
import { OUTAGE_REFUSED, SUPPORT_REFUSED, SUPPORT_ROLE, withNotices, writeRefused } from "./portal-notice.js";
import { portalHeaders } from "./portal-shell.js";
import { publicPortalSwitch } from "./lib.js";

export const GATE_CLIENT = "zenith-gate";

const jsonG = (body, status) => new Response(JSON.stringify(body), { status, headers: portalHeaders(null, { "content-type": "application/json; charset=utf-8" }) });
const notFound = () => jsonG({ error: "not found" }, 404);

// The path is one the gate may forward: /p, /p/..., /s/... (the same test index.js uses for the portal).
export const gatePath = (pathname) => pathname === "/p" || pathname.startsWith("/p/") || pathname.startsWith("/s/");

// TENANT_ID when it is a well-formed workspace id, else null (dark).
export function tenantId(env) {
  const t = typeof env?.TENANT_ID === "string" ? env.TENANT_ID.trim() : "";
  return WORKSPACE_ID_RE.test(t) ? t : null;
}

const VISIT_MARKS = ["support", "view_only", "visit"];
// The principal as this Worker will use it, or null. A fresh frozen copy holding the four keys only.
export function gatePrincipal(principal, env) {
  const ws = tenantId(env);
  if (!ws || !principal || typeof principal !== "object") return null;
  const { user_id, workspace_id, role, read_only } = principal;
  if (typeof user_id !== "string" || !USER_ID_RE.test(user_id)) return null;
  if (workspace_id !== ws) return null;
  if (typeof read_only !== "boolean") return null;
  if (role === SUPPORT_ROLE) return read_only ? Object.freeze({ user_id, workspace_id, role, read_only }) : null;
  if (!WORKSPACE_ROLES.includes(role)) return null;
  if (VISIT_MARKS.some((k) => principal[k] !== undefined && principal[k] !== false)) return null;
  return Object.freeze({ user_id, workspace_id, role, read_only });
}

// gatePortal(request, principal, { env, props, run }) -> Response. run(request, principal|null) runs the portal.
export async function gatePortal(request, principal, { env, props, run }) {
  if (props?.client !== GATE_CLIENT) return notFound();
  if (!tenantId(env)) return notFound();
  if (!(request instanceof Request)) return notFound();
  let url;
  try { url = new URL(request.url); } catch { return notFound(); }
  if (!gatePath(url.pathname)) return notFound();
  if (url.pathname.startsWith("/s/")) return run(request, null);
  // PORTAL_MODE=off is the portal's kill switch: it closes /p through the gate too (the /s/ install files stay, as today).
  if (env?.PORTAL_MODE === "off") return notFound();
  const p = gatePrincipal(principal, env);
  if (!p) return jsonG({ error: "forbidden" }, 403);
  if (p.read_only && request.method !== "GET" && request.method !== "HEAD") {
    const support = p.role === SUPPORT_ROLE, draw = withNotices(pageFor(env), { support, copy: String(env?.COPY_ID ?? "").trim() || null });
    return writeRefused(request, support ? { error: SUPPORT_REFUSED, status: 403, draw } : { error: OUTAGE_REFUSED, status: 503, draw });
  }
  return run(request, p);
}

// --- PORTAL_PUBLIC: the portal on this Worker's own address ---------------------------------------------------------
// "on" (the default, also when unset or anything else): as today. "redirect": a GET or HEAD under /p goes to the same
// path and query on ZENITH_PUBLIC_URL (the gate's address once it is live), anything else 403; when ZENITH_PUBLIC_URL is
// not an https origin, or this very address, 404: so when the public address itself moves behind the gate, redirect is set
// only once the gate answers there (README, "From codes to the password"). "off": 404. /s/, /m, /v1 and /health are never affected (index.js asks only for /p).
export { publicPortalSwitch };

const ORIGIN_RE = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

// null when the request goes on to the portal; else the answer.
export function publicPortalAnswer(request, url, env) {
  if (!(url.pathname === "/p" || url.pathname.startsWith("/p/"))) return null;
  const mode = publicPortalSwitch(env);
  if (mode === "on") return null;
  if (mode === "off") return notFound();
  const target = typeof env?.ZENITH_PUBLIC_URL === "string" ? env.ZENITH_PUBLIC_URL.trim().replace(/\/+$/, "") : "";
  if (!ORIGIN_RE.test(target) || target === url.origin) return notFound();
  if (request.method !== "GET" && request.method !== "HEAD") return jsonG({ error: "forbidden" }, 403);
  return new Response(null, { status: 308, headers: portalHeaders(null, { location: `${target}${url.pathname}${url.search}` }) });
}
