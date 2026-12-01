-- 0027: owner grades on a 1-100 scale. Additive only: four new nullable
-- columns and one index; no row is written or rewritten, and no table is created or rebuilt.
-- Schema only: no Worker code reads or writes these yet (a later change does, behind OWNER_GRADES=on).
-- Public repo: no labels, grades, source keys or names are seeded here.
-- Applies after 0044 on live (0025-0029 were unapplied when 0030-0044 landed). It reads only
-- feedback (0001) and aux_feedback (0008). Adding a column changes no row, so the 0030 seal
-- triggers on both tables stay in force and keep refusing row changes.
-- owner_score: the owner's own grade, 1-100, beside the legacy label. label keeps its CHECK and is
-- always set (the owner-grade code derives it from owner_score), so every existing label reader keeps working.
-- undo_of: reserved, unused. No undo is built; a later file decides whether anything uses it.
ALTER TABLE feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100);
ALTER TABLE feedback ADD COLUMN undo_of INTEGER;
ALTER TABLE aux_feedback ADD COLUMN owner_score INTEGER CHECK (owner_score IS NULL OR owner_score BETWEEN 1 AND 100);
ALTER TABLE aux_feedback ADD COLUMN undo_of INTEGER;
-- Owner-grade reads by time (the /v1/tune/state weekly gap reads aux_feedback by created_at).
CREATE INDEX IF NOT EXISTS aux_feedback_time ON aux_feedback(created_at);
