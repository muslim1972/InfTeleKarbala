import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Toaster } from 'react-hot-toast';
import { ShieldAlert } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { MfaSettingsCard } from '../features/MfaSettingsCard';

export function SupervisorMfaNotice({ proceed, logout, finish }: { proceed?: () => void; logout: () => Promise<void>; finish: () => Promise<void> }) {
  const { theme } = useTheme();
  const [reason, setReason] = useState('');
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('my_enrollment_reason');
        if (active && !error && typeof data === 'string') setReason(data);
      } catch { /* The enrollment gate remains enforced even without a label. */ }
    })();
    return () => { active = false; };
  }, []);
  return <main dir="rtl" className="min-h-dvh bg-slate-950 flex items-center justify-center p-3 sm:p-6">
    <Toaster position="top-center" />
    <section aria-labelledby="security-heading" className={'w-full max-w-lg rounded-3xl p-4 sm:p-7 space-y-5 ' +
      (theme === 'light' ? 'bg-white text-slate-900' : 'bg-slate-900 text-white')}>
      <div className="flex items-center gap-3">
        <ShieldAlert className="text-amber-500 shrink-0" size={30}/>
        <h1 className="text-xl font-bold" id="security-heading">فعّل المصادقة الثنائية لحسابك الإشرافي</h1>
      </div>
      {reason && <p className="font-bold text-sm">سبب طلب التفعيل — {reason}</p>}
      <p role="alert" className="text-sm leading-7">{proceed
        ? 'تنتهي المهلة بنهاية يوم 27/12/2026 بتوقيت بغداد. اعتباراً من 28/12/2026 يتوقف دخولك إلى التطبيق حتى تفعّل المصادقة الثنائية.'
        : 'يجب تفعيل المصادقة الثنائية قبل الدخول. ثبّت Google Authenticator على هاتفك أولاً، ثم اضغط «تفعيل المصادقة الثنائية الآن».'} بعد التفعيل ستنتهي هذه الجلسة. سجّل الدخول مجدداً بكلمة المرور ورمز المصادقة.</p>
      <MfaSettingsCard isPrivilegedAdmin onVerified={finish}/>
      <div className="flex items-center justify-between gap-3 text-sm font-bold">
        {proceed && <button type="button" className="p-3 underline" onClick={proceed}>المتابعة مؤقتاً</button>}
        <button type="button" className="p-3" onClick={logout}>تسجيل الخروج</button>
      </div>
    </section>
  </main>;
}
