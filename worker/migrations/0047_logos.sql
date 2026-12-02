-- 0047: approved logos for portal cards (Eclipse). Additive only: one new table. Nothing existing changes.
-- One row per entity key (a covered ticker such as 'PL', or an auxiliary entity key). The bytes are the approved
-- image itself: a PNG up to 64 KB or a sanitised SVG up to 24 KB (worker/src/logo-store.js). Written only by the
-- admin route POST /v1/admin/logo (worker/src/logo-admin.js); read by the portal (GET /p/logo, /p/logo/<key>).
-- Public repo: schema only. No logo, key or URL is seeded here.
CREATE TABLE IF NOT EXISTS logos (
  entity_key  TEXT PRIMARY KEY CHECK (length(entity_key) BETWEEN 1 AND 64),
  mime        TEXT NOT NULL CHECK (mime IN ('image/png','image/svg+xml')),
  bytes       BLOB NOT NULL CHECK (typeof(bytes) = 'blob' AND length(bytes) > 0
                AND length(bytes) <= CASE mime WHEN 'image/png' THEN 65536 ELSE 24576 END),
  sha256      TEXT NOT NULL CHECK (length(sha256) = 64),
  fit         TEXT NOT NULL CHECK (fit IN ('mark','wordmark','cover')),
  bg          TEXT NOT NULL CHECK (bg IN ('self','light','dark','any')),
  kind        TEXT NOT NULL DEFAULT 'logo' CHECK (kind IN ('logo','mark','icon')),
  source_url  TEXT CHECK (source_url IS NULL OR length(source_url) <= 2000),
  approved_at TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
