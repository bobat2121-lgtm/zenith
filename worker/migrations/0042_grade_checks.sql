-- Grounding checks of stored grades: figures, quotes, the entity named and the rules cited.
-- Additive only. Written insert-only after the submit response (GRADE_CHECKS), fail-open.
-- A grade row is never changed: every check result lives here, keyed by the grade id.
CREATE TABLE IF NOT EXISTS grade_checks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id   TEXT NOT NULL,
  pipeline      TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  grade_id      INTEGER NOT NULL,
  item_id       INTEGER NOT NULL,
  subject       TEXT,
  run_id        TEXT,
  v             INTEGER NOT NULL CHECK (v >= 1),
  mode          TEXT NOT NULL CHECK (mode IN ('shadow','backfill')),
  at            TEXT NOT NULL,
  score         INTEGER,
  raw           TEXT NOT NULL CHECK (raw IN ('matched','ambiguous','none')),
  sent_facts    INTEGER NOT NULL CHECK (sent_facts IN (0, 1)),
  served_text   INTEGER NOT NULL CHECK (served_text IN (0, 1)),
  texts         INTEGER NOT NULL DEFAULT 0 CHECK (texts >= 0),
  text_chars    INTEGER NOT NULL DEFAULT 0 CHECK (text_chars >= 0),
  figures       INTEGER NOT NULL DEFAULT 0 CHECK (figures >= 0),
  figures_ok    INTEGER NOT NULL DEFAULT 0 CHECK (figures_ok >= 0),
  figures_auto  INTEGER NOT NULL DEFAULT 0 CHECK (figures_auto >= 0),
  facts         INTEGER NOT NULL DEFAULT 0 CHECK (facts BETWEEN 0 AND 16),
  facts_ok      INTEGER NOT NULL DEFAULT 0 CHECK (facts_ok >= 0),
  facts_bad     INTEGER NOT NULL DEFAULT 0 CHECK (facts_bad >= 0),
  facts_grader  INTEGER NOT NULL DEFAULT 0 CHECK (facts_grader >= 0),
  entity        TEXT NOT NULL CHECK (entity IN ('named','guarded','trap_only','absent','off_entity','no_text','error',
                                              'product_only','named_doc_only','routed_only')),
  mag_set       INTEGER NOT NULL DEFAULT 0 CHECK (mag_set IN (0, 1)),                          -- magnitude_usd or magnitude_pct set
  facts_offpage INTEGER NOT NULL DEFAULT 0 CHECK (facts_offpage >= 0),   -- grader facts with src other than page
  facts_seen    INTEGER NOT NULL DEFAULT 0 CHECK (facts_seen >= 0),      -- of those, quoted from text the grader was shown
  facts_none    INTEGER NOT NULL DEFAULT 0 CHECK (facts_none >= 0),      -- of those, not_found
  figures_seen  INTEGER NOT NULL DEFAULT 0 CHECK (figures_seen >= 0),    -- figures covered by seen text
  rules         INTEGER NOT NULL DEFAULT 0 CHECK (rules >= 0),
  rules_unknown INTEGER NOT NULL DEFAULT 0 CHECK (rules_unknown >= 0),
  flags_json    TEXT NOT NULL CHECK (json_valid(flags_json) AND length(flags_json) <= 1000),
  detail_json   TEXT NOT NULL CHECK (json_valid(detail_json) AND length(detail_json) <= 12000),
  UNIQUE (pipeline, grade_id, v)
);
CREATE INDEX IF NOT EXISTS grade_checks_at ON grade_checks(at);
CREATE INDEX IF NOT EXISTS grade_checks_item ON grade_checks(pipeline, item_id, grade_id);

-- Text the grader supplied itself (a passage of a page it opened). Its own class: never searched as
-- Worker text, so a quote found only here is never verified.
CREATE TABLE IF NOT EXISTS grader_texts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  grade_id    INTEGER NOT NULL,
  item_id     INTEGER NOT NULL,
  class       TEXT NOT NULL CHECK (class = 'grader'),
  url         TEXT CHECK (url IS NULL OR length(url) <= 300),
  sha         TEXT NOT NULL CHECK (length(sha) = 64),
  chars       INTEGER NOT NULL CHECK (chars BETWEEN 1 AND 1500),
  body        TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1500),
  at          TEXT NOT NULL,
  UNIQUE (pipeline, grade_id)
);

