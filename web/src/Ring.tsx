import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { useApp } from './ui';

/** Full-screen ringing alarm. Sound and vibration run while this page is open. A web app cannot ring while the phone is locked or the app is closed. */
export default function RingScreen({ q }: { q: URLSearchParams }) {
  const { go, toast, prefs } = useApp();
  const title = q.get('t') || 'Alarm', body = q.get('b') || '', url = q.get('u') || '/';
  const ac = useRef<AudioContext | null>(null); const [muted, setMuted] = useState(false);
  useEffect(() => {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx(); ac.current = ctx; let stop = false; let timer = 0;
    const loop = () => {
      if (stop) return;
      if (ctx.state === 'suspended') { setMuted(true); void ctx.resume().then(() => setMuted(false)).catch(() => {}); }
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.3; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.25);
      try { navigator.vibrate?.([300, 150, 300]); } catch { /* not supported */ }
      timer = window.setTimeout(loop, 700);
    };
    loop(); const quit = window.setTimeout(() => { stop = true; clearTimeout(timer); }, 120_000); // rings for at most 2 minutes
    return () => { stop = true; clearTimeout(timer); clearTimeout(quit); try { navigator.vibrate?.(0); } catch { /* ignore */ } void ctx.close().catch(() => {}); };
  }, []);
  async function snooze() {
    const adId = /\/ads\/([0-9a-f-]{36})/.exec(url)?.[1]; if (!adId) return toast('This one cannot be snoozed.');
    const tz = prefs?.timezone ?? 'Asia/Kolkata'; const t = new Date(Date.now() + 10 * 60_000);
    try { await api.addAlarm(adId, { date: t.toLocaleDateString('en-CA', { timeZone: tz }), time: t.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), label: 'Snoozed alarm' }); toast('Snoozed for 10 minutes.'); go('/', true); }
    catch (e) { toast((e as ApiError).message); }
  }
  return (
    <div role="alertdialog" aria-label="Alarm" onClick={() => void ac.current?.resume()} style={{ position: 'fixed', inset: 0, zIndex: 80, background: '#7f0000', color: '#fff', display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: 24, gap: 14, textAlign: 'center' }}>
      <div style={{ fontSize: 56 }} aria-hidden>{'\u23F0'}</div>
      <h1 style={{ fontSize: '1.8rem', margin: 0 }}>{title}</h1>
      <p style={{ fontSize: '1.15rem', margin: 0 }}>{body}</p>
      {muted && <div className="warn">Tap anywhere to start the sound. Your browser blocks sound until you touch the screen.</div>}
      <div className="btns" style={{ justifyContent: 'center' }}>
        <button className="btn pri" style={{ minHeight: 56, fontSize: '1.1rem' }} onClick={() => go(url, true)}>Open application</button>
        <button className="btn" style={{ minHeight: 56 }} onClick={snooze}>Snooze 10 min</button>
        <button className="btn" style={{ minHeight: 56 }} onClick={() => go('/', true)}>Dismiss</button>
      </div>
    </div>
  );
}
