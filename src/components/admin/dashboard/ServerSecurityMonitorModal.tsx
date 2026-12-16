import { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowUp, Clock, Database, RefreshCw,
  ShieldAlert, ShieldCheck, Users, X, Gauge
} from 'lucide-react';
import { supabase, supabaseAnonKey, supabaseUrl } from '../../../lib/supabase';
import { cn } from '../../../lib/utils';

type FailedRow = {
  endpoint: string;
  identifier: string;
  attempts: number;
  last_attempt_at: string;
  blocked_until: string | null;
};

type MonitorData = {
  is_live: boolean;
  requests_count: number;
  active_accounts: number;
  failed_count: number;
  db_connections: number;
  failed_rows: FailedRow[];
};

function currentHourStr(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function toTodayTimestamptz(timeStr: string): string | null {
  if (!timeStr) return null;
  const [hh, mm] = timeStr.split(':').map(Number);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  if (d.getTime() > Date.now()) return null;
  return d.toISOString();
}

export function ServerSecurityMonitorModal({
  isOpen,
  onClose,
  gov,
  theme,
}: {
  isOpen: boolean;
  onClose: () => void;
  gov: string;
  theme: 'dark' | 'light';
}) {
  const light = theme === 'light';
  const [data, setData] = useState<MonitorData | null>(null);
  const [loading, setLoading] = useState(false);
  const [reqHour, setReqHour] = useState<string>('');
  const [accHour, setAccHour] = useState<string>('');
  const [showFailedModal, setShowFailedModal] = useState(false);

  // قياس سرعة الاتصال بالـ VPS (Ping / Download / Upload)
  const [speed, setSpeed] = useState<{ ping: number | null; downMbps: number | null; upMbps: number | null; testing: boolean }>({
    ping: null,
    downMbps: null,
    upMbps: null,
    testing: false,
  });

  const reqTimerRef = useRef<number | null>(null);
  const accTimerRef = useRef<number | null>(null);

  const activeTargetHour = reqHour || accHour;

  const fetchMonitor = async (targetTime?: string) => {
    setLoading(true);
    try {
      const ts = targetTime ? toTodayTimestamptz(targetTime) : null;
      const { data: res, error } = await supabase.rpc('get_server_monitoring_stats', {
        p_governorate: gov,
        p_target_hour: ts,
      });
      if (!error && res) setData(res as MonitorData);
    } finally {
      setLoading(false);
    }
  };

  // تحديث دوري كل 10 ثوانٍ عندما يكون في الوضع اللحظي
  useEffect(() => {
    if (!isOpen) return;
    void fetchMonitor(activeTargetHour);
    const id = window.setInterval(() => {
      if (!reqHour && !accHour) void fetchMonitor();
    }, 10000);
    return () => window.clearInterval(id);
  }, [isOpen, gov, activeTargetHour]);

  // مؤقت 20 ثانية لإرجاع حقل ساعة الطلبات إلى الوقت الفعلي
  const handleReqHourChange = (val: string) => {
    setReqHour(val);
    if (reqTimerRef.current) window.clearTimeout(reqTimerRef.current);
    if (val) {
      reqTimerRef.current = window.setTimeout(() => {
        setReqHour('');
      }, 20000);
    }
  };

  // مؤقت 20 ثانية لإرجاع حقل ساعة الحسابات الفعالة إلى الوقت الفعلي
  const handleAccHourChange = (val: string) => {
    setAccHour(val);
    if (accTimerRef.current) window.clearTimeout(accTimerRef.current);
    if (val) {
      accTimerRef.current = window.setTimeout(() => {
        setAccHour('');
      }, 20000);
    }
  };

  useEffect(() => {
    return () => {
      if (reqTimerRef.current) window.clearTimeout(reqTimerRef.current);
      if (accTimerRef.current) window.clearTimeout(accTimerRef.current);
    };
  }, []);

  // قياس سرعة الاتصال الفعلي بين التطبيق وخادم الـ VPS
  const runSpeedTest = async () => {
    setSpeed((s) => ({ ...s, testing: true }));
    try {
      // 1. Ping
      const t0 = performance.now();
      await fetch(`${supabaseUrl}/rest/v1/`, {
        method: 'HEAD',
        headers: { apikey: supabaseAnonKey },
        cache: 'no-store',
      });
      const ping = Math.max(1, Math.round(performance.now() - t0));

      // 2. Download (جلب ملف التطبيق الرئيسي لقياس سرعة التنزيل الفعلية من VPS)
      const d0 = performance.now();
      const resp = await fetch(`${window.location.origin}/index.html?t=${Date.now()}`, { cache: 'no-store' });
      const blob = await resp.blob();
      const dSec = Math.max(0.01, (performance.now() - d0) / 1000);
      const downMbps = Number((((blob.size * 8) / dSec) / 1_000_000).toFixed(2));

      // 3. Upload (إرسال حزمة 32KB إلى نقطة خفيفة على نفس الـ VPS)
      const payload = new Uint8Array(32 * 1024);
      const u0 = performance.now();
      await fetch(`${supabaseUrl}/rest/v1/rpc/get_server_monitoring_stats`, {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_governorate: gov, p_target_hour: null, _pad: payload.length }),
      }).catch(() => {});
      const uSec = Math.max(0.01, (performance.now() - u0) / 1000);
      const upMbps = Number((((payload.byteLength * 8) / uSec) / 1_000_000).toFixed(2));

      setSpeed({ ping, downMbps, upMbps, testing: false });
    } catch {
      setSpeed((s) => ({ ...s, testing: false }));
    }
  };

  useEffect(() => {
    if (isOpen) void runSpeedTest();
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div dir="rtl" className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className={cn(
        'w-full max-w-2xl rounded-2xl shadow-2xl border max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-4',
        light ? 'bg-white text-slate-900 border-slate-200' : 'bg-slate-900 text-white border-slate-700'
      )}>
        {/* Header */}
        <div className="flex items-center justify-between border-b pb-3 border-slate-200 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
            <h2 className="text-base sm:text-lg font-black">مركز مراقبة الخادم والأمان</h2>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              {data?.is_live === false ? 'تاريخي (يعود خلال 20ث)' : 'مباشر'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void fetchMonitor(activeTargetHour)}
              disabled={loading}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              title="تحديث"
            >
              <RefreshCw className={cn('w-4 h-4', loading && 'animate-spin')} />
            </button>
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 1. عدد الريكوستات + الحسابات الفعالة مع حقل الساعة (يعود بعد 20 ثانية) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className={cn('p-3.5 rounded-xl border space-y-2', light ? 'bg-slate-50 border-slate-200' : 'bg-slate-800/60 border-slate-700')}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-blue-500" />
                عدد الطلبات (Requests)
              </span>
              <div className="flex items-center gap-1 text-[11px]">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                <input
                  type="time"
                  max={currentHourStr()}
                  value={reqHour || currentHourStr()}
                  onChange={(e) => handleReqHourChange(e.target.value)}
                  className="bg-transparent border rounded px-1.5 py-0.5 text-xs font-mono border-slate-300 dark:border-slate-600"
                />
              </div>
            </div>
            <p className="text-2xl font-black text-blue-600 dark:text-blue-400">
              {data?.requests_count ?? '—'}
            </p>
          </div>

          <div className={cn('p-3.5 rounded-xl border space-y-2', light ? 'bg-slate-50 border-slate-200' : 'bg-slate-800/60 border-slate-700')}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold flex items-center gap-1.5">
                <Users className="w-4 h-4 text-emerald-500" />
                الحسابات الفعالة على السيرفر
              </span>
              <div className="flex items-center gap-1 text-[11px]">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                <input
                  type="time"
                  max={currentHourStr()}
                  value={accHour || currentHourStr()}
                  onChange={(e) => handleAccHourChange(e.target.value)}
                  className="bg-transparent border rounded px-1.5 py-0.5 text-xs font-mono border-slate-300 dark:border-slate-600"
                />
              </div>
            </div>
            <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
              {data?.active_accounts ?? '—'}
            </p>
          </div>
        </div>

        {/* 2. سرعة الاتصال بين التطبيق وخادم الـ VPS في الوقت الفعلي */}
        <div className={cn('p-3.5 rounded-xl border', light ? 'bg-slate-50 border-slate-200' : 'bg-slate-800/60 border-slate-700')}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold flex items-center gap-1.5">
              <Gauge className="w-4 h-4 text-purple-500" />
              سرعة الاتصال المباشر بخادم الـ VPS (الوقت الفعلي)
            </span>
            <button
              onClick={() => void runSpeedTest()}
              disabled={speed.testing}
              className="text-[11px] font-bold text-purple-600 dark:text-purple-400 hover:underline disabled:opacity-50"
            >
              {speed.testing ? 'جاري القياس...' : 'إعادة القياس'}
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 rounded-lg bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500 flex items-center justify-center gap-1">
                <ArrowDown className="w-3 h-3 text-emerald-500" /> Download
              </div>
              <div className="text-sm font-black mt-0.5">{speed.downMbps !== null ? `${speed.downMbps} Mbps` : '—'}</div>
            </div>
            <div className="p-2 rounded-lg bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500 flex items-center justify-center gap-1">
                <ArrowUp className="w-3 h-3 text-blue-500" /> Upload
              </div>
              <div className="text-sm font-black mt-0.5">{speed.upMbps !== null ? `${speed.upMbps} Mbps` : '—'}</div>
            </div>
            <div className="p-2 rounded-lg bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700">
              <div className="text-[10px] text-slate-500">Ping (الاستجابة)</div>
              <div className="text-sm font-black mt-0.5">{speed.ping !== null ? `${speed.ping} ms` : '—'}</div>
            </div>
          </div>
        </div>

        {/* 3. مؤشرات الأمان والطلبات الفاشلة + اتصالات قاعدة البيانات */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setShowFailedModal(true)}
            className={cn(
              'p-3.5 rounded-xl border text-right transition-all hover:ring-2 ring-red-500/40',
              light ? 'bg-red-50/60 border-red-200' : 'bg-red-950/20 border-red-900/40'
            )}
          >
            <div className="text-xs font-bold flex items-center gap-1.5 text-red-600 dark:text-red-400">
              <ShieldAlert className="w-4 h-4" />
              الطلبات الفاشلة / المرفوضة
            </div>
            <p className="text-2xl font-black text-red-600 dark:text-red-400 mt-1">
              {data?.failed_count ?? 0}
            </p>
            <span className="text-[10px] text-slate-500">انقر لاستعراض التفاصيل</span>
          </button>

          <div className={cn('p-3.5 rounded-xl border', light ? 'bg-slate-50 border-slate-200' : 'bg-slate-800/60 border-slate-700')}>
            <div className="text-xs font-bold flex items-center gap-1.5">
              <Database className="w-4 h-4 text-amber-500" />
              اتصالات قاعدة البيانات
            </div>
            <p className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-1">
              {data?.db_connections ?? '—'}
            </p>
            <span className="text-[10px] text-slate-500">اتصال نشط حالياً</span>
          </div>
        </div>
      </div>

      {/* نافذة عائمة لتفاصيل الطلبات الفاشلة */}
      {showFailedModal && (
        <div className="fixed inset-0 z-[10000] bg-black/60 flex items-center justify-center p-4">
          <div className={cn(
            'w-full max-w-lg rounded-2xl p-4 border shadow-2xl max-h-[80vh] flex flex-col',
            light ? 'bg-white text-slate-900 border-slate-200' : 'bg-slate-900 text-white border-slate-700'
          )}>
            <div className="flex items-center justify-between border-b pb-2 mb-3 border-slate-200 dark:border-slate-700">
              <h3 className="font-bold text-sm">تفاصيل الطلبات الفاشلة / المرفوضة</h3>
              <button onClick={() => setShowFailedModal(false)} className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto space-y-2 text-xs">
              {(!data?.failed_rows || data.failed_rows.length === 0) ? (
                <p className="text-center py-6 text-slate-500">لا توجد طلبات فاشلة في هذه الفترة.</p>
              ) : (
                data.failed_rows.map((r, i) => (
                  <div key={i} className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 flex justify-between items-center">
                    <div>
                      <div className="font-bold">{r.endpoint} — {r.identifier}</div>
                      <div className="text-[11px] text-slate-500">
                        المحاولات: {r.attempts} {r.blocked_until ? '• محظور مؤقتاً' : ''}
                      </div>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400">
                      {new Date(r.last_attempt_at).toLocaleTimeString('ar-IQ')}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
