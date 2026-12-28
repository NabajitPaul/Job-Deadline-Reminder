// End-to-end test: runs the REAL Worker inside Cloudflare's workerd runtime (wrangler dev) with a local D1 database.
//  - fake Firebase key server  -> real RS256-signed ID tokens are verified by the Worker
//  - fake push service         -> receives the encrypted Web Push request; we decrypt it and verify the VAPID signature
//  - cron trigger              -> exercised through wrangler's /__scheduled endpoint
// Usage: node scripts/e2e.mjs   (needs `npm install` first)
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import { webcrypto as crypto } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PORT = 18787, JWKS_PORT = 18788, PUSH_PORT = 18789;
const PROJECT = 'e2e-project';
const BASE = `http://127.0.0.1:${PORT}`;
const enc = new TextEncoder();
const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => new Uint8Array(Buffer.from(s, 'base64url'));

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name} ${detail ? '→ ' + detail : ''}`); }
}
const section = (s) => console.log(`\n${s}`);

// ---------- helpers: time ----------
const istDate = (offsetDays = 0) => {
  const t = Date.now() + 5.5 * 3600_000 + offsetDays * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};

// ---------- fake Firebase keys + tokens ----------
const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pubJwk = await crypto.subtle.exportKey('jwk', rsa.publicKey);
const jwksServer = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=60' });
  res.end(JSON.stringify({ keys: [{ kid: 'e2e-key', kty: 'RSA', alg: 'RS256', n: pubJwk.n, e: pubJwk.e }] }));
}).listen(JWKS_PORT);

async function token(uid, email = `${uid}@example.com`, over = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(enc.encode(JSON.stringify({ alg: 'RS256', kid: 'e2e-key', typ: 'JWT' })));
  const p = b64u(enc.encode(JSON.stringify({ aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: uid, email, iat: now - 5, exp: now + 3000, ...over })));
  const s = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', rsa.privateKey, enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64u(s)}`;
}

// ---------- fake push service ----------
const pushLog = []; // {path, headers, body}
const pushServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    pushLog.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    const code = req.url.startsWith('/gone') ? 410 : req.url.startsWith('/err') ? 503 : 201;
    res.writeHead(code); res.end();
  });
}).listen(PUSH_PORT);

async function makeDevice(kind, name) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { kp, pub, auth, endpoint: `http://127.0.0.1:${PUSH_PORT}/${kind}/${name}`, subscription: { endpoint: `http://127.0.0.1:${PUSH_PORT}/${kind}/${name}`, keys: { p256dh: b64u(pub), auth: b64u(auth) } } };
}
async function decryptPush(device, body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPub = new Uint8Array(body.subarray(21, 21 + idlen));
  const ct = new Uint8Array(body.subarray(21 + idlen));
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, device.kp.privateKey, 256));
  const hk = async (ikm, s, info, bits) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
  const cat = (...a) => Buffer.concat(a.map((x) => Buffer.from(x)));
  const ikm = await hk(secret, device.auth, cat(enc.encode('WebPush: info\0'), device.pub, asPub), 256);
  const cek = await hk(ikm, new Uint8Array(salt), enc.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hk(ikm, new Uint8Array(salt), enc.encode('Content-Encoding: nonce\0'), 96);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
  return JSON.parse(Buffer.from(plain.subarray(0, plain.length - 1)).toString('utf8'));
}
async function verifyVapid(header, publicKey) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header || '');
  if (!m || m[4] !== publicKey) return false;
  const key = await crypto.subtle.importKey('raw', unb64u(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const okSig = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(m[3]), enc.encode(`${m[1]}.${m[2]}`));
  const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
  return okSig && claims.exp > Date.now() / 1000 && claims.aud === `http://127.0.0.1:${PUSH_PORT}`;
}

