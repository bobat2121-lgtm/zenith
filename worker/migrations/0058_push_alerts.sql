-- Phone alerts (web push), four categories chosen per device: Coverage For You, Coverage Latest, Auxiliary For You and
-- Auxiliary Latest (push-rules.js CATEGORIES). Additive only; every table stays empty while PUSH_ENABLED and the VAPID_*
-- secrets are unset (push-routes.js pushOn, push.js pushReady).
-- 0024's push_events and push_sends (the old Lead-only rule) are no longer written; they stay in place, empty.
-- push_subs.actor (0024) now holds 'user:<principal id>' (portal-auth.js principalFor) for a portal sign-in, through
-- Cloudflare Access or a session alike, so one person's devices keep their choices whichever way they signed in.
-- No endpoint, key or item text is ever logged; payload holds the notification text and is never logged either.
--   push_prefs        one row per device (push_subs.id) and choice: the four categories, and show_score (the score in a
--                     For You title, on unless the device turns it off). A missing row reads as the default.
--   push_alerts       one decision per item and category (item-level, shared by every device); the row is the claim
--                     that makes an item alert at most once per category. lease: the run sending it now.
--   push_alert_sends  one row per (alert, device); the row is the send claim, so a device gets an alert once.
--   push_watch        candidate items to ask the feed about (an arrival, a release or a grade), until until_at.
-- The category columns carry no CHECK list: the code checks them (push-routes.js PREF_KEYS and CATEGORY_KEYS), so a
-- later choice needs no table rebuild.
CREATE TABLE IF NOT EXISTS push_prefs (
  sub_id INTEGER NOT NULL,                        -- push_subs.id
  universe_id TEXT NOT NULL DEFAULT 'u1',
  category TEXT NOT NULL,                         -- a PREF_KEYS key (push-routes.js)
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (sub_id, category)
);
CREATE TABLE IF NOT EXISTS push_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL DEFAULT 'u1',
  category TEXT NOT NULL,                         -- a CATEGORY_KEYS key (push-routes.js)
  item_id INTEGER NOT NULL,                       -- items.id (coverage_*) or aux_items.id (aux_*)
  status TEXT NOT NULL CHECK (status IN ('pending','partial','sent','failed','none','held','folded','stale')),
  grade_id INTEGER, score INTEGER, band TEXT,     -- For You: the card's grade when it was decided
  story_ids TEXT,                                 -- JSON array: the other items of its story on the card (one alert per story)
  story_of INTEGER,                               -- folded: the alert (push_alerts.id) that already covers this story
  payload TEXT,                                   -- the notification JSON (at most 512 bytes), never logged
  payload_score TEXT,                             -- For You: the same with the score, for a device with show_score on
  attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT, lease TEXT,
  created_at TEXT NOT NULL, sent_at TEXT,
  UNIQUE (universe_id, category, item_id)
);
CREATE INDEX IF NOT EXISTS push_alerts_due ON push_alerts(status, next_at) WHERE status IN ('pending','partial');
CREATE INDEX IF NOT EXISTS push_alerts_day ON push_alerts(created_at);
CREATE TABLE IF NOT EXISTS push_alert_sends (
  alert_id INTEGER NOT NULL, sub_id INTEGER NOT NULL,
  status INTEGER,                                 -- HTTP status; NULL while claimed; 0 network or timeout; -1 refused endpoint; -2 held
  attempts INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL,
  held TEXT,                                      -- 'guard': the daily runaway guard held it (never sent, never retried)
  PRIMARY KEY (alert_id, sub_id)
);
CREATE INDEX IF NOT EXISTS push_alert_sends_at ON push_alert_sends(at);
CREATE TABLE IF NOT EXISTS push_watch (
  universe_id TEXT NOT NULL DEFAULT 'u1',
  category TEXT NOT NULL,                         -- a CATEGORY_KEYS key (push-routes.js)
  item_id INTEGER NOT NULL,
  until_at TEXT NOT NULL, added_at TEXT NOT NULL,
  PRIMARY KEY (universe_id, category, item_id)
);
CREATE INDEX IF NOT EXISTS push_watch_until ON push_watch(until_at);
