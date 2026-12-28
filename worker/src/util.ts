export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message ?? code);
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function readJson(req: Request, max = 65_536): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'too_large', 'Request body is too large.');
  const raw = await req.text();
  if (raw.length > max) throw new HttpError(413, 'too_large', 'Request body is too large.');
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'bad_json', 'Request body must be a JSON object.');
  }
}

/** Plain-text field. Control characters are removed; HTML is never interpreted anywhere in the app. */
export function str(v: unknown, field: string, opts: { min?: number; max?: number; required?: boolean } = {}): string {
  const { min = 0, max = 500, required = false } = opts;
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, 'invalid', `${field} is required.`);
    return '';
  }
  if (typeof v !== 'string') throw new HttpError(400, 'invalid', `${field} must be text.`);
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (s.length < min || (required && !s)) throw new HttpError(400, 'invalid', `${field} is too short.`);
  if (s.length > max) throw new HttpError(400, 'invalid', `${field} is too long (max ${max} characters).`);
  return s;
}

export function urlOrNull(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 2048) throw new HttpError(400, 'invalid', `${field} is not a valid link.`);
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    throw new HttpError(400, 'invalid', `${field} is not a valid link.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'invalid', `${field} must start with http:// or https://`);
  if (u.username || u.password) throw new HttpError(400, 'invalid', `${field} must not contain a username or password.`);
  return u.toString();
}

/** Normalised key for duplicate detection: no fragment, no tracking params, no www, sorted query. */
export function normalizeUrlKey(raw: string): string {
  const u = new URL(raw);
  u.hash = '';
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !/^(utm_|fbclid$|gclid$|ref$|source$)/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b));
  const q = params.length ? '?' + params.map(([k, v]) => `${k}=${v}`).join('&') : '';
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
  return `${host}${path}${q}`.slice(0, 600);
}

/** CSV cell with quote escaping and spreadsheet-formula injection protection. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
