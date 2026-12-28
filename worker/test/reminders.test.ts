import { describe, expect, it } from 'vitest';
import { buildMessage, computeReminders, deadlineEndEpoch, MAIN_KINDS, type ReminderKind } from '../src/reminders';
import { IST, addDays, daysBetween, todayInTz, zonedToEpoch } from '../src/time';

const base = {
  deadlineTime: null as string | null,
  defaultTime: '09:00',
  tz: IST,
  enabledKinds: MAIN_KINDS,
  finalRepeat: false,
};
const NOW = zonedToEpoch('2026-11-08', '10:00', IST);

describe('time helpers', () => {
  it('converts IST wall-clock time to the right UTC instant (+05:30)', () => {
    expect(new Date(zonedToEpoch('2026-12-30', '09:00', IST)).toISOString()).toBe('2026-12-30T03:30:00.000Z');
  });
  it('handles zones with DST', () => {
    // 09:00 New York on 2026-07-01 is EDT (UTC-4)
    expect(new Date(zonedToEpoch('2026-07-01', '09:00', 'America/New_York')).toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(new Date(zonedToEpoch('2026-12-01', '09:00', 'America/New_York')).toISOString()).toBe('2026-12-01T14:00:00.000Z');
  });
  it('date arithmetic crosses month/year/leap boundaries', () => {
    expect(addDays('2026-12-30', -10)).toBe('2026-12-20');
    expect(addDays('2027-01-05', -10)).toBe('2026-12-26');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(daysBetween('2026-11-08', '2026-12-30')).toBe(52);
  });
  it("todayInTz uses the zone's calendar date", () => {
    // 2026-11-08 20:00 UTC is already 9 Nov 01:30 in IST
    expect(todayInTz(IST, Date.UTC(2026, 10, 8, 20, 0))).toBe('2026-11-09');
  });
});

describe('seven-stage reminder schedule', () => {
  it('creates exactly the 7 reminders on the dates from the spec (30 Dec 2026 example)', () => {
    const r = computeReminders({ ...base, deadlineDate: '2026-12-30', now: NOW });
    expect(r).toHaveLength(7);
    expect(r.map((x) => x.kind)).toEqual(['d10', 'd7', 'd5', 'd3', 'd2', 'd1', 'd0']);
    const dates = r.map((x) => new Date(x.fireAt + 5.5 * 3600_000).toISOString().slice(0, 10));
    expect(dates).toEqual(['2026-12-20', '2026-12-23', '2026-12-25', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']);
    expect(r.every((x) => x.status === 'scheduled' && x.enabled)).toBe(true);
    // default time 9:00 AM IST = 03:30 UTC
    expect(r.every((x) => new Date(x.fireAt).toISOString().endsWith('T03:30:00.000Z'))).toBe(true);
  });

  it('uses the configured notification time', () => {
    const r = computeReminders({ ...base, deadlineDate: '2026-12-30', now: NOW, defaultTime: '18:15' });
    expect(new Date(r[0].fireAt).toISOString()).toBe('2026-12-20T12:45:00.000Z');
  });

  it('uses the chosen time exactly, moving it only if it falls at or after the closing time', () => {
    const day0 = (defaultTime: string) => computeReminders({ ...base, deadlineDate: '2026-12-30', deadlineTime: '17:00', now: NOW, defaultTime }).find((x) => x.kind === 'd0')!;
    expect(day0('16:30').fireAt).toBe(zonedToEpoch('2026-12-30', '16:30', IST));
    expect(day0('23:00').fireAt).toBe(zonedToEpoch('2026-12-30', '16:00', IST));
  });

  it('creates nothing when the user has chosen no time (no default schedule)', () => {
    expect(computeReminders({ ...base, defaultTime: null, deadlineDate: '2026-12-30', now: NOW, finalRepeat: true })).toEqual([]);
    const own = computeReminders({ ...base, defaultTime: null, deadlineDate: '2026-12-30', now: NOW, overrides: { d1: { time: '23:00' } } });
    expect(own.map((x) => x.kind)).toEqual(['d1']);
  });

  it('adds the optional repeat on the final date, later the same day', () => {
    const r = computeReminders({ ...base, deadlineDate: '2026-12-30', now: NOW, finalRepeat: true });
    expect(r).toHaveLength(8);
    const rep = r.find((x) => x.kind === 'd0r')!;
    const d0 = r.find((x) => x.kind === 'd0')!;
    expect(rep.fireAt - d0.fireAt).toBe(4 * 3600_000);
  });

  it('never schedules anything for a deadline that has passed', () => {
    const r = computeReminders({ ...base, deadlineDate: '2026-11-01', now: NOW, finalRepeat: true });
    expect(r.every((x) => x.status === 'skipped')).toBe(true);
  });

  it('still schedules the last-day reminder on the deadline day itself, until the day ends', () => {
    const early = zonedToEpoch('2026-11-08', '08:00', IST);
    expect(computeReminders({ ...base, deadlineDate: '2026-11-08', now: early }).find((x) => x.kind === 'd0')!.status).toBe('scheduled');
    const late = zonedToEpoch('2026-11-09', '00:05', IST);
    expect(computeReminders({ ...base, deadlineDate: '2026-11-08', now: late }).every((x) => x.status === 'skipped')).toBe(true);
  });

  it('never sends a passed time at some other moment', () => {
    const r = computeReminders({ ...base, deadlineDate: '2026-11-12', now: NOW }); // now is 10:00, chosen time 09:00
    const by = Object.fromEntries(r.map((x) => [x.kind, x]));
    expect(by.d5.status).toBe('skipped');
    expect(by.d3.status).toBe('scheduled');
    expect(r.every((x) => x.status !== 'scheduled' || x.fireAt > NOW)).toBe(true);
  });

  it('does not re-send reminders that were already delivered when rebuilding for the same deadline', () => {
    const sent = new Set<ReminderKind>(['d10', 'd7', 'd5']);
    const r = computeReminders({ ...base, deadlineDate: '2026-11-12', now: NOW, alreadySent: sent });
    expect(r.filter((x) => x.status === 'sent').map((x) => x.kind)).toEqual(['d10', 'd7', 'd5']);
    expect(r.filter((x) => x.note === 'catch_up')).toHaveLength(0);
  });

  it('respects per-reminder disable / custom time overrides and preferences', () => {
    const r = computeReminders({
      ...base, deadlineDate: '2026-12-30', now: NOW,
      enabledKinds: ['d7', 'd1', 'd0'],
      overrides: { d1: { time: '20:00' }, d7: { enabled: false }, d10: { enabled: true } },
    });
    const by = Object.fromEntries(r.map((x) => [x.kind, x]));
    expect(by.d10.enabled).toBe(true); // forced on by override
    expect(by.d7.enabled).toBe(false); // forced off by override
    expect(by.d5.enabled).toBe(false); // not in preferences
    expect(by.d1.customTime).toBe('20:00');
    expect(new Date(by.d1.fireAt).toISOString()).toBe('2026-12-29T14:30:00.000Z');
  });

  it('deadline change moves every remaining reminder', () => {
    const a = computeReminders({ ...base, deadlineDate: '2026-12-30', now: NOW });
    const b = computeReminders({ ...base, deadlineDate: '2027-01-10', now: NOW });
    expect(b[0].fireAt - a[0].fireAt).toBe(11 * 86_400_000);
    expect(b[6].fireAt - a[6].fireAt).toBe(11 * 86_400_000);
  });

  it('computes the deadline end correctly', () => {
    expect(new Date(deadlineEndEpoch('2026-12-30', null)).toISOString()).toBe('2026-12-30T18:29:59.999Z');
    expect(new Date(deadlineEndEpoch('2026-12-30', '17:00')).toISOString()).toBe('2026-12-30T11:30:59.999Z');
  });
});

describe('notification messages', () => {
  const m = (kind: ReminderKind, offsetDays: number) =>
    buildMessage({ kind, offsetDays, name: 'Test Exam 2026', deadlineDate: '2026-12-30', deadlineTime: null });
  it('final day message is urgent and explicit', () => {
    const x = m('d0', 0);
    expect(x.body).toBe('URGENT: Today is the LAST DATE to apply for Test Exam 2026. Complete your application immediately!');
    expect(x.urgent).toBe(true);
  });
  it('one-day message matches the spec wording', () => {
    expect(m('d1', 1).body).toContain("REMINDER: Only 1 day remaining to apply for Test Exam 2026. Don't miss the deadline!");
  });
  it('multi-day message names the remaining days and date', () => {
    const x = m('d7', 7);
    expect(x.title).toContain('7 days left');
    expect(x.body).toContain('30 Dec 2026');
  });
});
