import { useEffect, useRef, useState } from 'react';
import { BellOff, BellRing, CheckCircle2, Loader2 } from 'lucide-react';
import { getPushState, requestNotificationPermission } from '../../services/notifications';
import { getPlatformInfo } from '../../features/attendance/utils/platformDetector';
import { isSnoozed, rememberIncomplete, snooze, stepsFor, viewFor, wasIncomplete, type PromptView } from './pushPromptPolicy';

const TEXT: Record<PromptView, { title: string; body: string; action?: string }> = {
  ask: { title: 'الإشعارات متوقفة على هذا الجهاز', body: 'فعّلها لتصلك الطلبات والقرارات والرسائل فور صدورها.', action: 'فعّل الإشعارات' },
  finish: { title: 'لم يكتمل تفعيل الإشعارات', body: 'منحت الإذن، وبقيت خطوة أخيرة حتى تصلك الإشعارات.', action: 'أكمل التفعيل' },
  blocked: { title: 'الإشعارات محظورة على هذا الجهاز', body: 'لا يستطيع التطبيق فتحها بنفسه. اسمح بها من الإعدادات:' },
  install: { title: 'أضف التطبيق لتصلك الإشعارات', body: 'الآيفون يرسل الإشعارات إلى التطبيقات المضافة إلى الشاشة الرئيسية فقط:' },
  done: { title: 'اكتمل تفعيل الإشعارات', body: 'ستصلك الطلبات والرسائل على هذا الجهاز.', action: 'حسناً' },
};

const environment = () => {
  const { isIOS, isAndroid } = getPlatformInfo();
  return {
    platform: isIOS ? 'ios' as const : isAndroid ? 'android' as const : 'desktop' as const,
    standalone: window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true,
  };
};

const currentView = (userId: string) => viewFor({
  permission: 'Notification' in window ? Notification.permission : null,
  incomplete: wasIncomplete(localStorage, userId),
  ...environment(),
});

/**
 * بطاقة لمن لم يكتمل اشتراكه (D281). تقع فوق منطقة البصمة، لذلك تُحسم قبل أول رسم ولا تظهر متأخرة:
 * ظهورها بعد تحميل الصفحة يزيح زر البصمة تحت إصبع الموظف. ما يُكتشف لاحقاً يُعرض عند الفتح التالي.
 */
export function EnablePushCard({ userId }: { userId: string }) {
  const [view, setView] = useState<PromptView | null>(() => {
    try { return !navigator.onLine || isSnoozed(localStorage, userId, Date.now()) ? null : currentView(userId); } catch { return null; }
  });
  const card = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number>(); // يثبت الارتفاع عند الاكتمال التلقائي فلا يتحرك زر البصمة
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    // بعد أن تنتهي المزامنة التلقائية عند الفتح
    const timer = window.setTimeout(async () => {
      const state = await getPushState();
      if (!navigator.onLine) return;
      try { rememberIncomplete(localStorage, userId, state === 'incomplete'); } catch { /* تخزين محظور */ }
      if (state !== 'active') return;
      setHeight(card.current?.offsetHeight);
      setView(v => (v === 'finish' ? 'done' : v));
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [userId]);

  if (!view) return null;
  const { title, body, action } = TEXT[view];
  const { platform, standalone } = environment();
  const steps = view === 'blocked' || view === 'install' ? stepsFor(view, platform, standalone) : [];

  const enable = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await requestNotificationPermission(userId);
      rememberIncomplete(localStorage, userId, !result.ok && Notification.permission === 'granted');
      if (result.ok) setView('done');
      else {
        const next = currentView(userId);
        setView(next ?? 'finish');
        if (next !== 'blocked') setError(result.reason || 'لم يكتمل التفعيل. أعد المحاولة');
      }
    } catch {
      setError('لم يكتمل التفعيل. أعد المحاولة');
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (view !== 'done') try { snooze(localStorage, userId, Date.now()); } catch { /* تخزين محظور */ }
    setView(null);
  };

  const done = view === 'done';
  const Icon = done ? CheckCircle2 : view === 'blocked' ? BellOff : BellRing;
  return (
    <section ref={card} dir="rtl" aria-label={title} data-push-card={view} style={{ minHeight: height }}
      className="mx-1 mb-3 rounded-2xl border border-blue-200 bg-white p-4 text-slate-900 shadow-sm dark:border-blue-400/25 dark:bg-slate-800 dark:text-white">
      <div className="flex items-start gap-3">
        <span className={`shrink-0 rounded-xl p-2.5 ${done ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300' : 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300'}`}>
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 grow">
          <h2 className="text-sm font-bold leading-6">{title}</h2>
          <p className="text-[13px] leading-6 text-slate-600 dark:text-slate-300">{body}</p>
        </div>
      </div>

      {steps.length > 0 && (
        <ol className="mt-2 list-inside list-decimal space-y-1 pr-[3.25rem] text-[13px] leading-6 text-slate-700 dark:text-slate-200">
          {steps.map(step => <li key={step}>{step}</li>)}
        </ol>
      )}
      {error && <p role="alert" className="mt-2 pr-[3.25rem] text-[13px] leading-6 text-red-700 dark:text-red-300">{error}</p>}
      <div className="mt-3 flex gap-2 pr-[3.25rem]">
        {action && (
          <button type="button" onClick={done ? close : enable} disabled={busy}
            className={`flex min-h-11 grow items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold text-white disabled:opacity-60 ${done ? 'bg-emerald-700' : 'bg-blue-700'}`}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? 'جارٍ التفعيل' : action}
          </button>
        )}
        {!done && (
          <button type="button" onClick={close} disabled={busy}
            className={`min-h-11 rounded-xl px-4 text-sm font-bold disabled:opacity-40 ${action ? 'text-slate-600 dark:text-slate-300' : 'border border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}>
            لاحقاً
          </button>
        )}
      </div>
    </section>
  );
}
