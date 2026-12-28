// Keeps the `reminders` table consistent with an advertisement's deadline, status and the user's preferences.
import type { Env, PrefsRow } from './types';
import {
  ALL_KINDS, ACTIVE_STATUSES, REMINDER_SPECS, computeReminders, deadlineEndEpoch, isActiveStatus, type Override, type ReminderKind,
} from './reminders';
import { addDays, zonedToEpoch } from './time';

export const DEFAULT_KINDS: ReminderKind[] = ['d10', 'd7', 'd5', 'd3', 'd2', 'd1', 'd0'];

export function parseKinds(s: string | null | undefined): ReminderKind[] {
  try {
    const v = JSON.parse(s ?? '[]');
    if (Array.isArray(v)) return v.filter((k): k is ReminderKind => (ALL_KINDS as string[]).includes(k));
  } catch { /* fall through */ }
  return DEFAULT_KINDS;
}

export async function getPrefs(env: Env, userId: string): Promise<PrefsRow> {
  let p = await env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId).first<PrefsRow>();
  if (!p) {
    await env.DB.prepare('INSERT OR IGNORE INTO user_preferences (user_id, final_repeat, updated_at) VALUES (?, 0, ?)').bind(userId, Date.now()).run();
    p = (await env.DB.prepare('SELECT * FROM user_preferences WHERE user_id = ?').bind(userId).first<PrefsRow>())!;
  }
  return p;
}

interface ExistingReminder {
  kind: ReminderKind;
  status: string;
  custom_time: string | null;
  enabled_override: number | null;
}

/**
 * Recomputes every reminder for one advertisement, using only times the user has chosen. Safe to call any time (idempotent):
 *  - no primary deadline            -> reminders removed
 *  - status applied/completed/not interested -> unsent reminders cancelled
 *  - otherwise                      -> the 7 reminders (+ optional final-day repeat) are upserted
 * `deadlineChanged` clears "already sent" memory so the full new schedule is used.
 */
