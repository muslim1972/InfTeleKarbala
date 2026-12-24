import React from 'react';
import { CalendarClock, Edit2, Undo2 } from 'lucide-react';
import { formatDate } from '../../../utils/formatDate';
import { SHIFT_LABELS, daysText } from '../policy/regularLeavePolicy';
import type { ActiveRegularLeave } from '../services/regularLeaveService';

const stage = (r: ActiveRegularLeave) => {
  if (r.cancellation_status === 'pending') return 'طلب الإلغاء بانتظار مدير القسم';
  if (r.status === 'approved') return 'معتمدة';
  return r.substitute_id && r.substitute_status === 'pending' ? 'بانتظار موافقة البديل' : 'بانتظار مدير القسم أو بديله';
};

interface Props {
  leave: ActiveRegularLeave;
  today: string;
  busy: boolean;
  onEdit: () => void;
  onWithdraw: () => void;
}

export const ActiveLeaveCard: React.FC<Props> = ({ leave, today, busy, onEdit, onWithdraw }) => {
  const pending = leave.status === 'pending';
  const cancelable = pending || (leave.cancellation_status !== 'pending' && leave.start_date > today);
  return (
    <div className="p-3.5 rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/60 dark:bg-indigo-950/30 flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2">
          <CalendarClock size={15} className="text-indigo-500 shrink-0" />
          {leave.leave_shifts
            ? <>{formatDate(leave.start_date)} — {leave.leave_shifts.map(k => SHIFT_LABELS[k]).join(' + ')}</>
            : <>من {formatDate(leave.start_date)} إلى {formatDate(leave.end_date)}</>}
          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">({daysText(leave.days_count)})</span>
        </p>
        <p className={`text-xs font-bold mt-1 ${leave.status === 'approved' && leave.cancellation_status !== 'pending' ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>{stage(leave)}</p>
      </div>
      <div className="flex gap-2">
        {pending && (
          <button type="button" disabled={busy} onClick={onEdit}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-xl text-xs font-bold transition disabled:opacity-50">
            <Edit2 size={14} />تعديل
          </button>
        )}
        {cancelable && (
          <button type="button" disabled={busy} onClick={onWithdraw}
            className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-300 border border-red-200 dark:border-red-800/50 px-3.5 py-2 rounded-xl text-xs font-bold transition disabled:opacity-50">
            <Undo2 size={14} />{pending ? 'سحب الطلب' : 'طلب إلغاء'}
          </button>
        )}
      </div>
    </div>
  );
};
