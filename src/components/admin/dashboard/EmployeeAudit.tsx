import { DateInput } from '../../ui/DateInput';
import { useState } from 'react';
import { supabase } from '../../../lib/supabase';

const labels: Record<string,string> = {
  attempt:'محاولة إرسال', recorded:'حُفظ في الخادم', acknowledged:'ردّ إيجابي على الجهاز', uncertain:'وصول غير مؤكّد',
  blocked:'توقّف قبل الإرسال', failed:'فشل الإرسال', cumulative_time:'زمنية محوّلة',
  required:'بيانات مطلوبة ناقصة أو غير صالحة', timing:'تاريخ أو توقيت غير مسموح', schedule:'قيود جدول الدوام أو المناوبة',
  manager:'تعذّر تحديد المسؤول أو الإحالة إليه', substitute:'لم يُحدّد البديل المطلوب', duration:'المدة خارج الضوابط',
  conflict:'تعارض مع طلب آخر', restricted:'الحساب غير مؤهل للتقديم', balance:'رصيد غير كافٍ',
  offline:'الجهاز غير متصل', network:'لم يصل رد من الخدمة', timeout:'انتهت المهلة أو انقطع الطلب',
  session:'يلزم تسجيل الدخول مجدداً', permission:'رفض الصلاحية', duplicate:'طلب مكرّر',
  limit:'تجاوز حد الطلبات', server:'خطأ في الخدمة', rule:'رفض الطلب دون سبب مصنّف',
  incomplete:'توقفت المتابعة قبل وصول النتيجة', reply:'وصل رد إيجابي دون إثبات مستقل للحفظ',
  exception:'استثناء بصمة', attendance:'بصمة', missing:'بلا سجل', absent:'غياب مسجّل', present:'حاضر', late:'متأخر', early_leave:'خروج مبكر',
  regular:'إجازة اعتيادية', long_regular:'اعتيادية طويلة', sick:'مرضية', long_sick:'مرضية طويلة',
  time_off:'إجازة زمنية', time_leave:'إجازة زمنية', shift_end:'نهاية الدوام', shift_start:'بداية الدوام',
  mid_shift:'أثناء الدوام', dispatch:'إيفاد', duty:'واجب', disengagement:'انفكاك', resumption:'مباشرة',
  continuity:'استمرارية بالخدمة', compensation:'تعويضية', approved:'معتمد', rejected:'مرفوض', pending:'قيد الانتظار',
  pending_finance:'بانتظار المالية', approved_for_print:'معتمد للطباعة', completed:'مكتمل', canceled:'ملغى',
  cancelled:'ملغى', pending_supervisor:'بانتظار المسؤول', pending_hr:'بانتظار الإدارة', printed:'مطبوع',
  rejected_by_supervisor:'رفض المسؤول', rejected_by_hr:'رفض الإدارة', issued_and_dispatched:'صادر ومرسل',
  none:'لا يوجد', processed:'منجز', on_leave:'مجاز', rest_day:'استراحة'
};
const label = (key:string) => Object.hasOwn(labels,key) ? labels[key] : key;
type Entry = {
  attempted?:string; received?:string; problem?:string; target?:string; reference?:string;
  kind:string; status?:string; day?:string; end?:string; created?:string; subtype?:string;
  start?:string; finish?:string; minutes?:number; cancellation?:string; cut?:string; worked?:string;
  arrival?:string; departure?:string; virtual?:boolean; out?:string; back?:string;
  late?:number; early?:number; approved?:string; requested?:boolean; mandatory?:boolean; out2?:string; back2?:string; device?:boolean; holiday?:boolean; rest?:boolean;
};
type Report = { schedule?:string; events:Entry[] };
const dateInBaghdad = (day:Date) => day.toLocaleDateString('sv-SE',{timeZone:'Asia/Baghdad'});
const clock = (value?:string) => value?.includes('T') ?
  new Date(value).toLocaleTimeString('en-GB',{timeZone:'Asia/Baghdad'}) : value?.slice(0,8) || '—';
function state(e:Entry) {
  if (e.cancellation==='approved' || e.status==='canceled') return 'cancelled';
  if (e.status?.startsWith('pending_')) return 'pending';
  if (e.status?.startsWith('rejected_')) return 'rejected';
  return e.status;
}
const punch = (e:Entry) => e.kind==='attendance' || e.kind==='missing';
const group = (e:Entry) => e.status==='absent' ? 'absent' : e.kind==='time_leave' ? 'time_off' : e.kind;
const field = 'min-w-0 w-full rounded-lg border border-border bg-background p-2 text-sm';

