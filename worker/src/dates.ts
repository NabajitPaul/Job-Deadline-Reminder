// Date + deadline-type detection for advertisement text. Pure functions (no I/O).
import { isValidDateStr, pad } from './time';

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MON =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

export interface FoundDate {
  date: string; // YYYY-MM-DD
  start: number;
  end: number;
  raw: string;
}

function mk(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100) return null;
  const s = `${y}-${pad(m)}-${pad(d)}`;
  return isValidDateStr(s) ? s : null;
}

/** Find every calendar date in the text. Indian convention: numeric dates are day-first. */
export function findDates(text: string): FoundDate[] {
  const found: FoundDate[] = [];

  const numeric = /(?<!\d)(\d{1,2})\s?[/\-.]\s?(\d{1,2})\s?[/\-.]\s?(\d{4}|\d{2})(?!\d)/g;
  for (const m of text.matchAll(numeric)) {
    let d = Number(m[1]);
    let mo = Number(m[2]);
    if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // obvious month-first typo
    const s = mk(Number(m[3]), mo, d);
    if (s) found.push({ date: s, start: m.index!, end: m.index! + m[0].length, raw: m[0] });
  }

  const iso = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
  for (const m of text.matchAll(iso)) {
    const s = mk(Number(m[1]), Number(m[2]), Number(m[3]));
    if (s) found.push({ date: s, start: m.index!, end: m.index! + m[0].length, raw: m[0] });
  }

  const dMonY = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-.,]*(?:of\\s+)?${MON}\\b[\\s\\-.,']*(\\d{4}|\\d{2})(?!\\d)`, 'gi');
  for (const m of text.matchAll(dMonY)) {
    const s = mk(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]));
    if (s) found.push({ date: s, start: m.index!, end: m.index! + m[0].length, raw: m[0] });
  }

  const monDY = new RegExp(`\\b${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(\\d{4})(?!\\d)`, 'gi');
  for (const m of text.matchAll(monDY)) {
    const s = mk(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2]));
    if (s) found.push({ date: s, start: m.index!, end: m.index! + m[0].length, raw: m[0] });
  }

  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: FoundDate[] = [];
  let lastEnd = -1;
  for (const f of found) {
    if (f.start < lastEnd) continue; // overlapping match
    out.push(f);
    lastEnd = f.end;
  }
  return out;
}

function to24(h: number, m: number, suffix: string | undefined): string | null {
  const s = (suffix ?? '').toLowerCase().replace(/[.\s]/g, '');
  if (s.startsWith('p') && h < 12) h += 12;
  if (s.startsWith('a') && h === 12) h = 0;
  if (h > 23 || m > 59) return null;
  return `${pad(h)}:${pad(m)}`;
}

