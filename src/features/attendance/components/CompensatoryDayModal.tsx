/**
 * CompensatoryDayModal.tsx
 * نافذة منح وتثبيت يوم تعويضية لموظف (صباحي أو مناوب)
 * مشتركة بين: ربط الموظفين بالمواقع، إدارة دوام الكادر، وجدول شفتات المناوبة
 * النواة المعمارية: FE-ATT-01
 */

import { formatDate } from '../../../utils/formatDate';
import { DateInput } from '../../../components/ui/DateInput';
import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, X, CheckCircle2, AlertTriangle, Trash2, Sparkles, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  compensatoryService,
  validateCompensatory30DayRule,
  type CompensatoryDayRecord
} from '../services/compensatoryService';
import { getTripartiteName } from '../../hr/utils/printContinuityDirect';

interface CompensatoryDayModalProps {
  employee: { id: string; full_name: string };
  initialCompensatoryDate?: string;
  initialCompensatedWorkDate?: string;
  initialReason?: string;
  requestId?: string | null;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
}

function getLocalTodayYMD(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const CompensatoryDayModal: React.FC<CompensatoryDayModalProps> = ({
  employee,
  initialCompensatoryDate,
  initialCompensatedWorkDate,
  initialReason,
  requestId,
  onClose,
  onSaved
}) => {
  const todayStr = getLocalTodayYMD();
  const [compDate, setCompDate] = useState(initialCompensatoryDate || todayStr);
  const [workDate, setWorkDate] = useState(initialCompensatedWorkDate || todayStr);
  const [reason, setReason] = useState(initialReason || 'عن دوام إضافي');
  const [saving, setSaving] = useState(false);
  const [existingList, setExistingList] = useState<CompensatoryDayRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);

  const ruleCheck = validateCompensatory30DayRule(compDate, workDate);

  const loadList = async () => {
    setLoadingList(true);
    try {
      const items = await compensatoryService.getEmployeeCompensatoryDays(employee.id);
      setExistingList(items.filter((i) => i.status === 'approved'));
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    loadList();
  }, [employee.id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleCheck.valid) {
      toast.error(ruleCheck.message || 'يرجى التحقق من شرط الـ 30 يوماً');
      return;
    }

    setSaving(true);
    try {
      await compensatoryService.grantCompensatoryDay({
        employeeId: employee.id,
        compensatoryDate: compDate,
        compensatedWorkDate: workDate,
        reason,
        requestId: requestId || null
      });
      toast.success(`تم تثبيت يوم التعويضية (${compDate}) لـ ${getTripartiteName(employee.full_name)} وإشعاره بنجاح`);
      await loadList();
      if (onSaved) await onSaved();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'تعذر حفظ التعويضية');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await compensatoryService.deleteCompensatoryDay(id);
      toast.success('تم حذف التعويضية');
      await loadList();
      onSaved?.();
    } catch (err: any) {
      toast.error(err?.message || 'تعذر حذف التعويضية');
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100001] flex items-center justify-center bg-slate-900/65 backdrop-blur-sm p-4 pb-24 sm:pb-6 overflow-y-auto font-tajawal"
      dir="rtl"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-white dark:bg-slate-800 rounded-3xl shadow-2xl border border-emerald-200/80 dark:border-emerald-800/60 overflow-hidden animate-in fade-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* الرأس */}
        <div className="px-5 py-4 bg-gradient-to-l from-emerald-600 to-teal-600 text-white flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h3 className="font-black text-sm sm:text-base leading-tight">منح يوم تعويضية</h3>
              <p className="text-[11px] text-emerald-100 truncate font-medium">
                {getTripartiteName(employee.full_name)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-white/15 hover:bg-white/25 transition-colors cursor-pointer shrink-0"
            title="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* تنبيه لطيف عن عدم تعديل الجدول */}
          <div className="text-[11px] leading-relaxed font-medium text-teal-800 dark:text-teal-200 bg-teal-50/90 dark:bg-teal-950/35 border border-teal-200/80 dark:border-teal-800/60 rounded-2xl px-3.5 py-2.5">
            تُعفي التعويضية الموظف من البصمة في <strong>هذا التاريخ المحدد فقط</strong> دون تغيير جدول شفتاته الأسبوعي، وتظهر في التقرير بعبارة: «تعويضية عن يوم ...».
          </div>

          {/* الحقل 1: تاريخ يوم منح التعويضية */}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-emerald-600" />
              <span>تاريخ يوم منح التعويضية</span>
            </label>
            <DateInput
              required
              value={compDate}
              onChange={isoDate => setCompDate(isoDate)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-bold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
            />
          </div>

          {/* الحقل 2: السبب */}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
              سبب منح التعويضية
            </label>
            <input
              type="text"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="مثال: عن دوام إضافي"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-medium text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
            />
          </div>

          {/* الحقل 3: تاريخ اليوم المعوّض عنه (شرط ≤ 30 يوماً) */}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                <span>تاريخ اليوم المعوّض عنه</span>
              </span>
              <span className="text-[10px] font-bold text-slate-400">الحد الأقصى: 30 يوماً</span>
            </label>
            <DateInput
              required
              value={workDate}
              onChange={isoDate => setWorkDate(isoDate)}
              className={`w-full px-3.5 py-2.5 rounded-xl border text-sm font-bold focus:outline-none focus:ring-2 ${
                ruleCheck.valid
                  ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-white focus:ring-emerald-500/40 focus:border-emerald-500'
                  : 'border-rose-400 dark:border-rose-600 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 focus:ring-rose-500/40'
              }`}
            />

            {!ruleCheck.valid && compDate && workDate && (
              <div className="mt-2 flex items-start gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 px-3 py-2 text-[11px] font-bold text-rose-700 dark:text-rose-300 animate-in fade-in duration-150">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{ruleCheck.message}</span>
              </div>
            )}

            {ruleCheck.valid && compDate && workDate && (
              <p className="mt-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>الفارق الزمني: {ruleCheck.diffDays} يوماً (مطابق للضوابط)</span>
              </p>
            )}
          </div>

          {/* أزرار الحفظ والإلغاء */}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving || !ruleCheck.valid}
              className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50 text-white font-bold text-xs sm:text-sm shadow-md transition-all active:scale-[0.98] cursor-pointer"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>موافق واعتماد التعويضية</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-bold text-xs sm:text-sm transition-colors cursor-pointer"
            >
              إلغاء
            </button>
          </div>
        </form>

        {/* سجل التعويضيات المعتمدة لهذا الموظف */}
        <div className="px-5 pb-4 pt-2 border-t border-slate-100 dark:border-slate-700/60 bg-slate-50/60 dark:bg-slate-900/40">
          <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-2">
            التعويضيات المعتمدة للموظف ({existingList.length})
          </div>
          {loadingList ? (
            <div className="py-3 text-center text-xs text-slate-400">جاري التحميل...</div>
          ) : existingList.length === 0 ? (
            <div className="py-2 text-center text-[11px] text-slate-400">لا توجد تعويضيات مسجلة حالياً</div>
          ) : (
            <div className="space-y-1.5 max-h-32 overflow-y-auto custom-scrollbar">
              {existingList.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700 text-[11px]"
                >
                  <div className="min-w-0">
                    <span className="font-bold text-emerald-700 dark:text-emerald-400">{formatDate(item.compensatory_date)}</span>
                    <span className="text-slate-500 dark:text-slate-400 mx-1">عن</span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">{formatDate(item.compensated_work_date)}</span>
                    <span className="text-slate-400 mx-1">•</span>
                    <span className="text-slate-600 dark:text-slate-300">{item.reason}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    className="p-1 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors shrink-0 cursor-pointer"
                    title="إلغاء التعويضية"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
