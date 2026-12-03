-- 0048: entity_map, the shared company id beside each Zenith key. Additive only: one new table, two
-- indexes, one trigger. Nothing existing changes: the ticker text stays every table's key, and the
-- registry tables (0026) stay as they are.
-- One row per stint: a Zenith key (a covered ticker, an auxiliary entity key, a peers key or a register
-- entity key; one key space) held by one shared company id from valid_from (NULL: from the start) to
-- valid_to (NULL: still true; else the first day it was no longer true). A key that moved to another
-- company has one closed row and one open row. A shared fact, so no universe_id.
-- Written only from the host by scripts/cards-sync.mjs, from a card export kept outside this repo.
-- No Worker code reads or writes it yet. Rows may be deleted (a revert of the script's own inserts, or a
-- rebuild from a fresh export), but a stored key, id or start day is never rewritten.
-- Public repo: schema only. No key, id or date is seeded here.
CREATE TABLE IF NOT EXISTS entity_map (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  local_key  TEXT NOT NULL CHECK (length(local_key) BETWEEN 1 AND 64 AND local_key NOT GLOB '*[^A-Za-z0-9._-]*'),
  ont_id     TEXT NOT NULL CHECK (length(ont_id) = 20 AND substr(ont_id, 1, 4) = 'ent_'
               AND substr(ont_id, 5) NOT GLOB '*[^0-9a-hjkmnp-tv-z]*'),
  valid_from TEXT CHECK (valid_from IS NULL OR valid_from IS date(valid_from)),
  valid_to   TEXT CHECK (valid_to IS NULL OR valid_to IS date(valid_to)),
  origin     TEXT NOT NULL CHECK (length(origin) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from < valid_to)
);
-- One row per stint: a key, an id and a start day (a NULL start counts as one value).
CREATE UNIQUE INDEX IF NOT EXISTS entity_map_stint ON entity_map(local_key, ont_id, ifnull(valid_from, ''));
-- Which keys an id holds.
CREATE INDEX IF NOT EXISTS entity_map_ont_id ON entity_map(ont_id);
CREATE TRIGGER IF NOT EXISTS entity_map_keep_ids BEFORE UPDATE OF local_key, ont_id, valid_from ON entity_map
BEGIN SELECT RAISE(ABORT, 'entity_map: a stored key, id or start day is never rewritten'); END;
