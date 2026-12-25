import React from 'react';
import { Check, CheckCircle, UserPlus, X } from 'lucide-react';

const off = 'flex-1 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1 bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700 cursor-not-allowed';

/** بطاقة المدير بعد إغلاق الشهر: القرارات الثلاثة معطلة، ويبقى الاطلاع */
export const MonthClosedCard: React.FC<{ onAcknowledge: () => void }> = ({ onAcknowledge }) => (
  <div className="mt-2 space-y-2">
    <div className="flex gap-1.5">
      <button type="button" disabled className={off}><Check size={13} />موافق</button>
      <button type="button" disabled className={off}><X size={13} />رفض</button>
      <button type="button" disabled className={off}><UserPlus size={13} />تحديد بديل</button>
    </div>
    <button type="button" onClick={onAcknowledge}
      className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5">
      <CheckCircle size={14} />اطلعت
    </button>
  </div>
);
