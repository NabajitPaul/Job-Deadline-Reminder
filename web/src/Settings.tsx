import { useEffect, useState } from 'react';
import { api, ApiError, syncReminders, type Prefs } from './api';
import { logout } from './firebase';
import { disablePush, enablePush, pushState, pushSupported, type PushState } from './push';
import { Confirm, useApp } from './ui';
import { REMINDER_LABEL, fmtWhen } from './util';

const KINDS = ['d10', 'd7', 'd5', 'd3', 'd2', 'd1', 'd0'];
export default function SettingsScreen() {
  const { prefs, setPrefs, vapid, toast, email, refreshMeta, go } = useApp();
  const [gs, setGs] = useState<Awaited<ReturnType<typeof api.googleStatus>> | null>(null);
  useEffect(() => { api.googleStatus().then(setGs).catch(() => {}); const g = new URLSearchParams(location.search).get('google'); if (g) toast(g === 'connected' ? 'Google Calendar connected. Events appear within about 2 minutes.' : g === 'noscope' ? 'Not connected: tick the calendar permission on the Google screen.' : g === 'apioff' ? 'Not connected: the Google Calendar API is not enabled for your Google project.' : 'Google Calendar was not connected. Try again.'); /* eslint-disable-next-line */ }, []);
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const [push, setPush] = useState<PushState>('off'); const [busy, setBusy] = useState(false); const [ask, setAsk] = useState(false); const [typed, setTyped] = useState('');
  const [installEvt, setInstallEvt] = useState<Event & { prompt?: () => Promise<void> } | null>(null);
  useEffect(() => { pushState().then(setPush).catch(() => setPush('unsupported')); const h = (e: Event) => { e.preventDefault(); setInstallEvt(e); }; window.addEventListener('beforeinstallprompt', h); return () => window.removeEventListener('beforeinstallprompt', h); }, []);
  if (!prefs) return null;
  async function save(p: Partial<Prefs> & { pauseDays?: number }) { try { setPrefs(await api.prefs(p)); toast('Saved.'); await syncReminders(); } catch (e) { toast((e as ApiError).message); } }
  async function wrap(fn: () => Promise<void>) { setBusy(true); try { await fn(); } catch (e) { toast((e as Error).message || 'Something went wrong.'); } finally { setBusy(false); } }
  const standalone = matchMedia('(display-mode: standalone)').matches;
  return (
    <>
      <h1>Settings</h1>
      <div className="card"><div className="btns" style={{ marginTop: 0 }}><button className="btn" onClick={() => go('/profile')}>Profile and password</button><button className="btn" onClick={() => go('/history')}>Notification history</button></div></div>
      <h2>Notifications</h2>
      <div className="card">
        {push === 'unsupported' && <div className="warn">This browser cannot receive push notifications. {!standalone && 'On Android, open the app from the home screen icon in Chrome or Brave.'}</div>}
        {push === 'denied' && <div className="warn">Notifications are blocked. Open Android Settings › Apps › your browser or Job Reminder › Notifications, allow them, then return here.</div>}
        {push === 'on' ? <div className="ok">Notifications are on for this phone.</div> : <div className="mut">Reminders arrive as push notifications, sent from the server even when the app is closed.</div>}
        <div className="btns">
          {push !== 'on' && pushSupported() && <button className="btn pri" disabled={busy} onClick={() => wrap(async () => { setPush(await enablePush(vapid)); await refreshMeta(); })}>Turn on notifications</button>}
          {push === 'on' && <><button className="btn" disabled={busy} onClick={() => wrap(async () => { const r = await api.testPush(); toast(r.sent ? 'Test sent. Check your notification panel.' : 'Could not reach this phone. Turn notifications off and on again.'); })}>Send test notification</button>
            <button className="btn" disabled={busy} onClick={() => wrap(async () => { await disablePush(); setPush('off'); await refreshMeta(); })}>Turn off</button></>}
        </div>
        <p className="mut">These are notifications, not a guaranteed alarm. Battery saver can delay them: set the app’s battery use to Unrestricted in Android Settings.</p>
      </div>
      <h2>Reminder schedule</h2>
      <div className="card">
        <p className="mut" style={{ marginTop: 0 }}>Choose your reminder times on the Reminders page. Below, choose which days you want to be reminded.</p>
        <div className="btns" style={{ marginBottom: 6 }}><button className="btn sm pri" onClick={() => go('/reminders')}>Choose reminder times</button></div>
        <label>Time zone<input value={prefs.timezone} readOnly /></label>
        {KINDS.map((k) => <div className="sw" key={k}><span>{REMINDER_LABEL[k]}</span><input type="checkbox" style={{ width: 24, minHeight: 24 }} checked={prefs.enabledKinds.includes(k)} aria-label={REMINDER_LABEL[k]}
          onChange={(e) => save({ enabledKinds: e.target.checked ? [...prefs.enabledKinds, k] : prefs.enabledKinds.filter((x) => x !== k) })} /></div>)}
        <div className="sw"><span>Repeat on the last date (4 hours later)</span><input type="checkbox" style={{ width: 24, minHeight: 24 }} checked={prefs.finalRepeat} onChange={(e) => save({ finalRepeat: e.target.checked })} /></div>
        <div className="sw"><span>Sound</span><select style={{ width: 130 }} value={prefs.sound} onChange={(e) => save({ sound: e.target.value as Prefs['sound'] })}><option value="default">On</option><option value="silent">Silent</option></select></div>
        <div className="sw"><span>Vibrate</span><input type="checkbox" style={{ width: 24, minHeight: 24 }} checked={prefs.vibrate} onChange={(e) => save({ vibrate: e.target.checked })} /></div>
        <div className="sw"><span>{prefs.pausedUntil ? `Paused until ${fmtWhen(prefs.pausedUntil)}` : 'Pause all reminders'}</span>
          <button className="btn sm" onClick={() => save({ pauseDays: prefs.pausedUntil ? 0 : 3 })}>{prefs.pausedUntil ? 'Resume' : 'Pause 3 days'}</button></div>
        <p className="mut">Changing these updates every saved advertisement. Reminders already sent are not repeated.</p>
      </div>
      <h2>Google Calendar</h2>
      <div className="card">
        {!gs ? <span className="mut">Checking...</span> : !gs.configured ? <div className="warn">Not set up on the server yet. Follow the Google Calendar steps in the setup guide, then come back here.</div> : <>
          {gs.status === 'reauth' && <div className="err">Google access ended. Connect again.</div>}
          {gs.connected && gs.status !== 'reauth' ? <div className="ok">Connected. {gs.events} events in your calendar{gs.lastSyncAt ? `, last sync ${fmtWhen(gs.lastSyncAt)}` : ', first sync within 2 minutes'}.</div> : <p className="mut" style={{ marginTop: 0 }}>Adds each last date, your reminders and alarms to your Google Calendar automatically and keeps them up to date. Last-date events use your own Google Calendar notification settings.</p>}
          {gs.error && <div className="warn">{gs.error}</div>}
          <div className="btns">{(!gs.connected || gs.status === 'reauth') && <button className="btn pri" disabled={busy} onClick={() => wrap(async () => { location.href = (await api.googleStart()).url; })}>Connect Google Calendar</button>}
            {gs.connected && <button className="btn" disabled={busy} onClick={() => wrap(async () => { await api.googleDisconnect(); setGs({ ...gs, connected: false }); toast('Disconnecting. The events are removed within about 2 minutes.'); })}>Disconnect and remove events</button>}</div></>}
      </div>
      <h2>Appearance</h2>
      <div className="card"><select value={prefs.theme} onChange={(e) => save({ theme: e.target.value as Prefs['theme'] })} aria-label="Theme"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></div>
      {!standalone && <><h2>Install</h2><div className="card">{ios ? <ol style={{ margin: 0, paddingLeft: 20 }}><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button.</li><li>Choose <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. Notifications on iPhone need iOS 16.4 or newer and the app opened from the home screen.</li></ol> : installEvt ? <button className="btn pri" onClick={() => installEvt.prompt?.()}>Add to home screen</button> : <p className="mut" style={{ margin: 0 }}>In Chrome or Brave, open the ⋮ menu and tap “Add to Home screen” or “Install app”.</p>}</div></>}
      <h2>Your data</h2>
      <div className="card"><div className="btns" style={{ marginTop: 0 }}><button className="btn" onClick={() => wrap(() => api.download('csv'))}>Export CSV</button><button className="btn" onClick={() => wrap(() => api.download('json'))}>Export JSON</button></div></div>
      <h2>Account</h2>
      <div className="card"><div className="mut">{email}</div><div className="btns"><button className="btn" onClick={() => logout()}>Sign out</button><button className="btn dng" onClick={() => setAsk(true)}>Delete account and data</button></div></div>
      {ask && <div className="sheet" onClick={() => setAsk(false)}><div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true"><h3>Delete everything?</h3><p className="mut">All advertisements, reminders and history are erased. Type DELETE to confirm.</p>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type DELETE" /><div className="btns"><button className="btn dng" disabled={typed !== 'DELETE'} onClick={() => wrap(async () => { await disablePush().catch(() => {}); await api.deleteAccount(); await logout(); })}>Delete everything</button><button className="btn" onClick={() => setAsk(false)}>Cancel</button></div></div></div>}
    </>
  );
}
void Confirm;
