-- The grader's full "why" when the stored grade keeps only its first 400 characters.
-- Additive only. Written insert-only, after the response, by the submit recording (fail-open).
CREATE TABLE IF NOT EXISTS grade_full_whys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id  TEXT NOT NULL,
  pipeline     TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  grade_id     INTEGER NOT NULL,
  item_id      INTEGER NOT NULL,
  run_id       TEXT,
  raw_chars    INTEGER NOT NULL CHECK (raw_chars > 0),
  stored_chars INTEGER NOT NULL CHECK (stored_chars >= 0),
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
  sha          TEXT NOT NULL CHECK (length(sha) = 64),
  at           TEXT NOT NULL,
  UNIQUE (pipeline, grade_id)
);
CREATE INDEX IF NOT EXISTS grade_full_whys_item ON grade_full_whys(pipeline, item_id);
