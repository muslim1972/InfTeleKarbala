import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../../lib/supabase';

type Result = { probe: number | null; download: string | null; upload: string | null };
const size = 256 * 1024;

export function MonitorSpeed({ gov }: { gov: string }) {
  const [result, setResult] = useState<Partial<Result>>({});
  const [busy, setBusy] = useState(false);
  const [stamp, setStamp] = useState('');
  const [limited, setLimited] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  async function test() {
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setLimited(false);
    setStamp(new Date().toLocaleString('ar-IQ-u-nu-lat', { timeZone: 'Asia/Baghdad' }));
    setResult({});
    try {
      for (const mode of ['probe','download','upload'] as const) {
        if (controller.signal.aborted) return;
        const body = mode === 'upload' ? Array.from({length: 12}, () =>
          btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16384 - 1))))).join('').padEnd(size,'x') : '';
        const timer = window.setTimeout(() => controller.abort(), 30_000);
        let encoded = 0;
        const record = (entries: PerformanceEntry[]) => {
          for (const item of entries) {
            if (item.name.endsWith('/rpc/monitor_transfer')) encoded = (item as PerformanceResourceTiming).encodedBodySize;
          }
        };
        const observer = mode === 'download' && typeof PerformanceObserver !== 'undefined'
          ? new PerformanceObserver(list => record(list.getEntries())) : undefined;
        try {
          observer?.observe({ entryTypes: ['resource'] });
          const start = performance.now();
          const { data, error } = await supabase.rpc('monitor_transfer', {
            p_gov: gov, p_mode: mode, p_body: body,
          }).abortSignal(controller.signal);
          const elapsed = performance.now() - start;
          if (error?.code === 'PT429') { setLimited(true); break; }
          if (error || typeof data !== 'string' || elapsed <= 0 ||
            (mode === 'download' ? data.length !== size : data !== (mode === 'probe' ? 'ok' : 'received'))) throw error;
          // Use actual compressed response bytes where Resource Timing exposes them.
          const timing = performance.getEntriesByType('resource').find(entry =>
            entry.startTime >= start && entry.name.endsWith('/rpc/monitor_transfer')) as PerformanceResourceTiming | undefined;
          if (observer) record(observer.takeRecords());
          const bytes = mode === 'download' ? encoded || timing?.encodedBodySize : size;
          if (!bytes) throw new Error('Missing transfer size');
          setResult(old => ({ ...old, [mode]: mode === 'probe' ? Math.round(elapsed) : (bytes * 8 / elapsed / 1000).toFixed(2) }));
        } catch {
          setResult(old => ({ ...old, [mode]: null }));
        } finally { observer?.disconnect(); clearTimeout(timer); }
      }
    } finally { abort.current = null; setBusy(false); }
  }

  return <section className="rounded-xl border border-slate-400/25 p-3 space-y-2">
    <div className="flex justify-between items-center gap-2">
      <h3 className="font-bold">الاتصال بخادم التطبيق</h3>
      <button type="button" disabled={busy} className="bg-blue-600 rounded-lg px-3 py-1.5 text-white text-xs font-bold disabled:opacity-60"
        onClick={test}>{busy ? 'جارٍ القياس…' : stamp ? 'إعادة الفحص' : 'قياس الآن'}</button>
    </div>
    <div className="grid grid-cols-3 text-center divide-x divide-x-reverse divide-slate-400/20">
      {(['download','upload','probe'] as const).map((key,i) => <div key={key}>
        <span>{['التنزيل','الرفع','استجابة HTTP'][i]}</span>
        <strong dir="ltr" className="block mt-1">{result[key] === undefined ? '—' :
          result[key] === null ? 'تعذّر القياس' : result[key] + (i === 2 ? ' ms' : ' Mbps')}</strong>
      </div>)}
    </div>
    {limited && <p role="status">انتظر دقيقة بعد آخر اختبار قبل إعادة الفحص.</p>}
    {stamp && <p className="text-[11px]">توقيت بغداد · {stamp}</p>}
    <p className="text-[11px] opacity-75">حمولة 256 KiB لكل اتجاه · سرعة التنزيل بعد الضغط والرفع حتى تأكيد الاستلام، شاملة زمن الخادم والوسيط.</p>
  </section>;
}
