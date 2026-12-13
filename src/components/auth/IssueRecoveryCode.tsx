import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';

type Props = { employee: string; name: string; request?: string; close?: () => void };
export function IssueRecoveryCode({ employee, name, request, close }: Props) {
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const dismiss = () => { setCode(''); close?.(); };
  useEffect(() => {
    if (!code) return;
    const timer = window.setTimeout(() => setCode(''), 90000);
    const hide = () => { if (document.hidden) setCode(''); };
    document.addEventListener('visibilitychange', hide);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', hide); };
  }, [code]);

  async function issue() {
    if (!window.confirm('هل تحققت من هوية ' + name + ' شخصياً أو باتصال مستقل موثوق؟ لا تعتمد على إجابة الهاتف المفقود. سيصدر رمز واحد لمدة 15 دقيقة.')) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('issue_staff_code', {
        p_employee: employee, p_request: request ?? null, p_identity_confirmed: true,
      });
      if (error) throw error;
      if (!data) {
        toast.error('لا يوجد طلب قابل للإصدار لك. تحقق من الطلب وصلاحياتك أو من إصدار رمز سابق.');
        return;
      }
      setCode(data);
    } catch { toast.error('تعذر تأكيد الإصدار. تحقق من الاتصال والمصادقة الثنائية.'); }
    finally { setBusy(false); }
  }

  const action = <button type="button" disabled={busy || !!code} onClick={issue}
    className="rounded-xl bg-emerald-700 text-white text-sm px-3 py-2 disabled:opacity-50">
    {busy ? 'جارٍ التحقق…' : 'توليد رمز مؤقت'}
  </button>;
  if (!close && !code) return action;
  return createPortal(
    <div dir="rtl" className="fixed inset-0 z-[120000] bg-black/60 grid place-items-center p-4">
      <section role="dialog" aria-modal="true" aria-label="استرداد كلمة المرور" className="rounded-2xl bg-white text-slate-900 p-5 w-full max-w-sm space-y-4 text-center shadow-xl">
        <h3 className="font-bold">استرداد كلمة المرور · {name}</h3>
        {code ? <>
          <p>أبلغ الموظف شخصياً بهذا الرمز. يستخدم مرة واحدة خلال 15 دقيقة من الإصدار. سيختفي من هنا بعد 90 ثانية أو عند مغادرة الشاشة.</p>
          <code dir="ltr" className="block select-all break-all text-lg bg-slate-100 p-2 rounded-xl">{code}</code>
          <button type="button" className="text-emerald-800 font-bold" onClick={async () => {
            try { await navigator.clipboard.writeText(code); toast.success('تم النسخ. امسح الحافظة بعد التسليم.'); }
            catch { toast.error('حدد الرمز وانسخه يدوياً.'); }
          }}>نسخ الرمز</button>
        </> : <><p>يلزم طلب قائم موجّه لك والتحقق من هوية الموظف قبل الإصدار. للحسابات الإدارية راجع إشعار الإحالة.</p>{action}</>}
        <button type="button" disabled={busy} className="block w-full bg-slate-100 p-2 rounded-xl" onClick={dismiss}>إغلاق</button>
      </section>
    </div>, document.body
  );
}

