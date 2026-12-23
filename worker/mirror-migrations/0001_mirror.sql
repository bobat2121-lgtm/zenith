-- A copy's own news database (bound as NEWS in a copy), filled by worker/src/feed-pull.js. It has the tables
-- zenith-core reads through NEWS, in news-monitor's column names, so the same reads work here unchanged.

-- Every row the copy was given. id is this copy's own arrival number and the ingest cursors count on it: it only ever
-- rises, and a stored row never changes or leaves. pool_id is the row's number in the pool.
CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pool_id INTEGER NOT NULL UNIQUE,
  source_key TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  published TEXT,
  category TEXT,
  first_seen TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 1,
  body TEXT,
  UNIQUE (source_key, url)
);
-- Ask looks an article and a site up by address, whatever the source. The table only grows, so without this index each
-- paste would read all of it.
CREATE INDEX idx_items_url ON items (url);
CREATE TRIGGER items_no_update BEFORE UPDATE ON items BEGIN SELECT RAISE(ABORT, 'mirror items are only ever added to'); END;
CREATE TRIGGER items_no_delete BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT, 'mirror items are only ever added to'); END;
-- A replacing insert removes the old row without firing the delete trigger, and would give the article a new id.
-- A row that collides with a stored one is skipped instead, whatever conflict word the statement uses.
CREATE TRIGGER items_no_replace BEFORE INSERT ON items
WHEN EXISTS (SELECT 1 FROM items WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM items WHERE pool_id = NEW.pool_id)
  OR EXISTS (SELECT 1 FROM items WHERE source_key = NEW.source_key AND url = NEW.url)
BEGIN SELECT RAISE(IGNORE); END;

-- The copy's sources as the feed last listed them. position: the highest pool id examined for the source.
-- first_poll_at: the source's true first poll, which ingest reads in place of the oldest first_seen.
CREATE TABLE mirror_sources (
  source_key TEXT PRIMARY KEY,
  position INTEGER NOT NULL DEFAULT 0,
  lane TEXT NOT NULL,
  status TEXT NOT NULL,
  start_at TEXT NOT NULL,
  subscribed_at TEXT NOT NULL,
  first_poll_at TEXT
);
-- feed_last_ok_at, feed_last_error, positions_at, sources_unknown (followed sources the build's catalog does not list),
-- feed_hold_since (while the feed says to wait).
CREATE TABLE mirror_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Whose mirror this is: one sealed row. A replacing insert would pass the update and delete triggers, so no insert is
-- taken once the row exists.
CREATE TABLE copy_identity (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  copy_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('core','mirror')),
  created_at TEXT NOT NULL
);
CREATE TRIGGER copy_identity_no_update BEFORE UPDATE ON copy_identity BEGIN SELECT RAISE(ABORT, 'copy_identity is sealed'); END;
CREATE TRIGGER copy_identity_no_delete BEFORE DELETE ON copy_identity BEGIN SELECT RAISE(ABORT, 'copy_identity is sealed'); END;
CREATE TRIGGER copy_identity_no_reinsert BEFORE INSERT ON copy_identity
WHEN EXISTS (SELECT 1 FROM copy_identity)
BEGIN SELECT RAISE(ABORT, 'copy_identity is sealed'); END;

-- Source health, as the feed gives it.
CREATE TABLE source_state (
  key TEXT PRIMARY KEY,
  last_polled TEXT,
  last_ok TEXT,
  last_attempt TEXT,
  next_poll_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

-- The other tables zenith-core reads through NEWS. They stay empty in a copy, so its pages show nothing rather than
-- fail.
CREATE TABLE ops_alerts (
  source_key TEXT NOT NULL,
  rule TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT,
  notified_at TEXT,
  detail TEXT,
  acknowledged_at TEXT,
  snoozed_until TEXT,
  recovering_since TEXT,
  verified_at TEXT,
  baseline_raw INTEGER,
  incident_of TEXT,
  outage_from TEXT,
  good_polls INTEGER,
  last_poll_at TEXT,
  requeued_at TEXT,
  requeue_detail TEXT,
  closed_reason TEXT,
  PRIMARY KEY (source_key, rule)
);
CREATE TABLE universe_managed_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision_seq INTEGER NOT NULL,
  revision_id TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE universe_managed_health (
  key TEXT PRIMARY KEY,
  config_hash TEXT NOT NULL,
  last_attempt TEXT,
  last_ok TEXT,
  last_error TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  next_poll_at TEXT,
  last_article TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  etag TEXT,
  last_modified TEXT,
  seeded INTEGER NOT NULL DEFAULT 0,
  last_check_json TEXT
);
CREATE TABLE series_points (
  series TEXT NOT NULL,
  subject TEXT NOT NULL,
  period TEXT NOT NULL,
  value REAL NOT NULL,
  source_key TEXT NOT NULL,
  ticker TEXT,
  label TEXT,
  record_url TEXT,
  record_id TEXT,
  observed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (series, subject, period)
);
CREATE TABLE item_matches (
  source_key TEXT NOT NULL,
  record_id TEXT NOT NULL,
  ticker TEXT,
  matched INTEGER NOT NULL,
  basis TEXT,
  reason TEXT,
  label TEXT,
  first_seen TEXT NOT NULL,
  PRIMARY KEY (source_key, record_id)
);
CREATE TABLE register_state (
  source_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_key, subject, field)
);
CREATE TABLE site_structure_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_key TEXT NOT NULL,
  domain TEXT NOT NULL,
  change_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detected_at TEXT NOT NULL,
  flushed_at TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  detail TEXT
);
CREATE TABLE source_diagnostics (
  key TEXT PRIMARY KEY,
  polled_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  error TEXT,
  raw_count INTEGER,
  kept_count INTEGER,
  excluded_reasons TEXT,
  requests INTEGER,
  request_url TEXT,
  final_url TEXT,
  request_host TEXT,
  final_host TEXT,
  status INTEGER,
  content_type TEXT,
  not_modified INTEGER,
  html_feed INTEGER,
  redirected_host INTEGER,
  last_full_at TEXT,
  all_excluded_since TEXT,
  probe_verdict TEXT,
  probe_bytes INTEGER,
  probe_detail TEXT,
  detail TEXT
);
CREATE TABLE edgar_latest_matches (
  accession TEXT NOT NULL,
  source_key TEXT NOT NULL,
  cik TEXT,
  form TEXT,
  accepted_at TEXT,
  requested_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  resolved_at TEXT,
  outcome TEXT,
  latency_ms INTEGER,
  PRIMARY KEY (accession, source_key)
);
