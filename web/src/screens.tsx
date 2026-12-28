import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Ad, type AdDetail, type Category, type HistoryItem, type Status, type Upcoming } from './api';
import { AdCard, Confirm, ErrorBox, Spinner, useApp } from './ui';
import { CATEGORY_LABEL, DONE, looseMatch, REMINDER_LABEL, STATUS_LABEL, fmtDate, fmtTime, fmtWhen, safeHref, tone } from './util';
import { ExternalLink } from 'lucide-react';
import { UpcomingDates } from './Calendar';
import Dashboard from './Dashboard';
import { GROUPS, inGroup, todayIST } from './groups';
import { useAds } from './useAds';

const live = (a: Ad) => !DONE.includes(a.effectiveStatus) && a.effectiveStatus !== 'expired' && !!a.deadline;
const byDeadline = (a: Ad, b: Ad) => (a.deadline?.date ?? '9') .localeCompare(b.deadline?.date ?? '9');

export function HomeScreen() {
  const { ads, err, load } = useAds(); const { go, prefs, devices, hasTimes } = useApp();
  if (err) return <ErrorBox msg={err} retry={load} />;
  if (!ads) return <Spinner />;
  const upcoming = ads.filter(live).sort(byDeadline);
  const first = upcoming[0];
  return (
    <>
      <h1>Job Reminder</h1>
      {devices === 0 && <div className="warn">Notifications are off on this phone, so you will not get reminders. <button className="btn sm" onClick={() => go('/settings')}>Turn on</button></div>}
      {!hasTimes && <div className="warn">You have not chosen a reminder time, so no reminders will be sent. <button className="btn sm" onClick={() => go('/reminders')}>Choose time</button></div>}
      {prefs?.pausedUntil && <div className="warn">All reminders are paused until {fmtWhen(prefs.pausedUntil)}.</div>}
      {first ? (
        <div className="hero"><div className="mut" style={{ color: '#c9cfdd' }}>Next last date</div>
          <div className="big">{first.daysRemaining === 0 ? 'Today' : `${first.daysRemaining} day${first.daysRemaining === 1 ? '' : 's'}`}</div>
          <div style={{ marginTop: 6 }}>{first.title} · {fmtDate(first.deadline!.date)}</div></div>
      ) : null}
      <div className="stats">
        {GROUPS.map((g) => <button key={g.key} className="stat" style={{ cursor: 'pointer' }} onClick={() => go(`/category/${g.key}`)}><b>{inGroup(ads, g.key, todayIST()).length}</b><span>{g.label}</span></button>)}
      </div>
      <Dashboard ads={ads} />
      <UpcomingDates />
      <h2>UPCOMING APPLICATION DEADLINES</h2>
      {upcoming.length === 0 ? (
        <div className="empty"><b>No open deadlines</b>Open a job notice in Chrome, tap Share, and choose Job Reminder. Or add one here.<div className="btns" style={{ justifyContent: 'center' }}><button className="btn pri" onClick={() => go('/add')}>Add New Advertisement</button></div></div>
      ) : upcoming.map((a) => <AdCard key={a.id} ad={a} />)}
    </>
  );
}

