-- One-time sign-in codes and the sign-in try limit for the portal (portal-codes.js). Additive only; both tables stay empty
-- on a Worker that is not an analyst's copy and whose LOGIN_LIMIT is not on.
--   portal_codes  one row per code an administrator made. Only its SHA-256 is kept, never the code. A code is live while
--                 it is unused, not revoked and not expired; using one sets used_at once. A wrong guess changes no row.
--   portal_tries  one row per visitor with a recent try. visitor is an HMAC under APP_TOKEN, never an address. Rows of a
--                 finished window are removed by the next counted try.
CREATE TABLE portal_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL CHECK (label IN ('computer','phone')),
  code_sha256 TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE portal_tries (
  visitor TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  fails INTEGER NOT NULL
);
CREATE INDEX idx_portal_tries_window ON portal_tries(window_start);
