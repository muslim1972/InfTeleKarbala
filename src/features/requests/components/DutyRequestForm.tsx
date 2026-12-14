import { invalidSubmission, blockedSubmission, submitTracked } from '../submissionAudit';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Clock,
  AlertCircle,
  CheckCircle,
  Network,
  UserCheck,
  Loader2,
  MapPin,
  FileText,
  Calendar,
  X,
  Printer,
  ShieldCheck,
  ChevronDown,
  RefreshCw,
  Ban,
  Sun,
  Sunset
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../../context/AuthContext';
import { supabase } from '../../../lib/supabase';
import { sendPushNotification } from '../../../services/notifications';
import { DateInput } from '../../../components/ui/DateInput';
import { SubstituteSelector, type SubstituteEmployee } from './SubstituteSelector';
import { baghdadDateStr } from '../../../lib/attendanceHelpers';

interface Props {
  onSuccess?: () => void;
}

interface ManagerInfo {
  id: string;
  name: string;
  names?: string[];
  isTopManagerSelf?: boolean;
}

type DutySubtype = 'mid_shift' | 'shift_end';

const DEST_STORAGE_KEY = 'duty_destination_suggestions_v1';

const parseHHMM = (t: string): number | null => {
  if (!t || !t.includes(':')) return null;
  const [h, m] = t.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
};

