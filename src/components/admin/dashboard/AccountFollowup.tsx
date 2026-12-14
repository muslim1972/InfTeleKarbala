import { useEffect, useRef, useState } from 'react';
import { ShieldQuestion, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { supabase } from '../../../lib/supabase';

type Row = {
  id:string; name:string; dept:string|null; state:string; login:string|null;
  attempts:number|null; changed:string|null; mfa:boolean;
  history:{kind:string; at:string; by:string}[]|null;
};
const format = new Intl.DateTimeFormat('ar-IQ',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Baghdad'});
const date = (v:string|null) => v ? format.format(new Date(v)) : 'غير موثّق';
export function AccountFollowup({gov,employee,theme}:{gov:string;employee?:string;theme:string}) {
  const {user}=useAuth();
  const dialog=useRef<HTMLDialogElement>(null);
  const [rows,setRows]=useState<Row[]>([]);
  const [query,setQuery]=useState('');
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState('');
  const [only,setOnly]=useState(true);
  const sequence=useRef(0);
  gov ||= user?.governorate || "";
  const allowed=!!gov && ['developer','it_supervisor','general'].includes(user?.admin_role||'');
  useEffect(()=>{
    if(allowed && employee) void load();
  },[allowed,employee,gov]);
  if(!allowed) return null;
  const surface=theme==='light'?'bg-white text-slate-900':'bg-slate-900 text-white';
  async function load(request?:Row) {
    if (busy || (request && !window.confirm('هل أكّد لك الموظف '+request.name+' شخصياً أنه طلب المساعدة؟ بالموافقة سيُرسَل طلب إلى المسؤول للتحقق من الهوية وإصدار كلمة مؤقتة. لن تتغير كلمة المرور الآن.'))) return;
    const run=++sequence.current;
    setBusy(true); setNote('');
    try {
      const {data,error}=await supabase.rpc('account_followup',{p_gov:gov,p_employee:request?.id||employee||null,p_request:!!request});
      if(run!==sequence.current) return;
      if(error || !Array.isArray(data)) {
        setNote(error?.message==='recent_request'?'أُحيل طلب خلال آخر ٣٠ دقيقة.':error?.message==='no_new_request'?'لم يُنشأ طلب جديد. تحقق من وجود طلب حديث أو كلمة مؤقتة سارية أو عدم توفر مسؤول.':error?.message==='unavailable_account'?'الحساب غير مؤهل للاسترداد أو اسم المستخدم غير فريد.':'تعذّر تنفيذ الطلب. تحقق من الاتصال والصلاحية ثم حدّث القائمة.');
        return;
      }
      if(request){
        setRows(old=>old.map(row=>row.id===request.id?data[0]:row));
        setNote('أُحيل الطلب إلى '+data[0].routed_to+' للتحقق من الهوية. لم تتغير كلمة المرور.');
      } else setRows(data);
    } catch { if(run===sequence.current) setNote('تعذّر الاتصال. حدّث القائمة للتحقق من حالة الطلب.'); }
    finally { if(run===sequence.current) setBusy(false); }
  }
  const review=rows.filter(row=>row.state!=='لا مؤشر حالياً');
  const visible=(only&&!employee?review:rows).filter(row=>[row.name,row.dept].join(' ').includes(query.trim()));
  const modal=<>
    <button type="button" onClick={()=>{dialog.current?.showModal();void load();}}
      className={surface+' rounded-2xl flex items-center gap-3 p-3 shadow-sm text-right hover:ring-2 ring-teal-500'}>
      <ShieldQuestion className="text-teal-500" size={30}/>
      <span className="text-sm font-bold">متابعة الدخول<small className="block opacity-70">الأمان والاسترداد</small></span>
    </button>
  </>;
  const content=<>
    <div className={employee?surface+" rounded-2xl border border-border p-3 text-sm":""}>

      <div className="flex items-center gap-3 mb-3"><strong className="text-lg flex-1">متابعة الدخول</strong>
        <button type="button" disabled={busy} onClick={()=>void load()}>تحديث</button>
        {!employee && <button type="button" aria-label="إغلاق" onClick={()=>dialog.current?.close()}><X/></button>}</div>
      {!employee && <div className="flex flex-wrap gap-2 items-center">
        <input className="rounded-xl bg-transparent border p-2 min-w-0 flex-1" aria-label="بحث بالاسم أو القسم" placeholder="الاسم أو القسم" value={query} onChange={e=>setQuery(e.target.value)}/>
        <label><input type="checkbox" checked={only} onChange={e=>setOnly(e.target.checked)}/> للمتابعة ({review.length} من {rows.length})</label>
      </div>}
      <p className="my-2 text-xs opacity-75">بتوقيت بغداد. عدّاد آخر ١٥ دقيقة تقريبي ولا يثبت خطأ كلمة المرور. سجل التغييرات يبدأ من تفعيل المتابعة.</p>
      <p role="status" className="font-bold my-2">{busy?'جارٍ التحقق…':note||(!visible.length?'لا توجد نتائج مطابقة':'')}</p>
      <div className={employee?"space-y-2":"max-h-[54dvh] overflow-auto space-y-2"}>
        {visible.map(row=><details key={row.id} open={employee?true:undefined} className="rounded-xl border border-slate-400/30 p-3">
          <summary className="cursor-pointer font-bold">{row.name} <span className="text-xs font-normal opacity-75">{row.dept}</span>
            <span className="block mt-1 text-xs text-teal-600">{row.state}</span></summary>
          <div className="grid sm:grid-cols-2 gap-2 my-3">
            <div>آخر مصادقة ناجحة · {date(row.login)}</div><div>آخر تغيير موثّق · {date(row.changed)}</div>
            <div>محاولات بلا نجاح لاحق خلال ١٥ دقيقة · {row.attempts??'—'}</div><div>المصادقة الثنائية · {row.mfa?'مفعّلة':'غير مفعّلة'}</div>
          </div>
          <strong>سجل التدقيق</strong>
          {row.history?.map((event,i)=><p key={i} className="py-1 text-xs">{event.kind==='request'?'إحالة استرداد':'تغيير كلمة المرور'} · {event.by} · {date(event.at)}</p>)??<p>لا أحداث موثّقة</p>}
          {row.id!==user?.id && <p className="text-xs mt-3 opacity-80">استخدمه فقط إذا طلب الموظف المساعدة بنفسه. يتولى المسؤول التحقق وإصدار كلمة مؤقتة لمدة ١٥ دقيقة.</p>}
          {row.id!==user?.id && <button type="button" disabled={busy} onClick={()=>void load(row)} className="mt-3 rounded-xl bg-teal-700 text-white px-4 py-2">طلب مساعدة في استرداد الحساب</button>}
        </details>)}
      </div>
    </div>
  </>;
  if(employee) return content;
  return <>{modal}<dialog ref={dialog} dir="rtl" aria-label="متابعة الدخول" onClose={()=>{sequence.current++;setRows([]);setNote('');setBusy(false);setQuery('');setOnly(true);}}
      className={surface+' m-auto w-[94vw] max-w-2xl rounded-3xl backdrop:bg-black/60 p-4 text-sm'}>{content}</dialog></>;
}
