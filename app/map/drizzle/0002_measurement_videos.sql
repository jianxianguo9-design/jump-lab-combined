ALTER TABLE courts ADD COLUMN approved_measurement TEXT;
--> statement-breakpoint
CREATE TABLE measurements (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  court_id TEXT NOT NULL REFERENCES courts(id),
  contributor TEXT NOT NULL,
  height INTEGER NOT NULL CHECK (height BETWEEN 100 AND 304),
  video TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT
);
--> statement-breakpoint
CREATE INDEX measurements_latest ON measurements(court_id, sequence DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX measurements_one_pending ON measurements(court_id) WHERE status='pending';
--> statement-breakpoint
CREATE INDEX measurements_review_queue ON measurements(status, sequence);
