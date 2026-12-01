ALTER TABLE accounts ADD COLUMN phone_tail TEXT
  CHECK (phone_tail IS NULL OR phone_tail GLOB '[0-9][0-9][0-9][0-9]');
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN leaderboard_visible INTEGER NOT NULL DEFAULT 0
  CHECK (leaderboard_visible IN (0, 1));
