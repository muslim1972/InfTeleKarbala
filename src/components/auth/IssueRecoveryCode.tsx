import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '../../lib/supabase';

type Props = { employee: string; name: string; request?: string; close?: () => void; refresh?: () => Promise<void> };
const feedback: Record<string,string> = {
  missing:'لم يصل طلب إصدار جديد. اطلب من الموظف استخدام «نسيت كلمة المرور» من شاشة الدخول.',
  routed:'الطلب موجّه إلى مسؤول آخر وفق التبعية الإدارية الحالية.',
  replaced:'هذا الإشعار قديم. افتح أحدث طلب لهذا الموظف.',
  expired:'انتهت المهلة. على الموظف تقديم طلب جديد من شاشة الدخول.',
  protected:'الحساب غير متاح للاسترداد حالياً. راجع حالة الحساب مع إدارة النظام.',
  changed:'تغيّرت كلمة المرور بعد تقديم الطلب. يلزم طلب جديد عند الحاجة.',
  issued:'صدرت كلمة مؤقتة بالفعل. لا يمكن عرضها أو إصدار أخرى من هذا الطلب.',
};

export function IssueRecoveryCode({ employee, name, request, close, refresh }: Props) {
  const [open,setOpen] = useState(!!close);
  const [busy,setBusy] = useState(false);
  const [state,setState] = useState('');
  const [message,setMessage] = useState('');
  const [code,setCode] = useState('');
  const [id,setId] = useState(request);
  const [person,setPerson] = useState(name);
  const [verified,setVerified] = useState(false);
  const [expires,setExpires] = useState('');
  const dismiss = () => { setCode(''); setOpen(false); setVerified(false); setState(''); setMessage(''); close?.(); };

  useEffect(() => {
    if (!open) return;
    let live = true;
    void (async () => {
      try {
        const {data,error}=await supabase.rpc('staff_recovery_status',{p_employee:employee,p_request:request ?? null});
        if (error || !data) throw error;
        if (!live) return;
        setId(data.request); setState(data.state); setPerson(data.name || name);
        setExpires(data.expires || '');
      } catch { if (live) setMessage('تعذّر تحميل حالة الطلب. تحقق من الاتصال وأعد فتحه.'); }
    })();
    return () => { live=false; };
  },[open,employee,request,name]);

  useEffect(() => {
    if (!code) return;
    const clear = () => { setCode(''); setMessage('أُخفيت الكلمة لحمايتها. إذا نسختها، أكمل تسليمها قبل انتهاء المهلة.'); };
    const hide = () => { if (document.hidden) clear(); };
    const timer = window.setTimeout(clear,90000);
    document.addEventListener('visibilitychange',hide);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange',hide); };
  },[code]);

  async function issue() {
    if (!id || !verified || busy || state!=='ready') return;
    setBusy(true);
    try {
      const {data,error}=await supabase.rpc('issue_staff_code',{p_employee:employee,p_request:id,p_identity_confirmed:true});
      if (error) throw error;
      if (!data) {
        const status=await supabase.rpc('staff_recovery_status',{p_employee:employee,p_request:id});
        if (status.error || !status.data) throw status.error;
        setState(status.data.state); setExpires(status.data.expires || '');
        setMessage('تعذّر الإصدار من هذا الطلب.'); return;
      }
      setCode(data); setState('issued'); setMessage('');
    } catch { setState('unknown'); setMessage('تعذّر تأكيد الإصدار. أعد فتح الطلب للتحقق من حالته.'); }
    finally { setBusy(false); }
  }

  async function finish() {
    setBusy(true);
    try {
      const {data,error}=await supabase.rpc('finish_staff_delivery',{p_request:id});
      if (error || !data) throw error;
      dismiss();
      await refresh?.();
    } catch { setMessage('تعذّر تأكيد إغلاق الإشعار. لم يُصدر رمز آخر.'); }
    finally { setBusy(false); }
  }

  if (!open) return <button type="button" className="rounded-xl bg-emerald-700 text-white text-sm px-3 py-2" onClick={()=>setOpen(true)}>توليد كلمة مرور مؤقتة</button>;
  return createPortal(
    <div dir="rtl" className="fixed inset-0 z-[120000] bg-black/60 grid place-items-center p-4">
      <section role="dialog" aria-modal="true" aria-label="استرداد كلمة المرور" className="rounded-2xl bg-white text-slate-900 p-5 w-full max-w-sm max-h-[90dvh] overflow-y-auto space-y-4 text-center shadow-xl">
        <h3 className="font-bold">استرداد كلمة المرور · {person}</h3>
        {!state && !message && <p>جارٍ التحقق من الطلب…</p>}
        {state==='ready' && <>
          <p>عند التوليد تتوقف كلمة المرور القديمة وتُنهى الجلسات. سلّم الكلمة المؤقتة للموظف مباشرة خلال 15 دقيقة. يتولى صاحب الحساب وحده إعداد المصادقة على هاتفه.</p>
          <label className="flex items-center gap-2 text-right text-sm"><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)}/>تحققت من هويته شخصياً أو باتصال مستقل موثوق.</label>
          <button type="button" disabled={!verified || busy} className="w-full rounded-xl bg-emerald-700 text-white p-3 disabled:opacity-50" onClick={issue}>{busy?'جارٍ التوليد…':'توليد كلمة مرور مؤقتة'}</button>
        </>}
        {code ? <>
          <p>صالحة لمرة واحدة خلال 15 دقيقة. انسخها قبل مغادرة الشاشة أو مرور 90 ثانية.</p>
          <div className="flex gap-2 items-center">
            <input readOnly aria-label="كلمة المرور المؤقتة" dir="ltr" value={code} onFocus={e=>e.target.select()} className="min-w-0 flex-1 font-mono text-[10px] sm:text-xs bg-slate-100 p-2 rounded-xl"/>
            <button type="button" className="text-emerald-800 font-bold p-2" onClick={async ()=>{
              try { await navigator.clipboard.writeText(code); setMessage('تم النسخ. امسح الحافظة بعد التسليم.'); }
              catch { setMessage('اضغط على الحقل لتحديد الكلمة وانسخها يدوياً.'); }
            }}>نسخ</button>
          </div>
        </> : feedback[state] && <p>{feedback[state]} {state==='issued' && expires && 'تنتهي الساعة '+new Date(expires).toLocaleTimeString('ar-IQ',{timeZone:'Asia/Baghdad'})+' بتوقيت بغداد.'}</p>}
        {message && <p role="status" className="text-sm font-bold">{message}</p>}
        {state==='issued' && <button type="button" disabled={busy} className="w-full bg-emerald-700 text-white p-3 rounded-xl" onClick={finish}>تم إجراء اللازم</button>}
        <button type="button" disabled={busy} className="block w-full bg-slate-100 p-2 rounded-xl" onClick={dismiss}>إغلاق</button>
      </section>
    </div>, document.body
  );
}

