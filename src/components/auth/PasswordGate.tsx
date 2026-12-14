import { useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import { validateStrongPassword } from '../../utils/passwordPolicy';

type Props = {
  recovery?: boolean;
  change: (value: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
};

export function PasswordGate({ change, logout, recovery }: Props) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { valid, checks, reason } = validateStrongPassword(password);
  const ready = valid && password === confirm && !busy;
  return <main dir="rtl" className="min-h-dvh grid place-items-center bg-slate-950 p-4 text-white">
    <form className="w-full max-w-md space-y-5 rounded-3xl bg-slate-900 p-6 shadow-xl border border-white/10"
      onSubmit={async e => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        try {
          const result = await change(password);
          if (!result.success) setError(result.error || 'تعذر حفظ كلمة المرور');
          else if (!recovery) window.location.reload();
        } finally { setBusy(false); }
      }}>
      <LockKeyhole className="text-emerald-400" size={32}/>
      <h1 className="text-xl font-bold">تغيير كلمة المرور مطلوب</h1>
      <p className="text-sm text-slate-300">{recovery ? "أنت تستخدم كلمة مرور مؤقتة صالحة لمدة 15 دقيقة من إصدارها. أدخل كلمة مرور جديدة وأكدها لإكمال تسجيل الدخول." : "كلمة المرور الحالية لا تستوفي الشروط. بعد الحفظ ستنتهي جلساتك. سجّل دخولك مجدداً بالكلمة الجديدة."}</p>
      {['كلمة المرور الجديدة','تأكيد كلمة المرور'].map((label,i) =>
        <label key={label} className="block text-sm">{label}
          <input maxLength={64} required type="password" dir="ltr" autoComplete="new-password" disabled={busy}
            className="mt-2 block w-full rounded-xl bg-slate-800 border border-slate-600 p-3 focus:border-emerald-400"
            value={i ? confirm : password} onChange={e => {
              setError('');
              (i ? setConfirm : setPassword)(e.target.value);
            }}/>
        </label>)}
      <ul className="grid gap-2 text-sm" aria-live="polite">
        {Object.entries({minLength:'8 مراتب على الأقل', hasLetter:'حرف إنكليزي', hasDigit:'رقم من 0 إلى 9', hasSymbol:'رمز من المجموعة التالية'}).map(([k,label]) => {
          const ok = checks[k as keyof typeof checks];
          return <li key={k} className={ok ? 'text-emerald-300' : 'text-slate-300'}>
            {ok ? '✓' : '○'} {label} {k === 'hasSymbol' && <bdi dir="ltr">~ ! @ # $ % ^ & *</bdi>}
          </li>;
        })}
      </ul>
      <p role="alert" className="text-amber-300 text-sm">{error || (password && !valid ? reason : confirm && password !== confirm ? 'الكلمتان غير متطابقتين' : '')}</p>
      <button disabled={!ready} className="w-full rounded-xl py-3 bg-emerald-700 disabled:opacity-50">{busy ? 'جارٍ الحفظ…' : recovery ? 'تسجيل الدخول' : 'حفظ وتسجيل الخروج'}</button>
      <button type="button" disabled={busy} className="w-full text-sm" onClick={logout}>{recovery ? "إلغاء والعودة للدخول" : "تسجيل الخروج دون تغيير"}</button>
    </form>
  </main>;
}
