// The portal behind a sign-in gate: the checks the private entrypoint (gate-entry.js PortalEntry.handlePortal)
// runs before today's portal sees a request, and the PORTAL_PUBLIC switch for the portal on this Worker's own address.
// No import of index.js here (test/portal-imports.test.js S18): gate-entry.js hands the portal in as run.
//
// handlePortal(request, principal) is reachable only through a service binding (never from the internet: the
// entrypoint has no fetch handler). It still refuses unless every one of these holds, in this order:
//   1. the binding's props name the gate client ("zenith-gate"); props are set by the binding's config, not the caller;
//   2. this Worker's TENANT_ID secret is set to a workspace id (unset: every call answers 404, the entrypoint is dark);
//   3. the path is /p, /p/... or /s/... (anything else 404: /v1, /m and /health are never reachable this way);
//   4. for /p: the principal is { user_id, workspace_id, role, read_only } with a store user id, workspace_id equal to
//      TENANT_ID, and a role of this workspace (portal-auth.js WORKSPACE_ROLES); /s/ needs none (public install files);
//   5. a read_only principal (the gate's answer during a store outage) may only GET or HEAD.
// PORTAL_MODE=off (the portal's kill switch) answers 404 for every /p path here as well; /s/ is unaffected.
// Then the portal runs with a gate sign-in (portal.js deps.gate), and /p/login, /p/logout and /p/pair answer 404.
import { WORKSPACE_ROLES, USER_ID_RE, WORKSPACE_ID_RE } from "./portal-auth.js";
import { portalHeaders } from "./portal-shell.js";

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

// The principal as this Worker will use it, or null. A fresh frozen copy holding the four keys only.
export function gatePrincipal(principal, env) {
  const ws = tenantId(env);
  if (!ws || !principal || typeof principal !== "object") return null;
  const { user_id, workspace_id, role, read_only } = principal;
  if (typeof user_id !== "string" || !USER_ID_RE.test(user_id)) return null;
  if (workspace_id !== ws) return null;
  if (!WORKSPACE_ROLES.includes(role)) return null;
  if (typeof read_only !== "boolean") return null;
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
  if (p.read_only && request.method !== "GET" && request.method !== "HEAD") return jsonG({ error: "read only for now: the sign-in store cannot be reached" }, 503);
  return run(request, p);
}

// --- PORTAL_PUBLIC: the portal on this Worker's own address ---------------------------------------------------------
// "on" (the default, also when unset or anything else): as today. "redirect": a GET or HEAD under /p goes to the same
// path and query on ZENITH_PUBLIC_URL (the gate's address once it is live), anything else 403; when ZENITH_PUBLIC_URL is
// not an https origin, 404. "off": 404. /s/, /m, /v1 and /health are never affected (index.js asks only for /p).
export function publicPortalSwitch(env) {
  const v = typeof env?.PORTAL_PUBLIC === "string" ? env.PORTAL_PUBLIC.trim() : "";
  return v === "redirect" || v === "off" ? v : "on";
}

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
