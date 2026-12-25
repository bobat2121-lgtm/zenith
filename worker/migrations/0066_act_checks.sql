-- 0066: the last check of a grading run (worker/src/act-raise.js). Additive only: one new table that starts empty. No
-- existing table, row or index changes, and code that does not know it runs unchanged. Nothing reads or writes it while
-- the switch is off.
-- One row per story that was asked about. state: asked (under a lease until claimed_until, else free to be asked again),
-- no, raised, repeat (the same step already has a card). A card that is graded again later is asked about anew in its row.
CREATE TABLE IF NOT EXISTS act_checks (
  pipeline TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id INTEGER NOT NULL,
  universe_id TEXT NOT NULL DEFAULT 'u1',
  first_grade_id INTEGER NOT NULL,     -- the grade the card showed when it was asked about; that row never changes
  state TEXT NOT NULL CHECK (state IN ('asked','no','raised','repeat')),
  claim_id TEXT,
  run_id TEXT,
  claimed_until TEXT,
  listed TEXT,                         -- JSON array: the keys of its page's high cards as they were printed
  act_key TEXT,
  step TEXT,
  score INTEGER,
  quote TEXT,
  fact TEXT,
  same_as TEXT,
  raised_grade_id INTEGER,
  at TEXT NOT NULL,
  done_at TEXT,
  PRIMARY KEY (pipeline, item_id)
);
CREATE INDEX IF NOT EXISTS act_checks_claim ON act_checks (claim_id);
CREATE INDEX IF NOT EXISTS act_checks_step ON act_checks (pipeline, act_key, step) WHERE state = 'raised';
