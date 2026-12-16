-- zenith-ops-db: which Zenith is watched, what is wrong with each, and the notices sent. Counts, times and fixed words only.

-- One switch for each Zenith ("main" or a copy's id). off: nothing is judged. dry: judged and logged, nothing sent.
-- on: told. No row means dry. Changing one needs no deploy.
CREATE TABLE ops_targets (
  target TEXT PRIMARY KEY CHECK (target = 'main' OR target GLOB 'a[0-9][0-9]'),
  mode TEXT NOT NULL CHECK (mode IN ('off','dry','on'))
);

-- The state of each alarm (ops/src/rules.js). reader: whose phone it is for, the owner's or the copy's own analyst's.
CREATE TABLE ops_alarms (
  target TEXT NOT NULL,
  kind TEXT NOT NULL,
  reader TEXT NOT NULL CHECK (reader IN ('owner','analyst')),
  open INTEGER NOT NULL DEFAULT 0 CHECK (open IN (0,1)),
  opened_at INTEGER,
  closed_at INTEGER,
  n INTEGER,
  minutes INTEGER,
  good INTEGER NOT NULL DEFAULT 0,
  bad INTEGER NOT NULL DEFAULT 0,
  opens INTEGER NOT NULL DEFAULT 0,
  told INTEGER NOT NULL DEFAULT 0 CHECK (told IN (0,1)),
  sends INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER,
  sent_n INTEGER,
  PRIMARY KEY (target, kind, reader)
);

-- Since when a list of a Zenith has been seen waiting to be graded (ops/src/rules.js seenWaiting). No row: nothing waits.
CREATE TABLE ops_waits (
  target TEXT NOT NULL,
  list TEXT NOT NULL CHECK (list IN ('coverage','aux')),
  since INTEGER NOT NULL,
  PRIMARY KEY (target, list)
);

-- One row for each try to send. Its number is the notice's id on the receiving Zenith, where one number is sent once, so
-- it must never be used twice, not even by a database made anew: the numbers start at the minute this file was applied.
CREATE TABLE ops_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  receiver TEXT NOT NULL,
  lines INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('trying','sent','push_off','no_device','failed'))
);
INSERT INTO ops_notices (id, at, receiver, lines, result) VALUES (CAST(strftime('%s','now') AS INTEGER) / 60, strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'none', 0, 'failed');
