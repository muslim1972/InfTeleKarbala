import { invalidSubmission, blockedSubmission, submitTracked } from '../submissionAudit';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
/**
 * TimeOffRequestForm.tsx
 * نموذج طلب الإجازة الزمنية المتقدم — يدعم 3 أنواع فرعية:
 *   A) وسط الدوام (mid_shift)   — بصمتين: مغادرة + عودة
 *   B) بداية الدوام (shift_start) — بصمة عودة فقط (الخروج = بداية الدوام)
 *   C) نهاية الدوام (shift_end)   — بصمة مغادرة فقط (العودة = نهاية الدوام)
 *
 * القواعد المطبقة من ممارسات Vercel:
 *  - rerender-functional-setstate  : functional setState for stable callbacks
 *  - bundle-conditional            : heavy validators only run on submit
 *  - js-early-exit                 : guard clauses throughout
 *  - rerender-derived-state-no-effect : derive state during render
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Clock, AlertCircle, CheckCircle, Network, UserCheck, Loader2, AlertTriangle, X, CalendarDays, Trash2, Sparkles, Lock, ShieldCheck } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../../context/AuthContext';
import { supabase } from '../../../lib/supabase';
import { sendPushNotification } from '../../../services/notifications';
import { SubstituteSelector, type SubstituteEmployee } from './SubstituteSelector';
import { temporaryWorkHoursService, resolveEffectiveDutyWindows } from '../../../features/attendance';
import {
  buildDutyTimeWindows,
  DEFAULT_DUTY_WINDOWS,
  evaluateTimeOffScheduleForDate,
  getPrevDateStr,
  getSafeDayOfWeek,
  isForbiddenNightSecondHalf,
  type ConnectedShiftBlock,
  type DutyTimeWindows,
  type ScheduleDayInput,
} from '../utils/rosterTimeOffRules';

// ── Types ───────────────────────────────────────────────────────────────────
type TimeOffSubtype = 'mid_shift' | 'shift_start' | 'shift_end';

interface SubtypeConfig {
  label: string;
  icon: string;
  hint: string;
  showLeaveTime: boolean;  // حقل ساعة الخروج/المغادرة
  showReturnTime: boolean; // حقل ساعة العودة
}

// ── Subtype configurations ── hoisted outside component ─────────────────────
const SUBTYPE_CONFIGS: Record<TimeOffSubtype, SubtypeConfig> = {
  mid_shift: {
    label: 'وسط الدوام',
    icon: '🔄',
    hint: 'يحتاج بصمتين: مغادرة + عودة. الحد الأقصى ساعتان، وإلا تتحول لإجازة اعتيادية ليوم واحد.',
    showLeaveTime: true,
    showReturnTime: true,
  },
  shift_start: {
    label: 'بداية الدوام',
    icon: '🌅',
    hint: 'الخروج هو وقت بداية الدوام الرسمي. حدد ساعة العودة فقط. الحد الأقصى ساعتان، وإلا تتحول لإجازة اعتيادية ليوم واحد.',
    showLeaveTime: false,
    showReturnTime: true,
  },
  shift_end: {
    label: 'نهاية الدوام',
    icon: '🌇',
    hint: 'حدد ساعة المغادرة فقط. العودة هي نهاية الدوام الرسمي. الحد الأقصى ساعتان، وإلا تتحول لإجازة اعتيادية ليوم واحد.',
    showLeaveTime: true,
    showReturnTime: false,
  },
};

const MAX_DURATION_MINUTES = 120;

// ── Helpers ── hoisted outside component ────────────────────────────────────
function timeToMinutes(time: string): number {
  if (!time) return 0;
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function getRelativeMins(timeStr: string, startStr: string, endStr: string): number {
  if (!timeStr) return 0;
  const mins = timeToMinutes(timeStr);
  const start = timeToMinutes(startStr);
  const end = timeToMinutes(endStr);
  
  if (end < start) { // Shift crosses midnight
    if (mins < start && mins <= end + 240) { 
        return mins + 1440;
    }
  }
  return mins;
}

function isRangeWithinShift(leaveStr: string, returnStr: string, startStr: string, endStr: string): boolean {
  if (!leaveStr || !startStr || !endStr) return false;
  const l = getRelativeMins(leaveStr, startStr, endStr);
  const s = getRelativeMins(startStr, startStr, endStr);
  let e = getRelativeMins(endStr, startStr, endStr);
  if (e <= s) e += 1440;

  if (!returnStr) {
    return l >= s && l < e;
  }

  let r = getRelativeMins(returnStr, startStr, endStr);
  if (r <= l && e > 1440) r += 1440;

  return l >= s && l < e && r > l && r <= e;
}

function formatDurationText(mins: number): string {
  if (mins <= 0) return '—';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h} ساعة و ${m} دقيقة`;
  if (h > 0) return h === 1 ? 'ساعة واحدة' : h === 2 ? 'ساعتان' : `${h} ساعات`;
  return `${m} دقيقة`;
}

// ── Props ───────────────────────────────────────────────────────────────────
interface Props {
  onSuccess?: () => void;
}

interface ManagerInfo {
  id: string;
  name: string;
  names?: string[];
  isTopManagerSelf?: boolean;
}

const TimeOffRequestForm: React.FC<Props> = ({ onSuccess }) => {
  const { user } = useAuth();

  // تاريخ اليوم ووقته بتوقيت بغداد المعتمد (وليس UTC) لتفادي انزياح التاريخ ليلاً
  const todayStr = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date()), []);

  const [nowTick, setNowTick] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 15000);
    return () => window.clearInterval(t);
  }, []);
  const nowClock = useMemo(() => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Baghdad',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(nowTick));
    const h = parts.find(p => p.type === 'hour')?.value || '00';
    const m = parts.find(p => p.type === 'minute')?.value || '00';
    return `${h === '24' ? '00' : h}:${m}`;
  }, [nowTick]);

  // ── Form state ────────────────────────────────────────────────────────────
  const [subtype, setSubtype] = useState<TimeOffSubtype>('mid_shift');
  const [requestDate, setRequestDate] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date()));
  const [leaveTime, setLeaveTime] = useState('');   // ساعة الخروج/المغادرة
  const [returnTime, setReturnTime] = useState('');  // ساعة العودة

  // ── الإجازات الزمنية المسجلة مسبقاً لنفس التاريخ (لفحص وتعديل/إلغاء الطلب القائم) ──
  const [existingMinutes, setExistingMinutes] = useState(0);
  const [existingRequests, setExistingRequests] = useState<any[]>([]);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [loadingExisting, setLoadingExisting] = useState(false);

  // ── Schedule state ────────────────────────────────────────────────────────
  const [isRosterSchedule, setIsRosterSchedule] = useState(false);
  const [isSpecialSchedule, setIsSpecialSchedule] = useState(false);
  const [allScheduleDays, setAllScheduleDays] = useState<Record<number, ScheduleDayInput>>({});
  const [weekendDays, setWeekendDays] = useState<string[]>(['Friday', 'Saturday']);
  const [holidayName, setHolidayName] = useState<string | null>(null);
  const [dutyWindows, setDutyWindows] = useState<DutyTimeWindows>(DEFAULT_DUTY_WINDOWS);
  const [loadingSchedule, setLoadingSchedule] = useState(true);
  const [selectedBlockKey, setSelectedBlockKey] = useState<ConnectedShiftBlock['key'] | null>(null);
  const [substitute, setSubstitute] = useState<SubstituteEmployee | null>(null);

  const effectiveTargetDate = requestDate || todayStr;
  const scheduleEval = useMemo(() => {
    const todayDow = getSafeDayOfWeek(effectiveTargetDate);
    const prevDow = getSafeDayOfWeek(getPrevDateStr(effectiveTargetDate));
    return evaluateTimeOffScheduleForDate({
      dateStr: effectiveTargetDate,
      todayStr,
      nowClock,
      isRosterSchedule,
      isSpecialSchedule,
      todayScheduleDay: allScheduleDays[todayDow] || null,
      prevScheduleDay: allScheduleDays[prevDow] || null,
      holidayName,
      weekendDays,
      windows: dutyWindows,
    });
  }, [effectiveTargetDate, todayStr, nowClock, isRosterSchedule, isSpecialSchedule, allScheduleDays, holidayName, weekendDays, dutyWindows]);

  const selectedBlock = useMemo<ConnectedShiftBlock | null>(() => {
    if (!scheduleEval.blocks.length) return null;
    return scheduleEval.blocks.find(b => b.key === selectedBlockKey) || scheduleEval.blocks[0];
  }, [scheduleEval.blocks, selectedBlockKey]);

  const shiftStart = selectedBlock?.start || (isRosterSchedule ? dutyWindows.rosterMorningStart : dutyWindows.fixedMorningStart);
  const shiftEnd = selectedBlock?.end || (isRosterSchedule ? dutyWindows.rosterMorningEnd : dutyWindows.fixedMorningEnd);

  // فرض التحويل التلقائي الذكي عند تغيّر الجدول أو الشفتات المتصلة
  useEffect(() => {
    if (!isRosterSchedule || loadingSchedule) return;
    if (!selectedBlock) {
      if (subtype === 'mid_shift') setSubtype('shift_start');
      return;
    }
    if (subtype === 'mid_shift') {
      setSubtype(!selectedBlock.allowStart && selectedBlock.allowEnd ? 'shift_end' : 'shift_start');
      return;
    }
    if (subtype === 'shift_start' && !selectedBlock.allowStart && selectedBlock.allowEnd) {
      setSubtype('shift_end');
      setLeaveTime('');
      setReturnTime('');
      return;
    }
    if (subtype === 'shift_end' && !selectedBlock.allowEnd && selectedBlock.allowStart) {
      setSubtype('shift_start');
      setLeaveTime('');
      setReturnTime('');
    }
  }, [isRosterSchedule, loadingSchedule, selectedBlock, subtype]);

  // ── UI state ──────────────────────────────────────────────────────────────
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [successConverted, setSuccessConverted] = useState(false); // نجاح عبر التحويل لإجازة اعتيادية
  const [showConfirm, setShowConfirm] = useState(false);

  // ── التحذيرات الذكية المبكرة (بانتظار لا شيء — تظهر لحظة إدخال المستخدم) ──
  // قائمة تحذيرات متراكمة — لا تمنع الإرسال في بيئة التجربة، وتبقى ظاهرة للمستخدم حتى يعرف أن النظام اعترض
  const [warnings, setWarnings] = useState<string[]>([]);

  const pushWarning = useCallback((msg: string) => {
    setWarnings(prev => prev.includes(msg) ? prev : [...prev, msg]);
  }, []);
  const clearWarnings = useCallback(() => setWarnings([]), []);
  const removeWarningByPrefix = useCallback((prefix: string) => {
    setWarnings(prev => prev.filter(w => !w.startsWith(prefix)));
  }, []);

  // ── Manager / routing state ───────────────────────────────────────────────
  const [managerInfo, setManagerInfo] = useState<ManagerInfo | null>(null);
  const [supervisorId, setSupervisorId] = useState<string | null>(null);
  const [approvalChain, setApprovalChain] = useState<string[]>([]);
  const [loadingManager, setLoadingManager] = useState(true);

  // ── جلب الإجازات الزمنية المسجلة لنفس التاريخ (pending/approved) مع عزل سقف كل كتلة ──
  const fetchExistingForDate = useCallback(async (targetDate: string) => {
    if (!user || !targetDate) {
      setExistingMinutes(0);
      setExistingRequests([]);
      return;
    }
    setLoadingExisting(true);
    try {
      const { data } = await supabase
        .from('leave_requests')
        .select('id, time_duration_minutes, time_off_subtype, reason, status, start_date, leave_start_time, leave_end_time, modification_type, cancellation_status')
        .eq('user_id', user.id)
        .eq('leave_type', 'time_off')
        .in('status', ['pending', 'approved'])
        .eq('start_date', targetDate);
      const activeRows = (data || []).filter((r: any) => r.cancellation_status !== 'approved');
      setExistingRequests(activeRows);

      let relevantRows = activeRows;
      if (isRosterSchedule && selectedBlock) {
        relevantRows = activeRows.filter((r: any) => selectedBlock.containsTime(r.leave_start_time || ''));
      }

      const total = relevantRows.reduce((s: number, r: any) => s + (r.time_duration_minutes || 0), 0);
      setExistingMinutes(total);
    } catch {
      setExistingMinutes(0);
      setExistingRequests([]);
    } finally {
      setLoadingExisting(false);
    }
  }, [user, isRosterSchedule, selectedBlock]);

  useEffect(() => {
    fetchExistingForDate(requestDate || todayStr);
  }, [fetchExistingForDate, requestDate, todayStr]);

  const handleCancelTimeOff = async (reqId: string) => {
    if (!window.confirm('هل أنت متأكد من رغبتك في إلغاء هذه الإجازة الزمنية؟')) return;
    setCancellingId(reqId);
    try {
      const { error: rpcError } = await supabase.rpc('modify_leave_request', {
        p_request_id: reqId,
        p_modification_type: 'canceled',
        p_cancellation_reason: 'طلب إلغاء من قبل الموظف'
      });
      if (rpcError) throw rpcError;
      toast.success('تم إرسال طلب إلغاء الإجازة الزمنية بنجاح');
      fetchExistingForDate(requestDate || todayStr);
    } catch (err: any) {
      toast.error(err.message || 'تعذر إلغاء الإجازة');
    } finally {
      setCancellingId(null);
    }
  };

  // ── Derived: effective times based on subtype ─────────────────────────────
  const effectiveLeaveTime = useMemo(() => {
    if (subtype === 'shift_start') {
      if (isRosterSchedule) return shiftStart;
      if (!isSpecialSchedule && shiftStart === dutyWindows.fixedMorningStart) {
        return dutyWindows.fixedMorningGraceStart;
      }
      return shiftStart;
    }
    return leaveTime;
  }, [subtype, shiftStart, leaveTime, isRosterSchedule, isSpecialSchedule, dutyWindows]);

  const effectiveReturnTime = useMemo(() => {
    if (subtype === 'shift_end') {
      if (isRosterSchedule) return shiftEnd;
      if (!isSpecialSchedule && shiftEnd === dutyWindows.fixedMorningEnd) {
        return dutyWindows.fixedMorningGraceEnd;
      }
      return shiftEnd;
    }
    return returnTime;
  }, [subtype, shiftEnd, returnTime, isRosterSchedule, isSpecialSchedule, dutyWindows]);

  // ── Derived: duration in minutes ──────────────────────────────────────────
  const leaveRelative = useMemo(() => getRelativeMins(effectiveLeaveTime, shiftStart, shiftEnd), [effectiveLeaveTime, shiftStart, shiftEnd]);
  const returnRelative = useMemo(() => getRelativeMins(effectiveReturnTime, shiftStart, shiftEnd), [effectiveReturnTime, shiftStart, shiftEnd]);

  const durationMinutes = useMemo(() => {
    if (!effectiveLeaveTime || !effectiveReturnTime) return 0;
    const diff = returnRelative - leaveRelative;
    return diff > 0 ? diff : 0;
  }, [effectiveLeaveTime, effectiveReturnTime, leaveRelative, returnRelative]);

  // المجموع التراكمي: مدة هذا الطلب + مدد الإجازات الزمنية المسجلة لنفس التاريخ (منع تلفيق الفترتين)
  const cumulativeMinutes = existingMinutes + durationMinutes;
  const exceedsLimit = cumulativeMinutes > MAX_DURATION_MINUTES;
  const subtypeConfig = SUBTYPE_CONFIGS[subtype];

  // ── الذكاء الكاشف للكتلة المناسبة (عند وجود كتلتين منفصلتين مثل صباحي + خفر) ──
  const suggestedRosterShift = useMemo(() => {
    if (!isRosterSchedule || scheduleEval.blocks.length <= 1) return null;
    if (!effectiveLeaveTime || !selectedBlock) return null;

    const fitsCurrent = isRangeWithinShift(
      effectiveLeaveTime,
      effectiveReturnTime || '',
      selectedBlock.start,
      selectedBlock.end
    );
    if (fitsCurrent) return null;

    for (const b of scheduleEval.blocks) {
      if (b.key === selectedBlock.key) continue;
      if (isRangeWithinShift(effectiveLeaveTime, effectiveReturnTime || '', b.start, b.end)) {
        return b;
      }
    }
    return null;
  }, [isRosterSchedule, scheduleEval.blocks, selectedBlock, effectiveLeaveTime, effectiveReturnTime]);

  // ── Fetch manager + schedule (all 7 days + weekend_days) ──────────────
  useEffect(() => {
    if (!user) return;

    let cancelled = false;
    const fetchManagerAndSchedule = async () => {
      try {
        setLoadingManager(true);
        setLoadingSchedule(true);
        const [{ data: profile }, { data: settingsRow }] = await Promise.all([
          supabase
            .from('profiles')
            .select('department_id, work_schedule_id, governorate')
            .eq('id', user.id)
            .single(),
          supabase
            .from('attendance_settings')
            .select('weekend_days')
            .limit(1)
            .maybeSingle(),
        ]);

        if (cancelled) return;
        if (Array.isArray(settingsRow?.weekend_days) && settingsRow.weekend_days.length > 0) {
          setWeekendDays(settingsRow.weekend_days);
        }

        let isRoster = false;
        let isSpecial = false;
        const daysMap: Record<number, ScheduleDayInput> = {};

        if (profile?.work_schedule_id) {
          const { data: ws } = await supabase
            .from('work_schedules')
            .select('type, name, days:work_schedule_days(day_of_week, start_time, end_time, is_morning, is_evening, is_night, is_rest_day)')
            .eq('id', profile.work_schedule_id)
            .single();
          if (ws?.type === 'roster' || ws?.name?.includes('مناوب') || ws?.name?.includes('خفر')) {
            isRoster = true;
          } else if (ws?.type === 'special' || ws?.name?.includes('دوام خاص')) {
            isSpecial = true;
          }
          if (Array.isArray(ws?.days)) {
            for (const d of ws.days) {
              if (typeof d.day_of_week === 'number') {
                daysMap[d.day_of_week] = d;
              }
            }
          }
        }

        if (!cancelled) {
          setIsRosterSchedule(isRoster);
          setIsSpecialSchedule(isSpecial);
          setAllScheduleDays(daysMap);
          setLoadingSchedule(false);
        }

        if (cancelled) return;

        // استدعاء دالة العقل المركزي لحساب سلسلة الصعود الهرمي
        const { data: chainRows, error: chainErr } = await supabase
          .rpc('core_resolve_approval_chain', { p_user_id: user.id });

        if (chainErr) {
          console.error("TimeOffRequestForm: Error calling core_resolve_approval_chain:", chainErr);
          setLoadingManager(false);
          return;
        }

        if (cancelled) return;

        if (chainRows && chainRows.length > 0) {
          const chain = chainRows.map((r: any) => r.manager_id);
          const names = chainRows.map((r: any) => `مدير ${r.dept_name}`);
          const displayNames = names.join(' ⬅️ ');
          const isTopSelf = chain.length === 1 && chain[0] === user.id;

          setManagerInfo({
            id: chain[0],
            name: isTopSelf ? 'نفسه (مسؤول أعلى)' : displayNames,
            names: names,
            isTopManagerSelf: isTopSelf
          });
          setSupervisorId(chain[0]);
          setApprovalChain(chain);
        } else {
          setManagerInfo(null);
          setSupervisorId(null);
          setApprovalChain([]);
        }
      } catch (e) {
        console.error('TimeOffRequestForm: fetchManagerAndSchedule error', e);
      } finally {
        if (!cancelled) {
          setLoadingManager(false);
          setLoadingSchedule(false);
        }
      }
    };

    fetchManagerAndSchedule();
    return () => { cancelled = true; };
  }, [user]);

  // ── تحميل العطلة الرسمية وأوقات الدوام الفعلية (بما فيها الأوامر المؤقتة) لتاريخ الطلب ──
  useEffect(() => {
    const targetDate = requestDate || todayStr;
    if (!targetDate) return;
    let cancelled = false;
    (async () => {
      try {
        const [holRes, effOverride] = await Promise.all([
          !isRosterSchedule
            ? supabase
                .from('official_holidays')
                .select('name')
                .lte('start_date', targetDate)
                .gte('end_date', targetDate)
                .limit(1)
            : Promise.resolve({ data: null } as any),
          temporaryWorkHoursService.getEffectiveWorkHoursForDate(
            targetDate,
            user?.governorate || 'karbala'
          ),
        ]);
        if (cancelled) return;
        const holName = holRes?.data && holRes.data.length > 0 ? holRes.data[0].name : null;
        setHolidayName(holName);
        if (effOverride) {
          setDutyWindows(buildDutyTimeWindows(resolveEffectiveDutyWindows(effOverride)));
        } else {
          setDutyWindows(DEFAULT_DUTY_WINDOWS);
        }
      } catch {
        if (!cancelled) {
          setHolidayName(null);
          setDutyWindows(DEFAULT_DUTY_WINDOWS);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [requestDate, todayStr, isRosterSchedule, user?.governorate]);



  // ── Reset fields when subtype changes ─────────────────────────────────────
  const handleSubtypeChange = useCallback((newSubtype: TimeOffSubtype) => {
    setSubtype(newSubtype);
    setLeaveTime('');
    setReturnTime('');
    setError(null);
    clearWarnings();
  }, [clearWarnings]);

  // ── المحرك الذكي للتحذيرات المبكرة — يتحسس جدول الدوام والمناوبة والعطل لحظياً ──
  useEffect(() => {
    if (!requestDate || loadingSchedule) return;
    setWarnings([]);

    if (scheduleEval.dayBlockedReason) {
      pushWarning(scheduleEval.dayBlockedReason);
    }

    if (requestDate < todayStr) {
      pushWarning(`تاريخ الإجازة ${requestDate} هو تاريخ ماضٍ — لا يمكن تقديم إجازة لتاريخ ماضٍ.`);
    }
  }, [requestDate, todayStr, loadingSchedule, scheduleEval.dayBlockedReason, pushWarning]);

  // ── تحذيرات فورية لساعات (عند blur لكل حقل من حقول الوقت) ──
  const validateTimeEarly = useCallback((kind: 'leave' | 'return') => {
    removeWarningByPrefix('ساعة');
    if (!requestDate) return;

    const effectiveLeave = effectiveLeaveTime;
    const effectiveReturn = effectiveReturnTime;

    if (requestDate === todayStr && kind === 'leave' && effectiveLeave) {
      if (getRelativeMins(effectiveLeave, shiftStart, shiftEnd) <= timeToMinutes(nowClock)) {
        pushWarning(`ساعة البداية (${effectiveLeave}) مضت أو متداخلة مع الوقت الحالي (${nowClock}).`);
      }
    }

    if (effectiveLeave && effectiveReturn) {
      const diff = getRelativeMins(effectiveReturn, shiftStart, shiftEnd) - getRelativeMins(effectiveLeave, shiftStart, shiftEnd);
      if (diff <= 0) {
        pushWarning(`ساعة العودة (${effectiveReturn}) يجب أن تكون بعد ساعة المغادرة (${effectiveLeave}).`);
      }
    }
  }, [requestDate, todayStr, nowClock, effectiveLeaveTime, effectiveReturnTime, shiftStart, shiftEnd, pushWarning, removeWarningByPrefix]);

  // ── Validation ────────────────────────────────────────────────────────────
  const validate = useCallback((): boolean => {
    const config = SUBTYPE_CONFIGS[subtype];

    if (!requestDate) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'required');
      setError('يرجى تحديد تاريخ الإجازة أولاً');
      return false;
    }
    if (loadingSchedule) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
      setError('جاري تحميل جدول الدوام، يرجى الانتظار لحظة...');
      return false;
    }
    if (requestDate < todayStr) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'timing');
      setError('لا يمكن تقديم إجازة زمنية لتاريخ ماضٍ.');
      return false;
    }
    if (!scheduleEval.canRequest) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
      setError(scheduleEval.dayBlockedReason || 'لا يمكن تقديم إجازة زمنية في هذا اليوم حسب جدول دوامك.');
      return false;
    }
    if (isRosterSchedule && subtype === 'mid_shift') {
      blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
      setError('لا يُسمح بالإجازة الزمنية في وسط الدوام للمناوبين. يرجى اختيار بداية الدوام أو نهاية الدوام.');
      return false;
    }
    if (isRosterSchedule && selectedBlock) {
      if (subtype === 'shift_start' && !selectedBlock.allowStart) {
        blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
        setError(selectedBlock.startDisabledReason || 'لا يمكن أخذ زمنية بداية الدوام لأنها متصلة بمناوبة سابقة.');
        return false;
      }
      if (subtype === 'shift_end' && !selectedBlock.allowEnd) {
        blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
        setError(selectedBlock.endDisabledReason || 'لا يمكن أخذ زمنية نهاية الدوام لهذه المناوبة.');
        return false;
      }
    }

    if (config.showLeaveTime && !leaveTime) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'required');
      setError('يرجى تحديد ساعة المغادرة');
      return false;
    }
    if (config.showReturnTime && !returnTime) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'required');
      setError('يرجى تحديد ساعة العودة');
      return false;
    }

    // (التحذيرات المبكرة بالفعل ظاهرة للمستخدم — نتركها ونتجاوز التدقّقات الصارمة في بيئة التجربة)

    if (isRosterSchedule && selectedBlock) {
      const fitsCurrent = isRangeWithinShift(effectiveLeaveTime, effectiveReturnTime, selectedBlock.start, selectedBlock.end);
      if (!fitsCurrent) {
        if (suggestedRosterShift) {
          blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
          setError(`الوقت المحدد (${effectiveLeaveTime} إلى ${effectiveReturnTime}) يقع خارج حدود ${selectedBlock.label}، وينتمي إلى ${suggestedRosterShift.label}. يرجى التبديل إليه لتقديم الطلب.`);
          return false;
        } else {
          blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
          setError(`الوقت المحدد (${effectiveLeaveTime} إلى ${effectiveReturnTime}) يقع خارج نطاق دوام ${selectedBlock.label}.`);
          return false;
        }
      }
    } else {
      // الدوام الصباحي أو الثابت
      if (config.showLeaveTime) {
        const leaveMins = getRelativeMins(leaveTime, shiftStart, shiftEnd);
        const startMins = getRelativeMins(shiftStart, shiftStart, shiftEnd);
        const endMins = getRelativeMins(shiftEnd, shiftStart, shiftEnd);
        if (leaveMins < startMins || leaveMins >= endMins) {
          blockedSubmission(user?.id, 'time_off', requestDate, 'timing');
          setError(`ساعة المغادرة (${leaveTime}) يجب أن تكون داخل وقت الدوام (${shiftStart} إلى ${shiftEnd})`);
          return false;
        }
      }
      if (config.showReturnTime) {
        const retMins = getRelativeMins(returnTime, shiftStart, shiftEnd);
        const startMins = getRelativeMins(effectiveLeaveTime, shiftStart, shiftEnd);
        const endMins = getRelativeMins(shiftEnd, shiftStart, shiftEnd);
        if (retMins <= startMins || retMins > endMins) {
          blockedSubmission(user?.id, 'time_off', requestDate, 'timing');
          setError(`ساعة العودة (${returnTime}) يجب أن تكون داخل وقت الدوام وبعد ساعة المغادرة (${effectiveLeaveTime} إلى ${shiftEnd})`);
          return false;
        }
      }
    }

    if (durationMinutes <= 0) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'timing');
      setError('ساعة العودة يجب أن تكون بعد ساعة المغادرة');
      return false;
    }

    // 4) منع طلب إجازة تبدأ في الماضي — لطلبات اليوم الحالي فقط (بتوقيت بغداد)
    if (requestDate === todayStr) {
      const nowMins = timeToMinutes(nowClock);
      if (leaveRelative <= nowMins) {
        blockedSubmission(user?.id, 'time_off', requestDate, 'timing');
        setError(`الوقت الآن ${nowClock} — لا يمكن طلب إجازة زمنية لليوم تبدأ في وقت مضى أو متداخلة مع اللحظة الحالية.`);
        return false;
      }
    }

    // 5) قواعد شفت الخفر (20:00 إلى 08:00) — النصف الثاني (من 00:00 إلى 08:00) محظور بالكامل
    if (isRosterSchedule && selectedBlock?.includesNight) {
      if (subtype === 'shift_end') {
        blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
        setError('في شفت الخفر، يُمنع منعاً باتاً طلب إجازة نهاية الدوام لأنها تنتهي ضمن النصف الثاني المحظور (00:00 إلى 08:00) حيث يعتبر الخفير حارساً للمقر الحكومي.');
        return false;
      }

      if (
        isForbiddenNightSecondHalf(effectiveLeaveTime, dutyWindows.nightEnd) ||
        isForbiddenNightSecondHalf(effectiveReturnTime, dutyWindows.nightEnd)
      ) {
        blockedSubmission(user?.id, 'time_off', requestDate, 'schedule');
        setError(`في شفت الخفر، يُمنع منعاً باتاً طلب أي إجازة زمنية ضمن النصف الثاني (من 00:00 منتصف الليل حتى ${dutyWindows.nightEnd} صباحاً)؛ حيث يعتبر الخفير حارساً للمقر الحكومي بالإضافة لعمله الفني، ولا يُسمح له بمغادرة المقر لأي سبب كان.`);
        return false;
      }
    }

    // 6) إلزام الموظف المناوب بتحديد موظف بديل يغطي مكانه
    if (isRosterSchedule && !substitute) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'substitute');
      setError('يلزم تحديد موظف بديل للمناوب للتواجد في مقر العمل أثناء فترة الزمنية لحين عودة المناوب الأصيل.');
      return false;
    }

    if (!supervisorId) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'manager');
      setError('لم يتم تحديد مسؤولك المباشر في الهيكلية. راجع الإدارة.');
      return false;
    }
    setError(null);
    return true;
  }, [user?.id, subtype, leaveTime, returnTime, requestDate, loadingSchedule, scheduleEval, shiftStart, shiftEnd, durationMinutes, leaveRelative, supervisorId, todayStr, nowClock, effectiveLeaveTime, effectiveReturnTime, isRosterSchedule, selectedBlock, suggestedRosterShift, dutyWindows.nightEnd, substitute]);

  // ── Submit flow ───────────────────────────────────────────────────────────
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (user?.is_retired) {
      blockedSubmission(user?.id, 'time_off', requestDate, 'restricted');
      toast.error('الحساب في وضع الأرشيف (محال للتقاعد) — لا يمكن تقديم طلبات إجازة زمنية جديدة');
      return;
    }
    if (!validate()) return;
    setShowConfirm(true);
  };

  const confirmSubmit = async () => {
    if (!user || !supervisorId) return;
    setIsSubmitting(true);
    setShowConfirm(false);

    try {
      const subtypeLabel = SUBTYPE_CONFIGS[subtype].label;
      const willConvert = exceedsLimit; // المجموع التراكمي تجاوز ساعتين → تحويل إجباري

      const shiftNote = isRosterSchedule && selectedBlock
        ? ` | مناوبة: ${selectedBlock.label}`
        : '';
      const finalReason = `(نوع الزمنية: ${subtypeLabel}${shiftNote} | التاريخ: ${requestDate} | ساعة الخروج: ${effectiveLeaveTime} | ساعة العودة: ${effectiveReturnTime} | المدة: ${durationMinutes} دقيقة${existingMinutes > 0 ? ` | مدد زمنية سابقة لنفس الشفت: ${existingMinutes} دقيقة` : ''}${willConvert ? ' — تم التحويل لإجازة اعتيادية لتجاوز مجموع المدد ساعتين' : ''})`;

      let rpcResult: any;
      if (willConvert) {
        // التحويل الإجباري: إدراج مباشر كإجازة اعتيادية معتمدة + إشعارات للمسؤول/HR/الموظف
        const { data, error: rpcError } = await submitTracked(user?.id, 'time_off', requestDate, 'submit_time_leave_auto_converted', {
          p_leave_date: requestDate,
          p_reason: finalReason,
          p_supervisor_id: supervisorId,
          p_approval_chain: approvalChain,
          p_total_minutes: durationMinutes,
          p_existing_minutes: existingMinutes,
          p_time_off_subtype: subtype,
          p_substitute_id: substitute?.id || null,
        });
        if (rpcError) throw rpcError;
        rpcResult = data;
      } else {
        const { data, error: rpcError } = await submitTracked(user?.id, 'time_off', requestDate, 'submit_typed_leave_request', {
          p_leave_type: 'time_off',
          p_start_date: requestDate,
          p_end_date: requestDate,
          p_days_count: 1,
          p_reason: finalReason,
          p_supervisor_id: supervisorId,
          p_approval_chain: approvalChain,
          p_time_duration_minutes: durationMinutes,
          p_destination: null,
          p_with_pay: true,
          p_supporting_image_urls: [],
          p_time_off_subtype: subtype,
          p_with_request: true,
          p_leave_start_time: effectiveLeaveTime ? `${effectiveLeaveTime}:00` : null,
          p_leave_end_time: effectiveReturnTime ? `${effectiveReturnTime}:00` : null,
          p_substitute_id: substitute?.id || null,
        });
        if (rpcError) throw rpcError;
        rpcResult = data;
      }

      const response = rpcResult as any;
      if (!response?.success) {
        setError(formatArabicErrorMessage(response, 'تعذّر تقديم الطلب. حاول مرة أخرى.'));
        return;
      }

      // Push notification
      try {
        if (substitute) {
          // في حال وجود موظف بديل: يذهب الإشعار للبديل فقط حتى يوافق أولاً
          const { data: subProf } = await supabase
            .from('available_profiles')
            .select('push_token')
            .eq('id', substitute.id)
            .single();
          if (subProf?.push_token) {
            await sendPushNotification(
              subProf.push_token,
              `طلب منك الزميل (${user.full_name || 'موظف'}) أن تكون بديلاً عنه أثناء إجازته الزمنية (${subtypeLabel}) لتاريخ ${requestDate}`,
              { title: '📋 طلب تكليف كبديل لموظف مجاز' }
            );
          }
        } else if (willConvert) {
          // إشعار فوري للمسؤول + الموارد البشرية بالتحويل (الموظف تصله رسالة داخلية + شاشة النجاح)
          const pushTitle = 'تحويل تلقائي إلى إجازة اعتيادية';
          const pushBody = `${user.full_name || 'موظف'} — تحوّل الطلب الزمني (المجموع ${cumulativeMinutes} دقيقة) إلى إجازة اعتيادية معتمدة بتاريخ ${requestDate}`;
          const tokens: string[] = [];
          const { data: hrProfiles } = await supabase
            .from('available_profiles')
            .select('push_token')
            .or('role.eq.admin,admin_role.eq.hr_supervisor');
          (hrProfiles || []).forEach((hr: any) => { if (hr.push_token) tokens.push(hr.push_token); });
          const { data: supProfile } = await supabase
            .from('available_profiles')
            .select('push_token')
            .eq('id', supervisorId)
            .single();
          if (supProfile?.push_token && !tokens.includes(supProfile.push_token)) tokens.push(supProfile.push_token);
          await Promise.all(tokens.map(t => sendPushNotification(t, pushBody, { title: pushTitle }).catch(() => {})));
        } else {
          const { data: supProfile } = await supabase
            .from('available_profiles')
            .select('push_token')
            .eq('id', supervisorId)
            .single();
          if (supProfile?.push_token) {
            await sendPushNotification(
              supProfile.push_token,
              `${user.full_name || 'موظف'} يطلب إجازة زمنية (${subtypeLabel}) بمدة ${durationMinutes} دقيقة`,
              { title: `طلب إجازة زمنية — ${subtypeLabel}` }
            );
          }
        }
      } catch { /* push is non-critical */ }

      setSuccessConverted(willConvert);
      setSuccess(true);
    } catch (err: any) {
      setError(formatArabicErrorMessage(err, 'حدث خطأ غير متوقع.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  // ── Success screen ────────────────────────────────────────────────────────
  if (success) {
    // حالة التحويل الإجباري: الطلب سُجِّل كإجازة اعتيادية معتمدة مباشرة
    if (successConverted) {
      return (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl p-8 text-center">
          <div className="w-16 h-16 bg-amber-100 dark:bg-amber-800 rounded-full flex items-center justify-center mx-auto mb-4">
            <AlertTriangle size={32} className="text-amber-600 dark:text-amber-400" />
          </div>
          <h3 className="text-lg font-bold text-amber-800 dark:text-amber-300 mb-2">تم تحويل الطلب إلى إجازة اعتيادية معتمدة</h3>
          <p className="text-amber-700 dark:text-amber-400 mb-2 text-sm leading-relaxed">
            تجاوز مجموع مدد الإجازات الزمنية ليوم <span className="font-bold dir-ltr">{requestDate}</span> الحد المسموح (ساعتان)
            بمجموع <span className="font-bold">{formatDurationText(cumulativeMinutes)}</span>
            {existingMinutes > 0 && <> (منها {formatDurationText(existingMinutes)} من طلبات سابقة)</>}.
          </p>
          <p className="text-amber-700 dark:text-amber-400 mb-6 text-sm leading-relaxed">
            لذلك سُجِّل الطلب مباشرة كـ<strong>إجازة اعتيادية معتمدة ليوم واحد</strong> في سجل إجازاتك،
            وأُرسلت إشعارات فورية إلى مسؤولك المباشر والموارد البشرية بتفاصيل الطلب وسبب التحويل.
          </p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={() => { setSuccess(false); setSuccessConverted(false); setRequestDate(todayStr); setLeaveTime(''); setReturnTime(''); setSelectedBlockKey(null); setSubtype(isRosterSchedule ? 'shift_start' : 'mid_shift'); setSubstitute(null); }}
              className="bg-amber-600 text-white px-6 py-2 rounded-xl hover:bg-amber-700 transition shadow-lg shadow-amber-500/20 text-sm font-bold"
            >
              تقديم طلب جديد
            </button>
            <button
              onClick={onSuccess}
              className="bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-200 px-6 py-2 rounded-xl hover:bg-gray-50 transition text-sm font-bold"
            >
              العودة للقائمة
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-2xl p-8 text-center">
        <div className="w-16 h-16 bg-green-100 dark:bg-green-800 rounded-full flex items-center justify-center mx-auto mb-4">
          <CheckCircle size={32} className="text-green-600 dark:text-green-400" />
        </div>
        <h3 className="text-lg font-bold text-green-800 dark:text-green-300 mb-2">تم تقديم الطلب بنجاح</h3>
        <p className="text-green-600 dark:text-green-400 mb-6 text-sm leading-relaxed">
          {substitute ? (
            <>
              تم إرسال طلب التكليف كبديل إلى الزميل (<span className="font-bold text-gray-900 dark:text-white">{substitute.fullName}</span>) للموافقة أولاً.
              فور موافقته، سيُحوَّل طلب الإجازة الزمنية تلقائياً إلى مسؤولك المباشر للاعتماد.
            </>
          ) : (
            <>
              تم إرسال طلب الإجازة الزمنية ({SUBTYPE_CONFIGS[subtype].label}) بتاريخ <span className="font-bold dir-ltr">{requestDate}</span> إلى مسؤولك المباشر. ستصلك الإجابة قريباً.
            </>
          )}
        </p>
        <div className="flex gap-3 justify-center">
          <button
            onClick={() => { setSuccess(false); setRequestDate(todayStr); setLeaveTime(''); setReturnTime(''); setSelectedBlockKey(null); setSubtype(isRosterSchedule ? 'shift_start' : 'mid_shift'); setSubstitute(null); }}
            className="bg-green-600 text-white px-6 py-2 rounded-xl hover:bg-green-700 transition shadow-lg shadow-green-500/20 text-sm font-bold"
          >
            تقديم طلب جديد
          </button>
          <button
            onClick={onSuccess}
            className="bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-200 px-6 py-2 rounded-xl hover:bg-gray-50 transition text-sm font-bold"
          >
            العودة للقائمة
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <form onInvalidCapture={e=>invalidSubmission(e.currentTarget, user?.id, 'time_off', requestDate)} onSubmit={handleSubmit} className="space-y-5" dir="rtl">
        {user?.is_retired && (
          <div className="p-4 rounded-2xl bg-amber-500/15 border-2 border-amber-500/40 text-amber-900 dark:text-amber-200 text-center space-y-2">
            <div className="font-bold text-sm flex items-center justify-center gap-2">
              <span className="text-xl">🎖️</span>
              <span>الحساب في وضع الأرشيف (محال للتقاعد)</span>
            </div>
            <p className="text-xs text-amber-800 dark:text-amber-300">
              أنتم معفون رسمياً من الدوام ولا يمكن تقديم طلبات زمنية جديدة. يمكنكم استعراض سجلاتكم السابقة فقط.
            </p>
          </div>
        )}

        {/* ── بطاقة الإجازات الزمنية المسجلة مسبقاً لهذا التاريخ ── */}
        {existingRequests.length > 0 && (
          <div className="p-4 bg-gradient-to-r from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/40 border border-amber-300 dark:border-amber-700/60 rounded-2xl shadow-sm space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 font-bold text-sm">
                <Clock className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                <span>لديك إجازة زمنية مسجلة ({requestDate || todayStr})</span>
              </div>
              <span className="text-xs px-2.5 py-1 rounded-full bg-amber-200/80 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 font-bold">
                {existingRequests[0].status === 'approved' ? 'معتمدة' : 'قيد الانتظار'}
              </span>
            </div>
            {existingRequests.map((req) => (
              <div key={req.id} className="flex items-center justify-between bg-white/70 dark:bg-slate-800/70 p-3 rounded-xl border border-amber-200/50 dark:border-amber-800/30 text-xs">
                <div className="space-y-1">
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    {req.reason || `إجازة زمنية مدتها ${req.time_duration_minutes} دقيقة`}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 text-[11px]">
                    المدة: {req.time_duration_minutes} دقيقة
                  </p>
                </div>
                {req.cancellation_status === 'pending' ? (
                  <span className="text-red-500 font-bold text-xs bg-red-50 dark:bg-red-950/50 px-3 py-1.5 rounded-xl border border-red-200">
                    بانتظار موافقة الإلغاء
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={cancellingId === req.id}
                    onClick={() => handleCancelTimeOff(req.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-red-500 hover:bg-red-600 text-white font-bold rounded-xl shadow-sm transition-all disabled:opacity-50"
                  >
                    {cancellingId === req.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                    <span>إلغاء الإجازة</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* ── نوع الزمنية (القائمة المنسدلة) ─────────────────────────────── */}
        <div>
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">
            حدد نوع الزمنية
          </label>
          {isRosterSchedule && (
            <div className="mb-2 p-2.5 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl text-xs text-blue-800 dark:text-blue-300 leading-relaxed">
              ℹ️ <strong>تنبيه للمناوبين:</strong> تُمنح الإجازة الزمنية للمناوب فقط في بداية أول مناوبة في اليوم أو نهاية المناوبات المتصلة، ولا تُمنح بين مناوبتين متصلتين أو في وسط الشفت أو في النصف الثاني للخفر.
            </div>
          )}
          <div className={`grid ${isRosterSchedule ? 'grid-cols-2' : 'grid-cols-3'} gap-2`}>
            {(Object.entries(SUBTYPE_CONFIGS) as [TimeOffSubtype, SubtypeConfig][])
              .filter(([key]) => !isRosterSchedule || key !== 'mid_shift')
              .map(([key, config]) => {
                const lockedReason =
                  isRosterSchedule && selectedBlock
                    ? key === 'shift_start' && !selectedBlock.allowStart
                      ? selectedBlock.startDisabledReason
                      : key === 'shift_end' && !selectedBlock.allowEnd
                        ? selectedBlock.endDisabledReason
                        : null
                    : !scheduleEval.canRequest && !loadingSchedule
                      ? scheduleEval.dayBlockedReason
                      : null;
                const isDisabledBtn = Boolean(lockedReason);
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={isDisabledBtn}
                    title={lockedReason || undefined}
                    onClick={() => {
                      if (!isDisabledBtn) handleSubtypeChange(key);
                    }}
                    className={`flex flex-col items-center gap-1 py-3 px-2 rounded-xl text-sm font-bold border-2 transition-all duration-200 ${
                      isDisabledBtn
                        ? 'bg-gray-100 dark:bg-slate-800/40 border-gray-200 dark:border-slate-700/60 text-gray-400 dark:text-slate-500 cursor-not-allowed opacity-70'
                        : subtype === key
                          ? 'bg-amber-500 border-amber-500 text-white shadow-lg shadow-amber-500/25 scale-[1.02]'
                          : 'bg-white dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-300 hover:border-amber-300 hover:shadow-sm'
                    }`}
                  >
                    <span className="text-lg flex items-center gap-1">
                      {isDisabledBtn ? <Lock size={15} /> : config.icon}
                    </span>
                    <span className="text-xs leading-tight">{config.label}</span>
                    {isDisabledBtn && (
                      <span className="text-[10px] font-medium text-red-500/90 dark:text-red-400/90 leading-tight">
                        {key === 'shift_start' && selectedBlock?.connectedFromPrevNight
                          ? 'مقفل (متصل بخفر الأمس)'
                          : key === 'shift_end' && selectedBlock?.includesNight
                            ? 'مقفل (نهاية خفر ليلي)'
                            : 'غير متاح'}
                      </span>
                    )}
                  </button>
                );
              })}
          </div>
        </div>

        {/* ── تلميح النوع المختار ──────────────────────────────────────────── */}
        <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-xl flex gap-3 items-start">
          <span className="text-xl shrink-0">{subtypeConfig.icon}</span>
          <div>
            <p className="font-bold text-amber-800 dark:text-amber-300 text-sm mb-0.5">{subtypeConfig.label}</p>
            <p className="text-xs text-amber-700 dark:text-amber-400 leading-relaxed">
              {subtypeConfig.hint}
            </p>
          </div>
        </div>

        {/* ── التوجيه للمسؤول ──────────────────────────────────────────────── */}
        <div className={`p-4 rounded-xl border flex items-start justify-between gap-3 ${
          managerInfo
            ? 'bg-blue-50 dark:bg-slate-900/50 border-blue-100 dark:border-blue-900/50'
            : 'bg-red-50 dark:bg-red-900/20 border-red-100 dark:border-red-900/30'
        }`}>
          <div className="flex-1">
            <span className={`block text-sm font-bold mb-2 ${managerInfo ? 'text-blue-600 dark:text-blue-400' : 'text-red-600 dark:text-red-400'}`}>
              توجيه الطلب تلقائياً إلى:
            </span>
            {loadingManager ? (
              <span className="flex items-center gap-2 text-sm text-gray-500">
                <Loader2 size={14} className="animate-spin" /> جاري تحديد المسؤول...
              </span>
            ) : managerInfo ? (
              <div className="space-y-1.5">
                {(managerInfo.names ?? [managerInfo.name]).map((n, i) => (
                  <div key={i} className="text-gray-900 dark:text-gray-100 font-medium flex items-center gap-2 text-sm">
                    <UserCheck size={14} className="text-blue-500 shrink-0" />
                    <span>المستوى {i + 1}: {n}</span>
                  </div>
                ))}
                {managerInfo.isTopManagerSelf && (
                  <p className="text-xs text-blue-700 dark:text-blue-400 bg-blue-100 dark:bg-blue-900/30 rounded-lg p-2 mt-1">
                    أنت المسؤول الأعلى — سيُعرض الطلب عليك لإبداء الرأي.
                  </p>
                )}
              </div>
            ) : (
              <span className="text-red-500 text-sm">⚠️ لم يُحدَّد قسم أو مسؤول مباشر لك. راجع الإدارة.</span>
            )}
          </div>
          <Network size={36} className={`shrink-0 ${managerInfo ? 'text-blue-200 dark:text-blue-800' : 'text-red-200 dark:text-red-800/50'}`} />
        </div>

        {/* ── تاريخ الإجازة (إلزامي قبل الأوقات) ── */}
        <div>
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">
            <CalendarDays size={14} className="inline ml-1" />
            تاريخ الإجازة <span className="text-red-500">*</span>
          </label>
          <input
            type="date"
            value={requestDate}
            min={todayStr}
            onChange={(e) => {
              setRequestDate(e.target.value);
              setSelectedBlockKey(null);
              setError(null);
              setLeaveTime('');
              setReturnTime('');
            }}
            className="w-full bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl p-3 text-sm font-bold text-gray-800 dark:text-gray-100 shadow-sm focus:border-amber-400 focus:ring-2 focus:ring-amber-200 dark:focus:ring-amber-500/30 outline-none transition-all"
          />
        </div>

        {/* ── بطاقة التحسس الذكي لجدول الدوام والمناوبة المتصلة ── */}
        {requestDate && !loadingSchedule && (
          <div className={`p-3.5 rounded-2xl border text-xs space-y-1.5 ${
            !scheduleEval.canRequest
              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800/60 text-red-800 dark:text-red-200'
              : scheduleEval.isRosterSchedule
                ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/60 text-indigo-900 dark:text-indigo-200'
                : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
          }`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 font-bold">
                <ShieldCheck size={15} className="shrink-0" />
                <span>
                  {scheduleEval.isRosterSchedule ? 'جدول المناوب' : 'جدول الدوام'} ليوم {scheduleEval.dayNameAr}:
                </span>
              </div>
              {scheduleEval.isCurrentlyOnDuty && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[11px] font-bold shadow-sm">
                  أنت الآن في المناوبة
                </span>
              )}
            </div>
            <p className="font-bold text-[13px]">{scheduleEval.scheduleSummary}</p>
            {isRosterSchedule && selectedBlock?.connectedFromPrevNight && selectedBlock.allowEnd && (
              <p className="text-[11px] opacity-90 leading-relaxed">
                بسبب اتصال خفر الأمس ببداية الشفت الصباحي اليوم، تتاح لك إجازة <strong>نهاية الدوام فقط</strong> (حتى {selectedBlock.end}).
              </p>
            )}
            {isRosterSchedule && selectedBlock && !selectedBlock.allowEnd && selectedBlock.allowStart && (
              <p className="text-[11px] opacity-90 leading-relaxed">
                تنتهي هذه المناوبة بشفت خفر ليلي؛ لذا تتاح لك إجازة <strong>بداية الدوام فقط</strong> (قبل 23:59).
              </p>
            )}
          </div>
        )}

        {/* ── اختيار الكتلة (فقط عند وجود فترتين منفصلتين غير متصلتين مثل صباحي + خفر) ── */}
        {isRosterSchedule && scheduleEval.blocks.length > 1 && (
          <div className="p-3.5 bg-slate-50 dark:bg-slate-800/80 border border-indigo-200 dark:border-indigo-800/50 rounded-2xl space-y-2">
            <label className="block text-xs font-bold text-indigo-700 dark:text-indigo-300">
              لديك فترتا مناوبة منفصلتان في هذا اليوم — اختر الفترة المطلوبة:
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {scheduleEval.blocks.map((b) => (
                <button
                  key={b.key}
                  type="button"
                  onClick={() => {
                    setSelectedBlockKey(b.key);
                    const leaveOk = leaveTime ? isRangeWithinShift(leaveTime, '', b.start, b.end) : true;
                    if (!leaveOk) {
                      setLeaveTime('');
                      setReturnTime('');
                    }
                    setError(null);
                  }}
                  className={`p-2.5 rounded-xl text-xs font-bold border transition-all text-center ${
                    selectedBlock?.key === b.key
                      ? 'bg-indigo-600 border-indigo-600 text-white shadow-md shadow-indigo-500/25'
                      : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-300 hover:border-indigo-300'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── اقتراح التبديل الذكي للكتلة المناسبة ── */}
        {suggestedRosterShift && (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 text-amber-900 dark:text-amber-100 shadow-sm animate-fade-in">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 animate-pulse" />
              <div className="text-xs leading-relaxed">
                <span className="font-bold">اقتراح ذكي:</span> الوقت المدخل ({effectiveLeaveTime}{effectiveReturnTime ? ` إلى ${effectiveReturnTime}` : ''}) يقع ضمن <strong>{suggestedRosterShift.label}</strong> وليس الفترة المحددة حالياً.
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedBlockKey(suggestedRosterShift.key);
                setError(null);
              }}
              className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shrink-0 shadow-sm"
            >
              <span>التبديل إلى {suggestedRosterShift.label.split('(')[0]}</span>
              <span>←</span>
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          {/* ── ساعة الخروج / المغادرة ── */}
          <div>
            <label className={`block text-sm font-bold mb-2 ${requestDate ? 'text-gray-700 dark:text-gray-300' : 'text-gray-400 dark:text-gray-500'}`}>
              <Clock size={14} className="inline ml-1" />
              {subtype === 'shift_end' ? 'ساعة المغادرة' : 'ساعة الخروج'}
            </label>
            {subtypeConfig.showLeaveTime ? (
              <>
                <ModernTimePicker
                    value={leaveTime}
                    onChange={(val: string) => { setLeaveTime(val); setError(null); }}
                    onClose={() => validateTimeEarly('leave')}
                    label={subtype === 'shift_end' ? 'ساعة المغادرة' : 'ساعة الخروج'}
                    disabled={!requestDate}
                />
                {!requestDate && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5">حدد تاريخ الإجازة أولاً لتفعيل الأوقات.</p>
                )}
              </>
            ) : (
              <div className="w-full px-4 py-3 bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-gray-600 dark:text-gray-400 dir-ltr text-left text-base flex flex-col items-start justify-center">
                <span className="font-mono font-bold text-gray-800 dark:text-gray-200">{effectiveLeaveTime}</span>
                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                  {isRosterSchedule
                    ? `بداية الشفت (${shiftStart})`
                    : !isSpecialSchedule && shiftStart === dutyWindows.fixedMorningStart
                      ? `بداية الإجازة (بعد سماحية الصباح ${dutyWindows.fixedMorningGraceStart})`
                      : `بداية الدوام الرسمي (${shiftStart})`}
                </span>
              </div>
            )}
          </div>

          {/* ── ساعة العودة ─────────────────────────────────────────────────── */}
          <div>
            <label className={`block text-sm font-bold mb-2 ${requestDate ? 'text-gray-700 dark:text-gray-300' : 'text-gray-400 dark:text-gray-500'}`}>
              <Clock size={14} className="inline ml-1" />
              ساعة العودة
            </label>
            {subtypeConfig.showReturnTime ? (
              <>
                <ModernTimePicker
                    value={returnTime}
                    onChange={(val: string) => { setReturnTime(val); setError(null); }}
                    onClose={() => validateTimeEarly('return')}
                    label="ساعة العودة"
                    disabled={!requestDate}
                />
                {!requestDate && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 mt-1.5">حدد تاريخ الإجازة أولاً لتفعيل الأوقات.</p>
                )}
              </>
            ) : (
              <div className="w-full px-4 py-3 bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-gray-600 dark:text-gray-400 dir-ltr text-left text-base flex flex-col items-start justify-center">
                <span className="font-mono font-bold text-gray-800 dark:text-gray-200">{effectiveReturnTime}</span>
                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {!isRosterSchedule && !isSpecialSchedule && shiftEnd === dutyWindows.fixedMorningEnd
                    ? `نهاية الإجازة (بداية سماحية الانصراف ${dutyWindows.fixedMorningGraceEnd})`
                    : `نهاية الشفت (${shiftEnd})`}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* ── المدة المحسوبة تلقائياً ─────────────────────────────────────── */}
        <div className={`flex items-center justify-between p-4 rounded-xl border ${
          exceedsLimit
            ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800/40'
            : durationMinutes > 0
              ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800/40'
              : 'bg-gray-50 dark:bg-slate-700/50 border-gray-200 dark:border-slate-600'
        }`}>
          <span className="text-sm text-gray-600 dark:text-gray-300 font-medium">المدة المحسوبة:</span>
          <span className={`font-bold text-sm ${
            exceedsLimit
              ? 'text-red-700 dark:text-red-300'
              : durationMinutes > 0
                ? 'text-emerald-700 dark:text-emerald-300'
                : 'text-gray-400'
          }`}>
            {durationMinutes > 0 ? formatDurationText(durationMinutes) : '—'}
          </span>
        </div>

        {/* ── المجموع التراكمي مع المدد الزمنية السابقة بنفس اليوم ── */}
        {requestDate && (loadingExisting || existingMinutes > 0) && (
          <div className={`flex items-center justify-between gap-3 p-3 rounded-xl border text-sm ${
            exceedsLimit
              ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800/40'
              : 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/40'
          }`}>
            {loadingExisting ? (
              <span className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                <Loader2 size={14} className="animate-spin" /> جاري فحص الإجازات الزمنية السابقة لهذا اليوم...
              </span>
            ) : (
              <>
                <span className="text-gray-600 dark:text-gray-300 font-medium">
                  مدد زمنية سابقة بنفس اليوم: <span className="font-bold">{formatDurationText(existingMinutes)}</span>
                </span>
                <span className={`font-bold ${exceedsLimit ? 'text-red-700 dark:text-red-300' : 'text-blue-700 dark:text-blue-300'}`}>
                  المجموع: {formatDurationText(cumulativeMinutes)}
                </span>
              </>
            )}
          </div>
        )}

        {/* ── تحذير تجاوز الحد ────────────────────────────────────────────── */}
        {exceedsLimit && (
          <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/40 text-red-700 dark:text-red-300 rounded-xl text-sm flex items-start gap-2">
            <AlertTriangle size={18} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-bold mb-1">تجاوز الحد الزمني (ساعتان)</p>
              <p className="text-xs leading-relaxed">
                مجموع مدد الإجازات الزمنية لهذا اليوم {formatDurationText(cumulativeMinutes)}
                {existingMinutes > 0 && <> (منها {formatDurationText(existingMinutes)} من طلبات سابقة)</>}
                {durationMinutes > MAX_DURATION_MINUTES
                  ? ' — مدة هذا الطلب وحدها تجاوزت الحد.'
                  : ' — المجموع التراكمي تجاوز الحد حتى لو كانت الفترات منفصلة.'}
                سيتم تحويل هذا الطلب تلقائياً إلى إجازة اعتيادية معتمدة ليوم واحد، مع إشعار مسؤولك المباشر والموارد البشرية.
              </p>
            </div>
          </div>
        )}

        {/* ── لوحة التحذيرات المبكرة — تظهر لحظة الإدخال بدون انتظار الإرسال ── */}
        {warnings.length > 0 && (
          <div className="p-3 rounded-xl border text-sm space-y-1.5 bg-orange-50 dark:bg-orange-950/30 border-orange-200 dark:border-orange-800/50 text-orange-800 dark:text-orange-300">
            <div className="flex items-start gap-2">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-bold mb-1">
                  النظام يعترض على ما يلي:
                </p>
                <ul className="list-disc list-inside space-y-1 text-xs leading-relaxed">
                  {warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* ── اختيار الموظف البديل للمناوبين ────────────────────────── */}
        {isRosterSchedule && (
          <div className="pt-2 border-t border-gray-100 dark:border-slate-800">
            <SubstituteSelector
              selectedSubstitute={substitute}
              onSelect={setSubstitute}
              required={true}
              label="الموظف البديل المكلف بتغطية شفت المناوبة أثناء الزمنية"
              helpText="يلزم تحديد موظف بديل من نفس المحافظة ليتواجد في مقر المناوبة ويبصم حضوراً لحين عودتك وتثبيت بصمتك. سيتلقى إشعاراً فورياً للموافقة قبل توجيه الطلب للمسؤولين."
            />
          </div>
        )}

        {/* ── خطأ ─────────────────────────────────────────────────────────── */}
        {error && (
          <div className="p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 rounded-xl text-sm flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0" />
            {error}
          </div>
        )}

        {/* ── زر الإرسال ──────────────────────────────────────────────────── */}
        <button
          type="submit"
          disabled={isSubmitting || loadingManager || !!user?.is_retired}
          className="w-full bg-gradient-to-l from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-bold py-3.5 rounded-xl shadow-lg shadow-amber-500/25 transition-all active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-base"
        >
          {user?.is_retired ? (
            'الحساب في وضع الأرشيف (محال للتقاعد)'
          ) : isSubmitting ? (
            <span className="flex items-center justify-center gap-2"><Loader2 size={18} className="animate-spin" /> جاري الإرسال...</span>
          ) : substitute ? 'إرسال طلب التكليف للبديل' : 'إرسال الطلب للمسؤول'}
        </button>
      </form>

      {/* ── نافذة التأكيد ──────────────────────────────────────────────────── */}
      {showConfirm && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-sm max-h-[calc(100vh-9rem)] shadow-2xl overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-3">تأكيد إرسال الطلب</h3>
            <div className="space-y-2 text-sm mb-5">
              <div className="flex justify-between text-gray-600 dark:text-gray-300">
                <span>نوع الطلب</span>
                <span className={`font-bold ${exceedsLimit ? 'text-red-600' : 'text-amber-600'}`}>
                  {exceedsLimit ? 'إجازة اعتيادية (تحويل تلقائي)' : `زمنية — ${subtypeConfig.label}`}
                </span>
              </div>
              <div className="flex justify-between text-gray-600 dark:text-gray-300">
                <span>التاريخ</span>
                <span className="font-bold dir-ltr">{requestDate}</span>
              </div>
              {substitute && (
                <div className="flex justify-between text-gray-600 dark:text-gray-300">
                  <span>الموظف البديل</span>
                  <span className="font-bold text-indigo-600 dark:text-indigo-400">{substitute.fullName}</span>
                </div>
              )}
              <div className="flex justify-between text-gray-600 dark:text-gray-300">
                <span>ساعة الخروج</span>
                <span className="font-bold dir-ltr">{effectiveLeaveTime}</span>
              </div>
              <div className="flex justify-between text-gray-600 dark:text-gray-300">
                <span>ساعة العودة</span>
                <span className="font-bold dir-ltr">{effectiveReturnTime}</span>
              </div>
              <div className="flex justify-between text-gray-600 dark:text-gray-300">
                <span>المدة</span>
                <span className={`font-bold ${exceedsLimit ? 'text-red-600' : ''}`}>{formatDurationText(durationMinutes)}</span>
              </div>
              {existingMinutes > 0 && (
                <>
                  <div className="flex justify-between text-gray-600 dark:text-gray-300">
                    <span>مدد زمنية سابقة بنفس اليوم</span>
                    <span className="font-bold">{formatDurationText(existingMinutes)}</span>
                  </div>
                  <div className="flex justify-between text-gray-800 dark:text-gray-100 bg-gray-50 dark:bg-slate-700/50 rounded-lg px-2 py-1.5">
                    <span className="font-bold">المجموع التراكمي</span>
                    <span className={`font-bold ${exceedsLimit ? 'text-red-600' : 'text-blue-600'}`}>{formatDurationText(cumulativeMinutes)}</span>
                  </div>
                </>
              )}
            </div>
            {substitute && (
              <div className="mb-4 p-2.5 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800/40 rounded-lg text-xs text-blue-800 dark:text-blue-300 leading-relaxed">
                ℹ️ سيتم إرسال إشعار فوري للزميل (<strong>{substitute.fullName}</strong>) لاستحصال موافقته أولاً. ولن يُوجَّه الطلب للمسؤول إلا بعد موافقة البديل.
              </div>
            )}
            {exceedsLimit && (
              <div className="mb-4 p-2.5 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/40 rounded-lg text-xs text-red-700 dark:text-red-300 leading-relaxed">
                تنبيه: عند التأكيد سيُسجَّل الطلب مباشرة كـ<strong>إجازة اعتيادية معتمدة ليوم واحد</strong> (لتجاوز المجموع ساعتين)، وسيتم إشعار مسؤولك المباشر والموارد البشرية والموظف المعني فوراً.
              </div>
            )}
            <div className="flex gap-3">
              <button
                onClick={() => setShowConfirm(false)}
                className="flex-1 py-2.5 rounded-xl border-2 border-gray-200 dark:border-slate-600 text-gray-700 dark:text-gray-200 font-bold text-sm hover:bg-gray-50 dark:hover:bg-slate-700 transition"
              >
                تعديل
              </button>
              <button
                onClick={confirmSubmit}
                className="flex-1 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-sm shadow-md shadow-amber-500/25 transition"
              >
                تأكيد الإرسال
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

// ── Custom Modern 24h Time Picker ────────────────────────────────────────────
const ModernTimePicker = ({ value, onChange, onClose, label, hint, disabled }: any) => {
   const [isOpen, setIsOpen] = useState(false);
   const [step, setStep] = useState<'h' | 'm'>('h');
   const [tempH, setTempH] = useState('');

   const h = value ? value.split(':')[0] : '00';
   const m = value ? value.split(':')[1] : '00';

   const hours = Array.from({length: 24}).map((_, i) => String(i).padStart(2, '0'));
   const minutes = Array.from({length: 60}).map((_, i) => String(i).padStart(2, '0'));

   const triggerClose = () => {
      setIsOpen(false);
      if (typeof onClose === 'function') {
        try { onClose(); } catch { /* ignore non-critical */ }
      }
   };

   return (
      <div className="relative">
          <div
            onClick={() => { if (disabled) return; setIsOpen(true); setStep('h'); setTempH(h); }}
            aria-disabled={disabled}
            className={`w-full bg-white dark:bg-slate-900 border rounded-xl p-3 flex flex-row-reverse items-center justify-between shadow-sm transition-all ${
              disabled
                ? 'border-gray-200 dark:border-slate-700 opacity-50 cursor-not-allowed'
                : 'border-gray-200 dark:border-slate-700 cursor-pointer hover:border-amber-400 dark:hover:border-amber-500'
            }`}
          >
             <div className="flex gap-1.5 items-center text-xl font-mono font-bold text-gray-800 dark:text-gray-100 bg-gray-50 dark:bg-slate-800 px-3 py-1.5 rounded-lg border border-gray-100 dark:border-slate-700">
                <Clock size={18} className="text-amber-500 ml-2" />
                <span>{m}</span>
                <span className="text-gray-400 mb-0.5">:</span>
                <span>{h}</span>
             </div>
             
             <div className="flex flex-col text-sm text-gray-700 dark:text-gray-300">
                <span className="font-bold">{label}</span>
                {hint && <span className="text-xs text-gray-500">{hint}</span>}
             </div>
          </div>

          {isOpen && (
            <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 pb-28 md:pb-32 bg-black/60 backdrop-blur-sm overflow-y-auto animate-in fade-in">
               <div className="bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 shadow-2xl rounded-2xl p-5 w-full max-w-xs z-10 animate-in zoom-in-95">
                  <div className="flex justify-between items-center mb-5 border-b border-gray-100 dark:border-slate-700 pb-3">
                     <span className="font-bold text-gray-800 dark:text-gray-200">
                        {step === 'h' ? 'اختر الساعة (24)' : 'اختر الدقيقة'}
                     </span>
                     <button type="button" onClick={triggerClose} className="text-gray-400 hover:text-red-500 bg-gray-50 dark:bg-slate-700 p-1.5 rounded-full transition-colors">
                        <X size={16} />
                     </button>
                  </div>
                  
                  {step === 'h' ? (
                     <div className="grid grid-cols-6 gap-1.5 dir-ltr">
                        {hours.map(hour => (
                           <button 
                             type="button"
                             key={hour}
                             onClick={() => { setTempH(hour); setStep('m'); }}
                             className={`py-2 rounded-lg text-sm font-bold font-mono transition-all ${hour === h ? 'bg-amber-500 text-white shadow-md' : 'bg-gray-50 dark:bg-slate-700 text-gray-700 dark:text-gray-300 hover:bg-amber-100 dark:hover:bg-slate-600'}`}
                           >
                             {hour}
                           </button>
                        ))}
                     </div>
                  ) : (
                     <div>
                        <div className="grid grid-cols-6 gap-1.5 dir-ltr max-h-[40vh] overflow-y-auto pr-1 hide-scrollbar">
                           {minutes.map(minute => (
                              <button 
                                type="button"
                                key={minute}
                                onClick={() => { 
                                   onChange(`${tempH}:${minute}`); 
                                   triggerClose();
                                }}
                                className={`py-2 rounded-lg text-sm font-bold font-mono transition-all ${minute === m && tempH === h ? 'bg-amber-500 text-white shadow-md' : 'bg-gray-50 dark:bg-slate-700 text-gray-700 dark:text-gray-300 hover:bg-amber-100 dark:hover:bg-slate-600'}`}
                              >
                                {minute}
                              </button>
                           ))}
                        </div>
                        <button 
                          type="button" 
                          onClick={() => setStep('h')}
                          className="w-full mt-4 py-3 text-sm font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 rounded-xl hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
                        >
                          العودة لتحديد الساعة
                        </button>
                     </div>
                  )}
               </div>
               <div className="fixed inset-0 -z-10" onClick={triggerClose}></div>
            </div>
          )}
      </div>
   )
}

export default TimeOffRequestForm;


