import React, { useState } from 'react';
import { Loader2, UserPlus } from 'lucide-react';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import { returnForSubstitute } from '../services/regularLeaveService';

interface Props {
  requestId: string;
  disabled: boolean;
  hint?: string | null;
  onReturned: () => void;
  onError: (message: string) => void;
}

/** القرار الثالث للمدير: الطلب بلا بديل يعود إلى صاحبه ليحدده. الظهور والتعطيل من حالة القرار (D279)، والخادم يعيد الفحص عند التنفيذ. */
export const ReturnForSubstituteButton: React.FC<Props> = ({ requestId, disabled, hint, onReturned, onError }) => {
  const [busy, setBusy] = useState(false);

  const act = async () => {
    setBusy(true);
    try {
      await returnForSubstitute(requestId);
      onReturned();
    } catch (e) {
      onError(formatArabicErrorMessage(e, 'تعذرت إعادة الطلب'));
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1.5">
      {hint && <p className="text-xs font-bold text-amber-700 dark:text-amber-300">{hint}</p>}
      <button type="button" disabled={disabled || busy} onClick={() => void act()}
        className="w-full py-2.5 bg-amber-50 hover:bg-amber-100 dark:bg-amber-900/20 dark:hover:bg-amber-900/30 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 font-bold rounded-xl transition flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
        {busy ? <Loader2 size={17} className="animate-spin" /> : <UserPlus size={17} />}إعادة لتحديد بديل
      </button>
    </div>
  );
};
