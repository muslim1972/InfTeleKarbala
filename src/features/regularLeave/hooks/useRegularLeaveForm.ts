import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../../context/AuthContext';
import { useEmployeeData } from '../../../hooks/useEmployeeData';
import { supabase } from '../../../lib/supabase';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import { notifyRequestRecipients } from '../../requests/notifyRequestRecipients';
import { blockedSubmission } from '../../requests/submissionAudit';
import type { SubstituteEmployee } from '../../requests/components/SubstituteSelector';
import {
  MAX_REGULAR_DAYS, expectedUnpaidDays, lastLeaveDay, shiftDays, type LeaveShiftKey,
} from '../policy/regularLeavePolicy';
import {
  REGULAR_RETRY_EVENT, fetchActiveRegularLeaves, fetchRegularLeaveContext, fetchRegularLeaveDraft, submitRegularLeave,
  takeRegularLeaveRetry, withdrawRegularLeave, type ActiveRegularLeave, type RegularLeaveContext,
} from '../services/regularLeaveService';

const baghdadToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date());

export type SourceMode = 'edit' | 'need_substitute' | 'substitute_declined';

export function useRegularLeaveForm() {
  const { user } = useAuth();
  const userId = user?.id;
  const { data: employeeData, isLoading: balanceLoading, invalidateCache } = useEmployeeData(userId);
  const balance = employeeData?.financialData?.remaining_leaves_balance as number | undefined;

  const [today] = useState(baghdadToday);
  const [date, setDate] = useState(today);
  const [days, setDays] = useState(1);
  const [picked, setPicked] = useState<LeaveShiftKey[]>([]);
  const [withPay, setWithPay] = useState(true);
  const [substitute, setSubstitute] = useState<SubstituteEmployee | null>(null);
  const [reason, setReason] = useState('');
  const [keptImages, setKeptImages] = useState<string[]>([]);
  const [newImages, setNewImages] = useState<string[]>([]);
  const [source, setSource] = useState<{ id: string; mode: SourceMode } | null>(null);

  const [context, setContext] = useState<RegularLeaveContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<ActiveRegularLeave[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const run = useRef(0);
  const sourceId = source?.id ?? null;

  const loadContext = useCallback(async () => {
    if (!date) return;
    const mine = ++run.current;
    setLoading(true);
    try {
      const next = await fetchRegularLeaveContext(date, sourceId);
      if (mine !== run.current) return;
      setContext(next);
      // يبقى المختار إن كان متاحاً؛ وإن لم يُختر شيء واليوم بشفت واحد فهو المقصود
      const free = next.shifts.filter(s => !s.taken).map(s => s.k);
      setPicked(prev => {
        const kept = prev.filter(k => free.includes(k));
        return kept.length > 0 ? kept : free.length === 1 ? free : [];
      });
    } catch {
      if (mine === run.current) setError('تعذر تحميل بيانات الإجازة. تحقق من الاتصال ثم أعد اختيار التاريخ.');
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [date, sourceId]);

  const loadActive = useCallback(async () => {
    if (!userId) return;
    try { setActive(await fetchActiveRegularLeaves(userId, today)); } catch { /* تبقى القائمة السابقة */ }
  }, [userId, today]);

  useEffect(() => { void loadContext(); }, [loadContext]);
  useEffect(() => { void loadActive(); }, [loadActive]);

  // رد البديل أو المدير يظهر فوراً دون تحديث الصفحة
  useEffect(() => {
    if (!userId) return;
    const channel = supabase.channel(`rlv_form_${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'leave_requests', filter: `user_id=eq.${userId}` }, () => void loadActive())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [userId, loadActive]);

  const reset = useCallback(() => {
    setSource(null);
    setDate(baghdadToday());
    setDays(1);
    setPicked([]);
    setWithPay(true);
    setSubstitute(null);
    setReason('');
    setKeptImages([]);
    setNewImages([]);
    setError(null);
    setFormKey(k => k + 1);
  }, []);

  const loadDraft = useCallback(async (id: string, edit: boolean) => {
    setBusyId(id);
    try {
      const draft = await fetchRegularLeaveDraft(id);
      if (!draft) { toast.error('لم يعد هذا الطلب قابلاً للتعديل'); void loadActive(); return; }
      reset();
      setSuccess(null);
      setSource({ id: draft.id, mode: edit ? 'edit' : draft.need_substitute ? 'need_substitute' : 'substitute_declined' });
      setDate(draft.date);
      setDays(Math.min(MAX_REGULAR_DAYS, Math.max(1, draft.days)));
      setPicked(draft.shifts ?? []);
      setWithPay(draft.with_pay);
      setReason(draft.reason ?? '');
      setKeptImages(draft.images ?? []);
    } catch {
      toast.error('تعذر تحميل بيانات الطلب. حاول مرة أخرى.');
    } finally {
      setBusyId(null);
    }
  }, [loadActive, reset]);

  useEffect(() => {
    const apply = () => {
      const id = takeRegularLeaveRetry();
      if (id) void loadDraft(id, false);
    };
    apply();
    window.addEventListener(REGULAR_RETRY_EVENT, apply);
    return () => window.removeEventListener(REGULAR_RETRY_EVENT, apply);
  }, [loadDraft]);

  const changeDate = useCallback((next: string) => { setDate(next); setError(null); setSuccess(null); }, []);
  const toggleShift = useCallback((k: LeaveShiftKey) => {
    setPicked(prev => (prev.includes(k) ? prev.filter(x => x !== k) : [...prev, k]));
    setError(null);
  }, []);

  const roster = Boolean(context?.is_roster);
  const shifts = useMemo(() => context?.shifts ?? [], [context]);
  const totalDays = roster ? shiftDays(shifts, picked) : days;
  const endDate = roster ? date : lastLeaveDay(date, days);
  const unpaidDays = expectedUnpaidDays(totalDays, balance, withPay);
  const images = useMemo(() => [...keptImages, ...newImages], [keptImages, newImages]);

  const review = useCallback(() => {
    setSuccess(null);
    const stop = (message: string, problem: Parameters<typeof blockedSubmission>[3]) => {
      blockedSubmission(userId, 'regular', date, problem);
      setError(message);
    };
    if (!context) return setError('لم تكتمل بيانات الإجازة بعد. أعد اختيار التاريخ.');
    if (!date) return stop('حدد تاريخ الإجازة', 'required');
    if (date < context.min_date) return stop('يُقبل الطلب بأثر رجعي ضمن الشهر الحالي فقط', 'timing');
    if (roster && shifts.length === 0) return stop('لا مناوبة لك في هذا اليوم، فلا حاجة لإجازة', 'schedule');
    if (roster && picked.length === 0) return stop('اختر الشفت المطلوب', 'required');
    if (!roster && context.off_reason) return stop(`لا تبدأ الإجازة بـ${context.off_reason}`, 'schedule');
    if (!roster && (!Number.isInteger(days) || days < 1 || days > MAX_REGULAR_DAYS)) return stop('مدة الإجازة الاعتيادية من 1 إلى 9 أيام', 'duration');
    if (!reason.trim()) return stop('اكتب سبب الإجازة', 'required');
    if (!context.has_approver) return stop('لم يُحدد مدير القسم أو بديله في الهيكلية. راجع الإدارة.', 'manager');
    if (source?.mode === 'need_substitute' && !substitute) return stop('طلب مديرك تحديد موظف بديل. اختره ثم أرسل الطلب.', 'substitute');
    setError(null);
    setConfirming(true);
  }, [context, date, days, picked, reason, roster, shifts, source, substitute, userId]);

  const submit = useCallback(async () => {
    setSubmitting(true);
    try {
      const result = await submitRegularLeave({
        userId, date, days: roster ? null : days, shifts: roster ? picked : null, withPay, substituteId: substitute?.id ?? null,
        reason, images, source: sourceId,
      });
      if (!result?.success) { setError(result?.message || 'تعذر إرسال الطلب'); return; }
      void notifyRequestRecipients(result.request_id);
      const message = result.message || 'أُرسل الطلب';
      toast.success(message);
      reset();
      setSuccess(message);
      void invalidateCache();
      await Promise.all([loadActive(), loadContext()]);
    } catch (e) {
      setError(formatArabicErrorMessage(e, 'حدث خطأ أثناء إرسال الطلب'));
    } finally {
      setConfirming(false);
      setSubmitting(false);
    }
  }, [userId, date, days, roster, picked, withPay, substitute, reason, images, sourceId, reset, invalidateCache, loadActive, loadContext]);

  const withdraw = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      const result = await withdrawRegularLeave(id);
      if (!result?.success) throw new Error(result?.message);
      if (result.request_id) void notifyRequestRecipients(result.request_id);
      toast.success(result.message || 'تم');
      if (sourceId === id) reset();
      void invalidateCache();
      await Promise.all([loadActive(), loadContext()]);
    } catch (e) {
      toast.error(formatArabicErrorMessage(e, 'تعذر تنفيذ الإلغاء'));
    } finally {
      setBusyId(null);
    }
  }, [sourceId, reset, invalidateCache, loadActive, loadContext]);

  return {
    user, today, financial: employeeData?.financialData, balance, balanceLoading,
    date, changeDate, days, setDays, picked, toggleShift, withPay, setWithPay, substitute, setSubstitute, reason, setReason,
    keptImages, removeKeptImage: (url: string) => setKeptImages(prev => prev.filter(u => u !== url)), setNewImages, formKey,
    context, loading, roster, shifts, totalDays, endDate, unpaidDays, active, source, error, success,
    confirming, setConfirming, submitting, busyId, review, submit, withdraw, reset, edit: (id: string) => loadDraft(id, true),
  };
}
