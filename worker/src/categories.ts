export const CATEGORIES = [
  'govt_job', 'ssc', 'upsc', 'railway', 'banking', 'psu', 'state', 'defence', 'other_exam',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const isCategory = (v: unknown): v is Category => (CATEGORIES as readonly string[]).includes(v as string);

/** Best-effort category guess from the host + title + organisation. The user can always change it. */
export function inferCategory(blob: string, host = ''): Category {
  const t = `${blob} ${host}`.toLowerCase();
  if (/\bssc\b|staff selection commission|ssc\.gov\.in|ssc\.nic\.in/.test(t)) return 'ssc';
  if (/\bupsc\b|union public service commission/.test(t)) return 'upsc';
  if (/\brrb\b|\brrc\b|\brrb[a-z]*\b|railway|indian railways/.test(t)) return 'railway';
  if (/\bibps\b|\bsbi\b|\brbi\b|\bnabard\b|\bsidbi\b|\bbank\b|banking/.test(t)) return 'banking';
  if (/\barmy\b|\bnavy\b|air\s*force|agniveer|agnipath|defen[cs]e|\bcrpf\b|\bbsf\b|\bcisf\b|\bitbp\b|\bnda\b|\bcds\b|coast guard|assam rifles|\bssb\b/.test(t)) return 'defence';
  if (/\b(ongc|ntpc|bhel|sail|gail|iocl|bpcl|hpcl|coal india|powergrid|hal|bel|psu|public sector|navratna|maharatna|npcil|nhpc)\b/.test(t)) return 'psu';
  if (/\b[a-z]{1,5}psc\b|\bpsc\b|public service commission|state government|state selection|subordinate service|\bsssc\b/.test(t)) return 'state';
  if (/\b(exam|examination|entrance|test|eligibility test)\b/.test(t) && !/recruit|vacanc/.test(t)) return 'other_exam';
  return 'govt_job';
}

const HOST_ORGS: Record<string, string> = {
  'ssc.gov.in': 'Staff Selection Commission',
  'ssc.nic.in': 'Staff Selection Commission',
  'upsc.gov.in': 'Union Public Service Commission',
  'upsconline.gov.in': 'Union Public Service Commission',
  'ibps.in': 'Institute of Banking Personnel Selection',
  'sbi.co.in': 'State Bank of India',
  'rbi.org.in': 'Reserve Bank of India',
  'indianrailways.gov.in': 'Indian Railways',
  'joinindianarmy.nic.in': 'Indian Army',
  'joinindiannavy.gov.in': 'Indian Navy',
  'indianairforce.nic.in': 'Indian Air Force',
  'nta.ac.in': 'National Testing Agency',
  'drdo.gov.in': 'DRDO',
  'isro.gov.in': 'ISRO',
  'nabard.org': 'NABARD',
};

const ORG_PATTERNS: RegExp[] = [
  /\b(Union Public Service Commission|Staff Selection Commission|Railway Recruitment (?:Board|Cell)|Institute of Banking Personnel Selection|State Bank of India|Reserve Bank of India|National Testing Agency)\b/,
  /\b((?:[A-Z][a-z]+ ){1,3}Public Service Commission)\b/,
  /\b((?:[A-Z][A-Za-z&]+ ){1,4}(?:Commission|Board|Corporation|Authority|University|Bank|Institute|Council|Ministry|Department|Directorate|Limited|Ltd))\b/,
];

const GENERIC_SITE = /^(home|welcome|official website|index|untitled)$/i;

export function inferOrganisation(host: string, siteName: string, text: string): string {
  const h = host.replace(/^www\./, '').toLowerCase();
  for (const [k, v] of Object.entries(HOST_ORGS)) {
    if (h === k || h.endsWith(`.${k}`)) return v;
  }
  if (siteName && siteName.length <= 80 && !GENERIC_SITE.test(siteName)) return siteName;
  // Headings are often printed in capitals: "ASSAM PUBLIC SERVICE COMMISSION".
  const head = text.slice(0, 3000).replace(/^[^a-z\n]{8,}$/gm, (l) => l.toLowerCase().replace(/\b[a-z]/g, (ch) => ch.toUpperCase()));
  for (const re of ORG_PATTERNS) {
    const m = re.exec(head);
    if (m) return m[1].trim();
  }
  return '';
}