function AuditEntry({item:e}:{item:Entry}) {
  return <li className="rounded-xl border border-border bg-card p-3 space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <bdi className="font-mono">{e.day || 'تاريخ غير محدد'}{e.end && e.end!==e.day && ' – '+e.end}</bdi>
      <strong>{label(e.kind)} {e.subtype && label(e.subtype)}</strong>
      {e.status && <span className="rounded-lg bg-muted px-2 py-1 font-bold">{label(state(e)==='cancelled'?'cancelled':e.status)}</span>}
      {e.cancellation && e.cancellation!=='none' && <b className="text-amber-700 dark:text-amber-300">الإلغاء · {label(e.cancellation)}</b>}
      {e.cut && e.cut!=='none' && <span>القطع · {label(e.cut)}</span>}
    </div>
    {e.kind==='attempt' && <div className="space-y-1 text-sm">
      <p>{e.status==='recorded'?'إثبات الحفظ من الخادم':'بلاغ من جهاز الموظف'} · <bdi>{clock(e.attempted)}</bdi>
        {e.target && <> · تاريخ الطلب المقصود <bdi>{e.target}</bdi></>}</p>
      {e.problem && <p className="font-bold text-amber-700 dark:text-amber-300">{label(e.problem)}</p>}
      <p className="text-xs text-muted-foreground">مرجع المحاولة <bdi>{e.reference}</bdi>
        {e.received && e.status!=='recorded' && <> · استلام البلاغ <bdi>{dateInBaghdad(new Date(e.received))} {clock(e.received)}</bdi></>}</p>
    </div>}
    {e.kind==='attendance' && <p>دخول <bdi>{clock(e.arrival)}</bdi> · خروج {e.virtual && 'افتراضي '}<bdi>{clock(e.departure)}</bdi>
      {e.device && ' · جهاز قيد المراجعة'}</p>}
    {(e.out || e.back) && <p>مغادرة <bdi>{clock(e.out)}</bdi> · عودة <bdi>{clock(e.back)}</bdi></p>}
    {(e.out2 || e.back2) && <p>مغادرة ثانية <bdi>{clock(e.out2)}</bdi> · عودة <bdi>{clock(e.back2)}</bdi></p>}
    {e.approved && <p>الاعتماد المسجّل · <bdi>{dateInBaghdad(new Date(e.approved))} {clock(e.approved)}</bdi></p>}
    {(e.requested!=null || e.mandatory!=null) && <p>{e.mandatory?'إلزامية':e.requested?'بطلب':'بلا علامة طلب'}</p>}
    {(e.late!=null || e.early!=null) && <p className="font-bold text-amber-700 dark:text-amber-300">تنبيهات الصباح
      {e.late!=null && ' · تأخر '+e.late+' دقيقة'}{e.early!=null && ' · مغادرة مبكرة '+e.early+' دقيقة'}</p>}
    {e.holiday && <p>عطلة رسمية</p>}
    {e.rest ? <p>استراحة حسب الجدول الحالي</p> : (e.start || e.finish || e.minutes!=null) &&
      <p>{punch(e)?'الجدول الحالي':'وقت الطلب'} · <bdi dir="ltr">{clock(e.start)} – {clock(e.finish)}</bdi>
        {e.minutes!=null && ' · '+e.minutes+' دقيقة'}</p>}
    {e.created && <p className="text-muted-foreground">تقديم الطلب · <bdi>{dateInBaghdad(new Date(e.created))} {clock(e.created)}</bdi></p>}
    {e.worked && <p>يوم العمل المعوّض · {e.worked}</p>}
  </li>;
}

