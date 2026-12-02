// POST /v1/admin/logo (admin only): approve one logo for an entity key (a covered ticker or an aux entity key).
// Body: { entity_key, mime: "image/png" | "image/svg+xml", data_base64, fit: mark|wordmark|cover, bg: self|light|dark|any,
// kind?: logo|mark|icon, source_url? (https) }. PNG up to 64 KB, SVG up to 24 KB after sanitising (logo-store.js).
// Upsert on entity_key: approved_at keeps the first approval, updated_at moves. One audit row (logo_upload) with the
// key, type, size and hash, never the bytes. 409 before migration 0047 (no table). Nothing else is written.
import { json, nowIso, audit } from "./lib.js";
import { validateLogo } from "./logo-store.js";

export const LOGO_UPSERT_SQL = `INSERT INTO logos (entity_key, mime, bytes, sha256, fit, bg, kind, source_url, approved_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
ON CONFLICT (entity_key) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes, sha256 = excluded.sha256, fit = excluded.fit,
  bg = excluded.bg, kind = excluded.kind, source_url = excluded.source_url, updated_at = excluded.updated_at`;

export async function logoAdmin(env, body, who) {
  const v = await validateLogo(body);
  if (!v.ok) return json({ error: v.error }, 400);
  const r = v.row;
  try {
    await env.DB.prepare(LOGO_UPSERT_SQL).bind(r.entity_key, r.mime, r.bytes, r.sha256, r.fit, r.bg, r.kind, r.source_url, nowIso()).run();
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e))) return json({ error: "the logos table is missing: apply migration 0047 first" }, 409);
    throw e;
  }
  await audit(env.DB, who, { action: "logo_upload", target_kind: "logo", target_id: r.entity_key,
    after: { mime: r.mime, bytes: r.bytes.length, sha256: r.sha256, fit: r.fit, bg: r.bg, kind: r.kind } });
  return json({ ok: true, entity_key: r.entity_key, mime: r.mime, bytes: r.bytes.length, v: r.sha256.slice(0, 8) });
}