const SORTS = { deadline: 'Nearest deadline', newest: 'Latest added', oldest: 'Oldest added', org: 'Organisation', status: 'Application status' } as const;
export function AdsScreen() {
  const { ads, err, load } = useAds();
  const [cat, setCat] = useState<'all' | Category>('all'); const [q, setQ] = useState(''); const [sort, setSort] = useState<keyof typeof SORTS>('deadline');
  const list = useMemo(() => {
    if (!ads) return [];
    const l = ads.filter((a) => (cat === 'all' || !!q.trim() || a.category === cat) && looseMatch(`${a.title} ${a.organisation} ${a.adNumber}`, q)); // a search ignores the category chip, so saved items never vanish
    const cmp: Record<string, (a: Ad, b: Ad) => number> = {
      deadline: (a, b) => (live(b) ? 1 : 0) - (live(a) ? 1 : 0) || byDeadline(a, b), newest: (a, b) => b.createdAt - a.createdAt, oldest: (a, b) => a.createdAt - b.createdAt,
      org: (a, b) => a.organisation.localeCompare(b.organisation), status: (a, b) => a.effectiveStatus.localeCompare(b.effectiveStatus),
    };
    return [...l].sort(cmp[sort]);
  }, [ads, cat, q, sort]);
  if (err) return <ErrorBox msg={err} retry={load} />;
  return (
    <>
      <h1>My Advertisements</h1>
      <input type="search" placeholder="Search name, organisation or advertisement no." value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
      <div className="chips" role="group" aria-label="Filter">
        {(['all', ...Object.keys(CATEGORY_LABEL)] as const).map((c) => <button key={c} className="chip" aria-pressed={cat === c} onClick={() => setCat(c as 'all' | Category)}>{c === 'all' ? 'All advertisements' : CATEGORY_LABEL[c as Category]}</button>)}
      </div>
      <select value={sort} onChange={(e) => setSort(e.target.value as keyof typeof SORTS)} aria-label="Sort by">{Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>Sort: {v}</option>)}</select>
      {!ads ? <Spinner /> : list.length === 0 ? <div className="empty"><b>{ads.length ? 'Nothing matches' : 'No advertisements yet'}</b>{ads.length ? 'Try another filter or search.' : 'Tap the Add button to save your first one.'}</div> : list.map((a) => <AdCard key={a.id} ad={a} />)}
    </>
  );
}

export function RemindersScreen() {
  const [rows, setRows] = useState<Upcoming[] | null>(null); const [err, setErr] = useState(''); const { go, toast } = useApp();
  const load = useCallback(() => { setErr(''); api.reminders().then((r) => setRows(r.reminders)).catch((e: ApiError) => setErr(e.message)); }, []);
  useEffect(load, [load]);
  async function toggle(r: Upcoming) { try { await api.patchReminder(r.id, { enabled: !r.enabled }); load(); } catch (e) { toast((e as ApiError).message); } }
  if (err) return <ErrorBox msg={err} retry={load} />;
  if (!rows) return <Spinner />;
  return (
    <>
      <h1>Upcoming reminders</h1>
      {rows.length === 0 ? <div className="empty"><b>No reminders scheduled</b>Save an advertisement with a last date and its reminders appear here.</div> : rows.map((r) => (
        <div className="card" key={r.id}>
          <h3 onClick={() => go(`/ads/${r.adId}`)} style={{ cursor: 'pointer' }}>{r.title}</h3>
          <div className="mut">{REMINDER_LABEL[r.kind] ?? r.kind} · {fmtWhen(r.fireAt)} IST{r.paused ? ' · paused' : ''}</div>
          <div className="sw"><span>{r.enabled ? 'On' : 'Off'}</span><button className="btn sm" onClick={() => toggle(r)}>{r.enabled ? 'Turn off' : 'Turn on'}</button></div>
        </div>
      ))}
    </>
  );
}

