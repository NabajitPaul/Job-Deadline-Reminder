import { describe, expect, it } from 'vitest';
import { FetchError, fetchPage, validatePublicUrl } from '../src/safeFetch';

describe('SSRF protection', () => {
  it.each([
    'http://localhost/x', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data',
    'http://[::1]/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://intranet/', 'http://printer.local/', 'http://svc.internal/',
    'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://user:pw@example.com/', 'https://example.com:8080/',
    'not a url', '',
  ])('rejects %s', (u) => {
    expect(() => validatePublicUrl(u)).toThrow(FetchError);
  });
  it('accepts normal public URLs and strips the fragment', () => {
    expect(validatePublicUrl('https://ssc.gov.in/notice?a=1#top').toString()).toBe('https://ssc.gov.in/notice?a=1');
  });

  const resp = (status: number, headers: Record<string, string>, body = '') => new Response(body, { status, headers });

  it('re-validates every redirect hop (public -> private is blocked)', async () => {
    const f = (async (u: string) => {
      if (u.startsWith('https://good.example.com')) return resp(302, { location: 'http://169.254.169.254/latest' });
      throw new Error('should never be fetched: ' + u);
    }) as unknown as typeof fetch;
    await expect(fetchPage('https://good.example.com/', f)).rejects.toMatchObject({ code: 'blocked_host' });
  });
  it('follows safe redirects', async () => {
    const f = (async (u: string) =>
      u.endsWith('/a') ? resp(301, { location: '/b' }) : resp(200, { 'content-type': 'text/html; charset=utf-8' }, '<p>ok</p>')) as unknown as typeof fetch;
    const r = await fetchPage('https://good.example.com/a', f);
    expect(r.finalUrl).toBe('https://good.example.com/b');
    expect(r.html).toBe('<p>ok</p>');
  });
  it('stops redirect loops', async () => {
    const f = (async () => resp(302, { location: '/loop' })) as unknown as typeof fetch;
    await expect(fetchPage('https://good.example.com/loop', f)).rejects.toMatchObject({ code: 'too_many_redirects' });
  });
  it('rejects PDFs and non-pages with a helpful code', async () => {
    const pdf = (async () => resp(200, { 'content-type': 'application/pdf' }, '%PDF')) as unknown as typeof fetch;
    await expect(fetchPage('https://good.example.com/a.pdf', pdf)).rejects.toMatchObject({ code: 'unsupported_pdf' });
    const bin = (async () => resp(200, { 'content-type': 'application/octet-stream' }, 'x')) as unknown as typeof fetch;
    await expect(fetchPage('https://good.example.com/a', bin)).rejects.toMatchObject({ code: 'unsupported_type' });
  });
  it('reports sites that block automated access', async () => {
    const f = (async () => resp(403, {})) as unknown as typeof fetch;
    await expect(fetchPage('https://good.example.com/', f)).rejects.toMatchObject({ code: 'blocked' });
  });
  it('reports network failures', async () => {
    const f = (async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
    await expect(fetchPage('https://good.example.com/', f)).rejects.toMatchObject({ code: 'network' });
  });
  it('caps the amount of data read', async () => {
    const big = 'a'.repeat(2_000_000);
    const f = (async () => resp(200, { 'content-type': 'text/html' }, big)) as unknown as typeof fetch;
    const r = await fetchPage('https://good.example.com/', f);
    expect(r.html.length).toBeLessThanOrEqual(1_500_000);
  });
});
