-- A private document store and the record of what each excerpt left out. Additive only.
CREATE TABLE IF NOT EXISTS doc_texts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id     INTEGER NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('page','sec','pdf','fedreg','feed')),
  status      TEXT NOT NULL,
  fetched_at  TEXT NOT NULL,
  sha         TEXT NOT NULL CHECK (length(sha) = 64),
  full_chars  INTEGER NOT NULL CHECK (full_chars >= 0),
  chars       INTEGER NOT NULL CHECK (chars BETWEEN 0 AND 60000),
  bytes       INTEGER NOT NULL CHECK (bytes BETWEEN 0 AND 96000),
  truncated   INTEGER NOT NULL CHECK (truncated IN (0, 1)),
  excerpt_sha TEXT CHECK (excerpt_sha IS NULL OR length(excerpt_sha) = 64),
  parts_json  TEXT NOT NULL CHECK (json_valid(parts_json) AND length(parts_json) <= 2000),
  body        TEXT NOT NULL,
  CHECK (length(CAST(body AS BLOB)) = bytes),
  UNIQUE (pipeline, item_id, sha)
);
CREATE INDEX IF NOT EXISTS doc_texts_at ON doc_texts(fetched_at);
CREATE TABLE IF NOT EXISTS doc_cuts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  pipeline TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id INTEGER NOT NULL,
  doc_id INTEGER NOT NULL,
  excerpt_sha TEXT NOT NULL CHECK (length(excerpt_sha) = 64),
  at TEXT NOT NULL,
  v INTEGER NOT NULL CHECK (v >= 1),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('page','sec','pdf','fedreg','feed')),
  budget INTEGER NOT NULL, chars_in INTEGER NOT NULL, chars_out INTEGER NOT NULL,
  anchored INTEGER CHECK (anchored IS NULL OR anchored IN (0, 1)),
  tail_chars INTEGER NOT NULL DEFAULT 0, tail_sections INTEGER NOT NULL DEFAULT 0,
  sent_total INTEGER NOT NULL DEFAULT 0, sent_kept INTEGER NOT NULL DEFAULT 0, sent_long INTEGER NOT NULL DEFAULT 0,
  figs_doc INTEGER NOT NULL DEFAULT 0, figs_out INTEGER NOT NULL DEFAULT 0,
  items_doc INTEGER NOT NULL DEFAULT 0, items_out INTEGER NOT NULL DEFAULT 0,
  cut_any INTEGER NOT NULL CHECK (cut_any IN (0, 1)),
  rebuilt INTEGER NOT NULL CHECK (rebuilt IN (0, 1)),
  detail_json TEXT NOT NULL CHECK (json_valid(detail_json) AND length(detail_json) <= 4000),
  UNIQUE (doc_id, excerpt_sha)
);
CREATE INDEX IF NOT EXISTS doc_cuts_item ON doc_cuts(pipeline, item_id, id);
CREATE INDEX IF NOT EXISTS doc_cuts_excerpt ON doc_cuts(excerpt_sha);
CREATE TRIGGER IF NOT EXISTS doc_texts_no_update BEFORE UPDATE ON doc_texts
BEGIN SELECT RAISE(ABORT, 'doc_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS doc_texts_no_delete BEFORE DELETE ON doc_texts
BEGIN SELECT RAISE(ABORT, 'doc_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS doc_cuts_no_update BEFORE UPDATE ON doc_cuts
BEGIN SELECT RAISE(ABORT, 'doc_cuts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS doc_cuts_no_delete BEFORE DELETE ON doc_cuts
BEGIN SELECT RAISE(ABORT, 'doc_cuts is append-only'); END;
