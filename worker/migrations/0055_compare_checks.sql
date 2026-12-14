-- 0055: automatic old-versus-new checks, per-item noise, the daily sentinel and the watches (evaluation redesign
-- step 4). Additive only: seven new tables with their indexes and triggers; no existing table or row is changed.
-- Public repo: schema only, no golden expectation, grade, name or id is seeded here.
-- Until this file is applied the Worker keeps step 3's behaviour: compare.js reads these objects fail-open, and the
-- cron step makes no statement while its switches (COMPARE_CHECKS, COMPARE_SENTINEL, COMPARE_WATCH) are off.
-- The Worker uses it only once 0053 (rubric_packs) and 0054 (replay_items) are applied too; it creates objects of its own only,
-- so it applies in any order with those and the grounding files.

-- The tests compare.js armed: the check each is an arm of, its purpose, and whether 1 card in 5 is graded twice (pass
-- 2 queued once its pass 1 is graded), for the per-item noise figure. A table of its own rather than columns on replays,
-- so this file and 0054 (which adds columns to replays) give one schema in either order. A test armed by hand has no
-- row. Written with the test; rows go with their test (retention of a later arm).
CREATE TABLE IF NOT EXISTS compare_arms (
  replay_id  TEXT PRIMARY KEY CHECK (length(replay_id) BETWEEN 1 AND 80),
  compare_id TEXT NOT NULL CHECK (length(compare_id) BETWEEN 1 AND 80),
  purpose    TEXT NOT NULL CHECK (purpose IN ('check', 'noise', 'sentinel')),
  twice      INTEGER NOT NULL DEFAULT 0 CHECK (twice IN (0, 1))
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS compare_arms_check ON compare_arms(compare_id);

-- One automatic check: two arms (tests) on the same copied items, the base version and the new one, each run on its
-- own (a run is bound to one version, step 3), the arm that goes first picked at random. purpose: check (old against
-- new), noise (same version against itself, once and after a model change), sentinel (the daily fixed items on the
-- live version). source: live (a newly seen deployed version), upload (a newly seen branch copy), admin (started by
-- hand), split (one version of a red check that tested several together). versions: the versions tested together,
-- oldest first, new_version last. scope_json: the parts that changed and the tickers they reach. status: dry (the
-- switch is "dry": the check was planned, nothing armed), arming (its arms are being made; never stepped, and failed
-- by the cron if it stays so), armed (both arm ids written), confirming (the confirm arms run), done, aborted,
-- superseded (an unstarted check folded into the next version's), split (red over several versions: one check each).
-- verdict: clean | look (worth a look) | red, with the reasons and figures in summary (codes and counts only).
CREATE TABLE IF NOT EXISTS compare_checks (
  id              TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80),
  universe_id     TEXT NOT NULL,
  purpose         TEXT NOT NULL CHECK (purpose IN ('check', 'noise', 'sentinel')),
  source          TEXT NOT NULL CHECK (source IN ('live', 'upload', 'admin', 'split')),
  base_version    TEXT NOT NULL CHECK (length(base_version) BETWEEN 1 AND 40),
  new_version     TEXT NOT NULL CHECK (length(new_version) BETWEEN 1 AND 40),
  versions        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(versions)),
  label           TEXT CHECK (label IS NULL OR length(label) <= 80),
  scope           TEXT NOT NULL CHECK (scope IN ('full', 'sheets', 'guards', 'items')),
  scope_json      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(scope_json)),
  targets         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(targets)),
  status          TEXT NOT NULL CHECK (status IN ('dry', 'arming', 'armed', 'confirming', 'done', 'aborted', 'superseded', 'split')),
  first_arm       TEXT CHECK (first_arm IS NULL OR first_arm IN ('base', 'new')),
  base_replay_id  TEXT,
  new_replay_id   TEXT,
  confirm_base_id TEXT,
  confirm_new_id  TEXT,
  split_of        TEXT,
  verdict         TEXT CHECK (verdict IS NULL OR verdict IN ('clean', 'look', 'red')),
  summary         TEXT CHECK (summary IS NULL OR json_valid(summary)),
  created_at      TEXT NOT NULL,
  finished_at     TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS compare_checks_status ON compare_checks(universe_id, status, created_at);
