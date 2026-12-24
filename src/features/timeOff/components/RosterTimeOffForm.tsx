import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Clock, History, Loader2, Lock, Network, Trash2 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { DateInput } from '../../../components/ui/DateInput';
import { formatDate } from '../../../utils/formatDate';
import { isEmployeeDetached } from '../../../utils/employeeStatusHelpers';
import { SubstituteSelector } from '../../requests/components/SubstituteSelector';
import { useRosterTimeOffForm } from '../hooks/useRosterTimeOffForm';
import { formatMinutesToArabic } from '../policy/timeOffPolicy';
import { ROSTER_LIMIT_MESSAGE, type RosterTimeOffSubtype } from '../policy/rosterTimeOffPolicy';
import type { RosterContext, RosterDayRequest } from '../services/rosterTimeOffService';
import { TimeOffHistory } from './TimeOffHistory';

const SUBTYPES: { key: RosterTimeOffSubtype; label: string; icon: string; hint: string }[] = [
  { key: 'shift_start', label: 'بداية الدوام', icon: '🌅', hint: 'البداية ثابتة عند بدء مناوبتك. حدد ساعة حضورك فقط.' },
  { key: 'shift_end', label: 'نهاية الدوام', icon: '🌇', hint: 'النهاية ثابتة عند انتهاء آخر شفت متصل. حدد ساعة مغادرتك فقط. إن حددت بديلاً فلا تُقبل بصمة خروجك قبل بصمته.' },
];

const stage = (r: RosterDayRequest) => {
  if (r.cancellation_status === 'pending') return 'طلب إلغاء معلق';
  if (r.status === 'approved') return 'معتمدة';
  return r.substitute_status === 'pending' ? `بانتظار البديل ${r.substitute_name ?? ''}` : 'بانتظار مدير القسم';
};

const FixedTime: React.FC<{ value: string; note: string }> = ({ value, note }) => (
  <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
    <span className="text-xs font-bold inline-flex items-center gap-1.5"><Lock className="w-3.5 h-3.5 text-amber-600" />{note}</span>
    <span className="font-extrabold text-sm dir-ltr">{value}</span>
  </div>
);

const Notice: React.FC<{ tone: 'amber' | 'rose' | 'emerald'; icon: React.ReactNode; children: React.ReactNode }> = ({ tone, icon, children }) => {
  const tones = {
    amber: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
    rose: 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300',
    emerald: 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  };
  return <div role="status" className={`rounded-xl border p-3 text-xs font-bold flex items-start gap-2 ${tones[tone]}`}><span className="shrink-0 mt-0.5">{icon}</span><span>{children}</span></div>;
};

