import { createContext, useContext, useState, type ReactNode } from 'react';
import { Home, ListChecks, Bell, CalendarDays, Settings, Plus, ExternalLink } from 'lucide-react';
import type { Ad, Prefs } from './api';
import { daysText, fmtDate, fmtTime, safeHref, STATUS_LABEL, tone, CATEGORY_LABEL } from './util';

export interface Ctx {
  prefs: Prefs | null; setPrefs: (p: Prefs) => void; vapid: string; devices: number; unread: number; hasTimes: boolean;
  refreshMeta: () => Promise<void>; toast: (m: string) => void; go: (path: string, replace?: boolean) => void; email: string | null;
}
export const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppCtx);

export const Spinner = () => <div role="status" aria-label="Loading"><div className="sk" /><div className="sk" /><div className="sk" /></div>;
export const ErrorBox = ({ msg, retry }: { msg: string; retry?: () => void }) => (
  <div className="err" role="alert">{msg}{retry && <div className="btns"><button className="btn sm" onClick={retry}>Try again</button></div>}</div>
);

export function useAsync<T>() {
  const [state, set] = useState<{ data: T | null; err: string; loading: boolean }>({ data: null, err: '', loading: true });
  return [state, set] as const;
}

export function Confirm({ title, body, action, danger, onYes, onNo }: { title: string; body: string; action: string; danger?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="sheet" onClick={onNo}><div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
      <h3>{title}</h3><p className="mut">{body}</p>
      <div className="btns"><button className={`btn ${danger ? 'dng' : 'pri'}`} onClick={onYes}>{action}</button><button className="btn" onClick={onNo}>Cancel</button></div>
    </div></div>
  );
}

export function AdCard({ ad }: { ad: Ad }) {
  const { go } = useApp();
  const t = tone(ad);
  const href = safeHref(ad.applicationUrl);
  return (
    <div className={`card xcard t-${t}`}>
      <div className="row" onClick={() => go(`/ads/${ad.id}`)} role="link" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && go(`/ads/${ad.id}`)}>
        <div style={{ minWidth: 0 }}>
          <h3>{ad.title}</h3>
          <div className="mut">{ad.organisation || CATEGORY_LABEL[ad.category]}</div>
        </div>
        <span className="badge">{daysText(ad)}</span>
      </div>
      <div className="meta">
        <span>Last date: <b>{ad.deadline ? `${fmtDate(ad.deadline.date)}${ad.deadline.time ? `, ${fmtTime(ad.deadline.time)}` : ''}` : 'not set'}</b></span>
        <span>{STATUS_LABEL[ad.effectiveStatus]}</span>
      </div>
      <div className="btns">
        <button className="btn sm" onClick={() => go(`/ads/${ad.id}`)}>View details</button>
        {href && <a className="btn sm" href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />Apply page</a>}
      </div>
    </div>
  );
}

const TABS = [
  { path: '/', label: 'Home', icon: Home }, { path: '/ads', label: 'My Ads', icon: ListChecks },
  { path: '/reminders', label: 'Reminders', icon: Bell }, { path: '/calendar', label: 'Calendar', icon: CalendarDays }, { path: '/settings', label: 'Settings', icon: Settings },
];
export function BottomNav({ path }: { path: string }) {
  const { go, unread } = useApp();
  return (
    <>
      {path !== '/add' && <button className="fab" onClick={() => go('/add')} aria-label="Add New Advertisement"><Plus />Add New Advertisement</button>}
      <nav className="nav" aria-label="Main">
        {TABS.map((t) => {
          const on = t.path === '/' ? path === '/' : path.startsWith(t.path);
          return (
            <button key={t.path} aria-current={on ? 'page' : undefined} onClick={() => go(t.path)}>
              <t.icon size={22} />{t.label}{t.path === '/settings' && unread > 0 && <span className="dot">{unread > 99 ? '99+' : unread}</span>}
            </button>
          );
        })}
      </nav>
    </>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label>{label}{children}</label>;
}
