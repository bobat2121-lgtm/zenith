-- whole_at: since when the copy takes every article of the source, whatever words its list has. Such a copy keeps its
-- own words and tests them itself, so a later, wider word still finds what the source brought before. NULL: the words in
-- terms_json, if any, decide here. A row with whole_at has no terms_json.
ALTER TABLE subscriptions ADD COLUMN whole_at TEXT;
-- The words in force when whole_at was set over them, so that a copy whose answer got lost still learns them.
ALTER TABLE subscriptions ADD COLUMN terms_before TEXT;

-- The key a request was answered with. It can be the key of another source that reads the same thing.
ALTER TABLE proposals ADD COLUMN source_key TEXT;
