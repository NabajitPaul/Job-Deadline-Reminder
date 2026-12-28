import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, ApiError, type CalEvent, type DeadlineType } from './api';
import { ErrorBox, useApp } from './ui';
import { fmtDate, fmtTime } from './util';

export const EVENT: Record<DeadlineType, { label: string; color: string }> = {
  app_start: { label: 'Application opens', color: '#2f6fed' }, app_end: { label: 'Last date to apply', color: '#d32f2f' }, fee_payment: { label: 'Fee last date', color: '#d9631e' },
  correction: { label: 'Correction window', color: '#b7791f' }, exam: { label: 'Exam', color: '#7c4dff' }, admit_card: { label: 'Admit card', color: '#0f766e' },
  doc_verification: { label: 'Document verification', color: '#607d8b' }, other: { label: 'Other date', color: '#8a8f9c' },
};
const DAY = 86400000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function useEvents(from: string, to: string) {
  const [ev, setEv] = useState<CalEvent[]>([]); const [err, setErr] = useState(''); const [loading, setLoading] = useState(true);
  useEffect(() => { let live = true; setLoading(true); setErr(''); api.calendar(from, to).then((r) => live && (setEv(r.events), setLoading(false))).catch((e: ApiError) => live && (setErr(e.message), setLoading(false))); return () => { live = false; }; }, [from, to]);
  return { ev, err, loading };
}

/** Next exam and admit-card dates (used on the Home screen). */
export function UpcomingDates() {
  const t = todayIST(); const { go } = useApp();
  const { ev } = useEvents(t, iso(new Date(utc(t).getTime() + 60 * DAY)));
  const list = ev.filter((e) => (e.type === 'exam' || e.type === 'admit_card') && e.status !== 'not_interested').slice(0, 5);
  if (!list.length) return null;
  return <><h2>Exam and admit card dates</h2>{list.map((e, i) => (
    <div className="card" key={i} role="link" tabIndex={0} style={{ cursor: 'pointer', borderLeft: `6px solid ${EVENT[e.type].color}` }} onClick={() => go(`/ads/${e.adId}`)} onKeyDown={(k) => k.key === 'Enter' && go(`/ads/${e.adId}`)}>
      <b>{e.title}</b><div className="mut">{EVENT[e.type].label} · {fmtDate(e.date)}</div></div>))}</>;
}

export default function CalendarScreen() {
  const { go } = useApp();
  const [mode, setMode] = useState<'month' | 'week'>('month'); const [cur, setCur] = useState(() => utc(todayIST())); const [sel, setSel] = useState(todayIST());
  const range = useMemo(() => {
    if (mode === 'week') { const s = new Date(cur.getTime() - cur.getUTCDay() * DAY); return { start: s, days: 7 }; }
    const first = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth(), 1)); return { start: new Date(first.getTime() - first.getUTCDay() * DAY), days: 42 };
  }, [mode, cur]);
  const from = iso(range.start); const to = iso(new Date(range.start.getTime() + (range.days - 1) * DAY));
  const { ev, err, loading } = useEvents(from, to);
  const byDay = useMemo(() => { const m = new Map<string, CalEvent[]>(); for (const e of ev) m.set(e.date, [...(m.get(e.date) ?? []), e]); return m; }, [ev]);
  const step = (n: number) => setCur((c) => mode === 'week' ? new Date(c.getTime() + n * 7 * DAY) : new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth() + n, 1)));
  const title = mode === 'month' ? cur.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : `${fmtDate(from)} to ${fmtDate(to)}`;
  const today = todayIST(); const days = Array.from({ length: range.days }, (_, i) => iso(new Date(range.start.getTime() + i * DAY)));
  const Row = ({ e }: { e: CalEvent }) => (
    <div className="rem" role="link" tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => go(`/ads/${e.adId}`)} onKeyDown={(k) => k.key === 'Enter' && go(`/ads/${e.adId}`)}>
      <div><b>{e.title}</b><div className="mut">{EVENT[e.type].label}{e.time ? ` · ${fmtTime(e.time)}` : ''}</div></div><span aria-hidden style={{ width: 12, height: 12, borderRadius: 6, background: EVENT[e.type].color, flex: 'none' }} /></div>);
  return (
    <>
      <h1>Calendar</h1>
      <div className="tabs"><button aria-pressed={mode === 'month'} onClick={() => setMode('month')}>Month</button><button aria-pressed={mode === 'week'} onClick={() => setMode('week')}>Week</button></div>
      <div className="top" style={{ margin: '10px 0' }}><button className="btn sm" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft size={18} /></button><b>{title}</b><button className="btn sm" aria-label="Next" onClick={() => step(1)}><ChevronRight size={18} /></button></div>
      {err && <ErrorBox msg={err} />}
      {mode === 'month' ? (
        <div className="card" style={{ padding: 8, opacity: loading ? .6 : 1 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', textAlign: 'center' }}>{WD.map((w) => <div key={w} className="mut" style={{ fontSize: '.75rem' }}>{w}</div>)}
            {days.map((d) => { const inMonth = utc(d).getUTCMonth() === cur.getUTCMonth(); const es = byDay.get(d) ?? [];
              return <button key={d} onClick={() => setSel(d)} aria-label={`${fmtDate(d)}, ${es.length} events`} aria-pressed={sel === d}
                style={{ minHeight: 52, border: 0, borderRadius: 12, background: sel === d ? 'var(--chip)' : 'none', opacity: inMonth ? 1 : .4, outline: d === today ? '2px solid var(--acc)' : 'none' }}>
                <div>{Number(d.slice(8))}</div><div style={{ display: 'flex', gap: 2, justifyContent: 'center', minHeight: 8 }}>{es.slice(0, 3).map((e, i) => <span key={i} style={{ width: 6, height: 6, borderRadius: 3, background: EVENT[e.type].color }} />)}</div></button>; })}
          </div>
        </div>
      ) : days.map((d) => <div className="card" key={d} style={d === today ? { outline: '2px solid var(--acc)' } : undefined}><b>{WD[utc(d).getUTCDay()]} {fmtDate(d)}</b>{(byDay.get(d) ?? []).length ? byDay.get(d)!.map((e, i) => <Row key={i} e={e} />) : <div className="mut">Nothing on this day</div>}</div>)}
      {mode === 'month' && <><h2>{fmtDate(sel)}</h2><div className="card">{(byDay.get(sel) ?? []).length ? byDay.get(sel)!.map((e, i) => <Row key={i} e={e} />) : <span className="mut">Nothing on this day.</span>}</div></>}
      <div className="card"><div className="meta" style={{ marginTop: 0 }}>{Object.values(EVENT).map((e) => <span key={e.label}><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: e.color, marginRight: 6 }} />{e.label}</span>)}</div></div>
    </>
  );
}
