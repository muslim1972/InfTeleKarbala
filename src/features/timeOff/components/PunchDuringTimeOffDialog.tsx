import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock, CheckCircle2, X } from 'lucide-react';
import type { PunchGuardPrompt } from '../hooks/useTimeOffPunchGuard';

interface Props {
  prompt: PunchGuardPrompt | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export const PunchDuringTimeOffDialog: React.FC<Props> = ({ prompt, onConfirm, onCancel }) => {
  return (
    <AnimatePresence>
      {prompt && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto">
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94 }}
            className="bg-white dark:bg-slate-800 rounded-3xl p-6 max-w-md w-full text-center shadow-2xl border border-amber-200 dark:border-amber-900/40 font-tajawal"
          >
            <div className="mx-auto w-14 h-14 bg-amber-50 dark:bg-amber-950/40 rounded-full flex items-center justify-center mb-4 text-amber-600 dark:text-amber-400">
              <Clock className="w-7 h-7" />
            </div>

            <h3 className="text-lg font-extrabold text-slate-800 dark:text-white mb-2">
              {prompt.title}
            </h3>

            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-6 font-semibold">
              {prompt.message}
            </p>

            <div className="grid gap-2.5">
              <button
                type="button"
                onClick={onConfirm}
                className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 transition"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>نعم، تثبيت البصمة على أي حال</span>
              </button>

              <button
                type="button"
                onClick={onCancel}
                className="w-full py-2.5 rounded-2xl border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-bold text-xs sm:text-sm hover:bg-slate-100 dark:hover:bg-slate-700 flex items-center justify-center gap-1.5 transition"
              >
                <X className="w-4 h-4" />
                <span>إلغاء</span>
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
