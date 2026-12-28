// The dashboard categories. Membership is worked out from each saved record every time it is shown,
// so it follows dates and statuses automatically. One record can belong to several categories.
import type { Ad } from './api';

export const todayIST = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const datesOf = (a: Pick<Ad, 'dates'>, type: string) => a.dates.filter((d) => d.type === type).map((d) => d.date).sort();
export const isSubmitted = (a: Ad) => a.status === 'applied' || a.status === 'completed';
const isPending = (a: Ad) => !isSubmitted(a) && a.status !== 'not_interested';
export const isPast = (a: Ad, today: string) => a.effectiveStatus === 'expired' || (!!a.deadline && a.deadline.date < today);

export type GroupKey = 'saved' | 'upcoming' | 'urgent' | 'applied' | 'due-today' | 'expired' | 'not-applied' | 'open' | 'admit-card' | 'exam' | 'result' | 'completed';
export const GROUPS: { key: GroupKey; label: string; about: string; test: (a: Ad, today: string) => boolean }[] = [
  { key: 'saved', label: 'Saved', about: 'Everything you have saved.', test: () => true },
  { key: 'upcoming', label: 'Upcoming', about: 'Applications that have not opened yet.',
    test: (a, t) => a.status !== 'not_interested' && (datesOf(a, 'app_start')[0] ?? '') > t },
  { key: 'urgent', label: 'Urgent', about: 'Not submitted, and the last date is within 3 days.',
    test: (a, t) => isPending(a) && !isPast(a, t) && !!a.deadline && a.deadline.date <= addDays(t, 3) },
  { key: 'applied', label: 'Applied', about: 'Applications you have submitted.', test: isSubmitted },
  { key: 'due-today', label: 'Due today', about: 'The last date is today.', test: (a, t) => a.status !== 'not_interested' && a.deadline?.date === t },
  { key: 'expired', label: 'Expired', about: 'The last date has passed.', test: isPast },
  { key: 'not-applied', label: 'Not applied', about: 'Still to be submitted, and not yet closed.', test: (a, t) => isPending(a) && !isPast(a, t) },
  { key: 'open', label: 'Application open', about: 'Accepting applications now.',
    test: (a, t) => a.status !== 'not_interested' && !!a.deadline && !isPast(a, t) && (datesOf(a, 'app_start')[0] ?? t) <= t },
  { key: 'admit-card', label: 'Admit card released', about: 'The admit card date has arrived and the exam is not over.',
    test: (a, t) => { const card = datesOf(a, 'admit_card')[0]; const exams = datesOf(a, 'exam'); return !!card && card <= t && (!exams.length || exams[exams.length - 1] >= t); } },
  { key: 'exam', label: 'Exam approaching', about: 'An exam date within the next 30 days.',
    test: (a, t) => a.status !== 'not_interested' && datesOf(a, 'exam').some((d) => d >= t && d <= addDays(t, 30)) },
  { key: 'result', label: 'Result announced', about: 'The result date has arrived.', test: (a, t) => !!a.resultDate && a.resultDate <= t },
  { key: 'completed', label: 'Completed', about: 'Marked "Application completed".', test: (a) => a.status === 'completed' },
];
export const inGroup = (ads: Ad[], key: GroupKey, today = todayIST()) => {
  const g = GROUPS.find((x) => x.key === key)!;
  return [...new Map(ads.map((a) => [a.id, a])).values()].filter((a) => g.test(a, today));
};
