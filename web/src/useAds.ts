import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type Ad } from './api';

/** The saved advertisements, re-read every minute and whenever the app is brought back to the front. */
export function useAds() {
  const [ads, setAds] = useState<Ad[] | null>(null); const [err, setErr] = useState('');
  const load = useCallback(() => { api.ads().then((r) => { setErr(''); setAds(r.ads); }).catch((e: ApiError) => setErr(e.message)); }, []);
  useEffect(() => {
    load();
    const refresh = () => { if (document.visibilityState === 'visible') load(); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [load]);
  return { ads, err: ads ? '' : err, load };
}
