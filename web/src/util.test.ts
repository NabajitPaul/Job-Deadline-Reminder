import { describe, expect, it } from 'vitest';
import { daysText, fmtDate, fmtTime, tone } from './util';

const ad = (days: number | null, status = 'not_applied') => ({ daysRemaining: days, effectiveStatus: status as never, deadline: days === null ? null : { date: '2026-12-30', time: null } });
describe('deadline colours', () => {
  it('maps days remaining to the required colours', () => {
    expect(tone(ad(30))).toBe('green'); expect(tone(ad(11))).toBe('green'); expect(tone(ad(10))).toBe('yellow'); expect(tone(ad(5))).toBe('yellow');
    expect(tone(ad(4))).toBe('orange'); expect(tone(ad(2))).toBe('orange'); expect(tone(ad(1))).toBe('red'); expect(tone(ad(0))).toBe('dark');
    expect(tone(ad(-1))).toBe('grey'); expect(tone(ad(3, 'expired'))).toBe('grey'); expect(tone(ad(3, 'applied'))).toBe('done');
  });
  it('writes plain labels', () => { expect(daysText(ad(0))).toBe('LAST DAY'); expect(daysText(ad(1))).toBe('1 day left'); expect(daysText(ad(7))).toBe('7 days left'); expect(daysText(ad(null))).toBe('No date'); });
  it('formats dates and times', () => { expect(fmtDate('2026-12-30')).toBe('30 Dec 2026'); expect(fmtTime('09:00')).toBe('9:00 AM'); expect(fmtTime('23:59')).toBe('11:59 PM'); });
});
