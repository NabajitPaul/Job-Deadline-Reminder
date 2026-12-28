// Server-side scheduler. Invoked by the Cloudflare Cron Trigger every minute, whether or not the app is open.
import type { Env } from './types';
import { buildMessage, deadlineEndEpoch, isActiveStatus, type ReminderKind } from './reminders';
import { reconcile } from './sync';
import { runAlarms, runSlots } from './slots';
import { sendPush, type PushSub } from './push';
import { getSubject, getVapid } from './vapidStore';
import { todayInTz, IST, addDays } from './time';

// Cloudflare's free plan allows 50 D1 queries per invocation, so each run handles a small batch.
// Due reminders beyond this wait for the next run (1 minute later).
const MAX_PER_RUN = 6;
const RETRY_DELAY_MS = 2 * 60_000;
const MAX_ATTEMPTS = 3;

interface DueRow {
  id: string; user_id: string; ad_id: string; kind: ReminderKind; offset_days: number; attempts: number; fire_at: number;
  title: string; application_url: string | null; ad_status: string; ad_paused: number | null; organisation: string | null;
  d_date: string; d_time: string | null; user_paused: number | null; sound: string | null; vibrate: number | null;
}
interface SubRow extends PushSub { id: string }

export interface RunSummary { processed: number; sent: number; skipped: number; retried: number; failed: number; reconciled: number }

/**
 * One scheduler tick. A cheap check finds which queues have work, and the per-run allowance is shared between
 * them so one invocation stays inside D1's free query limit. Quiet minutes are used to apply preference changes.
 */
export async function runTick(env: Env, now = Date.now(), doFetch: typeof fetch = fetch): Promise<RunSummary> {
  const stale = now - 10 * 60_000;
  const due = await env.DB.prepare(
    `SELECT EXISTS(SELECT 1 FROM reminders WHERE (status = 'scheduled' AND enabled = 1 AND fire_at <= ?1) OR (status = 'sending' AND claimed_at < ?2)) AS main,
            EXISTS(SELECT 1 FROM slot_reminders WHERE (status = 'scheduled' AND fire_at <= ?1) OR (status = 'sending' AND claimed_at < ?2)) AS slots,
            EXISTS(SELECT 1 FROM alarms WHERE (status = 'scheduled' AND enabled = 1 AND fire_at <= ?1) OR (status = 'sending' AND claimed_at < ?2)) AS alarms`,
  ).bind(now, stale).first<{ main: number; slots: number; alarms: number }>();
  let summary: RunSummary = { processed: 0, sent: 0, skipped: 0, retried: 0, failed: 0, reconciled: 0 };
  const queues = (due?.main ? 1 : 0) + (due?.slots ? 1 : 0) + (due?.alarms ? 1 : 0);
  if (queues) {
    const limit = Math.floor(MAX_PER_RUN / queues);
    if (due!.alarms) summary.sent += await runAlarms(env, now, doFetch, limit);
    if (due!.main) { const s = await runScheduled(env, now, doFetch, limit); summary = { ...s, sent: s.sent + summary.sent }; }
    if (due!.slots) summary.sent += await runSlots(env, now, doFetch, limit);
    return summary;
  }
  summary.reconciled = await reconcile(env, { limit: 2 }, now);

  // Housekeeping once a day (03:00 IST).
  const istMinutes = Math.floor(((now + 5.5 * 3600_000) % 86_400_000) / 60_000);
  if (istMinutes === 180) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM notifications WHERE created_at < ?').bind(now - 180 * 86_400_000),
      env.DB.prepare('DELETE FROM usage WHERE day < ?').bind(addDays(todayInTz(IST, now), -7)),
    ]);
  }
  return summary;
}

