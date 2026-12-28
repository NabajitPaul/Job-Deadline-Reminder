import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { api, type Prefs } from './api';
import { watchUser } from './firebase';
import Login from './Login';
import AddAd from './AddAd';
import SettingsScreen from './Settings';
import ProfileScreen from './Profile';
import RingScreen from './Ring';
import CalendarScreen from './Calendar';
import CategoryScreen from './Category';
import { GROUPS, type GroupKey } from './groups';
import { AdsScreen, DetailScreen, HistoryScreen, HomeScreen } from './screens';
import RemindersScreen from './Reminders';
import { AppCtx, BottomNav, ErrorBox, Spinner } from './ui';

const urlIn = (s: string) => /https?:\/\/[^\s<>"']+/.exec(s)?.[0] ?? '';

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [loc, setLoc] = useState(() => location.pathname + location.search);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [meta, setMeta] = useState({ vapid: '', devices: 0, unread: 0, hasTimes: true });
  const [updated, setUpdated] = useState(false);
  useEffect(() => { const h = () => setUpdated(true); window.addEventListener('sw-updated', h); return () => window.removeEventListener('sw-updated', h); }, []);
  const [fatal, setFatal] = useState(''); const [msg, setMsg] = useState('');

  useEffect(() => watchUser(setUser), []);
  const go = useCallback((p: string, replace = false) => { (replace ? history.replaceState : history.pushState).call(history, null, '', p); setLoc(p); window.scrollTo(0, 0); }, []);
  useEffect(() => {
    const pop = () => setLoc(location.pathname + location.search);
    const sw = (e: MessageEvent) => { if (e.data?.type === 'navigate') go(String(e.data.url)); if (e.data?.type === 'ring') go(`/ring?${new URLSearchParams({ u: String(e.data.url), t: String(e.data.title), b: String(e.data.body) })}`); };
    window.addEventListener('popstate', pop); navigator.serviceWorker?.addEventListener('message', sw);
    return () => { window.removeEventListener('popstate', pop); navigator.serviceWorker?.removeEventListener('message', sw); };
  }, [go]);
  const toast = useCallback((m: string) => { setMsg(m); setTimeout(() => setMsg(''), 3500); }, []);

  const refreshMeta = useCallback(async () => {
    try { const b = await api.bootstrap(); setPrefs(b.preferences); setMeta({ vapid: b.vapidPublicKey, devices: b.devices, unread: b.unread, hasTimes: b.hasTimes }); setFatal(''); }
    catch (e) { setFatal((e as Error).message); }
  }, []);
  useEffect(() => { if (user) void refreshMeta(); else setPrefs(null); }, [user, refreshMeta]);

  useEffect(() => { // theme
    const apply = () => { const t = prefs?.theme ?? 'system'; document.documentElement.dataset.theme = t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t; };
    apply(); const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', apply); return () => mq.removeEventListener('change', apply);
  }, [prefs?.theme]);

  if (user === undefined) return <Spinner />;
  if (!user) return <Login />;
  const [path, query = ''] = loc.split('?'); const q = new URLSearchParams(query);
  let body;
  const adm = /^\/ads\/([0-9a-f-]{36})$/.exec(path);
  if (adm) body = <DetailScreen key={adm[1]} id={adm[1]} />;
  else if (path === '/share' || path === '/add') {
    const shared = path === '/share' ? urlIn(q.get('url') || '') || urlIn(q.get('text') || '') || urlIn(q.get('title') || '') : q.get('url') || '';
    body = <AddAd key={loc} initialUrl={shared} editId={path === '/add' ? q.get('edit') || '' : ''} />;
  } else if (path === '/ads') body = <AdsScreen />;
  else if (path === '/reminders') body = <RemindersScreen />;
  else if (path === '/history') body = <HistoryScreen />;
  else if (path === '/settings') body = <SettingsScreen />;
  else if (path === '/ring') body = <RingScreen key={loc} q={q} />;
  else if (path === '/calendar') body = <CalendarScreen />;
  else if (path === '/profile') body = <ProfileScreen />;
  else if (GROUPS.some((g) => path === `/category/${g.key}`)) body = <CategoryScreen key={path} group={path.slice('/category/'.length) as GroupKey} />;
  else body = <HomeScreen key={loc} />;

  return (
    <AppCtx.Provider value={{ prefs, setPrefs, vapid: meta.vapid, devices: meta.devices, unread: meta.unread, hasTimes: meta.hasTimes, refreshMeta, toast, go, email: user.email }}>
      <main className="app">{fatal ? <ErrorBox msg={fatal} retry={refreshMeta} /> : prefs ? body : <Spinner />}</main>
      <BottomNav path={path === '/share' ? '/add' : adm ? '/ads' : path === '/history' || path === '/profile' ? '/settings' : path.startsWith('/category/') ? '/' : path} />
      {updated && <div className="toast" role="status" style={{ bottom: 'calc(150px + var(--sab))' }}>A new version is ready. <button className="btn sm" onClick={() => location.reload()}>Reload</button></div>}
      {msg && <div className="toast" role="status">{msg}</div>}
    </AppCtx.Provider>
  );
}
