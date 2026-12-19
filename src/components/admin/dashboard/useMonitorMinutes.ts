import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../../lib/supabase';

export type Minutes = {
  requests: number | null;
  accounts: number | null;
  peak: number | null;
  failures: Record<string, number> | null;
  sampled: string | null;
  time: string;
  connections: number;
};

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function useMinute() {
  const [value, setValue] = useState('');
  const timer = useRef<number | undefined>(undefined);
  function touch(next = value) {
    window.clearTimeout(timer.current);
    if (next) timer.current = window.setTimeout(() => setValue(''), 20_000);
  }
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { value, touch, change(next: string) { setValue(next); touch(next); } };
}

export function useMonitorMinutes(gov: string) {
  const requests = useMinute();
  const accounts = useMinute();
  const [now, setNow] = useState(() => clock.format(new Date()));
  const [lastRequest, setLastRequest] = useState<{ elapsed: number; time: string }>();
  const [data, setData] = useState<Minutes>();
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  const r = requests.value > now ? '' : requests.value;
  const a = accounts.value > now ? '' : accounts.value;

  useEffect(() => {
    let stopped = false;
    let pending = false;
    let timer: number;
    const controller = new AbortController();
    setLastRequest(undefined);
    setData(undefined);
    setError(false);
    async function load() {
      window.clearTimeout(timer);
      if (stopped || pending || document.hidden) return;
      pending = true;
      try {
        const start = performance.now();
        const result = await supabase.rpc('monitor_minutes', {
          p_gov: gov, p_requests: r || null, p_accounts: a || null,
        }).abortSignal(controller.signal);
        if (stopped) return;
        if (result.error || !result.data) throw result.error;
        setLastRequest({
          elapsed: performance.now() - start,
          time: new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad' }),
        });
        setData(result.data);
        setNow(result.data.time);
        setError(false);
      } catch {
        if (!stopped) { setError(true); setData(undefined); setLastRequest(undefined); }
      } finally {
        pending = false;
        if (!stopped && !document.hidden) timer = window.setTimeout(load, 15_000);
      }
    }
    timer = window.setTimeout(load, r || a ? 350 : 0);
    document.addEventListener('visibilitychange', load);
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [a, gov, r, version]);

  return { requests, accounts, now, data, lastRequest, error, refresh: () => setVersion(v => v + 1) };
}
