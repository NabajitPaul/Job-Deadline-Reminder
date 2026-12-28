import type { AdRow, Env, PrefsRow } from './types';
import { authenticate, type Identity } from './auth';
import { CATEGORIES, isCategory } from './categories';
import { aiProposeDeadline, extractFromHtml, extractFromText } from './extract';
import { FetchError, fetchPage } from './safeFetch';
import { HttpError, csvCell, json, normalizeUrlKey, readJson, sha256Hex, str, urlOrNull } from './util';
import { IST, daysBetween, isValidDateStr, isValidTimeStr, isValidTz, todayInTz, zonedToEpoch } from './time';
import { ACTIVE_STATUSES, ALL_KINDS, buildMessage, deadlineEndEpoch, isActiveStatus, type ReminderKind } from './reminders';
import { MAX_EXTRA_TIMES, getPrefs, parseKinds, pendingCount, rebuildReminders, reconcile } from './sync';
import { getSubject, getVapid, rememberOrigin } from './vapidStore';
import { calendarState, handleGoogle } from './gcal';
import { isAllowedPushEndpoint, sendPush } from './push';

const STATUSES = ['not_applied', 'in_progress', 'applied', 'payment_pending', 'completed', 'not_interested'] as const;
const DEADLINE_TYPES = ['app_start', 'app_end', 'fee_payment', 'correction', 'exam', 'admit_card', 'doc_verification', 'other'] as const;
const SOURCES = ['share', 'url', 'manual'] as const;
const DAY = 86_400_000;

const seenUsers = new Map<string, number>();

async function ensureUser(env: Env, id: Identity, now: number): Promise<void> {
  const last = seenUsers.get(id.uid);
  if (last && now - last < 3_600_000) return;
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO users (id, email, created_at, last_seen_at) VALUES (?, ?, ?, ?)').bind(id.uid, id.email, now, now),
    env.DB.prepare('UPDATE users SET last_seen_at = ?, email = COALESCE(?, email) WHERE id = ? AND last_seen_at < ?').bind(now, id.email, id.uid, now - 3_600_000),
    env.DB.prepare('INSERT OR IGNORE INTO user_preferences (user_id, final_repeat, updated_at) VALUES (?, 0, ?)').bind(id.uid, now),
  ]);
  seenUsers.set(id.uid, now);
}

// ---------- DTO helpers ----------
interface AdJoined extends AdRow {
  organisation: string | null;
  d_date: string | null;
  d_time: string | null;
  next_reminder_at: number | null;
  date_list: string | null;
}

function adDto(r: AdJoined, now: number) {
  const hasDeadline = !!r.d_date;
  const expired = hasDeadline && isActiveStatus(r.status) && now > deadlineEndEpoch(r.d_date!, r.d_time);
  return {
    id: r.id, title: r.title, organisation: r.organisation ?? '', adNumber: r.ad_number ?? '', category: r.category,
    notificationUrl: r.notification_url, applicationUrl: r.application_url, notes: r.notes ?? '', source: r.source,
    status: r.status, effectiveStatus: expired ? 'expired' : r.status,
    pausedUntil: r.paused_until && r.paused_until > now ? r.paused_until : null,
    createdAt: r.created_at, updatedAt: r.updated_at,
    deadline: hasDeadline ? { date: r.d_date, time: r.d_time } : null,
    daysRemaining: hasDeadline ? daysBetween(todayInTz(IST, now), r.d_date!) : null,
    nextReminderAt: r.next_reminder_at,
    resultDate: r.result_date,
    dates: (r.date_list ?? '').split(',').filter(Boolean).map((x) => { const [type, date] = x.split(':'); return { type, date }; }),
  };
}

const AD_SELECT = `SELECT a.*, o.name AS organisation, d.date AS d_date, d.time AS d_time,
    (SELECT MIN(fire_at) FROM reminders r WHERE r.ad_id = a.id AND r.status = 'scheduled' AND r.enabled = 1) AS next_reminder_at,
    (SELECT group_concat(type || ':' || date) FROM deadlines x WHERE x.ad_id = a.id) AS date_list
  FROM advertisements a
  LEFT JOIN organisations o ON o.id = a.org_id
  LEFT JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1`;

async function loadAd(env: Env, userId: string, id: string): Promise<AdJoined> {
  const row = await env.DB.prepare(`${AD_SELECT} WHERE a.id = ? AND a.user_id = ?`).bind(id, userId).first<AdJoined>();
  if (!row) throw new HttpError(404, 'not_found', 'Advertisement not found.');
  return row;
}

interface DeadlineIn { type: (typeof DEADLINE_TYPES)[number]; date: string; time: string | null; sourceText: string; primary: boolean; verified: boolean }

