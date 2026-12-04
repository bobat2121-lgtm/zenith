-- 0049: the owner's answer key (record only) and the arm log of the owner's number on the grader's lessons.
-- Additive only: two new tables and their triggers; no existing table or row is touched. Public repo: schema only,
-- no labels, grades, names or sources are seeded here. Until this file is applied the Worker stays fail-open: the
-- answer-key stage and the arm log warn once and write nothing, and the claude_vs_you tile leaves out its arm split.
-- Order: apply this file, then deploy, then set OWNER_NUMBER; reads made before the table exists have no arm logged.

-- One row per owner card (coverage: item and ticker; aux: item, subject = the entity key) per nightly version, built
-- from the owner's latest label: the expected range (the owner's number plus or minus the band, else the owner's own
-- label lines), its weight, the grade the owner saw and the input the grader was given for it (grade_stamps.input_id
-- -> claim_inputs; NULL when no input is traced). Never read by any grader route. Insert-only: a new night is a new
-- version; rows are never changed or removed.
CREATE TABLE IF NOT EXISTS answer_key (
  universe_id   TEXT NOT NULL,
  version       TEXT NOT NULL CHECK (length(version) = 10),
  pipeline      TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id       INTEGER NOT NULL,
  subject       TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 120),
  feedback_id   INTEGER NOT NULL,
  label         TEXT NOT NULL,
  owner_score   INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100),
  lo            INTEGER NOT NULL CHECK (lo BETWEEN 0 AND 100),
  hi            INTEGER NOT NULL CHECK (hi BETWEEN 0 AND 100 AND hi >= lo),
  band          INTEGER,
  weight        REAL NOT NULL CHECK (weight > 0 AND weight <= 1),
  seen_grade_id INTEGER,
  seen_score    INTEGER,
  input_id      INTEGER,
  text_sha      TEXT,
  source_key    TEXT,
  owner_zone    TEXT,
  claude_zone   TEXT,
  labelled_at   TEXT NOT NULL,
  at            TEXT NOT NULL,
  PRIMARY KEY (universe_id, version, pipeline, item_id, subject)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS answer_key_no_update BEFORE UPDATE ON answer_key
BEGIN SELECT RAISE(ABORT, 'answer_key is append-only'); END;
CREATE TRIGGER IF NOT EXISTS answer_key_no_delete BEFORE DELETE ON answer_key
BEGIN SELECT RAISE(ABORT, 'answer_key is append-only'); END;

-- OWNER_NUMBER: one row per UTC hour and pipeline in which the grader read its lessons with the switch not off.
-- mode: alternate | on | reach; arm: number (the owner's number shown) | range (labels as ranges only). reads counts the
-- reads; numbered is the number of numbered lessons in the newest read of that hour.
CREATE TABLE IF NOT EXISTS lesson_arms (
  universe_id TEXT NOT NULL,
  hour        TEXT NOT NULL CHECK (length(hour) = 13),
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  mode        TEXT NOT NULL CHECK (mode IN ('alternate','on','reach')),
  arm         TEXT NOT NULL CHECK (arm IN ('number','range')),
  reads       INTEGER NOT NULL DEFAULT 0,
  numbered    INTEGER NOT NULL DEFAULT 0,
  first_at    TEXT NOT NULL,
  last_at     TEXT NOT NULL,
  PRIMARY KEY (universe_id, hour, pipeline)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS lesson_arms_no_delete BEFORE DELETE ON lesson_arms
BEGIN SELECT RAISE(ABORT, 'lesson_arms is append-only'); END;
