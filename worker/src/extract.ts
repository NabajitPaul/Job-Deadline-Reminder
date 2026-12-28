// Advertisement information extraction. Rule-based first (deterministic, free, offline-testable);
// an optional AI step may only *propose* a date that is then verified against the page text.
import { classify, findDates, parseTimeAfter, parseTimeBefore, type Classified, type Confidence, type DeadlineType } from './dates';
import { inferCategory, inferOrganisation, type Category } from './categories';
import { parseHtml, type ParsedPage } from './html';

export interface ExtractedDeadline {
  type: DeadlineType;
  date: string;
  time: string | null;
  confidence: Confidence;
  evidence: string; // the exact line of the page this came from, for user verification
  source: 'rules' | 'ai';
}

export interface Extraction {
  url: string;
  title: string;
  organisation: string;
  adNumber: string;
  category: Category;
  applicationUrl: string | null;
  notificationUrl: string;
  notes: string;
  deadlines: ExtractedDeadline[];
  primary: ExtractedDeadline | null;
  ambiguous: boolean;
  warnings: string[];
  aiUsed: boolean;
  resultDate: string | null;
}

const CONF_SCORE: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

function cleanTitle(p: ParsedPage): string {
  const raw = p.ogTitle || p.h1[0] || p.title;
  if (!raw) return '';
  const parts = raw.split(/\s+[|–—-]\s+|\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return raw.slice(0, 200);
  const good = parts.find((s) => /\d{4}|recruit|exam|notif|vacanc|apply|advert|posts?/i.test(s));
  return (good ?? parts[0]).slice(0, 200);
}

function trimSentence(seg: string): string {
  const cut = Math.max(seg.lastIndexOf('. '), seg.lastIndexOf('; '), seg.lastIndexOf('! '), seg.lastIndexOf('? '));
  const tail = cut >= 0 ? seg.slice(cut + 2) : seg;
  return (tail.length >= 8 ? tail : seg).slice(-170);
}

const CONNECTOR = /^[\s\-–—,;:&|/()]*(to|and|till|until|upto|up to|through|thru)?[\s\-–—,;:&|/()]*$/i;

export function extractDeadlines(text: string): ExtractedDeadline[] {
  const lines = text.split('\n');
  const out: ExtractedDeadline[] = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (line.length > 2000) continue;
    const dates = findDates(line);
    if (!dates.length) continue;
    const prevLine = li > 0 ? lines[li - 1] : '';
    const cls: Classified[] = [];
    const linked: boolean[] = [];

    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      const prevEnd = i > 0 ? dates[i - 1].end : 0;
      const nextStart = i < dates.length - 1 ? dates[i + 1].start : line.length;
      const rawPre = line.slice(prevEnd, d.start);
      linked[i] = i > 0 && CONNECTOR.test(rawPre);
      const ctxHasApp = /\bappl(y|ication|ications|ying)\b|registration|submission/i.test(line.slice(0, d.start));
      let c = classify(trimSentence(rawPre), ctxHasApp);
      if (c.type === 'other' || c.type === 'app_range') {
        const post = classify(line.slice(d.end, nextStart).slice(0, 120), ctxHasApp);
        if (post.type !== 'other' && post.type !== 'app_range') c = post;
      }
      if (c.type === 'other' && prevLine && prevLine.length < 120 && findDates(prevLine).length === 0) {
        const pc = classify(prevLine, false);
        if (pc.type !== 'other' && pc.type !== 'app_range') c = { type: pc.type, confidence: 'low' };
      }
      cls.push(c);
    }

    // Ranges such as "Application dates: 01/12/2026 to 30/12/2026".
    for (let i = 1; i < dates.length; i++) {
      if (!linked[i]) continue;
      const first = cls[i - 1];
      if (first.type === 'app_range' || first.type === 'app_start') {
        cls[i - 1] = { type: 'app_start', confidence: 'high' };
        cls[i] = { type: 'app_end', confidence: 'high' };
      } else if (first.type !== 'other') {
        cls[i] = first;
      }
    }

    const extended = /extend|revised|re-?open|postpone/i.test(line);
    for (let i = 0; i < dates.length; i++) {
      const c = cls[i];
      if (c.type === 'other' || c.type === 'app_range') continue;
      const d = dates[i];
      const nextStart = i < dates.length - 1 ? dates[i + 1].start : line.length;
      let time: string | null = null;
      if (c.type === 'app_end') {
        time = parseTimeAfter(line.slice(d.end, nextStart)) ?? parseTimeBefore(line.slice(0, d.start));
      }
      out.push({
        type: c.type, date: d.date, time,
        confidence: extended && c.type === 'app_end' && c.confidence !== 'low' ? 'high' : c.confidence,
        evidence: line.slice(0, 240), source: 'rules',
      });
    }
  }
  // De-duplicate identical type+date, keeping the strongest evidence.
  const best = new Map<string, ExtractedDeadline>();
  for (const d of out) {
    const k = `${d.type}|${d.date}`;
    const cur = best.get(k);
    if (!cur || CONF_SCORE[d.confidence] > CONF_SCORE[cur.confidence] || (!cur.time && d.time)) best.set(k, d);
  }
  return [...best.values()];
}