async function rebuildMain(
  env: Env, userId: string, adId: string, opts: { deadlineChanged?: boolean } = {}, now = Date.now(), since = now,
): Promise<void> {
  const ad = await env.DB.prepare('SELECT id, status FROM advertisements WHERE id = ? AND user_id = ?')
    .bind(adId, userId).first<{ id: string; status: string }>();
  if (!ad) return;
  const touch = env.DB.prepare('UPDATE advertisements SET reminders_synced_at = ? WHERE id = ?').bind(now, adId);
  const dl = await env.DB.prepare('SELECT date, time FROM deadlines WHERE ad_id = ? AND is_primary = 1')
    .bind(adId).first<{ date: string; time: string | null }>();

  if (!dl) {
    await env.DB.batch([env.DB.prepare('DELETE FROM reminders WHERE ad_id = ?').bind(adId), touch]);
    return;
  }
  if (!isActiveStatus(ad.status)) {
    await env.DB.batch([
      env.DB.prepare("UPDATE reminders SET status = 'cancelled' WHERE ad_id = ? AND status IN ('scheduled','sending')").bind(adId),
      touch,
    ]);
    return;
  }

  const prefs = await getPrefs(env, userId);
  const first = await env.DB.prepare(
    'SELECT MIN(time) AS t FROM (SELECT time FROM slot_times WHERE ad_id = ? AND enabled = 1 UNION ALL SELECT time FROM pref_times WHERE user_id = ? AND enabled = 1)',
  ).bind(adId, userId).first<{ t: string | null }>();
  const existing = (await env.DB.prepare('SELECT kind, status, custom_time, enabled_override FROM reminders WHERE ad_id = ?')
    .bind(adId).all<ExistingReminder>()).results;
  const overrides: Partial<Record<ReminderKind, Override>> = {};
  const alreadySent = new Set<ReminderKind>();
  for (const r of existing) {
    overrides[r.kind] = { time: r.custom_time, enabled: r.enabled_override === null ? null : r.enabled_override === 1 };
    if (!opts.deadlineChanged && r.status === 'sent') alreadySent.add(r.kind);
  }

  const planned = computeReminders({
    deadlineDate: dl.date, deadlineTime: dl.time, now, since,
    defaultTime: first?.t ?? null, tz: prefs.timezone,
    enabledKinds: parseKinds(prefs.enabled_kinds), finalRepeat: prefs.final_repeat === 1,
    overrides, alreadySent,
  });

  const upsert = env.DB.prepare(
    `INSERT INTO reminders (id, ad_id, user_id, kind, offset_days, fire_at, custom_time, enabled_override, enabled, status, attempts, last_error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(ad_id, kind) DO UPDATE SET
       fire_at = CASE WHEN excluded.status = 'sent' THEN reminders.fire_at ELSE excluded.fire_at END, custom_time = excluded.custom_time, enabled_override = excluded.enabled_override,
       enabled = excluded.enabled, status = excluded.status, attempts = 0, last_error = excluded.last_error, claimed_at = NULL,
       sent_at = CASE WHEN excluded.status = 'sent' THEN reminders.sent_at ELSE NULL END
     WHERE reminders.status <> 'sending'`,
  );
  const stmts = planned.map((p) =>
    upsert.bind(
      crypto.randomUUID(), adId, userId, p.kind, p.offsetDays, p.fireAt, p.customTime,
      p.enabledOverride === null ? null : p.enabledOverride ? 1 : 0, p.enabled ? 1 : 0, p.status, p.note, now,
    ),
  );
  const keep = planned.map((p) => p.kind);
  stmts.push(
    env.DB.prepare(
      `DELETE FROM reminders WHERE ad_id = ? AND status <> 'sent'${keep.length ? ` AND kind NOT IN (${keep.map(() => '?').join(',')})` : ''}`,
    ).bind(adId, ...keep),
  );
  stmts.push(touch);
  await env.DB.batch(stmts);
}

