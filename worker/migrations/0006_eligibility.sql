ALTER TABLE jobs ADD COLUMN requirements TEXT;
CREATE TABLE IF NOT EXISTS user_quals (
  user_id TEXT PRIMARY KEY, level INTEGER, status TEXT, degree TEXT, branch TEXT, grad_year INTEGER, exp_years REAL, dob TEXT, other TEXT, updated_at INTEGER NOT NULL
);
