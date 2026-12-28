// Extra reminder times: each enabled time fires on every reminder day (10/7/5/3/2/1/0 days before) of an examination.
import type { Env } from './types';
import { buildMessage, deadlineEndEpoch, type ReminderKind } from './reminders';
import { sendPush, type PushSub } from './push';
import { getSubject, getVapid } from './vapidStore';

interface Due {
  id: string; user_id: string; ad_id: string; offset_days: number; attempts: number; title: string; application_url: string | null;
  ad_status: string; ad_paused: number | null; d_date: string; d_time: string | null; user_paused: number | null; sound: string | null; vibrate: number | null;
}
interface SubRow extends PushSub { id: string }
const ACTIVE = ['not_applied', 'in_progress', 'payment_pending'];

/** Sends due extra-time reminders. Runs from its own cron so it has its own D1 query allowance. */
export async function runSlots(env: Env, now = Date.now(), doFetch: typeof fetch = fetch, limit = 6): Promise<number> {
  await env.DB.prepare("UPDATE slot_reminders SET status = 'scheduled', claimed_at = NULL WHERE status = 'sending' AND claimed_at < ?").bind(now - 600_000).run();
  const due = (await env.DB.prepare(
    `SELECT s.id, s.user_id, s.ad_id, s.offset_days, s.attempts, a.title, a.application_url, a.status AS ad_status, a.paused_until AS ad_paused,
            d.date AS d_date, d.time AS d_time, p.paused_until AS user_paused, p.sound, p.vibrate
       FROM slot_reminders s JOIN advertisements a ON a.id = s.ad_id
       JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1
       LEFT JOIN user_preferences p ON p.user_id = s.user_id
      WHERE s.status = 'scheduled' AND s.fire_at <= ? ORDER BY d.date ASC, s.fire_at ASC LIMIT ?`,
  ).bind(now, limit).all<Due>()).results;
  if (!due.length) return 0;
  const vapid = await getVapid(env); const subject = await getSubject(env); const cache = new Map<string, SubRow[]>(); let sent = 0;
  for (const r of due) {
    const claim = await env.DB.prepare("UPDATE slot_reminders SET status = 'sending', claimed_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'scheduled'").bind(now, r.id).run();
    if (!claim.meta.changes) continue; // already taken by another run: no duplicate
    const finish = (st: string) => env.DB.prepare('UPDATE slot_reminders SET status = ?, claimed_at = NULL WHERE id = ?').bind(st, r.id).run();
    if (!ACTIVE.includes(r.ad_status)) { await finish('cancelled'); continue; }
    if (now > deadlineEndEpoch(r.d_date, r.d_time)) { await finish('skipped'); continue; }
    if ((r.ad_paused ?? 0) > now || (r.user_paused ?? 0) > now) { await finish('skipped'); continue; }
    const kind = `d${r.offset_days}` as ReminderKind;
    const msg = buildMessage({ kind, offsetDays: r.offset_days, name: r.title, deadlineDate: r.d_date, deadlineTime: r.d_time });
    const nid = crypto.randomUUID();
    const payload = { title: msg.title, body: msg.body, urgent: msg.urgent, kind, tag: `ad-${r.ad_id}`, url: `/ads/${r.ad_id}`, applyUrl: r.application_url, notificationId: nid, silent: r.sound === 'silent', vibrate: r.vibrate !== 0 };
    let subs = cache.get(r.user_id);
    if (!subs) { subs = (await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? LIMIT 10').bind(r.user_id).all<SubRow>()).results; cache.set(r.user_id, subs); }
    const res = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, subject, { urgency: 'high', ttl: 6 * 3600 }, doFetch)));
    const ok = res.filter((x) => x.ok).length;
    if (!ok && subs.length && res.some((x) => x.transient) && r.attempts + 1 < 3) {
      await env.DB.prepare("UPDATE slot_reminders SET status = 'scheduled', fire_at = ?, claimed_at = NULL WHERE id = ?").bind(now + 120_000, r.id).run();
      continue;
    }
    const delivery = ok ? 'delivered' : subs.length ? 'failed' : 'no_device';
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO notifications (id, user_id, ad_id, reminder_id, kind, title, body, url, delivery, device_count, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(nid, r.user_id, r.ad_id, kind, msg.title, msg.body, `/ads/${r.ad_id}`, delivery, ok, now),
      env.DB.prepare('UPDATE slot_reminders SET status = ?, sent_at = ?, claimed_at = NULL WHERE id = ?').bind(ok ? 'sent' : 'failed', now, r.id),
    ]);
    if (ok) sent++;
  }
  return sent;
}

