import { describe, expect, it } from 'vitest';
import type { Ad } from './api';
import { GROUPS, inGroup } from './groups';

const T = '2026-12-28';
const ad = (id: string, p: Partial<Ad> & { end?: string | null }) => ({ id, status: 'not_applied', effectiveStatus: p.status ?? 'not_applied', dates: [], resultDate: null, deadline: p.end ? { date: p.end, time: null } : null, ...p }) as unknown as Ad;
const ads = [
  ad('soon', { end: '2026-12-30' }),
  ad('today', { end: T }),
  ad('later', { end: '2027-02-01', dates: [{ type: 'app_start', date: '2027-01-05' }] }),
  ad('closedApplied', { end: '2026-12-01', status: 'applied', dates: [{ type: 'admit_card', date: '2026-12-20' }, { type: 'exam', date: '2027-01-10' }] }),
  ad('done', { end: '2026-10-01', status: 'completed', resultDate: '2026-12-01' }),
];
const ids = (k: Parameters<typeof inGroup>[1]) => inGroup(ads, k, T).map((a) => a.id);

describe('dashboard categories', () => {
  it('has all twelve', () => expect(GROUPS).toHaveLength(12));
  it('puts records in every category they belong to', () => {
    expect(ids('saved')).toHaveLength(5);
    expect(ids('upcoming')).toEqual(['later']);
    expect(ids('urgent')).toEqual(['soon', 'today']);
    expect(ids('due-today')).toEqual(['today']);
    expect(ids('applied')).toEqual(['closedApplied', 'done']);
    expect(ids('expired')).toEqual(['closedApplied', 'done']);
    expect(ids('not-applied')).toEqual(['soon', 'today', 'later']);
    expect(ids('open')).toEqual(['soon', 'today']);
    expect(ids('admit-card')).toEqual(['closedApplied']);
    expect(ids('exam')).toEqual(['closedApplied']);
    expect(ids('result')).toEqual(['done']);
    expect(ids('completed')).toEqual(['done']);
  });
  it('never lists a record twice', () => expect(inGroup([ads[0], ads[0]], 'saved', T)).toHaveLength(1));
});
