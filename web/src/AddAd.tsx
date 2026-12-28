import { useEffect, useState } from 'react';
import { api, ApiError, type Ad, type Category, type Deadline, type Extraction } from './api';
import { Confirm, ErrorBox, Field, Spinner, useApp } from './ui';
import { CATEGORY_LABEL, fmtDate, looseMatch, safeHref } from './util';
import { DL } from './screens';
import { pdfText } from './pdf';

interface Form { title: string; organisation: string; adNumber: string; category: Category; notificationUrl: string; applicationUrl: string; notes: string; start: string; end: string; endTime: string; exam: string; admit: string; result: string }
const empty: Form = { title: '', organisation: '', adNumber: '', category: 'govt_job', notificationUrl: '', applicationUrl: '', notes: '', start: '', end: '', endTime: '', exam: '', admit: '', result: '' };

export default function AddAd({ initialUrl, editId }: { initialUrl: string; editId: string }) {
  const { go, toast, refreshMeta } = useApp();
  const [mode, setMode] = useState<'link' | 'pdf' | 'manual'>('link');
  const [fromPdf, setFromPdf] = useState(false); const [checked, setChecked] = useState(false);
  const [url, setUrl] = useState(initialUrl); const [form, setForm] = useState<Form>(empty);
  const [ex, setEx] = useState<Extraction | null>(null); const [others, setOthers] = useState<Deadline[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [dup, setDup] = useState<{ id: string; title: string } | null>(null);
  const [loading, setLoading] = useState(!!editId); const [source, setSource] = useState<'share' | 'url' | 'manual'>(initialUrl ? 'share' : 'manual');
  const [saved, setSaved] = useState<Ad[]>([]);
  useEffect(() => { if (!editId) api.ads().then((r) => setSaved(r.ads)).catch(() => {}); }, [editId]);
  const similar = form.title.trim().length >= 3 && !editId ? saved.filter((a) => looseMatch(a.title, form.title)).slice(0, 3) : [];
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const reviewing = mode === 'manual' || !!ex || !!editId;
  // Dates read automatically that are not certain must be confirmed by eye before anything is saved.
  const mustCheck = !!ex && (fromPdf || ex.ambiguous || (!!ex.primary && ex.primary.confidence !== 'high'));
  const firstOf = <T extends { type: string; date: string }>(list: T[], type: string) => [...list].filter((d) => d.type === type).sort((a, b) => a.date.localeCompare(b.date))[0];

  useEffect(() => { // edit mode
    if (!editId) return;
    api.ad(editId).then((a) => {
      const end = a.deadlines.find((d) => d.primary); const start = a.deadlines.find((d) => d.type === 'app_start');
      setForm({ title: a.title, organisation: a.organisation, adNumber: a.adNumber, category: a.category, notificationUrl: a.notificationUrl ?? '', applicationUrl: a.applicationUrl ?? '', notes: a.notes, start: start?.date ?? '', end: end?.date ?? '', endTime: end?.time ?? '', exam: firstOf(a.deadlines, 'exam')?.date ?? '', admit: firstOf(a.deadlines, 'admit_card')?.date ?? '', result: a.resultDate ?? '' });
      setOthers(a.deadlines.filter((d) => !d.primary && d.type !== 'app_start' && d !== firstOf(a.deadlines, 'exam') && d !== firstOf(a.deadlines, 'admit_card')));
      setMode('manual'); setLoading(false);
    }).catch((e: ApiError) => { setErr(e.message); setLoading(false); });
  }, [editId]);
  useEffect(() => { if (initialUrl && !editId) void fetchPage(initialUrl, 'share'); /* eslint-disable-next-line */ }, []);

  function fill(x: Extraction) {
    const exam = firstOf(x.deadlines, 'exam'), admit = firstOf(x.deadlines, 'admit_card');
    setForm({ title: x.title, organisation: x.organisation, adNumber: x.adNumber, category: x.category, notificationUrl: x.notificationUrl, applicationUrl: x.applicationUrl ?? '', notes: x.notes,
      start: x.deadlines.find((d) => d.type === 'app_start')?.date ?? '', end: x.primary?.date ?? '', endTime: x.primary?.time ?? '', exam: exam?.date ?? '', admit: admit?.date ?? '', result: x.resultDate ?? '' });
    setOthers(x.deadlines.filter((d) => d.type !== 'app_end' && d.type !== 'app_start' && d !== exam && d !== admit).map((d) => ({ type: d.type, date: d.date, time: d.time, sourceText: d.evidence })));
    setChecked(false);
  }

  async function fetchPage(u = url, src: 'share' | 'url' = 'url') {
    setBusy(true); setErr(''); setEx(null); setFromPdf(false);
    try {
      const { extraction: x, existing } = await api.extract(u.trim());
      setEx(x); setSource(src); if (existing) setDup(existing);
      fill(x);
    } catch (e) {
      const a = e as ApiError; setErr(a.message);
      if (a.extra?.manual) { setForm((f) => ({ ...f, notificationUrl: u.trim() })); setSource('manual'); }
    } finally { setBusy(false); }
  }

  async function readPdf(file: File | undefined) {
    if (!file) return;
    setBusy(true); setErr(''); setEx(null); setForm(empty); setOthers([]);
    try {
      const { extraction: x } = await api.extractText(await pdfText(file));
      setFromPdf(true); setEx(x); setSource('manual'); fill(x);
    } catch (e) { setErr((e as Error).message || 'That PDF could not be read. Enter the details manually.'); }
    finally { setBusy(false); }
  }

  async function save(force = false) {
    setErr('');
    if (form.title.trim().length < 3) return setErr('Enter the examination or recruitment name.');
    if (form.start && form.end && form.start > form.end) return setErr('The opening date must be before the last date.');
    setBusy(true);
    const deadlines: Deadline[] = [...others];
    if (form.start) deadlines.push({ type: 'app_start', date: form.start, time: null });
    if (form.exam) deadlines.push({ type: 'exam', date: form.exam, time: null });
    if (form.admit) deadlines.push({ type: 'admit_card', date: form.admit, time: null });
    const evidence = ex?.primary?.date === form.end ? ex.primary.evidence : '';
    if (form.end) deadlines.push({ type: 'app_end', date: form.end, time: form.endTime || null, primary: true, sourceText: evidence, verified: true });
    const body = { title: form.title.trim(), organisation: form.organisation.trim(), adNumber: form.adNumber.trim(), category: form.category, notificationUrl: form.notificationUrl.trim() || null, applicationUrl: form.applicationUrl.trim() || null, notes: form.notes, resultDate: form.result, deadlines };
    try {
      const saved = editId ? await api.updateAd(editId, body) : await api.createAd({ ...body, source, force });
      refreshMeta(); const n = saved.reminders.filter((r) => r.status === 'scheduled' && r.enabled).length;
      toast(!form.end ? 'Saved without a last date. No reminders yet.' : n ? `Saved. ${n} reminders scheduled.` : 'Saved. No upcoming reminders: check your times under Reminders.'); go(`/ads/${saved.id}`, true);
    } catch (e) {
      const a = e as ApiError;
      if (a.code === 'duplicate') setDup(a.extra.existing as { id: string; title: string }); else setErr(a.message);
    } finally { setBusy(false); }
  }

  if (loading) return <Spinner />;
  const srcHref = safeHref(form.notificationUrl);
  return (
    <>
      <button className="back" onClick={() => history.length > 1 ? history.back() : go('/')}>‹ Back</button>
      <h1>{editId ? 'Edit advertisement' : 'Add New Advertisement'}</h1>
      {!editId && <div className="tabs"><button aria-pressed={mode === 'link'} onClick={() => setMode('link')}>From a link</button><button aria-pressed={mode === 'pdf'} onClick={() => setMode('pdf')}>Upload PDF</button><button aria-pressed={mode === 'manual'} onClick={() => setMode('manual')}>Type it in</button></div>}
      {mode === 'link' && !editId && (
        <div className="card">
          <Field label="Paste the advertisement link"><input inputMode="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
          <div className="btns"><button className="btn pri" disabled={busy || !url.trim()} onClick={() => fetchPage()}>{busy ? 'Reading the page…' : 'Read the page'}</button></div>
          <p className="mut">Tip: in Chrome or Brave, tap Share and choose Job Reminder to skip this step.</p>
        </div>
      )}
      {mode === 'pdf' && !editId && (
        <div className="card">
          <Field label="Choose the recruitment PDF"><input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={(e) => { void readPdf(e.target.files?.[0]); e.target.value = ''; }} /></Field>
          <p className="mut">{busy ? 'Reading the PDF…' : 'The file is read on your phone. Check every detail before saving. Scanned (photo) PDFs cannot be read.'}</p>
        </div>
      )}
      {err && <ErrorBox msg={err} />}
      {err && mode === 'link' && !ex && <div className="btns"><button className="btn" onClick={() => setMode('manual')}>Type the details instead</button></div>}
      {ex && ex.warnings.map((w, i) => <div className="warn" key={i}>{w}</div>)}
      {ex && !ex.primary && <div className="warn">No reliable last date was found. Enter it from the notice below. Nothing is guessed.</div>}
      {ex?.ambiguous && <div className="warn">The page shows more than one possible last date. Check the lines below.</div>}
      {reviewing && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>{ex ? 'Check the details' : 'Details'}</h2>
          <Field label="Examination or recruitment name"><input value={form.title} maxLength={200} onChange={(e) => set('title', e.target.value)} /></Field>
          {similar.map((a) => <div className="warn" key={a.id}>Already added: <b>{a.title}</b> <button type="button" className="btn sm" onClick={() => go(`/ads/${a.id}`)}>Open</button></div>)}
          <Field label="Organisation"><input value={form.organisation} onChange={(e) => set('organisation', e.target.value)} /></Field>
          <Field label="Advertisement number"><input value={form.adNumber} onChange={(e) => set('adNumber', e.target.value)} /></Field>
          <Field label="Category"><select value={form.category} onChange={(e) => set('category', e.target.value as Category)}>{Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Application opens (optional)"><input type="date" value={form.start} onChange={(e) => set('start', e.target.value)} /></Field>
          <Field label="LAST DATE to apply"><input type="date" value={form.end} onChange={(e) => set('end', e.target.value)} /></Field>
          {ex?.primary && <div className="ev">From the page: “{ex.primary.evidence}”</div>}
          <Field label="Closing time (optional, IST)"><input type="time" value={form.endTime} onChange={(e) => set('endTime', e.target.value)} /></Field>
          <Field label="Examination date (optional)"><input type="date" value={form.exam} onChange={(e) => set('exam', e.target.value)} /></Field>
          <Field label="Admit card date (optional)"><input type="date" value={form.admit} onChange={(e) => set('admit', e.target.value)} /></Field>
          <Field label="Result date (optional)"><input type="date" value={form.result} onChange={(e) => set('result', e.target.value)} /></Field>
          <Field label="Advertisement link"><input inputMode="url" value={form.notificationUrl} onChange={(e) => set('notificationUrl', e.target.value)} /></Field>
          <Field label="Official application link"><input inputMode="url" value={form.applicationUrl} onChange={(e) => set('applicationUrl', e.target.value)} /></Field>
          <Field label="Notes"><textarea rows={3} maxLength={2000} value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
          {others.length > 0 && <><h3 style={{ marginTop: 16 }}>Other dates found</h3>{others.map((d, i) => <div key={i} className="rem"><span>{DL[d.type]}</span><b>{fmtDate(d.date)}</b></div>)}</>}
          {srcHref && <p><a href={srcHref} target="_blank" rel="noopener noreferrer">Open the source page to compare</a></p>}
          {!form.end && <div className="warn">Without a last date, no reminders are created.</div>}
          {mustCheck && <label style={{ display: 'flex', gap: 10, alignItems: 'center' }}><input type="checkbox" style={{ width: 24, minHeight: 24, flex: 'none' }} checked={checked} onChange={(e) => setChecked(e.target.checked)} />I have checked the name and dates against the notice</label>}
          <div className="btns"><button className="btn pri block" disabled={busy || (mustCheck && !checked)} onClick={() => save(false)}>{busy ? 'Saving…' : ex ? 'Confirm and save' : 'Save advertisement'}</button></div>
        </div>
      )}
      {dup && <Confirm title="Already saved" body={`“${dup.title}” looks like the same advertisement.`} action="Save another copy" onYes={() => { setDup(null); void save(true); }} onNo={() => setDup(null)} />}
      {dup && <div className="btns" style={{ position: 'fixed', zIndex: 60, left: 16, bottom: 100 }}><button className="btn pri" onClick={() => go(`/ads/${dup.id}`)}>Open existing</button></div>}
    </>
  );
}
