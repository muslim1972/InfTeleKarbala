import { useState, useEffect, useCallback, useMemo } from 'react';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../../context/AuthContext';
import { supabase } from '../../../lib/supabase';
import { notifyRequestRecipients } from '../../requests/notifyRequestRecipients';
import { temporaryWorkHoursService, resolveEffectiveDutyWindows } from '../../attendance';
import {
  DEFAULT_MORNING_WINDOWS,
  computeMorningEffectiveTimes,
  validateMorningTimeOff,
  isActiveTopCardRequest,
  type MorningTimeOffSubtype,
  type MorningDutyWindowsInput,
} from '../policy/timeOffPolicy';
import {
  fetchMyApprovers,
  submitMorningTimeOff,
  cancelTimeOffRequest,
  type TofApproversInfo,
} from '../services/timeOffService';

interface ScheduleDayInput {
  day_of_week: number;
  start_time: string | null;
  end_time: string | null;
  is_rest_day?: boolean | null;
}

export interface ActiveMorningRequest {
  id: string;
  time_duration_minutes: number | null;
  time_off_subtype: MorningTimeOffSubtype | null;
  reason: string | null;
  status: string;
  start_date: string;
  leave_start_time: string | null;
  leave_end_time: string | null;
  cancellation_status: string | null;
  starts_at?: string | null;
  modification_type?: string | null;
}

