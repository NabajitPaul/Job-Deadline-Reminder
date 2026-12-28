import { getToken } from './firebase';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}
export type Category = 'govt_job' | 'ssc' | 'upsc' | 'railway' | 'banking' | 'psu' | 'state' | 'defence' | 'other_exam';
export type Status = 'not_applied' | 'in_progress' | 'applied' | 'payment_pending' | 'completed' | 'not_interested';
export type DeadlineType = 'app_start' | 'app_end' | 'fee_payment' | 'correction' | 'exam' | 'admit_card' | 'doc_verification' | 'other';
export interface Deadline { type: DeadlineType; date: string; time: string | null; primary?: boolean; sourceText?: string; verified?: boolean }
export interface Ad {
  id: string; title: string; organisation: string; adNumber: string; category: Category; notificationUrl: string | null; applicationUrl: string | null;
  notes: string; source: string; status: Status; effectiveStatus: Status | 'expired'; pausedUntil: number | null; createdAt: number; updatedAt: number;
  deadline: { date: string; time: string | null } | null; daysRemaining: number | null; nextReminderAt: number | null;
  resultDate: string | null; dates: { type: DeadlineType; date: string }[];
}
export interface Reminder { id: string; kind: string; offsetDays: number; fireAt: number; customTime: string | null; enabled: boolean; status: string; sentAt: number | null; note: string | null }
export interface AdDetail extends Ad { deadlines: Deadline[]; reminders: Reminder[]; notifications: unknown[]; calendar: 'not_connected' | 'synced' | 'pending' | 'error' | 'none' }
export interface Upcoming { id: string; adId: string; kind: string; offsetDays: number; fireAt: number; enabled: boolean; title: string; organisation: string; deadline: { date: string; time: string | null }; paused: boolean }
export interface Exam { adId: string; title: string; organisation: string; deadline: { date: string; time: string | null } }
export interface SlotTime { id: string; adId: string; time: string; enabled: boolean }
export interface CalEvent { adId: string; title: string; status: string; type: DeadlineType; date: string; time: string | null }
export interface Alarm { id: string; adId: string; fireAt: number; label: string; enabled: boolean }
export interface Prefs { timezone: string; enabledKinds: string[]; finalRepeat: boolean; sound: 'default' | 'silent'; vibrate: boolean; theme: 'light' | 'dark' | 'system'; pausedUntil: number | null }
export interface Extraction {
  url: string; title: string; organisation: string; adNumber: string; category: Category; applicationUrl: string | null; notificationUrl: string; notes: string;
  deadlines: { type: DeadlineType; date: string; time: string | null; confidence: string; evidence: string; source: string }[];
  primary: { date: string; time: string | null; evidence: string; confidence: string } | null; resultDate: string | null; ambiguous: boolean; warnings: string[]; aiUsed: boolean;
}
export interface HistoryItem { id: string; ad_id: string | null; kind: string; title: string; body: string; url: string; delivery: string; device_count: number; created_at: number; read_at: number | null }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method, headers: { authorization: `Bearer ${await getToken()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'Not signed in') throw new ApiError(401, 'unauthorized', 'Please sign in again.');
    throw new ApiError(0, 'network', 'No internet connection. Check your network and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong. Please try again.', data);
  return data as T;
}
/** Reschedules all examinations after a settings change. If it is interrupted, the server's scheduler finishes the job. */
export async function syncReminders(): Promise<void> {
  try {
    for (let i = 0; i < 260; i++) if (!(await call<{ pending: number }>('POST', '/api/reminders/sync', {})).pending) return;
  } catch { /* the scheduler completes it */ }
}

export const api = {
  bootstrap: () => call<{ user: { id: string; email: string | null }; preferences: Prefs; devices: number; unread: number; vapidPublicKey: string; hasTimes: boolean; now: number }>('GET', '/api/bootstrap'),
  ads: () => call<{ ads: Ad[]; now: number }>('GET', '/api/ads'),
  ad: (id: string) => call<AdDetail>('GET', `/api/ads/${id}`),
  createAd: (b: unknown) => call<AdDetail>('POST', '/api/ads', b),
  updateAd: (id: string, b: unknown) => call<AdDetail>('PATCH', `/api/ads/${id}`, b),
  deleteAd: (id: string) => call<{ ok: true }>('DELETE', `/api/ads/${id}`),
  pauseAd: (id: string, days: number) => call<AdDetail>('POST', `/api/ads/${id}/pause`, { days }),
  extract: (url: string) => call<{ extraction: Extraction; existing: { id: string; title: string } | null }>('POST', '/api/extract', { url }),
  extractText: (text: string) => call<{ extraction: Extraction; existing: { id: string; title: string } | null }>('POST', '/api/extract-text', { text }),
  reminders: () => call<{ exams: Exam[]; reminders: Upcoming[]; times: SlotTime[]; alarms: Alarm[]; now: number }>('GET', '/api/reminders'),
  patchReminder: (id: string, b: { enabled?: boolean | null; time?: string | null }) => call<AdDetail>('PATCH', `/api/reminders/${id}`, b),
  addTime: (adId: string, time: string) => call<{ times: SlotTime[] }>('POST', `/api/ads/${adId}/times`, { time }),
  patchTime: (adId: string, id: string, b: { time?: string; enabled?: boolean }) => call<{ times: SlotTime[] }>('PATCH', `/api/ads/${adId}/times/${id}`, b),
  delTime: (adId: string, id: string) => call<{ ok: true }>('DELETE', `/api/ads/${adId}/times/${id}`),
  profile: () => call<{ email: string | null; fullName: string; phone: string; username: string }>('GET', '/api/profile'),
  saveProfile: (b: { fullName: string; phone: string; username: string }) => call<unknown>('PUT', '/api/profile', b),
  calendar: (from: string, to: string) => call<{ events: CalEvent[] }>('GET', `/api/calendar?from=${from}&to=${to}`),
  addAlarm: (adId: string, b: { date: string; time: string; label: string }) => call<{ ok: true }>('POST', `/api/ads/${adId}/alarms`, b),
  patchAlarm: (adId: string, id: string, enabled: boolean) => call<{ ok: true }>('PATCH', `/api/ads/${adId}/alarms/${id}`, { enabled }),
  delAlarm: (adId: string, id: string) => call<{ ok: true }>('DELETE', `/api/ads/${adId}/alarms/${id}`),
  googleStatus: () => call<{ configured: boolean; connected: boolean; status: string | null; events: number; lastSyncAt: number | null; error: string | null }>('GET', '/api/google/status'),
  googleStart: () => call<{ url: string }>('POST', '/api/google/start', {}),
  googleDisconnect: () => call<{ ok: true }>('POST', '/api/google/disconnect', {}),
  globalTimes: () => call<{ times: { id: string; time: string; enabled: boolean }[] }>('GET', '/api/times'),
  addGlobalTime: (time: string) => call<{ times: { id: string; time: string; enabled: boolean }[] }>('POST', '/api/times', { time }),
  patchGlobalTime: (id: string, enabled: boolean) => call<{ times: { id: string; time: string; enabled: boolean }[] }>('PATCH', `/api/times/${id}`, { enabled }),
  delGlobalTime: (id: string) => call<{ times: { id: string; time: string; enabled: boolean }[] }>('DELETE', `/api/times/${id}`),
  notifications: () => call<{ notifications: HistoryItem[] }>('GET', '/api/notifications'),
  markRead: () => call<{ ok: true }>('POST', '/api/notifications/read', { all: true }),
  clearHistory: () => call<{ ok: true }>('DELETE', '/api/notifications'),
  prefs: (b: Partial<Prefs> & { pauseDays?: number }) => call<Prefs>('PUT', '/api/preferences', b),
  subscribe: (sub: unknown) => call<{ ok: true }>('POST', '/api/push/subscribe', sub),
  unsubscribe: (endpoint: string) => call<{ ok: true }>('DELETE', '/api/push/subscribe', { endpoint }),
  testPush: () => call<{ sent: number; failed: number; removed: number }>('POST', '/api/push/test', {}),
  deleteAccount: () => call<{ ok: true }>('DELETE', '/api/account', { confirm: 'DELETE' }),
  async download(format: 'csv' | 'json') {
    const res = await fetch(`/api/export?format=${format}`, { headers: { authorization: `Bearer ${await getToken()}` } });
    if (!res.ok) throw new ApiError(res.status, 'error', 'Could not export your data.');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = `job-reminder-export.${format}`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
};
