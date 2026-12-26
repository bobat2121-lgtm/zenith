// Portal (phase 3): the public install files under /s/ (manifest, icons, the newer look's mark and opening film and, once committed, the OFL fonts). A
// fixed allow-list: any other /s/ path is 404. No auth, no data, never a cookie.
// They sit outside /p/ because browsers fetch the manifest without credentials
// unless the link says use-credentials; they are public code either way.
// /s/sw.js is the web push service worker (Part E, push-sw.js): 404 while push is
// off, so it answers 200 only once the owner has turned push on (pushOn).
import { ICONS, ICON_COLOR, MARK, FONTS } from "./portal-icons.generated.js";
import { FILM_PATH, FILM_JS } from "./portal-opening-film.js";
import { pushOn } from "./push-routes.js";
import { SW_PATH, SW_SCOPE, SW_SOURCE } from "./push-sw.js";

const iconUrl = (name) => `/s/${name}?v=${ICONS[name].sha8}`;

export const MANIFEST = Object.freeze({
  name: "Zenith",
  short_name: "Zenith",
  id: "/p/",
  start_url: "/p/coverage?src=home",
  scope: "/p/",
  display: "standalone",
  background_color: ICON_COLOR,
  theme_color: ICON_COLOR,
  icons: [
    { src: iconUrl("icon-192.png"), sizes: "192x192", type: "image/png" },
    { src: iconUrl("icon-512.png"), sizes: "512x512", type: "image/png" },
    { src: iconUrl("icon-mask-512.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});

const b64bytes = (b64) => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

const IMMUTABLE = "public, max-age=604800, immutable";
export const STATIC = Object.freeze({
  "/s/manifest.webmanifest": Object.freeze({ type: "application/manifest+json", body: JSON.stringify(MANIFEST), cache: "public, max-age=86400" }),
  ...Object.fromEntries(Object.keys(ICONS).map((name) => [`/s/${name}`, Object.freeze({ type: "image/png", body: b64bytes(ICONS[name].b64), cache: IMMUTABLE })])),
  // The mark beside the name in the newer look: the loop and its first picture. A page only links them, so they load once.
  ...Object.fromEntries(Object.values(MARK).map((m) => [`/s/${m.name}`, Object.freeze({ type: m.type, body: b64bytes(m.b64), cache: IMMUTABLE })])),
  // The opening's film (portal-opening.js): asked for only by a page that is about to play it.
  [FILM_PATH]: Object.freeze({ type: "text/javascript; charset=utf-8", body: FILM_JS, cache: IMMUTABLE }),
  // The self-hosted fonts (SIL OFL, public): none until their files are committed.
  ...Object.fromEntries(Object.keys(FONTS).map((name) => [`/s/fonts/${name}`, Object.freeze({ type: "font/woff2", body: b64bytes(FONTS[name].b64), cache: IMMUTABLE })])),
});

const BASE = { "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" };

const SW_HEADERS = { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": SW_SCOPE,
  "content-security-policy": "default-src 'none'; connect-src 'self'" };

export function staticResponse(request, url, env) {
  if (url.pathname === SW_PATH && pushOn(env)) return swResponse(request);
  const hit = Object.prototype.hasOwnProperty.call(STATIC, url.pathname) ? STATIC[url.pathname] : null;
  if (!hit) return new Response("not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...BASE } });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed\n", { status: 405, headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...BASE } });
  }
  return new Response(request.method === "HEAD" ? null : hit.body, { status: 200, headers: { "content-type": hit.type, "cache-control": hit.cache, ...BASE } });
}

// GET /s/sw.js while push is on: the service worker, public code, no auth, no cookie.
function swResponse(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed\n", { status: 405, headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...BASE } });
  }
  return new Response(request.method === "HEAD" ? null : SW_SOURCE, { status: 200, headers: { ...SW_HEADERS, ...BASE } });
}