function parseDeadlines(v: unknown, now: number): DeadlineIn[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 30) throw new HttpError(400, 'invalid', 'Deadlines must be a list of at most 30 items.');
  const seen = new Set<string>();
  const out: DeadlineIn[] = [];
  const maxDate = todayInTz(IST, now + 3 * 366 * DAY);
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'invalid', 'Invalid deadline.');
    const d = raw as Record<string, unknown>;
    if (!(DEADLINE_TYPES as readonly string[]).includes(d.type as string)) throw new HttpError(400, 'invalid', 'Unknown deadline type.');
    if (!isValidDateStr(d.date) || d.date < '2000-01-01' || d.date > maxDate) throw new HttpError(400, 'invalid', 'A deadline date is invalid or too far in the future.');
    const time = d.time === undefined || d.time === null || d.time === '' ? null : d.time;
    if (time !== null && !isValidTimeStr(time)) throw new HttpError(400, 'invalid', 'A deadline time must look like 23:59.');
    const key = `${d.type}|${d.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      type: d.type as DeadlineIn['type'], date: d.date, time, sourceText: str(d.sourceText, 'sourceText', { max: 300 }),
      primary: d.primary === true, verified: d.verified !== false,
    });
  }
  const ends = out.filter((d) => d.type === 'app_end');
  for (const d of out) d.primary = false;
  const flagged = (v as Record<string, unknown>[]).find((x) => x.primary === true && x.type === 'app_end');
  const chosen = (flagged && ends.find((e) => e.date === flagged.date)) || [...ends].sort((a, b) => b.date.localeCompare(a.date))[0];
  if (chosen) chosen.primary = true;
  return out;
}

// One statement for all rows (json_each), so a long list of dates costs a single query.
function deadlineStatements(env: Env, adId: string, userId: string, list: DeadlineIn[]) {
  if (!list.length) return [];
  const rows = list.map((d) => ({ id: crypto.randomUUID(), t: d.type, d: d.date, h: d.time, p: d.primary ? 1 : 0, s: d.sourceText || null, v: d.verified ? 1 : 0 }));
  return [env.DB.prepare(
    `INSERT INTO deadlines (id, ad_id, user_id, type, date, time, is_primary, source_text, verified)
     SELECT json_extract(value, '$.id'), ?, ?, json_extract(value, '$.t'), json_extract(value, '$.d'), json_extract(value, '$.h'), json_extract(value, '$.p'), json_extract(value, '$.s'), json_extract(value, '$.v') FROM json_each(?)`,
  ).bind(adId, userId, JSON.stringify(rows))];
}

async function upsertOrg(env: Env, userId: string, name: string): Promise<number | null> {
  const clean = name.trim();
  if (!clean) return null;
  const key = clean.toLowerCase().replace(/\s+/g, ' ');
  const row = await env.DB.prepare(
    `INSERT INTO organisations (user_id, name, name_key) VALUES (?, ?, ?)
     ON CONFLICT(user_id, name_key) DO UPDATE SET name = excluded.name RETURNING id`,
  ).bind(userId, clean, key).first<{ id: number }>();
  return row?.id ?? null;
}

async function adDetail(env: Env, userId: string, id: string, now: number) {
  const ad = await loadAd(env, userId, id);
  const [dl, rem, notes] = await Promise.all([
    env.DB.prepare('SELECT type, date, time, is_primary, source_text, verified FROM deadlines WHERE ad_id = ? ORDER BY date').bind(id).all<{
      type: string; date: string; time: string | null; is_primary: number; source_text: string | null; verified: number }>(),
    env.DB.prepare(
      'SELECT id, kind, offset_days, fire_at, custom_time, enabled, status, sent_at, last_error FROM reminders WHERE ad_id = ? ORDER BY offset_days DESC, kind',
    ).bind(id).all<{ id: string; kind: string; offset_days: number; fire_at: number; custom_time: string | null; enabled: number; status: string; sent_at: number | null; last_error: string | null }>(),
    env.DB.prepare('SELECT id, title, body, kind, delivery, created_at FROM notifications WHERE ad_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 10')
      .bind(id, userId).all(),
  ]);
  return {
    ...adDto(ad, now),
    calendar: await calendarState(env, userId, id),
    deadlines: dl.results.map((d) => ({ type: d.type, date: d.date, time: d.time, primary: d.is_primary === 1, sourceText: d.source_text ?? '', verified: d.verified === 1 })),
    reminders: rem.results.map((r) => ({
      id: r.id, kind: r.kind, offsetDays: r.offset_days, fireAt: r.fire_at, customTime: r.custom_time, enabled: r.enabled === 1,
      status: r.status, sentAt: r.sent_at, note: r.last_error,
    })),
    notifications: notes.results,
  };
}

// ---------- validation of advertisement fields ----------
function readAdFields(b: Record<string, unknown>, partial: boolean) {
  const f: Record<string, unknown> = {};
  const has = (k: string) => b[k] !== undefined;
  if (!partial || has('title')) f.title = str(b.title, 'Title', { min: 3, max: 200, required: true });
  if (!partial || has('organisation')) f.organisation = str(b.organisation, 'Organisation', { max: 120 });
  if (!partial || has('adNumber')) f.adNumber = str(b.adNumber, 'Advertisement number', { max: 60 });
  if (!partial || has('category')) {
    if (b.category !== undefined && !isCategory(b.category)) throw new HttpError(400, 'invalid', `Category must be one of ${CATEGORIES.join(', ')}.`);
    f.category = (b.category as string) ?? 'govt_job';
  }
  if (!partial || has('notificationUrl')) f.notificationUrl = urlOrNull(b.notificationUrl, 'Advertisement link');
  if (!partial || has('applicationUrl')) f.applicationUrl = urlOrNull(b.applicationUrl, 'Application link');
  if (!partial || has('notes')) f.notes = str(b.notes, 'Notes', { max: 2000 });
  if (!partial || has('resultDate')) {
    const r = b.resultDate ?? '';
    if (r !== '' && !isValidDateStr(r)) throw new HttpError(400, 'invalid', 'The result date is invalid.');
    f.resultDate = r || null;
  }
  if (has('status')) {
    if (!(STATUSES as readonly string[]).includes(b.status as string)) throw new HttpError(400, 'invalid', 'Unknown status.');
    f.status = b.status;
  }
  return f;
}

// ---------- handlers ----------
export async function handleApi(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;
  const now = Date.now();

  try {
    if (path === '/api/health') return json({ ok: true, time: now });

    const identity = await authenticate(req, env);
    const uid = identity.uid;
    await ensureUser(env, identity, now);
    await rememberOrigin(env, url.origin);

    const gRes = await handleGoogle(env, uid, path, method, now);
    if (gRes) return gRes;

    // ----- bootstrap -----
    if (method === 'GET' && path === '/api/bootstrap') {
      const [prefs, devices, unread, vapid, times] = await Promise.all([
        getPrefs(env, uid),
        env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').bind(uid).first<{ n: number }>(),
        env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL AND delivery <> ?').bind(uid, 'test').first<{ n: number }>(),
        getVapid(env),
        env.DB.prepare('SELECT EXISTS(SELECT 1 FROM pref_times WHERE user_id = ?1 AND enabled = 1) OR EXISTS(SELECT 1 FROM slot_times WHERE user_id = ?1 AND enabled = 1) AS n').bind(uid).first<{ n: number }>(),
      ]);
      return json({
        user: { id: uid, email: identity.email }, preferences: prefsDto(prefs, now),
        devices: devices?.n ?? 0, unread: unread?.n ?? 0, vapidPublicKey: vapid.publicKey, hasTimes: !!times?.n, now,
      });
    }

    // ----- extraction -----
    if (method === 'POST' && path === '/api/extract') {
      const b = await readJson(req);
      const target = str(b.url, 'Link', { required: true, max: 2048 });
      const limit = Number(env.DAILY_EXTRACT_LIMIT || 40);
      const day = todayInTz(IST, now);
      const used = await env.DB.prepare(
        'INSERT INTO usage (user_id, day, extracts) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET extracts = extracts + 1 RETURNING extracts',
      ).bind(uid, day).first<{ extracts: number }>();
      if ((used?.extracts ?? 0) > limit) {
        throw new HttpError(429, 'limit', `Daily limit of ${limit} automatic extractions reached. Use manual entry, or try again tomorrow.`, { manual: true });
      }
      let page;
      try {
        page = await fetchPage(target);
      } catch (e) {
        if (e instanceof FetchError) throw new HttpError(422, e.code, e.message, { manual: true });
        throw e;
      }
      const extraction = extractFromHtml(page.html, page.finalUrl, now);
      if (!extraction.primary && env.AI) {
        const guess = await aiProposeDeadline(env.AI, page.html, extraction);
        if (guess) {
          extraction.deadlines.push(guess);
          extraction.primary = guess;
          extraction.aiUsed = true;
          extraction.warnings = extraction.warnings.filter((w) => !w.startsWith('No reliable'));
          extraction.warnings.push('This last date was suggested by AI and is unverified. Check it against the source line shown below.');
        }
      }
      const keys = [...new Set([normalizeUrlKey(page.finalUrl), normalizeUrlKey(target)])];
      const existing = await env.DB.prepare(
        `SELECT id, title FROM advertisements WHERE user_id = ? AND url_key IN (${keys.map(() => '?').join(',')}) LIMIT 1`,
      ).bind(uid, ...keys).first<{ id: string; title: string }>();
      return json({ extraction, existing: existing ?? null });
    }

    // Text read from a PDF in the browser; the same rules pick out the dates. Nothing is saved until the user confirms.
    if (method === 'POST' && path === '/api/extract-text') {
      const b = await readJson(req, 400_000);
      const text = str(b.text, 'PDF text', { required: true, max: 120_000 });
      return json({ extraction: extractFromText(text, now), existing: null });
    }

    // ----- advertisements -----
    if (path === '/api/ads' && method === 'GET') {
      const rows = (await env.DB.prepare(`${AD_SELECT} WHERE a.user_id = ? ORDER BY a.created_at DESC LIMIT 500`).bind(uid).all<AdJoined>()).results;
      return json({ ads: rows.map((r) => adDto(r, now)), now });
    }

    if (path === '/api/ads' && method === 'POST') {
      const b = await readJson(req);
      const f = readAdFields(b, false);
      const source = (SOURCES as readonly string[]).includes(b.source as string) ? (b.source as string) : 'manual';
      const status = (f.status as string) ?? 'not_applied';
      const deadlines = parseDeadlines(b.deadlines, now);
      const primary = deadlines.find((d) => d.primary) ?? null;
      const force = b.force === true;

      let urlKey: string | null = null;
      if (source !== 'manual' && f.notificationUrl) {
        urlKey = normalizeUrlKey(f.notificationUrl as string);
        const dup = await env.DB.prepare('SELECT id, title FROM advertisements WHERE user_id = ? AND url_key = ?').bind(uid, urlKey).first<{ id: string; title: string }>();
        if (dup) {
          if (!force) throw new HttpError(409, 'duplicate', 'You have already saved this advertisement.', { existing: dup });
          urlKey = null; // user explicitly wants a second copy
        }
      }
      if (primary && !force) {
        const dup = await env.DB.prepare(
          `SELECT a.id, a.title FROM advertisements a JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1
            WHERE a.user_id = ? AND lower(a.title) = lower(?) AND d.date = ? LIMIT 1`,
        ).bind(uid, f.title as string, primary.date).first<{ id: string; title: string }>();
        if (dup) throw new HttpError(409, 'duplicate', 'An advertisement with the same name and last date already exists.', { existing: dup });
      }

      const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM advertisements WHERE user_id = ?').bind(uid).first<{ n: number }>();
      if ((count?.n ?? 0) >= 500) throw new HttpError(400, 'limit', 'You have reached the 500 advertisement limit. Delete old ones first.');

      const orgId = await upsertOrg(env, uid, f.organisation as string);
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO advertisements (id, user_id, org_id, title, ad_number, category, notification_url, application_url, url_key, notes, source, status, created_at, updated_at, result_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(id, uid, orgId, f.title, f.adNumber || null, f.category, f.notificationUrl, f.applicationUrl, urlKey, f.notes || null, source, status, now, now, f.resultDate),
        ...deadlineStatements(env, id, uid, deadlines),
      ]);
      await rebuildReminders(env, uid, id, { deadlineChanged: true }, now);
      return json(await adDetail(env, uid, id, now), 201);
    }

    const adMatch = /^\/api\/ads\/([0-9a-f-]{36})(\/pause)?$/.exec(path);
    if (adMatch) {
      const id = adMatch[1];
      if (adMatch[2]) {
        if (method !== 'POST') throw new HttpError(405, 'method', 'Method not allowed.');
        const b = await readJson(req);
        const days = Number(b.days);
        if (!Number.isInteger(days) || days < 0 || days > 60) throw new HttpError(400, 'invalid', 'Pause must be between 0 and 60 days.');
        await loadAd(env, uid, id);
        await env.DB.prepare('UPDATE advertisements SET paused_until = ?, updated_at = ? WHERE id = ? AND user_id = ?')
          .bind(days ? now + days * DAY : null, now, id, uid).run();
        return json(await adDetail(env, uid, id, now));
      }
      if (method === 'GET') {
        // Opening an advertisement always shows reminders that match the user's current preferences.
        const cur = await loadAd(env, uid, id);
        const p = await getPrefs(env, uid);
        if (cur.reminders_synced_at < p.updated_at && isActiveStatus(cur.status)) await rebuildReminders(env, uid, id, {}, now + 1);
        return json(await adDetail(env, uid, id, now));
      }
      if (method === 'DELETE') {
        await loadAd(env, uid, id);
        await env.DB.batch([
          env.DB.prepare('DELETE FROM alarms WHERE ad_id = ? AND user_id = ?').bind(id, uid),
          env.DB.prepare('DELETE FROM slot_reminders WHERE ad_id = ? AND user_id = ?').bind(id, uid),
          env.DB.prepare('DELETE FROM slot_times WHERE ad_id = ? AND user_id = ?').bind(id, uid),
          env.DB.prepare('DELETE FROM reminders WHERE ad_id = ? AND user_id = ?').bind(id, uid),
          env.DB.prepare('DELETE FROM deadlines WHERE ad_id = ? AND user_id = ?').bind(id, uid),
          env.DB.prepare('DELETE FROM advertisements WHERE id = ? AND user_id = ?').bind(id, uid),
        ]);
        return json({ ok: true });
      }
      if (method === 'PATCH') {
        const current = await loadAd(env, uid, id);
        const b = await readJson(req);
        const f = readAdFields(b, true);
        const stmts: D1PreparedStatement[] = [];
        const sets: string[] = [];
        const vals: unknown[] = [];
        const map: Record<string, string> = {
          title: 'title', adNumber: 'ad_number', category: 'category', notificationUrl: 'notification_url',
          applicationUrl: 'application_url', notes: 'notes', status: 'status', resultDate: 'result_date',
        };
        for (const [k, col] of Object.entries(map)) {
          if (k in f) { sets.push(`${col} = ?`); vals.push(f[k] === '' ? null : f[k]); }
        }
        if ('organisation' in f) { sets.push('org_id = ?'); vals.push(await upsertOrg(env, uid, f.organisation as string)); }
        let deadlineChanged = false;
        if (b.deadlines !== undefined) {
          const list = parseDeadlines(b.deadlines, now);
          const np = list.find((d) => d.primary) ?? null;
          deadlineChanged = (np?.date ?? null) !== current.d_date || (np?.time ?? null) !== current.d_time;
          stmts.push(env.DB.prepare('DELETE FROM deadlines WHERE ad_id = ? AND user_id = ?').bind(id, uid), ...deadlineStatements(env, id, uid, list));
        }
        sets.push('updated_at = ?');
        vals.push(now);
        stmts.unshift(env.DB.prepare(`UPDATE advertisements SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...vals, id, uid));
        await env.DB.batch(stmts);
        if (deadlineChanged || 'status' in f) await rebuildReminders(env, uid, id, { deadlineChanged }, now);
        return json(await adDetail(env, uid, id, now));
      }
    }

    // ----- extra reminder times (several per day) -----
    const tm = /^\/api\/ads\/([0-9a-f-]{36})\/times(?:\/([0-9a-f-]{36}))?$/.exec(path);
    if (tm) {
      const [, adId, slotId] = tm;
      await loadAd(env, uid, adId);
      const b = method === 'POST' || method === 'PATCH' ? await readJson(req) : {};
      if (method === 'POST' && !slotId) {
        if (!isValidTimeStr(b.time)) throw new HttpError(400, 'invalid', 'Time must look like 18:00.');
        const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM slot_times WHERE ad_id = ?').bind(adId).first<{ n: number }>();
        if ((n?.n ?? 0) >= MAX_EXTRA_TIMES) throw new HttpError(400, 'limit', `You can add up to ${MAX_EXTRA_TIMES} extra times per examination (free-plan safety limit).`);
        if (await env.DB.prepare('SELECT id FROM slot_times WHERE ad_id = ? AND time = ?').bind(adId, b.time).first()) throw new HttpError(409, 'duplicate', 'That time is already added.');
        await env.DB.prepare('INSERT INTO slot_times (id, ad_id, user_id, time, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)').bind(crypto.randomUUID(), adId, uid, b.time, now).run();
      } else if (method === 'PATCH' && slotId) {
        const sets: string[] = []; const vals: unknown[] = [];
        if (b.time !== undefined) {
          if (!isValidTimeStr(b.time)) throw new HttpError(400, 'invalid', 'Time must look like 18:00.');
          if (await env.DB.prepare('SELECT id FROM slot_times WHERE ad_id = ? AND time = ? AND id <> ?').bind(adId, b.time, slotId).first()) throw new HttpError(409, 'duplicate', 'That time is already added.');
          sets.push('time = ?'); vals.push(b.time);
        }
        if (b.enabled !== undefined) { if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'invalid', 'enabled must be true or false.'); sets.push('enabled = ?'); vals.push(b.enabled ? 1 : 0); }
        if (!sets.length) throw new HttpError(400, 'invalid', 'Nothing to change.');
        const r = await env.DB.prepare(`UPDATE slot_times SET ${sets.join(', ')} WHERE id = ? AND ad_id = ? AND user_id = ?`).bind(...vals, slotId, adId, uid).run();
        if (!r.meta.changes) throw new HttpError(404, 'not_found', 'Reminder time not found.');
      } else if (method === 'DELETE' && slotId) {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM slot_reminders WHERE slot_id = ? AND user_id = ?').bind(slotId, uid),
          env.DB.prepare('DELETE FROM slot_times WHERE id = ? AND ad_id = ? AND user_id = ?').bind(slotId, adId, uid),
        ]);
      } else throw new HttpError(405, 'method', 'Method not allowed.');
      await rebuildReminders(env, uid, adId, {}, now);
      return json({ times: await listTimes(env, uid, adId) });
    }

    // ----- own alarms (exact date and time, several per day) -----
    const am = /^\/api\/ads\/([0-9a-f-]{36})\/alarms(?:\/([0-9a-f-]{36}))?$/.exec(path);
    if (am) {
      const [, adId, alarmId] = am;
      await loadAd(env, uid, adId);
      if (method === 'POST' && !alarmId) {
        const b = await readJson(req);
        if (typeof b.date !== 'string' || !isValidDateStr(b.date) || !isValidTimeStr(b.time)) throw new HttpError(400, 'invalid', 'Choose a valid date and time.');
        const label = str(b.label, 'Label', { max: 80 }).trim();
        const tz = (await getPrefs(env, uid)).timezone;
        const fireAt = zonedToEpoch(b.date, b.time as string, tz);
        if (fireAt <= now + 60_000) throw new HttpError(400, 'invalid', 'That time has already passed. Choose a time in the future.');
        if (fireAt > now + 366 * 86_400_000) throw new HttpError(400, 'invalid', 'Choose a time within the next year.');
        const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM alarms WHERE ad_id = ? AND status = 'scheduled'").bind(adId).first<{ n: number }>();
        if ((n?.n ?? 0) >= 20) throw new HttpError(400, 'limit', 'You can keep up to 20 upcoming alarms per examination.');
        if (await env.DB.prepare('SELECT id FROM alarms WHERE ad_id = ? AND fire_at = ?').bind(adId, fireAt).first()) throw new HttpError(409, 'duplicate', 'You already have an alarm at that exact time.');
        await env.DB.prepare('INSERT INTO alarms (id, ad_id, user_id, fire_at, label, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), adId, uid, fireAt, label || null, now).run();
        return json({ ok: true }, 201);
      }
      if (method === 'PATCH' && alarmId) {
        const b = await readJson(req);
        if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'invalid', 'enabled must be true or false.');
        const r = await env.DB.prepare('UPDATE alarms SET enabled = ? WHERE id = ? AND ad_id = ? AND user_id = ?').bind(b.enabled ? 1 : 0, alarmId, adId, uid).run();
        if (!r.meta.changes) throw new HttpError(404, 'not_found', 'Alarm not found.');
        return json({ ok: true });
      }
      if (method === 'DELETE' && alarmId) {
        await env.DB.prepare('DELETE FROM alarms WHERE id = ? AND ad_id = ? AND user_id = ?').bind(alarmId, adId, uid).run();
        return json({ ok: true });
      }
      throw new HttpError(405, 'method', 'Method not allowed.');
    }

    // ----- daily reminder times for every examination (any number, any time) -----
    const gt = /^\/api\/times(?:\/([0-9a-f-]{36}))?$/.exec(path);
    if (gt) {
      const tid = gt[1];
      if (method === 'GET' && !tid) return json({ times: await listGlobalTimes(env, uid) });
      if (method === 'POST' && !tid) {
        const b = await readJson(req);
        if (!isValidTimeStr(b.time)) throw new HttpError(400, 'invalid', 'Time must look like 18:00.');
        const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM pref_times WHERE user_id = ?').bind(uid).first<{ n: number }>();
        if ((n?.n ?? 0) >= MAX_EXTRA_TIMES) throw new HttpError(400, 'limit', `Up to ${MAX_EXTRA_TIMES} daily times are allowed.`);
        if (await env.DB.prepare('SELECT id FROM pref_times WHERE user_id = ? AND time = ?').bind(uid, b.time).first()) throw new HttpError(409, 'duplicate', 'That time is already added.');
        await env.DB.prepare('INSERT INTO pref_times (id, user_id, time, enabled, created_at) VALUES (?, ?, ?, 1, ?)').bind(crypto.randomUUID(), uid, b.time, now).run();
      } else if (method === 'PATCH' && tid) {
        const b = await readJson(req);
        if (typeof b.enabled !== 'boolean') throw new HttpError(400, 'invalid', 'enabled must be true or false.');
        const r = await env.DB.prepare('UPDATE pref_times SET enabled = ? WHERE id = ? AND user_id = ?').bind(b.enabled ? 1 : 0, tid, uid).run();
        if (!r.meta.changes) throw new HttpError(404, 'not_found', 'Time not found.');
      } else if (method === 'DELETE' && tid) {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM slot_reminders WHERE slot_id = ? AND user_id = ?').bind(tid, uid),
          env.DB.prepare('DELETE FROM pref_times WHERE id = ? AND user_id = ?').bind(tid, uid),
        ]);
      } else throw new HttpError(405, 'method', 'Method not allowed.');
      // Applies to every examination: nearest deadlines are rebuilt now, the rest by the scheduler.
      await env.DB.prepare('UPDATE user_preferences SET updated_at = ? WHERE user_id = ?').bind(now, uid).run();
      await reconcile(env, { userId: uid, limit: 1 }, now); // the scheduler rebuilds the others within minutes
      return json({ times: await listGlobalTimes(env, uid) });
    }

    // The app calls this after a settings change until nothing is left, so every examination is updated within seconds.
    if (path === '/api/reminders/sync' && method === 'POST') {
      await reconcile(env, { userId: uid, limit: 2 }, now);
      return json({ pending: await pendingCount(env, uid) });
    }

    // ----- reminders -----
    if (path === '/api/reminders' && method === 'GET') {
      const active = ACTIVE_STATUSES.map((s) => `'${s}'`).join(',');
      const rows = (await env.DB.prepare(
        `SELECT r.id, r.ad_id, r.kind, r.offset_days, r.fire_at, r.custom_time, r.enabled, a.title, a.paused_until AS ad_paused,
                o.name AS organisation, d.date AS d_date, d.time AS d_time
           FROM reminders r JOIN advertisements a ON a.id = r.ad_id
           JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1
           LEFT JOIN organisations o ON o.id = a.org_id
          WHERE r.user_id = ? AND r.status = 'scheduled' AND a.status IN (${active})
          ORDER BY r.fire_at ASC LIMIT 200`,
      ).bind(uid).all<{ id: string; ad_id: string; kind: string; offset_days: number; fire_at: number; custom_time: string | null; enabled: number; title: string; ad_paused: number | null; organisation: string | null; d_date: string; d_time: string | null }>()).results;
      const times = (await env.DB.prepare('SELECT id, ad_id, time, enabled FROM slot_times WHERE user_id = ? ORDER BY time').bind(uid).all<{ id: string; ad_id: string; time: string; enabled: number }>()).results;
      const alarms = (await env.DB.prepare("SELECT id, ad_id, fire_at, label, enabled FROM alarms WHERE user_id = ? AND status = 'scheduled' ORDER BY fire_at LIMIT 200").bind(uid).all<{ id: string; ad_id: string; fire_at: number; label: string | null; enabled: number }>()).results;
      const exams = (await env.DB.prepare(
        `SELECT a.id, a.title, o.name AS organisation, d.date, d.time FROM advertisements a
           JOIN deadlines d ON d.ad_id = a.id AND d.is_primary = 1 LEFT JOIN organisations o ON o.id = a.org_id
          WHERE a.user_id = ? AND a.status IN (${active}) AND d.date >= ? ORDER BY d.date LIMIT 500`,
      ).bind(uid, todayInTz(IST, now)).all<{ id: string; title: string; organisation: string | null; date: string; time: string | null }>()).results;
      return json({
        exams: exams.map((x) => ({ adId: x.id, title: x.title, organisation: x.organisation ?? '', deadline: { date: x.date, time: x.time } })),
        alarms: alarms.map((x) => ({ id: x.id, adId: x.ad_id, fireAt: x.fire_at, label: x.label ?? '', enabled: x.enabled === 1 })),
        times: times.map((t) => ({ id: t.id, adId: t.ad_id, time: t.time, enabled: t.enabled === 1 })),
        reminders: rows.map((r) => ({
          id: r.id, adId: r.ad_id, kind: r.kind, offsetDays: r.offset_days, fireAt: r.fire_at, customTime: r.custom_time,
          enabled: r.enabled === 1, title: r.title, organisation: r.organisation ?? '', deadline: { date: r.d_date, time: r.d_time },
          paused: !!r.ad_paused && r.ad_paused > now,
        })),
        now,
      });
    }
    const remMatch = /^\/api\/reminders\/([0-9a-f-]{36})$/.exec(path);
    if (remMatch && method === 'PATCH') {
      const b = await readJson(req);
      const row = await env.DB.prepare('SELECT id, ad_id, status FROM reminders WHERE id = ? AND user_id = ?').bind(remMatch[1], uid).first<{ id: string; ad_id: string; status: string }>();
      if (!row) throw new HttpError(404, 'not_found', 'Reminder not found.');
      if (row.status === 'sent') throw new HttpError(400, 'invalid', 'This reminder has already been sent.');
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (b.enabled !== undefined) {
        if (b.enabled !== null && typeof b.enabled !== 'boolean') throw new HttpError(400, 'invalid', 'enabled must be true, false or null.');
        sets.push('enabled_override = ?'); vals.push(b.enabled === null ? null : b.enabled ? 1 : 0);
      }
      if (b.time !== undefined) {
        if (b.time !== null && !isValidTimeStr(b.time)) throw new HttpError(400, 'invalid', 'Time must look like 09:00.');
        sets.push('custom_time = ?'); vals.push(b.time);
      }
      if (!sets.length) throw new HttpError(400, 'invalid', 'Nothing to change.');
      await env.DB.prepare(`UPDATE reminders SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...vals, row.id, uid).run();
      await rebuildReminders(env, uid, row.ad_id, {}, now);
      return json(await adDetail(env, uid, row.ad_id, now));
    }

    // ----- notification history -----
    if (path === '/api/notifications' && method === 'GET') {
      const rows = (await env.DB.prepare(
        'SELECT id, ad_id, kind, title, body, url, delivery, device_count, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 200',
      ).bind(uid).all()).results;
      return json({ notifications: rows });
    }
    if (path === '/api/notifications/read' && method === 'POST') {
      const b = await readJson(req);
      if (b.all === true) {
        await env.DB.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').bind(now, uid).run();
      } else if (Array.isArray(b.ids) && b.ids.length <= 100 && b.ids.every((x) => typeof x === 'string')) {
        await env.DB.batch((b.ids as string[]).map((nid) => env.DB.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').bind(now, nid, uid)));
      } else throw new HttpError(400, 'invalid', 'Provide ids or all:true.');
      return json({ ok: true });
    }
    if (path === '/api/notifications' && method === 'DELETE') {
      await env.DB.prepare('DELETE FROM notifications WHERE user_id = ?').bind(uid).run();
      return json({ ok: true });
    }

    // ----- calendar: every saved date of the user's examinations in a range -----
    if (path === '/api/calendar' && method === 'GET') {
      const u = new URL(req.url); const from = u.searchParams.get('from') ?? ''; const to = u.searchParams.get('to') ?? '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new HttpError(400, 'invalid', 'from and to must be dates (YYYY-MM-DD).');
      const rows = (await env.DB.prepare(
        `SELECT a.id, a.title, a.status, d.type, d.date, d.time FROM deadlines d JOIN advertisements a ON a.id = d.ad_id
          WHERE d.user_id = ? AND d.date BETWEEN ? AND ? ORDER BY d.date, d.time LIMIT 500`,
      ).bind(uid, from, to).all<{ id: string; title: string; status: string; type: string; date: string; time: string | null }>()).results;
      return json({ events: rows.map((r) => ({ adId: r.id, title: r.title, status: r.status, type: r.type, date: r.date, time: r.time })) });
    }

    // ----- profile -----
    if (path === '/api/profile' && method === 'GET') {
      const u = await env.DB.prepare('SELECT full_name, phone, username FROM users WHERE id = ?').bind(uid).first<{ full_name: string | null; phone: string | null; username: string | null }>();
      return json({ email: identity.email, fullName: u?.full_name ?? '', phone: u?.phone ?? '', username: u?.username ?? '' });
    }
    if (path === '/api/profile' && method === 'PUT') {
      const b = await readJson(req);
      const fullName = str(b.fullName, 'Name', { max: 80 }).trim();
      const phone = str(b.phone, 'Mobile number', { max: 20 }).trim();
      const username = str(b.username, 'Username', { max: 30 }).trim().toLowerCase();
      if (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) throw new HttpError(400, 'invalid', 'Enter a valid mobile number, digits only (a leading + is fine).');
      if (username && !/^[a-z0-9_.]{3,30}$/.test(username)) throw new HttpError(400, 'invalid', 'Username: 3 to 30 letters, numbers, dots or underscores.');
      if (username && (await env.DB.prepare('SELECT id FROM users WHERE username = ? AND id <> ?').bind(username, uid).first())) throw new HttpError(409, 'taken', 'That username is already taken.');
      await env.DB.prepare('UPDATE users SET full_name = ?, phone = ?, username = ? WHERE id = ?').bind(fullName || null, phone || null, username || null, uid).run();
      return json({ email: identity.email, fullName, phone, username });
    }

    // ----- preferences -----
    if (path === '/api/preferences' && method === 'GET') return json(prefsDto(await getPrefs(env, uid), now));
    if (path === '/api/preferences' && method === 'PUT') {
      const b = await readJson(req);
      const cur = await getPrefs(env, uid);
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (b.timezone !== undefined) { if (!isValidTz(b.timezone)) throw new HttpError(400, 'invalid', 'Unknown time zone.'); sets.push('timezone = ?'); vals.push(b.timezone); }
      if (b.enabledKinds !== undefined) {
        if (!Array.isArray(b.enabledKinds) || !b.enabledKinds.every((k) => (ALL_KINDS as string[]).includes(k as string))) throw new HttpError(400, 'invalid', 'Invalid reminder selection.');
        sets.push('enabled_kinds = ?'); vals.push(JSON.stringify(b.enabledKinds));
      }
      if (b.finalRepeat !== undefined) { if (typeof b.finalRepeat !== 'boolean') throw new HttpError(400, 'invalid', 'finalRepeat must be true or false.'); sets.push('final_repeat = ?'); vals.push(b.finalRepeat ? 1 : 0); }
      if (b.sound !== undefined) { if (b.sound !== 'default' && b.sound !== 'silent') throw new HttpError(400, 'invalid', 'Invalid sound option.'); sets.push('sound = ?'); vals.push(b.sound); }
      if (b.vibrate !== undefined) { if (typeof b.vibrate !== 'boolean') throw new HttpError(400, 'invalid', 'vibrate must be true or false.'); sets.push('vibrate = ?'); vals.push(b.vibrate ? 1 : 0); }
      if (b.theme !== undefined) { if (!['light', 'dark', 'system'].includes(b.theme as string)) throw new HttpError(400, 'invalid', 'Invalid theme.'); sets.push('theme = ?'); vals.push(b.theme); }
      if (b.pauseDays !== undefined) {
        const d = Number(b.pauseDays);
        if (!Number.isInteger(d) || d < 0 || d > 60) throw new HttpError(400, 'invalid', 'Pause must be between 0 and 60 days.');
        sets.push('paused_until = ?'); vals.push(d ? now + d * DAY : null);
      }
      if (!sets.length) return json(prefsDto(cur, now));
      sets.push('updated_at = ?'); vals.push(now);
      await env.DB.prepare(`UPDATE user_preferences SET ${sets.join(', ')} WHERE user_id = ?`).bind(...vals, uid).run();
      await reconcile(env, { userId: uid, limit: 1 }, now); // the scheduler rebuilds the others within minutes // nearest deadlines first; the rest are rebuilt by the scheduler or when opened
      return json(prefsDto(await getPrefs(env, uid), now));
    }

    // ----- push subscriptions -----
    if (path === '/api/push/subscribe' && method === 'POST') {
      const b = await readJson(req);
      const endpoint = str(b.endpoint, 'endpoint', { required: true, max: 1024 });
      const keys = (b.keys ?? {}) as Record<string, unknown>;
      const p256dh = str(keys.p256dh, 'p256dh', { required: true, max: 200 });
      const auth = str(keys.auth, 'auth', { required: true, max: 100 });
      if (!isAllowedPushEndpoint(endpoint, env.PUSH_ALLOW_LOCAL === 'true')) throw new HttpError(400, 'invalid', 'Unsupported push service.');
      const id = await sha256Hex(endpoint);
      await env.DB.prepare(
        `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent`,
      ).bind(id, uid, endpoint, p256dh, auth, (req.headers.get('user-agent') || '').slice(0, 200), now).run();
      await env.DB.prepare(
        `DELETE FROM push_subscriptions WHERE user_id = ? AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 10)`,
      ).bind(uid, uid).run();
      return json({ ok: true });
    }
    if (path === '/api/push/subscribe' && method === 'DELETE') {
      const b = await readJson(req);
      const endpoint = str(b.endpoint, 'endpoint', { required: true, max: 1024 });
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').bind(endpoint, uid).run();
      return json({ ok: true });
    }
    if (path === '/api/push/test' && method === 'POST') {
      const used = await env.DB.prepare(
        'INSERT INTO usage (user_id, day, tests) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET tests = tests + 1 RETURNING tests',
      ).bind(uid, todayInTz(IST, now)).first<{ tests: number }>();
      if ((used?.tests ?? 0) > 10) throw new HttpError(429, 'limit', 'Test notification limit reached for today.');
      const subs = (await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').bind(uid).all<{ id: string; endpoint: string; p256dh: string; auth: string }>()).results;
      if (!subs.length) throw new HttpError(400, 'no_device', 'No device is registered for notifications yet. Turn notifications on first.');
      const vapid = await getVapid(env);
      const subject = await getSubject(env);
      const msg = buildMessage({ kind: 'd1', offsetDays: 1, name: 'Test Exam 2026', deadlineDate: todayInTz(IST, now + DAY), deadlineTime: null });
      const nid = crypto.randomUUID();
      const payload = {
        title: '✅ Test notification', body: `Notifications work on this device. A real reminder looks like this: "${msg.body}"`,
        urgent: false, kind: 'test', tag: 'test', url: '/settings', applyUrl: null, notificationId: nid, silent: false, vibrate: true,
      };
      const results = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, subject, { urgency: 'high', ttl: 600 })));
      const gone = subs.filter((_, i) => results[i].gone);
      const stmts = gone.map((s) => env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(s.id));
      const okCount = results.filter((r) => r.ok).length;
      stmts.push(env.DB.prepare(
        `INSERT INTO notifications (id, user_id, ad_id, reminder_id, kind, title, body, url, delivery, device_count, created_at, read_at)
         VALUES (?, ?, NULL, NULL, 'test', ?, ?, '/settings', 'test', ?, ?, ?)`,
      ).bind(nid, uid, payload.title, 'Test notification sent from Settings.', okCount, now, now));
      await env.DB.batch(stmts);
      return json({ sent: okCount, failed: results.length - okCount, removed: gone.length, statuses: results.map((r) => r.status) });
    }

    // ----- export / delete account -----
    if (path === '/api/export' && method === 'GET') {
      const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
      const ads = (await env.DB.prepare(`${AD_SELECT} WHERE a.user_id = ? ORDER BY a.created_at DESC`).bind(uid).all<AdJoined>()).results;
      const dls = (await env.DB.prepare('SELECT ad_id, type, date, time, is_primary, source_text FROM deadlines WHERE user_id = ? ORDER BY date').bind(uid).all<{ ad_id: string; type: string; date: string; time: string | null; is_primary: number; source_text: string | null }>()).results;
      const byAd = new Map<string, typeof dls>();
      for (const d of dls) byAd.set(d.ad_id, [...(byAd.get(d.ad_id) ?? []), d]);
      if (format === 'json') {
        const payload = {
          exportedAt: new Date(now).toISOString(),
          advertisements: ads.map((a) => ({ ...adDto(a, now), deadlines: (byAd.get(a.id) ?? []).map((d) => ({ type: d.type, date: d.date, time: d.time, primary: d.is_primary === 1 })) })),
        };
        return new Response(JSON.stringify(payload, null, 2), {
          headers: { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="job-reminder-export.json"', 'cache-control': 'no-store' },
        });
      }
      const cols = ['id', 'title', 'organisation', 'ad_number', 'category', 'status', 'last_date', 'closing_time', 'application_start', 'fee_last_date', 'exam_date', 'advertisement_url', 'application_url', 'notes', 'added_on'];
      const lines = [cols.join(',')];
      for (const a of ads) {
        const d = byAd.get(a.id) ?? [];
        const find = (t: string) => d.find((x) => x.type === t)?.date ?? '';
        lines.push([
          a.id, a.title, a.organisation, a.ad_number, a.category, a.status, a.d_date, a.d_time, find('app_start'), find('fee_payment'), find('exam'),
          a.notification_url, a.application_url, a.notes, new Date(a.created_at).toISOString(),
        ].map(csvCell).join(','));
      }
      return new Response(lines.join('\r\n'), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="job-reminder-export.csv"', 'cache-control': 'no-store' },
      });
    }
    if (path === '/api/account' && method === 'DELETE') {
      const b = await readJson(req);
      if (b.confirm !== 'DELETE') throw new HttpError(400, 'invalid', 'Type DELETE to confirm.');
      await env.DB.batch([
        env.DB.prepare('DELETE FROM pref_times WHERE user_id = ?').bind(uid),
        env.DB.prepare("UPDATE google_tokens SET status = 'disconnecting' WHERE user_id = ?").bind(uid),
        env.DB.prepare('DELETE FROM gcal_events WHERE user_id = ?1 AND NOT EXISTS (SELECT 1 FROM google_tokens WHERE user_id = ?1)').bind(uid),
        env.DB.prepare('DELETE FROM user_quals WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM job_bookmarks WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM notifications WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM alarms WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM slot_reminders WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM slot_times WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM reminders WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM deadlines WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM advertisements WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM organisations WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM user_preferences WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM usage WHERE user_id = ?').bind(uid),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(uid),
      ]);
      seenUsers.delete(uid);
      return json({ ok: true });
    }

    throw new HttpError(404, 'not_found', 'Not found.');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code, message: e.message, ...(e.extra ?? {}) }, e.status);
    console.error('api_error', req.method, path, e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    return json({ error: 'server_error', message: 'Something went wrong on the server. Please try again.' }, 500);
  }
}

export function prefsDto(p: PrefsRow, now: number) {
  return {
    timezone: p.timezone, enabledKinds: parseKinds(p.enabled_kinds) as ReminderKind[],
    finalRepeat: p.final_repeat === 1, sound: p.sound, vibrate: p.vibrate === 1, theme: p.theme,
    pausedUntil: p.paused_until && p.paused_until > now ? p.paused_until : null,
  };
}

async function listTimes(env: Env, userId: string, adId: string) {
  const rows = (await env.DB.prepare('SELECT id, time, enabled FROM slot_times WHERE ad_id = ? AND user_id = ? ORDER BY time').bind(adId, userId).all<{ id: string; time: string; enabled: number }>()).results;
  return rows.map((t) => ({ id: t.id, adId, time: t.time, enabled: t.enabled === 1 }));
}

async function listGlobalTimes(env: Env, userId: string) {
  const rows = (await env.DB.prepare('SELECT id, time, enabled FROM pref_times WHERE user_id = ? ORDER BY time').bind(userId).all<{ id: string; time: string; enabled: number }>()).results;
  return rows.map((t) => ({ id: t.id, time: t.time, enabled: t.enabled === 1 }));
}
