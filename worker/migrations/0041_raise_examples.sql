-- Owner raises kept as standing examples for the grader. Additive only. One row per raise label,
-- keyed by its label row; the label and grade rows are never touched. Public repo: schema only.
CREATE TABLE IF NOT EXISTS raise_examples (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id   TEXT NOT NULL,
  pipeline      TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  feedback_id   INTEGER NOT NULL,
  item_id       INTEGER NOT NULL,
  subject       TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 80),
  subject_name  TEXT CHECK (subject_name IS NULL OR length(subject_name) <= 80),
  source_key    TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 120),
  event_type    TEXT CHECK (event_type IS NULL OR length(event_type) <= 60),
  label         TEXT NOT NULL CHECK (label IN ('high','medium','too_low')),
  rank          INTEGER NOT NULL CHECK (rank IN (70, 90)),
  seen_grade_id INTEGER NOT NULL,
  seen_score    INTEGER NOT NULL CHECK (seen_score BETWEEN 0 AND 100),
  seen_band     TEXT NOT NULL CHECK (length(seen_band) <= 20),
  residual      REAL NOT NULL CHECK (residual > 0),
  headline      TEXT CHECK (headline IS NULL OR length(headline) <= 160),
  title         TEXT NOT NULL CHECK (length(title) <= 300),
  labelled_at   TEXT NOT NULL,
  at            TEXT NOT NULL,
  v             INTEGER NOT NULL CHECK (v >= 1),
  UNIQUE (pipeline, feedback_id)
);
CREATE INDEX IF NOT EXISTS raise_examples_subject ON raise_examples(pipeline, universe_id, subject, id);
CREATE INDEX IF NOT EXISTS raise_examples_source ON raise_examples(pipeline, universe_id, source_key, id);
CREATE TRIGGER IF NOT EXISTS raise_examples_no_update BEFORE UPDATE ON raise_examples
BEGIN SELECT RAISE(ABORT, 'raise_examples is append-only'); END;
CREATE TRIGGER IF NOT EXISTS raise_examples_no_delete BEFORE DELETE ON raise_examples
BEGIN SELECT RAISE(ABORT, 'raise_examples is append-only'); END;