export function HistoryScreen() {
  const [rows, setRows] = useState<HistoryItem[] | null>(null); const [err, setErr] = useState(''); const { go, refreshMeta } = useApp(); const [ask, setAsk] = useState(false);
  const load = useCallback(() => { api.notifications().then((r) => { setRows(r.notifications); api.markRead().then(refreshMeta).catch(() => {}); }).catch((e: ApiError) => setErr(e.message)); }, [refreshMeta]);
  useEffect(load, [load]);
  if (err) return <ErrorBox msg={err} retry={load} />;
  if (!rows) return <Spinner />;
  const label: Record<string, string> = { delivered: 'Delivered', no_device: 'No phone registered', failed: 'Could not deliver', test: 'Test' };
  return (
    <>
      <div className="top"><h1>History</h1>{rows.length > 0 && <button className="btn sm" onClick={() => setAsk(true)}>Clear</button>}</div>
      {rows.length === 0 ? <div className="empty"><b>No reminders sent yet</b>Every reminder the server sends appears here.</div> : rows.map((n) => (
        <div className="card" key={n.id} onClick={() => n.ad_id && go(`/ads/${n.ad_id}`)} style={{ cursor: n.ad_id ? 'pointer' : 'default' }}>
          <h3>{n.title}</h3><div>{n.body}</div><div className="mut">{fmtWhen(n.created_at)} · {label[n.delivery] ?? n.delivery}</div>
        </div>
      ))}
      {ask && <Confirm title="Clear history?" body="This removes the list of past reminders. Upcoming reminders are not affected." action="Clear history" danger onNo={() => setAsk(false)} onYes={async () => { await api.clearHistory(); setAsk(false); setRows([]); }} />}
    </>
  );
}

