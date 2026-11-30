-- 0031: grade ledger, lane B (views): coverage indexes for the archive and the item record.
-- Additive only: 2 new indexes; no table, no column, no data, no trigger.
-- No Worker code depends on them: every query that uses them also runs without them.

-- The archive filtered by band, newest first (keyset on graded_at, id).
CREATE INDEX IF NOT EXISTS idx_grades_band_graded ON grades(band, graded_at);
-- "Which items were graded as duplicates of this one" on the item record.
CREATE INDEX IF NOT EXISTS idx_grades_dup_of ON grades(dup_of) WHERE dup_of IS NOT NULL;
