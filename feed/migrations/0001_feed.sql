-- zenith-feed-db: which copy may read which source, from when, and what each copy has asked for.
-- A copy proves itself with a token; only the token's SHA-256 is stored here.
CREATE TABLE feed_copies (
  copy_id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','off')),
  created_at TEXT NOT NULL
);

-- start_at: the oldest article date a copy gets. subscribed_at: when the copy began to follow the source;
-- for one it asked for, start_at when that is earlier.
-- terms_json: a JSON list of words, any one of which lets a row through (src/terms.js), or NULL for everything.
-- polls_per_hour: the polls an hour of the lane, for counting. Nothing is limited by it.
CREATE TABLE subscriptions (
  copy_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  lane TEXT NOT NULL,
  start_at TEXT NOT NULL,
  subscribed_at TEXT NOT NULL,
  terms_json TEXT,
  polls_per_hour REAL NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('onboarding','ask')),
  status TEXT NOT NULL CHECK (status IN ('trial','active','paused','removed')),
  PRIMARY KEY (copy_id, source_key)
);

-- One row per request a copy made for a new source, so a repeated request gets the same answer.
CREATE TABLE proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  copy_id TEXT NOT NULL,
  request_id INTEGER NOT NULL,
  source_json TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (copy_id, request_id)
);
