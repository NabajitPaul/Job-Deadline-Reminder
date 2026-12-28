-- Smart Job Reminder: D1 (SQLite) schema.
-- Access control: every row carries user_id and every API query is scoped by the
-- verified Firebase uid, so one user can never read or modify another user's data.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,                 -- Firebase uid
  email TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  default_time TEXT NOT NULL DEFAULT '09:00' CHECK (default_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  enabled_kinds TEXT NOT NULL DEFAULT '["d10","d7","d5","d3","d2","d1","d0"]',
  final_repeat INTEGER NOT NULL DEFAULT 1 CHECK (final_repeat IN (0,1)),
  sound TEXT NOT NULL DEFAULT 'default' CHECK (sound IN ('default','silent')),
  vibrate INTEGER NOT NULL DEFAULT 1 CHECK (vibrate IN (0,1)),
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light','dark','system')),
  paused_until INTEGER,                -- epoch ms; global pause of all reminders
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS organisations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  UNIQUE (user_id, name_key)
);

CREATE TABLE IF NOT EXISTS advertisements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id INTEGER REFERENCES organisations(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  ad_number TEXT,
  category TEXT NOT NULL DEFAULT 'govt_job'
    CHECK (category IN ('govt_job','ssc','upsc','railway','banking','psu','state','defence','other_exam')),
  notification_url TEXT,
  application_url TEXT,
  url_key TEXT,                        -- normalised source URL, used for duplicate detection
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('share','url','manual')),
  status TEXT NOT NULL DEFAULT 'not_applied'
    CHECK (status IN ('not_applied','in_progress','applied','payment_pending','completed','not_interested')),
  paused_until INTEGER,                -- epoch ms; temporary pause for this advertisement
  reminders_synced_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, url_key)            -- NULLs are distinct, so manual entries are unaffected
);
CREATE INDEX IF NOT EXISTS idx_ads_user_created ON advertisements(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ads_sync ON advertisements(reminders_synced_at);

CREATE TABLE IF NOT EXISTS deadlines (
  id TEXT PRIMARY KEY,
  ad_id TEXT NOT NULL REFERENCES advertisements(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN
    ('app_start','app_end','fee_payment','correction','exam','admit_card','doc_verification','other')),
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  time TEXT CHECK (time IS NULL OR time GLOB '[0-2][0-9]:[0-5][0-9]'),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  source_text TEXT,
  verified INTEGER NOT NULL DEFAULT 1,
  UNIQUE (ad_id, type, date)
);
CREATE INDEX IF NOT EXISTS idx_deadlines_ad ON deadlines(ad_id);
-- at most one primary (application last date) per advertisement
CREATE UNIQUE INDEX IF NOT EXISTS idx_deadlines_primary ON deadlines(ad_id) WHERE is_primary = 1;

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  ad_id TEXT NOT NULL REFERENCES advertisements(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('d10','d7','d5','d3','d2','d1','d0','d0r')),
  offset_days INTEGER NOT NULL,
  fire_at INTEGER NOT NULL,            -- epoch ms (UTC)
  custom_time TEXT,                    -- HH:MM override chosen by the user
  enabled_override INTEGER,            -- NULL = follow preferences, 0/1 = user choice
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled','sending','sent','skipped','cancelled','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  sent_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (ad_id, kind)                 -- duplicate reminders are impossible
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, fire_at);
CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_id, fire_at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ad_id TEXT,                          -- kept even if the advertisement is deleted (history)
  reminder_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT,
  delivery TEXT NOT NULL CHECK (delivery IN ('delivered','no_device','failed','test')),
  device_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_success_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS usage (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  extracts INTEGER NOT NULL DEFAULT 0,
  tests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
