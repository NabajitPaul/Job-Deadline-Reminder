export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  FIREBASE_PROJECT_ID: string;
  DAILY_EXTRACT_LIMIT?: string;
  /** Public address of the app, e.g. https://name.workers.dev (set in wrangler.toml). */
  APP_URL?: string;
  /** Secrets for Google Calendar sync (wrangler secret put). */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TOKEN_KEY?: string;
  /** Optional Cloudflare Workers AI binding (see wrangler.toml). */
  AI?: Ai;
  /** Test/dev only: override the Firebase public-key URL so tokens can be signed locally. */
  JWKS_URL?: string;
  /** Test/dev only: allow http://localhost push endpoints. Never set in production. */
  PUSH_ALLOW_LOCAL?: string;
}

export interface AdRow {
  id: string;
  user_id: string;
  org_id: number | null;
  title: string;
  ad_number: string | null;
  category: string;
  notification_url: string | null;
  application_url: string | null;
  url_key: string | null;
  notes: string | null;
  source: string;
  status: string;
  paused_until: number | null;
  reminders_synced_at: number;
  result_date: string | null;
  created_at: number;
  updated_at: number;
}

export interface PrefsRow {
  user_id: string;
  default_time: string;
  timezone: string;
  enabled_kinds: string;
  final_repeat: number;
  sound: string;
  vibrate: number;
  theme: string;
  paused_until: number | null;
  updated_at: number;
}
