-- Daily reminder times that apply to every examination of a user (any number, any time).
CREATE TABLE IF NOT EXISTS pref_times (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, time TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, UNIQUE (user_id, time)
);
