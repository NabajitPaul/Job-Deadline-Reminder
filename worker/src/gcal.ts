// Automatic Google Calendar sync. The server keeps one calendar event per upcoming reminder, alarm and deadline.
// It reconciles (create / update / delete) every 2 minutes, so changes in the app reach the calendar without any manual step.
import type { Env } from './types';
import { HttpError, json, sha256Hex } from './util';
import { getPrefs } from './sync';

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const ACTIVE = "('not_applied','in_progress','payment_pending')";
const DAY = 86_400_000;
export const gcalConfigured = (env: Env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.TOKEN_KEY && env.APP_URL);
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aes = async (env: Env) => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.TOKEN_KEY!)), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(env: Env, text: string) { const iv = crypto.getRandomValues(new Uint8Array(12)); return `${b64(iv)}.${b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(env), new TextEncoder().encode(text))))}`; }
async function unseal(env: Env, s: string) { const [iv, ct] = s.split('.'); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aes(env), unb64(ct))); }

/** Signed-in routes: status, start (returns the Google consent URL), disconnect. */
export async function handleGoogle(env: Env, uid: string, path: string, method: string, now: number): Promise<Response | null> {
  if (!path.startsWith('/api/google/')) return null;
  if (path === '/api/google/status' && method === 'GET') {
    const t = await env.DB.prepare('SELECT status, last_sync_at, last_error FROM google_tokens WHERE user_id = ?').bind(uid).first<{ status: string; last_sync_at: number | null; last_error: string | null }>();
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM gcal_events WHERE user_id = ?').bind(uid).first<{ n: number }>();
    return json({ configured: gcalConfigured(env), connected: !!t && t.status !== 'disconnecting', status: t?.status ?? null, events: n?.n ?? 0, lastSyncAt: t?.last_sync_at ?? null, error: t?.last_error ?? null });
  }
  if (path === '/api/google/start' && method === 'POST') {
    if (!gcalConfigured(env)) throw new HttpError(400, 'not_configured', 'Google Calendar is not set up on the server yet.');
    await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(now).run();
    const state = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare('INSERT INTO oauth_states (state, user_id, expires_at) VALUES (?, ?, ?)').bind(state, uid, now + 600_000).run();
    const p = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: `${env.APP_URL}/api/google/callback`, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state });
    return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${p}` });
  }
  if (path === '/api/google/disconnect' && method === 'POST') {
    await env.DB.prepare("UPDATE google_tokens SET status = 'disconnecting' WHERE user_id = ?").bind(uid).run();
    return json({ ok: true }); // the next sync removes the events it created, then forgets the connection
  }
  throw new HttpError(404, 'not_found', 'Not found.');
}

/** Google redirects the browser here after consent (no app login header is possible), so the one-time state links it to the user. */
export async function googleCallback(req: Request, env: Env): Promise<Response> {
  const u = new URL(req.url); const back = (q: string) => Response.redirect(`${env.APP_URL}/settings?google=${q}`, 302);
  const code = u.searchParams.get('code'), state = u.searchParams.get('state');
  if (!gcalConfigured(env) || u.searchParams.get('error') || !code || !state) return back('denied');
  const st = await env.DB.prepare('SELECT user_id, expires_at FROM oauth_states WHERE state = ?').bind(state).first<{ user_id: string; expires_at: number }>();
  await env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
  if (!st || st.expires_at < Date.now()) return back('expired');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, redirect_uri: `${env.APP_URL}/api/google/callback`, grant_type: 'authorization_code' }) });
  const t = (await r.json().catch(() => ({}))) as { refresh_token?: string; access_token?: string; scope?: string };
  if (!r.ok || !t.refresh_token || !t.access_token) return back('failed');
  if (t.scope && !t.scope.split(' ').includes(SCOPE)) return back('noscope'); // the calendar box was left unticked
  // Only report "Connected" after Google Calendar has actually answered.
  const probe = await fetch(`${API}?maxResults=1`, { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(8000) });
  if (!probe.ok) return back(probe.status === 403 ? 'apioff' : 'failed');
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO google_tokens (user_id, refresh_enc, status, connected_at) VALUES (?, ?, 'active', ?)
    ON CONFLICT(user_id) DO UPDATE SET refresh_enc = excluded.refresh_enc, status = 'active', last_error = NULL, connected_at = excluded.connected_at`).bind(st.user_id, await seal(env, t.refresh_token), now).run();
  await env.DB.prepare("UPDATE gcal_events SET h = '' WHERE user_id = ?").bind(st.user_id).run(); // re-check every event after reconnecting
  return back('connected');
}

