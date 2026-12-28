-- Own alarms: a notification the user schedules for an exact date and time. Several per day are allowed.
CREATE TABLE IF NOT EXISTS alarms (
  id TEXT PRIMARY KEY, ad_id TEXT NOT NULL, user_id TEXT NOT NULL, fire_at INTEGER NOT NULL, label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'scheduled', sent_at INTEGER, claimed_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, UNIQUE (ad_id, fire_at)
);
CREATE INDEX IF NOT EXISTS idx_alarms_due ON alarms (status, enabled, fire_at);
CREATE INDEX IF NOT EXISTS idx_alarms_user ON alarms (user_id, ad_id);
