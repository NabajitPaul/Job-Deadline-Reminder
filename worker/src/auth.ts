// Verifies Firebase Authentication ID tokens (RS256 JWTs) with WebCrypto. Firebase Auth's free (Spark) plan
// handles registration, login and password-reset e-mails; this Worker only needs Google's public keys.
import type { Env } from './types';
import { HttpError, b64urlDecode } from './util';

export interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }
const DEFAULT_JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cache: { keys: Jwk[]; exp: number } | null = null;

async function loadKeys(env: Env, force = false): Promise<Jwk[]> {
  if (!force && cache && cache.exp > Date.now()) return cache.keys;
  const res = await fetch(env.JWKS_URL || DEFAULT_JWKS);
  if (!res.ok) throw new HttpError(503, 'auth_unavailable', 'Could not load sign-in keys. Try again shortly.');
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = body.keys ?? [];
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] ?? 3600);
  cache = { keys, exp: Date.now() + Math.min(maxAge, 3600) * 1000 };
  return keys;
}

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

export interface Identity { uid: string; email: string | null }

export async function verifyIdToken(token: string, projectId: string, keys: Jwk[], nowSec: number): Promise<Identity> {
  const bad = (m = 'Please sign in again.') => new HttpError(401, 'unauthorized', m);
  const parts = token.split('.');
  if (parts.length !== 3) throw bad();
  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(dec(b64urlDecode(parts[0])));
    payload = JSON.parse(dec(b64urlDecode(parts[1])));
  } catch {
    throw bad();
  }
  if (header.alg !== 'RS256' || !header.kid) throw bad();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new HttpError(401, 'unknown_key', 'Please sign in again.');
  const key = await crypto.subtle.importKey(
    'jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'],
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]) as BufferSource,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`) as BufferSource,
  );
  if (!ok) throw bad();
  const skew = 60;
  if (payload.aud !== projectId) throw bad();
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw bad();
  if (typeof payload.exp !== 'number' || payload.exp + skew < nowSec) throw bad('Your session expired. Please sign in again.');
  if (typeof payload.iat !== 'number' || payload.iat - skew > nowSec) throw bad();
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) throw bad();
  return { uid: payload.sub, email: typeof payload.email === 'string' ? payload.email : null };
}

export async function authenticate(req: Request, env: Env): Promise<Identity> {
  const h = req.headers.get('authorization') || '';
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) throw new HttpError(401, 'unauthorized', 'Please sign in.');
  const now = Math.floor(Date.now() / 1000);
  let keys = await loadKeys(env);
  try {
    return await verifyIdToken(m[1], env.FIREBASE_PROJECT_ID, keys, now);
  } catch (e) {
    // Google rotates keys; on an unknown key id refresh once and retry.
    if (e instanceof HttpError && e.code === 'unknown_key') {
      keys = await loadKeys(env, true);
      return verifyIdToken(m[1], env.FIREBASE_PROJECT_ID, keys, now);
    }
    throw e;
  }
}
