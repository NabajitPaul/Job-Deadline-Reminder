import type { Ad } from './api';
import { useApp } from './ui';
import { inGroup, isPast, isSubmitted, todayIST } from './groups';
import { daysText, fmtDate, tone } from './util';

/** Priority alerts and application progress, both computed from the saved records. */
export default function Dashboard({ ads }: { ads: Ad[] }) {
  const { go } = useApp();
  const today = todayIST();
  const alerts = inGroup(ads, 'urgent', today).sort((a, b) => (a.deadline!.date).localeCompare(b.deadline!.date));
  const tracked = ads.filter((a) => a.status !== 'not_interested');
  const submitted = tracked.filter(isSubmitted).length;
  const missed = tracked.filter((a) => !isSubmitted(a) && isPast(a, today)).length;
  const parts = [
    { label: 'Submitted', n: submitted, color: 'var(--green)' },
    { label: 'Pending', n: tracked.length - submitted - missed, color: 'var(--yellow)' },
    { label: 'Missed', n: missed, color: 'var(--grey)' },
  ];
  if (!ads.length) return null;
  return (
    <>
      <h2>Needs your attention</h2>
      {alerts.length === 0 ? <div className="card"><span className="mut">Nothing is due in the next 3 days.</span></div> : alerts.slice(0, 5).map((a) => (
        <div key={a.id} className={`card xcard t-${tone(a)}`} role="link" tabIndex={0} onClick={() => go(`/ads/${a.id}`)} onKeyDown={(e) => e.key === 'Enter' && go(`/ads/${a.id}`)}>
          <div className="row"><div style={{ minWidth: 0 }}><b>{a.title}</b><div className="mut">{a.status === 'payment_pending' ? 'Fee payment pending' : a.status === 'in_progress' ? 'Application half done' : 'Not applied yet'} · {fmtDate(a.deadline!.date)}</div></div>
            <span className="badge">{daysText(a)}</span></div>
        </div>
      ))}
      <h2>Recruitment progress</h2>
      <div className="card">
        <b>{submitted} of {tracked.length} applications submitted</b>
        <div aria-hidden style={{ display: 'flex', height: 12, borderRadius: 6, overflow: 'hidden', background: 'var(--chip)', margin: '10px 0' }}>
          {parts.map((p) => p.n > 0 && <div key={p.label} style={{ flex: p.n, background: p.color }} />)}
        </div>
        <div className="meta">{parts.map((p) => <span key={p.label}><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: p.color, marginRight: 6 }} />{p.label}: <b>{p.n}</b></span>)}</div>
      </div>
    </>
  );
}
