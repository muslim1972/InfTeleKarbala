import React, { useState } from 'react';
import { DoorOpen, Loader2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { releaseRosterExit } from '../services/rosterTimeOffService';

/** لمدير القسم وبديله: السماح لمناوب بالمغادرة قبل حضور بديله، بسبب مكتوب. الخادم يتحقق من الصفة. */
export const ExitReleaseCard: React.FC<{ requestId?: string; onDone: () => void }> = ({ requestId, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (!requestId) return null;

  const release = async () => {
    setBusy(true);
    try {
      const result = await releaseRosterExit(requestId, reason.trim());
      if (result.success) toast.success(result.message || 'سُمح بالمغادرة');
      else toast.error(result.message || 'تعذر السماح بالمغادرة');
      if (result.success) onDone();
    } catch (e: any) {
      toast.error(e?.message || 'تعذر السماح بالمغادرة');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 pt-2 border-t border-amber-200 dark:border-amber-800/50 space-y-2">
      <input
        type="text"
        maxLength={256}
        value={reason}
        onChange={e => setReason(e.target.value)}
        aria-label="سبب السماح بالمغادرة"
        placeholder="سبب السماح بالمغادرة (إلزامي)"
        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs"
      />
      <button
        type="button"
        disabled={busy || reason.trim().length < 3}
        onClick={release}
        className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <DoorOpen className="w-4 h-4" />}
        السماح بالمغادرة دون انتظار البديل
      </button>
    </div>
  );
};
