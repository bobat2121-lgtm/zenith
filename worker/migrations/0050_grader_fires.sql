-- Grader fast lane (GRADER_FIRE, worker/src/grader-fire.js): one row per trigger, the first priority arrival
-- (ISO time) that no earlier attempt covered. The row is the lock (INSERT ... ON CONFLICT on slot), so two
-- isolates never fire for the same trigger, and it records the outcome. Additive only; nothing else reads it.
--   outcome: pending (lock taken, request not finished) | sent | auth | rate_limited | error (a request went)
--            | dry (GRADER_FIRE=dry: counted as a request, none sent) | no_secret | bad_url (no request)
--            | in_flight | recent_run | hour_cap | day_cap (skipped; a later tick may still fire the same slot)
-- The routine's token is never stored here; session_id is the routine's own session id, when it answers one.
CREATE TABLE IF NOT EXISTS grader_fires (
  slot        TEXT PRIMARY KEY,
  at          TEXT NOT NULL,
  outcome     TEXT NOT NULL,
  n           INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  session_id  TEXT
);
CREATE INDEX IF NOT EXISTS grader_fires_at ON grader_fires(at);
