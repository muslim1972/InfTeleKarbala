import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { baghdadToday } from '../hooks/useRosterTimeOffForm';
import { fetchRosterContext, type RosterContext } from '../services/rosterTimeOffService';
import { MorningTimeOffForm } from './MorningTimeOffForm';
import { RosterTimeOffForm } from './RosterTimeOffForm';

/** موزّع واحد: الخادم يحدد نوع الدوام في طلب واحد، والفشل يُعرض ولا يُخمَّن. */
export const TimeOffRequestGate: React.FC<{ onSuccess?: () => void }> = ({ onSuccess }) => {
  const { user } = useAuth();
  const [context, setContext] = useState<RosterContext | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try { setContext(await fetchRosterContext(baghdadToday())); } catch { setFailed(true); }
  }, []);
  useEffect(() => { if (user?.id) void load(); }, [user?.id, load]);

  if (failed) {
    return (
      <div className="py-10 text-center space-y-3 text-sm font-bold text-slate-600 dark:text-slate-300">
        <p>تعذر تحديد نوع دوامك. تحقق من الاتصال.</p>
        <button type="button" onClick={load} className="px-5 py-2 rounded-xl bg-indigo-600 text-white text-xs">إعادة المحاولة</button>
      </div>
    );
  }
  if (!context) {
    return <div className="py-10 flex items-center justify-center gap-2 text-xs font-bold text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />جارٍ تحميل نموذج الإجازة الزمنية...</div>;
  }
  return context.is_roster && !context.is_director
    ? <RosterTimeOffForm initial={context} onSuccess={onSuccess} />
    : <MorningTimeOffForm onSuccess={onSuccess} />;
};
