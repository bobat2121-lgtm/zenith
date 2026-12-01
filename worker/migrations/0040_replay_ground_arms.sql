-- Grounding replays: which components an arm ran with, its series, and its judgement; and what each
-- claimed replay item was shown. Additive only.
CREATE TABLE IF NOT EXISTS replay_ground_arms (
  replay_id    TEXT PRIMARY KEY,
  universe_id  TEXT NOT NULL,
  components   TEXT NOT NULL CHECK (json_valid(components) AND length(components) <= 400),
  hold         INTEGER NOT NULL CHECK (hold IN (0, 1)),
  control      INTEGER NOT NULL DEFAULT 0 CHECK (control IN (0, 1)),
  reference_id TEXT,
  series_of    TEXT,
  as_of        TEXT NOT NULL,
  docs_max_id  INTEGER NOT NULL DEFAULT 0 CHECK (docs_max_id >= 0),
  sigma        REAL,
  docs         INTEGER NOT NULL DEFAULT 0,
  armed_at     TEXT NOT NULL,
  summary_json TEXT CHECK (summary_json IS NULL OR (json_valid(summary_json) AND length(summary_json) <= 8000)),
  CHECK (control = 1 OR reference_id IS NOT NULL),
  CHECK (control = 0 OR components = '[]')
);
-- Only summary_json may change, and only from NULL, once.
CREATE TRIGGER IF NOT EXISTS replay_ground_arms_fixed BEFORE UPDATE ON replay_ground_arms
WHEN OLD.summary_json IS NOT NULL OR NEW.replay_id IS NOT OLD.replay_id OR NEW.universe_id IS NOT OLD.universe_id
  OR NEW.components IS NOT OLD.components OR NEW.hold IS NOT OLD.hold OR NEW.control IS NOT OLD.control
  OR NEW.reference_id IS NOT OLD.reference_id OR NEW.series_of IS NOT OLD.series_of OR NEW.as_of IS NOT OLD.as_of
  OR NEW.docs_max_id IS NOT OLD.docs_max_id OR NEW.sigma IS NOT OLD.sigma OR NEW.docs IS NOT OLD.docs
  OR NEW.armed_at IS NOT OLD.armed_at
BEGIN SELECT RAISE(ABORT, 'replay_ground_arms: only summary_json may be written, once'); END;
CREATE TRIGGER IF NOT EXISTS replay_ground_arms_no_delete BEFORE DELETE ON replay_ground_arms
BEGIN SELECT RAISE(ABORT, 'replay_ground_arms is append-only'); END;
CREATE TABLE IF NOT EXISTS replay_ground_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  replay_id   TEXT NOT NULL,
  claim_id    TEXT NOT NULL CHECK (length(claim_id) BETWEEN 1 AND 80),
  golden_id   INTEGER NOT NULL,
  pass        INTEGER NOT NULL,
  at          TEXT NOT NULL,
  parts_json  TEXT NOT NULL CHECK (json_valid(parts_json) AND length(parts_json) <= 200),
  status_json TEXT NOT NULL CHECK (json_valid(status_json) AND length(status_json) <= 400),
  cut_status  TEXT CHECK (cut_status IS NULL OR cut_status IN ('ok','doc_only','none','unavailable')),
  cut_doc     INTEGER,
  raise_ids   TEXT CHECK (raise_ids IS NULL OR (json_valid(raise_ids) AND length(raise_ids) <= 200))
);
CREATE INDEX IF NOT EXISTS replay_ground_items_replay ON replay_ground_items(replay_id, golden_id);
CREATE TRIGGER IF NOT EXISTS replay_ground_items_no_update BEFORE UPDATE ON replay_ground_items
BEGIN SELECT RAISE(ABORT, 'replay_ground_items is append-only'); END;
CREATE TRIGGER IF NOT EXISTS replay_ground_items_no_delete BEFORE DELETE ON replay_ground_items
BEGIN SELECT RAISE(ABORT, 'replay_ground_items is append-only'); END;