CREATE INDEX IF NOT EXISTS compare_checks_version ON compare_checks(universe_id, new_version);

-- The rubric versions the cron has seen, once each: source live (the deployed bundle) or upload (a stored branch
-- copy). The first tick after the switch goes on adopts what is there (check_id NULL); every later version gets a
-- check. Insert-only.
CREATE TABLE IF NOT EXISTS compare_seen (
  universe_id TEXT NOT NULL,
  version     TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
  source      TEXT NOT NULL CHECK (source IN ('live', 'upload')),
  seen_at     TEXT NOT NULL,
  check_id    TEXT,
  PRIMARY KEY (universe_id, version, source)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS compare_seen_no_update BEFORE UPDATE ON compare_seen
BEGIN SELECT RAISE(ABORT, 'compare_seen is insert-only'); END;
CREATE TRIGGER IF NOT EXISTS compare_seen_no_delete BEFORE DELETE ON compare_seen
BEGIN SELECT RAISE(ABORT, 'compare_seen is insert-only'); END;

-- The live rubric version on the cron's last pass, one row per universe, rewritten whenever the live version changes
-- (a rollback to an earlier version included). A newly seen live version's check takes this as its base, and a change
-- of it that touches core or peers opens the 72-hour watch.
CREATE TABLE IF NOT EXISTS compare_live (
  universe_id TEXT PRIMARY KEY,
  version     TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 40),
  since       TEXT NOT NULL
) WITHOUT ROWID;

-- The noise figure of each golden item and ticker, built from repeated grades of one version (pass 1 against pass 2
-- in any check arm, and the two arms of a same-against-itself run): n repeat pairs, the sum and the largest of their
-- absolute differences, and the figure in force: the larger of 7 points and twice the mean difference. Rebuilt
-- whole by the cron after a check finishes (code is the golden item's code, stable across item edits).
CREATE TABLE IF NOT EXISTS item_noise (
  universe_id TEXT NOT NULL,
  code        TEXT NOT NULL,
  ticker      TEXT NOT NULL,
  n           INTEGER NOT NULL CHECK (n >= 0),
  sum_abs     INTEGER NOT NULL CHECK (sum_abs >= 0),
  max_abs     INTEGER NOT NULL CHECK (max_abs >= 0),
  noise       INTEGER NOT NULL CHECK (noise >= 0),
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (universe_id, code, ticker)
) WITHOUT ROWID;

-- The 72-hour (a shared-rule rubric version, class 4) and 48-hour (a grader-input switch, class 5) watches: each
-- company's daily For You entries and pins against its own previous 14 days.
CREATE TABLE IF NOT EXISTS compare_watches (
  id          TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80),
  universe_id TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('rubric', 'switch')),
  change      TEXT NOT NULL CHECK (length(change) BETWEEN 1 AND 80),
  hours       INTEGER NOT NULL CHECK (hours IN (48, 72)),
  check_id    TEXT,
  status      TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  started_at  TEXT NOT NULL,
  ends_at     TEXT NOT NULL,
  last_day    TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS compare_watches_open ON compare_watches(universe_id, status, ends_at);

-- Alerts: only red alerts are written (a check, a watch, the sentinel, a noise run whose red rules raised a false
-- red). The Tests page and the Today banner (step 6) read them; nothing here pushes. One per kind, ref, day and
-- ticker ('' when not per company). detail_json holds codes, tickers, counts and model ids only. Insert-only.
CREATE TABLE IF NOT EXISTS compare_alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('check', 'watch', 'sentinel', 'noise')),
  ref         TEXT NOT NULL,
  day         TEXT NOT NULL,
  ticker      TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL CHECK (json_valid(detail_json)),
  at          TEXT NOT NULL,
  UNIQUE (universe_id, kind, ref, day, ticker)
);
CREATE TRIGGER IF NOT EXISTS compare_alerts_no_update BEFORE UPDATE ON compare_alerts
BEGIN SELECT RAISE(ABORT, 'compare_alerts is insert-only'); END;
