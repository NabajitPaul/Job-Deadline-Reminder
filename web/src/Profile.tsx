import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { changePassword, authMessage } from './firebase';
import { ErrorBox, Field, Spinner, useApp } from './ui';

export default function ProfileScreen() {
  const { go, toast, email } = useApp();
  const [f, setF] = useState<{ fullName: string; phone: string; username: string } | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [cur, setCur] = useState(''); const [pw, setPw] = useState(''); const [pw2, setPw2] = useState(''); const [perr, setPerr] = useState('');
  useEffect(() => { api.profile().then((p) => setF({ fullName: p.fullName, phone: p.phone, username: p.username })).catch((e: ApiError) => setErr(e.message)); }, []);
  if (err && !f) return <ErrorBox msg={err} />;
  if (!f) return <Spinner />;
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr('');
    try { await api.saveProfile(f!); toast('Profile saved.'); } catch (x) { setErr((x as ApiError).message); } finally { setBusy(false); }
  }
  async function pass(e: React.FormEvent) {
    e.preventDefault(); setPerr('');
    if (pw.length < 8) return setPerr('Use at least 8 characters.');
    if (pw !== pw2) return setPerr('The new passwords do not match.');
    setBusy(true);
    try { await changePassword(cur, pw); setCur(''); setPw(''); setPw2(''); toast('Password changed.'); } catch (x) { setPerr(authMessage(x)); } finally { setBusy(false); }
  }
  const initial = (f.fullName || email || '?').trim()[0]?.toUpperCase();
  return (
    <>
      <button className="back" onClick={() => go('/settings')}>‹ Settings</button>
      <h1>Profile</h1>
      <div className="top" style={{ justifyContent: 'flex-start', gap: 14 }}>
        <div aria-hidden style={{ width: 64, height: 64, borderRadius: '50%', background: 'var(--acc)', color: 'var(--accfg)', display: 'grid', placeItems: 'center', fontSize: 28, fontWeight: 800 }}>{initial}</div>
        <div><b>{f.fullName || 'Your name'}</b><div className="mut">{email}</div></div>
      </div>
      <form className="card" onSubmit={save}>
        <Field label="Full name"><input value={f.fullName} maxLength={80} autoComplete="name" onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
        <Field label="Mobile number"><input type="tel" value={f.phone} autoComplete="tel" onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Username"><input value={f.username} autoComplete="username" onChange={(e) => setF({ ...f, username: e.target.value })} /></Field>
        <Field label="Email (sign-in)"><input value={email ?? ''} readOnly /></Field>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="btns"><button className="btn pri" disabled={busy}>Save profile</button></div>
      </form>
      <form className="card" onSubmit={pass}>
        <h3>Change password</h3>
        <Field label="Current password"><input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></Field>
        <Field label="New password"><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></Field>
        <Field label="Repeat new password"><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></Field>
        {perr && <div className="err" role="alert">{perr}</div>}
        <div className="btns"><button className="btn pri" disabled={busy}>Change password</button></div>
      </form>
    </>
  );
}
