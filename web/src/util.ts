import type { Ad, Category, Status } from './api';

export const CATEGORY_LABEL: Record<Category, string> = {
  govt_job: 'Government jobs', ssc: 'SSC', upsc: 'UPSC', railway: 'Railway', banking: 'Banking', psu: 'PSU', state: 'State government', defence: 'Defence', other_exam: 'Other exams',
};
export const STATUS_LABEL: Record<Status | 'expired', string> = {
  not_applied: 'Not applied', in_progress: 'Application in progress', applied: 'Applied successfully', payment_pending: 'Payment pending',
  completed: 'Application completed', expired: 'Deadline expired', not_interested: 'Not interested',
};
export const DONE: string[] = ['applied', 'completed', 'not_interested'];

export type Tone = 'green' | 'yellow' | 'orange' | 'red' | 'dark' | 'grey' | 'done';
export function tone(ad: Pick<Ad, 'daysRemaining' | 'effectiveStatus' | 'deadline'>): Tone {
  if (DONE.includes(ad.effectiveStatus)) return 'done';
  if (!ad.deadline || ad.effectiveStatus === 'expired' || (ad.daysRemaining ?? 0) < 0) return 'grey';
  const d = ad.daysRemaining!;
  return d === 0 ? 'dark' : d === 1 ? 'red' : d <= 4 ? 'orange' : d <= 10 ? 'yellow' : 'green';
}
export function daysText(ad: Pick<Ad, 'daysRemaining' | 'effectiveStatus' | 'deadline'>): string {
  if (!ad.deadline) return 'No date';
  if (DONE.includes(ad.effectiveStatus)) return STATUS_LABEL[ad.effectiveStatus];
  const d = ad.daysRemaining!;
  return ad.effectiveStatus === 'expired' || d < 0 ? 'Closed' : d === 0 ? 'LAST DAY' : d === 1 ? '1 day left' : `${d} days left`;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  const [y, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
}
export const fmtTime = (t: string | null) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
export const fmtWhen = (ms: number) =>
  new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
export const safeHref = (u: string | null | undefined) => (u && /^https?:\/\//i.test(u) ? u : undefined);
export const REMINDER_LABEL: Record<string, string> = { d10: '10 days before', d7: '7 days before', d5: '5 days before', d3: '3 days before', d2: '2 days before', d1: '1 day before', d0: 'On the last date', d0r: 'Last-date repeat' };
/** Lower-case, letters and digits only: "SSC-CGL", "ssc cgl" and "SSCCGL" all become "ssccgl". */
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
export const looseMatch = (hay: string, q: string) => {
  const h = norm(hay), t = q.trim();
  return !t || h.includes(norm(t)) || t.split(/\s+/).every((w) => h.includes(norm(w)));
};
export const timeIn = (ms: number, tz: string) =>
  new Date(ms).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
