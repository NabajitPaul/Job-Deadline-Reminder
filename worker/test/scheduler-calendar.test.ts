// Runs the real scheduler, rebuild and Calendar-sync code against a real local D1 database.
// Only the outside services (push service, Google) are simulated.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy } from 'wrangler';
import { runTick } from '../src/notify';
import { rebuildReminders } from '../src/sync';
import { calendarState, googleCallback, runCalendar } from '../src/gcal';
import { addDays, todayInTz, zonedToEpoch, IST } from '../src/time';
import { b64urlEncode } from '../src/util';

const root = fileURLToPath(new URL('../..', import.meta.url));
let proxy: Awaited<ReturnType<typeof getPlatformProxy>>;
let env: any;
const migrations = readdirSync(`${root}/worker/migrations`).sort();
const apply = async (file: string) => {
  const sql = readFileSync(`${root}/worker/migrations/${file}`, 'utf8').replace(/--.*$/gm, '');
  for (const s of sql.split(/;\s*(?:\n|$)/).map((x) => x.trim()).filter(Boolean)) await env.DB.prepare(s).run();
};
const q = (sql: string, ...v: unknown[]) => env.DB.prepare(sql).bind(...v).run();
const all = async (sql: string, ...v: unknown[]) => (await env.DB.prepare(sql).bind(...v).all()).results as any[];

const today = todayInTz(IST, Date.now());
const NEW_AD = '11111111-1111-1111-1111-111111111111', OTHER = '22222222-2222-2222-2222-222222222222';
async function addAd(id: string, title: string, date: string, user = 'u1') {
  await q('INSERT INTO advertisements (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, 1, 1)', id, user, title);
  await q("INSERT INTO deadlines (id, ad_id, user_id, type, date, is_primary) VALUES (?, ?, ?, 'app_end', ?, 1)", `d-${id}`, id, user, date);
}

