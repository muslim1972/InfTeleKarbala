import React from 'react';
import { AlertCircle, CheckCircle2, ImageIcon, Loader2, Network, X } from 'lucide-react';
import { DateInput } from '../../../components/ui/DateInput';
import { formatDate } from '../../../utils/formatDate';
import { isEmployeeDetached } from '../../../utils/employeeStatusHelpers';
import { CompensatoryRequestCard } from '../../requests/components/CompensatoryRequestCard';
import { LeaveArchiveList } from '../../requests/components/LeaveArchiveList';
import { LeaveBalanceCard } from '../../requests/components/LeaveBalanceCard';
import { LeavePayToggle } from '../../requests/components/LeavePayToggle';
import LeaveSupportingImages from '../../requests/components/LeaveSupportingImages';
import { LeaveTypeInfoAlert } from '../../requests/components/LeaveTypeInfoAlert';
import { SubstituteSelector } from '../../requests/components/SubstituteSelector';
import { useRegularLeaveForm, type SourceMode } from '../hooks/useRegularLeaveForm';
import { MAX_REGULAR_DAYS, daysText } from '../policy/regularLeavePolicy';
import { ActiveLeaveCard } from './ActiveLeaveCard';
import { ShiftPicker } from './ShiftPicker';

const MAX_IMAGES = 3;
const SOURCE_TEXT: Record<SourceMode, string> = {
  edit: 'تعدّل طلباً معلقاً. عند الإرسال يحل الطلب الجديد محله.',
  need_substitute: 'أعاد مديرك الطلب لتحديد موظف بديل. بيانات الطلب محفوظة، أضف البديل ثم أرسله.',
  substitute_declined: 'اعتذر البديل السابق. اختر بديلاً آخر، أو أرسل الطلب دون بديل إلى مديرك.',
};
const field = 'w-full px-4 py-3 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition';
const label = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2';

