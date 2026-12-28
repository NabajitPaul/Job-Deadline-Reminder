// VAPID keys are generated once on first use and stored in the user's own D1 database,
// so no manual key-generation step is needed (important when everything is set up from a phone).
import type { Env } from './types';
import { generateVapid, type VapidKeys } from './push';

let memo: VapidKeys | null = null;
let originSaved = false;

export async function getVapid(env: Env): Promise<VapidKeys> {
  if (memo) return memo;
  let row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'vapid'").first<{ value: string }>();
  if (!row) {
    const k = await generateVapid();
    await env.DB.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('vapid', ?)").bind(JSON.stringify(k)).run();
    row = (await env.DB.prepare("SELECT value FROM meta WHERE key = 'vapid'").first<{ value: string }>())!;
  }
  memo = JSON.parse(row.value) as VapidKeys;
  return memo;
}

/** Remember the site origin (used as the VAPID "sub" contact for scheduled sends, which have no request). */
export async function rememberOrigin(env: Env, origin: string): Promise<void> {
  if (originSaved) return;
  originSaved = true;
  await env.DB.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('origin', ?)").bind(origin).run();
}

export async function getSubject(env: Env): Promise<string> {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'origin'").first<{ value: string }>();
  return row && row.value.startsWith('https://') ? row.value : 'mailto:noreply@example.com';
}
