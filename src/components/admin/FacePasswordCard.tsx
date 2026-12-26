import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { validateStrongPassword } from '../../utils/passwordPolicy';

type Area = { governorate: string; set: boolean; changed_at: string | null; changed_by: string | null; ready: string | null; waiting: boolean };
type Status = { areas: Area[]; requests: { id: string; governorate: string; name: string; at: string }[] };

const areaName = (id: string) => ({ karbala: 'كربلاء', babil: 'بابل' } as Record<string, string>)[id] || id;
const reasons: Record<string, string> = {
  password: 'كلمة المرور القديمة غير صحيحة.',
  wait: 'محاولات أو طلبات كثيرة. انتظر قليلاً ثم أعد المحاولة.',
  same: 'الكلمة الجديدة هي نفسها الحالية. اختر غيرها.',
  weak: 'المطلوب 8 مراتب على الأقل، فيها حرف إنكليزي ورقم ورمز من ~ ! @ # $ % ^ & *',
  nobody: 'لا يوجد حساب مفعّل عند الطرف الآخر ليستلم الطلب.',
  issued: 'وُلّدت كلمة جديدة لهذا الطلب بالفعل.',
  gone: 'انتهى هذا الطلب أو استُبدل بأحدث منه.',
};
const primary = 'rounded-xl bg-emerald-700 text-white font-bold text-sm px-4 py-3 disabled:opacity-50';
const field = 'w-full rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-3 text-base';

async function issue(request: string) {
  const { data, error } = await supabase.rpc('face_password_issue', { p_request: request });
  if (error) { toast.error('تعذّر التوليد. تحقق من الاتصال وأعد المحاولة.'); return false; }
  if (!data.ok) { toast.error(reasons[data.reason]); return data.reason !== 'wait'; }
  toast.success('وُلّدت كلمة جديدة وأصبحت سارية، ووصلت إلى صاحب الطلب.');
  return true;
}

function OpenCode({ request, close }: { request: string; close: () => void }) {
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void supabase.rpc('face_password_open', { p_request: request }).then(({ data, error }) => {
      if (!live) return;
      if (error) setMessage('تعذّر فتح الكلمة. تحقق من الاتصال وأعد المحاولة.');
      else if (!data.ok) setMessage('فُتحت هذه الكلمة سابقاً أو انتهت مدتها أو تغيّرت بعدها.');
      else setCode(data.code);
    });
    return () => { live = false; };
  }, [request]);
  async function done() {
    setBusy(true);
    const { error } = await supabase.rpc('face_password_open', { p_request: request, p_done: true });
    setBusy(false);
    if (error) setMessage('تعذّر الإغلاق. الكلمة ما زالت محفوظة، أعد المحاولة.');
    else close();
  }
  return createPortal(
    <div dir="rtl" className="fixed inset-0 z-[120000] bg-black/60 grid place-items-center p-4">
      <section role="dialog" aria-modal="true" aria-label="كلمة مرور تسجيل الوجه" className="rounded-2xl bg-white text-slate-900 p-5 w-full max-w-sm space-y-4 text-center shadow-xl">
        <h3 className="font-bold">كلمة مرور تسجيل الوجه الجديدة</h3>
        {!code && !message && <Loader2 className="w-6 h-6 animate-spin mx-auto" />}
        {code && <>
          <p className="text-sm">هذه هي الكلمة السارية الآن، ولا يلزم تبديلها. احفظها قبل الإغلاق، فلن تظهر ثانية.</p>
          <input readOnly aria-label="كلمة المرور الجديدة" dir="ltr" value={code} onFocus={e => e.target.select()}
            className="w-full text-center font-mono text-xl bg-slate-100 p-3 rounded-xl" />
          <button type="button" disabled={busy} className={`w-full ${primary}`} onClick={done}>حفظتها، أغلق</button>
        </>}
        {message && <p role="status" className="text-sm font-bold">{message}</p>}
        <button type="button" className="block w-full bg-slate-100 p-2 rounded-xl" onClick={close}>{code ? 'لاحقاً' : 'إغلاق'}</button>
      </section>
    </div>, document.body);
}

