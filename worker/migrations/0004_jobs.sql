CREATE TABLE IF NOT EXISTS job_sources (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER, last_status TEXT, last_error TEXT, last_new INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, organisation TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'unknown', state TEXT, source_id TEXT NOT NULL, source_url TEXT NOT NULL,
  notification_url TEXT, application_url TEXT, last_date TEXT, last_time TEXT, start_date TEXT, exam_date TEXT,
  vacancies INTEGER, notes TEXT, published_at INTEGER NOT NULL, first_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_level ON jobs (level, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_last ON jobs (last_date);
CREATE TABLE IF NOT EXISTS job_seen (url TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS job_bookmarks (user_id TEXT NOT NULL, job_id TEXT NOT NULL, PRIMARY KEY (user_id, job_id));
INSERT OR IGNORE INTO job_sources (id, name, base_url) VALUES
 ('assamcareer', 'assamcareer.com', 'https://assamcareer.com'), ('jobassam', 'jobassam.in', 'https://jobassam.in'),
 ('assam20govt', 'assam.20govt.com', 'https://assam.20govt.com'), ('thejobinassam', 'thejobinassam.in', 'https://thejobinassam.in'),
 ('sahisarkarijobs', 'sahisarkarijobs.in', 'https://sahisarkarijobs.in'), ('freejobalert', 'freejobalert.com', 'https://freejobalert.com'),
 ('indgovtjobs', 'indgovtjobs.in', 'https://indgovtjobs.in'), ('govtjobsalert', 'govtjobsalert.in', 'https://govtjobsalert.in');
