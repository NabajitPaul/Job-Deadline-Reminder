import { describe, expect, it } from 'vitest';
import { encryptPayload, generateVapid, isAllowedPushEndpoint, vapidAuthHeader } from '../src/push';
import { verifyIdToken, type Jwk } from '../src/auth';
import { b64urlDecode, b64urlEncode, csvCell, normalizeUrlKey } from '../src/util';

const enc = new TextEncoder();

describe('Web Push encryption (RFC 8291)', () => {
  it('matches the RFC 8291 Appendix A test vector byte-for-byte', async () => {
    const asPublic = b64urlDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
    const privateJwk: JsonWebKey = {
      kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
      x: b64urlEncode(asPublic.slice(1, 33)), y: b64urlEncode(asPublic.slice(33, 65)),
    };
    const out = await encryptPayload(
      {
        endpoint: 'https://push.example.net/x',
        p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      enc.encode('When I grow up, I want to be a watermelon'),
      { ephemeral: { privateJwk, publicRaw: asPublic }, salt: b64urlDecode('DGv6ra1nlYgDCS1FRnbzlw') },
    );
    expect(b64urlEncode(out)).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('produces a payload the receiving browser could decrypt (round trip)', async () => {
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const uaPub = new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer);
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const msg = JSON.stringify({ title: 'Hello 🔔', body: 'ŧest' });
    const out = await encryptPayload({ endpoint: 'https://fcm.googleapis.com/x', p256dh: b64urlEncode(uaPub), auth: b64urlEncode(auth) }, enc.encode(msg));

    // --- receiver side ---
    const salt = out.slice(0, 16);
    const idlen = out[20];
    const asPub = out.slice(21, 21 + idlen);
    const ct = out.slice(21 + idlen);
    const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
    const hk = async (ikm: Uint8Array, s: Uint8Array, info: Uint8Array, bits: number) =>
      new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
    const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
    const ikm = await hk(secret, auth, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 256);
    const cek = await hk(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 128);
    const nonce = await hk(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 96);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
    expect(plain[plain.length - 1]).toBe(2);
    expect(new TextDecoder().decode(plain.slice(0, -1))).toBe(msg);
  });

  it('VAPID header is a valid ES256 JWT for the push service origin', async () => {
    const v = await generateVapid();
    const h = await vapidAuthHeader('https://fcm.googleapis.com/fcm/send/abc', v, 'mailto:a@example.com', 1_800_000_000);
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h)!;
    expect(m).toBeTruthy();
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(m[2])))).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'mailto:a@example.com', exp: 1_800_043_200 });
    expect(b64urlDecode(m[4])).toHaveLength(65);
    const pub = await crypto.subtle.importKey('raw', b64urlDecode(v.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, b64urlDecode(m[3]), enc.encode(`${m[1]}.${m[2]}`))).toBe(true);
  });

  it('only accepts real push-service endpoints', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(isAllowedPushEndpoint('https://evil.example.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/x')).toBe(false);
    expect(isAllowedPushEndpoint('http://127.0.0.1:9000/x')).toBe(false);
    expect(isAllowedPushEndpoint('http://127.0.0.1:9000/x', true)).toBe(true);
  });
});

describe('Firebase ID token verification', () => {
  const PROJECT = 'demo-project';
  async function setup() {
    const kp = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
    const keys: Jwk[] = [{ kid: 'k1', kty: 'RSA', n: jwk.n!, e: jwk.e! }];
    const sign = async (payload: object, header: object = { alg: 'RS256', kid: 'k1', typ: 'JWT' }, key = kp.privateKey) => {
      const h = b64urlEncode(enc.encode(JSON.stringify(header)));
      const p = b64urlEncode(enc.encode(JSON.stringify(payload)));
      const s = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${h}.${p}`)));
      return `${h}.${p}.${b64urlEncode(s)}`;
    };
    return { keys, sign, kp };
  }
  const now = 1_800_000_000;
  const good = { aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: 'user-1', email: 'a@example.com', iat: now - 10, exp: now + 3000 };

  it('accepts a valid token', async () => {
    const { keys, sign } = await setup();
    expect(await verifyIdToken(await sign(good), PROJECT, keys, now)).toEqual({ uid: 'user-1', email: 'a@example.com' });
  });
  it.each([
    ['wrong audience', { aud: 'other' }],
    ['wrong issuer', { iss: 'https://securetoken.google.com/other' }],
    ['expired', { exp: now - 1000 }],
    ['issued in the future', { iat: now + 5000 }],
    ['missing subject', { sub: '' }],
  ])('rejects %s', async (_n, patch) => {
    const { keys, sign } = await setup();
    await expect(verifyIdToken(await sign({ ...good, ...patch }), PROJECT, keys, now)).rejects.toMatchObject({ status: 401 });
  });
  it('rejects a forged signature and alg=none', async () => {
    const { keys, sign } = await setup();
    const other = await setup();
    await expect(verifyIdToken(await sign(good, undefined, other.kp.privateKey), PROJECT, keys, now)).rejects.toMatchObject({ status: 401 });
    const h = b64urlEncode(enc.encode(JSON.stringify({ alg: 'none', kid: 'k1' })));
    const p = b64urlEncode(enc.encode(JSON.stringify(good)));
    await expect(verifyIdToken(`${h}.${p}.`, PROJECT, keys, now)).rejects.toMatchObject({ status: 401 });
    await expect(verifyIdToken('garbage', PROJECT, keys, now)).rejects.toMatchObject({ status: 401 });
  });
  it('signals unknown key id so keys can be refreshed', async () => {
    const { keys, sign } = await setup();
    await expect(verifyIdToken(await sign(good, { alg: 'RS256', kid: 'rotated' }), PROJECT, keys, now)).rejects.toMatchObject({ code: 'unknown_key' });
  });
});

describe('utilities', () => {
  it('normalises URLs for duplicate detection', () => {
    expect(normalizeUrlKey('https://www.Example.gov.in/Notice/?utm_source=x&b=2&a=1#top')).toBe(normalizeUrlKey('https://example.gov.in/Notice?a=1&b=2'));
    expect(normalizeUrlKey('https://example.gov.in/a')).not.toBe(normalizeUrlKey('https://example.gov.in/b'));
  });
  it('CSV cells are quoted and neutralise formula injection', () => {
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell(null)).toBe('""');
  });
});
