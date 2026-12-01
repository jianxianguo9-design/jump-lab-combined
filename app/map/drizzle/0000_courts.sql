CREATE TABLE courts (
  id TEXT PRIMARY KEY NOT NULL,
  contributor TEXT NOT NULL,
  city TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  hoop TEXT NOT NULL,
  height INTEGER,
  method TEXT NOT NULL,
  access TEXT NOT NULL,
  notes TEXT NOT NULL,
  lat REAL,
  lng REAL,
  coords TEXT NOT NULL,
  photo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  approved_check TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE checks (
  id TEXT PRIMARY KEY NOT NULL,
  court_id TEXT NOT NULL REFERENCES courts(id),
  contributor TEXT NOT NULL,
  height INTEGER NOT NULL,
  notes TEXT NOT NULL,
  photo TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(court_id,contributor)
);
--> statement-breakpoint
CREATE INDEX courts_public ON courts(status, created_at);
--> statement-breakpoint
CREATE INDEX checks_for_court ON checks(court_id, status);
--> statement-breakpoint
CREATE TABLE daily_limits (bucket TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL);
