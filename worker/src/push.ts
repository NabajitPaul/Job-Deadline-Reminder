// Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291),
// implemented on WebCrypto so it runs inside a Cloudflare Worker with no Node dependencies.
import { b64urlDecode, b64urlEncode } from './util';

export interface PushSub { endpoint: string; p256dh: string; auth: string }
export interface VapidKeys { publicKey: string; privateJwk: JsonWebKey }

const enc = new TextEncoder();
const bs = (u: Uint8Array) => u as BufferSource;

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export async function generateVapid(): Promise<VapidKeys> {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey('jwk', kp.privateKey)) as JsonWebKey;
  const pub = new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  return { publicKey: b64urlEncode(pub), privateJwk };
}

export async function vapidAuthHeader(endpoint: string, vapid: VapidKeys, subject: string, nowSec: number): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(enc.encode(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', vapid.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, bs(enc.encode(`${header}.${claims}`))));
  return `vapid t=${header}.${claims}.${b64urlEncode(sig)}, k=${vapid.publicKey}`;
}

export interface EncryptOpts {
  /** For tests (RFC 8291 appendix A vector) only. */
  ephemeral?: { privateJwk: JsonWebKey; publicRaw: Uint8Array };
  salt?: Uint8Array;
}

export async function encryptPayload(sub: PushSub, plaintext: Uint8Array, opts: EncryptOpts = {}): Promise<Uint8Array> {
  const ua = b64urlDecode(sub.p256dh);
  const authSecret = b64urlDecode(sub.auth);
  if (ua.length !== 65 || ua[0] !== 4 || authSecret.length !== 16) throw new Error('invalid push subscription keys');

  let asPriv: CryptoKey;
  let asPub: Uint8Array;
  if (opts.ephemeral) {
    asPriv = await crypto.subtle.importKey('jwk', opts.ephemeral.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    asPub = opts.ephemeral.publicRaw;
  } else {
    const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    asPriv = kp.privateKey;
    asPub = new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  }
  const uaKey = await crypto.subtle.importKey('raw', bs(ua), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  // WebCrypto's member is `public`; the Workers typings spell it `$public`, so cast.
  const ecdhParams = { name: 'ECDH', public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits(ecdhParams, asPriv, 256));

  const hkdf = async (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, bits: number) => {
    const k = await crypto.subtle.importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(salt), info: bs(info) }, k, bits));
  };

  const ikm = await hkdf(ecdh, authSecret, concat(enc.encode('WebPush: info\0'), ua, asPub), 256);
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 96);
  const aes = await crypto.subtle.importKey('raw', bs(cek), 'AES-GCM', false, ['encrypt']);
  const body = concat(plaintext, new Uint8Array([2])); // 0x02 = last (only) record delimiter
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(nonce) }, aes, bs(body)));

  const rs = new Uint8Array([0, 0, 0x10, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

/** Push services we accept. Anything else (e.g. an internal URL) is rejected to prevent SSRF via subscriptions. */
const PUSH_HOSTS: RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9.-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9.-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9.-]+\.push\.apple\.com$/,
];

export function isAllowedPushEndpoint(endpoint: string, allowLocal = false): boolean {
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (endpoint.length > 1024) return false;
  if (allowLocal && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
  return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
}

export interface PushResult { ok: boolean; status: number; gone: boolean; transient: boolean }

export async function sendPush(
  sub: PushSub,
  payload: unknown,
  vapid: VapidKeys,
  subject: string,
  opts: { ttl?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string } = {},
  doFetch: typeof fetch = fetch,
): Promise<PushResult> {
  try {
    const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
    const headers: Record<string, string> = {
      Authorization: await vapidAuthHeader(sub.endpoint, vapid, subject, Math.floor(Date.now() / 1000)),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(opts.ttl ?? 86_400),
      Urgency: opts.urgency ?? 'high',
    };
    if (opts.topic && /^[A-Za-z0-9_-]{1,32}$/.test(opts.topic)) headers.Topic = opts.topic;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await doFetch(sub.endpoint, { method: 'POST', headers, body: bs(body) as BodyInit, signal: ctrl.signal });
    clearTimeout(t);
    void res.body?.cancel();
    const gone = res.status === 404 || res.status === 410;
    return { ok: res.status >= 200 && res.status < 300, status: res.status, gone, transient: res.status === 429 || res.status >= 500 };
  } catch {
    return { ok: false, status: 0, gone: false, transient: true };
  }
}
