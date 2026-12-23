-- 0063: sources that a private copy added by itself, beside the ones its build lists. Additive only: four new tables. Code
-- that does not know them runs unchanged. The first three stay empty in the main Zenith; ask_tested holds rows only where
-- ASK_EXTEND is on.

-- One row per added source. It stands in for the entry a built-in list would have (worker/src/source-lists.js).
-- source_key is the key the feed answered with. state: paused until the feed is told to start, then live, then stopped.
CREATE TABLE added_sources (
  source_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  host TEXT,
  adapter TEXT NOT NULL CHECK (adapter IN ('rss','wp_json','html','edgar')),
  lane TEXT NOT NULL CHECK (lane IN ('aux_public','aux_fast','program')),
  about_json TEXT,        -- the companies it was added for: shown, never used to place a row
  entity TEXT NOT NULL,
  status_label TEXT NOT NULL CHECK (status_label IN ('media','public','private','program')),
  official INTEGER NOT NULL DEFAULT 0 CHECK (official IN (0,1)),
  title_only INTEGER NOT NULL DEFAULT 0 CHECK (title_only IN (0,1)),
  posts_a_day REAL,
  state TEXT NOT NULL DEFAULT 'paused' CHECK (state IN ('paused','live','stopped')),
  first_n INTEGER,        -- how many addresses its first poll held
  tested_request INTEGER, -- the ask_tested row it was chosen from: what stood there when the request was sent
  tested_n INTEGER,
  added_at TEXT NOT NULL,
  live_at TEXT,
  stopped_at TEXT
);

-- Which requests want a source. Request 0 is the copy's own list. A live holder without a live word takes everything.
CREATE TABLE source_holders (
  source_key TEXT NOT NULL,
  request_id INTEGER NOT NULL,
  released_at TEXT,
  PRIMARY KEY (source_key, request_id)
);

-- The words a holder asked for. One that is in the article is enough.
CREATE TABLE ask_words (
  source_key TEXT NOT NULL,
  word TEXT NOT NULL,
  request_id INTEGER NOT NULL,
  removed_at TEXT,
  PRIMARY KEY (source_key, word, request_id)
);

-- What one test-read of one place found, one row per place because a row holds at most 2 MB. ask-find.js keeps each far below.
CREATE TABLE ask_tested (
  request_id INTEGER NOT NULL,
  n INTEGER NOT NULL,
  source_json TEXT NOT NULL, -- the place, and the article's address it was found from
  result TEXT NOT NULL CHECK (result IN ('ok','failed','wait')),
  reason TEXT,            -- one fixed word: why it failed, or what it waits for
  tries INTEGER NOT NULL DEFAULT 0,
  has_article INTEGER CHECK (has_article IN (0,1)), -- whether the article that was sent stands there
  posts_a_day REAL,
  title_only INTEGER CHECK (title_only IN (0,1)),
  words_json TEXT,        -- each word with how many of the posts hold it
  headlines_json TEXT,
  items_json TEXT,        -- the posts with their text; emptied when the request is cancelled. A search that ends at ready keeps them
  addresses_json TEXT,    -- every address the first good read held; a very long one as its hash (story.js shortAddress)
  tested_at TEXT,
  next_at TEXT,
  PRIMARY KEY (request_id, n)
);
