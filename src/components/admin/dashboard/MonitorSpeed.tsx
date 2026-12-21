import { formatDateTime } from '../../../utils/formatDate';
import { useEffect, useRef, useState } from 'react';
import { LinkError, measureServerLink, type LinkResult } from './measureServerLink';

const cooldownKey = 'monitor.link.next';
let localDeadline = 0;

function deadline() {
  try {
    return Math.max(localDeadline, Number(localStorage.getItem(cooldownKey)) || 0);
  } catch { return localDeadline; }
}

function deferTest() {
  localDeadline = Date.now() + 60_000;
  try { localStorage.setItem(cooldownKey, String(localDeadline)); } catch { /* server limit still applies */ }
}

function duration(ms?: number) {
  return ms === undefined ? '—' : Math.round(ms) + ' ms';
}

function speed(value?: number | null) {
  return value == null ? '—' : value.toFixed(2) + ' Mbps';
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between gap-2 py-1.5">
    <dt>{label}</dt><dd dir="ltr" className="font-bold tabular-nums whitespace-nowrap">{value}</dd>
  </div>;
}

export function MonitorSpeed({ gov, lastRequest }: {
  gov: string;
  lastRequest?: { elapsed: number; time: string };
}) {
  const [result, setResult] = useState<LinkResult>();
  const [phase, setPhase] = useState('');
  const [stamp, setStamp] = useState('');
  const [error, setError] = useState('');
  const [next, setNext] = useState(deadline);
  const [now, setNow] = useState(Date.now);
  const active = useRef<AbortController | null>(null);
  const remaining = Math.max(0, Math.ceil((next - now) / 1000));

  useEffect(() => {
    if (!remaining) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [remaining, now]);

  useEffect(() => {
    const sync = () => { setNext(deadline()); setNow(Date.now()); };
    const hide = () => { if (document.hidden) active.current?.abort(); };
    window.addEventListener('storage', sync);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('storage', sync);
      document.removeEventListener('visibilitychange', hide);
      active.current?.abort();
      active.current = null;
    };
  }, []);

  async function test() {
    if (active.current || document.hidden) return;
    if (deadline() > Date.now()) {
      setNext(deadline());
      setNow(Date.now());
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    deferTest();
    setResult(undefined);
    setStamp('');
    setError('');
    try {
      const data = await measureServerLink(gov, controller.signal, setPhase);
      if (controller.signal.aborted) return;
      setResult(data);
      setStamp(formatDateTime(new Date(), true));
    } catch (err) {
      if (active.current !== controller) return;
      setError(controller.signal.aborted ? 'أُلغي الفحص.' :
        err instanceof LinkError ? err.message : 'تعذّر الاتصال بخادم الفحص.');
    } finally {
      deferTest();
      if (active.current === controller) {
        active.current = null;
        setPhase('');
        setNext(deadline());
        setNow(Date.now());
      }
    }
  }

  const group = 'min-w-0 rounded-lg bg-slate-400/5 px-3 py-2 border border-slate-400/20';
  const rows = 'divide-y divide-slate-400/20 mt-1';
  return (
    <section className="rounded-xl border border-slate-400/25 p-3 space-y-3 text-xs">
      <header className="flex flex-wrap justify-between items-center gap-2">
        <h3 className="font-bold text-sm">الاتصال بخادم التطبيق</h3>
        <button type="button" disabled={!phase && remaining > 0}
          className="bg-blue-600 rounded-lg px-3 py-2 text-white font-bold disabled:opacity-60"
          onClick={() => phase ? active.current?.abort() : void test()}>
          {phase ? 'إلغاء الفحص' : remaining ? 'إعادة الفحص بعد ' + remaining + ' ث' : stamp || error ? 'إعادة الفحص' : 'قياس الآن'}
        </button>
      </header>
      <div className="grid lg:grid-cols-3 gap-2">
        <div className={group}>
          <h4 className="font-bold text-blue-700 dark:text-blue-300">سرعة النقل الفعلية</h4>
          <dl className={rows}>
            <Metric label="التنزيل مع الانتظار" value={speed(result?.download)} />
            <Metric label="الرفع مع التأكيد" value={speed(result?.upload)} />
            <Metric label="التنزيل بعد أول بايت" value={result && result.bodyRate === null ? 'غير متاح' : speed(result?.bodyRate)} />
          </dl>
        </div>
        <div className={group}>
          <h4 className="font-bold text-blue-700 dark:text-blue-300">استجابة الخادم</h4>
          <dl className={rows}>
            <Metric label="وسيط استجابة HTTP" value={duration(result?.latency)} />
            <Metric label="التذبذب" value={duration(result?.jitter)} />
            <Metric label="العينات بعد التهيئة" value={result ? '3' : '—'} />
          </dl>
        </div>
        <div className={group}>
          <h4 className="font-bold text-blue-700 dark:text-blue-300">أداء التطبيق</h4>
          <dl className={rows}>
            <Metric label="طلب فحص موثّق" value={duration(result?.probeMs)} />
            <Metric label="آخر طلب لبيانات المراقبة" value={duration(lastRequest?.elapsed)} />
            <Metric label="وقت الطلب في بغداد" value={lastRequest?.time ?? '—'} />
          </dl>
        </div>
      </div>
      <p role="status" className={error ? 'text-amber-700 dark:text-amber-300' : 'opacity-80'}>
        {phase || error || (result
          ? <span className="flex flex-wrap gap-x-4 gap-y-1">
              <span>اكتمل بتوقيت بغداد {stamp}</span>
              <span>تنزيل <bdi>{result.samples * 512} KiB</bdi> خلال <bdi>{duration(result.downloadMs)}</bdi></span>
              <span>رفع <bdi>256 KiB</bdi> خلال <bdi>{duration(result.uploadMs)}</bdi></span>
            </span>
          : 'فحص يدوي مرة في الدقيقة. حجم بيانات الاختبار حتى 1.25 MiB. يتحدّث طلب المراقبة تلقائياً.')}
      </p>
      <p className="text-[11px] opacity-75">القياس لمسار التطبيق ويشمل انتظار الرد. يتوفر معدل التنزيل بعد أول بايت عندما يتيح المتصفح توقيتاً كافياً.</p>
    </section>
  );
}