export function pickPrimary(deadlines: ExtractedDeadline[], text: string): { primary: ExtractedDeadline | null; ambiguous: boolean } {
  const ends = deadlines.filter((d) => d.type === 'app_end');
  if (!ends.length) return { primary: null, ambiguous: false };
  const ext = (d: ExtractedDeadline) => (/extend|revised|re-?open|postpone/i.test(d.evidence) ? 1 : 0);
  const order = new Map(deadlines.map((d, i) => [d, i] as const));
  const sorted = [...ends].sort(
    (a, b) => CONF_SCORE[b.confidence] * 10 + ext(b) - (CONF_SCORE[a.confidence] * 10 + ext(a)) || order.get(a)! - order.get(b)!,
  );
  const distinct = new Set(ends.map((d) => d.date));
  void text;
  return { primary: sorted[0], ambiguous: distinct.size > 1 };
}

function absUrl(href: string, base: string): string | null {
  try {
    const u = new URL(href, base || undefined);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function pickApplicationUrl(p: ParsedPage, base: string): string | null {
  const re = /\b(apply|application|registration|register)\b/i;
  for (const l of p.links) {
    if (re.test(l.text) && !/^(mailto|tel|javascript):/i.test(l.href)) {
      const u = absUrl(l.href, base);
      if (u && !/\.pdf(\?|$)/i.test(u)) return u;
    }
  }
  return null;
}

function pickAdNumber(text: string): string {
  const m = /\b(?:advt|advertisement|notification|notice)\.?\s*(?:no\.?|number|#)\s*[:\-.]?\s*([A-Z0-9][A-Z0-9/\-.()]{2,40})/i.exec(text.slice(0, 20000));
  return m ? m[1].trim().replace(/[.\-/,;:]+$/, '').slice(0, 60) : '';
}

function pickNotes(text: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of text.split('\n')) {
    if (l.length < 20 || l.length > 220 || !/eligib|qualification|age limit|vacanc|no\. of posts|number of posts/i.test(l)) continue;
    const k = l.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
    if (out.length >= 5) break;
  }
  return out.join('\n');
}

/** A result / merit-list date (shown for checking; it is not a reminder date). */
export function findResultDate(text: string): string | null {
  for (const line of text.split('\n')) {
    if (line.length > 500 || !/\bresults?\b|merit\s+list/i.test(line) || /admit\s*card|last\s+date|\bapply/i.test(line)) continue;
    const d = findDates(line);
    if (d.length === 1) return d[0].date;
  }
  return null;
}

export function extractFromHtml(html: string, url: string, now: number): Extraction {
  return analyse(parseHtml(html), url, now);
}

/** Same rules for text taken out of an uploaded PDF. */
export function extractFromText(text: string, now: number): Extraction {
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const heading = lines.slice(0, 60).find((l) => l.length >= 15 && l.length <= 200 && /recruitment|examination|\bexam\b|vacanc|advertisement|notification/i.test(l)
    && !/^(advt|advertisement|notification)\.?\s*(no|number)\b/i.test(l) && findDates(l).length === 0) ?? '';
  const links = lines.flatMap((l) => [...l.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'()|]+/gi)].map((m) => {
    const href = m[0].replace(/[.,;:]+$/, '');
    return { href: /^www\./i.test(href) ? `https://${href}` : href, text: l };
  }));
  return analyse({ title: heading, ogTitle: '', siteName: '', description: '', h1: [], text: lines.join('\n'), links }, '', now);
}

function analyse(page: ParsedPage, url: string, now: number): Extraction {
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  const title = cleanTitle(page);
  const organisation = inferOrganisation(host, page.siteName, page.text);
  const deadlines = extractDeadlines(page.text);
  const { primary, ambiguous } = pickPrimary(deadlines, page.text);
  const warnings: string[] = [];

  if (!title || /^(home|welcome|index)$/i.test(title)) warnings.push('Could not find a clear title. Please type the exam/recruitment name.');
  if (!primary) warnings.push('No reliable application last date was found. Please enter it manually from the notification.');
  else {
    if (primary.confidence === 'low') warnings.push('The last date was found with low confidence. Please check it against the source line shown below.');
    if (ambiguous) warnings.push('Several possible last dates were found. Pick the correct one below.');
    const today = new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);
    if (primary.date < today) warnings.push('This last date has already passed. Check that you opened the current notification.');
    const start = deadlines.find((d) => d.type === 'app_start');
    if (start && start.date > primary.date) warnings.push('The application start date is after the last date. One of them is probably wrong.');
  }

  return {
    url,
    title,
    organisation,
    adNumber: pickAdNumber(page.text),
    category: inferCategory(`${title} ${organisation}`, host),
    applicationUrl: pickApplicationUrl(page, url),
    notificationUrl: url,
    notes: pickNotes(page.text),
    deadlines: deadlines.sort((a, b) => a.date.localeCompare(b.date)),
    primary,
    ambiguous,
    warnings,
    aiUsed: false,
    resultDate: findResultDate(page.text),
  };
}

