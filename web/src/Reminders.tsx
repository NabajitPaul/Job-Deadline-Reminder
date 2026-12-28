import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { api, ApiError, syncReminders, type Alarm, type Exam, type SlotTime, type Upcoming } from './api';
import { ErrorBox, Spinner, useApp } from './ui';
import { REMINDER_LABEL, fmtDate, fmtTime, fmtWhen, timeIn } from './util';

export default function RemindersScreen() {
  const { go, toast, prefs, refreshMeta } = useApp();
  const tz = prefs?.timezone ?? 'Asia/Kolkata';
  const [rows, setRows] = useState<Upcoming[] | null>(null); const [exams, setExams] = useState<Exam[]>([]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [alarms, setAlarms] = useState<Alarm[]>([]); const [nd, setNd] = useState<Record<string, { date: string; time: string; label: string }>>({});
  const [times, setTimes] = useState<SlotTime[]>([]); const [newTime, setNewTime] = useState<Record<string, string>>({});
  const [gt, setGt] = useState<{ id: string; time: string; enabled: boolean }[]>([]); const [gNew, setGNew] = useState('');
  useEffect(() => { api.globalTimes().then((r) => setGt(r.times)).catch(() => {}); }, []);
  const [open, setOpen] = useState<Set<string>>(new Set()); const [edit, setEdit] = useState<{ id: string; time: string } | null>(null);
  const load = useCallback(() => { setErr(''); api.reminders().then((r) => { setRows(r.reminders); setExams(r.exams); setTimes(r.times); setAlarms(r.alarms); }).catch((e: ApiError) => setErr(e.message)); }, []);
  useEffect(load, [load]);

  const groups = useMemo(() => {
    const m = new Map<string, Upcoming[]>(); // one group per examination id
    for (const r of rows ?? []) m.set(r.adId, [...(m.get(r.adId) ?? []), r]);
    return exams.map((e) => {
      const items = m.get(e.adId) ?? [];
      const on = items.filter((i) => i.enabled);
      return { adId: e.adId, title: e.title, organisation: e.organisation, deadline: e.deadline.date, items, active: on.length, next: on[0] ?? null };
    }).sort((a, b) => (a.next?.fireAt ?? Infinity) - (b.next?.fireAt ?? Infinity));
  }, [rows, exams]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try { await fn(); await syncReminders(); toast(ok); load(); void refreshMeta(); } catch (e) { toast((e as ApiError).message); } finally { setBusy(false); }
  }
  const setAll = (items: Upcoming[], enabled: boolean) => run(async () => { for (const i of items) if (i.enabled !== enabled) await api.patchReminder(i.id, { enabled }); }, enabled ? 'All reminders on.' : 'All reminders off.');

  if (err) return <ErrorBox msg={err} retry={load} />;
  if (!rows) return <Spinner />;
  return (
    <>
      <h1>Reminders</h1>
      <div className="card">
        <h3>Daily reminder times (all examinations)</h3>
        <div className="mut">Reminders are sent only at times you choose here (or add to one examination below). Every examination is reminded at each time, on each reminder day switched on in Settings. Applied examinations are skipped. Changes reach all examinations within a few minutes.</div>
        <div className="chips" aria-label="Quick add">{[['09:00', '9 AM'], ['11:00', '11 AM'], ['14:00', '2 PM'], ['17:00', '5 PM'], ['20:00', '8 PM'], ['23:00', '11 PM']].map(([v, l]) => (
          <button key={v} className="chip" disabled={busy || gt.some((t) => t.time === v)} onClick={() => run(async () => { setGt((await api.addGlobalTime(v)).times); }, `${l} added.`)}>+ {l}</button>))}</div>
        {gt.length === 0 ? <div className="mut">No daily times yet. Without a time, no day-based reminders are sent.</div> : gt.map((t) => (
          <div className="rem" key={t.id}><b>{fmtTime(t.time)}{t.enabled ? '' : ' · off'}</b>
            <div className="btns" style={{ marginTop: 0 }}>
              <button className="btn sm" disabled={busy} onClick={() => run(async () => { setGt((await api.patchGlobalTime(t.id, !t.enabled)).times); }, t.enabled ? 'Time off.' : 'Time on.')}>{t.enabled ? 'Pause' : 'Resume'}</button>
              <button className="btn sm dng" disabled={busy} onClick={() => run(async () => { setGt((await api.delGlobalTime(t.id)).times); }, 'Time removed.')}>Delete</button></div></div>))}
        <div className="btns"><input type="time" style={{ width: 150 }} value={gNew} aria-label="Add a daily time" onChange={(e) => setGNew(e.target.value)} />
          <button className="btn pri sm" disabled={busy || !gNew} onClick={() => run(async () => { setGt((await api.addGlobalTime(gNew)).times); setGNew(''); }, 'Time added.')}>Add time</button></div>
      </div>
      {groups.length === 0 ? <div className="empty"><b>No open examinations</b>Save an advertisement with a last date and it appears here.</div> : groups.map((g) => {
        const isOpen = open.has(g.adId);
        return (
          <div className="card" key={g.adId}>
            <button className="back" style={{ width: '100%', textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }} aria-expanded={isOpen}
              onClick={() => setOpen((s) => { const n = new Set(s); n.has(g.adId) ? n.delete(g.adId) : n.add(g.adId); return n; })}>
              <span style={{ color: 'var(--ink)', minWidth: 0 }}><b>{g.title}</b>
                <span className="mut" style={{ display: 'block', fontWeight: 400 }}>{g.active} of {g.items.length} on · {g.next ? `next ${fmtWhen(g.next.fireAt)}` : g.items.length ? 'none active' : 'no upcoming day reminders'}</span></span>
              <ChevronDown style={{ transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform .2s', flex: 'none' }} />
            </button>
            {isOpen && <>
              <div className="mut">Last date {fmtDate(g.deadline)}{g.organisation ? ` · ${g.organisation}` : ''}</div>
              {g.items.map((r) => (
                <div className="rem" key={r.id} style={{ flexWrap: 'wrap' }}>
                  <div><b>{REMINDER_LABEL[r.kind] ?? r.kind}</b><div className="mut">{fmtWhen(r.fireAt)}{r.paused ? ' · paused' : ''}{r.enabled ? '' : ' · off'}</div></div>
                  <div className="btns" style={{ marginTop: 0 }}>
                    <button className="btn sm" disabled={busy} onClick={() => setEdit({ id: r.id, time: timeIn(r.fireAt, tz) })}>Change time</button>
                    <button className="btn sm" disabled={busy} onClick={() => run(() => api.patchReminder(r.id, { enabled: !r.enabled }), r.enabled ? 'Reminder off.' : 'Reminder on.')}>{r.enabled ? 'Turn off' : 'Turn on'}</button>
                  </div>
                  {edit?.id === r.id && (
                    <div style={{ width: '100%' }}>
                      <input type="time" value={edit.time} onChange={(e) => setEdit({ id: r.id, time: e.target.value })} aria-label="Reminder time" />
                      <div className="btns"><button className="btn pri sm" disabled={busy || !edit.time} onClick={() => run(async () => { await api.patchReminder(r.id, { time: edit.time }); setEdit(null); }, 'Time saved.')}>Save time</button>
                        <button className="btn sm" onClick={() => setEdit(null)}>Cancel</button></div>
                    </div>)}
                </div>
              ))}
              <h3 style={{ marginTop: 14 }}>Extra reminder times</h3>
              <div className="mut">Also sent at these times on every reminder day (as many as you like).</div>
              {times.filter((t) => t.adId === g.adId).map((t) => (
                <div className="rem" key={t.id}><b>{fmtTime(t.time)}{t.enabled ? '' : ' · off'}</b>
                  <div className="btns" style={{ marginTop: 0 }}>
                    <button className="btn sm" disabled={busy} onClick={() => run(() => api.patchTime(g.adId, t.id, { enabled: !t.enabled }), t.enabled ? 'Time off.' : 'Time on.')}>{t.enabled ? 'Turn off' : 'Turn on'}</button>
                    <button className="btn sm dng" disabled={busy} onClick={() => run(() => api.delTime(g.adId, t.id), 'Time removed.')}>Delete</button>
                  </div></div>))}
              <div className="btns"><input type="time" style={{ width: 150 }} value={newTime[g.adId] ?? ''} aria-label="New reminder time" onChange={(e) => setNewTime((s) => ({ ...s, [g.adId]: e.target.value }))} />
                <button className="btn pri sm" disabled={busy || !newTime[g.adId]} onClick={() => run(async () => { await api.addTime(g.adId, newTime[g.adId]); setNewTime((s) => ({ ...s, [g.adId]: '' })); }, 'Time added.')}>Add time</button></div>
              <h3 style={{ marginTop: 14 }}>My own alarms</h3>
              <div className="mut">Pick an exact date and time. Add as many as you like on the same day (up to 20 upcoming per examination).</div>
              {alarms.filter((a) => a.adId === g.adId).map((a) => (
                <div className="rem" key={a.id}><div><b>{fmtWhen(a.fireAt)}{a.enabled ? '' : ' · off'}</b>{a.label && <div className="mut">{a.label}</div>}</div>
                  <div className="btns" style={{ marginTop: 0 }}>
                    <button className="btn sm" disabled={busy} onClick={() => run(() => api.patchAlarm(g.adId, a.id, !a.enabled), a.enabled ? 'Alarm off.' : 'Alarm on.')}>{a.enabled ? 'Turn off' : 'Turn on'}</button>
                    <button className="btn sm dng" disabled={busy} onClick={() => run(() => api.delAlarm(g.adId, a.id), 'Alarm deleted.')}>Delete</button></div></div>))}
              {(() => { const f = nd[g.adId] ?? { date: '', time: '', label: '' }; const set = (p: Partial<typeof f>) => setNd((s) => ({ ...s, [g.adId]: { ...f, ...p } }));
                return <div><div className="btns" style={{ marginTop: 6 }}><input type="date" style={{ flex: 1, minWidth: 140 }} value={f.date} aria-label="Alarm date" onChange={(e) => set({ date: e.target.value })} />
                  <input type="time" style={{ flex: 1, minWidth: 120 }} value={f.time} aria-label="Alarm time" onChange={(e) => set({ time: e.target.value })} /></div>
                  <input placeholder="Note (optional), e.g. Pay the fee" maxLength={80} value={f.label} style={{ marginTop: 8 }} onChange={(e) => set({ label: e.target.value })} />
                  <div className="btns"><button className="btn pri sm" disabled={busy || !f.date || !f.time} onClick={() => run(async () => { await api.addAlarm(g.adId, f); setNd((s) => ({ ...s, [g.adId]: { date: f.date, time: '', label: '' } })); }, 'Alarm set.')}>Set alarm</button></div></div>; })()}
              <div className="btns">
                <button className="btn sm" onClick={() => go(`/ads/${g.adId}`)}>Open examination</button>
                {g.items.length > 0 && <button className="btn sm" disabled={busy} onClick={() => setAll(g.items, g.active === 0)}>{g.active === 0 ? 'Turn all on' : 'Turn all off'}</button>}
              </div>
            </>}
          </div>
        );
      })}
    </>
  );
}
