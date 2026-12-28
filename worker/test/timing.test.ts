// A time chosen a few minutes ahead must reach EVERY saved examination, even though they are rescheduled in batches.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy } from 'wrangler';
import { runTick } from '../src/notify';
import { reconcile } from '../src/sync';
import { addDays, todayInTz, zonedToEpoch, IST } from '../src/time';
import { b64urlEncode } from '../src/util';

const root = fileURLToPath(new URL('../..', import.meta.url));
let proxy: Awaited<ReturnType<typeof getPlatformProxy>>;
let env: any;
const q = (sql: string, ...v: unknown[]) => env.DB.prepare(sql).bind(...v).run();

beforeAll(async () => {
  proxy = await getPlatformProxy({ configPath: `${root}/wrangler.toml`, persist: false });
  env = proxy.env;
  for (const f of readdirSync(`${root}/worker/migrations`).sort()) {
    const sql = readFileSync(`${root}/worker/migrations/${f}`, 'utf8').replace(/--.*$/gm, '');
    for (const s of sql.split(/;\s*(?:\n|$)/).map((x) => x.trim()).filter(Boolean)) await env.DB.prepare(s).run();
  }
}, 60_000);
afterAll(() => proxy?.dispose());

describe('a newly chosen time, many examinations', () => {
  it('reminds all 20, none dropped, none repeated', async () => {
    const date = addDays(todayInTz(IST, Date.now()), 3);
    const at = zonedToEpoch(addDays(date, -2), '09:30', IST);
    const chosen = at - 3 * 60_000; // chosen at 9:27 for 9:30
    await q("INSERT INTO users (id, created_at, last_seen_at) VALUES ('u', 1, 1)");
    await q("INSERT INTO user_preferences (user_id, final_repeat, updated_at) VALUES ('u', 0, ?)", chosen);
    const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer));
    await q("INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES ('p', 'u', 'https://fcm.googleapis.com/x', ?, ?, 1)", pub, b64urlEncode(new Uint8Array(16)));
    for (let i = 0; i < 20; i++) {
      const id = `ad${i}`;
      await q('INSERT INTO advertisements (id, user_id, title, reminders_synced_at, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)', id, 'u', `Exam ${i}`);
      await q("INSERT INTO deadlines (id, ad_id, user_id, type, date, is_primary) VALUES (?, ?, 'u', 'app_end', ?, 1)", `d${i}`, id, date);
    }
    await q("INSERT INTO pref_times (id, user_id, time, created_at) VALUES ('t', 'u', '09:30', 1)");
    await reconcile(env, { userId: 'u', limit: 1 }, chosen); // what the API does when a time is added
    let sent = 0;
    const push = (async () => { sent++; return new Response(null, { status: 201 }); }) as unknown as typeof fetch;
    for (let m = 1; m <= 30; m++) await runTick(env, chosen + m * 60_000, push);
    expect(sent).toBe(20);
  }, 60_000);
});
