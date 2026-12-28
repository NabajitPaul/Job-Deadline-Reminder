import { describe, expect, it } from 'vitest';
import { classify, findDates, parseTimeAfter, parseTimeBefore } from '../src/dates';
import { extractFromHtml, extractFromText } from '../src/extract';
import { inferCategory } from '../src/categories';

const NOW = Date.UTC(2026, 10, 8, 4, 0); // 8 Nov 2026

describe('date formats', () => {
  const iso = (s: string) => findDates(s).map((d) => d.date);
  it('DD/MM/YYYY', () => expect(iso('Last date: 30/12/2026')).toEqual(['2026-12-30']));
  it('DD-MM-YYYY', () => expect(iso('Last date: 05-01-2027')).toEqual(['2027-01-05']));
  it('DD.MM.YYYY', () => expect(iso('Last date: 5.1.2027')).toEqual(['2027-01-05']));
  it('DD Month YYYY with ordinal and comma', () => expect(iso('on 30th December, 2026')).toEqual(['2026-12-30']));
  it('DD-Mon-YYYY', () => expect(iso('30-Dec-2026')).toEqual(['2026-12-30']));
  it('Month DD, YYYY', () => expect(iso('December 30, 2026')).toEqual(['2026-12-30']));
  it('Sept abbreviation', () => expect(iso('1 Sept 2026')).toEqual(['2026-09-01']));
  it('ISO', () => expect(iso('2026-12-30')).toEqual(['2026-12-30']));
  it('rejects impossible dates', () => expect(iso('31/02/2026 and 45/13/2026')).toEqual([]));
  it('finds several dates in order', () => expect(iso('01/12/2026 to 30 Dec 2026')).toEqual(['2026-12-01', '2026-12-30']));
  it('does not read phone numbers as dates', () => expect(iso('Call 011-23385271 or 1800-123-4567')).toEqual([]));
});

describe('closing time', () => {
  it('after date', () => {
    expect(parseTimeAfter(' up to 11:59 PM')).toBe('23:59');
    expect(parseTimeAfter(' (23:59 hrs)')).toBe('23:59');
    expect(parseTimeAfter(', 5 PM')).toBe('17:00');
    expect(parseTimeAfter(' till 11.45 p.m.')).toBe('23:45');
  });
  it('before date', () => {
    expect(parseTimeBefore('Last date: 11:59 PM on ')).toBe('23:59');
  });
  it('ignores stray numbers', () => {
    expect(parseTimeAfter(' for 2026 vacancies')).toBeNull();
  });
});

describe('deadline classification (never confuse exam date with application deadline)', () => {
  const t = (s: string) => classify(s, false).type;
  it('application last date', () => {
    expect(t('Last date for submission of online application')).toBe('app_end');
    expect(t('Closing date to apply online')).toBe('app_end');
    expect(t('Last Date to Apply')).toBe('app_end');
  });
  it('fee payment is not the application deadline', () => {
    expect(t('Last date for payment of application fee')).toBe('fee_payment');
    expect(t('Last date for making online fee payment')).toBe('fee_payment');
  });
  it('combined application + fee line is the application deadline', () => {
    expect(t('Last date for online application and payment of fee')).toBe('app_end');
  });
  it('correction window, admit card, document verification', () => {
    expect(t('Window for application form correction')).toBe('correction');
    expect(t('Admit card release date')).toBe('admit_card');
    expect(t('Document verification schedule')).toBe('doc_verification');
  });
  it('exam date', () => {
    expect(t('Date of Examination (Tier-I)')).toBe('exam');
    expect(t('Computer Based Test')).toBe('exam');
  });
  it('last date for applying to an examination is still the application deadline', () => {
    expect(t('Last date for submission of application for the examination')).toBe('app_end');
  });
  it('start of applications', () => {
    expect(t('Online application starts from')).toBe('app_start');
  });
});

