import React, { useEffect, useState } from 'react';
import { Loader2, UserPlus } from 'lucide-react';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import { canReturnForSubstitute, returnForSubstitute } from '../services/regularLeaveService';

interface Props {
  requestId: string;
  disabled: boolean;
  onReturned: () => void;
  onError: (message: string) => void;
}

/** القرار الثالث للمدير: الطلب بلا بديل يعود إلى صاحبه ليحدده. الخادم يقرر ظهور الزر ويعيد الفحص عند التنفيذ. */
export const ReturnForSubstituteButton: React.FC<Props> = ({ requestId, disabled, onReturned, onError }) => {
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void canReturnForSubstitute(requestId).then(ok => { if (alive) setAllowed(ok); });
    return () => { alive = false; };
  }, [requestId]);

  if (!allowed) return null;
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
      <p className="text-xs font-bold text-amber-700 dark:text-amber-300">لم يُحدد موظف بديل لهذا الطلب.</p>
      <button type="button" disabled={disabled || busy} onClick={() => void act()}
        className="w-full py-2.5 bg-amber-50 hover:bg-amber-100 dark:bg-amber-900/20 dark:hover:bg-amber-900/30 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 font-bold rounded-xl transition flex items-center justify-center gap-2 disabled:opacity-50">
        {busy ? <Loader2 size={17} className="animate-spin" /> : <UserPlus size={17} />}إعادة لتحديد بديل
      </button>
    </div>
  );
};
