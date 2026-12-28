// Pure reminder calculation. No I/O, fully unit-tested.
import {
  IST, addDays, formatDateHuman, formatTimeHuman, minutesOf, timeOf, zonedToEpoch,
} from './time';

export const REMINDER_SPECS = [
  { kind: 'd10', offset: 10 },
  { kind: 'd7', offset: 7 },
  { kind: 'd5', offset: 5 },
  { kind: 'd3', offset: 3 },
  { kind: 'd2', offset: 2 },
  { kind: 'd1', offset: 1 },
  { kind: 'd0', offset: 0 },
] as const;

export type ReminderKind = 'd10' | 'd7' | 'd5' | 'd3' | 'd2' | 'd1' | 'd0' | 'd0r';
export const MAIN_KINDS: ReminderKind[] = REMINDER_SPECS.map((s) => s.kind);
export const ALL_KINDS: ReminderKind[] = [...MAIN_KINDS, 'd0r'];

/** Statuses for which reminders should run. */
export const ACTIVE_STATUSES = ['not_applied', 'in_progress', 'payment_pending'] as const;
export const isActiveStatus = (s: string): boolean => (ACTIVE_STATUSES as readonly string[]).includes(s);

export interface Override {
  time?: string | null;
  enabled?: boolean | null;
}

export interface ComputeInput {
  deadlineDate: string; // YYYY-MM-DD, interpreted in Asia/Kolkata
  deadlineTime: string | null; // HH:MM IST closing time, if the notification states one
  now: number;
  /** When the user made the choice now being applied, if it is applied after that moment. */
  since?: number;
  /** The user's earliest chosen reminder time (HH:MM in `tz`), or null if none is chosen: nothing is assumed. */
  defaultTime: string | null;
  tz: string;
  enabledKinds: ReminderKind[];
  finalRepeat: boolean;
  overrides?: Partial<Record<ReminderKind, Override>>;
  /** Kinds already delivered for this exact deadline (so a rebuild never re-sends them). */
  alreadySent?: Set<ReminderKind>;
}

export interface PlannedReminder {
  kind: ReminderKind;
  offsetDays: number;
  fireAt: number;
  customTime: string | null;
  enabledOverride: boolean | null;
  enabled: boolean;
  status: 'scheduled' | 'skipped' | 'sent';
  note: string | null;
}

/** The instant the application window closes (closing time if known, else end of day IST). */
export function deadlineEndEpoch(date: string, time: string | null): number {
  return time ? zonedToEpoch(date, time, IST) + 59_999 : zonedToEpoch(date, '23:59', IST) + 59_999;
}

/** A time that passed within the last moments is still sent by the next one-minute tick. */
const GRACE_MS = 90_000;

export function computeReminders(input: ComputeInput): PlannedReminder[] {
  const { deadlineDate, deadlineTime, now, defaultTime, tz, enabledKinds, finalRepeat } = input;
  const overrides = input.overrides ?? {};
  const alreadySent = input.alreadySent ?? new Set<ReminderKind>();
  const end = deadlineEndEpoch(deadlineDate, deadlineTime);
  const expired = now > end;

  const specs: { kind: ReminderKind; offset: number }[] = [...REMINDER_SPECS];

  const planned: PlannedReminder[] = [];
  for (const spec of specs) {
    const ov = overrides[spec.kind];
    const customTime = ov?.time ?? null;
    const enabledOverride = typeof ov?.enabled === 'boolean' ? ov.enabled : null;
    const enabled = enabledOverride ?? enabledKinds.includes(spec.kind);
    let time = customTime ?? defaultTime;
    if (time === null) continue; // the user has not chosen a time
    // The chosen time is used exactly. Only if it is at/after the closing time on the last day (too late to be
    // of any use) is it moved to one hour before closing.
    if (spec.offset === 0 && deadlineTime && minutesOf(time) >= minutesOf(deadlineTime)) {
      time = timeOf(Math.max(0, minutesOf(deadlineTime) - 60));
    }
    const fireAt = zonedToEpoch(addDays(deadlineDate, -spec.offset), time, tz);
    planned.push({
      kind: spec.kind, offsetDays: spec.offset, fireAt, customTime, enabledOverride, enabled,
      status: 'scheduled', note: null,
    });
  }

  if (finalRepeat) {
    const ov = overrides.d0r;
    const base = ov?.time ?? defaultTime;
    if (base !== null) {
      const capMin = deadlineTime ? minutesOf(deadlineTime) - 30 : 23 * 60;
      const mins = Math.min(minutesOf(defaultTime ?? base) + 240, capMin); // four hours after the first final-day reminder
      if (ov?.time || mins >= minutesOf(base) + 30) {
        const enabledOverride = typeof ov?.enabled === 'boolean' ? ov.enabled : null;
        planned.push({
          kind: 'd0r', offsetDays: 0,
          fireAt: zonedToEpoch(deadlineDate, ov?.time ?? timeOf(mins), tz),
          customTime: ov?.time ?? null, enabledOverride,
          enabled: enabledOverride ?? true, status: 'scheduled', note: null,
        });
      }
    }
  }

  // Resolve status against `now`. A time that has passed is never sent at some other moment.
  for (const p of planned) {
    if (alreadySent.has(p.kind)) { p.status = 'sent'; continue; }
    if (expired || p.fireAt > end) { p.status = 'skipped'; p.note = 'deadline_passed'; continue; }
    if (p.fireAt < (input.since ?? now) - GRACE_MS) { p.status = 'skipped'; p.note = 'past'; }
  }
  return planned;
}

export interface BuiltMessage {
  title: string;
  body: string;
  urgent: boolean;
}

export function buildMessage(opts: {
  kind: ReminderKind;
  offsetDays: number;
  name: string;
  deadlineDate: string;
  deadlineTime: string | null;
}): BuiltMessage {
  const { kind, offsetDays, name, deadlineDate, deadlineTime } = opts;
  const when = `${formatDateHuman(deadlineDate)}${deadlineTime ? `, ${formatTimeHuman(deadlineTime)}` : ''}`;
  if (offsetDays === 0) {
    return {
      title: kind === 'd0r' ? `🚨 STILL OPEN — LAST DATE TODAY: ${name}` : `🚨 LAST DATE TODAY: ${name}`,
      body: `URGENT: Today is the LAST DATE to apply for ${name}. Complete your application immediately!` +
        (deadlineTime ? ` Closes ${formatTimeHuman(deadlineTime)} IST.` : ''),
      urgent: true,
    };
  }
  if (offsetDays === 1) {
    return {
      title: `⏰ 1 day left: ${name}`,
      body: `REMINDER: Only 1 day remaining to apply for ${name}. Don't miss the deadline! (Last date: ${when})`,
      urgent: true,
    };
  }
  return {
    title: `📅 ${offsetDays} days left: ${name}`,
    body: `REMINDER: ${offsetDays} days remaining to apply for ${name}. Last date: ${when}.`,
    urgent: offsetDays <= 3,
  };
}
