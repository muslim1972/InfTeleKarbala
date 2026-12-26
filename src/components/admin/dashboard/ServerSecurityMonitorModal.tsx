import { useState } from 'react';
import { RefreshCw, ShieldCheck, X } from 'lucide-react';
import { MonitorEmployee, MonitorTerminals } from './MonitorSearch';
import { MonitorSpeed } from './MonitorSpeed';
import { useMonitorMinutes } from './useMonitorMinutes';

type Props = { gov: string; theme: 'light' | 'dark'; onClose: () => void };
const tile = 'rounded-xl border border-slate-400/25 bg-slate-400/5 p-2.5';

export function ServerSecurityMonitor({ gov, theme, onClose }: Props) {
  const { data, lastRequest, requests, accounts, now, error, refresh } = useMonitorMinutes(gov);
  const [details, setDetails] = useState(false);
  const status = data?.failures && requests.value <= now ? Object.entries(data.failures) : null;
  const failed = status?.reduce((sum, [,n]) => sum + n, 0);
  const cards = [
    { field: requests, label: 'عدد الطلبات', count: data?.requests, color: 'text-blue-600 dark:text-blue-300',
      caption: 'بوابة التطبيق · الذروة ' + (data?.peak ?? '—') + ' طلب/ث' },
    { field: accounts, label: accounts.value && accounts.value !== now ? 'الحسابات الفعالة في المحافظة' : 'الحسابات الفعالة على السيرفر حالياً',
      count: data?.accounts, color: 'text-emerald-600 dark:text-emerald-300', caption: 'تراكمي خلال الدقيقة · التطبيق + الكيوسك' },
  ];

  return <section id="server-monitor" dir="rtl" className={'space-y-3 rounded-2xl border border-slate-400/20 p-3 shadow-sm text-xs sm:text-sm ' +
    (theme === 'light' ? 'bg-white/95 text-slate-900' : 'bg-slate-900 text-white')}>
    <header className="flex items-center gap-2">
      <ShieldCheck className="text-emerald-500" size={18} />
      <h2 className="font-black flex-1 text-sm sm:text-base">مركز مراقبة الخادم والأمان</h2>
      <button type="button" aria-label="تحديث القياسات" onClick={refresh} className="p-2"><RefreshCw size={16}/></button>
      <button type="button" aria-label="العودة للإحصاءات" onClick={onClose} className="p-2"><X size={18}/></button>
    </header>
    <MonitorEmployee gov={gov} />
    <div className="flex items-center justify-between text-[11px] opacity-80">
      <span>اليوم بتوقيت بغداد · {now}</span>
      <span>{requests.value || accounts.value ? 'عودة تلقائية بعد 20 ثانية' : 'تحديث كل 15 ثانية'}</span>
    </div>
    {error && <p role="alert" className="text-red-600">تعذّر جلب القياسات. أعد المحاولة.</p>}
    <div className="grid grid-cols-2 gap-2">
      {cards.map(({field,label,count,color,caption}, i) => <div className={tile + ' flex flex-col gap-1.5 min-w-0'} key={i}>
        <div className="flex flex-wrap items-center justify-between gap-1 flex-1">
          <label className="font-bold" htmlFor={'minute-'+i}>{label}</label>
          <input id={'minute-'+i} type="time" dir="ltr" max={now} value={field.value || now}
            className="rounded-md border border-slate-400/40 px-1 py-0.5 bg-transparent text-xs max-w-full dark:[color-scheme:dark]"
            onChange={e => field.change(e.target.value)} onKeyDown={() => field.touch()} onPointerDown={() => field.touch()} />
        </div>
        {field.value > now ? <p className="text-red-600">اختر دقيقة سابقة</p> : <>
          <strong className={'text-xl font-black tabular-nums ' + color}>{count ?? (data ? 'غير متاح' : '—')}</strong>
          <span className="text-[11px] opacity-80">{caption}</span>
        </>}
      </div>)}
    </div>
    <MonitorSpeed key={gov} gov={gov} lastRequest={lastRequest} />
    <div className="grid min-[560px]:grid-cols-2 gap-2 font-bold">
      <button type="button" className={tile + ' flex justify-between gap-2 text-red-600 dark:text-red-300'}
        aria-expanded={details} onClick={() => setDetails(v => !v)}>
        <span>الطلبات الفاشلة / المرفوضة {details ? '▴' : '▾'}</span><strong>{failed ?? '—'}</strong>
      </button>
      <div className={tile + ' flex justify-between gap-2'}>
        <span>اتصالات قاعدة البيانات النشطة</span><strong className="text-amber-600">{data?.connections ?? '—'}</strong>
      </div>
    </div>
    {details && <div className={tile}>
      <p>استجابات HTTP برموز 4xx و5xx · {requests.value || now}</p>
      {!status ? 'غير متاح' : !status.length ? 'لا توجد طلبات فاشلة في هذه الدقيقة' :
        status.map(([code,n]) => <div key={code} className="flex justify-between py-1"><span dir="ltr">HTTP {code}</span><b>{n}</b></div>)}
    </div>}
    <MonitorTerminals gov={gov} />
  </section>;
}
