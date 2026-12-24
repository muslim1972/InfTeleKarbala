import React from 'react';
import { Check, Moon, Sun, Sunset } from 'lucide-react';
import { daysText, type LeaveShift, type LeaveShiftKey } from '../policy/regularLeavePolicy';

const ICONS = { m: Sun, e: Sunset, n: Moon };

/** اختيار شفت أو أكثر من يوم المناوبة. ما لم يُختر يبقى مطلوباً. */
export const ShiftPicker: React.FC<{ shifts: LeaveShift[]; picked: LeaveShiftKey[]; onToggle: (k: LeaveShiftKey) => void }> = ({ shifts, picked, onToggle }) => {
  const rest = shifts.filter(s => !s.taken && !picked.includes(s.k));
  return (
    <div className="space-y-2">
      <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">الشفت المطلوب إجازته</span>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="group" aria-label="الشفت المطلوب إجازته">
        {shifts.map(s => {
          const on = picked.includes(s.k);
          const Icon = ICONS[s.k];
          return (
            <button key={s.k} type="button" aria-pressed={on} disabled={s.taken} onClick={() => onToggle(s.k)}
              className={`text-right p-3 rounded-xl border-2 transition disabled:opacity-50 disabled:cursor-not-allowed ${on
                ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-200 hover:border-indigo-300'}`}>
              <span className="flex items-center justify-between gap-2 font-bold text-sm">
                <span className="flex items-center gap-1.5"><Icon size={15} />{s.label}</span>
                {on ? <Check size={16} /> : <span className="text-xs font-semibold">{daysText(s.days)}</span>}
              </span>
              <span className={`block mt-1 text-xs ${on ? 'text-indigo-100' : 'text-gray-500 dark:text-gray-400'}`}>
                {s.taken ? 'مجاز بطلب آخر' : <>من {s.from} إلى {s.to}{s.next_day && ' صباح اليوم التالي'}</>}
              </span>
            </button>
          );
        })}
      </div>
      {picked.length > 0 && rest.length > 0 && (
        <p className="text-xs font-bold text-amber-700 dark:text-amber-300">يبقى دوامك مطلوباً في: {rest.map(s => s.label).join(' و')}</p>
      )}
    </div>
  );
};
