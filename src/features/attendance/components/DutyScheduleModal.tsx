/**
 * DutyScheduleModal.tsx
 * نافذة «جدول الدوام» للموظف المناوب: عرض فقط، تُجلب بياناتها لحظة الفتح.
 * النواة المعمارية: FE-ATT-01
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CalendarClock, Coffee, Loader2, Moon, RefreshCw, Sun, Sunset, X } from 'lucide-react';
import { formatDate } from '../../../utils/formatDate';
import { fetchDutySchedule, type DutyScheduleView, type DutyShift } from '../services/dutyScheduleService';

interface DutyScheduleModalProps {
  employeeId: string;
  governorate?: string;
  onClose: () => void;
}

const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const SHIFTS: Record<DutyShift, { label: string; icon: typeof Sun; className: string }> = {
  morning: { label: 'صباحي', icon: Sun, className: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200' },
  evening: { label: 'مسائي', icon: Sunset, className: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-200' },
  night: { label: 'خفر', icon: Moon, className: 'bg-indigo-100 text-indigo-900 dark:bg-indigo-900/50 dark:text-indigo-200' },
};

type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; view: DutyScheduleView | null };

export default function DutyScheduleModal({ employeeId, governorate, onClose }: DutyScheduleModalProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const requestRef = useRef(0);
  const closeRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setState({ status: 'loading' });
    try {
      const view = await fetchDutySchedule(employeeId, governorate);
      if (request === requestRef.current) setState({ status: 'ready', view });
    } catch (error) {
      console.error('Duty schedule load failed:', error);
      if (request === requestRef.current) setState({ status: 'error' });
    }
  }, [employeeId, governorate]);

  useEffect(() => {
    void load();
    return () => { requestRef.current++; };
  }, [load]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const view = state.status === 'ready' ? state.view : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100001] flex items-center justify-center bg-slate-900/65 backdrop-blur-sm p-3 font-tajawal"
      dir="rtl"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="duty-schedule-title"
        className="w-full max-w-md max-h-[calc(100dvh-1.5rem)] flex flex-col bg-white dark:bg-slate-900 rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 bg-emerald-600 text-white flex items-center justify-between gap-2 shrink-0">
          <h2 id="duty-schedule-title" className="flex items-center gap-2 font-bold text-base">
            <CalendarClock className="w-5 h-5 shrink-0" aria-hidden="true" />
            جدول الدوام
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="w-10 h-10 flex items-center justify-center rounded-xl bg-white/15 hover:bg-white/25 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-3">
          {state.status === 'loading' && (
            <div className="h-64 flex items-center justify-center" role="status" aria-label="جاري جلب الجدول">
              <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
            </div>
          )}

          {state.status === 'error' && (
            <div className="h-64 flex flex-col items-center justify-center gap-3 text-center" role="alert">
              <p className="text-sm text-slate-700 dark:text-slate-200">تعذر جلب الجدول. تحقق من الاتصال ثم أعد المحاولة.</p>
              <button
                type="button"
                onClick={() => void load()}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                إعادة المحاولة
              </button>
            </div>
          )}

          {state.status === 'ready' && !view && (
            <p className="h-64 flex items-center justify-center text-center text-sm text-slate-700 dark:text-slate-200">
              لست ضمن المناوبين حالياً. دوامك صباحي.
            </p>
          )}

          {view && (
            <>
              {view.state !== 'active' && (
                <p className="mb-3 flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 px-3 py-2.5 text-xs leading-5">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                  {view.state === 'expired'
                    ? `انتهت مدة هذا الجدول في ${formatDate(view.validUntil)}. راجع مسؤولك لتجديده.`
                    : `يبدأ هذا الجدول في ${formatDate(view.validFrom)}.`}
                </p>
              )}

              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {view.days.map((day) => (
                  <li
                    key={day.dayOfWeek}
                    aria-current={day.isToday ? 'date' : undefined}
                    className={`flex items-center gap-3 px-2 py-2.5 min-h-[56px] ${day.isToday ? 'rounded-xl bg-emerald-50 dark:bg-emerald-950/40' : ''}`}
                  >
                    <div className="w-[76px] shrink-0">
                      <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{DAY_NAMES[day.dayOfWeek]}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {day.isToday ? 'اليوم' : formatDate(day.date)}
                      </p>
                    </div>
                    {day.shifts.length > 0 ? (
                      <>
                        <div className="flex-1 flex flex-wrap gap-1">
                          {day.shifts.map((shift) => {
                            const { label, icon: Icon, className } = SHIFTS[shift];
                            return (
                              <span key={shift} className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold ${className}`}>
                                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                                {label}
                              </span>
                            );
                          })}
                        </div>
                        {day.time && (
                          <p className="shrink-0 text-xs font-bold tabular-nums text-slate-700 dark:text-slate-200">
                            {day.time.start} إلى {day.time.end}
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                        <Coffee className="w-4 h-4" aria-hidden="true" />
                        استراحة
                      </p>
                    )}
                  </li>
                ))}
              </ul>

              {view.state === 'active' && view.validUntil && (
                <p className="pt-3 pb-1 text-center text-xs text-slate-500 dark:text-slate-400">
                  يسري هذا الجدول حتى {formatDate(view.validUntil)}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
