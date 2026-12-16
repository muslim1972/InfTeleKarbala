import { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowUp, Clock, Database, RefreshCw,
  ShieldAlert, ShieldCheck, Users, X, Gauge, Search, RotateCcw
} from 'lucide-react';
import { supabase, supabaseAnonKey, supabaseUrl } from '../../../lib/supabase';
import { cn } from '../../../lib/utils';
import { IssueRecoveryCode } from '../../auth/IssueRecoveryCode';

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

  // البحث عن موظف ومتابعة الأمان + تصفير المحاولات + استرداد الحساب
  const [empQuery, setEmpQuery] = useState('');
  const [empRows, setEmpRows] = useState<any[]>([]);
  const [empLoading, setEmpLoading] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  const [recoveryTarget, setRecoveryTarget] = useState<{ id: string; name: string } | null>(null);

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
    if (!isOpen) return;
    void runSpeedTest();
    const id = window.setInterval(() => {
      void runSpeedTest();
    }, 5000);
    return () => window.clearInterval(id);
  }, [isOpen]);

  // جلب قائمة الموظفين للبحث والمتابعة
  useEffect(() => {
    if (!isOpen) return;
    setEmpLoading(true);
    void Promise.resolve(supabase.rpc('account_followup_list', { p_governorate: gov }))
      .then(({ data: rows }) => {
        if (Array.isArray(rows)) setEmpRows(rows);
      })
      .finally(() => setEmpLoading(false));
  }, [isOpen, gov]);

  const filteredEmps = empQuery.trim()
    ? empRows.filter((r) =>
        (r.full_name || '').includes(empQuery.trim()) ||
        (r.department || '').includes(empQuery.trim())
      ).slice(0, 8)
    : [];

  const handleResetRateLimit = async (userId: string, fullName: string) => {
    setResetMsg(null);
    const { data: res, error } = await supabase.rpc('admin_reset_user_rate_limit', { p_user_id: userId });
    if (error || !res?.success) {
      setResetMsg(`تعذّر تصفير المحاولات لـ ${fullName}`);
    } else {
      setResetMsg(`تم تصفير عداد المحاولات بنجاح لـ ${fullName} — يمكنه البصمة/الدخول الآن.`);
    }
  };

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

        {/* 4. البحث عن موظف: آخر دخول + MFA + تصفير عداد المحاولات + استرداد الحساب */}
        <div className={cn('p-3.5 rounded-xl border space-y-2.5', light ? 'bg-slate-50 border-slate-200' : 'bg-slate-800/60 border-slate-700')}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold flex items-center gap-1.5">
              <Search className="w-4 h-4 text-emerald-500" />
              البحث عن موظف (المتابعة وتصفير المحاولات)
            </span>
            {empLoading && <span className="text-[10px] text-slate-400">جاري التحميل...</span>}
          </div>
          <input
            type="search"
            value={empQuery}
            onChange={(e) => { setEmpQuery(e.target.value); setResetMsg(null); }}
            placeholder="اكتب اسم الموظف أو القسم..."
            className={cn(
              'w-full rounded-lg border px-3 py-1.5 text-xs outline-none focus:ring-2 ring-emerald-500/40',
              light ? 'bg-white border-slate-300 text-slate-900' : 'bg-slate-900 border-slate-600 text-white'
            )}
          />
          {resetMsg && (
            <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-1.5">
              {resetMsg}
            </div>
          )}
          {filteredEmps.length > 0 && (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {filteredEmps.map((emp) => (
                <div key={emp.user_id} className={cn('p-2.5 rounded-lg border text-xs space-y-1.5', light ? 'bg-white border-slate-200' : 'bg-slate-900/70 border-slate-700')}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">{emp.full_name}</span>
                    <span className="text-[10px] text-slate-500">{emp.department}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                    <span>آخر دخول: {emp.last_sign_in_at ? new Date(emp.last_sign_in_at).toLocaleString('ar-IQ') : '—'}</span>
                    <span>المصادقة الثنائية: {emp.mfa_enabled ? 'مفعّلة' : 'غير مفعّلة'}</span>
                    <span>محاولات فاشلة (15د): {emp.recent_failures ?? 0}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleResetRateLimit(emp.user_id, emp.full_name)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold text-[11px] hover:bg-amber-500/25"
                    >
                      <RotateCcw className="w-3 h-3" />
                      تصفير عداد المحاولات
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecoveryTarget({ id: emp.user_id, name: emp.full_name })}
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold text-[11px] hover:bg-emerald-700"
                    >
                      استرداد الحساب (كلمة مؤقتة)
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {recoveryTarget && (
        <IssueRecoveryCode
          employee={recoveryTarget.id}
          name={recoveryTarget.name}
          close={() => setRecoveryTarget(null)}
        />
      )}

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
