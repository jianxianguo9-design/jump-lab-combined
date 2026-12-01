ALTER TABLE courts ADD COLUMN admin_verified_height INTEGER CHECK (admin_verified_height BETWEEN 100 AND 304);
--> statement-breakpoint
ALTER TABLE courts ADD COLUMN admin_verification_note TEXT;
--> statement-breakpoint
ALTER TABLE courts ADD COLUMN admin_verified_by TEXT;
--> statement-breakpoint
ALTER TABLE courts ADD COLUMN admin_verified_at TEXT;
