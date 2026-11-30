-- Intake trace: news-monitor rows neither pipeline stores, counted per first-seen day, source and reason.
-- Counts, rowid bounds and up to 50 row ids; no row text. System data, not one analyst's view: no universe_id.
CREATE TABLE IF NOT EXISTS intake_unrouted (
  day         TEXT NOT NULL CHECK (length(day) = 10),
  source_key  TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 120),
  reason      TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 20 AND reason NOT GLOB '*[^a-z_]*'),
  n           INTEGER NOT NULL CHECK (n >= 0),
  first_rowid INTEGER NOT NULL,
  last_rowid  INTEGER NOT NULL,
  nm_rowids   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(nm_rowids) AND json_array_length(nm_rowids) <= 50 AND length(nm_rowids) <= 1000),
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (day, source_key, reason)
) WITHOUT ROWID;
