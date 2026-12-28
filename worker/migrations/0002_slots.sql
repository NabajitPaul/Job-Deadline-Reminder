-- Extra reminder times per examination (several per day), plus the reminders generated from them.
CREATE TABLE IF NOT EXISTS slot_times (
  id TEXT PRIMARY KEY, ad_id TEXT NOT NULL, user_id TEXT NOT NULL, time TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, UNIQUE (ad_id, time)
);
CREATE TABLE IF NOT EXISTS slot_reminders (
  id TEXT PRIMARY KEY, ad_id TEXT NOT NULL, user_id TEXT NOT NULL, slot_id TEXT NOT NULL,
  offset_days INTEGER NOT NULL, fire_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled',
  sent_at INTEGER, claimed_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, UNIQUE (slot_id, offset_days)
);
CREATE INDEX IF NOT EXISTS idx_slotrem_due ON slot_reminders (status, fire_at);
CREATE INDEX IF NOT EXISTS idx_slottimes_ad ON slot_times (ad_id);