export const RosterTimeOffForm: React.FC<{ initial: RosterContext; onSuccess?: () => void }> = ({ initial, onSuccess }) => {
  const { user } = useAuth();
  const f = useRosterTimeOffForm(initial, onSuccess);
  const active = SUBTYPES.find(s => s.key === f.subtype) ?? SUBTYPES[0];
  const locked = Boolean(user?.is_retired) || isEmployeeDetached(user, f.date || f.today);
  const isStart = f.subtype === 'shift_start';
  const movable = (
    <input
      type="time"
      aria-label={isStart ? 'ساعة الحضور' : 'ساعة المغادرة'}
      value={f.time}
      onChange={e => f.setTime(e.target.value)}
      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold dir-ltr"
    />
  );

  return (
    <div className="space-y-4 font-tajawal">
      {(f.context.requests?.length ?? 0) > 0 && (
        <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 p-3.5 space-y-2">
          <div className="text-xs font-extrabold text-indigo-900 dark:text-indigo-200">زمنيات مسجلة لهذه المناوبة</div>
          {f.context.requests!.map(r => (
            <div key={r.id} className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900/70 rounded-xl px-3 py-2 border border-indigo-100 dark:border-indigo-900/50 text-xs">
              <div>
                <div className="font-bold text-slate-800 dark:text-slate-100">
                  {SUBTYPES.find(s => s.key === r.subtype)?.label ?? 'زمنية'} — {formatDate(r.start_date)}{' '}
                  <span className="dir-ltr">{r.start_time?.slice(0, 5)} – {r.end_time?.slice(0, 5)}</span>
                </div>
                <div className={`text-[11px] font-extrabold ${r.status === 'approved' ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>{stage(r)}</div>
              </div>
              {r.cancellation_status !== 'pending' && (
                <button type="button" disabled={f.cancelingId === r.id} onClick={() => f.cancel(r.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 transition disabled:opacity-50">
                  <Trash2 className="w-3.5 h-3.5" />إلغاء
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* الزران فعالان دائماً؛ أي مانع يُشرح أسفلهما بدل تعطيل الزر */}
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="نوع الزمنية">
        {SUBTYPES.map(s => (
          <button key={s.key} type="button" aria-pressed={f.subtype === s.key} onClick={() => f.changeSubtype(s.key)}
            className={`p-3 rounded-2xl border-2 text-center transition-all flex flex-col items-center gap-1 ${f.subtype === s.key
              ? 'border-amber-500 bg-amber-500 text-white shadow-md shadow-amber-500/20'
              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:border-amber-300'}`}>
            <span className="text-lg" aria-hidden>{s.icon}</span>
            <span className="text-xs font-extrabold">{s.label}</span>
          </button>
        ))}
      </div>
      <p className="text-xs text-slate-600 dark:text-slate-300 font-semibold leading-relaxed">{active.hint} الحد الأعلى ساعتان.</p>

      <div>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-xs font-extrabold text-slate-700 dark:text-slate-200">تاريخ المناوبة *</span>
          {f.date && f.date < f.today && (
            <span className="inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200"><History className="w-3 h-3" />بأثر رجعي</span>
          )}
        </div>
        <DateInput value={f.date} onChange={f.changeDate} className="w-full" />
      </div>

      {f.loading ? (
        <div className="py-3 flex items-center justify-center gap-2 text-xs font-bold text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />جارٍ تحميل المناوبة...</div>
      ) : (
        <>
          {f.block && !f.block.scheduled && (
            <Notice tone="amber" icon={<AlertTriangle className="w-4 h-4" />}>لا توجد لك مناوبة في جدول هذا اليوم. يمكنك المتابعة: اختر الشفت المقصود، وسيظهر ذلك لمدير القسم.</Notice>
          )}
          {f.blocks.length > 1 ? (
            <div className="grid gap-2" role="group" aria-label="المناوبة">
              {f.blocks.map(b => (
                <button key={b.block_key} type="button" aria-pressed={f.block?.block_key === b.block_key} onClick={() => f.setBlockKey(b.block_key)}
                  className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs font-bold transition ${f.block?.block_key === b.block_key
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200' : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}>
                  <span>{b.label}</span><span className="dir-ltr">{b.start_at.slice(11, 16)} – {b.end_at.slice(11, 16)}</span>
                </button>
              ))}
            </div>
          ) : f.block?.scheduled && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-between">
              <span>مناوبتك: {f.block.label}</span><span className="dir-ltr">{f.block.start_at.slice(11, 16)} – {f.block.end_at.slice(11, 16)}</span>
            </div>
          )}

          {f.block && (f.objection ? (
            <Notice tone="rose" icon={<AlertCircle className="w-4 h-4" />}>{f.objection}</Notice>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-1.5">{isStart ? 'بداية المناوبة' : 'ساعة المغادرة'}</div>
                  {isStart ? <FixedTime value={f.block.start_at.slice(11, 16)} note="ثابتة" /> : movable}
                </div>
                <div>
                  <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-1.5">{isStart ? 'ساعة الحضور' : 'نهاية المناوبة'}</div>
                  {isStart ? movable : <FixedTime value={f.block.end_at.slice(11, 16)} note="ثابتة" />}
                </div>
              </div>
              {f.window && (
                <Notice tone={f.overLimit ? 'rose' : 'emerald'} icon={<Clock className="w-4 h-4" />}>
                  {f.overLimit ? ROSTER_LIMIT_MESSAGE : <>المدة {formatMinutesToArabic(f.window.minutes)}، يوم {formatDate(f.window.date)} من {f.window.start} إلى {f.window.end}</>}
                </Notice>
              )}
              <SubstituteSelector selectedSubstitute={f.substitute} onSelect={f.setSubstitute}
                label="الموظف البديل (اختياري)" helpText="إن حددته يصله الطلب أولاً، ثم مدير القسم وبديله. وإن تركته فارغاً يصل الطلب إلى المدير مباشرة، وله أن يعيده لتحديد بديل." />
              <input type="text" maxLength={250} value={f.reason} onChange={e => f.setReason(e.target.value)} aria-label="ملاحظة اختيارية" placeholder="ملاحظة (اختياري)"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs" />
            </>
          ))}
        </>
      )}

      <div className="flex items-start gap-2 text-xs font-semibold text-sky-900 dark:text-sky-200">
        <Network className="w-4 h-4 shrink-0 mt-0.5" />
        {f.context.lead_id ? (
          <span>سيوجَّه إلى مدير {f.context.anchor_label}: <b>{f.context.lead_name}</b>{f.context.alternate_name && <> أو بديله <b>{f.context.alternate_name}</b></>}</span>
        ) : <span className="text-rose-600">لم يُحدد مدير القسم في الهيكلية. راجع الإدارة.</span>}
      </div>

      {f.error && f.error !== f.objection && <Notice tone="rose" icon={<AlertCircle className="w-4 h-4" />}>{f.error}</Notice>}
      {f.success && <Notice tone="emerald" icon={<CheckCircle2 className="w-4 h-4" />}>{f.success}</Notice>}

      <button type="button" onClick={f.submit} disabled={f.submitting || f.loading || locked || !f.context.lead_id || Boolean(f.objection)}
        className="w-full py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-sm shadow-lg shadow-indigo-600/25 disabled:opacity-50 flex items-center justify-center gap-2 transition">
        {f.submitting && <Loader2 className="w-4 h-4 animate-spin" />}{f.substitute ? 'إرسال الطلب إلى البديل' : 'إرسال الطلب إلى مدير القسم'}
      </button>

      <TimeOffHistory userId={user?.id} refreshSignal={f.historyTick} />
    </div>
  );
};