interface AlarmDue {
  id: string; user_id: string; ad_id: string; label: string | null; fire_at: number; attempts: number; title: string; application_url: string | null;
  ad_status: string; ad_paused: number | null; d_date: string | null; user_paused: number | null; sound: string | null; vibrate: number | null;
}
/** Sends user-set alarms that are due. Own cron, own query allowance. A missed alarm older than 24 hours is skipped, never sent late. */
export async function runAlarms(env: Env, now = Date.now(), doFetch: typeof fetch = fetch, limit = 6): Promise<number> {
  await env.DB.prepare("UPDATE alarms SET status = 'scheduled', claimed_at = NULL WHERE status = 'sending' AND claimed_at < ?").bind(now - 600_000).run();
  const due = (await env.DB.prepare(
    `SELECT al.id, al.user_id, al.ad_id, al.label, al.fire_at, al.attempts, a.title, a.application_url, a.status AS ad_status, a.paused_until AS ad_paused,
            d.date AS d_date, p.paused_until AS user_paused, p.sound, p.vibrate
       FROM alarms al JOIN advertisements a ON a.id = al.ad_id
       LEFT JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1
       LEFT JOIN user_preferences p ON p.user_id = al.user_id
      WHERE al.status = 'scheduled' AND al.enabled = 1 AND al.fire_at <= ? ORDER BY al.fire_at ASC LIMIT ?`,
  ).bind(now, limit).all<AlarmDue>()).results;
  if (!due.length) return 0;
  const vapid = await getVapid(env); const subject = await getSubject(env); const cache = new Map<string, SubRow[]>(); let sent = 0;
  for (const r of due) {
    const claim = await env.DB.prepare("UPDATE alarms SET status = 'sending', claimed_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'scheduled' AND enabled = 1").bind(now, r.id).run();
    if (!claim.meta.changes) continue;
    const finish = (st: string) => env.DB.prepare('UPDATE alarms SET status = ?, claimed_at = NULL WHERE id = ?').bind(st, r.id).run();
    if (!ACTIVE.includes(r.ad_status)) { await finish('cancelled'); continue; }
    if (now - r.fire_at > 24 * 3600_000 || (r.ad_paused ?? 0) > now || (r.user_paused ?? 0) > now) { await finish('skipped'); continue; }
    const title = `ALARM: ${r.title}`;
    const body = r.label || (r.d_date ? `Your reminder to apply. Last date: ${r.d_date}.` : 'Your reminder to apply.');
    const nid = crypto.randomUUID();
    const payload = { title, body, urgent: true, kind: 'alarm', tag: `alarm-${r.id}`, url: `/ads/${r.ad_id}`, applyUrl: r.application_url, notificationId: nid, silent: r.sound === 'silent', vibrate: r.vibrate !== 0 };
    let subs = cache.get(r.user_id);
    if (!subs) { subs = (await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? LIMIT 10').bind(r.user_id).all<SubRow>()).results; cache.set(r.user_id, subs); }
    const res = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, subject, { urgency: 'high', ttl: 6 * 3600 }, doFetch)));
    const ok = res.filter((x) => x.ok).length;
    if (!ok && subs.length && res.some((x) => x.transient) && r.attempts + 1 < 3) {
      await env.DB.prepare("UPDATE alarms SET status = 'scheduled', fire_at = ?, claimed_at = NULL WHERE id = ?").bind(now + 120_000, r.id).run();
      continue;
    }
    const delivery = ok ? 'delivered' : subs.length ? 'failed' : 'no_device';
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO notifications (id, user_id, ad_id, reminder_id, kind, title, body, url, delivery, device_count, created_at) VALUES (?, ?, ?, NULL, 'alarm', ?, ?, ?, ?, ?, ?)`)
        .bind(nid, r.user_id, r.ad_id, title, body, `/ads/${r.ad_id}`, delivery, ok, now),
      env.DB.prepare('UPDATE alarms SET status = ?, sent_at = ?, claimed_at = NULL WHERE id = ?').bind(ok ? 'sent' : 'failed', now, r.id),
    ]);
    if (ok) sent++;
  }
  return sent;
}