const WEEKDAY_NAMES_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function useTimeOffForm(onSuccess?: () => void) {
  const { user } = useAuth();
  const todayStr = useMemo(
    () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date()),
    []
  );

  const [subtype, setSubtype] = useState<MorningTimeOffSubtype>('shift_start');
  const [requestDate, setRequestDate] = useState<string>(todayStr);
  const [leaveTime, setLeaveTime] = useState<string>('');
  const [returnTime, setReturnTime] = useState<string>('');
  const [reason, setReason] = useState<string>('');

  const [approvers, setApprovers] = useState<TofApproversInfo | null>(null);
  const [loadingApprovers, setLoadingApprovers] = useState(true);
  const [isSpecialSchedule, setIsSpecialSchedule] = useState(false);
  const [scheduleDays, setScheduleDays] = useState<Record<number, ScheduleDayInput>>({});
  const [weekendDays, setWeekendDays] = useState<string[]>(['Friday', 'Saturday']);
  const [holidayName, setHolidayName] = useState<string | null>(null);
  const [dutyWindows, setDutyWindows] = useState<MorningDutyWindowsInput>(DEFAULT_MORNING_WINDOWS);

  const [dayRequests, setDayRequests] = useState<ActiveMorningRequest[]>([]);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [historyTick, setHistoryTick] = useState(0);

  // تحميل سلسلة التوجيه + جدول الدوام + عطلة الأسبوع
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadingApprovers(true);
      try {
        const [appInfo, { data: prof }, { data: settings }] = await Promise.all([
          fetchMyApprovers(),
          supabase.from('profiles').select('work_schedule_id').eq('id', user.id).single(),
          supabase.from('attendance_settings').select('weekend_days').limit(1).maybeSingle(),
        ]);
        if (cancelled) return;
        setApprovers(appInfo);
        if (Array.isArray(settings?.weekend_days) && settings.weekend_days.length > 0) {
          setWeekendDays(settings.weekend_days);
        }
        if (prof?.work_schedule_id) {
          const { data: ws } = await supabase
            .from('work_schedules')
            .select('type, name, days:work_schedule_days(day_of_week, start_time, end_time, is_rest_day)')
            .eq('id', prof.work_schedule_id)
            .single();
          if (!cancelled && ws) {
            setIsSpecialSchedule(ws.type === 'special' || Boolean(ws.name?.includes('دوام خاص')));
            const map: Record<number, ScheduleDayInput> = {};
            if (Array.isArray(ws.days)) {
              for (const d of ws.days) {
                if (typeof d.day_of_week === 'number') map[d.day_of_week] = d;
              }
            }
            setScheduleDays(map);
          }
        }
      } catch (e) {
        console.error('useTimeOffForm init:', e);
      } finally {
        if (!cancelled) setLoadingApprovers(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  // تحميل العطلة الرسمية وأوقات الدوام الفعلي لتاريخ الطلب
  useEffect(() => {
    if (!requestDate) return;
    let cancelled = false;
    (async () => {
      try {
        const [holRes, eff] = await Promise.all([
          supabase
            .from('official_holidays')
            .select('name')
            .lte('start_date', requestDate)
            .gte('end_date', requestDate)
            .limit(1),
          temporaryWorkHoursService.getEffectiveWorkHoursForDate(
            requestDate,
            user?.governorate || 'karbala'
          ),
        ]);
        if (cancelled) return;
        setHolidayName(holRes.data?.[0]?.name || null);
        if (eff) {
          const resolved = resolveEffectiveDutyWindows(eff);
          const toHHMM = (mins: number) =>
            `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
          setDutyWindows({
            fixedMorningStart: resolved.morningStart,
            fixedMorningGraceStart: toHHMM(resolved.morningOnTimeLimitMinutes),
            fixedMorningEnd: resolved.morningEnd,
            fixedMorningGraceEnd: toHHMM(resolved.morningEarlyLeaveLimitMinutes),
          });
        } else {
          setDutyWindows(DEFAULT_MORNING_WINDOWS);
        }
      } catch {
        if (!cancelled) {
          setHolidayName(null);
          setDutyWindows(DEFAULT_MORNING_WINDOWS);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [requestDate, user?.governorate]);

  // جلب طلبات اليوم المختار
  const reloadDayRequests = useCallback(async () => {
    if (!user || !requestDate) return;
    const { data } = await supabase
      .from('leave_requests')
      .select('id, time_duration_minutes, time_off_subtype, reason, status, start_date, leave_start_time, leave_end_time, cancellation_status, starts_at, modification_type')
      .eq('user_id', user.id)
      .eq('leave_type', 'time_off')
      .eq('start_date', requestDate)
      .in('status', ['pending', 'approved']);
    const active = ((data as ActiveMorningRequest[]) || []).filter(
      r => r.cancellation_status !== 'approved'
    );
    setDayRequests(active);
  }, [user, requestDate]);

  useEffect(() => {
    reloadDayRequests();
  }, [reloadDayRequests]);

  const dow = useMemo(() => {
    if (!requestDate) return -1;
    const [y, m, d] = requestDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }, [requestDate]);

  const daySchedule = dow >= 0 ? scheduleDays[dow] : undefined;

  const shiftStart = useMemo(() => {
    if (isSpecialSchedule && daySchedule?.start_time) return daySchedule.start_time.slice(0, 5);
    return dutyWindows.fixedMorningStart;
  }, [isSpecialSchedule, daySchedule, dutyWindows]);

  const shiftEnd = useMemo(() => {
    if (isSpecialSchedule && daySchedule?.end_time) return daySchedule.end_time.slice(0, 5);
    return dutyWindows.fixedMorningEnd;
  }, [isSpecialSchedule, daySchedule, dutyWindows]);

  const dayBlockedReason = useMemo(() => {
    if (!requestDate) return null;
    if (holidayName) return `تاريخ الإجازة يصادف عطلة رسمية (${holidayName})`;
    if (dow >= 0 && weekendDays.includes(WEEKDAY_NAMES_EN[dow])) {
      return 'تاريخ الإجازة يقع في أيام العطلة الأسبوعية';
    }
    if (daySchedule?.is_rest_day) {
      return 'اليوم المحدد هو يوم استراحة في جدول دوامك';
    }
    return null;
  }, [requestDate, holidayName, dow, weekendDays, daySchedule]);

  const { effectiveLeaveTime, effectiveReturnTime, durationMinutes } = useMemo(
    () =>
      computeMorningEffectiveTimes(
        subtype,
        leaveTime,
        returnTime,
        shiftStart,
        shiftEnd,
        isSpecialSchedule,
        dutyWindows
      ),
    [subtype, leaveTime, returnTime, shiftStart, shiftEnd, isSpecialSchedule, dutyWindows]
  );

  const existingMinutes = useMemo(
    () => dayRequests.reduce((sum, r) => sum + (r.time_duration_minutes || 0), 0),
    [dayRequests]
  );

  const getBaghdadMinutes = () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Baghdad',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const h = Number(parts.find(p => p.type === 'hour')?.value || '0');
    const m = Number(parts.find(p => p.type === 'minute')?.value || '0');
    return (h === 24 ? 0 : h) * 60 + m;
  };
  const [nowMinutes, setNowMinutes] = useState<number>(getBaghdadMinutes);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMinutes(getBaghdadMinutes());
    }, 60000);
    return () => window.clearInterval(id);
  }, []);

  // R7: الطلبات الظاهرة أعلى الواجهة فقط (تختفي المرفوضة، وتختفي المعتمدة بعد انقضاء ساعة العودة)
  const visibleTopRequests = useMemo(
    () => dayRequests.filter(r => isActiveTopCardRequest(r, todayStr, nowMinutes)),
    [dayRequests, todayStr, nowMinutes]
  );

  const validation = useMemo(
    () =>
      validateMorningTimeOff({
        requestDate,
        subtype,
        effectiveLeaveTime,
        effectiveReturnTime,
        shiftStart,
        shiftEnd,
        durationMinutes,
        existingMinutes,
        dayBlockedReason,
        isDirector: approvers?.is_director,
      }),
    [
      requestDate,
      subtype,
      effectiveLeaveTime,
      effectiveReturnTime,
      shiftStart,
      shiftEnd,
      durationMinutes,
      existingMinutes,
      dayBlockedReason,
      approvers?.is_director,
    ]
  );

  const handleSubtypeChange = useCallback((next: MorningTimeOffSubtype) => {
    setSubtype(next);
    setLeaveTime('');
    setReturnTime('');
    setError(null);
    setSuccessMessage(null);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (!validation.valid) {
      setError(validation.error);
      return;
    }
    setError(null);
    setSuccessMessage(null);
    setSubmitting(true);
    try {
      const res = await submitMorningTimeOff({
        userId: user?.id,
        date: requestDate,
        subtype,
        startTime: effectiveLeaveTime,
        endTime: effectiveReturnTime,
        reason,
      });
      if (!res?.success) {
        setError(res?.message || 'تعذر إرسال الطلب');
        return;
      }
      if (res.request_id) {
        void notifyRequestRecipients(res.request_id);
      }
      toast.success(res.message || 'تم إرسال طلب الإجازة الزمنية بنجاح');
      setSuccessMessage(res.message || 'تم إرسال طلب الإجازة الزمنية بنجاح');
      setLeaveTime('');
      setReturnTime('');
      setReason('');
      setHistoryTick(t => t + 1);
      await reloadDayRequests();
      onSuccess?.();
    } catch (e: any) {
      setError(e?.message || 'حدث خطأ أثناء إرسال الطلب');
    } finally {
      setSubmitting(false);
    }
  }, [
    validation,
    requestDate,
    subtype,
    effectiveLeaveTime,
    effectiveReturnTime,
    reason,
    reloadDayRequests,
    onSuccess,
  ]);

  const handleCancelRequest = useCallback(
    async (reqId: string) => {
      setCancelingId(reqId);
      try {
        await cancelTimeOffRequest(reqId);
        toast.success('تم إرسال طلب إلغاء الإجازة الزمنية بنجاح');
        setHistoryTick(t => t + 1);
        await reloadDayRequests();
      } catch (e: any) {
        toast.error(e?.message || 'تعذر إلغاء الإجازة');
      } finally {
        setCancelingId(null);
      }
    },
    [reloadDayRequests]
  );

  return {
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
    setError,
    successMessage,
    setSuccessMessage,
    handleSubmit,
    historyTick,
  };
}
