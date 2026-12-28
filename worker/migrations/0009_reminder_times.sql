-- 1. A daily time shared by all examinations must produce reminders for EVERY examination:
--    uniqueness has to include the advertisement. Existing rows are copied across.
CREATE TABLE slot_reminders_new (
  id TEXT PRIMARY KEY, ad_id TEXT NOT NULL, user_id TEXT NOT NULL, slot_id TEXT NOT NULL,
  offset_days INTEGER NOT NULL, fire_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled',
  sent_at INTEGER, claimed_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, UNIQUE (ad_id, slot_id, offset_days)
);
INSERT INTO slot_reminders_new SELECT id, ad_id, user_id, slot_id, offset_days, fire_at, status, sent_at, claimed_at, attempts FROM slot_reminders;
DROP TABLE slot_reminders;
ALTER TABLE slot_reminders_new RENAME TO slot_reminders;
CREATE INDEX IF NOT EXISTS idx_slotrem_due ON slot_reminders (status, fire_at);

-- 2. Result date (optional) for the "Result Announced" category.
ALTER TABLE advertisements ADD COLUMN result_date TEXT;

-- 3. There is no default reminder time any more. A time the user had changed away from the old
--    automatic 09:00 was their own choice, so it is kept as one of their daily reminder times.
INSERT OR IGNORE INTO pref_times (id, user_id, time, enabled, created_at)
  SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(2)) || '-' || hex(randomblob(6))),
         user_id, default_time, 1, unixepoch() * 1000
    FROM user_preferences WHERE default_time <> '09:00';

-- 4. Remove not-yet-sent reminders that only existed because of the automatic time.
--    Sent history and per-reminder custom times are untouched.
DELETE FROM reminders WHERE status = 'scheduled' AND custom_time IS NULL;

-- 5. The automatic "repeat 4 hours later" is now off unless switched on; rebuild all schedules.
UPDATE user_preferences SET final_repeat = 0, updated_at = unixepoch() * 1000;
