// SSRF-safe page fetching. The user supplies the URL, so treat it as hostile:
// public http(s) hostnames only, every redirect hop re-validated, size/time capped.

export class FetchError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet', '.arpa'];

export function validatePublicUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length > 2048) throw new FetchError('invalid_url', 'That link is too long or invalid.');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new FetchError('invalid_url', 'That does not look like a valid web address.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchError('invalid_url', 'Only http and https links are allowed.');
  if (u.username || u.password) throw new FetchError('invalid_url', 'Links containing a username or password are not allowed.');
  if (u.port && u.port !== '80' && u.port !== '443') throw new FetchError('invalid_url', 'Only standard web ports are allowed.');
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[') || host.includes(':')) throw new FetchError('blocked_host', 'IP-address links are not allowed.');
  if (/^\d+(\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) throw new FetchError('blocked_host', 'IP-address links are not allowed.');
  if (!host.includes('.') || host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new FetchError('blocked_host', 'That address is not a public website.');
  }
  if (!/^[a-z0-9.-]+$/.test(host) || !/[a-z]{2,}$/.test(host.split('.').pop() ?? '')) {
    throw new FetchError('invalid_url', 'That does not look like a valid web address.');
  }
  u.hash = '';
  return u;
}

const MAX_BYTES = 1_500_000;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 10_000;

export interface FetchedPage {
  finalUrl: string;
  html: string;
}

export async function fetchPage(rawUrl: string, doFetch: typeof fetch = fetch): Promise<FetchedPage> {
  let url = validatePublicUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await doFetch(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SmartJobReminder/1.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5',
          'Accept-Language': 'en-IN,en;q=0.8',
        },
      });
    } catch {
      clearTimeout(timer);
      throw new FetchError('network', 'Could not reach that website (timed out or unavailable).');
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || hop === MAX_REDIRECTS) throw new FetchError('too_many_redirects', 'The website redirected too many times.');
      url = validatePublicUrl(new URL(loc, url).toString()); // re-validate every hop
      continue;
    }
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      throw new FetchError('blocked', 'The website refused automatic access. Enter the details manually.');
    }
    if (!res.ok) throw new FetchError('http_error', `The website returned an error (${res.status}).`);

    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (ctype.includes('pdf')) throw new FetchError('unsupported_pdf', 'This link is a PDF, which cannot be read automatically. Enter the details manually.');
    if (ctype && !/text\/(html|plain)|application\/xhtml/.test(ctype)) {
      throw new FetchError('unsupported_type', 'This link is not a normal web page.');
    }
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_BYTES * 3) throw new FetchError('too_large', 'That page is too large to analyse.');

    const reader = res.body?.getReader();
    if (!reader) throw new FetchError('empty', 'The page was empty.');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) { chunks.push(value.slice(0, value.byteLength - (total - MAX_BYTES))); void reader.cancel(); break; }
      chunks.push(value);
    }
    const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    const charset = /charset=([\w-]+)/.exec(ctype)?.[1] ?? 'utf-8';
    let html: string;
    try {
      html = new TextDecoder(charset).decode(buf);
    } catch {
      html = new TextDecoder('utf-8').decode(buf);
    }
    return { finalUrl: url.toString(), html };
  }
  throw new FetchError('too_many_redirects', 'The website redirected too many times.');
}
