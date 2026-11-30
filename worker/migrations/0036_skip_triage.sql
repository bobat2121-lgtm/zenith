-- Report-only triage score of a skipped row. Codes only, no row text. Per analyst universe (it reads covered names).
CREATE TABLE IF NOT EXISTS skip_triage (
  universe_id TEXT NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id     INTEGER NOT NULL,
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  class       TEXT NOT NULL CHECK (class IN ('record','wire','issuer','press')),
  hits        TEXT NOT NULL CHECK (json_valid(hits) AND length(hits) <= 400),
  skip_reason TEXT CHECK (skip_reason IS NULL OR length(skip_reason) <= 40),
  version     TEXT NOT NULL CHECK (length(version) <= 24),
  scored_at   TEXT NOT NULL,
  PRIMARY KEY (universe_id, pipeline, item_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS skip_triage_rank ON skip_triage (universe_id, pipeline, score DESC, item_id DESC);
