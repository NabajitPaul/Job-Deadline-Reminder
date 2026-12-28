CREATE TABLE IF NOT EXISTS google_tokens (user_id TEXT PRIMARY KEY, refresh_enc TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', connected_at INTEGER NOT NULL, last_sync_at INTEGER, last_error TEXT);
CREATE TABLE IF NOT EXISTS gcal_events (user_id TEXT NOT NULL, key TEXT NOT NULL, event_id TEXT NOT NULL, h TEXT NOT NULL, PRIMARY KEY (user_id, key));
CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