const minsToHHMM = (total: number): string => {
  const norm = ((total % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

const getDutySubtypeLabel = (subtype?: string | null): string => {
  if (subtype === 'mid_shift') return 'منتصف الدوام';
  if (subtype === 'shift_end') return 'نهاية الدوام';
  return 'نهاية الدوام';
};

const DutyRequestForm: React.FC<Props> = ({ onSuccess }) => {
  const { user } = useAuth();

  const todayStr = useMemo(() => baghdadDateStr(), []);

  // ── Collapsible cards state (الافتراضي مطوي لاستغلال المساحة) ─────────────
  const [isFormExpanded, setIsFormExpanded] = useState(false);
  const [showArchive, setShowArchive] = useState(false);

  // ── Form state ──────────────────────────────────────────────────────────────
  const [dutySubtype, setDutySubtype] = useState<DutySubtype>('mid_shift');
  const [dutyExecutionDate, setDutyExecutionDate] = useState<string>(todayStr);
  const [departureTime, setDepartureTime] = useState<string>('10:00');
  const [returnTime, setReturnTime] = useState<string>('12:00');
  const [dutyType, setDutyType] = useState<string>('');
  const [destination, setDestination] = useState<string>('');
  const [showDestSuggestions, setShowDestSuggestions] = useState(false);
  const [savedDestinations, setSavedDestinations] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(DEST_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  // ── Employee schedule bounds (لحساب وقت بداية ونهاية الدوام بدقة للضابط) ──
  const [scheduleDays, setScheduleDays] = useState<any[]>([]);
  const [scheduleType, setScheduleType] = useState<string>('fixed');
  const [substitute, setSubstitute] = useState<SubstituteEmployee | null>(null);

  // ── UI state ─────────────────────────────────────────────────────────────────
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  // ── Manager / routing state ───────────────────────────────────────────────
  const [managerInfo, setManagerInfo] = useState<ManagerInfo | null>(null);
  const [supervisorId, setSupervisorId] = useState<string | null>(null);
  const [approvalChain, setApprovalChain] = useState<string[]>([]);
  const [loadingManager, setLoadingManager] = useState(true);

  // ── Smart Conflict Detection state ─────────────────────────────────────────
  const [conflictWarning, setConflictWarning] = useState<string | null>(null);
  const [isCheckingConflict, setIsCheckingConflict] = useState(false);

  // ── Latest Duty state ──────────────────────────────────────────────────────
  const [latestDuty, setLatestDuty] = useState<any | null>(null);
  const [isCancellingDuty, setIsCancellingDuty] = useState(false);

  // ── History & Archive state ────────────────────────────────────────────────
  const [archiveRecords, setArchiveRecords] = useState<any[]>([]);
  const [isLoadingArchive, setIsLoadingArchive] = useState(false);
  const [archiveStartDate, setArchiveStartDate] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return baghdadDateStr(d);
  });
  const [archiveEndDate, setArchiveEndDate] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + 1);
    return baghdadDateStr(d);
  });

  // ── Print Duty Slip Modal ──────────────────────────────────────────────────
  const [selectedDutyForPrint, setSelectedDutyForPrint] = useState<any | null>(null);

  // ── Load Employee Schedule (start/end per day) ─────────────────────────────
  useEffect(() => {
    if (!user?.work_schedule_id) {
      setScheduleType('fixed');
      setScheduleDays([]);
      return;
    }
    supabase
      .from('work_schedules')
      .select('type, name, days:work_schedule_days(day_of_week, is_rest_day, is_morning, is_evening, is_night, start_time, end_time)')
      .eq('id', user.work_schedule_id)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          const isRoster = data.type === 'roster' || Boolean(data.name?.includes('مناوب') || data.name?.includes('خفر'));
          setScheduleType(isRoster ? 'roster' : (data.type || 'fixed'));
          setScheduleDays(Array.isArray(data.days) ? data.days : []);
        }
      });
  }, [user?.work_schedule_id]);

  // ── Load Saved Destinations (DB + Local) ───────────────────────────────────
  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    (async () => {
      try {
        const { data, error: rpcErr } = await supabase.rpc('get_duty_destination_suggestions');
        if (!rpcErr && active && Array.isArray(data)) {
          setSavedDestinations((prev) => {
            const merged = Array.from(new Set([...data, ...prev].map((s) => String(s).trim()).filter(Boolean))).slice(0, 60);
            try { localStorage.setItem(DEST_STORAGE_KEY, JSON.stringify(merged)); } catch { /* ignore */ }
            return merged;
          });
        }
      } catch { /* non-critical */ }
    })();
    return () => { active = false; };
  }, [user?.id]);

  // ── Compute effective shift start & end for selected execution date ────────
  const effectiveShiftBounds = useMemo(() => {
    const dow = dutyExecutionDate ? new Date(`${dutyExecutionDate}T12:00:00+03:00`).getDay() : new Date().getDay();
    const dayRow = scheduleDays.find((d) => d.day_of_week === dow);

    if (scheduleType === 'roster' && dayRow) {
      if (dayRow.is_morning && !dayRow.is_evening && !dayRow.is_night) {
        return { start: '08:00', end: '14:30', startMins: 8 * 60, endMins: 14 * 60 + 30 };
      }
      if (dayRow.is_morning && dayRow.is_evening && !dayRow.is_night) {
        return { start: '08:00', end: '20:00', startMins: 8 * 60, endMins: 20 * 60 };
      }
      if (!dayRow.is_morning && dayRow.is_evening && !dayRow.is_night) {
        return { start: '14:00', end: '20:00', startMins: 14 * 60, endMins: 20 * 60 };
      }
      if (dayRow.is_night) {
        const s = dayRow.is_morning ? '08:00' : dayRow.is_evening ? '14:00' : '20:00';
        const sMins = dayRow.is_morning ? 8 * 60 : dayRow.is_evening ? 14 * 60 : 20 * 60;
        return { start: s, end: '08:00', startMins: sMins, endMins: 8 * 60 };
      }
    }

    if (dayRow && !dayRow.is_rest_day && dayRow.start_time && dayRow.end_time) {
      const s = String(dayRow.start_time).substring(0, 5);
      const e = String(dayRow.end_time).substring(0, 5);
      return {
        start: s,
        end: e,
        startMins: parseHHMM(s) ?? 8 * 60,
        endMins: parseHHMM(e) ?? 15 * 60,
      };
    }

    return { start: '08:00', end: '15:00', startMins: 8 * 60, endMins: 15 * 60 };
  }, [dutyExecutionDate, scheduleDays, scheduleType]);

  // الحد الأدنى لساعة المغادرة في واجب نهاية الدوام = بداية الدوام + ساعة كاملة
  const minShiftEndDepartureMins = effectiveShiftBounds.startMins + 60;
  const minShiftEndDepartureStr = minsToHHMM(minShiftEndDepartureMins);

  // عند اختيار «نهاية الدوام» نثبت وقت النهاية تلقائياً على نهاية دوام الموظف
  const displayedEndTime = dutySubtype === 'shift_end' ? effectiveShiftBounds.end : returnTime;

  const filteredDestSuggestions = useMemo(() => {
    const q = destination.trim().toLowerCase();
    if (!q) return savedDestinations.slice(0, 8);
    return savedDestinations.filter((d) => d.toLowerCase().includes(q) && d.toLowerCase() !== q).slice(0, 8);
  }, [destination, savedDestinations]);

  // ── Fetch manager from hierarchy ──────────────────────────────────────────
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const fetchManager = async () => {
      try {
        setLoadingManager(true);
        const { data: chainRows, error: chainErr } = await supabase
          .rpc('core_resolve_approval_chain', { p_user_id: user.id });

        if (chainErr || cancelled) {
          if (!cancelled) setLoadingManager(false);
          return;
        }

        if (chainRows && chainRows.length > 0) {
          const chain = chainRows.map((r: any) => r.manager_id);
          const names = chainRows.map((r: any) => `مدير ${r.dept_name}`);
          const displayNames = names.join(' ⬅️ ');
          const isTopSelf = chain.length === 1 && chain[0] === user.id;

          setManagerInfo({
            id: chain[0],
            name: isTopSelf ? 'نفسه (مسؤول أعلى)' : displayNames,
            names,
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
        console.error('DutyRequestForm: fetchManager error', e);
      } finally {
        if (!cancelled) setLoadingManager(false);
      }
    };
    fetchManager();
    return () => { cancelled = true; };
  }, [user?.id]);

  // ── Fetch Latest Duty (يظهر في الأعلى فقط إذا لم ينقضِ يوم التنفيذ) ────────
  const fetchLatestDuty = useCallback(async () => {
    if (!user?.id) return;
    try {
      const { data, error: err } = await supabase
        .from('leave_requests')
        .select('*')
        .eq('user_id', user.id)
        .eq('leave_type', 'duty')
        .gte('start_date', todayStr)
        .neq('status', 'canceled')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!err) {
        setLatestDuty(data || null);
      }
    } catch (e) {
      console.warn('Error fetching latest duty:', e);
    }
  }, [user?.id, todayStr]);

  // ── Fetch Duty Archive ─────────────────────────────────────────────────────
  const fetchArchive = useCallback(async () => {
    if (!user?.id) return;
    try {
      setIsLoadingArchive(true);
      const { data, error: err } = await supabase
        .from('leave_requests')
        .select('*')
        .eq('user_id', user.id)
        .eq('leave_type', 'duty')
        .gte('start_date', archiveStartDate)
        .lte('start_date', archiveEndDate)
        .order('start_date', { ascending: false });

      if (!err) {
        setArchiveRecords(data || []);
      }
    } catch (e) {
      console.warn('Error fetching duty archive:', e);
    } finally {
      setIsLoadingArchive(false);
    }
  }, [user?.id, archiveStartDate, archiveEndDate]);

  // ── Smart Conflict Checking ────────────────────────────────────────────────
  const checkConflicts = useCallback(async (targetDate: string) => {
    if (!user?.id || !targetDate) return;
    setIsCheckingConflict(true);
    setConflictWarning(null);
    try {
      const { data: leaves } = await supabase
        .from('leave_requests')
        .select('id, leave_type, status, start_date, end_date')
        .eq('user_id', user.id)
        .in('status', ['pending', 'approved'])
        .not('leave_type', 'in', '("duty","time_off")')
        .lte('start_date', targetDate)
        .gte('end_date', targetDate);

      if (leaves && leaves.length > 0) {
        const l = leaves[0];
        const statusText = l.status === 'approved' ? 'معتمدة' : 'قيد المراجعة';
        const typeLabels: Record<string, string> = {
          regular: 'اعتيادية',
          sick: 'مرضية',
          long_regular: 'خمس سنوات',
          long_sick: 'مرضية طويلة',
          dispatch: 'إيفاد'
        };
        const typeName = typeLabels[l.leave_type] || l.leave_type;
        setConflictWarning(`⛔ لا يمكن تقديم واجب رسمي في تاريخ (${targetDate}) لأن لديك إجازة ${typeName} (${statusText}) في هذا اليوم.`);
        return;
      }

      const { data: duties } = await supabase
        .from('leave_requests')
        .select('id, destination, reason, status')
        .eq('user_id', user.id)
        .eq('leave_type', 'duty')
        .eq('start_date', targetDate)
        .in('status', ['pending', 'approved']);

      if (duties && duties.length > 0) {
        const d = duties[0];
        const statusText = d.status === 'approved' ? 'معتمد' : 'قيد المراجعة';
        setConflictWarning(`⛔ لديك بالفعل واجب رسمي إلى (${d.destination || 'جهة رسمية'}) (${statusText}) في تاريخ (${targetDate}). لا يمكن تقديم واجب مكرر في نفس اليوم.`);
        return;
      }

      const { data: timeOffs } = await supabase
        .from('leave_requests')
        .select('id, time_duration_minutes, status')
        .eq('user_id', user.id)
        .eq('leave_type', 'time_off')
        .eq('start_date', targetDate)
        .in('status', ['pending', 'approved']);

      if (timeOffs && timeOffs.length > 0) {
        const t = timeOffs[0];
        const statusText = t.status === 'approved' ? 'معتمدة' : 'قيد المراجعة';
        setConflictWarning(`⚠️ تنبيه: لديك إجازة زمنية (${t.time_duration_minutes} دقيقة) ${statusText} في تاريخ (${targetDate}). تأكد من عدم تضارب وقت الواجب مع وقت الإجازة.`);
      }
    } catch (e) {
      console.warn('Error checking date conflicts:', e);
    } finally {
      setIsCheckingConflict(false);
    }
  }, [user?.id]);

  useEffect(() => {
    checkConflicts(dutyExecutionDate);
  }, [dutyExecutionDate, checkConflicts]);

  useEffect(() => {
    fetchLatestDuty();
    fetchArchive();

    const channel = supabase
      .channel(`duty_updates_${user?.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'leave_requests',
        filter: `user_id=eq.${user?.id}`
      }, () => {
        fetchLatestDuty();
        fetchArchive();
        checkConflicts(dutyExecutionDate);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel).catch(() => {});
    };
  }, [fetchLatestDuty, fetchArchive, user?.id, dutyExecutionDate, checkConflicts]);

  // ── Cancel Pending Duty ─────────────────────────────────────────────────────
  const handleCancelDuty = async (requestId: string) => {
    if (!window.confirm('هل أنت متأكد من رغبتك في إلغاء طلب الواجب هذا؟')) return;
    setIsCancellingDuty(true);
    try {
      const { error: cancelErr } = await supabase
        .from('leave_requests')
        .update({
          status: 'canceled',
          leave_status: 'canceled',
          modification_type: 'canceled',
          cancellation_status: 'approved'
        })
        .eq('id', requestId);

      if (cancelErr) throw cancelErr;

      await supabase
        .from('system_notifications')
        .delete()
        .eq('metadata->>request_id', requestId);

      toast.success('تم إلغاء طلب الواجب بنجاح');
      fetchLatestDuty();
      fetchArchive();
      checkConflicts(dutyExecutionDate);
    } catch (err: any) {
      console.error('Cancel duty error:', err);
      toast.error(err?.message || 'تعذر إلغاء الطلب');
    } finally {
      setIsCancellingDuty(false);
    }
  };

  // ── Validation (كل الحقول مطلوبة عدا الموظف البديل) ────────────────────────
  const validate = useCallback((): boolean => {
    if (conflictWarning && conflictWarning.startsWith('⛔')) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'conflict');
      setError(conflictWarning);
      return false;
    }

    if (!dutyExecutionDate || dutyExecutionDate < todayStr) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'timing');
      setError('تاريخ تنفيذ الواجب يجب أن يكون اليوم أو تاريخاً مستقبلياً.');
      return false;
    }

    if (!departureTime) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'required');
      setError('يرجى تحديد ساعة المغادرة.');
      return false;
    }

    const depMins = parseHHMM(departureTime);
    if (depMins === null) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'timing');
      setError('صيغة ساعة المغادرة غير صالحة.');
      return false;
    }

    if (dutySubtype === 'mid_shift') {
      if (!returnTime) {
        blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'required');
        setError('يرجى تحديد ساعة العودة لواجب وسط الدوام.');
        return false;
      }
      const retMins = parseHHMM(returnTime);
      if (retMins === null || retMins <= depMins) {
        blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'timing');
        setError('ساعة العودة يجب أن تكون بعد ساعة المغادرة.');
        return false;
      }
    } else {
      // ضابط واجب نهاية الدوام: مرور ساعة كاملة على الأقل من بداية الدوام الرسمي (بغض النظر عن السماحية)
      const isOvernightShift = effectiveShiftBounds.endMins < effectiveShiftBounds.startMins;
      const adjustedDep = isOvernightShift && depMins < 12 * 60 ? depMins + 1440 : depMins;
      if (adjustedDep < minShiftEndDepartureMins) {
        blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'timing');
        setError(`الضوابط تحتم الخروج للواجب من نوع نهاية الدوام بعد مرور ساعة كاملة على الأقل من بداية الدوام (ابتداءً من الساعة ${minShiftEndDepartureStr}).`);
        return false;
      }
    }

    if (!dutyType.trim()) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'required');
      setError('يرجى إدخال نوع الواجب.');
      return false;
    }

    if (!destination.trim()) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'required');
      setError('يرجى إدخال موقع الواجب.');
      return false;
    }

    if (!supervisorId) {
      blockedSubmission(user?.id, 'duty', dutyExecutionDate, 'manager');
      setError('لم يتم تحديد مسؤولك المباشر في الهيكلية. راجع الإدارة.');
      return false;
    }

    setError(null);
    return true;
  }, [user?.id,
    conflictWarning,
    dutyExecutionDate,
    todayStr,
    departureTime,
    dutySubtype,
    returnTime,
    effectiveShiftBounds,
    minShiftEndDepartureMins,
    minShiftEndDepartureStr,
    dutyType,
    destination,
    supervisorId
  ]);

  // ── Submit flow ───────────────────────────────────────────────────────────
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    setShowConfirm(true);
  };

  const confirmSubmit = async () => {
    if (!user || !supervisorId) return;
    setIsSubmitting(true);
    setShowConfirm(false);

    try {
      const subtypeLabel = getDutySubtypeLabel(dutySubtype);
      const endTimeFinal = dutySubtype === 'shift_end' ? effectiveShiftBounds.end : returnTime;
      const finalReason = `(واجب ${subtypeLabel} | نوع الواجب: ${dutyType.trim()} | من ${departureTime} إلى ${endTimeFinal})`;
      const cleanDest = destination.trim();

      const { data, error: rpcError } = await submitTracked(user?.id, 'duty', dutyExecutionDate, 'submit_typed_leave_request', {
        p_leave_type: 'duty',
        p_start_date: dutyExecutionDate,
        p_end_date: dutyExecutionDate,
        p_days_count: 1,
        p_reason: finalReason,
        p_supervisor_id: supervisorId,
        p_approval_chain: approvalChain,
        p_time_duration_minutes: null,
        p_destination: cleanDest,
        p_with_pay: true,
        p_supporting_image_urls: [],
        p_time_off_subtype: dutySubtype,
        p_with_request: true,
        p_leave_start_time: departureTime.length === 5 ? `${departureTime}:00` : departureTime,
        p_leave_end_time: endTimeFinal.length === 5 ? `${endTimeFinal}:00` : endTimeFinal,
        p_substitute_id: substitute?.id || null,
      });

      if (rpcError) throw rpcError;

      const response = data as any;
      if (!response?.success) {
        setError(formatArabicErrorMessage(response, 'تعذّر تقديم الطلب. حاول مرة أخرى.'));
        return;
      }

      // حفظ الموقع المقترح محلياً فوراً للاستخدام اللاحق
      setSavedDestinations((prev) => {
        const next = Array.from(new Set([cleanDest, ...prev])).slice(0, 60);
        try { localStorage.setItem(DEST_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });

      // إشعار دفع فوري للبديل إن اختير، أو للمسؤول المباشر
      try {
        if (substitute) {
          const { data: subProfile } = await supabase
            .from('available_profiles')
            .select('push_token')
            .eq('id', substitute.id)
            .single();
          if (subProfile?.push_token) {
            await sendPushNotification(
              subProfile.push_token,
              `زميلك (${user.full_name || 'موظف'}) يطلب تكليفك كبديل لتنفيذ واجب رسمي (${subtypeLabel}) إلى (${cleanDest}) بتاريخ ${dutyExecutionDate}`,
              { title: 'طلب تغطية واجب رسمي' }
            );
          }
        } else {
          const { data: supProfile } = await supabase
            .from('available_profiles')
            .select('push_token')
            .eq('id', supervisorId)
            .single();
          if (supProfile?.push_token) {
            await sendPushNotification(
              supProfile.push_token,
              `الموظف: (${user.full_name || 'موظف'}) يطلب الخروج لتنفيذ واجب رسمي (${subtypeLabel}) إلى (${cleanDest})`,
              { title: `طلب واجب رسمي — ${subtypeLabel}` }
            );
          }
        }
      } catch { /* push notification is non-critical */ }

      setSuccess(true);
      setIsFormExpanded(false);
      fetchLatestDuty();
      fetchArchive();
    } catch (err: any) {
      setError(formatArabicErrorMessage(err, 'حدث خطأ غير متوقع.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  // ── Success screen ────────────────────────────────────────────────────────
  if (success) {
    return (
      <div className="bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-2xl p-6 text-center space-y-3" dir="rtl">
        <div className="w-12 h-12 bg-emerald-100 dark:bg-emerald-900/60 rounded-full flex items-center justify-center mx-auto">
          <CheckCircle size={26} className="text-emerald-600 dark:text-emerald-400" />
        </div>
        <h3 className="text-base font-bold text-slate-900 dark:text-white">تم إرسال طلب الواجب الرسمي بنجاح</h3>
        <p className="text-slate-600 dark:text-slate-300 text-xs max-w-md mx-auto leading-relaxed">
          {dutySubtype === 'shift_end'
            ? 'تم توجيه الطلب إلى مسؤولك المباشر وبديله. فور اعتماده يُعفى من بصمة نهاية الدوام وتُعتمد بصمة خروجك للواجب.'
            : 'تم توجيه الطلب إلى مسؤولك المباشر وبديله (واجب وسط الدوام — تبقى بصمتا بداية ونهاية الدوام مطلوبتين كالمعتاد).'}
        </p>
        <div className="flex gap-2.5 justify-center pt-1">
          <button
            type="button"
            onClick={() => {
              setSuccess(false);
              setDutyExecutionDate(todayStr);
              setDutyType('');
              setDestination('');
              setSubstitute(null);
              setError(null);
              setIsFormExpanded(true);
            }}
            className="bg-indigo-600 text-white px-5 py-2 rounded-xl hover:bg-indigo-700 transition text-xs font-bold cursor-pointer"
          >
            تقديم طلب آخر
          </button>
          <button
            type="button"
            onClick={onSuccess}
            className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 px-5 py-2 rounded-xl hover:bg-slate-50 transition text-xs font-bold cursor-pointer"
          >
            العودة للرئيسية
          </button>
        </div>
      </div>
    );
  }

  // البانر العلوي يظهر فقط للواجب الفعّال اليوم أو المستقبلي (يختفي تلقائياً بعد انتهاء يوم التنفيذ ويبقى بالأرشيف)
  const hasActiveTopBanner = Boolean(
    latestDuty &&
    latestDuty.status !== 'canceled' &&
    latestDuty.start_date &&
    latestDuty.start_date >= todayStr
  );

  return (
    <div className="space-y-3" dir="rtl">
      {/* ── Active Today / Upcoming Duty Banner (يختفي تلقائياً بعد انقضاء يومه) ── */}
      {hasActiveTopBanner && latestDuty && (
        <div className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 transition-all ${
          latestDuty.status === 'pending'
            ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60'
            : latestDuty.status === 'approved'
            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
            : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60'
        }`}>
          <div className="flex items-start gap-2.5 flex-1 min-w-0">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              latestDuty.status === 'pending'
                ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300'
                : latestDuty.status === 'approved'
                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                : 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
            }`}>
              {latestDuty.status === 'pending' ? <Clock size={18} /> :
               latestDuty.status === 'approved' ? <ShieldCheck size={18} /> : <Ban size={18} />}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white">
                  {latestDuty.status === 'pending' ? 'طلب واجب رسمي قيد المراجعة' :
                   latestDuty.status === 'approved' ? `واجب رسمي معتمد (${getDutySubtypeLabel(latestDuty.time_off_subtype)})` : 'طلب واجب مرفوض'}
                </span>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  latestDuty.status === 'pending'
                    ? 'bg-amber-200/80 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
                    : latestDuty.status === 'approved'
                    ? 'bg-emerald-200/80 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100'
                    : 'bg-rose-200/80 text-rose-900 dark:bg-rose-900 dark:text-rose-100'
                }`}>
                  {latestDuty.status === 'pending' ? 'معلّق' : latestDuty.status === 'approved' ? 'معتمد' : 'مرفوض'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                التاريخ: <strong className="text-slate-900 dark:text-white">{latestDuty.start_date}</strong> • الموقع: <strong className="text-slate-900 dark:text-white">{latestDuty.destination || 'غير محدد'}</strong>
                {latestDuty.leave_start_time && (
                  <> • <span className="font-mono" dir="ltr">{String(latestDuty.leave_start_time).substring(0, 5)}{latestDuty.leave_end_time ? ` - ${String(latestDuty.leave_end_time).substring(0, 5)}` : ''}</span></>
                )}
              </p>
              {latestDuty.status === 'rejected' && latestDuty.notes && (
                <p className="text-xs text-rose-700 dark:text-rose-300 font-bold mt-0.5">
                  سبب الرفض: {latestDuty.notes}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
            {latestDuty.status === 'pending' && (
              <button
                type="button"
                onClick={() => handleCancelDuty(latestDuty.id)}
                disabled={isCancellingDuty}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <X size={14} />
                {isCancellingDuty ? 'جارٍ الإلغاء...' : 'إلغاء الطلب'}
              </button>
            )}
            {latestDuty.status === 'approved' && (
              <button
                type="button"
                onClick={() => setSelectedDutyForPrint(latestDuty)}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
              >
                <Printer size={14} />
                أمر الواجب
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Collapsible Duty Form Card (مطوية افتراضياً وتفتح عند النقر) ──────── */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xs border border-slate-200/90 dark:border-slate-700 overflow-hidden">
        <button
          type="button"
          onClick={() => setIsFormExpanded((prev) => !prev)}
          className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-slate-50/80 dark:hover:bg-slate-700/40 transition-colors cursor-pointer text-right"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <FileText size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight">
                نموذج واجب رسمي
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                يُستخدم لتسجيل خروجك بمهام رسمية معتمدة، لا يُخصم من رصيد إجازاتك
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-400 shrink-0 transition-transform duration-200 ${isFormExpanded ? 'rotate-180 text-indigo-600' : ''}`}
          />
        </button>

        {isFormExpanded && (
          <div className="px-4 pb-4 pt-3 border-t border-slate-100 dark:border-slate-700/80">
            <form onInvalidCapture={e=>invalidSubmission(e.currentTarget, user?.id, 'duty', dutyExecutionDate)} onSubmit={handleSubmit} className="space-y-3.5">
              {/* بطاقة التوضيح المختصرة بألوان نازكة */}
              <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-700 rounded-xl flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 font-medium">
                <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>يُستخدم لتسجيل خروجك بمهام رسمية معتمدة لا يُخصم من رصيد إجازاتك.</span>
              </div>

              {/* اختيار قسم الواجب: وسط الدوام / نهاية الدوام */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  حدد قسم الواجب <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => { setDutySubtype('mid_shift'); setError(null); }}
                    className={`p-3 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center gap-1 ${
                      dutySubtype === 'mid_shift'
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                    }`}
                  >
                    <Sun className={`w-4 h-4 ${dutySubtype === 'mid_shift' ? 'text-white' : 'text-indigo-500'}`} />
                    <span className="text-xs sm:text-sm font-bold">وسط الدوام</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setDutySubtype('shift_end');
                      setError(null);
                      const curDep = parseHHMM(departureTime);
                      if (curDep === null || curDep < minShiftEndDepartureMins) {
                        setDepartureTime(minShiftEndDepartureStr);
                      }
                    }}
                    className={`p-3 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center gap-1 ${
                      dutySubtype === 'shift_end'
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                    }`}
                  >
                    <Sunset className={`w-4 h-4 ${dutySubtype === 'shift_end' ? 'text-white' : 'text-amber-500'}`} />
                    <span className="text-xs sm:text-sm font-bold">نهاية الدوام</span>
                  </button>
                </div>
              </div>

              {/* التوجيه الهرمي المضغوط */}
              <div className={`px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                managerInfo
                  ? 'bg-slate-50/80 dark:bg-slate-900/40 border-slate-200/80 dark:border-slate-700'
                  : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/50'
              }`}>
                <div className="min-w-0 flex-1">
                  <span className={`block text-[11px] font-bold mb-1 ${managerInfo ? 'text-slate-500 dark:text-slate-400' : 'text-rose-600'}`}>
                    توجيه الطلب تلقائياً إلى (المسؤول المباشر وبديله):
                  </span>
                  {loadingManager ? (
                    <span className="flex items-center gap-1.5 text-xs text-slate-500">
                      <Loader2 size={13} className="animate-spin" /> جاري تحديد المسؤول...
                    </span>
                  ) : managerInfo ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {(managerInfo.names ?? [managerInfo.name]).map((n, i) => (
                        <span key={i} className="text-slate-800 dark:text-slate-100 font-bold inline-flex items-center gap-1 text-xs">
                          <UserCheck size={13} className="text-indigo-500 shrink-0" />
                          <span>المستوى {i + 1}: {n}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-rose-600 text-xs font-bold">⚠️ لم يُحدَّد قسم أو مسؤول مباشر لك. راجع الإدارة.</span>
                  )}
                </div>
                <Network size={22} className="shrink-0 text-slate-300 dark:text-slate-600" />
              </div>

              {/* تنبيه التضارب الذكي */}
              {conflictWarning && (
                <div className={`px-3.5 py-2.5 rounded-xl border flex items-start gap-2 text-xs font-bold ${
                  conflictWarning.startsWith('⛔')
                    ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-800 dark:text-rose-200'
                    : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-200'
                }`}>
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{conflictWarning}</span>
                </div>
              )}

              {/* تاريخ تنفيذ الواجب (اليوم فصاعداً) */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  تاريخ تنفيذ الواجب <span className="text-rose-500">*</span>
                </label>
                <DateInput
                  value={dutyExecutionDate}
                  onChange={(val) => {
                    setDutyExecutionDate(val);
                    setError(null);
                  }}
                  min={todayStr}
                  required
                  className="w-full font-bold"
                />
                {isCheckingConflict && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-400 font-bold mt-1">
                    <Loader2 size={11} className="animate-spin" /> جارٍ التحقق من التضارب...
                  </span>
                )}
              </div>

              {/* حقلا الساعة في سطر واحد مستغل للمساحة */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    <Clock size={12} className="inline ml-1 text-indigo-500" />
                    ساعة المغادرة <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="time"
                    dir="ltr"
                    value={departureTime}
                    onChange={(e) => { setDepartureTime(e.target.value); setError(null); }}
                    required
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 outline-none text-center font-mono text-sm font-bold text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    <Clock size={12} className="inline ml-1 text-indigo-500" />
                    {dutySubtype === 'shift_end' ? 'نهاية الدوام (ثابت)' : 'ساعة العودة'} {dutySubtype === 'mid_shift' && <span className="text-rose-500">*</span>}
                  </label>
                  <input
                    type="time"
                    dir="ltr"
                    value={displayedEndTime}
                    readOnly={dutySubtype === 'shift_end'}
                    disabled={dutySubtype === 'shift_end'}
                    onChange={(e) => { setReturnTime(e.target.value); setError(null); }}
                    required={dutySubtype === 'mid_shift'}
                    className={`w-full px-3 py-2 border rounded-xl text-center font-mono text-sm font-bold outline-none ${
                      dutySubtype === 'shift_end'
                        ? 'bg-slate-100 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500'
                    }`}
                  />
                </div>
              </div>

              {dutySubtype === 'shift_end' && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 -mt-1.5">
                  الضوابط: يُسمح بالخروج لواجب نهاية الدوام بعد ساعة كاملة من بداية الدوام (ابتداءً من <strong className="font-mono text-slate-700 dark:text-slate-200">{minShiftEndDepartureStr}</strong>).
                </p>
              )}

              {/* نوع الواجب + موقع الواجب (مع اقتراحات محفوظة) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    <FileText size={12} className="inline ml-1 text-indigo-500" />
                    نوع الواجب <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={dutyType}
                    onChange={(e) => { setDutyType(e.target.value); setError(null); }}
                    required
                    placeholder="مثال: مراجعة دائرة، صيانة خارجية، ندوة..."
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 outline-none text-xs sm:text-sm font-medium text-slate-900 dark:text-white"
                  />
                </div>

                <div className="relative">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    <MapPin size={12} className="inline ml-1 text-indigo-500" />
                    موقع الواجب <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={destination}
                    onFocus={() => setShowDestSuggestions(true)}
                    onBlur={() => setShowDestSuggestions(false)}
                    onChange={(e) => { setDestination(e.target.value); setShowDestSuggestions(true); setError(null); }}
                    required
                    autoComplete="off"
                    placeholder="اسم الدائرة أو المكان المقصود"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 outline-none text-xs sm:text-sm font-medium text-slate-900 dark:text-white"
                  />
                  {showDestSuggestions && filteredDestSuggestions.length > 0 && (
                    <div className="absolute z-30 left-0 right-0 mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700/60">
                      {filteredDestSuggestions.map((sugg, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setDestination(sugg);
                            setShowDestSuggestions(false);
                            setError(null);
                          }}
                          className="w-full text-right px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 flex items-center gap-1.5 cursor-pointer"
                        >
                          <MapPin size={12} className="text-slate-400 shrink-0" />
                          <span className="truncate">{sugg}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* بطاقة تحديد الموظف البديل — اختيارية دائماً */}
              <div className="bg-slate-50/70 dark:bg-slate-900/40 border border-slate-200/80 dark:border-slate-700 rounded-xl p-3">
                <SubstituteSelector
                  selectedSubstitute={substitute}
                  onSelect={setSubstitute}
                  label="الموظف البديل (اختياري)"
                  helpText="يمكنك تركه فارغاً لإرسال الطلب مباشرةً للمسؤول المباشر وبديله."
                />
              </div>

              {/* رسالة الخطأ */}
              {error && (
                <div className="px-3.5 py-2.5 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 rounded-xl text-xs font-bold flex items-center gap-2">
                  <AlertCircle size={15} className="shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* زر الإرسال */}
              <button
                type="submit"
                disabled={isSubmitting || loadingManager || Boolean(conflictWarning && conflictWarning.startsWith('⛔'))}
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2.5 rounded-xl shadow-xs transition-all active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed text-sm cursor-pointer"
              >
                {isSubmitting ? (
                  <span className="flex items-center justify-center gap-2">
                    <Loader2 size={16} className="animate-spin" /> جاري الإرسال...
                  </span>
                ) : substitute ? 'إرسال طلب التكليف للبديل' : 'إرسال الطلب للمسؤول'}
              </button>
            </form>
          </div>
        )}
      </div>

      {/* ── Collapsible Duty Archive Card (مطوية افتراضياً وتفتح عند النقر) ──── */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xs border border-slate-200/90 dark:border-slate-700 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowArchive((prev) => !prev)}
          className="w-full flex items-center justify-between px-4 py-3.5 hover:bg-slate-50/80 dark:hover:bg-slate-700/40 transition-colors cursor-pointer text-right"
        >
          <div className="flex items-center gap-2.5">
            <Calendar className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white">
              سجل وأرشيف واجباتك الرسمية
            </h3>
            <span className="text-[11px] bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200 px-2 py-0.5 rounded-full font-bold">
              {archiveRecords.length}
            </span>
          </div>
          <ChevronDown className={`w-5 h-5 text-slate-400 transition-transform duration-200 ${showArchive ? 'rotate-180 text-indigo-600' : ''}`} />
        </button>

        {showArchive && (
          <div className="px-4 pb-4 pt-3 border-t border-slate-100 dark:border-slate-700/80 space-y-3">
            {/* Filter controls */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-slate-50 dark:bg-slate-900/50 p-2.5 rounded-xl border border-slate-200/70 dark:border-slate-700">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">من تاريخ</label>
                <input
                  type="date"
                  value={archiveStartDate}
                  onChange={(e) => setArchiveStartDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">إلى تاريخ</label>
                <input
                  type="date"
                  value={archiveEndDate}
                  onChange={(e) => setArchiveEndDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={fetchArchive}
                  disabled={isLoadingArchive}
                  className="w-full py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={13} className={isLoadingArchive ? 'animate-spin' : ''} />
                  تحديث السجل
                </button>
              </div>
            </div>

            {/* Records List */}
            {isLoadingArchive ? (
              <div className="text-center py-6 text-slate-400">
                <Loader2 size={20} className="animate-spin mx-auto mb-1.5 text-indigo-600" />
                <p className="text-xs">جارٍ تحميل سجل الواجبات...</p>
              </div>
            ) : archiveRecords.length === 0 ? (
              <div className="text-center py-6 text-slate-400">
                <FileText size={26} className="mx-auto mb-1.5 opacity-40" />
                <p className="text-xs font-bold text-slate-500">لا توجد واجبات رسمية مسجلة في هذه الفترة.</p>
              </div>
            ) : (
              <div className="space-y-2 max-h-[300px] overflow-y-auto scrollbar-thin">
                {archiveRecords.map((rec) => {
                  const isApproved = rec.status === 'approved';
                  const isPending = rec.status === 'pending';
                  const isCanceled = rec.status === 'canceled';
                  return (
                    <div
                      key={rec.id}
                      className={`p-3 rounded-xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 ${
                        isApproved
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/40'
                          : isPending
                          ? 'bg-amber-50/40 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-800/40'
                          : 'bg-slate-50/70 dark:bg-slate-900/30 border-slate-200/80 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                            isApproved
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                              : isPending
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
                              : isCanceled
                              ? 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                              : 'bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-200'
                          }`}>
                            {isApproved ? 'معتمد' : isPending ? 'قيد المراجعة' : isCanceled ? 'ملغى' : 'مرفوض'}
                          </span>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">
                            {getDutySubtypeLabel(rec.time_off_subtype)}
                          </span>
                          <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white truncate">
                            {rec.destination || 'جهة رسمية'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">
                          التاريخ: <strong className="text-slate-800 dark:text-slate-100">{rec.start_date}</strong>
                          {rec.leave_start_time && (
                            <> • <span className="font-mono" dir="ltr">{String(rec.leave_start_time).substring(0, 5)}{rec.leave_end_time ? ` - ${String(rec.leave_end_time).substring(0, 5)}` : ''}</span></>
                          )}
                          {rec.reason ? ` • ${rec.reason}` : ''}
                        </p>
                        {rec.status === 'rejected' && rec.notes && (
                          <p className="text-[11px] text-rose-600 dark:text-rose-400 font-bold mt-0.5">
                            السبب: {rec.notes}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isApproved && (
                          <button
                            type="button"
                            onClick={() => setSelectedDutyForPrint(rec)}
                            className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                          >
                            <Printer size={12} />
                            أمر الواجب
                          </button>
                        )}
                        {isPending && (
                          <button
                            type="button"
                            onClick={() => handleCancelDuty(rec.id)}
                            disabled={isCancellingDuty}
                            className="px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                          >
                            <X size={12} />
                            إلغاء
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Confirmation Modal ───────────────────────────────────────────────── */}
      {showConfirm && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 pb-28 md:pb-32 overflow-y-auto">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 w-full max-w-sm shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">تأكيد إرسال طلب الواجب الرسمي</h3>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-700">
                <span className="text-slate-500">قسم الواجب</span>
                <span className="font-bold text-indigo-600 dark:text-indigo-400">{getDutySubtypeLabel(dutySubtype)}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-700">
                <span className="text-slate-500">تاريخ التنفيذ</span>
                <span className="font-bold text-slate-900 dark:text-white">{dutyExecutionDate}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-700">
                <span className="text-slate-500">الفترة</span>
                <span className="font-bold font-mono text-slate-900 dark:text-white" dir="ltr">
                  {departureTime} - {displayedEndTime}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-700">
                <span className="text-slate-500">نوع الواجب</span>
                <span className="font-bold text-slate-900 dark:text-white truncate max-w-[170px]">{dutyType}</span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-500">موقع الواجب</span>
                <span className="font-bold text-slate-900 dark:text-white truncate max-w-[170px]">{destination}</span>
              </div>
            </div>
            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowConfirm(false)}
                className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-bold text-xs hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                تعديل
              </button>
              <button
                type="button"
                onClick={confirmSubmit}
                className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer"
              >
                تأكيد الإرسال
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Official Duty Slip Modal (معاينة وطباعة أمر الواجب) ──────────────── */}
      {selectedDutyForPrint && (
        <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl p-6 w-full max-w-lg shadow-2xl space-y-4 text-slate-900 text-right print:p-0 print:shadow-none" dir="rtl">
            <div className="text-center border-b pb-3.5 border-slate-200">
              <p className="text-xs font-bold text-slate-600">جمهورية العراق — وزارة الاتصالات</p>
              <p className="text-xs font-bold text-slate-600">الشركة العامة للاتصالات والمعلوماتية</p>
              <h3 className="text-base font-black text-slate-900 mt-1">مديرية اتصالات كربلاء المقدسة</h3>
              <div className="mt-2 inline-block px-4 py-1 bg-indigo-50 text-indigo-900 font-bold rounded-full text-xs border border-indigo-200">
                أمر تكليف بمهمة رسمية — واجب ({getDutySubtypeLabel(selectedDutyForPrint.time_off_subtype)})
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500 font-bold">اسم الموظف المكلف:</span>
                <span className="font-bold text-slate-900">{user?.full_name || 'موظف'}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500 font-bold">تاريخ تنفيذ الواجب:</span>
                <span className="font-bold text-slate-900">{selectedDutyForPrint.start_date}</span>
              </div>
              {selectedDutyForPrint.leave_start_time && (
                <div className="flex justify-between py-1.5 border-b border-slate-100">
                  <span className="text-slate-500 font-bold">الوقت المحدد:</span>
                  <span className="font-bold font-mono text-slate-900" dir="ltr">
                    {String(selectedDutyForPrint.leave_start_time).substring(0, 5)}
                    {selectedDutyForPrint.leave_end_time ? ` - ${String(selectedDutyForPrint.leave_end_time).substring(0, 5)}` : ''}
                  </span>
                </div>
              )}
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500 font-bold">موقع ومقر الواجب:</span>
                <span className="font-bold text-slate-900">{selectedDutyForPrint.destination || 'غير محدد'}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-500 font-bold">تفاصيل الواجب:</span>
                <span className="font-bold text-slate-900">{selectedDutyForPrint.reason || 'مهمة رسمية'}</span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-slate-500 font-bold">حالة الاعتماد الإداري:</span>
                <span className="font-bold text-emerald-700">معتمد وموافق عليه رسمياً</span>
              </div>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 font-bold leading-relaxed">
              {selectedDutyForPrint.time_off_subtype === 'mid_shift'
                ? 'توجيه إداري: واجب رسمي في منتصف الدوام — تبقى بصمتا بداية ونهاية الدوام مطلوبتين كالمعتاد.'
                : 'توجيه إداري: واجب رسمي في نهاية الدوام — يُعفى الموظف من بصمة نهاية الدوام وتُعتمد بصمة خروجه للواجب.'}
            </div>

            <div className="flex gap-2.5 pt-1 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex-1 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Printer size={14} />
                طباعة أمر الواجب
              </button>
              <button
                type="button"
                onClick={() => setSelectedDutyForPrint(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DutyRequestForm;