beforeAll(async () => {
  proxy = await getPlatformProxy({ configPath: `${root}/wrangler.toml`, persist: false });
  env = { ...proxy.env, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', TOKEN_KEY: 'k', APP_URL: 'https://app.example' };
  // An existing installation (old schema) with data, then the new migration.
  for (const f of migrations.filter((f) => f < '0009')) await apply(f);
  await q("INSERT INTO users (id, created_at, last_seen_at) VALUES ('u1', 1, 1), ('u2', 1, 1)");
  await q("INSERT INTO user_preferences (user_id, default_time, updated_at) VALUES ('u1', '09:00', 1), ('u2', '18:45', 1)");
  await addAd('old-ad', 'Existing exam', addDays(today, 30));
  await q("INSERT INTO reminders (id, ad_id, user_id, kind, offset_days, fire_at, status, created_at) VALUES ('sent1', 'old-ad', 'u1', 'd10', 10, 1, 'sent', 1), ('auto1', 'old-ad', 'u1', 'd7', 7, 9, 'scheduled', 1)");
  await q("INSERT INTO slot_reminders (id, ad_id, user_id, slot_id, offset_days, fire_at) VALUES ('s1', 'old-ad', 'u1', 'x', 3, 5)");
  for (const f of migrations.filter((f) => f >= '0009')) await apply(f);
}, 60_000);
afterAll(() => proxy?.dispose());

describe('upgrade of an existing database', () => {
  it('keeps records and history, keeps a user-chosen time, drops only automatic reminders', async () => {
    expect((await all('SELECT title FROM advertisements'))[0].title).toBe('Existing exam');
    expect((await all('SELECT id FROM reminders')).map((r) => r.id)).toEqual(['sent1']);
    expect(await all('SELECT id FROM slot_reminders')).toHaveLength(1);
    expect((await all('SELECT user_id, time FROM pref_times'))).toEqual([{ user_id: 'u2', time: '18:45' }]);
  });
});

describe('reminders go out at the chosen time', () => {
  const pushes: number[] = [];
  let now = 0;
  const push = (async () => { pushes.push(now); return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
  const tick = async (t: number) => { now = t; await runTick(env, t, push); };
  const at = (day: string, time: string) => zonedToEpoch(day, time, IST);

  beforeAll(async () => {
    await q("DELETE FROM advertisements WHERE id = 'old-ad'"); await q('DELETE FROM slot_reminders');
    const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer));
    await q("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('p', 'u1', 'https://fcm.googleapis.com/x', ?, ?, 1)", pub, b64urlEncode(new Uint8Array(16)));
    await addAd(NEW_AD, 'First exam', addDays(today, 3));
    await addAd(OTHER, 'Second exam', addDays(today, 3));
  });

  it('schedules nothing until a time is chosen', async () => {
    await rebuildReminders(env, 'u1', NEW_AD);
    expect(await all("SELECT id FROM reminders WHERE ad_id = ?", NEW_AD)).toHaveLength(0);
  });

  it('a shared time reminds EVERY examination, at exactly that minute, once', async () => {
    await q("INSERT INTO pref_times (id, user_id, time, created_at) VALUES ('t1', 'u1', '09:30', 1), ('t2', 'u1', '23:00', 1)");
    const before = at(addDays(today, 1), '00:00');
    for (const id of [NEW_AD, OTHER]) await rebuildReminders(env, 'u1', id, {}, before);
    for (const time of ['09:30', '23:00']) {
      const due = at(addDays(today, 1), time); // 2 days before the last date
      pushes.length = 0;
      await tick(due - 60_000);
      expect(pushes).toHaveLength(0);
      await tick(due);
      await tick(due + 60_000);
      expect(pushes).toEqual([due, due]); // one per examination, no repeat
    }
  });

  it('moves reminders when the deadline changes', async () => {
    await q('UPDATE deadlines SET date = ? WHERE ad_id = ?', addDays(today, 20), NEW_AD);
    await rebuildReminders(env, 'u1', NEW_AD, { deadlineChanged: true });
    const rows = await all("SELECT fire_at FROM reminders WHERE ad_id = ? AND kind = 'd1' UNION ALL SELECT fire_at FROM slot_reminders WHERE ad_id = ? AND offset_days = 1", NEW_AD, NEW_AD);
    expect(rows.map((r) => r.fire_at).sort()).toEqual([at(addDays(today, 19), '09:30'), at(addDays(today, 19), '23:00')]);
  });
});

describe('Google Calendar sync', () => {
  const events = new Map<string, any>();
  const calls: string[] = [];
  let broken = false;
  const google = async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url), m = init.method ?? 'GET';
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.endsWith('/token')) return json({ access_token: 'a', refresh_token: 'r', scope: 'https://www.googleapis.com/auth/calendar.events' });
    if (u.endsWith('/revoke')) { calls.push('REVOKE'); return json({}); }
    if (u.includes('?maxResults')) return json({ items: [] });
    if (broken) return json({}, 500);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const id = u.split('/events/')[1] ?? body?.id;
    calls.push(`${m} ${id}`);
    if (m === 'POST') { if (events.has(id)) return json({}, 409); events.set(id, body); return json({ id }); }
    if (m === 'PATCH') { if (!events.has(id)) return json({}, 404); events.set(id, { ...events.get(id), ...body }); return json({ id }); }
    events.delete(id); return new Response(null, { status: 204 });
  };
  const deadlineEvents = () => [...events.values()].filter((e) => e.summary.startsWith('Last Date'));
  const last = addDays(today, 200);
  const AD = '33333333-3333-3333-3333-333333333333';

  beforeAll(async () => { vi.stubGlobal('fetch', google); await q('DELETE FROM advertisements'); await q('DELETE FROM reminders'); await q('DELETE FROM slot_reminders'); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('connects only after Google answers, then creates one event with the user notification settings', async () => {
    await q("INSERT INTO oauth_states (state, user_id, expires_at) VALUES ('st', 'u1', ?)", Date.now() + 60_000);
    const res = await googleCallback(new Request('https://app.example/api/google/callback?code=c&state=st'), env);
    expect(res.headers.get('location')).toContain('google=connected');
    await addAd(AD, 'XYZ Examination', last); // further ahead than the old 120-day limit
    expect(await calendarState(env, 'u1', AD)).toBe('pending');
    await runCalendar(env); await runCalendar(env);
    expect(deadlineEvents()).toHaveLength(1);
    expect(deadlineEvents()[0]).toMatchObject({ summary: 'Last Date – XYZ Examination', start: { date: last }, reminders: { useDefault: true } });
    expect(calls).toHaveLength(1);
    expect(await calendarState(env, 'u1', AD)).toBe('synced');
  });

  it('updates the same event when the date changes, retrying after a failure', async () => {
    const moved = addDays(last, 5);
    await q('UPDATE deadlines SET date = ? WHERE ad_id = ?', moved, AD);
    broken = true; await runCalendar(env);
    expect(await calendarState(env, 'u1', AD)).toBe('error');
    broken = false; await runCalendar(env);
    expect(deadlineEvents()).toHaveLength(1);
    expect(deadlineEvents()[0].start.date).toBe(moved);
  });

  it('does not duplicate an event even if the app lost track of it', async () => {
    await q('DELETE FROM gcal_events');
    await runCalendar(env);
    expect(deadlineEvents()).toHaveLength(1);
  });

  it('removes the event when the record is deleted, and everything on disconnect', async () => {
    await q('DELETE FROM advertisements WHERE id = ?', AD);
    await runCalendar(env);
    expect(events.size).toBe(0);
    await addAd(AD, 'XYZ Examination', last); await runCalendar(env);
    await q("UPDATE google_tokens SET status = 'disconnecting'"); await runCalendar(env);
    expect(events.size).toBe(0);
    expect(calls).toContain('REVOKE');
    expect(await all('SELECT * FROM google_tokens')).toHaveLength(0);
  });
});
