CREATE TABLE accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE account_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX account_sessions_expiry ON account_sessions(expires_at);
--> statement-breakpoint
CREATE TABLE phone_codes (
  phone_key TEXT PRIMARY KEY NOT NULL,
  challenge TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_by TEXT
);
--> statement-breakpoint
CREATE TABLE phone_send_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL,
  sent_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE legacy_account_claims (
  legacy_contributor TEXT PRIMARY KEY NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  claimed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX legacy_claims_account ON legacy_account_claims(account_id);
--> statement-breakpoint
CREATE INDEX courts_contributor ON courts(contributor,created_at);
--> statement-breakpoint
CREATE INDEX checks_contributor ON checks(contributor,created_at);
--> statement-breakpoint
ALTER TABLE courts ADD COLUMN duplicate_of TEXT;
--> statement-breakpoint
ALTER TABLE courts ADD COLUMN verified_at TEXT;