export function EmployeeAudit({employee,name,governorate}:{employee:string;name:string;governorate:string}) {
  const [from,setFrom] = useState(()=>dateInBaghdad(new Date(Date.now()-6*86400000)));
  const [to,setTo] = useState(()=>dateInBaghdad(new Date()));
  const [kind,setKind] = useState('');
  const [status,setStatus] = useState('');
  const [attemptsOnly,setAttemptsOnly] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [report,setReport] = useState<Report>();
  const events = report?.events ?? [];
  const kinds = new Set([...(kind?[kind]:[]),'attendance','absent','missing','time_off','regular','sick','long_regular','long_sick',
    'duty','dispatch','disengagement','resumption','continuity','compensation','exception',...events.map(group),...events.flatMap(e=>e.kind==='attempt' && e.subtype?[e.subtype]:[])]);
  const statuses = attemptsOnly
    ? new Set(['recorded','blocked','failed','uncertain','acknowledged'])
    : new Set([...(status?[status]:[]),'approved','pending','rejected','cancelled',...events.flatMap(e=>state(e) || [])]);
  const attempts = events.filter(e=>e.kind==='attempt');
  const rows = (attemptsOnly?attempts:events).filter(e=>(!kind || group(e)===kind || (e.kind==='attempt' && e.subtype===kind)) && (!status || state(e)===status));
  function clear() { setReport(undefined); setError(''); }
  async function query() {
    clear();
    if (!from || !to || from>to || Date.parse(to)-Date.parse(from)>30*86400000) {
      setError('حدّد فترة صحيحة لا تتجاوز 31 يوماً.'); return;
    }
    setBusy(true);
    try {
      const {data,error} = await supabase.rpc('developer_employee_audit',{
        p_employee:employee,p_governorate:governorate,p_from:from,p_to:to
      });
      if (error?.code==='42501') return setError('تحقق من صلاحية المطوّر أو المشرف العام ونطاق المحافظة وأعد الدخول بالمصادقة الثنائية.');
      if (error || !Array.isArray(data?.events)) throw Error();
      setReport(data);
    } catch { setError('تعذر جلب السجل. تحقق من الاتصال وأعد المحاولة.'); }
    finally { setBusy(false); }
  }
  return <section dir="rtl" className="p-3 rounded-2xl bg-card border border-border space-y-3 text-sm">
    <h3 className="font-bold">تدقيق الموظف · {name}</h3>
    <p className="text-muted-foreground">للقراءة فقط · تُسجّل عمليات الاطلاع · توقيت بغداد · حتى 31 يوماً</p>
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 lg:grid-cols-5 gap-2 items-end">
      <label className="min-w-0">من<DateInput className={field} value={from} onChange={isoDate =>{clear();setFrom(isoDate)}}/></label>
      <label className="min-w-0">إلى<DateInput className={field} value={to} onChange={isoDate =>{clear();setTo(isoDate)}}/></label>
      <label className="min-w-0">النوع<select className={field} value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="">كل الأنواع</option>{[...kinds].filter(k=>!attemptsOnly || !['attempt','attendance','absent','missing','exception'].includes(k)).map(k=><option key={k} value={k}>{label(k)}</option>)}</select></label>
      <label className="min-w-0">الحالة<select className={field} value={status} onChange={e=>setStatus(e.target.value)}>
        <option value="">كل الحالات</option>{[...statuses].map(k=><option key={k} value={k}>{label(k)}</option>)}</select></label>
      <button type="button" onClick={query} className="col-span-2 lg:col-span-1 bg-indigo-700 text-white rounded-lg p-2 font-bold">
        {busy?'جارٍ الجلب…':'جلب السجل'}</button>
    </fieldset>
    {error && <p role="alert" className="text-red-600 dark:text-red-300">{error}</p>}
    {report && <>
      <div className="flex flex-wrap gap-2 items-center">
        <button type="button" className="rounded-lg px-3 py-2 border border-border aria-pressed:bg-indigo-700 aria-pressed:text-white"
          aria-pressed={attemptsOnly} onClick={()=>{setAttemptsOnly(!attemptsOnly);if(['attempt','attendance','absent','missing','exception'].includes(kind)) setKind('');setStatus('')}}>
          {attemptsOnly?'عرض السجل الكامل':'محاولات الإرسال'} · {attempts.length}
        </button>
        <span>حفظ مؤكّد {attempts.filter(e=>e.status==='recorded').length}</span>
        <span>فشل أو توقّف {attempts.filter(e=>e.status==='failed'||e.status==='blocked').length}</span>
        <span>وصول غير مؤكّد {attempts.filter(e=>e.status==='uncertain').length}</span>
        {attempts.some(e=>e.status==='acknowledged') && <span>ردّ إيجابي فقط {attempts.filter(e=>e.status==='acknowledged').length}</span>}
      </div>
      <p className="text-xs text-muted-foreground">تُعرض المحاولات حسب يوم الإرسال. تأكيد الحفظ لا يعني الموافقة. قد يتأخر بلاغ الجهاز حتى عودة الاتصال.</p>
      <p>الجدول الحالي · {report.schedule || 'غير محدد'} · قد يختلف عن جدول الفترة السابقة.</p>
      <p className="text-muted-foreground">تشمل النتائج الطلبات المقدّمة أو المتداخلة مع الفترة. غياب سجل البصمة وحده لا يثبت الغياب.</p>
      <p role="status" className="font-bold">{rows.length ? 'النتائج المطابقة · '+rows.length : 'لا توجد نتائج مطابقة لهذه الخيارات.'}</p>
      <ul className="space-y-2">{rows.map((item,i)=><AuditEntry key={i} item={item}/>)}</ul>
    </>}
  </section>;
}
