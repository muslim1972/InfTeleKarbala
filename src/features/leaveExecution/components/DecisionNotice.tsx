import React from 'react';
import { Info } from 'lucide-react';
import type { DecisionState } from '../services/decisionStateService';

const text = (s: DecisionState): string | null => {
  if (s.month_closed) return `تم اعتماده لإغلاق تقرير شهر ${s.month_closed}`;
  if (s.started && !s.can_reject) return 'حلّ موعد الطلب دون قرار فنفّذه الموظف. المتاح الآن الموافقة فقط.';
  if (s.short_notice) return 'وصل الطلب قبل موعده بأقل من 30 دقيقة أو بعد موعده. يبقى الرفض متاحاً حتى نهاية الشهر، وبعد التنفيذ يُبلَّغ به مشرف البصمة.';
  return s.can_reject ? 'إن حلّ موعد الطلب دون قرار نفّذه الموظف، وبقيت لك الموافقة فقط.' : null;
};

/** سبب تعطيل أزرار القرار، أو ما سيحدث إن لم يُتخذ قرار */
export const DecisionNotice: React.FC<{ state: DecisionState | null }> = ({ state }) => {
  const message = state && text(state);
  if (!message) return null;
  return (
    <p role="status" className={`flex items-start gap-2 rounded-xl border p-2.5 text-xs font-bold leading-relaxed ${state.can_reject && !state.short_notice
      ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 text-slate-600 dark:text-slate-300'
      : 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300'}`}>
      <Info size={15} className="shrink-0 mt-0.5" /><span>{message}</span>
    </p>
  );
};
