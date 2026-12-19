import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api';
import { useSession } from '../context/Session';

/** Fetches `path` and refetches whenever a live server event arrives or the demo user changes. */
export function useApi<T>(path: string | null, opts: { live?: boolean } = { live: true }) {
  const { version, user } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const load = useCallback(() => {
    if (!path) return;
    const n = ++seq.current;
    api<T>(path).then((d) => { if (n === seq.current) { setData(d); setError(null); } })
      .catch((e) => { if (n === seq.current) setError(errorMessage(e)); })
      .finally(() => { if (n === seq.current) setLoading(false); });
  }, [path]);
  useEffect(() => { setLoading(true); load(); }, [load, user?.id]);
  useEffect(() => {
    if (!opts.live || version === 0) return;
    const t = setTimeout(load, 120);
    return () => clearTimeout(t);
  }, [version, load, opts.live]);
  return { data, error, loading, reload: load };
}
