import { handleApi } from './api';
import { runTick } from './notify';
import { googleCallback, runCalendar } from './gcal';
import type { Env } from './types';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/google/callback') return googleCallback(request, env);
    if (pathname.startsWith('/api/') || pathname === '/api') return handleApi(request, env);
    // Everything else is the PWA (static assets, SPA fallback handled by the assets binding).
    return env.ASSETS.fetch(request);
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const fail = (tag: string) => (e: unknown) => console.error(tag, e instanceof Error ? e.message : String(e));
    if (event.cron === '*/2 * * * *') { // Google Calendar sync
      ctx.waitUntil(runCalendar(env).catch(fail('gcal_error')));
      return;
    }
    // Every minute: reminders, extra reminder times and alarms.
    ctx.waitUntil(runTick(env, Math.max(Date.now(), event.scheduledTime || 0)).catch(fail('scheduler_error')));
  },
} satisfies ExportedHandler<Env>;
