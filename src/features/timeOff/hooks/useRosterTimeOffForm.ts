import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../../context/AuthContext';
import { notifyRequestRecipients } from '../../requests/notifyRequestRecipients';
import type { SubstituteEmployee } from '../../requests/components/SubstituteSelector';
import { cancelTimeOffRequest } from '../services/timeOffService';
import {
  ROSTER_RETRY_EVENT, fetchRosterContext, submitRosterTimeOff, takeRosterRetry, type RosterContext,
} from '../services/rosterTimeOffService';
import {
  ROSTER_LIMIT_MESSAGE, computeRosterWindow, exceedsRosterLimit, rosterBlockObjection, type RosterTimeOffSubtype,
} from '../policy/rosterTimeOffPolicy';

export const baghdadToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date());

export function useRosterTimeOffForm(initial: RosterContext, onSuccess?: () => void) {
  const { user } = useAuth();
  const [today] = useState(baghdadToday);
  const [date, setDate] = useState(today);
  const [context, setContext] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [subtype, setSubtype] = useState<RosterTimeOffSubtype>('shift_start');
  const [blockKey, setBlockKey] = useState<string | null>(null);
  const [time, setTime] = useState('');
  const [substitute, setSubstitute] = useState<SubstituteEmployee | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const run = useRef(0);

  const load = useCallback(async (target: string) => {
    const mine = ++run.current;
    setLoading(true);
    try {
      const next = await fetchRosterContext(target);
      if (mine === run.current) setContext(next);
    } catch {
      if (mine === run.current) {
        setContext(prev => ({ ...prev, blocks: [], requests: [] }));
        setError('تعذر تحميل جدول المناوبة. تحقق من الاتصال ثم أعد اختيار التاريخ.');
      }
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, []);

  const changeDate = useCallback((next: string) => {
    setDate(next);
    setBlockKey(null);
    setError(null);
    setSuccess(null);
    if (next) void load(next);
  }, [load]);

  const changeSubtype = useCallback((next: RosterTimeOffSubtype) => {
    setSubtype(next);
    setTime('');
    setError(null);
    setSuccess(null);
  }, []);

  // اعتذر البديل: نفس الطلب معبأ، والمطلوب بديل آخر فقط
  useEffect(() => {
    let alive = true;
    const apply = async () => {
      const retry = await takeRosterRetry();
      if (!alive || !retry) return;
      changeDate(retry.date);
      setSubtype(retry.subtype);
      setTime(retry.time);
      setSubstitute(null);
      setError('اعتذر البديل السابق. اختر بديلاً آخر ثم أرسل الطلب من جديد.');
    };
    void apply();
    window.addEventListener(ROSTER_RETRY_EVENT, apply);
    return () => { alive = false; window.removeEventListener(ROSTER_RETRY_EVENT, apply); };
  }, [changeDate]);

  const blocks = useMemo(() => context.blocks ?? [], [context.blocks]);
  const block = useMemo(() => {
    const fits = (b: (typeof blocks)[number]) => (subtype === 'shift_start' ? b.can_start : b.can_end);
    return blocks.find(b => b.block_key === blockKey) ?? blocks.find(fits) ?? blocks[0] ?? null;
  }, [blocks, blockKey, subtype]);

  const window_ = useMemo(() => (block ? computeRosterWindow(block, subtype, time) : null), [block, subtype, time]);
  const objection = block ? rosterBlockObjection(block, subtype) : null;
  const overLimit = Boolean(window_ && !objection && exceedsRosterLimit(window_.minutes));

  const submit = useCallback(async () => {
    setSuccess(null);
    if (!block) return setError('اختر تاريخ الزمنية أولاً');
    if (objection) return setError(objection);
    if (!window_) return setError(subtype === 'shift_start' ? 'حدد ساعة الحضور' : 'حدد ساعة المغادرة');
    if (overLimit) return setError(ROSTER_LIMIT_MESSAGE);
    if (!substitute) return setError('حدد الموظف البديل، فلا يجوز ترك مقر العمل فارغاً');
    setError(null);
    setSubmitting(true);
    try {
      const result = await submitRosterTimeOff({
        userId: user?.id, date, blockKey: block.block_key, subtype, time, substituteId: substitute.id, reason,
      });
      if (!result?.success) return setError(result?.message || 'تعذر إرسال الطلب');
      void notifyRequestRecipients(result.request_id);
      const message = result.message || 'أُرسل الطلب إلى البديل';
      toast.success(message);
      setSuccess(message);
      setTime('');
      setSubstitute(null);
      setReason('');
      setHistoryTick(t => t + 1);
      await load(date);
      onSuccess?.();
    } catch (e: any) {
      setError(e?.message || 'حدث خطأ أثناء إرسال الطلب');
    } finally {
      setSubmitting(false);
    }
  }, [block, objection, window_, overLimit, substitute, subtype, user?.id, date, time, reason, load, onSuccess]);

  const cancel = useCallback(async (id: string) => {
    setCancelingId(id);
    try {
      await cancelTimeOffRequest(id);
      toast.success('أُرسل طلب إلغاء الزمنية');
      setHistoryTick(t => t + 1);
      await load(date);
    } catch (e: any) {
      toast.error(e?.message || 'تعذر إلغاء الزمنية');
    } finally {
      setCancelingId(null);
    }
  }, [date, load]);

  return {
    today, date, changeDate, context, loading, subtype, changeSubtype, blocks, block, setBlockKey, time, setTime,
    substitute, setSubstitute, reason, setReason, window: window_, objection, overLimit, error, success,
    submitting, submit, cancelingId, cancel, historyTick,
  };
}