export async function runScheduled(env: Env, now = Date.now(), doFetch: typeof fetch = fetch, limit = MAX_PER_RUN): Promise<RunSummary> {
  const summary: RunSummary = { processed: 0, sent: 0, skipped: 0, retried: 0, failed: 0, reconciled: 0 };

  // A previous run that crashed mid-send leaves rows in 'sending'; release them.
  await env.DB.prepare("UPDATE reminders SET status = 'scheduled', claimed_at = NULL WHERE status = 'sending' AND claimed_at < ?")
    .bind(now - 10 * 60_000).run();

  // 4. Find due reminders (index: status, fire_at).
  const due = (await env.DB.prepare(
    `SELECT r.id, r.user_id, r.ad_id, r.kind, r.offset_days, r.attempts, r.fire_at,
            a.title, a.application_url, a.status AS ad_status, a.paused_until AS ad_paused, o.name AS organisation,
            d.date AS d_date, d.time AS d_time,
            p.paused_until AS user_paused, p.sound, p.vibrate
       FROM reminders r
       JOIN advertisements a ON a.id = r.ad_id
       JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1
       LEFT JOIN organisations o ON o.id = a.org_id
       LEFT JOIN user_preferences p ON p.user_id = r.user_id
      WHERE r.status = 'scheduled' AND r.enabled = 1 AND r.fire_at <= ?
      ORDER BY d.date ASC, r.fire_at ASC LIMIT ?`,
  ).bind(now, limit).all<DueRow>()).results;
  if (!due.length) return summary;

  // If several reminders for one advertisement are overdue at once (e.g. after downtime), only the latest is sent.
  const latestPerAd = new Map<string, string>();
  for (const r of due) latestPerAd.set(r.ad_id, r.id);

  const subsCache = new Map<string, SubRow[]>();
  const vapid = await getVapid(env);
  const subject = await getSubject(env);

  for (const r of due) {
    summary.processed++;
    const claim = await env.DB.prepare(
      "UPDATE reminders SET status = 'sending', claimed_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'scheduled'",
    ).bind(now, r.id).run();
    if (!claim.meta.changes) continue; // another run already took it: prevents duplicate sends

    const setStatus = (status: string, err: string | null) =>
      env.DB.prepare('UPDATE reminders SET status = ?, last_error = ?, claimed_at = NULL WHERE id = ?').bind(status, err, r.id).run();

    if (latestPerAd.get(r.ad_id) !== r.id) { await setStatus('skipped', 'superseded'); summary.skipped++; continue; }
    if (!isActiveStatus(r.ad_status)) { await setStatus('cancelled', 'status_changed'); summary.skipped++; continue; }
    if (now > deadlineEndEpoch(r.d_date, r.d_time)) { await setStatus('skipped', 'deadline_passed'); summary.skipped++; continue; }
    if ((r.ad_paused ?? 0) > now || (r.user_paused ?? 0) > now) { await setStatus('skipped', 'paused'); summary.skipped++; continue; }

    const msg = buildMessage({
      kind: r.kind, offsetDays: r.offset_days, name: r.title, deadlineDate: r.d_date, deadlineTime: r.d_time,
    });
    const notifId = crypto.randomUUID();
    const payload = {
      title: msg.title, body: msg.body, urgent: msg.urgent, kind: r.kind,
      tag: `ad-${r.ad_id}`, url: `/ads/${r.ad_id}`, applyUrl: r.application_url, notificationId: notifId,
      silent: r.sound === 'silent', vibrate: r.vibrate !== 0,
    };

    let subs = subsCache.get(r.user_id);
    if (!subs) {
      subs = (await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? LIMIT 10')
        .bind(r.user_id).all<SubRow>()).results;
      subsCache.set(r.user_id, subs);
    }

    const results = await Promise.all(
      subs.map((s) => sendPush(s, payload, vapid, subject, { urgency: 'high', ttl: 6 * 3600 }, doFetch)),
    );
    const anyOk = results.some((x) => x.ok);
    const anyTransient = results.some((x) => x.transient);
    const gone = subs.filter((_, i) => results[i].gone);
    const okSubs = subs.filter((_, i) => results[i].ok);

    if (!anyOk && subs.length > 0 && anyTransient && r.attempts + 1 < MAX_ATTEMPTS) {
      await env.DB.prepare("UPDATE reminders SET status = 'scheduled', fire_at = ?, last_error = 'push_retry', claimed_at = NULL WHERE id = ?")
        .bind(now + RETRY_DELAY_MS, r.id).run();
      summary.retried++;
      continue;
    }

    const delivery = anyOk ? 'delivered' : subs.length === 0 ? 'no_device' : 'failed';
    const stmts = [
      env.DB.prepare(
        `INSERT INTO notifications (id, user_id, ad_id, reminder_id, kind, title, body, url, delivery, device_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(notifId, r.user_id, r.ad_id, r.id, r.kind, msg.title, msg.body, `/ads/${r.ad_id}`, delivery, okSubs.length, now),
      env.DB.prepare('UPDATE reminders SET status = ?, sent_at = ?, last_error = ?, claimed_at = NULL WHERE id = ?')
        .bind(delivery === 'failed' ? 'failed' : 'sent', now, delivery === 'delivered' ? null : delivery, r.id),
    ];
    for (const s of gone) stmts.push(env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(s.id));
    for (const s of okSubs) stmts.push(env.DB.prepare('UPDATE push_subscriptions SET last_success_at = ? WHERE id = ?').bind(now, s.id));
    await env.DB.batch(stmts);
    if (delivery === 'failed') summary.failed++; else summary.sent++;
  }
  return summary;
}
