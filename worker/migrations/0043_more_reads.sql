-- What the grader read of a stored document through the more route: one row per window or window map
-- served, and one per refused request. A served window is recorded before its text is sent. Additive only.
CREATE TABLE IF NOT EXISTS more_reads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux','replay')),
  item_id     INTEGER NOT NULL,
  claim_id    TEXT NOT NULL CHECK (length(claim_id) BETWEEN 1 AND 80),
  run_id      TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 80),
  via         TEXT NOT NULL CHECK (via IN ('grader','admin')),
  at          TEXT NOT NULL,
  mode        TEXT NOT NULL CHECK (mode IN ('map','window')),
  outcome     TEXT NOT NULL CHECK (outcome IN ('served','refused')),
  reason      TEXT CHECK (reason IS NULL OR reason IN ('no_document','not_in_claim','lease_ended','item_cap','claim_cap','run_cap',
                                                        'bad_window','record_failed','unavailable','day_cap')),
  replay_id   TEXT CHECK (replay_id IS NULL OR length(replay_id) BETWEEN 1 AND 80),   -- pipeline 'replay' only
  pass        INTEGER CHECK (pass IS NULL OR pass IN (1, 2)),                          -- pipeline 'replay' only
  doc_id      INTEGER,
  win         INTEGER CHECK (win IS NULL OR win BETWEEN 1 AND 64),
  start_at    INTEGER CHECK (start_at IS NULL OR start_at >= 0),
  end_at      INTEGER,
  chars       INTEGER NOT NULL DEFAULT 0 CHECK (chars BETWEEN 0 AND 4000),
  text_sha    TEXT CHECK (text_sha IS NULL OR length(text_sha) = 64),
  CHECK ((outcome = 'served') = (reason IS NULL)),
  CHECK (outcome != 'served' OR doc_id IS NOT NULL),
  CHECK (outcome != 'served' OR mode != 'window'
         OR (win IS NOT NULL AND start_at IS NOT NULL AND end_at - start_at = chars AND chars > 0 AND text_sha IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS more_reads_claim ON more_reads(claim_id, pipeline, item_id);
CREATE INDEX IF NOT EXISTS more_reads_run ON more_reads(run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS more_reads_item ON more_reads(pipeline, item_id, id);
CREATE INDEX IF NOT EXISTS more_reads_at ON more_reads(at);
CREATE TRIGGER IF NOT EXISTS more_reads_no_update BEFORE UPDATE ON more_reads
BEGIN SELECT RAISE(ABORT, 'more_reads is append-only'); END;
CREATE TRIGGER IF NOT EXISTS more_reads_no_delete BEFORE DELETE ON more_reads
BEGIN SELECT RAISE(ABORT, 'more_reads is append-only'); END;
