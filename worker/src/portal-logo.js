// Portal (Eclipse): approved logos behind the portal session (portal.js routes them only after portalAuth).
//   GET /p/logo              the index { logos: { <key>: { v: <sha8>, fit, bg } } }, one bounded read; private, 5 minutes.
//                            Fail-open: no table (before migration 0047) or any error answers an empty index, uncached.
//   GET /p/logo/<key>?v=...  the image. With v equal to the stored sha8: private, immutable for a year; else 5 minutes.
//                            An SVG carries a CSP that lets nothing run or load. 404 when the key has no approved logo.
// The page script asks for the index once and fades a logo in over its monogram (portal-shell.js). Reads only.
import { LOGO_KEY_RE, MIME_SVG, blobBytes } from "./logo-store.js";

export const LOGO_INDEX_SQL = "SELECT entity_key, sha256, fit, bg FROM logos ORDER BY entity_key LIMIT 1000";
export const LOGO_FILE_SQL = "SELECT mime, bytes, sha256 FROM logos WHERE entity_key = ?";
export const IMMUTABLE = "private, max-age=31536000, immutable";
export const SHORT = "private, max-age=300";
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

// headers(extra): the portal's own security headers, passed in by portal.js (portal-shell.js portalHeaders).
export async function logoRoute(env, url, param, headers) {
  const json = (body, cache) => new Response(JSON.stringify(body), { status: 200, headers: headers({ "content-type": "application/json; charset=utf-8", "cache-control": cache }) });
  if (param === null) {
    try {
      const rows = (await env.DB.prepare(LOGO_INDEX_SQL).all())?.results || [];
      const logos = {};
      for (const r of rows) if (LOGO_KEY_RE.test(String(r.entity_key)) && typeof r.sha256 === "string") logos[r.entity_key] = { v: r.sha256.slice(0, 8), fit: r.fit, bg: r.bg };
      return json({ logos }, SHORT);
    } catch {
      return json({ logos: {} }, "no-store");
    }
  }
  const key = String(param);
  const missing = () => new Response("not found\n", { status: 404, headers: headers({ "content-type": "text/plain; charset=utf-8" }) });
  if (!LOGO_KEY_RE.test(key)) return missing();
  let row = null;
  try { row = await env.DB.prepare(LOGO_FILE_SQL).bind(key).first(); } catch { row = null; }
  const bytes = row ? blobBytes(row.bytes) : null;
  if (!row || !bytes) return missing();
  const sha8 = String(row.sha256).slice(0, 8);
  const extra = { "content-type": row.mime, "cache-control": url.searchParams.get("v") === sha8 ? IMMUTABLE : SHORT, etag: `"${sha8}"` };
  if (row.mime === MIME_SVG) extra["content-security-policy"] = SVG_CSP;
  return new Response(bytes, { status: 200, headers: headers(extra) });
}
