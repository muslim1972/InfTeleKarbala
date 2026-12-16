import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../../lib/supabase';

type Result = {
  ping: number | null;
  jitter: number | null;
  download: string | null;
  upload: string | null;
};

const UPLOAD_SIZE = 256 * 1024;
const MIN_DOWNLOAD_BYTES = 500 * 1024;
const STAGE_TIMEOUT_MS = 25_000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function calcJitter(values: number[]): number {
  if (values.length < 2) return 0;
  let totalDiff = 0;
  for (let i = 1; i < values.length; i++) {
    totalDiff += Math.abs(values[i] - values[i - 1]);
  }
  return totalDiff / (values.length - 1);
}

function buildRandomUploadPayload(byteSize: number): string {
  const chunks: string[] = [];
  for (let i = 0; i < 12; i++) {
    const raw = crypto.getRandomValues(new Uint8Array(16383));
    let bin = '';
    for (let j = 0; j < raw.length; j++) bin += String.fromCharCode(raw[j]);
    chunks.push(btoa(bin));
  }
  return chunks.join('').slice(0, byteSize).padEnd(byteSize, 'x');
}

export function MonitorSpeed({ gov }: { gov: string }) {
  const [result, setResult] = useState<Partial<Result>>({});
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState('');
  const [stamp, setStamp] = useState('');
  const [limited, setLimited] = useState(false);
  const runAbort = useRef<AbortController | null>(null);

  useEffect(() => () => runAbort.current?.abort(), []);

  async function measurePingAndJitter(parentSignal: AbortSignal): Promise<{ ping: number; jitter: number } | null> {
    const samples: number[] = [];
    // 5 consecutive lightweight HTTP HEAD probes to Nginx static file; drop #1 (TCP/TLS warm-up)
    for (let i = 0; i < 5; i++) {
      if (parentSignal.aborted) return null;
      const stageCtrl = new AbortController();
      const onParentAbort = () => stageCtrl.abort();
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
      const timer = window.setTimeout(() => stageCtrl.abort(), 8_000);
      try {
        const start = performance.now();
        const res = await fetch(`/manifest.webmanifest?sp=${Date.now()}_${i}`, {
          method: 'HEAD',
          cache: 'no-store',
          signal: stageCtrl.signal,
        });
        const elapsed = performance.now() - start;
        if (res.ok && elapsed > 0) samples.push(elapsed);
      } catch {
        // Ignore single dropped probe; evaluate remaining samples
      } finally {
        window.clearTimeout(timer);
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
    if (samples.length === 0) return null;
    const steady = samples.length >= 3 ? samples.slice(1) : samples;
    return {
      ping: Math.round(median(steady)),
      jitter: Math.round(calcJitter(steady)),
    };
  }

  async function measureDownload(parentSignal: AbortSignal): Promise<string | null> {
    const stageCtrl = new AbortController();
    const onParentAbort = () => stageCtrl.abort();
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
    const timer = window.setTimeout(() => stageCtrl.abort(), STAGE_TIMEOUT_MS);
    try {
      const start = performance.now();
      const res = await fetch(`/speed-probe.bin?r=${Date.now()}_${Math.random().toString(36).slice(2)}`, {
        method: 'GET',
        cache: 'no-store',
        signal: stageCtrl.signal,
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const elapsed = performance.now() - start;
      const bytes = buf.byteLength;
      if (bytes < MIN_DOWNLOAD_BYTES || elapsed <= 0) return null;
      return ((bytes * 8) / elapsed / 1000).toFixed(2);
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }

  async function measureUpload(parentSignal: AbortSignal): Promise<{ speed: string | null; rateLimited: boolean }> {
    const stageCtrl = new AbortController();
    const onParentAbort = () => stageCtrl.abort();
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
    const timer = window.setTimeout(() => stageCtrl.abort(), STAGE_TIMEOUT_MS);
    try {
      const body = buildRandomUploadPayload(UPLOAD_SIZE);
      const start = performance.now();
      const { data, error } = await supabase.rpc('monitor_transfer', {
        p_gov: gov,
        p_mode: 'upload',
        p_body: body,
      }).abortSignal(stageCtrl.signal);
      const elapsed = performance.now() - start;
      if (error?.code === 'PT429') return { speed: null, rateLimited: true };
      if (error || data !== 'received' || elapsed <= 0) return { speed: null, rateLimited: false };
      return { speed: ((UPLOAD_SIZE * 8) / elapsed / 1000).toFixed(2), rateLimited: false };
    } catch {
      return { speed: null, rateLimited: false };
    } finally {
      window.clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }

  async function test() {
    if (runAbort.current) return;
    const controller = new AbortController();
    runAbort.current = controller;
    setBusy(true);
    setLimited(false);
    setStamp(new Date().toLocaleString('ar-IQ-u-nu-lat', { timeZone: 'Asia/Baghdad' }));
    setResult({});
    try {
      setPhase('قياس Ping…');
      const latency = await measurePingAndJitter(controller.signal);
      if (controller.signal.aborted) return;
      setResult(old => ({ ...old, ping: latency ? latency.ping : null, jitter: latency ? latency.jitter : null }));

      setPhase('قياس التنزيل…');
      const dl = await measureDownload(controller.signal);
      if (controller.signal.aborted) return;
      setResult(old => ({ ...old, download: dl }));

      setPhase('قياس الرفع…');
      const ul = await measureUpload(controller.signal);
      if (controller.signal.aborted) return;
      if (ul.rateLimited) setLimited(true);
      setResult(old => ({ ...old, upload: ul.speed }));
    } finally {
      runAbort.current = null;
      setPhase('');
      setBusy(false);
    }
  }

  const metrics: Array<{ label: string; value: string }> = [
    {
      label: 'التنزيل',
      value: result.download === undefined ? '—' : result.download === null ? 'تعذّر القياس' : `${result.download} Mbps`,
    },
    {
      label: 'الرفع',
      value: result.upload === undefined ? '—' : result.upload === null ? (limited ? 'انتظر دقيقة' : 'تعذّر القياس') : `${result.upload} Mbps`,
    },
    {
      label: 'استجابة Ping',
      value: result.ping === undefined ? '—' : result.ping === null ? 'تعذّر القياس' : `${result.ping} ms`,
    },
    {
      label: 'التذبذب Jitter',
      value: result.jitter === undefined ? '—' : result.jitter === null ? '—' : `${result.jitter} ms`,
    },
  ];

  return (
    <section className="rounded-xl border border-slate-400/25 p-3 space-y-2">
      <div className="flex justify-between items-center gap-2">
        <h3 className="font-bold">الاتصال بخادم التطبيق</h3>
        <button
          type="button"
          disabled={busy}
          className="bg-blue-600 rounded-lg px-3 py-1.5 text-white text-xs font-bold disabled:opacity-60"
          onClick={test}
        >
          {busy ? (phase || 'جارٍ القياس…') : stamp ? 'إعادة الفحص' : 'قياس الآن'}
        </button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-y-2 text-center divide-x divide-x-reverse divide-slate-400/20">
        {metrics.map(item => (
          <div key={item.label} className="px-1">
            <span className="text-[11px] opacity-80">{item.label}</span>
            <strong dir="ltr" className="block mt-1 tabular-nums">{item.value}</strong>
          </div>
        ))}
      </div>
      {limited && <p role="status" className="text-amber-600 dark:text-amber-300 text-[11px]">انتظر دقيقة بعد آخر اختبار رفع قبل إعادة قياس الرفع (تُقاس سرعة التنزيل والـ Ping فوراً).</p>}
      {stamp && <p className="text-[11px]">توقيت بغداد · {stamp}</p>}
      <p className="text-[11px] opacity-75">
        قياس مباشر بمعيار Speedtest: وسيط 5 نبضات HTTP (Ping + Jitter) · تنزيل ثنائي عشوائي 512 KiB مباشر من الخادم · رفع موثّق 256 KiB.
      </p>
    </section>
  );
}
