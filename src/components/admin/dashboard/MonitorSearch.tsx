import { useEffect, useState } from 'react';
import { EmployeeSearch } from '../../shared/EmployeeSearch';
import { IssueRecoveryCode } from '../../auth/IssueRecoveryCode';
import { supabase } from '../../../lib/supabase';

type Person = { id: string; full_name: string; job_number?: string };
type Terminal = { id: string; name: string };
type Code = { current: boolean; issued: string | null; issuer: string | null; code: string };
const baghdad = new Intl.DateTimeFormat('ar-IQ-u-nu-lat', {
  timeZone: 'Asia/Baghdad', dateStyle: 'short', timeStyle: 'short',
});

export function MonitorEmployee({ gov }: { gov: string }) {
  const [person, select] = useState<Person>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function reset() {
    if (!person || busy || !window.confirm('هل تحققت من هوية ' + person.full_name + ' وتريد تصفير محاولات الدخول؟')) return;
    setBusy(true);
    setMessage('');
    try {
      const { data, error } = await supabase.rpc('admin_reset_user_rate_limit', { p_user_id: person.id });
      if (error || !data?.success) throw error;
      setMessage(data.cleared ? 'صُفّرت محاولات تسجيل الدخول.' : 'لا توجد محاولات قابلة للتصفير لهذا الحساب.');
    } catch {
      setMessage('تعذّر التصفير. تحقق من الصلاحية والاتصال.');
    } finally { setBusy(false); }
  }
  return <section className="space-y-2">
    {!person ? <EmployeeSearch governorate={gov} searchUsername onSelect={select}
      placeholder="بحث عن موظف للمتابعة وتصفير المحاولات" /> : <>
      <div className="flex justify-between gap-2 items-center">
        <strong>{person.full_name} · {person.job_number}</strong>
        <button type="button" disabled={busy} className="text-blue-600 dark:text-blue-300"
          onClick={() => { select(undefined); setMessage(''); }}>تغيير الموظف</button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={busy} className="rounded-xl bg-blue-700 text-white font-bold py-2"
          onClick={reset}>{busy ? 'جارٍ التصفير…' : 'تصفير عدد المحاولات'}</button>
        <IssueRecoveryCode key={person.id} employee={person.id} name={person.full_name} />
      </div>
      <p role="status">{message}</p>
    </>}
  </section>;
}

export function MonitorTerminals({ gov }: { gov: string }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<Terminal[]>();
  const [device, setDevice] = useState<Terminal>();
  const [days, setDays] = useState(10);
  const [rows, setRows] = useState<Code[]>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const needList = !!query.trim() && !items;
  const range = device ? days : 10;
  useEffect(() => {
    if (!needList && !device) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await supabase.rpc('monitor_terminals', {
          p_gov: gov, p_device: device?.id ?? null, p_days: range,
        }).abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (result.error || !Array.isArray(result.data)) throw result.error;
        if (device) setRows(result.data);
        else setItems(result.data);
      } catch { if (!controller.signal.aborted) setError(true); }
    }, device ? 0 : 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [device, gov, needList, range, retry]);

  const matches = items?.filter(t => t.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="space-y-2">
    <h3 className="font-bold">طرفيات المواقع · سجل رموز التفعيل</h3>
    <div className="flex gap-2">
      <input type="search" className="min-w-0 flex-1 rounded-lg border border-slate-400/40 bg-transparent p-2"
        placeholder="ابحث باسم الطرفية أو جزء منه" aria-label="اسم الطرفية" value={query}
        onChange={e => { setQuery(e.target.value); setDevice(undefined); setRows(undefined); if (!e.target.value.trim()) setError(false); }} />
      <select aria-label="مدة السجل" value={days} className="rounded-lg bg-transparent border border-slate-400/40 py-1 px-2 dark:bg-slate-800"
        onChange={e => { setDays(Number(e.target.value)); setRows(undefined); if (device) setError(false); }}>
        {[10,20,30].map(d => <option key={d} value={d}>{d} {d === 10 ? 'أيام' : 'يوماً'}</option>)}
      </select>
    </div>
    {error ? <button type="button" onClick={() => { setError(false); setRetry(v => v + 1); }}>تعذّر الجلب · إعادة المحاولة</button>
      : device ? rows ? <div className="overflow-y-auto max-h-56 divide-y divide-slate-400/20 rounded-lg bg-slate-500/5">
        {rows.map(row => <div key={row.issued ?? 'current'} className="h-14 flex items-center justify-between gap-2 px-2">
          <div className="shrink-0"><span className={row.current ? 'text-emerald-600' : ''}>{row.current ? 'الحالي' : 'سابق'}</span>
            <code className="block font-bold" dir="ltr">******{row.code.slice(-4)}</code></div>
          <div className="min-w-0 text-left"><div>{row.issued ? baghdad.format(new Date(row.issued)) : 'وقت الإصدار غير مسجّل'}</div>
            <div className="truncate" title={row.issuer ?? ''}>{row.issuer ?? 'المنشئ غير مسجّل'}</div></div>
        </div>)}
      </div> : <p>جارٍ جلب السجل…</p>
      : query.trim() && <div className="max-h-40 overflow-y-auto">
        {matches?.map(t => <button type="button" className="block w-full p-2 text-right hover:bg-blue-500/10"
          key={t.id} onClick={() => { setDevice(t); setQuery(t.name); }}>{t.name}</button>)}
        {!matches ? 'جارٍ البحث…' : !matches.length && 'لا توجد طرفية مطابقة'}
      </div>}
  </section>;
}