interface Want { summary: string; description: string; allDay?: string; startMs?: number; color: string }

interface DeadlineRow { ad_id: string; title: string; organisation: string | null; ad_number: string | null; application_url: string | null; date: string; time: string | null; exam: string | null }
const DEADLINE_SQL = `SELECT a.id AS ad_id, a.title, o.name AS organisation, a.ad_number, a.application_url, d.date, d.time,
    (SELECT MIN(date) FROM deadlines x WHERE x.ad_id = a.id AND x.type = 'exam') AS exam
  FROM deadlines d JOIN advertisements a ON a.id = d.ad_id LEFT JOIN organisations o ON o.id = a.org_id
  WHERE d.is_primary = 1 AND a.status IN ${ACTIVE}`;

function deadlineWant(env: Env, r: DeadlineRow): Want {
  const lines = [
    `Job / examination: ${r.title}`,
    r.organisation && `Organisation: ${r.organisation}`,
    r.ad_number && `Advertisement no.: ${r.ad_number}`,
    `Last date to apply: ${r.date}${r.time ? `, ${r.time} IST` : ''}`,
    r.exam && `Examination date: ${r.exam}`,
    r.application_url && `Apply: ${r.application_url}`,
    `Open in Job Reminder: ${env.APP_URL}/ads/${r.ad_id}`,
  ];
  return { summary: `Last Date \u2013 ${r.title}`, description: lines.filter(Boolean).join('\n'), allDay: r.date, color: '11' };
}

/** Changes whenever the event must be rewritten. The version marker rewrites events made by older releases. */
const fingerprint = (w: Want) => JSON.stringify(['v2', w.summary, w.startMs, w.allDay, w.description]);
const when = (n: number) => (n === 0 ? '\u{1F6A8} LAST DAY to apply' : `\u23F0 ${n} day${n === 1 ? '' : 's'} left`);
const hue = (n: number) => (n <= 0 ? '11' : n <= 3 ? '6' : '5');

async function desired(env: Env, uid: string, now: number): Promise<Map<string, Want>> {
  const out = new Map<string, Want>(); const hz = now + 45 * DAY; const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const desc = (id: string, apply: string | null) => `Open in Job Reminder: ${env.APP_URL}/ads/${id}${apply ? `\nApply: ${apply}` : ''}`;
  type R = { id: string; kind?: string; offset_days?: number; fire_at: number; label?: string | null; ad_id: string; title: string; application_url: string | null };
  const [rem, slots, alarms, dls] = await Promise.all([
    env.DB.prepare(`SELECT r.id, r.kind, r.fire_at, a.id AS ad_id, a.title, a.application_url FROM reminders r JOIN advertisements a ON a.id = r.ad_id WHERE r.user_id = ? AND r.status IN ('scheduled','sending','sent') AND r.enabled = 1 AND r.fire_at > ? AND r.fire_at <= ? AND a.status IN ${ACTIVE} LIMIT 80`).bind(uid, now - DAY, hz).all<R>(),
    env.DB.prepare(`SELECT s.id, s.offset_days, s.fire_at, a.id AS ad_id, a.title, a.application_url FROM slot_reminders s JOIN advertisements a ON a.id = s.ad_id WHERE s.user_id = ? AND s.status IN ('scheduled','sending','sent') AND s.fire_at > ? AND s.fire_at <= ? AND a.status IN ${ACTIVE} LIMIT 200`).bind(uid, now - DAY, hz).all<R>(),
    env.DB.prepare(`SELECT al.id, al.fire_at, al.label, a.id AS ad_id, a.title, a.application_url FROM alarms al JOIN advertisements a ON a.id = al.ad_id WHERE al.user_id = ? AND al.status IN ('scheduled','sending','sent') AND al.enabled = 1 AND al.fire_at > ? AND al.fire_at <= ? AND a.status IN ${ACTIVE} LIMIT 40`).bind(uid, now - DAY, hz).all<R>(),
    env.DB.prepare(`${DEADLINE_SQL} AND d.user_id = ? AND d.date >= ? ORDER BY (d.date < ?), d.date LIMIT 500`).bind(uid, iso(now - 365 * DAY), iso(now - DAY)).all<DeadlineRow>(),
  ]);
  // Deadline events first: they are the most important if a run reaches its change limit.
  for (const r of dls.results) out.set(`d:${r.ad_id}`, deadlineWant(env, r));
  for (const r of rem.results) { const n = Number(/^d(\d+)/.exec(r.kind ?? '')?.[1] ?? 0); out.set(`r:${r.id}`, { summary: `${when(n)}: ${r.title}`, description: desc(r.ad_id, r.application_url), startMs: r.fire_at, color: hue(n) }); }
  for (const r of slots.results) out.set(`s:${r.id}`, { summary: `${when(r.offset_days ?? 0)}: ${r.title}`, description: desc(r.ad_id, r.application_url), startMs: r.fire_at, color: hue(r.offset_days ?? 0) });
  for (const r of alarms.results) out.set(`a:${r.id}`, { summary: `\u{1F514} Alarm: ${r.title}${r.label ? ` \u2014 ${r.label}` : ''}`, description: desc(r.ad_id, r.application_url), startMs: r.fire_at, color: '9' });
  return out;
}

