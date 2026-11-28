import { useCallback, useEffect, useRef, useState } from 'react';

/** Polls a loader every `ms` — stand-in for live updates (SSE is the planned upgrade). */
export function usePoll<T>(loader: () => Promise<T>, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef(loader); ref.current = loader;
  const refresh = useCallback(async () => {
    try { setData(await ref.current()); setError(null); } catch (e: any) { setError(e.message ?? String(e)); }
  }, []);
  useEffect(() => {
    let live = true;
    const tick = async () => { if (live) await refresh(); };
    tick();
    const t = setInterval(tick, ms);
    return () => { live = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, refresh };
}