// Fictional advertisements: invented organisation, exam names and dates.
const TABLE_AD = `<!doctype html><html><head>
<title>Test Combined Recruitment Exam 2026 Notification | National Test Recruitment Board</title>
<meta property="og:site_name" content="National Test Recruitment Board">
<script>var lastDate = "01/01/2099"; alert("Last date 01/01/2099")</script>
<style>.x{content:"05/05/2005"}</style></head><body>
<nav><a href="/">Home</a></nav>
<h1>Test Combined Recruitment Exam 2026 Notification</h1>
<p>Advertisement No. TCRE/2026/01. Eligibility: Graduate from a recognised university. Age limit 18-27 years.</p>
<table>
<tr><td>Important Dates</td><td></td></tr>
<tr><td>Start of online application</td><td>01/12/2026</td></tr>
<tr><td>Last date for submission of online applications</td><td>30/12/2026 up to 11:59 PM</td></tr>
<tr><td>Last date for payment of fee</td><td>31/12/2026</td></tr>
<tr><td>Window for application form correction</td><td>05-01-2027 to 07-01-2027</td></tr>
<tr><td>Date of Computer Based Examination (Tier-I)</td><td>15 February 2027</td></tr>
<tr><td>Admit card release</td><td>February 1, 2027</td></tr>
<tr><td>Document verification</td><td>20/04/2027</td></tr>
</table>
<a href="/pdf/notice.pdf">Download Notification</a>
<a href="https://apply.example.gov.in/register">Apply Online</a>
<img src="x" onerror="alert(1)"><iframe src="https://evil.example"></iframe>
</body></html>`;

describe('full-page extraction', () => {
  const ex = extractFromHtml(TABLE_AD, 'https://trb.example.gov.in/notice/tcre-2026', NOW);

  it('extracts the exam name, organisation, advertisement number and category', () => {
    expect(ex.title).toBe('Test Combined Recruitment Exam 2026 Notification');
    expect(ex.organisation).toBe('National Test Recruitment Board');
    expect(ex.adNumber).toBe('TCRE/2026/01');
    expect(ex.category).toBe('govt_job');
  });
  it('picks the application last date (30/12/2026) with closing time, not exam/fee/correction dates', () => {
    expect(ex.primary).toMatchObject({ type: 'app_end', date: '2026-12-30', time: '23:59', confidence: 'high' });
    expect(ex.ambiguous).toBe(false);
  });
  it('stores every deadline separately with the right type', () => {
    const m = Object.fromEntries(ex.deadlines.map((d) => [`${d.type}:${d.date}`, d]));
    expect(m['app_start:2026-12-01']).toBeTruthy();
    expect(m['fee_payment:2026-12-31']).toBeTruthy();
    expect(m['correction:2027-01-05']).toBeTruthy();
    expect(m['correction:2027-01-07']).toBeTruthy();
    expect(m['exam:2027-02-15']).toBeTruthy();
    expect(m['admit_card:2027-02-01']).toBeTruthy();
    expect(m['doc_verification:2027-04-20']).toBeTruthy();
  });
  it('never reads dates from <script>/<style> (untrusted code is not executed or parsed)', () => {
    expect(ex.deadlines.some((d) => d.date === '2099-01-01' || d.date === '2005-05-05')).toBe(false);
  });
  it('finds the apply link and returns evidence lines for verification', () => {
    expect(ex.applicationUrl).toBe('https://apply.example.gov.in/register');
    expect(ex.primary!.evidence).toContain('Last date for submission of online applications');
  });
  it('captures eligibility notes', () => {
    expect(ex.notes).toMatch(/Graduate/);
  });
});

