import React from 'react';
import {
  Clock,
  AlertCircle,
  CheckCircle2,
  Network,
  Loader2,
  Lock,
  Trash2,
  ShieldCheck,
  History,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { DateInput } from '../../../components/ui/DateInput';
import { formatDate } from '../../../utils/formatDate';
import { isEmployeeDetached, getAdministrativeStatusLabel } from '../../../utils/employeeStatusHelpers';
import { useTimeOffForm } from '../hooks/useTimeOffForm';
import { requestStage } from '../../leaveExecution';
import { formatMinutesToArabic, type MorningTimeOffSubtype } from '../policy/timeOffPolicy';
import { TimeOffHistory } from './TimeOffHistory';

interface Props {
  onSuccess?: () => void;
}

const SUBTYPE_CARDS: { key: MorningTimeOffSubtype; label: string; icon: string }[] = [
  { key: 'shift_start', label: 'بداية الدوام', icon: '🌅' },
  { key: 'mid_shift', label: 'وسط الدوام', icon: '🔄' },
  { key: 'shift_end', label: 'نهاية الدوام', icon: '🌇' },
];

export const MorningTimeOffForm: React.FC<Props> = ({ onSuccess }) => {
  const { user } = useAuth();
  const {
    todayStr,
    subtype,
    handleSubtypeChange,
    requestDate,
    setRequestDate,
    leaveTime,
    setLeaveTime,
    returnTime,
    setReturnTime,
    reason,
    setReason,
    approvers,
    loadingApprovers,
    isSpecialSchedule,
    shiftStart,
    shiftEnd,
    effectiveLeaveTime,
    effectiveReturnTime,
    durationMinutes,
    existingMinutes,
    dayBlockedReason,
    visibleTopRequests,
    cancelingId,
    handleCancelRequest,
    validation,
    submitting,
    error,
    successMessage,
    handleSubmit,
    historyTick,
  } = useTimeOffForm(onSuccess);

  const activeConfig = SUBTYPE_CARDS.find(c => c.key === subtype) || SUBTYPE_CARDS[0];
  const dynamicHint =
    subtype === 'shift_start'
      ? `الخروج ثابت عند بداية الدوام الفعلي (${effectiveLeaveTime || shiftStart}). حدد ساعة العودة فقط، وبحد أقصى ساعتان في اليوم.`
      : subtype === 'shift_end'
        ? `حدد ساعة المغادرة فقط، والعودة ثابتة عند نهاية الدوام الفعلي (${effectiveReturnTime || shiftEnd}). الحد الأقصى ساعتان في اليوم.`
        : `حدد ساعة المغادرة وساعة العودة داخل وقت الدوام (${shiftStart} – ${shiftEnd})، وبحد أقصى ساعتان في اليوم.`;
  const isRetroactive = Boolean(requestDate && requestDate < todayStr);
  const isRetired = Boolean(user?.is_retired);
  const isDetached = isEmployeeDetached(user, requestDate || todayStr);

  if (approvers?.is_director) {
    return (
      <div className="space-y-4 font-tajawal">
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-5 text-center space-y-2">
          <ShieldCheck className="w-8 h-8 text-emerald-600 dark:text-emerald-400 mx-auto" />
          <h3 className="text-base font-extrabold text-emerald-900 dark:text-emerald-200">
            مدير المديرية — إعفاء إداري كامل
          </h3>
          <p className="text-xs sm:text-sm text-emerald-800 dark:text-emerald-300 font-semibold">
            منصبكم معفى كلياً من تبعات البصمة والإجازات الزمنية والاستيضاحات وفق الضوابط المعتمدة.
          </p>
        </div>
        <TimeOffHistory userId={user?.id} refreshSignal={historyTick} />
      </div>
    );
  }

  return (
    <div className="space-y-4 font-tajawal">
      {(isRetired || isDetached) && (
        <div className="p-4 rounded-2xl bg-amber-500/15 border-2 border-amber-500/40 text-amber-900 dark:text-amber-200 text-center space-y-1">
          <div className="font-extrabold text-sm">
            {isRetired ? '🎖️ الحساب في وضع الأرشيف (محال للتقاعد)' : `الحساب في حالة: ${getAdministrativeStatusLabel(user?.administrative_status)}`}
          </div>
          <p className="text-xs font-semibold">
            أنتم معفون رسمياً من الدوام ولا يمكن تقديم طلبات زمنية جديدة. يمكنكم استعراض سجلاتكم السابقة فقط.
          </p>
        </div>
      )}
      {/* الطلبات النشطة أعلى الواجهة (تختفي تلقائياً للمرفوض وبعد انقضاء ساعة العودة R7) */}
      {visibleTopRequests.length > 0 && (
        <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-extrabold text-indigo-900 dark:text-indigo-200">
            <span>لديك إجازة زمنية نشطة لتاريخ {formatDate(requestDate)}</span>
            <span className="dir-ltr">المجموع: {existingMinutes} / 120 دقيقة</span>
          </div>
          {visibleTopRequests.map(req => (
            <div
              key={req.id}
              className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900/70 rounded-xl px-3 py-2 border border-indigo-100 dark:border-indigo-900/50 text-xs"
            >
              <div className="space-y-0.5">
                <div className="font-bold text-slate-800 dark:text-slate-100">
                  {SUBTYPE_CARDS.find(c => c.key === req.time_off_subtype)?.label || 'زمنية'} —{' '}
                  <span className="dir-ltr">
                    {req.leave_start_time?.slice(0, 5)} – {req.leave_end_time?.slice(0, 5)}
                  </span>{' '}
                  ({formatMinutesToArabic(req.time_duration_minutes || 0)})
                </div>
                <span
                  className={`inline-block text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                    req.status === 'approved'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                  }`}
                >
                  {requestStage(req)}
                </span>
              </div>
              {req.cancellation_status === 'pending' ? (
                <span className="text-[11px] font-bold text-amber-600">طلب إلغاء معلق</span>
              ) : (
                <button
                  type="button"
                  disabled={cancelingId === req.id}
                  onClick={() => handleCancelRequest(req.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 transition disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>إلغاء</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* اختيار نوع الزمنية */}
      <div>
        <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-2">
          حدد نوع الزمنية
        </label>
        <div className="grid grid-cols-3 gap-2">
          {SUBTYPE_CARDS.map(item => {
            const active = subtype === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleSubtypeChange(item.key)}
                className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center gap-1 ${
                  active
                    ? 'border-amber-500 bg-amber-500 text-white shadow-md shadow-amber-500/20'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:border-amber-300'
                }`}
              >
                <span className="text-lg">{item.icon}</span>
                <span className="text-xs font-extrabold">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* تلميح النوع المختار (ديناميكي حسب جدول اليوم الفعلي) */}
      <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed font-semibold">
        <span className="font-extrabold">{activeConfig.icon} {activeConfig.label}: </span>
        {dynamicHint}
      </div>

      {/* بطاقة التوجيه التلقائي للقسم وبديله */}
      <div className="rounded-2xl border border-sky-200 dark:border-sky-800/60 bg-sky-50/60 dark:bg-sky-950/20 p-3 flex items-start gap-2.5 text-xs">
        <Network className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <div className="font-extrabold text-sky-900 dark:text-sky-200">توجيه الطلب تلقائياً إلى:</div>
          {loadingApprovers ? (
            <span className="text-sky-700 dark:text-sky-300">جارٍ تحديد مسؤول القسم...</span>
          ) : approvers?.lead_id ? (
            <div className="text-sky-800 dark:text-sky-300 font-semibold">
              <span>{approvers.anchor_label}: </span>
              <b>{approvers.lead_name}</b>
              {approvers.alternate_name && (
                <span> — والبديل: <b>{approvers.alternate_name}</b></span>
              )}
            </div>
          ) : (
            <span className="text-rose-600 font-bold">لم يُحدد مسؤول القسم في الهيكلية. راجع الإدارة.</span>
          )}
        </div>
      </div>

      {/* تاريخ الإجازة (يدعم الماضي والحاضر والمستقبل A3-ب) */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <label className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
            تاريخ الإجازة *
          </label>
          {isRetroactive && (
            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
              <History className="w-3 h-3" />
              تقديم بأثر رجعي
            </span>
          )}
        </div>
        <DateInput value={requestDate} onChange={setRequestDate} className="w-full" />
      </div>

      {/* بطاقة جدول الدوام لليوم */}
      {dayBlockedReason ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900/50 dark:bg-rose-950/30 p-3 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{dayBlockedReason}</span>
        </div>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/40 dark:bg-emerald-950/20 p-3 text-xs font-bold text-emerald-800 dark:text-emerald-200">
          جدول الدوام: {isSpecialSchedule ? 'دوام خاص' : 'دوام صباحي'}{' '}
          <span className="dir-ltr">({shiftStart} – {shiftEnd})</span>
        </div>
      )}

      {/* حقول الساعة */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-1.5">
            ساعة الخروج
          </label>
          {subtype === 'shift_start' ? (
            <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
              <span className="text-xs font-bold inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-amber-600" />
                بداية ثابتة بعد السماحية
              </span>
              <span className="font-extrabold text-sm dir-ltr">{effectiveLeaveTime}</span>
            </div>
          ) : (
            <input
              type="time"
              value={leaveTime}
              onChange={e => setLeaveTime(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold dir-ltr"
            />
          )}
        </div>

        <div>
          <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-1.5">
            ساعة العودة
          </label>
          {subtype === 'shift_end' ? (
            <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
              <span className="text-xs font-bold inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-amber-600" />
                نهاية الدوام الرسمية
              </span>
              <span className="font-extrabold text-sm dir-ltr">{effectiveReturnTime}</span>
            </div>
          ) : (
            <input
              type="time"
              value={returnTime}
              onChange={e => setReturnTime(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold dir-ltr"
            />
          )}
        </div>
      </div>

      {/* المدة المحسوبة */}
      <div
        className={`rounded-xl px-4 py-2.5 border text-xs font-extrabold flex items-center justify-between ${
          validation.exceedsLimit
            ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
            : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
        }`}
      >
        <span className="inline-flex items-center gap-1.5">
          <Clock className="w-4 h-4" />
          المدة المحسوبة:
        </span>
        <span>{formatMinutesToArabic(durationMinutes)}</span>
      </div>

      {/* ملاحظة اختيارية */}
      <div>
        <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
          ملاحظة (اختياري)
        </label>
        <input
          type="text"
          maxLength={250}
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="سبب مختصر إن رغبت..."
          className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs"
        />
      </div>

      {/* رسائل التحقق أو النجاح */}
      {(error || (!validation.valid && durationMinutes > 0 && validation.exceedsLimit)) && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/40 p-3 text-xs font-bold text-rose-700 dark:text-rose-300 space-y-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error || validation.error}</span>
          </div>
          {validation.exceedsLimit && (
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate_to_user_requests', { detail: { type: 'regular' } }))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-extrabold transition"
            >
              <span>الانتقال لتقديم إجازة اعتيادية</span>
            </button>
          )}
        </div>
      )}

      {successMessage && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 p-3 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{successMessage}</span>
        </div>
      )}

      <button
        type="button"
        disabled={submitting || loadingApprovers || !approvers?.lead_id || isRetired || isDetached}
        onClick={handleSubmit}
        className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-sm shadow-lg shadow-indigo-600/25 disabled:opacity-50 flex items-center justify-center gap-2 transition"
      >
        {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
        <span>إرسال الطلب للمسؤول</span>
      </button>

      {/* سجل الإجازات الزمنية أسفل الواجهة دائماً */}
      <TimeOffHistory userId={user?.id} refreshSignal={historyTick} />
    </div>
  );
};