/** زر الإشعار: توليد للطرف الآخر، أو فتح الكلمة لصاحب الطلب. */
export function FacePasswordNotice({ request, step, refresh }: { request: string; step: string; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  if (step === 'open') return <>
    <button type="button" className={`mt-2 w-full ${primary}`} onClick={() => setOpen(true)}>عرض كلمة المرور الجديدة</button>
    {open && <OpenCode request={request} close={() => { setOpen(false); void refresh(); }} />}
  </>;
  return <button type="button" disabled={busy} className={`mt-2 w-full ${primary}`} onClick={async () => {
    setBusy(true);
    try { if (await issue(request)) await refresh(); } finally { setBusy(false); }
  }}>{busy ? 'جارٍ التوليد…' : 'توليد كلمة مرور جديدة'}</button>;
}

/** بطاقة المشرف العام والمطور في تبويبة المشرفين. */
export function FacePasswordCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState('');
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [opened, setOpened] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('face_password_status');
    setFailed(Boolean(error));
    if (data) setStatus(data);
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (failed) return <button type="button" className="p-4 text-sm font-bold" onClick={() => void load()}>تعذّر التحميل. انقر لإعادة المحاولة.</button>;
  if (!status) return <Loader2 className="w-6 h-6 animate-spin mx-auto my-6" />;
  const area = status.areas.find(a => a.governorate === chosen) || status.areas[0];
  if (!area) return <p className="p-4 text-sm">هذه الكلمة من صلاحيات المطور والمشرف العام فقط.</p>;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const strong = validateStrongPassword(next);
    if (!strong.valid) return setMessage(strong.reason || reasons.weak);
    if (next.trim() !== again.trim()) return setMessage('الكلمة الجديدة وتأكيدها غير متطابقين.');
    setBusy(true); setMessage('');
    const { data, error } = await supabase.rpc('face_password_change', { p_governorate: area.governorate, p_old: old, p_new: next });
    setBusy(false);
    if (error) return setMessage('تعذّر الحفظ. تحقق من الاتصال وأعد المحاولة.');
    if (!data.ok) return setMessage(reasons[data.reason]);
    setOld(''); setNext(''); setAgain('');
    toast.success(`تغيّرت كلمة مرور تسجيل الوجه في ${areaName(area.governorate)}`);
    void load();
  }
  async function forgot() {
    setBusy(true); setMessage('');
    const { data, error } = await supabase.rpc('face_password_forgot', { p_governorate: area.governorate });
    setBusy(false);
    if (error) return setMessage('تعذّر إرسال الطلب. تحقق من الاتصال وأعد المحاولة.');
    setMessage(data.ok ? 'أُرسل الطلب. تصلك الكلمة الجديدة في الإشعارات بعد توليدها.' : reasons[data.reason]);
    void load();
  }

  return (
    <div dir="rtl" className="space-y-4 max-w-md mx-auto text-slate-800 dark:text-slate-100">
      <p className="text-sm">يدخلها المسؤول على هاتف الموظف عند تسجيل وجهه أو تجديده. لكل محافظة كلمتها.</p>
      {status.requests.map(r => (
        <div key={r.id} className="rounded-xl border border-amber-400 p-3 text-sm space-y-2">
          <p>{r.name} نسي كلمة محافظة {areaName(r.governorate)}. التوليد يوقف الكلمة السابقة ويرسل الجديدة إليه.</p>
          <button type="button" disabled={busy} className={`w-full ${primary}`} onClick={async () => {
            setBusy(true);
            try { if (await issue(r.id)) await load(); } finally { setBusy(false); }
          }}>توليد كلمة مرور جديدة</button>
        </div>
      ))}
      {status.areas.length > 1 && (
        <label className="block text-sm font-bold">المحافظة
          <select className={`${field} mt-1`} value={area.governorate} onChange={e => { setChosen(e.target.value); setMessage(''); setOld(''); }}>
            {status.areas.map(a => <option key={a.governorate} value={a.governorate}>{areaName(a.governorate)}</option>)}
          </select>
        </label>
      )}
      {area.changed_at && <p className="text-xs">آخر تغيير: {new Date(area.changed_at).toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad', dateStyle: 'medium', timeStyle: 'short' })}{area.changed_by && `، ${area.changed_by}`}</p>}
      {area.ready && <button type="button" className={`w-full ${primary}`} onClick={() => setOpened(area.ready!)}>وصلت كلمة جديدة بطلبك: عرضها</button>}
      <form onSubmit={save} className="space-y-3" autoComplete="off">
        {area.set && <input className={field} type={show ? 'text' : 'password'} dir="ltr" aria-label="كلمة المرور القديمة" placeholder="كلمة المرور القديمة"
          autoComplete="off" value={old} onChange={e => setOld(e.target.value)} />}
        <input className={field} type={show ? 'text' : 'password'} dir="ltr" aria-label="كلمة المرور الجديدة" placeholder="كلمة المرور الجديدة"
          autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} />
        <input className={field} type={show ? 'text' : 'password'} dir="ltr" aria-label="تأكيد كلمة المرور الجديدة" placeholder="تأكيد كلمة المرور الجديدة"
          autoComplete="new-password" value={again} onChange={e => setAgain(e.target.value)} />
        <button type="button" className="flex items-center gap-2 text-sm py-1" onClick={() => setShow(!show)}>
          {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}{show ? 'إخفاء الأحرف' : 'إظهار الأحرف'}
        </button>
        <p className="text-xs">8 مراتب على الأقل، فيها حرف إنكليزي ورقم ورمز، وحالة الأحرف محسوبة.</p>
        {message && <p role="status" className="text-sm font-bold">{message}</p>}
        <button type="submit" disabled={busy || !next || !again || (area.set && !old)} className={`w-full ${primary}`}>{busy ? 'جارٍ التنفيذ…' : 'حفظ الكلمة الجديدة'}</button>
      </form>
      {area.set && <button type="button" disabled={busy} className="w-full py-2 text-sm font-bold underline disabled:opacity-50" onClick={forgot}>نسيت كلمة المرور القديمة</button>}
      {area.waiting && <p className="text-xs text-center">طلبك السابق ما زال بانتظار التوليد.</p>}
      {opened && <OpenCode request={opened} close={() => { setOpened(''); void load(); }} />}
    </div>
  );
}