describe('ambiguous and missing data is reported, never invented', () => {
  it('flags multiple candidate last dates', () => {
    const html = `<h1>Test Recruitment 2026</h1><p>Last date to apply online: 20/12/2026</p><p>Last date to apply online (extended): 31/12/2026</p>`;
    const ex = extractFromHtml(html, 'https://x.example.gov.in/a', NOW);
    expect(ex.ambiguous).toBe(true);
    expect(ex.primary!.date).toBe('2026-12-31'); // extended notice wins
    expect(ex.warnings.join(' ')).toMatch(/Several possible/);
  });
  it('returns no primary deadline when the page only has exam/other dates', () => {
    const html = `<h1>Test Exam 2027</h1><p>Date of examination: 15/02/2027</p><p>Admit card: 01/02/2027</p>`;
    const ex = extractFromHtml(html, 'https://x.example.gov.in/a', NOW);
    expect(ex.primary).toBeNull();
    expect(ex.warnings.join(' ')).toMatch(/No reliable application last date/);
  });
  it('warns when the last date has already passed', () => {
    const html = `<h1>Old Recruitment 2025</h1><p>Last date for online application: 01/03/2026</p>`;
    const ex = extractFromHtml(html, 'https://x.example.gov.in/a', NOW);
    expect(ex.warnings.join(' ')).toMatch(/already passed/);
  });
  it('handles an empty page', () => {
    const ex = extractFromHtml('', 'https://x.example.gov.in/a', NOW);
    expect(ex.primary).toBeNull();
    expect(ex.title).toBe('');
  });
  it('handles date ranges on one line', () => {
    const html = `<p>Online application: 01/12/2026 to 30/12/2026</p>`;
    const ex = extractFromHtml(html, 'https://x.example.gov.in/a', NOW);
    expect(ex.deadlines.find((d) => d.type === 'app_start')!.date).toBe('2026-12-01');
    expect(ex.primary!.date).toBe('2026-12-30');
  });
  it('handles label and date on separate lines', () => {
    const html = `<dl><dt>Last date to apply</dt><dd>30/12/2026</dd></dl>`;
    const ex = extractFromHtml(html, 'https://x.example.gov.in/a', NOW);
    expect(ex.primary!.date).toBe('2026-12-30');
  });
});

describe('category inference', () => {
  it.each([
    ['SSC CGL 2026 notification Staff Selection Commission', 'ssc'],
    ['UPSC Civil Services Examination', 'upsc'],
    ['RRB NTPC recruitment Indian Railways', 'railway'],
    ['IBPS PO 2026', 'banking'],
    ['State Bank of India Clerk', 'banking'],
    ['Agniveer Army recruitment', 'defence'],
    ['ONGC graduate trainee', 'psu'],
    ['Assam Public Service Commission combined exam', 'state'],
    ['Random vacancies notice', 'govt_job'],
  ])('%s -> %s', (blob, cat) => expect(inferCategory(blob)).toBe(cat));
});

describe('PDF text', () => {
  const ex = extractFromText([
    'XYZ Public Service Commission', 'Recruitment of Junior Engineers 2027', 'Advertisement No. XYZ/07/2026',
    'Opening date of online application 10/12/2026', 'Last date for online application 5 January 2027',
    'Date of written examination 14/03/2027', 'Admit card download from 01/03/2027', 'Declaration of result 20/05/2027',
    'Apply online at www.xyz.example.gov.in',
  ].join('\n'), NOW);
  it('reads the name, dates and apply link', () => {
    expect(ex.title).toBe('Recruitment of Junior Engineers 2027');
    expect(ex.organisation).toContain('Public Service Commission');
    expect(ex.primary).toMatchObject({ date: '2027-01-05' });
    expect(ex.deadlines.map((d) => `${d.type}:${d.date}`)).toEqual(expect.arrayContaining(['app_start:2026-12-10', 'exam:2027-03-14', 'admit_card:2027-03-01']));
    expect(ex.resultDate).toBe('2027-05-20');
    expect(ex.applicationUrl).toBe('https://www.xyz.example.gov.in/');
  });
});

describe('organisation printed in capitals', () => {
  it('is still read from a PDF heading', () => {
    const e = extractFromText('ASSAM PUBLIC SERVICE COMMISSION\nRecruitment of Junior Engineer\nLast date to apply: 25/01/2027', Date.parse('2026-12-28T00:00:00Z'));
    expect(e.organisation).toBe('Assam Public Service Commission');
  });
});