// ---------- API client ----------
function client(tokenPromise) {
  const call = async (method, p, body, raw = false) => {
    const t = await tokenPromise;
    const res = await fetch(BASE + p, {
      method, headers: { authorization: `Bearer ${t}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (raw) return res;
    let data = null; try { data = await res.json(); } catch { /* none */ }
    return { status: res.status, data };
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), patch: (p, b) => call('PATCH', p, b), put: (p, b) => call('PUT', p, b), del: (p, b) => call('DELETE', p, b), raw: (m, p) => call(m, p, undefined, true) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// (/__scheduled is swallowed by the static-asset handler in this project, so use the direct handler address.)
const triggerCron = () => fetch(`${BASE}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`).then((r) => r.status);
const addTime = (c, time) => c.post('/api/times', { time });
const setOnlyTime = async (c, time) => { for (const t of (await c.get('/api/times')).data.times) await c.del(`/api/times/${t.id}`); await addTime(c, time); };
const istTime = (ms) => new Date(ms + 5.5 * 3600_000).toISOString().slice(11, 16);

// ---------- start the Worker ----------
const state = mkdtempSync(path.join(tmpdir(), 'jr-e2e-'));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };
console.log('Applying migrations to a fresh local D1 database…');
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'job-reminder', '--local', '--persist-to', state], { cwd: ROOT, env, stdio: 'pipe' });
console.log('Starting Worker in workerd…');
const wr = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(PORT), '--persist-to', state, '--test-scheduled',
  '--var', `FIREBASE_PROJECT_ID:${PROJECT}`, '--var', `JWKS_URL:http://127.0.0.1:${JWKS_PORT}/jwks`, '--var', 'PUSH_ALLOW_LOCAL:true', '--var', 'DAILY_EXTRACT_LIMIT:3'],
  { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let wlog = '';
wr.stdout.on('data', (d) => (wlog += d)); wr.stderr.on('data', (d) => (wlog += d));
const cleanup = () => { try { wr.kill('SIGTERM'); } catch {} jwksServer.close(); pushServer.close(); try { rmSync(state, { recursive: true, force: true }); } catch {} };
process.on('exit', cleanup);
for (let i = 0; i < 120; i++) {
  try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch {}
  await sleep(500);
  if (i === 119) { console.log(wlog); console.log('Worker did not start'); process.exit(2); }
}

try {
  const A = client(token('user-a'));
  const B = client(token('user-b'));

  section('Authentication');
  let r = await fetch(`${BASE}/api/ads`);
  check('request without a token is rejected (401)', r.status === 401);
  r = await fetch(`${BASE}/api/ads`, { headers: { authorization: 'Bearer abc.def.ghi' } });
  check('garbage token is rejected (401)', r.status === 401);
  r = await fetch(`${BASE}/api/ads`, { headers: { authorization: `Bearer ${await token('x', 'x@e.com', { aud: 'other-project' })}` } });
  check('token for a different Firebase project is rejected', r.status === 401);
  r = await fetch(`${BASE}/api/ads`, { headers: { authorization: `Bearer ${await token('x', 'x@e.com', { exp: Math.floor(Date.now() / 1000) - 600 })}` } });
  check('expired token is rejected', r.status === 401);
  const boot = await A.get('/api/bootstrap');
  check('valid token works; bootstrap returns defaults + VAPID public key', boot.status === 200 && boot.data.preferences.defaultTime === undefined && boot.data.hasTimes === false && boot.data.preferences.timezone === 'Asia/Kolkata' && boot.data.vapidPublicKey.length === 87, JSON.stringify(boot.data));
  const vapidKey = boot.data.vapidPublicKey;
  const boot2 = await B.get('/api/bootstrap');
  check('VAPID key is stable across users/requests (stored once)', boot2.data.vapidPublicKey === vapidKey);

  section('Manual entry + the seven reminders (Method C)');
  const deadline = istDate(30);
  const bare = await A.post('/api/ads', { title: 'No time chosen yet', deadlines: [{ type: 'app_end', date: istDate(25) }] });
  check('with no chosen time, no reminders are created (no default)', bare.status === 201 && bare.data.reminders.length === 0);
  await A.del(`/api/ads/${bare.data.id}`);
  await addTime(A, '09:00');
  await A.put('/api/preferences', { finalRepeat: true });
  let created = await A.post('/api/ads', {
    title: 'Test Combined Recruitment Exam 2026', organisation: 'National Test Board', adNumber: 'TEST/2026/01', category: 'ssc',
    notificationUrl: 'https://example.gov.in/notice', applicationUrl: 'https://apply.example.gov.in', notes: 'my note', source: 'manual',
    deadlines: [
      { type: 'app_start', date: istDate(-2) },
      { type: 'app_end', date: deadline, primary: true },
      { type: 'fee_payment', date: istDate(31) },
      { type: 'exam', date: istDate(80) },
    ],
  });
  check('advertisement created (201)', created.status === 201, JSON.stringify(created.data));
  const ad = created.data;
  check('deadline stored as primary, daysRemaining = 30', ad.deadline?.date === deadline && ad.daysRemaining === 30);
  check('exam/fee dates stored separately and never used as the deadline', ad.deadlines.length === 4 && ad.deadlines.filter((d) => d.primary).length === 1 && ad.deadlines.find((d) => d.primary).type === 'app_end');
  const main = ad.reminders.filter((x) => x.kind !== 'd0r');
  check('exactly the 7 reminders (10,7,5,3,2,1,0 days) + 1 final-day repeat', main.length === 7 && ad.reminders.length === 8, JSON.stringify(ad.reminders.map((x) => x.kind)));
  const fireDates = ad.reminders.filter((x) => x.kind !== 'd0r').sort((a, b) => b.offsetDays - a.offsetDays).map((x) => new Date(x.fireAt + 5.5 * 3600_000).toISOString().slice(0, 10));
  const expectDates = [10, 7, 5, 3, 2, 1, 0].map((n) => istDate(30 - n));
  check('reminder dates are 10/7/5/3/2/1/0 days before the deadline', JSON.stringify(fireDates) === JSON.stringify(expectDates), `${fireDates} vs ${expectDates}`);
  check('all reminders fire at 09:00 IST (03:30 UTC) and are scheduled+enabled', ad.reminders.filter((x) => x.kind !== 'd0r').every((x) => new Date(x.fireAt).toISOString().endsWith('T03:30:00.000Z') && x.status === 'scheduled' && x.enabled));

  section('Duplicate detection');
  const dup = await A.post('/api/ads', { title: 'test combined recruitment exam 2026', deadlines: [{ type: 'app_end', date: deadline }] });
  check('same name + last date is flagged as duplicate (409)', dup.status === 409 && dup.data.existing.id === ad.id);
  const u1 = await A.post('/api/ads', { title: 'URL exam one', source: 'url', notificationUrl: 'https://example.gov.in/a?utm_source=x#frag', deadlines: [{ type: 'app_end', date: istDate(20) }] });
  const u2 = await A.post('/api/ads', { title: 'URL exam one again', source: 'url', notificationUrl: 'https://www.example.gov.in/a/', deadlines: [{ type: 'app_end', date: istDate(21) }] });
  check('same URL (normalised) is flagged as duplicate (409)', u1.status === 201 && u2.status === 409 && u2.data.existing.id === u1.data.id);
  const u3 = await A.post('/api/ads', { title: 'URL exam one again', source: 'url', notificationUrl: 'https://www.example.gov.in/a/', force: true, deadlines: [{ type: 'app_end', date: istDate(21) }] });
  check('duplicate can be saved anyway when the user insists', u3.status === 201);
  const lone = await A.get(`/api/ads/${ad.id}`);
  check('no duplicate reminder rows for the original advertisement', lone.data.reminders.length === 8);

  section('Validation');
  const bad1 = await A.post('/api/ads', { title: 'x', deadlines: [] });
  const bad2 = await A.post('/api/ads', { title: 'Valid title', deadlines: [{ type: 'app_end', date: '2026-02-31' }] });
  const bad3 = await A.post('/api/ads', { title: 'Valid title', applicationUrl: 'javascript:alert(1)' });
  const bad4 = await A.post('/api/ads', { title: 'Valid title', category: 'hacker' });
  const bad5 = await A.post('/api/ads', { title: 'Valid title', deadlines: [{ type: 'app_end', date: '2026-12-30', time: '25:99' }] });
  check('too-short title / impossible date / javascript: link / bad category / bad time are rejected (400)', [bad1, bad2, bad3, bad4, bad5].every((x) => x.status === 400), [bad1, bad2, bad3, bad4, bad5].map((x) => x.status).join());
  const xss = await A.post('/api/ads', { title: '<img src=x onerror=alert(1)> Exam', organisation: '<script>alert(1)</script>', deadlines: [{ type: 'app_end', date: istDate(15) }] });
  check('HTML in text fields is stored as inert text (UI renders it escaped)', xss.status === 201 && xss.data.title.startsWith('<img'));
  const big = await fetch(`${BASE}/api/ads`, { method: 'POST', headers: { authorization: `Bearer ${await token('user-a')}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'a'.repeat(100_000) }) });
  check('oversized request body is rejected (413)', big.status === 413);

  section('User isolation (one user cannot touch another user\'s data)');
  const bList = await B.get('/api/ads');
  check("user B sees none of user A's advertisements", bList.status === 200 && bList.data.ads.length === 0);
  check("user B cannot read user A's advertisement (404)", (await B.get(`/api/ads/${ad.id}`)).status === 404);
  check("user B cannot edit user A's advertisement (404)", (await B.patch(`/api/ads/${ad.id}`, { title: 'hacked' })).status === 404);
  check("user B cannot delete user A's advertisement (404)", (await B.del(`/api/ads/${ad.id}`)).status === 404);
  check("user B cannot pause user A's advertisement (404)", (await B.post(`/api/ads/${ad.id}/pause`, { days: 3 })).status === 404);
  check("user B cannot change user A's reminder (404)", (await B.patch(`/api/reminders/${ad.reminders[0].id}`, { enabled: false })).status === 404);
  check("user B has no upcoming reminders of A", (await B.get('/api/reminders')).data.reminders.length === 0);
  check('user A advertisement is intact after B\'s attempts', (await A.get(`/api/ads/${ad.id}`)).data.title === 'Test Combined Recruitment Exam 2026');

  section('Reminder management');
  const d3 = ad.reminders.find((x) => x.kind === 'd3');
  let p = await A.patch(`/api/reminders/${d3.id}`, { enabled: false });
  check('single reminder can be disabled', p.status === 200 && p.data.reminders.find((x) => x.kind === 'd3').enabled === false);
  const d1r = ad.reminders.find((x) => x.kind === 'd1');
  p = await A.patch(`/api/reminders/${d1r.id}`, { time: '20:30' });
  const d1n = p.data.reminders.find((x) => x.kind === 'd1');
  check('single reminder time can be changed (20:30 IST)', d1n.customTime === '20:30' && new Date(d1n.fireAt).toISOString().endsWith('T15:00:00.000Z'));
  check('invalid reminder time is rejected', (await A.patch(`/api/reminders/${d1r.id}`, { time: '9am' })).status === 400);

  const newDeadline = istDate(40);
  p = await A.patch(`/api/ads/${ad.id}`, { deadlines: [{ type: 'app_end', date: newDeadline, primary: true }, { type: 'exam', date: istDate(90) }] });
  const dd = Object.fromEntries(p.data.reminders.map((x) => [x.kind, x]));
  check('changing the deadline recalculates all reminders (still 8, no duplicates)', p.status === 200 && p.data.reminders.length === 8 && new Date(dd.d10.fireAt + 5.5 * 3600_000).toISOString().slice(0, 10) === istDate(30));
  check('per-reminder choices survive a deadline change (d3 disabled, d1 at 20:30)', dd.d3.enabled === false && dd.d1.customTime === '20:30');
  check('daysRemaining updated to 40', p.data.daysRemaining === 40);

  p = await A.post(`/api/ads/${ad.id}/pause`, { days: 3 });
  check('advertisement can be paused temporarily', p.status === 200 && p.data.pausedUntil > Date.now());
  p = await A.post(`/api/ads/${ad.id}/pause`, { days: 0 });
  check('pause can be cancelled', p.data.pausedUntil === null);

  section('Preferences recalculate reminders');
  let pr = await A.put('/api/preferences', { finalRepeat: false });
  await setOnlyTime(A, '07:15');
  check('preferences saved', pr.status === 200 && pr.data.finalRepeat === false);
  p = await A.get(`/api/ads/${ad.id}`);
  const t0 = p.data.reminders.find((x) => x.kind === 'd10');
  check('existing reminders moved to the newly chosen time (07:15 IST = 01:45 UTC)', new Date(t0.fireAt).toISOString().endsWith('T01:45:00.000Z'));
  check('final-day repeat removed when switched off (7 reminders)', p.data.reminders.length === 7);
  check('custom per-reminder time still wins over the daily time', p.data.reminders.find((x) => x.kind === 'd1').customTime === '20:30');
  await A.put('/api/preferences', { finalRepeat: true });
  await setOnlyTime(A, '09:00');
  check('invalid values are rejected', (await addTime(A, '99:99')).status === 400 && (await A.put('/api/preferences', { timezone: 'Mars/Base' })).status === 400);

  const synced = await A.post('/api/reminders/sync', {});
  check('reschedule-all route answers with the number still pending', synced.status === 200 && Number.isInteger(synced.data.pending), JSON.stringify(synced.data));

  section('Application status tracker');
  p = await A.patch(`/api/ads/${ad.id}`, { status: 'applied' });
  let upcoming = await A.get('/api/reminders');
  check('"Applied Successfully" stops all remaining reminders', p.data.reminders.every((x) => x.status === 'cancelled') && !upcoming.data.reminders.some((x) => x.adId === ad.id));
  p = await A.patch(`/api/ads/${ad.id}`, { status: 'not_applied' });
  upcoming = await A.get('/api/reminders');
  check('changing back to "Not Applied" restores reminders', p.data.reminders.some((x) => x.status === 'scheduled') && upcoming.data.reminders.some((x) => x.adId === ad.id));
  p = await A.patch(`/api/ads/${ad.id}`, { status: 'not_interested' });
  check('"Not Interested" disables reminders', p.data.reminders.every((x) => x.status !== 'scheduled'));
  await A.patch(`/api/ads/${ad.id}`, { status: 'not_applied' });

  section('Expired advertisements');
  const old = await A.post('/api/ads', { title: 'Already closed exam', deadlines: [{ type: 'app_end', date: istDate(-3) }] });
  check('past deadline: effective status "expired", no reminders will be sent', old.status === 201 && old.data.effectiveStatus === 'expired' && old.data.reminders.every((x) => x.status === 'skipped'));
  const noDeadline = await A.post('/api/ads', { title: 'No deadline known yet' });
  check('advertisement without a verified deadline is saved with zero reminders', noDeadline.status === 201 && noDeadline.data.reminders.length === 0 && noDeadline.data.deadline === null);

  section('Extraction endpoint safety + rate limit');
  const ex1 = await A.post('/api/extract', { url: 'http://127.0.0.1:18789/ok/x' });
  check('extractor refuses localhost / private targets (SSRF)', ex1.status === 422 && ex1.data.manual === true, JSON.stringify(ex1.data));
  const ex2 = await A.post('/api/extract', { url: 'http://169.254.169.254/latest/meta-data/' });
  check('extractor refuses cloud metadata address', ex2.status === 422);
  const ex3 = await A.post('/api/extract', { url: 'file:///etc/passwd' });
  check('extractor refuses non-http schemes', ex3.status === 422);
  const ex4 = await A.post('/api/extract', { url: 'https://example.gov.in/x' });
  check('4th extraction in a day exceeds the configured limit (429) and suggests manual entry', ex4.status === 429 && ex4.data.manual === true, JSON.stringify(ex4.data));

  section('Web Push delivery (real VAPID + RFC 8291 encryption, decrypted by a fake push service)');
  check('push subscription from an unknown host is rejected (SSRF guard)', (await A.post('/api/push/subscribe', { endpoint: 'https://evil.example.com/x', keys: { p256dh: 'a', auth: 'b' } })).status === 400);
  const devA = await makeDevice('ok', 'phone-a');
  check('device subscription accepted', (await A.post('/api/push/subscribe', devA.subscription)).status === 200);
  check('bootstrap counts the device', (await A.get('/api/bootstrap')).data.devices === 1);
  pushLog.length = 0;
  const test = await A.post('/api/push/test');
  check('test notification reaches the push service', test.status === 200 && test.data.sent === 1 && pushLog.length === 1, JSON.stringify(test.data));
  if (pushLog[0]) {
    const msg = await decryptPush(devA, pushLog[0].body);
    check('push body decrypts with the device keys', msg.title.includes('Test notification'), JSON.stringify(msg));
    check('VAPID signature is valid and matches the published public key', await verifyVapid(pushLog[0].headers.authorization, vapidKey));
    check('Content-Encoding aes128gcm + TTL + Urgency headers set', pushLog[0].headers['content-encoding'] === 'aes128gcm' && !!pushLog[0].headers.ttl && pushLog[0].headers.urgency === 'high');
  }

  section('Server-side scheduler: exact chosen time, app closed');
  const fireAt = (Math.floor(Date.now() / 60_000) + 2) * 60_000;
  const chosen = istTime(fireAt);
  await A.put('/api/preferences', { finalRepeat: false });
  await setOnlyTime(A, chosen);
  const mk = (c, title) => c.post('/api/ads', { title, applicationUrl: 'https://apply.example.gov.in/go', deadlines: [{ type: 'app_end', date: istDate(1), primary: true }] });
  const first = await mk(A, 'SSC Test Exam 2026');
  const second = await mk(A, 'Second Exam 2026');
  const applied = await mk(A, 'Applied already exam');
  await A.patch(`/api/ads/${applied.data.id}`, { status: 'applied' });
  const paused = await mk(A, 'Paused exam');
  await A.post(`/api/ads/${paused.data.id}/pause`, { days: 2 });
  const C = client(token('user-c'));
  await C.get('/api/bootstrap'); await addTime(C, chosen);
  await C.post('/api/push/subscribe', (await makeDevice('gone', 'dead-phone')).subscription);
  const cAd = await mk(C, 'Gone device exam');
  const D = client(token('user-d'));
  await D.get('/api/bootstrap'); await addTime(D, chosen);
  await D.post('/api/push/subscribe', (await makeDevice('err', 'flaky')).subscription);
  const dAd = await mk(D, 'Flaky push service exam');

  pushLog.length = 0;
  check('cron trigger runs', (await triggerCron()) === 200);
  await sleep(1000);
  check('nothing is sent before the chosen time', pushLog.length === 0, `got ${pushLog.length}`);
  console.log(`  … waiting for ${chosen} IST`);
  await sleep(Math.max(0, fireAt - Date.now()) + 1500);
  for (let i = 0; i < 3; i++) { await triggerCron(); await sleep(1500); }
  const delivered = await Promise.all(pushLog.filter((x) => x.path.startsWith('/ok/phone-a')).map((x) => decryptPush(devA, x.body)));
  check('both examinations sharing that time are notified, once each', delivered.length === 2 && ['SSC Test Exam 2026', 'Second Exam 2026'].every((n) => delivered.some((m) => m.title.includes(n))), JSON.stringify(delivered.map((m) => m.title)));
  check('applied and paused examinations are not notified', !delivered.some((m) => /Applied already|Paused/.test(m.title)));
  const m1 = delivered.find((m) => m.title.includes('SSC'));
  check('message and links are right', !!m1 && m1.body.startsWith('REMINDER: Only 1 day remaining to apply for SSC Test Exam 2026') && m1.applyUrl === 'https://apply.example.gov.in/go' && m1.url === `/ads/${first.data.id}`);
  const sentRow = (await A.get(`/api/ads/${first.data.id}`)).data.reminders.find((x) => x.kind === 'd1');
  check('reminder marked sent at the chosen minute', sentRow.status === 'sent' && sentRow.sentAt >= fireAt && sentRow.sentAt < fireAt + 60_000, JSON.stringify(sentRow));
  const entry = (await A.get('/api/notifications')).data.notifications.find((n) => n.ad_id === second.data.id);
  check('history records it (delivered, 1 device)', !!entry && entry.delivery === 'delivered' && entry.device_count === 1);
  check('unread count appears in bootstrap', (await A.get('/api/bootstrap')).data.unread >= 2);
  await A.post('/api/notifications/read', { all: true });
  check('history can be marked read', (await A.get('/api/bootstrap')).data.unread === 0);

  section('Push failure handling');
  check('expired device (HTTP 410) is removed', (await C.get('/api/bootstrap')).data.devices === 0);
  const cHist = (await C.get('/api/notifications')).data.notifications.find((n) => n.ad_id === cAd.data.id);
  check('failed delivery is still recorded in history', !!cHist && ['no_device', 'failed'].includes(cHist.delivery), JSON.stringify(cHist));
  const dAfter = (await D.get(`/api/ads/${dAd.data.id}`)).data.reminders.find((x) => x.kind === 'd1');
  check('temporary push error → queued to retry', dAfter.status === 'scheduled' && dAfter.note === 'push_retry' && dAfter.fireAt > Date.now() + 30_000, JSON.stringify(dAfter));

  section('PDF text extraction endpoint');
  const pdf = await B.post('/api/extract-text', { text: 'Recruitment of Clerks 2027\nLast date for online application 5 January 2027\nDate of written examination 14/03/2027' });
  check('dates read from PDF text, nothing saved until confirmed', pdf.status === 200 && pdf.data.extraction.primary.date === '2027-01-05' && (await B.get('/api/ads')).data.ads.length === 0, JSON.stringify(pdf.data));
  const marked = await A.patch(`/api/ads/${first.data.id}`, { resultDate: istDate(0) });
  check('result date is stored and listed', marked.status === 200 && marked.data.resultDate === istDate(0) && marked.data.calendar === 'not_connected');

  section('Export, backup and account deletion');
  const expJson = await (await A.raw('GET', '/api/export?format=json')).json();
  check('JSON export contains advertisements with deadlines', expJson.advertisements.length >= 5 && expJson.advertisements.every((a) => Array.isArray(a.deadlines)));
  const expCsv = await (await A.raw('GET', '/api/export?format=csv')).text();
  check('CSV export has header + rows', expCsv.startsWith('id,title,organisation') && expCsv.split('\r\n').length >= 6);
  check('CSV cells starting with = + - @ are neutralised', !/(^|,)"[=+\-@]/m.test(expCsv.split('\r\n').slice(1).join('\n')));
  check('account deletion needs explicit confirmation', (await C.del('/api/account', {})).status === 400);
  check('account deletion succeeds', (await C.del('/api/account', { confirm: 'DELETE' })).status === 200);
  check("deleted user's data is gone", (await C.get('/api/ads')).data.ads.length === 0);
  check("other users' data is untouched by that deletion", (await A.get('/api/ads')).data.ads.length >= 5);
  check('advertisement can be deleted and takes its reminders with it', (await A.del(`/api/ads/${old.data.id}`)).status === 200 && (await A.get(`/api/ads/${old.data.id}`)).status === 404);
} catch (e) {
  fail++; failures.push('UNEXPECTED: ' + (e?.stack || e));
  console.log('\nUNEXPECTED ERROR', e);
  console.log('\n--- worker log (tail) ---\n' + wlog.split('\n').slice(-40).join('\n'));
} finally {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failures:\n - ' + failures.join('\n - '));
  cleanup();
  process.exit(fail ? 1 : 0);
}
