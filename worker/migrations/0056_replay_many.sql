-- 0056: many tests at once (evaluation redesign step 3). Additive only: four new tables, two new indexes, one
-- trigger, and six nullable or defaulted columns on replays. No existing row is changed. Public repo: schema only,
-- no golden expectation, grade, name or id is seeded here.
-- Until this file is applied the Worker keeps today's behaviour (replay.js reads the replay_items table's presence
-- first): one armed test at a time, the golden set frozen while a test is armed, the cap of 3 candidate tests per
-- base, retention by count, and no fingerprint on test grades.
-- Touches no object of a later-numbered or grounding file other than replays (0018) and replay_queue (0018), so it
-- applies in any order with those files.

-- A submit finds its test by claim id (claim ids are UUIDs, unique across tests).
CREATE INDEX IF NOT EXISTS replay_queue_claim ON replay_queue(claim_id);

-- Per test: whether its items were copied when it started (replay_items), what it is for, the other arm of a
-- side-by-side check, the change it tests (the "two reds in a row" rule), a pin that retention never deletes, and
-- the size of the stratified sample it drew (NULL: every item in its scope).
ALTER TABLE replays ADD COLUMN copied INTEGER NOT NULL DEFAULT 0 CHECK (copied IN (0, 1));
ALTER TABLE replays ADD COLUMN purpose TEXT CHECK (purpose IS NULL OR purpose IN ('check', 'noise', 'sentinel'));
ALTER TABLE replays ADD COLUMN pair_id TEXT CHECK (pair_id IS NULL OR length(pair_id) BETWEEN 1 AND 80);
ALTER TABLE replays ADD COLUMN change_key TEXT CHECK (change_key IS NULL OR length(change_key) BETWEEN 1 AND 80);
ALTER TABLE replays ADD COLUMN keep INTEGER NOT NULL DEFAULT 0 CHECK (keep IN (0, 1));
ALTER TABLE replays ADD COLUMN sample INTEGER CHECK (sample IS NULL OR sample >= 1);
CREATE INDEX IF NOT EXISTS replays_change ON replays(change_key, armed_at);

-- The items of a test, copied from golden_items when it is armed, so the golden set can be edited at any time
-- without changing a running test. golden_id is the golden_items id (the claimed item_id). The private note is
-- not copied. No update; rows go only with their test (retention).
CREATE TABLE IF NOT EXISTS replay_items (
  replay_id       TEXT NOT NULL,
  golden_id       INTEGER NOT NULL,
  universe_id     TEXT NOT NULL,
  code            TEXT NOT NULL,
  class           TEXT NOT NULL,
  basis           TEXT NOT NULL,
  ticker          TEXT NOT NULL,
  source_key      TEXT NOT NULL,
  role            TEXT,
  affects         TEXT,
  title           TEXT NOT NULL,
  url             TEXT,
  published       TEXT,
  first_seen      TEXT NOT NULL,
  first_seen_rule TEXT NOT NULL,
  excerpt         TEXT,
  excerpt_status  TEXT,
  admit           TEXT,
  expect          TEXT NOT NULL,
  ref             TEXT,
  copied_at       TEXT NOT NULL,
  PRIMARY KEY (replay_id, golden_id)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS replay_items_no_update BEFORE UPDATE ON replay_items
BEGIN SELECT RAISE(ABORT, 'replay_items rows are a copy and never change'); END;

-- Each grading run is bound to one rubric version: the version of its first test claim. Written by the replay
-- claim only; rows older than two days are trimmed by retention.
CREATE TABLE IF NOT EXISTS replay_run_versions (
  run_id         TEXT PRIMARY KEY CHECK (length(run_id) BETWEEN 1 AND 80),
  rubric_version TEXT NOT NULL CHECK (length(rubric_version) BETWEEN 1 AND 40),
  replay_id      TEXT NOT NULL,
  at             TEXT NOT NULL
) WITHOUT ROWID;

-- The fingerprint of each test grade: a hash of the CLI's GRADER.md grading steps (4 and 7), the CLI itself, the
-- model and whether the run graded live news first. Old and new are compared only on pairs graded under the same
-- fingerprint. replay_prints holds each fingerprint's parts once; replay_grade_prints names one per grade.
CREATE TABLE IF NOT EXISTS replay_prints (
  fingerprint TEXT PRIMARY KEY CHECK (length(fingerprint) = 16 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  steps       TEXT CHECK (steps IS NULL OR (length(steps) = 16 AND steps NOT GLOB '*[^0-9a-f]*')),
  cli         TEXT CHECK (cli IS NULL OR (length(cli) = 16 AND cli NOT GLOB '*[^0-9a-f]*')),
  model       TEXT CHECK (model IS NULL OR length(model) <= 60),
  live_first  INTEGER CHECK (live_first IS NULL OR live_first IN (0, 1)),
  first_at    TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS replay_grade_prints (
  replay_id   TEXT NOT NULL,
  golden_id   INTEGER NOT NULL,
  ticker      TEXT NOT NULL,
  pass        INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (replay_id, golden_id, ticker, pass)
) WITHOUT ROWID;