export const RegularLeaveForm: React.FC = () => {
  const f = useRegularLeaveForm();
  const locked = Boolean(f.user?.is_retired) || isEmployeeDetached(f.user, f.date || f.today);
  const c = f.context;

  return (
    <div className="space-y-4 font-tajawal">
      {f.active.map(leave => (
        <ActiveLeaveCard key={leave.id} leave={leave} today={f.today} busy={f.busyId === leave.id}
          onEdit={() => void f.edit(leave.id)} onWithdraw={() => void f.withdraw(leave.id)} />
      ))}

      <LeaveBalanceCard leaveType="regular" regularBalance={f.balance} sickBalance={f.financial?.sick_leaves_balance}
        unpaidLeavesTotal={f.financial?.unpaid_leaves_total ?? 0} expiryDate={f.financial?.leaves_balance_expiry_date} isLoading={f.balanceLoading} />

      <form noValidate onSubmit={e => { e.preventDefault(); f.review(); }}
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 p-5 space-y-5">
        <LeaveTypeInfoAlert leaveType="regular" />

        {f.source && (
          <div role="status" className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm font-bold text-amber-900 dark:text-amber-200 flex items-start justify-between gap-3">
            <span>{SOURCE_TEXT[f.source.mode]}</span>
            <button type="button" onClick={f.reset} className="shrink-0 text-xs underline underline-offset-4">طلب جديد</button>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <span className={label}>{f.roster ? 'يوم المناوبة' : 'تاريخ البداية'}</span>
            <DateInput value={f.date} onChange={f.changeDate} min={c?.min_date} required />
            {f.date && f.date < f.today && <p className="mt-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">طلب بأثر رجعي</p>}
            {!f.roster && c?.off_reason && <p className="mt-1.5 text-xs font-bold text-red-600 dark:text-red-400">لا تبدأ الإجازة بـ{c.off_reason}</p>}
          </div>
          {!f.roster && (
            <div>
              <label htmlFor="rlv-days" className={label}>عدد الأيام</label>
              <select id="rlv-days" value={f.days} onChange={e => f.setDays(Number(e.target.value))} className={field}>
                {Array.from({ length: MAX_REGULAR_DAYS }, (_, i) => i + 1).map(n => <option key={n} value={n}>{daysText(n)}</option>)}
              </select>
              {f.date && <p className="mt-1.5 text-xs font-semibold text-gray-500 dark:text-gray-400">آخر يوم في الإجازة: {formatDate(f.endDate)}</p>}
            </div>
          )}
        </div>

        {f.loading && !c && <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" />جارٍ تحميل جدولك...</p>}
        {f.roster && (f.shifts.length > 0
          ? <ShiftPicker shifts={f.shifts} picked={f.picked} onToggle={f.toggleShift} />
          : !f.loading && <p className="text-sm font-bold text-amber-700 dark:text-amber-300">لا مناوبة لك في هذا اليوم، فلا حاجة لإجازة.</p>)}

        <LeavePayToggle leaveType="regular" withPay={f.withPay} onToggle={f.setWithPay} balance={f.balance} daysCount={f.totalDays} />

        <SubstituteSelector selectedSubstitute={f.substitute} onSelect={f.setSubstitute} required={f.source?.mode === 'need_substitute'}
          label={f.source?.mode === 'need_substitute' ? 'الموظف البديل' : 'الموظف البديل (اختياري)'}
          helpText="إن حددته يصله الطلب أولاً، ثم يصل إلى مديرك بعد موافقته أو بعد 5 دقائق بلا رد. وإن تركته فارغاً يصل الطلب إلى مديرك مباشرة، وله أن يعيده لتحديد بديل." />

        <div>
          <label htmlFor="rlv-reason" className={label}>السبب / التفاصيل</label>
          <textarea id="rlv-reason" rows={3} maxLength={1000} value={f.reason} onChange={e => f.setReason(e.target.value)} className={`${field} resize-none`} placeholder="اذكر سبب الطلب" />
        </div>

        {f.keptImages.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {f.keptImages.map((url, i) => (
              <span key={url} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-slate-700 text-xs font-bold">
                <ImageIcon size={13} />مرفق سابق {i + 1}
                <button type="button" aria-label={`إزالة المرفق السابق ${i + 1}`} onClick={() => f.removeKeptImage(url)}><X size={13} /></button>
              </span>
            ))}
          </div>
        )}
        {f.keptImages.length < MAX_IMAGES && <LeaveSupportingImages key={f.formKey} maxImages={MAX_IMAGES - f.keptImages.length} onImagesChange={f.setNewImages} />}

        {c && (
          <p className="flex items-start gap-2 text-sm font-semibold text-sky-900 dark:text-sky-200">
            <Network size={16} className="shrink-0 mt-0.5" />
            {c.is_director ? <span>أنت الجهة العليا في المديرية: يصلك الطلب للموافقة عليه، ويُخصم من رصيدك.</span>
              : c.has_approver ? <span>يوجَّه إلى مدير {c.anchor_label}: <b>{c.lead_name}</b>{c.alternate_name && <> أو بديله <b>{c.alternate_name}</b></>}</span>
              : <span className="text-red-600">لم يُحدد مدير القسم في الهيكلية. راجع الإدارة.</span>}
          </p>
        )}

        {f.error && <p role="alert" className="p-3 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 rounded-xl text-sm font-bold flex items-start gap-2"><AlertCircle size={16} className="shrink-0 mt-0.5" />{f.error}</p>}
        {f.success && <p role="status" className="p-3 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 rounded-xl text-sm font-bold flex items-start gap-2"><CheckCircle2 size={16} className="shrink-0 mt-0.5" />{f.success}</p>}
        {locked && <p className="text-sm font-bold text-amber-700 dark:text-amber-300">حسابك خارج الدوام في هذا التاريخ، فلا يمكن تقديم إجازة.</p>}

        <button type="submit" disabled={f.submitting || f.loading || locked}
          className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-bold py-3.5 rounded-xl shadow-lg shadow-blue-500/25 transition disabled:opacity-60 disabled:cursor-not-allowed">
          {f.substitute ? 'إرسال الطلب إلى البديل' : c?.is_director ? 'إرسال الطلب' : 'إرسال الطلب إلى مدير القسم'}
        </button>
      </form>

      <CompensatoryRequestCard userId={f.user?.id} />
      <LeaveArchiveList kind="regular" />

      {f.confirming && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 pb-28" role="dialog" aria-modal="true" aria-labelledby="rlv-confirm">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4 max-h-[calc(100vh-9rem)] overflow-y-auto">
            <h3 id="rlv-confirm" className="text-lg font-bold text-gray-900 dark:text-white">تأكيد طلب الإجازة</h3>
            <p className="text-sm leading-relaxed text-gray-700 dark:text-gray-200">
              {f.roster
                ? <>يوم {formatDate(f.date)}: {f.shifts.filter(s => f.picked.includes(s.k)).map(s => s.label).join(' + ')}</>
                : <>من {formatDate(f.date)} إلى {formatDate(f.endDate)}</>}
              . المدة المحتسبة: <b>{daysText(f.totalDays)}</b>.
            </p>
            {f.unpaidDays > 0 && (
              <p className="p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 text-sm font-bold text-amber-800 dark:text-amber-300">
                {f.withPay ? <>رصيدك لا يكفي المدة كلها: {daysText(f.unpaidDays)} منها بدون راتب.</> : <>الإجازة كلها بدون راتب.</>}
              </p>
            )}
            {!c?.is_director && (
              <p className="text-xs font-semibold leading-relaxed text-gray-500 dark:text-gray-400">
                {f.date > f.today
                  ? 'إن حلّ موعد الإجازة ولم يبتّ المدير بالطلب، فلك أن تتمتع بها، ولا يحق له الرفض بعد ذلك.'
                  : 'الطلب بعد موعده أو قبله بأقل من 30 دقيقة يبقى للمدير حق رفضه حتى نهاية الشهر، وعندها يُحتسب اليوم غياباً.'}
              </p>
            )}
            <div className="flex gap-3">
              <button type="button" disabled={f.submitting} onClick={() => f.setConfirming(false)}
                className="flex-1 py-3 rounded-xl border border-gray-200 dark:border-slate-600 font-bold text-gray-600 dark:text-gray-300">رجوع</button>
              <button type="button" disabled={f.submitting} onClick={() => void f.submit()}
                className="flex-[2] py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-60">
                {f.submitting && <Loader2 size={16} className="animate-spin" />}تأكيد الإرسال
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RegularLeaveForm;
