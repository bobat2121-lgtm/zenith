-- Whose database this is: one sealed row in the two databases of a private copy of Zenith, read by
-- worker/src/copy-guard.js before the copy does anything. kind: 'core' in the copy's own database (DB), 'mirror' in
-- its news database (NEWS). The row is written once, by scripts/copy/seal.mjs.
-- In the main zenith database the table stays EMPTY for ever: a row there makes the main Worker refuse every request.
-- Three triggers seal it. The third is needed because a replacing insert removes the old row without firing the
-- update or the delete trigger: once a row exists, no insert of any form is taken.
-- Additive only. Public repo: schema only.
CREATE TABLE IF NOT EXISTS copy_identity (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  copy_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('core','mirror')),
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS copy_identity_no_update BEFORE UPDATE ON copy_identity
BEGIN SELECT RAISE(ABORT, 'copy_identity is sealed'); END;
CREATE TRIGGER IF NOT EXISTS copy_identity_no_delete BEFORE DELETE ON copy_identity
BEGIN SELECT RAISE(ABORT, 'copy_identity is sealed'); END;
CREATE TRIGGER IF NOT EXISTS copy_identity_no_reinsert BEFORE INSERT ON copy_identity
WHEN EXISTS (SELECT 1 FROM copy_identity)
BEGIN SELECT RAISE(ABORT, 'copy_identity is sealed'); END;