/**
 * Optional AI help (Cloudflare Workers AI, free daily allowance). It is only asked when the rules found no
 * application deadline, it only sees lines that contain dates, and its answer is accepted only if the chosen
 * line really contains that date and is not clearly a fee/exam/admit-card/etc. line. It can never invent a date.
 */
export async function aiProposeDeadline(
  ai: Ai, html: string, ex: Extraction,
): Promise<ExtractedDeadline | null> {
  const lines = parseHtml(html).text.split('\n').filter((l) => findDates(l).length > 0).slice(0, 40).map((l) => l.slice(0, 200));
  if (!lines.length) return null;
  const prompt =
    'Below are numbered lines from an Indian government recruitment/exam notification page. ' +
    'Which single line states the LAST DATE TO SUBMIT THE APPLICATION (not fee payment, correction, exam, admit card or result)? ' +
    'Reply ONLY with JSON like {"line": 3} or {"line": null} if unsure.\n\n' +
    lines.map((l, i) => `${i}: ${l}`).join('\n');
  try {
    const res = (await ai.run('@cf/meta/llama-3.1-8b-instruct' as never, {
      messages: [{ role: 'user', content: prompt }], max_tokens: 40,
    } as never)) as { response?: string };
    const m = /"line"\s*:\s*(\d+)/.exec(res.response ?? '');
    if (!m) return null;
    const line = lines[Number(m[1])];
    if (!line) return null;
    const c = classify(line, true);
    if (['fee_payment', 'correction', 'exam', 'admit_card', 'doc_verification'].includes(c.type)) return null;
    const dates = findDates(line);
    if (dates.length !== 1) return null;
    if (ex.deadlines.some((d) => d.type === 'app_end' && d.date === dates[0].date)) return null;
    return {
      type: 'app_end', date: dates[0].date,
      time: parseTimeAfter(line.slice(dates[0].end)) ?? parseTimeBefore(line.slice(0, dates[0].start)),
      confidence: 'low', evidence: line.slice(0, 240), source: 'ai',
    };
  } catch {
    return null;
  }
}
