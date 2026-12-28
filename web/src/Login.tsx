import { useState } from 'react';
import { authMessage, firebaseConfigured, login, register, resetPassword } from './firebase';

export default function Login() {
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in');
  const [email, setEmail] = useState(''); const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [info, setInfo] = useState('');
  if (!firebaseConfigured) return <div className="app"><h1>Almost ready</h1><div className="err">Sign-in is not set up yet. Add the Firebase values to web/.env (see README, step 3), then rebuild.</div></div>;
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(''); setInfo('');
    try {
      if (mode === 'in') await login(email.trim(), pw);
      else if (mode === 'up') await register(email.trim(), pw);
      else { await resetPassword(email.trim()); setInfo('If an account exists for that email, a reset link is on its way. Check spam too.'); }
    } catch (x) { setErr(authMessage(x)); } finally { setBusy(false); }
  }
  return (
    <div className="app">
      <div className="hero"><div className="big">Never miss a last date.</div><p style={{ margin: '10px 0 0', opacity: .85 }}>Save a government job or exam notice and get reminders 10, 7, 5, 3, 2 and 1 days before, and on the last day.</p></div>
      <form onSubmit={submit} className="card">
        <h2 style={{ marginTop: 0 }}>{mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Reset password'}</h2>
        <label>Email<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {mode !== 'reset' && <label>Password<input type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required minLength={6} value={pw} onChange={(e) => setPw(e.target.value)} /></label>}
        {err && <div className="err" role="alert">{err}</div>}{info && <div className="ok">{info}</div>}
        <div className="btns"><button className="btn pri block" disabled={busy}>{busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Send reset link'}</button></div>
        <div className="btns">
          {mode !== 'in' && <button type="button" className="btn sm" onClick={() => setMode('in')}>Back to sign in</button>}
          {mode === 'in' && <><button type="button" className="btn sm" onClick={() => setMode('up')}>Create account</button><button type="button" className="btn sm" onClick={() => setMode('reset')}>Forgot password</button></>}
        </div>
      </form>
    </div>
  );
}
