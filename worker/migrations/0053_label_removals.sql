-- 0053: label removal (the owner's "remove this label"). Additive only: one new table, one index and its two seal
-- triggers. No existing row is written or rewritten, and a removal adds no row to feedback or aux_feedback,
-- so their 0030 seal triggers stay in force and keep refusing every UPDATE and DELETE.
-- A removal is one row here that names the label row it removes. Every reader of the label in force skips a
-- removed label row (worker/src/label-live.js) and falls back to the card's newest earlier label that is not
-- removed, or to no label. The removed label row stays where it is, so the history keeps it.
-- undo_of (0027) stays reserved and unused: a removal is not a label row.
-- Public repo: schema only. No label, id or name is seeded here.
CREATE TABLE IF NOT EXISTS label_removals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  feedback_id INTEGER NOT NULL CHECK (feedback_id > 0),
  item_id     INTEGER NOT NULL,
  ticker      TEXT CHECK (ticker IS NULL OR length(ticker) BETWEEN 1 AND 20),
  label       TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 20),
  universe_id TEXT NOT NULL CHECK (universe_id GLOB 'u[0-9]*'),
  removed_at  TEXT NOT NULL
);
-- One removal per label row; the readers probe it by (pipeline, feedback_id).
CREATE UNIQUE INDEX IF NOT EXISTS label_removals_label ON label_removals(pipeline, feedback_id);
CREATE TRIGGER IF NOT EXISTS label_removals_no_update BEFORE UPDATE ON label_removals
BEGIN SELECT RAISE(ABORT, 'label_removals is append-only'); END;
CREATE TRIGGER IF NOT EXISTS label_removals_no_delete BEFORE DELETE ON label_removals
BEGIN SELECT RAISE(ABORT, 'label_removals is append-only'); END;
