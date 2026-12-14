/**
 * KioskGuestManager.tsx
 * ─────────────────────────────────────────────────────────────
 * إدارة الموظفين الضيوف المؤقتين على طرفيات البصمة العامة (D215):
 *  - زر مدمج في ترويسة بطاقة الطرفية (+ موظف ضيف)
 *  - بحث آمن ومحصور بموظفي نفس المحافظة عبر RPC السيادية (AAL2)
 *  - عرض شارات الضيوف الحاليين مع إمكانية الإزالة الفورية دون المساس بموقع الموظف الأصلي
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { UserPlus, Search, X, Loader2, CheckCircle2, AlertCircle, Users } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { supabase } from '../../lib/supabase';

export interface KioskGuestItem {
  id: string;
  employee_id: string;
  full_name: string;
  job_number: string;
  has_face: boolean;
}

interface KioskGuestCandidate {
  id: string;
  full_name: string;
  job_number: string;
  dept_text: string;
  has_face: boolean;
}

export const KioskGuestTriggerButton = ({
  isOpen,
  guestsCount,
  onToggle,
}: {
  isOpen: boolean;
  guestsCount: number;
  onToggle: () => void;
}) => (
  <button
    type="button"
    onClick={onToggle}
    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-extrabold border transition-all cursor-pointer shrink-0 ${
      isOpen
        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
        : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/70 hover:bg-indigo-100 dark:hover:bg-indigo-900/60'
    }`}
    title="إضافة أو إدارة موظفين مسموح لهم بالبصمة كضيوف على هذه الطرفية"
  >
    <UserPlus size={13} className="shrink-0" />
    <span>موظف ضيف</span>
    {guestsCount > 0 && (
      <span
        className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${
          isOpen
            ? 'bg-white/20 text-white'
            : 'bg-indigo-600 text-white dark:bg-indigo-500'
        }`}
      >
        {guestsCount}
      </span>
    )}
  </button>
);

export const KioskGuestBadgesRow = ({
  deviceId,
  guests,
  onChanged,
}: {
  deviceId: string;
  guests: KioskGuestItem[];
  onChanged: () => Promise<void> | void;
}) => {
  const [removingId, setRemovingId] = useState<string | null>(null);

  if (!guests || guests.length === 0) return null;

  const handleRemove = async (guest: KioskGuestItem) => {
    setRemovingId(guest.employee_id);
    try {
      const { data, error } = await supabase.rpc('admin_remove_kiosk_guest', {
        p_device_id: deviceId,
        p_employee_id: guest.employee_id,
      });
      if (error) throw error;
      const res = data as any;
      if (!res?.success) throw new Error(res?.message || 'فشل إزالة الضيف');
      toast.success(`تمت إزالة الضيف «${guest.full_name}» من الطرفية`);
      await onChanged();
    } catch (err: any) {
      toast.error(err?.message || 'تعذر إزالة الموظف الضيف');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center gap-1.5 flex-wrap">
      <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-indigo-600 dark:text-indigo-400">
        <Users size={12} className="shrink-0" />
        <span>الضيوف المصرح لهم:</span>
      </span>
      {guests.map((g) => (
        <span
          key={g.id}
          className="inline-flex items-center gap-1.5 bg-indigo-50/90 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/70 text-indigo-900 dark:text-indigo-200 rounded-lg px-2 py-0.5 text-[11px] font-bold"
        >
          <span>{g.full_name}</span>
          {!g.has_face && (
            <span
              className="text-[10px] text-amber-600 dark:text-amber-400 font-extrabold"
              title="لم يثبت بصمة الوجه في حسابه بعد"
            >
              (بلا بصمة وجه)
            </span>
          )}
          <button
            type="button"
            disabled={removingId === g.employee_id}
            onClick={() => handleRemove(g)}
            className="text-rose-500 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300 p-0.5 rounded hover:bg-rose-100/70 dark:hover:bg-rose-900/40 transition-colors cursor-pointer disabled:opacity-50"
            title={`إلغاء استضافة ${g.full_name}`}
          >
            {removingId === g.employee_id ? (
              <Loader2 size={11} className="animate-spin" />
            ) : (
              <X size={11} />
            )}
          </button>
        </span>
      ))}
    </div>
  );
};

export const KioskGuestInlinePanel = ({
  deviceId,
  deviceName,
  onClose,
  onAdded,
}: {
  deviceId: string;
  deviceName: string;
  onClose: () => void;
  onAdded: () => Promise<void> | void;
}) => {
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<KioskGuestCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const runSearch = useCallback(
    async (q: string) => {
      const seq = ++reqSeqRef.current;
      setSearching(true);
      try {
        const { data, error } = await supabase.rpc('admin_search_kiosk_guest_candidates', {
          p_device_id: deviceId,
          p_query: q.trim(),
        });
        if (seq !== reqSeqRef.current) return;
        if (error) throw error;
        const res = data as any;
        if (res?.success) {
          setCandidates(res.candidates || []);
        }
      } catch (err: any) {
        if (seq === reqSeqRef.current) {
          toast.error(err?.message || 'تعذر البحث في قائمة موظفي المحافظة');
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setSearching(false);
        }
      }
    },
    [deviceId]
  );

  useEffect(() => {
    void runSearch(query);
  }, [query, runSearch]);

  const handleAdd = async (cand: KioskGuestCandidate) => {
    setAddingId(cand.id);
    try {
      const { data, error } = await supabase.rpc('admin_add_kiosk_guest', {
        p_device_id: deviceId,
        p_employee_id: cand.id,
      });
      if (error) throw error;
      const res = data as any;
      if (!res?.success) throw new Error(res?.message || 'فشل إضافة الضيف');
      toast.success(res.message || `تمت إضافة «${cand.full_name}» كضيف على الطرفية`);
      setCandidates((prev) => prev.filter((x) => x.id !== cand.id));
      await onAdded();
    } catch (err: any) {
      toast.error(err?.message || 'فشل إضافة الموظف الضيف');
    } finally {
      setAddingId(null);
    }
  };

  return (
    <div className="mt-2.5 bg-indigo-50/60 dark:bg-slate-800/90 border border-indigo-200 dark:border-indigo-800/70 rounded-xl p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-extrabold text-indigo-900 dark:text-indigo-200">
          إضافة موظف ضيف إلى «{deviceName}» (دون تغيير موقعه الأصلي)
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-rose-500 p-1 rounded-lg transition-colors cursor-pointer"
          title="إغلاق البحث"
        >
          <X size={14} />
        </button>
      </div>

      <div className="relative">
        <Search
          size={14}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
        />
        <input
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="ابحث باسم الموظف أو الرقم الوظيفي ضمن المحافظة..."
          className="w-full bg-white dark:bg-slate-900 border border-indigo-200 dark:border-slate-700 rounded-xl pr-8 pl-8 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
            aria-label="مسح البحث"
          >
            <X size={13} />
          </button>
        )}
      </div>

      <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700/60 bg-white dark:bg-slate-900/80 rounded-xl border border-slate-200/80 dark:border-slate-700/70">
        {searching ? (
          <div className="py-4 text-center text-xs text-slate-400 font-bold">
            <Loader2 size={14} className="inline animate-spin ml-1.5 text-indigo-500" />
            جاري البحث...
          </div>
        ) : candidates.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400 font-bold">
            لا توجد نتائج مطابقة غير مضافة.
          </div>
        ) : (
          candidates.map((cand) => (
            <div
              key={cand.id}
              className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
                    {cand.full_name}
                  </span>
                  {cand.job_number && (
                    <span className="text-[10px] font-mono text-slate-400">
                      #{cand.job_number}
                    </span>
                  )}
                  {cand.has_face ? (
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 size={11} />
                      <span>بصمة مسجلة</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                      <AlertCircle size={11} />
                      <span>بلا بصمة وجه</span>
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {cand.dept_text}
                </div>
              </div>

              <button
                type="button"
                disabled={addingId === cand.id}
                onClick={() => handleAdd(cand)}
                className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
              >
                {addingId === cand.id ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <UserPlus size={12} />
                )}
                <span>إضافة</span>
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
