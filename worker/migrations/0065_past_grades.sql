-- 0065: learning from all past grades (PAST_GRADES). Additive only: two new tables and their indexes, both empty until the
-- switch says on. Code that does not know them runs unchanged.

-- What one claim was given: one row a claim, written before the answer leaves and never changed.
CREATE TABLE IF NOT EXISTS past_grade_serves (
  claim_id TEXT PRIMARY KEY,
  universe_id TEXT NOT NULL DEFAULT 'u1',
  pipeline TEXT NOT NULL,         -- 'coverage' | 'aux'
  run_id TEXT,
  served_json TEXT NOT NULL,      -- {"<story id>": [[<past card id>, <gap>], ...]}, only the stories that got a line
  in_force INTEGER NOT NULL,      -- past grades that teach something, dropped companies included
  dropped INTEGER NOT NULL,       -- of those, on companies that are no longer followed
  fitted INTEGER NOT NULL,        -- lines picked for the stories, at most three a story: shown + cut
  shown INTEGER NOT NULL,
  cut INTEGER NOT NULL,           -- picked, but over the size of one claim
  pool_full INTEGER NOT NULL DEFAULT 0, -- 1: the read hit its limit, so older grades were left out
  no_kind INTEGER NOT NULL DEFAULT 0,   -- 1: the kind of event could not be guessed, so only the same company was matched
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS past_grade_serves_run ON past_grade_serves (run_id);
CREATE INDEX IF NOT EXISTS past_grade_serves_at ON past_grade_serves (at);

-- One row a grade that was given with past grades in play. Its insert shares the batch of the grade itself, so nothing here is
-- strict: no CHECK, and only the key is NOT NULL.
CREATE TABLE IF NOT EXISTS again_grades (
  id INTEGER PRIMARY KEY,
  universe_id TEXT,
  pipeline TEXT,                  -- 'coverage' | 'aux'
  item_id INTEGER,
  ticker TEXT,                    -- coverage: the ticker of the grade
  first_grade_id INTEGER,
  stands_grade_id INTEGER,        -- the grade that shows the first score now: the first grade, or its copy under a later run
  first_run_id TEXT,
  first_claim_id TEXT,
  before_lessons INTEGER,         -- the grader's score before it read the past grades; NULL: missing
  score_sent INTEGER,             -- as the grader sent it, before the lock
  first_score INTEGER,            -- as stored
  locked INTEGER,                 -- 1: the lock raised it to 60
  lessons_json TEXT,              -- [[<past card id>, <gap>], ...] printed for this story
  used_json TEXT,                 -- the past cards the grader says changed its score
  state TEXT,                     -- none | due | claimed | done | superseded
  made_at TEXT,
  tries INTEGER DEFAULT 0,
  again_claim_id TEXT,
  again_run_id TEXT,
  again_until TEXT,
  second_sent INTEGER,
  second_score INTEGER,
  second_grade_id INTEGER,        -- only when the second grade was higher and is shown
  second_json TEXT,               -- the second grader's whole entry
  second_model TEXT,
  second_version TEXT,
  winner TEXT,                    -- first | second
  done_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS again_grades_first ON again_grades (pipeline, first_grade_id);
CREATE INDEX IF NOT EXISTS again_grades_state ON again_grades (state, tries, id);
CREATE INDEX IF NOT EXISTS again_grades_claim ON again_grades (again_claim_id) WHERE again_claim_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS again_grades_done ON again_grades (done_at) WHERE done_at IS NOT NULL;
