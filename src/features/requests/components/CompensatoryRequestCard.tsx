import { formatDate } from '../../../utils/formatDate';
import { DateInput } from '../../../components/ui/DateInput';
import { invalidSubmission, blockedSubmission } from '../submissionAudit';
/**
 * CompensatoryRequestCard.tsx
 * بطاقة «نموذج طلب تعويضية» القابلة للطي داخل قسم الإجازات الاعتيادية (أقل من 9 أيام)
 * مديرية اتصالات ومعلوماتية كربلاء — النواة المعمارية FE-LEV-01
 */

import React, { useState, useEffect } from 'react';
import { Calendar, ChevronDown, ChevronUp, Sparkles, Send, AlertTriangle, CheckCircle2, Clock, XCircle, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  compensatoryService,
  validateCompensatory30DayRule,
  type CompensatoryDayRecord
} from '../../attendance/services/compensatoryService';

interface CompensatoryRequestCardProps {
  userId?: string;
}

function getLocalTodayYMD(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const CompensatoryRequestCard: React.FC<CompensatoryRequestCardProps> = ({ userId }) => {
  const [expanded, setExpanded] = useState(false);
  const todayStr = getLocalTodayYMD();
  const [compDate, setCompDate] = useState(todayStr);
  const [workDate, setWorkDate] = useState(todayStr);
  const [reason, setReason] = useState('عن دوام إضافي');
  const [submitting, setSubmitting] = useState(false);
  const [myRequests, setMyRequests] = useState<CompensatoryDayRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);

  const ruleCheck = validateCompensatory30DayRule(compDate, workDate);

  const loadMyRequests = async () => {
    if (!userId) return;
    setLoadingList(true);
    try {
      const list = await compensatoryService.getEmployeeCompensatoryDays(userId);
      setMyRequests(list);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (expanded && userId) {
      loadMyRequests();
    }
  }, [expanded, userId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleCheck.valid) {
      blockedSubmission(userId, 'compensation', compDate, 'duration');
      toast.error(ruleCheck.message || 'الفرق يتجاوز 30 يوماً');
      return;
    }

    setSubmitting(true);
    try {
      await compensatoryService.requestCompensatoryDay({
        userId,
        compensatoryDate: compDate,
        compensatedWorkDate: workDate,
        reason
      });
      toast.success('تم إرسال طلب التعويضية إلى المسؤول المباشر بنجاح');
      await loadMyRequests();
    } catch (err: any) {
      toast.error(err?.message || 'تعذر إرسال طلب التعويضية');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-teal-200/80 dark:border-teal-800/60 overflow-hidden print:hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between p-5 focus:outline-none hover:bg-teal-50/40 dark:hover:bg-teal-950/20 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-white shadow-md shadow-teal-500/20">
            <Sparkles size={18} />
          </div>
          <div className="text-right">
            <h2 className="text-base font-bold text-gray-800 dark:text-white">
              نموذج طلب تعويضية
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              تقديم طلب يوم تعويضية عن دوام سابق (خلال 30 يوماً) إلى المسؤول المباشر
            </p>
          </div>
        </div>
        <div className={`p-2 rounded-full transition-all duration-300 ${expanded ? 'bg-teal-100 dark:bg-teal-900/40 text-teal-600' : 'bg-gray-100 dark:bg-slate-700 text-gray-500'}`}>
          {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </div>
      </button>

      {expanded && (
        <div className="px-5 pb-5 pt-2 border-t border-teal-100 dark:border-slate-700/60 space-y-4 animate-in slide-in-from-top-3 duration-200">
          <form onInvalidCapture={e=>invalidSubmission(e.currentTarget, userId, 'compensation', compDate)} onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                  <span>تاريخ اليوم المطلوب للتعويضية</span>
                </label>
                <DateInput
                  required
                  value={compDate}
                  onChange={isoDate => setCompDate(isoDate)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-bold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                    <span>تاريخ اليوم المعوّض عنه</span>
                  </span>
                  <span className="text-[10px] font-bold text-slate-400">≤ 30 يوماً</span>
                </label>
                <DateInput
                  required
                  value={workDate}
                  onChange={isoDate => setWorkDate(isoDate)}
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-sm font-bold focus:outline-none focus:ring-2 ${
                    ruleCheck.valid
                      ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-white focus:ring-teal-500/40 focus:border-teal-500'
                      : 'border-rose-400 dark:border-rose-600 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 focus:ring-rose-500/40'
                  }`}
                />
              </div>
            </div>

            {!ruleCheck.valid && compDate && workDate && (
              <div className="flex items-start gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{ruleCheck.message}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                السبب / الملاحظة
              </label>
              <input
                type="text"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="مثال: عن دوام إضافي"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-medium text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-teal-500/40 focus:border-teal-500"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !ruleCheck.valid}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-l from-teal-600 to-emerald-600 hover:from-teal-700 hover:to-emerald-700 disabled:opacity-50 text-white font-bold text-sm shadow-md transition-all active:scale-[0.98] cursor-pointer"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>إرسال طلب التعويضية للمسؤول المباشر</span>
            </button>
          </form>

          {/* طلبات التعويضية السابقة للموظف */}
          {myRequests.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-700/60 space-y-2">
              <div className="text-xs font-bold text-slate-500 dark:text-slate-400">
                سجل طلبات التعويضية الخاصة بك ({myRequests.length})
              </div>
              {loadingList ? (
                <div className="text-xs text-slate-400 py-2">جاري التحديث...</div>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto custom-scrollbar">
                  {myRequests.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700 text-xs"
                    >
                      <div>
                        <span className="font-bold text-slate-800 dark:text-white">تعويضية يوم {formatDate(item.compensatory_date)}</span>
                        <span className="text-slate-500 dark:text-slate-400 mx-1.5">عن يوم</span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">{formatDate(item.compensated_work_date)}</span>
                        <span className="text-slate-400 mx-1.5">•</span>
                        <span className="text-slate-600 dark:text-slate-300">{item.reason}</span>
                      </div>
                      {item.status === 'approved' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 text-[11px] font-bold">
                          <CheckCircle2 className="w-3 h-3" /> معتمدة
                        </span>
                      ) : item.status === 'rejected' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300 text-[11px] font-bold">
                          <XCircle className="w-3 h-3" /> مرفوضة
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 text-[11px] font-bold">
                          <Clock className="w-3 h-3" /> بانتظار المسؤول
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
