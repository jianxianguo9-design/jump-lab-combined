ALTER TABLE courts ADD COLUMN repair_report_id TEXT;
--> statement-breakpoint
CREATE TABLE court_visits (
  court_id TEXT NOT NULL REFERENCES courts(id),
  contributor TEXT NOT NULL,
  visit_day TEXT NOT NULL,
  day_kind TEXT NOT NULL CHECK (day_kind IN ('weekday', 'weekend')),
  period TEXT NOT NULL CHECK (period IN ('morning', 'afternoon', 'evening')),
  crowd TEXT NOT NULL CHECK (crowd IN ('quiet', 'rotation', 'busy')),
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (court_id, contributor, visit_day, period)
);
--> statement-breakpoint
CREATE INDEX court_visits_recent ON court_visits(court_id, observed_at DESC);
--> statement-breakpoint
CREATE TABLE repair_reports (
  id TEXT PRIMARY KEY NOT NULL,
  court_id TEXT NOT NULL REFERENCES courts(id),
  contributor TEXT NOT NULL,
  case_id TEXT REFERENCES repair_reports(id),
  kind TEXT NOT NULL CHECK (kind IN ('damage', 'repair')),
  notes TEXT NOT NULL,
  evidence TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
  acceptance_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT
);
--> statement-breakpoint
CREATE INDEX repair_reports_queue ON repair_reports(status, created_at);
--> statement-breakpoint
CREATE INDEX repair_reports_by_court ON repair_reports(court_id, status, kind);
