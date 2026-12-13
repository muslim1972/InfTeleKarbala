import { AccountFollowup } from './AccountFollowup';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, KeyRound, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { supabase } from '../../../lib/supabase';
import type { SecurityRow } from './securityReport';

const titles = { weak: 'كلمات المرور غير المطابقة', mfa: 'التحقق الثنائي المفعّل' };
type Report = keyof typeof titles;
type Counts = { weak: number; unknown: number; mfa: number; rows: SecurityRow[] };

export function StatsStrip({ children, gov, scope, theme }: {
  children: ReactNode; gov: string; scope: string; theme: 'dark' | 'light';
}) {
  const { user } = useAuth();
  const allowed = ['developer','it_supervisor','general'].includes(user?.admin_role || '');
  const strip = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [report, setReport] = useState<Report | null>(null);
  const [counts, setCounts] = useState<Counts>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [file, setFile] = useState<File>();
  const [pdfError, setPdfError] = useState(false);
  const [pending, setPending] = useState(false);
  const light = theme === 'light';
  const surface = light ? 'bg-white/80 text-slate-900' : 'bg-slate-800 text-white';
  useEffect(() => {
    const el = strip.current!;
    const measure = () => setEdges({
      left: el.scrollWidth - el.clientWidth + el.scrollLeft > 1,
      right: el.scrollLeft < -1
    });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', measure); };
  }, [allowed]);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setFailed(false);
    setCounts(undefined);
    setFile(undefined);
    setPdfError(false);
    if (report) modal.current?.showModal();
    const request = supabase.rpc('security_stats', { p_governorate: gov, p_report: report });
    void Promise.resolve(request).then(({data,error}) => {
      if (!active) return;
      if (error || !data) setFailed(true);
      else setCounts(data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [gov, allowed, report, retry]);

  const note = report === 'weak' ? 'لم يُفحص بعد ' + (counts?.unknown ?? '—') + ' من الموظفين بالخدمة'
    : 'الموظفون بالخدمة الذين لديهم عامل تحقق مؤكد حالياً';
  async function prepare() {
    if (!report || !counts) return;
    const dialog = modal.current;
    setPending(true);
    setPdfError(false);
    try {
      const { securityReport } = await import('./securityReport');
      const result = await securityReport(titles[report], scope, counts.rows, note);
      if (dialog?.open && dialog === modal.current) setFile(result);
    } catch { setPdfError(true); }
    finally { setPending(false); }
  }
  function download(pdf: File) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(pdf);
    link.download = pdf.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  const again = <button className="underline p-2" onClick={() => setRetry(n => n + 1)}>تعذّر التحميل، أعد المحاولة</button>;
  return <div dir="rtl">
    <div className="relative">
      <div ref={strip} className="flex gap-3 overflow-x-auto snap-x px-1 py-3 [scrollbar-width:none] [&>*]:shrink-0 [&>*]:snap-start [&>*:not(dialog)]:w-[max(184px,calc((100%-48px)/5))]">
        {children}
        <AccountFollowup gov={gov} theme={theme}/>
        {allowed && (['weak','mfa'] as const).map(key => {
          const Icon = key === 'weak' ? KeyRound : ShieldCheck;
          return <button key={key} onClick={() => setReport(key)}
            className={surface + ' rounded-2xl shadow-md flex items-center gap-2 p-3 text-right hover:ring-2 ring-emerald-500'}>
            <Icon size={36} className={key === 'weak' ? 'text-amber-500' : 'text-emerald-500'}/>
            <span className="text-xs font-bold">{titles[key]}
              <strong className="block text-xl">{counts?.[key] ?? '—'}</strong>
              {key === 'weak' && counts && <small>لم يُفحص بعد {counts.unknown}</small>}
            </span>
          </button>;
        })}
      </div>
      {(['right','left'] as const).map(side => {
        const right = side === 'right';
        return edges[side] && <button key={side} aria-label={right ? 'تحريك لليمين' : 'تحريك لليسار'}
          className={'absolute top-1/2 -translate-y-1/2 rounded-full p-2 shadow-lg bg-white text-emerald-800 border ' + (right ? '-right-3' : '-left-3')}
          onClick={() => strip.current?.scrollBy({left: (right ? 1 : -1) * (strip.current.clientWidth * .8), behavior:'smooth'})}>
          {right ? <ChevronRight/> : <ChevronLeft/>}
        </button>;
      })}
    </div>
    {failed && !report && again}
    {allowed && report && <dialog ref={modal} onClose={() => { setReport(null); setCounts(undefined); setFile(undefined); }}
      className={'m-auto w-[min(94vw,38rem)] rounded-2xl p-5 backdrop:bg-black/60 ' + (light ? 'bg-white text-slate-900' : surface)}>
      <header className="flex items-center justify-between font-bold">
        <h2>{titles[report]} · {scope}</h2>
        <button onClick={() => modal.current?.close()} aria-label="إغلاق"><X/></button>
      </header>
      {failed ? again : !counts ? <p>جارٍ التحميل…</p> : <>
        <p className="my-3 text-sm">{note}</p>
        <p className="font-bold mb-2">العدد {counts.rows.length}</p>
        <div className="max-h-[48dvh] overflow-y-auto">
          <table className="w-full text-right text-sm">
            <thead><tr><th>اسم الموظف</th><th>الرقم الوظيفي</th></tr></thead>
            <tbody>{counts.rows.map((row,i) => <tr key={i} className="border-b border-gray-400/30">
              <td className="py-2">{row.name}</td><td>{row.job || '—'}</td></tr>)}</tbody>
          </table>
        </div>
        <footer className="mt-4 flex gap-4 items-center">
          {!file ? <button className="bg-emerald-700 text-white px-4 py-2 rounded-xl" disabled={pending} onClick={prepare}>
            {pending ? 'جارٍ الإعداد…' : 'إعداد تقرير PDF'}</button> : <>
            <button onClick={() => download(file)}>تنزيل PDF</button>
            {navigator.canShare?.({ files: [file] }) && <button className="bg-emerald-700 text-white px-4 py-2 rounded-xl"
              onClick={() => navigator.share({files:[file]}).catch(e => { if (e.name !== 'AbortError') setPdfError(true); })}>إرسال PDF</button>}
          </>}
          {pdfError && <span role="alert">تعذّرت العملية</span>}
        </footer>
      </>}
    </dialog>}
  </div>;
}
