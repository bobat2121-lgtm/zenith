-- What may be filed of the mails to one address, one row an address: src/rules.js has the form of rule (JSON). Written by
-- scripts/copy/mail-lists.mjs from the private register, never by hand. An address without a row: its mails are kept.
CREATE TABLE rules (address TEXT PRIMARY KEY, rule TEXT NOT NULL, updated_at TEXT NOT NULL) WITHOUT ROWID;