/** How many advertisements still have to be rescheduled after the user's latest change. */
export async function pendingCount(env: Env, userId: string): Promise<number> {
  const active = ACTIVE_STATUSES.map((s) => `'${s}'`).join(',');
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM advertisements a JOIN user_preferences p ON p.user_id = a.user_id
       JOIN deadlines dl ON dl.ad_id = a.id AND dl.is_primary = 1
      WHERE a.user_id = ? AND a.reminders_synced_at < p.updated_at AND a.status IN (${active})`,
  ).bind(userId).first<{ n: number }>();
  return row?.n ?? 0;
}

/** Rebuild advertisements whose reminders predate the user's latest preference change. */
export async function reconcile(env: Env, opts: { userId?: string; limit: number }, now = Date.now()): Promise<number> {
  const active = ACTIVE_STATUSES.map((s) => `'${s}'`).join(',');
  const sql = `SELECT a.id, a.user_id FROM advertisements a JOIN user_preferences p ON p.user_id = a.user_id
     JOIN deadlines dl ON dl.ad_id = a.id AND dl.is_primary = 1
     WHERE a.reminders_synced_at < p.updated_at AND a.status IN (${active})${opts.userId ? ' AND a.user_id = ?' : ''}
     ORDER BY (dl.date < date('now', '-1 day')), dl.date ASC LIMIT ?`;
  const stmt = env.DB.prepare(sql);
  const rows = (await (opts.userId ? stmt.bind(opts.userId, opts.limit) : stmt.bind(opts.limit)).all<{ id: string; user_id: string }>()).results;
  for (const r of rows) await rebuildReminders(env, r.user_id, r.id, {}, now);
  return rows.length;
}

export const MAX_EXTRA_TIMES = 48; // sanity limit only: rows are written with one statement, so many times stay inside D1's 50-queries-per-request limit.

/** Rebuilds the reminders for an examination's extra times. Disabled times produce none; times equal to a standard reminder are skipped (no duplicates). */
export async function rebuildSlots(env: Env, userId: string, adId: string, opts: { deadlineChanged?: boolean } = {}, now = Date.now(), since = now): Promise<void> {
  const clear = env.DB.prepare(opts.deadlineChanged ? 'DELETE FROM slot_reminders WHERE ad_id = ?' : "DELETE FROM slot_reminders WHERE ad_id = ? AND status = 'scheduled'").bind(adId);
  const slots = (await env.DB.prepare('SELECT id, time FROM slot_times WHERE ad_id = ? AND user_id = ? AND enabled = 1 UNION ALL SELECT id, time FROM pref_times WHERE user_id = ? AND enabled = 1 AND time NOT IN (SELECT time FROM slot_times WHERE ad_id = ? AND enabled = 1)').bind(adId, userId, userId, adId).all<{ id: string; time: string }>()).results;
  if (!slots.length) { await clear.run(); return; }
  const ad = await env.DB.prepare('SELECT status FROM advertisements WHERE id = ? AND user_id = ?').bind(adId, userId).first<{ status: string }>();
  const dl = await env.DB.prepare('SELECT date, time FROM deadlines WHERE ad_id = ? AND is_primary = 1').bind(adId).first<{ date: string; time: string | null }>();
  if (!ad || !dl || !isActiveStatus(ad.status)) { await clear.run(); return; }
  const prefs = await getPrefs(env, userId);
  const main = (await env.DB.prepare("SELECT fire_at FROM reminders WHERE ad_id = ? AND status IN ('scheduled','sent')").bind(adId).all<{ fire_at: number }>()).results;
  const taken = new Set(main.map((m) => m.fire_at));
  const kinds = parseKinds(prefs.enabled_kinds);
  const end = deadlineEndEpoch(dl.date, dl.time);
  const stmts = [clear]; const rows: { id: string; a: string; u: string; s: string; o: number; f: number }[] = [];
  for (const s of slots) for (const spec of REMINDER_SPECS) {
    if (!kinds.includes(spec.kind)) continue;
    const fireAt = zonedToEpoch(addDays(dl.date, -spec.offset), s.time, prefs.timezone);
    if (fireAt < since - 90_000 || fireAt > end || taken.has(fireAt)) continue;
    rows.push({ id: crypto.randomUUID(), a: adId, u: userId, s: s.id, o: spec.offset, f: fireAt });
  }
  // One statement for all rows (json_each), so any number of times costs a single query.
  if (rows.length) stmts.push(env.DB.prepare("INSERT OR IGNORE INTO slot_reminders (id, ad_id, user_id, slot_id, offset_days, fire_at) SELECT json_extract(value, '$.id'), json_extract(value, '$.a'), json_extract(value, '$.u'), json_extract(value, '$.s'), json_extract(value, '$.o'), json_extract(value, '$.f') FROM json_each(?)").bind(JSON.stringify(rows)));
  await env.DB.batch(stmts);
}

export async function rebuildReminders(env: Env, userId: string, adId: string, opts: { deadlineChanged?: boolean } = {}, now = Date.now()): Promise<void> {
  // Examinations are rescheduled in small batches after a settings change. A time that was still ahead when the user
  // chose it must not be dropped just because this batch runs a little later: it is sent on the next run instead.
  const at = await env.DB.prepare(
    'SELECT a.reminders_synced_at AS synced, p.updated_at AS changed FROM advertisements a JOIN user_preferences p ON p.user_id = a.user_id WHERE a.id = ? AND a.user_id = ?',
  ).bind(adId, userId).first<{ synced: number; changed: number }>();
  const since = at && at.synced > 0 && at.synced < at.changed ? Math.max(Math.min(at.changed, now), now - 3600_000) : now;
  await rebuildMain(env, userId, adId, opts, now, since);
  await rebuildSlots(env, userId, adId, opts, now, since);
}