export function DetailScreen({ id }: { id: string }) {
  const [ad, setAd] = useState<AdDetail | null>(null); const [err, setErr] = useState(''); const { go, toast, refreshMeta } = useApp(); const [ask, setAsk] = useState<'' | 'delete'>('');
  const load = useCallback(() => { api.ad(id).then(setAd).catch((e: ApiError) => setErr(e.status === 404 ? 'This advertisement no longer exists.' : e.message)); }, [id]);
  useEffect(load, [load]);
  async function run(p: Promise<AdDetail>, msg: string) { try { setAd(await p); toast(msg); refreshMeta(); } catch (e) { toast((e as ApiError).message); } }
  if (err) return <><button className="back" onClick={() => go('/ads')}>‹ Back</button><ErrorBox msg={err} /></>;
  if (!ad) return <Spinner />;
  const t = tone(ad); const apply = safeHref(ad.applicationUrl); const src = safeHref(ad.notificationUrl);
  const primary = ad.deadlines.find((d) => d.primary);
  return (
    <>
      <button className="back" onClick={() => go('/ads')}>‹ My Advertisements</button>
      <div className={`card xcard t-${t}`}><div className="row"><h1 style={{ margin: 0, fontSize: '1.25rem' }}>{ad.title}</h1></div>
        <div className="mut">{ad.organisation} {ad.adNumber && `· No. ${ad.adNumber}`} · {CATEGORY_LABEL[ad.category]}</div>
        <div className="meta"><span>Last date: <b>{ad.deadline ? `${fmtDate(ad.deadline.date)} ${fmtTime(ad.deadline.time)}` : 'not set'}</b></span></div>
        {primary?.sourceText && <div className="ev">From the page: “{primary.sourceText}”</div>}
        <div className="btns">{apply && <a className="btn pri" href={apply} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />Open apply page</a>}
          {src && <a className="btn" href={src} target="_blank" rel="noopener noreferrer">Open notice</a>}<button className="btn" onClick={() => go(`/add?edit=${ad.id}`)}>Edit</button></div>
      </div>
      <h2>Application status</h2>
      <select value={ad.status} onChange={(e) => run(api.updateAd(ad.id, { status: e.target.value as Status }), e.target.value === 'applied' ? 'Marked applied. Remaining reminders stopped.' : 'Status updated.')} aria-label="Application status">
        {(Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[]).filter((s) => s !== 'expired').map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
      </select>
      {ad.effectiveStatus === 'expired' && <div className="warn">The last date has passed. No more reminders will be sent.</div>}
      <div className="btns">
        <button className="btn pri" onClick={() => run(api.updateAd(ad.id, { status: 'applied' }), 'Marked applied. Remaining reminders stopped.')}>Mark as applied</button>
        <button className="btn" onClick={() => run(api.updateAd(ad.id, { status: 'not_interested' }), 'Reminders turned off.')}>Not interested</button>
        {ad.pausedUntil ? <button className="btn" onClick={() => run(api.pauseAd(ad.id, 0), 'Reminders resumed.')}>Resume reminders</button> : <button className="btn" onClick={() => run(api.pauseAd(ad.id, 7), 'Reminders paused for 7 days.')}>Pause 7 days</button>}
      </div>
      <h2>Reminders</h2>
      <div className="card">{ad.reminders.length === 0 ? <span className="mut">{!ad.deadline ? 'No reminders. Add a last date to create them.' : <>No reminders yet. <button className="btn sm" onClick={() => go('/reminders')}>Choose reminder times</button></>}</span> : ad.reminders.map((r) => (
        <div className="rem" key={r.id}><div><b>{REMINDER_LABEL[r.kind] ?? r.kind}</b><div className="mut">{fmtWhen(r.fireAt)} IST · {r.status === 'scheduled' ? (r.enabled ? 'Scheduled' : 'Off') : r.status === 'sent' ? 'Sent' : 'Skipped'}</div></div>
          {r.status === 'scheduled' && <button className="btn sm" onClick={() => run(api.patchReminder(r.id, { enabled: !r.enabled }), r.enabled ? 'Reminder off.' : 'Reminder on.')}>{r.enabled ? 'Turn off' : 'Turn on'}</button>}</div>
      ))}</div>
      <h2>Progress updates</h2>
      <div className="btns">
        <button className="btn" disabled={ad.deadlines.some((d) => d.type === 'admit_card' && d.date <= todayIST())}
          onClick={() => run(api.updateAd(ad.id, { deadlines: [...ad.deadlines.filter((d) => d.type !== 'admit_card'), { type: 'admit_card', date: todayIST(), time: null }] }), 'Marked: admit card released.')}>Admit card released</button>
        <button className="btn" disabled={!!ad.resultDate && ad.resultDate <= todayIST()} onClick={() => run(api.updateAd(ad.id, { resultDate: todayIST() }), 'Marked: result announced.')}>Result announced</button>
      </div>
      {ad.resultDate && <div className="mut">Result date: {fmtDate(ad.resultDate)}</div>}
      <h2>Google Calendar</h2>
      <div className="card"><span className="mut">{{ synced: 'The last date is in your Google Calendar.', pending: 'Waiting to be added or updated in Google Calendar (usually within 2 minutes).', error: 'Not synced yet. See Settings for the reason; it is retried automatically.', none: 'Nothing to add: there is no last date, or this application is closed or applied.', not_connected: 'Google Calendar is not connected.' }[ad.calendar]}</span>
        <div className="btns">{ad.calendar === 'not_connected' ? <button className="btn sm" onClick={() => go('/settings')}>Connect</button> : ad.calendar !== 'synced' && ad.calendar !== 'none' && <button className="btn sm" onClick={load}>Check again</button>}</div></div>
      {ad.deadlines.length > 0 && <><h2>All dates found</h2><div className="card">{ad.deadlines.map((d, i) => <div className="rem" key={i}><span>{DL[d.type]}</span><b>{fmtDate(d.date)}</b></div>)}</div></>}
      {ad.notes && <><h2>Notes</h2><div className="card" style={{ whiteSpace: 'pre-wrap' }}>{ad.notes}</div></>}
      <div className="btns"><button className="btn dng" onClick={() => setAsk('delete')}>Delete advertisement</button></div>
      {ask && <Confirm title="Delete this advertisement?" body="It and its reminders will be removed. This cannot be undone." action="Delete" danger onNo={() => setAsk('')} onYes={async () => { try { await api.deleteAd(ad.id); toast('Deleted.'); go('/ads', true); } catch (e) { setAsk(''); toast((e as ApiError).message); } }} />}
    </>
  );
}
export const DL: Record<string, string> = { app_start: 'Application opens', app_end: 'Last date to apply', fee_payment: 'Last date for fee', correction: 'Correction window', exam: 'Exam date', admit_card: 'Admit card', doc_verification: 'Document verification', other: 'Other date' };
