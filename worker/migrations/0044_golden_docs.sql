-- Stored documents for golden items, captured by the admin route for the grounding replay. Additive only.
CREATE TABLE IF NOT EXISTS golden_docs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id  TEXT NOT NULL,
  golden_id    INTEGER NOT NULL,
  source_kind  TEXT NOT NULL CHECK (source_kind IN ('page','sec','pdf','fedreg','feed')),
  origin       TEXT NOT NULL CHECK (origin IN ('store','read')),
  from_doc_id  INTEGER,
  captured_at  TEXT NOT NULL,
  sha          TEXT NOT NULL CHECK (length(sha) = 64),
  full_chars   INTEGER NOT NULL CHECK (full_chars >= 0),
  chars        INTEGER NOT NULL CHECK (chars BETWEEN 0 AND 60000),
  bytes        INTEGER NOT NULL CHECK (bytes BETWEEN 0 AND 96000),
  truncated    INTEGER NOT NULL CHECK (truncated IN (0, 1)),
  excerpt_sha  TEXT NOT NULL CHECK (length(excerpt_sha) = 64),
  rebuilt      INTEGER NOT NULL CHECK (rebuilt IN (0, 1)),
  cut_json     TEXT NOT NULL CHECK (json_valid(cut_json) AND length(cut_json) <= 4000),
  parts_json   TEXT NOT NULL CHECK (json_valid(parts_json) AND length(parts_json) <= 2000),
  body         TEXT NOT NULL,
  CHECK (length(CAST(body AS BLOB)) = bytes),
  CHECK (origin != 'store' OR from_doc_id IS NOT NULL),
  UNIQUE (golden_id, sha)
);
CREATE INDEX IF NOT EXISTS golden_docs_golden ON golden_docs(golden_id, id);
CREATE TRIGGER IF NOT EXISTS golden_docs_no_update BEFORE UPDATE ON golden_docs
BEGIN SELECT RAISE(ABORT, 'golden_docs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS golden_docs_no_delete BEFORE DELETE ON golden_docs
BEGIN SELECT RAISE(ABORT, 'golden_docs is append-only'); END;