-- The same checks for golden-replay grades (frozen test items; a golden id is never an item id).
CREATE TABLE IF NOT EXISTS replay_checks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id   TEXT NOT NULL,
  replay_id     TEXT NOT NULL,
  golden_id     INTEGER NOT NULL,
  ticker        TEXT NOT NULL,
  pass          INTEGER NOT NULL,
  v             INTEGER NOT NULL CHECK (v >= 1),
  at            TEXT NOT NULL,
  score         INTEGER,
  sent_facts    INTEGER NOT NULL CHECK (sent_facts IN (0, 1)),
  figures       INTEGER NOT NULL DEFAULT 0,
  figures_ok    INTEGER NOT NULL DEFAULT 0,
  figures_auto  INTEGER NOT NULL DEFAULT 0,
  facts         INTEGER NOT NULL DEFAULT 0 CHECK (facts BETWEEN 0 AND 16),
  facts_ok      INTEGER NOT NULL DEFAULT 0,
  facts_bad     INTEGER NOT NULL DEFAULT 0,
  facts_grader  INTEGER NOT NULL DEFAULT 0,
  entity        TEXT NOT NULL CHECK (entity IN ('named','guarded','trap_only','absent','off_entity','no_text','error',
                                              'product_only','named_doc_only','routed_only')),
  mag_set       INTEGER NOT NULL DEFAULT 0 CHECK (mag_set IN (0, 1)),                          -- magnitude_usd or magnitude_pct set
  facts_offpage INTEGER NOT NULL DEFAULT 0 CHECK (facts_offpage >= 0),
  facts_seen    INTEGER NOT NULL DEFAULT 0 CHECK (facts_seen >= 0),
  facts_none    INTEGER NOT NULL DEFAULT 0 CHECK (facts_none >= 0),
  figures_seen  INTEGER NOT NULL DEFAULT 0 CHECK (figures_seen >= 0),
  rules         INTEGER NOT NULL DEFAULT 0,
  rules_unknown INTEGER NOT NULL DEFAULT 0,
  flags_json    TEXT NOT NULL CHECK (json_valid(flags_json) AND length(flags_json) <= 1000),
  detail_json   TEXT NOT NULL CHECK (json_valid(detail_json) AND length(detail_json) <= 12000),
  UNIQUE (replay_id, golden_id, ticker, pass, v)
);
CREATE INDEX IF NOT EXISTS replay_checks_replay ON replay_checks(replay_id);

-- One row per grader submit that carried a grounding envelope: how many grades it sent, held,
-- released and noted. Written after the response, fail-open.
CREATE TABLE IF NOT EXISTS ground_submits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux','replay')),
  run_id      TEXT,
  claim_id    TEXT,
  at          TEXT NOT NULL,
  attempt     INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 99),
  sent        INTEGER NOT NULL DEFAULT 0 CHECK (sent >= 0),
  held        INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
  released    INTEGER NOT NULL DEFAULT 0 CHECK (released >= 0),
  noted       INTEGER NOT NULL DEFAULT 0 CHECK (noted >= 0),
  refs_json   TEXT CHECK (refs_json IS NULL OR (json_valid(refs_json) AND length(refs_json) <= 2000)),
  -- the CLI's guide hash (first 12 hex of SHA-256 of GROUNDING.md and the shape and match modules)
  guide       TEXT CHECK (guide IS NULL OR length(guide) = 12),   -- the hook writes it only when it matches ^[0-9a-f]{12}$
  -- set for pipeline 'replay' (the replay's id), NULL otherwise
  replay_id   TEXT CHECK (replay_id IS NULL OR length(replay_id) BETWEEN 1 AND 80)
);
CREATE INDEX IF NOT EXISTS ground_submits_at ON ground_submits(at);

CREATE TRIGGER IF NOT EXISTS grade_checks_no_update BEFORE UPDATE ON grade_checks
BEGIN SELECT RAISE(ABORT, 'grade_checks is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_checks_no_delete BEFORE DELETE ON grade_checks
BEGIN SELECT RAISE(ABORT, 'grade_checks is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grader_texts_no_update BEFORE UPDATE ON grader_texts
BEGIN SELECT RAISE(ABORT, 'grader_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grader_texts_no_delete BEFORE DELETE ON grader_texts
BEGIN SELECT RAISE(ABORT, 'grader_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS replay_checks_no_update BEFORE UPDATE ON replay_checks
BEGIN SELECT RAISE(ABORT, 'replay_checks is append-only'); END;
CREATE TRIGGER IF NOT EXISTS replay_checks_no_delete BEFORE DELETE ON replay_checks
BEGIN SELECT RAISE(ABORT, 'replay_checks is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ground_submits_no_update BEFORE UPDATE ON ground_submits
BEGIN SELECT RAISE(ABORT, 'ground_submits is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ground_submits_no_delete BEFORE DELETE ON ground_submits
BEGIN SELECT RAISE(ABORT, 'ground_submits is append-only'); END;