function body(key: string, w: Want, tz: string) {
  const base = { summary: w.summary, description: w.description, colorId: w.color, status: 'confirmed' };
  if (w.allDay) { const nx = new Date(Date.parse(`${w.allDay}T00:00:00Z`) + DAY).toISOString().slice(0, 10); return { ...base, start: { date: w.allDay }, end: { date: nx }, reminders: { useDefault: true }, extendedProperties: { private: { jrKey: key } } }; }
  return { ...base, start: { dateTime: new Date(w.startMs!).toISOString(), timeZone: tz }, end: { dateTime: new Date(w.startMs! + 600_000).toISOString(), timeZone: tz },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] }, extendedProperties: { private: { jrKey: key } } };
}
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const call = (m: string, token: string, id = '', b?: unknown) => fetch(`${API}${id ? `/${id}` : ''}`, { method: m, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined, signal: AbortSignal.timeout(8000) });

/** What the calendar holds for one advertisement's last date, for the detail screen. */
export async function calendarState(env: Env, uid: string, adId: string): Promise<'not_connected' | 'synced' | 'pending' | 'error' | 'none'> {
  const t = await env.DB.prepare('SELECT status, last_error FROM google_tokens WHERE user_id = ?').bind(uid).first<{ status: string; last_error: string | null }>();
  if (!t || t.status === 'disconnecting') return 'not_connected';
  const row = await env.DB.prepare(`${DEADLINE_SQL} AND d.user_id = ? AND a.id = ?`).bind(uid, adId).first<DeadlineRow>();
  if (!row) return 'none';
  const have = await env.DB.prepare('SELECT h FROM gcal_events WHERE user_id = ? AND key = ?').bind(uid, `d:${adId}`).first<{ h: string }>();
  if (have?.h === fingerprint(deadlineWant(env, row))) return 'synced';
  return t.status === 'reauth' || t.last_error ? 'error' : 'pending';
}

const forget = (env: Env, uid: string) => env.DB.batch([
  env.DB.prepare('DELETE FROM gcal_events WHERE user_id = ?').bind(uid),
  env.DB.prepare('DELETE FROM google_tokens WHERE user_id = ?').bind(uid),
]);

