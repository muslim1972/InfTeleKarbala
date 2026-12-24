import React, { useEffect, useState } from 'react';
import { Calendar, Clock, CheckCircle2, XCircle, Hourglass, Ban, Sparkles, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';
import { formatDate } from '../../../utils/formatDate';
import { DateInput } from '../../../components/ui/DateInput';
import { useTimeOffHistory } from '../hooks/useTimeOffHistory';
import { formatMinutesToArabic } from '../policy/timeOffPolicy';

interface Props {
  userId: string | undefined;
  refreshSignal?: number;
}

const SUBTYPE_LABELS: Record<string, string> = {
  shift_start: 'بداية الدوام',
  mid_shift: 'وسط الدوام',
  shift_end: 'نهاية الدوام',
};

export const TimeOffHistory: React.FC<Props> = ({ userId, refreshSignal = 0 }) => {
  const { fromDate, setFromDate, toDate, setToDate, rows, loading, reload } = useTimeOffHistory(userId);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (refreshSignal > 0) reload();
  }, [refreshSignal, reload]);

  return (
    <div className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4 sm:p-5 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="flex items-center justify-between sm:justify-start gap-2 text-right w-full sm:w-auto"
        >
          <span className="flex items-center gap-2">
            <Calendar className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            <span className="text-sm sm:text-base font-extrabold text-slate-800 dark:text-slate-100">
              سجل الإجازات الزمنية
            </span>
            <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              {rows.length}
            </span>
          </span>
          {expanded ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
        </button>
        {expanded && (
          <button
            type="button"
            onClick={reload}
            disabled={loading}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث السجل</span>
          </button>
        )}
      </div>

      {expanded && (
        <div className="mt-4">

      {/* فلتر الفترة */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        <div>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1">من تاريخ</label>
          <DateInput value={fromDate} onChange={setFromDate} className="w-full" />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1">إلى تاريخ</label>
          <DateInput value={toDate} onChange={setToDate} className="w-full" />
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500">جارٍ تحميل السجل...</div>
      ) : rows.length === 0 ? (
        <div className="py-8 text-center text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-xl">
          لا توجد إجازات زمنية مسجلة ضمن هذه الفترة.
        </div>
      ) : (
        <div className="space-y-2.5">
          {rows.map(row => {
            const isCanceled = row.status === 'canceled' || row.cancellation_status === 'approved';
            const isRejected = row.status === 'rejected';
            const isApproved = row.status === 'approved' && !isCanceled;

            const badge = isCanceled
              ? { label: 'ملغاة', cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300', Icon: Ban }
              : isRejected
                ? { label: 'مرفوضة', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200', Icon: XCircle }
                : isApproved
                  ? { label: 'معتمدة', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200', Icon: CheckCircle2 }
                  : { label: 'قيد المراجعة', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200', Icon: Hourglass };

            const StatusIcon = badge.Icon;

            return (
              <div
                key={row.id}
                className="p-3 sm:p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-800/40 flex flex-col gap-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 dir-ltr">
                      {formatDate(row.start_date)}
                    </span>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                      {SUBTYPE_LABELS[row.time_off_subtype || ''] || 'زمنية'}
                    </span>
                    {row.adjusted_count > 0 && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-lg bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300">
                        <Sparkles className="w-3 h-3" />
                        معدَّل تلقائياً بالبصمة
                      </span>
                    )}
                  </div>
                  <span className={`inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${badge.cls}`}>
                    <StatusIcon className="w-3.5 h-3.5" />
                    {badge.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span className="dir-ltr font-bold">
                      {row.leave_start_time?.slice(0, 5) || '--:--'} – {row.leave_end_time?.slice(0, 5) || '--:--'}
                    </span>
                  </span>
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    المدة: {formatMinutesToArabic(row.time_duration_minutes || 0)}
                  </span>
                </div>

                {(isRejected || isApproved) && row.decider_name && (
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    {isRejected ? 'رُفض من قبل: ' : 'اعتُمد من قبل: '}
                    <span className="font-bold text-slate-800 dark:text-slate-200">{row.decider_name}</span>
                    {row.decider_position ? ` (${row.decider_position})` : ''}
                  </div>
                )}

                {isRejected && row.notes && (
                  <div className="text-[11px] text-rose-700 dark:text-rose-300 bg-rose-50/70 dark:bg-rose-950/30 rounded-lg px-2.5 py-1.5 font-semibold">
                    السبب: {row.notes}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
        </div>
      )}
    </div>
  );
};
