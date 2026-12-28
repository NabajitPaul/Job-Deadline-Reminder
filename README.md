# Smart Job Reminder

Installable Android PWA that saves government job and exam notices and sends push reminders 10, 7, 5, 3, 2 and 1 days before the last date, and on the last date itself, at the times you choose (Asia/Kolkata). There is no default time.

**Parts (all free tier, no card):** React PWA + Cloudflare Worker API + Cloudflare D1 database + Cloudflare cron (every minute) + Firebase Authentication (login only) + Web Push (VAPID).
Firebase scheduled functions need a paid plan, so Cloudflare cron replaces them.

## Upgrading an existing deployment
```bash
npm install
npm run db:remote     # applies migration 0009 (keeps your data)
npm run deploy
```
Then open the app, go to **Reminders** and choose your time(s). Until you do, no day-based reminders are sent.
A time you had changed from the old 09:00 default is carried over.

## 1. What you need (free)
- A Cloudflare account (no card needed for Workers/D1 free plan).
- A Firebase account (use the free Spark plan, never upgrade).
- A computer with Node.js 20+ for the one-time deploy. A phone-only deploy: use GitHub Codespaces (free allowance) or Cloudflare's Git integration (steps 6b).

## 2. Install
```bash
npm install
npm test                    # unit tests
```

## 3. Firebase (login)
1. console.firebase.google.com > Add project (turn Analytics off).
2. Build > Authentication > Get started > enable **Email/Password**.
3. Project settings > General > Your apps > Add **Web app**. Copy the config values into `web/.env` (copy `web/.env.example`).
4. Authentication > Settings > Authorized domains: add your `*.workers.dev` address after step 5.
5. Put the same project id in `wrangler.toml` under `FIREBASE_PROJECT_ID`.

## 4. Cloudflare database
```bash
npx wrangler login
npx wrangler d1 create job-reminder       # copy the printed database_id into wrangler.toml
npm run db:remote                         # creates the tables
```

## 5. Build and deploy
```bash
npm run build        # type-checks, runs vite build into web/dist
npm run deploy       # uploads the PWA + API and enables the cron triggers
```
Your app address is printed, like `https://smart-job-reminder.<you>.workers.dev`. Do step 3.4 now.

## 6. Install on Android
1. Open the address in **Chrome** (Brave also works). Create an account.
2. Menu (⋮) > **Install app** / **Add to Home screen**. It opens full screen like an app.
3. Open the app > Settings > **Turn on notifications** > Allow. Tap **Send test notification** and confirm it appears in the notification panel.
4. Android Settings > Apps > Job Reminder (or your browser) > Battery > **Unrestricted**. Without this, battery saver can delay reminders.

### Save an advertisement from Chrome or Brave
- **Share:** on the notice page tap Share > **Job Reminder** (appears after the app is installed; Android decides whether Brave lists it). Check the details, tap **Confirm and save**.
- **Link:** in the app tap **Add New Advertisement**, paste the link.
- **Manual:** same button > **Type it in**. Use this when a site blocks reading.
The app cannot read your Chrome or Brave bookmarks. A browser extension would be needed, so that is not included.

## 7. Verify before you rely on it
1. `npm run typecheck` and `npm run test` must pass (fix any error shown).
2. `npm run test:e2e` runs the Worker locally with fake tokens and a fake push server. Report any failure.
3. On your phone, add a reminder time a few minutes ahead (Reminders page), then add a test ad whose last date is tomorrow. At that minute you should get a push with the app **closed**. Open it, tap the notification, confirm it opens that ad.
4. Check History shows it as Delivered.

## Google Calendar setup
1. console.cloud.google.com > create a project > APIs & Services > Library > enable **Google Calendar API**.
2. OAuth consent screen: External. Add the scope `.../auth/calendar.events`. **Publish the app** (in "Testing" mode Google ends the connection after 7 days). Google may show an "unverified app" warning for your own app.
3. Credentials > Create credentials > OAuth client ID > **Web application**. Authorised redirect URI: `<APP_URL>/api/google/callback` (APP_URL is in `wrangler.toml`).
4. Set the three secrets:
```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put TOKEN_KEY      # any long random text; keep it, changing it means reconnecting
```
5. In the app: Settings > Connect Google Calendar.

Last-date events are titled `Last Date - <name>` and follow your Google Calendar default notification settings for all-day events. Set one there (Calendar settings > your calendar > All-day event notifications).

## Free-plan limits (check current numbers on the Cloudflare and Firebase pricing pages)
Workers: 100,000 requests/day. D1: 5 million reads and 100,000 writes/day. The scheduler sends at most 6 reminders per minute; if more are due at the same minute, the rest follow in the next minutes. Automatic extraction is capped at 40 per user per day (`DAILY_EXTRACT_LIMIT`). These are fine for one person.

## Limits you should know
- Push notifications are not a guaranteed alarm. Android may delay or drop them when battery saver, Do Not Disturb or "force stop" applies.
- Extraction uses rules, not a guarantee. **Always check the date against the notice.** The line it came from is shown next to the date.
- Deleting your account removes your data from the database. The Firebase login record stays until you delete it in the Firebase console (Authentication > Users).
- Optional AI helper: uncomment `[ai]` in `wrangler.toml` (Workers AI free daily allowance). It only suggests a date, marked unverified.

## Layout
`worker/` API, extractor, scheduler, push · `web/` React PWA (`public/sw.js`, `manifest.webmanifest`) · `scripts/e2e.mjs` end-to-end test · `worker/migrations` database schema.