/** Runs from its own cron. Handles two users per run and at most 24 calendar changes, so it stays inside the free request limits. */
export async function runCalendar(env: Env, now = Date.now()): Promise<void> {
  if (!gcalConfigured(env)) return;
  const users = (await env.DB.prepare("SELECT user_id, refresh_enc, status FROM google_tokens WHERE status IN ('active','disconnecting') ORDER BY COALESCE(last_sync_at, 0) ASC LIMIT 2").all<{ user_id: string; refresh_enc: string; status: string }>()).results;
  let budget = 24;
  for (const u of users) {
    if (budget <= 0) break;
    const fail = (m: string, st = 'active') => env.DB.prepare('UPDATE google_tokens SET last_sync_at = ?, last_error = ?, status = ? WHERE user_id = ?').bind(now, m, u.status === 'disconnecting' && st === 'active' ? 'disconnecting' : st, u.user_id).run();
    try {
      const refresh = await unseal(env, u.refresh_enc);
      const tr = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, refresh_token: refresh, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(8000) });
      const tj = (await tr.json().catch(() => ({}))) as { access_token?: string; error?: string };
      if (!tr.ok || !tj.access_token) {
        const revoked = tj.error === 'invalid_grant';
        if (revoked && u.status === 'disconnecting') { await forget(env, u.user_id); continue; } // nothing left we are allowed to do
        await fail(revoked ? 'Google access was removed or expired. Reconnect Google Calendar.' : `Could not reach Google (${tr.status}). Will retry.`, revoked ? 'reauth' : 'active');
        continue;
      }
      const token = tj.access_token;
      const active = u.status === 'active';
      // (A deleted account has no preferences to read, so only look them up while connected.)
      const tz = active ? (await getPrefs(env, u.user_id)).timezone : 'Asia/Kolkata';
      const want = active ? await desired(env, u.user_id, now) : new Map<string, Want>();
      const have = new Map((await env.DB.prepare('SELECT key, event_id, h FROM gcal_events WHERE user_id = ?').bind(u.user_id).all<{ key: string; event_id: string; h: string }>()).results.map((r) => [r.key, r]));
      let err: string | null = null; let stop = false;
      const note = (status: number) => {
        err = status === 403 ? 'Google refused the request. Check that the Google Calendar API is enabled.' : `Google Calendar answered ${status}. Will retry.`;
        if (status === 401 || status === 403 || status === 429 || status >= 500) stop = true; // otherwise one bad event never blocks the rest
      };
      for (const [key, w] of want) {
        if (budget <= 0 || stop) break;
        const h = fingerprint(w); const ex = have.get(key);
        if (ex && ex.h === h) continue;
        budget--;
        const b = body(key, w, tz);
        // The event id is derived from the record, so a repeat of the same request can never make a second event.
        let id = ex?.event_id ?? (await sha256Hex(`${u.user_id}|${key}`)).slice(0, 40);
        let res = ex ? await call('PATCH', token, id, b) : await call('POST', token, '', { ...b, id });
        if (!ex && res.status === 409) res = await call('PATCH', token, id, b);
        if (res.ok) await env.DB.prepare('INSERT INTO gcal_events (user_id, key, event_id, h) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET event_id = excluded.event_id, h = excluded.h').bind(u.user_id, key, id, h).run();
        else if (ex && (res.status === 404 || res.status === 410)) await env.DB.prepare('DELETE FROM gcal_events WHERE user_id = ? AND key = ?').bind(u.user_id, key).run(); // recreated next run
        else note(res.status);
      }
      for (const [key, ex] of have) {
        if (budget <= 0 || stop) break;
        if (want.has(key)) continue;
        budget--;
        const res = await call('DELETE', token, ex.event_id);
        if (res.ok || res.status === 404 || res.status === 410) await env.DB.prepare('DELETE FROM gcal_events WHERE user_id = ? AND key = ?').bind(u.user_id, key).run();
        else note(res.status);
      }
      if (u.status === 'disconnecting' && !err) {
        const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM gcal_events WHERE user_id = ?').bind(u.user_id).first<{ n: number }>();
        if (!left?.n) {
          await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refresh }), signal: AbortSignal.timeout(8000) }).catch(() => {});
          await forget(env, u.user_id); continue;
        }
      }
      await env.DB.prepare('UPDATE google_tokens SET last_sync_at = ?, last_error = ? WHERE user_id = ?').bind(now, err, u.user_id).run();
    } catch (e) { await fail(e instanceof Error ? e.message.slice(0, 160) : 'Unknown error'); }
  }
}