/** Closing time mentioned right after a date, e.g. "30/12/2026 up to 11:59 PM". */
export function parseTimeAfter(after: string): string | null {
  const a = after.slice(0, 45);
  const hm = /(?:^|[\s,(\-–])(\d{1,2})\s*([:.])\s*(\d{2})\s*(a\.?m\.?|p\.?m\.?|hrs?\.?|hours)?(?![\d/\-])/i.exec(a);
  if (hm && (hm[2] === ':' || hm[4])) return to24(Number(hm[1]), Number(hm[3]), hm[4]);
  const h = /(?:^|[\s,(\-–])(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/i.exec(a);
  if (h) return to24(Number(h[1]), 0, h[2]);
  return null;
}

/** Closing time stated *before* the date, e.g. "up to 11:59 PM on 30/12/2026". */
export function parseTimeBefore(before: string): string | null {
  const b = before.slice(-34);
  const hm = /(\d{1,2})\s*[:.]\s*(\d{2})\s*(a\.?m\.?|p\.?m\.?|hrs?\.?|hours)?\s*(?:on|of)\s*$/i.exec(b);
  if (hm) return to24(Number(hm[1]), Number(hm[2]), hm[3]);
  const h = /(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\s*(?:on|of)\s*$/i.exec(b);
  if (h) return to24(Number(h[1]), 0, h[2]);
  return null;
}

export type DeadlineType =
  | 'app_start' | 'app_end' | 'fee_payment' | 'correction' | 'exam'
  | 'admit_card' | 'doc_verification' | 'other';
export type Confidence = 'high' | 'medium' | 'low';
export type Classified = { type: DeadlineType | 'app_range'; confidence: Confidence };

const FEE = /\bfees?\b|\bpayment\b|challan/;
const CORRECTION = /\b(corrections?|edit(ing)?|modif(y|ication)|withdraw(al)?|rectification)\b/;
const ADMIT = /admit\s*card|hall\s*ticket|call\s*letter|e-?admit|city\s+intimation/;
const DOCV = /document\s+verification|certificate\s+verification|\bdv\b|physical\s+(standard|efficiency|test|measurement)|\bpet\b|\bpst\b|interview|medical\s+exam/;
const RESULT = /\bresults?\b|merit\s+list|answer\s*key|cut[\s-]?off/;
const EXAM = /\b(exam(ination)?s?|written\s+test|cbt|computer\s+based|test\s+date|prelim(inary)?|mains?|tier[\s-]?(i|ii|1|2)|skill\s+test|typing\s+test|date\s+of\s+test)\b/;
const END_STRONG = /last\s+(date|day)|closing|closes?\b|close\s+date|end\s+date|\bends?\b|deadline|due\s+date|expires?/;
const END_WEAK = /\btill\b|\buntil\b|\bupto\b|up\s+to|\bby\b|\bbefore\b/;
const START_WORD = /\bstart(s|ing)?\b|\bbegin(s|ning)?\b|commenc|\bopen(s|ing)?\b|\bfrom\b/;
const START_STRONG = /start(ing)?\s+date|commencement|opening\s+date|date\s+of\s+(start|commencement)/;
const APPW = /\bappl(y|ication|ications|ying)\b|registration|register|online\s+(form|submission)|submission|enrol/;
const COMBINED = /(appl\w*|registration|submission)[^.]{0,60}(\band\b|&|,|\/|along with)[^.]{0,30}(\bfees?\b|payment)|(\bfees?\b|payment)[^.]{0,40}(\band\b|&|,|\/)[^.]{0,30}(appl\w*|registration|submission)/;

/** Decide what kind of date a snippet of text is describing. `ctxHasApp` = the surrounding line mentions applying. */
export function classify(seg: string, ctxHasApp = false): Classified {
  const s = seg.toLowerCase();
  const hasApp = APPW.test(s) || ctxHasApp;
  const endStrong = END_STRONG.test(s);
  const endWeak = END_WEAK.test(s);

  if (FEE.test(s)) {
    // "last date for online application and payment of fee" is the application deadline too.
    if (endStrong && COMBINED.test(s)) return { type: 'app_end', confidence: 'medium' };
    return { type: 'fee_payment', confidence: 'high' };
  }
  if (CORRECTION.test(s)) return { type: 'correction', confidence: 'high' };
  if (ADMIT.test(s)) return { type: 'admit_card', confidence: 'high' };
  if (DOCV.test(s)) return { type: 'doc_verification', confidence: 'high' };
  if (RESULT.test(s)) return { type: 'other', confidence: 'low' };

  if (endStrong && hasApp) return { type: 'app_end', confidence: 'high' };
  if (endWeak && hasApp && !EXAM.test(s)) return { type: 'app_end', confidence: 'medium' };
  if (START_WORD.test(s) && APPW.test(s) && !endStrong) return { type: 'app_start', confidence: 'high' };
  if (START_STRONG.test(s)) return { type: 'app_start', confidence: 'low' };
  if (endStrong && !EXAM.test(s)) return { type: 'app_end', confidence: 'low' };
  if (EXAM.test(s)) return { type: 'exam', confidence: 'high' };
  if (APPW.test(s)) return { type: 'app_range', confidence: 'medium' };
  return { type: 'other', confidence: 'low' };
}
