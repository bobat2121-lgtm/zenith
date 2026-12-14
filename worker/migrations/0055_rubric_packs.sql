-- 0055: sealed rubric copies and test grading after live news (evaluation redesign step 2).
-- Additive only: two new tables, their triggers, and one nullable column on replay_grades. No existing row is
-- changed. Public repo: schema only, no rubric text, grade, name or id is seeded here.
-- Until this file is applied the Worker keeps today's behaviour (packs.js and replay.js read these objects
-- fail-open): an armed test is still aborted by a rubric deploy, and replay grades carry no live_first.
-- Order: apply 0054 and this file, then deploy.

-- The pack index: one row per stored rubric copy of one analyst (coverage rubric only). The text of each part
-- is in rule_manifests (scope core | sheet:<T> | peers | match) -> ledger_texts, sealed by 0054; this row holds
-- what the Worker checked when it stored the copy: the part count and size, and the floors (core.md section 6)
-- and industry_links per ticker the test validates grades with, as the Worker computed them from the parts.
-- source: bundle (the deployed bundle, stored by the Worker) | upload (a branch copy, POST /v1/admin/packs).
-- Insert-only.
CREATE TABLE IF NOT EXISTS rubric_packs (
  universe_id   TEXT NOT NULL,
  version       TEXT NOT NULL CHECK (length(version) = 14 AND version GLOB 'r-[0-9a-f]*'),
  source        TEXT NOT NULL CHECK (source IN ('bundle','upload')),
  label         TEXT CHECK (label IS NULL OR length(label) <= 80),
  parts         INTEGER NOT NULL CHECK (parts >= 1),
  chars         INTEGER NOT NULL CHECK (chars >= 0),
  floors_json   TEXT NOT NULL CHECK (json_valid(floors_json)),
  industry_json TEXT NOT NULL CHECK (json_valid(industry_json)),
  first_at      TEXT NOT NULL,
  PRIMARY KEY (universe_id, version)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS rubric_packs_no_update BEFORE UPDATE ON rubric_packs
BEGIN SELECT RAISE(ABORT, 'rubric_packs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS rubric_packs_no_delete BEFORE DELETE ON rubric_packs
BEGIN SELECT RAISE(ABORT, 'rubric_packs is append-only'); END;

-- The drained-tail rule: the test claims each grading run made. claims counts the run's successful replay
-- claims (at most 3); first_at opens the run's 25-minute test box; live_first is 1 when the run claimed or
-- graded live news (coverage or auxiliary) before its first test claim. Written by the replay claim only.
CREATE TABLE IF NOT EXISTS replay_runs (
  run_id     TEXT PRIMARY KEY CHECK (length(run_id) BETWEEN 1 AND 80),
  claims     INTEGER NOT NULL DEFAULT 0 CHECK (claims >= 0),
  live_first INTEGER NOT NULL DEFAULT 0 CHECK (live_first IN (0, 1)),
  first_at   TEXT NOT NULL,
  last_at    TEXT NOT NULL
) WITHOUT ROWID;

-- Each test grade records whether its run graded live news first (replay_runs.live_first at submit; NULL for
-- grades stored before this file, or by a run with no replay_runs row).
ALTER TABLE replay_grades ADD COLUMN live_first INTEGER CHECK (live_first IS NULL OR live_first IN (0, 1));
